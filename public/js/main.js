import { AZGameEngine } from '/shared/engine.js';
import { DT, PLAYER_COLORS } from '/shared/constants.js';
import { SoundEngine } from './audio.js';
import { AZRenderer } from './renderer.js';
import { InputManager } from './controls.js';
import { NetClient } from './net.js';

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
const DEFAULT_SKIN = { tanks: 'classic', powerups: 'classic' };
let skinSettings = loadSkinSettings();
renderer.setSkin(skinSettings);

function loadSkinSettings() {
  try {
    const raw = localStorage.getItem('az_skin_v1');
    if (!raw) return { ...DEFAULT_SKIN };
    const parsed = JSON.parse(raw);
    return {
      tanks: parsed.tanks === 'hd' ? 'hd' : 'classic',
      powerups: parsed.powerups === 'hd' ? 'hd' : 'classic',
    };
  } catch {
    return { ...DEFAULT_SKIN };
  }
}

function applySkinSettings(next) {
  skinSettings = {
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
  segTanks.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === skinSettings.tanks);
  });
  segPowerups.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === skinSettings.powerups);
  });
}
syncCustomizeUi();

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
  screenTitle.classList.toggle('hidden', next !== 'title');
  screenOnline.classList.toggle('hidden', next !== 'online_lobby');
  screenRoom.classList.toggle('hidden', next !== 'online_room');

  const inPlayOrReady =
    next === 'local_ready' || next === 'local_play' || next === 'online_play';
  topBar.classList.toggle('hidden', !inPlayOrReady);
  onlineBadge.classList.toggle('hidden', next !== 'online_play');
  btnCustomizeTitle.classList.toggle('hidden', next !== 'title');

  const showMobile = next === 'online_play' && inputManager.shouldShowMobileControls();
  mobileControls.classList.toggle('hidden', !showMobile);

  // Hide system cursor only in Local 3P mode (custom + and o crosshair takes over)
  canvas.style.cursor = next === 'local_play' && localPlayerCount === 3 ? 'none' : 'default';

  if (next === 'local_ready') {
    inputManager.setMode('local_ready', handleLocalReadyTrigger);
  } else if (next === 'local_play') {
    inputManager.setMode('local_play');
  } else if (next === 'online_play') {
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
  localEngine = new AZGameEngine();
  const players = [];
  for (let i = 0; i < localPlayerCount; i++) {
    players.push({
      id: `local_${i + 1}`,
      slot: i,
      name: `Player ${i + 1}`,
      colorIdx: i,
      score: 0,
      isBot: false,
      connected: true,
    });
  }
  localEngine.setPlayers(players);
  localEngine.startNewRound();
  renderer.handleEvents(localEngine.drainEvents(), sound);
  setScreen('local_play');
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
        roomCodePill.textContent = `КОМНАТА ${currentRoom.code}`;
        renderer.clearRoundVfx();
        setScreen('online_play');
      } else {
        renderRoomScreen();
        setScreen('online_room');
      }
      break;

    case 'room_update':
      currentRoom = msg.room;
      if (screen === 'online_room') {
        renderRoomScreen();
      }
      break;

    case 'game_started':
      currentRoom = msg.room;
      onlineMaze = msg.maze;
      onlineSnapshot = msg.snapshot;
      roomCodePill.textContent = `КОМНАТА ${currentRoom.code}`;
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
            inputManager.resetEdges();
          }
        }
        renderer.handleEvents(msg.events, sound);
      }
      // Update mobile fire button state if our tank has an active frag bomb to detonate
      if (screen === 'online_play' && onlineSnapshot) {
        const myTank = (onlineSnapshot.tanks || []).find((t) => t.id === myPlayerId);
        const canDetonate = !!(myTank && myTank.alive && myTank.hasActiveFrag);
        btnMobileFire.classList.toggle('detonate', canDetonate);
        mobileFireLabel.textContent = canDetonate ? 'ВЗРЫВ!' : 'ОГОНЬ';
      }
      break;

    case 'returned_to_lobby':
      if (msg.reason) showToast(msg.reason);
      if (currentRoom) {
        currentRoom.state = 'lobby';
        renderRoomScreen();
        setScreen('online_room');
      }
      break;

    case 'left_room':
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
    metaEl.textContent = `${r.playersCount}/${r.maxPlayers} игроков • ${r.state === 'playing' ? 'Идёт бой' : 'В лобби'}`;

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

// === BUTTON BINDINGS ===
document.getElementById('btn-online').addEventListener('click', () => openOnlineLobby());
document.getElementById('btn-local-2p').addEventListener('click', () => enterLocalReady(2));
document.getElementById('btn-local-3p').addEventListener('click', () => enterLocalReady(3));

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
  if (screen === 'online_play') {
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
  } else if (screen === 'online_lobby' || screen === 'online_room') {
    renderer.renderTitleBackdrop(true);
  } else if (screen === 'local_ready') {
    renderer.renderLocalReadyScreen(localPlayerCount, localReadyState);
  } else if (screen === 'local_play' && localEngine) {
    const inputs = inputManager.getLocalInputs(renderer, localPlayerCount);
    for (let i = 0; i < localPlayerCount; i++) {
      localEngine.setInput(`local_${i + 1}`, inputs[i]);
    }
    localAcc += dt;
    while (localAcc >= DT) {
      localEngine.step(DT);
      localAcc -= DT;
    }
    const localEvents = localEngine.drainEvents();
    if (localEvents.some((ev) => ev.type === 'round_start')) {
      inputManager.resetEdges();
    }
    renderer.handleEvents(localEvents, sound);
    renderer.renderGame(localEngine.serializeMaze(), localEngine.getSnapshot(), {
      isMobile: false,
      showNames: false,
      mouseCrosshair: {
        visible: localPlayerCount === 3 && inputManager.mouse.active,
        x: inputManager.mouse.x,
        y: inputManager.mouse.y,
      },
    });
  } else if (screen === 'online_play') {
    sendOnlineInputNow(false);

    // Ensure mobile fire button appears on touch devices or phones in both portrait & landscape
    const shouldShowMobile = inputManager.shouldShowMobileControls();
    mobileControls.classList.toggle('hidden', !shouldShowMobile);
    if (inputManager.hasSteeredTouch && !touchSteerHint.classList.contains('faded')) {
      touchSteerHint.classList.add('faded');
    }

    renderer.renderGame(onlineMaze, onlineSnapshot, {
      isMobile: shouldShowMobile,
      showNames: true,
      localPlayerId: myPlayerId,
      myColorIdx,
      touchJoystick: inputManager.touchJoy,
    });
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
