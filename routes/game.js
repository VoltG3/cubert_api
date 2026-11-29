var express = require('express');
var pool = require('../db');
var authRouter = require('./auth');
var playerGameRestrictionService = require('../services/playerGameRestrictionService');
var { createHealingItemService } = require('../services/healingItemService');
var router = express.Router();
var healingItems = createHealingItemService(pool);

function jsonValue(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return undefined;
  if (Object.getPrototypeOf(value) !== Object.prototype && !Array.isArray(value)) return undefined;
  try {
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 16384) return undefined;
  } catch (error) {
    return undefined;
  }
  return value;
}

async function ensureProgress(userId) {
  await pool.execute(
    'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
    [userId]
  );
  var rows = (await pool.execute('SELECT user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions, updated_at FROM player_progress WHERE user_id = ?', [userId]))[0];
  return rows[0];
}

async function getTrustedProgress(userId) {
  var progress = await ensureProgress(userId);
  await pool.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [userId]);
  await pool.execute('INSERT IGNORE INTO player_owned_items (user_id, item_type, item_key) VALUES (?, \'accessory\', \'duck_beak\')', [userId]);
  var walletRows = (await pool.execute('SELECT balance FROM player_wallets WHERE user_id = ?', [userId]))[0];
  var ownedRows = (await pool.execute('SELECT item_type AS itemType, item_key AS itemKey FROM player_owned_items WHERE user_id = ? ORDER BY item_type, item_key', [userId]))[0];
  var healingInventory = await healingItems.getInventory(userId);
  var weapons = new Set(ownedRows.filter(function(item) { return item.itemType === 'weapon'; }).map(function(item) { return item.itemKey; }));
  var hats = new Set(ownedRows.filter(function(item) { return item.itemType === 'hat'; }).map(function(item) { return item.itemKey; }));
  var accessories = new Set(ownedRows.filter(function(item) { return item.itemType === 'accessory'; }).map(function(item) { return item.itemKey; }));
  var stored = progress.player_equpement && typeof progress.player_equpement === 'object' ? progress.player_equpement : {};
  var equipment = {
    weapon: stored.weapon === 'fist' || weapons.has(stored.weapon) ? stored.weapon : 'fist',
    hat: stored.hat === 'none' || hats.has(stored.hat) ? stored.hat : 'none',
    accessory: stored.accessory === 'none' || accessories.has(stored.accessory) ? stored.accessory : 'duck_beak'
  };
  return Object.assign({}, progress, {
    coins: Number(walletRows[0] ? walletRows[0].balance : 0),
    player_inventory: ownedRows.map(function(item) { return item.itemKey; }),
    player_equpement: equipment,
    healing_inventory: healingInventory
  });
}

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: 'Sign-in required.' });
    req.user = session;
    if (req.method !== 'GET') {
      var restriction = await playerGameRestrictionService.getActiveRestriction(session.id);
      if (restriction) return res.status(403).json({ error: { code: 'GAME_RESTRICTED', message: 'Game access is temporarily restricted.', restriction: restriction } });
    }
    next();
  } catch (error) {
    console.error('Game session error:', error.message);
    res.status(500).json({ error: 'Failed to verify the session.' });
  }
});

async function ensureProfile(userId) {
  await pool.execute(
    'INSERT IGNORE INTO player_profiles (user_id, player_color) VALUES (?, \'#00FFFF\')',
    [userId]
  );
  var rows = (await pool.execute('SELECT player_color AS playerColor, updated_at AS updatedAt FROM player_profiles WHERE user_id = ?', [userId]))[0];
  return rows[0];
}

router.get('/profile', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json(await ensureProfile(req.user.id));
  } catch (error) {
    console.error('Profile load error:', error.message);
    res.status(500).json({ error: 'Failed to load player profile.' });
  }
});

router.get('/arena-settings', async function(req, res) {
  try {
    var rows = (await pool.execute('SELECT arena_key AS arenaKey, max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, configuration_version AS configurationVersion FROM arena_settings WHERE arena_key = ?', ['arena']))[0];
    if (!rows[0]) return res.status(404).json({ error: 'Arena settings were not found.' });
    res.set('Cache-Control', 'no-store').json(rows[0]);
  } catch (error) {
    console.error('Arena settings load error:', error.message);
    res.status(500).json({ error: 'Failed to load arena settings.' });
  }
});

router.get('/weapon-settings', async function(req, res) {
  try {
    var rows = (await pool.execute('SELECT w.weapon_key AS weaponKey, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id WHERE w.is_active = 1 ORDER BY w.sort_order, w.id'))[0];
    res.set('Cache-Control', 'no-store').json({ data: rows });
  } catch (error) {
    console.error('Weapon settings load error:', error.message);
    res.status(500).json({ error: 'Failed to load weapon settings.' });
  }
});

router.put('/profile', async function(req, res) {
  var playerColor = req.body && req.body.playerColor;
  if (typeof playerColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(playerColor)) {
    return res.status(400).json({ error: 'Player color must be a #RRGGBB value.' });
  }
  try {
    await pool.execute(
      'INSERT INTO player_profiles (user_id, player_color) VALUES (?, ?) ON DUPLICATE KEY UPDATE player_color = VALUES(player_color)',
      [req.user.id, playerColor.toUpperCase()]
    );
    res.set('Cache-Control', 'no-store').json(await ensureProfile(req.user.id));
  } catch (error) {
    console.error('Profile save error:', error.message);
    res.status(500).json({ error: 'Failed to save player profile.' });
  }
});

router.get('/items', async function(req, res) {
  try {
    res.set('Cache-Control', 'no-store').json({ inventory: await healingItems.getInventory(req.user.id) });
  } catch (error) {
    console.error('Healing inventory load error:', error.message);
    res.status(500).json({ error: 'Failed to load healing inventory.' });
  }
});

router.post('/items/purchase', async function(req, res) {
  var body = req.body || {};
  try {
    var result = await healingItems.purchase(req.user.id, body.itemKey, body.quantity, body.requestId);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Healing item purchase error:', error.message);
    res.status(500).json({ error: 'Failed to purchase healing item.' });
  }
});

router.post('/items/consume', async function(req, res) {
  var body = req.body || {};
  try {
    var result = await healingItems.consume(req.user.id, body.itemKey, body.requestId);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Healing item use error:', error.message);
    res.status(500).json({ error: 'Failed to use healing item.' });
  }
});

router.post('/purchase', async function(req, res) {
  var body = req.body || {};
  var table = body.itemType === 'weapon' ? 'weapons' : body.itemType === 'hat' ? 'hats' : body.itemType === 'accessory' ? 'accessories' : null;
  var keyColumn = body.itemType === 'weapon' ? 'weapon_key' : body.itemType === 'hat' ? 'hat_key' : body.itemType === 'accessory' ? 'accessory_key' : null;
  if (!table || typeof body.itemKey !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(body.itemKey)) {
    return res.status(400).json({ error: 'Purchase item is invalid.' });
  }
  var connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [req.user.id]
    );
    await connection.execute('INSERT IGNORE INTO player_owned_items (user_id, item_type, item_key) VALUES (?, \'accessory\', \'duck_beak\')', [req.user.id]);
    await connection.execute('INSERT IGNORE INTO player_wallets (user_id, balance) VALUES (?, 0)', [req.user.id]);
    var progressRows = (await connection.execute('SELECT balance FROM player_wallets WHERE user_id = ? FOR UPDATE', [req.user.id]))[0];
    var itemRows = (await connection.execute('SELECT price FROM ' + table + ' WHERE ' + keyColumn + ' = ? AND is_active = 1 FOR UPDATE', [body.itemKey]))[0];
    if (!itemRows[0]) {
      await connection.rollback();
      return res.status(404).json({ error: 'Purchase item is unavailable.' });
    }
    var ownershipRows = (await connection.execute(
      'SELECT item_key FROM player_owned_items WHERE user_id = ? AND item_type = ? AND item_key = ? FOR UPDATE',
      [req.user.id, body.itemType, body.itemKey]
    ))[0];
    var alreadyOwned = ownershipRows.length > 0;
    var balance = Number(progressRows[0].balance);
    var price = Number(itemRows[0].price);
    if (alreadyOwned) {
      var ownedItems = (await connection.execute('SELECT item_key FROM player_owned_items WHERE user_id = ? ORDER BY item_type, item_key', [req.user.id]))[0];
      await connection.commit();
      return res.set('Cache-Control', 'no-store').json({ balance: balance, inventory: ownedItems.map(function(item) { return item.item_key; }), alreadyOwned: true });
    }
    if (price <= 0) {
      await connection.rollback();
      return res.status(400).json({ error: 'Starter items do not need to be purchased.' });
    }
    if (balance < price) {
      await connection.rollback();
      return res.status(409).json({ error: 'Not enough duckcoins.' });
    }
    await connection.execute('INSERT INTO player_owned_items (user_id, item_type, item_key) VALUES (?, ?, ?)', [req.user.id, body.itemType, body.itemKey]);
    await connection.execute('UPDATE player_wallets SET balance = balance - ? WHERE user_id = ?', [price, req.user.id]);
    await connection.execute('INSERT IGNORE INTO player_statistics (user_id) VALUES (?)', [req.user.id]);
    await connection.execute('UPDATE player_statistics SET coins_spent = coins_spent + ? WHERE user_id = ?', [price, req.user.id]);
    var ownedItems = (await connection.execute('SELECT item_key FROM player_owned_items WHERE user_id = ? ORDER BY item_type, item_key', [req.user.id]))[0];
    await connection.commit();
    res.set('Cache-Control', 'no-store').json({ balance: balance - price, inventory: ownedItems.map(function(item) { return item.item_key; }), alreadyOwned: false });
  } catch (error) {
    if (connection) try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
    console.error('Purchase error:', error.message);
    res.status(500).json({ error: 'Failed to purchase item.' });
  } finally {
    if (connection) connection.release();
  }
});

router.get('/progress', async function(req, res) {
  try {
    var progress = await getTrustedProgress(req.user.id);
    res.set('Cache-Control', 'no-store').json(progress);
  } catch (error) {
    console.error('Progress load error:', error.message);
    res.status(500).json({ error: 'Failed to load game progress.' });
  }
});

router.put('/progress', async function(req, res) {
  var body = req.body || {};
  if (Object.keys(body).some(function(key) { return key !== 'player_equpement'; })) {
    return res.status(400).json({ error: 'Wallet, inventory, and mission progress are server-managed.' });
  }
  var equipment = jsonValue(body.player_equpement);
  if (!equipment || Array.isArray(equipment) || typeof equipment !== 'object' || Object.keys(equipment).some(function(key) { return !['weapon', 'hat', 'accessory'].includes(key); }) || Object.values(equipment).some(function(value) { return typeof value !== 'string' || value.length > 64; })) {
    return res.status(400).json({ error: 'Progress data is invalid.' });
  }
  var connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.execute(
      'INSERT IGNORE INTO player_progress (user_id, coins, player_inventory, player_equpement, player_missions, multiplayer_sessions) VALUES (?, 0, JSON_ARRAY(), JSON_OBJECT(), JSON_OBJECT(), JSON_ARRAY())',
      [req.user.id]
    );
    await connection.execute('INSERT IGNORE INTO player_owned_items (user_id, item_type, item_key) VALUES (?, \'accessory\', \'duck_beak\')', [req.user.id]);
    var rows = (await connection.execute('SELECT player_equpement AS equipment FROM player_progress WHERE user_id = ? FOR UPDATE', [req.user.id]))[0];
    var currentEquipment = rows[0].equipment && typeof rows[0].equipment === 'object' ? rows[0].equipment : {};
    var nextEquipment = Object.assign({}, currentEquipment, equipment);
    var weaponIsValid = nextEquipment.weapon === undefined || nextEquipment.weapon === 'fist';
    if (!weaponIsValid) {
      var weaponOwned = (await connection.execute('SELECT item_key FROM player_owned_items WHERE user_id = ? AND item_type = \'weapon\' AND item_key = ?', [req.user.id, nextEquipment.weapon]))[0];
      var weaponExists = (await connection.execute('SELECT id FROM weapons WHERE weapon_key = ?', [nextEquipment.weapon]))[0];
      weaponIsValid = weaponOwned.length > 0 && weaponExists.length > 0;
    }
    var hatIsValid = nextEquipment.hat === undefined || nextEquipment.hat === 'none';
    if (!hatIsValid) {
      var hatOwned = (await connection.execute('SELECT item_key FROM player_owned_items WHERE user_id = ? AND item_type = \'hat\' AND item_key = ?', [req.user.id, nextEquipment.hat]))[0];
      var hatExists = (await connection.execute('SELECT id FROM hats WHERE hat_key = ?', [nextEquipment.hat]))[0];
      hatIsValid = hatOwned.length > 0 && hatExists.length > 0;
    }
    var accessoryIsValid = nextEquipment.accessory === undefined || nextEquipment.accessory === 'none';
    if (!accessoryIsValid) {
      var accessoryOwned = (await connection.execute('SELECT item_key FROM player_owned_items WHERE user_id = ? AND item_type = \'accessory\' AND item_key = ?', [req.user.id, nextEquipment.accessory]))[0];
      var accessoryExists = (await connection.execute('SELECT id FROM accessories WHERE accessory_key = ? AND is_active = 1', [nextEquipment.accessory]))[0];
      accessoryIsValid = accessoryOwned.length > 0 && accessoryExists.length > 0;
    }
    if (!weaponIsValid || !hatIsValid || !accessoryIsValid) {
      await connection.rollback();
      return res.status(403).json({ error: 'Equipment must be owned by this player.' });
    }
    await connection.execute('UPDATE player_progress SET player_equpement = CAST(? AS JSON) WHERE user_id = ?', [JSON.stringify(nextEquipment), req.user.id]);
    await connection.commit();
    res.set('Cache-Control', 'no-store').json(await getTrustedProgress(req.user.id));
  } catch (error) {
    if (connection) try { await connection.rollback(); } catch (rollbackError) { /* preserve the original error */ }
    console.error('Progress save error:', error.message);
    res.status(500).json({ error: 'Failed to save game progress.' });
  } finally {
    if (connection) connection.release();
  }
});

module.exports = router;