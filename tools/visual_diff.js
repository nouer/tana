#!/usr/bin/env node
/**
 * visual_diff.js - tools/visual_snapshots.js で撮った2組の写真を、同じ名前どうし画素で比べる。
 *
 *   node tools/visual_diff.js <前のフォルダ> <後のフォルダ> [差の画像の出力フォルダ]
 *
 * 1枚ごとに、大きさが同じか・違う画素の数を出す（threshold 0・includeAA。復号した画素の並びも突き合わせる）。差のある写真は、違う画素を赤で塗った画像を出力フォルダに書く
 * （既定は <後のフォルダ>/diff）。差があっても失敗にはしない（意図した差かどうかは人が画像で確かめる）。
 * 片方にしか無い写真があれば失敗で終わる。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');

const [before, after, outArg] = process.argv.slice(2);
if (!before || !after) {
    console.error('使い方: node tools/visual_diff.js <前のフォルダ> <後のフォルダ> [差の画像の出力フォルダ]');
    process.exit(2);
}
const out = outArg || path.join(after, 'diff');
fs.mkdirSync(out, { recursive: true });

const list = (dir) => fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort();
const names = [...new Set([...list(before), ...list(after)])];
const rows = [];
let missing = 0;
for (const name of names) {
    const a = path.join(before, name);
    const b = path.join(after, name);
    if (!fs.existsSync(a) || !fs.existsSync(b)) {
        rows.push({ name, result: fs.existsSync(a) ? '後に無い' : '前に無い' });
        missing++;
        continue;
    }
    const pa = PNG.sync.read(fs.readFileSync(a));
    const pb = PNG.sync.read(fs.readFileSync(b));
    if (pa.width !== pb.width || pa.height !== pb.height) {
        rows.push({ name, result: `大きさが違う ${pa.width}x${pa.height} → ${pb.width}x${pb.height}` });
        continue;
    }
    const diff = new PNG({ width: pa.width, height: pa.height });
    // threshold 0・includeAA で、アンチエイリアスと判定した画素も差に数える（既定では数えない）
    const n = pixelmatch(pa.data, pb.data, diff.data, pa.width, pa.height, { threshold: 0, includeAA: true });
    // 念のため、復号した画素の並びそのものも比べる（pixelmatch が 0 でもバイトが違えば差として出す）
    if (n === 0 && !pa.data.equals(pb.data)) {
        rows.push({ name, result: '画素の並びが違う（pixelmatch では 0）', size: `${pa.width}x${pa.height}` });
        continue;
    }
    if (n > 0) fs.writeFileSync(path.join(out, name), PNG.sync.write(diff));
    rows.push({ name, result: n === 0 ? '差なし' : `${n} 画素の差（${(100 * n / (pa.width * pa.height)).toFixed(3)}%）`, size: `${pa.width}x${pa.height}` });
}
for (const r of rows) console.log(`${r.name}\t${r.size || ''}\t${r.result}`);
const changed = rows.filter(r => r.result !== '差なし').length;
console.log(`\n${rows.length} 枚中 ${rows.length - changed} 枚が差なし、${changed} 枚に差（差の画像: ${out}）`);
process.exit(missing ? 1 : 0);
