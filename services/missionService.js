var crypto = require('crypto');
var pool = require('../db');

var RUN_EVENT_TYPES = new Set(['run_distance_m', 'orb_collected']);
var TRUSTED_EVENT_TYPES = new Set(['run_distance_m', 'orb_collected', 'arena_hit_confirmed', 'arena_player_defeated']);

function serviceError(status, message) {
  var error = new Error(message);
  error.status = status;
  return error;
}

function isEventId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(value);
}

async function ensureWallet(connection, userId) {
  await connection.execute(
    'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
    [userId]
  );
  await connection.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [userId]);
  var rows = (await connection.execute('SELECT balance FROM player_wallets WHERE user_id = ? FOR UPDATE', [userId]))[0];
  if (!rows[0]) throw serviceError(404, 'Player progress is unavailable.');
  return Number(rows[0].balance);
}

async function readState(connection, userId) {
  var walletRows = (await connection.execute('SELECT balance FROM player_wallets WHERE user_id = ?', [userId]))[0];
  var rows = (await connection.execute(
    'SELECT d.id, d.mission_key AS missionKey, d.title, d.description, d.event_type AS eventType, d.target_value AS targetValue, d.reward_coins AS rewardCoins, d.repeatable, d.icon_key AS iconKey, COALESCE(p.progress_value, 0) AS progressValue, COALESCE(p.completion_count, 0) AS completionCount FROM mission_definitions d LEFT JOIN player_mission_progress p ON p.mission_id = d.id AND p.user_id = ? WHERE d.is_active = 1 ORDER BY d.sort_order, d.id',
    [userId]
  ))[0];
  return {
    balance: Number(walletRows[0] ? walletRows[0].balance : 0),
    data: rows.map(function(row) {
      return {
        missionKey: row.missionKey,
        title: row.title,
        description: row.description,
        eventType: row.eventType,
        targetValue: Number(row.targetValue),
        rewardCoins: Number(row.rewardCoins),
        repeatable: Boolean(row.repeatable),
        iconKey: row.iconKey,
        progressValue: Number(row.progressValue),
        completionCount: Number(row.completionCount),
        available: row.missionKey === 'dist' || row.missionKey === 'orbs'
      };
    })
  };
}

async function ensureMissionRowsOnPool(userId) {
  await pool.execute(
    'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
    [userId]
  );
  await pool.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [userId]);
  await pool.execute(
    'INSERT IGNORE INTO player_mission_progress (user_id, mission_id) SELECT ?, id FROM mission_definitions WHERE is_active = 1',
    [userId]
  );
  return readState(pool, userId);
}

async function withTransaction(callback) {
  var connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    var result = await callback(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
    throw error;
  } finally {
    connection.release();
  }
}

async function insertReceipt(connection, userId, event) {
  var result = (await connection.execute(
    'INSERT IGNORE INTO mission_event_receipts (user_id, event_id, event_type, session_id, pickup_id, payload_summary) VALUES (?, ?, ?, ?, ?, CAST(? AS JSON))',
    [userId, event.eventId, event.type, event.sessionId || null, event.pickupId || null, JSON.stringify(event.summary || {})]
  ))[0];
  return result.affectedRows === 1;
}

async function receiptExists(connection, userId, event) {
  var rows = (await connection.execute(
    'SELECT id FROM mission_event_receipts WHERE user_id = ? AND (event_id = ? OR (session_id = ? AND pickup_id = ?)) LIMIT 1',
    [userId, event.eventId, event.sessionId || null, event.pickupId || null]
  ))[0];
  return rows.length > 0;
}

async function applyProgressEvents(connection, userId, eventId, changes, extraCoins) {
  var rewards = [];
  var rewardCoins = 0;
  var affectedMissions = new Set();
  for (var change of changes) {
    if (!TRUSTED_EVENT_TYPES.has(change.type) || !Number.isSafeInteger(change.delta) || change.delta <= 0) continue;
    var definitions = (await connection.execute(
      'SELECT id, mission_key AS missionKey, target_value AS targetValue, reward_coins AS rewardCoins, repeatable FROM mission_definitions WHERE event_type = ? AND is_active = 1 ORDER BY id FOR UPDATE',
      [change.type]
    ))[0];
    for (var definition of definitions) {
      await connection.execute('INSERT IGNORE INTO player_mission_progress (user_id, mission_id) VALUES (?, ?)', [userId, definition.id]);
      var progressRows = (await connection.execute(
        'SELECT progress_value AS progressValue, completion_count AS completionCount FROM player_mission_progress WHERE user_id = ? AND mission_id = ? FOR UPDATE',
        [userId, definition.id]
      ))[0];
      var oldValue = Number(progressRows[0].progressValue);
      var oldCount = Number(progressRows[0].completionCount);
      var target = Number(definition.targetValue);
      var total = oldValue + change.delta;
      var completions = Math.floor(total / target);
      var remainder = total % target;
      if (!definition.repeatable) {
        completions = oldCount === 0 ? Math.min(1, completions) : 0;
        remainder = completions ? 0 : Math.min(oldValue, target);
      }
      var granted = 0;
      for (var index = 1; index <= completions; index += 1) {
        var sequence = oldCount + index;
        var inserted = (await connection.execute(
          'INSERT IGNORE INTO mission_reward_history (user_id, mission_id, completion_sequence, reward_coins, event_id) VALUES (?, ?, ?, ?, ?)',
          [userId, definition.id, sequence, Number(definition.rewardCoins), eventId]
        ))[0];
        if (inserted.affectedRows === 1) {
          granted += Number(definition.rewardCoins);
          rewards.push({ missionKey: definition.missionKey, rewardCoins: Number(definition.rewardCoins), completionSequence: sequence });
        }
      }
      var completionIncrement = completions;
      if (completionIncrement) {
        var insertedCompletions = rewards.filter(function(item) { return item.missionKey === definition.missionKey; }).length;
        completionIncrement = insertedCompletions;
      }
      await connection.execute(
        'UPDATE player_mission_progress SET progress_value = ?, completion_count = completion_count + ? WHERE user_id = ? AND mission_id = ?',
        [remainder, completionIncrement, userId, definition.id]
      );
      rewardCoins += granted;
      affectedMissions.add(definition.missionKey);
    }
  }
  var walletCredit = rewardCoins + extraCoins;
  if (walletCredit > 0) await connection.execute('UPDATE player_wallets SET balance = balance + ? WHERE user_id = ?', [walletCredit, userId]);
  return { rewards: rewards, missionRewardCoins: rewardCoins, coinCredit: walletCredit, affectedMissions: Array.from(affectedMissions) };
}

async function finishResult(connection, userId, processing, duplicate) {
  var state = await readState(connection, userId);
  return Object.assign(state, {
    duplicate: Boolean(duplicate),
    rewards: processing ? processing.rewards : [],
    missionRewardCoins: processing ? processing.missionRewardCoins : 0,
    coinCredit: processing ? processing.coinCredit : 0,
    affectedMissions: processing ? processing.affectedMissions : []
  });
}

async function finishDuplicateRunEvent(connection, userId, event) {
  var result = await finishResult(connection, userId, null, true);
  var rows = (await connection.execute(
    'SELECT last_sequence AS lastSequence FROM mission_run_sessions WHERE session_id = ? AND user_id = ?',
    [event.sessionId, userId]
  ))[0];
  if (rows[0]) result.nextSequence = Number(rows[0].lastSequence) + 1;
  return result;
}

async function getMissions(userId) {
  return ensureMissionRowsOnPool(userId);
}

async function applyVerifiedEvent(userId, event) {
  if (!event || !TRUSTED_EVENT_TYPES.has(event.type) || !isEventId(event.eventId) || !Number.isSafeInteger(event.delta) || event.delta <= 0 || event.delta > 100000 || event.source !== 'server') {
    throw serviceError(400, 'Verified mission event is invalid.');
  }
  if (event.type === 'arena_hit_confirmed' || event.type === 'arena_player_defeated') {
    if (!event.attackerId || !event.victimId || String(event.attackerId) === String(event.victimId) || event.victimIsPlayer !== true) {
      throw serviceError(400, 'Arena mission events require a distinct player victim.');
    }
  }
  return withTransaction(async function(connection) {
    await ensureWallet(connection, userId);
    if (await receiptExists(connection, userId, { eventId: event.eventId })) return finishResult(connection, userId, null, true);
    var accepted = await insertReceipt(connection, userId, {
      eventId: event.eventId,
      type: event.type,
      summary: { source: event.source || 'server' }
    });
    if (!accepted) return finishResult(connection, userId, null, true);
    var extraCoins = event.type === 'orb_collected' ? 1 : 0;
    if (event.type === 'run_distance_m' && Number.isSafeInteger(event.previousDistanceMeters) && Number.isSafeInteger(event.distanceMeters)) {
      extraCoins = Math.max(0, Math.floor(event.distanceMeters / 300) - Math.floor(event.previousDistanceMeters / 300)) * 10;
    }
    var processing = await applyProgressEvents(connection, userId, event.eventId, [{ type: event.type, delta: event.delta }], extraCoins);
    return finishResult(connection, userId, processing, false);
  });
}

async function recordRunEvent(userId, event) {
  if (!event || !RUN_EVENT_TYPES.has(event.type) || !isEventId(event.eventId) || !/^[0-9a-f-]{36}$/i.test(event.sessionId || '') || !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !Number.isSafeInteger(event.distanceMeters) || event.distanceMeters < 0 || event.distanceMeters > 100000) {
    throw serviceError(400, 'Run event is invalid.');
  }
  if (event.type === 'orb_collected' && (typeof event.pickupId !== 'string' || !/^orb-[a-zA-Z0-9-]{1,48}$/.test(event.pickupId))) {
    throw serviceError(400, 'Orb pickup identifier is invalid.');
  }
  return withTransaction(async function(connection) {
    await ensureWallet(connection, userId);
    if (await receiptExists(connection, userId, event)) return finishDuplicateRunEvent(connection, userId, event);
    var sessionRows = (await connection.execute(
      'SELECT last_sequence AS lastSequence, distance_meters AS distanceMeters, last_orb_distance_meters AS lastOrbDistanceMeters, TIMESTAMPDIFF(MICROSECOND, started_at, NOW()) / 1000000 AS elapsedSeconds FROM mission_run_sessions WHERE session_id = ? AND user_id = ? AND ended_at IS NULL AND started_at >= DATE_SUB(NOW(), INTERVAL 2 HOUR) FOR UPDATE',
      [event.sessionId, userId]
    ))[0];
    var session = sessionRows[0];
    if (!session) throw serviceError(404, 'Bubble Run session is unavailable.');
    if (event.sequence !== Number(session.lastSequence) + 1) throw serviceError(409, 'Run event sequence is out of date.');
    var priorDistance = Number(session.distanceMeters);
    var newDistance = event.distanceMeters;
    var maxDistance = Math.floor(Number(session.elapsedSeconds) * 50 + 2);
    if (newDistance < priorDistance || newDistance > maxDistance) throw serviceError(400, 'Run distance is not plausible.');
    var deltaDistance = newDistance - priorDistance;
    if (event.type === 'run_distance_m' && deltaDistance <= 0) throw serviceError(400, 'Run distance must move forward.');
    if (event.type === 'orb_collected') {
      var minimumOrbDistance = session.lastOrbDistanceMeters === null
        ? 50
        : Number(session.lastOrbDistanceMeters) + 13;
      if (newDistance < minimumOrbDistance) throw serviceError(400, 'Orb pickup distance is not plausible.');
    }
    var accepted = await insertReceipt(connection, userId, {
      eventId: event.eventId,
      type: event.type,
      sessionId: event.sessionId,
      pickupId: event.pickupId,
      summary: { sequence: event.sequence, distanceMeters: newDistance }
    });
    if (!accepted) return finishDuplicateRunEvent(connection, userId, event);

    var changes = [];
    if (deltaDistance > 0) changes.push({ type: 'run_distance_m', delta: deltaDistance });
    if (event.type === 'orb_collected') changes.push({ type: 'orb_collected', delta: 1 });
    var distanceCoins = Math.max(0, Math.floor(newDistance / 300) - Math.floor(priorDistance / 300)) * 10;
    var extraCoins = distanceCoins + (event.type === 'orb_collected' ? 1 : 0);
    var processing = await applyProgressEvents(connection, userId, event.eventId, changes, extraCoins);
    await connection.execute(
      'UPDATE mission_run_sessions SET last_sequence = ?, distance_meters = ?, last_event_at = NOW(), last_orb_distance_meters = IF(? = 1, ?, last_orb_distance_meters), last_orb_at = IF(? = 1, NOW(), last_orb_at) WHERE session_id = ? AND user_id = ?',
      [event.sequence, newDistance, event.type === 'orb_collected' ? 1 : 0, newDistance, event.type === 'orb_collected' ? 1 : 0, event.sessionId, userId]
    );
    var result = await finishResult(connection, userId, processing, false);
    result.nextSequence = event.sequence + 1;
    result.sessionDistanceMeters = newDistance;
    return result;
  });
}

async function createRunSession(userId, requestedSessionId) {
  var sessionId = requestedSessionId || crypto.randomUUID();
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw serviceError(400, 'Run session identifier is invalid.');
  return withTransaction(async function(connection) {
    await ensureWallet(connection, userId);
    var existing = (await connection.execute(
      'SELECT last_sequence AS lastSequence, ended_at AS endedAt FROM mission_run_sessions WHERE session_id = ? AND user_id = ? FOR UPDATE',
      [sessionId, userId]
    ))[0];
    if (existing[0]) {
      if (existing[0].endedAt) throw serviceError(410, 'Run session has already ended.');
      return { sessionId: sessionId, nextSequence: Number(existing[0].lastSequence) + 1 };
    }
    var conflict = (await connection.execute('SELECT user_id FROM mission_run_sessions WHERE session_id = ?', [sessionId]))[0];
    if (conflict.length) throw serviceError(409, 'Run session identifier is already in use.');
    var recentSessions = (await connection.execute(
      'SELECT session_id FROM mission_run_sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT 1 FOR UPDATE',
      [userId]
    ))[0];
    if (recentSessions.length) {
      var elapsed = (await connection.execute('SELECT TIMESTAMPDIFF(SECOND, started_at, NOW()) AS seconds FROM mission_run_sessions WHERE session_id = ?', [recentSessions[0].session_id]))[0];
      if (Number(elapsed[0].seconds) < 5) throw serviceError(429, 'Please wait before starting another run.');
    }
    await connection.execute('UPDATE mission_run_sessions SET ended_at = NOW() WHERE user_id = ? AND ended_at IS NULL AND started_at < DATE_SUB(NOW(), INTERVAL 1 DAY)', [userId]);
    await connection.execute('INSERT INTO mission_run_sessions (session_id, user_id) VALUES (?, ?)', [sessionId, userId]);
    return { sessionId: sessionId, nextSequence: 1 };
  });
}

async function endRunSession(userId, sessionId) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw serviceError(400, 'Run session identifier is invalid.');
  var result = (await pool.execute('UPDATE mission_run_sessions SET ended_at = NOW() WHERE session_id = ? AND user_id = ? AND ended_at IS NULL', [sessionId, userId]))[0];
  return { ended: result.affectedRows === 1 };
}

module.exports = {
  applyVerifiedEvent: applyVerifiedEvent,
  createRunSession: createRunSession,
  endRunSession: endRunSession,
  getMissions: getMissions,
  recordRunEvent: recordRunEvent
};