var express = require('express');
var crypto = require('crypto');
var rateLimit = require('express-rate-limit').rateLimit;
var pool = require('../db');
var router = express.Router();
var sessions = new Map();
var presenceStreams = new Map();
var sessionSockets = new Map();
var sessionLifetime = 8 * 60 * 60 * 1000;
var cookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/api' };
var legacyCookieOptions = Object.assign({}, cookieOptions, { path: '/api/auth' });

router.use(function(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
});

var loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Please try again later.' }
});

function broadcastPresence() {
  var users = new Map();
  sessions.forEach(function(session) {
    if (session.expires > Date.now()) users.set(session.id, { id: session.id, username: session.username });
  });
  var message = 'data: ' + JSON.stringify({ users: Array.from(users.values()) }) + '\n\n';
  presenceStreams.forEach(function(streams) {
    streams.forEach(function(res) { res.write(message); });
  });
}

function removeSession(token) {
  if (!sessions.delete(token)) return;
  var streams = presenceStreams.get(token);
  if (streams) {
    presenceStreams.delete(token);
    streams.forEach(function(res) { res.end(); });
  }
  var sockets = sessionSockets.get(token);
  if (sockets) {
    sessionSockets.delete(token);
    sockets.forEach(function(socket) { socket.disconnect(true); });
  }
  broadcastPresence();
}

function getSession(token) {
  if (typeof token !== 'string') return null;
  var session = sessions.get(token);
  if (!session || session.expires <= Date.now()) {
    if (session) removeSession(token);
    return null;
  }
  return session;
}

async function validateSessionToken(token) {
  var session = getSession(token);
  if (!session) return null;
  var rows = (await pool.execute('SELECT id FROM users WHERE id = ? AND is_active = 1', [session.id]))[0];
  if (!rows[0] || sessions.get(token) !== session || session.expires <= Date.now()) {
    removeSession(token);
    return null;
  }
  return session;
}

function registerSessionSocket(token, socket) {
  if (!getSession(token)) {
    socket.disconnect(true);
    return function() {};
  }
  if (!sessionSockets.has(token)) sessionSockets.set(token, new Set());
  var sockets = sessionSockets.get(token);
  sockets.add(socket);
  return function() {
    sockets.delete(socket);
    if (!sockets.size && sessionSockets.get(token) === sockets) sessionSockets.delete(token);
  };
}

function invalidateUserSessions(userId) {
  var tokens = [];
  sessions.forEach(function(session, token) {
    if (String(session.id) === String(userId)) tokens.push(token);
  });
  tokens.forEach(removeSession);
  return tokens.length;
}

function verifyPassword(password, hash) {
  if (typeof hash !== 'string' || !/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/i.test(hash)) return Promise.resolve(false);
  var parts = hash.split('$');
  var expected = Buffer.from(parts[2], 'hex');
  return new Promise(function(resolve, reject) {
    crypto.scrypt(password, Buffer.from(parts[1], 'hex'), expected.length, function(error, key) {
      if (error) return reject(error);
      resolve(crypto.timingSafeEqual(key, expected));
    });
  });
}

router.post('/login', loginLimiter, async function(req, res) {
  var username = req.body && req.body.username;
  var password = req.body && req.body.password;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password || username.length > 255 || password.length > 1024) {
    return res.status(400).json({ error: 'Enter a username and password.' });
  }
  try {
    var rows = (await pool.execute('SELECT id, username, user_role, password_hash, is_active, locked_until > NOW() AS is_locked FROM users WHERE username = ?', [username]))[0];
    var user = rows[0];
    if (!user || !user.is_active || user.is_locked) {
      return res.status(401).json({ error: 'Incorrect username or password, or the account is unavailable.' });
    }
    if (!await verifyPassword(password, user.password_hash)) {
      await pool.execute('UPDATE users SET locked_until = IF(failed_login_attempts + 1 >= 5, DATE_ADD(NOW(), INTERVAL 15 MINUTE), locked_until), failed_login_attempts = IF(failed_login_attempts + 1 >= 5, 0, failed_login_attempts + 1) WHERE id = ?', [user.id]);
      return res.status(401).json({ error: 'Incorrect username or password, or the account is unavailable.' });
    }
    var result = (await pool.execute('UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login = NOW(), last_activity = NOW() WHERE id = ? AND is_active = 1', [user.id]))[0];
    if (!result.affectedRows) return res.status(401).json({ error: 'The account is unavailable.' });
    var token = crypto.randomBytes(32).toString('hex');
    removeSession(req.cookies.cubert_session);
    sessions.set(token, { id: user.id, username: user.username, expires: Date.now() + sessionLifetime });
    setTimeout(function() { removeSession(token); }, sessionLifetime).unref();
    broadcastPresence();
    res.cookie('cubert_session', token, Object.assign({}, cookieOptions, { maxAge: sessionLifetime }));
    res.clearCookie('cubert_session', legacyCookieOptions);
    res.json({ user: { id: user.id, username: user.username, role: user.user_role } });
  } catch (error) {
    console.error('Authentication error:', error.message);
    res.status(500).json({ error: 'Failed to sign in.' });
  }
});

router.get('/me', async function(req, res) {
  var token = req.cookies.cubert_session;
  var session = sessions.get(token);
  if (!session || session.expires <= Date.now()) {
    if (session) removeSession(token);
    return res.status(401).json({ error: 'Sign-in required.' });
  }
  try {
    var rows = (await pool.execute('SELECT id, username, user_role FROM users WHERE id = ? AND is_active = 1', [session.id]))[0];
    if (!rows[0]) {
      removeSession(token);
      return res.status(401).json({ error: 'Sign-in required.' });
    }
    await pool.execute('UPDATE users SET last_activity = NOW() WHERE id = ?', [session.id]);
    res.json({ user: { id: rows[0].id, username: rows[0].username, role: rows[0].user_role } });
  } catch (error) {
    console.error('Session error:', error.message);
    res.status(500).json({ error: 'Failed to verify the session.' });
  }
});

router.get('/presence', async function(req, res) {
  var token = req.cookies.cubert_session;
  var session = sessions.get(token);
  if (!session || session.expires <= Date.now()) {
    if (session) removeSession(token);
    return res.status(401).json({ error: 'Sign-in required.' });
  }
  try {
    var rows = (await pool.execute('SELECT id FROM users WHERE id = ? AND is_active = 1', [session.id]))[0];
    if (!rows[0] || sessions.get(token) !== session || session.expires <= Date.now()) {
      removeSession(token);
      return res.status(401).json({ error: 'Sign-in required.' });
    }
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    if (!presenceStreams.has(token)) presenceStreams.set(token, new Set());
    var streams = presenceStreams.get(token);
    streams.add(res);
    var heartbeat = setInterval(function() { res.write(': heartbeat\n\n'); }, 25000);
    req.on('close', function() {
      clearInterval(heartbeat);
      streams.delete(res);
      if (!streams.size && presenceStreams.get(token) === streams) presenceStreams.delete(token);
    });
    broadcastPresence();
  } catch (error) {
    console.error('Presence error:', error.message);
    res.status(500).json({ error: 'Failed to verify the session.' });
  }
});

router.post('/logout', function(req, res) {
  removeSession(req.cookies.cubert_session);
  res.clearCookie('cubert_session', cookieOptions);
  res.clearCookie('cubert_session', legacyCookieOptions);
  res.status(204).end();
});

module.exports = router;
module.exports.validateSessionToken = validateSessionToken;
module.exports.registerSessionSocket = registerSessionSocket;
module.exports.invalidateUserSessions = invalidateUserSessions;