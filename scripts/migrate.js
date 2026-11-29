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

async function ensureMissionCategoryColumns(connection) {
  var currentColumns = (await connection.query(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = \'mission_definitions\''
  ))[0].map(function(row) { return row.COLUMN_NAME || row.column_name; });
  var additions = [];
  if (!currentColumns.includes('category_id')) additions.push('ADD COLUMN category_id SMALLINT UNSIGNED NULL');
  if (!currentColumns.includes('tier')) additions.push('ADD COLUMN tier TINYINT UNSIGNED NULL');
  if (additions.length) await connection.query('ALTER TABLE mission_definitions ' + additions.join(', '));
}

async function ensureMissionCategoryRelations(connection) {
  var indexes = (await connection.query(
    'SELECT index_name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = \'mission_definitions\''
  ))[0].map(function(row) { return row.INDEX_NAME || row.index_name; });
  if (!indexes.includes('uq_mission_definitions_category_tier')) {
    await connection.query('ALTER TABLE mission_definitions ADD UNIQUE KEY uq_mission_definitions_category_tier (category_id, tier)');
  }
  var constraints = (await connection.query(
    'SELECT constraint_name FROM information_schema.key_column_usage WHERE constraint_schema = DATABASE() AND table_name = \'mission_definitions\' AND referenced_table_name = \'mission_categories\''
  ))[0].map(function(row) { return row.CONSTRAINT_NAME || row.constraint_name; });
  if (!constraints.includes('fk_mission_definitions_category')) {
    await connection.query('ALTER TABLE mission_definitions ADD CONSTRAINT fk_mission_definitions_category FOREIGN KEY (category_id) REFERENCES mission_categories (id) ON DELETE RESTRICT');
  }
}

async function ensureMissionRunEndReason(connection, statement) {
  var columns = (await connection.query(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = \'mission_run_sessions\''
  ))[0].map(function(row) { return row.COLUMN_NAME || row.column_name; });
  if (!columns.includes('end_reason')) await connection.query(statement);
}

async function ensureWorldCatalogSchema(connection, statements) {
  async function columns(table) {
    return (await connection.query(
      'SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?',
      [table]
    ))[0].map(function(row) { return row.COLUMN_NAME || row.column_name; });
  }
  async function indexes(table) {
    return (await connection.query(
      'SELECT index_name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ?',
      [table]
    ))[0].map(function(row) { return row.INDEX_NAME || row.index_name; });
  }
  async function addColumn(table, column, definition) {
    if (!(await columns(table)).includes(column)) await connection.query('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  }
  async function addIndex(table, name, definition) {
    if (!(await indexes(table)).includes(name)) await connection.query('ALTER TABLE ' + table + ' ADD ' + definition);
  }
  async function hasConstraint(table, name) {
    var rows = (await connection.query(
      'SELECT constraint_name FROM information_schema.table_constraints WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ?',
      [table, name]
    ))[0];
    return rows.length > 0;
  }

  await addColumn('game_levels', 'music_sequence_id', 'BIGINT UNSIGNED NULL');
  await addColumn('game_levels', 'version', 'INT UNSIGNED NOT NULL DEFAULT 1');
  await addColumn('game_levels', 'is_active', 'TINYINT(1) NOT NULL DEFAULT 1');
  await addIndex('game_levels', 'ix_game_levels_music_sequence', 'KEY ix_game_levels_music_sequence (music_sequence_id)');
  if (!(await hasConstraint('game_levels', 'fk_game_levels_music_sequence'))) {
    await connection.query('ALTER TABLE game_levels ADD CONSTRAINT fk_game_levels_music_sequence FOREIGN KEY (music_sequence_id) REFERENCES music_sequences (id) ON DELETE SET NULL');
  }

  await addColumn('generation_patterns', 'width', 'DECIMAL(10,2) NOT NULL DEFAULT 300');
  await addColumn('generation_patterns', 'pattern_type', "ENUM('fixed', 'procedural') NOT NULL DEFAULT 'fixed'");
  await addColumn('generation_patterns', 'version', 'INT UNSIGNED NOT NULL DEFAULT 1');
  if (await hasConstraint('generation_patterns', 'chk_generation_patterns_weight')) {
    await connection.query('ALTER TABLE generation_patterns DROP CHECK chk_generation_patterns_weight');
  }

  await addColumn('level_object_placements', 'spawn_key', 'VARCHAR(64) NULL');
  await addColumn('level_object_placements', 'relative_to_placement_id', 'BIGINT UNSIGNED NULL');
  await addColumn('level_object_placements', 'relative_offset_x', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
  await addColumn('level_object_placements', 'relative_offset_y', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
  await addIndex('level_object_placements', 'uq_level_placement_spawn', 'UNIQUE KEY uq_level_placement_spawn (level_id, spawn_key)');
  await addIndex('level_object_placements', 'ix_level_placement_relative', 'KEY ix_level_placement_relative (relative_to_placement_id)');
  if (!(await hasConstraint('level_object_placements', 'fk_level_placement_relative'))) {
    await connection.query('ALTER TABLE level_object_placements ADD CONSTRAINT fk_level_placement_relative FOREIGN KEY (relative_to_placement_id) REFERENCES level_object_placements (id) ON DELETE SET NULL');
  }

  var createPatternPlacements = statements.find(function(statement) { return statement.startsWith('CREATE TABLE IF NOT EXISTS generation_pattern_placements'); });
  if (!createPatternPlacements) throw new Error('World catalog migration is missing generation_pattern_placements.');
  await connection.query(createPatternPlacements);
}

async function ensureLegacyCompletionProvenance(connection) {
  var checks = (await connection.query(
    'SELECT check_clause FROM information_schema.check_constraints WHERE constraint_schema = DATABASE() AND constraint_name = \'chk_player_mission_completion_provenance\''
  ))[0];
  var clause = checks[0] && (checks[0].CHECK_CLAUSE || checks[0].check_clause);
  if (clause && clause.includes('legacy_progress')) return;
  if (clause) await connection.query('ALTER TABLE player_mission_completions DROP CHECK chk_player_mission_completion_provenance');
  await connection.query("ALTER TABLE player_mission_completions ADD CONSTRAINT chk_player_mission_completion_provenance CHECK (provenance IN ('verified_event', 'legacy_history', 'legacy_progress'))");
}

async function validateMissionCategories(connection) {
  var categories = (await connection.query(
    'SELECT c.category_key, COUNT(d.id) AS tier_count, MIN(d.tier) AS min_tier, MAX(d.tier) AS max_tier, SUM(d.repeatable <> 0) AS repeatable_count FROM mission_categories c LEFT JOIN mission_definitions d ON d.category_id = c.id AND d.is_active = 1 GROUP BY c.id, c.category_key ORDER BY c.sort_order'
  ))[0];
  var invalid = categories.length !== 4 || categories.some(function(row) {
    return Number(row.tier_count) !== 10 || Number(row.min_tier) !== 1 || Number(row.max_tier) !== 10 || Number(row.repeatable_count) !== 0;
  });
  var unassigned = (await connection.query(
    'SELECT COUNT(*) AS count FROM mission_definitions WHERE is_active = 1 AND (category_id IS NULL OR tier IS NULL)'
  ))[0][0];
  var tiers = (await connection.query(
    'SELECT c.category_key, d.tier, d.target_value, d.reward_coins FROM mission_categories c JOIN mission_definitions d ON d.category_id = c.id WHERE d.is_active = 1 ORDER BY c.sort_order, d.tier'
  ))[0];
  var priorTargetByCategory = Object.create(null);
  var invalidTier = tiers.some(function(row, index) {
    var previousTarget = priorTargetByCategory[row.category_key];
    var target = Number(row.target_value);
    priorTargetByCategory[row.category_key] = target;
    return Number(row.tier) !== index % 10 + 1
      || (previousTarget !== undefined && target <= previousTarget)
      || Number(row.reward_coins) < 0;
  });
  if (invalid || invalidTier || Number(unassigned.count) !== 0 || tiers.length !== 40) {
    throw new Error('Mission category migration validation failed; expected four categories with ten active non-repeatable tiers each.');
  }
}

async function apply(connection, filename) {
  if (filename === '009-legacy-progress-completions.sql') await ensureLegacyCompletionProvenance(connection);
  var statements = statementsFor(filename);
  if (filename === '010-world-catalog-schema.sql') {
    await ensureWorldCatalogSchema(connection, statements);
  } else {
    for (var statement of statements) {
      if (filename === '005-sound-recipes.sql' && statement.startsWith('ALTER TABLE sounds')) {
        await ensureSoundColumns(connection, statement);
      } else if (filename === '017-chat-statistics-transfers.sql' && statement.startsWith('ALTER TABLE mission_run_sessions')) {
        await ensureMissionRunEndReason(connection, statement);
      } else if (filename === '008-mission-categories.sql' && statement.startsWith('CREATE TABLE IF NOT EXISTS mission_categories')) {
        await connection.query(statement);
        await ensureMissionCategoryColumns(connection);
      } else {
        await connection.query(statement);
      }
    }
  }
  if (filename === '008-mission-categories.sql') {
    await ensureMissionCategoryRelations(connection);
    await validateMissionCategories(connection);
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