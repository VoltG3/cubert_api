var crypto = require('crypto');
var defaultPool = require('../db');
var defaultAuth = require('../routes/auth');

var WARNING_MS = 5 * 60 * 1000;
var LOGOUT_MS = 10 * 60 * 1000;
var RECONNECT_GRACE_MS = 15 * 1000;
var CHECKPOINT_MS = 15 * 1000;

function accountRoom(userId) {
  return 'account:' + String(userId);
}

function parseTime(value, fallback) {
  if (value instanceof Date) return value.getTime();
  var parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function createGameSessionService(options) {
  options = options || {};
  var pool = options.pool || defaultPool;
  var auth = options.auth || defaultAuth;
  var now = options.now || Date.now;
  var sessionsByUser = new Map();
  var userBySocket = new Map();
  var activityQueues = new Map();
  var io = null;
  var timer = null;
  var ready = Promise.resolve();
  var maintenanceRunning = false;

  function emitToUser(userId, event, payload) {
    if (io) io.to(accountRoom(userId)).emit(event, payload);
  }

  async function withTransaction(callback) {
    var connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      var result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function recoverAbandonedSessions() {
    await withTransaction(async function(connection) {
      await connection.execute(
        'UPDATE player_statistics stats JOIN player_game_sessions game_session ON game_session.user_id = stats.user_id SET stats.longest_active_session_seconds = GREATEST(stats.longest_active_session_seconds, game_session.active_seconds) WHERE game_session.ended_at IS NULL'
      );
      await connection.execute(
        'UPDATE player_game_sessions SET ended_at = UTC_TIMESTAMP(3), reconnect_until = NULL, end_reason = \'server_restart\' WHERE ended_at IS NULL'
      );
    });
  }

  async function start(serviceIo) {
    io = serviceIo;
    ready = (async function() {
      await recoverAbandonedSessions();
      if (options.missionService && options.missionService.recoverActiveRunSessions) {
        await options.missionService.recoverActiveRunSessions();
      }
    })();
    ready.catch(function(error) {
      console.error('Game session recovery error:', error.message);
    });
    if (timer) clearInterval(timer);
    timer = setInterval(function() { maintain().catch(function(error) { console.error('Game session maintenance error:', error.message); }); }, 1000);
    if (timer.unref) timer.unref();
    return ready;
  }

  async function attach(userId, socketId) {
    await ready;
    userId = String(userId);
    var state = sessionsByUser.get(userId);
    if (state && state.finalizePromise) {
      var finalized = await state.finalizePromise;
      if (!finalized) throw new Error('The previous game session could not be finalized.');
      state = sessionsByUser.get(userId);
    }
    if (state) {
      var wasDisconnected = state.disconnectedAt !== null;
      if (wasDisconnected) await checkpoint(state, now());
      state.sockets.add(socketId);
      state.disconnectedAt = null;
      state.reconnectUntil = null;
      userBySocket.set(socketId, userId);
      await withTransaction(async function(connection) {
        await connection.execute('UPDATE player_game_sessions SET reconnect_until = NULL, last_activity_at = UTC_TIMESTAMP(3), last_checkpoint_at = UTC_TIMESTAMP(3) WHERE session_id = ? AND ended_at IS NULL', [state.sessionId]);
      });
      if (wasDisconnected) {
        state.lastActivityAt = now();
        state.lastCheckpointAt = state.lastActivityAt;
        state.lastCheckpointWriteAt = state.lastActivityAt;
        state.warningSent = false;
        emitToUser(userId, 'session:activity', { serverTime: state.lastActivityAt, deadline: state.lastActivityAt + LOGOUT_MS, reason: 'room_join' });
      } else {
        await recordActivity(userId, socketId, 'room_join', true);
      }
      return { sessionId: state.sessionId, resumed: true };
    }

    var created = await withTransaction(async function(connection) {
      await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
      var activeRows = (await connection.execute(
        'SELECT session_id AS sessionId, active_seconds AS activeSeconds, last_activity_at AS lastActivityAt, last_checkpoint_at AS lastCheckpointAt, reconnect_until AS reconnectUntil FROM player_game_sessions WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1 FOR UPDATE',
        [userId]
      ))[0];
      if (activeRows[0]) {
        var existing = activeRows[0];
        var reconnectDeadline = parseTime(existing.reconnectUntil, 0);
        if (!existing.reconnectUntil || reconnectDeadline >= now()) {
          return {
            sessionId: existing.sessionId,
            activeSeconds: Number(existing.activeSeconds),
            lastActivityAt: parseTime(existing.lastActivityAt, now()),
            lastCheckpointAt: parseTime(existing.lastCheckpointAt, now()),
            disconnectedAt: existing.reconnectUntil ? reconnectDeadline - RECONNECT_GRACE_MS : null,
            reconnectUntil: existing.reconnectUntil ? reconnectDeadline : null,
            resumed: true
          };
        }
        await connection.execute(
          'UPDATE player_game_sessions SET ended_at = UTC_TIMESTAMP(3), reconnect_until = NULL, end_reason = \'reconnect_timeout\' WHERE session_id = ? AND ended_at IS NULL',
          [existing.sessionId]
        );
        await connection.execute(
          'UPDATE player_statistics SET longest_active_session_seconds = GREATEST(longest_active_session_seconds, ?) WHERE user_id = ?',
          [Number(existing.activeSeconds), userId]
        );
      }
      var sessionId = crypto.randomUUID();
      await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [userId]);
      await connection.execute(
        'INSERT INTO player_game_sessions (session_id, user_id, started_at, last_activity_at, last_checkpoint_at, active_seconds) VALUES (?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 0)',
        [sessionId, userId]
      );
      return { sessionId: sessionId, activeSeconds: 0, lastActivityAt: now(), lastCheckpointAt: now(), resumed: false };
    });

    state = sessionsByUser.get(userId);
    if (!state) {
      state = {
        userId: userId,
        sessionId: created.sessionId,
        activeSeconds: created.activeSeconds,
        lastActivityAt: created.lastActivityAt,
        lastCheckpointAt: created.lastCheckpointAt,
        lastCheckpointWriteAt: now(),
        sockets: new Set(),
        disconnectedAt: created.disconnectedAt === undefined ? null : created.disconnectedAt,
        reconnectUntil: created.reconnectUntil === undefined ? null : created.reconnectUntil,
        warningSent: false
      };
      sessionsByUser.set(userId, state);
    }
    state.sockets.add(socketId);
    userBySocket.set(socketId, userId);
    await recordActivity(userId, socketId, 'room_join', true);
    return { sessionId: state.sessionId, resumed: created.resumed };
  }

  async function checkpoint(state, currentTime) {
    var nowMs = currentTime === undefined ? now() : currentTime;
    var inactiveLimit = state.lastActivityAt + WARNING_MS;
    var stopAt = state.disconnectedAt === null ? nowMs : Math.min(nowMs, state.disconnectedAt);
    var activeUntil = Math.min(stopAt, inactiveLimit);
    var elapsedSeconds = Math.max(0, Math.floor((activeUntil - state.lastCheckpointAt) / 1000));
    if (!elapsedSeconds) {
      state.lastCheckpointAt = nowMs;
      state.lastCheckpointWriteAt = nowMs;
      return 0;
    }
    await withTransaction(async function(connection) {
      await connection.execute(
        'UPDATE player_game_sessions SET active_seconds = active_seconds + ?, last_checkpoint_at = UTC_TIMESTAMP(3) WHERE session_id = ? AND ended_at IS NULL',
        [elapsedSeconds, state.sessionId]
      );
      await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [state.userId]);
      await connection.execute('UPDATE player_statistics SET total_active_seconds = total_active_seconds + ? WHERE user_id = ?', [elapsedSeconds, state.userId]);
    });
    state.lastCheckpointAt = nowMs;
    state.lastCheckpointWriteAt = nowMs;
    state.activeSeconds += elapsedSeconds;
    return elapsedSeconds;
  }

  async function recordActivityNow(userId, socketId, reason, force) {
    var key = String(userId);
    var state = sessionsByUser.get(key);
    if (!state || !state.sockets.has(socketId)) return { ok: false, code: 'NO_ACTIVE_GAME_SESSION' };
    if (state.finalizePromise) return { ok: false, code: 'SESSION_FINALIZING' };
    var currentTime = now();
    if (currentTime >= state.lastActivityAt + LOGOUT_MS) {
      await expire(state);
      return { ok: false, code: 'SESSION_EXPIRED' };
    }
    if (!force && currentTime - state.lastActivityAt < 1000) return { ok: true, unchanged: true };
    var wasWarning = state.warningSent;
    if (currentTime - state.lastCheckpointWriteAt >= CHECKPOINT_MS || wasWarning || force) {
      await checkpoint(state, currentTime);
    }
    state.lastActivityAt = currentTime;
    state.disconnectedAt = null;
    state.reconnectUntil = null;
    state.warningSent = false;
    if (wasWarning || force) {
      emitToUser(key, 'session:activity', { serverTime: currentTime, deadline: currentTime + LOGOUT_MS, reason: reason || 'activity' });
    }
    return { ok: true, deadline: currentTime + LOGOUT_MS };
  }

  function recordActivity(userId, socketId, reason, force) {
    var key = String(userId);
    var previous = activityQueues.get(key) || Promise.resolve();
    var next = previous.catch(function() {}).then(function() {
      return recordActivityNow(key, socketId, reason, force);
    });
    activityQueues.set(key, next);
    return next.finally(function() {
      if (activityQueues.get(key) === next) activityQueues.delete(key);
    });
  }

  async function finalize(state, endReason) {
    if (sessionsByUser.get(state.userId) !== state) return false;
    if (state.finalizePromise) return state.finalizePromise;
    state.finalizePromise = (async function() {
      try {
        if (options.missionService && typeof options.missionService.endActiveRunSessions === 'function') {
          var runEndReason = endReason === 'inactive_timeout' ? 'timeout' : endReason;
          await options.missionService.endActiveRunSessions(state.userId, runEndReason);
        }
        await checkpoint(state, now());
        await withTransaction(async function(connection) {
          var rows = (await connection.execute(
            'SELECT active_seconds AS activeSeconds FROM player_game_sessions WHERE session_id = ? AND ended_at IS NULL FOR UPDATE',
            [state.sessionId]
          ))[0];
          if (!rows[0]) return;
          await connection.execute(
            'UPDATE player_game_sessions SET ended_at = UTC_TIMESTAMP(3), reconnect_until = NULL, end_reason = ? WHERE session_id = ? AND ended_at IS NULL',
            [endReason, state.sessionId]
          );
          await connection.execute(
            'UPDATE player_statistics SET longest_active_session_seconds = GREATEST(longest_active_session_seconds, ?) WHERE user_id = ?',
            [Number(rows[0].activeSeconds), state.userId]
          );
        });
      } catch (error) {
        console.error('Game session finalization error:', error.message);
        state.finalizePromise = null;
        return false;
      }
      sessionsByUser.delete(state.userId);
      state.sockets.forEach(function(socketId) { userBySocket.delete(socketId); });
      state.sockets.clear();
      return true;
    })();
    return state.finalizePromise;
  }

  async function expire(state) {
    if (sessionsByUser.get(state.userId) !== state) return;
    emitToUser(state.userId, 'session:logout', { reason: 'inactive_timeout', serverTime: now() });
    var ended = await finalize(state, 'inactive_timeout');
    if (auth && typeof auth.invalidateUserSessions === 'function') await auth.invalidateUserSessions(state.userId);
  }

  async function detach(userId, socketId, endReason) {
    var key = String(userId);
    if (userBySocket.get(socketId) !== key) return { ok: true };
    userBySocket.delete(socketId);
    var state = sessionsByUser.get(key);
    if (!state) return { ok: true };
    state.sockets.delete(socketId);
    if (state.sockets.size) return { ok: true };
    if (endReason === 'exit' || endReason === 'logout') {
      return { ok: await finalize(state, endReason) };
    }
    var currentTime = now();
    await checkpoint(state, currentTime);
    state.disconnectedAt = currentTime;
    state.reconnectUntil = currentTime + RECONNECT_GRACE_MS;
    await pool.execute(
      'UPDATE player_game_sessions SET reconnect_until = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND) WHERE session_id = ? AND ended_at IS NULL',
      [RECONNECT_GRACE_MS * 1000, state.sessionId]
    );
    return { ok: true, reconnectUntil: state.reconnectUntil };
  }

  async function continuePlaying(userId, socketId) {
    return recordActivity(userId, socketId, 'continue_playing', true);
  }

  async function maintain() {
    if (maintenanceRunning) return;
    maintenanceRunning = true;
    try {
      var currentTime = now();
      for (var state of Array.from(sessionsByUser.values())) {
        if (state.sockets.size === 0) {
          if (state.reconnectUntil !== null && currentTime >= state.reconnectUntil) {
            await finalize(state, 'disconnect');
          }
          continue;
        }
        if (currentTime >= state.lastActivityAt + LOGOUT_MS) {
          await expire(state);
          continue;
        }
        if (currentTime >= state.lastActivityAt + WARNING_MS && !state.warningSent) {
          state.warningSent = true;
          emitToUser(state.userId, 'session:warning', {
            serverTime: currentTime,
            warningAt: state.lastActivityAt + WARNING_MS,
            deadline: state.lastActivityAt + LOGOUT_MS
          });
        }
        if (currentTime - state.lastCheckpointWriteAt >= CHECKPOINT_MS) await checkpoint(state, currentTime);
      }
    } finally {
      maintenanceRunning = false;
    }
  }

  async function shutdown() {
    if (timer) clearInterval(timer);
    timer = null;
    for (var state of Array.from(sessionsByUser.values())) await finalize(state, 'server_restart');
  }

  function ownsSocket(socketId) {
    return userBySocket.has(socketId);
  }

  return {
    start: start,
    attach: attach,
    detach: detach,
    recordActivity: recordActivity,
    continuePlaying: continuePlaying,
    maintain: maintain,
    shutdown: shutdown,
    ownsSocket: ownsSocket,
    constants: { warningMs: WARNING_MS, logoutMs: LOGOUT_MS, reconnectGraceMs: RECONNECT_GRACE_MS }
  };
}

module.exports = { createGameSessionService: createGameSessionService };