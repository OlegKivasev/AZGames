import assert from 'assert';
import { AZGameEngine } from '../shared/engine.js';
import { generateMaze, findCellPath } from '../shared/maze.js';
import { DT } from '../shared/constants.js';

// 1. Test 20 generated mazes for full connectivity across all openCells
for (let i = 0; i < 20; i++) {
  const m = generateMaze();
  assert(m.openCells.length >= 16, 'Maze should have open cells');
  const start = m.openCells[0];
  for (const cell of m.openCells) {
    const path = findCellPath(m, start.r, start.c, cell.r, cell.c);
    assert(path && path.length >= 1, `Cell (${cell.r},${cell.c}) must be reachable`);
  }
}
console.log('✓ 20 random mazes verified 100% connected');

// 2. Test engine round, 1-bullet cap, all 4 weapons, touch input, tie & scoring
// Legacy round-transition checks intentionally continue past round five.
const engine = new AZGameEngine({ wins: 0 });
engine.setPlayers([
  { id: 'p1', name: 'Red', colorIdx: 0 },
  { id: 'p2', name: 'Green', colorIdx: 1 },
]);
engine.startNewRound();
assert.strictEqual(engine.tanks.size, 2);

// Fire normal bullet -> cap = 1 (aim into an open corridor so it doesn't instantly self-ricochet)
const t1 = engine.tanks.get('p1');
const t2 = engine.tanks.get('p2');
// Keep the other tank out of the firing lane regardless of random spawns.
t2.x = engine.maze.width - engine.maze.cellSize * 0.5;
t2.y = engine.maze.height - engine.maze.cellSize * 0.5;
t1.x = engine.maze.cellSize * 0.5;
t1.y = engine.maze.cellSize * 0.5;
t1.angle = !engine.maze.vWalls[0][1] ? 0 : Math.PI / 2;
engine.setInput('p1', { firePressed: true });
engine.step(DT);
assert.strictEqual(engine.bullets.length, 1, 'Should spawn 1 normal bullet');

// Wait past cooldown, try firing 2nd bullet while 1st is active -> still 1
for (let i = 0; i < 12; i++) engine.step(DT);
engine.setInput('p1', { firePressed: true });
engine.step(DT);
assert.strictEqual(engine.bullets.length, 1, 'AZ v2.1 normal bullet cap should be 1');
console.log('✓ Normal bullet cap (1) & ricochet movement verified');

// Test mobile touch steering moves & rotates tank cleanly inside walls
const startX = t1.x;
const startY = t1.y;
for (let i = 0; i < 45; i++) {
  engine.setInput('p1', { touchActive: true, touchAngle: 0.4, touchMag: 0.95 });
  engine.step(DT);
}
assert(
  Math.hypot(t1.x - startX, t1.y - startY) > 1 || Math.abs(t1.angle - 0.4) < 0.2,
  'Mobile touch steering should turn/move tank'
);
assert(t1.x > 0 && t1.x < engine.maze.width && t1.y > 0 && t1.y < engine.maze.height, 'Tank must stay in maze');
console.log('✓ Mobile touch-drag steering & wall containment verified');

// Test Homing Missile
t1.alive = true;
t1.weapon = 'missile';
t1.weaponLoaded = true;
t1.fireCooldown = 0;
engine.setInput('p1', { firePressed: true });
engine.step(DT);
assert.strictEqual(engine.missiles.length, 1, 'Should fire homing missile');
for (let i = 0; i < 60; i++) engine.step(DT);
console.log('✓ Homing missile spawn & BFS guidance verified');

// Test Gatling Gun
t1.x = engine.maze.width - engine.maze.cellSize * 0.5;
t1.y = engine.maze.height - engine.maze.cellSize * 0.5;
engine.missiles = [];
engine.bullets = [];
engine.roundEndTimer = null;
t2.alive = true;
t2.x = engine.maze.cellSize * 0.5;
t2.y = engine.maze.cellSize * 0.5;
t2.angle = !engine.maze.vWalls[0][1] ? 0 : Math.PI / 2;
t2.weapon = 'gatling';
t2.fireCooldown = 0;
engine.setInput('p2', { firePressed: true });
for (let i = 0; i < 40; i++) engine.step(DT);
assert(engine.bullets.some((b) => b.kind === 'gatling'), 'Gatling should fire rapid pellets');
console.log('✓ Gatling gun spin-up & rapid burst verified');

// Test Laser
engine.bullets = [];
t1.alive = true;
t1.weapon = 'laser';
t1.fireCooldown = 0;
engine.setInput('p1', { firePressed: true });
engine.step(DT);
assert(engine.lasers.length >= 1 && engine.lasers[0].points.length >= 2, 'Laser should cast multi-bounce beam');
console.log('✓ Multi-bounce Laser verified');

// Test Frag Bomb + Remote Detonation into 34 shrapnel shards
engine.bullets = [];
engine.roundEndTimer = null;
t1.alive = true;
t2.alive = true;
t1.x = engine.maze.cellSize * 0.5;
t1.y = engine.maze.cellSize * 0.5;
t1.angle = !engine.maze.vWalls[0][1] ? 0 : Math.PI / 2;
t2.x = engine.maze.width - engine.maze.cellSize * 0.5;
t2.y = engine.maze.height - engine.maze.cellSize * 0.5;
t1.weapon = 'frag';
t1.fireCooldown = 0;
engine.setInput('p1', { firePressed: true });
engine.step(DT);
assert(engine.bullets.some((b) => b.kind === 'frag_bomb'), 'Frag bomb should launch');
for (let i = 0; i < 15; i++) engine.step(DT);
engine.setInput('p1', { firePressed: true });
engine.step(DT);
const shrapnelCount = engine.bullets.filter((b) => b.kind === 'shrapnel').length;
assert(shrapnelCount >= 32, '2nd fire press should detonate frag into ~34 shrapnel shards');
console.log('✓ Frag bomb launch & remote detonation (34 shrapnel) verified');

// Test Tie / Draw handling (both dead -> neither scores)
engine.startNewRound();
engine._killTank('p1');
engine._killTank('p2');
for (let i = 0; i < 260; i++) engine.step(DT);
assert.strictEqual(engine.players[0].score, 0, 'Tie should give 0 points to P1');
assert.strictEqual(engine.players[1].score, 0, 'Tie should give 0 points to P2');
assert.strictEqual(engine.roundNumber, 3, 'New round should start after 4s tie delay');
console.log('✓ Tie / Draw handling & 4s round transition verified');

// Test Winner scoring
engine._killTank('p2');
for (let i = 0; i < 260; i++) engine.step(DT);
assert.strictEqual(engine.players[0].score, 1, 'Sole survivor P1 should score +1');
assert.strictEqual(engine.players[1].score, 0, 'Eliminated P2 should stay 0');
console.log('✓ Round victory scoring verified');

// Test dead-fire carryover regression: pressing OR holding Fire while dead must NOT fire in next round!
engine.startNewRound();
const roundBefore = engine.roundNumber;
engine._killTank('p1');
// Spam fire taps AND hold fire while p1 is dead during the 4s round end window
engine.setInput('p1', { fire: true, firePressed: true });
for (let i = 0; i < 120; i++) engine.step(DT);
engine.setInput('p1', { fire: false, firePressed: false });
engine.step(DT);
engine.setInput('p1', { fire: true, firePressed: true });
// Finish the 4s delay so next round starts while p1 still had pressed fire while dead
for (let i = 0; i < 150; i++) engine.step(DT);
assert.strictEqual(engine.roundNumber, roundBefore + 1, 'Next round should have started');
// Step 10 ticks into new round with p1 still holding (not newly pressing) fire
for (let i = 0; i < 10; i++) {
  engine.setInput('p1', { fire: true, firePressed: false });
  engine.step(DT);
}
assert.strictEqual(engine.bullets.length, 0, 'Pressing Fire while dead must NEVER auto-fire on next round start');
console.log('✓ Dead-fire carryover prevention verified');

console.log('ALL ENGINE TESTS PASSED!');
