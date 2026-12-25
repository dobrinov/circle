#!/bin/bash
# Builds Circle's engine for Apple Silicon. The first run downloads about
# 47 GB of source and compiles for about 2 hours; needs Xcode.
#   engine/build.sh <work-dir>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/version.sh"
[ $# = 1 ] || { echo "usage: $0 <work-dir>" >&2; exit 2; }
mkdir -p "$1"; work="$(cd "$1" && pwd)"
export DEPOT_TOOLS_METRICS=0 CEF_ENABLE_ARM64=1

curl -sSfL "https://raw.githubusercontent.com/chromiumembedded/cef/$CEF_COMMIT/tools/automate/automate-git.py" \
  -o "$work/automate-git.py"

# Runs CEF's build tool, keeping the Mac awake and stopping before the disk fills.
automate() {
  caffeinate -ims python3 "$work/automate-git.py" --download-dir="$work/src" \
    --depot-tools-dir="$work/depot_tools" --branch="$CEF_BRANCH" --checkout="$CEF_COMMIT" \
    --arm64-build --no-chromium-history "$@" &
  local job=$!
  while kill -0 "$job" 2>/dev/null; do
    if [ "$(df -g "$work" | awk 'END { print $4 }')" -lt 10 ]; then
      echo "Stopped: less than 10 GB free" >&2
      pkill -TERM -P "$job" || true; kill "$job" || true
    fi
    sleep 20
  done
  wait "$job"
}

# A clean checkout for each version; an existing one is built as it is.
stamp="$work/source-version"
if [ "$(cat "$stamp" 2>/dev/null)" != "$CEF_COMMIT" ]; then
  automate --no-build --force-clean
  echo "$CEF_COMMIT" > "$stamp"
fi
python3 "$here/patch.py" "$work/src/chromium/src"

# proprietary_codecs: accept H.264 and AAC. ffmpeg_branding=Chromium and
# media_use_openh264=false: but contain no decoder or encoder for them.
export GN_DEFINES="is_official_build=true proprietary_codecs=true ffmpeg_branding=Chromium media_use_openh264=false symbol_level=0"
automate --no-update --force-build --no-debug-build --build-target=cefsimple \
  --minimal-distrib-only --no-distrib-symbols --no-distrib-docs --with-pgo-profiles
echo "Built. Now: engine/package.sh $work"
