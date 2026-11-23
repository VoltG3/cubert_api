CREATE TABLE IF NOT EXISTS mission_definitions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  mission_key VARCHAR(32) NOT NULL,
  title VARCHAR(120) NOT NULL,
  description VARCHAR(255) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  target_value INT UNSIGNED NOT NULL,
  reward_coins INT UNSIGNED NOT NULL DEFAULT 0,
  repeatable TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  icon_key VARCHAR(48) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mission_definitions_key (mission_key),
  KEY ix_mission_definitions_active_event (is_active, event_type),
  CONSTRAINT chk_mission_definitions_target CHECK (target_value > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_mission_progress (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  mission_id BIGINT UNSIGNED NOT NULL,
  progress_value INT UNSIGNED NOT NULL DEFAULT 0,
  completion_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_player_mission_progress_user_mission (user_id, mission_id),
  KEY ix_player_mission_progress_mission (mission_id),
  CONSTRAINT chk_player_mission_progress_value CHECK (progress_value >= 0),
  CONSTRAINT fk_player_mission_progress_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_mission_progress_mission FOREIGN KEY (mission_id) REFERENCES mission_definitions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mission_run_sessions (
  session_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  last_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  distance_meters INT UNSIGNED NOT NULL DEFAULT 0,
  last_orb_distance_meters INT UNSIGNED NULL,
  last_orb_at TIMESTAMP NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_event_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at TIMESTAMP NULL,
  PRIMARY KEY (session_id),
  KEY ix_mission_run_sessions_user_active (user_id, ended_at),
  CONSTRAINT fk_mission_run_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mission_event_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  event_id VARCHAR(64) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  session_id CHAR(36) NULL,
  pickup_id VARCHAR(64) NULL,
  payload_summary JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mission_event_receipts_user_event (user_id, event_id),
  UNIQUE KEY uq_mission_event_receipts_session_pickup (session_id, pickup_id),
  KEY ix_mission_event_receipts_created (created_at),
  CONSTRAINT fk_mission_event_receipts_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_mission_event_receipts_session FOREIGN KEY (session_id) REFERENCES mission_run_sessions (session_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mission_reward_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  mission_id BIGINT UNSIGNED NOT NULL,
  completion_sequence INT UNSIGNED NOT NULL,
  reward_coins INT UNSIGNED NOT NULL,
  event_id VARCHAR(64) NOT NULL,
  awarded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mission_reward_completion (user_id, mission_id, completion_sequence),
  KEY ix_mission_reward_history_user_awarded (user_id, awarded_at),
  CONSTRAINT fk_mission_reward_history_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_mission_reward_history_mission FOREIGN KEY (mission_id) REFERENCES mission_definitions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO mission_definitions
  (mission_key, title, description, event_type, target_value, reward_coins, repeatable, is_active, sort_order, icon_key)
VALUES
  ('dist', 'Distance Runner', 'Run 300 m in Bubble Run', 'run_distance_m', 300, 100, 1, 1, 1, 'distance'),
  ('orbs', 'Orb Collector', 'Collect 15 orbs', 'orb_collected', 15, 80, 1, 1, 2, 'orb'),
  ('hits', 'Arena Fighter', 'Land 20 hits on other players in Arena', 'arena_hit_confirmed', 20, 150, 1, 1, 3, 'hit'),
  ('pk', 'Player Hunter', 'Defeat 1 other player', 'arena_player_defeated', 1, 250, 1, 1, 4, 'player');