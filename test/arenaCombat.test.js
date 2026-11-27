var test = require('node:test');
var assert = require('node:assert/strict');
var { attackRange, selectTarget } = require('../game/arenaCombat');

test('selects only the nearest live player in the attacker facing and within melee range', function() {
  var attacker = { id: 1, scene: 'arena', x: 100, y: 10, face: 1 };
  var result = selectTarget(attacker, [
    { id: 2, scene: 'arena', x: 125, y: 10, arenaAlive: true },
    { id: 3, scene: 'arena', x: 130, y: 10, arenaAlive: true },
    { id: 4, scene: 'arena', x: 90, y: 10, arenaAlive: true },
    { id: 5, scene: 'lobby', x: 115, y: 10, arenaAlive: true },
    { id: 6, scene: 'arena', x: 115, y: 10, arenaAlive: false },
    { id: 7, scene: 'arena', x: 115, y: 80, arenaAlive: true }
  ], { weaponType: 'melee', attackRange: 40 });
  assert.equal(result.target.id, 2);
  assert.equal(result.distance, 25);
  assert.equal(result.range, 40);
  assert.equal(selectTarget(Object.assign({}, attacker, { face: -1 }), [{ id: 2, scene: 'arena', x: 125, y: 10, arenaAlive: true }], { weaponType: 'melee', attackRange: 40 }), null);
});

test('derives bounded server-side projectile range from catalog speed and enforces vertical alignment', function() {
  assert.equal(attackRange({ projectileSpeed: 14 }), 252);
  assert.equal(attackRange({ projectileSpeed: 100 }), 900);
  assert.equal(attackRange({ projectileSpeed: null }), 120);
  var attacker = { id: 1, scene: 'arena', x: 100, y: 10, face: 1 };
  assert.equal(selectTarget(attacker, [{ id: 2, scene: 'arena', x: 350, y: 10, arenaAlive: true }], {
    weaponType: 'ranged', projectileSpeed: 14
  }).target.id, 2);
  assert.equal(selectTarget(attacker, [{ id: 2, scene: 'arena', x: 350, y: 70, arenaAlive: true }], {
    weaponType: 'ranged', projectileSpeed: 14
  }), null);
  assert.equal(selectTarget(attacker, [{ id: 2, scene: 'arena', x: 500, y: 10, arenaAlive: true }], {
    weaponType: 'ranged', projectileSpeed: 14
  }), null);
});