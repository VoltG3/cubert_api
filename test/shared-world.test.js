var test = require('node:test');
var assert = require('node:assert/strict');
var { RoomRegistry, PUBLIC_ROOMS } = require('../game/roomRegistry');
var { WorldManager, GRACE_PERIOD_MS } = require('../game/worldManager');
var { generateChunk } = require('../game/chunkGenerator');
var createWorldConfiguration = require('./worldConfig.fixture').createWorldConfiguration;

function createClock(start) {
  var now = start || 1000;
  var timers = [];
  return {
    now: function() { return now; },
    setTimeout: function(callback, delay) {
      var timer = { callback: callback, at: now + delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: function(timer) { timer.cleared = true; },
    advance: function(milliseconds) {
      now += milliseconds;
      timers.filter(timer => !timer.cleared && timer.at <= now).forEach(function(timer) {
        timer.cleared = true;
        timer.callback();
      });
    }
  };
}

function player(id, socketId, scene) {
  return { id: id, socketId: socketId, username: 'Player ' + id, playerColor: '#123ABC', scene: scene || 'lobby' };
}

test('registry exposes exactly six public rooms and atomically caps unique accounts', function() {
  var registry = new RoomRegistry({ idFactory: () => 'private-token-123456789012' });
  assert.deepEqual(PUBLIC_ROOMS.map(room => room.id), ['lobby-1', 'lobby-2', 'lobby-3', 'lobby-4', 'lobby-5', 'lobby-6']);
  assert.equal(registry.directory().rooms.length, 6);
  assert.equal(registry.directory().rooms.every(room => room.playerCount === 0 && room.maxPlayers === 8), true);

  var joined = Array.from({ length: 8 }, (_, index) => registry.join('lobby-1', player(index + 1, 'socket-' + index)));
  assert.equal(joined.every(result => !result.error), true);
  assert.match(registry.join('lobby-1', player(9, 'socket-9')).error, /Room is full/);
  assert.match(registry.join('lobby-2', player(1, 'another-tab')).error, /already connected/);
  assert.equal(registry.roomCount('lobby-1'), 8);
});

test('default private room IDs are eight URL-safe characters and generated collisions are retried', function() {
  var defaultRegistry = new RoomRegistry();
  var generatedId = defaultRegistry.createPrivate(1);
  assert.match(generatedId, /^[A-Za-z0-9_-]{8}$/);

  var generated = ['lobby-1', 'a1B2c3D4'];
  var registry = new RoomRegistry({ idFactory: () => generated.shift() });
  assert.equal(registry.createPrivate(2), 'a1B2c3D4');
});

test('public directory shows safe player presence, scene totals, and no private room IDs', function() {
  var registry = new RoomRegistry({ idFactory: () => 'private-token-123456789012' });
  var privateRoom = registry.createPrivate(7);
  registry.join('lobby-1', player(7, 'socket-7', 'lobby'));
  registry.join('lobby-1', player(8, 'socket-8', 'run'));
  registry.update('socket-8', { x: 200, y: 80, face: 1, scene: 'run' });
  registry.update('socket-7', { x: 900, y: 120, face: -1, scene: 'arena' });

  var directory = registry.directory();
  assert.equal(directory.rooms.length, 6);
  assert.equal(JSON.stringify(directory).includes(privateRoom), false);
  var lobby = directory.rooms[0];
  assert.deepEqual(lobby.sceneCounts, { lobby: 0, arena: 1, run: 1 });
  assert.deepEqual(lobby.players[0], {
    id: 7,
    username: 'Player 7',
    displayName: 'Player 7',
    playerColor: '#123ABC',
    equippedHatId: 'none',
    equippedWeaponId: 'fist',
    equippedAccessoryId: 'duck_beak',
    scene: 'arena'
  });
  assert.equal(Object.prototype.hasOwnProperty.call(lobby.players[0], 'x'), false);
});

test('world reset grace period cancels on rejoin and expires into a fresh public world', function() {
  var clock = createClock();
  var registry = new RoomRegistry();
  var worldManager = new WorldManager({ roomRegistry: registry, now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout, seedFactory: (() => { var seed = 0; return () => 'seed-' + (++seed); })() });
  var config = createWorldConfiguration();
  registry.join('lobby-1', player(1, 'socket-1'));
  var original = worldManager.join('lobby-1', 'public', config);
  registry.leave('socket-1');
  worldManager.leave('lobby-1', registry.roomCount('lobby-1'));
  assert.equal(worldManager.get('lobby-1').status, 'reset_pending');
  assert.equal(worldManager.get('lobby-1').resetAt, 1000 + GRACE_PERIOD_MS);

  clock.advance(30000);
  registry.join('lobby-1', player(1, 'socket-2'));
  var resumed = worldManager.join('lobby-1', 'public', config);
  assert.equal(resumed.id, original.id);
  assert.equal(resumed.seed, original.seed);
  assert.equal(resumed.status, 'active');

  registry.leave('socket-2');
  worldManager.leave('lobby-1', 0);
  clock.advance(GRACE_PERIOD_MS - 1);
  assert.equal(worldManager.get('lobby-1').id, original.id);
  clock.advance(1);
  assert.equal(worldManager.get('lobby-1'), null);
  assert.ok(registry.rooms.has('lobby-1'));
  registry.join('lobby-1', player(2, 'socket-3'));
  var fresh = worldManager.join('lobby-1', 'public', config);
  assert.notEqual(fresh.id, original.id);
  assert.equal(fresh.seed, 'seed-2');
  worldManager.shutdown();
});

test('private room definitions are removed after the empty world expires', function() {
  var clock = createClock();
  var registry = new RoomRegistry({ idFactory: () => 'private-token-123456789012' });
  var roomId = registry.createPrivate(1);
  var manager = new WorldManager({ roomRegistry: registry, now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout });
  var config = createWorldConfiguration();
  registry.join(roomId, player(1, 'private-socket'));
  manager.join(roomId, 'private', config);
  registry.leave('private-socket');
  manager.leave(roomId, 0);
  clock.advance(GRACE_PERIOD_MS);
  assert.equal(registry.rooms.has(roomId), false);
  assert.equal(manager.get(roomId), null);
});

test('chunk geometry and object IDs are deterministic, world-scoped, and bounded', function() {
  var registry = new RoomRegistry();
  var manager = new WorldManager({ roomRegistry: registry, seedFactory: () => 'stable-seed' });
  var world = manager.join('lobby-1', 'public', createWorldConfiguration());
  var first = generateChunk(world, 4);
  var repeat = generateChunk(world, 4);
  assert.deepEqual(repeat, first);
  assert.equal(first.startX, 4096);
  assert.equal(first.width, 1024);
  assert.equal(new Set(first.objects.map(object => object.id)).size, first.objects.length);

  var separateWorld = Object.assign({}, world, { id: 'other-world', seed: 'other-seed', patternIndex: undefined });
  var independent = generateChunk(separateWorld, 4);
  assert.notDeepEqual(independent.objects, first.objects);
  assert.throws(() => generateChunk(world, -1), RangeError);
  assert.throws(() => generateChunk(world, 100001), RangeError);
  manager.shutdown();
});

test('reserves shared orb pickups once, validates proximity, and filters collected orbs from chunks', function() {
  var registry = new RoomRegistry();
  var manager = new WorldManager({ roomRegistry: registry, seedFactory: () => 'shared-orb-seed' });
  var world = manager.join('lobby-1', 'public', createWorldConfiguration());
  var chunk;
  var orb;
  for (var index = 0; index < 50 && !orb; index += 1) {
    chunk = generateChunk(world, index);
    orb = chunk.objects.find(object => object.type === 'orb');
  }
  assert.ok(orb, 'seeded chunk should include a server-generated orb');

  var distant = manager.reserveOrb('lobby-1', world.id, orb.id, { id: 1, x: orb.centerX + 100, y: orb.heightAboveGround, scene: 'run' });
  assert.match(distant.error, /not available/);
  var notRunning = manager.reserveOrb('lobby-1', world.id, orb.id, { id: 1, x: orb.centerX, y: orb.heightAboveGround, scene: 'lobby' });
  assert.match(notRunning.error, /not available/);

  var player = { id: 1, x: orb.centerX, y: orb.heightAboveGround, scene: 'run' };
  var reservation = manager.reserveOrb('lobby-1', world.id, orb.id, player);
  assert.equal(reservation.orb.id, orb.id);
  assert.equal(manager.reserveOrb('lobby-1', world.id, orb.id, player).pending, true);
  assert.equal(manager.completeOrb('lobby-1', world.id, orb.id, 1, { balance: 1 }), true);
  assert.equal(manager.filterChunk('lobby-1', chunk).objects.some(object => object.id === orb.id), false);
  assert.deepEqual(manager.reserveOrb('lobby-1', world.id, orb.id, player), {
    collected: true,
    userId: '1',
    result: { balance: 1 }
  });
  assert.deepEqual(manager.reserveOrb('lobby-1', world.id, orb.id, { ...player, id: 2 }), {
    alreadyCollected: true,
    userId: '1'
  });
  manager.shutdown();
});

test('generates healing pickups from the active item catalog and claims each once within server-held proximity', function() {
  var registry = new RoomRegistry();
  var manager = new WorldManager({ roomRegistry: registry, seedFactory: () => 'healing-item-seed' });
  var world = manager.join('lobby-1', 'public', createWorldConfiguration());
  var chunk;
  var pickup;
  for (var index = 0; index < 120 && !pickup; index += 1) {
    chunk = generateChunk(world, index);
    pickup = chunk.objects.find(object => object.type === 'healing_item');
  }
  assert.ok(pickup, 'the deterministic catalog seed should generate a healing item');
  assert.ok(['apple', 'chicken_leg', 'medkit'].includes(pickup.itemKey));

  var distant = manager.reserveHealingItem('lobby-1', world.id, pickup.id, { id: 1, x: pickup.centerX + 100, y: pickup.heightAboveGround, scene: 'run' });
  assert.match(distant.error, /not available/);
  var wrongScene = manager.reserveHealingItem('lobby-1', world.id, pickup.id, { id: 1, x: pickup.centerX, y: pickup.heightAboveGround, scene: 'arena' });
  assert.match(wrongScene.error, /not available/);

  var player = { id: 1, x: pickup.centerX, y: pickup.heightAboveGround, scene: 'run' };
  var reservation = manager.reserveHealingItem('lobby-1', world.id, pickup.id, player);
  assert.equal(reservation.pickup.id, pickup.id);
  assert.equal(manager.reserveHealingItem('lobby-1', world.id, pickup.id, player).pending, true);
  assert.equal(manager.completeHealingItem('lobby-1', world.id, pickup.id, 1, pickup.itemKey, { collectorId: '1' }), true);
  assert.equal(manager.filterChunk('lobby-1', chunk).objects.some(object => object.id === pickup.id), false);
  assert.deepEqual(manager.reserveHealingItem('lobby-1', world.id, pickup.id, player), {
    alreadyCollected: true,
    userId: '1',
    itemKey: pickup.itemKey
  });
  assert.ok(manager.bootstrap('lobby-1').collectedHealingItemIds.includes(pickup.id));
  manager.shutdown();
});

test('personal single-player worlds use the same generator and preserve their seed during rejoin grace', function() {
  var clock = createClock();
  var manager = new WorldManager({ now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout, seedFactory: () => 'personal-seed' });
  var config = createWorldConfiguration();
  var first = manager.join('solo-run:1', 'solo', config);
  var initialChunk = generateChunk(first, 0);
  assert.equal(initialChunk.snapshotId, config.snapshotId);
  manager.leave('solo-run:1', 0);
  var resumed = manager.join('solo-run:1', 'solo', first.config);
  assert.equal(resumed.id, first.id);
  assert.equal(resumed.seed, first.seed);
  manager.shutdown();
});

test('all configured healing item types appear with stable non-healing objects and support future catalog entries', function() {
  var configuration = createWorldConfiguration();
  var enabledTypes = new Set();
  var generatedWorld = { id: 'catalog-world', seed: 'all-healing-item-types', generatorVersion: configuration.generatorVersion, config: configuration };
  for (var index = 0; index < 1500 && enabledTypes.size < 3; index += 1) {
    generateChunk(generatedWorld, index).objects.forEach(function(object) {
      if (object.type === 'healing_item') enabledTypes.add(object.itemKey);
    });
  }
  assert.deepEqual(Array.from(enabledTypes).sort(), ['apple', 'chicken_leg', 'medkit']);

  var baseline = JSON.parse(JSON.stringify(configuration));
  baseline.patterns.find(function(pattern) { return pattern.patternKey === 'default-generation'; }).pattern.healingItemChance = 0;
  var baselineWorld = { id: 'same-world', seed: 'same-seed', generatorVersion: configuration.generatorVersion, config: baseline };
  var itemWorld = { id: 'same-world', seed: 'same-seed', generatorVersion: configuration.generatorVersion, config: configuration };
  for (var chunkIndex = 0; chunkIndex < 40; chunkIndex += 1) {
    var before = generateChunk(baselineWorld, chunkIndex).objects.filter(object => object.type !== 'healing_item');
    var after = generateChunk(itemWorld, chunkIndex).objects.filter(object => object.type !== 'healing_item');
    assert.deepEqual(after, before, 'healing generation must not alter existing hazard, platform, or orb distributions');
  }

  var futureConfiguration = JSON.parse(JSON.stringify(configuration));
  futureConfiguration.snapshotId = 'f'.repeat(64);
  futureConfiguration.healingItems = [{ itemKey: 'future_berry', name: 'Future Berry', price: 2, healAmount: 2, sortOrder: 4, iconKey: 'berry', isActive: true, generationEnabled: true, generationWeight: 100 }];
  futureConfiguration.definitions = futureConfiguration.definitions.filter(function(definition) {
    return !(definition.properties && definition.properties.healingItemKey);
  });
  var futureWorld = { id: 'future-world', seed: 'future-catalog-entry', generatorVersion: futureConfiguration.generatorVersion, config: futureConfiguration };
  var futurePickup;
  for (var futureIndex = 0; futureIndex < 40 && !futurePickup; futureIndex += 1) {
    futurePickup = generateChunk(futureWorld, futureIndex).objects.find(object => object.type === 'healing_item');
  }
  assert.ok(futurePickup);
  assert.equal(futurePickup.itemKey, 'future_berry');
  assert.equal(futurePickup.iconKey, 'berry');
});