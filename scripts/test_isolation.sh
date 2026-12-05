#!/bin/bash
# scripts/test.sh を同じ作業フォルダから並行して2つ起こしても、Compose のプロジェクト・サブネットが
# 重ならず、先に終わった側の片付けが他方を止めないことを確かめる（実際のテストは走らせない）
cd "$(dirname "$0")/.."
set -uo pipefail

unset COMPOSE_PROJECT_NAME TANA_SUBNET TANA_APP_IP
out_a=$(mktemp)
TANA_TEST_DRY_RUN=6 bash scripts/test.sh >"$out_a" 2>&1 &
pid_a=$!
for _ in $(seq 1 100); do
  grep -q '^COMPOSE_PROJECT_NAME=' "$out_a" && break
  sleep 0.1
done
line_a=$(grep '^COMPOSE_PROJECT_NAME=' "$out_a" || true)
line_b=$(TANA_TEST_DRY_RUN=0 bash scripts/test.sh 2>&1 | grep '^COMPOSE_PROJECT_NAME=' || true)
wait "$pid_a"
rm -f "$out_a"

field() { echo "$1" | tr ' ' '\n' | sed -n "s/^$2=//p"; }
fail=0
echo "A: ${line_a}"
echo "B: ${line_b}"
if [ -z "$line_a" ] || [ -z "$line_b" ]; then echo "NG: 値が出ません" >&2; exit 1; fi
if [ "$(field "$line_a" COMPOSE_PROJECT_NAME)" = "$(field "$line_b" COMPOSE_PROJECT_NAME)" ]; then
  echo "NG: 並行の2つが同じ Compose プロジェクトを使う（片方の down が他方を止める）" >&2; fail=1
fi
if [ "$(field "$line_a" TANA_SUBNET)" = "$(field "$line_b" TANA_SUBNET)" ]; then
  echo "NG: 並行の2つが同じサブネットを使う（ネットワークの作成が衝突する）" >&2; fail=1
fi
# 終わったら予約のファイルが残っていない
for line in "$line_a" "$line_b"; do
  oct3=$(field "$line" TANA_SUBNET | cut -d. -f3)
  if [ -e "${TMPDIR:-/tmp}/tana-test-subnets/${oct3}" ]; then
    echo "NG: 終わった実行のサブネットの予約が残っている（${oct3}）" >&2; fail=1
  fi
done
[ "$fail" = 0 ] && echo "OK: 並行の2つは別のプロジェクト・別のサブネット"
exit "$fail"
