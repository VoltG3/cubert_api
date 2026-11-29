var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var app = require('../app');
var pool = require('../db');

test('progress is authenticated, persisted and isolated per user', async function() {
  var server;
  var cookies = [];
  var userIds = [];
  var base;
  try {
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('progress-password', salt, 64).toString('hex');
    var usernames = ['progress-' + crypto.randomBytes(10).toString('hex'), 'progress-' + crypto.randomBytes(10).toString('hex')];
    for (var username of usernames) {
      var inserted = (await pool.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]))[0];
      userIds.push(inserted.insertId);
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
    assert.deepEqual(initial.player_inventory, ['duck_beak']);
    assert.deepEqual(initial.player_equpement, { weapon: 'fist', hat: 'none', accessory: 'duck_beak' });
    assert.deepEqual(initial.player_missions, {});
    assert.deepEqual(initial.multiplayer_sessions, []);

    var saved = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ player_equpement: { weapon: 'fist', hat: 'none' } })
    });
    assert.equal(saved.status, 200);
    var savedProgress = await saved.json();
    assert.equal(savedProgress.coins, 0);
    assert.deepEqual(savedProgress.player_inventory, ['duck_beak']);
    assert.deepEqual(savedProgress.player_equpement, { weapon: 'fist', hat: 'none', accessory: 'duck_beak' });
    assert.deepEqual(savedProgress.player_missions, {});

    var second = await fetch(base + '/api/game/progress', { headers: { cookie: secondCookie } });
    var secondProgress = await second.json();
    assert.equal(secondProgress.coins, 0);
    assert.deepEqual(secondProgress.player_inventory, ['duck_beak']);
    var invalidCoins = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ coins: -1 })
    });
    assert.equal(invalidCoins.status, 400);
    assert.equal((await invalidCoins.json()).error, 'Wallet, inventory, and mission progress are server-managed.');
    var forgedInventory = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ player_inventory: ['ray'] })
    });
    assert.equal(forgedInventory.status, 400);
    var forgedEquipment = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ player_equpement: { weapon: 'ray' } })
    });
    assert.equal(forgedEquipment.status, 403);
    var forgedAccessory = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ player_equpement: { accessory: 'not-owned' } })
    });
    assert.equal(forgedAccessory.status, 403);
    var removedAccessory = await fetch(base + '/api/game/progress', {
      method: 'PUT',
      headers: { cookie: firstCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ player_equpement: { accessory: 'none' } })
    });
    assert.equal(removedAccessory.status, 200);
    assert.equal((await removedAccessory.json()).player_equpement.accessory, 'none');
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
    for (var userId of userIds) await pool.execute('DELETE FROM users WHERE id = ?', [userId]);
    await pool.end();
  }
});