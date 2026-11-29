var crypto = require('crypto');

var PLAYER_SIZE = 20;
var DEFAULT_SETTINGS = Object.freeze({ maxHp: 100, respawnDelayMs: 3000, spawnProtectionMs: 2000 });

function safeInteger(value, fallback, minimum, maximum) {
  var parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function normalizeSettings(settings) {
  settings = settings && typeof settings === 'object' ? settings : {};
  return {
    maxHp: safeInteger(settings.maxHp, DEFAULT_SETTINGS.maxHp, 1, 1000),
    respawnDelayMs: safeInteger(settings.respawnDelayMs, DEFAULT_SETTINGS.respawnDelayMs, 100, 60000),
    spawnProtectionMs: safeInteger(settings.spawnProtectionMs, DEFAULT_SETTINGS.spawnProtectionMs, 0, 30000)
  };
}

function ArenaManager({ roomRegistry, now, random, setTimeoutFn, clearTimeoutFn, onChange, onRespawn } = {}) {
  this.roomRegistry = roomRegistry;
  this.now = now || Date.now;
  this.random = random || Math.random;
  this.setTimeoutFn = setTimeoutFn || setTimeout;
  this.clearTimeoutFn = clearTimeoutFn || clearTimeout;
  this.onChange = onChange || function() {};
  this.onRespawn = onRespawn || function() {};
  this.rooms = new Map();
  this.scoresByRoom = new Map();
  this.effectsByRoom = new Map();
}

ArenaManager.prototype.roomPlayers = function(roomId, create) {
  var players = this.rooms.get(roomId);
  if (!players && create) {
    players = new Map();
    this.rooms.set(roomId, players);
  }
  return players || null;
};

ArenaManager.prototype.findFreeSpawn = function(roomId, userId, spawnPoints) {
  var players = this.roomPlayers(roomId, false);
  var occupied = players ? Array.from(players.values()).filter(function(player) { return player.alive && player.userId !== String(userId); }) : [];
  var available = (Array.isArray(spawnPoints) ? spawnPoints : []).filter(function(point) {
    return point && typeof point.spawnKey === 'string' && /^arena_\d{2}$/.test(point.spawnKey) &&
      Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) &&
      !occupied.some(function(player) {
        return Math.abs(player.x - Number(point.x)) < PLAYER_SIZE && Math.abs(player.y - (Number(point.y) + PLAYER_SIZE / 2)) < PLAYER_SIZE;
      });
  });
  if (!available.length) return null;
  var index = Math.max(0, Math.min(available.length - 1, Math.floor(this.random() * available.length)));
  return available[index];
};

ArenaManager.prototype.enter = function(roomId, socketId, userId, spawnPoints, settings, notify) {
  var member = this.roomRegistry && this.roomRegistry.memberForSocket(socketId);
  if (!member || String(member.id) !== String(userId)) return { error: 'Arena membership is unavailable.' };
  var point = this.findFreeSpawn(roomId, userId, spawnPoints);
  if (!point) return { error: 'All arena spawn points are occupied.' };
  this.leave(roomId, userId, false);
  var options = normalizeSettings(settings);
  var session = settings && settings.session && typeof settings.session === 'object' ? settings.session : {};
  var state = {
    roomId: roomId,
    socketId: String(socketId),
    userId: String(userId),
    lifeId: crypto.randomUUID(),
    hp: options.maxHp,
    baseHp: options.maxHp,
    reserveHp: 0,
    reserveItemKey: null,
    reserveHealAmount: 0,
    reserveCapacity: 0,
    reserveConsumedUnits: 0,
    lastReserveConsumedUnits: 0,
    maxHp: options.maxHp,
    hpRevision: 0,
    alive: true,
    lifecycle: 'spawning',
    spawnEffectStartedAt: this.now(),
    respawnAt: null,
    spawnProtectionUntil: this.now() + options.spawnProtectionMs,
    cosmeticEffects: [],
    healingEvent: null,
    healingReceipts: new Map(),
    x: Number(point.x),
    y: Number(point.y) + PLAYER_SIZE / 2,
    spawnKey: point.spawnKey,
    spawnPoints: spawnPoints.map(function(spawnPoint) { return { spawnKey: spawnPoint.spawnKey, x: Number(spawnPoint.x), y: Number(spawnPoint.y) }; }),
    settings: options,
    arenaSessionId: typeof session.sessionId === 'string' ? session.sessionId : null,
    frags: safeInteger(session.frags, 0, 0, 2147483647),
    deaths: safeInteger(session.deaths, 0, 0, 2147483647),
    timer: null
  };
  this.roomPlayers(roomId, true).set(state.userId, state);
  if (typeof session.sessionId === 'string') {
    var sessionRows = Array.isArray(session.scores) ? session.scores : [Object.assign({}, session.score || {}, {
      userId: state.userId,
      name: member.displayName || member.username,
      color: member.playerColor
    })];
    this.setSessionScores(roomId, session.sessionId, sessionRows, false);
    var ownScore = sessionRows.find(function(row) { return String(row.userId) === state.userId; });
    if (ownScore) {
      state.frags = safeInteger(ownScore.frags, state.frags, 0, 2147483647);
      state.deaths = safeInteger(ownScore.deaths, state.deaths, 0, 2147483647);
    }
  }
  this.setLifecycleEvent(state, 'spawn');
  this.applyState(state);
  this.scheduleLifecycle(state, state.lifeId, 'active', 600);
  if (notify !== false) this.onChange(roomId);
  return state;
};

ArenaManager.prototype.applyState = function(state) {
  if (!this.roomRegistry || !state) return;
  this.roomRegistry.updateArena(state.socketId, state);
};

ArenaManager.prototype.get = function(roomId, userId) {
  var players = this.roomPlayers(roomId, false);
  return players && players.get(String(userId)) || null;
};

ArenaManager.prototype.updatePosition = function(roomId, userId, x, y, lifeId) {
  var state = this.get(roomId, userId);
  if (!state || !state.alive || state.lifeId !== lifeId || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  state.x = x;
  state.y = y;
  return true;
};

ArenaManager.prototype.setReserve = function(roomId, userId, itemKey, quantity, healAmount, lifeId, hpRevision) {
  var state = this.get(roomId, userId);
  if (!state || !state.alive || state.hp <= 0) return { error: 'Arena avatar is defeated or unavailable.' };
  if (state.lifeId !== lifeId) return { error: 'Arena avatar life has changed.' };
  if (!Number.isSafeInteger(hpRevision) || state.hpRevision !== hpRevision) return { error: 'Arena health state changed; request was superseded.' };
  if (itemKey === null) {
    state.hp = state.baseHp;
    state.reserveHp = 0;
    state.reserveItemKey = null;
    state.reserveHealAmount = 0;
    state.reserveCapacity = 0;
    state.reserveConsumedUnits = 0;
    state.lastReserveConsumedUnits = 0;
  } else {
    if (typeof itemKey !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(itemKey) ||
      !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99 ||
      !Number.isSafeInteger(healAmount) || healAmount < 1 || healAmount > 1000 || quantity * healAmount > 99000) {
      return { error: 'Arena HP reserve selection is invalid.' };
    }
    state.reserveItemKey = itemKey;
    state.reserveHealAmount = healAmount;
    state.reserveCapacity = quantity * healAmount;
    state.reserveHp = state.reserveCapacity;
    state.reserveConsumedUnits = 0;
    state.lastReserveConsumedUnits = 0;
    state.hp = state.baseHp + state.reserveHp;
  }
  state.hpRevision = safeInteger(state.hpRevision, 0, 0, 2147483646) + 1;
  this.applyState(state);
  this.onChange(roomId);
  return { state: state };
};

ArenaManager.prototype.reserveConsumption = function(state, damage) {
  if (!state || !state.reserveItemKey || !state.reserveHealAmount || !state.reserveHp || !Number.isSafeInteger(damage) || damage < 1) return null;
  var absorbed = Math.min(state.reserveHp, damage);
  var usedUnits = Math.ceil((state.reserveCapacity - state.reserveHp + absorbed) / state.reserveHealAmount);
  var quantity = Math.max(0, usedUnits - state.reserveConsumedUnits);
  return quantity > 0 ? { itemKey: state.reserveItemKey, quantity: quantity } : null;
};

ArenaManager.prototype.updateScore = function(roomId, userId, score) {
  var state = this.get(roomId, userId);
  if (!state || !score || String(score.userId) !== String(userId)) return false;
  var sessionId = typeof score.sessionId === 'string' ? score.sessionId : state.arenaSessionId;
  var currentSession = this.scoresByRoom.get(roomId);
  var currentRows = currentSession && currentSession.sessionId === sessionId ? currentSession.rows : [];
  var rowsByUser = new Map(currentRows.map(function(row) { return [String(row.userId), row]; }));
  rowsByUser.set(String(userId), score);
  return this.setSessionScores(roomId, sessionId, Array.from(rowsByUser.values()));
};

ArenaManager.prototype.setSessionScores = function(roomId, sessionId, scores, notify) {
  if (typeof sessionId !== 'string' || !Array.isArray(scores)) return false;
  var rowsByUser = new Map();
  scores.forEach(function(row) {
    if (!row || !/^\d{1,20}$/.test(String(row.userId))) return;
    rowsByUser.set(String(row.userId), {
      userId: String(row.userId),
      name: typeof row.name === 'string' ? row.name.slice(0, 48) : '',
      color: typeof row.color === 'string' && /^#[0-9a-f]{6}$/i.test(row.color) ? row.color : '#00ffff',
      frags: safeInteger(row.frags, 0, 0, 2147483647),
      deaths: safeInteger(row.deaths, 0, 0, 2147483647),
      kdRatio: Number(row.deaths) > 0 ? safeInteger(row.frags, 0, 0, 2147483647) / safeInteger(row.deaths, 1, 1, 2147483647) : null
    });
  });
  var rows = Array.from(rowsByUser.values()).sort(function(left, right) {
    return right.frags - left.frags || left.deaths - right.deaths || left.name.localeCompare(right.name);
  });
  this.scoresByRoom.set(roomId, { sessionId: sessionId, rows: rows });
  return this.refreshRoomScores(roomId, notify);
};

ArenaManager.prototype.refreshRoomScores = function(roomId, notify) {
  var currentSession = this.scoresByRoom.get(roomId);
  if (!currentSession) return false;
  var players = this.roomPlayers(roomId, false);
  var activeUserIds = new Set(players ? Array.from(players.keys()).map(String) : []);
  var rows = currentSession.rows.filter(function(row) { return activeUserIds.has(String(row.userId)); });
  if (players) players.forEach(state => {
    state.arenaSessionId = currentSession.sessionId;
    state.arenaSessionScores = rows;
    var ownScore = currentSession.rows.find(function(row) { return String(row.userId) === String(state.userId); });
    if (ownScore) {
      state.frags = ownScore.frags;
      state.deaths = ownScore.deaths;
    }
    this.applyState(state);
  });
  if (notify !== false) this.onChange(roomId);
  return true;
};

ArenaManager.prototype.scheduleLifecycle = function(state, lifeId, lifecycle, delayMs) {
  var self = this;
  if (state.lifecycleTimer) this.clearTimeoutFn(state.lifecycleTimer);
  if (!Number.isFinite(delayMs) || delayMs < 0) return;
  state.lifecycleTimer = this.setTimeoutFn(function() {
    state.lifecycleTimer = null;
    if (state.lifeId !== lifeId || !state.alive) return;
    state.lifecycle = lifecycle;
    self.applyState(state);
    self.onChange(state.roomId);
  }, delayMs);
};

ArenaManager.prototype.setLifecycleEvent = function(state, type) {
  var member = this.roomRegistry && this.roomRegistry.memberForSocket(state.socketId);
  state.lifecycleEvent = {
    eventId: crypto.randomUUID(),
    type: type,
    entityId: String(state.userId),
    lifeId: String(state.lifeId),
    x: state.x,
    y: state.y,
    color: member && member.playerColor,
    at: this.now()
  };
};

ArenaManager.prototype.damage = function(roomId, attackerUserId, targetUserId, amount, attackerLifeId, targetLifeId) {
  var now = this.now();
  var attacker = this.get(roomId, attackerUserId);
  var target = this.get(roomId, targetUserId);
  if (!attacker || !target || String(attackerUserId) === String(targetUserId)) return { error: 'Arena target is unavailable.' };
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000) return { error: 'Arena damage is invalid.' };
  if (attacker.lifeId !== attackerLifeId || target.lifeId !== targetLifeId || !attacker.alive || !target.alive) return { error: 'Arena avatar life has changed.' };
  if (attacker.spawnProtectionUntil > now) return { error: 'Attacker spawn protection is active.' };
  if (target.spawnProtectionUntil > now) return { error: 'Target spawn protection is active.' };
  var absorbed = Math.min(target.reserveHp, amount);
  var reserveItemKey = target.reserveItemKey;
  target.reserveHp -= absorbed;
  target.baseHp = Math.max(0, target.baseHp - (amount - absorbed));
  target.hp = target.baseHp + target.reserveHp;
  if (absorbed > 0 && reserveItemKey && target.reserveHealAmount > 0) {
    var usedUnits = Math.ceil((target.reserveCapacity - target.reserveHp) / target.reserveHealAmount);
    target.reserveConsumedUnits = Math.max(target.reserveConsumedUnits, usedUnits);
  }
  var consumedItemUnits = target.reserveConsumedUnits - (target.lastReserveConsumedUnits || 0);
  target.lastReserveConsumedUnits = target.reserveConsumedUnits;
  if (target.reserveHp <= 0) {
    target.reserveHp = 0;
    target.reserveItemKey = null;
    target.reserveHealAmount = 0;
    target.reserveCapacity = 0;
    target.reserveConsumedUnits = 0;
    target.lastReserveConsumedUnits = 0;
  }
  target.hpRevision = safeInteger(target.hpRevision, 0, 0, 2147483646) + 1;
  target.healingEvent = null;
  var defeated = target.hp === 0;
  if (defeated) {
    target.alive = false;
    target.lifecycle = 'defeated';
    target.respawnAt = now + target.settings.respawnDelayMs;
    target.cosmeticEffects = [];
    this.setLifecycleEvent(target, 'defeat');
    this.scheduleLifecycle(target, target.lifeId, 'hidden', 500);
    this.scheduleRespawn(target, target.lifeId, target.settings.respawnDelayMs);
  }
  this.applyState(target);
  this.onChange(roomId);
  return { damage: amount, hp: target.hp, maxHp: target.maxHp, baseHp: target.baseHp, reserveHp: target.reserveHp, consumedItemKey: reserveItemKey, consumedItemUnits: consumedItemUnits, defeated: defeated, respawnAt: target.respawnAt, attackerLifeId: attacker.lifeId, targetLifeId: target.lifeId,
    attackerScore: { userId: attacker.userId, frags: attacker.frags, deaths: attacker.deaths },
    targetScore: { userId: target.userId, frags: target.frags, deaths: target.deaths } };
};

ArenaManager.prototype.heal = function(roomId, userId, amount, lifeId, eventId, itemKey, expectedHpRevision) {
  var state = this.get(roomId, userId);
  if (state && state.healingReceipts && state.healingReceipts.has(eventId)) {
    return Object.assign({}, state.healingReceipts.get(eventId), { duplicate: true });
  }
  if (!state || !state.alive || state.hp <= 0) return { error: 'Arena avatar is defeated or unavailable.' };
  if (state.lifeId !== lifeId) return { error: 'Arena avatar life has changed.' };
  if (!Number.isSafeInteger(expectedHpRevision) || state.hpRevision !== expectedHpRevision) return { error: 'Arena health state changed; request was superseded.' };
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000 || typeof eventId !== 'string' || typeof itemKey !== 'string') {
    return { error: 'Healing item data is invalid.' };
  }
  if (state.maxHp - state.hp < amount) return { error: 'Not enough missing health for this item.' };
  state.hp = Math.min(state.maxHp, state.hp + amount);
  state.hpRevision = safeInteger(state.hpRevision, 0, 0, 2147483646) + 1;
  state.healingEvent = {
    eventId: eventId,
    itemKey: itemKey,
    lifeId: String(state.lifeId),
    hp: state.hp,
    maxHp: state.maxHp,
    healedAmount: amount,
    startedAt: this.now(),
    expiresAt: this.now() + 900
  };
  this.applyState(state);
  this.onChange(roomId);
  var result = { eventId: eventId, hp: state.hp, maxHp: state.maxHp, hpRevision: state.hpRevision, healedAmount: amount, lifeId: String(state.lifeId), healingEvent: Object.assign({}, state.healingEvent) };
  state.healingReceipts.set(eventId, result);
  while (state.healingReceipts.size > 64) state.healingReceipts.delete(state.healingReceipts.keys().next().value);
  return result;
};

ArenaManager.prototype.scheduleRespawn = function(state, lifeId, delayMs) {
  var self = this;
  if (state.timer) this.clearTimeoutFn(state.timer);
  state.timer = this.setTimeoutFn(function() { self.respawn(state.roomId, state.userId, lifeId); }, delayMs);
};

ArenaManager.prototype.respawn = function(roomId, userId, expectedLifeId) {
  var state = this.get(roomId, userId);
  if (!state || state.lifeId !== expectedLifeId || state.alive) return false;
  var member = this.roomRegistry && this.roomRegistry.memberForSocket(state.socketId);
  if (!member || member.scene !== 'arena') {
    this.leave(roomId, userId);
    return false;
  }
  var remaining = state.respawnAt - this.now();
  if (remaining > 0) return this.scheduleRespawn(state, expectedLifeId, remaining);
  var point = this.findFreeSpawn(roomId, userId, state.spawnPoints);
  if (!point) {
    state.lifecycle = 'respawning';
    this.applyState(state);
    this.onChange(roomId);
    this.scheduleRespawn(state, expectedLifeId, 250);
    return false;
  }
  state.lifeId = crypto.randomUUID();
  state.hp = state.maxHp;
  state.baseHp = state.maxHp;
  state.reserveHp = 0;
  state.reserveItemKey = null;
  state.reserveHealAmount = 0;
  state.reserveCapacity = 0;
  state.reserveConsumedUnits = 0;
  state.lastReserveConsumedUnits = 0;
  state.hpRevision = safeInteger(state.hpRevision, 0, 0, 2147483646) + 1;
  state.alive = true;
  state.lifecycle = 'spawning';
  state.spawnEffectStartedAt = this.now();
  state.respawnAt = null;
  state.spawnProtectionUntil = this.now() + state.settings.spawnProtectionMs;
  state.cosmeticEffects = [];
  state.healingEvent = null;
  state.x = Number(point.x);
  state.y = Number(point.y) + PLAYER_SIZE / 2;
  state.spawnKey = point.spawnKey;
  state.timer = null;
  this.setLifecycleEvent(state, 'spawn');
  this.applyState(state);
  this.scheduleLifecycle(state, state.lifeId, 'active', 600);
  member.x = state.x;
  member.y = state.y;
  this.onChange(roomId);
  try {
    var refresh = this.onRespawn(state);
    if (refresh && typeof refresh.catch === 'function') refresh.catch(function() {});
  } catch (error) {}
  return true;
};

ArenaManager.prototype.addCosmeticEffect = function(roomId, userId, effect) {
  var state = this.get(roomId, userId);
  if (!state || !state.alive || !effect || typeof effect.eventId !== 'string' || typeof effect.effectKey !== 'string' ||
    !Number.isFinite(effect.startedAt) || !Number.isFinite(effect.expiresAt) || effect.expiresAt <= effect.startedAt) return false;
  state.cosmeticEffects = state.cosmeticEffects.filter(function(existing) { return existing.eventId !== effect.eventId && existing.expiresAt > this.now(); }, this);
  if (state.cosmeticEffects.length >= 8) state.cosmeticEffects.shift();
  state.cosmeticEffects.push({ eventId: effect.eventId, effectKey: effect.effectKey, startedAt: effect.startedAt, expiresAt: effect.expiresAt });
  this.applyState(state);
  this.onChange(roomId);
  return true;
};

ArenaManager.prototype.addRoomEffect = function(roomId, effect) {
  if (!effect || typeof effect.eventId !== 'string' || effect.scope !== 'room' || effect.roomId !== roomId ||
    typeof effect.worldId !== 'string' || typeof effect.weaponKey !== 'string' || typeof effect.effectKey !== 'string' ||
    !Number.isFinite(effect.x) || !Number.isFinite(effect.y) || !Number.isFinite(effect.targetX) || !Number.isFinite(effect.targetY) ||
    !Number.isFinite(effect.startedAt) || !Number.isFinite(effect.expiresAt) || effect.expiresAt <= effect.startedAt || effect.expiresAt - effect.startedAt > 60000) return false;
  var effects = this.effectsByRoom.get(roomId) || [];
  if (effects.some(function(existing) { return existing.eventId === effect.eventId; })) return false;
  effects = effects.filter(effect => effect.expiresAt > this.now());
  if (effects.length >= 128) effects.shift();
  effects.push(Object.assign({}, effect));
  this.effectsByRoom.set(roomId, effects);
  this.onChange(roomId);
  return true;
};

ArenaManager.prototype.roomEffects = function(roomId) {
  var effects = this.effectsByRoom.get(roomId) || [];
  var active = effects.filter(effect => effect.expiresAt > this.now());
  if (active.length) this.effectsByRoom.set(roomId, active);
  else this.effectsByRoom.delete(roomId);
  return active.map(function(effect) { return Object.assign({}, effect); });
};

ArenaManager.prototype.leave = function(roomId, userId, notify) {
  var players = this.roomPlayers(roomId, false);
  var state = players && players.get(String(userId));
  if (!state) return false;
  if (state.timer) this.clearTimeoutFn(state.timer);
  if (state.lifecycleTimer) this.clearTimeoutFn(state.lifecycleTimer);
  this.roomRegistry.updateArena(state.socketId, null);
  players.delete(String(userId));
  if (players.size === 0) this.rooms.delete(roomId);
  this.refreshRoomScores(roomId, false);
  if (notify !== false) this.onChange(roomId);
  return true;
};

ArenaManager.prototype.disposeRoom = function(roomId) {
  var players = this.roomPlayers(roomId, false);
  if (players) Array.from(players.keys()).forEach(userId => this.leave(roomId, userId, false));
  this.rooms.delete(roomId);
  this.effectsByRoom.delete(roomId);
  this.scoresByRoom.delete(roomId);
};

ArenaManager.prototype.snapshot = function(roomId) {
  var players = this.roomPlayers(roomId, false);
  return players ? Array.from(players.values()).map(function(state) {
    return {
      userId: state.userId,
      hp: state.hp,
      maxHp: state.maxHp,
      alive: state.alive,
      lifecycle: state.lifecycle,
      spawnEffectStartedAt: state.spawnEffectStartedAt,
      respawnAt: state.respawnAt,
      spawnProtectionUntil: state.spawnProtectionUntil,
      lifeId: state.lifeId,
      arenaSessionId: state.arenaSessionId,
      frags: state.frags,
      deaths: state.deaths,
      kdRatio: state.deaths ? state.frags / state.deaths : null,
      arenaSessionScores: state.arenaSessionScores || [],
      lifecycleEvent: state.lifecycleEvent,
      cosmeticEffects: state.cosmeticEffects.filter(function(effect) { return effect.expiresAt > this.now(); }, this)
    };
  }, this) : [];
};

ArenaManager.prototype.shutdown = function() {
  Array.from(this.rooms.keys()).forEach(roomId => this.disposeRoom(roomId));
  this.effectsByRoom.clear();
};

module.exports = { ArenaManager: ArenaManager, DEFAULT_SETTINGS: DEFAULT_SETTINGS, normalizeSettings: normalizeSettings };