#!/bin/bash
# 全テスト（ユニット＋タイムゾーンを変えたユニット＋E2E）を期限付きで回す入口。CI もこれを使う。
#
#   bash scripts/test.sh
#
# 環境変数:
#   TEST_TIMEOUT_SEC   1段あたりの期限（既定 900 秒）。超えたら止めて失敗にする
#   COMPOSE_PROJECT_NAME / TANA_SUBNET / TANA_APP_IP / TANA_PORT  他の環境と衝突させないときに指定
#   TEST_ORDER_SEEDS   空白区切りの数（例 "1 2 3"）。指定すると最後に「テストの順序」の段を足す:
#                      利用の流れを追う e2e.workflow.test.js 以外を jest --randomize --seed=<数> で順序を変えて回し、
#                      e2e.workflow.test.js は describe（UC1〜UC8）を1つずつ単独で回す（describe どうしが独立していること）
cd "$(dirname "$0")/.."
set -euo pipefail

TEST_TIMEOUT_SEC="${TEST_TIMEOUT_SEC:-900}"

# 終わりに docker compose down で片付けるので、ほかの起動（build.sh・別の worktree・同じフォルダで
# 並行して起こした test.sh）と同じプロジェクト名にしない。指定が無ければパスのハッシュに PID を足す
PATH_HASH="$(python3 -c 'import hashlib, os; print(hashlib.sha1(os.getcwd().encode("utf-8")).hexdigest()[:10])')"
if [ -z "${COMPOSE_PROJECT_NAME:-}" ]; then
  export COMPOSE_PROJECT_NAME="tanatest_${PATH_HASH}_$$"
fi
# イメージ名は実行ごとに変えない（PID ごとにイメージが溜まらないように）
export TANA_IMAGE_PREFIX="${TANA_IMAGE_PREFIX:-tanatest_${PATH_HASH}}"

# サブネットは、ほかの docker ネットワークと、実行中のほかの test.sh が予約したものを避けて選ぶ。
# 選ぶ間はロックを取り、選んだものは予約のファイル（中身は PID）に書く。片付けで自分の予約だけを消す
SUBNET_CLAIM=""
if [ -z "${TANA_SUBNET:-}" ] || [ -z "${TANA_APP_IP:-}" ]; then
  eval "$(OWNER_PID=$$ python3 - <<'PY'
import fcntl, hashlib, ipaddress, os, subprocess
claim_dir = os.path.join(os.environ.get("TMPDIR") or "/tmp", "tana-test-subnets")
os.makedirs(claim_dir, exist_ok=True)

def docker_subnets():
    try:
        ids = subprocess.run(["docker", "network", "ls", "-q"], capture_output=True, text=True, timeout=30).stdout.split()
        if not ids:
            return []
        out = subprocess.run(["docker", "network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}"] + ids,
                             capture_output=True, text=True, timeout=30).stdout.split()
        return [ipaddress.ip_network(s, strict=False) for s in out if ":" not in s]
    except Exception:
        return []

def claimed_by_live_process(path):
    try:
        pid = int(open(path).read().strip())
        os.kill(pid, 0)
        return True
    except (OSError, ValueError):
        return False

with open(os.path.join(claim_dir, ".lock"), "w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    used = docker_subnets()
    h = hashlib.sha1(os.environ["COMPOSE_PROJECT_NAME"].encode("utf-8")).hexdigest()
    start = int(h[:4], 16) % 200
    for i in range(200):
        oct3 = (start + i) % 200 + 20  # 20..219
        net = ipaddress.ip_network(f"172.34.{oct3}.0/24")
        claim = os.path.join(claim_dir, str(oct3))
        if any(net.overlaps(u) for u in used) or (os.path.exists(claim) and claimed_by_live_process(claim)):
            continue
        with open(claim, "w") as f:
            f.write(os.environ["OWNER_PID"])
        print(f'export TANA_SUBNET="172.34.{oct3}.0/24"')
        print(f'export TANA_APP_IP="172.34.{oct3}.10"')
        print(f'SUBNET_CLAIM="{claim}"')
        break
    else:
        print("echo '空いているサブネットが 172.34.20-219.0/24 にありません' >&2; exit 1")
PY
)"
fi

cleanup() {
  if [ -z "${TANA_TEST_DRY_RUN:-}" ]; then
    docker compose down --remove-orphans >/dev/null 2>&1 || true
  fi
  # 自分の予約だけを消す（中身が自分の PID のときだけ）
  if [ -n "$SUBNET_CLAIM" ] && [ "$(cat "$SUBNET_CLAIM" 2>/dev/null)" = "$$" ]; then
    rm -f "$SUBNET_CLAIM"
  fi
}
trap cleanup EXIT

# 並行実行の分離を確かめるとき（scripts/test_isolation.sh）は、決めた値を出して指定の秒数だけ待ち、テストは走らせない
if [ -n "${TANA_TEST_DRY_RUN:-}" ]; then
  echo "COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME} TANA_SUBNET=${TANA_SUBNET} TANA_APP_IP=${TANA_APP_IP}"
  sleep "${TANA_TEST_DRY_RUN}"
  exit 0
fi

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

# 配信ファイルを変えたのに sw.js の版（CACHE_NAME）を上げ忘れていないか。上げ忘れたまま配ると、入れた端末は古い版を出し続ける
step "Service Worker の版" node tools/check_sw_version.js check
# 同じフォルダから並行して起こしても、プロジェクト・サブネットが重ならないこと（テスト自体は走らせない）
step "並行実行の分離" bash scripts/test_isolation.sh
# アップデートの E2E（update.e2e.test.js）が配信する古い版を git から取り出す
step "古い版の用意" bash scripts/prepare_old_versions.sh
step "テスト用コンテナのビルド" docker compose build tana-test tana-app
# どの版で回したかをログへ残し、Dockerfile.test で指定した Chrome for Testing の版でなければ止める
step "ブラウザの版" docker compose run --rm --no-deps tana-test bash -c \
  'v="$("$PUPPETEER_EXECUTABLE_PATH" --version)"; echo "$v"; node --version; echo "puppeteer $(node -p "require(\"puppeteer/package.json\").version")";
   got="$(printf "%s" "$v" | grep -oE "[0-9]+(\.[0-9]+){3}" | head -n1)";
   if [ "$got" != "$CHROME_VERSION" ]; then echo "Chrome の版が $CHROME_VERSION ではない: $v" >&2; exit 1; fi'
# 期限の日数はタイムゾーンでずれやすいので、UTC より西（ロサンゼルス）でもユニットを回す
step "ユニット（America/Los_Angeles）" docker compose run --rm -e TZ=America/Los_Angeles tana-test npx jest --selectProjects unit --coverage=false
# ユニット（tana.calc.test.js）＋ E2E（e2e.test.js・e2e.workflow.test.js・security.e2e.test.js・update.e2e.test.js）
step "ユニット＋E2E" docker compose run --rm tana-test npm test

# テストの順序をばらしても通るか（TEST_ORDER_SEEDS を指定したときだけ）
if [ -n "${TEST_ORDER_SEEDS:-}" ]; then
  for seed in $TEST_ORDER_SEEDS; do
    step "順序を変えて（seed=${seed}）" docker compose run --rm tana-test npx jest --forceExit --coverage=false --randomize --seed="$seed" \
      local_app/tana.calc.test.js local_app/e2e.test.js local_app/security.e2e.test.js local_app/update.e2e.test.js
  done
  for uc in 1 2 3 4 5 6 7 8; do
    step "利用の流れ UC${uc} を単独で" docker compose run --rm tana-test npx jest --forceExit --coverage=false \
      local_app/e2e.workflow.test.js -t "UC${uc}:"
  done
fi
