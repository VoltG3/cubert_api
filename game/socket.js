var { Server } = require('socket.io');
var crypto = require('crypto');
var pool = require('../db');
var authRouter = require('../routes/auth');
var missionService = require('../services/missionService');
var chatService = require('../services/chatService');
var chatPresence = require('../services/chatPresence');
var playerGameRestrictionService = require('../services/playerGameRestrictionService');
var { createGameSessionService } = require('../services/gameSessionService');
var { createArenaSessionService } = require('../services/arenaSessionService');
var { createHealingItemService } = require('../services/healingItemService');
var duckcoinTransferService = require('../services/duckcoinTransferService');
var { RoomRegistry } = require('./roomRegistry');
var { WorldManager } = require('./worldManager');
var { ArenaManager } = require('./arenaManager');
var { WeaponEnergyManager } = require('./weaponEnergyManager');
var { attackRange, selectTarget } = require('./arenaCombat');
var { loadWorldConfiguration } = require('./worldConfig');
var { generateChunk, MIN_CHUNK_INDEX, MAX_CHUNK_INDEX } = require('./chunkGenerator');

var ROOM_ID = /^[a-zA-Z0-9_-]{3,24}$/;
var SCENES = new Set(['lobby', 'arena', 'run']);
var DIRECTORY_ROOM = 'rooms:directory';
var DEFAULT_PLAYER_COLOR = '#00FFFF';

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

function isValidWorldPosition(position, world) {
  if (!position || !world || !world.config || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return false;
  var maximumX = (MAX_CHUNK_INDEX + 1) * world.config.chunkWidth;
  return position.x >= 0 && position.x <= maximumX && position.y >= -10000 && position.y <= 10000;
}

function isValidScenePosition(position, scene, world) {
  if (!isValidWorldPosition(position, world)) return false;
  if (scene === 'run') return true;
  var level = world.config.levels.find(function(item) { return item.levelKey === scene; });
  return Boolean(level && Number.isFinite(Number(level.worldWidth)) && position.x >= 10 &&
    position.x <= Number(level.worldWidth) - 10 && position.y >= -20 && position.y <= 1000);
}

function attachGameSocket(server, options) {
  options = options || {};
  var io = new Server(server, { path: '/api/socket.io', serveClient: false });
  var roomRegistry = new RoomRegistry();
  var pendingSocketCleanups = new Set();
  var chatSendTimesByUser = new Map();
  var arenaOperationQueues = new Map();
  var soloWorldSockets = new Map();
  var worldManager = new WorldManager({ roomRegistry: roomRegistry, onChange: publishDirectory });
  var gameSessionService = options.gameSessionService || createGameSessionService({ missionService: missionService });
  var arenaSessionService = options.arenaSessionService || createArenaSessionService();
  var healingItemService = options.healingItemService || createHealingItemService(pool);
  duckcoinTransferService.setNotifier(function(event) {
    event.userIds.forEach(function(userId) {
      var userIdString = String(userId);
      var balance = event.senderBalance === undefined
        ? (event.balances || []).find(function(item) { return String(item.userId) === userIdString; })
        : String(event.transfer.senderId) === userIdString ? { balance: event.senderBalance } : null;
      io.to(accountRoom(userIdString)).emit('duckcoin:transfer', {
        type: event.type,
        transfer: event.transfer,
        balance: balance ? Number(balance.balance) : undefined
      });
      if (event.type === 'created' && String(event.transfer.recipientId) === userIdString) {
        io.to(accountRoom(userIdString)).emit('duckcoin:offer', { transfer: event.transfer });
      }
    });
  });
  gameSessionService.start(io);
  duckcoinTransferService.start();

  function allowChatMessage(userId) {
    var key = String(userId);
    var now = Date.now();
    var recent = (chatSendTimesByUser.get(key) || []).filter(function(time) { return now - time < 10000; });
    if (recent.length >= 8) {
      chatSendTimesByUser.set(key, recent);
      return false;
    }
    recent.push(now);
    chatSendTimesByUser.set(key, recent);
    return true;
  }

  function accountRoom(userId) {
    return 'account:' + String(userId);
  }

  function enqueueArenaOperation(roomId, operation) {
    var key = String(roomId || 'unjoined');
    var previous = arenaOperationQueues.get(key) || Promise.resolve();
    var next = previous.catch(function() {}).then(operation);
    arenaOperationQueues.set(key, next);
    function clear() {
      if (arenaOperationQueues.get(key) === next) arenaOperationQueues.delete(key);
    }
    next.then(clear, clear);
    return next;
  }

  function registerSoloWorldSocket(socket, roomId) {
    var previousRoomId = socket.data.soloWorldId;
    if (previousRoomId && previousRoomId !== roomId) unregisterSoloWorldSocket(socket);
    socket.data.soloWorldId = roomId;
    var sockets = soloWorldSockets.get(roomId) || new Set();
    sockets.add(socket.id);
    soloWorldSockets.set(roomId, sockets);
  }

  function unregisterSoloWorldSocket(socket) {
    var roomId = socket.data.soloWorldId;
    if (!roomId) return;
    socket.data.soloWorldId = null;
    var sockets = soloWorldSockets.get(roomId);
    if (!sockets) return;
    sockets.delete(socket.id);
    if (!sockets.size) {
      soloWorldSockets.delete(roomId);
      worldManager.leave(roomId, 0);
    }
  }

  playerGameRestrictionService.setNotifier(function(event) {
    var active = event.type === 'restricted' ? event.restriction : null;
    io.sockets.sockets.forEach(function(client) {
      if (String(client.data.user && client.data.user.id) !== String(event.userId)) return;
      client.data.gameRestrictionCheckedAt = Date.now();
      client.data.gameRestriction = active;
    });
    io.to(accountRoom(event.userId)).emit('game:restriction', event);
  });

  async function getSocketRestriction(socket) {
    var now = Date.now();
    if (socket.data.gameRestrictionCheckedAt && now - socket.data.gameRestrictionCheckedAt < 1000) return socket.data.gameRestriction;
    var restriction = await playerGameRestrictionService.getActiveRestriction(socket.data.user.id);
    socket.data.gameRestriction = restriction;
    socket.data.gameRestrictionCheckedAt = now;
    return restriction;
  }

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

  function playersIn(roomId, scene, world) {
    world = world || worldManager.get(roomId);
    return roomRegistry.players(roomId).filter(function(player) { return !scene || player.scene === scene; }).map(function(player) {
      return player.scene === 'arena'
        ? Object.assign({}, player, { weaponEnergy: weaponEnergyManager.snapshot(player.id, world && world.config.weaponSettingsByKey) })
        : player;
    });
  }

  function publishRoom(roomId) {
    var serverTime = Date.now();
    var world = worldManager.get(roomId);
    var sceneCounts = roomRegistry.sceneCounts(roomId);
    ['lobby', 'arena', 'run'].forEach(function(scene) {
      var players = playersIn(roomId, scene, world);
      roomRegistry.socketsInScene(roomId, scene).forEach(function(socketId) {
        io.to(socketId).emit('room:players', { roomId: roomId, serverTime: serverTime, players: players, sceneCounts: sceneCounts });
        if (scene === 'arena' && world) {
          io.to(socketId).emit('arena:snapshot', {
            roomId: roomId,
            worldId: world.id,
            serverTime: serverTime,
            players: arenaManager.snapshot(roomId),
            effects: arenaManager.roomEffects(roomId)
          });
        }
      });
    });
  }

  function emitArena(roomId, event, payload) {
    roomRegistry.socketsInScene(roomId, 'arena').forEach(function(socketId) { io.to(socketId).emit(event, payload); });
  }

  var weaponEnergyManager = new WeaponEnergyManager();
  var hydratedEnergyUsers = new Set();
  async function hydrateWeaponEnergy(userId, weaponSettings) {
    var userKey = String(userId);
    if (hydratedEnergyUsers.has(userKey)) return;
    var rows = (await pool.execute('SELECT w.weapon_key AS weaponId, e.current_charges AS currentCharges, e.pending_recharges AS pendingRecharges, e.attack_cooldown_at AS attackCooldownAt FROM weapon_energy_state e JOIN weapons w ON w.id = e.weapon_id WHERE e.user_id = ?', [userId]))[0];
    rows.forEach(function(row) {
      weaponEnergyManager.hydrate(userId, row.weaponId, {
        currentCharges: Number(row.currentCharges),
        pendingRecharges: row.pendingRecharges,
        attackCooldownAt: Number(row.attackCooldownAt)
      }, weaponSettings && weaponSettings[row.weaponId]);
    });
    hydratedEnergyUsers.add(userKey);
  }

  async function persistWeaponEnergy(userId, weaponId, weaponSettings) {
    var state = weaponEnergyManager.serialize(userId, weaponId, weaponSettings && weaponSettings[weaponId]);
    if (!state) throw new Error('Weapon energy state is unavailable.');
    var result = (await pool.execute(
      'INSERT INTO weapon_energy_state (user_id, weapon_id, current_charges, pending_recharges, attack_cooldown_at) SELECT ?, w.id, ?, CAST(? AS JSON), ? FROM weapons w WHERE w.weapon_key = ? ON DUPLICATE KEY UPDATE current_charges = VALUES(current_charges), pending_recharges = VALUES(pending_recharges), attack_cooldown_at = VALUES(attack_cooldown_at)',
      [userId, state.currentCharges, JSON.stringify(state.pendingRecharges), state.attackCooldownAt, weaponId]
    ))[0];
  }

  async function persistAllWeaponEnergy(userId, weaponSettings) {
    var snapshot = weaponEnergyManager.snapshot(userId, weaponSettings).weapons;
    for (var weaponId of Object.keys(snapshot)) await persistWeaponEnergy(userId, weaponId, weaponSettings);
  }

  var arenaManager = new ArenaManager({
    roomRegistry: roomRegistry,
    onChange: publishRoom,
    onRespawn: async function(state) {
      var world = worldManager.get(state.roomId);
      var weaponSettings = world && world.config.weaponSettingsByKey;
      weaponEnergyManager.refillUser(state.userId, weaponSettings);
      try {
        await persistAllWeaponEnergy(state.userId, weaponSettings);
      } catch (error) {
        console.error('Arena energy refill error:', error.message);
        throw error;
      }
    }
  });
  if (typeof options.onArenaManager === 'function') options.onArenaManager(arenaManager);

  async function persistPlayerRooms(userId) {
    var activeRooms = roomRegistry.membershipsForUser(userId);
    await pool.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [userId]
    );
    await pool.execute('UPDATE player_progress SET multiplayer_sessions = CAST(? AS JSON) WHERE user_id = ?', [JSON.stringify(activeRooms), userId]);
  }

  async function loadPlayerAppearance(userId) {
    await pool.execute(
      'INSERT IGNORE INTO player_profiles (user_id, player_color) VALUES (?, ?)',
      [userId, DEFAULT_PLAYER_COLOR]
    );
    await pool.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [userId]
    );
    await pool.execute('INSERT IGNORE INTO player_owned_items (user_id, item_type, item_key) VALUES (?, \'accessory\', \'duck_beak\')', [userId]);
    var profileRows = (await pool.execute('SELECT player_color FROM player_profiles WHERE user_id = ?', [userId]))[0];
    var progressRows = (await pool.execute('SELECT player_equpement FROM player_progress WHERE user_id = ?', [userId]))[0];
    var ownedRows = (await pool.execute('SELECT item_type AS itemType, item_key AS itemKey FROM player_owned_items WHERE user_id = ?', [userId]))[0];
    var playerColor = profileRows[0] && typeof profileRows[0].player_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(profileRows[0].player_color)
      ? profileRows[0].player_color.toUpperCase()
      : DEFAULT_PLAYER_COLOR;
    var equipment = progressRows[0] && progressRows[0].player_equpement;
    if (typeof equipment === 'string') {
      try { equipment = JSON.parse(equipment); } catch (error) { equipment = {}; }
    }
    if (!equipment || typeof equipment !== 'object' || Array.isArray(equipment)) equipment = {};
    var owns = function(itemType, itemKey) {
      return ownedRows.some(function(item) { return item.itemType === itemType && item.itemKey === itemKey; });
    };
    return {
      playerColor: playerColor,
      equippedHatId: equipment.hat === 'none' || owns('hat', equipment.hat) ? equipment.hat || 'none' : 'none',
      equippedWeaponId: equipment.weapon === 'fist' || owns('weapon', equipment.weapon) ? equipment.weapon || 'fist' : 'fist',
      equippedAccessoryId: equipment.accessory === 'none' || owns('accessory', equipment.accessory) ? equipment.accessory || 'duck_beak' : 'duck_beak'
    };
  }

  async function leaveRoom(socket) {
    var membership = roomRegistry.leave(socket.id);
    if (!membership) return;
    var roomId = membership.roomId;
    socket.data.roomId = null;
    arenaManager.leave(roomId, membership.player.id, false);
    await socket.leave(roomId);
    worldManager.leave(roomId, roomRegistry.roomCount(roomId));
    if (roomRegistry.roomCount(roomId) === 0) arenaManager.disposeRoom(roomId);
    publishRoom(roomId);
    publishDirectory();
    await persistPlayerRooms(socket.data.user.id);
  }

  async function joinRoom(socket, roomId, callback) {
    var reply = typeof callback === 'function' ? callback : function() {};
    var restriction = await getSocketRestriction(socket);
    if (restriction) return reply({ error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction });
    if (typeof roomId !== 'string' || !ROOM_ID.test(roomId)) return reply({ error: 'Room ID is invalid.' });
    var room = roomRegistry.rooms.get(roomId);
    if (!room) return reply({ error: 'Room ID was not found.' });
    if (roomRegistry.roomForSocket(socket.id) === roomId) {
      var currentScene = roomRegistry.sceneForSocket(socket.id) || 'lobby';
      return reply({ roomId: roomId, players: playersIn(roomId, currentScene), sceneCounts: roomRegistry.sceneCounts(roomId), world: worldManager.bootstrap(roomId), serverTime: Date.now() });
    }
    var existingWorld = worldManager.get(roomId);
    var worldConfiguration;
    try {
      worldConfiguration = existingWorld ? existingWorld.config : await loadWorldConfiguration(pool);
      await hydrateWeaponEnergy(socket.data.user.id, worldConfiguration.weaponSettingsByKey);
    } catch (error) {
      console.error('World configuration error:', error.message);
      return reply({ error: 'Game world configuration is unavailable. Please retry after the catalog is repaired.' });
    }
    var lobbyLevel = worldConfiguration.levels.find(level => level.levelKey === 'lobby');
    var lobbySpawn = lobbyLevel && lobbyLevel.spawns.start;
    if (!lobbySpawn) return reply({ error: 'Game world configuration is missing lobby.start.' });
    var appearance = await loadPlayerAppearance(socket.data.user.id);
    var player = {
      id: socket.data.user.id,
      username: socket.data.user.username,
      displayName: socket.data.user.username,
      playerColor: appearance.playerColor,
      equippedHatId: appearance.equippedHatId,
      equippedWeaponId: appearance.equippedWeaponId,
      equippedAccessoryId: appearance.equippedAccessoryId,
      x: lobbySpawn.x,
      y: lobbySpawn.y + 10,
      face: 1,
      scene: 'lobby',
      joinedAt: new Date().toISOString()
    };
    var joined = roomRegistry.join(roomId, Object.assign({ socketId: socket.id }, player));
    if (joined.error) return reply({ error: joined.error });
    unregisterSoloWorldSocket(socket);
    if (joined.previousRoomId) arenaManager.leave(joined.previousRoomId, player.id, false);
    socket.data.roomId = roomId;
    worldManager.join(roomId, room.visibility, worldConfiguration);
    if (joined.previousRoomId) {
      worldManager.leave(joined.previousRoomId, roomRegistry.roomCount(joined.previousRoomId));
      await socket.leave(joined.previousRoomId);
      if (roomRegistry.roomCount(joined.previousRoomId) === 0) arenaManager.disposeRoom(joined.previousRoomId);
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
    var joinedScene = roomRegistry.sceneForSocket(socket.id) || 'lobby';
    try {
      await gameSessionService.attach(player.id, socket.id);
    } catch (error) {
      console.error('Game session start error:', error.message);
    }
    reply({ roomId: roomId, players: playersIn(roomId, joinedScene), sceneCounts: roomRegistry.sceneCounts(roomId), world: worldManager.bootstrap(roomId), serverTime: Date.now() });
  }

  io.on('connection', function(socket) {
    var unregister = authRouter.registerSessionSocket(socket.data.sessionToken, socket);
    var accountId = String(socket.data.user.id);
    socket.join(accountRoom(accountId));
    var wasOffline = chatPresence.add(accountId);
    socket.emit('chat:presence:snapshot', { userIds: chatPresence.onlineUserIds() });
    if (wasOffline) io.emit('chat:presence', { userId: accountId, online: true });
    socket.emit('player:identity', socket.data.user);
    socket.on('chat:send', async function(payload, callback) {
      if (typeof callback !== 'function') return;
      if (!allowChatMessage(accountId)) {
        return callback({ error: { code: 'RATE_LIMITED', message: 'Please wait before sending another chat message.' } });
      }
      try {
        var result = await chatService.sendMessage(accountId, payload);
        if (!result.duplicate) {
          await gameSessionService.recordActivity(accountId, socket.id, 'chat_message');
          var message = result.message;
          if (message.channel === 'global') io.emit('chat:message', message);
          else {
            io.to(accountRoom(message.senderId)).to(accountRoom(message.recipientId)).emit('chat:message', message);
            if (!await chatService.isMuted(message.recipientId, message.senderId)) {
              io.to(accountRoom(message.recipientId)).emit('chat:unread', { messageId: message.id, senderId: message.senderId });
            }
          }
        }
        callback({ ok: true, message: result.message, duplicate: result.duplicate });
      } catch (error) {
        if (!error.status || error.status >= 500) console.error('Chat send error:', error.message);
        callback({ error: { code: error.code || 'CHAT_UNAVAILABLE', message: error.status ? error.message : 'Chat is temporarily unavailable.' } });
      }
    });
    socket.on('session:continue', async function(_payload, callback) {
      if (typeof callback !== 'function') return;
      try {
        var restriction = await getSocketRestriction(socket);
        if (restriction) return callback({ error: { code: 'GAME_RESTRICTED', message: 'Game access is temporarily restricted.', restriction: restriction } });
        var result = await gameSessionService.continuePlaying(accountId, socket.id);
        callback(result.ok ? { ok: true, deadline: result.deadline } : { error: { code: result.code, message: 'Game session is no longer active.' } });
      } catch (error) {
        console.error('Session activity update error:', error.message);
        callback({ error: { code: 'SESSION_UNAVAILABLE', message: 'Your activity could not be saved.' } });
      }
    });
    socket.on('session:input', function(payload) {
      if (socket.data.gameRestriction && new Date(socket.data.gameRestriction.expiresAt).getTime() > Date.now()) return;
      var validCodes = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'KeyE', 'KeyQ', 'KeyW'];
      var now = Date.now();
      if (!payload || Object.keys(payload).some(function(key) { return key !== 'inputCode'; }) || !validCodes.includes(payload.inputCode) || now - (socket.data.lastSessionInputAt || 0) < 1000) return;
      socket.data.lastSessionInputAt = now;
      gameSessionService.recordActivity(accountId, socket.id, 'accepted_input')
        .catch(function(error) { console.error('Game input activity error:', error.message); });
    });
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
      enqueueRoomOperation(async function() {
        await leaveRoom(socket);
        await gameSessionService.detach(accountId, socket.id, 'exit');
      }).then(function() {
        if (typeof callback === 'function') callback({ ok: true });
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Failed to leave the room.' });
      });
    });
    socket.on('arena:enter', function(payload, callback) {
      enqueueRoomOperation(async function() {
        var restriction = await getSocketRestriction(socket);
        if (restriction) return { error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction };
        var requestId = payload && payload.requestId;
        if (!Number.isSafeInteger(requestId) || requestId < 1 || requestId <= (socket.data.lastArenaEntryRequestId || 0)) return { error: 'Arena entry request is stale.' };
        socket.data.lastArenaEntryRequestId = requestId;
        var roomId = roomRegistry.roomForSocket(socket.id);
        var member = roomRegistry.memberForSocket(socket.id);
        var world = roomId && worldManager.get(roomId);
        if (!roomId || !member || !world) return { error: 'Join a multiplayer room before entering the arena.' };
        if (member.scene === 'arena') return { roomId: roomId, players: playersIn(roomId, 'arena', world), sceneCounts: roomRegistry.sceneCounts(roomId), serverTime: Date.now() };
        if (member.scene !== 'lobby') return { error: 'Return to the lobby before entering the arena.' };
        var lobby = world.config.levels.find(function(item) { return item.levelKey === 'lobby'; });
        var arenaStation = lobby && lobby.placements.find(function(placement) { return placement.categoryKey === 'station' && placement.properties.scene === 'arena'; });
        var interactionDistance = Number(lobby && lobby.settings.interactionDistance) || 60;
        var stationCenter = arenaStation ? arenaStation.x + arenaStation.width / 2 : null;
        if (!Number.isFinite(stationCenter) || Math.abs(member.x - stationCenter) >= interactionDistance) return { error: 'Move to the arena station before entering.' };
        var arenaLevel = world.config.levels.find(function(item) { return item.levelKey === 'arena'; });
        var spawnPoints = arenaLevel && Object.keys(arenaLevel.spawns).filter(function(key) { return /^arena_\d{2}$/.test(key); }).sort().map(function(key) {
          return { spawnKey: key, x: arenaLevel.spawns[key].x, y: arenaLevel.spawns[key].y };
        });
        var session = await arenaSessionService.getOrStartSession(roomId, member.id);
        var arenaSettings = Object.assign({}, arenaLevel && arenaLevel.settings.arena, { session: session });
        var entered = arenaManager.enter(roomId, socket.id, member.id, spawnPoints, arenaSettings, false);
        if (entered.error) return { error: entered.error };
        roomRegistry.update(socket.id, { x: entered.x, y: entered.y, face: member.face, scene: 'arena' });
        socket.data.activeArenaEntryRequestId = requestId;
        return { roomId: roomId, players: playersIn(roomId, 'arena', world), sceneCounts: roomRegistry.sceneCounts(roomId), serverTime: Date.now() };
      }).then(function(response) {
        if (typeof callback === 'function') callback(response);
        if (response && response.roomId && !response.error) {
          publishRoom(response.roomId);
          publishDirectory();
        }
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Arena entry could not be completed.' });
      });
    });
    socket.on('arena:cancel-entry', function(payload, callback) {
      enqueueRoomOperation(async function() {
        var roomId = roomRegistry.roomForSocket(socket.id);
        var member = roomRegistry.memberForSocket(socket.id);
        var requestId = payload && payload.requestId;
        if (!roomId || !member || member.scene !== 'arena' || requestId !== socket.data.activeArenaEntryRequestId) return { ok: true };
        var world = worldManager.get(roomId);
        var lobby = world && world.config.levels.find(function(item) { return item.levelKey === 'lobby'; });
        var spawn = lobby && lobby.spawns.return_from_arena;
        if (!spawn) return { error: 'The lobby return point is unavailable.' };
        arenaManager.leave(roomId, member.id, false);
        roomRegistry.update(socket.id, { x: spawn.x, y: spawn.y + 10, face: member.face, scene: 'lobby' });
        socket.data.activeArenaEntryRequestId = null;
        return { ok: true, roomId: roomId };
      }).then(function(response) {
        if (typeof callback === 'function') callback(response);
        if (response && response.roomId && !response.error) {
          publishRoom(response.roomId);
          publishDirectory();
        }
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Arena entry cancellation could not be completed.' });
      });
    });
    socket.on('player:appearance:refresh', function(_payload, callback) {
      if (typeof _payload === 'function') callback = _payload;
      enqueueRoomOperation(async function() {
        var roomId = roomRegistry.roomForSocket(socket.id);
        if (!roomId) return { error: 'Join a room before refreshing appearance.' };
        var appearance = await loadPlayerAppearance(socket.data.user.id);
        if (!roomRegistry.updateAppearance(socket.id, appearance)) return { error: 'Player appearance could not be updated.' };
        publishRoom(roomId);
        publishDirectory();
        return { ok: true };
      }).then(function(result) {
        if (typeof callback === 'function') callback(result);
      }).catch(function() {
        if (typeof callback === 'function') callback({ error: 'Player appearance could not be refreshed.' });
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
    function allowArenaAttack() {
      var now = Date.now();
      var requests = (socket.data.arenaAttackTimes || []).filter(time => now - time < 1000);
      if (requests.length >= 20) return false;
      requests.push(now);
      socket.data.arenaAttackTimes = requests;
      return true;
    }
    socket.on('arena:attack', function(payload, callback) {
      var reply = typeof callback === 'function' ? callback : function() {};
      enqueueRoomOperation(function() {
        return enqueueArenaOperation(socket.data.roomId, async function() {
        var actionId = payload && payload.actionId;
        if (typeof actionId !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(actionId)) return { error: 'Arena action identifier is invalid.' };
        var restriction = await getSocketRestriction(socket);
        if (restriction) return { error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction };
        var receipts = socket.data.arenaAttackReceipts || new Map();
        socket.data.arenaAttackReceipts = receipts;
        var now = Date.now();
        receipts.forEach(function(receipt, id) { if (now - receipt.createdAt > 30000) receipts.delete(id); });
        if (receipts.has(actionId)) return receipts.get(actionId).response;
        function finish(response) {
          receipts.set(actionId, { response: response, createdAt: Date.now() });
          while (receipts.size > 64) receipts.delete(receipts.keys().next().value);
          return response;
        }
        if (!allowArenaAttack()) return finish({ error: 'Arena attack rate limit exceeded.' });
        var roomId = roomRegistry.roomForSocket(socket.id);
        var world = roomId && worldManager.get(roomId);
        var attacker = roomRegistry.memberForSocket(socket.id);
        if (!roomId || !world || !attacker || attacker.scene !== 'arena') return finish({ error: 'Join the arena before attacking.' });
        var attackerState = arenaManager.get(roomId, attacker.id);
        if (!attackerState || !attackerState.alive) return finish({ error: 'Your arena avatar is unavailable.' });
        var appearance;
        try {
          appearance = await loadPlayerAppearance(socket.data.user.id);
        } catch (error) {
          return finish({ error: 'Equipped weapon could not be validated.' });
        }
        if (attacker.equippedWeaponId !== appearance.equippedWeaponId || attacker.playerColor !== appearance.playerColor || attacker.equippedHatId !== appearance.equippedHatId || attacker.equippedAccessoryId !== appearance.equippedAccessoryId) {
          roomRegistry.updateAppearance(socket.id, appearance);
          publishRoom(roomId);
        }
        var weapon = world.config.weaponsByKey[appearance.equippedWeaponId];
        var visual = weapon && {
          effectKey: weapon.effectKey,
          cosmeticEffectKey: weapon.cosmeticEffectKey,
          soundKey: weapon.soundKey
        };
        if (!weapon || !visual || !Number.isSafeInteger(Number(weapon.damage)) || Number(weapon.damage) < 1) return finish({ error: 'Equipped weapon is unavailable.' });
        if (attackerState.spawnProtectionUntil > Date.now()) {
          return finish({ error: 'Spawn protection prevents attacking.', weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey) });
        }
        var selection = selectTarget(attacker, roomRegistry.players(roomId), weapon);
        var target = selection && selection.target;
        var targetState = target && arenaManager.get(roomId, target.id);
        if (targetState && targetState.spawnProtectionUntil > Date.now()) {
          return finish({ error: 'Target spawn protection is active.', weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey) });
        }
        var energySettings = world.config.weaponSettingsByKey[appearance.equippedWeaponId];
        var energyBefore = weaponEnergyManager.serialize(attacker.id, appearance.equippedWeaponId, energySettings);
        var use = weaponEnergyManager.consume(attacker.id, appearance.equippedWeaponId, energySettings);
        if (use.error) return finish({ error: use.error, weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey) });
        try {
          await persistWeaponEnergy(attacker.id, appearance.equippedWeaponId, world.config.weaponSettingsByKey);
        } catch (error) {
          weaponEnergyManager.hydrate(attacker.id, appearance.equippedWeaponId, energyBefore, energySettings);
          return finish({ error: 'Weapon charge could not be saved.', weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey) });
        }
        if (attackerState.arenaSessionId && typeof arenaSessionService.touchSession === 'function') {
          try { await arenaSessionService.touchSession(attackerState.arenaSessionId); }
          catch (sessionError) { console.error('Arena session activity error:', sessionError.message); }
        }

        var eventId = crypto.randomUUID();
        var startedAt = use.usedAt + use.state.activationDelayMs;
        var weaponRange = selection ? selection.range : attackRange(weapon);
        var reserveUse = targetState ? arenaManager.reserveConsumption(targetState, Number(weapon.damage)) : null;
        if (reserveUse) {
          try {
            var reserveConsumption = await healingItemService.consume(target.id, reserveUse.itemKey, crypto.randomUUID(), reserveUse.quantity);
            io.to(accountRoom(target.id)).emit('items:inventory', { inventory: reserveConsumption.inventory });
          } catch (reserveError) {
            arenaManager.setReserve(roomId, target.id, null, 0, 0, targetState.lifeId, targetState.hpRevision);
            targetState = arenaManager.get(roomId, target.id);
            io.to(accountRoom(target.id)).emit('arena:reserve:error', { message: 'HP reserve inventory could not be consumed; reserve was deactivated.' });
          }
        }
        var combat = target ? arenaManager.damage(roomId, attacker.id, target.id, Number(weapon.damage), attackerState.lifeId, targetState && targetState.lifeId) : null;
        if (combat && combat.error) return finish({ error: combat.error, weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey) });
        var effect = {
          eventId: eventId,
          actionId: actionId,
          roomId: roomId,
          worldId: world.id,
          scope: 'room',
          attackerId: String(attacker.id),
          targetId: target ? String(target.id) : null,
          weaponKey: appearance.equippedWeaponId,
          effectKey: visual.effectKey,
          soundKey: visual.soundKey,
          x: attacker.x,
          y: attacker.y,
          targetX: target ? target.x : attacker.x + attacker.face * weaponRange,
          targetY: target ? target.y : attacker.y,
          face: attacker.face,
          range: weaponRange,
          projectileCount: Number(weapon.projectileCount) || 1,
          projectileSpeed: Number(weapon.projectileSpeed) || 0,
          projectileColor: weapon.projectileColor || '#aaf7ff',
          startedAt: startedAt,
          expiresAt: startedAt + use.state.effectDurationMs
        };
        emitArena(roomId, 'arena:effect', effect);
        arenaManager.addRoomEffect(roomId, effect);
        if (target && combat) {
          if (combat.defeated) {
            try {
              var scoreResult = await arenaSessionService.recordDefeat({
                sessionId: attackerState.arenaSessionId,
                eventId: crypto.randomUUID(),
                attackerId: attacker.id,
                victimId: target.id
              });
              scoreResult.scores.forEach(function(score) {
                arenaManager.updateScore(roomId, score.userId, Object.assign({}, score, { sessionId: attackerState.arenaSessionId }));
              });
            } catch (scoreError) {
              console.error('Arena session score persistence error:', scoreError.message);
            }
          }
          var hitResult;
          try {
            hitResult = await missionService.applyVerifiedEvent(attacker.id, {
              type: 'arena_hit_confirmed', eventId: eventId, delta: 1, source: 'server',
              attackerId: attacker.id, victimId: target.id, victimIsPlayer: true
            });
            socket.emit('arena:mission', { eventId: eventId, eventType: 'arena_hit_confirmed', result: hitResult });
            if (combat.defeated) {
              var defeatEventId = crypto.randomUUID();
              var defeatResult = await missionService.applyVerifiedEvent(attacker.id, {
                type: 'arena_player_defeated', eventId: defeatEventId, delta: 1, source: 'server',
                attackerId: attacker.id, victimId: target.id, victimIsPlayer: true
              });
              socket.emit('arena:mission', { eventId: defeatEventId, eventType: 'arena_player_defeated', result: defeatResult });
            }
          } catch (error) {
            console.error('Arena mission event error:', error.message);
          }
          arenaManager.addCosmeticEffect(roomId, target.id, {
            eventId: eventId,
            effectKey: visual.cosmeticEffectKey,
            startedAt: startedAt,
            expiresAt: startedAt + use.state.effectDurationMs
          });
        }
        await gameSessionService.recordActivity(attacker.id, socket.id, 'arena_attack');
        publishRoom(roomId);
        return finish({
          ok: true,
          actionId: actionId,
          eventId: eventId,
          weaponKey: appearance.equippedWeaponId,
          hit: Boolean(target && combat && !combat.error),
          targetUserId: target ? String(target.id) : null,
          damage: target && combat ? combat.damage : 0,
          hp: target && combat ? combat.hp : null,
          defeated: Boolean(target && combat && combat.defeated),
          respawnAt: target && combat ? combat.respawnAt : null,
          weaponEnergy: weaponEnergyManager.snapshot(attacker.id, world.config.weaponSettingsByKey),
          serverTime: Date.now()
        });
        });
      }).then(reply).catch(function(error) {
        reply({ error: error.status && error.status < 500 ? error.message : 'Arena attack could not be processed.' });
      });
    });
    socket.on('arena:heal', function(payload, callback) {
      var reply = typeof callback === 'function' ? callback : function() {};
      enqueueRoomOperation(function() {
        return enqueueArenaOperation(socket.data.roomId, async function() {
          var requestId = payload && payload.requestId;
          var itemKey = payload && payload.itemKey;
          var lifeId = payload && payload.lifeId;
          var hpRevision = payload && payload.hpRevision;
          if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(requestId) || typeof itemKey !== 'string' || typeof lifeId !== 'string' || !Number.isSafeInteger(hpRevision)) {
            return { error: 'Arena healing request is invalid.' };
          }
          var receipts = socket.data.arenaHealReceipts || new Map();
          socket.data.arenaHealReceipts = receipts;
          var now = Date.now();
          receipts.forEach(function(receipt, id) { if (now - receipt.createdAt > 30000) receipts.delete(id); });
          if (receipts.has(requestId)) return receipts.get(requestId).response;
          function finish(response) {
            receipts.set(requestId, { response: response, createdAt: Date.now() });
            while (receipts.size > 64) receipts.delete(receipts.keys().next().value);
            return response;
          }
          var restriction = await getSocketRestriction(socket);
          if (restriction) return finish({ error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction });
          var roomId = roomRegistry.roomForSocket(socket.id);
          var world = roomId && worldManager.get(roomId);
          var member = roomRegistry.memberForSocket(socket.id);
          if (!roomId || !world || !member || member.scene !== 'arena') return finish({ error: 'Join the multiplayer arena before using healing items.' });
          var state = arenaManager.get(roomId, member.id);
          if (!state || !state.alive || state.hp <= 0) return finish({ error: 'Defeated players cannot use healing items.' });
          if (state.lifeId !== lifeId) return finish({ error: 'Arena avatar life has changed.' });
          if (state.hpRevision !== hpRevision) return finish({ error: 'Arena health state changed; request was superseded.' });
          var item = (world.config.healingItems || []).find(function(entry) {
            return entry.itemKey === itemKey && entry.isActive && Number.isSafeInteger(Number(entry.healAmount));
          });
          if (!item) return finish({ error: 'Healing item is unavailable.' });
          var healAmount = Number(item.healAmount);
          if (state.maxHp - state.hp < healAmount) return finish({ error: 'Not enough missing health for this item.' });
          var consumed;
          try {
            consumed = await healingItemService.consume(socket.data.user.id, itemKey, requestId);
          } catch (error) {
            return finish({ error: error.status && error.status < 500 ? error.message : 'Healing item inventory could not be updated.' });
          }
          if (consumed.arenaResult) return finish(Object.assign({ ok: true, requestId: requestId, inventory: consumed.inventory }, consumed.arenaResult));
          var healed = arenaManager.heal(roomId, member.id, healAmount, lifeId, requestId, itemKey, hpRevision);
          if (healed.error) return finish({ error: healed.error, inventory: consumed.inventory, consumed: true });
          try {
            var storedResult = await healingItemService.recordArenaResult(socket.data.user.id, requestId, healed);
            healed = storedResult || healed;
          } catch (error) {
            console.error('Arena healing receipt error:', error.message);
          }
          await gameSessionService.recordActivity(member.id, socket.id, 'arena_heal');
          publishRoom(roomId);
          return finish(Object.assign({ ok: true, requestId: requestId, itemKey: itemKey, quantity: consumed.quantity, inventory: consumed.inventory }, healed));
        });
      }).then(reply).catch(function(error) {
        reply({ error: error.status && error.status < 500 ? error.message : 'Arena healing could not be processed.' });
      });
    });
    socket.on('arena:reserve', function(payload, callback) {
      var reply = typeof callback === 'function' ? callback : function() {};
      enqueueRoomOperation(function() {
        return enqueueArenaOperation(socket.data.roomId, async function() {
          var requestId = payload && payload.requestId;
          var itemKey = payload && payload.itemKey;
          var lifeId = payload && payload.lifeId;
          var hpRevision = payload && payload.hpRevision;
          if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(requestId) ||
            !(itemKey === null || typeof itemKey === 'string') || typeof lifeId !== 'string' || !Number.isSafeInteger(hpRevision)) {
            return { error: 'Arena HP reserve request is invalid.' };
          }
          var receipts = socket.data.arenaReserveReceipts || new Map();
          socket.data.arenaReserveReceipts = receipts;
          var now = Date.now();
          receipts.forEach(function(receipt, id) { if (now - receipt.createdAt > 30000) receipts.delete(id); });
          if (receipts.has(requestId)) return receipts.get(requestId).response;
          function finish(response) {
            receipts.set(requestId, { response: response, createdAt: Date.now() });
            while (receipts.size > 64) receipts.delete(receipts.keys().next().value);
            return response;
          }
          var restriction = await getSocketRestriction(socket);
          if (restriction) return finish({ error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction });
          var roomId = roomRegistry.roomForSocket(socket.id);
          var world = roomId && worldManager.get(roomId);
          var member = roomRegistry.memberForSocket(socket.id);
          var state = roomId && member && arenaManager.get(roomId, member.id);
          if (!roomId || !world || !member || member.scene !== 'arena' || !state) return finish({ error: 'Join the multiplayer arena before activating an HP reserve.' });
          var quantity = 0;
          var healAmount = 0;
          if (itemKey !== null) {
            var item = (world.config.healingItems || []).find(function(entry) {
              return entry.itemKey === itemKey && entry.isActive && Number.isSafeInteger(Number(entry.healAmount));
            });
            if (!item) return finish({ error: 'Healing item is unavailable.' });
            var inventory = await healingItemService.getInventory(member.id);
            var ownedItem = inventory.find(function(entry) { return entry.itemKey === itemKey; });
            quantity = ownedItem ? ownedItem.quantity : 0;
            healAmount = Number(item.healAmount);
            if (quantity < 1) return finish({ error: 'No healing items remain.' });
          }
          var activated = arenaManager.setReserve(roomId, member.id, itemKey, quantity, healAmount, lifeId, hpRevision);
          if (activated.error) return finish({ error: activated.error });
          publishRoom(roomId);
          return finish({ ok: true, roomId: roomId, players: playersIn(roomId, 'arena', world), sceneCounts: roomRegistry.sceneCounts(roomId), serverTime: Date.now() });
        });
      }).then(reply).catch(function(error) {
        reply({ error: error.status && error.status < 500 ? error.message : 'Arena HP reserve could not be updated.' });
      });
    });
    socket.on('world:bootstrap', function(_payload, callback) {
      if (typeof _payload === 'function') callback = _payload;
      if (typeof callback !== 'function') return;
      var roomId = roomRegistry.roomForSocket(socket.id);
      var isSoloWorld = Boolean(_payload && _payload.solo === true);
      if (isSoloWorld) {
        if (roomId) return callback({ error: 'Leave the shared room before requesting a solo world.' });
        roomId = 'solo-run:' + String(socket.data.user.id);
      }
      var world = roomId && worldManager.get(roomId);
      if (isSoloWorld) {
        registerSoloWorldSocket(socket, roomId);
        Promise.resolve(world ? world.config : loadWorldConfiguration(pool)).then(function(configuration) {
          var soloWorld = worldManager.join(roomId, 'solo', configuration);
          if (!socket.data.soloRunPosition) socket.data.soloRunPosition = { id: String(socket.data.user.id), x: 100, y: 10, scene: 'run', updatedAt: Date.now() };
          if (!allowChunkRequest()) return callback({ error: 'World request rate limit exceeded.' });
          callback({ world: worldManager.bootstrap(roomId), chunks: [worldManager.filterChunk(roomId, generateChunk(soloWorld, 0))], soloWorld: true });
        }).catch(function(error) {
          console.error('Solo world bootstrap error:', error.message);
          unregisterSoloWorldSocket(socket);
          callback({ error: 'Failed to load the solo run world.' });
        });
        return;
      }
      if (!roomId || !world) return callback({ error: 'Join a room before requesting its world.' });
      if (!allowChunkRequest()) return callback({ error: 'World request rate limit exceeded.' });
      callback({ world: worldManager.bootstrap(roomId), chunks: [worldManager.filterChunk(roomId, generateChunk(world, 0))], soloWorld: false });
    });
    socket.on('world:solo:position', function(payload) {
      var roomId = socket.data.soloWorldId;
      var world = roomId && worldManager.get(roomId);
      var current = socket.data.soloRunPosition;
      if (!world || !payload || payload.worldId !== world.id || !current || !Number.isFinite(payload.x) || !Number.isFinite(payload.y) ||
        payload.x < 0 || payload.x > (MAX_CHUNK_INDEX + 1) * world.config.chunkWidth || payload.y < -1000 || payload.y > 1000) return;
      var now = Date.now();
      var elapsed = Math.max(0, now - current.updatedAt) / 1000;
      if (now - current.updatedAt < 40 || payload.x < current.x - 20 || payload.x - current.x > elapsed * 800 + 80) return;
      socket.data.soloRunPosition = { id: String(socket.data.user.id), x: payload.x, y: payload.y, scene: 'run', updatedAt: now };
    });
    socket.on('world:chunks:request', function(payload, callback) {
      if (typeof callback !== 'function') return;
      var roomId = roomRegistry.roomForSocket(socket.id);
      var soloPosition = !roomId && socket.data.soloWorldId && socket.data.soloRunPosition;
      if (soloPosition && (!payload || payload.worldId !== (worldManager.get(socket.data.soloWorldId) || {}).id)) soloPosition = null;
      if (!roomId && soloPosition) roomId = socket.data.soloWorldId;
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before requesting world chunks.' });
      if (!allowChunkRequest()) return callback({ error: 'World request rate limit exceeded.' });
      var indices = payload && payload.chunkIndices;
      if (payload && payload.worldId && payload.worldId !== world.id) return callback({ error: 'World session has changed.' });
      if (!Array.isArray(indices) || indices.length < 1 || indices.length > 5 || indices.some(index => !Number.isInteger(index) || index < MIN_CHUNK_INDEX || index > MAX_CHUNK_INDEX)) {
        return callback({ error: 'Chunk request is invalid.' });
      }
      var player = soloPosition || roomRegistry.memberForSocket(socket.id);
      var centerIndex = player ? Math.floor(Math.max(0, player.x) / world.config.chunkWidth) : -1;
      if (centerIndex < 0 || indices.some(index => Math.abs(index - centerIndex) > 5)) return callback({ error: 'Chunk request is outside the active world area.' });
      try {
        callback({ worldId: world.id, chunks: Array.from(new Set(indices)).map(index => worldManager.filterChunk(roomId, generateChunk(world, index))) });
      } catch (error) {
        callback({ error: 'Failed to generate world chunks.' });
      }
    });
    socket.on('world:orb:collect', async function(payload, callback) {
      if (typeof callback !== 'function') return;
      var restriction = await getSocketRestriction(socket);
      if (restriction) return callback({ error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction });
      var roomId = roomRegistry.roomForSocket(socket.id);
      var soloWorld = !roomId && socket.data.soloWorldId && socket.data.soloRunPosition;
      if (soloWorld && payload && payload.worldId !== (worldManager.get(socket.data.soloWorldId) || {}).id) soloWorld = null;
      if (!roomId && soloWorld) roomId = socket.data.soloWorldId;
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before collecting world orbs.' });
      if (!payload || payload.worldId !== world.id || typeof payload.orbId !== 'string' || payload.orbId.length > 200) {
        return callback({ error: 'Orb collection request is invalid.' });
      }
      if (!allowOrbCollection()) return callback({ error: 'Orb collection rate limit exceeded.' });

      var player = soloWorld || roomRegistry.memberForSocket(socket.id);
      if (!player) return callback({ error: 'Join a room before collecting world orbs.' });
      if (payload.position !== undefined && !soloWorld) {
        if (!isValidScenePosition(payload.position, player.scene, world)) return callback({ error: 'Orb collection position is invalid.' });
        roomRegistry.update(socket.id, {
          x: payload.position.x,
          y: payload.position.y,
          face: player.face,
          scene: player.scene
        });
        player = roomRegistry.memberForSocket(socket.id);
      }
      var reservation = worldManager.reserveOrb(roomId, world.id, payload.orbId, player);
      if (reservation.error) return callback({ error: reservation.error });
      if (reservation.pending) return callback({ error: 'Orb collection is already being processed.' });
      if (reservation.alreadyCollected) {
        return callback({ worldId: world.id, orbId: payload.orbId, alreadyCollected: true, collectorId: reservation.userId });
      }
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
          var collectedEvent = { worldId: world.id, orbId: payload.orbId, collectorId: socket.data.user.id };
          if (soloWorld) io.to(accountRoom(socket.data.user.id)).emit('world:orb:collected', collectedEvent);
          else io.to(roomId).emit('world:orb:collected', collectedEvent);
          await gameSessionService.recordActivity(socket.data.user.id, socket.id, 'orb_collected');
        }
        callback(Object.assign({}, result, { worldId: world.id, orbId: payload.orbId }));
      } catch (error) {
        worldManager.releaseOrb(roomId, world.id, payload.orbId, socket.data.user.id);
        callback({ error: error.status && error.status < 500 ? error.message : 'Orb could not be collected right now.' });
      }
    });
    socket.on('world:item:collect', async function(payload, callback) {
      if (typeof callback !== 'function') return;
      var restriction = await getSocketRestriction(socket);
      if (restriction) return callback({ error: 'Game access is temporarily restricted.', code: 'GAME_RESTRICTED', restriction: restriction });
      var roomId = roomRegistry.roomForSocket(socket.id);
      var soloWorld = !roomId && socket.data.soloWorldId && socket.data.soloRunPosition;
      if (soloWorld && payload && payload.worldId !== (worldManager.get(socket.data.soloWorldId) || {}).id) soloWorld = null;
      if (!roomId && soloWorld) roomId = socket.data.soloWorldId;
      var world = roomId && worldManager.get(roomId);
      if (!roomId || !world) return callback({ error: 'Join a room before collecting healing items.' });
      if (!payload || payload.worldId !== world.id || typeof payload.pickupId !== 'string' || payload.pickupId.length > 255) {
        return callback({ error: 'Healing item collection request is invalid.' });
      }
      if (!allowOrbCollection()) return callback({ error: 'Healing item collection rate limit exceeded.' });
      var player = soloWorld || roomRegistry.memberForSocket(socket.id);
      if (!player || player.scene !== 'run') return callback({ error: 'Healing items can only be collected during a run.' });
      var reservation = worldManager.reserveHealingItem(roomId, world.id, payload.pickupId, player);
      if (reservation.error) return callback({ error: reservation.error });
      if (reservation.pending) return callback({ error: 'Healing item collection is already being processed.' });
      if (reservation.alreadyCollected) {
        return callback({ worldId: world.id, pickupId: payload.pickupId, alreadyCollected: true, collectorId: reservation.userId, itemKey: reservation.itemKey });
      }
      try {
        var result = await healingItemService.claim(socket.data.user.id, world.id, payload.pickupId, reservation.pickup.itemKey);
        if (worldManager.completeHealingItem(roomId, world.id, payload.pickupId, socket.data.user.id, reservation.pickup.itemKey, result)) {
          var collectedEvent = {
            worldId: world.id,
            pickupId: payload.pickupId,
            collectorId: result.collectorId || socket.data.user.id,
            itemKey: reservation.pickup.itemKey
          };
          if (soloWorld) io.to(accountRoom(socket.data.user.id)).emit('world:item:collected', collectedEvent);
          else io.to(roomId).emit('world:item:collected', collectedEvent);
          if (!result.alreadyCollected) await gameSessionService.recordActivity(socket.data.user.id, socket.id, 'healing_item_collected');
        }
        callback(Object.assign({}, result, { worldId: world.id, pickupId: payload.pickupId }));
      } catch (error) {
        worldManager.releaseHealingItem(roomId, world.id, payload.pickupId, socket.data.user.id);
        callback({ error: error.status && error.status < 500 ? error.message : 'Healing item could not be collected right now.' });
      }
    });
    async function processPlayerUpdate(payload) {
      var restriction = await getSocketRestriction(socket);
      if (restriction) return;
      if (!socket.data.roomId || !payload || typeof payload !== 'object') return;
      var member = roomRegistry.memberForSocket(socket.id);
      var world = worldManager.get(socket.data.roomId);
      if (!member || !isValidWorldPosition(payload, world)) return;
      if (!Number.isInteger(payload.face) || ![-1, 1].includes(payload.face) || !SCENES.has(payload.scene)) return;
      if (member.scene === payload.scene && !isValidScenePosition(payload, payload.scene, world)) return;
      var now = Date.now();
      if (now - (socket.data.lastUpdate || 0) < 40) return;
      socket.data.lastUpdate = now;
      if (member.scene === 'arena' && payload.scene === 'arena') {
        var arenaState = arenaManager.get(socket.data.roomId, socket.data.user.id);
        if (!arenaState || !arenaState.alive || payload.arenaLifeId !== arenaState.lifeId) return;
        if (arenaState.arenaSessionId && typeof arenaSessionService.touchSession === 'function') {
          arenaSessionService.touchSession(arenaState.arenaSessionId)
            .catch(function(error) { console.error('Arena session activity error:', error.message); });
        }
      }
      var update = Object.assign({}, payload);
      if (member.scene !== payload.scene) {
        var transition = payload.transitionReason;
        var spawnKey;
        var arenaEntry = false;
        if (member.scene === 'lobby' && payload.scene === 'arena' && transition === 'enter_arena') {
          var lobby = world && world.config.levels.find(item => item.levelKey === 'lobby');
          var arenaStation = lobby && lobby.placements.find(placement => placement.categoryKey === 'station' && placement.properties.scene === 'arena');
          var interactionDistance = Number(lobby && lobby.settings.interactionDistance) || 60;
          var stationCenter = arenaStation ? arenaStation.x + arenaStation.width / 2 : null;
          if (!Number.isFinite(stationCenter) || Math.abs(member.x - stationCenter) >= interactionDistance) {
            publishRoom(socket.data.roomId);
            socket.emit('arena:entry:rejected', { reason: 'Move to the arena station before entering.' });
            return;
          }
          var arenaLevel = world.config.levels.find(item => item.levelKey === 'arena');
          var spawnPoints = arenaLevel && Object.keys(arenaLevel.spawns).filter(key => /^arena_\d{2}$/.test(key)).sort().map(function(key) {
            return { spawnKey: key, x: arenaLevel.spawns[key].x, y: arenaLevel.spawns[key].y };
          });
          var entered = arenaManager.enter(socket.data.roomId, socket.id, member.id, spawnPoints, arenaLevel && arenaLevel.settings.arena, false);
          if (entered.error) {
            publishRoom(socket.data.roomId);
            socket.emit('arena:entry:rejected', { reason: entered.error });
            return;
          }
          update.x = entered.x;
          update.y = entered.y;
          arenaEntry = true;
        }
        else if (member.scene === 'lobby' && payload.scene === 'run' && transition === 'enter_run') spawnKey = 'start';
        else if (member.scene === 'arena' && payload.scene === 'lobby' && transition === 'leave_arena') spawnKey = 'return_from_arena';
        else if (member.scene === 'run' && payload.scene === 'lobby' && transition === 'leave_run') spawnKey = 'return_from_run';
        else if (member.scene === 'run' && payload.scene === 'lobby' && transition === 'run_defeat') spawnKey = 'start';
        else return;
        if (!arenaEntry) {
          var level = world && world.config.levels.find(item => item.levelKey === payload.scene);
          var spawn = level && level.spawns[spawnKey];
          if (!spawn) return;
          update.x = spawn.x;
          update.y = spawn.y + 10;
        }
      }
      if (!isValidScenePosition(update, update.scene, world)) return;
      var previousScene = member.scene;
      var result = roomRegistry.update(socket.id, update);
      if (!result) return;
      if (previousScene === 'arena' && update.scene !== 'arena') arenaManager.leave(result.roomId, member.id, false);
      else if (update.scene === 'arena') arenaManager.updatePosition(result.roomId, member.id, update.x, update.y, update.arenaLifeId);
      if (result.sceneChanged) {
        gameSessionService.recordActivity(accountId, socket.id, 'scene_transition')
          .catch(function(error) { console.error('Game activity update error:', error.message); });
      }
      publishRoom(result.roomId);
      if (result.sceneChanged) publishDirectory();
    }
    socket.on('player:update', function(payload) {
      var roomId = roomRegistry.roomForSocket(socket.id);
      var currentScene = roomRegistry.sceneForSocket(socket.id);
      var operation = function() { return processPlayerUpdate(payload); };
      if (currentScene === 'arena' || payload && payload.scene === 'arena') {
        enqueueArenaOperation(roomId, operation).catch(function(error) {
          console.error('Arena position update error:', error.message);
        });
      } else {
        operation().catch(function(error) { console.error('Player position update error:', error.message); });
      }
    });
    socket.on('disconnect', function() {
      unregisterSoloWorldSocket(socket);
      unregister();
      if (chatPresence.remove(accountId)) io.emit('chat:presence', { userId: accountId, online: false });
      var cleanup = enqueueRoomOperation(() => leaveRoom(socket)).catch(function(error) {
        console.error('Room session cleanup error:', error.message);
      });
      cleanup.then(function() {
        return gameSessionService.detach(accountId, socket.id, 'disconnect');
      }).catch(function(error) { console.error('Game session disconnect error:', error.message); });
      pendingSocketCleanups.add(cleanup);
      cleanup.then(function() { pendingSocketCleanups.delete(cleanup); });
    });
  });

  var closeIo = io.close.bind(io);
  io.close = function(callback) {
    playerGameRestrictionService.setNotifier(null);
    worldManager.shutdown();
    arenaManager.shutdown();
    duckcoinTransferService.stop();
    return gameSessionService.shutdown().then(function() {
      return new Promise(function(resolve, reject) {
        closeIo(function(error) {
          if (error) return reject(error);
          Promise.all(Array.from(pendingSocketCleanups)).then(function() {
            if (typeof callback === 'function') callback();
            resolve();
          }, reject);
        });
      });
    });
  };
  return io;
}

module.exports = { attachGameSocket: attachGameSocket };