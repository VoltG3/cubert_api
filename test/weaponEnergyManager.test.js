var test = require('node:test');
var assert = require('node:assert/strict');
var { WeaponEnergyManager, DEFAULT_WEAPON_BEHAVIOR } = require('../game/weaponEnergyManager');

test('defines all 21 catalog weapons and preserves the specified initial charge defaults', function() {
  assert.equal(Object.keys(DEFAULT_WEAPON_BEHAVIOR).length, 21);
  assert.deepEqual(DEFAULT_WEAPON_BEHAVIOR.fist, { maxCharges: 10, rechargeMs: 3000, effectDurationMs: 500, activationDelayMs: 0 });
  assert.deepEqual(DEFAULT_WEAPON_BEHAVIOR.sword, { maxCharges: 3, rechargeMs: 5000, effectDurationMs: 650, activationDelayMs: 0 });
  assert.deepEqual(DEFAULT_WEAPON_BEHAVIOR.katana, { maxCharges: 2, rechargeMs: 8000, effectDurationMs: 700, activationDelayMs: 0 });
  assert.deepEqual(DEFAULT_WEAPON_BEHAVIOR.ray, { maxCharges: 1, rechargeMs: 14000, effectDurationMs: 750, activationDelayMs: 100 });
  assert.deepEqual(DEFAULT_WEAPON_BEHAVIOR.dagger, { maxCharges: 1, rechargeMs: 30000, effectDurationMs: 30000, activationDelayMs: 300 });
});

test('recovers charges sequentially, enforces cooldown, and does not refill when switching weapons', function() {
  var now = 0;
  var manager = new WeaponEnergyManager({ now: function() { return now; } });
  assert.equal(manager.configure('sword', {
    maxCharges: 2, rechargeMs: 1000, attackCooldownMs: 100, effectDurationMs: 500, activationDelayMs: 0
  }), true);

  assert.equal(manager.consume('player-1', 'sword').state.charges, 1);
  assert.match(manager.consume('player-1', 'sword').error, /cooling down/);
  now = 100;
  var secondUse = manager.consume('player-1', 'sword');
  assert.equal(secondUse.state.charges, 0);
  assert.deepEqual(secondUse.state.pendingRecharges, [1000, 2000]);

  assert.equal(manager.consume('player-1', 'fist').state.charges, 9);
  assert.equal(manager.refresh('player-1', 'sword').charges, 0);
  now = 1000;
  assert.equal(manager.refresh('player-1', 'sword').charges, 1);
  assert.equal(manager.refresh('player-1', 'sword').nextChargeAt, 2000);
  now = 2000;
  assert.equal(manager.refresh('player-1', 'sword').charges, 2);
});

test('rejects invalid behavior settings without changing existing charge state', function() {
  var manager = new WeaponEnergyManager({ now: function() { return 100; } });
  assert.equal(manager.consume('player-1', 'ray').state.charges, 0);
  assert.equal(manager.configure('ray', {
    maxCharges: 0, rechargeMs: 14000, attackCooldownMs: 100, effectDurationMs: 100, activationDelayMs: 0
  }), false);
  assert.equal(manager.refresh('player-1', 'ray').maxCharges, 1);
});

test('hydrates persisted sequential recharge timestamps and refills the full arsenal on respawn', function() {
  var now = 4000;
  var manager = new WeaponEnergyManager({ now: function() { return now; } });
  manager.configure('sword', { maxCharges: 3, rechargeMs: 1000, attackCooldownMs: 200, effectDurationMs: 500, activationDelayMs: 0 });
  assert.equal(manager.hydrate('player-1', 'sword', {
    currentCharges: 1, pendingRecharges: [3000, 5000], attackCooldownAt: 4200
  }), true);
  assert.equal(manager.refresh('player-1', 'sword').charges, 2, 'elapsed recharge timestamps restore one charge on load');
  assert.equal(manager.serialize('player-1', 'sword').pendingRecharges[0], 5000);

  manager.consume('player-1', 'sword');
  manager.consume('player-1', 'fist');
  var refilled = manager.refillUser('player-1');
  assert.equal(refilled.sword.charges, 3);
  assert.equal(refilled.sword.pendingRecharges.length, 0);
  assert.equal(refilled.fist.charges, 10);
});