var crypto = require('crypto');

var MAX_PLAYERS = 8;
var PUBLIC_ROOMS = Array.from({ length: 6 }, function(_, index) {
  var number = index + 1;
  return { id: 'lobby-' + number, label: 'Lobby ' + number, visibility: 'public', maxPlayers: MAX_PLAYERS };
});

function RoomRegistry({ idFactory } = {}) {
  this.idFactory = idFactory || function() { return crypto.randomBytes(6).toString('base64url'); };
  this.rooms = new Map();
  this.socketMemberships = new Map();
  this.userMemberships = new Map();
  PUBLIC_ROOMS.forEach(room => this.rooms.set(room.id, { ...room, members: new Map(), ownerId: null }));
}

RoomRegistry.prototype.createPrivate = function(ownerId) {
  var roomId;
  do { roomId = this.idFactory(); } while (this.rooms.has(roomId));
  this.rooms.set(roomId, { id: roomId, label: 'Private room', visibility: 'private', maxPlayers: MAX_PLAYERS, members: new Map(), ownerId: ownerId });
  return roomId;
};

RoomRegistry.prototype.join = function(roomId, player) {
  var room = this.rooms.get(roomId);
  if (!room) return { error: 'Room ID was not found.' };
  var socketId = String(player.socketId);
  var userId = String(player.id);
  var current = this.userMemberships.get(userId);
  if (current && current.socketId !== socketId) return { error: 'This account is already connected to a room.' };
  if (current && current.roomId === roomId) return { roomId: roomId, players: this.players(roomId), idempotent: true };
  if (room.members.size >= room.maxPlayers) return { error: 'Room is full (maximum 8 players).' };
  var previousRoomId = current ? current.roomId : null;
  if (current) this.leave(socketId);
  var member = {
    id: player.id,
    socketId: socketId,
    username: player.username,
    displayName: player.displayName || player.username,
    playerColor: player.playerColor || '#00FFFF',
    equippedHatId: player.equippedHatId || 'none',
    equippedWeaponId: player.equippedWeaponId || 'fist',
    equippedAccessoryId: player.equippedAccessoryId || 'duck_beak',
    hp: null,
    maxHp: null,
    arenaAlive: null,
    respawnAt: null,
    spawnProtectionUntil: null,
    arenaLifeId: null,
    cosmeticEffects: [],
    x: Number.isFinite(player.x) ? player.x : 150,
    y: Number.isFinite(player.y) ? player.y : 10,
    face: 1,
    scene: 'lobby',
    joinedAt: player.joinedAt || new Date().toISOString()
  };
  room.members.set(socketId, member);
  this.socketMemberships.set(socketId, roomId);
  this.userMemberships.set(userId, { socketId: socketId, roomId: roomId });
  return { roomId: roomId, players: this.players(roomId), previousRoomId: previousRoomId };
};

RoomRegistry.prototype.leave = function(socketId) {
  socketId = String(socketId);
  var roomId = this.socketMemberships.get(socketId);
  if (!roomId) return null;
  var room = this.rooms.get(roomId);
  var member = room && room.members.get(socketId);
  if (room) room.members.delete(socketId);
  this.socketMemberships.delete(socketId);
  if (member) this.userMemberships.delete(String(member.id));
  return { roomId: roomId, player: member || null };
};

RoomRegistry.prototype.update = function(socketId, update) {
  var roomId = this.socketMemberships.get(String(socketId));
  var room = roomId && this.rooms.get(roomId);
  var player = room && room.members.get(String(socketId));
  if (!player) return null;
  var sceneChanged = player.scene !== update.scene;
  player.x = update.x;
  player.y = update.y;
  player.face = update.face;
  player.scene = update.scene;
  return { roomId: roomId, sceneChanged: sceneChanged };
};

RoomRegistry.prototype.updateAppearance = function(socketId, appearance) {
  var roomId = this.socketMemberships.get(String(socketId));
  var room = roomId && this.rooms.get(roomId);
  var player = room && room.members.get(String(socketId));
  if (!player || !appearance) return null;
  player.playerColor = appearance.playerColor;
  player.equippedHatId = appearance.equippedHatId;
  player.equippedWeaponId = appearance.equippedWeaponId;
  player.equippedAccessoryId = appearance.equippedAccessoryId;
  return { roomId: roomId };
};

RoomRegistry.prototype.updateArena = function(socketId, state) {
  var roomId = this.socketMemberships.get(String(socketId));
  var room = roomId && this.rooms.get(roomId);
  var player = room && room.members.get(String(socketId));
  if (!player) return null;
  if (!state) {
    player.hp = null;
    player.arenaBaseHp = null;
    player.arenaReserveHp = null;
    player.arenaReserveItemKey = null;
    player.arenaReserveHealAmount = null;
    player.arenaReserveCapacity = null;
    player.arenaReserveConsumedUnits = null;
    player.maxHp = null;
    player.arenaHpRevision = null;
    player.arenaAlive = null;
    player.respawnAt = null;
    player.spawnProtectionUntil = null;
    player.arenaLifeId = null;
    player.arenaLifecycle = null;
    player.arenaSpawnEffectStartedAt = null;
    player.arenaSessionId = null;
    player.arenaFrags = null;
    player.arenaDeaths = null;
    player.arenaKdRatio = null;
    player.arenaSessionScores = [];
    player.arenaLifecycleEvent = null;
    player.arenaHealingEvent = null;
    player.cosmeticEffects = [];
    return { roomId: roomId };
  }
  player.hp = state.hp;
  player.arenaBaseHp = state.baseHp;
  player.arenaReserveHp = state.reserveHp;
  player.arenaReserveItemKey = state.reserveItemKey;
  player.arenaReserveHealAmount = state.reserveHealAmount;
  player.arenaReserveCapacity = state.reserveCapacity;
  player.arenaReserveConsumedUnits = state.reserveConsumedUnits;
  player.maxHp = state.maxHp;
  player.arenaHpRevision = state.hpRevision;
  player.arenaAlive = Boolean(state.alive);
  player.respawnAt = state.respawnAt;
  player.spawnProtectionUntil = state.spawnProtectionUntil;
  player.arenaLifeId = state.lifeId;
  player.arenaLifecycle = state.lifecycle || (state.alive ? 'active' : 'defeated');
  player.arenaSpawnEffectStartedAt = state.spawnEffectStartedAt;
  player.arenaSessionId = state.arenaSessionId || null;
  player.arenaFrags = Number(state.frags) || 0;
  player.arenaDeaths = Number(state.deaths) || 0;
  player.arenaKdRatio = player.arenaDeaths ? player.arenaFrags / player.arenaDeaths : null;
  player.arenaSessionScores = Array.isArray(state.arenaSessionScores) ? state.arenaSessionScores.map(function(score) {
    return { userId: String(score.userId), name: score.name, color: score.color, frags: score.frags, deaths: score.deaths, kdRatio: score.kdRatio };
  }) : [];
  player.arenaLifecycleEvent = state.lifecycleEvent ? Object.assign({}, state.lifecycleEvent) : null;
  player.arenaHealingEvent = state.healingEvent ? Object.assign({}, state.healingEvent) : null;
  player.cosmeticEffects = Array.isArray(state.cosmeticEffects) ? state.cosmeticEffects.map(function(effect) {
    return { eventId: effect.eventId, effectKey: effect.effectKey, startedAt: effect.startedAt, expiresAt: effect.expiresAt };
  }) : [];
  return { roomId: roomId };
};

RoomRegistry.prototype.players = function(roomId) {
  var room = this.rooms.get(roomId);
  return room ? Array.from(room.members.values()).map(function(player) {
    var snapshot = {
      id: player.id,
      username: player.username,
      displayName: player.displayName,
      playerColor: player.playerColor,
      equippedHatId: player.equippedHatId,
      equippedWeaponId: player.equippedWeaponId,
      equippedAccessoryId: player.equippedAccessoryId,
      x: player.x,
      y: player.y,
      face: player.face,
      scene: player.scene
    };
    if (player.scene === 'arena') {
      snapshot.hp = player.hp;
      snapshot.arenaBaseHp = player.arenaBaseHp;
      snapshot.arenaReserveHp = player.arenaReserveHp;
      snapshot.arenaReserveItemKey = player.arenaReserveItemKey;
      snapshot.arenaReserveHealAmount = player.arenaReserveHealAmount;
      snapshot.arenaReserveCapacity = player.arenaReserveCapacity;
      snapshot.arenaReserveConsumedUnits = player.arenaReserveConsumedUnits;
      snapshot.maxHp = player.maxHp;
      snapshot.arenaHpRevision = player.arenaHpRevision;
      snapshot.arenaAlive = player.arenaAlive;
      snapshot.respawnAt = player.respawnAt;
      snapshot.spawnProtectionUntil = player.spawnProtectionUntil;
      snapshot.arenaLifeId = player.arenaLifeId;
      snapshot.arenaLifecycle = player.arenaLifecycle;
      snapshot.arenaSpawnEffectStartedAt = player.arenaSpawnEffectStartedAt;
      snapshot.arenaSessionId = player.arenaSessionId;
      snapshot.arenaFrags = player.arenaFrags;
      snapshot.arenaDeaths = player.arenaDeaths;
      snapshot.arenaKdRatio = player.arenaKdRatio;
      snapshot.arenaSessionScores = player.arenaSessionScores.map(function(score) { return Object.assign({}, score); });
      snapshot.arenaLifecycleEvent = player.arenaLifecycleEvent && Object.assign({}, player.arenaLifecycleEvent);
      snapshot.arenaHealingEvent = player.arenaHealingEvent && Object.assign({}, player.arenaHealingEvent);
      snapshot.cosmeticEffects = player.cosmeticEffects.filter(function(effect) { return effect.expiresAt > Date.now(); });
    }
    return snapshot;
  }) : [];
};

RoomRegistry.prototype.sceneCounts = function(roomId) {
  var counts = { lobby: 0, arena: 0, run: 0 };
  var room = this.rooms.get(roomId);
  if (room) room.members.forEach(function(player) {
    if (Object.prototype.hasOwnProperty.call(counts, player.scene)) counts[player.scene] += 1;
  });
  return counts;
};

RoomRegistry.prototype.socketsInScene = function(roomId, scene) {
  var room = this.rooms.get(roomId);
  return room ? Array.from(room.members.values()).filter(function(player) { return player.scene === scene; }).map(function(player) {
    return player.socketId;
  }) : [];
};

RoomRegistry.prototype.sceneForSocket = function(socketId) {
  var player = this.memberForSocket(socketId);
  return player ? player.scene : null;
};

RoomRegistry.prototype.memberForSocket = function(socketId) {
  var roomId = this.socketMemberships.get(String(socketId));
  var room = roomId && this.rooms.get(roomId);
  return room && room.members.get(String(socketId)) || null;
};

RoomRegistry.prototype.roomForSocket = function(socketId) {
  return this.socketMemberships.get(String(socketId)) || null;
};

RoomRegistry.prototype.roomCount = function(roomId) {
  var room = this.rooms.get(roomId);
  return room ? room.members.size : 0;
};

RoomRegistry.prototype.membershipsForUser = function(userId) {
  var membership = this.userMemberships.get(String(userId));
  if (!membership) return [];
  var room = this.rooms.get(membership.roomId);
  var player = room && room.members.get(membership.socketId);
  return player ? [{ roomId: membership.roomId, joinedAt: player.joinedAt }] : [];
};

RoomRegistry.prototype.directory = function(worldManager, now) {
  var serverTime = new Date(now === undefined ? Date.now() : now).toISOString();
  return {
    serverTime: serverTime,
    rooms: PUBLIC_ROOMS.map(definition => {
      var room = this.rooms.get(definition.id);
      var players = Array.from(room.members.values()).map(function(player) {
        return {
          id: player.id,
          username: player.username,
          displayName: player.displayName,
          playerColor: player.playerColor,
          equippedHatId: player.equippedHatId,
          equippedWeaponId: player.equippedWeaponId,
          equippedAccessoryId: player.equippedAccessoryId,
          scene: player.scene
        };
      });
      var sceneCounts = this.sceneCounts(definition.id);
      var world = worldManager && worldManager.get(definition.id);
      return { id: definition.id, label: definition.label, visibility: 'public', playerCount: players.length, maxPlayers: definition.maxPlayers, isFull: players.length >= definition.maxPlayers, worldStatus: world ? world.status : 'ready', resetAt: world && world.status === 'reset_pending' ? new Date(world.resetAt).toISOString() : null, players: players, sceneCounts: sceneCounts };
    })
  };
};

RoomRegistry.prototype.removePrivate = function(roomId) {
  var room = this.rooms.get(roomId);
  if (!room || room.visibility !== 'private' || room.members.size) return false;
  this.rooms.delete(roomId);
  return true;
};

module.exports = { RoomRegistry: RoomRegistry, MAX_PLAYERS: MAX_PLAYERS, PUBLIC_ROOMS: PUBLIC_ROOMS };