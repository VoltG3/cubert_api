var crypto = require('crypto');
var defaultPool = require('../db');

var USER_ID_PATTERN = /^[1-9]\d{0,19}$/;
var ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{3,24}$/;
var DEFAULT_SESSION_IDLE_MS = 2 * 60 * 60 * 1000;

function normalizedUserId(value) {
  var id = value === undefined || value === null ? '' : String(value);
  return USER_ID_PATTERN.test(id) ? id : null;
}

function normalizedRoomId(value) {
  return typeof value === 'string' && ROOM_ID_PATTERN.test(value) ? value : null;
}

function normalizeScore(row) {
  var frags = Number(row.frags) || 0;
  var deaths = Number(row.deaths) || 0;
  return {
    userId: String(row.userId),
    frags: frags,
    deaths: deaths,
    kdRatio: deaths ? frags / deaths : null
  };
}

function normalizePublicScore(row) {
  var score = normalizeScore(row);
  score.name = typeof row.name === 'string' ? row.name : '';
  score.color = typeof row.color === 'string' && /^#[0-9a-f]{6}$/i.test(row.color) ? row.color : '#00ffff';
  return score;
}

function createArenaSessionService(options) {
  options = options || {};
  var pool = options.pool || defaultPool;
  var now = options.now || Date.now;
  var idleTimeoutMs = Number.isSafeInteger(options.idleTimeoutMs) && options.idleTimeoutMs >= 60000
    ? options.idleTimeoutMs
    : DEFAULT_SESSION_IDLE_MS;
  var pendingSessions = new Map();
  var lastTouchBySession = new Map();

  async function withTransaction(callback) {
    var connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      var result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function startOrResume(roomId, userId) {
    var connection = await pool.getConnection();
    var lockName = `arena-session-${roomId}`;
    var locked = false;
    try {
      var lockRows = (await connection.execute('SELECT GET_LOCK(?, 5) AS acquired', [lockName]))[0];
      if (!lockRows[0] || Number(lockRows[0].acquired) !== 1) throw new Error('Arena session lock is unavailable.');
      locked = true;
      await connection.beginTransaction();
      var active = (await connection.execute(
        'SELECT session_id AS sessionId, started_at AS startedAt, TIMESTAMPDIFF(MICROSECOND, last_activity_at, CURRENT_TIMESTAMP(3)) / 1000 AS idleMs FROM arena_sessions WHERE active_room_id = ? FOR UPDATE',
        [roomId]
      ))[0][0];
      var sessionId = active && String(active.sessionId);
      var idleMs = active && Number(active.idleMs);
      if (!active || !Number.isFinite(idleMs) || idleMs >= idleTimeoutMs) {
        if (active) await connection.execute('UPDATE arena_sessions SET ended_at = CURRENT_TIMESTAMP(3) WHERE session_id = ?', [sessionId]);
        sessionId = crypto.randomUUID();
        await connection.execute(
          'INSERT INTO arena_sessions (session_id, room_id, started_at, last_activity_at) VALUES (?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))',
          [sessionId, roomId]
        );
      } else {
        await connection.execute('UPDATE arena_sessions SET last_activity_at = CURRENT_TIMESTAMP(3) WHERE session_id = ?', [sessionId]);
      }
      await connection.execute(
        'INSERT IGNORE INTO arena_session_statistics (session_id, user_id, frags, deaths) VALUES (?, ?, 0, 0)',
        [sessionId, userId]
      );
      var rows = (await connection.execute(
        'SELECT CAST(user_id AS CHAR) AS userId, frags, deaths FROM arena_session_statistics WHERE session_id = ? AND user_id = ?',
        [sessionId, userId]
      ))[0];
      var sessionScoreRows = (await connection.execute(
        'SELECT CAST(s.user_id AS CHAR) AS userId, s.frags, s.deaths, u.username AS name, p.player_color AS color FROM arena_session_statistics s JOIN users u ON u.id = s.user_id LEFT JOIN player_profiles p ON p.user_id = s.user_id WHERE s.session_id = ? ORDER BY s.frags DESC, s.deaths ASC, s.user_id ASC',
        [sessionId]
      ))[0];
      await connection.commit();
      return {
        sessionId: sessionId,
        score: normalizeScore(rows[0]),
        scores: sessionScoreRows.map(normalizePublicScore),
        sessionStartedAt: active && sessionId === String(active.sessionId) ? active.startedAt : now()
      };
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve original error */ }
      throw error;
    } finally {
      if (locked) {
        try { await connection.execute('SELECT RELEASE_LOCK(?)', [lockName]); } catch (error) {}
      }
      connection.release();
    }
  }

  function getOrStartSession(roomValue, userValue) {
    var roomId = normalizedRoomId(roomValue);
    var userId = normalizedUserId(userValue);
    if (!roomId || !userId) return Promise.reject(new Error('Arena room or player identity is invalid.'));
    var key = `${roomId}:${userId}`;
    if (pendingSessions.has(key)) return pendingSessions.get(key);
    var pending = startOrResume(roomId, userId).finally(function() { pendingSessions.delete(key); });
    pendingSessions.set(key, pending);
    return pending;
  }

  async function recordDefeat(input) {
    if (!input || typeof input !== 'object' || !/^[0-9a-f-]{36}$/i.test(String(input.eventId || '')) ||
      !/^[0-9a-f-]{36}$/i.test(String(input.sessionId || ''))) throw new Error('Arena score event is invalid.');
    var attackerId = normalizedUserId(input.attackerId);
    var victimId = normalizedUserId(input.victimId);
    if (!attackerId || !victimId || attackerId === victimId) throw new Error('Arena score participants are invalid.');
    return withTransaction(async function(connection) {
      var session = (await connection.execute('SELECT room_id AS roomId FROM arena_sessions WHERE session_id = ? AND ended_at IS NULL FOR UPDATE', [input.sessionId]))[0][0];
      if (!session) throw new Error('Arena session is no longer active.');
      var insert = (await connection.execute(
        'INSERT IGNORE INTO arena_combat_events (event_id, session_id, attacker_user_id, victim_user_id, event_type, created_at) VALUES (?, ?, ?, ?, \'player_defeat\', CURRENT_TIMESTAMP(3))',
        [input.eventId, input.sessionId, attackerId, victimId]
      ))[0];
      if (insert.affectedRows > 0) {
        await connection.execute(
          'INSERT IGNORE INTO arena_session_statistics (session_id, user_id, frags, deaths) VALUES (?, ?, 0, 0), (?, ?, 0, 0)',
          [input.sessionId, attackerId, input.sessionId, victimId]
        );
        await connection.execute('UPDATE arena_session_statistics SET frags = frags + 1 WHERE session_id = ? AND user_id = ?', [input.sessionId, attackerId]);
        await connection.execute('UPDATE arena_session_statistics SET deaths = deaths + 1 WHERE session_id = ? AND user_id = ?', [input.sessionId, victimId]);
      }
      await connection.execute('UPDATE arena_sessions SET last_activity_at = CURRENT_TIMESTAMP(3) WHERE session_id = ?', [input.sessionId]);
      var rows = (await connection.execute(
        'SELECT CAST(s.user_id AS CHAR) AS userId, s.frags, s.deaths, u.username AS name, p.player_color AS color FROM arena_session_statistics s JOIN users u ON u.id = s.user_id LEFT JOIN player_profiles p ON p.user_id = s.user_id WHERE s.session_id = ? AND s.user_id IN (?, ?)',
        [input.sessionId, attackerId, victimId]
      ))[0];
      return { duplicate: insert.affectedRows === 0, scores: rows.map(normalizePublicScore) };
    });
  }

  async function loadScores(sessionId) {
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return [];
    var rows = (await pool.execute(
      'SELECT CAST(s.user_id AS CHAR) AS userId, s.frags, s.deaths, u.username AS name, p.player_color AS color FROM arena_session_statistics s JOIN users u ON u.id = s.user_id LEFT JOIN player_profiles p ON p.user_id = s.user_id WHERE s.session_id = ? ORDER BY s.frags DESC, s.deaths ASC, s.user_id ASC',
      [sessionId]
    ))[0];
    return rows.map(normalizePublicScore);
  }

  async function touchSession(sessionId) {
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
    var currentTime = now();
    var lastTouch = lastTouchBySession.get(sessionId);
    if (Number.isFinite(lastTouch) && currentTime - lastTouch < 30000) return true;
    lastTouchBySession.set(sessionId, currentTime);
    if (lastTouchBySession.size > 256) lastTouchBySession.delete(lastTouchBySession.keys().next().value);
    try {
      var result = (await pool.execute('UPDATE arena_sessions SET last_activity_at = CURRENT_TIMESTAMP(3) WHERE session_id = ? AND ended_at IS NULL', [sessionId]))[0];
      return result.affectedRows > 0;
    } catch (error) {
      lastTouchBySession.delete(sessionId);
      throw error;
    }
  }

  return { getOrStartSession: getOrStartSession, recordDefeat: recordDefeat, loadScores: loadScores, touchSession: touchSession };
}

module.exports = { createArenaSessionService: createArenaSessionService, DEFAULT_SESSION_IDLE_MS: DEFAULT_SESSION_IDLE_MS };