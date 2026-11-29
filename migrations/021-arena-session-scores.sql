CREATE TABLE IF NOT EXISTS arena_sessions (
  session_id CHAR(36) NOT NULL,
  room_id VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  started_at DATETIME(3) NOT NULL,
  last_activity_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  active_room_id VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin GENERATED ALWAYS AS (CASE WHEN ended_at IS NULL THEN room_id ELSE NULL END) STORED,
  PRIMARY KEY (session_id),
  UNIQUE KEY uq_arena_sessions_active_room (active_room_id),
  KEY idx_arena_sessions_room_started (room_id, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS arena_session_statistics (
  session_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  frags INT UNSIGNED NOT NULL DEFAULT 0,
  deaths INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (session_id, user_id),
  CONSTRAINT fk_arena_session_stats_session FOREIGN KEY (session_id) REFERENCES arena_sessions (session_id) ON DELETE CASCADE,
  CONSTRAINT fk_arena_session_stats_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS arena_combat_events (
  event_id CHAR(36) NOT NULL,
  session_id CHAR(36) NOT NULL,
  attacker_user_id BIGINT UNSIGNED NOT NULL,
  victim_user_id BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(24) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (event_id),
  KEY idx_arena_combat_events_session (session_id, created_at),
  CONSTRAINT fk_arena_combat_events_session FOREIGN KEY (session_id) REFERENCES arena_sessions (session_id) ON DELETE CASCADE,
  CONSTRAINT fk_arena_combat_events_attacker FOREIGN KEY (attacker_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_arena_combat_events_victim FOREIGN KEY (victim_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;