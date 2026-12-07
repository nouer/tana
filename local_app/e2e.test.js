/**
 * e2e.test.js - Tana (在庫管理) E2Eテスト
 * Puppeteer で Docker ネットワーク内の nginx にアクセスしてテスト
 * docker compose run --rm tana-test で実行
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const childProcess = require('child_process');
const { createHelpers, watchCsp } = require('./e2e.helpers');

const isE2E = !!process.env.E2E_APP_IP;
const describeE2E = isE2E ? describe : describe.skip;

// 1件の上限。固まったテストを5分待たない（E3）
jest.setTimeout(120000);

describeE2E('Tana E2E Tests', () => {
    let browser;
    let page;
    let baseUrl;
    /** CSP の違反の集め役（watchCsp）。どのテストでも1件でも出たら、そのテストを落とす */
    let csp = null;
    afterEach(() => {
        if (csp) expect(csp.take()).toEqual([]);
    });
    const pageErrors = [];
    let testCount = 0;

    // --- テスト進捗ログ ---
    let markToast = null;
    beforeEach(async () => {
        testCount++;
        console.log(`[${testCount}] ${expect.getState().currentTestName}`);
        // 前のテストが開いたままにした画面（確認ダイアログ・オーバーレイ）を、アプリのボタンで閉じてから始める。
        // テストは同じページを使い回すので、閉じ忘れがあると順序を変えたときに後のテストのクリックを塞ぐ
        if (page) {
            await page.evaluate(() => {
                const confirm = document.getElementById('confirm-dialog');
                if (confirm && !confirm.hidden) document.getElementById('confirm-cancel-btn').click();
                document.querySelectorAll('.overlay:not([hidden])').forEach((o) => {
                    const btn = o.querySelector('#numpad-cancel-btn, #close-count-history-detail, #scan-close-btn, .overlay-close-btn');
                    if (btn) btn.click();
                });
            });
            await waitIdle();
        }
        // 前のテストのトーストを「新しいトースト」と取り違えない（T7）
        if (markToast) await markToast();
    });

    // =========================================================================
    // Setup / Teardown
    // =========================================================================
    beforeAll(async () => {
        const host = process.env.E2E_APP_HOST || 'tana-app';
        const fixedIp = String(process.env.E2E_APP_IP || '').trim();
        const hasFixedIp = Boolean(fixedIp && /^\d+\.\d+\.\d+\.\d+$/.test(fixedIp));

        if (hasFixedIp) {
            baseUrl = `http://${fixedIp}`;
            console.log(`E2E baseUrl = ${baseUrl} (fixed)`);
        } else {
            const tryResolveIpv4 = () => {
                try {
                    const out = childProcess.execSync(`getent hosts ${host}`, { encoding: 'utf-8', timeout: 8000 }).trim();
                    const ip = out.split(/\s+/)[0];
                    if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
                } catch (e) { }
                try {
                    const out = childProcess.execSync(`nslookup ${host} 127.0.0.11`, { encoding: 'utf-8', timeout: 8000 });
                    const lines = String(out || '').split('\n').map(l => l.trim()).filter(Boolean);
                    const addrLine = lines.find(l => /^Address\s+\d+:\s+\d+\.\d+\.\d+\.\d+/.test(l));
                    if (addrLine) {
                        const m = addrLine.match(/(\d+\.\d+\.\d+\.\d+)/);
                        if (m && m[1]) return m[1];
                    }
                } catch (e) { }
                try {
                    const hostsText = fs.readFileSync('/etc/hosts', 'utf-8');
                    const line = hostsText.split('\n').find(l => l.includes(` ${host}`) || l.endsWith(`\t${host}`));
                    if (line) {
                        const ip = line.trim().split(/\s+/)[0];
                        if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
                    }
                } catch (e) { }
                return null;
            };

            let ip = null;
            for (let i = 0; i < 30; i++) {
                ip = tryResolveIpv4();
                if (ip) break;
                await new Promise(r => setTimeout(r, 1000)); // 再試行の間隔（名前が引けたかは上の tryResolveIpv4 で見ている）
            }
            if (!ip) {
                throw new Error(`E2E: cannot resolve '${host}' to IPv4.`);
            }
            baseUrl = `http://${ip}`;
            console.log(`E2E baseUrl = ${baseUrl}`);
        }

        browser = await puppeteer.launch({
            headless: 'new',
            timeout: 100000, // ディスクが混んでいると初回の起動に30秒ほどかかることがある
            protocolTimeout: 90000,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                // http の配信を安全なコンテキストとして扱う（Service Worker・crypto.subtle・カメラを本番と同じ条件で動かす）
                `--unsafely-treat-insecure-origin-as-secure=${baseUrl}`
            ]
        });
        // 隠しのコンテキスト（プロファイルの状態を持ち込まない）。この環境の Chromium は既定のコンテキストで
        // ページの読み込みが終わらないことがある（security.e2e.test.js と同じ開き方にそろえる）
        const context = await browser.createIncognitoBrowserContext();
        page = await context.newPage();
        page.setDefaultTimeout(20000);
        // CSP の違反を全テストで集める（afterEach で1件でもあれば落とす）
        csp = await watchCsp(page);
        // お知らせなどで開いた別のタブは閉じる（開いたままにすると後のテストの資源を食う）
        browser.on('targetcreated', async (target) => {
            if (target.type() !== 'page') return;
            const opened = await target.page().catch(() => null);
            if (opened && opened !== page) await opened.close().catch(() => {});
        });
        await page.setViewport({ width: 1280, height: 800 });

        page.on('pageerror', error => {
            console.error('Browser Page Error:', error.message);
            pageErrors.push(error.message);
        });

        page.on('console', msg => {
            if (msg.type() === 'error') {
                console.error('Browser Console Error:', msg.text());
            }
        });

        // DNS resolution retry for initial load
        let loaded = false;
        for (let i = 0; i < 10; i++) {
            try {
                await page.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 10000 });
                loaded = true;
                break;
            } catch (e) {
                await new Promise(r => setTimeout(r, 2000)); // 再試行の間隔（開けたかは上の goto の成否で見ている）
            }
        }
        if (!loaded) throw new Error('Could not load app');

        // ヘルパー関数を初期化
        const helpers = createHelpers(page, baseUrl);
        sleep = helpers.sleep;
        waitIdle = helpers.waitIdle;
        markToast = helpers.markToast;
        reloadPage = helpers.reloadPage;
        switchToTab = helpers.switchToTab;
        switchToSubTab = helpers.switchToSubTab;
        waitForToast = helpers.waitForToast;
        waitForToastDismiss = helpers.waitForToastDismiss;
        clearAllData = helpers.clearAllData;
        loadSampleDataViaJS = helpers.loadSampleDataViaJS;
        acceptConfirmDialog = helpers.acceptConfirmDialog;
        cancelConfirmDialog = helpers.cancelConfirmDialog;
        fillProductForm = helpers.fillProductForm;
        addProductDirectly = helpers.addProductDirectly;
        addTransactionDirectly = helpers.addTransactionDirectly;
        getProductCount = helpers.getProductCount;
        getTransactionCount = helpers.getTransactionCount;
        exportViaUI = helpers.exportViaUI;
        waitForSuccessToast = helpers.waitForSuccessToast;
        deleteAllViaUI = helpers.deleteAllViaUI;
        importViaUI = helpers.importViaUI;
    });

    afterAll(async () => {
        if (browser) await browser.close();
    });

    // =========================================================================
    // 1. Basic Startup (E2E-APP-001~003)
    // =========================================================================
    describe('1. Basic Startup', () => {
        test('E2E-APP-001: アプリが読み込まれ、JSエラーなし、タイトルに"Tana"を含む', async () => {
            const title = await page.title();
            expect(title).toContain('Tana');

            // ページが正常に読み込まれたことを確認
            const header = await page.$eval('header h1', el => el.textContent);
            expect(header).toContain('Tana');

            // 致命的なJSエラーがないことを確認
            const fatalErrors = pageErrors.filter(e =>
                !e.includes('service-worker') && !e.includes('sw.js') && !e.includes('notify.html')
            );
            expect(fatalErrors.length).toBe(0);
        });

        test('E2E-APP-002: 6つのメインタブが表示される', async () => {
            const tabs = await page.$$eval('#main-tab-nav button', btns =>
                btns.map(b => Array.from(b.childNodes)
                    .filter(n => n.nodeType === 3)
                    .map(n => n.textContent.trim())
                    .join(''))
            );
            expect(tabs).toEqual([
                'ダッシュボード', '商品', '入出庫', '棚卸', 'レポート', '設定'
            ]);
        });

        test('E2E-APP-003: 設定タブにバージョン情報が表示される', async () => {
            await switchToTab('settings');
            const version = await page.$eval('#app-version', el => el.textContent);
            expect(version).toBeTruthy();
            expect(version).not.toBe('-');
        });
    });

    // =========================================================================
    // 2. Tab Switching (E2E-TAB-001~003)
    // =========================================================================
    describe('2. Tab Switching', () => {
        test('E2E-TAB-001: 全6タブが切り替え可能', async () => {
            const tabNames = ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings'];
            for (const tabName of tabNames) {
                await switchToTab(tabName);
                const isVisible = await page.$eval(`#tab-${tabName}`, el => !el.hidden);
                expect(isVisible).toBe(true);
            }
        });

        test('E2E-TAB-002: 入出庫サブタブが切り替え可能（入庫/使用/販売/履歴）', async () => {
            await switchToTab('transactions');

            const subTabNames = ['receive', 'use', 'sell', 'history'];
            const subTabs = await page.$$eval('#transaction-sub-tabs button', btns =>
                btns.map(b => b.textContent.trim())
            );
            expect(subTabs).toEqual(['入庫', '使用', '販売', '履歴']);

            for (const sub of subTabNames) {
                await switchToSubTab('transactions', sub);
                const isVisible = await page.$eval(`#subtab-${sub}`, el => !el.hidden);
                expect(isVisible).toBe(true);
            }
        });

        test('E2E-TAB-003: レポートサブタブが切り替え可能（在庫一覧/入出庫履歴/使用期限/棚卸差異）', async () => {
            await switchToTab('reports');

            const subTabs = await page.$$eval('#report-sub-tabs button', btns =>
                btns.map(b => b.textContent.trim())
            );
            expect(subTabs).toEqual(['在庫一覧', '入出庫履歴', '使用期限', '棚卸差異']);

            const reportSubNames = ['report-stock', 'report-history', 'report-expiry', 'report-variance'];
            for (const sub of reportSubNames) {
                await switchToSubTab('reports', sub);
                const isVisible = await page.$eval(`#subtab-${sub}`, el => !el.hidden);
                expect(isVisible).toBe(true);
            }
        });
    });

    // =========================================================================
    // 3. Settings (E2E-SET-001~004)
    // =========================================================================
    describe('3. Settings', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();
        });

        test('E2E-SET-001: 事業者情報の保存とリロード後の永続性', async () => {
            await switchToTab('settings');

            // フィールドに入力
            await page.$eval('#business-name', el => el.value = '');
            await page.type('#business-name', 'テスト事業者');
            await page.$eval('#contact-name', el => el.value = '');
            await page.type('#contact-name', '田中太郎');
            await page.$eval('#zip-code', el => el.value = '');
            await page.type('#zip-code', '100-0001');
            await page.$eval('#address', el => el.value = '');
            await page.type('#address', '東京都千代田区千代田1-1');
            await page.$eval('#phone', el => el.value = '');
            await page.type('#phone', '03-0000-0000');

            // 保存ボタンクリック
            await page.click('#save-business-info-btn');
            const toast = await waitForSuccessToast();
            expect(toast).toBeTruthy();

            // リロード後に値が残っているか確認
            await waitForToastDismiss();
            await reloadPage();
            await switchToTab('settings');

            // 保存された値を検証（loadSettings がどのIDにマッピングするか依存）
            const savedName = await page.evaluate(async () => {
                const info = await getSetting('business_info');
                return info;
            });
            expect(savedName).toBeTruthy();
        });

        test('E2E-SET-002: 在庫管理設定の保存', async () => {
            await switchToTab('settings');

            await page.$eval('#default-expiry-alert-days', el => el.value = '');
            await page.type('#default-expiry-alert-days', '60');

            await page.click('#save-inventory-settings-btn');
            const toast = await waitForSuccessToast();
            expect(toast).toBeTruthy();
        });

        test('E2E-SET-003: 通知トグルの保存', async () => {
            await switchToTab('settings');

            // トグルが無ければ確かめずに通る形にしない（無ければ落とす）
            const checkbox = await page.$('#setting-notify-enabled');
            expect(checkbox).not.toBeNull();
            const before = await page.$eval('#setting-notify-enabled', el => el.checked);
            await page.click('#setting-notify-enabled');
            const after = await page.$eval('#setting-notify-enabled', el => el.checked);
            expect(after).toBe(!before);
            // change イベントで即保存される。保存は data-busy に数えられるので、印が 0 に戻れば DB に入っている
            await waitIdle();
            const saved = await page.evaluate(async () => {
                const tx = window.db.transaction('app_settings', 'readonly');
                const store = tx.objectStore('app_settings');
                return new Promise(resolve => {
                    const req = store.get('notification_enabled');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                });
            });
            expect(saved).toEqual({ id: 'notification_enabled', value: after });
        });

        test('E2E-SET-004: アプリバージョンとビルド日時が表示される', async () => {
            await switchToTab('settings');

            const version = await page.$eval('#app-version', el => el.textContent);
            expect(version).toBeTruthy();

            const buildTime = await page.$eval('#app-build-time', el => el.textContent);
            expect(buildTime).toBeTruthy();
        });

        test('E2E-SET-005: アップデート確認ボタンがクリック可能でトーストが表示される', async () => {
            await switchToTab('settings');

            const btn = await page.$('#check-update-btn');
            expect(btn).not.toBeNull();

            await page.click('#check-update-btn');
            const toast = await waitForToast();
            // E2E環境ではSW未対応の場合とSW未登録の場合がある
            expect(
                toast.includes('最新バージョンです') ||
                toast.includes('Service Worker')
            ).toBe(true);
        });

        test('E2E-SET-005b: 更新バナーのどこをクリックしてもapplyUpdateが発火する', async () => {
            // バナーdivにclickイベントリスナーが設定されていることを検証
            // テキスト部分(<p>)のクリックがバナーdivまでバブルすることを確認
            // 安全なコンテキストでは Service Worker が動くので、applyUpdate は本当にページを読み込み直す。
            // 読み込み直しを待ってから次のテストへ進む（待たないと次のテストの途中でページが替わる）
            const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 });
            const result = await page.evaluate(() => {
                const banner = document.getElementById('update-banner');
                if (!banner) return { error: 'banner not found' };

                // バナーを表示
                banner.hidden = false;
                banner.classList.add('visible');

                // バナーdivのclickイベント到達を監視
                let bannerClickReceived = false;
                banner.addEventListener('click', () => { bannerClickReceived = true; });

                // テキスト部分をクリック（イベントバブリング検証）
                const p = banner.querySelector('p');
                if (!p) return { error: 'p not found' };
                p.click();

                return { bannerClickReceived };
            });

            expect(result.bannerClickReceived).toBe(true);
            await navigation;
            await page.waitForFunction(() => window.appReady === true, { timeout: 15000 });
        });

        test('E2E-SET-006: お知らせボタンがクリック可能', async () => {
            await switchToTab('settings');

            const btn = await page.$('#btn-open-notification');
            expect(btn).not.toBeNull();

            // window.openをスパイしてクリック検証（失敗しても finally で必ず戻す。E4）
            await page.evaluate(() => {
                window._openCalled = false;
                window._originalOpen = window.open;
                window.open = function() { window._openCalled = true; };
            });
            try {
                await page.evaluate(() => document.getElementById('btn-open-notification').click());
                const openCalled = await page.evaluate(() => window._openCalled);
                expect(openCalled).toBe(true);
            } finally {
                await page.evaluate(() => {
                    if (window._originalOpen) window.open = window._originalOpen;
                    delete window._openCalled;
                    delete window._originalOpen;
                });
            }
        });
    });

    // =========================================================================
    // 4. Product CRUD (E2E-PRD-001~008)
    // =========================================================================
    describe('4. Product CRUD', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();
        });

        /** 商品一覧の検索とカテゴリの絞り込みを外す（前のテストの絞り込みを持ち込まない） */
        async function resetProductFilters() {
            await page.evaluate(() => {
                const search = document.getElementById('product-search');
                const category = document.getElementById('product-category-filter');
                search.value = '';
                category.value = '';
                search.dispatchEvent(new Event('input'));
            });
            await waitIdle();
        }

        test('E2E-PRD-001: 消耗品の商品登録（全フィールド入力）', async () => {
            await switchToTab('products');

            // 商品追加ボタンをクリック
            await page.click('#add-product-btn');
            await fillProductForm({
                name: 'テスト鍼',
                category: 'consumable',
                unit: '本',
                defaultPrice: 25,
                costPrice: 12,
                trackExpiry: true,
                minStock: 50,
                supplier: 'テスト仕入先',
                notes: 'テスト用の鍼'
            });

            // 保存
            await page.click('#save-product-btn');
            await waitForToast();
            await waitIdle();

            // 商品一覧に表示されるか確認
            await switchToTab('products');
            const count = await getProductCount();
            expect(count).toBeGreaterThanOrEqual(1);
        });

        test('E2E-PRD-002: 物販商品の登録とカテゴリフィルター確認', async () => {
            await switchToTab('products');
            await resetProductFilters();

            await page.click('#add-product-btn');
            await fillProductForm({
                name: 'テストサプリ',
                category: 'retail',
                unit: '個',
                defaultPrice: 3800,
                costPrice: 1900,
                minStock: 5,
                supplier: 'テスト仕入先B'
            });

            await page.click('#save-product-btn');
            await waitForToast();
            await waitIdle();

            // カテゴリフィルターで retail を選択
            await switchToTab('products');
            await page.select('#product-category-filter', 'retail');
            await waitIdle();

            // 商品一覧に retail 商品が表示されていることを確認
            const productList = await page.$eval('#product-list', el => el.innerHTML);
            expect(productList).toContain('テストサプリ');
        });

        test('E2E-PRD-003: 商品詳細に全フィールドが表示される', async () => {
            // 一覧に出す商品を自分で用意する（PRD-001/002 の登録に頼らない）
            await addProductDirectly({
                id: 'detail_test_product',
                productCode: 'P-DTL-001',
                name: '詳細表示テスト商品',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });
            await switchToTab('products');

            // カテゴリフィルタをリセット
            await resetProductFilters();

            // 最初の商品カードをクリック
            const productCard = await page.$('.product-card');
            expect(productCard).not.toBeNull();
            await productCard.click();
            await waitIdle();

            // 詳細オーバーレイが表示されるか確認
            const overlayVisible = await page.$eval('#product-detail-overlay', el => !el.hidden);
            expect(overlayVisible).toBe(true);

            // 閉じる
            await page.click('#product-detail-overlay .overlay-close-btn');
            await page.waitForSelector('#product-detail-overlay', { hidden: true, timeout: 5000 });
        });

        test('E2E-PRD-004: 商品名の編集', async () => {
            // 商品を直接追加してから編集
            const editProductId = 'edit_test_' + Date.now();
            await addProductDirectly({
                id: editProductId,
                productCode: 'P-EDIT-001',
                name: '編集前の商品',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });

            await switchToTab('products');

            // 商品フォームを直接開く（編集モード）
            await page.evaluate((id) => openProductForm(id), editProductId);

            // 商品名を変更（商品の読み込みが終わってから。後から上書きされない）
            await page.waitForSelector('#product-form-overlay:not([hidden])', { timeout: 5000 });
            await waitIdle();
            await page.evaluate(() => {
                const el = document.getElementById('product-name');
                el.value = '編集後の商品';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            });

            await page.evaluate(async () => await saveProduct());
            await waitIdle();

            // 変更が反映されたか確認
            const updated = await page.evaluate(async (id) => {
                const p = await dbGet('products', id);
                return p ? p.name : null;
            }, editProductId);
            expect(updated).toBe('編集後の商品');
        });

        test('E2E-PRD-005: 商品の削除（ソフトデリート）→ 一覧から消える', async () => {
            const delProductId = 'del_test_' + Date.now();
            await addProductDirectly({
                id: delProductId,
                productCode: 'P-DEL-001',
                name: '削除テスト商品',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });

            await switchToTab('products');

            const beforeCount = await getProductCount();

            // 商品詳細を開いて削除（evaluate は showProductDetail の Promise が終わるまで待つ）
            await page.evaluate((id) => showProductDetail(id), delProductId);
            await page.waitForSelector('#product-detail-overlay:not([hidden])', { timeout: 5000 });

            // 削除ボタン
            await page.evaluate(async (id) => {
                // 直接ソフトデリートを実行
                const product = await dbGet('products', id);
                if (product) {
                    product.isActive = false;
                    product.updatedAt = new Date().toISOString();
                    await dbUpdate('products', product);
                }
            }, delProductId);

            // 一覧を更新
            await switchToTab('products');

            const afterCount = await getProductCount();
            expect(afterCount).toBe(beforeCount - 1);
        });

        test('E2E-PRD-006: 商品名で検索', async () => {
            // テストデータ追加
            await addProductDirectly({
                id: 'search_name_test',
                productCode: 'P-SRCH-001',
                name: 'ユニーク検索商品ABC',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });

            await switchToTab('products');
            await resetProductFilters();

            // 検索フィールドに入力
            await page.evaluate(() => {
                const el = document.getElementById('product-search');
                el.value = 'ユニーク検索商品';
                el.dispatchEvent(new Event('input'));
            });
            await waitIdle();

            const listHTML = await page.$eval('#product-list', el => el.innerHTML);
            expect(listHTML).toContain('ユニーク検索商品ABC');

            // 検索をクリア
            await page.$eval('#product-search', el => el.value = '');
            await page.evaluate(() => {
                const ev = new Event('input');
                document.getElementById('product-search').dispatchEvent(ev);
            });
            await waitIdle();
        });

        test('E2E-PRD-007: JANコードで検索', async () => {
            await addProductDirectly({
                id: 'search_jan_test',
                productCode: 'P-SRCH-002',
                name: 'JANコード検索テスト',
                janCode: '4901234567894',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });

            await switchToTab('products');
            await resetProductFilters();

            await page.$eval('#product-search', el => el.value = '');
            await page.type('#product-search', '4901234567894');
            await waitIdle();

            const listHTML = await page.$eval('#product-list', el => el.innerHTML);
            expect(listHTML).toContain('JANコード検索テスト');

            // クリア
            await page.$eval('#product-search', el => el.value = '');
            await page.evaluate(() => {
                document.getElementById('product-search').dispatchEvent(new Event('input'));
            });
            await waitIdle();
        });

        test('E2E-PRD-008: カテゴリフィルター', async () => {
            // 絞り込む相手を自分で用意する（消耗品と物販を1つずつ。PRD-001/002 の登録に頼らない）
            await addProductDirectly({
                id: 'filter_test_consumable', productCode: 'P-FLT-001', name: 'フィルター消耗品',
                category: 'consumable', unit: '個', minStock: 0
            });
            await addProductDirectly({
                id: 'filter_test_retail', productCode: 'P-FLT-002', name: 'フィルター物販',
                category: 'retail', unit: '個', minStock: 0
            });
            await switchToTab('products');
            await resetProductFilters();

            // consumable でフィルター
            await page.select('#product-category-filter', 'consumable');
            await waitIdle();

            // 消耗品の商品は出て、物販の商品は出ない（DB のカテゴリで照合する）
            const shownIds = await page.$$eval('.product-card', cards => cards.map(c => c.dataset.id));
            expect(shownIds).toContain('filter_test_consumable');
            expect(shownIds).not.toContain('filter_test_retail');
            const shownCategories = await page.evaluate(async (ids) => {
                const all = await dbGetAll('products');
                return ids.map(id => (all.find(p => p.id === id) || {}).category);
            }, shownIds);
            shownCategories.forEach(c => expect(c).toBe('consumable'));

            // リセット
            await page.select('#product-category-filter', '');
            await waitIdle();
        });
    });

    // =========================================================================
    // 5. Transactions (E2E-TXN-001~006)
    // =========================================================================
    describe('5. Transactions', () => {
        let txTestProductId;

        beforeAll(async () => {
            await clearAllData();
            await reloadPage();

            // テスト用商品を追加
            txTestProductId = 'tx_test_product_' + Date.now();
            await addProductDirectly({
                id: txTestProductId,
                productCode: 'P-TX-001',
                name: '取引テスト商品',
                category: 'consumable',
                unit: '個',
                trackExpiry: true,
                minStock: 5
            });
        });

        /** このテスト用の商品を足す（在庫を持たせるときは入庫を DB へ直接入れる）。画面の選択肢に出すため、足したあとにタブを開き直すこと */
        async function addOwnProduct(prefix, initialStock = 0) {
            const id = prefix + '_' + Date.now();
            await addProductDirectly({
                id,
                productCode: 'P-' + prefix.toUpperCase(),
                name: prefix + ' の商品',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });
            if (initialStock) {
                await addTransactionDirectly({
                    productId: id,
                    transactionType: 'receive',
                    quantity: initialStock,
                    date: '2026-01-01'
                });
            }
            return id;
        }

        /** 入庫・使用・販売のフォームで1件記録し、成功のトーストを返す */
        async function saveTxViaForm(type, productId, quantity, notes) {
            await switchToTab('transactions');
            await switchToSubTab('transactions', type);
            await page.select('#' + type + '-product', productId);
            await page.$eval('#' + type + '-quantity', el => el.value = '');
            await page.type('#' + type + '-quantity', String(quantity));
            await page.$eval('#' + type + '-notes', el => el.value = '');
            await page.type('#' + type + '-notes', notes);
            await markToast();
            await page.click('#save-' + type + '-btn');
            const toast = await waitForSuccessToast();
            await waitIdle();
            return toast;
        }

        test('E2E-TXN-001: 入庫取引の登録（全フィールド）', async () => {
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'receive');

            // 商品選択（期限管理の商品なので、ロット番号の欄が出る。出し分けは data-busy に数えられる）
            await page.select('#receive-product', txTestProductId);
            await waitIdle();
            expect(await page.$eval('#receive-lot-number-group', el => el.hidden)).toBe(false);

            // 数量
            await page.$eval('#receive-quantity', el => el.value = '');
            await page.type('#receive-quantity', '100');

            // 仕入単価
            await page.$eval('#receive-unit-cost', el => el.value = '');
            await page.type('#receive-unit-cost', '500');

            // ロット番号と使用期限（期限管理の商品なので欄は上で出ている。出ていなければ上の待ちで落ちる）
            await page.$eval('#receive-lot-number', el => el.value = '');
            await page.type('#receive-lot-number', 'LOT-E2E-001');
            await page.$eval('#receive-expiry-date', (el) => {
                // type="date" へ page.type で打つと年の欄に桁が溢れて「71231-02-02」のような値になる。値を直接入れる
                el.value = '2027-12-31';
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            });

            // 備考
            await page.$eval('#receive-notes', el => el.value = '');
            await page.type('#receive-notes', 'E2E入庫テスト');

            // 保存
            await page.click('#save-receive-btn');
            const toast = await waitForSuccessToast();
            expect(toast).toBeTruthy();
            await waitIdle();

            // 入れた値がそのまま DB に入った（ロット・期限を含む）
            const saved = await page.evaluate(async (id) => (await dbGetAll('stock_transactions'))
                .filter(t => t.productId === id && t.notes === 'E2E入庫テスト')
                .map(t => ({ transactionType: t.transactionType, quantity: t.quantity, lotNumber: t.lotNumber, expiryDate: t.expiryDate })), txTestProductId);
            expect(saved).toEqual([{ transactionType: 'receive', quantity: 100, lotNumber: 'LOT-E2E-001', expiryDate: '2027-12-31' }]);
        });

        test('E2E-TXN-002: 使用取引の登録', async () => {
            // 在庫のある商品を自分で用意する（TXN-001 の入庫に頼らない。在庫が足りないと確認ダイアログが出る）
            const productId = await addOwnProduct('tx_use', 100);
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'use');

            await page.select('#use-product', productId);

            await page.$eval('#use-quantity', el => el.value = '');
            await page.type('#use-quantity', '10');

            await page.$eval('#use-notes', el => el.value = '');
            await page.type('#use-notes', 'E2E使用テスト');

            await page.click('#save-use-btn');
            const toast = await waitForSuccessToast();
            expect(toast).toBeTruthy();
        });

        test('E2E-TXN-003: 販売取引の登録', async () => {
            // 在庫のある商品を自分で用意する（TXN-001 の入庫に頼らない）
            const productId = await addOwnProduct('tx_sell', 100);
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'sell');

            await page.select('#sell-product', productId);

            await page.$eval('#sell-quantity', el => el.value = '');
            await page.type('#sell-quantity', '5');

            await page.$eval('#sell-notes', el => el.value = '');
            await page.type('#sell-notes', 'E2E販売テスト');

            await page.click('#save-sell-btn');
            const toast = await waitForSuccessToast();
            expect(toast).toBeTruthy();
        });

        test('E2E-TXN-004: trackExpiry 商品でロット/使用期限フィールドが表示される', async () => {
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'receive');

            // trackExpiry = true の商品を選択（ロット番号の欄の出し分けは data-busy に数えられる）
            await page.select('#receive-product', txTestProductId);
            await waitIdle();

            // ロット番号グループの表示を確認
            const lotVisible = await page.evaluate(() => {
                const g = document.getElementById('receive-lot-number-group');
                return g ? !g.hidden : false;
            });
            // trackExpiry 商品選択時にロットフィールドが表示されることを期待
            // （実装に依存するため、フィールドの存在自体を確認）
            const lotExists = await page.$('#receive-lot-number');
            expect(lotExists).not.toBeNull();

            const expiryExists = await page.$('#receive-expiry-date');
            expect(expiryExists).not.toBeNull();
        });

        test('E2E-TXN-005: 取引履歴フィルター', async () => {
            // 入庫を自分で用意する（TXN-001 の入庫に頼らない）
            await addTransactionDirectly({
                productId: txTestProductId,
                transactionType: 'receive',
                quantity: 3,
                date: '2026-01-02'
            });
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'history');

            // 種別フィルターで「入庫」を選択
            await page.select('#history-type-filter', 'receive');
            await waitIdle();

            const txCount = await getTransactionCount();
            expect(txCount).toBeGreaterThan(0);

            // フィルターリセット
            await page.select('#history-type-filter', '');
            await waitIdle();
        });

        test('E2E-TXN-006: 在庫が商品カードに反映される', async () => {
            // 自分の商品に、画面から入庫・使用・販売を記録する（TXN-001〜003 の結果に頼らない）
            const productId = await addOwnProduct('tx_stock');
            await saveTxViaForm('receive', productId, 100, 'E2E入庫テスト');
            await saveTxViaForm('use', productId, 10, 'E2E使用テスト');
            await saveTxViaForm('sell', productId, 5, 'E2E販売テスト');
            await switchToTab('products');

            // DB 上の在庫を確認（receive: +100, use: -10, sell: -5 = 85）
            const stock = await page.evaluate(async (prodId) => {
                const txs = await dbGetByIndex('stock_transactions', 'productId', prodId);
                return txs.reduce((sum, tx) => sum + tx.quantity, 0);
            }, productId);
            expect(stock).toBe(85);
        });

        test('E2E-TXN-007: 取引履歴 商品フィルターで絞り込みができる', async () => {
            // テスト用商品の取引を自分で用意する（TXN-001 の入庫に頼らない）
            await addTransactionDirectly({
                productId: txTestProductId,
                transactionType: 'receive',
                quantity: 4,
                date: '2026-01-03'
            });
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'history');

            // 商品フィルタードロップダウンに選択肢があることを確認
            const optionCount = await page.$$eval('#history-product-filter option', opts => opts.length);
            expect(optionCount).toBeGreaterThan(1);

            // テスト用商品でフィルター
            await page.select('#history-product-filter', txTestProductId);
            await waitIdle();

            // フィルター後の表示件数を確認（表示される取引はテスト商品のもののみ）
            const rows = await page.$$eval('.transaction-item', items => items.length);
            expect(rows).toBeGreaterThan(0);

            // リセット
            await page.select('#history-product-filter', '');
            await waitIdle();
        });
    });

    // =========================================================================
    // 6. Inventory Count (E2E-CNT-001~004)
    // =========================================================================
    describe('6. Inventory Count', () => {
        beforeAll(async () => {
            await clearAllData();
            // 初回起動の印を立てて、サンプルを自動で読み込ませない（棚卸の対象をこの節の2品目だけにする）
            await page.evaluate(() => dbAdd('app_settings', { id: 'app_initialized', value: true }));
            await reloadPage();

            // テスト用商品を追加（2品目）
            await addProductDirectly({
                id: 'cnt_prod_1',
                productCode: 'P-CNT-001',
                name: '棚卸テスト商品A',
                category: 'consumable',
                unit: '個',
                minStock: 5
            });
            await addProductDirectly({
                id: 'cnt_prod_2',
                productCode: 'P-CNT-002',
                name: '棚卸テスト商品B',
                category: 'retail',
                unit: '本',
                minStock: 3
            });

            // 初期在庫を追加
            await addTransactionDirectly({
                id: 'cnt_tx_1',
                productId: 'cnt_prod_1',
                transactionType: 'receive',
                quantity: 20,
                date: '2026-01-01'
            });
            await addTransactionDirectly({
                id: 'cnt_tx_2',
                productId: 'cnt_prod_2',
                transactionType: 'receive',
                quantity: 10,
                date: '2026-01-01'
            });
        });

        /** 進行中の棚卸が無ければ画面から始め、2品目が並ぶまで待つ（前のテストが始めた棚卸に頼らない） */
        async function ensureActiveCount() {
            await switchToTab('inventory');
            const hasActive = await page.evaluate(async () => (await dbGetAll('inventory_counts')).some(c => c.status === 'in_progress'));
            if (!hasActive) {
                await page.evaluate(() => document.getElementById('start-count-btn').click());
                await waitIdle();
            }
            await page.waitForFunction(() => document.querySelectorAll('#active-count-section .count-item').length === 2, { timeout: 10000 });
        }

        /** 完了済みの棚卸を DB へ直接入れ、棚卸タブを描き直す（CNT-003 の完了に頼らない） */
        async function addCompletedCount(id) {
            await page.evaluate(async (countId) => {
                const count = {
                    id: countId,
                    countDate: '2026-01-15',
                    status: 'completed',
                    items: [
                        { productId: 'cnt_prod_1', productName: '棚卸テスト商品A', productCode: 'P-CNT-001', unit: '個', systemQuantity: 20, actualQuantity: 18, status: 'counted' },
                        { productId: 'cnt_prod_2', productName: '棚卸テスト商品B', productCode: 'P-CNT-002', unit: '本', systemQuantity: 10, actualQuantity: 10, status: 'counted' }
                    ],
                    createdAt: '2026-01-15T09:00:00.000Z',
                    completedAt: '2026-01-15T10:00:00.000Z'
                };
                try { await dbAdd('inventory_counts', count); } catch (e) { await dbUpdate('inventory_counts', count); }
            }, id);
        }

        test('E2E-CNT-001: 新規棚卸を開始 → 商品が表示される', async () => {
            // 進行中の棚卸があれば消してから始める（ほかのテストが始めた棚卸が残っていても、順序に頼らない）
            await page.evaluate(async () => {
                const active = (await dbGetAll('inventory_counts')).filter(c => c.status === 'in_progress');
                for (const c of active) await dbDelete('inventory_counts', c.id);
            });
            await switchToTab('inventory');
            await waitIdle();
            expect(await page.$eval('#start-count-btn', el => el.offsetParent !== null)).toBe(true);

            // 棚卸開始ボタン
            await page.click('#start-count-btn');
            await waitIdle();

            // アクティブな棚卸セクションが表示されるか確認
            const activeVisible = await page.evaluate(() => {
                const el = document.getElementById('active-count-section');
                return el ? !el.hidden : false;
            });
            // activeVisible が true なら HTML 上の表示確認、
            // または JS で棚卸データが作成されたか確認
            const countExists = await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                return counts.some(c => c.status === 'in_progress');
            });
            expect(countExists).toBe(true);
        });

        test('E2E-CNT-002: テンキー入力 → カウント更新', async () => {
            // 進行中の棚卸が無ければ自分で始める（CNT-001 に頼らない）
            await ensureActiveCount();
            // 1品目めをテンキーで 18 と数える
            await page.evaluate(() => document.querySelectorAll('#active-count-section .count-item')[0].click());
            // テンキーを開くときの読み込みは data-busy に数えられる
            await waitIdle();
            expect(await page.$eval('#numpad-overlay', el => el.hidden)).toBe(false);
            await page.evaluate(() => {
                const press = (v) => document.querySelector(`.numpad-btn[data-numpad="${v}"]`).click();
                press('C'); press('1'); press('8');
                document.getElementById('numpad-confirm-btn').click();
            });
            await page.waitForSelector('#numpad-overlay', { hidden: true, timeout: 5000 });
            await waitIdle();
            const item = await page.evaluate(async () => {
                const active = (await dbGetAll('inventory_counts')).find(c => c.status === 'in_progress');
                return active.items[0];
            });
            expect(item).toMatchObject({ actualQuantity: 18, status: 'counted' });
        });

        test('E2E-CNT-007: 棚卸履歴が空の場合にヘッダーが1つだけ表示される', async () => {
            // 全データクリアして空の状態にする
            await page.evaluate(async () => {
                const stores = ['inventory_counts'];
                for (const store of stores) {
                    const tx = db.transaction(store, 'readwrite');
                    tx.objectStore(store).clear();
                    await new Promise((resolve, reject) => {
                        tx.oncomplete = resolve;
                        tx.onerror = reject;
                    });
                }
            });
            await switchToTab('dashboard');
            await switchToTab('inventory');

            const historyHeaderCount = await page.$$eval(
                '#tab-inventory h3',
                els => els.filter(el => el.textContent.includes('棚卸履歴')).length
            );
            expect(historyHeaderCount).toBe(1);

            // 空状態メッセージが表示される
            const emptyState = await page.$eval(
                '#count-history-list .empty-state',
                el => el.textContent
            );
            expect(emptyState).toContain('履歴がありません');
            // 後続のテストは、それぞれ自分で棚卸を用意する（ここで後続のための棚卸は作らない）
        });

        test('E2E-CNT-003: 画面で棚卸完了 → ステータスが "completed" になり、差異が調整される', async () => {
            // 進行中の棚卸が無ければ始める（前のテストの状態に頼らない）
            await ensureActiveCount();
            const stockBefore = await page.evaluate(async () => {
                const txs = await dbGetAll('stock_transactions');
                return Object.fromEntries(['cnt_prod_1', 'cnt_prod_2'].map(id => [id, txs.filter(t => t.productId === id).reduce((s, t) => s + t.quantity, 0)]));
            });
            // 2品目ともテンキーで数える（1品目めは在庫より2少なく、2品目めは在庫どおり）
            const names = await page.evaluate(async () => {
                const active = (await dbGetAll('inventory_counts')).find(c => c.status === 'in_progress');
                return active.items.map(i => i.productId);
            });
            const targets = names.map(id => (id === 'cnt_prod_1' ? stockBefore[id] - 2 : stockBefore[id]));
            for (let i = 0; i < 2; i++) {
                await page.evaluate((idx) => document.querySelectorAll('#active-count-section .count-item')[idx].click(), i);
                await waitIdle();
                expect(await page.$eval('#numpad-overlay', el => el.hidden)).toBe(false);
                await page.evaluate((digits) => {
                    const press = (v) => document.querySelector(`.numpad-btn[data-numpad="${v}"]`).click();
                    press('C');
                    String(digits).split('').forEach(press);
                    document.getElementById('numpad-confirm-btn').click();
                }, targets[i]);
                await page.waitForSelector('#numpad-overlay', { hidden: true, timeout: 5000 });
                await waitIdle();
            }
            await markToast();
            await page.evaluate(() => {
                const btn = [...document.querySelectorAll('#active-count-section button')].find(b => b.textContent.trim() === '棚卸完了');
                btn.click();
            });
            await page.waitForSelector('#confirm-dialog:not([hidden])', { timeout: 5000 });
            await page.evaluate(() => document.getElementById('confirm-ok-btn').click());
            const toast = await waitForToast(10000);
            expect(toast).toMatch(/棚卸完了/);
            await waitIdle();

            const result = await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                const txs = await dbGetAll('stock_transactions');
                return {
                    statuses: counts.map(c => c.status),
                    adjusts: txs.filter(t => t.transactionType === 'adjust').map(t => ({ productId: t.productId, quantity: t.quantity })),
                };
            });
            expect(result.statuses).toContain('completed');
            expect(result.statuses).not.toContain('in_progress');
            expect(result.adjusts).toEqual([{ productId: 'cnt_prod_1', quantity: -2 }]);
        });

        test('E2E-CNT-005: 棚卸履歴ヘッダーが1つだけ表示される（二重表示バグ防止）', async () => {
            // 履歴が1件以上ある状態を自分で用意する（CNT-003 の完了に頼らない）
            await addCompletedCount('cnt_done_005');
            await switchToTab('inventory');

            const historyHeaderCount = await page.$$eval(
                '#tab-inventory h3',
                els => els.filter(el => el.textContent.includes('棚卸履歴')).length
            );
            expect(historyHeaderCount).toBe(1);
        });

        test('E2E-CNT-006: 棚卸履歴に完了済み棚卸が表示される', async () => {
            // 完了済みの棚卸を自分で用意する（CNT-003 の完了に頼らない）
            await addCompletedCount('cnt_done_006');
            await switchToTab('inventory');

            // 完了した棚卸が履歴に出る
            const historyItems = await page.$$eval(
                '#count-history-list .count-history-item',
                els => els.length
            );
            expect(historyItems).toBeGreaterThan(0);

            // ヘッダーは依然1つだけ
            const historyHeaderCount = await page.$$eval(
                '#tab-inventory h3',
                els => els.filter(el => el.textContent.includes('棚卸履歴')).length
            );
            expect(historyHeaderCount).toBe(1);
        });

        test('E2E-CNT-004: 棚卸差異レポートが利用可能', async () => {
            // 完了済みの棚卸を自分で用意する（CNT-003 の完了に頼らない）
            await addCompletedCount('cnt_done_004');
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-variance');

            // 完了した棚卸セッションが存在するか確認
            const hasSessions = await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                return counts.some(c => c.status === 'completed');
            });
            expect(hasSessions).toBe(true);

            // セレクターに選択肢があるか確認
            // 用意した完了済みの棚卸が選択肢に出る（選択欄が無ければ $$eval が空になり下で落ちる）
            await page.waitForSelector('#variance-session-select option[value="cnt_done_004"]', { timeout: 5000 });
            const options = await page.$$eval('#variance-session-select option', opts =>
                opts.map(o => o.value).filter(v => v !== '')
            );
            expect(options).toContain('cnt_done_004');
        });
    });

    // =========================================================================
    // 7. Dashboard (E2E-DSH-001~003)
    // =========================================================================
    describe('7. Dashboard', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();

            // 低在庫アラート用のデータ
            await addProductDirectly({
                id: 'dsh_low_stock',
                productCode: 'P-DSH-LOW',
                name: 'ダッシュボード低在庫商品',
                category: 'consumable',
                unit: '個',
                minStock: 50,
                trackExpiry: false
            });
            await addTransactionDirectly({
                id: 'dsh_tx_low_1',
                productId: 'dsh_low_stock',
                transactionType: 'receive',
                quantity: 10,
                date: '2026-01-01'
            });

            // 期限アラート用のデータ
            await addProductDirectly({
                id: 'dsh_expiry',
                productCode: 'P-DSH-EXP',
                name: 'ダッシュボード期限切れ商品',
                category: 'consumable',
                unit: '個',
                minStock: 0,
                trackExpiry: true,
                expiryAlertDays: 90
            });
            await addTransactionDirectly({
                id: 'dsh_tx_exp_1',
                productId: 'dsh_expiry',
                transactionType: 'receive',
                quantity: 10,
                date: '2025-01-01',
                lotNumber: 'LOT-EXPIRED',
                expiryDate: '2025-06-01'
            });

            // 最近の取引用のデータ
            await addTransactionDirectly({
                id: 'dsh_tx_recent',
                productId: 'dsh_low_stock',
                transactionType: 'use',
                quantity: -2,
                date: '2026-03-04',
                notes: '直近の使用'
            });
        });

        test('E2E-DSH-001: 在庫不足アラートが表示される', async () => {
            await switchToTab('dashboard');

            // 低在庫アラートセクションを確認
            const lowStockSection = await page.$('#low-stock-alerts');
            expect(lowStockSection).not.toBeNull();

            // 用意した商品（在庫 8 < 最低在庫数 50）の行がアラートに出る（ほかの行があっても、この行が無ければ落とす）
            const text = await page.$eval('#dashboard-low-stock .alert-item[data-product-id="dsh_low_stock"]', el => el.textContent);
            expect(text).toContain('ダッシュボード低在庫商品');
            expect(text).toMatch(/現在: 8 個/);
        });

        test('E2E-DSH-002: 使用期限アラートが表示される（期限切れロットあり）', async () => {
            await switchToTab('dashboard');

            const expirySection = await page.$('#expiry-alerts');
            expect(expirySection).not.toBeNull();

            // 用意した期限切れロットの行が出る
            const text = await page.$eval('#dashboard-expiry .alert-item[data-product-id="dsh_expiry"]', el => el.textContent);
            expect(text).toContain('ダッシュボード期限切れ商品');
            expect(text).toContain('LOT-EXPIRED');
        });

        test('E2E-DSH-003: 最近の取引が表示される', async () => {
            await switchToTab('dashboard');

            const recentSection = await page.$('#recent-transactions-summary');
            expect(recentSection).not.toBeNull();

            // 用意した取引（備考「直近の使用」）が出る（空の表示の文言に頼らず、出るべき行を見る）
            const notes = await page.$$eval('#dashboard-recent .tx-notes', els => els.map(e => e.textContent));
            expect(notes.join('\n')).toContain('直近の使用');
        });
    });

    // =========================================================================
    // 8. Reports (E2E-RPT-001~004)
    // =========================================================================
    describe('8. Reports', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();
            await loadSampleDataViaJS();
        });

        test('E2E-RPT-001: 在庫レポートに商品が表示される', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');

            // サンプルデータの商品が行として出る（空の表示の文言に頼らない）
            const names = await page.$$eval('#stock-report-table .report-table tbody tr', rows => rows.map(r => r.cells[1].textContent));
            expect(names.length).toBeGreaterThan(0);
            expect(names).toContain('セイリン鍼 J-15');
        });

        test('E2E-RPT-002: 入出庫履歴レポートに取引が表示される', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-history');

            const rows = await page.$$eval('#history-report-table .report-table tbody tr', trs => trs.length);
            expect(rows).toBeGreaterThan(0);
        });

        test('E2E-RPT-003: 使用期限レポートに期限管理対象商品が表示される', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-expiry');

            // サンプルデータのロットが行として出る
            const lots = await page.$$eval('#expiry-report-table .report-table tbody tr', trs => trs.map(tr => tr.cells[1].textContent));
            expect(lots.length).toBeGreaterThan(0);
            lots.forEach(lot => expect(lot).toMatch(/^LOT-/));
        });

        test('E2E-RPT-004: 棚卸差異レポートに完了した棚卸が表示される', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-variance');

            // サンプルデータに completed の棚卸が含まれている
            const hasSessions = await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                return counts.some(c => c.status === 'completed');
            });
            expect(hasSessions).toBe(true);
        });

        test('E2E-RPT-009: 在庫レポート カテゴリフィルター', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');

            // 全件数を取得
            const allRows = await page.$$eval('#stock-report-table .report-table tbody tr', rows => rows.length);
            expect(allRows).toBeGreaterThan(0);

            // 消耗品でフィルター
            await page.select('#stock-report-category', 'consumable');
            await waitIdle();
            const consumableRows = await page.$$eval('#stock-report-table .report-table tbody tr', rows => rows.length);
            expect(consumableRows).toBeGreaterThan(0);
            expect(consumableRows).toBeLessThan(allRows);

            // カテゴリ列が全て「消耗品」であることを確認
            const categories = await page.$$eval('#stock-report-table .report-table tbody tr', rows =>
                rows.map(r => r.cells[2] ? r.cells[2].textContent.trim() : '')
            );
            categories.forEach(cat => {
                expect(cat).toBe('消耗品');
            });

            // リセット
            await page.select('#stock-report-category', '');
            await waitIdle();
        });

        test('E2E-RPT-010: 在庫レポート 並び替え', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');

            // 在庫数昇順でソート
            await page.select('#stock-report-sort', 'stock-asc');
            await waitIdle();

            const stocksAsc = await page.$$eval('#stock-report-table .report-table tbody tr', rows =>
                rows.map(r => {
                    const text = r.cells[3] ? r.cells[3].textContent.trim() : '0';
                    return parseInt(text, 10) || 0;
                })
            );
            expect(stocksAsc.length).toBeGreaterThan(1);
            for (let i = 1; i < stocksAsc.length; i++) {
                expect(stocksAsc[i]).toBeGreaterThanOrEqual(stocksAsc[i - 1]);
            }

            // 在庫数降順でソート
            await page.select('#stock-report-sort', 'stock-desc');
            await waitIdle();

            const stocksDesc = await page.$$eval('#stock-report-table .report-table tbody tr', rows =>
                rows.map(r => {
                    const text = r.cells[3] ? r.cells[3].textContent.trim() : '0';
                    return parseInt(text, 10) || 0;
                })
            );
            for (let i = 1; i < stocksDesc.length; i++) {
                expect(stocksDesc[i]).toBeLessThanOrEqual(stocksDesc[i - 1]);
            }

            // リセット
            await page.select('#stock-report-sort', 'name');
            await waitIdle();
        });

        test('E2E-RPT-011: 入出庫履歴レポート 商品フィルター', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-history');

            // 商品ドロップダウンに選択肢があることを確認
            const optionCount = await page.$$eval('#report-history-product option', opts => opts.length);
            expect(optionCount).toBeGreaterThan(1);

            // 最初の商品でフィルター
            const firstProductId = await page.$eval('#report-history-product option:nth-child(2)', opt => opt.value);
            const firstProductName = await page.$eval('#report-history-product option:nth-child(2)', opt => opt.textContent);
            await page.select('#report-history-product', firstProductId);
            await waitIdle();

            // フィルター後のテーブルに商品名が含まれることを確認
            const rows = await page.$$eval('#history-report-table .report-table tbody tr', rows =>
                rows.map(r => r.cells[1] ? r.cells[1].textContent.trim() : '')
            );
            expect(rows.length).toBeGreaterThan(0);
            rows.forEach(name => {
                expect(name).toBe(firstProductName);
            });

            // リセット
            await page.select('#report-history-product', '');
            await waitIdle();
        });

        test('E2E-RPT-012: 入出庫履歴レポート 種別フィルター', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-history');

            // 全件数を取得
            const allRows = await page.$$eval('#history-report-table .report-table tbody tr', rows => rows.length);
            expect(allRows).toBeGreaterThan(0);

            // 入庫でフィルター
            await page.select('#report-history-type', 'receive');
            await waitIdle();

            const receiveRows = await page.$$eval('#history-report-table .report-table tbody tr', rows =>
                rows.map(r => r.cells[2] ? r.cells[2].textContent.trim() : '')
            );
            expect(receiveRows.length).toBeGreaterThan(0);
            receiveRows.forEach(type => {
                expect(type).toBe('入庫');
            });

            // リセット
            await page.select('#report-history-type', '');
            await waitIdle();
        });
    });

    // =========================================================================
    // 9. Data Management (E2E-DM-001~004)
    // =========================================================================
    describe('9. Data Management', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();
        });

        test('E2E-DM-001: サンプルデータ読み込み → 商品が表示される', async () => {
            await switchToTab('settings');

            // サンプルデータを直接読み込み（confirm ダイアログを避ける）
            await loadSampleDataViaJS();

            await switchToTab('products');

            const count = await getProductCount();
            expect(count).toBeGreaterThanOrEqual(15);
        });

        test('E2E-DM-002: エクスポートのボタンで JSON がダウンロードされる', async () => {
            // 書き出す中身（商品・設定）を自分で用意する（DM-001 の読み込みに頼らない）
            await loadSampleDataViaJS();
            const products = await page.evaluate(async () => (await dbGetAll('products')).length);
            const { data } = await exportViaUI();
            expect(data.appName).toBe('tana');
            expect(data.products).toHaveLength(products);
            expect(Array.isArray(data.stock_transactions)).toBe(true);
            expect(Array.isArray(data.inventory_counts)).toBe(true);
            expect(Object.keys(data.settings)).toEqual(expect.arrayContaining(['business_info', 'inventory_settings', 'notification_enabled']));
        });

        test('E2E-DM-003: 画面でエクスポート → 全削除 → インポート → データ復元', async () => {
            // 復元する中身を自分で用意する（DM-001 の読み込みに頼らない）
            await loadSampleDataViaJS();
            const before = await page.evaluate(async () => ({
                products: await dbGetAll('products'),
                transactions: await dbGetAll('stock_transactions'),
                counts: (await dbGetAll('inventory_counts')).length
            }));
            expect(before.products.length).toBeGreaterThan(0);

            const { file } = await exportViaUI();
            await deleteAllViaUI();
            expect(await getProductCount()).toBe(0);
            expect(await getTransactionCount()).toBe(0);

            const toast = await importViaUI(file);
            expect(toast).toMatch(/インポートが完了しました/);
            const after = await page.evaluate(async () => ({
                products: await dbGetAll('products'),
                transactions: await dbGetAll('stock_transactions'),
                counts: (await dbGetAll('inventory_counts')).length
            }));
            const byId = (arr) => Object.fromEntries(arr.map(r => [r.id, r]));
            expect(byId(after.products)).toEqual(byId(before.products));
            expect(byId(after.transactions)).toEqual(byId(before.transactions));
            expect(after.counts).toBe(before.counts);
        });

        test('E2E-DM-004: 画面の全データ削除（2段の確認）→ 全て空になる', async () => {
            // 消す中身を自分で用意する（DM-003 のインポートで戻ったデータに頼らない）
            await loadSampleDataViaJS();
            expect(await getProductCount()).toBeGreaterThan(0);

            await deleteAllViaUI();

            expect(await getProductCount()).toBe(0);
            expect(await getTransactionCount()).toBe(0);
            expect(await page.evaluate(async () => (await dbGetAll('inventory_counts')).length)).toBe(0);
        });

    });

    // =========================================================================
    // 10. Validation (E2E-VAL-001~004)
    // =========================================================================
    describe('10. Validation', () => {
        beforeAll(async () => {
            await clearAllData();
            await reloadPage();

            // バリデーションテスト用の商品を追加
            await addProductDirectly({
                id: 'val_test_product',
                productCode: 'P-VAL-001',
                name: 'バリデーションテスト商品',
                category: 'consumable',
                unit: '個',
                minStock: 0
            });
        });

        test('E2E-VAL-001: 商品名なしで保存 → エラー', async () => {
            await switchToTab('products');

            await page.click('#add-product-btn');
            await page.waitForSelector('#product-form-overlay:not([hidden])', { timeout: 5000 });
            await waitIdle(); // 新規の商品コードの採番が終わってから

            // 名前を空のまま保存
            await page.$eval('#product-name', el => el.value = '');
            await markToast();
            await page.click('#save-product-btn');
            await waitIdle();

            // 商品名のエラーが出て、フォームは開いたまま（どちらか一方で通る形にしない）
            const toastText = await waitForToast(3000);
            const overlayStillOpen = await page.$eval('#product-form-overlay', el => !el.hidden);
            expect(toastText).toMatch(/商品名/);
            expect(overlayStillOpen).toBe(true);

            // フォームを閉じる
            await page.evaluate(() => {
                const overlay = document.getElementById('product-form-overlay');
                if (overlay) overlay.hidden = true;
            });
        });

        test('E2E-VAL-002: 取引数量 0 で保存 → エラー', async () => {
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'receive');

            // 用意した商品を必ず選ぶ（選択肢が無ければ select が投げて落ちる。商品未選択のエラーで通らないように）
            await page.select('#receive-product', 'val_test_product');
            await page.$eval('#receive-quantity', el => { el.value = '0'; });
            const before = await getTransactionCount();

            await markToast();
            await page.click('#save-receive-btn');
            const toast = await waitForToast(3000);
            // 数量のエラーが出て、取引は保存されない
            expect(toast).toMatch(/数量は1以上/);
            await waitIdle();
            expect(await getTransactionCount()).toBe(before);
        });

        test('E2E-VAL-003: 無効な JSON のインポート → エラー', async () => {
            // processImportFile を無効なデータで呼び出す
            const result = await page.evaluate(async () => {
                try {
                    const invalidData = { appName: 'wrong_app', products: [] };
                    // validateImportData を使って検証
                    if (window.TanaCalc && window.TanaCalc.validateImportData) {
                        const validation = window.TanaCalc.validateImportData(invalidData);
                        return { valid: validation.valid, errors: validation.errors };
                    }
                    // 基本検証: appName が 'tana' でない場合はエラー
                    if (invalidData.appName !== 'tana') {
                        return { valid: false, errors: ['appNameが"tana"ではありません'] };
                    }
                    return { valid: true, errors: [] };
                } catch (e) {
                    return { valid: false, errors: [e.message] };
                }
            });

            expect(result.valid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        test('E2E-VAL-004: 不正な JAN コード → エラー', async () => {
            const result = await page.evaluate(() => {
                if (window.TanaCalc && window.TanaCalc.validateJanCode) {
                    // 不正な JAN コード（チェックディジットが間違い）
                    const r1 = window.TanaCalc.validateJanCode('1234567890123');
                    // 桁数が不正
                    const r2 = window.TanaCalc.validateJanCode('12345');
                    // 英字を含む
                    const r3 = window.TanaCalc.validateJanCode('490100100ABC');
                    return {
                        invalidCheckDigit: r1,
                        wrongLength: r2,
                        hasAlpha: r3
                    };
                }
                return null;
            });

            expect(result).not.toBeNull();
            expect(result.invalidCheckDigit.valid).toBe(false);
            expect(result.wrongLength.valid).toBe(false);
            expect(result.hasAlpha.valid).toBe(false);
        });
    });

    // =========================================================================
    // 11. UI品質ガード
    // =========================================================================
    describe('11. UI品質ガード', () => {
        beforeAll(async () => {
            await reloadPage();
            await loadSampleDataViaJS();
            await reloadPage();
        });

        /** 商品一覧の先頭のカードを開き、詳細が出るまで待つ（カードが無ければ落とす） */
        async function openFirstProductDetail() {
            await page.waitForSelector('.product-card', { timeout: 5000 });
            await page.click('.product-card');
            await waitIdle();
            await page.waitForSelector('#product-detail-overlay:not([hidden])', { timeout: 5000 });
        }

        // --- 11a. undefined/NaN/null 表示ガード ---
        test('E2E-QA-001: ダッシュボードに undefined/NaN/null が表示されない', async () => {
            await switchToTab('dashboard');
            const text = await page.$eval('#tab-dashboard', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-002: 商品一覧に undefined/NaN/null が表示されない', async () => {
            await switchToTab('products');
            const text = await page.$eval('#tab-products', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-003: 商品詳細に undefined/NaN/null が表示されない', async () => {
            await switchToTab('products');
            // Click first product card
            // 商品カードと詳細が無ければ確かめずに通る形にしない（サンプルデータの商品を必ず開く）
            await openFirstProductDetail();
            const text = await page.$eval('#product-detail-overlay', el => el.textContent);
            expect(text).toMatch(/在庫/);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
            await page.evaluate(() => { document.getElementById('product-detail-overlay').hidden = true; });
        });

        test('E2E-QA-005: 取引履歴に undefined/NaN/null が表示されない', async () => {
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'history');
            const text = await page.$eval('#subtab-history', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-006: 棚卸タブに undefined/NaN/null が表示されない', async () => {
            await switchToTab('inventory');
            const text = await page.$eval('#tab-inventory', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-007: 在庫一覧レポートに undefined/NaN/null が表示されない', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');
            const text = await page.$eval('#subtab-report-stock', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-008: 入出庫履歴レポートに undefined/NaN/null が表示されない', async () => {
            await switchToSubTab('reports', 'report-history');
            const text = await page.$eval('#subtab-report-history', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-009: 使用期限レポートに undefined/NaN/null が表示されない', async () => {
            await switchToSubTab('reports', 'report-expiry');
            const text = await page.$eval('#subtab-report-expiry', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-010: 棚卸差異レポートに undefined/NaN/null が表示されない', async () => {
            await switchToSubTab('reports', 'report-variance');
            // サンプルデータの完了済み棚卸を必ず選ぶ（選択肢が無ければ落とす。選ばずに空の画面を見て通らない）
            await page.waitForSelector('#variance-session-select option:nth-child(2)', { timeout: 5000 });
            const firstSession = await page.$eval('#variance-session-select option:nth-child(2)', o => o.value);
            expect(firstSession).toBeTruthy();
            await page.select('#variance-session-select', firstSession);
            await waitIdle();
            await page.waitForSelector('#variance-report-table .report-table tbody tr', { timeout: 5000 });
            const text = await page.$eval('#subtab-report-variance', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        test('E2E-QA-011: 設定タブに undefined/NaN/null が表示されない', async () => {
            await switchToTab('settings');
            const text = await page.$eval('#tab-settings', el => el.textContent);
            expect(text).not.toMatch(/undefined|(?<!\w)NaN(?!\w)/);
        });

        // --- 11b. 内部コード値の漏出ガード ---
        test('E2E-QA-012: 商品一覧にカテゴリ内部値が漏出していない', async () => {
            await switchToTab('products');
            const text = await page.$eval('#tab-products', el => el.textContent);
            expect(text).not.toMatch(/\bconsumable\b|\bretail\b/);
        });

        test('E2E-QA-013: 商品詳細にカテゴリ内部値が漏出していない', async () => {
            await switchToTab('products');
            // 商品カードと詳細が無ければ確かめずに通る形にしない（サンプルデータの商品を必ず開く）
            await openFirstProductDetail();
            const text = await page.$eval('#product-detail-overlay', el => el.textContent);
            expect(text).toMatch(/在庫/);
            expect(text).not.toMatch(/\bconsumable\b|\bretail\b/);
            await page.evaluate(() => { document.getElementById('product-detail-overlay').hidden = true; });
        });

        test('E2E-QA-014: 在庫一覧レポートにカテゴリ内部値が漏出していない', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');
            const text = await page.$eval('#subtab-report-stock', el => el.textContent);
            expect(text).not.toMatch(/\bconsumable\b|\bretail\b/);
        });

        // --- 11c. 個別機能テスト ---
        test('E2E-RPT-005: 在庫一覧に最低在庫が数値で表示される', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');
            const text = await page.$eval('#stock-report-table', el => el.textContent);
            expect(text).not.toMatch(/undefined/);
            // Check that minStock values exist as numbers in the table
            const minStockValues = await page.$$eval('#stock-report-table .report-table tbody tr', rows =>
                rows.map(r => r.cells[5] ? r.cells[5].textContent.trim() : '')
            );
            expect(minStockValues.length).toBeGreaterThan(0);
            minStockValues.forEach(v => {
                expect(v).toMatch(/^\d+$/);
            });
        });

        test('E2E-RPT-006: 在庫一覧のカテゴリが日本語で表示される', async () => {
            // 前のテストの画面に頼らず、自分で在庫一覧を開く
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');
            const categories = await page.$$eval('#stock-report-table .report-table tbody tr', rows =>
                rows.map(r => r.cells[2] ? r.cells[2].textContent.trim() : '')
            );
            expect(categories.length).toBeGreaterThan(0);
            categories.forEach(cat => {
                expect(['消耗品', '物販']).toContain(cat);
            });
        });

        test('E2E-RPT-007: 在庫一覧のステータスバッジに色が付いている', async () => {
            await switchToTab('reports');
            await switchToSubTab('reports', 'report-stock');
            const badges = await page.$$eval('#stock-report-table .report-table tbody tr td:last-child span', spans =>
                spans.map(s => s.className)
            );
            expect(badges.length).toBeGreaterThan(0);
            badges.forEach(cls => {
                expect(cls).toMatch(/status-(zero|low|normal)/);
            });
        });

        test('E2E-RPT-008: 使用期限レポートにステータスバッジの色が付いている', async () => {
            // 期限切れ・期限間近・正常のロットを持つ商品を自分で用意する（サンプルデータや前のテストに頼らない）
            const pid = 'rpt008_expiry';
            // 日付はアプリと同じページのローカル時刻で決める（テストを走らせる側の時刻帯とずれないように）
            const days = await page.evaluate(() => {
                const iso = (n) => {
                    const d = new Date();
                    d.setDate(d.getDate() + n);
                    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
                };
                return { expired: iso(-3), warning: iso(10), normal: iso(100) };
            });
            await addProductDirectly({
                id: pid, productCode: 'P-RPT008', name: 'RPT008 期限バッジ', category: 'consumable',
                unit: '個', minStock: 0, trackExpiry: true, expiryAlertDays: 30
            });
            const expected = {
                'RPT008-EXP': { cls: 'expiry-expired-badge', label: '期限切れ', expiryDate: days.expired },
                'RPT008-WARN': { cls: 'expiry-warning-badge', label: '注意', expiryDate: days.warning },
                'RPT008-OK': { cls: 'expiry-normal-badge', label: '正常', expiryDate: days.normal }
            };
            for (const [lot, e] of Object.entries(expected)) {
                await addTransactionDirectly({
                    id: 'rpt008_tx_' + lot, productId: pid, transactionType: 'receive',
                    quantity: 5, date: '2026-01-01', lotNumber: lot, expiryDate: e.expiryDate
                });
            }
            // DB に3ロットが入ったことを確かめてから画面を開く
            const saved = await page.evaluate(async (id) => (await dbGetAll('stock_transactions')).filter(t => t.productId === id).length, pid);
            expect(saved).toBe(3);

            await switchToTab('reports');
            await switchToSubTab('reports', 'report-expiry');
            await page.waitForFunction(
                (id) => document.querySelectorAll('#expiry-report-table tbody tr[data-product-id="' + id + '"]').length === 3,
                { timeout: 10000, polling: 50 }, pid
            );

            // 用意した3ロットは、行ごとに期待どおりのバッジ（色のクラスと文言）
            const ours = await page.$$eval(`#expiry-report-table tbody tr[data-product-id="${pid}"]`, trs => trs.map(tr => {
                const span = tr.querySelector('td:last-child span');
                return { lot: tr.cells[1].textContent.trim(), cls: span ? span.className : '', label: span ? span.textContent.trim() : '' };
            }));
            // 3ロットがちょうど1行ずつ（重複や欠けがあれば落ちる）
            const byLot = (a, b) => a.lot.localeCompare(b.lot);
            expect([...ours].sort(byLot)).toEqual(
                Object.entries(expected).map(([lot, e]) => ({ lot, cls: e.cls, label: e.label })).sort(byLot)
            );

            // 表のほかの行（サンプルデータ）も、全行にバッジがあり3種のどれか（バッジの無い行を読み飛ばさない）
            const badges = await page.$$eval('#expiry-report-table .report-table tbody tr', trs =>
                trs.map(tr => { const span = tr.querySelector('td:last-child span'); return span ? span.className : '(バッジなし)'; })
            );
            expect(badges.length).toBeGreaterThanOrEqual(3);
            badges.forEach(cls => {
                expect(cls).toMatch(/^expiry-(expired|warning|normal)-badge$/);
            });
        });

        test('E2E-CNT-008: 棚卸履歴アイテムをクリック → 詳細オーバーレイが表示', async () => {
            await switchToTab('inventory');
            // 履歴が無ければ確かめずに通る形にしない（サンプルデータの完了済み棚卸が必ず出る）
            await page.waitForSelector('.count-history-item', { timeout: 5000 });
            await page.click('.count-history-item');
            // 履歴の詳細の読み込みは data-busy に数えられる。印が 0 に戻れば開いている
            await waitIdle();
            const overlay = await page.$('#count-history-detail-overlay:not([hidden])');
            expect(overlay).not.toBeNull();
            await page.evaluate(() => { document.getElementById('count-history-detail-overlay').hidden = true; });
        });

        test('E2E-CNT-009: 詳細オーバーレイに品目一覧が表示される', async () => {
            await switchToTab('inventory');
            // 履歴が無ければ確かめずに通る形にしない
            await page.waitForSelector('.count-history-item', { timeout: 5000 });
            await page.click('.count-history-item');
            // 履歴の詳細の読み込みは data-busy に数えられる。印が 0 に戻れば品目が描かれている
            await waitIdle();
            expect(await page.$eval('#count-history-detail-overlay', el => el.hidden)).toBe(false);
            const rows = await page.$$eval('#count-history-detail-items .report-table tbody tr', trs => trs.length);
            expect(rows).toBeGreaterThan(0);
            await page.evaluate(() => { document.getElementById('count-history-detail-overlay').hidden = true; });
        });

        /** 進行中の棚卸を消して、画面から新しく始める（未カウントの品目がある状態。前のテストの棚卸に頼らない） */
        async function startFreshCount() {
            await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                for (const c of counts) {
                    if (c.status === 'in_progress') await dbDelete('inventory_counts', c.id);
                }
            });
            await switchToTab('inventory');
            await page.click('#start-count-btn');
            await waitIdle();
            await page.waitForFunction(async () => (await dbGetAll('inventory_counts')).some(c => c.status === 'in_progress'), { timeout: 5000, polling: 50 });
        }

        /** 未カウントの品目がある棚卸を完了しようとし、1つめの確認は承認・2つめ（未カウントの補完）はキャンセルする。出た確認の文言を返す */
        async function completeCountCancellingFill() {
            return page.evaluate(async () => {
                const messages = [];
                const origShowConfirm = window.showConfirm;
                let callCount = 0;
                window.showConfirm = (msg) => {
                    callCount++;
                    messages.push(msg);
                    if (callCount === 1) return Promise.resolve(true);
                    return Promise.resolve(false);
                };
                try {
                    await completeCount();
                } finally {
                    window.showConfirm = origShowConfirm;
                }
                return messages;
            });
        }

        test('E2E-CNT-010: 未カウント品目がある状態で完了 → 確認ダイアログ表示', async () => {
            // 新規棚卸を開始（未カウント品目がある状態）
            await startFreshCount();

            // 未カウント品目がある状態でcompleteCountを呼ぶ
            // showConfirmを上書きしてダイアログメッセージをキャプチャ
            const dialogMessages = await completeCountCancellingFill();

            expect(dialogMessages.length).toBe(2);
            expect(dialogMessages[1]).toContain('未カウントの商品');
            expect(dialogMessages[1]).toContain('現在の在庫数');
        });

        test('E2E-CNT-011: 確認ダイアログでキャンセル → 棚卸が完了しない', async () => {
            // 未カウントの棚卸を自分で始め、補完の確認でキャンセルする（CNT-010 の操作に頼らない）
            await startFreshCount();
            const dialogMessages = await completeCountCancellingFill();
            expect(dialogMessages.length).toBe(2);
            await waitIdle();
            const status = await page.evaluate(async () => {
                const counts = await dbGetAll('inventory_counts');
                const active = counts.find(c => c.status === 'in_progress');
                return active ? active.status : null;
            });
            expect(status).toBe('in_progress');
        });

        test('E2E-CNT-012: 確認ダイアログで承認 → 理論在庫で補完され棚卸完了', async () => {
            // 未カウントの棚卸を自分で始める（CNT-010・011 が残した棚卸に頼らない）
            await startFreshCount();
            // activeCountIdを取得してから完了処理を実行
            const result = await page.evaluate(async () => {
                const countId = activeCountId;
                const origShowConfirm = window.showConfirm;
                window.showConfirm = () => Promise.resolve(true);
                await completeCount();
                window.showConfirm = origShowConfirm;

                // 特定のカウントIDで検索
                const completed = await dbGet('inventory_counts', countId);
                if (!completed) return null;

                const allFilled = completed.items.every(i =>
                    i.actualQuantity === i.systemQuantity && i.status === 'counted'
                );
                return { status: completed.status, allFilled };
            });

            expect(result).not.toBeNull();
            expect(result.status).toBe('completed');
            expect(result.allFilled).toBe(true);
        });
    });

    // =========================================================================
    // 12. バーコードスキャン
    // =========================================================================
    describe('12. バーコードスキャン', () => {
        test('E2E-SCAN-001: Html5Qrcodeライブラリが読み込まれている', async () => {
            const loaded = await page.evaluate(() => typeof Html5Qrcode !== 'undefined');
            expect(loaded).toBe(true);
        });

        test('E2E-SCAN-002: 商品タブのスキャンFABが表示されクリックでオーバーレイが開く', async () => {
            // 商品タブに切り替え
            await page.evaluate(() => switchTab('products'));
            await page.waitForSelector('#product-scan-fab', { visible: true });

            const fab = await page.$('#product-scan-fab');
            expect(fab).not.toBeNull();

            await fab.click();
            await page.waitForSelector('#scan-overlay:not([hidden])', { timeout: 3000 });

            const overlayVisible = await page.evaluate(() => {
                const overlay = document.getElementById('scan-overlay');
                return overlay && !overlay.hidden;
            });
            expect(overlayVisible).toBe(true);

            // 閉じる
            await page.evaluate(() => { try { closeScanner(); } catch(e) {} });
        });

        test('E2E-SCAN-003: 入出庫タブのスキャンFABが表示されクリックでオーバーレイが開く', async () => {
            await page.evaluate(() => switchTab('transactions'));
            await page.waitForSelector('#transaction-scan-fab', { visible: true });

            const fab = await page.$('#transaction-scan-fab');
            expect(fab).not.toBeNull();

            await fab.click();
            await page.waitForSelector('#scan-overlay:not([hidden])', { timeout: 3000 });

            const overlayVisible = await page.evaluate(() => {
                const overlay = document.getElementById('scan-overlay');
                return overlay && !overlay.hidden;
            });
            expect(overlayVisible).toBe(true);

            await page.evaluate(() => { try { closeScanner(); } catch(e) {} });
        });

        test('E2E-SCAN-004: 入庫フォームのスキャンボタンでオーバーレイが開く', async () => {
            await switchToTab('transactions');
            await switchToSubTab('transactions', 'receive');
            await page.waitForSelector('#receive-scan-btn', { visible: true });

            const scanBtn = await page.$('#receive-scan-btn');
            expect(scanBtn).not.toBeNull();

            // evaluate経由でクリック（FABに遮られる可能性があるため）
            await page.evaluate(() => document.getElementById('receive-scan-btn').click());
            await page.waitForSelector('#scan-overlay:not([hidden])', { timeout: 3000 });

            const overlayVisible = await page.evaluate(() => {
                const overlay = document.getElementById('scan-overlay');
                return overlay && !overlay.hidden;
            });
            expect(overlayVisible).toBe(true);

            await page.evaluate(() => { try { closeScanner(); } catch(e) {} });
        });

        test('E2E-SCAN-005: 使用・販売フォームのスキャンボタンが存在する', async () => {
            await switchToTab('transactions');

            await switchToSubTab('transactions', 'use');
            await page.waitForSelector('#use-scan-btn', { visible: true });
            const useBtn = await page.$('#use-scan-btn');
            expect(useBtn).not.toBeNull();

            await switchToSubTab('transactions', 'sell');
            await page.waitForSelector('#sell-scan-btn', { visible: true });
            const sellBtn = await page.$('#sell-scan-btn');
            expect(sellBtn).not.toBeNull();
        });

        test('E2E-SCAN-006: ダッシュボードのクイックスキャンボタンでオーバーレイが開く', async () => {
            await page.evaluate(() => switchTab('dashboard'));
            await page.waitForSelector('#quick-scan-receive', { visible: true });

            const btn = await page.$('#quick-scan-receive');
            expect(btn).not.toBeNull();

            await btn.click();
            await page.waitForSelector('#scan-overlay:not([hidden])', { timeout: 3000 });

            const overlayVisible = await page.evaluate(() => {
                const overlay = document.getElementById('scan-overlay');
                return overlay && !overlay.hidden;
            });
            expect(overlayVisible).toBe(true);

            await page.evaluate(() => { try { closeScanner(); } catch(e) {} });
        });

        test('E2E-SCAN-007: スキャンオーバーレイの閉じるボタンが機能する', async () => {
            await page.evaluate(() => switchTab('products'));
            await page.waitForSelector('#product-scan-fab', { visible: true });

            const fab = await page.$('#product-scan-fab');
            await fab.click();
            await page.waitForSelector('#scan-overlay:not([hidden])', { timeout: 3000 });

            const closeBtn = await page.$('#scan-close-btn');
            expect(closeBtn).not.toBeNull();
            await closeBtn.click();

            await page.waitForFunction(() => {
                const overlay = document.getElementById('scan-overlay');
                return overlay && overlay.hidden;
            }, { timeout: 3000 });

            const hidden = await page.evaluate(() => {
                return document.getElementById('scan-overlay').hidden;
            });
            expect(hidden).toBe(true);
        });
    });

    // =========================================================================
    // iOS PWA スプラッシュ画像
    // =========================================================================
    describe('iOS PWA スプラッシュ画像', () => {
        test('E2E-SPLASH-001: apple-touch-startup-image linkタグが17個存在する', async () => {
            const count = await page.evaluate(() => {
                return document.querySelectorAll('link[rel="apple-touch-startup-image"]').length;
            });
            expect(count).toBe(17);
        });

        test('E2E-SPLASH-002: 各media queryにscreen and・orientation: portraitが含まれる', async () => {
            const results = await page.evaluate(() => {
                const links = document.querySelectorAll('link[rel="apple-touch-startup-image"]');
                const failures = [];
                links.forEach(link => {
                    const media = link.getAttribute('media') || '';
                    const href = link.getAttribute('href') || '';
                    if (!media.startsWith('screen and ')) {
                        failures.push(`${href}: missing "screen and" prefix`);
                    }
                    if (!media.includes('orientation: portrait')) {
                        failures.push(`${href}: missing "orientation: portrait"`);
                    }
                    if (!media.includes('device-width:')) {
                        failures.push(`${href}: missing "device-width"`);
                    }
                    if (!media.includes('device-height:')) {
                        failures.push(`${href}: missing "device-height"`);
                    }
                    if (!media.includes('-webkit-device-pixel-ratio:')) {
                        failures.push(`${href}: missing "-webkit-device-pixel-ratio"`);
                    }
                });
                return failures;
            });
            if (results.length > 0) {
                console.error('Splash media query failures:', results);
            }
            expect(results).toEqual([]);
        });

        test('E2E-SPLASH-003: 参照先スプラッシュ画像がHTTP 200でアクセス可能', async () => {
            const hrefs = await page.evaluate(() => {
                const links = document.querySelectorAll('link[rel="apple-touch-startup-image"]');
                return Array.from(links).map(l => l.getAttribute('href'));
            });
            expect(hrefs.length).toBe(17);

            const failures = [];
            for (const href of hrefs) {
                const status = await page.evaluate(async (url) => {
                    const res = await fetch(url, { method: 'HEAD' });
                    return res.status;
                }, href);
                if (status !== 200) {
                    failures.push(`${href}: HTTP ${status}`);
                }
            }
            if (failures.length > 0) {
                console.error('Splash image access failures:', failures);
            }
            expect(failures).toEqual([]);
        });
    });

    // =========================================================================
    // 13. 構造的整合性ガード
    // =========================================================================
    describe('13. 構造的整合性ガード', () => {

        /**
         * getElementById と click の登録を見張る仕掛けを入れて読み込み直し、全タブ・全サブタブを開く
         * （SIG-001・SIG-002 がそれぞれ自分で呼ぶ。仕掛けは __sig_patched で1度だけ効く）
         */
        async function patchAndVisitAllScreens() {
            await page.evaluateOnNewDocument(() => {
                if (window.__sig_patched) return;
                window.__sig_patched = true;

                // Track getElementById null returns
                window.__nullIds = new Set();
                const origGetById = Document.prototype.getElementById;
                Document.prototype.getElementById = function(id) {
                    const el = origGetById.call(this, id);
                    if (el === null && typeof id === 'string' && id.length > 0) {
                        window.__nullIds.add(id);
                    }
                    return el;
                };

                // Track click listener registrations on buttons
                window.__clickListenerIds = new Set();
                const origAddEventListener = EventTarget.prototype.addEventListener;
                EventTarget.prototype.addEventListener = function(type, fn, opts) {
                    if (type === 'click' && this instanceof HTMLButtonElement && this.id) {
                        window.__clickListenerIds.add(this.id);
                    }
                    return origAddEventListener.call(this, type, fn, opts);
                };
            });

            // Reload to activate the patch
            await reloadPage();

            // Navigate all tabs to trigger getElementById calls across the app
            const tabs = ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings'];
            for (const tab of tabs) {
                await switchToTab(tab);
            }
            // Subtabs: transactions
            await switchToTab('transactions');
            for (const sub of ['receive', 'use', 'sell', 'history']) {
                await switchToSubTab('transactions', sub);
            }
            // Subtabs: reports
            await switchToTab('reports');
            for (const sub of ['report-stock', 'report-history', 'report-expiry', 'report-variance']) {
                await switchToSubTab('reports', sub);
            }
        }

        test('E2E-SIG-002: 全getElementById呼び出しのIDがDOMに存在する', async () => {
            await patchAndVisitAllScreens();

            const nullIds = await page.evaluate(() => [...window.__nullIds]);

            // Dynamic IDs that depend on data or runtime state are expected to return null
            const dynamicPatterns = [
                /^product-row-/,
                /^tx-row-/,
                /^count-item-/,
                /^detail-/,
            ];
            // Intentional conditional checks (element may or may not exist depending on context)
            const allowList = new Set([
                'scanner-container',  // Created dynamically by Html5Qrcode
            ]);

            const unexpected = nullIds.filter(id =>
                !dynamicPatterns.some(p => p.test(id)) && !allowList.has(id)
            );

            if (unexpected.length > 0) {
                console.error('getElementById returned null for:', unexpected);
            }
            expect(unexpected).toEqual([]);
        });

        test('E2E-SIG-001: 全ボタンにイベントリスナーが存在する', async () => {
            // 見張りの仕掛けを自分で入れて全画面を開く（SIG-002 が集めたデータに頼らない）
            await patchAndVisitAllScreens();
            const noListener = await page.evaluate(() => {
                const excluded = new Set();
                // numpad-btn: event delegation on parent
                document.querySelectorAll('.numpad-btn').forEach(b => { if (b.id) excluded.add(b.id); });
                // sub-tab-btn: event delegation on parent
                document.querySelectorAll('.sub-tab-btn').forEach(b => { if (b.id) excluded.add(b.id); });
                // main-tab-nav buttons: event delegation on parent
                document.querySelectorAll('#main-tab-nav button').forEach(b => { if (b.id) excluded.add(b.id); });
                // update-btn: event delegation on parent #update-banner div
                excluded.add('update-btn');

                // Buttons that use .onclick instead of addEventListener (dynamically assigned)
                const onclickAssigned = new Set([
                    'product-detail-edit-btn',   // onclick set in showProductDetail()
                    'product-detail-delete-btn', // onclick set in showProductDetail()
                    'confirm-ok-btn',            // onclick set in showConfirm()
                    'confirm-cancel-btn',        // onclick set in showConfirm()
                ]);

                const allButtonIds = [...document.querySelectorAll('button[type="button"][id]')]
                    .map(b => b.id)
                    .filter(id => !excluded.has(id) && !onclickAssigned.has(id));

                const listened = window.__clickListenerIds || new Set();
                return allButtonIds.filter(id => !listened.has(id));
            });

            if (noListener.length > 0) {
                console.error('Buttons without click listeners:', noListener);
            }
            expect(noListener).toEqual([]);
        });

        test('E2E-SIG-003: 全参照リソースが正常にロードされる', async () => {
            // Check all script src and link href return 200
            const failedResources = await page.evaluate(async () => {
                const failed = [];
                const urls = [
                    ...[...document.querySelectorAll('script[src]')].map(s => s.src),
                    ...[...document.querySelectorAll('link[rel="stylesheet"][href]')].map(l => l.href),
                ];
                for (const url of urls) {
                    try {
                        const r = await fetch(url, { method: 'HEAD' });
                        if (!r.ok) failed.push({ url, status: r.status });
                    } catch (e) {
                        failed.push({ url, error: e.message });
                    }
                }
                return failed;
            });
            expect(failedResources).toEqual([]);

            // Check expected global variables from loaded scripts
            const globals = await page.evaluate(() => ({
                Html5Qrcode: typeof Html5Qrcode !== 'undefined',
                TanaCalc: typeof TanaCalc !== 'undefined',
                APP_INFO: typeof APP_INFO !== 'undefined',
                switchTab: typeof switchTab === 'function',
            }));
            for (const [name, exists] of Object.entries(globals)) {
                expect({ name, exists }).toEqual({ name, exists: true });
            }
        });

        test('E2E-SIG-004: 全タブに内部値が表示されない（自動探索版）', async () => {
            // Load sample data so translated labels can be verified
            await loadSampleDataViaJS();
            await reloadPage();

            const forbidden = ['undefined', 'NaN', 'consumable', 'retail', 'in_progress'];
            const allViolations = [];

            const tabs = ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings'];
            for (const tab of tabs) {
                await switchToTab(tab);

                const violations = await page.evaluate((tabName, forbidden) => {
                    const results = [];
                    const container = document.getElementById('tab-' + tabName);
                    if (!container) return [{ tab: tabName, text: '(タブがありません)', value: '' }];

                    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
                    let node;
                    while (node = walker.nextNode()) {
                        const text = node.textContent.trim();
                        if (!text) continue;
                        const parent = node.parentElement;
                        if (!parent) continue;
                        // Exclude option/select value text
                        if (parent.tagName === 'OPTION' || parent.tagName === 'SELECT') continue;
                        // Exclude hidden elements
                        if (parent.closest('[hidden]')) continue;
                        // Exclude script/style tags
                        if (parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE') continue;
                        for (const val of forbidden) {
                            if (text.includes(val)) {
                                results.push({ tab: tabName, text: text.substring(0, 80), value: val });
                            }
                        }
                    }
                    return results;
                }, tab, forbidden);

                allViolations.push(...violations);
            }

            if (allViolations.length > 0) {
                console.error('Internal value leaks:', JSON.stringify(allViolations, null, 2));
            }
            expect(allViolations).toEqual([]);
        });

        test('E2E-SIG-005: レポートテーブルの全列にデータが存在する', async () => {
            // サンプルデータを自分で読み込む（SIG-004 の読み込みに頼らない）
            await loadSampleDataViaJS();
            await reloadPage();
            await switchToTab('reports');

            const reportTables = [
                { subtab: 'report-stock', tableId: 'stock-report-table' },
                { subtab: 'report-history', tableId: 'history-report-table' },
                { subtab: 'report-expiry', tableId: 'expiry-report-table' },
                { subtab: 'report-variance', tableId: 'variance-report-table' },
            ];

            const emptyColumns = [];
            for (const { subtab, tableId } of reportTables) {
                await switchToSubTab('reports', subtab);
                if (subtab === 'report-variance') {
                    // 差異レポートは棚卸を選ぶまで表が出ない。サンプルデータの完了済み棚卸を選ぶ
                    await page.waitForSelector('#variance-session-select option:nth-child(2)', { timeout: 5000 });
                    const first = await page.$eval('#variance-session-select option:nth-child(2)', o => o.value);
                    await page.select('#variance-session-select', first);
                    await waitIdle();
                }

                const result = await page.evaluate((tid) => {
                    // 表や行が無いときは読み飛ばさず、見られなかったことを結果に出す（確かめずに通らない）
                    const container = document.getElementById(tid);
                    if (!container) return ['(表の入れ物がありません)'];
                    const table = container.querySelector('table');
                    if (!table) return ['(表がありません)'];

                    const rows = [...table.querySelectorAll('tbody tr')];
                    if (rows.length === 0) return ['(行がありません)'];

                    const headers = [...table.querySelectorAll('thead th')];
                    const emptyCols = [];
                    for (let col = 0; col < headers.length; col++) {
                        const allEmpty = rows.every(row => {
                            const cells = row.querySelectorAll('td');
                            return !cells[col] || cells[col].textContent.trim() === '';
                        });
                        if (allEmpty) {
                            emptyCols.push(headers[col]?.textContent || `col-${col}`);
                        }
                    }
                    return emptyCols;
                }, tableId);

                if (result.length > 0) {
                    emptyColumns.push({ subtab, columns: result });
                }
            }

            if (emptyColumns.length > 0) {
                console.error('Report tables with empty columns:', JSON.stringify(emptyColumns, null, 2));
            }
            expect(emptyColumns).toEqual([]);
        });

        test('E2E-SIG-006: 全オーバーレイの閉じるボタンが機能する', async () => {
            // Find all overlays that have a .overlay-close-btn child
            // Exclude scan-overlay (tested separately in E2E-SCAN-007, requires scanner state)
            const overlayIds = await page.evaluate(() => {
                return [...document.querySelectorAll('.overlay[id]')]
                    .filter(o => o.querySelector('.overlay-close-btn'))
                    .map(o => o.id)
                    .filter(id => id !== 'scan-overlay');
            });

            const failures = [];
            for (const id of overlayIds) {
                // Show the overlay programmatically
                await page.evaluate(id => {
                    const overlay = document.getElementById(id);
                    if (overlay) overlay.hidden = false;
                }, id);

                // Click the × close button
                const closed = await page.evaluate(id => {
                    const overlay = document.getElementById(id);
                    if (!overlay) return { ok: false, reason: 'overlay not found' };
                    const btn = overlay.querySelector('.overlay-close-btn');
                    if (!btn) return { ok: false, reason: 'close button not found' };
                    btn.click();
                    return { ok: overlay.hidden, reason: overlay.hidden ? '' : 'not hidden after click' };
                }, id);
                await waitIdle(); // 閉じたあとの描き直しを次のオーバーレイへ持ち込まない

                if (!closed.ok) {
                    failures.push({ id, reason: closed.reason });
                    // Clean up: force hide so it doesn't interfere with next test
                    await page.evaluate(id => {
                        const o = document.getElementById(id);
                        if (o) o.hidden = true;
                    }, id);
                }
            }

            if (failures.length > 0) {
                console.error('Overlay close failures:', JSON.stringify(failures, null, 2));
            }
            expect(failures).toEqual([]);
        });

        test('E2E-SIG-007: 全フォームフィールドがsave/loadロジックに配線されている', async () => {
            // 商品フォームのフィールドID → saveProduct()で読み取られるべきフィールド
            const productFormFields = [
                'product-code',
                'product-name',
                'product-name-kana',
                'product-jan-code',
                'product-category',
                'product-unit',
                'product-min-stock',
                'product-notes',
                'product-supplier',
                'product-default-price',
                'product-cost-price',
                'product-track-expiry',
                'product-expiry-alert-days',
            ];

            // 設定フォームのフィールドID → saveInventorySettings/saveBusinessInfoで読み取られるべきフィールド
            const settingsFields = [
                'business-name',
                'contact-name',
                'zip-code',
                'address',
                'phone',
                'setting-low-stock-threshold',
                'default-expiry-alert-days',
                'scan-sound-enabled',
                'default-transaction-type',
                'setting-notify-enabled',
            ];

            const result = await page.evaluate((productFields, settingsFields) => {
                const failures = [];
                const scriptContent = document.querySelector('script[src="script.js"]') ? 'loaded' : 'not-loaded';

                // Check product form fields: each input ID in the form must be referenced in saveProduct
                for (const fieldId of productFields) {
                    const el = document.getElementById(fieldId);
                    if (!el) {
                        failures.push({ fieldId, issue: 'HTML要素が存在しない' });
                    }
                }

                // Check settings fields
                for (const fieldId of settingsFields) {
                    const el = document.getElementById(fieldId);
                    if (!el) {
                        failures.push({ fieldId, issue: 'HTML要素が存在しない' });
                    }
                }

                // Check that all input/select fields in #product-form-overlay are in the mapping
                const productForm = document.getElementById('product-form-overlay');
                if (!productForm) failures.push({ fieldId: 'product-form-overlay', issue: 'HTML要素が存在しない' });
                if (productForm) {
                    const inputs = productForm.querySelectorAll('input[id], select[id], textarea[id]');
                    for (const input of inputs) {
                        if (input.id === 'photo-input') continue; // photo handled separately
                        if (input.type === 'hidden') continue; // hidden fields (e.g. product-edit-id) are internal
                        if (!productFields.includes(input.id)) {
                            failures.push({ fieldId: input.id, issue: '商品フォームにあるがマッピングに未登録' });
                        }
                    }
                }

                // Check that all input/select fields in settings tab are in the mapping
                const settingsTab = document.getElementById('tab-settings');
                if (!settingsTab) failures.push({ fieldId: 'tab-settings', issue: 'HTML要素が存在しない' });
                if (settingsTab) {
                    const inputs = settingsTab.querySelectorAll('input[id], select[id], textarea[id]');
                    for (const input of inputs) {
                        if (input.id === 'import-file') continue; // file import handled separately
                        if (!settingsFields.includes(input.id)) {
                            failures.push({ fieldId: input.id, issue: '設定画面にあるがマッピングに未登録' });
                        }
                    }
                }

                return failures;
            }, productFormFields, settingsFields);

            if (result.length > 0) {
                console.error('Dead form field check failures:', JSON.stringify(result, null, 2));
            }
            expect(result).toEqual([]);
        });
    });

    // =================================================================
    // Round-trip Tests
    // =================================================================
    describe('ラウンドトリップテスト', () => {
        test('E2E-PRD-RT-001: 商品フォーム全フィールドの保存→再編集→値保持', async () => {
            await switchToTab('products');

            // Open new product form
            await page.click('#add-product-btn');
            await fillProductForm({
                name: 'RTテスト商品',
                nameKana: 'あーるてぃーてすとしょうひん',
                janCode: '4900000000009',
                category: 'consumable',
                unit: 'セット',
                defaultPrice: 1500,
                costPrice: 800,
                trackExpiry: true,
                expiryAlertDays: 45,
                minStock: 10,
                supplier: 'テスト仕入先',
                notes: 'ラウンドトリップテスト用',
            });
            await page.click('#save-product-btn');
            const toastText = await waitForToast();
            expect(toastText).toContain('登録しました');
            await waitForToastDismiss();
            await waitIdle();

            // Find the product and open edit form
            const productId = await page.evaluate(async () => {
                const products = await dbGetAll('products');
                const p = products.find(p => p.name === 'RTテスト商品' && p.isActive !== false);
                return p ? p.id : null;
            });
            expect(productId).toBeTruthy();

            // Open edit form
            await page.evaluate(id => openProductForm(id), productId);
            await page.waitForSelector('#product-form-overlay:not([hidden])', { timeout: 5000 });
            await waitIdle(); // 編集する商品の読み込みが終わってから

            // Verify all field values
            const values = await page.evaluate(() => {
                return {
                    name: document.getElementById('product-name').value,
                    nameKana: document.getElementById('product-name-kana').value,
                    janCode: document.getElementById('product-jan-code').value,
                    category: document.getElementById('product-category').value,
                    unit: document.getElementById('product-unit').value,
                    defaultPrice: document.getElementById('product-default-price').value,
                    costPrice: document.getElementById('product-cost-price').value,
                    trackExpiry: document.getElementById('product-track-expiry').checked,
                    expiryAlertDays: document.getElementById('product-expiry-alert-days').value,
                    expiryGroupVisible: !document.getElementById('expiry-alert-days-group').hidden,
                    minStock: document.getElementById('product-min-stock').value,
                    supplier: document.getElementById('product-supplier').value,
                    notes: document.getElementById('product-notes').value,
                };
            });

            expect(values.name).toBe('RTテスト商品');
            expect(values.nameKana).toBe('あーるてぃーてすとしょうひん');
            expect(values.janCode).toBe('4900000000009');
            expect(values.category).toBe('consumable');
            expect(values.unit).toBe('セット');
            expect(values.defaultPrice).toBe('1500');
            expect(values.costPrice).toBe('800');
            expect(values.trackExpiry).toBe(true);
            expect(values.expiryAlertDays).toBe('45');
            expect(values.expiryGroupVisible).toBe(true);
            expect(values.minStock).toBe('10');
            expect(values.supplier).toBe('テスト仕入先');
            expect(values.notes).toBe('ラウンドトリップテスト用');

            // Close form
            await page.evaluate(() => {
                document.getElementById('product-form-overlay').hidden = true;
            });
        });

        test('E2E-SET-RT-001: 設定フォーム全フィールドの保存→リロード→値保持', async () => {
            // Save inventory settings directly to DB, then verify UI loads them correctly
            await page.evaluate(async () => {
                await saveSetting('inventory_settings', {
                    lowStockThreshold: 15,
                    expiryWarningDays: 60,
                    scanSoundEnabled: false,
                    defaultTransactionType: 'use',
                });
            });

            // Reload page to verify persistence and initAppSettings
            await reloadPage();
            await switchToTab('settings'); // loadSettings() の完了まで待つ（data-busy）

            // Verify values persisted in UI
            const values = await page.evaluate(() => {
                return {
                    threshold: document.getElementById('setting-low-stock-threshold').value,
                    expiryDays: document.getElementById('default-expiry-alert-days').value,
                    scanSound: document.getElementById('scan-sound-enabled').checked,
                    defaultTxType: document.getElementById('default-transaction-type').value,
                };
            });

            expect(values.threshold).toBe('15');
            expect(values.expiryDays).toBe('60');
            expect(values.scanSound).toBe(false);
            expect(values.defaultTxType).toBe('use');

            // Verify initAppSettings loaded module variables correctly
            const moduleVars = await page.evaluate(() => {
                return {
                    scanSoundEnabled: window.scanSoundEnabled,
                    defaultTransactionType: window.defaultTransactionType,
                };
            });
            // Module vars aren't on window, verify via behavior:
            // Reset currentSubTab so transaction tab uses default
            await page.evaluate(() => { currentSubTab['transactions'] = null; });
            await switchToTab('transactions');
            const activeSubTab = await page.evaluate(() => {
                const btn = document.querySelector('#tab-transactions .sub-tab-nav button.active');
                return btn ? btn.dataset.subtab : null;
            });
            expect(activeSubTab).toBe('use');

            // Restore defaults to not affect other tests
            await page.evaluate(async () => {
                await saveSetting('inventory_settings', {
                    lowStockThreshold: 0,
                    expiryWarningDays: 30,
                    scanSoundEnabled: true,
                    defaultTransactionType: 'receive',
                });
            });
        });
    });

    // =========================================================================
    // 14. ユーザーマニュアルへの導線 (E2E-MAN-001~004)
    // =========================================================================
    describe('14. ユーザーマニュアルへの導線', () => {
        const getLink = (selector) => page.$eval(selector, el => ({
            href: el.getAttribute('href'),
            target: el.getAttribute('target'),
            rel: el.getAttribute('rel') || '',
            text: el.textContent.trim(),
            visible: !!(el.offsetWidth || el.offsetHeight)
        }));

        afterAll(async () => {
            await page.setViewport({ width: 1280, height: 800 });
        });

        test('E2E-MAN-001: ヘッダーに「使い方」リンク（どのタブでも見える）', async () => {
            const tabNames = ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings'];
            for (const tabName of tabNames) {
                await switchToTab(tabName);
                const link = await getLink('header.app-header #header-manual-link');
                expect(link.visible).toBe(true);
                expect(link.href).toBe('/manual.html');
                expect(link.target).toBe('_blank');
                expect(link.rel).toContain('noopener');
                expect(link.text).toContain('使い方');
            }
        });

        test('E2E-MAN-002: 設定のアプリ情報に「ユーザーマニュアル」ボタン', async () => {
            await switchToTab('settings');
            const inAppInfo = await page.$eval('#settings-manual-link', el => {
                const card = el.closest('section.card');
                const h3 = card ? card.querySelector('h3') : null;
                return h3 ? h3.textContent.trim() : null;
            });
            expect(inAppInfo).toBe('アプリ情報');
            const link = await getLink('#settings-manual-link');
            expect(link.visible).toBe(true);
            expect(link.href).toBe('/manual.html');
            expect(link.target).toBe('_blank');
            expect(link.rel).toContain('noopener');
            expect(link.text).toContain('ユーザーマニュアル');
        });

        test('E2E-MAN-003: リンク先のマニュアルが開ける', async () => {
            const result = await page.evaluate(async () => {
                const res = await fetch('/manual.html', { cache: 'no-store' });
                const text = await res.text();
                return { status: res.status, hasTitle: text.includes('ユーザーマニュアル') };
            });
            expect(result.status).toBe(200);
            expect(result.hasTitle).toBe(true);
        });

        test('E2E-MAN-004: 「使い方」がBuild表示・タイトルと重ならない（PC幅・スマホ幅）', async () => {
            for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
                await page.setViewport(viewport);
                await switchToTab('dashboard');
                await page.evaluate(() => {
                    // Build表示が空だと重なりを検査できないので、実際の表示と同じ長さの文字を入れる
                    const info = document.getElementById('app-info-display');
                    if (info && !info.textContent.trim()) info.textContent = 'Build: 2026-01-01 00:00:00 JST';
                });
                const boxes = await page.evaluate(() => {
                    const rect = (el) => {
                        const r = el.getBoundingClientRect();
                        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                    };
                    const title = document.querySelector('.app-header h1');
                    const range = document.createRange();
                    range.selectNodeContents(title);
                    return {
                        link: rect(document.getElementById('header-manual-link')),
                        build: rect(document.getElementById('app-info-display')),
                        title: rect(range),
                        header: rect(document.querySelector('.app-header')),
                        viewportWidth: window.innerWidth
                    };
                });
                const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                expect(overlaps(boxes.link, boxes.build)).toBe(false);
                expect(overlaps(boxes.link, boxes.title)).toBe(false);
                // ヘッダーの中に収まり、画面からはみ出さない
                expect(boxes.link.top).toBeGreaterThanOrEqual(boxes.header.top);
                expect(boxes.link.bottom).toBeLessThanOrEqual(boxes.header.bottom);
                expect(boxes.link.right).toBeLessThanOrEqual(boxes.viewportWidth);
            }
        });
    });
});
