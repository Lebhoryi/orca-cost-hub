#!/usr/bin/env bash
#
# relaunch.sh - quit Orca, inject the host patch, start Orca again.
#
#   bash relaunch.sh
#
# Use this when apply.sh refuses to touch the bundle because Orca is running.
# Run it from a Terminal window (not from inside Orca): the Terminal survives
# Orca quitting, so the patch still gets applied.
#
# Output: /tmp/orca-cost-hud-relaunch.log next to this script's own log line.
set -uo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP="${ORCA_APP:-/Applications/Orca.app}"
LOG="${TMPDIR:-/tmp}/orca-cost-hud-relaunch.log"

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG"; }

: >"$LOG"

# Close the Terminal.app tab this script runs in: after a successful relaunch it
# has nothing left to show. Failures keep the window open so the log stays readable.
# Opt out with ORCA_COST_HUD_KEEP_TERMINAL=1.
close_host_terminal() {
  [ "${TERM_PROGRAM:-}" = "Apple_Terminal" ] || return 0
  [ "${ORCA_COST_HUD_KEEP_TERMINAL:-0}" = "1" ] && return 0
  local tty_path
  tty_path="$(tty 2>/dev/null || true)"
  case "$tty_path" in
    /dev/*) ;;
    *) return 0 ;;
  esac
  sleep 1
  osascript >/dev/null 2>&1 <<OSA || true
tell application "Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      try
        set tp to tty of t
        if tp is "${tty_path}" then
          close w saving no
          return
        end if
      end try
    end repeat
  end repeat
end tell
OSA
}

say "== relaunch start (app: $APP)"

if pgrep -f "$APP/Contents/MacOS/Orca" >/dev/null 2>&1; then
  say "asking Orca to quit"
  osascript -e 'tell application "Orca" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 40); do
    pgrep -f "$APP/Contents/MacOS/Orca" >/dev/null 2>&1 || break
    sleep 0.5
  done
  if pgrep -f "$APP/Contents/MacOS/Orca" >/dev/null 2>&1; then
    say "Orca did not quit in 20 s; aborting without touching the bundle"
    exit 1
  fi
  say "Orca quit"
else
  say "Orca was not running"
fi

# Restore first: apply.sh rotates the pristine backup when the installed archive
# looks patched, which would leave no way back.
if [ -f "$SCRIPT_DIR/backup/app.asar.orig" ]; then
  say "restoring the pristine bundle (keeps the backup trustworthy)"
  bash "$SCRIPT_DIR/restore.sh" >>"$LOG" 2>&1 || say "restore reported an error (continuing)"
fi

say "applying the patch"
if ! bash "$SCRIPT_DIR/apply.sh" >>"$LOG" 2>&1; then
  say "apply failed - leaving Orca closed so nothing half-patched is launched"
  tail -5 "$LOG" | sed 's/^/  /'
  exit 1
fi
say "patch applied"

say "starting Orca"
open -a "$APP" >/dev/null 2>&1 || open "$APP"
say "== relaunch done"
close_host_terminal
