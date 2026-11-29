var crypto = require('crypto');
var { WEAPON_VISUALS } = require('./weaponVisuals');

var GENERATOR_VERSION = 'cubert-patterns-v2';
var PLAYER_WIDTH = 20;
var PLAYER_HEIGHT = 20;
var RENDER_TYPES = new Set(['rectangle', 'triangle', 'orb', 'station', 'marker']);
var INTERACTIONS = new Set(['hats', 'accessories', 'items', 'wps', 'ms']);
var SCENE_TARGETS = new Set(['arena', 'run']);
var AUDIO_TYPES = new Set(['sine', 'square', 'sawtooth', 'triangle']);
var CATEGORY_RENDER_TYPES = {
  platform: 'rectangle',
  hazard: 'triangle',
  collectible: 'orb',
  station: 'station',
  marker: 'marker'
};
var DEFAULT_ARENA_SETTINGS = { maxHp: 100, respawnDelayMs: 3000, spawnProtectionMs: 2000 };

function parseJson(value, fallback) {
  if (typeof value !== 'string') return value === undefined || value === null ? fallback : value;
  try { return JSON.parse(value); } catch (error) { return fallback; }
}

function number(value, name, nullable) {
  if (value === null || value === undefined || value === '') {
    if (nullable) return null;
    throw new TypeError(name + ' must be a finite number.');
  }
  var parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new TypeError(name + ' must be a finite number.');
  return parsed;
}

function booleanValue(value) {
  return value === true || value === 1 || value === '1';
}

function object(value, name) {
  var parsed = parseJson(value, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError(name + ' must be a JSON object.');
  return parsed;
}

function normalizedArenaSettings(settings, configuredSettings) {
  var source = Object.assign({}, settings.arena && typeof settings.arena === 'object' && !Array.isArray(settings.arena) ? settings.arena : {});
  if (configuredSettings) {
    source.maxHp = configuredSettings.maxHp;
    source.respawnDelayMs = configuredSettings.respawnDelayMs;
    source.spawnProtectionMs = configuredSettings.spawnProtectionMs;
    source.configurationVersion = configuredSettings.configurationVersion;
  }
  var result = {};
  Object.keys(DEFAULT_ARENA_SETTINGS).forEach(function(key) {
    var value = source[key] === undefined ? DEFAULT_ARENA_SETTINGS[key] : number(source[key], 'arena.' + key);
    var maximum = key === 'maxHp' ? 1000 : key === 'respawnDelayMs' ? 60000 : 30000;
    var minimum = key === 'maxHp' ? 1 : key === 'respawnDelayMs' ? 100 : 0;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new TypeError('arena.' + key + ' is outside its supported range.');
    result[key] = value;
  });
  var configurationVersion = source.configurationVersion === undefined ? 1 : number(source.configurationVersion, 'arena.configurationVersion');
  if (!Number.isSafeInteger(configurationVersion) || configurationVersion < 1 || configurationVersion > 1000000) throw new TypeError('arena.configurationVersion is outside its supported range.');
  result.configurationVersion = configurationVersion;
  settings.arena = result;
  return settings;
}

function normalizedWeapons(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Weapon configuration must be an array.');
  if (rows.length && rows.length !== 21) throw new TypeError('The active weapon catalog must contain exactly 21 entries.');
  var weaponKeys = new Set();
  var effectKeys = new Set();
  var soundKeys = new Set();
  var iconKeys = new Set();
  return rows.map(function(row) {
    var presentation = WEAPON_VISUALS[row.weaponKey];
    if (!presentation || weaponKeys.has(row.weaponKey)) throw new TypeError('Weapon configuration contains an unknown or duplicate weapon.');
    var weaponType = row.weaponType;
    var damage = number(row.damage, row.weaponKey + '.damage');
    var attackRange = number(row.attackRange, row.weaponKey + '.attackRange', true);
    var projectileSpeed = number(row.projectileSpeed, row.weaponKey + '.projectileSpeed', true);
    var projectileCount = number(row.projectileCount, row.weaponKey + '.projectileCount');
    var maxCharges = number(row.maxCharges, row.weaponKey + '.maxCharges');
    var rechargeMs = number(row.rechargeMs, row.weaponKey + '.rechargeMs');
    var attackCooldownMs = number(row.attackCooldownMs, row.weaponKey + '.attackCooldownMs');
    var effectDurationMs = number(row.effectDurationMs, row.weaponKey + '.effectDurationMs');
    var activationDelayMs = number(row.activationDelayMs, row.weaponKey + '.activationDelayMs');
    if (typeof row.name !== 'string' || typeof row.icon !== 'string' || !row.icon || !['melee', 'ranged'].includes(weaponType) ||
      !Number.isSafeInteger(damage) || damage < 1 || damage > 1000 ||
      (weaponType === 'melee' && (!Number.isSafeInteger(attackRange) || attackRange < 1 || attackRange > 1000)) ||
      (attackRange !== null && (!Number.isSafeInteger(attackRange) || attackRange < 1 || attackRange > 1000)) ||
      (projectileSpeed !== null && (!Number.isSafeInteger(projectileSpeed) || projectileSpeed < 1 || projectileSpeed > 1000)) ||
      !Number.isSafeInteger(projectileCount) || projectileCount < 1 || projectileCount > 64 ||
      !Number.isSafeInteger(maxCharges) || maxCharges < 1 || maxCharges > 100 ||
      !Number.isSafeInteger(rechargeMs) || rechargeMs < 100 || rechargeMs > 600000 ||
      !Number.isSafeInteger(attackCooldownMs) || attackCooldownMs < 0 || attackCooldownMs > 120000 ||
      !Number.isSafeInteger(effectDurationMs) || effectDurationMs < 1 || effectDurationMs > 60000 ||
      !Number.isSafeInteger(activationDelayMs) || activationDelayMs < 0 || activationDelayMs > 10000 ||
      row.effectKey !== presentation.effectKey || typeof row.cosmeticEffectKey !== 'string' ||
      !['energy_mark', 'frost_overlay', 'electric_overlay', 'cosmic_overlay', 'impact_flash', 'pixel_marks'].includes(row.cosmeticEffectKey) ||
      typeof row.soundKey !== 'string' || !/^weapon_[a-z0-9_]{1,48}$/.test(row.soundKey) ||
      (row.projectileColor !== null && row.projectileColor !== undefined && !/^#[0-9a-fA-F]{3,8}$/.test(row.projectileColor))) {
      throw new TypeError('Weapon ' + row.weaponKey + ' has invalid or unsupported configuration.');
    }
    if (weaponKeys.has(row.weaponKey) || effectKeys.has(row.effectKey) || soundKeys.has(row.soundKey) || iconKeys.has(row.icon)) {
      throw new TypeError('Weapon IDs, icons, effects, and sounds must be unique.');
    }
    weaponKeys.add(row.weaponKey);
    effectKeys.add(row.effectKey);
    soundKeys.add(row.soundKey);
    iconKeys.add(row.icon);
    return {
      weaponKey: row.weaponKey,
      name: row.name,
      icon: row.icon,
      weaponType: weaponType,
      damage: damage,
      attackRange: attackRange,
      cooldownTicks: number(row.cooldownTicks, row.weaponKey + '.cooldownTicks'),
      projectileSpeed: projectileSpeed,
      projectileCount: projectileCount,
      projectileColor: row.projectileColor || null,
      isBigProjectile: booleanValue(row.isBigProjectile),
      maxCharges: maxCharges,
      rechargeMs: rechargeMs,
      attackCooldownMs: attackCooldownMs,
      effectDurationMs: effectDurationMs,
      activationDelayMs: activationDelayMs,
      effectKey: row.effectKey,
      cosmeticEffectKey: row.cosmeticEffectKey,
      soundKey: row.soundKey
    };
  }).sort(function(left, right) { return left.weaponKey.localeCompare(right.weaponKey); });
}

function normalizeDefinition(row) {
  var definition = {
    objectKey: row.objectKey,
    categoryKey: row.categoryKey,
    name: row.definitionName,
    description: row.definitionDescription,
    renderType: row.renderType,
    iconKey: row.iconKey,
    color: row.color,
    width: number(row.definitionWidth, row.objectKey + '.width', true),
    height: number(row.definitionHeight, row.objectKey + '.height', true),
    isSolid: booleanValue(row.isSolid),
    isCollectible: booleanValue(row.isCollectible),
    isHazard: booleanValue(row.isHazard),
    isActive: true,
    properties: object(row.definitionProperties, row.objectKey + '.properties')
  };
  if (typeof definition.objectKey !== 'string' || !definition.objectKey || typeof definition.name !== 'string' || !definition.name ||
    !RENDER_TYPES.has(definition.renderType) || CATEGORY_RENDER_TYPES[definition.categoryKey] !== definition.renderType) {
    throw new TypeError('An active world object has an unsupported key or render type.');
  }
  if (definition.categoryKey !== 'marker' && definition.width !== null && definition.width <= 0) throw new TypeError(definition.objectKey + '.width must be positive.');
  if (definition.categoryKey !== 'marker' && definition.height !== null && definition.height <= 0) throw new TypeError(definition.objectKey + '.height must be positive.');
  return definition;
}

function normalizePlacement(row, definition, levelKey) {
  var properties = object(row.propertiesJson, 'placement.properties');
  var width = number(row.widthOverride, 'placement.width', true);
  var height = number(row.heightOverride, 'placement.height', true);
  var x = number(row.x, 'placement.x');
  var y = number(row.y, 'placement.y');
  width = width === null ? definition.width : width;
  height = height === null ? definition.height : height;
  if (definition.categoryKey !== 'marker' && (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0)) {
    throw new TypeError('Placement ' + row.id + ' requires valid dimensions.');
  }
  var placement = {
    id: String(row.id),
    objectKey: definition.objectKey,
    categoryKey: definition.categoryKey,
    name: definition.name,
    renderType: definition.renderType,
    iconKey: definition.iconKey,
    color: definition.color,
    x: x,
    y: y,
    width: width === null ? 0 : width,
    height: height === null ? 0 : height,
    isSolid: definition.isSolid,
    isCollectible: definition.isCollectible,
    isHazard: definition.isHazard,
    properties: Object.assign({}, definition.properties, properties),
    levelKey: levelKey,
    sortOrder: number(row.sortOrder, 'placement.sortOrder'),
    spawnKey: row.spawnKey || null,
    relativeToPlacementId: row.relativeToPlacementId === null || row.relativeToPlacementId === undefined ? null : String(row.relativeToPlacementId),
    relativeOffsetX: number(row.relativeOffsetX === undefined ? 0 : row.relativeOffsetX, 'placement.relativeOffsetX'),
    relativeOffsetY: number(row.relativeOffsetY === undefined ? 0 : row.relativeOffsetY, 'placement.relativeOffsetY')
  };
  if (placement.categoryKey === 'station') {
    var interaction = placement.properties.interaction;
    var scene = placement.properties.scene;
    if ((interaction !== undefined && !INTERACTIONS.has(interaction)) || (scene !== undefined && !SCENE_TARGETS.has(scene)) || (interaction === undefined && scene === undefined)) {
      throw new TypeError('Station placement ' + row.id + ' has an unsupported action.');
    }
  }
  if (placement.categoryKey === 'marker' && (placement.objectKey !== 'spawn_point' || !placement.spawnKey)) {
    throw new TypeError('Spawn markers must have a unique spawn key.');
  }
  return placement;
}

function normalizeHealingItems(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Healing item configuration must be an array.');
  var keys = new Set();
  return rows.map(function(row) {
    var item = {
      itemKey: row.itemKey,
      name: row.name,
      price: number(row.price, 'healing item price'),
      healAmount: number(row.healAmount, 'healing item heal amount'),
      sortOrder: number(row.sortOrder, 'healing item sort order'),
      iconKey: row.iconKey,
      isActive: booleanValue(row.isActive === undefined ? true : row.isActive),
      generationEnabled: booleanValue(row.generationEnabled),
      generationWeight: number(row.generationWeight, 'healing item generation weight')
    };
    if (typeof item.itemKey !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.itemKey) || keys.has(item.itemKey) ||
      typeof item.name !== 'string' || !item.name.trim() || item.name.length > 120 || typeof item.iconKey !== 'string' || !/^[a-z0-9-]{1,64}$/.test(item.iconKey) ||
      !Number.isSafeInteger(item.price) || item.price < 0 || !Number.isSafeInteger(item.healAmount) || item.healAmount < 1 || item.healAmount > 1000 ||
      !Number.isSafeInteger(item.sortOrder) || item.sortOrder < 0 || item.generationWeight < 0 || item.generationWeight > 10000) {
      throw new TypeError('Healing item configuration contains an invalid entry.');
    }
    keys.add(item.itemKey);
    return item;
  }).sort(function(left, right) { return left.sortOrder - right.sortOrder || left.itemKey.localeCompare(right.itemKey); });
}

function normalizeWorldConfiguration(raw) {
  var healingItems = normalizeHealingItems(raw.healingItems || []);
  var definitions = new Map();
  (raw.definitions || []).forEach(function(row) {
    var normalized = normalizeDefinition(row);
    if (definitions.has(normalized.objectKey)) throw new TypeError('Duplicate object definition ' + normalized.objectKey + '.');
    definitions.set(normalized.objectKey, normalized);
  });
  var healingItemKeys = new Set(healingItems.map(function(item) { return item.itemKey; }));
  definitions.forEach(function(definition) {
    var itemKey = definition.properties && definition.properties.healingItemKey;
    if (itemKey !== undefined && (!healingItemKeys.has(itemKey) || definition.categoryKey !== 'collectible')) {
      throw new TypeError('Healing pickup definition references an unavailable item.');
    }
  });

  var levelRows = new Map();
  (raw.levels || []).forEach(function(row) {
    var levelKey = row.levelKey;
    if (!['lobby', 'arena', 'run'].includes(levelKey) || levelRows.has(levelKey)) throw new TypeError('The world catalog contains an unknown or duplicate level.');
    levelRows.set(levelKey, row);
  });
  if (['lobby', 'arena', 'run'].some(function(key) { return !levelRows.has(key); })) throw new TypeError('Lobby, arena, and run levels must all be active.');

  var levels = Array.from(levelRows.values()).map(function(row) {
    var worldWidth = number(row.worldWidth, row.levelKey + '.worldWidth', true);
    if (row.levelKey !== 'run' && (!Number.isFinite(worldWidth) || worldWidth <= 0)) throw new TypeError(row.levelKey + ' requires a finite world width.');
    var level = {
      levelKey: row.levelKey,
      name: row.name,
      generationType: row.generationType,
      worldWidth: worldWidth,
      version: number(row.version, row.levelKey + '.version'),
      settings: object(row.settingsJson, row.levelKey + '.settings'),
      musicSequence: row.musicSequenceKey ? {
        id: String(row.musicSequenceId),
        sequenceKey: row.musicSequenceKey,
        name: row.musicSequenceName,
        intervalMs: number(row.musicIntervalMs, row.levelKey + '.music.intervalMs'),
        sequence: object(row.musicSequenceJson, row.levelKey + '.music.sequence')
      } : null,
      placements: [],
      spawns: {}
    };
    if (row.levelKey === 'arena') level.settings = normalizedArenaSettings(level.settings, raw.arenaSettings);
    if (!level.musicSequence || level.musicSequence.intervalMs <= 0 || !Array.isArray(level.musicSequence.sequence.notes) || !level.musicSequence.sequence.notes.length ||
      level.musicSequence.sequence.notes.some(function(note) { return !Number.isFinite(Number(note)) || Number(note) <= 0 || Number(note) > 20000; }) ||
      (level.musicSequence.sequence.noteDurationMs !== undefined && (!Number.isFinite(Number(level.musicSequence.sequence.noteDurationMs)) || Number(level.musicSequence.sequence.noteDurationMs) <= 0 || Number(level.musicSequence.sequence.noteDurationMs) > 10000)) ||
      (level.musicSequence.sequence.volume !== undefined && (!Number.isFinite(Number(level.musicSequence.sequence.volume)) || Number(level.musicSequence.sequence.volume) < 0 || Number(level.musicSequence.sequence.volume) > 1)) ||
      (level.musicSequence.sequence.type !== undefined && !AUDIO_TYPES.has(level.musicSequence.sequence.type)) ||
      (level.musicSequence.sequence.frequencyMultiplier !== undefined && (!Number.isFinite(Number(level.musicSequence.sequence.frequencyMultiplier)) || Number(level.musicSequence.sequence.frequencyMultiplier) <= 0 || Number(level.musicSequence.sequence.frequencyMultiplier) > 8))) {
      throw new TypeError(row.levelKey + ' requires a valid music sequence.');
    }
    var bass = level.musicSequence.sequence.bass;
    if (bass && (typeof bass !== 'object' || !Number.isFinite(Number(bass.every)) || Number(bass.every) < 1 ||
      !Number.isFinite(Number(bass.frequency)) || Number(bass.frequency) <= 0 || Number(bass.frequency) > 20000 ||
      !Number.isFinite(Number(bass.durationMs)) || Number(bass.durationMs) <= 0 || Number(bass.durationMs) > 10000 ||
      !Number.isFinite(Number(bass.volume)) || Number(bass.volume) < 0 || Number(bass.volume) > 1 ||
      (bass.type !== undefined && !AUDIO_TYPES.has(bass.type)))) throw new TypeError(row.levelKey + ' has an invalid bass sequence.');
    return level;
  });

  var levelByKey = new Map(levels.map(function(level) { return [level.levelKey, level]; }));
  var placementsById = new Map();
  (raw.placements || []).forEach(function(row) {
    var level = levelByKey.get(row.levelKey);
    var definition = definitions.get(row.objectKey);
    if (!level || !definition) throw new TypeError('A level placement references a missing level or object definition.');
    if (row.definitionIsActive !== undefined && !booleanValue(row.definitionIsActive)) throw new TypeError('A level placement references an inactive object definition.');
    var placement = normalizePlacement(row, definition, row.levelKey);
    if (!['platform', 'station', 'marker'].includes(placement.categoryKey)) throw new TypeError('Static levels may only place platforms, stations, and spawn markers.');
    level.placements.push(placement);
    placementsById.set(placement.id, placement);
  });

  levels.forEach(function(level) {
    level.placements.sort(function(left, right) { return left.sortOrder - right.sortOrder || left.id.localeCompare(right.id); });
    level.placements.forEach(function(placement) {
      if (placement.relativeToPlacementId) {
        var target = placementsById.get(placement.relativeToPlacementId);
        if (!target || target.categoryKey !== 'station' || target.levelKey !== level.levelKey || target === placement || target.spawnKey) throw new TypeError('A return spawn must reference a station in the same level.');
        placement.x = target.x + target.width / 2 + placement.relativeOffsetX;
        placement.y = target.y + placement.relativeOffsetY;
      }
      if (placement.categoryKey === 'marker') {
        if (Object.prototype.hasOwnProperty.call(level.spawns, placement.spawnKey)) throw new TypeError('Spawn keys must be unique within a level.');
        if (placement.x < PLAYER_WIDTH / 2 || placement.y < 0 || (level.worldWidth !== null && placement.x + PLAYER_WIDTH / 2 > level.worldWidth)) throw new TypeError('Spawn ' + placement.spawnKey + ' is outside its level.');
        var blocked = level.placements.some(function(other) {
          if (!other.isSolid && !other.isHazard) return false;
          var overlapsX = placement.x + PLAYER_WIDTH / 2 > other.x && placement.x - PLAYER_WIDTH / 2 < other.x + other.width;
          var overlapsY = placement.y + PLAYER_HEIGHT > other.y && placement.y < other.y + other.height;
          return overlapsX && overlapsY;
        });
        if (blocked) throw new TypeError('Spawn ' + placement.spawnKey + ' overlaps a blocking object.');
        level.spawns[placement.spawnKey] = { x: placement.x, y: placement.y };
      } else if (level.worldWidth !== null && (placement.x < 0 || placement.x + placement.width > level.worldWidth || placement.y < 0)) {
        throw new TypeError('Placement ' + placement.id + ' is outside ' + level.levelKey + '.');
      }
    });
    var expectedSpawn = level.levelKey === 'lobby' ? ['start', 'return_from_arena', 'return_from_run'] : ['start'];
    expectedSpawn.forEach(function(key) { if (!level.spawns[key]) throw new TypeError(level.levelKey + ' is missing spawn ' + key + '.'); });
    if (level.levelKey === 'arena') {
      var arenaSpawnKeys = Object.keys(level.spawns).filter(function(key) { return /^arena_\d{2}$/.test(key); });
      if (arenaSpawnKeys.length !== 8 || Array.from({ length: 8 }, function(_, index) { return 'arena_' + String(index + 1).padStart(2, '0'); }).some(function(key) { return !level.spawns[key]; })) {
        throw new TypeError('The arena must define eight distinct arena spawn points.');
      }
    }
  });

  var patterns = (raw.patterns || []).map(function(row) {
    var pattern = {
      id: String(row.id),
      levelKey: row.levelKey,
      patternKey: row.patternKey,
      name: row.name,
      weight: number(row.weight, row.patternKey + '.weight'),
      isActive: booleanValue(row.isActive),
      width: number(row.width, row.patternKey + '.width'),
      patternType: row.patternType,
      version: number(row.version, row.patternKey + '.version'),
      pattern: object(row.patternJson, row.patternKey + '.pattern'),
      placements: []
    };
    if (pattern.levelKey !== 'run' || !pattern.isActive || pattern.weight < 0 || pattern.width <= 0 || !['fixed', 'procedural'].includes(pattern.patternType)) {
      throw new TypeError('An active generation pattern has invalid metadata.');
    }
    return pattern;
  }).sort(function(left, right) { return left.patternKey.localeCompare(right.patternKey); });
  var patternsById = new Map(patterns.map(function(pattern) { return [pattern.id, pattern]; }));
  (raw.patternPlacements || []).forEach(function(row) {
    var pattern = patternsById.get(String(row.patternId));
    var definition = definitions.get(row.objectKey);
    if (!pattern || !definition) throw new TypeError('A pattern placement references a missing pattern or object definition.');
    if (row.definitionIsActive !== undefined && !booleanValue(row.definitionIsActive)) throw new TypeError('A pattern placement references an inactive object definition.');
    var placement = normalizePlacement(row, definition, 'run');
    if (!['platform', 'hazard', 'collectible'].includes(placement.categoryKey)) throw new TypeError('Run patterns may only place platforms, hazards, and collectibles.');
    if (placement.x < 0 || placement.y < 0 || placement.x + placement.width > pattern.width) throw new TypeError('Pattern placement ' + row.id + ' exceeds its pattern bounds.');
    pattern.placements.push(placement);
  });
  patterns.forEach(function(pattern) {
    pattern.placements.sort(function(left, right) { return left.sortOrder - right.sortOrder || left.id.localeCompare(right.id); });
    if (pattern.patternType === 'fixed' && Object.keys(pattern.pattern).length) throw new TypeError('Fixed pattern rules must use placement records.');
    if (pattern.patternType === 'procedural') validateProceduralPattern(pattern, definitions);
  });
  var positivePatterns = patterns.filter(function(pattern) { return pattern.weight > 0; });
  if (patterns.length !== 6 || !positivePatterns.length || !Number.isFinite(positivePatterns.reduce(function(sum, pattern) { return sum + pattern.weight; }, 0))) {
    throw new TypeError('The active pattern set must contain positive finite weights.');
  }
  var requiredPatterns = ['default-generation', 'stair-challenge', 'floating-platforms', 'orb-bonus', 'empty-road', 'custom-challenge'];
  requiredPatterns.forEach(function(key) { if (!patterns.some(function(pattern) { return pattern.patternKey === key; })) throw new TypeError('The active pattern ' + key + ' is missing.'); });

  var weapons = normalizedWeapons(raw.weapons || []);
  var weaponSettingsByKey = {};
  var weaponsByKey = {};
  weapons.forEach(function(weapon) {
    weaponsByKey[weapon.weaponKey] = weapon;
    weaponSettingsByKey[weapon.weaponKey] = {
      maxCharges: weapon.maxCharges,
      rechargeMs: weapon.rechargeMs,
      attackCooldownMs: weapon.attackCooldownMs,
      effectDurationMs: weapon.effectDurationMs,
      activationDelayMs: weapon.activationDelayMs
    };
  });
  var configuration = {
    generatorVersion: GENERATOR_VERSION,
    chunkWidth: 1024,
    safeWidth: 300,
    levels: levels,
    definitions: Array.from(definitions.values()).sort(function(left, right) { return left.objectKey.localeCompare(right.objectKey); }),
    patterns: patterns,
    healingItems: healingItems,
    weapons: weapons,
    weaponsByKey: weaponsByKey,
    weaponSettingsByKey: weaponSettingsByKey
  };
  configuration.snapshotId = crypto.createHash('sha256').update(JSON.stringify(canonical(configuration))).digest('hex');
  return deepFreeze(configuration);
}

function validateProceduralPattern(pattern, definitions) {
  var rules = pattern.pattern;
  var hazardKeys = rules.hazardKeys;
  var weights = rules.hazardWeights;
  if (!Array.isArray(hazardKeys) || !hazardKeys.length || !Array.isArray(weights) || weights.length !== hazardKeys.length) throw new TypeError('Procedural hazard choices are invalid.');
  var sum = 0;
  hazardKeys.forEach(function(key, index) {
    var definition = definitions.get(key);
    var weight = number(weights[index], pattern.patternKey + '.hazardWeight');
    if (!definition || definition.categoryKey !== 'hazard' || weight < 0) throw new TypeError('Procedural hazard choice is not supported.');
    sum += weight;
  });
  if (sum <= 0 || !Number.isFinite(sum)) throw new TypeError('Procedural hazard weights must have a positive finite sum.');
  var xMin = number(rules.xMin, pattern.patternKey + '.xMin');
  var xMax = number(rules.xMax, pattern.patternKey + '.xMax');
  var chance = number(rules.orbChance, pattern.patternKey + '.orbChance');
  var centerYMin = number(rules.orbCenterYMin, pattern.patternKey + '.orbCenterYMin');
  var centerYMax = number(rules.orbCenterYMax, pattern.patternKey + '.orbCenterYMax');
  var healingItemChance = rules.healingItemChance === undefined ? 0 : number(rules.healingItemChance, pattern.patternKey + '.healingItemChance');
  if (number(rules.y, pattern.patternKey + '.y') !== 0 || xMin < 0 || xMax < xMin || xMax >= pattern.width || chance < 0 || chance > 1 || centerYMin < 0 || centerYMax < centerYMin) {
    throw new TypeError('Procedural pattern ranges are invalid.');
  }
  if (healingItemChance < 0 || healingItemChance > 1) throw new TypeError('Procedural healing item chance is invalid.');
  var orb = definitions.get('orb_cyan');
  if (!orb || orb.categoryKey !== 'collectible' || number(rules.orbX, pattern.patternKey + '.orbX') + (orb.width || 0) > pattern.width) {
    throw new TypeError('Procedural orb placement is invalid.');
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.keys(value).sort().reduce(function(result, key) {
    result[key] = canonical(value[key]);
    return result;
  }, {});
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.keys(value).forEach(function(key) { deepFreeze(value[key]); });
  return Object.freeze(value);
}

async function loadWorldConfiguration(pool) {
  pool = pool || require('../db');
  var levelRows = (await pool.execute(
    'SELECT l.id, l.level_key AS levelKey, l.name, l.generation_type AS generationType, l.world_width AS worldWidth, l.version, l.settings_json AS settingsJson, ms.id AS musicSequenceId, ms.sequence_key AS musicSequenceKey, ms.name AS musicSequenceName, ms.interval_ms AS musicIntervalMs, ms.sequence_json AS musicSequenceJson FROM game_levels l LEFT JOIN music_sequences ms ON ms.id = l.music_sequence_id WHERE l.is_active = 1 ORDER BY l.id'
  ))[0];
  var placementRows = (await pool.execute(
    'SELECT l.level_key AS levelKey, p.id, p.x, p.y, p.width_override AS widthOverride, p.height_override AS heightOverride, p.properties_json AS propertiesJson, p.sort_order AS sortOrder, p.spawn_key AS spawnKey, p.relative_to_placement_id AS relativeToPlacementId, p.relative_offset_x AS relativeOffsetX, p.relative_offset_y AS relativeOffsetY, d.object_key AS objectKey, c.`key` AS categoryKey, d.name AS definitionName, d.description AS definitionDescription, d.render_type AS renderType, d.icon_key AS iconKey, d.color, d.width AS definitionWidth, d.height AS definitionHeight, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.is_active AS definitionIsActive, d.properties_json AS definitionProperties FROM level_object_placements p JOIN game_levels l ON l.id = p.level_id JOIN game_object_definitions d ON d.id = p.object_definition_id JOIN object_categories c ON c.id = d.category_id WHERE l.is_active = 1 ORDER BY l.id, p.sort_order, p.id'
  ))[0];
  var patternRows = (await pool.execute(
    'SELECT p.id, l.level_key AS levelKey, p.pattern_key AS patternKey, p.name, p.weight, p.is_active AS isActive, p.width, p.pattern_type AS patternType, p.version, p.pattern_json AS patternJson FROM generation_patterns p JOIN game_levels l ON l.id = p.level_id WHERE l.level_key = \'run\' AND l.is_active = 1 AND p.is_active = 1 ORDER BY p.pattern_key'
  ))[0];
  var patternPlacementRows = (await pool.execute(
    'SELECT pp.id, pp.pattern_id AS patternId, pp.x, pp.y, pp.width_override AS widthOverride, pp.height_override AS heightOverride, pp.properties_json AS propertiesJson, pp.sort_order AS sortOrder, d.object_key AS objectKey, c.`key` AS categoryKey, d.name AS definitionName, d.description AS definitionDescription, d.render_type AS renderType, d.icon_key AS iconKey, d.color, d.width AS definitionWidth, d.height AS definitionHeight, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.is_active AS definitionIsActive, d.properties_json AS definitionProperties FROM generation_pattern_placements pp JOIN generation_patterns p ON p.id = pp.pattern_id JOIN game_object_definitions d ON d.id = pp.object_definition_id JOIN object_categories c ON c.id = d.category_id WHERE p.is_active = 1 ORDER BY pp.pattern_id, pp.sort_order, pp.id'
  ))[0];
  var arenaSettingsRows = (await pool.execute(
    'SELECT max_hp AS maxHp, respawn_delay_ms AS respawnDelayMs, spawn_protection_ms AS spawnProtectionMs, configuration_version AS configurationVersion FROM arena_settings WHERE arena_key = ?',
    ['arena']
  ))[0];
  var weaponRows = (await pool.execute(
    'SELECT w.weapon_key AS weaponKey, w.name, w.icon, w.weapon_type AS weaponType, w.damage, w.attack_range AS attackRange, w.cooldown_ticks AS cooldownTicks, w.projectile_speed AS projectileSpeed, w.projectile_count AS projectileCount, w.projectile_color AS projectileColor, w.is_big_projectile AS isBigProjectile, b.max_charges AS maxCharges, b.recharge_ms AS rechargeMs, b.attack_cooldown_ms AS attackCooldownMs, b.effect_duration_ms AS effectDurationMs, b.activation_delay_ms AS activationDelayMs, v.effect_key AS effectKey, v.cosmetic_effect_key AS cosmeticEffectKey, s.sound_key AS soundKey FROM weapons w JOIN weapon_behavior_settings b ON b.weapon_id = w.id JOIN weapon_visual_settings v ON v.weapon_id = w.id JOIN sounds s ON s.id = w.attack_sound_id AND s.is_active = 1 WHERE w.is_active = 1 ORDER BY w.sort_order, w.id'
  ))[0];
  var healingItemRows = (await pool.execute(
    'SELECT item_key AS itemKey, name, price, heal_amount AS healAmount, sort_order AS sortOrder, icon_key AS iconKey, is_active AS isActive, generation_enabled AS generationEnabled, generation_weight AS generationWeight FROM healing_items WHERE is_active = 1 ORDER BY sort_order, item_key'
  ))[0];
  var healingDefinitionRows = (await pool.execute(
    'SELECT d.object_key AS objectKey, c.`key` AS categoryKey, d.name AS definitionName, d.description AS definitionDescription, d.render_type AS renderType, d.icon_key AS iconKey, d.color, d.width AS definitionWidth, d.height AS definitionHeight, d.is_solid AS isSolid, d.is_collectible AS isCollectible, d.is_hazard AS isHazard, d.properties_json AS definitionProperties FROM game_object_definitions d JOIN object_categories c ON c.id = d.category_id WHERE c.`key` = \'collectible\' AND JSON_EXTRACT(d.properties_json, \'$.healingItemKey\') IS NOT NULL AND d.is_active = 1 ORDER BY d.object_key'
  ))[0];
  if (levelRows.length !== 3) throw new TypeError('The active game catalog must contain exactly lobby, arena, and run.');
  var definitionsByKey = new Map();
  placementRows.concat(patternPlacementRows, healingDefinitionRows).forEach(function(row) {
    if (!definitionsByKey.has(row.objectKey)) definitionsByKey.set(row.objectKey, row);
  });
  return normalizeWorldConfiguration({
    levels: levelRows,
    placements: placementRows,
    patterns: patternRows,
    patternPlacements: patternPlacementRows,
    definitions: Array.from(definitionsByKey.values()),
    arenaSettings: arenaSettingsRows[0] || null,
    weapons: weaponRows,
    healingItems: healingItemRows
  });
}

module.exports = {
  GENERATOR_VERSION: GENERATOR_VERSION,
  normalizeWorldConfiguration: normalizeWorldConfiguration,
  loadWorldConfiguration: loadWorldConfiguration,
  canonical: canonical,
  deepFreeze: deepFreeze
};