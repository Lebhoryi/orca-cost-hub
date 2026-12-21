#!/usr/bin/env bash
#
# restore.sh - undo apply.sh using host-patch/backup/app.asar.orig.
#
#   bash restore.sh
#   ORCA_APP=/tmp/OrcaTest.app bash restore.sh
#
# Restores app.asar + the unpacked renderer index.html, removes cost-hud.js,
# rewrites the ElectronAsarIntegrity hash from the restored archive and
# ad-hoc re-signs the bundle. It never kills a running Orca.
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP="${ORCA_APP:-/Applications/Orca.app}"
ASAR="$APP/Contents/Resources/app.asar"
RES="$APP/Contents/Resources"
UNPACKED="$RES/app.asar.unpacked"
RENDERER="$UNPACKED/out/renderer"
INDEX="$RENDERER/index.html"
PLIST="$APP/Contents/Info.plist"
BACKUP_DIR="$SCRIPT_DIR/backup"
BACKUP_ASAR="$BACKUP_DIR/app.asar.orig"
BACKUP_INDEX="$BACKUP_DIR/index.html.orig"
ORIGINAL_TXT="$BACKUP_DIR/ORIGINAL.txt"
MARKER='id="orca-cost-hud"'
LOCK="${TMPDIR:-/tmp}/orca-cost-hud.lock"
NODE="$(command -v node || true)"
CODESIGN_FLAGS=(--force --deep --sign - --preserve-metadata=entitlements,flags)

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*"; }

[ "$(uname -s)" = "Darwin" ] || die "this patch only works on macOS"
[ -n "$NODE" ] || die "node is required to recompute the asar integrity hash"
[ -f "$PLIST" ] || die "not found: $PLIST (set ORCA_APP if Orca lives elsewhere)"
WRITE_HINT="macOS may block writes to /Applications via Privacy & Security -> App Management (grant it to your terminal), or the app may be owned by another user (fix ownership / run with sudo)"
[ -w "$RES" ] || die "no write permission for $RES. $WRITE_HINT"
[ -w "$RENDERER" ] || die "no write permission for $RENDERER. $WRITE_HINT"
[ -w "$PLIST" ] || die "no write permission for $PLIST. $WRITE_HINT"
bash "$SCRIPT_DIR/require-closed.sh" "$APP"

LOCK_HELD=0
if ! mkdir "$LOCK" 2>/dev/null; then
  if [ -f "$LOCK/pid" ] && kill -0 "$(cat "$LOCK/pid" 2>/dev/null || echo 0)" 2>/dev/null; then
    die "another apply/restore is running (pid $(cat "$LOCK/pid")); wait for it to finish"
  fi
  note "removing stale lock $LOCK"
  rm -rf "$LOCK"
  mkdir "$LOCK" || die "cannot create lock $LOCK"
fi
LOCK_HELD=1
printf '%s\n' "$$" >"$LOCK/pid"
cleanup() {
  if [ "$LOCK_HELD" -eq 1 ]; then rm -rf "$LOCK"; fi
  return 0
}
trap cleanup EXIT

update_plist() {
  local hash="$1"
  if /usr/libexec/PlistBuddy -c "Print :ElectronAsarIntegrity:Resources/app.asar:hash" "$PLIST" >/dev/null 2>&1; then
    /usr/libexec/PlistBuddy -c "Set :ElectronAsarIntegrity:Resources/app.asar:hash $hash" "$PLIST"
    note "Info.plist: ElectronAsarIntegrity:Resources/app.asar:hash = $hash"
  else
    note "Info.plist: no ElectronAsarIntegrity entry (asar integrity validation disabled); nothing to update"
  fi
}

CURRENT_VER="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$PLIST" 2>/dev/null || echo unknown)"
note "Orca app:      $APP"
note "Orca version:  $CURRENT_VER"

if [ ! -f "$BACKUP_ASAR" ]; then
  if ! grep -qF "$MARKER" "$INDEX" 2>/dev/null; then
    CUR_HASH="$("$NODE" "$SCRIPT_DIR/asar.mjs" hash "$ASAR" 2>/dev/null || true)"
    PLIST_HASH="$(/usr/libexec/PlistBuddy -c "Print :ElectronAsarIntegrity:Resources/app.asar:hash" "$PLIST" 2>/dev/null || true)"
    if [ -n "$CUR_HASH" ] && [ "$CUR_HASH" = "$PLIST_HASH" ]; then
      note "nothing to restore: no backup and the app already looks unpatched."
      exit 0
    fi
  fi
  die "backup not found: $BACKUP_ASAR"
fi

ORIG_VER="$(sed -n 's/^version=//p' "$ORIGINAL_TXT" 2>/dev/null | head -1 || true)"
if [ -n "$ORIG_VER" ] && [ "$ORIG_VER" != "$CURRENT_VER" ] && [ "${FORCE:-0}" != "1" ]; then
  die "backup is from Orca $ORIG_VER but the installed app is $CURRENT_VER.
Re-run apply.sh for the new version instead (it rotates the backup), or set FORCE=1 to
restore the old archive anyway (this would downgrade the app)."
fi

REC_SHA="$(sed -n 's/^asar_sha256=//p' "$ORIGINAL_TXT" 2>/dev/null | head -1 || true)"
if [ -n "$REC_SHA" ]; then
  BACKUP_SHA="$(shasum -a 256 "$BACKUP_ASAR" | awk '{print $1}')"
  [ "$REC_SHA" = "$BACKUP_SHA" ] || die "backup is corrupted: $BACKUP_ASAR sha256 $BACKUP_SHA != recorded $REC_SHA"
  note "backup sha256 verified: $BACKUP_SHA"
fi

if [ ! -f "$BACKUP_INDEX" ]; then
  die "backup not found: $BACKUP_INDEX (cannot restore the unpacked renderer index.html)"
fi

bash "$SCRIPT_DIR/require-closed.sh" "$APP"
note "restoring $BACKUP_ASAR -> $ASAR"
cp -p "$BACKUP_ASAR" "$RES/.app.asar.restore"
chmod 644 "$RES/.app.asar.restore"
mv -f "$RES/.app.asar.restore" "$ASAR"

note "restoring $BACKUP_INDEX -> $INDEX"
cp -p "$BACKUP_INDEX" "$RENDERER/.index.html.restore"
chmod 644 "$RENDERER/.index.html.restore"
mv -f "$RENDERER/.index.html.restore" "$INDEX"

note "removing $RENDERER/cost-hud.js"
rm -f "$RENDERER/cost-hud.js"

ORIG_HASH="$("$NODE" "$SCRIPT_DIR/asar.mjs" hash "$ASAR")"
update_plist "$ORIG_HASH"

note "re-signing ad-hoc (preserving entitlements and the hardened-runtime flag)"
note "  bash sign.sh \"$APP\"   (ad-hoc + disable-library-validation)"
bash "$SCRIPT_DIR/sign.sh" "$APP"
note "  codesign --verify --deep --strict --verbose=2 \"$APP\""
codesign --verify --deep --strict "$APP"

note ""
note "done: original app.asar and renderer index.html restored."
note "you can now launch Orca."
