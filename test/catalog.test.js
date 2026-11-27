var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../app');
var pool = require('../db');

test('catalog endpoints return active weapon and hat data', async function() {
  var originalExecute = pool.execute;
  var server;
  try {
    pool.execute = async function(sql) {
      if (sql.includes('FROM weapons')) return [[{
        weaponKey: 'katana', name: 'Katana', icon: '⚔️', price: 2000, weaponType: 'melee', damage: 15,
        attackRange: 72, cooldownTicks: 12, projectileSpeed: null, projectileCount: 1,
        projectileColor: null, isBigProjectile: 0, maxCharges: 2, rechargeMs: 8000, attackCooldownMs: 200,
        effectDurationMs: 700, activationDelayMs: 0, effectKey: 'katana', cosmeticEffectKey: 'energy_mark', soundId: 1, soundKey: 'melee_swing',
        soundName: 'Melee swing', soundType: 'synth', assetPath: null, synthKey: 'swing', volume: '1.000'
      }]];
      if (sql.includes('FROM hats')) return [[{ hatKey: 'cap', name: 'Red Cap', price: 40, renderKey: 'cap' }]];
      if (sql.includes('FROM object_categories')) return [[{ id: 1, categoryKey: 'hazard', name: 'Hazard', description: 'Damages players.' }]];
      if (sql.includes('FROM game_object_definitions')) return [[{ objectKey: 'hazard_spike_small_red', categoryKey: 'hazard', name: 'Small red spike', renderType: 'triangle', iconKey: null, color: '#f05', width: 24, height: 18, isSolid: 0, isCollectible: 0, isHazard: 1, isActive: 1, propertiesJson: { damage: 25 } }]];
      if (sql.includes('FROM game_levels')) return [[{ id: 1, levelKey: 'lobby', name: 'Lobby', generationType: 'static', worldWidth: 2300, version: 2, isActive: 1, settingsJson: {}, musicSequenceId: 2, musicSequenceKey: 'background_lobby', musicSequenceName: 'Lobby', musicIntervalMs: 300, musicSequenceJson: { notes: [110, 165] } }]];
      if (sql.includes('FROM level_object_placements')) return [[{ levelKey: 'lobby', id: 5, objectKey: 'station_hat_shop', categoryKey: 'station', objectName: 'Hat shop', renderType: 'station', iconKey: 'hat-shop', color: '#0ff', definitionWidth: 90, definitionHeight: 90, isSolid: 0, isCollectible: 0, isHazard: 0, definitionProperties: { interaction: 'hats' }, x: 305, y: 0, widthOverride: null, heightOverride: null, propertiesJson: null, sortOrder: 1, spawnKey: null, relativeToPlacementId: null, relativeOffsetX: 0, relativeOffsetY: 0 }]];
      if (sql.includes('FROM generation_patterns')) return [[{ id: 9, levelKey: 'run', patternKey: 'small-red-spike', name: 'Small red spike', weight: '18.00', isActive: 0, width: 300, patternType: 'fixed', version: 1, patternJson: {} }]];
      if (sql.includes('FROM generation_pattern_placements')) return [[]];
      if (sql.includes('FROM sounds')) return [[{ soundKey: 'err', name: 'Error', assetPath: null, soundType: 'synth', synthKey: 'err', volume: '1.000', recipeJson: { events: [{ kind: 'oscillator', frequency: 150, durationMs: 200, type: 'square', volume: 0.06 }] }, durationMs: 200 }]];
      if (sql.includes('FROM music_sequences')) return [[{ id: 2, sequenceKey: 'background_lobby', name: 'Background', intervalMs: 300, sequenceJson: { notes: [110, 165] } }]];
      throw new Error('Unexpected catalog query.');
    };
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port;

    var weapons = await fetch(base + '/api/catalog/weapons');
    assert.equal(weapons.status, 200);
    assert.deepEqual(await weapons.json(), { data: [{
      weaponKey: 'katana', name: 'Katana', icon: '⚔️', price: 2000, weaponType: 'melee', damage: 15,
      attackRange: 72, cooldownTicks: 12, projectileSpeed: null, projectileCount: 1,
      projectileColor: null, isBigProjectile: false,
      maxCharges: 2, rechargeMs: 8000, attackCooldownMs: 200, effectDurationMs: 700, activationDelayMs: 0,
      effectKey: 'katana', cosmeticEffectKey: 'energy_mark',
      attackSound: { soundId: 1, soundKey: 'melee_swing', name: 'Melee swing', soundType: 'synth', assetPath: null, synthKey: 'swing', volume: 1, recipe: null, durationMs: null }
    }] });

    var hats = await fetch(base + '/api/catalog/hats');
    assert.equal(hats.status, 200);
    assert.deepEqual(await hats.json(), { data: [{ hatKey: 'cap', name: 'Red Cap', price: 40, renderKey: 'cap' }] });
    var sounds = await fetch(base + '/api/catalog/sounds');
    assert.equal(sounds.status, 200);
    assert.deepEqual(await sounds.json(), {
      data: [{ soundKey: 'err', name: 'Error', assetPath: null, soundType: 'synth', synthKey: 'err', volume: 1, recipe: { events: [{ kind: 'oscillator', frequency: 150, durationMs: 200, type: 'square', volume: 0.06 }] }, durationMs: 200, aliases: ['error'] }],
      music: [{ sequenceId: '2', sequenceKey: 'background_lobby', name: 'Background', intervalMs: 300, sequence: { notes: [110, 165] } }]
    });

    var objects = await fetch(base + '/api/catalog/objects');
    assert.equal(objects.status, 200);
    assert.deepEqual(await objects.json(), {
      categories: [{ id: 1, key: 'hazard', name: 'Hazard', description: 'Damages players.' }],
      definitions: [{ objectKey: 'hazard_spike_small_red', categoryKey: 'hazard', name: 'Small red spike', renderType: 'triangle', iconKey: null, color: '#f05', width: 24, height: 18, isSolid: false, isCollectible: false, isHazard: true, isActive: true, properties: { damage: 25 } }]
    });

    var levels = await fetch(base + '/api/catalog/levels');
    assert.equal(levels.status, 200);
    assert.deepEqual(await levels.json(), { data: [{ levelKey: 'lobby', name: 'Lobby', generationType: 'static', worldWidth: 2300, version: 2, isActive: true, settings: {}, musicSequence: { sequenceId: '2', sequenceKey: 'background_lobby', name: 'Lobby', intervalMs: 300, sequence: { notes: [110, 165] } }, placements: [{ id: '5', objectKey: 'station_hat_shop', categoryKey: 'station', name: 'Hat shop', renderType: 'station', iconKey: 'hat-shop', color: '#0ff', x: 305, y: 0, width: 90, height: 90, isSolid: false, isCollectible: false, isHazard: false, properties: { interaction: 'hats' }, sortOrder: 1, spawnKey: null, relativeToPlacementId: null, relativeOffsetX: 0, relativeOffsetY: 0 }], spawns: {} }] });

    var patterns = await fetch(base + '/api/catalog/generation-patterns');
    assert.equal(patterns.status, 200);
    assert.deepEqual(await patterns.json(), { data: [{ id: '9', levelKey: 'run', patternKey: 'small-red-spike', name: 'Small red spike', weight: 18, isActive: false, width: 300, patternType: 'fixed', version: 1, pattern: {}, placements: [] }] });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
  }
});
