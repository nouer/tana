/**
 * tana.calc.js - Pure calculation/utility functions for Tana inventory management app
 * No DOM operations, No IndexedDB operations
 */

// ============================================================
// 0. Constants / Date helpers
// ============================================================

/** 取引種別。保存する数量は符号付き（入庫は正、使用・販売・廃棄は負、調整は増減どちらも） */
var TRANSACTION_TYPES = ['receive', 'use', 'sell', 'adjust', 'dispose'];
var OUTGOING_TYPES = ['use', 'sell', 'dispose'];
/** 入出庫フォームで選べる種別（設定の「既定の取引種別」もこの中だけ） */
var FORM_TRANSACTION_TYPES = ['receive', 'use', 'sell'];
/** 1回の取引の数量の上限（棚卸の実数・最小在庫数も同じ） */
var MAX_QUANTITY = 999999;
/** 金額（単価・価格）の上限（円） */
var MAX_AMOUNT = 999999999;
/** 在庫（取引の合計）として扱える範囲。棚卸の品目の帳簿在庫・自動補完した実数はこの範囲に収まる */
var MAX_STOCK = MAX_QUANTITY * 1000;
/** 棚卸の調整1件の数量の上限。帳簿在庫（±MAX_STOCK）と数えた実数（0〜MAX_QUANTITY）の差まで */
var MAX_ADJUST_QUANTITY = MAX_STOCK + MAX_QUANTITY;
var MAX_EXPIRY_ALERT_DAYS = 3650;
var DEFAULT_EXPIRY_ALERT_DAYS = 30;

var DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * "YYYY-MM-DD" を実在する日付として解釈し、地方時の0時の Date を返す
 * （new Date('YYYY-MM-DD') は UTC と解釈され、西側のタイムゾーンで前日になるため使わない）
 * @param {*} str
 * @returns {Date|null}
 */
function parseDateOnly(str) {
    if (typeof str !== 'string') return null;
    var m = DATE_ONLY_RE.exec(str);
    if (!m) return null;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var date = new Date(y, mo - 1, d);
    date.setFullYear(y);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
}

/** "YYYY-MM-DD" 形式で実在する日付か */
function isValidDateString(str) {
    return parseDateOnly(str) !== null;
}

/** 地方時の年月日を "YYYY-MM-DD" にする（toISOString は UTC なので使わない） */
function formatLocalDate(date) {
    var d = date instanceof Date ? date : new Date();
    var month = String(d.getMonth() + 1);
    var day = String(d.getDate());
    if (month.length < 2) month = '0' + month;
    if (day.length < 2) day = '0' + day;
    var year = String(d.getFullYear());
    while (year.length < 4) year = '0' + year;
    return year + '-' + month + '-' + day;
}

/**
 * 日付を「1970-01-01 からの日数」にする。Date は地方時の年月日、文字列は "YYYY-MM-DD"（"YYYY/MM/DD" も可）。
 * 年月日だけを UTC で数えるので、タイムゾーンや夏時間で日数がずれない
 * @param {Date|string} value
 * @returns {number|null}
 */
function toDayNumber(value) {
    var y, m, d;
    if (value instanceof Date) {
        if (isNaN(value.getTime())) return null;
        y = value.getFullYear(); m = value.getMonth(); d = value.getDate();
    } else if (typeof value === 'string') {
        var parsed = parseDateOnly(value.replace(/\//g, '-'));
        if (!parsed) return null;
        y = parsed.getFullYear(); m = parsed.getMonth(); d = parsed.getDate();
    } else {
        return null;
    }
    var t = new Date(0);
    t.setUTCFullYear(y, m, d);
    t.setUTCHours(0, 0, 0, 0);
    return Math.round(t.getTime() / 86400000);
}

/**
 * 期限までの日数（期限日 − 基準日）。当日は 0、過ぎたら負
 * @param {string} expiryDate - YYYY-MM-DD
 * @param {Date|string} [refDate] - 省略時は今日
 * @returns {number|null} 期限が無い・実在しない日付なら null
 */
function daysUntilExpiry(expiryDate, refDate) {
    var e = toDayNumber(expiryDate);
    var r = toDayNumber(refDate === undefined ? new Date() : refDate);
    if (e === null || r === null) return null;
    return e - r;
}

/**
 * ロットのアラート日数を決める。商品の値（0 も有効）→ 全体設定 → 30
 * @param {object} product
 * @param {*} defaultDays - 在庫設定の expiryWarningDays
 * @returns {number}
 */
function resolveExpiryAlertDays(product, defaultDays) {
    var own = product ? product.expiryAlertDays : undefined;
    if (isAlertDays(own)) return Number(own);
    if (isAlertDays(defaultDays)) return Number(defaultDays);
    return DEFAULT_EXPIRY_ALERT_DAYS;
}

/**
 * 商品の最低在庫数を決める。商品の値（0 も有効）→ 在庫設定の在庫不足アラート閾値 → 0
 * 自前の値が壊れているとき（数でない・範囲外）は、これまでどおり 0 として扱う
 * @param {object} product
 * @param {*} threshold - 在庫設定の lowStockThreshold（自前の最低在庫数を持たない商品に使う）
 * @returns {number}
 */
function resolveMinStock(product, threshold) {
    var own = product ? product.minStock : undefined;
    if (!isBlank(own)) return isIntInRange(own, 0, MAX_QUANTITY) ? Number(own) : 0;
    if (!isBlank(threshold) && isIntInRange(threshold, 0, MAX_QUANTITY)) return Number(threshold);
    return 0;
}

/** 在庫が最低在庫数より少ないか（等しいときは足りている） */
function isBelowMinStock(stock, minStock) {
    return Number(stock) < Number(minStock);
}

/**
 * 在庫の状態。0 以下は欠品、最低在庫数より少なければ不足、それ以外は正常
 * @param {number} stock
 * @param {number} minStock - resolveMinStock で決めた値
 * @returns {'out'|'low'|'normal'}
 */
function getStockStatus(stock, minStock) {
    if (Number(stock) <= 0) return 'out';
    return isBelowMinStock(stock, minStock) ? 'low' : 'normal';
}

function isAlertDays(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return false;
    var n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= MAX_EXPIRY_ALERT_DAYS;
}

// ============================================================
// 1. Stock Calculation
// ============================================================

/** 取引の数量（数でなければ 0。文字列を連結しない） */
function quantityOf(tx) {
    if (!tx || TRANSACTION_TYPES.indexOf(tx.transactionType) === -1) return 0;
    var q = tx.quantity;
    return (typeof q === 'number' && Number.isFinite(q)) ? q : 0;
}

/**
 * 在庫数 = 符号付きの数量の合計（保存形式: 入庫 +、使用・販売・廃棄 −、調整 ±）
 * @param {Array} transactions
 * @returns {number}
 */
function calculateCurrentStock(transactions) {
    if (!Array.isArray(transactions) || transactions.length === 0) {
        return 0;
    }
    return transactions.reduce(function (sum, tx) {
        return sum + quantityOf(tx);
    }, 0);
}

/**
 * 商品ごとの在庫数 { productId: stock }（プロトタイプを持たない辞書）
 * @param {Array} transactions
 * @returns {object}
 */
function buildStockMap(transactions) {
    var map = Object.create(null);
    if (!Array.isArray(transactions)) return map;
    transactions.forEach(function (tx) {
        if (!tx || typeof tx.productId !== 'string') return;
        map[tx.productId] = (map[tx.productId] || 0) + quantityOf(tx);
    });
    return map;
}

function compareTransactionOrder(a, b) {
    var ad = String(a.tx.date || '');
    var bd = String(b.tx.date || '');
    if (ad !== bd) return ad < bd ? -1 : 1;
    var ac = String(a.tx.createdAt || '');
    var bc = String(b.tx.createdAt || '');
    if (ac !== bc) return ac < bc ? -1 : 1;
    return a.index - b.index;
}

/** FEFO の並び: 期限の近い順、期限なしは最後、同じなら先に入ったロット */
function compareLotFefo(a, b) {
    if (a.expiryDate !== b.expiryDate) {
        if (a.expiryDate === '') return 1;
        if (b.expiryDate === '') return -1;
        return a.expiryDate < b.expiryDate ? -1 : 1;
    }
    return a.seq - b.seq;
}

function takeFromLots(lots, need) {
    for (var i = 0; i < lots.length && need > 0; i++) {
        var take = Math.min(lots[i].quantity, need);
        lots[i].quantity -= take;
        need -= take;
    }
    return need;
}

/**
 * 1商品の取引からロットごとの残量を求める（FEFO: 期限の近い順の割り当て）
 * - 取引を日付→登録日時→並び順で処理する
 * - 入庫はロット（ロット番号＋期限）に足す。増の調整はロット不明（期限なし）に足す
 * - 使用・販売・廃棄・減の調整は、ロット番号の指定があればそのロットから、残りは期限の近いロットから減らす
 * - 在庫が足りない分は「不足」として持ち、次の入庫・増の調整で先に埋める（ロットの合計＝max(0, 在庫)）
 * @param {Array} transactions
 * @returns {Array} [{lotNumber, expiryDate, quantity}] 残量が正のロットだけ（最初に入った順）
 */
function calculateLotBalances(transactions) {
    if (!Array.isArray(transactions) || transactions.length === 0) return [];
    var lots = [];
    var byKey = new Map();
    var deficit = 0;
    var ordered = [];
    transactions.forEach(function (tx, index) {
        if (tx && quantityOf(tx) !== 0) ordered.push({ tx: tx, index: index });
    });
    ordered.sort(compareTransactionOrder);
    ordered.forEach(function (entry) {
        var tx = entry.tx;
        var q = quantityOf(tx);
        if (q > 0) {
            var fill = Math.min(deficit, q);
            deficit -= fill;
            q -= fill;
            if (q === 0) return;
            var isAdjust = tx.transactionType === 'adjust';
            var lotNumber = (!isAdjust && typeof tx.lotNumber === 'string') ? tx.lotNumber : '';
            var expiryDate = (!isAdjust && isValidDateString(tx.expiryDate)) ? tx.expiryDate : '';
            var key = lotNumber + '\u0000' + expiryDate;
            var lot = byKey.get(key);
            if (!lot) {
                lot = { lotNumber: lotNumber, expiryDate: expiryDate, quantity: 0, seq: lots.length };
                byKey.set(key, lot);
                lots.push(lot);
            }
            lot.quantity += q;
            return;
        }
        var need = -q;
        var available = lots.filter(function (l) { return l.quantity > 0; }).sort(compareLotFefo);
        if (typeof tx.lotNumber === 'string' && tx.lotNumber !== '') {
            var named = available.filter(function (l) { return l.lotNumber === tx.lotNumber; });
            need = takeFromLots(named, need);
        }
        need = takeFromLots(available, need);
        deficit += need;
    });
    return lots.filter(function (lot) { return lot.quantity > 0; }).map(function (lot) {
        return { lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity: lot.quantity };
    });
}

/**
 * ロット別の残量（FEFO で割り当てた後）。calculateLotBalances と同じ
 * @param {Array} transactions
 * @returns {Array}
 */
function calculateStockByLot(transactions) {
    return calculateLotBalances(transactions);
}

/**
 * 商品ごとのロット残量 { productId: [{lotNumber, expiryDate, quantity}] }
 * @param {Array} transactions
 * @returns {object}
 */
function buildLotBalanceMap(transactions) {
    var grouped = Object.create(null);
    if (Array.isArray(transactions)) {
        transactions.forEach(function (tx) {
            if (!tx || typeof tx.productId !== 'string') return;
            (grouped[tx.productId] = grouped[tx.productId] || []).push(tx);
        });
    }
    var map = Object.create(null);
    Object.keys(grouped).forEach(function (pid) {
        map[pid] = calculateLotBalances(grouped[pid]);
    });
    return map;
}

/**
 * 在庫金額 = 在庫数 × 入庫の加重平均単価（在庫0以下なら 0）
 * @param {Array} transactions
 * @returns {number}
 */
function calculateStockValue(transactions) {
    if (!Array.isArray(transactions) || transactions.length === 0) {
        return 0;
    }
    var totalQty = calculateCurrentStock(transactions);
    if (totalQty <= 0) {
        return 0;
    }
    var totalCost = 0;
    var totalReceived = 0;
    transactions.forEach(function (tx) {
        if (tx && tx.transactionType === 'receive') {
            var qty = quantityOf(tx);
            var unitCost = (typeof tx.unitCost === 'number' && Number.isFinite(tx.unitCost)) ? tx.unitCost : 0;
            if (qty > 0) {
                totalCost += qty * unitCost;
                totalReceived += qty;
            }
        }
    });
    if (totalReceived === 0) {
        return 0;
    }
    // 単価は小数も入る（取り込み・入庫の画面と同じ規則）ので、円に四捨五入しない（並べ替えで 0.4 と 0.1 が同じにならない）。
    // 浮動小数の誤差（3×0.1 = 0.30000000000000004）だけを落とし、同じ金額は同じ値にする
    return trimFloatNoise(totalQty * totalCost / totalReceived);
}

/** 浮動小数の計算の誤差を落とす（有効数字15桁に揃える。double が正しく持てる桁の範囲） */
var FLOAT_NOISE_DIGITS = 15;
function trimFloatNoise(n) {
    return Number.isFinite(n) ? Number(n.toPrecision(FLOAT_NOISE_DIGITS)) : 0;
}

// ============================================================
// 2. Expiry Management
// ============================================================

/**
 * 期限の状態 "ok" | "warning" | "expired"
 * - expired: 期限日 < 基準日（当日は期限切れではない）
 * - warning: 基準日 <= 期限日 <= 基準日 + アラート日数
 * 年月日だけを比べる（タイムゾーンで1日ずれない）
 * @param {string|null} expiryDate - YYYY-MM-DD
 * @param {number} alertDays
 * @param {Date|string} refDate - 基準日（省略時は今日）
 * @returns {string}
 */
function getExpiryStatus(expiryDate, alertDays, refDate) {
    var days = daysUntilExpiry(expiryDate, refDate);
    if (days === null) {
        return 'ok';
    }
    if (days < 0) {
        return 'expired';
    }
    var n = Number(alertDays);
    var limit = Number.isFinite(n) && n > 0 ? n : 0;
    if (days <= limit) {
        return 'warning';
    }
    return 'ok';
}

/**
 * Filter stockByLot for items with warning or expired status.
 * @param {Array} stockByLot - [{lotNumber, expiryDate, quantity, productId}]
 * @param {number} alertDays
 * @param {Date|string} refDate
 * @returns {Array} [{lotNumber, expiryDate, quantity, status, productId}]
 */
function getExpiringItems(stockByLot, alertDays, refDate) {
    if (!Array.isArray(stockByLot) || stockByLot.length === 0) {
        return [];
    }
    var result = [];
    stockByLot.forEach(function (item) {
        var status = getExpiryStatus(item.expiryDate, alertDays, refDate);
        if (status === 'warning' || status === 'expired') {
            result.push({
                lotNumber: item.lotNumber,
                expiryDate: item.expiryDate,
                quantity: item.quantity,
                status: status,
                productId: item.productId
            });
        }
    });
    return result;
}

/**
 * Sort array by expiryDate ascending (null/empty at end).
 * @param {Array} items
 * @returns {Array}
 */
function sortByExpiry(items) {
    if (!Array.isArray(items)) {
        return [];
    }
    return items.slice().sort(function (a, b) {
        var aDate = a.expiryDate || null;
        var bDate = b.expiryDate || null;
        if (aDate === null && bDate === null) return 0;
        if (aDate === null) return 1;
        if (bDate === null) return -1;
        if (aDate < bDate) return -1;
        if (aDate > bDate) return 1;
        return 0;
    });
}

// ============================================================
// 3. Inventory Count
// ============================================================

/**
 * Returns actualQty - systemQty
 * @param {number} systemQty
 * @param {number} actualQty
 * @returns {number}
 */
function calculateVariance(systemQty, actualQty) {
    return (Number(actualQty) || 0) - (Number(systemQty) || 0);
}

/**
 * Generate variance report from count items.
 * @param {Array} countItems - [{productId, productName, systemQuantity, actualQuantity}]
 * @returns {object}
 */
function generateVarianceReport(countItems) {
    if (!Array.isArray(countItems) || countItems.length === 0) {
        return {
            totalItems: 0,
            countedItems: 0,
            discrepancies: 0,
            totalVariancePositive: 0,
            totalVarianceNegative: 0,
            items: []
        };
    }
    var totalItems = countItems.length;
    var countedItems = 0;
    var discrepancies = 0;
    var totalVariancePositive = 0;
    var totalVarianceNegative = 0;
    var items = countItems.map(function (item) {
        var variance = calculateVariance(item.systemQuantity, item.actualQuantity);
        if (item.actualQuantity !== null && item.actualQuantity !== undefined) {
            countedItems++;
        }
        if (variance !== 0) {
            discrepancies++;
            if (variance > 0) {
                totalVariancePositive += variance;
            } else {
                totalVarianceNegative += variance;
            }
        }
        return {
            productId: item.productId,
            productName: item.productName,
            productCode: item.productCode,
            systemQuantity: item.systemQuantity,
            actualQuantity: item.actualQuantity,
            variance: variance
        };
    });
    return {
        totalItems: totalItems,
        countedItems: countedItems,
        discrepancies: discrepancies,
        totalVariancePositive: totalVariancePositive,
        totalVarianceNegative: totalVarianceNegative,
        items: items
    };
}

/**
 * For each item with variance != 0, create an adjust transaction.
 * @param {Array} countItems - [{productId, systemQuantity, actualQuantity}]
 * @param {string} countDate - YYYY-MM-DD
 * @returns {Array}
 */
function buildAdjustmentTransactions(countItems, countDate) {
    if (!Array.isArray(countItems) || countItems.length === 0) {
        return [];
    }
    var result = [];
    countItems.forEach(function (item) {
        var variance = calculateVariance(item.systemQuantity, item.actualQuantity);
        if (variance !== 0) {
            result.push({
                productId: item.productId,
                transactionType: 'adjust',
                quantity: variance,
                date: countDate,
                notes: '棚卸調整'
            });
        }
    });
    return result;
}

// ============================================================
// 4. Dashboard
// ============================================================

/**
 * 在庫が最低在庫数より少ない商品（在庫 0 以下の欠品も含む）。境界（在庫 = 最低在庫数）は出さない
 * @param {Array} products
 * @param {object} stockMap - { productId: currentStock }
 * @param {*} [threshold] - 在庫設定の lowStockThreshold（resolveMinStock を見る）
 * @returns {Array}
 */
function getLowStockAlerts(products, stockMap, threshold) {
    if (!Array.isArray(products) || !stockMap) {
        return [];
    }
    return products.filter(function (product) {
        var currentStock = stockMap[product.id] !== undefined ? stockMap[product.id] : 0;
        return isBelowMinStock(currentStock, resolveMinStock(product, threshold));
    });
}

/**
 * 期限が近い・切れたロットの一覧（残量が正のロットだけを渡すこと。buildLotBalanceMap の結果）
 * @param {object} stockByLotMap - { productId: [{lotNumber, expiryDate, quantity}] }
 * @param {Array} products - [{id, expiryAlertDays, ...}]
 * @param {Date|string} [refDate] - 基準日（省略時は今日）
 * @param {number} [defaultAlertDays] - 在庫設定の expiryWarningDays
 * @returns {Array}
 */
function getExpiryAlerts(stockByLotMap, products, refDate, defaultAlertDays) {
    if (!stockByLotMap || !Array.isArray(products)) {
        return [];
    }
    var ref = refDate === undefined ? new Date() : refDate;
    var result = [];
    products.forEach(function (product) {
        if (!product || typeof product.id !== 'string' || !hasOwn(stockByLotMap, product.id)) return;
        var lots = stockByLotMap[product.id];
        if (!Array.isArray(lots)) return;
        var alertDays = resolveExpiryAlertDays(product, defaultAlertDays);
        lots.forEach(function (lot) {
            if (!(Number(lot.quantity) > 0)) return;
            var status = getExpiryStatus(lot.expiryDate, alertDays, ref);
            if (status === 'warning' || status === 'expired') {
                result.push({
                    lotNumber: lot.lotNumber,
                    expiryDate: lot.expiryDate,
                    quantity: lot.quantity,
                    status: status,
                    daysUntil: daysUntilExpiry(lot.expiryDate, ref),
                    productId: product.id
                });
            }
        });
    });
    return result.sort(function (x, y) { return x.daysUntil - y.daysUntil; });
}

// ============================================================
// 5. Validation
// ============================================================

/**
 * Validate JAN code (barcode).
 * @param {string|null} code
 * @returns {object} {valid: bool}
 */
function validateJanCode(code) {
    if (code === null || code === undefined || code === '') {
        return { valid: true };
    }
    var str = String(code);
    if (!/^\d+$/.test(str)) {
        return { valid: false };
    }
    if (str.length !== 8 && str.length !== 13) {
        return { valid: false };
    }
    if (str.length === 13) {
        // JAN-13: positions 1-12, odd positions weight 1, even positions weight 3
        var sum = 0;
        for (var i = 0; i < 12; i++) {
            var digit = parseInt(str[i], 10);
            if (i % 2 === 0) {
                sum += digit * 1;
            } else {
                sum += digit * 3;
            }
        }
        var checkDigit = (10 - (sum % 10)) % 10;
        return { valid: checkDigit === parseInt(str[12], 10) };
    }
    if (str.length === 8) {
        // JAN-8: positions 1,3,5,7 weight 3, positions 2,4,6 weight 1
        var sum = 0;
        for (var i = 0; i < 7; i++) {
            var digit = parseInt(str[i], 10);
            if (i % 2 === 0) {
                sum += digit * 3;
            } else {
                sum += digit * 1;
            }
        }
        var checkDigit = (10 - (sum % 10)) % 10;
        return { valid: checkDigit === parseInt(str[7], 10) };
    }
    return { valid: false };
}

function isBlank(v) {
    return v === null || v === undefined || v === '';
}

function isIntInRange(v, min, max) {
    var n = Number(v);
    return typeof v !== 'boolean' && Number.isInteger(n) && n >= min && n <= max;
}

function isNumInRange(v, min, max) {
    var n = Number(v);
    return typeof v !== 'boolean' && Number.isFinite(n) && n >= min && n <= max;
}

/**
 * Validate product data.
 * @param {object} product
 * @returns {object} {valid: bool, errors: string[]}
 */
function validateProduct(product) {
    var errors = [];
    if (!product) {
        return { valid: false, errors: ['商品データが空です'] };
    }
    // name: required, 1-100 chars
    if (!product.name || typeof product.name !== 'string' || product.name.trim().length === 0) {
        errors.push('商品名は必須です');
    } else if (product.name.length > 100) {
        errors.push('商品名は100文字以内で入力してください');
    }
    if (!isBlank(product.productCode) && String(product.productCode).length > 50) {
        errors.push('商品コードは50文字以内で入力してください');
    }
    // category: required, "consumable" or "retail"
    if (product.category !== 'consumable' && product.category !== 'retail') {
        errors.push('カテゴリは「consumable」または「retail」を指定してください');
    }
    // janCode: optional, validate if present
    if (product.janCode !== null && product.janCode !== undefined && product.janCode !== '') {
        var janResult = validateJanCode(product.janCode);
        if (!janResult.valid) {
            errors.push('JANコードが不正です');
        }
    }
    // nameKana: optional, hiragana + alphanumeric + symbols if present
    if (product.nameKana !== null && product.nameKana !== undefined && product.nameKana !== '') {
        if (!/^[぀-ゟー\s0-9a-zA-Z・\-]+$/.test(product.nameKana)) {
            errors.push('ふりがなに使用できない文字が含まれています');
        } else if (product.nameKana.length > 100) {
            errors.push('ふりがなは100文字以内で入力してください');
        }
    }
    // 文字数の上限はインポートの検証（PRODUCT_SCHEMA）と同じ。画面で保存できた商品は必ず復元できる
    [['unit', '単位', 20], ['supplier', '仕入先', 100], ['notes', '備考', 1000]].forEach(function (f) {
        if (!isBlank(product[f[0]]) && String(product[f[0]]).length > f[2]) {
            errors.push(f[1] + 'は' + f[2] + '文字以内で入力してください');
        }
    });
    // Numeric validations
    if (!isBlank(product.defaultPrice) && !isNumInRange(product.defaultPrice, 0, MAX_AMOUNT)) {
        errors.push('販売価格は0以上の数値を入力してください');
    }
    if (!isBlank(product.costPrice) && !isNumInRange(product.costPrice, 0, MAX_AMOUNT)) {
        errors.push('原価は0以上の数値を入力してください');
    }
    if (!isBlank(product.minStock) && !isIntInRange(product.minStock, 0, MAX_QUANTITY)) {
        errors.push('最小在庫数は0以上の数値を入力してください');
    }
    if (!isBlank(product.expiryAlertDays) && !isIntInRange(product.expiryAlertDays, 0, MAX_EXPIRY_ALERT_DAYS)) {
        errors.push('期限アラート日数は0以上の数値を入力してください');
    }
    return { valid: errors.length === 0, errors: errors };
}

/**
 * 取引の数量の符号が種別に合うか（入庫は正、使用・販売・廃棄は負、調整は0以外）
 */
/** 取引の数量の絶対値の上限。棚卸の調整だけは在庫との差なので MAX_ADJUST_QUANTITY まで */
function quantityLimit(type) {
    return type === 'adjust' ? MAX_ADJUST_QUANTITY : MAX_QUANTITY;
}

function quantitySignMatches(type, q) {
    if (type === 'receive') return q > 0;
    if (OUTGOING_TYPES.indexOf(type) !== -1) return q < 0;
    return q !== 0;
}

/**
 * Validate transaction data（保存形式: 数量は符号付きの整数）
 * @param {object} transaction
 * @returns {object} {valid: bool, errors: string[]}
 */
function validateTransaction(transaction) {
    var errors = [];
    if (!transaction) {
        return { valid: false, errors: ['取引データが空です'] };
    }
    // productId: required
    if (!transaction.productId || typeof transaction.productId !== 'string') {
        errors.push('商品IDは必須です');
    }
    // transactionType: required, must be one of the valid types
    var typeOk = TRANSACTION_TYPES.indexOf(transaction.transactionType) !== -1;
    if (!typeOk) {
        errors.push('取引種別が不正です（receive, use, sell, adjust, dispose）');
    }
    // quantity: required, safe integer, != 0, |q| <= MAX_QUANTITY, 種別ごとの符号
    var q = transaction.quantity;
    if (q === null || q === undefined) {
        errors.push('数量は必須です');
    } else if (typeof q !== 'number' || !Number.isFinite(q) || q === 0) {
        errors.push('数量は0以外の数値を入力してください');
    } else if (!Number.isSafeInteger(q) || Math.abs(q) > quantityLimit(transaction.transactionType)) {
        errors.push('数量は' + quantityLimit(transaction.transactionType) + '以下の整数で入力してください');
    } else if (typeOk && !quantitySignMatches(transaction.transactionType, q)) {
        errors.push('数量の符号が取引種別に合いません');
    }
    // date: required, YYYY-MM-DD（実在する日付）
    if (!transaction.date) {
        errors.push('日付は必須です');
    } else if (typeof transaction.date !== 'string' || !DATE_ONLY_RE.test(transaction.date)) {
        errors.push('日付はYYYY-MM-DD形式で入力してください');
    } else if (!isValidDateString(transaction.date)) {
        errors.push('日付が存在しません');
    }
    if (!isBlank(transaction.expiryDate) && !isValidDateString(transaction.expiryDate)) {
        errors.push('使用期限は実在する日付をYYYY-MM-DD形式で入力してください');
    }
    if (!isBlank(transaction.lotNumber) && String(transaction.lotNumber).length > 50) {
        errors.push('ロット番号は50文字以内で入力してください');
    }
    if (!isBlank(transaction.unitCost) &&
        (typeof transaction.unitCost !== 'number' || !isNumInRange(transaction.unitCost, 0, MAX_AMOUNT))) {
        errors.push('単価は0以上の数値を入力してください');
    }
    // notes: optional, max 1000 chars
    if (transaction.notes !== null && transaction.notes !== undefined && transaction.notes !== '') {
        if (String(transaction.notes).length > 1000) {
            errors.push('備考は1000文字以内で入力してください');
        }
    }
    return { valid: errors.length === 0, errors: errors };
}

// ------------------------------------------------------------
// 画面の入力の変換
// ------------------------------------------------------------

/**
 * 数量の入力を整数にする（1.9・1e3・巨大な数を丸めずに拒否する）
 * @param {*} str
 * @param {object} [opts] - {allowZero: boolean}
 * @returns {{value: number}|{error: string}}
 */
function parseQuantityInput(str, opts) {
    var allowZero = !!(opts && opts.allowZero);
    var t = String(str === null || str === undefined ? '' : str).trim();
    if (!/^\d+$/.test(t)) return { error: '数量は' + (allowZero ? '0' : '1') + '以上の整数で入力してください' };
    var n = Number(t);
    if (!Number.isSafeInteger(n) || n > MAX_QUANTITY) return { error: '数量は' + MAX_QUANTITY + '以下で入力してください' };
    if (n === 0 && !allowZero) return { error: '数量は1以上の整数で入力してください' };
    return { value: n };
}

/**
 * 取引の単価（入庫の仕入単価）の入力。商品の価格と同じ規則（取り込みの TRANSACTION_SCHEMA の unitCost と同じ
 * 0〜MAX_AMOUNT の数。小数も可）で読む。空なら null
 * @param {*} str
 * @returns {{value: number|null}|{error: string}}
 */
function parseAmountInput(str) {
    return parsePriceInput(str, '仕入単価');
}

/**
 * 商品の価格の入力（販売価格・仕入価格）を読む。取り込み（PRODUCT_SCHEMA の 0〜MAX_AMOUNT の数）と同じ規則で、
 * 小数も受け付け、小数の桁は制限しない（取り込んだ値・復元した値を、画面で開いてそのまま保存し直せるように）
 * @param {string} str - 欄の文字列
 * @param {string} label - エラーに出す項目名
 * @returns {{value: number|null}|{error: string}} 空欄は null
 */
function parsePriceInput(str, label) {
    var t = String(str === null || str === undefined ? '' : str).trim();
    if (t === '') return { value: null };
    var n = Number(t);
    if (!/^\d+(\.\d+)?$/.test(t) || !Number.isFinite(n) || n > MAX_AMOUNT) {
        return { error: label + 'は0〜' + MAX_AMOUNT + 'の数（小数も可）で入力してください' };
    }
    return { value: n };
}

/**
 * 数を指数表記にしない文字列にする（1e-7 → "0.0000001"）。桁は String(n) と同じ最短の表し方で、読み戻すと同じ値になる
 * @param {number} n
 * @returns {string}
 */
function formatPlainNumber(n) {
    var s = String(n);
    var m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
    if (!m) return s;
    var digits = m[2] + (m[3] || '');
    var exp = Number(m[4]);
    if (exp < 0) return m[1] + '0.' + '0'.repeat(-exp - 1) + digits;
    if (digits.length <= exp + 1) return m[1] + digits + '0'.repeat(exp + 1 - digits.length);
    return m[1] + digits.slice(0, exp + 1) + '.' + digits.slice(exp + 1);
}

/**
 * 金額を3桁区切りで表す（小数は丸めない。指数表記にしない）
 * @param {number} amount
 * @returns {string}
 */
function formatAmount(amount) {
    var num = Number(amount);
    if (!Number.isFinite(num)) return '0';
    var parts = formatPlainNumber(Math.abs(num)).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (num < 0 ? '-' : '') + parts.join('.');
}

var PHOTO_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
/** 写真の文字数の上限（data URL。アプリが作る写真は 400px 幅の JPEG で数十KB） */
var MAX_PHOTO_LENGTH = 2 * 1024 * 1024;

/**
 * 写真として表示してよい値か（data:image の png/jpeg/webp/gif だけ。外部 URL・SVG・属性を抜ける文字列は不可）
 * @param {*} photo
 * @returns {boolean}
 */
function isSafePhotoDataUrl(photo) {
    return typeof photo === 'string' && photo.length <= MAX_PHOTO_LENGTH && PHOTO_DATA_URL_RE.test(photo);
}

/**
 * 在庫設定を画面で使える値だけに直す（壊れた値で画面を壊さない）
 * @param {*} raw
 * @returns {{lowStockThreshold: number, expiryWarningDays: number, scanSoundEnabled: boolean, defaultTransactionType: string}}
 */
function normalizeInventorySettings(raw) {
    var s = isPlainObject(raw) ? raw : {};
    return {
        lowStockThreshold: isIntInRange(s.lowStockThreshold, 0, MAX_QUANTITY) ? Number(s.lowStockThreshold) : 0,
        expiryWarningDays: isAlertDays(s.expiryWarningDays) ? Number(s.expiryWarningDays) : DEFAULT_EXPIRY_ALERT_DAYS,
        scanSoundEnabled: s.scanSoundEnabled !== false,
        defaultTransactionType: FORM_TRANSACTION_TYPES.indexOf(s.defaultTransactionType) !== -1 ? s.defaultTransactionType : 'receive'
    };
}

// ------------------------------------------------------------
// インポートの検証（全件・全項目）
// ------------------------------------------------------------

var IMPORT_MAX_FILE_BYTES = 50 * 1024 * 1024;
var IMPORT_MAX_ERRORS = 5;
var IMPORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var IMPORT_MAX_COUNTS = { products: 10000, stock_transactions: 200000, inventory_counts: 1000 };
var MAX_COUNT_ITEMS = 10000;
var DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * ファイルの大きさを検証する（file.text() の前に呼ぶ）
 * @param {number} size - バイト数
 * @returns {string|null}
 */
function checkImportFileSize(size) {
    if (typeof size !== 'number' || !(size <= IMPORT_MAX_FILE_BYTES)) {
        return 'ファイルが大きすぎます（上限 ' + (IMPORT_MAX_FILE_BYTES / 1024 / 1024) + 'MB）';
    }
    return null;
}

var F = {
    id: function (required) { return { kind: 'id', required: required !== false }; },
    str: function (max, required) { return { kind: 'str', max: max, required: !!required }; },
    date: function (required) { return { kind: 'date', required: !!required }; },
    datetime: function () { return { kind: 'datetime' }; },
    int: function (min, max, required) { return { kind: 'int', min: min, max: max, required: !!required }; },
    num: function (min, max) { return { kind: 'num', min: min, max: max }; },
    bool: function () { return { kind: 'bool' }; },
    oneOf: function (values, required) { return { kind: 'enum', values: values, required: !!required }; },
    custom: function (check) { return { kind: 'custom', check: check }; }
};

function checkImportValue(value, spec) {
    if (spec.kind === 'custom') return spec.check(value);
    if (value === undefined || value === null || (value === '' && spec.kind !== 'str')) {
        if (spec.required) return { error: '必須です' };
        return { value: value };
    }
    switch (spec.kind) {
        case 'id':
            return (typeof value === 'string' && IMPORT_ID_RE.test(value)) ? { value: value }
                : { error: '半角英数字・ハイフン・下線の1〜64文字ではありません' };
        case 'str':
            if (typeof value !== 'string') return { error: '文字列ではありません' };
            if (spec.required && value.trim() === '') return { error: '必須です' };
            if (value.length > spec.max) return { error: spec.max + '文字を超えています' };
            return { value: value };
        case 'date':
            return isValidDateString(value) ? { value: value } : { error: 'YYYY-MM-DD 形式の実在する日付ではありません' };
        case 'datetime':
            return (typeof value === 'string' && DATETIME_RE.test(value) && !isNaN(Date.parse(value))) ? { value: value }
                : { error: '日時の形式が不正です' };
        case 'int':
            return (typeof value === 'number' && Number.isSafeInteger(value) && value >= spec.min && value <= spec.max)
                ? { value: value } : { error: spec.min + '〜' + spec.max + 'の整数ではありません' };
        case 'num':
            return (typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max)
                ? { value: value } : { error: spec.min + '〜' + spec.max + 'の数ではありません' };
        case 'bool':
            return typeof value === 'boolean' ? { value: value } : { error: '真偽値ではありません' };
        case 'enum':
            return spec.values.indexOf(value) !== -1 ? { value: value } : { error: spec.values.join(' / ') + ' のいずれでもありません' };
        default:
            return { error: '検証できない項目です' };
    }
}

/** 既知の項目だけを検証して新しいオブジェクトへ写す（__proto__ などの未知のキーは落ちる） */
function normalizeBySchema(obj, schema) {
    var errors = [];
    var value = {};
    Object.keys(schema).forEach(function (field) {
        var raw = hasOwn(obj, field) ? obj[field] : undefined;
        var r = checkImportValue(raw, schema[field]);
        if (r.error) errors.push({ field: field, message: r.error });
        else if (r.value !== undefined) value[field] = r.value;
    });
    return { errors: errors, value: value };
}

var photoSpec = F.custom(function (value) {
    if (value === undefined || value === null || value === '') return { value: value === undefined ? undefined : '' };
    return isSafePhotoDataUrl(value) ? { value: value } : { error: '画像（data:image の png/jpeg/webp/gif）ではありません' };
});

var janSpec = F.custom(function (value) {
    if (value === undefined || value === null || value === '') return { value: value === undefined ? undefined : '' };
    return (typeof value === 'string' && validateJanCode(value).valid) ? { value: value } : { error: 'JANコードが不正です' };
});

var PRODUCT_SCHEMA = {
    id: F.id(),
    productCode: F.str(50),
    name: F.str(100, true),
    nameKana: F.str(100),
    janCode: janSpec,
    category: F.oneOf(['consumable', 'retail'], true),
    unit: F.str(20),
    defaultPrice: F.num(0, MAX_AMOUNT),
    costPrice: F.num(0, MAX_AMOUNT),
    minStock: F.int(0, MAX_QUANTITY),
    trackExpiry: F.bool(),
    expiryAlertDays: F.int(0, MAX_EXPIRY_ALERT_DAYS),
    supplier: F.str(100),
    notes: F.str(1000),
    photo: photoSpec,
    isActive: F.bool(),
    createdAt: F.datetime(),
    updatedAt: F.datetime()
};

var TRANSACTION_SCHEMA = {
    id: F.id(),
    productId: F.id(),
    transactionType: F.oneOf(TRANSACTION_TYPES, true),
    // 上限（種別ごと。quantityLimit）は validateImportData で見る。棚卸で上限超えの在庫を直す調整だけはそれを超えてよい（isOverflowCorrection）
    quantity: F.int(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, true),
    date: F.date(true),
    lotNumber: F.str(50),
    expiryDate: F.custom(function (value) {
        if (value === undefined || value === null || value === '') return { value: value === undefined ? undefined : '' };
        return isValidDateString(value) ? { value: value } : { error: 'YYYY-MM-DD 形式の実在する日付ではありません' };
    }),
    unitCost: F.num(0, MAX_AMOUNT),
    notes: F.str(1000),
    countId: F.id(false),
    createdAt: F.datetime()
};

var COUNT_ITEM_SCHEMA = {
    productId: F.id(),
    productName: F.str(100),
    productCode: F.str(50),
    photo: photoSpec,
    unit: F.str(20),
    // 帳簿在庫は上限（±MAX_STOCK）を超えていることがある（入力の誤り。棚卸で数え直して直す）
    systemQuantity: F.int(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    // 完了した棚卸では、数えなかった品目に帳簿在庫（負もありうる）が入る。進行中の棚卸は 0〜MAX_QUANTITY（下の検査）
    actualQuantity: F.int(-MAX_STOCK, MAX_STOCK),
    status: F.oneOf(['uncounted', 'counted'])
};

var countItemsSpec = F.custom(function (value) {
    if (!Array.isArray(value)) return { error: '配列ではありません' };
    if (value.length > MAX_COUNT_ITEMS) return { error: MAX_COUNT_ITEMS + '件を超えています' };
    var out = [];
    var seen = new Set();
    for (var i = 0; i < value.length; i++) {
        if (!isPlainObject(value[i])) return { error: (i + 1) + '件目がオブジェクトではありません' };
        var r = normalizeBySchema(value[i], COUNT_ITEM_SCHEMA);
        if (r.errors.length) return { error: (i + 1) + '件目の ' + r.errors[0].field + ': ' + r.errors[0].message };
        // 同じ商品が2回あると、完了したときに調整を二重に書く
        if (seen.has(r.value.productId)) return { error: 'items[' + i + '].productId: 同じ商品が棚卸に2回入っています' };
        seen.add(r.value.productId);
        if (r.value.actualQuantity === undefined) r.value.actualQuantity = null;
        out.push(r.value);
    }
    return { value: out };
});

var COUNT_SCHEMA = {
    id: F.id(),
    countDate: F.date(true),
    status: F.oneOf(['in_progress', 'completed'], true),
    items: countItemsSpec,
    createdAt: F.datetime(),
    completedAt: F.datetime()
};

var BUSINESS_INFO_SCHEMA = {
    businessName: F.str(200), contactName: F.str(200), zipCode: F.str(20), address: F.str(300), phone: F.str(50)
};
var CLINIC_INFO_SCHEMA = {
    clinicName: F.str(200), ownerName: F.str(200), zipCode: F.str(20), address: F.str(300), phone: F.str(50)
};
var INVENTORY_SETTINGS_SCHEMA = {
    lowStockThreshold: F.int(0, MAX_QUANTITY),
    expiryWarningDays: F.int(0, MAX_EXPIRY_ALERT_DAYS),
    scanSoundEnabled: F.bool(),
    defaultTransactionType: F.oneOf(FORM_TRANSACTION_TYPES)
};
/** インポートで受け付ける設定（これ以外のキーは読み飛ばす） */
var IMPORT_SETTING_SCHEMAS = {
    business_info: BUSINESS_INFO_SCHEMA,
    clinic_info: CLINIC_INFO_SCHEMA,
    inventory_settings: INVENTORY_SETTINGS_SCHEMA
};

var SETTING_LABELS = {
    businessName: '事業者名', contactName: '担当者名', clinicName: '事業者名', ownerName: '担当者名',
    zipCode: '郵便番号', address: '住所', phone: '電話番号',
    lowStockThreshold: '在庫アラートの閾値', expiryWarningDays: '期限アラートの日数',
    scanSoundEnabled: 'スキャン音', defaultTransactionType: '既定の取引種別'
};

/**
 * 画面から保存する設定を、インポートと同じ規則で検証する（保存できた設定は必ず復元できる）
 * @param {string} key - business_info / clinic_info / inventory_settings
 * @param {object} value
 * @returns {{valid: boolean, errors: string[]}}
 */
function validateSettingValue(key, value) {
    if (!hasOwn(IMPORT_SETTING_SCHEMAS, key)) return { valid: false, errors: ['保存できない設定です'] };
    if (!isPlainObject(value)) return { valid: false, errors: ['設定の形が不正です'] };
    var r = normalizeBySchema(value, IMPORT_SETTING_SCHEMAS[key]);
    var errors = r.errors.map(function (e) {
        var spec = IMPORT_SETTING_SCHEMAS[key][e.field];
        var label = SETTING_LABELS[e.field] || e.field;
        return spec.kind === 'str' && typeof value[e.field] === 'string'
            ? label + 'は' + spec.max + '文字以内で入力してください'
            : label + ': ' + e.message;
    });
    return { valid: errors.length === 0, errors: errors };
}

/**
 * 在庫の記録が上限（±MAX_STOCK）を超えているか。画面の保存・取り込みでは作れないが、古い版で入った記録に残りうる
 * @param {number} stock
 * @returns {boolean}
 */
function isStockOverflow(stock) {
    return typeof stock === 'number' && Math.abs(stock) > MAX_STOCK;
}

/** 完了した棚卸の品目: 帳簿在庫が上限を超えていれば、数えた実数（0〜MAX_QUANTITY）が入っていること */
function overflowItemCounted(item) {
    if (!item || !isStockOverflow(item.systemQuantity)) return true;
    return item.status === 'counted' && Number.isSafeInteger(item.actualQuantity)
        && item.actualQuantity >= 0 && item.actualQuantity <= MAX_QUANTITY;
}

/**
 * 上限を超えた在庫を棚卸で直す調整か: 棚卸の品目の帳簿在庫が上限を超え、数えた実数との差がちょうどこの数量
 * （結果の在庫は数えた実数＝範囲内に戻る）
 * @param {object} tx - 取引
 * @param {object} [countItem] - tx.countId の棚卸の、同じ商品の品目
 */
function isOverflowCorrection(tx, countItem) {
    return !!tx && tx.transactionType === 'adjust' && !!countItem && countItem.productId === tx.productId
        && isStockOverflow(countItem.systemQuantity) && overflowItemCounted(countItem)
        && tx.quantity === countItem.actualQuantity - countItem.systemQuantity;
}

/** 取引の数量が種別の上限を超えていればその理由（棚卸で上限超えの在庫を直す調整は除く）。問題なければ null */
function adjustLimitError(tx, countItem) {
    if (Math.abs(tx.quantity) <= quantityLimit(tx.transactionType)) return null;
    if (isOverflowCorrection(tx, countItem)) return null;
    return quantityLimit(tx.transactionType) + 'を超えています';
}

/**
 * 取引の数量の絶対値の合計が Number.MAX_SAFE_INTEGER を超えるか。超えなければ、どの順で足しても在庫は同じ整数になる
 * （上限超えを直す調整は大きな数を許すので、足す途中で精度を失う取り込みを止める）
 * @param {object[]} transactions
 * @returns {boolean}
 */
function quantitySumExceedsSafe(transactions) {
    var total = 0;
    for (var i = 0; i < (transactions || []).length; i++) {
        total += Math.abs(Number(transactions[i].quantity) || 0);
        if (total > Number.MAX_SAFE_INTEGER) return true;
    }
    return false;
}

/**
 * 取引の中で、種別の上限を超える数量なのに、それを直す根拠（完了した棚卸の上限超えの品目と差が一致）が無いものを探す。
 * 取り込みでは、既存のデータと取り込むデータを合わせた後の取引と棚卸で確かめる（棚卸だけを上書きして根拠を壊さない）
 * @param {object[]} transactions
 * @param {object[]} counts
 * @returns {object|null} 最初に見つかった取引。無ければ null
 */
function findUnjustifiedOverLimit(transactions, counts) {
    var completedItems = new Map();
    (counts || []).forEach(function (c) {
        if (c && c.status === 'completed' && Array.isArray(c.items)) {
            completedItems.set(c.id, new Map(c.items.map(function (it) { return [it.productId, it]; })));
        }
    });
    for (var i = 0; i < (transactions || []).length; i++) {
        var t = transactions[i];
        var item = t.countId && completedItems.has(t.countId) ? completedItems.get(t.countId).get(t.productId) : undefined;
        if (adjustLimitError(t, item)) return t;
    }
    return null;
}

/**
 * 古い版で入った、同じ商品が2行以上ある進行中の棚卸の品目を調べる（T4）
 * - 数（actualQuantity と status）が同じ行どうしは1行にまとめる（最初に出た位置に残す。足し合わせない）
 * - 数が違う行の組は conflicts に入れ、利用者に選ばせる。既定は後に入っている行（defaultIndex）
 * @param {object[]} items
 * @returns {{merged: object[]|null, mergedCount: number, conflicts: {productId: string, indices: number[], defaultIndex: number}[]}}
 *   merged は数が同じ重複をまとめた後の品目（まとめるものが無ければ null）。conflicts の indices は (merged || items) の位置
 */
function findDuplicateCountItems(items) {
    var list = Array.isArray(items) ? items : [];
    var keyOf = function (it) { return (it.status === 'counted' ? 'c' : 'u') + ':' + (it.status === 'counted' ? it.actualQuantity : ''); };
    var groups = new Map();
    list.forEach(function (it, i) {
        if (!groups.has(it.productId)) groups.set(it.productId, []);
        groups.get(it.productId).push(i);
    });
    var drop = new Set();
    groups.forEach(function (indices) {
        if (indices.length < 2) return;
        var first = keyOf(list[indices[0]]);
        if (indices.every(function (i) { return keyOf(list[i]) === first; })) {
            indices.slice(1).forEach(function (i) { drop.add(i); });
        }
    });
    var base = drop.size ? list.filter(function (_, i) { return !drop.has(i); }) : list;
    var conflicts = [];
    var seen = new Map();
    base.forEach(function (it, i) {
        if (!seen.has(it.productId)) seen.set(it.productId, []);
        seen.get(it.productId).push(i);
    });
    seen.forEach(function (indices, productId) {
        if (indices.length > 1) conflicts.push({ productId: productId, indices: indices, defaultIndex: indices[indices.length - 1] });
    });
    return { merged: drop.size ? base : null, mergedCount: drop.size, conflicts: conflicts };
}

/**
 * 重複した品目のうち、選んだ行の数で1行にする（最初に出た位置に置く。足し合わせない。元の配列は変えない）
 * @param {object[]} items
 * @param {string} productId
 * @param {number} chosenIndex - items の中の、残す数を持つ行の位置
 * @returns {object[]}
 */
function resolveDuplicateCountItem(items, productId, chosenIndex) {
    var chosen = items[chosenIndex];
    if (!chosen || chosen.productId !== productId) throw new Error('選んだ行がその商品の行ではありません');
    var placed = false;
    var out = [];
    items.forEach(function (it) {
        if (it.productId !== productId) { out.push(it); return; }
        if (placed) return;
        placed = true;
        out.push(Object.assign({}, it, { actualQuantity: chosen.actualQuantity, status: chosen.status }));
    });
    return out;
}

/**
 * 棚卸の完了で書こうとしている棚卸と調整の取引を、インポートと同じ規則で検証する
 * （完了してから書き出したバックアップが、インポートで拒否されないように）
 * @param {object} completed - 完了した棚卸（status: completed）
 * @param {object[]} adjustTransactions - 生成した調整の取引
 * @returns {string|null} 拒否する理由。問題が無ければ null
 */
function validateCountCompletion(completed, adjustTransactions) {
    var seen = new Set();
    var items = Array.isArray(completed && completed.items) ? completed.items : [];
    for (var i = 0; i < items.length; i++) {
        if (seen.has(items[i].productId)) {
            return '同じ商品が棚卸に2回入っています（' + (items[i].productName || items[i].productId) + '）。棚卸を中止してやり直してください';
        }
        seen.add(items[i].productId);
        // 在庫の記録が上限を超えている品目は、数えた実数で直すときだけ完了できる（今の在庫で埋めると上限を超えたまま残る）
        if (!overflowItemCounted(items[i])) {
            return '在庫の記録が上限を超えている品目（' + (items[i].productName || items[i].productId) + '）は、棚卸で数えた実数を入れてから完了してください';
        }
    }
    var cr = normalizeBySchema(completed, COUNT_SCHEMA);
    if (cr.errors.length) return '棚卸の記録が不正です（' + cr.errors[0].field + ': ' + cr.errors[0].message + '）';
    var itemByProduct = new Map(items.map(function (it) { return [it.productId, it]; }));
    for (var k = 0; k < adjustTransactions.length; k++) {
        var tr = normalizeBySchema(adjustTransactions[k], TRANSACTION_SCHEMA);
        if (tr.errors.length) return '棚卸の調整が不正です（' + tr.errors[0].field + ': ' + tr.errors[0].message + '）';
        var limitError = adjustLimitError(tr.value, itemByProduct.get(tr.value.productId));
        if (limitError) return '棚卸の調整が不正です（quantity: ' + limitError + '）';
    }
    return null;
}

/**
 * 既存の取引に取り込む取引を重ねたとき、商品ごとの在庫が ±MAX_STOCK を超えるものを探す
 * 同じ id は取り込む側で上書きする。options.skipExisting なら既存の側が残る（サンプルの読み込み）
 * @param {object[]} existingTransactions
 * @param {object[]} importedTransactions
 * @param {object} [options] - {skipExisting: boolean}
 * @returns {{productId: string, stock: number}|null} 最初に見つかった超過。無ければ null
 */
function findStockOverflow(existingTransactions, importedTransactions, options) {
    var skipExisting = !!(options && options.skipExisting);
    var byId = new Map();
    existingTransactions.forEach(function (t) { byId.set(t.id, t); });
    // 在庫が変わる商品：取り込む取引の商品と、上書きされる既存の取引の商品（商品が変わると移動元の在庫も変わる）
    var touched = new Set();
    importedTransactions.forEach(function (t) {
        var prev = byId.get(t.id);
        if (skipExisting && prev) return;
        if (prev) touched.add(prev.productId);
        touched.add(t.productId);
        byId.set(t.id, t);
    });
    var stock = new Map();
    byId.forEach(function (t) {
        if (!touched.has(t.productId)) return;
        stock.set(t.productId, (stock.get(t.productId) || 0) + (Number(t.quantity) || 0));
    });
    var found = null;
    stock.forEach(function (value, productId) {
        if (!found && Math.abs(value) > MAX_STOCK) found = { productId: productId, stock: value };
    });
    return found;
}

function normalizeImportSettings(raw, push) {
    var out = {};
    if (raw === undefined || raw === null) return out;
    var entries = [];
    if (Array.isArray(raw)) {
        raw.forEach(function (s, i) {
            if (!isPlainObject(s) || typeof s.id !== 'string') { push('settings[' + i + ']: 形式が不正です'); return; }
            entries.push([s.id, s.value]);
        });
    } else if (isPlainObject(raw)) {
        Object.keys(raw).forEach(function (k) { entries.push([k, raw[k]]); });
    } else {
        push('settingsはオブジェクトまたは配列である必要があります');
        return out;
    }
    entries.forEach(function (entry) {
        var key = entry[0];
        var value = entry[1];
        if (key === 'notification_enabled') {
            if (typeof value === 'boolean') out[key] = value;
            else push('settings.notification_enabled: 真偽値ではありません');
            return;
        }
        if (!hasOwn(IMPORT_SETTING_SCHEMAS, key)) return;
        if (!isPlainObject(value)) { push('settings.' + key + ': オブジェクトではありません'); return; }
        var r = normalizeBySchema(value, IMPORT_SETTING_SCHEMAS[key]);
        if (r.errors.length) { push('settings.' + key + '.' + r.errors[0].field + ': ' + r.errors[0].message); return; }
        out[key] = r.value;
    });
    return out;
}

/**
 * インポートデータを全件・全項目で検証し、検証済みの新しいデータを返す
 * - 商品・取引・棚卸は既知の項目だけを写す（未知のキー・__proto__ は落ちる）
 * - 同じファイルの中で id が重複したら拒否。有効な商品どうしで商品コードが重複したら拒否
 * - 取引の数量は整数で、種別ごとの符号に合うこと。日付・期限は実在する日付
 * - 取引の productId は、ファイル内の商品か既存の商品（options.existingProductIds）を指すこと
 * - 進行中の棚卸はファイル内に1件まで
 * - 設定は business_info・clinic_info・inventory_settings・notification_enabled だけを形まで照合し、ほかは読み飛ばす
 * - エラーは先頭 IMPORT_MAX_ERRORS 件まで
 * @param {object} data
 * @param {object} [options] - {existingProductIds: string[]}
 * @returns {{valid: boolean, errors: string[], data?: object, counts?: object}}
 */
function validateImportData(data, options) {
    var opts = options || {};
    if (data === null || data === undefined) {
        return { valid: false, errors: ['インポートデータが空です'] };
    }
    if (!isPlainObject(data)) {
        return { valid: false, errors: ['データ形式が不正です'] };
    }
    var errors = [];
    var full = function () { return errors.length >= IMPORT_MAX_ERRORS; };
    var push = function (msg) { if (!full()) errors.push(msg); };

    if (data.appName !== 'tana') {
        push('appNameが"tana"ではありません');
    }
    var arrayKeys = ['products', 'stock_transactions', 'inventory_counts'];
    var arrays = {};
    arrayKeys.forEach(function (key) {
        if (!Array.isArray(data[key])) {
            push(key + 'が配列ではありません');
            arrays[key] = [];
        } else if (data[key].length > IMPORT_MAX_COUNTS[key]) {
            push(key + 'が' + IMPORT_MAX_COUNTS[key] + '件を超えています');
            arrays[key] = [];
        } else {
            arrays[key] = data[key];
        }
    });
    if (errors.length) return { valid: false, errors: errors };

    var normalizeArray = function (key, schema, extraCheck) {
        var out = [];
        var ids = new Set();
        for (var i = 0; i < arrays[key].length && !full(); i++) {
            var where = key + '[' + i + ']';
            var item = arrays[key][i];
            if (!isPlainObject(item)) { push(where + ': オブジェクトではありません'); continue; }
            if (key === 'products' && isBlank(item.id)) { push('products[' + i + ']にidがありません'); continue; }
            var r = normalizeBySchema(item, schema);
            if (r.errors.length) {
                r.errors.forEach(function (e) { push(where + '.' + e.field + ': ' + e.message); });
                continue;
            }
            if (ids.has(r.value.id)) { push(where + '.id: 同じファイルの中で重複しています'); continue; }
            ids.add(r.value.id);
            var msg = extraCheck ? extraCheck(r.value) : null;
            if (msg) { push(where + msg); continue; }
            out.push(r.value);
        }
        return { out: out, ids: ids };
    };

    var activeCodes = new Set();
    var products = normalizeArray('products', PRODUCT_SCHEMA, function (p) {
        if (p.isActive !== false && p.productCode) {
            if (activeCodes.has(p.productCode)) return '.productCode: 同じファイルの中で重複しています';
            activeCodes.add(p.productCode);
        }
        return null;
    });
    var knownProductIds = new Set(products.ids);
    (Array.isArray(opts.existingProductIds) ? opts.existingProductIds : []).forEach(function (id) { knownProductIds.add(id); });
    var inProgress = 0;
    var counts = normalizeArray('inventory_counts', COUNT_SCHEMA, function (c) {
        if (c.status === 'in_progress' && ++inProgress > 1) return '.status: 進行中の棚卸は1件までです';
        // 進行中の棚卸は完了すると調整の取引を書くので、品目の商品が実在すること（完了済みは履歴として問わない）
        if (c.status === 'in_progress') {
            for (var k = 0; k < c.items.length; k++) {
                if (!knownProductIds.has(c.items[k].productId)) {
                    return '.items[' + k + '].productId: ファイルにも既存のデータにも無い商品を指しています';
                }
                var aq = c.items[k].actualQuantity;
                if (aq !== null && (aq < 0 || aq > MAX_QUANTITY)) {
                    return '.items[' + k + '].actualQuantity: 進行中の棚卸の実数は0〜' + MAX_QUANTITY + 'です';
                }
            }
        }
        if (c.status === 'completed') {
            for (var m = 0; m < c.items.length; m++) {
                if (!overflowItemCounted(c.items[m])) {
                    return '.items[' + m + '].actualQuantity: 在庫の記録が上限を超えた品目は、数えた実数（0〜' + MAX_QUANTITY + '）が要ります';
                }
            }
        }
        return null;
    });
    // 完了した棚卸の品目（棚卸の id → 商品 id → 品目）。上限超えの在庫を直した調整の照合に使う
    var completedItems = new Map();
    counts.out.forEach(function (c) {
        if (c.status === 'completed') completedItems.set(c.id, new Map(c.items.map(function (it) { return [it.productId, it]; })));
    });
    var transactions = normalizeArray('stock_transactions', TRANSACTION_SCHEMA, function (t) {
        if (!quantitySignMatches(t.transactionType, t.quantity)) return '.quantity: 符号が取引種別に合いません';
        // 種別の上限を超える数量は、棚卸で上限超えの在庫を直した調整（ファイルの完了した棚卸の差と一致）だけ受け付ける
        var countItem = t.countId && completedItems.has(t.countId) ? completedItems.get(t.countId).get(t.productId) : undefined;
        var limitError = adjustLimitError(t, countItem);
        if (limitError) return '.quantity: ' + limitError;
        if (!knownProductIds.has(t.productId)) return '.productId: ファイルにも既存のデータにも無い商品を指しています';
        return null;
    });
    if (quantitySumExceedsSafe(transactions.out)) push('stock_transactions: 数量の合計が大きすぎます（' + Number.MAX_SAFE_INTEGER + ' を超えます）');
    var settings = normalizeImportSettings(data.settings, push);

    if (errors.length) return { valid: false, errors: errors };
    return {
        valid: true,
        errors: [],
        counts: {
            products: products.out.length,
            stock_transactions: transactions.out.length,
            inventory_counts: counts.out.length,
            settings: Object.keys(settings).length
        },
        data: {
            appName: 'tana',
            products: products.out,
            stock_transactions: transactions.out,
            inventory_counts: counts.out,
            settings: settings
        }
    };
}

// ============================================================
// 6. Code Generation
// ============================================================

/**
 * 次の商品コード "P-NNNN"（既存の P-NNNN の最大値＋1 を1回で求める。形の違うコードは数えない）
 * @param {Array} existingCodes - e.g. ["P-0001", "P-0003"]
 * @returns {string}
 * @throws 上限（P-9999）を超えるとき
 */
function generateProductCode(existingCodes) {
    var maxNum = 0;
    if (Array.isArray(existingCodes)) {
        existingCodes.forEach(function (code) {
            var match = typeof code === 'string' ? /^P-(\d{4})$/.exec(code) : null;
            if (match) {
                var num = parseInt(match[1], 10);
                if (num > maxNum) {
                    maxNum = num;
                }
            }
        });
    }
    var next = maxNum + 1;
    if (next > 9999) {
        throw new Error('商品コードが上限（P-9999）に達しました');
    }
    var padded = String(next);
    while (padded.length < 4) {
        padded = '0' + padded;
    }
    return 'P-' + padded;
}

// ============================================================
// 7. Formatting
// ============================================================

/**
 * 日付を "YYYY/MM/DD" にする。"YYYY-MM-DD" は地方時の日付として読む
 * @param {string|Date} dateStr
 * @returns {string}
 */
function formatDate(dateStr) {
    if (!dateStr) {
        return '---';
    }
    var d = dateStr instanceof Date ? dateStr : parseDateOnly(dateStr);
    if (!d && typeof dateStr === 'string' && !DATE_ONLY_RE.test(dateStr)) {
        d = new Date(dateStr);
    }
    if (!d || isNaN(d.getTime())) {
        return '---';
    }
    return formatLocalDate(d).replace(/-/g, '/');
}

/**
 * Format number with comma separators and yen prefix.
 * @param {number} amount
 * @returns {string}
 */
function formatCurrency(amount) {
    if (amount === null || amount === undefined || isNaN(Number(amount))) {
        return '\u00a50';
    }
    return '\u00a5' + formatAmount(amount);
}

/**
 * Escape HTML special chars: & < > " '
 * @param {*} str
 * @returns {string}
 */
function escapeHtml(str) {
    if (str === null || str === undefined) {
        return '';
    }
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ============================================================
// 8. Search/Filter/Sort
// ============================================================

/**
 * Search products by name, nameKana, productCode, or janCode (case-insensitive).
 * @param {Array} products
 * @param {string} query
 * @returns {Array}
 */
function searchProducts(products, query) {
    if (!Array.isArray(products) || !query || query.trim() === '') {
        return Array.isArray(products) ? products : [];
    }
    var q = query.toLowerCase();
    return products.filter(function (p) {
        var name = (p.name || '').toLowerCase();
        var kana = (p.nameKana || '').toLowerCase();
        var code = (p.productCode || '').toLowerCase();
        var jan = (p.janCode || '').toLowerCase();
        return name.indexOf(q) !== -1 || kana.indexOf(q) !== -1 || code.indexOf(q) !== -1 || jan.indexOf(q) !== -1;
    });
}

/**
 * Sort products by field.
 * @param {Array} products
 * @param {string} field - name, stock, category, price
 * @param {string} direction - "asc" or "desc"
 * @returns {Array}
 */
function sortProducts(products, field, direction) {
    if (!Array.isArray(products)) return [];
    var dir = direction === 'desc' ? -1 : 1;
    return products.slice().sort(function (a, b) {
        var aVal = a[field];
        var bVal = b[field];
        if (field === 'price') {
            aVal = a.defaultPrice;
            bVal = b.defaultPrice;
        }
        if (aVal === null || aVal === undefined) aVal = '';
        if (bVal === null || bVal === undefined) bVal = '';
        if (typeof aVal === 'string') {
            return dir * aVal.localeCompare(bVal);
        }
        if (aVal < bVal) return -1 * dir;
        if (aVal > bVal) return 1 * dir;
        return 0;
    });
}

/**
 * Filter products by category.
 * @param {Array} products
 * @param {string} category
 * @returns {Array}
 */
function filterByCategory(products, category) {
    if (!Array.isArray(products)) return [];
    if (!category || category === '' || category === 'all') {
        return products;
    }
    return products.filter(function (p) {
        return p.category === category;
    });
}

// ============================================================
// 9. Report Building
// ============================================================

/**
 * Build stock summary report.
 * @param {Array} products
 * @param {Array} transactions
 * @param {*} [threshold] - 在庫設定の lowStockThreshold（resolveMinStock を見る）
 * @returns {Array} status は zero（欠品）・low（不足）・normal（正常）
 */
function buildStockSummaryReport(products, transactions, threshold) {
    if (!Array.isArray(products)) return [];
    var stockMap = buildStockMap(transactions);
    var txByProduct = groupTransactionsByProduct(transactions);
    return products.map(function (p) {
        var currentStock = stockMap[p.id] !== undefined ? stockMap[p.id] : 0;
        var minStock = resolveMinStock(p, threshold);
        var status = getStockStatus(currentStock, minStock);
        var productTx = txByProduct[p.id] || [];
        return {
            productId: p.id,
            productName: p.name,
            productCode: p.productCode || '',
            category: p.category,
            currentStock: currentStock,
            minStock: minStock,
            unit: p.unit || '',
            status: status === 'out' ? 'zero' : status,
            // 在庫金額の列と在庫金額順の並べ替えは、この同じ値を使う（表示と並びを食い違わせない）
            stockValue: calculateStockValue(productTx),
            hasUnitCost: hasReceiveUnitCost(productTx)
        };
    });
}

/** 取引を商品 id ごとに分ける（プロトタイプを持たない辞書） */
function groupTransactionsByProduct(transactions) {
    var grouped = Object.create(null);
    if (!Array.isArray(transactions)) return grouped;
    transactions.forEach(function (tx) {
        if (!tx || typeof tx.productId !== 'string') return;
        (grouped[tx.productId] = grouped[tx.productId] || []).push(tx);
    });
    return grouped;
}

/**
 * 仕入単価の入った入庫（数量が正）が1件でもあるか。単価 0 も「入れた単価」として数える（空欄の null とは分ける）
 * @param {Array} transactions - 1商品の取引
 * @returns {boolean}
 */
function hasReceiveUnitCost(transactions) {
    if (!Array.isArray(transactions)) return false;
    return transactions.some(function (tx) {
        return !!tx && tx.transactionType === 'receive' && quantityOf(tx) > 0
            && typeof tx.unitCost === 'number' && Number.isFinite(tx.unitCost);
    });
}

/** 在庫があるのに仕入単価が1件も無い商品の、在庫金額の欄の文字 */
var STOCK_VALUE_NO_COST_LABEL = '単価なし';

/**
 * 在庫一覧レポートの在庫金額の欄の文字。金額は formatAmount（3桁区切り・小数は丸めない）＋「 円」。
 * 在庫が 0 以下なら 0 円（マイナスの金額は出さない）。在庫があって単価が1件も無ければ「単価なし」
 * @param {{currentStock: number, stockValue: number, hasUnitCost: boolean}} row - buildStockSummaryReport の行
 * @returns {string}
 */
function formatStockValue(row) {
    var r = row || {};
    var stock = Number(r.currentStock);
    if (!(stock > 0)) return '0 円';
    if (!r.hasUnitCost) return STOCK_VALUE_NO_COST_LABEL;
    return formatAmount(r.stockValue) + ' 円';
}

/**
 * Filter transactions and enrich with product info.
 * @param {Array} transactions
 * @param {Array} products
 * @param {object} filters - {startDate, endDate, dateFrom, dateTo, productId, transactionType}
 * @returns {Array}
 */
function buildTransactionReport(transactions, products, filters) {
    if (!Array.isArray(transactions)) return [];
    var productMap = Object.create(null);
    if (Array.isArray(products)) {
        products.forEach(function(p) { if (p && typeof p.id === 'string') productMap[p.id] = p; });
    }
    filters = filters || {};
    var startDate = filters.startDate || filters.dateFrom || '';
    var endDate = filters.endDate || filters.dateTo || '';
    var filtered = transactions.filter(function (tx) {
        if (filters.productId && tx.productId !== filters.productId) return false;
        if (filters.transactionType && tx.transactionType !== filters.transactionType) return false;
        if (startDate && tx.date < startDate) return false;
        if (endDate && tx.date > endDate) return false;
        return true;
    });
    filtered.sort(function(a, b) {
        if (a.date !== b.date) return b.date < a.date ? -1 : b.date > a.date ? 1 : 0;
        return ((b.createdAt || '') < (a.createdAt || '')) ? -1
            : ((b.createdAt || '') > (a.createdAt || '')) ? 1 : 0;
    });
    return filtered.map(function(tx) {
        var p = productMap[tx.productId];
        return {
            id: tx.id,
            productId: tx.productId,
            productName: p ? p.name : '(不明)',
            productCode: p ? (p.productCode || '') : '',
            transactionType: tx.transactionType,
            quantity: tx.quantity,
            date: tx.date,
            lotNumber: tx.lotNumber || '',
            expiryDate: tx.expiryDate || '',
            notes: tx.notes || ''
        };
    });
}

/**
 * 使用期限レポート。期限管理する商品について、FEFO で割り当てた残量が正で期限のあるロットだけを並べる
 * status: expired（期限日 < 基準日）/ warning（基準日 <= 期限日 <= 基準日 + アラート日数）/ normal
 * @param {Array} transactions
 * @param {Array} products
 * @param {Date|string} [refDate] - 基準日（省略時は今日）
 * @param {number} [defaultAlertDays] - 在庫設定の expiryWarningDays
 * @returns {Array}
 */
function buildExpiryReport(transactions, products, refDate, defaultAlertDays) {
    if (!Array.isArray(transactions) || !Array.isArray(products)) return [];
    var ref = refDate === undefined ? new Date() : refDate;
    var productMap = Object.create(null);
    products.forEach(function(p) { if (p && p.trackExpiry && typeof p.id === 'string') productMap[p.id] = p; });
    var lotMap = buildLotBalanceMap(transactions.filter(function (tx) {
        return tx && typeof tx.productId === 'string' && productMap[tx.productId];
    }));
    var rows = [];
    Object.keys(lotMap).forEach(function (pid) {
        var p = productMap[pid];
        var alertDays = resolveExpiryAlertDays(p, defaultAlertDays);
        lotMap[pid].forEach(function (lot) {
            if (!lot.expiryDate) return;
            var status = getExpiryStatus(lot.expiryDate, alertDays, ref);
            rows.push({
                productId: pid,
                productName: p.name || '',
                lotNumber: lot.lotNumber,
                expiryDate: lot.expiryDate,
                quantity: lot.quantity,
                daysUntil: daysUntilExpiry(lot.expiryDate, ref),
                status: status === 'ok' ? 'normal' : status
            });
        });
    });
    return rows.sort(function(a, b) {
        if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
        return String(a.productName).localeCompare(String(b.productName));
    });
}

/**
 * Build variance report from inventory count.
 * @param {object} inventoryCount - {countDate, status, items: [{productName, systemQuantity, actualQuantity}]}
 * @returns {object}
 */
function buildVarianceReport(inventoryCount) {
    if (!inventoryCount) {
        return { countDate: null, status: null, items: [], summary: {} };
    }
    var items = Array.isArray(inventoryCount.items) ? inventoryCount.items : [];
    var report = generateVarianceReport(items);
    return {
        countDate: inventoryCount.countDate || null,
        status: inventoryCount.status || null,
        items: report.items,
        summary: {
            totalItems: report.totalItems,
            countedItems: report.countedItems,
            discrepancies: report.discrepancies,
            totalVariancePositive: report.totalVariancePositive,
            totalVarianceNegative: report.totalVarianceNegative
        }
    };
}

// ============================================================
// 10. Category Label
// ============================================================

/**
 * Convert category internal value to Japanese label.
 * @param {string} category
 * @returns {string}
 */
function getCategoryLabel(category) {
    var labels = { consumable: '消耗品', retail: '物販' };
    if (typeof category === 'string' && hasOwn(labels, category)) return labels[category];
    return category || '';
}

// ============================================================
// Module Export (Node.js and Browser)
// ============================================================

var TanaCalcExports = {
    TRANSACTION_TYPES: TRANSACTION_TYPES,
    FORM_TRANSACTION_TYPES: FORM_TRANSACTION_TYPES,
    OUTGOING_TYPES: OUTGOING_TYPES,
    MAX_EXPIRY_ALERT_DAYS: MAX_EXPIRY_ALERT_DAYS,
    MAX_QUANTITY: MAX_QUANTITY,
    MAX_AMOUNT: MAX_AMOUNT,
    DEFAULT_EXPIRY_ALERT_DAYS: DEFAULT_EXPIRY_ALERT_DAYS,
    IMPORT_MAX_FILE_BYTES: IMPORT_MAX_FILE_BYTES,
    IMPORT_MAX_COUNTS: IMPORT_MAX_COUNTS,
    quantityOf: quantityOf,
    calculateCurrentStock: calculateCurrentStock,
    buildStockMap: buildStockMap,
    calculateLotBalances: calculateLotBalances,
    calculateStockByLot: calculateStockByLot,
    buildLotBalanceMap: buildLotBalanceMap,
    calculateStockValue: calculateStockValue,
    parseDateOnly: parseDateOnly,
    isValidDateString: isValidDateString,
    formatLocalDate: formatLocalDate,
    daysUntilExpiry: daysUntilExpiry,
    resolveExpiryAlertDays: resolveExpiryAlertDays,
    resolveMinStock: resolveMinStock,
    isBelowMinStock: isBelowMinStock,
    getStockStatus: getStockStatus,
    getExpiryStatus: getExpiryStatus,
    getExpiringItems: getExpiringItems,
    sortByExpiry: sortByExpiry,
    calculateVariance: calculateVariance,
    generateVarianceReport: generateVarianceReport,
    buildAdjustmentTransactions: buildAdjustmentTransactions,
    getLowStockAlerts: getLowStockAlerts,
    getExpiryAlerts: getExpiryAlerts,
    validateProduct: validateProduct,
    validateTransaction: validateTransaction,
    validateJanCode: validateJanCode,
    parseQuantityInput: parseQuantityInput,
    parseAmountInput: parseAmountInput,
    parsePriceInput: parsePriceInput,
    formatPlainNumber: formatPlainNumber,
    formatAmount: formatAmount,
    isSafePhotoDataUrl: isSafePhotoDataUrl,
    normalizeInventorySettings: normalizeInventorySettings,
    validateSettingValue: validateSettingValue,
    validateCountCompletion: validateCountCompletion,
    findStockOverflow: findStockOverflow,
    isStockOverflow: isStockOverflow,
    isOverflowCorrection: isOverflowCorrection,
    findUnjustifiedOverLimit: findUnjustifiedOverLimit,
    quantitySumExceedsSafe: quantitySumExceedsSafe,
    findDuplicateCountItems: findDuplicateCountItems,
    resolveDuplicateCountItem: resolveDuplicateCountItem,
    MAX_STOCK: MAX_STOCK,
    MAX_ADJUST_QUANTITY: MAX_ADJUST_QUANTITY,
    checkImportFileSize: checkImportFileSize,
    validateImportData: validateImportData,
    generateProductCode: generateProductCode,
    formatDate: formatDate,
    formatCurrency: formatCurrency,
    escapeHtml: escapeHtml,
    searchProducts: searchProducts,
    sortProducts: sortProducts,
    filterByCategory: filterByCategory,
    buildStockSummaryReport: buildStockSummaryReport,
    hasReceiveUnitCost: hasReceiveUnitCost,
    formatStockValue: formatStockValue,
    STOCK_VALUE_NO_COST_LABEL: STOCK_VALUE_NO_COST_LABEL,
    buildTransactionReport: buildTransactionReport,
    buildExpiryReport: buildExpiryReport,
    buildVarianceReport: buildVarianceReport,
    getCategoryLabel: getCategoryLabel
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = TanaCalcExports;
} else {
    window.TanaCalc = TanaCalcExports;
}
