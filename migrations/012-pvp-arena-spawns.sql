INSERT INTO object_categories (`key`, name, description) VALUES
  ('marker', 'Marker', 'Non-rendered world markers used for server-authoritative spawn points.')
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO game_object_definitions (object_key, category_id, name, description, render_type, icon_key, color, width, height, is_solid, is_collectible, is_hazard, is_active, properties_json) VALUES
  ('spawn_point', (SELECT id FROM object_categories WHERE `key` = 'marker'), 'Spawn point', 'Server-validated player spawn marker.', 'marker', NULL, NULL, NULL, NULL, 0, 0, 0, 1, JSON_OBJECT())
ON DUPLICATE KEY UPDATE category_id = VALUES(category_id), render_type = VALUES(render_type), is_active = 1, properties_json = VALUES(properties_json);

INSERT INTO level_object_placements (level_id, object_definition_id, x, y, properties_json, sort_order, spawn_key) VALUES
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 100, 0, JSON_OBJECT('placementKind', 'arena-player-spawn'), 1000, 'arena_01'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 500, 0, JSON_OBJECT('placementKind', 'arena-player-spawn'), 1001, 'arena_02'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1120, 0, JSON_OBJECT('placementKind', 'arena-player-spawn'), 1002, 'arena_03'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1600, 0, JSON_OBJECT('placementKind', 'arena-player-spawn'), 1003, 'arena_04'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 300, 120, JSON_OBJECT('placementKind', 'arena-player-spawn', 'supportedBy', 'platform_thin'), 1004, 'arena_05'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1400, 120, JSON_OBJECT('placementKind', 'arena-player-spawn', 'supportedBy', 'platform_thin'), 1005, 'arena_06'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 630, 24, JSON_OBJECT('placementKind', 'arena-player-spawn', 'supportedBy', 'stairs_up'), 1006, 'arena_07'),
  ((SELECT id FROM game_levels WHERE level_key = 'arena'), (SELECT id FROM game_object_definitions WHERE object_key = 'spawn_point'), 1050, 24, JSON_OBJECT('placementKind', 'arena-player-spawn', 'supportedBy', 'stairs_down'), 1007, 'arena_08')
ON DUPLICATE KEY UPDATE x = VALUES(x), y = VALUES(y), properties_json = VALUES(properties_json), sort_order = VALUES(sort_order);

UPDATE game_levels
SET version = GREATEST(version, 3),
    settings_json = JSON_SET(COALESCE(settings_json, JSON_OBJECT()), '$.arena.maxHp', 100, '$.arena.respawnDelayMs', 3000, '$.arena.spawnProtectionMs', 2000)
WHERE level_key = 'arena';