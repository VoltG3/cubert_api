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
  var occupied = players ? Array.from(players.values()).filter(function(player) { return player.userId !== String(userId); }) : [];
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
  var state = {
    roomId: roomId,
    socketId: String(socketId),
    userId: String(userId),
    lifeId: crypto.randomUUID(),
    hp: options.maxHp,
    maxHp: options.maxHp,
    alive: true,
    respawnAt: null,
    spawnProtectionUntil: this.now() + options.spawnProtectionMs,
    cosmeticEffects: [],
    x: Number(point.x),
    y: Number(point.y) + PLAYER_SIZE / 2,
    spawnKey: point.spawnKey,
    spawnPoints: spawnPoints.map(function(spawnPoint) { return { spawnKey: spawnPoint.spawnKey, x: Number(spawnPoint.x), y: Number(spawnPoint.y) }; }),
    settings: options,
    timer: null
  };
  this.roomPlayers(roomId, true).set(state.userId, state);
  this.applyState(state);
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

ArenaManager.prototype.damage = function(roomId, attackerUserId, targetUserId, amount, attackerLifeId, targetLifeId) {
  var now = this.now();
  var attacker = this.get(roomId, attackerUserId);
  var target = this.get(roomId, targetUserId);
  if (!attacker || !target || String(attackerUserId) === String(targetUserId)) return { error: 'Arena target is unavailable.' };
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000) return { error: 'Arena damage is invalid.' };
  if (attacker.lifeId !== attackerLifeId || target.lifeId !== targetLifeId || !attacker.alive || !target.alive) return { error: 'Arena avatar life has changed.' };
  if (attacker.spawnProtectionUntil > now) return { error: 'Attacker spawn protection is active.' };
  if (target.spawnProtectionUntil > now) return { error: 'Target spawn protection is active.' };
  target.hp = Math.max(0, target.hp - amount);
  var defeated = target.hp === 0;
  if (defeated) {
    target.alive = false;
    target.respawnAt = now + target.settings.respawnDelayMs;
    target.cosmeticEffects = [];
    this.scheduleRespawn(target, target.lifeId, target.settings.respawnDelayMs);
  }
  this.applyState(target);
  this.onChange(roomId);
  return { damage: amount, hp: target.hp, maxHp: target.maxHp, defeated: defeated, respawnAt: target.respawnAt, attackerLifeId: attacker.lifeId, targetLifeId: target.lifeId };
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
  if (!point) return this.scheduleRespawn(state, expectedLifeId, 250);
  state.lifeId = crypto.randomUUID();
  state.hp = state.maxHp;
  state.alive = true;
  state.respawnAt = null;
  state.spawnProtectionUntil = this.now() + state.settings.spawnProtectionMs;
  state.cosmeticEffects = [];
  state.x = Number(point.x);
  state.y = Number(point.y) + PLAYER_SIZE / 2;
  state.spawnKey = point.spawnKey;
  state.timer = null;
  this.applyState(state);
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
  this.roomRegistry.updateArena(state.socketId, null);
  players.delete(String(userId));
  if (players.size === 0) this.rooms.delete(roomId);
  if (notify !== false) this.onChange(roomId);
  return true;
};

ArenaManager.prototype.disposeRoom = function(roomId) {
  var players = this.roomPlayers(roomId, false);
  if (!players) return;
  Array.from(players.keys()).forEach(userId => this.leave(roomId, userId, false));
  this.rooms.delete(roomId);
  this.effectsByRoom.delete(roomId);
};

ArenaManager.prototype.snapshot = function(roomId) {
  var players = this.roomPlayers(roomId, false);
  return players ? Array.from(players.values()).map(function(state) {
    return {
      userId: state.userId,
      hp: state.hp,
      maxHp: state.maxHp,
      alive: state.alive,
      respawnAt: state.respawnAt,
      spawnProtectionUntil: state.spawnProtectionUntil,
      lifeId: state.lifeId,
      cosmeticEffects: state.cosmeticEffects.filter(function(effect) { return effect.expiresAt > this.now(); }, this)
    };
  }, this) : [];
};

ArenaManager.prototype.shutdown = function() {
  Array.from(this.rooms.keys()).forEach(roomId => this.disposeRoom(roomId));
  this.effectsByRoom.clear();
};

module.exports = { ArenaManager: ArenaManager, DEFAULT_SETTINGS: DEFAULT_SETTINGS, normalizeSettings: normalizeSettings };