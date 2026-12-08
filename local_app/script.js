// =============================================================================
// Tana Inventory Management App - Main Application JavaScript
// =============================================================================
// Vanilla JS SPA: IndexedDB, UI interactions, tab switching, overlays
// Pure calculation functions are in tana.calc.js (accessed as window.TanaCalc)
// =============================================================================

'use strict';

// =============================================================================
// 1. Utilities
// =============================================================================

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

async function hashString(str) {
    const encoder = new TextEncoder();
    const data = encoder.encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// =============================================================================
// 2. Global State
// =============================================================================

let db = null;
let currentTab = 'dashboard';
let currentSubTab = {};
let editingProductId = null;
let activeCountId = null;
/** 進行中の棚卸を描いたときの品目（重複の行を選ぶとき、描いた後に変わっていないかを確かめる） */
let renderedCountItemsJson = '';
let scanCallback = null;
let confirmResolve = null;
let _pendingNotificationHash = null;
/** 浮く成功の知らせ（#toast-float）を消すタイマー */
let _toastTimer = null;
/** 帯（#toast）に出している知らせ（{ text, type, notify }）。出ていなければ null。notify はお知らせ（押すと開く） */
let _bandCurrent = null;
/** 帯が空くのを待っている知らせ。帯を閉じたら先頭から出す（上書きで知らせを消さない） */
let _bandQueue = [];
/** お知らせのトーストを押したときの処理（付いている間だけ）。別のトーストに置き換える・閉じるときは detachNotificationClick で外す */
let _notificationClickHandler = null;
let scanSoundEnabled = true;
let defaultTransactionType = 'receive';
/** 在庫設定の期限アラート日数（商品に日数が無いときに使う） */
let defaultExpiryAlertDays = 30;
/** 在庫設定の在庫不足アラート閾値（商品に最低在庫数が無いときの最低在庫数） */
let lowStockThreshold = 0;
/** 商品詳細で開いている商品の id */
let detailProductId = null;
/** 連打で同じ保存を2回走らせないための印 */
const busyActions = new Set();
/** 一覧の描画の世代（後から終わった古い描画で新しい一覧を上書きしない） */
const renderGenerations = {};

/** タブ・サブタブの名前（URL や設定から来た値はこの中だけ受け付ける） */
const TAB_NAMES = ['dashboard', 'products', 'transactions', 'inventory', 'reports', 'settings'];
const SUB_TAB_NAMES = {
    transactions: ['receive', 'use', 'sell', 'history'],
    reports: ['report-stock', 'report-history', 'report-expiry', 'report-variance'],
};
/** 初回起動を済ませた印（全削除の後にサンプルを戻さない） */
const INITIALIZED_KEY = 'app_initialized';

function esc(value) {
    return window.TanaCalc.escapeHtml(value);
}

/** 数として表示する（数でない値は 0。文字列を HTML に混ぜない） */
function num(value) {
    return (typeof value === 'number' && Number.isFinite(value)) ? value : 0;
}

/** 描画を始める。戻り値の関数が false なら、より新しい描画が始まっている */
function beginRender(key) {
    const gen = (renderGenerations[key] || 0) + 1;
    renderGenerations[key] = gen;
    return () => renderGenerations[key] === gen;
}

/**
 * 同じ操作を同時に1つだけ走らせる（連打・二重クリックの防止）
 * @param {string} key
 * @param {Function} fn - async
 * @param {HTMLElement} [button] - 処理中は押せなくする
 */
async function runExclusive(key, fn, button) {
    if (busyActions.has(key)) return undefined;
    busyActions.add(key);
    if (button) button.disabled = true;
    try {
        return await trackBusy(fn());
    } finally {
        busyActions.delete(key);
        if (button) button.disabled = false;
    }
}

/** 走っている読み込み・保存の数。<html data-busy> に写す（0 が「描き終わった」印。E2E はこれを待つ） */
let busyCount = 0;
function setBusy(delta) {
    busyCount += delta;
    document.documentElement.dataset.busy = String(busyCount);
}
/** 読み込み・保存の Promise を数えに入れる（終わったら、失敗しても数から外す） */
function trackBusy(promise) {
    setBusy(1);
    return Promise.resolve(promise).finally(() => setBusy(-1));
}

/** 写真を img に入れる（src はプロパティで入れ、表示してよい data URL だけ） */
function setImagePhoto(img, photo) {
    if (!img) return false;
    if (window.TanaCalc.isSafePhotoDataUrl(photo)) {
        img.src = photo;
        img.hidden = false;
        return true;
    }
    img.removeAttribute('src');
    img.hidden = true;
    return false;
}

/** 描いた HTML の中の写真の枠に、写真をプロパティで入れる */
function fillPhotos(container, photoById) {
    container.querySelectorAll('img[data-photo-key]').forEach(img => {
        const photo = photoById.get(img.dataset.photoKey);
        if (window.TanaCalc.isSafePhotoDataUrl(photo)) {
            img.src = photo;
        } else {
            img.replaceWith(Object.assign(document.createElement('div'), { className: img.className + ' product-thumb-placeholder' }));
        }
    });
}

// =============================================================================
// 3. IndexedDB Setup
// =============================================================================

/** DB の版上げが別のタブ（古い版）に止められているときの案内 */
const DB_BLOCKED_MESSAGE = '別のタブで古い版が開いています。そのタブを閉じるか、そのタブの「新しいバージョンが利用可能です」を押すと、ここは自動で開きます';

function openDB() {
    return new Promise((resolve, reject) => {
        // v2: 商品コードの索引を「一意でない」に変えた（削除済みの商品のコードで新規登録できるように。
        //     有効な商品どうしの重複は保存のトランザクションの中で確かめる）
        const request = indexedDB.open('TanaDB', 2);
        request.onupgradeneeded = (e) => {
            const database = e.target.result;
            const upgradeTx = e.target.transaction;
            // products store
            if (!database.objectStoreNames.contains('products')) {
                const store = database.createObjectStore('products', { keyPath: 'id' });
                store.createIndex('productCode', 'productCode', { unique: false });
                store.createIndex('janCode', 'janCode', { unique: false });
                store.createIndex('name', 'name', { unique: false });
                store.createIndex('nameKana', 'nameKana', { unique: false });
                store.createIndex('category', 'category', { unique: false });
                store.createIndex('isActive', 'isActive', { unique: false });
            } else if (e.oldVersion < 2) {
                const store = upgradeTx.objectStore('products');
                if (store.indexNames.contains('productCode')) store.deleteIndex('productCode');
                store.createIndex('productCode', 'productCode', { unique: false });
            }
            // stock_transactions store
            if (!database.objectStoreNames.contains('stock_transactions')) {
                const store = database.createObjectStore('stock_transactions', { keyPath: 'id' });
                store.createIndex('productId', 'productId', { unique: false });
                store.createIndex('transactionType', 'transactionType', { unique: false });
                store.createIndex('date', 'date', { unique: false });
                store.createIndex('lotNumber', 'lotNumber', { unique: false });
                store.createIndex('expiryDate', 'expiryDate', { unique: false });
            }
            // inventory_counts store
            if (!database.objectStoreNames.contains('inventory_counts')) {
                const store = database.createObjectStore('inventory_counts', { keyPath: 'id' });
                store.createIndex('countDate', 'countDate', { unique: false });
                store.createIndex('status', 'status', { unique: false });
            }
            // app_settings store
            if (!database.objectStoreNames.contains('app_settings')) {
                database.createObjectStore('app_settings', { keyPath: 'id' });
            }
        };
        request.onsuccess = (e) => {
            const database = e.target.result;
            // 待たされていた案内が出たままなら消す（開けたので）
            dismissBandText(DB_BLOCKED_MESSAGE);
            // 別のタブで新しい版が開かれたら、こちらは閉じて再読み込みを促す（相手の版上げを止めない）
            database.onversionchange = () => {
                database.close();
                showToast('新しい版が別のタブで開かれました。再読み込みしてください', 'error');
            };
            resolve(database);
        };
        request.onerror = (e) => reject(e.target.error);
        // 別のタブが古い版の DB を開いたまま（版上げを止めている）。そのタブが閉じるか読み込み直すと、この要求は続きから進む
        request.onblocked = () => showToast(DB_BLOCKED_MESSAGE, 'error');
    });
}

// =============================================================================
// 4. Generic CRUD Helpers
// =============================================================================

/**
 * 書き込みのトランザクションを1つ開き、完了（oncomplete）で解決する。
 * enqueue(tx, ctx) の中で要求を積む。読み取り→確認→書き込みを同じトランザクションで行うときは、
 * 要求の onsuccess を ctx.guard() で包み、続けられないときは ctx.abort(new Error('…')) で取り消す
 * （取り消したときは、その Error で reject する）。
 * @param {string|string[]} storeNames
 * @param {Function} enqueue - (tx, ctx) => result
 * @returns {Promise<*>} enqueue の戻り値か ctx.result
 */
function runWriteTx(storeNames, enqueue) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let abortError = null;
        const tx = db.transaction(storeNames, 'readwrite');
        const fail = (err) => {
            if (settled) return;
            settled = true;
            reject(abortError || err || new Error('保存が中断されました'));
        };
        const ctx = {
            result: undefined,
            abort(err) {
                if (!abortError) abortError = err;
                try { tx.abort(); } catch (e) { /* 既に終わっている */ }
            },
            guard(fn) {
                return (event) => {
                    try { fn(event); } catch (err) { ctx.abort(err); }
                };
            },
        };
        tx.oncomplete = () => { if (!settled) { settled = true; resolve(ctx.result); } };
        tx.onabort = () => fail(tx.error);
        tx.onerror = (event) => fail(event.target.error);
        try {
            const r = enqueue(tx, ctx);
            if (r !== undefined) ctx.result = r;
        } catch (err) {
            ctx.abort(err);
            fail(err);
        }
    });
}

function dbAdd(storeName, data) {
    return runWriteTx(storeName, (tx) => { tx.objectStore(storeName).add(data); return data.id; });
}

function dbUpdate(storeName, data) {
    return runWriteTx(storeName, (tx) => { tx.objectStore(storeName).put(data); return data.id; });
}

function dbGet(storeName, id) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = store.get(id);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
}

function dbGetAll(storeName) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
}

function dbDelete(storeName, id) {
    return runWriteTx(storeName, (tx) => { tx.objectStore(storeName).delete(id); });
}

function dbClear(storeName) {
    return runWriteTx(storeName, (tx) => { tx.objectStore(storeName).clear(); });
}

function dbGetByIndex(storeName, indexName, value) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const index = store.index(indexName);
        const request = index.getAll(value);
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
}

// =============================================================================
// 5. Settings Helpers
// =============================================================================

async function getSetting(key) {
    const record = await dbGet('app_settings', key);
    return record ? record.value : null;
}

async function saveSetting(key, value) {
    await dbUpdate('app_settings', { id: key, value: value });
}

// =============================================================================
// 6. Toast Notifications
// =============================================================================

/**
 * お知らせのトーストの「押すとお知らせを開く」処理を外す。本文を押したときしか外していなかったので、別のトーストに置き換えた後や × で閉じた後に
 * 出した別のトースト（保存の成功・エラー）を押すと、お知らせのページが開いて既読になり、エラーも消えた（2026-12-08。codex R1-1）
 */
function detachNotificationClick() {
    if (!_notificationClickHandler) return;
    document.getElementById('toast').removeEventListener('click', _notificationClickHandler);
    _notificationClickHandler = null;
}

/** 浮く成功の知らせを出しておく時間（ms） */
const FLOAT_TOAST_MS = 3000;

/**
 * 知らせを出す。error・info は .app-top の中の帯（#toast）に出し、× で閉じるまで残す。それ以外（success など短い知らせ）は
 * 画面の下に浮かせ（#toast-float・pointer-events: none）、3秒で消す。success を帯に入れると、出るときと消えるときに
 * 画面の中身が帯の高さぶんずれ、押そうとしたところがずれた（2026-12-08。BUG-034）
 */
function showToast(text, type) {
    if (type === 'error' || type === 'info') showBand({ text, type, notify: false });
    else showFloatToast(text, type);
}

function showFloatToast(text, type) {
    const el = document.getElementById('toast-float');
    document.getElementById('toast-float-text').textContent = text;
    el.className = 'toast-float ' + type;
    el.style.display = 'block';
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => { el.style.display = 'none'; }, FLOAT_TOAST_MS);
}

function sameBandItem(a, b) {
    return !!a && !!b && a.text === b.text && a.type === b.type && a.notify === b.notify;
}

/** いま帯に出ている知らせ。撮影の道具などが style で隠したときは、出ていないものとして扱う */
function shownBand() {
    return document.getElementById('toast').style.display === 'block' ? _bandCurrent : null;
}

/**
 * 帯に知らせを出す。出ていた別の知らせは消さずに待ちの先頭へ回し、閉じたら出し直す。帯の要素は1つなので、以前は後から来た知らせが
 * 前の知らせを上書きし、初回起動でサンプルの知らせとお知らせが続けて来ると片方が見られなかった（2026-12-08。BUG-033）
 */
function showBand(item) {
    const current = shownBand();
    const rest = _bandQueue.filter(q => !sameBandItem(q, item));
    _bandQueue = current && !sameBandItem(current, item) ? [current, ...rest.filter(q => !sameBandItem(q, current))] : rest;
    renderBand(item);
}

/** 待ちの後ろへ足す（同じ知らせは1つだけ） */
function enqueueBand(item) {
    if (sameBandItem(shownBand(), item) || _bandQueue.some(q => sameBandItem(q, item))) return;
    _bandQueue = [..._bandQueue, item];
}

function renderBand(item) {
    detachNotificationClick();
    placeBand();
    const el = document.getElementById('toast');
    document.getElementById('toast-text').textContent = item.text;
    el.className = 'toast ' + item.type + (item.notify ? ' clickable' : '');
    // 読み上げ: error はすぐ割り込む（role="alert"）。ほかは今の読み上げが終わってから（role="status"・aria-live="polite"）
    if (item.type === 'error') {
        el.setAttribute('role', 'alert');
        el.removeAttribute('aria-live');
    } else {
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
    }
    el.style.display = 'block';
    _bandCurrent = item;
    if (item.notify) {
        _notificationClickHandler = (e) => {
            if (e.target.id === 'toast-close') return;
            closeBand();
            openNotificationPage();
        };
        el.addEventListener('click', _notificationClickHandler);
    }
}

/** 帯を閉じ、待っている知らせがあれば次を出す */
function closeBand() {
    detachNotificationClick();
    document.getElementById('toast').style.display = 'none';
    _bandCurrent = null;
    const [next, ...rest] = _bandQueue;
    _bandQueue = rest;
    if (next) renderBand(next);
}

/** 文言が text の知らせを、帯からも待ちからも消す（出ていれば閉じて次を出す） */
function dismissBandText(text) {
    _bandQueue = _bandQueue.filter(q => q.text !== text);
    const current = shownBand();
    if (current && current.text === text) closeBand();
}

/** 窓（.overlay）の重なり順。z-index が同じなら、DOM で後ろにある窓が手前に描かれる */
function overlayZ(overlay) {
    return parseInt(getComputedStyle(overlay).zIndex, 10) || 0;
}

/**
 * 帯（#toast）の置き場を決める。窓（.overlay）が開いていれば、いちばん手前の窓の見出し（.overlay-header）の中の下端、見出しの無い窓
 * （スキャン・確認ダイアログ）は窓の中身の先頭に置く。窓が無ければ .app-top のタブの並びの下へ戻す。
 * .app-top は z-index: 100 の重なりの文脈なので、帯をそこに置いたまま窓（z-index 1500〜2000）を開くと、窓で出した error
 * （商品コードの重複・入力の検証の失敗・保存の失敗）が窓の後ろに隠れ、保存ボタンが反応しないように見えた（2026-12-08。codex R1-1）。
 * 要素ごと動かすので、順番待ち・お知らせのクリックの処理・読み上げの属性はそのまま効く
 */
function placeBand() {
    const toast = document.getElementById('toast');
    if (!toast) return;
    const open = [...document.querySelectorAll('.overlay')].filter(o => !o.hidden);
    const front = open.reduce((best, o) => (!best || overlayZ(o) >= overlayZ(best) ? o : best), null);
    if (!front) {
        const appTop = document.querySelector('.app-top');
        if (appTop.lastElementChild !== toast) appTop.appendChild(toast);
        return;
    }
    const content = front.querySelector('.overlay-content') || front;
    const header = content.querySelector(':scope > .overlay-header');
    if (header) {
        if (header.lastElementChild !== toast) header.appendChild(toast);
    } else if (content.firstElementChild !== toast) {
        content.insertBefore(toast, content.firstElementChild);
    }
}

function initToast() {
    document.getElementById('toast-close').addEventListener('click', closeBand);
    // 窓が開く・閉じる（hidden が変わる）たびに帯の置き場を合わせる。窓を開く・閉じる処理は場所ごとに書かれているので、1か所で見張る
    const observer = new MutationObserver(placeBand);
    document.querySelectorAll('.overlay').forEach(o => observer.observe(o, { attributes: true, attributeFilter: ['hidden'] }));
}

// =============================================================================
// 7. Confirm Dialog
// =============================================================================

/** 開いている確認ダイアログを閉じる関数（新しいダイアログを開く前に、古いほうを「キャンセル」で閉じる） */
let closeActiveDialog = null;

/**
 * 確認ダイアログ。開いているダイアログがあれば、それをキャンセル扱いで閉じてから開く
 * （OK に処理を足し続けて、1回の OK で2つの処理が走ることを防ぐ）
 * @param {string} message
 * @param {object} [opts] - {withInput: true} で「削除」の入力欄つき。戻り値は入力した文字列（キャンセルは null）
 * @returns {Promise<boolean|string|null>}
 */
function showConfirm(message, opts) {
    const withInput = !!(opts && opts.withInput);
    if (closeActiveDialog) closeActiveDialog();
    return new Promise((resolve) => {
        const dialog = document.getElementById('confirm-dialog');
        const messageEl = document.getElementById('confirm-message');
        const okBtn = document.getElementById('confirm-ok-btn');
        const cancelBtn = document.getElementById('confirm-cancel-btn');

        if (!dialog || !messageEl) {
            if (withInput) resolve(window.prompt(message));
            else resolve(window.confirm(message));
            return;
        }

        messageEl.textContent = message;
        if (withInput) {
            messageEl.appendChild(document.createElement('br'));
            const input = document.createElement('input');
            input.type = 'text';
            input.id = 'confirm-delete-input';
            input.className = 'form-input';
            input.placeholder = '削除';
            messageEl.appendChild(input);
        }
        dialog.hidden = false;

        const finish = (value) => {
            okBtn.removeEventListener('click', handleOk);
            cancelBtn.removeEventListener('click', handleCancel);
            dialog.hidden = true;
            closeActiveDialog = null;
            confirmResolve = null;
            resolve(value);
        };
        const handleOk = () => {
            if (withInput) {
                const input = document.getElementById('confirm-delete-input');
                finish(input ? input.value.trim() : '');
            } else {
                finish(true);
            }
        };
        const handleCancel = () => finish(withInput ? null : false);

        closeActiveDialog = handleCancel;
        confirmResolve = resolve;
        okBtn.addEventListener('click', handleOk);
        cancelBtn.addEventListener('click', handleCancel);
    });
}

// =============================================================================
// 8. Tab Switching
// =============================================================================

function switchTab(tabName) {
    if (!TAB_NAMES.includes(tabName)) tabName = 'dashboard';
    currentTab = tabName;

    // Hide all tab contents
    document.querySelectorAll('.tab-content').forEach(el => {
        el.hidden = true;
    });

    // Show target tab
    const targetTab = document.getElementById('tab-' + tabName);
    if (targetTab) {
        targetTab.hidden = false;
    }

    // Update nav button active states
    document.querySelectorAll('#main-tab-nav button').forEach(btn => {
        if (btn.dataset.tab === tabName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // Load tab data
    const loaders = {
        dashboard: () => loadDashboard(),
        products: () => loadProducts(),
        transactions: () => loadTransactionTab(),
        inventory: () => loadInventoryTab(),
        reports: () => loadReports(currentSubTab['reports'] || 'report-stock'),
        settings: () => loadSettings(),
    };
    trackBusy(loaders[tabName]()).catch(err => console.error('Failed to load tab:', err));

    // Update URL without reload
    const url = new URL(window.location);
    url.searchParams.set('tab', tabName);
    window.history.replaceState({}, '', url);
}

/**
 * サブタブの表示を切り替える（表示だけ。読み込みは呼ぶ側が行う）
 * @returns {string} 実際に表示したサブタブ名（知らない名前は先頭のサブタブにする）
 */
/**
 * サブタブを切り替え、その中身を読み込む（レポート・取引履歴）。
 * 表示だけを替えたいとき（読み込みの処理の中から呼ぶとき）は showSubTab を使う
 * @returns {string} 実際に表示したサブタブ名
 */
function switchSubTab(parentTab, subTabName) {
    const shown = showSubTab(parentTab, subTabName);
    if (parentTab === 'reports') {
        trackBusy(loadReports(shown)).catch(err => console.error('Failed to load report:', err));
    } else if (parentTab === 'transactions' && shown === 'history') {
        trackBusy(loadTransactionHistory()).catch(err => console.error('Failed to load history:', err));
    }
    return shown;
}

/** サブタブの表示だけを替える。名前は許可リストで確かめる */
function showSubTab(parentTab, subTabName) {
    const allowed = SUB_TAB_NAMES[parentTab] || [];
    if (!allowed.includes(subTabName)) subTabName = allowed[0];
    currentSubTab[parentTab] = subTabName;

    const parentEl = document.getElementById('tab-' + parentTab);
    if (parentEl) {
        parentEl.querySelectorAll('.subtab-content').forEach(el => {
            el.hidden = true;
        });
        const targetSubTab = document.getElementById('subtab-' + subTabName);
        if (targetSubTab) {
            targetSubTab.hidden = false;
        }
        parentEl.querySelectorAll('.sub-tab-nav button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.subtab === subTabName);
        });
    }
    return subTabName;
}

// =============================================================================
// 9. Product Management
// =============================================================================

async function loadProducts() {
    const isCurrent = beginRender('products');
    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    if (!isCurrent()) return;
    const activeProducts = products.filter(p => p.isActive !== false);

    // Get search and filter values
    const searchInput = document.getElementById('product-search');
    const categoryFilter = document.getElementById('product-category-filter');
    const searchQuery = searchInput ? searchInput.value.trim().toLowerCase() : '';
    const categoryValue = categoryFilter ? categoryFilter.value : '';

    const stockMap = window.TanaCalc.buildStockMap(transactions);
    const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');

    // Apply filters
    let filtered = activeProducts;
    if (searchQuery) {
        filtered = filtered.filter(p =>
            lower(p.name).includes(searchQuery) ||
            lower(p.nameKana).includes(searchQuery) ||
            lower(p.productCode).includes(searchQuery) ||
            lower(p.janCode).includes(searchQuery)
        );
    }
    if (categoryValue) {
        filtered = filtered.filter(p => p.category === categoryValue);
    }

    // Update category filter options
    if (categoryFilter) {
        const categories = [...new Set(activeProducts.map(p => p.category).filter(c => typeof c === 'string' && c))];
        const currentValue = categoryFilter.value;
        categoryFilter.innerHTML = '<option value="">全カテゴリ</option>';
        categories.sort().forEach(cat => {
            const option = document.createElement('option');
            option.value = cat;
            option.textContent = window.TanaCalc.getCategoryLabel(cat);
            categoryFilter.appendChild(option);
        });
        categoryFilter.value = currentValue;
    }

    // Render product list
    const listEl = document.getElementById('product-list');
    if (!listEl) return;

    const countEl = document.getElementById('product-count');
    if (countEl) {
        countEl.textContent = filtered.length + ' 件';
    }

    if (filtered.length === 0) {
        listEl.innerHTML = '<div class="empty-state"><p>商品が見つかりません</p></div>';
        return;
    }

    // Sort by name
    filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ja'));

    const photoById = new Map();
    let html = '';
    filtered.forEach((product, i) => {
        const stock = stockMap[product.id] || 0;
        photoById.set(String(i), product.photo);
        html += renderProductCard(product, stock, String(i));
    });
    listEl.innerHTML = html;
    fillPhotos(listEl, photoById);
}

/**
 * 商品カードの HTML。値はすべて escape し、写真は描いた後にプロパティで入れる（fillPhotos）
 * @param {object} product
 * @param {number} stock
 * @param {string} photoKey - fillPhotos で写真を引く鍵
 */
/** 在庫の状態（TanaCalc.getStockStatus）→ 在庫の表示のクラス */
const STOCK_STATUS_CLASS = { out: 'stock-out', low: 'stock-low', normal: 'stock-ok' };

function renderProductCard(product, stock, photoKey) {
    const TanaCalc = window.TanaCalc;
    const name = esc(product.name || '');
    const code = esc(product.productCode || '');
    const unit = esc(product.unit || '');
    const stockValue = num(stock);
    const stockClass = STOCK_STATUS_CLASS[TanaCalc.getStockStatus(stockValue, TanaCalc.resolveMinStock(product, lowStockThreshold))];

    const categoryLabel = esc(TanaCalc.getCategoryLabel(product.category));

    const photoHtml = TanaCalc.isSafePhotoDataUrl(product.photo)
        ? '<img alt="' + name + '" class="product-thumb" data-photo-key="' + esc(photoKey) + '" />'
        : '<div class="product-thumb product-thumb-placeholder"></div>';

    return '<div class="product-card" data-action="show-product" data-id="' + esc(product.id) + '">'
        + '<div class="product-card-photo">' + photoHtml + '</div>'
        + '<div class="product-card-info">'
        + '<div class="product-card-name">' + name + '</div>'
        + (categoryLabel ? '<span class="category-badge">' + categoryLabel + '</span>' : '')
        + '<div class="product-card-code">' + code + '</div>'
        + '</div>'
        + '<div class="product-card-stock">'
        + '<span class="stock-badge ' + stockClass + '">' + stockValue + ' ' + unit + '</span>'
        + '</div>'
        + '</div>';
}

function openProductForm(productId) {
    editingProductId = productId || null;

    const overlay = document.getElementById('product-form-overlay');
    const titleEl = document.getElementById('product-form-title');
    const form = document.getElementById('product-form');

    if (!overlay || !form) return;

    // Reset form
    form.reset();
    clearPhoto();
    const codeField = document.getElementById('product-code');
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        // 0 も値として入れる（|| '' だと 0 が空になる）
        if (el) el.value = (val === undefined || val === null) ? '' : val;
    };

    if (editingProductId) {
        // Edit mode: load product data
        titleEl.textContent = '商品編集';
        const openedFor = editingProductId;
        trackBusy(dbGet('products', editingProductId).then(product => {
            if (!product || editingProductId !== openedFor) return;
            setVal('product-code', product.productCode);
            setVal('product-name', product.name);
            setVal('product-name-kana', product.nameKana);
            setVal('product-jan-code', product.janCode);
            setVal('product-category', product.category);
            setVal('product-unit', product.unit);
            const resolvedMin = window.TanaCalc.resolveMinStock(product, lowStockThreshold);
            setVal('product-min-stock', resolvedMin);
            formMinStock = { shown: String(resolvedMin), own: !isBlankValue(product.minStock) };
            setVal('product-notes', product.notes);
            setVal('product-supplier', product.supplier);
            // 価格は小数も入る（取り込みと同じ規則）。指数表記（1e-7）にせず、読み戻せる形で入れる
            setVal('product-default-price', priceFieldValue(product.defaultPrice));
            setVal('product-cost-price', priceFieldValue(product.costPrice));

            const trackExpiryEl = document.getElementById('product-track-expiry');
            if (trackExpiryEl) trackExpiryEl.checked = product.trackExpiry === true;

            const resolvedDays = window.TanaCalc.resolveExpiryAlertDays(product, defaultExpiryAlertDays);
            setVal('product-expiry-alert-days', resolvedDays);
            formExpiryDays = { shown: String(resolvedDays), own: Number.isInteger(product.expiryAlertDays) };
            const expiryGroup = document.getElementById('expiry-alert-days-group');
            if (expiryGroup) expiryGroup.hidden = product.trackExpiry !== true;

            setPhotoPreview(product.photo);

            // Make product code field read-only in edit mode
            if (codeField) codeField.readOnly = true;
        }).catch(err => {
            console.error('Failed to load product:', err);
            showToast('商品の読み込みに失敗しました', 'error');
        }));
    } else {
        // New mode: 既存の P-NNNN の最大値＋1（1回だけ数える）
        titleEl.textContent = '商品登録';
        setVal('product-expiry-alert-days', defaultExpiryAlertDays);
        formExpiryDays = { shown: String(defaultExpiryAlertDays), own: false };
        setVal('product-min-stock', lowStockThreshold);
        formMinStock = { shown: String(lowStockThreshold), own: false };
        if (codeField) {
            codeField.value = '';
            codeField.readOnly = false;
            trackBusy(dbGetAll('products').then(products => {
                if (editingProductId !== null || overlay.hidden || codeField.value !== '') return;
                try {
                    codeField.value = window.TanaCalc.generateProductCode(products.map(p => p.productCode));
                } catch (err) {
                    showToast(err.message + '。商品コードを入力してください', 'error');
                }
            }).catch(err => console.error('Failed to generate product code:', err)));
        }
    }

    overlay.hidden = false;
}

function closeProductForm() {
    const overlay = document.getElementById('product-form-overlay');
    if (overlay) overlay.hidden = true;
    editingProductId = null;
}

/**
 * 数の入力欄を読む。空は emptyValue、整数でなければ error
 * @returns {{value?: number, error?: string}}
 */
function readIntField(id, label, emptyValue, max) {
    const el = document.getElementById(id);
    const raw = el ? el.value.trim() : '';
    if (raw === '') return { value: emptyValue };
    if (!/^\d+$/.test(raw) || Number(raw) > max) {
        return { error: label + 'は0〜' + max + 'の整数で入力してください' };
    }
    return { value: Number(raw) };
}

/** 価格の欄を読む（取り込みと同じ 0〜MAX_AMOUNT の数。小数も可）。空欄は 0 */
function readPriceField(id, label) {
    const el = document.getElementById(id);
    const r = window.TanaCalc.parsePriceInput(el ? el.value : '', label);
    if (r.error) return r;
    return { value: r.value === null ? 0 : r.value };
}

/** 保存してある価格を欄へ入れる文字列にする（数でなければ空欄） */
function priceFieldValue(value) {
    return (typeof value === 'number' && Number.isFinite(value)) ? window.TanaCalc.formatPlainNumber(value) : '';
}

function readProductForm() {
    const TanaCalc = window.TanaCalc;
    const getValue = (id) => {
        const el = document.getElementById(id);
        return el ? el.value.trim() : '';
    };
    // 空欄は期限アラート日数と同じく、そのときの既定（在庫不足アラート閾値）として読む
    const minStock = readIntField('product-min-stock', '最低在庫数', lowStockThreshold, TanaCalc.MAX_QUANTITY);
    const defaultPrice = readPriceField('product-default-price', '販売価格');
    const costPrice = readPriceField('product-cost-price', '仕入価格');
    const alertDays = readIntField('product-expiry-alert-days', '期限アラート日数', defaultExpiryAlertDays, TanaCalc.MAX_EXPIRY_ALERT_DAYS);
    const firstError = [minStock, defaultPrice, costPrice, alertDays].find(r => r.error);
    if (firstError) return { error: firstError.error };
    // 自前の日数を持たない商品で、欄が開いたときの値（＝既定）のままなら書き込まない（既定の変更に追従させる）
    const daysEl = document.getElementById('product-expiry-alert-days');
    const daysUntouched = !formExpiryDays.own && daysEl && daysEl.value.trim() === formExpiryDays.shown;
    // 最低在庫数も同じ。自前の値を持たず、欄が開いたときの値（＝閾値）のままなら書き込まない
    const minEl = document.getElementById('product-min-stock');
    const minUntouched = !formMinStock.own && minEl && minEl.value.trim() === formMinStock.shown;

    const trackExpiryEl = document.getElementById('product-track-expiry');
    return {
        data: {
            productCode: getValue('product-code'),
            name: getValue('product-name'),
            nameKana: getValue('product-name-kana'),
            janCode: getValue('product-jan-code'),
            category: getValue('product-category'),
            unit: getValue('product-unit') || '個',
            minStock: minUntouched ? undefined : minStock.value,
            notes: getValue('product-notes'),
            supplier: getValue('product-supplier'),
            defaultPrice: defaultPrice.value,
            costPrice: costPrice.value,
            trackExpiry: trackExpiryEl ? trackExpiryEl.checked : false,
            expiryAlertDays: daysUntouched ? undefined : alertDays.value,
            photo: currentPhotoData,
            isActive: true,
        },
    };
}

/**
 * 商品を保存する。商品コードの重複（有効な商品どうし）と、編集中の商品が別のタブで消えていないかを、
 * 書き込みと同じトランザクションの中で確かめる
 */
async function saveProduct() {
    const form = readProductForm();
    if (form.error) {
        showToast(form.error, 'error');
        return;
    }
    const productData = form.data;
    const result = window.TanaCalc.validateProduct(productData);
    if (!result.valid) {
        showToast(result.errors[0], 'error');
        return;
    }

    const editingId = editingProductId;
    const btn = document.getElementById('save-product-btn');
    await runExclusive('save-product', async () => {
        try {
            const now = new Date().toISOString();
            await runWriteTx('products', (tx, ctx) => {
                const store = tx.objectStore('products');
                const write = (existing) => {
                    const sameCode = store.index('productCode').getAll(productData.productCode);
                    sameCode.onsuccess = ctx.guard(() => {
                        const selfId = existing ? existing.id : null;
                        if (productData.productCode !== '' && sameCode.result.some(p => p.id !== selfId && p.isActive !== false)) {
                            throw new Error('その商品コードは既に使用されています');
                        }
                        if (existing) {
                            store.put({ ...existing, ...productData, updatedAt: now });
                        } else {
                            store.add({ ...productData, id: generateId(), createdAt: now, updatedAt: now });
                        }
                    });
                };
                if (editingId) {
                    const getReq = store.get(editingId);
                    getReq.onsuccess = ctx.guard(() => {
                        const existing = getReq.result;
                        if (!existing || existing.isActive === false) {
                            throw new Error('この商品は削除されています');
                        }
                        write(existing);
                    });
                } else {
                    write(null);
                }
            });
            showToast(editingId ? '商品を更新しました' : '商品を登録しました', 'success');
            closeProductForm();
            await loadProducts();
            if (currentTab === 'transactions') {
                await populateProductDropdowns();
            }
        } catch (err) {
            console.error('Failed to save product:', err);
            if (err && err.name === 'ConstraintError') {
                showToast('その商品コードは既に使用されています', 'error');
            } else {
                showToast((err && err.message && !err.name.match(/^(Unknown|Abort|Data|Transaction)/)) ? err.message : '保存に失敗しました', 'error');
            }
        }
    }, btn);
}

async function showProductDetail(productId) {
    const product = await dbGet('products', productId);
    if (!product) {
        showToast('商品が見つかりません', 'error');
        return;
    }
    if (product.isActive === false) {
        // 編集・削除のボタンが付いた画面は開かない（保存しても「削除されています」になるだけ）
        showToast('削除された商品です', 'info');
        return;
    }

    const TanaCalc = window.TanaCalc;

    const transactions = await dbGetByIndex('stock_transactions', 'productId', productId);
    const stock = TanaCalc.calculateCurrentStock(transactions);

    const overlay = document.getElementById('product-detail-overlay');
    const content = document.getElementById('product-detail-info');
    if (!overlay || !content) return;

    const photoHtml = TanaCalc.isSafePhotoDataUrl(product.photo)
        ? '<img alt="' + esc(product.name) + '" class="product-detail-photo" data-photo-key="detail" />'
        : '<div class="product-detail-photo product-thumb-placeholder"></div>';

    const minStock = TanaCalc.resolveMinStock(product, lowStockThreshold);
    const stockClass = STOCK_STATUS_CLASS[TanaCalc.getStockStatus(stock, minStock)];

    const categoryLabel = TanaCalc.getCategoryLabel(product.category);
    // 小数は丸めずに出す（toLocaleString は小数3桁で丸める）
    const yen = (v) => (num(v) ? TanaCalc.formatAmount(num(v)) + ' 円' : '-');

    const html = '<div class="product-detail">'
        + photoHtml
        + '<h2>' + esc(product.name) + '</h2>'
        + (product.nameKana ? '<p class="detail-kana">' + esc(product.nameKana) + '</p>' : '')
        + '<table class="detail-table">'
        + '<tr><th>商品コード</th><td>' + esc(product.productCode || '') + '</td></tr>'
        + '<tr><th>JANコード</th><td>' + esc(product.janCode || '') + '</td></tr>'
        + '<tr><th>カテゴリ</th><td>' + esc(categoryLabel) + '</td></tr>'
        + '<tr><th>単位</th><td>' + esc(product.unit || '個') + '</td></tr>'
        + '<tr><th>最低在庫数</th><td>' + minStock + '</td></tr>'
        + '<tr><th>仕入先</th><td>' + esc(product.supplier || '') + '</td></tr>'
        + '<tr><th>販売価格</th><td>' + yen(product.defaultPrice) + '</td></tr>'
        + '<tr><th>仕入価格</th><td>' + yen(product.costPrice) + '</td></tr>'
        + '<tr><th>期限管理</th><td>' + (product.trackExpiry ? 'あり' : 'なし') + '</td></tr>'
        + (product.trackExpiry ? '<tr><th>期限アラート日数</th><td>' + TanaCalc.resolveExpiryAlertDays(product, defaultExpiryAlertDays) + ' 日</td></tr>' : '')
        + '<tr><th>備考</th><td>' + esc(product.notes || '') + '</td></tr>'
        + '</table>'
        + '</div>';

    content.innerHTML = html;
    fillPhotos(content, new Map([['detail', product.photo]]));

    const stockEl = document.getElementById('product-detail-stock');
    if (stockEl) {
        stockEl.textContent = stock + ' ' + (typeof product.unit === 'string' && product.unit ? product.unit : '個');
        stockEl.className = 'detail-stock-value ' + stockClass;
    }

    // 編集・削除のボタンは静的な要素。いま開いている商品の id を持たせる（クリックは initEventListeners で拾う）
    detailProductId = product.id;
    overlay.hidden = false;
}

function closeProductDetail() {
    const overlay = document.getElementById('product-detail-overlay');
    if (overlay) overlay.hidden = true;
    detailProductId = null;
}

async function deleteProduct(productId) {
    const confirmed = await showConfirm('この商品を削除しますか？（在庫データは保持されます）');
    if (!confirmed) return;
    // 確認の後の書き込みと一覧の描き直しを「描き終わった」印（data-busy）に入れる（確認ダイアログの間は数えない）
    await trackBusy(removeProduct(productId));
}

async function removeProduct(productId) {
    try {
        await runWriteTx('products', (tx, ctx) => {
            const store = tx.objectStore('products');
            const req = store.get(productId);
            req.onsuccess = ctx.guard(() => {
                if (!req.result) throw new Error('商品が見つかりません');
                store.put({ ...req.result, isActive: false, updatedAt: new Date().toISOString() });
            });
        });
        showToast('商品を削除しました', 'success');
        closeProductDetail();
        await loadProducts();
    } catch (err) {
        console.error('Failed to delete product:', err);
        showToast(err && err.message === '商品が見つかりません' ? err.message : '削除に失敗しました', 'error');
    }
}

// Photo handling
// Photo handling
/** フォームで選んだ写真（data URL）。img の src から読み戻さない */
let currentPhotoData = '';
/** 商品フォームを開いたときの期限アラート日数（自前の値を持たない商品は、触れなければ書き込まない） */
let formExpiryDays = { shown: '', own: false };
/** 商品フォームを開いたときの最低在庫数（自前の値を持たない商品は、触れなければ書き込まない） */
let formMinStock = { shown: '', own: false };

/** 未設定（undefined・null・空文字）か */
function isBlankValue(v) {
    return v === undefined || v === null || v === '';
}

function setPhotoPreview(photo) {
    const preview = document.getElementById('photo-preview');
    currentPhotoData = setImagePhoto(preview, photo) ? photo : '';
    const clearBtn = document.getElementById('clear-photo-btn');
    if (clearBtn) clearBtn.hidden = !currentPhotoData;
}

function handlePhotoInput(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) {
        showToast('画像ファイルを選んでください', 'error');
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            // Compress image
            const canvas = document.createElement('canvas');
            const maxWidth = 400;
            let width = img.width;
            let height = img.height;

            if (width > maxWidth) {
                height = Math.round((height * maxWidth) / width);
                width = maxWidth;
            }

            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);

            setPhotoPreview(canvas.toDataURL('image/jpeg', 0.6));
        };
        img.onerror = () => showToast('画像を読み込めませんでした', 'error');
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function clearPhoto() {
    setPhotoPreview('');
    const fileInput = document.getElementById('photo-input');
    if (fileInput) fileInput.value = '';
}

function filterProducts() {
    trackBusy(loadProducts()).catch(err => console.error('Failed to load products:', err));
}

/** イベントから呼ぶ読み込みを数えに入れる（data-busy。E2E が描き終わりを待てるように） */
function tracked(loader) {
    return () => trackBusy(loader()).catch(err => console.error('Failed to load:', err));
}

// =============================================================================
// 10. Barcode Scanning
// =============================================================================

let html5QrcodeScanner = null;
let lastScanCode = '';
let lastScanTime = 0;
/** スキャナーの世代。閉じる・開き直すたびに進める（起動の途中で閉じたら、起動後に止める） */
let scannerGeneration = 0;

function scannerConfig(withConstraints) {
    const config = {
        fps: 15,
        qrbox: (viewfinderWidth, viewfinderHeight) => ({
            width: Math.min(400, Math.floor(viewfinderWidth * 0.85)),
            height: Math.min(150, Math.floor(viewfinderHeight * 0.3))
        }),
        disableFlip: true,
    };
    if (withConstraints) {
        config.videoConstraints = {
            facingMode: { exact: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            advanced: [{ focusMode: 'continuous' }]
        };
    }
    return config;
}

/** カメラの許可が拒否された（やり直しても同じなので、やり直さない） */
function isCameraDenied(err) {
    return /NotAllowedError|Permission/i.test(String(err && (err.name || err.message) || err));
}

async function openScanner(callback) {
    const overlay = document.getElementById('scan-overlay');
    if (!overlay) return;

    const gen = ++scannerGeneration;
    scanCallback = callback;
    overlay.hidden = false;

    const scannerEl = document.getElementById('scan-reader');
    if (!scannerEl) return;

    if (typeof Html5Qrcode === 'undefined') {
        showToast('スキャナーライブラリが読み込まれていません', 'error');
        return;
    }

    if (!html5QrcodeScanner) {
        html5QrcodeScanner = new Html5Qrcode('scan-reader', {
            formatsToSupport: [
                Html5QrcodeSupportedFormats.EAN_13,
                Html5QrcodeSupportedFormats.EAN_8
            ]
        });
    }
    const scanner = html5QrcodeScanner;

    // 前回のスキャンが残っている場合は停止してから開始
    try {
        await scanner.stop();
    } catch (e) {
        // 未起動の場合のエラーは無視
    }
    if (gen !== scannerGeneration) return;

    const start = (withConstraints) => scanner.start(
        { facingMode: 'environment' }, scannerConfig(withConstraints), onScanSuccess, () => {}
    );
    try {
        try {
            await start(true);
        } catch (err) {
            if (isCameraDenied(err) || gen !== scannerGeneration) throw err;
            // videoConstraints 失敗時はフォールバック（focusMode非対応端末）
            console.warn('Scanner start with videoConstraints failed, retrying:', err);
            await start(false);
        }
    } catch (err) {
        if (gen !== scannerGeneration) return;
        console.error('Scanner start failed:', err);
        showToast(isCameraDenied(err) ? 'カメラの使用が許可されていません' : 'カメラの起動に失敗しました', 'error');
        return;
    }
    // 起動を待つ間に閉じられていたら、ここで止める（カメラを点けっぱなしにしない）
    if (gen !== scannerGeneration) {
        scanner.stop().catch(() => {});
        return;
    }
    reinforceAutofocus();
    setupTapToFocus();
}

function getScannerVideoTrack() {
    const video = document.querySelector('#scan-reader video');
    if (video && video.srcObject) {
        return video.srcObject.getVideoTracks()[0] || null;
    }
    return null;
}

function reinforceAutofocus() {
    const track = getScannerVideoTrack();
    if (!track) return;
    try {
        const capabilities = track.getCapabilities();
        if (!capabilities.focusMode) return;
        if (!capabilities.focusMode.includes('continuous')) return;

        // 直接指定を試行し、失敗なら advanced 構文にフォールバック
        track.applyConstraints({ focusMode: 'continuous' })
            .catch(() => track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }))
            .catch(() => {});
    } catch (e) {
        // フォーカス制御非対応のカメラは無視
    }
}

function triggerRefocus() {
    const track = getScannerVideoTrack();
    if (!track) return;
    try {
        const capabilities = track.getCapabilities();
        if (!capabilities.focusMode) return;

        // manual に切り替えてすぐ continuous に戻すことで再フォーカスを強制
        const restoreContinuous = () => {
            track.applyConstraints({ focusMode: 'continuous' })
                .catch(() => track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }))
                .catch(() => {});
        };

        track.applyConstraints({ focusMode: 'manual' })
            .then(() => setTimeout(restoreContinuous, 100))
            .catch(() => {
                track.applyConstraints({ advanced: [{ focusMode: 'manual' }] })
                    .then(() => setTimeout(restoreContinuous, 100))
                    .catch(() => {});
            });
    } catch (e) {
        // フォーカス制御非対応のカメラは無視
    }
}

function setupTapToFocus() {
    const scannerEl = document.getElementById('scan-reader');
    if (!scannerEl || scannerEl._tapFocusAttached) return;
    scannerEl._tapFocusAttached = true;

    scannerEl.addEventListener('click', () => {
        triggerRefocus();
        const statusEl = document.getElementById('scan-status');
        if (statusEl) {
            statusEl.textContent = 'フォーカスを調整中...';
            setTimeout(() => { statusEl.textContent = ''; }, 1000);
        }
    });
}

function closeScanner() {
    scannerGeneration++;
    const overlay = document.getElementById('scan-overlay');
    if (overlay) overlay.hidden = true;

    if (html5QrcodeScanner) {
        try {
            html5QrcodeScanner.stop().catch(() => {});
        } catch (e) {
            // 未起動の場合のエラーは無視
        }
    }
    scanCallback = null;
}

function onScanSuccess(decodedText) {
    const now = Date.now();

    // Debounce: skip if same code within 2 seconds
    if (decodedText === lastScanCode && (now - lastScanTime) < 2000) {
        return;
    }

    lastScanCode = decodedText;
    lastScanTime = now;

    const result = window.TanaCalc.validateJanCode(decodedText);
    if (!result.valid) {
        showToast('無効なバーコードです: ' + decodedText, 'error');
        return;
    }

    playScanSound();

    // 閉じる前に受け取っておく（closeScanner が scanCallback を消す）
    const callback = scanCallback;
    closeScanner();
    if (callback) callback(decodedText);
}

function playScanSound() {
    if (!scanSoundEnabled) return;
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        oscillator.frequency.value = 1000;
        oscillator.type = 'sine';
        gainNode.gain.value = 0.1;
        oscillator.start();
        oscillator.stop(audioCtx.currentTime + 0.1);
    } catch (e) {
        // Sound not available
    }
}

async function lookupByBarcode(code) {
    const products = await dbGetByIndex('products', 'janCode', code);
    const active = products.filter(p => p.isActive !== false);
    return active.length > 0 ? active[0] : null;
}

async function promptProductRegistration(code) {
    const addNew = await showConfirm(
        'JANコード「' + code + '」の商品が見つかりません。\n新規登録しますか？'
    );
    if (addNew) {
        switchTab('products');
        openProductForm();
        const janField = document.getElementById('product-jan-code');
        if (janField) janField.value = code;
    }
}

// =============================================================================
// 11. Transaction Management
// =============================================================================

async function loadTransactionTab() {
    await populateProductDropdowns();

    // Set default dates to today
    const today = getTodayString();
    ['receive-date', 'use-date', 'sell-date'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.value) el.value = today;
    });

    // Set default sub-tab
    if (!currentSubTab['transactions']) {
        currentSubTab['transactions'] = defaultTransactionType;
    }
    const shown = showSubTab('transactions', currentSubTab['transactions']);
    if (shown === 'history') await loadTransactionHistory();
}

function getTodayString() {
    const d = new Date();
    return d.getFullYear() + '-'
        + String(d.getMonth() + 1).padStart(2, '0') + '-'
        + String(d.getDate()).padStart(2, '0');
}

/** 商品の選択肢を毎回作り直す（後から登録・削除した商品を、再読み込みなしで反映する） */
function fillProductSelect(select, products, allLabel, labelOf) {
    if (!select) return;
    const currentValue = select.value;
    select.innerHTML = '';
    const head = document.createElement('option');
    head.value = '';
    head.textContent = allLabel;
    select.appendChild(head);
    products.forEach(p => {
        const option = document.createElement('option');
        option.value = p.id;
        option.textContent = labelOf(p);
        select.appendChild(option);
    });
    // 消えた商品が選ばれていたら先頭に戻す
    select.value = products.some(p => p.id === currentValue) ? currentValue : '';
}

function sortedActiveProducts(products) {
    return products
        .filter(p => p.isActive !== false && typeof p.id === 'string')
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ja'));
}

async function populateProductDropdowns() {
    const activeProducts = sortedActiveProducts(await dbGetAll('products'));
    ['receive-product', 'use-product', 'sell-product'].forEach(id => {
        fillProductSelect(document.getElementById(id), activeProducts, '商品を選択',
            p => String(p.name || '') + ' (' + String(p.productCode || '') + ')');
    });
}

/** 入出庫フォームを読み、保存する取引を作る。不正なら {error} */
function readTransactionForm(type) {
    const TanaCalc = window.TanaCalc;
    const getValue = (suffix) => {
        const el = document.getElementById(type + '-' + suffix);
        return el ? el.value.trim() : '';
    };

    const productId = getValue('product');
    if (!productId) return { error: '商品を選択してください' };

    const qty = TanaCalc.parseQuantityInput(getValue('quantity'));
    if (qty.error) return { error: qty.error };
    const unitCost = TanaCalc.parseAmountInput(getValue('unit-cost'));
    if (unitCost.error) return { error: unitCost.error };

    const transaction = {
        id: generateId(),
        productId: productId,
        transactionType: type,
        // 使用・販売は負数で保存する（在庫は符号つきの合計）
        quantity: TanaCalc.OUTGOING_TYPES.includes(type) ? -qty.value : qty.value,
        date: getValue('date') || getTodayString(),
        lotNumber: getValue('lot-number'),
        expiryDate: getValue('expiry-date'),
        unitCost: unitCost.value,
        notes: getValue('notes'),
        createdAt: new Date().toISOString(),
    };
    const result = TanaCalc.validateTransaction(transaction);
    if (!result.valid) return { error: result.errors[0] };
    return { transaction };
}

function resetTransactionForm(type) {
    const form = document.getElementById(type + '-form');
    if (form) form.reset();
    const dateInput = document.getElementById(type + '-date');
    if (dateInput) dateInput.value = getTodayString();
    const lotGroup = document.getElementById(type + '-lot-number-group');
    if (lotGroup) lotGroup.hidden = true;
    const expiryGroup = document.getElementById(type + '-expiry-date-group');
    if (expiryGroup) expiryGroup.hidden = true;
}

function stockLimitMessage(currentStock) {
    return '在庫が上限（' + window.TanaCalc.MAX_STOCK + '）を超えるため記録できません（現在: ' + currentStock + '）';
}

/**
 * 取引を書く。商品がまだ有効か・在庫が上限に収まるかを、書き込みと同じトランザクションの中で確かめる
 * （確認ダイアログの間に別のタブで削除された商品へ書かない。別のタブの同時の保存で上限を超えない）
 */
function addTransactionChecked(transaction) {
    return runWriteTx(['products', 'stock_transactions'], (tx, ctx) => {
        const req = tx.objectStore('products').get(transaction.productId);
        req.onsuccess = ctx.guard(() => {
            const product = req.result;
            if (!product || product.isActive === false) {
                throw new Error('商品が見つかりません（削除された可能性があります）');
            }
            // 在庫の読み出し・上限の確認・書き込みを同じトランザクションで行う（別のタブの同時の保存と重ねない）
            const txStore = tx.objectStore('stock_transactions');
            const stockReq = txStore.index('productId').getAll(transaction.productId);
            stockReq.onsuccess = ctx.guard(() => {
                const currentStock = window.TanaCalc.calculateCurrentStock(stockReq.result);
                if (Math.abs(currentStock + transaction.quantity) > window.TanaCalc.MAX_STOCK) {
                    throw new Error(stockLimitMessage(currentStock));
                }
                ctx.result = product;
                txStore.add(transaction);
            });
        });
    });
}

async function saveTransaction(type) {
    if (!window.TanaCalc.FORM_TRANSACTION_TYPES.includes(type)) return;
    const btn = document.getElementById('save-' + type + '-btn');
    await runExclusive('save-tx-' + type, async () => {
        const form = readTransactionForm(type);
        if (form.error) {
            showToast(form.error, 'error');
            return;
        }
        const transaction = form.transaction;

        try {
            const existingTx = await dbGetByIndex('stock_transactions', 'productId', transaction.productId);
            const currentStock = window.TanaCalc.calculateCurrentStock(existingTx);
            // 在庫は ±MAX_STOCK まで（棚卸の記録とその書き出しが、インポートの範囲に収まるように）
            // 早めの案内。確定の判断は addTransactionChecked のトランザクションの中で行う
            if (Math.abs(currentStock + transaction.quantity) > window.TanaCalc.MAX_STOCK) {
                showToast(stockLimitMessage(currentStock), 'error');
                return;
            }
            // Check if use/sell would result in negative stock
            if (transaction.quantity < 0) {
                if (currentStock + transaction.quantity < 0) {
                    const confirmed = await showConfirm(
                        '在庫がマイナスになります（現在: ' + currentStock + '）。続行しますか？'
                    );
                    if (!confirmed) return;
                }
            }

            const product = await addTransactionChecked(transaction);
            const typeLabel = type === 'receive' ? '入庫' : type === 'use' ? '使用' : '販売';
            showToast(String(product.name || '') + ' の' + typeLabel + 'を記録しました', 'success');
            resetTransactionForm(type);
        } catch (err) {
            console.error('Failed to save transaction:', err);
            showToast(err && /^(商品が見つかりません|在庫が上限)/.test(err.message) ? err.message : '保存に失敗しました', 'error');
        }
    }, btn);
}

async function loadTransactionHistory() {
    const isCurrent = beginRender('history');
    const transactions = await dbGetAll('stock_transactions');
    const products = await dbGetAll('products');
    if (!isCurrent()) return;

    const productMap = new Map(products.map(p => [p.id, p]));

    const dateFromEl = document.getElementById('history-date-from');
    const dateToEl = document.getElementById('history-date-to');
    const productFilterEl = document.getElementById('history-product-filter');
    const typeFilterEl = document.getElementById('history-type-filter');

    // 商品の選択肢は毎回作り直す（後から登録した商品を出す）
    fillProductSelect(productFilterEl, sortedActiveProducts(products), '全商品', p => String(p.name || ''));

    const dateFrom = dateFromEl ? dateFromEl.value : '';
    const dateTo = dateToEl ? dateToEl.value : '';
    const productFilter = productFilterEl ? productFilterEl.value : '';
    const typeFilter = typeFilterEl ? typeFilterEl.value : '';
    const str = (v) => (typeof v === 'string' ? v : '');

    let filtered = transactions;
    if (dateFrom) filtered = filtered.filter(tx => str(tx.date) >= dateFrom);
    if (dateTo) filtered = filtered.filter(tx => str(tx.date) <= dateTo);
    if (productFilter) filtered = filtered.filter(tx => tx.productId === productFilter);
    if (typeFilter) filtered = filtered.filter(tx => tx.transactionType === typeFilter);

    // Sort by date descending, then by createdAt descending
    filtered.sort((a, b) => {
        if (str(a.date) !== str(b.date)) return str(b.date).localeCompare(str(a.date));
        return str(b.createdAt).localeCompare(str(a.createdAt));
    });

    const listEl = document.getElementById('transaction-list');
    if (!listEl) return;

    if (filtered.length === 0) {
        listEl.innerHTML = '<div class="empty-state"><p>取引履歴がありません</p></div>';
        return;
    }

    let html = '';
    filtered.forEach(tx => {
        const product = productMap.get(tx.productId);
        const productName = product ? product.name : '(削除された商品)';
        html += renderTransactionItem(tx, productName);
    });
    listEl.innerHTML = html;
}

const TX_TYPE_VIEW = {
    receive: { label: '入庫', cls: 'tx-receive' },
    use: { label: '使用', cls: 'tx-use' },
    sell: { label: '販売', cls: 'tx-sell' },
    adjust: { label: '棚卸調整', cls: 'tx-adjust' },
    dispose: { label: '廃棄', cls: 'tx-dispose' },
};

function renderTransactionItem(transaction, productName) {
    const view = Object.prototype.hasOwnProperty.call(TX_TYPE_VIEW, transaction.transactionType)
        ? TX_TYPE_VIEW[transaction.transactionType]
        : { label: String(transaction.transactionType || ''), cls: 'tx-other' };

    const qty = window.TanaCalc.quantityOf(transaction);
    const sign = qty >= 0 ? '+' : '-';
    const qtyClass = qty >= 0 ? 'qty-plus' : 'qty-minus';

    let html = '<div class="transaction-item ' + view.cls + ' clickable-item" data-product-id="' + esc(transaction.productId || '') + '">'
        + '<div class="tx-info">'
        + '<div class="tx-product-name">' + esc(productName) + '</div>'
        + '<div class="tx-meta">'
        + '<span class="tx-type-badge">' + esc(view.label) + '</span>'
        + '<span class="tx-date">' + esc(transaction.date) + '</span>'
        + '</div>';

    if (transaction.lotNumber) {
        html += '<div class="tx-lot">ロット: ' + esc(transaction.lotNumber) + '</div>';
    }
    if (transaction.expiryDate) {
        html += '<div class="tx-expiry">期限: ' + esc(transaction.expiryDate) + '</div>';
    }
    if (transaction.notes) {
        html += '<div class="tx-notes">' + esc(transaction.notes) + '</div>';
    }

    html += '</div>'
        + '<div class="tx-quantity ' + qtyClass + '">' + sign + Math.abs(qty) + '</div>'
        + '</div>';

    return html;
}

function onTransactionProductChange(selectElement, type) {
    const productId = selectElement.value;
    const lotNumberGroup = document.getElementById(type + '-lot-number-group');
    const expiryDateGroup = document.getElementById(type + '-expiry-date-group');
    if (!lotNumberGroup && !expiryDateGroup) return;

    if (!productId) {
        if (lotNumberGroup) lotNumberGroup.hidden = true;
        if (expiryDateGroup) expiryDateGroup.hidden = true;
        return;
    }

    trackBusy(dbGet('products', productId).then(product => {
        // 読み込みの間に選び直されていたら、古い結果で表示を変えない
        if (selectElement.value !== productId) return;
        const show = !!(product && product.trackExpiry);
        if (lotNumberGroup) lotNumberGroup.hidden = !show;
        if (expiryDateGroup) expiryDateGroup.hidden = !show;
    })).catch(err => console.error('Failed to load product:', err));
}

// =============================================================================
// 12. Inventory Count
// =============================================================================

async function loadInventoryTab() {
    const isCurrent = beginRender('inventory');
    const counts = await dbGetAll('inventory_counts');
    if (!isCurrent()) return;
    const activeCounts = counts.filter(c => c.status === 'in_progress');

    const activeSection = document.getElementById('active-count-section');
    const startSection = document.querySelector('.inventory-controls');
    const historySection = document.getElementById('count-history-list');

    if (activeCounts.length > 0) {
        activeCountId = activeCounts[0].id;
        // 古い版で入った、同じ商品が数の同じ2行以上ある棚卸は、開いたときに1行にまとめて保存する（T4）
        const active = await mergeSameDuplicateCountItems(activeCounts[0]);
        if (!isCurrent()) return;
        if (startSection) startSection.hidden = true;
        if (activeSection) {
            activeSection.hidden = false;
            renderActiveCount(active);
        }
    } else {
        activeCountId = null;
        if (activeSection) activeSection.hidden = true;
        if (startSection) startSection.hidden = false;
    }

    if (historySection) {
        const str = (v) => (typeof v === 'string' ? v : '');
        const completedCounts = counts
            .filter(c => c.status === 'completed')
            .sort((a, b) => str(b.countDate).localeCompare(str(a.countDate)));

        if (completedCounts.length === 0) {
            historySection.innerHTML = '<p class="empty-state">履歴がありません</p>';
        } else {
            let html = '';
            completedCounts.forEach(count => {
                const items = Array.isArray(count.items) ? count.items : [];
                const varianceCount = items.filter(i => i.actualQuantity !== i.systemQuantity).length;
                html += '<div class="count-history-item" data-action="show-count-history" data-count-id="' + esc(count.id) + '">'
                    + '<div class="count-history-date">' + esc(count.countDate || '') + '</div>'
                    + '<div class="count-history-meta">'
                    + '<span>' + items.length + ' 品目</span>'
                    + '<span>差異: ' + varianceCount + ' 件</span>'
                    + '</div>'
                    + '</div>';
            });
            historySection.innerHTML = html;
        }
    }
}

async function showCountHistoryDetail(countId) {
    const count = await dbGet('inventory_counts', countId);
    if (!count) return;

    const overlay = document.getElementById('count-history-detail-overlay');
    const summaryEl = document.getElementById('count-history-detail-summary');
    const itemsEl = document.getElementById('count-history-detail-items');
    if (!overlay || !summaryEl || !itemsEl) return;

    const items = Array.isArray(count.items) ? count.items : [];
    const varianceCount = items.filter(i => i.actualQuantity !== i.systemQuantity).length;
    const completedAt = count.completedAt ? new Date(count.completedAt) : null;

    summaryEl.innerHTML = '<table class="detail-table">'
        + '<tr><th>棚卸日</th><td>' + esc(count.countDate || '') + '</td></tr>'
        + '<tr><th>完了日時</th><td>' + esc(completedAt && !isNaN(completedAt) ? completedAt.toLocaleString('ja-JP') : '') + '</td></tr>'
        + '<tr><th>品目数</th><td>' + items.length + '</td></tr>'
        + '<tr><th>差異あり</th><td>' + varianceCount + ' 件</td></tr>'
        + '</table>';

    let html = '<table class="report-table">'
        + '<thead><tr>'
        + '<th>商品名</th><th>理論在庫</th><th>実数</th><th>差異</th>'
        + '</tr></thead><tbody>';

    items.forEach(item => {
        const system = num(item.systemQuantity);
        const actual = num(item.actualQuantity);
        const diff = actual - system;
        const diffSign = diff > 0 ? '+' : '';
        html += '<tr class="' + (diff !== 0 ? 'variance-diff' : '') + '">'
            + '<td>' + esc(item.productName || '') + '</td>'
            + '<td>' + system + '</td>'
            + '<td>' + actual + '</td>'
            + '<td>' + diffSign + diff + '</td>'
            + '</tr>';
    });

    html += '</tbody></table>';
    itemsEl.innerHTML = html;
    overlay.hidden = false;
}

async function startNewCount() {
    await runExclusive('start-count', async () => {
        try {
            const products = await dbGetAll('products');
            const activeProducts = products.filter(p => p.isActive !== false);
            if (activeProducts.length === 0) {
                showToast('商品が登録されていません', 'error');
                return;
            }
            // 在庫の記録が上限を超えた商品があっても始める（その行に注意を出し、数えた実数で直す。T3）
            const stockMap = window.TanaCalc.buildStockMap(await dbGetAll('stock_transactions'));
            const items = activeProducts.map(p => ({
                productId: p.id,
                productName: p.name,
                productCode: p.productCode,
                photo: window.TanaCalc.isSafePhotoDataUrl(p.photo) ? p.photo : '',
                unit: p.unit || '個',
                systemQuantity: stockMap[p.id] || 0,
                actualQuantity: null,
                status: 'uncounted',
            })).sort((a, b) => String(a.productName || '').localeCompare(String(b.productName || ''), 'ja'));

            const count = {
                id: generateId(),
                countDate: getTodayString(),
                status: 'in_progress',
                items: items,
                createdAt: new Date().toISOString(),
            };
            // 進行中の棚卸は1つだけ（別のタブで始めた棚卸と重ねない）
            await runWriteTx('inventory_counts', (tx, ctx) => {
                const store = tx.objectStore('inventory_counts');
                const req = store.index('status').count('in_progress');
                req.onsuccess = ctx.guard(() => {
                    if (req.result > 0) throw new Error('進行中の棚卸があります');
                    store.add(count);
                });
            });
            activeCountId = count.id;
            showToast('棚卸を開始しました（' + items.length + ' 品目）', 'info');
        } catch (err) {
            console.error('Failed to start count:', err);
            showToast(err && err.message === '進行中の棚卸があります' ? err.message : '棚卸を開始できませんでした', 'error');
        }
        await loadInventoryTab();
    }, document.getElementById('start-count-btn'));
}

/**
 * 進行中の棚卸で、同じ商品の数が同じ行どうしを1行にまとめて保存する（1つのトランザクション。開いた後に
 * 棚卸が変わっていたら何もしない）。まとめた後の棚卸を返す。まとめるものが無ければそのまま返す
 */
async function mergeSameDuplicateCountItems(count) {
    const dup = window.TanaCalc.findDuplicateCountItems(Array.isArray(count.items) ? count.items : []);
    if (!dup.merged) return count;
    const seen = JSON.stringify(count.items);
    const updated = await runWriteTx('inventory_counts', (tx, ctx) => {
        const store = tx.objectStore('inventory_counts');
        const req = store.get(count.id);
        req.onsuccess = ctx.guard(() => {
            const current = req.result;
            if (!current || current.status !== 'in_progress' || JSON.stringify(current.items) !== seen) {
                ctx.result = { count: current || count, merged: false };
                return;
            }
            const next = { ...current, items: dup.merged };
            store.put(next);
            ctx.result = { count: next, merged: true };
        });
    });
    if (updated.merged) showToast('同じ商品の行を1行にまとめました（' + dup.mergedCount + ' 行）', 'info');
    return updated.count;
}

/** 数が違う重複の行のうち、選んだ行の数で1行にする（T4。画面に出した棚卸から変わっていたら止める） */
async function resolveDuplicateCount(productId, chosenIndex, seenItemsJson) {
    const countId = activeCountId;
    if (!countId) return;
    await runExclusive('resolve-duplicate', async () => {
        try {
            const updated = await runWriteTx('inventory_counts', (tx, ctx) => {
                const store = tx.objectStore('inventory_counts');
                const req = store.get(countId);
                req.onsuccess = ctx.guard(() => {
                    const current = req.result;
                    if (!current || current.status !== 'in_progress') throw new Error('この棚卸は完了または中止されています');
                    if (JSON.stringify(current.items) !== seenItemsJson) throw new Error('棚卸の品目が変わっています。開き直してください');
                    const next = { ...current, items: window.TanaCalc.resolveDuplicateCountItem(current.items, productId, chosenIndex) };
                    store.put(next);
                    ctx.result = next;
                });
            });
            renderActiveCount(updated);
        } catch (err) {
            console.error('Failed to resolve duplicate:', err);
            showToast(err && err.message ? err.message : '保存に失敗しました', 'error');
            await loadInventoryTab();
        }
    });
}

/** 数が違う重複の組を、選ぶ欄として描く（既定は後から入れた行） */
function renderDuplicateChooser(conflict, items) {
    const first = items[conflict.indices[0]];
    // data-product-id は付けない（付けると一覧のクリックの委譲が商品の詳細を開く）
    let html = '<div class="count-dup" data-dup-product="' + esc(conflict.productId) + '">'
        + '<p class="count-dup-title">' + esc(first.productName) + ': 同じ商品が' + conflict.indices.length + '行あります。どちらが正しい数ですか</p>';
    conflict.indices.forEach(i => {
        const it = items[i];
        const label = it.status === 'counted' && typeof it.actualQuantity === 'number'
            ? '実数: ' + num(it.actualQuantity) + ' ' + esc(it.unit) : '未カウント';
        html += '<label class="count-dup-option"><input type="radio" name="dup-' + esc(conflict.productId) + '" value="' + i + '"'
            + (i === conflict.defaultIndex ? ' checked' : '') + '> ' + label + '</label>';
    });
    html += '<button type="button" class="btn btn-primary btn-sm" data-action="resolve-duplicate">この数にする</button></div>';
    return html;
}

function renderActiveCount(count) {
    const container = document.getElementById('active-count-section');
    if (!container) return;

    const items = Array.isArray(count.items) ? count.items : [];
    const countedCount = items.filter(i => i.status === 'counted').length;
    const totalCount = items.length;
    const progress = totalCount > 0 ? Math.round((countedCount / totalCount) * 100) : 0;

    let html = '<div class="count-header">'
        + '<h3>棚卸実施中 - ' + esc(count.countDate) + '</h3>'
        + '<div class="count-progress">'
        // 幅は描いた後に CSSOM で入れる（style 属性は CSP の style-src 'self' で止まる）
        + '<div class="progress-bar"><div class="progress-fill"></div></div>'
        + '<span>' + countedCount + ' / ' + totalCount + ' 完了 (' + progress + '%)</span>'
        + '</div>'
        + '</div>'
        + '<div class="count-items">';

    // 数が違う重複の組は、普通の行の代わりに選ぶ欄を出す（選ぶまで完了できない。T4）
    const conflicts = window.TanaCalc.findDuplicateCountItems(items).conflicts;
    const conflictAt = new Map();
    const inConflict = new Set();
    conflicts.forEach(c => { conflictAt.set(c.indices[0], c); c.indices.forEach(i => inConflict.add(i)); });
    renderedCountItemsJson = JSON.stringify(items);

    const photoById = new Map();
    items.forEach((item, index) => {
        if (conflictAt.has(index)) {
            html += renderDuplicateChooser(conflictAt.get(index), items);
            return;
        }
        if (inConflict.has(index)) return;
        photoById.set(String(index), item.photo);
        html += renderCountItem(item, index);
    });

    html += '</div>'
        + '<div class="count-actions">'
        + '<button type="button" class="btn btn-primary" data-action="complete-count"' + (conflicts.length ? ' disabled' : '') + '>棚卸完了</button>'
        + '<button type="button" class="btn btn-danger" data-action="cancel-count">中止</button>'
        + '</div>';

    container.innerHTML = html;
    const fill = container.querySelector('.progress-fill');
    if (fill) fill.style.width = progress + '%';
    fillPhotos(container, photoById);
}

function renderCountItem(item, index) {
    const statusClass = item.status === 'counted' ? 'count-item-done' : 'count-item-pending';
    const counted = item.status === 'counted' && typeof item.actualQuantity === 'number';
    const actualDisplay = counted ? num(item.actualQuantity) : '-';
    const system = num(item.systemQuantity);

    let varianceHtml = '';
    if (counted && item.actualQuantity !== system) {
        const diff = num(item.actualQuantity) - system;
        const diffSign = diff > 0 ? '+' : '';
        varianceHtml = '<span class="count-variance">(差異: ' + diffSign + diff + ')</span>';
    }

    const photoHtml = window.TanaCalc.isSafePhotoDataUrl(item.photo)
        ? '<img alt="" class="count-item-photo" data-photo-key="' + index + '" />'
        : '<div class="count-item-photo product-thumb-placeholder"></div>';

    return '<div class="count-item ' + statusClass + '" data-action="open-numpad" data-index="' + index + '">'
        + '<div class="count-item-left">'
        + photoHtml
        + '<div class="count-item-info">'
        + '<div class="count-item-name">' + esc(item.productName) + '</div>'
        + '<div class="count-item-code">' + esc(item.productCode || '') + '</div>'
        + '</div>'
        + '</div>'
        + '<div class="count-item-right">'
        + '<div class="count-item-system">理論: ' + system + ' ' + esc(item.unit) + '</div>'
        + '<div class="count-item-actual">実数: ' + actualDisplay + ' ' + esc(item.unit) + '</div>'
        + varianceHtml
        + (window.TanaCalc.isStockOverflow(item.systemQuantity)
            ? '<div class="count-item-overflow">在庫の記録が上限を超えています（入力の誤りの可能性）</div>' : '')
        + '</div>'
        + '</div>';
}

let numpadValue = '';
let numpadIndex = -1;
/** テンキーで開いている品目の商品 id（開いた後に品目が入れ替わっていないかを確かめる） */
let numpadProductId = null;
/** テンキーで打てる桁数（数量の上限 999999 に合わせる） */
const NUMPAD_MAX_DIGITS = 6;

function openNumpad(index) {
    const countId = activeCountId;
    if (!countId) return;
    trackBusy(dbGet('inventory_counts', countId).then(activeCount => {
        const items = activeCount && Array.isArray(activeCount.items) ? activeCount.items : [];
        const item = items[index];
        if (!item || activeCount.status !== 'in_progress') return;

        numpadIndex = index;
        numpadProductId = item.productId;
        numpadValue = (item.status === 'counted' && typeof item.actualQuantity === 'number') ? String(item.actualQuantity) : '';

        const overlay = document.getElementById('numpad-overlay');
        const productNameEl = document.getElementById('numpad-product-name');
        const systemQtyEl = document.getElementById('numpad-system-stock');
        const displayEl = document.getElementById('numpad-display');

        if (productNameEl) productNameEl.textContent = String(item.productName || '');
        if (systemQtyEl) systemQtyEl.textContent = '理論在庫: ' + num(item.systemQuantity) + ' ' + String(item.unit || '');
        if (displayEl) displayEl.textContent = numpadValue || '0';
        setImagePhoto(document.getElementById('numpad-product-photo'), item.photo);
        if (overlay) overlay.hidden = false;
    })).catch(err => console.error('Failed to open numpad:', err));
}

function closeNumpad() {
    const overlay = document.getElementById('numpad-overlay');
    if (overlay) overlay.hidden = true;
    numpadIndex = -1;
    numpadProductId = null;
    numpadValue = '';
}

/** テンキーの入力。受け付けるのは数字・C・backspace だけ（確定ボタンの値を数字に混ぜない） */
function numpadInput(value) {
    const displayEl = document.getElementById('numpad-display');

    if (value === 'C' || value === 'clear') {
        numpadValue = '';
    } else if (value === 'backspace') {
        numpadValue = numpadValue.slice(0, -1);
    } else if (/^[0-9]$/.test(value)) {
        if (numpadValue === '0') {
            numpadValue = value;
        } else if (numpadValue.length < NUMPAD_MAX_DIGITS) {
            numpadValue += value;
        }
    } else {
        return;
    }

    if (displayEl) {
        displayEl.textContent = numpadValue || '0';
    }
}

async function confirmNumpad() {
    if (numpadIndex < 0 || !activeCountId) return;

    // 空は 0（「C」で消して確定 = 在庫なし）
    const parsed = window.TanaCalc.parseQuantityInput(numpadValue === '' ? '0' : numpadValue, { allowZero: true });
    if (parsed.error) {
        showToast(parsed.error, 'error');
        return;
    }
    const index = numpadIndex;
    const productId = numpadProductId;
    const countId = activeCountId;

    await runExclusive('confirm-numpad', async () => {
        try {
            const updated = await runWriteTx('inventory_counts', (tx, ctx) => {
                const store = tx.objectStore('inventory_counts');
                const req = store.get(countId);
                req.onsuccess = ctx.guard(() => {
                    const count = req.result;
                    if (!count || count.status !== 'in_progress') throw new Error('この棚卸は完了または中止されています');
                    const items = Array.isArray(count.items) ? count.items : [];
                    if (!items[index] || items[index].productId !== productId) throw new Error('棚卸の品目が変わっています。開き直してください');
                    const next = {
                        ...count,
                        items: items.map((it, i) => (i === index ? { ...it, actualQuantity: parsed.value, status: 'counted' } : it)),
                    };
                    store.put(next);
                    ctx.result = next;
                });
            });
            closeNumpad();
            renderActiveCount(updated);
        } catch (err) {
            console.error('Failed to save count:', err);
            closeNumpad();
            showToast(err && err.message ? err.message : '保存に失敗しました', 'error');
            await loadInventoryTab();
        }
    });
}

/**
 * 棚卸を完了する。読み直し・在庫の計算・調整の取引・完了の記録を1つのトランザクションで行う。
 * 調整は「完了した時点の在庫」との差で作る（棚卸の最中に入出庫があっても二重に数えない）。
 */
async function completeCount() {
    if (!activeCountId) return;
    const countId = activeCountId;
    await runExclusive('complete-count', async () => {
        const confirmed = await showConfirm('棚卸を完了しますか？差異がある商品は自動調整されます。');
        if (!confirmed) return;

        const current = await dbGet('inventory_counts', countId);
        if (!current || current.status !== 'in_progress') {
            showToast('この棚卸は既に完了または中止されています', 'error');
            await loadInventoryTab();
            return;
        }
        const uncounted = (current.items || []).filter(i => i.status !== 'counted');
        let autoFill = false;
        if (uncounted.length > 0) {
            autoFill = await showConfirm(
                '未カウントの商品が ' + uncounted.length + ' 件あります。\n現在の在庫数で棚卸しますか？'
            );
            if (!autoFill) return;
        }

        try {
            const summary = await runWriteTx(['inventory_counts', 'stock_transactions'], (tx, ctx) => {
                const countStore = tx.objectStore('inventory_counts');
                const txStore = tx.objectStore('stock_transactions');
                const countReq = countStore.get(countId);
                countReq.onsuccess = ctx.guard(() => {
                    const count = countReq.result;
                    if (!count || count.status !== 'in_progress') throw new Error('この棚卸は既に完了または中止されています');
                    const allReq = txStore.getAll();
                    allReq.onsuccess = ctx.guard(() => {
                        ctx.result = applyCountCompletion(count, allReq.result, autoFill, countStore, txStore);
                    });
                });
            });
            activeCountId = null;
            showToast('棚卸完了: ' + summary.total + ' 品目中 ' + summary.match + ' 品目一致、'
                + summary.adjusted + ' 件調整', 'success');
        } catch (err) {
            console.error('Failed to complete count:', err);
            showToast(err && /棚卸/.test(err.message) ? err.message : '棚卸の完了に失敗しました', 'error');
        }
        await loadInventoryTab();
    });
}

/** completeCount のトランザクションの中身。完了した棚卸と調整の取引を書き、件数を返す */
function applyCountCompletion(count, transactions, autoFill, countStore, txStore) {
    const stockMap = window.TanaCalc.buildStockMap(transactions);
    const now = new Date().toISOString();
    const items = (count.items || []).map(item => {
        const stockNow = stockMap[item.productId] || 0;
        const counted = item.status === 'counted' && typeof item.actualQuantity === 'number';
        if (!counted && !autoFill) throw new Error('未カウントの棚卸の品目があります');
        return {
            ...item,
            systemQuantity: stockNow,
            actualQuantity: counted ? item.actualQuantity : stockNow,
            status: 'counted',
        };
    });
    const adjustments = items.filter(item => item.actualQuantity !== item.systemQuantity).map(item => ({
        id: generateId(),
        productId: item.productId,
        transactionType: 'adjust',
        quantity: item.actualQuantity - item.systemQuantity,
        // 数量は完了時点の在庫との差なので、日付も完了した日にする（棚卸の日は notes と countId に残る）
        date: getTodayString(),
        lotNumber: '',
        expiryDate: '',
        notes: '棚卸調整 (ID: ' + count.id + ')',
        countId: count.id,
        createdAt: now,
    }));
    const completed = { ...count, items, status: 'completed', completedAt: now };
    // 書く前に、インポートと同じ規則で確かめる（重なった品目・上限を超える在庫は、完了させずに止める）
    const problem = window.TanaCalc.validateCountCompletion(completed, adjustments);
    if (problem) throw new Error(problem);
    adjustments.forEach(t => txStore.add(t));
    countStore.put({ ...completed, varianceReport: window.TanaCalc.buildVarianceReport(completed) });
    return {
        total: items.length,
        match: items.filter(i => i.actualQuantity === i.systemQuantity).length,
        adjusted: adjustments.length,
    };
}

async function cancelCount() {
    if (!activeCountId) return;
    const countId = activeCountId;
    await runExclusive('cancel-count', async () => {
        const confirmed = await showConfirm('棚卸を中止しますか？入力済みのデータは破棄されます。');
        if (!confirmed) return;
        try {
            await runWriteTx('inventory_counts', (tx, ctx) => {
                const store = tx.objectStore('inventory_counts');
                const req = store.get(countId);
                req.onsuccess = ctx.guard(() => {
                    if (!req.result || req.result.status !== 'in_progress') throw new Error('この棚卸は既に完了または中止されています');
                    store.delete(countId);
                });
            });
            activeCountId = null;
            showToast('棚卸を中止しました', 'info');
        } catch (err) {
            console.error('Failed to cancel count:', err);
            showToast(err && /棚卸/.test(err.message) ? err.message : '中止に失敗しました', 'error');
        }
        await loadInventoryTab();
    });
}

// =============================================================================
// 13. Dashboard
// =============================================================================

async function loadDashboard() {
    const isCurrent = beginRender('dashboard');
    const TanaCalc = window.TanaCalc;

    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    const lastExport = await getSetting('last_export_time');
    if (!isCurrent()) return;
    const activeProducts = products.filter(p => p.isActive !== false);
    const activeMap = new Map(activeProducts.map(p => [p.id, p]));
    const stockMap = TanaCalc.buildStockMap(transactions);

    // --- Summary Cards ---（在庫総数は有効な商品だけを数える。削除した商品の在庫は入れない）
    const totalStock = activeProducts.reduce((sum, p) => sum + (stockMap[p.id] || 0), 0);
    const totalProductsEl = document.getElementById('dashboard-total-products');
    const totalStockEl = document.getElementById('dashboard-total-stock');
    if (totalProductsEl) totalProductsEl.textContent = activeProducts.length;
    if (totalStockEl) totalStockEl.textContent = totalStock;

    renderLowStockAlerts(TanaCalc.getLowStockAlerts(activeProducts, stockMap, lowStockThreshold)
        .map(p => ({ ...p, currentStock: stockMap[p.id] || 0, minStock: TanaCalc.resolveMinStock(p, lowStockThreshold) })));

    // --- Expiry Alerts ---（先に期限の来るロットから使った後の残り。使い切ったロットは出さない）
    const lotMap = TanaCalc.buildLotBalanceMap(transactions.filter(tx => activeMap.has(tx.productId)));
    const expiryAlerts = TanaCalc.getExpiryAlerts(lotMap, activeProducts.filter(p => p.trackExpiry), new Date(), defaultExpiryAlertDays)
        .map(a => ({ ...a, productName: activeMap.get(a.productId).name }));
    renderExpiryAlerts(expiryAlerts);

    // --- Recent Transactions ---
    const str = (v) => (typeof v === 'string' ? v : '');
    const recentTx = [...transactions]
        .sort((a, b) => {
            if (str(a.date) !== str(b.date)) return str(b.date).localeCompare(str(a.date));
            return str(b.createdAt).localeCompare(str(a.createdAt));
        })
        .slice(0, 10);

    const recentEl = document.getElementById('dashboard-recent');
    if (recentEl) {
        if (recentTx.length === 0) {
            recentEl.innerHTML = '<div class="empty-state"><p>取引履歴がありません</p></div>';
        } else {
            recentEl.innerHTML = recentTx.map(tx => {
                const product = activeMap.get(tx.productId);
                return renderTransactionItem(tx, product ? product.name : '(削除された商品)');
            }).join('');
        }
    }

    renderBackupReminder(lastExport);
}

function renderLowStockAlerts(lowStockAlerts) {
    const lowStockEl = document.getElementById('dashboard-low-stock');
    const lowStockCountEl = document.getElementById('dashboard-low-stock-count');
    if (lowStockCountEl) lowStockCountEl.textContent = lowStockAlerts.length;
    if (!lowStockEl) return;
    if (lowStockAlerts.length === 0) {
        lowStockEl.innerHTML = '<div class="empty-state"><p>在庫不足の商品はありません</p></div>';
        return;
    }
    let html = '<div class="alert-list">';
    lowStockAlerts.forEach(item => {
        const unit = esc(item.unit || '個');
        html += '<div class="alert-item alert-warning clickable-item" data-product-id="' + esc(item.id) + '">'
            + '<div class="alert-product">' + esc(item.name) + '</div>'
            + '<div class="alert-detail">'
            + '現在: ' + num(item.currentStock) + ' ' + unit
            + ' / 最低: ' + num(item.minStock) + ' ' + unit
            + '</div>'
            + '</div>';
    });
    lowStockEl.innerHTML = html + '</div>';
}

function renderExpiryAlerts(expiryAlerts) {
    const expiryEl = document.getElementById('dashboard-expiry');
    const expiryCountEl = document.getElementById('dashboard-expiry-count');
    if (expiryCountEl) expiryCountEl.textContent = expiryAlerts.length;
    if (!expiryEl) return;
    if (expiryAlerts.length === 0) {
        expiryEl.innerHTML = '<div class="empty-state"><p>期限切れの心配はありません</p></div>';
        return;
    }
    let html = '<div class="alert-list">';
    expiryAlerts.forEach(item => {
        html += '<div class="alert-item alert-expiry clickable-item" data-product-id="' + esc(item.productId) + '">'
            + '<div class="alert-product">' + esc(item.productName || '') + '</div>'
            + '<div class="alert-detail">'
            + '期限: ' + esc(item.expiryDate)
            + (item.lotNumber ? ' / ロット: ' + esc(item.lotNumber) : '')
            + ' / 残り ' + num(item.quantity)
            + '</div>'
            + '</div>';
    });
    expiryEl.innerHTML = html + '</div>';
}

function renderBackupReminder(lastExport) {
    const backupEl = document.getElementById('dashboard-backup-reminder');
    if (!backupEl) return;
    const lastExportDate = lastExport ? new Date(lastExport) : null;
    if (lastExportDate && !isNaN(lastExportDate)) {
        const daysSince = Math.floor((Date.now() - lastExportDate.getTime()) / (1000 * 60 * 60 * 24));
        if (daysSince > 30) {
            backupEl.innerHTML = '<div class="alert-item alert-warning">'
                + '<div class="alert-product">バックアップのお知らせ</div>'
                + '<div class="alert-detail">最後のエクスポートから ' + daysSince + ' 日経過しています。'
                + 'データのバックアップをお勧めします。</div>'
                + '</div>';
            backupEl.hidden = false;
        } else {
            backupEl.hidden = true;
        }
        return;
    }
    backupEl.innerHTML = '<div class="alert-item alert-warning">'
        + '<div class="alert-product">バックアップのお知らせ</div>'
        + '<div class="alert-detail">まだデータのバックアップが行われていません。'
        + '設定画面からエクスポートしてください。</div>'
        + '</div>';
    backupEl.hidden = false;
}

// =============================================================================
// 14. Reports
// =============================================================================

async function loadReports(subTab) {
    const shown = showSubTab('reports', subTab || currentSubTab['reports'] || 'report-stock');
    switch (shown) {
        case 'report-stock':
            await loadStockReport();
            break;
        case 'report-history':
            await loadHistoryReport();
            break;
        case 'report-expiry':
            await loadExpiryReport();
            break;
        case 'report-variance':
            await loadVarianceReport();
            break;
    }
}

async function loadStockReport() {
    const isCurrent = beginRender('report-stock');
    const TanaCalc = window.TanaCalc;

    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    if (!isCurrent()) return;
    const activeProducts = products.filter(p => p.isActive !== false);

    const categoryEl = document.getElementById('stock-report-category');
    const category = categoryEl ? categoryEl.value : '';
    const filteredProducts = TanaCalc.filterByCategory(activeProducts, category);

    const reportData = TanaCalc.buildStockSummaryReport(filteredProducts, transactions, lowStockThreshold);

    const sortEl = document.getElementById('stock-report-sort');
    const sortValue = sortEl ? sortEl.value : 'name';
    if (sortValue === 'name') {
        reportData.sort((a, b) => String(a.productName || '').localeCompare(String(b.productName || ''), 'ja'));
    } else if (sortValue === 'stock-asc') {
        reportData.sort((a, b) => a.currentStock - b.currentStock);
    } else if (sortValue === 'stock-desc') {
        reportData.sort((a, b) => b.currentStock - a.currentStock);
    } else if (sortValue === 'value') {
        // 在庫金額の列に出す値（buildStockSummaryReport の stockValue）と同じ値で並べる
        reportData.sort((a, b) => b.stockValue - a.stockValue);
    }

    const containerEl = document.getElementById('stock-report-table');
    if (!containerEl) return;

    if (reportData.length === 0) {
        containerEl.innerHTML = '<div class="empty-state"><p>データがありません</p></div>';
        return;
    }

    // 列が多くスマホ幅に収まらないので、表は枠（report-table-wrap）の中で横に動かす（ページは横にずらさない）
    let html = '<div class="report-table-wrap"><table class="report-table">'
        + '<thead><tr>'
        + '<th>商品コード</th><th>商品名</th><th>カテゴリ</th>'
        + '<th>現在庫</th><th class="amount-cell">在庫金額</th><th>最低在庫</th><th>状態</th>'
        + '</tr></thead><tbody>';

    const STATUS_VIEW = { zero: '欠品', low: '不足', normal: '正常' };
    reportData.forEach(row => {
        const status = Object.prototype.hasOwnProperty.call(STATUS_VIEW, row.status) ? row.status : 'normal';
        html += '<tr class="clickable-row" data-product-id="' + esc(row.productId || '') + '">'
            + '<td>' + esc(row.productCode || '') + '</td>'
            + '<td>' + esc(row.productName || '') + '</td>'
            + '<td>' + esc(TanaCalc.getCategoryLabel(row.category)) + '</td>'
            + '<td>' + num(row.currentStock) + ' ' + esc(row.unit || '') + '</td>'
            + '<td class="amount-cell">' + esc(TanaCalc.formatStockValue(row)) + '</td>'
            + '<td>' + num(row.minStock) + '</td>'
            + '<td><span class="status-' + status + '">' + STATUS_VIEW[status] + '</span></td>'
            + '</tr>';
    });

    html += '</tbody></table></div>';
    containerEl.innerHTML = html;
}

async function loadHistoryReport() {
    const isCurrent = beginRender('report-history');
    const TanaCalc = window.TanaCalc;

    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    if (!isCurrent()) return;

    // 商品の選択肢は毎回作り直す（後から登録した商品を出す）
    const productFilterEl = document.getElementById('report-history-product');
    fillProductSelect(productFilterEl, sortedActiveProducts(products), 'すべて', p => String(p.name || ''));

    const dateFromEl = document.getElementById('report-history-date-from');
    const dateToEl = document.getElementById('report-history-date-to');
    const typeFilterEl = document.getElementById('report-history-type');
    const productId = productFilterEl ? productFilterEl.value : '';
    const transactionType = typeFilterEl ? typeFilterEl.value : '';

    const reportData = TanaCalc.buildTransactionReport(transactions, products, {
        dateFrom: dateFromEl ? dateFromEl.value : '',
        dateTo: dateToEl ? dateToEl.value : '',
        productId: productId || undefined,
        transactionType: transactionType || undefined,
    });

    const containerEl = document.getElementById('history-report-table');
    if (!containerEl) return;

    if (reportData.length === 0) {
        containerEl.innerHTML = '<div class="empty-state"><p>データがありません</p></div>';
        return;
    }

    let html = '<table class="report-table">'
        + '<thead><tr>'
        + '<th>日付</th><th>商品名</th><th>種類</th>'
        + '<th>数量</th><th>ロット</th><th>メモ</th>'
        + '</tr></thead><tbody>';

    reportData.forEach(row => {
        const view = Object.prototype.hasOwnProperty.call(TX_TYPE_VIEW, row.transactionType)
            ? TX_TYPE_VIEW[row.transactionType].label : String(row.transactionType || '');
        const qty = TanaCalc.quantityOf(row);
        html += '<tr class="clickable-row" data-product-id="' + esc(row.productId || '') + '">'
            + '<td>' + esc(row.date || '') + '</td>'
            + '<td>' + esc(row.productName || '') + '</td>'
            + '<td>' + esc(view) + '</td>'
            + '<td>' + (qty >= 0 ? '+' : '') + qty + '</td>'
            + '<td>' + esc(row.lotNumber || '') + '</td>'
            + '<td>' + esc(row.notes || '') + '</td>'
            + '</tr>';
    });

    html += '</tbody></table>';
    containerEl.innerHTML = html;
}

const EXPIRY_STATUS_LABELS = { expired: '期限切れ', warning: '注意', normal: '正常' };

async function loadExpiryReport() {
    const isCurrent = beginRender('report-expiry');
    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    if (!isCurrent()) return;
    const activeProducts = products.filter(p => p.isActive !== false);

    const reportData = window.TanaCalc.buildExpiryReport(transactions, activeProducts, new Date(), defaultExpiryAlertDays);

    const containerEl = document.getElementById('expiry-report-table');
    if (!containerEl) return;

    if (reportData.length === 0) {
        containerEl.innerHTML = '<div class="empty-state"><p>期限管理データがありません</p></div>';
        return;
    }

    let html = '<table class="report-table">'
        + '<thead><tr>'
        + '<th>商品名</th><th>ロット番号</th><th>使用期限</th>'
        + '<th>残日数</th><th>状態</th>'
        + '</tr></thead><tbody>';

    reportData.forEach(row => {
        const status = Object.prototype.hasOwnProperty.call(EXPIRY_STATUS_LABELS, row.status) ? row.status : 'normal';
        // 行のクラスは expiry-row-*（expiry-* はバッジの見た目で、tr に付けると行が崩れる）
        html += '<tr class="expiry-row-' + status + ' clickable-row" data-product-id="' + esc(row.productId || '') + '">'
            + '<td>' + esc(row.productName || '') + '</td>'
            + '<td>' + esc(row.lotNumber || '') + '</td>'
            + '<td>' + esc(row.expiryDate || '') + '</td>'
            + '<td>' + num(row.daysUntil) + ' 日</td>'
            + '<td><span class="expiry-' + status + '-badge">' + EXPIRY_STATUS_LABELS[status] + '</span></td>'
            + '</tr>';
    });

    html += '</tbody></table>';
    containerEl.innerHTML = html;
}

async function loadVarianceReport() {
    const isCurrent = beginRender('report-variance');
    const counts = await dbGetAll('inventory_counts');
    if (!isCurrent()) return;
    const str = (v) => (typeof v === 'string' ? v : '');
    const completedCounts = counts
        .filter(c => c.status === 'completed')
        .sort((a, b) => str(b.countDate).localeCompare(str(a.countDate)));

    const containerEl = document.getElementById('variance-report-table');
    const selectorEl = document.getElementById('variance-session-select');
    if (!containerEl) return;

    if (selectorEl) {
        const currentValue = selectorEl.value;
        selectorEl.innerHTML = '<option value="">棚卸を選択</option>';
        completedCounts.forEach(count => {
            const option = document.createElement('option');
            option.value = count.id;
            option.textContent = str(count.countDate) + ' (' + (Array.isArray(count.items) ? count.items.length : 0) + ' 品目)';
            selectorEl.appendChild(option);
        });
        selectorEl.value = completedCounts.some(c => c.id === currentValue) ? currentValue : '';
    }

    const selectedId = selectorEl ? selectorEl.value : '';
    if (!selectedId) {
        containerEl.innerHTML = '<div class="empty-state"><p>棚卸を選択してください</p></div>';
        return;
    }

    const selectedCount = completedCounts.find(c => c.id === selectedId);
    if (!selectedCount || !Array.isArray(selectedCount.items)) {
        containerEl.innerHTML = '<div class="empty-state"><p>データがありません</p></div>';
        return;
    }

    let html = '<table class="report-table">'
        + '<thead><tr>'
        + '<th>商品名</th><th>商品コード</th>'
        + '<th>理論在庫</th><th>実在庫</th><th>差異</th>'
        + '</tr></thead><tbody>';

    window.TanaCalc.buildVarianceReport(selectedCount).items.forEach(item => {
        const system = num(item.systemQuantity);
        const actual = num(item.actualQuantity);
        const diff = actual - system;
        html += '<tr class="' + (diff !== 0 ? 'variance-diff' : '') + ' clickable-row" data-product-id="' + esc(item.productId || '') + '">'
            + '<td>' + esc(item.productName || '') + '</td>'
            + '<td>' + esc(item.productCode || '') + '</td>'
            + '<td>' + system + '</td>'
            + '<td>' + actual + '</td>'
            + '<td>' + (diff > 0 ? '+' : '') + diff + '</td>'
            + '</tr>';
    });

    html += '</tbody></table>';
    containerEl.innerHTML = html;
}

// =============================================================================
// 15. Settings
// =============================================================================

/** 在庫設定を画面の動きに写す（壊れた値は既定値に直す） */
function applyInventorySettings(raw) {
    const inv = window.TanaCalc.normalizeInventorySettings(raw);
    scanSoundEnabled = inv.scanSoundEnabled;
    defaultTransactionType = inv.defaultTransactionType;
    defaultExpiryAlertDays = inv.expiryWarningDays;
    lowStockThreshold = inv.lowStockThreshold;
    return inv;
}

async function initAppSettings() {
    applyInventorySettings(await getSetting('inventory_settings'));
}

async function loadSettings() {
    const isCurrent = beginRender('settings');
    // Load business info (旧 clinic_info からのマイグレーション)
    let businessInfo = await getSetting('business_info');
    if (!businessInfo) {
        const legacy = await getSetting('clinic_info');
        if (legacy && typeof legacy === 'object') {
            businessInfo = {
                businessName: legacy.clinicName || '',
                contactName: legacy.ownerName || '',
                zipCode: legacy.zipCode || '',
                address: legacy.address || '',
                phone: legacy.phone || '',
            };
            await saveSetting('business_info', businessInfo);
        }
    }
    const invSettings = await getSetting('inventory_settings');
    const notifEnabled = await getSetting('notification_enabled');
    const lastExport = await getSetting('last_export_time');
    const products = await dbGetAll('products');
    const transactions = await dbGetAll('stock_transactions');
    const counts = await dbGetAll('inventory_counts');
    if (!isCurrent()) return;

    // 保存が無い項目は空・既定値に戻す（全削除の後に前の値を残さない）
    const info = businessInfo && typeof businessInfo === 'object' ? businessInfo : {};
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = typeof val === 'string' ? val : '';
    };
    setVal('business-name', info.businessName);
    setVal('contact-name', info.contactName);
    setVal('zip-code', info.zipCode);
    setVal('address', info.address);
    setVal('phone', info.phone);

    const inv = applyInventorySettings(invSettings);
    const thresholdEl = document.getElementById('setting-low-stock-threshold');
    if (thresholdEl) thresholdEl.value = inv.lowStockThreshold;
    const expiryEl = document.getElementById('default-expiry-alert-days');
    if (expiryEl) expiryEl.value = inv.expiryWarningDays;
    const scanSoundEl = document.getElementById('scan-sound-enabled');
    if (scanSoundEl) scanSoundEl.checked = inv.scanSoundEnabled;
    const defaultTxEl = document.getElementById('default-transaction-type');
    if (defaultTxEl) defaultTxEl.value = inv.defaultTransactionType;

    const notifEl = document.getElementById('setting-notify-enabled');
    if (notifEl) notifEl.checked = notifEnabled !== false;

    const lastExportEl = document.getElementById('setting-last-export');
    if (lastExportEl) {
        const d = lastExport ? new Date(lastExport) : null;
        if (d && !isNaN(d)) {
            lastExportEl.textContent = '最終エクスポート: '
                + d.getFullYear() + '/'
                + String(d.getMonth() + 1).padStart(2, '0') + '/'
                + String(d.getDate()).padStart(2, '0') + ' '
                + String(d.getHours()).padStart(2, '0') + ':'
                + String(d.getMinutes()).padStart(2, '0');
        } else {
            lastExportEl.textContent = 'エクスポート履歴なし';
        }
    }

    const dataCountEl = document.getElementById('setting-data-counts');
    if (dataCountEl) {
        dataCountEl.textContent = '商品: ' + products.filter(p => p.isActive !== false).length + ' 件'
            + ' / 取引: ' + transactions.length + ' 件'
            + ' / 棚卸: ' + counts.length + ' 件';
    }
}

async function saveBusinessInfo() {
    const getValue = (id) => {
        const el = document.getElementById(id);
        return el ? el.value.trim() : '';
    };

    const businessInfo = {
        businessName: getValue('business-name'),
        contactName: getValue('contact-name'),
        zipCode: getValue('zip-code'),
        address: getValue('address'),
        phone: getValue('phone'),
    };

    const check = window.TanaCalc.validateSettingValue('business_info', businessInfo);
    if (!check.valid) {
        showToast(check.errors[0], 'error');
        return;
    }
    try {
        await saveSetting('business_info', businessInfo);
        showToast('事業者情報を保存しました', 'success');
    } catch (err) {
        console.error('Failed to save business info:', err);
        showToast('保存に失敗しました', 'error');
    }
}

async function saveInventorySettings() {
    const TanaCalc = window.TanaCalc;
    const threshold = readIntField('setting-low-stock-threshold', '在庫アラートの閾値', 0, TanaCalc.MAX_QUANTITY);
    const expiry = readIntField('default-expiry-alert-days', '期限アラート日数', TanaCalc.DEFAULT_EXPIRY_ALERT_DAYS, TanaCalc.MAX_EXPIRY_ALERT_DAYS);
    const firstError = [threshold, expiry].find(r => r.error);
    if (firstError) {
        showToast(firstError.error, 'error');
        return;
    }
    const scanSoundEl = document.getElementById('scan-sound-enabled');
    const defaultTxEl = document.getElementById('default-transaction-type');
    const invSettings = TanaCalc.normalizeInventorySettings({
        lowStockThreshold: threshold.value,
        expiryWarningDays: expiry.value,
        scanSoundEnabled: scanSoundEl ? scanSoundEl.checked : true,
        defaultTransactionType: defaultTxEl ? defaultTxEl.value : 'receive',
    });

    try {
        await saveSetting('inventory_settings', invSettings);
        applyInventorySettings(invSettings);
        showToast('在庫設定を保存しました', 'success');
    } catch (err) {
        console.error('Failed to save inventory settings:', err);
        showToast('保存に失敗しました', 'error');
    }
}

// Data management
async function exportData() {
    try {
        const products = await dbGetAll('products');
        const transactions = await dbGetAll('stock_transactions');
        const counts = await dbGetAll('inventory_counts');

        // settings をオブジェクト形式で収集（pado パターン）
        // インポートで受け付ける設定と同じキー（通知の ON/OFF も戻せるように）
        const settingKeys = ['business_info', 'inventory_settings', 'notification_enabled'];
        const settings = {};
        for (const key of settingKeys) {
            const val = await getSetting(key);
            if (val !== null) settings[key] = val;
        }

        const exportObj = {
            exportedAt: new Date().toISOString(),
            appName: 'tana',
            version: '1.0.0',
            products,
            stock_transactions: transactions,
            inventory_counts: counts,
            settings,
        };

        const jsonStr = JSON.stringify(exportObj, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const now = new Date();
        const filename = 'tana_export_'
            + now.getFullYear()
            + String(now.getMonth() + 1).padStart(2, '0')
            + String(now.getDate()).padStart(2, '0')
            + '_'
            + String(now.getHours()).padStart(2, '0')
            + String(now.getMinutes()).padStart(2, '0')
            + String(now.getSeconds()).padStart(2, '0')
            + '.json';

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        // Update last export time
        await saveSetting('last_export_time', new Date().toISOString());

        const pc = products.length;
        const tc = transactions.length;
        const cc = counts.length;
        showToast(pc + '件の商品、' + tc + '件の取引、' + cc + '件の棚卸をエクスポートしました', 'success');

        // Refresh settings display
        await loadSettings();
    } catch (err) {
        console.error('Export failed:', err);
        showToast('エクスポートに失敗しました', 'error');
    }
}

/** P-NNNN の最大の番号（形の違うコードは数えない） */
function maxProductCodeNumber(codes) {
    return codes.reduce((max, code) => {
        const m = typeof code === 'string' ? /^P-(\d{4})$/.exec(code) : null;
        return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
}

/**
 * 検証済みのデータを1つのトランザクションで書く。読み取り（既存の商品・進行中の棚卸）・確かめ・書き込みを
 * 同じトランザクションで行い、続けられないときは何も書かずに取り消す。
 * - 取引の商品が、ファイルにも DB にも無ければ取り消す（確認の間に別のタブで消された場合も）
 * - 進行中の棚卸が2件以上になるなら取り消す
 * - 既存の有効な商品（上書きされないもの）と商品コードが重なる有効な商品は、P-NNNN の最大値＋1 から振り直す
 * @param {object} data - validateImportData の data
 * @param {object} [opts] - {skipExisting: true} で既存の id を書かない（サンプルの読み込み）。{markInitialized: true}
 * @returns {Promise<{written: object, renumbered: Array}>}
 */
function writeImportTx(data, opts) {
    const options = opts || {};
    const stores = ['products', 'stock_transactions', 'inventory_counts', 'app_settings'];
    return runWriteTx(stores, (tx, ctx) => {
        const productStore = tx.objectStore('products');
        const countStore = tx.objectStore('inventory_counts');
        const productsReq = productStore.getAll();
        productsReq.onsuccess = ctx.guard(() => {
            const countsReq = countStore.getAll();
            countsReq.onsuccess = ctx.guard(() => {
                const txReq = tx.objectStore('stock_transactions').getAll();
                txReq.onsuccess = ctx.guard(() => {
                    ctx.result = applyImport(tx, data, options, productsReq.result, countsReq.result, txReq.result);
                });
            });
        });
    });
}

function applyImport(tx, data, options, existingProducts, existingCounts, existingTransactions) {
    const existingById = new Map(existingProducts.map(p => [p.id, p]));
    const skip = (store, id) => options.skipExisting && store.has(id);
    const products = data.products.filter(p => !skip(existingById, p.id));
    const fileIds = new Set(products.map(p => p.id));

    // 取引の商品は、書き込み後に存在すること
    data.stock_transactions.forEach(t => {
        if (!fileIds.has(t.productId) && !existingById.has(t.productId)) {
            throw new Error('取引の商品が見つかりません（' + t.productId + '）');
        }
    });

    // 既存の取引と合わせた商品ごとの在庫が ±MAX_STOCK に収まること（超えると画面の操作で直せない）
    const overflow = window.TanaCalc.findStockOverflow(existingTransactions || [], data.stock_transactions, options);
    if (overflow) {
        const product = data.products.find(p => p.id === overflow.productId) || existingById.get(overflow.productId);
        throw new Error('在庫が上限（' + window.TanaCalc.MAX_STOCK + '）を超えます（' + (product ? product.name : overflow.productId)
            + ': ' + overflow.stock + '）。データは変更していません');
    }

    // 進行中の棚卸は全体で1件まで
    const countIds = new Set(existingCounts.map(c => c.id));
    const importedCounts = data.inventory_counts.filter(c => !skip(countIds, c.id));
    // 進行中の棚卸の品目は、書き込み後に存在する商品を指すこと（完了すると調整の取引を書くため）
    importedCounts.filter(c => c.status === 'in_progress').forEach(c => c.items.forEach(item => {
        if (!fileIds.has(item.productId) && !existingById.has(item.productId)) {
            throw new Error('進行中の棚卸の商品が見つかりません（' + item.productId + '）');
        }
    }));
    const fileCountIds = new Set(importedCounts.map(c => c.id));
    // 上限を超える調整（棚卸で上限超えの在庫を直したもの）は、既存と合わせた後も根拠の棚卸と一致すること。
    // 棚卸だけを上書きして根拠を壊すと、その後のバックアップが取り込めなくなる
    const mergedTx = new Map((existingTransactions || []).map(t => [t.id, t]));
    data.stock_transactions.forEach(t => { if (!(options.skipExisting && mergedTx.has(t.id))) mergedTx.set(t.id, t); });
    const mergedCounts = existingCounts.filter(c => !fileCountIds.has(c.id)).concat(importedCounts);
    // 既存と合わせた数量の合計が安全な整数に収まること（足す順で在庫が変わらないように）
    if (window.TanaCalc.quantitySumExceedsSafe([...mergedTx.values()])) {
        throw new Error('在庫が上限を超える計算になります（数量の合計が大きすぎます）。データは変更していません');
    }
    const unjustified = window.TanaCalc.findUnjustifiedOverLimit([...mergedTx.values()], mergedCounts);
    if (unjustified) {
        throw new Error('上限を超える棚卸の調整（' + unjustified.id + '）と、その棚卸の記録が合わなくなります。データは変更していません');
    }
    const inProgress = existingCounts.filter(c => c.status === 'in_progress' && !fileCountIds.has(c.id)).length
        + importedCounts.filter(c => c.status === 'in_progress').length;
    if (inProgress > 1) throw new Error('進行中の棚卸が2件以上になります。進行中の棚卸を完了または中止してから取り込んでください');

    // 商品コードの重なりは振り直す（番号は最大値＋1 を1回だけ数えて、順に足す）
    const keptActiveCodes = new Set(existingProducts
        .filter(p => p.isActive !== false && !fileIds.has(p.id))
        .map(p => p.productCode));
    let next = maxProductCodeNumber(existingProducts.map(p => p.productCode).concat(products.map(p => p.productCode))) + 1;
    const renumbered = [];
    const toWrite = products.map(p => {
        if (p.isActive === false || !keptActiveCodes.has(p.productCode)) return p;
        if (next > 9999) throw new Error('商品コードの振り直しが上限（P-9999）を超えます');
        const code = 'P-' + String(next++).padStart(4, '0');
        renumbered.push({ from: p.productCode, to: code, productId: p.id });
        return { ...p, productCode: code };
    });
    // 振り直した商品を指す棚卸の品目も、新しいコードで書く（商品 id で突き合わせる）
    const newCodeById = new Map(renumbered.map(r => [r.productId, r.to]));
    const counts = importedCounts.map(c => (c.items.some(i => newCodeById.has(i.productId))
        ? { ...c, items: c.items.map(i => (newCodeById.has(i.productId) ? { ...i, productCode: newCodeById.get(i.productId) } : i)) }
        : c));

    const productStore = tx.objectStore('products');
    toWrite.forEach(p => productStore.put(p));
    const txStore = tx.objectStore('stock_transactions');
    data.stock_transactions.forEach(t => (options.skipExisting ? txStore.add(t) : txStore.put(t)));
    const countStore = tx.objectStore('inventory_counts');
    counts.forEach(c => countStore.put(c.status === 'completed'
        ? { ...c, varianceReport: window.TanaCalc.buildVarianceReport(c) }
        : c));
    const settingStore = tx.objectStore('app_settings');
    Object.keys(data.settings).forEach(key => settingStore.put({ id: key, value: data.settings[key] }));
    if (options.markInitialized) settingStore.put({ id: INITIALIZED_KEY, value: true });

    return {
        written: { products: toWrite.length, transactions: data.stock_transactions.length, counts: counts.length },
        renumbered,
    };
}

async function importData(event) {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    try {
        await runExclusive('import', () => importFromFile(file));
    } finally {
        input.value = '';
    }
}

async function importFromFile(file) {
    const TanaCalc = window.TanaCalc;
    const sizeError = TanaCalc.checkImportFileSize(file.size);
    if (sizeError) {
        showToast('インポートエラー: ' + sizeError, 'error');
        return;
    }

    let raw;
    try {
        raw = JSON.parse(await file.text());
    } catch (e) {
        showToast('JSONファイルの形式が不正です', 'error');
        return;
    }

    const existingIds = (await dbGetAll('products')).map(p => p.id);
    const result = TanaCalc.validateImportData(raw, { existingProductIds: existingIds });
    if (!result.valid) {
        showToast('インポートエラー: ' + result.errors.join(', '), 'error');
        return;
    }

    const msg = '以下のデータをインポートします:\n'
        + '- 商品: ' + result.counts.products + '件\n'
        + '- 取引: ' + result.counts.stock_transactions + '件\n'
        + '- 棚卸: ' + result.counts.inventory_counts + '件\n'
        + '- 設定: ' + result.counts.settings + '件\n\n'
        + '既存データとマージされます。続行しますか？';
    if (!await showConfirm(msg)) return;

    try {
        const { renumbered } = await writeImportTx(result.data);
        const note = renumbered.length
            ? '（商品コードの重複 ' + renumbered.length + ' 件を振り直しました: '
                + renumbered.slice(0, 3).map(r => r.from + '→' + r.to).join('、') + (renumbered.length > 3 ? ' ほか' : '') + '）'
            : '';
        showToast('インポートが完了しました' + note, 'success');
    } catch (err) {
        console.error('Import failed:', err);
        const known = err && /^(取引の商品|進行中の棚卸|商品コードの振り直し|在庫が上限|上限を超える棚卸の調整)/.test(err.message);
        showToast('インポートエラー: ' + (known ? err.message : '書き込みに失敗しました。データは変更していません'), 'error');
    }
    await initAppSettings();
    switchTab(currentTab);
}

async function deleteAllData() {
    const confirmed1 = await showConfirm('全てのデータを削除しますか？\nこの操作は取り消せません。');
    if (!confirmed1) return;

    // 確認のため「削除」と入力させる
    const typed = await showConfirm('確認のため「削除」と入力してください', { withInput: true });
    if (typed !== '削除') {
        showToast('削除がキャンセルされました', 'info');
        return;
    }

    try {
        // 全ストアを空にし、同じトランザクションで「初回起動を済ませた」印を書く（再読み込みでサンプルを戻さない）
        await runWriteTx(['products', 'stock_transactions', 'inventory_counts', 'app_settings'], (tx) => {
            ['products', 'stock_transactions', 'inventory_counts', 'app_settings'].forEach(s => tx.objectStore(s).clear());
            tx.objectStore('app_settings').put({ id: INITIALIZED_KEY, value: true });
        });
        activeCountId = null;
        applyInventorySettings(null);
        showToast('全データを削除しました', 'success');
        switchTab('dashboard');
    } catch (err) {
        console.error('Delete all failed:', err);
        showToast('データ削除に失敗しました', 'error');
    }
}

/** サンプルデータを読み、検証する。不正なら null */
async function fetchSampleData() {
    const response = await fetch('sample_data.json', { cache: 'no-store' });
    if (!response.ok) return null;
    const result = window.TanaCalc.validateImportData(await response.json(), { existingProductIds: [] });
    if (!result.valid) {
        console.error('Sample data is invalid:', result.errors);
        return null;
    }
    return result.data;
}

/** サンプルの設定は、まだ無いキーだけ書く */
async function onlyMissingSettings(settings) {
    const out = {};
    for (const key of Object.keys(settings)) {
        if (await getSetting(key) === null) out[key] = settings[key];
    }
    return out;
}

async function loadSampleData() {
    try {
        const data = await fetchSampleData();
        if (!data) {
            showToast('サンプルデータの読み込みに失敗しました', 'error');
            return;
        }
        const confirmed = await showConfirm(
            'サンプルデータをインポートします。既存データとマージされ、重複するIDは自動的にスキップされます。'
        );
        if (!confirmed) return;

        const existingTxIds = new Set((await dbGetAll('stock_transactions')).map(t => t.id));
        const sample = {
            ...data,
            stock_transactions: data.stock_transactions.filter(t => !existingTxIds.has(t.id)),
            settings: await onlyMissingSettings(data.settings),
        };
        const { written } = await writeImportTx(sample, { skipExisting: true });
        showToast('インポート完了: 商品' + written.products + '件、取引' + written.transactions + '件、棚卸' + written.counts + '件', 'success');
        await initAppSettings();
        switchTab(currentTab);
    } catch (err) {
        console.error('Sample data load failed:', err);
        showToast('サンプルデータの読み込みに失敗しました', 'error');
    }
}

/** 初回起動のときだけサンプルを入れる。入れたら同じトランザクションで初回起動の印を書く */
async function autoLoadSampleData() {
    try {
        const data = await fetchSampleData();
        if (!data) return;
        await writeImportTx(data, { skipExisting: true, markInitialized: true });
        await initAppSettings();
        switchTab('dashboard');
        showToast('サンプルデータを読み込みました。ご自身のデータで始める場合は、設定タブの「全データ削除」からリセットできます。', 'info');
    } catch (err) {
        console.error('Auto sample data load failed:', err);
    }
}

// =============================================================================
// 16. Notification Check
// =============================================================================

const NOTIFY_URL = '/notify.html';

async function checkNotification() {
    try {
        const enabled = await getSetting('notification_enabled');
        if (enabled === false) return;

        const res = await fetch(NOTIFY_URL + '?_t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;

        const html = await res.text();
        const newHash = await hashString(html);
        const savedHash = await getSetting('notification_hash');

        if (newHash !== savedHash) {
            _pendingNotificationHash = newHash;
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        }
    } catch (e) {
        // オフライン or ネットワークエラー時は静かにスキップ
    }
}

/**
 * お知らせ（押すと開いて既読にする）を帯に出す。帯に別の知らせ（info・error）が出ている間は待ち、その知らせを閉じたら出る。
 * 押したときの処理は帯に出ている間だけ付ける（renderBand。外すのは detachNotificationClick）
 */
function showNotificationToast(text) {
    const item = { text, type: 'info', notify: true };
    const current = shownBand();
    if (current && !sameBandItem(current, item)) enqueueBand(item);
    else renderBand(item);
}

function openNotificationPage() {
    window.open(NOTIFY_URL, '_blank');
    if (_pendingNotificationHash) {
        saveSetting('notification_hash', _pendingNotificationHash);
        _pendingNotificationHash = null;
    }
}

// =============================================================================
// 17. PWA / Service Worker
// =============================================================================

/** 画面に戻ったときに更新を確かめる間隔の下限（戻るたびに sw.js を取りに行かない） */
const UPDATE_CHECK_MIN_INTERVAL_MS = 60 * 1000;
let lastVisibleUpdateCheck = 0;

/**
 * 入っている途中の新しい Service Worker が installed になったら（＝待っている新しい版がある）バナーを出す。
 * statechange は addEventListener で付ける（onstatechange に代入すると、checkForUpdate の待ちと上書きし合う）
 */
function watchInstallingWorker(worker) {
    const onState = () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
    };
    worker.addEventListener('statechange', onState);
    onState();
}

function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').then(reg => {
        // 既に待っている新しい版があればバナーを出す
        if (reg.waiting && navigator.serviceWorker.controller) {
            showUpdateBanner();
        }
        reg.addEventListener('updatefound', () => {
            if (reg.installing) watchInstallingWorker(reg.installing);
        });
        // 開いたままの画面に戻ったとき（PWA をホーム画面から開き直す・別のタブから戻る）も更新を確かめる。
        // ブラウザが自分で確かめるのは画面を読み込むときだけなので、開いたままだと新しい版に気づかない
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return;
            const now = Date.now();
            if (now - lastVisibleUpdateCheck < UPDATE_CHECK_MIN_INTERVAL_MS) return;
            lastVisibleUpdateCheck = now;
            reg.update().catch(() => { /* オフラインなら次に戻ったときに確かめる */ });
        });
    }).catch(err => {
        console.log('Service Worker registration failed:', err);
    });
}

function showUpdateBanner() {
    const banner = document.getElementById('update-banner');
    if (banner) {
        banner.hidden = false;
        banner.classList.add('visible');
    }
}

function applyUpdate() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.getRegistration().then(reg => {
        if (reg && reg.waiting) {
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                window.location.reload();
            });
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        } else {
            window.location.reload();
        }
    });
}

/** 入っている途中の Service Worker が入り終わる（installed）か、失敗する（redundant）まで待ち、その状態を返す */
function waitWorkerSettled(worker) {
    return new Promise((resolve) => {
        const done = () => {
            if (worker.state !== 'installing') {
                worker.removeEventListener('statechange', done);
                resolve(worker.state);
            }
        };
        worker.addEventListener('statechange', done);
        done();
    });
}

/**
 * 設定の「アップデートを確認」。確かめている間はボタンを押せない（data-busy にも入る）。
 * 待っている新しい版があればバナーで知らせ（トーストは上端でバナーに重なるので出さない）、無ければ「最新バージョンです」
 */
function checkForUpdate() {
    if (!('serviceWorker' in navigator)) {
        showToast('このブラウザはService Workerに対応していません', 'warning');
        return Promise.resolve();
    }
    return runExclusive('check-update', async () => {
        try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg && !reg.waiting) {
                await reg.update();
                // 新しい版が入りきらなかった（プリキャッシュの取得に失敗して捨てられた）なら、最新とは言わず失敗を知らせる
                if (reg.installing && await waitWorkerSettled(reg.installing) === 'redundant') {
                    throw new Error('新しい版の Service Worker が入りませんでした');
                }
            }
            if (reg && reg.waiting && navigator.serviceWorker.controller) {
                showUpdateBanner();
                return;
            }
            showToast('最新バージョンです', 'success');
        } catch (err) {
            showToast('更新の確認に失敗しました', 'error');
        }
    }, document.getElementById('check-update-btn'));
}

// =============================================================================
// 18. Scroll Top
// =============================================================================

function setupScrollTop() {
    const scrollBtn = document.getElementById('scroll-top-btn');
    if (!scrollBtn) return;
    scrollBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
}

// =============================================================================
// 19. Version Display
// =============================================================================

function displayVersion() {
    const appInfo = window.APP_INFO;
    if (!appInfo) return;

    const versionEl = document.getElementById('app-version');
    if (versionEl) {
        versionEl.textContent = 'v' + (appInfo.version || '1.0.0');
    }

    const buildTimeEl = document.getElementById('app-build-time');
    if (buildTimeEl && appInfo.buildTime) {
        buildTimeEl.textContent = 'Build: ' + appInfo.buildTime;
    }

    const infoDisplay = document.getElementById('app-info-display');
    if (infoDisplay) {
        infoDisplay.textContent = 'Build: ' + (appInfo.buildTime || '---');
    }
}

// =============================================================================
// 20. Initialization
// =============================================================================

/**
 * 描いた一覧のクリックを1か所で拾う（HTML にインラインのイベント属性を書かない）
 * - data-action: show-product / show-count-history / open-numpad / complete-count / cancel-count / resolve-duplicate
 * - data-product-id: ダッシュボード・レポート・履歴の行 → 商品詳細
 */
function initActionDelegation() {
    document.addEventListener('click', (e) => {
        const actionEl = e.target.closest('[data-action]');
        if (actionEl) {
            switch (actionEl.dataset.action) {
                case 'show-product':
                    if (actionEl.dataset.id) trackBusy(showProductDetail(actionEl.dataset.id)).catch(err => console.error('Failed to show product:', err));
                    return;
                case 'show-count-history':
                    if (actionEl.dataset.countId) trackBusy(showCountHistoryDetail(actionEl.dataset.countId)).catch(err => console.error('Failed to show count:', err));
                    return;
                case 'open-numpad': {
                    const index = Number(actionEl.dataset.index);
                    if (Number.isInteger(index) && index >= 0) openNumpad(index);
                    return;
                }
                case 'complete-count':
                    completeCount();
                    return;
                case 'resolve-duplicate': {
                    const box = actionEl.closest('.count-dup');
                    const checked = box ? box.querySelector('input[type="radio"]:checked') : null;
                    if (box && checked) resolveDuplicateCount(box.dataset.dupProduct, Number(checked.value), renderedCountItemsJson);
                    return;
                }
                case 'cancel-count':
                    cancelCount();
                    return;
                default:
                    break;
            }
        }
        const item = e.target.closest('[data-product-id]');
        if (item && item.dataset.productId) trackBusy(showProductDetail(item.dataset.productId)).catch(err => console.error('Failed to show product:', err));
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    initToast();

    try {
        db = await openDB();
        window.db = db;
    } catch (err) {
        console.error('Failed to open database:', err);
        showToast('データベースの初期化に失敗しました', 'error');
        return;
    }

    // Register event listeners for all tabs
    document.querySelectorAll('#main-tab-nav button').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Sub-tab listeners for transactions
    const transactionTabEl = document.getElementById('tab-transactions');
    if (transactionTabEl) {
        transactionTabEl.querySelectorAll('.sub-tab-nav button').forEach(btn => {
            btn.addEventListener('click', () => {
                switchSubTab('transactions', btn.dataset.subtab);
            });
        });
    }

    // Sub-tab listeners for reports
    const reportsTabEl = document.getElementById('tab-reports');
    if (reportsTabEl) {
        reportsTabEl.querySelectorAll('.sub-tab-nav button').forEach(btn => {
            btn.addEventListener('click', () => {
                trackBusy(loadReports(btn.dataset.subtab)).catch(err => console.error('Failed to load report:', err));
            });
        });
    }

    // Product search/filter listeners
    const productSearch = document.getElementById('product-search');
    if (productSearch) {
        productSearch.addEventListener('input', filterProducts);
    }

    const productCategoryFilter = document.getElementById('product-category-filter');
    if (productCategoryFilter) {
        productCategoryFilter.addEventListener('change', filterProducts);
    }

    // Product form listeners
    const productSaveBtn = document.getElementById('save-product-btn');
    if (productSaveBtn) {
        productSaveBtn.addEventListener('click', saveProduct);
    }

    const productCancelBtn = document.getElementById('cancel-product-btn');
    if (productCancelBtn) {
        productCancelBtn.addEventListener('click', closeProductForm);
    }

    const productAddBtn = document.getElementById('add-product-btn');
    if (productAddBtn) {
        productAddBtn.addEventListener('click', () => openProductForm());
    }

    const photoInput = document.getElementById('photo-input');
    if (photoInput) {
        photoInput.addEventListener('change', handlePhotoInput);
    }

    const photoClearBtn = document.getElementById('clear-photo-btn');
    if (photoClearBtn) {
        photoClearBtn.addEventListener('click', clearPhoto);
    }

    // Track expiry checkbox toggles alert days group visibility
    const trackExpiryCheckbox = document.getElementById('product-track-expiry');
    if (trackExpiryCheckbox) {
        trackExpiryCheckbox.addEventListener('change', () => {
            const group = document.getElementById('expiry-alert-days-group');
            if (group) group.hidden = !trackExpiryCheckbox.checked;
        });
    }

    // Product detail close
    const productDetailCloseBtn = document.getElementById('close-product-detail');
    if (productDetailCloseBtn) {
        productDetailCloseBtn.addEventListener('click', closeProductDetail);
    }

    // Count history detail close
    const countHistoryDetailCloseBtn = document.getElementById('close-count-history-detail');
    if (countHistoryDetailCloseBtn) {
        countHistoryDetailCloseBtn.addEventListener('click', () => {
            const overlay = document.getElementById('count-history-detail-overlay');
            if (overlay) overlay.hidden = true;
        });
    }

    // Transaction form listeners
    ['receive', 'use', 'sell'].forEach(type => {
        const saveBtn = document.getElementById('save-' + type + '-btn');
        if (saveBtn) {
            saveBtn.addEventListener('click', () => saveTransaction(type));
        }

        const productSelect = document.getElementById(type + '-product');
        if (productSelect) {
            productSelect.addEventListener('change', (e) => onTransactionProductChange(e.target, type));
        }
    });

    // Transaction history filter listeners
    ['history-date-from', 'history-date-to', 'history-product-filter', 'history-type-filter'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', tracked(loadTransactionHistory));
        }
    });

    // Inventory count listeners
    const startCountBtn = document.getElementById('start-count-btn');
    if (startCountBtn) {
        startCountBtn.addEventListener('click', startNewCount);
    }


    // Settings listeners
    const saveBusinessBtn = document.getElementById('save-business-info-btn');
    if (saveBusinessBtn) {
        saveBusinessBtn.addEventListener('click', saveBusinessInfo);
    }

    const saveInventoryBtn = document.getElementById('save-inventory-settings-btn');
    if (saveInventoryBtn) {
        saveInventoryBtn.addEventListener('click', saveInventorySettings);
    }

    document.getElementById('btn-open-notification').addEventListener('click', openNotificationPage);
    document.getElementById('setting-notify-enabled').addEventListener('change', (e) => {
        trackBusy(saveSetting('notification_enabled', e.target.checked)).catch(err => console.error('Failed to save notification setting:', err));
    });

    const exportBtn = document.getElementById('export-data-btn');
    if (exportBtn) {
        exportBtn.addEventListener('click', exportData);
    }

    const importFile = document.getElementById('import-file');
    if (importFile) {
        importFile.addEventListener('change', importData);
    }

    const deleteAllBtn = document.getElementById('delete-all-btn');
    if (deleteAllBtn) {
        deleteAllBtn.addEventListener('click', deleteAllData);
    }

    const sampleDataBtn = document.getElementById('load-sample-data-btn');
    if (sampleDataBtn) {
        sampleDataBtn.addEventListener('click', loadSampleData);
    }

    initActionDelegation();

    const detailEditBtn = document.getElementById('product-detail-edit-btn');
    if (detailEditBtn) {
        detailEditBtn.addEventListener('click', () => {
            if (!detailProductId) return;
            const id = detailProductId;
            closeProductDetail();
            openProductForm(id);
        });
    }
    const detailDeleteBtn = document.getElementById('product-detail-delete-btn');
    if (detailDeleteBtn) {
        detailDeleteBtn.addEventListener('click', () => {
            if (detailProductId) deleteProduct(detailProductId);
        });
    }

    // --- Summary card navigation ---
    const totalProductsCard = document.getElementById('dashboard-total-products');
    if (totalProductsCard) {
        totalProductsCard.closest('.summary-item').classList.add('clickable-item');
        totalProductsCard.closest('.summary-item').addEventListener('click', () => {
            switchTab('products');
        });
    }
    const totalStockCard = document.getElementById('dashboard-total-stock');
    if (totalStockCard) {
        totalStockCard.closest('.summary-item').classList.add('clickable-item');
        totalStockCard.closest('.summary-item').addEventListener('click', () => {
            currentSubTab['reports'] = 'report-stock';
            switchTab('reports');
        });
    }

    // Quick action button listeners (dashboard)
    const quickScanReceive = document.getElementById('quick-scan-receive');
    if (quickScanReceive) {
        quickScanReceive.addEventListener('click', () => {
            openScanner(async (code) => {
                const product = await lookupByBarcode(code);
                if (product) {
                    switchTab('transactions');
                    switchSubTab('transactions', 'receive');
                    // 商品の選択肢を読み終えてから選ぶ（入出庫を初めて開いたときは、まだ選択肢が無い）
                    await populateProductDropdowns();
                    const select = document.getElementById('receive-product');
                    if (select) {
                        select.value = product.id;
                        onTransactionProductChange(select, 'receive');
                    }
                    showToast(product.name + ' を選択しました', 'success');
                } else {
                    await promptProductRegistration(code);
                }
            });
        });
    }

    const quickScanUse = document.getElementById('quick-scan-use');
    if (quickScanUse) {
        quickScanUse.addEventListener('click', () => {
            openScanner(async (code) => {
                const product = await lookupByBarcode(code);
                if (product) {
                    switchTab('transactions');
                    switchSubTab('transactions', 'use');
                    // 商品の選択肢を読み終えてから選ぶ（入出庫を初めて開いたときは、まだ選択肢が無い）
                    await populateProductDropdowns();
                    const select = document.getElementById('use-product');
                    if (select) {
                        select.value = product.id;
                        onTransactionProductChange(select, 'use');
                    }
                    showToast(product.name + ' を選択しました', 'success');
                } else {
                    await promptProductRegistration(code);
                }
            });
        });
    }

    const quickStartCount = document.getElementById('quick-start-count');
    if (quickStartCount) {
        quickStartCount.addEventListener('click', () => {
            switchTab('inventory');
            startNewCount();
        });
    }

    // Scan FAB listeners
    ['product-scan-fab', 'transaction-scan-fab'].forEach(fabId => {
        const scanFab = document.getElementById(fabId);
        if (scanFab) {
            scanFab.addEventListener('click', () => {
                openScanner(async (code) => {
                    // Default scan behavior: look up product
                    const product = await lookupByBarcode(code);
                    if (product) {
                        showProductDetail(product.id);
                    } else {
                        await promptProductRegistration(code);
                    }
                });
            });
        }
    });

    // Scanner close listener
    const scannerCloseBtn = document.getElementById('scan-close-btn');
    if (scannerCloseBtn) {
        scannerCloseBtn.addEventListener('click', closeScanner);
    }

    // Numpad button listeners
    // 確定ボタンも numpad-btn なので除く（確定は confirmNumpad だけが受け持つ）
    document.querySelectorAll('.numpad-btn').forEach(btn => {
        if (btn.id === 'numpad-confirm-btn' || btn.dataset.numpad === 'confirm') return;
        btn.addEventListener('click', () => numpadInput(btn.dataset.numpad));
    });

    const numpadConfirmBtn = document.getElementById('numpad-confirm-btn');
    if (numpadConfirmBtn) {
        numpadConfirmBtn.addEventListener('click', confirmNumpad);
    }

    const numpadCancelBtn = document.getElementById('numpad-cancel-btn');
    if (numpadCancelBtn) {
        numpadCancelBtn.addEventListener('click', closeNumpad);
    }

    // Confirm dialog is handled inline by showConfirm()

    // Update banner listener (バナー全体をクリック可能にする)
    const updateBanner = document.getElementById('update-banner');
    if (updateBanner) {
        updateBanner.addEventListener('click', applyUpdate);
    }

    const checkUpdateBtn = document.getElementById('check-update-btn');
    if (checkUpdateBtn) {
        checkUpdateBtn.addEventListener('click', checkForUpdate);
    }

    // Report history filter listeners
    const reportHistoryFrom = document.getElementById('report-history-date-from');
    if (reportHistoryFrom) {
        reportHistoryFrom.addEventListener('change', tracked(loadHistoryReport));
    }
    const reportHistoryTo = document.getElementById('report-history-date-to');
    if (reportHistoryTo) {
        reportHistoryTo.addEventListener('change', tracked(loadHistoryReport));
    }

    // Stock report filter listeners
    ['stock-report-category', 'stock-report-sort'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', tracked(loadStockReport));
    });

    // History report filter listeners
    ['report-history-product', 'report-history-type'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', tracked(loadHistoryReport));
    });

    // Variance report selector listener
    const varianceSelector = document.getElementById('variance-session-select');
    if (varianceSelector) {
        varianceSelector.addEventListener('change', tracked(loadVarianceReport));
    }

    // Scan buttons within transaction forms
    ['receive', 'use', 'sell'].forEach(type => {
        const scanBtn = document.getElementById(type + '-scan-btn');
        if (scanBtn) {
            scanBtn.addEventListener('click', () => {
                openScanner(async (code) => {
                    const product = await lookupByBarcode(code);
                    if (product) {
                        const select = document.getElementById(type + '-product');
                        if (select) {
                            select.value = product.id;
                            onTransactionProductChange(select, type);
                        }
                        showToast(product.name + ' を選択しました', 'success');
                    } else {
                        await promptProductRegistration(code);
                    }
                });
            });
        }
    });

    // Overlay × close button handler (generic for all overlays)
    document.querySelectorAll('.overlay-close-btn').forEach(btn => {
        // Skip buttons that already have specific click handlers
        if (btn.id === 'scan-close-btn') return;
        btn.addEventListener('click', () => {
            const overlay = btn.closest('.overlay');
            if (!overlay) return;
            if (overlay.id === 'confirm-dialog' && closeActiveDialog) closeActiveDialog();
            else if (overlay.id === 'numpad-overlay') closeNumpad();
            else overlay.hidden = true;
        });
    });

    // Overlay close on background click
    document.querySelectorAll('.overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                // 確認ダイアログは「キャンセル」として閉じる（待っている処理を終わらせる）
                if (overlay.id === 'confirm-dialog' && closeActiveDialog) {
                    closeActiveDialog();
                    return;
                }
                if (overlay.id === 'numpad-overlay') {
                    closeNumpad();
                    return;
                }
                overlay.hidden = true;
                // Clean up scanner if it was the scan overlay
                if (overlay.id === 'scan-overlay') {
                    closeScanner();
                }
            }
        });
    });

    // Load app settings (scan sound, default transaction type) before tab switch
    await initAppSettings();

    // Check URL params for initial tab
    const params = new URLSearchParams(window.location.search);
    const initialTab = params.get('tab') || 'dashboard';
    switchTab(initialTab);

    // Display version
    displayVersion();

    // Register service worker
    registerServiceWorker();

    // Setup scroll top
    setupScrollTop();

    // Check notifications
    checkNotification();

    // 初回起動のときだけサンプルデータを入れる（全削除の後は「初回起動を済ませた」印があるので入れない）
    try {
        if (await getSetting(INITIALIZED_KEY) !== true) {
            const products = await dbGetAll('products');
            if (products.length === 0) {
                await autoLoadSampleData();
            } else {
                await saveSetting(INITIALIZED_KEY, true);
            }
        }
    } catch (err) {
        console.error('Initial data check failed:', err);
    }

    // Signal that the app is fully initialized
    window.appReady = true;
});
