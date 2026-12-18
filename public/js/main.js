import { AZGameEngine } from '/shared/engine.js';
import {
  DT,
  PLAYER_COLORS,
  MATCH_LIMITS,
  ALL_WEAPONS,
  CLASSIC_WEAPONS,
  ARCADE_NEW_WEAPONS,
  WEAPON_META,
} from '/shared/constants.js';
import { SoundEngine } from './audio.js';
import { AZRenderer } from './renderer.js';
import { InputManager } from './controls.js';
import { NetClient } from './net.js';

const $ = id => document.getElementById(id);
const canvas = document.getElementById('game-canvas');
const screenTitle = document.getElementById('screen-title');
const screenOnline = document.getElementById('screen-online');
const screenRoom = document.getElementById('screen-room');
const topBar = document.getElementById('top-bar');
const onlineBadge = document.getElementById('online-badge');
const roomCodePill = document.getElementById('room-code-pill');
const mobileControls = document.getElementById('mobile-controls');
const touchSteerHint = document.getElementById('touch-steer-hint');
const btnMobileFire = document.getElementById('btn-mobile-fire');
const mobileFireLabel = document.getElementById('mobile-fire-label');

const btnMute = document.getElementById('btn-mute');
const iconSoundOn = document.getElementById('icon-sound-on');
const iconSoundOff = document.getElementById('icon-sound-off');

const btnCustomizeTitle = document.getElementById('btn-customize-title');
const btnCustomizeIngame = document.getElementById('btn-customize-ingame');
const modalCustomize = document.getElementById('modal-customize');
const segTanks = document.getElementById('seg-tanks');
const segPowerups = document.getElementById('seg-powerups');

const connStatus = document.getElementById('conn-status');
const inputPlayerName = document.getElementById('input-player-name');
const inputRoomCode = document.getElementById('input-room-code');
const roomsListEl = document.getElementById('rooms-list');
const onlineErrorEl = document.getElementById('online-error');

const roomCodeBig = document.getElementById('room-code-big');
const roomPlayersList = document.getElementById('room-players-list');
const hostControls = document.getElementById('host-controls');
const guestWaitMsg = document.getElementById('guest-wait-msg');
const btnStartMatch = document.getElementById('btn-start-match');
const roomErrorEl = document.getElementById('room-error');
const copyFeedback = document.getElementById('copy-feedback');
const toastEl = document.getElementById('toast');

const sound = new SoundEngine();
const renderer = new AZRenderer(canvas);

// Visual customization settings (strictly defaults to Classic AZ v2.1)
const DEFAULT_SKIN = { tanks: 'classic', powerups: 'classic', original: false, trail: true, chime: true };
let skinSettings = loadSkinSettings();
renderer.setSkin(skinSettings);

function loadSkinSettings() {
  try {
    const raw = localStorage.getItem('az_skin_v1');
    if (!raw) return { ...DEFAULT_SKIN };
    const parsed = JSON.parse(raw);
    return {
      original: parsed.original === true,
      trail: parsed.trail !== false,
      chime: parsed.chime !== false,
      tanks: parsed.tanks === 'hd' ? 'hd' : 'classic',
      powerups: parsed.powerups === 'hd' ? 'hd' : 'classic',
    };
  } catch {
    return { ...DEFAULT_SKIN };
  }
}

function applySkinSettings(next) {
  skinSettings = {
    original: !!next.original,
    trail: next.trail !== false,
    chime: next.chime !== false,
    tanks: next.tanks === 'hd' ? 'hd' : 'classic',
    powerups: next.powerups === 'hd' ? 'hd' : 'classic',
  };
  renderer.setSkin(skinSettings);
  try {
    localStorage.setItem('az_skin_v1', JSON.stringify(skinSettings));
  } catch {}
  syncCustomizeUi();
}

function syncCustomizeUi() {
  $('original-view').checked = skinSettings.original;
  $('visual-options').classList.toggle('hidden', skinSettings.original);
  $('show-trail').checked = skinSettings.trail;
  $('ready-sound').checked = skinSettings.chime;
  segTanks.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === skinSettings.tanks);
  });
  segPowerups.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === skinSettings.powerups);
  });
}
syncCustomizeUi();

for (const [id, key] of [['original-view', 'original'], ['show-trail', 'trail'], ['ready-sound', 'chime']]) {
  $(id).onchange = () => applySkinSettings({ ...skinSettings, [key]: $(id).checked });
}

// App state
let screen = 'title'; // 'title' | 'local_ready' | 'local_play' | 'online_lobby' | 'online_room' | 'online_play'
let localPlayerCount = 2;
let localReadyState = [false, false, false];
let localEngine = null;

// Online state
let myPlayerId = null;
let myColorIdx = 0;
let currentRoom = null;
let onlineMaze = null;
let onlineSnapshot = null;
let pendingJoinCode = null;
let lastInputSendTime = 0;
let lastInputSignature = '';
let toastTimer = null;

function syncMuteIcon() {
  iconSoundOn.classList.toggle('hidden', sound.muted);
  iconSoundOff.classList.toggle('hidden', !sound.muted);
}
syncMuteIcon();

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function getSavedName() {
  try {
    return localStorage.getItem('az_player_name') || '';
  } catch {
    return '';
  }
}

function saveName(val) {
  try {
    localStorage.setItem('az_player_name', val.trim().slice(0, 16));
  } catch {}
}

inputPlayerName.value = getSavedName();
inputPlayerName.addEventListener('change', () => saveName(inputPlayerName.value));

const inputManager = new InputManager(
  canvas,
  btnMobileFire,
  () => sendOnlineInputNow(true),
  () => sound.unlock()
);

const net = new NetClient({
  onStatus(status) {
    if (status === 'connected') {
      connStatus.textContent = 'Подключено к серверу';
      connStatus.className = 'conn-status ok';
      if (pendingJoinCode) {
        const code = pendingJoinCode;
        pendingJoinCode = null;
        net.send({ type: 'join_room', code, name: inputPlayerName.value });
      }
    } else {
      if (currentRoom && screen.startsWith('online_')) {
        currentRoom = null;
        updateUrlRoomCode(null);
        closeCustomizeModal();
        setScreen('online_lobby');
        showToast('Связь потеряна. Войдите в комнату снова.');
      }
      connStatus.textContent = 'Переподключение к серверу...';
      connStatus.className = 'conn-status err';
    }
  },
  onMessage(msg) {
    handleServerMessage(msg);
  },
});

function setScreen(next) {
  screen = next;
  readiness.clear();
  $('match-status').classList.add('hidden');
  $('screen-setup').classList.toggle('hidden', next !== 'setup');
  $('screen-results').classList.toggle('hidden', !next.endsWith('_results'));
  const single = next === 'solo_play' || next === 'online_play';
  screenTitle.classList.toggle('hidden', next !== 'title');
  screenOnline.classList.toggle('hidden', next !== 'online_lobby');
  screenRoom.classList.toggle('hidden', next !== 'online_room');

  const inPlayOrReady =
    next === 'local_ready' || next === 'local_play' || single;
  topBar.classList.toggle('hidden', !inPlayOrReady);
  onlineBadge.classList.toggle('hidden', next !== 'online_play');
  btnCustomizeTitle.classList.toggle('hidden', next !== 'title');

  const showMobile = single && inputManager.shouldShowMobileControls();
  mobileControls.classList.toggle('hidden', !showMobile);

  // Hide system cursor only in Local 3P mode (custom + and o crosshair takes over)
  canvas.style.cursor = next === 'local_play' && localPlayerCount === 3 ? 'none' : 'default';

  if (next === 'local_ready') {
    inputManager.setMode('local_ready', handleLocalReadyTrigger);
  } else if (next === 'local_play') {
    inputManager.setMode('local_play');
  } else if (single) {
    inputManager.setMode('online_play');
    updateMobileButtonColor();
  } else {
    inputManager.setMode('idle');
  }
}

function updateMobileButtonColor() {
  const pc = PLAYER_COLORS[myColorIdx % PLAYER_COLORS.length];
  btnMobileFire.style.background = pc.main;
}

// === LOCAL 2P / 3P FLOW ===
function enterLocalReady(count) {
  sound.unlock();
  localPlayerCount = count;
  localReadyState = [false, false, false];
  setScreen('local_ready');
}

function handleLocalReadyTrigger(idx) {
  if (idx === 'tap') {
    // On tablet tap, ready next unready player
    const nextIdx = localReadyState.slice(0, localPlayerCount).indexOf(false);
    if (nextIdx !== -1) idx = nextIdx;
    else return;
  }
  if (idx >= localPlayerCount || localReadyState[idx]) return;
  localReadyState[idx] = true;
  sound.playReadyKey();

  const allReady = localReadyState.slice(0, localPlayerCount).every(Boolean);
  if (allReady) {
    setTimeout(() => {
      if (screen === 'local_ready') startLocalMatch();
    }, 220);
  }
}

function startLocalMatch() {
  const players = [];
  for (let i = 0; i < localPlayerCount; i++) {
    players.push({
      id: `local_${i + 1}`,
      slot: i,
      name: PLAYER_COLORS[i].name,
      colorIdx: i,
      score: 0,
      isBot: false,
      connected: true,
    });
  }
  beginLocal(players, 'local_play');
}

// === ONLINE FLOW ===
function openOnlineLobby(autoRoomCode = null) {
  sound.unlock();
  onlineErrorEl.classList.add('hidden');
  if (autoRoomCode) pendingJoinCode = autoRoomCode.toUpperCase();
  setScreen('online_lobby');
  net.connect();
  if (net.connected) {
    if (pendingJoinCode) {
      const c = pendingJoinCode;
      pendingJoinCode = null;
      net.send({ type: 'join_room', code: c, name: inputPlayerName.value });
    } else {
      net.send({ type: 'list_rooms' });
    }
  }
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case 'welcome':
      myPlayerId = msg.playerId;
      renderRoomsList(msg.rooms || []);
      break;

    case 'rooms_list':
      renderRoomsList(msg.rooms || []);
      break;

    case 'room_joined':
      myPlayerId = msg.playerId;
      myColorIdx = msg.colorIdx || 0;
      currentRoom = msg.room;
      roomErrorEl.classList.add('hidden');
      onlineErrorEl.classList.add('hidden');
      updateUrlRoomCode(currentRoom.code);
      if (currentRoom.state === 'playing' && msg.maze && msg.snapshot) {
        onlineMaze = msg.maze;
        onlineSnapshot = msg.snapshot;
        roomCodePill.textContent = currentRoom.code;
        renderer.clearRoundVfx();
        setScreen('online_play');
      } else {
        renderRoomScreen();
        setScreen('online_room');
      }
      break;

    case 'room_update':
      currentRoom = msg.room;
      if (screen === 'online_results') updateRematch();
      if (screen === 'online_room') {
        renderRoomScreen();
      }
      break;

    case 'game_started':
      currentRoom = msg.room;
      onlineMaze = msg.maze;
      onlineSnapshot = msg.snapshot;
      roomCodePill.textContent = currentRoom.code;
      renderer.clearRoundVfx();
      renderer.handleEvents(msg.events || [], sound);
      setScreen('online_play');
      break;

    case 'state':
      onlineSnapshot = msg.snapshot;
      if (msg.events) {
        for (const ev of msg.events) {
          if (ev.type === 'round_start') {
            if (ev.maze) onlineMaze = ev.maze;
            readiness.clear();
            inputManager.resetEdges();
          } else if (ev.type === 'wall_update' && ev.maze) {
            onlineMaze = ev.maze;
          }
        }
        renderer.handleEvents(msg.events, sound);
      }
      break;

    case 'match_over':
      currentRoom = msg.room;
      onlineSnapshot = msg.snapshot;
      renderer.handleEvents(msg.events || [], sound);
      showResults(onlineSnapshot, true);
      break;

    case 'returned_to_lobby':
      closeCustomizeModal();
      if (msg.reason) showToast(msg.reason);
      if (currentRoom) {
        currentRoom.state = 'lobby';
        renderRoomScreen();
        setScreen('online_room');
      }
      break;

    case 'left_room':
      closeCustomizeModal();
      currentRoom = null;
      onlineMaze = null;
      onlineSnapshot = null;
      updateUrlRoomCode(null);
      renderRoomsList(msg.rooms || []);
      setScreen('online_lobby');
      break;

    case 'error':
      if (screen === 'online_room') {
        roomErrorEl.textContent = msg.message;
        roomErrorEl.classList.remove('hidden');
      } else {
        onlineErrorEl.textContent = msg.message;
        onlineErrorEl.classList.remove('hidden');
      }
      showToast(msg.message);
      break;

    default:
      break;
  }
}

function renderRoomsList(rooms) {
  roomsListEl.innerHTML = '';
  if (!rooms || rooms.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-rooms';
    empty.textContent = 'Нет открытых комнат — создайте первую!';
    roomsListEl.appendChild(empty);
    return;
  }

  for (const r of rooms) {
    const item = document.createElement('div');
    item.className = 'room-item';

    const info = document.createElement('div');
    info.className = 'room-item-info';

    const codeEl = document.createElement('div');
    codeEl.className = 'room-item-code';
    codeEl.textContent = `${r.code} — ${r.hostName}`;

    const metaEl = document.createElement('div');
    metaEl.className = 'room-item-meta';
    const modeTag = r.rules?.mode === 'arcade' ? 'Аркада' : 'Классика';
    metaEl.textContent = `${r.playersCount}/${r.maxPlayers} игроков • ${r.state === 'playing' ? 'Идёт бой' : 'В лобби'} • ${modeTag} • ${matchLabel(r.rules)}`;

    info.appendChild(codeEl);
    info.appendChild(metaEl);

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'secondary-btn small-btn';
    joinBtn.textContent = r.playersCount >= r.maxPlayers ? 'Полна' : 'Войти';
    joinBtn.disabled = r.playersCount >= r.maxPlayers;
    joinBtn.addEventListener('click', () => {
      saveName(inputPlayerName.value);
      net.send({ type: 'join_room', code: r.code, name: inputPlayerName.value });
    });

    item.appendChild(info);
    item.appendChild(joinBtn);
    roomsListEl.appendChild(item);
  }
}

function renderRoomScreen() {
  if (!currentRoom) return;
  roomCodeBig.textContent = currentRoom.code;
  roomPlayersList.innerHTML = '';

  for (const p of currentRoom.players) {
    const pc = PLAYER_COLORS[p.colorIdx % PLAYER_COLORS.length];
    const row = document.createElement('div');
    row.className = 'player-row';

    const left = document.createElement('div');
    left.className = 'player-row-left';

    const dot = document.createElement('span');
    dot.className = 'tank-dot';
    dot.style.background = pc.main;

    const nameSpan = document.createElement('span');
    nameSpan.textContent = p.id === myPlayerId ? `${p.name} (Вы)` : p.name;

    left.appendChild(dot);
    left.appendChild(nameSpan);

    const tag = document.createElement('span');
    tag.className = 'player-tag';
    tag.textContent = p.isHost ? 'Хост' : p.isBot ? 'Бот' : 'Игрок';

    row.appendChild(left);
    row.appendChild(tag);
    roomPlayersList.appendChild(row);
  }

  const isHost = currentRoom.hostId === myPlayerId;
  roomRules.sync(currentRoom.rules, !isHost);
  hostControls.classList.toggle('hidden', !isHost);
  guestWaitMsg.classList.toggle('hidden', isHost);

  const canStart = currentRoom.players.length >= 2;
  btnStartMatch.disabled = !canStart;
  btnStartMatch.textContent = canStart
    ? `НАЧАТЬ БОЙ (${currentRoom.players.length})`
    : 'ЖДЁМ 2-ГО ИГРОКА (ИЛИ БОТА)';
}

function updateUrlRoomCode(code) {
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  } catch {}
}

async function copyRoomInviteLink() {
  if (!currentRoom) return;
  const url = `${window.location.origin}/?room=${currentRoom.code}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    copyFeedback.classList.remove('hidden');
    showToast(`Ссылка скопирована (${currentRoom.code})`);
    setTimeout(() => copyFeedback.classList.add('hidden'), 2600);
  } catch {
    showToast(`Код комнаты: ${currentRoom.code}`);
  }
}

function sendOnlineInputNow(force = false) {
  if (screen !== 'online_play' || !net.connected) return;
  const now = performance.now();
  const input = inputManager.getOnlineInput();
  const sig = JSON.stringify(input);
  if (force || input.firePressed || sig !== lastInputSignature || now - lastInputSendTime > 90) {
    lastInputSignature = sig;
    lastInputSendTime = now;
    net.send({ type: 'input', input });
  }
}

const levels = { easy: 'Лёгкая', normal: 'Средняя', hard: 'Сложная' };

function addSelect(parent, id, label, options, value) {
  const row = document.createElement('label');
  row.textContent = label;
  const select = document.createElement('select');
  select.id = id;
  for (const [key, name] of options) select.add(new Option(name, key));
  select.value = String(value);
  row.appendChild(select);
  $(parent).appendChild(row);
  return select;
}

function matchLabel({ rounds, wins }) {
  if (rounds) return rounds + ' раундов';
  return wins ? 'До ' + wins + ' побед' : 'Без лимита';
}

function limitKey({ rounds, wins }) {
  return rounds ? String(rounds) : 'wins-' + wins;
}

function ruleControls(prefix, onChange = null) {
  const target = prefix + '-rules';
  const mode = addSelect(
    target,
    prefix + '-mode',
    'Режим игры',
    [
      ['classic', 'Классика (AZ v2.1)'],
      ['arcade', 'Аркада (все новинки)'],
    ],
    'classic'
  );
  const formats = [
    ...MATCH_LIMITS.map(rounds => ({ rounds })),
    ...MATCH_LIMITS.map(wins => ({ wins })),
    { wins: 0 },
  ];
  const limit = addSelect(target, prefix + '-limit', 'Формат матча',
    formats.map(format => [limitKey(format), matchLabel(format)]), 5);
  const difficulty = addSelect(target, prefix + '-difficulty', 'Сложность ботов', Object.entries(levels), 'normal');

  // Arcade-only configuration box (AZ-15, AZ-16, AZ-17, AZ-21, AZ-22..30)
  const arcadeBox = document.createElement('div');
  arcadeBox.className = 'arcade-box hidden';

  const togglesWrap = document.createElement('div');
  togglesWrap.className = 'arcade-toggles';
  const makeCheck = (id, label, checked = true) => {
    const lbl = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = id;
    cb.checked = checked;
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(label));
    togglesWrap.appendChild(lbl);
    return cb;
  };
  const cbStartBonus = makeCheck(prefix + '-start-bonus', 'Бонус на старте раунда', true);
  const cbDestructible = makeCheck(prefix + '-destructible', 'Разрушаемые стены', true);
  const cbSpecialRounds = makeCheck(prefix + '-special-rounds', 'Особые раунды (каждый 5-й)', true);
  arcadeBox.appendChild(togglesWrap);

  const pickerHead = document.createElement('div');
  pickerHead.className = 'weapon-picker-head';
  const pickerTitle = document.createElement('span');
  pickerTitle.className = 'weapon-picker-title';
  pickerTitle.textContent = 'Вооружение (13)';
  const presets = document.createElement('div');
  presets.className = 'weapon-presets';
  const presetBtns = [];
  const selectedWeapons = new Set(ALL_WEAPONS);

  const weaponGrid = document.createElement('div');
  weaponGrid.className = 'weapon-grid';
  const chipMap = new Map();

  const updateChipsUi = () => {
    pickerTitle.textContent = `Вооружение (${selectedWeapons.size}/${ALL_WEAPONS.length})`;
    for (const [w, btn] of chipMap.entries()) {
      btn.classList.toggle('active', selectedWeapons.has(w));
    }
  };

  const notify = () => {
    arcadeBox.classList.toggle('hidden', mode.value !== 'arcade');
    updateChipsUi();
    if (onChange) onChange();
  };

  for (const [label, list] of [
    ['Все', ALL_WEAPONS],
    ['Новые', ARCADE_NEW_WEAPONS],
    ['Классика', CLASSIC_WEAPONS],
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'weapon-preset-btn';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      selectedWeapons.clear();
      for (const w of list) selectedWeapons.add(w);
      notify();
    });
    presets.appendChild(btn);
    presetBtns.push(btn);
  }
  pickerHead.appendChild(pickerTitle);
  pickerHead.appendChild(presets);
  arcadeBox.appendChild(pickerHead);

  for (const w of ALL_WEAPONS) {
    const meta = WEAPON_META[w];
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'weapon-chip active';
    chip.style.setProperty('--wcolor', meta.color);
    chip.title = meta.desc;
    const dot = document.createElement('span');
    dot.className = 'w-dot';
    chip.appendChild(dot);
    chip.appendChild(document.createTextNode(meta.name));
    chip.addEventListener('click', () => {
      if (selectedWeapons.has(w)) selectedWeapons.delete(w);
      else selectedWeapons.add(w);
      notify();
    });
    weaponGrid.appendChild(chip);
    chipMap.set(w, chip);
  }
  arcadeBox.appendChild(weaponGrid);
  $(target).appendChild(arcadeBox);

  for (const el of [mode, limit, difficulty, cbStartBonus, cbDestructible, cbSpecialRounds]) {
    el.addEventListener('change', notify);
  }

  return {
    mode,
    limit,
    difficulty,
    read: () => {
      const base = {
        ...formats.find(format => limitKey(format) === limit.value),
        difficulty: difficulty.value,
      };
      if (mode.value !== 'arcade') return base;
      return {
        ...base,
        mode: 'arcade',
        weapons: ALL_WEAPONS.filter((w) => selectedWeapons.has(w)),
        startBonus: cbStartBonus.checked,
        destructibleWalls: cbDestructible.checked,
        specialRounds: cbSpecialRounds.checked,
      };
    },
    sync: (rules, disabled = false) => {
      const isArcade = rules?.mode === 'arcade';
      mode.value = isArcade ? 'arcade' : 'classic';
      limit.value = limitKey(rules);
      difficulty.value = rules.difficulty || 'normal';
      arcadeBox.classList.toggle('hidden', !isArcade);
      if (isArcade) {
        cbStartBonus.checked = rules.startBonus !== false;
        cbDestructible.checked = rules.destructibleWalls !== false;
        cbSpecialRounds.checked = rules.specialRounds !== false;
        selectedWeapons.clear();
        for (const w of (rules.weapons || ALL_WEAPONS)) selectedWeapons.add(w);
        updateChipsUi();
      }
      mode.disabled = limit.disabled = difficulty.disabled = disabled;
      cbStartBonus.disabled = cbDestructible.disabled = cbSpecialRounds.disabled = disabled;
      for (const b of presetBtns) b.disabled = disabled;
      for (const c of chipMap.values()) c.disabled = disabled;
    },
  };
}

const setupRules = ruleControls('local');
const roomRules = ruleControls('room', () => {
  if (currentRoom && currentRoom.hostId === myPlayerId && currentRoom.state === 'lobby') {
    net.send({ type: 'set_rules', rules: roomRules.read() });
  }
});

function openSetup(count) {
  sound.unlock();
  localPlayerCount = count;
  const solo = count === 1;
  $('setup-title').textContent = solo ? 'Против ботов' : count + ' игрока на одном экране';
  $('bot-count').classList.toggle('hidden', !solo);
  setupRules.difficulty.parentElement.classList.toggle('hidden', !solo);
  $('setup-info').textContent = solo
    ? (inputManager.isTouchDevice ? 'Ведите пальцем для движения. Огонь справа.' : 'WASD или стрелки — движение. Пробел или ЛКМ — огонь.')
    : 'В первом раунде подтвердите готовность клавишами огня каждого игрока.';
  setScreen('setup');
}

function startSolo() {
  myColorIdx = 0;
  const players = [{ id: 'solo', name: 'Танкист' }];
  for (let n = 1; n <= Number($('local-bots').value); n++) {
    players.push({ id: 'bot_' + n, isBot: true, name: 'Бот ' + n });
  }
  beginLocal(players, 'solo_play');
}

function beginLocal(players, mode) {
  const rawRules = setupRules.read();
  const finalRules = mode === 'local_play' && rawRules.mode === 'arcade'
    ? { ...rawRules, localHotseat: true }
    : rawRules;
  localEngine = new AZGameEngine(finalRules);
  localEngine.setPlayers(players);
  localEngine.startNewRound();
  localAcc = 0;
  renderer.clearRoundVfx();
  renderer.handleEvents(localEngine.drainEvents(), sound);
  setScreen(mode);
}

function showResults(snapshot, online) {
  closeCustomizeModal();
  setScreen(online ? 'online_results' : 'local_results');
  const players = [...snapshot.players].sort((a,b) => b.score - a.score || b.kills - a.kills);
  const winner = players.find(p => p.id === snapshot.winnerId);
  $('winner-mark').textContent = winner ? 'Победитель' : 'Итоги матча';
  $('winner-name').textContent = winner ? winner.name : 'Ничья';
  $('winner-name').style.color = winner ? PLAYER_COLORS[winner.colorIdx].dark : '';
  $('match-info').textContent = 'Раундов — ' + snapshot.roundNumber + '   /   Ничьих — ' + snapshot.ties;
  const medals = $('match-medals');
  medals.replaceChildren();
  for (const [field, title] of [['bestBounce', 'Лучший рикошет'], ['bestStreak', 'Серия побед']]) {
    const record = Math.max(...players.map(p => p[field]));
    if (!record) continue;
    const names = players.filter(p => p[field] === record).map(p => p.name);
    const medal = document.createElement('div');
    medal.textContent = title + ' ×' + record + ' — ' + names.join(', ');
    medals.appendChild(medal);
  }
  const body = $('results-body');
  body.replaceChildren();
  for (const player of players) {
    const row = body.insertRow();
    row.classList.toggle('leader', player.score === players[0].score);
    row.style.setProperty('--tank', PLAYER_COLORS[player.colorIdx].main);
    for (const value of [player.name, player.score, player.kills, player.selfKills, player.bestBounce]) {
      row.insertCell().textContent = value;
    }
  }
  updateRematch();
}

function updateRematch() {
  const online = screen === 'online_results';
  const btn = $('btn-rematch');
  btn.disabled = online && currentRoom.votes.includes(myPlayerId);
  btn.textContent = btn.disabled ? 'Ждём игроков' : 'Реванш';
  if (online) btn.textContent += '  ' + currentRoom.votes.length + '/' + currentRoom.players.filter(p => !p.isBot).length;
  $('btn-results-leave').textContent = online ? 'Выйти из комнаты' : 'В меню';
  $('btn-results-room').classList.toggle('hidden', !online || currentRoom.hostId !== myPlayerId);
}

$('setup-back').onclick = () => setScreen('title');
$('btn-local-start').onclick = () => localPlayerCount === 1 ? startSolo() : enterLocalReady(localPlayerCount);
$('btn-rematch').onclick = () => {
  if (screen === 'online_results') net.send({type:'rematch'});
  else if (localPlayerCount === 1) startSolo();
  else enterLocalReady(localPlayerCount);
};
$('btn-results-room').onclick = () => net.send({type:'return_to_lobby'});
$('btn-results-leave').onclick = () => {
  if (screen === 'online_results') net.send({type:'leave_room'});
  else { localEngine = null; setScreen('title'); }
};

const readiness = new Map();
function updateMatchHud(snapshot, playerId) {
  const label = $('match-status');
  const waiting = playerId && !snapshot.tanks.some(t => t.id === playerId);
  const countdown = snapshot.roundEndTimer !== null;
  const { rounds, wins } = snapshot.rules;
  const special = snapshot.specialRound;
  const progress = rounds ? 'Раунд ' + snapshot.roundNumber + ' из ' + rounds
    : wins ? matchLabel(snapshot.rules) : 'Раунд ' + snapshot.roundNumber;
  const status = waiting ? 'Вход со следующего раунда'
    : countdown ? 'До итога ' + Math.max(1, Math.ceil(snapshot.roundEndTimer)) + ' с'
    : special ? `★ ${special.name} • ${progress}`
    : progress;
  if (label.textContent !== status) label.textContent = status;
  label.classList.toggle('hidden', skinSettings.original && !waiting && !special);
  label.classList.toggle('final', countdown);
  label.classList.toggle('special', !countdown && !waiting && !!special);
  for (const t of snapshot.tanks) {
    if (playerId && t.id !== playerId) continue;
    if (t.alive && t.canFire && readiness.get(t.id) === false && skinSettings.chime && !skinSettings.original) {
      sound.playReadyKey();
    }
    readiness.set(t.id, t.canFire);
    if (!playerId) continue;
    const detonate = t.alive && t.hasActiveFrag;
    btnMobileFire.classList.toggle('detonate', detonate);
    btnMobileFire.classList.toggle('waiting', !t.canFire && !skinSettings.original);
    let caption = 'ОГОНЬ';
    if (t.alive && t.emp) caption = 'ЭМИ!';
    else if (detonate) caption = 'ВЗРЫВ!';
    else if (t.alive && t.weapon !== 'normal' && WEAPON_META[t.weapon]) {
      const short = WEAPON_META[t.weapon].short;
      caption = (t.weapon === 'mine' || t.weapon === 'golden') && t.weaponAmmo > 0
        ? `${short} ×${t.weaponAmmo}`
        : short;
    }
    if (mobileFireLabel.textContent !== caption) mobileFireLabel.textContent = caption;
  }
}

function renderSinglePlayer(maze, snapshot, id) {
  const mobile = inputManager.shouldShowMobileControls();
  mobileControls.classList.toggle('hidden', !mobile);
  if (inputManager.hasSteeredTouch) touchSteerHint.classList.add('faded');
  updateMatchHud(snapshot, id);
  renderer.renderGame(maze, snapshot, {
    isMobile: mobile, showNames: true, localPlayerId: id,
    myColorIdx, touchJoystick: inputManager.touchJoy,
  });
}

// === BUTTON BINDINGS ===
$('btn-solo').onclick = () => openSetup(1);
document.getElementById('btn-online').addEventListener('click', () => openOnlineLobby());
document.getElementById('btn-local-2p').addEventListener('click', () => openSetup(2));
document.getElementById('btn-local-3p').addEventListener('click', () => openSetup(3));

document.getElementById('btn-online-back').addEventListener('click', () => {
  setScreen('title');
});

document.getElementById('btn-quick-play').addEventListener('click', () => {
  sound.unlock();
  saveName(inputPlayerName.value);
  net.send({ type: 'quick_play', name: inputPlayerName.value });
});

document.getElementById('btn-create-room').addEventListener('click', () => {
  sound.unlock();
  saveName(inputPlayerName.value);
  net.send({ type: 'create_room', name: inputPlayerName.value });
});

document.getElementById('btn-join-code').addEventListener('click', () => {
  sound.unlock();
  const code = inputRoomCode.value.trim().toUpperCase();
  if (!code) {
    onlineErrorEl.textContent = 'Введите код комнаты';
    onlineErrorEl.classList.remove('hidden');
    return;
  }
  saveName(inputPlayerName.value);
  net.send({ type: 'join_room', code, name: inputPlayerName.value });
});

document.getElementById('btn-refresh-rooms').addEventListener('click', () => {
  net.send({ type: 'list_rooms' });
});

document.getElementById('btn-copy-link').addEventListener('click', copyRoomInviteLink);
document.getElementById('btn-copy-ingame').addEventListener('click', copyRoomInviteLink);

document.getElementById('btn-add-bot').addEventListener('click', () => {
  net.send({ type: 'add_bot' });
});

document.getElementById('btn-remove-bot').addEventListener('click', () => {
  net.send({ type: 'remove_bot' });
});

document.getElementById('btn-start-match').addEventListener('click', () => {
  sound.unlock();
  net.send({ type: 'start_game' });
});

document.getElementById('btn-leave-room').addEventListener('click', () => {
  net.send({ type: 'leave_room' });
});

document.getElementById('btn-back-menu').addEventListener('click', () => {
  if (screen === 'online_play') {
    net.send({ type: 'leave_room' });
  } else {
    localEngine = null;
    setScreen('title');
  }
});

btnMute.addEventListener('click', () => {
  sound.unlock();
  sound.toggleMute();
  syncMuteIcon();
});

// Customization modal bindings
function openCustomizeModal() {
  sound.unlock();
  syncCustomizeUi();
  modalCustomize.classList.remove('hidden');
}

function closeCustomizeModal() {
  modalCustomize.classList.add('hidden');
}

btnCustomizeTitle.addEventListener('click', openCustomizeModal);
btnCustomizeIngame.addEventListener('click', openCustomizeModal);
document.getElementById('btn-custom-close').addEventListener('click', closeCustomizeModal);
document.getElementById('btn-custom-done').addEventListener('click', closeCustomizeModal);
modalCustomize.addEventListener('click', (e) => {
  if (e.target === modalCustomize) closeCustomizeModal();
});

segTanks.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  applySkinSettings({ ...skinSettings, tanks: btn.dataset.value });
});

segPowerups.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  applySkinSettings({ ...skinSettings, powerups: btn.dataset.value });
});

document.getElementById('btn-custom-reset').addEventListener('click', () => {
  applySkinSettings({ ...DEFAULT_SKIN });
  showToast('Включён стандартный классический вид');
});

function handleViewportChange() {
  renderer.resize();
  if (screen === 'online_play' || screen === 'solo_play') {
    mobileControls.classList.toggle('hidden', !inputManager.shouldShowMobileControls());
  }
}

function handleOrientationChange() {
  inputManager.resetTouch();
  handleViewportChange();
  // iOS Safari & Android Chrome settle visualViewport asynchronously after rotation
  setTimeout(handleViewportChange, 100);
  setTimeout(handleViewportChange, 280);
  setTimeout(handleViewportChange, 520);
}

window.addEventListener('resize', handleViewportChange);
window.addEventListener('orientationchange', handleOrientationChange);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', handleViewportChange);
  window.visualViewport.addEventListener('scroll', handleViewportChange);
}
if (window.screen?.orientation?.addEventListener) {
  window.screen.orientation.addEventListener('change', handleOrientationChange);
}

// Auto-join if opened via invite link `/?room=XXXX`
const urlParams = new URLSearchParams(window.location.search);
const inviteCode = urlParams.get('room');
if (inviteCode && inviteCode.trim().length > 0) {
  openOnlineLobby(inviteCode.trim());
} else {
  setScreen('title');
}

// === MAIN 60FPS ANIMATION LOOP ===
let lastFrame = performance.now();
let localAcc = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  renderer.updateVfx(dt);

  if (screen === 'title') {
    renderer.renderTitleBackdrop(false);
  } else if (screen === 'setup' || screen.endsWith('_results') || screen === 'online_lobby' || screen === 'online_room') {
    renderer.renderTitleBackdrop(true);
  } else if (screen === 'local_ready') {
    renderer.renderLocalReadyScreen(localPlayerCount, localReadyState);
  } else if ((screen === 'local_play' || screen === 'solo_play') && localEngine) {
    const solo = screen === 'solo_play';
    if (solo) {
      localEngine.setInput('solo', inputManager.getOnlineInput());
    } else {
      const inputs = inputManager.getLocalInputs(renderer, localPlayerCount);
      inputs.forEach((value, i) => localEngine.setInput('local_' + (i + 1), value));
    }
    localAcc += dt;
    while (localAcc >= DT) {
      localEngine.step(DT);
      localAcc -= DT;
    }
    const localEvents = localEngine.drainEvents();
    if (localEvents.some(ev => ev.type === 'round_start')) {
      inputManager.resetEdges();
      readiness.clear();
    }
    renderer.handleEvents(localEvents, sound);
    const snapshot = localEngine.getSnapshot();
    if (snapshot.matchOver) {
      showResults(snapshot, false);
    } else if (solo) {
      renderSinglePlayer(localEngine.serializeMaze(), snapshot, 'solo');
    } else {
      updateMatchHud(snapshot, null);
      renderer.renderGame(localEngine.serializeMaze(), snapshot, {
        isMobile: false,
        showNames: false,
        mouseCrosshair: {
          visible: localPlayerCount === 3 && inputManager.mouse.active,
          x: inputManager.mouse.x,
          y: inputManager.mouse.y,
        },
      });
    }
  } else if (screen === 'online_play') {
    sendOnlineInputNow(false);
    renderSinglePlayer(onlineMaze, onlineSnapshot, myPlayerId);
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
