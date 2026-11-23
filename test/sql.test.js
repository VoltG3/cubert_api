var test = require('node:test');
var assert = require('node:assert/strict');
var splitSqlStatements = require('../scripts/sql').splitSqlStatements;

test('splits SQL terminators without breaking quoted semicolons or escaped quotes', function() {
  var statements = splitSqlStatements("INSERT INTO t VALUES ('text; value'); SELECT 'it''s; valid'; UPDATE `semi;table` SET value = 'escaped\\';still quoted';");
  assert.equal(statements.length, 3);
  assert.match(statements[0], /text; value/);
  assert.match(statements[1], /it''s; valid/);
  assert.match(statements[2], /semi;table/);
});