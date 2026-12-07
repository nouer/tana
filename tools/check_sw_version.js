'use strict';
/**
 * 配信するファイルを変えたのに Service Worker の版（sw.js の CACHE_NAME）を上げ忘れていないかを見る。
 *
 *   node tools/check_sw_version.js hash    # 今の配信ファイルの中身から作る版の印（12桁）を出す
 *   node tools/check_sw_version.js check   # sw.js の CACHE_NAME がその印で終わっていなければ失敗（scripts/test.sh の最初の段）
 *
 * なぜ要るか: sw.js は全ファイルをキャッシュから先に返す。sw.js が1バイトも変わらないまま配信を変えると、
 * すでに入れた端末は古い版を出し続け、更新の案内も出ない。版の更新を「別のコミットで手で走らせる」手順だけに
 * 頼っていたので、上げ忘れても何も止めなかった（pado では修正が数か月届かなかった）。
 *
 * 印は配信ファイルの中身から作るので、中身が変われば必ず変わり、変わらなければ同じになる。
 * scripts/generate_version.sh がこの印を CACHE_NAME に書く。対象は local_app の下の全ファイルから、
 * 配信しないもの（テスト・テストの道具・test-fixtures/・ドットファイル）と、版そのものを書く version.js を除いたもの。
 * sw.js は CACHE_NAME の行を空にして入れる（印が自分自身に掛からないように）。
 * vercel.json も入れる: キャッシュした応答は配信したときのヘッダー（CSP など）ごと残るので、ヘッダーを変えたら版も上げる。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APP_DIR = process.env.TANA_APP_DIR || path.join(__dirname, '..', 'local_app');
const CACHE_NAME_RE = /const CACHE_NAME = '([^']*)'/;
const PRECACHE_RE = /const PRECACHE_ASSETS = \[([\s\S]*?)\];/;

/** 配信しないファイル（テスト・テストの道具・古い版の置き場・ドットファイル）と、版そのものを書くファイル */
function excluded(rel) {
    const parts = rel.split('/');
    return /\.(test|spec)\.js$/.test(rel)
        || rel === 'e2e.helpers.js'
        || rel === 'version.js'
        || parts[0] === 'test-fixtures'
        || parts.some(p => p.startsWith('.'));
}

/** git が無視していて配信されないディレクトリ。ここに写しを書き出したまま版を作っても、印が変わらないようにする */
const NOT_SERVED_DIRS = new Set(['test-results', 'coverage', 'node_modules']);

function listFiles(dir, base = dir) {
    const out = [];
    for (const name of fs.readdirSync(dir).sort()) {
        // git が無視する書き出し先（テストの写し・到達率など）とドットファイルは配信されないので、印に入れない
        if (name.startsWith('.') || NOT_SERVED_DIRS.has(name)) continue;
        const full = path.join(dir, name);
        const rel = path.relative(base, full).split(path.sep).join('/');
        if (excluded(rel)) continue;
        if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base));
        else out.push(rel);
    }
    return out;
}

function contentHash(dir = APP_DIR) {
    const h = crypto.createHash('sha256');
    for (const rel of listFiles(dir)) {
        let body = fs.readFileSync(path.join(dir, rel));
        if (rel === 'sw.js') body = Buffer.from(body.toString('utf-8').replace(CACHE_NAME_RE, "const CACHE_NAME = ''"));
        h.update(rel).update('\0').update(body).update('\0');
    }
    return h.digest('hex').slice(0, 12);
}

/** sw.js の PRECACHE_ASSETS のうち、印の対象に入っていないもの（無いファイル・対象から外したファイル） */
function precacheOutsideHash(dir, sw) {
    const m = sw.match(PRECACHE_RE);
    if (!m) return null;
    const files = new Set(listFiles(dir));
    const STRING_RE = /'([^'\\]*)'|"([^"\\]*)"/g;
    // 文字列の並び（引用符は ' と "）だけを読む。それ以外の書き方（テンプレート文字列・変数）が混じれば読めないものとして止める
    const rest = m[1].replace(STRING_RE, '').replace(/\/\/[^\n]*/g, '').replace(/[\s,]/g, '');
    if (rest !== '') return [`（読めない書き方: ${rest.slice(0, 40)}）`];
    const assets = [...m[1].matchAll(STRING_RE)].map(x => x[1] ?? x[2]);
    // '/' は index.html と同じもの。version.js は版そのもの（印から外し、generate_version.sh が CACHE_NAME と一緒に書く）
    return assets
        .filter(a => a !== '/' && a !== '/version.js')
        .filter(a => !files.has(a.replace(/^\//, '')));
}

function check(dir = APP_DIR) {
    const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf-8');
    const m = sw.match(CACHE_NAME_RE);
    if (!m) return { ok: false, message: 'sw.js に CACHE_NAME がありません' };
    const outside = precacheOutsideHash(dir, sw);
    if (outside === null) return { ok: false, message: 'sw.js に PRECACHE_ASSETS がありません' };
    if (outside.length > 0) {
        return {
            ok: false,
            message: `sw.js の PRECACHE_ASSETS に、配信ファイルの印の対象に無いものがあります: ${outside.join(', ')}` +
                '（ファイルが無い、または tools/check_sw_version.js の excluded で外している）'
        };
    }
    const hash = contentHash(dir);
    if (!m[1].endsWith(`-${hash}`)) {
        return {
            ok: false,
            message: `配信ファイルが変わったのに Service Worker の版が上がっていません（CACHE_NAME '${m[1]}'、中身の印 ${hash}）。` +
                'bash scripts/generate_version.sh を実行して、version.js・sw.js も同じコミットに入れてください'
        };
    }
    return { ok: true, message: `Service Worker の版は配信ファイルの中身と一致しています（${m[1]}）` };
}

module.exports = { contentHash, check, listFiles };

if (require.main === module) {
    const cmd = process.argv[2];
    const dir = process.argv[3] || APP_DIR;
    if (cmd === 'hash') {
        console.log(contentHash(dir));
    } else if (cmd === 'check') {
        const r = check(dir);
        (r.ok ? console.log : console.error)(r.message);
        process.exit(r.ok ? 0 : 1);
    } else {
        console.error('使い方: node tools/check_sw_version.js hash|check [local_app のディレクトリ]');
        process.exit(2);
    }
}
