var connectionsByUser = new Map();

function add(userId) {
  var key = String(userId);
  var count = connectionsByUser.get(key) || 0;
  connectionsByUser.set(key, count + 1);
  return count === 0;
}

function remove(userId) {
  var key = String(userId);
  var count = connectionsByUser.get(key) || 0;
  if (count <= 1) {
    connectionsByUser.delete(key);
    return count === 1;
  }
  connectionsByUser.set(key, count - 1);
  return false;
}

function isOnline(userId) {
  return (connectionsByUser.get(String(userId)) || 0) > 0;
}

function onlineUserIds() {
  return Array.from(connectionsByUser.keys());
}

module.exports = { add: add, remove: remove, isOnline: isOnline, onlineUserIds: onlineUserIds };