#!/usr/bin/env bash
# Long-running host supervisor (GitHub Actions runner or any Linux box).
# Keeps Lavalink alive, restarts the bot if it crashes, and ends the session
# cleanly a few minutes before the next scheduled run so state can be saved.
set -u
cd "$(dirname "$0")/.."

log() { printf '[host %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

cleanup() {
  log "shutting down"
  if [ -n "${LAVALINK_SUPERVISOR_PID:-}" ]; then kill "$LAVALINK_SUPERVISOR_PID" 2>/dev/null; fi
  pkill -f 'Lavalink.jar' 2>/dev/null
  exit 0
}
trap cleanup INT TERM

# Lavalink supervisor: restarts the music engine if it ever exits.
(
  while true; do
    log "starting Lavalink"
    npm run --silent lavalink:start
    log "Lavalink exited (code $?); restarting in 5s"
    sleep 5
  done
) >> lavalink-host.log 2>&1 &
LAVALINK_SUPERVISOR_PID=$!

PW="${LAVALINK_PASSWORD:-youshallnotpass}"
ready=0
for _ in $(seq 1 90); do
  if curl -sf -m 2 -H "Authorization: $PW" -o /dev/null http://127.0.0.1:2333/version; then ready=1; break; fi
  if ! kill -0 "$LAVALINK_SUPERVISOR_PID" 2>/dev/null; then log "Lavalink supervisor stopped"; exit 1; fi
  sleep 2
done
if [ "$ready" != 1 ]; then
  log "Lavalink did not become ready in time"
  tail -40 lavalink-host.log
  exit 1
fi
log "Lavalink is ready on port 2333"

DURATION_MIN="${HOST_DURATION_MINUTES:-357}"
DURATION_S=$((DURATION_MIN * 60))
BOT_LOG="bot-host.log"

# Bot supervisor: restart on crashes, stop on clean exit, repeated failure or time limit.
attempt=0
FINAL_CODE=0
while true; do
  attempt=$((attempt + 1))
  timeout --signal=TERM "${DURATION_S}s" node dist/index.js 2>&1 | tee -a "$BOT_LOG"
  code=${PIPESTATUS[0]}
  log "bot exited with code $code (attempt $attempt)"
  if [ "$code" -eq 124 ] || [ "$code" -eq 143 ]; then
    log "session time limit reached (${DURATION_MIN}m) - exiting so state can be saved"
    break
  fi
  if [ "$code" -eq 0 ] || [ "$attempt" -ge 30 ]; then
    FINAL_CODE=$code
    break
  fi
  sleep 10
done

if [ -n "${LAVALINK_SUPERVISOR_PID:-}" ]; then kill "$LAVALINK_SUPERVISOR_PID" 2>/dev/null; fi
pkill -f 'Lavalink.jar' 2>/dev/null
exit "$FINAL_CODE"
