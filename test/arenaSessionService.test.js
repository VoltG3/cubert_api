var test = require('node:test');
var assert = require('node:assert/strict');
var { createArenaSessionService } = require('../services/arenaSessionService');

function makePool(clock) {
  var sessions = new Map();
  var activeRooms = new Map();
  var scores = new Map();
  var events = new Set();
  var touchCalls = 0;

  function scoreKey(sessionId, userId) { return sessionId + ':' + userId; }
  function scoreRows(sessionId, userIds) {
    return Array.from(scores.entries()).filter(function(entry) {
      var parts = entry[0].split(':');
      return parts[0] === sessionId && (!userIds || userIds.includes(parts[1]));
    }).map(function(entry) {
      return { userId: entry[0].slice(sessionId.length + 1), frags: entry[1].frags, deaths: entry[1].deaths };
    });
  }

  function createConnection() {
    return {
      beginTransaction: async function() {},
      commit: async function() {},
      rollback: async function() {},
      release: function() {},
      execute: async function(sql, params) {
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }], []];
        if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }], []];
        if (sql.includes('FROM arena_sessions WHERE active_room_id')) {
          var sessionId = activeRooms.get(params[0]);
          var session = sessionId && sessions.get(sessionId);
          return [[session ? { sessionId: session.id, startedAt: new Date(session.startedAt), idleMs: clock.value - session.lastActivityAt } : undefined].filter(Boolean), []];
        }
        if (sql.includes('UPDATE arena_sessions SET ended_at')) {
          var ended = sessions.get(params[0]);
          if (ended) { ended.endedAt = clock.value; activeRooms.delete(ended.roomId); }
          return [{ affectedRows: ended ? 1 : 0 }, []];
        }
        if (sql.includes('INSERT INTO arena_sessions')) {
          var created = { id: params[0], roomId: params[1], startedAt: clock.value, lastActivityAt: clock.value, endedAt: null };
          sessions.set(created.id, created);
          activeRooms.set(created.roomId, created.id);
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('UPDATE arena_sessions SET last_activity_at')) {
          var active = sessions.get(params[0]);
          if (active) active.lastActivityAt = clock.value;
          return [{ affectedRows: active ? 1 : 0 }, []];
        }
        if (sql.includes('INSERT IGNORE INTO arena_session_statistics')) {
          var userIds = params.length > 2 ? [String(params[1]), String(params[3])] : [String(params[1])];
          userIds.forEach(function(userId) {
            var key = scoreKey(params[0], userId);
            if (!scores.has(key)) scores.set(key, { userId: userId, frags: 0, deaths: 0 });
          });
          return [{ affectedRows: userIds.length }, []];
        }
        if (sql.includes('SELECT CAST(user_id AS CHAR) AS userId') && sql.includes('AND user_id = ?')) {
          return [[scores.get(scoreKey(params[0], String(params[1])))], []];
        }
        if (sql.includes('ORDER BY s.frags DESC')) return [scoreRows(params[0]), []];
        if (sql.includes('SELECT room_id AS roomId FROM arena_sessions')) {
          var recordSession = sessions.get(params[0]);
          return [[recordSession && !recordSession.endedAt ? { roomId: recordSession.roomId } : undefined].filter(Boolean), []];
        }
        if (sql.includes('INSERT IGNORE INTO arena_combat_events')) {
          if (events.has(params[0])) return [{ affectedRows: 0 }, []];
          events.add(params[0]);
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('UPDATE arena_session_statistics SET frags')) {
          var attackerScore = scores.get(scoreKey(params[0], String(params[1])));
          attackerScore.frags += 1;
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('UPDATE arena_session_statistics SET deaths')) {
          var victimScore = scores.get(scoreKey(params[0], String(params[1])));
          victimScore.deaths += 1;
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('user_id IN')) return [scoreRows(params[0], [String(params[1]), String(params[2])]), []];
        throw new Error('Unexpected arena session query: ' + sql);
      }
    };
  }

  return {
    sessions: sessions,
    scores: scores,
    touchCalls: function() { return touchCalls; },
    pool: {
      getConnection: async function() { return createConnection(); },
      execute: async function(sql, params) {
        if (sql.includes('UPDATE arena_sessions SET last_activity_at')) {
          touchCalls += 1;
          return [{ affectedRows: sessions.has(params[0]) ? 1 : 0 }, []];
        }
        if (!sql.includes('FROM arena_session_statistics')) throw new Error('Unexpected pool query: ' + sql);
        return [scoreRows(params[0]), []];
      }
    }
  };
}

test('arena session scores are server-sourced, idempotent, and resumed after reconnect', async function() {
  var clock = { value: 1000000 };
  var state = makePool(clock);
  var service = createArenaSessionService({ pool: state.pool, now: function() { return clock.value; }, idleTimeoutMs: 60000 });
  var initial = await service.getOrStartSession('lobby-1', '1');
  assert.equal(await service.touchSession(initial.sessionId), true);
  assert.equal(await service.touchSession(initial.sessionId), true);
  assert.equal(state.touchCalls(), 1);
  var sameSession = await service.getOrStartSession('lobby-1', '2');
  assert.equal(sameSession.sessionId, initial.sessionId);

  var event = { sessionId: initial.sessionId, eventId: '01234567-89ab-cdef-0123-456789abcdef', attackerId: '1', victimId: '2' };
  var result = await service.recordDefeat(event);
  assert.equal(result.duplicate, false);
  assert.deepEqual(result.scores, [
    { userId: '1', frags: 1, deaths: 0, kdRatio: null, name: '', color: '#00ffff' },
    { userId: '2', frags: 0, deaths: 1, kdRatio: 0, name: '', color: '#00ffff' }
  ]);
  assert.equal((await service.recordDefeat(event)).duplicate, true);

  var resumed = await service.getOrStartSession('lobby-1', '1');
  assert.equal(resumed.sessionId, initial.sessionId);
  assert.equal(resumed.score.frags, 1);
  assert.deepEqual(resumed.scores.map(function(score) { return score.userId; }), ['1', '2']);
  assert.equal(new Set(resumed.scores.map(function(score) { return score.userId; })).size, 2);
  assert.deepEqual(await service.loadScores(initial.sessionId), result.scores);

  clock.value += 60000;
  var fresh = await service.getOrStartSession('lobby-1', '1');
  assert.notEqual(fresh.sessionId, initial.sessionId);
  assert.equal(fresh.score.frags, 0);
});

test('arena score events reject malformed ids and self-defeats', async function() {
  var state = makePool({ value: 1000 });
  var service = createArenaSessionService({ pool: state.pool });
  await assert.rejects(service.getOrStartSession('room with spaces', '1'), /identity is invalid/);
  await assert.rejects(service.recordDefeat({ eventId: 'bad', sessionId: 'bad', attackerId: '1', victimId: '1' }), /event is invalid/);
});