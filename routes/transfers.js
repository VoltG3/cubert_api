var express = require('express');
var rateLimit = require('express-rate-limit').rateLimit;
var authRouter = require('./auth');
var transferService = require('../services/duckcoinTransferService');
var router = express.Router();
var writeRequests = new Map();

var requestLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many transfer requests. Please try again later.' } }
});

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Sign-in required.' } });
    req.user = session;
    next();
  } catch (error) {
    console.error('Transfer session error:', error.message);
    res.status(500).json({ error: { code: 'SESSION_ERROR', message: 'Failed to verify the session.' } });
  }
});
router.use(requestLimiter);

function sendError(res, error) {
  if (error && error.status && error.code) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  console.error('Duckcoin transfer error:', error && error.message);
  return res.status(500).json({ error: { code: 'TRANSFER_UNAVAILABLE', message: 'Duckcoin transfers are temporarily unavailable.' } });
}

function limitWrites(req, res, next) {
  var now = Date.now();
  var key = String(req.user.id);
  var recent = (writeRequests.get(key) || []).filter(function(time) { return now - time < 60000; });
  if (recent.length >= 12) {
    writeRequests.set(key, recent);
    return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Please wait before making another transfer request.' } });
  }
  recent.push(now);
  writeRequests.set(key, recent);
  next();
}

router.get('/', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ data: await transferService.getTransfers(req.user.id) });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/unread', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ unreadCount: await transferService.getUnreadCount(req.user.id) });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/read', limitWrites, async function(req, res) {
  if (Object.keys(req.body || {}).length) return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Request body must be empty.' } });
  try {
    res.set('Cache-Control', 'no-store').json(await transferService.markIncomingRead(req.user.id));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/', limitWrites, async function(req, res) {
  try {
    res.status(201).json(await transferService.createTransfer(req.user.id, req.body));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/:transferId/accept', limitWrites, async function(req, res) {
  if (Object.keys(req.body || {}).length) return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Request body must be empty.' } });
  try {
    res.json(await transferService.transitionTransfer(req.user.id, req.params.transferId, 'accept'));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/:transferId/decline', limitWrites, async function(req, res) {
  if (Object.keys(req.body || {}).length) return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Request body must be empty.' } });
  try {
    res.json(await transferService.transitionTransfer(req.user.id, req.params.transferId, 'decline'));
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;