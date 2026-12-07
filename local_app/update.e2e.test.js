/**
 * update.e2e.test.js - 古い版を入れた端末が新しい版へ移る流れを、実際の端末と同じ形で確かめる E2E
 *
 * ほかの E2E は毎回まっさらなブラウザで動くので、「前の版の Service Worker とキャッシュが入った端末」が
 * 新しい版に移る流れを一度も通っていなかった。ここでは:
 *   - テストのコンテナの中に、Vercel と同じヘッダー（Cache-Control: public, max-age=0, must-revalidate・ETag・
 *     その版の vercel.json のヘッダー）で静的ファイルを返す配信を立て、配る版（フォルダ）を途中で替える
 *   - ブラウザはプロファイル（userDataDir）を残したまま閉じて開き直す（アプリを閉じて開き直すのと同じ）
 *   - 古い版は git の過去の版（scripts/prepare_old_versions.sh が test-fixtures/old-versions/ に取り出す）。
 *     「今の版 → 次の版」は、今の版を写して sw.js の CACHE_NAME などを変えたものを次の版として配る
 * 127.0.0.1 は安全なコンテキストなので、http のままで Service Worker が動く。
 *
 * 仕様トレーサビリティ: docs/test_specification.md（3.x アップデート）
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { watchCsp } = require('./e2e.helpers');

const isE2E = !!(process.env.E2E_APP_IP || process.env.E2E_APP_HOST);
const describeE2E = isE2E ? describe : describe.skip;

const APP_DIR = __dirname;
const OLD_ROOT = path.join(__dirname, 'test-fixtures', 'old-versions');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tana-upd-'));
/** 新旧が混ざっていないかを見るアセット（PRECACHE の主なもの） */
const ASSETS = ['/', '/index.html', '/script.js', '/style.css', '/tana.calc.js', '/version.js', '/manual.html'];
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
};

/** scripts/prepare_old_versions.sh が用意した古い版の一覧（無ければ落とす。黙って飛ばさない） */
function loadOldVersions() {
    const manifest = path.join(OLD_ROOT, 'versions.json');
    if (!fs.existsSync(manifest)) {
        throw new Error('古い版がありません。先に bash scripts/prepare_old_versions.sh を実行してください（scripts/test.sh は自動で実行します）');
    }
    return JSON.parse(fs.readFileSync(manifest, 'utf-8')).map(v => ({ ...v, dir: path.join(OLD_ROOT, v.commit) }));
}

/**
 * 今の版を写して「次の版」を作る。sw.js の CACHE_NAME・version.js を変え、主なファイルの中身も少し変える
 * （更新の後に全部が次の版になったかを、中身のハッシュで見分けられるように）
 */
function makeNextVersion() {
    const dir = path.join(TMP, 'next');
    fs.cpSync(APP_DIR, dir, { recursive: true, filter: (src) => !src.includes(`${path.sep}test-fixtures`) });
    const edit = (rel, fn) => fs.writeFileSync(path.join(dir, rel), fn(fs.readFileSync(path.join(dir, rel), 'utf-8')));
    edit('sw.js', s => s.replace(/const CACHE_NAME = '([^']*)'/, "const CACHE_NAME = '$1-next'"));
    edit('version.js', s => s.replace(/buildTime: "[^"]*"/, 'buildTime: "next-version"'));
    edit('script.js', s => s + '\n// next version\n');
    edit('style.css', s => s + '\n/* next version */\n');
    edit('index.html', s => s + '\n<!-- next version -->\n');
    edit('manual.html', s => s + '\n<!-- next version -->\n');
    return dir;
}

/** Vercel と同じ形で静的ファイルを返す配信。配る版を途中で替えられ、止めればオフラインになる */
function createVersionServer() {
    let root = null;
    let server = null;
    /** 500 を返すパス（新しい版のプリキャッシュを途中で失敗させる） */
    const failPaths = new Set();
    let port = 0;
    const sockets = new Set();
    const handler = (req, res) => {
        const url = new URL(req.url, 'http://x');
        let rel = decodeURIComponent(url.pathname);
        if (failPaths.has(rel)) {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('error');
            return;
        }
        if (rel.endsWith('/')) rel += 'index.html';
        const file = path.join(root, path.normalize(rel));
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
            return;
        }
        const body = fs.readFileSync(file);
        const etag = '"' + crypto.createHash('md5').update(body).digest('hex') + '"';
        // Vercel の静的ファイルの既定（本番 https://tana.ash.osaka の応答で 2026-12-07 に確かめた値）
        const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': 'public, max-age=0, must-revalidate', ETag: etag };
        const vercelJson = path.join(root, 'vercel.json');
        if (fs.existsSync(vercelJson)) {
            JSON.parse(fs.readFileSync(vercelJson, 'utf-8')).headers.forEach(h => h.headers.forEach(kv => { headers[kv.key] = kv.value; }));
        }
        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers);
            res.end();
            return;
        }
        res.writeHead(200, headers);
        res.end(body);
    };
    return {
        failPaths,
        serve(dir) { root = path.resolve(dir); },
        get origin() { return `http://127.0.0.1:${port}`; },
        async start() {
            server = http.createServer(handler);
            server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
            await new Promise(r => server.listen(port, '127.0.0.1', r));
            port = server.address().port;
        },
        /** 止める（つながっている接続も切る。ブラウザからはオフラインに見える） */
        async stop() {
            if (!server) return;
            sockets.forEach(s => s.destroy());
            await new Promise(r => server.close(r));
            server = null;
        },
    };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fileHash = (dir, asset) => sha(fs.readFileSync(path.join(dir, asset === '/' ? 'index.html' : asset.slice(1))));

describeE2E('アップデート（古い版→新しい版）E2E', () => {
    jest.setTimeout(180000);
    let server;
    let browser;
    let profile;
    const nextDir = isE2E ? makeNextVersion() : null;

    afterAll(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* 無視 */ } });

    beforeEach(async () => {
        server = createVersionServer();
        await server.start();
        profile = fs.mkdtempSync(path.join(TMP, 'profile-'));
        browser = null;
    });

    /** CSP の違反の集め役（タブごと）。古い版のタブも、その版の配信の CSP の下で違反が出ないこと */
    let cspWatchers = [];
    afterEach(async () => {
        const violations = cspWatchers.flatMap(w => w.take());
        cspWatchers = [];
        if (browser) await browser.close().catch(() => {});
        await server.stop();
        expect(violations).toEqual([]);
    });

    /** 同じプロファイルでブラウザを起こす（閉じて起こし直すのが「アプリを閉じて開き直す」） */
    async function launch() {
        if (browser) await browser.close();
        browser = await puppeteer.launch({
            headless: 'new', userDataDir: profile, timeout: 100000, protocolTimeout: 90000,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
        });
        return browser;
    }

    /** タブを開いてアプリの初期化まで待つ。お知らせ（notify.html）は配信に無いので出ない */
    async function openTab({ ready = true } = {}) {
        const page = await browser.newPage();
        page.setDefaultTimeout(30000);
        page.__errors = [];
        page.__navs = 0;
        page.on('pageerror', e => page.__errors.push(e.message));
        page.on('framenavigated', f => { if (f === page.mainFrame()) page.__navs++; });
        cspWatchers.push(await watchCsp(page));
        await page.evaluateOnNewDocument(() => { window.open = () => null; });
        await page.goto(server.origin + '/', { waitUntil: 'domcontentloaded' });
        if (ready) await waitReady(page);
        return page;
    }

    const waitReady = (page, timeout = 30000) => page.waitForFunction(() => window.appReady === true, { polling: 100, timeout });

    /** Service Worker が画面を握り、プリキャッシュが済むまで待つ */
    const waitInstalled = (page) => page.waitForFunction(async () => !!navigator.serviceWorker.controller
        && !!(await caches.match('/index.html')) && !!(await caches.match('/script.js')), { polling: 200 });

    const waitBanner = (page) => page.waitForFunction(() => !document.getElementById('update-banner').hidden, { polling: 100 });
    const bannerVisible = (page) => page.evaluate(() => !document.getElementById('update-banner').hidden);

    /** 更新のバナーを押し、読み込み直して初期化が終わるまで待つ */
    async function clickBanner(page) {
        const navigated = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
        await page.evaluate(() => document.getElementById('update-banner').click());
        await navigated;
        await waitReady(page);
    }

    /** 古い版の画面で商品を1件入れる（アプリの DB に直接。版によって画面が違うので） */
    const putProduct = (page) => page.evaluate(() => new Promise((resolve, reject) => {
        const r = indexedDB.open('TanaDB');
        r.onsuccess = () => {
            const tx = r.result.transaction('products', 'readwrite');
            tx.objectStore('products').put({ id: 'upg1', productCode: 'UPG-1', name: '更新前の商品', category: 'retail', unit: '個', isActive: true, minStock: 0 });
            tx.oncomplete = () => { r.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
    }));

    /** アプリの関数で DB を読む（新しい版の画面で、更新前に入れたデータが残っているか） */
    const productName = (page) => page.evaluate(async () => {
        const p = await dbGet('products', 'upg1');
        return p ? p.name : null;
    });

    /** 画面が Service Worker から受け取る主なアセットが、どの版のものか（'new' / 'old' / 'same' / 別のもの） */
    async function assetVersions(page, newDir, oldDir) {
        const got = await page.evaluate(async (assets) => {
            const out = {};
            for (const a of assets) {
                const buf = await (await fetch(a)).arrayBuffer();
                const h = await crypto.subtle.digest('SHA-256', buf);
                out[a] = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
            }
            return out;
        }, ASSETS);
        const label = {};
        for (const a of ASSETS) {
            const n = fileHash(newDir, a);
            const o = fileHash(oldDir, a);
            label[a] = got[a] === n ? (n === o ? 'same' : 'new') : (got[a] === o ? 'old' : 'other');
        }
        return label;
    }

    /** 新しい版に移りきったか: 版の表示・全アセット・キャッシュ・データ・バナー */
    async function expectFullyNew(page, newDir, oldDir) {
        const buildTime = /buildTime: "([^"]*)"/.exec(fs.readFileSync(path.join(newDir, 'version.js'), 'utf-8'))[1];
        expect(await page.evaluate(() => window.APP_INFO.buildTime)).toBe(buildTime);
        expect(await page.$eval('#app-build-time', el => el.textContent)).toBe('Build: ' + buildTime);
        const versions = await assetVersions(page, newDir, oldDir);
        expect(Object.values(versions).filter(v => v !== 'new' && v !== 'same')).toEqual([]);
        expect(Object.values(versions)).toContain('new');
        const cacheName = /const CACHE_NAME = '([^']*)'/.exec(fs.readFileSync(path.join(newDir, 'sw.js'), 'utf-8'))[1];
        expect(await page.evaluate(() => caches.keys())).toEqual([cacheName]);
        expect(await productName(page)).toBe('更新前の商品');
        expect(await bannerVisible(page)).toBe(false);
    }

    /**
     * 再読み込みが繰り返されていないこと（固定の待ち: 「何も起きないこと」を確かめるため、
     * 更新の後の 1.5 秒の間に画面の移動が起きないことを見る）
     */
    async function expectNoMoreNavigation(page) {
        const before = page.__navs;
        await new Promise(r => setTimeout(r, 1500));
        expect(page.__navs).toBe(before);
    }

    /** 古い版を入れる: 配って開き、SW とキャッシュが入ったらデータを1件入れる */
    async function installVersion(dir) {
        server.serve(dir);
        await launch();
        const page = await openTab();
        await waitInstalled(page);
        await putProduct(page);
        return page;
    }

    const oldVersions = isE2E ? loadOldVersions() : [];

    test('UPD-000: 古い版が3つ以上用意されている（1つ前・2つ前・長く配信した版）', () => {
        expect(oldVersions.length).toBeGreaterThanOrEqual(3);
        oldVersions.forEach(v => expect(fs.existsSync(path.join(v.dir, 'sw.js'))).toBe(true));
    });

    describe.each(isE2E ? loadOldVersions().map(v => [v.commit, v]) : [['-', null]])('古い版 %s から', (commit, v) => {
        test('UPD-001: アプリを開き直すとバナーが出て、押すと全ファイルが新しい版になり、データは残り、もう一度開いてもバナーは出ない', async () => {
            await installVersion(v.dir);
            await browser.close();
            browser = null;
            server.serve(APP_DIR);
            await launch();
            const page = await openTab();
            // 開き直した直後は古い版のまま（古い SW のキャッシュから出る）。裏で新しい版が入るとバナーが出る
            await waitBanner(page);
            await clickBanner(page);
            await expectFullyNew(page, APP_DIR, v.dir);
            await expectNoMoreNavigation(page);
            // アプリを閉じて開き直しても、新しい版のままでバナーは出ない
            await launch();
            const again = await openTab();
            await expectFullyNew(again, APP_DIR, v.dir);
            expect([...page.__errors, ...again.__errors]).toEqual([]);
        });

        test('UPD-002: 開いたままの画面で「アップデートを確認」を押すとバナーが出て、押すと新しい版になる', async () => {
            const page = await installVersion(v.dir);
            server.serve(APP_DIR);
            await page.evaluate(() => document.querySelector('#main-tab-nav button[data-tab="settings"]').click());
            await page.evaluate(() => document.getElementById('check-update-btn').click());
            await waitBanner(page);
            await clickBanner(page);
            await expectFullyNew(page, APP_DIR, v.dir);
            await expectNoMoreNavigation(page);
            expect(page.__errors).toEqual([]);
        });

        test('UPD-003: オフラインで開き直しても古い版で動き、確認は失敗を知らせ、つながったら新しい版へ移れる', async () => {
            await installVersion(v.dir);
            await browser.close();
            browser = null;
            await server.stop();
            await launch();
            const page = await openTab();
            expect(await productName(page)).toBe('更新前の商品');
            await page.evaluate(() => document.querySelector('#main-tab-nav button[data-tab="settings"]').click());
            await page.evaluate(() => { document.getElementById('toast-text').textContent = ''; document.getElementById('check-update-btn').click(); });
            await page.waitForFunction(() => document.getElementById('toast-text').textContent !== '', { polling: 100 });
            expect(await page.$eval('#toast-text', el => el.textContent)).toBe('更新の確認に失敗しました');
            expect(await bannerVisible(page)).toBe(false);
            server.serve(APP_DIR);
            await server.start();
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitReady(page);
            await waitBanner(page);
            await clickBanner(page);
            await expectFullyNew(page, APP_DIR, v.dir);
        });
    });

    test('UPD-004: 2つのタブで開いていて片方で更新すると、もう片方はバナーが出たままで、押せば新しい版になる（1つ前の版から）', async () => {
        const v = oldVersions[0];
        const a = await installVersion(v.dir);
        const b = await openTab();
        server.serve(APP_DIR);
        await a.reload({ waitUntil: 'domcontentloaded' });
        await waitReady(a);
        await waitBanner(a);
        await waitBanner(b);
        await clickBanner(a);
        await expectFullyNew(a, APP_DIR, v.dir);
        // B は古い画面のまま。バナーは出たままで、押せば読み込み直して新しい版になる
        expect(await bannerVisible(b)).toBe(true);
        await clickBanner(b);
        await expectFullyNew(b, APP_DIR, v.dir);
        await expectNoMoreNavigation(a);
        await expectNoMoreNavigation(b);
    });

    test('UPD-005: DB の版が上がる更新（v1→v2）で別のタブが古い版を開いていると、更新したタブは待つ理由を出し、別のタブを更新すれば自動で開く', async () => {
        const v = oldVersions.find(x => /indexedDB\.open\('TanaDB', 1\)/.test(fs.readFileSync(path.join(x.dir, 'script.js'), 'utf-8')));
        expect(v).toBeTruthy();
        const a = await installVersion(v.dir);
        const b = await openTab();
        server.serve(APP_DIR);
        await a.reload({ waitUntil: 'domcontentloaded' });
        await waitReady(a);
        await waitBanner(a);
        await waitBanner(b);
        // A で更新する。B の古い版が DB を v1 で開いたままなので、A の v2 への版上げは待たされる
        const navigated = a.waitForNavigation({ waitUntil: 'domcontentloaded' });
        await a.evaluate(() => document.getElementById('update-banner').click());
        await navigated;
        await a.waitForFunction(() => /別のタブ/.test(document.getElementById('toast-text').textContent), { polling: 100 });
        expect(await a.$eval('#toast-text', el => el.textContent)).toBe(
            '別のタブで古い版が開いています。そのタブを閉じるか、そのタブの「新しいバージョンが利用可能です」を押すと、ここは自動で開きます');
        expect(await a.evaluate(() => window.appReady === true)).toBe(false);
        // B のバナーを押す（B が読み込み直して古い接続が閉じる）と、A は読み込み直さずに開く
        await clickBanner(b);
        await waitReady(a);
        await expectFullyNew(a, APP_DIR, v.dir);
        await expectFullyNew(b, APP_DIR, v.dir);
        // 待たされていた間の案内は、開けたら消える
        expect(await a.evaluate(() => getComputedStyle(document.getElementById('toast')).display === 'none'
            || !/別のタブ/.test(document.getElementById('toast-text').textContent))).toBe(true);
    });

    // ---- 今の版 → 次の版（今の版のコードが、次の更新でどう動くか） ----

    test('UPD-010: 開いたままの画面に戻る（visibilitychange で表示）と更新を確かめ、バナーが出る', async () => {
        const page = await installVersion(APP_DIR);
        server.serve(nextDir);
        // 画面を裏へ回して戻す（ホーム画面から PWA に戻る・別のタブから戻るのと同じ）
        await page.evaluate(() => {
            const set = (state) => {
                Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
                Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
                document.dispatchEvent(new Event('visibilitychange'));
            };
            set('hidden');
            set('visible');
        });
        await waitBanner(page);
        await clickBanner(page);
        await expectFullyNew(page, nextDir, APP_DIR);
        await expectNoMoreNavigation(page);
    });

    test('UPD-011: 「アップデートを確認」は確認が終わるまで押せず、更新があればバナーを出し、無ければ「最新バージョンです」と知らせる（確認が終わらないままにならない）', async () => {
        const page = await installVersion(APP_DIR);
        await page.evaluate(() => document.querySelector('#main-tab-nav button[data-tab="settings"]').click());
        const waitIdle = () => page.waitForFunction(() => (document.documentElement.dataset.busy || '0') === '0', { polling: 50 });
        /** 押して、確認が終わる（data-busy が 0 に戻り、ボタンがまた押せる）まで待つ。押した直後は押せないこと */
        const check = async () => {
            await waitIdle();
            const disabledWhileChecking = await page.evaluate(() => {
                document.getElementById('toast-text').textContent = '';
                const btn = document.getElementById('check-update-btn');
                btn.click();
                return btn.disabled;
            });
            expect(disabledWhileChecking).toBe(true);
            await waitIdle();
            expect(await page.$eval('#check-update-btn', el => el.disabled)).toBe(false);
            return page.$eval('#toast-text', el => el.textContent);
        };
        expect(await check()).toBe('最新バージョンです');
        expect(await bannerVisible(page)).toBe(false);
        server.serve(nextDir);
        // 更新があれば、トーストではなくバナーで知らせる（トーストは上端でバナーに重なるので出さない）
        expect(await check()).toBe('');
        expect(await bannerVisible(page)).toBe(true);
        // もう一度押しても同じ（待っている新しい版がある）
        expect(await check()).toBe('');
        expect(await bannerVisible(page)).toBe(true);
        await clickBanner(page);
        await expectFullyNew(page, nextDir, APP_DIR);
    });

    test('UPD-013: 新しい版が入りきらない（プリキャッシュの取得に失敗する）と「更新の確認に失敗しました」と知らせ、直れば次の確認で入る', async () => {
        const page = await installVersion(APP_DIR);
        await page.evaluate(() => document.querySelector('#main-tab-nav button[data-tab="settings"]').click());
        const waitIdle = () => page.waitForFunction(() => (document.documentElement.dataset.busy || '0') === '0', { polling: 50 });
        const check = async () => {
            await waitIdle();
            await page.evaluate(() => { document.getElementById('toast-text').textContent = ''; document.getElementById('check-update-btn').click(); });
            await waitIdle();
            expect(await page.$eval('#check-update-btn', el => el.disabled)).toBe(false);
            return page.$eval('#toast-text', el => el.textContent);
        };
        // sw.js は取れるが、プリキャッシュの1つが取れない → 新しい版は入りきらずに捨てられる（redundant）
        server.serve(nextDir);
        server.failPaths.add('/tana.calc.js');
        expect(await check()).toBe('更新の確認に失敗しました');
        expect(await bannerVisible(page)).toBe(false);
        // 配信が直れば、もう一度の確認で入る
        server.failPaths.clear();
        expect(await check()).toBe('');
        expect(await bannerVisible(page)).toBe(true);
        await clickBanner(page);
        await expectFullyNew(page, nextDir, APP_DIR);
    });

    test('UPD-012: 今の版から次の版へ: 開き直す・2つのタブでも、全ファイルが次の版になりデータが残る', async () => {
        await installVersion(APP_DIR);
        await browser.close();
        browser = null;
        server.serve(nextDir);
        await launch();
        const a = await openTab();
        const b = await openTab();
        await waitBanner(a);
        await waitBanner(b);
        await clickBanner(a);
        await expectFullyNew(a, nextDir, APP_DIR);
        await clickBanner(b);
        await expectFullyNew(b, nextDir, APP_DIR);
        await expectNoMoreNavigation(a);
        await expectNoMoreNavigation(b);
        expect([...a.__errors, ...b.__errors]).toEqual([]);
    });
});
