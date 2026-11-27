UPDATE level_object_placements
SET x = 100, y = 0, properties_json = JSON_OBJECT('spawnKey', 'start'), sort_order = 101
WHERE level_id = (SELECT id FROM game_levels WHERE level_key = 'arena') AND spawn_key = 'start';

UPDATE level_object_placements
SET sort_order = 999 + CAST(RIGHT(spawn_key, 2) AS UNSIGNED)
WHERE level_id = (SELECT id FROM game_levels WHERE level_key = 'arena') AND spawn_key REGEXP '^arena_[0-9]{2}$';

INSERT INTO level_object_placements (level_id, object_definition_id, x, y, width_override, height_override, properties_json, sort_order, spawn_key) VALUES
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 500, 0, 0, 0, JSON_OBJECT('placementKind', 'arena-player-spawn'), 1001, 'arena_02')
ON DUPLICATE KEY UPDATE object_definition_id = VALUES(object_definition_id), x = VALUES(x), y = VALUES(y), width_override = VALUES(width_override), height_override = VALUES(height_override), properties_json = VALUES(properties_json), sort_order = VALUES(sort_order);

UPDATE game_levels SET version = GREATEST(version, 4) WHERE level_key = 'arena';