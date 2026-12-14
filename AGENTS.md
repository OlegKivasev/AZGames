# AZ (version 2.1) — Project & Server Deploy Guide

## Production Server (VPS)
- **Domain:** `http://azgames.kovlab.com`
- **Host / IP:** `185.88.37.182`
- **SSH:** `root@185.88.37.182` (port `22`, key auth via `~/.ssh/id_ed25519`)
- **App directory on VPS:** `/opt/az-game` (git clone of `https://github.com/OlegKivasev/AZGames.git`, branch `main`)
- **Systemd service:** `az-game.service` (`127.0.0.1:3000`)
- **Reverse proxy:** Nginx `/etc/nginx/sites-available/az-game` (port `80` with WebSocket upgrade headers -> `127.0.0.1:3000`)
- **Health endpoint:** `http://azgames.kovlab.com/api/health`
- **IMPORTANT:** Do **NOT** touch port `443` or `xray` running on the VPS!

## Architecture
- `shared/constants.js` — game physics, weapon parameters, colors
- `shared/maze.js` — random connected rectangular maze generator & BFS pathfinder
- `shared/physics.js` — tank OBB vs walls, sub-stepped bullet ricochet, bouncing laser raycast
- `shared/engine.js` — authoritative game simulation (normal 1-bullet cap, Homing Missile, Gatling Gun, Laser, Frag Bomb, 4s round delay, tie handling, optional Bot AI)
- `server/index.js` — Express + WebSocket multiplayer room server (60Hz sim / 30Hz snapshots)
- `public/js/renderer.js` — HTML5 Canvas renderer (strictly defaults to Classic AZ v2.1; optional HD PNG tanks & HD power-up icons via Customization modal)
- `public/js/controls.js` — Local 2P/3P (`ESDF+Q`, `Arrows+M`, `Mouse`), Online Desktop, and Mobile touch-drag joystick + Fire button
- `public/js/main.js` — state machine, responsive orientation sync, customization persistence (`localStorage`)
- `tests/engine.test.mjs` — deterministic engine/weapon/regression test suite (`npm test`)

## Standard Edit & Auto-Deploy Workflow (for AI Agent or Developer)
1. Make code changes and run tests locally:
   ```powershell
   npm test
   ```
2. Commit and push to `origin main`, then pull & restart on VPS (or run the one-command script):
   - **Windows PowerShell:**
     ```powershell
     .\deploy\deploy.ps1 "Describe your change"
     ```
   - **macOS / Linux:**
     ```bash
     ./deploy/deploy.sh "Describe your change"
     ```
   - **Manual SSH pull on VPS:**
     ```bash
     ssh -i ~/.ssh/id_ed25519 root@185.88.37.182 "cd /opt/az-game && git pull origin main && npm install --omit=dev --silent && systemctl restart az-game && curl -fsS http://127.0.0.1/api/health"
     ```

## Setup on a New PC
1. Clone the repo:
   ```bash
   git clone https://github.com/OlegKivasev/AZGames.git
   cd AZGames && npm install
   ```
2. Copy your private SSH key (`id_ed25519` and `id_ed25519.pub`) into `~/.ssh/` (Windows: `C:\Users\<USER>\.ssh\id_ed25519`) — **never commit private keys or passwords into GitHub** (the repo is public).
3. Optionally copy `deploy/server.env.example` to `deploy/server.env` (gitignored).
4. Test SSH access:
   ```bash
   ssh -i ~/.ssh/id_ed25519 root@185.88.37.182 "curl -fsS http://127.0.0.1/api/health"
   ```
