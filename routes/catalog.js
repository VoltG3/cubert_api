var express = require('express');
var pool = require('../db');
var router = express.Router();

function parseJson(value, fallback) {
  if (typeof value !== 'string') return value === undefined || value === null ? fallback : value;
  try { return JSON.parse(value); } catch (error) { return fallback; }
}

function booleanValue(value) {
  return value === true || value === 1 || value === '1';
}

router.get('/weapons', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT w.weapon_key AS weaponKey, w.name, w.icon, w.price, w.weapon_type AS weaponType, w.damage, w.attack_range AS attackRange, w.cooldown_ticks AS cooldownTicks, w.projectile_speed AS projectileSpeed, w.projectile_count AS projectileCount, w.projectile_color AS projectileColor, w.is_big_projectile AS isBigProjectile, s.id AS soundId, s.sound_key AS soundKey, s.name AS soundName, s.sound_type AS soundType, s.asset_path AS assetPath, s.synth_key AS synthKey, s.volume, s.recipe_json AS recipeJson, s.duration_ms AS durationMs FROM weapons w LEFT JOIN sounds s ON s.id = w.attack_sound_id AND s.is_active = 1 WHERE w.is_active = 1 ORDER BY w.sort_order, w.id'
    ))[0];
    var data = rows.map(function(row) {
      return {
        weaponKey: row.weaponKey,
        name: row.name,
        icon: row.icon,
        price: row.price,
        weaponType: row.weaponType,
        damage: row.damage,
        attackRange: row.attackRange,
        cooldownTicks: row.cooldownTicks,
        projectileSpeed: row.projectileSpeed,
        projectileCount: row.projectileCount,
        projectileColor: row.projectileColor,
        isBigProjectile: booleanValue(row.isBigProjectile),
        attackSound: row.soundId === null ? null : {
          soundId: row.soundId,
          soundKey: row.soundKey,
          name: row.soundName,
          soundType: row.soundType,
          assetPath: row.assetPath,
          synthKey: row.synthKey,
          volume: Number(row.volume),
          recipe: parseJson(row.recipeJson, null),
          durationMs: row.durationMs === null || row.durationMs === undefined ? null : Number(row.durationMs)
        }
      };
    });
    res.set('Cache-Control', 'public, max-age=300').json({ data: data });
  } catch (error) {
    console.error('Weapon catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load weapon catalog.' });
  }
});

router.get('/hats', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT hat_key AS hatKey, name, price, render_key AS renderKey FROM hats WHERE is_active = 1 ORDER BY sort_order, id'
    ))[0];
    var data = rows.map(function(row) {
      return { hatKey: row.hatKey, name: row.name, price: row.price, renderKey: row.renderKey };
    });
    res.set('Cache-Control', 'public, max-age=300').json({ data: data });
  } catch (error) {
    console.error('Hat catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load hat catalog.' });
  }
});

router.get('/sounds', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT sound_key AS soundKey, name, asset_path AS assetPath, sound_type AS soundType, synth_key AS synthKey, volume, recipe_json AS recipeJson, duration_ms AS durationMs FROM sounds WHERE is_active = 1 ORDER BY id'
    ))[0];
    var musicRows = (await pool.execute(
      'SELECT sequence_key AS sequenceKey, name, interval_ms AS intervalMs, sequence_json AS sequenceJson FROM music_sequences ORDER BY sequence_key'
    ))[0];
    res.set('Cache-Control', 'public, max-age=300').json({
      data: rows.map(function(row) {
        return {
          soundKey: row.soundKey,
          name: row.name,
          assetPath: row.assetPath,
          soundType: row.soundType,
          synthKey: row.synthKey,
          volume: Number(row.volume),
          recipe: parseJson(row.recipeJson, null),
          durationMs: row.durationMs === null || row.durationMs === undefined ? null : Number(row.durationMs),
          aliases: row.soundKey === 'err' ? ['error'] : []
        };
      }),
      music: musicRows.map(function(row) {
        return { sequenceKey: row.sequenceKey, name: row.name, intervalMs: Number(row.intervalMs), sequence: parseJson(row.sequenceJson, {}) };
      })
    });
  } catch (error) {
    console.error('Sound catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load sound catalog.' });
  }
});

router.get('/objects', async function(req, res) {
  try {
    var results = await Promise.all([
      pool.execute('SELECT id, `key` AS categoryKey, name, description FROM object_categories ORDER BY id'),
      pool.execute('SELECT d.object_key AS objectKey, c.`key` AS categoryKey, d.name, d.description, d.render_type AS renderType, d.icon_key AS iconKey, d.color, d.width, d.height, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.is_active AS isActive, d.properties_json AS propertiesJson FROM game_object_definitions d JOIN object_categories c ON c.id = d.category_id WHERE d.is_active = 1 ORDER BY c.id, d.object_key')
    ]);
    res.set('Cache-Control', 'public, max-age=300').json({
      categories: results[0][0].map(function(row) {
        return { id: row.id, key: row.categoryKey, name: row.name, description: row.description };
      }),
      definitions: results[1][0].map(function(row) {
        return {
          objectKey: row.objectKey,
          categoryKey: row.categoryKey,
          name: row.name,
          description: row.description,
          renderType: row.renderType,
          iconKey: row.iconKey,
          color: row.color,
          width: row.width === null ? null : Number(row.width),
          height: row.height === null ? null : Number(row.height),
          isSolid: booleanValue(row.isSolid),
          isCollectible: booleanValue(row.isCollectible),
          isHazard: booleanValue(row.isHazard),
          isActive: booleanValue(row.isActive),
          properties: parseJson(row.propertiesJson, {})
        };
      })
    });
  } catch (error) {
    console.error('Object catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load object catalog.' });
  }
});

router.get('/levels', async function(req, res) {
  try {
    var results = await Promise.all([
      pool.execute('SELECT level_key AS levelKey, name, generation_type AS generationType, world_width AS worldWidth, settings_json AS settingsJson FROM game_levels ORDER BY id'),
      pool.execute('SELECT l.level_key AS levelKey, d.object_key AS objectKey, p.x, p.y, p.width_override AS widthOverride, p.height_override AS heightOverride, p.properties_json AS propertiesJson, p.sort_order AS sortOrder FROM level_object_placements p JOIN game_levels l ON l.id = p.level_id JOIN game_object_definitions d ON d.id = p.object_definition_id ORDER BY l.id, p.sort_order')
    ]);
    var placements = results[1][0].reduce(function(byLevel, row) {
      if (!byLevel[row.levelKey]) byLevel[row.levelKey] = [];
      byLevel[row.levelKey].push({
        objectKey: row.objectKey,
        x: Number(row.x),
        y: row.y === null ? null : Number(row.y),
        width: row.widthOverride === null ? null : Number(row.widthOverride),
        height: row.heightOverride === null ? null : Number(row.heightOverride),
        properties: parseJson(row.propertiesJson, null),
        sortOrder: Number(row.sortOrder)
      });
      return byLevel;
    }, {});
    res.set('Cache-Control', 'public, max-age=300').json({ data: results[0][0].map(function(row) {
      return {
        levelKey: row.levelKey,
        name: row.name,
        generationType: row.generationType,
        worldWidth: row.worldWidth === null ? null : Number(row.worldWidth),
        settings: parseJson(row.settingsJson, {}),
        placements: placements[row.levelKey] || []
      };
    }) });
  } catch (error) {
    console.error('Level catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load level catalog.' });
  }
});

router.get('/generation-patterns', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT l.level_key AS levelKey, p.pattern_key AS patternKey, p.name, p.weight, p.is_active AS isActive, p.pattern_json AS patternJson FROM generation_patterns p JOIN game_levels l ON l.id = p.level_id ORDER BY l.id, p.weight DESC, p.pattern_key'
    ))[0];
    res.set('Cache-Control', 'public, max-age=300').json({ data: rows.map(function(row) {
      return {
        levelKey: row.levelKey,
        patternKey: row.patternKey,
        name: row.name,
        weight: Number(row.weight),
        isActive: booleanValue(row.isActive),
        pattern: parseJson(row.patternJson, {})
      };
    }) });
  } catch (error) {
    console.error('Generation pattern catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load generation patterns.' });
  }
});

module.exports = router;
