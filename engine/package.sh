#!/bin/bash
# Packs what build.sh made into <work-dir>/<engine>.tar.xz, in the layout
# cef-dll-sys expects, and records its checksum in sha256.txt.
#   engine/package.sh <work-dir>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/version.sh"
[ $# = 1 ] || { echo "usage: $0 <work-dir>" >&2; exit 2; }
work="$(cd "$1" && pwd)"
name="cef_binary_$CEF_VERSION+g${CEF_COMMIT:0:7}+chromium-${CHROMIUM_VERSION}_macosarm64_minimal"
from="$work/src/chromium/src/cef/binary_distrib/$name"
framework="$from/Release/Chromium Embedded Framework.framework"
binary="$framework/Chromium Embedded Framework"
[ -f "$binary" ] || { echo "No build in $from" >&2; exit 1; }

# Only macOS's decoders may handle H.264 and AAC: none of ours in the engine.
codecs="$work/src/chromium/src/third_party/ffmpeg/chromium/config/Chromium/mac/arm64/libavcodec/codec_list.c"
if grep -qiE "h264|aac|hevc" "$codecs"; then
  echo "FFmpeg was configured with a patented decoder: $codecs" >&2; exit 1
fi
otool -L "$binary" | grep -q VideoToolbox.framework
otool -L "$binary" | grep -q AudioToolbox.framework
[ "$(lipo -archs "$binary")" = arm64 ]

stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
for item in CMakeLists.txt cmake include libcef_dll CREDITS.html LICENSE.txt; do
  cp -Rc "$from/$item" "$stage/"
done
cp -Rc "$framework" "$stage/"
printf '{\n  "type": "minimal",\n  "name": "%s.tar.bz2",\n  "sha1": ""\n}\n' "$name" > "$stage/archive.json"
out="$work/$ENGINE_FILE"
COPYFILE_DISABLE=1 tar --no-xattrs --uid 0 --gid 0 -cf - -C "$stage" . | xz -T4 -6 > "$out"
shasum -a 256 "$out" | cut -d' ' -f1 > "$here/sha256.txt"
echo "$out"; du -h "$out" | cut -f1; cat "$here/sha256.txt"
