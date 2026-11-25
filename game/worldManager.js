var crypto = require('crypto');
var { generateChunk, MIN_CHUNK_INDEX, MAX_CHUNK_INDEX } = require('./chunkGenerator');

var GRACE_PERIOD_MS = 60 * 1000;
var WORLD_CONFIG = Object.freeze({
  profileId: 'supported-spikes-v1',
  profileVersion: 1,
  generatorVersion: 'cubert-chunks-v1',
  chunkWidth: 1024,
  supportedPatterns: Object.freeze([
    Object.freeze({ key: 'low-spike', weight: 50, height: 18, damage: 25 }),
    Object.freeze({ key: 'high-spike', weight: 50, height: 44, damage: 30 })
  ]),
  orbChance: 0.55
});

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

WorldManager.prototype.join = function(roomId, visibility) {
  var world = this.worlds.get(roomId);
  if (!world) {
    world = {
      id: crypto.randomUUID(),
      roomId: roomId,
      seed: this.seedFactory(),
      status: 'active',
      resetAt: null,
      createdAt: this.now(),
      generatorVersion: WORLD_CONFIG.generatorVersion,
      profileId: WORLD_CONFIG.profileId,
      profileVersion: WORLD_CONFIG.profileVersion,
      config: WORLD_CONFIG,
      visibility: visibility || 'public',
      pendingOrbs: new Map(),
      collectedOrbs: new Map(),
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
    profileId: world.profileId,
    profileVersion: world.profileVersion,
    config: {
      chunkWidth: world.config.chunkWidth,
      supportedPatterns: world.config.supportedPatterns.map(pattern => ({ ...pattern })),
      orbChance: world.config.orbChance
    },
    collectedOrbIds: Array.from(world.collectedOrbs.keys()),
    status: world.status,
    resetAt: world.resetAt === null ? null : new Date(world.resetAt).toISOString(),
    serverTime: new Date(this.now()).toISOString()
  };
};

WorldManager.prototype.reserveOrb = function(roomId, worldId, orbId, player) {
  var world = this.worlds.get(roomId);
  if (!world || world.id !== worldId || typeof orbId !== 'string' || !player || player.scene !== 'run' ||
    !Number.isFinite(player.x) || !Number.isFinite(player.y)) return { error: 'Orb is not available.' };

  var collected = world.collectedOrbs.get(orbId);
  if (collected) {
    if (collected.userId === String(player.id)) return { collected: true, userId: collected.userId, result: collected.result };
    return { error: 'Orb is not available.' };
  }
  var pendingUserId = world.pendingOrbs.get(orbId);
  if (pendingUserId) return { pending: true };

  var centerIndex = Math.floor(Math.max(0, player.x) / world.config.chunkWidth);
  var firstIndex = Math.max(MIN_CHUNK_INDEX, centerIndex - 1);
  var lastIndex = Math.min(MAX_CHUNK_INDEX, centerIndex + 1);
  var orb = null;
  for (var chunkIndex = firstIndex; chunkIndex <= lastIndex && !orb; chunkIndex += 1) {
    orb = generateChunk(world, chunkIndex).objects.find(object => object.type === 'orb' && object.id === orbId) || null;
  }
  if (!orb || Math.hypot(orb.x - player.x, orb.heightAboveGround - player.y) > 32) return { error: 'Orb is not available.' };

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

WorldManager.prototype.filterChunk = function(roomId, chunk) {
  var world = this.worlds.get(roomId);
  if (!world || !chunk || chunk.worldId !== world.id || !Array.isArray(chunk.objects) || !world.collectedOrbs.size) return chunk;
  return Object.assign({}, chunk, {
    objects: chunk.objects.filter(object => object.type !== 'orb' || !world.collectedOrbs.has(object.id))
  });
};

WorldManager.prototype.shutdown = function() {
  this.worlds.forEach(world => { if (world.timer) this.clearTimeoutFn(world.timer); });
  this.worlds.clear();
};

module.exports = { WorldManager: WorldManager, GRACE_PERIOD_MS: GRACE_PERIOD_MS, WORLD_CONFIG: WORLD_CONFIG };