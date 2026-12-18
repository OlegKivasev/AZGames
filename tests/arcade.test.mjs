import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_WEAPONS,
  ARCADE_NEW_WEAPONS,
  BULLET_SPEED,
  DT,
  MINE_MAX_CHARGES,
  classicRules,
} from '../shared/constants.js';
import { buildWallSegments, generateMaze } from '../shared/maze.js';
import { AZGameEngine } from '../shared/engine.js';

function makeOpenMaze(cols = 7, rows = 5) {
  const m = generateMaze(cols, rows);
  for (let r = 1; r < rows; r++) m.hWalls[r].fill(false);
  for (let r = 0; r < rows; r++) {
    for (let c = 1; c < cols; c++) m.vWalls[r][c] = false;
    m.blocked[r].fill(false);
  }
  m.hWallHp = Array.from({ length: rows + 1 }, (_, r) =>
    Array.from({ length: cols }, (_, c) => (m.hWalls[r][c] ? -1 : 0))
  );
  m.vWallHp = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols + 1 }, (_, c) => (m.vWalls[r][c] ? -1 : 0))
  );
  m.openCells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      m.openCells.push({ r, c, x: (c + 0.5) * m.cellSize, y: (r + 0.5) * m.cellSize });
    }
  }
  m.segments = buildWallSegments(cols, rows, m.cellSize, m.hWalls, m.vWalls, m.hWallHp, m.vWallHp);
  return m;
}

function makeArcade(extra = {}) {
  const g = new AZGameEngine({
    mode: 'arcade',
    wins: 0,
    startBonus: false,
    destructibleWalls: false,
    specialRounds: false,
    ...extra,
  });
  g.setPlayers([{ id: 'p1', name: 'Red', colorIdx: 0 }, { id: 'p2', name: 'Green', colorIdx: 1 }]);
  g.startNewRound();
  return g;
}

test('AZ-15/17: arcade rules validate weapons and preserve classic defaults', () => {
  assert.deepEqual(classicRules({ rounds: 5 }), { rounds: 5, difficulty: 'normal' });
  const r = classicRules({
    mode: 'arcade',
    rounds: 10,
    weapons: ['shield', 'mine', 'bogus', 'shield'],
    startBonus: true,
    destructibleWalls: false,
  });
  assert.equal(r.mode, 'arcade');
  assert.equal(r.rounds, 10);
  assert.deepEqual(r.weapons, ['shield', 'mine']);
  assert.equal(r.startBonus, true);
  assert.equal(r.destructibleWalls, false);
  assert.equal(r.specialRounds, true);
  assert.equal(ARCADE_NEW_WEAPONS.length, 9);
  assert.equal(ALL_WEAPONS.length, 13);
});

test('AZ-16: arcade spawns a starting bonus crate before movement', () => {
  const g = makeArcade({ startBonus: true, weapons: ['shield', 'mine'] });
  assert.equal(g.powerups.length, 1);
  assert.ok(['shield', 'mine'].includes(g.powerups[0].type));

  const classic = new AZGameEngine();
  classic.setPlayers([{ id: 'a' }, { id: 'b' }]);
  classic.startNewRound();
  assert.equal(classic.powerups.length, 0);
});

test('AZ-21: destructible walls take 3 hits to break and emit wall_update', () => {
  const g = makeArcade({ destructibleWalls: true });
  const m = makeOpenMaze(7, 5);
  const cs = m.cellSize;
  m.vWalls[2][3] = true;
  m.vWallHp[2][3] = 3;
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls, m.hWallHp, m.vWallHp);
  g.maze = m;

  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.5; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 6.5; t2.y = cs * 0.5;
  g.drainEvents();

  for (let hit = 1; hit <= 3; hit++) {
    g.bullets.push({
      id: 100 + hit, kind: 'normal', ownerId: 'p1', colorIdx: 0,
      x: cs * 2.8, y: cs * 2.5, vx: BULLET_SPEED * cs, vy: 0,
      radius: cs * 0.056, age: 0.2, ttl: 2, bounces: 0,
    });
    for (let k = 0; k < 12; k++) g.step(DT);
    g.bullets = [];
  }

  assert.equal(m.vWalls[2][3], false, 'destructible wall must break after 3 hits');
  const wallEvents = g.drainEvents().filter((e) => e.type === 'wall_update');
  assert.ok(wallEvents.some((e) => e.destroyed === true));
});

test('AZ-18: energy shield reflects an enemy projectile back and removes shield', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.5; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 3.5; t2.y = cs * 2.5; t2.angle = Math.PI;
  t2.shield = true;

  g.bullets.push({
    id: 50, kind: 'normal', ownerId: 'p1', colorIdx: 0,
    x: t2.x - cs * 0.35, y: t2.y, vx: BULLET_SPEED * cs, vy: 0,
    radius: cs * 0.056, age: 0.3, ttl: 5, bounces: 0,
  });

  for (let i = 0; i < 15; i++) g.step(DT);
  assert.equal(t2.alive, true, 'shielded tank must survive');
  assert.equal(t2.shield, false, 'shield must be consumed after reflecting');
  assert.equal(g.bullets.length, 1, 'reflected bullet remains in flight');
  assert.equal(g.bullets[0].ownerId, 'p2', 'reflected bullet transfers ownership');
  assert.ok(g.bullets[0].vx < 0, 'reflected bullet reverses direction');
});

test('AZ-19: mines allow planting up to 3 and detonate on approaching enemy', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.5; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 5.5; t2.y = cs * 2.5;
  t1.weapon = 'mine';
  t1.weaponAmmo = MINE_MAX_CHARGES;

  for (let n = 0; n < 3; n++) {
    t1.fireCooldown = 0;
    t1.x = cs * (1.2 + n * 0.7);
    g.setInput('p1', { firePressed: true });
    g.step(DT);
  }
  assert.equal(g.mines.length, 3, 'should plant 3 mines');
  assert.equal(t1.weapon, 'normal', 'weapon returns to normal after 3rd mine');

  // Wait for arming delay (~0.9s)
  for (let i = 0; i < 65; i++) g.step(DT);
  assert.ok(g.mines.every((m) => m.armed), 'mines should arm');

  // Enemy drives onto mine 0
  t2.x = g.mines[0].x;
  t2.y = g.mines[0].y;
  g.step(DT);
  assert.equal(t2.alive, false, 'armed mine should destroy enemy tank');
  assert.equal(g.mines.length, 2, 'detonated mine should be removed');
});

test('AZ-20: wallbreaker destroys one solid interior wall while preserving outer border', () => {
  const g = makeArcade();
  const m = makeOpenMaze(7, 5);
  const cs = m.cellSize;
  m.vWalls[2][3] = true;
  m.vWallHp[2][3] = -1; // solid wall
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls, m.hWallHp, m.vWallHp);
  g.maze = m;

  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 2.3; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 6.5; t2.y = cs * 0.5;
  t1.weapon = 'wallbreaker';
  g.setInput('p1', { firePressed: true });
  for (let i = 0; i < 30; i++) g.step(DT);

  assert.equal(m.vWalls[2][3], false, 'solid interior wall must be destroyed by wallbreaker');
  assert.equal(g.bullets.length, 0, 'wallbreaker shell is consumed after breaking 1 wall');

  // Firing at outer left border must NOT destroy outer border
  t1.x = cs * 0.6; t1.y = cs * 2.5; t1.angle = Math.PI;
  t1.weapon = 'wallbreaker';
  t1.fireCooldown = 0;
  g.setInput('p1', { firePressed: true });
  for (let i = 0; i < 20; i++) g.step(DT);
  assert.equal(m.vWalls[2][0], true, 'outer border wall must remain intact');
});

test('AZ-58: teleport moves tank across a wall into the adjacent free cell', () => {
  const g = makeArcade();
  const m = makeOpenMaze(7, 5);
  const cs = m.cellSize;
  m.vWalls[2][3] = true;
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls, m.hWallHp, m.vWallHp);
  g.maze = m;

  const t1 = g.tanks.get('p1');
  t1.x = cs * 2.5; t1.y = cs * 2.5; t1.angle = 0;
  t1.weapon = 'teleport';
  g.setInput('p1', { firePressed: true });
  g.step(DT);

  assert.ok(t1.x > cs * 3.1 && t1.x < cs * 3.9, 'tank should teleport across wall into cell col 3');
  assert.equal(t1.weapon, 'normal');
});

test('AZ-59: bullet magnet bends nearby enemy projectile trajectories', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.0; t1.y = cs * 1.0;
  t2.x = cs * 3.5; t2.y = cs * 2.5;
  t2.weapon = 'magnet';
  g.setInput('p2', { firePressed: true });
  g.step(DT);
  assert.ok(t2.magnetTimer > 4, 'magnet aura should activate');

  // Spawn an enemy bullet aimed directly at t2 from ~1.8 cells away
  g.bullets.push({
    id: 77, kind: 'normal', ownerId: 'p1', colorIdx: 0,
    x: t2.x - cs * 1.8, y: t2.y + cs * 0.15, vx: BULLET_SPEED * cs, vy: 0,
    radius: cs * 0.056, age: 0.3, ttl: 5, bounces: 0,
  });
  for (let i = 0; i < 12; i++) g.step(DT);
  assert.ok(Math.abs(g.bullets[0].vy) > 10, 'bullet trajectory must curve under magnet field');
});

test('AZ-60: invisibility lasts 4s and cancels immediately upon firing', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.5; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 5.5; t2.y = cs * 2.5;
  t1.weapon = 'invis';
  g.setInput('p1', { firePressed: true });
  g.step(DT);
  assert.equal(g.getSnapshot().tanks[0].invis, true);

  // Firing cancels invisibility immediately
  t1.fireCooldown = 0;
  g.setInput('p1', { firePressed: true });
  g.step(DT);
  assert.equal(g.getSnapshot().tanks[0].invis, false, 'firing must break invisibility');
  assert.equal(g.bullets.length, 1);
});

test('AZ-61: EMP disables nearby enemies weapons and interrupts gatling', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 2.5; t1.y = cs * 2.5;
  t2.x = cs * 3.8; t2.y = cs * 2.5;
  t2.gatlingRemaining = 10;
  t1.weapon = 'emp';
  g.setInput('p1', { firePressed: true });
  g.step(DT);

  assert.ok(t2.empTimer > 3, 'enemy tank should be EMP jammed');
  assert.equal(t2.gatlingRemaining, 0, 'EMP interrupts active gatling');
  assert.equal(g.getSnapshot().tanks[1].canFire, false, 'EMP prevents firing');
});

test('AZ-62: hologram creates moving decoy copy that absorbs enemy bullets', () => {
  const g = makeArcade();
  g.maze = makeOpenMaze(7, 5);
  const cs = g.maze.cellSize;
  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 2.0; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 5.5; t2.y = cs * 2.5;
  t1.weapon = 'hologram';
  g.setInput('p1', { firePressed: true });
  g.step(DT);

  assert.equal(g.holograms.length, 1);
  const startX = g.holograms[0].x;
  for (let i = 0; i < 15; i++) g.step(DT);
  assert.ok(g.holograms[0].x > startX + 10, 'hologram should move forward');

  // Bullet hits hologram and destroys decoy instead of tank
  g.bullets.push({
    id: 88, kind: 'normal', ownerId: 'p2', colorIdx: 1,
    x: g.holograms[0].x, y: g.holograms[0].y, vx: -BULLET_SPEED * cs, vy: 0,
    radius: cs * 0.056, age: 0.3, ttl: 3, bounces: 0,
  });
  g.step(DT);
  assert.equal(g.holograms.length, 0, 'hologram pops when hit');
  assert.equal(g.bullets.length, 0, 'hologram absorbs the bullet');
  assert.equal(t1.alive, true);
});

test('AZ-63: booster dashes forward rapidly and stops cleanly at wall', () => {
  const g = makeArcade();
  const m = makeOpenMaze(7, 5);
  const cs = m.cellSize;
  m.vWalls[2][4] = true;
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls, m.hWallHp, m.vWallHp);
  g.maze = m;

  const t1 = g.tanks.get('p1');
  const t2 = g.tanks.get('p2');
  t1.x = cs * 1.5; t1.y = cs * 2.5; t1.angle = 0;
  t2.x = cs * 6.5; t2.y = cs * 0.5;
  t1.weapon = 'boost';
  const startX = t1.x;
  g.setInput('p1', { firePressed: true });
  for (let i = 0; i < 20; i++) g.step(DT);

  assert.ok(t1.x - startX > cs * 1.2, 'booster should dash forward significantly faster than normal driving');
  assert.ok(t1.x < cs * 4.0, 'booster must stop at the wall without clipping through');
});

test('AZ-22..30: special rounds activate on round 5 and reset on round 6, all modifiers work', () => {
  const g = makeArcade({ specialRounds: true, localHotseat: true });
  // Advance round numbers: 1..4 normal, 5 special, 6 normal
  for (let r = 2; r <= 4; r++) {
    g.startNewRound();
    assert.equal(g.specialRound, null, `round ${r} should not be special`);
  }
  g.startNewRound(); // round 5
  assert.ok(g.specialRound !== null, 'round 5 must activate a special round');
  assert.notEqual(g.specialRound.id, 'darkness', 'darkness skipped in local hotseat');
  g.startNewRound(); // round 6
  assert.equal(g.specialRound, null, 'round 6 must restore normal rules');

  // Bullet Hell (AZ-24): 5 normal bullets simultaneously
  const bh = makeArcade({ specialRounds: true, forceSpecialRound: 'bullet_hell' });
  bh.maze = makeOpenMaze(7, 5);
  const bht = bh.tanks.get('p1');
  bht.x = bh.maze.cellSize * 1.5; bht.y = bh.maze.cellSize * 2.5; bht.angle = 0;
  bh.tanks.get('p2').x = bh.maze.cellSize * 6.5; bh.tanks.get('p2').y = bh.maze.cellSize * 0.5;
  for (let n = 0; n < 5; n++) {
    bht.fireCooldown = 0;
    bh.setInput('p1', { firePressed: true });
    bh.step(DT);
  }
  assert.equal(bh.bullets.filter((b) => b.kind === 'normal').length, 5);

  // Double Shot (AZ-26): 2 bullets on 1 press
  const ds = makeArcade({ specialRounds: true, forceSpecialRound: 'double_shot' });
  ds.maze = makeOpenMaze(7, 5);
  ds.tanks.get('p1').x = ds.maze.cellSize * 1.5; ds.tanks.get('p1').y = ds.maze.cellSize * 2.5;
  ds.tanks.get('p2').x = ds.maze.cellSize * 6.5; ds.tanks.get('p2').y = ds.maze.cellSize * 0.5;
  ds.setInput('p1', { firePressed: true });
  ds.step(DT);
  assert.equal(ds.bullets.length, 2, 'double shot spawns 2 bullets at once');

  // Mini-tanks (AZ-27): half scale
  const mt = makeArcade({ specialRounds: true, forceSpecialRound: 'mini_tanks' });
  assert.equal(mt.getSnapshot().tankScale, 0.5);

  // Golden Crate (AZ-28): spawns golden crate near center
  const gc = makeArcade({ specialRounds: true, forceSpecialRound: 'golden_crate' });
  assert.ok(gc.powerups.some((p) => p.type === 'golden' && p.isGolden));

  // Ricochet Nightmare (AZ-29): bullet accelerates on bounce
  const rn = makeArcade({ specialRounds: true, forceSpecialRound: 'ricochet_nightmare' });
  rn.maze = makeOpenMaze(7, 5);
  const rcs = rn.maze.cellSize;
  const initSpd = BULLET_SPEED * rcs;
  rn.bullets.push({
    id: 99, kind: 'normal', ownerId: 'p1', colorIdx: 0,
    x: rcs * 0.25, y: rcs * 2.5, vx: -initSpd, vy: 0,
    radius: rcs * 0.056, age: 0.2, ttl: 5, bounces: 0,
  });
  for (let i = 0; i < 15; i++) rn.step(DT);
  assert.ok(Math.hypot(rn.bullets[0].vx, rn.bullets[0].vy) > initSpd * 1.15, 'bullet accelerates after bounce');

  // Roulette (AZ-30): assigns weapons at start and swaps after 5s
  const rl = makeArcade({ specialRounds: true, forceSpecialRound: 'roulette', weapons: ['laser', 'mine', 'boost'] });
  const t = rl.tanks.get('p1');
  assert.ok(['laser', 'mine', 'boost'].includes(t.weapon));
  for (let i = 0; i < 310; i++) rl.step(DT);
  assert.ok(rl.drainEvents().some((e) => e.type === 'roulette_swap'));
});
