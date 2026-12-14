param(
  [string]$CommitMessage = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

# Load deploy/server.env if present, else fall back to defaults
$cfg = @{
  DEPLOY_HOST    = "185.88.37.182"
  DEPLOY_PORT    = "22"
  DEPLOY_USER    = "root"
  DEPLOY_DOMAIN  = "azgames.kovlab.com"
  DEPLOY_APP_DIR = "/opt/az-game"
  DEPLOY_SERVICE = "az-game"
  DEPLOY_KEY     = "$env:USERPROFILE\.ssh\id_ed25519"
}

$envFile = Join-Path $PSScriptRoot "server.env"
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and !$line.StartsWith("#") -and $line.Contains("=")) {
      $parts = $line.Split("=", 2)
      $k = $parts[0].Trim()
      $v = $parts[1].Trim()
      if ($v.StartsWith("~/")) {
        $v = Join-Path $env:USERPROFILE $v.Substring(2)
      }
      $cfg[$k] = $v
    }
  }
}

Write-Host "=== 1. Running unit tests ==="
npm.cmd test
if ($LASTEXITCODE -ne 0) { throw "Tests failed!" }

Write-Host "=== 2. Pushing to GitHub (origin main) ==="
$dirty = git status --porcelain
if ($dirty) {
  if (-not $CommitMessage) {
    $CommitMessage = "Update AZGames ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
  }
  git add -A
  git commit -m $CommitMessage
}
git push origin main

Write-Host "=== 3. Pulling on VPS $($cfg.DEPLOY_HOST) and restarting $($cfg.DEPLOY_SERVICE) ==="
$remoteCmd = "cd $($cfg.DEPLOY_APP_DIR) && git pull origin main && npm install --omit=dev --silent && systemctl restart $($cfg.DEPLOY_SERVICE) && sleep 1 && curl -fsS http://127.0.0.1/api/health && echo '' && git log -1 --oneline"
ssh -i $cfg.DEPLOY_KEY -p $cfg.DEPLOY_PORT -o StrictHostKeyChecking=no "$($cfg.DEPLOY_USER)@$($cfg.DEPLOY_HOST)" $remoteCmd
if ($LASTEXITCODE -ne 0) { throw "Remote deploy failed!" }

Write-Host "=== Deployed successfully to http://$($cfg.DEPLOY_DOMAIN) ==="
