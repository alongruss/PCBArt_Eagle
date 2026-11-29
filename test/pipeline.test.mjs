import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toGray, quantize, toneOf, equalizedThresholds, buildLayers, clipSilk,
  enforceMinFeature, minFeaturePx, rectangles, rasterize, runPipeline,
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
