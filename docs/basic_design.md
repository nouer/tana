# Tana - 在庫管理アプリ 基本設計書

## 1. アーキテクチャ概要

### 設計方針

| 方針 | 説明 |
|------|------|
| オフラインファースト | PWA + IndexedDB により、ネットワーク接続なしで全機能が動作する |
| シングルページアプリケーション | タブ切替式の SPA。ページ遷移なしで全画面を表示する |
| 外部サーバー不要 | データはすべてブラウザ内の IndexedDB に保存。バックエンドサーバーを必要としない |
| 外部ライブラリ最小 | html5-qrcode のみ使用（ローカル同梱でオフライン対応） |
| モバイルファースト | スマートフォンでの操作を最優先としたレスポンシブデザイン |
| Vanilla 技術スタック | フレームワーク不使用。Vanilla JavaScript (ES6+) + Vanilla CSS + CSS Custom Properties |

### システム構成図

```
┌─────────────────────────────────────────┐
│            ブラウザ (PWA)                │
│                                         │
│  ┌─────────────┐  ┌──────────────────┐  │
│  │ index.html  │  │    script.js     │  │
│  │ style.css   │  │   (UI操作/DB操作) │  │
│  │             │  │                  │  │
│  │             │  │  tana.calc.js    │  │
│  │             │  │   (純粋関数)     │  │
│  └─────────────┘  └───────┬──────────┘  │
│                           │             │
│  ┌────────────────────────┴──────────┐  │
│  │        IndexedDB (TanaDB)         │  │
│  │  products | stock_transactions    │  │
│  │  inventory_counts | app_settings  │  │
│  └───────────────────────────────────┘  │
│                                         │
│  ┌─────────────┐  ┌──────────────────┐  │
│  │    sw.js    │  │  manifest.json   │  │
│  │ (キャッシュ) │  │   (PWA設定)      │  │
│  └─────────────┘  └──────────────────┘  │
│                                         │
│  ┌───────────────────────────────────┐  │
│  │      html5-qrcode.min.js         │  │
│  │     (バーコードスキャン)           │  │
│  └───────────────────────────────────┘  │
└──────────────────┬──────────────────────┘
                   │ 初回ダウンロードのみ
┌──────────────────┴──────────────────────┐
│       Docker + nginx:alpine             │
│       (静的ファイル配信・ポート 8088)     │
└─────────────────────────────────────────┘
```

### JavaScript モジュール分割方針

| ファイル | 役割 | 制約 |
|----------|------|------|
| `script.js` | UI 操作、DOM 操作、IndexedDB CRUD、イベントハンドラ、タブ切替、オーバーレイ制御 | tana.calc.js の関数を `window.TanaCalc.*` 経由で呼び出す。HTML に値を入れるときは `escapeHtml` か数値化を通す。インラインのイベント属性を書かない |
| `tana.calc.js` | 純粋計算関数（在庫計算、バリデーション、フォーマット、検索・ソート・フィルタ、レポート生成） | DOM 操作禁止、IndexedDB 操作禁止。Node.js / ブラウザ両対応 |
| `version.js` | バージョン情報（`window.APP_INFO`） | ビルドスクリプトで自動生成 |
| `sw.js` | Service Worker（キャッシュ管理、オフライン対応） | 独立スコープ |

---

## 2. ディレクトリ構成

```
tana/
├── local_app/                    # Web アプリケーション（nginx 配信ルート）
│   ├── index.html                # SPA エントリポイント（全画面・オーバーレイ定義）
│   ├── style.css                 # スタイルシート（モバイルファースト + レスポンシブ）
│   ├── script.js                 # UI操作・DB操作・イベントハンドラ
│   ├── tana.calc.js              # 純粋計算関数（テスト可能）
│   ├── sw.js                     # Service Worker（キャッシュ戦略）
│   ├── version.js                # バージョン情報（自動生成）
│   ├── manifest.json             # PWA マニフェスト
│   ├── notify.html               # お知らせページ
│   ├── manual.html               # マニュアル（MD から自動生成）
│   ├── promotion.html            # 紹介ページ（MD から自動生成）
│   ├── sample_data.json          # サンプルデータ
│   ├── vercel.json               # Vercel 配信設定（セキュリティヘッダー・テスト用ファイルの転送）
│   ├── .vercelignore             # テスト類を配信物から外す
│   ├── e2e.test.js               # E2E テスト（Puppeteer）
│   ├── e2e.workflow.test.js      # ワークフロー E2E テスト（Puppeteer）
│   ├── security.e2e.test.js      # セキュリティ・不具合修正の E2E テスト（Puppeteer）
│   ├── e2e.helpers.js            # E2E テストの共通処理
│   ├── tana.calc.test.js         # ユニットテスト（Jest）
│   ├── icons/                    # PWA アイコン
│   │   ├── icon.svg              # マスター SVG
│   │   ├── icon-maskable.svg     # マスカブル SVG
│   │   ├── icon-512.png          # 512x512 アイコン
│   │   ├── icon-192.png          # 192x192 アイコン
│   │   ├── icon-maskable-512.png # マスカブル 512x512
│   │   ├── apple-touch-icon.png  # Apple Touch アイコン
│   │   ├── favicon-32.png        # ファビコン 32x32
│   │   └── favicon-16.png        # ファビコン 16x16
│   └── lib/                      # 外部ライブラリ（ローカル同梱）
│       └── html5-qrcode.min.js   # バーコードスキャンライブラリ
├── docs/                         # Markdown ドキュメント
│   ├── requirements_definition.md  # 要件定義書
│   ├── basic_design.md             # 基本設計書（本書）
│   ├── detailed_design.md          # 詳細設計書
│   ├── algorithm_logic.md          # アルゴリズム・ロジック仕様書
│   ├── test_specification.md       # テスト仕様書
│   ├── manual.md                   # マニュアル（HTML 生成元）
│   └── promotion.md                # 紹介ページ（HTML 生成元）
├── scripts/                      # ビルド・ユーティリティスクリプト
│   ├── test.sh                   # 全テストの入口（段ごとの期限付き。CI も使う）
│   ├── build.sh                  # Docker ビルド＆起動
│   ├── rebuild.sh                # 強制リビルド
│   ├── build-docs.sh             # ドキュメント HTML 生成
│   ├── md-to-html.py             # MD → HTML 変換
│   ├── generate-icons.sh         # PWA アイコン生成（SVG → PNG）
│   └── generate_version.sh       # 版の生成（sw.js の CACHE_NAME＝中身の印・version.js）
├── tools/                        # 開発ツール
│   ├── generate_sample_data.js   # サンプルデータ生成
│   ├── take_screenshots.js       # スクリーンショット撮影（Puppeteer）
│   └── check_sw_version.js       # 配信ファイルの中身の印と、sw.js の版の一致を確かめる（test.sh の最初の段）
├── .github/workflows/
│   └── test.yml                  # CI（push・pull request で scripts/test.sh を実行）
├── nginx/
│   └── default.conf              # nginx 設定（セキュリティヘッダー、テスト用ファイルの 404、JS/CSS キャッシュ無効化）
├── docker-compose.yml            # Docker Compose 定義（3 サービス）
├── Dockerfile                    # アプリ用（nginx:alpine）
├── Dockerfile.test               # テスト用（Puppeteer）
├── package.json                  # npm 設定（テスト依存・jest の unit/e2e プロジェクト）
├── package-lock.json             # 依存の版の固定（テスト用イメージは npm ci で入れる）
├── README.md                     # プロジェクト概要
└── CLAUDE.md                     # AI 開発ガイドライン
```

---

## 3. データモデル

### 3.1 IndexedDB 構成

| 項目 | 値 |
|------|-----|
| データベース名 | `TanaDB` |
| バージョン | `2` |
| オブジェクトストア数 | 4 |

| オブジェクトストア | 主キー | 説明 |
|-------------------|--------|------|
| `products` | `id` | 商品マスター |
| `stock_transactions` | `id` | 入出庫履歴 |
| `inventory_counts` | `id` | 棚卸記録 |
| `app_settings` | `id` | アプリ設定（キーバリュー形式） |

### 3.2 インデックス定義

**products**

| インデックス名 | 対象フィールド | ユニーク |
|---------------|---------------|---------|
| `productCode` | `productCode` | No（v2 で一意をやめた） |
| `janCode` | `janCode` | No |
| `name` | `name` | No |
| `nameKana` | `nameKana` | No |
| `category` | `category` | No |
| `isActive` | `isActive` | No |

**stock_transactions**

| インデックス名 | 対象フィールド | ユニーク |
|---------------|---------------|---------|
| `productId` | `productId` | No |
| `transactionType` | `transactionType` | No |
| `date` | `date` | No |
| `lotNumber` | `lotNumber` | No |
| `expiryDate` | `expiryDate` | No |

**inventory_counts**

| インデックス名 | 対象フィールド | ユニーク |
|---------------|---------------|---------|
| `countDate` | `countDate` | No |
| `status` | `status` | No |

**v1 から v2 への移行**（`onupgradeneeded`、`oldVersion < 2`）

`products` の `productCode` 索引を削除し、一意でない索引として作り直す。
v1 の一意索引では、削除済み（`isActive=false`）の商品と同じコードで新しい商品を登録できなかったためである。
有効な商品どうしのコードの重複は、保存のトランザクションの中で索引を引いて確かめる（4.5 商品タブ）。
別のタブが新しい版で DB を開いたときは、古い側が接続を閉じ、再読み込みを促すトーストを出す。

**app_settings**

インデックスなし（主キー `id` のみ）。

### 3.3 レコード構造

#### products（商品マスター）

```json
{
  "id": "prod_hari_001",
  "productCode": "P-0001",
  "name": "マッサージオイル",
  "nameKana": "まっさーじおいる",
  "category": "consumable",
  "janCode": "4901234567890",
  "unit": "本",
  "defaultPrice": 1500,
  "costPrice": 800,
  "photo": null,
  "trackExpiry": true,
  "expiryAlertDays": 30,
  "minStock": 5,
  "supplier": "サンプル商事",
  "notes": "",
  "isActive": true,
  "createdAt": "2026-03-01T10:00:00.000Z",
  "updatedAt": "2026-03-01T10:00:00.000Z"
}
```

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|------|------|
| `id` | string | Yes | 主キー（`Date.now().toString(36)` + ランダム文字列で生成） |
| `productCode` | string | Yes | 商品コード（既定は `P-NNNN` 形式で自動採番。50文字以内。有効な商品どうしで一意） |
| `name` | string | Yes | 商品名（1〜100文字） |
| `nameKana` | string | No | 商品名ふりがな（ひらがなのみ） |
| `category` | string | Yes | カテゴリ（`consumable`: 消耗品 / `retail`: 物販） |
| `janCode` | string | No | JANコード（JAN-8 または JAN-13、チェックディジット検証） |
| `unit` | string | No | 単位（例: 個、本、箱） |
| `defaultPrice` | number | No | 販売価格（0〜999999999） |
| `costPrice` | number | No | 仕入価格（0〜999999999） |
| `photo` | string/null | No | 写真データ（圧縮 base64 文字列）。`isSafePhotoDataUrl` を通るものだけを表示する |
| `trackExpiry` | boolean | No | 使用期限管理の有効/無効 |
| `expiryAlertDays` | number | No | 期限アラートを表示する残日数（整数 0〜3650、0 も有効）。新規登録時の初期値は在庫設定の日数。値が無ければ在庫設定の日数、それも無ければ 30 を使う |
| `minStock` | number | No | 最低在庫数（整数 0〜999999。下回ると在庫不足アラート表示。等しいときは正常）。未設定なら在庫設定の `lowStockThreshold` を使う |
| `supplier` | string | No | 仕入先 |
| `notes` | string | No | 備考 |
| `isActive` | boolean | No | 有効フラグ（論理削除用） |
| `createdAt` | string | Yes | 作成日時（ISO 8601） |
| `updatedAt` | string | Yes | 更新日時（ISO 8601） |

#### stock_transactions（入出庫履歴）

```json
{
  "id": "m1n2o3p4q5r6s7t8w",
  "productId": "prod_hari_001",
  "transactionType": "receive",
  "quantity": 10,
  "date": "2026-03-01",
  "lotNumber": "LOT-2026A",
  "expiryDate": "2027-03-01",
  "unitCost": 800,
  "notes": "月初仕入れ",
  "createdAt": "2026-03-01T10:30:00.000Z"
}
```

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|------|------|
| `id` | string | Yes | 主キー |
| `productId` | string | Yes | 対象商品の `products.id` |
| `transactionType` | string | Yes | 取引種別（後述） |
| `quantity` | number | Yes | 符号つきの整数。入庫・使用・販売・廃棄は絶対値 1〜999999、棚卸の調整（`adjust`）は在庫との差なので絶対値 1〜999999000+999999 まで。符号は下表 |
| `date` | string | Yes | 取引日（`YYYY-MM-DD` 形式の実在する日付） |
| `lotNumber` | string | No | ロット番号（50文字以内） |
| `expiryDate` | string | No | 使用期限（`YYYY-MM-DD` 形式の実在する日付） |
| `unitCost` | number/null | No | 仕入単価（0〜999999999 の数。小数も可。未入力は `null`） |
| `notes` | string | No | 備考（最大 1000 文字） |
| `countId` | string | No | 棚卸調整のとき、元の棚卸の `id` |
| `createdAt` | string | Yes | 作成日時（ISO 8601）。同じ日付の取引を処理する順に使う |

**transactionType の種別と在庫への影響**

| 種別 | 日本語名 | 保存する数量 | 発生条件 |
|------|---------|------------|---------|
| `receive` | 入庫 | 正（例: `10`） | ユーザーが入庫フォームから登録 |
| `use` | 使用 | 負（例: `-3`） | ユーザーが使用フォームから登録（入力した正の数を反転して保存） |
| `sell` | 販売 | 負（例: `-2`） | ユーザーが販売フォームから登録（入力した正の数を反転して保存） |
| `adjust` | 棚卸調整 | 正または負 | 棚卸完了時に自動生成（完了時点の在庫と実数に差がある場合） |
| `dispose` | 廃棄 | 負（例: `-1`） | 入出庫フォームからは登録しない。インポート・サンプルのデータに含まれる取引として扱う |

在庫数は数量の単純な合計（`calculateCurrentStock`）で、種別ごとに加減を切り替えない。
数量が数でない取引と、上の5種別以外の取引は 0 として数える。
符号が種別に合わない取引は、保存（`validateTransaction`）でもインポート（`validateImportData`）でも拒否する。

#### inventory_counts（棚卸記録）

```json
{
  "id": "i9j0k1l2m3n4o5p6q",
  "countDate": "2026-03-01",
  "status": "completed",
  "items": [
    {
      "productId": "prod_hari_001",
      "productName": "マッサージオイル",
      "productCode": "P-0001",
      "photo": "",
      "unit": "本",
      "systemQuantity": 10,
      "actualQuantity": 9,
      "status": "counted"
    }
  ],
  "completedAt": "2026-03-01T15:00:00.000Z",
  "createdAt": "2026-03-01T14:00:00.000Z",
  "varianceReport": { "countDate": "2026-03-01", "status": "completed", "items": [ ... ], "summary": { ... } }
}
```

| フィールド | 型 | 必須 | 説明 |
|-----------|-----|------|------|
| `id` | string | Yes | 主キー |
| `countDate` | string | Yes | 棚卸日（`YYYY-MM-DD` 形式） |
| `status` | string | Yes | ステータス（`in_progress` / `completed`） |
| `items` | array | Yes | 棚卸項目の配列 |
| `items[].productId` | string | Yes | 対象商品の `products.id` |
| `items[].productName` | string | Yes | 商品名（スナップショット） |
| `items[].productCode` | string | No | 商品コード（スナップショット） |
| `items[].photo` | string | No | 商品写真（スナップショット。表示してよい写真だけ、無ければ空） |
| `items[].unit` | string | No | 単位 |
| `items[].systemQuantity` | number | Yes | システム上の在庫数（整数 ±999999000）。開始時点の在庫を入れ、完了時に**完了時点の在庫**で置き換える |
| `items[].actualQuantity` | number/null | No | 実地棚卸数量（未カウントは `null`。進行中は整数 0〜999999。完了した棚卸では、数えずに完了した品目に帳簿在庫が入るので整数 ±999999000） |

1つの棚卸の `items` に同じ `productId` は2回入らない（入っていると、完了したときに調整を二重に書く）。
在庫（取引の合計）は ±999999000（`MAX_STOCK`）までとし、超える記録・インポート（既存と合わせた在庫で判定）・棚卸の開始・完了は止める。棚卸の記録とその書き出しを、インポートの範囲に収めるため。
| `items[].status` | string | No | `uncounted` / `counted` |
| `completedAt` | string | No | 完了日時（ISO 8601、完了時に設定） |
| `createdAt` | string | Yes | 作成日時（ISO 8601） |
| `varianceReport` | object | No | 完了時に `buildVarianceReport` で作る差異レポート（インポート時は作り直す） |

進行中（`in_progress`）の棚卸は全体で1件までとする。

#### app_settings（設定）

```json
{
  "id": "business_info",
  "value": {
    "businessName": "サンプル治療院",
    "contactName": "山田太郎",
    "zipCode": "100-0001",
    "address": "東京都千代田区千代田1-1",
    "phone": "03-1234-5678"
  }
}
```

キーバリュー形式。`id` が設定キー、`value` が設定値（任意の型）。

**設定キー一覧**

| キー | 値の型 | 説明 |
|------|-------|------|
| `business_info` | object | 事業者情報（店舗名、担当者名、郵便番号、住所、電話番号）。レガシーの `clinic_info` は読み込み時に `business_info` へ自動マイグレーションされる |
| `inventory_settings` | object | 在庫管理設定（`lowStockThreshold`・`expiryWarningDays`・`scanSoundEnabled`・`defaultTransactionType`）。読むたびに `normalizeInventorySettings` で正規化する |
| `notification_enabled` | boolean | 通知の有効/無効 |
| `notification_hash` | string | 通知コンテンツの SHA-256 ハッシュ（既読判定用） |
| `notification_content` | string | 通知コンテンツのキャッシュ |
| `last_export_time` | string | 最終エクスポート日時（ISO 8601） |
| `app_initialized` | boolean | 初回起動を済ませた印。サンプルの自動読み込みと全データ削除のときに、同じトランザクションで書く |

### 3.4 エクスポート/インポートデータ形式

データのバックアップ・復元には JSON ファイルを使用する。

```json
{
  "exportedAt": "2026-03-01T15:00:00.000Z",
  "appName": "tana",
  "version": "1.0.0",
  "products": [ ... ],
  "stock_transactions": [ ... ],
  "inventory_counts": [ ... ],
  "settings": {
    "business_info": { ... },
    "inventory_settings": { ... },
    "notification_enabled": true
  }
}
```

エクスポートする設定は `business_info`・`inventory_settings`・`notification_enabled` の3つ（保存が無いキーは書かない）。

**インポートの処理**

| 段 | 処理 | 担当 |
|----|------|------|
| 1 | ファイルが 50MB 以下か（`file.text()` の前） | `checkImportFileSize` |
| 2 | `JSON.parse` | `importFromFile` |
| 3 | 全件・全項目の検証。既知の項目だけを写した新しいデータを作る | `validateImportData`（`existingProductIds` に DB の商品 id を渡す） |
| 4 | 件数を示して確認 | `showConfirm` |
| 5 | 1つのトランザクションで書く。中で既存の商品・棚卸を読み直して確かめ直す | `writeImportTx` / `applyImport` |

段3で拒否する条件:
- `appName` が `"tana"` でない、3つの配列のどれかが配列でない
- 件数が上限（商品 10000・取引 200000・棚卸 1000）を超える
- id が `/^[A-Za-z0-9_-]{1,64}$/` に合わない、ファイルの中で id が重複する
- 有効な商品どうしで商品コードが重複する
- 項目の型・長さ・範囲・日付・列挙値が合わない
- 取引の数量の符号が種別に合わない、取引の `productId` がファイルにも既存にも無い
- 進行中の棚卸が2件以上ある
- 設定の `business_info`・`clinic_info`・`inventory_settings`・`notification_enabled` の値の形が合わない（ほかのキーは読み飛ばす）

エラーは先頭5件までをトーストで示す。

段5で取り消す（何も書かない）条件:
- 取引の `productId` の商品が、書き込む商品にも DB にも無い（確認ダイアログの間に別のタブで消された場合を含む）
- 進行中の棚卸が、DB（上書きされないもの）とファイルを合わせて2件以上になる

段5で直して取り込むもの:
- 既存の有効な商品（上書きされないもの）と商品コードが重なる、ファイルの有効な商品は、`P-NNNN` の最大値＋1 から振り直す。件数と「旧→新」をトーストで知らせる
- 完了した棚卸の `varianceReport` は計算し直す

同じ `id` のデータは上書き（マージ）する。

---

## 4. 画面設計

### 4.1 タブ構成

6 タブ構成の SPA。メインナビゲーションはヘッダー直下に横並びで配置する。ヘッダー・更新バナー・メインナビゲーションは1つの枠（`.app-top`）にまとめて画面の上に止め、互いに重ならずに縦に並ぶ（詳細設計 1.1・1.4）。

| # | タブ名 | data-tab 値 | 内容 |
|---|--------|------------|------|
| 1 | ダッシュボード | `dashboard` | アラート表示、概要サマリー、クイックアクション |
| 2 | 商品 | `products` | 商品一覧・検索・フィルタ・追加 |
| 3 | 入出庫 | `transactions` | 入庫/使用/販売フォーム、履歴閲覧 |
| 4 | 棚卸 | `inventory` | 棚卸の開始・実施・完了、棚卸履歴 |
| 5 | レポート | `reports` | 各種レポート閲覧 |
| 6 | 設定 | `settings` | クリニック情報、在庫管理設定、データ管理 |

### 4.2 サブタブ構成

2 つのタブがサブタブを持つ。

**入出庫タブ**

| サブタブ | data-subtab 値 | 内容 |
|---------|---------------|------|
| 入庫 | `receive` | 入庫フォーム（商品選択、数量、日付、仕入単価、ロット番号、使用期限、備考） |
| 使用 | `use` | 使用フォーム（商品選択、数量、日付、備考） |
| 販売 | `sell` | 販売フォーム（商品選択、数量、日付、備考） |
| 履歴 | `history` | 取引履歴一覧（日付範囲・商品・種別でフィルタ可能） |

**レポートタブ**

| サブタブ | data-subtab 値 | 内容 |
|---------|---------------|------|
| 在庫一覧 | `report-stock` | 商品別の在庫数・在庫金額の列（カテゴリフィルタ、並び替え対応。在庫金額は表示と並べ替えが同じ値） |
| 入出庫履歴 | `report-history` | 取引履歴レポート（日付範囲・商品・種別でフィルタ可能） |
| 使用期限 | `report-expiry` | 使用期限が設定された商品のロット別期限状態 |
| 棚卸差異 | `report-variance` | 棚卸セッション別の差異レポート |

### 4.3 画面フロー

```
アプリ起動
│
├── [ダッシュボード]
│   ├── 在庫不足アラート → (商品タップで商品詳細へ)
│   ├── 使用期限アラート
│   ├── 最近の入出庫
│   ├── 概要（登録商品数・総在庫数）
│   ├── バックアップリマインダー
│   └── クイックアクション
│       ├── スキャンして入庫 → バーコードスキャン → 入庫フォーム
│       ├── スキャンして使用 → バーコードスキャン → 使用フォーム
│       └── 棚卸を開始 → 棚卸タブへ遷移
│
├── [商品]
│   ├── 検索バー（名前・カナ・JANコード検索）
│   ├── カテゴリフィルタ（すべて/消耗品/物販）
│   ├── 商品追加ボタン → 商品登録オーバーレイ
│   ├── 商品カード一覧
│   │   └── 商品タップ → 商品詳細オーバーレイ
│   │       ├── 編集ボタン → 商品編集オーバーレイ
│   │       └── 削除ボタン → 確認ダイアログ
│   └── バーコードスキャン FAB → バーコードスキャンオーバーレイ
│
├── [入出庫]
│   ├── [入庫] 入庫フォーム → 保存
│   ├── [使用] 使用フォーム → 保存
│   ├── [販売] 販売フォーム → 保存
│   ├── [履歴] 取引履歴一覧（フィルタ付き）
│   └── バーコードスキャン FAB → バーコードスキャンオーバーレイ
│
├── [棚卸]
│   ├── 新規棚卸を開始ボタン
│   ├── 棚卸実施中セクション
│   │   ├── 進捗バー
│   │   ├── 商品別カウント入力 → テンキーオーバーレイ
│   │   └── 棚卸を完了ボタン → 確認ダイアログ → 調整トランザクション自動生成
│   └── 棚卸履歴一覧
│
├── [レポート]
│   ├── [在庫一覧] カテゴリフィルタ + 並び替え → テーブル表示
│   ├── [入出庫履歴] 日付範囲 + 商品 + 種別フィルタ → テーブル表示
│   ├── [使用期限] ロット別期限状態テーブル
│   └── [棚卸差異] セッション選択 → 差異テーブル
│
└── [設定]
    ├── クリニック・サロン情報（店舗名、オーナー名、郵便番号、住所、電話番号）
    ├── 在庫管理設定（期限アラート日数、スキャン音、デフォルト取引種別）
    ├── データ管理（エクスポート / インポート / 全削除）
    ├── サンプルデータ読み込み
    ├── 通知設定
    └── アプリ情報（バージョン、ビルド日時、アップデート確認、ユーザーマニュアル）
```

### 4.4 オーバーレイ一覧

すべてのオーバーレイは `<div class="overlay" hidden>` で定義され、表示/非表示を `hidden` 属性で制御する。

| オーバーレイ名 | ID | トリガー | 内容 |
|--------------|-----|---------|------|
| 商品登録/編集 | `product-form-overlay` | 商品追加ボタン / 商品詳細の編集ボタン | 商品情報入力フォーム（写真撮影、バーコード入力含む） |
| 商品詳細 | `product-detail-overlay` | 商品カードのタップ | 商品情報表示、現在庫数、編集/削除ボタン |
| 取引入力 | `transaction-form-overlay` | バーコードスキャン後の取引入力 | 動的に生成される取引入力フォーム |
| バーコードスキャン | `scan-overlay` | スキャンボタン / FAB | カメラプレビュー（html5-qrcode）、スキャン状態表示 |
| テンキー | `numpad-overlay` | 棚卸カウント入力 | 商品情報表示、テンキーグリッド（0-9, C, バックスペース, 確定） |
| 確認ダイアログ | `confirm-dialog` | 削除操作、棚卸完了、データ全削除など | 確認メッセージ、OK/キャンセルボタン |

### 4.5 各画面の構成要素

#### ダッシュボード

| セクション | 要素 | 説明 |
|-----------|------|------|
| 在庫不足アラート | カード + バッジ | 最低在庫数を下回る（在庫 < 最低在庫数）商品を一覧表示。最低在庫数を持たない商品は在庫不足アラート閾値で判定する |
| 使用期限アラート | カード + バッジ | 期限切れ（`expired`）/ 期限が近い（`warning`）ロットを一覧表示。FEFO で割り当てた後の残量が正のロットだけ。商品にアラート日数が無ければ在庫設定の日数を使う |
| 最近の入出庫 | カード | 直近の入出庫履歴を表示 |
| 概要 | サマリーカード | 登録商品数、総在庫数（どちらも有効な商品だけを数える） |
| バックアップ | カード | 最終エクスポートからの経過日数、リマインダー表示 |
| クイックアクション | ボタン群 | スキャンして入庫 / スキャンして使用 / 棚卸を開始 |

#### 商品タブ

| 要素 | 説明 |
|------|------|
| 検索バー | テキスト入力。商品名・カナ・JANコードで検索 |
| カテゴリフィルタ | セレクトボックス（すべて / 消耗品 / 物販） |
| 商品追加ボタン | 商品登録オーバーレイを開く。商品コードは `P-NNNN` の最大値＋1、期限アラート日数は在庫設定の値を初期値にする |
| 商品カード一覧 | 写真サムネイル、商品名、カテゴリ、在庫数、仕入先を表示。カードは `data-action="show-product"` |
| 保存 | 1つのトランザクションで、有効な商品どうしの商品コードの重複と、編集中の商品がまだ有効かを確かめてから書く。処理中は保存ボタンを押せない |
| バーコードスキャン FAB | フローティングアクションボタン |

#### 設定タブ

| セクション | 設定項目 |
|-----------|---------|
| クリニック・サロン情報 | 店舗名、オーナー名、郵便番号、住所、電話番号 |
| 在庫管理設定 | 在庫不足アラート閾値（最低在庫数を入れていない商品に使う）、使用期限アラート日数（デフォルト）、スキャン時の音、デフォルト取引種別。壊れた値は `normalizeInventorySettings` で既定値に戻す |
| データ管理 | エクスポート（JSON）、インポート（JSON）、全データ削除（4ストアを空にするのと同じトランザクションで `app_initialized` を書く） |
| サンプルデータ | テスト用サンプルデータの読み込み |
| 通知設定 | 通知の有効/無効 |
| アプリ情報 | バージョン、ビルド日時、アップデート確認ボタン、ユーザーマニュアルボタン |

設定画面を開くたびに、保存されている値で各欄を埋め直す。保存が無い項目は空欄・既定値に戻す。

#### 入出庫タブ

| 要素 | 説明 |
|------|------|
| 入庫・使用・販売フォーム | `id` は `receive-form`・`use-form`・`sell-form`。数量は整数 1〜999999、単価は空なら `null`（0〜999999999 の数。小数も可） |
| 商品の選択肢 | タブを開くたびに有効な商品から作り直す |
| 保存 | 商品がまだ有効かを書き込みと同じトランザクションで確かめる。処理中は保存ボタンを押せない。保存後はフォームを空にする |
| 履歴 | 商品フィルターの選択肢を表示のたびに作り直す |

#### 棚卸タブ

| 要素 | 説明 |
|------|------|
| 開始 | 進行中の棚卸が無いことをトランザクションの中で確かめてから作る |
| 品目 | `data-action="open-numpad"` と `data-index` で、テンキーを開く |
| テンキー | 数字・C・backspace だけを受け付ける。最大6桁。空で確定すると 0 |
| 完了・中止 | `data-action="complete-count"` / `"cancel-count"`。完了は 読み直し → 完了時点の在庫を計算 → 調整取引 → 完了の記録 を1トランザクションで行う |
| 履歴 | `data-action="show-count-history"` と `data-count-id` |

#### レポートタブ

| 要素 | 説明 |
|------|------|
| 在庫一覧 | 在庫金額の列と在庫金額順の並べ替えは、どちらも `buildStockSummaryReport` の行の `stockValue`（`calculateStockValue`＝在庫数 × 入庫の加重平均単価）を使う。欄の文字は `formatStockValue`。表は `.report-table-wrap` の中で横に動かす |
| 入出庫履歴 | 商品フィルターの選択肢を表示のたびに作り直す |
| 使用期限 | 状態は `normal` / `warning` / `expired`。行は `expiry-row-*`、バッジは `expiry-*-badge` |
| 棚卸差異 | 完了した棚卸を選んで表示 |

行の `data-product-id` をクリックすると商品詳細を開く（ダッシュボード・履歴も同じ）。

---

## 5. レスポンシブ対応

### 5.1 ブレークポイント

| ブレークポイント | 対象デバイス | 主な変更 |
|----------------|------------|---------|
| ベース（〜479px） | スマートフォン（小） | モバイルファーストの基本レイアウト。シングルカラム |
| `max-width: 480px` | スマートフォン | コンパクト UI（ヘッダーフォント 16px、タブボタン小、パディング縮小、テンキーボタン 52px） |
| `min-width: 768px` | タブレット | 2 カラムグリッド（商品・ダッシュボード）、オーバーレイをサイドパネル化（右寄せ 600px 幅）、テンキー中央ダイアログ化 |
| `min-width: 1024px` | デスクトップ | 3〜4 カラムグリッド（商品 3 列、ダッシュボード 4 列）、コンテンツ幅上限 1100px |

### 5.2 レスポンシブ設計の詳細

**モバイル（ベース）**
- 全要素がシングルカラムで縦に積まれる
- タブナビゲーションは横スクロール可能
- オーバーレイは画面全体を覆う
- テンキーは画面全体を覆うフルスクリーン表示

**タブレット（768px〜）**
- 商品一覧が `grid-template-columns: repeat(2, 1fr)` の 2 カラムグリッド
- ダッシュボードカードが 2 カラムグリッド
- オーバーレイは右サイドパネル（`max-width: 600px`、左に影）
- テンキーは中央ダイアログ（`max-width: 400px`、角丸）
- コンテンツ幅上限 960px、中央寄せ

**デスクトップ（1024px〜）**
- 商品一覧が 3 カラムグリッド
- ダッシュボードカードが 4 カラムグリッド
- コンテンツ幅上限 1100px

### 5.3 印刷対応

`@media print` でヘッダー、ナビゲーション、ボタン類を非表示にし、レポートテーブルのみを印刷出力可能にする。
刷るのは開いているタブ（`hidden` でない `.tab-content`）だけ。タブの切り替えは `hidden` で行うので、印刷の選び方も `hidden` で揃える。

---

## 6. PWA 構成

### 6.1 Service Worker（sw.js）

**キャッシュ戦略: Cache First**

1. `install` イベント: 事前キャッシュ対象アセットをすべてダウンロードしてキャッシュに格納する。`skipWaiting()` は呼ばない（新しい SW は待機し、更新バナーの「更新する」から送る `SKIP_WAITING` で有効になる）
2. `activate` イベント: 名前が `tana-` で始まり、現在のキャッシュ名でないキャッシュだけを削除する（同じオリジンの他のキャッシュには触らない）。`clients.claim()` で即座に制御を取得する
3. `fetch` イベント: GET リクエストのみをインターセプトし、以下の順序で応答する
   - キャッシュしてよい要求（`isCacheable`）かを先に見る。同じオリジンで、クエリが無く、`/notify.html`・`/sample_data.json` でないものだけがキャッシュの対象
   - 対象外の要求はキャッシュを読まず、書かない。ただし同じオリジンの画面遷移（`?tab=` 付きなど）は、ネットワークに失敗したら `/index.html` のキャッシュを返す
   - 対象の要求は、キャッシュにヒットすればキャッシュから応答
   - キャッシュにない場合はネットワークからフェッチし、状態 200 で `type` が `basic` の応答だけをキャッシュに追加して応答（保存が終わるまで `event.waitUntil` で待つ）
   - ネットワークも失敗した場合、ドキュメントリクエストなら `/index.html` をフォールバック。それ以外は `Response.error()`
4. `message` イベント: `SKIP_WAITING` メッセージを受信すると `skipWaiting()` を実行

smrm では、古い版の画面が新しい SW の installed の瞬間に読み直すと、止めかけた古い SW が起こし直され、新しい SW の有効化が古い SW の待ち時間（約30秒）まで止まった（smrm は install の中で `skipWaiting()` する作り）。tana で同じ形を確かめた（2026-12-07、Chrome 158。8f09765 の端末から次の版へ、SW の状態を CDP の `ServiceWorker.workerVersionUpdated` で時刻つきで記録）。installed の瞬間に読み直してすぐ押す・installed の瞬間に押す・押してすぐ読み直す、の3つを計16回試し、いずれも押してから約1.1秒で有効になった。tana では、この止まり方は起きなかった。sw.js は変えず、UPD-007 で期限（10秒）を見張る

**Chrome 158 の制約（約30秒の停止。2026-12-08 に制約として受け入れると決めた）**

- 起きること: 案内を押す（`SKIP_WAITING`）と、Chrome は古い SW を止めてから新しい SW を有効にする。古い SW が stopping の瞬間に画面の読み直しが当たると、古い SW がその読み直しのために起こし直され、「すぐ止める」の印（`needs_to_be_terminated_asap_`）が消えて待ち時間が既定の約30秒に戻る。その間、新しい SW は installed のまま有効にならない
- 再現の条件: 押してから数ミリ秒以内の読み直しが、古い SW の stopping に重なったときだけ。全テストでは UPD-007 の「押してすぐ読み直す」で7回中2回（installed から有効まで 31,062ms）。CDP で stopping の瞬間に読み直すと 11 回中 7 回で再現する（UPD-015）。通常の流し（UPD-007 を単独で）では 60 回以上起きない
- アプリ側では直せない: 2回目からの `skipWaiting()` は最初の保留の後は積まれるだけで印を付け直さない（Chrome 158 のソース）。待機中の新しい SW から呼び直す直しも、記録で効かなかった。Chromium の main では起こし直した後にも印を付け直すよう直っているが、158 には入っていない
- 利用者への影響: 「更新する」を押して数ミリ秒以内に利用者が自分で読み直したときだけ。その読み直しには古い版の画面が出て、約30秒後に新しい SW が有効になる。もう一度開けば新しい版になる。データは消えない
- 試験の期限: 通常は `ACTIVATE_DEADLINE_MS`（10秒）。CDP の `ServiceWorker.workerVersionUpdated` で古い SW の stopping→starting（起こし直し）を見た回だけ `ACTIVATE_DEADLINE_STALL_MS`（45秒＝待ち時間30秒＋余裕）で確かめる（UPD-007・UPD-015。update.e2e.test.js）
- Chrome で直ったら: Dockerfile.test の `CHROME_VERSION` を上げたとき、UPD-015 の当たりの回が 10 秒以内に有効になるか、当たり（古い SW の起こし直し）が起きなくなって UPD-015 の「当たり1回以上」が落ちるようになっていれば、`ACTIVATE_DEADLINE_STALL_MS` を外して `ACTIVATE_DEADLINE_MS` に戻し、UPD-015 を「当たっても 10 秒以内」の試験に戻し、この節を書き換える

**事前キャッシュ対象**

```
/
/index.html
/style.css
/script.js
/tana.calc.js
/version.js
/manifest.json
/lib/html5-qrcode.min.js
/icons/icon-192.png
/icons/icon-512.png
/icons/icon-maskable-512.png
/icons/apple-touch-icon.png
/icons/favicon-32.png
/icons/favicon-16.png
/manual.html
/promotion.html
/usecases_showcase.html
```

`/notify.html` は事前キャッシュから外した。お知らせの確認（`?_t=` 付き）のたびにキャッシュが増え続けていたためである。

**キャッシュ名の命名規則**

`tana-v{バージョン}-{配信ファイルの中身の印}` 形式（例: `tana-v1.0.0-e8ddebbc5204`）。印は `tools/check_sw_version.js hash` が `local_app` の配信ファイル（テスト・`test-fixtures/`・ドットファイル・`version.js` を除く。`sw.js` は `CACHE_NAME` の行を除く）から作る12桁で、`generate_version.sh` が書く。中身が変われば必ず変わり、変わらなければ同じになる（`version.js` のビルド日時も書き換えない）。`scripts/test.sh` の最初の段が印と中身の一致と、`PRECACHE_ASSETS` が印の対象に入っていることを確かめ、版の上げ忘れを止める。sw.js が1バイトも変わらないまま配信を変えると、入れた端末は古い版を出し続けるためである。

**バージョンアップデートフロー**

```
sw.js 更新検知 (onupdatefound)
    │
    ├── 新 SW が installed 状態 && 既存コントローラーあり
    │       │
    │       └── アップデートバナー表示
    │               │
    │               ├── 「更新する」ボタン押下
    │               │       └── waiting SW に SKIP_WAITING メッセージ送信
    │               │               └── ページリロード
    │               │
    │               └── バナー非表示（dismiss）
    │
    └── 初回インストール → 即座に有効化
```

### 6.2 Web App Manifest（manifest.json）

| 項目 | 値 |
|------|-----|
| `name` | `Tana - 在庫管理` |
| `short_name` | `Tana` |
| `description` | `治療院・サロン向け在庫管理アプリ` |
| `start_url` | `/index.html` |
| `display` | `standalone` |
| `orientation` | `portrait` |
| `background_color` | `#ffffff` |
| `theme_color` | `#059669` |

**アイコン**

| ファイル | サイズ | 用途 |
|---------|-------|------|
| `icon-192.png` | 192x192 | 標準アイコン |
| `icon-512.png` | 512x512 | 標準アイコン |
| `icon-maskable-512.png` | 512x512 | マスカブルアイコン（`purpose: "maskable"`） |

**ショートカット**

| 名前 | URL |
|------|-----|
| 商品一覧 | `/index.html?tab=products` |
| 入出庫 | `/index.html?tab=transactions` |

### 6.3 インストール要件

PWA としてインストール可能な条件:
- HTTPS（または localhost）で配信されていること
- 有効な `manifest.json` が `<link rel="manifest">` でリンクされていること
- Service Worker が登録されていること
- 192x192 以上のアイコンが manifest に含まれていること

---

## 7. デプロイ構成

### 7.1 Docker 構成

**Dockerfile**
- ベースイメージ: `nginx:alpine`
- `local_app/` ディレクトリを `/usr/share/nginx/html` にコピー
- `nginx/default.conf` をカスタム設定として配置

**docker-compose.yml（3 サービス）**

| サービス | 役割 | ポート公開 |
|---------|------|----------|
| `tana-app` | テスト・E2E 用アプリサーバー。ホストへポート公開しない | なし（内部ネットワーク `172.33.0.10`） |
| `tana-app-public` | ブラウザアクセス用アプリサーバー | `${TANA_PORT:-8088}:80` |
| `tana-test` | E2E テスト実行コンテナ（Puppeteer）。`shm_size: 1gb`・`/tmp` は tmpfs | なし（`tana-app` のヘルスチェック通過後に起動） |

**ネットワーク**
- ブリッジネットワーク `tana_net`（サブネット `172.33.0.0/24`）。`scripts/test.sh` は実行ごとにプロジェクト名（パスのハッシュ＋PID）とサブネット（`172.34.20〜219.0/24` から、使われていないものを予約して選ぶ）を変える。イメージ名は `TANA_IMAGE_PREFIX`（既定はプロジェクト名）で決め、test.sh は実行ごとに変えない
- テストコンテナとアプリコンテナは同一ネットワーク内で通信

**ヘルスチェック**: `tana-app` は `wget` で `http://127.0.0.1:80/` を取れるまで待つ（2秒間隔・10回）。`tana-test` は `depends_on` の `condition: service_healthy` で、配信が始まってから起動する。

**Dockerfile.test**: `tzdata` を入れる（タイムゾーンを変えたユニットテストのため）。`package-lock.json` も写し、`npm ci` で依存の版を固定する。

**本番配信**（Vercel）: `local_app/vercel.json` で、全パスにセキュリティヘッダー（7.2）を付け、`*.test.js`・`*.spec.js`・`e2e.helpers.js`・`test-fixtures/`（テストの素材。改修前の `sw.js` など）への要求を `redirects` で `/` へ送る。テスト類はそもそも `local_app/.vercelignore` で配信物から外してあり、転送は外し損ねたときの保険。

### 7.2 nginx 設定

| 設定 | 内容 |
|------|------|
| ドキュメントルート | `/usr/share/nginx/html` |
| JS/CSS キャッシュ | `Cache-Control: no-cache, must-revalidate`（開発中のブラウザキャッシュ問題を防止） |
| 文字エンコーディング | `charset utf-8` |
| セキュリティヘッダー | 下表の5つを `always` で付ける。`location` に `add_header` を書くと `server` の分を引き継がないので、JS/CSS の `location` にも同じ値を書く |
| テスト用ファイル | `*.test.js`・`*.spec.js`・`/e2e.helpers.js` は 404 |

**セキュリティヘッダー**（`local_app/vercel.json` と同じ値。E2E の SEC-004 が一致を確かめる）

| ヘッダー | 値 |
|---------|-----|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `X-Frame-Options` | `DENY` |
| `Permissions-Policy` | `camera=(self), microphone=(), geolocation=()` |

`style-src` は `'self'` だけ（2026-12-07 に `'unsafe-inline'` を外した）。HTML の `style` 属性・`<style>` 要素・JS で組み立てる `style="…"`・`setAttribute('style', …)` は使わず、`style.css`（アプリ）・`docs.css`（`scripts/md-to-html.py` が書き出す。manual・promotion・usecases_showcase）・`notify.css`（お知らせ）のクラスで書く。JS からの `el.style.xxx = …`（CSSOM）は CSP に当たらないので使ってよい。カメラの読み取りのため `media-src 'self' blob:`・`img-src 'self' data: blob:` は保つ

### 7.3 ビルドコマンド

| コマンド | 説明 |
|---------|------|
| `bash scripts/test.sh` | 全テスト（Service Worker の版と配信ファイルの一致 → テスト用イメージのビルド → America/Los_Angeles でのユニット → ユニット＋E2E）。段ごとに `TEST_TIMEOUT_SEC`（既定 900 秒）の期限 |
| `bash scripts/build.sh` | Docker イメージビルド＆コンテナ起動（ポート 8088） |
| `bash scripts/rebuild.sh` | 強制リビルド（キャッシュなし） |
| `bash scripts/generate_version.sh` | `sw.js` の `CACHE_NAME` を配信ファイルの中身の印にし、`version.js`（バージョン + ビルド日時）を生成。中身が変わっていなければ何も書き換えない。配信ファイルを変えたら同じコミットで実行する |
| `bash scripts/generate-icons.sh` | SVG から PNG アイコンを生成 |
| `bash scripts/build-docs.sh` | Markdown ドキュメントを HTML に変換 |

---

## 8. CSS 設計

### 8.1 CSS Custom Properties（デザイントークン）

```css
:root {
    --primary: #059669;         /* メインカラー（エメラルドグリーン） */
    --primary-dark: #047857;    /* メインカラー（暗） */
    --primary-hover: #047857;   /* ホバー時 */
    --primary-light: #34d399;   /* メインカラー（明） */
    --primary-bg: #ecfdf5;      /* メインカラー背景 */
    --secondary: #6b7280;       /* セカンダリカラー（グレー） */
    --danger: #dc2626;          /* 危険色（赤） */
    --danger-bg: #fef2f2;       /* 危険色背景 */
    --warning: #f59e0b;         /* 警告色（オレンジ） */
    --warning-bg: #fffbeb;      /* 警告色背景 */
    --success: #059669;         /* 成功色（緑） */
    --success-bg: #ecfdf5;      /* 成功色背景 */
    --text: #1f2937;            /* テキスト色 */
    --text-light: #6b7280;      /* テキスト色（薄） */
    --border: #e5e7eb;          /* ボーダー色 */
    --bg: #f9fafb;              /* 背景色 */
    --white: #ffffff;           /* 白 */
    --shadow: 0 1px 3px rgba(0,0,0,0.1);      /* 標準シャドウ */
    --shadow-lg: 0 4px 12px rgba(0,0,0,0.15);  /* 大シャドウ */
    --radius: 8px;              /* 標準角丸 */
    --radius-lg: 12px;          /* 大角丸 */
}
```

### 8.2 ボタンスタイル

| クラス | 用途 | 外観 |
|--------|------|------|
| `.primary-btn` | 主要アクション（保存、登録） | 緑背景、白文字 |
| `.secondary-btn` | 補助アクション（キャンセル、エクスポート） | 白背景、グレー枠 |
| `.danger-btn` | 危険なアクション（削除、全データ削除） | 赤背景、白文字 |
| `.text-btn` | テキストリンク風ボタン | 枠なし、テキストのみ |
| `.scan-btn` | バーコードスキャンボタン | フォーム上部に配置 |
| `.scan-fab` | フローティングアクションボタン | 画面右下に固定表示 |
| `.quick-action-btn` | クイックアクションボタン | カード型、横並び |

### 8.3 フォント

システムフォントスタックを使用。外部フォントの読み込みなし。

```css
font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto,
    'Helvetica Neue', Arial, sans-serif;
```

---

## 9. セキュリティ設計

### 9.1 XSS 対策

画面に描く値は、DB の値もインポートした値も信用しない。

| 対策 | 内容 |
|------|------|
| エスケープ | 文字列は `escapeHtml()`（`& < > " '` の5文字）を通してから HTML に入れる |
| 数値化 | 数として出す値は `num()`（有限の数でなければ 0）を通す。文字列を HTML に混ぜない |
| インラインのイベント属性の禁止 | `onclick` などを書かない。一覧の操作は `data-action`（`show-product` / `show-count-history` / `open-numpad` / `complete-count` / `cancel-count`）と `data-product-id` を、`document` の1つのクリック処理（`initActionDelegation`）で拾う |
| 写真 | `isSafePhotoDataUrl()`（`data:image/png\|jpeg\|webp\|gif;base64,…`、2MB 以下）を通った値だけを、`img.src` のプロパティで入れる。HTML 文字列に埋め込まない |
| 画面名 | タブ名・サブタブ名は許可リスト（`TAB_NAMES`・`SUB_TAB_NAMES`）にあるものだけ受け付ける |
| CSP | `script-src 'self'` でインラインのスクリプトを止める（7.2） |

### 9.2 データ保護

- すべてのデータはブラウザ内の IndexedDB に保存される（外部送信なし）
- エクスポートファイルはユーザーのローカルファイルシステムにダウンロードされる
- インポート時は全件・全項目を検証し、既知の項目だけを写して書く（3.4）。未知のキーや `__proto__` は取り込まない
- 読み取り → 確認 → 書き込みが要る操作（商品の保存、入出庫の保存、棚卸の開始・確定・完了・中止、インポート、全削除）は、1つの読み書きトランザクション（`runWriteTx`）の中で確かめてから書く。確かめた結果が不可なら取り消し、何も書かない
- 保存ボタンは `runExclusive` で処理中は押せなくし、連打で二重に書かない

### 9.3 写真データ

- カメラ撮影またはファイル選択で取得した画像を `<canvas>` で圧縮し、base64 文字列として IndexedDB に保存する
- MIME タイプが `image/` で始まらないファイルは受け付けない
- 外部サーバーへのアップロードは行わない

### 9.4 描画の順序

一覧の描画は、DB の読み込みを待つ間に次の描画が始まることがある。
一覧ごとに描画の世代（`beginRender`）を持ち、読み込みが終わった時点で自分が最新でなければ描画しない。
後から終わった古い描画の結果で、新しい条件の一覧を上書きしないためである。
`[hidden]` は CSS で `display: none !important` とし、`display` を指定した要素でも hidden なら表示しない。
