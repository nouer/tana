#!/bin/bash
# アップデートの E2E（local_app/update.e2e.test.js）が配信する「古い版」を git から取り出す。
# 取り出し先は local_app/test-fixtures/old-versions/<コミット>/（git では追わない・配信しない）。
#
#   bash scripts/prepare_old_versions.sh
#
# 版を足すときは OLD_VERSIONS にコミットを足す（新しい順。先頭が「1つ前の本番」）。
# CI では actions/checkout に fetch-depth: 0 が要る（古いコミットを取り出すため）
cd "$(dirname "$0")/.."
set -euo pipefail

# コミット  説明
OLD_VERSIONS=(
  "8f09765 1つ前の版（2026-12-07・第3回の改修の最後の版。お知らせのトーストが案内を覆う）"
  "ea90739 2つ前の版（2026-12-06・第2回の改修の最後の版）"
  "eaceee8 3つ前の版（2026-12-06・第2回の改修の途中の版）"
  "d4a17a5 第2回の改修の前の版（2026-12-05・セキュリティヘッダー無し）"
  "7281e8b 2026-03-14 の版（12-05 まで配信が続いた版）"
)

DEST=local_app/test-fixtures/old-versions
mkdir -p "$DEST"
# 同じフォルダから test.sh を並行して回しても、取り出しと一覧の書き込みが重ならないようにする
exec 9>"$DEST/.lock"
flock 9
manifest="["
for entry in "${OLD_VERSIONS[@]}"; do
  commit="${entry%% *}"
  label="${entry#* }"
  dir="$DEST/$commit"
  if [ ! -f "$dir/.complete" ]; then
    rm -rf "${dir:?}"
    mkdir -p "$dir"
    git archive "$commit" local_app | tar -x --strip-components=1 -C "$dir"
    # 古い版のテストは要らない（jest に拾わせない。package.json の testPathIgnorePatterns でも外している）
    find "$dir" -maxdepth 1 \( -name '*.test.js' -o -name 'e2e.helpers.js' \) -delete
    rm -rf "${dir:?}/test-fixtures"
    touch "$dir/.complete"
  fi
  [ "$manifest" = "[" ] || manifest+=","
  manifest+="{\"commit\":\"$commit\",\"label\":\"$label\"}"
done
manifest+="]"
# 一覧は書き終えてから置き換える（読む側が書きかけを読まない）
echo "$manifest" > "$DEST/versions.json.tmp.$$"
mv -f "$DEST/versions.json.tmp.$$" "$DEST/versions.json"
echo "古い版を用意しました: $(echo "${OLD_VERSIONS[@]}" | grep -o '[0-9a-f]\{7\} ' | tr -d '\n')"
