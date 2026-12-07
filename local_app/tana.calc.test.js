const TanaCalc = require('./tana.calc.js');

// ============================================================
// 1. Stock Calculation (UT-STK-001~012)
// ============================================================

describe('在庫計算', () => {
    test('UT-STK-001: 入庫のみ → 正の在庫数', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(10);
    });

    test('UT-STK-002: 入庫+使用 → 差分', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 },
            { transactionType: 'use', quantity: -3 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(7);
    });

    test('UT-STK-003: 入庫+販売 → 差分', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 },
            { transactionType: 'sell', quantity: -2 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(8);
    });

    test('UT-STK-004: 入庫+廃棄 → 差分', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 },
            { transactionType: 'dispose', quantity: -1 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(9);
    });

    test('UT-STK-005: 入庫+調整 → 調整後', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 },
            { transactionType: 'adjust', quantity: -3 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(7);
    });

    test('UT-STK-006: 空配列 → 0', () => {
        expect(TanaCalc.calculateCurrentStock([])).toBe(0);
    });

    test('UT-STK-007: 出庫が入庫を超える → 負の値', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 3 },
            { transactionType: 'use', quantity: -10 }
        ];
        expect(TanaCalc.calculateCurrentStock(transactions)).toBe(-7);
    });

    test('UT-STK-008: calculateStockByLot 異なるロットの在庫計算', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10, lotNumber: 'LOT-A', expiryDate: '2025-06-01' },
            { transactionType: 'receive', quantity: 5, lotNumber: 'LOT-B', expiryDate: '2025-12-01' },
            { transactionType: 'use', quantity: -3, lotNumber: 'LOT-A' }
        ];
        const result = TanaCalc.calculateStockByLot(transactions);
        expect(result).toHaveLength(2);
        const lotA = result.find(l => l.lotNumber === 'LOT-A');
        const lotB = result.find(l => l.lotNumber === 'LOT-B');
        expect(lotA.quantity).toBe(7);
        expect(lotA.expiryDate).toBe('2025-06-01');
        expect(lotB.quantity).toBe(5);
        expect(lotB.expiryDate).toBe('2025-12-01');
    });

    test('UT-STK-009: calculateStockByLot ロット番号なし', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10 },
            { transactionType: 'use', quantity: -3 }
        ];
        const result = TanaCalc.calculateStockByLot(transactions);
        expect(result).toHaveLength(1);
        expect(result[0].lotNumber).toBe('');
        expect(result[0].quantity).toBe(7);
    });

    test('UT-STK-010: calculateStockValue 基本計算', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10, unitCost: 100 },
            { transactionType: 'use', quantity: -3 }
        ];
        // remaining = 7, avgCost = 100, value = 700
        expect(TanaCalc.calculateStockValue(transactions)).toBe(700);
    });

    test('UT-STK-011: calculateStockValue 複数入庫単価の加重平均', () => {
        const transactions = [
            { transactionType: 'receive', quantity: 10, unitCost: 100 },
            { transactionType: 'receive', quantity: 10, unitCost: 200 },
            { transactionType: 'use', quantity: -5 }
        ];
        // totalReceived = 20, totalCost = 1000+2000 = 3000, avgCost = 150
        // remaining = 15, value = 15 * 150 = 2250
        expect(TanaCalc.calculateStockValue(transactions)).toBe(2250);
    });

    test('UT-STK-012: calculateStockValue 空配列 → 0', () => {
        expect(TanaCalc.calculateStockValue([])).toBe(0);
    });
});

// ============================================================
// 2. Expiry Management (UT-EXP-001~010)
// ============================================================

describe('期限管理', () => {
    // new Date('2025-01-01') は UTC の0時なので、西側のタイムゾーンでは前日になる。地方時の日付で作る
    const refDate = new Date(2025, 0, 1);

    test('UT-EXP-001: 期限が30日以上先 → "ok"', () => {
        expect(TanaCalc.getExpiryStatus('2025-03-01', 30, refDate)).toBe('ok');
    });

    test('UT-EXP-002: 期限がちょうどalertDays → "warning"', () => {
        // refDate=2025-01-01, alertDays=30 → warningDate=2025-01-31
        // expiry=2025-01-31 <= warningDate → warning
        expect(TanaCalc.getExpiryStatus('2025-01-31', 30, refDate)).toBe('warning');
    });

    test('UT-EXP-003: 期限がalertDays未満 → "warning"', () => {
        // refDate=2025-01-01, alertDays=30 → warningDate=2025-01-31
        // expiry=2025-01-15 <= warningDate → warning
        expect(TanaCalc.getExpiryStatus('2025-01-15', 30, refDate)).toBe('warning');
    });

    test('UT-EXP-004: 期限が当日 → "warning"', () => {
        // refDate=2025-01-01, alertDays=30 → warningDate=2025-01-31
        // expiry=2025-01-01: expiry < ref? No (equal). expiry <= warningDate? Yes → warning
        expect(TanaCalc.getExpiryStatus('2025-01-01', 30, refDate)).toBe('warning');
    });

    test('UT-EXP-005: 期限切れ → "expired"', () => {
        expect(TanaCalc.getExpiryStatus('2024-12-31', 30, refDate)).toBe('expired');
    });

    test('UT-EXP-006: カスタムalertDays(60) → 正しい判定', () => {
        // refDate=2025-01-01, alertDays=60 → warningDate=2025-03-02
        // expiry=2025-02-15 <= warningDate → warning
        expect(TanaCalc.getExpiryStatus('2025-02-15', 60, refDate)).toBe('warning');
        // expiry=2025-03-15 → ok
        expect(TanaCalc.getExpiryStatus('2025-03-15', 60, refDate)).toBe('ok');
    });

    test('UT-EXP-007: getExpiringItems 正しくフィルタリング', () => {
        const stockByLot = [
            { lotNumber: 'L1', expiryDate: '2025-06-01', quantity: 5, productId: 'P1' },  // ok
            { lotNumber: 'L2', expiryDate: '2025-01-15', quantity: 3, productId: 'P2' },  // warning
            { lotNumber: 'L3', expiryDate: '2024-12-01', quantity: 2, productId: 'P3' }   // expired
        ];
        const result = TanaCalc.getExpiringItems(stockByLot, 30, refDate);
        expect(result).toHaveLength(2);
        expect(result[0].status).toBe('warning');
        expect(result[0].lotNumber).toBe('L2');
        expect(result[1].status).toBe('expired');
        expect(result[1].lotNumber).toBe('L3');
    });

    test('UT-EXP-008: getExpiringItems 全てok → 空配列', () => {
        const stockByLot = [
            { lotNumber: 'L1', expiryDate: '2025-06-01', quantity: 5, productId: 'P1' },
            { lotNumber: 'L2', expiryDate: '2025-12-01', quantity: 3, productId: 'P2' }
        ];
        const result = TanaCalc.getExpiringItems(stockByLot, 30, refDate);
        expect(result).toHaveLength(0);
    });

    test('UT-EXP-009: sortByExpiry 昇順ソート', () => {
        const items = [
            { expiryDate: '2025-06-01' },
            { expiryDate: '2025-01-01' },
            { expiryDate: '2025-03-01' },
            { expiryDate: null }
        ];
        const result = TanaCalc.sortByExpiry(items);
        expect(result[0].expiryDate).toBe('2025-01-01');
        expect(result[1].expiryDate).toBe('2025-03-01');
        expect(result[2].expiryDate).toBe('2025-06-01');
        expect(result[3].expiryDate).toBeNull();
    });

    test('UT-EXP-010: null/空の期限 → "ok"', () => {
        expect(TanaCalc.getExpiryStatus(null, 30, refDate)).toBe('ok');
        expect(TanaCalc.getExpiryStatus('', 30, refDate)).toBe('ok');
    });
});

// ============================================================
// 3. JAN Code (UT-JAN-001~012)
// ============================================================

describe('JANコード検証', () => {
    test('UT-JAN-001: 有効なJAN-13 "4901234567894" → valid', () => {
        expect(TanaCalc.validateJanCode('4901234567894')).toEqual({ valid: true });
    });

    test('UT-JAN-002: 有効なJAN-8 "49123456" → valid', () => {
        // JAN-8 check: 4*3+9*1+1*3+2*1+3*3+4*1+5*3 = 12+9+3+2+9+4+15 = 54
        // check = (10 - 54%10) % 10 = 6, str[7] = '6' → valid
        expect(TanaCalc.validateJanCode('49123456')).toEqual({ valid: true });
    });

    test('UT-JAN-003: 無効なJAN-13チェックディジット "4901234567890" → invalid', () => {
        expect(TanaCalc.validateJanCode('4901234567890')).toEqual({ valid: false });
    });

    test('UT-JAN-004: 無効なJAN-8チェックディジット "49123450" → invalid', () => {
        expect(TanaCalc.validateJanCode('49123450')).toEqual({ valid: false });
    });

    test('UT-JAN-005: 12桁 → invalid', () => {
        expect(TanaCalc.validateJanCode('490123456789')).toEqual({ valid: false });
    });

    test('UT-JAN-006: 14桁 → invalid', () => {
        expect(TanaCalc.validateJanCode('49012345678901')).toEqual({ valid: false });
    });

    test('UT-JAN-007: 英字混在 → invalid', () => {
        expect(TanaCalc.validateJanCode('490123456789A')).toEqual({ valid: false });
    });

    test('UT-JAN-008: 空文字 → valid', () => {
        expect(TanaCalc.validateJanCode('')).toEqual({ valid: true });
    });

    test('UT-JAN-009: null → valid', () => {
        expect(TanaCalc.validateJanCode(null)).toEqual({ valid: true });
    });

    test('UT-JAN-010: オールゼロ "00000000" → valid', () => {
        // JAN-8: 0*3+0*1+0*3+0*1+0*3+0*1+0*3 = 0, check = (10-0)%10 = 0, str[7]='0' → valid
        expect(TanaCalc.validateJanCode('00000000')).toEqual({ valid: true });
    });

    test('UT-JAN-011: 9桁 → invalid', () => {
        expect(TanaCalc.validateJanCode('123456789')).toEqual({ valid: false });
    });

    test('UT-JAN-012: ハイフン入り "490-123-456" → invalid', () => {
        expect(TanaCalc.validateJanCode('490-123-456')).toEqual({ valid: false });
    });
});

// ============================================================
// 4. Inventory Count (UT-CNT-001~008)
// ============================================================

describe('棚卸計算', () => {
    test('UT-CNT-001: calculateVariance 差異なし → 0', () => {
        expect(TanaCalc.calculateVariance(10, 10)).toBe(0);
    });

    test('UT-CNT-002: 実数 > システム数 → 正の値', () => {
        expect(TanaCalc.calculateVariance(10, 15)).toBe(5);
    });

    test('UT-CNT-003: 実数 < システム数 → 負の値', () => {
        expect(TanaCalc.calculateVariance(10, 7)).toBe(-3);
    });

    test('UT-CNT-004: generateVarianceReport 差異ありなし混在', () => {
        const countItems = [
            { productId: 'P1', productName: '商品A', systemQuantity: 10, actualQuantity: 10 },
            { productId: 'P2', productName: '商品B', systemQuantity: 5, actualQuantity: 8 },
            { productId: 'P3', productName: '商品C', systemQuantity: 20, actualQuantity: 17 }
        ];
        const report = TanaCalc.generateVarianceReport(countItems);
        expect(report.totalItems).toBe(3);
        expect(report.countedItems).toBe(3);
        expect(report.discrepancies).toBe(2);
        expect(report.totalVariancePositive).toBe(3);
        expect(report.totalVarianceNegative).toBe(-3);
        expect(report.items).toHaveLength(3);
        expect(report.items[0].variance).toBe(0);
        expect(report.items[1].variance).toBe(3);
        expect(report.items[2].variance).toBe(-3);
    });

    test('UT-CNT-005: generateVarianceReport 全て一致 → discrepancies=0', () => {
        const countItems = [
            { productId: 'P1', productName: '商品A', systemQuantity: 10, actualQuantity: 10 },
            { productId: 'P2', productName: '商品B', systemQuantity: 5, actualQuantity: 5 }
        ];
        const report = TanaCalc.generateVarianceReport(countItems);
        expect(report.discrepancies).toBe(0);
        expect(report.totalVariancePositive).toBe(0);
        expect(report.totalVarianceNegative).toBe(0);
    });

    test('UT-CNT-006: generateVarianceReport 未カウント品(actualQuantityがnull/undefined)', () => {
        const countItems = [
            { productId: 'P1', productName: '商品A', systemQuantity: 10, actualQuantity: 10 },
            { productId: 'P2', productName: '商品B', systemQuantity: 5, actualQuantity: null },
            { productId: 'P3', productName: '商品C', systemQuantity: 8, actualQuantity: undefined }
        ];
        const report = TanaCalc.generateVarianceReport(countItems);
        expect(report.totalItems).toBe(3);
        expect(report.countedItems).toBe(1);
        // null/undefined actualQuantity → variance = 0 - systemQuantity = negative
        // P2: variance = 0 - 5 = -5 (discrepancy)
        // P3: variance = 0 - 8 = -8 (discrepancy)
        expect(report.discrepancies).toBe(2);
    });

    test('UT-CNT-007: buildAdjustmentTransactions 差異があるもののみ', () => {
        const countItems = [
            { productId: 'P1', systemQuantity: 10, actualQuantity: 10 },
            { productId: 'P2', systemQuantity: 5, actualQuantity: 8 },
            { productId: 'P3', systemQuantity: 20, actualQuantity: 17 }
        ];
        const result = TanaCalc.buildAdjustmentTransactions(countItems, '2025-01-15');
        expect(result).toHaveLength(2);
        expect(result[0]).toEqual({
            productId: 'P2',
            transactionType: 'adjust',
            quantity: 3,
            date: '2025-01-15',
            notes: '棚卸調整'
        });
        expect(result[1]).toEqual({
            productId: 'P3',
            transactionType: 'adjust',
            quantity: -3,
            date: '2025-01-15',
            notes: '棚卸調整'
        });
    });

    test('UT-CNT-008: buildAdjustmentTransactions 差異なし → 空配列', () => {
        const countItems = [
            { productId: 'P1', systemQuantity: 10, actualQuantity: 10 },
            { productId: 'P2', systemQuantity: 5, actualQuantity: 5 }
        ];
        const result = TanaCalc.buildAdjustmentTransactions(countItems, '2025-01-15');
        expect(result).toHaveLength(0);
    });
});

// ============================================================
// 5. Product Validation (UT-VP-001~015)
// ============================================================

describe('商品バリデーション', () => {
    const validProduct = {
        name: 'テスト商品',
        category: 'consumable'
    };

    test('UT-VP-001: 有効な最小限の商品 → valid', () => {
        const result = TanaCalc.validateProduct(validProduct);
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
    });

    test('UT-VP-002: 空の商品名 → invalid "商品名は必須です"', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, name: '' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('商品名は必須です');
    });

    test('UT-VP-003: 商品名100文字超 → invalid', () => {
        const longName = 'あ'.repeat(101);
        const result = TanaCalc.validateProduct({ ...validProduct, name: longName });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('商品名は100文字以内で入力してください');
    });

    test('UT-VP-004: 無効なカテゴリ → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, category: 'invalid' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('カテゴリは「consumable」または「retail」を指定してください');
    });

    test('UT-VP-005: カテゴリ "consumable" → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, category: 'consumable' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-006: カテゴリ "retail" → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, category: 'retail' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-007: 無効なJANコード → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, janCode: '1234567890123' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('JANコードが不正です');
    });

    test('UT-VP-008: 有効なJANコード → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, janCode: '4901234567894' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-009: 負の販売価格 → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, defaultPrice: -100 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('販売価格は0以上の数値を入力してください');
    });

    test('UT-VP-010: 負の原価 → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, costPrice: -50 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('原価は0以上の数値を入力してください');
    });

    test('UT-VP-011: 負の最小在庫数 → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, minStock: -1 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('最小在庫数は0以上の数値を入力してください');
    });

    test('UT-VP-012: expiryAlertDays = 0 → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, expiryAlertDays: 0 });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-013: expiryAlertDays < 0 → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, expiryAlertDays: -1 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('期限アラート日数は0以上の数値を入力してください');
    });

    test('UT-VP-014: nameKanaにカタカナ → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'テストショウヒン' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('ふりがなに使用できない文字が含まれています');
    });

    test('UT-VP-016: nameKanaに数字を含む → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'せいりんはり 15' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-017: nameKanaに英字・ハイフンを含む → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'せいりんはり j-15' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-018: nameKanaに中黒を含む → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'ぐるこさみん・こんどろいちん' });
        expect(result.valid).toBe(true);
    });

    test('UT-VP-019: nameKanaに漢字 → invalid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'テスト商品' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('ふりがなに使用できない文字が含まれています');
    });

    test('UT-VP-015: nameKanaにひらがな → valid', () => {
        const result = TanaCalc.validateProduct({ ...validProduct, nameKana: 'てすとしょうひん' });
        expect(result.valid).toBe(true);
    });
});

// ============================================================
// 6. Transaction Validation (UT-VT-001~010)
// ============================================================

describe('取引バリデーション', () => {
    const validTransaction = {
        productId: 'P-0001',
        transactionType: 'receive',
        quantity: 10,
        date: '2025-01-15'
    };

    test('UT-VT-001: 有効な入庫取引 → valid', () => {
        const result = TanaCalc.validateTransaction(validTransaction);
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
    });

    test('UT-VT-002: productIdなし → invalid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, productId: '' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('商品IDは必須です');
    });

    test('UT-VT-003: 無効な取引種別 → invalid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, transactionType: 'invalid' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('取引種別が不正です（receive, use, sell, adjust, dispose）');
    });

    test('UT-VT-004: 数量0 → invalid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, quantity: 0 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('数量は0以外の数値を入力してください');
    });

    test('UT-VT-005: 空の日付 → invalid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, date: '' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('日付は必須です');
    });

    test('UT-VT-006: 不正な日付形式 → invalid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, date: '2025/01/15' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('日付はYYYY-MM-DD形式で入力してください');
    });

    test('UT-VT-007: ロット番号付き → valid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, lotNumber: 'LOT-001' });
        expect(result.valid).toBe(true);
    });

    test('UT-VT-008: 入庫に単価付き → valid', () => {
        const result = TanaCalc.validateTransaction({ ...validTransaction, unitCost: 500 });
        expect(result.valid).toBe(true);
    });

    test('UT-VT-009: 全有効取引種別 → 各valid', () => {
        // 保存形式: 入庫は正、使用・販売・廃棄は負、調整は0以外
        const cases = [['receive', 10], ['use', -10], ['sell', -10], ['adjust', 10], ['adjust', -10], ['dispose', -10]];
        cases.forEach(([type, quantity]) => {
            const result = TanaCalc.validateTransaction({ ...validTransaction, transactionType: type, quantity });
            expect(result.valid).toBe(true);
        });
    });

    test('UT-VT-010: 備考1000文字超 → invalid', () => {
        const longNotes = 'あ'.repeat(1001);
        const result = TanaCalc.validateTransaction({ ...validTransaction, notes: longNotes });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('備考は1000文字以内で入力してください');
    });
});

// ============================================================
// 7. Import Validation (UT-IMP-001~008)
// ============================================================

describe('インポートバリデーション', () => {
    const validImportData = {
        appName: 'tana',
        products: [{ id: 'P-0001', name: '商品A', category: 'consumable' }],
        stock_transactions: [],
        inventory_counts: [],
        settings: {}
    };

    test('UT-IMP-001: 有効なインポートデータ → valid', () => {
        const result = TanaCalc.validateImportData(validImportData);
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
    });

    test('UT-IMP-002: 不正なappName → invalid', () => {
        const result = TanaCalc.validateImportData({ ...validImportData, appName: 'other' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('appNameが"tana"ではありません');
    });

    test('UT-IMP-003: null → invalid', () => {
        const result = TanaCalc.validateImportData(null);
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('インポートデータが空です');
    });

    test('UT-IMP-004: productsが配列でない → invalid', () => {
        const result = TanaCalc.validateImportData({ ...validImportData, products: 'not array' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('productsが配列ではありません');
    });

    test('UT-IMP-005: stock_transactionsが配列でない → invalid', () => {
        const result = TanaCalc.validateImportData({ ...validImportData, stock_transactions: 'not array' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('stock_transactionsが配列ではありません');
    });

    test('UT-IMP-006: inventory_countsが配列でない → invalid', () => {
        const result = TanaCalc.validateImportData({ ...validImportData, inventory_counts: 'not array' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('inventory_countsが配列ではありません');
    });

    test('UT-IMP-007: productにidがない → invalid', () => {
        const data = { ...validImportData, products: [{ name: '商品A' }] };
        const result = TanaCalc.validateImportData(data);
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('products[0]にidがありません');
    });

    test('UT-IMP-008: settingsがオブジェクトでない → invalid', () => {
        const result = TanaCalc.validateImportData({ ...validImportData, settings: 'not object' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('settingsはオブジェクトまたは配列である必要があります');
    });

    test('UT-IMP-009: settingsが配列形式 → valid（後方互換）', () => {
        const data = { ...validImportData, settings: [{ id: 'clinic_info', value: {} }] };
        const result = TanaCalc.validateImportData(data);
        expect(result.valid).toBe(true);
    });
});

// ============================================================
// 8. Product Code Generation (UT-PC-001~006)
// ============================================================

describe('商品コード生成', () => {
    test('UT-PC-001: 既存なし → "P-0001"', () => {
        expect(TanaCalc.generateProductCode([])).toBe('P-0001');
    });

    test('UT-PC-002: ["P-0001","P-0002"] → "P-0003"', () => {
        expect(TanaCalc.generateProductCode(['P-0001', 'P-0002'])).toBe('P-0003');
    });

    test('UT-PC-003: ["P-0001","P-0005"] → "P-0006" (欠番あり)', () => {
        expect(TanaCalc.generateProductCode(['P-0001', 'P-0005'])).toBe('P-0006');
    });

    test('UT-PC-004: null/undefined → "P-0001"', () => {
        expect(TanaCalc.generateProductCode(null)).toBe('P-0001');
        expect(TanaCalc.generateProductCode(undefined)).toBe('P-0001');
    });

    test('UT-PC-005: 不正なコード混在 → 無視して生成', () => {
        expect(TanaCalc.generateProductCode(['invalid', 'P-0003', 'abc'])).toBe('P-0004');
    });

    test('UT-PC-006: ["P-9999"] → throws', () => {
        expect(() => TanaCalc.generateProductCode(['P-9999'])).toThrow('商品コードが上限（P-9999）に達しました');
    });
});

// ============================================================
// 9. Dashboard (UT-DSH-001~004)
// ============================================================

describe('ダッシュボード', () => {
    test('UT-DSH-001: getLowStockAlerts 在庫不足を検出 (stock=2, minStock=5)', () => {
        const products = [
            { id: 'P1', name: '商品A', minStock: 5 },
            { id: 'P2', name: '商品B', minStock: 3 }
        ];
        const stockMap = { P1: 2, P2: 10 };
        const result = TanaCalc.getLowStockAlerts(products, stockMap);
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('P1');
    });

    test('UT-DSH-002: getLowStockAlerts 全て十分 → 空配列', () => {
        const products = [
            { id: 'P1', name: '商品A', minStock: 5 },
            { id: 'P2', name: '商品B', minStock: 3 }
        ];
        const stockMap = { P1: 10, P2: 10 };
        const result = TanaCalc.getLowStockAlerts(products, stockMap);
        expect(result).toHaveLength(0);
    });

    test('UT-DSH-003: getExpiryAlerts 期限切れ・警告を検出', () => {
        const products = [
            { id: 'P1', expiryAlertDays: 30 },
            { id: 'P2', expiryAlertDays: 30 }
        ];
        // Use dates far in the past (expired) and far in the future (ok)
        const stockByLotMap = {
            P1: [{ lotNumber: 'L1', expiryDate: '2020-01-01', quantity: 5 }],
            P2: [{ lotNumber: 'L2', expiryDate: '2099-12-31', quantity: 3 }]
        };
        const result = TanaCalc.getExpiryAlerts(stockByLotMap, products);
        expect(result).toHaveLength(1);
        expect(result[0].status).toBe('expired');
        expect(result[0].productId).toBe('P1');
    });

    test('UT-DSH-004: getExpiryAlerts 期限問題なし → 空配列', () => {
        const products = [
            { id: 'P1', expiryAlertDays: 30 }
        ];
        const stockByLotMap = {
            P1: [{ lotNumber: 'L1', expiryDate: '2099-12-31', quantity: 5 }]
        };
        const result = TanaCalc.getExpiryAlerts(stockByLotMap, products);
        expect(result).toHaveLength(0);
    });
});

// ============================================================
// 10. Utilities (UT-UTL-001~012)
// ============================================================

describe('ユーティリティ', () => {
    test('UT-UTL-001: escapeHtml 通常文字列', () => {
        expect(TanaCalc.escapeHtml('hello')).toBe('hello');
    });

    test('UT-UTL-002: escapeHtml "&" → "&amp;"', () => {
        expect(TanaCalc.escapeHtml('a&b')).toBe('a&amp;b');
    });

    test('UT-UTL-003: escapeHtml "<" → "&lt;"', () => {
        expect(TanaCalc.escapeHtml('<script>')).toBe('&lt;script&gt;');
    });

    test('UT-UTL-004: escapeHtml \'"\' → "&quot;"', () => {
        expect(TanaCalc.escapeHtml('say "hello"')).toBe('say &quot;hello&quot;');
    });

    test('UT-UTL-005: escapeHtml null → 空文字', () => {
        expect(TanaCalc.escapeHtml(null)).toBe('');
    });

    test('UT-UTL-006: escapeHtml undefined → 空文字', () => {
        expect(TanaCalc.escapeHtml(undefined)).toBe('');
    });

    test('UT-UTL-007: escapeHtml 数値 → 文字列化', () => {
        expect(TanaCalc.escapeHtml(123)).toBe('123');
    });

    test('UT-UTL-008: formatCurrency カンマ区切り (1234567 → "¥1,234,567")', () => {
        expect(TanaCalc.formatCurrency(1234567)).toBe('\u00a51,234,567');
    });

    test('UT-UTL-009: formatCurrency(0) → "¥0"', () => {
        expect(TanaCalc.formatCurrency(0)).toBe('\u00a50');
    });

    test('UT-UTL-010: formatDate("2025-01-15") → "2025/01/15"', () => {
        expect(TanaCalc.formatDate('2025-01-15')).toBe('2025/01/15');
    });

    test('UT-UTL-011: formatDate("invalid") → "---"', () => {
        expect(TanaCalc.formatDate('invalid')).toBe('---');
    });

    test('UT-UTL-012: searchProducts 名前/カナ/JANでマッチ', () => {
        const products = [
            { name: 'コピー用紙', nameKana: 'こぴーようし', janCode: '4901234567894' },
            { name: 'ボールペン', nameKana: 'ぼーるぺん', janCode: '4902345678901' },
            { name: 'ファイル', nameKana: 'ふぁいる', janCode: '4903456789012' }
        ];
        // name match
        expect(TanaCalc.searchProducts(products, 'コピー')).toHaveLength(1);
        expect(TanaCalc.searchProducts(products, 'コピー')[0].name).toBe('コピー用紙');
        // kana match
        expect(TanaCalc.searchProducts(products, 'ぼーる')).toHaveLength(1);
        expect(TanaCalc.searchProducts(products, 'ぼーる')[0].name).toBe('ボールペン');
        // JAN match
        expect(TanaCalc.searchProducts(products, '4903456')).toHaveLength(1);
        expect(TanaCalc.searchProducts(products, '4903456')[0].name).toBe('ファイル');
    });
});

// ============================================================
// 11. Reports (UT-RPT-001~006)
// ============================================================

describe('レポート', () => {
    test('UT-RPT-001: buildStockSummaryReport 商品あり', () => {
        const products = [
            { id: 'P1', name: '商品A', productCode: 'P-0001', category: 'consumable', unit: '個', minStock: 5 },
            { id: 'P2', name: '商品B', productCode: 'P-0002', category: 'retail', unit: '本', minStock: 3 }
        ];
        const transactions = [
            { productId: 'P1', transactionType: 'receive', quantity: 10 },
            { productId: 'P2', transactionType: 'receive', quantity: 5 }
        ];
        const result = TanaCalc.buildStockSummaryReport(products, transactions);
        expect(result).toHaveLength(2);
        expect(result[0]).toEqual({
            productId: 'P1',
            productName: '商品A',
            productCode: 'P-0001',
            category: 'consumable',
            currentStock: 10,
            minStock: 5,
            unit: '個',
            status: 'normal',
            stockValue: 0,
            hasUnitCost: false
        });
        expect(result[1]).toEqual({
            productId: 'P2',
            productName: '商品B',
            productCode: 'P-0002',
            category: 'retail',
            currentStock: 5,
            minStock: 3,
            unit: '本',
            status: 'normal',
            stockValue: 0,
            hasUnitCost: false
        });
    });

    test('UT-RPT-002: buildStockSummaryReport カテゴリフィルタ', () => {
        const products = [
            { id: 'P1', name: '商品A', category: 'consumable' },
            { id: 'P2', name: '商品B', category: 'retail' },
            { id: 'P3', name: '商品C', category: 'consumable' }
        ];
        const filtered = TanaCalc.filterByCategory(products, 'consumable');
        const result = TanaCalc.buildStockSummaryReport(filtered, []);
        expect(result).toHaveLength(2);
        expect(result.every(r => r.category === 'consumable')).toBe(true);
    });

    test('UT-RPT-003: buildTransactionReport 日付範囲フィルタ', () => {
        const transactions = [
            { productId: 'P1', transactionType: 'receive', date: '2025-01-01', quantity: 10 },
            { productId: 'P1', transactionType: 'use', date: '2025-01-15', quantity: -3 },
            { productId: 'P1', transactionType: 'sell', date: '2025-02-01', quantity: -2 },
            { productId: 'P1', transactionType: 'receive', date: '2025-03-01', quantity: 5 }
        ];
        const products = [{ id: 'P1', name: '商品A', productCode: 'P-0001' }];
        const result = TanaCalc.buildTransactionReport(transactions, products, {
            startDate: '2025-01-10',
            endDate: '2025-02-01'
        });
        expect(result).toHaveLength(2);
        expect(result[0].date).toBe('2025-02-01');
        expect(result[1].date).toBe('2025-01-15');
        expect(result[0].productName).toBe('商品A');
    });

    test('UT-RPT-004: buildExpiryReport ステータス色分け', () => {
        const products = [
            { id: 'P1', name: '商品A', expiryAlertDays: 30, trackExpiry: true }
        ];
        const transactions = [
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2020-01-01', quantity: 5, transactionType: 'receive' },
            { productId: 'P1', lotNumber: 'L2', expiryDate: '2099-12-31', quantity: 3, transactionType: 'receive' }
        ];
        const result = TanaCalc.buildExpiryReport(transactions, products);
        expect(result).toHaveLength(2);
        expect(result[0].status).toBe('expired');
        expect(result[0].productId).toBe('P1');
        expect(result[0].productName).toBe('商品A');
        expect(result[0].lotNumber).toBe('L1');
        expect(result[1].status).toBe('normal');
        expect(result[1].lotNumber).toBe('L2');
    });

    test('UT-RPT-005: buildVarianceReport', () => {
        const inventoryCount = {
            countDate: '2025-01-15',
            status: 'completed',
            items: [
                { productName: '商品A', systemQuantity: 10, actualQuantity: 10 },
                { productName: '商品B', systemQuantity: 5, actualQuantity: 8 }
            ]
        };
        const result = TanaCalc.buildVarianceReport(inventoryCount);
        expect(result.countDate).toBe('2025-01-15');
        expect(result.status).toBe('completed');
        expect(result.items).toHaveLength(2);
        expect(result.items[0].variance).toBe(0);
        expect(result.items[1].variance).toBe(3);
        expect(result.summary.totalItems).toBe(2);
        expect(result.summary.countedItems).toBe(2);
        expect(result.summary.discrepancies).toBe(1);
        expect(result.summary.totalVariancePositive).toBe(3);
        expect(result.summary.totalVarianceNegative).toBe(0);
    });

    test('UT-RPT-006: buildVarianceReport 空カウント → 空', () => {
        const result = TanaCalc.buildVarianceReport(null);
        expect(result.countDate).toBeNull();
        expect(result.status).toBeNull();
        expect(result.items).toHaveLength(0);
        expect(result.summary).toEqual({});
    });

    test('UT-RPT-007: buildStockSummaryReport ステータス判定（欠品・不足・正常）', () => {
        const products = [
            { id: 'P1', name: '欠品商品', minStock: 5 },
            { id: 'P2', name: '不足商品', minStock: 10 },
            { id: 'P3', name: '正常商品', minStock: 3 }
        ];
        const transactions = [
            { productId: 'P1', transactionType: 'use', quantity: -5 },
            { productId: 'P1', transactionType: 'receive', quantity: 5 },
            { productId: 'P1', transactionType: 'use', quantity: -5 },  // P1: net -5 → <=0 → zero
            { productId: 'P2', transactionType: 'receive', quantity: 5 },    // P2: 5 < 10 → low
            { productId: 'P3', transactionType: 'receive', quantity: 20 }    // P3: 20 > 3 → normal
        ];
        const result = TanaCalc.buildStockSummaryReport(products, transactions);
        expect(result[0].status).toBe('zero');
        expect(result[1].status).toBe('low');
        expect(result[2].status).toBe('normal');
    });

    test('UT-RPT-008: buildStockSummaryReport 空配列', () => {
        expect(TanaCalc.buildStockSummaryReport([], [])).toHaveLength(0);
    });

    test('UT-RPT-009: buildTransactionReport 商品IDフィルタ', () => {
        const transactions = [
            { productId: 'P1', transactionType: 'receive', date: '2025-01-01', quantity: 10 },
            { productId: 'P2', transactionType: 'receive', date: '2025-01-01', quantity: 5 }
        ];
        const products = [
            { id: 'P1', name: '商品A' },
            { id: 'P2', name: '商品B' }
        ];
        const result = TanaCalc.buildTransactionReport(transactions, products, { productId: 'P1' });
        expect(result).toHaveLength(1);
        expect(result[0].productName).toBe('商品A');
    });

    test('UT-RPT-010: buildTransactionReport 取引種別フィルタ', () => {
        const transactions = [
            { productId: 'P1', transactionType: 'receive', date: '2025-01-01', quantity: 10 },
            { productId: 'P1', transactionType: 'use', date: '2025-01-02', quantity: -3 }
        ];
        const result = TanaCalc.buildTransactionReport(transactions, [], { transactionType: 'use' });
        expect(result).toHaveLength(1);
        expect(result[0].transactionType).toBe('use');
    });

    test('UT-RPT-011: buildTransactionReport dateFrom/dateTo フィルタ', () => {
        const transactions = [
            { productId: 'P1', transactionType: 'receive', date: '2025-01-01', quantity: 10 },
            { productId: 'P1', transactionType: 'use', date: '2025-01-15', quantity: -3 },
            { productId: 'P1', transactionType: 'sell', date: '2025-02-01', quantity: -2 }
        ];
        const result = TanaCalc.buildTransactionReport(transactions, [], { dateFrom: '2025-01-10', dateTo: '2025-01-20' });
        expect(result).toHaveLength(1);
        expect(result[0].date).toBe('2025-01-15');
    });

    test('UT-RPT-012: buildExpiryReport ロット別在庫集計', () => {
        const products = [{ id: 'P1', name: '商品A', trackExpiry: true, expiryAlertDays: 30 }];
        const transactions = [
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2099-12-31', quantity: 10, transactionType: 'receive' },
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2099-12-31', quantity: -3, transactionType: 'use' }
        ];
        const result = TanaCalc.buildExpiryReport(transactions, products);
        expect(result).toHaveLength(1);
        expect(result[0].quantity).toBe(7);
    });

    test('UT-RPT-013: buildExpiryReport 在庫0ロット除外', () => {
        const products = [{ id: 'P1', name: '商品A', trackExpiry: true, expiryAlertDays: 30 }];
        const transactions = [
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2099-12-31', quantity: 5, transactionType: 'receive' },
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2099-12-31', quantity: -5, transactionType: 'use' }
        ];
        const result = TanaCalc.buildExpiryReport(transactions, products);
        expect(result).toHaveLength(0);
    });

    test('UT-RPT-014: buildExpiryReport trackExpiry=false 除外', () => {
        const products = [{ id: 'P1', name: '商品A', trackExpiry: false }];
        const transactions = [
            { productId: 'P1', lotNumber: 'L1', expiryDate: '2099-12-31', quantity: 5, transactionType: 'receive' }
        ];
        const result = TanaCalc.buildExpiryReport(transactions, products);
        expect(result).toHaveLength(0);
    });
});

// ============================================================
// 11b. getCategoryLabel (UT-CAT-001~003)
// ============================================================

describe('カテゴリラベル', () => {
    test('UT-CAT-001: "consumable" → "消耗品"', () => {
        expect(TanaCalc.getCategoryLabel('consumable')).toBe('消耗品');
    });

    test('UT-CAT-002: "retail" → "物販"', () => {
        expect(TanaCalc.getCategoryLabel('retail')).toBe('物販');
    });

    test('UT-CAT-003: 不明値 → そのまま返す', () => {
        expect(TanaCalc.getCategoryLabel('unknown')).toBe('unknown');
    });

    test('UT-CAT-004: null/undefined → 空文字', () => {
        expect(TanaCalc.getCategoryLabel(null)).toBe('');
        expect(TanaCalc.getCategoryLabel(undefined)).toBe('');
    });
});

// =============================================================================
// 12. Sample Data Integrity (UT-SD-001~006)
// =============================================================================
describe('12. サンプルデータ整合性', () => {
    const sampleData = require('./sample_data.json');

    test('UT-SD-001: productCode の一意性', () => {
        const codes = sampleData.products.map(p => p.productCode);
        const unique = new Set(codes);
        expect(unique.size).toBe(codes.length);
    });

    test('UT-SD-002: janCode のフォーマット検証', () => {
        sampleData.products.forEach(p => {
            if (p.janCode) {
                const result = TanaCalc.validateJanCode(p.janCode);
                expect(result.valid).toBe(true);
            }
        });
    });

    test('UT-SD-003: stock_transactions の productId が products に存在', () => {
        const productIds = new Set(sampleData.products.map(p => p.id));
        sampleData.stock_transactions.forEach(tx => {
            expect(productIds.has(tx.productId)).toBe(true);
        });
    });

    test('UT-SD-004: inventory_counts の items.productId が products に存在', () => {
        const productIds = new Set(sampleData.products.map(p => p.id));
        sampleData.inventory_counts.forEach(count => {
            count.items.forEach(item => {
                expect(productIds.has(item.productId)).toBe(true);
            });
        });
    });

    test('UT-SD-005: category が "consumable" | "retail" のみ', () => {
        sampleData.products.forEach(p => {
            expect(['consumable', 'retail']).toContain(p.category);
        });
    });

    test('UT-SD-006: transactionType が正しい値のみ', () => {
        const validTypes = ['receive', 'use', 'sell', 'adjust', 'dispose'];
        sampleData.stock_transactions.forEach(tx => {
            expect(validTypes).toContain(tx.transactionType);
        });
    });

    // サンプルの入庫に仕入単価が無く、在庫一覧レポートの在庫金額が全部「単価なし」になっていた
    test('UT-SD-007: 入庫には商品の仕入単価（costPrice）と同じ unitCost があり、在庫のある商品の在庫金額が「単価なし」にならない', () => {
        const costOf = Object.fromEntries(sampleData.products.map(p => [p.id, p.costPrice]));
        const receives = sampleData.stock_transactions.filter(tx => tx.transactionType === 'receive');
        expect(receives.length).toBeGreaterThan(0);
        receives.forEach(tx => {
            expect(typeof costOf[tx.productId]).toBe('number');
            expect(tx.unitCost).toBe(costOf[tx.productId]);
        });
        const rows = TanaCalc.buildStockSummaryReport(sampleData.products, sampleData.stock_transactions, 10);
        const stocked = rows.filter(r => r.currentStock > 0);
        expect(stocked.length).toBe(sampleData.products.length);
        stocked.forEach(r => {
            expect(TanaCalc.formatStockValue(r)).toMatch(/^[\d,.]+ 円$/);
            expect(r.stockValue).toBeGreaterThan(0);
        });
        expect(TanaCalc.validateImportData(sampleData).valid).toBe(true);
    });
});

// =============================================================================
// 13. 改修（2026-12）: 符号・FEFO・期限・入力・インポート
// =============================================================================
describe('13. 在庫の符号（保存形式）', () => {
    test('UT-STK-013: アプリの保存形式（使用は負数）で在庫・金額が正しい（B4）', () => {
        const tx = [
            { transactionType: 'receive', quantity: 10, unitCost: 100 },
            { transactionType: 'use', quantity: -8 }
        ];
        expect(TanaCalc.calculateCurrentStock(tx)).toBe(2);
        expect(TanaCalc.calculateStockValue(tx)).toBe(200);
    });

    test('UT-STK-014: 文字列の数量を連結しない・不明な種別は数えない', () => {
        const tx = [
            { transactionType: 'receive', quantity: 5 },
            { transactionType: 'use', quantity: '<img src=x>' },
            { transactionType: 'x', quantity: 100 }
        ];
        expect(TanaCalc.calculateCurrentStock(tx)).toBe(5);
        const map = TanaCalc.buildStockMap([
            { productId: 'A', transactionType: 'receive', quantity: 5 },
            { productId: 'A', transactionType: 'use', quantity: '3' },
            { productId: '__proto__', transactionType: 'receive', quantity: 1 }
        ]);
        // 数でない数量は 0 として数える（連結も変換もしない）
        expect(map.A).toBe(5);
        expect(({}).quantity).toBeUndefined();
    });

    test('UT-STK-015: 在庫0以下なら金額は0、入庫単価が無ければ0', () => {
        expect(TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: 3, unitCost: 10 }, { transactionType: 'sell', quantity: -3 }])).toBe(0);
        expect(TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: 3 }])).toBe(0);
    });

    test('UT-RPT-015: buildStockSummaryReport は文字列の数量を連結しない', () => {
        const r = TanaCalc.buildStockSummaryReport([{ id: 'P1', name: 'A', minStock: 1 }],
            [{ productId: 'P1', transactionType: 'receive', quantity: 5 }, { productId: 'P1', transactionType: 'use', quantity: '2' }]);
        expect(r[0].currentStock).toBe(5);
    });
});

describe('13. FEFO（期限の近い順の割り当て）', () => {
    test('UT-FEFO-001: 使用は期限の近いロットから減る（B3）', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 10, lotNumber: 'B', expiryDate: '2027-06-01', date: '2026-01-01' },
            { transactionType: 'receive', quantity: 10, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-02' },
            { transactionType: 'use', quantity: -12, date: '2026-01-03' }
        ]);
        expect(lots).toEqual([{ lotNumber: 'B', expiryDate: '2027-06-01', quantity: 8 }]);
    });

    test('UT-FEFO-002: 使い切ったロットは残らない', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 10, lotNumber: 'L1', expiryDate: '2020-01-01', date: '2026-01-01' },
            { transactionType: 'use', quantity: -10, date: '2026-01-02' }
        ]);
        expect(lots).toEqual([]);
    });

    test('UT-FEFO-003: 日付順に処理する（後から入った期限の近いロットは、前の使用に使われない）', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 5, lotNumber: 'OLD', expiryDate: '2028-01-01', date: '2026-01-01' },
            { transactionType: 'use', quantity: -3, date: '2026-01-02' },
            { transactionType: 'receive', quantity: 5, lotNumber: 'NEW', expiryDate: '2027-01-01', date: '2026-01-03' }
        ]);
        expect(lots).toEqual([
            { lotNumber: 'OLD', expiryDate: '2028-01-01', quantity: 2 },
            { lotNumber: 'NEW', expiryDate: '2027-01-01', quantity: 5 }
        ]);
    });

    test('UT-FEFO-004: ロット番号を指定した出庫はそのロットから先に減る', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 5, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-01' },
            { transactionType: 'receive', quantity: 5, lotNumber: 'B', expiryDate: '2028-01-01', date: '2026-01-01' },
            { transactionType: 'use', quantity: -2, lotNumber: 'B', date: '2026-01-02' }
        ]);
        expect(lots.find(l => l.lotNumber === 'A').quantity).toBe(5);
        expect(lots.find(l => l.lotNumber === 'B').quantity).toBe(3);
    });

    test('UT-FEFO-005: 期限なしのロットは最後に減る。減の調整も割り当てる', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 5, date: '2026-01-01' },
            { transactionType: 'receive', quantity: 5, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-01' },
            { transactionType: 'adjust', quantity: -6, date: '2026-01-02' }
        ]);
        expect(lots).toEqual([{ lotNumber: '', expiryDate: '', quantity: 4 }]);
    });

    test('UT-FEFO-006: 増の調整はロット不明（期限なし）として持つ', () => {
        const lots = TanaCalc.calculateLotBalances([
            { transactionType: 'receive', quantity: 5, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-01' },
            { transactionType: 'adjust', quantity: 2, date: '2026-01-02' }
        ]);
        expect(lots).toEqual([
            { lotNumber: 'A', expiryDate: '2027-01-01', quantity: 5 },
            { lotNumber: '', expiryDate: '', quantity: 2 }
        ]);
    });

    test('UT-FEFO-007: 在庫を超える出庫は不足として持ち、次の入庫で埋める（ロットの合計＝max(0, 在庫)）', () => {
        const tx = [
            { transactionType: 'use', quantity: -3, date: '2026-01-01' },
            { transactionType: 'receive', quantity: 5, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-02' }
        ];
        expect(TanaCalc.calculateLotBalances(tx)).toEqual([{ lotNumber: 'A', expiryDate: '2027-01-01', quantity: 2 }]);
        expect(TanaCalc.calculateCurrentStock(tx)).toBe(2);
    });

    test('UT-FEFO-008: ロット名 __proto__ でプロトタイプを汚さない（codex #08）', () => {
        TanaCalc.calculateStockByLot([{ transactionType: 'receive', lotNumber: '__proto__', quantity: 1, expiryDate: '2099-01-01', date: '2026-01-01' }]);
        expect(({}).expiryDate).toBeUndefined();
        expect(({}).quantity).toBeUndefined();
    });

    test('UT-FEFO-009: buildLotBalanceMap は商品ごとに割り当てる', () => {
        const map = TanaCalc.buildLotBalanceMap([
            { productId: 'P1', transactionType: 'receive', quantity: 4, lotNumber: 'A', expiryDate: '2027-01-01', date: '2026-01-01' },
            { productId: 'P2', transactionType: 'use', quantity: -4, date: '2026-01-02' }
        ]);
        expect(map.P1).toEqual([{ lotNumber: 'A', expiryDate: '2027-01-01', quantity: 4 }]);
        expect(map.P2).toEqual([]);
    });
});

describe('13. 期限の判定（地方時の日付）', () => {
    test('UT-EXP-011: 期限当日は期限切れではなく warning（期限日 < 基準日 だけが expired）', () => {
        expect(TanaCalc.getExpiryStatus('2026-03-10', 0, '2026-03-10')).toBe('warning');
        expect(TanaCalc.getExpiryStatus('2026-03-09', 0, '2026-03-10')).toBe('expired');
        expect(TanaCalc.daysUntilExpiry('2026-03-10', '2026-03-10')).toBe(0);
        expect(TanaCalc.daysUntilExpiry('2026-03-09', '2026-03-10')).toBe(-1);
    });

    test('UT-EXP-012: Date の基準日は地方時の年月日で比べる（23:30 でも同じ日）', () => {
        const late = new Date(2026, 2, 10, 23, 30);
        expect(TanaCalc.daysUntilExpiry('2026-03-10', late)).toBe(0);
        expect(TanaCalc.getExpiryStatus('2026-03-10', 0, late)).toBe('warning');
        const early = new Date(2026, 2, 10, 0, 30);
        expect(TanaCalc.daysUntilExpiry('2026-03-11', early)).toBe(1);
    });

    test('UT-EXP-013: 夏時間をまたいでも日数がずれない', () => {
        expect(TanaCalc.daysUntilExpiry('2026-04-01', '2026-03-01')).toBe(31);
        expect(TanaCalc.daysUntilExpiry('2026-11-30', '2026-10-01')).toBe(60);
    });

    test('UT-EXP-014: 実在しない日付は期限として扱わない', () => {
        expect(TanaCalc.isValidDateString('2026-02-30')).toBe(false);
        expect(TanaCalc.isValidDateString('2024-02-29')).toBe(true);
        expect(TanaCalc.isValidDateString('2026-2-3')).toBe(false);
        expect(TanaCalc.daysUntilExpiry('2026-02-30', '2026-02-01')).toBeNull();
        expect(TanaCalc.getExpiryStatus('2026-02-30', 30, '2026-02-01')).toBe('ok');
    });

    test('UT-EXP-015: formatDate は日付だけの文字列を地方時の日付として表示する', () => {
        expect(TanaCalc.formatDate('2026-01-01')).toBe('2026/01/01');
        expect(TanaCalc.formatLocalDate(new Date(2026, 0, 2, 23, 59))).toBe('2026-01-02');
    });

    test('UT-EXP-016: アラート日数は商品の値（0も有効）、無ければ全体設定、それも無ければ30', () => {
        expect(TanaCalc.resolveExpiryAlertDays({ expiryAlertDays: 0 }, 60)).toBe(0);
        expect(TanaCalc.resolveExpiryAlertDays({ expiryAlertDays: 7 }, 60)).toBe(7);
        expect(TanaCalc.resolveExpiryAlertDays({}, 60)).toBe(60);
        expect(TanaCalc.resolveExpiryAlertDays({ expiryAlertDays: '' }, undefined)).toBe(30);
        expect(TanaCalc.resolveExpiryAlertDays({ expiryAlertDays: 'x' }, 'y')).toBe(30);
    });
});

describe('13. 期限レポート・アラート（FEFO の残量で判定）', () => {
    const products = [{ id: 'P1', name: '商品A', trackExpiry: true, expiryAlertDays: 7 }];

    test('UT-RPT-016: 使い切ったロットは期限レポートに出ない（B3）', () => {
        const tx = [
            { productId: 'P1', transactionType: 'receive', quantity: 10, lotNumber: 'L1', expiryDate: '2026-03-15', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'use', quantity: -10, date: '2026-01-02' }
        ];
        expect(TanaCalc.buildExpiryReport(tx, products, '2026-03-10')).toEqual([]);
    });

    test('UT-RPT-017: 商品のアラート日数で判定し、30日固定の「間近」で上書きしない（codex #07）', () => {
        const tx = [
            { productId: 'P1', transactionType: 'receive', quantity: 3, lotNumber: 'L1', expiryDate: '2026-03-30', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'receive', quantity: 3, lotNumber: 'L2', expiryDate: '2026-03-15', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'receive', quantity: 3, lotNumber: 'L3', expiryDate: '2026-03-09', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'receive', quantity: 3, lotNumber: 'L4', expiryDate: '2026-03-10', date: '2026-01-01' }
        ];
        const r = TanaCalc.buildExpiryReport(tx, products, '2026-03-10');
        expect(r.map(x => [x.lotNumber, x.daysUntil, x.status])).toEqual([
            ['L3', -1, 'expired'], ['L4', 0, 'warning'], ['L2', 5, 'warning'], ['L1', 20, 'normal']
        ]);
    });

    test('UT-RPT-018: 期限アラート日数が未設定なら全体設定の日数を使う', () => {
        const tx = [{ productId: 'P2', transactionType: 'receive', quantity: 1, lotNumber: 'L', expiryDate: '2026-04-30', date: '2026-01-01' }];
        const ps = [{ id: 'P2', name: 'B', trackExpiry: true }];
        expect(TanaCalc.buildExpiryReport(tx, ps, '2026-03-10', 60)[0].status).toBe('warning');
        expect(TanaCalc.buildExpiryReport(tx, ps, '2026-03-10', 30)[0].status).toBe('normal');
    });

    test('UT-DSH-005: getExpiryAlerts は残量が正のロットだけ・基準日と全体設定を受け取る', () => {
        const map = TanaCalc.buildLotBalanceMap([
            { productId: 'P1', transactionType: 'receive', quantity: 5, lotNumber: 'L1', expiryDate: '2026-03-01', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'receive', quantity: 5, lotNumber: 'L2', expiryDate: '2026-03-12', date: '2026-01-01' },
            { productId: 'P1', transactionType: 'use', quantity: -5, date: '2026-01-02' }
        ]);
        const alerts = TanaCalc.getExpiryAlerts(map, products, '2026-03-10');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ lotNumber: 'L2', status: 'warning', quantity: 5, productId: 'P1' });
    });
});

describe('13. 入力の検証（B14・codex #12）', () => {
    test('UT-INP-001: 数量は正の整数だけ（1.9・1e3・巨大な数・負・空を拒否）', () => {
        expect(TanaCalc.parseQuantityInput('5')).toEqual({ value: 5 });
        expect(TanaCalc.parseQuantityInput(' 12 ')).toEqual({ value: 12 });
        ['1.9', '1e3', '99999999999999999999', '-3', '', 'abc', '0x10', '1000000'].forEach(v => {
            expect(TanaCalc.parseQuantityInput(v).error).toBeTruthy();
        });
        expect(TanaCalc.parseQuantityInput('0').error).toBeTruthy();
        expect(TanaCalc.parseQuantityInput('0', { allowZero: true })).toEqual({ value: 0 });
        expect(TanaCalc.parseQuantityInput('999999')).toEqual({ value: 999999 });
    });

    test('UT-INP-002: 金額（単価）は空なら null、0〜MAX_AMOUNT の数（小数も可。商品の価格と同じ規則）', () => {
        expect(TanaCalc.parseAmountInput('')).toEqual({ value: null });
        expect(TanaCalc.parseAmountInput('120')).toEqual({ value: 120 });
        expect(TanaCalc.parseAmountInput('12.5')).toEqual({ value: 12.5 });
        ['-1', '1e3', 'x', '99999999999', '1.', '1,000'].forEach(v => expect(TanaCalc.parseAmountInput(v).error).toMatch(/^仕入単価は0〜999999999の数/));
    });

    test('UT-VT-011: 取引の数量は有限の安全な整数で、種別ごとの符号に合う', () => {
        const base = { productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-01-01' };
        expect(TanaCalc.validateTransaction({ ...base, quantity: Infinity }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, quantity: 1.5 }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, quantity: '5' }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, quantity: 1e7 }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, quantity: -1 }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, transactionType: 'use', quantity: 3 }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, transactionType: 'use', quantity: -3 }).valid).toBe(true);
    });

    test('UT-VT-012: 実在しない日付・期限を拒否する', () => {
        const base = { productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-01-01' };
        expect(TanaCalc.validateTransaction({ ...base, date: '2026-02-31' }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, expiryDate: '2026-13-01' }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, expiryDate: '' }).valid).toBe(true);
        expect(TanaCalc.validateTransaction({ ...base, unitCost: -1 }).valid).toBe(false);
        expect(TanaCalc.validateTransaction({ ...base, unitCost: null }).valid).toBe(true);
    });

    test('UT-VP-020: 最小在庫数・アラート日数は整数、価格は有限で上限以内', () => {
        const base = { name: 'A', category: 'consumable' };
        expect(TanaCalc.validateProduct({ ...base, minStock: 1.5 }).valid).toBe(false);
        expect(TanaCalc.validateProduct({ ...base, expiryAlertDays: 2.5 }).valid).toBe(false);
        expect(TanaCalc.validateProduct({ ...base, defaultPrice: Infinity }).valid).toBe(false);
        expect(TanaCalc.validateProduct({ ...base, costPrice: 1e12 }).valid).toBe(false);
        expect(TanaCalc.validateProduct({ ...base, minStock: 3, expiryAlertDays: 0, defaultPrice: 120.5 }).valid).toBe(true);
    });

    test('UT-INP-003: 写真は data:image の png/jpeg/webp/gif だけ', () => {
        expect(TanaCalc.isSafePhotoDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
        expect(TanaCalc.isSafePhotoDataUrl('data:image/png;base64,iVBOR==')).toBe(true);
        ['x" onerror="alert(1)', 'javascript:alert(1)', 'https://evil.example/a.png', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml;base64,PHN2Zz4=', '', null, 5].forEach(v => {
            expect(TanaCalc.isSafePhotoDataUrl(v)).toBe(false);
        });
    });

    test('UT-INP-004: 在庫設定は決まった値だけに直す（V2）', () => {
        const s = TanaCalc.normalizeInventorySettings({ defaultTransactionType: 'x]', lowStockThreshold: 'a', expiryWarningDays: -5, scanSoundEnabled: 'no' });
        expect(s).toEqual({ lowStockThreshold: 0, expiryWarningDays: 30, scanSoundEnabled: true, defaultTransactionType: 'receive' });
        expect(TanaCalc.normalizeInventorySettings({ defaultTransactionType: 'sell', expiryWarningDays: 60, lowStockThreshold: 5, scanSoundEnabled: false }))
            .toEqual({ lowStockThreshold: 5, expiryWarningDays: 60, scanSoundEnabled: false, defaultTransactionType: 'sell' });
        expect(TanaCalc.normalizeInventorySettings(null).defaultTransactionType).toBe('receive');
    });

    test('UT-PC-007: 採番は最大値の次を1回で求め、形の違うコードは数えない（⑤）', () => {
        expect(TanaCalc.generateProductCode(['P-0003', 'P-99999', 'P-12', 'X-9999', 42, null, 'P-0010'])).toBe('P-0011');
    });

    test('UT-CAT-005: getCategoryLabel はプロトタイプのキーを返さない', () => {
        expect(TanaCalc.getCategoryLabel('constructor')).toBe('constructor');
        expect(TanaCalc.getCategoryLabel('__proto__')).toBe('__proto__');
    });
});

describe('13. インポートの全件検証（V3）', () => {
    const product = (over) => ({ id: 'p1', productCode: 'P-0001', name: '商品', category: 'consumable', isActive: true, ...over });
    const tx = (over) => ({ id: 't1', productId: 'p1', transactionType: 'receive', quantity: 5, date: '2026-01-01', ...over });
    const base = (over) => ({ appName: 'tana', products: [product()], stock_transactions: [tx()], inventory_counts: [], settings: {}, ...over });

    test('UT-IMP-101: 正しいデータは検証済みの新しいオブジェクトを返す（未知のキーは落ちる）', () => {
        const r = TanaCalc.validateImportData(base({ products: [product({ extra: 1, ['__proto__']: { polluted: 1 } })] }));
        expect(r.valid).toBe(true);
        expect(r.data.products[0]).toEqual(product());
        expect(r.data.stock_transactions[0]).toEqual(tx());
        expect(r.counts).toEqual({ products: 1, stock_transactions: 1, inventory_counts: 1 - 1, settings: 0 });
        expect(({}).polluted).toBeUndefined();
    });

    test('UT-IMP-102: products に null があっても例外にせずエラーで返す', () => {
        const r = TanaCalc.validateImportData(base({ products: [null] }));
        expect(r.valid).toBe(false);
        expect(r.errors.join('\n')).toMatch(/products\[0\]/);
    });

    test('UT-IMP-103: id は文字列（英数字・ハイフン・下線の1〜64文字）', () => {
        [1, 'a b', "p');x;//", 'x'.repeat(65)].forEach(id => {
            expect(TanaCalc.validateImportData(base({ products: [product({ id })], stock_transactions: [] })).valid).toBe(false);
        });
    });

    test('UT-IMP-104: 同じファイルの中の id・商品コードの重複を拒否する', () => {
        expect(TanaCalc.validateImportData(base({ products: [product(), product({ id: 'p2' })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ products: [product(), product({ productCode: 'P-0002' })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx(), tx()] })).valid).toBe(false);
    });

    test('UT-IMP-105: 削除済みの商品とは商品コードが重なってもよい', () => {
        const r = TanaCalc.validateImportData(base({ products: [product({ isActive: false }), product({ id: 'p2' })], stock_transactions: [] }));
        expect(r.valid).toBe(true);
    });

    test('UT-IMP-106: 取引の型・符号・日付・参照先を検証する', () => {
        const bad = [
            tx({ quantity: '5' }), tx({ quantity: 1.5 }), tx({ quantity: 0 }), tx({ transactionType: 'use', quantity: 5 }),
            tx({ transactionType: 'x]' }), tx({ date: '2026-02-30' }), tx({ expiryDate: 'tomorrow' }),
            tx({ productId: 'nope' }), tx({ unitCost: -5 }), tx({ notes: 'あ'.repeat(1001) })
        ];
        bad.forEach(t => expect(TanaCalc.validateImportData(base({ stock_transactions: [t] })).valid).toBe(false));
        // 既存 DB の商品を指すのはよい
        expect(TanaCalc.validateImportData(base({ products: [], stock_transactions: [tx({ productId: 'old1' })] }), { existingProductIds: ['old1'] }).valid).toBe(true);
    });

    test('UT-IMP-106b: 進行中の棚卸の品目は、ファイルか既存の DB にある商品を指す（完了したものは履歴なので問わない）', () => {
        const count = (status, productId) => ({ id: 'c1', countDate: '2026-01-01', status, createdAt: '2026-01-01T00:00:00.000Z',
            items: [{ productId, productName: 'x', productCode: 'X', unit: '個', systemQuantity: 0, actualQuantity: 1, status: 'counted' }] });
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count('in_progress', 'zzz')] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count('in_progress', 'p1')] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count('in_progress', 'old1')] }), { existingProductIds: ['old1'] }).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count('completed', 'zzz')] })).valid).toBe(true);
    });

    test('UT-IMP-106c: 1つの棚卸の中で同じ商品が2回出たら拒否する（調整の二重計上を防ぐ。R1-1）', () => {
        const item = (over) => ({ productId: 'p1', productName: 'x', productCode: 'X', unit: '個', systemQuantity: 10, actualQuantity: 7, status: 'counted', ...over });
        const count = (items, status) => ({ id: 'c1', countDate: '2026-01-01', status: status || 'in_progress', createdAt: '2026-01-01T00:00:00.000Z', items });
        const r = TanaCalc.validateImportData(base({ inventory_counts: [count([item(), item()])] }));
        expect(r.valid).toBe(false);
        expect(r.errors.join('\n')).toMatch(/items\[1\]\.productId/);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count([item(), item()], 'completed')] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ products: [product(), product({ id: 'p2', productCode: 'P-0002' })], inventory_counts: [count([item(), item({ productId: 'p2' })])] })).valid).toBe(true);
    });

    test('UT-IMP-106d: アプリが保存しうる値（負の在庫の自動補完・大きな調整）を受け付け、画面で入れられない値は拒否する（R1-2）', () => {
        const MAX_STOCK = TanaCalc.MAX_STOCK;
        expect(MAX_STOCK).toBe(TanaCalc.MAX_QUANTITY * 1000);
        // 棚卸の調整は、在庫の上限と実数の上限の差まで
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx({ transactionType: 'adjust', quantity: -1999998 })] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx({ transactionType: 'adjust', quantity: MAX_STOCK + TanaCalc.MAX_QUANTITY })] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx({ transactionType: 'adjust', quantity: MAX_STOCK + TanaCalc.MAX_QUANTITY + 1 })] })).valid).toBe(false);
        // 入庫・使用・販売・廃棄は画面の上限（MAX_QUANTITY）まで
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx({ quantity: TanaCalc.MAX_QUANTITY + 1 })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ stock_transactions: [tx({ transactionType: 'use', quantity: -(TanaCalc.MAX_QUANTITY + 1) })] })).valid).toBe(false);
        // 未カウントを在庫で補完した品目は、負の在庫・大きな在庫のまま
        const count = (actualQuantity, systemQuantity) => ({ id: 'c1', countDate: '2026-01-01', status: 'completed', createdAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-02T00:00:00.000Z',
            items: [{ productId: 'p1', productName: 'x', productCode: 'X', unit: '個', systemQuantity, actualQuantity, status: 'counted' }] });
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count(-5, -5)] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count(MAX_STOCK, MAX_STOCK)] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count(MAX_STOCK + 1, 0)] })).valid).toBe(false);
    });

    test('UT-IMP-106e: 商品と事業者情報の保存の検証は、インポートの上限と同じ（R1-2）', () => {
        const ok = { name: 'a', category: 'consumable' };
        [['unit', 21], ['nameKana', 101], ['supplier', 101], ['notes', 1001], ['productCode', 51], ['name', 101]].forEach(([field, len]) => {
            const value = field === 'nameKana' ? 'あ'.repeat(len) : 'a'.repeat(len);
            expect(TanaCalc.validateProduct({ ...ok, [field]: value }).valid).toBe(false);
            expect(TanaCalc.validateProduct({ ...ok, [field]: value.slice(1) }).valid).toBe(true);
        });
        expect(TanaCalc.validateSettingValue('business_info', { businessName: 'a'.repeat(201) }).valid).toBe(false);
        expect(TanaCalc.validateSettingValue('business_info', { businessName: 'a'.repeat(200), phone: '0'.repeat(50) }).valid).toBe(true);
        expect(TanaCalc.validateSettingValue('business_info', { phone: '0'.repeat(51) }).valid).toBe(false);
    });

    test('UT-IMP-106f: 既存の取引と取り込む取引を合わせた商品ごとの在庫が上限を超えたら見つける（R2-1）', () => {
        const MAX = TanaCalc.MAX_STOCK;
        const t = (id, productId, quantity, type) => ({ id, productId, quantity, transactionType: type || 'adjust' });
        // ファイルの中だけで超える（許される調整2件）
        expect(TanaCalc.findStockOverflow([], [t('a', 'p1', TanaCalc.MAX_ADJUST_QUANTITY), t('b', 'p1', TanaCalc.MAX_ADJUST_QUANTITY)]))
            .toEqual({ productId: 'p1', stock: 2 * TanaCalc.MAX_ADJUST_QUANTITY });
        // 既存と合わせて超える
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', MAX)], [t('n1', 'p1', 1, 'receive')])).toEqual({ productId: 'p1', stock: MAX + 1 });
        // 負の側も見る
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', -MAX)], [t('n1', 'p1', -1, 'use')])).toEqual({ productId: 'p1', stock: -MAX - 1 });
        // 同じ id は上書き（既存の分は数えない）
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', MAX)], [t('e1', 'p1', 5)])).toBeNull();
        // skipExisting では同じ id の既存が残る
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', MAX)], [t('e1', 'p1', -5), t('n1', 'p1', 1, 'receive')], { skipExisting: true }))
            .toEqual({ productId: 'p1', stock: MAX + 1 });
        // ちょうど上限は通す。ほかの商品は合わせない
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', MAX - 1)], [t('n1', 'p1', 1, 'receive'), t('n2', 'p2', 1, 'receive')])).toBeNull();
        // 同じ id の取引で商品が変わると、移動元の商品の在庫も変わる。移動元も確かめる（codex R3-1）
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', -1, 'use'), t('e2', 'p1', MAX + 1)], [t('e1', 'p2', 1, 'receive')]))
            .toEqual({ productId: 'p1', stock: MAX + 1 });
        expect(TanaCalc.findStockOverflow([t('e1', 'p1', 1, 'receive'), t('e2', 'p1', -MAX - 1)], [t('e1', 'p2', 1, 'receive')]))
            .toEqual({ productId: 'p1', stock: -MAX - 1 });
    });

    test('UT-IMP-107: 商品の型・写真・名前・カテゴリを検証する', () => {
        const bad = [
            product({ name: '' }), product({ name: 42 }), product({ category: 'food' }),
            product({ photo: 'x" onerror="alert(1)' }), product({ minStock: '<b>' }), product({ defaultPrice: '1' }),
            product({ janCode: '123' }), product({ trackExpiry: 'yes' }), product({ expiryAlertDays: -1 })
        ];
        bad.forEach(p => expect(TanaCalc.validateImportData(base({ products: [p] })).valid).toBe(false));
        expect(TanaCalc.validateImportData(base({ products: [product({ photo: 'data:image/jpeg;base64,/9j/4A' })] })).valid).toBe(true);
    });

    test('UT-IMP-108: 棚卸の形と進行中の数を検証する', () => {
        const count = (over) => ({ id: 'c1', countDate: '2026-01-01', status: 'completed', items: [{ productId: 'p1', productName: '商品', systemQuantity: 3, actualQuantity: 3, status: 'counted' }], ...over });
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count()] })).valid).toBe(true);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count({ countDate: '<img>' })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count({ id: 'c1);x(' })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count({ items: [{ productId: 'p1', photo: 'x"' }] })] })).valid).toBe(false);
        expect(TanaCalc.validateImportData(base({ inventory_counts: [count({ id: 'c1', status: 'in_progress' }), count({ id: 'c2', status: 'in_progress' })] })).valid).toBe(false);
    });

    test('UT-IMP-109: 設定は決まったキーだけ形まで照合し、それ以外は落とす', () => {
        const r = TanaCalc.validateImportData(base({ settings: {
            business_info: { businessName: 'A', phone: '03' },
            inventory_settings: { lowStockThreshold: 5, expiryWarningDays: 60, defaultTransactionType: 'use', scanSoundEnabled: false },
            notification_enabled: false,
            notification_hash: 'x',
            ['__proto__']: { polluted: 1 },
            last_export_time: '2026-01-01T00:00:00.000Z'
        } }));
        expect(r.valid).toBe(true);
        expect(Object.keys(r.data.settings).sort()).toEqual(['business_info', 'inventory_settings', 'notification_enabled']);
        expect(r.data.settings.notification_enabled).toBe(false);
        const bad = TanaCalc.validateImportData(base({ settings: { inventory_settings: { defaultTransactionType: 'x]' } } }));
        expect(bad.valid).toBe(false);
        const bad2 = TanaCalc.validateImportData(base({ settings: { notification_enabled: 'no' } }));
        expect(bad2.valid).toBe(false);
    });

    test('UT-IMP-110: 旧形式（配列）の設定も同じ規則で受け付ける', () => {
        const r = TanaCalc.validateImportData(base({ settings: [{ id: 'clinic_info', value: { clinicName: 'A' } }, { id: 'evil', value: 1 }] }));
        expect(r.valid).toBe(true);
        expect(Object.keys(r.data.settings)).toEqual(['clinic_info']);
    });

    test('UT-IMP-111: 件数の上限とファイルの大きさ', () => {
        expect(TanaCalc.checkImportFileSize(1024)).toBeNull();
        expect(TanaCalc.checkImportFileSize(TanaCalc.IMPORT_MAX_FILE_BYTES + 1)).toMatch(/大きすぎ/);
        const many = new Array(TanaCalc.IMPORT_MAX_COUNTS.inventory_counts + 1).fill(null);
        expect(TanaCalc.validateImportData(base({ inventory_counts: many })).valid).toBe(false);
    });

    test('UT-IMP-112: エラーは先頭5件までにまとめる', () => {
        const r = TanaCalc.validateImportData(base({ products: new Array(20).fill(null), stock_transactions: [] }));
        expect(r.valid).toBe(false);
        expect(r.errors.length).toBeLessThanOrEqual(5);
    });

    test('UT-IMP-113: サンプルデータは検証を通る', () => {
        const r = TanaCalc.validateImportData(require('./sample_data.json'));
        expect(r.errors).toEqual([]);
        expect(r.valid).toBe(true);
    });
});

// ============================================================
// 在庫不足の判定と、最低在庫数の既定（UT-LOW-001〜006）
// ============================================================

describe('在庫不足の判定（現在庫 < 最低在庫）と最低在庫数の既定', () => {
    test('UT-LOW-001: getStockStatus 0以下は欠品、最低在庫より少なければ不足、等しければ正常', () => {
        expect(TanaCalc.getStockStatus(0, 5)).toBe('out');
        expect(TanaCalc.getStockStatus(-3, 5)).toBe('out');
        expect(TanaCalc.getStockStatus(0, 0)).toBe('out');
        expect(TanaCalc.getStockStatus(4, 5)).toBe('low');
        expect(TanaCalc.getStockStatus(5, 5)).toBe('normal');   // 境界は正常
        expect(TanaCalc.getStockStatus(6, 5)).toBe('normal');
        expect(TanaCalc.getStockStatus(1, 0)).toBe('normal');
    });

    test('UT-LOW-002: isBelowMinStock は < で判定する（等しいときは false）', () => {
        expect(TanaCalc.isBelowMinStock(4, 5)).toBe(true);
        expect(TanaCalc.isBelowMinStock(5, 5)).toBe(false);
        expect(TanaCalc.isBelowMinStock(0, 0)).toBe(false);
        expect(TanaCalc.isBelowMinStock(0, 1)).toBe(true);
    });

    test('UT-LOW-003: resolveMinStock 自前の値（0 を含む）→ 未設定なら閾値 → 閾値も壊れていれば 0', () => {
        expect(TanaCalc.resolveMinStock({ minStock: 0 }, 7)).toBe(0);
        expect(TanaCalc.resolveMinStock({ minStock: 3 }, 7)).toBe(3);
        expect(TanaCalc.resolveMinStock({ minStock: '4' }, 7)).toBe(4);
        expect(TanaCalc.resolveMinStock({}, 7)).toBe(7);
        expect(TanaCalc.resolveMinStock({ minStock: null }, 7)).toBe(7);
        expect(TanaCalc.resolveMinStock({ minStock: '' }, 7)).toBe(7);
        expect(TanaCalc.resolveMinStock({}, undefined)).toBe(0);
        expect(TanaCalc.resolveMinStock({}, 'x')).toBe(0);
        expect(TanaCalc.resolveMinStock({}, -1)).toBe(0);
        expect(TanaCalc.resolveMinStock({}, TanaCalc.MAX_QUANTITY + 1)).toBe(0);
        expect(TanaCalc.resolveMinStock(null, 2)).toBe(2);
        // 壊れた自前の値は、これまでどおり 0 として扱う（閾値に置き換えない）
        expect(TanaCalc.resolveMinStock({ minStock: '<b>' }, 7)).toBe(0);
        expect(TanaCalc.resolveMinStock({ minStock: -1 }, 7)).toBe(0);
        expect(TanaCalc.resolveMinStock({ minStock: true }, 7)).toBe(0);
    });

    test('UT-LOW-004: getLowStockAlerts は境界（在庫 = 最低在庫）を出さず、閾値を自前の値の無い商品に使う', () => {
        const products = [
            { id: 'EQ', minStock: 5 },
            { id: 'LT', minStock: 5 },
            { id: 'DEF' },                 // 閾値 4 → 在庫 3 は不足
            { id: 'DEF_EQ' },              // 閾値 4 → 在庫 4 は正常
            { id: 'OWN0', minStock: 0 }    // 自前の 0 → 閾値に関係なく出さない
        ];
        const stockMap = { EQ: 5, LT: 4, DEF: 3, DEF_EQ: 4, OWN0: 0 };
        expect(TanaCalc.getLowStockAlerts(products, stockMap, 4).map(p => p.id)).toEqual(['LT', 'DEF']);
        // 閾値を渡さなければ、自前の値の無い商品は 0（これまでどおり）
        expect(TanaCalc.getLowStockAlerts(products, stockMap).map(p => p.id)).toEqual(['LT']);
    });

    test('UT-LOW-005: buildStockSummaryReport は境界を正常にし、最低在庫に閾値を出す', () => {
        const products = [
            { id: 'EQ', name: 'A', minStock: 5 },
            { id: 'DEF', name: 'B' },
            { id: 'ZERO', name: 'C', minStock: 0 }
        ];
        const transactions = [
            { productId: 'EQ', transactionType: 'receive', quantity: 5 },
            { productId: 'DEF', transactionType: 'receive', quantity: 2 }
        ];
        const r = TanaCalc.buildStockSummaryReport(products, transactions, 3);
        expect(r.map(x => [x.productId, x.minStock, x.status])).toEqual([
            ['EQ', 5, 'normal'],
            ['DEF', 3, 'low'],
            ['ZERO', 0, 'zero']
        ]);
    });

    test('UT-LOW-006: 取り込みは minStock の欠けを許す', () => {
        const data = require('./sample_data.json');
        const products = data.products.map((p, i) => {
            if (i !== 0) return p;
            const { minStock, ...rest } = p;
            return rest;
        });
        const r = TanaCalc.validateImportData({ ...data, products });
        expect(r.errors).toEqual([]);
        expect(r.valid).toBe(true);
    });
});

// ============================================================
// 商品の価格の小数（T1）: 画面の入力・検証・表示を取り込み（PRODUCT_SCHEMA の 0〜MAX_AMOUNT の数）に合わせる
// ============================================================
describe('商品の価格の小数（取り込みと同じ規則）', () => {
    test('UT-PRC-001: 価格の入力は空なら null、0〜MAX_AMOUNT の数（小数の桁は取り込みと同じく制限なし）', () => {
        expect(TanaCalc.parsePriceInput('', '販売価格')).toEqual({ value: null });
        expect(TanaCalc.parsePriceInput('120', '販売価格')).toEqual({ value: 120 });
        expect(TanaCalc.parsePriceInput('12.5', '販売価格')).toEqual({ value: 12.5 });
        expect(TanaCalc.parsePriceInput('0.0000001', '販売価格')).toEqual({ value: 1e-7 });
        expect(TanaCalc.parsePriceInput('999999999', '販売価格')).toEqual({ value: 999999999 });
        expect(TanaCalc.parsePriceInput(' 3.25 ', '販売価格')).toEqual({ value: 3.25 });
        ['-1', '1e3', 'x', '1.', '.5.5', '999999999.5', '1,000', 'Infinity', 'NaN'].forEach(v => {
            const r = TanaCalc.parsePriceInput(v, '販売価格');
            expect(r.error).toMatch(/^販売価格は/);
        });
    });

    test('UT-PRC-002: 取り込みで受け付ける価格は、画面の入力でもそのまま受け付ける（往復で値が変わらない）', () => {
        const accepted = [0, 1, 12.5, 0.1, 0.30000000000000004, 1e-7, 1.5e-10, 123456789.123, 999999999, 98.7654321];
        accepted.forEach(v => {
            // 取り込みの検証を通る値か
            const imported = TanaCalc.validateImportData({
                appName: 'tana', products: [{ id: 'p1', name: 'a', category: 'consumable', defaultPrice: v, costPrice: v }],
                stock_transactions: [], inventory_counts: [],
            });
            expect(imported.errors).toEqual([]);
            // 画面の欄へ入れる文字列にして、読み戻すと同じ値
            const shown = TanaCalc.formatPlainNumber(v);
            expect(shown).not.toMatch(/e/i);
            expect(TanaCalc.parsePriceInput(shown, '販売価格')).toEqual({ value: v });
            // 画面の保存の検証も通る
            expect(TanaCalc.validateProduct({ name: 'a', category: 'consumable', defaultPrice: v, costPrice: v }).valid).toBe(true);
        });
    });

    test('UT-PRC-003: 金額の表示は小数を丸めず、指数表記にしない', () => {
        expect(TanaCalc.formatCurrency(1234.5)).toBe('¥1,234.5');
        expect(TanaCalc.formatCurrency(1234567.125)).toBe('¥1,234,567.125');
        expect(TanaCalc.formatCurrency(1e-7)).toBe('¥0.0000001');
        expect(TanaCalc.formatCurrency(98.7654321)).toBe('¥98.7654321');
        expect(TanaCalc.formatAmount(1234.5678)).toBe('1,234.5678');
        expect(TanaCalc.formatAmount(1.5e-10)).toBe('0.00000000015');
        expect(TanaCalc.formatAmount(999999999)).toBe('999,999,999');
    });
});

// ============================================================
// 取引の単価の小数: 入庫の仕入単価を商品の価格・取り込み（TRANSACTION_SCHEMA の unitCost）と同じ規則にする
// ============================================================
describe('取引の単価の小数（取り込みと同じ規則）', () => {
    test('UT-TXP-001: 取り込みで受け付ける単価は、入庫の画面の入力でもそのまま受け付ける（往復で値が変わらない）', () => {
        const accepted = [0, 1, 12.5, 0.1, 0.30000000000000004, 1e-7, 1.5e-10, 123456789.123, 999999999, 98.7654321];
        accepted.forEach(v => {
            const imported = TanaCalc.validateImportData({
                appName: 'tana', products: [{ id: 'p1', name: 'a', category: 'consumable' }],
                stock_transactions: [{ id: 't1', productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-01-01', unitCost: v }],
                inventory_counts: [],
            });
            expect(imported.errors).toEqual([]);
            const shown = TanaCalc.formatPlainNumber(v);
            expect(shown).not.toMatch(/e/i);
            expect(TanaCalc.parseAmountInput(shown)).toEqual({ value: v });
            expect(TanaCalc.validateTransaction({ productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-01-01', unitCost: v }).valid).toBe(true);
        });
        // 取り込みで拒む単価は、画面でも拒む
        [-1, 1000000000].forEach(v => {
            const imported = TanaCalc.validateImportData({
                appName: 'tana', products: [{ id: 'p1', name: 'a', category: 'consumable' }],
                stock_transactions: [{ id: 't1', productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-01-01', unitCost: v }],
                inventory_counts: [],
            });
            expect(imported.errors.length).toBeGreaterThan(0);
            expect(TanaCalc.parseAmountInput(String(v)).error).toBeTruthy();
        });
    });

    test('UT-TXP-002: 在庫金額は小数の単価を四捨五入で潰さない（0.4・0.3・0.1 が同じ 0 にならない）', () => {
        const value = (qty, cost) => TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: qty, unitCost: cost }]);
        expect(value(1, 0.4)).toBe(0.4);
        expect(value(1, 0.3)).toBe(0.3);
        expect(value(1, 0.1)).toBe(0.1);
        expect(value(2, 0.25)).toBe(0.5);
        // 整数の単価はこれまでと同じ
        expect(TanaCalc.calculateStockValue([
            { transactionType: 'receive', quantity: 10, unitCost: 100 },
            { transactionType: 'receive', quantity: 10, unitCost: 200 },
            { transactionType: 'use', quantity: -5 },
        ])).toBe(2250);
    });

    test('UT-TXP-003: 在庫金額に浮動小数の誤差を残さない（3×0.1 は 0.3。同じ金額は同じ値になる）', () => {
        const three = TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: 3, unitCost: 0.1 }]);
        const one = TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: 1, unitCost: 0.3 }]);
        expect(three).toBe(0.3);
        expect(three).toBe(one);
        expect(TanaCalc.formatAmount(three)).toBe('0.3');
        // 加重平均を経ても誤差を残さない: (0.1×1 + 0.2×2) / 3 × 3 = 0.5
        expect(TanaCalc.calculateStockValue([
            { transactionType: 'receive', quantity: 1, unitCost: 0.1 },
            { transactionType: 'receive', quantity: 2, unitCost: 0.2 },
        ])).toBe(0.5);
        // 使った後の残り: 1.1×7 を 3 使って 4 残す → 4.4
        expect(TanaCalc.calculateStockValue([
            { transactionType: 'receive', quantity: 7, unitCost: 1.1 },
            { transactionType: 'sell', quantity: -3 },
        ])).toBe(4.4);
        // 大きい値でも有限で、整数の単価なら整数
        expect(TanaCalc.calculateStockValue([{ transactionType: 'receive', quantity: 999999, unitCost: 999999999 }])).toBe(999998999000001);
    });
});

// ============================================================
// 在庫の上限超えを棚卸で直す（T3）・重複行の古い棚卸をまとめる（T4）
// ============================================================
describe('在庫の上限超えを棚卸で直す（T3）', () => {
    const MAX = TanaCalc.MAX_STOCK;
    const ADJ = TanaCalc.MAX_ADJUST_QUANTITY;
    const OVER = 2 * ADJ; // 調整2件ぶん。直す調整は MAX_ADJUST_QUANTITY を超える
    const item = (o) => ({ productId: 'p1', productName: 'n', productCode: 'c', unit: '個', systemQuantity: 0, actualQuantity: 0, status: 'counted', ...o });
    const count = (items, o) => ({ id: 'k1', countDate: '2026-12-07', status: 'completed', items, createdAt: '2026-12-07T00:00:00.000Z', completedAt: '2026-12-07T00:00:00.000Z', ...o });
    const adj = (q, o) => ({ id: 'a1', productId: 'p1', transactionType: 'adjust', quantity: q, date: '2026-12-07', lotNumber: '', expiryDate: '', notes: '', countId: 'k1', createdAt: '2026-12-07T00:00:00.000Z', ...o });
    const file = (o) => ({ appName: 'tana', products: [{ id: 'p1', name: 'n', category: 'retail' }], stock_transactions: [], inventory_counts: [], ...o });

    test('UT-OVF-001: isStockOverflow は ±MAX_STOCK を超える在庫だけ true', () => {
        expect(TanaCalc.isStockOverflow(MAX)).toBe(false);
        expect(TanaCalc.isStockOverflow(-MAX)).toBe(false);
        expect(TanaCalc.isStockOverflow(MAX + 1)).toBe(true);
        expect(TanaCalc.isStockOverflow(-MAX - 1)).toBe(true);
    });

    test('UT-OVF-002: 上限を超えた品目を数えて完了するときだけ、上限を超える調整と帳簿在庫を許す', () => {
        const ok = count([item({ systemQuantity: OVER, actualQuantity: 10 })]);
        expect(TanaCalc.validateCountCompletion(ok, [adj(10 - OVER)])).toBeNull();
        // 数えずに今の在庫で埋めた（実数が上限を超えたまま）なら完了させない
        const filled = count([item({ systemQuantity: OVER, actualQuantity: OVER })]);
        expect(TanaCalc.validateCountCompletion(filled, [])).toMatch(/上限を超えている品目.*数えた実数/);
        // 帳簿在庫が上限内なのに上限を超える調整は拒否（今どおり）
        expect(TanaCalc.validateCountCompletion(count([item({ systemQuantity: 5, actualQuantity: 10 })]), [adj(ADJ + 1)])).toMatch(/調整/);
        // 差が合わない調整も拒否
        expect(TanaCalc.validateCountCompletion(ok, [adj(11 - OVER)])).toMatch(/調整/);
        // 重複した品目は今どおり拒否
        expect(TanaCalc.validateCountCompletion(count([item({ systemQuantity: 1 }), item({ systemQuantity: 1 })]), [])).toMatch(/2回/);
    });

    test('UT-OVF-003: 取り込み: 上限を超えた在庫を棚卸で直した記録（直す前の取引・完了した棚卸・調整）は受け付け、ほかの上限超えは拒否する', () => {
        const before = [
            { id: 't1', productId: 'p1', transactionType: 'adjust', quantity: ADJ, date: '2026-12-01', createdAt: '2026-12-01T00:00:00.000Z' },
            { id: 't2', productId: 'p1', transactionType: 'adjust', quantity: ADJ, date: '2026-12-01', createdAt: '2026-12-01T00:00:00.000Z' },
        ];
        const fixed = file({
            stock_transactions: [...before, adj(10 - OVER)],
            inventory_counts: [count([item({ systemQuantity: OVER, actualQuantity: 10 })])],
        });
        const r = TanaCalc.validateImportData(fixed);
        expect(r.errors).toEqual([]);
        expect(r.valid).toBe(true);
        expect(r.data.stock_transactions.map(t => t.quantity)).toEqual([ADJ, ADJ, 10 - OVER]);
        expect(r.data.inventory_counts[0].items[0].systemQuantity).toBe(OVER);
        // 棚卸を指さない上限超えの調整は拒否
        expect(TanaCalc.validateImportData(file({ stock_transactions: [...before, adj(10 - OVER, { countId: undefined })],
            inventory_counts: [count([item({ systemQuantity: OVER, actualQuantity: 10 })])] })).valid).toBe(false);
        // 棚卸の差と合わない上限超えの調整は拒否
        expect(TanaCalc.validateImportData(file({ stock_transactions: [...before, adj(9 - OVER)],
            inventory_counts: [count([item({ systemQuantity: OVER, actualQuantity: 10 })])] })).valid).toBe(false);
        // 完了した棚卸で、上限を超えた品目の実数が数えた範囲（0〜999999）に無いものは拒否
        expect(TanaCalc.validateImportData(file({ inventory_counts: [count([item({ systemQuantity: OVER, actualQuantity: -5 })])] })).valid).toBe(false);
        // 進行中の棚卸は、上限を超えた帳簿在庫をそのまま持てる（始めた棚卸の書き出しを戻せる）
        expect(TanaCalc.validateImportData(file({ inventory_counts: [count([item({ systemQuantity: OVER, actualQuantity: null, status: 'uncounted' })], { status: 'in_progress', completedAt: undefined })] })).valid).toBe(true);
        // 上限内の普通の取引の上限は今どおり
        expect(TanaCalc.validateImportData(file({ stock_transactions: [{ id: 'r1', productId: 'p1', transactionType: 'receive', quantity: 1000000, date: '2026-12-01' }] })).valid).toBe(false);
    });
});

describe('上限超えの調整の根拠（T3・codex R1-1）', () => {
    test('UT-OVF-004: findUnjustifiedOverLimit は、根拠の完了した棚卸と合わない上限超えの調整を見つける', () => {
        const ADJ = TanaCalc.MAX_ADJUST_QUANTITY;
        const OVER = 2 * ADJ;
        const items = [{ productId: 'p1', systemQuantity: OVER, actualQuantity: 10, status: 'counted' }];
        const fix = { id: 'a1', productId: 'p1', transactionType: 'adjust', quantity: 10 - OVER, countId: 'k1' };
        const normal = { id: 'r1', productId: 'p1', transactionType: 'receive', quantity: 5 };
        expect(TanaCalc.findUnjustifiedOverLimit([normal, fix], [{ id: 'k1', status: 'completed', items }])).toBeNull();
        // 棚卸が進行中に戻された・無い・差が違う → 根拠が無い
        expect(TanaCalc.findUnjustifiedOverLimit([fix], [{ id: 'k1', status: 'in_progress', items }])).toBe(fix);
        expect(TanaCalc.findUnjustifiedOverLimit([fix], [])).toBe(fix);
        expect(TanaCalc.findUnjustifiedOverLimit([fix], [{ id: 'k1', status: 'completed', items: [{ ...items[0], actualQuantity: 11 }] }])).toBe(fix);
    });
});

describe('数量の合計が安全な整数を超えない（T3・codex R1-1 の2）', () => {
    test('UT-OVF-005: 取引の数量の絶対値の合計が Number.MAX_SAFE_INTEGER を超える取り込みは拒否する（並べ方で在庫が変わらないように）', () => {
        const M = Number.MAX_SAFE_INTEGER;
        const tx = (id, q, countId) => ({ id, productId: 'p1', transactionType: 'adjust', quantity: q, date: '2026-12-01', ...(countId ? { countId } : {}) });
        const done = (id, sys) => ({ id, countDate: '2026-12-01', status: 'completed', items: [{ productId: 'p1', productName: 'n', productCode: 'c', unit: '個', systemQuantity: sys, actualQuantity: 0, status: 'counted' }] });
        const r = TanaCalc.validateImportData({ appName: 'tana', products: [{ id: 'p1', name: 'n', category: 'retail' }],
            stock_transactions: [tx('a', M, 'ka'), tx('c', 2), tx('b', -M, 'kb')], inventory_counts: [done('ka', -M), done('kb', M)] });
        expect(r.valid).toBe(false);
        expect(r.errors.join()).toMatch(/数量の合計/);
        expect(TanaCalc.quantitySumExceedsSafe([{ quantity: M }, { quantity: 1 }])).toBe(true);
        expect(TanaCalc.quantitySumExceedsSafe([{ quantity: M - 1 }, { quantity: -1 }])).toBe(false);
    });
});

describe('重複行の古い棚卸をまとめる（T4）', () => {
    const it_ = (pid, o) => ({ productId: pid, productName: pid, productCode: pid, unit: '個', systemQuantity: 3, actualQuantity: null, status: 'uncounted', ...o });

    test('UT-DUP-001: 数が同じ重複は1行にまとめ（最初の位置に残す）、違えば選ばせる組にする。足し合わせない', () => {
        const items = [it_('a'), it_('b', { actualQuantity: 4, status: 'counted' }), it_('a'), it_('c'), it_('b', { actualQuantity: 4, status: 'counted' })];
        const r = TanaCalc.findDuplicateCountItems(items);
        expect(r.merged.map(i => i.productId)).toEqual(['a', 'b', 'c']);
        expect(r.merged[1].actualQuantity).toBe(4);
        expect(r.mergedCount).toBe(2);
        expect(r.conflicts).toEqual([]);

        const diff = [it_('a', { actualQuantity: 2, status: 'counted' }), it_('b'), it_('a', { actualQuantity: 5, status: 'counted' })];
        const d = TanaCalc.findDuplicateCountItems(diff);
        expect(d.conflicts).toEqual([{ productId: 'a', indices: [0, 2], defaultIndex: 2 }]);
        expect(d.merged).toBeNull();
        // 数えた行と数えていない行も「違う数」
        expect(TanaCalc.findDuplicateCountItems([it_('a'), it_('a', { actualQuantity: 0, status: 'counted' })]).conflicts.length).toBe(1);
        // 重複が無ければ何もしない
        expect(TanaCalc.findDuplicateCountItems([it_('a'), it_('b')])).toEqual({ merged: null, mergedCount: 0, conflicts: [] });
    });

    test('UT-DUP-002: 選んだ行の数で1行にする（最初の位置に置く。足し合わせない）', () => {
        const diff = [it_('a', { actualQuantity: 2, status: 'counted' }), it_('b'), it_('a', { actualQuantity: 5, status: 'counted' })];
        const out = TanaCalc.resolveDuplicateCountItem(diff, 'a', 2);
        expect(out.map(i => [i.productId, i.actualQuantity])).toEqual([['a', 5], ['b', null]]);
        expect(TanaCalc.resolveDuplicateCountItem(diff, 'a', 0).map(i => i.actualQuantity)).toEqual([2, null]);
        // 選んだ行がその商品の行でなければ拒否
        expect(() => TanaCalc.resolveDuplicateCountItem(diff, 'a', 1)).toThrow();
        // 元の配列は変えない
        expect(diff.length).toBe(3);
    });
});

// ============================================================
// 在庫一覧レポートの在庫金額の列
// ============================================================
describe('在庫一覧レポートの在庫金額の列', () => {
    const rx = (productId, quantity, unitCost, o) => ({ productId, transactionType: 'receive', quantity, ...(unitCost === undefined ? {} : { unitCost }), ...o });
    const out = (productId, quantity, type) => ({ productId, transactionType: type || 'use', quantity: -quantity });

    test('UT-SVL-001: buildStockSummaryReport の在庫金額は、その商品の取引だけで calculateStockValue と同じ値', () => {
        const products = [{ id: 'A', name: 'a' }, { id: 'B', name: 'b' }, { id: 'C', name: 'c' }];
        const tx = [
            rx('A', 10, 100), rx('A', 10, 200), out('A', 5),
            rx('B', 3, 0.1),
            rx('C', 1, 999),
            { productId: 'X', transactionType: 'receive', quantity: 100, unitCost: 1 }, // 一覧に無い商品の取引は混ざらない
        ];
        const rows = TanaCalc.buildStockSummaryReport(products, tx);
        expect(rows.map(r => r.stockValue)).toEqual([2250, 0.3, 999]);
        rows.forEach(r => {
            expect(r.stockValue).toBe(TanaCalc.calculateStockValue(tx.filter(t => t.productId === r.productId)));
        });
    });

    test('UT-SVL-002: hasUnitCost は、数量が正の入庫に仕入単価（0 を含む数）が1件でもあれば true', () => {
        const rows = TanaCalc.buildStockSummaryReport(
            [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D' }, { id: 'E' }],
            [
                rx('A', 5, 0),                                      // 単価 0 は入れた単価
                rx('B', 5), rx('B', 5, null),                         // 空欄（null）・無し
                rx('C', 5), rx('C', 5, 10),                          // 一部だけ単価あり
                { productId: 'D', transactionType: 'adjust', quantity: 5, unitCost: 10 }, // 入庫でない
                rx('E', 5, NaN),                                     // 数でない
            ]);
        expect(rows.map(r => r.hasUnitCost)).toEqual([true, false, true, false, false]);
    });

    test('UT-SVL-003: formatStockValue は金額を3桁区切り＋「 円」で、小数は丸めずに出す', () => {
        const f = (currentStock, stockValue, hasUnitCost = true) => TanaCalc.formatStockValue({ currentStock, stockValue, hasUnitCost });
        expect(f(1, 1234567)).toBe('1,234,567 円');
        expect(f(3, 1234.5)).toBe('1,234.5 円');
        expect(f(3, 0.3)).toBe('0.3 円');
        expect(f(2, 2e-7)).toBe('0.0000002 円');
        expect(f(999999, 999998999000001)).toBe('999,998,999,000,001 円');
        // 単価 0 で入れた商品は 0 円（単価なしと分ける）
        expect(f(5, 0, true)).toBe('0 円');
    });

    test('UT-SVL-004: 在庫が 0・マイナスなら 0 円（マイナスの金額を出さない）、在庫があって単価が無ければ「単価なし」', () => {
        const f = (currentStock, stockValue, hasUnitCost) => TanaCalc.formatStockValue({ currentStock, stockValue, hasUnitCost });
        expect(f(0, 0, true)).toBe('0 円');
        expect(f(-3, 0, true)).toBe('0 円');
        expect(f(-3, 0, false)).toBe('0 円');
        expect(f(0, 0, false)).toBe('0 円');
        expect(f(5, 0, false)).toBe('単価なし');
        expect(TanaCalc.STOCK_VALUE_NO_COST_LABEL).toBe('単価なし');
        // 実際の取引から作った行でも同じ
        const rows = TanaCalc.buildStockSummaryReport([{ id: 'M' }, { id: 'N' }], [
            rx('M', 2, 100), out('M', 5, 'sell'),
            rx('N', 4),
        ]);
        expect(rows.map(r => [r.currentStock, TanaCalc.formatStockValue(r)])).toEqual([[-3, '0 円'], [4, '単価なし']]);
    });
});
