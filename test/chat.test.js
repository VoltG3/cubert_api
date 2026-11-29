var test = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var app = require('../app');
var pool = require('../db');
var authRouter = require('../routes/auth');
var chatService = require('../services/chatService');
var chatPresence = require('../services/chatPresence');
var { attachGameSocket } = require('../game/socket');
var { io: connect } = require('socket.io-client');

function makeChatDatabase() {
  var messages = [];
  var blocks = new Set();
  var mutes = new Set();
  var gameRestriction = null;
  var nextId = 1;

  function rowFor(message) {
    return {
      id: String(message.id),
      clientMessageId: message.clientMessageId,
      senderId: String(message.senderId),
      senderName: 'Player ' + message.senderId,
      senderColor: '#12ABEF',
      recipientId: message.recipientId === null ? null : String(message.recipientId),
      recipientName: message.recipientId === null ? null : 'Player ' + message.recipientId,
      channel: message.channel,
      body: message.body,
      createdAt: new Date(message.createdAt)
    };
  }

  async function execute(sql, params) {
    if (sql.includes('FROM player_game_restrictions restriction JOIN users')) {
      return [[gameRestriction ? {
        userId: gameRestriction.userId, username: gameRestriction.username, reason: gameRestriction.reason,
        startedAt: gameRestriction.startedAt, expiresAt: gameRestriction.expiresAt, revokedAt: null
      } : undefined].filter(Boolean)];
    }
    if (sql.includes('FROM chat_messages WHERE sender_user_id')) {
      var existing = messages.find(message => String(message.senderId) === String(params[0]) && message.clientMessageId === params[1]);
      return [[existing ? { id: String(existing.id), channel: existing.channel, recipientId: existing.recipientId, body: existing.body } : undefined].filter(Boolean)];
    }
    if (sql.includes('FROM chat_messages m JOIN users sender')) {
      var message = messages.find(item => String(item.id) === String(params[0]));
      return [[message ? rowFor(message) : undefined].filter(Boolean)];
    }
    if (sql.includes('SELECT CAST(id AS CHAR) AS id FROM users WHERE id IN')) {
      return [[...new Set(params.map(String))].map(id => ({ id: id }))];
    }
    if (sql.includes('FROM player_blocks WHERE')) {
      return [[blocks.has(String(params[0]) + ':' + String(params[1])) || blocks.has(String(params[2]) + ':' + String(params[3])) ? { blocked_by_user_id: params[0] } : undefined].filter(Boolean)];
    }
    if (sql.includes('INSERT INTO chat_messages')) {
      var record = {
        id: nextId++,
        senderId: String(params[0]),
        recipientId: params[1] === null ? null : String(params[1]),
        channel: params[2],
        body: params[3],
        clientMessageId: params[4],
        createdAt: Date.now()
      };
      messages.push(record);
      return [{ insertId: record.id }];
    }
    if (sql.includes('SELECT 1 AS isMuted FROM player_mutes')) {
      return [[mutes.has(String(params[0]) + ':' + String(params[1])) ? { isMuted: 1 } : undefined].filter(Boolean)];
    }
    if (sql.includes('SELECT CAST(m.id AS CHAR) AS id') && sql.includes('WHERE m.channel')) {
      var result = messages.filter(message => {
        if (sql.includes("m.channel = 'global'")) return message.channel === 'global';
        return message.channel === 'private' && (
          (String(message.senderId) === String(params[0]) && String(message.recipientId) === String(params[1])) ||
          (String(message.senderId) === String(params[2]) && String(message.recipientId) === String(params[3]))
        );
      });
      if (params.length > 4) result = result.filter(message => Number(message.id) < Number(params[4]));
      result = result.sort((left, right) => right.id - left.id).slice(0, Number(params[params.length - 1]));
      return [result.map(rowFor)];
    }
    if (sql.includes('SELECT id FROM chat_messages WHERE')) return [[{ id: params[params.length - 1] }]];
    if (sql.includes('INSERT INTO chat_read_state')) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT COUNT(*) AS unreadCount')) return [[{ unreadCount: 0 }]];
    if (sql.includes('GROUP BY m.sender_user_id')) return [[]];
    if (sql.includes('SELECT CAST(id AS CHAR) AS userId, username AS displayName')) return [[{ userId: '2', displayName: 'Player 2' }]];
    if (sql.includes('SELECT id FROM users WHERE id = ? AND is_active = 1')) return [[{ id: params[0] }]];
    if (sql.includes('INSERT IGNORE INTO player_blocks')) {
      blocks.add(String(params[0]) + ':' + String(params[1]));
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('INSERT IGNORE INTO player_mutes')) {
      mutes.add(String(params[0]) + ':' + String(params[1]));
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('INSERT INTO chat_reports')) return [{ affectedRows: 1 }];
    return [[]];
  }

  function connection() {
    return {
      beginTransaction: async function() {},
      commit: async function() {},
      rollback: async function() {},
      release: function() {},
      execute: execute
    };
  }

  return {
    execute: execute,
    getConnection: async function() { return connection(); },
    messages: messages,
    blocks: blocks,
    mutes: mutes,
    setGameRestriction: function(restriction) { gameRestriction = restriction; }
  };
}

function emit(socket, event, payload) {
  return new Promise(function(resolve, reject) {
    socket.timeout(3000).emit(event, payload, function(error, response) {
      if (error) reject(error);
      else resolve(response);
    });
  });
}

function connectSocket(url, token) {
  var socket = connect(url, {
    path: '/api/socket.io',
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Cookie: 'cubert_session=' + token }
  });
  return new Promise(function(resolve, reject) {
    var timeout = setTimeout(function() { socket.disconnect(); reject(new Error('Socket connection timed out')); }, 3000);
    socket.once('connect', function() { clearTimeout(timeout); resolve(socket); });
    socket.once('connect_error', function(error) { clearTimeout(timeout); reject(error); });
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

test('chat messages are validated, stored idempotently and blocked in both directions', async function() {
  var database = makeChatDatabase();
  var originalGetConnection = pool.getConnection;
  var originalExecute = pool.execute;
  pool.getConnection = database.getConnection;
  pool.execute = database.execute;
  try {
    var payload = { clientMessageId: 'message-1', channel: 'private', recipientId: '2', body: '  hello  ' };
    var first = await chatService.sendMessage('1', payload);
    assert.equal(first.message.body, 'hello');
    assert.equal(first.message.senderId, '1');
    assert.equal(first.duplicate, false);
    assert.equal(database.messages.length, 1);

    var replay = await chatService.sendMessage('1', payload);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.message.id, first.message.id);
    assert.equal(database.messages.length, 1);
    await assert.rejects(chatService.sendMessage('1', { ...payload, body: 'different' }), error => error.code === 'MESSAGE_ID_REUSED');
    await assert.rejects(chatService.sendMessage('1', { ...payload, recipientId: '1' }), error => error.code === 'SELF_MESSAGE');
    await assert.rejects(chatService.sendMessage('1', { ...payload, body: 'x'.repeat(501) }), error => error.code === 'INVALID_MESSAGE');

    database.blocks.add('2:1');
    await assert.rejects(chatService.sendMessage('1', { ...payload, clientMessageId: 'message-2' }), error => error.code === 'USER_BLOCKED');
    assert.equal(database.messages.length, 1);
  } finally {
    pool.getConnection = originalGetConnection;
    pool.execute = originalExecute;
  }
});

test('private history query is participant-scoped and read state rejects unrelated messages', async function() {
  var originalExecute = pool.execute;
  var queryText = '';
  var queryParams = [];
  pool.execute = async function(sql, params) {
    queryText = sql;
    queryParams = params;
    if (sql.startsWith('SELECT CAST(m.id AS CHAR) AS id') && sql.includes('WHERE m.channel')) return [[]];
    return [[]];
  };
  try {
    var result = await chatService.getMessages('1', { channel: 'private', recipientId: '2', limit: '50' });
    assert.deepEqual(result, { messages: [], hasMore: false, nextCursor: null });
    assert.match(queryText, /m\.sender_user_id = \? AND m\.recipient_user_id = \?/);
    assert.match(queryText, /m\.sender_user_id = \? AND m\.recipient_user_id = \?\) OR \(m\.sender_user_id = \? AND m\.recipient_user_id = \?/);
    assert.deepEqual(queryParams, ['1', '2', '2', '1', 51]);

    pool.execute = async function(sql) {
      if (sql.startsWith('SELECT id FROM chat_messages WHERE')) return [[]];
      throw new Error('Read state should not be written for an unrelated private message.');
    };
    await assert.rejects(chatService.markRead('1', { channel: 'private', recipientId: '2', messageId: '999' }), error => error.code === 'MESSAGE_NOT_FOUND');
  } finally {
    pool.execute = originalExecute;
  }
});

test('chat presence remains online until the last account socket closes', function() {
  var userId = 'presence-test-' + Date.now();
  assert.equal(chatPresence.add(userId), true);
  assert.equal(chatPresence.add(userId), false);
  assert.equal(chatPresence.isOnline(userId), true);
  assert.equal(chatPresence.remove(userId), false);
  assert.equal(chatPresence.isOnline(userId), true);
  assert.equal(chatPresence.remove(userId), true);
  assert.equal(chatPresence.isOnline(userId), false);
});

test('chat socket broadcasts private messages only to their two accounts', async function() {
  var originalGetConnection = pool.getConnection;
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var originalRegisterSocket = authRouter.registerSessionSocket;
  var database = makeChatDatabase();
  var server;
  var ioServer;
  var sockets = [];
  pool.getConnection = database.getConnection;
  pool.execute = database.execute;
  authRouter.validateSessionToken = async function(token) {
    if (!/^chat-user-[123]$/.test(token || '')) return null;
    var id = token.slice(-1);
    return { id: id, username: 'Player ' + id };
  };
  authRouter.registerSessionSocket = function() { return function() {}; };
  try {
    server = http.createServer(app);
    ioServer = attachGameSocket(server);
    await new Promise(resolve => server.listen(0, resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    var sender = await connectSocket(base, 'chat-user-1');
    var recipient = await connectSocket(base, 'chat-user-2');
    var unrelated = await connectSocket(base, 'chat-user-3');
    sockets.push(sender, recipient, unrelated);
    var recipientMessage = waitForEvent(recipient, 'chat:message');
    var unrelatedMessages = 0;
    unrelated.on('chat:message', function() { unrelatedMessages += 1; });
    var payload = { clientMessageId: 'socket-message-1', channel: 'private', recipientId: '2', body: 'private hello' };
    var response = await emit(sender, 'chat:send', payload);
    assert.equal(response.ok, true);
    assert.equal(response.message.channel, 'private');
    assert.equal((await recipientMessage).body, 'private hello');
    assert.equal(database.messages.length, 1);
    assert.equal((await emit(sender, 'chat:send', payload)).duplicate, true);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(unrelatedMessages, 0);
  } finally {
    sockets.forEach(socket => socket.disconnect());
    if (ioServer) await new Promise(resolve => ioServer.close(resolve));
    else if (server) await new Promise(resolve => server.close(resolve));
    pool.getConnection = originalGetConnection;
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
    authRouter.registerSessionSocket = originalRegisterSocket;
  }
});

test('a game-restricted player cannot join a room but can still send chat', async function() {
  var originalGetConnection = pool.getConnection;
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var originalRegisterSocket = authRouter.registerSessionSocket;
  var database = makeChatDatabase();
  var server;
  var ioServer;
  var sockets = [];
  database.setGameRestriction({
    userId: '1', username: 'Player 1', reason: 'harassment',
    startedAt: new Date(), expiresAt: new Date(Date.now() + 600000)
  });
  pool.getConnection = database.getConnection;
  pool.execute = database.execute;
  authRouter.validateSessionToken = async function(token) {
    if (!/^chat-user-[12]$/.test(token || '')) return null;
    var id = token.slice(-1);
    return { id: id, username: 'Player ' + id };
  };
  authRouter.registerSessionSocket = function() { return function() {}; };
  try {
    server = http.createServer(app);
    ioServer = attachGameSocket(server);
    await new Promise(resolve => server.listen(0, resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    var sender = await connectSocket(base, 'chat-user-1');
    var admin = await connectSocket(base, 'chat-user-2');
    sockets.push(sender, admin);

    var joinResponse = await emit(sender, 'room:join', { roomId: 'lobby-1' });
    assert.equal(joinResponse.code, 'GAME_RESTRICTED');

    var adminMessage = waitForEvent(admin, 'chat:message');
    var chatResponse = await emit(sender, 'chat:send', {
      clientMessageId: 'restricted-chat-message', channel: 'private', recipientId: '2', body: 'I can still contact an admin.'
    });
    assert.equal(chatResponse.ok, true);
    assert.equal((await adminMessage).body, 'I can still contact an admin.');
  } finally {
    sockets.forEach(socket => socket.disconnect());
    if (ioServer) await new Promise(resolve => ioServer.close(resolve));
    else if (server) await new Promise(resolve => server.close(resolve));
    pool.getConnection = originalGetConnection;
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
    authRouter.registerSessionSocket = originalRegisterSocket;
  }
});

test('chat REST routes require authentication and return cursor pagination', async function() {
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var server;
  authRouter.validateSessionToken = async function(token) { return token === 'chat-route-user' ? { id: '1', username: 'Player 1' } : null; };
  pool.execute = async function(sql, params) {
    if (sql.startsWith('SELECT CAST(m.id AS CHAR) AS id') && sql.includes('WHERE m.channel')) return [[]];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS userId, username AS displayName FROM users WHERE')) {
      assert.match(sql, /is_active = 1 AND id <> \?/);
      assert.doesNotMatch(sql, /LIMIT/);
      assert.deepEqual(params, ['1']);
      return [[{ userId: '2', displayName: 'Oskar' }, { userId: '3', displayName: 'Gjest' }]];
    }
    throw new Error('Unexpected chat route query.');
  };
  try {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port + '/api/chat/messages?channel=global';
    assert.equal((await fetch(base)).status, 401);
    var response = await fetch(base, { headers: { cookie: 'cubert_session=chat-route-user' } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { messages: [], hasMore: false, nextCursor: null });

    var playersResponse = await fetch('http://127.0.0.1:' + server.address().port + '/api/chat/players', {
      headers: { cookie: 'cubert_session=chat-route-user' }
    });
    assert.equal(playersResponse.status, 200);
    var playerDirectory = await playersResponse.json();
    assert.equal(playerDirectory.currentUserId, '1');
    var players = playerDirectory.data;
    assert.deepEqual(players.map(player => player.displayName), ['Oskar', 'Gjest']);
    assert.ok(players.every(player => typeof player.online === 'boolean'));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
  }
});