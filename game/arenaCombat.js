var MAX_PROJECTILE_RANGE = 900;
var MIN_PROJECTILE_RANGE = 120;

function attackRange(weapon) {
  if (Number.isFinite(Number(weapon && weapon.attackRange)) && Number(weapon.attackRange) > 0) return Number(weapon.attackRange);
  var speed = Number(weapon && weapon.projectileSpeed);
  if (!Number.isFinite(speed) || speed <= 0) return MIN_PROJECTILE_RANGE;
  return Math.max(MIN_PROJECTILE_RANGE, Math.min(MAX_PROJECTILE_RANGE, Math.round(speed * 18)));
}

function selectTarget(attacker, players, weapon) {
  if (!attacker || attacker.scene !== 'arena' || !Number.isFinite(attacker.x) || !Number.isFinite(attacker.y) || ![-1, 1].includes(attacker.face)) return null;
  var range = attackRange(weapon);
  var verticalTolerance = weapon && weapon.weaponType === 'ranged' ? 48 : 24;
  var candidates = (Array.isArray(players) ? players : []).filter(function(target) {
    if (!target || target.scene !== 'arena' || target.arenaAlive !== true || String(target.id) === String(attacker.id) ||
      !Number.isFinite(target.x) || !Number.isFinite(target.y)) return false;
    var dx = target.x - attacker.x;
    var dy = target.y - attacker.y;
    return dx * attacker.face > 0 && Math.abs(dx) <= range && Math.abs(dy) <= verticalTolerance;
  }).map(function(target) {
    return { target: target, distance: Math.hypot(target.x - attacker.x, target.y - attacker.y) };
  });
  candidates.sort(function(left, right) {
    return left.distance - right.distance || String(left.target.id).localeCompare(String(right.target.id));
  });
  return candidates.length ? { target: candidates[0].target, range: range, distance: candidates[0].distance } : null;
}

module.exports = { attackRange: attackRange, selectTarget: selectTarget };