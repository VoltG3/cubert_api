var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var app = require('../app');
var pool = require('../db');
var missionService = require('../services/missionService');

test('missions persist repeatable rewards, deduplicate run events, and share the protected wallet with purchases', async function() {
  var server;
  var cookie;
  var userId;
  var username = 'missions-' + crypto.randomBytes(10).toString('hex');
  var password = 'missions-password';
  var salt = crypto.randomBytes(16);
  var passwordHash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(password, salt, 64).toString('hex');
  var base;
  try {
    var userInsert = (await pool.execute(
      'INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)',
      [username, 'user', passwordHash]
    ))[0];
    userId = userInsert.insertId;
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    base = 'http://127.0.0.1:' + server.address().port;

    assert.equal((await fetch(base + '/api/missions')).status, 401);
    var login = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: username, password: password })
    });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie').match(/cubert_session=([^;,]*)/)[0];
    var headers = { cookie: cookie, 'content-type': 'application/json' };
    var get = path => fetch(base + path, { headers: headers });
    var post = (path, body) => fetch(base + path, { method: 'POST', headers: headers, body: JSON.stringify(body) });

    var missionsResponse = await get('/api/missions');
    assert.equal(missionsResponse.status, 200);
    var missionState = await missionsResponse.json();
    assert.deepEqual(missionState.data.map(item => [item.missionKey, item.targetValue, item.rewardCoins]), [
      ['dist', 300, 100], ['orbs', 15, 80], ['hits', 20, 150], ['pk', 1, 250]
    ]);
    assert.equal(missionState.data.find(item => item.missionKey === 'hits').available, false);

    assert.equal((await post('/api/missions/events', { type: 'arena_hit_confirmed', eventId: crypto.randomUUID(), delta: 20, coins: 100000 })).status, 400);
    var runResponse = await post('/api/missions/run-sessions', {});
    assert.equal(runResponse.status, 201);
    var run = await runResponse.json();
    var retriedRunResponse = await post('/api/missions/run-sessions', { sessionId: run.sessionId });
    assert.equal((await retriedRunResponse.json()).nextSequence, 1);
    var rateLimitedRun = await post('/api/missions/run-sessions', { sessionId: crypto.randomUUID() });
    assert.equal(rateLimitedRun.status, 429);
    await pool.execute('UPDATE mission_run_sessions SET started_at = DATE_SUB(NOW(), INTERVAL 6 SECOND) WHERE session_id = ?', [run.sessionId]);

    var tooFar = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 1, distanceMeters: 50000
    });
    assert.equal(tooFar.status, 400);
    var initialOrbTooSoon = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 1,
      distanceMeters: 12, pickupId: 'orb-early'
    });
    assert.equal(initialOrbTooSoon.status, 400);

    var firstEventId = crypto.randomUUID();
    var firstDistance = await post('/api/missions/events', {
      eventId: firstEventId, type: 'run_distance_m', sessionId: run.sessionId, sequence: 1, distanceMeters: 290
    });
    assert.equal(firstDistance.status, 200);
    assert.equal((await firstDistance.json()).data.find(item => item.missionKey === 'dist').progressValue, 290);
    await pool.execute('UPDATE mission_run_sessions SET started_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE session_id = ?', [run.sessionId]);

    var crossingEvent = {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 2, distanceMeters: 910
    };
    var crossing = await post('/api/missions/events', crossingEvent);
    assert.equal(crossing.status, 200);
    var crossingResult = await crossing.json();
    assert.equal(crossingResult.balance, 330);
    assert.equal(crossingResult.missionRewardCoins, 300);
    assert.equal(crossingResult.rewards.length, 3);
    assert.equal(crossingResult.data.find(item => item.missionKey === 'dist').progressValue, 10);
    assert.equal(crossingResult.data.find(item => item.missionKey === 'dist').completionCount, 3);

    var duplicate = await post('/api/missions/events', crossingEvent);
    assert.equal(duplicate.status, 200);
    var duplicateResult = await duplicate.json();
    assert.equal(duplicateResult.duplicate, true);
    assert.equal(duplicateResult.nextSequence, 3);
    var orbEvent = {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 3,
      distanceMeters: 923, pickupId: 'orb-1'
    };
    var orbResult = await post('/api/missions/events', orbEvent);
    assert.equal(orbResult.status, 200);
    assert.equal((await orbResult.json()).balance, 331);
    var orbTooClose = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 4,
      distanceMeters: 935, pickupId: 'orb-2'
    });
    assert.equal(orbTooClose.status, 400);
    var repeatedPickup = await post('/api/missions/events', Object.assign({}, orbEvent, { eventId: crypto.randomUUID(), sequence: 4 }));
    var repeatedPickupResult = await repeatedPickup.json();
    assert.equal(repeatedPickupResult.duplicate, true);
    assert.equal(repeatedPickupResult.nextSequence, 4);
    assert.equal((await post('/api/missions/run-sessions/' + run.sessionId + '/end', {})).status, 200);
    var endedRunEvent = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 4, distanceMeters: 930
    });
    assert.equal(endedRunEvent.status, 404);

    var orbEventIds = [];
    for (var orbIndex = 0; orbIndex < 14; orbIndex += 1) {
      var eventId = crypto.randomUUID();
      orbEventIds.push(eventId);
      await missionService.applyVerifiedEvent(userId, { type: 'orb_collected', eventId: eventId, delta: 1, source: 'server' });
    }
    var repeatedOrb = await missionService.applyVerifiedEvent(userId, { type: 'orb_collected', eventId: orbEventIds[13], delta: 1, source: 'server' });
    assert.equal(repeatedOrb.duplicate, true);
    assert.equal(repeatedOrb.data.find(item => item.missionKey === 'orbs').progressValue, 0);
    assert.equal(repeatedOrb.data.find(item => item.missionKey === 'orbs').completionCount, 1);

    await assert.rejects(missionService.applyVerifiedEvent(userId, {
      type: 'arena_hit_confirmed', eventId: crypto.randomUUID(), delta: 1, source: 'server',
      attackerId: userId, victimId: userId, victimIsPlayer: true
    }), { status: 400 });

    var concurrent = await Promise.all([
      missionService.applyVerifiedEvent(userId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 138, source: 'server' }),
      missionService.applyVerifiedEvent(userId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 139, source: 'server' })
    ]);
    assert.equal(concurrent.reduce((sum, item) => sum + item.missionRewardCoins, 0), 100);
    var afterConcurrent = await missionService.getMissions(userId);
    assert.equal(afterConcurrent.data.find(item => item.missionKey === 'dist').progressValue, 0);
    assert.equal(afterConcurrent.data.find(item => item.missionKey === 'dist').completionCount, 4);

    for (var hit = 0; hit < 20; hit += 1) {
      await missionService.applyVerifiedEvent(userId, {
        type: 'arena_hit_confirmed', eventId: crypto.randomUUID(), delta: 1, source: 'server',
        attackerId: userId, victimId: 'opponent-' + hit, victimIsPlayer: true
      });
    }
    var defeat = await missionService.applyVerifiedEvent(userId, {
      type: 'arena_player_defeated', eventId: crypto.randomUUID(), delta: 1, source: 'server',
      attackerId: userId, victimId: 'opponent', victimIsPlayer: true
    });
    assert.equal(defeat.missionRewardCoins, 250);

    await pool.execute(
      'UPDATE player_progress SET coins = 1000000, player_inventory = JSON_ARRAY(\'death\', \'cap\'), player_equpement = JSON_OBJECT(\'weapon\', \'death\', \'hat\', \'cap\') WHERE user_id = ?',
      [userId]
    );
    var purchase = await post('/api/game/purchase', { itemType: 'weapon', itemKey: 'sword' });
    assert.equal(purchase.status, 200);
    assert.equal((await purchase.json()).balance, 125);
    var repeatedPurchase = await post('/api/game/purchase', { itemType: 'weapon', itemKey: 'sword' });
    assert.equal((await repeatedPurchase.json()).balance, 125);
    assert.equal((await post('/api/game/purchase', { itemType: 'weapon', itemKey: 'death' })).status, 409);

    var forgedCoins = await fetch(base + '/api/game/progress', {
      method: 'PUT', headers: headers, body: JSON.stringify({ coins: 999999 })
    });
    assert.equal(forgedCoins.status, 400);
    var equipped = await fetch(base + '/api/game/progress', {
      method: 'PUT', headers: headers, body: JSON.stringify({ player_equpement: { weapon: 'sword', hat: 'none' } })
    });
    assert.equal(equipped.status, 200);
    var progress = await (await get('/api/game/progress')).json();
    assert.equal(Number(progress.coins), 125);
    assert.deepEqual(progress.player_inventory, ['sword']);
    assert.deepEqual(progress.player_equpement, { weapon: 'sword', hat: 'none' });

    var legacyProgress = (await pool.execute('SELECT coins, player_inventory FROM player_progress WHERE user_id = ?', [userId]))[0][0];
    assert.equal(Number(legacyProgress.coins), 1000000);
    assert.deepEqual(legacyProgress.player_inventory, ['death', 'cap']);
    var ownedItems = (await pool.execute('SELECT item_type AS itemType, item_key AS itemKey FROM player_owned_items WHERE user_id = ?', [userId]))[0];
    assert.deepEqual(ownedItems, [{ itemType: 'weapon', itemKey: 'sword' }]);
    var history = (await pool.execute('SELECT COUNT(*) AS count FROM mission_reward_history WHERE user_id = ?', [userId]))[0][0];
    assert.equal(Number(history.count), 7);
  } finally {
    if (server && cookie) await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/logout', { method: 'POST', headers: { cookie: cookie } }).catch(function() {});
    if (server) await new Promise(resolve => server.close(resolve));
    if (userId) await pool.execute('DELETE FROM users WHERE id = ?', [userId]).catch(function() {});
    await pool.end();
  }
});