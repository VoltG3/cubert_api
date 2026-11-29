var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var app = require('../app');
var pool = require('../db');

test('player profile colors are validated, session-owned, persistent, and returned by identity', async function() {
  var connection = await pool.getConnection();
  var originalExecute = pool.execute;
  var server;
  try {
    await connection.beginTransaction();
    pool.execute = connection.execute.bind(connection);
    var username = 'profile-' + crypto.randomBytes(8).toString('hex');
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('profile-password', salt, 64).toString('hex');
    await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]);

    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    var unauthorized = await fetch(base + '/api/game/profile');
    assert.equal(unauthorized.status, 401);

    var login = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: username, password: 'profile-password' })
    });
    assert.equal(login.status, 200);
    var cookie = login.headers.get('set-cookie').split(';')[0];

    var profile = await fetch(base + '/api/game/profile', { headers: { cookie: cookie } });
    assert.equal(profile.status, 200);
    assert.equal((await profile.json()).playerColor, '#00FFFF');

    var initialGameProgress = await fetch(base + '/api/game/progress', { headers: { cookie: cookie } });
    assert.equal(initialGameProgress.status, 200);
    var initialProgress = await initialGameProgress.json();
    assert.equal(initialProgress.player_equpement.accessory, 'duck_beak');
    assert.ok(initialProgress.player_inventory.includes('duck_beak'));
    var accessories = await fetch(base + '/api/catalog/accessories');
    assert.equal(accessories.status, 200);
    assert.ok((await accessories.json()).data.some(item => item.accessoryKey === 'duck_beak'));

    var invalid = await fetch(base + '/api/game/profile', {
      method: 'PUT',
      headers: { cookie: cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ playerColor: 'red', userId: 999999 })
    });
    assert.equal(invalid.status, 400);

    var saved = await fetch(base + '/api/game/profile', {
      method: 'PUT',
      headers: { cookie: cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ playerColor: '#34aBcD', userId: 999999 })
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).playerColor, '#34ABCD');
    var ownerId = (await connection.execute('SELECT id FROM users WHERE username = ?', [username]))[0][0].id;
    var stored = (await connection.execute('SELECT player_color FROM player_profiles WHERE user_id = ?', [ownerId]))[0][0];
    assert.equal(stored.player_color, '#34ABCD');

    var logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: cookie } });
    assert.equal(logout.status, 204);
    var renewedLogin = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: username, password: 'profile-password' })
    });
    assert.equal(renewedLogin.status, 200);
    var renewedCookie = renewedLogin.headers.get('set-cookie').split(';')[0];
    var restored = await fetch(base + '/api/game/profile', { headers: { cookie: renewedCookie } });
    assert.equal((await restored.json()).playerColor, '#34ABCD');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    await connection.rollback();
    connection.release();
    await pool.end();
  }
});