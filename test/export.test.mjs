import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { gerberFiles, gerberLayer } from '../src/export/gerber.js';
import { kicadPcb } from '../src/export/kicad.js';
import { eagleBrd } from '../src/export/eagle.js';
import { zip, crc32 } from '../src/export/zip.js';
import { boardGeometry } from '../src/export/geometry.js';
import { LAYERS } from '../src/tones.js';

const ids = LAYERS.map((l) => l.id);
// 100 x 50 px art at 0.2 mm/px with 1 mm margin -> 22 x 12 mm board.
// One 1x1 px rect in the top-left corner of the art on every layer.
const job = { w: 100, h: 50, pitchMm: 0.2, marginMm: 1, layerIds: ids, rects: ids.map(() => Uint32Array.from([0, 0, 1, 1])) };
const date = new Date(2026, 10, 29, 12, 0, 0);

test('geometry includes the margin', () => {
  const g = boardGeometry(job);
  assert.equal(g.widthMm, 22);
  assert.equal(g.heightMm, 12);
});

test('gerber: top-left art pixel lands at the top of the board (Y up)', () => {
  const g = boardGeometry(job);
  const txt = gerberLayer(job.rects[0], g, 'fcu', date);
  assert.match(txt, /%FSLAX46Y46\*%/);
  assert.match(txt, /%TF\.FileFunction,Copper,L1,Top\*%/);
  assert.equal((txt.match(/G36\*/g) || []).length, 1);
  // x 1.0..1.2 mm, y 10.8..11.0 mm (12 - 1 - 0.2)
  assert.match(txt, /X1000000Y10800000D02\*/);
  assert.match(txt, /X1200000Y11000000D01\*/);
  assert.ok(txt.trimEnd().endsWith('M02*'));
});

test('gerber: mask layers are negative polarity, package has outline and drill', () => {
  const files = gerberFiles({ base: 'art', ...job, date });
  const names = files.map((f) => f.name);
  assert.deepEqual(names, ['art-F_Cu.gtl', 'art-B_Cu.gbl', 'art-F_Mask.gts', 'art-B_Mask.gbs', 'art-F_Silkscreen.gto', 'art-B_Silkscreen.gbo', 'art-Edge_Cuts.gm1', 'art.drl']);
  assert.match(files[2].data, /FilePolarity,Negative/);
  assert.match(files[6].data, /X22000000Y12000000D01\*/);
  assert.match(files[7].data, /^M48/);
});

test('kicad: Y down, balanced parens, one rect per layer plus outline', () => {
  const txt = kicadPcb({ ...job, date });
  let depth = 0;
  for (const ch of txt) { if (ch === '(') depth++; else if (ch === ')') depth--; assert.ok(depth >= 0); }
  assert.equal(depth, 0);
  assert.equal((txt.match(/\(gr_rect /g) || []).length, 7);
  // origin offset 25 mm; pixel (0,0) -> 26..26.2 mm on both axes
  assert.match(txt, /\(start 26 26\) \(end 26\.2 26\.2\)[^\n]*\(layer "F\.Cu"\)/);
  assert.match(txt, /\(layer "Edge\.Cuts"\)/);
  assert.match(txt, /\(version 20240108\)/);
  const uuids = txt.match(/uuid "([^"]+)"/g);
  assert.equal(new Set(uuids).size, uuids.length, 'uuids are unique');
});

test('eagle: Y up, dimension outline, rect layers', () => {
  const txt = eagleBrd(job);
  assert.equal((txt.match(/layer="20"/g) || []).length, 4);
  assert.match(txt, /<rectangle x1="1" y1="10.8" x2="1.2" y2="11" layer="1"\/>/);
  for (const n of [16, 29, 30, 21, 22]) assert.match(txt, new RegExp(`<rectangle [^>]*layer="${n}"/>`));
});

test('zip: crc32 check value and structure', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const z = await zip([{ name: 'a.txt', data: 'hello' }, { name: 'b.bin', data: Uint8Array.from([1, 2, 3]) }], date);
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(dv.getUint16(z.length - 22 + 10, true), 2);
});

test('zip: large entries are deflated and round-trip', async () => {
  const text = 'G36*\nX1000000Y1000000D02*\n'.repeat(2000);
  const z = await zip([{ name: 'layer.gtl', data: text }], date);
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint16(8, true), 8, 'method is deflate');
  const csize = dv.getUint32(18, true), usize = dv.getUint32(22, true), nameLen = dv.getUint16(26, true);
  assert.equal(usize, text.length);
  assert.ok(csize < usize / 10, `compressed ${csize} of ${usize}`);
  const body = z.subarray(30 + nameLen, 30 + nameLen + csize);
  assert.equal(inflateRawSync(body).toString(), text);
  assert.equal(crc32(new TextEncoder().encode(text)), dv.getUint32(14, true));
});

test('zip: compress:false stores entries', async () => {
  const z = await zip([{ name: 'a.txt', data: 'x'.repeat(500) }], date, { compress: false });
  assert.equal(new DataView(z.buffer).getUint16(8, true), 0);
});
