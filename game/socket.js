var { Server } = require('socket.io');
var crypto = require('crypto');
var pool = require('../db');
var authRouter = require('../routes/auth');
var missionService = require('../services/missionService');
var { RoomRegistry } = require('./roomRegistry');
var { WorldManager } = require('./worldManager');
var { generateChunk, MIN_CHUNK_INDEX, MAX_CHUNK_INDEX } = require('./chunkGenerator');

var ROOM_ID = /^[a-zA-Z0-9_-]{3,24}$/;
var SCENES = new Set(['lobby', 'arena', 'run']);
var DIRECTORY_ROOM = 'rooms:directory';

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
  var roomRegistry = new RoomRegistry();
  var worldManager = new WorldManager({ roomRegistry: roomRegistry, onChange: publishDirectory });

  function publishDirectory() {
    io.to(DIRECTORY_ROOM).emit('rooms:update', roomRegistry.directory(worldManager));
  }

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
    return roomRegistry.players(roomId);
  }

  function publishRoom(roomId) {
    io.to(roomId).emit('room:players', { roomId: roomId, players: playersIn(roomId) });
  }

  async function persistPlayerRooms(userId) {
    var activeRooms = roomRegistry.membershipsForUser(userId);
    await pool.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [userId]
    );
    await pool.execute('UPDATE player_progress SET multiplayer_sessions = CAST(? AS JSON) WHERE user_id = ?', [JSON.stringify(activeRooms), userId]);
  }

  async function leaveRoom(socket) {
    var membership = roomRegistry.leave(socket.id);
    if (!membership) return;
    var roomId = membership.roomId;
    socket.data.roomId = null;
    await socket.leave(roomId);
    worldManager.leave(roomId, roomRegistry.roomCount(roomId));
    publishRoom(roomId);
    publishDirectory();
    await persistPlayerRooms(socket.data.user.id);
  }

  async function joinRoom(socket, roomId, callback) {
    var reply = typeof callback === 'function' ? callback : function() {};
    if (typeof roomId !== 'string' || !ROOM_ID.test(roomId)) return reply({ error: 'Room ID is invalid.' });
    var room = roomRegistry.rooms.get(roomId);
    if (!room) return reply({ error: 'Room ID was not found.' });
    if (roomRegistry.roomForSocket(socket.id) === roomId) return reply({ roomId: roomId, players: playersIn(roomId), world: worldManager.bootstrap(roomId) });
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
    var joined = roomRegistry.join(roomId, Object.assign({ socketId: socket.id }, player));
    if (joined.error) return reply({ error: joined.error });
    socket.data.roomId = roomId;
    worldManager.join(roomId, room.visibility);
    if (joined.previousRoomId) {
      worldManager.leave(joined.previousRoomId, roomRegistry.roomCount(joined.previousRoomId));
      await socket.leave(joined.previousRoomId);
      publishRoom(joined.previousRoomId);
    }
    await socket.join(roomId);
    try {
      await persistPlayerRooms(player.id);
    } catch (error) {
      roomRegistry.leave(socket.id);
      socket.data.roomId = null;
      await socket.leave(roomId);
      worldManager.leave(roomId, roomRegistry.roomCount(roomId));
      publishRoom(roomId);
      publishDirectory();
      return reply({ error: 'Failed to save the room session.' });
    }
    publishRoom(roomId);
    publishDirectory();
    reply({ roomId: roomId, players: playersIn(roomId), world: worldManager.bootstrap(roomId) });
  }

  io.on('connection', function(socket) {
    var unregister = authRouter.registerSessionSocket(socket.data.sessionToken, socket);
    socket.emit('player:identity', socket.data.user);
    function enqueueRoomOperation(operation) {
      var previous = socket.data.roomOperation || Promise.resolve();
      var next = previous.catch(function() {}).then(operation);
      socket.data.roomOperation = next;
      return next;
    }
    socket.on('room:create', function(_payload, callback) {
      enqueueRoomOperation(async function() {
        var roomId = roomRegistry.createPrivate(socket.data.user.id);
        try {
          await joinRoom(socket, roomId, function(response) {
            if (response && response.error) roomRegistry.removePrivate(roomId);
            if (typeof callback === 'function') callback(response);
          });
        } catch (error) {
          roomRegistry.removePrivate(roomId);
          if (typeof callback === 'function') callback({ error: 'Failed to create the room.' });
        }
      });
    });
    socket.on('room:join', function(payload, callback) {
      enqueueRoomOperation(() => joinRoom(socket, payload && payload.roomId, callback)).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to join the room.' });
      });
    });
    socket.on('room:leave', function(callback) {
      enqueueRoomOperation(() => leaveRoom(socket)).then(function() {
        if (typeof callback === 'function') callback({ ok: true });
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to leave the room.' });
      });
    });
    socket.on('rooms:subscribe', function(_payload, callback) {
      if (typeof _payload === 'function') callback = _payload;
      var now = Date.now();
      if (now - (socket.data.lastDirectorySubscribe || 0) < 1000) {
        if (typeof callback === 'function') callback({ error: 'Please wait before subscribing again.' });
        return;
      }
      socket.data.lastDirectorySubscribe = now;
      socket.join(DIRECTORY_ROOM);
      socket.emit('rooms:snapshot', roomRegistry.directory(worldManager));
      if (typeof callback === 'function') callback({ ok: true });
    });
    socket.on('rooms:unsubscribe', function() { socket.leave(DIRECTORY_ROOM); });
    function allowChunkRequest() {
      var now = Date.now();
      var requests = (socket.data.chunkRequestTimes || []).filter(time => now - time < 10000);
      if (requests.length >= 20) return false;
      requests.push(now);
      socket.data.chunkRequestTimes = requests;
      return true;
    }
    function allowOrbCollection() {
      var now = Date.now();
      var requests = (socket.data.orbCollectionTimes || []).filter(time => now - time < 10000);
      if (requests.length >= 20) return false;
      requests.push(now);
      socket.data.orbCollectionTimes = requests;
      return true;
    }
    socket.on('world:bootstrap', function(_payload, callback) {
      if (typeof _payload === 'function') callback = _payload;
      if (typeof callback !== 'function') return;
      var roomId = roomRegistry.roomForSocket(socket.id);
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before requesting its world.' });
      if (!allowChunkRequest()) return callback({ error: 'World request rate limit exceeded.' });
      callback({ world: worldManager.bootstrap(roomId), chunks: [worldManager.filterChunk(roomId, generateChunk(world, 0))] });
    });
    socket.on('world:chunks:request', function(payload, callback) {
      if (typeof callback !== 'function') return;
      var roomId = roomRegistry.roomForSocket(socket.id);
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before requesting world chunks.' });
      if (!allowChunkRequest()) return callback({ error: 'World request rate limit exceeded.' });
      var indices = payload && payload.chunkIndices;
      if (payload && payload.worldId && payload.worldId !== world.id) return callback({ error: 'World session has changed.' });
      if (!Array.isArray(indices) || indices.length < 1 || indices.length > 5 || indices.some(index => !Number.isInteger(index) || index < MIN_CHUNK_INDEX || index > MAX_CHUNK_INDEX)) {
        return callback({ error: 'Chunk request is invalid.' });
      }
      try {
        callback({ worldId: world.id, chunks: Array.from(new Set(indices)).map(index => worldManager.filterChunk(roomId, generateChunk(world, index))) });
      } catch (error) {
        callback({ error: 'Failed to generate world chunks.' });
      }
    });
    socket.on('world:orb:collect', async function(payload, callback) {
      if (typeof callback !== 'function') return;
      var roomId = roomRegistry.roomForSocket(socket.id);
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before collecting world orbs.' });
      if (!payload || payload.worldId !== world.id || typeof payload.orbId !== 'string' || payload.orbId.length > 200) {
        return callback({ error: 'Orb collection request is invalid.' });
      }
      if (!allowOrbCollection()) return callback({ error: 'Orb collection rate limit exceeded.' });

      var player = roomRegistry.memberForSocket(socket.id);
      var reservation = worldManager.reserveOrb(roomId, world.id, payload.orbId, player);
      if (reservation.error) return callback({ error: reservation.error });
      if (reservation.pending) return callback({ error: 'Orb collection is already being processed.' });
      if (reservation.collected) {
        return callback(Object.assign({}, reservation.result, { worldId: world.id, orbId: payload.orbId, duplicate: true }));
      }

      var eventId = crypto.createHash('sha256').update(world.id + ':' + payload.orbId).digest('hex');
      try {
        var result = await missionService.applyVerifiedEvent(socket.data.user.id, {
          type: 'orb_collected',
          eventId: eventId,
          delta: 1,
          source: 'server'
        });
        if (worldManager.completeOrb(roomId, world.id, payload.orbId, socket.data.user.id, result)) {
          io.to(roomId).emit('world:orb:collected', { worldId: world.id, orbId: payload.orbId, collectorId: socket.data.user.id });
        }
        callback(Object.assign({}, result, { worldId: world.id, orbId: payload.orbId }));
      } catch (error) {
        worldManager.releaseOrb(roomId, world.id, payload.orbId, socket.data.user.id);
        callback({ error: error.status && error.status < 500 ? error.message : 'Orb could not be collected right now.' });
      }
    });
    socket.on('player:update', function(payload) {
      if (!socket.data.roomId || !payload || typeof payload !== 'object') return;
      if (!Number.isFinite(payload.x) || payload.x < 0 || payload.x > 100000 || !Number.isFinite(payload.y) || payload.y < -10000 || payload.y > 10000) return;
      if (!Number.isInteger(payload.face) || ![-1, 1].includes(payload.face) || !SCENES.has(payload.scene)) return;
      var now = Date.now();
      if (now - (socket.data.lastUpdate || 0) < 40) return;
      socket.data.lastUpdate = now;
      var result = roomRegistry.update(socket.id, payload);
      if (!result) return;
      publishRoom(result.roomId);
      if (result.sceneChanged) publishDirectory();
    });
    socket.on('disconnect', function() {
      unregister();
      enqueueRoomOperation(() => leaveRoom(socket)).catch(function(error) { console.error('Room session cleanup error:', error.message); });
    });
  });

  var closeIo = io.close.bind(io);
  io.close = function(callback) {
    worldManager.shutdown();
    return closeIo(callback);
  };
  return io;
}

module.exports = { attachGameSocket: attachGameSocket };