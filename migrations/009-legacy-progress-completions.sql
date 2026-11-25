INSERT IGNORE INTO player_mission_completions
  (user_id, mission_id, completed_at, awarded_coins, provenance, source_history_id)
SELECT p.user_id, d.id, p.updated_at, 0, 'legacy_progress', NULL
FROM player_mission_progress p
JOIN mission_definitions d ON d.id = p.mission_id AND d.tier = 1
WHERE p.completion_count > 0
  AND NOT EXISTS (
    SELECT 1 FROM player_mission_completions c
    WHERE c.user_id = p.user_id AND c.mission_id = d.id
  );