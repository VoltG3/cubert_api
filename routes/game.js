var express = require('express');
var pool = require('../db');
var authRouter = require('./auth');
var router = express.Router();

function jsonValue(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return undefined;
  if (Object.getPrototypeOf(value) !== Object.prototype && !Array.isArray(value)) return undefined;
  try {
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 16384) return undefined;
  } catch (error) {
    return undefined;
  }
  return value;
}

async function ensureProgress(userId) {
  await pool.execute(
    'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
    [userId]
  );
  var rows = (await pool.execute('SELECT user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions, updated_at FROM player_progress WHERE user_id = ?', [userId]))[0];
  return rows[0];
}

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: 'Sign-in required.' });
    req.user = session;
    next();
  } catch (error) {
    console.error('Game session error:', error.message);
    res.status(500).json({ error: 'Failed to verify the session.' });
  }
});

router.get('/progress', async function(req, res) {
  try {
    var progress = await ensureProgress(req.user.id);
    res.set('Cache-Control', 'no-store').json(progress);
  } catch (error) {
    console.error('Progress load error:', error.message);
    res.status(500).json({ error: 'Failed to load game progress.' });
  }
});

router.put('/progress', async function(req, res) {
  var body = req.body || {};
  var updates = {};
  if (Object.prototype.hasOwnProperty.call(body, 'coins')) {
    if (!Number.isSafeInteger(body.coins) || body.coins < 0) return res.status(400).json({ error: 'Coin count is invalid.' });
    updates.coins = body.coins;
  }
  [
    ['player_inventory', 'player_inventory'],
    ['player_equpement', 'player_equpement'],
    ['player_missions', 'player_missions']
  ].forEach(function(field) {
    if (!Object.prototype.hasOwnProperty.call(body, field[0])) return;
    var value = jsonValue(body[field[0]]);
    if (value === undefined) updates.invalid = true;
    else updates[field[1]] = JSON.stringify(value);
  });
  if (updates.invalid || !Object.keys(updates).length) return res.status(400).json({ error: 'Progress data is invalid.' });
  try {
    await ensureProgress(req.user.id);
    var assignments = Object.keys(updates).filter(function(key) { return key !== 'invalid'; }).map(function(key) {
      return key === 'coins' ? 'coins = ?' : key + ' = CAST(? AS JSON)';
    });
    var values = Object.keys(updates).filter(function(key) { return key !== 'invalid'; }).map(function(key) { return updates[key]; });
    values.push(req.user.id);
    await pool.execute('UPDATE player_progress SET ' + assignments.join(', ') + ' WHERE user_id = ?', values);
    res.set('Cache-Control', 'no-store').json(await ensureProgress(req.user.id));
  } catch (error) {
    console.error('Progress save error:', error.message);
    res.status(500).json({ error: 'Failed to save game progress.' });
  }
});

module.exports = router;