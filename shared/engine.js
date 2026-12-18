import {
  DT, BOT_LEVELS, classicRules,
  TANK_LENGTH_RATIO,
  TANK_WIDTH_RATIO,
  BULLET_RADIUS_RATIO,
  GATLING_BULLET_RADIUS_RATIO,
  FRAG_BOMB_RADIUS_RATIO,
  FRAG_SHRAPNEL_RADIUS_RATIO,
  POWERUP_SIZE_RATIO,
  TANK_FORWARD_SPEED,
  TANK_REVERSE_SPEED,
  TANK_TURN_SPEED,
  MAX_NORMAL_BULLETS,
  FIRE_COOLDOWN,
  BULLET_SPEED,
  BULLET_LIFETIME,
  BULLET_SELF_GRACE,
  POWERUP_TYPES,
  POWERUP_SPAWN_MIN,
  POWERUP_SPAWN_MAX,
  POWERUP_MAX_COUNT,
  MISSILE_SPEED,
  MISSILE_TURN_SPEED,
  MISSILE_LIFETIME,
  MISSILE_ARM_DELAY,
  MISSILE_SELF_ARM_DELAY,
  GATLING_SPINUP,
  GATLING_TOTAL_SHOTS,
  GATLING_INTERVAL,
  GATLING_SPEED,
  GATLING_SPREAD,
  GATLING_LIFETIME,
  LASER_PREVIEW_BOUNCES,
  LASER_MAX_BOUNCES,
  LASER_MAX_LENGTH_CELLS,
  LASER_BEAM_DURATION,
  FRAG_BOMB_SPEED,
  FRAG_BOMB_FUSE,
  FRAG_SHRAPNEL_COUNT,
  FRAG_SHRAPNEL_SPEED,
  FRAG_SHRAPNEL_LIFETIME,
  ROUND_END_DELAY,
  PLAYER_COLORS,
} from './constants.js';
import { generateMaze, findCellPath, worldToCell } from './maze.js';
import {
  normalizeAngle,
  angleDiff,
  circleHitsTank,
  segmentHitsTank,
  resolveTankWalls,
  stepBulletWithBounce,
  traceLaserRay,
} from './physics.js';

export class AZGameEngine {
  constructor(options) {
    this.rules = classicRules(options);
    this.matchOver = false;
    this.winnerId = null;
    this.ties = 0;
    this.botLevel = BOT_LEVELS[this.rules.difficulty];
    this.players = []; // { id, slot, name, colorIdx, score, isBot, connected }
    this.maze = null;
    this.tanks = new Map(); // playerId -> tank state
    this.inputs = new Map(); // playerId -> latest input
    this.bullets = []; // standard, gatling, frag_bomb, shrapnel
    this.missiles = []; // homing missiles
    this.powerups = []; // { id, type, x, y, angle, age }
    this.lasers = []; // active fired beams { id, ownerId, colorIdx, points, ttl, maxTtl }
    this.events = []; // ephemeral events for client VFX/SFX
    this.roundNumber = 0;
    this.roundEndTimer = null; // null while fighting, counts down from ROUND_END_DELAY
    this.powerupSpawnTimer = 2.5;
    this.nextEntityId = 1;
    this.time = 0;
  }

  setPlayers(playerList) {
    // Preserve scores if players stay across rounds
    const previous = new Map(this.players.map(p => [p.id, p]));
    this.players = playerList.map((p, idx) => ({
      id: p.id,
      slot: p.slot !== undefined ? p.slot : idx,
      name: p.name || `Игрок ${(p.slot !== undefined ? p.slot : idx) + 1}`,
      colorIdx: (p.colorIdx !== undefined ? p.colorIdx : idx) % PLAYER_COLORS.length,
      score: p.score !== undefined ? p.score : (previous.get(p.id)?.score || 0),
      kills: previous.get(p.id)?.kills || 0,
      selfKills: previous.get(p.id)?.selfKills || 0,
      streak: previous.get(p.id)?.streak || 0,
      bestStreak: previous.get(p.id)?.bestStreak || 0,
      bestBounce: previous.get(p.id)?.bestBounce || 0,
      isBot: !!p.isBot,
      connected: p.connected !== false,
    }));
  }

  addPlayer(player) {
    if (this.players.some((p) => p.id === player.id)) return;
    const usedColors = new Set(this.players.map((p) => p.colorIdx));
    let colorIdx = 0;
    while (usedColors.has(colorIdx) && colorIdx < PLAYER_COLORS.length) colorIdx++;
    colorIdx = colorIdx % PLAYER_COLORS.length;
    this.players.push({
      id: player.id,
      slot: this.players.length,
      name: player.name || `Игрок ${this.players.length + 1}`,
      colorIdx,
      score: 0, kills: 0, selfKills: 0, bestBounce: 0, streak: 0, bestStreak: 0,
      isBot: !!player.isBot,
      connected: true,
    });
  }

  removePlayer(playerId) {
    this.players = this.players.filter((p) => p.id !== playerId);
    this.tanks.delete(playerId);
    this.inputs.delete(playerId);
  }

  setInput(playerId, input) {
    const prev = this.inputs.get(playerId) || {};
    const tank = this.tanks.get(playerId);
    const canQueueFire = !!(tank && tank.alive);
    // Preserve edge-triggered firePressed ONLY while the tank is alive; never carry over dead clicks into next round
    const firePressed = canQueueFire
      ? !!(prev.firePressed || input.firePressed || (input.fire && !prev.fire))
      : false;
    this.inputs.set(playerId, {
      forward: !!input.forward,
      backward: !!input.backward,
      left: !!input.left,
      right: !!input.right,
      fire: !!input.fire,
      firePressed,
      mouseActive: !!input.mouseActive,
      mouseX: input.mouseX || 0,
      mouseY: input.mouseY || 0,
      touchActive: !!input.touchActive,
      touchAngle: input.touchAngle || 0,
      touchMag: input.touchMag || 0,
    });
  }

  startNewRound() {
    this.roundNumber++;
    this.maze = generateMaze();
    this.bullets = [];
    this.missiles = [];
    this.powerups = [];
    this.lasers = [];
    this.roundEndTimer = null;
    this.powerupSpawnTimer = this._randRange(POWERUP_SPAWN_MIN * 0.7, POWERUP_SPAWN_MAX * 0.85);
    this.tanks.clear();

    // Clear any stale firePressed edges from the previous round so nobody auto-fires on spawn
    for (const inp of this.inputs.values()) {
      inp.firePressed = false;
    }

    const activePlayers = this.players.filter((p) => p.connected);
    const spawnCells = this._pickWellSeparatedCells(activePlayers.length);

    activePlayers.forEach((p, i) => {
      const cell = spawnCells[i] || this.maze.openCells[0];
      const angle = Math.random() * Math.PI * 2 - Math.PI;
      this.tanks.set(p.id, {
        id: p.id,
        colorIdx: p.colorIdx,
        name: p.name,
        isBot: p.isBot,
        x: cell.x,
        y: cell.y,
        angle,
        alive: true,
        weapon: 'normal', // 'normal' | 'missile' | 'gatling' | 'laser' | 'frag'
        weaponLoaded: true, // for missile visual on prongs
        fireCooldown: 0,
        gatlingTimer: 0,
        gatlingRemaining: 0,
        gatlingSpinup: 0,
        activeFragId: null,
        activeMissileId: null,
        hudWeapon: 'normal',
        botState: {
          repathTimer: 0,
          path: null,
          retreat: null,
          shootCooldown: this.botLevel.reaction,
          scanTimer: 0,
          dodge: null,
        },
      });
    });

    this.events.push({
      type: 'round_start',
      roundNumber: this.roundNumber,
      maze: this.serializeMaze(),
    });
  }

  _pickWellSeparatedCells(count) {
    const cells = this.maze.openCells;
    if (cells.length === 0) return [];
    const chosen = [];
    const shuffled = [...cells].sort(() => Math.random() - 0.5);
    chosen.push(shuffled[0]);

    for (let i = 1; i < count; i++) {
      let bestCell = shuffled[i % shuffled.length];
      let bestMinDist = -1;
      for (const cand of shuffled) {
        if (chosen.includes(cand)) continue;
        let minDist = Infinity;
        for (const ch of chosen) {
          const d = Math.hypot(cand.x - ch.x, cand.y - ch.y);
          if (d < minDist) minDist = d;
        }
        if (minDist > bestMinDist) {
          bestMinDist = minDist;
          bestCell = cand;
        }
      }
      chosen.push(bestCell);
    }
    return chosen;
  }

  step(dt = DT) {
    if (!this.maze || this.matchOver) return;
    this.time += dt;

    const cs = this.maze.cellSize;
    const halfLen = cs * TANK_LENGTH_RATIO * 0.5;
    const halfWid = cs * TANK_WIDTH_RATIO * 0.5;

    // 1. Update tanks (AI + Human input + movement + weapons)
    for (const tank of this.tanks.values()) {
      if (!tank.alive) {
        if (!tank.isBot && this.inputs.has(tank.id)) {
          this.inputs.get(tank.id).firePressed = false;
        }
        continue;
      }

      if (tank.fireCooldown > 0) tank.fireCooldown = Math.max(0, tank.fireCooldown - dt);

      const input = tank.isBot
        ? this._computeBotInput(tank, dt)
        : (this.inputs.get(tank.id) || {});

      this._updateTankMovement(tank, input, dt, cs, halfLen, halfWid);

      // Update active Gatling burst
      if (tank.gatlingRemaining > 0) {
        this._updateGatling(tank, dt, cs, halfLen);
      }

      // Handle fire trigger
      if (input.firePressed) {
        this._handleTankFire(tank, cs, halfLen);
      }

      // Consume edge trigger
      if (!tank.isBot && this.inputs.has(tank.id)) {
        this.inputs.get(tank.id).firePressed = false;
      }
    }

    // 2. Power-up spawning & collection
    this._updatePowerups(dt, cs, halfLen, halfWid);

    // 3. Update bullets (normal, gatling, frag_bomb, shrapnel)
    this._updateBullets(dt, cs, halfLen, halfWid);

    // 4. Update homing missiles
    this._updateMissiles(dt, cs, halfLen, halfWid);

    // 5. Update active laser beams fadeout
    for (let i = this.lasers.length - 1; i >= 0; i--) {
      this.lasers[i].ttl -= dt;
      if (this.lasers[i].ttl <= 0) {
        this.lasers.splice(i, 1);
      }
    }

    // 6. Round end / tie / scoring logic
    this._updateRoundLifecycle(dt);
  }

  _updateTankMovement(tank, input, dt, cs, halfLen, halfWid) {
    const fwdSpeed = TANK_FORWARD_SPEED * cs;
    const revSpeed = TANK_REVERSE_SPEED * cs;
    let moveSpeed = 0;

    if (input.touchActive && input.touchMag > 0.12) {
      // Mobile touch drag ("вождение по экрану"):
      // Smoothly turn along shortest arc toward touchAngle and drive forward when aligned!
      const diff = angleDiff(tank.angle, input.touchAngle);
      const maxTurn = TANK_TURN_SPEED * 1.25 * dt;
      if (Math.abs(diff) <= maxTurn) {
        tank.angle = normalizeAngle(input.touchAngle);
      } else {
        tank.angle = normalizeAngle(tank.angle + Math.sign(diff) * maxTurn);
      }
      // Drive forward proportional to alignment & stick magnitude (pivot in place if sharp turn > 78 deg)
      const align = Math.cos(diff);
      if (align > 0.2) {
        const speedFactor = Math.min(1, (input.touchMag - 0.12) / 0.55) * Math.min(1, align * 1.15);
        moveSpeed = fwdSpeed * speedFactor;
      }
    } else if (input.mouseActive) {
      // Local Player 3 (Blue tank) AZ v2.1 Mouse steering:
      const dx = input.mouseX - tank.x;
      const dy = input.mouseY - tank.y;
      const dist = Math.hypot(dx, dy);
      if (dist > cs * 0.14) {
        const targetAngle = Math.atan2(dy, dx);
        const diff = angleDiff(tank.angle, targetAngle);
        const maxTurn = TANK_TURN_SPEED * 1.2 * dt;
        if (Math.abs(diff) <= maxTurn) {
          tank.angle = normalizeAngle(targetAngle);
        } else {
          tank.angle = normalizeAngle(tank.angle + Math.sign(diff) * maxTurn);
        }
        if (dist > cs * 0.34 && Math.cos(diff) > 0.25) {
          const factor = Math.min(1, (dist - cs * 0.34) / (cs * 0.65));
          moveSpeed = fwdSpeed * factor;
        }
      }
    } else {
      // Classic Keyboard steering
      if (input.left) tank.angle = normalizeAngle(tank.angle - TANK_TURN_SPEED * dt);
      if (input.right) tank.angle = normalizeAngle(tank.angle + TANK_TURN_SPEED * dt);
      if (input.forward && !input.backward) moveSpeed = fwdSpeed;
      else if (input.backward && !input.forward) moveSpeed = -revSpeed;
    }

    if (moveSpeed !== 0) {
      tank.x += Math.cos(tank.angle) * moveSpeed * dt;
      tank.y += Math.sin(tank.angle) * moveSpeed * dt;
    }

    // Resolve tank collisions against walls
    resolveTankWalls(tank, this.maze, halfLen, halfWid);

    // Gentle tank-vs-tank separation so tanks don't overlap each other
    const minTankDist = (halfWid + halfLen) * 0.85;
    for (const other of this.tanks.values()) {
      if (other.id === tank.id || !other.alive) continue;
      const dx = tank.x - other.x;
      const dy = tank.y - other.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > 1e-4 && distSq < minTankDist * minTankDist) {
        const dist = Math.sqrt(distSq);
        const push = (minTankDist - dist) * 0.5;
        const nx = dx / dist;
        const ny = dy / dist;
        tank.x += nx * push;
        tank.y += ny * push;
        other.x -= nx * push;
        other.y -= ny * push;
        resolveTankWalls(tank, this.maze, halfLen, halfWid);
        resolveTankWalls(other, this.maze, halfLen, halfWid);
      }
    }
  }

  _canFire(tank) {
    if (!tank.alive || this.matchOver) return false;
    if (tank.activeFragId && this.bullets.some(b => b.id === tank.activeFragId)) return true;
    if (tank.fireCooldown > 0) return false;
    if (tank.weapon === 'missile') return tank.weaponLoaded;
    if (tank.weapon !== 'normal' && !tank.gatlingRemaining) return true;
    return this.bullets.filter(b => b.ownerId === tank.id && b.kind === 'normal').length < MAX_NORMAL_BULLETS;
  }

  _handleTankFire(tank, cs, halfLen) {
    if (!this._canFire(tank)) return;
    // Special case: if tank has an active Frag Bomb in flight, pressing fire again DETONATES it!
    if (tank.activeFragId) {
      const idx = this.bullets.findIndex((b) => b.id === tank.activeFragId);
      if (idx !== -1) {
        const bomb = this.bullets[idx];
        this.bullets.splice(idx, 1);
        tank.activeFragId = null;
        this._detonateFragBomb(bomb, cs);
        return;
      } else {
        tank.activeFragId = null;
      }
    }

    const muzzleDist = halfLen * 0.92;
    const mx = tank.x + Math.cos(tank.angle) * muzzleDist;
    const my = tank.y + Math.sin(tank.angle) * muzzleDist;

    if (tank.weapon === 'missile' && tank.weaponLoaded) {
      // Fire Homing Missile
      const missileId = this.nextEntityId++;
      this.missiles.push({
        id: missileId,
        ownerId: tank.id,
        colorIdx: tank.colorIdx,
        x: mx,
        y: my,
        angle: tank.angle,
        speed: MISSILE_SPEED * cs,
        age: 0,
        ttl: MISSILE_LIFETIME,
        smokeTimer: 0,
        path: null,
        repathTimer: 0,
        targetId: null,
      });
      tank.weaponLoaded = false;
      tank.activeMissileId = missileId;
      tank.fireCooldown = 0.25;
      this.events.push({ type: 'shoot_missile', x: mx, y: my, angle: tank.angle, colorIdx: tank.colorIdx });
      return;
    }

    if (tank.weapon === 'gatling' && tank.gatlingRemaining === 0) {
      tank.gatlingRemaining = GATLING_TOTAL_SHOTS;
      tank.gatlingSpinup = GATLING_SPINUP;
      tank.gatlingTimer = 0;
      tank.fireCooldown = 0.3;
      this.events.push({ type: 'gatling_spinup', x: tank.x, y: tank.y });
      return;
    }

    if (tank.weapon === 'laser') {
      this._fireLaser(tank, mx, my, cs, halfLen);
      tank.weapon = 'normal';
      tank.hudWeapon = 'normal';
      tank.fireCooldown = 0.3;
      return;
    }

    if (tank.weapon === 'frag') {
      const fragId = this.nextEntityId++;
      const speed = FRAG_BOMB_SPEED * cs;
      this.bullets.push({
        id: fragId,
        kind: 'frag_bomb',
        ownerId: tank.id,
        colorIdx: tank.colorIdx,
        x: mx,
        y: my,
        vx: Math.cos(tank.angle) * speed,
        vy: Math.sin(tank.angle) * speed,
        radius: cs * FRAG_BOMB_RADIUS_RATIO,
        age: 0,
        ttl: FRAG_BOMB_FUSE,
        bounces: 0,
      });
      tank.activeFragId = fragId;
      tank.weapon = 'normal';
      tank.hudWeapon = 'normal';
      tank.fireCooldown = 0.22;
      this.events.push({ type: 'shoot_frag', x: mx, y: my, angle: tank.angle });
      return;
    }

    // Standard Cannon
    const speed = BULLET_SPEED * cs;
    this.bullets.push({
      id: this.nextEntityId++,
      kind: 'normal',
      ownerId: tank.id,
      colorIdx: tank.colorIdx,
      x: mx,
      y: my,
      vx: Math.cos(tank.angle) * speed,
      vy: Math.sin(tank.angle) * speed,
      radius: cs * BULLET_RADIUS_RATIO,
      age: 0,
      ttl: BULLET_LIFETIME,
      bounces: 0,
    });
    tank.fireCooldown = FIRE_COOLDOWN;
    this.events.push({ type: 'shoot', x: mx, y: my, angle: tank.angle });
  }

  _updateGatling(tank, dt, cs, halfLen) {
    if (tank.gatlingSpinup > 0) {
      tank.gatlingSpinup -= dt;
      return;
    }
    tank.gatlingTimer -= dt;
    while (tank.gatlingTimer <= 0 && tank.gatlingRemaining > 0) {
      tank.gatlingTimer += GATLING_INTERVAL;
      tank.gatlingRemaining--;

      const spread = (Math.random() - 0.5) * 2 * GATLING_SPREAD;
      const ang = tank.angle + spread;
      const muzzleDist = halfLen * 0.92;
      const mx = tank.x + Math.cos(tank.angle) * muzzleDist;
      const my = tank.y + Math.sin(tank.angle) * muzzleDist;
      const speed = GATLING_SPEED * cs;

      this.bullets.push({
        id: this.nextEntityId++,
        kind: 'gatling',
        ownerId: tank.id,
        colorIdx: tank.colorIdx,
        x: mx,
        y: my,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        radius: cs * GATLING_BULLET_RADIUS_RATIO,
        age: 0,
        ttl: GATLING_LIFETIME,
        bounces: 0,
      });

      this.events.push({ type: 'shoot_gatling', x: mx, y: my, angle: ang });

      if (tank.gatlingRemaining <= 0) {
        tank.weapon = 'normal';
        tank.hudWeapon = 'normal';
      }
    }
  }

  _fireLaser(tank, mx, my, cs, halfLen) {
    const halfWid = cs * TANK_WIDTH_RATIO * 0.5;
    const maxDist = LASER_MAX_LENGTH_CELLS * cs;
    const rawPoints = traceLaserRay(mx, my, tank.angle, this.maze, LASER_MAX_BOUNCES, maxDist);

    // Check every segment against every alive tank!
    const finalPoints = [rawPoints[0]];
    const hitTankIds = new Map();

    for (let i = 0; i < rawPoints.length - 1; i++) {
      const p1 = rawPoints[i];
      const p2 = rawPoints[i + 1];
      finalPoints.push(p2);

      for (const target of this.tanks.values()) {
        if (!target.alive) continue;
        // Skip shooter on the very first outgoing segment so barrel tip doesn't self-hit immediately
        if (i === 0 && target.id === tank.id) continue;
        const hitT = segmentHitsTank(p1.x, p1.y, p2.x, p2.y, target, halfLen, halfWid, cs * 0.025);
        if (hitT !== null) {
          if (!hitTankIds.has(target.id)) hitTankIds.set(target.id, i);
        }
      }
    }

    this.lasers.push({
      id: this.nextEntityId++,
      ownerId: tank.id,
      colorIdx: tank.colorIdx,
      points: finalPoints,
      ttl: LASER_BEAM_DURATION,
      maxTtl: LASER_BEAM_DURATION,
    });

    this.events.push({
      type: 'shoot_laser',
      colorIdx: tank.colorIdx,
      points: finalPoints,
    });

    for (const [victimId, bounces] of hitTankIds) {
      this._killTank(victimId, tank.id, bounces);
    }
  }

  _detonateFragBomb(bomb, cs) {
    this.events.push({
      type: 'frag_explode',
      x: bomb.x,
      y: bomb.y,
      colorIdx: bomb.colorIdx,
    });

    const baseAngle = Math.random() * Math.PI * 2;
    const speed = FRAG_SHRAPNEL_SPEED * cs;
    for (let i = 0; i < FRAG_SHRAPNEL_COUNT; i++) {
      const ang = baseAngle + (i / FRAG_SHRAPNEL_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
      const spd = speed * (0.85 + Math.random() * 0.3);
      this.bullets.push({
        id: this.nextEntityId++,
        kind: 'shrapnel',
        ownerId: bomb.ownerId,
        colorIdx: bomb.colorIdx,
        x: bomb.x + Math.cos(ang) * cs * 0.05,
        y: bomb.y + Math.sin(ang) * cs * 0.05,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        radius: cs * FRAG_SHRAPNEL_RADIUS_RATIO,
        age: 0,
        ttl: FRAG_SHRAPNEL_LIFETIME * (0.85 + Math.random() * 0.3),
        bounces: 0,
      });
    }
  }

  _updatePowerups(dt, cs, halfLen, halfWid) {
    for (const p of this.powerups) {
      p.age += dt;
    }

    // Spawn new powerups periodically (only while round is actively fighting)
    if (this.roundEndTimer === null && this.powerups.length < POWERUP_MAX_COUNT) {
      this.powerupSpawnTimer -= dt;
      if (this.powerupSpawnTimer <= 0) {
        this.powerupSpawnTimer = this._randRange(POWERUP_SPAWN_MIN, POWERUP_SPAWN_MAX);
        this._spawnPowerup(cs);
      }
    }

    // Check tank pickup
    const pickupRadius = cs * POWERUP_SIZE_RATIO * 0.55;
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const pu = this.powerups[i];
      for (const tank of this.tanks.values()) {
        if (!tank.alive) continue;
        // In AZ v2.1, a tank can only pick up a power-up when it's holding normal cannon
        if (tank.weapon !== 'normal') continue;
        if (circleHitsTank(pu.x, pu.y, pickupRadius, tank, halfLen, halfWid)) {
          tank.weapon = pu.type;
          tank.hudWeapon = pu.type;
          tank.weaponLoaded = true;
          this.powerups.splice(i, 1);
          this.events.push({
            type: 'powerup_pickup',
            playerId: tank.id,
            powerupType: pu.type,
            x: pu.x,
            y: pu.y,
          });
          break;
        }
      }
    }
  }

  _spawnPowerup(cs) {
    const candidates = this.maze.openCells.filter((cell) => {
      // Not already occupied by another powerup
      for (const p of this.powerups) {
        if (Math.hypot(p.x - cell.x, p.y - cell.y) < cs * 0.6) return false;
      }
      // Not directly under a living tank
      for (const t of this.tanks.values()) {
        if (t.alive && Math.hypot(t.x - cell.x, t.y - cell.y) < cs * 0.85) return false;
      }
      return true;
    });

    if (candidates.length === 0) return;
    const cell = candidates[Math.floor(Math.random() * candidates.length)];
    const type = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
    // Slight offset within cell center + slight random tilt just like original AZ v2.1
    const jitter = cs * 0.14;
    const pu = {
      id: this.nextEntityId++,
      type,
      x: cell.x + (Math.random() - 0.5) * 2 * jitter,
      y: cell.y + (Math.random() - 0.5) * 2 * jitter,
      angle: (Math.random() - 0.5) * 0.9,
      age: 0,
    };
    this.powerups.push(pu);
    this.events.push({
      type: 'powerup_spawn',
      x: pu.x,
      y: pu.y,
      powerupType: pu.type,
    });
  }

  _updateBullets(dt, cs, halfLen, halfWid) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.age += dt;
      b.ttl -= dt;

      if (b.ttl <= 0) {
        this.bullets.splice(i, 1);
        if (b.kind === 'frag_bomb') {
          const owner = this.tanks.get(b.ownerId);
          if (owner && owner.activeFragId === b.id) owner.activeFragId = null;
          this._detonateFragBomb(b, cs);
        }
        continue;
      }

      const bounceRes = stepBulletWithBounce(b, this.maze, dt);
      if (bounceRes.bounced) {
        b.bounces++;
        if (b.kind === 'normal' || b.kind === 'frag_bomb') {
          this.events.push({ type: 'bounce', x: bounceRes.bounceX, y: bounceRes.bounceY });
        }
      }

      // Hit check against alive tanks
      let hit = false;
      for (const tank of this.tanks.values()) {
        if (!tank.alive) continue;
        // Brief grace against shooter (always 0.05s to avoid muzzle-flush wall-clip, or 0.14s before first bounce)
        if (
          b.kind !== 'shrapnel' &&
          tank.id === b.ownerId &&
          (b.age < 0.05 || (b.bounces === 0 && b.age < BULLET_SELF_GRACE))
        ) {
          continue;
        }
        if (circleHitsTank(b.x, b.y, b.radius, tank, halfLen, halfWid)) {
          hit = true;
          this.bullets.splice(i, 1);
          if (b.kind === 'frag_bomb') {
            const owner = this.tanks.get(b.ownerId);
            if (owner && owner.activeFragId === b.id) owner.activeFragId = null;
            this._killTank(tank.id, b.ownerId, b.bounces);
            this._detonateFragBomb(b, cs);
          } else {
            this._killTank(tank.id, b.ownerId, b.bounces);
          }
          break;
        }
      }
      if (hit) continue;
    }
  }

  _updateMissiles(dt, cs, halfLen, halfWid) {
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.age += dt;
      m.ttl -= dt;

      if (m.ttl <= 0) {
        this._expireMissile(i);
        continue;
      }

      // Compute shortest BFS path to closest alive tank once armed
      if (m.age >= MISSILE_ARM_DELAY) {
        m.repathTimer -= dt;
        if (m.repathTimer <= 0) {
          m.repathTimer = 0.16;
          this._updateMissilePath(m);
        }

        if (m.path && m.path.length > 0) {
          const targetTank = m.targetId ? this.tanks.get(m.targetId) : null;
          let aimX, aimY;
          if (m.path.length >= 2) {
            // Aim at center of next cell along BFS corridor (or cell+2 if lined up)
            const nextCell = m.path[1];
            aimX = (nextCell.c + 0.5) * cs;
            aimY = (nextCell.r + 0.5) * cs;
          } else if (targetTank && targetTank.alive) {
            aimX = targetTank.x;
            aimY = targetTank.y;
          }
          if (aimX !== undefined) {
            const desiredAngle = Math.atan2(aimY - m.y, aimX - m.x);
            const diff = angleDiff(m.angle, desiredAngle);
            const maxTurn = MISSILE_TURN_SPEED * dt;
            if (Math.abs(diff) <= maxTurn) m.angle = normalizeAngle(desiredAngle);
            else m.angle = normalizeAngle(m.angle + Math.sign(diff) * maxTurn);
          }
        }
      }

      // Move missile with wall bouncing if it clips a wall
      const proxy = {
        x: m.x,
        y: m.y,
        vx: Math.cos(m.angle) * m.speed,
        vy: Math.sin(m.angle) * m.speed,
        radius: cs * 0.065,
      };
      const bounceRes = stepBulletWithBounce(proxy, this.maze, dt);
      m.x = proxy.x;
      m.y = proxy.y;
      if (bounceRes.bounced) {
        m.angle = Math.atan2(proxy.vy, proxy.vx);
      }

      // Emit smoke puff event periodically for rich AZ missile trail
      m.smokeTimer -= dt;
      if (m.smokeTimer <= 0) {
        m.smokeTimer = 0.045;
        this.events.push({
          type: 'missile_smoke',
          x: m.x - Math.cos(m.angle) * cs * 0.12,
          y: m.y - Math.sin(m.angle) * cs * 0.12,
          colorIdx: m.colorIdx,
        });
      }

      // Hit detection against tanks
      for (const tank of this.tanks.values()) {
        if (!tank.alive) continue;
        if (tank.id === m.ownerId && m.age < MISSILE_SELF_ARM_DELAY) continue;
        if (circleHitsTank(m.x, m.y, cs * 0.08, tank, halfLen, halfWid)) {
          this._expireMissile(i);
          this._killTank(tank.id, m.ownerId);
          break;
        }
      }
    }
  }

  _updateMissilePath(m) {
    const startCell = worldToCell(this.maze, m.x, m.y);
    let bestPath = null;
    let bestTargetId = null;

    for (const tank of this.tanks.values()) {
      if (!tank.alive) continue;
      if (tank.id === m.ownerId && m.age < MISSILE_SELF_ARM_DELAY) continue;
      const goalCell = worldToCell(this.maze, tank.x, tank.y);
      const path = findCellPath(this.maze, startCell.r, startCell.c, goalCell.r, goalCell.c);
      if (path && (!bestPath || path.length < bestPath.length)) {
        bestPath = path;
        bestTargetId = tank.id;
      }
    }

    m.path = bestPath;
    m.targetId = bestTargetId;
  }

  _expireMissile(index) {
    const m = this.missiles[index];
    this.missiles.splice(index, 1);
    const owner = this.tanks.get(m.ownerId);
    if (owner && owner.activeMissileId === m.id) {
      owner.activeMissileId = null;
      if (owner.weapon === 'missile') {
        owner.weapon = 'normal';
        owner.weaponLoaded = true;
      }
    }
    this.events.push({ type: 'missile_explode', x: m.x, y: m.y, colorIdx: m.colorIdx });
  }

  _killTank(playerId, ownerId, bounces = 0) {
    const tank = this.tanks.get(playerId);
    if (!tank || !tank.alive) return;
    const shooter = this.players.find(p => p.id === ownerId);
    if (shooter) {
      if (playerId === ownerId) shooter.selfKills++;
      else {
        shooter.kills++;
        shooter.bestBounce = Math.max(shooter.bestBounce, bounces);
      }
    }
    tank.alive = false;
    tank.gatlingRemaining = 0;

    this.events.push({
      type: 'tank_explode',
      playerId: tank.id,
      colorIdx: tank.colorIdx,
      x: tank.x,
      y: tank.y,
      angle: tank.angle,
    });
  }

  _updateRoundLifecycle(dt) {
    const totalTanks = this.tanks.size;
    if (totalTanks < 2) return;

    let aliveTanks = [];
    for (const tank of this.tanks.values()) {
      if (tank.alive) aliveTanks.push(tank);
    }

    if (aliveTanks.length <= 1) {
      if (this.roundEndTimer === null) {
        this.roundEndTimer = ROUND_END_DELAY;
      } else {
        this.roundEndTimer -= dt;
        if (this.roundEndTimer <= 0) {
          for (const p of this.players) {
            p.streak = p.id === aliveTanks[0]?.id ? p.streak + 1 : 0;
            p.bestStreak = Math.max(p.bestStreak, p.streak);
          }
          if (aliveTanks.length === 1) {
            const winner = this.players.find((p) => p.id === aliveTanks[0].id);
            if (winner) {
              winner.score++;
              this.events.push({
                type: 'score',
                playerId: winner.id,
                colorIdx: winner.colorIdx,
                score: winner.score,
              });
            }
          } else {
            this.ties++;
            this.events.push({ type: 'round_tie' });
          }
          const { rounds, wins } = this.rules;
          if ((rounds && this.roundNumber >= rounds) || (wins && this.players.some(p => p.score >= wins))) {
            const high = Math.max(...this.players.map(p => p.score));
            const leaders = this.players.filter(p => p.score === high);
            this.matchOver = true;
            this.winnerId = leaders.length === 1 ? leaders[0].id : null;
            this.roundEndTimer = null;
            return;
          }
          this.startNewRound();
        }
      }
    }
  }

  // Predict nearby projectiles on copies, including rebounds. Only simulate
  // steering alternatives when the current position is actually threatened.
  _findDodge(tank) {
    const cs = this.maze.cellSize;
    const hl = cs * TANK_LENGTH_RATIO / 2, hw = cs * TANK_WIDTH_RATIO / 2;
    const { horizon } = this.botLevel;
    const step = 2 * DT;
    const threats = [];
    let incoming = false;
    for (const b of this.bullets) {
      if (Math.hypot(b.x - tank.x, b.y - tank.y) > cs * 0.45 + horizon * Math.hypot(b.vx, b.vy)) continue;
      const shot = { ...b };
      for (let k = 1; k * step <= Math.min(horizon, b.ttl); k++) {
        if (stepBulletWithBounce(shot, this.maze, step).bounced) shot.bounces++;
        if (b.ownerId === tank.id && b.kind !== 'shrapnel' &&
            b.age + k * step < (shot.bounces ? 0.05 : BULLET_SELF_GRACE)) continue;
        (threats[k] ??= []).push({ x: shot.x, y: shot.y, radius: shot.radius });
        if (circleHitsTank(shot.x, shot.y, shot.radius, tank, hl, hw)) incoming = true;
      }
    }
    if (!incoming) return null;
    let best = null, longest = 0;
    for (const forward of [true, false]) {
      for (const turn of [0, -1, 1]) {
        const pose = { x: tank.x, y: tank.y, angle: tank.angle };
        const distance = (forward ? TANK_FORWARD_SPEED : -TANK_REVERSE_SPEED) * cs * step;
        const move = { forward, backward: !forward, left: turn < 0, right: turn > 0 };
        let k = 1;
        for (; k < threats.length; k++) {
          pose.angle += turn * TANK_TURN_SPEED * step;
          pose.x += Math.cos(pose.angle) * distance;
          pose.y += Math.sin(pose.angle) * distance;
          resolveTankWalls(pose, this.maze, hl, hw);
          if (threats[k]?.some(b => circleHitsTank(b.x, b.y, b.radius, pose, hl, hw))) break;
        }
        if (k === threats.length) return move;
        if (k > longest) { longest = k; best = move; }
      }
    }
    return best;
  }

  // Commit to an exit until we reach it. Reversing keeps the gun trained
  // on the opponent down a corridor, while a side exit can break line of sight.
  _retreatInput(tank, target) {
    const { cellSize: cs, hWalls, vWalls } = this.maze;
    const bs = tank.botState;
    const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    if (!bs.retreat || dist(tank, bs.retreat) < cs * 0.13) {
      const { r, c } = worldToCell(this.maze, tank.x, tank.y);
      const exits = [];
      const add = (row, col) => exits.push({x: (col + 0.5) * cs, y: (row + 0.5) * cs});
      if (!hWalls[r][c]) add(r - 1, c);
      if (!hWalls[r + 1][c]) add(r + 1, c);
      if (!vWalls[r][c]) add(r, c - 1);
      if (!vWalls[r][c + 1]) add(r, c + 1);
      const gap = dist(tank, target);
      bs.retreat = exits.filter(p => dist(p, target) > gap + cs * 0.1)
        .sort((a, b) => dist(b, target) - dist(a, target))[0];
      if (!bs.retreat) {
        // A dead end still leaves some room to back away within this cell.
        const bearing = Math.atan2(target.y - tank.y, target.x - tank.x);
        const turn = angleDiff(tank.angle, bearing);
        return { backward: gap < cs && Math.abs(turn) < 0.5, left: turn < -0.1, right: turn > 0.1 };
      }
    }
    const heading = Math.atan2(bs.retreat.y - tank.y, bs.retreat.x - tank.x);
    const reverse = Math.abs(angleDiff(tank.angle, heading)) > Math.PI / 2;
    const diff = angleDiff(tank.angle, reverse ? heading + Math.PI : heading);
    const move = Math.abs(diff) < 0.35;
    return { forward: move && !reverse, backward: move && reverse, left: diff < -0.09, right: diff > 0.09 };
  }

  /**
   * Competent Maze Bot AI (navigates BFS paths, collects powerups, fires when aligned)
   */
  _computeBotInput(tank, dt) {
    const cs = this.maze.cellSize;
    const bs = tank.botState;
    bs.repathTimer -= dt;
    bs.shootCooldown -= dt;

    // Keep dodging during the four-second scoring window.
    bs.scanTimer -= dt;
    if (bs.scanTimer <= 0) {
      bs.scanTimer = this.botLevel.scan;
      bs.dodge = this._findDodge(tank);
    }
    if (bs.dodge) return bs.dodge;

    // Pick closest alive enemy
    let target = null;
    let bestDist = Infinity;
    for (const other of this.tanks.values()) {
      if (other.id === tank.id || !other.alive) continue;
      const d = Math.hypot(other.x - tank.x, other.y - tank.y);
      if (d < bestDist) {
        bestDist = d;
        target = other;
      }
    }

    const input = { forward: false, backward: false, left: false, right: false, firePressed: false };
    if (!target) return input;

    const canFire = this._canFire(tank);
    if (canFire && bs.retreat) {
      bs.retreat = null;
      bs.repathTimer = 0;
    }

    // Repath toward nearby powerup (if holding normal cannon) or enemy
    if (bs.repathTimer <= 0) {
      bs.repathTimer = 0.35;
      const myCell = worldToCell(this.maze, tank.x, tank.y);
      let goalX = target.x;
      let goalY = target.y;

      if (tank.weapon === 'normal' && this.powerups.length > 0) {
        let bestPu = null;
        let bestPuDist = cs * 3.5;
        for (const pu of this.powerups) {
          const d = Math.hypot(pu.x - tank.x, pu.y - tank.y);
          if (d < bestPuDist) { bestPuDist = d; bestPu = pu; }
        }
        if (bestPu) {
          goalX = bestPu.x;
          goalY = bestPu.y;
        }
      }

      const goalCell = worldToCell(this.maze, goalX, goalY);
      bs.path = findCellPath(this.maze, myCell.r, myCell.c, goalCell.r, goalCell.c);
    }

    let aimX = target.x;
    let aimY = target.y;
    // Don't wait for a bonus behind a nearby enemy, or stop at the
    // wrong side of a wall just because the target is physically close.
    let inSight = false;
    if (bestDist <= cs * 1.15) {
      const angle = Math.atan2(target.y - tank.y, target.x - tank.x);
      const end = traceLaserRay(tank.x, tank.y, angle, this.maze, 0, bestDist).at(-1);
      inSight = Math.hypot(end.x - target.x, end.y - target.y) < 1;
    }
    if (!canFire && (inSight || bs.retreat)) return this._retreatInput(tank, target);
    if (!inSight && bs.path && bs.path.length >= 2) {
      aimX = (bs.path[1].c + 0.5) * cs;
      aimY = (bs.path[1].r + 0.5) * cs;
    }

    const desiredAngle = Math.atan2(aimY - tank.y, aimX - tank.x);
    const diff = angleDiff(tank.angle, desiredAngle);
    if (diff < -0.1) input.left = true;
    else if (diff > 0.1) input.right = true;
    if (Math.abs(diff) < 0.85 && (!inSight || bestDist > cs * 0.9)) {
      input.forward = true;
    }

    // Check the shot from the actual muzzle, including level-specific reflections.
    if (bs.shootCooldown <= 0 && canFire) {
      const halfLen = cs * TANK_LENGTH_RATIO * 0.5;
      const halfWid = cs * TANK_WIDTH_RATIO * 0.5;
      const mx = tank.x + Math.cos(tank.angle) * (halfLen * 0.92);
      const my = tank.y + Math.sin(tank.angle) * (halfLen * 0.92);
      const pts = traceLaserRay(mx, my, tank.angle, this.maze, this.botLevel.bounces + (tank.weapon === 'laser' ? 2 : 0), cs * 5.5);

      let seesEnemy = false;
      let hitsSelf = false;
      for (let i = 0; i < pts.length - 1; i++) {
        if (i > 0 && segmentHitsTank(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, tank, halfLen, halfWid, 4) !== null) {
          hitsSelf = true;
          break;
        }
        if (segmentHitsTank(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, target, halfLen, halfWid, this.botLevel.aimPad) !== null) {
          seesEnemy = true;
          break;
        }
      }

      if ((seesEnemy && !hitsSelf) || (tank.weapon === 'missile' && tank.weaponLoaded && bestDist < cs * 5)) {
        input.firePressed = true;
        bs.shootCooldown = this.botLevel.reaction + Math.random() * 0.45;
      }
    }

    // Detonate frag bomb if close to enemy
    if (tank.activeFragId) {
      const bomb = this.bullets.find((b) => b.id === tank.activeFragId);
      if (bomb && Math.hypot(bomb.x - target.x, bomb.y - target.y) < cs * 1.15 && Math.hypot(bomb.x - tank.x, bomb.y - tank.y) > cs * 0.9) {
        input.firePressed = true;
      }
    }

    return input;
  }

  /**
   * Computes laser preview sightline points for any alive tank holding a laser
   */
  getLaserPreview(tank) {
    if (!this.maze || !tank.alive || tank.weapon !== 'laser') return null;
    const cs = this.maze.cellSize;
    const halfLen = cs * TANK_LENGTH_RATIO * 0.5;
    const mx = tank.x + Math.cos(tank.angle) * (halfLen + cs * 0.13);
    const my = tank.y + Math.sin(tank.angle) * (halfLen + cs * 0.13);
    return traceLaserRay(mx, my, tank.angle, this.maze, LASER_PREVIEW_BOUNCES, LASER_MAX_LENGTH_CELLS * 0.5 * cs);
  }

  serializeMaze() {
    if (!this.maze) return null;
    return {
      cols: this.maze.cols,
      rows: this.maze.rows,
      cellSize: this.maze.cellSize,
      width: this.maze.width,
      height: this.maze.height,
      wallThickness: this.maze.wallThickness,
      segments: this.maze.segments,
    };
  }

  getSnapshot() {
    return {
      roundNumber: this.roundNumber,
      rules: this.rules,
      matchOver: this.matchOver,
      winnerId: this.winnerId,
      ties: this.ties,
      roundEndTimer: this.roundEndTimer,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        colorIdx: p.colorIdx,
        score: p.score,
        kills: p.kills,
        selfKills: p.selfKills,
        bestBounce: p.bestBounce,
        bestStreak: p.bestStreak,
        isBot: p.isBot,
        connected: p.connected,
      })),
      tanks: Array.from(this.tanks.values()).map((t) => ({
        id: t.id,
        colorIdx: t.colorIdx,
        x: Math.round(t.x * 10) / 10,
        y: Math.round(t.y * 10) / 10,
        angle: Math.round(t.angle * 1000) / 1000,
        alive: t.alive,
        canFire: this._canFire(t),
        weapon: t.weapon,
        hudWeapon: t.hudWeapon,
        weaponLoaded: t.weaponLoaded,
        hasActiveFrag: !!t.activeFragId,
      })),
      bullets: this.bullets.map((b) => ({
        id: b.id,
        kind: b.kind,
        colorIdx: b.colorIdx,
        x: Math.round(b.x * 10) / 10,
        y: Math.round(b.y * 10) / 10,
        radius: Math.round(b.radius * 10) / 10,
        vx: Math.round(b.vx * 10) / 10,
        vy: Math.round(b.vy * 10) / 10,
        age: Math.round(b.age * 100) / 100,
      })),
      missiles: this.missiles.map((m) => ({
        id: m.id,
        colorIdx: m.colorIdx,
        x: Math.round(m.x * 10) / 10,
        y: Math.round(m.y * 10) / 10,
        angle: Math.round(m.angle * 1000) / 1000,
      })),
      powerups: this.powerups.map((p) => ({
        id: p.id,
        type: p.type,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        angle: Math.round(p.angle * 100) / 100,
        age: Math.round(p.age * 100) / 100,
      })),
      lasers: this.lasers.map((l) => ({
        id: l.id,
        colorIdx: l.colorIdx,
        points: l.points,
        alpha: Math.max(0, l.ttl / l.maxTtl),
      })),
    };
  }

  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  _randRange(min, max) {
    return min + Math.random() * (max - min);
  }
}
