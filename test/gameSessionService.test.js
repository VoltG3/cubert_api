var test = require('node:test');
var assert = require('node:assert/strict');
var { createGameSessionService } = require('../services/gameSessionService');

function makeSessionDatabase(now) {
  var sessions = new Map();
  var statistics = new Map();

  async function execute(sql, params) {
    if (sql.includes('UPDATE player_statistics stats JOIN player_game_sessions')) {
      sessions.forEach(function(session) {
        if (session.endedAt === null) {
          var stats = statistics.get(session.userId) || { totalActiveSeconds: 0, longestActiveSessionSeconds: 0 };
          stats.longestActiveSessionSeconds = Math.max(stats.longestActiveSessionSeconds, session.activeSeconds);
          statistics.set(session.userId, stats);
        }
      });
      return [{ affectedRows: 0 }];
    }
    if (sql.includes('UPDATE player_game_sessions SET ended_at') && !params) {
      sessions.forEach(function(session) {
        if (session.endedAt === null) { session.endedAt = now(); session.endReason = 'server_restart'; }
      });
      return [{ affectedRows: 0 }];
    }
    if (sql.startsWith('SELECT id FROM users WHERE id = ? FOR UPDATE')) return [[{ id: String(params[0]) }]];
    if (sql.includes('FROM player_game_sessions WHERE user_id = ? AND ended_at IS NULL')) {
      var active = Array.from(sessions.values()).filter(session => session.userId === String(params[0]) && session.endedAt === null).sort((a, b) => b.startedAt - a.startedAt)[0];
      return [[active ? {
        sessionId: active.sessionId,
        activeSeconds: active.activeSeconds,
        lastActivityAt: new Date(active.lastActivityAt),
        lastCheckpointAt: new Date(active.lastCheckpointAt),
        reconnectUntil: active.reconnectUntil === null ? null : new Date(active.reconnectUntil)
      } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('INSERT INTO player_game_sessions')) {
      var session = {
        sessionId: params[0],
        userId: String(params[1]),
        startedAt: now(),
        lastActivityAt: now(),
        lastCheckpointAt: now(),
        activeSeconds: 0,
        reconnectUntil: null,
        endedAt: null,
        endReason: null
      };
      sessions.set(session.sessionId, session);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE player_game_sessions SET reconnect_until = NULL')) {
      var connectedSession = Array.from(sessions.values()).find(item => item.sessionId === params[0]);
      if (connectedSession) {
        connectedSession.reconnectUntil = null;
        connectedSession.lastActivityAt = now();
        connectedSession.lastCheckpointAt = now();
      }
      return [{ affectedRows: connectedSession ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE player_game_sessions SET active_seconds = active_seconds +')) {
      var checkpointed = Array.from(sessions.values()).find(item => item.sessionId === params[1]);
      if (checkpointed && checkpointed.endedAt === null) {
        checkpointed.activeSeconds += Number(params[0]);
        checkpointed.lastCheckpointAt = now();
      }
      return [{ affectedRows: checkpointed ? 1 : 0 }];
    }
    if (sql.includes('INSERT IGNORE INTO player_statistics')) {
      if (!statistics.has(String(params[0]))) statistics.set(String(params[0]), { totalActiveSeconds: 0, longestActiveSessionSeconds: 0 });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE player_statistics SET total_active_seconds')) {
      var activeStats = statistics.get(String(params[1]));
      activeStats.totalActiveSeconds += Number(params[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT active_seconds AS activeSeconds')) {
      var selected = sessions.get(String(params[0]));
      return [[selected && selected.endedAt === null ? { activeSeconds: selected.activeSeconds } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('UPDATE player_game_sessions SET ended_at = UTC_TIMESTAMP')) {
      var endedSession = sessions.get(String(params[1]));
      if (endedSession && endedSession.endedAt === null) {
        endedSession.endedAt = now();
        endedSession.endReason = params[0];
        endedSession.reconnectUntil = null;
      }
      return [{ affectedRows: endedSession ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE player_statistics SET longest_active_session_seconds')) {
      var longestStats = statistics.get(String(params[1]));
      if (longestStats) longestStats.longestActiveSessionSeconds = Math.max(longestStats.longestActiveSessionSeconds, Number(params[0]));
      return [{ affectedRows: longestStats ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE player_game_sessions SET reconnect_until = DATE_ADD')) {
      var disconnected = sessions.get(String(params[1]));
      if (disconnected) disconnected.reconnectUntil = now() + Number(params[0]) / 1000;
      return [{ affectedRows: disconnected ? 1 : 0 }];
    }
    return [[]];
  }

  function getConnection() {
    return {
      beginTransaction: async function() {},
      commit: async function() {},
      rollback: async function() {},
      release: function() {},
      execute: execute
    };
  }

  return { execute: execute, getConnection: async function() { return getConnection(); }, sessions: sessions, statistics: statistics };
}

test('session warning, Continue Playing and logout use server time across account sockets', async function() {
  var currentTime = 1800000000000;
  var database = makeSessionDatabase(function() { return currentTime; });
  var events = [];
  var invalidated = [];
  var missionEvents = [];
  var service = createGameSessionService({
    pool: database,
    now: function() { return currentTime; },
    auth: { invalidateUserSessions: async function(userId) { invalidated.push(String(userId)); } },
    missionService: {
      recoverActiveRunSessions: async function() {},
      endActiveRunSessions: async function(userId, reason) { missionEvents.push({ userId: String(userId), reason: reason }); }
    }
  });
  const io = { to: room => ({ emit: (event, payload) => events.push({ room, event, payload }) }) };
  try {
    await service.start(io);
    const first = await service.attach('7', 'tab-a');
    const second = await service.attach('7', 'tab-b');
    assert.equal(first.sessionId, second.sessionId);
    assert.equal(database.sessions.size, 1);
    assert.equal(service.ownsSocket('tab-a'), true);

    currentTime += service.constants.warningMs;
    await service.maintain();
    assert.equal(events.filter(item => item.event === 'session:warning').length, 1);
    assert.equal(database.statistics.get('7').totalActiveSeconds, 300);

    currentTime += 1000;
    const continued = await service.continuePlaying('7', 'tab-a');
    assert.equal(continued.ok, true);
    assert.equal(events.filter(item => item.event === 'session:activity').length, 3);

    currentTime += service.constants.logoutMs;
    await service.maintain();
    assert.equal(events.filter(item => item.event === 'session:logout').length, 1);
    assert.deepEqual(invalidated, ['7']);
    assert.equal(database.statistics.get('7').totalActiveSeconds, 600);
    assert.equal(database.statistics.get('7').longestActiveSessionSeconds, 600);
    assert.equal(Array.from(database.sessions.values())[0].endReason, 'inactive_timeout');
    assert.deepEqual(missionEvents, [{ userId: '7', reason: 'timeout' }]);
  } finally {
    await service.shutdown();
  }
});

test('last socket disconnect stops active time and a reconnect within grace resumes the same session', async function() {
  var currentTime = 1800000000000;
  var database = makeSessionDatabase(function() { return currentTime; });
  var service = createGameSessionService({ pool: database, now: function() { return currentTime; } });
  try {
    await service.start({ to: function() { return { emit: function() {} }; } });
    var started = await service.attach('9', 'tab-a');
    await service.attach('9', 'tab-b');
    await service.detach('9', 'tab-a', 'disconnect');
    assert.equal(database.sessions.size, 1);
    await service.detach('9', 'tab-b', 'disconnect');
    var row = database.sessions.get(started.sessionId);
    var checkpointedSeconds = row.activeSeconds;
    currentTime += 10 * 1000;
    await service.maintain();
    assert.equal(row.activeSeconds, checkpointedSeconds);
    var resumed = await service.attach('9', 'tab-c');
    assert.equal(resumed.sessionId, started.sessionId);
    assert.equal(row.endedAt, null);
    await service.detach('9', 'tab-c', 'exit');
    assert.equal(row.endReason, 'exit');
    assert.equal(database.sessions.size, 1);
  } finally {
    await service.shutdown();
  }
});

test('startup recovery closes persisted active sessions without counting downtime', async function() {
  var currentTime = 1800000000000;
  var database = makeSessionDatabase(function() { return currentTime; });
  database.sessions.set('persisted-session', {
    sessionId: 'persisted-session', userId: '11', startedAt: currentTime - 300000,
    lastActivityAt: currentTime - 20000, lastCheckpointAt: currentTime - 15000,
    activeSeconds: 240, reconnectUntil: null, endedAt: null, endReason: null
  });
  database.statistics.set('11', { totalActiveSeconds: 240, longestActiveSessionSeconds: 0 });
  var service = createGameSessionService({ pool: database, now: function() { return currentTime; } });
  try {
    await service.start({ to: function() { return { emit: function() {} }; } });
    assert.equal(database.sessions.get('persisted-session').endReason, 'server_restart');
    assert.equal(database.sessions.get('persisted-session').activeSeconds, 240);
    assert.equal(database.statistics.get('11').longestActiveSessionSeconds, 240);
  } finally {
    await service.shutdown();
  }
});