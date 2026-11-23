function splitSqlStatements(sql) {
  var statements = [];
  var current = '';
  var quote = null;
  var escaped = false;

  for (var index = 0; index < sql.length; index += 1) {
    var character = sql[index];
    if (quote) {
      current += character;
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === quote) {
        if (sql[index + 1] === quote) {
          current += sql[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
    } else if (character === '\'' || character === '"' || character === '`') {
      quote = character;
      current += character;
    } else if (character === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
    } else {
      current += character;
    }
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

module.exports = { splitSqlStatements: splitSqlStatements };