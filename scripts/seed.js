var fs = require('fs');
var path = require('path');
var pool = require('../db');
var splitSqlStatements = require('./sql').splitSqlStatements;

var seedsPath = path.join(__dirname, '../seeds');
var legacySoundKeys = [
  ['melee_swing', 'swing'],
  ['basic_shot', 'shoot'],
  ['heavy_shot', 'big']
];

function statementsFor(filename) {
  return splitSqlStatements(fs.readFileSync(path.join(seedsPath, filename), 'utf8'));
}

async function normalizeLegacySoundKeys(connection) {
  for (var pair of legacySoundKeys) {
    var legacyRows = (await connection.execute('SELECT id FROM sounds WHERE sound_key = ?', [pair[0]]))[0];
    if (!legacyRows.length) continue;
    var canonicalRows = (await connection.execute('SELECT id FROM sounds WHERE sound_key = ?', [pair[1]]))[0];
    if (!canonicalRows.length) {
      await connection.execute('UPDATE sounds SET sound_key = ? WHERE id = ?', [pair[1], legacyRows[0].id]);
      continue;
    }
    if (String(canonicalRows[0].id) !== String(legacyRows[0].id)) {
      await connection.execute('UPDATE weapons SET attack_sound_id = ? WHERE attack_sound_id = ?', [canonicalRows[0].id, legacyRows[0].id]);
      await connection.execute('UPDATE sounds SET is_active = 0 WHERE id = ?', [legacyRows[0].id]);
    }
  }
}

async function seed() {
  var connection = await pool.getConnection();
  try {
    await connection.query('CREATE TABLE IF NOT EXISTS seed_runs (seed_file VARCHAR(191) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (seed_file)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    await normalizeLegacySoundKeys(connection);
    var applied = (await connection.query('SELECT seed_file FROM seed_runs'))[0].map(function(row) { return row.seed_file; });
    var seedFiles = fs.readdirSync(seedsPath).filter(function(filename) { return /^\d{3}-.+\.sql$/.test(filename); }).sort();
    for (var filename of seedFiles) {
      if (applied.includes(filename)) continue;
      for (var statement of statementsFor(filename)) await connection.query(statement);
      await connection.execute('INSERT INTO seed_runs (seed_file) VALUES (?)', [filename]);
      console.log('Applied seed ' + filename);
    }
  } finally {
    connection.release();
  }
}

seed().catch(function(error) {
  console.error('Seed failed:', error.message);
  process.exitCode = 1;
}).finally(function() {
  return pool.end();
});