#!/usr/bin/env bash
# macOS reports the executable path without arguments in the comm column.
# Check the target bundle, so a running desktop does not block work on a copy.
set -euo pipefail
target="$(CDPATH= cd -P -- "${1:?missing Orca app path}/Contents/MacOS" && pwd -P)/Orca"
processes="$(/bin/ps -axww -o comm=)" || {
  printf 'error: cannot check whether Orca is running. Aborting.\n' >&2
  exit 1
}
if [[ $'\n'"$processes"$'\n' == *$'\n'"$target"$'\n'* ]]; then
  printf 'error: Orca is running (%s). Quit Orca with Command-Q before changing this bundle.\n' "$target" >&2
  exit 1
fi
