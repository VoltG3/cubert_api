var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var app = require('../app');
var pool = require('../db');

test('progress is authenticated, persisted and isolated per user', async function() {
  var connection = await pool.getConnection();
  var originalExecute = pool.execute;
  var server;
  var cookies = [];
  var base;
  try {
    await connection.beginTransaction();
    pool.execute = connection.execute.bind(connection);
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('progress-password', salt, 64).toString('hex');
    var usernames = ['progress-' + crypto.randomBytes(10).toString('hex'), 'progress-' + crypto.randomBytes(10).toString('hex')];
    for (var username of usernames) {
      await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]);
    }
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
    var unauthenticated = await fetch(base + '/api/game/progress');
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error, 'Sign-in required.');

    async function login(username) {
      var response = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username, password: 'progress-password' })
      });
      assert.equal(response.status, 200);
      var setCookie = response.headers.get('set-cookie');
      assert.match(setCookie, /(?:^|; )Path=\/api(?:;|$)/);
      assert.match(setCookie, /(?:^|; )Path=\/api\/auth(?:;|$)/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      var cookie = setCookie.match(/cubert_session=([^;,]*)/)[0];
      cookies.push(cookie);
      return cookie;
    }

    var firstCookie = await login(usernames[0]);
    var secondCookie = await login(usernames[1]);
    var first = await fetch(base + '/api/game/progress', { headers: { cookie: firstCookie } });
    assert.equal(first.status, 200);
    var initial = await first.json();
    assert.equal(initial.coins, 0);
    assert.deepEqual(initial.player_inventory, []);
    assert.deepEqual(initial.player_equpement, {});
    assert.deepEqual(initial.player_missions, {});
    assert.deepEqual(initial.multiplayer_sessions, []);

    var saved = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ coins: 321, player_inventory: [{ id: 'bubble' }], player_equpement: { hat: 'blue' }, player_missions: { completed: ['first-run'] } })
    });
    assert.equal(saved.status, 200);
    var savedProgress = await saved.json();
    assert.equal(savedProgress.coins, 321);
    assert.deepEqual(savedProgress.player_inventory, [{ id: 'bubble' }]);
    assert.deepEqual(savedProgress.player_equpement, { hat: 'blue' });
    assert.deepEqual(savedProgress.player_missions, { completed: ['first-run'] });

    var second = await fetch(base + '/api/game/progress', { headers: { cookie: secondCookie } });
    var secondProgress = await second.json();
    assert.equal(secondProgress.coins, 0);
    assert.deepEqual(secondProgress.player_inventory, []);
    var invalidCoins = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ coins: -1 })
    });
    assert.equal(invalidCoins.status, 400);
    assert.equal((await invalidCoins.json()).error, 'Coin count is invalid.');
    assert.equal((await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ multiplayer_sessions: [{ roomId: 'forged' }] })
    })).status, 400);
    var logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: firstCookie } });
    var logoutCookies = logout.headers.get('set-cookie');
    assert.match(logoutCookies, /(?:^|; )Path=\/api(?:;|$)/);
    assert.match(logoutCookies, /(?:^|; )Path=\/api\/auth(?:;|$)/);
  } finally {
    if (server && base) {
      for (var cookie of cookies) await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: cookie } }).catch(function() {});
    }
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    await connection.rollback();
    connection.release();
    await pool.end();
  }
});