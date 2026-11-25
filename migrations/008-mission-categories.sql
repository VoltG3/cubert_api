CREATE TABLE IF NOT EXISTS mission_categories (
  id SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  category_key VARCHAR(32) NOT NULL,
  title VARCHAR(120) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  icon_key VARCHAR(48) NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mission_categories_key (category_key),
  UNIQUE KEY uq_mission_categories_event (event_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_mission_category_progress (
  user_id BIGINT UNSIGNED NOT NULL,
  category_id SMALLINT UNSIGNED NOT NULL,
  progress_value BIGINT UNSIGNED NOT NULL DEFAULT 0,
  migration_provenance VARCHAR(40) NOT NULL DEFAULT 'verified_events',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, category_id),
  CONSTRAINT fk_player_mission_category_progress_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_mission_category_progress_category FOREIGN KEY (category_id) REFERENCES mission_categories (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS player_mission_completions (
  user_id BIGINT UNSIGNED NOT NULL,
  mission_id BIGINT UNSIGNED NOT NULL,
  completed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  awarded_coins INT UNSIGNED NOT NULL DEFAULT 0,
  provenance VARCHAR(32) NOT NULL,
  source_history_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (user_id, mission_id),
  UNIQUE KEY uq_player_mission_completion_history (source_history_id),
  KEY ix_player_mission_completions_mission (mission_id),
  CONSTRAINT chk_player_mission_completion_provenance CHECK (provenance IN ('verified_event', 'legacy_history')),
  CONSTRAINT fk_player_mission_completions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_mission_completions_mission FOREIGN KEY (mission_id) REFERENCES mission_definitions (id) ON DELETE CASCADE,
  CONSTRAINT fk_player_mission_completions_history FOREIGN KEY (source_history_id) REFERENCES mission_reward_history (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO mission_categories (category_key, title, event_type, icon_key, sort_order, is_active)
VALUES
  ('distance', 'Distance Runner', 'run_distance_m', 'distance', 1, 1),
  ('orbs', 'Orb Collector', 'orb_collected', 'orb', 2, 1),
  ('hits', 'Arena Fighter', 'arena_hit_confirmed', 'hit', 3, 1),
  ('player_hunter', 'Player Hunter', 'arena_player_defeated', 'player', 4, 1);

UPDATE mission_definitions d
JOIN mission_categories c ON c.category_key = 'distance'
SET d.category_id = c.id, d.tier = 1, d.title = c.title, d.description = 'Travel 300 m total in Bubble Run', d.target_value = 300, d.reward_coins = 10, d.repeatable = 0, d.is_active = 1, d.sort_order = 10, d.icon_key = c.icon_key
WHERE d.mission_key = 'dist' AND d.event_type = 'run_distance_m';

UPDATE mission_definitions d
JOIN mission_categories c ON c.category_key = 'orbs'
SET d.category_id = c.id, d.tier = 1, d.title = c.title, d.description = 'Collect 15 orbs in total', d.target_value = 15, d.reward_coins = 10, d.repeatable = 0, d.is_active = 1, d.sort_order = 20, d.icon_key = c.icon_key
WHERE d.mission_key = 'orbs' AND d.event_type = 'orb_collected';

UPDATE mission_definitions d
JOIN mission_categories c ON c.category_key = 'hits'
SET d.category_id = c.id, d.tier = 1, d.title = c.title, d.description = 'Land 20 verified hits in total', d.target_value = 20, d.reward_coins = 10, d.repeatable = 0, d.is_active = 1, d.sort_order = 30, d.icon_key = c.icon_key
WHERE d.mission_key = 'hits' AND d.event_type = 'arena_hit_confirmed';

UPDATE mission_definitions d
JOIN mission_categories c ON c.category_key = 'player_hunter'
SET d.category_id = c.id, d.tier = 1, d.title = c.title, d.description = 'Defeat 1 verified player in total', d.target_value = 1, d.reward_coins = 10, d.repeatable = 0, d.is_active = 1, d.sort_order = 40, d.icon_key = c.icon_key
WHERE d.mission_key = 'pk' AND d.event_type = 'arena_player_defeated';

INSERT IGNORE INTO mission_definitions
  (mission_key, title, description, event_type, target_value, reward_coins, repeatable, is_active, sort_order, icon_key, category_id, tier)
SELECT s.mission_key, c.title,
  CONCAT(CASE c.category_key WHEN 'distance' THEN 'Travel ' WHEN 'orbs' THEN 'Collect ' WHEN 'hits' THEN 'Land ' ELSE 'Defeat ' END,
    s.target_value,
    CASE c.category_key WHEN 'distance' THEN ' m total in Bubble Run' WHEN 'orbs' THEN ' orbs in total' WHEN 'hits' THEN ' verified hits in total' ELSE ' verified players in total' END),
  c.event_type, s.target_value, s.reward_coins, 0, 1, c.sort_order * 10 + s.tier, c.icon_key, c.id, s.tier
FROM (
  SELECT 'dist_02' AS mission_key, 'distance' AS category_key, 2 AS tier, 600 AS target_value, 11 AS reward_coins
  UNION ALL SELECT 'dist_03', 'distance', 3, 900, 12
  UNION ALL SELECT 'dist_04', 'distance', 4, 1200, 13
  UNION ALL SELECT 'dist_05', 'distance', 5, 1500, 14
  UNION ALL SELECT 'dist_06', 'distance', 6, 1800, 15
  UNION ALL SELECT 'dist_07', 'distance', 7, 2100, 16
  UNION ALL SELECT 'dist_08', 'distance', 8, 2400, 17
  UNION ALL SELECT 'dist_09', 'distance', 9, 2700, 18
  UNION ALL SELECT 'dist_10', 'distance', 10, 3000, 19
  UNION ALL SELECT 'orbs_02', 'orbs', 2, 30, 11
  UNION ALL SELECT 'orbs_03', 'orbs', 3, 45, 12
  UNION ALL SELECT 'orbs_04', 'orbs', 4, 60, 13
  UNION ALL SELECT 'orbs_05', 'orbs', 5, 75, 14
  UNION ALL SELECT 'orbs_06', 'orbs', 6, 90, 15
  UNION ALL SELECT 'orbs_07', 'orbs', 7, 105, 16
  UNION ALL SELECT 'orbs_08', 'orbs', 8, 120, 17
  UNION ALL SELECT 'orbs_09', 'orbs', 9, 135, 18
  UNION ALL SELECT 'orbs_10', 'orbs', 10, 150, 19
  UNION ALL SELECT 'hits_02', 'hits', 2, 40, 12
  UNION ALL SELECT 'hits_03', 'hits', 3, 60, 14
  UNION ALL SELECT 'hits_04', 'hits', 4, 80, 16
  UNION ALL SELECT 'hits_05', 'hits', 5, 100, 18
  UNION ALL SELECT 'hits_06', 'hits', 6, 120, 20
  UNION ALL SELECT 'hits_07', 'hits', 7, 140, 22
  UNION ALL SELECT 'hits_08', 'hits', 8, 160, 24
  UNION ALL SELECT 'hits_09', 'hits', 9, 180, 26
  UNION ALL SELECT 'hits_10', 'hits', 10, 200, 28
  UNION ALL SELECT 'pk_02', 'player_hunter', 2, 2, 15
  UNION ALL SELECT 'pk_03', 'player_hunter', 3, 3, 20
  UNION ALL SELECT 'pk_04', 'player_hunter', 4, 4, 25
  UNION ALL SELECT 'pk_05', 'player_hunter', 5, 5, 30
  UNION ALL SELECT 'pk_06', 'player_hunter', 6, 6, 35
  UNION ALL SELECT 'pk_07', 'player_hunter', 7, 7, 40
  UNION ALL SELECT 'pk_08', 'player_hunter', 8, 8, 45
  UNION ALL SELECT 'pk_09', 'player_hunter', 9, 9, 50
  UNION ALL SELECT 'pk_10', 'player_hunter', 10, 10, 55
) s
JOIN mission_categories c ON c.category_key = s.category_key;

INSERT IGNORE INTO player_mission_category_progress (user_id, category_id, progress_value, migration_provenance)
SELECT source.user_id, d.category_id,
  GREATEST(COALESCE(p.completion_count, 0), COALESCE(h.history_count, 0)) * d.target_value
    + LEAST(COALESCE(p.progress_value, 0), d.target_value - 1),
  CASE WHEN COALESCE(h.history_count, 0) > 0 THEN 'legacy_reward_history' ELSE 'legacy_progress' END
FROM (
  SELECT user_id, mission_id FROM player_mission_progress
  UNION
  SELECT user_id, mission_id FROM mission_reward_history
) source
JOIN mission_definitions d ON d.id = source.mission_id AND d.tier = 1
LEFT JOIN player_mission_progress p ON p.user_id = source.user_id AND p.mission_id = source.mission_id
LEFT JOIN (
  SELECT user_id, mission_id, COUNT(*) AS history_count
  FROM mission_reward_history
  GROUP BY user_id, mission_id
) h ON h.user_id = source.user_id AND h.mission_id = source.mission_id;

INSERT IGNORE INTO player_mission_completions (user_id, mission_id, completed_at, awarded_coins, provenance, source_history_id)
SELECT h.user_id, d.id,
  (SELECT MIN(h2.awarded_at) FROM mission_reward_history h2 WHERE h2.user_id = h.user_id AND h2.mission_id = h.mission_id),
  (SELECT h3.reward_coins FROM mission_reward_history h3 WHERE h3.user_id = h.user_id AND h3.mission_id = h.mission_id ORDER BY h3.id LIMIT 1),
  'legacy_history',
  (SELECT h4.id FROM mission_reward_history h4 WHERE h4.user_id = h.user_id AND h4.mission_id = h.mission_id ORDER BY h4.id LIMIT 1)
FROM mission_reward_history h
JOIN mission_definitions d ON d.id = h.mission_id AND d.tier = 1
GROUP BY h.user_id, h.mission_id, d.id;