/**
 * security.e2e.test.js - インポート検証・描画の安全化・配信ヘッダー・不具合修正の E2E テスト
 * 各テストは新しいブラウザコンテキスト（IndexedDB・Service Worker が空）で動かす。
 * 本番の HTML のまま動かし、テストの側で要素やアプリの関数を足さない・差し替えない。
 * 例外は、カメラを使わないための外部ライブラリ html5-qrcode の差し替え（FAKE_SCANNER_LIB）と、ブラウザの API を包むことだけ。
 *
 * 仕様トレーサビリティ: docs/test_specification.md（3.x セキュリティ・不具合修正）
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { watchCsp } = require('./e2e.helpers');

const isE2E = !!(process.env.E2E_APP_IP || process.env.E2E_APP_HOST);
const describeE2E = isE2E ? describe : describe.skip;
const BASE_URL = `http://${process.env.E2E_APP_IP || process.env.E2E_APP_HOST || 'tana-app'}`;
const VERCEL_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf-8'));
const EXPECTED_HEADERS = Object.fromEntries(VERCEL_JSON.headers[0].headers.map(h => [h.key.toLowerCase(), h.value]));
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tana-sec-'));
const STORES = ['products', 'stock_transactions', 'inventory_counts', 'app_settings'];

function writeTmp(name, content) {
    const file = path.join(TMP_DIR, name);
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
}

function httpGet(url) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { timeout: 15000 }, (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** ローカルの今日 + n 日を YYYY-MM-DD で（テストを走らせる側のタイムゾーン） */
function isoDaysFromToday(n, tzDate) {
    const d = tzDate ? new Date(tzDate) : new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const P = (o) => ({ id: 'p1', productCode: 'C-1', name: 'テスト商品', category: 'retail', unit: '個', minStock: 0, isActive: true, trackExpiry: false, ...o });
const T = (o) => ({ id: 't1', productId: 'p1', transactionType: 'receive', quantity: 1, date: '2026-12-01', lotNumber: '', expiryDate: '', notes: '', createdAt: '2026-12-01T00:00:00.000Z', ...o });
const fileOf = (o) => ({ appName: 'tana', version: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', products: [], stock_transactions: [], inventory_counts: [], settings: {}, ...o });
/**
 * html5-qrcode の代わりに配る偽のライブラリ（カメラを使わない）。
 * start に渡された読み取り成功の関数を覚え、window.__scan.read(code) で呼ぶ。
 * window.__scan.deny を true にすると、start がカメラの許可の拒否（NotAllowedError）で失敗する
 */
const FAKE_SCANNER_LIB = `
window.Html5QrcodeSupportedFormats = { EAN_13: 9, EAN_8: 10 };
window.__scan = { starts: 0, stops: 0, running: false, deny: false, onSuccess: null,
    read: function (code) { if (!window.__scan.onSuccess) throw new Error('scanner not started'); window.__scan.onSuccess(code, {}); } };
window.Html5Qrcode = function Html5Qrcode(id, config) { this.id = id; this.config = config; };
window.Html5Qrcode.prototype.start = function (camera, config, onSuccess) {
    window.__scan.starts++;
    if (window.__scan.deny) {
        var err = new Error('Permission denied'); err.name = 'NotAllowedError';
        return Promise.reject(err);
    }
    window.__scan.running = true;
    window.__scan.onSuccess = onSuccess;
    return Promise.resolve();
};
window.Html5Qrcode.prototype.stop = function () {
    if (!window.__scan.running) return Promise.reject(new Error('not running'));
    window.__scan.running = false;
    window.__scan.stops++;
    return Promise.resolve();
};
`;
const JAN_KNOWN = '4900000000016';    // テストで登録する商品の JAN（チェックデジットは正しい・サンプルに無い）
const JAN_UNKNOWN = '4900000000023';  // どの商品にも無い JAN

const XSS = (label) => `<img src=x onerror="window.__x.push('${label}')">`;
const ATTR = (label) => `x" onerror="window.__x.push('${label}')`;

describeE2E('セキュリティ・不具合修正 E2E', () => {
    let browser;
    let context;
    let page;
    let pageErrors;

    jest.setTimeout(120000);

    beforeAll(async () => {
        browser = await puppeteer.launch({
            headless: 'new',
            timeout: 100000, // ディスクが混んでいると初回の起動に30秒ほどかかることがある
            protocolTimeout: 90000,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--use-fake-ui-for-media-stream',
                '--use-fake-device-for-media-stream',
                `--unsafely-treat-insecure-origin-as-secure=${BASE_URL}`
            ]
        });
    }, 90000);

    afterAll(async () => {
        if (browser) await browser.close();
        try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* 無視 */ }
    });

    /** CSP の違反の集め役（ページごと）。どのテストでも1件でも出たら、そのテストを落とす */
    let cspWatchers = [];
    afterEach(async () => {
        const violations = cspWatchers.flatMap(w => w.take());
        cspWatchers = [];
        if (context) await context.close().catch(e => console.warn('context.close:', e.message));
        context = null;
        expect(violations).toEqual([]);
    });

    /**
     * 新しいコンテキストでアプリを開く。お知らせ（notify.html）は既定で止める（トーストを奪うため）。
     * @param {object} [opts]
     * @param {boolean} [opts.empty] - 起動後に全ストアを空にする（サンプルを使わないテスト）
     * @param {boolean} [opts.allowNotify]
     * @param {string} [opts.url]
     * @param {Function} [opts.beforeLoad]
     * @param {boolean} [opts.fakeScanner] - lib/html5-qrcode.min.js を偽のライブラリ（FAKE_SCANNER_LIB）に替えて配る。
     *   本物のカメラを使わずに、読み取り成功の呼び出し口（start に渡された関数）を window.__scan.read で呼べる
     */
    async function openFreshPage({ empty = false, allowNotify = false, url = BASE_URL, beforeLoad, fakeScanner = false } = {}) {
        context = await browser.createIncognitoBrowserContext()
            // 作成に1回失敗したときの、作り直しまでの間隔（条件の待ちではなく再試行の間隔）
            .catch(async () => { await sleep(500); return browser.createIncognitoBrowserContext(); });
        page = await context.newPage();
        page.setDefaultTimeout(20000);
        cspWatchers.push(await watchCsp(page));
        await page.setViewport({ width: 1280, height: 900 });
        pageErrors = [];
        page.on('pageerror', e => pageErrors.push(e.message));
        if (fakeScanner) {
            // Service Worker のキャッシュから本物のライブラリが出ないよう、ページの取得は SW を通さない
            await page.setBypassServiceWorker(true);
        }
        if (!allowNotify || fakeScanner) {
            await page.setRequestInterception(true);
            page.on('request', req => {
                const pathname = new URL(req.url()).pathname;
                if (!allowNotify && pathname === '/notify.html') req.abort();
                else if (fakeScanner && pathname === '/lib/html5-qrcode.min.js') {
                    req.respond({ status: 200, contentType: 'application/javascript', body: FAKE_SCANNER_LIB });
                } else req.continue();
            });
        }
        await page.evaluateOnNewDocument(() => {
            window.__x = [];
            window.__csp = [];
            document.addEventListener('securitypolicyviolation', e => {
                window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
            });
            window.open = () => null;
        });
        if (beforeLoad) await beforeLoad(page);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await waitReady();
        if (empty) {
            // 画面の全削除と同じ状態（全ストアが空で、初回起動を済ませた印だけがある）にする
            await clearStores();
            await dbPut('app_settings', [{ id: 'app_initialized', value: true }]);
            await reload();
        }
    }

    /** アプリの読み込み・保存が終わるのを待つ（<html data-busy> が 0。script.js の trackBusy が数える） */
    const waitIdle = () => page.waitForFunction(
        () => (document.documentElement.dataset.busy || '0') === '0', { timeout: 20000, polling: 50 });

    /** テンキーが開いたことを確かめる（開くときの読み込みは data-busy に数えられるので、印が 0 に戻れば開いている） */
    const numpadOpened = async () => {
        await waitIdle();
        expect(await page.$eval('#numpad-overlay', el => el.hidden)).toBe(false);
    };

    async function waitReady() {
        await page.waitForFunction(() => window.appReady === true, { timeout: 30000, polling: 100 });
    }

    async function reload() {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitReady();
    }

    /** JS の click()（実マウスのクリックは、残ったトーストや固定ヘッダーに当たることがある） */
    const click = (selector) => page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error('要素がありません: ' + sel);
        el.click();
    }, selector);

    /** ある範囲の中で、文字列を含むボタンを探して押す（探して押すを1回で行う） */
    const clickButtonByText = (scopeSel, text) => page.evaluate((sel, t) => {
        const btn = [...document.querySelectorAll(`${sel} button`)].find(b => b.textContent.trim() === t);
        if (!btn) throw new Error('ボタンがありません: ' + t);
        btn.click();
    }, scopeSel, text);

    const clickTab = async (tab) => {
        await page.evaluate(t => document.querySelector(`#main-tab-nav button[data-tab="${t}"]`).click(), tab);
        await page.waitForFunction(t => !document.getElementById(`tab-${t}`).hidden, { polling: 100 }, tab);
    };

    const clickSubTab = async (tab, sub) => {
        await page.evaluate((t, s) => document.querySelector(`#tab-${t} .sub-tab-nav button[data-subtab="${s}"]`).click(), tab, sub);
        await page.waitForFunction(s => {
            const el = document.getElementById(`subtab-${s}`);
            return el && !el.hidden;
        }, { polling: 100 }, sub);
    };

    /** これから出るトーストを待つために、今のトーストの文言を消しておく（帯の #toast と、成功の知らせを浮かせる #toast-float の両方） */
    const resetToast = () => page.evaluate(() => {
        document.getElementById('toast-text').textContent = '';
        document.getElementById('toast-float-text').textContent = '';
    });

    const waitToast = (pattern) => page.waitForFunction(
        (src) => [document.getElementById('toast-text'), document.getElementById('toast-float-text')].some(el => new RegExp(src).test(el.textContent)),
        { timeout: 30000, polling: 100 }, pattern.source || pattern
    );

    /** 出た知らせの文言（成功の知らせが出ていればそれ、無ければ帯） */
    const toastText = () => page.evaluate(() => (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent));

    const dialogOpen = () => page.evaluate(() => !document.getElementById('confirm-dialog').hidden);
    const waitDialog = () => page.waitForFunction(() => !document.getElementById('confirm-dialog').hidden, { polling: 50 });
    const confirmOk = async () => { await waitDialog(); await click('#confirm-ok-btn'); };

    /** DB を直接読む（アプリの関数は使わない） */
    const dbAll = (store) => page.evaluate((s) => new Promise((resolve, reject) => {
        const r = indexedDB.open('TanaDB');
        r.onsuccess = () => {
            const q = r.result.transaction(s, 'readonly').objectStore(s).getAll();
            q.onsuccess = () => { r.result.close(); resolve(q.result); };
            q.onerror = () => reject(q.error);
        };
        r.onerror = () => reject(r.error);
    }), store);

    const dbCounts = async () => {
        const out = {};
        for (const s of STORES) out[s] = (await dbAll(s)).length;
        return out;
    };

    /** DB に直接書く（壊れた既存データ・別のタブの操作の再現用） */
    const dbPut = (store, records) => page.evaluate((s, recs) => new Promise((resolve, reject) => {
        const r = indexedDB.open('TanaDB');
        r.onsuccess = () => {
            const tx = r.result.transaction(s, 'readwrite');
            recs.forEach(rec => tx.objectStore(s).put(rec));
            tx.oncomplete = () => { r.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
    }), store, records);

    const dbDelete = (store, id) => page.evaluate((s, key) => new Promise((resolve, reject) => {
        const r = indexedDB.open('TanaDB');
        r.onsuccess = () => {
            const tx = r.result.transaction(s, 'readwrite');
            tx.objectStore(s).delete(key);
            tx.oncomplete = () => { r.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
    }), store, id);

    const clearStores = () => page.evaluate((stores) => new Promise((resolve, reject) => {
        const r = indexedDB.open('TanaDB');
        r.onsuccess = () => {
            const tx = r.result.transaction(stores, 'readwrite');
            stores.forEach(s => tx.objectStore(s).clear());
            tx.oncomplete = () => { r.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
    }), STORES);

    const stockOf = async (productId) => (await dbAll('stock_transactions'))
        .filter(t => t.productId === productId).reduce((s, t) => s + t.quantity, 0);

    /** 画面のファイル選択からインポートする。確認ダイアログが出たら OK を押すか、出ずにエラーのトーストになるのを待つ */
    async function importFile(file, { accept = true } = {}) {
        await clickTab('settings');
        await resetToast();
        const input = await page.$('#import-file');
        await input.uploadFile(file);
        await page.waitForFunction(() => !document.getElementById('confirm-dialog').hidden
            || (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent) !== '', { polling: 50, timeout: 20000 });
        if (await dialogOpen()) {
            if (!accept) return 'dialog';
            await click('#confirm-ok-btn');
            await page.waitForFunction(() => (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent) !== '', { polling: 50, timeout: 30000 });
        }
        return toastText();
    }

    /** すべての画面を開いて回る（描画の安全性の確認用） */
    async function visitAllScreens() {
        for (const tab of ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings']) {
            await clickTab(tab);
            await waitIdle();
        }
        await clickTab('transactions');
        await clickSubTab('transactions', 'history');
        await waitIdle();
        await clickTab('reports');
        for (const sub of ['report-stock', 'report-history', 'report-expiry', 'report-variance']) {
            await clickSubTab('reports', sub);
            await waitIdle();
        }
    }

    async function fillTransaction(type, { productId, quantity, lot, expiry, unitCost }) {
        await clickTab('transactions');
        await clickSubTab('transactions', type);
        await page.waitForFunction((t, pid) => [...document.getElementById(`${t}-product`).options].some(o => o.value === pid),
            { polling: 100 }, type, productId);
        await page.select(`#${type}-product`, productId);
        await page.$eval(`#${type}-quantity`, (el, v) => { el.value = v; }, String(quantity));
        if (lot !== undefined) {
            // ロット欄の切り替えは data-busy に数えられる
            await waitIdle();
            expect(await page.$eval(`#${type}-lot-number-group`, el => el.hidden)).toBe(false);
            await page.$eval(`#${type}-lot-number`, (el, v) => { el.value = v; }, lot);
        }
        if (expiry !== undefined) await page.$eval(`#${type}-expiry-date`, (el, v) => { el.value = v; }, expiry);
        if (unitCost !== undefined) await page.$eval(`#${type}-unit-cost`, (el, v) => { el.value = v; }, String(unitCost));
    }

    async function saveTransactionViaForm(type, opts) {
        await fillTransaction(type, opts);
        await resetToast();
        await click(`#save-${type}-btn`);
        await waitToast(/記録しました|在庫がマイナス|数量|失敗|見つかりません/);
    }

    // =========================================================================
    // SEC: インポート・描画・ヘッダー
    // =========================================================================

    test('SEC-001: 細工した JSON（XSS 9経路）のインポートは拒否され、DB は変わらない', async () => {
        await openFreshPage({ empty: true });
        const cases = {
            productId: fileOf({ products: [P({ id: `"><img src=x onerror="window.__x.push('id')">` })] }),
            photo: fileOf({ products: [P({ photo: ATTR('photo') })] }),
            txType: fileOf({ products: [P()], stock_transactions: [T({ transactionType: XSS('type') })] }),
            txQuantity: fileOf({ products: [P()], stock_transactions: [T({ quantity: XSS('qty') })] }),
            txProductId: fileOf({ stock_transactions: [T({ productId: `"><img src=x onerror="window.__x.push('pid')">` })] }),
            countDate: fileOf({ products: [P()], inventory_counts: [{ id: 'k1', countDate: XSS('date'), status: 'completed', items: [] }] }),
            countId: fileOf({ products: [P()], inventory_counts: [{ id: `');window.__x.push('cid');//`, countDate: '2026-12-01', status: 'completed', items: [] }] }),
            countItemPhoto: fileOf({ products: [P()], inventory_counts: [{ id: 'k2', countDate: '2026-12-01', status: 'in_progress', items: [{ productId: 'p1', productName: 'n', productCode: 'c', unit: '個', photo: ATTR('cphoto'), systemQuantity: 0, actualQuantity: null, status: 'uncounted' }] }] }),
            minStock: fileOf({ products: [P({ minStock: XSS('min') })] }),
            defaultPrice: fileOf({ products: [P({ defaultPrice: XSS('price') })] })
        };
        for (const [name, data] of Object.entries(cases)) {
            const before = await dbCounts();
            const result = await importFile(writeTmp(`sec001-${name}.json`, data), { accept: true });
            expect([name, result]).toEqual([name, expect.stringMatching(/インポートエラー/)]);
            expect(await dbCounts()).toEqual(before);
        }
        await visitAllScreens();
        expect(await page.evaluate(() => window.__x)).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-002: 既に DB にある細工したデータでも、どの画面でもスクリプトが動かない', async () => {
        await openFreshPage({ empty: true });
        const evilId = `p"><img src=x onerror="window.__x.push('id')">`;
        await dbPut('products', [
            P({ id: evilId, productCode: 'E-1', name: XSS('name'), photo: ATTR('photo'), minStock: XSS('min'), defaultPrice: XSS('price'), unit: XSS('unit'), trackExpiry: true }),
            P({ id: 'p1', productCode: 'E-2', minStock: 5 })
        ]);
        await dbPut('stock_transactions', [
            T({ id: 'x1', transactionType: XSS('type') }),
            T({ id: 'x2', quantity: XSS('qty') }),
            T({ id: 'x3', productId: evilId, lotNumber: XSS('lot'), expiryDate: '2000-01-01', quantity: 3 }),
            T({ id: 'x4', productId: `"><img src=x onerror="window.__x.push('pid')">` })
        ]);
        await dbPut('inventory_counts', [
            { id: `c');window.__x.push('cid');//`, countDate: XSS('date'), status: 'completed', items: [{ productId: 'p1', productName: XSS('iname'), systemQuantity: XSS('sq'), actualQuantity: XSS('aq'), status: 'counted' }] },
            { id: 'k2', countDate: '2026-12-01', status: 'in_progress', items: [{ productId: 'p1', productName: 'n', productCode: 'c', unit: '個', photo: ATTR('cphoto'), systemQuantity: XSS('sq2'), actualQuantity: null, status: 'uncounted' }] }
        ]);
        await reload();
        await visitAllScreens();
        // 商品カード・棚卸の品目・履歴の詳細を実際に開く
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length === 2, { polling: 100 });
        await page.evaluate(() => [...document.querySelectorAll('.product-card')].find(c => c.dataset.id.startsWith('p"')).click());
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 100 });
        await click('#close-product-detail');
        await clickTab('inventory');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await click('#active-count-section .count-item');
        await numpadOpened();
        await click('#numpad-cancel-btn');
        expect(await page.evaluate(() => window.__x)).toEqual([]);
        expect(await page.evaluate(() => document.querySelectorAll('img[onerror], [onclick]').length)).toBe(0);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-003: どの画面にもインラインのイベント属性が無く、CSP の違反も出ない', async () => {
        await openFreshPage();
        await visitAllScreens();
        await clickTab('inventory');
        await click('#start-count-btn');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length > 0, { polling: 100 });
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length > 0, { polling: 100 });
        const inline = await page.evaluate(() => [...document.querySelectorAll('*')]
            .flatMap(el => [...el.attributes].filter(a => /^on/i.test(a.name)).map(a => `${el.tagName}.${a.name}`)));
        expect(inline).toEqual([]);
        expect(await page.evaluate(() => window.__csp)).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test('CSP-001: style-src は self だけで、全タブ・全モーダル・印刷・配信する HTML で CSP の違反が出ない', async () => {
        // nginx（E2E の配信）も vercel.json（本番）も、style-src に 'unsafe-inline' を持たない
        const csp = EXPECTED_HEADERS['content-security-policy'];
        expect(csp).toMatch(/(^|; )style-src 'self'(;|$)/);
        expect(csp).not.toMatch(/unsafe-inline/);
        expect((await httpGet(BASE_URL + '/')).headers['content-security-policy']).toBe(csp);

        // 配信する HTML・CSS・JS に style 属性・<style> 要素・style 属性を組み立てる文字列が無い
        const served = ['/', '/manual.html', '/promotion.html', '/usecases_showcase.html', '/notify.html'];
        for (const p of served) {
            const body = await new Promise((resolve, reject) => http.get(BASE_URL + p, (res) => {
                let data = '';
                res.setEncoding('utf8');
                res.on('data', c => { data += c; });
                res.on('end', () => resolve(data));
            }).on('error', reject));
            expect([p, /<style[\s>]/i.test(body), /\sstyle\s*=/i.test(body)]).toEqual([p, false, false]);
        }
        const scriptJs = fs.readFileSync(path.join(__dirname, 'script.js'), 'utf-8');
        expect(scriptJs).not.toMatch(/style=\\?["']|setAttribute\(\s*['"]style['"]|\.style\.cssText/);

        // 画面を全部開く（各タブ・サブタブ・モーダル・トースト・更新のバナー・印刷）。違反は afterEach の集め役が見る
        await openFreshPage({ fakeScanner: true });
        await visitAllScreens();
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length > 0, { polling: 100 });
        await click('.product-card');
        await waitIdle();
        await click('#product-detail-edit-btn');
        await waitIdle();
        expect(await page.$eval('#product-form-overlay', el => el.hidden)).toBe(false);
        await click('#product-form-overlay .overlay-close-btn');
        await click('#add-product-btn');
        await waitIdle();
        await click('#product-form-overlay .overlay-close-btn');
        await click('.product-card');
        await waitIdle();
        await click('#product-detail-delete-btn');
        await waitDialog();
        await click('#confirm-cancel-btn');
        await clickTab('inventory');
        await click('.count-history-item');
        await waitIdle();
        expect(await page.$eval('#count-history-detail-overlay', el => el.hidden)).toBe(false);
        await click('#close-count-history-detail');
        await click('#start-count-btn');
        await waitIdle();
        await page.waitForSelector('#active-count-section .count-item');
        // 棚卸の進み具合の棒は、幅を CSSOM で入れる（style 属性を組み立てない）
        expect(await page.$eval('#active-count-section .progress-fill', el => el.style.width)).toBe('0%');
        await click('#active-count-section .count-item');
        await numpadOpened();
        await click('#numpad-cancel-btn');
        await openScannerBy('#product-scan-fab');
        await click('#scan-close-btn');
        await page.evaluate(() => { showUpdateBanner(); showToast('確認', 'success'); });
        expect(await page.$eval('#toast', el => getComputedStyle(el).display)).toBe('block');
        for (const tab of ['dashboard', 'reports']) {
            await clickTab(tab);
            await waitIdle();
            await page.emulateMediaType('print');
            await page.pdf({ format: 'A4' });
            await page.emulateMediaType(null);
        }
        // 配信する文書のページ
        for (const p of ['/manual.html', '/promotion.html', '/usecases_showcase.html']) {
            await page.goto(BASE_URL + p, { waitUntil: 'networkidle0' });
            // 外のスタイルシートが効いている（文字の色が既定の黒でない＝docs.css が読めた）
            expect(await page.evaluate(() => document.styleSheets.length)).toBeGreaterThan(0);
        }
        expect(pageErrors).toEqual([]);
    });

    test('SEC-004: nginx のヘッダーが vercel.json と一致し、テストのファイルは配信しない', async () => {
        for (const p of ['/', '/index.html', '/script.js', '/style.css', '/sw.js']) {
            const res = await httpGet(BASE_URL + p);
            expect([p, res.status]).toEqual([p, 200]);
            for (const [key, value] of Object.entries(EXPECTED_HEADERS)) {
                expect([p, key, res.headers[key]]).toEqual([p, key, value]);
            }
        }
        expect(EXPECTED_HEADERS['permissions-policy']).toMatch(/camera=\(self\)/);
        expect(EXPECTED_HEADERS['content-security-policy']).toMatch(/script-src 'self'(;|$)/);
        const testFiles = ['/e2e.test.js', '/e2e.workflow.test.js', '/e2e.helpers.js', '/tana.calc.test.js', '/security.e2e.test.js', '/update.e2e.test.js', '/test-fixtures/sw.origin-master.js', '/test-fixtures/old-versions/versions.json'];
        for (const p of testFiles) {
            const res = await httpGet(BASE_URL + p);
            expect([p, res.status]).toEqual([p, 404]);
            // 本番（Vercel）は redirects で / へ送る
            const redirected = VERCEL_JSON.redirects.some(r => new RegExp('^' + r.source + '$').test(p));
            expect([p, redirected]).toEqual([p, true]);
        }
    });

    test('SEC-005: 在庫設定の既定の取引種別が壊れていても入出庫の画面は壊れない（V2）', async () => {
        await openFreshPage();
        await dbPut('app_settings', [{ id: 'inventory_settings', value: { defaultTransactionType: 'x]', scanSoundEnabled: true } }]);
        await reload();
        await clickTab('transactions');
        const visible = await page.evaluate(() => [...document.querySelectorAll('#tab-transactions .subtab-content')].filter(e => !e.hidden).map(e => e.id));
        expect(visible).toEqual(['subtab-receive']);
        await clickTab('settings');
        expect(await page.$eval('#default-transaction-type', el => el.value)).toBe('receive');
        expect(pageErrors).toEqual([]);
    });

    test('SEC-006: URL の tab に知らない値を入れてもダッシュボードを出す', async () => {
        await openFreshPage({ url: BASE_URL + '/?tab=%22%3E%3Cimg' });
        expect(await page.evaluate(() => !document.getElementById('tab-dashboard').hidden)).toBe(true);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-007: 画面のエクスポート→全削除→インポートで全項目が戻る（通知設定・写真・削除済み・棚卸を含む）', async () => {
        await openFreshPage();
        const downloadDir = fs.mkdtempSync(path.join(TMP_DIR, 'dl-'));
        const client = await page.target().createCDPSession();
        await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
        // 通知を OFF・削除済みの商品・写真つきの商品を用意する
        await clickTab('settings');
        await page.evaluate(() => { const el = document.getElementById('setting-notify-enabled'); el.checked = false; el.dispatchEvent(new Event('change')); });
        // 通知の設定の保存は data-busy に数えられる。印が 0 に戻れば DB に書かれている
        await waitIdle();
        expect((await dbAll('app_settings')).find(r => r.id === 'notification_enabled').value).toBe(false);
        await dbPut('products', [P({ id: 'rt_photo', productCode: 'RT-1', name: '写真つき', photo: 'data:image/png;base64,iVBORw0KGgo=' }), P({ id: 'rt_del', productCode: 'RT-2', name: '削除済み', isActive: false })]);
        const before = {};
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) before[s] = await dbAll(s);
        await resetToast();
        await click('#export-data-btn');
        await waitToast(/エクスポートしました/);
        const findExport = () => fs.readdirSync(downloadDir).find(f => /^tana_export_.*\.json$/.test(f));
        const deadline = Date.now() + 15000;
        while (!findExport() && Date.now() < deadline) await sleep(100); // ファイルが出るまでの見回りの間隔
        expect(findExport()).toBeTruthy();
        const file = path.join(downloadDir, findExport());
        const exported = JSON.parse(fs.readFileSync(file, 'utf-8'));
        expect(exported.settings.notification_enabled).toBe(false);
        // 画面の全削除（2段の確認）
        await resetToast();
        await click('#delete-all-btn');
        await confirmOk();
        await page.waitForFunction(() => !!document.getElementById('confirm-delete-input'), { polling: 50 });
        await page.$eval('#confirm-delete-input', el => { el.value = '削除'; });
        await click('#confirm-ok-btn');
        await waitToast(/全データを削除しました/);
        expect((await dbCounts()).products).toBe(0);
        // 画面からインポート
        const result = await importFile(file);
        expect(result).toMatch(/インポートが完了しました/);
        const byId = (arr) => Object.fromEntries(arr.map(r => [r.id, r]));
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) {
            const after = byId(await dbAll(s));
            for (const rec of before[s]) {
                const { varianceReport: _a, ...expected } = rec;
                const { varianceReport: _b, ...actual } = after[rec.id] || {};
                expect([s, actual]).toEqual([s, expected]);
            }
        }
        const settings = Object.fromEntries((await dbAll('app_settings')).map(r => [r.id, r.value]));
        expect(settings.notification_enabled).toBe(false);
        await clickTab('settings');
        expect(await page.$eval('#setting-notify-enabled', el => el.checked)).toBe(false);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-008: 進行中の棚卸が重なるインポートは丸ごと取り消され、何も書かれない', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P()]);
        await dbPut('inventory_counts', [{ id: 'k-db', countDate: '2026-12-01', status: 'in_progress', items: [] }]);
        await reload();
        const before = await dbCounts();
        const data = fileOf({
            products: [P({ id: 'imp_new', productCode: 'NEW-1', name: '新しい商品' })],
            stock_transactions: [T({ id: 'imp_tx', productId: 'imp_new', quantity: 4 })],
            inventory_counts: [{ id: 'k-file', countDate: '2026-12-02', status: 'in_progress', items: [] }]
        });
        const result = await importFile(writeTmp('sec008.json', data));
        expect(result).toMatch(/棚卸/);
        expect(await dbCounts()).toEqual(before);
    });

    test('SEC-009: 既存の有効な商品と商品コードが重なる商品は、次の番号に振り直して取り込み、次のエクスポートも取り込める', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'db1', productCode: 'P-0007', name: '既存' })]);
        await reload();
        const data = fileOf({ products: [P({ id: 'f1', productCode: 'P-0007', name: '取り込み' })], stock_transactions: [T({ id: 'f1tx', productId: 'f1', quantity: 2 })] });
        const result = await importFile(writeTmp('sec009.json', data));
        expect(result).toMatch(/インポートが完了しました/);
        expect(result).toMatch(/振り直し/);
        const products = await dbAll('products');
        const imported = products.find(p => p.id === 'f1');
        expect(imported.productCode).toBe('P-0008');
        expect(products.find(p => p.id === 'db1').productCode).toBe('P-0007');
        expect(await stockOf('f1')).toBe(2);
        // 同じファイルをもう一度（同じ id は上書き）→ 有効な商品どうしでコードは重ならない
        const again = await importFile(writeTmp('sec009b.json', fileOf({ products: products, stock_transactions: await dbAll('stock_transactions') })));
        expect(again).toMatch(/インポートが完了しました/);
        const codes = (await dbAll('products')).filter(p => p.isActive !== false).map(p => p.productCode);
        expect(new Set(codes).size).toBe(codes.length);
    });

    test('SEC-010: 確認ダイアログの間に参照先の商品が消えたら、インポートは何も書かない（④）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'gone', productCode: 'G-1' })]);
        await reload();
        const before = await dbCounts();
        const data = fileOf({ products: [P({ id: 'keep', productCode: 'K-1' })], stock_transactions: [T({ id: 'tx_gone', productId: 'gone', quantity: 3 })] });
        expect(await importFile(writeTmp('sec010.json', data), { accept: false })).toBe('dialog');
        await dbDelete('products', 'gone');
        await resetToast();
        await click('#confirm-ok-btn');
        await waitToast(/インポート/);
        expect(await toastText()).toMatch(/商品/);
        const after = await dbCounts();
        expect(after).toEqual({ ...before, products: before.products - 1 });
        expect((await dbAll('products')).map(p => p.id)).toEqual([]);
    });

    test('SEC-011: 設定は決まったキーだけ取り込み、通知の印・__proto__・知らないキーは書かない', async () => {
        await openFreshPage({ empty: true });
        const raw = '{"appName":"tana","products":[{"id":"p1","productCode":"C1","name":"ok","category":"retail","isActive":true}],"stock_transactions":[],"inventory_counts":[],'
            + '"settings":{"__proto__":{"polluted":1},"notification_hash":"x","notification_enabled":false,"evil_key":{"a":1},"business_info":{"businessName":"取込事業者"}}}';
        const result = await importFile(writeTmp('sec011.json', raw));
        expect(result).toMatch(/インポートが完了しました/);
        const keys = (await dbAll('app_settings')).map(r => r.id).sort();
        expect(keys).toEqual(expect.arrayContaining(['business_info', 'notification_enabled']));
        expect(keys).not.toContain('__proto__');
        expect(keys).not.toContain('notification_hash');
        expect(keys).not.toContain('evil_key');
        expect(await page.evaluate(() => ({}).polluted)).toBeUndefined();
    });

    // =========================================================================
    // BUG: 不具合の修正
    // =========================================================================

    test('BUG-001: 棚卸のテンキーで 0 も空も確定できる（B1）', async () => {
        await openFreshPage();
        await clickTab('inventory');
        await click('#start-count-btn');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length > 1, { polling: 100 });
        const countItem = (i) => page.evaluate((idx) => document.querySelectorAll('#active-count-section .count-item')[idx].click(), i);
        await countItem(0);
        await numpadOpened();
        await click('.numpad-btn[data-numpad="0"]');
        await click('#numpad-confirm-btn');
        await page.waitForFunction(() => document.getElementById('numpad-overlay').hidden, { polling: 50 });
        expect(await page.$eval('#numpad-display', el => el.textContent)).not.toMatch(/confirm/);
        await countItem(1);
        await numpadOpened();
        await click('.numpad-btn[data-numpad="C"]');
        await click('#numpad-confirm-btn');
        await page.waitForFunction(() => document.getElementById('numpad-overlay').hidden, { polling: 50 });
        const count = (await dbAll('inventory_counts')).find(c => c.status === 'in_progress');
        expect(count.items[0]).toMatchObject({ actualQuantity: 0, status: 'counted' });
        expect(count.items[1]).toMatchObject({ actualQuantity: 0, status: 'counted' });
        // 数字を押して確定すると、その数になる
        await countItem(2);
        await numpadOpened();
        await click('.numpad-btn[data-numpad="C"]');
        await click('.numpad-btn[data-numpad="1"]');
        await click('.numpad-btn[data-numpad="2"]');
        await click('#numpad-confirm-btn');
        await page.waitForFunction(() => document.getElementById('numpad-overlay').hidden, { polling: 50 });
        const count2 = (await dbAll('inventory_counts')).find(c => c.status === 'in_progress');
        expect(count2.items[2]).toMatchObject({ actualQuantity: 12, status: 'counted' });
    });

    test('BUG-002: 棚卸の最中の入庫を調整で二重に数えない（完了時点の在庫で調整する。B2）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'm1', productCode: 'M-1', name: '棚卸中の入庫' })]);
        await dbPut('stock_transactions', [T({ id: 'm1r', productId: 'm1', quantity: 245 })]);
        await reload();
        await clickTab('inventory');
        await click('#start-count-btn');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await saveTransactionViaForm('receive', { productId: 'm1', quantity: 5 });
        expect(await stockOf('m1')).toBe(250);
        await clickTab('inventory');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await click('#active-count-section .count-item');
        await numpadOpened();
        await click('.numpad-btn[data-numpad="C"]');
        for (const d of ['2', '5', '0']) await click(`.numpad-btn[data-numpad="${d}"]`);
        await click('#numpad-confirm-btn');
        await page.waitForFunction(() => document.getElementById('numpad-overlay').hidden, { polling: 50 });
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await waitToast(/棚卸完了/);
        expect(await stockOf('m1')).toBe(250);
    });

    test('BUG-003: 棚卸完了の連打で調整が二重にならない（B6）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'd1', productCode: 'D-1' })]);
        await dbPut('stock_transactions', [T({ id: 'd1r', productId: 'd1', quantity: 10 })]);
        await dbPut('inventory_counts', [{ id: 'dc', countDate: '2026-12-01', status: 'in_progress', items: [{ productId: 'd1', productName: 'テスト商品', productCode: 'D-1', unit: '個', photo: '', systemQuantity: 10, actualQuantity: 13, status: 'counted' }] }]);
        await reload();
        await clickTab('inventory');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await page.evaluate(() => {
            const b = [...document.querySelectorAll('#active-count-section button')].find(x => x.textContent.trim() === '棚卸完了');
            b.click(); b.click();
        });
        await confirmOk();
        await waitToast(/棚卸完了/);
        await waitIdle();
        // 2回目の押下が確認ダイアログを出していたら OK まで押し、それでも二重にならないことを見る
        if (await dialogOpen()) await click('#confirm-ok-btn');
        await waitIdle();
        const adjusts = (await dbAll('stock_transactions')).filter(t => t.transactionType === 'adjust');
        expect(adjusts).toHaveLength(1);
        expect(adjusts[0]).toMatchObject({ productId: 'd1', quantity: 3, countId: 'dc' });
        expect(await stockOf('d1')).toBe(13);
        expect((await dbAll('inventory_counts')).filter(c => c.status === 'completed')).toHaveLength(1);
    });

    test('BUG-004: 入出庫の保存の連打で二重に登録せず、保存後はフォームが空になる（B7・#04）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 's1', productCode: 'S-1' })]);
        await reload();
        await fillTransaction('receive', { productId: 's1', quantity: 5 });
        await resetToast();
        await page.evaluate(() => { const b = document.getElementById('save-receive-btn'); b.click(); b.click(); b.click(); });
        await waitToast(/記録しました/);
        await waitIdle();
        expect((await dbAll('stock_transactions')).filter(t => t.productId === 's1')).toHaveLength(1);
        expect(await page.$eval('#receive-quantity', el => el.value)).toBe('');
        expect(await page.$eval('#receive-product', el => el.value)).toBe('');
    });

    test('BUG-005: 期限の近いロットを使い切ったら、期限アラート・レポートから消える（B3）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'e1', productCode: 'E-1', name: '期限テスト品', trackExpiry: true, expiryAlertDays: 30 })]);
        await reload();
        await saveTransactionViaForm('receive', { productId: 'e1', quantity: 10, lot: 'L1', expiry: isoDaysFromToday(5) });
        await saveTransactionViaForm('receive', { productId: 'e1', quantity: 4, lot: 'L2', expiry: isoDaysFromToday(200) });
        await saveTransactionViaForm('use', { productId: 'e1', quantity: 10 });
        await clickTab('dashboard');
        await page.waitForFunction(() => document.getElementById('dashboard-expiry-count').textContent === '0', { polling: 100, timeout: 10000 }).catch(() => {});
        expect(await page.$eval('#dashboard-expiry-count', el => el.textContent)).toBe('0');
        await clickTab('reports');
        await clickSubTab('reports', 'report-expiry');
        await page.waitForFunction(() => document.querySelectorAll('#expiry-report-table tbody tr').length > 0, { polling: 100 });
        // 使い切った L1 は出ず、残っている L2 だけが出る
        const lots = await page.$$eval('#expiry-report-table tbody tr', trs => trs.map(tr => tr.children[1].textContent));
        expect(lots).toEqual(['L2']);
    });

    test('BUG-006: 在庫金額順の並べ替えがアプリの保存形式（使用は負数）で正しい（B4）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'va', productCode: 'V-A', name: 'Aたくさん使った' }), P({ id: 'vb', productCode: 'V-B', name: 'B使っていない' })]);
        await dbPut('stock_transactions', [
            T({ id: 'va1', productId: 'va', quantity: 10, unitCost: 100 }),
            T({ id: 'va2', productId: 'va', transactionType: 'use', quantity: -8 }),
            T({ id: 'vb1', productId: 'vb', quantity: 3, unitCost: 100 })
        ]);
        await reload();
        await clickTab('reports');
        await clickSubTab('reports', 'report-stock');
        await page.select('#stock-report-sort', 'value');
        await page.waitForFunction(() => {
            const rows = document.querySelectorAll('#stock-report-table tbody tr');
            return rows.length === 2;
        }, { polling: 100 });
        await waitIdle();
        const names = await page.$$eval('#stock-report-table tbody tr', trs => trs.map(tr => tr.children[1].textContent));
        expect(names).toEqual(['B使っていない', 'Aたくさん使った']);
    });

    test('BUG-007: 全削除して再読み込みしてもサンプルが戻らず、設定欄に旧値が残らない（B8・B9）', async () => {
        await openFreshPage();
        await clickTab('settings');
        await page.$eval('#business-name', el => { el.value = '旧事業者'; });
        await resetToast();
        await click('#save-business-info-btn');
        await waitToast(/保存しました/);
        await resetToast();
        await click('#delete-all-btn');
        await confirmOk();
        await page.waitForFunction(() => !!document.getElementById('confirm-delete-input'), { polling: 50 });
        await page.$eval('#confirm-delete-input', el => { el.value = '削除'; });
        await click('#confirm-ok-btn');
        await waitToast(/全データを削除しました/);
        await clickTab('settings');
        expect(await page.$eval('#business-name', el => el.value)).toBe('');
        await reload();
        await waitIdle();
        expect((await dbCounts()).products).toBe(0);
        expect(await toastText()).not.toMatch(/サンプルデータを読み込みました/);
    });

    test('BUG-008: 期限レポートの行が崩れない（tr は table-row、状態はバッジ。B10）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'r1', productCode: 'R-1', name: '期限行', trackExpiry: true, expiryAlertDays: 30 })]);
        await dbPut('stock_transactions', [
            T({ id: 'r1a', productId: 'r1', quantity: 1, lotNumber: 'EXP', expiryDate: isoDaysFromToday(-3) }),
            T({ id: 'r1b', productId: 'r1', quantity: 1, lotNumber: 'WARN', expiryDate: isoDaysFromToday(10) }),
            T({ id: 'r1c', productId: 'r1', quantity: 1, lotNumber: 'OK', expiryDate: isoDaysFromToday(100) })
        ]);
        await reload();
        await clickTab('reports');
        await clickSubTab('reports', 'report-expiry');
        await page.waitForFunction(() => document.querySelectorAll('#expiry-report-table tbody tr').length === 3, { polling: 100 });
        const rows = await page.$$eval('#expiry-report-table tbody tr', trs => trs.map(tr => ({
            display: getComputedStyle(tr).display,
            badge: getComputedStyle(tr.querySelector('td:last-child span')).display,
            width: Math.round(tr.getBoundingClientRect().width),
            tableWidth: Math.round(tr.closest('table').getBoundingClientRect().width)
        })));
        rows.forEach(r => {
            expect(r.display).toBe('table-row');
            expect(r.badge).toBe('inline-block');
            expect(r.width).toBe(r.tableWidth);
        });
    });

    test('BUG-009: hidden の要素はどの画面でも表示されない（新規登録の写真・写真を削除・テンキーの写真。B11）', async () => {
        await openFreshPage();
        await clickTab('products');
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden, { polling: 50 });
        const shown = () => page.evaluate(() => [...document.querySelectorAll('[hidden]')]
            .filter(e => getComputedStyle(e).display !== 'none')
            .map(e => (e.id ? '#' + e.id : e.tagName + '.' + e.className)));
        expect(await shown()).toEqual([]);
        expect(await page.$eval('#photo-preview', el => el.hasAttribute('src'))).toBe(false);
        await click('#cancel-product-btn');
        await clickTab('inventory');
        await click('#start-count-btn');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length > 0, { polling: 100 });
        await click('#active-count-section .count-item');
        await numpadOpened();
        expect(await shown()).toEqual([]);
    });

    test('BUG-010: 削除した商品の在庫は合計に入らず、削除した商品のコードで新規登録できる（B12）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'live', productCode: 'L-1', name: '残す' }), P({ id: 'dead', productCode: 'REUSE-1', name: '消す' })]);
        await dbPut('stock_transactions', [T({ id: 'l1', productId: 'live', quantity: 7 }), T({ id: 'd1', productId: 'dead', quantity: 100 })]);
        await reload();
        // 画面から商品を削除する
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length === 2, { polling: 100 });
        await page.evaluate(() => document.querySelector('.product-card[data-id="dead"]').click());
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        await resetToast();
        await click('#product-detail-delete-btn');
        await confirmOk();
        await waitToast(/削除しました/);
        // 削除の書き込みと描き直しは data-busy に数えられる
        await waitIdle();
        await clickTab('dashboard');
        await waitIdle();
        expect(await page.$eval('#dashboard-total-stock', el => el.textContent)).toBe('7');
        // 同じコードで新規登録
        await clickTab('products');
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden, { polling: 50 });
        await page.$eval('#product-code', el => { el.value = 'REUSE-1'; });
        await page.$eval('#product-name', el => { el.value = '再登録'; });
        await page.select('#product-category', 'retail');
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/登録しました|使用されています|失敗/);
        expect(await toastText()).toMatch(/登録しました/);
        const reused = (await dbAll('products')).filter(p => p.productCode === 'REUSE-1' && p.isActive !== false);
        expect(reused.map(p => p.name)).toEqual(['再登録']);
        // 有効な商品どうしのコードの重複は拒否
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden, { polling: 50 });
        await page.$eval('#product-code', el => { el.value = 'L-1'; });
        await page.$eval('#product-name', el => { el.value = '重複'; });
        await page.select('#product-category', 'retail');
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/使用されています/);
    });

    test('BUG-011: 後から登録した商品が、再読み込みなしで履歴・レポートの商品フィルタに出る（B13）', async () => {
        await openFreshPage();
        await clickTab('transactions');
        await clickSubTab('transactions', 'history');
        await clickTab('reports');
        await clickSubTab('reports', 'report-history');
        await clickTab('products');
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden, { polling: 50 });
        await page.$eval('#product-name', el => { el.value = 'あとから登録'; });
        await page.select('#product-category', 'retail');
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/登録しました/);
        await clickTab('transactions');
        await clickSubTab('transactions', 'history');
        await page.waitForFunction(() => [...document.getElementById('history-product-filter').options].some(o => o.textContent === 'あとから登録'), { polling: 100, timeout: 10000 });
        await clickTab('reports');
        await clickSubTab('reports', 'report-history');
        await page.waitForFunction(() => [...document.getElementById('report-history-product').options].some(o => o.textContent === 'あとから登録'), { polling: 100, timeout: 10000 });
    });

    test('BUG-012: 数量の 1.9・1e3・巨大な数は丸めずに拒否する（B14）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'q1', productCode: 'Q-1' })]);
        await reload();
        for (const v of ['1.9', '1e3', '99999999999999999999']) {
            await fillTransaction('receive', { productId: 'q1', quantity: v });
            await resetToast();
            await click('#save-receive-btn');
            await waitToast(/数量/);
        }
        expect(await dbAll('stock_transactions')).toEqual([]);
    });

    test('BUG-013: お知らせの確認（?_t=）を Service Worker がキャッシュに溜めない（B15）', async () => {
        await openFreshPage({ allowNotify: true });
        await page.evaluate(() => navigator.serviceWorker.ready);
        await reload();
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, { polling: 100 });
        await reload();
        await reload();
        // 固定の待ちを残す（何も起きないことの確認）: お知らせの確認（?_t=）の応答を Service Worker が
        // キャッシュに入れる処理は、ページから見える印を出さない。入れないことを確かめるため、入れるなら
        // 入り終わるだけの時間を置いてからキャッシュを見る
        await sleep(1000);
        const keys = await page.evaluate(async () => {
            const out = [];
            for (const name of await caches.keys()) {
                const c = await caches.open(name);
                (await c.keys()).forEach(r => out.push(r.url));
            }
            return out;
        });
        expect(keys.filter(u => u.includes('?'))).toEqual([]);
        expect(keys.filter(u => u.includes('notify.html'))).toEqual([]);
    });

    test('BUG-014: 期限当日は「期限切れ」にしない（西のタイムゾーンでも。B5）', async () => {
        await openFreshPage({ empty: true, beforeLoad: (p) => p.emulateTimezone('America/Los_Angeles') });
        const todayLA = await page.evaluate(() => {
            const d = new Date();
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        });
        await dbPut('products', [P({ id: 'z1', productCode: 'Z-1', name: '当日期限', trackExpiry: true, expiryAlertDays: 0 })]);
        await dbPut('stock_transactions', [T({ id: 'z1a', productId: 'z1', quantity: 2, lotNumber: 'TODAY', expiryDate: todayLA })]);
        await reload();
        await clickTab('reports');
        await clickSubTab('reports', 'report-expiry');
        await page.waitForFunction(() => document.querySelectorAll('#expiry-report-table tbody tr').length === 1, { polling: 100 });
        const row = await page.$eval('#expiry-report-table tbody tr', tr => [...tr.children].map(td => td.textContent));
        expect(row[3]).toBe('0 日');
        expect(row[4]).not.toMatch(/期限切れ/);
    });

    test('BUG-015: 商品コードの自動採番は P-NNNN の最大値＋1（#19）、期限アラート日数の初期値は在庫設定の値（#07）', async () => {
        await openFreshPage();
        await dbPut('app_settings', [{ id: 'inventory_settings', value: { lowStockThreshold: 10, expiryWarningDays: 60 } }]);
        await reload();
        await clickTab('products');
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden, { polling: 50 });
        await page.waitForFunction(() => document.getElementById('product-code').value !== '', { polling: 50 });
        expect(await page.$eval('#product-code', el => el.value)).toBe('P-0016');
        expect(await page.$eval('#product-expiry-alert-days', el => el.value)).toBe('60');
    });

    test('BUG-016: 商品を編集して保存するだけで、期限アラート日数 0 が 30 に変わらない（⑥）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'k0', productCode: 'K-0', name: '0日', trackExpiry: true, expiryAlertDays: 0, minStock: 0, defaultPrice: 0 })]);
        await reload();
        await clickTab('products');
        await page.waitForFunction(() => !!document.querySelector('.product-card[data-id="k0"]'), { polling: 100 });
        await page.evaluate(() => document.querySelector('.product-card[data-id="k0"]').click());
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        await click('#product-detail-edit-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-name').value === '0日', { polling: 50 });
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/更新しました/);
        const saved = (await dbAll('products')).find(p => p.id === 'k0');
        expect(saved).toMatchObject({ expiryAlertDays: 0, minStock: 0, trackExpiry: true });
    });

    test('BUG-017: 使用の確認ダイアログの間に別のタブで商品が消えたら、取引を書かない（④）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'g1', productCode: 'G-1' })]);
        await reload();
        await fillTransaction('use', { productId: 'g1', quantity: 3 });
        await click('#save-use-btn');
        await waitDialog();
        expect(await page.$eval('#confirm-message', el => el.textContent)).toMatch(/マイナス/);
        await dbDelete('products', 'g1');
        await resetToast();
        await click('#confirm-ok-btn');
        await waitToast(/見つかりません|削除/);
        expect(await dbAll('stock_transactions')).toEqual([]);
    });

    test('BUG-018: カメラの起動中に閉じても、起動後にカメラを止める（#09）', async () => {
        await openFreshPage({
            beforeLoad: (p) => p.evaluateOnNewDocument(() => {
                // ブラウザの API だけを包み、作られたトラックを記録する（アプリの関数は差し替えない）
                window.__tracks = [];
                window.__gum = { calls: 0, settled: 0 };
                const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = async (c) => {
                    window.__gum.calls++;
                    try {
                        await new Promise(r => setTimeout(r, 800)); // 遅いカメラの起動を再現する（待ちではなく条件づくり）
                        // テストの偽のカメラには背面の指定（facingMode: exact）が無いので、条件を外して必ず起動させる
                        // （起動に失敗するとトラックができず、「止めたか」を確かめられない）
                        const s = await orig({ video: true, audio: false });
                        s.getTracks().forEach(t => window.__tracks.push(t));
                        return s;
                    } finally {
                        window.__gum.settled++;
                    }
                };
            })
        });
        await clickTab('products');
        await click('#product-scan-fab');
        await page.waitForFunction(() => !document.getElementById('scan-overlay').hidden, { polling: 50 });
        await click('#scan-close-btn');
        // カメラの起動（getUserMedia）が成功・失敗のどちらかで終わり、できたトラックがあれば止められるのを待つ
        await page.waitForFunction(() => window.__gum.calls > 0 && window.__gum.settled === window.__gum.calls
            && window.__tracks.length > 0 && window.__tracks.every(t => t.readyState === 'ended'), { polling: 100, timeout: 15000 });
        const states = await page.evaluate(() => window.__tracks.map(t => t.readyState));
        expect(states.length).toBeGreaterThan(0);
        expect(states.filter(s => s === 'live')).toEqual([]);
    });

    test('BUG-020: 自前の期限アラート日数を持たない商品は、編集・新規の保存で日数を書き込まず、在庫設定の既定に従い続ける（⑥）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'q1', productCode: 'Q-1', name: '既定に従う', trackExpiry: true })]);
        await reload();
        await clickTab('products');
        await page.waitForFunction(() => !!document.querySelector('.product-card[data-id="q1"]'), { polling: 100 });
        await page.evaluate(() => document.querySelector('.product-card[data-id="q1"]').click());
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        await click('#product-detail-edit-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-name').value === '既定に従う', { polling: 50 });
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/更新しました/);
        expect((await dbAll('products')).find(p => p.id === 'q1').expiryAlertDays).toBeUndefined();

        // 新規登録でも、日数の欄に触れなければ書き込まない
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-code').value !== '', { polling: 50 });
        await page.$eval('#product-name', el => { el.value = '新規・既定'; });
        await page.$eval('#product-track-expiry', el => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/登録しました/);
        expect((await dbAll('products')).find(p => p.name === '新規・既定').expiryAlertDays).toBeUndefined();
    });

    test('BUG-021: 進行中の棚卸の品目が、ファイルにも既存のデータにも無い商品を指すインポートは拒否する', async () => {
        await openFreshPage({ empty: true });
        const data = fileOf({
            products: [P({ id: 'g1', productCode: 'G-1', name: '実在' })],
            inventory_counts: [{ id: 'c-ghost', countDate: '2026-12-01', status: 'in_progress', createdAt: '2026-12-01T00:00:00.000Z',
                items: [{ productId: 'zzz', productName: '幽霊', productCode: 'Z-1', unit: '個', systemQuantity: 0, actualQuantity: 5, status: 'counted' }] }],
        });
        const result = await importFile(writeTmp('bug021.json', data));
        expect(result).toMatch(/インポートエラー/);
        expect(await dbCounts()).toMatchObject({ products: 0, inventory_counts: 0 });
    });

    test('BUG-022: 商品コードが空の有効な商品が2件あっても、それぞれ編集して保存できる', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'e1', productCode: '', name: 'コード無し1' }), P({ id: 'e2', productCode: '', name: 'コード無し2' })]);
        await reload();
        await clickTab('products');
        await page.waitForFunction(() => !!document.querySelector('.product-card[data-id="e1"]'), { polling: 100 });
        await page.evaluate(() => document.querySelector('.product-card[data-id="e1"]').click());
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        await click('#product-detail-edit-btn');
        await page.waitForFunction(() => document.getElementById('product-name').value === 'コード無し1', { polling: 50 });
        await page.$eval('#product-name', el => { el.value = 'コード無し1（直した）'; });
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/更新しました|使用されています|失敗/);
        expect(await toastText()).toMatch(/更新しました/);
        expect((await dbAll('products')).find(p => p.id === 'e1').name).toBe('コード無し1（直した）');
    });

    test('BUG-023: 履歴の「削除された商品」の行を押しても、編集・削除のできる詳細画面を開かない', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'x1', productCode: 'X-1', name: '消した商品', isActive: false })]);
        await dbPut('stock_transactions', [T({ id: 'x1t', productId: 'x1', quantity: 3 })]);
        await reload();
        await clickTab('transactions');
        await clickSubTab('transactions', 'history');
        await page.waitForFunction(() => !!document.querySelector('#subtab-history [data-product-id="x1"]'), { polling: 100 });
        await resetToast();
        await page.evaluate(() => document.querySelector('#subtab-history [data-product-id="x1"]').click());
        await waitToast(/削除された商品/);
        expect(await page.evaluate(() => document.getElementById('product-detail-overlay').hidden)).toBe(true);
    });

    test('BUG-024: インポートで商品コードを振り直したら、取り込む棚卸の品目のコードも新しいコードにする（③）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'db1', productCode: 'P-0007', name: '既存' })]);
        await reload();
        const data = fileOf({
            products: [P({ id: 'f1', productCode: 'P-0007', name: '取り込み' })],
            inventory_counts: [{ id: 'c-imp', countDate: '2026-12-01', status: 'in_progress', createdAt: '2026-12-01T00:00:00.000Z',
                items: [{ productId: 'f1', productName: '取り込み', productCode: 'P-0007', unit: '個', systemQuantity: 0, actualQuantity: null, status: 'uncounted' }] }],
        });
        const result = await importFile(writeTmp('bug024.json', data));
        expect(result).toMatch(/インポートが完了しました/);
        expect((await dbAll('products')).find(p => p.id === 'f1').productCode).toBe('P-0008');
        expect((await dbAll('inventory_counts')).find(c => c.id === 'c-imp').items[0].productCode).toBe('P-0008');
    });

    test('BUG-025: 棚卸の調整の取引は、開始日でなく完了した日の日付で記録する', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'h1', productCode: 'H-1', name: '前に始めた棚卸' })]);
        await dbPut('stock_transactions', [T({ id: 'h1r', productId: 'h1', quantity: 10, date: '2026-01-01' })]);
        await dbPut('inventory_counts', [{ id: 'c-old', countDate: '2026-01-02', status: 'in_progress', createdAt: '2026-01-02T00:00:00.000Z',
            items: [{ productId: 'h1', productName: '前に始めた棚卸', productCode: 'H-1', unit: '個', systemQuantity: 10, actualQuantity: 7, status: 'counted' }] }]);
        await reload();
        await clickTab('inventory');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await waitToast(/棚卸完了/);
        const today = await page.evaluate(() => getTodayString());
        const adjust = (await dbAll('stock_transactions')).find(t => t.transactionType === 'adjust');
        expect(adjust).toMatchObject({ productId: 'h1', quantity: -3, date: today });
    });

    /** 設定画面のボタンでエクスポートし、ダウンロードしたファイルのパスを返す */
    async function exportViaButton() {
        const downloadDir = fs.mkdtempSync(path.join(TMP_DIR, 'dl-'));
        const client = await page.target().createCDPSession();
        await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
        await clickTab('settings');
        await resetToast();
        await page.click('#export-data-btn');
        await waitToast(/エクスポートしました/);
        const findExport = () => fs.readdirSync(downloadDir).find(f => /^tana_export_.*\.json$/.test(f));
        const deadline = Date.now() + 15000;
        while (!findExport() && Date.now() < deadline) await sleep(100); // ファイルが出るまでの見回りの間隔
        if (!findExport()) throw new Error('エクスポートのファイルが出ません');
        return path.join(downloadDir, findExport());
    }

    async function deleteAllViaButton() {
        await clickTab('settings');
        await resetToast();
        await click('#delete-all-btn');
        await confirmOk();
        await page.waitForFunction(() => !!document.getElementById('confirm-delete-input'), { polling: 50 });
        await page.$eval('#confirm-delete-input', el => { el.value = '削除'; });
        await click('#confirm-ok-btn');
        await waitToast(/全データを削除しました/);
    }

    test('SEC-012: 画面の操作で作った境界のデータ（負の在庫の自動補完・大きな調整）も、エクスポート→全削除→インポートで戻る（R1-2）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'neg1', productCode: 'N-1', name: '負の在庫' }), P({ id: 'big1', productCode: 'B-1', name: '大量入庫' })]);
        await reload();
        // 画面で: 負の在庫（使用 5、確認で続行）・999999 の入庫を2回
        await fillTransaction('use', { productId: 'neg1', quantity: 5 });
        await resetToast();
        await click('#save-use-btn');
        await confirmOk();
        await waitToast(/記録しました/);
        for (let i = 0; i < 2; i++) await saveTransactionViaForm('receive', { productId: 'big1', quantity: 999999 });
        expect(await stockOf('neg1')).toBe(-5);
        expect(await stockOf('big1')).toBe(1999998);
        // 画面で棚卸: 大量入庫は 0 と数え、負の在庫は数えずに完了（現在の在庫で補完）
        await clickTab('inventory');
        await click('#start-count-btn');
        await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 2, { polling: 100 });
        const idx = await page.evaluate(() => [...document.querySelectorAll('#active-count-section .count-item')]
            .findIndex(el => el.textContent.includes('大量入庫')));
        await page.evaluate((i) => document.querySelectorAll('#active-count-section .count-item')[i].click(), idx);
        await numpadOpened();
        await click('.numpad-btn[data-numpad="C"]');
        await click('.numpad-btn[data-numpad="0"]');
        await click('#numpad-confirm-btn');
        await page.waitForFunction(() => document.getElementById('numpad-overlay').hidden, { polling: 50 });
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await page.waitForFunction(() => /未カウント/.test(document.querySelector('#confirm-dialog .confirm-message').textContent), { polling: 50 });
        await click('#confirm-ok-btn');
        await waitToast(/棚卸完了/);
        expect(await stockOf('big1')).toBe(0);
        expect(await stockOf('neg1')).toBe(-5);

        const before = {};
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) before[s] = await dbAll(s);
        const file = await exportViaButton();
        await deleteAllViaButton();
        expect((await dbCounts()).stock_transactions).toBe(0);
        const result = await importFile(file);
        expect(result).toMatch(/インポートが完了しました/);
        const byId = (arr) => Object.fromEntries(arr.map(r => [r.id, r]));
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) {
            const after = byId(await dbAll(s));
            for (const rec of before[s]) {
                const { varianceReport: _a, ...expected } = rec;
                const { varianceReport: _b, ...actual } = after[rec.id] || {};
                expect([s, actual]).toEqual([s, expected]);
            }
        }
    });

    test('BUG-026: 同じ商品が2回入った棚卸は、完了しても調整を二重に書かない（既に DB にある場合。R1-1。第3回 T4 で、数が同じ2行は開いたときに1行にまとめる）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'd1', productCode: 'D-1', name: '重なり' })]);
        await dbPut('stock_transactions', [T({ id: 'd1r', productId: 'd1', quantity: 10 })]);
        const item = { productId: 'd1', productName: '重なり', productCode: 'D-1', unit: '個', systemQuantity: 10, actualQuantity: 7, status: 'counted' };
        await dbPut('inventory_counts', [{ id: 'c-dup', countDate: '2026-12-01', status: 'in_progress', createdAt: '2026-12-01T00:00:00.000Z', items: [item, { ...item }] }]);
        await reload();
        await clickTab('inventory');
        await waitIdle();
        // 数が同じ2行は1行にまとめられる（T4）
        expect(await page.$$eval('#active-count-section .count-item', els => els.length)).toBe(1);
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await waitToast(/棚卸完了|同じ商品|失敗/);
        expect(await toastText()).toMatch(/棚卸完了/);
        // 調整は1件だけ（7 − 10 = −3）。二重に書かない
        expect(await stockOf('d1')).toBe(7);
        expect((await dbAll('stock_transactions')).filter(t => t.countId === 'c-dup').map(t => t.quantity)).toEqual([-3]);
        expect((await dbAll('inventory_counts'))[0].status).toBe('completed');
    });

    test('BUG-027: インポートで受け付けない長さの値は、画面の保存でも受け付けない（商品の単位・事業者情報。R1-2）', async () => {
        await openFreshPage({ empty: true });
        await clickTab('products');
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-code').value !== '', { polling: 50 });
        await page.$eval('#product-name', el => { el.value = '単位が長い'; });
        await page.$eval('#product-unit', el => { el.value = 'あ'.repeat(21); });
        await resetToast();
        await click('#save-product-btn');
        await waitToast(/単位|登録しました/);
        expect(await toastText()).toMatch(/単位/);
        expect((await dbCounts()).products).toBe(0);

        await clickTab('settings');
        await page.$eval('#business-name', el => { el.value = 'a'.repeat(201); });
        await resetToast();
        await page.evaluate(() => [...document.querySelectorAll('#tab-settings button')].find(b => b.textContent.trim() === '事業者情報を保存').click());
        await waitToast(/事業者名|保存しました/);
        expect(await toastText()).toMatch(/事業者名/);
        expect((await dbAll('app_settings')).find(r => r.id === 'business_info')).toBeUndefined();
    });

    test('SEC-013: 改修前の Service Worker が画面をキャッシュしていても、新しい版へ更新して読み込み直すと CSP の付いた HTML になる（infra R1-1）', async () => {
        // テストのコンテナの中に中継を立てる。127.0.0.1 は安全なコンテキストなので、Service Worker が登録できる。
        // 「旧」では改修前の配信（セキュリティヘッダー無し・origin/master の sw.js）、「新」では今の配信をそのまま返す
        const OLD_SW = fs.readFileSync(path.join(__dirname, 'test-fixtures', 'sw.origin-master.js'));
        const SECURITY_HEADERS = ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'permissions-policy'];
        let mode = 'old';
        const upstream = new URL(BASE_URL);
        const proxy = http.createServer((req, res) => {
            if (mode === 'old' && req.url.split('?')[0] === '/sw.js') {
                res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
                res.end(OLD_SW);
                return;
            }
            const fwd = http.request({ host: upstream.hostname, port: upstream.port || 80, path: req.url, method: req.method,
                headers: { ...req.headers, host: upstream.host } }, (up) => {
                const headers = { ...up.headers };
                if (mode === 'old') SECURITY_HEADERS.forEach(h => delete headers[h]);
                res.writeHead(up.statusCode, headers);
                up.pipe(res);
            });
            fwd.on('error', () => { res.writeHead(502); res.end(); });
            req.pipe(fwd);
        });
        await new Promise(r => proxy.listen(0, '127.0.0.1', r));
        const origin = `http://127.0.0.1:${proxy.address().port}`;
        // 作成に1回失敗したときの作り直し（openFreshPage と同じ。この環境の Chrome はコンテキストの作成が時々
        // 「Session with given id not found」で失敗する。待つのは条件ではなく再試行の間隔）
        const swContext = await browser.createIncognitoBrowserContext()
            .catch(async () => { await sleep(500); return browser.createIncognitoBrowserContext(); });
        try {
            const p = await swContext.newPage();
            p.setDefaultTimeout(30000);
            // このページも CSP の違反を集める（末尾でわざと起こす inline script の違反だけを確かめて消す）
            const pCsp = await watchCsp(p);
            await p.evaluateOnNewDocument(() => { window.open = () => null; });
            await p.goto(origin + '/', { waitUntil: 'domcontentloaded' });
            await p.waitForFunction(() => window.appReady === true, { polling: 100 });
            // 旧の Service Worker が画面を握り、index.html をキャッシュするまで待つ
            await p.waitForFunction(async () => !!navigator.serviceWorker.controller
                && !!(await caches.match('/')) && !!(await caches.match('/index.html')), { polling: 200 });
            const oldResponse = await p.reload({ waitUntil: 'domcontentloaded' });
            expect(oldResponse.fromServiceWorker()).toBe(true);
            expect(oldResponse.headers()['content-security-policy']).toBeUndefined();

            // 新しい版を配信する。読み込み直すと更新が見つかり、更新のバナーを押すと新しい版に替わる
            mode = 'new';
            await p.reload({ waitUntil: 'domcontentloaded' });
            await p.waitForFunction(() => window.appReady === true, { polling: 100 });
            await p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r && r.update()));
            await p.waitForFunction(() => { const b = document.getElementById('update-banner'); return b && !b.hidden; }, { polling: 200 });
            const navigated = p.waitForNavigation({ waitUntil: 'domcontentloaded' });
            await p.evaluate(() => document.getElementById('update-banner').click());
            await navigated;
            await p.waitForFunction(() => window.appReady === true, { polling: 100 });
            const newResponse = await p.reload({ waitUntil: 'domcontentloaded' });
            expect(newResponse.fromServiceWorker()).toBe(true);
            expect(newResponse.headers()['content-security-policy']).toBe(EXPECTED_HEADERS['content-security-policy']);
            // ここまで（更新・読み込み直し）に違反は無い
            expect(pCsp.take()).toEqual([]);
            // 画面の中に入れた script も動かない（CSP が効いている）
            const inlineRan = await p.evaluate(() => {
                window.__inline = false;
                const sc = document.createElement('script');
                sc.textContent = 'window.__inline = true';
                document.body.appendChild(sc);
                return window.__inline;
            });
            expect(inlineRan).toBe(false);
            // 違反の知らせ（イベントとコンソール）が届くのを待つ（見回りの間隔）
            for (const deadline = Date.now() + 10000; pCsp.size() < 2 && Date.now() < deadline;) await sleep(50);
            // 出た違反は、わざと入れた inline script のものだけ（securitypolicyviolation の1件と、コンソールの Refused の1件）
            const seen = pCsp.take();
            expect(seen.filter(v => !v.startsWith('console:'))).toEqual([expect.stringMatching(/^\/ script-src-elem inline /)]);
            expect(seen.filter(v => v.startsWith('console:')).every(v => /Refused to execute inline script/.test(v))).toBe(true);
        } finally {
            await swContext.close().catch(() => {});
            proxy.closeAllConnections();
            await new Promise(r => proxy.close(r));
        }
    });

    test('BUG-028: 取り込みで、既存と合わせた在庫が上限を超えるなら全体を取り消す（R2-1）', async () => {
        const MAX_STOCK = 999999000;
        const MAX_ADJUST = MAX_STOCK + 999999;
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'ov1', productCode: 'OV-1', name: '上限ぎりぎり' })]);
        await dbPut('stock_transactions', [T({ id: 'ov-base', productId: 'ov1', transactionType: 'adjust', quantity: MAX_STOCK })]);
        await reload();
        const before = await dbCounts();
        // 既存と合わせて超える（ファイル単体は正しい）
        const merged = writeTmp('overflow-merged.json', fileOf({ stock_transactions: [T({ id: 'ov-n1', productId: 'ov1', quantity: 1 })] }));
        expect(await importFile(merged)).toMatch(/インポートエラー: 在庫が上限/);
        // ファイルの中だけで超える（許される調整2件。別の商品も入れて、全体が取り消されることを見る）
        const inFile = writeTmp('overflow-infile.json', fileOf({
            products: [P({ id: 'ov2', productCode: 'OV-2', name: '調整2件' }), P({ id: 'ov3', productCode: 'OV-3', name: '巻き添え' })],
            stock_transactions: [
                T({ id: 'ov-a', productId: 'ov2', transactionType: 'adjust', quantity: MAX_ADJUST }),
                T({ id: 'ov-b', productId: 'ov2', transactionType: 'adjust', quantity: MAX_ADJUST }),
                T({ id: 'ov-c', productId: 'ov3', quantity: 3 }),
            ],
        }));
        expect(await importFile(inFile)).toMatch(/インポートエラー: 在庫が上限/);
        expect(await dbCounts()).toEqual(before);
        expect(await stockOf('ov1')).toBe(MAX_STOCK);
    });

    test('BUG-029: 上限の手前で2つのタブから同時に入庫しても、在庫は上限を超えない（R2-2）', async () => {
        const MAX_STOCK = 999999000;
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'cc1', productCode: 'CC-1', name: '同時入庫' })]);
        await dbPut('stock_transactions', [T({ id: 'cc-base', productId: 'cc1', transactionType: 'adjust', quantity: MAX_STOCK - 1 })]);
        await reload();
        const openTab = async () => {
            const p = await context.newPage();
            p.setDefaultTimeout(20000);
            cspWatchers.push(await watchCsp(p));
            await p.evaluateOnNewDocument(() => { window.open = () => null; });
            await p.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
            await p.waitForFunction(() => window.appReady === true, { polling: 100 });
            await p.evaluate(() => switchTab('transactions'));
            await p.waitForFunction(() => [...document.getElementById('receive-product').options].some(o => o.value === 'cc1'), { polling: 100 });
            await p.select('#receive-product', 'cc1');
            await p.$eval('#receive-quantity', el => { el.value = '1'; });
            await p.evaluate(() => { document.getElementById('toast-text').textContent = ''; document.getElementById('toast-float-text').textContent = ''; });
            return p;
        };
        const tabs = [await openTab(), await openTab()];
        // 3つ目のタブで取引のストアを握り、2つの保存の読み出しを同じ時点まで待たせる
        const holding = page.evaluate(() => new Promise((resolve, reject) => {
            const req = indexedDB.open('TanaDB');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
                const tx = req.result.transaction('stock_transactions', 'readwrite');
                const store = tx.objectStore('stock_transactions');
                const until = Date.now() + 1500;
                const spin = () => { if (Date.now() < until) store.get('cc-base').onsuccess = spin; };
                spin();
                window.__holdStarted = true;
                tx.oncomplete = () => { req.result.close(); resolve(); };
            };
        }));
        // ストアを握り始めてから2つのタブの保存を押す
        await page.waitForFunction(() => window.__holdStarted === true, { polling: 20 });
        await Promise.all(tabs.map(p => p.evaluate(() => document.getElementById('save-receive-btn').click())));
        await holding;
        const texts = [];
        for (const p of tabs) {
            await p.waitForFunction(() => (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent) !== '', { polling: 50 });
            texts.push(await p.evaluate(() => (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent)));
        }
        for (const p of tabs) await p.close();
        expect(await stockOf('cc1')).toBe(MAX_STOCK);
        expect(texts.filter(t => /記録しました/.test(t))).toHaveLength(1);
        expect(texts.filter(t => /在庫が上限/.test(t))).toHaveLength(1);
    });

    // =========================================================================
    // LOW: 在庫不足の判定（現在庫 < 最低在庫）と、在庫不足アラート閾値（最低在庫数の既定）
    // =========================================================================

    /** 在庫不足の表示を4か所（ダッシュボード・在庫一覧・商品カード・詳細）から読む */
    async function readLowStockViews(ids) {
        const out = {};
        await clickTab('dashboard');
        await page.waitForFunction(() => document.getElementById('dashboard-low-stock').textContent.trim() !== '', { polling: 100 });
        out.dashboard = await page.$$eval('#dashboard-low-stock .alert-item', els => els.map(e => ({ id: e.dataset.productId, text: e.textContent })));
        out.dashboardCount = await page.$eval('#dashboard-low-stock-count', el => el.textContent);

        await clickTab('reports');
        await clickSubTab('reports', 'report-stock');
        await page.waitForFunction(ids => ids.every(id => !!document.querySelector(`#stock-report-table tr[data-product-id="${id}"]`)), { polling: 100 }, ids);
        out.report = await page.$$eval('#stock-report-table tbody tr', rows => Object.fromEntries(rows.map(r => {
            const tds = r.querySelectorAll('td');
            return [r.dataset.productId, { minStock: tds[5].textContent, status: tds[6].textContent }];
        })));

        await clickTab('products');
        await page.waitForFunction(ids => ids.every(id => !!document.querySelector(`.product-card[data-id="${id}"]`)), { polling: 100 }, ids);
        out.card = await page.$$eval('.product-card', cards => Object.fromEntries(cards.map(c => [c.dataset.id, c.querySelector('.stock-badge').className])));

        out.detail = {};
        for (const id of ids) {
            const name = await page.evaluate(i => {
                const card = document.querySelector(`.product-card[data-id="${i}"]`);
                card.click();
                return card.querySelector('.product-card-name').textContent;
            }, id);
            await page.waitForFunction(n => !document.getElementById('product-detail-overlay').hidden
                && (document.querySelector('#product-detail-info h2') || {}).textContent === n, { polling: 50 }, name);
            out.detail[id] = await page.evaluate(() => ({
                stockClass: document.getElementById('product-detail-stock').className,
                minStock: [...document.querySelectorAll('#product-detail-info .detail-table tr')]
                    .find(tr => tr.querySelector('th').textContent === '最低在庫数').querySelector('td').textContent
            }));
            await click('#close-product-detail');
            await page.waitForFunction(() => document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        }
        return out;
    }

    test('LOW-001: 在庫 = 最低在庫数 は「正常」、少なければ「不足」、0 は「欠品」（4か所で同じ判定。T1）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [
            P({ id: 'eq', productCode: 'L-1', name: '境界', minStock: 5 }),
            P({ id: 'lt', productCode: 'L-2', name: '不足', minStock: 5 }),
            P({ id: 'out', productCode: 'L-3', name: '欠品', minStock: 5 })
        ]);
        await dbPut('stock_transactions', [
            T({ id: 'te', productId: 'eq', quantity: 5 }),
            T({ id: 'tl', productId: 'lt', quantity: 4 })
        ]);
        await reload();
        const v = await readLowStockViews(['eq', 'lt', 'out']);
        expect(v.dashboard.map(d => d.id).sort()).toEqual(['lt', 'out']);
        expect(v.dashboardCount).toBe('2');
        expect(v.report.eq.status).toBe('正常');
        expect(v.report.lt.status).toBe('不足');
        expect(v.report.out.status).toBe('欠品');
        expect(v.card.eq).toMatch(/stock-ok/);
        expect(v.card.lt).toMatch(/stock-low/);
        expect(v.card.out).toMatch(/stock-out/);
        expect(v.detail.eq.stockClass).toMatch(/stock-ok/);
        expect(v.detail.lt.stockClass).toMatch(/stock-low/);
        expect(v.detail.out.stockClass).toMatch(/stock-out/);
    });

    test('LOW-002: 自前の最低在庫数を持たない商品は在庫不足アラート閾値で判定・表示し、自前の 0 はそのまま（T2）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('app_settings', [{ id: 'inventory_settings', value: { lowStockThreshold: 4, expiryWarningDays: 30 } }]);
        await dbPut('products', [
            P({ id: 'def', productCode: 'D-1', name: '既定で不足', minStock: undefined }),
            P({ id: 'defeq', productCode: 'D-2', name: '既定で境界', minStock: undefined }),
            P({ id: 'own0', productCode: 'D-3', name: '自前の0', minStock: 0 })
        ]);
        await dbPut('stock_transactions', [
            T({ id: 'td', productId: 'def', quantity: 3 }),
            T({ id: 'tq', productId: 'defeq', quantity: 4 }),
            T({ id: 't0', productId: 'own0', quantity: 1 })
        ]);
        await reload();
        const v = await readLowStockViews(['def', 'defeq', 'own0']);
        expect(v.dashboard.map(d => d.id)).toEqual(['def']);
        expect(v.dashboard[0].text).toMatch(/最低: 4/);
        expect(v.report.def).toEqual({ minStock: '4', status: '不足' });
        expect(v.report.defeq).toEqual({ minStock: '4', status: '正常' });
        expect(v.report.own0).toEqual({ minStock: '0', status: '正常' });
        expect(v.card.def).toMatch(/stock-low/);
        expect(v.card.defeq).toMatch(/stock-ok/);
        expect(v.detail.def).toEqual({ stockClass: expect.stringMatching(/stock-low/), minStock: '4' });
        expect(v.detail.own0.minStock).toBe('0');
        // DB は書き換えない
        const saved = Object.fromEntries((await dbAll('products')).map(p => [p.id, p.minStock]));
        expect(saved).toEqual({ def: undefined, defeq: undefined, own0: 0 });

        // 設定画面で閾値を変えると、すぐに判定が追従する
        await clickTab('settings');
        expect(await page.$eval('#setting-low-stock-threshold', el => el.closest('.form-group').textContent)).toMatch(/最低在庫数を入れていない商品に使います/);
        await page.$eval('#setting-low-stock-threshold', el => { el.value = '2'; });
        await resetToast();
        await click('#save-inventory-settings-btn');
        await waitToast(/在庫設定を保存しました/);
        await clickTab('dashboard');
        await page.waitForFunction(() => document.getElementById('dashboard-low-stock-count').textContent === '0', { polling: 100 });
    });

    test('LOW-003: 商品フォームの最低在庫数は、自前の値が無ければ閾値を出し、触らずに保存しても書き込まない（T2）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('app_settings', [{ id: 'inventory_settings', value: { lowStockThreshold: 4, expiryWarningDays: 30 } }]);
        await dbPut('products', [
            P({ id: 'n1', productCode: 'N-1', name: '自前なし', minStock: undefined }),
            P({ id: 'n0', productCode: 'N-0', name: '自前の0', minStock: 0 })
        ]);
        await reload();
        await clickTab('products');

        const openEdit = async (id, name) => {
            await page.waitForFunction(i => !!document.querySelector(`.product-card[data-id="${i}"]`), { polling: 100 }, id);
            await page.evaluate(i => document.querySelector(`.product-card[data-id="${i}"]`).click(), id);
            await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50 });
            await click('#product-detail-edit-btn');
            await page.waitForFunction(n => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-name').value === n, { polling: 50 }, name);
        };
        const save = async (pattern) => {
            await resetToast();
            await click('#save-product-btn');
            await waitToast(pattern);
            await page.waitForFunction(() => document.getElementById('product-form-overlay').hidden, { polling: 50 });
        };
        const minStockOf = async (id) => (await dbAll('products')).find(p => p.id === id).minStock;

        // 新規: 欄に閾値が出て、触らずに保存したら書き込まない
        await click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-code').value !== '', { polling: 50 });
        expect(await page.$eval('#product-min-stock', el => el.value)).toBe('4');
        await page.$eval('#product-name', el => { el.value = '新規・既定'; });
        await save(/登録しました/);
        const created = (await dbAll('products')).find(p => p.name === '新規・既定');
        expect(created.minStock).toBeUndefined();

        // 編集（自前の値なし）: 閾値が出て、触らなければ書き込まない
        await openEdit('n1', '自前なし');
        expect(await page.$eval('#product-min-stock', el => el.value)).toBe('4');
        await save(/更新しました/);
        expect(await minStockOf('n1')).toBeUndefined();

        // 値を変えたら自前の値として保存する（閾値と同じ値に戻しても自前の値のまま）
        await openEdit('n1', '自前なし');
        await page.$eval('#product-min-stock', el => { el.value = '2'; });
        await save(/更新しました/);
        expect(await minStockOf('n1')).toBe(2);
        await openEdit('n1', '自前なし');
        expect(await page.$eval('#product-min-stock', el => el.value)).toBe('2');
        await page.$eval('#product-min-stock', el => { el.value = '4'; });
        await save(/更新しました/);
        expect(await minStockOf('n1')).toBe(4);

        // 自前の 0 は 0 のまま
        await openEdit('n0', '自前の0');
        expect(await page.$eval('#product-min-stock', el => el.value)).toBe('0');
        await save(/更新しました/);
        expect(await minStockOf('n0')).toBe(0);

        // 欄を空にして保存したら、期限アラート日数の欄と同じく、そのときの既定（閾値）を自前の値として保存する
        await openEdit('n0', '自前の0');
        await page.$eval('#product-min-stock', el => { el.value = ''; });
        await save(/更新しました/);
        expect(await minStockOf('n0')).toBe(4);
    });

    test('PRC-001: 商品の価格は取り込みと同じく小数を受け付け、詳細・編集の欄・保存し直しで値が変わらない（T1）', async () => {
        await openFreshPage({ empty: true });
        // 取り込みで受け付ける小数（桁の多いもの・指数表記になる小さい値）を、取り込みから入れる
        const file = writeTmp('prc.json', fileOf({ products: [
            P({ id: 'd1', productCode: 'D-1', name: '小数の価格', defaultPrice: 1234.5678, costPrice: 12.345 }),
            P({ id: 'd2', productCode: 'D-2', name: '小さい価格', defaultPrice: 1e-7, costPrice: 0.5 }),
        ] }));
        expect(await importFile(file)).toMatch(/インポートが完了/);
        await clickTab('products');

        const openDetail = async (id) => {
            await page.waitForFunction(i => !!document.querySelector(`.product-card[data-id="${i}"]`), { polling: 100 }, id);
            await page.evaluate(i => document.querySelector(`.product-card[data-id="${i}"]`).click(), id);
            await waitIdle();
            expect(await page.$eval('#product-detail-overlay', el => el.hidden)).toBe(false);
        };
        const detailRow = (label) => page.evaluate(l => {
            const tr = [...document.querySelectorAll('#product-detail-info .detail-table tr')].find(r => r.querySelector('th').textContent === l);
            return tr ? tr.querySelector('td').textContent : null;
        }, label);
        const openEdit = async (id) => {
            await openDetail(id);
            await click('#product-detail-edit-btn');
            await waitIdle();
            expect(await page.$eval('#product-form-overlay', el => el.hidden)).toBe(false);
        };
        const save = async (pattern) => {
            await resetToast();
            await click('#save-product-btn');
            await waitToast(pattern);
        };
        const priceOf = async (id) => {
            const p = (await dbAll('products')).find(x => x.id === id);
            return [p.defaultPrice, p.costPrice];
        };

        // 詳細: 小数を丸めず、指数表記にしない
        await openDetail('d1');
        expect(await detailRow('販売価格')).toBe('1,234.5678 円');
        expect(await detailRow('仕入価格')).toBe('12.345 円');
        await click('#product-detail-overlay .overlay-close-btn');
        await openDetail('d2');
        expect(await detailRow('販売価格')).toBe('0.0000001 円');
        await click('#product-detail-overlay .overlay-close-btn');

        // 編集の欄: 読み戻せる形で出て、触らずに保存しても値は変わらない
        for (const [id, prices, shown] of [['d1', [1234.5678, 12.345], ['1234.5678', '12.345']], ['d2', [1e-7, 0.5], ['0.0000001', '0.5']]]) {
            await openEdit(id);
            expect(await page.$eval('#product-default-price', el => el.value)).toBe(shown[0]);
            expect(await page.$eval('#product-cost-price', el => el.value)).toBe(shown[1]);
            expect(await page.$eval('#product-default-price', el => el.validity.valid)).toBe(true);
            await save(/更新しました/);
            expect(await priceOf(id)).toEqual(prices);
        }

        // 画面から小数を入れて保存できる
        await openEdit('d1');
        await page.$eval('#product-default-price', el => { el.value = '98.76'; });
        await page.$eval('#product-cost-price', el => { el.value = '0.05'; });
        await save(/更新しました/);
        expect(await priceOf('d1')).toEqual([98.76, 0.05]);

        // 取り込みで拒む値は、画面でも拒む（負・指数表記・上限超え）
        for (const bad of ['-1', '1e3', '1000000000']) {
            await openEdit('d1');
            await page.$eval('#product-default-price', (el, v) => { el.value = v; }, bad);
            await save(/販売価格は0〜999999999の数/);
            expect(await page.$eval('#product-form-overlay', el => el.hidden)).toBe(false);
            await click('#product-form-overlay .overlay-close-btn');
            await waitIdle();
        }
        expect(await priceOf('d1')).toEqual([98.76, 0.05]);

        // エクスポートした形のまま取り込み直せる（バックアップの往復）
        const exported = { products: await dbAll('products') };
        expect(await importFile(writeTmp('prc2.json', fileOf(exported)))).toMatch(/インポートが完了/);
        expect(await priceOf('d1')).toEqual([98.76, 0.05]);
        expect(await priceOf('d2')).toEqual([1e-7, 0.5]);
    });

    test('TXP-001: 入庫の仕入単価は商品の価格・取り込みと同じく小数を受け付け、保存・在庫金額順・書き出しと取り込みで値が変わらない', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [
            P({ id: 'w1', productCode: 'W-1', name: 'A単価0.1' }),
            P({ id: 'w2', productCode: 'W-2', name: 'B単価0.3' }),
            P({ id: 'w3', productCode: 'W-3', name: 'C単価0.4' }),
            P({ id: 'w4', productCode: 'W-4', name: 'D単価0.1を3個' }),
            P({ id: 'w5', productCode: 'W-5', name: 'E小さい単価' }),
        ]);
        await reload();

        // 欄は小数を受け付ける形（step=any・小数のキーボード）で、小数を入れても欄として妥当
        await clickTab('transactions');
        await clickSubTab('transactions', 'receive');
        expect(await page.$eval('#receive-unit-cost', el => [el.step, el.inputMode])).toEqual(['any', 'decimal']);
        await page.$eval('#receive-unit-cost', el => { el.value = '12.345'; });
        expect(await page.$eval('#receive-unit-cost', el => el.validity.valid)).toBe(true);

        const costOf = async (productId) => (await dbAll('stock_transactions')).filter(t => t.productId === productId).map(t => t.unitCost);
        const receive = async (productId, quantity, unitCost) => {
            await fillTransaction('receive', { productId, quantity, unitCost });
            await resetToast();
            await click('#save-receive-btn');
            await waitToast(/記録しました/);
            await waitIdle();
        };
        // 画面から小数の単価で入庫できる（指数表記にしない小さい値も）
        await receive('w1', 1, '0.1');
        await receive('w2', 1, '0.3');
        await receive('w3', 1, '0.4');
        await receive('w4', 3, '0.1');
        await receive('w5', 2, '0.0000001');
        expect(await costOf('w1')).toEqual([0.1]);
        expect(await costOf('w3')).toEqual([0.4]);
        expect(await costOf('w4')).toEqual([0.1]);
        expect(await costOf('w5')).toEqual([1e-7]);

        // 取り込みで拒む値は、画面でも拒み、記録しない（負・指数表記・上限超え）
        const before = (await dbAll('stock_transactions')).length;
        for (const bad of ['-1', '1e3', '1000000000']) {
            await fillTransaction('receive', { productId: 'w1', quantity: 1, unitCost: bad });
            await resetToast();
            await click('#save-receive-btn');
            await waitToast(/仕入単価は0〜999999999の数/);
            await waitIdle();
        }
        expect((await dbAll('stock_transactions')).length).toBe(before);

        // 在庫金額順: 単価の小数を円に丸めて同じ 0 にしない（0.4 > 0.3 > 0.1）。
        // 3×0.1 と 1×0.3 は同じ金額で、浮動小数の誤差で前後しない（同じ金額は元の並び＝ id 順のまま）
        const valueOrder = async () => {
            await clickTab('reports');
            await clickSubTab('reports', 'report-stock');
            await page.select('#stock-report-sort', 'value');
            await waitIdle();
            await page.waitForFunction(() => document.querySelectorAll('#stock-report-table tbody tr').length === 5, { polling: 100 });
            return page.$$eval('#stock-report-table tbody tr', trs => trs.map(tr => tr.children[1].textContent));
        };
        const expected = ['C単価0.4', 'B単価0.3', 'D単価0.1を3個', 'A単価0.1', 'E小さい単価'];
        expect(await valueOrder()).toEqual(expected);

        // 書き出した形のまま取り込み直しても、単価も並びも変わらない（バックアップの往復）
        const exported = { products: await dbAll('products'), stock_transactions: await dbAll('stock_transactions') };
        expect(await importFile(writeTmp('txp.json', fileOf(exported)))).toMatch(/インポートが完了/);
        expect(await costOf('w4')).toEqual([0.1]);
        expect(await costOf('w5')).toEqual([1e-7]);
        expect(await valueOrder()).toEqual(expected);
    });

    test('BUSY-001: 商品の削除・テンキーの読み込み・ロット欄の切り替え・棚卸履歴の詳細・通知設定の保存は「描き終わった」印に入り、印だけで結果を待てる（T2）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [
            P({ id: 'b1', productCode: 'B-1', name: '期限あり', trackExpiry: true }),
            P({ id: 'b2', productCode: 'B-2', name: '期限なし' }),
        ]);
        await dbPut('inventory_counts', [
            { id: 'kh', countDate: '2026-11-01', status: 'completed', completedAt: '2026-11-01T09:00:00.000Z',
                items: [{ productId: 'b2', productName: '期限なし', productCode: 'B-2', unit: '個', systemQuantity: 0, actualQuantity: 0, status: 'counted' }] },
            { id: 'ka', countDate: '2026-12-01', status: 'in_progress',
                items: [{ productId: 'b1', productName: '期限あり', productCode: 'B-1', unit: '個', systemQuantity: 0, actualQuantity: null, status: 'uncounted' }] },
        ]);
        await reload();

        /** data-busy の値の移り変わりを記録し始める（0 より大きくなったか＝印に入ったか） */
        const watchBusy = () => page.evaluate(() => {
            window.__busySeen = [];
            if (window.__busyObserver) window.__busyObserver.disconnect();
            window.__busyObserver = new MutationObserver(() => window.__busySeen.push(document.documentElement.dataset.busy));
            window.__busyObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-busy'] });
        });
        const busyWasRaised = () => page.evaluate(() => window.__busySeen.some(v => Number(v) > 0));

        // テンキーを開くときの読み込み: 印が 0 に戻った時点で開いている
        await clickTab('inventory');
        await waitIdle();
        await watchBusy();
        await click('#active-count-section .count-item');
        await waitIdle();
        expect(await busyWasRaised()).toBe(true);
        expect(await page.$eval('#numpad-overlay', el => el.hidden)).toBe(false);
        expect(await page.$eval('#numpad-product-name', el => el.textContent)).toBe('期限あり');
        await click('#numpad-cancel-btn');

        // 棚卸履歴の詳細: 印が 0 に戻った時点で開いて品目が描かれている
        await watchBusy();
        await click('.count-history-item[data-count-id="kh"]');
        await waitIdle();
        expect(await busyWasRaised()).toBe(true);
        expect(await page.$eval('#count-history-detail-overlay', el => el.hidden)).toBe(false);
        expect(await page.$$eval('#count-history-detail-items .report-table tbody tr', trs => trs.length)).toBe(1);
        await click('#close-count-history-detail');

        // 取引の商品を選んだときのロット欄の切り替え: 期限ありで出て、期限なしで隠れる
        await clickTab('transactions');
        await clickSubTab('transactions', 'receive');
        await waitIdle();
        await page.waitForFunction(() => [...document.getElementById('receive-product').options].some(o => o.value === 'b1'), { polling: 100 });
        await watchBusy();
        await page.select('#receive-product', 'b1');
        await waitIdle();
        expect(await busyWasRaised()).toBe(true);
        expect(await page.$eval('#receive-lot-number-group', el => el.hidden)).toBe(false);
        expect(await page.$eval('#receive-expiry-date-group', el => el.hidden)).toBe(false);
        await page.select('#receive-product', 'b2');
        await waitIdle();
        expect(await page.$eval('#receive-lot-number-group', el => el.hidden)).toBe(true);

        // 通知設定の保存: 印が 0 に戻った時点で DB に書かれている
        await clickTab('settings');
        await waitIdle();
        await watchBusy();
        await page.evaluate(() => { const el = document.getElementById('setting-notify-enabled'); el.checked = false; el.dispatchEvent(new Event('change')); });
        await waitIdle();
        expect(await busyWasRaised()).toBe(true);
        expect((await dbAll('app_settings')).find(r => r.id === 'notification_enabled')).toEqual({ id: 'notification_enabled', value: false });

        // 商品の削除: 確認ダイアログの間は印に入らず（待ちが止まらない）、OK の後の書き込みと描き直しが入る
        await clickTab('products');
        await waitIdle();
        await page.evaluate(() => document.querySelector('.product-card[data-id="b2"]').click());
        await waitIdle();
        await click('#product-detail-delete-btn');
        await waitDialog();
        await waitIdle();
        await watchBusy();
        await click('#confirm-ok-btn');
        await waitIdle();
        expect(await busyWasRaised()).toBe(true);
        expect((await dbAll('products')).find(p => p.id === 'b2').isActive).toBe(false);
        expect(await page.$$eval('.product-card', cards => cards.map(c => c.dataset.id))).toEqual(['b1']);
        expect(await page.$eval('#product-detail-overlay', el => el.hidden)).toBe(true);
        expect(pageErrors).toEqual([]);
    });

    // =========================================================================
    // OVF・DUP: 古い版で入った記録を棚卸で直す（T3・T4）
    // =========================================================================

    const ADJ_MAX = 999999000 + 999999; // MAX_ADJUST_QUANTITY
    /** 進行中の棚卸の品目を、画面に出ている順で返す（名前・理論・実数・上限超えの表示） */
    const countRows = () => page.$$eval('#active-count-section .count-item', els => els.map(el => ({
        name: el.querySelector('.count-item-name').textContent,
        system: el.querySelector('.count-item-system').textContent,
        overflow: el.querySelector('.count-item-overflow') ? el.querySelector('.count-item-overflow').textContent : null,
    })));

    test('OVF-001: 在庫が上限を超えた商品があっても棚卸を始められ、その行に注意が出て、数えて完了すると在庫がその数になり、書き出しを取り込める（T3）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'ov1', productCode: 'OV-1', name: '上限超え' }), P({ id: 'ok1', productCode: 'OK-1', name: '普通' })]);
        // 古い版で入った記録（調整2件で在庫が 2,001,997,998。今の版の画面・取り込みでは作れない）
        await dbPut('stock_transactions', [
            T({ id: 'ov-a', productId: 'ov1', transactionType: 'adjust', quantity: ADJ_MAX }),
            T({ id: 'ov-b', productId: 'ov1', transactionType: 'adjust', quantity: ADJ_MAX }),
            T({ id: 'ok-a', productId: 'ok1', quantity: 3 }),
        ]);
        await reload();
        await clickTab('inventory');
        await resetToast();
        await click('#start-count-btn');
        await waitToast(/棚卸を開始しました/);
        await waitIdle();
        const rows = await countRows();
        expect(rows.find(r => r.name === '上限超え').overflow).toBe('在庫の記録が上限を超えています（入力の誤りの可能性）');
        expect(rows.find(r => r.name === '普通').overflow).toBeNull();

        // 数えずに今の在庫で埋めて完了しようとすると止める（上限を超えたまま残さない）
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await page.waitForFunction(() => /未カウント/.test(document.querySelector('#confirm-dialog .confirm-message').textContent), { polling: 50 });
        await click('#confirm-ok-btn');
        await waitToast(/上限を超えている品目（上限超え）は、棚卸で数えた実数を入れてから完了してください/);
        expect((await dbAll('inventory_counts'))[0].status).toBe('in_progress');

        // 数えて（10）完了する
        const idx = rows.findIndex(r => r.name === '上限超え');
        await page.evaluate((i) => document.querySelectorAll('#active-count-section .count-item')[i].click(), idx);
        await numpadOpened();
        await click('.numpad-btn[data-numpad="C"]');
        await click('.numpad-btn[data-numpad="1"]');
        await click('.numpad-btn[data-numpad="0"]');
        await click('#numpad-confirm-btn');
        await waitIdle();
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await page.waitForFunction(() => /未カウント/.test(document.querySelector('#confirm-dialog .confirm-message').textContent), { polling: 50 });
        await click('#confirm-ok-btn');
        await waitToast(/棚卸完了/);
        expect(await stockOf('ov1')).toBe(10);
        expect(await stockOf('ok1')).toBe(3);
        const completed = (await dbAll('inventory_counts'))[0];
        const ovItem = completed.items.find(i => i.productId === 'ov1');
        expect([completed.status, ovItem.systemQuantity, ovItem.actualQuantity]).toEqual(['completed', 2 * ADJ_MAX, 10]);
        const correction = (await dbAll('stock_transactions')).find(t => t.countId === completed.id && t.productId === 'ov1');
        expect(correction.quantity).toBe(10 - 2 * ADJ_MAX);

        // 完了後のバックアップを書き出して、全削除してから取り込める
        const before = {};
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) before[s] = (await dbAll(s)).length;
        const file = await exportViaButton();
        await deleteAllViaButton();
        expect(await importFile(file)).toMatch(/インポートが完了しました/);
        for (const s of ['products', 'stock_transactions', 'inventory_counts']) expect([s, (await dbAll(s)).length]).toEqual([s, before[s]]);
        expect(await stockOf('ov1')).toBe(10);

        const exported = JSON.parse(fs.readFileSync(file, 'utf-8'));
        // 直した棚卸だけを進行中に戻すファイル（取引は無し）は、残る調整の根拠を壊すので拒否する（codex R1-1）
        const reopened = { ...exported, stock_transactions: [], inventory_counts: exported.inventory_counts.map(c => ({
            ...c, status: 'in_progress', completedAt: undefined, varianceReport: undefined,
            items: c.items.map(i => ({ ...i, actualQuantity: null, status: 'uncounted' })) })) };
        expect(await importFile(writeTmp('ovf-reopen.json', reopened))).toMatch(/インポートエラー: 上限を超える棚卸の調整/);
        expect((await dbAll('inventory_counts'))[0].status).toBe('completed');
        // 直す調整を外したファイル（上限を超えたまま）は今どおり拒否する
        const broken = { ...exported, stock_transactions: exported.stock_transactions.filter(t => t.id !== correction.id), inventory_counts: [] };
        await deleteAllViaButton();
        expect(await importFile(writeTmp('ovf-broken.json', broken))).toMatch(/インポートエラー: 在庫が上限/);
        expect(pageErrors).toEqual([]);
    });

    test('DUP-001: 同じ商品が2行ある古い進行中の棚卸は、数が同じなら開いたときに1行にまとめる（T4）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'd1', productCode: 'D-1', name: '重複A' }), P({ id: 'd2', productCode: 'D-2', name: '重複なし' })]);
        const row = (pid, name, o) => ({ productId: pid, productName: name, productCode: pid, unit: '個', systemQuantity: 4, actualQuantity: null, status: 'uncounted', ...o });
        await dbPut('inventory_counts', [{ id: 'kd', countDate: '2026-12-01', status: 'in_progress', createdAt: '2026-12-01T00:00:00.000Z',
            items: [row('d1', '重複A', { actualQuantity: 6, status: 'counted' }), row('d2', '重複なし'), row('d1', '重複A', { actualQuantity: 6, status: 'counted' })] }]);
        await reload();
        await resetToast();
        await clickTab('inventory');
        await waitIdle();
        await waitToast(/同じ商品の行を1行にまとめました/);
        expect((await countRows()).map(r => r.name)).toEqual(['重複A', '重複なし']);
        const saved = (await dbAll('inventory_counts'))[0];
        expect(saved.items.map(i => [i.productId, i.actualQuantity])).toEqual([['d1', 6], ['d2', null]]);
        // まとめた後は完了できる（足し合わせない: 6 のまま）
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await page.waitForFunction(() => /未カウント/.test(document.querySelector('#confirm-dialog .confirm-message').textContent), { polling: 50 });
        await click('#confirm-ok-btn');
        await waitToast(/棚卸完了/);
        expect(await stockOf('d1')).toBe(6);
        expect(pageErrors).toEqual([]);
    });

    test('DUP-002: 数が違う2行は並べて「どちらが正しい数ですか」と選ばせ（初期は後から入れた数）、選ぶと1行になり完了できる（T4）', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'd1', productCode: 'D-1', name: '重複A' }), P({ id: 'd2', productCode: 'D-2', name: '重複なし' })]);
        const row = (pid, name, o) => ({ productId: pid, productName: name, productCode: pid, unit: '個', systemQuantity: 4, actualQuantity: null, status: 'uncounted', ...o });
        await dbPut('inventory_counts', [{ id: 'kd', countDate: '2026-12-01', status: 'in_progress', createdAt: '2026-12-01T00:00:00.000Z',
            items: [row('d1', '重複A', { actualQuantity: 2, status: 'counted' }), row('d2', '重複なし', { actualQuantity: 4, status: 'counted' }), row('d1', '重複A', { actualQuantity: 7, status: 'counted' })] }]);
        await reload();
        await clickTab('inventory');
        await waitIdle();
        // 2行を並べて選ばせる。初期は後から入れた数（7）
        const dup = await page.$eval('#active-count-section .count-dup', el => ({
            title: el.querySelector('.count-dup-title').textContent,
            options: [...el.querySelectorAll('input[type="radio"]')].map(r => ({ label: r.closest('label').textContent.trim(), checked: r.checked })),
        }));
        expect(dup.title).toBe('重複A: 同じ商品が2行あります。どちらが正しい数ですか');
        expect(dup.options).toEqual([{ label: '実数: 2 個', checked: false }, { label: '実数: 7 個', checked: true }]);
        // 選ぶまでは完了できない（ボタンを押せない）
        expect(await page.evaluate(() => [...document.querySelectorAll('#active-count-section button')].find(b => b.textContent === '棚卸完了').disabled)).toBe(true);
        expect((await dbAll('inventory_counts'))[0].items.length).toBe(3);
        // 2 を選んで決める → 1行（2）。足し合わせない
        await page.evaluate(() => { document.querySelectorAll('#active-count-section .count-dup input[type="radio"]')[0].click(); });
        await click('#active-count-section .count-dup button');
        await waitIdle();
        expect(await page.$('#active-count-section .count-dup')).toBeNull();
        expect((await countRows()).map(r => r.name)).toEqual(['重複A', '重複なし']);
        expect((await dbAll('inventory_counts'))[0].items.map(i => [i.productId, i.actualQuantity])).toEqual([['d1', 2], ['d2', 4]]);
        await resetToast();
        await clickButtonByText('#active-count-section', '棚卸完了');
        await confirmOk();
        await waitToast(/棚卸完了/);
        expect(await stockOf('d1')).toBe(2);
        expect(pageErrors).toEqual([]);
    });

    // =========================================================================
    // SCN: カメラのクイックスキャン（偽の html5-qrcode で読み取り成功を起こす）
    // =========================================================================

    /** スキャナーを開き、偽のカメラが動き始めるのを待つ */
    async function openScannerBy(buttonSel) {
        await click(buttonSel);
        await page.waitForFunction(() => !document.getElementById('scan-overlay').hidden && window.__scan.running, { polling: 50 });
    }

    async function openScannerPage() {
        await openFreshPage({ fakeScanner: true });
        // サンプルの上に、JAN を持つ商品を1件足す（スキャンは読み取ったときに DB を引くので再読み込みは要らない）
        await dbPut('products', [P({ id: 'scan1', productCode: 'SC-1', name: 'スキャン商品', janCode: JAN_KNOWN })]);
        await waitIdle();
    }

    test('SCN-001: ダッシュボードの「スキャンで入庫」「スキャンで使用」で読めた JAN の商品が選ばれる', async () => {
        await openScannerPage();
        for (const [btn, type] of [['#quick-scan-receive', 'receive'], ['#quick-scan-use', 'use']]) {
            await clickTab('dashboard');
            await resetToast();
            await openScannerBy(btn);
            await page.evaluate(code => window.__scan.read(code), JAN_KNOWN);
            await waitToast(/スキャン商品 を選択しました/);
            await page.waitForFunction(t => !document.getElementById('tab-transactions').hidden
                && !document.getElementById(`subtab-${t}`).hidden
                && document.getElementById(`${t}-product`).value === 'scan1', { polling: 50 }, type);
            expect(await page.evaluate(() => document.getElementById('scan-overlay').hidden)).toBe(true);
            expect(await page.evaluate(() => window.__scan.running)).toBe(false);
            // 2回目の読み取りの間隔の制限（同じ JAN を2秒以内）に掛からないよう、時計を進めておく
            await page.evaluate(() => { const real = Date.now; const offset = 3000; Date.now = () => real() + offset; });
        }
    });

    test('SCN-002: 未登録の JAN は登録の案内を出し、OK で JAN を入れた新規登録を開く。壊れた JAN は案内せずに知らせる', async () => {
        await openScannerPage();
        await clickTab('products');
        await resetToast();
        await openScannerBy('#product-scan-fab');
        // チェックデジットの合わない JAN: エラーのトーストを出し、スキャナーは開いたまま
        await page.evaluate(() => window.__scan.read('4900000000017'));
        await waitToast(/無効なバーコードです: 4900000000017/);
        expect(await page.evaluate(() => !document.getElementById('scan-overlay').hidden && window.__scan.running)).toBe(true);
        expect(await dialogOpen()).toBe(false);

        await page.evaluate(code => window.__scan.read(code), JAN_UNKNOWN);
        await waitDialog();
        expect(await page.$eval('#confirm-message', el => el.textContent)).toContain(`JANコード「${JAN_UNKNOWN}」の商品が見つかりません`);
        expect(await page.evaluate(() => document.getElementById('scan-overlay').hidden)).toBe(true);
        await click('#confirm-ok-btn');
        await page.waitForFunction(code => !document.getElementById('product-form-overlay').hidden
            && document.getElementById('product-form-title').textContent === '商品登録'
            && document.getElementById('product-jan-code').value === code, { polling: 50 }, JAN_UNKNOWN);
        await waitIdle();
        expect(await page.$eval('#product-jan-code', el => el.value)).toBe(JAN_UNKNOWN);
    });

    test('SCN-003: 商品の画面のスキャンで読めた JAN は詳細を開き、続けて同じ JAN を2秒以内に読んでも二重に開かない', async () => {
        await openScannerPage();
        // 読み取りの間隔は実時間に頼らず、ページの時計（Date.now）を止めて進める
        await page.evaluate(() => { window.__clock = Date.now(); Date.now = () => window.__clock; });
        await clickTab('products');
        await openScannerBy('#product-scan-fab');
        await page.evaluate(code => window.__scan.read(code), JAN_KNOWN);
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden
            && (document.querySelector('#product-detail-info h2') || {}).textContent === 'スキャン商品', { polling: 50 });
        await click('#close-product-detail');
        await page.waitForFunction(() => document.getElementById('product-detail-overlay').hidden, { polling: 50 });

        // すぐに開き直して同じ JAN を読む: 読み飛ばし、スキャナーは開いたまま（詳細も確認も出ない）
        await openScannerBy('#product-scan-fab');
        await resetToast();
        await page.evaluate(() => { window.__clock += 1999; });
        await page.evaluate(code => window.__scan.read(code), JAN_KNOWN);
        await waitIdle();
        expect(await page.evaluate(() => ({
            scanOpen: !document.getElementById('scan-overlay').hidden,
            running: window.__scan.running,
            detailOpen: !document.getElementById('product-detail-overlay').hidden,
            dialogOpen: !document.getElementById('confirm-dialog').hidden,
            toast: (document.getElementById('toast-float-text').textContent || document.getElementById('toast-text').textContent)
        }))).toEqual({ scanOpen: true, running: true, detailOpen: false, dialogOpen: false, toast: '' });

        // 2秒を過ぎれば、同じ JAN をもう一度読める（時計を進めて確かめる）
        // 最初の読み取りから 2000 ミリ秒を過ぎれば、同じ JAN をもう一度読める
        await page.evaluate(() => { window.__clock += 1; });
        await page.evaluate(code => window.__scan.read(code), JAN_KNOWN);
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden
            && document.getElementById('scan-overlay').hidden, { polling: 50 });
    });

    test('SCN-004: カメラの許可が拒まれたら知らせ、別の条件でのやり直しはしない', async () => {
        await openScannerPage();
        await page.evaluate(() => { window.__scan.deny = true; });
        await clickTab('products');
        await resetToast();
        await click('#product-scan-fab');
        await waitToast(/カメラの使用が許可されていません/);
        await waitIdle();
        expect(await page.evaluate(() => window.__scan.starts)).toBe(1);
        expect(await page.evaluate(() => window.__scan.running)).toBe(false);
        // 閉じるボタンで閉じられる
        await click('#scan-close-btn');
        await page.waitForFunction(() => document.getElementById('scan-overlay').hidden, { polling: 50 });
    });

    // =========================================================================
    // GAP: 動いているのにテストが無かった操作（第2回の監査で洗い出したもの）
    // =========================================================================

    test('GAP-001: 設定の「サンプルデータ読み込み」は確認の後にサンプルを足し、既存の商品は消さない', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'mine', productCode: 'M-1', name: '自分の商品' })]);
        await reload();
        await clickTab('settings');
        await resetToast();
        await click('#load-sample-data-btn');
        await waitDialog();
        expect(await page.$eval('#confirm-message', el => el.textContent)).toMatch(/サンプルデータをインポートします/);
        await click('#confirm-ok-btn');
        await waitToast(/インポート完了: 商品\d+件/);
        await waitIdle();
        const products = await dbAll('products');
        const sample = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample_data.json'), 'utf-8'));
        expect(products.map(p => p.id).sort()).toEqual(['mine', ...sample.products.map(p => p.id)].sort());
        // 画面の件数の表示も追従する
        await page.waitForFunction(n => document.getElementById('setting-data-counts').textContent.includes(`商品: ${n} 件`),
            { polling: 100 }, sample.products.length + 1);
        // キャンセルすれば何も書かない
        const before = await dbCounts();
        await click('#load-sample-data-btn');
        await waitDialog();
        await click('#confirm-cancel-btn');
        await waitIdle();
        expect(await dbCounts()).toEqual(before);
    });

    test('GAP-002: ダッシュボードのバックアップの案内は、未エクスポートと31日以上前で出し、30日以内なら出さない', async () => {
        const reminder = async () => {
            await clickTab('dashboard');
            await waitIdle();
            return page.$eval('#dashboard-backup-reminder', el => ({ hidden: el.hidden, text: el.textContent }));
        };
        await openFreshPage({ empty: true });
        expect(await reminder()).toEqual({ hidden: false, text: expect.stringMatching(/まだデータのバックアップが行われていません/) });

        const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
        await dbPut('app_settings', [{ id: 'last_export_time', value: daysAgo(31) }]);
        expect(await reminder()).toEqual({ hidden: false, text: expect.stringMatching(/最後のエクスポートから 31 日経過しています/) });

        await dbPut('app_settings', [{ id: 'last_export_time', value: daysAgo(30) }]);
        expect((await reminder()).hidden).toBe(true);

        // 画面からエクスポートすれば消え、設定画面に最終エクスポートの日時が出る
        await dbPut('app_settings', [{ id: 'last_export_time', value: daysAgo(100) }]);
        expect((await reminder()).hidden).toBe(false);
        await exportViaButton();
        expect(await page.$eval('#setting-last-export', el => el.textContent)).toMatch(/^最終エクスポート: \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
        expect((await reminder()).hidden).toBe(true);
    });

    test('GAP-003: ダッシュボードの「棚卸開始」で棚卸の画面へ移り、進行中の棚卸ができる', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'qc1', productCode: 'QC-1' })]);
        await dbPut('stock_transactions', [T({ id: 'qc1r', productId: 'qc1', quantity: 7 })]);
        await reload();
        await click('#quick-start-count');
        await page.waitForFunction(() => !document.getElementById('tab-inventory').hidden
            && document.querySelectorAll('#active-count-section .count-item').length === 1, { polling: 100 });
        await waitIdle();
        const counts = await dbAll('inventory_counts');
        expect(counts).toHaveLength(1);
        expect(counts[0]).toMatchObject({ status: 'in_progress' });
        expect(counts[0].items).toEqual([expect.objectContaining({ productId: 'qc1', systemQuantity: 7 })]);
    });

    test('GAP-004: ダッシュボードの登録商品数・在庫総数のカードで、商品一覧・在庫一覧レポートへ移る', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'nv1', productCode: 'NV-1', name: '移動テスト' })]);
        await dbPut('stock_transactions', [T({ id: 'nv1r', productId: 'nv1', quantity: 3 })]);
        await reload();
        await page.waitForFunction(() => document.getElementById('dashboard-total-stock').textContent === '3', { polling: 100 });
        await page.evaluate(() => document.getElementById('dashboard-total-products').closest('.summary-item').click());
        await page.waitForFunction(() => !document.getElementById('tab-products').hidden
            && !!document.querySelector('.product-card[data-id="nv1"]'), { polling: 100 });

        // 在庫総数: 前に別のレポートを開いていても、在庫一覧を開く
        await clickTab('reports');
        await clickSubTab('reports', 'report-history');
        await waitIdle();
        await clickTab('dashboard');
        await waitIdle();
        await page.evaluate(() => document.getElementById('dashboard-total-stock').closest('.summary-item').click());
        await page.waitForFunction(() => !document.getElementById('tab-reports').hidden
            && !document.getElementById('subtab-report-stock').hidden
            && !!document.querySelector('#stock-report-table tr[data-product-id="nv1"]'), { polling: 100 });
    });

    test('GAP-005: 入出庫の履歴と入出庫履歴レポートは、期間（開始日・終了日を含む）で絞り込む', async () => {
        await openFreshPage({ empty: true });
        await dbPut('products', [P({ id: 'hp', productCode: 'HP-1', name: '期間テスト' })]);
        await dbPut('stock_transactions', [
            T({ id: 'h1', productId: 'hp', date: '2026-11-01', notes: 'd1101' }),
            T({ id: 'h2', productId: 'hp', date: '2026-11-15', notes: 'd1115' }),
            T({ id: 'h3', productId: 'hp', date: '2026-11-30', notes: 'd1130' })
        ]);
        await reload();
        const setDate = (sel, v) => page.$eval(sel, (el, val) => {
            el.value = val;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }, v);

        await clickTab('transactions');
        await clickSubTab('transactions', 'history');
        await page.waitForFunction(() => document.querySelectorAll('#transaction-list .transaction-item').length === 3, { polling: 100 });
        await setDate('#history-date-from', '2026-11-15');
        await waitIdle();
        await setDate('#history-date-to', '2026-11-30');
        await waitIdle();
        expect(await page.$$eval('#transaction-list .tx-notes', els => els.map(e => e.textContent))).toEqual(['d1130', 'd1115']);
        await setDate('#history-date-to', '2026-11-15');
        await waitIdle();
        expect(await page.$$eval('#transaction-list .tx-notes', els => els.map(e => e.textContent))).toEqual(['d1115']);

        await clickTab('reports');
        await clickSubTab('reports', 'report-history');
        await waitIdle();
        await setDate('#report-history-date-from', '2026-11-01');
        await waitIdle();
        await setDate('#report-history-date-to', '2026-11-15');
        await waitIdle();
        const notes = await page.$$eval('#history-report-table tbody tr', rows => rows.map(r => r.children[5].textContent).sort());
        expect(notes).toEqual(['d1101', 'd1115']);
    });

    test('BUG-019: 商品の検索を素早く打ち替えても、最後の条件の一覧になる（⑦）', async () => {
        await openFreshPage();
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length >= 15, { polling: 100 });
        await page.evaluate(() => {
            const el = document.getElementById('product-search');
            for (const v of ['セ', 'セイ', 'セイリ', 'セイリン', '']) {
                el.value = v;
                el.dispatchEvent(new Event('input'));
            }
        });
        await waitIdle();
        expect(await page.$$eval('.product-card', c => c.length)).toBeGreaterThanOrEqual(15);
    });

    test('BUG-030: 更新の案内が出ている間も、題名・「使い方」・タブ・案内のボタンが互いに覆われない（幅 375・320・1280、スクロールしても）', async () => {
        await openFreshPage();
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length >= 15, { polling: 100 });
        // 起動時のトースト（サンプルの読み込みなど）は閉じる。案内が出ている間のトーストの位置は最後に見る
        await page.evaluate(() => { showUpdateBanner(); document.getElementById('toast-close').click(); });
        /** 各要素の真ん中で elementFromPoint を引き、その要素（か中の子）に当たるか。タブは横に流れるので、1つずつ並びの真ん中へ寄せてから見る */
        const hits = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
            const hitAt = (el) => {
                const r = el.getBoundingClientRect();
                const x = r.left + r.width / 2;
                const y = r.top + r.height / 2;
                const got = document.elementFromPoint(x, y);
                const ok = !!got && (got === el || el.contains(got));
                return ok ? 'ok' : `${Math.round(x)},${Math.round(y)} は ${got ? (got.id || got.className || got.tagName) : 'なし'}`;
            };
            const nav = document.getElementById('main-tab-nav');
            const out = {
                title: hitAt(document.querySelector('.app-header h1')),
                manual: hitAt(document.getElementById('header-manual-link')),
                update: hitAt(document.getElementById('update-btn'))
            };
            for (const btn of nav.querySelectorAll('.tab-btn')) {
                const b = btn.getBoundingClientRect();
                const n = nav.getBoundingClientRect();
                nav.scrollLeft += (b.left + b.width / 2) - (n.left + n.width / 2);
                out[btn.dataset.tab] = hitAt(btn);
            }
            nav.scrollLeft = 0;
            resolve(out);
        }))));
        const expected = { title: 'ok', manual: 'ok', update: 'ok', dashboard: 'ok', products: 'ok', transactions: 'ok', inventory: 'ok', reports: 'ok', settings: 'ok' };
        for (const width of [375, 320, 1280]) {
            await page.setViewport({ width, height: 640 });
            const max = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
            expect([width, max > 400]).toEqual([width, true]);
            for (const top of [0, Math.floor(max / 2), max]) {
                await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), top);
                expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(top);
                expect({ width, top, ...(await hits()) }).toEqual({ width, top, ...expected });
            }
        }
        // 案内が出ている間のトーストは、案内の下に出て「更新する」を覆わない（案内もトーストも .app-top の中の流れにあり、トーストはタブの並びの下。BUG-031）
        await page.setViewport({ width: 375, height: 640 });
        await page.evaluate(() => { window.scrollTo({ top: 0, behavior: 'instant' }); showToast('お知らせがあります', 'info'); });
        // 出るときのアニメーション（不透明度）が終わってから測る
        await page.waitForFunction(() => document.getElementById('toast').getAnimations().length === 0, { polling: 50 });
        const toast = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
            top: document.getElementById('toast').getBoundingClientRect().top,
            bannerBottom: document.getElementById('update-banner').getBoundingClientRect().bottom
        })))));
        expect(toast.top).toBeGreaterThanOrEqual(toast.bannerBottom);
        const withToast = await hits();
        expect([withToast.title, withToast.manual, withToast.update]).toEqual(['ok', 'ok', 'ok']);
    });

    // 初回起動の「サンプルデータを読み込みました」（info・自動で消えない）は、上端から 16px の固定の位置に出ていたので、
    // 題名とタブの並び（.app-top）に重なり、スマホ幅ではタブ5つ・PC 幅では「レポート」「設定」が押せなかった。
    // 次にタブの並びの下へ浮かせて出したら、今度は開いている画面の上端（棚卸の「新規棚卸を開始」など）を覆い、タブを切り替えたら
    // 閉じることにしたので、お知らせを押さずにタブを変えた人は次の起動まで見られなかった（2026-12-08）。
    // トーストは .app-top の中、タブの並びの下に流れの中の帯として出す。出ている間は枠が伸びて中身が下へずれ、何も覆わない
    test.each([[375, 667], [1280, 800]])('BUG-031: 幅 %dpx・トーストは上の枠の中でタブの並びの下に出て、題名・タブ・案内・各タブの画面の上端の操作を覆わず、タブを切り替えても残る', async (width, height) => {
        await openFreshPage({ beforeLoad: p => p.setViewport({ width, height }) });
        await page.waitForFunction(() => /サンプルデータを読み込みました/.test(document.getElementById('toast-text').textContent)
            && getComputedStyle(document.getElementById('toast')).display === 'block', { polling: 100 });
        /** 2フレーム待ってから、ページの中で fn を回す（出るときのアニメーション・枠の伸びが描かれてから測る） */
        const measure = async (fn, ...args) => {
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            return page.evaluate(fn, ...args);
        };
        const settle = () => page.waitForFunction(() => document.getElementById('toast').getAnimations().length === 0, { polling: 50 });
        /** トーストが .app-top の中でタブの並びの下にあり、題名・案内・タブの並びと交わらず、各タブの真ん中がタブ自身に当たるか */
        const checkTop = () => measure(() => {
            const toast = document.getElementById('toast');
            const t = toast.getBoundingClientRect();
            const overlaps = (el) => {
                if (!el || el.hidden || getComputedStyle(el).display === 'none') return false;
                const r = el.getBoundingClientRect();
                return t.left < r.right && r.left < t.right && t.top < r.bottom && r.top < t.bottom;
            };
            const nav = document.getElementById('main-tab-nav');
            const tabs = {};
            for (const btn of nav.querySelectorAll('.tab-btn')) {
                const b = btn.getBoundingClientRect();
                const n = nav.getBoundingClientRect();
                nav.scrollLeft += (b.left + b.width / 2) - (n.left + n.width / 2);
                const r = btn.getBoundingClientRect();
                const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                tabs[btn.dataset.tab] = !!got && (got === btn || btn.contains(got)) ? 'ok' : (got ? (got.id || got.className || got.tagName) : 'なし');
            }
            nav.scrollLeft = 0;
            return {
                shown: getComputedStyle(toast).display === 'block' && t.height > 0,
                inAppTop: document.querySelector('.app-top').contains(toast),
                belowNav: t.top >= Math.floor(nav.getBoundingClientRect().bottom),
                header: overlaps(document.querySelector('.app-header')),
                banner: overlaps(document.getElementById('update-banner')),
                nav: overlaps(nav),
                ...tabs
            };
        });
        const expectedTop = { shown: true, inAppTop: true, belowNav: true, header: false, banner: false, nav: false,
            dashboard: 'ok', products: 'ok', transactions: 'ok', inventory: 'ok', reports: 'ok', settings: 'ok' };
        await settle();
        expect({ width, at: '開いた直後', ...(await checkTop()) }).toEqual({ width, at: '開いた直後', ...expectedTop });
        const max = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
        await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), max);
        expect({ width, at: '下までスクロール', ...(await checkTop()) }).toEqual({ width, at: '下までスクロール', ...expectedTop });
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        // 更新の案内が出ても、案内の「更新する」は押せ、トーストはタブの並びの下のまま
        await page.evaluate(() => showUpdateBanner());
        expect({ width, at: '案内が出た', ...(await checkTop()) }).toEqual({ width, at: '案内が出た', ...expectedTop });
        expect(await page.evaluate(() => {
            const r = document.getElementById('update-btn').getBoundingClientRect();
            return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === document.getElementById('update-btn');
        })).toBe(true);
        // 一番背の高い形（案内＋長い知らせ）でも、上の枠が画面の4割を超えず、中身が見える
        const topShare = await measure(() => document.querySelector('.app-top').getBoundingClientRect().bottom / window.innerHeight);
        expect(topShare).toBeLessThanOrEqual(0.4);
        await page.evaluate(() => {
            const banner = document.getElementById('update-banner');
            banner.hidden = true;
            banner.classList.remove('visible');
        });

        /** 開いている画面の上端にある操作（最初に見えるボタン・入力・リンク・押せる行）の真ん中がその操作に当たり、トーストと交わらないか */
        const checkTabTop = (tab) => measure((t) => {
            const section = document.getElementById(`tab-${t}`);
            const toastRect = document.getElementById('toast').getBoundingClientRect();
            const target = [...section.querySelectorAll('button, input, select, textarea, a[href], .clickable-item')].find(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && getComputedStyle(el).position !== 'fixed' && getComputedStyle(el).visibility !== 'hidden';
            });
            if (!target) return 'なし';
            const r = target.getBoundingClientRect();
            if (r.bottom > window.innerHeight) return `${target.id || target.textContent.trim()} が画面の外（${Math.round(r.top)}）`;
            const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const covered = toastRect.left < r.right && r.left < toastRect.right && toastRect.top < r.bottom && r.top < toastRect.bottom;
            return !!got && (got === target || target.contains(got)) && !covered
                ? 'ok' : `${target.id || target.textContent.trim()} は ${got ? (got.id || got.className || got.tagName) : 'なし'}`;
        }, tab);
        const toastState = () => page.evaluate(() => ({
            shown: getComputedStyle(document.getElementById('toast')).display === 'block',
            text: document.getElementById('toast-text').textContent
        }));
        /** 本物のクリックでタブを押す（タブは横に流れるので、並びの真ん中へ寄せてから） */
        const pressTab = async (tab) => {
            await page.evaluate(t => {
                const nav = document.getElementById('main-tab-nav');
                const b = nav.querySelector(`[data-tab="${t}"]`).getBoundingClientRect();
                const n = nav.getBoundingClientRect();
                nav.scrollLeft += (b.left + b.width / 2) - (n.left + n.width / 2);
            }, tab);
            await page.click(`#main-tab-nav [data-tab="${tab}"]`);
            await page.waitForFunction(t => !document.getElementById(`tab-${t}`).hidden, { polling: 50 }, tab);
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        };
        const order = ['products', 'transactions', 'inventory', 'reports', 'settings', 'dashboard'];
        const allOk = Object.fromEntries(order.map(t => [t, 'ok']));
        // 長い知らせ（スマホ幅で3行になる）が出たまま、全部のタブを回る。どのタブでも知らせは残り、上端の操作を覆わない
        const sample = 'サンプルデータを読み込みました。ご自身のデータで始める場合は、設定タブの「全データ削除」からリセットできます。';
        await page.evaluate(s => showToast(s, 'info'), sample);
        await settle();
        const sampleSeen = {};
        for (const tab of order) {
            await pressTab(tab);
            const st = await toastState();
            sampleSeen[tab] = st.shown && st.text === sample ? await checkTabTop(tab) : `知らせが消えた（${st.text}）`;
        }
        expect({ width, toast: '長い知らせ', ...sampleSeen }).toEqual({ width, toast: '長い知らせ', ...allOk });
        // 棚卸の「新規棚卸を開始」は名指しでも見る（以前覆われて E2E-CNT-001・WF-UC5 が落ちた）
        await pressTab('inventory');
        expect(await measure(() => {
            const btn = document.getElementById('start-count-btn');
            const r = btn.getBoundingClientRect();
            const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!got && (got === btn || btn.contains(got));
        })).toBe(true);
        // お知らせ（押すと開く info）も、タブを切り替えても残り、既読にならない。押せば開く。
        // 帯に知らせが出ている間はお知らせは待つ（BUG-033）ので、長い知らせを × で閉じてから出す
        await page.click('#toast-close');
        expect((await toastState()).shown).toBe(false);
        const hashBefore = await page.evaluate(() => getSetting('notification_hash'));
        await page.evaluate(() => {
            window.__opened = [];
            window.open = (url) => { window.__opened.push(String(url)); return null; };
            _pendingNotificationHash = 'e2e-unread-notice';
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        });
        await settle();
        const noticeSeen = {};
        for (const tab of order) {
            await pressTab(tab);
            const st = await toastState();
            noticeSeen[tab] = st.shown && /お知らせ/.test(st.text) ? await checkTabTop(tab) : `お知らせが消えた（${st.text}）`;
        }
        expect({ width, toast: 'お知らせ', ...noticeSeen }).toEqual({ width, toast: 'お知らせ', ...allOk });
        expect(await page.evaluate(() => window.__opened)).toEqual([]);
        expect(await page.evaluate(() => getSetting('notification_hash'))).toEqual(hashBefore);
        await page.click('#toast-text');
        await page.waitForFunction(() => getComputedStyle(document.getElementById('toast')).display === 'none', { polling: 50 });
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html']);
        // error もタブを切り替えても残る。success は帯に入らず（画面の下に浮く。BUG-034）3秒で消え、帯の error は残る
        await page.evaluate(() => showToast('保存に失敗しました', 'error'));
        await pressTab('products');
        expect(await toastState()).toEqual({ shown: true, text: '保存に失敗しました' });
        await page.evaluate(() => showToast('保存しました', 'success'));
        expect(await toastState()).toEqual({ shown: true, text: '保存に失敗しました' });
        await page.waitForFunction(() => getComputedStyle(document.getElementById('toast-float')).display === 'none', { polling: 100, timeout: 6000 });
        expect(await toastState()).toEqual({ shown: true, text: '保存に失敗しました' });
    });

    // お知らせのトーストの「押すと開く」処理は、本文を押したときしか外れていなかった。別のトーストに置き換わった後や × で閉じた後に
    // 出した別のトースト（保存の成功・エラー）を押すと、お知らせのページが開いて既読になり、エラーも消えた（codex レビュー R1-1）
    test.each([
        ['閉じずに', 'error', '保存に失敗しました'],
        ['× で閉じてから', 'info', 'サンプルデータを読み込みました'],
    ])('BUG-032: お知らせのトーストを%s別のトースト（%s）に置き換えて本文を押しても、お知らせは開かず既読にならない', async (how, type, text) => {
        await openFreshPage();
        await page.evaluate(() => {
            window.__opened = [];
            window.open = (url) => { window.__opened.push(String(url)); return null; };
        });
        const hashBefore = await page.evaluate(() => getSetting('notification_hash'));
        // 初回起動のサンプルの知らせが帯に出ている間は、お知らせは待つ（BUG-033）。先に閉じて、お知らせを帯に出す
        await page.evaluate(() => {
            for (let i = 0; i < 5 && document.getElementById('toast').style.display === 'block'; i++) document.getElementById('toast-close').click();
        });
        await page.evaluate(() => {
            _pendingNotificationHash = 'e2e-unread-notice';
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        });
        expect(await page.$eval('#toast-text', el => el.textContent)).toBe('開発元からのお知らせがあります。タップして確認');
        if (how === '× で閉じてから') {
            await page.click('#toast-close');
            expect(await page.evaluate(() => getComputedStyle(document.getElementById('toast')).display)).toBe('none');
        }
        await page.evaluate((t, ty) => showToast(t, ty), text, type);
        await page.waitForFunction(() => document.getElementById('toast').getAnimations().length === 0, { polling: 50 });
        await page.click('#toast-text');
        // 保存の書き込み（saveSetting）が走るなら終わるまで待つ
        await sleep(300);
        expect(await page.evaluate(() => window.__opened)).toEqual([]);
        expect(await page.evaluate(() => getSetting('notification_hash'))).toEqual(hashBefore);
        // error・info は押しても消えない（× で閉じるまで残る）
        expect(await page.evaluate(() => getComputedStyle(document.getElementById('toast')).display)).toBe('block');
        expect(await page.$eval('#toast-text', el => el.textContent)).toBe(text);
    });

    // 知らせの帯（#toast）は1つの要素なので、初回起動でお知らせとサンプルの知らせが続けて来ると、後から来たほうが前のほうを上書きし、
    // お知らせは次の起動まで見られなかった。帯が出ている間に来たお知らせは待たせ、帯を閉じたら出す。帯の知らせを別の知らせが
    // 置き換えたときも、前の知らせは待たせて、閉じたら出し直す（2026-12-08）
    test('BUG-033: 初回起動でサンプルの知らせとお知らせが両方来ても、どちらも消えずに順に出る（× で閉じたら次が出る）', async () => {
        await openFreshPage({ allowNotify: true });
        await page.evaluate(() => {
            window.__opened = [];
            window.open = (url) => { window.__opened.push(String(url)); return null; };
        });
        // サンプルの読み込みとお知らせの確認の両方が終わるまで待つ（お知らせの確認は、未読なら印を _pendingNotificationHash に持つ）
        await page.waitForFunction(async () => _pendingNotificationHash !== null && await getSetting(INITIALIZED_KEY) === true
            && getComputedStyle(document.getElementById('toast')).display === 'block', { polling: 100 });
        // 初回起動の印を書いた後、画面を描き直してからサンプルの知らせを出すので、少し待つ
        await sleep(500);
        const band = () => page.evaluate(() => ({
            shown: getComputedStyle(document.getElementById('toast')).display === 'block',
            text: document.getElementById('toast-text').textContent
        }));
        // × で閉じるたびに次の知らせが出る。出た順に集める
        const seen = [];
        for (let i = 0; i < 4; i++) {
            const st = await band();
            if (!st.shown) break;
            seen.push(st.text);
            if (/お知らせ/.test(st.text)) break;
            await page.click('#toast-close');
            await sleep(100);
        }
        expect(seen.some(t => /サンプルデータを読み込みました/.test(t))).toBe(true);
        expect(seen.some(t => /開発元からのお知らせがあります/.test(t))).toBe(true);
        // 出てきたお知らせは押せば開いて既読になり、その後は何も出ない
        await page.click('#toast-text');
        await page.waitForFunction(() => getComputedStyle(document.getElementById('toast')).display === 'none', { polling: 50 });
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html']);
        await page.waitForFunction(() => typeof _pendingNotificationHash !== 'undefined' && _pendingNotificationHash === null, { polling: 50 });
        // 帯の知らせを別の知らせ（error）が置き換えても、前のお知らせは待って、error を閉じたら出る。お知らせの処理は error には付かない
        await page.evaluate(() => {
            _pendingNotificationHash = 'e2e-unread-notice';
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
            showToast('保存に失敗しました', 'error');
        });
        expect(await band()).toEqual({ shown: true, text: '保存に失敗しました' });
        await page.click('#toast-text');
        expect(await band()).toEqual({ shown: true, text: '保存に失敗しました' });
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html']);
        await page.click('#toast-close');
        expect(await band()).toEqual({ shown: true, text: '開発元からのお知らせがあります。タップして確認' });
        // お知らせが出ている間に来たお知らせは重ねて待たせない（同じ知らせは1つ）
        await page.evaluate(() => showNotificationToast('開発元からのお知らせがあります。タップして確認'));
        await page.click('#toast-close');
        expect((await band()).shown).toBe(false);
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html']);
        // error が出ている間に来たお知らせは待ち、error を閉じたら出る
        await page.evaluate(() => {
            showToast('保存に失敗しました', 'error');
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        });
        expect(await band()).toEqual({ shown: true, text: '保存に失敗しました' });
        await page.click('#toast-close');
        expect(await band()).toEqual({ shown: true, text: '開発元からのお知らせがあります。タップして確認' });
        await page.click('#toast-text');
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html', '/notify.html']);
        expect((await band()).shown).toBe(false);
    });

    // 成功の知らせ（success）は3秒で消える。帯に入れていたので、出るときと消えるときに画面の中身が帯の高さぶん上下にずれ、
    // 押そうとしたところがずれた。success だけは画面の下に浮かせ（pointer-events: none）、中身をずらさず、下のボタンも押せるようにする
    test.each([[375, 667], [1280, 800]])('BUG-034: 幅 %dpx・成功の知らせは画面の下に浮き、出る前・出ている間・消えた後で中身の位置が変わらず、真下の商品を押せる。帯の知らせは残る', async (width, height) => {
        await openFreshPage({ beforeLoad: p => p.setViewport({ width, height }) });
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length >= 15, { polling: 100 });
        await page.evaluate(() => showToast('サンプルデータを読み込みました。ご自身のデータで始める場合は、設定タブの「全データ削除」からリセットできます。', 'info'));
        const cardTops = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
            resolve([...document.querySelectorAll('.product-card')].slice(0, 3).map(c => Math.round(c.getBoundingClientRect().top)))))));
        const before = await cardTops();
        await page.evaluate(() => showToast('商品を登録しました', 'success'));
        const during = await cardTops();
        // 帯の知らせ（info）は置き換わらずに残る
        expect(await page.evaluate(() => ({
            band: getComputedStyle(document.getElementById('toast')).display === 'block' && document.getElementById('toast-text').textContent,
        }))).toEqual({ band: 'サンプルデータを読み込みました。ご自身のデータで始める場合は、設定タブの「全データ削除」からリセットできます。' });
        // 浮く知らせは画面の下半分にあり、真ん中の elementFromPoint は浮く知らせではなく、その下の商品
        const under = await page.evaluate(() => {
            const fl = document.getElementById('toast-float');
            const r = fl.getBoundingClientRect();
            const x = r.left + r.width / 2;
            const y = r.top + r.height / 2;
            const got = document.elementFromPoint(x, y);
            const card = got && got.closest('.product-card');
            return {
                shown: getComputedStyle(fl).display === 'block',
                text: document.getElementById('toast-float-text').textContent,
                lowerHalf: r.top > window.innerHeight / 2 && r.bottom <= window.innerHeight,
                onFloat: !!got && fl.contains(got),
                card: card ? card.dataset.id : (got ? (got.id || got.className || got.tagName) : 'なし'),
                x, y
            };
        });
        expect({ shown: under.shown, text: under.text, lowerHalf: under.lowerHalf, onFloat: under.onFloat, isCard: under.card !== 'なし' })
            .toEqual({ shown: true, text: '商品を登録しました', lowerHalf: true, onFloat: false, isCard: true });
        // 浮く知らせの真ん中を本物のクリックで押すと、下の商品の詳細が開く
        await page.mouse.click(under.x, under.y);
        await page.waitForFunction(() => !document.getElementById('product-detail-overlay').hidden, { polling: 50, timeout: 5000 });
        await page.click('#product-detail-overlay .overlay-close-btn');
        await page.waitForFunction(() => document.getElementById('product-detail-overlay').hidden, { polling: 50 });
        // 3秒で消える。消えた後も中身の位置は同じ
        await page.waitForFunction(() => getComputedStyle(document.getElementById('toast-float')).display === 'none', { polling: 100, timeout: 6000 });
        const after = await cardTops();
        expect({ before, during, after }).toEqual({ before, during: before, after: before });
        // 帯の知らせはまだ残っている
        expect(await page.evaluate(() => getComputedStyle(document.getElementById('toast')).display)).toBe('block');
    });

    // 要件定義 10.6 は、知らせを読み上げに渡すよう role と aria-live を求めていたが、付いていなかった
    test('BUG-035: 知らせの帯は error で role="alert"、それ以外は role="status"・aria-live="polite"。浮く成功の知らせも role="status"・aria-live="polite"', async () => {
        await openFreshPage();
        const attrs = () => page.evaluate(() => {
            const a = (el) => ({ role: el.getAttribute('role'), live: el.getAttribute('aria-live') });
            return { band: a(document.getElementById('toast')), float: a(document.getElementById('toast-float')) };
        });
        await page.evaluate(() => showToast('保存に失敗しました', 'error'));
        expect((await attrs()).band).toEqual({ role: 'alert', live: null });
        await page.evaluate(() => showToast('お知らせがあります', 'info'));
        expect((await attrs()).band).toEqual({ role: 'status', live: 'polite' });
        await page.evaluate(() => showToast('保存に失敗しました', 'error'));
        await page.evaluate(() => { _pendingNotificationHash = 'x'; showNotificationToast('開発元からのお知らせがあります。タップして確認'); });
        await page.click('#toast-close');
        expect((await attrs()).band).toEqual({ role: 'status', live: 'polite' });
        await page.evaluate(() => showToast('保存しました', 'success'));
        expect((await attrs()).float).toEqual({ role: 'status', live: 'polite' });
    });

    // 帯（#toast）は .app-top（z-index: 100 の重なりの文脈）の中にあるので、窓（.overlay: z-index 1500〜2000）を開いたまま出した error が
    // 窓の後ろに隠れ、商品コードの重複・入力の検証の失敗で保存ボタンが反応しないように見えた（codex レビュー R1-1）。
    // 窓が開いている間は、帯をいちばん手前の窓の見出しの中（見出しの無い窓は中身の先頭）に置き、閉じたら .app-top に戻す
    /** 帯が見えるか: 帯の真ん中の elementFromPoint が帯（か中の子）で、帯がどの窓の中にあるか */
    const bandSeen = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const toast = document.getElementById('toast');
        const r = toast.getBoundingClientRect();
        const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const overlay = toast.closest('.overlay');
        resolve({
            shown: getComputedStyle(toast).display === 'block' && r.height > 0,
            text: document.getElementById('toast-text').textContent,
            hit: !!got && (got === toast || toast.contains(got)) ? 'ok' : (got ? (got.id || got.className || got.tagName) : 'なし'),
            inViewport: r.top >= 0 && r.bottom <= window.innerHeight,
            place: overlay ? overlay.id : (toast.closest('.app-top') ? 'app-top' : 'その他')
        });
    }))));

    test.each([[375, 667], [1280, 800]])('BUG-036: 幅 %dpx・商品フォームを開いたまま、商品コードの重複と入力の検証の失敗の error が、フォームを閉じずに見出しの下に見える', async (width, height) => {
        await openFreshPage({ beforeLoad: p => p.setViewport({ width, height }) });
        await page.evaluate(() => { for (let i = 0; i < 5 && document.getElementById('toast').style.display === 'block'; i++) document.getElementById('toast-close').click(); });
        await clickTab('products');
        await page.waitForFunction(() => document.querySelectorAll('.product-card').length >= 15, { polling: 100 });
        await page.click('#add-product-btn');
        await page.waitForFunction(() => !document.getElementById('product-form-overlay').hidden && document.getElementById('product-code').value !== '', { polling: 50 });
        // 入力の検証の失敗（商品名が空）。保存ボタンはフォームの下にあるので、そこまで流してから本物のクリックで押す
        await page.$eval('#product-name', el => { el.value = ''; });
        await page.$eval('#save-product-btn', el => el.scrollIntoView({ block: 'center' }));
        await page.click('#save-product-btn');
        await page.waitForFunction(() => document.getElementById('toast-text').textContent === '商品名は必須です', { polling: 50 });
        const titleBottom = () => page.evaluate(() => document.querySelector('#product-form-overlay .overlay-title').getBoundingClientRect().bottom);
        const top1 = await page.evaluate(() => document.getElementById('toast').getBoundingClientRect().top);
        expect({ width, ...(await bandSeen()), belowTitle: top1 >= await titleBottom() - 1, formOpen: await page.evaluate(() => !document.getElementById('product-form-overlay').hidden) })
            .toEqual({ width, shown: true, text: '商品名は必須です', hit: 'ok', inViewport: true, place: 'product-form-overlay', belowTitle: true, formOpen: true });
        // 帯の × は押せて、閉じたら帯は消える（フォームは開いたまま）
        await page.click('#toast-close');
        expect((await bandSeen()).shown).toBe(false);
        // 商品コードの重複（別のタブで同じコードが先に登録された形）
        await page.$eval('#product-name', el => { el.value = '重複の確認'; });
        await page.$eval('#product-code', el => { el.value = 'P-0001'; });
        await page.$eval('#save-product-btn', el => el.scrollIntoView({ block: 'center' }));
        await page.click('#save-product-btn');
        await page.waitForFunction(() => document.getElementById('toast-text').textContent === 'その商品コードは既に使用されています', { polling: 50 });
        const top2 = await page.evaluate(() => document.getElementById('toast').getBoundingClientRect().top);
        expect({ width, ...(await bandSeen()), belowTitle: top2 >= await titleBottom() - 1, formOpen: await page.evaluate(() => !document.getElementById('product-form-overlay').hidden) })
            .toEqual({ width, shown: true, text: 'その商品コードは既に使用されています', hit: 'ok', inViewport: true, place: 'product-form-overlay', belowTitle: true, formOpen: true });
        // 帯は入力欄より上（最初の入力欄の上端より上に終わる。流した後でも見出しと一緒に上に止まっている）
        await page.$eval('#product-form-overlay .overlay-content', el => { el.scrollTop = 0; });
        expect(await page.evaluate(() => document.getElementById('toast').getBoundingClientRect().bottom
            <= document.getElementById('product-code').getBoundingClientRect().top)).toBe(true);
        // 窓の中でも読み上げの属性は効く
        expect(await page.evaluate(() => document.getElementById('toast').getAttribute('role'))).toBe('alert');
        // 成功の知らせ（下に浮く）も窓の後ろに隠れない（浮く知らせは押す操作を通すので、重なり順は押せる形に一時的にして見る）
        await page.evaluate(() => showToast('保存しました', 'success'));
        expect(await page.evaluate(() => {
            const fl = document.getElementById('toast-float');
            fl.style.pointerEvents = 'auto';
            const r = fl.getBoundingClientRect();
            const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            fl.style.pointerEvents = '';
            return !!got && fl.contains(got);
        })).toBe(true);
        // フォームを閉じたら、帯は .app-top のタブの並びの下へ戻り、見える
        await page.click('#product-form-overlay .overlay-close-btn');
        await page.waitForFunction(() => document.getElementById('product-form-overlay').hidden, { polling: 50 });
        const back = await bandSeen();
        expect({ width, place: back.place, shown: back.shown, hit: back.hit, belowNav: await page.evaluate(() =>
            document.getElementById('toast').getBoundingClientRect().top >= Math.floor(document.getElementById('main-tab-nav').getBoundingClientRect().bottom)) })
            .toEqual({ width, place: 'app-top', shown: true, hit: 'ok', belowNav: true });
    });

    // 窓は全部で7つ（index.html の .overlay）。どの窓を開いていても、そこで出した error は窓の中で見え、閉じたら .app-top に戻る
    test.each([[375, 667], [1280, 800]])('BUG-037: 幅 %dpx・どの窓を開いていても error が窓の中で見え、お知らせの順番待ちとクリックの処理も効く', async (width, height) => {
        await openFreshPage({ beforeLoad: p => p.setViewport({ width, height }) });
        await page.evaluate(() => {
            for (let i = 0; i < 5 && document.getElementById('toast').style.display === 'block'; i++) document.getElementById('toast-close').click();
            window.__opened = [];
            window.open = (url) => { window.__opened.push(String(url)); return null; };
        });
        const overlays = await page.evaluate(() => [...document.querySelectorAll('.overlay')].map(o => o.id));
        expect(overlays.sort()).toEqual(['confirm-dialog', 'count-history-detail-overlay', 'numpad-overlay', 'product-detail-overlay',
            'product-form-overlay', 'scan-overlay', 'transaction-form-overlay']);
        const seen = {};
        for (const id of overlays) {
            await page.evaluate(i => { document.getElementById(i).hidden = false; showToast('保存に失敗しました', 'error'); }, id);
            const st = await bandSeen();
            seen[id] = st.shown && st.hit === 'ok' && st.inViewport && st.place === id ? 'ok' : JSON.stringify(st);
            await page.evaluate(i => { document.getElementById('toast-close').click(); document.getElementById(i).hidden = true; }, id);
        }
        expect({ width, ...seen }).toEqual({ width, ...Object.fromEntries(overlays.map(i => [i, 'ok'])) });
        // 重ねて開いた窓（商品フォームの上の確認ダイアログ）では、手前の確認ダイアログの中に出る。閉じたら商品フォームへ戻る
        await page.evaluate(() => {
            document.getElementById('product-form-overlay').hidden = false;
            document.getElementById('confirm-dialog').hidden = false;
            showToast('保存に失敗しました', 'error');
        });
        expect((await bandSeen()).place).toBe('confirm-dialog');
        expect((await bandSeen()).hit).toBe('ok');
        await page.evaluate(() => { document.getElementById('confirm-dialog').hidden = true; });
        expect((await bandSeen()).place).toBe('product-form-overlay');
        expect((await bandSeen()).hit).toBe('ok');
        // 窓の中でも順番待ちが効く: error が出ている間のお知らせは待ち、× で閉じたら窓の中に出て、押せば開く
        await page.evaluate(() => {
            _pendingNotificationHash = 'e2e-unread-notice';
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        });
        expect((await bandSeen()).text).toBe('保存に失敗しました');
        await page.click('#toast-close');
        const notice = await bandSeen();
        expect({ text: notice.text, hit: notice.hit, place: notice.place, role: await page.evaluate(() => document.getElementById('toast').getAttribute('role')) })
            .toEqual({ text: '開発元からのお知らせがあります。タップして確認', hit: 'ok', place: 'product-form-overlay', role: 'status' });
        await page.click('#toast-text');
        expect(await page.evaluate(() => window.__opened)).toEqual(['/notify.html']);
        expect((await bandSeen()).shown).toBe(false);
        await page.evaluate(() => { document.getElementById('product-form-overlay').hidden = true; });
        expect((await bandSeen()).place).toBe('app-top');
    });

    // 右上の版の表示（#app-info-display: Build …）は z-index 9999 で、窓（.overlay: 1500〜2000）を開いても窓の上に出て、
    // 見出しの右上（数量入力の題名の行・スキャンの閉じるボタンの横）に重なった。窓より奥（.app-top より手前）へ下げる
    test.each([[375, 667], [1280, 800]])('BUG-038: 幅 %dpx・7つの窓のどれを開いても、版の表示が窓の上に出ない（窓が無いときは見出しの上に出る）', async (width, height) => {
        await openFreshPage({ beforeLoad: p => p.setViewport({ width, height }) });
        await page.waitForFunction(() => document.getElementById('app-info-display').textContent.trim() !== '', { polling: 100 });
        /** 版の表示の真ん中に何が描かれているか。表示は押す操作を通す（pointer-events: none）ので、一時的に押せる形にして重なり順を見る */
        const atInfo = () => page.evaluate(() => {
            const info = document.getElementById('app-info-display');
            info.style.pointerEvents = 'auto';
            const r = info.getBoundingClientRect();
            const got = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            info.style.pointerEvents = '';
            if (!got) return 'なし';
            if (info.contains(got)) return 'info';
            const overlay = got.closest('.overlay');
            return overlay ? overlay.id : (got.closest('.app-top') ? 'app-top' : (got.id || got.className || got.tagName));
        });
        // 窓が無いときは、これまでどおり題名の帯の上に見える
        expect(await atInfo()).toBe('info');
        const overlays = await page.evaluate(() => [...document.querySelectorAll('.overlay')].map(o => o.id));
        expect(overlays.length).toBe(7);
        const seen = {};
        for (const id of overlays) {
            await page.evaluate(i => { document.getElementById(i).hidden = false; }, id);
            seen[id] = await atInfo();
            await page.evaluate(i => { document.getElementById(i).hidden = true; }, id);
        }
        expect({ width, ...seen }).toEqual({ width, ...Object.fromEntries(overlays.map(i => [i, i])) });
        expect(await atInfo()).toBe('info');
    });

    test('SVL-001: 在庫一覧の在庫金額の列（DB から計算した値・並べ替えと一致・マイナスと単価なし・スマホ幅・印刷）', async () => {
        const TanaCalc = require('./tana.calc.js');
        await openFreshPage({ empty: true });
        await dbPut('products', [
            P({ id: 's1', productCode: 'S-1', name: 'A整数の加重平均' }),
            P({ id: 's2', productCode: 'S-2', name: 'B小数の単価' }),
            P({ id: 's3', productCode: 'S-3', name: 'C大きい金額' }),
            P({ id: 's4', productCode: 'S-4', name: 'D在庫マイナス' }),
            P({ id: 's5', productCode: 'S-5', name: 'E単価なし' }),
            P({ id: 's6', productCode: 'S-6', name: 'F単価0' }),
        ]);
        await dbPut('stock_transactions', [
            T({ id: 'x1', productId: 's1', quantity: 10, unitCost: 100 }),
            T({ id: 'x2', productId: 's1', quantity: 10, unitCost: 200 }),
            T({ id: 'x3', productId: 's1', transactionType: 'use', quantity: -5 }),
            T({ id: 'x4', productId: 's2', quantity: 3, unitCost: 0.1 }),
            T({ id: 'x5', productId: 's3', quantity: 1000, unitCost: 1234.5 }),
            T({ id: 'x6', productId: 's4', quantity: 2, unitCost: 100 }),
            T({ id: 'x7', productId: 's4', transactionType: 'sell', quantity: -5 }),
            T({ id: 'x8', productId: 's5', quantity: 4, unitCost: null }),
            T({ id: 'x9', productId: 's6', quantity: 5, unitCost: 0 }),
        ]);
        await reload();

        /** 在庫一覧の表を { 商品id: 在庫金額の欄の文字 } と、上からの商品名の並びで読む（列は見出しの文字で探す） */
        const readReport = async (sort) => {
            await clickTab('reports');
            await clickSubTab('reports', 'report-stock');
            await page.select('#stock-report-sort', sort);
            await waitIdle();
            await page.waitForFunction(() => document.querySelectorAll('#stock-report-table tbody tr').length === 6, { polling: 100 });
            return page.evaluate(() => {
                const heads = [...document.querySelectorAll('#stock-report-table thead th')].map(th => th.textContent.trim());
                const col = heads.indexOf('在庫金額');
                const rows = [...document.querySelectorAll('#stock-report-table tbody tr')];
                return {
                    heads,
                    names: rows.map(tr => tr.children[1].textContent),
                    ids: rows.map(tr => tr.dataset.productId),
                    value: col < 0 ? {} : Object.fromEntries(rows.map(tr => [tr.dataset.productId, tr.children[col].textContent])),
                };
            });
        };

        // 見出しがあり、在庫数の隣に出る
        const byName = await readReport('name');
        expect(byName.heads.indexOf('在庫金額')).toBe(byName.heads.indexOf('現在庫') + 1);

        // 表示は DB の取引から calculateStockValue で求めた値と一致する（3桁区切り・小数は丸めない・「 円」）
        const txs = await dbAll('stock_transactions');
        const dbValue = Object.fromEntries(['s1', 's2', 's3', 's4', 's5', 's6']
            .map(id => [id, TanaCalc.calculateStockValue(txs.filter(t => t.productId === id))]));
        expect(dbValue).toEqual({ s1: 2250, s2: 0.3, s3: 1234500, s4: 0, s5: 0, s6: 0 });
        const expectedText = { s1: '2,250 円', s2: '0.3 円', s3: '1,234,500 円', s4: '0 円', s5: '単価なし', s6: '0 円' };
        expect(byName.value).toEqual(expectedText);
        ['s1', 's2', 's3', 's6'].forEach(id => {
            expect(byName.value[id]).toBe(TanaCalc.formatAmount(dbValue[id]) + ' 円');
        });

        // 在庫金額順は、表に出た金額の大きい順（同じ金額は元の並び）
        const byValue = await readReport('value');
        expect(byValue.ids).toEqual(['s3', 's1', 's2', 's4', 's5', 's6']);
        expect(byValue.value).toEqual(expectedText);
        const shown = byValue.ids.map(id => dbValue[id]);
        shown.forEach((v, i) => { if (i > 0) expect(v).toBeLessThanOrEqual(shown[i - 1]); });

        // スマホ幅: ページが横にずれず、表は枠の中で横に動かせる。金額は1行のまま
        const layout = () => page.evaluate(() => {
            const wrap = document.querySelector('#stock-report-table .report-table-wrap');
            const heads = [...document.querySelectorAll('#stock-report-table thead th')];
            const col = heads.findIndex(th => th.textContent.trim() === '在庫金額');
            const cells = [...document.querySelectorAll('#stock-report-table tbody tr')].map(tr => tr.children[col]);
            const lineHeight = parseFloat(getComputedStyle(cells[0]).lineHeight) || 20;
            return {
                pageOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
                wrapScrolls: !!wrap && getComputedStyle(wrap).overflowX === 'auto',
                tableInsideWrap: !!wrap && wrap.scrollWidth >= wrap.querySelector('table').getBoundingClientRect().width - 1,
                headVisible: col >= 0 && getComputedStyle(heads[col]).display !== 'none' && heads[col].getBoundingClientRect().width > 0,
                cellsVisible: cells.every(td => getComputedStyle(td).display !== 'none' && td.getBoundingClientRect().width > 0),
                oneLine: cells.every(td => {
                    const range = document.createRange();
                    range.selectNodeContents(td);
                    return range.getClientRects().length === 1 && range.getBoundingClientRect().height < lineHeight * 1.5;
                }),
                rightAligned: cells.every(td => getComputedStyle(td).textAlign === 'right'),
                tableRight: Math.round(wrap ? wrap.querySelector('table').getBoundingClientRect().right : 0),
                pageWidth: document.documentElement.clientWidth,
            };
        });
        await page.setViewport({ width: 375, height: 800 });
        await waitIdle();
        const narrow = await layout();
        expect(narrow).toMatchObject({ pageOverflow: 0, wrapScrolls: true, tableInsideWrap: true, headVisible: true, cellsVisible: true, oneLine: true, rightAligned: true });

        // 印刷: 列が消えず、表が紙の幅に収まり、金額は1行のまま（375 と 1280 の両方）
        for (const width of [375, 1280]) {
            await page.setViewport({ width, height: 800 });
            await page.emulateMediaType('print');
            const printed = await layout();
            // 刷られるのは開いているレポートのタブだけ（ダッシュボードではない）
            expect(await page.evaluate(() => ['dashboard', 'reports'].map(t => getComputedStyle(document.getElementById('tab-' + t)).display)))
                .toEqual(['none', 'block']);
            expect({ width, ...printed }).toMatchObject({ width, headVisible: true, cellsVisible: true, oneLine: true, rightAligned: true });
            expect(printed.tableRight).toBeLessThanOrEqual(printed.pageWidth);
            await page.pdf({ format: 'A4' });
            await page.emulateMediaType(null);
        }
        expect(pageErrors).toEqual([]);
    });
});
