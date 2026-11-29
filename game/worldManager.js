var crypto = require('crypto');
var { generateChunk, MIN_CHUNK_INDEX, MAX_CHUNK_INDEX } = require('./chunkGenerator');
var { deepFreeze, GENERATOR_VERSION } = require('./worldConfig');

var GRACE_PERIOD_MS = 60 * 1000;

function WorldManager({ roomRegistry, onChange, now, setTimeoutFn, clearTimeoutFn, seedFactory, gracePeriodMs } = {}) {
  this.roomRegistry = roomRegistry;
  this.onChange = onChange || function() {};
  this.now = now || Date.now;
  this.setTimeoutFn = setTimeoutFn || setTimeout;
  this.clearTimeoutFn = clearTimeoutFn || clearTimeout;
  this.seedFactory = seedFactory || function() { return crypto.randomBytes(32).toString('hex'); };
  this.gracePeriodMs = gracePeriodMs === undefined ? GRACE_PERIOD_MS : gracePeriodMs;
  this.worlds = new Map();
}

WorldManager.prototype.get = function(roomId) {
  return this.worlds.get(roomId) || null;
};

WorldManager.prototype.join = function(roomId, visibility, configuration) {
  var world = this.worlds.get(roomId);
  if (!world) {
    if (!configuration || configuration.generatorVersion !== GENERATOR_VERSION || typeof configuration.snapshotId !== 'string' ||
      !Array.isArray(configuration.levels) || !Array.isArray(configuration.patterns) || !Array.isArray(configuration.definitions)) {
      throw new TypeError('A validated world configuration snapshot is required to create a world.');
    }
    var configSnapshot = deepFreeze(JSON.parse(JSON.stringify(configuration)));
    world = {
      id: crypto.randomUUID(),
      roomId: roomId,
      seed: this.seedFactory(),
      status: 'active',
      resetAt: null,
      createdAt: this.now(),
      generatorVersion: configSnapshot.generatorVersion,
      snapshotId: configSnapshot.snapshotId,
      config: configSnapshot,
      visibility: visibility || 'public',
      pendingOrbs: new Map(),
      collectedOrbs: new Map(),
      pendingHealingItems: new Map(),
      collectedHealingItems: new Map(),
      timer: null
    };
    this.worlds.set(roomId, world);
    this.onChange(roomId);
    return world;
  }
  if (world.status === 'reset_pending') {
    if (world.timer) this.clearTimeoutFn(world.timer);
    world.timer = null;
    world.resetAt = null;
    world.status = 'active';
    this.onChange(roomId);
  }
  return world;
};

WorldManager.prototype.leave = function(roomId, playerCount) {
  var world = this.worlds.get(roomId);
  if (!world || playerCount !== 0 || world.status === 'reset_pending') return;
  world.status = 'reset_pending';
  world.resetAt = this.now() + this.gracePeriodMs;
  var expectedWorldId = world.id;
  world.timer = this.setTimeoutFn(() => {
    var current = this.worlds.get(roomId);
    if (!current || current.id !== expectedWorldId || current.status !== 'reset_pending') return;
    if (this.roomRegistry.roomCount(roomId) !== 0) {
      current.status = 'active';
      current.resetAt = null;
      current.timer = null;
      this.onChange(roomId);
      return;
    }
    current.status = 'closed';
    current.timer = null;
    this.worlds.delete(roomId);
    if (current.visibility === 'private') this.roomRegistry.removePrivate(roomId);
    this.onChange(roomId);
  }, this.gracePeriodMs);
  this.onChange(roomId);
};

WorldManager.prototype.bootstrap = function(roomId) {
  var world = this.worlds.get(roomId);
  if (!world) return null;
  return {
    worldId: world.id,
    seed: world.seed,
    generatorVersion: world.generatorVersion,
    snapshotId: world.snapshotId,
    config: world.config,
    collectedOrbIds: Array.from(world.collectedOrbs.keys()),
    collectedHealingItemIds: Array.from(world.collectedHealingItems.keys()),
    status: world.status,
    resetAt: world.resetAt === null ? null : new Date(world.resetAt).toISOString(),
    serverTime: new Date(this.now()).toISOString()
  };
};

WorldManager.prototype.reserveOrb = function(roomId, worldId, orbId, player) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || typeof orbId !== 'string' || !player) return { error: 'Orb is not available.' };

  var collected = world.collectedOrbs.get(orbId);
  if (collected) {
    if (collected.userId === String(player.id)) return { collected: true, userId: collected.userId, result: collected.result };
    return { alreadyCollected: true, userId: collected.userId };
  }
  if (player.scene !== 'run' || !Number.isFinite(player.x) || !Number.isFinite(player.y)) return { error: 'Orb is not available.' };
  var pendingUserId = world.pendingOrbs.get(orbId);
  if (pendingUserId) return { pending: true };

  var centerIndex = Math.floor(Math.max(0, player.x) / world.config.chunkWidth);
  var firstIndex = Math.max(MIN_CHUNK_INDEX, centerIndex - 1);
  var lastIndex = Math.min(MAX_CHUNK_INDEX, centerIndex + 1);
  var orb = null;
  for (var chunkIndex = firstIndex; chunkIndex <= lastIndex && !orb; chunkIndex += 1) {
    orb = generateChunk(world, chunkIndex).objects.find(object => object.type === 'orb' && object.id === orbId) || null;
  }
  if (!orb || Math.hypot(orb.centerX - player.x, orb.heightAboveGround - player.y) > 32) return { error: 'Orb is not available.' };

  world.pendingOrbs.set(orbId, String(player.id));
  return { world: world, orb: orb };
};

WorldManager.prototype.completeOrb = function(roomId, worldId, orbId, userId, result) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || world.pendingOrbs.get(orbId) !== String(userId)) return false;
  world.pendingOrbs.delete(orbId);
  world.collectedOrbs.set(orbId, { userId: String(userId), result: result });
  this.onChange(roomId);
  return true;
};

WorldManager.prototype.releaseOrb = function(roomId, worldId, orbId, userId) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || world.pendingOrbs.get(orbId) !== String(userId)) return false;
  world.pendingOrbs.delete(orbId);
  return true;
};

WorldManager.prototype.reserveHealingItem = function(roomId, worldId, pickupId, player) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || typeof pickupId !== 'string' || !player) return { error: 'Healing item is not available.' };
  var collected = world.collectedHealingItems.get(pickupId);
  if (collected) return { alreadyCollected: true, userId: collected.userId, itemKey: collected.itemKey };
  if (player.scene !== 'run' || !Number.isFinite(player.x) || !Number.isFinite(player.y)) return { error: 'Healing item is not available.' };
  if (world.pendingHealingItems.has(pickupId)) return { pending: true };

  var centerIndex = Math.floor(Math.max(0, player.x) / world.config.chunkWidth);
  var firstIndex = Math.max(MIN_CHUNK_INDEX, centerIndex - 1);
  var lastIndex = Math.min(MAX_CHUNK_INDEX, centerIndex + 1);
  var pickup = null;
  for (var chunkIndex = firstIndex; chunkIndex <= lastIndex && !pickup; chunkIndex += 1) {
    pickup = generateChunk(world, chunkIndex).objects.find(function(object) {
      return object.type === 'healing_item' && object.id === pickupId &&
        Array.isArray(world.config.healingItems) && world.config.healingItems.some(function(item) {
          return item.itemKey === object.itemKey && item.isActive && item.generationEnabled;
        });
    }) || null;
  }
  if (!pickup || Math.hypot(pickup.centerX - player.x, pickup.heightAboveGround - player.y) > 32) return { error: 'Healing item is not available.' };
  world.pendingHealingItems.set(pickupId, String(player.id));
  return { world: world, pickup: pickup };
};

WorldManager.prototype.completeHealingItem = function(roomId, worldId, pickupId, userId, itemKey, result) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || world.pendingHealingItems.get(pickupId) !== String(userId)) return false;
  world.pendingHealingItems.delete(pickupId);
  world.collectedHealingItems.set(pickupId, { userId: String(result && result.collectorId || userId), itemKey: itemKey, result: result });
  this.onChange(roomId);
  return true;
};

WorldManager.prototype.releaseHealingItem = function(roomId, worldId, pickupId, userId) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || world.pendingHealingItems.get(pickupId) !== String(userId)) return false;
  world.pendingHealingItems.delete(pickupId);
  return true;
};

WorldManager.prototype.filterChunk = function(roomId, chunk) {
  var world = this.worlds.get(roomId);
  if (!world || !chunk || chunk.worldId !== world.id || !Array.isArray(chunk.objects) || (!world.collectedOrbs.size && !world.collectedHealingItems.size)) return chunk;
  return Object.assign({}, chunk, {
    objects: chunk.objects.filter(object =>
      (object.type !== 'orb' || !world.collectedOrbs.has(object.id)) &&
      (object.type !== 'healing_item' || !world.collectedHealingItems.has(object.id))
    )
  });
};

WorldManager.prototype.shutdown = function() {
  this.worlds.forEach(world => { if (world.timer) this.clearTimeoutFn(world.timer); });
  this.worlds.clear();
};

module.exports = { WorldManager: WorldManager, GRACE_PERIOD_MS: GRACE_PERIOD_MS };