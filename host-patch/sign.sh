#!/usr/bin/env bash
# Re-sign Orca after its resources were modified.
#
# Why this is not just `codesign --force --deep --sign -`:
#   * Modifying Resources invalidates the Developer ID signature, so the app must
#     be signed ad-hoc. Ad-hoc has no Team ID, which makes the hardened runtime's
#     library validation reject the nested Electron Framework at launch
#     ("mapping process and mapped file (non-platform) have different Team IDs").
#     The fix is `com.apple.security.cs.disable-library-validation` on *every*
#     bundle that maps a framework, which is what this script adds.
#   * Each nested bundle keeps its own entitlements (JIT, unsigned executable
#     memory, device access); replacing them with the main app's list breaks the
#     renderer sandbox.
#
# Usage: sign.sh [/Applications/Orca.app]
set -euo pipefail

APP="${1:-/Applications/Orca.app}"
[ -d "$APP" ] || { printf 'error: %s is not an app bundle\n' "$APP" >&2; exit 1; }
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
bash "$SCRIPT_DIR/require-closed.sh" "$APP"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Bundles that load Electron.framework / keep the Chromium sandbox alive.
BUNDLES=(
  "Contents/Frameworks/Electron Framework.framework"
  "Contents/Frameworks/Mantle.framework"
  "Contents/Frameworks/ReactiveObjC.framework"
  "Contents/Frameworks/Squirrel.framework"
  "Contents/Frameworks/Orca Helper.app"
  "Contents/Frameworks/Orca Helper (Renderer).app"
  "Contents/Frameworks/Orca Helper (GPU).app"
  "Contents/Frameworks/Orca Helper (Plugin).app"
  "Contents/Helpers/Orca Agents.app"
  "Contents/MacOS/Orca"
)

for bundle in "${BUNDLES[@]}"; do
  target="$APP/$bundle"
  [ -e "$target" ] || continue
  ent="$TMP/ent.plist"
  rm -f "$ent"
  if codesign -d --entitlements :- "$target" >"$ent" 2>/dev/null && [ -s "$ent" ]; then
    /usr/libexec/PlistBuddy -c "Add :com.apple.security.cs.disable-library-validation bool true" "$ent" >/dev/null 2>&1 || true
    codesign --force --sign - --entitlements "$ent" --preserve-metadata=identifier,flags "$target" >/dev/null 2>&1
  else
    codesign --force --sign - --preserve-metadata=identifier,flags "$target" >/dev/null 2>&1
  fi
  printf '  signed %s\n' "$bundle"
done

# The main bundle last, with its own entitlements plus the exception.
MAIN_ENT="$TMP/main.plist"
codesign -d --entitlements :- "$APP" >"$MAIN_ENT" 2>/dev/null || true
if [ -s "$MAIN_ENT" ]; then
  /usr/libexec/PlistBuddy -c "Add :com.apple.security.cs.disable-library-validation bool true" "$MAIN_ENT" >/dev/null 2>&1 || true
  codesign --force --sign - --entitlements "$MAIN_ENT" --preserve-metadata=identifier,flags "$APP" >/dev/null 2>&1
else
  codesign --force --sign - --preserve-metadata=identifier,flags "$APP" >/dev/null 2>&1
fi
printf '  signed %s\n' "$(basename "$APP")"

codesign --verify --deep --strict "$APP" >/dev/null 2>&1 && printf 'code signature: valid\n'
