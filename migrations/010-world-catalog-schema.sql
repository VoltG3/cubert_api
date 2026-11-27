ALTER TABLE game_levels
  ADD COLUMN music_sequence_id BIGINT UNSIGNED NULL,
  ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1,
  ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1,
  ADD KEY ix_game_levels_music_sequence (music_sequence_id),
  ADD CONSTRAINT fk_game_levels_music_sequence FOREIGN KEY (music_sequence_id) REFERENCES music_sequences (id) ON DELETE SET NULL;

ALTER TABLE generation_patterns
  ADD COLUMN width DECIMAL(10,2) NOT NULL DEFAULT 300,
  ADD COLUMN pattern_type ENUM('fixed', 'procedural') NOT NULL DEFAULT 'fixed',
  ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1,
  DROP CHECK chk_generation_patterns_weight;

ALTER TABLE level_object_placements
  ADD COLUMN spawn_key VARCHAR(64) NULL,
  ADD COLUMN relative_to_placement_id BIGINT UNSIGNED NULL,
  ADD COLUMN relative_offset_x DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN relative_offset_y DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD UNIQUE KEY uq_level_placement_spawn (level_id, spawn_key),
  ADD KEY ix_level_placement_relative (relative_to_placement_id),
  ADD CONSTRAINT fk_level_placement_relative FOREIGN KEY (relative_to_placement_id) REFERENCES level_object_placements (id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS generation_pattern_placements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pattern_id BIGINT UNSIGNED NOT NULL,
  object_definition_id BIGINT UNSIGNED NOT NULL,
  x DECIMAL(12,2) NOT NULL,
  y DECIMAL(12,2) NOT NULL,
  width_override DECIMAL(10,2) NULL,
  height_override DECIMAL(10,2) NULL,
  properties_json JSON NULL,
  sort_order INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_generation_pattern_placement_order (pattern_id, sort_order),
  KEY ix_generation_pattern_placements_object (object_definition_id),
  CONSTRAINT fk_generation_pattern_placements_pattern FOREIGN KEY (pattern_id) REFERENCES generation_patterns (id) ON DELETE CASCADE,
  CONSTRAINT fk_generation_pattern_placements_object FOREIGN KEY (object_definition_id) REFERENCES game_object_definitions (id) ON DELETE RESTRICT,
  CONSTRAINT chk_generation_pattern_placement_size CHECK ((width_override IS NULL OR width_override > 0) AND (height_override IS NULL OR height_override > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;