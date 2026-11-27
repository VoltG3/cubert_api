var DEFAULT_WEAPON_BEHAVIOR = {
  fist: { maxCharges: 10, rechargeMs: 3000, effectDurationMs: 500, activationDelayMs: 0 },
  sword: { maxCharges: 3, rechargeMs: 5000, effectDurationMs: 650, activationDelayMs: 0 },
  katana: { maxCharges: 2, rechargeMs: 8000, effectDurationMs: 700, activationDelayMs: 0 },
  hammer: { maxCharges: 3, rechargeMs: 10000, effectDurationMs: 1000, activationDelayMs: 120 },
  ray: { maxCharges: 1, rechargeMs: 14000, effectDurationMs: 750, activationDelayMs: 100 },
  spread: { maxCharges: 2, rechargeMs: 12000, effectDurationMs: 950, activationDelayMs: 120 },
  plasma: { maxCharges: 1, rechargeMs: 22000, effectDurationMs: 1200, activationDelayMs: 350 },
  dagger: { maxCharges: 1, rechargeMs: 30000, effectDurationMs: 30000, activationDelayMs: 300 },
  spear: { maxCharges: 2, rechargeMs: 9000, effectDurationMs: 950, activationDelayMs: 150 },
  laser: { maxCharges: 4, rechargeMs: 7000, effectDurationMs: 600, activationDelayMs: 0 },
  frost: { maxCharges: 3, rechargeMs: 10000, effectDurationMs: 1300, activationDelayMs: 0 },
  rail: { maxCharges: 1, rechargeMs: 25000, effectDurationMs: 900, activationDelayMs: 450 },
  nova: { maxCharges: 2, rechargeMs: 12000, effectDurationMs: 1000, activationDelayMs: 160 },
  axe: { maxCharges: 2, rechargeMs: 12000, effectDurationMs: 1400, activationDelayMs: 200 },
  saw: { maxCharges: 5, rechargeMs: 8000, effectDurationMs: 800, activationDelayMs: 0 },
  bow: { maxCharges: 2, rechargeMs: 9000, effectDurationMs: 900, activationDelayMs: 250 },
  duck: { maxCharges: 4, rechargeMs: 7000, effectDurationMs: 900, activationDelayMs: 0 },
  boom: { maxCharges: 2, rechargeMs: 14000, effectDurationMs: 1200, activationDelayMs: 150 },
  tesla: { maxCharges: 3, rechargeMs: 10000, effectDurationMs: 1300, activationDelayMs: 150 },
  cosmic: { maxCharges: 2, rechargeMs: 11000, effectDurationMs: 1100, activationDelayMs: 120 },
  death: { maxCharges: 1, rechargeMs: 30000, effectDurationMs: 1800, activationDelayMs: 500 }
};

function whole(value, minimum, maximum) {
  var parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

function normalizeConfig(weaponId, config, existing) {
  if (!config || typeof config !== 'object') return null;
  var maxCharges = whole(config.maxCharges, 1, 100);
  var rechargeMs = whole(config.rechargeMs, 100, 600000);
  var attackCooldownMs = whole(config.attackCooldownMs, 0, 120000);
  var effectDurationMs = whole(config.effectDurationMs, 1, 60000);
  var activationDelayMs = whole(config.activationDelayMs, 0, 10000);
  if ([maxCharges, rechargeMs, attackCooldownMs, effectDurationMs, activationDelayMs].some(function(value) { return value === null; })) return null;
  return {
    weaponId: weaponId,
    maxCharges: maxCharges,
    rechargeMs: rechargeMs,
    attackCooldownMs: attackCooldownMs,
    effectDurationMs: effectDurationMs,
    activationDelayMs: activationDelayMs,
    currentCharges: existing && Number.isSafeInteger(existing.currentCharges) ? Math.min(existing.currentCharges, maxCharges) : maxCharges
  };
}

function WeaponEnergyManager({ now, configs } = {}) {
  this.now = now || Date.now;
  this.configs = new Map();
  this.players = new Map();
  Object.keys(DEFAULT_WEAPON_BEHAVIOR).forEach(weaponId => {
    this.configure(weaponId, Object.assign({ attackCooldownMs: 0 }, DEFAULT_WEAPON_BEHAVIOR[weaponId]));
  });
  if (configs) Object.keys(configs).forEach(weaponId => this.configure(weaponId, configs[weaponId]));
}

WeaponEnergyManager.prototype.configure = function(weaponId, config) {
  if (typeof weaponId !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(weaponId)) return false;
  var existing = this.configs.get(weaponId);
  var normalized = normalizeConfig(weaponId, config, existing);
  if (!normalized) return false;
  this.configs.set(weaponId, normalized);
  this.players.forEach(function(player) {
    var state = player.get(weaponId);
    if (state) {
      state.charges = Math.min(state.charges, normalized.maxCharges);
      state.pendingRecharges = state.pendingRecharges.slice(0, normalized.maxCharges - state.charges);
    }
  });
  return true;
};

WeaponEnergyManager.prototype.configFor = function(weaponId, override) {
  var config = this.configs.get(weaponId);
  if (!config || !override) return config || null;
  return normalizeConfig(weaponId, Object.assign({}, config, override), config) || config;
};

WeaponEnergyManager.prototype.playerState = function(userId, weaponId, override) {
  var config = this.configFor(weaponId, override);
  if (!config) return null;
  var userKey = String(userId);
  var player = this.players.get(userKey);
  if (!player) {
    player = new Map();
    this.players.set(userKey, player);
  }
  var state = player.get(weaponId);
  if (!state) {
    state = { charges: config.maxCharges, pendingRecharges: [], attackCooldownAt: 0 };
    player.set(weaponId, state);
  } else {
    state.charges = Math.min(state.charges, config.maxCharges);
    state.pendingRecharges = state.pendingRecharges.slice(0, config.maxCharges - state.charges);
  }
  return { config: config, state: state };
};

WeaponEnergyManager.prototype.refresh = function(userId, weaponId, override) {
  var values = this.playerState(userId, weaponId, override);
  if (!values) return null;
  var state = values.state;
  var now = this.now();
  while (state.pendingRecharges.length && state.pendingRecharges[0] <= now) {
    state.pendingRecharges.shift();
    state.charges = Math.min(values.config.maxCharges, state.charges + 1);
  }
  return this.stateSnapshot(values.config, state);
};

WeaponEnergyManager.prototype.stateSnapshot = function(config, state) {
  var nextChargeAt = state.pendingRecharges.length ? state.pendingRecharges[0] : null;
  return {
    weaponId: config.weaponId,
    charges: state.charges,
    maxCharges: config.maxCharges,
    rechargeMs: config.rechargeMs,
    rechargeStartedAt: nextChargeAt === null ? null : nextChargeAt - config.rechargeMs,
    nextChargeAt: nextChargeAt,
    pendingRecharges: state.pendingRecharges.slice(),
    attackCooldownAt: state.attackCooldownAt,
    attackCooldownMs: config.attackCooldownMs,
    effectDurationMs: config.effectDurationMs,
    activationDelayMs: config.activationDelayMs
  };
};

WeaponEnergyManager.prototype.consume = function(userId, weaponId, override) {
  var values = this.playerState(userId, weaponId, override);
  if (!values) return { error: 'Weapon is not configured.' };
  var snapshot = this.refresh(userId, weaponId, override);
  var state = values.state;
  var now = this.now();
  if (state.attackCooldownAt > now) return { error: 'Weapon attack is cooling down.', retryAt: state.attackCooldownAt, state: snapshot };
  if (state.charges <= 0) return { error: 'Weapon has no charges.', retryAt: snapshot.nextChargeAt, state: snapshot };
  state.charges -= 1;
  state.attackCooldownAt = now + values.config.attackCooldownMs;
  var nextRechargeBase = state.pendingRecharges.length ? state.pendingRecharges[state.pendingRecharges.length - 1] : now;
  state.pendingRecharges.push(Math.max(now, nextRechargeBase) + values.config.rechargeMs);
  return { state: this.stateSnapshot(values.config, state), usedAt: now };
};

WeaponEnergyManager.prototype.snapshot = function(userId, overrides) {
  var snapshot = {};
  this.configs.forEach((config, weaponId) => { snapshot[weaponId] = this.refresh(userId, weaponId, overrides && overrides[weaponId]); });
  return { serverTime: this.now(), weapons: snapshot };
};

WeaponEnergyManager.prototype.hydrate = function(userId, weaponId, savedState, override) {
  var values = this.playerState(userId, weaponId, override);
  if (!values || !savedState || typeof savedState !== 'object') return false;
  var charges = whole(savedState.currentCharges, 0, values.config.maxCharges);
  var pending = savedState.pendingRecharges;
  if (typeof pending === 'string') {
    try { pending = JSON.parse(pending); } catch (error) { pending = null; }
  }
  if (charges === null || !Array.isArray(pending)) return false;
  values.state.charges = charges;
  values.state.pendingRecharges = pending.filter(function(time) {
    return Number.isSafeInteger(Number(time)) && Number(time) >= 0 && Number(time) <= this.now() + 604800000;
  }, this).map(Number).sort(function(left, right) { return left - right; }).slice(0, values.config.maxCharges - charges);
  values.state.attackCooldownAt = whole(savedState.attackCooldownAt || 0, 0, Number.MAX_SAFE_INTEGER) || 0;
  this.refresh(userId, weaponId, override);
  return true;
};

WeaponEnergyManager.prototype.serialize = function(userId, weaponId, override) {
  var state = this.refresh(userId, weaponId, override);
  if (!state) return null;
  return {
    currentCharges: state.charges,
    pendingRecharges: state.pendingRecharges,
    attackCooldownAt: state.attackCooldownAt
  };
};

WeaponEnergyManager.prototype.refillUser = function(userId, overrides) {
  var result = {};
  this.configs.forEach((config, weaponId) => {
    var override = overrides && overrides[weaponId];
    var values = this.playerState(userId, weaponId, override);
    values.state.charges = values.config.maxCharges;
    values.state.pendingRecharges = [];
    values.state.attackCooldownAt = 0;
    result[weaponId] = this.stateSnapshot(values.config, values.state);
  });
  return result;
};

WeaponEnergyManager.prototype.clearUser = function(userId) {
  return this.players.delete(String(userId));
};

module.exports = {
  WeaponEnergyManager: WeaponEnergyManager,
  DEFAULT_WEAPON_BEHAVIOR: DEFAULT_WEAPON_BEHAVIOR,
  normalizeConfig: normalizeConfig
};