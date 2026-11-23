var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var app = require('../app');
var pool = require('../db');

test('login, account status and session lifecycle against MySQL', async function() {
  var connection = await pool.getConnection();
  var originalExecute = pool.execute;
  var server;
  try {
    await connection.beginTransaction();
    pool.execute = connection.execute.bind(connection);
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('test-password', salt, 64).toString('hex');
    var username = 'test-' + crypto.randomBytes(12).toString('hex');
    await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]);
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port + '/api/auth';
    async function login(password) {
      return fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
    }
    var unauthenticated = await fetch(base + '/me');
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error, 'Sign-in required.');
    assert.equal((await fetch(base + '/presence')).status, 401);
    var rejectedLogin = await login('wrong');
    assert.equal(rejectedLogin.status, 401);
    assert.match((await rejectedLogin.json()).error, /Incorrect username or password/);
    var response = await login('test-password');
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys((await response.json()).user).sort(), ['id', 'role', 'username']);
    var cookie = response.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/me', { headers: { cookie } })).status, 200);
    var controller = new AbortController();
    var presence = await fetch(base + '/presence', { headers: { cookie }, signal: controller.signal });
    assert.equal(presence.status, 200);
    var reader = presence.body.getReader();
    var buffer = '';
    async function nextPresence() {
      while (!buffer.includes('\n\n')) {
        var chunk = await reader.read();
        assert.equal(chunk.done, false);
        buffer += Buffer.from(chunk.value).toString();
      }
      var boundary = buffer.indexOf('\n\n');
      var event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      return JSON.parse(event.slice(6)).users;
    }
    assert.deepEqual((await nextPresence()).map(user => user.username), [username]);
    var secondUsername = 'test-' + crypto.randomBytes(12).toString('hex');
    await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [secondUsername, 'user', hash]);
    var secondLogin = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: secondUsername, password: 'test-password' }) });
    assert.equal(secondLogin.status, 200);
    var secondCookie = secondLogin.headers.get('set-cookie').split(';')[0];
    assert.deepEqual((await nextPresence()).map(user => user.username).sort(), [username, secondUsername].sort());
    var anotherLogin = await login('test-password');
    var anotherCookie = anotherLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await nextPresence()).length, 2);
    await fetch(base + '/logout', { method: 'POST', headers: { cookie: anotherCookie } });
    assert.equal((await nextPresence()).length, 2);
    await fetch(base + '/logout', { method: 'POST', headers: { cookie: secondCookie } });
    assert.deepEqual((await nextPresence()).map(user => user.username), [username]);
    controller.abort();
    assert.equal((await fetch(base + '/logout', { method: 'POST', headers: { cookie } })).status, 204);
    assert.equal((await fetch(base + '/me', { headers: { cookie } })).status, 401);
    await connection.execute('UPDATE users SET is_active = 0 WHERE username = ?', [username]);
    assert.equal((await login('test-password')).status, 401);
    await connection.execute('UPDATE users SET is_active = 1, locked_until = DATE_ADD(NOW(), INTERVAL 15 MINUTE) WHERE username = ?', [username]);
    assert.equal((await login('test-password')).status, 401);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    await connection.rollback();
    connection.release();
    await pool.end();
  }
});