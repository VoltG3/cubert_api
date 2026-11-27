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