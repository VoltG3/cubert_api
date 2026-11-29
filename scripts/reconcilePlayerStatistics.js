var pool = require('../db');

async function reconcilePlayerStatistics() {
  var connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    var activeRuns = (await connection.execute('SELECT COUNT(*) AS count FROM mission_run_sessions WHERE ended_at IS NULL'))[0][0];
    var activeSessions = (await connection.execute('SELECT COUNT(*) AS count FROM player_game_sessions WHERE ended_at IS NULL'))[0][0];
    if (Number(activeRuns.count) || Number(activeSessions.count)) {
      throw new Error('Statistics reconciliation requires no active run or game sessions.');
    }

    await connection.execute('INSERT IGNORE INTO player_statistics (user_id) SELECT id FROM users');
    var update = (await connection.execute(
      'UPDATE player_statistics stats ' +
      'LEFT JOIN (SELECT user_id, COUNT(*) AS attempts, SUM(distance_meters) AS distance_m, MAX(distance_meters) AS best_distance_m, MAX(CASE WHEN ended_at IS NULL THEN 0 ELSE GREATEST(0, TIMESTAMPDIFF(MICROSECOND, started_at, ended_at) DIV 1000) END) AS longest_survival_ms, SUM(FLOOR(distance_meters / 300) * 10) AS distance_coins FROM mission_run_sessions GROUP BY user_id) runs ON runs.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT user_id, SUM(reward_coins) AS mission_coins FROM mission_reward_history GROUP BY user_id) rewards ON rewards.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT user_id, COUNT(*) AS orb_count FROM mission_event_receipts WHERE event_type = \'orb_collected\' GROUP BY user_id) orbs ON orbs.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT user_id, SUM(event_type = \'arena_hit_confirmed\') AS hits, SUM(event_type = \'arena_player_defeated\') AS frags, SUM(event_type = \'arena_player_death\') AS deaths FROM mission_event_receipts WHERE event_type IN (\'arena_hit_confirmed\', \'arena_player_defeated\', \'arena_player_death\') GROUP BY user_id) arena ON arena.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT user_id, SUM(active_seconds) AS total_active_seconds, MAX(active_seconds) AS longest_active_session_seconds FROM player_game_sessions GROUP BY user_id) sessions ON sessions.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT sender_user_id AS user_id, SUM(amount) AS coins_sent FROM duckcoin_transfers WHERE status = \'accepted\' GROUP BY sender_user_id) sent ON sent.user_id = stats.user_id ' +
      'LEFT JOIN (SELECT recipient_user_id AS user_id, SUM(amount) AS coins_received FROM duckcoin_transfers WHERE status = \'accepted\' GROUP BY recipient_user_id) received ON received.user_id = stats.user_id ' +
      'SET stats.run_attempts = COALESCE(runs.attempts, 0), ' +
      'stats.total_run_distance_m = COALESCE(runs.distance_m, 0), ' +
      'stats.best_run_distance_m = COALESCE(runs.best_distance_m, 0), ' +
      'stats.longest_survival_ms = COALESCE(runs.longest_survival_ms, 0), ' +
      'stats.earned_coins = COALESCE(rewards.mission_coins, 0) + COALESCE(runs.distance_coins, 0) + COALESCE(orbs.orb_count, 0), ' +
      'stats.collected_orbs = COALESCE(orbs.orb_count, 0), ' +
      'stats.arena_hits = COALESCE(arena.hits, 0), ' +
      'stats.frags = COALESCE(arena.frags, 0), ' +
      'stats.deaths = COALESCE(arena.deaths, 0), ' +
      'stats.total_active_seconds = COALESCE(sessions.total_active_seconds, 0), ' +
      'stats.longest_active_session_seconds = COALESCE(sessions.longest_active_session_seconds, 0), ' +
      'stats.coins_sent = COALESCE(sent.coins_sent, 0), ' +
      'stats.coins_received = COALESCE(received.coins_received, 0)'
    ))[0];
    var totals = (await connection.execute(
      'SELECT COUNT(*) AS playerRows, COALESCE(SUM(run_attempts), 0) AS runAttempts, COALESCE(SUM(total_run_distance_m), 0) AS runDistanceM, COALESCE(SUM(earned_coins), 0) AS earnedCoins, COALESCE(SUM(collected_orbs), 0) AS collectedOrbs, COALESCE(SUM(arena_hits), 0) AS arenaHits, COALESCE(SUM(frags), 0) AS frags, COALESCE(SUM(deaths), 0) AS deaths FROM player_statistics'
    ))[0][0];
    await connection.commit();
    return { updatedRows: update.affectedRows, totals: totals };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

reconcilePlayerStatistics().then(function(result) {
  console.log(JSON.stringify(result, null, 2));
}).catch(function(error) {
  console.error(error.message);
  process.exitCode = 1;
}).finally(function() {
  return pool.end();
});