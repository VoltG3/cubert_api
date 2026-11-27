var test = require('node:test');
var assert = require('node:assert/strict');
var pool = require('../db');

test.after(function() { return pool.end(); });

test('database seeds contain 21 unique sound mappings, behavior rows, and required charge defaults', async function() {
  var rows = (await pool.execute('SELECT w.weapon_key AS weaponKey, w.name, w.icon, s.sound_key AS soundKey, s.recipe_json AS recipeJson, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id JOIN sounds s ON s.id = w.attack_sound_id WHERE w.is_active = 1 ORDER BY w.sort_order'))[0];
  assert.equal(rows.length, 21);
  assert.equal(new Set(rows.map(row => row.weaponKey)).size, 21);
  assert.equal(new Set(rows.map(row => row.soundKey)).size, 21);
  assert.equal(new Set(rows.map(row => JSON.stringify(row.recipeJson))).size, 21);

  var byKey = new Map(rows.map(row => [row.weaponKey, row]));
  assert.deepEqual([byKey.get('fist').maxCharges, byKey.get('fist').rechargeMs], [10, 3000]);
  assert.deepEqual([byKey.get('sword').maxCharges, byKey.get('sword').rechargeMs], [3, 5000]);
  assert.deepEqual([byKey.get('katana').maxCharges, byKey.get('katana').rechargeMs], [2, 8000]);
  assert.deepEqual([byKey.get('ray').maxCharges, byKey.get('ray').rechargeMs], [1, 14000]);
  assert.deepEqual([byKey.get('dagger').maxCharges, byKey.get('dagger').rechargeMs], [1, 30000]);
  assert.deepEqual(['hammer', 'dagger', 'spear', 'laser', 'rail', 'axe', 'saw'].map(key => byKey.get(key).name), [
    'Simple Spear', 'Random Cannon', 'Trident', 'Laser Spot', 'Orbital Storm', 'Pixel Bugs', 'Pulse Tile'
  ]);

  var arenaRows = (await pool.execute('SELECT max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, configuration_version AS configurationVersion FROM arena_settings WHERE arena_key = ?', ['arena']))[0];
  assert.deepEqual(arenaRows[0], { maxHp: 100, respawnDelayMs: 3000, spawnProtectionMs: 2000, configurationVersion: 1 });
});