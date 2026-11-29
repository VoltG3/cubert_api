var express = require('express');
var pool = require('../db');
var authRouter = require('./auth');
var playerGameRestrictionService = require('../services/playerGameRestrictionService');
var router = express.Router();

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Sign-in required.' } });
    var rows = (await pool.execute('SELECT user_role FROM users WHERE id = ? AND is_active = 1', [session.id]))[0];
    if (!rows[0]) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Sign-in required.' } });
    if (rows[0].user_role !== 'admin') return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Administrator access is required.' } });
    req.user = session;
    next();
  } catch (error) {
    console.error('Chat report authorization error:', error.message);
    res.status(500).json({ error: { code: 'AUTHORIZATION_ERROR', message: 'Could not verify administrator access.' } });
  }
});

router.get('/reports', async function(_req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT report.id AS reportId, CAST(report.message_id AS CHAR) AS messageId, CAST(report.reporter_user_id AS CHAR) AS reporterId, reporter.username AS reporterName, report.reason, report.status, report.created_at AS createdAt, message.channel, message.body, CAST(message.sender_user_id AS CHAR) AS senderId, sender.username AS senderName, CAST(message.recipient_user_id AS CHAR) AS recipientId, recipient.username AS recipientName FROM chat_reports report JOIN users reporter ON reporter.id = report.reporter_user_id JOIN chat_messages message ON message.id = report.message_id JOIN users sender ON sender.id = message.sender_user_id LEFT JOIN users recipient ON recipient.id = message.recipient_user_id WHERE report.status = \'pending\' ORDER BY report.created_at LIMIT 100'
    ))[0];
    res.set('Cache-Control', 'no-store').json({ data: rows });
  } catch (error) {
    console.error('Chat report queue error:', error.message);
    res.status(500).json({ error: { code: 'REPORTS_UNAVAILABLE', message: 'Chat reports are temporarily unavailable.' } });
  }
});

router.get('/restrictions', async function(_req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ data: await playerGameRestrictionService.listActiveRestrictions() });
  } catch (error) {
    console.error('Game restriction queue error:', error.message);
    res.status(500).json({ error: { code: 'RESTRICTIONS_UNAVAILABLE', message: 'Game restrictions are temporarily unavailable.' } });
  }
});

router.post('/restrictions/:userId', async function(req, res) {
  var body = req.body || {};
  if (!/^[1-9]\d{0,19}$/.test(req.params.userId) || Object.keys(body).some(function(key) { return !['durationMinutes', 'reason'].includes(key); })) {
    return res.status(400).json({ error: { code: 'INVALID_RESTRICTION', message: 'Restriction details are invalid.' } });
  }
  try {
    var restriction = await playerGameRestrictionService.restrictPlayer(req.user.id, req.params.userId, body);
    res.status(201).json({ ok: true, data: restriction });
  } catch (error) {
    if (error && error.status && error.code) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Game restriction error:', error && error.message);
    res.status(500).json({ error: { code: 'RESTRICTION_FAILED', message: 'Game restriction could not be applied.' } });
  }
});

router.delete('/restrictions/:userId', async function(req, res) {
  if (!/^[1-9]\d{0,19}$/.test(req.params.userId)) return res.status(400).json({ error: { code: 'INVALID_USER', message: 'Player selection is invalid.' } });
  try {
    res.json(await playerGameRestrictionService.releasePlayer(req.user.id, req.params.userId));
  } catch (error) {
    if (error && error.status && error.code) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Game restriction release error:', error && error.message);
    res.status(500).json({ error: { code: 'RESTRICTION_RELEASE_FAILED', message: 'Game restriction could not be lifted.' } });
  }
});

router.put('/reports/:reportId', async function(req, res) {
  var reportId = req.params.reportId;
  var status = req.body && req.body.status;
  if (!/^[1-9]\d{0,19}$/.test(reportId) || !['reviewed', 'dismissed'].includes(status) || Object.keys(req.body || {}).some(function(key) { return key !== 'status'; })) {
    return res.status(400).json({ error: { code: 'INVALID_REPORT_STATUS', message: 'Report review status is invalid.' } });
  }
  var connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    var rows = (await connection.execute('SELECT id FROM chat_reports WHERE id = ? AND status = \'pending\' FOR UPDATE', [reportId]))[0];
    if (!rows[0]) {
      await connection.rollback();
      return res.status(404).json({ error: { code: 'REPORT_NOT_FOUND', message: 'Pending report was not found.' } });
    }
    await connection.execute('UPDATE chat_reports SET status = ?, reviewed_by_user_id = ?, reviewed_at = UTC_TIMESTAMP(3) WHERE id = ?', [status, req.user.id, reportId]);
    await connection.commit();
    res.json({ ok: true, reportId: String(reportId), status: status });
  } catch (error) {
    if (connection) await connection.rollback().catch(function() {});
    console.error('Chat report review error:', error.message);
    res.status(500).json({ error: { code: 'REPORT_REVIEW_FAILED', message: 'Report review could not be saved.' } });
  } finally {
    if (connection) connection.release();
  }
});

module.exports = router;