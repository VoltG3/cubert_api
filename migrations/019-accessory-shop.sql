UPDATE accessories
SET name = 'Duck Beak'
WHERE accessory_key = 'duck_beak';

INSERT INTO game_object_definitions (
  object_key, category_id, name, description, render_type, icon_key, color,
  width, height, is_solid, is_collectible, is_hazard, is_active, properties_json
)
SELECT
  'station_accessory_shop', id, 'Accessories', 'Lobby accessories shop station.',
  'station', 'accessory-shop', '#0ff', 90, 90, 0, 0, 0, 1,
  JSON_OBJECT('interaction', 'accessories')
FROM object_categories
WHERE `key` = 'station'
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  description = VALUES(description),
  render_type = VALUES(render_type),
  icon_key = VALUES(icon_key),
  color = VALUES(color),
  width = VALUES(width),
  height = VALUES(height),
  is_solid = VALUES(is_solid),
  is_collectible = VALUES(is_collectible),
  is_hazard = VALUES(is_hazard),
  is_active = VALUES(is_active),
  properties_json = VALUES(properties_json);

INSERT INTO level_object_placements (
  level_id, object_definition_id, x, y, width_override, height_override,
  properties_json, sort_order, spawn_key, relative_to_placement_id,
  relative_offset_x, relative_offset_y
)
SELECT
  lobby.id, definition.id, 455, 0, NULL, NULL, NULL, 15, NULL, NULL, 0, 0
FROM game_levels lobby
JOIN game_object_definitions definition ON definition.object_key = 'station_accessory_shop'
WHERE lobby.level_key = 'lobby'
  AND NOT EXISTS (
    SELECT 1
    FROM level_object_placements existing
    WHERE existing.level_id = lobby.id
      AND existing.object_definition_id = definition.id
  );