var crypto = require('crypto');
var pool = require('../db');

var USER_ID_PATTERN = /^[1-9]\d{0,19}$/;
var TRANSFER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
var MAX_AMOUNT = 1000000000;
var configuredExpiryDays = Number(process.env.DUCKCOIN_TRANSFER_EXPIRY_DAYS || 7);
var EXPIRY_DAYS = Number.isSafeInteger(configuredExpiryDays) && configuredExpiryDays >= 1 && configuredExpiryDays <= 30 ? configuredExpiryDays : 7;

function TransferError(code, message, status) {
  this.name = 'TransferError';
  this.code = code;
  this.message = message;
  this.status = status || 400;
  Error.captureStackTrace(this, TransferError);
}
TransferError.prototype = Object.create(Error.prototype);
TransferError.prototype.constructor = TransferError;

function normalizedId(value) {
  var id = value === undefined || value === null ? '' : String(value);
  return USER_ID_PATTERN.test(id) ? id : null;
}

function normalizeTransfer(row) {
  return {
    id: String(row.id),
    senderId: String(row.senderId),
    senderName: row.senderName,
    recipientId: String(row.recipientId),
    recipientName: row.recipientName,
    amount: Number(row.amount),
    message: row.message || '',
    status: row.status,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : row.expiresAt,
    completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : row.completedAt
  };
}

async function loadTransfer(connection, transferId) {
  var rows = (await connection.execute(
    'SELECT t.id, CAST(t.sender_user_id AS CHAR) AS senderId, sender.username AS senderName, CAST(t.recipient_user_id AS CHAR) AS recipientId, recipient.username AS recipientName, t.amount, t.message, t.status, t.created_at AS createdAt, t.expires_at AS expiresAt, t.completed_at AS completedAt FROM duckcoin_transfers t JOIN users sender ON sender.id = t.sender_user_id JOIN users recipient ON recipient.id = t.recipient_user_id WHERE t.id = ?',
    [transferId]
  ))[0];
  return rows[0] ? normalizeTransfer(rows[0]) : null;
}

function sortedIds(left, right) {
  return [left, right].sort(function(first, second) {
    var firstValue = BigInt(first);
    var secondValue = BigInt(second);
    return firstValue < secondValue ? -1 : firstValue > secondValue ? 1 : 0;
  });
}

async function lockUsers(connection, senderId, recipientId, requireActive) {
  var activeClause = requireActive === false ? '' : ' AND is_active = 1';
  var users = (await connection.execute(
    'SELECT CAST(id AS CHAR) AS id FROM users WHERE id IN (?, ?)' + activeClause + ' ORDER BY id FOR UPDATE',
    sortedIds(senderId, recipientId)
  ))[0];
  if (users.length !== 2) throw new TransferError('RECIPIENT_NOT_FOUND', 'Recipient is unavailable.', 404);
}

async function lockWallets(connection, firstId, secondId) {
  var ids = sortedIds(firstId, secondId);
  await connection.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0), (?, 0)', ids);
  return (await connection.execute(
    'SELECT CAST(user_id AS CHAR) AS userId, balance FROM player_wallets WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE',
    ids
  ))[0];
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

function validateCreate(userId, input) {
  userId = normalizedId(userId);
  if (!userId) throw new TransferError('UNAUTHORIZED', 'Sign-in required.', 401);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(function(key) { return !['recipientId', 'amount', 'message', 'idempotencyKey'].includes(key); })) {
    throw new TransferError('INVALID_TRANSFER', 'Transfer request is invalid.');
  }
  var recipientId = normalizedId(input.recipientId);
  if (!recipientId) throw new TransferError('INVALID_RECIPIENT', 'Recipient is invalid.');
  if (recipientId === userId) throw new TransferError('SELF_TRANSFER', 'You cannot transfer Duckcoins to yourself.');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > MAX_AMOUNT) {
    throw new TransferError('INVALID_AMOUNT', 'Amount must be a positive whole number within the transfer limit.');
  }
  var message = input.message === undefined || input.message === null ? '' : input.message;
  if (typeof message !== 'string' || Array.from(message).length > 160) throw new TransferError('INVALID_MESSAGE', 'Transfer message must be 160 characters or fewer.');
  message = message.trim();
  var idempotencyKey = input.idempotencyKey;
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) throw new TransferError('INVALID_REQUEST_ID', 'Transfer request identifier is invalid.');
  return { senderId: userId, recipientId: recipientId, amount: input.amount, message: message || null, idempotencyKey: idempotencyKey };
}

function balanceFor(rows, userId) {
  var row = rows.find(function(item) { return String(item.userId) === String(userId); });
  return row ? Number(row.balance) : 0;
}

var notifier = null;
var expiryTimer = null;
var reconcilePromise = Promise.resolve();

function notify(event) {
  if (typeof notifier !== 'function') return;
  try { notifier(event); } catch (error) { console.error('Duckcoin transfer notification error:', error.message); }
}

async function createTransfer(senderId, input) {
  var transfer = validateCreate(senderId, input);
  var result = await withTransaction(async function(connection) {
    await lockUsers(connection, transfer.senderId, transfer.recipientId);
    var existingRows = (await connection.execute(
      'SELECT id, recipient_user_id AS recipientId, amount, message, status FROM duckcoin_transfers WHERE sender_user_id = ? AND idempotency_key = ? LIMIT 1 FOR UPDATE',
      [transfer.senderId, transfer.idempotencyKey]
    ))[0];
    if (existingRows[0]) {
      var existing = existingRows[0];
      if (String(existing.recipientId) !== transfer.recipientId || Number(existing.amount) !== transfer.amount || (existing.message || null) !== transfer.message) {
        throw new TransferError('REQUEST_ID_REUSED', 'Transfer request identifier was used with different details.', 409);
      }
      var duplicate = await loadTransfer(connection, existing.id);
      var balances = await lockWallets(connection, transfer.senderId, transfer.recipientId);
      return { transfer: duplicate, duplicate: true, senderBalance: balanceFor(balances, transfer.senderId) };
    }
    var blockedRows = (await connection.execute(
      'SELECT blocked_by_user_id FROM player_blocks WHERE (blocked_by_user_id = ? AND blocked_user_id = ?) OR (blocked_by_user_id = ? AND blocked_user_id = ?) LIMIT 1',
      [transfer.senderId, transfer.recipientId, transfer.recipientId, transfer.senderId]
    ))[0];
    if (blockedRows.length) throw new TransferError('RECIPIENT_BLOCKED', 'Transfers are unavailable between these players.', 403);
    var walletRows = await lockWallets(connection, transfer.senderId, transfer.recipientId);
    var senderBalance = balanceFor(walletRows, transfer.senderId);
    if (!Number.isSafeInteger(senderBalance) || senderBalance < transfer.amount) throw new TransferError('INSUFFICIENT_FUNDS', 'Available Duckcoin balance is insufficient.', 409);
    var transferId = crypto.randomUUID();
    await connection.execute(
      'INSERT INTO duckcoin_transfers (id, sender_user_id, recipient_user_id, amount, message, status, idempotency_key, expires_at) VALUES (?, ?, ?, ?, ?, \'pending\', ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY))',
      [transferId, transfer.senderId, transfer.recipientId, transfer.amount, transfer.message, transfer.idempotencyKey, EXPIRY_DAYS]
    );
    var debit = (await connection.execute(
      'UPDATE player_wallets SET balance = balance - ? WHERE user_id = ? AND balance >= ?',
      [transfer.amount, transfer.senderId, transfer.amount]
    ))[0];
    if (debit.affectedRows !== 1) throw new TransferError('INSUFFICIENT_FUNDS', 'Available Duckcoin balance is insufficient.', 409);
    await connection.execute(
      'INSERT INTO duckcoin_wallet_ledger (transfer_id, user_id, entry_type, amount) VALUES (?, ?, \'reserve\', ?)',
      [transferId, transfer.senderId, transfer.amount]
    );
    await connection.execute('INSERT INTO duckcoin_transfer_notifications (transfer_id, user_id) VALUES (?, ?)', [transferId, transfer.recipientId]);
    return {
      transfer: await loadTransfer(connection, transferId),
      duplicate: false,
      senderBalance: senderBalance - transfer.amount
    };
  });
  if (!result.duplicate) {
    notify({
      type: 'created',
      transfer: result.transfer,
      senderBalance: result.senderBalance,
      userIds: [result.transfer.senderId, result.transfer.recipientId]
    });
  }
  return result;
}

async function transitionTransfer(actorId, transferId, action) {
  var id = typeof transferId === 'string' && TRANSFER_ID_PATTERN.test(transferId) ? transferId : null;
  if (!id) throw new TransferError('INVALID_TRANSFER_ID', 'Transfer identifier is invalid.');
  if (!['accept', 'decline', 'expire'].includes(action)) throw new TransferError('INVALID_ACTION', 'Transfer action is invalid.');
  if (action !== 'expire') {
    actorId = normalizedId(actorId);
    if (!actorId) throw new TransferError('UNAUTHORIZED', 'Sign-in required.', 401);
  }
  var preflightRows = (await pool.execute(
    'SELECT CAST(sender_user_id AS CHAR) AS senderId, CAST(recipient_user_id AS CHAR) AS recipientId FROM duckcoin_transfers WHERE id = ?',
    [id]
  ))[0];
  if (!preflightRows[0]) throw new TransferError('TRANSFER_NOT_FOUND', 'Transfer was not found.', 404);
  var senderId = String(preflightRows[0].senderId);
  var recipientId = String(preflightRows[0].recipientId);
  if (action !== 'expire' && actorId !== recipientId) throw new TransferError('NOT_TRANSFER_RECIPIENT', 'Only the recipient can accept or decline this transfer.', 403);

  var result = await withTransaction(async function(connection) {
    await lockUsers(connection, senderId, recipientId, action !== 'expire');
    var rows = (await connection.execute(
      'SELECT id, CAST(sender_user_id AS CHAR) AS senderId, CAST(recipient_user_id AS CHAR) AS recipientId, amount, status, expires_at AS expiresAt, (expires_at <= UTC_TIMESTAMP(3)) AS expired FROM duckcoin_transfers WHERE id = ? FOR UPDATE',
      [id]
    ))[0];
    var current = rows[0];
    if (!current) throw new TransferError('TRANSFER_NOT_FOUND', 'Transfer was not found.', 404);
    if (current.status !== 'pending') {
      var duplicateAction = (action === 'accept' && current.status === 'accepted') || (action === 'decline' && current.status === 'declined') || (action === 'expire' && current.status === 'expired');
      if (!duplicateAction) throw new TransferError('TRANSFER_FINALIZED', 'Transfer is no longer pending.', 409);
      var priorBalances = await lockWallets(connection, senderId, recipientId);
      return { transfer: await loadTransfer(connection, id), duplicate: true, balances: priorBalances };
    }
    if (action === 'expire' && !Number(current.expired)) return { transfer: await loadTransfer(connection, id), duplicate: true, balances: [] };
    var walletRows = await lockWallets(connection, senderId, recipientId);
    var completedAction = Number(current.expired) ? 'expire' : action;
    if (completedAction === 'accept') {
      var credit = (await connection.execute(
        'UPDATE player_wallets SET balance = balance + ? WHERE user_id = ?',
        [Number(current.amount), recipientId]
      ))[0];
      if (credit.affectedRows !== 1) throw new TransferError('WALLET_UNAVAILABLE', 'Recipient wallet is unavailable.', 409);
      await connection.execute(
        'INSERT INTO duckcoin_wallet_ledger (transfer_id, user_id, entry_type, amount) VALUES (?, ?, \'transfer_in\', ?)',
        [id, recipientId, Number(current.amount)]
      );
      await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?), (?)', sortedIds(senderId, recipientId));
      await connection.execute('UPDATE player_statistics SET coins_sent = coins_sent + ? WHERE user_id = ?', [Number(current.amount), senderId]);
      await connection.execute('UPDATE player_statistics SET coins_received = coins_received + ? WHERE user_id = ?', [Number(current.amount), recipientId]);
    } else {
      var refund = (await connection.execute(
        'UPDATE player_wallets SET balance = balance + ? WHERE user_id = ?',
        [Number(current.amount), senderId]
      ))[0];
      if (refund.affectedRows !== 1) throw new TransferError('WALLET_UNAVAILABLE', 'Sender wallet is unavailable.', 409);
      await connection.execute(
        'INSERT INTO duckcoin_wallet_ledger (transfer_id, user_id, entry_type, amount) VALUES (?, ?, \'refund\', ?)',
        [id, senderId, Number(current.amount)]
      );
    }
    var status = completedAction === 'accept' ? 'accepted' : completedAction === 'decline' ? 'declined' : 'expired';
    var update = (await connection.execute(
      'UPDATE duckcoin_transfers SET status = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = \'pending\'',
      [status, id]
    ))[0];
    if (update.affectedRows !== 1) throw new TransferError('TRANSFER_FINALIZED', 'Transfer status changed concurrently.', 409);
    var balances = await lockWallets(connection, senderId, recipientId);
    return { transfer: await loadTransfer(connection, id), duplicate: false, balances: balances };
  });

  if (!result.duplicate && result.transfer) {
    notify({
      type: result.transfer.status,
      transfer: result.transfer,
      balances: result.balances.map(function(row) { return { userId: String(row.userId), balance: Number(row.balance) }; }),
      userIds: [senderId, recipientId]
    });
  }
  return result;
}

async function getTransfers(userId) {
  userId = normalizedId(userId);
  if (!userId) throw new TransferError('UNAUTHORIZED', 'Sign-in required.', 401);
  var rows = (await pool.execute(
    'SELECT t.id, CAST(t.sender_user_id AS CHAR) AS senderId, sender.username AS senderName, CAST(t.recipient_user_id AS CHAR) AS recipientId, recipient.username AS recipientName, t.amount, t.message, t.status, t.created_at AS createdAt, t.expires_at AS expiresAt, t.completed_at AS completedAt FROM duckcoin_transfers t JOIN users sender ON sender.id = t.sender_user_id JOIN users recipient ON recipient.id = t.recipient_user_id WHERE t.sender_user_id = ? OR t.recipient_user_id = ? ORDER BY t.created_at DESC LIMIT 50',
    [userId, userId]
  ))[0];
  return rows.map(normalizeTransfer);
}

async function markIncomingRead(userId) {
  userId = normalizedId(userId);
  if (!userId) throw new TransferError('UNAUTHORIZED', 'Sign-in required.', 401);
  await pool.execute(
    'UPDATE duckcoin_transfer_notifications notification JOIN duckcoin_transfers transfer ON transfer.id = notification.transfer_id SET notification.seen_at = UTC_TIMESTAMP(3) WHERE notification.user_id = ? AND notification.seen_at IS NULL AND transfer.status = \'pending\'',
    [userId]
  );
  return { ok: true };
}

async function getUnreadCount(userId) {
  userId = normalizedId(userId);
  if (!userId) throw new TransferError('UNAUTHORIZED', 'Sign-in required.', 401);
  var rows = (await pool.execute(
    'SELECT COUNT(*) AS unreadCount FROM duckcoin_transfer_notifications notification JOIN duckcoin_transfers transfer ON transfer.id = notification.transfer_id WHERE notification.user_id = ? AND notification.seen_at IS NULL AND transfer.status = \'pending\'',
    [userId]
  ))[0];
  return Number(rows[0] ? rows[0].unreadCount : 0);
}

async function reconcileExpiredTransfers() {
  var rows = (await pool.execute(
    'SELECT id FROM duckcoin_transfers WHERE status = \'pending\' AND expires_at <= UTC_TIMESTAMP(3) ORDER BY expires_at LIMIT 100'
  ))[0];
  var expired = 0;
  for (var row of rows) {
    try {
      var result = await transitionTransfer(null, row.id, 'expire');
      if (result.transfer && result.transfer.status === 'expired' && !result.duplicate) expired += 1;
    } catch (error) {
      console.error('Duckcoin expiry reconciliation error:', error.message);
    }
  }
  return { expired: expired };
}

function setNotifier(callback) {
  notifier = typeof callback === 'function' ? callback : null;
}

function start() {
  reconcilePromise = reconcileExpiredTransfers().catch(function(error) {
    console.error('Duckcoin transfer startup reconciliation error:', error.message);
  });
  if (expiryTimer) clearInterval(expiryTimer);
  expiryTimer = setInterval(function() {
    reconcilePromise = reconcilePromise.then(reconcileExpiredTransfers).catch(function(error) {
      console.error('Duckcoin transfer expiry worker error:', error.message);
    });
  }, 60 * 1000);
  if (expiryTimer.unref) expiryTimer.unref();
  return reconcilePromise;
}

function stop() {
  if (expiryTimer) clearInterval(expiryTimer);
  expiryTimer = null;
}

module.exports = {
  TransferError: TransferError,
  createTransfer: createTransfer,
  transitionTransfer: transitionTransfer,
  getTransfers: getTransfers,
  markIncomingRead: markIncomingRead,
  getUnreadCount: getUnreadCount,
  reconcileExpiredTransfers: reconcileExpiredTransfers,
  setNotifier: setNotifier,
  start: start,
  stop: stop,
  constants: { maxAmount: MAX_AMOUNT, expiryDays: EXPIRY_DAYS }
};