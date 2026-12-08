#!/usr/bin/env node
/**
 * visual_snapshots.js - 主要な画面（各タブ・サブタブ・各モーダル・印刷・配信する HTML）を同じ幅で撮る。
 * 見た目を変えないはずの書き換え（例: CSP のためのインラインスタイルの移し替え）の前後で撮り、
 * tools/visual_diff.js で画素の差を比べる。
 *
 * 使い方（テスト用コンテナの中で。E2E と同じ配信 tana-app を撮る）:
 *   docker compose run --rm tana-test node tools/visual_snapshots.js /app/local_app/test-results/before
 *   （書き換え）
 *   docker compose run --rm tana-test node tools/visual_snapshots.js /app/local_app/test-results/after
 *   docker compose run --rm tana-test node tools/visual_diff.js /app/local_app/test-results/before /app/local_app/test-results/after
 *
 * ONLY=名前,… で撮る画面を絞れる（例 ONLY=tab-settings,/manual.html）。
 * 幅は 375 と 1280。データは初回起動のサンプル（local_app/sample_data.json）。お知らせ（notify.html）は止める。
 * 撮影中に CSP の違反（securitypolicyviolation）が出たら一覧を出して失敗で終わる。
 */
'use strict';

const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const BASE_URL = process.env.TANA_URL || `http://${process.env.E2E_APP_IP || 'tana-app'}`;
const OUT = process.argv[2];
const WIDTHS = [375, 1280];
/** 撮る画面を名前で絞る（例 ONLY=tab-settings,/manual.html）。既定は全部 */
const ONLY = (process.env.ONLY || '').split(',').map(x => x.trim()).filter(Boolean);
if (!OUT) {
    console.error('使い方: node tools/visual_snapshots.js <出力フォルダ>');
    process.exit(2);
}

const idle = (page) => page.waitForFunction(() => (document.documentElement.dataset.busy || '0') === '0', { polling: 50, timeout: 20000 });
const clickTab = async (page, tab) => {
    await page.evaluate(t => document.querySelector(`#main-tab-nav button[data-tab="${t}"]`).click(), tab);
    await idle(page);
};
const clickSub = async (page, tab, sub) => {
    await page.evaluate((t, s) => document.querySelector(`#tab-${t} .sub-tab-nav button[data-subtab="${s}"]`).click(), tab, sub);
    await idle(page);
};
const click = (page, sel) => page.evaluate(s => document.querySelector(s).click(), sel);
const closeOverlays = (page) => page.evaluate(() => {
    document.querySelectorAll('.overlay').forEach(o => { o.hidden = true; });
});
/** トーストを消す（出る時刻が撮影ごとに違うので、写さない） */
const hideToast = (page) => page.evaluate(() => {
    for (const id of ['toast', 'toast-float']) { const t = document.getElementById(id); if (t) t.style.display = 'none'; }
});

/** 撮る画面。名前 → 開く手順。どれも「アプリを開いてダッシュボードにいる」状態から始める */
const APP_SCREENS = {
    'tab-dashboard': async () => {},
    'tab-products': async (p) => clickTab(p, 'products'),
    'tab-transactions-receive': async (p) => { await clickTab(p, 'transactions'); await clickSub(p, 'transactions', 'receive'); },
    'tab-transactions-use': async (p) => { await clickTab(p, 'transactions'); await clickSub(p, 'transactions', 'use'); },
    'tab-transactions-sell': async (p) => { await clickTab(p, 'transactions'); await clickSub(p, 'transactions', 'sell'); },
    'tab-transactions-history': async (p) => { await clickTab(p, 'transactions'); await clickSub(p, 'transactions', 'history'); },
    'tab-inventory': async (p) => clickTab(p, 'inventory'),
    'tab-reports-stock': async (p) => { await clickTab(p, 'reports'); await clickSub(p, 'reports', 'report-stock'); },
    'tab-reports-history': async (p) => { await clickTab(p, 'reports'); await clickSub(p, 'reports', 'report-history'); },
    'tab-reports-expiry': async (p) => { await clickTab(p, 'reports'); await clickSub(p, 'reports', 'report-expiry'); },
    'tab-reports-variance': async (p) => { await clickTab(p, 'reports'); await clickSub(p, 'reports', 'report-variance'); },
    'tab-settings': async (p) => clickTab(p, 'settings'),
    'modal-product-detail': async (p) => {
        await clickTab(p, 'products');
        await click(p, '.product-card');
        await idle(p);
    },
    'modal-product-form-new': async (p) => {
        await clickTab(p, 'products');
        await click(p, '#add-product-btn');
        await idle(p);
    },
    'modal-product-form-edit': async (p) => {
        await clickTab(p, 'products');
        await click(p, '.product-card');
        await idle(p);
        await click(p, '#product-detail-edit-btn');
        await idle(p);
    },
    'modal-count-history-detail': async (p) => {
        await clickTab(p, 'inventory');
        await click(p, '.count-history-item');
        await idle(p);
    },
    'inventory-active-count': async (p) => {
        await clickTab(p, 'inventory');
        await click(p, '#start-count-btn');
        await idle(p);
        await p.waitForSelector('#active-count-section .count-item');
    },
    'modal-numpad': async (p) => {
        await clickTab(p, 'inventory');
        await click(p, '#start-count-btn');
        await idle(p);
        await p.waitForSelector('#active-count-section .count-item');
        await click(p, '#active-count-section .count-item');
        await idle(p);
    },
    'inventory-count-progress': async (p) => {
        // 1品目を数えて、進み具合の棒に幅が付いた状態（幅は CSSOM で入れる）
        await clickTab(p, 'inventory');
        await click(p, '#start-count-btn');
        await idle(p);
        await p.waitForSelector('#active-count-section .count-item');
        await click(p, '#active-count-section .count-item');
        await idle(p);
        await click(p, '.numpad-btn[data-numpad="5"]');
        await click(p, '#numpad-confirm-btn');
        await idle(p);
    },
    'modal-confirm-delete': async (p) => {
        await clickTab(p, 'products');
        await click(p, '.product-card');
        await idle(p);
        await click(p, '#product-detail-delete-btn');
        await p.waitForFunction(() => !document.getElementById('confirm-dialog').hidden);
    },
    'banner-update': async (p) => p.evaluate(() => showUpdateBanner()),
    'toast-success': async (p) => p.evaluate(() => {
        showToast('保存しました', 'success');
        clearTimeout(window._toastTimer);
    }),
    'print-dashboard': async (p) => { await p.emulateMediaType('print'); },
    'print-reports-stock': async (p) => {
        await clickTab(p, 'reports');
        await clickSub(p, 'reports', 'report-stock');
        await p.emulateMediaType('print');
    },
};
const STATIC_PAGES = ['/manual.html', '/promotion.html', '/usecases_showcase.html', '/notify.html'];

/**
 * 動きのある部分（カーソルの点滅・トランジション）を止める。<style> を差し込むと CSP の style-src 'self' で
 * 止まる（違反にもなる）ので、構築したスタイルシート（adoptedStyleSheets）で入れる
 */
const freezeMotion = (page) => page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
});

/**
 * 幅は画面の幅に固定し、高さは文書の高さまで撮る（fullPage は横にはみ出した表の幅まで広げ、
 * 撮るたびに幅が変わることがあるので使わない）
 */
async function shoot(page, file) {
    const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, window.innerHeight));
    const width = page.viewport().width;
    await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height }, captureBeyondViewport: true });
}

async function openApp(browser, width) {
    const context = await browser.createIncognitoBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on('request', r => (new URL(r.url()).pathname === '/notify.html' ? r.abort() : r.continue()));
    await page.evaluateOnNewDocument(() => {
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${location.pathname} ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`));
        window.open = () => null;
    });
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => window.appReady === true, { polling: 100 });
    await idle(page);
    return { context, page };
}

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await puppeteer.launch({
        headless: 'new',
        // E2E と同じく、http の配信を安全なコンテキストとして扱う（無いと https への昇格で読み込みが止まる）
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', `--unsafely-treat-insecure-origin-as-secure=${BASE_URL}`],
    });
    const violations = [];
    const consoleRefused = [];
    try {
        for (const width of WIDTHS) {
            for (const [name, open] of Object.entries(APP_SCREENS).filter(([n]) => ONLY.length === 0 || ONLY.includes(n))) {
                const { context, page } = await openApp(browser, width);
                page.on('console', m => { if (/Refused/.test(m.text())) consoleRefused.push(`${name}@${width}: ${m.text()}`); });
                await open(page);
                if (name !== 'toast-success') await hideToast(page);
                await freezeMotion(page);
                await shoot(page, path.join(OUT, `${name}@${width}.png`));
                violations.push(...(await page.evaluate(() => window.__csp)).map(v => `${name}@${width}: ${v}`));
                await context.close();
            }
            for (const pagePath of STATIC_PAGES.filter(p => ONLY.length === 0 || ONLY.includes(p))) {
                const context = await browser.createIncognitoBrowserContext();
                const page = await context.newPage();
                page.on('console', m => { if (/Refused/.test(m.text())) consoleRefused.push(`${pagePath}@${width}: ${m.text()}`); });
                await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
                await page.evaluateOnNewDocument(() => {
                    window.__csp = [];
                    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
                });
                await page.goto(BASE_URL + pagePath, { waitUntil: 'networkidle0' });
                const name = pagePath.replace(/^\//, '').replace('.html', '');
                await shoot(page, path.join(OUT, `page-${name}@${width}.png`));
                violations.push(...(await page.evaluate(() => window.__csp)).map(v => `${pagePath}@${width}: ${v}`));
                await context.close();
            }
        }
    } finally {
        await browser.close();
    }
    const files = fs.readdirSync(OUT).filter(f => f.endsWith('.png'));
    console.log(`${files.length} 枚を ${OUT} に撮りました`);
    if (violations.length || consoleRefused.length) {
        console.log('CSP の違反:\n' + [...violations, ...consoleRefused].join('\n'));
        process.exit(1);
    }
})().catch(e => { console.error(e); process.exit(1); });
