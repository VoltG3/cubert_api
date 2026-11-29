var test = require('node:test');
var assert = require('node:assert/strict');
var pool = require('../db');
var transferService = require('../services/duckcoinTransferService');

function makeDatabase(now) {
  var balances = new Map([['1', 1000], ['2', 0], ['3', 0]]);
  var transfers = new Map();
  var ledger = [];
  var notifications = new Set();
  var statistics = new Map();

  function transferRow(transfer) {
    return {
      id: transfer.id,
      senderId: transfer.senderId,
      senderName: 'Player ' + transfer.senderId,
      recipientId: transfer.recipientId,
      recipientName: 'Player ' + transfer.recipientId,
      amount: transfer.amount,
      message: transfer.message,
      status: transfer.status,
      createdAt: new Date(transfer.createdAt),
      expiresAt: new Date(transfer.expiresAt),
      completedAt: transfer.completedAt === null ? null : new Date(transfer.completedAt)
    };
  }

  async function execute(sql, params) {
    if (sql.includes('SELECT CAST(id AS CHAR) AS id FROM users WHERE id IN')) return [[...new Set(params.map(String))].map(id => ({ id: id }))];
    if (sql.includes('FROM duckcoin_transfers WHERE sender_user_id = ? AND idempotency_key')) {
      var existing = Array.from(transfers.values()).find(item => item.senderId === String(params[0]) && item.idempotencyKey === params[1]);
      return [[existing ? { id: existing.id, recipientId: existing.recipientId, amount: existing.amount, message: existing.message, status: existing.status } : undefined].filter(Boolean)];
    }
    if (sql.includes('FROM player_blocks WHERE')) return [[]];
    if (sql.startsWith('INSERT IGNORE INTO player_wallets')) {
      if (!balances.has(String(params[0]))) balances.set(String(params[0]), 0);
      if (!balances.has(String(params[1]))) balances.set(String(params[1]), 0);
      return [{ affectedRows: 2 }];
    }
    if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS userId, balance FROM player_wallets')) {
      return [[...new Set(params.map(String))].map(userId => ({ userId: userId, balance: balances.get(userId) || 0 }))];
    }
    if (sql.startsWith('INSERT INTO duckcoin_transfers')) {
      var transfer = {
        id: params[0], senderId: String(params[1]), recipientId: String(params[2]), amount: Number(params[3]),
        message: params[4], status: 'pending', idempotencyKey: params[5], createdAt: now(),
        expiresAt: now() + Number(params[6]) * 86400000, completedAt: null
      };
      transfers.set(transfer.id, transfer);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE player_wallets SET balance = balance -')) {
      var debitId = String(params[1]);
      var debitAmount = Number(params[0]);
      if ((balances.get(debitId) || 0) < debitAmount) return [{ affectedRows: 0 }];
      balances.set(debitId, balances.get(debitId) - debitAmount);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE player_wallets SET balance = balance +')) {
      var creditId = String(params[1]);
      if (!balances.has(creditId)) return [{ affectedRows: 0 }];
      balances.set(creditId, balances.get(creditId) + Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO duckcoin_wallet_ledger')) {
      var entryType = sql.includes("'reserve'") ? 'reserve' : sql.includes("'refund'") ? 'refund' : 'transfer_in';
      ledger.push({ transferId: params[0], userId: String(params[1]), entryType: entryType, amount: Number(params[2]) });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO duckcoin_transfer_notifications')) {
      notifications.add(String(params[0]) + ':' + String(params[1]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT t.id, CAST(t.sender_user_id AS CHAR)')) {
      var transferForRead = transfers.get(String(params[0]));
      return [[transferForRead ? transferRow(transferForRead) : undefined].filter(Boolean)];
    }
    if (sql.startsWith('SELECT CAST(sender_user_id AS CHAR) AS senderId')) {
      var transferForAction = transfers.get(String(params[0]));
      return [[transferForAction ? { senderId: transferForAction.senderId, recipientId: transferForAction.recipientId } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('SELECT id, CAST(sender_user_id AS CHAR) AS senderId')) {
      var current = transfers.get(String(params[0]));
      return [[current ? {
        id: current.id,
        senderId: current.senderId,
        recipientId: current.recipientId,
        amount: current.amount,
        status: current.status,
        expiresAt: new Date(current.expiresAt),
        expired: current.expiresAt <= now() ? 1 : 0
      } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('UPDATE player_statistics SET coins_sent')) {
      var sentStats = statistics.get(String(params[1])) || { coinsSent: 0, coinsReceived: 0 };
      sentStats.coinsSent += Number(params[0]);
      statistics.set(String(params[1]), sentStats);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE player_statistics SET coins_received')) {
      var receivedStats = statistics.get(String(params[1])) || { coinsSent: 0, coinsReceived: 0 };
      receivedStats.coinsReceived += Number(params[0]);
      statistics.set(String(params[1]), receivedStats);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT IGNORE INTO player_statistics')) {
      params.forEach(userId => { if (!statistics.has(String(userId))) statistics.set(String(userId), { coinsSent: 0, coinsReceived: 0 }); });
      return [{ affectedRows: params.length }];
    }
    if (sql.startsWith('UPDATE duckcoin_transfers SET status')) {
      var changed = transfers.get(String(params[1]));
      if (!changed || changed.status !== 'pending') return [{ affectedRows: 0 }];
      changed.status = params[0];
      changed.completedAt = now();
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT t.id, CAST(t.sender_user_id AS CHAR) AS senderId')) {
      return [[...transfers.values()].filter(item => item.senderId === String(params[0]) || item.recipientId === String(params[1])).map(transferRow)];
    }
    if (sql.startsWith('SELECT COUNT(*) AS unreadCount')) return [[{ unreadCount: notifications.size }]];
    if (sql.startsWith('UPDATE duckcoin_transfer_notifications')) return [{ affectedRows: 1 }];
    if (sql.startsWith('SELECT id FROM duckcoin_transfers WHERE status')) return [[]];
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

  return { execute: execute, getConnection: async function() { return getConnection(); }, balances: balances, transfers: transfers, ledger: ledger, notifications: notifications, statistics: statistics };
}

test('pending offers reserve funds once and acceptance credits exactly once', async function() {
  var now = 1800000000000;
  var database = makeDatabase(function() { return now; });
  var originalExecute = pool.execute;
  var originalGetConnection = pool.getConnection;
  pool.execute = database.execute;
  pool.getConnection = database.getConnection;
  try {
    var request = { recipientId: '2', amount: 125, message: 'thanks', idempotencyKey: 'send-1' };
    var sent = await transferService.createTransfer('1', request);
    assert.equal(sent.transfer.status, 'pending');
    assert.equal(sent.senderBalance, 875);
    assert.equal(database.balances.get('1') + sent.transfer.amount, 1000);
    assert.equal(database.notifications.size, 1);
    assert.deepEqual(database.ledger.map(item => item.entryType), ['reserve']);

    var replay = await transferService.createTransfer('1', request);
    assert.equal(replay.duplicate, true);
    assert.equal(database.transfers.size, 1);
    assert.equal(database.balances.get('1'), 875);
    await assert.rejects(transferService.createTransfer('1', { ...request, amount: 126 }), error => error.code === 'REQUEST_ID_REUSED');
    await assert.rejects(transferService.transitionTransfer('3', sent.transfer.id, 'accept'), error => error.code === 'NOT_TRANSFER_RECIPIENT');

    var accepted = await transferService.transitionTransfer('2', sent.transfer.id, 'accept');
    assert.equal(accepted.transfer.status, 'accepted');
    assert.equal(database.balances.get('1') + database.balances.get('2'), 1000);
    assert.equal(database.balances.get('2'), 125);
    assert.deepEqual(database.ledger.map(item => item.entryType), ['reserve', 'transfer_in']);
    assert.equal(database.statistics.get('1').coinsSent, 125);
    assert.equal(database.statistics.get('2').coinsReceived, 125);

    var repeatedAcceptance = await transferService.transitionTransfer('2', sent.transfer.id, 'accept');
    assert.equal(repeatedAcceptance.duplicate, true);
    assert.equal(database.balances.get('2'), 125);
    assert.equal(database.ledger.length, 2);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

test('decline and expiry refund a reservation only once; invalid transfers are rejected', async function() {
  var now = 1800000000000;
  var database = makeDatabase(function() { return now; });
  var originalExecute = pool.execute;
  var originalGetConnection = pool.getConnection;
  pool.execute = database.execute;
  pool.getConnection = database.getConnection;
  try {
    await assert.rejects(transferService.createTransfer('1', { recipientId: '1', amount: 1, idempotencyKey: 'self-1' }), error => error.code === 'SELF_TRANSFER');
    await assert.rejects(transferService.createTransfer('1', { recipientId: '2', amount: 0, idempotencyKey: 'zero-1' }), error => error.code === 'INVALID_AMOUNT');
    await assert.rejects(transferService.createTransfer('1', { recipientId: '2', amount: 1001, idempotencyKey: 'funds-1' }), error => error.code === 'INSUFFICIENT_FUNDS');

    var declined = await transferService.createTransfer('1', { recipientId: '2', amount: 100, idempotencyKey: 'decline-1' });
    var declineResult = await transferService.transitionTransfer('2', declined.transfer.id, 'decline');
    assert.equal(declineResult.transfer.status, 'declined');
    assert.equal(database.balances.get('1'), 1000);
    assert.deepEqual(database.ledger.slice(-2).map(item => item.entryType), ['reserve', 'refund']);
    assert.equal((await transferService.transitionTransfer('2', declined.transfer.id, 'decline')).duplicate, true);
    assert.equal(database.balances.get('1'), 1000);

    var expiring = await transferService.createTransfer('1', { recipientId: '3', amount: 200, idempotencyKey: 'expire-1' });
    var expiresAt = database.transfers.get(expiring.transfer.id).expiresAt;
    var early = await transferService.transitionTransfer(null, expiring.transfer.id, 'expire');
    assert.equal(early.transfer.status, 'pending');
    assert.equal(database.balances.get('1'), 800);
    now = expiresAt + 1;
    var expired = await transferService.transitionTransfer(null, expiring.transfer.id, 'expire');
    assert.equal(expired.transfer.status, 'expired');
    assert.equal(database.balances.get('1'), 1000);
    assert.equal((await transferService.transitionTransfer(null, expiring.transfer.id, 'expire')).duplicate, true);
    assert.equal(database.balances.get('1'), 1000);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});