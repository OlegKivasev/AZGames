import test from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

test('room rules, final result and unanimous rematch over WebSocket', { timeout: 8000 }, async t => {
  process.env.HOST = '127.0.0.1';
  process.env.PORT = '0';
  const { server, rooms } = await import('../server/index.js');
  assert.ok(server, 'isolated server');
  t.after(() => server.close());
  if (!server.listening) await once(server, 'listening');
  function connect() {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port);
    t.after(() => ws.terminate());
    const queue = [];
    ws.on('message', data => queue.push(JSON.parse(data)));
    return {
      send: (type, options = {}) => ws.send(JSON.stringify({ type, ...options })),
      async read(type, match = () => true) {
        while (true) {
          const index = queue.findIndex(m => m.type === type && match(m));
          if (index >= 0) return queue.splice(index, 1)[0];
          await once(ws, 'message', { signal: AbortSignal.timeout(2000) });
        }
      },
    };
  }
  const host = connect(), guest = connect();
  await Promise.all([host.read('welcome'), guest.read('welcome')]);
  host.send('create_room');
  const join = await host.read('room_joined');
  const { code, playerId } = join;
  assert.equal(join.room.rules.rounds, 5);
  guest.send('join_room', { code });
  const other = await guest.read('room_joined');
  host.send('set_rules', { rules: { wins: 10, difficulty: 'hard' } });
  await guest.read('room_update', m => m.room.rules.wins === 10);
  guest.send('set_rules', { rules: { wins: 0, difficulty: 'easy' } });
  guest.send('start_game');
  guest.send('list_rooms');
  await guest.read('rooms_list', m => m.rooms.some(r => r.code === code));
  host.send('start_game');
  await host.read('game_started');
  const start = await guest.read('game_started');
  assert.deepEqual(start.snapshot.rules, { wins: 10, difficulty: 'hard' });
  assert.equal(start.snapshot.roundNumber, 1);
  // Place the real running room one tick from match point.
  const room = rooms.get(code);
  room.engine.players[0].score = 9;
  room.engine._killTank(other.playerId, playerId, 2);
  room.engine.roundEndTimer = 0.001;
  const result = await host.read('match_over');
  assert.equal(result.snapshot.winnerId, playerId);
  assert.equal(result.snapshot.players[0].bestBounce, 2);
  await guest.read('match_over');
  host.send('rematch');
  await guest.read('room_update', m => m.room.votes.length === 1);
  assert.equal(room.state, 'finished');
  guest.send('rematch');
  await host.read('game_started');
  const next = await guest.read('game_started');
  assert.equal(next.room.code, code);
  assert.equal(next.snapshot.players[0].kills, 0);
  assert.equal(next.snapshot.players[0].score, 0);
  assert.equal(next.snapshot.winnerId, null);
  assert.equal(next.snapshot.roundNumber, 1);
  assert.equal(next.snapshot.rules.wins, 10);
  assert.deepEqual(next.room.votes, []);
  host.send('leave_room');
  await host.read('left_room');
  guest.send('leave_room');
  await guest.read('left_room');
  host.send('quick_play');
  const quick = await host.read('game_started');
  assert.equal(quick.snapshot.players[1].isBot, true);
  guest.send('quick_play');
  const arriving = await guest.read('room_joined');
  assert.equal(arriving.room.code, quick.room.code);
  const match = rooms.get(quick.room.code).engine;
  match._killTank(match.players[1].id);
  match.roundEndTimer = 0.001;
  const live = await guest.read('state', m => m.snapshot.roundNumber === 2);
  assert.equal(live.snapshot.tanks.length, 2);
  assert.ok(live.snapshot.tanks.some(tank => tank.id === arriving.playerId));
  assert.ok(live.snapshot.players.every(p => !p.isBot));

  // If a player arrives on match point, replace the stand-in on rematch.
  host.send('leave_room');
  await host.read('left_room');
  guest.send('leave_room');
  await guest.read('left_room');
  host.send('quick_play');
  const last = await host.read('game_started');
  guest.send('quick_play');
  await guest.read('room_joined');
  const finalRound = rooms.get(last.room.code).engine;
  finalRound.roundNumber = 5;
  finalRound.players[0].score = 4;
  finalRound._killTank(finalRound.players[1].id);
  finalRound.roundEndTimer = 0.001;
  await guest.read('match_over');
  host.send('rematch');
  guest.send('rematch');
  const replay = await guest.read('game_started');
  assert.equal(replay.snapshot.players.length, 2);
  assert.ok(replay.snapshot.players.every(p => !p.isBot));
  const game = rooms.get(last.room.code).engine;
  game.roundNumber = 5;
  game.players[0].score = game.players[1].score = 2;
  for (const p of game.players) game._killTank(p.id);
  game.roundEndTimer = 0.001;
  const draw = await guest.read('match_over');
  assert.equal(draw.snapshot.matchOver, true);
  assert.equal(draw.snapshot.winnerId, null);
  assert.equal(draw.snapshot.roundNumber, 5);
  host.send('rematch');
  guest.send('rematch');
  const restarted = await guest.read('game_started');
  assert.equal(restarted.snapshot.matchOver, false);
  assert.equal(restarted.snapshot.roundNumber, 1);
  assert.equal(restarted.snapshot.rules.rounds, 5);

  // Verify Arcade mode & weapon selection sync over WebSocket
  host.send('leave_room');
  await host.read('left_room');
  guest.send('leave_room');
  await guest.read('left_room');
  host.send('create_room');
  const arcadeJoin = await host.read('room_joined', m => m.room.state === 'lobby' && m.room.players.length === 1 && m.code !== quick.room.code && m.code !== last.room.code);
  guest.send('join_room', { code: arcadeJoin.code });
  await guest.read('room_joined', m => m.code === arcadeJoin.code);
  host.send('set_rules', {
    rules: {
      mode: 'arcade',
      rounds: 5,
      difficulty: 'normal',
      weapons: ['shield', 'mine', 'wallbreaker', 'teleport'],
      startBonus: true,
      destructibleWalls: true,
      specialRounds: true,
    },
  });
  const arcadeRoomUpdate = await guest.read('room_update', m => m.room.code === arcadeJoin.code && m.room.rules.mode === 'arcade');
  assert.deepEqual(arcadeRoomUpdate.room.rules.weapons, ['shield', 'mine', 'wallbreaker', 'teleport']);
  host.send('start_game');
  await host.read('game_started', m => m.room.code === arcadeJoin.code);
  const arcadeStart = await guest.read('game_started', m => m.room.code === arcadeJoin.code);
  assert.equal(arcadeStart.snapshot.rules.mode, 'arcade');
  assert.equal(arcadeStart.snapshot.powerups.length, 1, 'arcade room spawns starting bonus');
  assert.ok(arcadeStart.maze.segments.some(s => s.destructible), 'arcade room generates destructible walls');
});
