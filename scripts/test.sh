#!/bin/bash
# 全テスト（ユニット＋タイムゾーンを変えたユニット＋E2E）を期限付きで回す入口。CI もこれを使う。
#
#   bash scripts/test.sh
#
# 環境変数:
#   TEST_TIMEOUT_SEC   1段あたりの期限（既定 900 秒）。超えたら止めて失敗にする
#   COMPOSE_PROJECT_NAME / TANA_SUBNET / TANA_APP_IP / TANA_PORT  他の環境と衝突させないときに指定
cd "$(dirname "$0")/.."
set -euo pipefail

TEST_TIMEOUT_SEC="${TEST_TIMEOUT_SEC:-900}"

# 終わりに docker compose down で片付けるので、ほかの起動（build.sh・別の worktree）と同じ
# プロジェクト名にしない。指定が無ければ build.sh と同じくパスから作り、名前の頭だけ変える
if [ -z "${COMPOSE_PROJECT_NAME:-}" ]; then
  export COMPOSE_PROJECT_NAME="tanatest_$(python3 -c 'import hashlib, os; print(hashlib.sha1(os.getcwd().encode("utf-8")).hexdigest()[:10])')"
fi
if [ -z "${TANA_SUBNET:-}" ] || [ -z "${TANA_APP_IP:-}" ]; then
  eval "$(python3 - <<'PY'
import hashlib, os
h = hashlib.sha1(os.environ["COMPOSE_PROJECT_NAME"].encode("utf-8")).hexdigest()
oct3 = (int(h[:4], 16) % 200) + 20  # 20..219
print(f'export TANA_SUBNET="172.34.{oct3}.0/24"')
print(f'export TANA_APP_IP="172.34.{oct3}.10"')
PY
)"
fi

cleanup() {
  docker compose down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() {
  local name="$1"; shift
  local started
  started=$(date +%s)
  echo "=== ${name} ==="
  if ! timeout --kill-after=30 "${TEST_TIMEOUT_SEC}" "$@"; then
    echo "!!! ${name} が失敗または ${TEST_TIMEOUT_SEC} 秒の期限切れ" >&2
    exit 1
  fi
  echo "=== ${name}: $(( $(date +%s) - started )) 秒 ==="
}

step "テスト用コンテナのビルド" docker compose build tana-test tana-app
# 期限の日数はタイムゾーンでずれやすいので、UTC より西（ロサンゼルス）でもユニットを回す
step "ユニット（America/Los_Angeles）" docker compose run --rm -e TZ=America/Los_Angeles tana-test npx jest --selectProjects unit --coverage=false
# ユニット（tana.calc.test.js）＋ E2E（e2e.test.js・e2e.workflow.test.js・security.e2e.test.js）
step "ユニット＋E2E" docker compose run --rm tana-test npm test
