// Image -> tone map -> layer bitmaps -> cleanup -> rectangles.
// Pure functions on typed arrays: no DOM, runs in a worker and in node tests.

import { LAYERS } from './tones.js';

/** RGBA (Uint8ClampedArray) -> gray Uint8Array, alpha composited on white. */
export function toGray(rgba, w, h, { invert = false, gamma = 1 } = {}) {
  const n = w * h;
  const out = new Uint8Array(n);
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let v = Math.pow(i / 255, gamma) * 255;
    if (invert) v = 255 - v;
    lut[i] = Math.max(0, Math.min(255, Math.round(v)));
  }
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    const y = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
    out[i] = lut[Math.round(y * a + 255 * (1 - a))];
  }
  return out;
}

/** Tone index for a gray value: number of thresholds it reaches. */
export function toneOf(v, thresholds) {
  let t = 0;
  while (t < thresholds.length && v >= thresholds[t]) t++;
  return t;
}

/** Representative brightness of each tone, used as dithering targets. */
export function toneLevels(thresholds) {
  const n = thresholds.length + 1;
  const lv = [];
  for (let k = 0; k < n; k++) {
    if (k === 0) lv.push(0);
    else if (k === n - 1) lv.push(255);
    else lv.push((thresholds[k - 1] + thresholds[k]) / 2);
  }
  return lv;
}

/** Gray -> tone indices. Optional multi-level Floyd–Steinberg (serpentine). */
export function quantize(gray, w, h, thresholds, dither = false) {
  const n = w * h;
  const tones = new Uint8Array(n);
  if (!dither) {
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) lut[v] = toneOf(v, thresholds);
    for (let i = 0; i < n; i++) tones[i] = lut[gray[i]];
    return tones;
  }
  const levels = toneLevels(thresholds);
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = gray[i];
  for (let y = 0; y < h; y++) {
    const ltr = (y & 1) === 0;
    const dir = ltr ? 1 : -1;
    for (let k = 0; k < w; k++) {
      const x = ltr ? k : w - 1 - k;
      const i = y * w + x;
      const old = buf[i];
      const t = toneOf(Math.max(0, Math.min(255, old)), thresholds);
      tones[i] = t;
      const err = old - levels[t];
      const xn = x + dir, xp = x - dir;
      if (xn >= 0 && xn < w) buf[i + dir] += (err * 7) / 16;
      if (y + 1 < h) {
        const r = i + w;
        if (xp >= 0 && xp < w) buf[r - dir] += (err * 3) / 16;
        buf[r] += (err * 5) / 16;
        if (xn >= 0 && xn < w) buf[r + dir] += (err * 1) / 16;
      }
    }
  }
  return tones;
}

/** Histogram-quantile thresholds so each tone covers a similar pixel share. */
export function equalizedThresholds(gray, nTones) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const th = [];
  let acc = 0, k = 1;
  for (let v = 0; v < 256 && k < nTones; v++) {
    acc += hist[v];
    while (k < nTones && acc >= (gray.length * k) / nTones) {
      th.push(Math.min(255, v + 1));
      k++;
    }
  }
  while (th.length < nTones - 1) th.push(255);
  for (let i = 1; i < th.length; i++) if (th[i] < th[i - 1]) th[i] = th[i - 1];
  return th;
}

/** Tone map + per-tone layer bits -> one 0/1 bitmap per layer (LAYERS order). */
export function buildLayers(tones, toneBits) {
  const n = tones.length;
  const out = LAYERS.map(() => new Uint8Array(n));
  for (let i = 0; i < n; i++) {
    const b = toneBits[tones[i]] | 0;
    if (!b) continue;
    for (let l = 0; l < LAYERS.length; l++) if (b & LAYERS[l].bit) out[l][i] = 1;
  }
  return out;
}

const idx = (id) => LAYERS.findIndex((l) => l.id === id);

/** Remove silkscreen where the same side's mask is open (fabs clip it anyway). */
export function clipSilk(layers) {
  let clipped = 0;
  for (const [silk, mask] of [[idx('fsilk'), idx('fmask')], [idx('bsilk'), idx('bmask')]]) {
    const s = layers[silk], m = layers[mask];
    for (let i = 0; i < s.length; i++) if (s[i] && m[i]) { s[i] = 0; clipped++; }
  }
  return clipped;
}

// 1-D running min/max over window [x+a, x+b]. Pixels outside the art are empty (0); a min
// filter whose window leaves the art therefore gives 0, unless `outsideSet` treats them as 1.
function filterRows(src, w, h, a, b, isMax, outsideSet) {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!isMax && !outsideSet && (x + a < 0 || x + b > w - 1)) continue; // 0
      let v = isMax ? 0 : 1;
      const x0 = Math.max(0, x + a), x1 = Math.min(w - 1, x + b);
      for (let k = x0; k <= x1; k++) {
        const s = src[row + k];
        if (isMax ? s : !s) { v = isMax ? 1 : 0; break; }
      }
      out[row + x] = v;
    }
  }
  return out;
}
function filterCols(src, w, h, a, b, isMax, outsideSet) {
  const out = new Uint8Array(src.length);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!isMax && !outsideSet && (y + a < 0 || y + b > h - 1)) continue; // 0
      let v = isMax ? 0 : 1;
      const y0 = Math.max(0, y + a), y1 = Math.min(h - 1, y + b);
      for (let k = y0; k <= y1; k++) {
        const s = src[k * w + x];
        if (isMax ? s : !s) { v = isMax ? 1 : 0; break; }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}
function erode(src, w, h, a, b, outsideSet = false) { return filterCols(filterRows(src, w, h, a, b, false, outsideSet), w, h, a, b, false, outsideSet); }
function dilate(src, w, h, a, b) { return filterCols(filterRows(src, w, h, a, b, true), w, h, a, b, true); }

const seWindow = (k) => { const a = -Math.floor((k - 1) / 2); return [a, a + k - 1]; };
/** Drop features narrower than k px (the art's surroundings count as empty, so edge slivers go too). */
function opening(bits, w, h, k) { const [a, b] = seWindow(k); return dilate(erode(bits, w, h, a, b), w, h, -b, -a); }
/** Fill gaps narrower than k px without shrinking anything. */
function closing(bits, w, h, k) { const [a, b] = seWindow(k); return erode(dilate(bits, w, h, a, b), w, h, -b, -a, true); }

function sameBits(x, y) {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/**
 * Make every feature at least k px wide and close gaps narrower than k px, with a k×k square:
 * close then open, repeated until nothing changes. The last step is always an opening, so no
 * feature is ever narrower than k (what breaks at the factory). Gaps are closed where that doesn't
 * conflict; for art boards a narrow gap between copper areas is harmless (there are no nets).
 * k <= 1 is a no-op.
 */
export function enforceMinFeature(bits, w, h, k) {
  if (k <= 1) return bits;
  let cur = opening(bits, w, h, k);
  for (let it = 0; it < 16; it++) {
    const next = opening(closing(cur, w, h, k), w, h, k);
    if (sameBits(next, cur)) break;
    cur = next;
  }
  return cur;
}

/**
 * Join pixels that touch only at a corner (a 2×2 checkerboard): such contacts are ambiguous
 * for a PCB maker, who sees a zero-width neck or gap. Fills the two empty pixels. Returns the count.
 */
export function joinDiagonals(bits, w, h) {
  let joined = 0;
  for (let pass = 0; pass < 4; pass++) {
    let changed = 0;
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = y * w + x, a = bits[i], b = bits[i + 1], c = bits[i + w], d = bits[i + w + 1];
        if (a && d && !b && !c) { bits[i + 1] = 1; bits[i + w] = 1; changed++; }
        else if (b && c && !a && !d) { bits[i] = 1; bits[i + w + 1] = 1; changed++; }
      }
    }
    joined += changed;
    if (!changed) break;
  }
  return joined;
}

/** Count 2×2 checkerboards (diagonal-only contacts). */
export function countDiagonals(bits, w, h) {
  let n = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x, a = bits[i], b = bits[i + 1], c = bits[i + w], d = bits[i + w + 1];
      if ((a && d && !b && !c) || (b && c && !a && !d)) n++;
    }
  }
  return n;
}

/** Copper and mask: join corner contacts, enforce the minimum, and repeat if cleanup made new ones. */
function cleanSolid(bits, w, h, k) {
  let cur = bits.slice();
  for (let it = 0; it < 3; it++) {
    const joined = joinDiagonals(cur, w, h);
    if (!joined && it > 0) break;
    cur = enforceMinFeature(cur, w, h, k);
    if (k <= 1) break;
  }
  return cur;
}

/** Minimum feature in mm -> structuring element size in px. */
export function minFeaturePx(minMm, pitchMm) {
  if (!(minMm > 0) || !(pitchMm > 0)) return 1;
  return Math.max(1, Math.ceil(minMm / pitchMm - 1e-9));
}

/**
 * Exact, non-overlapping rectangle cover of set pixels: horizontal runs,
 * merged downwards while the run below has the same span.
 * Returns Uint32Array of [x, y, w, h] quads.
 */
export function rectangles(bits, w, h) {
  const out = [];
  let active = new Map(); // key x0*65536+x1 -> y0
  for (let y = 0; y <= h; y++) {
    const next = new Map();
    if (y < h) {
      const row = y * w;
      let x = 0;
      while (x < w) {
        if (!bits[row + x]) { x++; continue; }
        const x0 = x;
        while (x < w && bits[row + x]) x++;
        const key = x0 * 65536 + x;
        next.set(key, active.has(key) ? active.get(key) : y);
      }
    }
    for (const [key, y0] of active) {
      if (!next.has(key) || next.get(key) !== y0) {
        const x0 = Math.floor(key / 65536), x1 = key % 65536;
        out.push(x0, y0, x1 - x0, y - y0);
      }
    }
    active = next;
  }
  return Uint32Array.from(out);
}

/** Rectangles back to a 0/1 bitmap. */
export function rasterize(rects, w, h) {
  const out = new Uint8Array(w * h);
  for (let r = 0; r < rects.length; r += 4) {
    const x = rects[r], y = rects[r + 1], rw = rects[r + 2], rh = rects[r + 3];
    for (let yy = y; yy < y + rh; yy++) out.fill(1, yy * w + x, yy * w + x + rw);
  }
  return out;
}

const count = (a) => { let c = 0; for (let i = 0; i < a.length; i++) c += a[i]; return c; };

/**
 * Full pipeline. params: { invert, gamma, thresholds, toneBits, dither,
 * pitchMm, enforceMin, minCopperMm, minMaskMm, minSilkMm, clipSilk }
 */
/** Smallest gap kept between copper under mask and a mask hole over bare board (mask registration). */
export const MASK_CLEARANCE_MM = 0.09;

/**
 * Clean the layers for manufacture (in place on a copy). Per layer: corner contacts joined (copper,
 * mask) and features/gaps below the minimum removed. Per side: copper is pulled back from mask holes
 * over bare board, and exposed-copper slivers below the copper minimum are covered with mask.
 */
export function cleanLayers(layers, w, h, p) {
  const minMm = { fcu: p.minCopperMm, bcu: p.minCopperMm, fmask: p.minMaskMm, bmask: p.minMaskMm, fsilk: p.minSilkMm, bsilk: p.minSilkMm };
  const kOf = (id) => minFeaturePx(minMm[id], p.pitchMm);
  const out = layers.map((bm, i) => {
    const id = LAYERS[i].id;
    return id.endsWith('silk') ? enforceMinFeature(bm, w, h, kOf(id)) : cleanSolid(bm, w, h, kOf(id));
  });
  const clearance = minFeaturePx(MASK_CLEARANCE_MM, p.pitchMm);
  for (const [cuId, maskId] of [['fcu', 'fmask'], ['bcu', 'bmask']]) {
    const ci = idx(cuId), mi = idx(maskId);
    let cu = out[ci];
    const hole = out[mi];
    const n = cu.length;
    // 1. Copper under mask keeps a clearance from holes over bare board.
    const bareHole = new Uint8Array(n);
    let anyBare = false;
    for (let i = 0; i < n; i++) if (hole[i] && !cu[i]) { bareHole[i] = 1; anyBare = true; }
    if (anyBare) {
      const near = dilate(bareHole, w, h, -clearance, clearance);
      let pulled = false;
      for (let i = 0; i < n; i++) if (cu[i] && !hole[i] && near[i]) { cu[i] = 0; pulled = true; }
      if (pulled) cu = opening(cu, w, h, Math.max(1, kOf(cuId))); // no new slivers from the pull-back
    }
    // 2. Exposed copper (copper in a hole) narrower than the copper minimum gets covered with mask.
    const kCu = kOf(cuId);
    if (kCu > 1) {
      const exposed = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (cu[i] && hole[i]) exposed[i] = 1;
      const kept = opening(exposed, w, h, kCu);
      for (let i = 0; i < n; i++) if (exposed[i] && !kept[i]) hole[i] = 0;
    }
    // 3. The steps above can leave new corner contacts or thin bits: tidy both layers once more.
    out[ci] = finishSolid(cu, w, h, kCu);
    out[mi] = finishSolid(hole, w, h, kOf(maskId));
  }
  return out;
}

/** Final tidy for copper or mask: no corner contacts and nothing under the minimum (features first). */
function finishSolid(bits, w, h, k) {
  let cur = k > 1 ? opening(bits, w, h, k) : bits;
  for (let it = 0; it < 8; it++) {
    if (!countDiagonals(cur, w, h)) break;
    joinDiagonals(cur, w, h);
    if (k > 1) cur = opening(cur, w, h, k);
  }
  return cur;
}

export function runPipeline(rgba, w, h, p) {
  const t0 = performance.now();
  const gray = toGray(rgba, w, h, { invert: p.invert, gamma: p.gamma });
  const tones = quantize(gray, w, h, p.thresholds, p.dither);
  const layers = buildLayers(tones, p.toneBits);

  let cleaned = layers;
  const removed = layers.map(() => 0);
  if (p.enforceMin) {
    cleaned = cleanLayers(layers, w, h, p);
    cleaned.forEach((bm, i) => { let d = 0; for (let j = 0; j < bm.length; j++) if (bm[j] !== layers[i][j]) d++; removed[i] = d; });
  }
  // Ink over a mask hole can't be printed; clip it after cleanup so cleanup can't grow it back.
  const clipped = p.clipSilk ? clipSilk(cleaned) : 0;

  const rects = cleaned.map((bm) => rectangles(bm, w, h));
  const raster = rects.map((r) => rasterize(r, w, h));
  const toneCounts = new Uint32Array(p.thresholds.length + 1);
  for (let i = 0; i < tones.length; i++) toneCounts[tones[i]]++;

  return {
    gray, tones, raster, rects,
    stats: {
      ms: performance.now() - t0,
      rectCounts: rects.map((r) => r.length / 4),
      coverage: raster.map((r) => count(r) / (w * h)),
      removed,
      clippedSilk: clipped,
      toneCounts: Array.from(toneCounts),
    },
  };
}

