#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

DEPLOY_HOST="185.88.37.182"
DEPLOY_PORT="22"
DEPLOY_USER="root"
DEPLOY_DOMAIN="azgames.kovlab.com"
DEPLOY_APP_DIR="/opt/az-game"
DEPLOY_SERVICE="az-game"
DEPLOY_KEY="$HOME/.ssh/id_ed25519"

if [ -f "$SCRIPT_DIR/server.env" ]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/server.env"
  DEPLOY_KEY="${DEPLOY_KEY/#\~/$HOME}"
fi

echo "=== 1. Running unit tests ==="
npm test

echo "=== 2. Pushing to GitHub (origin main) ==="
if [ -n "$(git status --porcelain)" ]; then
  MSG="${1:-Update AZGames ($(date '+%Y-%m-%d %H:%M'))}"
  git add -A
  git commit -m "$MSG"
fi
git push origin main

echo "=== 3. Pulling on VPS ${DEPLOY_HOST} and restarting ${DEPLOY_SERVICE} ==="
ssh -i "$DEPLOY_KEY" -p "$DEPLOY_PORT" -o StrictHostKeyChecking=no "${DEPLOY_USER}@${DEPLOY_HOST}" \
  "cd ${DEPLOY_APP_DIR} && git pull origin main && npm install --omit=dev --silent && systemctl restart ${DEPLOY_SERVICE} && sleep 1 && curl -fsS http://127.0.0.1/api/health && echo '' && git log -1 --oneline"

echo "=== Deployed successfully to http://${DEPLOY_DOMAIN} ==="
