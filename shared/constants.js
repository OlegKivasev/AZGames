// Shared constants for AZ (version 2.1) tank maze game

export const VERSION = '2.2.1';

export const MATCH_LIMITS = [5, 10, 15];
export const BOT_LEVELS = {
  easy:   { reaction: 0.9, scan: 0.16, horizon: 0.32, bounces: 0, aimPad: 10 },
  normal: { reaction: 0.6, scan: 0.10, horizon: 0.46, bounces: 1, aimPad: 6 },
  hard:   { reaction: 0.3, scan: 0.06, horizon: 0.62, bounces: 2, aimPad: 2 },
};

export function classicRules(options = {}) {
  const difficulty = Object.keys(BOT_LEVELS).includes(options?.difficulty) ? options.difficulty : 'normal';
  // A fixed series counts draws. A win target counts only one player's victories.
  if (MATCH_LIMITS.includes(options?.rounds)) return { rounds: options.rounds, difficulty };
  if (options?.wins === 0 || MATCH_LIMITS.includes(options?.wins)) return { wins: options.wins, difficulty };
  return { rounds: 5, difficulty };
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
