var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../app');
var pool = require('../db');
var authRouter = require('../routes/auth');

test('statistics comparison is authenticated, excludes the current player, and includes zero-valued players', async function() {
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var server;
  authRouter.validateSessionToken = async function(token) {
    return token === 'statistics-comparison-user' ? { id: '1', username: 'Voltg3' } : null;
  };
  pool.execute = async function(sql, params) {
    assert.match(sql, /LEFT JOIN player_statistics/);
    assert.match(sql, /u\.is_active = 1 AND u\.id <> \?/);
    assert.doesNotMatch(sql, /LIMIT/);
    assert.deepEqual(params, ['1']);
    return [[
      {
        userId: '2', displayName: 'Oskar', totalRunDistanceM: 1234, earnedDuckcoins: 50, collectedOrbs: 7,
        confirmedArenaHits: 4, frags: 3, deaths: 1, runAttempts: 2, bestRunDistanceM: 800,
        longestRunSurvivalMs: 120000, totalActiveSeconds: 3600, longestActiveSessionSeconds: 900,
        coinsSpent: 20, coinsSent: 10, coinsReceived: 5
      },
      {
        userId: '3', displayName: 'Gjest', totalRunDistanceM: 0, earnedDuckcoins: 0, collectedOrbs: 0,
        confirmedArenaHits: 0, frags: 0, deaths: 0, runAttempts: 0, bestRunDistanceM: 0,
        longestRunSurvivalMs: 0, totalActiveSeconds: 0, longestActiveSessionSeconds: 0,
        coinsSpent: 0, coinsSent: 0, coinsReceived: 0
      }
    ]];
  };
  try {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port + '/api/statistics/comparison';
    assert.equal((await fetch(base)).status, 401);
    var response = await fetch(base, { headers: { cookie: 'cubert_session=statistics-comparison-user' } });
    assert.equal(response.status, 200);
    var players = (await response.json()).data;
    assert.deepEqual(players.map(player => player.displayName), ['Oskar', 'Gjest']);
    assert.equal(players[0].totalRunDistanceM, 1234);
    assert.equal(players[0].kdRatio, 3);
    assert.equal(players[1].totalRunDistanceM, 0);
    assert.equal(players[1].kdRatio, 0);
    assert.equal(players[1].coinsReceived, 0);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
  }
});

test('leaderboard includes every registered account, including the current and zero-stat players', async function() {
  var originalExecute = pool.execute;
  var originalValidate = authRouter.validateSessionToken;
  var server;
  authRouter.validateSessionToken = async function(token) {
    return token === 'statistics-leaderboard-user' ? { id: '1', username: 'Voltg3' } : null;
  };
  pool.execute = async function(sql, params) {
    assert.match(sql, /FROM users u LEFT JOIN player_statistics s/);
    assert.doesNotMatch(sql, /is_active|u\.id <> \?|LIMIT/);
    assert.equal(params, undefined);
    return [[
      {
        userId: '1', displayName: 'Voltg3', totalRunDistanceM: 0, earnedDuckcoins: 12, collectedOrbs: 0,
        confirmedArenaHits: 0, frags: 0, deaths: 0, runAttempts: 0, bestRunDistanceM: 0,
        longestRunSurvivalMs: 0, totalActiveSeconds: 0, longestActiveSessionSeconds: 0,
        coinsSpent: 0, coinsSent: 0, coinsReceived: 0
      },
      {
        userId: '2', displayName: 'Oskar', totalRunDistanceM: 1200, earnedDuckcoins: 50, collectedOrbs: 7,
        confirmedArenaHits: 4, frags: 3, deaths: 1, runAttempts: 2, bestRunDistanceM: 800,
        longestRunSurvivalMs: 120000, totalActiveSeconds: 3600, longestActiveSessionSeconds: 900,
        coinsSpent: 20, coinsSent: 10, coinsReceived: 5
      },
      {
        userId: '3', displayName: 'Gjest', totalRunDistanceM: 0, earnedDuckcoins: 0, collectedOrbs: 0,
        confirmedArenaHits: 0, frags: 0, deaths: 0, runAttempts: 0, bestRunDistanceM: 0,
        longestRunSurvivalMs: 0, totalActiveSeconds: 0, longestActiveSessionSeconds: 0,
        coinsSpent: 0, coinsSent: 0, coinsReceived: 0
      }
    ]];
  };
  try {
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    var base = 'http://127.0.0.1:' + server.address().port + '/api/statistics/leaderboard';
    assert.equal((await fetch(base)).status, 401);
    var response = await fetch(base, { headers: { cookie: 'cubert_session=statistics-leaderboard-user' } });
    assert.equal(response.status, 200);
    var players = (await response.json()).data;
    assert.deepEqual(players.map(player => player.displayName), ['Voltg3', 'Oskar', 'Gjest']);
    assert.equal(players[0].earnedDuckcoins, 12);
    assert.equal(players[1].kdRatio, 3);
    assert.equal(players[2].totalRunDistanceM, 0);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.execute = originalExecute;
    authRouter.validateSessionToken = originalValidate;
  }
});