# Tana - 在庫管理アプリ 詳細設計書

---

## 1. 固定UI要素

アプリケーション全体で常時表示または条件付きで表示される固定UI要素の仕様。

ヘッダー（1.1）・更新バナー（1.4）・メインタブ（1.2）は、この順に1つの枠 `.app-top`（`position: sticky; top: 0; z-index: 100`）に入れ、枠ごと画面の上に止める。中の3つは重ならずに縦に並ぶので、バナーが出るとその高さの分だけタブと本文が下がる。以前はバナーだけを上端に固定（`position: fixed; top: 0; z-index: 1000`）していたため、バナーが題名と「使い方」を丸ごと覆い、幅によってはタブの上側（上端 48px〜バナーの下端）も覆っていた（2026-12-07。BUG-030 が幅 375・320・1280px、スクロールの上・中・下で、題名・「使い方」・各タブ・「更新する」の真ん中がそれぞれ自身に当たることを見る）。

### 1.1 アプリヘッダー

| 項目 | 仕様 |
|------|------|
| 位置 | `.app-top` の先頭（`position: relative`。影を下のバナー・タブの上に出す） |
| z-index | 2（`.app-top` の中） |
| 背景色 | `#ffffff`（白） |
| テキスト色 | `var(--text)`（`#111827`） |
| 高さ | 48px（`height: 48px; display: flex; align-items: center`） |
| パディング | 0 16px |
| 下線 | `border-bottom: 1px solid var(--border)` |
| 影 | なし |

- タイトル: 「Tana - 在庫管理」（font-size: 17px、font-weight: 700、letter-spacing: -0.01em）
- サブタイトル: `display: none` で非表示
- 「使い方」リンク（`#header-manual-link`）: ヘッダー右端に配置し、`/manual.html` を別タブで開く（`target="_blank" rel="noopener"`）。右上の Build 表示と重ならないよう、ヘッダー内で下寄せにする（`align-self: flex-end`）
- 右上の Build 表示（`#app-info-display`）: `position: fixed; top: 6px; right: 10px; z-index: 101; pointer-events: none`。題名の帯（`.app-top`: z-index 100）より手前、窓（`.overlay`: 1500〜2000）より奥に描く。窓を開いている間は窓の背景の奥になり、窓の見出しに重ならない。以前は z-index 9999 で、7つの窓のどれを開いても見出しの右上（数量入力の題名の行・スキャンの閉じるボタンの横など）に重なった（2026-12-08。BUG-038）

### 1.2 メインタブナビゲーション

| 項目 | 仕様 |
|------|------|
| 位置 | `.app-top` の末尾（ヘッダー、出ていればバナーの下） |
| z-index | なし（`.app-top` の中で、ヘッダー・バナーの影の下） |
| 背景色 | `#ffffff` |
| レイアウト | `display: flex; overflow-x: auto` |
| スクロールバー | 非表示（`scrollbar-width: none`） |
| 下線 | `border-bottom: 1px solid var(--border)` |
| 影 | なし |

6つのタブボタン（各ボタンにアイコン `<span class="tab-icon">` 付き）:

| data-tab | ラベル | アイコン | 初期状態 |
|----------|--------|---------|----------|
| dashboard | ダッシュボード | ▦ (`&#x25A6;`) | active |
| products | 商品 | ○ (`&#x25CB;`) | - |
| transactions | 入出庫 | ⇅ (`&#x21C5;`) | - |
| inventory | 棚卸 | ✓ (`&#x2713;`) | - |
| reports | レポート | ≡ (`&#x2261;`) | - |
| settings | 設定 | ⚙ (`&#x2699;`) | - |

- 各ボタン: `flex: 0 0 auto`、`min-width: 64px`、`font-size: 13px`、`flex-direction: column`
- タブアイコン: `font-size: 18px`、`line-height: 1`
- アクティブ状態: `color: var(--primary)`（`#10b981`）、`border-bottom: 2px solid var(--primary)`、`font-weight: 600`
- 非アクティブ状態: `color: var(--text-secondary)`（`#9ca3af`）、`border-bottom: 2px solid transparent`
- hover時（非アクティブ）: `color: var(--text)`
- モバイルでは水平スクロール対応（`-webkit-overflow-scrolling: touch`）

### 1.3 スクロールトップボタン

| 項目 | 仕様 |
|------|------|
| 要素ID | `scroll-top-btn` |
| 位置 | `position: fixed; bottom: 24px; right: 24px` |
| z-index | 900 |
| サイズ | 44px x 44px |
| 形状 | 円形（`border-radius: 50%`） |
| 背景色 | `var(--primary)`（`#10b981`） |
| 表示条件 | `window.scrollY > 300` で `.visible` クラス付与 |
| クリック時 | `window.scrollTo({ top: 0, behavior: 'smooth' })` |
| 影 | `var(--shadow-lg)`（`0 4px 16px rgba(0, 0, 0, 0.08)`） |
| hover時 | 背景色: `var(--primary-dark)`（`#059669`）、`transform: scale(1.1)` |

### 1.4 更新バナー

| 項目 | 仕様 |
|------|------|
| 要素ID | `update-banner` |
| 位置 | `.app-top` の中でヘッダーとメインタブの間（`position: relative`。影をタブの上に出す） |
| z-index | 1（`.app-top` の中） |
| 背景色 | `#f59e0b`（warning色） |
| テキスト色 | `#1f2937` |
| 表示条件 | Service Workerの新バージョン検出時 |

- メッセージ: 「新しいバージョンが利用可能です。」
- 「更新する」ボタン: 白背景
- クリックハンドラ: `#update-banner` div 全体に `click` イベントリスナーを設定。バナーのどこをクリックしても `applyUpdate()` が実行される（SW skip waiting + ページリロード）。ボタンのクリックはイベントバブリングにより親の `#update-banner` div で処理される
- 初期状態: `hidden` 属性で非表示
- トーストとの重なり: バナーもトースト（`#toast`。1.5）も上の枠（`.app-top`）の中の流れにあり、トーストはタブの並びの下に出るので、互いに重ならない。以前はトーストが浮いていて（`position: fixed`）バナーより上に重なり、上端の位置もバナーと重なったので、「更新する」を覆った。お知らせのトーストは自動では消えず、押すとお知らせのページを開いてトーストを閉じるだけなので、バナーを押したつもりで読み直さなかった（2026-12-07。smrm の本番で見つかった形を tana で再現した）
- 直す前の版（8f09765 以前）の端末: 画面のコードと CSS は端末に残っていて直せない。お知らせを読んでいない端末では、1回目の押下はトーストに当たってお知らせが新しいタブで開き、トーストが閉じる（読み直さない）。2回目の押下で新しい版へ移る。入力途中のデータを消す強制の読み直しはしない（UPD-006 が古い版ごとに確かめる）

### 1.5 トースト通知

| 項目 | 仕様 |
|------|------|
| 要素ID | 帯: `toast`（テキスト: `toast-text`、閉じるボタン: `toast-close`）。浮く成功の知らせ: `toast-float`（テキスト: `toast-float-text`） |
| 使い分け | `error`・`info`（お知らせを含む）は帯に出し、× で閉じるまで残す。`success` など短く消える知らせ（`error`・`info` 以外）は画面の下に浮かせ、3秒で消す |
| 位置（帯） | 上に止めた枠（`.app-top`: 題名・更新バナー・タブの並び）の中、タブの並びの下に置く流れの中の帯（`position: relative`。浮かせない）。出ている間は枠の高さが増え、開いている画面の中身が下へずれるので、何も覆わない（更新バナーと同じ考え方）。枠は sticky なので、スクロールしても帯は常にタブの並びの下に見える |
| 位置（窓が開いている間の帯） | 窓（`.overlay`）が開いている間は、帯をいちばん手前の窓（z-index が大きい窓。同じなら DOM で後ろの窓）の見出し（`.overlay-header`）の中の下端に置く。見出しは sticky なので、フォームを下まで流して保存を押しても、帯は題名のすぐ下・入力欄より上に見える。見出しの無い窓は、確認ダイアログでは中身の先頭、スキャンでは上端（右上の閉じるボタンの左）に置く。窓を閉じると `.app-top` のタブの並びの下へ戻す（`placeBand()`。窓の `hidden` の変化を MutationObserver で見張る）。要素ごと動かすので、順番待ち・お知らせのクリックの処理・読み上げの属性はそのまま効く。`.app-top` は z-index: 100 の重なりの文脈なので、帯をそこに置いたまま窓（z-index 1500〜2000）で error を出すと窓の後ろに隠れ、保存ボタンが反応しないように見えた（2026-12-08。BUG-036・037。codex R1-1） |
| 窓の一覧 | `product-form-overlay`（商品登録・編集）・`product-detail-overlay`（商品詳細）・`transaction-form-overlay`（取引入力。いまは開く処理が無い）・`scan-overlay`（バーコードスキャン。見出し無し）・`numpad-overlay`（数量入力）・`count-history-detail-overlay`（棚卸詳細）・`confirm-dialog`（確認ダイアログ。見出し無し）。窓を足すときは `.overlay` にすれば帯の置き場は自動で決まる |
| 位置（浮く知らせ） | `position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 10000`（窓より手前。窓を開いていても見える）。最大幅 `calc(100vw - 32px)`。`pointer-events: none` で、真下のボタン・商品を押すと下の要素に届く。流れの外なので、出るときも消えるときも中身はずれない |
| 経緯 | 以前は `position: fixed; top: 16px; z-index: 10000` で浮かせており、題名とタブの並びに重なった（スマホ幅ではタブがほとんど押せなかった）。次に `placeToast()` でタブの並びの下へ浮かせて置いたら、開いている画面の上端（棚卸の「新規棚卸を開始」など）を覆い、タブを切り替えたらお知らせを閉じる処理（`closeStaleToast()`）を足したため、押さずにタブを変えた人は次の起動までお知らせを見られなかった。帯にして両方の処理を外した（BUG-031）。帯に success も入れると、3秒で消えるたびに中身が上下にずれたので、success だけ下に浮かせた（BUG-034。いずれも 2026-12-08） |
| 形状 | 帯: 全幅（角丸なし）。下端に種類の色の 1px の線（`border-bottom`）。浮く知らせ: 角丸 8px・枠線 1px・影 `0 4px 12px rgba(0,0,0,0.15)` |
| パディング | 帯: 8px 40px 8px 16px（幅 480px 以下: 6px 36px 6px 12px）。浮く知らせ: 10px 16px |
| フォント | 14px・行の高さ 1.5（帯は幅 480px 以下で 12px）。スマホ幅で初回起動の知らせが3行になっても、幅 375×667 で枠の下端は 232px（バナーも出ている形。画面の約35%）に収まる |
| 影 | 帯: `var(--shadow)` |
| 表示制御 | `display: block/none` |
| 閉じるボタン | 帯の `×` ボタン（toast-close）でいつでも閉じ可能。浮く知らせには無い（押せない・3秒で消える） |
| アニメーション | `toast-in` keyframes（0.2s ease。不透明度だけ。位置は動かさない） |
| 読み上げ | 帯: `error` のとき `role="alert"`（`aria-live` は外す）、それ以外は `role="status"`・`aria-live="polite"`（出すたびに `renderBand()` が付け替える）。浮く知らせ: `role="status"`・`aria-live="polite"`（BUG-035） |

種類のスタイル:

| クラス | 出る場所 | 背景色 | 自動消去 | 用途 |
|--------|----------|--------|----------|------|
| `success` | 浮く知らせ | `var(--success-bg)` / `var(--success)` | 3秒後 | 操作成功 |
| `warning` | 浮く知らせ | `#fffbeb` / `#92400e` | 3秒後 | Service Worker 非対応の知らせ |
| `error` | 帯 | `var(--danger-bg)` / `var(--danger)` | しない | エラー |
| `info` | 帯 | `#eff6ff` / `#1e40af` | しない | 情報通知・お知らせ |

関数シグネチャ: `showToast(text, type)`（`error`・`info` は `showBand()`、それ以外は `showFloatToast()`）、`showNotificationToast(text)`
- `error`/`info`（お知らせを含む）は自動消去せず、×ボタンで閉じるまで残る（お知らせは本文を押しても、ページを開いて閉じる）。タブを切り替えても閉じない（帯は画面の中身を覆わないので、閉じる理由が無い）
- `success` は3秒後に自動消去。帯に出ている知らせには触らない
- 帯の順番待ち: 帯の要素は1つなので、知らせを上書きで消さないよう待ちの列（`_bandQueue`）を持つ。`showBand()` は新しい知らせをすぐ出し、出ていた別の知らせを待ちの先頭へ回す。`showNotificationToast()` は、帯に別の知らせが出ている間は待ちの後ろへ足し、すぐには出さない。帯を閉じる（× ・お知らせの本文を押す）と `closeBand()` が待ちの先頭を出す。同じ知らせ（文言・種類・お知らせかが同じ）は1つだけ持つ。以前は初回起動でサンプルの知らせとお知らせが続けて来ると、後から来たほうが上書きし、片方は次の起動まで見られなかった（2026-12-08。BUG-033）
- 待たされていた DB の版上げが通ったときの案内の取り消しは `dismissBandText()`（帯からも待ちからも消す）
- 撮影の道具などが `style.display` で帯を隠したときは、出ていないものとして扱う（`shownBand()`）
- クリック可能トースト: `.toast.clickable` クラスで通知用に使用。押したときの処理（お知らせを開いて既読にする）は `_notificationClickHandler` に持ち、帯にお知らせが出ている間だけ付ける。本文を押したとき・× で閉じたとき・別の知らせに置き換えるとき（`renderBand()`・`closeBand()`）に `detachNotificationClick()` で外す。外さないと、閉じた後に出したエラーのトーストを押したとき、お知らせが開いて既読になり、エラーも消える（BUG-032）。待ちに回ったお知らせは、出し直すときに付け直す
- タブの切り替え: トーストには触らない。お知らせは、タブを変えても押すか × で閉じるまで残る

### 1.6 スキャンFAB

| 項目 | 仕様 |
|------|------|
| CSSクラス | `scan-fab` |
| 位置 | `position: fixed; bottom: 80px; right: 24px` |
| z-index | 800 |
| サイズ | 56px x 56px |
| 形状 | 円形（`border-radius: 50%`） |
| 背景色 | `var(--primary)`（`#10b981`） |
| テキスト | 「スキャン」（font-size: 24px） |
| hover時 | 背景色: `var(--primary-dark)`（`#059669`）、`transform: scale(1.1)` |
| 影 | `var(--shadow-lg)`（`0 4px 16px rgba(0, 0, 0, 0.08)`） |

- 商品タブ、入出庫タブに配置
- クリック時にバーコードスキャナーオーバーレイを開く

---

## 2. IndexedDB CRUD操作一覧

データベース名: `TanaDB`、バージョン: `2`

### 2.1 オブジェクトストア定義

| ストア名 | keyPath | インデックス |
|----------|---------|-------------|
| products | id | productCode（一意でない）、janCode、name、nameKana、category、isActive |
| stock_transactions | id | productId、transactionType、date、lotNumber、expiryDate |
| inventory_counts | id | countDate、status |
| app_settings | id | なし |

※ いずれのストアも `autoIncrement` は使用しない。IDはアプリケーション側で `generateId()` により明示的に生成する。

**v2 への移行**: `onupgradeneeded` で `oldVersion < 2` のとき、`products` の `productCode` 索引を削除し、`unique: false` で作り直す。
有効な商品どうしの重複は、保存のトランザクションの中で `productCode` 索引を `getAll` して確かめる（2.3 の `saveProduct`）。
`onversionchange` では接続を閉じて再読み込みを促す。`onblocked` のときの表示は「別のタブを閉じてから再読み込みしてください」。

### 2.2 汎用CRUD操作

| 関数名 | 操作 | 引数 | 戻り値 |
|--------|------|------|--------|
| `openDB()` | DB接続 | なし | `Promise<IDBDatabase>` |
| `dbAdd(storeName, data)` | 新規追加 | ストア名、データ | `Promise<IDBValidKey>` |
| `dbUpdate(storeName, data)` | 追加または更新（put） | ストア名、データ | `Promise<IDBValidKey>` |
| `dbGet(storeName, id)` | 単一取得 | ストア名、ID | `Promise<Object\|null>` |
| `dbGetAll(storeName)` | 全件取得 | ストア名 | `Promise<Array>` |
| `dbDelete(storeName, id)` | 単一削除 | ストア名、ID | `Promise<void>` |
| `dbClear(storeName)` | 全件削除 | ストア名 | `Promise<void>` |
| `dbGetByIndex(storeName, indexName, value)` | インデックス検索 | ストア名、インデックス名、検索値 | `Promise<Array>` |
| `runWriteTx(storeNames, enqueue)` | 読み書きトランザクション | ストア名（配列可）、`(tx, ctx) => 戻り値` | `Promise<*>`（`oncomplete` で解決。取り消したときはその Error で reject） |

`dbAdd`・`dbUpdate`・`dbDelete`・`dbClear` も `runWriteTx` で書き、トランザクションの完了（`oncomplete`）を待って解決する。

**runWriteTx の使い方**: 読み取り → 確認 → 書き込みを1つのトランザクションで行うときは、要求の `onsuccess` を `ctx.guard(fn)` で包む。
`fn` の中で例外を投げるか `ctx.abort(err)` を呼んだ場合、トランザクションは取り消し（それまでの書き込みも消える）、Promise は `err` で reject。
解決値は `ctx.result` に入れた値。

**操作の排他**（`runExclusive`）: `runExclusive(key, fn, button)` は、同じ `key` の処理が走っている間の呼び出しを捨てる。
`button` を渡せば、処理中はそのボタンも押せない。
使う場面は、保存・棚卸の開始/確定/完了/中止・インポート。

**描き終わった印**（`trackBusy`・`<html data-busy>`）: 走っている読み込み・保存の数を `document.documentElement.dataset.busy` に写す。
数に入れるのは、`switchTab`・`switchSubTab` が呼ぶタブ・サブタブの読み込み、商品の絞り込み、レポート・履歴の絞り込みの読み込み、クリックから開く商品詳細、商品フォームの読み込み（編集の商品の取得・新規の採番）、`runExclusive` の処理、商品の削除（確認ダイアログの後の書き込みと一覧の描き直し。ダイアログの間は数えない）、テンキーを開くときの品目の読み込み、取引の商品を選んだときのロット・期限の欄の出し分け、棚卸履歴の詳細、通知設定の保存。
終わったら（失敗しても）数から外す。0 が「描き終わった」で、E2E はこれを待つ（固定の時間を待たない）。画面の動きは変えない。

### 2.3 商品操作

| 関数名 | 処理内容 | 備考 |
|--------|---------|------|
| `saveProduct()` | 商品の新規登録または更新 | `runExclusive('save-product')` の中で `runWriteTx('products')` を1回開く。編集時はまず商品を読み、無いか `isActive === false` なら「この商品は削除されています」で中止。続けて `productCode` 索引で同じコードの商品を引き、自分以外の有効な商品があれば「その商品コードは既に使用されています」で中止（コードが空のときは調べない）。通れば新規は `add`（`generateId()`・`createdAt`/`updatedAt`）、更新は既存に上書きして `put`（`updatedAt` のみ更新） |
| `deleteProduct(id)` | 商品の論理削除 | `isActive = false` に設定して `dbUpdate`。物理削除はしない |
| `loadProducts()` | アクティブな商品一覧を取得・表示 | `dbGetAll('products')` → `isActive !== false` でフィルタ |

### 2.4 取引操作

| 関数名 | 処理内容 | 備考 |
|--------|---------|------|
| `saveTransaction(type)` | 取引記録の新規作成 | `type` は `receive`/`use`/`sell` だけ。`runExclusive('save-tx-<type>')` の中で `readTransactionForm` → 在庫が負になるなら確認 → `addTransactionChecked` → `resetTransactionForm`。use/sellの数量は負数に変換して保存 |
| `readTransactionForm(type)` | フォームを読み、保存する取引を作る | 数量は `parseQuantityInput`、単価は `parseAmountInput`（小数も可。商品の価格の `parsePriceInput` と同じ規則）。`validateTransaction` を通らなければ先頭のエラーを返す |
| `addTransactionChecked(tx)` | 取引を書く | `runWriteTx(['products','stock_transactions'])` の中で商品を読み、無いか `isActive === false` なら「商品が見つかりません（削除された可能性があります）」で中止。有効なら `add` |
| `resetTransactionForm(type)` | 保存後にフォームを空にする | `<type>-form` を `reset()` し、日付を今日に戻し、ロット番号・使用期限の欄を隠す |
| `populateProductDropdowns()` | 入庫・使用・販売の商品の選択肢 | 毎回、有効な商品を名前順に並べて作り直す（`fillProductSelect`）。選んでいた商品が消えていれば未選択に戻す |
| `loadTransactionHistory()` | 全取引履歴の取得・表示 | `dbGetAll('stock_transactions')` → 日付降順ソート。フィルター（日付範囲、商品、種別）適用可。商品フィルターの選択肢は毎回作り直す。描画の世代（`beginRender('history')`）が古ければ描かない |
| `lookupByBarcode(code)` | JANコードで商品検索 | `dbGetByIndex('products', 'janCode', code)` → アクティブな商品のみ返却 |

### 2.5 棚卸操作

| 関数名 | 処理内容 | 備考 |
|--------|---------|------|
| `startNewCount()` | 新規棚卸セッション作成 | 全アクティブ商品をアイテムとして登録（写真は `isSafePhotoDataUrl` を通るものだけ写す）。在庫の記録が ±`MAX_STOCK` を超える商品（古い版で入った誤り）があっても始め、その行に「在庫の記録が上限を超えています（入力の誤りの可能性）」を出す（T3）。status: `in_progress`。`runWriteTx` の中で `status` 索引の `in_progress` を数え、1件以上なら「進行中の棚卸があります」で中止 |
| `confirmNumpad()` | 実数入力の確定 | 空は `'0'` として `parseQuantityInput(…, {allowZero: true})`。`runWriteTx` の中で棚卸を読み、`in_progress` でない、または同じ位置の品目の `productId` がテンキーを開いたときと違えば中止。通れば該当アイテムの `actualQuantity` と `status = 'counted'` を更新した新しい棚卸を `put` |
| `completeCount()` | 棚卸完了処理 | `runExclusive('complete-count')` の中で、まず「棚卸を完了しますか？差異がある商品は自動調整されます。」の確認ダイアログを表示。棚卸を読み直し、進行中でなければ中止。未カウント品目がある場合は「現在の在庫数で棚卸しますか？」を確認。続けて `runWriteTx(['inventory_counts','stock_transactions'])` の中で棚卸を再度読み直し、全取引を読んで `applyCountCompletion` を呼ぶ |
| `applyCountCompletion(...)` | 完了の書き込み（トランザクション内） | `buildStockMap` で完了時点の在庫を求め、各品目の `systemQuantity` をそれに置き換える。未カウントは完了時点の在庫で埋める。差異のある品目に `adjust` 取引（`countId`・備考「棚卸調整 (ID: …)」・ロット/期限は空）を `add`。棚卸を `completed`・`completedAt`・`varianceReport` 付きで `put` |
| `mergeSameDuplicateCountItems(count)` | 重複行の自動のまとめ（T4） | 進行中の棚卸を開いたとき（`loadInventoryTab`）、同じ商品の行で数（`actualQuantity`・`status`）が同じものを `findDuplicateCountItems` で1行にまとめる（最初の位置に残す。足し合わせない）。`runWriteTx` の中で読み直し、開いた後に品目が変わっていなければ `put`。まとめたら「同じ商品の行を1行にまとめました（N 行）」 |
| `resolveDuplicateCount(productId, index, seen)` | 数が違う重複行の選択（T4） | 数が違う行の組は、普通の行の代わりに「<商品名>: 同じ商品が2行あります。どちらが正しい数ですか」と各行の数（「実数: N 単位」／「未カウント」）のラジオを出す。既定は後から入れた行（配列の後ろ）。「この数にする」で `resolveDuplicateCountItem` により選んだ数の1行にし、`runWriteTx` の中で描いたときから品目が変わっていなければ `put`。選ぶまで「棚卸完了」は押せない |
| `cancelCount()` | 棚卸中止 | `runWriteTx` の中で棚卸を読み、`in_progress` なら `delete`（物理削除）。違えば「この棚卸は既に完了または中止されています」 |

### 2.6 設定操作

| 関数名 | 処理内容 | 備考 |
|--------|---------|------|
| `getSetting(key)` | 設定値の取得 | `dbGet('app_settings', key)` → `record.value` を返却。存在しない場合は `null` |
| `saveSetting(key, value)` | 設定値の保存 | `dbUpdate('app_settings', { id: key, value: value })` |
| `saveBusinessInfo()` | 事業者情報の保存 | キー: `business_info`、値: オブジェクト |
| `saveInventorySettings()` | 在庫管理設定の保存 | キー: `inventory_settings`、値: オブジェクト |
| (インライン) | 通知設定の保存 | `setting-notify-enabled` の `change` イベントで `saveSetting('notification_enabled', checked)` を直接呼び出し |

---

## 3. バリデーション仕様

### 3.1 商品バリデーション（validateProduct）

`tana.calc.js` の純粋関数。引数: `product` オブジェクト。戻り値: `{ valid: boolean, errors: string[] }`

| フィールド | ルール | エラーメッセージ |
|-----------|--------|----------------|
| name | 必須、string型、空文字不可、1〜100文字 | 「商品名は必須です」「商品名は100文字以内で入力してください」 |
| category | `"consumable"` または `"retail"` のいずれか | 「カテゴリは「consumable」または「retail」を指定してください」 |
| janCode | 空OK（null/undefined/空文字は有効）。値がある場合はJAN-8またはJAN-13形式、チェックデジット検証 | 「JANコードが不正です」 |
| nameKana | 空OK。値がある場合はひらがな（U+3040〜U+309F）＋英数字(0-9, a-zA-Z)＋長音符（U+30FC）＋中黒（U+30FB）＋ハイフン＋スペースのみ | 「ふりがなに使用できない文字が含まれています」 |
| productCode | 空OK。値がある場合は50文字以内 | 「商品コードは50文字以内で入力してください」 |
| defaultPrice | 空OK。値がある場合は有限の数で 0〜999999999（真偽値は不可） | 「販売価格は0以上の数値を入力してください」 |
| costPrice | 空OK。値がある場合は有限の数で 0〜999999999 | 「原価は0以上の数値を入力してください」 |
| minStock | 空OK。値がある場合は整数で 0〜999999 | 「最小在庫数は0以上の数値を入力してください」 |
| expiryAlertDays | 空OK。値がある場合は整数で 0〜3650（0 も有効） | 「期限アラート日数は0以上の数値を入力してください」 |
| nameKana | 空OK。値がある場合は100文字以内 | 「ふりがなは100文字以内で入力してください」 |
| unit・supplier・notes | 空OK。値がある場合は 20・100・1000 文字以内 | 「単位は20文字以内で入力してください」（仕入先・備考も同じ形） |

文字数の上限はインポートの検証（`PRODUCT_SCHEMA`）と同じ。画面で保存できた商品は、書き出してそのまま取り込める。

正規表現パターン（nameKana）: `/^[\u3040-\u309F\u30FC\s0-9a-zA-Z\u30FB\-]+$/`

### 3.2 取引バリデーション（validateTransaction）

`tana.calc.js` の純粋関数。引数: `transaction` オブジェクト。戻り値: `{ valid: boolean, errors: string[] }`

| フィールド | ルール | エラーメッセージ |
|-----------|--------|----------------|
| productId | 必須（falsy値不可） | 「商品IDは必須です」 |
| transactionType | `receive`、`use`、`sell`、`adjust`、`dispose` のいずれか | 「取引種別が不正です（receive, use, sell, adjust, dispose）」 |
| quantity | 必須（null/undefined不可）、number 型の0以外の有限の数 | 「数量は必須です」「数量は0以外の数値を入力してください」 |
| quantity | 安全な整数で、絶対値が `quantityLimit(種別)` 以下（`adjust` は `MAX_ADJUST_QUANTITY` = 999999000+999999、ほかは 999999） | 「数量は999999以下の整数で入力してください」 |
| quantity | 符号が種別に合う（receive は正、use/sell/dispose は負、adjust は0以外） | 「数量の符号が取引種別に合いません」 |
| date | 必須、YYYY-MM-DD形式（正規表現: `/^\d{4}-\d{2}-\d{2}$/`）で実在する日付 | 「日付は必須です」「日付はYYYY-MM-DD形式で入力してください」「日付が存在しません」 |
| expiryDate | 空OK。値がある場合は実在する日付 | 「使用期限は実在する日付をYYYY-MM-DD形式で入力してください」 |
| lotNumber | 空OK。値がある場合は50文字以内 | 「ロット番号は50文字以内で入力してください」 |
| unitCost | 空OK。値がある場合は number 型で 0〜999999999 | 「単価は0以上の数値を入力してください」 |
| notes | 空OK。値がある場合は1000文字以内 | 「備考は1000文字以内で入力してください」 |

### 3.3 JANコード検証（validateJanCode）

`tana.calc.js` の純粋関数。引数: `code`（string/null）。戻り値: `{ valid: boolean }`

| 入力 | 判定 |
|------|------|
| null / undefined / 空文字 | `{ valid: true }` |
| 数字以外を含む | `{ valid: false }` |
| 8桁・13桁以外 | `{ valid: false }` |

**JAN-13 チェックデジット計算:**
1. 先頭12桁を処理
2. 奇数位置（1,3,5,...）の数字 x 1 を合計
3. 偶数位置（2,4,6,...）の数字 x 3 を合計
4. チェックデジット = `(10 - (合計 % 10)) % 10`
5. 13桁目と照合

**JAN-8 チェックデジット計算:**
1. 先頭7桁を処理
2. 奇数位置（1,3,5,7）の数字 x 3 を合計
3. 偶数位置（2,4,6）の数字 x 1 を合計
4. チェックデジット = `(10 - (合計 % 10)) % 10`
5. 8桁目と照合

### 3.4 インポートデータ検証（validateImportData）

`tana.calc.js` の純粋関数。引数: `data` オブジェクト、`options.existingProductIds`（DB にある商品の id の配列）。
戻り値: 失敗は `{ valid: false, errors: string[] }`（先頭5件まで）、成功は `{ valid: true, errors: [], counts, data }`。
`data` は既知の項目だけを写した新しいオブジェクトで、書き込みにはこれだけを使う。
アルゴリズムとスキーマの全体は `algorithm_logic.md` の 5.4 にある。

| チェック項目 | 条件 | エラーメッセージ（例） |
|------------|------|----------------|
| ファイルの大きさ | 50MB 以下。`importFromFile` が `file.text()` の前に `checkImportFileSize(file.size)` で確かめる | 「ファイルが大きすぎます（上限 50MB）」 |
| data自体 | null/undefined でないこと | 「インポートデータが空です」 |
| data自体 | プレーンなオブジェクトであること | 「データ形式が不正です」 |
| appName | `=== "tana"` であること | 「appNameが"tana"ではありません」 |
| products / stock_transactions / inventory_counts | 配列であること | 「productsが配列ではありません」 |
| 件数 | 商品 10000・取引 200000・棚卸 1000 以下 | 「stock_transactionsが200000件を超えています」 |
| products[N].id | 各要素にidプロパティがあること | 「products[N]にidがありません」 |
| id 類 | `/^[A-Za-z0-9_-]{1,64}$/` | 「products[N].id: 半角英数字・ハイフン・下線の1〜64文字ではありません」 |
| 各項目 | 型・長さ・範囲・実在する日付・日時の形・列挙値・写真（`isSafePhotoDataUrl`）・JAN | 「products[N].photo: 画像（data:image の png/jpeg/webp/gif）ではありません」 |
| id の重複 | 同じ配列の中で重複しない | 「products[N].id: 同じファイルの中で重複しています」 |
| 商品コードの重複 | 有効な商品どうしで重複しない | 「products[N].productCode: 同じファイルの中で重複しています」 |
| 取引の符号 | `quantitySignMatches` | 「stock_transactions[N].quantity: 符号が取引種別に合いません」 |
| 取引の数量 | 調整は ±`MAX_ADJUST_QUANTITY`、ほかは ±999999 | 「stock_transactions[N].quantity: 999999を超えています」 |
| 棚卸の品目の重複 | 1つの棚卸の `items` に同じ `productId` が2回ない（完了・進行中とも） | 「inventory_counts[N].items: items[K].productId: 同じ商品が棚卸に2回入っています」 |
| 棚卸の実数 | 進行中は 0〜999999、完了は ±999999000（数えずに完了した品目は帳簿在庫が入る） | 「inventory_counts[N].items[K].actualQuantity: 進行中の棚卸の実数は0〜999999です」 |
| 取引の参照先 | `productId` がファイルの商品か `existingProductIds` にある | 「stock_transactions[N].productId: ファイルにも既存のデータにも無い商品を指しています」 |
| 進行中の棚卸 | 2件目以降は不可 | 「inventory_counts[N].status: 進行中の棚卸は1件までです」 |
| settings | オブジェクトまたは配列（`[{id, value}]`）。`business_info`・`clinic_info`・`inventory_settings`・`notification_enabled` だけを形まで照合し、他のキーは読み飛ばす | 「settings.notification_enabled: 真偽値ではありません」 |

### 3.5 UI操作バリデーション

script.js 内のUI操作時に行われる追加バリデーション:

| 操作 | 条件 | エラーメッセージ | 表示方法 |
|------|------|----------------|----------|
| 取引保存時の商品選択 | productIdが空 | 「商品を選択してください」 | トースト（error） |
| 取引保存時の数量入力 | `/^\d+$/` に合わない（`1.9`・`1e3`・負・空）、または 0 | 「数量は1以上の整数で入力してください」 | トースト（error） |
| 取引保存時の数量入力 | 999999 を超える | 「数量は999999以下で入力してください」 | トースト（error） |
| 取引保存時の単価入力 | 空でなく `/^\d+(\.\d+)?$/` に合わない（負・指数表記 `1e3`）、または 999999999 を超える | 「仕入単価は0〜999999999の数（小数も可）で入力してください」 | トースト（error） |
| 取引保存時の商品 | 確認の間に別のタブで削除された | 「商品が見つかりません（削除された可能性があります）」 | トースト（error） |
| テンキー確定時 | 入力値が 999999 を超える（6桁までしか打てないので通常は起きない） | 「数量は999999以下で入力してください」 | トースト（error） |
| 取引保存時の在庫 | 記録すると在庫が ±999999000（`MAX_STOCK`）を超える。確定の判断は `addTransactionChecked` の書き込みと同じトランザクションの中で、在庫を読み直して行う（別のタブの同時の保存で超えない） | 「在庫が上限（999999000）を超えるため記録できません（現在: N）」 | トースト（error） |
| 棚卸の完了 | 書く前に `validateCountCompletion` で、品目の重複・在庫の上限を超えた品目に数えた実数（0〜999999）があるか・調整の数量・インポートと同じスキーマを確かめる。通らなければ何も書かない | 「同じ商品が棚卸に2回入っています（商品名）。棚卸を中止してやり直してください」「在庫の記録が上限を超えている品目（商品名）は、棚卸で数えた実数を入れてから完了してください」など | トースト（error） |
| 事業者情報の保存 | `validateSettingValue('business_info', …)`。事業者名・担当者名 200、郵便番号 20、住所 300、電話番号 50 文字まで（インポートと同じ） | 「事業者名は200文字以内で入力してください」 | トースト（error） |
| テンキー確定時 | 棚卸が完了・中止された、品目が変わった | 「この棚卸は完了または中止されています」「棚卸の品目が変わっています。開き直してください」 | トースト（error） |
| 商品の数値欄 | 空でなく `/^\d+$/` に合わない、または上限超過 | 「<項目名>は0〜<上限>の整数で入力してください」 | トースト（error） |
| 商品コード重複 | 保存のトランザクションで、自分以外の有効な商品が同じコード（空のコードは対象外） | 「その商品コードは既に使用されています」 | トースト（error） |
| 編集中の商品の削除 | 保存のトランザクションで、商品が無いか `isActive === false` | 「この商品は削除されています」 | トースト（error） |
| 棚卸の開始 | 進行中の棚卸がある | 「進行中の棚卸があります」 | トースト（error） |
| 棚卸完了の初回確認 | 「棚卸を完了」ボタン押下時（常時） | 「棚卸を完了しますか？差異がある商品は自動調整されます。」 | 確認ダイアログ（OK→続行、キャンセル→中断） |
| 棚卸完了時の未カウント | 初回確認後、`status !== 'counted'` の商品が存在 | 「未カウントの商品が N 件あります。\n現在の在庫数で棚卸しますか？」 | 確認ダイアログ（OK→完了時点の在庫で自動補完、キャンセル→中断） |
| 棚卸完了・中止の二重実行 | 棚卸が既に `in_progress` でない | 「この棚卸は既に完了または中止されています」 | トースト（error） |
| use/sell時の在庫マイナス | 現在庫 + 数量 < 0 | 「在庫がマイナスになります（現在: N）。続行しますか？」 | 確認ダイアログ |

---

## 4. 商品オーバーレイ詳細

### 4.1 商品登録/編集フォーム

| 項目 | 仕様 |
|------|------|
| 要素ID | `product-form-overlay` |
| 背景 | 半透明黒（`rgba(0, 0, 0, 0.3)`）のバックドロップ |
| アニメーション | 右からスライドイン（`transform: translateX(100%)` → `translateX(0)`） |
| タイトル（新規） | 「商品登録」 |
| タイトル（編集） | 「商品編集」 |
| ヘッダー | sticky、閉じるボタン（×）付き |

**フォームフィールド一覧:**

| フィールドID | ラベル | type | 必須 | 備考 |
|-------------|--------|------|------|------|
| product-code | 商品コード | text | - | 新規時は全商品（削除済みを含む）のコードから `generateProductCode` で `P-NNNN` の最大値＋1 を入れる。P-9999 を超えるときは空欄のまま「商品コードが上限（P-9999）に達しました。商品コードを入力してください」をトースト。編集時は読み取り専用 |
| product-name | 商品名 | text | required | 1〜100文字 |
| product-name-kana | 商品名（ふりがな） | text | - | ひらがなのみ |
| product-jan-code | JANコード | text | - | JAN-8/JAN-13形式 |
| product-category | カテゴリ | select | required | 選択肢: 消耗品（consumable）、物販（retail） |
| product-unit | 単位 | text | - | placeholder: 「例: 個、本、箱」。デフォルト: 「個」 |
| product-default-price | 販売価格 | number | - | min=0、step=any、inputmode=decimal。取り込み（`PRODUCT_SCHEMA`）と同じ 0〜999999999 の数で、小数も受け付け、小数の桁は制限しない（`parsePriceInput`。`1e3` のような指数表記・負・上限超えは拒む。空は 0）。欄へは `formatPlainNumber` で指数表記にせずに入れ、触らずに保存しても値は変わらない |
| product-cost-price | 仕入価格 | number | - | 販売価格と同じ |
| product-track-expiry | 使用期限を管理する | checkbox | - | チェック時に期限アラート日数フィールドを表示 |
| product-expiry-alert-days | 期限アラート日数 | number | - | HTML の属性は min=0・max=3650。新規時の初期値は在庫設定の期限アラート日数。空で保存すると在庫設定の日数。自前の日数を持たない商品（新規を含む）は、欄が開いたときの値のまま保存すると日数を書き込まず、在庫設定の日数に従い続ける。`product-track-expiry` チェック時のみ表示 |
| product-min-stock | 最低在庫数 | number | - | min=0、step=1。整数 0〜999999。新規は在庫不足アラート閾値を初期値にする。空欄は閾値として読む |
| product-supplier | 仕入先 | text | - | - |
| product-notes | 備考 | textarea | - | rows=3 |

**写真セクション:**

| 機能 | 仕様 |
|------|------|
| ファイル入力 | `<input type="file" accept="image/*" capture="environment">` |
| 圧縮処理 | Canvas API使用。最大幅: 400px、JPEG品質: 0.6 |
| 画像以外 | MIME タイプが `image/` で始まらなければ「画像ファイルを選んでください」。読み込めない画像は「画像を読み込めませんでした」 |
| プレビュー | `<img>` 要素で圧縮後の画像を表示。`setImagePhoto` が `isSafePhotoDataUrl` を通る値だけを `img.src` のプロパティで入れ、通らなければ `hidden` にする |
| 削除ボタン | 「写真を削除」テキストボタン。プレビューとデータをクリア |
| 保存形式 | base64文字列（data:image/jpeg;base64,...） |

**動的表示制御:**
- `product-track-expiry` チェックボックスの `change` イベントで `expiry-alert-days-group`（期限アラート日数フィールドの親要素）の表示/非表示を切り替える
- チェックON: `expiry-alert-days-group` を表示、チェックOFF: 非表示

**保存・読み込み:**
- `saveProduct()` は `readProductForm()` で全フィールドを読み、数値欄は `readIntField` で整数に直してから `validateProduct` に渡す
- 編集時の `openProductForm(productId)` は商品を読み、0 も値として各欄に入れる（`|| ''` で 0 を空にしない）。期限アラート日数は `resolveExpiryAlertDays(product, 在庫設定の日数)` を入れるので、保存済みの 0 は 0 のまま、未設定なら在庫設定の日数になる。最低在庫数も同じく `resolveMinStock(product, lowStockThreshold)` を入れる。
- 期限アラート日数と最低在庫数は、開いたときの値と「自前の値か」を `formExpiryDays`・`formMinStock` に覚える。自前の値を持たない商品（新規を含む）で欄が開いたときのままなら、保存で書き込まない（`undefined`）。既定（在庫設定）を後で変えると追従する。値を変えたら自前の値として保存する。欄を空にして保存したときは、そのときの既定の値を自前の値として保存する（両方の欄で同じ）`trackExpiry` の状態に応じて `expiry-alert-days-group` の表示を制御する
- 読み込みが終わる前に別の商品を開き直したときは、古い結果をフォームに入れない

**ボタン:**
- 「保存」ボタン: `primary-btn` クラス → `saveProduct()` 実行
- 「キャンセル」ボタン: `secondary-btn` クラス → `closeProductForm()` 実行

### 4.2 商品詳細オーバーレイ

| 項目 | 仕様 |
|------|------|
| 要素ID | `product-detail-overlay` |
| タイトル | 「商品詳細」 |
| アニメーション | 右からスライドイン |
| 削除済みの商品 | 開かない。履歴・レポートの「(削除された商品)」の行を押すと「削除された商品です」と出す（編集・削除のボタンが付いた画面を出さない） |

**表示内容:**

| 項目 | 表示形式 |
|------|---------|
| 写真 | 大サイズ画像表示（最大幅: 300px） |
| 商品名 | h2見出し |
| ふりがな | 商品名の下にテキスト表示 |
| 在庫数 | `stock-badge` クラスで色分け表示（stock-ok/stock-low/stock-out） |
| 詳細テーブル | 商品コード、JANコード、カテゴリ（日本語表示）、単位、最低在庫数、仕入先、単価、期限管理、期限アラート日数（`trackExpiry` が true の場合のみ表示）、備考 |

**カテゴリ表示ルール:**

カテゴリの内部値（`consumable`, `retail`）はユーザーには表示しない。`TanaCalc.getCategoryLabel()` で日本語ラベルに変換する:

| 内部値 | 表示ラベル |
|--------|-----------|
| `consumable` | 消耗品 |
| `retail` | 物販 |

対象箇所: 商品カード、商品詳細、在庫一覧レポート

**在庫バッジの色分け:**

| 条件 | クラス | 表示色 |
|------|--------|--------|
| 在庫 >= 最低在庫数（かつ 在庫 > 0） | stock-ok | 正常色（`var(--success)` / `#10b981`） |
| 0 < 在庫 < 最低在庫数 | stock-low | 警告色（`var(--warning)` / `#f59e0b`） |
| 在庫 <= 0 | stock-out | 危険色（`var(--danger)` / `#dc2626`） |

**ボタン:**
- 「編集」: `primary-btn` → 商品フォームオーバーレイを開く（`detailProductId` の商品。ボタンは起動時に1回だけ結び付け、インラインのイベント属性は使わない）
- 「削除」: `danger-btn` → 確認ダイアログ後に論理削除（`isActive = false`）
- 「閉じる」: `secondary-btn` → オーバーレイを閉じる

---

## 5. 入出庫オーバーレイ詳細

### 5.1 入出庫タブ構成

入出庫タブには4つのサブタブがある:

| data-subtab | ラベル | 初期状態 |
|-------------|--------|----------|
| receive | 入庫 | active（デフォルト。`defaultTransactionType` 設定で変更可） |
| use | 使用 | - |
| sell | 販売 | - |
| history | 履歴 | - |

- `loadTransactionTab()` は `defaultTransactionType` モジュールレベル変数を参照し、初期表示するサブタブを決定する（ハードコードの `'receive'` ではなく設定値を使用）

サブタブのスタイル: アンダーライン型（メインタブと統一）、`border-bottom: 2px solid var(--primary)`、アクティブ時はテキスト色 `var(--primary)` + 下線

### 5.2 入庫フォーム（subtab-receive）

| フィールドID | ラベル | type | 必須 | 備考 |
|-------------|--------|------|------|------|
| receive-product | 商品 | select | required | アクティブ商品一覧。名前順ソート |
| receive-quantity | 数量 | number | required | min=1、step=1 |
| receive-date | 入庫日 | date | required | デフォルト: 今日 |
| receive-unit-cost | 仕入単価 | number | - | min=0、step=any、inputmode=decimal。空なら `null`。商品の価格と同じ規則で、取り込み（`TRANSACTION_SCHEMA` の `unitCost`）と同じ 0〜999999999 の数（小数も可・桁の制限なし。`parseAmountInput`。負・`1e3` のような指数表記・上限超えは拒む） |
| receive-lot-number | ロット番号 | text | - | 商品の `trackExpiry` が true の場合のみ表示 |
| receive-expiry-date | 使用期限 | date | - | 商品の `trackExpiry` が true の場合のみ表示 |
| receive-notes | 備考 | textarea | - | rows=2 |

- 「バーコードスキャン」ボタン: スキャナーを開き、読み取ったJANコードの商品をドロップダウンで自動選択
- フォームの要素: `<form id="receive-form">`
- 「入庫を保存」ボタン: 数量は正数のまま保存（`transactionType: 'receive'`）
- 数量は `/^\d+$/` の整数で 1〜999999。`1.9`・`1e3`・上限超過は丸めずにエラー

**保存の共通処理**（入庫・使用・販売）:
1. `runExclusive('save-tx-<type>', …, 保存ボタン)` で連打を捨て、処理中はボタンを無効にする
2. `readTransactionForm` で取引を作る（`id`・`createdAt` もここで付ける）
3. 数量が負なら、その商品の取引から在庫を数え、負になるなら確認ダイアログ
4. `addTransactionChecked` で、商品がまだ有効かを同じトランザクションで確かめてから `add`
5. 成功したらトースト「<商品名> の<種別>を記録しました」を出し、`resetTransactionForm` でフォームを空にする

### 5.3 使用フォーム（subtab-use）

| フィールドID | ラベル | type | 必須 | 備考 |
|-------------|--------|------|------|------|
| use-product | 商品 | select | required | アクティブ商品一覧 |
| use-quantity | 数量 | number | required | min=1、step=1。整数 1〜999999 |
| use-date | 使用日 | date | required | デフォルト: 今日 |
| use-notes | 備考 | textarea | - | rows=2 |

- フォームの要素: `<form id="use-form">`
- 数量は負数に変換して保存（`OUTGOING_TYPES` に含まれる種別は `-値`）
- 在庫がマイナスになる場合は確認ダイアログを表示

### 5.4 販売フォーム（subtab-sell）

| フィールドID | ラベル | type | 必須 | 備考 |
|-------------|--------|------|------|------|
| sell-product | 商品 | select | required | アクティブ商品一覧 |
| sell-quantity | 数量 | number | required | min=1、step=1。整数 1〜999999 |
| sell-date | 販売日 | date | required | デフォルト: 今日 |
| sell-notes | 備考 | textarea | - | rows=2 |

- フォームの要素: `<form id="sell-form">`
- 数量は負数に変換して保存（`OUTGOING_TYPES` に含まれる種別は `-値`）
- 在庫がマイナスになる場合は確認ダイアログを表示

### 5.5 履歴サブタブ（subtab-history）

フィルターバー:

| フィールドID | ラベル | type | 備考 |
|-------------|--------|------|------|
| history-date-from | 開始日 | date | 日付範囲の下限 |
| history-date-to | 終了日 | date | 日付範囲の上限 |
| history-product-filter | 商品 | select | 「全商品」+全アクティブ商品。表示のたびに作り直す |
| history-type-filter | 種別 | select | すべて/入庫/使用/販売 |

- 取引は日付降順、同日の場合は `createdAt` 降順でソート
- 各取引アイテムは左ボーダーで種別を色分け表示
- 数量は `quantityOf` で読み、正なら `+`、負なら `-` を付けて絶対値を表示する（保存された符号をそのまま見せる）
- 商品名・日付・ロット・期限・備考は `escapeHtml` を通す。行の `data-product-id` のクリックで商品詳細を開く

---

## 6. スキャンオーバーレイ詳細

| 項目 | 仕様 |
|------|------|
| 要素ID | `scan-overlay` |
| 背景 | `#000`（全画面黒） |
| z-index | 2000 |
| 表示 | `position: fixed; top: 0; left: 0; right: 0; bottom: 0` |

**構成要素:**

| 要素 | 仕様 |
|------|------|
| スキャンリーダー | `<div id="scan-reader">`、最大幅: 400px、アスペクト比: 1:1 |
| ステータス表示 | `<p id="scan-status">`、初期テキスト: 「カメラを起動中...」 |
| 閉じるボタン | 右上、44x44px、円形、半透明白背景 |

**html5-qrcode設定:**

| 設定項目 | 値 |
|----------|-----|
| facingMode | `environment`（背面カメラ） |
| fps | 10 |
| qrbox | 幅: 250px、高さ: 150px |

**スキャン成功時の処理:**
1. デバウンス: 同一コードは2秒以内の再読み取りを無視
2. JANコード検証（`validateJanCode`）
3. スキャン音再生（`playScanSound()` — `scanSoundEnabled` 設定が true の場合のみ再生。Web Audio API、1000Hz、0.1秒間）
4. コールバック関数を実行
5. スキャナーを停止・閉じる

**起動と停止:**
- `openScanner` は呼ぶたびに世代（`scannerGeneration`）を1つ進め、`closeScanner` も世代を進める
- `facingMode` などの制約つきで起動し、失敗したら制約なしで1回だけやり直す。ただしカメラの許可が拒否された（`NotAllowedError` など）ときはやり直さず、「カメラの使用が許可されていません」を表示する
- 起動を待つ間に閉じられた（世代が変わった）ときは、起動が終わった時点で `stop()` してカメラを止める

**スキャン結果の分岐（商品タブFABからの場合）:**
- 商品が見つかった場合: 商品詳細オーバーレイを表示
- 商品が見つからない場合: 「新規登録しますか？」確認ダイアログ → JANコードフィールドに自動入力

---

## 6b. 棚卸履歴詳細オーバーレイ

| 項目 | 仕様 |
|------|------|
| 要素ID | `count-history-detail-overlay` |
| タイトル | 「棚卸詳細」 |
| アニメーション | product-detail-overlay パターン踏襲 |

**表示内容:**

サマリー部（`#count-history-detail-summary`）:

| 項目 | 表示形式 |
|------|---------|
| 棚卸日 | countDate |
| 完了日時 | completedAt を `toLocaleString('ja-JP')` |
| 品目数 | items.length |
| 差異あり | variance !== 0 の件数 |

品目一覧テーブル（`#count-history-detail-items`）:

| 列 | 内容 |
|----|------|
| 商品名 | item.productName |
| 理論在庫 | item.systemQuantity |
| 実数 | item.actualQuantity |
| 差異 | actualQuantity - systemQuantity（差異がある行は `variance-diff` クラス） |

**操作:**
- 棚卸履歴の各アイテム（`.count-history-item`、`data-action="show-count-history"`・`data-count-id`）をクリックでオーバーレイを表示
- 数量は `num()` で数に直し、商品名・日付は `escapeHtml` を通してから表に入れる
- `cursor: pointer` + ホバーエフェクト（`var(--primary-bg)` 背景）
- 閉じるボタン（`#close-count-history-detail`）でオーバーレイを閉じる

---

## 7. テンキーオーバーレイ詳細

| 項目 | 仕様 |
|------|------|
| 要素ID | `numpad-overlay` |
| 背景 | `#ffffff`（全画面白） |
| z-index | 2000 |
| レイアウト | `display: flex; flex-direction: column` |

**構成要素:**

| 要素 | 内容 |
|------|------|
| 商品情報ヘッダー | 商品写真（任意）、商品名、理論在庫数（「理論在庫: N 単位」） |
| デジタル表示 | 入力値を大きなフォントで表示（font-size: 48px、font-weight: 700）。初期値: 「0」 |
| テンキーグリッド | 4列 x 3行（`grid-template-columns: repeat(4, 1fr)`） |

**テンキーグリッドの配置:**

```
[ 1 ] [ 2 ] [ 3 ]
[ 4 ] [ 5 ] [ 6 ]
[ 7 ] [ 8 ] [ 9 ]
[ C ] [ 0 ] [ ← ]
        [ 確定 ]
```

| ボタン | data-numpad | 動作 |
|--------|-------------|------|
| 0〜9 | `"0"`〜`"9"` | 数値を追加（先頭0は置換）。6桁（`NUMPAD_MAX_DIGITS`）を超える入力は無視 |
| C | `"C"` | 入力値をクリア |
| ← | `"backspace"` | 末尾1文字を削除 |
| 確定 | `"confirm"` | `confirmNumpad()` 実行。空なら 0 として保存 |

- `numpadInput(value)` が受け付けるのは、1文字の数字・`"C"`（`"clear"`）・`"backspace"` だけ。それ以外（確定ボタンの値など）は無視し、入力値に混ぜない
- テンキーは棚卸の品目（`data-action="open-numpad"`・`data-index`）のクリックで開く。開くときに棚卸を読み、`in_progress` でなければ開かない。開いた品目の `productId` を `numpadProductId` に控え、確定時に照合する
- 写真は `setImagePhoto` で入れ、表示してよい写真が無ければ `hidden` にする

- 各ボタンサイズ: `min-height: 60px`（モバイル: 52px）
- 「C」ボタン: 赤色テキスト（`var(--danger)` / `#dc2626`）
- 「←」ボタン: グレーテキスト（`var(--text-light)` / `#6b7280`）
- 「確定」ボタン: プライマリグリーン背景（`var(--primary)` / `#10b981`）

**操作ボタン:**
- 「キャンセル」ボタン: `secondary-btn` → `closeNumpad()` 実行

---

## 8. 確認ダイアログ

| 項目 | 仕様 |
|------|------|
| 要素ID | `confirm-dialog` |
| レイアウト | 中央配置モーダル（`overlay-dialog` クラス） |
| 背景 | 白（オーバーレイ内） |

**構成要素:**

| 要素 | 仕様 |
|------|------|
| メッセージ | `<p id="confirm-message">`、動的にテキスト設定 |
| OKボタン | `id="confirm-ok-btn"`、`primary-btn` クラス |
| キャンセルボタン | `id="confirm-cancel-btn"`、`secondary-btn` クラス |

**関数シグネチャ:** `showConfirm(message) → Promise<boolean>`

- OKクリック時: `resolve(true)`
- キャンセルクリック時: `resolve(false)`
- フォールバック: DOM要素が見つからない場合は `window.confirm()` を使用
- 全データ削除時のみ特殊な確認: テキスト入力欄で「削除」の入力を要求

---

## 9. 設定画面詳細

### 9.1 事業者情報

| フィールドID | ラベル | type | 備考 |
|-------------|--------|------|------|
| business-name | 事業者名 | text | - |
| contact-name | 担当者名 | text | - |
| zip-code | 郵便番号 | tel | placeholder: 「000-0000」 |
| address | 住所 | text | - |
| phone | 電話番号 | tel | - |

- 保存先: `app_settings` ストア、キー: `business_info`
- 「事業者情報を保存」ボタンで一括保存。保存の前に `validateSettingValue` で文字数を確かめる（事業者名・担当者名 200、郵便番号 20、住所 300、電話番号 50。インポートの上限と同じ）
- 旧キー `clinic_info` からの自動マイグレーションあり

### 9.2 在庫管理設定

| フィールドID | ラベル | type | 備考 |
|-------------|--------|------|------|
| setting-low-stock-threshold | 在庫不足アラート閾値（デフォルト） | number | min=0、初期値: 0。整数 0〜999999 |
| default-expiry-alert-days | 使用期限アラート日数（デフォルト） | number | HTML の属性は min=0・max=3650、初期値: 30。値は整数 0〜3650 を受け付ける。空で保存すると 30 |
| scan-sound-enabled | スキャン時に音を鳴らす | checkbox | デフォルト: true |
| default-transaction-type | デフォルトの取引種別 | select | 入庫/使用/販売。デフォルト: 入庫（receive） |

- 保存先: `app_settings` ストア、キー: `inventory_settings`
- 「在庫管理設定を保存」ボタンで一括保存
- `saveInventorySettings()` は `scan-sound-enabled`、`default-transaction-type` を含む全フィールドを `inventory_settings` に保存し、モジュールレベル変数（`scanSoundEnabled`、`defaultTransactionType`）も同時に更新する
- 保存前に `normalizeInventorySettings` で正規化する
- アプリ起動時に `initAppSettings()` が呼ばれ、`applyInventorySettings()` が `inventory_settings` を `normalizeInventorySettings` で正規化して、`scanSoundEnabled`・`defaultTransactionType`・`defaultExpiryAlertDays`・`lowStockThreshold` をモジュールレベル変数に読み込む。設定未保存・壊れた値の場合はデフォルト値（`lowStockThreshold: 0`、`expiryWarningDays: 30`、`scanSoundEnabled: true`、`defaultTransactionType: 'receive'`）を使用する
- `defaultExpiryAlertDays` は、ダッシュボードの期限アラート・使用期限レポート・新規商品の初期値・商品編集で日数が未設定のときに使う
- `lowStockThreshold` は、最低在庫数を持たない商品の最低在庫数として、ダッシュボードの在庫不足アラート・商品カード・商品詳細・在庫一覧レポート・新規商品の初期値・商品編集で使う（`resolveMinStock`）。設定画面の閾値の欄の下に「最低在庫数を入れていない商品に使います。」と出す（`setting-low-stock-threshold-hint`）
- 設定タブ表示時にも `inventory_settings` から各フォームフィールドの値を復元する。事業者情報など保存が無い項目は空欄・既定値に戻す（全データ削除の後に前の値を残さない）
- インポート・サンプル読み込み・全データ削除の後にも `initAppSettings()`（全削除では `applyInventorySettings(null)`）で変数を読み直す

### 9.3 お知らせ

| フィールドID | ラベル | type | 備考 |
|-------------|--------|------|------|
| setting-notify-enabled | お知らせを通知する | checkbox | changeイベントで即保存 |
| btn-open-notification | お知らせを見る | button | notify.htmlを新タブで開く |

- 保存先: `app_settings` ストア、キー: `notification_enabled`
- チェックボックスの`change`イベントで即座に保存（保存ボタンなし）
- 通知チェック: アプリ起動時に `notify.html` を `no-store` キャッシュで取得し、SHA-256ハッシュの変更を検出
- 新しいお知らせ検出時: クリック可能なトースト通知を表示 → タップで `notify.html` を新タブで開く → ハッシュを保存

### 9.4 データ管理

#### エクスポート

| 項目 | 仕様 |
|------|------|
| ボタン | 「エクスポート」（`secondary-btn`） |
| ファイル名 | `tana_export_YYYYMMDD_HHMMSS.json` |
| ファイル形式 | JSON（インデント: 2スペース） |
| MIME type | `application/json` |
| トースト | カウント付き（例: 「15件の商品、20件の取引、3件の棚卸をエクスポートしました」） |

エクスポートJSONの構造:
```json
{
  "exportedAt": "ISO 8601形式",
  "appName": "tana",
  "version": "1.0.0",
  "products": [...],
  "stock_transactions": [...],
  "inventory_counts": [...],
  "settings": {
    "business_info": {...},
    "inventory_settings": {...},
    "notification_enabled": true
  }
}
```

- settings はオブジェクト形式（キー: 設定名、値: 設定値）
- 書き出すキーは `business_info`・`inventory_settings`・`notification_enabled`（インポートで受け付けるキーと同じ）。値が `null` のキーは書かない
- エクスポート後、`last_export_time` 設定を更新

#### インポート

| 項目 | 仕様 |
|------|------|
| UI | `<label>` でボタン風表示、内部に `<input type="file">` を非表示で内包 |
| トリガー | ファイル選択時（`change` イベント）に自動実行 |
| 排他 | `runExclusive('import')`。終わったらファイル入力を空に戻す |
| 大きさ | `checkImportFileSize(file.size)` を `file.text()` の前に確かめる（50MB） |
| バリデーション | `validateImportData(raw, { existingProductIds })` による全件・全項目の検証（3.4）。エラーは先頭5件をトースト |
| 確認 | インポート件数（商品・取引・棚卸・設定）を表示して確認ダイアログ |
| 書き込み | `writeImportTx(result.data)`。4ストアの `runWriteTx` を1つ開き、既存の商品と棚卸を `getAll` してから `applyImport` を呼ぶ |
| 確かめ直し | 取引の `productId` が書き込む商品か既存の商品にあるか。進行中の棚卸が既存（上書きされないもの）とファイルで合わせて1件以下か。既存の取引に取り込む取引を重ねた（同じ id は上書き、サンプルの読み込みでは既存を残す。上書きで商品が変わるときは移動元の商品も対象）商品ごとの在庫が ±999999000（`MAX_STOCK`）に収まるか（`findStockOverflow`）。既存と合わせた後の取引と棚卸で、上限を超える調整がすべて根拠の完了した棚卸と一致するか（`findUnjustifiedOverLimit`。棚卸だけを上書きして根拠を壊さない）。満たさなければ取り消して何も書かず、「インポートエラー: …」を表示 |
| 商品コードの振り直し | 既存の有効な商品（ファイルで上書きされないもの）と同じコードを持つ、ファイルの有効な商品は、既存とファイルの全コードの `P-NNNN` 最大値＋1 から順に振り直す。P-9999 を超えるなら取り消す。完了トーストに件数と先頭3件の「旧→新」を添える |
| マージ方式 | 同一IDのデータは上書き（`put`） |
| 棚卸 | 完了した棚卸は `buildVarianceReport` で `varianceReport` を作り直して `put` |
| settings互換 | オブジェクト形式（新）と配列形式（旧）の両方に対応。決まった4キー以外は書かない |
| 後処理 | `initAppSettings()` で設定を読み直し、今のタブを描き直す |

#### 全データ削除

| 項目 | 仕様 |
|------|------|
| ボタン | 「すべてのデータを削除」（`danger-btn btn-sm`） |
| 確認1 | 「全てのデータを削除しますか？この操作は取り消せません。」 |
| 確認2 | テキスト入力で「削除」と入力を要求 |
| 処理 | `runWriteTx` を1つ開き、4つの全ストア（products、stock_transactions、inventory_counts、app_settings）を `clear` し、同じトランザクションで `app_settings` に `{ id: 'app_initialized', value: true }` を書く |
| 後処理 | `activeCountId` を空にし、`applyInventorySettings(null)` で設定の変数を既定値に戻し、ダッシュボードへ切り替える |

#### サンプルデータ投入

| 項目 | 仕様 |
|------|------|
| ボタン | 「サンプルデータを読み込む」（`secondary-btn`） |
| データソース | `sample_data.json`（fetch API で取得） |
| 入庫の仕入単価 | 入庫には商品の仕入単価（`costPrice`）と同じ `unitCost` を入れてある。在庫一覧レポートの在庫金額は、サンプルでも全商品が金額で出る（生成元の `tools/generate_sample_data.js` も同じ） |
| 取得 | `fetch('sample_data.json', { cache: 'no-store' })` |
| 検証 | `validateImportData` を通す。通らなければ「サンプルデータの読み込みに失敗しました」 |
| 確認 | 「サンプルデータをインポートします。既存データとマージされ、重複するIDは自動的にスキップされます。」 |
| マージ方式 | 重複IDはスキップ、新規のみ追加。設定はまだ無いキーだけ書く。書き込みは `writeImportTx(…, { skipExisting: true })` |
| トースト | カウント付き（例: 「インポート完了: 商品15件、取引20件、棚卸3件」） |

#### 初回サンプルデータ自動ロード

| 項目 | 仕様 |
|------|------|
| トリガー | アプリ起動時に `app_settings` の `app_initialized` が `true` でなく、かつ `products` ストアが空の場合 |
| 処理 | `autoLoadSampleData()` で `sample_data.json` を読み、検証して、`writeImportTx(…, { skipExisting: true, markInitialized: true })` で書く。サンプルと `app_initialized` の印は同じトランザクションで書く |
| 印だけ書く場合 | `app_initialized` が無く、商品が1件以上あるとき（以前の版から使っている端末）は、サンプルを入れずに印だけ書く |
| 全削除の後 | 印が残っているので、再読み込みしてもサンプルを入れない |
| マージ方式 | 重複IDはスキップ |
| トースト | info トースト（×ボタンで閉じるまで表示）: 「サンプルデータを読み込みました。ご自身のデータで始める場合は、設定タブの「全データ削除」からリセットできます。」 |

### 9.5 アプリ情報

| 表示項目 | 要素ID | 内容 |
|----------|--------|------|
| バージョン | `app-version` | `window.APP_INFO.version` の値（例: 「v1.0.0」） |
| ビルド日時 | `app-build-time` | `window.APP_INFO.buildTime` の値 |

- 「アップデートを確認」ボタン: Service Worker の更新を確認（`checkForUpdate`）。確かめている間はボタンを押せない（`runExclusive`・data-busy に入る）。入っている途中の新しい版は入り終わるまで待ち（`statechange` は `addEventListener` で待つ）、待っている新しい版があればバナーで知らせ、無ければ「最新バージョンです」、取りに行けない・新しい版が入りきらない（プリキャッシュの失敗で redundant）ときは「更新の確認に失敗しました」
- 開いたままの画面が表示に戻ったとき（`visibilitychange`）も更新を確かめる（間隔は `UPDATE_CHECK_MIN_INTERVAL_MS` = 60 秒以上）。ブラウザが自分で確かめるのは画面を読み込むときだけなので、PWA を開いたまま使うと新しい版に気づかなかった
- DB の版上げが別のタブ（古い版）に止められているときは、`DB_BLOCKED_MESSAGE`（そのタブを閉じるか、そのタブのバナーを押すと自動で開く）を出し、開けたら消す
- 「ユーザーマニュアル」ボタン（`settings-manual-link`）: `/manual.html` を別タブで開く

---

## 10. 検索・フィルター仕様

### 10.1 商品検索

| 項目 | 仕様 |
|------|------|
| 要素ID | `product-search` |
| type | search |
| placeholder | 「商品名で検索...」 |
| イベント | `input` イベントで即時フィルタ |

**検索対象フィールド:**

| フィールド | 検索方法 |
|-----------|---------|
| name | 部分一致（大小文字区別なし） |
| nameKana | 部分一致（大小文字区別なし） |
| productCode | 部分一致（大小文字区別なし） |
| janCode | 部分一致（大小文字区別なし） |

検索ロジック: 各フィールドを `toLowerCase()` して `indexOf(query) !== -1` で判定。いずれかのフィールドがマッチすれば表示。文字列でないフィールドは空として扱う。

**描画の世代**: `loadProducts()` は `beginRender('products')` で世代を取り、DB の読み込みが終わった時点で最新の世代でなければ描かない。
検索を素早く打ち替えたとき、先に始まって後から終わった描画が、最後の条件の一覧を上書きしないためである。
同じ仕組みを、ダッシュボード・取引履歴・棚卸・各レポート・設定画面の描画でも使う。

**描画の安全化**: 商品カードは値をすべて `escapeHtml` し、写真は `<img data-photo-key>` の枠だけを描いてから `fillPhotos` でプロパティとして入れる（表示してよい写真でなければ枠を置き換える）。

### 10.2 カテゴリフィルター

| 項目 | 仕様 |
|------|------|
| 要素ID | `product-category-filter` |
| type | select |
| イベント | `change` イベントでフィルタ |

**選択肢:**

| value | ラベル |
|-------|--------|
| （空文字） | すべて |
| consumable | 消耗品 |
| retail | 物販 |

### 10.3 取引履歴フィルター

4つのフィルター要素（全て `change` イベントで `loadTransactionHistory()` を再実行）:

| フィルター | 動作 |
|-----------|------|
| 開始日 | `tx.date >= dateFrom`（`date` が文字列でない取引は空として比べる） |
| 終了日 | `tx.date <= dateTo` |
| 商品 | `tx.productId === productFilter` |
| 種別 | `tx.transactionType === typeFilter` |

### 10.4 レポートフィルター

**在庫一覧レポート:**

| フィールドID | ラベル | 選択肢 |
|-------------|--------|--------|
| stock-report-category | カテゴリ | すべて/消耗品/物販 |
| stock-report-sort | 並び替え | 商品名/在庫数（少ない順）/在庫数（多い順）/在庫金額 |

**入出庫履歴レポート:**

| フィールドID | ラベル | type |
|-------------|--------|------|
| report-history-date-from | 開始日 | date |
| report-history-date-to | 終了日 | date |
| report-history-product | 商品 | select（「すべて」＋有効な商品。表示のたびに作り直す） |
| report-history-type | 種別 | select |

**棚卸差異レポート:**

| フィールドID | ラベル | 備考 |
|-------------|--------|------|
| variance-session-select | 棚卸セッション | 完了済み棚卸セッション一覧（日付降順）。表示のたびに作り直し、選んでいた棚卸が無くなっていれば未選択に戻す |

**使用期限レポートの表示**（`loadExpiryReport`）:

| 項目 | 仕様 |
|------|------|
| データ | `buildExpiryReport(取引, 有効な商品, new Date(), defaultExpiryAlertDays)` |
| 列 | 商品名、ロット番号、使用期限、残日数（「N 日」）、状態 |
| 状態の表示名 | `expired`: 期限切れ / `warning`: 注意 / `normal`: 正常（知らない値は `normal` として扱う） |
| 行のクラス | `<tr class="expiry-row-<状態> clickable-row">`。`expiry-row-expired` は危険色、`expiry-row-warning` は警告色の背景 |
| 状態のバッジ | `<span class="expiry-<状態>-badge">` |
| 空のとき | 「期限管理データがありません」 |

`.expiry-*`（バッジの見た目。`inline-block`）を `tr` に付けると行が崩れるので、行には `expiry-row-*` を使う。

**在庫一覧レポートの表示**（`loadStockReport`）:

| 項目 | 仕様 |
|------|------|
| データ | `buildStockSummaryReport(カテゴリで絞った有効な商品, 取引, lowStockThreshold)` |
| 入れ物 | `<div class="report-table-wrap"><table class="report-table">`。スマホ幅では枠の中で横に動かし、ページは横にずらさない |
| 列 | 商品コード、商品名、カテゴリ、現在庫（「N 単位」）、在庫金額、最低在庫、状態 |
| 在庫金額の欄 | `<td class="amount-cell">` に `formatStockValue(行)`。`1,176,000 円`・`0.3 円`（小数は丸めない）、在庫 0 以下は `0 円`、在庫があって仕入単価の入った入庫が無ければ `単価なし`。見出しも `amount-cell` |
| `amount-cell` | 右寄せ・`white-space: nowrap`・等幅の数字。印刷で表が折り返しても金額は1行 |
| 合計行 | 無し |
| 空のとき | 「データがありません」 |

**在庫一覧レポートの在庫金額順**: 行の `stockValue`（商品ごとの取引で求めた `calculateStockValue`＝在庫数 × 入庫の加重平均単価）の降順に並べる。列に出す金額と同じ値なので、表示と並びが食い違わない。同じ金額は元の並び（安定ソート）。使用・販売は負数で保存されているので、合計した在庫数がそのまま使える。

**印刷**: `@media print` は `hidden` でないタブ（`.tab-content:not([hidden])`）だけを刷る。在庫一覧を開いて印刷すると、在庫金額の列を含む表が刷られる。

---

## 11. レスポンシブデザイン

### 11.1 モバイル（max-width: 480px）

| 要素 | 変更内容 |
|------|---------|
| ヘッダータイトル | font-size: 15px |
| タブコンテンツ | padding: 16px 12px |
| タブボタン | padding: 6px 12px、font-size: 11px |
| タブアイコン | font-size: 16px |
| ツールバー | gap: 6px |
| 商品カード | padding: 10px、gap: 10px |
| 商品サムネイル | 44px x 44px |
| ダッシュボードカード値 | font-size: 24px |
| クイックアクションボタン | min-height: 56px、padding: 10px、font-size: 12px |
| テンキー表示値 | font-size: 36px |
| テンキーボタン | min-height: 52px、font-size: 18px |

### 11.2 タブレット（min-width: 768px）

| 要素 | 変更内容 |
|------|---------|
| ヘッダー | padding: 0 24px |
| ヘッダータイトル | font-size: 18px |
| タブコンテンツ | padding: 32px 24px、max-width: 960px、margin: 0 auto |
| 商品グリッド | `grid-template-columns: repeat(2, 1fr)`、gap: 12px |
| ダッシュボードグリッド | `grid-template-columns: repeat(2, 1fr)`、gap: 12px |
| ツールバー | `flex-wrap: nowrap` |
| クイックアクションボタン | `flex: 1 1 auto`、min-width: 100px |
| オーバーレイ | max-width: 600px、右寄せ（`left: auto; right: 0`）、左側影付き |
| テンキーオーバーレイ | max-width: 400px、中央配置（`left: 50%; transform: translateX(-50%)`）、上下10%マージン、角丸 |
| 設定セクション | padding: 24px |

### 11.3 デスクトップ（min-width: 1024px）

| 要素 | 変更内容 |
|------|---------|
| タブコンテンツ | max-width: 1100px |
| 商品グリッド | `grid-template-columns: repeat(3, 1fr)` |
| ダッシュボードグリッド | `grid-template-columns: repeat(4, 1fr)` |

---

## 12. ボタンカラー規約

### 12.1 ボタン共通スタイル

全ボタン共通（`.btn` クラス）:

| プロパティ | 値 |
|-----------|-----|
| padding | 10px 20px |
| border-radius | `var(--radius)`（12px） |
| font-size | 14px |
| font-weight | 600 |
| min-height | 44px |
| cursor | pointer |
| transition | background 0.2s, color 0.2s, border-color 0.2s, transform 0.1s |
| active時 | `transform: scale(0.97)` |

### 12.2 ボタンバリエーション

| クラス | 背景色 | hover時背景色 | テキスト色 | ボーダー色 | 用途 |
|--------|--------|-------------|-----------|-----------|------|
| `primary-btn` | `var(--primary)`（`#10b981`） | `var(--primary-dark)`（`#059669`） | `#ffffff` | `var(--primary)` | コミットアクション（保存、登録、完了、OK） |
| `secondary-btn` | `var(--white)` | `#f3f4f6` | `var(--text)`（`#111827`） | `var(--border-strong)`（`#d1d5db`） | 副次アクション（エクスポート、サンプル読込、更新確認） |
| `danger-btn` | `var(--danger)`（`#dc2626`） | `#b91c1c` | `#ffffff` | `var(--danger)` | 破壊的操作（削除、全データ削除） |
| `text-btn` | `transparent` | `var(--primary-bg)` | `#059669` | なし | テキストボタン（軽量アクション） |
| `btn-outline` | `transparent` | `var(--primary-bg)` | `#059669` | `#059669` | 遷移アクション（編集） |
| `cancel-btn` | （secondary-btnを継承） | （secondary-btnを継承） | （secondary-btnを継承） | （secondary-btnを継承） | キャンセル |
| `scan-btn` | `#f8fafc` | `var(--secondary)` | `var(--secondary)`（`#64748b`） | `#cbd5e1` | ツール操作（バーコードスキャン） |
| `btn-icon` | `transparent` | `var(--bg)` | `var(--text-light)` | `var(--border-strong)`（`#d1d5db`） | アイコンボタン |

### 12.3 disabled状態

| プロパティ | 値 |
|-----------|-----|
| opacity | 0.5 |
| cursor | not-allowed |
| transform | none |
| pointer-events | none |

### 12.4 CSSカスタムプロパティ一覧

| プロパティ | 値 | 用途 |
|-----------|-----|------|
| `--primary` | `#10b981` | メインカラー（モダンなエメラルドグリーン） |
| `--primary-dark` | `#059669` | hover/active用 |
| `--primary-hover` | `#059669` | hover用（primary-darkと同値） |
| `--primary-light` | `#6ee7b7` | アクセントカラー |
| `--primary-bg` | `#f0fdf4` | プライマリ背景 |
| `--secondary` | `#64748b` | セカンダリカラー（スレートグレー） |
| `--danger` | `#dc2626` | 危険・エラー（WCAG AA準拠） |
| `--danger-bg` | `#fef2f2` | 危険背景 |
| `--warning` | `#f59e0b` | 警告 |
| `--warning-bg` | `#fffbeb` | 警告背景 |
| `--success` | `#10b981` | 成功 |
| `--success-bg` | `#f0fdf4` | 成功背景 |
| `--text` | `#111827` | テキスト色（より濃い黒） |
| `--text-light` | `#6b7280` | 薄いテキスト色 |
| `--text-secondary` | `#9ca3af` | 第三階層テキスト色 |
| `--border` | `#f0f0f0` | ボーダー色（より薄い） |
| `--border-strong` | `#d1d5db` | ボーダー色（ボタン・アイコン用、視認性強化） |
| `--bg` | `#f8f9fa` | ページ背景色 |
| `--white` | `#ffffff` | 白 |
| `--shadow` | `0 1px 2px rgba(0,0,0,0.04), 0 1px 4px rgba(0,0,0,0.04)` | 標準影（軽い） |
| `--shadow-lg` | `0 4px 16px rgba(0,0,0,0.08)` | 大きい影 |
| `--radius` | `12px` | 標準角丸 |
| `--radius-lg` | `16px` | 大きい角丸 |
