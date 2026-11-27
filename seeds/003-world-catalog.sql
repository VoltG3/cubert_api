INSERT INTO object_categories (`key`, name, description) VALUES
  ('marker', 'Marker', 'Non-rendered world markers such as player spawn points.')
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO game_object_definitions (object_key, category_id, name, description, render_type, icon_key, color, width, height, is_solid, is_collectible, is_hazard, is_active, properties_json) VALUES
  ('spawn_point', (SELECT id FROM object_categories WHERE `key` = 'marker'), 'Spawn point', 'Non-rendered player spawn marker.', 'marker', NULL, NULL, 0, 0, 0, 0, 0, 1, JSON_OBJECT('behavior', 'spawn', 'collision', false, 'render', false))
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO music_sequences (sequence_key, name, interval_ms, sequence_json) VALUES
  ('background_lobby', 'Lobby background', 300, JSON_OBJECT('notes', JSON_ARRAY(110, 165, 220, 165, 131, 196, 262, 196), 'noteDurationMs', 350, 'type', 'triangle', 'volume', 0.035, 'frequencyMultiplier', 1)),
  ('background_arena', 'Arena background', 300, JSON_OBJECT('notes', JSON_ARRAY(110, 165, 220, 165, 131, 196, 262, 196), 'noteDurationMs', 350, 'type', 'triangle', 'volume', 0.035, 'frequencyMultiplier', 1.2, 'bass', JSON_OBJECT('every', 4, 'frequency', 55, 'durationMs', 200, 'type', 'square', 'volume', 0.04))),
  ('background_run', 'Bubble Run background', 300, JSON_OBJECT('notes', JSON_ARRAY(110, 165, 220, 165, 131, 196, 262, 196), 'noteDurationMs', 350, 'type', 'triangle', 'volume', 0.035, 'frequencyMultiplier', 1))
ON DUPLICATE KEY UPDATE id = id;

UPDATE game_levels SET music_sequence_id = (SELECT id FROM music_sequences WHERE sequence_key = 'background_lobby') WHERE level_key = 'lobby' AND music_sequence_id IS NULL;
UPDATE game_levels SET music_sequence_id = (SELECT id FROM music_sequences WHERE sequence_key = 'background_arena') WHERE level_key = 'arena' AND music_sequence_id IS NULL;
UPDATE game_levels SET music_sequence_id = (SELECT id FROM music_sequences WHERE sequence_key = 'background_run') WHERE level_key = 'run' AND music_sequence_id IS NULL;

INSERT INTO generation_patterns (level_id, pattern_key, name, weight, is_active, pattern_json, width, pattern_type, version) VALUES
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'default-generation', 'Default generation', 50, 1, JSON_OBJECT('hazardKeys', JSON_ARRAY('hazard_spike_small_red', 'hazard_spike_tall_orange'), 'hazardWeights', JSON_ARRAY(50, 50), 'xMin', 80, 'xMax', 120, 'y', 0, 'orbChance', 0.55, 'orbX', 230, 'orbCenterYMin', 60, 'orbCenterYMax', 169), 300, 'procedural', 1),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'stair-challenge', 'Stair challenge', 15, 1, JSON_OBJECT(), 400, 'fixed', 1),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'floating-platforms', 'Floating platforms', 12, 1, JSON_OBJECT(), 600, 'fixed', 1),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'orb-bonus', 'Orb bonus', 5, 1, JSON_OBJECT(), 300, 'fixed', 1),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'empty-road', 'Empty road', 10, 1, JSON_OBJECT(), 200, 'fixed', 1),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), 'custom-challenge', 'Custom challenge', 8, 1, JSON_OBJECT(), 500, 'fixed', 1)
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO generation_pattern_placements (pattern_id, object_definition_id, x, y, width_override, height_override, properties_json, sort_order) VALUES
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_up'), 56, 0, 48, 24, NULL, 1),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_up'), 104, 0, 48, 48, NULL, 2),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_up'), 152, 0, 48, 72, NULL, 3),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_down'), 200, 0, 48, 72, NULL, 4),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_down'), 248, 0, 48, 48, NULL, 5),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'stairs_down'), 296, 0, 48, 24, NULL, 6),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'stair-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 222, 52, 16, 16, NULL, 7),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'platform_thin'), 64, 88, 112, 12, JSON_OBJECT('oneWay', TRUE), 1),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'platform_thin'), 244, 133, 112, 12, JSON_OBJECT('oneWay', TRUE), 2),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'platform_thin'), 424, 88, 112, 12, JSON_OBJECT('oneWay', TRUE), 3),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 112, 122, 16, 16, NULL, 4),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 292, 167, 16, 16, NULL, 5),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 472, 122, 16, 16, NULL, 6),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'floating-platforms' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'hazard_spike_small_red'), 210, 0, 24, 18, NULL, 7),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'orb-bonus' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 52, 44, 16, 16, NULL, 1),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'orb-bonus' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 112, 74, 16, 16, NULL, 2),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'orb-bonus' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 172, 74, 16, 16, NULL, 3),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'orb-bonus' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 232, 44, 16, 16, NULL, 4),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'custom-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'hazard_spike_small_red'), 64, 0, 24, 18, NULL, 1),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'custom-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'platform_solid_block'), 160, 0, 48, 48, NULL, 2),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'custom-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'platform_thin'), 240, 88, 112, 12, JSON_OBJECT('oneWay', TRUE), 3),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'custom-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'orb_cyan'), 288, 122, 16, 16, NULL, 4),
  ((SELECT id FROM generation_patterns WHERE pattern_key = 'custom-challenge' AND level_id = (SELECT id FROM game_levels WHERE level_key = 'run')), (SELECT id FROM game_object_definitions WHERE object_key = 'hazard_spike_tall_orange'), 400, 0, 24, 44, NULL, 5)
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO level_object_placements (level_id, object_definition_id, x, y, width_override, height_override, properties_json, sort_order, spawn_key, relative_to_placement_id, relative_offset_x, relative_offset_y) VALUES
  ((SELECT id FROM game_levels WHERE level_key = 'lobby'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1044, 72, 0, 0, JSON_OBJECT('spawnKey', 'start'), 101, 'start', NULL, 0, 0),
  ((SELECT id FROM game_levels WHERE level_key = 'lobby'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1680, 0, 0, 0, JSON_OBJECT('spawnKey', 'return_from_arena'), 102, 'return_from_arena', NULL, -70, 0),
  ((SELECT id FROM game_levels WHERE level_key = 'lobby'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 2030, 0, 0, 0, JSON_OBJECT('spawnKey', 'return_from_run'), 103, 'return_from_run', NULL, -70, 0),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 100, 0, 0, 0, JSON_OBJECT('spawnKey', 'start'), 101, 'start', NULL, 0, 0),
  ((SELECT id FROM game_levels WHERE level_key = 'run'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 100, 0, 0, 0, JSON_OBJECT('spawnKey', 'start'), 101, 'start', NULL, 0, 0)
ON DUPLICATE KEY UPDATE id = id;

UPDATE level_object_placements marker
JOIN level_object_placements station ON station.level_id = marker.level_id AND station.sort_order = 13
SET marker.relative_to_placement_id = station.id
WHERE marker.level_id = (SELECT id FROM game_levels WHERE level_key = 'lobby') AND marker.spawn_key = 'return_from_arena' AND marker.relative_to_placement_id IS NULL;

UPDATE level_object_placements marker
JOIN level_object_placements station ON station.level_id = marker.level_id AND station.sort_order = 14
SET marker.relative_to_placement_id = station.id
WHERE marker.level_id = (SELECT id FROM game_levels WHERE level_key = 'lobby') AND marker.spawn_key = 'return_from_run' AND marker.relative_to_placement_id IS NULL;