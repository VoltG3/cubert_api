var crypto = require('crypto');
var { Server } = require('socket.io');
var pool = require('../db');
var authRouter = require('../routes/auth');

var MAX_PLAYERS = 8;
var ROOM_ID = /^[a-zA-Z0-9_-]{3,24}$/;
var SCENES = new Set(['lobby', 'arena', 'run']);

function sessionCookie(header) {
  if (typeof header !== 'string') return null;
  for (var item of header.split(';')) {
    var separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== 'cubert_session') continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch (error) {
      return null;
    }
  }
  return null;
}

function attachGameSocket(server) {
  var io = new Server(server, { path: '/api/socket.io', serveClient: false });
  var rooms = new Map();

  io.use(async function(socket, next) {
    try {
      var token = sessionCookie(socket.handshake.headers.cookie);
      var session = await authRouter.validateSessionToken(token);
      if (!session) return next(new Error('unauthorized'));
      socket.data.sessionToken = token;
      socket.data.user = { id: session.id, username: session.username };
      next();
    } catch (error) {
      next(new Error('unauthorized'));
    }
  });

  function playersIn(roomId) {
    return Array.from((rooms.get(roomId) || new Map()).values()).map(function(player) {
      return { id: player.id, username: player.username, playerColor: player.playerColor, x: player.x, y: player.y, face: player.face, scene: player.scene };
    });
  }

  function publishRoom(roomId) {
    var players = playersIn(roomId);
    io.to(roomId).emit('room:players', { roomId: roomId, players: players });
    if (!players.length) rooms.delete(roomId);
  }

  async function persistPlayerRooms(userId) {
    var activeRooms = [];
    rooms.forEach(function(players, roomId) {
      players.forEach(function(player) {
        if (player.id === userId) activeRooms.push({ roomId: roomId, joinedAt: player.joinedAt });
      });
    });
    await pool.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [userId]
    );
    await pool.execute('UPDATE player_progress SET multiplayer_sessions = CAST(? AS JSON) WHERE user_id = ?', [JSON.stringify(activeRooms), userId]);
  }

  async function leaveRoom(socket) {
    var roomId = socket.data.roomId;
    if (!roomId) return;
    socket.data.roomId = null;
    var players = rooms.get(roomId);
    if (players) players.delete(socket.id);
    await socket.leave(roomId);
    publishRoom(roomId);
    await persistPlayerRooms(socket.data.user.id);
  }

  async function joinRoom(socket, roomId, callback) {
    var reply = typeof callback === 'function' ? callback : function() {};
    if (typeof roomId !== 'string' || !ROOM_ID.test(roomId)) return reply({ error: 'Room ID is invalid.' });
    var players = rooms.get(roomId);
    if (!players) {
      players = new Map();
      rooms.set(roomId, players);
    }
    if (Array.from(players.values()).some(function(player) { return player.id === socket.data.user.id; })) {
      if (socket.data.roomId === roomId) return reply({ roomId: roomId, players: playersIn(roomId) });
      return reply({ error: 'This user is already in a room.' });
    }
    if (players.size >= MAX_PLAYERS) return reply({ error: 'Room is full (maximum 8 players).' });
    if (socket.data.roomId) await leaveRoom(socket);
    await pool.execute(
      'INSERT IGNORE INTO player_profiles (user_id, player_color) VALUES (?, \'#00FFFF\')',
      [socket.data.user.id]
    );
    var profileRows = (await pool.execute('SELECT player_color FROM player_profiles WHERE user_id = ?', [socket.data.user.id]))[0];
    var player = {
      id: socket.data.user.id,
      username: socket.data.user.username,
      playerColor: profileRows[0] ? profileRows[0].player_color : '#00FFFF',
      x: 150,
      y: 10,
      face: 1,
      scene: 'lobby',
      joinedAt: new Date().toISOString()
    };
    players.set(socket.id, player);
    socket.data.roomId = roomId;
    await socket.join(roomId);
    try {
      await persistPlayerRooms(player.id);
    } catch (error) {
      players.delete(socket.id);
      socket.data.roomId = null;
      await socket.leave(roomId);
      publishRoom(roomId);
      return reply({ error: 'Failed to save the room session.' });
    }
    publishRoom(roomId);
    reply({ roomId: roomId, players: playersIn(roomId) });
  }

  io.on('connection', function(socket) {
    var unregister = authRouter.registerSessionSocket(socket.data.sessionToken, socket);
    socket.emit('player:identity', socket.data.user);
    socket.on('room:create', function(_payload, callback) {
      var roomId;
      do { roomId = crypto.randomBytes(4).toString('hex'); } while (rooms.has(roomId));
      joinRoom(socket, roomId, callback).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to create the room.' });
      });
    });
    socket.on('room:join', function(payload, callback) {
      joinRoom(socket, payload && payload.roomId, callback).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to join the room.' });
      });
    });
    socket.on('room:leave', function(callback) {
      leaveRoom(socket).then(function() {
        if (typeof callback === 'function') callback({ ok: true });
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to leave the room.' });
      });
    });
    socket.on('player:update', function(payload) {
      if (!socket.data.roomId || !payload || typeof payload !== 'object') return;
      if (!Number.isFinite(payload.x) || payload.x < 0 || payload.x > 100000 || !Number.isFinite(payload.y) || payload.y < -10000 || payload.y > 10000) return;
      if (!Number.isInteger(payload.face) || ![-1, 1].includes(payload.face) || !SCENES.has(payload.scene)) return;
      var now = Date.now();
      if (now - (socket.data.lastUpdate || 0) < 40) return;
      socket.data.lastUpdate = now;
      var players = rooms.get(socket.data.roomId);
      var player = players && players.get(socket.id);
      if (!player) return;
      player.x = payload.x;
      player.y = payload.y;
      player.face = payload.face;
      player.scene = payload.scene;
      publishRoom(socket.data.roomId);
    });
    socket.on('disconnect', function() {
      unregister();
      leaveRoom(socket).catch(function(error) { console.error('Room session cleanup error:', error.message); });
    });
  });

  return io;
}

module.exports = { attachGameSocket: attachGameSocket };