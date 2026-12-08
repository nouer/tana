# テスト仕様書 — Tana 在庫管理

## テスト概要

### テスト環境
- ユニットテスト: Jest
- E2Eテスト: Puppeteer + Jest
- 実行環境: Docker コンテナ (Node.js)。テスト用イメージ（`Dockerfile.test`）は `tzdata` を入れ、依存は `npm ci` で `package-lock.json` どおりに入れる。`Dockerfile`・`Dockerfile.test` の FROM は digest で、CI の actions はコミット SHA で固定する（更新手順は `CLAUDE.md` の「テスト用イメージの版の更新」）
- テストコマンド: `npm test` (UT), `docker compose run --rm tana-test` (E2E)
- まとめて回す入口: `bash scripts/test.sh`（下の「テストの実行」）

### テストの実行

| 入口 | 中身 |
|------|------|
| `npm test` | Jest の2プロジェクト（unit・e2e）。E2E は `E2E_APP_IP`（または `E2E_APP_HOST`）が無ければ飛ばす |
| `npm run test:unit` | ユニットだけ |
| `npm run test:unit:tz` | `TZ=America/Los_Angeles` でユニットだけ（カバレッジなし） |
| `docker compose run --rm tana-test` | コンテナの中で `npm test`。`tana-app` のヘルスチェックが通ってから始まる。Chrome のため `shm_size: 1gb`、`/tmp` はメモリ（tmpfs）に置く |
| `bash scripts/test.sh` | 次の6段を順に回す。1段ごとに `TEST_TIMEOUT_SEC`（既定 900 秒）の期限を付け、超えたら止めて失敗にする。終わったら `docker compose down` で片付ける |
| CI（`.github/workflows/test.yml`） | push と pull_request で `bash scripts/test.sh` を回す。ジョブの期限は30分 |

`scripts/test.sh` の段:

1. 並行実行の分離（`scripts/test_isolation.sh`）: 同じフォルダから test.sh を2つ並行して起こし、Compose のプロジェクト名・サブネットが別になり、終わったらサブネットの予約が消えることを確かめる（テストは走らせない）
2. 古い版の用意（`scripts/prepare_old_versions.sh`）: アップデートの E2E が配る過去の版を git から `local_app/test-fixtures/old-versions/` に取り出す（git では追わない・配信しない）。CI は履歴が要るので `fetch-depth: 0` で取る
3. テスト用コンテナのビルド（`tana-test`・`tana-app`）
4. ブラウザの版: Chrome for Testing・node・puppeteer の版をログへ出し、Chrome が `Dockerfile.test` の `CHROME_VERSION`（158.0.8127.107）でなければ止める
5. ユニット（America/Los_Angeles）: 期限の日数はタイムゾーンでずれやすいので、UTC より西でもユニットを回す
6. ユニット＋E2E: `e2e.test.js`・`e2e.workflow.test.js`・`security.e2e.test.js`・`update.e2e.test.js`

テストの順序をばらしても通るかは、`TEST_ORDER_SEEDS="1 2 3" bash scripts/test.sh` で確かめる（CI では回さない）。最後に次の段が足される。

- 順序を変えて（seed=1・2・3）: `e2e.workflow.test.js` 以外（ユニット・`e2e.test.js`・`security.e2e.test.js`・`update.e2e.test.js`）を `jest --randomize --seed=<数>` で、ファイルの中のテストの順序を変えて回す
- 利用の流れ UC1〜UC8 を単独で: `e2e.workflow.test.js` は利用の流れを順に追うので並べ替えない。代わりに describe を1つずつ `-t "UC<n>:"` で単独に回し、describe どうしが互いに頼っていないことを確かめる

E2E の共通の作法:

- ブラウザは `--unsafely-treat-insecure-origin-as-secure` で、テストのオリジン（http）を安全なコンテキストとして扱う。Service Worker・カメラの API が本番と同じ条件で動く
- ページは隠しのコンテキストで開く。既定のコンテキストでは https への自動昇格で読み込みが終わらないことがある
- テストどうしの順序に頼らない。`e2e.test.js`・`security.e2e.test.js`・`update.e2e.test.js` の各テストは、使うデータ（商品・取引・完了済みの棚卸など）を自分で用意する。`e2e.workflow.test.js` はユースケースの流れを追うので、同じ describe の中でだけ上から順に前の手順の結果を使い（ファイルの頭と各 describe にコメントで明示）、describe ごとに beforeAll の `clearAndReload` で全データを消して前提データを入れ直す
- 固定の時間を待たない。読み込み・保存の終わりは `waitIdle()`（`<html data-busy>` が 0。`script.js` の `trackBusy` が数える）、画面の変化は `waitForSelector`・`waitForFunction`、保存はトーストの文言か DB の値で待つ。固定の待ちを残すのは「何も起きないこと」を確かめるときと、接続の再試行の間隔だけで、1か所ずつ理由をコメントする
- CSP の違反は全テストで集める（`e2e.helpers.js` の `watchCsp`）。`securitypolicyviolation` を `exposeFunction` で Node へ送り（画面の移動をまたいで集まる）、コンソールの「Refused to …」も拾う。どのファイルも `afterEach` で1件でもあれば、そのテストを落とす。E2E の配信（nginx）は本番（vercel.json）と同じ CSP を返す（SEC-004）
- 保存の確認は `waitForSuccessToast`（印より後に出た成功のトーストだけを通す）か、保存された値で行う。「何かトーストが出た」だけでは確かめない
- エクスポートはボタンを押してダウンロードされたファイルを読み、インポートはファイル選択と確認の OK、全削除は2段の確認を画面で行う（`exportViaUI`・`importViaUI`・`deleteAllViaUI`）

### テスト構成
| 種別 | ファイル | テスト数 |
|------|---------|---------|
| ユニットテスト | tana.calc.test.js | 199件 |
| E2Eテスト（単体機能） | e2e.test.js | 99件 |
| E2Eテスト（ワークフロー） | e2e.workflow.test.js | 39件 |
| E2Eテスト（セキュリティ・不具合修正） | security.e2e.test.js | 63件 |
| **合計** | | **400件** |

### テストID体系
- UT-XXX-NNN: ユニットテスト（XXX=カテゴリ、NNN=連番）
- E2E-XXX-NNN: E2Eテスト 単体機能（XXX=カテゴリ、NNN=連番）
- WF-UCn-NNN: E2Eテスト ワークフロー（n=ユースケース番号、NNN=連番）
- SEC-NNN: E2Eテスト インポート検証・描画の安全化・配信ヘッダー・データの往復
- BUG-NNN: E2Eテスト 不具合修正の回帰（括弧内は対応する不具合の番号）

### カバレッジ目標
- tana.calc.js: 全エクスポート関数の正常系・異常系・境界値をカバー
- E2E: 全主要ユーザーフローをカバー

---

## 1. ユニットテスト

### 1.1 在庫計算 (UT-STK)

取引の数量はアプリの保存形式で与える（入庫は正、使用・販売・廃棄は負、調整は0以外）。

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-STK-001 | 入庫のみ → 正の在庫数 | receive 10 → 10を返す |
| UT-STK-002 | 入庫+使用 → 差分 | receive 10, use -3 → 7を返す |
| UT-STK-003 | 入庫+販売 → 差分 | receive 10, sell -2 → 8を返す |
| UT-STK-004 | 入庫+廃棄 → 差分 | receive 10, dispose -1 → 9を返す |
| UT-STK-005 | 入庫+調整 → 調整後 | receive 10, adjust -3 → 7を返す |
| UT-STK-006 | 空配列 → 0 | calculateCurrentStock([]) → 0 |
| UT-STK-007 | 出庫が入庫を超える → 負の値 | receive 3, use -10 → -7を返す |
| UT-STK-008 | calculateStockByLot 異なるロットの在庫計算 | LOT-A 10・LOT-B 5 に LOT-A 指定の use -3 → LOT-A: 7, LOT-B: 5（ロット別の在庫数を返す） |
| UT-STK-009 | calculateStockByLot ロット番号なし | receive 10, use -3 → ロット番号空文字で1件、quantity 7 |
| UT-STK-010 | calculateStockValue 基本計算 | receive 10@100, use -3 → 700 |
| UT-STK-011 | calculateStockValue 複数入庫単価の加重平均 | 10@100 + 10@200, use -5 → 2250 |
| UT-STK-012 | calculateStockValue 空配列 → 0 | calculateStockValue([]) → 0 |

### 1.2 期限管理 (UT-EXP)

基準日 `refDate` は `new Date(2025, 0, 1)`（地方時の2025年1月1日）。`new Date('2025-01-01')` は UTC の0時なので、UTC より西では前日になり、日数がずれる。

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-EXP-001 | 期限が30日以上先 → "ok" | getExpiryStatus('2025-03-01', 30, refDate) → 'ok' |
| UT-EXP-002 | 期限がちょうどalertDays → "warning" | getExpiryStatus('2025-01-31', 30, refDate) → 'warning' |
| UT-EXP-003 | 期限がalertDays未満 → "warning" | getExpiryStatus('2025-01-15', 30, refDate) → 'warning' |
| UT-EXP-004 | 期限が当日 → "warning" | getExpiryStatus('2025-01-01', 30, refDate) → 'warning' |
| UT-EXP-005 | 期限切れ → "expired" | getExpiryStatus('2024-12-31', 30, refDate) → 'expired' |
| UT-EXP-006 | カスタムalertDays(60) → 正しい判定 | alertDays=60で期限内/期限間近を正しく判定 |
| UT-EXP-007 | getExpiringItems 正しくフィルタリング | warning/expiredのみ抽出、okは除外（2件返す） |
| UT-EXP-008 | getExpiringItems 全てok → 空配列 | 全ロット期限内 → 空配列 |
| UT-EXP-009 | sortByExpiry 昇順ソート | 期限日昇順、null/未設定は末尾 |
| UT-EXP-010 | null/空の期限 → "ok" | getExpiryStatus(null) / getExpiryStatus('') → 'ok' |

### 1.3 JANコード検証 (UT-JAN)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-JAN-001 | 有効なJAN-13 "4901234567894" → valid | { valid: true } |
| UT-JAN-002 | 有効なJAN-8 "49123456" → valid | { valid: true } |
| UT-JAN-003 | 無効なJAN-13チェックディジット "4901234567890" → invalid | { valid: false } |
| UT-JAN-004 | 無効なJAN-8チェックディジット "49123450" → invalid | { valid: false } |
| UT-JAN-005 | 12桁 → invalid | { valid: false } |
| UT-JAN-006 | 14桁 → invalid | { valid: false } |
| UT-JAN-007 | 英字混在 → invalid | { valid: false } |
| UT-JAN-008 | 空文字 → valid | { valid: true }（任意項目） |
| UT-JAN-009 | null → valid | { valid: true }（任意項目） |
| UT-JAN-010 | オールゼロ "00000000" → valid | { valid: true } |
| UT-JAN-011 | 9桁 → invalid | { valid: false } |
| UT-JAN-012 | ハイフン入り "490-123-456" → invalid | { valid: false } |

### 1.4 棚卸計算 (UT-CNT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-CNT-001 | calculateVariance 差異なし → 0 | calculateVariance(10, 10) → 0 |
| UT-CNT-002 | 実数 > システム数 → 正の値 | calculateVariance(10, 15) → 5 |
| UT-CNT-003 | 実数 < システム数 → 負の値 | calculateVariance(10, 7) → -3 |
| UT-CNT-004 | generateVarianceReport 差異ありなし混在 | totalItems=3, discrepancies=2, 各varianceを正しく計算 |
| UT-CNT-005 | generateVarianceReport 全て一致 → discrepancies=0 | discrepancies=0, totalVariancePositive/Negative=0 |
| UT-CNT-006 | generateVarianceReport 未カウント品(actualQtyがnull/undefined) | countedItems=1, 未カウント品は差異として計上 |
| UT-CNT-007 | buildAdjustmentTransactions 差異があるもののみ | 差異2件に対して2件のadjustトランザクションを生成 |
| UT-CNT-008 | buildAdjustmentTransactions 差異なし → 空配列 | 全一致時は空配列 |

### 1.5 商品バリデーション (UT-VP)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-VP-001 | 有効な最小限の商品 → valid | valid=true, errors空配列 |
| UT-VP-002 | 空の商品名 → invalid "商品名は必須です" | valid=false, エラーメッセージ含む |
| UT-VP-003 | 商品名100文字超 → invalid | valid=false, "商品名は100文字以内で入力してください" |
| UT-VP-004 | 無効なカテゴリ → invalid | valid=false, "カテゴリは「consumable」または「retail」を指定してください" |
| UT-VP-005 | カテゴリ "consumable" → valid | valid=true |
| UT-VP-006 | カテゴリ "retail" → valid | valid=true |
| UT-VP-007 | 無効なJANコード → invalid | valid=false, "JANコードが不正です" |
| UT-VP-008 | 有効なJANコード → valid | valid=true |
| UT-VP-009 | 負の販売価格 → invalid | valid=false, "販売価格は0以上の数値を入力してください" |
| UT-VP-010 | 負の原価 → invalid | valid=false, "原価は0以上の数値を入力してください" |
| UT-VP-011 | 負の最小在庫数 → invalid | valid=false, "最小在庫数は0以上の数値を入力してください" |
| UT-VP-012 | expiryAlertDays = 0 → valid | valid=true |
| UT-VP-013 | expiryAlertDays < 0 → invalid | valid=false, "期限アラート日数は0以上の数値を入力してください" |
| UT-VP-014 | nameKanaにカタカナ → invalid | valid=false, "ふりがなに使用できない文字が含まれています" |
| UT-VP-015 | nameKanaにひらがな → valid | valid=true |
| UT-VP-016 | nameKanaに数字を含む → valid | valid=true |
| UT-VP-017 | nameKanaに英字・ハイフンを含む → valid | valid=true |
| UT-VP-018 | nameKanaに中黒を含む → valid | valid=true |
| UT-VP-019 | nameKanaに漢字 → invalid | valid=false, "ふりがなに使用できない文字が含まれています" |

### 1.6 取引バリデーション (UT-VT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-VT-001 | 有効な入庫取引 → valid | valid=true, errors空配列 |
| UT-VT-002 | productIdなし → invalid | valid=false, "商品IDは必須です" |
| UT-VT-003 | 無効な取引種別 → invalid | valid=false, "取引種別が不正です（receive, use, sell, adjust, dispose）" |
| UT-VT-004 | 数量0 → invalid | valid=false, "数量は0以外の数値を入力してください" |
| UT-VT-005 | 空の日付 → invalid | valid=false, "日付は必須です" |
| UT-VT-006 | 不正な日付形式 → invalid | valid=false, "日付はYYYY-MM-DD形式で入力してください" |
| UT-VT-007 | ロット番号付き → valid | valid=true |
| UT-VT-008 | 入庫に単価付き → valid | valid=true |
| UT-VT-009 | 全有効取引種別 → 各valid | 種別ごとの符号で与える（receive 10、use/sell/dispose -10、adjust 10 と -10）→ 全てvalid=true |
| UT-VT-010 | 備考1000文字超 → invalid | valid=false, "備考は1000文字以内で入力してください" |

### 1.7 インポートバリデーション (UT-IMP)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-IMP-001 | 有効なインポートデータ → valid | valid=true, errors空配列（商品は category まで持つ有効な形で与える） |
| UT-IMP-002 | 不正なappName → invalid | valid=false, "appNameが\"tana\"ではありません" |
| UT-IMP-003 | null → invalid | valid=false, "インポートデータが空です" |
| UT-IMP-004 | productsが配列でない → invalid | valid=false, "productsが配列ではありません" |
| UT-IMP-005 | stock_transactionsが配列でない → invalid | valid=false, "stock_transactionsが配列ではありません" |
| UT-IMP-006 | inventory_countsが配列でない → invalid | valid=false, "inventory_countsが配列ではありません" |
| UT-IMP-007 | productにidがない → invalid | valid=false, "products[0]にidがありません" |
| UT-IMP-008 | settingsがオブジェクトでない → invalid | valid=false, "settingsはオブジェクトまたは配列である必要があります" |
| UT-IMP-009 | settingsが配列形式 → valid（後方互換） | 配列形式のsettingsは有効（valid=true） |

### 1.8 商品コード生成 (UT-PC)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-PC-001 | 既存なし → "P-0001" | generateProductCode([]) → 'P-0001' |
| UT-PC-002 | ["P-0001","P-0002"] → "P-0003" | 最大値+1のコードを返す |
| UT-PC-003 | ["P-0001","P-0005"] → "P-0006" (欠番あり) | 欠番を埋めず最大値+1 |
| UT-PC-004 | null/undefined → "P-0001" | null/undefinedは空配列と同等に処理 |
| UT-PC-005 | 不正なコード混在 → 無視して生成 | 'invalid', 'abc'は無視し'P-0003'から'P-0004' |
| UT-PC-006 | ["P-9999"] → throws | "商品コードが上限（P-9999）に達しました"例外 |

### 1.9 ダッシュボード (UT-DSH)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-DSH-001 | getLowStockAlerts 在庫不足を検出 (stock=2, minStock=5) | 不足商品1件を返す |
| UT-DSH-002 | getLowStockAlerts 全て十分 → 空配列 | 全商品がminStock以上 → 空配列 |
| UT-DSH-003 | getExpiryAlerts 期限切れ・警告を検出 | expired商品1件を返す |
| UT-DSH-004 | getExpiryAlerts 期限問題なし → 空配列 | 全ロット期限内 → 空配列 |

### 1.9a 在庫不足の判定と最低在庫数の既定 (UT-LOW)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-LOW-001 | getStockStatus | 0 以下は out、在庫 < 最低在庫数は low、在庫 = 最低在庫数は normal |
| UT-LOW-002 | isBelowMinStock | `<` で判定（等しいときは false） |
| UT-LOW-003 | resolveMinStock | 自前の値（0 を含む）→ 未設定なら閾値 → 閾値も壊れていれば 0。壊れた自前の値は 0 |
| UT-LOW-004 | getLowStockAlerts の境界と閾値 | 在庫 = 最低在庫数は出さない。自前の値の無い商品は閾値で判定、自前の 0 は出さない |
| UT-LOW-005 | buildStockSummaryReport の境界と閾値 | 境界は normal、最低在庫の列に閾値を出す |
| UT-LOW-006 | 取り込みは minStock の欠けを許す | minStock の無い商品を含むファイルが検証を通る |

### 1.10 ユーティリティ (UT-UTL)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-UTL-001 | escapeHtml 通常文字列 | 'hello' → 'hello'（変換なし） |
| UT-UTL-002 | escapeHtml "&" → "&amp;" | 'a&b' → 'a&amp;b' |
| UT-UTL-003 | escapeHtml "<" → "&lt;" | '\<script\>' → '&lt;script&gt;' |
| UT-UTL-004 | escapeHtml '"' → "&quot;" | 'say "hello"' → 'say &quot;hello&quot;' |
| UT-UTL-005 | escapeHtml null → 空文字 | escapeHtml(null) → '' |
| UT-UTL-006 | escapeHtml undefined → 空文字 | escapeHtml(undefined) → '' |
| UT-UTL-007 | escapeHtml 数値 → 文字列化 | escapeHtml(123) → '123' |
| UT-UTL-008 | formatCurrency カンマ区切り (1234567 → "¥1,234,567") | formatCurrency(1234567) → '¥1,234,567' |
| UT-UTL-009 | formatCurrency(0) → "¥0" | formatCurrency(0) → '¥0' |
| UT-UTL-010 | formatDate("2025-01-15") → "2025/01/15" | YYYY-MM-DD → YYYY/MM/DD変換 |
| UT-UTL-011 | formatDate("invalid") → "---" | 不正な日付 → '---' |
| UT-UTL-012 | searchProducts 名前/カナ/JANでマッチ | 名前・ふりがな・JANコードそれぞれで検索可能 |

### 1.11 レポート (UT-RPT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-RPT-001 | buildStockSummaryReport 商品あり | products + transactions → productCode, minStock, status, currentStock 正しい。単価の無い入庫だけなら stockValue 0・hasUnitCost false |
| UT-RPT-002 | buildStockSummaryReport カテゴリフィルタ | filterByCategory + buildStockSummaryReport → 指定カテゴリのみ |
| UT-RPT-003 | buildTransactionReport 日付範囲フィルタ | startDate〜endDate範囲の取引のみ返す（日付降順） |
| UT-RPT-004 | buildExpiryReport ステータス色分け | transactions + products → expired/normalステータスを正しく付与 |
| UT-RPT-005 | buildVarianceReport | 棚卸差異レポート生成（variance, summary含む） |
| UT-RPT-006 | buildVarianceReport 空カウント → 空 | null入力 → countDate/status=null, items空配列, summary空オブジェクト |
| UT-RPT-007 | buildStockSummaryReport ステータス判定 | 欠品(zero)/不足(low: 在庫 < 最低在庫数)/正常(normal)の3ステータスを正しく判定 |
| UT-RPT-008 | buildStockSummaryReport 空配列 | 空products → 空配列 |
| UT-RPT-009 | buildTransactionReport 商品IDフィルタ | productId指定 → 該当商品の取引のみ返す |
| UT-RPT-010 | buildTransactionReport 取引種別フィルタ | transactionType指定 → 該当種別のみ返す |
| UT-RPT-011 | buildTransactionReport dateFrom/dateToフィルタ | dateFrom〜dateTo範囲の取引のみ返す |
| UT-RPT-012 | buildExpiryReport ロット別在庫集計 | 同一ロットの入庫・使用が正しく集計される |
| UT-RPT-013 | buildExpiryReport 在庫0ロット除外 | 在庫が0になったロットは結果から除外 |
| UT-RPT-014 | buildExpiryReport trackExpiry=false除外 | 期限管理対象外の商品は除外 |

### 1.12 カテゴリラベル (UT-CAT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-CAT-001 | "consumable" → "消耗品" | getCategoryLabel('consumable') → '消耗品' |
| UT-CAT-002 | "retail" → "物販" | getCategoryLabel('retail') → '物販' |
| UT-CAT-003 | 不明値 → そのまま返す | getCategoryLabel('unknown') → 'unknown' |
| UT-CAT-004 | null/undefined → 空文字 | getCategoryLabel(null) → '' |

### 1.13 改修: 符号・FEFO・期限・入力・インポート

`tana.calc.test.js` の「13.」の describe 群。括弧内は対応する不具合の番号。

**在庫の符号**（保存形式）

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-STK-013 | アプリの保存形式（使用は負数）で在庫・金額が正しい（B4） | receive 10@100, use -8 → 在庫 2、金額 200 |
| UT-STK-014 | 文字列の数量を連結しない・不明な種別は数えない | 文字列の数量・知らない種別は 0 として数える。`buildStockMap` で `__proto__` の商品IDが Object のプロトタイプを汚さない |
| UT-STK-015 | 在庫0以下なら金額は0、入庫単価が無ければ0 | receive 3@10, sell -3 → 0。単価の無い入庫だけ → 0 |
| UT-RPT-015 | buildStockSummaryReport は文字列の数量を連結しない | 数でない数量は 0 として在庫を数える |

**FEFO**（ロットの割り当て）

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-FEFO-001 | 使用は期限の近いロットから減る（B3） | ロットを指定しない使用は、期限の早いロットから減る |
| UT-FEFO-002 | 使い切ったロットは残らない | 残量 0 のロットは結果に入らない |
| UT-FEFO-003 | 日付順に処理する | 後の日付で入った期限の近いロットは、それより前の使用に使われない |
| UT-FEFO-004 | ロット番号を指定した出庫はそのロットから先に減る | 指定ロットから減らし、残りを FEFO の順で減らす |
| UT-FEFO-005 | 期限なしのロットは最後に減る。減の調整も割り当てる | 期限なしは最後。負の adjust も出庫として割り当てる |
| UT-FEFO-006 | 増の調整はロット不明（期限なし）として持つ | 正の adjust は期限なしのロットに積む |
| UT-FEFO-007 | 在庫を超える出庫は不足として持ち、次の入庫で埋める | ロットの合計 = max(0, 在庫)。例: 結果が A（2027-01-01）2 で、在庫も 2 |
| UT-FEFO-008 | ロット名 `__proto__` でプロトタイプを汚さない | 割り当てた後も、空のオブジェクトに `expiryDate`・`quantity` が生えない |
| UT-FEFO-009 | buildLotBalanceMap は商品ごとに割り当てる | 商品をまたいで割り当てない |

**期限**

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-EXP-011 | 期限当日は期限切れではなく warning | 期限日 < 基準日 だけが expired |
| UT-EXP-012 | Date の基準日は地方時の年月日で比べる | 同じ日の 23:30 でも日数 0・warning。翌日の期限は早朝でも 1 |
| UT-EXP-013 | 夏時間をまたいでも日数がずれない | 2026-03-01 → 2026-04-01 は 31、2026-10-01 → 2026-11-30 は 60 |
| UT-EXP-014 | 実在しない日付は期限として扱わない | `isValidDateString('2026-02-30')` は false、`'2024-02-29'` は true、`'2026-2-3'` は false。`daysUntilExpiry` は null、`getExpiryStatus` は 'ok' |
| UT-EXP-015 | formatDate は日付だけの文字列を地方時の日付として表示する | タイムゾーンで前日にずれない |
| UT-EXP-016 | アラート日数は商品の値（0も有効）、無ければ全体設定、それも無ければ30 | `resolveExpiryAlertDays` の順 |
| UT-RPT-016 | 使い切ったロットは期限レポートに出ない（B3） | FEFO の後の残量で判定する |
| UT-RPT-017 | 商品のアラート日数で判定し、30日固定の「間近」で上書きしない | 状態は normal / warning / expired の3つ |
| UT-RPT-018 | 期限アラート日数が未設定なら全体設定の日数を使う | `buildExpiryReport` の第4引数を使う |
| UT-DSH-005 | getExpiryAlerts は残量が正のロットだけ・基準日と全体設定を受け取る | quantity が 0 以下のロットは出ない |

**入力・検証**

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-INP-001 | 数量は正の整数だけ | `parseQuantityInput` は '5'・' 12 ' を受け付け、1.9・1e3・巨大な数・負・空・abc・0x10・1000000・0 を拒否する。`{ allowZero: true }` なら 0 を受け付ける |
| UT-INP-002 | 金額（単価）は空なら null、0〜999999999 の数（小数も可。商品の価格と同じ規則） | `parseAmountInput` は '120'・'12.5' を受け付け、負・`1e3`・上限超え・`1.`・`1,000` は「仕入単価は0〜999999999の数…」で拒む |
| UT-OVF-001 | 在庫の記録の上限超え | `isStockOverflow` は ±MAX_STOCK を超えるときだけ true |
| UT-OVF-002 | 上限超えの品目を数えて完了するときだけ、上限を超える調整と帳簿在庫を許す | 数えた実数（10）と差の合う調整は通る。今の在庫で埋めた品目・帳簿在庫が上限内なのに上限超えの調整・差の合わない調整・重複は拒否 |
| UT-OVF-003 | 取り込みでも同じ規則 | 直す前の取引・完了した棚卸・直す調整の組は受け付ける。棚卸を指さない／差の合わない上限超えの調整、完了した棚卸で上限超えの品目の実数が範囲外は拒否。進行中の棚卸は上限超えの帳簿在庫を持てる |
| UT-OVF-004 | 上限超えの調整の根拠 | `findUnjustifiedOverLimit` は、根拠の棚卸が完了していない・無い・差が違う上限超えの調整を返す |
| UT-OVF-005 | 数量の合計が安全な整数を超えない | 取引の数量の絶対値の合計が `Number.MAX_SAFE_INTEGER` を超える取り込みは「数量の合計が大きすぎます」で拒否（上限超えを直す調整が大きな数を持てるので、足す順で在庫が変わらないように） |
| UT-DUP-001 | 重複行の調べ方 | 数が同じ重複は最初の位置に1行（足し合わせない）。数が違えば conflicts（既定は後ろの行）。数えた行と未カウントの行は「違う数」 |
| UT-DUP-002 | 選んだ行の数で1行にする | 最初の位置に置く。その商品の行でない位置を選ぶと拒否。元の配列は変えない |
| UT-PRC-001 | 商品の価格の入力は空なら null、0〜999999999 の数（小数も可・桁の制限なし） | `parsePriceInput`。負・指数表記・`1.`・上限超え・`1,000`・Infinity・NaN は「販売価格は…」で拒む |
| UT-PRC-002 | 取り込みで受け付ける価格は、画面の入力でもそのまま受け付ける | 取り込みを通る値（0.1・1e-7・1.5e-10・123456789.123 など）を `formatPlainNumber` で欄の文字列にすると指数表記にならず、`parsePriceInput` で同じ値に戻り、`validateProduct` も通る |
| UT-PRC-003 | 金額の表示は小数を丸めず、指数表記にしない | `formatCurrency`・`formatAmount`（1234.5678 → 1,234.5678、1e-7 → 0.0000001） |
| UT-TXP-001 | 取り込みで受け付ける取引の単価は、入庫の画面の入力でもそのまま受け付ける | 取り込みを通る `unitCost`（0.1・1e-7・1.5e-10・123456789.123 など）を `formatPlainNumber` で欄の文字列にすると `parseAmountInput` で同じ値に戻り、`validateTransaction` も通る。取り込みで拒む -1・1000000000 は画面でも拒む |
| UT-TXP-002 | 在庫金額は小数の単価を四捨五入で潰さない | `calculateStockValue` は 1×0.4 → 0.4、1×0.1 → 0.1、2×0.25 → 0.5。整数の単価の加重平均はこれまでどおり（2250） |
| UT-SVL-001 | 在庫一覧の行の在庫金額は calculateStockValue と同じ値 | `buildStockSummaryReport` の `stockValue` は、その商品の取引だけで求めた `calculateStockValue`（2250・0.3・999）。一覧に無い商品の取引は混ざらない |
| UT-SVL-002 | 単価を入れた入庫があるか | `hasUnitCost` は数量が正の入庫に単価（0 を含む有限の数）が1件でもあれば true。空欄（null）・未設定・入庫でない取引・NaN は数えない |
| UT-SVL-003 | 在庫金額の欄は3桁区切り＋「 円」、小数は丸めない | `formatStockValue`: 1234567 → `1,234,567 円`、1234.5 → `1,234.5 円`、0.3 → `0.3 円`、2e-7 → `0.0000002 円`、999998999000001 → `999,998,999,000,001 円`。単価 0 は `0 円` |
| UT-SVL-004 | 在庫 0・マイナスと単価なしの表示 | 在庫 0 以下は単価の有無によらず `0 円`。在庫があって単価が無ければ `単価なし`（`STOCK_VALUE_NO_COST_LABEL`）。取引から作った行（在庫 -3・単価なしの在庫 4）でも同じ |
| UT-TXP-003 | 在庫金額に浮動小数の誤差を残さない | 3×0.1 と 1×0.3 はどちらも 0.3（`formatAmount` で '0.3'）。(0.1×1＋0.2×2) は 0.5、1.1×7 から 3 出庫で 4.4。999999×999999999 は 999998999000001 |
| UT-VT-011 | 取引の数量は有限の安全な整数で、種別ごとの符号に合う | 小数・非数・999999 超・符号違いは invalid |
| UT-VT-012 | 実在しない日付・期限を拒否する | date・expiryDate が実在しない日付なら invalid |
| UT-VP-020 | 最小在庫数・アラート日数は整数、価格は有限で上限以内 | minStock 0〜999999、expiryAlertDays 0〜3650、価格 0〜999999999 |
| UT-INP-003 | 写真は data:image の png/jpeg/webp/gif だけ | `isSafePhotoDataUrl`。属性を閉じる文字列・javascript:・https:・data:text/html・data:image/svg+xml・空・null・数は false |
| UT-INP-004 | 在庫設定は決まった値だけに直す（V2） | 壊れた値は `{ lowStockThreshold: 0, expiryWarningDays: 30, scanSoundEnabled: true, defaultTransactionType: 'receive' }`。正しい値はそのまま |
| UT-PC-007 | 採番は最大値の次を1回で求め、形の違うコードは数えない（⑤） | `['P-0003','P-99999','P-12','X-9999',42,null,'P-0010']` → 'P-0011' |
| UT-CAT-005 | getCategoryLabel はプロトタイプのキーを返さない | 'constructor'・'__proto__' はそのままの文字列を返す |

**インポート検証**

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-IMP-101 | 正しいデータは検証済みの新しいオブジェクトを返す | `result.data` の商品・取引は既知の項目だけを持ち（未知のキー・`__proto__` は落ちる）、`counts` が件数を返す。プロトタイプは汚れない |
| UT-IMP-102 | products に null があっても例外にせずエラーで返す | valid=false |
| UT-IMP-103 | id は文字列（英数字・ハイフン・下線の1〜64文字） | 形の違う id は invalid |
| UT-IMP-104 | 同じファイルの中の id・商品コードの重複を拒否する | invalid |
| UT-IMP-105 | 削除済みの商品とは商品コードが重なってもよい | valid=true |
| UT-IMP-106 | 取引の型・符号・日付・参照先を検証する | どれかが違えば invalid |
| UT-IMP-106b | 進行中の棚卸の品目は、ファイルか既存の DB にある商品を指す | 無い商品を指せば invalid。完了した棚卸は問わない |
| UT-IMP-106c | 1つの棚卸の中で同じ商品が2回出たら拒否する | 進行中・完了とも invalid（`items[1].productId`）。別の商品なら valid |
| UT-IMP-106d | アプリが保存しうる値は受け付け、画面で入れられない値は拒否する | 調整は ±(`MAX_STOCK`+999999) まで valid、ほかの種別は 999999 超で invalid。完了した棚卸の実数 -5・`MAX_STOCK` は valid |
| UT-IMP-106f | 既存の取引と取り込む取引を合わせた商品ごとの在庫が上限を超えたら見つける（`findStockOverflow`） | ファイル内の調整2件・既存との合算・負の側で見つかる。同じ id は上書き、skipExisting では既存が残る。同じ id で商品が変わると移動元の商品の在庫も確かめる。ちょうど上限は通す |
| UT-IMP-106e | 商品と事業者情報の保存の検証は、インポートの上限と同じ | 単位21・ふりがな101・仕入先101・備考1001・事業者名201・電話番号51 文字は invalid、1文字少なければ valid |
| UT-IMP-107 | 商品の型・写真・名前・カテゴリを検証する | どれかが違えば invalid |
| UT-IMP-108 | 棚卸の形と進行中の数を検証する | 進行中が2件以上なら invalid |
| UT-IMP-109 | 設定は決まったキーだけ形まで照合し、それ以外は落とす | 4つのキー以外は `result.data` に入らない |
| UT-IMP-110 | 旧形式（配列）の設定も同じ規則で受け付ける | `[{id, value}]` |
| UT-IMP-111 | 件数の上限とファイルの大きさ | `checkImportFileSize` は上限以下で null、`IMPORT_MAX_FILE_BYTES + 1` で「大きすぎ」。棚卸が上限を超えれば invalid |
| UT-IMP-112 | エラーは先頭5件までにまとめる | errors は5件以下 |
| UT-IMP-113 | サンプルデータは検証を通る | `sample_data.json` が valid=true |

### 1.14 サンプルデータ整合性 (UT-SD)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-SD-001 | productCode の一意性 | 全商品のproductCodeが重複しない |
| UT-SD-002 | janCode のフォーマット検証 | janCodeが設定されている商品は全てvalidateJanCode通過 |
| UT-SD-003 | stock_transactions の productId が products に存在 | 全取引のproductIdが商品マスタに存在 |
| UT-SD-004 | inventory_counts の items.productId が products に存在 | 棚卸データの全商品IDが商品マスタに存在 |
| UT-SD-005 | category が "consumable" \| "retail" のみ | 全商品のcategoryが有効値のみ |
| UT-SD-006 | transactionType が正しい値のみ | 全取引のtransactionTypeがreceive/use/sell/adjust/disposeのいずれか |
| UT-SD-007 | 入庫の仕入単価と在庫金額 | 入庫はすべて商品の仕入単価（`costPrice`）と同じ `unitCost` を持つ。在庫一覧レポートの在庫金額が全商品で金額になり、「単価なし」にならない |

---

## 2. E2Eテスト

### 2.1 アプリ起動 (E2E-APP)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-APP-001 | アプリが読み込まれ、JSエラーなし、タイトルに"Tana"を含む | タイトル・ヘッダーに"Tana"含む、致命的JSエラーなし |
| E2E-APP-002 | 6つのメインタブが表示される | ダッシュボード/商品/入出庫/棚卸/レポート/設定の6タブ |
| E2E-APP-003 | 設定タブにバージョン情報が表示される | #app-versionが空でなく"-"でもない |

### 2.2 タブ切替 (E2E-TAB)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-TAB-001 | 全6タブが切り替え可能 | 各タブクリック時に対応コンテンツが表示（hidden=false） |
| E2E-TAB-002 | 入出庫サブタブが切り替え可能（入庫/使用/販売/履歴） | 4つのサブタブ全てが切り替え可能 |
| E2E-TAB-003 | レポートサブタブが切り替え可能（在庫一覧/入出庫履歴/使用期限/棚卸差異） | 4つのサブタブ全てが切り替え可能 |

### 2.3 設定 (E2E-SET)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-SET-001 | クリニック情報の保存とリロード後の永続性 | 入力した情報がIndexedDBに保存され、リロード後も保持 |
| E2E-SET-002 | 在庫管理設定の保存 | 期限アラート日数(60日)が保存される |
| E2E-SET-003 | 通知トグルの保存 | チェックを切り替えると値が反転し、その値が即座にIndexedDBに保存される（トグルが無ければ失敗） |
| E2E-SET-004 | アプリバージョンとビルド日時が表示される | #app-version, #app-build-timeが空でない |
| E2E-SET-005 | アップデート確認ボタンがクリック可能でトーストが表示される | ボタンクリックでトーストが表示される（SW未対応環境では警告、未登録環境では「最新バージョンです」） |
| E2E-SET-005b | 更新バナーのどこをクリックしてもapplyUpdateが発火する | バナーテキスト部分のクリックがバナーdivのclickリスナーに到達する |
| E2E-SET-006 | お知らせボタンがクリック可能 | #btn-open-notificationクリックでwindow.openが呼ばれる |
| E2E-SET-RT-001 | 設定フォーム全フィールドの保存→リロード→値保持 | 在庫設定（lowStockThreshold, expiryWarningDays, scanSoundEnabled, defaultTransactionType）をDBに保存後、ページリロードして設定画面の各UIフィールドに正しく反映されることを検証。取引タブのデフォルトサブタブも検証。 |

### 2.4 商品管理 (E2E-PRD)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-PRD-001 | 消耗品の商品登録（全フィールド入力） | 商品一覧に表示され、商品数が1以上 |
| E2E-PRD-002 | 物販商品の登録とカテゴリフィルター確認 | retail商品が登録され、カテゴリフィルターで表示確認 |
| E2E-PRD-003 | 商品詳細に全フィールドが表示される | 商品カードクリックで詳細オーバーレイが表示(hidden=false) |
| E2E-PRD-004 | 商品名の編集 | 商品名を変更して保存 → DB上の値が更新される |
| E2E-PRD-005 | 商品の削除（ソフトデリート）→ 一覧から消える | isActive=false設定後、一覧から非表示（カウント-1） |
| E2E-PRD-006 | 商品名で検索 | 検索フィールドに入力 → 一致する商品のみ表示 |
| E2E-PRD-007 | JANコードで検索 | JANコード入力 → 対応商品のみ表示 |
| E2E-PRD-008 | カテゴリフィルター | consumableフィルター → 用意した消耗品は出て物販は出ない。表示された全商品のDB上のカテゴリがconsumable |
| E2E-PRD-RT-001 | 商品フォーム全フィールドの保存→再編集→値保持 | 商品を全フィールド入力して登録後、編集画面を再度開いて全フィールドの値が保持されていることを検証するラウンドトリップテスト。対象: name, nameKana, janCode, category, unit, defaultPrice, costPrice, trackExpiry, expiryAlertDays, minStock, supplier, notes |

### 2.5 入出庫管理 (E2E-TXN)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-TXN-001 | 入庫取引の登録（全フィールド） | 商品選択・数量100・単価500・ロット・期限・備考を入力し保存成功。DBにロット・期限つきで1件入る（ロット欄が無ければ失敗） |
| E2E-TXN-002 | 使用取引の登録 | 使用数量10で保存成功 |
| E2E-TXN-003 | 販売取引の登録 | 販売数量5で保存成功 |
| E2E-TXN-004 | trackExpiry 商品でロット/使用期限フィールドが表示される | ロット番号・使用期限入力フィールドが存在（非null） |
| E2E-TXN-005 | 取引履歴フィルター | 種別フィルター"receive"選択 → 入庫取引のみ表示（1件以上） |
| E2E-TXN-006 | 在庫が商品カードに反映される | receive +100, use -10, sell -5 → DB上の在庫合計が85 |
| E2E-TXN-007 | 取引履歴 商品フィルター | 商品選択で絞り込み → 該当商品の取引のみ表示 |

### 2.6 棚卸 (E2E-CNT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-CNT-001 | 新規棚卸を開始 → 商品が表示される | status='in_progress'の棚卸レコードが作成される |
| E2E-CNT-002 | テンキー入力 → カウント更新 | 品目を押してテンキーを開き、C・1・8・確定を押す。その品目が actualQuantity=18・status='counted' で保存される |
| E2E-CNT-003 | 画面で棚卸完了 → ステータスが "completed" | 2品目をテンキーで数え（1品目は在庫より2少なく）、「棚卸完了」と確認の OK を押す。status='completed'、調整の取引は1品目の -2 だけ（進行中の棚卸が無ければ自分で始める） |
| E2E-CNT-004 | 棚卸差異レポートが利用可能 | 用意した完了済みの棚卸がレポートセレクターの選択肢に出る |
| E2E-CNT-005 | 棚卸履歴ヘッダーが1つだけ表示される（二重表示バグ防止） | `#tab-inventory`内の「棚卸履歴」h3要素が1つだけ |
| E2E-CNT-006 | 棚卸履歴に完了済み棚卸が表示される | 履歴アイテムが1件以上あり、ヘッダーも1つだけ |
| E2E-CNT-007 | 棚卸履歴が空の場合にヘッダーが1つだけ表示される | ヘッダー1つと「履歴がありません」の空状態メッセージ |

### 2.7 ダッシュボード (E2E-DSH)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-DSH-001 | 在庫不足アラートが表示される | 用意した商品（在庫8・最低在庫数50）の行が在庫不足アラートに出る |
| E2E-DSH-002 | 使用期限アラートが表示される（期限切れロットあり） | 用意した期限切れロット（LOT-EXPIRED）の行が使用期限アラートに出る |
| E2E-DSH-003 | 最近の取引が表示される | 用意した取引（備考「直近の使用」）が最近の入出庫に出る |

### 2.8 レポート (E2E-RPT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-RPT-001 | 在庫レポートに商品が表示される | 行が1件以上あり、サンプルデータの「セイリン鍼 J-15」が含まれる |
| E2E-RPT-002 | 入出庫履歴レポートに取引が表示される | 行が1件以上ある |
| E2E-RPT-003 | 使用期限レポートに期限管理対象商品が表示される | 行が1件以上あり、全行のロット番号がLOT-で始まる |
| E2E-RPT-004 | 棚卸差異レポートに完了した棚卸が表示される | status='completed'の棚卸セッションが存在する |
| E2E-RPT-009 | 在庫レポート カテゴリフィルター | 消耗品選択→消耗品のみ表示、件数が全件より少ない |
| E2E-RPT-010 | 在庫レポート 並び替え | 在庫数昇順/降順でソートが正しく適用される |
| E2E-RPT-011 | 入出庫履歴レポート 商品フィルター | 商品選択→該当商品の取引のみ表示 |
| E2E-RPT-012 | 入出庫履歴レポート 種別フィルター | 入庫選択→「入庫」種別の取引のみ表示 |

### 2.9 データ管理 (E2E-DM)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-DM-001 | サンプルデータ読み込み → 商品が表示される | 商品数が15件以上表示される |
| E2E-DM-002 | エクスポートのボタンで JSON がダウンロードされる | 設定画面のボタンを押してダウンロードされたファイルを読む。appName='tana'、商品の件数が DB と一致、設定に business_info・inventory_settings・notification_enabled を含む |
| E2E-DM-003 | 画面でエクスポート → 全削除 → インポート → データ復元 | ボタンで書き出したファイルを、画面の全削除（「削除」の入力つき）のあと、ファイル選択と確認の OK で取り込む。商品・取引が id ごとに元と同じ、棚卸の件数も一致 |
| E2E-DM-004 | 画面の全データ削除（2段の確認）→ 全て空になる | 1段目の OK、2段目で「削除」と入力して OK。products/stock_transactions/inventory_counts全て0件 |

### 2.10 バリデーション (E2E-VAL)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-VAL-001 | 商品名なしで保存 → エラー | 商品名のエラートーストが出て、かつフォームが開いたまま |
| E2E-VAL-002 | 取引数量 0 で保存 → エラー | 用意した商品を選び数量0で保存 → 「数量は1以上」のトーストが出て、取引件数が変わらない |
| E2E-VAL-003 | 無効な JSON のインポート → エラー | appName不正のデータ → valid=false, errorsあり |
| E2E-VAL-004 | 不正な JAN コード → エラー | チェックディジット不正/桁数不正/英字含む → 全てvalid=false |

### 2.11 UI品質ガード (E2E-QA)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-QA-001 | ダッシュボードに undefined/NaN が表示されない | テキスト内容にundefined/NaNが含まれない |
| E2E-QA-002 | 商品一覧に undefined/NaN が表示されない | 同上 |
| E2E-QA-003 | 商品詳細に undefined/NaN が表示されない | 同上（先頭の商品の詳細を必ず開く。カード・詳細が出なければ失敗） |
| E2E-QA-005 | 取引履歴に undefined/NaN が表示されない | 同上 |
| E2E-QA-006 | 棚卸タブに undefined/NaN が表示されない | 同上 |
| E2E-QA-007 | 在庫一覧レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-008 | 入出庫履歴レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-009 | 使用期限レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-010 | 棚卸差異レポートに undefined/NaN が表示されない | 同上（サンプルの完了済み棚卸を必ず選び、差異の行が出てから見る） |
| E2E-QA-011 | 設定タブに undefined/NaN が表示されない | 同上 |
| E2E-QA-012 | 商品一覧にカテゴリ内部値が漏出していない | consumable/retailが表示されない |
| E2E-QA-013 | 商品詳細にカテゴリ内部値が漏出していない | 同上（先頭の商品の詳細を必ず開く） |
| E2E-QA-014 | 在庫一覧レポートにカテゴリ内部値が漏出していない | 同上 |
| E2E-RPT-005 | 在庫一覧に最低在庫が数値で表示される | 各行のminStockセルが数値のみ |
| E2E-RPT-006 | 在庫一覧のカテゴリが日本語で表示される | 「消耗品」「物販」のみ |
| E2E-RPT-007 | 在庫一覧のステータスバッジに色が付いている | status-zero/low/normalクラスが適用 |
| E2E-RPT-008 | 使用期限レポートにステータスバッジの色が付いている | 期限切れ・期限間近・正常の3ロットを持つ商品を自分で用意し、各行のバッジが expiry-expired/warning/normal-badge と「期限切れ」「注意」「正常」になる。表の全行のバッジも3種のどれか（行が無ければ失敗） |
| E2E-CNT-008 | 棚卸履歴アイテムをクリック → 詳細オーバーレイ表示 | 履歴の項目を必ず開き、count-history-detail-overlayが表示される（項目が無ければ失敗） |
| E2E-CNT-009 | 詳細オーバーレイに品目一覧が表示される | 履歴の項目を必ず開き、report-tableのtbody trが1行以上（項目が無ければ失敗） |
| E2E-CNT-010 | 未カウント品目がある状態で完了 → 確認ダイアログ表示 | showConfirmが2回呼ばれ、2回目のメッセージに「未カウントの商品」と「現在の在庫数」を含む |
| E2E-CNT-011 | 確認ダイアログでキャンセル → 棚卸が完了しない | statusがin_progressのまま |
| E2E-CNT-012 | 確認ダイアログで承認 → 完了時点の在庫で補完され棚卸完了 | status=completed、全品目のactualQuantity=systemQuantity（systemQuantity は完了時点の在庫に置き換わる） |

### 2.14 構造的整合性ガード (E2E-SIG)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-SIG-001 | 全ボタンにイベントリスナーが存在する | onclick/addEventListener付きのボタンが全て機能する |
| E2E-SIG-002 | 全getElementById呼び出しのIDがDOMに存在する | script.jsの全IDがindex.htmlに存在 |
| E2E-SIG-003 | 全参照リソースが正常にロードされる | CSS/JS/画像等の外部リソースが全て200応答 |
| E2E-SIG-004 | 全タブに内部値が表示されない（自動探索版） | undefined/NaN/consumable/retail等の内部値が非表示 |
| E2E-SIG-005 | レポートテーブルの全列にデータが存在する | 全レポートの全列セルにデータが存在（差異レポートは棚卸を選んでから。表・行が無いレポートは失敗として出す） |
| E2E-SIG-006 | 全オーバーレイの閉じるボタンが機能する | 各オーバーレイの閉じるボタンで非表示になる |
| E2E-SIG-007 | 全フォームフィールドがsave/loadロジックに配線されている | 商品フォームと設定画面の全input/select/textarea要素が、定義されたフィールドマッピングに含まれていることを検証する構造的整合性テスト。新フィールド追加時にマッピング漏れを自動検出する。 |

### 2.15 ユーザーマニュアルへの導線 (E2E-MAN)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-MAN-001 | ヘッダーに「使い方」リンク（どのタブでも見える） | 全6タブで #header-manual-link が表示され、href=/manual.html・target=_blank・rel に noopener を含む |
| E2E-MAN-002 | 設定のアプリ情報に「ユーザーマニュアル」ボタン | 「アプリ情報」カード内に #settings-manual-link が表示され、href=/manual.html・target=_blank・rel に noopener を含む |
| E2E-MAN-003 | リンク先のマニュアルが開ける | /manual.html が HTTP 200 で「ユーザーマニュアル」を含む |
| E2E-MAN-004 | 「使い方」がBuild表示・タイトルと重ならない（PC幅・スマホ幅） | 1280px・375px の両方で、リンクの矩形が Build 表示・タイトルと交差せず、ヘッダー内に収まる |

---

## 3. ワークフローE2Eテスト

### 3.0 概要

ワークフローE2Eテストは、個別機能のテスト（e2e.test.js）とは異なり、複数の機能を組み合わせた実際のユースケースを検証する。「さくらクリニック」という架空の鍼灸院を舞台とした8つのシナリオを通じて、アプリの全機能がユーザーの日常業務フローの中で正しく動作することを確認する。

- **テストファイル**: `local_app/e2e.workflow.test.js`
- **ヘルパーモジュール**: `local_app/e2e.helpers.js`（`e2e.test.js` と共有）
- **ユースケース定義**: `docs/usecases.md`
- **テスト数**: 39件

### 3.1 UC1: 開業準備 — 初期セットアップ (WF-UC1)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC1-001 | 事業者情報を入力・保存する | 保存後リロードしても情報が保持される |
| WF-UC1-002 | 在庫管理設定（期限アラート30日）を保存する | 設定がIndexedDBに保存される |
| WF-UC1-003 | 消耗品（セイリン鍼 J-15）を登録する | 商品が登録されカウント1 |
| WF-UC1-004 | 物販商品（グルコサミンサプリ）を登録する | 商品が登録されカウント2 |
| WF-UC1-005 | ダッシュボードに商品数が反映される | 登録商品数=2 |

### 3.2 UC2: 初回入荷 — 在庫の受け入れ (WF-UC2)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC2-001 | 消耗品を入荷する（数量200、ロットLOT-2026A、期限2027-12-31） | 入荷取引がロット・期限つきで1件記録される |
| WF-UC2-002 | バーコードスキャンで物販を入荷する（数量20） | スキャンで商品特定、入荷記録 |
| WF-UC2-003 | ダッシュボードに在庫合計220が反映される | 総在庫数=220 |
| WF-UC2-004 | 在庫不足アラートが表示されない | アラートセクション空 |

### 3.3 UC3: 日常業務 — 消費と販売 (WF-UC3)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC3-001 | 消耗品を使用する（数量30） | 使用取引記録、在庫170 |
| WF-UC3-002 | 物販を販売する（数量2） | 販売取引記録、在庫18 |
| WF-UC3-003 | ダッシュボードに在庫数が更新される（170、18） | 総在庫数=188 |
| WF-UC3-004 | minStockを200に変更すると在庫不足アラートが表示される | アラートにセイリン鍼表示 |
| WF-UC3-005 | 最近の取引に2件以上表示される | 取引サマリーに表示あり |

### 3.4 UC4: 期限管理 — 消費期限の確認と対応 (WF-UC4)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC4-001 | ダッシュボードに期限アラートが表示される | 期限切れ/期限間近アイテム表示 |
| WF-UC4-002 | 期限レポートにロット別ステータスが表示される | テーブルにロット情報あり |
| WF-UC4-003 | 期限切れ・期限間近のバッジ色が正しい | LOT-OLD は expiry-expired-badge「期限切れ」、LOT-NEAR は expiry-warning-badge「注意」（2行ちょうど） |
| WF-UC4-004 | 期限管理OFFの商品が期限レポートに出ない | trackExpiry=false商品が非表示 |

### 3.5 UC5: 月次棚卸 — 在庫確認と調整 (WF-UC5)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC5-001 | 新規棚卸を開始する | in_progressセッション作成 |
| WF-UC5-002 | テンキーで商品1の実数量165を入力する（差異-5） | actualQuantity=165, status=counted |
| WF-UC5-003 | テンキーで商品2の実数量20を入力する（差異+2） | actualQuantity=20, status=counted |
| WF-UC5-004 | 棚卸を完了する（確認ダイアログ承認） | status=completed、調整取引2件生成 |
| WF-UC5-005 | 棚卸履歴に完了済みセッションが表示される | 履歴リストに表示あり |
| WF-UC5-006 | 差異レポートでセッションを選択して差異が表示される | セッション選択、差異の行が1件以上 |

### 3.6 UC6: レポート活用 — 経営分析 (WF-UC6)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC6-001 | 在庫レポートに全商品一覧が表示される | テーブルに行あり |
| WF-UC6-002 | カテゴリフィルタで消耗品のみ/物販のみを表示する | フィルタ切替で件数変化 |
| WF-UC6-003 | ソートで在庫数昇順/降順を切り替える | 2行以上あり、ソート順が正しく反映 |
| WF-UC6-004 | 取引履歴レポートの種別フィルタ | 入庫のみ表示 |
| WF-UC6-005 | 期限レポートにロット情報とステータスバッジが表示される | テーブル・バッジ表示 |
| WF-UC6-006 | 差異レポートにセッションが表示される | セッション選択肢あり |

### 3.7 UC7: データ保全 — バックアップと復元 (WF-UC7)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC7-001 | エクスポートのボタンでJSONが正しく書き出される | ダウンロードされたファイルを読む。appName=tana、データ件数確認 |
| WF-UC7-002 | 画面の全データ削除で商品0件・取引0件になる | 2段の確認（「削除」の入力つき）を画面で行い、全ストア空 |
| WF-UC7-003 | エクスポートしたファイルを画面からインポートして復元する | ファイル選択と確認の OK で取り込み、件数が復元前と一致 |
| WF-UC7-004 | 復元後のダッシュボードが正常に表示される | 在庫概要が正常表示 |

### 3.8 UC8: 商品管理 — 検索・編集・削除 (WF-UC8)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC8-001 | 商品名で検索してフィルタ結果を確認する | 部分一致で絞り込み |
| WF-UC8-002 | JANコードで検索して結果が表示される | 1件表示 |
| WF-UC8-003 | カテゴリフィルタで消耗品/物販を切り替える | フィルタ切替で件数変化 |
| WF-UC8-004 | 商品を編集して名前を変更する | DB上の商品名が更新 |
| WF-UC8-005 | 商品を削除する（論理削除、isActive=false） | 一覧から非表示、DBにisActive=false |

---

## 4. セキュリティ・不具合修正のE2Eテスト

### 4.0 概要

- **テストファイル**: `local_app/security.e2e.test.js`
- **テスト数**: 54件（SEC 13件・BUG 29件・LOW 3件・SCN 4件・GAP 5件）
- **動かし方**: 各テストは新しいブラウザコンテキスト（`createIncognitoBrowserContext`。IndexedDB と Service Worker が空）で動く。本番の HTML のまま動かし、テストの側で要素やアプリの関数を足さない・差し替えない（ブラウザの API を包む・外部ライブラリ `html5-qrcode` を偽のものに替えて配るのは、カメラを使わないための例外。SCN の節）
- **飛ばす条件**: `E2E_APP_IP`・`E2E_APP_HOST` のどちらも無ければ飛ばす（他の E2E と同じ）
- **ヘッダーの正**: SEC-004 は `local_app/vercel.json` の `headers` を読み、nginx の応答と照らし合わせる

### 4.1 インポート検証・描画の安全化・配信 (SEC)

| ID | テスト内容 | 確かめること |
|----|-----------|------------|
| SEC-001 | 細工した JSON（XSS 9経路）のインポートは拒否され、DB は変わらない | 画面のインポートで検証エラーになり、4ストアの中身がインポート前と同じ |
| SEC-002 | 既に DB にある細工したデータでも、どの画面でもスクリプトが動かない | DB に直接入れた値を全タブで描画しても、スクリプトが実行されない |
| SEC-003 | どの画面にもインラインのイベント属性が無く、CSP の違反も出ない | `on*` 属性が DOM に無く、CSP の違反が報告されない |
| CSP-001 | style-src は self だけで、どの画面でも CSP の違反が出ない | nginx・vercel.json の CSP に `unsafe-inline` が無い。配信する HTML（`/`・manual・promotion・usecases_showcase・notify）に `style` 属性・`<style>` が無く、script.js に style 属性を組み立てる文字列が無い。全タブ・サブタブ・商品の詳細/編集/新規・削除の確認・棚卸履歴の詳細・進行中の棚卸（進み具合の棒の幅は CSSOM で入る）・テンキー・スキャン・更新のバナー・トースト・印刷（ダッシュボード・レポート）・文書のページを開いて、違反が0件 |
| SEC-004 | nginx のヘッダーが vercel.json と一致し、テストのファイルは配信しない | 応答ヘッダーが vercel.json と同じ。`*.test.js`・`*.spec.js`・`e2e.helpers.js`・`test-fixtures/` は配信されない |
| SEC-005 | 在庫設定の既定の取引種別が壊れていても入出庫の画面は壊れない（V2） | `normalizeInventorySettings` で既定の入庫に戻る |
| SEC-006 | URL の tab に知らない値を入れてもダッシュボードを出す | `TAB_NAMES` に無い値はダッシュボード |
| SEC-007 | 画面のエクスポート→全削除→インポートで全項目が戻る | 通知設定・写真・削除済みの商品・棚卸まで元どおり |
| SEC-008 | 進行中の棚卸が重なるインポートは丸ごと取り消され、何も書かれない | 既存の進行中とファイルの進行中が合わせて2件になるとき、4ストアとも変わらない |
| SEC-009 | 既存の有効な商品と商品コードが重なる商品は、次の番号に振り直して取り込む | 振り直した商品が入り、次のエクスポートもそのまま取り込める |
| SEC-010 | 確認ダイアログの間に参照先の商品が消えたら、インポートは何も書かない（④） | 書き込みのトランザクションの中で参照先を確かめ直して取り消す |
| SEC-011 | 設定は決まったキーだけ取り込む | 通知の印（`notification_hash`）・`__proto__`・知らないキーは書かない |
| SEC-012 | 画面の操作で作った境界のデータも、エクスポート→全削除→インポートで戻る | 負の在庫を数えずに自動補完した棚卸・999999 の入庫2回を 0 と数えた調整（-1999998）を、画面のボタンで書き出し・全削除・取り込みして元どおり |
| SEC-013 | 改修前の Service Worker が画面をキャッシュしていても、更新して読み込み直すと CSP の付いた HTML になる | テストのコンテナ内の中継で、旧の配信（ヘッダー無し・origin/master の `sw.js`。`test-fixtures/sw.origin-master.js`）をキャッシュさせ、新しい配信へ切り替えて更新のバナーを押す。読み込み直した HTML に CSP があり、差し込んだ script が動かない |

### 4.2 不具合修正の回帰 (BUG)

| ID | テスト内容 | 対応 |
|----|-----------|------|
| BUG-001 | 棚卸のテンキーで 0 も空も確定できる | B1 |
| BUG-002 | 棚卸の最中の入庫を調整で二重に数えない（完了時点の在庫で調整する） | B2 |
| BUG-003 | 棚卸完了の連打で調整が二重にならない | B6 |
| BUG-004 | 入出庫の保存の連打で二重に登録せず、保存後はフォームが空になる | B7・#04 |
| BUG-005 | 期限の近いロットを使い切ったら、期限アラート・レポートから消える | B3 |
| BUG-006 | 在庫金額順の並べ替えがアプリの保存形式（使用は負数）で正しい | B4 |
| BUG-007 | 全削除して再読み込みしてもサンプルが戻らず、設定欄に旧値が残らない | B8・B9 |
| BUG-008 | 期限レポートの行が崩れない（`tr` は table-row、状態はバッジ） | B10 |
| BUG-009 | `hidden` の要素はどの画面でも表示されない（新規登録の写真・写真を削除・テンキーの写真） | B11 |
| BUG-010 | 削除した商品の在庫は合計に入らず、削除した商品のコードで新規登録できる | B12 |
| BUG-011 | 後から登録した商品が、再読み込みなしで履歴・レポートの商品フィルタに出る | B13 |
| BUG-012 | 数量の 1.9・1e3・巨大な数は丸めずに拒否する | B14 |
| BUG-013 | お知らせの確認（`?_t=`）を Service Worker がキャッシュに溜めない | B15 |
| BUG-014 | 期限当日は「期限切れ」にしない（西のタイムゾーンでも） | B5 |
| BUG-015 | 商品コードの自動採番は P-NNNN の最大値＋1、期限アラート日数の初期値は在庫設定の値 | #19・#07 |
| BUG-016 | 商品を編集して保存するだけで、期限アラート日数 0 が 30 に変わらない | ⑥ |
| BUG-017 | 使用の確認ダイアログの間に別のタブで商品が消えたら、取引を書かない | ④ |
| BUG-018 | カメラの起動中に閉じても、起動後にカメラを止める | #09。偽のカメラを必ず起動させ、トラックが1本以上できてから全部止まることを待つ |
| BUG-019 | 商品の検索を素早く打ち替えても、最後の条件の一覧になる | ⑦ |
| BUG-020 | 自前の期限アラート日数を持たない商品は、編集・新規の保存で日数を書き込まない | ⑥ |
| BUG-021 | 進行中の棚卸の品目が無い商品を指すインポートは拒否する | レビュー |
| BUG-022 | 商品コードが空の有効な商品が2件あっても、それぞれ編集して保存できる | レビュー |
| BUG-023 | 履歴の「削除された商品」の行を押しても、編集・削除のできる詳細画面を開かない | レビュー |
| BUG-024 | インポートで商品コードを振り直したら、取り込む棚卸の品目のコードも新しくする | ③ |
| BUG-025 | 棚卸の調整の取引は、完了した日の日付で記録する | レビュー |
| BUG-026 | 同じ商品が2回入った棚卸が DB にあっても、完了で調整を二重に書かない | R1-1。第3回 T4 からは、数が同じ2行は開いたときに1行にまとめ、完了で調整は1件（−3）だけ書く。重複したまま完了しようとしたときの拒否（「同じ商品が棚卸に2回入っています」）は UT-OVF-002 が見る |
| BUG-028 | 取り込みで、既存と合わせた在庫が上限を超えるなら全体を取り消す | R2-1。既存との合算・ファイル内の調整2件とも「インポートエラー: 在庫が上限…」で、4ストアとも変わらない |
| BUG-029 | 上限の手前で2つのタブから同時に入庫しても、在庫は上限を超えない | R2-2。3つ目のタブで取引のストアを握って2つの保存の読み出しを揃え、1件だけ記録・もう1件は「在庫が上限」 |
| BUG-027 | インポートで受け付けない長さの値は、画面の保存でも受け付けない | R1-2。単位21文字の商品・事業者名201文字は保存しない |
| BUG-030 | 更新バナーが出ている間も、題名・「使い方」・タブ・「更新する」が互いに覆われない | 幅 375・320・1280px、商品の画面のスクロールの上・中・下で、各要素の真ん中の `elementFromPoint` がその要素（か中の子）。タブは並びの真ん中へ寄せてから見る。続けてトーストを出し、バナーの下に出て題名・「使い方」・「更新する」を覆わないこと |
| BUG-031 | トーストは上の枠の中でタブの並びの下に出て、題名・タブ・バナー・各タブの画面の上端の操作を覆わず、タブを切り替えても残る（幅 375・1280px） | 初回起動の「サンプルデータを読み込みました」が出た状態で、トーストが `.app-top` の中にあってタブの並びの下端より下、矩形が題名・タブの並び・バナーと交わらず、各タブの真ん中の `elementFromPoint` がそのタブ（並びの真ん中へ寄せてから見る）。開いた直後・下までスクロール・バナーが出た（「更新する」も当たる）の3つで見る。バナーと長い知らせが両方出ても、枠の下端は画面の高さの4割以下。続けて長い知らせ（info）を出したまま6つのタブを本物のクリックで回り、どのタブでも知らせが残り、画面の上端の操作（最初に見えるボタン・入力・リンク・押せる行。棚卸は「新規棚卸を開始」）の真ん中の `elementFromPoint` がその操作でトーストと交わらない。長い知らせを × で閉じてから（帯が出ている間はお知らせは待つ。BUG-033）お知らせ（押すと開く info）を出し、同じく6つのタブを回って残り、`window.open` は呼ばれず `notification_hash` も変わらない。その後に本文を押すと `/notify.html` が開いて閉じる。error もタブを切り替えて残り、success は帯に入らず（画面の下に浮く）3秒で消え、帯の error はその間も後も残る |
| BUG-032 | お知らせのトーストを別のトーストに置き換えた後・閉じた後に出した別のトーストを押しても、お知らせが開かない | お知らせのトーストを出し、(a) 閉じずに error に置き換える、(b) × で閉じて info を出す。どちらも本文を本物のクリックで押して、`window.open` が呼ばれず、`notification_hash` が変わらない。error・info のトーストは残る |
| BUG-033 | 初回起動でサンプルの知らせとお知らせが両方来ても、どちらも消えずに順に出る | お知らせを止めずに初回起動し、サンプルの読み込み（初回起動の印）とお知らせの確認（`_pendingNotificationHash`）の両方が済むのを待つ。帯を × で閉じていくと、サンプルの知らせとお知らせの両方が出る。お知らせの本文を押すと `/notify.html` が開いて閉じる。続けて、お知らせを出した直後に error を出すと error が出て、error の本文を押してもお知らせは開かない。error を × で閉じるとお知らせが出る。お知らせが出ている間に同じお知らせを出しても1つだけで、× で閉じたら帯は消える。error が出ている間に来たお知らせは待ち、error を閉じたら出て、押すと開く |
| BUG-034 | 成功の知らせは画面の下に浮き、中身の位置をずらさず、真下の商品を押せる（幅 375・1280px） | 商品の画面で帯に info を出したまま success を出す。最初の3枚の商品カードの上端が、success を出す前・出ている間・消えた後（3秒）で同じ。帯の info は置き換わらず残る。浮く知らせ（`#toast-float`）は画面の下半分にあり、真ん中の `elementFromPoint` は浮く知らせではなく商品カード。そこを本物のクリックで押すと商品の詳細が開く |
| BUG-036 | 商品フォームを開いたまま出た error が、フォームを閉じずに見える（幅 375・1280px） | 商品追加のフォームで、(a) 商品名を空にして保存（入力の検証の失敗「商品名は必須です」）、(b) 商品コードを既存の P-0001 にして保存（「その商品コードは既に使用されています」）。保存ボタンはフォームを下まで流して本物のクリックで押す。どちらも帯がフォームの窓の中にあり、真ん中の `elementFromPoint` が帯で、画面の中、題名の下端より下。フォームは開いたまま。帯の × で閉じられる。流れを上に戻すと帯は最初の入力欄（商品コード）より上。帯の `role` は `alert`。浮く成功の知らせは窓より手前（一時的に押せる形にして `elementFromPoint` が浮く知らせ）。フォームを閉じると帯は `.app-top` のタブの並びの下へ戻り、見える |
| BUG-037 | どの窓を開いていても error が窓の中で見える（幅 375・1280px） | `.overlay` が7つ（商品フォーム・商品詳細・取引入力・スキャン・数量入力・棚卸詳細・確認ダイアログ）であること。1つずつ開いて error を出し、帯がその窓の中にあり、真ん中の `elementFromPoint` が帯で、画面の中。商品フォームの上に確認ダイアログを重ねたときは確認ダイアログの中、確認ダイアログを閉じたら商品フォームの中へ戻る。窓の中でも順番待ちが効き（error が出ている間のお知らせは待ち、× で閉じたら窓の中に出て `role="status"`、押すと `/notify.html` が開いて閉じる）、窓を閉じたら帯は `.app-top` へ戻る |
| BUG-038 | 7つの窓のどれを開いても、右上の Build 表示が窓の上に出ない（幅 375・1280px） | 表示は `pointer-events: none` なので、一時的に押せる形にして、表示の真ん中の `elementFromPoint` で重なり順を見る。窓が無いときは表示そのもの。7つの窓を1つずつ開くと、開いた窓（か中の要素）。閉じたら表示そのものに戻る |
| BUG-035 | 知らせの読み上げの属性 | 帯は error のとき `role="alert"`（`aria-live` なし）、info・お知らせのとき `role="status"`・`aria-live="polite"`（error から待ちのお知らせへ移ったときも付け替わる）。浮く知らせは `role="status"`・`aria-live="polite"` |

### 4.3 カメラのクイックスキャン (SCN)

本物のカメラは使わない。`openFreshPage({ fakeScanner: true })` は `lib/html5-qrcode.min.js` の取得を横取りし、偽のライブラリ（`FAKE_SCANNER_LIB`）を返す（Service Worker のキャッシュは `setBypassServiceWorker` で通さない）。偽のライブラリは `start` に渡された読み取り成功の関数を覚え、テストは `window.__scan.read(JAN)` でそれを呼ぶ。`window.__scan.deny` を立てると `start` がカメラの許可の拒否（`NotAllowedError`）で失敗する。アプリの関数は差し替えない。

| ID | テスト内容 | 確かめること |
|----|-----------|------------|
| SCN-001 | ダッシュボードの「スキャンして入庫」「スキャンして使用」で読めた JAN | 入出庫タブの該当のサブタブで、その商品が選ばれ、「〜を選択しました」が出る。スキャナーは閉じてカメラも止まる |
| SCN-002 | 未登録の JAN・壊れた JAN | 壊れた JAN は「無効なバーコードです」でスキャナーは開いたまま。未登録の JAN は登録の案内を出し、OK で JAN を入れた新規登録のフォームを開く |
| SCN-003 | 続けて同じ JAN を読んだとき | 1回目は商品詳細を開く。1999 ミリ秒後に同じ JAN を読んでも何もせずスキャナーは開いたまま。2000 ミリ秒後ならまた読める（ページの時計 `Date.now` を止めて進めるので、実時間に左右されない） |
| SCN-004 | カメラの許可が拒まれたとき | 「カメラの使用が許可されていません」を出し、別の条件での起動のやり直しはしない（start は1回）。閉じるボタンで閉じられる |

### 4.4 テストが無かった操作 (GAP)

| ID | テスト内容 | 確かめること |
|----|-----------|------------|
| GAP-001 | 設定の「サンプルデータ読み込み」 | 確認の後にサンプルの商品を足し、既存の商品は残る。データ件数の表示が追従する。キャンセルなら何も書かない |
| GAP-002 | ダッシュボードのバックアップの案内 | 未エクスポートと 31 日前は出し、30 日前は出さない。画面からエクスポートすると消え、設定に最終エクスポートの日時が出る |
| GAP-003 | ダッシュボードの「棚卸開始」 | 棚卸の画面へ移り、在庫を写した進行中の棚卸が1件できる |
| GAP-004 | ダッシュボードの登録商品数・在庫総数のカード | 商品一覧へ移る。在庫総数は、前に別のレポートを開いていても在庫一覧レポートを開く |
| GAP-005 | 入出庫の履歴・入出庫履歴レポートの期間の絞り込み | 開始日・終了日を含む範囲だけを出す |

### 4.6 アップデート（古い版→新しい版）(UPD)

`update.e2e.test.js`。ほかの E2E は毎回まっさらなブラウザで動くので、前の版を入れた端末が新しい版へ移る流れをここで通す。
テストのコンテナの中に Vercel と同じヘッダー（`Cache-Control: public, max-age=0, must-revalidate`・ETag・その版の `vercel.json` のヘッダー）で返す配信を立て、配る版を途中で替える。
ブラウザはプロファイル（userDataDir）を残したまま閉じて開き直す。古い版は `scripts/prepare_old_versions.sh` の一覧（1つ前 8f09765・2つ前 ea90739・3つ前 eaceee8・第2回の改修の前 d4a17a5・2026-03-14 の 7281e8b）。
「今の版→次の版」は、今の版を写して `CACHE_NAME`・`version.js`・主なファイルの中身を変えたものを次の版として配る。

この E2E の前に、`scripts/test.sh` の最初の段「Service Worker の版」（`node tools/check_sw_version.js check`）が、`sw.js` の `CACHE_NAME` が配信ファイルの中身の印で終わっていること、`PRECACHE_ASSETS` がすべて印の対象に入っていることを確かめる。配信ファイルを変えて版を上げ忘れると、全テストがここで止まる（版が上がらないまま配ると、入れた端末は古い版を出し続け、この E2E が見る流れがそもそも起きない）。

「新しい版に移りきった」は、版の表示（`APP_INFO.buildTime`・設定の Build）・画面が SW から受け取る主なアセット（`/`・`index.html`・`script.js`・`style.css`・`tana.calc.js`・`version.js`・`manual.html`）の中身のハッシュがすべて新しい版・キャッシュが新しい版の1つだけ・更新前に入れたデータが残る・バナーが消える、で見る。

| ID | テスト内容 | 確かめること |
|----|-----------|------------|
| UPD-000 | 古い版の用意 | 3つ以上あり、無ければ落ちる（黙って飛ばさない） |
| UPD-001 | 古い版ごと: アプリを開き直す | 古い版のまま開き、裏で新しい版が入るとバナーが出る。押すと新しい版に移りきる。再読み込みが続かない。閉じて開き直しても新しい版でバナーは出ない |
| UPD-002 | 古い版ごと: 開いたままで「アップデートを確認」 | バナーが出て、押すと新しい版に移りきる |
| UPD-003 | 古い版ごと: オフライン | 古い版でデータごと動き、確認は「更新の確認に失敗しました」。つながったら新しい版へ移れる |
| UPD-006 | 古い版ごと: 取引10,000件・お知らせを読んでいない端末 | お知らせを止めず、本物のマウスのクリック（`page.click`。ボタンの真ん中の座標）で押す。古い版ではお知らせのトーストが「更新する」を覆う（`elementFromPoint` がボタンでない）。1回目はお知らせのページが開いてトーストが閉じ、読み直さない。2回目で 20 秒以内に新しい版へ移りきり、取引の件数が変わらない |
| UPD-007 | 1つ前の版: installed の瞬間に押す・押してすぐ読み直す（各3回） | 新しい SW が installed から 10 秒以内（`ACTIVATE_DEADLINE_MS`）に有効になり、移りきる。CDP の `ServiceWorker.workerVersionUpdated` で古い SW の stopping→starting（Chrome 158 の止めかけ当たり。基本設計 6.1）を見た回だけ、期限を 45 秒（`ACTIVATE_DEADLINE_STALL_MS`）にする |
| UPD-015 | 1つ前の版: 案内を押し、古い SW が stopping になった瞬間に CDP で読み直す（CPU を 1/4 に絞る。最大10回・当たり3回まで） | 古い SW が起こし直された回（当たり）も 45 秒以内に有効になり、開き直せば完全に新しい版になる。当たらなかった回は 10 秒以内。当たりが1回以上あること（再現の仕掛けが効いている印） |
| UPD-004 | 2つのタブ（1つ前の版から） | 片方で更新すると、もう片方はバナーが出たまま。押せば読み込み直して新しい版になる |
| UPD-005 | DB の版が上がる更新（v1→v2）で別のタブが古い版 | 更新したタブは待たされ、理由と解き方を出す。別のタブのバナーを押すと、更新したタブは読み込み直さずに開き、案内は消える |
| UPD-010 | 開いたままの画面に戻る（今の版→次の版） | 画面が表示に戻ったとき（visibilitychange）に更新を確かめ、バナーが出る |
| UPD-011 | 「アップデートを確認」（今の版→次の版） | 確かめている間はボタンを押せない。更新が無ければ「最新バージョンです」、あればバナー。確認が終わらないままにならない |
| UPD-013 | 新しい版が入りきらない（今の版→次の版） | sw.js は取れるがプリキャッシュの1つが 500 のとき、「最新バージョンです」と言わず「更新の確認に失敗しました」。配信が直れば次の確認でバナーが出て移れる |
| UPD-014 | 今の版→次の版: 幅 375px・1280px で、お知らせのトーストが出ている取引10,000件の端末 | お知らせを止めず、本物のクリックで押す。「更新する」の真ん中に当たるのはボタンで、トーストはバナーの下（重ならない）。1回で 20 秒以内に次の版へ移りきり、お知らせのページは開かない。取引の件数が変わらない。次の版でもトーストは上の枠（`.app-top`）の中、タブの並びの下に出る |
| UPD-012 | 今の版→次の版: 開き直す・2つのタブ | どちらのタブも次の版に移りきり、データが残る |

### 4.5 在庫不足の判定と在庫不足アラート閾値 (LOW)

| ID | テスト内容 | 確かめること |
|----|-----------|------------|
| LOW-001 | 在庫 = 最低在庫数は「正常」、少なければ「不足」、0 は「欠品」 | ダッシュボード（件数と一覧）・在庫一覧レポート・商品カード・商品詳細の4か所で同じ判定（T1） |
| LOW-002 | 自前の最低在庫数を持たない商品は在庫不足アラート閾値で判定・表示する | 4か所の判定と、最低在庫の表示が閾値。自前の 0 はそのまま。DB は書き換えない。設定画面に説明があり、閾値を変えるとダッシュボードが追従する（T2） |
| PRC-001 | 商品の価格の小数（T1） | 取り込んだ小数の価格（1234.5678・1e-7）が詳細で丸めず指数表記にならずに出る。編集の欄に読み戻せる形で出て、触らずに保存しても値が変わらない。画面から 98.76・0.05 を保存できる。負・`1e3`・上限超えは拒む。DB の内容を書き出した形で取り込み直せる |
| TXP-001 | 入庫の仕入単価の小数 | 欄は `step=any`・`inputmode=decimal` で 12.345 が妥当。画面から 0.1・0.3・0.4・0.0000001 で入庫すると DB にその値で入る。負・`1e3`・上限超えは「仕入単価は0〜999999999の数」で拒み、取引は増えない。在庫金額順は 0.4 → 0.3 → 0.3（3×0.1。誤差で前に出ない）→ 0.1 → 0.0000002。書き出した形で取り込み直しても単価と並びが変わらない |
| SVL-001 | 在庫一覧の在庫金額の列 | 見出し「在庫金額」が「現在庫」の隣にある。各行の金額は DB の取引から `calculateStockValue` で求めた値と一致（`2,250 円`・`0.3 円`・`1,234,500 円`、在庫マイナスは `0 円`、単価なしは `単価なし`、単価 0 は `0 円`）。在庫金額順の並びは金額の大きい順で、同じ金額は元の並び。幅 375 でページが横にずれず、表は `.report-table-wrap` の中で横に動き、金額は右寄せで1行。印刷（幅 375・1280）では開いているレポートのタブだけが刷られ（ダッシュボードは刷らない）、金額の列が見えて1行のまま、表がページの幅に収まる。PDF に書き出せる |
| BUSY-001 | 描き終わった印に入る非同期の処理（T2） | テンキーを開く・棚卸履歴の詳細・ロット欄の出し分け・通知設定の保存・商品の削除で data-busy が 0 より大きくなり、0 に戻った時点で結果（開いた・描いた・DB に書いた・一覧から消えた）が出ている。削除の確認ダイアログの間は印に入らない |
| OVF-001 | 在庫の上限超えを棚卸で直す（T3） | 古い版の記録（調整2件で在庫 2,001,997,998）があっても棚卸を始められ、その行だけに「在庫の記録が上限を超えています（入力の誤りの可能性）」。数えずに今の在庫で埋めて完了しようとすると止まる。10 と数えて完了すると在庫 10、棚卸の記録（帳簿在庫 2,001,997,998・実数 10）と直す調整（10 − 2,001,997,998）が残る。書き出し→全削除→取り込みで件数と在庫が戻る。直した棚卸だけを進行中に戻すファイルは「上限を超える棚卸の調整…」で拒否し、何も変えない。直す調整を外したファイルは「在庫が上限」で拒否 |
| DUP-001 | 数が同じ重複行（T4） | 同じ商品が数の同じ2行ある古い進行中の棚卸を開くと、1行にまとめて保存し「同じ商品の行を1行にまとめました」。完了すると在庫はその数（足し合わせない） |
| DUP-002 | 数が違う重複行（T4） | 2行を並べて「重複A: 同じ商品が2行あります。どちらが正しい数ですか」と選ばせ、既定は後から入れた数（7）。選ぶまで「棚卸完了」は押せない。2 を選ぶと1行（2）になり、完了すると在庫 2 |
| LOW-003 | 商品フォームの最低在庫数 | 新規・自前の値なしの編集は閾値を出し、触らずに保存しても書き込まない。変えたら自前の値（閾値と同じ値に戻しても自前のまま）。自前の 0 は 0 のまま。空欄はそのときの閾値を自前の値として保存（期限アラート日数の欄と同じ）（T2） |
