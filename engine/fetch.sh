#!/bin/bash
# Puts the engine Circle ships on Apple Silicon into <dir>, for CEF_PATH.
#   engine/fetch.sh <dir> [archive]     (archive: a local file, not a download)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/version.sh"
[ $# -ge 1 ] || { echo "usage: $0 <dir> [archive]" >&2; exit 2; }
dir="$1"; sum="$(cat "$here/sha256.txt")"

# A mismatched engine would make cef-dll-sys quietly fetch the stock one.
wanted="$(grep -A1 '^name = "cef-dll-sys"' "$here/../Cargo.lock" | sed -n 's/^version = ".*+\(.*\)"/\1/p')"
if [ "$wanted" != "$CEF_VERSION" ]; then
  echo "Cargo.lock wants CEF $wanted but engine/ is $CEF_VERSION: rebuild the engine (engine/README.md)" >&2
  exit 1
fi
if [ "$(cat "$dir/engine-sha256.txt" 2>/dev/null)" = "$sum" ]; then
  echo "Engine $ENGINE_TAG is already in $dir"; exit 0
fi
if [ -e "$dir" ] && [ -n "$(ls -A "$dir")" ]; then
  echo "$dir holds something else; give an empty or new folder" >&2; exit 1
fi

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
archive="${2:-$tmp/$ENGINE_FILE}"
[ $# -ge 2 ] || curl -fL --retry 3 -sS -o "$archive" "$ENGINE_URL"
echo "$sum  $archive" | shasum -a 256 -c -
mkdir -p "$dir"
tar -xJf "$archive" -C "$dir"
echo "$sum" > "$dir/engine-sha256.txt"
echo "Engine $ENGINE_TAG is in $dir"
