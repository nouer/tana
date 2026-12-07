# アルゴリズム・ロジック仕様書 — Tana 在庫管理

本ドキュメントは、Tana 在庫管理アプリで使用される全アルゴリズムの詳細仕様を記載する。
純粋計算関数は `local_app/tana.calc.js` に集約されており、DOM操作・IndexedDB操作を含まない。
UI側ユーティリティ（ID生成・写真圧縮）は `local_app/script.js` に定義されている。

---

## 1. 在庫計算アルゴリズム

### 1.0 数量の保存形式（符号つき）

取引の `quantity` は符号つきの整数で保存する。
在庫の計算はすべて、この符号をそのまま足し合わせる前提で組んである。

| 取引種別 | 保存する数量 | 例 |
|---------|------------|-----|
| `receive`（入庫） | 正 | `+20` |
| `use`（使用） | 負 | `-3` |
| `sell`（販売） | 負 | `-2` |
| `dispose`（廃棄） | 負 | `-1` |
| `adjust`（棚卸調整） | 正または負（0 は不可） | `+2` / `-1` |

入出庫フォームでは正の数を入力させ、使用・販売のときだけ保存の直前に符号を反転する（`OUTGOING_TYPES` に含まれる種別）。
符号が種別に合わない取引は、`validateTransaction` とインポート検証の両方で拒否する（5.3・5.4）。

---

### 1.1 現在庫計算 (`quantityOf` / `calculateCurrentStock` / `buildStockMap`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `transactions`: Array — 対象商品の取引履歴配列

**出力**:
- `number` — 現在の在庫数（負数もあり得る）

**アルゴリズム**:
```
FUNCTION quantityOf(tx)
    IF tx が falsy OR tx.transactionType が TRANSACTION_TYPES に含まれない THEN
        RETURN 0                 // 未知の種別は数えない
    END IF
    IF typeof tx.quantity === 'number' AND Number.isFinite(tx.quantity) THEN
        RETURN tx.quantity       // 符号つきの値をそのまま返す
    END IF
    RETURN 0                     // 文字列・NaN・Infinity は 0（文字列を連結しない）
END FUNCTION

FUNCTION calculateCurrentStock(transactions)
    IF transactions が配列でない OR 空配列 THEN
        RETURN 0
    END IF
    RETURN transactions の quantityOf(tx) の合計
END FUNCTION

FUNCTION buildStockMap(transactions)
    map = Object.create(null)    // プロトタイプを持たない辞書（productId が "__proto__" でも汚れない）
    FOR EACH tx IN transactions
        IF typeof tx.productId !== 'string' THEN CONTINUE
        map[tx.productId] = (map[tx.productId] OR 0) + quantityOf(tx)
    END FOR
    RETURN map
END FUNCTION
```

種別で加算・減算を切り替える処理は持たない。
減らす向きは保存時の符号で表しているので、合計を取るだけで在庫数になる。

**計算例**:

| # | 取引種別 | 保存された数量 | 計算式 | 累計 |
|---|---------|-------------|--------|------|
| 1 | receive | 20 | 0 + 20 | 20 |
| 2 | use | -3 | 20 + (-3) | 17 |
| 3 | sell | -2 | 17 + (-2) | 15 |
| 4 | adjust | -1 | 15 + (-1) | 14 |
| 5 | dispose | -1 | 14 + (-1) | 13 |

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `null` | 0 | 配列でない |
| `undefined` | 0 | 配列でない |
| `[]` | 0 | 空配列 |
| `[{transactionType: 'unknown', quantity: 5}]` | 0 | 未知の取引種別は数えない |
| `[{transactionType: 'receive', quantity: 'abc'}]` | 0 | 数でない数量は 0 |
| `[{transactionType: 'receive', quantity: 5}, {transactionType: 'use', quantity: '3'}]` | 5 | 文字列の `'3'` は数えない（`'5' + '3'` のような連結もしない） |
| `[{transactionType: 'use', quantity: -5}]` | -5 | 在庫は負にもなる |

---

### 1.2 ロット別在庫計算（FEFO）(`calculateLotBalances` / `calculateStockByLot` / `buildLotBalanceMap`)

**ファイル**: `local_app/tana.calc.js`

出庫はロットを指定しないことが多い。
そこで、出庫を「期限の早いロットから使った」とみなして割り当て（FEFO: First Expired, First Out）、ロットごとの残量を求める。
期限アラート（4.2）と使用期限レポート（9.3）は、この残量だけを見る。
使い切ったロットは残量 0 になるので、どちらにも出ない。

**入力**:
- `transactions`: Array — 1商品の取引履歴配列

**出力**:
- `Array<{lotNumber: string, expiryDate: string, quantity: number}>` — 残量が正のロットだけ（最初に積まれた順）。期限なし・ロット番号なしは空文字列

**アルゴリズム**:
```
FUNCTION calculateLotBalances(transactions)
    IF transactions が配列でない OR 空配列 THEN
        RETURN []
    END IF

    lots = []          // {lotNumber, expiryDate, quantity, seq}
    byKey = Map()      // キー: lotNumber + '\u0000' + expiryDate（Map なので "__proto__" でも安全）
    deficit = 0        // 在庫を超えて出庫した分（不足）

    // 1. 数量が 0 以外の取引を「日付 → createdAt → 元の並び順」で並べる
    ordered = transactions を quantityOf(tx) !== 0 で絞り、上の順で整列

    FOR EACH tx IN ordered
        q = quantityOf(tx)

        IF q > 0 THEN
            // 2. 正の取引は、まず不足を埋める
            fill = min(deficit, q)
            deficit -= fill
            q -= fill
            IF q === 0 THEN CONTINUE

            // 3. 残りをロットに積む。入庫は lotNumber＋期限のロット、正の調整は期限なしの「不明ロット」
            IF tx.transactionType === 'adjust' THEN
                lotNumber = '' ; expiryDate = ''
            ELSE
                lotNumber = tx.lotNumber が文字列なら その値、それ以外 ''
                expiryDate = tx.expiryDate が実在する日付なら その値、それ以外 ''
            END IF
            lot = byKey[lotNumber, expiryDate] が無ければ作って lots の末尾へ
            lot.quantity += q
        ELSE
            // 4. 出庫・負の調整は、残量が正のロットを FEFO の順に並べて減らす
            need = -q
            available = lots の quantity > 0 のものを compareLotFefo で整列
            IF tx.lotNumber が空でない文字列 THEN
                need = takeFromLots(available のうち lotNumber が一致するもの, need)   // 指定ロットから先に
            END IF
            need = takeFromLots(available, need)                                     // 残りは期限の早いロットから
            deficit += need                                                          // 足りない分は不足として持ち越す
        END IF
    END FOR

    RETURN lots の quantity > 0 のものを {lotNumber, expiryDate, quantity} にして返す
END FUNCTION

FUNCTION compareLotFefo(a, b)
    期限の早い順。期限なし（''）は最後。期限が同じなら先に積まれたロット（seq の小さい順）
END FUNCTION

FUNCTION takeFromLots(lots, need)
    lots を先頭から見て、min(lot.quantity, need) ずつ減らす。減らしきれなかった need を返す
END FUNCTION
```

不足を次の正の取引で先に埋めるため、ロットの残量の合計は常に `max(0, 在庫数)` と一致する。

`calculateStockByLot(transactions)` は `calculateLotBalances` をそのまま呼ぶ別名である。
`buildLotBalanceMap(transactions)` は取引を `productId` ごとに分け、商品ごとに `calculateLotBalances` を呼んで `{ productId: [ロット] }`（プロトタイプを持たない辞書）を返す。

**計算例1**（期限の早いロットから減る）:

| # | 日付 | 取引種別 | 数量 | ロット | 使用期限 |
|---|------|---------|------|-------|---------|
| 1 | 2026-01-01 | receive | 10 | B | 2027-06-01 |
| 2 | 2026-01-02 | receive | 10 | A | 2027-01-01 |
| 3 | 2026-01-03 | use | -12 | （指定なし） | - |

#3 の 12 は、期限の早い A から 10、残り 2 を B から減らす。

| ロット | 使用期限 | 残量 |
|-------|---------|------|
| B | 2027-06-01 | 8 |

（A は使い切ったので出力に含まれない）

**計算例2**（不足の持ち越し）:

| # | 日付 | 取引種別 | 数量 | ロット | 使用期限 |
|---|------|---------|------|-------|---------|
| 1 | 2026-01-01 | use | -3 | - | - |
| 2 | 2026-01-02 | receive | 5 | A | 2027-01-01 |

#1 の時点でロットが無いので不足 3 を持つ。
#2 の 5 はまず不足 3 を埋め、残り 2 を A に積む。
出力は `[{lotNumber: 'A', expiryDate: '2027-01-01', quantity: 2}]`、在庫数も 2 で一致する。

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `null` | `[]` | 配列でない |
| 後から入った期限の早いロット | 前の出庫には使われない | 日付順に処理する |
| ロット番号を指定した出庫 | 指定ロットから先に減る | 指定ロットで足りない分だけ FEFO で他から減らす |
| 期限なしのロットと期限ありのロットがある | 期限ありから減る | 期限なしは FEFO の最後 |
| 正の調整 | 期限なしの不明ロットに積む | 調整の取引にロット・期限を持たせない |
| 同じロット番号で期限が違う入庫 | 別のロット | キーは ロット番号＋期限 |
| ロット番号 `"__proto__"` | 通常のロットとして扱う | Map で引くのでプロトタイプを汚さない |
| 全ロットを使い切った | `[]` | 残量 0 のロットは返さない |

---

### 1.3 在庫金額計算 (`calculateStockValue`)

**ファイル**: `local_app/tana.calc.js`

在庫金額は、在庫数に入庫の加重平均単価を掛けて求める。

**入力**:
- `transactions`: Array — 対象商品の取引履歴配列

**出力**:
- `number` — 在庫金額（円。単価の小数は丸めない。浮動小数の誤差だけを有効数字15桁で落とす）

**アルゴリズム**:
```
FUNCTION calculateStockValue(transactions)
    IF transactions が配列でない OR 空配列 THEN
        RETURN 0
    END IF

    totalQty = calculateCurrentStock(transactions)   // 符号つきの合計
    IF totalQty <= 0 THEN
        RETURN 0
    END IF

    // 入庫（数量が正）だけから加重平均単価を出す
    totalCost = 0
    totalReceived = 0
    FOR EACH tx IN transactions
        IF tx.transactionType === 'receive' THEN
            qty = quantityOf(tx)
            unitCost = tx.unitCost が有限の数なら その値、それ以外 0
            IF qty > 0 THEN
                totalCost += qty * unitCost
                totalReceived += qty
            END IF
        END IF
    END FOR

    IF totalReceived === 0 THEN
        RETURN 0
    END IF

    // 円に四捨五入しない（単価 0.4 と 0.1 の商品が同じ 0 になり、在庫金額順で前後が決まらない）。
    // 3×0.1 = 0.30000000000000004 のような誤差だけを落とし、同じ金額は同じ値にする
    RETURN trimFloatNoise(totalQty * totalCost / totalReceived)   // Number(x.toPrecision(15))
END FUNCTION
```

**計算例**:

| # | 取引種別 | 保存された数量 | 仕入単価 | 小計コスト |
|---|---------|-------------|---------|-----------|
| 1 | receive | 10 | 800 | 8,000 |
| 2 | receive | 5 | 900 | 4,500 |
| 3 | use | -3 | - | - |

計算:
```
totalQty = 10 + 5 + (-3) = 12
totalCost = 8,000 + 4,500 = 12,500
totalReceived = 10 + 5 = 15
在庫金額 = 12 * 12,500 / 15 = 10,000
```

**エッジケース**:
| 入力状態 | 出力 | 理由 |
|---------|------|------|
| 空配列 | 0 | 初期チェックで return |
| 在庫数 <= 0 | 0 | `totalQty <= 0` で return |
| 入庫なし（use/adjust のみ） | 0 | `totalReceived === 0` で return |
| unitCost が未設定・null | 0 | 単価 0 として数える（入庫数には含める） |
| 単価が小数（1個 0.4・1個 0.1） | 0.4・0.1 | 丸めない。在庫金額順で 0.4 が先 |
| 3個 × 0.1 と 1個 × 0.3 | どちらも 0.3 | 誤差（0.30000000000000004）を落とし、同じ金額にする |

---

## 2. 期限管理アルゴリズム

### 2.1 期限ステータス判定 (`getExpiryStatus`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `expiryDate`: string|null — 使用期限（YYYY-MM-DD 形式）
- `alertDays`: number — アラート日数（期限前の警告対象日数。0 も有効）
- `refDate`: Date|string — 基準日（省略時は今日）

**出力**:
- `string` — `"ok"` | `"warning"` | `"expired"`

日数は、年月日から作った「日番号」の差で数える。
`new Date('YYYY-MM-DD')` は UTC の0時と解釈されるので、UTC より西のタイムゾーンでは前日になる。
時刻を含む Date どうしの差を 86400000 で割ると、夏時間の切り替えでも1日ずれる。
日番号を使うのは、この2つのずれを避けるためである。

**補助関数**:
```
FUNCTION parseDateOnly(str)
    str が /^(\d{4})-(\d{2})-(\d{2})$/ に合わない THEN RETURN null
    new Date(年, 月-1, 日) を地方時で作り、年月日が入力と一致しなければ null（2026-02-30 などは不可）
END FUNCTION

FUNCTION toDayNumber(value)
    value が Date なら 地方時の getFullYear / getMonth / getDate を取る（無効な Date は null）
    value が文字列なら "/" を "-" に直して parseDateOnly（失敗なら null）
    その年月日を UTC の0時として Date.UTC 相当の時刻を作り、86400000 で割った整数を返す
END FUNCTION

FUNCTION daysUntilExpiry(expiryDate, refDate)
    e = toDayNumber(expiryDate)
    r = toDayNumber(refDate 省略時は new Date())
    IF e または r が null THEN RETURN null
    RETURN e - r               // 当日は 0、過ぎたら負
END FUNCTION
```

**アルゴリズム**:
```
FUNCTION getExpiryStatus(expiryDate, alertDays, refDate)
    days = daysUntilExpiry(expiryDate, refDate)
    IF days === null THEN
        RETURN "ok"               // 期限なし・実在しない日付・基準日が不正
    END IF

    // 1. 期限切れ: 期限日 < 基準日（期限日の当日は期限切れではない）
    IF days < 0 THEN
        RETURN "expired"
    END IF

    // 2. 警告: 0 <= 残日数 <= アラート日数
    limit = Number(alertDays) が有限で正なら その値、それ以外 0
    IF days <= limit THEN
        RETURN "warning"
    END IF

    RETURN "ok"
END FUNCTION
```

**判定フロー図**:
```
期限なし・日付が不正? ──YES──> "ok"
        |
       NO
        |
残日数 < 0（期限日 < 基準日）? ──YES──> "expired"
        |
       NO
        |
残日数 <= アラート日数? ──YES──> "warning"
        |
       NO
        |
    "ok"
```

**境界値テーブル** (alertDays=30, ref=2026-03-01):

| expiryDate | 残日数 | 判定 | 理由 |
|-----------|-------|------|------|
| (空) | null | ok | 使用期限未設定 |
| "invalid" | null | ok | 日付として読めない |
| 2026-02-30 | null | ok | 実在しない日付 |
| 2026-02-28 | -1 | expired | 基準日より前 |
| 2026-03-01 | 0 | warning | 当日は expired ではない。0 <= 30 |
| 2026-03-15 | 14 | warning | 14 <= 30 |
| 2026-03-31 | 30 | warning | ちょうどアラート日数 |
| 2026-04-01 | 31 | ok | アラート日数を超える |

**alertDays=0 の場合** (ref=2026-03-01):

| expiryDate | 判定 | 理由 |
|-----------|------|------|
| 2026-02-28 | expired | 基準日より前 |
| 2026-03-01 | warning | 残日数 0 <= 0 |
| 2026-03-02 | ok | 残日数 1 > 0 |

**基準日が Date のとき**: 地方時の年月日だけを使う。
`new Date(2026, 2, 10, 23, 30)` を基準日にしても、期限 2026-03-10 の残日数は 0 で、判定は warning になる。

**アラート日数の決め方** (`resolveExpiryAlertDays(product, defaultDays)`):

呼び出し側（4.2・9.3）は、商品ごとに次の順で日数を決めてから `getExpiryStatus` に渡す。

| 順 | 値 | 採用する条件 |
|---|-----|------------|
| 1 | 商品の `expiryAlertDays` | 0〜3650 の整数（**0 も有効**） |
| 2 | 在庫設定の `expiryWarningDays` | 0〜3650 の整数 |
| 3 | `DEFAULT_EXPIRY_ALERT_DAYS` | 30 |

空文字列・`null`・真偽値・範囲外・整数でない値は「設定なし」として次の候補へ進む。
以前あった「残り30日以内を一律に `critical`（期限間近）とする」判定は廃止した。

---

### 2.2 期限切れアイテム抽出 (`getExpiringItems`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `stockByLot`: Array<{lotNumber, expiryDate, quantity, productId}> — ロット別在庫一覧
- `alertDays`: number — アラート日数
- `refDate`: Date|string — 基準日

**出力**:
- `Array<{lotNumber, expiryDate, quantity, status, productId}>` — warning または expired のアイテムのみ

**アルゴリズム**:
```
FUNCTION getExpiringItems(stockByLot, alertDays, refDate)
    IF stockByLot が配列でない OR 空配列 THEN
        RETURN []
    END IF

    result = []
    FOR EACH item IN stockByLot
        status = getExpiryStatus(item.expiryDate, alertDays, refDate)

        IF status === "warning" OR status === "expired" THEN
            result に追加:
                lotNumber:  item.lotNumber
                expiryDate: item.expiryDate
                quantity:   item.quantity
                status:     status
                productId:  item.productId
        END IF
    END FOR

    RETURN result
END FUNCTION
```

**計算例** (alertDays=30, refDate=2026-03-01):

入力:
| lotNumber | expiryDate | quantity | productId |
|-----------|-----------|----------|-----------|
| LOT-A | 2026-02-15 | 5 | P-0001 |
| LOT-B | 2026-03-20 | 10 | P-0001 |
| LOT-C | 2026-06-01 | 8 | P-0002 |
| LOT-D | (null) | 3 | P-0003 |

出力:
| lotNumber | expiryDate | quantity | status | productId |
|-----------|-----------|----------|--------|-----------|
| LOT-A | 2026-02-15 | 5 | expired | P-0001 |
| LOT-B | 2026-03-20 | 10 | warning | P-0001 |

（LOT-C は ok のため除外、LOT-D は期限未設定で ok のため除外）

---

### 2.3 期限日ソート (`sortByExpiry`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `items`: Array — expiryDate プロパティを持つオブジェクトの配列

**出力**:
- `Array` — 使用期限の昇順でソートされた新しい配列（元配列は変更しない）

**アルゴリズム**:
```
FUNCTION sortByExpiry(items)
    IF items が配列でない THEN
        RETURN []
    END IF

    // 元配列を変更しないよう slice() でコピー
    RETURN items.slice().sort(比較関数)

    比較関数(a, b):
        aDate = a.expiryDate OR null
        bDate = b.expiryDate OR null

        IF aDate === null AND bDate === null THEN RETURN 0   // 両方 null は同位
        IF aDate === null THEN RETURN 1                       // null は末尾へ
        IF bDate === null THEN RETURN -1                      // null は末尾へ
        IF aDate < bDate THEN RETURN -1                       // 昇順
        IF aDate > bDate THEN RETURN 1
        RETURN 0
END FUNCTION
```

**ソート例**:

入力:
| # | expiryDate |
|---|-----------|
| 1 | 2026-06-01 |
| 2 | (null) |
| 3 | 2026-03-15 |
| 4 | 2026-01-10 |
| 5 | (null) |

出力:
| # | expiryDate | 理由 |
|---|-----------|------|
| 4 | 2026-01-10 | 最も早い |
| 3 | 2026-03-15 | |
| 1 | 2026-06-01 | |
| 2 | (null) | null は末尾 |
| 5 | (null) | null は末尾 |

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `null` | `[]` | 配列でない |
| `[]` | `[]` | 空配列のソートは空配列 |
| 全要素が null | 入力順のまま | null 同士は同位（RETURN 0） |

---

## 3. 棚卸アルゴリズム

### 3.1 差異計算 (`calculateVariance`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `systemQty`: number — システム上の在庫数
- `actualQty`: number — 実棚数

**出力**:
- `number` — 差異（実棚数 - システム在庫数）

**アルゴリズム**:
```
FUNCTION calculateVariance(systemQty, actualQty)
    RETURN (Number(actualQty) OR 0) - (Number(systemQty) OR 0)
END FUNCTION
```

**計算例**:
| systemQty | actualQty | 差異 | 意味 |
|-----------|-----------|------|------|
| 10 | 12 | +2 | 実在庫がシステムより 2 多い |
| 10 | 10 | 0 | 差異なし |
| 10 | 7 | -3 | 実在庫がシステムより 3 少ない |
| 0 | 5 | +5 | システム上は 0 だが実在庫あり |
| null | null | 0 | 両方 null は 0 として計算 |

---

### 3.2 差異レポート生成 (`generateVarianceReport`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `countItems`: Array<{productId, productName, systemQuantity, actualQuantity}> — 棚卸項目一覧

**出力**:
```
{
    totalItems: number,           // 全商品数
    countedItems: number,         // 実棚カウント済み商品数
    discrepancies: number,        // 差異がある商品数
    totalVariancePositive: number, // プラス差異の合計
    totalVarianceNegative: number, // マイナス差異の合計
    items: Array<{productId, productName, systemQuantity, actualQuantity, variance}>
}
```

**アルゴリズム**:
```
FUNCTION generateVarianceReport(countItems)
    IF countItems が配列でない OR 空配列 THEN
        RETURN {
            totalItems: 0,
            countedItems: 0,
            discrepancies: 0,
            totalVariancePositive: 0,
            totalVarianceNegative: 0,
            items: []
        }
    END IF

    totalItems = countItems.length
    countedItems = 0
    discrepancies = 0
    totalVariancePositive = 0
    totalVarianceNegative = 0
    items = []

    FOR EACH item IN countItems
        variance = calculateVariance(item.systemQuantity, item.actualQuantity)

        // actualQuantity が null/undefined でなければカウント済み
        IF item.actualQuantity !== null AND item.actualQuantity !== undefined THEN
            countedItems++
        END IF

        // 差異がある場合
        IF variance !== 0 THEN
            discrepancies++
            IF variance > 0 THEN
                totalVariancePositive += variance
            ELSE
                totalVarianceNegative += variance
            END IF
        END IF

        items に追加:
            productId:   item.productId
            productName: item.productName
            systemQuantity: item.systemQuantity
            actualQuantity: item.actualQuantity
            variance:    variance
    END FOR

    RETURN {totalItems, countedItems, discrepancies,
            totalVariancePositive, totalVarianceNegative, items}
END FUNCTION
```

**計算例**:

入力:
| productId | productName | systemQuantity | actualQuantity |
|-----------|-----------|-----------|-----------|
| P-0001 | シャンプーA | 10 | 12 |
| P-0002 | トリートメントB | 5 | 5 |
| P-0003 | オイルC | 8 | 6 |
| P-0004 | クリームD | 3 | null |

出力:
```
{
    totalItems: 4,
    countedItems: 3,        // P-0004 は null なので未カウント
    discrepancies: 2,       // P-0001(+2), P-0003(-2)
    totalVariancePositive: 2,
    totalVarianceNegative: -2,
    items: [
        {productId: "P-0001", productName: "シャンプーA",       systemQuantity: 10, actualQuantity: 12,   variance: 2},
        {productId: "P-0002", productName: "トリートメントB",    systemQuantity: 5,  actualQuantity: 5,    variance: 0},
        {productId: "P-0003", productName: "オイルC",           systemQuantity: 8,  actualQuantity: 6,    variance: -2},
        {productId: "P-0004", productName: "クリームD",         systemQuantity: 3,  actualQuantity: null, variance: -3}
    ]
}
```

**注意**: `actualQuantity` が `null` の場合でも `calculateVariance` により `variance` は `0 - systemQuantity` として計算される。
ただし `countedItems` には含まれない（null/undefined チェック）。

---

### 3.3 調整トランザクション生成 (`buildAdjustmentTransactions`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `countItems`: Array<{productId, systemQuantity, actualQuantity}> — 棚卸項目一覧
- `countDate`: string — 棚卸実施日（YYYY-MM-DD 形式）

**出力**:
- `Array<{productId, transactionType, quantity, date, notes}>` — 調整トランザクション配列

**アルゴリズム**:
```
FUNCTION buildAdjustmentTransactions(countItems, countDate)
    IF countItems が配列でない OR 空配列 THEN
        RETURN []
    END IF

    result = []
    FOR EACH item IN countItems
        variance = calculateVariance(item.systemQuantity, item.actualQuantity)

        IF variance !== 0 THEN
            result に追加:
                productId:       item.productId
                transactionType: 'adjust'
                quantity:        variance       // 正=増加調整、負=減少調整
                date:            countDate
                notes:           '棚卸調整'
        END IF
    END FOR

    RETURN result
END FUNCTION
```

**計算例**:

入力 (countDate = "2026-03-05"):
| productId | systemQuantity | actualQuantity |
|-----------|-----------|-----------|
| P-0001 | 10 | 12 |
| P-0002 | 5 | 5 |
| P-0003 | 8 | 6 |

出力:
| productId | transactionType | quantity | date | notes |
|-----------|----------------|----------|------|-------|
| P-0001 | adjust | +2 | 2026-03-05 | 棚卸調整 |
| P-0003 | adjust | -2 | 2026-03-05 | 棚卸調整 |

（P-0002 は差異 0 のため生成されない）

**注意**: 画面の棚卸完了（3.4）はこの関数を呼ばない。
完了時点の在庫との差を、`countId` やロット・期限の空欄を含む保存形式の取引として、トランザクションの中で直接作る。
この関数は計算の単体検証用に残している。

---

### 3.4 棚卸完了処理（`completeCount` / `applyCountCompletion`）

**ファイル**: `local_app/script.js`

**概要**: 棚卸の完了は、読み直し・完了時点の在庫の計算・調整取引の追加・完了の記録を、`inventory_counts` と `stock_transactions` にまたがる1つの読み書きトランザクション（`runWriteTx`）で行う。
調整は、棚卸を始めた時点の在庫ではなく**完了した時点の在庫**との差で作る。
棚卸の最中に入庫・使用があっても、その分を調整で二重に数えないためである。

**アルゴリズム**:
```
FUNCTION completeCount()
    IF activeCountId が無い THEN RETURN
    runExclusive('complete-count'):              // 連打で2回走らせない
        IF NOT showConfirm('棚卸を完了しますか？…') THEN RETURN

        current = dbGet('inventory_counts', countId)
        IF current が無い OR current.status !== 'in_progress' THEN
            トースト「この棚卸は既に完了または中止されています」; 一覧を再描画; RETURN
        END IF

        uncounted = current.items のうち status !== 'counted' のもの
        autoFill = false
        IF uncounted.length > 0 THEN
            autoFill = showConfirm('未カウントの商品が N 件あります。\n現在の在庫数で棚卸しますか？')
            IF NOT autoFill THEN RETURN         // 完了処理全体を中止
        END IF

        runWriteTx(['inventory_counts', 'stock_transactions']):
            count = countStore.get(countId)      // トランザクションの中で読み直す
            IF count が無い OR count.status !== 'in_progress' THEN
                中止（別のタブで完了・中止済み。何も書かない）
            END IF
            all = txStore.getAll()
            applyCountCompletion(count, all, autoFill)
        activeCountId = null
        トースト「棚卸完了: N 品目中 M 品目一致、K 件調整」
    一覧を再描画
END FUNCTION

FUNCTION applyCountCompletion(count, transactions, autoFill)
    stockMap = buildStockMap(transactions)      // 完了時点の在庫
    now = 現在日時（ISO 8601）
    items = count.items を次のように置き換える:
        stockNow = stockMap[item.productId] OR 0
        counted = item.status === 'counted' AND actualQuantity が数
        IF NOT counted AND NOT autoFill THEN 中止
        systemQuantity = stockNow                // 完了時点の在庫に置き換える
        actualQuantity = counted ? item.actualQuantity : stockNow
        status = 'counted'
    adjustments = actualQuantity !== systemQuantity の品目ごとに
                  { id, productId, transactionType: 'adjust', quantity: actualQuantity - systemQuantity,
                    date: 今日（完了した日）, lotNumber: '', expiryDate: '',
                    notes: '棚卸調整 (ID: <count.id>)', countId: count.id, createdAt: now }
    completed = { ...count, items, status: 'completed', completedAt: now }
    // 書く前に、インポートと同じ規則で確かめる。通らなければ中止（何も書かない）
    problem = validateCountCompletion(completed, adjustments)
        // 同じ productId の品目が2つある / |systemQuantity| > MAX_STOCK なのに数えた実数（0〜999999）が無い /
        // 調整の数量が種別の上限を超え、上限超えの在庫を直す調整（isOverflowCorrection）でもない /
        // COUNT_SCHEMA・TRANSACTION_SCHEMA に合わない
    IF problem THEN 中止（problem をトーストに出す）
    adjustments を txStore.add
    countStore.put({ ...completed, varianceReport: buildVarianceReport(completed) })
END FUNCTION
```

在庫は ±`MAX_STOCK`（999999000）までに抑える。入出庫の記録は書き込みと同じトランザクションで在庫を読み直して確かめ、インポートは既存の取引と合わせた商品ごとの在庫を `findStockOverflow` で確かめて（同じ id の取引で商品が変わるときは、移動元の商品の在庫も確かめる）、超えれば全体を取り消す。そのため調整の数量は ±(`MAX_STOCK` + 999999) に、数えずに完了した品目の実数は ±`MAX_STOCK` に収まり、どちらもインポートで受け付ける範囲である。

古い版で入った記録で在庫がすでに ±`MAX_STOCK` を超えている商品は、棚卸で直す（T3）。棚卸は始められ、その品目は数えた実数（0〜999999）を入れたときだけ完了できる（今の在庫で埋めると上限を超えたまま残るので止める）。このときだけ、品目の `systemQuantity` と調整の数量が上限を超えてよい。

```
isStockOverflow(stock) = |stock| > MAX_STOCK
isOverflowCorrection(tx, item) =
    tx.transactionType === 'adjust' かつ item.productId === tx.productId
    かつ isStockOverflow(item.systemQuantity) かつ item が数えた実数（counted・0〜999999）を持つ
    かつ tx.quantity === item.actualQuantity - item.systemQuantity     // 結果の在庫は数えた実数＝範囲内
```

インポートも同じ規則で通す。`TRANSACTION_SCHEMA.quantity` と `COUNT_ITEM_SCHEMA.systemQuantity` の範囲は安全な整数にし、種別ごとの上限（`quantityLimit`）は `validateImportData` で見る。上限を超える調整は、`countId` がファイルの完了した棚卸を指し、その品目と `isOverflowCorrection` が成り立つときだけ受け付ける（そのため棚卸を取引より先に検証する）。完了した棚卸で、上限を超えた品目の実数が 0〜999999 でなければ拒否する。取り込み後の商品ごとの在庫が ±`MAX_STOCK` に収まることは、これまでどおり `findStockOverflow` で確かめる（直す調整を外したファイルは拒否される）。上限超えを直す調整は大きな数（安全な整数まで）を持てるので、取引の数量の絶対値の合計が `Number.MAX_SAFE_INTEGER` を超える取り込みは拒否する（`quantitySumExceedsSafe`。超えなければ、どの順で足しても在庫は同じ整数になる）。書き込む前には、既存と合わせた後の取引と棚卸で `quantitySumExceedsSafe` と `findUnjustifiedOverLimit` を見て、根拠の棚卸を上書きで壊す取り込み（直した棚卸だけを進行中に戻すなど）も拒否する。

同じ商品が2行ある古い進行中の棚卸（T4）は `findDuplicateCountItems(items)` で調べる。数（`status` と `actualQuantity`）が同じ行は最初の位置の1行にまとめ（足し合わせない）、違う行の組は `conflicts`（位置と、既定にする後ろの行）として返す。`resolveDuplicateCountItem(items, productId, index)` は選んだ行の数で最初の位置の1行にした新しい配列を返す。

調整の数量は完了時点の在庫との差なので、取引の日付も完了した日にする。棚卸の日の控えは `notes` と `countId`。
トランザクションの中で中止したときは、調整取引も完了の記録も書かれない。
別のタブで同じ棚卸を同時に完了しても、後から走った側は読み直しの時点で `status !== 'in_progress'` を見て止まるので、調整は1回だけ書かれる。

**動作例**（棚卸開始時から完了までに、クリームD に 2 の入庫があった場合）:

| 商品 | 開始時の理論在庫 | 完了時の在庫 | 入力した実数 | 完了後の systemQuantity | 完了後の actualQuantity | 調整 |
|------|----------------|------------|------------|----------------------|----------------------|------|
| シャンプーA | 10 | 10 | 12 | 10 | 12 | +2 |
| トリートメントB | 5 | 5 | 5 | 5 | 5 | なし |
| クリームD | 3 | 5 | 未カウント | 5 | 5 | なし |

未カウントのクリームD は、確認のうえ完了時点の在庫 5 で埋める。
開始時の理論在庫 3 で埋めると、途中の入庫 2 を打ち消す調整 -2 が入ってしまう。

**関連する排他制御**:

| 操作 | トランザクション内で確かめること | 確かめた結果が不可のとき |
|------|------------------------------|---------------------|
| 開始（`startNewCount`） | `status` 索引で `in_progress` の件数が 0 | 「進行中の棚卸があります」で中止 |
| テンキーの確定（`confirmNumpad`） | 棚卸が `in_progress` で、同じ位置の品目の `productId` が開いたときと同じ | 中止してテンキーを閉じ、一覧を再描画 |
| 中止（`cancelCount`） | 棚卸が `in_progress` | 「この棚卸は既に完了または中止されています」 |
| 完了（`completeCount`） | 上記のとおり | 何も書かない |

---

## 4. ダッシュボードアルゴリズム

### 4.0 最低在庫数と在庫の状態 (`resolveMinStock`・`isBelowMinStock`・`getStockStatus`)

**ファイル**: `local_app/tana.calc.js`

在庫不足の判定は、ダッシュボード・商品カード・商品詳細・在庫一覧レポートの4か所で同じ関数を使う。

**最低在庫数の決め方** (`resolveMinStock(product, threshold)`):

| 順 | 値 | 採用する条件 |
|---|-----|------------|
| 1 | 商品の `minStock` | 0〜999999 の整数（**0 も有効**） |
| 2 | 在庫設定の `lowStockThreshold` | 商品の `minStock` が未設定（`undefined`・`null`・空文字）で、閾値が 0〜999999 の整数 |
| 3 | 0 | 上のどれにも当たらない |

商品の `minStock` が未設定でなく壊れている（数でない・範囲外・真偽値）ときは、閾値に置き換えず 0 とする（改修前の `Number(minStock) || 0` と同じ）。

**判定**:
```
isBelowMinStock(stock, minStock) = stock < minStock          // 等しいときは足りている
getStockStatus(stock, minStock)  = stock <= 0 なら 'out'（欠品）
                                   isBelowMinStock なら 'low'（不足）
                                   それ以外 'normal'（正常）
```

| 在庫 | 最低在庫数 | getStockStatus | isBelowMinStock |
|-----|-----------|----------------|-----------------|
| 5 | 5 | normal | false |
| 4 | 5 | low | true |
| 0 | 5 | out | true |
| 0 | 0 | out | false |

### 4.1 低在庫アラート判定 (`getLowStockAlerts`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `products`: Array — 商品マスタ配列（各商品に `id`, `minStock` プロパティ）
- `stockMap`: Object — `{ productId: currentStock }` 形式の在庫マップ
- `threshold`: number（省略可） — 在庫設定の `lowStockThreshold`。最低在庫数を持たない商品に使う

**出力**:
- `Array` — 在庫が最小在庫数を下回る商品の配列

**アルゴリズム**:
```
FUNCTION getLowStockAlerts(products, stockMap, threshold)
    IF products が配列でない OR stockMap が falsy THEN
        RETURN []
    END IF

    RETURN products を以下の条件でフィルタ:
        currentStock = stockMap[product.id] が存在すれば その値、なければ 0
        minStock = resolveMinStock(product, threshold)
        条件: isBelowMinStock(currentStock, minStock)   // currentStock < minStock。欠品も含む
END FUNCTION
```

**計算例**:

入力:
| product.id | product.minStock | stockMap[id] | 判定 |
|-----------|-----------------|-------------|------|
| P-0001 | 5 | 3 | アラート（3 < 5） |
| P-0002 | 10 | 10 | 正常（10 < 10 → false） |
| P-0003 | 0 | 0 | 正常（0 < 0 → false） |
| P-0004 | 3 | (未定義) | アラート（0 < 3） |
| P-0005 | (未設定) | 5 | 閾値 0 なら正常（5 < 0 → false）、閾値 6 ならアラート（5 < 6） |

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `products=null` | `[]` | 配列でない |
| `stockMap=null` | `[]` | falsy |
| `product.minStock=undefined` | 閾値を使う（閾値が無い・壊れていれば 0） | `resolveMinStock` |
| `stockMap に product.id が存在しない` | currentStock=0 | `undefined !== undefined → false` で 0 |

---

### 4.2 期限アラート判定 (`getExpiryAlerts`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `stockByLotMap`: Object — `buildLotBalanceMap` の結果（`{ productId: [{lotNumber, expiryDate, quantity}] }`。FEFO で割り当てた後の残量）
- `products`: Array — 商品マスタ配列（各商品に `id`, `expiryAlertDays` プロパティ）
- `refDate`: Date|string — 基準日（省略時は今日）
- `defaultAlertDays`: number — 在庫設定の `expiryWarningDays`

**出力**:
- `Array<{lotNumber, expiryDate, quantity, status, daysUntil, productId}>` — warning または expired のロット一覧（`daysUntil` の昇順）

**アルゴリズム**:
```
FUNCTION getExpiryAlerts(stockByLotMap, products, refDate, defaultAlertDays)
    IF stockByLotMap が falsy OR products が配列でない THEN
        RETURN []
    END IF

    ref = refDate 省略時は new Date()
    result = []

    FOR EACH product IN products
        IF product.id が文字列でない OR stockByLotMap が product.id を自分のキーとして持たない THEN
            CONTINUE
        END IF
        lots = stockByLotMap[product.id]
        IF lots が配列でない THEN CONTINUE

        alertDays = resolveExpiryAlertDays(product, defaultAlertDays)   // 商品 → 在庫設定 → 30

        FOR EACH lot IN lots
            IF NOT (Number(lot.quantity) > 0) THEN CONTINUE              // 使い切ったロットは出さない
            status = getExpiryStatus(lot.expiryDate, alertDays, ref)
            IF status === "warning" OR status === "expired" THEN
                result に追加:
                    lotNumber, expiryDate, quantity, status,
                    daysUntil: daysUntilExpiry(lot.expiryDate, ref),
                    productId: product.id
            END IF
        END FOR
    END FOR

    RETURN result を daysUntil の昇順で並べたもの
END FUNCTION
```

**呼び出し側**（`loadDashboard`）:
- 取引は有効な商品（`isActive !== false`）のものだけを `buildLotBalanceMap` に渡す
- 商品は有効で `trackExpiry` が真のものだけを渡す
- `refDate` は `new Date()`、`defaultAlertDays` は在庫設定の期限アラート日数

**計算例** (基準日: 2026-03-05、在庫設定の expiryWarningDays: 30):

商品マスタ:
| product.id | expiryAlertDays | 使う日数 |
|-----------|----------------|---------|
| P-0001 | 30 | 30 |
| P-0002 | 60 | 60 |
| P-0003 | 0 | 0 |
| P-0004 | (未設定) | 30（在庫設定） |

ロット残量（FEFO の後）:
| productId | lotNumber | expiryDate | quantity |
|-----------|-----------|-----------|----------|
| P-0001 | LOT-A | 2026-03-01 | 5 |
| P-0001 | LOT-B | 2026-04-10 | 10 |
| P-0002 | LOT-C | 2026-04-20 | 3 |
| P-0003 | LOT-D | 2026-03-05 | 2 |
| P-0004 | LOT-E | 2026-03-20 | 4 |

出力:
| lotNumber | expiryDate | quantity | status | daysUntil | productId |
|-----------|-----------|----------|--------|-----------|-----------|
| LOT-A | 2026-03-01 | 5 | expired | -4 | P-0001 |
| LOT-D | 2026-03-05 | 2 | warning | 0 | P-0003 |
| LOT-E | 2026-03-20 | 4 | warning | 15 | P-0004 |
| LOT-C | 2026-04-20 | 3 | warning | 46 | P-0002 |

（LOT-B: 残日数 36 > 30 → ok。LOT-D: 期限当日なので expired ではなく warning。）

---

## 5. バリデーションアルゴリズム

### 5.1 JANコード検証 (`validateJanCode`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `code`: string|null — JANコード文字列

**出力**:
- `{valid: boolean}` — 検証結果

**アルゴリズム**:
```
FUNCTION validateJanCode(code)
    // 空・未設定は有効（任意フィールドのため）
    IF code が null OR undefined OR 空文字列 THEN
        RETURN {valid: true}
    END IF

    str = String(code)

    // 数字のみで構成されているか
    IF str が /^\d+$/ にマッチしない THEN
        RETURN {valid: false}
    END IF

    // 桁数チェック（8桁 or 13桁のみ有効）
    IF str.length !== 8 AND str.length !== 13 THEN
        RETURN {valid: false}
    END IF

    // --- JAN-13 チェックデジット検証 ---
    IF str.length === 13 THEN
        sum = 0
        FOR i = 0 TO 11
            digit = str[i] の数値
            IF i が偶数（0始まり: 位置1,3,5,7,9,11）THEN
                sum += digit * 1    // 奇数位置: 重み 1
            ELSE
                sum += digit * 3    // 偶数位置: 重み 3
            END IF
        END FOR
        checkDigit = (10 - (sum % 10)) % 10
        RETURN {valid: checkDigit === str[12] の数値}
    END IF

    // --- JAN-8 チェックデジット検証 ---
    IF str.length === 8 THEN
        sum = 0
        FOR i = 0 TO 6
            digit = str[i] の数値
            IF i が偶数（0始まり: 位置1,3,5,7）THEN
                sum += digit * 3    // 奇数位置: 重み 3
            ELSE
                sum += digit * 1    // 偶数位置: 重み 1
            END IF
        END FOR
        checkDigit = (10 - (sum % 10)) % 10
        RETURN {valid: checkDigit === str[7] の数値}
    END IF

    RETURN {valid: false}
END FUNCTION
```

**JAN-13 計算例** (コード: `4901234567894`):
```
位置(0始まり):  0  1  2  3  4  5  6  7  8  9  10 11 | 12
桁:            4  9  0  1  2  3  4  5  6  7  8  9  | 4
重み:          1  3  1  3  1  3  1  3  1  3  1  3
積:            4  27 0  3  2  9  4  15 6  21 8  27

sum = 4+27+0+3+2+9+4+15+6+21+8+27 = 126
checkDigit = (10 - (126 % 10)) % 10 = (10 - 6) % 10 = 4
str[12] = 4 → 一致 → valid: true
```

**JAN-8 計算例** (コード: `49123457`):
```
位置(0始まり):  0  1  2  3  4  5  6 | 7
桁:            4  9  1  2  3  4  5  | 7
重み:          3  1  3  1  3  1  3
積:            12 9  3  2  9  4  15

sum = 12+9+3+2+9+4+15 = 54
checkDigit = (10 - (54 % 10)) % 10 = (10 - 4) % 10 = 6
str[7] = 7 → 不一致 → valid: false
```

**重みの違いに関する注意**:
- JAN-13: 奇数位置(1,3,5...) → 重み1、偶数位置(2,4,6...) → 重み3
- JAN-8: 奇数位置(1,3,5,7) → 重み3、偶数位置(2,4,6) → 重み1
- コード上は 0 始まりインデックスのため `i % 2 === 0` の扱いが逆になる

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `null` | `{valid: true}` | 任意フィールドのため空は有効 |
| `""` | `{valid: true}` | 同上 |
| `"12345"` | `{valid: false}` | 桁数が 8 でも 13 でもない |
| `"ABCDEFGH"` | `{valid: false}` | 数字以外を含む |
| `"12345678901234"` | `{valid: false}` | 14桁は無効 |

---

### 5.2 商品バリデーション (`validateProduct`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `product`: Object — 商品データオブジェクト

**出力**:
- `{valid: boolean, errors: string[]}` — 検証結果とエラーメッセージ配列

**アルゴリズム**:
```
FUNCTION validateProduct(product)
    errors = []

    IF product が falsy THEN
        RETURN {valid: false, errors: ['商品データが空です']}
    END IF

    // --- 必須フィールド ---

    // 商品名: 必須、1〜100文字
    IF product.name が未設定 OR 非文字列 OR trim後に空 THEN
        errors に追加: '商品名は必須です'
    ELSE IF product.name.length > 100 THEN
        errors に追加: '商品名は100文字以内で入力してください'
    END IF

    // 商品コード: 任意、50文字以内
    IF productCode が空でない AND String(productCode).length > 50 THEN
        errors に追加: '商品コードは50文字以内で入力してください'
    END IF

    // カテゴリ: 必須、"consumable" or "retail"
    IF product.category !== 'consumable' AND product.category !== 'retail' THEN
        errors に追加: 'カテゴリは「consumable」または「retail」を指定してください'
    END IF

    // --- 任意フィールド（設定されている場合のみ検証）---

    // JANコード: 任意、設定されていれば validateJanCode で検証
    IF product.janCode が null/undefined/空文字列 でない THEN
        IF validateJanCode(product.janCode).valid === false THEN
            errors に追加: 'JANコードが不正です'
        END IF
    END IF

    // ふりがな: 任意、ひらがな・英数字・長音符・中黒・ハイフン・スペースのみ
    IF product.nameKana が null/undefined/空文字列 でない THEN
        IF nameKana が /^[\u3040-\u309F\u30FC\s0-9a-zA-Z\u30FB\-]+$/ にマッチしない THEN
            errors に追加: 'ふりがなに使用できない文字が含まれています'
        END IF
    END IF

    // 数値の項目: 空（null/undefined/空文字列）なら検証しない。真偽値は不可
    // 販売価格・原価: 有限の数で 0〜999999999（MAX_AMOUNT）
    IF defaultPrice が空でない AND NOT isNumInRange(defaultPrice, 0, 999999999) THEN
        errors に追加: '販売価格は0以上の数値を入力してください'
    END IF
    IF costPrice が空でない AND NOT isNumInRange(costPrice, 0, 999999999) THEN
        errors に追加: '原価は0以上の数値を入力してください'
    END IF

    // 最小在庫数: 整数で 0〜999999（MAX_QUANTITY）
    IF minStock が空でない AND NOT isIntInRange(minStock, 0, 999999) THEN
        errors に追加: '最小在庫数は0以上の数値を入力してください'
    END IF

    // 期限アラート日数: 整数で 0〜3650（MAX_EXPIRY_ALERT_DAYS）。0 も有効
    IF expiryAlertDays が空でない AND NOT isIntInRange(expiryAlertDays, 0, 3650) THEN
        errors に追加: '期限アラート日数は0以上の数値を入力してください'
    END IF

    RETURN {valid: errors.length === 0, errors: errors}
END FUNCTION
```

**バリデーションルール一覧**:

| フィールド | 必須/任意 | 型 | 制約 | エラーメッセージ |
|-----------|---------|-----|------|---------------|
| name | 必須 | string | 1〜100文字、空白のみ不可 | 商品名は必須です / 商品名は100文字以内で入力してください |
| category | 必須 | string | "consumable" or "retail" | カテゴリは「consumable」または「retail」を指定してください |
| janCode | 任意 | string | JAN-8 or JAN-13、チェックデジット検証 | JANコードが不正です |
| nameKana | 任意 | string | ひらがな・英数字・長音符(ー)・中黒(・)・ハイフン(-)・空白 | ふりがなに使用できない文字が含まれています |
| productCode | 任意 | string | <= 50文字 | 商品コードは50文字以内で入力してください |
| defaultPrice | 任意 | number | 有限、0〜999999999 | 販売価格は0以上の数値を入力してください |
| costPrice | 任意 | number | 有限、0〜999999999 | 原価は0以上の数値を入力してください |
| minStock | 任意 | number | 整数、0〜999999 | 最小在庫数は0以上の数値を入力してください |
| expiryAlertDays | 任意 | number | 整数、0〜3650（0 も有効） | 期限アラート日数は0以上の数値を入力してください |
| nameKana | 任意 | string | <= 100文字 | ふりがなは100文字以内で入力してください |
| unit / supplier / notes | 任意 | string | <= 20 / 100 / 1000 文字 | 単位は20文字以内で入力してください（ほかも同じ形） |

文字数の上限はインポートの `PRODUCT_SCHEMA` と同じにしてある（画面で保存できた商品は必ず取り込める）。

---

### 5.3 取引バリデーション (`validateTransaction`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `transaction`: Object — 取引データオブジェクト（保存形式。数量は符号つき）

**出力**:
- `{valid: boolean, errors: string[]}` — 検証結果とエラーメッセージ配列

**アルゴリズム**:
```
FUNCTION validateTransaction(transaction)
    errors = []

    IF transaction が falsy THEN
        RETURN {valid: false, errors: ['取引データが空です']}
    END IF

    // 商品ID: 必須、文字列
    IF transaction.productId が falsy OR 文字列でない THEN
        errors に追加: '商品IDは必須です'
    END IF

    // 取引種別: 必須、TRANSACTION_TYPES のいずれか
    typeOk = transactionType が ['receive', 'use', 'sell', 'adjust', 'dispose'] に含まれる
    IF NOT typeOk THEN
        errors に追加: '取引種別が不正です（receive, use, sell, adjust, dispose）'
    END IF

    // 数量: 必須、0以外の有限の数、安全な整数で |q| <= quantityLimit(種別)、符号が種別に合う
    //   quantityLimit: adjust は MAX_ADJUST_QUANTITY（MAX_STOCK + MAX_QUANTITY）、ほかは MAX_QUANTITY(999999)
    q = transaction.quantity
    IF q が null OR undefined THEN
        errors に追加: '数量は必須です'
    ELSE IF typeof q !== 'number' OR 有限でない OR q === 0 THEN
        errors に追加: '数量は0以外の数値を入力してください'
    ELSE IF NOT Number.isSafeInteger(q) OR |q| > quantityLimit(transactionType) THEN
        errors に追加: '数量は' + quantityLimit(transactionType) + '以下の整数で入力してください'
    ELSE IF typeOk AND NOT quantitySignMatches(transactionType, q) THEN
        errors に追加: '数量の符号が取引種別に合いません'
    END IF

    // 日付: 必須、YYYY-MM-DD 形式で実在する日付
    IF transaction.date が falsy THEN
        errors に追加: '日付は必須です'
    ELSE IF date が文字列でない OR /^\d{4}-\d{2}-\d{2}$/ に合わない THEN
        errors に追加: '日付はYYYY-MM-DD形式で入力してください'
    ELSE IF NOT isValidDateString(date) THEN
        errors に追加: '日付が存在しません'
    END IF

    // 使用期限: 任意、実在する日付
    IF expiryDate が空でない AND NOT isValidDateString(expiryDate) THEN
        errors に追加: '使用期限は実在する日付をYYYY-MM-DD形式で入力してください'
    END IF

    // ロット番号: 任意、50文字以内
    IF lotNumber が空でない AND String(lotNumber).length > 50 THEN
        errors に追加: 'ロット番号は50文字以内で入力してください'
    END IF

    // 単価: 任意、数（number 型）で 0〜999999999
    IF unitCost が空でない AND (typeof unitCost !== 'number' OR 範囲外) THEN
        errors に追加: '単価は0以上の数値を入力してください'
    END IF

    // 備考: 任意、1000文字以内
    IF notes が空でない AND String(notes).length > 1000 THEN
        errors に追加: '備考は1000文字以内で入力してください'
    END IF

    RETURN {valid: errors.length === 0, errors: errors}
END FUNCTION

FUNCTION quantitySignMatches(type, q)
    receive          → q > 0
    use/sell/dispose → q < 0
    adjust           → q !== 0
END FUNCTION
```

**バリデーションルール一覧**:

| フィールド | 必須/任意 | 型 | 制約 | エラーメッセージ |
|-----------|---------|-----|------|---------------|
| productId | 必須 | string | 非空 | 商品IDは必須です |
| transactionType | 必須 | string | receive/use/sell/adjust/dispose | 取引種別が不正です |
| quantity | 必須 | number | 0以外、安全な整数、\|q\| <= 999999、種別に合う符号 | 数量は必須です / 数量は0以外の数値を入力してください / 数量は999999以下の整数で入力してください / 数量の符号が取引種別に合いません |
| date | 必須 | string | YYYY-MM-DD で実在する日付 | 日付は必須です / 日付はYYYY-MM-DD形式で入力してください / 日付が存在しません |
| expiryDate | 任意 | string | 実在する日付 | 使用期限は実在する日付をYYYY-MM-DD形式で入力してください |
| lotNumber | 任意 | string | <= 50文字 | ロット番号は50文字以内で入力してください |
| unitCost | 任意 | number | 0〜999999999 | 単価は0以上の数値を入力してください |
| notes | 任意 | string | <= 1000文字 | 備考は1000文字以内で入力してください |

**符号の例**:

| transactionType | quantity | 結果 |
|----------------|----------|------|
| receive | 10 | 有効 |
| receive | -10 | 符号エラー |
| use / sell / dispose | -10 | 有効 |
| use / sell / dispose | 10 | 符号エラー |
| adjust | 10 / -10 | 有効 |
| 任意 | 1.5 | 整数エラー |
| 任意 | `'10'`（文字列） | 数値エラー |

`2026-13-45` や `2026-02-30` のように形式が合っても実在しない日付は「日付が存在しません」で拒否する。

---

### 5.4 インポートデータ検証 (`validateImportData` / `checkImportFileSize`)

**ファイル**: `local_app/tana.calc.js`

インポートは全件・全項目を検証し、通ったときだけ「検証済みの新しいデータ」を返す。
書き込みはこの戻り値だけを使い、ファイルから読んだオブジェクトは DB に入れない。

**入力**:
- `data`: Object — `JSON.parse` したインポートデータ
- `options.existingProductIds`: string[] — DB にある商品の id（取引の参照先の確認に使う）

**出力**:
- 失敗: `{valid: false, errors: string[]}`（エラーは先頭 5 件まで）
- 成功: `{valid: true, errors: [], counts: {products, stock_transactions, inventory_counts, settings}, data: {appName: 'tana', products, stock_transactions, inventory_counts, settings}}`

**上限**:

| 対象 | 上限 | 確かめる場所 |
|------|------|------------|
| ファイルの大きさ | 50MB（`IMPORT_MAX_FILE_BYTES`） | `checkImportFileSize(file.size)`。`file.text()` で読む前に呼ぶ |
| 商品 | 10000 件 | `IMPORT_MAX_COUNTS.products` |
| 取引 | 200000 件 | `IMPORT_MAX_COUNTS.stock_transactions` |
| 棚卸 | 1000 件 | `IMPORT_MAX_COUNTS.inventory_counts` |
| 棚卸1件の品目 | 10000 件 | `MAX_COUNT_ITEMS` |
| エラーの件数 | 5 件 | `IMPORT_MAX_ERRORS`。5 件たまったら以降の検証を打ち切る |

**アルゴリズム**:
```
FUNCTION validateImportData(data, options)
    IF data が null/undefined THEN RETURN {valid: false, errors: ['インポートデータが空です']}
    IF data がプレーンなオブジェクトでない THEN RETURN {valid: false, errors: ['データ形式が不正です']}

    IF data.appName !== 'tana' THEN エラー 'appNameが"tana"ではありません'
    FOR EACH key IN ['products', 'stock_transactions', 'inventory_counts']
        配列でなければ エラー '<key>が配列ではありません'
        上限を超えれば エラー '<key>が<上限>件を超えています'
    END FOR
    ここまでにエラーがあれば返す

    // 1. 商品: スキーマで照合し、既知の項目だけを新しいオブジェクトへ写す
    products = normalizeArray('products', PRODUCT_SCHEMA):
        要素がオブジェクトでない → エラー
        id が空 → 'products[i]にidがありません'
        項目ごとの照合でエラー → 'products[i].<項目>: <理由>'
        ファイル内で id が重複 → '…id: 同じファイルの中で重複しています'
        有効な商品（isActive !== false）どうしで productCode が重複 → '…productCode: 同じファイルの中で重複しています'

    // 2. 取引
    knownProductIds = products の id ∪ options.existingProductIds
    transactions = normalizeArray('stock_transactions', TRANSACTION_SCHEMA):
        id 重複・項目エラーは商品と同じ
        数量の符号が種別に合わない → '…quantity: 符号が取引種別に合いません'
        productId が knownProductIds に無い → '…productId: ファイルにも既存のデータにも無い商品を指しています'

    // 3. 棚卸
    counts = normalizeArray('inventory_counts', COUNT_SCHEMA):
        status が in_progress の2件目以降 → '…status: 進行中の棚卸は1件までです'
        in_progress の品目の productId が knownProductIds に無い → '…items[k].productId: ファイルにも既存のデータにも無い商品を指しています'
        （完了した棚卸は履歴なので、品目の商品が無くてもよい）

    // 4. 設定
    settings = normalizeImportSettings(data.settings)

    IF エラーがある THEN RETURN {valid: false, errors}
    RETURN {valid: true, errors: [], counts, data: {appName: 'tana', products, stock_transactions, inventory_counts, settings}}
END FUNCTION

FUNCTION normalizeBySchema(obj, schema)
    value = {}
    FOR EACH field IN schema のキー
        raw = obj が field を自分のキーとして持てば obj[field]、それ以外 undefined
        照合に通れば value[field] = 照合後の値（undefined なら入れない）
    END FOR
    // schema に無いキー（__proto__ や未知の項目）は value に写らない
END FUNCTION
```

**項目の照合規則**（`checkImportValue`）:

| 種類 | 規則 |
|------|------|
| id | 文字列で `/^[A-Za-z0-9_-]{1,64}$/` |
| 文字列 | 文字列で上限文字数以内。必須なら空白だけは不可 |
| 日付 | YYYY-MM-DD で実在する日付 |
| 日時 | `YYYY-MM-DDTHH:MM[:SS[.ffffff]][Z or ±HH:MM]` で `Date.parse` できる |
| 整数 | number 型の安全な整数で範囲内 |
| 数 | number 型の有限の数で範囲内 |
| 真偽値 | boolean 型 |
| 列挙 | 決められた値のいずれか |

任意の項目は `undefined`・`null`（文字列以外は空文字列も）を「値なし」として通す。

**スキーマ**:

| 対象 | 項目と規則 |
|------|----------|
| 商品 | `id`(id 必須)・`productCode`(50)・`name`(100 必須)・`nameKana`(100)・`janCode`(validateJanCode)・`category`(consumable/retail 必須)・`unit`(20)・`defaultPrice`/`costPrice`(数 0〜999999999)・`minStock`(整数 0〜999999)・`trackExpiry`(真偽値)・`expiryAlertDays`(整数 0〜3650)・`supplier`(100)・`notes`(1000)・`photo`(isSafePhotoDataUrl)・`isActive`(真偽値)・`createdAt`/`updatedAt`(日時) |
| 取引 | `id`(id 必須)・`productId`(id 必須)・`transactionType`(5種別 必須)・`quantity`(整数 -999999〜999999 必須)・`date`(日付 必須)・`lotNumber`(50)・`expiryDate`(日付)・`unitCost`(数 0〜999999999)・`notes`(1000)・`countId`(id 任意)・`createdAt`(日時) |
| 棚卸 | `id`(id 必須)・`countDate`(日付 必須)・`status`(in_progress/completed 必須)・`items`(配列、10000件まで)・`createdAt`/`completedAt`(日時) |
| 棚卸の品目 | `productId`(id 必須)・`productName`(100)・`productCode`(50)・`photo`・`unit`(20)・`systemQuantity`(整数 ±999999000)・`actualQuantity`(整数 0〜999999、無ければ null)・`status`(uncounted/counted) |

`varianceReport` はスキーマに無いので取り込まない。完了した棚卸は書き込み時に作り直す（`writeImportTx`）。

**設定の照合**（`normalizeImportSettings`）:

設定の形式は、オブジェクト（`{キー: 値}`）と旧形式の配列（`[{id, value}]`）のどちらでもよい。

| キー | 照合 |
|------|------|
| `business_info` | `businessName`/`contactName`(200)・`zipCode`(20)・`address`(300)・`phone`(50) |
| `clinic_info`（旧形式） | `clinicName`/`ownerName`(200)・`zipCode`(20)・`address`(300)・`phone`(50) |
| `inventory_settings` | `lowStockThreshold`(整数 0〜999999)・`expiryWarningDays`(整数 0〜3650)・`scanSoundEnabled`(真偽値)・`defaultTransactionType`(receive/use/sell) |
| `notification_enabled` | 真偽値 |
| 上記以外（`last_export_time`・`notification_hash`・`app_initialized`・`__proto__` など） | 読み飛ばす（エラーにもしない） |

決まったキーの値が形に合わないときはエラーにする。

**書き込み時の再確認**（`writeImportTx`、`script.js`）:

検証から書き込みまでの間に確認ダイアログが入るので、DB の状態は変わりうる。
そこで書き込みは4ストアにまたがる1トランザクションで行い、その中で既存の商品と棚卸を読み直して次を確かめる。

| 確かめること | 不可のとき |
|------------|----------|
| 取引の `productId` が、書き込む商品か既存の商品にある | 取り消して何も書かない |
| 進行中の棚卸が、既存（ファイルで上書きされないもの）とファイルの合計で1件以下 | 取り消して何も書かない |
| 取り込む進行中の棚卸の品目の `productId` が、書き込む商品か既存の商品にある | 取り消して何も書かない |
| 既存の有効な商品（ファイルで上書きされないもの）と商品コードが重なる、ファイルの有効な商品 | 既存とファイルの全コードの P-NNNN 最大値＋1 から順に振り直す（P-9999 を超えるなら取り消す） |

振り直した件数と先頭3件の「旧→新」は、完了のトーストに出す。振り直した商品を指す棚卸の品目（`items[].productCode`）も、商品 id で突き合わせて新しいコードで書く。
同じ id のデータは上書き（`put`）で、完了した棚卸は `buildVarianceReport` で `varianceReport` を作り直してから書く。

---

### 5.5 画面の入力の変換 (`parseQuantityInput` / `parseAmountInput`)

**ファイル**: `local_app/tana.calc.js`

入出庫フォームとテンキーの文字列を、丸めずに整数へ変換する。

```
FUNCTION parseQuantityInput(str, opts)
    t = String(str OR '').trim()
    IF t が /^\d+$/ に合わない THEN エラー '数量は1以上の整数で入力してください'（allowZero なら 0以上）
    n = Number(t)
    IF n が安全な整数でない OR n > 999999 THEN エラー '数量は999999以下で入力してください'
    IF n === 0 AND NOT opts.allowZero THEN エラー '数量は1以上の整数で入力してください'
    RETURN {value: n}
END FUNCTION

FUNCTION parseAmountInput(str)   // 入庫の仕入単価。商品の価格と同じ規則（取り込みの unitCost が F.num(0, 999999999)）
    RETURN parsePriceInput(str, '仕入単価')
END FUNCTION
```

商品の価格（販売価格・仕入価格）は、取り込み（`PRODUCT_SCHEMA` の `F.num(0, 999999999)`）と同じ規則で読む。
取り込みが小数の桁を制限していないので、画面も制限しない（取り込んだ値・復元した値を開いて、そのまま保存し直せるように）。

```
FUNCTION parsePriceInput(str, label)
    t = String(str OR '').trim()
    IF t === '' THEN RETURN {value: null}          // 呼び出し側（readPriceField）が 0 にする
    IF t が /^\d+(\.\d+)?$/ に合わない OR Number(t) が有限でない OR Number(t) > 999999999
        THEN エラー label + 'は0〜999999999の数（小数も可）で入力してください'
    RETURN {value: Number(t)}
END FUNCTION

FUNCTION formatPlainNumber(n)   // 欄へ入れる文字列。String(n) が指数表記（1e-7）のときだけ桁を並べ直す
FUNCTION formatAmount(n)        // 3桁区切り。小数は丸めない（formatCurrency と商品詳細の価格が使う）
```

| 入力 | parseQuantityInput | 理由 |
|------|-------------------|------|
| `"5"` | 5 | |
| `"1.9"` | エラー | 小数点を含む（1 に丸めない） |
| `"1e3"` | エラー | 指数表記（1000 にしない） |
| `"9999999"` | エラー | 上限超過 |
| `"-1"` / `""` | エラー | 数字以外・空 |
| `"0"` | エラー（allowZero なら 0） | テンキーだけ 0 を許す |

---

### 5.6 写真・在庫設定の正規化 (`isSafePhotoDataUrl` / `normalizeInventorySettings`)

**ファイル**: `local_app/tana.calc.js`

```
FUNCTION isSafePhotoDataUrl(photo)
    RETURN photo が文字列
       AND photo.length <= 2 * 1024 * 1024
       AND photo が /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/ に合う
END FUNCTION
```

外部 URL・SVG・引用符を含む文字列は通らない。
画面は、この関数を通った写真だけを `img.src` のプロパティで入れる。

```
FUNCTION normalizeInventorySettings(raw)
    s = raw がプレーンなオブジェクトなら raw、それ以外 {}
    RETURN {
        lowStockThreshold:      0〜999999 の整数なら その値、それ以外 0
        expiryWarningDays:      0〜3650 の整数なら その値、それ以外 30
        scanSoundEnabled:       s.scanSoundEnabled !== false
        defaultTransactionType: receive/use/sell のいずれかなら その値、それ以外 'receive'
    }
END FUNCTION
```

壊れた設定が保存されていても、入出庫の画面や期限の判定がその値で壊れないようにするための関数である。

---

## 6. コード生成アルゴリズム

### 6.1 商品コード生成 (`generateProductCode`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `existingCodes`: Array<string> — 既存の商品コード配列（例: `["P-0001", "P-0003"]`）

**出力**:
- `string` — 新しい商品コード（例: `"P-0004"`）
- 上限超過時は `Error` をスロー

**アルゴリズム**:
```
FUNCTION generateProductCode(existingCodes)
    // 既存コードから最大番号を1回の走査で求める（配列でなければ 0 のまま）
    maxNum = 0
    FOR EACH code IN existingCodes
        match = code が文字列なら /^P-(\d{4})$/ でマッチ（文字列以外は数えない）
        IF match が成功 THEN
            num = match[1] の数値
            IF num > maxNum THEN
                maxNum = num
            END IF
        END IF
    END FOR

    // 次番号を計算
    next = maxNum + 1

    // 上限チェック
    IF next > 9999 THEN
        THROW Error('商品コードが上限（P-9999）に達しました')
    END IF

    // 4桁ゼロ埋め
    padded = String(next)
    WHILE padded.length < 4
        padded = '0' + padded
    END WHILE

    RETURN "P-" + padded
END FUNCTION
```

**計算例**:

| 既存コード | 最大番号 | 次番号 | 出力 |
|-----------|---------|-------|------|
| `[]` | 0 | 1 | P-0001 |
| `["P-0001"]` | 1 | 2 | P-0002 |
| `["P-0001", "P-0003"]` | 3 | 4 | P-0004 |
| `["P-0001", "ABC", "P-0010"]` | 10 | 11 | P-0011 |
| `["ABC", "DEF"]` | 0 | 1 | P-0001 |
| `["P-9999"]` | 9999 | 10000 | Error スロー |

**エッジケース**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `null` | `"P-0001"` | 配列でないので初番 |
| `["P-0001", "invalid"]` | `"P-0002"` | 正規表現にマッチしないコードは無視 |
| `["P-9999"]` | Error | 上限超過 |
| `["p-0001"]` | `"P-0001"` | 大文字小文字区別あり、`/^P-/` にマッチしない |
| `["P-0001", "P-00001", "P-1"]` | `"P-0002"` | 4桁ちょうどでない P- のコードも数えない |

**画面での使い方**（`openProductForm`）:
- 新規登録のフォームを開いたとき、削除済みを含む全商品のコードを渡して1回だけ求め、商品コード欄に入れる
- P-9999 を超えるときは欄を空のままにし、「商品コードが上限（P-9999）に達しました。商品コードを入力してください」とトーストで知らせる
- 以前の画面は `'P' + Date.now()` の下8桁を入れていたが、この関数の結果に改めた。欠番は埋めない
- インポートで商品コードが重なったときの振り直し（5.4）も、同じく P-NNNN の最大値＋1 から振る

---

## 7. フォーマットアルゴリズム

### 7.1 日付フォーマット (`formatDate` / `formatLocalDate`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `dateStr`: string|Date — `YYYY-MM-DD`、日時の文字列、または Date

**出力**:
- `string` — `"YYYY/MM/DD"` 形式の日付文字列、または `"---"`（無効な場合）

**アルゴリズム**:
```
FUNCTION formatDate(dateStr)
    IF dateStr が falsy THEN
        RETURN "---"
    END IF

    IF dateStr が Date THEN
        d = dateStr
    ELSE
        d = parseDateOnly(dateStr)                 // YYYY-MM-DD は地方時の0時として読む
        IF d が null AND dateStr が YYYY-MM-DD の形でない THEN
            d = new Date(dateStr)                  // 日時の文字列など
        END IF
    END IF
    IF d が null OR 無効な日付 THEN
        RETURN "---"
    END IF

    RETURN formatLocalDate(d) の "-" を "/" に置き換えたもの
END FUNCTION

FUNCTION formatLocalDate(date)
    地方時の getFullYear / getMonth+1 / getDate を "YYYY-MM-DD" にする（toISOString は UTC なので使わない）
END FUNCTION
```

`new Date('2026-01-01')` は UTC の0時と解釈され、UTC より西のタイムゾーンでは 2025/12/31 と表示される。
日付だけの文字列を `parseDateOnly` で地方時として読むのは、このずれを避けるためである。

**変換例**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `"2026-03-05"` | `"2026/03/05"` | 地方時の日付として読む（どのタイムゾーンでも同じ） |
| `"2026-12-25"` | `"2026/12/25"` | 正常変換 |
| `"2026-01-01T15:30:00"` | `"2026/01/01"` | 時刻部分は無視 |
| `"2026-02-30"` | `"---"` | 形は合うが実在しない日付 |
| `null` | `"---"` | falsy |
| `""` | `"---"` | falsy（空文字列） |
| `"invalid"` | `"---"` | Date パース失敗 |
| `undefined` | `"---"` | falsy |

---

### 7.2 通貨フォーマット (`formatCurrency`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `amount`: number — 金額

**出力**:
- `string` — `"¥"` プレフィックス付き、3桁カンマ区切りの金額文字列

**アルゴリズム**:
```
FUNCTION formatCurrency(amount)
    IF amount が null OR undefined OR NaN THEN
        RETURN "¥0"
    END IF

    num = Number(amount)

    // 絶対値を文字列に変換（formatAmount。指数表記にしない formatPlainNumber を使い、小数は丸めない。1e-7 → 0.0000001）
    parts = formatPlainNumber(|num|) を "." で分割
    // 整数部に 3桁ごとにカンマを挿入
    parts[0] に正規表現で 3桁区切りカンマを挿入
    formatted = parts を "." で結合

    // 負数の場合はマイナス符号を付加
    IF num < 0 THEN
        formatted = "-" + formatted
    END IF

    RETURN "¥" + formatted
END FUNCTION
```

**変換例**:
| 入力 | 出力 | 理由 |
|------|------|------|
| `1000` | `"¥1,000"` | 3桁区切り |
| `0` | `"¥0"` | ゼロ |
| `1234567` | `"¥1,234,567"` | 7桁 |
| `-500` | `"¥-500"` | 負数 |
| `99.5` | `"¥99.5"` | 小数あり |
| `null` | `"¥0"` | null は 0 扱い |
| `undefined` | `"¥0"` | undefined は 0 扱い |
| `NaN` | `"¥0"` | NaN は 0 扱い |

**注意**: `¥` は Unicode `\u00a5`（円記号）を使用。バックスラッシュ問題を回避している。

---

### 7.3 HTMLエスケープ (`escapeHtml`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `str`: any — エスケープ対象の値

**出力**:
- `string` — HTML特殊文字をエスケープした文字列

**アルゴリズム**:
```
FUNCTION escapeHtml(str)
    IF str が null OR undefined THEN
        RETURN ""        // 空文字列を返す（エラーにしない）
    END IF

    RETURN String(str) に対して以下の置換を順に適用:
        & → &amp;    // 最初に置換（他のエスケープ文字に & が含まれるため）
        < → &lt;
        > → &gt;
        " → &quot;
        ' → &#39;
END FUNCTION
```

**置換対象一覧**:
| 文字 | エスケープ後 | 理由 |
|------|------------|------|
| `&` | `&amp;` | HTML エンティティの開始文字 |
| `<` | `&lt;` | タグの開始 |
| `>` | `&gt;` | タグの終了 |
| `"` | `&quot;` | 属性値の区切り文字 |
| `'` | `&#39;` | 属性値の区切り文字（シングルクォート） |

**変換例**:
| 入力 | 出力 |
|------|------|
| `"<script>alert('XSS')</script>"` | `"&lt;script&gt;alert(&#39;XSS&#39;)&lt;/script&gt;"` |
| `'A & B "C"'` | `"A &amp; B &quot;C&quot;"` |
| `null` | `""` |
| `undefined` | `""` |
| `123` | `"123"` |
| `"通常テキスト"` | `"通常テキスト"` |

**重要**: `&` の置換は必ず最初に行う。後から置換すると `&lt;` が `&amp;lt;` に二重エスケープされてしまうため。

---

## 8. 検索・フィルターアルゴリズム

### 8.1 商品検索 (`searchProducts`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `products`: Array — 商品マスタ配列
- `query`: string — 検索文字列

**出力**:
- `Array` — 検索条件に一致する商品の配列

**アルゴリズム**:
```
FUNCTION searchProducts(products, query)
    IF products が配列でない THEN
        RETURN []
    END IF
    IF query が falsy OR trim 後に空文字列 THEN
        RETURN products       // 検索条件なしは全件返却
    END IF

    q = query.toLowerCase()   // 大文字小文字を区別しない

    RETURN products をフィルタ:
        name = (product.name OR '').toLowerCase()
        kana = (product.nameKana OR '').toLowerCase()
        jan  = (product.janCode OR '').toLowerCase()

        条件: name に q を含む
              OR kana に q を含む
              OR jan に q を含む
END FUNCTION
```

**検索対象フィールドと検索方式**:
| フィールド | 検索方式 | 大文字小文字 |
|-----------|---------|------------|
| name（商品名） | 部分一致（indexOf） | 区別しない |
| nameKana（ふりがな） | 部分一致（indexOf） | 区別しない |
| janCode（JANコード） | 部分一致（indexOf） | 区別しない |

**検索例**:

商品マスタ:
| name | nameKana | janCode |
|------|---------|---------|
| シャンプーA | しゃんぷー | 4901234567894 |
| トリートメントB | とりーとめんと | 4901234567900 |
| ヘアオイルC | へあおいる | - |

| 検索クエリ | 一致商品 | 理由 |
|-----------|---------|------|
| `"シャンプー"` | シャンプーA | name 部分一致 |
| `"しゃん"` | シャンプーA | nameKana 部分一致 |
| `"4901234567"` | シャンプーA, トリートメントB | janCode 部分一致 |
| `""` | 全商品 | 空文字列は全件返却 |
| `"存在しない"` | (なし) | 一致なし |

---

### 8.2 商品ソート (`sortProducts`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `products`: Array — 商品マスタ配列
- `field`: string — ソート対象フィールド名（`"name"`, `"stock"`, `"category"`, `"price"`）
- `direction`: string — ソート方向（`"asc"` or `"desc"`）

**出力**:
- `Array` — ソートされた新しい配列（元配列は変更しない）

**アルゴリズム**:
```
FUNCTION sortProducts(products, field, direction)
    IF products が配列でない THEN
        RETURN []
    END IF

    dir = (direction === 'desc') ? -1 : 1

    RETURN products.slice().sort(比較関数)

    比較関数(a, b):
        aVal = a[field]
        bVal = b[field]

        // "price" フィールドの場合は defaultPrice を使用
        IF field === 'price' THEN
            aVal = a.defaultPrice
            bVal = b.defaultPrice
        END IF

        // null/undefined は空文字列として扱う
        IF aVal が null OR undefined THEN aVal = ''
        IF bVal が null OR undefined THEN bVal = ''

        // 文字列の場合は localeCompare で比較（日本語対応）
        IF aVal が文字列型 THEN
            RETURN dir * aVal.localeCompare(bVal)
        END IF

        // 数値の場合は大小比較
        IF aVal < bVal THEN RETURN -1 * dir
        IF aVal > bVal THEN RETURN 1 * dir
        RETURN 0
END FUNCTION
```

**フィールドマッピング**:
| field 引数 | 実際のプロパティ | 型 | 比較方式 |
|-----------|---------------|-----|---------|
| `"name"` | `product.name` | string | localeCompare |
| `"category"` | `product.category` | string | localeCompare |
| `"stock"` | `product.stock` | number | 数値比較 |
| `"price"` | `product.defaultPrice` | number | 数値比較 |

**ソート例** (field="name", direction="asc"):

| 入力順 | name | ソート後の順 |
|--------|------|-----------|
| 1 | トリートメント | 2 |
| 2 | シャンプー | 1 |
| 3 | ヘアオイル | 3 |

---

### 8.3 カテゴリフィルター (`filterByCategory`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `products`: Array — 商品マスタ配列
- `category`: string — フィルタ対象カテゴリ

**出力**:
- `Array` — 指定カテゴリの商品のみの配列

**アルゴリズム**:
```
FUNCTION filterByCategory(products, category)
    IF products が配列でない THEN
        RETURN []
    END IF

    // カテゴリ未指定・空文字列・"all" の場合は全件返却
    IF category が falsy OR '' OR 'all' THEN
        RETURN products
    END IF

    RETURN products をフィルタ:
        条件: product.category === category
END FUNCTION
```

**フィルタ例**:
| category 引数 | 動作 |
|-------------|------|
| `"consumable"` | consumable のみ返却 |
| `"retail"` | retail のみ返却 |
| `"all"` | 全件返却 |
| `""` | 全件返却 |
| `null` | 全件返却 |
| `undefined` | 全件返却 |

---

## 9. レポート生成アルゴリズム

### 9.1 在庫一覧レポート (`buildStockSummaryReport`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `products`: Array — 商品マスタ配列
- `transactions`: Array — 全取引履歴配列

**出力**:
- `Array<{productId, productName, productCode, category, currentStock, minStock, unit, status, stockValue, hasUnitCost}>`
  - `status`: `'zero'`（在庫0以下）、`'low'`（在庫が最低在庫数より少ない）、`'normal'`
  - `minStock` は `resolveMinStock` で決めた値（商品に無ければ閾値）
  - `stockValue`: その商品の取引だけで求めた `calculateStockValue`（1.3）。在庫金額の列の表示と在庫金額順の並べ替えは、どちらもこの値を使う
  - `hasUnitCost`: `hasReceiveUnitCost`（9.1.1）。在庫金額の列で「単価なし」を出すかの判断に使う

**アルゴリズム**:
```
FUNCTION buildStockSummaryReport(products, transactions, threshold)
    IF products が配列でない THEN
        RETURN []
    END IF

    // transactions から stockMap を内部構築（1.1 の buildStockMap。符号つきの合計）
    stockMap = buildStockMap(transactions)
    // 取引を商品 id ごとに分ける（productId が文字列でない取引は捨てる）
    txByProduct = groupTransactionsByProduct(transactions)

    RETURN products.map:
        currentStock = stockMap[product.id] が存在すれば その値、なければ 0
        minStock = resolveMinStock(product, threshold)

        productId:    product.id
        productName:  product.name
        productCode:  product.productCode OR ''
        category:     product.category
        currentStock: currentStock
        minStock:     minStock
        unit:         product.unit OR ''
        status:       getStockStatus(currentStock, minStock) の 'out' を 'zero' と読み替える
                      （0 以下は 'zero'、currentStock < minStock なら 'low'、それ以外 'normal'）
        stockValue:   calculateStockValue(txByProduct[product.id] OR [])
        hasUnitCost:  hasReceiveUnitCost(txByProduct[product.id] OR [])
END FUNCTION
```

**出力例**:

入力:
- products: `[{id: "P-0001", name: "シャンプーA", productCode: "P-0001", category: "retail", unit: "本", minStock: 5}]`
- transactions: `[{productId: "P-0001", transactionType: "receive", quantity: 20}, {productId: "P-0001", transactionType: "use", quantity: -5}]`

出力:
```json
[{
    "productId": "P-0001",
    "productName": "シャンプーA",
    "productCode": "P-0001",
    "category": "retail",
    "currentStock": 15,
    "minStock": 5,
    "unit": "本",
    "status": "normal",
    "stockValue": 0,
    "hasUnitCost": false
}]
```

#### 9.1.1 在庫金額の列の文字 (`hasReceiveUnitCost`・`formatStockValue`)

`hasReceiveUnitCost(transactions)` は、数量が正の入庫に仕入単価が1件でも入っていれば true を返す。単価 0 は入れた単価として数え、空欄（`null`）・未設定・数でない値は数えない。

`formatStockValue(row)` は、`buildStockSummaryReport` の行から在庫金額の欄の文字を作る。

```
FUNCTION formatStockValue(row)
    IF NOT (row.currentStock > 0) THEN
        RETURN '0 円'                       // 在庫 0・マイナスは 0 円。マイナスの金額は出さない
    END IF
    IF NOT row.hasUnitCost THEN
        RETURN STOCK_VALUE_NO_COST_LABEL    // '単価なし'
    END IF
    RETURN formatAmount(row.stockValue) + ' 円'   // 3桁区切り・小数は丸めない（5.5）
END FUNCTION
```

| 行の状態 | 表示 | 並べ替えに使う値 |
|---------|------|----------------|
| 在庫 1200・加重平均単価 980 | `1,176,000 円` | 1176000 |
| 在庫 3・単価 0.1 | `0.3 円` | 0.3 |
| 在庫 -3（マイナス） | `0 円` | 0 |
| 在庫 4・単価を入れた入庫が無い | `単価なし` | 0 |
| 在庫 5・単価 0 で入庫 | `0 円` | 0 |

「単価なし」の商品は金額 0 として在庫金額順の下のほうに並ぶ。同じ金額どうしは元の並び（商品の保存順）のまま。
単価を入れた入庫と入れなかった入庫が混ざる商品は、入れなかった入庫を単価 0 として加重平均に含める（1.3 のエッジケースと同じ）。この場合は「単価なし」ではなく金額を出す。

---

### 9.2 入出庫履歴レポート (`buildTransactionReport`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `transactions`: Array — 全取引履歴配列
- `products`: Array — 商品マスタ配列（取引に商品名・商品コードを付与するために使用）
- `filters`: Object — フィルタ条件
  - `startDate` / `dateFrom`: string (YYYY-MM-DD) — 開始日（任意、両方指定時は `startDate` 優先）
  - `endDate` / `dateTo`: string (YYYY-MM-DD) — 終了日（任意、両方指定時は `endDate` 優先）
  - `productId`: string — 商品ID（任意）
  - `transactionType`: string — 取引種別（任意）

**出力**:
- `Array<{id, productId, productName, productCode, transactionType, quantity, date, lotNumber, expiryDate, notes}>` — フィルタ条件に一致し、商品情報で補完された取引の配列（日付降順→作成日時降順でソート）

**アルゴリズム**:
```
FUNCTION buildTransactionReport(transactions, products, filters)
    IF transactions が配列でない THEN
        RETURN []
    END IF

    // products から productMap を構築
    productMap = {}
    IF products が配列 THEN
        FOR EACH p IN products
            productMap[p.id] = p
        END FOR
    END IF

    filters = filters OR {}
    startDate = filters.startDate OR filters.dateFrom OR ''
    endDate = filters.endDate OR filters.dateTo OR ''

    filtered = transactions をフィルタ:
        // 各フィルタ条件は設定されている場合のみ適用
        IF filters.productId が設定済み AND tx.productId !== filters.productId THEN
            除外
        END IF
        IF filters.transactionType が設定済み AND tx.transactionType !== filters.transactionType THEN
            除外
        END IF
        IF startDate が設定済み AND tx.date < startDate THEN
            除外
        END IF
        IF endDate が設定済み AND tx.date > endDate THEN
            除外
        END IF
        上記いずれにも該当しなければ 採用

    // 日付降順→作成日時降順でソート
    filtered をソート: date DESC, createdAt DESC

    // 商品情報を付与して返却
    RETURN filtered.map:
        p = productMap[tx.productId]
        id:              tx.id
        productId:       tx.productId
        productName:     p が存在すれば p.name、なければ '(不明)'
        productCode:     p が存在すれば p.productCode OR ''、なければ ''
        transactionType: tx.transactionType
        quantity:        tx.quantity
        date:            tx.date
        lotNumber:       tx.lotNumber OR ''
        expiryDate:      tx.expiryDate OR ''
        notes:           tx.notes OR ''
END FUNCTION
```

**フィルタ組み合わせ例**:

| filters | 動作 |
|---------|------|
| `{productId: "P-0001"}` | P-0001 の取引のみ |
| `{startDate: "2026-01-01", endDate: "2026-03-31"}` | 1〜3月の取引のみ |
| `{dateFrom: "2026-01-01", dateTo: "2026-03-31"}` | 上と同等（エイリアス） |
| `{transactionType: "receive"}` | 入庫のみ |
| `{productId: "P-0001", transactionType: "use"}` | P-0001 の使用取引のみ |
| `null` | 全件返却 |
| `{}` | 全件返却（全フィルタが falsy） |

**注意**: 日付の比較は文字列比較（`<`, `>`）で行われる。YYYY-MM-DD 形式であれば文字列比較でも正しく動作する。

---

### 9.3 使用期限レポート (`buildExpiryReport`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `transactions`: Array — 全取引履歴配列
- `products`: Array — 商品マスタ配列（画面からは有効な商品だけを渡す）
- `refDate`: Date|string — 基準日（省略時は今日）
- `defaultAlertDays`: number — 在庫設定の `expiryWarningDays`

**出力**:
- `Array<{productId, productName, lotNumber, expiryDate, quantity, daysUntil, status}>`
  - `status`: `'expired'`（期限日 < 基準日）、`'warning'`（0 <= 残日数 <= アラート日数）、`'normal'`（それ以外）

**アルゴリズム**:
```
FUNCTION buildExpiryReport(transactions, products, refDate, defaultAlertDays)
    IF transactions が配列でない OR products が配列でない THEN
        RETURN []
    END IF
    ref = refDate 省略時は new Date()

    // trackExpiry が真の商品だけを対象にする（プロトタイプを持たない辞書）
    productMap = products のうち trackExpiry が真で id が文字列のもの

    // 対象商品の取引から、FEFO で割り当てた後のロット残量を求める
    lotMap = buildLotBalanceMap(transactions のうち productId が productMap にあるもの)

    rows = []
    FOR EACH (pid, lots) IN lotMap
        p = productMap[pid]
        alertDays = resolveExpiryAlertDays(p, defaultAlertDays)       // 商品 → 在庫設定 → 30
        FOR EACH lot IN lots                                           // 残量が正のロットだけが入っている
            IF lot.expiryDate が空 THEN CONTINUE                       // 期限なしのロットは載せない
            status = getExpiryStatus(lot.expiryDate, alertDays, ref)
            rows に追加:
                productId:   pid
                productName: p.name OR ''
                lotNumber:   lot.lotNumber
                expiryDate:  lot.expiryDate
                quantity:    lot.quantity
                daysUntil:   daysUntilExpiry(lot.expiryDate, ref)
                status:      status === 'ok' なら 'normal'、それ以外 status
        END FOR
    END FOR

    RETURN rows を daysUntil の昇順、同じなら productName の順で並べたもの
END FUNCTION
```

**計算例** (基準日: 2026-03-10、商品のアラート日数: 7):

| # | 日付 | 取引種別 | 数量 | ロット | 使用期限 |
|---|------|---------|------|-------|---------|
| 1 | 2026-01-01 | receive | 10 | L1 | 2026-03-15 |
| 2 | 2026-01-01 | receive | 5 | L2 | 2026-04-30 |
| 3 | 2026-01-02 | use | -10 | （指定なし） | - |

FEFO で #3 の 10 は L1 から減り、L1 は使い切る。

| lotNumber | expiryDate | quantity | daysUntil | status |
|-----------|-----------|----------|-----------|--------|
| L2 | 2026-04-30 | 5 | 51 | normal |

（L1 は残量 0 なので載らない。以前の版はロット番号ごとの数量の合計を見ていたので、ロットを指定しない使用では L1 が残り続けた。）

**注意**:
- `getExpiryAlerts` と異なり、`normal` のロットも含め、残量が正で期限のある全ロットを返す
- 固定30日の `critical`（期限間近）は廃止した。状態は `normal` / `warning` / `expired` の3つ
- 期限日の当日は `warning`（アラート日数 0 でも同じ）。`daysUntil` は 0
- 画面（`loadExpiryReport`）は行の `tr` に `expiry-row-<status>`、状態の表示に `expiry-<status>-badge` のクラスを付ける。バッジ用の `.expiry-*` を `tr` に付けると行が `inline-block` になって崩れるため、行とバッジでクラスを分けている

---

### 9.4 棚卸差異レポート (`buildVarianceReport`)

**ファイル**: `local_app/tana.calc.js`

**入力**:
- `inventoryCount`: Object — 棚卸データ
  - `countDate`: string — 棚卸日
  - `status`: string — 棚卸ステータス
  - `items`: Array<{productName, systemQuantity, actualQuantity}> — 棚卸項目

**出力**:
```
{
    countDate: string|null,
    status: string|null,
    items: Array<{productId, productName, systemQuantity, actualQuantity, variance}>,
    summary: {
        totalItems: number,
        countedItems: number,
        discrepancies: number,
        totalVariancePositive: number,
        totalVarianceNegative: number
    }
}
```

**アルゴリズム**:
```
FUNCTION buildVarianceReport(inventoryCount)
    IF inventoryCount が falsy THEN
        RETURN {countDate: null, status: null, items: [], summary: {}}
    END IF

    items = inventoryCount.items が配列なら そのまま、でなければ []
    report = generateVarianceReport(items)    // 3.2 のアルゴリズムを使用

    RETURN {
        countDate: inventoryCount.countDate OR null,
        status:    inventoryCount.status OR null,
        items:     report.items,
        summary: {
            totalItems:            report.totalItems,
            countedItems:          report.countedItems,
            discrepancies:         report.discrepancies,
            totalVariancePositive: report.totalVariancePositive,
            totalVarianceNegative: report.totalVarianceNegative
        }
    }
END FUNCTION
```

**計算例**:

入力:
```json
{
    "countDate": "2026-03-05",
    "status": "completed",
    "items": [
        {"productId": "P-0001", "productName": "シャンプーA", "systemQuantity": 10, "actualQuantity": 12},
        {"productId": "P-0002", "productName": "オイルB",     "systemQuantity": 5,  "actualQuantity": 5}
    ]
}
```

出力:
```json
{
    "countDate": "2026-03-05",
    "status": "completed",
    "items": [
        {"productId": "P-0001", "productName": "シャンプーA", "systemQuantity": 10, "actualQuantity": 12, "variance": 2},
        {"productId": "P-0002", "productName": "オイルB",     "systemQuantity": 5,  "actualQuantity": 5,  "variance": 0}
    ],
    "summary": {
        "totalItems": 2,
        "countedItems": 2,
        "discrepancies": 1,
        "totalVariancePositive": 2,
        "totalVarianceNegative": 0
    }
}
```

---

## 10. 写真圧縮アルゴリズム

**ファイル**: `local_app/script.js` — `handlePhotoInput()` 関数

**入力**:
- `event`: InputEvent — ファイル入力イベント（`<input type="file">` から発火）

**出力**:
- base64 データURL（JPEG形式）がプレビュー要素に設定される

**アルゴリズム**:
```
FUNCTION handlePhotoInput(event)
    file = event.target.files[0]
    IF file が存在しない THEN
        RETURN
    END IF
    IF file.type が image/ で始まらない THEN
        トースト「画像ファイルを選んでください」; RETURN
    END IF

    // 1. ファイルを FileReader で読み込み
    reader = new FileReader()
    reader.readAsDataURL(file)

    // 2. 読み込み完了時
    reader.onload:
        img = new Image()
        img.src = reader.result    // base64 データURL

        // 3. 画像読み込み完了時
        img.onload:
            // --- リサイズ計算 ---
            maxWidth = 400    // 最大幅（ピクセル）
            width = img.width
            height = img.height

            IF width > maxWidth THEN
                // アスペクト比を維持してリサイズ
                height = Math.round((height * maxWidth) / width)
                width = maxWidth
            END IF

            // --- Canvas で圧縮 ---
            canvas = document.createElement('canvas')
            canvas.width = width
            canvas.height = height
            ctx = canvas.getContext('2d')
            ctx.drawImage(img, 0, 0, width, height)

            // JPEG 品質 0.6 で圧縮
            compressed = canvas.toDataURL('image/jpeg', 0.6)

            // 4. プレビュー表示（setPhotoPreview）
            isSafePhotoDataUrl(compressed) が真なら preview.src に入れ、クリアボタンを表示
            偽なら写真なしとして扱う

        img.onerror:
            トースト「画像を読み込めませんでした」
END FUNCTION
```

**リサイズ計算例**:
| 元サイズ (W x H) | maxWidth | リサイズ後 (W x H) | 計算 |
|-----------------|----------|-------------------|------|
| 800 x 600 | 400 | 400 x 300 | height = round(600 * 400 / 800) = 300 |
| 1920 x 1080 | 400 | 400 x 225 | height = round(1080 * 400 / 1920) = 225 |
| 300 x 200 | 400 | 300 x 200 | リサイズ不要（width <= maxWidth） |
| 400 x 400 | 400 | 400 x 400 | リサイズ不要（width <= maxWidth） |
| 4000 x 3000 | 400 | 400 x 300 | height = round(3000 * 400 / 4000) = 300 |

**圧縮パラメータ**:
| パラメータ | 値 | 説明 |
|----------|-----|------|
| 最大幅 | 400px | これを超える画像は縮小 |
| 出力形式 | image/jpeg | JPEG 形式 |
| 品質 | 0.6 | 0.0〜1.0（1.0が最高品質） |
| 出力 | base64 データURL | `data:image/jpeg;base64,...` 形式 |

---

## 11. ID生成アルゴリズム

**ファイル**: `local_app/script.js` — `generateId()` 関数

**入力**:
- なし

**出力**:
- `string` — ユニークなID文字列

**アルゴリズム**:
```
FUNCTION generateId()
    part1 = Date.now().toString(36)           // 現在時刻（ミリ秒）を36進数に変換
    part2 = Math.random().toString(36).substr(2, 9)  // 乱数を36進数にし、先頭2文字を除いた9文字
    RETURN part1 + part2
END FUNCTION
```

**生成例**:
```
Date.now() = 1709654400000
part1 = (1709654400000).toString(36) = "m5x3k5xc"   // 8〜9文字
part2 = Math.random() → 0.7382... → "0.7382...".toString(36) → "0.q8f..." → substr(2,9) → "q8f..."  // 最大9文字

結果: "m5x3k5xcq8f..."   // 合計 17〜18文字程度
```

**特性**:
| 項目 | 値 |
|------|-----|
| 形式 | 36進数（0-9, a-z） |
| 長さ | 約 17〜18 文字（可変長） |
| 時系列性 | 前半部分がタイムスタンプのため、おおよそ時系列順 |
| 一意性保証 | ミリ秒精度 + 乱数による衝突回避（暗号学的保証はなし） |
| 用途 | 商品ID、取引ID、棚卸IDの生成 |

**注意**: `crypto.randomUUID()` は使用していない。タイムスタンプ + 乱数の組み合わせによる簡易的なID生成方式を採用している。

---

## 付録A: 関数一覧と依存関係

### tana.calc.js エクスポート関数一覧

| # | 関数名 | セクション | 依存する関数 |
|---|-------|----------|------------|
| 1 | `quantityOf` | 1.1 | なし |
| 2 | `calculateCurrentStock` | 1.1 | `quantityOf` |
| 3 | `buildStockMap` | 1.1 | `quantityOf` |
| 4 | `calculateLotBalances` | 1.2 | `quantityOf`, `isValidDateString` |
| 5 | `calculateStockByLot` | 1.2 | `calculateLotBalances` |
| 6 | `buildLotBalanceMap` | 1.2 | `calculateLotBalances` |
| 7 | `calculateStockValue` | 1.3 | `calculateCurrentStock`, `quantityOf` |
| 8 | `parseDateOnly` | 2.1 | なし |
| 9 | `isValidDateString` | 2.1 | `parseDateOnly` |
| 10 | `formatLocalDate` | 7.1 | なし |
| 11 | `daysUntilExpiry` | 2.1 | `toDayNumber`（非公開）→ `parseDateOnly` |
| 12 | `resolveExpiryAlertDays` | 2.1 | なし |
| 13 | `getExpiryStatus` | 2.1 | `daysUntilExpiry` |
| 14 | `getExpiringItems` | 2.2 | `getExpiryStatus` |
| 15 | `sortByExpiry` | 2.3 | なし |
| 16 | `calculateVariance` | 3.1 | なし |
| 17 | `generateVarianceReport` | 3.2 | `calculateVariance` |
| 18 | `buildAdjustmentTransactions` | 3.3 | `calculateVariance` |
| 19 | `getLowStockAlerts` | 4.1 | `resolveMinStock`, `isBelowMinStock` |
| 19a | `resolveMinStock` | 4.0 | なし |
| 19b | `isBelowMinStock` | 4.0 | なし |
| 19c | `getStockStatus` | 4.0 | `isBelowMinStock` |
| 20 | `getExpiryAlerts` | 4.2 | `resolveExpiryAlertDays`, `getExpiryStatus`, `daysUntilExpiry` |
| 21 | `validateJanCode` | 5.1 | なし |
| 22 | `validateProduct` | 5.2 | `validateJanCode` |
| 23 | `validateTransaction` | 5.3 | `quantitySignMatches`（非公開）, `isValidDateString` |
| 24 | `checkImportFileSize` | 5.4 | なし |
| 25 | `validateImportData` | 5.4 | `normalizeBySchema`・`normalizeImportSettings`（非公開）, `validateJanCode`, `isSafePhotoDataUrl`, `isValidDateString` |
| 26 | `parseQuantityInput` | 5.5 | なし |
| 27 | `parseAmountInput` | 5.5 | なし |
| 27a | `parsePriceInput` | 5.5 | なし |
| 27b | `formatPlainNumber`・`formatAmount` | 5.5 | なし |
| 28 | `isSafePhotoDataUrl` | 5.6 | なし |
| 29 | `normalizeInventorySettings` | 5.6 | なし |
| 30 | `generateProductCode` | 6.1 | なし |
| 31 | `formatDate` | 7.1 | `parseDateOnly`, `formatLocalDate` |
| 32 | `formatCurrency` | 7.2 | なし |
| 33 | `escapeHtml` | 7.3 | なし |
| 34 | `searchProducts` | 8.1 | なし |
| 35 | `sortProducts` | 8.2 | なし |
| 36 | `filterByCategory` | 8.3 | なし |
| 37 | `buildStockSummaryReport` | 9.1 | `buildStockMap`, `resolveMinStock`, `getStockStatus`, `calculateStockValue`, `hasReceiveUnitCost`, `groupTransactionsByProduct`（非公開） |
| 37a | `hasReceiveUnitCost` | 9.1.1 | `quantityOf` |
| 37b | `formatStockValue` | 9.1.1 | `formatAmount` |
| 38 | `buildTransactionReport` | 9.2 | なし |
| 39 | `buildExpiryReport` | 9.3 | `buildLotBalanceMap`, `resolveExpiryAlertDays`, `getExpiryStatus`, `daysUntilExpiry` |
| 40 | `buildVarianceReport` | 9.4 | `generateVarianceReport` → `calculateVariance` |
| 41 | `getCategoryLabel` | - | なし |

定数として `STOCK_VALUE_NO_COST_LABEL`（'単価なし'）・`TRANSACTION_TYPES`・`FORM_TRANSACTION_TYPES`・`OUTGOING_TYPES`・`MAX_QUANTITY`(999999)・`MAX_AMOUNT`(999999999)・`MAX_EXPIRY_ALERT_DAYS`(3650)・`DEFAULT_EXPIRY_ALERT_DAYS`(30)・`IMPORT_MAX_FILE_BYTES`(50MB)・`IMPORT_MAX_COUNTS` もエクスポートする。

### script.js ユーティリティ関数

| # | 関数名 | セクション | 依存する関数 |
|---|-------|----------|------------|
| 1 | `generateId` | 11 | なし |
| 2 | `handlePhotoInput` | 10 | `setPhotoPreview` → `isSafePhotoDataUrl` |
| 3 | `completeCount` / `applyCountCompletion` | 3.4 | `runWriteTx`, `buildStockMap`, `buildVarianceReport` |
| 4 | `writeImportTx` / `applyImport` | 5.4 | `runWriteTx`, `buildVarianceReport` |
| 5 | `runWriteTx` | - | なし（IndexedDB の読み書きトランザクションを1つ開き、`ctx.guard` / `ctx.abort` で確認と取り消しを行う） |
| 6 | `runExclusive` | - | なし（同じキーの操作を同時に1つだけ走らせ、処理中はボタンを無効にする） |
| 7 | `beginRender` | - | なし（一覧ごとの描画の世代。古い描画の結果で上書きしない） |

---

## 付録B: モジュールエクスポート

`tana.calc.js` は Node.js とブラウザの両環境に対応したエクスポートを行う。

```
IF typeof module !== 'undefined' AND module.exports THEN
    // Node.js 環境: module.exports にオブジェクトとしてエクスポート
    // テスト（npm test）で使用
    module.exports = { calculateCurrentStock, calculateStockByLot, ... }
ELSE
    // ブラウザ環境: window.TanaCalc にオブジェクトとしてエクスポート
    // script.js から TanaCalc.calculateCurrentStock() のように呼び出し
    window.TanaCalc = { calculateCurrentStock, calculateStockByLot, ... }
END IF
```

| 環境 | エクスポート先 | 呼び出し例 |
|------|-------------|-----------|
| Node.js | `module.exports` | `const calc = require('./tana.calc'); calc.calculateCurrentStock(...)` |
| ブラウザ | `window.TanaCalc` | `TanaCalc.calculateCurrentStock(...)` |
