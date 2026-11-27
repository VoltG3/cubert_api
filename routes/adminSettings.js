var express = require('express');
var pool = require('../db');
var authRouter = require('./auth');
var { WEAPON_VISUALS } = require('../game/weaponVisuals');
var router = express.Router();

var EFFECT_KEYS = new Set(Object.keys(WEAPON_VISUALS).map(function(weaponKey) { return WEAPON_VISUALS[weaponKey].effectKey; }));
var COSMETIC_EFFECT_KEYS = new Set(['energy_mark', 'frost_overlay', 'electric_overlay', 'cosmic_overlay', 'impact_flash', 'pixel_marks']);
var AUDIO_TYPES = new Set(['sine', 'square', 'sawtooth', 'triangle']);

function safeInteger(value, minimum, maximum) {
  var number = Number(value);
  return Number.isSafeInteger(number) && number >= minimum && number <= maximum ? number : null;
}

function validRecipe(recipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe) || !Array.isArray(recipe.events) || !recipe.events.length || recipe.events.length > 32) return null;
  var events = [];
  var duration = 0;
  for (var event of recipe.events) {
    if (!event || typeof event !== 'object' || !['oscillator', 'noise'].includes(event.kind)) return null;
    var eventDuration = safeInteger(event.durationMs, 1, 10000);
    var delayMs = event.delayMs === undefined ? 0 : safeInteger(event.delayMs, 0, 10000);
    var volume = Number(event.volume);
    if (eventDuration === null || delayMs === null || !Number.isFinite(volume) || volume < 0 || volume > 1) return null;
    var normalized = { kind: event.kind, durationMs: eventDuration, delayMs: delayMs, volume: volume };
    if (event.kind === 'oscillator') {
      var frequency = Number(event.frequency);
      var endFrequency = event.endFrequency === undefined ? null : Number(event.endFrequency);
      if (!Number.isFinite(frequency) || frequency < 1 || frequency > 20000 ||
        (endFrequency !== null && (!Number.isFinite(endFrequency) || endFrequency < 1 || endFrequency > 20000)) || !AUDIO_TYPES.has(event.type)) return null;
      normalized.frequency = frequency;
      if (endFrequency !== null) normalized.endFrequency = endFrequency;
      normalized.type = event.type;
    }
    duration = Math.max(duration, delayMs + eventDuration);
    events.push(normalized);
  }
  if (duration > 20000 || Buffer.byteLength(JSON.stringify({ events: events }), 'utf8') > 16384) return null;
  return { recipe: { events: events }, durationMs: duration };
}

router.use(async function(req, res, next) {
  try {
    var session = await authRouter.validateSessionToken(req.cookies.cubert_session);
    if (!session) return res.status(401).json({ error: 'Sign-in required.' });
    var rows = (await pool.execute('SELECT user_role FROM users WHERE id = ? AND is_active = 1', [session.id]))[0];
    if (!rows[0]) return res.status(401).json({ error: 'Sign-in required.' });
    if (rows[0].user_role !== 'admin') return res.status(403).json({ error: 'Administrator access is required.' });
    req.user = session;
    next();
  } catch (error) {
    console.error('Admin settings authorization error:', error.message);
    res.status(500).json({ error: 'Could not verify administrator access.' });
  }
});

router.get('/arena', async function(req, res) {
  try {
    var rows = (await pool.execute('SELECT arena_key AS arenaKey, max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, configuration_version AS configurationVersion, updated_at AS updatedAt FROM arena_settings WHERE arena_key = ?', ['arena']))[0];
    if (!rows[0]) return res.status(404).json({ error: 'Arena settings were not found.' });
    res.json(rows[0]);
  } catch (error) {
    console.error('Admin arena settings error:', error.message);
    res.status(500).json({ error: 'Could not load arena settings.' });
  }
});

router.put('/arena', async function(req, res) {
  var body = req.body || {};
  var currentRows;
  try {
    currentRows = (await pool.execute('SELECT max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs FROM arena_settings WHERE arena_key = ?', ['arena']))[0];
    if (!currentRows[0]) return res.status(404).json({ error: 'Arena settings were not found.' });
    var current = currentRows[0];
    var maxHp = body.maxHp === undefined ? Number(current.maxHp) : safeInteger(body.maxHp, 1, 1000);
    var respawnDelayMs = body.respawnDelayMs === undefined ? Number(current.respawnDelayMs) : safeInteger(body.respawnDelayMs, 100, 60000);
    var spawnProtectionMs = body.spawnProtectionMs === undefined ? Number(current.spawnProtectionMs) : safeInteger(body.spawnProtectionMs, 0, 30000);
    if ([maxHp, respawnDelayMs, spawnProtectionMs].some(value => value === null) ||
      !['maxHp', 'respawnDelayMs', 'spawnProtectionMs'].some(key => body[key] !== undefined)) {
      return res.status(400).json({ error: 'Arena settings are invalid.' });
    }
    await pool.execute('UPDATE arena_settings SET max_hp = ?, respawn_delay_ms = ?, spawn_protection_ms = ?, configuration_version = configuration_version + 1 WHERE arena_key = ?', [maxHp, respawnDelayMs, spawnProtectionMs, 'arena']);
    var rows = (await pool.execute('SELECT arena_key AS arenaKey, max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, configuration_version AS configurationVersion, updated_at AS updatedAt FROM arena_settings WHERE arena_key = ?', ['arena']))[0];
    res.json(rows[0]);
  } catch (error) {
    console.error('Admin arena settings update error:', error.message);
    res.status(500).json({ error: 'Could not update arena settings.' });
  }
});

router.get('/weapons', async function(req, res) {
  try {
    var rows = (await pool.execute('SELECT w.weapon_key AS weaponKey, w.name, w.icon, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey, s.sound_key AS soundKey, s.recipe_json AS soundRecipe, s.duration_ms AS soundDurationMs, s.volume AS soundVolume FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id LEFT JOIN sounds s ON s.id = w.attack_sound_id WHERE w.is_active = 1 ORDER BY w.sort_order, w.id'))[0];
    res.json({ data: rows });
  } catch (error) {
    console.error('Admin weapon settings error:', error.message);
    res.status(500).json({ error: 'Could not load weapon settings.' });
  }
});

router.put('/weapons/:weaponKey', async function(req, res) {
  var weaponKey = req.params.weaponKey;
  if (typeof weaponKey !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(weaponKey)) return res.status(400).json({ error: 'Weapon key is invalid.' });
  var body = req.body || {};
  var connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    var rows = (await connection.execute('SELECT w.id AS weaponId, w.weapon_key AS weaponKey, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey, w.attack_sound_id AS soundId FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id WHERE w.weapon_key = ? AND w.is_active = 1 FOR UPDATE', [weaponKey]))[0];
    if (!rows[0]) {
      await connection.rollback();
      return res.status(404).json({ error: 'Weapon settings were not found.' });
    }
    var current = rows[0];
    var maxCharges = body.maxCharges === undefined ? Number(current.maxCharges) : safeInteger(body.maxCharges, 1, 100);
    var rechargeMs = body.rechargeMs === undefined ? Number(current.rechargeMs) : safeInteger(body.rechargeMs, 100, 600000);
    var attackCooldownMs = body.attackCooldownMs === undefined ? Number(current.attackCooldownMs) : safeInteger(body.attackCooldownMs, 0, 120000);
    var effectDurationMs = body.effectDurationMs === undefined ? Number(current.effectDurationMs) : safeInteger(body.effectDurationMs, 1, 60000);
    var activationDelayMs = body.activationDelayMs === undefined ? Number(current.activationDelayMs) : safeInteger(body.activationDelayMs, 0, 10000);
    var effectKey = body.effectKey === undefined ? current.effectKey : body.effectKey;
    var cosmeticEffectKey = body.cosmeticEffectKey === undefined ? current.cosmeticEffectKey : body.cosmeticEffectKey;
    var soundRecipe = body.soundRecipe === undefined ? null : validRecipe(body.soundRecipe);
    var allowedFields = ['maxCharges', 'rechargeMs', 'attackCooldownMs', 'effectDurationMs', 'activationDelayMs', 'effectKey', 'cosmeticEffectKey', 'soundRecipe'];
    if (!Object.keys(body).some(key => allowedFields.includes(key)) ||
      [maxCharges, rechargeMs, attackCooldownMs, effectDurationMs, activationDelayMs].some(value => value === null) ||
      typeof effectKey !== 'string' || !EFFECT_KEYS.has(effectKey) || effectKey !== WEAPON_VISUALS[weaponKey].effectKey ||
      typeof cosmeticEffectKey !== 'string' || !COSMETIC_EFFECT_KEYS.has(cosmeticEffectKey) ||
      (body.soundRecipe !== undefined && !soundRecipe)) {
      await connection.rollback();
      return res.status(400).json({ error: 'Weapon settings are invalid.' });
    }
    await connection.execute('UPDATE weapon_behavior_settings SET max_charges = ?, recharge_ms = ?, attack_cooldown_ms = ?, effect_duration_ms = ?, activation_delay_ms = ?, configuration_version = configuration_version + 1 WHERE weapon_id = ?', [maxCharges, rechargeMs, attackCooldownMs, effectDurationMs, activationDelayMs, current.weaponId]);
    await connection.execute('UPDATE weapon_visual_settings SET effect_key = ?, cosmetic_effect_key = ?, configuration_version = configuration_version + 1 WHERE weapon_id = ?', [effectKey, cosmeticEffectKey, current.weaponId]);
    if (soundRecipe) {
      await connection.execute('UPDATE sounds SET recipe_json = CAST(? AS JSON), duration_ms = ? WHERE id = ? AND is_active = 1', [JSON.stringify(soundRecipe.recipe), soundRecipe.durationMs, current.soundId]);
    }
    await connection.commit();
    var updatedRows = (await pool.execute('SELECT w.weapon_key AS weaponKey, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey, s.sound_key AS soundKey, s.recipe_json AS soundRecipe, s.duration_ms AS soundDurationMs FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id LEFT JOIN sounds s ON s.id = w.attack_sound_id WHERE w.weapon_key = ?', [weaponKey]))[0];
    res.json(updatedRows[0]);
  } catch (error) {
    if (connection) await connection.rollback().catch(function() {});
    console.error('Admin weapon settings update error:', error.message);
    res.status(500).json({ error: 'Could not update weapon settings.' });
  } finally {
    if (connection) connection.release();
  }
});

module.exports = router;