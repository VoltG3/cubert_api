var express = require('express');
var rateLimit = require('express-rate-limit').rateLimit;
var authRouter = require('./auth');
var pool = require('../db');
var chatService = require('../services/chatService');
var chatPresence = require('../services/chatPresence');
var playerGameRestrictionService = require('../services/playerGameRestrictionService');
var router = express.Router();

var chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many chat requests. Please try again later.' } }
});

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Sign-in required.' } });
    req.user = session;
    next();
  } catch (error) {
    console.error('Chat session error:', error.message);
    res.status(500).json({ error: { code: 'SESSION_ERROR', message: 'Failed to verify the session.' } });
  }
});
router.use(chatLimiter);

function sendError(res, error) {
  if (error && error.status && error.code) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  console.error('Chat request error:', error && error.message);
  return res.status(500).json({ error: { code: 'CHAT_UNAVAILABLE', message: 'Chat is temporarily unavailable.' } });
}

router.get('/players', async function(req, res) {
  var query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (query.length > 64) return res.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Player search is too long.' } });
  try {
    var params = [req.user.id];
    var where = 'is_active = 1 AND id <> ?';
    if (query) {
      var escaped = query.replace(/[\\%_]/g, '\\$&');
      where += ' AND username LIKE ?';
      params.push('%' + escaped + '%');
    }
    var rows = (await pool.execute('SELECT CAST(id AS CHAR) AS userId, username AS displayName FROM users WHERE ' + where + ' ORDER BY username', params))[0];
    res.set('Cache-Control', 'no-store').json({ currentUserId: String(req.user.id), data: rows.map(function(row) {
      return { userId: String(row.userId), displayName: row.displayName, online: chatPresence.isOnline(row.userId) };
    }) });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/messages', async function(req, res) {
  try {
    var result = await chatService.getMessages(req.user.id, {
      channel: req.query.channel,
      recipientId: req.query.recipientId,
      beforeId: req.query.beforeId,
      limit: req.query.limit
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/unread', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json(await chatService.getUnread(req.user.id));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/restriction', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ data: await playerGameRestrictionService.getRestrictionStatus(req.user.id) });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/read', async function(req, res) {
  var body = req.body || {};
  if (Object.keys(body).some(function(key) { return !['channel', 'recipientId', 'messageId'].includes(key); })) {
    return res.status(400).json({ error: { code: 'INVALID_READ_STATE', message: 'Read state request is invalid.' } });
  }
  try {
    res.set('Cache-Control', 'no-store').json(await chatService.markRead(req.user.id, body));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/blocks', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ data: await chatService.getRelations(req.user.id, 'player_blocks', 'blocked_user_id') });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/blocks', async function(req, res) {
  var body = req.body || {};
  if (Object.keys(body).some(function(key) { return key !== 'userId'; })) return res.status(400).json({ error: { code: 'INVALID_USER', message: 'Player selection is invalid.' } });
  try {
    res.status(201).json(await chatService.setBlock(req.user.id, body.userId, true));
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/blocks/:userId', async function(req, res) {
  try {
    res.json(await chatService.setBlock(req.user.id, req.params.userId, false));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/mutes', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ data: await chatService.getRelations(req.user.id, 'player_mutes', 'muted_user_id') });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/mutes', async function(req, res) {
  var body = req.body || {};
  if (Object.keys(body).some(function(key) { return key !== 'userId'; })) return res.status(400).json({ error: { code: 'INVALID_USER', message: 'Player selection is invalid.' } });
  try {
    res.status(201).json(await chatService.setMute(req.user.id, body.userId, true));
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/mutes/:userId', async function(req, res) {
  try {
    res.json(await chatService.setMute(req.user.id, req.params.userId, false));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/reports', async function(req, res) {
  var body = req.body || {};
  if (Object.keys(body).some(function(key) { return !['messageId', 'reason'].includes(key); })) return res.status(400).json({ error: { code: 'INVALID_REPORT', message: 'Report details are invalid.' } });
  try {
    res.status(201).json(await chatService.reportMessage(req.user.id, body));
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;