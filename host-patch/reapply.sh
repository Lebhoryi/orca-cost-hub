#!/usr/bin/env bash
#
# reapply.sh - after an Orca upgrade wipes the cost HUD, quit Orca, re-apply
# the host patch, then relaunch Orca. Safe to run from inside Orca's own
# terminal if you launch it detached (launchctl submit / Terminal.app):
# the script keeps running after Orca exits.
#
#   bash reapply.sh                # quit -> patch -> relaunch
#   NO_RELAUNCH=1 bash reapply.sh  # quit -> patch only
#   NO_QUIT=1     bash reapply.sh  # assume Orca is already closed
#
# Log: host-patch/backup/reapply.log
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP="${ORCA_APP:-/Applications/Orca.app}"
LOG="$SCRIPT_DIR/backup/reapply.log"
mkdir -p "$SCRIPT_DIR/backup"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

exec >>"$LOG" 2>&1
log "== reapply start (app=$APP)"

if [ "${NO_QUIT:-0}" != "1" ] && pgrep -x Orca >/dev/null 2>&1; then
  log "asking Orca to quit"
  osascript -e 'quit app "Orca"' >/dev/null 2>&1 || true
  for _ in $(seq 1 120); do
    pgrep -x Orca >/dev/null 2>&1 || break
    sleep 0.5
  done
fi

if pgrep -x Orca >/dev/null 2>&1; then
  log "Orca is still running; refusing to patch a live bundle. Quit Orca and re-run."
  exit 1
fi
log "Orca is not running"

ORCA_APP="$APP" bash "$SCRIPT_DIR/apply.sh"
log "apply.sh finished ok"

if [ "${NO_RELAUNCH:-0}" != "1" ]; then
  log "relaunching Orca"
  open -a "$APP" || log "open failed; launch Orca manually"
fi
log "== reapply done"
