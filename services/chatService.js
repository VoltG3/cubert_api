var pool = require('../db');

var MESSAGE_LIMIT = 500;
var CLIENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
var USER_ID_PATTERN = /^[1-9]\d{0,19}$/;
var MESSAGE_ID_PATTERN = /^[1-9]\d{0,19}$/;
var PLAYER_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function ChatError(code, message, status) {
  this.name = 'ChatError';
  this.code = code;
  this.message = message;
  this.status = status || 400;
  Error.captureStackTrace(this, ChatError);
}
ChatError.prototype = Object.create(Error.prototype);
ChatError.prototype.constructor = ChatError;

function idValue(value, pattern) {
  var normalized = value === undefined || value === null ? '' : String(value);
  return pattern.test(normalized) ? normalized : null;
}

function normalizeMessage(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    clientMessageId: row.clientMessageId,
    senderId: String(row.senderId),
    senderName: row.senderName,
    senderColor: PLAYER_COLOR_PATTERN.test(row.senderColor || '') ? row.senderColor.toUpperCase() : null,
    recipientId: row.recipientId === null || row.recipientId === undefined ? null : String(row.recipientId),
    recipientName: row.recipientName || null,
    channel: row.channel,
    body: row.body,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt
  };
}

async function loadMessage(connection, messageId) {
  var rows = (await connection.execute(
    'SELECT CAST(m.id AS CHAR) AS id, m.client_message_id AS clientMessageId, CAST(m.sender_user_id AS CHAR) AS senderId, sender.username AS senderName, profile.player_color AS senderColor, CAST(m.recipient_user_id AS CHAR) AS recipientId, recipient.username AS recipientName, m.channel, m.body, m.created_at AS createdAt FROM chat_messages m JOIN users sender ON sender.id = m.sender_user_id LEFT JOIN users recipient ON recipient.id = m.recipient_user_id LEFT JOIN player_profiles profile ON profile.user_id = sender.id WHERE m.id = ?',
    [messageId]
  ))[0];
  return normalizeMessage(rows[0]);
}

function validateMessage(input, senderId) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(function(key) { return !['clientMessageId', 'channel', 'recipientId', 'body'].includes(key); })) {
    throw new ChatError('INVALID_MESSAGE', 'Message payload is invalid.');
  }
  var clientMessageId = input.clientMessageId;
  if (typeof clientMessageId !== 'string' || !CLIENT_ID_PATTERN.test(clientMessageId)) {
    throw new ChatError('INVALID_MESSAGE_ID', 'Message identifier is invalid.');
  }
  if (!['global', 'private'].includes(input.channel)) throw new ChatError('INVALID_CHANNEL', 'Chat channel is invalid.');
  var body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body || Array.from(body).length > MESSAGE_LIMIT) throw new ChatError('INVALID_MESSAGE', 'Messages must contain 1 to 500 characters.');
  var recipientId = null;
  if (input.channel === 'global') {
    if (input.recipientId !== undefined && input.recipientId !== null) throw new ChatError('INVALID_RECIPIENT', 'Global messages cannot have a recipient.');
  } else {
    recipientId = idValue(input.recipientId, USER_ID_PATTERN);
    if (!recipientId) throw new ChatError('INVALID_RECIPIENT', 'Private message recipient is invalid.');
    if (recipientId === String(senderId)) throw new ChatError('SELF_MESSAGE', 'You cannot send a private message to yourself.');
  }
  return { clientMessageId: clientMessageId, channel: input.channel, recipientId: recipientId, body: body };
}

async function sendMessage(senderId, input) {
  senderId = idValue(senderId, USER_ID_PATTERN);
  if (!senderId) throw new ChatError('UNAUTHORIZED', 'Sign-in required.', 401);
  var message = validateMessage(input, senderId);
  var connection = await pool.getConnection();
  var inTransaction = false;
  try {
    await connection.beginTransaction();
    inTransaction = true;
    if (message.recipientId) {
      var users = (await connection.execute(
        'SELECT CAST(id AS CHAR) AS id FROM users WHERE id IN (?, ?) AND is_active = 1 ORDER BY id FOR UPDATE',
        [senderId, message.recipientId]
      ))[0];
      if (users.length !== 2) throw new ChatError('RECIPIENT_NOT_FOUND', 'Recipient is unavailable.', 404);
    }
    var existingRows = (await connection.execute(
      'SELECT CAST(id AS CHAR) AS id, channel, CAST(recipient_user_id AS CHAR) AS recipientId, body FROM chat_messages WHERE sender_user_id = ? AND client_message_id = ? LIMIT 1 FOR UPDATE',
      [senderId, message.clientMessageId]
    ))[0];
    if (existingRows[0]) {
      var existing = existingRows[0];
      if (existing.channel !== message.channel || (existing.recipientId === null ? null : String(existing.recipientId)) !== message.recipientId || existing.body !== message.body) {
        throw new ChatError('MESSAGE_ID_REUSED', 'Message identifier was already used for different content.', 409);
      }
      var duplicate = await loadMessage(connection, existing.id);
      await connection.commit();
      inTransaction = false;
      return { message: duplicate, duplicate: true };
    }
    if (message.recipientId) {
      var blockedRows = (await connection.execute(
        'SELECT blocked_by_user_id FROM player_blocks WHERE (blocked_by_user_id = ? AND blocked_user_id = ?) OR (blocked_by_user_id = ? AND blocked_user_id = ?) LIMIT 1',
        [senderId, message.recipientId, message.recipientId, senderId]
      ))[0];
      if (blockedRows.length) throw new ChatError('USER_BLOCKED', 'Private messages are unavailable between these players.', 403);
    }
    var insert = (await connection.execute(
      'INSERT INTO chat_messages (sender_user_id, recipient_user_id, channel, body, client_message_id) VALUES (?, ?, ?, ?, ?)',
      [senderId, message.recipientId, message.channel, message.body, message.clientMessageId]
    ))[0];
    var saved = await loadMessage(connection, insert.insertId);
    await connection.commit();
    inTransaction = false;
    return { message: saved, duplicate: false };
  } catch (error) {
    if (inTransaction) await connection.rollback();
    if (error && error.code === 'ER_DUP_ENTRY') {
      var duplicateRows = (await pool.execute(
        'SELECT CAST(id AS CHAR) AS id, channel, CAST(recipient_user_id AS CHAR) AS recipientId, body FROM chat_messages WHERE sender_user_id = ? AND client_message_id = ? LIMIT 1',
        [senderId, message.clientMessageId]
      ))[0];
      if (duplicateRows[0] && duplicateRows[0].channel === message.channel &&
        (duplicateRows[0].recipientId === null ? null : String(duplicateRows[0].recipientId)) === message.recipientId && duplicateRows[0].body === message.body) {
        return { message: await loadMessage(pool, duplicateRows[0].id), duplicate: true };
      }
      throw new ChatError('MESSAGE_ID_REUSED', 'Message identifier was already used for different content.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }
}

function conversation(input, userId) {
  if (!input || !['global', 'private'].includes(input.channel)) throw new ChatError('INVALID_CHANNEL', 'Chat channel is invalid.');
  if (input.channel === 'global') {
    if (input.recipientId !== undefined && input.recipientId !== null) throw new ChatError('INVALID_RECIPIENT', 'Global chat does not have a recipient.');
    return { channel: 'global', recipientId: null, key: 'global' };
  }
  var recipientId = idValue(input.recipientId, USER_ID_PATTERN);
  if (!recipientId || recipientId === String(userId)) throw new ChatError('INVALID_RECIPIENT', 'Private conversation recipient is invalid.');
  return { channel: 'private', recipientId: recipientId, key: 'private:' + recipientId };
}

async function getMessages(userId, input) {
  userId = idValue(userId, USER_ID_PATTERN);
  var thread = conversation(input, userId);
  var limit = Number(input.limit);
  limit = Number.isInteger(limit) ? Math.min(50, Math.max(1, limit)) : 50;
  var beforeId = input.beforeId === undefined ? null : idValue(input.beforeId, MESSAGE_ID_PATTERN);
  if (input.beforeId !== undefined && !beforeId) throw new ChatError('INVALID_CURSOR', 'Message cursor is invalid.');
  var where;
  var params;
  if (thread.channel === 'global') {
    where = 'm.channel = \'global\'';
    params = [];
  } else {
    where = 'm.channel = \'private\' AND ((m.sender_user_id = ? AND m.recipient_user_id = ?) OR (m.sender_user_id = ? AND m.recipient_user_id = ?))';
    params = [userId, thread.recipientId, thread.recipientId, userId];
  }
  if (beforeId) {
    where += ' AND m.id < ?';
    params.push(beforeId);
  }
  params.push(limit + 1);
  var rows = (await pool.execute(
    'SELECT CAST(m.id AS CHAR) AS id, m.client_message_id AS clientMessageId, CAST(m.sender_user_id AS CHAR) AS senderId, sender.username AS senderName, profile.player_color AS senderColor, CAST(m.recipient_user_id AS CHAR) AS recipientId, recipient.username AS recipientName, m.channel, m.body, m.created_at AS createdAt FROM chat_messages m JOIN users sender ON sender.id = m.sender_user_id LEFT JOIN users recipient ON recipient.id = m.recipient_user_id LEFT JOIN player_profiles profile ON profile.user_id = sender.id WHERE ' + where + ' ORDER BY m.id DESC LIMIT ?',
    params
  ))[0];
  var hasMore = rows.length > limit;
  var messages = rows.slice(0, limit).reverse().map(normalizeMessage);
  return { messages: messages, hasMore: hasMore, nextCursor: hasMore && messages.length ? messages[0].id : null };
}

async function markRead(userId, input) {
  userId = idValue(userId, USER_ID_PATTERN);
  var thread = conversation(input, userId);
  var messageId = idValue(input.messageId, MESSAGE_ID_PATTERN);
  if (!messageId) throw new ChatError('INVALID_MESSAGE_ID', 'Read message identifier is invalid.');
  var predicate = thread.channel === 'global'
    ? 'channel = \'global\''
    : 'channel = \'private\' AND ((sender_user_id = ? AND recipient_user_id = ?) OR (sender_user_id = ? AND recipient_user_id = ?))';
  var params = thread.channel === 'global' ? [messageId] : [userId, thread.recipientId, thread.recipientId, userId, messageId];
  var rows = (await pool.execute('SELECT id FROM chat_messages WHERE ' + predicate + ' AND id = ?', params))[0];
  if (!rows[0]) throw new ChatError('MESSAGE_NOT_FOUND', 'Message is not part of this conversation.', 404);
  await pool.execute(
    'INSERT INTO chat_read_state (user_id, conversation_key, last_read_message_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE last_read_message_id = GREATEST(last_read_message_id, VALUES(last_read_message_id))',
    [userId, thread.key, messageId]
  );
  return { ok: true, conversationKey: thread.key, lastReadMessageId: messageId };
}

async function getUnread(userId) {
  userId = idValue(userId, USER_ID_PATTERN);
  var globalRows = (await pool.execute(
    'SELECT COUNT(*) AS unreadCount FROM chat_messages m LEFT JOIN chat_read_state rs ON rs.user_id = ? AND rs.conversation_key = \'global\' WHERE m.channel = \'global\' AND m.sender_user_id <> ? AND m.id > COALESCE(rs.last_read_message_id, 0) AND NOT EXISTS (SELECT 1 FROM player_mutes muted WHERE muted.muted_by_user_id = ? AND muted.muted_user_id = m.sender_user_id)',
    [userId, userId, userId]
  ))[0];
  var privateRows = (await pool.execute(
    'SELECT CAST(m.sender_user_id AS CHAR) AS peerId, sender.username AS peerName, COUNT(*) AS unreadCount, CAST(MAX(m.id) AS CHAR) AS latestMessageId FROM chat_messages m JOIN users sender ON sender.id = m.sender_user_id LEFT JOIN chat_read_state rs ON rs.user_id = ? AND rs.conversation_key = CONCAT(\'private:\', m.sender_user_id) WHERE m.channel = \'private\' AND m.recipient_user_id = ? AND m.id > COALESCE(rs.last_read_message_id, 0) AND NOT EXISTS (SELECT 1 FROM player_mutes muted WHERE muted.muted_by_user_id = ? AND muted.muted_user_id = m.sender_user_id) GROUP BY m.sender_user_id, sender.username ORDER BY MAX(m.id) DESC',
    [userId, userId, userId]
  ))[0];
  var privateUnread = privateRows.map(function(row) {
    return { peerId: String(row.peerId), peerName: row.peerName, unreadCount: Number(row.unreadCount), latestMessageId: String(row.latestMessageId) };
  });
  return {
    global: Number(globalRows[0] ? globalRows[0].unreadCount : 0),
    private: privateUnread,
    total: Number(globalRows[0] ? globalRows[0].unreadCount : 0) + privateUnread.reduce(function(sum, item) { return sum + item.unreadCount; }, 0)
  };
}

async function isMuted(userId, targetId) {
  var rows = (await pool.execute(
    'SELECT 1 AS isMuted FROM player_mutes WHERE muted_by_user_id = ? AND muted_user_id = ? LIMIT 1',
    [userId, targetId]
  ))[0];
  return rows.length > 0;
}

async function getRelations(userId, table, column) {
  var rows = (await pool.execute(
    'SELECT CAST(relation.' + column + ' AS CHAR) AS userId, users.username AS username FROM ' + table + ' relation JOIN users ON users.id = relation.' + column + ' WHERE relation.' + (table === 'player_blocks' ? 'blocked_by_user_id' : 'muted_by_user_id') + ' = ? ORDER BY users.username',
    [userId]
  ))[0];
  return rows.map(function(row) { return { userId: String(row.userId), username: row.username }; });
}

async function setRelation(userId, targetId, table, ownerColumn, targetColumn, enabled) {
  userId = idValue(userId, USER_ID_PATTERN);
  targetId = idValue(targetId, USER_ID_PATTERN);
  if (!targetId || targetId === userId) throw new ChatError('INVALID_USER', 'Player selection is invalid.');
  if (table === 'player_blocks') {
    var connection = await pool.getConnection();
    var inTransaction = false;
    try {
      await connection.beginTransaction();
      inTransaction = true;
      var users = (await connection.execute(
        'SELECT CAST(id AS CHAR) AS id FROM users WHERE id IN (?, ?) AND is_active = 1 ORDER BY id FOR UPDATE',
        [userId, targetId]
      ))[0];
      if (users.length !== 2) throw new ChatError('PLAYER_NOT_FOUND', 'Player was not found.', 404);
      if (enabled) {
        await connection.execute('INSERT IGNORE INTO player_blocks (blocked_by_user_id, blocked_user_id) VALUES (?, ?)', [userId, targetId]);
      } else {
        await connection.execute('DELETE FROM player_blocks WHERE blocked_by_user_id = ? AND blocked_user_id = ?', [userId, targetId]);
      }
      await connection.commit();
      inTransaction = false;
    } catch (error) {
      if (inTransaction) await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } else {
    var activeRows = (await pool.execute('SELECT id FROM users WHERE id = ? AND is_active = 1', [targetId]))[0];
    if (!activeRows[0]) throw new ChatError('PLAYER_NOT_FOUND', 'Player was not found.', 404);
    if (enabled) {
      await pool.execute('INSERT IGNORE INTO player_mutes (muted_by_user_id, muted_user_id) VALUES (?, ?)', [userId, targetId]);
    } else {
      await pool.execute('DELETE FROM player_mutes WHERE muted_by_user_id = ? AND muted_user_id = ?', [userId, targetId]);
    }
  }
  return { ok: true, userId: targetId, enabled: enabled };
}

async function reportMessage(userId, input) {
  userId = idValue(userId, USER_ID_PATTERN);
  var messageId = input && idValue(input.messageId, MESSAGE_ID_PATTERN);
  var reason = input && typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!messageId || !reason || Array.from(reason).length > 200) throw new ChatError('INVALID_REPORT', 'Report details are invalid.');
  var rows = (await pool.execute(
    'SELECT id FROM chat_messages WHERE id = ? AND (channel = \'global\' OR sender_user_id = ? OR recipient_user_id = ?)',
    [messageId, userId, userId]
  ))[0];
  if (!rows[0]) throw new ChatError('MESSAGE_NOT_FOUND', 'Message was not found.', 404);
  await pool.execute(
    'INSERT INTO chat_reports (message_id, reporter_user_id, reason) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason), updated_at = CURRENT_TIMESTAMP',
    [messageId, userId, reason]
  );
  return { ok: true };
}

module.exports = {
  ChatError: ChatError,
  sendMessage: sendMessage,
  getMessages: getMessages,
  markRead: markRead,
  getUnread: getUnread,
  isMuted: isMuted,
  getRelations: getRelations,
  setBlock: function(userId, targetId, enabled) { return setRelation(userId, targetId, 'player_blocks', 'blocked_by_user_id', 'blocked_user_id', enabled); },
  setMute: function(userId, targetId, enabled) { return setRelation(userId, targetId, 'player_mutes', 'muted_by_user_id', 'muted_user_id', enabled); },
  reportMessage: reportMessage,
  constants: { messageLimit: MESSAGE_LIMIT }
};