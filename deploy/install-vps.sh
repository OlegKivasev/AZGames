#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/az-game"
SERVICE_NAME="az-game"

echo "=== Installing dependencies (Node.js 20 + Nginx) ==="
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

if ! command -v nginx >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y nginx
fi

echo "=== Installing npm packages ==="
cd "$APP_DIR"
npm install --omit=dev

echo "=== Configuring systemd service ==="
cat >/etc/systemd/system/${SERVICE_NAME}.service <<'EOF'
[Unit]
Description=AZ v2.1 Online Tank Game Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/az-game
Environment=PORT=3000
Environment=HOST=127.0.0.1
ExecStart=/usr/bin/node /opt/az-game/server/index.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

echo "=== Configuring Nginx reverse proxy with WebSocket support ==="
cat >/etc/nginx/sites-available/az-game <<'EOF'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF

rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/az-game /etc/nginx/sites-enabled/az-game
nginx -t
systemctl enable nginx
systemctl restart nginx

if command -v ufw >/dev/null 2>&1; then
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
fi

sleep 1
echo "=== Health Check ==="
curl -fsS http://127.0.0.1/api/health
echo ""
echo "=== AZ v2.1 deployed successfully! ==="
