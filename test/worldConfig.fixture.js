var normalizeWorldConfiguration = require('../game/worldConfig').normalizeWorldConfiguration;

function definition(objectKey, categoryKey, renderType, width, height, flags, properties) {
  return {
    objectKey: objectKey,
    categoryKey: categoryKey,
    definitionName: objectKey,
    definitionDescription: objectKey,
    renderType: renderType,
    iconKey: categoryKey === 'station' ? objectKey : null,
    color: '#0ff',
    definitionWidth: width,
    definitionHeight: height,
    isSolid: flags && flags.solid,
    isCollectible: flags && flags.collectible,
    isHazard: flags && flags.hazard,
    definitionProperties: properties || {}
  };
}

function level(levelKey, worldWidth) {
  return {
    levelKey: levelKey,
    name: levelKey,
    generationType: levelKey === 'run' ? 'procedural' : 'static',
    worldWidth: worldWidth,
    version: 2,
    settingsJson: { groundOffset: 60, safeWidth: 300 },
    musicSequenceId: levelKey,
    musicSequenceKey: 'background_' + levelKey,
    musicSequenceName: levelKey,
    musicIntervalMs: 300,
    musicSequenceJson: { notes: [110, 165, 220, 165], noteDurationMs: 350, type: 'triangle', volume: 0.035 }
  };
}

function placement(id, levelKey, objectKey, x, y, options) {
  options = options || {};
  return {
    id: String(id),
    levelKey: levelKey,
    objectKey: objectKey,
    x: x,
    y: y,
    widthOverride: options.width === undefined ? null : options.width,
    heightOverride: options.height === undefined ? null : options.height,
    propertiesJson: options.properties || {},
    sortOrder: options.sortOrder || id,
    spawnKey: options.spawnKey || null,
    relativeToPlacementId: options.relativeToPlacementId || null,
    relativeOffsetX: options.relativeOffsetX || 0,
    relativeOffsetY: options.relativeOffsetY || 0
  };
}

function createRawWorldConfiguration() {
  var definitions = [
    definition('station_hat_shop', 'station', 'station', 90, 90, {}, { interaction: 'hats' }),
    definition('station_accessory_shop', 'station', 'station', 90, 90, {}, { interaction: 'accessories' }),
    definition('station_items_shop', 'station', 'station', 90, 90, {}, { interaction: 'items' }),
    definition('station_arena', 'station', 'station', 90, 90, {}, { scene: 'arena' }),
    definition('station_bubble_run', 'station', 'station', 90, 90, {}, { scene: 'run' }),
    definition('spawn_point', 'marker', 'marker', 0, 0),
    definition('platform_thin', 'platform', 'rectangle', null, 12, { solid: 1 }, { oneWay: true }),
    definition('hazard_spike_small_red', 'hazard', 'triangle', 24, 18, { hazard: 1 }, { damage: 25 }),
    definition('hazard_spike_tall_orange', 'hazard', 'triangle', 24, 44, { hazard: 1 }, { damage: 30 }),
    definition('orb_cyan', 'collectible', 'orb', 16, 16, { collectible: 1 }, { coinReward: 1 })
  ];
  [
    ['apple', 'apple'],
    ['chicken_leg', 'chicken-leg'],
    ['medkit', 'medkit']
  ].forEach(function(entry) {
    var healingPickup = definition('healing_pickup_' + entry[0], 'collectible', 'orb', 22, 22, { collectible: 1 }, { healingItemKey: entry[0] });
    healingPickup.iconKey = entry[1];
    definitions.push(healingPickup);
  });
  var patterns = [
    { id: '101', levelKey: 'run', patternKey: 'default-generation', name: 'Default', weight: 150, isActive: 1, width: 300, patternType: 'procedural', version: 1, patternJson: { hazardKeys: ['hazard_spike_small_red', 'hazard_spike_tall_orange'], hazardWeights: [2, 1], xMin: 80, xMax: 120, y: 0, orbChance: 1, orbX: 230, orbCenterYMin: 60, orbCenterYMax: 169, healingItemChance: 0.3 } },
    { id: '102', levelKey: 'run', patternKey: 'stair-challenge', name: 'Stair', weight: 15, isActive: 1, width: 400, patternType: 'fixed', version: 1, patternJson: {} },
    { id: '103', levelKey: 'run', patternKey: 'floating-platforms', name: 'Floating', weight: 12, isActive: 1, width: 600, patternType: 'fixed', version: 1, patternJson: {} },
    { id: '104', levelKey: 'run', patternKey: 'orb-bonus', name: 'Orbs', weight: 5, isActive: 1, width: 300, patternType: 'fixed', version: 1, patternJson: {} },
    { id: '105', levelKey: 'run', patternKey: 'empty-road', name: 'Empty', weight: 10, isActive: 1, width: 200, patternType: 'fixed', version: 1, patternJson: {} },
    { id: '106', levelKey: 'run', patternKey: 'custom-challenge', name: 'Custom', weight: 8, isActive: 1, width: 500, patternType: 'fixed', version: 1, patternJson: {} }
  ];
  return {
    levels: [level('lobby', 2300), level('arena', 1700), level('run', null)],
    definitions: definitions,
    healingItems: [
      { itemKey: 'apple', name: 'Apple', price: 5, healAmount: 5, sortOrder: 1, iconKey: 'apple', isActive: 1, generationEnabled: 1, generationWeight: 70 },
      { itemKey: 'chicken_leg', name: 'Chicken Leg', price: 10, healAmount: 15, sortOrder: 2, iconKey: 'chicken-leg', isActive: 1, generationEnabled: 1, generationWeight: 25 },
      { itemKey: 'medkit', name: 'Medkit', price: 50, healAmount: 50, sortOrder: 3, iconKey: 'medkit', isActive: 1, generationEnabled: 1, generationWeight: 5 }
    ],
    placements: [
      placement(1, 'lobby', 'station_hat_shop', 300, 0, { sortOrder: 1 }),
      placement(17, 'lobby', 'station_accessory_shop', 455, 0, { sortOrder: 2 }),
      placement(18, 'lobby', 'station_items_shop', 605, 0, { sortOrder: 100 }),
      placement(2, 'lobby', 'station_arena', 1705, 0, { sortOrder: 2 }),
      placement(3, 'lobby', 'station_bubble_run', 2055, 0, { sortOrder: 3 }),
      placement(4, 'lobby', 'spawn_point', 100, 0, { spawnKey: 'start', sortOrder: 10 }),
      placement(5, 'lobby', 'spawn_point', 1680, 0, { spawnKey: 'return_from_arena', relativeToPlacementId: '2', relativeOffsetX: -70, sortOrder: 11 }),
      placement(6, 'lobby', 'spawn_point', 2030, 0, { spawnKey: 'return_from_run', relativeToPlacementId: '3', relativeOffsetX: -70, sortOrder: 12 }),
      placement(7, 'arena', 'spawn_point', 100, 0, { spawnKey: 'start', sortOrder: 10 }),
      placement(9, 'arena', 'spawn_point', 100, 0, { spawnKey: 'arena_01', sortOrder: 1000 }),
      placement(10, 'arena', 'spawn_point', 500, 0, { spawnKey: 'arena_02', sortOrder: 1001 }),
      placement(11, 'arena', 'spawn_point', 1120, 0, { spawnKey: 'arena_03', sortOrder: 1002 }),
      placement(12, 'arena', 'spawn_point', 1600, 0, { spawnKey: 'arena_04', sortOrder: 1003 }),
      placement(13, 'arena', 'spawn_point', 300, 120, { spawnKey: 'arena_05', sortOrder: 1004 }),
      placement(14, 'arena', 'spawn_point', 1400, 120, { spawnKey: 'arena_06', sortOrder: 1005 }),
      placement(15, 'arena', 'spawn_point', 630, 24, { spawnKey: 'arena_07', sortOrder: 1006 }),
      placement(16, 'arena', 'spawn_point', 1050, 24, { spawnKey: 'arena_08', sortOrder: 1007 }),
      placement(8, 'run', 'spawn_point', 100, 0, { spawnKey: 'start', sortOrder: 10 })
    ],
    patterns: patterns,
    patternPlacements: [
      { ...placement(201, 'run', 'platform_thin', 64, 88, { width: 112, height: 12, sortOrder: 1 }), patternId: '103' },
      { ...placement(202, 'run', 'orb_cyan', 112, 122, { width: 16, height: 16, sortOrder: 2 }), patternId: '103' },
      { ...placement(203, 'run', 'orb_cyan', 52, 44, { width: 16, height: 16, sortOrder: 1 }), patternId: '104' }
    ]
  };
}

function createWorldConfiguration() {
  return normalizeWorldConfiguration(createRawWorldConfiguration());
}

module.exports = {
  createRawWorldConfiguration: createRawWorldConfiguration,
  createWorldConfiguration: createWorldConfiguration
};