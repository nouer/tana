# Tana - 在庫管理アプリ

小規模事業者向けの在庫管理アプリ（消耗品・物販商品）

## プロジェクト構造

```
tana/
├── local_app/                 # アプリ本体（PWA）
│   ├── index.html             # メインHTML（SPA）
│   ├── script.js              # UI操作・DB操作（IndexedDB）
│   ├── tana.calc.js           # 純粋関数（計算・バリデーション）
│   ├── style.css              # スタイルシート
│   ├── sw.js                  # Service Worker（オフライン対応）
│   ├── version.js             # バージョン情報（ビルド時自動生成）
│   ├── manifest.json          # PWAマニフェスト
│   ├── sample_data.json       # サンプルデータ
│   ├── manual.html            # ユーザーマニュアル（ビルド時生成）
│   ├── notify.html            # 通知ページ
│   ├── notify.css             # 通知ページのスタイル（CSP のため外のファイル）
│   ├── docs.css               # manual・promotion・usecases_showcase のスタイル（md-to-html.py が書き出す）
│   ├── promotion.html         # プロモーションページ
│   ├── usecases_showcase.html # ユースケースショーケース（ビルド時生成）
│   ├── tana.calc.test.js      # ユニットテスト（Jest）
│   ├── e2e.test.js            # E2Eテスト（Puppeteer）
│   ├── e2e.workflow.test.js   # ワークフローE2Eテスト（Puppeteer）
│   ├── e2e.helpers.js         # E2Eテストヘルパー
│   ├── security.e2e.test.js   # セキュリティ・不具合修正のE2E（テストごとに新しいコンテキスト）
│   ├── update.e2e.test.js     # 古い版→新しい版のアップデートのE2E（過去の版を配信して同じプロファイルで移る）
│   ├── test-fixtures/         # テストの素材（改修前の sw.js など。配信しない）
│   ├── vercel.json            # 本番（Vercel）の配信ヘッダーとテストファイルの転送
│   ├── .vercelignore          # テスト類を本番の配信から外す
│   ├── docs-images/           # ドキュメント用画像
│   ├── icons/                 # PWAアイコン（SVG→PNG生成）
│   │   └── splash/            # iOSスプラッシュ画像（generate_splash.py生成）
│   └── lib/
│       └── html5-qrcode.min.js  # バーコードスキャナー（唯一の外部ライブラリ）
├── docs/                      # ドキュメント
│   ├── requirements_definition.md  # 要件定義書
│   ├── basic_design.md        # 基本設計書
│   ├── detailed_design.md     # 詳細設計書
│   ├── algorithm_logic.md     # アルゴリズム・計算ロジック
│   ├── test_specification.md  # テスト仕様書
│   ├── manual.md              # ユーザーマニュアル（Markdown原本）
│   ├── promotion.md           # プロモーション用テキスト
│   ├── usecases.md            # ユースケース定義
│   ├── usecases_showcase.md   # ユースケースショーケース（Markdown原本）
│   ├── pwa-update-fix.md      # PWAアップデート修正ドキュメント
│   └── images/                # ドキュメント用画像
├── scripts/                   # ビルド・ユーティリティスクリプト
│   ├── build.sh               # Docker ビルド＆起動
│   ├── rebuild.sh             # 強制リビルド
│   ├── build-docs.sh          # Markdown→HTML変換（manual, promotion）
│   ├── generate_splash.py     # iOSスプラッシュ画像生成
│   ├── generate-icons.sh      # SVG→PNGアイコン生成
│   ├── generate_version.sh    # 版の生成（sw.js の CACHE_NAME＝配信ファイルの中身の印・version.js）
│   ├── test.sh                # 全テストの入口（段ごとに期限・CI もこれを使う）
│   ├── prepare_old_versions.sh # アップデートの E2E が配る過去の版を git から取り出す（test.sh の段）
│   ├── test_isolation.sh      # test.sh を並行に2つ起こしてもプロジェクト・サブネットが重ならないかの検査（test.sh の1段目）
│   └── md-to-html.py          # Markdown→HTMLコンバーター
├── tools/                     # 開発補助ツール
│   ├── check_sw_version.js    # 配信ファイルの中身の印と sw.js の版が合うかを確かめる（test.sh の最初の段）
│   ├── generate_sample_data.js  # サンプルデータ生成
│   ├── take_screenshots.js    # マニュアル等の画面写真 docs/images/*.png を撮り直す（Puppeteer＋手元のChrome）
│   ├── visual_snapshots.js    # 主要な画面を 375・1280 で撮る（見た目を変えない書き換えの前後比較用）
│   └── visual_diff.js         # 2組の写真を画素で比べる（pixelmatch）
├── tasks/
│   ├── lessons.md             # バグパターン集
│   └── walkthrough-results/   # 画面ウォークスルー結果
├── .github/workflows/test.yml # CI（scripts/test.sh を回す）
├── nginx/
│   └── default.conf           # Nginx設定（セキュリティヘッダーは vercel.json と同じ値）
├── Dockerfile                 # アプリ用Dockerfile（Nginx）
├── Dockerfile.test            # テスト用Dockerfile（Puppeteer）
├── docker-compose.yml         # Docker Compose定義
├── package.json               # npm設定（Jest）
└── README.md                  # プロジェクト概要
```

## 開発コマンド

```bash
# Docker ビルド＆起動（ポート 8088）
bash scripts/build.sh

# 強制リビルド（8088-8095から空きポートを自動選択）
bash scripts/rebuild.sh

# ドキュメントビルド（Markdown→HTML変換）
# build.sh からは呼ばれない手動ステップ。docs/ のMarkdownを更新したら実行すること（最後に版も作り直す）
bash scripts/build-docs.sh

# 配信ファイル（local_app のテスト以外）を変えたら、同じコミットで版を更新する（sw.js の CACHE_NAME は中身の印）。
# 上げ忘れると test.sh の最初の段「Service Worker の版」で止まる。上げ忘れたまま配ると、入れた端末は古い版を出し続ける
bash scripts/generate_version.sh

# ユニットテスト
npm test

# 全テスト（ユニット・ロサンゼルス時間のユニット・E2E を段ごとの期限つきで。CI と同じ）
bash scripts/test.sh

# テストの順序をばらしても通るか（jest --randomize を seed 1・2・3 で＋利用の流れ UC1〜UC8 を1つずつ単独で）
TEST_ORDER_SEEDS="1 2 3" bash scripts/test.sh

# E2Eテスト（Docker内で実行）
docker compose run --rm tana-test

# マニュアル・紹介ページ・活用事例の画面写真を撮り直す（日本語フォントのある手元の Chrome で撮る）
PUPPETEER_SKIP_DOWNLOAD=1 npm ci          # 初回のみ
node tools/take_screenshots.js            # TANA_URL・CHROME_BIN・ONLY=01,uc5 で撮影先・ブラウザ・対象を変更
bash scripts/build-docs.sh                # local_app/docs-images と各 HTML に反映
```

## Docker 構成

- **3サービス構成**:
  - `tana-app` — E2Eテスト用（ホスト非公開）。IPは `build.sh`/`rebuild.sh` がハッシュから自動生成（docker-compose.yml のフォールバック値は `172.33.0.10`）
  - `tana-app-public` — ブラウザアクセス用（ホストの `TANA_PORT` にバインド）
  - `tana-test` — Puppeteer E2Eテスト実行環境
- **Worktree 分離**: `build.sh`/`rebuild.sh` はディレクトリハッシュから `COMPOSE_PROJECT_NAME`・サブネット・固定IPを自動生成し、複数 worktree の同時起動が可能
- **test.sh の分離**: `scripts/test.sh` はプロジェクト名をパスのハッシュ＋PID にし、サブネットは使われていないものをロックを取って予約する（`$TMPDIR/tana-test-subnets/`）。同じフォルダから並行して回しても、片付けは自分の環境だけを消す
- **`build.sh` vs `rebuild.sh`**:
  - `build.sh` — `tana-app` + `tana-app-public` のビルド＆起動。version.js をローカルで生成
  - `rebuild.sh` — 既存コンテナ停止 → テストコンテナ含む全サービスを強制リビルド（テストコンテナはビルドのみ、起動は `tana-app` + `tana-app-public`）。version.js を Docker 内で生成。空きポート自動選択

## テスト用イメージの版の更新

`Dockerfile`（`nginx:alpine`）・`Dockerfile.test`（`node:22-bookworm-slim`）の FROM はタグに digest を添えて固定し、CI の `actions/checkout` もコミット SHA で固定している（行末のコメントが版）。テストのブラウザは Chrome for Testing の版（`Dockerfile.test` の `CHROME_VERSION`、いまは Stable 158.0.8127.107）を `@puppeteer/browsers` で入れて固定する。puppeteer は 21.11.0 のまま（158 で全テストが通る）。Chrome 158 を想定した puppeteer 25・26 は ESM だけの配布で、Jest 29 の `require` では読めないため上げていない。上げるときは E2E を ESM（`--experimental-vm-modules`）にする必要がある。

- **イメージを上げる**: `docker buildx imagetools inspect node:22-bookworm-slim`（`nginx:alpine` も同じ）で出た一覧の先頭の `Digest: sha256:…` を FROM の `@` の後ろへ書き換える
- **Chrome を上げる**: https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json の Stable の版を `CHROME_VERSION` に書く。puppeteer がその版で動くかを `scripts/test.sh` で確かめ、動かなければ puppeteer を上げて `npm install` で package-lock も更新する（puppeteer の各版が想定する Chrome は puppeteer-core の `revisions` に書いてある）
- **actions**: `gh api repos/actions/checkout/git/ref/tags/<版>` の `object.sha` に替え、コメントの版も直す
- 書き換えたら `bash scripts/test.sh` を通してからコミットする。「ブラウザの版」の段が Chrome・node・puppeteer の版をログへ出し、Chrome が `CHROME_VERSION` と違えば止まる

## Service Worker キャッシュ戦略

- **Cache-first + network fallback**: fetch 時にキャッシュを優先、ミス時にネットワークへフォールバック
- **キャッシュしないもの**: クエリ付きの URL（お知らせの確認 `?_t=` など）・`/notify.html`・`/sample_data.json`。古いキャッシュの削除は `tana-` で始まるものだけ
- **Precache**: インストール時に `PRECACHE_ASSETS` の全アセット（`docs.css` を含む）をキャッシュ。`notify.css` は `notify.html` と同じくネットワークだけ
- **SKIP_WAITING**: クライアントからの `SKIP_WAITING` メッセージで `skipWaiting()` を実行。`clients.claim()` は activate イベントで実行（別ハンドラ）
- **SPA offline fallback**: ドキュメントリクエストがキャッシュ・ネットワーク両方で失敗 → キャッシュ済み `/index.html` にフォールバック
- **更新検知**: `generate_version.sh` が `CACHE_NAME` をバージョン＋配信ファイルの中身の印（`tools/check_sw_version.js hash`）で更新 → ブラウザが新 SW を検知。中身が変わっていなければ何も書き換えない。`scripts/test.sh` の最初の段が印と中身の一致・`PRECACHE_ASSETS` が印の対象に入っていることを確かめる。印から外すのはテスト・`e2e.helpers.js`・`test-fixtures/`・ドットファイル・`version.js`（`.vercelignore` で配信から外すものと揃える）。配信しないファイルを local_app に足すときは、両方に足す

## コーディング規約

- `tana.calc.js` には純粋関数のみ（DOM操作・IndexedDB操作禁止）
- `script.js` にUI操作・DB操作を集約
- 外部ライブラリ追加禁止（html5-qrcodeのみ例外、ローカル同梱）
- HTML特殊文字は必ず `escapeHtml()` でエスケープ
- CSP は `style-src 'self'`（`unsafe-inline` なし）。`style` 属性・`<style>` 要素・JS で組み立てる `style="…"`・`setAttribute('style', …)` は書かない。見た目は `style.css` のクラスで、JS から変えるときは `el.style.xxx = …`（CSSOM）を使う。manual・promotion・usecases_showcase のスタイルは `scripts/md-to-html.py` の `CSS_STYLES`（`docs.css` に書き出す）、お知らせは `notify.css`
- 見た目を変えないはずの書き換えは、前後で `tools/visual_snapshots.js` で撮り `tools/visual_diff.js` で画素を比べる（使い方はファイルの頭）

## コミットメッセージ

- コミットメッセージは常に日本語で記述してください。
- 英語プレフィックス (`docs:`, `chore:` 等) は使わないでください。

## コミット対象ファイル

- 配信ファイル（local_app のテスト以外）を変えたコミットには、`bash scripts/generate_version.sh` で更新した `local_app/sw.js` と `local_app/version.js` を必ず同じコミットに含めること（別のコミットに分けると、その間のコミットを push したときに版が上がらない）
  - これらはビルド時に自動生成されるが、PWAのアップデート検出に必要
  - `sw.js` の `CACHE_NAME` が変わることでブラウザが新バージョンを検知する
  - `version.js` の `buildTime` がアプリ内のバージョン表示に使われる

## バグパターン管理

- `tasks/lessons.md` にバグパターンを記録する
- バグを修正したら、同じパターンが既に記録されていないか確認し:
  - 新パターンなら追記（症状、原因、発見箇所、予防策の4項目）
  - 既存パターンなら発見箇所を追記
- 進行中タスクの管理にはClaude Code内蔵のTodoWriteツールを使う（利用不可時は `tasks/todo.md` で代替）

## ブラウザ操作・スクリーンショット

- E2Eテストの動作確認、マニュアル用スクリーンショット取得など、ブラウザ操作が必要な場合は **Playwright MCP** を使用する（利用不可時は `tools/take_screenshots.js` 等の Puppeteer スクリプトで代替可）
- Playwright MCP 利用時は `browser_navigate` / `browser_snapshot` / `browser_take_screenshot` / `browser_click` 等のツールで直接操作する
- アプリの URL は `http://localhost:${TANA_PORT:-8088}`（`rebuild.sh` 使用時はポートが自動選択される場合がある）

## 完了前検証ルール

- `npm test` でユニットテストが全件パス
  - **注意**: `npm test` はJestの2プロジェクト（unit + e2e）を実行するが、E2Eは `E2E_APP_IP` 環境変数がない場合サイレントにスキップされる。ローカルで `npm test` が成功してもE2Eは未検証
- `bash scripts/test.sh` で全段がパス（E2E を含む。`docker compose run --rm tana-test` でも可）
- 変更したコードに関連するドキュメントが更新済み
- 動作を証明できるまでタスクを完了とマークしない

## ドキュメント更新ルール

- バリデーションルール、フィールドの必須/任意、UI挙動を変更した場合は、必ず `docs/` 配下の該当ドキュメントも同時に更新する
- コミット前にドキュメントの更新漏れがないか確認する
- 対象ドキュメントと更新基準:
  - `docs/requirements_definition.md` — フィールドの追加/削除/必須変更、機能要件の変更
  - `docs/basic_design.md` — 画面構成、データフロー、全体アーキテクチャの変更
  - `docs/detailed_design.md` — バリデーションルール変更、UI要素の追加/変更、画面構成の変更
  - `docs/test_specification.md` — テストケースの追加/変更/削除
  - `docs/algorithm_logic.md` — 計算ロジック、アルゴリズムの変更
  - `README.md` — 機能追加時にセクション更新

## バグ修正時の横展開ルール

バグを修正する際は、同じ種類のバグが他の画面/コンポーネントにも存在しないか確認すること:
1. 修正するバグの「類型」を特定する（例: undefined表示、内部値漏出、CSSクラス不一致）
2. 同じ類型のバグがないか全UIを走査するE2Eテストを追加する
3. テストが全画面でパスすることを確認してから修正完了とする

## 画面ウォークスルー検証（新機能・バグ修正後の必須プロセス）

コード変更後、E2Eテスト実行に加えて以下を行う（Playwright MCP 利用不可時は手動確認で代替）:
1. 変更が影響する画面をPlaywright MCPで開く
2. 画面上の全インタラクティブ要素を操作して動作を確認する
3. スクリーンショットを取得して視覚的に問題がないことを確認する
4. 不具合が見つかった場合、修正→E2Eテスト追加→再検証のループを回す

