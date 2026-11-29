var crypto = require('crypto');

var MIN_CHUNK_INDEX = 0;
var MAX_CHUNK_INDEX = 100000;
var CHECKPOINT_INTERVAL = 32;
var MAX_CHECKPOINTS = 4096;
var MAX_PATTERN_ADVANCE = 10000;

function createRandom(seed, generatorVersion, namespace, ordinal) {
  var digest = crypto.createHash('sha256').update(String(seed) + ':' + generatorVersion + ':' + namespace + ':' + ordinal).digest();
  var state = digest.readUInt32LE(0) || 0x6d2b79f5;
  return function() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function activePatterns(world) {
  var patterns = world.config && world.config.patterns;
  if (!Array.isArray(patterns)) throw new TypeError('The world has no validated generation patterns.');
  var active = patterns.filter(function(pattern) {
    return pattern && pattern.isActive !== false && Number.isFinite(Number(pattern.weight)) && Number(pattern.weight) > 0;
  }).slice().sort(function(left, right) { return left.patternKey.localeCompare(right.patternKey); });
  var totalWeight = active.reduce(function(total, pattern) { return total + Number(pattern.weight); }, 0);
  if (!active.length || !Number.isFinite(totalWeight) || totalWeight <= 0) throw new TypeError('The world has no active positive-weight generation patterns.');
  if (active.some(function(pattern) { return !Number.isFinite(Number(pattern.width)) || Number(pattern.width) < 1 || Number(pattern.width) > 10000; })) {
    throw new TypeError('Generation pattern widths must be between 1 and 10000 pixels.');
  }
  return { patterns: active, totalWeight: totalWeight };
}

function choosePattern(world, ordinal, active) {
  var random = createRandom(world.seed, world.generatorVersion, 'pattern-choice', ordinal);
  var roll = random() * active.totalWeight;
  for (var pattern of active.patterns) {
    roll -= Number(pattern.weight);
    if (roll < 0) return pattern;
  }
  return active.patterns[active.patterns.length - 1];
}

function getPatternIndex(world) {
  if (!world.patternIndex) {
    world.patternIndex = {
      checkpoints: [{ nextOrdinal: 0, nextX: world.config.safeWidth }]
    };
  }
  return world.patternIndex;
}

function checkpointFor(index, targetX) {
  var selected = index.checkpoints[0];
  index.checkpoints.forEach(function(checkpoint) {
    if (checkpoint.nextX <= targetX && checkpoint.nextX >= selected.nextX) selected = checkpoint;
  });
  return selected;
}

function saveCheckpoint(index, checkpoint) {
  if (index.checkpoints[index.checkpoints.length - 1].nextOrdinal === checkpoint.nextOrdinal) return;
  index.checkpoints.push(checkpoint);
  if (index.checkpoints.length > MAX_CHECKPOINTS) index.checkpoints.splice(1, index.checkpoints.length - MAX_CHECKPOINTS);
}

function definitionFor(world, objectKey) {
  var definition = world.config.definitions.find(function(item) { return item.objectKey === objectKey; });
  if (!definition || !definition.isActive) throw new TypeError('Pattern references unavailable object definition ' + objectKey + '.');
  return definition;
}

function runtimeObject(world, pattern, ordinal, placement, definition, patternStartX, slotKey) {
  var properties = Object.assign({}, definition.properties || {}, placement.properties || {});
  var width = Number(placement.width || definition.width);
  var height = Number(placement.height || definition.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) throw new TypeError('Pattern placement has invalid dimensions.');
  var x = patternStartX + Number(placement.x);
  var y = Number(placement.y);
  var id = world.id + ':pattern:' + ordinal + ':placement:' + slotKey + (definition.categoryKey === 'collectible' ? ':cycle:0' : '');
  var common = {
    id: id,
    objectKey: definition.objectKey,
    patternKey: pattern.patternKey,
    patternOrdinal: ordinal,
    x: x,
    y: y,
    width: width,
    height: height,
    color: definition.color,
    collision: definition.isSolid || definition.isHazard,
    renderType: definition.renderType
  };
  if (definition.categoryKey === 'hazard') {
    return Object.assign(common, {
      type: 'spike',
      centerX: x + width / 2,
      heightAboveGround: y,
      damage: Number(properties.damage) || 0
    });
  }
  if (definition.categoryKey === 'collectible') {
    if (typeof properties.healingItemKey === 'string') {
      return Object.assign(common, {
        type: 'healing_item',
        itemKey: properties.healingItemKey,
        iconKey: definition.iconKey,
        centerX: x + width / 2,
        centerY: y + height / 2,
        heightAboveGround: y + height / 2
      });
    }
    return Object.assign(common, {
      type: 'orb',
      centerX: x + width / 2,
      centerY: y + height / 2,
      heightAboveGround: y + height / 2,
      spawnCycle: 0,
      coinReward: Number(properties.coinReward) || 1
    });
  }
  if (definition.categoryKey === 'platform') {
    return Object.assign(common, {
      type: 'platform',
      isSolid: Boolean(definition.isSolid),
      oneWay: Boolean(properties.oneWay),
      properties: properties
    });
  }
  throw new TypeError('Pattern object behavior is unsupported for ' + definition.objectKey + '.');
}

function fixedPatternObjects(world, pattern, ordinal, patternStartX) {
  return pattern.placements.map(function(placement) {
    var definition = definitionFor(world, placement.objectKey);
    return runtimeObject(world, pattern, ordinal, placement, definition, patternStartX, placement.id);
  });
}

function proceduralPatternObjects(world, pattern, ordinal, patternStartX) {
  var rules = pattern.pattern;
  var keys = rules.hazardKeys;
  var weights = rules.hazardWeights.map(Number);
  var totalWeight = weights.reduce(function(total, weight) { return total + weight; }, 0);
  if (!Array.isArray(keys) || !keys.length || keys.length !== weights.length || !Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new TypeError('Procedural pattern choices are invalid.');
  }
  var contentRandom = createRandom(world.seed, world.generatorVersion, 'pattern-content', ordinal);
  var hazardRoll = contentRandom() * totalWeight;
  var hazardKey = keys[keys.length - 1];
  for (var index = 0; index < keys.length; index += 1) {
    hazardRoll -= weights[index];
    if (hazardRoll < 0) { hazardKey = keys[index]; break; }
  }
  var hazardDefinition = definitionFor(world, hazardKey);
  var hazardX = Number(rules.xMin) + Math.floor(contentRandom() * (Number(rules.xMax) - Number(rules.xMin) + 1));
  var objects = [runtimeObject(world, pattern, ordinal, {
    objectKey: hazardKey,
    x: hazardX,
    y: Number(rules.y),
    width: hazardDefinition.width,
    height: hazardDefinition.height,
    properties: hazardDefinition.properties
  }, hazardDefinition, patternStartX, 'hazard')];
  var orbRandom = createRandom(world.seed, world.generatorVersion, 'pattern-orb', ordinal);
  if (orbRandom() < Number(rules.orbChance)) {
    var orbDefinition = definitionFor(world, 'orb_cyan');
    var centerY = Number(rules.orbCenterYMin) + Math.floor(orbRandom() * (Number(rules.orbCenterYMax) - Number(rules.orbCenterYMin) + 1));
    objects.push(runtimeObject(world, pattern, ordinal, {
      objectKey: 'orb_cyan',
      x: Number(rules.orbX) - Number(orbDefinition.width) / 2,
      y: centerY - Number(orbDefinition.height) / 2,
      width: orbDefinition.width,
      height: orbDefinition.height,
      properties: orbDefinition.properties
    }, orbDefinition, patternStartX, 'orb'));
  }
  var healingItems = (Array.isArray(world.config.healingItems) ? world.config.healingItems : [])
    .filter(function(item) { return item && item.isActive !== false && item.generationEnabled && Number(item.generationWeight) > 0; })
    .sort(function(left, right) { return left.itemKey.localeCompare(right.itemKey); });
  var healingChance = Number(rules.healingItemChance) || 0;
  if (healingItems.length && healingChance > 0) {
    var itemRandom = createRandom(world.seed, world.generatorVersion, 'pattern-healing-item', ordinal);
    if (itemRandom() < healingChance) {
      var totalGenerationWeight = healingItems.reduce(function(total, item) { return total + Number(item.generationWeight); }, 0);
      var itemRoll = itemRandom() * totalGenerationWeight;
      var selectedItem = healingItems[healingItems.length - 1];
      for (var item of healingItems) {
        itemRoll -= Number(item.generationWeight);
        if (itemRoll < 0) { selectedItem = item; break; }
      }
      var itemDefinition = world.config.definitions.find(function(definition) {
        return definition.categoryKey === 'collectible' && definition.properties && definition.properties.healingItemKey === selectedItem.itemKey;
      });
      var pickupX = 150 + Math.floor(itemRandom() * 41);
      if (itemDefinition) {
        objects.push(runtimeObject(world, pattern, ordinal, {
          objectKey: itemDefinition.objectKey,
          x: pickupX,
          y: 0,
          width: itemDefinition.width,
          height: itemDefinition.height,
          properties: itemDefinition.properties
        }, itemDefinition, patternStartX, 'healing-' + selectedItem.itemKey));
      } else {
        var pickupWidth = 22;
        var pickupHeight = 22;
        var worldX = patternStartX + pickupX;
        objects.push({
          id: world.id + ':pattern:' + ordinal + ':healing:' + selectedItem.itemKey + ':cycle:0',
          objectKey: 'healing_pickup_' + selectedItem.itemKey,
          patternKey: pattern.patternKey,
          patternOrdinal: ordinal,
          type: 'healing_item',
          itemKey: selectedItem.itemKey,
          iconKey: selectedItem.iconKey,
          x: worldX,
          y: 0,
          width: pickupWidth,
          height: pickupHeight,
          color: '#65e889',
          collision: false,
          renderType: 'orb',
          centerX: worldX + pickupWidth / 2,
          centerY: pickupHeight / 2,
          heightAboveGround: pickupHeight / 2
        });
      }
    }
  }
  return objects;
}

function generateChunk(world, chunkIndex) {
  if (!world || typeof world.id !== 'string' || typeof world.seed !== 'string' || typeof world.generatorVersion !== 'string') {
    throw new TypeError('A world ID, seed, and generator version are required.');
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < MIN_CHUNK_INDEX || chunkIndex > MAX_CHUNK_INDEX) throw new RangeError('Chunk index is outside the supported range.');
  var config = world.config;
  if (!config || !Number.isInteger(config.chunkWidth) || config.chunkWidth !== 1024 || !Number.isFinite(config.safeWidth) || config.safeWidth !== 300 || !Array.isArray(config.definitions)) {
    throw new TypeError('The world uses an invalid configuration snapshot.');
  }
  var active = activePatterns(world);
  var startX = chunkIndex * config.chunkWidth;
  var endX = startX + config.chunkWidth;
  var maxPatternWidth = active.patterns.reduce(function(width, pattern) { return Math.max(width, Number(pattern.width)); }, 0);
  var index = getPatternIndex(world);
  var checkpoint = checkpointFor(index, Math.max(config.safeWidth, startX - maxPatternWidth));
  var ordinal = checkpoint.nextOrdinal;
  var patternStartX = checkpoint.nextX;
  var objects = [];
  var advanced = 0;

  while (patternStartX < endX) {
    if (advanced >= MAX_PATTERN_ADVANCE) throw new RangeError('Requested chunk is too far ahead to generate safely.');
    var pattern = choosePattern(world, ordinal, active);
    var patternEndX = patternStartX + Number(pattern.width);
    if (patternEndX > startX && patternStartX < endX) {
      var generated = pattern.patternType === 'procedural'
        ? proceduralPatternObjects(world, pattern, ordinal, patternStartX)
        : fixedPatternObjects(world, pattern, ordinal, patternStartX);
      generated.forEach(function(item) {
        if (item.x < endX && item.x + item.width > startX) objects.push(item);
      });
    }
    ordinal += 1;
    patternStartX = patternEndX;
    advanced += 1;
    if (ordinal % CHECKPOINT_INTERVAL === 0) saveCheckpoint(index, { nextOrdinal: ordinal, nextX: patternStartX });
  }
  objects.sort(function(left, right) { return left.x - right.x || left.id.localeCompare(right.id); });
  return {
    worldId: world.id,
    generatorVersion: world.generatorVersion,
    snapshotId: config.snapshotId,
    chunkIndex: chunkIndex,
    startX: startX,
    width: config.chunkWidth,
    objects: objects
  };
}

module.exports = {
  generateChunk: generateChunk,
  MIN_CHUNK_INDEX: MIN_CHUNK_INDEX,
  MAX_CHUNK_INDEX: MAX_CHUNK_INDEX,
  createRandom: createRandom,
  activePatterns: activePatterns
};