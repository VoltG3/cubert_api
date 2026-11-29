ALTER TABLE mission_run_sessions
  ADD COLUMN end_reason ENUM('defeat', 'exit', 'disconnect', 'timeout', 'server_restart') NULL AFTER ended_at;

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  client_message_id VARCHAR(64) NOT NULL,
  sender_user_id BIGINT UNSIGNED NOT NULL,
  recipient_user_id BIGINT UNSIGNED NULL,
  channel ENUM('global', 'private') NOT NULL,
  body VARCHAR(500) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_chat_messages_sender_client_id (sender_user_id, client_message_id),
  KEY ix_chat_messages_global_page (channel, id),
  KEY ix_chat_messages_private_recipient_page (channel, recipient_user_id, id),
  KEY ix_chat_messages_private_sender_page (channel, sender_user_id, recipient_user_id, id),
  CONSTRAINT chk_chat_messages_participant CHECK (
    (channel = 'global' AND recipient_user_id IS NULL) OR
    (channel = 'private' AND recipient_user_id IS NOT NULL AND recipient_user_id <> sender_user_id)
  ),
  CONSTRAINT fk_chat_messages_sender FOREIGN KEY (sender_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_messages_recipient FOREIGN KEY (recipient_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_read_state (
  user_id BIGINT UNSIGNED NOT NULL,
  conversation_key VARCHAR(64) NOT NULL,
  last_read_message_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, conversation_key),
  CONSTRAINT fk_chat_read_state_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_blocks (
  blocked_by_user_id BIGINT UNSIGNED NOT NULL,
  blocked_user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (blocked_by_user_id, blocked_user_id),
  KEY ix_player_blocks_target (blocked_user_id, blocked_by_user_id),
  CONSTRAINT chk_player_blocks_distinct CHECK (blocked_by_user_id <> blocked_user_id),
  CONSTRAINT fk_player_blocks_owner FOREIGN KEY (blocked_by_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_blocks_target FOREIGN KEY (blocked_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_mutes (
  muted_by_user_id BIGINT UNSIGNED NOT NULL,
  muted_user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (muted_by_user_id, muted_user_id),
  KEY ix_player_mutes_target (muted_user_id, muted_by_user_id),
  CONSTRAINT chk_player_mutes_distinct CHECK (muted_by_user_id <> muted_user_id),
  CONSTRAINT fk_player_mutes_owner FOREIGN KEY (muted_by_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_mutes_target FOREIGN KEY (muted_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  message_id BIGINT UNSIGNED NOT NULL,
  reporter_user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(200) NOT NULL,
  status ENUM('pending', 'reviewed', 'dismissed') NOT NULL DEFAULT 'pending',
  reviewed_by_user_id BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_chat_reports_message_reporter (message_id, reporter_user_id),
  KEY ix_chat_reports_review_queue (status, created_at),
  CONSTRAINT fk_chat_reports_message FOREIGN KEY (message_id) REFERENCES chat_messages (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_reports_reporter FOREIGN KEY (reporter_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_reports_reviewer FOREIGN KEY (reviewed_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_statistics (
  user_id BIGINT UNSIGNED NOT NULL,
  total_run_distance_m BIGINT UNSIGNED NOT NULL DEFAULT 0,
  earned_coins BIGINT UNSIGNED NOT NULL DEFAULT 0,
  collected_orbs BIGINT UNSIGNED NOT NULL DEFAULT 0,
  arena_hits BIGINT UNSIGNED NOT NULL DEFAULT 0,
  frags BIGINT UNSIGNED NOT NULL DEFAULT 0,
  deaths BIGINT UNSIGNED NOT NULL DEFAULT 0,
  run_attempts BIGINT UNSIGNED NOT NULL DEFAULT 0,
  best_run_distance_m BIGINT UNSIGNED NOT NULL DEFAULT 0,
  longest_survival_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
  total_active_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  longest_active_session_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  coins_spent BIGINT UNSIGNED NOT NULL DEFAULT 0,
  coins_sent BIGINT UNSIGNED NOT NULL DEFAULT 0,
  coins_received BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id),
  CONSTRAINT fk_player_statistics_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO player_statistics (
  user_id, total_run_distance_m, earned_coins, collected_orbs, arena_hits, frags, run_attempts,
  best_run_distance_m, longest_survival_ms
)
SELECT users.id,
  COALESCE(runs.total_distance_m, 0),
  COALESCE(rewards.mission_coins, 0) + COALESCE(runs.distance_coins, 0) + COALESCE(orbs.orb_count, 0),
  COALESCE(orbs.orb_count, 0),
  COALESCE(arena.hits, 0),
  COALESCE(arena.frags, 0),
  COALESCE(runs.run_attempts, 0),
  COALESCE(runs.best_distance_m, 0),
  COALESCE(runs.longest_survival_ms, 0)
FROM users
LEFT JOIN (
  SELECT user_id,
    SUM(distance_meters) AS total_distance_m,
    COUNT(*) AS run_attempts,
    MAX(distance_meters) AS best_distance_m,
    MAX(CASE WHEN ended_at IS NULL THEN 0 ELSE GREATEST(0, TIMESTAMPDIFF(MICROSECOND, started_at, ended_at) DIV 1000) END) AS longest_survival_ms,
    SUM(FLOOR(distance_meters / 300) * 10) AS distance_coins
  FROM mission_run_sessions
  GROUP BY user_id
) runs ON runs.user_id = users.id
LEFT JOIN (
  SELECT user_id, SUM(reward_coins) AS mission_coins
  FROM mission_reward_history
  GROUP BY user_id
) rewards ON rewards.user_id = users.id
LEFT JOIN (
  SELECT user_id, COUNT(*) AS orb_count
  FROM mission_event_receipts
  WHERE event_type = 'orb_collected'
  GROUP BY user_id
) orbs ON orbs.user_id = users.id
LEFT JOIN (
  SELECT user_id,
    SUM(event_type = 'arena_hit_confirmed') AS hits,
    SUM(event_type = 'arena_player_defeated') AS frags
  FROM mission_event_receipts
  WHERE event_type IN ('arena_hit_confirmed', 'arena_player_defeated')
  GROUP BY user_id
) arena ON arena.user_id = users.id;

CREATE TABLE IF NOT EXISTS player_game_sessions (
  session_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_activity_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_checkpoint_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  active_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  reconnect_until DATETIME(3) NULL,
  ended_at DATETIME(3) NULL,
  end_reason ENUM('exit', 'disconnect', 'inactive_timeout', 'server_restart', 'reconnect_timeout', 'logout') NULL,
  PRIMARY KEY (session_id),
  KEY ix_player_game_sessions_user_state (user_id, ended_at, started_at),
  KEY ix_player_game_sessions_reconnect (ended_at, reconnect_until),
  CONSTRAINT fk_player_game_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS duckcoin_transfers (
  id CHAR(36) NOT NULL,
  sender_user_id BIGINT UNSIGNED NOT NULL,
  recipient_user_id BIGINT UNSIGNED NOT NULL,
  amount BIGINT UNSIGNED NOT NULL,
  message VARCHAR(160) NULL,
  status ENUM('pending', 'accepted', 'declined', 'expired') NOT NULL DEFAULT 'pending',
  idempotency_key VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  completed_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_duckcoin_transfers_sender_idempotency (sender_user_id, idempotency_key),
  KEY ix_duckcoin_transfers_recipient_status (recipient_user_id, status, created_at),
  KEY ix_duckcoin_transfers_sender_status (sender_user_id, status, created_at),
  KEY ix_duckcoin_transfers_expiry (status, expires_at),
  CONSTRAINT chk_duckcoin_transfers_valid CHECK (amount > 0 AND sender_user_id <> recipient_user_id),
  CONSTRAINT fk_duckcoin_transfers_sender FOREIGN KEY (sender_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_duckcoin_transfers_recipient FOREIGN KEY (recipient_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS duckcoin_transfer_notifications (
  transfer_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  seen_at DATETIME(3) NULL,
  PRIMARY KEY (transfer_id, user_id),
  KEY ix_duckcoin_transfer_notifications_unread (user_id, seen_at, created_at),
  CONSTRAINT fk_duckcoin_transfer_notifications_transfer FOREIGN KEY (transfer_id) REFERENCES duckcoin_transfers (id) ON DELETE CASCADE,
  CONSTRAINT fk_duckcoin_transfer_notifications_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS duckcoin_wallet_ledger (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  transfer_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  entry_type ENUM('reserve', 'refund', 'transfer_in') NOT NULL,
  amount BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_duckcoin_wallet_ledger_transfer_user_type (transfer_id, user_id, entry_type),
  KEY ix_duckcoin_wallet_ledger_user_created (user_id, created_at),
  CONSTRAINT chk_duckcoin_wallet_ledger_amount CHECK (amount > 0),
  CONSTRAINT fk_duckcoin_wallet_ledger_transfer FOREIGN KEY (transfer_id) REFERENCES duckcoin_transfers (id) ON DELETE CASCADE,
  CONSTRAINT fk_duckcoin_wallet_ledger_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;