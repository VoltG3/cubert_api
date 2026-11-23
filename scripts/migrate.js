var fs = require('fs');
var path = require('path');
var pool = require('../db');

async function migrate() {
  var sql = fs.readFileSync(path.join(__dirname, '../migrations/001-player-progress.sql'), 'utf8');
  await pool.query(sql);
  console.log('Applied 001-player-progress.sql');
}

migrate().catch(function(error) {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
}).finally(function() {
  return pool.end();
});