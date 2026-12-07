#!/bin/bash
cd "$(dirname "$0")/.."
set -euo pipefail

# Extract version from package.json
if [ -f "package.json" ]; then
    VERSION=$(grep -o '"version": "[^"]*"' package.json | cut -d'"' -f4)
else
    VERSION="unknown"
fi

if TZ='Asia/Tokyo' date +%z 2>/dev/null | grep -q '^+0900$'; then
    BUILD_TZ='Asia/Tokyo'
else
    BUILD_TZ='JST-9'
fi

# Service Worker の CACHE_NAME は、バージョン＋配信ファイルの中身の印にする。
# 中身が変われば必ず変わる（sw.js が変わらないと、入れた端末は古い版を出し続ける）。
# scripts/test.sh の最初の段「Service Worker の版」が、この印と中身が合っているかを確かめる
CONTENT_HASH=$(node tools/check_sw_version.js hash)
CACHE_NAME="tana-v${VERSION}-${CONTENT_HASH}"

# 中身が前回から変わっていなければ、version.js（ビルド日時）も書き換えない。
# version.js は印から外しているので、日時だけ変えても入れた端末には届かず、画面の「Build:」と配信がずれる
if grep -q "const CACHE_NAME = '${CACHE_NAME}'" local_app/sw.js && [ -f local_app/version.js ]; then
    echo "配信ファイルは前回の版から変わっていません（CACHE_NAME: ${CACHE_NAME}）。version.js・sw.js はそのまま"
    exit 0
fi

BUILD_TIME=$(TZ="$BUILD_TZ" date "+%Y-%m-%d %H:%M:%S JST")

echo "Generating version.js with Version: $VERSION, Build Time: $BUILD_TIME"

cat > local_app/version.js <<EOF
window.APP_INFO = {
    version: "$VERSION",
    buildTime: "$BUILD_TIME"
};
EOF

sed -i "s|const CACHE_NAME = 'tana-[^']*'|const CACHE_NAME = '${CACHE_NAME}'|" local_app/sw.js
echo "Updated sw.js CACHE_NAME: ${CACHE_NAME}"
# 書き換えが効いたか（sed の型が sw.js と合わなくなっていないか）を確かめる
node tools/check_sw_version.js check
