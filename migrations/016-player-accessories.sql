ALTER TABLE player_owned_items
  MODIFY COLUMN item_type ENUM('weapon', 'hat', 'accessory') NOT NULL;

CREATE TABLE IF NOT EXISTS accessories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  accessory_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  price BIGINT UNSIGNED NOT NULL,
  render_key VARCHAR(64) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_accessories_accessory_key (accessory_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO accessories (accessory_key, name, price, render_key, is_active, sort_order) VALUES
  ('none', 'No Beak', 0, 'none', 1, 1),
  ('duck_beak', 'Classic Duck Beak', 0, 'duck_beak', 1, 2)
ON DUPLICATE KEY UPDATE name = VALUES(name), price = VALUES(price), render_key = VALUES(render_key), is_active = VALUES(is_active), sort_order = VALUES(sort_order);

INSERT IGNORE INTO player_owned_items (user_id, item_type, item_key)
SELECT user_id, 'accessory', 'duck_beak' FROM player_progress;

UPDATE player_progress
SET player_equpement = JSON_SET(
  IF(JSON_TYPE(player_equpement) = 'OBJECT', player_equpement, JSON_OBJECT()),
  '$.accessory', 'duck_beak'
)
WHERE JSON_EXTRACT(player_equpement, '$.accessory') IS NULL;