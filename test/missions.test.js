var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('node:crypto');
var fs = require('node:fs');
var path = require('node:path');
var app = require('../app');
var pool = require('../db');
var missionService = require('../services/missionService');
var splitSqlStatements = require('../scripts/sql').splitSqlStatements;

test('mission categories advance once, reconcile run events, and share the protected wallet with purchases', async function() {
  var server;
  var cookie;
  var userId;
  var extraUserIds = [];
  var rollbackConstraint;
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
    assert.equal(missionState.categories.length, 4);
    assert.deepEqual(missionState.categories.map(category => [category.title, category.tiers.length, category.completedCount, category.currentTier]), [
      ['Distance Runner', 10, 0, 1], ['Orb Collector', 10, 0, 1], ['Arena Fighter', 10, 0, 1], ['Player Hunter', 10, 0, 1]
    ]);
    assert.equal(missionState.data.length, 40);
    assert.ok(missionState.data.every(item => item.repeatable === false));
    assert.deepEqual(missionState.categories[0].tiers.map(item => [item.targetValue, item.rewardCoins]), [
      [300, 10], [600, 11], [900, 12], [1200, 13], [1500, 14], [1800, 15], [2100, 16], [2400, 17], [2700, 18], [3000, 19]
    ]);
    assert.deepEqual(missionState.distanceReward, { intervalMeters: 300, rewardCoins: 10 });
    assert.ok(Number.isSafeInteger(missionState.stateRevision));
    assert.equal(missionState.categories.find(item => item.categoryKey === 'hits').available, false);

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
    assert.equal((await firstDistance.json()).categories.find(item => item.categoryKey === 'distance').cumulativeProgress, 290);
    await pool.execute('UPDATE mission_run_sessions SET started_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE session_id = ?', [run.sessionId]);

    var crossingEvent = {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 2, distanceMeters: 910
    };
    var crossing = await post('/api/missions/events', crossingEvent);
    assert.equal(crossing.status, 200);
    var crossingResult = await crossing.json();
    assert.equal(crossingResult.balance, 63);
    assert.equal(crossingResult.missionRewardCoins, 33);
    assert.equal(crossingResult.distanceRewardCoins, 30);
    assert.equal(crossingResult.distanceMilestones, 3);
    assert.equal(crossingResult.distanceRewardTargetMeters, 900);
    assert.equal(crossingResult.rewards.length, 3);
    assert.deepEqual(crossingResult.rewards.map(item => item.missionKey), ['dist', 'dist_02', 'dist_03']);
    assert.deepEqual(crossingResult.rewards.map(item => item.categoryKey), ['distance', 'distance', 'distance']);
    assert.deepEqual(crossingResult.rewards.map(item => item.targetValue), [300, 600, 900]);
    assert.deepEqual(crossingResult.rewards.map(item => item.tier), [1, 2, 3]);
    assert.deepEqual(crossingResult.rewards.map(item => item.rewardCoins), [10, 11, 12]);
    assert.equal(crossingResult.rewards[0].title, 'Distance Runner');
    assert.equal(crossingResult.rewards[0].eventType, 'run_distance_m');
    assert.equal(typeof crossingResult.rewards[0].completionId, 'string');
    assert.match(crossingResult.rewards[0].completionId, /^\d+$/);
    assert.notEqual(crossingResult.rewards[0].completionId, crossingResult.rewards[1].completionId);
    assert.equal(crossingResult.categories.find(item => item.categoryKey === 'distance').cumulativeProgress, 910);
    assert.equal(crossingResult.categories.find(item => item.categoryKey === 'distance').currentTier, 4);
    assert.equal(crossingResult.categories.find(item => item.categoryKey === 'distance').completedCount, 3);

    var duplicate = await post('/api/missions/events', crossingEvent);
    assert.equal(duplicate.status, 200);
    var duplicateResult = await duplicate.json();
    assert.equal(duplicateResult.duplicate, true);
    assert.equal(duplicateResult.nextSequence, 3);
    assert.equal(duplicateResult.balance, crossingResult.balance);
    assert.equal(duplicateResult.stateRevision, crossingResult.stateRevision);
    var orbEvent = {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 3,
      distanceMeters: 923, pickupId: 'orb-1'
    };
    var orbResult = await post('/api/missions/events', orbEvent);
    assert.equal(orbResult.status, 200);
    var orbResultBody = await orbResult.json();
    assert.equal(orbResultBody.balance, 64);
    assert.equal(orbResultBody.categories.find(item => item.categoryKey === 'orbs').cumulativeProgress, 1);
    var orbTooClose = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 4,
      distanceMeters: 935, pickupId: 'orb-2'
    });
    assert.equal(orbTooClose.status, 400);
    var repeatedPickup = await post('/api/missions/events', Object.assign({}, orbEvent, { eventId: crypto.randomUUID(), sequence: 4 }));
    var repeatedPickupResult = await repeatedPickup.json();
    assert.equal(repeatedPickupResult.duplicate, true);
    assert.equal(repeatedPickupResult.nextSequence, 4);
    var localPickupId = 'local:4294967295-4294967295:pattern:123456:placement:1234567890123456789:cycle:0';
    assert.ok(localPickupId.length > 64);
    var localOrbEvent = {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 4,
      distanceMeters: 924, pickupId: localPickupId
    };
    var localOrb = await post('/api/missions/events', localOrbEvent);
    assert.equal(localOrb.status, 200);
    assert.equal((await localOrb.json()).categories.find(item => item.categoryKey === 'orbs').cumulativeProgress, 2);
    var localPickupKey = crypto.createHash('sha256').update(localPickupId).digest('hex');
    var localPickupReceipt = (await pool.execute(
      'SELECT pickup_id AS pickupId FROM mission_event_receipts WHERE user_id = ? AND session_id = ? AND pickup_id = ?',
      [userId, run.sessionId, localPickupKey]
    ))[0][0];
    assert.equal(localPickupReceipt.pickupId, localPickupKey);
    var repeatedLocalOrb = await post('/api/missions/events', Object.assign({}, localOrbEvent, {
      eventId: crypto.randomUUID(), sequence: 5
    }));
    assert.equal(repeatedLocalOrb.status, 200);
    assert.equal((await repeatedLocalOrb.json()).duplicate, true);
    var closeLocalOrb = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 5,
      distanceMeters: 925, pickupId: 'local:4294967295-4294967295:pattern:123456:placement:1234567890123456790:cycle:0'
    });
    assert.equal(closeLocalOrb.status, 200);
    assert.equal((await closeLocalOrb.json()).categories.find(item => item.categoryKey === 'orbs').cumulativeProgress, 3);
    var legacyOrbTooClose = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 6,
      distanceMeters: 937, pickupId: 'orb-3'
    });
    assert.equal(legacyOrbTooClose.status, 400);
    assert.equal((await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'orb_collected', sessionId: run.sessionId, sequence: 6,
      distanceMeters: 949, pickupId: 'local:not-a-generated-orb-id'
    })).status, 400);
    var finalRunDistance = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 6,
      distanceMeters: 936
    });
    assert.equal(finalRunDistance.status, 200);
    assert.equal((await post('/api/missions/run-sessions/' + run.sessionId + '/end', {})).status, 200);
    var endedRunEvent = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: run.sessionId, sequence: 5, distanceMeters: 950
    });
    assert.equal(endedRunEvent.status, 410);

    var orbEventIds = [];
    var finalOrbResult;
    for (var orbIndex = 0; orbIndex < 12; orbIndex += 1) {
      var eventId = crypto.randomUUID();
      orbEventIds.push(eventId);
      finalOrbResult = await missionService.applyVerifiedEvent(userId, { type: 'orb_collected', eventId: eventId, delta: 1, source: 'server' });
    }
    assert.equal(finalOrbResult.missionRewardCoins, 10);
    assert.equal(finalOrbResult.categories.find(item => item.categoryKey === 'orbs').currentTier, 2);
    var repeatedOrb = await missionService.applyVerifiedEvent(userId, { type: 'orb_collected', eventId: orbEventIds[11], delta: 1, source: 'server' });
    assert.equal(repeatedOrb.duplicate, true);
    assert.equal(repeatedOrb.categories.find(item => item.categoryKey === 'orbs').cumulativeProgress, 15);
    assert.equal(repeatedOrb.categories.find(item => item.categoryKey === 'orbs').completedCount, 1);

    await assert.rejects(missionService.applyVerifiedEvent(userId, {
      type: 'arena_hit_confirmed', eventId: crypto.randomUUID(), delta: 1, source: 'server',
      attackerId: userId, victimId: userId, victimIsPlayer: true
    }), { status: 400 });

    var concurrent = await Promise.all([
      missionService.applyVerifiedEvent(userId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 125, source: 'server' }),
      missionService.applyVerifiedEvent(userId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 139, source: 'server' })
    ]);
    assert.equal(concurrent.reduce((sum, item) => sum + item.missionRewardCoins, 0), 13);
    var afterConcurrent = await missionService.getMissions(userId);
    assert.equal(afterConcurrent.categories.find(item => item.categoryKey === 'distance').cumulativeProgress, 1200);
    assert.equal(afterConcurrent.categories.find(item => item.categoryKey === 'distance').completedCount, 4);

    var hitResult;
    for (var hit = 0; hit < 20; hit += 1) {
      hitResult = await missionService.applyVerifiedEvent(userId, {
        type: 'arena_hit_confirmed', eventId: crypto.randomUUID(), delta: 1, source: 'server',
        attackerId: userId, victimId: 'opponent-' + hit, victimIsPlayer: true
      });
    }
    assert.equal(hitResult.data.find(item => item.missionKey === 'hits').completed, true);
    assert.equal(hitResult.data.find(item => item.missionKey === 'hits').available, false);
    assert.equal(hitResult.missionRewardCoins, 10);
    var defeat = await missionService.applyVerifiedEvent(userId, {
      type: 'arena_player_defeated', eventId: crypto.randomUUID(), delta: 1, source: 'server',
      attackerId: userId, victimId: 'opponent', victimIsPlayer: true
    });
    assert.equal(defeat.missionRewardCoins, 10);
    assert.equal(defeat.data.find(item => item.missionKey === 'pk').completed, true);
    assert.equal(defeat.data.find(item => item.missionKey === 'pk').available, false);

    async function createExtraUser(label) {
      var extraUsername = 'missions-' + label + '-' + crypto.randomBytes(8).toString('hex');
      var extraSalt = crypto.randomBytes(16);
      var extraHash = 'scrypt$' + extraSalt.toString('hex') + '$' + crypto.scryptSync(password, extraSalt, 64).toString('hex');
      var inserted = (await pool.execute(
        'INSERT INTO users (username, user_role, password_hash, user_registred, is_active) VALUES (?, ?, ?, NOW(), 1)',
        [extraUsername, 'user', extraHash]
      ))[0];
      extraUserIds.push(inserted.insertId);
      return inserted.insertId;
    }

    var transitionUserId = await createExtraUser('distance-transition');
    var at299 = await missionService.applyVerifiedEvent(transitionUserId, {
      type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 299, source: 'server'
    });
    assert.equal(at299.missionRewardCoins, 0);
    var crossing300Id = crypto.randomUUID();
    var at300 = await missionService.applyVerifiedEvent(transitionUserId, {
      type: 'run_distance_m', eventId: crossing300Id, delta: 1, source: 'server',
      previousDistanceMeters: 299, distanceMeters: 300
    });
    assert.equal(at300.missionRewardCoins, 10);
    assert.equal(at300.distanceRewardCoins, 10);
    assert.equal(at300.categories.find(item => item.categoryKey === 'distance').currentTier, 2);
    assert.equal(at300.categories.find(item => item.categoryKey === 'distance').tiers[1].cumulativeProgress, 300);
    assert.equal(at300.categories.find(item => item.categoryKey === 'distance').tiers[1].targetValue, 600);
    var replay300 = await missionService.applyVerifiedEvent(transitionUserId, {
      type: 'run_distance_m', eventId: crossing300Id, delta: 1, source: 'server',
      previousDistanceMeters: 299, distanceMeters: 300
    });
    assert.equal(replay300.duplicate, true);
    assert.equal(replay300.missionRewardCoins, 0);
    var at600 = await missionService.applyVerifiedEvent(transitionUserId, {
      type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 300, source: 'server',
      previousDistanceMeters: 300, distanceMeters: 600
    });
    assert.equal(at600.missionRewardCoins, 11);
    assert.equal(at600.distanceRewardCoins, 10);
    assert.equal(at600.categories.find(item => item.categoryKey === 'distance').currentTier, 3);

    var legacyUserId = await createExtraUser('legacy-progress');
    var distDefinitionId = (await pool.execute('SELECT id FROM mission_definitions WHERE mission_key = \'dist\''))[0][0].id;
    var distanceCategoryId = (await pool.execute('SELECT id FROM mission_categories WHERE category_key = \'distance\''))[0][0].id;
    await pool.execute(
      'INSERT INTO player_mission_progress (user_id, mission_id, progress_value, completion_count) VALUES (?, ?, 60, 1)',
      [legacyUserId, distDefinitionId]
    );
    await pool.execute(
      'INSERT INTO player_mission_category_progress (user_id, category_id, progress_value, migration_provenance) VALUES (?, ?, 360, \'legacy_progress\')',
      [legacyUserId, distanceCategoryId]
    );
    var legacyMigration = fs.readFileSync(path.join(__dirname, '../migrations/009-legacy-progress-completions.sql'), 'utf8');
    for (var legacyMigrationStatement of splitSqlStatements(legacyMigration)) await pool.query(legacyMigrationStatement);
    var legacyCompletionState = await missionService.getMissions(legacyUserId);
    var migratedLegacyDistance = legacyCompletionState.categories.find(item => item.categoryKey === 'distance');
    assert.equal(migratedLegacyDistance.currentTier, 2);
    assert.equal(migratedLegacyDistance.cumulativeProgress, 360);
    assert.equal(migratedLegacyDistance.tiers[0].provenance, 'legacy_progress');
    assert.equal(migratedLegacyDistance.tiers[0].awardedCoins, 0);
    assert.equal(legacyCompletionState.balance, 0);
    for (var repeatedLegacyStatement of splitSqlStatements(legacyMigration)) await pool.query(repeatedLegacyStatement);
    var legacyCompletions = (await pool.execute(
      'SELECT COUNT(*) AS count FROM player_mission_completions WHERE user_id = ? AND mission_id = ?',
      [legacyUserId, distDefinitionId]
    ))[0][0];
    assert.equal(Number(legacyCompletions.count), 1);

    var concurrentUserId = await createExtraUser('concurrent');
    var simultaneous = await Promise.all([
      missionService.applyVerifiedEvent(concurrentUserId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 300, source: 'server' }),
      missionService.applyVerifiedEvent(concurrentUserId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 300, source: 'server' })
    ]);
    assert.equal(simultaneous.reduce((sum, item) => sum + item.missionRewardCoins, 0), 21);
    var concurrentState = await missionService.getMissions(concurrentUserId);
    assert.equal(concurrentState.categories.find(item => item.categoryKey === 'distance').cumulativeProgress, 600);
    assert.equal(concurrentState.categories.find(item => item.categoryKey === 'distance').completedCount, 2);

    var tierXUserId = await createExtraUser('tier-x');
    var tierXResult = await missionService.applyVerifiedEvent(tierXUserId, {
      type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 3000, source: 'server',
      previousDistanceMeters: 0, distanceMeters: 3000
    });
    assert.equal(tierXResult.missionRewardCoins, 145);
    assert.equal(tierXResult.distanceRewardCoins, 100);
    assert.equal(tierXResult.categories.find(item => item.categoryKey === 'distance').currentTier, null);
    var afterTierX = await missionService.applyVerifiedEvent(tierXUserId, {
      type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 300, source: 'server',
      previousDistanceMeters: 3000, distanceMeters: 3300
    });
    assert.equal(afterTierX.missionRewardCoins, 0);
    assert.equal(afterTierX.distanceRewardCoins, 10);
    assert.equal(afterTierX.coinCredit, 10);

    var rollbackUserId = await createExtraUser('rollback');
    await missionService.applyVerifiedEvent(rollbackUserId, { type: 'run_distance_m', eventId: crypto.randomUUID(), delta: 299, source: 'server' });
    var failedEventId = crypto.randomUUID();
    rollbackConstraint = 'chk_junie_rollback_' + crypto.randomBytes(5).toString('hex');
    await pool.query("ALTER TABLE mission_reward_history ADD CONSTRAINT `" + rollbackConstraint + "` CHECK (event_id <> '" + failedEventId + "')");
    await assert.rejects(missionService.applyVerifiedEvent(rollbackUserId, { type: 'run_distance_m', eventId: failedEventId, delta: 1, source: 'server' }));
    var rolledBackProgress = (await pool.execute(
      'SELECT progress_value FROM player_mission_category_progress WHERE user_id = ? AND category_id = (SELECT id FROM mission_categories WHERE category_key = \'distance\')',
      [rollbackUserId]
    ))[0][0];
    var rolledBackReceipt = (await pool.execute('SELECT COUNT(*) AS count FROM mission_event_receipts WHERE user_id = ? AND event_id = ?', [rollbackUserId, failedEventId]))[0][0];
    var rolledBackCompletion = (await pool.execute(
      'SELECT COUNT(*) AS count FROM player_mission_completions c JOIN mission_definitions d ON d.id = c.mission_id WHERE c.user_id = ? AND d.mission_key = \'dist\'',
      [rollbackUserId]
    ))[0][0];
    assert.equal(Number(rolledBackProgress.progress_value), 299);
    assert.equal(Number(rolledBackReceipt.count), 0);
    assert.equal(Number(rolledBackCompletion.count), 0);
    await pool.query('ALTER TABLE mission_reward_history DROP CHECK `' + rollbackConstraint + '`');
    rollbackConstraint = null;

    await pool.execute(
      'UPDATE player_progress SET coins = 1000000, player_inventory = JSON_ARRAY(\'death\', \'cap\'), player_equpement = JSON_OBJECT(\'weapon\', \'death\', \'hat\', \'cap\') WHERE user_id = ?',
      [userId]
    );
    var swordPrice = Number((await pool.execute('SELECT price FROM weapons WHERE weapon_key = \'sword\''))[0][0].price);
    await pool.execute('UPDATE player_wallets SET balance = 2000 WHERE user_id = ?', [userId]);
    var expectedPurchaseBalance = 2000 - swordPrice;
    var purchase = await post('/api/game/purchase', { itemType: 'weapon', itemKey: 'sword' });
    assert.equal(purchase.status, 200);
    assert.equal((await purchase.json()).balance, expectedPurchaseBalance);
    var repeatedPurchase = await post('/api/game/purchase', { itemType: 'weapon', itemKey: 'sword' });
    assert.equal((await repeatedPurchase.json()).balance, expectedPurchaseBalance);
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
    assert.equal(Number(progress.coins), expectedPurchaseBalance);
    assert.deepEqual(progress.player_inventory.slice().sort(), ['duck_beak', 'sword']);
    assert.deepEqual(progress.player_equpement, { weapon: 'sword', hat: 'none', accessory: 'duck_beak' });

    var legacyProgress = (await pool.execute('SELECT coins, player_inventory FROM player_progress WHERE user_id = ?', [userId]))[0][0];
    assert.equal(Number(legacyProgress.coins), 1000000);
    assert.deepEqual(legacyProgress.player_inventory, ['death', 'cap']);
    var ownedItems = (await pool.execute('SELECT item_type AS itemType, item_key AS itemKey FROM player_owned_items WHERE user_id = ?', [userId]))[0];
    assert.deepEqual(ownedItems.map(item => `${item.itemType}:${item.itemKey}`).sort(), ['accessory:duck_beak', 'weapon:sword']);

    var fastRunResponse = await post('/api/missions/run-sessions', {});
    assert.equal(fastRunResponse.status, 201);
    var fastRun = await fastRunResponse.json();
    await pool.execute(
      'UPDATE mission_run_sessions SET started_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 100000 MICROSECOND) WHERE session_id = ?',
      [fastRun.sessionId]
    );
    var elapsedRows = (await pool.execute(
      'SELECT TIMESTAMPDIFF(MICROSECOND, started_at, UTC_TIMESTAMP(3)) / 1000000 AS elapsedSeconds FROM mission_run_sessions WHERE session_id = ?',
      [fastRun.sessionId]
    ))[0];
    var nearLimitDistance = Math.floor((Number(elapsedRows[0].elapsedSeconds) + 1) * 50 + 2) - 1;
    var fastRejected = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: fastRun.sessionId, sequence: 1,
      distanceMeters: nearLimitDistance + 100
    });
    assert.equal(fastRejected.status, 400);
    var fastAccepted = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: fastRun.sessionId, sequence: 1,
      distanceMeters: nearLimitDistance
    });
    assert.equal(fastAccepted.status, 200);
    assert.equal((await fastAccepted.json()).sessionDistanceMeters, nearLimitDistance);
    await pool.execute(
      'UPDATE mission_run_sessions SET started_at = DATE_SUB(NOW(3), INTERVAL 3 HOUR) WHERE session_id = ?',
      [fastRun.sessionId]
    );
    var expiredRunEvent = await post('/api/missions/events', {
      eventId: crypto.randomUUID(), type: 'run_distance_m', sessionId: fastRun.sessionId, sequence: 2,
      distanceMeters: nearLimitDistance + 1
    });
    assert.equal(expiredRunEvent.status, 410);
    var expiredSession = (await pool.execute('SELECT ended_at AS endedAt FROM mission_run_sessions WHERE session_id = ?', [fastRun.sessionId]))[0][0];
    assert.ok(expiredSession.endedAt);

    var history = (await pool.execute('SELECT COUNT(*) AS count FROM mission_reward_history WHERE user_id = ?', [userId]))[0][0];
    assert.equal(Number(history.count), 7);
  } finally {
    if (rollbackConstraint) await pool.query('ALTER TABLE mission_reward_history DROP CHECK `' + rollbackConstraint + '`').catch(function() {});
    if (server && cookie) await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/logout', { method: 'POST', headers: { cookie: cookie } }).catch(function() {});
    if (server) await new Promise(resolve => server.close(resolve));
    for (var extraUserId of extraUserIds) await pool.execute('DELETE FROM users WHERE id = ?', [extraUserId]).catch(function() {});
    if (userId) await pool.execute('DELETE FROM users WHERE id = ?', [userId]).catch(function() {});
    await pool.end();
  }
});