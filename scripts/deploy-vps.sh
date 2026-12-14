#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# XPAY Backend — VPS deploy (clean install, Docker)
#
# Idempotent: safe to re-run. Requires .env on the server
# (see docs/DEPLOY-VPS.md). First boot runs migrations + seed.
# ─────────────────────────────────────────────────────────────
set -euo pipefail

REPO_URL="https://github.com/mgjexpert/xpay-backend.git"
APP_DIR="/opt/xpay/backend"
COMPOSE_FILE="docker-compose.yml"

log()  { echo "[deploy] $*"; }
fail() { echo "[deploy] FATAL: $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail "docker not installed (see docs/DEPLOY-VPS.md §prerequisites)"
command -v git    >/dev/null 2>&1 || fail "git not installed"

# 1. Fetch code
if [ -d "$APP_DIR/.git" ]; then
  log "updating $APP_DIR"
  [ -z "$(git -C "$APP_DIR" status --porcelain --untracked-files=no)" ] ||
    fail "tracked files differ on the VPS. Preserve them before deploying."
  git -C "$APP_DIR" fetch origin main
  git -C "$APP_DIR" merge --ff-only origin/main
else
  log "cloning into $APP_DIR"
  sudo mkdir -p "$APP_DIR"
  sudo chown -R "$(id -u):$(id -g)" "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"

# 2. Environment file
[ -f .env ] || fail ".env missing in $APP_DIR — copy .env.example and fill it first (docs/DEPLOY-VPS.md §environment)"

# 3. Secrets sanity (present + shaped correctly; values never printed)
grep -q '^DATABASE_URL=.\+'      .env || fail "DATABASE_URL empty in .env"
grep -q '^JWT_SECRET=.\{32,\}'   .env || fail "JWT_SECRET missing or shorter than 32 chars"
grep -Eq '^ENCRYPTION_MASTER_KEY=[0-9a-fA-F]{64}$' .env || fail "ENCRYPTION_MASTER_KEY must be 64 hex chars (openssl rand -hex 32)"
grep -q '^CHECKOUT_BASE_URL=https\?://.\+' .env || fail "CHECKOUT_BASE_URL must be set"

# 4. Build image
log "building image"
docker compose -f "$COMPOSE_FILE" build

# 5. First boot: migrate + seed inside a one-shot container
if [ ! -f "$APP_DIR/.bootstrapped" ]; then
  log "first boot — running migrations"
  docker compose -f "$COMPOSE_FILE" run --rm --no-deps xpay-api \
    npx prisma migrate deploy

  log "first boot — seeding"
  docker compose -f "$COMPOSE_FILE" run --rm --no-deps xpay-api \
    npm run db:seed

  touch "$APP_DIR/.bootstrapped"
else
  log "subsequent deploy — applying pending migrations"
  docker compose -f "$COMPOSE_FILE" run --rm --no-deps xpay-api \
    npx prisma migrate deploy
fi

# 6. (Re)start
log "starting service"
docker compose -f "$COMPOSE_FILE" up -d

# 7. Health gate
log "waiting for health check"
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8084/api/health >/dev/null 2>&1; then
    log "healthy"
    curl -sS http://127.0.0.1:8084/api/health
    echo
    log "deploy complete"
    exit 0
  fi
  sleep 2
done

fail "health check did not pass within 60s — inspect: docker compose logs xpay-api"
