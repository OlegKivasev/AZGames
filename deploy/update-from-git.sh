#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/OlegKivasev/AZGames.git"
APP_DIR="/opt/az-game"

if [ ! -d "$APP_DIR/.git" ]; then
  echo "Initializing git repository in $APP_DIR from $REPO_URL..."
  cd "$APP_DIR"
  git init -b main
  git remote add origin "$REPO_URL"
  git fetch origin main
  git reset --hard origin/main
else
  cd "$APP_DIR"
  git fetch origin main
  git reset --hard origin/main
fi

npm install --omit=dev --silent
systemctl restart az-game
sleep 1
curl -fsS http://127.0.0.1/api/health
echo ""
echo "Updated /opt/az-game from GitHub successfully!"
