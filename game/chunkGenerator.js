var crypto = require('crypto');

var MIN_CHUNK_INDEX = 0;
var MAX_CHUNK_INDEX = 100000;
var OBSTACLE_SLOTS = 3;

function createRandom(seed, generatorVersion, chunkIndex) {
  var digest = crypto.createHash('sha256').update(String(seed) + ':' + generatorVersion + ':' + chunkIndex).digest();
  var state = digest.readUInt32LE(0) || 0x6d2b79f5;
  return function() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function generateChunk(world, chunkIndex) {
  if (!world || typeof world.seed !== 'string' || typeof world.generatorVersion !== 'string') throw new TypeError('A world seed and generator version are required.');
  if (!Number.isInteger(chunkIndex) || chunkIndex < MIN_CHUNK_INDEX || chunkIndex > MAX_CHUNK_INDEX) throw new RangeError('Chunk index is outside the supported range.');
  var config = world.config;
  if (!config || !Number.isInteger(config.chunkWidth) || config.chunkWidth < 256 || !Array.isArray(config.supportedPatterns) || config.supportedPatterns.length !== 2 || !Number.isFinite(config.orbChance) || config.orbChance < 0 || config.orbChance > 1) throw new TypeError('The world uses an unsupported generation profile.');
  var totalWeight = config.supportedPatterns.reduce(function(total, pattern) { return total + pattern.weight; }, 0);
  if (totalWeight !== 100 || config.supportedPatterns.some(pattern => !Number.isFinite(pattern.weight) || pattern.weight <= 0 || !Number.isFinite(pattern.height) || !Number.isFinite(pattern.damage))) throw new TypeError('Supported pattern weights must total 100.');
  var random = createRandom(world.seed, world.generatorVersion, chunkIndex);
  var startX = chunkIndex * config.chunkWidth;
  var objects = [];
  for (var slot = 0; slot < OBSTACLE_SLOTS; slot += 1) {
    var patternRoll = random() * totalWeight;
    var pattern = config.supportedPatterns.find(function(item) {
      patternRoll -= item.weight;
      return patternRoll < 0;
    }) || config.supportedPatterns[config.supportedPatterns.length - 1];
    var x = startX + 120 + slot * 300 + Math.floor(random() * 40);
    objects.push({ id: world.id + ':chunk:' + chunkIndex + ':spike:' + slot, type: 'spike', x: x, height: pattern.height, damage: pattern.damage, pattern: pattern.key });
    if (random() < config.orbChance) {
      objects.push({ id: world.id + ':chunk:' + chunkIndex + ':orb:' + slot + ':cycle:0', type: 'orb', x: x + 150, heightAboveGround: 60 + Math.floor(random() * 110), spawnCycle: 0 });
    }
  }
  return { worldId: world.id, generatorVersion: world.generatorVersion, chunkIndex: chunkIndex, startX: startX, width: config.chunkWidth, objects: objects };
}

module.exports = { generateChunk: generateChunk, MIN_CHUNK_INDEX: MIN_CHUNK_INDEX, MAX_CHUNK_INDEX: MAX_CHUNK_INDEX };