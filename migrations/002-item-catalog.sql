CREATE TABLE IF NOT EXISTS sounds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sound_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  asset_path VARCHAR(255) NULL,
  sound_type ENUM('file', 'synth') NOT NULL DEFAULT 'file',
  synth_key VARCHAR(64) NULL,
  volume DECIMAL(4,3) NOT NULL DEFAULT 1.000,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sounds_sound_key (sound_key),
  CONSTRAINT chk_sounds_volume CHECK (volume >= 0 AND volume <= 1),
  CONSTRAINT chk_sounds_source CHECK ((sound_type = 'file' AND asset_path IS NOT NULL AND synth_key IS NULL) OR (sound_type = 'synth' AND asset_path IS NULL AND synth_key IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weapons (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  weapon_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  icon VARCHAR(32) NOT NULL,
  price BIGINT UNSIGNED NOT NULL,
  weapon_type ENUM('melee', 'ranged') NOT NULL,
  damage INT UNSIGNED NOT NULL,
  attack_range INT UNSIGNED NULL,
  cooldown_ticks INT UNSIGNED NOT NULL,
  projectile_speed INT UNSIGNED NULL,
  projectile_count INT UNSIGNED NOT NULL DEFAULT 1,
  projectile_color VARCHAR(16) NULL,
  is_big_projectile TINYINT(1) NOT NULL DEFAULT 0,
  attack_sound_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_weapons_weapon_key (weapon_key),
  CONSTRAINT fk_weapons_attack_sound FOREIGN KEY (attack_sound_id) REFERENCES sounds (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hats (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  hat_key VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  price BIGINT UNSIGNED NOT NULL,
  render_key VARCHAR(64) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hats_hat_key (hat_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO sounds (sound_key, name, asset_path, sound_type, synth_key, volume, is_active) VALUES
  ('melee_swing', 'Melee swing', NULL, 'synth', 'swing', 1.000, 1),
  ('basic_shot', 'Ranged shot', NULL, 'synth', 'shoot', 1.000, 1),
  ('heavy_shot', 'Heavy projectile', NULL, 'synth', 'big', 1.000, 1)
ON DUPLICATE KEY UPDATE name = VALUES(name), asset_path = VALUES(asset_path), sound_type = VALUES(sound_type), synth_key = VALUES(synth_key), volume = VALUES(volume), is_active = VALUES(is_active);

INSERT INTO weapons (weapon_key, name, icon, price, weapon_type, damage, attack_range, cooldown_ticks, projectile_speed, projectile_count, projectile_color, is_big_projectile, is_active, sort_order) VALUES
  ('fist', 'Fists', '👊', 0, 'melee', 8, 40, 18, NULL, 1, NULL, 0, 1, 1),
  ('sword', 'Sword', '🗡️', 800, 'melee', 20, 64, 24, NULL, 1, NULL, 0, 1, 2),
  ('katana', 'Katana', '⚔️', 2000, 'melee', 15, 72, 12, NULL, 1, NULL, 0, 1, 3),
  ('hammer', 'Duck Hammer', '🔨', 2400, 'melee', 45, 58, 45, NULL, 1, NULL, 0, 1, 4),
  ('ray', 'Ray Gun', '🔫', 2800, 'ranged', 14, NULL, 18, 14, 1, '#0f8', 0, 1, 5),
  ('spread', 'Scatter Ray', '💥', 4800, 'ranged', 8, NULL, 40, 12, 5, '#fa0', 0, 1, 6),
  ('plasma', 'Plasma Cannon', '☄️', 7200, 'ranged', 40, NULL, 55, 9, 1, '#f0f', 1, 1, 7),
  ('dagger', 'Dagger', '🔪', 1200, 'melee', 9, 46, 8, NULL, 1, NULL, 0, 1, 8),
  ('spear', 'Spear', '🔱', 3200, 'melee', 28, 100, 30, NULL, 1, NULL, 0, 1, 9),
  ('laser', 'Laser Rifle', '🔦', 4000, 'ranged', 6, NULL, 5, 20, 1, '#f33', 0, 1, 10),
  ('frost', 'Frost Ray', '❄️', 5600, 'ranged', 13, NULL, 12, 15, 1, '#9ef', 0, 1, 11),
  ('rail', 'Railgun', '🛰️', 9600, 'ranged', 90, NULL, 90, 32, 1, '#8ff', 1, 1, 12),
  ('nova', 'Nova Blaster', '🌟', 12000, 'ranged', 10, NULL, 50, 11, 9, '#ff4', 0, 1, 13),
  ('axe', 'Battle Axe', '🪓', 2800, 'melee', 35, 64, 36, NULL, 1, NULL, 0, 1, 14),
  ('saw', 'Chainsaw', '🪚', 5200, 'melee', 6, 52, 4, NULL, 1, NULL, 0, 1, 15),
  ('bow', 'Longbow', '🏹', 3600, 'ranged', 30, NULL, 30, 18, 1, '#c93', 0, 1, 16),
  ('duck', 'Duck Blaster', '🦆', 4400, 'ranged', 7, NULL, 6, 16, 1, '#fd0', 0, 1, 17),
  ('boom', 'Boom Shotgun', '🧨', 6400, 'ranged', 12, NULL, 45, 13, 6, '#f80', 0, 1, 18),
  ('tesla', 'Tesla Coil', '⚡', 8000, 'ranged', 18, NULL, 14, 17, 3, '#6cf', 0, 1, 19),
  ('cosmic', 'Cosmic Blade', '🌌', 16000, 'melee', 50, 85, 18, NULL, 1, NULL, 0, 1, 20),
  ('death', 'Death Ray', '💀', 20000, 'ranged', 70, NULL, 100, 36, 1, '#f0f', 1, 1, 21)
ON DUPLICATE KEY UPDATE name = VALUES(name), icon = VALUES(icon), price = VALUES(price), weapon_type = VALUES(weapon_type), damage = VALUES(damage), attack_range = VALUES(attack_range), cooldown_ticks = VALUES(cooldown_ticks), projectile_speed = VALUES(projectile_speed), projectile_count = VALUES(projectile_count), projectile_color = VALUES(projectile_color), is_big_projectile = VALUES(is_big_projectile), is_active = VALUES(is_active), sort_order = VALUES(sort_order);

UPDATE weapons w JOIN sounds s ON s.sound_key = CASE WHEN w.weapon_type = 'melee' THEN 'melee_swing' WHEN w.is_big_projectile = 1 THEN 'heavy_shot' ELSE 'basic_shot' END SET w.attack_sound_id = s.id;

INSERT INTO hats (hat_key, name, price, render_key, is_active, sort_order) VALUES
  ('none', 'No Hat', 0, 'none', 1, 1),
  ('cap', 'Red Cap', 40, 'cap', 1, 2),
  ('party', 'Party Hat', 70, 'party', 1, 3),
  ('top', 'Top Hat', 120, 'top', 1, 4),
  ('cow', 'Cowboy Hat', 150, 'cow', 1, 5),
  ('halo', 'Glowing Halo', 200, 'halo', 1, 6),
  ('prop', 'Propeller Beanie', 260, 'prop', 1, 7),
  ('wiz', 'Wizard Hat', 350, 'wiz', 1, 8),
  ('viking', 'Viking Helm', 450, 'viking', 1, 9),
  ('crown', 'Golden Crown', 900, 'crown', 1, 10)
ON DUPLICATE KEY UPDATE name = VALUES(name), price = VALUES(price), render_key = VALUES(render_key), is_active = VALUES(is_active), sort_order = VALUES(sort_order);
