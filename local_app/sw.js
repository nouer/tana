/**
 * sw.js - 在庫管理アプリ (Tana) Service Worker
 * アセットキャッシュによる完全オフライン対応
 */

const CACHE_NAME = 'tana-v1.0.0-3e17ccd60d5e';

const PRECACHE_ASSETS = [
    '/',
    '/index.html',
    '/style.css',
    '/script.js',
    '/tana.calc.js',
    '/version.js',
    '/manifest.json',
    '/lib/html5-qrcode.min.js',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png',
    '/icons/apple-touch-icon.png',
    '/icons/favicon-32.png',
    '/icons/favicon-16.png',
    '/manual.html',
    '/promotion.html',
    '/usecases_showcase.html',
    '/docs.css'
];

const CACHE_PREFIX = 'tana-';

// 常にネットワークから取る（お知らせは変化を見るため、サンプルは毎回最新を検証するため）
const NETWORK_ONLY_PATHS = ['/notify.html', '/notify.css', '/sample_data.json'];

/**
 * キャッシュに入れてよい要求か。同じオリジンで、クエリが無く、ネットワーク専用でないものだけ
 * （クエリ付きの URL を入れると、お知らせの確認 ?_t= のたびにキャッシュが増え続ける）
 */
function isCacheable(request) {
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return false;
    if (url.search) return false;
    return !NETWORK_ONLY_PATHS.includes(url.pathname);
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            // 自分（tana-）の古いキャッシュだけを消す。同じオリジンの他のキャッシュには触らない
            .then((keys) => Promise.all(
                keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') {
        return;
    }
    if (!isCacheable(event.request)) {
        const url = new URL(event.request.url);
        // ?tab= などクエリ付きで開いた画面は、オフラインならキャッシュの index.html を返す（保存はしない）
        if (event.request.mode === 'navigate' && url.origin === self.location.origin
            && !NETWORK_ONLY_PATHS.includes(url.pathname)) {
            event.respondWith(fetch(event.request).catch(() => caches.match('/index.html')));
        }
        // それ以外はブラウザに任せる（キャッシュを読まず、書かない）
        return;
    }

    event.respondWith(
        caches.match(event.request)
            .then((cached) => {
                if (cached) {
                    return cached;
                }
                return fetch(event.request).then((response) => {
                    if (!response || response.status !== 200 || response.type !== 'basic') {
                        return response;
                    }
                    const responseClone = response.clone();
                    // 保存が終わるまで Service Worker を止めない
                    event.waitUntil(
                        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone))
                    );
                    return response;
                });
            })
            .catch(() => {
                if (event.request.destination === 'document') {
                    return caches.match('/index.html');
                }
                return Response.error();
            })
    );
});
