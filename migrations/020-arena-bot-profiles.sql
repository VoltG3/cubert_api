CREATE TABLE IF NOT EXISTS arena_bot_profiles (
  profile_key VARCHAR(32) NOT NULL,
  name VARCHAR(48) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  spawn_weight DECIMAL(6,2) NOT NULL,
  movement_speed DECIMAL(6,2) NOT NULL,
  jump_probability DECIMAL(5,4) NOT NULL,
  double_jump_enabled TINYINT(1) NOT NULL DEFAULT 1,
  platform_usage DECIMAL(5,4) NOT NULL,
  wander_probability DECIMAL(5,4) NOT NULL,
  idle_duration_ms INT UNSIGNED NOT NULL,
  direction_change_interval_ms INT UNSIGNED NOT NULL,
  separation_enabled TINYINT(1) NOT NULL DEFAULT 1,
  respawn_delay_ms INT UNSIGNED NOT NULL DEFAULT 3000,
  spawn_protection_ms INT UNSIGNED NOT NULL DEFAULT 3000,
  behavior_key VARCHAR(24) NOT NULL,
  configuration_version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (profile_key),
  CONSTRAINT chk_arena_bot_spawn_weight CHECK (spawn_weight BETWEEN 0 AND 100),
  CONSTRAINT chk_arena_bot_speed CHECK (movement_speed BETWEEN 20 AND 220),
  CONSTRAINT chk_arena_bot_jump_probability CHECK (jump_probability BETWEEN 0 AND 1),
  CONSTRAINT chk_arena_bot_platform_usage CHECK (platform_usage BETWEEN 0 AND 1),
  CONSTRAINT chk_arena_bot_wander_probability CHECK (wander_probability BETWEEN 0 AND 1),
  CONSTRAINT chk_arena_bot_idle_duration CHECK (idle_duration_ms <= 10000),
  CONSTRAINT chk_arena_bot_decision_interval CHECK (direction_change_interval_ms BETWEEN 100 AND 10000),
  CONSTRAINT chk_arena_bot_respawn_delay CHECK (respawn_delay_ms BETWEEN 100 AND 60000),
  CONSTRAINT chk_arena_bot_spawn_protection CHECK (spawn_protection_ms <= 30000),
  CONSTRAINT chk_arena_bot_behavior CHECK (behavior_key IN ('aggressive', 'passive', 'explorer', 'defensive', 'unpredictable'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO arena_bot_profiles
  (profile_key, name, enabled, spawn_weight, movement_speed, jump_probability, double_jump_enabled, platform_usage, wander_probability, idle_duration_ms, direction_change_interval_ms, separation_enabled, respawn_delay_ms, spawn_protection_ms, behavior_key)
VALUES
  ('aggressive', 'Aggressive', 1, 3, 115, 0.3000, 1, 0.3500, 0.2500, 350, 800, 1, 3000, 3000, 'aggressive'),
  ('passive', 'Passive', 1, 2, 65, 0.1200, 0, 0.2000, 0.5500, 1800, 2400, 1, 3000, 3000, 'passive'),
  ('explorer', 'Explorer', 1, 2, 90, 0.6200, 1, 0.9000, 0.4000, 650, 1500, 1, 3000, 3000, 'explorer'),
  ('defensive', 'Defensive', 1, 1, 55, 0.2000, 1, 0.4500, 0.2500, 900, 2100, 1, 3000, 3000, 'defensive'),
  ('unpredictable', 'Unpredictable', 1, 2, 100, 0.4500, 1, 0.6500, 0.6500, 500, 700, 1, 3000, 3000, 'unpredictable');

CREATE TABLE IF NOT EXISTS arena_bot_settings (
  arena_key VARCHAR(32) NOT NULL,
  max_bot_count TINYINT UNSIGNED NOT NULL DEFAULT 8,
  configuration_version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (arena_key),
  CONSTRAINT chk_arena_max_bot_count CHECK (max_bot_count BETWEEN 1 AND 32)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO arena_bot_settings (arena_key, max_bot_count, configuration_version)
VALUES ('solo_bots', 8, 1);