var fs = require('fs');
var path = require('path');
var pool = require('../db');
var splitSqlStatements = require('./sql').splitSqlStatements;

var migrationsPath = path.join(__dirname, '../migrations');
var baselineTables = ['player_progress', 'sounds', 'weapons', 'hats'];

function statementsFor(filename) {
  return splitSqlStatements(fs.readFileSync(path.join(migrationsPath, filename), 'utf8'));
}

async function ensureSoundColumns(connection, statement) {
  var currentColumns = (await connection.query(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = \'sounds\''
  ))[0].map(function(row) { return row.COLUMN_NAME || row.column_name; });
  var missing = ['recipe_json', 'duration_ms'].filter(function(column) { return !currentColumns.includes(column); });
  if (!missing.length) return;
  var additions = missing.map(function(column) {
    return column === 'recipe_json' ? 'ADD COLUMN recipe_json JSON NULL' : 'ADD COLUMN duration_ms INT UNSIGNED NULL';
  });
  await connection.query('ALTER TABLE sounds ' + additions.join(', '));
}

async function apply(connection, filename) {
  for (var statement of statementsFor(filename)) {
    if (filename === '005-sound-recipes.sql' && statement.startsWith('ALTER TABLE sounds')) {
      await ensureSoundColumns(connection, statement);
    } else {
      await connection.query(statement);
    }
  }
  await connection.execute('INSERT INTO schema_migrations (version) VALUES (?)', [filename]);
  console.log('Applied ' + filename);
}

async function migrate() {
  var connection = await pool.getConnection();
  try {
    await connection.query('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(191) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (version)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    var known = (await connection.query('SELECT version FROM schema_migrations'))[0].map(function(row) { return row.version; });
    var baselineApplied = known.includes('001-player-progress.sql') && known.includes('002-item-catalog.sql');

    if (!baselineApplied) {
      var existing = (await connection.execute(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (?, ?, ?, ?)',
        baselineTables
      ))[0].map(function(row) { return row.TABLE_NAME || row.table_name; });
      if (existing.length === baselineTables.length) {
        await connection.execute('INSERT IGNORE INTO schema_migrations (version) VALUES (?), (?)', ['001-player-progress.sql', '002-item-catalog.sql']);
        console.log('Recorded existing baseline migrations without rerunning catalog seeds.');
        known.push('001-player-progress.sql', '002-item-catalog.sql');
      } else if (existing.length) {
        throw new Error('The legacy baseline schema is partial (' + existing.join(', ') + '); inspect it and resolve manually before migrating.');
      }
    }

    var migrationFiles = fs.readdirSync(migrationsPath)
      .filter(function(filename) { return /^\d{3}-.+\.sql$/.test(filename) && !filename.endsWith('.down.sql'); })
      .sort();
    for (var filename of migrationFiles) {
      if (known.includes(filename)) continue;
      await apply(connection, filename);
    }
  } finally {
    connection.release();
  }
}

migrate().catch(function(error) {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
}).finally(function() {
  return pool.end();
});