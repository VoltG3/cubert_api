var test = require('node:test');
var assert = require('node:assert/strict');
var normalizeWorldConfiguration = require('../game/worldConfig').normalizeWorldConfiguration;
var loadWorldConfiguration = require('../game/worldConfig').loadWorldConfiguration;
var pool = require('../db');
var fixture = require('./worldConfig.fixture');

test.after(function() { return pool.end(); });

test('normalizes active levels, relative spawn markers, and positive non-100 generation weights', function() {
  var config = fixture.createWorldConfiguration();
  assert.equal(config.levels.length, 3);
  var lobbyStations = config.levels.find(function(level) { return level.levelKey === 'lobby'; }).placements.filter(function(placement) { return placement.categoryKey === 'station'; });
  assert.deepEqual(lobbyStations.find(function(placement) { return placement.objectKey === 'station_hat_shop'; }).properties, { interaction: 'hats' });
  assert.deepEqual(lobbyStations.find(function(placement) { return placement.objectKey === 'station_accessory_shop'; }).properties, { interaction: 'accessories' });
  assert.deepEqual(lobbyStations.find(function(placement) { return placement.objectKey === 'station_items_shop'; }).properties, { interaction: 'items' });
  assert.deepEqual(config.healingItems.map(function(item) { return [item.itemKey, item.healAmount, item.generationWeight]; }), [
    ['apple', 5, 70], ['chicken_leg', 15, 25], ['medkit', 50, 5]
  ]);
  assert.ok(config.definitions.some(function(definition) { return definition.properties.healingItemKey === 'apple'; }));
  assert.equal(config.patterns.length, 6);
  assert.equal(config.patterns.reduce(function(total, pattern) { return total + pattern.weight; }, 0), 200);
  assert.deepEqual(config.levels.find(function(level) { return level.levelKey === 'lobby'; }).spawns, {
    start: { x: 100, y: 0 },
    return_from_arena: { x: 1680, y: 0 },
    return_from_run: { x: 2030, y: 0 }
  });
  assert.equal(config.snapshotId.length, 64);
  assert.equal(Object.isFrozen(config.levels[0].placements[0]), true);
  assert.equal(Object.isFrozen(config.patterns[0].pattern), true);
  assert.deepEqual(config.levels.find(function(level) { return level.levelKey === 'arena'; }).settings.arena, {
    maxHp: 100, respawnDelayMs: 3000, spawnProtectionMs: 2000, configurationVersion: 1
  });
});

test('loads eight unique arena spawn placements that do not overlap blocking geometry', async function() {
  var config = await loadWorldConfiguration();
  var lobbyStations = config.levels.find(function(level) { return level.levelKey === 'lobby'; }).placements.filter(function(placement) { return placement.categoryKey === 'station'; });
  assert.equal(lobbyStations.length, 7);
  assert.equal(lobbyStations.find(function(placement) { return placement.objectKey === 'station_items_shop'; }).x, 605);
  assert.equal(lobbyStations.find(function(placement) { return placement.objectKey === 'station_items_shop'; }).properties.interaction, 'items');
  assert.equal(config.healingItems.length, 3);
  assert.equal(lobbyStations.find(function(placement) { return placement.objectKey === 'station_accessory_shop'; }).x, 455);
  assert.equal(lobbyStations.find(function(placement) { return placement.objectKey === 'station_accessory_shop'; }).properties.interaction, 'accessories');
  var arena = config.levels.find(function(level) { return level.levelKey === 'arena'; });
  assert.equal(config.weapons.length, 21);
  assert.equal(config.weaponSettingsByKey.fist.maxCharges, 10);
  assert.equal(config.weaponSettingsByKey.dagger.effectDurationMs, 30000);
  var points = Object.entries(arena.spawns).filter(function(entry) { return /^arena_\d{2}$/.test(entry[0]); });
  assert.equal(points.length, 8);
  assert.equal(new Set(points.map(function(entry) { return entry[1].x + ':' + entry[1].y; })).size, 8);
  var blockers = arena.placements.filter(function(placement) { return placement.isSolid || placement.isHazard; });
  points.forEach(function(entry) {
    var point = entry[1];
    var overlaps = blockers.some(function(placement) {
      var overlapsX = point.x + 10 > placement.x && point.x - 10 < placement.x + placement.width;
      var overlapsY = point.y + 20 > placement.y && point.y < placement.y + placement.height;
      return overlapsX && overlapsY;
    });
    assert.equal(overlaps, false, entry[0] + ' must not overlap a platform or hazard');
  });
});

test('rejects invalid weights, missing spawns, and non-finite world placements', function() {
  var negativeWeight = fixture.createRawWorldConfiguration();
  negativeWeight.patterns[0].weight = -1;
  assert.throws(function() { normalizeWorldConfiguration(negativeWeight); }, /invalid metadata/i);

  var missingSpawn = fixture.createRawWorldConfiguration();
  missingSpawn.placements = missingSpawn.placements.filter(function(placement) { return placement.spawnKey !== 'return_from_run'; });
  assert.throws(function() { normalizeWorldConfiguration(missingSpawn); }, /missing spawn/i);

  var invalidPlacement = fixture.createRawWorldConfiguration();
  invalidPlacement.placements[0].x = Infinity;
  assert.throws(function() { normalizeWorldConfiguration(invalidPlacement); }, /finite number/i);

  var invalidStationAction = fixture.createRawWorldConfiguration();
  invalidStationAction.definitions.find(function(definition) { return definition.objectKey === 'station_accessory_shop'; }).definitionProperties.interaction = 'accessory';
  assert.throws(function() { normalizeWorldConfiguration(invalidStationAction); }, /unsupported action/i);

  var inactiveDefinition = fixture.createRawWorldConfiguration();
  inactiveDefinition.patternPlacements[0].definitionIsActive = 0;
  assert.throws(function() { normalizeWorldConfiguration(inactiveDefinition); }, /inactive object definition/i);

  var invalidMusic = fixture.createRawWorldConfiguration();
  invalidMusic.levels[0].musicSequenceJson.notes = [0];
  assert.throws(function() { normalizeWorldConfiguration(invalidMusic); }, /valid music sequence/i);
});