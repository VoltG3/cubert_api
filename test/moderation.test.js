var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../app');
var pool = require('../db');
var authRouter = require('../routes/auth');
var missionService = require('../services/missionService');

test('admin chat moderation applies a bounded game restriction, keeps chat status available, and releases it', async function() {
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var originalEndSessions = missionService.endActiveRunSessions;
  var restriction = null;
  var endedSessionsFor = null;
  var insertedMinutes = null;
  var server;
  authRouter.validateSessionToken = async function(token) {
    if (token === 'moderation-admin') return { id: '1', username: 'Admin' };
    if (token === 'moderation-player') return { id: '2', username: 'Player' };
    return null;
  };
  missionService.endActiveRunSessions = async function(userId, reason) {
    assert.equal(reason, 'timeout');
    endedSessionsFor = String(userId);
    return { ended: 1 };
  };
  pool.execute = async function(sql, params) {
    if (sql.includes('SELECT user_role FROM users')) return [[{ user_role: String(params[0]) === '1' ? 'admin' : 'player' }]];
    if (sql.includes('FROM chat_reports report')) return [[{
      reportId: 7, senderId: '2', senderName: 'Player', reporterId: '3', reporterName: 'Reporter',
      body: 'reported message', reason: 'harassment', status: 'pending', createdAt: new Date()
    }]];
    if (sql.includes('FROM users WHERE id = ? AND is_active = 1')) return [[{ id: String(params[0]) }]];
    if (sql.includes('INSERT INTO player_game_restrictions')) {
      insertedMinutes = params[3];
      restriction = {
        userId: '2', username: 'Player', reason: params[2],
        startedAt: new Date(), expiresAt: new Date(Date.now() + Number(params[3]) * 60000), revokedAt: null
      };
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('SELECT CAST(restriction.user_id AS CHAR)')) {
      return [[restriction ? { ...restriction, userId: String(restriction.userId) } : undefined].filter(Boolean)];
    }
    if (sql.includes('WHERE restriction.revoked_at IS NULL')) {
      return [[restriction && !restriction.revokedAt && restriction.expiresAt > new Date() ? {
        userId: String(restriction.userId), username: restriction.username, reason: restriction.reason,
        startedAt: restriction.startedAt, expiresAt: restriction.expiresAt
      } : undefined].filter(Boolean)];
    }
    if (sql.includes('UPDATE player_game_restrictions SET revoked_at')) {
      if (restriction && !restriction.revokedAt && restriction.expiresAt > new Date()) {
        restriction.revokedAt = new Date();
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 0 }];
    }
    throw new Error('Unexpected moderation query: ' + sql);
  };

  try {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port;
    var adminCookie = { headers: { cookie: 'cubert_session=moderation-admin' } };
    var playerCookie = { headers: { cookie: 'cubert_session=moderation-player' } };

    assert.equal((await fetch(base + '/api/admin/chat/reports')).status, 401);
    assert.equal((await fetch(base + '/api/admin/chat/reports', playerCookie)).status, 403);
    var reportsResponse = await fetch(base + '/api/admin/chat/reports', adminCookie);
    assert.equal(reportsResponse.status, 200);
    assert.equal((await reportsResponse.json()).data[0].senderId, '2');

    var invalidResponse = await fetch(base + '/api/admin/chat/restrictions/2', {
      method: 'POST', headers: { ...adminCookie.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ durationMinutes: 1441, reason: 'harassment' })
    });
    assert.equal(invalidResponse.status, 400);

    var restrictResponse = await fetch(base + '/api/admin/chat/restrictions/2', {
      method: 'POST', headers: { ...adminCookie.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ durationMinutes: 10, reason: 'harassment' })
    });
    assert.equal(restrictResponse.status, 201);
    var restrictionResult = (await restrictResponse.json()).data;
    assert.equal(restrictionResult.status, 'active');
    assert.equal(insertedMinutes, 10);
    assert.equal(endedSessionsFor, '2');
    assert.ok(new Date(restrictionResult.expiresAt).getTime() - Date.now() > 9 * 60000);

    var gameMutation = await fetch(base + '/api/game/progress', {
      method: 'PUT', headers: { ...playerCookie.headers, 'content-type': 'application/json' }, body: JSON.stringify({ player_color: '#abcdef' })
    });
    assert.equal(gameMutation.status, 403);
    assert.equal((await gameMutation.json()).error.code, 'GAME_RESTRICTED');
    var chatStatus = await fetch(base + '/api/chat/restriction', playerCookie);
    assert.equal(chatStatus.status, 200);
    assert.equal((await chatStatus.json()).data.status, 'active');

    var releaseResponse = await fetch(base + '/api/admin/chat/restrictions/2', { method: 'DELETE', headers: adminCookie.headers });
    assert.equal(releaseResponse.status, 200);
    assert.equal((await releaseResponse.json()).released, true);
    var releasedStatus = await fetch(base + '/api/chat/restriction', playerCookie);
    assert.equal((await releasedStatus.json()).data.status, 'released');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
    missionService.endActiveRunSessions = originalEndSessions;
  }
});