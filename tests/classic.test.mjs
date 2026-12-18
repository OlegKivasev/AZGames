import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWallSegments, generateMaze } from '../shared/maze.js';
import { AZGameEngine } from '../shared/engine.js';

function setup(wins = 5, difficulty = 'normal', bot = false) {
  const g = new AZGameEngine({ wins, difficulty });
  g.setPlayers([{ id: 'a', isBot: bot }, { id: 'b' }]);
  g.startNewRound();
  return g;
}

function advance(g, ticks = 250) {
  for (let n = 0; n < ticks; n++) g.step();
}

for (const limit of [5, 10, 15, 0]) {
  test('score only after countdown, stop exactly at limit ' + limit, () => {
    const g = setup(limit);
    g.players[0].score = (limit || 20) - 1;
    g._killTank('b');
    advance(g, 230);
    assert.ok(g.getSnapshot().roundEndTimer > 0);
    assert.equal(g.getSnapshot().winnerId, null);
    advance(g, 300);
    assert.equal(g.getSnapshot().winnerId, limit ? 'a' : null);
    assert.equal(g.players[0].score, limit || 20);
    assert.equal(g.roundNumber, limit ? 1 : 2);
    if (limit) assert.equal(g.getSnapshot().tanks[0].canFire, false);
  });
}

test('late self-hit prevents match point and counts as a draw', () => {
  const g = setup();
  g.players[0].score = 4;
  g._killTank('b', 'a', 3);
  advance(g, 145);
  g._killTank('a', 'a', 7);
  advance(g, 110);
  const snap = g.getSnapshot();
  assert.equal(snap.ties, 1);
  assert.equal(snap.players[0].score, 4);
  assert.equal(snap.players[0].kills, 1);
  assert.equal(snap.players[0].selfKills, 1);
  assert.equal(snap.players[0].bestBounce, 3);
});

test('fire readiness follows real shots, specials, detonation and death', () => {
  const g = setup();
  const t = g.tanks.get('a');
  const ready = () => g.getSnapshot().tanks[0].canFire;
  assert.equal(ready(), true);
  g.setInput('a', { firePressed: true });
  g.step();
  t.fireCooldown = 0;
  assert.equal(ready(), false);
  t.weapon = 'frag';
  assert.equal(ready(), true);
  g.setInput('a', { firePressed: true });
  g.step();
  assert.equal(ready(), true);
  g._killTank('a');
  assert.equal(ready(), false);
});

test('a real projectile credits its owner, even after roster sync', () => {
  const g = setup();
  const t = g.tanks.get('b');
  g.bullets.push({ kind: 'normal', ownerId: 'a', x:t.x, y:t.y,
    vx:0, vy:0, radius:2, bounces:2, age:1, ttl:1 });
  g.step();
  g.setPlayers([{id:'a'}, {id:'b'}, {id:'c'}]);
  assert.equal(g.getSnapshot().players[0].kills, 1);
  assert.equal(g.getSnapshot().players[0].bestBounce, 2);
});

test('all bot levels evade incoming fire after the last opponent dies', () => {
  for (const level of ['easy', 'normal', 'hard']) {
    const g = setup(5, level, true);
    const t = g.tanks.get('a');
    const cs = g.maze.cellSize;
    t.x = t.y = cs / 2;
    // Open both exits. In a dead end the tank cannot clear the shot.
    const m = g.maze;
    m.vWalls[0][1] = m.hWalls[1][0] = false;
    m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls);
    t.angle = Math.PI / 2;
    g._killTank('b');
    g.bullets.push({ kind:'normal', ownerId:'b', radius:0.056*cs,
      x:t.x + cs, y:t.y, vx:-3.25*cs, vy:0,
      bounces:0, age:1, ttl:2 });
    advance(g, 19);
    assert.ok(t.alive, level);
  }
});

test('difficulty changes reaction time on an open shot', () => {
  for (const level of ['easy','normal','hard']) {
    const g = setup(5, level, true);
    const cs = g.maze.cellSize;
    const [a,b] = g.tanks.values();
    a.x = a.y = cs/2;
    a.angle = !g.maze.vWalls[0][1] ? 0 : Math.PI/2;
    b.x = a.x + cs*Math.cos(a.angle);
    b.y = a.y + cs*Math.sin(a.angle);
    advance(g, 24);
    assert.equal(g.drainEvents().some(e=>e.type === 'shoot'), level === 'hard', level);
  }
});

test('a nearby bonus cannot distract a stationary bot from a point-blank enemy', () => {
  const g = setup(5, 'normal', true);
  const cs = g.maze.cellSize;
  const [a,b] = g.tanks.values();
  const m = g.maze;
  m.vWalls[0][1] = m.hWalls[1][0] = false;
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls);
  a.x = a.y = cs * 0.5;
  a.angle = 0;
  b.x = a.x;
  b.y = a.y + cs * 0.41;
  g.powerups.push({x:a.x+cs, y:a.y, age:0, type:'frag'});
  advance(g, 150);
  assert.ok(!b.alive, 'must engage the opponent first');
});

test('a bot with a round already in flight moves off a blocked firing line', () => {
  const g = setup(5, 'normal', true);
  const cs = g.maze.cellSize;
  const [a,b] = g.tanks.values();
  a.x = a.y = cs/2;
  a.angle = !g.maze.vWalls[0][1] ? 0 : Math.PI/2;
  b.x = a.x + cs*0.8*Math.cos(a.angle);
  b.y = a.y + cs*0.8*Math.sin(a.angle);
  g.bullets.push({kind:'normal', ownerId:'a', age:1, ttl:5, radius:3, bounces:1,
    x:g.maze.width-cs/2, y:g.maze.height-cs/2, vx:cs, vy:0});
  advance(g, 9);
  assert.ok(Math.hypot(a.x - cs/2, a.y - cs/2) > 0.05*cs);
});

test('a draw ends a streak but preserves the match record', () => {
  const g = setup();
  for (const loser of ['b','b',null,'b']) {
    if (!loser) g._killTank('a');
    g._killTank('b');
    advance(g);
  }
  assert.equal(g.getSnapshot().players[0].bestStreak, 2);
});

test('bad rule values cannot change classic match limits', () => {
  const g = setup(-1, '__proto__');
  assert.deepEqual(g.getSnapshot().rules, {rounds:5, difficulty:'normal'});
});

for (const rounds of [5, 10, 15]) {
  test('fixed match ends after exactly ' + rounds + ' rounds, including a late draw', () => {
    const g = new AZGameEngine({ rounds });
    g.setPlayers([{id:'a'}, {id:'b'}]);
    g.startNewRound();
    // Even a player who wins every round cannot end a fixed match early.
    for (let n = 1; n < rounds; n++) {
      g._killTank('b');
      advance(g);
      assert.equal(g.roundNumber, n + 1);
    }
    g._killTank('b');
    advance(g, 150);
    assert.ok(g.roundEndTimer > 0);
    g._killTank('a');
    advance(g, 400);
    const snap = g.getSnapshot();
    assert.equal(snap.roundNumber, rounds);
    assert.equal(snap.matchOver, true);
    assert.equal(snap.winnerId, 'a');
    assert.equal(snap.players[0].score, rounds - 1);
    assert.equal(snap.ties, 1);
  });
}

test('ten rounds at 5-5 finish in a draw, ten wins continue to 10-9', () => {
  for (const rules of [{rounds:10}, {wins:10}]) {
    const g = new AZGameEngine(rules);
    g.setPlayers([{id:'a'}, {id:'b'}]);
    g.startNewRound();
    for (let n = 0; n < 19; n++) {
      if (!g.matchOver) g._killTank(n % 2 ? 'b' : 'a');
      advance(g);
    }
    const snap = g.getSnapshot();
    assert.equal(snap.roundNumber, rules.rounds ? 10 : 19);
    assert.equal(snap.matchOver, true);
    assert.equal(snap.winnerId, rules.rounds ? null : 'b');
    assert.deepEqual(snap.players.map(p => p.score), rules.rounds ? [5,5] : [9,10]);
    assert.ok(snap.tanks.every(t => !t.canFire));
  }
});

test('match winner is determined by total score, not the last round', () => {
  const g = new AZGameEngine({rounds:5});
  g.setPlayers([{id:'a'}, {id:'b'}, {id:'c'}]);
  g.startNewRound();
  for (const winner of ['c','a','c','c','b']) {
    for (const p of g.players) if (p.id !== winner) g._killTank(p.id);
    advance(g);
  }
  assert.equal(g.getSnapshot().winnerId, 'c');
});

function corridorDuel() {
  const g = new AZGameEngine();
  g.setPlayers([{id:'a', isBot:true}, {id:'b', isBot:true}]);
  g.startNewRound();
  const m = g.maze = generateMaze(7, 4);
  const cs = m.cellSize;
  m.vWalls[0].fill(false, 1, 7);
  m.hWalls[1].fill(true);
  m.hWalls[1][0] = m.hWalls[1][6] = false;
  m.segments = buildWallSegments(m.cols, m.rows, cs, m.hWalls, m.vWalls);
  const [a,b] = g.tanks.values();
  a.x = cs * 3.1;
  b.x = cs * 3.9;
  a.y = b.y = cs / 2;
  a.angle = 0;
  b.angle = Math.PI;
  // Both cannons are occupied by shells travelling in a separate passage.
  for (const t of [a,b]) {
    g.bullets.push({id:t.id, ownerId:t.id, kind:'normal', x:cs*3.5, y:cs*3.5,
      vx:cs, vy:0, radius:cs*.056, age:1, ttl:3, bounces:1});
  }
  return {g, m, cs, a, b};
}

test('two unarmed bots separate without shuttling across the same range threshold', () => {
  const {g,cs,a,b} = corridorDuel();
  for (let tick = 0; tick < 60; tick++) {
    const gap = b.x - a.x;
    g.step();
    assert.ok(b.x - a.x >= gap - 0.001, 'reversed back into the opponent');
  }
  assert.ok(b.x - a.x > cs * 2);
  assert.equal(g.bullets.length, 2);
  g.bullets = [];
  advance(g, 50);
  assert.ok(g.drainEvents().some(e => e.type === 'shoot'), 'resume firing when ready');
});

test('bot uses an open side exit if it cannot reverse in a corridor', () => {
  const {g,m,cs,a,b} = corridorDuel();
  a.x = 0.28 * cs;
  b.x = 1.05 * cs;
  b.isBot = false;
  m.blocked[1][0] = false;
  advance(g, 75);
  assert.ok(a.y > cs, 'failed to retreat through the side passage');
});
