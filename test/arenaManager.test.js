var test = require('node:test');
var assert = require('node:assert/strict');
var { ArenaManager } = require('../game/arenaManager');
var { RoomRegistry } = require('../game/roomRegistry');

var spawnPoints = [
  { spawnKey: 'arena_01', x: 100, y: 0 },
  { spawnKey: 'arena_02', x: 500, y: 0 },
  { spawnKey: 'arena_03', x: 1120, y: 0 },
  { spawnKey: 'arena_04', x: 1600, y: 0 },
  { spawnKey: 'arena_05', x: 300, y: 120 },
  { spawnKey: 'arena_06', x: 1400, y: 120 },
  { spawnKey: 'arena_07', x: 630, y: 24 },
  { spawnKey: 'arena_08', x: 1050, y: 24 }
];

function joinedRegistry(count) {
  var registry = new RoomRegistry({ idFactory: function() { return 'private-room'; } });
  var players = [];
  for (var index = 0; index < count; index += 1) {
    var player = { id: 'user-' + index, socketId: 'socket-' + index, username: 'Player ' + index };
    assert.equal(registry.join('lobby-1', player).error, undefined);
    players.push(player);
  }
  return { registry: registry, players: players };
}

test('selects distinct free arena spawns and only exposes arena state in room snapshots', function() {
  var setup = joinedRegistry(8);
  var manager = new ArenaManager({ roomRegistry: setup.registry, random: function() { return 0; }, now: function() { return 1000; } });
  var selected = new Set();
  setup.players.forEach(function(player) {
    var state = manager.enter('lobby-1', player.socketId, player.id, spawnPoints, { maxHp: 120, respawnDelayMs: 3000, spawnProtectionMs: 2000 });
    assert.ok(state.lifeId);
    selected.add(state.spawnKey);
    setup.registry.update(player.socketId, { x: state.x, y: state.y, face: 1, scene: 'arena' });
    manager.updatePosition('lobby-1', player.id, state.x, state.y, state.lifeId);
  });

  assert.equal(selected.size, 8);
  var snapshot = setup.registry.players('lobby-1');
  assert.ok(snapshot.every(player => player.hp === 120 && player.maxHp === 120 && player.arenaAlive === true));
  assert.ok(snapshot.every(player => Array.isArray(player.cosmeticEffects)));
  setup.registry.update(setup.players[0].socketId, { x: 100, y: 10, face: 1, scene: 'lobby' });
  manager.leave('lobby-1', setup.players[0].id);
  assert.equal(Object.prototype.hasOwnProperty.call(setup.registry.players('lobby-1')[0], 'hp'), false);
});

test('applies server damage, protection, defeat, stale-life rejection, and timed same-room respawn', function() {
  var setup = joinedRegistry(2);
  var now = 1000;
  var timers = [];
  var manager = new ArenaManager({
    roomRegistry: setup.registry,
    now: function() { return now; },
    random: function() { return 0; },
    setTimeoutFn: function(callback, delay) {
      var timer = { callback: callback, delay: delay, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: function(timer) { timer.cancelled = true; }
  });
  var states = setup.players.map(function(player) {
    var state = manager.enter('lobby-1', player.socketId, player.id, spawnPoints, { maxHp: 20, respawnDelayMs: 3000, spawnProtectionMs: 2000 });
    setup.registry.update(player.socketId, { x: state.x, y: state.y, face: 1, scene: 'arena' });
    return state;
  });
  var attacker = states[0];
  var target = states[1];
  var oldTargetLifeId = target.lifeId;
  assert.match(manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 10, attacker.lifeId, target.lifeId).error, /protection/);

  now += 2001;
  assert.equal(manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 10, attacker.lifeId, target.lifeId).hp, 10);
  var defeated = manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 10, attacker.lifeId, target.lifeId);
  assert.equal(defeated.defeated, true);
  assert.equal(defeated.hp, 0);
  assert.equal(defeated.respawnAt, now + 3000);
  assert.match(manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 1, attacker.lifeId, target.lifeId).error, /life has changed/);

  now += 3000;
  timers.find(timer => !timer.cancelled).callback();
  var respawned = manager.get('lobby-1', setup.players[1].id);
  assert.equal(respawned.alive, true);
  assert.equal(respawned.hp, 20);
  assert.notEqual(respawned.lifeId, oldTargetLifeId);
  assert.equal(respawned.spawnProtectionUntil, now + 2000);
  assert.equal(setup.registry.memberForSocket(setup.players[1].socketId).x, respawned.x);
  assert.match(manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 1, attacker.lifeId, oldTargetLifeId).error, /life has changed/);
  assert.equal(manager.updatePosition('lobby-1', setup.players[1].id, 900, 900, oldTargetLifeId), false);
  assert.equal(manager.get('lobby-1', setup.players[1].id).x, respawned.x);
});

test('publishes a respawn before asynchronous weapon-energy persistence completes', function() {
  var setup = joinedRegistry(2);
  var now = 1000;
  var timers = [];
  var notifications = 0;
  var finishPersistence;
  var manager = new ArenaManager({
    roomRegistry: setup.registry,
    now: function() { return now; },
    random: function() { return 0; },
    setTimeoutFn: function(callback, delay) {
      var timer = { callback: callback, delay: delay, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: function(timer) { timer.cancelled = true; },
    onChange: function() { notifications += 1; },
    onRespawn: function() { return new Promise(function(resolve) { finishPersistence = resolve; }); }
  });
  var settings = { maxHp: 20, respawnDelayMs: 3000, spawnProtectionMs: 0 };
  var attacker = manager.enter('lobby-1', setup.players[0].socketId, setup.players[0].id, spawnPoints, settings, false);
  var state = manager.enter('lobby-1', setup.players[1].socketId, setup.players[1].id, spawnPoints, settings, false);
  setup.players.forEach(function(player, index) {
    var playerState = index === 0 ? attacker : state;
    setup.registry.update(player.socketId, { x: playerState.x, y: playerState.y, face: 1, scene: 'arena' });
  });
  var defeated = manager.damage('lobby-1', setup.players[0].id, setup.players[1].id, 20, attacker.lifeId, state.lifeId);
  assert.equal(defeated.error, undefined);
  notifications = 0;
  now += 3000;

  timers[0].callback();

  assert.equal(notifications, 1);
  assert.equal(manager.get('lobby-1', setup.players[1].id).alive, true);
  finishPersistence();
});

test('rejects occupied spawn sets without placing a player inside another avatar', function() {
  var setup = joinedRegistry(2);
  var manager = new ArenaManager({ roomRegistry: setup.registry, random: function() { return 0; } });
  var first = manager.enter('lobby-1', setup.players[0].socketId, setup.players[0].id, [spawnPoints[0]], {});
  assert.equal(first.spawnKey, 'arena_01');
  assert.match(manager.enter('lobby-1', setup.players[1].socketId, setup.players[1].id, [spawnPoints[0]], {}).error, /occupied/);
});