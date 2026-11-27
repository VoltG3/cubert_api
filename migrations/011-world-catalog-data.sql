UPDATE level_object_placements p
JOIN game_object_definitions d ON d.id = p.object_definition_id
JOIN object_categories c ON c.id = d.category_id
SET p.y = GREATEST(0, CAST(JSON_UNQUOTE(JSON_EXTRACT(p.properties_json, '$.sourceT')) AS DECIMAL(12,2)) - COALESCE(p.height_override, d.height, 0))
WHERE p.y IS NULL
  AND c.`key` IN ('platform')
  AND JSON_EXTRACT(p.properties_json, '$.sourceT') IS NOT NULL;

UPDATE level_object_placements p
JOIN game_object_definitions d ON d.id = p.object_definition_id
JOIN object_categories c ON c.id = d.category_id
SET p.x = p.x - COALESCE(p.width_override, d.width, 0) / 2,
    p.y = 0,
    p.properties_json = JSON_SET(COALESCE(p.properties_json, JSON_OBJECT()), '$.coordinateMigrationV2', TRUE)
WHERE p.y IS NULL
  AND c.`key` = 'station';

UPDATE game_levels SET version = 2 WHERE level_key IN ('lobby', 'arena', 'run') AND version < 2;
UPDATE game_levels SET settings_json = JSON_SET(COALESCE(settings_json, JSON_OBJECT()), '$.groundOffset', 60) WHERE JSON_CONTAINS_PATH(COALESCE(settings_json, JSON_OBJECT()), 'one', '$.groundOffset') = 0;
UPDATE game_levels SET settings_json = JSON_SET(COALESCE(settings_json, JSON_OBJECT()), '$.safeWidth', 300) WHERE level_key = 'run' AND JSON_CONTAINS_PATH(COALESCE(settings_json, JSON_OBJECT()), 'one', '$.safeWidth') = 0;
UPDATE generation_patterns SET is_active = 0 WHERE level_id = (SELECT id FROM game_levels WHERE level_key = 'run');