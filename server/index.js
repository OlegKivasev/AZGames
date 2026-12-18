import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { AZGameEngine } from '../shared/engine.js';
import { DT, PLAYER_COLORS, VERSION, classicRules } from '../shared/constants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_ROOM_PLAYERS = 4;

const app = express();
app.disable('x-powered-by');

// Serve client & shared ES modules
app.use('/shared', express.static(path.join(ROOT_DIR, 'shared'), { maxAge: 0 }));
app.use(express.static(path.join(ROOT_DIR, 'public'), { maxAge: 0 }));

export const rooms = new Map(); // code -> Room
const clients = new Map(); // ws -> ClientMeta
let nextClientId = 1;
let nextBotId = 1;

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    version: VERSION,
    rooms: rooms.size,
    clients: clients.size,
  });
});

// SPA fallback for direct room URLs like /?room=ABCD
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
});

export const server = http.createServer(app);
const wss = new WebSocketServer({ server });

function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

function sanitizeName(name, fallback) {
  if (typeof name !== 'string') return fallback;
  const cleaned = name.trim().replace(/[<>]/g, '').slice(0, 16);
  return cleaned || fallback;
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

class Room {
  constructor(code) {
    this.code = code;
    this.state = 'lobby'; // lobby, playing, finished
    this.rules = classicRules();
    this.votes = new Set();
    this.quickBotId = null;
    this.hostId = null;
    this.engine = new AZGameEngine();
    this.members = new Map(); // playerId -> { ws, id, name, colorIdx, isBot }
    this.tickHandle = null;
    this.tickCounter = 0;
    this.createdAt = Date.now();
  }

  get humanCount() {
    let count = 0;
    for (const m of this.members.values()) {
      if (!m.isBot) count++;
    }
    return count;
  }

  pickFreeColorIdx() {
    const used = new Set();
    for (const m of this.members.values()) used.add(m.colorIdx);
    for (let i = 0; i < PLAYER_COLORS.length; i++) {
      if (!used.has(i)) return i;
    }
    return this.members.size % PLAYER_COLORS.length;
  }

  addHuman(client, name) {
    if (this.members.size >= MAX_ROOM_PLAYERS) return false;
    const colorIdx = this.pickFreeColorIdx();
    const member = {
      ws: client.ws,
      id: client.id,
      name: sanitizeName(name, PLAYER_COLORS[colorIdx].name),
      colorIdx,
      isBot: false,
    };
    this.members.set(client.id, member);
    if (!this.hostId) this.hostId = client.id;
    this._syncEnginePlayers();

    // Send full initial state to joining player
    sendJson(client.ws, {
      type: 'room_joined',
      code: this.code,
      playerId: client.id,
      colorIdx,
      room: this.serializeLobby(),
      maze: this.state === 'playing' ? this.engine.serializeMaze() : null,
      snapshot: this.state === 'playing' ? this.engine.getSnapshot() : null,
    });

    this.broadcastLobby();
    broadcastRoomList();
    return true;
  }

  addBot() {
    if (this.members.size >= MAX_ROOM_PLAYERS) return false;
    const colorIdx = this.pickFreeColorIdx();
    const botId = `bot_${nextBotId++}`;
    this.members.set(botId, {
      ws: null,
      id: botId,
      name: `Бот (${PLAYER_COLORS[colorIdx].name})`,
      colorIdx,
      isBot: true,
    });
    this._syncEnginePlayers();
    this.broadcastLobby();
    broadcastRoomList();
    return true;
  }

  removeBot() {
    const bots = Array.from(this.members.values()).filter((m) => m.isBot);
    if (bots.length === 0) return false;
    const lastBot = bots[bots.length - 1];
    if (this.quickBotId === lastBot.id) this.quickBotId = null;
    this.members.delete(lastBot.id);
    this.engine.removePlayer(lastBot.id);
    this.broadcastLobby();
    broadcastRoomList();
    return true;
  }

  removeMember(playerId) {
    if (!this.members.has(playerId)) return;
    this.members.delete(playerId);
    this.votes.delete(playerId);
    this.engine.removePlayer(playerId);

    if (this.hostId === playerId) {
      const nextHuman = Array.from(this.members.values()).find((m) => !m.isBot);
      this.hostId = nextHuman ? nextHuman.id : null;
    }

    if (this.humanCount === 0) {
      this.stop();
      rooms.delete(this.code);
      broadcastRoomList();
      return;
    }

    // If playing and fewer than 2 total players remain, return to lobby gracefully
    if (this.state !== 'lobby' && this.members.size < 2) {
      this.stop();
      this.state = 'lobby';
      this.broadcast({ type: 'returned_to_lobby', reason: 'Недостаточно игроков для продолжения' });
    }

    if (this.state === 'playing' && this.engine.tanks.size < 2) {
      // A late joiner has no tank until the next round.
      this.engine.startNewRound();
    }
    if (this.state === 'finished' && this.votes.size === this.humanCount) {
      this.startGame();
      return;
    }
    this.broadcastLobby();
    broadcastRoomList();
  }

  _syncEnginePlayers() {
    const list = Array.from(this.members.values()).map((m, idx) => ({
      id: m.id,
      slot: idx,
      name: m.name,
      colorIdx: m.colorIdx,
      isBot: m.isBot,
      connected: true,
    }));
    this.engine.setPlayers(list);
  }

  retireQuickBot() {
    if (!this.quickBotId || this.humanCount < 2) return false;
    this.members.delete(this.quickBotId);
    this.engine.removePlayer(this.quickBotId);
    this.quickBotId = null;
    return true;
  }

  startGame() {
    if (this.members.size < 2) return false;
    this.retireQuickBot();
    this.state = 'playing';
    this.votes.clear();
    this.engine = new AZGameEngine(this.rules);
    this._syncEnginePlayers();
    this.engine.startNewRound();

    const events = this.engine.drainEvents();
    this.broadcast({
      type: 'game_started',
      room: this.serializeLobby(),
      maze: this.engine.serializeMaze(),
      snapshot: this.engine.getSnapshot(),
      events,
    });

    this.startLoop();
    broadcastRoomList();
    return true;
  }

  voteRematch(id) {
    if (this.state !== 'finished' || !this.members.has(id)) return;
    this.votes.add(id);
    if (this.votes.size === this.humanCount) this.startGame();
    else this.broadcastLobby();
  }

  returnToLobby() {
    this.votes.clear();
    this.stop();
    this.state = 'lobby';
    this.broadcast({ type: 'returned_to_lobby', reason: 'Хост вернул всех в лобби' });
    this.broadcastLobby();
    broadcastRoomList();
  }

  startLoop() {
    this.stop();
    this.tickCounter = 0;
    let lastTime = Date.now();
    let acc = 0;

    this.tickHandle = setInterval(() => {
      if (this.state !== 'playing') return;
      const now = Date.now();
      const elapsed = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      acc += elapsed;

      let stepped = false;
      while (acc >= DT) {
        this.engine.step(DT);
        acc -= DT;
        this.tickCounter++;
        stepped = true;
      }

      if (!stepped) return;

      const events = this.engine.drainEvents();
      if (this.engine.matchOver) {
        this.stop();
        this.state = 'finished';
        this.broadcast({ type: 'match_over', room: this.serializeLobby(), snapshot: this.engine.getSnapshot(), events });
        broadcastRoomList();
        return;
      }
      if (events.some(e => e.type === 'round_start') && this.retireQuickBot()) {
        this.broadcastLobby();
        broadcastRoomList();
      }
      const hasUrgent = events.some(
        (e) =>
          e.type === 'round_start' ||
          e.type === 'wall_update' ||
          e.type === 'special_round' ||
          e.type === 'tank_explode' ||
          e.type === 'shoot_laser' ||
          e.type === 'frag_explode' ||
          e.type === 'mine_explode' ||
          e.type === 'shield_reflect' ||
          e.type === 'teleport' ||
          e.type === 'emp_pulse' ||
          e.type === 'roulette_swap' ||
          e.type === 'score' ||
          e.type === 'round_tie'
      );

      // Broadcast at 30Hz (every 2 ticks) or immediately on urgent events
      if (hasUrgent || this.tickCounter % 2 === 0) {
        this.broadcast({
          type: 'state',
          snapshot: this.engine.getSnapshot(),
          events: events.length > 0 ? events : undefined,
        });
      }
    }, 16);
  }

  stop() {
    if (this.tickHandle) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  serializeLobby() {
    return {
      code: this.code,
      state: this.state,
      rules: this.rules,
      votes: [...this.votes],
      hostId: this.hostId,
      maxPlayers: MAX_ROOM_PLAYERS,
      players: Array.from(this.members.values()).map((m) => ({
        id: m.id,
        name: m.name,
        colorIdx: m.colorIdx,
        isBot: m.isBot,
        isHost: m.id === this.hostId,
      })),
    };
  }

  serializeSummary() {
    const host = this.members.get(this.hostId);
    return {
      code: this.code,
      state: this.state,
      rules: this.rules,
      playersCount: this.members.size,
      maxPlayers: MAX_ROOM_PLAYERS,
      hostName: host ? host.name : 'Комната',
    };
  }

  broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const m of this.members.values()) {
      if (m.ws && m.ws.readyState === 1) {
        m.ws.send(raw);
      }
    }
  }

  broadcastLobby() {
    this.broadcast({
      type: 'room_update',
      room: this.serializeLobby(),
    });
  }
}

function getRoomsList() {
  return Array.from(rooms.values())
    .filter((r) => r.humanCount > 0 && r.state !== 'finished')
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => r.serializeSummary());
}

function broadcastRoomList() {
  const raw = JSON.stringify({ type: 'rooms_list', rooms: getRoomsList() });
  for (const client of clients.values()) {
    if (!client.roomCode && client.ws.readyState === 1) {
      client.ws.send(raw);
    }
  }
}

function leaveCurrentRoom(client) {
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (room) {
    room.removeMember(client.id);
  }
}

wss.on('connection', (ws) => {
  const client = {
    ws,
    id: `p_${nextClientId++}`,
    name: '',
    roomCode: null,
    isAlive: true,
  };
  clients.set(ws, client);

  sendJson(ws, {
    type: 'welcome',
    playerId: client.id,
    rooms: getRoomsList(),
  });

  ws.on('pong', () => {
    client.isAlive = true;
  });

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case 'list_rooms': {
        sendJson(ws, { type: 'rooms_list', rooms: getRoomsList() });
        break;
      }

      case 'create_room': {
        leaveCurrentRoom(client);
        const code = generateRoomCode();
        const room = new Room(code);
        rooms.set(code, room);
        client.roomCode = code;
        client.name = sanitizeName(msg.name, '');
        room.addHuman(client, client.name);
        break;
      }

      case 'join_room': {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendJson(ws, { type: 'error', message: `Комната ${code} не найдена` });
          return;
        }
        if (room.state === 'finished') {
          sendJson(ws, { type: 'error', message: 'Матч завершён. Дождитесь реванша.' });
          return;
        }
        if (room.members.size >= MAX_ROOM_PLAYERS) {
          sendJson(ws, { type: 'error', message: `Комната ${code} заполнена (макс. ${MAX_ROOM_PLAYERS})` });
          return;
        }
        leaveCurrentRoom(client);
        client.roomCode = code;
        client.name = sanitizeName(msg.name, '');
        room.addHuman(client, client.name);
        break;
      }

      case 'quick_play': {
        leaveCurrentRoom(client);
        client.name = sanitizeName(msg.name, '');
        // Find an open lobby room first, otherwise any non-full room, otherwise create one
        let target = Array.from(rooms.values()).find(
          (r) => r.state === 'lobby' && r.members.size < MAX_ROOM_PLAYERS
        );
        if (!target) {
          target = Array.from(rooms.values()).find((r) => r.state === 'playing' && r.members.size < MAX_ROOM_PLAYERS);
        }
        const solo = !target;
        if (!target) {
          const code = generateRoomCode();
          target = new Room(code);
          rooms.set(code, target);
        }
        client.roomCode = target.code;
        target.addHuman(client, client.name);
        if (solo) {
          target.addBot();
          target.quickBotId = [...target.members.values()].find(m => m.isBot).id;
          target.startGame();
        }
        break;
      }

      case 'add_bot': {
        const room = client.roomCode ? rooms.get(client.roomCode) : null;
        if (room && room.hostId === client.id && room.state === 'lobby') {
          room.addBot();
        }
        break;
      }

      case 'remove_bot': {
        const room = client.roomCode ? rooms.get(client.roomCode) : null;
        if (room && room.hostId === client.id && room.state === 'lobby') {
          room.removeBot();
        }
        break;
      }

      case 'set_rules': {
        const room = rooms.get(client.roomCode);
        if (room?.hostId === client.id && room.state === 'lobby') {
          const incoming = msg.rules && typeof msg.rules === 'object' ? { ...msg.rules, localHotseat: false } : {};
          room.rules = classicRules(incoming);
          room.broadcastLobby();
          broadcastRoomList();
        }
        break;
      }

      case 'rematch': {
        rooms.get(client.roomCode)?.voteRematch(client.id);
        break;
      }

      case 'start_game': {
        const room = client.roomCode ? rooms.get(client.roomCode) : null;
        if (room && room.hostId === client.id && room.state === 'lobby') {
          if (!room.startGame()) {
            sendJson(ws, { type: 'error', message: 'Нужно минимум 2 игрока (или добавьте бота)' });
          }
        }
        break;
      }

      case 'return_to_lobby': {
        const room = client.roomCode ? rooms.get(client.roomCode) : null;
        if (room && room.hostId === client.id && room.state !== 'lobby') {
          room.returnToLobby();
        }
        break;
      }

      case 'leave_room': {
        leaveCurrentRoom(client);
        sendJson(ws, { type: 'left_room', rooms: getRoomsList() });
        break;
      }

      case 'input': {
        const room = client.roomCode ? rooms.get(client.roomCode) : null;
        if (room && room.state === 'playing') {
          room.engine.setInput(client.id, msg.input || {});
        }
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(client);
    clients.delete(ws);
  });

  ws.on('error', () => {
    leaveCurrentRoom(client);
    clients.delete(ws);
  });
});

// Keepalive ping for mobile networks (iOS Safari / Android Chrome)
const keepaliveInterval = setInterval(() => {
  for (const [ws, client] of clients.entries()) {
    if (!client.isAlive) {
      leaveCurrentRoom(client);
      clients.delete(ws);
      ws.terminate();
      continue;
    }
    client.isAlive = false;
    ws.ping();
  }
}, 20000);

server.on('close', () => clearInterval(keepaliveInterval));

server.listen(PORT, HOST, () => {
  console.log(`AZ v${VERSION} multiplayer server listening on http://${HOST}:${server.address().port}`);
});
