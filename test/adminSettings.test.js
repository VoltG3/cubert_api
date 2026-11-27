var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../app');
var pool = require('../db');
var authRouter = require('../routes/auth');

test('requires administrator authorization for configuration writes and validates arena settings', async function() {
  var originalExecute = pool.execute;
  var originalValidateSession = authRouter.validateSessionToken;
  var settings = { arenaKey: 'arena', maxHp: 100, respawnDelayMs: 3000, spawnProtectionMs: 2000, configurationVersion: 1 };
  var updates = 0;
  var server;
  try {
    authRouter.validateSessionToken = async function(token) { return token ? { id: token === 'admin-token' ? 1 : 2 } : null; };
    pool.execute = async function(sql, parameters) {
      if (sql.includes('SELECT user_role')) return [[{ user_role: parameters[0] === 1 ? 'admin' : 'user' }]];
      if (sql.includes('FROM arena_settings')) return [[Object.assign({}, settings)]];
      if (sql.includes('UPDATE arena_settings')) {
        updates += 1;
        settings.maxHp = parameters[0];
        settings.respawnDelayMs = parameters[1];
        settings.spawnProtectionMs = parameters[2];
        settings.configurationVersion += 1;
        return [{ affectedRows: 1 }];
      }
      throw new Error('Unexpected admin settings query: ' + sql);
    };
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port;

    var anonymous = await fetch(base + '/api/admin/settings/arena');
    assert.equal(anonymous.status, 401);
    var player = await fetch(base + '/api/admin/settings/arena', { headers: { Cookie: 'cubert_session=player-token' } });
    assert.equal(player.status, 403);
    var rejectedWrite = await fetch(base + '/api/admin/settings/arena', {
      method: 'PUT', headers: { Cookie: 'cubert_session=player-token', 'content-type': 'application/json' },
      body: JSON.stringify({ maxHp: 100000 })
    });
    assert.equal(rejectedWrite.status, 403);
    assert.equal(updates, 0);

    var adminRead = await fetch(base + '/api/admin/settings/arena', { headers: { Cookie: 'cubert_session=admin-token' } });
    assert.equal(adminRead.status, 200);
    assert.equal((await adminRead.json()).configurationVersion, 1);
    var invalidSettings = await fetch(base + '/api/admin/settings/arena', {
      method: 'PUT', headers: { Cookie: 'cubert_session=admin-token', 'content-type': 'application/json' },
      body: JSON.stringify({ spawnProtectionMs: 60000 })
    });
    assert.equal(invalidSettings.status, 400);
    assert.equal(updates, 0);
    var accepted = await fetch(base + '/api/admin/settings/arena', {
      method: 'PUT', headers: { Cookie: 'cubert_session=admin-token', 'content-type': 'application/json' },
      body: JSON.stringify({ maxHp: 120 })
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { arenaKey: 'arena', maxHp: 120, respawnDelayMs: 3000, spawnProtectionMs: 2000, configurationVersion: 2 });
    assert.equal(updates, 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidateSession;
  }
});

test('allows bounded admin weapon, visual, and audio recipe edits without accepting mismatched effects', async function() {
  var originalExecute = pool.execute;
  var originalGetConnection = pool.getConnection;
  var originalValidateSession = authRouter.validateSessionToken;
  var state = {
    weaponId: 7, weaponKey: 'fist', maxCharges: 10, rechargeMs: 3000, attackCooldownMs: 300,
    effectDurationMs: 500, activationDelayMs: 0, effectKey: 'fists', cosmeticEffectKey: 'impact_flash',
    soundId: 21, soundKey: 'weapon_fists', soundRecipe: null, soundDurationMs: null
  };
  var writes = 0;
  var commits = 0;
  var rollbacks = 0;
  var server;
  try {
    authRouter.validateSessionToken = async function(token) { return token ? { id: 1 } : null; };
    var connection = {
      beginTransaction: async function() {},
      execute: async function(sql, parameters) {
        if (sql.includes('FOR UPDATE')) return [[Object.assign({}, state)]];
        if (sql.includes('UPDATE weapon_behavior_settings')) {
          writes += 1;
          state.maxCharges = parameters[0]; state.rechargeMs = parameters[1]; state.attackCooldownMs = parameters[2];
          state.effectDurationMs = parameters[3]; state.activationDelayMs = parameters[4];
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('UPDATE weapon_visual_settings')) {
          writes += 1; state.effectKey = parameters[0]; state.cosmeticEffectKey = parameters[1];
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('UPDATE sounds')) {
          writes += 1; state.soundRecipe = JSON.parse(parameters[0]); state.soundDurationMs = parameters[1];
          return [{ affectedRows: 1 }];
        }
        throw new Error('Unexpected transaction query: ' + sql);
      },
      commit: async function() { commits += 1; },
      rollback: async function() { rollbacks += 1; },
      release: function() {}
    };
    pool.getConnection = async function() { return connection; };
    pool.execute = async function(sql) {
      if (sql.includes('SELECT user_role')) return [[{ user_role: 'admin' }]];
      if (sql.includes('FROM weapons w JOIN weapon_behavior_settings')) return [[Object.assign({}, state)]];
      throw new Error('Unexpected admin settings query: ' + sql);
    };
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    var headers = { Cookie: 'cubert_session=admin-token', 'content-type': 'application/json' };

    var catalog = await fetch(base + '/api/admin/settings/weapons', { headers: headers });
    assert.equal(catalog.status, 200);
    assert.equal((await catalog.json()).data[0].weaponKey, 'fist');
    var updated = await fetch(base + '/api/admin/settings/weapons/fist', {
      method: 'PUT', headers: headers,
      body: JSON.stringify({ maxCharges: 11, soundRecipe: { events: [{ kind: 'oscillator', frequency: 440, endFrequency: 120, durationMs: 150, volume: 0.1, type: 'triangle' }] } })
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).maxCharges, 11);
    assert.equal(state.soundDurationMs, 150);
    assert.equal(writes, 3);
    assert.equal(commits, 1);

    var invalidEffect = await fetch(base + '/api/admin/settings/weapons/fist', {
      method: 'PUT', headers: headers, body: JSON.stringify({ effectKey: 'trident' })
    });
    assert.equal(invalidEffect.status, 400);
    assert.equal(writes, 3);
    assert.equal(rollbacks, 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    authRouter.validateSessionToken = originalValidateSession;
  }
});