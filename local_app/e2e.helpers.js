/**
 * e2e.helpers.js - E2Eテスト共通ヘルパー関数
 * e2e.test.js と e2e.workflow.test.js の両方から利用される
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Puppeteer の page と baseUrl を受け取り、ヘルパー関数群を返すファクトリ
 * @param {import('puppeteer').Page} page
 * @param {string} baseUrl
 */
function createHelpers(page, baseUrl) {

    /**
     * トーストが出た回数をページ側で数える（前のテストのトーストが残っていても、新しいトーストだけを待てるように）
     * 読み込みごとに id を変え、回数は 0 から数え直す
     */
    function installToastCounter() {
        if (window.__toastState) return;
        window.__toastState = { id: Math.random().toString(36).slice(2), seq: 0, text: '', type: '' };
        // 帯（#toast: info・error）と、画面の下に浮く成功の知らせ（#toast-float: success など）の両方を数える
        const watch = (toast, text) => {
            if (!toast || !text) return;
            const bump = () => {
                if (toast.style.display === 'block' && text.textContent) {
                    window.__toastState.seq++;
                    window.__toastState.text = text.textContent;
                    window.__toastState.type = toast.className;
                }
            };
            new MutationObserver(bump).observe(toast, { attributes: true, attributeFilter: ['style', 'class'] });
            new MutationObserver(bump).observe(text, { childList: true, characterData: true, subtree: true });
        };
        const start = () => {
            watch(document.getElementById('toast'), document.getElementById('toast-text'));
            watch(document.getElementById('toast-float'), document.getElementById('toast-float-text'));
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
        else start();
    }
    page.evaluateOnNewDocument(installToastCounter).catch(() => {});
    page.evaluate(installToastCounter).catch(() => {});

    /** 「ここまでに出たトースト」の印。waitForToast はこれより後に出たトーストだけを待つ */
    let toastMark = { id: null, seq: 0 };

    async function markToast() {
        toastMark = await page.evaluate(() => (window.__toastState
            ? { id: window.__toastState.id, seq: window.__toastState.seq }
            : { id: null, seq: 0 }));
    }

    /**
     * 固定の時間だけ待つ。条件を待てるときは使わない（waitIdle・waitForSelector・waitForFunction・トーストを待つ）。
     * 残してよいのは「何も起きないこと」を確かめる待ちと、waitUntil の見回りの間隔だけ
     */
    function sleep(ms) {
        return new Promise(r => setTimeout(r, ms));
    }

    /**
     * アプリの読み込み・保存が終わるのを待つ（<html data-busy> が 0。script.js の trackBusy が数える）。
     * タブの切り替え・一覧の描き直し・商品の詳細とフォームの読み込み・runExclusive の保存を含む
     */
    async function waitIdle(timeout = 15000) {
        await page.waitForFunction(
            () => (document.documentElement.dataset.busy || '0') === '0',
            { timeout, polling: 50 }
        );
    }

    /** ページをリロードし、アプリの初期化完了まで待つ */
    async function reloadPage() {
        await page.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 15000 });
        await page.waitForFunction(() => !!window.appReady, { timeout: 15000 });
        await markToast();
    }

    /** タブ切り替え（JS直接呼び出しで確実に切り替え） */
    async function switchToTab(tabName) {
        await page.evaluate((name) => {
            document.querySelectorAll('.tab-content').forEach(el => { el.hidden = true; });
            const target = document.getElementById('tab-' + name);
            if (target) target.hidden = false;
            document.querySelectorAll('#main-tab-nav button').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.tab === 'tab-' + name || btn.dataset.tab === name);
            });
        }, tabName);
        await page.evaluate((name) => {
            if (typeof switchTab === 'function') {
                switchTab(name);
            }
        }, tabName);
        await waitIdle();
    }

    /** サブタブ切り替え */
    async function switchToSubTab(parentTab, subTabName) {
        await page.evaluate((parent, sub) => {
            if (typeof switchSubTab === 'function') {
                switchSubTab(parent, sub);
            }
        }, parentTab, subTabName);
        await waitIdle();
    }

    /**
     * 印（markToast）より後に出た新しいトーストを待ち、その文言を返す。出なければ null
     * （表示中かどうかだけを見ると、前の操作のトーストが残っていても通ってしまう）
     */
    async function waitForToast(timeout = 5000) {
        try {
            await page.waitForFunction(
                (mark) => {
                    const st = window.__toastState;
                    if (!st) return false;
                    return st.id !== mark.id ? st.seq > 0 : st.seq > mark.seq;
                },
                { timeout, polling: 50 },
                toastMark
            );
            const text = await page.evaluate(() => window.__toastState.text);
            await markToast();
            return text;
        } catch (e) {
            return null;
        }
    }

    /** 自動で消える知らせ（画面の下に浮く #toast-float。success など）が消えるのを待つ。帯（#toast）は × で閉じるまで残る */
    async function waitForToastDismiss() {
        try {
            await page.waitForFunction(
                () => {
                    const toast = document.getElementById('toast-float');
                    return !toast || toast.style.display === 'none' || toast.style.display === '';
                },
                { timeout: 5000 }
            );
        } catch (e) {
            // ignore
        }
    }

    /** IndexedDB を全クリア */
    async function clearAllData() {
        await page.evaluate(async () => {
            if (typeof dbClear === 'function' && window.db) {
                await dbClear('products');
                await dbClear('stock_transactions');
                await dbClear('inventory_counts');
                await dbClear('app_settings');
            }
        });
    }

    /** サンプルデータを JS から読み込み */
    async function loadSampleDataViaJS() {
        await page.evaluate(async () => {
            const response = await fetch('sample_data.json');
            const data = await response.json();
            if (data.products) {
                for (const p of data.products) {
                    try { await dbAdd('products', p); } catch (e) { await dbUpdate('products', p); }
                }
            }
            if (data.stock_transactions) {
                for (const tx of data.stock_transactions) {
                    try { await dbAdd('stock_transactions', tx); } catch (e) { await dbUpdate('stock_transactions', tx); }
                }
            }
            if (data.inventory_counts) {
                for (const c of data.inventory_counts) {
                    try { await dbAdd('inventory_counts', c); } catch (e) { await dbUpdate('inventory_counts', c); }
                }
            }
            if (data.settings) {
                if (Array.isArray(data.settings)) {
                    for (const s of data.settings) {
                        await dbUpdate('app_settings', s);
                    }
                } else {
                    for (const [key, value] of Object.entries(data.settings)) {
                        await saveSetting(key, value);
                    }
                }
            }
        });
    }

    /** 確認ダイアログ（カスタム overlay）の OK を押す */
    async function acceptConfirmDialog() {
        try {
            await page.waitForSelector('#confirm-dialog:not([hidden])', { timeout: 3000 });
        } catch (e) {
            return; // ダイアログが表示されない場合は無視
        }
        await page.click('#confirm-ok-btn');
        await page.waitForSelector('#confirm-dialog', { hidden: true, timeout: 5000 });
        await waitIdle();
    }

    /** 確認ダイアログ（カスタム overlay）のキャンセルを押す */
    async function cancelConfirmDialog() {
        try {
            await page.waitForSelector('#confirm-dialog:not([hidden])', { timeout: 3000 });
        } catch (e) {
            return; // ダイアログが表示されない場合は無視
        }
        await page.click('#confirm-cancel-btn');
        await page.waitForSelector('#confirm-dialog', { hidden: true, timeout: 5000 });
        await waitIdle();
    }

    /** 商品フォームを開いてフィールドに入力する */
    async function fillProductForm(fields) {
        await page.waitForSelector('#product-form-overlay:not([hidden])', { timeout: 5000 });
        // 編集は商品の読み込み、新規は商品コードの採番が終わってから入れる（後から上書きされない）
        await waitIdle();

        if (fields.name) {
            await page.$eval('#product-name', el => el.value = '');
            await page.type('#product-name', fields.name);
        }
        if (fields.nameKana) {
            await page.$eval('#product-name-kana', el => el.value = '');
            await page.type('#product-name-kana', fields.nameKana);
        }
        if (fields.janCode) {
            await page.$eval('#product-jan-code', el => el.value = '');
            await page.type('#product-jan-code', fields.janCode);
        }
        if (fields.category) {
            await page.select('#product-category', fields.category);
        }
        if (fields.unit) {
            await page.$eval('#product-unit', el => el.value = '');
            await page.type('#product-unit', fields.unit);
        }
        if (fields.defaultPrice !== undefined) {
            await page.$eval('#product-default-price', el => el.value = '');
            await page.type('#product-default-price', String(fields.defaultPrice));
        }
        if (fields.costPrice !== undefined) {
            await page.$eval('#product-cost-price', el => el.value = '');
            await page.type('#product-cost-price', String(fields.costPrice));
        }
        if (fields.trackExpiry) {
            const checked = await page.$eval('#product-track-expiry', el => el.checked);
            if (!checked) await page.click('#product-track-expiry');
            await page.waitForSelector('#expiry-alert-days-group:not([hidden])', { timeout: 5000 });
        }
        if (fields.expiryAlertDays !== undefined) {
            await page.$eval('#product-expiry-alert-days', (el, v) => el.value = v, String(fields.expiryAlertDays));
        }
        if (fields.minStock !== undefined) {
            await page.$eval('#product-min-stock', el => el.value = '');
            await page.type('#product-min-stock', String(fields.minStock));
        }
        if (fields.supplier) {
            await page.$eval('#product-supplier', el => el.value = '');
            await page.type('#product-supplier', fields.supplier);
        }
        if (fields.notes) {
            await page.$eval('#product-notes', el => el.value = '');
            await page.type('#product-notes', fields.notes);
        }
    }

    /** 商品を IndexedDB に直接追加（UI を経由せず高速） */
    async function addProductDirectly(product) {
        await page.evaluate(async (p) => {
            p.id = p.id || (Date.now().toString(36) + Math.random().toString(36).substr(2, 9));
            p.createdAt = p.createdAt || new Date().toISOString();
            p.updatedAt = p.updatedAt || new Date().toISOString();
            p.isActive = p.isActive !== undefined ? p.isActive : true;
            try { await dbAdd('products', p); } catch (e) { await dbUpdate('products', p); }
        }, product);
    }

    /** 取引を IndexedDB に直接追加 */
    async function addTransactionDirectly(tx) {
        await page.evaluate(async (t) => {
            t.id = t.id || (Date.now().toString(36) + Math.random().toString(36).substr(2, 9));
            t.createdAt = t.createdAt || new Date().toISOString();
            try { await dbAdd('stock_transactions', t); } catch (e) { await dbUpdate('stock_transactions', t); }
        }, tx);
    }

    /** 条件が成り立つまで待つ（Node 側の条件。固定の待ちの代わり） */
    async function waitUntil(fn, timeout = 15000, label = '条件') {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await fn()) return;
            await sleep(100); // 見回りの間隔（条件は上の fn で見ている）
        }
        throw new Error(label + 'が ' + timeout + 'ms 以内に成り立ちませんでした');
    }

    /**
     * 設定画面の「エクスポート」ボタンで書き出し、ダウンロードされたファイルを読む
     * @returns {Promise<{file: string, data: object}>}
     */
    async function exportViaUI() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tana-e2e-dl-'));
        // 保存先の指定はこのセッションに結び付くので、セッションは閉じずに置く
        const client = await page.target().createCDPSession();
        await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
        await switchToTab('settings');
        await markToast();
        // 本物のクリックで押す（操作なしの連続ダウンロードはブラウザに止められる）
        await page.click('#export-data-btn');
        const toast = await waitForToast(15000);
        if (!toast || !/エクスポートしました/.test(toast)) throw new Error('エクスポートのトーストが出ません: ' + toast);
        const find = () => fs.readdirSync(dir).find(f => /^tana_export_.*\.json$/.test(f));
        await waitUntil(() => !!find(), 15000, 'エクスポートのファイル');
        const file = path.join(dir, find());
        return { file, data: JSON.parse(fs.readFileSync(file, 'utf-8')) };
    }

    /** 設定画面の「全データ削除」を、2段の確認（「削除」の入力つき）まで画面で行う */
    async function deleteAllViaUI() {
        await switchToTab('settings');
        await markToast();
        await page.evaluate(() => document.getElementById('delete-all-btn').click());
        await page.waitForSelector('#confirm-dialog:not([hidden])', { timeout: 5000 });
        await page.evaluate(() => document.getElementById('confirm-ok-btn').click());
        await page.waitForSelector('#confirm-delete-input', { timeout: 5000 });
        await page.$eval('#confirm-delete-input', el => { el.value = '削除'; });
        await page.evaluate(() => document.getElementById('confirm-ok-btn').click());
        const toast = await waitForToast(15000);
        if (!toast || !/全データを削除しました/.test(toast)) throw new Error('全削除のトーストが出ません: ' + toast);
    }

    /** 設定画面のファイル選択からインポートし、確認ダイアログの OK を押す。結果のトーストを返す */
    async function importViaUI(file) {
        await switchToTab('settings');
        await markToast();
        const input = await page.$('#import-file');
        await input.uploadFile(file);
        await page.waitForSelector('#confirm-dialog:not([hidden])', { timeout: 10000 });
        await page.evaluate(() => document.getElementById('confirm-ok-btn').click());
        return waitForToast(30000);
    }

    /**
     * 次に出る成功のトーストを待つ。エラーのトーストが出たら、その文言で失敗させる
     * （「何かトーストが出た」だけでは、検証エラーでも通ってしまうため）
     */
    async function waitForSuccessToast(timeout = 10000) {
        const text = await waitForToast(timeout);
        const type = await page.evaluate(() => (window.__toastState ? window.__toastState.type : ''));
        if (!text) throw new Error('トーストが ' + timeout + 'ms 以内に出ませんでした');
        if (!/\bsuccess\b/.test(type)) throw new Error('成功ではないトースト（' + type + '）: ' + text);
        return text;
    }

    /** DB内の商品数を取得 */
    async function getProductCount() {
        return await page.evaluate(async () => {
            const products = await dbGetAll('products');
            return products.filter(p => p.isActive !== false).length;
        });
    }

    /** DB内の取引数を取得 */
    async function getTransactionCount() {
        return await page.evaluate(async () => {
            const tx = await dbGetAll('stock_transactions');
            return tx.length;
        });
    }

    return {
        sleep,
        waitIdle,
        markToast,
        reloadPage,
        switchToTab,
        switchToSubTab,
        waitForToast,
        waitForToastDismiss,
        clearAllData,
        loadSampleDataViaJS,
        acceptConfirmDialog,
        cancelConfirmDialog,
        fillProductForm,
        addProductDirectly,
        addTransactionDirectly,
        getProductCount,
        getTransactionCount,
        waitForSuccessToast,
        waitUntil,
        exportViaUI,
        deleteAllViaUI,
        importViaUI
    };
}

/**
 * CSP の違反を集める。ページを開く（goto）前に呼ぶ。
 * - securitypolicyviolation: ページの中で受け、exposeFunction で Node へ送る（画面の移動・再読み込みをまたいで集める）
 * - コンソールの「Refused to …」: イベントが出ない種類の拒否も拾う
 * 戻り値の take() は、それまでに集めた違反を返して空にする。size() は今の件数（わざと起こす違反の到着を待つとき）。テストは afterEach で take() が空であることを確かめる
 * @param {import('puppeteer').Page} page
 */
async function watchCsp(page) {
    const seen = [];
    await page.exposeFunction('__tanaReportCsp', (line) => { seen.push(line); });
    await page.evaluateOnNewDocument(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
            window.__tanaReportCsp(`${location.pathname} ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile || ''}:${e.lineNumber || ''} ${e.sample || ''}`);
        });
    });
    page.on('console', (msg) => {
        if (/Refused to /.test(msg.text())) seen.push('console: ' + msg.text());
    });
    return { take: () => seen.splice(0), size: () => seen.length };
}

module.exports = { createHelpers, watchCsp };
