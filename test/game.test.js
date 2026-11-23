var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var http = require('node:http');
var app = require('../app');
var pool = require('../db');
var { io: connect } = require('socket.io-client');
var { attachGameSocket } = require('../game/socket');

function emit(socket, event, payload) {
  return new Promise(function(resolve, reject) {
    socket.timeout(3000).emit(event, payload, function(error, response) {
      if (error) reject(error);
      else resolve(response);
    });
  });
}

function waitForEvent(socket, event) {
  return new Promise(function(resolve, reject) {
    var timeout = setTimeout(function() { reject(new Error('Timed out waiting for ' + event)); }, 3000);
    socket.once(event, function(payload) {
      clearTimeout(timeout);
      resolve(payload);
    });
  });
}

function connectSocket(url, cookie) {
  var socket = connect(url, {
    path: '/api/socket.io',
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: cookie ? { Cookie: cookie } : {}
  });
  return new Promise(function(resolve, reject) {
    var timeout = setTimeout(function() { socket.disconnect(); reject(new Error('Socket connection timed out')); }, 3000);
    socket.once('connect', function() { clearTimeout(timeout); resolve(socket); });
    socket.once('connect_error', function(error) { clearTimeout(timeout); reject(error); });
  });
}

test('Socket.IO requires an active login and isolates 8-player rooms', async function() {
  var connection = await pool.getConnection();
  var originalExecute = pool.execute;
  var server;
  var ioServer;
  var clients = [];
  var cookies = [];
  try {
    await connection.beginTransaction();
    pool.execute = connection.execute.bind(connection);
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('room-password', salt, 64).toString('hex');
    var usernames = Array.from({ length: 10 }, function(_, index) { return 'room-' + index + '-' + crypto.randomBytes(8).toString('hex'); });
    for (var username of usernames) {
      await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]);
    }
    var firstUserId = (await connection.execute('SELECT id FROM users WHERE username = ?', [usernames[0]]))[0][0].id;
    await connection.execute('INSERT INTO player_profiles (user_id, player_color) VALUES (?, ?)', [firstUserId, '#123ABC']);
    server = http.createServer(app);
    ioServer = attachGameSocket(server);
    await new Promise(resolve => server.listen(0, resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    await assert.rejects(connectSocket(base, null), /unauthorized/);

    async function loginAndConnect(username) {
      var response = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username, password: 'room-password' })
      });
      assert.equal(response.status, 200);
      var cookie = response.headers.get('set-cookie').split(';')[0];
      cookies.push(cookie);
      var socket = await connectSocket(base, cookie);
      clients.push(socket);
      return { cookie: cookie, socket: socket };
    }

    var first = await loginAndConnect(usernames[0]);
    var created = await emit(first.socket, 'room:create', { username: 'forged-name' });
    assert.match(created.roomId, /^[a-f0-9]{8}$/);
    assert.equal(created.players[0].username, usernames[0]);
    assert.equal(created.players[0].y, 10, 'room start positions use distance above the ground');
    assert.equal(created.players[0].playerColor, '#123ABC');

    var second = await loginAndConnect(usernames[1]);
    var joinedEvent = waitForEvent(first.socket, 'room:players');
    var joined = await emit(second.socket, 'room:join', { roomId: created.roomId });
    assert.equal(joined.players.length, 2);
    assert.equal((await joinedEvent).players.length, 2);
    var storedRooms = (await connection.execute('SELECT pp.multiplayer_sessions FROM player_progress pp JOIN users u ON u.id = pp.user_id WHERE u.username = ?', [usernames[0]]))[0][0].multiplayer_sessions;
    assert.equal(storedRooms.length, 1);
    assert.equal(storedRooms[0].roomId, created.roomId);

    var updateEvent = waitForEvent(first.socket, 'room:players');
    second.socket.emit('player:update', { x: 222, y: 120, face: -1, scene: 'lobby', username: 'forged-name' });
    var updated = await updateEvent;
    assert.equal(updated.players.length, 2);
    assert.equal(updated.players.some(player => player.username === 'forged-name'), false);
    assert.equal(updated.players.find(player => player.username === usernames[1]).x, 222);
    assert.equal(updated.players.find(player => player.username === usernames[1]).y, 120);
    assert.equal(updated.players.find(player => player.username === usernames[1]).playerColor, '#00FFFF');

    var other = await loginAndConnect(usernames[9]);
    var otherRoom = await emit(other.socket, 'room:create', {});
    assert.notEqual(otherRoom.roomId, created.roomId);
    assert.equal(otherRoom.players.length, 1);

    for (var index = 2; index < 8; index += 1) {
      var member = await loginAndConnect(usernames[index]);
      var response = await emit(member.socket, 'room:join', { roomId: created.roomId });
      assert.equal(response.players.length, index + 1);
    }
    var ninth = await loginAndConnect(usernames[8]);
    var full = await emit(ninth.socket, 'room:join', { roomId: created.roomId });
    assert.match(full.error, /Room is full/);

    await connection.execute('UPDATE player_profiles SET player_color = ? WHERE user_id = ?', ['#A0B1C2', firstUserId]);
    var reconnectEvent = new Promise(resolve => first.socket.once('disconnect', resolve));
    first.socket.disconnect();
    await reconnectEvent;
    var cleanupDeadline = Date.now() + 3000;
    do {
      storedRooms = (await connection.execute('SELECT multiplayer_sessions FROM player_progress WHERE user_id = ?', [firstUserId]))[0][0].multiplayer_sessions;
      if (!storedRooms.length) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < cleanupDeadline);
    assert.deepEqual(storedRooms, []);
    var reconnectedSocket = await connectSocket(base, first.cookie);
    clients.push(reconnectedSocket);
    first.socket = reconnectedSocket;
    var rejoined = await emit(reconnectedSocket, 'room:create', {});
    assert.equal(rejoined.players[0].playerColor, '#A0B1C2');

    var disconnectPromise = new Promise(resolve => first.socket.once('disconnect', resolve));
    await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: first.cookie } });
    await disconnectPromise;
    var deadline = Date.now() + 3000;
    do {
      storedRooms = (await connection.execute('SELECT pp.multiplayer_sessions FROM player_progress pp JOIN users u ON u.id = pp.user_id WHERE u.username = ?', [usernames[0]]))[0][0].multiplayer_sessions;
      if (!storedRooms.length) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    assert.deepEqual(storedRooms, []);
  } finally {
    clients.forEach(function(socket) { socket.disconnect(); });
    if (ioServer) await new Promise(resolve => ioServer.close(resolve));
    else if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    await connection.rollback();
    connection.release();
    await pool.end();
  }
});