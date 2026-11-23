var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../app');
var pool = require('../db');

test('login requests are rate limited and authentication responses are not cached', async function() {
  var server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    var url = 'http://127.0.0.1:' + server.address().port + '/api/auth/login';
    var response;
    for (var i = 0; i < 31; i++) {
      response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    }
    assert.equal(response.status, 429);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});