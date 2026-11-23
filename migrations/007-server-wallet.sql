CREATE TABLE IF NOT EXISTS player_wallets (
  user_id BIGINT UNSIGNED NOT NULL,
  balance BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_player_wallets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_owned_items (
  user_id BIGINT UNSIGNED NOT NULL,
  item_type ENUM('weapon', 'hat') NOT NULL,
  item_key VARCHAR(64) NOT NULL,
  purchased_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, item_type, item_key),
  KEY ix_player_owned_items_catalog (item_type, item_key),
  CONSTRAINT fk_player_owned_items_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO player_wallets (user_id, balance)
SELECT id, 0 FROM users;