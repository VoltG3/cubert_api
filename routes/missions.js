var express = require('express');
var rateLimit = require('express-rate-limit').rateLimit;
var authRouter = require('./auth');
var missionService = require('../services/missionService');
var playerGameRestrictionService = require('../services/playerGameRestrictionService');
var router = express.Router();

var eventLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many mission events. Please try again later.' }
});

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: 'Sign-in required.' });
    req.user = session;
    if (req.method !== 'GET' && !/^\/run-sessions\/[a-zA-Z0-9-]+\/end$/.test(req.path)) {
      var restriction = await playerGameRestrictionService.getActiveRestriction(session.id);
      if (restriction) return res.status(403).json({ error: { code: 'GAME_RESTRICTED', message: 'Game access is temporarily restricted.', restriction: restriction } });
    }
    next();
  } catch (error) {
    console.error('Mission session error:', error.message);
    res.status(500).json({ error: 'Failed to verify the session.' });
  }
});

router.get('/', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json(await missionService.getMissions(req.user.id));
  } catch (error) {
    console.error('Mission load error:', error.message);
    res.status(500).json({ error: 'Failed to load missions.' });
  }
});

router.post('/run-sessions', eventLimiter, async function(req, res) {
  try {
    res.status(201).json(await missionService.createRunSession(req.user.id, req.body && req.body.sessionId));
  } catch (error) {
    console.error('Run session error:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to start Bubble Run session.' });
  }
});

router.post('/run-sessions/:sessionId/end', eventLimiter, async function(req, res) {
  try {
    res.json(await missionService.endRunSession(req.user.id, req.params.sessionId));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to end Bubble Run session.' });
  }
});

router.post('/events', eventLimiter, async function(req, res) {
  var body = req.body || {};
  var forbidden = ['userId', 'coins', 'rewardCoins', 'missionKey', 'targetValue', 'delta'];
  if (forbidden.some(function(key) { return Object.prototype.hasOwnProperty.call(body, key); })) {
    return res.status(400).json({ error: 'Mission rewards and progress increments are server-managed.' });
  }
  var allowed = ['type', 'eventId', 'sessionId', 'sequence', 'distanceMeters', 'pickupId'];
  if (Object.keys(body).some(function(key) { return !allowed.includes(key); }) || (body.type === 'run_distance_m' && body.pickupId !== undefined)) {
    return res.status(400).json({ error: 'Mission event contains unsupported fields.' });
  }
  if (!['run_distance_m', 'orb_collected'].includes(body.type) || typeof body.eventId !== 'string' || typeof body.sessionId !== 'string' || !Number.isSafeInteger(body.sequence) || !Number.isSafeInteger(body.distanceMeters)) {
    return res.status(400).json({ error: 'Mission event is invalid.' });
  }
  try {
    var result = await missionService.recordRunEvent(req.user.id, {
      eventId: body.eventId,
      type: body.type,
      sessionId: body.sessionId,
      sequence: body.sequence,
      distanceMeters: body.distanceMeters,
      pickupId: body.pickupId
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    if (!error.status || error.status >= 500) console.error('Mission event error:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to record mission event.' });
  }
});

module.exports = router;