var test = require('node:test');
var assert = require('node:assert/strict');
var generateChunk = require('../game/chunkGenerator').generateChunk;
var fixture = require('./worldConfig.fixture');

function world(config) {
  return { id: 'world-test', seed: 'repeatable-seed', generatorVersion: config.generatorVersion, config: config };
}

test('generates deterministic weighted fixed and procedural placements with an initial safe zone', function() {
  var config = fixture.createWorldConfiguration();
  var firstWorld = world(config);
  var first = generateChunk(firstWorld, 0);
  var repeat = generateChunk(firstWorld, 0);
  assert.deepEqual(repeat, first);
  assert.equal(first.snapshotId, config.snapshotId);
  assert.equal(first.width, 1024);
  assert.equal(first.objects.every(function(object) { return object.x >= config.safeWidth; }), true);
  assert.equal(new Set(first.objects.map(function(object) { return object.id; })).size, first.objects.length);
  assert.equal(first.objects.every(function(object) { return object.id.startsWith('world-test:pattern:'); }), true);
});

test('checkpointed distant chunks are independent of request order and preserve orb IDs', function() {
  var config = fixture.createWorldConfiguration();
  var directWorld = world(config);
  var direct = generateChunk(directWorld, 40);
  var sequentialWorld = world(config);
  generateChunk(sequentialWorld, 20);
  var sequential = generateChunk(sequentialWorld, 40);
  assert.deepEqual(sequential, direct);
  var orbs = direct.objects.filter(function(object) { return object.type === 'orb'; });
  assert.equal(new Set(orbs.map(function(orb) { return orb.id; })).size, orbs.length);
});

test('rejects a missing active pattern set and unsupported chunk bounds', function() {
  var config = fixture.createWorldConfiguration();
  var invalid = Object.assign({}, config, { patterns: config.patterns.map(function(pattern) { return Object.assign({}, pattern, { weight: 0 }); }) });
  assert.throws(function() { generateChunk(world(invalid), 0); }, /positive-weight/i);
  assert.throws(function() { generateChunk(world(config), -1); }, RangeError);
  assert.throws(function() { generateChunk(world(config), 100001); }, RangeError);
});