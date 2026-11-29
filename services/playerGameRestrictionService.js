var pool = require('../db');
var missionService = require('./missionService');

var USER_ID_PATTERN = /^[1-9]\d{0,19}$/;
var notifier = null;

function ModerationError(code, message, status) {
  this.name = 'ModerationError';
  this.code = code;
  this.message = message;
  this.status = status || 400;
  Error.captureStackTrace(this, ModerationError);
}
ModerationError.prototype = Object.create(Error.prototype);
ModerationError.prototype.constructor = ModerationError;

function notify(event) {
  if (typeof notifier !== 'function') return;
  try { notifier(event); } catch (error) { console.error('Game restriction notification error:', error.message); }
}

function setNotifier(callback) {
  notifier = typeof callback === 'function' ? callback : null;
}

async function getRestrictionStatus(userId) {
  if (!USER_ID_PATTERN.test(String(userId))) throw new ModerationError('INVALID_USER', 'Player selection is invalid.');
  var rows = (await pool.execute(
    'SELECT CAST(restriction.user_id AS CHAR) AS userId, users.username AS username, restriction.reason, restriction.started_at AS startedAt, restriction.expires_at AS expiresAt, restriction.revoked_at AS revokedAt FROM player_game_restrictions restriction JOIN users ON users.id = restriction.user_id WHERE restriction.user_id = ? LIMIT 1',
    [userId]
  ))[0];
  var row = rows[0];
  if (!row) return null;
  var status = row.revokedAt ? 'released' : new Date(row.expiresAt).getTime() <= Date.now() ? 'expired' : 'active';
  return {
    userId: String(row.userId),
    username: row.username,
    reason: row.reason,
    startedAt: row.startedAt instanceof Date ? row.startedAt.toISOString() : row.startedAt,
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : row.expiresAt,
    status: status
  };
}

async function getActiveRestriction(userId) {
  var status = await getRestrictionStatus(userId);
  return status && status.status === 'active' ? status : null;
}

async function listActiveRestrictions() {
  var rows = (await pool.execute(
    'SELECT CAST(restriction.user_id AS CHAR) AS userId, users.username AS username, restriction.reason, restriction.started_at AS startedAt, restriction.expires_at AS expiresAt FROM player_game_restrictions restriction JOIN users ON users.id = restriction.user_id WHERE restriction.revoked_at IS NULL AND restriction.expires_at > UTC_TIMESTAMP(3) ORDER BY restriction.expires_at'
  ))[0];
  return rows.map(function(row) {
    return {
      userId: String(row.userId),
      username: row.username,
      reason: row.reason,
      startedAt: row.startedAt instanceof Date ? row.startedAt.toISOString() : row.startedAt,
      expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : row.expiresAt,
      status: 'active'
    };
  });
}

async function restrictPlayer(adminId, userId, input) {
  adminId = String(adminId);
  userId = String(userId);
  input = input || {};
  var durationMinutes = Number(input.durationMinutes);
  var reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!USER_ID_PATTERN.test(adminId) || !USER_ID_PATTERN.test(userId) || adminId === userId ||
    !Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440 ||
    !reason || Array.from(reason).length > 200) {
    throw new ModerationError('INVALID_RESTRICTION', 'Restriction duration, player, or reason is invalid.');
  }
  var users = (await pool.execute('SELECT id FROM users WHERE id = ? AND is_active = 1', [userId]))[0];
  if (!users[0]) throw new ModerationError('PLAYER_NOT_FOUND', 'Player was not found.', 404);
  await pool.execute(
    'INSERT INTO player_game_restrictions (user_id, issued_by_user_id, reason, started_at, expires_at, revoked_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE), NULL) ON DUPLICATE KEY UPDATE issued_by_user_id = VALUES(issued_by_user_id), reason = VALUES(reason), started_at = VALUES(started_at), expires_at = VALUES(expires_at), revoked_at = NULL',
    [userId, adminId, reason, durationMinutes]
  );
  var status = await getRestrictionStatus(userId);
  notify({ type: 'restricted', userId: userId, restriction: status });
  await missionService.endActiveRunSessions(userId, 'timeout');
  return status;
}

async function releasePlayer(adminId, userId) {
  adminId = String(adminId);
  userId = String(userId);
  if (!USER_ID_PATTERN.test(adminId) || !USER_ID_PATTERN.test(userId) || adminId === userId) {
    throw new ModerationError('INVALID_USER', 'Player selection is invalid.');
  }
  var result = (await pool.execute(
    'UPDATE player_game_restrictions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)',
    [userId]
  ))[0];
  var status = await getRestrictionStatus(userId);
  if (result.affectedRows) notify({ type: 'released', userId: userId, restriction: status });
  return { ok: true, released: Boolean(result.affectedRows), restriction: status };
}

module.exports = {
  ModerationError: ModerationError,
  setNotifier: setNotifier,
  getRestrictionStatus: getRestrictionStatus,
  getActiveRestriction: getActiveRestriction,
  listActiveRestrictions: listActiveRestrictions,
  restrictPlayer: restrictPlayer,
  releasePlayer: releasePlayer
};