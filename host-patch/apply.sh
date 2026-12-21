#!/usr/bin/env bash
#
# apply.sh - inject the Orca cost HUD into the installed desktop app.
#
#   bash apply.sh                    # patch /Applications/Orca.app
#   ORCA_APP=/tmp/OrcaTest.app bash apply.sh
#
# What it does:
#   1. backs up Contents/Resources/app.asar (and the unpacked index.html)
#      into host-patch/backup/ (only the first time per app version)
#   2. unpacks app.asar into a temp dir with asar.mjs
#   3. injects <script defer src="./cost-hud.js"></script> before </head>
#      in out/renderer/index.html, adds out/renderer/cost-hud.js
#   4. repacks, verifies the new archive with `asar.mjs list`, and extracts
#      the patched index.html again for verification
#   5. atomically replaces app.asar + the unpacked index.html/cost-hud.js
#   6. updates Info.plist ElectronAsarIntegrity (sha256 of the asar header,
#      otherwise Electron refuses to start the modified archive)
#   7. ad-hoc re-signs the bundle (Gatekeeper will no longer trust it) and
#      verifies the signature
#
# It never kills a running Orca: quit and relaunch the app yourself.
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
[ -n "$NODE" ] || die "node is required (install Node.js or run from a machine that has it)"
[ -f "$SCRIPT_DIR/asar.mjs" ] || die "missing $SCRIPT_DIR/asar.mjs"
[ -f "$SCRIPT_DIR/cost-hud.js" ] || die "missing $SCRIPT_DIR/cost-hud.js"
[ -f "$ASAR" ] || die "not found: $ASAR (set ORCA_APP if Orca lives elsewhere)"
[ -f "$INDEX" ] || die "not found: $INDEX"
[ -d "$RENDERER" ] || die "not found: $RENDERER"
WRITE_HINT="macOS may block writes to /Applications via Privacy & Security -> App Management (grant it to your terminal), or the app may be owned by another user (fix ownership / run with sudo)"
[ -w "$RES" ] || die "no write permission for $RES. $WRITE_HINT"
[ -w "$RENDERER" ] || die "no write permission for $RENDERER. $WRITE_HINT"
[ -w "$PLIST" ] || die "no write permission for $PLIST. $WRITE_HINT"
bash "$SCRIPT_DIR/require-closed.sh" "$APP"

# ---------------------------------------------------------------- lock ----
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

TMP=""
cleanup() {
  if [ -n "$TMP" ]; then rm -rf "$TMP"; fi
  if [ "$LOCK_HELD" -eq 1 ]; then rm -rf "$LOCK"; fi
  return 0
}
INSTALLED=0
rollback() {
  note "!! apply failed after install; rolling back from backup"
  if [ -f "$BACKUP_ASAR" ]; then
    cp -p "$BACKUP_ASAR" "$RES/.app.asar.rollback" && mv -f "$RES/.app.asar.rollback" "$ASAR"
  fi
  if [ -f "$BACKUP_INDEX" ]; then
    cp -p "$BACKUP_INDEX" "$RENDERER/.index.html.rollback" && mv -f "$RENDERER/.index.html.rollback" "$INDEX"
  fi
  rm -f "$RENDERER/cost-hud.js"
  if [ -f "$BACKUP_ASAR" ] && [ -f "$PLIST" ]; then
    local h
    h="$("$NODE" "$SCRIPT_DIR/asar.mjs" hash "$ASAR" 2>/dev/null || true)"
    [ -n "$h" ] && update_plist "$h" || true
  fi
  bash "$SCRIPT_DIR/sign.sh" "$APP" >/dev/null 2>&1 || true
  note "!! rollback done; Orca should be back to its original state"
}
on_exit() {
  local code=$?
  if [ "$code" -ne 0 ] && [ "$INSTALLED" -eq 1 ]; then rollback; fi
  cleanup
  exit "$code"
}
trap on_exit EXIT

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

# ------------------------------------------------------------ idempotency --
if grep -qF "$MARKER" "$INDEX" 2>/dev/null; then
  note "already patched: $INDEX contains $MARKER"
  [ -f "$BACKUP_ASAR" ] || die "index.html is patched but $BACKUP_ASAR is missing; refusing to continue"
  note "nothing to do."
  note "restore with: bash \"$SCRIPT_DIR/restore.sh\""
  exit 0
fi

# --------------------------------------------------------------- backup ---
mkdir -p "$BACKUP_DIR"
CUR_SHA="$(shasum -a 256 "$ASAR" | awk '{print $1}')"
if [ -f "$BACKUP_ASAR" ]; then
  ORIG_VER="$(sed -n 's/^version=//p' "$ORIGINAL_TXT" 2>/dev/null | head -1 || true)"
  ORIG_SHA="$(sed -n 's/^asar_sha256=//p' "$ORIGINAL_TXT" 2>/dev/null | head -1 || true)"
  if { [ -n "$ORIG_VER" ] && [ "$ORIG_VER" != "$CURRENT_VER" ]; } || { [ -n "$ORIG_SHA" ] && [ "$ORIG_SHA" != "$CUR_SHA" ]; }; then
    suffix="${ORIG_VER:-unknown}-$(date +%Y%m%d%H%M%S)"
    note "app changed since last backup (version ${ORIG_VER:-?} -> $CURRENT_VER); rotating backup to *.${suffix}"
    mv -f "$BACKUP_ASAR" "$BACKUP_ASAR.$suffix"
    [ -f "$BACKUP_INDEX" ] && mv -f "$BACKUP_INDEX" "$BACKUP_INDEX.$suffix"
    [ -f "$ORIGINAL_TXT" ] && mv -f "$ORIGINAL_TXT" "$BACKUP_DIR/ORIGINAL.$suffix.txt"
  fi
fi
if [ ! -f "$BACKUP_ASAR" ]; then
  note "backing up $ASAR -> $BACKUP_ASAR"
  cp -p "$ASAR" "$BACKUP_ASAR.part"
  mv -f "$BACKUP_ASAR.part" "$BACKUP_ASAR"
  note "backing up $INDEX -> $BACKUP_INDEX"
  cp -p "$INDEX" "$BACKUP_INDEX.part"
  mv -f "$BACKUP_INDEX.part" "$BACKUP_INDEX"
  {
    printf 'version=%s\n' "$CURRENT_VER"
    printf 'asar_sha256=%s\n' "$CUR_SHA"
    printf 'header_sha256=%s\n' "$("$NODE" "$SCRIPT_DIR/asar.mjs" hash "$ASAR")"
    printf 'index_sha256=%s\n' "$(shasum -a 256 "$INDEX" | awk '{print $1}')"
    printf 'created=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$ORIGINAL_TXT"
else
  note "using existing backup $BACKUP_ASAR"
fi

# ---------------------------------------------------------------- unpack ---
TMP="$(mktemp -d "${TMPDIR:-/tmp}/orca-cost-hud.work.XXXXXX")"
note "unpacking $ASAR -> $TMP/extract"
"$NODE" "$SCRIPT_DIR/asar.mjs" unpack "$ASAR" "$TMP/extract" >/dev/null
[ -f "$TMP/extract/out/renderer/index.html" ] || die "unpack did not produce out/renderer/index.html"

# --------------------------------------------------------------- inject ---
# The inline script is the whole point: a file:// page loaded from inside app.asar
# cannot execute an external <script src="./cost-hud.js"> (Chromium resolves the
# relative path back into the archive, so the file never runs). An inline script
# in the already-unpacked index.html always runs, and needs no extra asar entry.
note "inlining cost-hud.js into the renderer index.html"
"$NODE" - "$TMP/extract/out/renderer/index.html" "$SCRIPT_DIR/cost-hud.js" <<'NODE'
const fs = require('fs');
const [page, script] = process.argv.slice(2);
const marker = 'id="orca-cost-hud"';
let html = fs.readFileSync(page, 'utf8');
if (html.includes(marker)) {
  console.log('index.html already contains the marker; aborting');
  process.exit(2);
}
const js = fs.readFileSync(script, 'utf8');
if (js.includes('</script')) {
  console.error('cost-hud.js contains "</script" and cannot be inlined');
  process.exit(4);
}
const i = html.indexOf('</head>');
if (i < 0) {
  console.error('index.html has no </head>');
  process.exit(3);
}
// Keep the original indentation in front of </head>.
let at = i;
while (at > 0 && (html[at - 1] === ' ' || html[at - 1] === '\t')) at -= 1;
const open = '    <script id="orca-cost-hud" data-orca-cost-hud="1">\n';
const close = '\n    </script>\n';
fs.writeFileSync(page, html.slice(0, at) + open + js + close + html.slice(at));
NODE
note "index.html now contains:"
grep -n -B2 -A1 'orca-cost-hud' "$TMP/extract/out/renderer/index.html" | head -8

# ------------------------------------------------------------------ pack --
note "repacking $TMP/app.asar"
"$NODE" "$SCRIPT_DIR/asar.mjs" pack "$TMP/extract" "$TMP/app.asar"
NEW_HASH="$("$NODE" "$SCRIPT_DIR/asar.mjs" hash "$TMP/app.asar")"
note "new asar header sha256: $NEW_HASH"

# ---------------------------------------------------------------- verify ---
note "verifying the repacked archive"
"$NODE" "$SCRIPT_DIR/asar.mjs" list "$TMP/app.asar" | grep -F 'out/renderer/index.html' >/dev/null \
  || die "verification failed: index.html missing from new archive"
"$NODE" "$SCRIPT_DIR/asar.mjs" unpack "$TMP/app.asar" "$TMP/verify" --unpacked-dir "$TMP/extract" >/dev/null
cmp -s "$TMP/extract/out/renderer/index.html" "$TMP/verify/out/renderer/index.html" \
  || die "verification failed: extracted index.html differs from the injected file"
grep -qF 'id="orca-cost-hud"' "$TMP/verify/out/renderer/index.html" \
  || die "verification failed: injected script tag missing from the packed archive"
note "list confirmed: out/renderer/index.html carries the inline HUD"

# --------------------------------------------------------------- install ---
# Packing and verification take time. Check again before touching the bundle.
bash "$SCRIPT_DIR/require-closed.sh" "$APP"
INSTALLED=1
note "removing any leftover external cost-hud.js (old scheme)"
rm -f "$RENDERER/cost-hud.js"

note "installing patched index.html -> $INDEX"
cp -p "$TMP/verify/out/renderer/index.html" "$RENDERER/.index.html.tmp"
chmod 644 "$RENDERER/.index.html.tmp"
mv -f "$RENDERER/.index.html.tmp" "$INDEX"

note "installing patched app.asar -> $ASAR"
cp -p "$TMP/app.asar" "$RES/.app.asar.tmp"
chmod 644 "$RES/.app.asar.tmp"
mv -f "$RES/.app.asar.tmp" "$ASAR"

update_plist "$NEW_HASH"

note "re-signing ad-hoc (original Developer ID signature is gone after the edit)"
note "  bash sign.sh \"$APP\"   (ad-hoc + disable-library-validation)"
bash "$SCRIPT_DIR/sign.sh" "$APP"
note "  codesign --verify --deep --strict --verbose=2 \"$APP\""
codesign --verify --deep --strict "$APP"

INSTALLED=0
note ""
note "done: cost HUD injected."
note "you can now launch Orca."
note "the HUD is a small readout at the right end of the composer's bottom toolbar row,"
note "plus a small cost footer under every agent reply."
note "restore with: bash \"$SCRIPT_DIR/restore.sh\""
