CREATE TABLE IF NOT EXISTS arena_settings (
  arena_key VARCHAR(32) NOT NULL,
  max_hp SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  respawn_delay_ms INT UNSIGNED NOT NULL DEFAULT 3000,
  spawn_protection_ms INT UNSIGNED NOT NULL DEFAULT 2000,
  configuration_version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (arena_key),
  CONSTRAINT chk_arena_max_hp CHECK (max_hp BETWEEN 1 AND 1000),
  CONSTRAINT chk_arena_respawn_delay CHECK (respawn_delay_ms BETWEEN 100 AND 60000),
  CONSTRAINT chk_arena_spawn_protection CHECK (spawn_protection_ms <= 30000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weapon_behavior_settings (
  weapon_id BIGINT UNSIGNED NOT NULL,
  max_charges SMALLINT UNSIGNED NOT NULL,
  recharge_ms INT UNSIGNED NOT NULL,
  attack_cooldown_ms INT UNSIGNED NOT NULL,
  effect_duration_ms INT UNSIGNED NOT NULL,
  activation_delay_ms INT UNSIGNED NOT NULL DEFAULT 0,
  configuration_version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (weapon_id),
  CONSTRAINT fk_weapon_behavior_settings_weapon FOREIGN KEY (weapon_id) REFERENCES weapons (id) ON DELETE CASCADE,
  CONSTRAINT chk_weapon_max_charges CHECK (max_charges BETWEEN 1 AND 100),
  CONSTRAINT chk_weapon_recharge_ms CHECK (recharge_ms BETWEEN 100 AND 600000),
  CONSTRAINT chk_weapon_cooldown_ms CHECK (attack_cooldown_ms <= 120000),
  CONSTRAINT chk_weapon_effect_duration_ms CHECK (effect_duration_ms BETWEEN 1 AND 60000),
  CONSTRAINT chk_weapon_activation_delay_ms CHECK (activation_delay_ms <= 10000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weapon_visual_settings (
  weapon_id BIGINT UNSIGNED NOT NULL,
  effect_key VARCHAR(64) NOT NULL,
  cosmetic_effect_key VARCHAR(32) NOT NULL,
  configuration_version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (weapon_id),
  UNIQUE KEY uq_weapon_visual_effect_key (effect_key),
  CONSTRAINT fk_weapon_visual_settings_weapon FOREIGN KEY (weapon_id) REFERENCES weapons (id) ON DELETE CASCADE,
  CONSTRAINT chk_weapon_cosmetic_effect CHECK (cosmetic_effect_key IN ('energy_mark', 'frost_overlay', 'electric_overlay', 'cosmic_overlay', 'impact_flash', 'pixel_marks'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weapon_energy_state (
  user_id BIGINT UNSIGNED NOT NULL,
  weapon_id BIGINT UNSIGNED NOT NULL,
  current_charges SMALLINT UNSIGNED NOT NULL,
  pending_recharges JSON NOT NULL,
  attack_cooldown_at BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, weapon_id),
  CONSTRAINT fk_weapon_energy_state_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_weapon_energy_state_weapon FOREIGN KEY (weapon_id) REFERENCES weapons (id) ON DELETE CASCADE,
  CONSTRAINT chk_weapon_energy_pending_array CHECK (JSON_TYPE(pending_recharges) = 'ARRAY')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO arena_settings (arena_key, max_hp, respawn_delay_ms, spawn_protection_ms, configuration_version)
VALUES ('arena', 100, 3000, 2000, 1);

UPDATE weapons SET name = 'Simple Spear', icon = '🔰' WHERE weapon_key = 'hammer' AND name IN ('Duck Hammer', 'Simple Spear');
UPDATE weapons SET name = 'Random Cannon', icon = '🎱' WHERE weapon_key = 'dagger' AND name IN ('Dagger', 'Random Cannon');
UPDATE weapons SET name = 'Trident', icon = '🔱' WHERE weapon_key = 'spear' AND name IN ('Spear', 'Trident');
UPDATE weapons SET name = 'Laser Spot', icon = '☁️' WHERE weapon_key = 'laser' AND name IN ('Laser Rifle', 'Laser Spot');
UPDATE weapons SET name = 'Orbital Storm', icon = '🛰️' WHERE weapon_key = 'rail' AND name IN ('Railgun', 'Orbital Storm');
UPDATE weapons SET name = 'Pixel Bugs', icon = '🐛' WHERE weapon_key = 'axe' AND name IN ('Battle Axe', 'Pixel Bugs');
UPDATE weapons SET name = 'Pulse Tile', icon = '🟪' WHERE weapon_key = 'saw' AND name IN ('Chainsaw', 'Pulse Tile');

INSERT INTO sounds (sound_key, name, asset_path, sound_type, synth_key, volume, is_active, recipe_json, duration_ms) VALUES
  ('weapon_fists', 'Fists · soft pulse', NULL, 'synth', 'weapon_fists', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 150, 'endFrequency', 48, 'durationMs', 160, 'volume', 0.15, 'type', 'triangle'), JSON_OBJECT('kind', 'noise', 'durationMs', 45, 'volume', 0.06))), 160),
  ('weapon_sword_slash', 'Sword · cyan slash', NULL, 'synth', 'weapon_sword_slash', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 740, 'endFrequency', 230, 'durationMs', 240, 'volume', 0.11, 'type', 'sawtooth'))), 240),
  ('weapon_katana_arc', 'Katana · neon crescent', NULL, 'synth', 'weapon_katana_arc', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 980, 'endFrequency', 160, 'durationMs', 260, 'volume', 0.1, 'type', 'sine'), JSON_OBJECT('kind', 'oscillator', 'frequency', 1310, 'endFrequency', 540, 'durationMs', 115, 'delayMs', 45, 'volume', 0.04, 'type', 'triangle'))), 260),
  ('weapon_simple_spear', 'Simple Spear · buoyant ping', NULL, 'synth', 'weapon_simple_spear', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 440, 'endFrequency', 110, 'durationMs', 210, 'volume', 0.12, 'type', 'square'))), 210),
  ('weapon_ray_gun', 'Ray Gun · bright beam', NULL, 'synth', 'weapon_ray_gun', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 620, 'endFrequency', 100, 'durationMs', 180, 'volume', 0.09, 'type', 'sine'))), 180),
  ('weapon_scatter_ray', 'Scatter Ray · ribbon fan', NULL, 'synth', 'weapon_scatter_ray', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 280, 'endFrequency', 110, 'durationMs', 140, 'volume', 0.08, 'type', 'square'), JSON_OBJECT('kind', 'oscillator', 'frequency', 390, 'endFrequency', 150, 'durationMs', 150, 'delayMs', 35, 'volume', 0.06, 'type', 'triangle'), JSON_OBJECT('kind', 'oscillator', 'frequency', 510, 'endFrequency', 190, 'durationMs', 120, 'delayMs', 70, 'volume', 0.05, 'type', 'square'))), 190),
  ('weapon_plasma_cannon', 'Plasma Cannon · violet charge', NULL, 'synth', 'weapon_plasma_cannon', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 95, 'endFrequency', 38, 'durationMs', 650, 'volume', 0.13, 'type', 'sawtooth'), JSON_OBJECT('kind', 'oscillator', 'frequency', 240, 'endFrequency', 60, 'durationMs', 420, 'delayMs', 120, 'volume', 0.06, 'type', 'sine'))), 650),
  ('weapon_random_cannon', 'Random Cannon · bounce orb', NULL, 'synth', 'weapon_random_cannon', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 350, 'endFrequency', 90, 'durationMs', 600, 'volume', 0.12, 'type', 'triangle'))), 600),
  ('weapon_trident', 'Trident · sparkling trail', NULL, 'synth', 'weapon_trident', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 580, 'endFrequency', 220, 'durationMs', 260, 'volume', 0.1, 'type', 'triangle'), JSON_OBJECT('kind', 'oscillator', 'frequency', 880, 'endFrequency', 320, 'durationMs', 180, 'delayMs', 50, 'volume', 0.05, 'type', 'sine'))), 260),
  ('weapon_laser_spot', 'Laser Spot · shimmer', NULL, 'synth', 'weapon_laser_spot', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 1450, 'endFrequency', 180, 'durationMs', 220, 'volume', 0.07, 'type', 'sine'))), 220),
  ('weapon_frost_ray', 'Frost Ray · snow shimmer', NULL, 'synth', 'weapon_frost_ray', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 740, 'endFrequency', 280, 'durationMs', 450, 'volume', 0.07, 'type', 'sine'), JSON_OBJECT('kind', 'oscillator', 'frequency', 1100, 'endFrequency', 680, 'durationMs', 330, 'delayMs', 80, 'volume', 0.035, 'type', 'triangle'))), 450),
  ('weapon_orbital_storm', 'Orbital Storm · satellite hum', NULL, 'synth', 'weapon_orbital_storm', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 160, 'endFrequency', 35, 'durationMs', 850, 'volume', 0.12, 'type', 'sawtooth'), JSON_OBJECT('kind', 'oscillator', 'frequency', 540, 'endFrequency', 220, 'durationMs', 600, 'delayMs', 100, 'volume', 0.04, 'type', 'square'))), 850),
  ('weapon_nova_blaster', 'Nova Blaster · expanding star', NULL, 'synth', 'weapon_nova_blaster', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 1020, 'endFrequency', 200, 'durationMs', 380, 'volume', 0.08, 'type', 'triangle'), JSON_OBJECT('kind', 'oscillator', 'frequency', 510, 'endFrequency', 90, 'durationMs', 330, 'delayMs', 70, 'volume', 0.06, 'type', 'sine'))), 380),
  ('weapon_pixel_bugs', 'Pixel Bugs · playful bleeps', NULL, 'synth', 'weapon_pixel_bugs', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 1000, 'endFrequency', 170, 'durationMs', 100, 'volume', 0.05, 'type', 'square'), JSON_OBJECT('kind', 'oscillator', 'frequency', 1250, 'endFrequency', 220, 'durationMs', 95, 'delayMs', 70, 'volume', 0.05, 'type', 'square'), JSON_OBJECT('kind', 'oscillator', 'frequency', 760, 'endFrequency', 140, 'durationMs', 110, 'delayMs', 145, 'volume', 0.05, 'type', 'square'))), 255),
  ('weapon_pulse_tile', 'Pulse Tile · square burst', NULL, 'synth', 'weapon_pulse_tile', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 95, 'endFrequency', 480, 'durationMs', 120, 'volume', 0.09, 'type', 'square'), JSON_OBJECT('kind', 'oscillator', 'frequency', 480, 'endFrequency', 100, 'durationMs', 200, 'delayMs', 60, 'volume', 0.07, 'type', 'square'))), 260),
  ('weapon_longbow', 'Longbow · taut twang', NULL, 'synth', 'weapon_longbow', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 320, 'endFrequency', 170, 'durationMs', 180, 'volume', 0.11, 'type', 'triangle'), JSON_OBJECT('kind', 'noise', 'durationMs', 35, 'delayMs', 25, 'volume', 0.04))), 180),
  ('weapon_duck_blaster', 'Duck Blaster · rubber squeak', NULL, 'synth', 'weapon_duck_blaster', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 540, 'endFrequency', 860, 'durationMs', 110, 'volume', 0.1, 'type', 'triangle'), JSON_OBJECT('kind', 'oscillator', 'frequency', 860, 'endFrequency', 430, 'durationMs', 160, 'delayMs', 100, 'volume', 0.08, 'type', 'triangle'))), 260),
  ('weapon_boom_shotgun', 'Boom Shotgun · abstract pop', NULL, 'synth', 'weapon_boom_shotgun', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'noise', 'durationMs', 80, 'volume', 0.12), JSON_OBJECT('kind', 'oscillator', 'frequency', 90, 'endFrequency', 30, 'durationMs', 260, 'volume', 0.12, 'type', 'sawtooth'))), 260),
  ('weapon_tesla_coil', 'Tesla Coil · electric hum', NULL, 'synth', 'weapon_tesla_coil', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 1400, 'endFrequency', 230, 'durationMs', 480, 'volume', 0.08, 'type', 'sawtooth'), JSON_OBJECT('kind', 'oscillator', 'frequency', 220, 'endFrequency', 900, 'durationMs', 350, 'delayMs', 110, 'volume', 0.06, 'type', 'square'))), 480),
  ('weapon_cosmic_blade', 'Cosmic Blade · galaxy sweep', NULL, 'synth', 'weapon_cosmic_blade', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 880, 'endFrequency', 110, 'durationMs', 600, 'volume', 0.08, 'type', 'triangle'), JSON_OBJECT('kind', 'oscillator', 'frequency', 1310, 'endFrequency', 330, 'durationMs', 300, 'delayMs', 130, 'volume', 0.035, 'type', 'sine'))), 600),
  ('weapon_death_ray', 'Death Ray · dissolving pulse', NULL, 'synth', 'weapon_death_ray', 1.000, 1, JSON_OBJECT('events', JSON_ARRAY(JSON_OBJECT('kind', 'oscillator', 'frequency', 90, 'endFrequency', 24, 'durationMs', 1000, 'volume', 0.13, 'type', 'sawtooth'), JSON_OBJECT('kind', 'oscillator', 'frequency', 180, 'endFrequency', 40, 'durationMs', 800, 'delayMs', 180, 'volume', 0.055, 'type', 'sine'))), 1000)
ON DUPLICATE KEY UPDATE name = IF(sound_key LIKE 'weapon\_%', name, VALUES(name)), asset_path = VALUES(asset_path), sound_type = VALUES(sound_type), synth_key = VALUES(synth_key), volume = VALUES(volume), is_active = VALUES(is_active), recipe_json = IF(sound_key LIKE 'weapon\_%' AND recipe_json IS NOT NULL, recipe_json, VALUES(recipe_json)), duration_ms = IF(sound_key LIKE 'weapon\_%' AND duration_ms IS NOT NULL, duration_ms, VALUES(duration_ms));

UPDATE weapons w
JOIN sounds old_sound ON old_sound.id = w.attack_sound_id AND old_sound.sound_key IN ('melee_swing', 'basic_shot', 'heavy_shot', 'swing', 'shoot', 'big')
JOIN sounds weapon_sound ON weapon_sound.sound_key = CONCAT('weapon_', CASE w.weapon_key
  WHEN 'fist' THEN 'fists'
  WHEN 'sword' THEN 'sword_slash'
  WHEN 'katana' THEN 'katana_arc'
  WHEN 'hammer' THEN 'simple_spear'
  WHEN 'ray' THEN 'ray_gun'
  WHEN 'spread' THEN 'scatter_ray'
  WHEN 'plasma' THEN 'plasma_cannon'
  WHEN 'dagger' THEN 'random_cannon'
  WHEN 'spear' THEN 'trident'
  WHEN 'laser' THEN 'laser_spot'
  WHEN 'frost' THEN 'frost_ray'
  WHEN 'rail' THEN 'orbital_storm'
  WHEN 'nova' THEN 'nova_blaster'
  WHEN 'axe' THEN 'pixel_bugs'
  WHEN 'saw' THEN 'pulse_tile'
  WHEN 'bow' THEN 'longbow'
  WHEN 'duck' THEN 'duck_blaster'
  WHEN 'boom' THEN 'boom_shotgun'
  WHEN 'tesla' THEN 'tesla_coil'
  WHEN 'cosmic' THEN 'cosmic_blade'
  WHEN 'death' THEN 'death_ray'
END)
SET w.attack_sound_id = weapon_sound.id;

INSERT IGNORE INTO weapon_behavior_settings (weapon_id, max_charges, recharge_ms, attack_cooldown_ms, effect_duration_ms, activation_delay_ms) VALUES
  ((SELECT id FROM weapons WHERE weapon_key = 'fist'), 10, 3000, 300, 500, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'sword'), 3, 5000, 400, 650, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'katana'), 2, 8000, 200, 700, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'hammer'), 3, 10000, 750, 1000, 120),
  ((SELECT id FROM weapons WHERE weapon_key = 'ray'), 1, 14000, 300, 750, 100),
  ((SELECT id FROM weapons WHERE weapon_key = 'spread'), 2, 12000, 667, 950, 120),
  ((SELECT id FROM weapons WHERE weapon_key = 'plasma'), 1, 22000, 917, 1200, 350),
  ((SELECT id FROM weapons WHERE weapon_key = 'dagger'), 1, 30000, 133, 30000, 300),
  ((SELECT id FROM weapons WHERE weapon_key = 'spear'), 2, 9000, 500, 950, 150),
  ((SELECT id FROM weapons WHERE weapon_key = 'laser'), 4, 7000, 83, 600, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'frost'), 3, 10000, 200, 1300, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'rail'), 1, 25000, 1500, 900, 450),
  ((SELECT id FROM weapons WHERE weapon_key = 'nova'), 2, 12000, 833, 1000, 160),
  ((SELECT id FROM weapons WHERE weapon_key = 'axe'), 2, 12000, 600, 1400, 200),
  ((SELECT id FROM weapons WHERE weapon_key = 'saw'), 5, 8000, 67, 800, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'bow'), 2, 9000, 500, 900, 250),
  ((SELECT id FROM weapons WHERE weapon_key = 'duck'), 4, 7000, 100, 900, 0),
  ((SELECT id FROM weapons WHERE weapon_key = 'boom'), 2, 14000, 750, 1200, 150),
  ((SELECT id FROM weapons WHERE weapon_key = 'tesla'), 3, 10000, 233, 1300, 150),
  ((SELECT id FROM weapons WHERE weapon_key = 'cosmic'), 2, 11000, 300, 1100, 120),
  ((SELECT id FROM weapons WHERE weapon_key = 'death'), 1, 30000, 1667, 1800, 500);

INSERT IGNORE INTO weapon_visual_settings (weapon_id, effect_key, cosmetic_effect_key) VALUES
  ((SELECT id FROM weapons WHERE weapon_key = 'fist'), 'fists', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'sword'), 'sword', 'energy_mark'),
  ((SELECT id FROM weapons WHERE weapon_key = 'katana'), 'katana', 'energy_mark'),
  ((SELECT id FROM weapons WHERE weapon_key = 'hammer'), 'simple_spear', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'ray'), 'ray_gun', 'energy_mark'),
  ((SELECT id FROM weapons WHERE weapon_key = 'spread'), 'scatter_ray', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'plasma'), 'plasma_cannon', 'cosmic_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'dagger'), 'random_cannon', 'pixel_marks'),
  ((SELECT id FROM weapons WHERE weapon_key = 'spear'), 'trident', 'energy_mark'),
  ((SELECT id FROM weapons WHERE weapon_key = 'laser'), 'laser_spot', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'frost'), 'frost_ray', 'frost_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'rail'), 'orbital_storm', 'cosmic_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'nova'), 'nova_blaster', 'cosmic_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'axe'), 'pixel_bugs', 'pixel_marks'),
  ((SELECT id FROM weapons WHERE weapon_key = 'saw'), 'pulse_tile', 'electric_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'bow'), 'longbow', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'duck'), 'duck_blaster', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'boom'), 'boom_shotgun', 'impact_flash'),
  ((SELECT id FROM weapons WHERE weapon_key = 'tesla'), 'tesla_coil', 'electric_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'cosmic'), 'cosmic_blade', 'cosmic_overlay'),
  ((SELECT id FROM weapons WHERE weapon_key = 'death'), 'death_ray', 'cosmic_overlay');