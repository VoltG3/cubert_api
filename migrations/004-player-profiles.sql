CREATE TABLE IF NOT EXISTS player_profiles (
  user_id BIGINT UNSIGNED NOT NULL,
  player_color CHAR(7) NOT NULL DEFAULT '#00FFFF',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT chk_player_profiles_color CHECK (player_color REGEXP '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT fk_player_profiles_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO player_profiles (user_id, player_color)
SELECT id, '#00FFFF' FROM users;