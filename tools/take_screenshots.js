#!/usr/bin/env node
/**
 * take_screenshots.js - ユーザーマニュアル・紹介ページ・活用事例用の画面写真（docs/images/*.png）を撮り直す
 *
 * 使い方:
 *   bash scripts/build.sh                      # アプリを http://localhost:8088 で起動
 *   PUPPETEER_SKIP_DOWNLOAD=1 npm ci           # 初回のみ（ブラウザは手元の Chrome を使う）
 *   node tools/take_screenshots.js             # docs/images/*.png を上書き
 *   bash scripts/build-docs.sh                 # local_app/docs-images と manual.html などに反映
 *
 * 環境変数:
 *   TANA_URL    撮影対象（既定 http://localhost:${TANA_PORT:-8088}）
 *   CHROME_BIN  ブラウザ（既定は chromium-browser / chromium / google-chrome / google-chrome-stable を順に探す）
 *   ONLY        撮るファイル名の頭をカンマ区切りで限定（例: ONLY=01,uc5）
 *
 * 日本語フォントが入った環境で動かすこと（テスト用コンテナは文字の形が手元と違う）。
 * ブラウザは毎回新しいプロファイルで開くので、手元のブラウザのデータには触れない。
 * データは初回起動時に自動で読み込まれるサンプルデータ（local_app/sample_data.json）を使う。
 */

'use strict';

const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const BASE_URL = process.env.TANA_URL || `http://localhost:${process.env.TANA_PORT || 8088}`;
const OUTPUT_DIR = path.join(__dirname, '..', 'docs', 'images');
const SAMPLE_DATA_PATH = path.join(__dirname, '..', 'local_app', 'sample_data.json');
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);

// これまでの写真と同じ大きさ（PC 1030x996・スマホ 375x812）
const DESKTOP = { width: 1030, height: 996, deviceScaleFactor: 1 };
const MOBILE = { width: 375, height: 812, deviceScaleFactor: 1 };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function findBrowser() {
    const explicit = (process.env.CHROME_BIN || '').trim();
    const candidates = explicit
        ? [explicit]
        : ['chromium-browser', 'chromium', 'google-chrome', 'google-chrome-stable'];
    for (const name of candidates) {
        try {
            return execFileSync('which', [name], { encoding: 'utf-8' }).trim();
        } catch (e) { /* 次の候補へ */ }
    }
    throw new Error(`ブラウザが見つかりません（${candidates.join(' / ')}）。CHROME_BIN で指定してください`);
}

const wanted = (name) => ONLY.length === 0 || ONLY.some(prefix => name.startsWith(prefix));

/** 写真に重なる画面（フォーム・確認・テンキーなど）が開いたままになっていないか確かめる */
async function assertNoOverlay(page, allow = []) {
    const open = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('.overlay:not([hidden])')].map(o => o.id);
        const confirm = document.getElementById('confirm-dialog');
        if (confirm && !confirm.hidden) ids.push('confirm-dialog');
        const banner = document.getElementById('update-banner');
        if (banner && !banner.hidden && getComputedStyle(banner).display !== 'none') ids.push('update-banner');
        return ids;
    });
    const unexpected = open.filter(id => !allow.includes(id));
    if (unexpected.length > 0) throw new Error('重なった画面が開いたまま: ' + unexpected.join(', '));
}

/** 撮る。names に複数渡すと同じ画面を別の名前でも保存する（活用事例で同じ画面を使っている写真） */
async function shot(page, names, opts = {}) {
    const targets = names.filter(wanted);
    if (targets.length === 0) return;
    await sleep(400);
    await assertNoOverlay(page, opts.overlay ? [opts.overlay] : []);
    await hideToast(page);
    const zoom = await page.evaluate(() => window.devicePixelRatio);
    if (zoom !== 1) throw new Error(`画面が拡大されています（devicePixelRatio=${zoom}）`);
    for (const name of targets) {
        await page.screenshot({ path: path.join(OUTPUT_DIR, `${name}.png`), fullPage: false });
        console.log(`  ${name}.png`);
    }
}

/**
 * 撮影の邪魔になる一時表示（トースト・お知らせ）を消す。
 * 初回起動の「サンプルデータを読み込みました」は出ている間、画面の中身を下へずらすので、タブを押す前にも消す
 * （ONLY で前の写真を飛ばすと、shot() を通らないまま押すことになる。BUG-031）
 */
async function hideToast(page) {
    await page.evaluate(() => {
        // 帯（info・error・お知らせ）と、画面の下に浮く成功の知らせ
        for (const id of ['toast', 'toast-float']) {
            const toast = document.getElementById(id);
            if (toast) toast.style.display = 'none';
        }
    });
}

async function switchTab(page, tabName) {
    await hideToast(page);
    await page.click(`button.tab-btn[data-tab="${tabName}"]`);
    await page.waitForSelector(`#tab-${tabName}:not([hidden])`, { timeout: 5000 });
    await sleep(500);
    await page.evaluate(() => window.scrollTo(0, 0));
}

async function switchSubTab(page, subtabName) {
    await hideToast(page);
    await page.click(`button.sub-tab-btn[data-subtab="${subtabName}"]`);
    await page.waitForSelector(`#subtab-${subtabName}:not([hidden])`, { timeout: 5000 });
    await sleep(500);
}

async function setValue(page, selector, value) {
    await page.evaluate((sel, v) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error('要素がありません: ' + sel);
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
}

/** 初回起動の自動読み込みを待つ。読み込まれなければサンプルデータを直接入れる */
async function ensureSampleData(page) {
    for (let i = 0; i < 20; i++) {
        const count = await page.evaluate(async () => (await dbGetAll('products')).length);
        if (count > 0) return;
        await sleep(250);
    }
    const sampleData = JSON.parse(fs.readFileSync(SAMPLE_DATA_PATH, 'utf-8'));
    await page.evaluate(async (data) => {
        const stores = ['products', 'stock_transactions', 'inventory_counts'];
        for (const store of stores) {
            for (const row of (data[store] || [])) {
                try { await dbAdd(store, row); } catch (_) { await dbUpdate(store, row); }
            }
        }
        for (const s of (data.settings || [])) await dbUpdate('app_settings', s);
    }, sampleData);
    await page.reload({ waitUntil: 'networkidle2' });
    await sleep(800);
}

async function main() {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tana-shots-'));
    const browser = await puppeteer.launch({
        headless: 'new',
        executablePath: findBrowser(),
        userDataDir: profile,
        args: ['--no-sandbox', '--disable-gpu', '--lang=ja-JP'],
        defaultViewport: DESKTOP
    });

    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        console.log(`撮影: ${BASE_URL} → ${OUTPUT_DIR}`);

        await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('#main-tab-nav', { timeout: 10000 });
        await ensureSampleData(page);
        await switchTab(page, 'dashboard');

        // ---- ダッシュボード ----
        await shot(page, ['01_dashboard', '05_dashboard_alerts', 'uc2_dashboard', 'uc3_dashboard_alert']);

        // ---- 商品 ----
        await switchTab(page, 'products');
        await shot(page, ['02_products']);

        await page.click('#add-product-btn');
        await page.waitForSelector('#product-form-overlay:not([hidden])', { timeout: 5000 });
        await sleep(300);
        await shot(page, ['07_product_form', 'uc1_product_form'], { overlay: 'product-form-overlay' });
        await page.click('#product-form-overlay .overlay-close-btn');
        await page.waitForSelector('#product-form-overlay[hidden]', { timeout: 5000 });
        await sleep(300);

        await setValue(page, '#product-search', '鍼');
        await sleep(500);
        await shot(page, ['uc8_product_search']);
        await setValue(page, '#product-search', '');

        // ---- 入出庫（入庫フォームに入力した状態。保存はしない） ----
        await switchTab(page, 'transactions');
        await switchSubTab(page, 'receive');
        await page.evaluate(() => {
            const sel = document.getElementById('receive-product');
            const opt = [...sel.options].find(o => o.textContent.includes('P-0001'));
            if (!opt) throw new Error('入庫フォームに P-0001 がありません');
            sel.value = opt.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await sleep(300);
        await setValue(page, '#receive-quantity', '200');
        await setValue(page, '#receive-lot-number', 'LOT-2026A');
        await setValue(page, '#receive-expiry-date', '2027-12-31');
        await setValue(page, '#receive-notes', '初回発注分');
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        await shot(page, ['03_transactions', 'uc2_receive_form']);

        // ---- レポート ----
        await switchTab(page, 'reports');
        await switchSubTab(page, 'report-stock');
        await shot(page, ['08_reports', 'uc6_stock_report']);
        await switchSubTab(page, 'report-history');
        await shot(page, ['uc6_history_report']);
        await switchSubTab(page, 'report-expiry');
        await shot(page, ['uc4_expiry_report']);
        await switchSubTab(page, 'report-stock');

        // ---- 設定 ----
        await switchTab(page, 'settings');
        await shot(page, ['09_settings', 'uc1_settings']);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await sleep(300);
        await shot(page, ['uc7_data_management']);

        // ---- 棚卸（最後に。使い捨てのプロファイルに棚卸中のデータが残る） ----
        await switchTab(page, 'inventory');
        if (await page.$('#start-count-btn:not([hidden])') && await page.evaluate(() => {
            const b = document.getElementById('start-count-btn');
            return !!(b.offsetWidth || b.offsetHeight);
        })) {
            await page.click('#start-count-btn');
            await page.waitForSelector('#active-count-section:not([hidden])', { timeout: 5000 });
            await sleep(500);
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot(page, ['04_inventory', 'uc5_inventory_count']);

        if (wanted('uc5_numpad')) {
            await page.evaluate(() => {
                const item = [...document.querySelectorAll('.count-item')]
                    .find(el => el.textContent.includes('セイリン鍼 J-15'));
                if (!item) throw new Error('棚卸の一覧に「セイリン鍼 J-15」がありません');
                item.click();
            });
            await page.waitForSelector('#numpad-overlay:not([hidden])', { timeout: 5000 });
            for (const key of ['2', '4', '5']) {
                await page.click(`#numpad-overlay [data-numpad="${key}"]`);
            }
            await shot(page, ['uc5_numpad'], { overlay: 'numpad-overlay' });
            await page.keyboard.press('Escape');
        }

        // ---- スマホ ----
        await page.setViewport(MOBILE);
        await page.evaluate(() => {
            const overlay = document.getElementById('numpad-overlay');
            if (overlay) overlay.hidden = true;
        });
        await switchTab(page, 'dashboard');
        await shot(page, ['06_mobile']);

        if (errors.length > 0) {
            throw new Error('撮影中にページでエラー: ' + errors.join(' / '));
        }
        console.log('完了');
    } finally {
        await browser.close();
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error('スクリーンショット撮影に失敗しました:', err.message || err);
    process.exit(1);
});
