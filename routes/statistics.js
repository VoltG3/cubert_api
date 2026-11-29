var express = require('express');
var authRouter = require('./auth');
var pool = require('../db');
var router = express.Router();

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Sign-in required.' } });
    req.user = session;
    next();
  } catch (error) {
    console.error('Statistics session error:', error.message);
    res.status(500).json({ error: { code: 'SESSION_ERROR', message: 'Failed to verify the session.' } });
  }
});

router.get('/comparison', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT CAST(u.id AS CHAR) AS userId, u.username AS displayName, COALESCE(s.total_run_distance_m, 0) AS totalRunDistanceM, COALESCE(s.earned_coins, 0) AS earnedDuckcoins, COALESCE(s.collected_orbs, 0) AS collectedOrbs, COALESCE(s.arena_hits, 0) AS confirmedArenaHits, COALESCE(s.frags, 0) AS frags, COALESCE(s.deaths, 0) AS deaths, COALESCE(s.run_attempts, 0) AS runAttempts, COALESCE(s.best_run_distance_m, 0) AS bestRunDistanceM, COALESCE(s.longest_survival_ms, 0) AS longestRunSurvivalMs, COALESCE(s.total_active_seconds, 0) AS totalActiveSeconds, COALESCE(s.longest_active_session_seconds, 0) AS longestActiveSessionSeconds, COALESCE(s.coins_spent, 0) AS coinsSpent, COALESCE(s.coins_sent, 0) AS coinsSent, COALESCE(s.coins_received, 0) AS coinsReceived FROM users u LEFT JOIN player_statistics s ON s.user_id = u.id WHERE u.is_active = 1 AND u.id <> ? ORDER BY u.username',
      [req.user.id]
    ))[0];
    res.set('Cache-Control', 'no-store').json({ data: rows.map(function(row) {
      var frags = Number(row.frags) || 0;
      var deaths = Number(row.deaths) || 0;
      return {
        userId: String(row.userId),
        displayName: row.displayName,
        totalRunDistanceM: Number(row.totalRunDistanceM) || 0,
        earnedDuckcoins: Number(row.earnedDuckcoins) || 0,
        collectedOrbs: Number(row.collectedOrbs) || 0,
        confirmedArenaHits: Number(row.confirmedArenaHits) || 0,
        frags: frags,
        deaths: deaths,
        kdRatio: deaths > 0 ? Number((frags / deaths).toFixed(2)) : frags,
        runAttempts: Number(row.runAttempts) || 0,
        bestRunDistanceM: Number(row.bestRunDistanceM) || 0,
        longestRunSurvivalMs: Number(row.longestRunSurvivalMs) || 0,
        totalActiveSeconds: Number(row.totalActiveSeconds) || 0,
        longestActiveSessionSeconds: Number(row.longestActiveSessionSeconds) || 0,
        coinsSpent: Number(row.coinsSpent) || 0,
        coinsSent: Number(row.coinsSent) || 0,
        coinsReceived: Number(row.coinsReceived) || 0
      };
    }) });
  } catch (error) {
    console.error('Statistics comparison error:', error.message);
    res.status(500).json({ error: { code: 'STATISTICS_UNAVAILABLE', message: 'Player comparison is temporarily unavailable.' } });
  }
});

router.get('/leaderboard', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT CAST(u.id AS CHAR) AS userId, u.username AS displayName, COALESCE(s.total_run_distance_m, 0) AS totalRunDistanceM, COALESCE(s.earned_coins, 0) AS earnedDuckcoins, COALESCE(s.collected_orbs, 0) AS collectedOrbs, COALESCE(s.arena_hits, 0) AS confirmedArenaHits, COALESCE(s.frags, 0) AS frags, COALESCE(s.deaths, 0) AS deaths, COALESCE(s.run_attempts, 0) AS runAttempts, COALESCE(s.best_run_distance_m, 0) AS bestRunDistanceM, COALESCE(s.longest_survival_ms, 0) AS longestRunSurvivalMs, COALESCE(s.total_active_seconds, 0) AS totalActiveSeconds, COALESCE(s.longest_active_session_seconds, 0) AS longestActiveSessionSeconds, COALESCE(s.coins_spent, 0) AS coinsSpent, COALESCE(s.coins_sent, 0) AS coinsSent, COALESCE(s.coins_received, 0) AS coinsReceived FROM users u LEFT JOIN player_statistics s ON s.user_id = u.id ORDER BY u.username'
    ))[0];
    res.set('Cache-Control', 'no-store').json({ data: rows.map(function(row) {
      var frags = Number(row.frags) || 0;
      var deaths = Number(row.deaths) || 0;
      return {
        userId: String(row.userId),
        displayName: row.displayName,
        totalRunDistanceM: Number(row.totalRunDistanceM) || 0,
        earnedDuckcoins: Number(row.earnedDuckcoins) || 0,
        collectedOrbs: Number(row.collectedOrbs) || 0,
        confirmedArenaHits: Number(row.confirmedArenaHits) || 0,
        frags: frags,
        deaths: deaths,
        kdRatio: deaths > 0 ? Number((frags / deaths).toFixed(2)) : frags,
        runAttempts: Number(row.runAttempts) || 0,
        bestRunDistanceM: Number(row.bestRunDistanceM) || 0,
        longestRunSurvivalMs: Number(row.longestRunSurvivalMs) || 0,
        totalActiveSeconds: Number(row.totalActiveSeconds) || 0,
        longestActiveSessionSeconds: Number(row.longestActiveSessionSeconds) || 0,
        coinsSpent: Number(row.coinsSpent) || 0,
        coinsSent: Number(row.coinsSent) || 0,
        coinsReceived: Number(row.coinsReceived) || 0
      };
    }) });
  } catch (error) {
    console.error('Leaderboard request error:', error.message);
    res.status(500).json({ error: { code: 'LEADERBOARD_UNAVAILABLE', message: 'Player rankings are temporarily unavailable.' } });
  }
});

router.get('/', async function(req, res) {
  try {
    await pool.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [req.user.id]);
    var rows = (await pool.execute(
      'SELECT total_run_distance_m AS totalRunDistanceM, earned_coins AS earnedDuckcoins, collected_orbs AS collectedOrbs, arena_hits AS confirmedArenaHits, frags, deaths, run_attempts AS runAttempts, best_run_distance_m AS bestRunDistanceM, longest_survival_ms AS longestRunSurvivalMs, total_active_seconds AS totalActiveSeconds, longest_active_session_seconds AS longestActiveSessionSeconds, coins_spent AS coinsSpent, coins_sent AS coinsSent, coins_received AS coinsReceived FROM player_statistics WHERE user_id = ?',
      [req.user.id]
    ))[0];
    if (!rows[0]) return res.status(404).json({ error: { code: 'STATISTICS_NOT_FOUND', message: 'Player statistics are unavailable.' } });
    var row = rows[0];
    var frags = Number(row.frags);
    var deaths = Number(row.deaths);
    res.set('Cache-Control', 'no-store').json({ data: {
      totalRunDistanceM: Number(row.totalRunDistanceM),
      earnedDuckcoins: Number(row.earnedDuckcoins),
      collectedOrbs: Number(row.collectedOrbs),
      confirmedArenaHits: Number(row.confirmedArenaHits),
      frags: frags,
      deaths: deaths,
      kdRatio: deaths > 0 ? Number((frags / deaths).toFixed(2)) : frags,
      runAttempts: Number(row.runAttempts),
      bestRunDistanceM: Number(row.bestRunDistanceM),
      longestRunSurvivalMs: Number(row.longestRunSurvivalMs),
      totalActiveSeconds: Number(row.totalActiveSeconds),
      longestActiveSessionSeconds: Number(row.longestActiveSessionSeconds),
      coinsSpent: Number(row.coinsSpent),
      coinsSent: Number(row.coinsSent),
      coinsReceived: Number(row.coinsReceived)
    } });
  } catch (error) {
    console.error('Statistics load error:', error.message);
    res.status(500).json({ error: { code: 'STATISTICS_UNAVAILABLE', message: 'Player statistics are temporarily unavailable.' } });
  }
});

module.exports = router;