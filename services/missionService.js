var crypto = require('crypto');
var pool = require('../db');

var RUN_EVENT_TYPES = new Set(['run_distance_m', 'orb_collected']);
var TRUSTED_EVENT_TYPES = new Set(['run_distance_m', 'orb_collected', 'arena_hit_confirmed', 'arena_player_defeated']);
var AVAILABLE_EVENT_TYPES = new Set(['run_distance_m', 'orb_collected']);
var DISTANCE_REWARD = Object.freeze({ intervalMeters: 300, rewardCoins: 10 });
var RUN_DISTANCE_SPEED_METERS_PER_SECOND = 50;
var RUN_START_TIMING_ALLOWANCE_SECONDS = 1;
var STATISTIC_COLUMNS = new Set([
  'total_run_distance_m', 'earned_coins', 'collected_orbs', 'arena_hits', 'frags', 'deaths',
  'run_attempts', 'coins_spent', 'coins_sent', 'coins_received'
]);

function calculateDistanceReward(previousDistanceMeters, distanceMeters) {
  var milestones = Math.max(0,
    Math.floor(distanceMeters / DISTANCE_REWARD.intervalMeters) - Math.floor(previousDistanceMeters / DISTANCE_REWARD.intervalMeters)
  );
  return {
    milestones: milestones,
    coins: milestones * DISTANCE_REWARD.rewardCoins,
    targetMeters: milestones ? Math.floor(distanceMeters / DISTANCE_REWARD.intervalMeters) * DISTANCE_REWARD.intervalMeters : 0
  };
}

function serviceError(status, message) {
  var error = new Error(message);
  error.status = status;
  return error;
}

function isEventId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(value);
}

function isLocalPatternPickupId(value) {
  return typeof value === 'string' && /^local:\d+-\d+:pattern:\d+:placement:(?:\d+|orb):cycle:0$/.test(value);
}

function normalizePickupId(value) {
  if (typeof value !== 'string') return null;
  if (/^orb-[a-zA-Z0-9-]{1,48}$/.test(value)) return value;
  if (!isLocalPatternPickupId(value)) return null;
  return crypto.createHash('sha256').update(value).digest('hex');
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

async function updateStatistics(connection, userId, changes) {
  var entries = Object.keys(changes).filter(function(column) {
    return STATISTIC_COLUMNS.has(column) && Number.isSafeInteger(changes[column]) && changes[column] >= 0;
  });
  await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [userId]);
  if (!entries.length) return;
  var assignments = entries.map(function(column) { return column + ' = ' + column + ' + ?'; });
  var params = entries.map(function(column) { return changes[column]; });
  params.push(userId);
  await connection.execute('UPDATE player_statistics SET ' + assignments.join(', ') + ' WHERE user_id = ?', params);
}

async function finalizeRun(connection, userId, sessionId, endReason) {
  var survivalEnd = ['disconnect', 'timeout', 'server_restart'].includes(endReason) ? 'last_event_at' : 'UTC_TIMESTAMP(3)';
  var rows = (await connection.execute(
    'SELECT distance_meters AS distanceMeters, GREATEST(0, TIMESTAMPDIFF(MICROSECOND, started_at, ' + survivalEnd + ') DIV 1000) AS survivalMs FROM mission_run_sessions WHERE session_id = ? AND user_id = ? AND ended_at IS NULL FOR UPDATE',
    [sessionId, userId]
  ))[0];
  if (!rows[0]) return false;
  await connection.execute(
    'UPDATE mission_run_sessions SET ended_at = UTC_TIMESTAMP(3), end_reason = ? WHERE session_id = ? AND user_id = ? AND ended_at IS NULL',
    [endReason, sessionId, userId]
  );
  await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [userId]);
  await connection.execute(
    'UPDATE player_statistics SET best_run_distance_m = GREATEST(best_run_distance_m, ?), longest_survival_ms = GREATEST(longest_survival_ms, ?) WHERE user_id = ?',
    [Number(rows[0].distanceMeters), Number(rows[0].survivalMs), userId]
  );
  return true;
}

async function readState(connection, userId) {
  var walletRows = (await connection.execute('SELECT balance FROM player_wallets WHERE user_id = ?', [userId]))[0];
  var categories = (await connection.execute(
    'SELECT c.id, c.category_key AS categoryKey, c.title, c.event_type AS eventType, c.icon_key AS iconKey, c.sort_order AS sortOrder, COALESCE(p.progress_value, 0) AS cumulativeProgress FROM mission_categories c LEFT JOIN player_mission_category_progress p ON p.category_id = c.id AND p.user_id = ? WHERE c.is_active = 1 ORDER BY c.sort_order, c.id',
    [userId]
  ))[0];
  var rows = (await connection.execute(
    'SELECT d.id, d.mission_key AS missionKey, d.title, d.description, d.event_type AS eventType, d.target_value AS targetValue, d.reward_coins AS rewardCoins, d.repeatable, d.icon_key AS iconKey, d.tier, c.id AS categoryId, c.category_key AS categoryKey, c.title AS categoryTitle, c.sort_order AS categorySortOrder, COALESCE(p.progress_value, 0) AS cumulativeProgress, pc.completed_at AS completedAt, pc.awarded_coins AS awardedCoins, pc.provenance, pc.source_history_id AS sourceHistoryId FROM mission_definitions d JOIN mission_categories c ON c.id = d.category_id LEFT JOIN player_mission_category_progress p ON p.category_id = c.id AND p.user_id = ? LEFT JOIN player_mission_completions pc ON pc.mission_id = d.id AND pc.user_id = ? WHERE d.is_active = 1 ORDER BY c.sort_order, d.tier',
    [userId, userId]
  ))[0];
  var categoryModels = categories.map(function(category) {
    var tiers = rows.filter(function(row) { return row.categoryKey === category.categoryKey; }).map(function(row) {
      var isCompleted = row.completedAt !== null;
      var available = AVAILABLE_EVENT_TYPES.has(row.eventType);
      return {
        id: Number(row.id),
        missionKey: row.missionKey,
        title: row.title,
        description: row.description,
        eventType: row.eventType,
        targetValue: Number(row.targetValue),
        rewardCoins: Number(row.rewardCoins),
        repeatable: Boolean(row.repeatable),
        iconKey: row.iconKey,
        tier: Number(row.tier),
        progressValue: Number(row.cumulativeProgress),
        cumulativeProgress: Number(row.cumulativeProgress),
        available: available,
        completed: isCompleted,
        completedAt: row.completedAt,
        awardedCoins: row.awardedCoins === null ? null : Number(row.awardedCoins),
        provenance: row.provenance,
        sourceHistoryId: row.sourceHistoryId === null ? null : Number(row.sourceHistoryId)
      };
    });
    var completedCount = tiers.filter(function(tier) { return tier.completed; }).length;
    var current = tiers.find(function(tier) { return !tier.completed; });
    tiers.forEach(function(tier) {
      tier.isCurrent = Boolean(current && tier.tier === current.tier);
      tier.locked = !tier.completed && !tier.isCurrent;
      tier.status = tier.completed ? 'completed'
        : tier.locked ? 'locked'
          : !tier.available ? 'unavailable'
            : tier.cumulativeProgress >= tier.targetValue ? 'pending' : 'current';
    });
    return {
      categoryKey: category.categoryKey,
      title: category.title,
      eventType: category.eventType,
      iconKey: category.iconKey,
      sortOrder: Number(category.sortOrder),
      cumulativeProgress: Number(category.cumulativeProgress),
      completedCount: completedCount,
      totalCount: tiers.length,
      currentTier: current ? current.tier : null,
      available: AVAILABLE_EVENT_TYPES.has(category.eventType),
      tiers: tiers
    };
  });
  var missionData = categoryModels.reduce(function(all, category) {
    category.tiers.forEach(function(tier) {
      all.push(Object.assign({}, tier, {
        categoryKey: category.categoryKey,
        categoryTitle: category.title,
        categorySortOrder: category.sortOrder,
        completionCount: category.completedCount
      }));
    });
    return all;
  }, []);
  return {
    balance: Number(walletRows[0] ? walletRows[0].balance : 0),
    stateRevision: Number((await connection.execute(
      'SELECT COALESCE(MAX(id), 0) AS stateRevision FROM mission_event_receipts WHERE user_id = ?',
      [userId]
    ))[0][0].stateRevision),
    distanceReward: DISTANCE_REWARD,
    categories: categoryModels,
    data: missionData
  };
}

async function ensureMissionRowsOnPool(userId) {
  await pool.execute(
    'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
    [userId]
  );
  await pool.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [userId]);
  return readState(pool, userId);
}

async function withTransaction(callback) {
  var attempt = 0;
  while (true) {
    var connection = await pool.getConnection();
    var retry = false;
    try {
      await connection.beginTransaction();
      var result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      if (attempt < 2 && error && (error.code === 'ER_LOCK_DEADLOCK' || error.code === 'ER_LOCK_WAIT_TIMEOUT')) retry = true;
      else throw error;
    } finally {
      connection.release();
    }
    attempt += 1;
    if (retry) await new Promise(resolve => setTimeout(resolve, attempt * 10));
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
    var categories = (await connection.execute(
      'SELECT id, category_key AS categoryKey FROM mission_categories WHERE event_type = ? AND is_active = 1 FOR UPDATE',
      [change.type]
    ))[0];
    for (var category of categories) {
      await connection.execute(
        'INSERT IGNORE INTO player_mission_category_progress (user_id, category_id) VALUES (?, ?)',
        [userId, category.id]
      );
      var progressRows = (await connection.execute(
        'SELECT progress_value AS progressValue FROM player_mission_category_progress WHERE user_id = ? AND category_id = ? FOR UPDATE',
        [userId, category.id]
      ))[0];
      var previousProgress = Number(progressRows[0].progressValue);
      var cumulativeProgress = previousProgress + change.delta;
      if (!Number.isSafeInteger(cumulativeProgress)) throw serviceError(409, 'Mission progress has reached its supported limit.');
      await connection.execute(
        'UPDATE player_mission_category_progress SET progress_value = ?, migration_provenance = \'verified_events\' WHERE user_id = ? AND category_id = ?',
        [cumulativeProgress, userId, category.id]
      );
      var definitions = (await connection.execute(
        'SELECT id, mission_key AS missionKey, title, event_type AS eventType, target_value AS targetValue, reward_coins AS rewardCoins, tier FROM mission_definitions WHERE category_id = ? AND is_active = 1 ORDER BY tier FOR UPDATE',
        [category.id]
      ))[0];
      for (var definition of definitions) {
        if (Number(definition.targetValue) > cumulativeProgress) continue;
        var existingCompletion = (await connection.execute(
          'SELECT mission_id FROM player_mission_completions WHERE user_id = ? AND mission_id = ? FOR UPDATE',
          [userId, definition.id]
        ))[0];
        if (existingCompletion.length) continue;
        var completionInsert = (await connection.execute(
          'INSERT IGNORE INTO player_mission_completions (user_id, mission_id, awarded_coins, provenance) VALUES (?, ?, ?, \'verified_event\')',
          [userId, definition.id, Number(definition.rewardCoins)]
        ))[0];
        if (completionInsert.affectedRows !== 1) continue;
        var historyInsert = (await connection.execute(
          'INSERT IGNORE INTO mission_reward_history (user_id, mission_id, completion_sequence, reward_coins, event_id) VALUES (?, ?, 1, ?, ?)',
          [userId, definition.id, Number(definition.rewardCoins), eventId]
        ))[0];
        if (historyInsert.affectedRows === 1) {
          rewardCoins += Number(definition.rewardCoins);
          rewards.push({
            completionId: String(historyInsert.insertId),
            missionKey: definition.missionKey,
            categoryKey: category.categoryKey,
            title: definition.title,
            eventType: definition.eventType,
            targetValue: Number(definition.targetValue),
            rewardCoins: Number(definition.rewardCoins),
            completionSequence: 1,
            tier: Number(definition.tier)
          });
          affectedMissions.add(definition.missionKey);
        } else {
          var priorHistory = (await connection.execute(
            'SELECT id, reward_coins AS rewardCoins, awarded_at AS awardedAt FROM mission_reward_history WHERE user_id = ? AND mission_id = ? ORDER BY id LIMIT 1 FOR UPDATE',
            [userId, definition.id]
          ))[0];
          if (priorHistory[0]) {
            await connection.execute(
              'UPDATE player_mission_completions SET awarded_coins = ?, provenance = \'legacy_history\', source_history_id = ?, completed_at = ? WHERE user_id = ? AND mission_id = ?',
              [Number(priorHistory[0].rewardCoins), priorHistory[0].id, priorHistory[0].awardedAt, userId, definition.id]
            );
          } else {
            throw new Error('Mission reward history could not be recorded.');
          }
        }
      }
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
    distanceRewardCoins: processing ? processing.distanceRewardCoins || 0 : 0,
    distanceMilestones: processing ? processing.distanceMilestones || 0 : 0,
    distanceRewardTargetMeters: processing ? processing.distanceRewardTargetMeters || 0 : 0,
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
    if (!event.attackerId || !event.victimId || String(event.attackerId) !== String(userId) || String(event.attackerId) === String(event.victimId) || event.victimIsPlayer !== true) {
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
    var distanceReward = { milestones: 0, coins: 0, targetMeters: 0 };
    if (event.type === 'run_distance_m' && Number.isSafeInteger(event.previousDistanceMeters) && Number.isSafeInteger(event.distanceMeters)) {
      distanceReward = calculateDistanceReward(event.previousDistanceMeters, event.distanceMeters);
      extraCoins = distanceReward.coins;
    }
    var processing = await applyProgressEvents(connection, userId, event.eventId, [{ type: event.type, delta: event.delta }], extraCoins);
    var statisticChanges = { earned_coins: processing.coinCredit };
    if (event.type === 'arena_hit_confirmed') statisticChanges.arena_hits = event.delta;
    if (event.type === 'arena_player_defeated') {
      statisticChanges.frags = event.delta;
      var deathReceipt = await insertReceipt(connection, event.victimId, {
        eventId: crypto.createHash('sha256').update(event.eventId + ':death').digest('hex'),
        type: 'arena_player_death',
        summary: { attackerId: String(event.attackerId) }
      });
      if (deathReceipt) await updateStatistics(connection, event.victimId, { deaths: event.delta });
    }
    await updateStatistics(connection, userId, statisticChanges);
    processing.distanceRewardCoins = distanceReward.coins;
    processing.distanceMilestones = distanceReward.milestones;
    processing.distanceRewardTargetMeters = distanceReward.targetMeters;
    return finishResult(connection, userId, processing, false);
  });
}

async function recordRunEvent(userId, event) {
  if (!event || !RUN_EVENT_TYPES.has(event.type) || !isEventId(event.eventId) || !/^[0-9a-f-]{36}$/i.test(event.sessionId || '') || !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !Number.isSafeInteger(event.distanceMeters) || event.distanceMeters < 0 || event.distanceMeters > 100000) {
    throw serviceError(400, 'Run event is invalid.');
  }
  var localPatternPickup = event.type === 'orb_collected' && isLocalPatternPickupId(event.pickupId);
  var pickupId = event.type === 'orb_collected' ? normalizePickupId(event.pickupId) : event.pickupId;
  if (event.type === 'orb_collected' && pickupId === null) {
    throw serviceError(400, 'Orb pickup identifier is invalid.');
  }
  var normalizedEvent = event.type === 'orb_collected' ? Object.assign({}, event, { pickupId: pickupId }) : event;
  var result = await withTransaction(async function(connection) {
    await ensureWallet(connection, userId);
    if (await receiptExists(connection, userId, normalizedEvent)) return finishDuplicateRunEvent(connection, userId, normalizedEvent);
    var sessionRows = (await connection.execute(
      'SELECT last_sequence AS lastSequence, distance_meters AS distanceMeters, last_orb_distance_meters AS lastOrbDistanceMeters, TIMESTAMPDIFF(MICROSECOND, started_at, NOW(3)) / 1000000 AS elapsedSeconds FROM mission_run_sessions WHERE session_id = ? AND user_id = ? AND ended_at IS NULL AND started_at >= DATE_SUB(NOW(3), INTERVAL 2 HOUR) FOR UPDATE',
      [normalizedEvent.sessionId, userId]
    ))[0];
    var session = sessionRows[0];
    if (!session) {
      var unavailableRows = (await connection.execute(
        'SELECT ended_at AS endedAt FROM mission_run_sessions WHERE session_id = ? AND user_id = ? FOR UPDATE',
        [normalizedEvent.sessionId, userId]
      ))[0];
      if (!unavailableRows[0]) throw serviceError(404, 'Bubble Run session is unavailable.');
      if (!unavailableRows[0].endedAt) await finalizeRun(connection, userId, normalizedEvent.sessionId, 'timeout');
      return { sessionUnavailable: true };
    }
    if (normalizedEvent.sequence !== Number(session.lastSequence) + 1) throw serviceError(409, 'Run event sequence is out of date.');
    var priorDistance = Number(session.distanceMeters);
    var newDistance = normalizedEvent.distanceMeters;
    var maxDistance = Math.floor((Number(session.elapsedSeconds) + RUN_START_TIMING_ALLOWANCE_SECONDS) * RUN_DISTANCE_SPEED_METERS_PER_SECOND + 2);
    if (newDistance < priorDistance || newDistance > maxDistance) throw serviceError(400, 'Run distance is not plausible.');
    var deltaDistance = newDistance - priorDistance;
    if (normalizedEvent.type === 'run_distance_m' && deltaDistance <= 0) throw serviceError(400, 'Run distance must move forward.');
    if (normalizedEvent.type === 'orb_collected' && !localPatternPickup) {
      var minimumOrbDistance = session.lastOrbDistanceMeters === null
        ? 50
        : Number(session.lastOrbDistanceMeters) + 13;
      if (newDistance < minimumOrbDistance) throw serviceError(400, 'Orb pickup distance is not plausible.');
    }
    var accepted = await insertReceipt(connection, userId, {
      eventId: normalizedEvent.eventId,
      type: normalizedEvent.type,
      sessionId: normalizedEvent.sessionId,
      pickupId: normalizedEvent.pickupId,
      summary: { sequence: normalizedEvent.sequence, distanceMeters: newDistance }
    });
    if (!accepted) return finishDuplicateRunEvent(connection, userId, normalizedEvent);

    var changes = [];
    if (deltaDistance > 0) changes.push({ type: 'run_distance_m', delta: deltaDistance });
    if (normalizedEvent.type === 'orb_collected') changes.push({ type: 'orb_collected', delta: 1 });
    var distanceReward = calculateDistanceReward(priorDistance, newDistance);
    var extraCoins = distanceReward.coins + (normalizedEvent.type === 'orb_collected' ? 1 : 0);
    var processing = await applyProgressEvents(connection, userId, normalizedEvent.eventId, changes, extraCoins);
    await updateStatistics(connection, userId, {
      total_run_distance_m: deltaDistance,
      collected_orbs: normalizedEvent.type === 'orb_collected' ? 1 : 0,
      earned_coins: processing.coinCredit
    });
    processing.distanceRewardCoins = distanceReward.coins;
    processing.distanceMilestones = distanceReward.milestones;
    processing.distanceRewardTargetMeters = distanceReward.targetMeters;
    await connection.execute(
      'UPDATE mission_run_sessions SET last_sequence = ?, distance_meters = ?, last_event_at = NOW(), last_orb_distance_meters = IF(? = 1, ?, last_orb_distance_meters), last_orb_at = IF(? = 1, NOW(), last_orb_at) WHERE session_id = ? AND user_id = ?',
      [normalizedEvent.sequence, newDistance, normalizedEvent.type === 'orb_collected' ? 1 : 0, newDistance, normalizedEvent.type === 'orb_collected' ? 1 : 0, normalizedEvent.sessionId, userId]
    );
    var result = await finishResult(connection, userId, processing, false);
    result.nextSequence = normalizedEvent.sequence + 1;
    result.sessionDistanceMeters = newDistance;
    return result;
  });
  if (result.sessionUnavailable) throw serviceError(410, 'Bubble Run session has ended or expired.');
  return result;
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
    await updateStatistics(connection, userId, { run_attempts: 1 });
    return { sessionId: sessionId, nextSequence: 1 };
  });
}

async function endRunSession(userId, sessionId, requestedReason) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw serviceError(400, 'Run session identifier is invalid.');
  var endReason = ['defeat', 'exit', 'disconnect', 'timeout', 'server_restart'].includes(requestedReason) ? requestedReason : 'exit';
  return withTransaction(async function(connection) {
    return { ended: await finalizeRun(connection, userId, sessionId, endReason) };
  });
}

async function endActiveRunSessions(userId, requestedReason) {
  var endReason = ['defeat', 'exit', 'disconnect', 'timeout', 'server_restart'].includes(requestedReason) ? requestedReason : 'disconnect';
  return withTransaction(async function(connection) {
    var rows = (await connection.execute(
      'SELECT session_id AS sessionId FROM mission_run_sessions WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at FOR UPDATE',
      [userId]
    ))[0];
    var ended = 0;
    for (var row of rows) if (await finalizeRun(connection, userId, row.sessionId, endReason)) ended += 1;
    return { ended: ended };
  });
}

async function recoverActiveRunSessions() {
  return withTransaction(async function(connection) {
    var rows = (await connection.execute('SELECT session_id AS sessionId, user_id AS userId FROM mission_run_sessions WHERE ended_at IS NULL ORDER BY started_at FOR UPDATE'))[0];
    var ended = 0;
    for (var row of rows) if (await finalizeRun(connection, row.userId, row.sessionId, 'server_restart')) ended += 1;
    return { ended: ended };
  });
}

module.exports = {
  applyVerifiedEvent: applyVerifiedEvent,
  calculateDistanceReward: calculateDistanceReward,
  createRunSession: createRunSession,
  endRunSession: endRunSession,
  getMissions: getMissions,
  recordRunEvent: recordRunEvent,
  endActiveRunSessions: endActiveRunSessions,
  recoverActiveRunSessions: recoverActiveRunSessions
};