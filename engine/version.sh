# The engine Circle ships on Apple Silicon: stock CEF plus patch.py.
# Sourced by the scripts here. After changing it, build, package and upload.
CEF_VERSION=154.0.34          # must match cef-dll-sys in Cargo.lock
CEF_BRANCH=8037               # the Chromium branch of that CEF version
CEF_COMMIT=14c5a089e8452874cb1a556dc3fde26ed2d87723
CHROMIUM_VERSION=154.0.8037.98
REVISION=1                    # raise it when only patch.py or the flags change
ENGINE_TAG="engine-$CEF_VERSION-$REVISION"
ENGINE_FILE="circle-$ENGINE_TAG-macos-arm64.tar.xz"
ENGINE_URL="https://github.com/dobrinov/circle/releases/download/$ENGINE_TAG/$ENGINE_FILE"
