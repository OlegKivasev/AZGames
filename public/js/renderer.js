import {
  COLORS,
  PLAYER_COLORS,
  WEAPON_META,
  TANK_LENGTH_RATIO,
  TANK_WIDTH_RATIO,
  POWERUP_SIZE_RATIO,
  LASER_PREVIEW_BOUNCES,
  LASER_MAX_LENGTH_CELLS,
  DARKNESS_VISION_CELLS,
  MAGNET_RADIUS_CELLS,
} from '/shared/constants.js';
import { traceLaserRay } from '/shared/physics.js';
import { computeTeleportTarget } from '/shared/maze.js';

export class AZRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewW = window.innerWidth;
    this.viewH = window.innerHeight;

    // Maze transform cache (for converting pointer screen coords <-> maze world coords)
    this.mazeRect = { x: 0, y: 0, w: 0, h: 0, scale: 1 };

    // Client-side particle systems
    this.smokePuffs = []; // { x, y, vx, vy, r, maxR, color, alpha, ttl, maxTtl }
    this.shards = []; // { x, y, vx, vy, rot, vrot, size, color, ttl, maxTtl, trailTimer }
    this.scorches = []; // { x, y, r }
    this.hudSparks = []; // { playerId, particles: [{ox, oy, vx, vy, r, color, ttl, maxTtl}] }
    this.floatingLabels = []; // { x, y, text, color, ttl, maxTtl }
    this.rings = []; // expanding shockwaves / teleport / shield / EMP rings
    this.specialBanner = null; // { name, desc, ttl, maxTtl }
    this.darkCanvas = document.createElement('canvas');
    this.darkCtx = this.darkCanvas.getContext('2d');
    this.animTime = 0;

    // Trailing hollow circle for Local 3P mouse crosshair
    this.trailMouseX = 0;
    this.trailMouseY = 0;

    // Static decorative circular maze lines for title backdrop
    this.titleMazeSeed = this._buildTitleMazeDecor();

    // Customizable visual style (strictly defaults to classic AZ v2.1)
    this.skin = {
      tanks: 'classic',    // 'classic' | 'hd'
      powerups: 'classic', // 'classic' | 'hd'
    };

    // High-resolution transparent PNG tank sprites (loaded on demand or ready for HD customization)
    this.tankMeta = {
      pivotNormX: 0.4446,
      pivotNormY: 0.5,
      hullLenFraction: 0.8787,
      hullWidFraction: 0.9822,
    };
    this.sprites = null;
    this.trails = new Map();

    this.resize();
  }

  setSkin(skin) {
    this.original = !!skin?.original;
    this.showTrail = !this.original && skin?.trail !== false;
    this.trails.clear();
    if (this.original) skin = null;
    this.skin = {
      tanks: skin?.tanks === 'hd' ? 'hd' : 'classic',
      powerups: skin?.powerups === 'hd' ? 'hd' : 'classic',
    };
    if (this.skin.tanks === 'hd' && !this.sprites) {
      this.sprites = this._loadTankSprites();
    }
  }

  _loadTankSprites() {
    const loadImg = (src) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      return img;
    };
    const colors = ['red', 'green', 'blue', 'yellow'];
    const sprites = { top: {}, hull: {}, hud: {}, hero: loadImg('/assets/tanks/hero_tank.png') };
    for (const c of colors) {
      sprites.top[c] = loadImg(`/assets/tanks/tank_top_${c}.png`);
      sprites.hull[c] = loadImg(`/assets/tanks/tank_hull_${c}.png`);
      sprites.hud[c] = loadImg(`/assets/tanks/hud_tank_${c}.png`);
    }
    return sprites;
  }

  _isReady(img) {
    return !!(img && img.complete && img.naturalWidth > 0);
  }

  resize() {
    const vv = window.visualViewport;
    const w = Math.max(1, Math.round(vv ? vv.width : window.innerWidth));
    const h = Math.max(1, Math.round(vv ? vv.height : window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.dpr = dpr;
    this.viewW = w;
    this.viewH = h;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  syncViewport() {
    const vv = window.visualViewport;
    const w = Math.max(1, Math.round(vv ? vv.width : window.innerWidth));
    const h = Math.max(1, Math.round(vv ? vv.height : window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w !== this.viewW || h !== this.viewH || dpr !== this.dpr) {
      this.resize();
    }
  }

  clearRoundVfx() {
    this.trails.clear();
    this.smokePuffs = [];
    this.shards = [];
    this.scorches = [];
    this.floatingLabels = [];
    this.rings = [];
    this.specialBanner = null;
  }

  screenToMaze(sx, sy) {
    const r = this.mazeRect;
    return {
      x: (sx - r.x) / (r.scale || 1),
      y: (sy - r.y) / (r.scale || 1),
    };
  }

  handleEvents(events, sound) {
    if (!events || events.length === 0) return;
    for (const ev of events) {
      switch (ev.type) {
        case 'round_start':
          this.clearRoundVfx();
          break;
        case 'shoot':
          sound?.playShoot();
          break;
        case 'bounce':
          sound?.playBounce();
          break;
        case 'shoot_gatling':
          sound?.playGatling();
          break;
        case 'shoot_laser':
          sound?.playLaser();
          break;
        case 'shoot_missile':
          sound?.playMissileLaunch();
          this._spawnSmokeBurst(ev.x, ev.y, 5, 'rgba(90,90,90,0.4)', 16);
          break;
        case 'shoot_frag':
          sound?.playFragLaunch();
          break;
        case 'powerup_spawn':
          sound?.playPowerupSpawn();
          this._spawnPurpleSpawnSmoke(ev.x, ev.y);
          break;
        case 'powerup_pickup':
          sound?.playPowerupPickup();
          if (this.skin.powerups === 'hd' || !WEAPON_META[ev.powerupType]?.classic) {
            this._spawnPickupLabel(ev.x, ev.y, ev.powerupType);
          }
          break;
        case 'wall_update':
          if (ev.destroyed) {
            sound?.playWallBreak();
            this._spawnWallDebris(ev.x, ev.y);
          } else {
            sound?.playBounce();
            this._spawnSmokeBurst(ev.x, ev.y, 4, '#8d7b6b', 16);
          }
          break;
        case 'shield_reflect':
          sound?.playShieldReflect();
          this.rings.push({ x: ev.x, y: ev.y, r: 8, maxR: 42, color: '#29b6f6', lineWidth: 4, ttl: 0.36, maxTtl: 0.36 });
          break;
        case 'mine_place':
          sound?.playMinePlace();
          break;
        case 'mine_explode':
          sound?.playExplosion(true);
          this.scorches.push({ x: ev.x, y: ev.y, r: 18 });
          this._spawnSmokeBurst(ev.x, ev.y, 12, '#333333', 36);
          this.rings.push({ x: ev.x, y: ev.y, r: 6, maxR: 44, color: '#ff5722', lineWidth: 4, ttl: 0.34, maxTtl: 0.34 });
          break;
        case 'shoot_wallbreaker':
          sound?.playFragLaunch();
          this._spawnSmokeBurst(ev.x, ev.y, 4, '#8d6e63', 14);
          break;
        case 'shoot_golden':
          sound?.playLaser();
          this._spawnSmokeBurst(ev.x, ev.y, 5, '#ffd54f', 16);
          break;
        case 'teleport':
          sound?.playTeleport();
          this.rings.push({ x: ev.fromX, y: ev.fromY, r: 22, maxR: 4, color: '#ab47bc', lineWidth: 3.5, ttl: 0.32, maxTtl: 0.32 });
          this.rings.push({ x: ev.toX, y: ev.toY, r: 4, maxR: 34, color: '#ce93d8', lineWidth: 4, ttl: 0.38, maxTtl: 0.38 });
          break;
        case 'magnet_activate':
          sound?.playMagnet();
          this.rings.push({ x: ev.x, y: ev.y, r: 8, maxR: 58, color: '#ec407a', lineWidth: 3, ttl: 0.42, maxTtl: 0.42 });
          break;
        case 'invis_activate':
          sound?.playInvis();
          this._spawnSmokeBurst(ev.x, ev.y, 6, 'rgba(120,144,156,0.5)', 18);
          break;
        case 'emp_pulse':
          sound?.playEmp();
          this.rings.push({ x: ev.x, y: ev.y, r: 10, maxR: ev.radius || 160, color: '#29b6f6', lineWidth: 5, ttl: 0.45, maxTtl: 0.45 });
          break;
        case 'hologram_spawn':
          sound?.playHologram();
          this.rings.push({ x: ev.x, y: ev.y, r: 4, maxR: 28, color: '#26a69a', lineWidth: 3, ttl: 0.3, maxTtl: 0.3 });
          break;
        case 'hologram_pop':
          sound?.playHologram();
          this._spawnSmokeBurst(ev.x, ev.y, 7, '#26a69a', 24);
          this.rings.push({ x: ev.x, y: ev.y, r: 6, maxR: 32, color: '#4dd0e1', lineWidth: 3, ttl: 0.28, maxTtl: 0.28 });
          break;
        case 'boost_dash':
          sound?.playBoost();
          this._spawnSmokeBurst(ev.x, ev.y, 7, '#ff9800', 22);
          break;
        case 'special_round':
          sound?.playSpecialRound();
          this.specialBanner = { name: ev.name, desc: ev.desc, ttl: 3.4, maxTtl: 3.4 };
          break;
        case 'roulette_swap':
          sound?.playPowerupPickup();
          break;
        case 'missile_smoke': {
          const pc = PLAYER_COLORS[ev.colorIdx % PLAYER_COLORS.length];
          this.smokePuffs.push({
            x: ev.x + (Math.random() - 0.5) * 3,
            y: ev.y + (Math.random() - 0.5) * 3,
            vx: (Math.random() - 0.5) * 14,
            vy: (Math.random() - 0.5) * 14,
            r: 4,
            maxR: 13 + Math.random() * 6,
            color: Math.random() < 0.25 ? pc.main : '#777777',
            alpha: 0.36,
            ttl: 0.55 + Math.random() * 0.25,
            maxTtl: 0.8,
          });
          break;
        }
        case 'missile_explode':
          sound?.playExplosion(false);
          this._spawnSmokeBurst(ev.x, ev.y, 9, '#333333', 28);
          break;
        case 'frag_explode':
          sound?.playExplosion(false);
          this._spawnSmokeBurst(ev.x, ev.y, 11, '#2a2a2a', 32);
          break;
        case 'tank_explode':
          sound?.playExplosion(true);
          this._spawnTankExplosion(ev.x, ev.y, ev.colorIdx);
          break;
        case 'score':
          sound?.playScore();
          this._spawnHudScoreSparks(ev.playerId);
          break;
        default:
          break;
      }
    }
  }

  _spawnPickupLabel(x, y, type) {
    const meta = WEAPON_META[type];
    const info = meta ? { text: meta.short, color: meta.color } : { text: 'БОНУС', color: '#333333' };
    this.floatingLabels.push({
      x,
      y: y - 10,
      text: info.text,
      color: info.color,
      ttl: 1.05,
      maxTtl: 1.05,
    });
  }

  _spawnWallDebris(x, y) {
    this._spawnSmokeBurst(x, y, 8, '#7a6c60', 26);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const spd = 55 + Math.random() * 90;
      this.shards.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 12,
        size: 4 + Math.random() * 4,
        color: i % 2 === 0 ? '#79675a' : '#555555',
        ttl: 0.55 + Math.random() * 0.25,
        maxTtl: 0.8,
        trailTimer: 0.08,
      });
    }
  }

  _spawnPurpleSpawnSmoke(x, y) {
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2 + Math.random() * 0.4;
      const dist = 4 + Math.random() * 10;
      this.smokePuffs.push({
        x: x + Math.cos(ang) * dist,
        y: y + Math.sin(ang) * dist,
        vx: Math.cos(ang) * (10 + Math.random() * 14),
        vy: Math.sin(ang) * (10 + Math.random() * 14),
        r: 7,
        maxR: 18 + Math.random() * 8,
        color: '#7a4b9c',
        alpha: 0.34,
        ttl: 0.65,
        maxTtl: 0.65,
      });
    }
  }

  _spawnSmokeBurst(x, y, count, color, spread) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * spread * 0.45;
      this.smokePuffs.push({
        x: x + Math.cos(ang) * dist,
        y: y + Math.sin(ang) * dist,
        vx: Math.cos(ang) * (12 + Math.random() * spread),
        vy: Math.sin(ang) * (12 + Math.random() * spread),
        r: 6 + Math.random() * 6,
        maxR: 18 + Math.random() * 16,
        color,
        alpha: 0.48,
        ttl: 0.75 + Math.random() * 0.4,
        maxTtl: 1.15,
      });
    }
  }

  _spawnTankExplosion(x, y, colorIdx) {
    const pc = PLAYER_COLORS[colorIdx % PLAYER_COLORS.length];
    this.scorches.push({ x, y, r: 16 });

    // Classic AZ overlapping dark grey/black smoke circles
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 8 + Math.random() * 34;
      this.smokePuffs.push({
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 14,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 9 + Math.random() * 7,
        maxR: 22 + Math.random() * 16,
        color: i % 3 === 0 ? '#111111' : '#3a3a3a',
        alpha: 0.55,
        ttl: 0.9 + Math.random() * 0.55,
        maxTtl: 1.45,
      });
    }

    // Tank-colored triangular hull shards flying outward with dotted smoke trails
    for (let i = 0; i < 9; i++) {
      const ang = (i / 9) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = 70 + Math.random() * 115;
      this.shards.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 14,
        size: 5 + Math.random() * 5,
        color: i % 3 === 0 ? '#222222' : pc.main,
        ttl: 0.75 + Math.random() * 0.35,
        maxTtl: 1.1,
        trailTimer: 0,
      });
    }
  }

  _spawnHudScoreSparks(playerId) {
    const particles = [];
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 25 + Math.random() * 75;
      particles.push({
        ox: (Math.random() - 0.5) * 10,
        oy: (Math.random() - 0.5) * 10,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: i < 5 ? 8 + Math.random() * 6 : 2.5 + Math.random() * 2,
        isSmoke: i < 5,
        color: i < 5 ? '#444444' : '#222222',
        ttl: 0.55 + Math.random() * 0.25,
        maxTtl: 0.8,
      });
    }
    this.hudSparks.push({ playerId, particles });
  }

  updateVfx(dt) {
    this.animTime += dt;
    if (this.specialBanner) {
      this.specialBanner.ttl -= dt;
      if (this.specialBanner.ttl <= 0) this.specialBanner = null;
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const rg = this.rings[i];
      rg.ttl -= dt;
      if (rg.ttl <= 0) this.rings.splice(i, 1);
    }
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const s = this.smokePuffs[i];
      s.ttl -= dt;
      if (s.ttl <= 0) {
        this.smokePuffs.splice(i, 1);
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= 0.94;
      s.vy *= 0.94;
      const p = 1 - s.ttl / s.maxTtl;
      s.curR = s.r + (s.maxR - s.r) * Math.min(1, p * 1.4);
    }

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const sh = this.shards[i];
      sh.ttl -= dt;
      if (sh.ttl <= 0) {
        this.shards.splice(i, 1);
        continue;
      }
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.vx *= 0.95;
      sh.vy *= 0.95;
      sh.rot += sh.vrot * dt;
      sh.trailTimer -= dt;
      if (sh.trailTimer <= 0) {
        sh.trailTimer = 0.04;
        this.smokePuffs.push({
          x: sh.x,
          y: sh.y,
          vx: 0,
          vy: 0,
          r: 2.2,
          maxR: 4.5,
          color: '#666666',
          alpha: 0.4,
          ttl: 0.35,
          maxTtl: 0.35,
        });
      }
    }

    for (let i = this.floatingLabels.length - 1; i >= 0; i--) {
      const fl = this.floatingLabels[i];
      fl.ttl -= dt;
      if (fl.ttl <= 0) {
        this.floatingLabels.splice(i, 1);
      } else {
        fl.y -= 26 * dt;
      }
    }

    for (let i = this.hudSparks.length - 1; i >= 0; i--) {
      const group = this.hudSparks[i];
      for (let j = group.particles.length - 1; j >= 0; j--) {
        const p = group.particles[j];
        p.ttl -= dt;
        if (p.ttl <= 0) {
          group.particles.splice(j, 1);
        } else {
          p.ox += p.vx * dt;
          p.oy += p.vy * dt;
          p.vx *= 0.93;
          p.vy *= 0.93;
        }
      }
      if (group.particles.length === 0) this.hudSparks.splice(i, 1);
    }
  }

  /**
   * Renders Title / Lobby backdrop (AZ v2.1 circular maze + bold tank silhouette)
   */
  renderTitleBackdrop(faded = false) {
    this.syncViewport();
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.fillStyle = COLORS.stageBg;
    ctx.fillRect(0, 0, this.viewW, this.viewH);

    const isShortLandscape = this.viewW > this.viewH && this.viewH <= 520;
    const cx = this.viewW * 0.5;
    const cy = this.viewH * (faded ? 0.45 : (isShortLandscape ? 0.28 : 0.38));
    const scale = Math.min(this.viewW / 820, this.viewH / (isShortLandscape ? 720 : 640), 1.25);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    if (faded) ctx.globalAlpha = 0.28;

    // Circular maze background graphic
    ctx.save();
    ctx.strokeStyle = '#dddddd';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -18, 170, 0, Math.PI * 2);
    ctx.clip();
    for (const seg of this.titleMazeSeed) {
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
    }
    ctx.restore();

    // Jagged dark ground mound
    ctx.fillStyle = '#111111';
    ctx.beginPath();
    ctx.moveTo(-310, 128);
    ctx.lineTo(-220, 102);
    ctx.lineTo(-140, 88);
    ctx.lineTo(-70, 74);
    ctx.lineTo(30, 82);
    ctx.lineTo(135, 76);
    ctx.lineTo(240, 102);
    ctx.lineTo(320, 134);
    ctx.lineTo(210, 152);
    ctx.lineTo(105, 138);
    ctx.lineTo(15, 162);
    ctx.lineTo(-95, 134);
    ctx.lineTo(-195, 148);
    ctx.closePath();
    ctx.fill();

    // Title Hero Tank (Classic AZ vector by default, or HD PNG when customized)
    if (this.skin.tanks === 'hd' && this.sprites && this._isReady(this.sprites.hero)) {
      const img = this.sprites.hero;
      const targetW = 350;
      const targetH = targetW * (img.naturalHeight / img.naturalWidth);
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, -targetW * 0.49, -targetH * 0.62, targetW, targetH);
      ctx.restore();
    } else {
      this._drawClassicHeroTank(ctx);
    }

    ctx.restore();
    ctx.restore();
  }

  _drawClassicHeroTank(ctx) {
    ctx.save();
    ctx.translate(-10, 10);
    ctx.fillStyle = '#111111';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';

    // Track silhouette
    ctx.beginPath();
    ctx.moveTo(-145, 74);
    ctx.lineTo(-162, 42);
    ctx.lineTo(-140, 14);
    ctx.lineTo(128, 10);
    ctx.lineTo(154, 34);
    ctx.lineTo(138, 74);
    ctx.closePath();
    ctx.fill();

    // Road wheels
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    for (let i = 0; i < 5; i++) {
      const wx = -112 + i * 54;
      ctx.beginPath();
      ctx.ellipse(wx, 50, 17, 15, -0.1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#555555';
      ctx.fill();
    }

    // Upper armored hull
    const hullGrad = ctx.createLinearGradient(0, -18, 0, 38);
    hullGrad.addColorStop(0, '#f0f0f0');
    hullGrad.addColorStop(0.55, '#999999');
    hullGrad.addColorStop(1, '#333333');
    ctx.fillStyle = hullGrad;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-148, 22);
    ctx.lineTo(-105, -14);
    ctx.lineTo(112, -16);
    ctx.lineTo(160, 16);
    ctx.lineTo(138, 34);
    ctx.lineTo(-132, 34);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Turret dome
    const turretGrad = ctx.createLinearGradient(-40, -90, 60, -10);
    turretGrad.addColorStop(0, '#ffffff');
    turretGrad.addColorStop(0.45, '#b8b8b8');
    turretGrad.addColorStop(1, '#3d3d3d');
    ctx.fillStyle = turretGrad;
    ctx.beginPath();
    ctx.moveTo(-88, -10);
    ctx.quadraticCurveTo(-78, -74, -8, -78);
    ctx.quadraticCurveTo(64, -76, 76, -12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Cannon barrel
    ctx.save();
    ctx.translate(42, -52);
    ctx.rotate(-0.26);
    const barGrad = ctx.createLinearGradient(0, -16, 0, 16);
    barGrad.addColorStop(0, '#ffffff');
    barGrad.addColorStop(0.5, '#999999');
    barGrad.addColorStop(1, '#222222');
    ctx.fillStyle = barGrad;
    ctx.beginPath();
    ctx.roundRect(0, -13, 130, 26, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#333333';
    ctx.beginPath();
    ctx.ellipse(130, 0, 8, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  /**
   * Renders the authentic AZ v2.1 Local 2P / 3P Ready Screen with 3D keycaps & mouse
   */
  renderLocalReadyScreen(modeCount, readyState) {
    this.renderTitleBackdrop(true);
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const cx = this.viewW * 0.5;
    const cy = this.viewH * 0.48;
    const scale = Math.min(this.viewW / (modeCount === 3 ? 860 : 620), this.viewH / 540, 1.15);

    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    const spacing = modeCount === 3 ? 250 : 250;
    const startX = modeCount === 3 ? -spacing : -spacing * 0.5;

    // Player 1: ESDF + Q (Red when ready)
    this._drawKeyCluster(ctx, startX, 0, {
      title: 'Player 1',
      prompt: readyState[0] ? 'READY!' : 'Press Q',
      keys: { up: 'E', left: 'S', down: 'D', right: 'F', fire: 'Q' },
      active: readyState[0],
      color: PLAYER_COLORS[0],
    });

    // Player 2: Arrows + M (Green when ready)
    this._drawKeyCluster(ctx, startX + spacing, 0, {
      title: 'Player 2',
      prompt: readyState[1] ? 'READY!' : 'Press M',
      keys: { up: '▲', left: '◄', down: '▼', right: '►', fire: 'M' },
      active: readyState[1],
      color: PLAYER_COLORS[1],
    });

    // Player 3: Blue Mouse (if 3P)
    if (modeCount === 3) {
      this._drawMouseCluster(ctx, startX + spacing * 2, 0, {
        title: 'Player 3',
        prompt: readyState[2] ? 'READY!' : 'Press left',
        active: readyState[2],
        color: PLAYER_COLORS[2],
      });
    }

    ctx.restore();
  }

  _drawKeyCluster(ctx, x, y, opts) {
    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = '#111111';
    ctx.font = 'bold 20px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(opts.title, 0, -68);

    const fillMain = opts.active ? opts.color.main : '#c8c8c8';
    const fillSide = opts.active ? opts.color.dark : '#7a7a7a';

    // Fire keycap on the left
    this._drawKeycap(ctx, -78, -8, 32, 32, opts.keys.fire, fillMain, fillSide);
    // Movement cluster
    this._drawKeycap(ctx, 8, -26, 36, 32, opts.keys.up, fillMain, fillSide);
    this._drawKeycap(ctx, -28, 12, 36, 32, opts.keys.left, fillMain, fillSide);
    this._drawKeycap(ctx, 10, 12, 36, 32, opts.keys.down, fillMain, fillSide);
    this._drawKeycap(ctx, 48, 12, 36, 32, opts.keys.right, fillMain, fillSide);

    ctx.fillStyle = opts.active ? opts.color.dark : '#111111';
    ctx.font = 'bold 19px "Segoe UI", Arial, sans-serif';
    ctx.fillText(opts.prompt, 0, 78);

    ctx.restore();
  }

  _drawKeycap(ctx, x, y, w, h, label, topColor, sideColor) {
    ctx.save();
    ctx.translate(x, y);
    // 3D base
    ctx.fillStyle = sideColor;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2 + 5, w, h, 5);
    ctx.fill();
    ctx.stroke();

    // Top face
    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h - 3, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111111';
    ctx.font = 'bold 15px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, -1);
    ctx.restore();
  }

  _drawMouseCluster(ctx, x, y, opts) {
    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = '#111111';
    ctx.font = 'bold 20px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(opts.title, 0, -68);

    const fillMain = opts.active ? opts.color.main : '#b8b8b8';
    const fillDark = opts.active ? opts.color.dark : '#7a7a7a';

    // Mouse cord
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-42, 4);
    ctx.bezierCurveTo(-68, 22, -78, -14, -104, 16);
    ctx.stroke();

    // Mouse body
    ctx.fillStyle = fillMain;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.ellipse(8, 2, 50, 29, -0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Left mouse button highlighted
    ctx.fillStyle = fillDark;
    ctx.beginPath();
    ctx.ellipse(-18, -11, 18, 10, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = opts.active ? opts.color.dark : '#111111';
    ctx.font = 'bold 19px "Segoe UI", Arial, sans-serif';
    ctx.fillText(opts.prompt, 0, 78);

    ctx.restore();
  }

  /**
   * Renders the full active AZ v2.1 gameplay frame: Maze, Power-ups, Tanks, Projectiles, VFX, HUD, Crosshair & Mobile Joystick
   */
  renderGame(maze, snapshot, opts = {}) {
    this.syncViewport();
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Pure white outer stage (exact AZ v2.1)
    ctx.fillStyle = COLORS.stageBg;
    ctx.fillRect(0, 0, this.viewW, this.viewH);

    if (!maze || !snapshot) {
      ctx.restore();
      return;
    }

    const isMobile = !!opts.isMobile;
    const isPortrait = this.viewH > this.viewW;
    const isCompactLandscape = isMobile && !isPortrait && this.viewH <= 540;

    // Read safe-area insets for iPhone notch / Dynamic Island in landscape
    const rootStyle = getComputedStyle(document.documentElement);
    const safeLeft = parseFloat(rootStyle.getPropertyValue('--sal')) || 0;
    const safeRight = parseFloat(rootStyle.getPropertyValue('--sar')) || 0;
    const safeTop = parseFloat(rootStyle.getPropertyValue('--sat')) || 0;
    const safeBottom = parseFloat(rootStyle.getPropertyValue('--sab')) || 0;

    let topPad, bottomPad, leftPad, rightPad;
    if (isCompactLandscape) {
      // Full vertical height for the maze! Move HUD into left sidebar and Fire/Room controls into right sidebar
      topPad = Math.max(8, safeTop + 4);
      bottomPad = Math.max(8, safeBottom + 4);
      leftPad = Math.round(safeLeft + 108);
      rightPad = Math.round(safeRight + 98);
    } else if (isMobile && isPortrait) {
      // Maximize width edge-to-edge in portrait, keep clean space for HUD + thumb zone below
      topPad = Math.max(44, safeTop + 40);
      bottomPad = Math.max(150, Math.round(this.viewH * 0.21)) + safeBottom;
      leftPad = Math.max(6, safeLeft + 4);
      rightPad = Math.max(6, safeRight + 4);
    } else {
      topPad = 48;
      bottomPad = isMobile ? 84 : 112;
      leftPad = 24;
      rightPad = 24;
    }

    if (!isCompactLandscape && this.viewW <= 640 && !this.original) topPad = Math.max(topPad, safeTop + 78);
    const availW = Math.max(120, this.viewW - leftPad - rightPad);
    const availH = Math.max(100, this.viewH - topPad - bottomPad);

    const scale = Math.min(availW / maze.width, availH / maze.height);
    const drawW = maze.width * scale;
    const drawH = maze.height * scale;
    const offsetX = Math.round(leftPad + (availW - drawW) * 0.5);
    const offsetY = isMobile && isPortrait
      ? Math.round(topPad + Math.min(20, (availH - drawH) * 0.2))
      : Math.round(topPad + (availH - drawH) * 0.5);

    this.mazeRect = { x: offsetX, y: offsetY, w: drawW, h: drawH, scale };

    // === MAZE WORLD SPACE ===
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    // Maze floor
    ctx.fillStyle = COLORS.mazeFloor;
    ctx.fillRect(0, 0, maze.width, maze.height);

    // Floor scorches from destroyed tanks
    for (const sc of this.scorches) {
      ctx.save();
      const grad = ctx.createRadialGradient(sc.x, sc.y, 1, sc.x, sc.y, sc.r);
      grad.addColorStop(0, 'rgba(30,30,30,0.38)');
      grad.addColorStop(1, 'rgba(30,30,30,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, sc.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Power-up cubes (classic size 0.32 vs slightly larger 0.37 for detailed HD icons)
    const puSize = maze.cellSize * (this.skin.powerups === 'hd' ? POWERUP_SIZE_RATIO : 0.32);
    for (const pu of snapshot.powerups) {
      if (this.skin.powerups === 'hd' || pu.isGolden) {
        this._drawHdPowerupCube(ctx, pu, pu.isGolden ? maze.cellSize * 0.42 : puSize);
      } else {
        this._drawClassicPowerupCube(ctx, pu, puSize);
      }
    }

    // Planted Mines on the maze floor (AZ-19)
    if (snapshot.mines && snapshot.mines.length > 0) {
      for (const mine of snapshot.mines) {
        this._drawMine(ctx, mine, maze.cellSize, opts.localPlayerId);
      }
    }

    const tankScale = snapshot.tankScale || 1;
    const tankLen = maze.cellSize * TANK_LENGTH_RATIO * tankScale;
    const tankWid = maze.cellSize * TANK_WIDTH_RATIO * tankScale;

    // Teleport destination reticle for tanks holding Teleport (AZ-58)
    for (const tank of snapshot.tanks) {
      if (!tank.alive || tank.weapon !== 'teleport') continue;
      if (opts.localPlayerId && tank.id !== opts.localPlayerId) continue;
      const dest = computeTeleportTarget(maze, tank.x, tank.y, tank.angle);
      this._drawTeleportPreview(ctx, tank, dest, maze.cellSize);
    }

    // Laser aiming sightlines (continuous thin dashed line in tank color, 2 bounces)
    for (const tank of snapshot.tanks) {
      if (tank.alive && tank.weapon === 'laser') {
        if (tank.invis && opts.localPlayerId && tank.id !== opts.localPlayerId) continue;
        const halfLen = tankLen * 0.5;
        const mx = tank.x + Math.cos(tank.angle) * (halfLen + maze.cellSize * 0.13);
        const my = tank.y + Math.sin(tank.angle) * (halfLen + maze.cellSize * 0.13);
        const pts = traceLaserRay(
          mx,
          my,
          tank.angle,
          maze,
          LASER_PREVIEW_BOUNCES,
          LASER_MAX_LENGTH_CELLS * 0.5 * maze.cellSize
        );
        this._drawLaserSight(ctx, pts, PLAYER_COLORS[tank.colorIdx % PLAYER_COLORS.length].main);
      }
    }

    // Fired active Laser beams (instant blazing tank-colored beam across 7-8 bounces)
    for (const beam of snapshot.lasers) {
      this._drawLaserBeam(ctx, beam);
    }

    // Smoke puffs (purple spawn clouds, missile exhaust, explosion smoke)
    for (const s of this.smokePuffs) {
      const a = Math.max(0, (s.ttl / s.maxTtl) * s.alpha);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.curR || s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Hologram decoy tanks (AZ-62)
    if (snapshot.holograms && snapshot.holograms.length > 0) {
      for (const h of snapshot.holograms) {
        this._drawHologramTank(ctx, h, tankLen, tankWid, opts.localPlayerId);
      }
    }

    // Top-down tanks (with invisibility, shield, magnet, EMP, boost effects)
    for (const tank of snapshot.tanks) {
      if (!tank.alive) continue;
      let alpha = 1;
      if (tank.invis) {
        if (opts.localPlayerId) {
          if (tank.id !== opts.localPlayerId) continue; // Fully invisible to enemies in solo/online!
          alpha = 0.28; // Ghostly translucent outline for owner
        } else {
          alpha = 0.09; // Ultra-faint shimmer in shared-screen hotseat
        }
      }
      ctx.save();
      ctx.globalAlpha = alpha;
      this._drawTopDownTank(ctx, tank, tankLen, tankWid);
      ctx.restore();
      this._drawTankStatusAuras(ctx, tank, tankLen, tankWid, maze.cellSize, alpha);
    }

    // Bullets (normal, gatling, frag_bomb, shrapnel triangles, wallbreaker, golden)
    if (this.showTrail) this._drawTrails(ctx, snapshot.bullets, opts);
    const isRicochetNightmare = snapshot.specialRound?.id === 'ricochet_nightmare';
    for (const b of snapshot.bullets) {
      this._drawBullet(ctx, b, isRicochetNightmare);
    }

    // Homing Missiles
    for (const m of snapshot.missiles) {
      this._drawHomingMissile(ctx, m, maze.cellSize);
    }

    // Expanding shockwave rings (Shield reflect, EMP, Teleport, Mine blast, Magnet)
    for (const rg of this.rings) {
      const p = 1 - rg.ttl / rg.maxTtl;
      const curR = rg.r + (rg.maxR - rg.r) * p;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p);
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = rg.lineWidth * (1 - p * 0.45);
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, Math.max(1, curR), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Flying hull shards from explosions
    for (const sh of this.shards) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, sh.ttl / sh.maxTtl);
      ctx.translate(sh.x, sh.y);
      ctx.rotate(sh.rot);
      ctx.fillStyle = sh.color;
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sh.size, 0);
      ctx.lineTo(-sh.size * 0.7, -sh.size * 0.65);
      ctx.lineTo(-sh.size * 0.4, sh.size * 0.75);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Maze walls: solid (#4D4D4D) and destructible cracked brick sections (AZ-21)
    ctx.strokeStyle = COLORS.mazeWall;
    ctx.lineWidth = maze.wallThickness;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const seg of maze.segments) {
      if (seg.destructible) continue;
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
    }
    ctx.stroke();

    // Render destructible weak walls with masonry tone & progressive damage cracks
    for (const seg of maze.segments) {
      if (!seg.destructible) continue;
      this._drawDestructibleWall(ctx, seg, maze.wallThickness);
    }

    // Darkness Special Round (AZ-23): radial fog-of-war around local player's tank
    if (snapshot.specialRound?.id === 'darkness') {
      this._drawDarknessMask(ctx, maze, snapshot, opts.localPlayerId);
    }

    // Floating pickup labels above maze walls for crisp readability
    for (const fl of this.floatingLabels) {
      const a = Math.min(1, (fl.ttl / fl.maxTtl) * 1.4);
      ctx.save();
      ctx.globalAlpha = Math.max(0, a);
      ctx.font = `900 ${Math.max(11, Math.round(maze.cellSize * 0.19))}px "Segoe UI", Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeText(fl.text, fl.x, fl.y);
      ctx.fillStyle = fl.color;
      ctx.fillText(fl.text, fl.x, fl.y);
      ctx.restore();
    }

    // Signature AZ v2.1 outer thin black border frame with thin white gap
    const gap = maze.wallThickness * 0.5 + Math.max(2.2, 2.5 / scale);
    ctx.strokeStyle = COLORS.mazeOuterBorder;
    ctx.lineWidth = Math.max(1.2, 1.4 / scale);
    ctx.strokeRect(-gap, -gap, maze.width + gap * 2, maze.height + gap * 2);

    ctx.restore(); // end maze world space

    // Special Round Announcement Banner (AZ-22..30)
    if (this.specialBanner) {
      this._drawSpecialBanner(ctx, this.specialBanner);
    }

    // === HUD (Left vertical sidebar in mobile landscape; classic bottom bar otherwise) ===
    if (isCompactLandscape) {
      this._drawLeftSidebarHud(ctx, snapshot, safeLeft + 6, leftPad - safeLeft - 12, opts);
    } else {
      const hudY = Math.min(this.viewH - 42, offsetY + drawH + (isMobile && isPortrait ? 38 : 48));
      this._drawBottomHud(ctx, snapshot, hudY, {
        ...opts,
        isCompactLandscape: false,
        hudAreaLeft: leftPad,
        hudAreaWidth: availW,
      });
    }

    // === LOCAL 3P MOUSE CROSSHAIR (+ and trailing o) ===
    if (opts.mouseCrosshair && opts.mouseCrosshair.visible) {
      const mx = opts.mouseCrosshair.x;
      const my = opts.mouseCrosshair.y;
      this.trailMouseX += (mx - this.trailMouseX) * 0.24;
      this.trailMouseY += (my - this.trailMouseY) * 0.24;

      ctx.save();
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1.4;
      // Thin + crosshair
      ctx.beginPath();
      ctx.moveTo(mx - 10, my);
      ctx.lineTo(mx + 10, my);
      ctx.moveTo(mx, my - 10);
      ctx.lineTo(mx, my + 10);
      ctx.stroke();

      // Trailing hollow o circle
      ctx.beginPath();
      ctx.arc(this.trailMouseX, this.trailMouseY, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // === MOBILE FLOATING JOYSTICK VISUAL ===
    if (opts.touchJoystick && opts.touchJoystick.active) {
      this._drawTouchJoystick(ctx, opts.touchJoystick, opts.myColorIdx || 0);
    }

    ctx.restore();
  }

  _drawClassicPowerupCube(ctx, pu, size) {
    let pop = 1;
    if (pu.age < 0.25) {
      const t = pu.age / 0.25;
      pop = t < 0.7 ? (t / 0.7) * 1.15 : 1.15 - ((t - 0.7) / 0.3) * 0.15;
    }

    ctx.save();
    ctx.translate(pu.x, pu.y);
    ctx.rotate(pu.angle);
    ctx.scale(pop, pop);

    const h = size * 0.5;
    ctx.fillStyle = COLORS.powerupOuter;
    ctx.fillRect(-h, -h, size, size);
    const b1 = size * 0.08;
    ctx.fillStyle = COLORS.powerupMid;
    ctx.fillRect(-h + b1, -h + b1, size - b1 * 2, size - b1 * 2);
    const b2 = size * 0.18;
    ctx.fillStyle = COLORS.powerupInner;
    ctx.fillRect(-h + b2, -h + b2, size - b2 * 2, size - b2 * 2);

    ctx.fillStyle = COLORS.powerupIcon;
    ctx.strokeStyle = COLORS.powerupIcon;

    if (pu.type === 'missile') {
      const s = size * 0.28;
      ctx.beginPath();
      ctx.moveTo(0, -s * 1.1);
      ctx.lineTo(s * 0.36, -s * 0.15);
      ctx.lineTo(s * 0.72, s * 0.85);
      ctx.lineTo(s * 0.24, s * 0.65);
      ctx.lineTo(0, s * 0.92);
      ctx.lineTo(-s * 0.24, s * 0.65);
      ctx.lineTo(-s * 0.72, s * 0.85);
      ctx.lineTo(-s * 0.36, -s * 0.15);
      ctx.closePath();
      ctx.fill();
    } else if (pu.type === 'gatling') {
      const ringR = size * 0.18;
      const dotR = size * 0.055;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * ringR, Math.sin(a) * ringR, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (pu.type === 'laser') {
      const s = size * 0.26;
      ctx.lineWidth = Math.max(1.8, size * 0.09);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      ctx.moveTo(-s * 0.45, -s * 0.95);
      ctx.lineTo(s * 0.48, -s * 0.18);
      ctx.lineTo(-s * 0.38, s * 0.22);
      ctx.lineTo(s * 0.45, s * 0.95);
      ctx.stroke();
    } else if (pu.type === 'frag') {
      const outerR = size * 0.32;
      const innerR = size * 0.11;
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
        const r = i % 2 === 0 ? outerR : innerR;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      this._drawArcadeCrateIcon(ctx, pu.type, size * 0.28, false);
    }

    ctx.restore();
  }

  _drawArcadeCrateIcon(ctx, type, s, isHd) {
    const color = isHd ? (WEAPON_META[type]?.color || '#ffffff') : COLORS.powerupIcon;
    const stroke = isHd ? '#ffffff' : COLORS.powerupIcon;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = stroke;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (type === 'shield') {
      // Shield crest
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.98);
      ctx.lineTo(s * 0.78, -s * 0.56);
      ctx.lineTo(s * 0.68, s * 0.28);
      ctx.quadraticCurveTo(0, s * 0.96, 0, s * 0.98);
      ctx.quadraticCurveTo(0, s * 0.96, -s * 0.68, s * 0.28);
      ctx.lineTo(-s * 0.78, -s * 0.56);
      ctx.closePath();
      ctx.fill();
      if (isHd) {
        ctx.lineWidth = Math.max(1.2, s * 0.14);
        ctx.stroke();
      }
    } else if (type === 'mine') {
      // Spiked naval/land mine
      ctx.lineWidth = Math.max(1.5, s * 0.18);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * s * 0.9, Math.sin(a) * s * 0.9);
        ctx.stroke();
      }
      ctx.fillStyle = isHd ? '#37474f' : COLORS.powerupIcon;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.54, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isHd ? '#ff3d00' : COLORS.powerupInner;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'wallbreaker') {
      // Cracked brick wall + breaking wedge
      ctx.fillStyle = isHd ? '#a1887f' : COLORS.powerupIcon;
      ctx.fillRect(-s * 0.85, -s * 0.62, s * 0.72, s * 0.52);
      ctx.fillRect(s * 0.12, -s * 0.62, s * 0.72, s * 0.52);
      ctx.fillRect(-s * 0.55, s * 0.08, s * 0.72, s * 0.52);
      ctx.fillRect(s * 0.32, s * 0.08, s * 0.52, s * 0.52);
      ctx.strokeStyle = isHd ? '#ffab40' : COLORS.powerupInner;
      ctx.lineWidth = Math.max(1.8, s * 0.22);
      ctx.beginPath();
      ctx.moveTo(-s * 0.15, -s * 0.85);
      ctx.lineTo(s * 0.12, 0);
      ctx.lineTo(-s * 0.18, s * 0.85);
      ctx.stroke();
    } else if (type === 'teleport') {
      // Twin concentric warp portal rings + star
      ctx.strokeStyle = isHd ? '#ce93d8' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(1.5, s * 0.17);
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.82, 0.2, Math.PI * 1.55);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.45, Math.PI, Math.PI * 2.5);
      ctx.stroke();
      ctx.fillStyle = isHd ? '#ffffff' : COLORS.powerupIcon;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.18, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'magnet') {
      // U-shaped horseshoe magnet
      ctx.strokeStyle = isHd ? '#f06292' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(2.2, s * 0.34);
      ctx.beginPath();
      ctx.arc(0, -s * 0.1, s * 0.55, 0, Math.PI, false);
      ctx.moveTo(-s * 0.55, -s * 0.1);
      ctx.lineTo(-s * 0.55, -s * 0.72);
      ctx.moveTo(s * 0.55, -s * 0.1);
      ctx.lineTo(s * 0.55, -s * 0.72);
      ctx.stroke();
      if (isHd) {
        ctx.fillStyle = '#e0e0e0';
        ctx.fillRect(-s * 0.72, -s * 0.85, s * 0.34, s * 0.24);
        ctx.fillRect(s * 0.38, -s * 0.85, s * 0.34, s * 0.24);
      }
    } else if (type === 'invis') {
      // Ghost / Stealth eye silhouette
      ctx.strokeStyle = isHd ? '#b0bec5' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(1.5, s * 0.18);
      ctx.setLineDash([s * 0.28, s * 0.18]);
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.72, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(-s * 0.65, -s * 0.65);
      ctx.lineTo(s * 0.65, s * 0.65);
      ctx.stroke();
    } else if (type === 'emp') {
      // Electric shockwave bolt inside concentric arc
      ctx.strokeStyle = isHd ? '#4fc3f7' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(1.4, s * 0.15);
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.82, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isHd ? '#fff176' : COLORS.powerupIcon;
      ctx.beginPath();
      ctx.moveTo(s * 0.15, -s * 0.65);
      ctx.lineTo(-s * 0.35, s * 0.05);
      ctx.lineTo(s * 0.05, s * 0.05);
      ctx.lineTo(-s * 0.15, s * 0.65);
      ctx.lineTo(s * 0.38, -s * 0.08);
      ctx.lineTo(-s * 0.02, -s * 0.08);
      ctx.closePath();
      ctx.fill();
    } else if (type === 'hologram') {
      // Twin offset silhouette squares (decoy copy)
      ctx.strokeStyle = isHd ? '#4db6ac' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(1.5, s * 0.16);
      ctx.strokeRect(-s * 0.78, -s * 0.58, s * 0.9, s * 0.9);
      ctx.fillStyle = isHd ? 'rgba(77, 182, 172, 0.75)' : COLORS.powerupIcon;
      ctx.fillRect(-s * 0.12, -s * 0.12, s * 0.9, s * 0.9);
    } else if (type === 'boost') {
      // Double forward speed chevrons >>
      ctx.strokeStyle = isHd ? '#ffb74d' : COLORS.powerupIcon;
      ctx.lineWidth = Math.max(2.0, s * 0.24);
      for (const ox of [-s * 0.36, s * 0.2]) {
        ctx.beginPath();
        ctx.moveTo(ox - s * 0.28, -s * 0.58);
        ctx.lineTo(ox + s * 0.28, 0);
        ctx.lineTo(ox - s * 0.28, s * 0.58);
        ctx.stroke();
      }
    } else if (type === 'golden') {
      // Gleaming 5-point golden star
      ctx.fillStyle = '#ffd54f';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.2, s * 0.12);
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        const r = i % 2 === 0 ? s * 0.95 : s * 0.42;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHdPowerupCube(ctx, pu, size) {
    // Pop-in animation on newly spawned cube + subtle idle pulse
    let pop = 1;
    if (pu.age < 0.25) {
      const t = pu.age / 0.25;
      pop = t < 0.7 ? (t / 0.7) * 1.15 : 1.15 - ((t - 0.7) / 0.3) * 0.15;
    } else {
      pop = 1 + Math.sin(pu.age * 3.2 + pu.id) * 0.025;
    }

    const theme = {
      missile:     { accent: '#ff3b30', glow: 'rgba(255, 59, 48, 0.28)', bgTop: '#2a2226', bgBot: '#191417' },
      gatling:     { accent: '#ffb300', glow: 'rgba(255, 179, 0, 0.28)', bgTop: '#2b271e', bgBot: '#1a1711' },
      laser:       { accent: '#00e5ff', glow: 'rgba(0, 229, 255, 0.30)', bgTop: '#192930', bgBot: '#101b21' },
      frag:        { accent: '#ff6d00', glow: 'rgba(255, 109, 0, 0.28)', bgTop: '#2c221c', bgBot: '#1b1410' },
      shield:      { accent: '#29b6f6', glow: 'rgba(41, 182, 246, 0.32)', bgTop: '#162736', bgBot: '#0e1a24' },
      mine:        { accent: '#ff7043', glow: 'rgba(255, 112, 67, 0.28)', bgTop: '#262b2e', bgBot: '#171b1e' },
      wallbreaker: { accent: '#ffab40', glow: 'rgba(255, 171, 64, 0.30)', bgTop: '#30251e', bgBot: '#1d1612' },
      teleport:    { accent: '#ce93d8', glow: 'rgba(206, 147, 216, 0.32)', bgTop: '#2a1c33', bgBot: '#191021' },
      magnet:      { accent: '#f06292', glow: 'rgba(240, 98, 146, 0.30)', bgTop: '#331a26', bgBot: '#1f1017' },
      invis:       { accent: '#b0bec5', glow: 'rgba(176, 190, 197, 0.28)', bgTop: '#242a2e', bgBot: '#15191c' },
      emp:         { accent: '#4fc3f7', glow: 'rgba(79, 195, 247, 0.35)', bgTop: '#152936', bgBot: '#0d1a24' },
      hologram:    { accent: '#4db6ac', glow: 'rgba(77, 182, 172, 0.32)', bgTop: '#162d2b', bgBot: '#0e1d1c' },
      boost:       { accent: '#ff9800', glow: 'rgba(255, 152, 0, 0.32)', bgTop: '#332414', bgBot: '#1f150b' },
      golden:      { accent: '#ffd54f', glow: 'rgba(255, 213, 79, 0.5)', bgTop: '#4a3808', bgBot: '#291e04' },
    }[pu.type] || { accent: '#cccccc', glow: 'rgba(0,0,0,0.15)', bgTop: '#2a2e33', bgBot: '#1a1d21' };

    const h = size * 0.5;
    const r = Math.max(3, size * 0.16);

    ctx.save();
    ctx.translate(pu.x, pu.y);
    // Keep crate slightly tilted for authentic AZ character, but subtle enough so icons read effortlessly
    ctx.rotate(pu.angle * 0.35);
    ctx.scale(pop, pop);

    // Soft ground drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.beginPath();
    ctx.roundRect(-h + 1.5, -h + 2.5, size, size, r);
    ctx.fill();

    // Metallic 3D beveled outer casing
    const frameGrad = ctx.createLinearGradient(-h, -h, h, h);
    frameGrad.addColorStop(0, '#dde2e8');
    frameGrad.addColorStop(0.5, '#9ea6b0');
    frameGrad.addColorStop(1, '#5d646d');
    ctx.fillStyle = frameGrad;
    ctx.strokeStyle = '#1d2024';
    ctx.lineWidth = Math.max(1.2, size * 0.045);
    ctx.beginPath();
    ctx.roundRect(-h, -h, size, size, r);
    ctx.fill();
    ctx.stroke();

    // Colored corner / rim accent
    const inset = size * 0.11;
    const innerSize = size - inset * 2;
    const ih = innerSize * 0.5;
    const ir = Math.max(2, r * 0.65);

    const innerGrad = ctx.createLinearGradient(-ih, -ih, ih, ih);
    innerGrad.addColorStop(0, theme.bgTop);
    innerGrad.addColorStop(1, theme.bgBot);
    ctx.fillStyle = innerGrad;
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = Math.max(1.1, size * 0.042);
    ctx.beginPath();
    ctx.roundRect(-ih, -ih, innerSize, innerSize, ir);
    ctx.fill();
    ctx.stroke();

    // Subtle top-left glass sheen inside recessed face
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-ih, -ih, innerSize, innerSize, ir);
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.beginPath();
    ctx.moveTo(-ih, -ih);
    ctx.lineTo(ih, -ih);
    ctx.lineTo(-ih, ih * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Detailed, high-contrast themed weapon icon
    const s = innerSize * 0.42;

    if (pu.type === 'missile') {
      // === HOMING MISSILE: Targeted guided rocket with exhaust flame + reticle arcs ===
      ctx.save();

      // Subtle radar lock-on crosshair ring in background
      ctx.strokeStyle = 'rgba(255, 75, 65, 0.55)';
      ctx.lineWidth = Math.max(1, size * 0.038);
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.88, -0.4, 0.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.88, Math.PI - 0.4, Math.PI + 0.9);
      ctx.stroke();

      // Rocket angled up-right (-45 deg)
      ctx.rotate(-Math.PI * 0.25);

      // Fiery exhaust flame
      ctx.fillStyle = '#ff6d00';
      ctx.beginPath();
      ctx.moveTo(-s * 0.52, -s * 0.18);
      ctx.lineTo(-s * 1.05, 0);
      ctx.lineTo(-s * 0.52, s * 0.18);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffee58';
      ctx.beginPath();
      ctx.moveTo(-s * 0.52, -s * 0.09);
      ctx.lineTo(-s * 0.82, 0);
      ctx.lineTo(-s * 0.52, s * 0.09);
      ctx.closePath();
      ctx.fill();

      // Swept red tail fins
      ctx.fillStyle = '#e53935';
      ctx.beginPath();
      ctx.moveTo(-s * 0.22, -s * 0.2);
      ctx.lineTo(-s * 0.62, -s * 0.56);
      ctx.lineTo(-s * 0.54, -s * 0.14);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-s * 0.22, s * 0.2);
      ctx.lineTo(-s * 0.62, s * 0.56);
      ctx.lineTo(-s * 0.54, s * 0.14);
      ctx.closePath();
      ctx.fill();

      // White/silver fuselage body
      ctx.fillStyle = '#f5f7fa';
      ctx.beginPath();
      ctx.moveTo(s * 0.45, -s * 0.22);
      ctx.lineTo(-s * 0.54, -s * 0.19);
      ctx.lineTo(-s * 0.54, s * 0.19);
      ctx.lineTo(s * 0.45, s * 0.22);
      ctx.closePath();
      ctx.fill();

      // Shaded lower fuselage stripe
      ctx.fillStyle = '#c5ccd6';
      ctx.fillRect(-s * 0.52, 0, s * 0.94, s * 0.18);

      // Sharp crimson warhead nosecone
      ctx.fillStyle = '#ff2a2a';
      ctx.beginPath();
      ctx.moveTo(s * 0.98, 0);
      ctx.quadraticCurveTo(s * 0.68, -s * 0.24, s * 0.36, -s * 0.23);
      ctx.lineTo(s * 0.36, s * 0.23);
      ctx.quadraticCurveTo(s * 0.68, s * 0.24, s * 0.98, 0);
      ctx.closePath();
      ctx.fill();

      // Crisp metallic outline around rocket
      ctx.strokeStyle = '#141414';
      ctx.lineWidth = Math.max(0.8, size * 0.025);
      ctx.beginPath();
      ctx.moveTo(s * 0.98, 0);
      ctx.quadraticCurveTo(s * 0.68, -s * 0.24, s * 0.36, -s * 0.22);
      ctx.lineTo(-s * 0.54, -s * 0.19);
      ctx.lineTo(-s * 0.54, s * 0.19);
      ctx.lineTo(s * 0.36, s * 0.22);
      ctx.quadraticCurveTo(s * 0.68, s * 0.24, s * 0.98, 0);
      ctx.stroke();

      ctx.restore();
    } else if (pu.type === 'gatling') {
      // === GATLING GUN: 3 gleaming brass rapid-fire cartridges + speed streaks ===
      ctx.save();
      ctx.rotate(-0.32);

      const offsets = [
        { x: -s * 0.22, y: -s * 0.46 },
        { x: 0,         y: 0 },
        { x: -s * 0.22, y: s * 0.46 },
      ];

      for (const o of offsets) {
        ctx.save();
        ctx.translate(o.x, o.y);

        // Motion tracer streak behind bullet
        ctx.strokeStyle = 'rgba(255, 213, 79, 0.6)';
        ctx.lineWidth = Math.max(1.1, s * 0.13);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-s * 0.72, 0);
        ctx.lineTo(-s * 0.32, 0);
        ctx.stroke();

        // Brass shell casing
        const casingGrad = ctx.createLinearGradient(0, -s * 0.16, 0, s * 0.16);
        casingGrad.addColorStop(0, '#ffe082');
        casingGrad.addColorStop(0.5, '#ffb300');
        casingGrad.addColorStop(1, '#a66500');
        ctx.fillStyle = casingGrad;
        ctx.fillRect(-s * 0.26, -s * 0.15, s * 0.56, s * 0.30);

        // Copper-tipped bullet nose
        ctx.fillStyle = '#ff6f00';
        ctx.beginPath();
        ctx.moveTo(s * 0.30, -s * 0.15);
        ctx.quadraticCurveTo(s * 0.68, -s * 0.12, s * 0.84, 0);
        ctx.quadraticCurveTo(s * 0.68, s * 0.12, s * 0.30, s * 0.15);
        ctx.closePath();
        ctx.fill();

        // Rim & highlight
        ctx.fillStyle = '#fff8e1';
        ctx.fillRect(-s * 0.22, -s * 0.10, s * 0.45, s * 0.06);
        ctx.fillStyle = '#795548';
        ctx.fillRect(-s * 0.32, -s * 0.17, s * 0.08, s * 0.34);

        ctx.restore();
      }
      ctx.restore();
    } else if (pu.type === 'laser') {
      // === LASER: Glowing ricochet laser beam reflecting sharply with hot core + bounce spark ===
      ctx.save();

      const p0 = { x: -s * 0.82, y: s * 0.58 };
      const p1 = { x: s * 0.18,  y: -s * 0.62 };
      const p2 = { x: s * 0.82,  y: s * 0.46 };

      // Reflecting mirror surface bar at the bounce vertex
      ctx.strokeStyle = '#90a4ae';
      ctx.lineWidth = Math.max(1.5, size * 0.06);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-s * 0.35, -s * 0.72);
      ctx.lineTo(s * 0.65, -s * 0.72);
      ctx.stroke();

      // Outer neon cyan/electric glow beam
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.48)';
      ctx.lineWidth = Math.max(4.5, size * 0.19);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      // Main bright laser beam
      ctx.strokeStyle = '#00e5ff';
      ctx.lineWidth = Math.max(2.2, size * 0.09);
      ctx.stroke();

      // Hot white laser core
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.0, size * 0.04);
      ctx.stroke();

      // Bright 4-point ricochet spark star at bounce point p1
      ctx.fillStyle = '#ffffff';
      const sr = s * 0.32;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rad = i % 2 === 0 ? sr : sr * 0.28;
        const px = p1.x + Math.cos(a) * rad;
        const py = p1.y + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Small metallic emitter lens at p0
      ctx.fillStyle = '#cfd8dc';
      ctx.beginPath();
      ctx.arc(p0.x, p0.y, s * 0.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    } else if (pu.type === 'frag') {
      // === FRAG BOMB: Glossy iron sphere bomb with lit sparkling fuse & shrapnel spikes ===
      ctx.save();

      // Radial orange shrapnel burst rays behind bomb
      ctx.strokeStyle = 'rgba(255, 138, 0, 0.75)';
      ctx.lineWidth = Math.max(1.1, size * 0.042);
      ctx.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.35;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * s * 0.58, Math.sin(a) * s * 0.58 + s * 0.14);
        ctx.lineTo(Math.cos(a) * s * 0.92, Math.sin(a) * s * 0.92 + s * 0.14);
        ctx.stroke();
      }

      // Curved fuse cord
      ctx.strokeStyle = '#d7ccc8';
      ctx.lineWidth = Math.max(1.4, size * 0.055);
      ctx.beginPath();
      ctx.moveTo(s * 0.08, -s * 0.36);
      ctx.quadraticCurveTo(s * 0.28, -s * 0.78, s * 0.62, -s * 0.66);
      ctx.stroke();

      // Bright fiery spark star at fuse tip
      const fx = s * 0.62;
      const fy = -s * 0.66;
      ctx.fillStyle = '#ff3d00';
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const rad = i % 2 === 0 ? s * 0.34 : s * 0.14;
        const px = fx + Math.cos(a) * rad;
        const py = fy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffee58';
      ctx.beginPath();
      ctx.arc(fx, fy, s * 0.13, 0, Math.PI * 2);
      ctx.fill();

      // Bomb collar cap
      ctx.fillStyle = '#78909c';
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(0.9, size * 0.03);
      ctx.beginPath();
      ctx.roundRect(-s * 0.18, -s * 0.44, s * 0.36, s * 0.22, 2);
      ctx.fill();
      ctx.stroke();

      // 3D glossy dark iron bomb body
      const bx = -s * 0.06;
      const by = s * 0.18;
      const br = s * 0.56;
      const bombGrad = ctx.createRadialGradient(bx - br * 0.35, by - br * 0.35, br * 0.08, bx, by, br);
      bombGrad.addColorStop(0, '#788492');
      bombGrad.addColorStop(0.42, '#2d333b');
      bombGrad.addColorStop(1, '#0d1014');
      ctx.fillStyle = bombGrad;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Crisp glossy specular dot
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.beginPath();
      ctx.ellipse(bx - br * 0.34, by - br * 0.32, br * 0.18, br * 0.11, -0.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    } else {
      this._drawArcadeCrateIcon(ctx, pu.type, s, true);
    }

    ctx.restore();
  }

  _drawTopDownTank(ctx, tank, len, wid) {
    const pc = PLAYER_COLORS[tank.colorIdx % PLAYER_COLORS.length];
    const hl = len * 0.5;
    const hw = wid * 0.5;

    ctx.save();
    ctx.translate(tank.x, tank.y);

    ctx.rotate(tank.angle);

    const spriteImg =
      this.skin.tanks === 'hd' && this.sprites
        ? (tank.weapon === 'normal' ? this.sprites.top[pc.id] : this.sprites.hull[pc.id])
        : null;

    if (this._isReady(spriteImg)) {
      // HD transparent PNG tank sprite aligned exactly to physics hull center
      const drawH = wid * 1.12;
      const drawW = drawH * (spriteImg.naturalWidth / spriteImg.naturalHeight);
      const drawX = -drawW * this.tankMeta.pivotNormX;
      const drawY = -drawH * this.tankMeta.pivotNormY;

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = Math.max(3, wid * 0.14);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(1.5, wid * 0.06);
      ctx.drawImage(spriteImg, drawX, drawY, drawW, drawH);
      ctx.restore();

      if (tank.weapon !== 'normal') {
        this._drawSpecialWeaponMount(ctx, tank, pc, hl, wid);
      }
    } else {
      // Classic AZ v2.1 crisp vector tank (default!)
      this._drawClassicTopDownTankBody(ctx, tank, pc, len, wid, hl, hw);
    }

    ctx.restore();
  }

  _drawClassicTopDownTankBody(ctx, tank, pc, len, wid, hl, hw) {
    const treadH = wid * 0.2;
    ctx.fillStyle = pc.dark;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = Math.max(1.2, wid * 0.06);
    ctx.fillRect(-hl, -hw, len, treadH);
    ctx.strokeRect(-hl, -hw, len, treadH);
    ctx.fillRect(-hl, hw - treadH, len, treadH);
    ctx.strokeRect(-hl, hw - treadH, len, treadH);

    ctx.fillStyle = pc.main;
    ctx.fillRect(-hl * 0.94, -hw + treadH * 0.75, len * 0.94, wid - treadH * 1.5);
    ctx.strokeRect(-hl * 0.94, -hw + treadH * 0.75, len * 0.94, wid - treadH * 1.5);

    if (tank.weapon === 'missile') {
      const prongY = wid * 0.14;
      ctx.fillStyle = '#555555';
      ctx.fillRect(hl * 0.15, -prongY - 2, hl * 0.95, 3);
      ctx.fillRect(hl * 0.15, prongY - 1, hl * 0.95, 3);
      if (tank.weaponLoaded) {
        ctx.fillStyle = pc.main;
        ctx.strokeStyle = '#111111';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(hl * 1.45, 0);
        ctx.lineTo(hl * 0.55, -wid * 0.18);
        ctx.lineTo(hl * 0.7, 0);
        ctx.lineTo(hl * 0.55, wid * 0.18);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (tank.weapon === 'gatling') {
      ctx.fillStyle = pc.dark;
      ctx.fillRect(hl * 0.15, -wid * 0.21, hl * 1.08, wid * 0.42);
      ctx.strokeRect(hl * 0.15, -wid * 0.21, hl * 1.08, wid * 0.42);
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1;
      for (const gy of [-wid * 0.08, 0, wid * 0.08]) {
        ctx.beginPath();
        ctx.moveTo(hl * 0.35, gy);
        ctx.lineTo(hl * 1.22, gy);
        ctx.stroke();
      }
    } else if (tank.weapon === 'laser') {
      ctx.fillStyle = pc.main;
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(1.2, wid * 0.06);
      ctx.beginPath();
      ctx.moveTo(hl * 0.25, -wid * 0.08);
      ctx.lineTo(hl * 1.05, -wid * 0.34);
      ctx.quadraticCurveTo(hl * 0.85, 0, hl * 1.05, wid * 0.34);
      ctx.lineTo(hl * 0.25, wid * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (tank.weapon === 'frag') {
      ctx.fillStyle = '#333333';
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(1.2, wid * 0.06);
      ctx.fillRect(hl * 0.18, -wid * 0.24, hl * 0.92, wid * 0.48);
      ctx.strokeRect(hl * 0.18, -wid * 0.24, hl * 0.92, wid * 0.48);
    } else if (tank.weapon === 'wallbreaker') {
      // Heavy breaching drill ram
      ctx.fillStyle = '#8d6e63';
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(1.2, wid * 0.06);
      ctx.beginPath();
      ctx.moveTo(hl * 0.18, -wid * 0.22);
      ctx.lineTo(hl * 0.85, -wid * 0.22);
      ctx.lineTo(hl * 1.42, 0);
      ctx.lineTo(hl * 0.85, wid * 0.22);
      ctx.lineTo(hl * 0.18, wid * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (tank.weapon === 'golden') {
      // Golden twin-fin super cannon
      ctx.fillStyle = '#ffd54f';
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(1.2, wid * 0.06);
      ctx.fillRect(hl * 0.15, -wid * 0.2, hl * 1.18, wid * 0.4);
      ctx.strokeRect(hl * 0.15, -wid * 0.2, hl * 1.18, wid * 0.4);
    } else {
      ctx.fillStyle = tank.weapon !== 'normal' ? (WEAPON_META[tank.weapon]?.color || pc.main) : pc.main;
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = Math.max(1.2, wid * 0.06);
      ctx.fillRect(hl * 0.15, -wid * 0.13, hl * 1.08, wid * 0.26);
      ctx.strokeRect(hl * 0.15, -wid * 0.13, hl * 1.08, wid * 0.26);
    }

    const turR = wid * 0.34;
    const turGrad = ctx.createRadialGradient(-turR * 0.3, -turR * 0.3, turR * 0.1, 0, 0, turR);
    turGrad.addColorStop(0, pc.light);
    turGrad.addColorStop(0.65, pc.main);
    turGrad.addColorStop(1, pc.dark);
    ctx.fillStyle = turGrad;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = Math.max(1.2, wid * 0.06);
    ctx.beginPath();
    ctx.arc(0, 0, turR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  _drawSpecialWeaponMount(ctx, tank, pc, hl, wid) {
    ctx.save();
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = Math.max(1.2, wid * 0.055);
    ctx.lineJoin = 'round';

    if (tank.weapon === 'missile') {
      // Twin metallic launcher rails
      const railY = wid * 0.16;
      ctx.fillStyle = '#4f5660';
      ctx.fillRect(hl * 0.42, -railY - 2.2, hl * 0.85, 3.6);
      ctx.strokeRect(hl * 0.42, -railY - 2.2, hl * 0.85, 3.6);
      ctx.fillRect(hl * 0.42, railY - 1.4, hl * 0.85, 3.6);
      ctx.strokeRect(hl * 0.42, railY - 1.4, hl * 0.85, 3.6);

      if (tank.weaponLoaded) {
        // Detailed pointed rocket loaded between rails
        ctx.fillStyle = '#f5f7fa';
        ctx.beginPath();
        ctx.moveTo(hl * 1.58, 0);
        ctx.lineTo(hl * 0.68, -wid * 0.18);
        ctx.lineTo(hl * 0.82, 0);
        ctx.lineTo(hl * 0.68, wid * 0.18);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Crimson warhead tip
        ctx.fillStyle = pc.main;
        ctx.beginPath();
        ctx.moveTo(hl * 1.58, 0);
        ctx.lineTo(hl * 1.12, -wid * 0.1);
        ctx.lineTo(hl * 1.12, wid * 0.1);
        ctx.closePath();
        ctx.fill();
      }
    } else if (tank.weapon === 'gatling') {
      // Heavy multi-barrel rotary Gatling gun
      const gw = hl * 1.05;
      const gh = wid * 0.36;
      ctx.fillStyle = '#4a5058';
      ctx.fillRect(hl * 0.38, -gh * 0.5, gw, gh);
      ctx.strokeRect(hl * 0.38, -gh * 0.5, gw, gh);
      // Barrel flutes & brass front collar
      ctx.strokeStyle = '#1a1a1a';
      ctx.lineWidth = 1.1;
      for (const gy of [-gh * 0.25, 0, gh * 0.25]) {
        ctx.beginPath();
        ctx.moveTo(hl * 0.46, gy);
        ctx.lineTo(hl * 0.38 + gw, gy);
        ctx.stroke();
      }
      ctx.fillStyle = '#ffb300';
      ctx.fillRect(hl * 0.38 + gw * 0.68, -gh * 0.55, gw * 0.15, gh * 1.1);
      ctx.strokeRect(hl * 0.38 + gw * 0.68, -gh * 0.55, gw * 0.15, gh * 1.1);
    } else if (tank.weapon === 'laser') {
      // Parabolic cyan-glowing laser emitter dish
      ctx.fillStyle = '#37474f';
      ctx.beginPath();
      ctx.moveTo(hl * 0.38, -wid * 0.10);
      ctx.lineTo(hl * 1.24, -wid * 0.34);
      ctx.quadraticCurveTo(hl * 1.02, 0, hl * 1.24, wid * 0.34);
      ctx.lineTo(hl * 0.38, wid * 0.10);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Glowing cyan core tip
      ctx.fillStyle = '#00e5ff';
      ctx.beginPath();
      ctx.arc(hl * 1.14, 0, wid * 0.10, 0, Math.PI * 2);
      ctx.fill();
    } else if (tank.weapon === 'frag') {
      // Short heavy iron mortar barrel with hazard orange band
      const mw = hl * 0.88;
      const mh = wid * 0.44;
      ctx.fillStyle = '#2f353d';
      ctx.fillRect(hl * 0.36, -mh * 0.5, mw, mh);
      ctx.strokeRect(hl * 0.36, -mh * 0.5, mw, mh);
      ctx.fillStyle = '#ff6d00';
      ctx.fillRect(hl * 0.36 + mw * 0.58, -mh * 0.5, mw * 0.22, mh);
      ctx.strokeRect(hl * 0.36 + mw * 0.58, -mh * 0.5, mw * 0.22, mh);
    } else {
      // Colored barrel mount for new arcade weapons (wallbreaker, mine, teleport, magnet, invis, emp, hologram, boost, golden)
      const col = WEAPON_META[tank.weapon]?.color || pc.main;
      ctx.fillStyle = col;
      ctx.fillRect(hl * 0.35, -wid * 0.16, hl * 0.95, wid * 0.32);
      ctx.strokeRect(hl * 0.35, -wid * 0.16, hl * 0.95, wid * 0.32);
      if (tank.weapon === 'wallbreaker') {
        ctx.fillStyle = '#ffab40';
        ctx.beginPath();
        ctx.moveTo(hl * 1.3, -wid * 0.18);
        ctx.lineTo(hl * 1.62, 0);
        ctx.lineTo(hl * 1.3, wid * 0.18);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawTrails(ctx, bullets, opts) {
    // Use observed positions so the tail follows corners after a ricochet.
    const live = new Set();
    ctx.save();
    ctx.lineCap = 'round';
    for (const b of bullets) {
      if (b.kind !== 'normal' || (opts.localPlayerId && b.colorIdx !== opts.myColorIdx)) continue;
      live.add(b.id);
      const points = this.trails.get(b.id) || [];
      if (points[points.length - 1]?.age !== b.age) points.push(b);
      while (points[0].age < b.age - 0.14) points.shift();
      this.trails.set(b.id, points);
      ctx.strokeStyle = PLAYER_COLORS[b.colorIdx].main;
      ctx.lineWidth = b.radius * 1.1;
      for (let j = 1; j < points.length; j++) {
        ctx.globalAlpha = 0.85 * j / points.length;
        ctx.beginPath();
        ctx.moveTo(points[j - 1].x, points[j - 1].y);
        ctx.lineTo(points[j].x, points[j].y);
        ctx.stroke();
      }
    }
    ctx.restore();
    for (const id of this.trails.keys()) if (!live.has(id)) this.trails.delete(id);
  }

  _drawBullet(ctx, b, isRicochetNightmare = false) {
    ctx.save();
    if (b.kind === 'shrapnel') {
      // Tiny black triangular shrapnel shards (verified in AZ v2.1 screenshot!)
      const ang = Math.atan2(b.vy || 0, b.vx || 1) + (b.age || 0) * 14;
      const s = Math.max(3.2, b.radius * 1.6);
      ctx.translate(b.x, b.y);
      ctx.rotate(ang);
      ctx.fillStyle = '#111111';
      ctx.beginPath();
      ctx.moveTo(s, 0);
      ctx.lineTo(-s * 0.7, -s * 0.65);
      ctx.lineTo(-s * 0.55, s * 0.7);
      ctx.closePath();
      ctx.fill();
    } else if (b.kind === 'frag_bomb') {
      // Large solid black sphere (~2x normal bullet) with subtle warning flash near detonation
      ctx.fillStyle = '#111111';
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
      if (Math.sin((b.age || 0) * 18) > 0.3) {
        ctx.fillStyle = '#e53935';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.radius * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (b.kind === 'wallbreaker') {
      // Heavy glowing copper-orange drill shell (AZ-20)
      const ang = Math.atan2(b.vy || 0, b.vx || 1);
      ctx.translate(b.x, b.y);
      ctx.rotate(ang);
      ctx.fillStyle = '#ff7043';
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(b.radius * 1.6, 0);
      ctx.lineTo(-b.radius * 0.9, -b.radius * 0.95);
      ctx.lineTo(-b.radius * 0.5, 0);
      ctx.lineTo(-b.radius * 0.9, b.radius * 0.95);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (b.kind === 'golden') {
      // Glowing golden orb (AZ-28)
      ctx.fillStyle = 'rgba(255, 213, 79, 0.45)';
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius * 1.65, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffd54f';
      ctx.strokeStyle = '#7a5200';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      // Standard cannonball or tiny gatling pellet (glows red-orange as bounces accelerate in Ricochet Nightmare)
      if (isRicochetNightmare && b.bounces > 0) {
        ctx.fillStyle = 'rgba(255, 87, 34, 0.38)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.radius * 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = b.bounces >= 2 ? '#ff3d00' : '#ff8f00';
      } else {
        ctx.fillStyle = COLORS.bullet;
      }
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawHomingMissile(ctx, m, cellSize) {
    const pc = PLAYER_COLORS[m.colorIdx % PLAYER_COLORS.length];
    const s = cellSize * 0.13;
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(m.angle);

    // Finned tank-colored pointed missile (matches step_163 screenshot!)
    ctx.fillStyle = pc.main;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(s * 1.3, 0);
    ctx.lineTo(s * 0.2, -s * 0.42);
    ctx.lineTo(-s * 0.85, -s * 0.82);
    ctx.lineTo(-s * 0.52, -s * 0.28);
    ctx.lineTo(-s * 0.95, 0);
    ctx.lineTo(-s * 0.52, s * 0.28);
    ctx.lineTo(-s * 0.85, s * 0.82);
    ctx.lineTo(s * 0.2, s * 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  _drawLaserSight(ctx, points, color) {
    if (!points || points.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawLaserBeam(ctx, beam) {
    if (!beam.points || beam.points.length < 2) return;
    const pc = PLAYER_COLORS[beam.colorIdx % PLAYER_COLORS.length];
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer colored glow
    ctx.globalAlpha = beam.alpha * 0.45;
    ctx.strokeStyle = pc.main;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(beam.points[0].x, beam.points[0].y);
    for (let i = 1; i < beam.points.length; i++) {
      ctx.lineTo(beam.points[i].x, beam.points[i].y);
    }
    ctx.stroke();

    // Bright main beam
    ctx.globalAlpha = beam.alpha;
    ctx.strokeStyle = pc.main;
    ctx.lineWidth = 4.6;
    ctx.stroke();

    // Hot white core
    ctx.globalAlpha = beam.alpha * 0.85;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Compact left-sidebar HUD for phone landscape — moves tank scores into the left margin
   * so the maze can expand to nearly 100% of the vertical screen height!
   */
  _drawLeftSidebarHud(ctx, snapshot, areaLeft, areaWidth, opts) {
    const players = snapshot.players || [];
    if (players.length === 0) return;

    const tankMap = new Map((snapshot.tanks || []).map((t) => [t.id, t]));
    const count = players.length;
    const topStart = 58; // below stacked top-left "← Меню" + "⚙ Вид" buttons
    const bottomEnd = this.viewH - 42; // above the bottom-left mute icon
    const usableH = Math.max(80, bottomEnd - topStart);
    const slotH = Math.min(72, usableH / count);
    const totalH = slotH * count;
    const startY = topStart + (usableH - totalH) * 0.5;

    const cx = areaLeft + areaWidth * 0.5;
    const hudScale = count <= 2 ? 0.58 : 0.48;

    players.forEach((p, idx) => {
      const tank = tankMap.get(p.id);
      const weapon = tank ? tank.hudWeapon : 'normal';
      const pc = PLAYER_COLORS[p.colorIdx % PLAYER_COLORS.length];
      const cy = startY + slotH * (idx + 0.5);

      ctx.save();
      ctx.translate(cx, cy);

      // Side-view tank + score side-by-side inside the left sidebar
      ctx.save();
      ctx.scale(hudScale, hudScale);
      this._drawSideViewTank(ctx, -26, -6, pc, weapon, false, tank);

      ctx.fillStyle = '#111111';
      ctx.font = '900 34px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(p.score), 28, -2);

      // Score sparks
      for (const group of this.hudSparks) {
        if (group.playerId !== p.id) continue;
        for (const sp of group.particles) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, sp.ttl / sp.maxTtl);
          ctx.fillStyle = sp.color;
          ctx.beginPath();
          ctx.arc(40 + sp.ox, -2 + sp.oy, sp.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();

      // Compact player name underneath
      if (opts.showNames) {
        const isMe = opts.localPlayerId && p.id === opts.localPlayerId;
        const label = isMe ? `${p.name} (Вы)` : p.name;
        ctx.fillStyle = isMe ? pc.dark : '#666666';
        ctx.font = `${isMe ? '800' : '600'} 10px "Segoe UI", Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(label.slice(0, 14), 0, count <= 2 ? 18 : 14);
      }

      ctx.restore();
    });
  }

  /**
   * Bottom HUD with iconic AZ v2.1 side-view tanks, live weapon attachments, scores & spark VFX
   */
  _drawBottomHud(ctx, snapshot, yCenter, opts) {
    const players = snapshot.players || [];
    if (players.length === 0) return;

    const tankMap = new Map((snapshot.tanks || []).map((t) => [t.id, t]));
    const count = players.length;
    const isCompactLandscape = !!opts.isCompactLandscape;
    const isNarrow = this.viewW < 600;
    const hudScale = isCompactLandscape
      ? Math.min(0.56, (opts.hudAreaWidth || this.viewW) / (count * 200))
      : isNarrow
        ? Math.min(0.68, this.viewW / (count * 175))
        : Math.min(1.0, this.viewW / (count * 260));

    // Align HUD cleanly inside usable area (avoiding mobile Fire button in both portrait & landscape)
    const usableW = isCompactLandscape
      ? (opts.hudAreaWidth || this.viewW - 130)
      : opts.isMobile && this.viewW < 760
        ? this.viewW - 108
        : this.viewW - 96;
    const leftStart = isCompactLandscape
      ? (opts.hudAreaLeft || 24)
      : opts.isMobile && this.viewW < 760
        ? 22
        : 48;
    const slotW = usableW / count;

    players.forEach((p, idx) => {
      const tank = tankMap.get(p.id);
      const weapon = tank ? tank.hudWeapon : 'normal';
      const pc = PLAYER_COLORS[p.colorIdx % PLAYER_COLORS.length];

      // Classic AZ v2.1 facing: last player faces left, others face right!
      const faceLeft = count >= 2 && idx === count - 1;
      const cx = leftStart + slotW * (idx + 0.5);

      ctx.save();
      ctx.translate(cx, yCenter);
      ctx.scale(hudScale, hudScale);

      const tankOffsetX = faceLeft ? 22 : -22;
      const scoreOffsetX = faceLeft ? -56 : 56;

      // Side-view stylized AZ tank illustration
      this._drawSideViewTank(ctx, tankOffsetX, 0, pc, weapon, faceLeft, tank);

      // Bold black score digit
      ctx.fillStyle = '#111111';
      ctx.font = '900 30px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(p.score), scoreOffsetX, 4);

      // Score increment smoke + spark VFX
      for (const group of this.hudSparks) {
        if (group.playerId !== p.id) continue;
        for (const sp of group.particles) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, sp.ttl / sp.maxTtl);
          ctx.fillStyle = sp.color;
          ctx.beginPath();
          ctx.arc(scoreOffsetX + sp.ox, 4 + sp.oy, sp.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // Compact player name below in Online mode
      if (opts.showNames) {
        const isMe = opts.localPlayerId && p.id === opts.localPlayerId;
        ctx.fillStyle = isMe ? pc.dark : '#666666';
        ctx.font = `${isMe ? '800' : '600'} 13px "Segoe UI", Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(isMe ? `${p.name} (Вы)` : p.name, 0, 32);
      }

      ctx.restore();
    });
  }

  _drawSideViewTank(ctx, x, y, pc, weapon, faceLeft, tank = null) {
    ctx.save();
    ctx.translate(x, y);

    const meta = weapon && weapon !== 'normal' ? WEAPON_META[weapon] : null;
    const ammoSuffix = tank && (weapon === 'mine' || weapon === 'golden') && tank.weaponAmmo > 0 ? ` ×${tank.weaponAmmo}` : '';
    const hasShield = !!(tank && tank.alive && tank.shield);

    const drawHudBadge = (topY) => {
      if (meta) {
        const label = meta.short + ammoSuffix;
        ctx.save();
        ctx.font = '900 9px "Segoe UI", Arial, sans-serif';
        const w = Math.max(52, ctx.measureText(label).width + 12);
        ctx.fillStyle = meta.color;
        ctx.strokeStyle = '#111111';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(-w * 0.5, topY, w, 16, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, topY + 8);
        ctx.restore();
      }
      if (hasShield) {
        ctx.save();
        ctx.fillStyle = '#1e88e5';
        ctx.strokeStyle = '#111111';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(32, topY + 8, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 9px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Щ', 32, topY + 8.5);
        ctx.restore();
      }
    };

    const hudImg = this.skin.tanks === 'hd' && this.sprites ? this.sprites.hud[pc.id] : null;
    if (this._isReady(hudImg)) {
      const targetW = 84;
      const targetH = targetW * (hudImg.naturalHeight / hudImg.naturalWidth);

      ctx.save();
      if (faceLeft) ctx.scale(-1, 1);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(hudImg, -targetW * 0.5, -targetH * 0.56, targetW, targetH);
      ctx.restore();

      drawHudBadge(-targetH * 0.56 - 14);
      ctx.restore();
      return;
    }

    // Classic AZ v2.1 stylized vector side-view tank (default!)
    ctx.save();
    if (faceLeft) ctx.scale(-1, 1);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2.4;

    if (weapon === 'gatling') {
      ctx.fillStyle = pc.main;
      ctx.beginPath();
      ctx.moveTo(-18, -6);
      ctx.quadraticCurveTo(-24, -36, -6, -42);
      ctx.lineTo(2, -32);
      ctx.quadraticCurveTo(-10, -28, -8, -8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pc.main;
      ctx.save();
      ctx.translate(4, -14);
      ctx.rotate(-0.18);
      ctx.fillRect(0, -7, 40, 14);
      ctx.strokeRect(0, -7, 40, 14);
      ctx.lineWidth = 1.4;
      for (const ry of [-3.5, 0, 3.5]) {
        ctx.beginPath();
        ctx.moveTo(4, ry);
        ctx.lineTo(39, ry);
        ctx.stroke();
      }
      ctx.restore();
    } else if (weapon === 'laser') {
      ctx.save();
      ctx.translate(2, -16);
      ctx.rotate(-0.22);
      ctx.fillStyle = pc.dark;
      ctx.beginPath();
      ctx.ellipse(26, 0, 11, 20, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pc.main;
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(22, -19);
      ctx.lineTo(22, 19);
      ctx.lineTo(0, 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(12, 0);
      ctx.lineTo(34, 0);
      ctx.stroke();
      ctx.restore();
    } else if (weapon === 'missile') {
      ctx.fillStyle = pc.main;
      ctx.beginPath();
      ctx.moveTo(32, -26);
      ctx.lineTo(4, -33);
      ctx.lineTo(-14, -29);
      ctx.lineTo(-22, -36);
      ctx.lineTo(-18, -22);
      ctx.lineTo(4, -19);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (weapon === 'frag') {
      ctx.save();
      ctx.translate(4, -13);
      ctx.rotate(-0.28);
      ctx.fillStyle = pc.dark;
      ctx.fillRect(0, -9, 30, 18);
      ctx.strokeRect(0, -9, 30, 18);
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(4, -14);
      ctx.rotate(-0.26);
      ctx.fillStyle = pc.main;
      ctx.fillRect(0, -4.5, 38, 9);
      ctx.strokeRect(0, -4.5, 38, 9);
      ctx.fillStyle = pc.dark;
      ctx.beginPath();
      ctx.ellipse(38, 0, 3.2, 5.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = pc.main;
    ctx.beginPath();
    ctx.moveTo(-22, -5);
    ctx.quadraticCurveTo(-18, -24, 0, -24);
    ctx.quadraticCurveTo(17, -24, 20, -5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pc.main;
    ctx.beginPath();
    ctx.moveTo(-36, 4);
    ctx.lineTo(-24, -6);
    ctx.lineTo(26, -6);
    ctx.lineTo(40, 4);
    ctx.lineTo(32, 18);
    ctx.lineTo(-32, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pc.dark;
    ctx.beginPath();
    ctx.moveTo(-2, 4);
    ctx.lineTo(40, 4);
    ctx.lineTo(32, 18);
    ctx.lineTo(-4, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111111';
    ctx.beginPath();
    ctx.roundRect(-34, 4, 34, 16, 7);
    ctx.fill();
    ctx.strokeStyle = pc.light;
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(-28 + i * 7.5, 13, 3.2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Show weapon badge on classic HUD tank too for new Arcade weapons / Shield
    if ((meta && !meta.classic) || hasShield) {
      drawHudBadge(-42);
    }

    ctx.restore();
  }

  _drawMine(ctx, mine, cellSize, localPlayerId) {
    const r = cellSize * 0.13;
    const isMineOwner = !localPlayerId || mine.ownerId === localPlayerId;
    const pc = PLAYER_COLORS[mine.colorIdx % PLAYER_COLORS.length];
    const pulse = (Math.sin(this.animTime * 7 + mine.id) + 1) * 0.5;

    ctx.save();
    ctx.translate(mine.x, mine.y);
    ctx.globalAlpha = mine.armed ? (isMineOwner ? 0.92 : 0.42 + pulse * 0.28) : 0.55;

    // Metallic dark disc
    ctx.fillStyle = '#2d343a';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 4 short perimeter spikes
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.7, Math.sin(a) * r * 0.7);
      ctx.lineTo(Math.cos(a) * r * 1.3, Math.sin(a) * r * 1.3);
      ctx.stroke();
    }

    // Center armed blinking LED
    ctx.fillStyle = mine.armed ? (pulse > 0.5 ? '#ff1744' : pc.main) : '#bdbdbd';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawHologramTank(ctx, h, tankLen, tankWid, localPlayerId) {
    const isOwner = localPlayerId && h.ownerId === localPlayerId;
    const flicker = 0.85 + Math.sin(this.animTime * 22 + h.id) * 0.1;
    ctx.save();
    ctx.globalAlpha = (isOwner ? 0.68 : 0.92) * flicker;
    this._drawTopDownTank(
      ctx,
      { ...h, weapon: 'normal', weaponLoaded: true },
      tankLen,
      tankWid
    );
    if (isOwner) {
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(h.x, h.y, tankLen * 0.62, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawTankStatusAuras(ctx, tank, tankLen, tankWid, cellSize, baseAlpha) {
    const rad = Math.max(tankLen, tankWid) * 0.68;

    // Energy Shield bubble (AZ-18)
    if (tank.shield) {
      const pulse = 1 + Math.sin(this.animTime * 6 + tank.colorIdx) * 0.05;
      ctx.save();
      ctx.globalAlpha = Math.min(1, baseAlpha);
      ctx.fillStyle = 'rgba(41, 182, 246, 0.18)';
      ctx.strokeStyle = '#29b6f6';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(tank.x, tank.y, rad * pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Bullet Magnet field (AZ-59)
    if (tank.magnet) {
      const fieldR = cellSize * MAGNET_RADIUS_CELLS * 0.45;
      ctx.save();
      ctx.translate(tank.x, tank.y);
      ctx.rotate(this.animTime * 3.2);
      ctx.strokeStyle = 'rgba(236, 64, 122, 0.55)';
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 8]);
      ctx.beginPath();
      ctx.arc(0, 0, fieldR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.rotate(-this.animTime * 5.2);
      ctx.strokeStyle = 'rgba(240, 98, 146, 0.35)';
      ctx.beginPath();
      ctx.arc(0, 0, fieldR * 0.68, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // EMP Jammed lightning arcs (AZ-61)
    if (tank.emp) {
      ctx.save();
      ctx.strokeStyle = '#29b6f6';
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const a = this.animTime * 9 + i * 2.1;
        const r1 = rad * 0.65;
        const r2 = rad * 1.08;
        ctx.beginPath();
        ctx.moveTo(tank.x + Math.cos(a) * r1, tank.y + Math.sin(a) * r1);
        ctx.lineTo(tank.x + Math.cos(a + 0.3) * ((r1 + r2) * 0.5), tank.y + Math.sin(a + 0.3) * ((r1 + r2) * 0.5));
        ctx.lineTo(tank.x + Math.cos(a + 0.15) * r2, tank.y + Math.sin(a + 0.15) * r2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Booster Dash afterburner flame (AZ-63)
    if (tank.boost) {
      ctx.save();
      ctx.translate(tank.x, tank.y);
      ctx.rotate(tank.angle);
      ctx.fillStyle = '#ff9800';
      ctx.beginPath();
      ctx.moveTo(-tankLen * 0.5, -tankWid * 0.25);
      ctx.lineTo(-tankLen * 1.15, 0);
      ctx.lineTo(-tankLen * 0.5, tankWid * 0.25);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fff176';
      ctx.beginPath();
      ctx.moveTo(-tankLen * 0.5, -tankWid * 0.12);
      ctx.lineTo(-tankLen * 0.85, 0);
      ctx.lineTo(-tankLen * 0.5, tankWid * 0.12);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  _drawTeleportPreview(ctx, tank, dest, cellSize) {
    if (!dest) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(142, 36, 170, 0.55)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(tank.x, tank.y);
    ctx.lineTo(dest.x, dest.y);
    ctx.stroke();

    ctx.fillStyle = 'rgba(171, 71, 188, 0.16)';
    ctx.beginPath();
    ctx.arc(dest.x, dest.y, cellSize * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawDestructibleWall(ctx, seg, thickness) {
    const ratio = (seg.hp || 1) / (seg.maxHp || 3);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = thickness;
    ctx.strokeStyle = ratio > 0.67 ? '#8b6f5c' : ratio > 0.34 ? '#a17355' : '#bf6a4b';
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.stroke();

    // Brick/mortar notch lines + progressive cracks
    ctx.strokeStyle = '#2b1e16';
    ctx.lineWidth = Math.max(1.2, thickness * 0.22);
    const mx = (seg.x1 + seg.x2) * 0.5;
    const my = (seg.y1 + seg.y2) * 0.5;
    const half = thickness * 0.45;
    const cracks = seg.hp <= 1 ? 3 : seg.hp === 2 ? 2 : 1;
    for (let i = 0; i < cracks; i++) {
      const t = (i + 1) / (cracks + 1);
      const px = seg.x1 + (seg.x2 - seg.x1) * t;
      const py = seg.y1 + (seg.y2 - seg.y1) * t;
      ctx.beginPath();
      if (seg.orientation === 'h') {
        ctx.moveTo(px - half * 0.4, py - half);
        ctx.lineTo(px + half * 0.35, py);
        ctx.lineTo(px - half * 0.25, py + half);
      } else {
        ctx.moveTo(px - half, py - half * 0.4);
        ctx.lineTo(px, py + half * 0.35);
        ctx.lineTo(px + half, py - half * 0.25);
      }
      ctx.stroke();
    }
    // Subtle center brick highlight
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.arc(mx, my, thickness * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawDarknessMask(ctx, maze, snapshot, localPlayerId) {
    const w = Math.max(1, Math.ceil(maze.width));
    const h = Math.max(1, Math.ceil(maze.height));
    if (this.darkCanvas.width !== w || this.darkCanvas.height !== h) {
      this.darkCanvas.width = w;
      this.darkCanvas.height = h;
    }
    const dctx = this.darkCtx;
    dctx.save();
    dctx.globalCompositeOperation = 'source-over';
    dctx.clearRect(0, 0, w, h);
    dctx.fillStyle = 'rgba(10, 12, 16, 0.94)';
    dctx.fillRect(0, 0, w, h);

    // Punch radial light cones around own tank (or all alive tanks if spectating/hotseat)
    dctx.globalCompositeOperation = 'destination-out';
    const visionR = maze.cellSize * DARKNESS_VISION_CELLS;
    const focusTanks = localPlayerId
      ? snapshot.tanks.filter((t) => t.alive && t.id === localPlayerId)
      : snapshot.tanks.filter((t) => t.alive);

    for (const t of focusTanks) {
      const grad = dctx.createRadialGradient(t.x, t.y, visionR * 0.32, t.x, t.y, visionR);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(0.75, 'rgba(0,0,0,0.88)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = grad;
      dctx.beginPath();
      dctx.arc(t.x, t.y, visionR, 0, Math.PI * 2);
      dctx.fill();
    }

    // Brief flashes from active laser beams
    for (const beam of snapshot.lasers) {
      for (const pt of beam.points || []) {
        const gr = dctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, maze.cellSize * 0.9);
        gr.addColorStop(0, `rgba(0,0,0,${Math.min(1, beam.alpha)})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        dctx.fillStyle = gr;
        dctx.beginPath();
        dctx.arc(pt.x, pt.y, maze.cellSize * 0.9, 0, Math.PI * 2);
        dctx.fill();
      }
    }
    dctx.restore();

    ctx.drawImage(this.darkCanvas, 0, 0, maze.width, maze.height);
  }

  _drawSpecialBanner(ctx, banner) {
    const p = 1 - banner.ttl / banner.maxTtl;
    const alpha = p < 0.12 ? p / 0.12 : p > 0.8 ? (1 - p) / 0.2 : 1;
    const cx = this.viewW * 0.5;
    const cy = Math.max(82, this.viewH * 0.16);

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    const boxW = Math.min(this.viewW - 32, 360);
    const boxH = 62;
    ctx.fillStyle = 'rgba(20, 22, 28, 0.92)';
    ctx.strokeStyle = '#ffca28';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffca28';
    ctx.font = '900 17px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`★ ОСОБЫЙ РАУНД: ${banner.name.toUpperCase()}`, cx, cy - 10);

    ctx.fillStyle = '#f0f0f0';
    ctx.font = '600 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText(banner.desc, cx, cy + 13);
    ctx.restore();
  }

  _drawTouchJoystick(ctx, joy, colorIdx) {
    const pc = PLAYER_COLORS[colorIdx % PLAYER_COLORS.length];
    ctx.save();

    // Outer base ring
    ctx.strokeStyle = 'rgba(40, 40, 40, 0.35)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(joy.originX, joy.originY, joy.maxRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Direction guide line
    ctx.strokeStyle = pc.main;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(joy.originX, joy.originY);
    ctx.lineTo(joy.knobX, joy.knobY);
    ctx.stroke();

    // Inner thumb knob
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = pc.main;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(joy.knobX, joy.knobY, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  _buildTitleMazeDecor() {
    const segs = [];
    const step = 28;
    for (let x = -180; x <= 180; x += step) {
      for (let y = -190; y <= 150; y += step) {
        const h = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
        if (h < 0.48) segs.push({ x1: x, y1: y, x2: x + step, y2: y });
        if (h > 0.35 && h < 0.85) segs.push({ x1: x, y1: y, x2: x, y2: y + step });
      }
    }
    return segs;
  }
}
