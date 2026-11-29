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
      'SELECT w.weapon_key AS weaponKey, w.name, w.icon, w.price, w.weapon_type AS weaponType, w.damage, w.attack_range AS attackRange, w.cooldown_ticks AS cooldownTicks, w.projectile_speed AS projectileSpeed, w.projectile_count AS projectileCount, w.projectile_color AS projectileColor, w.is_big_projectile AS isBigProjectile, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey, s.id AS soundId, s.sound_key AS soundKey, s.name AS soundName, s.sound_type AS soundType, s.asset_path AS assetPath, s.synth_key AS synthKey, s.volume, s.recipe_json AS recipeJson, s.duration_ms AS durationMs FROM weapons w LEFT JOIN weapon_behavior_settings b ON b.weapon_id = w.id LEFT JOIN weapon_visual_settings v ON v.weapon_id = w.id LEFT JOIN sounds s ON s.id = w.attack_sound_id AND s.is_active = 1 WHERE w.is_active = 1 ORDER BY w.sort_order, w.id'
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
        maxCharges: Number(row.maxCharges),
        rechargeMs: Number(row.rechargeMs),
        attackCooldownMs: Number(row.attackCooldownMs),
        effectDurationMs: Number(row.effectDurationMs),
        activationDelayMs: Number(row.activationDelayMs),
        effectKey: row.effectKey,
        cosmeticEffectKey: row.cosmeticEffectKey,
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

router.get('/accessories', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT accessory_key AS accessoryKey, name, price, render_key AS renderKey FROM accessories WHERE is_active = 1 ORDER BY sort_order, id'
    ))[0];
    res.set('Cache-Control', 'public, max-age=300').json({ data: rows.map(function(row) {
      return { accessoryKey: row.accessoryKey, name: row.name, price: row.price, renderKey: row.renderKey };
    }) });
  } catch (error) {
    console.error('Accessory catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load accessory catalog.' });
  }
});

router.get('/healing-items', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT item_key AS itemKey, name, price, heal_amount AS healAmount, sort_order AS sortOrder, icon_key AS iconKey, generation_enabled AS generationEnabled, generation_weight AS generationWeight FROM healing_items WHERE is_active = 1 ORDER BY sort_order, item_key'
    ))[0];
    res.set('Cache-Control', 'public, max-age=60').json({ data: rows.map(function(row) {
      return {
        itemKey: row.itemKey,
        name: row.name,
        price: Number(row.price),
        healAmount: Number(row.healAmount),
        sortOrder: Number(row.sortOrder),
        iconKey: row.iconKey,
        generationEnabled: booleanValue(row.generationEnabled),
        generationWeight: Number(row.generationWeight)
      };
    }) });
  } catch (error) {
    console.error('Healing item catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load healing item catalog.' });
  }
});

router.get('/arena-bots', async function(req, res) {
  try {
    var results = await Promise.all([
      pool.execute('SELECT profile_key AS profileKey, name, enabled, spawn_weight AS spawnWeight, movement_speed AS movementSpeed, jump_probability AS jumpProbability, double_jump_enabled AS doubleJumpEnabled, platform_usage AS platformUsage, wander_probability AS wanderProbability, idle_duration_ms AS idleDurationMs, direction_change_interval_ms AS directionChangeIntervalMs, separation_enabled AS separationEnabled, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, behavior_key AS behaviorKey FROM arena_bot_profiles ORDER BY profile_key'),
      pool.execute('SELECT max_bot_count AS maxBotCount FROM arena_bot_settings WHERE arena_key = ?', ['solo_bots'])
    ]);
    var profiles = results[0][0].map(function(row) {
      return {
        profileKey: row.profileKey,
        name: row.name,
        enabled: booleanValue(row.enabled),
        spawnWeight: Number(row.spawnWeight),
        movementSpeed: Number(row.movementSpeed),
        jumpProbability: Number(row.jumpProbability),
        doubleJumpEnabled: booleanValue(row.doubleJumpEnabled),
        platformUsage: Number(row.platformUsage),
        wanderProbability: Number(row.wanderProbability),
        idleDurationMs: Number(row.idleDurationMs),
        directionChangeIntervalMs: Number(row.directionChangeIntervalMs),
        separationEnabled: booleanValue(row.separationEnabled),
        respawnDelayMs: Number(row.respawnDelayMs),
        spawnProtectionMs: Number(row.spawnProtectionMs),
        behaviorKey: row.behaviorKey
      };
    });
    var maximum = results[1][0][0] ? Number(results[1][0][0].maxBotCount) : 8;
    res.set('Cache-Control', 'public, max-age=60').json({ profiles: profiles, maxBotCount: maximum });
  } catch (error) {
    console.error('Arena bot configuration error:', error.message);
    res.status(500).json({ error: 'Failed to load Arena bot configuration.' });
  }
});

router.get('/sounds', async function(req, res) {
  try {
    var rows = (await pool.execute(
      'SELECT sound_key AS soundKey, name, asset_path AS assetPath, sound_type AS soundType, synth_key AS synthKey, volume, recipe_json AS recipeJson, duration_ms AS durationMs FROM sounds WHERE is_active = 1 ORDER BY id'
    ))[0];
    var musicRows = (await pool.execute(
      'SELECT id, sequence_key AS sequenceKey, name, interval_ms AS intervalMs, sequence_json AS sequenceJson FROM music_sequences ORDER BY sequence_key'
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
        return { sequenceId: String(row.id), sequenceKey: row.sequenceKey, name: row.name, intervalMs: Number(row.intervalMs), sequence: parseJson(row.sequenceJson, {}) };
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
      pool.execute('SELECT l.id, l.level_key AS levelKey, l.name, l.generation_type AS generationType, l.world_width AS worldWidth, l.version, l.is_active AS isActive, l.settings_json AS settingsJson, ms.id AS musicSequenceId, ms.sequence_key AS musicSequenceKey, ms.name AS musicSequenceName, ms.interval_ms AS musicIntervalMs, ms.sequence_json AS musicSequenceJson FROM game_levels l LEFT JOIN music_sequences ms ON ms.id = l.music_sequence_id WHERE l.is_active = 1 ORDER BY l.id'),
      pool.execute('SELECT l.level_key AS levelKey, p.id, d.object_key AS objectKey, c.`key` AS categoryKey, d.name AS objectName, d.render_type AS renderType, d.icon_key AS iconKey, d.color, d.width AS definitionWidth, d.height AS definitionHeight, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.properties_json AS definitionProperties, p.x, p.y, p.width_override AS widthOverride, p.height_override AS heightOverride, p.properties_json AS propertiesJson, p.sort_order AS sortOrder, p.spawn_key AS spawnKey, p.relative_to_placement_id AS relativeToPlacementId, p.relative_offset_x AS relativeOffsetX, p.relative_offset_y AS relativeOffsetY FROM level_object_placements p JOIN game_levels l ON l.id = p.level_id JOIN game_object_definitions d ON d.id = p.object_definition_id JOIN object_categories c ON c.id = d.category_id WHERE l.is_active = 1 AND d.is_active = 1 ORDER BY l.id, p.sort_order')
    ]);
    var placements = results[1][0].reduce(function(byLevel, row) {
      if (!byLevel[row.levelKey]) byLevel[row.levelKey] = [];
      var properties = Object.assign({}, parseJson(row.definitionProperties, {}), parseJson(row.propertiesJson, {}));
      var width = row.widthOverride === null ? (row.definitionWidth === null ? null : Number(row.definitionWidth)) : Number(row.widthOverride);
      var height = row.heightOverride === null ? (row.definitionHeight === null ? null : Number(row.definitionHeight)) : Number(row.heightOverride);
      byLevel[row.levelKey].push({
        id: String(row.id),
        objectKey: row.objectKey,
        categoryKey: row.categoryKey,
        name: row.objectName,
        renderType: row.renderType,
        iconKey: row.iconKey,
        color: row.color,
        x: row.x === null ? null : Number(row.x),
        y: row.y === null ? null : Number(row.y),
        width: width,
        height: height,
        isSolid: booleanValue(row.isSolid),
        isCollectible: booleanValue(row.isCollectible),
        isHazard: booleanValue(row.isHazard),
        properties: properties,
        sortOrder: Number(row.sortOrder),
        spawnKey: row.spawnKey || null,
        relativeToPlacementId: row.relativeToPlacementId === null ? null : String(row.relativeToPlacementId),
        relativeOffsetX: Number(row.relativeOffsetX),
        relativeOffsetY: Number(row.relativeOffsetY)
      });
      return byLevel;
    }, {});
    var placementsById = new Map();
    Object.keys(placements).forEach(function(levelKey) {
      placements[levelKey].forEach(function(placement) { placementsById.set(placement.id, placement); });
    });
    var data = results[0][0].map(function(row) {
      var levelPlacements = placements[row.levelKey] || [];
      levelPlacements.forEach(function(placement) {
        if (placement.relativeToPlacementId) {
          var target = placementsById.get(placement.relativeToPlacementId);
          if (!target || target.categoryKey !== 'station' || target.x === null || target.width === null) throw new Error('Invalid relative spawn placement.');
          placement.x = target.x + target.width / 2 + placement.relativeOffsetX;
          placement.y = target.y + placement.relativeOffsetY;
        }
        if (placement.categoryKey === 'marker' && (placement.x === null || placement.y === null || !placement.spawnKey)) throw new Error('Invalid spawn marker.');
      });
      return {
        levelKey: row.levelKey,
        name: row.name,
        generationType: row.generationType,
        worldWidth: row.worldWidth === null ? null : Number(row.worldWidth),
        version: Number(row.version),
        isActive: booleanValue(row.isActive),
        settings: parseJson(row.settingsJson, {}),
        musicSequence: row.musicSequenceKey ? {
          sequenceId: String(row.musicSequenceId),
          sequenceKey: row.musicSequenceKey,
          name: row.musicSequenceName,
          intervalMs: Number(row.musicIntervalMs),
          sequence: parseJson(row.musicSequenceJson, {})
        } : null,
        placements: levelPlacements,
        spawns: levelPlacements.filter(function(placement) { return placement.categoryKey === 'marker'; }).reduce(function(spawns, placement) {
          if (Object.prototype.hasOwnProperty.call(spawns, placement.spawnKey)) throw new Error('Duplicate spawn key for level ' + row.levelKey + '.');
          spawns[placement.spawnKey] = { x: placement.x, y: placement.y, placementId: placement.id };
          return spawns;
        }, {})
      };
    });
    res.set('Cache-Control', 'public, max-age=300').json({ data: data });
  } catch (error) {
    console.error('Level catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load level catalog.' });
  }
});

router.get('/generation-patterns', async function(req, res) {
  try {
    var results = await Promise.all([
      pool.execute('SELECT p.id, l.level_key AS levelKey, p.pattern_key AS patternKey, p.name, p.weight, p.is_active AS isActive, p.width, p.pattern_type AS patternType, p.version, p.pattern_json AS patternJson FROM generation_patterns p JOIN game_levels l ON l.id = p.level_id ORDER BY l.id, p.pattern_key'),
      pool.execute('SELECT pp.id, pp.pattern_id AS patternId, pp.x, pp.y, pp.width_override AS width, pp.height_override AS height, pp.properties_json AS propertiesJson, pp.sort_order AS sortOrder, d.object_key AS objectKey, c.`key` AS categoryKey, d.name AS objectName, d.render_type AS renderType, d.color, d.width AS definitionWidth, d.height AS definitionHeight, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.properties_json AS definitionProperties FROM generation_pattern_placements pp JOIN generation_patterns p ON p.id = pp.pattern_id JOIN game_object_definitions d ON d.id = pp.object_definition_id JOIN object_categories c ON c.id = d.category_id WHERE d.is_active = 1 ORDER BY pp.pattern_id, pp.sort_order')
    ]);
    var placementMap = new Map();
    results[1][0].forEach(function(row) {
      var patternId = String(row.patternId);
      if (!placementMap.has(patternId)) placementMap.set(patternId, []);
      placementMap.get(patternId).push({
        id: String(row.id),
        objectKey: row.objectKey,
        categoryKey: row.categoryKey,
        name: row.objectName,
        renderType: row.renderType,
        color: row.color,
        x: Number(row.x),
        y: Number(row.y),
        width: row.width === null ? (row.definitionWidth === null ? null : Number(row.definitionWidth)) : Number(row.width),
        height: row.height === null ? (row.definitionHeight === null ? null : Number(row.definitionHeight)) : Number(row.height),
        isSolid: booleanValue(row.isSolid),
        isCollectible: booleanValue(row.isCollectible),
        isHazard: booleanValue(row.isHazard),
        properties: Object.assign({}, parseJson(row.definitionProperties, {}), parseJson(row.propertiesJson, {})),
        sortOrder: Number(row.sortOrder)
      });
    });
    res.set('Cache-Control', 'public, max-age=300').json({ data: results[0][0].map(function(row) {
      return {
        id: String(row.id),
        levelKey: row.levelKey,
        patternKey: row.patternKey,
        name: row.name,
        weight: Number(row.weight),
        isActive: booleanValue(row.isActive),
        width: Number(row.width),
        patternType: row.patternType,
        version: Number(row.version),
        pattern: parseJson(row.patternJson, {}),
        placements: placementMap.get(String(row.id)) || []
      };
    }) });
  } catch (error) {
    console.error('Generation pattern catalog error:', error.message);
    res.status(500).json({ error: 'Failed to load generation patterns.' });
  }
});

module.exports = router;
