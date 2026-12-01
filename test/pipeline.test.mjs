import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toGray, quantize, toneOf, equalizedThresholds, buildLayers, clipSilk,
  enforceMinFeature, minFeaturePx, rectangles, rasterize, runPipeline, joinDiagonals, countDiagonals,
} from '../src/pipeline.js';
import { LAYERS, FCU, FMASK, FSILK, PRESETS, evenThresholds, apparentBrightness, transmission } from '../src/tones.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('rectangles exactly cover the bitmap without overlap', () => {
  const r = rng(7);
  for (const [w, h, p] of [[1, 1, 1], [17, 9, 0.5], [64, 48, 0.3], [40, 40, 0.9], [33, 1, 0.5], [1, 33, 0.5]]) {
    const bm = new Uint8Array(w * h).map(() => (r() < p ? 1 : 0));
    const rects = rectangles(bm, w, h);
    assert.deepEqual(rasterize(rects, w, h), bm);
    let area = 0, ones = 0;
    for (let i = 0; i < rects.length; i += 4) area += rects[i + 2] * rects[i + 3];
    for (const v of bm) ones += v;
    assert.equal(area, ones, 'rect areas sum to pixel count, so no overlap');
  }
});

test('rectangles merge solid blocks into one', () => {
  const w = 10, h = 6, bm = new Uint8Array(w * h);
  for (let y = 1; y < 5; y++) for (let x = 2; x < 8; x++) bm[y * w + x] = 1;
  assert.deepEqual(Array.from(rectangles(bm, w, h)), [2, 1, 6, 4]);
});

test('toGray handles alpha, invert and gamma', () => {
  const rgba = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(toGray(rgba, 3, 1)), [0, 255, 255]);
  assert.deepEqual(Array.from(toGray(rgba, 3, 1, { invert: true })), [255, 0, 0]);
  const g = toGray(new Uint8ClampedArray([128, 128, 128, 255]), 1, 1, { gamma: 2 });
  assert.ok(g[0] < 80 && g[0] > 50);
});

test('quantize without dither follows thresholds', () => {
  const th = [64, 128, 192];
  assert.equal(toneOf(0, th), 0);
  assert.equal(toneOf(63, th), 0);
  assert.equal(toneOf(64, th), 1);
  assert.equal(toneOf(255, th), 3);
  const gray = Uint8Array.from([0, 64, 127, 128, 200, 255]);
  assert.deepEqual(Array.from(quantize(gray, 6, 1, th)), [0, 1, 1, 2, 3, 3]);
});

test('dither stays in range and roughly preserves mean brightness', () => {
  const w = 64, h = 64, gray = new Uint8Array(w * h).fill(100);
  const th = [128];
  const t = quantize(gray, w, h, th, true);
  let on = 0;
  for (const v of t) { assert.ok(v === 0 || v === 1); on += v; }
  const mean = (on / t.length) * 255;
  assert.ok(Math.abs(mean - 100) < 8, `mean ${mean}`);
});

test('equalized thresholds are monotone and split the histogram', () => {
  const gray = new Uint8Array(1000).map((_, i) => Math.floor((i / 1000) * 256));
  const th = equalizedThresholds(gray, 4);
  assert.equal(th.length, 3);
  for (let i = 1; i < th.length; i++) assert.ok(th[i] >= th[i - 1]);
  assert.ok(Math.abs(th[1] - 128) <= 2);
});

test('buildLayers maps tone bits to layer bitmaps', () => {
  const tones = Uint8Array.from([0, 1, 2]);
  const layers = buildLayers(tones, [0, FCU, FCU | FMASK]);
  const L = (id) => layers[LAYERS.findIndex((l) => l.id === id)];
  assert.deepEqual(Array.from(L('fcu')), [0, 1, 1]);
  assert.deepEqual(Array.from(L('fmask')), [0, 0, 1]);
  assert.deepEqual(Array.from(L('bcu')), [0, 0, 0]);
});

test('clipSilk removes silk over same-side mask openings', () => {
  const layers = buildLayers(Uint8Array.from([0, 1]), [FSILK, FSILK | FMASK]);
  assert.equal(clipSilk(layers), 1);
  assert.deepEqual(Array.from(layers[LAYERS.findIndex((l) => l.id === 'fsilk')]), [1, 0]);
});

test('min feature: removes thin features, keeps wide ones, fills thin gaps', () => {
  const w = 12, h = 12;
  const at = (bm, x, y) => bm[y * w + x];
  // isolated pixel
  const dot = new Uint8Array(w * h); dot[5 * w + 5] = 1;
  assert.equal(enforceMinFeature(dot, w, h, 2).reduce((a, b) => a + b, 0), 0);
  assert.equal(enforceMinFeature(dot, w, h, 1), dot, 'k=1 is a no-op');
  // 2px wide bar survives k=2
  const bar = new Uint8Array(w * h);
  for (let y = 2; y < 10; y++) { bar[y * w + 4] = 1; bar[y * w + 5] = 1; }
  assert.deepEqual(enforceMinFeature(bar, w, h, 2), bar);
  // 1px gap between two blocks is filled
  const gap = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x !== 6) gap[y * w + x] = 1;
  const filled = enforceMinFeature(gap, w, h, 2);
  assert.equal(at(filled, 6, 6), 1);
  assert.equal(minFeaturePx(0.15, 0.14), 2);
  assert.equal(minFeaturePx(0.1, 0.14), 1);
  assert.equal(minFeaturePx(0.14, 0.14), 1);
});

// Reference checks, independent of the implementation: with zero padding, is every set pixel inside
// a full k×k square of set pixels (features >= k), and every empty pixel inside a full k×k empty square
// where the square fits in the art (gaps >= k)?
function everyPixelInSquare(bm, w, h, k, value) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (bm[y * w + x] !== value) continue;
    let ok = false;
    for (let oy = y - k + 1; oy <= y && !ok; oy++) for (let ox = x - k + 1; ox <= x && !ok; ox++) {
      let full = true;
      for (let yy = oy; yy < oy + k && full; yy++) for (let xx = ox; xx < ox + k && full; xx++) {
        const inside = xx >= 0 && yy >= 0 && xx < w && yy < h;
        const v = inside ? bm[yy * w + xx] : 0;
        if (value === 1 ? (!inside || v !== 1) : (inside && v !== 0)) full = false;
      }
      ok = full;
    }
    if (!ok) return { x, y };
  }
  return null;
}

// Empty pixels that are not inside any k×k empty square (squares may extend past the art edge).
function narrowGapPixels(bm, w, h, k) {
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (bm[y * w + x]) continue;
    let inSquare = false;
    for (let oy = y - k + 1; oy <= y && !inSquare; oy++) for (let ox = x - k + 1; ox <= x && !inSquare; ox++) {
      let empty = true;
      for (let yy = oy; yy < oy + k && empty; yy++) for (let xx = ox; xx < ox + k && empty; xx++) {
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && bm[yy * w + xx]) empty = false;
      }
      inSquare = empty;
    }
    if (!inSquare) n++;
  }
  return n;
}

test('min feature: no feature is narrower than the minimum, most narrow gaps close, and it is stable', () => {
  const r = rng(11);
  for (const [w, h, k, p] of [[40, 30, 2, 0.5], [48, 36, 3, 0.45], [30, 30, 4, 0.55]]) {
    const bm = new Uint8Array(w * h).map(() => (r() < p ? 1 : 0));
    const out = enforceMinFeature(bm, w, h, k);
    assert.equal(everyPixelInSquare(out, w, h, k, 1), null, `feature narrower than ${k}`);
    assert.deepEqual(enforceMinFeature(out, w, h, k), out, 'running it again changes nothing');
    assert.ok(narrowGapPixels(out, w, h, k) < narrowGapPixels(bm, w, h, k) / 4, 'most narrow gaps are closed');
  }
});

test('min feature: slivers along the edge of the art are removed', () => {
  const w = 10, h = 10, bm = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) bm[y * w] = 1; // 1 px column on the left edge
  assert.equal(enforceMinFeature(bm, w, h, 2).reduce((a, b) => a + b, 0), 0);
});

test('joinDiagonals removes corner-only contacts', () => {
  const r = rng(3);
  const w = 30, h = 20, bm = new Uint8Array(w * h).map(() => (r() < 0.5 ? 1 : 0));
  assert.ok(countDiagonals(bm, w, h) > 0);
  joinDiagonals(bm, w, h);
  assert.equal(countDiagonals(bm, w, h), 0);
});

test('runPipeline: cleaned copper and mask have no corner contacts and ink never sits on a hole', () => {
  const r = rng(5);
  const w = 60, h = 40, rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = Math.floor(r() * 256); rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
  for (const preset of ['front', 'backlit']) {
    const tones = PRESETS[preset].tones;
    const res = runPipeline(rgba, w, h, {
      invert: false, gamma: 1, thresholds: evenThresholds(tones.length), toneBits: tones.map((t) => t.bits),
      dither: true, pitchMm: 0.05, enforceMin: true, minCopperMm: 0.15, minMaskMm: 0.1, minSilkMm: 0.15, clipSilk: true,
    });
    const L = (id) => res.raster[LAYERS.findIndex((l) => l.id === id)];
    for (const id of ['fcu', 'bcu', 'fmask', 'bmask']) assert.equal(countDiagonals(L(id), w, h), 0, `${preset} ${id}`);
    for (const [s, m] of [['fsilk', 'fmask'], ['bsilk', 'bmask']]) {
      for (let i = 0; i < w * h; i++) assert.ok(!(L(s)[i] && L(m)[i]), `${preset}: ink over a hole at ${i}`);
    }
    assert.equal(everyPixelInSquare(L('fcu'), w, h, 3, 1), null, `${preset}: copper feature narrower than 0.15 mm`);
  }
});

test('runPipeline: rasterised rects equal cleaned layers and stats add up', () => {
  const w = 40, h = 30, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, v = Math.round((x / (w - 1)) * 255);
    rgba[i] = rgba[i + 1] = rgba[i + 2] = v; rgba[i + 3] = 255;
  }
  const tones = PRESETS.front.tones;
  const r = runPipeline(rgba, w, h, {
    invert: false, gamma: 1, thresholds: evenThresholds(tones.length), toneBits: tones.map((t) => t.bits),
    dither: false, pitchMm: 0.2, enforceMin: true, minCopperMm: 0.15, minMaskMm: 0.1, minSilkMm: 0.15, clipSilk: true,
  });
  assert.equal(r.raster.length, 6);
  assert.equal(r.stats.toneCounts.reduce((a, b) => a + b, 0), w * h);
  for (let i = 0; i < 6; i++) assert.deepEqual(rasterize(r.rects[i], w, h), r.raster[i]);
});

test('default presets are ordered dark to light by the shading model', () => {
  const front = PRESETS.front.tones.map((t) => apparentBrightness(t.bits, { mode: 'front', mask: 'green', finish: 'enig' }));
  for (let i = 1; i < front.length; i++) assert.ok(front[i] > front[i - 1], `front tone ${i}`);
  const back = PRESETS.backlit.tones.map((t) => transmission(t.bits, 'green'));
  for (let i = 1; i < back.length; i++) assert.ok(back[i] > back[i - 1], `backlit tone ${i}`);
});
