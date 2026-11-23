CREATE TABLE IF NOT EXISTS object_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_object_categories_key (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS game_object_definitions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  object_key VARCHAR(96) NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  render_type VARCHAR(48) NOT NULL,
  icon_key VARCHAR(64) NULL,
  color VARCHAR(16) NULL,
  width DECIMAL(10,2) NULL,
  height DECIMAL(10,2) NULL,
  is_solid TINYINT(1) NOT NULL DEFAULT 0,
  is_collectible TINYINT(1) NOT NULL DEFAULT 0,
  is_hazard TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  properties_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_game_object_definitions_key (object_key),
  KEY ix_game_object_definitions_category_active (category_id, is_active),
  CONSTRAINT fk_game_object_definitions_category FOREIGN KEY (category_id) REFERENCES object_categories (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS game_levels (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  generation_type ENUM('static', 'procedural') NOT NULL,
  world_width DECIMAL(12,2) NULL,
  settings_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_game_levels_key (level_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS level_object_placements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level_id BIGINT UNSIGNED NOT NULL,
  object_definition_id BIGINT UNSIGNED NOT NULL,
  x DECIMAL(12,2) NOT NULL,
  y DECIMAL(12,2) NULL,
  width_override DECIMAL(10,2) NULL,
  height_override DECIMAL(10,2) NULL,
  properties_json JSON NULL,
  sort_order INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_level_placement_order (level_id, sort_order),
  KEY ix_level_placements_object (object_definition_id),
  CONSTRAINT fk_level_placements_level FOREIGN KEY (level_id) REFERENCES game_levels (id) ON DELETE CASCADE,
  CONSTRAINT fk_level_placements_object FOREIGN KEY (object_definition_id) REFERENCES game_object_definitions (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS generation_patterns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level_id BIGINT UNSIGNED NOT NULL,
  pattern_key VARCHAR(96) NOT NULL,
  name VARCHAR(120) NOT NULL,
  weight DECIMAL(5,2) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  pattern_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_generation_patterns_level_key (level_id, pattern_key),
  KEY ix_generation_patterns_level_active (level_id, is_active),
  CONSTRAINT chk_generation_patterns_weight CHECK (weight >= 0 AND weight <= 100),
  CONSTRAINT fk_generation_patterns_level FOREIGN KEY (level_id) REFERENCES game_levels (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;