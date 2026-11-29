CREATE TABLE IF NOT EXISTS healing_items (
  item_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  price BIGINT UNSIGNED NOT NULL,
  heal_amount SMALLINT UNSIGNED NOT NULL,
  sort_order INT UNSIGNED NOT NULL,
  icon_key VARCHAR(64) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  generation_enabled TINYINT(1) NOT NULL DEFAULT 1,
  generation_weight DECIMAL(8,3) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (item_key),
  UNIQUE KEY uq_healing_items_sort_order (sort_order),
  CONSTRAINT chk_healing_items_heal_amount CHECK (heal_amount BETWEEN 1 AND 1000),
  CONSTRAINT chk_healing_items_generation_weight CHECK (generation_weight BETWEEN 0 AND 10000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO healing_items (item_key, name, price, heal_amount, sort_order, icon_key, is_active, generation_enabled, generation_weight) VALUES
  ('apple', 'Apple', 5, 5, 1, 'apple', 1, 1, 70),
  ('chicken_leg', 'Chicken Leg', 10, 15, 2, 'chicken-leg', 1, 1, 25),
  ('medkit', 'Medkit', 50, 50, 3, 'medkit', 1, 1, 5);

CREATE TABLE IF NOT EXISTS player_healing_inventory (
  user_id BIGINT UNSIGNED NOT NULL,
  item_key VARCHAR(64) NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, item_key),
  KEY ix_player_healing_inventory_item (item_key),
  CONSTRAINT fk_player_healing_inventory_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_healing_inventory_item FOREIGN KEY (item_key) REFERENCES healing_items (item_key) ON DELETE RESTRICT,
  CONSTRAINT chk_player_healing_inventory_quantity CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS healing_item_transactions (
  user_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  action ENUM('purchase', 'consume') NOT NULL,
  item_key VARCHAR(64) NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  balance_after BIGINT UNSIGNED NOT NULL,
  response_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, request_id),
  KEY ix_healing_item_transactions_item (item_key, created_at),
  CONSTRAINT fk_healing_item_transactions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_healing_item_transactions_item FOREIGN KEY (item_key) REFERENCES healing_items (item_key) ON DELETE RESTRICT,
  CONSTRAINT chk_healing_item_transactions_quantity CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS world_healing_item_claims (
  world_id CHAR(36) NOT NULL,
  pickup_id VARCHAR(255) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  item_key VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (world_id, pickup_id),
  KEY ix_world_healing_item_claims_user (user_id, created_at),
  CONSTRAINT fk_world_healing_item_claims_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_world_healing_item_claims_item FOREIGN KEY (item_key) REFERENCES healing_items (item_key) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO game_object_definitions (
  object_key, category_id, name, description, render_type, icon_key, color,
  width, height, is_solid, is_collectible, is_hazard, is_active, properties_json
)
SELECT CONCAT('healing_pickup_', item.item_key), category.id, CONCAT(item.name, ' pickup'),
  CONCAT('A generated ', item.name, ' healing pickup.'), 'orb', item.icon_key, '#65e889',
  22, 22, 0, 1, 0, item.is_active, JSON_OBJECT('healingItemKey', item.item_key)
FROM healing_items item
JOIN object_categories category ON category.`key` = 'collectible'
ON DUPLICATE KEY UPDATE
  name = VALUES(name), description = VALUES(description), render_type = VALUES(render_type), icon_key = VALUES(icon_key),
  color = VALUES(color), width = VALUES(width), height = VALUES(height), is_solid = VALUES(is_solid),
  is_collectible = VALUES(is_collectible), is_hazard = VALUES(is_hazard), is_active = VALUES(is_active), properties_json = VALUES(properties_json);

INSERT INTO game_object_definitions (
  object_key, category_id, name, description, render_type, icon_key, color,
  width, height, is_solid, is_collectible, is_hazard, is_active, properties_json
)
SELECT 'station_items_shop', id, 'Items Shop', 'Lobby healing item shop station.',
  'station', 'items-shop', '#0ff', 90, 90, 0, 0, 0, 1, JSON_OBJECT('interaction', 'items')
FROM object_categories WHERE `key` = 'station'
ON DUPLICATE KEY UPDATE
  name = VALUES(name), description = VALUES(description), render_type = VALUES(render_type), icon_key = VALUES(icon_key),
  color = VALUES(color), width = VALUES(width), height = VALUES(height), is_solid = VALUES(is_solid),
  is_collectible = VALUES(is_collectible), is_hazard = VALUES(is_hazard), is_active = VALUES(is_active), properties_json = VALUES(properties_json);

INSERT INTO level_object_placements (
  level_id, object_definition_id, x, y, width_override, height_override,
  properties_json, sort_order, spawn_key, relative_to_placement_id, relative_offset_x, relative_offset_y
)
SELECT lobby.id, definition.id, 605, 0, NULL, NULL, NULL, 100, NULL, NULL, 0, 0
FROM game_levels lobby
JOIN game_object_definitions definition ON definition.object_key = 'station_items_shop'
WHERE lobby.level_key = 'lobby'
  AND NOT EXISTS (
    SELECT 1 FROM level_object_placements existing
    WHERE existing.level_id = lobby.id AND existing.object_definition_id = definition.id
  );

UPDATE generation_patterns
SET pattern_json = JSON_SET(COALESCE(pattern_json, JSON_OBJECT()), '$.healingItemChance', 0.3)
WHERE pattern_key = 'default-generation'
  AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run');