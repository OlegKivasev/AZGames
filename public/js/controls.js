// Unified input manager:
// 1) Local 2P / 3P classic AZ v2.1 controls (P1 ESDF+Q, P2 Arrows+M, P3 Mouse+LMB)
// 2) Online Desktop controls (WASD / ESDF / Arrows + Space / Q / M / Left Click)
// 3) Online Mobile Touch controls ("вождение по экрану" dynamic floating joystick + Fire button)

export class InputManager {
  constructor(canvas, fireBtn, onFireEdge, onUserGesture) {
    this.canvas = canvas;
    this.fireBtn = fireBtn;
    this.onFireEdge = onFireEdge;
    this.onUserGesture = onUserGesture;

    this.keys = new Set();
    this.edgeFlags = {
      p1Fire: false,
      p2Fire: false,
      p3Fire: false,
      onlineFire: false,
    };

    this.mouse = {
      x: 0,
      y: 0,
      active: false,
      down: false,
    };

    // Dynamic floating touch joystick
    this.touchJoy = {
      active: false,
      pointerId: null,
      originX: 0,
      originY: 0,
      knobX: 0,
      knobY: 0,
      maxRadius: 54,
      angle: 0,
      mag: 0,
    };
    this.mobileFireDown = false;
    this.hasSteeredTouch = false;

    this.isTouchDevice =
      'ontouchstart' in window ||
      (navigator.maxTouchPoints || 0) > 0 ||
      window.matchMedia('(pointer: coarse)').matches;

    this.mode = 'idle'; // 'idle' | 'local_ready' | 'local_play' | 'online_play'
    this.readyCallback = null;

    this._bindEvents();
  }

  setMode(mode, readyCallback = null) {
    this.mode = mode;
    this.readyCallback = readyCallback;
    this.resetEdges();
    if (mode !== 'online_play') {
      this._releaseJoystick();
      this.mobileFireDown = false;
      this.fireBtn.classList.remove('pressed');
    }
  }

  resetEdges() {
    this.edgeFlags.p1Fire = false;
    this.edgeFlags.p2Fire = false;
    this.edgeFlags.p3Fire = false;
    this.edgeFlags.onlineFire = false;
  }

  resetTouch() {
    this._releaseJoystick();
    this.mobileFireDown = false;
    this.fireBtn.classList.remove('pressed');
  }

  shouldShowMobileControls() {
    const minSide = Math.min(window.innerWidth, window.innerHeight);
    return this.isTouchDevice || minSide <= 768;
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      // Ignore keyboard shortcuts while typing in text inputs
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        return;
      }

      const code = e.code;
      const wasDown = this.keys.has(code);
      this.keys.add(code);

      if (
        this.mode === 'local_play' ||
        this.mode === 'local_ready' ||
        this.mode === 'online_play'
      ) {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
          e.preventDefault();
        }
      }

      if (!wasDown) {
        this.onUserGesture?.();

        if (this.mode === 'local_ready') {
          if (code === 'KeyQ') this.readyCallback?.(0);
          else if (code === 'KeyM') this.readyCallback?.(1);
        } else if (this.mode === 'local_play') {
          if (code === 'KeyQ') this.edgeFlags.p1Fire = true;
          if (code === 'KeyM') this.edgeFlags.p2Fire = true;
        } else if (this.mode === 'online_play') {
          if (code === 'Space' || code === 'KeyQ' || code === 'KeyM' || code === 'Enter') {
            this.edgeFlags.onlineFire = true;
            this.onFireEdge?.();
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.down = false;
      this._releaseJoystick();
    });

    // Mouse move & click on canvas (for Local 3P Blue tank & Ready Screen & Desktop Online click-to-shoot)
    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mouse.x = e.clientX - rect.left;
      this.mouse.y = e.clientY - rect.top;
      this.mouse.active = true;
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this.onUserGesture?.();
      const rect = this.canvas.getBoundingClientRect();
      this.mouse.x = e.clientX - rect.left;
      this.mouse.y = e.clientY - rect.top;
      this.mouse.active = true;
      this.mouse.down = true;

      if (this.mode === 'local_ready') {
        this.readyCallback?.(2);
      } else if (this.mode === 'local_play') {
        this.edgeFlags.p3Fire = true;
      } else if (this.mode === 'online_play' && !this.isTouchDevice) {
        this.edgeFlags.onlineFire = true;
        this.onFireEdge?.();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouse.down = false;
    });

    // === MOBILE MULTI-TOUCH: Floating Joystick on Canvas ===
    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        this.isTouchDevice = true;
        this.onUserGesture?.();

        if (this.mode === 'local_ready') {
          // Allow tapping ready screen on tablets too
          e.preventDefault();
          this.readyCallback?.('tap');
          return;
        }

        if (this.mode !== 'online_play') return;
        e.preventDefault();

        for (const touch of e.changedTouches) {
          if (this.touchJoy.pointerId === null) {
            this.touchJoy.pointerId = touch.identifier;
            this.touchJoy.active = true;
            this.touchJoy.originX = touch.clientX;
            this.touchJoy.originY = touch.clientY;
            this.touchJoy.knobX = touch.clientX;
            this.touchJoy.knobY = touch.clientY;
            this.touchJoy.mag = 0;
            this.hasSteeredTouch = true;
            break;
          }
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (this.mode !== 'online_play' || this.touchJoy.pointerId === null) return;
        e.preventDefault();

        for (const touch of e.changedTouches) {
          if (touch.identifier === this.touchJoy.pointerId) {
            const dx = touch.clientX - this.touchJoy.originX;
            const dy = touch.clientY - this.touchJoy.originY;
            const dist = Math.hypot(dx, dy);
            const maxR = this.touchJoy.maxRadius;

            if (dist > 0.5) {
              this.touchJoy.angle = Math.atan2(dy, dx);
            }

            if (dist > maxR) {
              // Follow-along floating origin so sharp direction reversals feel instant!
              const excess = dist - maxR;
              const nx = dx / dist;
              const ny = dy / dist;
              this.touchJoy.originX += nx * excess * 0.65;
              this.touchJoy.originY += ny * excess * 0.65;
              this.touchJoy.knobX = this.touchJoy.originX + nx * maxR;
              this.touchJoy.knobY = this.touchJoy.originY + ny * maxR;
              this.touchJoy.mag = 1;
            } else {
              this.touchJoy.knobX = touch.clientX;
              this.touchJoy.knobY = touch.clientY;
              this.touchJoy.mag = dist / maxR;
            }
            break;
          }
        }
      },
      { passive: false }
    );

    const endCanvasTouch = (e) => {
      if (this.touchJoy.pointerId === null) return;
      for (const touch of e.changedTouches) {
        if (touch.identifier === this.touchJoy.pointerId) {
          this._releaseJoystick();
          break;
        }
      }
    };
    this.canvas.addEventListener('touchend', endCanvasTouch, { passive: false });
    this.canvas.addEventListener('touchcancel', endCanvasTouch, { passive: false });

    // === MOBILE FIRE BUTTON (independent multi-touch) ===
    const pressFire = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onUserGesture?.();
      this.mobileFireDown = true;
      this.fireBtn.classList.add('pressed');
      if (this.mode === 'online_play') {
        this.edgeFlags.onlineFire = true;
        this.onFireEdge?.();
      }
    };

    const releaseFire = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.mobileFireDown = false;
      this.fireBtn.classList.remove('pressed');
    };

    this.fireBtn.addEventListener('touchstart', pressFire, { passive: false });
    this.fireBtn.addEventListener('touchend', releaseFire, { passive: false });
    this.fireBtn.addEventListener('touchcancel', releaseFire, { passive: false });
    this.fireBtn.addEventListener('mousedown', pressFire);
    this.fireBtn.addEventListener('mouseup', releaseFire);
    this.fireBtn.addEventListener('mouseleave', () => {
      this.mobileFireDown = false;
      this.fireBtn.classList.remove('pressed');
    });
  }

  _releaseJoystick() {
    this.touchJoy.active = false;
    this.touchJoy.pointerId = null;
    this.touchJoy.mag = 0;
  }

  /**
   * Local 2P/3P inputs mapped to AZ v2.1 exact bindings
   */
  getLocalInputs(renderer, playerCount) {
    const p1 = {
      forward: this.keys.has('KeyE'),
      backward: this.keys.has('KeyD'),
      left: this.keys.has('KeyS'),
      right: this.keys.has('KeyF'),
      fire: this.keys.has('KeyQ'),
      firePressed: this.edgeFlags.p1Fire,
    };
    this.edgeFlags.p1Fire = false;

    const p2 = {
      forward: this.keys.has('ArrowUp'),
      backward: this.keys.has('ArrowDown'),
      left: this.keys.has('ArrowLeft'),
      right: this.keys.has('ArrowRight'),
      fire: this.keys.has('KeyM'),
      firePressed: this.edgeFlags.p2Fire,
    };
    this.edgeFlags.p2Fire = false;

    const out = [p1, p2];

    if (playerCount >= 3) {
      const worldMouse = renderer.screenToMaze(this.mouse.x, this.mouse.y);
      const p3 = {
        mouseActive: this.mouse.active,
        mouseX: worldMouse.x,
        mouseY: worldMouse.y,
        fire: this.mouse.down,
        firePressed: this.edgeFlags.p3Fire,
      };
      this.edgeFlags.p3Fire = false;
      out.push(p3);
    }

    return out;
  }

  /**
   * Online single-player input combining Keyboard (WASD/ESDF/Arrows) AND Mobile Touch Joystick + Fire Button
   */
  getOnlineInput() {
    const forward =
      this.keys.has('KeyW') || this.keys.has('KeyE') || this.keys.has('ArrowUp');
    const backward =
      this.keys.has('KeyS') && !this.keys.has('KeyE')
        ? true
        : this.keys.has('KeyD') && this.keys.has('KeyE')
          ? true
          : this.keys.has('ArrowDown') || (this.keys.has('KeyS') && !this.keys.has('KeyF'));

    // Smart dual layout: if using WASD, A/D turn left/right and W/S forward/back;
    // if using Arrows, Left/Right/Up/Down; also supports ESDF if user holds E/F!
    const useEsdf =
      this.keys.has('KeyE') ||
      (this.keys.has('KeyF') && !this.keys.has('KeyW') && !this.keys.has('KeyA'));

    const kbForward = useEsdf
      ? this.keys.has('KeyE')
      : this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const kbBackward = useEsdf
      ? this.keys.has('KeyD')
      : this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const kbLeft = useEsdf
      ? this.keys.has('KeyS')
      : this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const kbRight = useEsdf
      ? this.keys.has('KeyF')
      : this.keys.has('KeyD') || this.keys.has('ArrowRight');

    const fire =
      this.keys.has('Space') ||
      this.keys.has('KeyQ') ||
      this.keys.has('KeyM') ||
      this.keys.has('Enter') ||
      this.mobileFireDown ||
      (!this.isTouchDevice && this.mouse.down);

    const firePressed = this.edgeFlags.onlineFire;
    this.edgeFlags.onlineFire = false;

    return {
      forward: kbForward,
      backward: kbBackward,
      left: kbLeft,
      right: kbRight,
      fire,
      firePressed,
      touchActive: this.touchJoy.active && this.touchJoy.mag > 0.12,
      touchAngle: Math.round(this.touchJoy.angle * 1000) / 1000,
      touchMag: Math.round(this.touchJoy.mag * 100) / 100,
    };
  }
}
