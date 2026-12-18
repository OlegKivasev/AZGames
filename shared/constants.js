// Shared constants for AZ (version 2.3) tank maze game

export const VERSION = '2.3.0';

export const MATCH_LIMITS = [5, 10, 15];
export const BOT_LEVELS = {
  easy:   { reaction: 0.9, scan: 0.16, horizon: 0.32, bounces: 0, aimPad: 10 },
  normal: { reaction: 0.6, scan: 0.10, horizon: 0.46, bounces: 1, aimPad: 6 },
  hard:   { reaction: 0.3, scan: 0.06, horizon: 0.62, bounces: 2, aimPad: 2 },
};

export const CLASSIC_WEAPONS = ['missile', 'gatling', 'laser', 'frag'];
export const ARCADE_NEW_WEAPONS = [
  'shield',
  'mine',
  'wallbreaker',
  'teleport',
  'magnet',
  'invis',
  'emp',
  'hologram',
  'boost',
];
export const ALL_WEAPONS = [...CLASSIC_WEAPONS, ...ARCADE_NEW_WEAPONS];

export const WEAPON_META = {
  missile:     { name: 'Ракета',        short: 'РАКЕТА',    color: '#e53935', classic: true,  desc: 'Самонаводящаяся ракета' },
  gatling:     { name: 'Пулемёт',       short: 'ПУЛЕМЁТ',   color: '#d98a00', classic: true,  desc: 'Очередь из 16 пуль' },
  laser:       { name: 'Лазер',         short: 'ЛАЗЕР',     color: '#0097a7', classic: true,  desc: 'Мгновенный рикошетный луч' },
  frag:        { name: 'Бомба',         short: 'БОМБА',     color: '#f4511e', classic: true,  desc: 'Осколочный подрыв' },
  shield:      { name: 'Энергощит',     short: 'ЩИТ',       color: '#1e88e5', classic: false, desc: 'Отражает 1 вражеский снаряд' },
  mine:        { name: 'Мины',          short: 'МИНЫ',      color: '#546e7a', classic: false, desc: 'До 3 мин в проходах' },
  wallbreaker: { name: 'Стенобой',      short: 'СТЕНОБОЙ',  color: '#8d6e63', classic: false, desc: 'Ломает внутреннюю стену' },
  teleport:    { name: 'Телепорт',      short: 'ТЕЛЕПОРТ',  color: '#8e24aa', classic: false, desc: 'Прыжок через стену вперёд' },
  magnet:      { name: 'Магнит пуль',   short: 'МАГНИТ',    color: '#d81b60', classic: false, desc: 'Искривляет вражеские пули' },
  invis:       { name: 'Невидимость',   short: 'НЕВИДИМКА', color: '#455a64', classic: false, desc: 'Скрывает на 4с или до выстрела' },
  emp:         { name: 'ЭМИ',           short: 'ЭМИ',       color: '#0288d1', classic: false, desc: 'Отключает оружие рядом' },
  hologram:    { name: 'Голограмма',    short: 'ГОЛОГРАММА',color: '#00897b', classic: false, desc: 'Создаёт движущуюся копию' },
  boost:       { name: 'Ускоритель',    short: 'РЫВОК',     color: '#ef6c00', classic: false, desc: 'Короткий рывок вперёд' },
  golden:      { name: 'Золотая пушка', short: 'ЗОЛОТО',    color: '#d49a00', classic: false, desc: 'Щит + 3 стенобойных залпа' },
};

export const SPECIAL_ROUNDS = {
  darkness:           { id: 'darkness',           name: 'Кромешная тьма',     desc: 'Видна только область вокруг своего танка' },
  bullet_hell:        { id: 'bullet_hell',        name: 'Пулевой ад',         desc: 'До 5 обычных пуль одновременно' },
  turbo:              { id: 'turbo',              name: 'Турборежим',         desc: 'Скорость танков +70%' },
  double_shot:        { id: 'double_shot',        name: 'Двойной выстрел',    desc: 'Два снаряда за один выстрел' },
  mini_tanks:         { id: 'mini_tanks',         name: 'Мини-танки',         desc: 'Танки и область попадания вдвое меньше' },
  golden_crate:       { id: 'golden_crate',       name: 'Золотой ящик',       desc: 'Уникальное оружие в центре карты' },
  ricochet_nightmare: { id: 'ricochet_nightmare', name: 'Рикошетный кошмар',  desc: 'Пули ускоряются после каждого отскока' },
  roulette:           { id: 'roulette',           name: 'Рулетка',            desc: 'Каждые 5 секунд оружие всех меняется' },
};

export const SPECIAL_ROUND_IDS = Object.keys(SPECIAL_ROUNDS);

export function classicRules(options = {}) {
  const difficulty = Object.keys(BOT_LEVELS).includes(options?.difficulty) ? options.difficulty : 'normal';
  // A fixed series counts draws. A win target counts only one player's victories.
  let base;
  if (MATCH_LIMITS.includes(options?.rounds)) base = { rounds: options.rounds, difficulty };
  else if (options?.wins === 0 || MATCH_LIMITS.includes(options?.wins)) base = { wins: options.wins, difficulty };
  else base = { rounds: 5, difficulty };

  if (options?.mode !== 'arcade') return base;

  const rawWeapons = Array.isArray(options.weapons)
    ? [...new Set(options.weapons.filter((w) => ALL_WEAPONS.includes(w)))]
    : [...ALL_WEAPONS];
  const arcade = {
    ...base,
    mode: 'arcade',
    weapons: rawWeapons,
    startBonus: options.startBonus !== false,
    destructibleWalls: options.destructibleWalls !== false,
    specialRounds: options.specialRounds !== false,
  };
  if (options.localHotseat === true) arcade.localHotseat = true;
  if (SPECIAL_ROUND_IDS.includes(options.forceSpecialRound)) arcade.forceSpecialRound = options.forceSpecialRound;
  return arcade;
}

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;

// Logical battlefield bounding box (matching original 4:3 proportions ~1024x768)
export const PLAY_AREA_MAX_W = 860;
export const PLAY_AREA_MAX_H = 560;

// Maze grid size range (observed directly in AZ v2.1)
export const MAZE_MIN_COLS = 5;
export const MAZE_MAX_COLS = 11;
export const MAZE_MIN_ROWS = 4;
export const MAZE_MAX_ROWS = 9;

// Proportions relative to cellSize (so every grid scales uniformly just like AZ v2.1)
export const WALL_THICKNESS_RATIO = 0.085;
export const TANK_LENGTH_RATIO = 0.44;
export const TANK_WIDTH_RATIO = 0.33;
export const BULLET_RADIUS_RATIO = 0.056;
export const GATLING_BULLET_RADIUS_RATIO = 0.036;
export const FRAG_BOMB_RADIUS_RATIO = 0.095;
export const FRAG_SHRAPNEL_RADIUS_RATIO = 0.036;
export const POWERUP_SIZE_RATIO = 0.37;

// Tank kinematics (in cellSizes/sec and radians/sec)
export const TANK_FORWARD_SPEED = 2.05;
export const TANK_REVERSE_SPEED = 1.45;
export const TANK_TURN_SPEED = 4.2; // ~240 deg/sec

// Bullet & Weapon parameters
export const MAX_NORMAL_BULLETS = 1;
export const FIRE_COOLDOWN = 0.16;
export const BULLET_SPEED = 3.25; // cellSizes/sec
export const BULLET_LIFETIME = 8.0; // seconds
export const BULLET_SELF_GRACE = 0.14; // seconds before bullet can hit own tank (cleared immediately on wall bounce)

export const POWERUP_TYPES = ['missile', 'gatling', 'laser', 'frag'];
export const POWERUP_SPAWN_MIN = 3.2;
export const POWERUP_SPAWN_MAX = 5.5;
export const POWERUP_MAX_COUNT = 12;

// Homing Missile
export const MISSILE_SPEED = 2.65;
export const MISSILE_TURN_SPEED = 5.6;
export const MISSILE_LIFETIME = 11.0;
export const MISSILE_ARM_DELAY = 0.65;
export const MISSILE_SELF_ARM_DELAY = 1.25;

// Gatling Gun
export const GATLING_SPINUP = 0.25;
export const GATLING_TOTAL_SHOTS = 16;
export const GATLING_INTERVAL = 0.085;
export const GATLING_SPEED = 4.15;
export const GATLING_SPREAD = 0.14; // radians (~8 deg)
export const GATLING_LIFETIME = 3.4;

// Laser
export const LASER_PREVIEW_BOUNCES = 2;
export const LASER_MAX_BOUNCES = 8;
export const LASER_MAX_LENGTH_CELLS = 18;
export const LASER_BEAM_DURATION = 0.55;

// Frag Bomb
export const FRAG_BOMB_SPEED = 2.45;
export const FRAG_BOMB_FUSE = 3.5;
export const FRAG_SHRAPNEL_COUNT = 34;
export const FRAG_SHRAPNEL_SPEED = 3.7;
export const FRAG_SHRAPNEL_LIFETIME = 1.5;

// Arcade Weapons & Mechanics
export const DESTRUCTIBLE_WALL_HP = 3;
export const DESTRUCTIBLE_WALL_CHANCE = 0.28;

export const MINE_MAX_CHARGES = 3;
export const MINE_ARM_DELAY = 0.85;
export const MINE_TRIGGER_RATIO = 0.24;
export const MINE_BLAST_RATIO = 0.42;
export const MINE_LIFETIME = 30.0;

export const WALLBREAKER_SPEED = 3.65;
export const WALLBREAKER_RADIUS_RATIO = 0.085;
export const WALLBREAKER_LIFETIME = 6.0;

export const MAGNET_DURATION = 5.5;
export const MAGNET_RADIUS_CELLS = 2.6;
export const MAGNET_STRENGTH = 7.8;

export const INVIS_DURATION = 4.0;

export const EMP_RADIUS_CELLS = 3.2;
export const EMP_DURATION = 3.5;

export const HOLOGRAM_LIFETIME = 7.0;

export const BOOST_DURATION = 0.24;
export const BOOST_SPEED_MULT = 4.2;

export const GOLDEN_AMMO = 3;
export const GOLDEN_SHOT_SPEED = 4.1;
export const GOLDEN_SHOT_LIFETIME = 5.0;

// Special rounds
export const SPECIAL_ROUND_INTERVAL = 5;
export const BULLET_HELL_CAP = 5;
export const TURBO_SPEED_MULT = 1.7;
export const MINI_TANK_SCALE = 0.5;
export const RICOCHET_SPEED_BOOST = 1.25;
export const RICOCHET_MAX_MULT = 2.6;
export const ROULETTE_INTERVAL = 5.0;
export const DARKNESS_VISION_CELLS = 2.4;

// Round transition delay (verified 4.0s in AZ v2.1)
export const ROUND_END_DELAY = 4.0;

export const PLAYER_COLORS = [
  { id: 'red',    name: 'Красный', main: '#E50000', dark: '#960000', light: '#FF4D4D', glow: 'rgba(229,0,0,0.45)' },
  { id: 'green',  name: 'Зелёный', main: '#00D800', dark: '#008800', light: '#5CFF5C', glow: 'rgba(0,216,0,0.45)' },
  { id: 'blue',   name: 'Синий',   main: '#1535FF', dark: '#0B1CA8', light: '#5C76FF', glow: 'rgba(21,53,255,0.45)' },
  { id: 'yellow', name: 'Жёлтый',  main: '#F0B400', dark: '#A87900', light: '#FFE066', glow: 'rgba(240,180,0,0.45)' },
];

export const COLORS = {
  stageBg: '#FFFFFF',
  mazeFloor: '#E6E6E6',
  mazeWall: '#4D4D4D',
  mazeOuterBorder: '#222222',
  bullet: '#111111',
  powerupOuter: '#666666',
  powerupMid: '#8F8F8F',
  powerupInner: '#A8A8A8',
  powerupIcon: '#2B2B2B',
  versionText: '#B5B5B5',
};
