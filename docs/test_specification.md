# テスト仕様書 — Tana 在庫管理

## テスト概要

### テスト環境
- ユニットテスト: Jest
- E2Eテスト: Puppeteer + Jest
- 実行環境: Docker コンテナ (Node.js)
- テストコマンド: `npm test` (UT), `docker compose run --rm tana-test` (E2E)

### テスト構成
| 種別 | ファイル | テスト数 |
|------|---------|---------|
| ユニットテスト | tana.calc.test.js | 126件 |
| E2Eテスト（単体機能） | e2e.test.js | 88件 |
| E2Eテスト（ワークフロー） | e2e.workflow.test.js | 39件 |
| **合計** | | **253件** |

### テストID体系
- UT-XXX-NNN: ユニットテスト（XXX=カテゴリ、NNN=連番）
- E2E-XXX-NNN: E2Eテスト 単体機能（XXX=カテゴリ、NNN=連番）
- WF-UCn-NNN: E2Eテスト ワークフロー（n=ユースケース番号、NNN=連番）

### カバレッジ目標
- tana.calc.js: 全エクスポート関数の正常系・異常系・境界値をカバー
- E2E: 全主要ユーザーフローをカバー

---

## 1. ユニットテスト

### 1.1 在庫計算 (UT-STK)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-STK-001 | 入庫のみ → 正の在庫数 | receive 10 → 10を返す |
| UT-STK-002 | 入庫+使用 → 差分 | receive 10, use 3 → 7を返す |
| UT-STK-003 | 入庫+販売 → 差分 | receive 10, sell 2 → 8を返す |
| UT-STK-004 | 入庫+廃棄 → 差分 | receive 10, dispose 1 → 9を返す |
| UT-STK-005 | 入庫+調整 → 調整後 | receive 10, adjust -3 → 7を返す |
| UT-STK-006 | 空配列 → 0 | calculateCurrentStock([]) → 0 |
| UT-STK-007 | 出庫が入庫を超える → 負の値 | receive 3, use 10 → -7を返す |
| UT-STK-008 | calculateStockByLot 異なるロットの在庫計算 | LOT-A: 7, LOT-B: 5（ロット別の在庫数を返す） |
| UT-STK-009 | calculateStockByLot ロット番号なし | ロット番号空文字で1件、quantity 7 |
| UT-STK-010 | calculateStockValue 基本計算 | receive 10@100, use 3 → 700 |
| UT-STK-011 | calculateStockValue 複数入庫単価の加重平均 | 10@100 + 10@200, use 5 → 2250 |
| UT-STK-012 | calculateStockValue 空配列 → 0 | calculateStockValue([]) → 0 |

### 1.2 期限管理 (UT-EXP)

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
| UT-VT-009 | 全有効取引種別 → 各valid | receive/use/sell/adjust/dispose 全てvalid=true |
| UT-VT-010 | 備考1000文字超 → invalid | valid=false, "備考は1000文字以内で入力してください" |

### 1.7 インポートバリデーション (UT-IMP)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-IMP-001 | 有効なインポートデータ → valid | valid=true, errors空配列 |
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
| UT-RPT-001 | buildStockSummaryReport 商品あり | products + transactions → productCode, minStock, status, currentStock 正しい |
| UT-RPT-002 | buildStockSummaryReport カテゴリフィルタ | filterByCategory + buildStockSummaryReport → 指定カテゴリのみ |
| UT-RPT-003 | buildTransactionReport 日付範囲フィルタ | startDate〜endDate範囲の取引のみ返す（日付降順） |
| UT-RPT-004 | buildExpiryReport ステータス色分け | transactions + products → expired/normalステータスを正しく付与 |
| UT-RPT-005 | buildVarianceReport | 棚卸差異レポート生成（variance, summary含む） |
| UT-RPT-006 | buildVarianceReport 空カウント → 空 | null入力 → countDate/status=null, items空配列, summary空オブジェクト |
| UT-RPT-007 | buildStockSummaryReport ステータス判定 | 欠品(zero)/不足(low)/正常(normal)の3ステータスを正しく判定 |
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

### 1.14 サンプルデータ整合性 (UT-SD)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| UT-SD-001 | productCode の一意性 | 全商品のproductCodeが重複しない |
| UT-SD-002 | janCode のフォーマット検証 | janCodeが設定されている商品は全てvalidateJanCode通過 |
| UT-SD-003 | stock_transactions の productId が products に存在 | 全取引のproductIdが商品マスタに存在 |
| UT-SD-004 | inventory_counts の items.productId が products に存在 | 棚卸データの全商品IDが商品マスタに存在 |
| UT-SD-005 | category が "consumable" \| "retail" のみ | 全商品のcategoryが有効値のみ |
| UT-SD-006 | transactionType が正しい値のみ | 全取引のtransactionTypeがreceive/use/sell/adjust/disposeのいずれか |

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
| E2E-SET-003 | 通知トグルの保存 | チェックボックス変更時に即座にIndexedDBに保存される |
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
| E2E-PRD-008 | カテゴリフィルター | consumableフィルター → consumable商品のみ表示 |
| E2E-PRD-RT-001 | 商品フォーム全フィールドの保存→再編集→値保持 | 商品を全フィールド入力して登録後、編集画面を再度開いて全フィールドの値が保持されていることを検証するラウンドトリップテスト。対象: name, nameKana, janCode, category, unit, defaultPrice, costPrice, trackExpiry, expiryAlertDays, minStock, supplier, notes |

### 2.5 入出庫管理 (E2E-TXN)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-TXN-001 | 入庫取引の登録（全フィールド） | 商品選択・数量100・単価500・ロット・備考を入力し保存成功 |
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
| E2E-CNT-002 | テンキー入力 → カウント更新 | 全アイテムの実数値が設定され、numpadオーバーレイが存在する |
| E2E-CNT-003 | 棚卸完了 → ステータスが "completed" | 全アイテムカウント後、status='completed'に更新・調整取引生成 |
| E2E-CNT-004 | 棚卸差異レポートが利用可能 | 完了した棚卸が存在し、レポートセレクターに選択肢あり |
| E2E-CNT-005 | 棚卸履歴ヘッダーが1つだけ表示される（二重表示バグ防止） | `#tab-inventory`内の「棚卸履歴」h3要素が1つだけ |
| E2E-CNT-006 | 棚卸履歴に完了済み棚卸が表示される | 履歴アイテムが1件以上あり、ヘッダーも1つだけ |
| E2E-CNT-007 | 棚卸履歴が空の場合にヘッダーが1つだけ表示される | ヘッダー1つと「履歴がありません」の空状態メッセージ |

### 2.7 ダッシュボード (E2E-DSH)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-DSH-001 | 在庫不足アラートが表示される | #low-stock-alertsにアラートアイテムが表示される |
| E2E-DSH-002 | 使用期限アラートが表示される（期限切れロットあり） | #expiry-alertsにアラートアイテムが表示される |
| E2E-DSH-003 | 最近の取引が表示される | #recent-transactions-summaryに取引アイテムが表示される |

### 2.8 レポート (E2E-RPT)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-RPT-001 | 在庫レポートに商品が表示される | レポートテーブルまたは商品データが表示される |
| E2E-RPT-002 | 入出庫履歴レポートに取引が表示される | レポートテーブルが表示される |
| E2E-RPT-003 | 使用期限レポートに期限管理対象商品が表示される | レポートテーブルまたはロット情報が表示される |
| E2E-RPT-004 | 棚卸差異レポートに完了した棚卸が表示される | status='completed'の棚卸セッションが存在する |
| E2E-RPT-009 | 在庫レポート カテゴリフィルター | 消耗品選択→消耗品のみ表示、件数が全件より少ない |
| E2E-RPT-010 | 在庫レポート 並び替え | 在庫数昇順/降順でソートが正しく適用される |
| E2E-RPT-011 | 入出庫履歴レポート 商品フィルター | 商品選択→該当商品の取引のみ表示 |
| E2E-RPT-012 | 入出庫履歴レポート 種別フィルター | 入庫選択→「入庫」種別の取引のみ表示 |

### 2.9 データ管理 (E2E-DM)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-DM-001 | サンプルデータ読み込み → 商品が表示される | 商品数が15件以上表示される |
| E2E-DM-002 | エクスポートがダウンロードをトリガーする | JSONが生成されappName='tana'を含む有効なデータ |
| E2E-DM-003 | エクスポート → 全削除 → インポート → データ復元 | エクスポート→全削除(0件)→インポート→元の件数に復元 |
| E2E-DM-004 | 全データ削除 → 確認 → 全て空になる | products/stock_transactions/inventory_counts全て0件 |

### 2.10 バリデーション (E2E-VAL)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-VAL-001 | 商品名なしで保存 → エラー | エラートーストが表示されるか、フォームが閉じない |
| E2E-VAL-002 | 取引数量 0 で保存 → エラー | エラートーストが表示される |
| E2E-VAL-003 | 無効な JSON のインポート → エラー | appName不正のデータ → valid=false, errorsあり |
| E2E-VAL-004 | 不正な JAN コード → エラー | チェックディジット不正/桁数不正/英字含む → 全てvalid=false |

### 2.11 UI品質ガード (E2E-QA)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-QA-001 | ダッシュボードに undefined/NaN が表示されない | テキスト内容にundefined/NaNが含まれない |
| E2E-QA-002 | 商品一覧に undefined/NaN が表示されない | 同上 |
| E2E-QA-003 | 商品詳細に undefined/NaN が表示されない | 同上 |
| E2E-QA-005 | 取引履歴に undefined/NaN が表示されない | 同上 |
| E2E-QA-006 | 棚卸タブに undefined/NaN が表示されない | 同上 |
| E2E-QA-007 | 在庫一覧レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-008 | 入出庫履歴レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-009 | 使用期限レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-010 | 棚卸差異レポートに undefined/NaN が表示されない | 同上 |
| E2E-QA-011 | 設定タブに undefined/NaN が表示されない | 同上 |
| E2E-QA-012 | 商品一覧にカテゴリ内部値が漏出していない | consumable/retailが表示されない |
| E2E-QA-013 | 商品詳細にカテゴリ内部値が漏出していない | 同上 |
| E2E-QA-014 | 在庫一覧レポートにカテゴリ内部値が漏出していない | 同上 |
| E2E-RPT-005 | 在庫一覧に最低在庫が数値で表示される | 各行のminStockセルが数値のみ |
| E2E-RPT-006 | 在庫一覧のカテゴリが日本語で表示される | 「消耗品」「物販」のみ |
| E2E-RPT-007 | 在庫一覧のステータスバッジに色が付いている | status-zero/low/normalクラスが適用 |
| E2E-RPT-008 | 使用期限レポートにステータスバッジの色が付いている | expiry-*-badgeクラスが適用 |
| E2E-CNT-008 | 棚卸履歴アイテムをクリック → 詳細オーバーレイ表示 | count-history-detail-overlayが表示される |
| E2E-CNT-009 | 詳細オーバーレイに品目一覧が表示される | report-tableのtbody trが1行以上 |
| E2E-CNT-010 | 未カウント品目がある状態で完了 → 確認ダイアログ表示 | showConfirmが2回呼ばれ、2回目のメッセージに「未カウントの商品」「理論在庫数」を含む |
| E2E-CNT-011 | 確認ダイアログでキャンセル → 棚卸が完了しない | statusがin_progressのまま |
| E2E-CNT-012 | 確認ダイアログで承認 → 理論在庫で補完され棚卸完了 | status=completed、全品目のactualQuantity=systemQuantity |

### 2.14 構造的整合性ガード (E2E-SIG)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| E2E-SIG-001 | 全ボタンにイベントリスナーが存在する | onclick/addEventListener付きのボタンが全て機能する |
| E2E-SIG-002 | 全getElementById呼び出しのIDがDOMに存在する | script.jsの全IDがindex.htmlに存在 |
| E2E-SIG-003 | 全参照リソースが正常にロードされる | CSS/JS/画像等の外部リソースが全て200応答 |
| E2E-SIG-004 | 全タブに内部値が表示されない（自動探索版） | undefined/NaN/consumable/retail等の内部値が非表示 |
| E2E-SIG-005 | レポートテーブルの全列にデータが存在する | 全レポートの全列セルにデータが存在 |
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
| WF-UC2-001 | 消耗品を入荷する（数量200、ロットLOT-2026A、期限2027-12-31） | 入荷取引が記録される |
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
| WF-UC4-003 | 期限切れ・期限間近のバッジ色が正しい | expired=赤、warning=黄 |
| WF-UC4-004 | 期限管理OFFの商品が期限レポートに出ない | trackExpiry=false商品が非表示 |

### 3.5 UC5: 月次棚卸 — 在庫確認と調整 (WF-UC5)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC5-001 | 新規棚卸を開始する | in_progressセッション作成 |
| WF-UC5-002 | テンキーで商品1の実数量165を入力する（差異-5） | actualQuantity=165, status=counted |
| WF-UC5-003 | テンキーで商品2の実数量20を入力する（差異+2） | actualQuantity=20, status=counted |
| WF-UC5-004 | 棚卸を完了する（確認ダイアログ承認） | status=completed、調整取引2件生成 |
| WF-UC5-005 | 棚卸履歴に完了済みセッションが表示される | 履歴リストに表示あり |
| WF-UC5-006 | 差異レポートでセッションを選択して差異が表示される | セッション選択、テーブル表示 |

### 3.6 UC6: レポート活用 — 経営分析 (WF-UC6)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC6-001 | 在庫レポートに全商品一覧が表示される | テーブルに行あり |
| WF-UC6-002 | カテゴリフィルタで消耗品のみ/物販のみを表示する | フィルタ切替で件数変化 |
| WF-UC6-003 | ソートで在庫数昇順/降順を切り替える | ソート順が正しく反映 |
| WF-UC6-004 | 取引履歴レポートの種別フィルタ | 入庫のみ表示 |
| WF-UC6-005 | 期限レポートにロット情報とステータスバッジが表示される | テーブル・バッジ表示 |
| WF-UC6-006 | 差異レポートにセッションが表示される | セッション選択肢あり |

### 3.7 UC7: データ保全 — バックアップと復元 (WF-UC7)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC7-001 | エクスポートでJSONが正しく生成される | appName=tana、データ件数確認 |
| WF-UC7-002 | 全データ削除で商品0件・取引0件になる | 全ストア空 |
| WF-UC7-003 | エクスポートしたデータをインポートして復元する | 件数が復元前と一致 |
| WF-UC7-004 | 復元後のダッシュボードが正常に表示される | 在庫概要が正常表示 |

### 3.8 UC8: 商品管理 — 検索・編集・削除 (WF-UC8)

| ID | テスト内容 | 期待結果 |
|----|-----------|---------|
| WF-UC8-001 | 商品名で検索してフィルタ結果を確認する | 部分一致で絞り込み |
| WF-UC8-002 | JANコードで検索して結果が表示される | 1件表示 |
| WF-UC8-003 | カテゴリフィルタで消耗品/物販を切り替える | フィルタ切替で件数変化 |
| WF-UC8-004 | 商品を編集して名前を変更する | DB上の商品名が更新 |
| WF-UC8-005 | 商品を削除する（論理削除、isActive=false） | 一覧から非表示、DBにisActive=false |
