var pool = require('../db');

var ITEM_KEY = /^[a-zA-Z0-9_-]{1,64}$/;
var REQUEST_ID = /^[a-zA-Z0-9-]{8,64}$/;

function serviceError(message, status) {
  var error = new Error(message);
  error.status = status;
  return error;
}

function parseResponse(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch (error) { return null; }
  }
  return value && typeof value === 'object' ? value : null;
}

function normalizeQuantity(value, maximum) {
  var quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= maximum ? quantity : null;
}

function createHealingItemService(database) {
  database = database || pool;

  async function getInventory(userId, connection) {
    return (await (connection || database).execute(
      'SELECT item_key AS itemKey, quantity FROM player_healing_inventory WHERE user_id = ? ORDER BY item_key',
      [userId]
    ))[0].map(function(row) { return { itemKey: row.itemKey, quantity: Number(row.quantity) }; });
  }

  async function lockAccount(connection, userId) {
    await connection.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [userId]);
    var rows = (await connection.execute('SELECT balance FROM player_wallets WHERE user_id = ? FOR UPDATE', [userId]))[0];
    return Number(rows[0] && rows[0].balance) || 0;
  }

  async function findReceipt(connection, userId, requestId, action, itemKey, quantity) {
    var rows = (await connection.execute(
      'SELECT action, item_key AS itemKey, quantity, response_json AS responseJson FROM healing_item_transactions WHERE user_id = ? AND request_id = ? FOR UPDATE',
      [userId, requestId]
    ))[0];
    if (!rows[0]) return null;
    if (rows[0].action !== action || rows[0].itemKey !== itemKey || Number(rows[0].quantity) !== quantity) {
      throw serviceError('Request identifier was already used for a different item action.', 409);
    }
    var response = parseResponse(rows[0].responseJson);
    if (!response) throw new Error('Stored item transaction response is invalid.');
    return Object.assign({}, response, { duplicate: true });
  }

  async function saveReceipt(connection, userId, requestId, action, itemKey, quantity, balance, response) {
    await connection.execute(
      'INSERT INTO healing_item_transactions (user_id, request_id, action, item_key, quantity, balance_after, response_json) VALUES (?, ?, ?, ?, ?, ?, CAST(? AS JSON))',
      [userId, requestId, action, itemKey, quantity, balance, JSON.stringify(response)]
    );
  }

  async function purchase(userId, itemKey, quantityValue, requestId) {
    var quantity = normalizeQuantity(quantityValue, 99);
    if (typeof itemKey !== 'string' || !ITEM_KEY.test(itemKey) || !quantity || typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) {
      throw serviceError('Healing item purchase is invalid.', 400);
    }
    var connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      var balance = await lockAccount(connection, userId);
      var receipt = await findReceipt(connection, userId, requestId, 'purchase', itemKey, quantity);
      if (receipt) {
        await connection.commit();
        return receipt;
      }
      var items = (await connection.execute(
        'SELECT price, heal_amount AS healAmount FROM healing_items WHERE item_key = ? AND is_active = 1 FOR UPDATE',
        [itemKey]
      ))[0];
      if (!items[0]) throw serviceError('Healing item is unavailable.', 404);
      var price = Number(items[0].price);
      var totalPrice = price * quantity;
      if (!Number.isSafeInteger(totalPrice) || totalPrice <= 0) throw serviceError('Healing item price is invalid.', 400);
      if (balance < totalPrice) throw serviceError('Not enough duckcoins.', 409);
      await connection.execute(
        'INSERT INTO player_healing_inventory (user_id, item_key, quantity) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)',
        [userId, itemKey, quantity]
      );
      var update = (await connection.execute(
        'UPDATE player_wallets SET balance = balance - ? WHERE user_id = ? AND balance >= ?',
        [totalPrice, userId, totalPrice]
      ))[0];
      if (update.affectedRows !== 1) throw serviceError('Not enough duckcoins.', 409);
      await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [userId]);
      await connection.execute('UPDATE player_statistics SET coins_spent = coins_spent + ? WHERE user_id = ?', [totalPrice, userId]);
      var nextBalance = balance - totalPrice;
      var inventory = await getInventory(userId, connection);
      var response = { itemKey: itemKey, quantity: quantity, healAmount: Number(items[0].healAmount), balance: nextBalance, inventory: inventory, message: quantity === 1 ? 'Healing item purchased.' : 'Healing items purchased.' };
      await saveReceipt(connection, userId, requestId, 'purchase', itemKey, quantity, nextBalance, response);
      await connection.commit();
      return response;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function consume(userId, itemKey, requestId, quantityValue) {
    var quantity = quantityValue === undefined ? 1 : normalizeQuantity(quantityValue, 99);
    if (typeof itemKey !== 'string' || !ITEM_KEY.test(itemKey) || typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || !quantity) {
      throw serviceError('Healing item use is invalid.', 400);
    }
    var connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      var balance = await lockAccount(connection, userId);
      var receipt = await findReceipt(connection, userId, requestId, 'consume', itemKey, quantity);
      if (receipt) {
        await connection.commit();
        return receipt;
      }
      var itemRows = (await connection.execute(
        'SELECT heal_amount AS healAmount FROM healing_items WHERE item_key = ? AND is_active = 1 FOR UPDATE',
        [itemKey]
      ))[0];
      if (!itemRows[0]) throw serviceError('Healing item is unavailable.', 404);
      var stockRows = (await connection.execute(
        'SELECT quantity FROM player_healing_inventory WHERE user_id = ? AND item_key = ? FOR UPDATE',
        [userId, itemKey]
      ))[0];
      if (!stockRows[0] || Number(stockRows[0].quantity) < quantity) throw serviceError('No healing items remain.', 409);
      var remaining = Number(stockRows[0].quantity) - quantity;
      if (remaining === 0) await connection.execute('DELETE FROM player_healing_inventory WHERE user_id = ? AND item_key = ?', [userId, itemKey]);
      else await connection.execute('UPDATE player_healing_inventory SET quantity = ? WHERE user_id = ? AND item_key = ?', [remaining, userId, itemKey]);
      var inventory = await getInventory(userId, connection);
      var response = { itemKey: itemKey, quantity: remaining, consumedQuantity: quantity, healAmount: Number(itemRows[0].healAmount), balance: balance, inventory: inventory, message: quantity === 1 ? 'Healing item used.' : 'Healing items used.' };
      await saveReceipt(connection, userId, requestId, 'consume', itemKey, quantity, balance, response);
      await connection.commit();
      return response;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function recordArenaResult(userId, requestId, arenaResult) {
    var connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      await lockAccount(connection, userId);
      var rows = (await connection.execute(
        'SELECT response_json AS responseJson FROM healing_item_transactions WHERE user_id = ? AND request_id = ? AND action = \'consume\' FOR UPDATE',
        [userId, requestId]
      ))[0];
      if (!rows[0]) throw serviceError('Healing item receipt is unavailable.', 409);
      var response = parseResponse(rows[0].responseJson);
      if (!response) throw new Error('Stored item transaction response is invalid.');
      if (!response.arenaResult) {
        response.arenaResult = arenaResult;
        await connection.execute(
          'UPDATE healing_item_transactions SET response_json = CAST(? AS JSON) WHERE user_id = ? AND request_id = ?',
          [JSON.stringify(response), userId, requestId]
        );
      }
      await connection.commit();
      return response.arenaResult;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function claim(userId, worldId, pickupId, itemKey) {
    if (typeof worldId !== 'string' || !/^[a-f0-9-]{36}$/i.test(worldId) || typeof pickupId !== 'string' || pickupId.length < 1 || pickupId.length > 255 ||
      typeof itemKey !== 'string' || !ITEM_KEY.test(itemKey)) throw serviceError('Healing pickup claim is invalid.', 400);
    var connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      var balance = await lockAccount(connection, userId);
      var itemRows = (await connection.execute('SELECT item_key FROM healing_items WHERE item_key = ? AND is_active = 1 FOR UPDATE', [itemKey]))[0];
      if (!itemRows[0]) throw serviceError('Healing item is unavailable.', 404);
      await connection.execute(
        'INSERT INTO world_healing_item_claims (world_id, pickup_id, user_id, item_key) VALUES (?, ?, ?, ?)',
        [worldId, pickupId, userId, itemKey]
      );
      await connection.execute(
        'INSERT INTO player_healing_inventory (user_id, item_key, quantity) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE quantity = quantity + 1',
        [userId, itemKey]
      );
      var inventory = await getInventory(userId, connection);
      var result = { worldId: worldId, pickupId: pickupId, collectorId: String(userId), itemKey: itemKey, quantity: 1, balance: balance, inventory: inventory, message: 'Healing item collected.' };
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
      if (error.code === 'ER_DUP_ENTRY') {
        var claims = (await database.execute(
          'SELECT user_id AS userId, item_key AS itemKey FROM world_healing_item_claims WHERE world_id = ? AND pickup_id = ?',
          [worldId, pickupId]
        ))[0];
        if (claims[0]) return { worldId: worldId, pickupId: pickupId, collectorId: String(claims[0].userId), itemKey: claims[0].itemKey, alreadyCollected: true };
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  return { getInventory: getInventory, purchase: purchase, consume: consume, recordArenaResult: recordArenaResult, claim: claim };
}

module.exports = { createHealingItemService: createHealingItemService, normalizeQuantity: normalizeQuantity };