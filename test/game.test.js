var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var http = require('node:http');
var app = require('../app');
var pool = require('../db');
var missionService = require('../services/missionService');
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

function waitForEventMatching(socket, event, predicate) {
  return new Promise(function(resolve, reject) {
    var timeout = setTimeout(function() {
      socket.off(event, onEvent);
      reject(new Error('Timed out waiting for matching ' + event));
    }, 3000);
    function onEvent(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timeout);
      socket.off(event, onEvent);
      resolve(payload);
    }
    socket.on(event, onEvent);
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

function createTestArenaSessionService() {
  var sessions = new Map();
  var scores = new Map();
  var events = new Set();
  function getRecord(sessionId, userId) {
    var key = sessionId + ':' + String(userId);
    if (!scores.has(key)) scores.set(key, { userId: String(userId), frags: 0, deaths: 0 });
    return scores.get(key);
  }
  function getScore(sessionId, userId) {
    var score = getRecord(sessionId, userId);
    return { userId: score.userId, name: 'Player ' + score.userId, color: '#00ffff', frags: score.frags, deaths: score.deaths, kdRatio: score.deaths ? score.frags / score.deaths : null };
  }
  return {
    getOrStartSession: async function(roomId, userId) {
      if (!sessions.has(roomId)) sessions.set(roomId, crypto.randomUUID());
      var sessionId = sessions.get(roomId);
      var sessionScores = Array.from(scores.entries()).filter(entry => entry[0].startsWith(sessionId + ':')).map(entry => getScore(sessionId, entry[1].userId));
      if (!sessionScores.some(score => score.userId === String(userId))) sessionScores.push(getScore(sessionId, userId));
      return { sessionId: sessionId, score: getScore(sessionId, userId), scores: sessionScores, sessionStartedAt: Date.now() };
    },
    recordDefeat: async function(input) {
      var duplicate = events.has(input.eventId);
      if (!duplicate) {
        events.add(input.eventId);
        getRecord(input.sessionId, input.attackerId).frags += 1;
        getRecord(input.sessionId, input.victimId).deaths += 1;
      }
      return { duplicate: duplicate, scores: [getScore(input.sessionId, input.attackerId), getScore(input.sessionId, input.victimId)] };
    },
    touchSession: async function() { return true; },
    loadScores: async function(sessionId) {
      return Array.from(scores.entries()).filter(entry => entry[0].startsWith(sessionId + ':')).map(entry => getScore(sessionId, entry[1].userId));
    }
  };
}

test('Socket.IO requires an active login and isolates 8-player rooms', async function() {
  var connection = await pool.getConnection();
  var originalExecute = pool.execute;
  var originalApplyVerifiedEvent = missionService.applyVerifiedEvent;
  var server;
  var ioServer;
  var clients = [];
  var cookies = [];
  var healingStock = new Map();
  var healingClaims = new Map();
  var arenaManagerForTest = null;
  try {
    await connection.beginTransaction();
    pool.execute = connection.execute.bind(connection);
    await connection.execute('UPDATE weapons SET damage = 100 WHERE weapon_key = \'fist\'');
    var salt = crypto.randomBytes(16);
    var hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync('room-password', salt, 64).toString('hex');
    var usernames = Array.from({ length: 10 }, function(_, index) { return 'room-' + index + '-' + crypto.randomBytes(8).toString('hex'); });
    for (var username of usernames) {
      await connection.execute('INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)', [username, 'user', hash]);
    }
    var firstUserId = (await connection.execute('SELECT id FROM users WHERE username = ?', [usernames[0]]))[0][0].id;
    var secondUserId = (await connection.execute('SELECT id FROM users WHERE username = ?', [usernames[1]]))[0][0].id;
    healingStock.set(String(firstUserId) + ':apple', 1);
    await connection.execute('INSERT INTO player_profiles (user_id, player_color) VALUES (?, ?)', [firstUserId, '#123ABC']);
    await connection.execute('INSERT INTO player_profiles (user_id, player_color) VALUES (?, ?)', [secondUserId, '#654321']);
    await connection.execute('INSERT INTO player_owned_items (user_id, item_type, item_key) VALUES (?, \'hat\', \'cap\'), (?, \'hat\', \'party\'), (?, \'hat\', \'party\')', [firstUserId, firstUserId, secondUserId]);
    await connection.execute(
      'INSERT INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(\'weapon\', \'fist\', \'hat\', \'cap\'), JSON_OBJECT(), JSON_ARRAY()), (?, 0, JSON_ARRAY(), JSON_OBJECT(\'weapon\', \'fist\', \'hat\', \'party\'), JSON_OBJECT(), JSON_ARRAY())',
      [firstUserId, secondUserId]
    );
    server = http.createServer(app);
    ioServer = attachGameSocket(server, {
      gameSessionService: {
        start: async function() {},
        attach: async function() { return { sessionId: 'test-session' }; },
        detach: async function() { return { ok: true }; },
        recordActivity: async function() { return { ok: true }; },
        continuePlaying: async function() { return { ok: true }; },
        shutdown: async function() {}
      },
      arenaSessionService: createTestArenaSessionService(),
      onArenaManager: function(manager) { arenaManagerForTest = manager; },
      healingItemService: {
        claim: async function(userId, worldId, pickupId, itemKey) {
          var key = worldId + ':' + pickupId;
          if (healingClaims.has(key)) {
            var old = healingClaims.get(key);
            return { worldId: worldId, pickupId: pickupId, collectorId: String(old.userId), itemKey: old.itemKey, alreadyCollected: true };
          }
          healingClaims.set(key, { userId: String(userId), itemKey: itemKey });
          var inventoryKey = String(userId) + ':' + itemKey;
          var quantity = (healingStock.get(inventoryKey) || 0) + 1;
          healingStock.set(inventoryKey, quantity);
          return { worldId: worldId, pickupId: pickupId, collectorId: String(userId), itemKey: itemKey, quantity: 1, inventory: [{ itemKey: itemKey, quantity: quantity }] };
        },
        consume: async function(userId, itemKey) {
          var inventoryKey = String(userId) + ':' + itemKey;
          var quantity = healingStock.get(inventoryKey) || 0;
          if (!quantity) { var error = new Error('No healing items remain.'); error.status = 409; throw error; }
          quantity -= 1;
          if (quantity) healingStock.set(inventoryKey, quantity);
          else healingStock.delete(inventoryKey);
          return { itemKey: itemKey, quantity: quantity, healAmount: itemKey === 'apple' ? 5 : itemKey === 'chicken_leg' ? 15 : 50, balance: 0, inventory: quantity ? [{ itemKey: itemKey, quantity: quantity }] : [], message: 'Healing item used.' };
        },
        recordArenaResult: async function(_userId, _requestId, result) { return result; }
      }
    });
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
    var initialDirectoryEvent = waitForEvent(first.socket, 'rooms:snapshot');
    assert.deepEqual(await emit(first.socket, 'rooms:subscribe', {}), { ok: true });
    var initialDirectory = await initialDirectoryEvent;
    assert.equal(initialDirectory.rooms.length, 6);
    assert.deepEqual(initialDirectory.rooms.map(room => room.id), ['lobby-1', 'lobby-2', 'lobby-3', 'lobby-4', 'lobby-5', 'lobby-6']);
    var created = await emit(first.socket, 'room:create', { username: 'forged-name' });
    assert.match(created.roomId, /^[A-Za-z0-9_-]{8}$/);
    assert.equal(created.players[0].username, usernames[0]);
    assert.equal(created.players[0].x, 1044, 'room start x is loaded from the lobby.start marker');
    assert.equal(created.players[0].y, 82, 'room start y combines the spawn floor height and player half-height');
    assert.deepEqual(created.sceneCounts, { lobby: 1, arena: 0, run: 0 });
    assert.equal(created.players[0].playerColor, '#123ABC');
    assert.equal(created.players[0].displayName, usernames[0]);
    assert.equal(created.players[0].equippedHatId, 'cap');
    assert.equal(created.players[0].equippedWeaponId, 'fist');
    assert.match((await emit(first.socket, 'arena:attack', { actionId: crypto.randomUUID(), weaponKey: 'death', damage: 999 })).error, /Join the arena/);

    var rejectedEntry = waitForEvent(first.socket, 'arena:entry:rejected');
    var rejectedSnapshot = waitForEvent(first.socket, 'room:players');
    first.socket.emit('player:update', { x: 1500, y: 10, face: 1, scene: 'arena', transitionReason: 'enter_arena' });
    assert.match((await rejectedEntry).reason, /arena station/);
    assert.equal((await rejectedSnapshot).players[0].scene, 'lobby');
    assert.equal(created.world.generatorVersion, 'cubert-patterns-v2');
    assert.equal(created.world.snapshotId, created.world.config.snapshotId);
    assert.equal(created.world.config.patterns.filter(pattern => pattern.isActive).length, 6);
    assert.equal(initialDirectory.rooms.some(room => room.id === created.roomId), false);

    var bootstrap = await emit(first.socket, 'world:bootstrap', {});
    assert.equal(bootstrap.world.worldId, created.world.worldId);
    assert.equal(bootstrap.chunks[0].chunkIndex, 0);
    var firstChunks = await emit(first.socket, 'world:chunks:request', { worldId: created.world.worldId, chunkIndices: [0, 0, 1] });
    var repeatChunk = await emit(first.socket, 'world:chunks:request', { worldId: created.world.worldId, chunkIndices: [0] });
    assert.deepEqual(firstChunks.chunks[0], repeatChunk.chunks[0]);
    assert.equal(firstChunks.chunks.length, 2);
    assert.equal(firstChunks.chunks[0].snapshotId, created.world.snapshotId);
    var invalidChunks = await emit(first.socket, 'world:chunks:request', { chunkIndices: [0, 1, 2, 3, 4, 5] });
    assert.match(invalidChunks.error, /Chunk request is invalid/);

    var second = await loginAndConnect(usernames[1]);
    var joinedEvent = waitForEvent(first.socket, 'room:players');
    var joined = await emit(second.socket, 'room:join', { roomId: created.roomId });
    assert.equal(joined.players.length, 2);
    var joinedSnapshot = await joinedEvent;
    assert.equal(joinedSnapshot.players.length, 2);
    assert.equal(joined.players.find(player => player.id === secondUserId).playerColor, '#654321');
    assert.equal(joined.players.find(player => player.id === secondUserId).equippedHatId, 'party');
    assert.equal(joined.players.find(player => player.id === secondUserId).displayName, usernames[1]);

    await connection.execute('UPDATE player_progress SET player_equpement = JSON_OBJECT(\'weapon\', \'fist\', \'hat\', \'party\') WHERE user_id = ?', [firstUserId]);
    var appearanceUpdateEvent = waitForEvent(second.socket, 'room:players');
    assert.deepEqual(await emit(first.socket, 'player:appearance:refresh', { equippedHatId: 'crown', playerColor: '#FFFFFF' }), { ok: true });
    var appearanceSnapshot = await appearanceUpdateEvent;
    assert.equal(appearanceSnapshot.players.find(player => player.id === firstUserId).equippedHatId, 'party', 'the server refreshes from owned persisted equipment instead of trusting payload fields');
    assert.equal(appearanceSnapshot.players.find(player => player.id === firstUserId).playerColor, '#123ABC');

    var orbChunks = await emit(first.socket, 'world:chunks:request', { worldId: created.world.worldId, chunkIndices: [0, 1, 2, 3, 4] });
    var orbEntry = orbChunks.chunks.flatMap(chunk => chunk.objects.map(object => ({ chunk: chunk, object: object })))
      .find(entry => entry.object.type === 'orb');
    assert.ok(orbEntry, 'the test world should provide at least one orb in its first five chunks');
    var runUpdate = waitForEventMatching(first.socket, 'room:players', snapshot => snapshot.players.some(player => player.id === firstUserId && player.scene === 'run'));
    var lobbyOccupancyUpdate = waitForEventMatching(second.socket, 'room:players', snapshot => snapshot.sceneCounts && snapshot.sceneCounts.run === 1);
    first.socket.emit('player:update', { x: orbEntry.object.centerX, y: orbEntry.object.heightAboveGround, face: 1, scene: 'run', transitionReason: 'enter_run' });
    var runSnapshot = await runUpdate;
    assert.equal(runSnapshot.players.find(player => player.id === firstUserId).scene, 'run');
    assert.deepEqual((await lobbyOccupancyUpdate).sceneCounts, { lobby: 1, arena: 0, run: 1 });
    await new Promise(resolve => setTimeout(resolve, 45));
    var orbPositionUpdate = waitForEvent(first.socket, 'room:players');
    first.socket.emit('player:update', { x: orbEntry.object.centerX + 100, y: orbEntry.object.heightAboveGround, face: 1, scene: 'run' });
    assert.equal((await orbPositionUpdate).players.find(player => player.id === firstUserId).x, orbEntry.object.centerX + 100);
    var verifiedEvents = [];
    var missionResult = { data: [], balance: 1, duplicate: false, rewards: [], missionRewardCoins: 0, coinCredit: 1 };
    missionService.applyVerifiedEvent = async function(userId, event) {
      verifiedEvents.push({ userId: userId, event: event });
      return missionResult;
    };
    var firstOrbBroadcast = waitForEvent(first.socket, 'world:orb:collected');
    var secondOrbBroadcast = waitForEvent(second.socket, 'world:orb:collected');
    var invalidPosition = await emit(first.socket, 'world:orb:collect', {
      worldId: created.world.worldId, orbId: orbEntry.object.id, position: { x: -1, y: orbEntry.object.heightAboveGround }
    });
    assert.match(invalidPosition.error, /position is invalid/);
    var outOfWorldPosition = await emit(first.socket, 'world:orb:collect', {
      worldId: created.world.worldId, orbId: orbEntry.object.id, position: { x: 102401025, y: orbEntry.object.heightAboveGround }
    });
    assert.match(outOfWorldPosition.error, /position is invalid/);
    var distantPosition = await emit(first.socket, 'world:orb:collect', {
      worldId: created.world.worldId, orbId: orbEntry.object.id,
      position: { x: orbEntry.object.centerX + 100, y: orbEntry.object.heightAboveGround }
    });
    assert.match(distantPosition.error, /not available/);
    var collected = await emit(first.socket, 'world:orb:collect', {
      worldId: created.world.worldId, orbId: orbEntry.object.id,
      position: { x: orbEntry.object.centerX, y: orbEntry.object.heightAboveGround }
    });
    assert.equal(collected.balance, 1);
    var orbBroadcast = { worldId: created.world.worldId, orbId: orbEntry.object.id, collectorId: firstUserId };
    assert.deepEqual(await firstOrbBroadcast, orbBroadcast);
    assert.deepEqual(await secondOrbBroadcast, orbBroadcast);
    assert.equal(verifiedEvents.length, 1);
    assert.equal(verifiedEvents[0].userId, firstUserId);
    assert.deepEqual(verifiedEvents[0].event, {
      type: 'orb_collected',
      eventId: crypto.createHash('sha256').update(created.world.worldId + ':' + orbEntry.object.id).digest('hex'),
      delta: 1,
      source: 'server'
    });
    var collectedChunk = await emit(first.socket, 'world:chunks:request', { worldId: created.world.worldId, chunkIndices: [orbEntry.chunk.chunkIndex] });
    assert.equal(collectedChunk.chunks[0].objects.some(object => object.id === orbEntry.object.id), false);
    var duplicateCollection = await emit(first.socket, 'world:orb:collect', { worldId: created.world.worldId, orbId: orbEntry.object.id });
    assert.equal(duplicateCollection.duplicate, true);
    assert.equal(verifiedEvents.length, 1);
    var otherPlayerCollection = await emit(second.socket, 'world:orb:collect', { worldId: created.world.worldId, orbId: orbEntry.object.id });
    assert.deepEqual(otherPlayerCollection, {
      worldId: created.world.worldId,
      orbId: orbEntry.object.id,
      alreadyCollected: true,
      collectorId: String(firstUserId)
    });

    var storedRooms = (await connection.execute('SELECT pp.multiplayer_sessions FROM player_progress pp JOIN users u ON u.id = pp.user_id WHERE u.username = ?', [usernames[0]]))[0][0].multiplayer_sessions;
    assert.equal(storedRooms.length, 1);
    assert.equal(storedRooms[0].roomId, created.roomId);

    var updateEvent = waitForEvent(second.socket, 'room:players');
    second.socket.emit('player:update', { x: 222, y: 120, face: -1, scene: 'lobby', username: 'forged-name' });
    var updated = await updateEvent;
    assert.equal(updated.players.length, 1);
    assert.ok(updated.players.every(player => player.scene === 'lobby'));
    assert.equal(updated.players.some(player => player.username === 'forged-name'), false);
    assert.equal(updated.players.find(player => player.username === usernames[1]).x, 222);
    assert.equal(updated.players.find(player => player.username === usernames[1]).y, 120);
    assert.equal(updated.players.find(player => player.username === usernames[1]).playerColor, '#654321');

    var other = await loginAndConnect(usernames[9]);
    var personalWorld = await emit(other.socket, 'world:bootstrap', { solo: true });
    assert.equal(personalWorld.soloWorld, true);
    assert.equal(personalWorld.world.config.healingItems.length, 3);
    assert.equal(personalWorld.chunks[0].chunkIndex, 0);
    assert.match((await emit(other.socket, 'world:item:collect', { worldId: personalWorld.world.worldId, pickupId: 'spoofed-healing-id' })).error, /not available/);
    var otherRoom = await emit(other.socket, 'room:create', {});
    assert.notEqual(otherRoom.roomId, created.roomId);
    assert.equal(otherRoom.players.length, 1);

    for (var index = 2; index < 8; index += 1) {
      var member = await loginAndConnect(usernames[index]);
      var response = await emit(member.socket, 'room:join', { roomId: created.roomId });
      assert.equal(response.players.length, index);
    }
    var ninth = await loginAndConnect(usernames[8]);
    var deniedBootstrap = await emit(ninth.socket, 'world:bootstrap', {});
    assert.match(deniedBootstrap.error, /Join a room/);
    var full = await emit(ninth.socket, 'room:join', { roomId: created.roomId });
    assert.match(full.error, /Room is full/);
    var publicJoinEvent = waitForEvent(first.socket, 'rooms:update');
    var publicJoin = await emit(ninth.socket, 'room:join', { roomId: 'lobby-1' });
    assert.equal(publicJoin.roomId, 'lobby-1');
    var publicSnapshot = await publicJoinEvent;
    assert.equal(publicSnapshot.rooms[0].playerCount, 1);
    assert.equal(publicSnapshot.rooms[0].players[0].username, usernames[8]);
    assert.equal(Object.prototype.hasOwnProperty.call(publicSnapshot.rooms[0].players[0], 'x'), false);
    assert.equal(JSON.stringify(publicSnapshot).includes(created.roomId), false);
    var sceneUpdate = waitForEventMatching(first.socket, 'rooms:update', snapshot => snapshot.rooms[0].players[0].scene === 'run');
    ninth.socket.emit('player:update', { x: 360, y: 120, face: 1, scene: 'run', transitionReason: 'enter_run' });
    var runSnapshot = await sceneUpdate;
    assert.equal(runSnapshot.rooms[0].players[0].scene, 'run');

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
    assert.equal(rejoined.players[0].equippedHatId, 'party');

    var rejoinedOther = await emit(other.socket, 'room:join', { roomId: rejoined.roomId });
    assert.equal(rejoinedOther.players.length, 2);
    var firstAtStation = waitForEvent(reconnectedSocket, 'room:players');
    reconnectedSocket.emit('player:update', { x: 1705, y: 10, face: 1, scene: 'lobby' });
    await firstAtStation;
    var otherAtStation = waitForEvent(reconnectedSocket, 'room:players');
    other.socket.emit('player:update', { x: 1705, y: 10, face: -1, scene: 'lobby' });
    await otherAtStation;
    await new Promise(resolve => setTimeout(resolve, 50));

    var firstArenaEntry = await emit(reconnectedSocket, 'arena:enter', { requestId: 1 });
    assert.equal(firstArenaEntry.error, undefined);
    assert.equal(firstArenaEntry.players.find(player => player.id === firstUserId).scene, 'arena');
    var firstArenaCancelEvent = waitForEvent(reconnectedSocket, 'room:players');
    assert.deepEqual(await emit(reconnectedSocket, 'arena:cancel-entry', { requestId: 1 }), { ok: true, roomId: rejoined.roomId });
    var cancelledArena = await firstArenaCancelEvent;
    assert.equal(cancelledArena.players.find(player => player.id === firstUserId).scene, 'lobby');
    var awayFromStation = await emit(reconnectedSocket, 'arena:enter', { requestId: 2 });
    assert.match(awayFromStation.error, /arena station/);
    var returnToStation = waitForEvent(reconnectedSocket, 'room:players');
    reconnectedSocket.emit('player:update', { x: 1705, y: 10, face: 1, scene: 'lobby' });
    await returnToStation;
    await new Promise(resolve => setTimeout(resolve, 50));
    var firstArenaSnapshot = await emit(reconnectedSocket, 'arena:enter', { requestId: 3 });
    var firstArenaPlayer = firstArenaSnapshot.players.find(player => player.id === firstUserId);
    assert.deepEqual(await emit(reconnectedSocket, 'arena:cancel-entry', { requestId: 1 }), { ok: true });
    var stillInArena = await emit(reconnectedSocket, 'arena:enter', { requestId: 4 });
    assert.equal(stillInArena.players.find(player => player.id === firstUserId).scene, 'arena');
    assert.equal(firstArenaPlayer.scene, 'arena');
    assert.equal(firstArenaPlayer.hp, 100);
    assert.equal(firstArenaPlayer.playerColor, '#A0B1C2');
    assert.equal(firstArenaPlayer.equippedHatId, 'party');
    assert.equal(firstArenaPlayer.equippedAccessoryId, 'duck_beak');
    assert.equal(firstArenaPlayer.x === 0, false, 'the server ignores the client transition position');
    assert.equal(firstArenaPlayer.weaponEnergy.weapons.fist.charges, 10);
    assert.equal(firstArenaPlayer.weaponEnergy.weapons.fist.maxCharges, 10);
    assert.equal(firstArenaPlayer.weaponEnergy.weapons.fist.attackCooldownMs, 300);

    var secondArenaSnapshot = await emit(other.socket, 'arena:enter', { requestId: 1 });
    var secondArenaPlayer = secondArenaSnapshot.players.find(player => String(player.id) === String(otherRoom.players[0].id));
    assert.equal(secondArenaPlayer.scene, 'arena');
    assert.equal(secondArenaPlayer.hp, 100);
    assert.equal(secondArenaPlayer.equippedHatId, 'none');
    assert.equal(secondArenaPlayer.weaponEnergy.weapons.fist.charges, 10);
    assert.notDeepEqual([firstArenaPlayer.x, firstArenaPlayer.y], [secondArenaPlayer.x, secondArenaPlayer.y]);
    assert.ok(firstArenaPlayer.arenaLifeId);
    assert.ok(secondArenaPlayer.arenaLifeId);

    await new Promise(resolve => setTimeout(resolve, 50));
    other.socket.emit('player:update', { x: 1800, y: 10, face: -1, scene: 'arena', arenaLifeId: secondArenaPlayer.arenaLifeId });
    await new Promise(resolve => setTimeout(resolve, 50));
    var firstPositionEvent = waitForEvent(other.socket, 'room:players');
    reconnectedSocket.emit('player:update', { x: 500, y: 10, face: 1, scene: 'arena', arenaLifeId: firstArenaPlayer.arenaLifeId });
    var firstPositionSnapshot = await firstPositionEvent;
    assert.notEqual(firstPositionSnapshot.players.find(player => String(player.id) === String(otherRoom.players[0].id)).x, 1800, 'arena positions cannot leave the catalog world width');
    await new Promise(resolve => setTimeout(resolve, 50));
    var secondPositionEvent = waitForEvent(reconnectedSocket, 'room:players');
    other.socket.emit('player:update', { x: 450, y: 10, face: -1, scene: 'arena', arenaLifeId: firstArenaPlayer.arenaLifeId });
    await new Promise(resolve => setTimeout(resolve, 50));
    other.socket.emit('player:update', { x: 525, y: 10, face: -1, scene: 'arena', arenaLifeId: secondArenaPlayer.arenaLifeId });
    var secondPositionSnapshot = await secondPositionEvent;
    assert.equal(secondPositionSnapshot.players.find(player => String(player.id) === String(otherRoom.players[0].id)).x, 525);
    var protectionUntil = Math.max(firstArenaPlayer.spawnProtectionUntil, secondArenaPlayer.spawnProtectionUntil);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, protectionUntil - Date.now()) + 10));

    var fullHealthHeal = await emit(reconnectedSocket, 'arena:heal', {
      requestId: crypto.randomUUID(), itemKey: 'apple', lifeId: firstArenaPlayer.arenaLifeId, hpRevision: 0
    });
    assert.match(fullHealthHeal.error, /missing health/);
    assert.equal(healingStock.get(String(firstUserId) + ':apple'), 1);
    var damagedPlayerEvent = waitForEvent(reconnectedSocket, 'room:players');
    var priorDamage = arenaManagerForTest.damage(rejoined.roomId, secondArenaPlayer.id, firstArenaPlayer.id, 20, secondArenaPlayer.arenaLifeId, firstArenaPlayer.arenaLifeId);
    assert.equal(priorDamage.hp, 80);
    var damagedSnapshot = await damagedPlayerEvent;
    var woundedPlayer = damagedSnapshot.players.find(player => String(player.id) === String(firstUserId));
    assert.equal(woundedPlayer.arenaHpRevision, 1);
    var healedSnapshotEvent = waitForEvent(reconnectedSocket, 'arena:snapshot');
    var healRequestId = crypto.randomUUID();
    var healedPlayer = await emit(reconnectedSocket, 'arena:heal', {
      requestId: healRequestId, itemKey: 'apple', lifeId: firstArenaPlayer.arenaLifeId, hpRevision: woundedPlayer.arenaHpRevision
    });
    assert.equal(healedPlayer.ok, true);
    assert.equal(healedPlayer.hp, 85);
    assert.equal(healedPlayer.healedAmount, 5);
    assert.equal(healedPlayer.hpRevision, 2);
    assert.equal(healingStock.has(String(firstUserId) + ':apple'), false);
    assert.equal((await healedSnapshotEvent).players.find(player => String(player.userId) === String(firstUserId)).hp, 85);
    assert.deepEqual(await emit(reconnectedSocket, 'arena:heal', {
      requestId: healRequestId, itemKey: 'apple', lifeId: firstArenaPlayer.arenaLifeId, hpRevision: woundedPlayer.arenaHpRevision
    }), healedPlayer);
    healingStock.set(String(firstUserId) + ':apple', 1);
    var staleHealthRevision = await emit(reconnectedSocket, 'arena:heal', {
      requestId: crypto.randomUUID(), itemKey: 'apple', lifeId: firstArenaPlayer.arenaLifeId, hpRevision: woundedPlayer.arenaHpRevision
    });
    assert.match(staleHealthRevision.error, /health state changed/);
    assert.equal(healingStock.get(String(firstUserId) + ':apple'), 1);
    healingStock.set(String(firstUserId) + ':medkit', 1);
    var oversizedHeal = await emit(reconnectedSocket, 'arena:heal', {
      requestId: crypto.randomUUID(), itemKey: 'medkit', lifeId: firstArenaPlayer.arenaLifeId, hpRevision: healedPlayer.hpRevision
    });
    assert.match(oversizedHeal.error, /missing health/);
    assert.equal(healingStock.get(String(firstUserId) + ':medkit'), 1);

    var hitMissionEvent = waitForEventMatching(reconnectedSocket, 'arena:mission', event => event.eventType === 'arena_hit_confirmed');
    var defeatMissionEvent = waitForEventMatching(reconnectedSocket, 'arena:mission', event => event.eventType === 'arena_player_defeated');
    var defeatedSnapshotEvent = waitForEvent(other.socket, 'room:players');
    var actionId = crypto.randomUUID();
    var attackResult = await emit(reconnectedSocket, 'arena:attack', { actionId: actionId, weaponKey: 'death', damage: 1, targetId: firstUserId });
    assert.equal(attackResult.hit, true);
    assert.equal(attackResult.weaponKey, 'fist');
    assert.equal(attackResult.damage, 100, 'the server uses database damage, not the client-supplied value');
    assert.equal(attackResult.hp, 0);
    assert.equal(attackResult.defeated, true);
    assert.equal(attackResult.weaponEnergy.weapons.fist.charges, 9);
    var persistedEnergy = (await connection.execute('SELECT e.current_charges FROM weapon_energy_state e JOIN weapons w ON w.id = e.weapon_id WHERE e.user_id = ? AND w.weapon_key = \'fist\'', [firstUserId]))[0];
    assert.equal(persistedEnergy[0].current_charges, 9);
    assert.equal((await hitMissionEvent).eventId, attackResult.eventId);
    assert.equal((await defeatMissionEvent).eventType, 'arena_player_defeated');
    assert.equal((await defeatedSnapshotEvent).players.find(player => String(player.id) === String(otherRoom.players[0].id)).hp, 0);
    assert.deepEqual(await emit(reconnectedSocket, 'arena:attack', { actionId: actionId, damage: 9999 }), attackResult, 'replayed action IDs do not duplicate damage, charge, or mission progress');
    assert.equal(verifiedEvents.length, 3);
    assert.equal(verifiedEvents[1].event.type, 'arena_hit_confirmed');
    assert.equal(verifiedEvents[2].event.type, 'arena_player_defeated');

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
    missionService.applyVerifiedEvent = originalApplyVerifiedEvent;
    await connection.rollback();
    connection.release();
    await pool.end();
  }
});