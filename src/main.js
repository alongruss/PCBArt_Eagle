import {
  VERSION, LAYERS, PRESETS, MASKS, FINISHES, evenThresholds, apparentColor, apparentBrightness,
} from './tones.js';
import { equalizedThresholds, minFeaturePx } from './pipeline.js';
import { sanitizeSettings, MIN_TONES, MAX_TONES } from './settings.js';
import { gerberFiles, GERBER_LAYERS } from './export/gerber.js';
import { kicadPcb } from './export/kicad.js';
import { eagleBrd } from './export/eagle.js';
import { zip } from './export/zip.js';
import { boardGeometry } from './export/geometry.js';

const $ = (id) => document.getElementById(id);
const STORE = 'pcbart.settings.v1';
const RESET_FLAG = 'pcbart.reset';
const LAYER_IDS = LAYERS.map((l) => l.id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const KNOWN_NAMES = new Map();
for (const p of Object.values(PRESETS)) for (const t of p.tones) if (!KNOWN_NAMES.has(t.bits)) KNOWN_NAMES.set(t.bits, t.name);
/** Plain name for a layer combination that no preset names, e.g. "Top copper + Bottom ink". */
function layersName(bits) {
  const on = LAYERS.filter((l) => bits & l.bit).map((l) => l.title);
  return on.length ? on.join(' + ') : 'Mask on both sides';
}
function toneName(bits) {
  const pr = Object.hasOwn(PRESETS, state.params.preset) ? PRESETS[state.params.preset] : null;
  const own = pr && pr.tones.find((t) => t.bits === bits);
  return own ? own.name : KNOWN_NAMES.get(bits) || layersName(bits);
}

// Named looks: a tone preset plus the preview's lighting, mask colour and finish.
const LOOKS = [
  { id: 'gold-green', label: 'Gold on green', preset: 'front', mask: 'green', finish: 'enig' },
  { id: 'silver-black', label: 'Silver on black', preset: 'front', mask: 'matteblack', finish: 'hasl' },
  { id: 'gold-purple', label: 'Gold on purple', preset: 'front', mask: 'purple', finish: 'enig' },
  { id: 'gold-blue', label: 'Gold on blue', preset: 'front', mask: 'blue', finish: 'enig' },
  { id: 'ink-white', label: 'Black ink on white', preset: 'front', mask: 'white', finish: 'hasl' },
  { id: 'glow', label: 'Backlit glow', preset: 'backlit', mask: 'green', finish: 'enig' },
];

// ---------------------------------------------------------------- state

function loadSettings() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { /* unreadable or blocked storage */ }
  return sanitizeSettings(raw);
}

let saveTimer = 0;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ params: state.params, view: state.view })); } catch { /* storage unavailable */ }
  }, 250);
}

const state = {
  ...loadSettings(),
  image: null, imageName: 'demo',
  rgba: null, gridW: 0, gridH: 0,
  result: null, combined: null, side: 'top',
};

const artWidthMm = () => Math.max(1, state.params.widthMm - 2 * state.params.marginMm);
const pitchMm = () => artWidthMm() / Math.max(1, state.gridW || state.params.gridPx);

// ---------------------------------------------------------------- status

const SVG_NS = 'http://www.w3.org/2000/svg';
/** An icon from the sprite in index.html. Decorative: the text next to it carries the meaning. */
function icon(name, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `i${cls ? ` ${cls}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
const setIcon = (svg, name) => svg.querySelector('use').setAttribute('href', `#i-${name}`);

function setStatus(msg, kind = '') {
  const el = $('status');
  if (kind === 'error') showError(msg);
  // Only touch the live region when the message changes, so screen readers aren't told "Ready." after every edit.
  if (el.textContent === msg && (el.dataset.kind || '') === kind) return;
  el.textContent = msg;
  el.dataset.kind = kind;
  const name = kind === 'error' ? 'error' : /…$/.test(msg) ? 'layers' : /^(Ready|Loaded|Download|Shared)/.test(msg) ? 'check' : 'info';
  setIcon(document.querySelector('.status-line > .i'), name);
}

// Errors also appear next to step 1 and stay until the next image loads.
function showError(msg) {
  $('image-error-text').textContent = msg;
  $('image-error').hidden = false;
}
function clearError() {
  $('image-error').hidden = true;
  $('image-error-text').textContent = '';
}

// ---------------------------------------------------------------- worker

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let gen = 0, busy = false, pending = false, inflight = null;
// Only announce "Processing…" when a run is noticeably slow, so quick edits don't make the status flicker.
const PROCESSING_DELAY_MS = 400;
let processingTimer = 0;

function schedule() {
  pending = true;
  if (!busy) dispatch();
}

function dispatch() {
  pending = false;
  if (!state.rgba) return;
  busy = true;
  gen++;
  const p = state.params;
  const meta = { w: state.gridW, h: state.gridH, pitchMm: pitchMm(), marginMm: p.marginMm, thicknessMm: p.thicknessMm, dither: p.dither, enforceMin: p.enforceMin };
  inflight = { gen, meta };
  worker.postMessage({
    gen, rgba: state.rgba, w: state.gridW, h: state.gridH,
    params: {
      invert: p.invert, gamma: p.gamma, dither: p.dither,
      thresholds: p.thresholds.slice(), toneBits: p.tones.map((t) => t.bits),
      pitchMm: meta.pitchMm, enforceMin: p.enforceMin,
      minCopperMm: p.minCopperMm, minMaskMm: p.minMaskMm, minSilkMm: p.minSilkMm, clipSilk: p.clipSilk,
    },
  });
  clearTimeout(processingTimer);
  processingTimer = setTimeout(() => setStatus('Processing…'), PROCESSING_DELAY_MS);
}

worker.onmessage = (e) => {
  busy = false;
  clearTimeout(processingTimer);
  const r = e.data;
  if (!r.ok) {
    console.error(r.error);
    if (inflight && r.gen === inflight.gen) setStatus('Couldn’t process this image. Try a lower Detail (pixels across) or a smaller image.', 'error');
  } else if (inflight && r.gen === inflight.gen) onResult({ ...r, meta: inflight.meta });
  if (pending) dispatch();
};
worker.onerror = (e) => {
  busy = false;
  clearTimeout(processingTimer);
  console.error(e);
  setStatus('The image processor didn’t start. Reload the page; if it keeps happening, try a current Chrome, Edge, Firefox or Safari.', 'error');
};

// ---------------------------------------------------------------- image input

const MAX_SIDE = 16384, MAX_PIXELS = 100_000_000, MAX_ASPECT = 20, DECODE_SIDE = 4096;

// Read the image's size from its header before decoding it, so huge files are rejected cheaply.
function imageSize(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url, w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

async function loadFile(file) {
  if (!file) return;
  const name = file.name || 'pasted image';
  if (file.type && !file.type.startsWith('image/')) { setStatus(`“${name}” isn’t an image. Try a PNG, JPEG or WebP file.`, 'error'); return; }
  let info;
  try { info = await imageSize(file); } catch { setStatus(`Couldn’t read “${name}”. Try a PNG, JPEG or WebP file.`, 'error'); return; }
  const { img, url, w, h } = info;
  try {
    if (!w || !h) { setStatus(`“${name}” has no pixels. Try another file.`, 'error'); return; }
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) {
      setStatus(`“${name}” is too large (${w.toLocaleString()} × ${h.toLocaleString()} px). Resize it below ${MAX_SIDE.toLocaleString()} px on each side and try again.`, 'error');
      return;
    }
    if (Math.max(w, h) / Math.min(w, h) > MAX_ASPECT) { setStatus(`“${name}” is too long and thin. Crop it to no more than ${MAX_ASPECT}:1.`, 'error'); return; }
    const s = Math.min(1, DECODE_SIDE / Math.max(w, h));
    let bm;
    try {
      bm = await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(w * s)), resizeHeight: Math.max(1, Math.round(h * s)), resizeQuality: 'high' });
    } catch { setStatus(`Couldn’t read “${name}”. Try a PNG, JPEG or WebP file.`, 'error'); return; }
    if (setImage(bm, name)) setStatus(`Loaded ${name} (${w.toLocaleString()} × ${h.toLocaleString()} px).`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function setImage(bitmap, name) {
  const previous = state.image;
  state.image = bitmap;
  state.imageName = name;
  try {
    resample();
  } catch (err) {
    console.error(err);
    state.image = previous;
    bitmap.close?.();
    setStatus('Couldn’t prepare this image. Try a smaller one, or lower Grid (px across).', 'error');
    return false;
  }
  if (previous && previous !== bitmap) previous.close?.();
  if (!$('empty').classList.contains('no-3d')) $('empty').hidden = true;
  clearError();
  schedule();
  return true;
}

function resample() {
  const bm = state.image;
  if (!bm) return;
  let w = clamp(Math.round(state.params.gridPx) || 500, 50, 2000);
  let h = Math.max(1, Math.round((w * bm.height) / bm.width));
  const maxPx = 4_000_000;
  if (w * h > maxPx) { const s = Math.sqrt(maxPx / (w * h)); w = Math.max(1, Math.floor(w * s)); h = Math.max(1, Math.floor(h * s)); }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bm, 0, 0, w, h);
  state.rgba = ctx.getImageData(0, 0, w, h).data;
  state.gridW = w; state.gridH = h;
  updateReadout();
}

function demoImage() {
  const W = 960, H = 640;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#0b0b0b'); sky.addColorStop(0.65, '#9a9a9a'); sky.addColorStop(1, '#e8e8e8');
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  const sun = g.createRadialGradient(650, 260, 10, 650, 260, 170);
  sun.addColorStop(0, '#ffffff'); sun.addColorStop(0.45, '#e0e0e0'); sun.addColorStop(1, 'rgba(160,160,160,0)');
  g.fillStyle = sun; g.beginPath(); g.arc(650, 260, 170, 0, Math.PI * 2); g.fill();
  const ridge = (y0, amp, f, shade, seed) => {
    g.fillStyle = shade; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) g.lineTo(x, y0 + Math.sin(x * f + seed) * amp + Math.sin(x * f * 2.7 + seed * 2) * amp * 0.35);
    g.lineTo(W, H); g.closePath(); g.fill();
  };
  ridge(400, 40, 0.008, '#5c5c5c', 1);
  ridge(470, 32, 0.012, '#2e2e2e', 4);
  ridge(540, 22, 0.02, '#111111', 9);
  g.fillStyle = '#ffffff';
  g.font = '700 118px system-ui, sans-serif';
  g.fillText('PCB ART', 56, 170);
  g.font = '500 30px system-ui, sans-serif';
  g.fillStyle = '#c8c8c8';
  g.fillText('copper, mask and ink', 62, 220);
  return createImageBitmap(c);
}

// ---------------------------------------------------------------- results

function onResult(r) {
  state.result = r;
  const { w, h } = r;
  const n = w * h;
  const combined = new Uint8Array(n);
  r.raster.forEach((bm, l) => { const bit = LAYERS[l].bit; for (let i = 0; i < n; i++) if (bm[i]) combined[i] |= bit; });
  state.combined = combined;

  drawGray($('c-source'), r.gray, w, h);
  drawResult2D();
  drawLayerThumbs(r);

  const geom = boardGeometry(r.meta);
  $('c-source').setAttribute('aria-label', `${state.imageName === 'demo' ? 'Demo picture' : `Your picture, ${state.imageName},`} in grey, ${w} × ${h} pixels`);
  $('c-result').setAttribute('aria-label', `Flat preview of the board, ${geom.widthMm.toFixed(1)} × ${geom.heightMm.toFixed(1)} mm, ${MASKS[state.view.mask].label.toLowerCase()} mask, ${FINISHES[state.view.finish].label}`);
  preview.update(previewArgs());

  const total = r.stats.rectCounts.reduce((a, b) => a + b, 0);
  $('stats').textContent = `${geom.widthMm.toFixed(1)} × ${geom.heightMm.toFixed(1)} mm`;
  $('stats').title = `${total.toLocaleString()} shapes, processed in ${r.stats.ms.toFixed(0)} ms`;
  setStatus('Ready.');
  for (const id of ['exp-gerber', 'exp-kicad', 'exp-eagle', 'exp-png']) $(id).disabled = false;
  $('th-equalize').disabled = false;
  renderWarnings(r);
  renderOrderGuide();
  // The trace down the settings column lights up as steps are done.
  $('step-image').dataset.done = 'true';
  $('step-tones').dataset.done = 'true';
}

function drawGray(canvas, gray, w, h) {
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) { img.data[j] = img.data[j + 1] = img.data[j + 2] = gray[i]; img.data[j + 3] = 255; }
  ctx.putImageData(img, 0, 0);
}

function drawResult2D() {
  const r = state.result;
  if (!r) return;
  const { w, h } = r;
  const lut = [];
  for (let b = 0; b < 64; b++) lut.push(apparentColor(b, state.view).map(Math.round));
  const canvas = $('c-result');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const bits = state.combined;
  for (let i = 0, j = 0; i < bits.length; i++, j += 4) {
    const c = lut[bits[i]];
    img.data[j] = c[0]; img.data[j + 1] = c[1]; img.data[j + 2] = c[2]; img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

const THUMB_COLORS = { fcu: [208, 138, 74], bcu: [208, 138, 74], fmask: [90, 160, 230], bmask: [90, 160, 230], fsilk: [242, 242, 236], bsilk: [242, 242, 236] };

function buildLayerThumbs() {
  const host = $('layer-thumbs');
  host.replaceChildren();
  for (const l of LAYERS) {
    const fig = document.createElement('figure');
    fig.dataset.layer = l.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb';
    btn.setAttribute('aria-label', `Enlarge ${l.title}`);
    const canvas = document.createElement('canvas');
    canvas.dataset.layer = l.id;
    btn.append(canvas, icon('zoom', 'thumb-zoom'));
    btn.addEventListener('click', () => openLayer(l));
    const cap = document.createElement('figcaption');
    cap.textContent = l.title;
    fig.append(btn, cap);
    host.append(fig);
  }
}

function openLayer(l) {
  const r = state.result;
  if (!r) return;
  const i = LAYERS.indexOf(l);
  $('layer-dialog-title').textContent = `${l.title} (${l.label}), ${r.stats.rectCounts[i].toLocaleString()} shapes`;
  paintLayer($('layer-dialog-canvas'), r.raster[i], r.w, r.h, THUMB_COLORS[l.id], [17, 17, 17]);
  $('layer-dialog').showModal();
}

const THUMB_MAX = 400;

function drawLayerThumbs(r) {
  LAYERS.forEach((l, i) => {
    const canvas = document.querySelector(`canvas[data-layer="${l.id}"]`);
    paintLayer(canvas, r.raster[i], r.w, r.h, THUMB_COLORS[l.id], [17, 17, 17], THUMB_MAX);
    canvas.closest('figure').title = `${l.title} (${l.label}), ${r.stats.rectCounts[i].toLocaleString()} shapes`;
  });
}

/** Paint a layer bitmap; with maxW, sample it down (nearest pixel) so thumbnails stay small. */
function paintLayer(canvas, bm, w, h, on, off, maxW = Infinity) {
  const s = Math.min(1, maxW / w);
  const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(cw, ch);
  for (let y = 0, j = 0; y < ch; y++) {
    const row = Math.min(h - 1, Math.floor(y / s)) * w;
    for (let x = 0; x < cw; x++, j += 4) {
      const c = bm[row + Math.min(w - 1, Math.floor(x / s))] ? on : off;
      img.data[j] = c[0]; img.data[j + 1] = c[1]; img.data[j + 2] = c[2]; img.data[j + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

const joinWords = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function setNotes(id, notes) {
  const el = $(id);
  const key = JSON.stringify(notes);
  if (el.dataset.key === key) return; // unchanged: don't re-announce
  el.dataset.key = key;
  el.replaceChildren(...notes.map(([k, t]) => {
    const li = document.createElement('li');
    li.className = k;
    li.append(icon(k === 'warn' ? 'warn' : 'info'), t);
    return li;
  }));
}

function renderWarnings(r) {
  const p = state.params, m = r.meta;
  const art = [], board = [];
  const classes = [['copper', p.minCopperMm], ['mask hole', p.minMaskMm], ['ink', p.minSilkMm]];
  const pitch = m.pitchMm.toFixed(3);
  if (!m.enforceMin) {
    const low = classes.filter(([, min]) => m.pitchMm < min);
    if (low.length) art.push(['warn', `Each pixel is ${pitch} mm, smaller than the ${joinWords(low.map(([n]) => n))} minimum. Turn on “Keep details big enough to manufacture”, lower Detail (pixels across) or increase Width.`]);
  } else {
    const changed = LAYERS.map((l, i) => [l.title.toLowerCase(), r.stats.removed[i]]).filter(([, v]) => v > r.w * r.h * 0.002);
    if (changed.length) art.push(['info', `To keep details manufacturable, ${joinWords(changed.map(([n, v]) => `${v.toLocaleString()} px of ${n}`))} were removed or filled in. Lower Detail (pixels across) or increase Width to keep more.`]);
    const k = Math.max(...classes.map(([, min]) => minFeaturePx(min, m.pitchMm)));
    if (m.dither && k > 1) art.push(['warn', `Dithering makes 1-pixel dots, but at ${pitch} mm per pixel dots under ${k} pixels are removed. Lower Detail (pixels across) or increase Width for a dithered look.`]);
  }
  if (r.stats.clippedSilk > 0) art.push(['info', `${r.stats.clippedSilk.toLocaleString()} px of ink fell on mask holes and was removed.`]);
  const total = r.stats.rectCounts.reduce((a, b) => a + b, 0);
  if (total > 300000) art.push(['warn', `${total.toLocaleString()} shapes: the files will be large and PCB software may be slow to open them. Lower Detail (pixels across) to reduce this.`]);
  // Black and white solder masks need wider dams at most makers (JLCPCB: 0.13 mm vs 0.10 mm).
  if (['black', 'matteblack', 'white'].includes(state.view.mask) && p.minMaskMm < 0.13) {
    art.push(['warn', `${MASKS[state.view.mask].label} solder mask needs mask holes and the mask between them to be at least 0.13 mm at most PCB makers. Set Mask hole (mm) under Advanced to 0.13.`]);
  }
  const g = boardGeometry(m);
  if (g.widthMm > 100 || g.heightMm > 100) board.push(['info', `The board is ${g.widthMm.toFixed(0)} × ${g.heightMm.toFixed(0)} mm. Many PCB makers charge more above 100 × 100 mm.`]);
  setNotes('warnings', art);
  setNotes('board-warnings', board);
}

// ---------------------------------------------------------------- tone table

// The matrix groups layers by board side; each side reads copper, mask hole, ink.
const KINDS = { cu: { word: 'Copper', icon: 'pad' }, mask: { word: 'Mask hole', icon: 'hole' }, silk: { word: 'Ink', icon: 'ink' } };

/** The legend names the current mask colour and its ink colour (white or yellow masks get black ink). */
function renderLegend() {
  const v = state.view;
  const maskName = MASKS[v.mask].label.toLowerCase();
  const ink = inkColour(v.mask).toLowerCase();
  const metal = v.finish === 'enig' ? 'gold' : 'silver';
  const key = (cls, word) => {
    const s = document.createElement('span');
    s.className = `key ${cls}`;
    s.append(icon(KINDS[cls].icon), word);
    return s;
  };
  $('tones-legend').replaceChildren(
    'Each row is a band of your picture’s brightness, darkest first. Tick what the factory puts there: ',
    key('cu', 'copper'), ' (metal), ', key('mask', 'mask hole'), ` (the ${maskName} coating is left off) or `,
    key('silk', 'ink'), ` (${ink} print). Copper and a mask hole together show bare ${metal} metal.`,
  );
}
const kindOf = (id) => (id.endsWith('cu') ? 'cu' : id.endsWith('mask') ? 'mask' : 'silk');
const layerById = (id) => LAYERS.find((l) => l.id === id);
const SIDES = [
  { label: 'Top', layers: ['fcu', 'fmask', 'fsilk'].map(layerById) },
  { label: 'Bottom', layers: ['bcu', 'bmask', 'bsilk'].map(layerById) },
];
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.2 8.6l3.1 3.1 6.5-7.4"/></svg>';
const cellTitle = (l) => `${l.title} (${l.label})`;

const iconHtml = (name, cls = '') => `<svg class="i${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

function buildToneHead() {
  const sideHtml = (s, i) => `
    <span class="side-label s${i}">${s.label}</span>
    ${s.layers.map((l, j) => {
    const k = KINDS[kindOf(l.id)];
    return `<span class="col-label ${kindOf(l.id)} s${i} c${j}" data-layer="${l.id}" title="${cellTitle(l)}">${iconHtml(k.icon)}<span class="col-word">${k.word}</span></span>`;
  }).join('')}`;
  $('tone-head').innerHTML = `
    <span class="head-tone" title="Brightness: 0 is black, 255 is white">Tone and brightness</span>
    ${sideHtml(SIDES[0], 0)}<span class="divider"></span>${sideHtml(SIDES[1], 1)}`;
}

function toneBand(k) {
  const th = state.params.thresholds, n = state.params.tones.length;
  const lo = k === 0 ? 0 : th[k - 1];
  const hi = k < n - 1 ? th[k] - 1 : 255;
  return { lo, hi, text: hi < lo ? 'empty' : `${lo}–${hi}` };
}

function updateBands() {
  const rows = $('tones').children;
  state.params.tones.forEach((t, k) => {
    const row = rows[k];
    if (!row) return;
    const b = toneBand(k);
    row.querySelector('.band').textContent = b.text;
    row.setAttribute('aria-label', `Tone ${k + 1}, ${toneName(t.bits)}, brightness ${b.hi < b.lo ? 'empty' : `${b.lo} to ${b.hi}`}`);
    const range = row.querySelector('input[type="range"]');
    if (range) range.setAttribute('aria-valuetext', b.hi < b.lo ? `${range.value}: tone ${k + 1} is empty` : `${range.value}: tone ${k + 1} covers ${b.lo} to ${b.hi}`);
  });
}

function renderTones() {
  const p = state.params;
  const ol = $('tones');
  ol.innerHTML = '';
  const n = p.tones.length;
  p.tones.forEach((t, k) => {
    const li = document.createElement('li');
    li.className = 'tone';
    li.setAttribute('role', 'group');
    const range = k < n - 1
      ? `<input type="range" class="th" min="1" max="255" step="1" aria-label="Tone ${k + 1} upper brightness limit">`
      : '<span class="th th-end" aria-hidden="true">to white</span>';
    const cells = SIDES.map((s, i) => s.layers.map((l, j) => {
      const kind = kindOf(l.id);
      return `<label class="cell ${kind} s${i} c${j}" data-layer="${l.id}" title="${cellTitle(l)}"><input type="checkbox" data-bit="${l.bit}" ${t.bits & l.bit ? 'checked' : ''} aria-label="Tone ${k + 1}: ${l.title}">${CHECK_SVG}</label>`;
    }).join('')).join('<span class="divider" aria-hidden="true"></span>');
    li.innerHTML = `
      <span class="swatch"></span>
      <span class="tone-name"></span>
      ${range}
      <span class="band num" title="Brightness band: 0 is black, 255 is white"></span>
      ${cells}`;
    ol.appendChild(li);

    const slider = li.querySelector('input[type="range"]');
    if (slider) {
      slider.value = String(p.thresholds[k]);
      slider.addEventListener('input', () => {
        const min = k > 0 ? p.thresholds[k - 1] : 1;
        const max = k < n - 2 ? p.thresholds[k + 1] : 255;
        const v = clamp(Number(slider.value), min, max);
        slider.value = v;
        p.thresholds[k] = v;
        updateBands();
        saveSettings();
        schedule();
      });
    }
    li.querySelectorAll('.cell input').forEach((cb) => cb.addEventListener('change', () => {
      const bit = Number(cb.dataset.bit);
      t.bits = cb.checked ? t.bits | bit : t.bits & ~bit;
      markCustom();
      updateToneLabels();
      saveSettings();
      schedule();
    }));
  });
  updateToneLabels();
  updateBands();
  $('tone-add').disabled = n >= MAX_TONES;
  $('tone-remove').disabled = n <= MIN_TONES;
}

function updateToneLabels() {
  const rows = $('tones').children;
  state.params.tones.forEach((t, k) => {
    const row = rows[k];
    if (!row) return;
    const c = apparentColor(t.bits, state.view).map(Math.round);
    const sw = row.querySelector('.swatch');
    sw.style.background = `rgb(${c[0]} ${c[1]} ${c[2]})`;
    const name = toneName(t.bits);
    sw.title = `How tone ${k + 1} looks: ${name}`;
    const el = row.querySelector('.tone-name');
    const num = document.createElement('span');
    num.className = 'k';
    num.textContent = String(k + 1);
    el.replaceChildren(num, name);
    el.title = `Tone ${k + 1}: ${name}`;
  });
  updateBands();
}

function markCustom() {
  const p = state.params;
  const match = Object.entries(PRESETS).find(([, pr]) => pr.tones.length === p.tones.length && pr.tones.every((t, i) => t.bits === p.tones[i].bits));
  p.preset = match ? match[0] : 'custom';
  renderPresetSelect();
  updateLooks();
}

function renderPresetSelect() {
  const sel = $('preset');
  const p = state.params;
  const hasCustom = p.preset === 'custom' || !!p.custom;
  sel.innerHTML = Object.entries(PRESETS).map(([k, pr]) => `<option value="${k}">${pr.label}</option>`).join('')
    + `<option value="custom" ${hasCustom ? '' : 'disabled'}>Your custom tones</option>`;
  sel.value = p.preset;
}

/** Switch back to the custom tones the user had before picking a preset or look. */
function restoreCustom() {
  const p = state.params;
  if (p.preset === 'custom' || !p.custom) return;
  p.tones = p.custom.tones.map((t) => ({ bits: t.bits }));
  p.thresholds = p.custom.thresholds.slice();
  p.preset = 'custom';
  renderPresetSelect();
  renderTones();
  updateLooks();
  saveSettings();
  schedule();
}

function applyPreset(key, viewPatch = {}) {
  if (!Object.hasOwn(PRESETS, key)) return;
  const pr = PRESETS[key];
  const p = state.params;
  // Keep the user's custom tones so they can come back to them.
  if (p.preset === 'custom') p.custom = { tones: p.tones.map((t) => ({ bits: t.bits })), thresholds: p.thresholds.slice() };
  p.preset = key;
  p.tones = pr.tones.map((t) => ({ bits: t.bits }));
  p.thresholds = evenThresholds(p.tones.length);
  setView({ mode: pr.mode, ...viewPatch });
  renderPresetSelect();
  renderTones();
  saveSettings();
  schedule();
}

// ---------------------------------------------------------------- looks

const lookMatches = (l) => state.params.preset === l.preset && state.view.mask === l.mask && state.view.finish === l.finish
  && state.view.mode === PRESETS[l.preset].mode;

function renderLooks() {
  const host = $('looks');
  host.replaceChildren(...LOOKS.map((l) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'look';
    b.setAttribute('role', 'radio');
    b.dataset.look = l.id;
    const strip = document.createElement('span');
    strip.className = 'look-strip';
    strip.setAttribute('aria-hidden', 'true');
    const lookView = { mode: PRESETS[l.preset].mode, mask: l.mask, finish: l.finish, light: state.view.light };
    for (const t of PRESETS[l.preset].tones) {
      const c = apparentColor(t.bits, lookView).map(Math.round);
      const s = document.createElement('span');
      s.style.background = `rgb(${c[0]} ${c[1]} ${c[2]})`;
      strip.append(s);
    }
    const name = document.createElement('span');
    name.className = 'look-name';
    name.textContent = l.label;
    b.append(strip, name);
    b.addEventListener('click', () => applyLook(l));
    return b;
  }));
  host.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const buttons = [...host.querySelectorAll('.look')];
    const i = Math.max(0, buttons.indexOf(document.activeElement));
    const next = buttons[(i + step + buttons.length) % buttons.length];
    applyLook(LOOKS.find((l) => l.id === next.dataset.look));
    next.focus();
  });
  updateLooks();
}

function updateLooks() {
  const buttons = [...document.querySelectorAll('#looks .look')];
  const active = LOOKS.findIndex(lookMatches);
  buttons.forEach((b, i) => {
    b.setAttribute('aria-checked', String(i === active));
    b.tabIndex = i === (active < 0 ? 0 : active) ? 0 : -1; // the group is one Tab stop
  });
  if (state.params.preset === 'custom') $('advanced').open = true;
}

function applyLook(l) {
  applyPreset(l.preset, { mask: l.mask, finish: l.finish });
  updateLooks();
}

// ---------------------------------------------------------------- view controls

function setView(patch) {
  Object.assign(state.view, patch);
  document.querySelectorAll('.seg button').forEach((b) => {
    const on = b.dataset.mode === state.view.mode;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1; // roving tabindex: the group is one Tab stop
  });
  $('mask').value = state.view.mask;
  $('finish').value = state.view.finish;
  $('light').value = state.view.light;
  // Selected things take the colour of the chosen surface finish (gold or silver), like exposed pads.
  document.documentElement.dataset.finish = state.view.finish;
  preview.setView(state.view);
  updateToneLabels();
  drawResult2D();
  renderLegend();
  renderOrderGuide();
  updateLooks();
  if (state.result) renderWarnings(state.result);
  saveSettings();
}

// ---------------------------------------------------------------- board controls

function updateReadout() {
  const p = state.params;
  const w = state.gridW || p.gridPx;
  const h = state.gridH || '?';
  const pitch = pitchMm();
  const bh = typeof h === 'number' ? (h * pitch + 2 * p.marginMm).toFixed(1) : '?';
  const item = (name, text) => { const s = document.createElement('span'); s.append(icon(name), text); return s; };
  $('board-readout').replaceChildren(
    item('ruler', `${p.widthMm.toFixed(1)} × ${bh} mm`),
    item('image', `${w} × ${h} px`),
    item('pad', `${pitch.toFixed(3)} mm per pixel`),
  );
}

function bindNumber(id, key, { min, max, resample: needsResample = false, rerun = true }) {
  const el = $(id);
  el.value = state.params[key];
  el.addEventListener('change', () => {
    let v = Number(el.value);
    if (!Number.isFinite(v)) v = state.params[key];
    v = clamp(v, min, max);
    if (key === 'marginMm') v = Math.min(v, (state.params.widthMm - 5) / 2);
    if (key === 'widthMm') v = Math.max(v, 2 * state.params.marginMm + 5);
    el.value = v;
    state.params[key] = v;
    if (needsResample) resample();
    updateReadout();
    saveSettings();
    if (rerun) schedule();
  });
}

// ---------------------------------------------------------------- exports

function slug(s) {
  return (s.replace(/\.[a-z0-9]+$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pcbart').slice(0, 40);
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const coarsePointer = () => window.matchMedia?.('(pointer: coarse)').matches;

function saveWithLink(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  // Phones may ask before saving; keep the link alive long enough.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  setStatus(`Download started: ${name}`);
  $('step-board').dataset.done = 'true';
}

async function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  // On phones and tablets, the share sheet can send the file to Files, Drive, Mail or AirDrop.
  if (coarsePointer() && typeof File === 'function' && navigator.canShare) {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); setStatus(`Shared ${name}`); return; } catch (err) {
        if (err?.name === 'AbortError') { setStatus('Sharing cancelled.'); return; }
        // Not allowed here (for example the tap expired): fall back to a normal download.
      }
    }
  }
  saveWithLink(name, blob);
}
function exportJob() {
  const r = state.result;
  return { rects: r.rects, layerIds: LAYER_IDS, w: r.w, h: r.h, pitchMm: r.meta.pitchMm, marginMm: r.meta.marginMm, thicknessMm: r.meta.thicknessMm };
}

// ---------------------------------------------------------------- ordering

const FILE_ROLES = {
  fcu: 'top copper', bcu: 'bottom copper', fmask: 'top solder mask (drawn areas are openings)', bmask: 'bottom solder mask (drawn areas are openings)',
  fsilk: 'top silkscreen (ink)', bsilk: 'bottom silkscreen (ink)',
};
function zipManifest(base) {
  return [
    ...LAYER_IDS.map((id) => [`${base}-${GERBER_LAYERS[id].file}.${GERBER_LAYERS[id].ext}`, FILE_ROLES[id]]),
    [`${base}-Edge_Cuts.gm1`, 'board outline'],
    [`${base}.drl`, 'drill file, empty on purpose: no holes'],
    ['README.txt', 'order notes for you and the PCB maker'],
  ];
}

const inkColour = (maskKey) => (MASKS[maskKey].silk === '#1b1b1b' ? 'Black' : 'White');
const bottomCopperEmpty = (r) => r && r.stats.rectCounts[LAYER_IDS.indexOf('bcu')] === 0;

function orderChoices() {
  const v = state.view, p = state.params;
  const finish = v.finish === 'enig'
    ? 'ENIG for the gold look in your preview (usually costs extra), or HASL for a cheaper silver finish'
    : 'HASL for the silver look in your preview, or ENIG for gold (usually costs extra)';
  return [
    ['Layers', '2'],
    ['Thickness', `${p.thicknessMm.toFixed(1)} mm`],
    ['Solder mask colour', `${MASKS[v.mask].label}, as in your preview`],
    ['Surface finish', finish],
    ['Silkscreen colour', inkColour(v.mask)],
    ['Order number', '“Remove” or “Specify a location”. Otherwise some makers print a code on your art.'],
  ];
}

function renderOrderGuide() {
  const r = state.result;
  if (r) {
    const g = boardGeometry(r.meta);
    const chips = [
      ['layers', '2 layers'],
      ['ruler', `${g.widthMm.toFixed(1)} × ${g.heightMm.toFixed(1)} mm`],
      ['thick', `${r.meta.thicknessMm.toFixed(1)} mm`],
      ['nohole', 'no holes'],
    ];
    if (bottomCopperEmpty(r)) chips.push(['hole', 'bottom copper empty']);
    $('export-spec').replaceChildren(...chips.map(([name, text]) => {
      const s = document.createElement('span');
      s.className = 'spec-chip';
      s.append(icon(name), text);
      return s;
    }));
  }
  $('order-choices').replaceChildren(...orderChoices().map(([k, v]) => {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = `${k}: `;
    li.append(b, v);
    return li;
  }));
  $('zip-files').replaceChildren(...zipManifest(slug(state.imageName)).map(([name, role]) => {
    const li = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = name;
    const span = document.createElement('span');
    span.textContent = ` ${role}`;
    li.append(code, span);
    return li;
  }));
}

function readmeText(base, job, date) {
  const g = boardGeometry(job);
  const v = state.view;
  const r = state.result;
  const pad = (s) => s.padEnd(22);
  const notes = [
    '  - This is a decorative art board: no nets, no components, no electrical test needed.',
    '  - Solder mask files are negative: drawn areas are openings. Openings over bare',
    '    board (no copper) are intentional.',
  ];
  if (bottomCopperEmpty(r)) {
    notes.push('  - The bottom copper layer is empty on purpose. Please still make a 2-layer board',
      '    so the bottom solder mask and silkscreen are produced.');
  }
  return [
    `PCBArt ${VERSION} - Gerber package for an art board`,
    'Made with https://alongruss.github.io/PCBArt_Eagle/',
    '',
    'Board',
    `  ${pad('Size:')}${g.widthMm.toFixed(2)} x ${g.heightMm.toFixed(2)} mm`,
    `  ${pad('Layers:')}2 (top and bottom copper)`,
    `  ${pad('Thickness:')}${job.thicknessMm.toFixed(1)} mm`,
    `  ${pad('Copper weight:')}1 oz (35 um)`,
    `  ${pad('Holes:')}none - the drill file is empty on purpose`,
    '',
    'Order with (choose these on the order form)',
    `  ${pad('Solder mask colour:')}${MASKS[v.mask].label}`,
    `  ${pad('Surface finish:')}${FINISHES[v.finish].label}`,
    `  ${pad('Silkscreen colour:')}${inkColour(v.mask)}`,
    `  ${pad('Order number:')}remove it, or specify a location off the art`,
    '',
    'Notes for the PCB maker',
    ...notes,
    '',
    'Files',
    ...zipManifest(base).map(([name, role]) => `  ${name.padEnd(Math.max(28, base.length + 20))}${role}`),
    '',
    `Generated ${date.toISOString()}`,
    '',
  ].join('\n');
}

async function exportGerber() {
  const date = new Date();
  const base = slug(state.imageName);
  const job = exportJob();
  const files = gerberFiles({ base, ...job, date });
  files.push({ name: 'README.txt', data: readmeText(base, job, date) });
  await download(`${base}-gerber-${stamp(date)}.zip`, await zip(files, date), 'application/zip');
}

function exportKicad() {
  const date = new Date();
  const base = slug(state.imageName);
  download(`${base}-${stamp(date)}.kicad_pcb`, kicadPcb({ ...exportJob(), title: base, date }), 'application/octet-stream');
}

function exportEagle() {
  const date = new Date();
  download(`${slug(state.imageName)}-${stamp(date)}.brd`, eagleBrd(exportJob()), 'application/octet-stream');
}

const canvasPng = (c) => new Promise((res, rej) => c.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a))) : rej(new Error('PNG encode failed'))), 'image/png'));

async function exportPngs() {
  const r = state.result;
  const date = new Date();
  const base = slug(state.imageName);
  setStatus('Encoding PNGs…');
  const files = [];
  for (let i = 0; i < LAYERS.length; i++) {
    const c = document.createElement('canvas');
    paintLayer(c, r.raster[i], r.w, r.h, [255, 255, 255], [0, 0, 0]);
    files.push({ name: `${base}-${LAYERS[i].label.replace('.', '_')}.png`, data: await canvasPng(c) });
  }
  files.push({ name: `${base}-result-2d.png`, data: await canvasPng($('c-result')) });
  const shotUrl = preview.screenshot();
  if (shotUrl) {
    const shot = await fetch(shotUrl).then((x) => x.arrayBuffer());
    files.push({ name: `${base}-preview-3d.png`, data: new Uint8Array(shot) });
  }
  await download(`${base}-png-layers-${stamp(date)}.zip`, await zip(files, date), 'application/zip');
}

// ---------------------------------------------------------------- wiring

// The 3D preview loads separately: if three.js or WebGL is unavailable, everything else still works.
function stubPreview() {
  let flipped = false;
  return {
    update() {}, setView() {}, resetCamera() {}, dispose() {},
    flip() { flipped = !flipped; return flipped ? 'bottom' : 'top'; },
    screenshot() { return null; },
  };
}
let preview = stubPreview();

function previewArgs() {
  const r = state.result;
  return { bits: state.combined, w: r.w, h: r.h, geom: boardGeometry(r.meta), thicknessMm: r.meta.thicknessMm };
}

function previewUnavailable(err) {
  console.error('3D preview unavailable:', err);
  const empty = $('empty');
  const p = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = '3D preview isn’t available in this browser.';
  p.append(strong, ' Everything else, including the exports, still works.');
  empty.replaceChildren(p);
  empty.hidden = false;
  empty.classList.add('no-3d');
}

// Height of the view bar where it overlays the top of the 3D canvas (desktop); 0 where it sits below it.
function viewBarInset() {
  const bar = document.querySelector('.view-bar');
  if (!bar || getComputedStyle(bar).position !== 'absolute') return 0;
  const top = $('three').getBoundingClientRect().top;
  return Math.max(0, bar.getBoundingClientRect().bottom - top + 8);
}

function showViewerNote(text) {
  const empty = $('empty');
  const p = document.createElement('p');
  p.textContent = text;
  empty.replaceChildren(p);
  empty.hidden = false;
}

async function loadPreview() {
  try {
    const { createPreview } = await import('./preview3d.js');
    const real = createPreview($('three'), { topInset: viewBarInset });
    preview = real;
    real.setView(state.view);
    if (state.result && state.combined) real.update(previewArgs());
    const bar = document.querySelector('.view-bar');
    if (bar && 'ResizeObserver' in window) new ResizeObserver(() => real.refit()).observe(bar);
    $('three').addEventListener('preview-lost', () => showViewerNote('The 3D preview paused because the graphics card was reset. It comes back on its own.'));
    $('three').addEventListener('preview-restored', () => { $('empty').hidden = true; });
  } catch (err) {
    previewUnavailable(err);
  }
}

function reportError(err) {
  console.error(err);
  setStatus('Something went wrong. Reload the page; if it keeps happening, try a current Chrome, Edge, Firefox or Safari.', 'error');
}
window.addEventListener('error', (e) => reportError(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportError(e.reason));

function init() {
  $('version').textContent = `v${VERSION}`;
  buildLayerThumbs();
  renderPresetSelect();
  buildToneHead();
  renderLooks();
  renderTones();

  const p = state.params;
  $('invert').checked = p.invert;
  $('dither').checked = p.dither;
  $('gamma').value = p.gamma;
  $('gamma-out').textContent = Number(p.gamma).toFixed(2);
  $('thickness').value = p.thicknessMm.toFixed(1);
  $('enforce').checked = p.enforceMin;
  $('clip-silk').checked = p.clipSilk;
  $('min-cu').value = p.minCopperMm;
  $('min-mask').value = p.minMaskMm;
  $('min-silk').value = p.minSilkMm;

  const onToggle = (id, key) => $(id).addEventListener('change', () => { p[key] = $(id).checked; saveSettings(); schedule(); });
  onToggle('invert', 'invert'); onToggle('dither', 'dither'); onToggle('enforce', 'enforceMin'); onToggle('clip-silk', 'clipSilk');
  $('gamma').addEventListener('input', () => { p.gamma = Number($('gamma').value); $('gamma-out').textContent = p.gamma.toFixed(2); saveSettings(); schedule(); });
  $('thickness').addEventListener('change', () => { p.thicknessMm = Number($('thickness').value); renderOrderGuide(); saveSettings(); schedule(); });

  bindNumber('width', 'widthMm', { min: 10, max: 500 });
  bindNumber('grid', 'gridPx', { min: 50, max: 2000, resample: true });
  bindNumber('margin', 'marginMm', { min: 0.3, max: 20 });
  bindNumber('min-cu', 'minCopperMm', { min: 0, max: 2 });
  bindNumber('min-mask', 'minMaskMm', { min: 0, max: 2 });
  bindNumber('min-silk', 'minSilkMm', { min: 0, max: 2 });

  $('preset').addEventListener('change', () => {
    const v = $('preset').value;
    if (v === 'custom') restoreCustom(); else applyPreset(v);
  });
  // When a button is about to become disabled while focused, move focus to its partner first.
  const keepFocus = (from, to) => { if (document.activeElement === $(from) && $(from).disabled) $(to).focus(); };
  $('tone-add').addEventListener('click', () => {
    if (p.tones.length >= MAX_TONES) return;
    p.tones.push({ bits: 0 });
    p.thresholds = evenThresholds(p.tones.length);
    markCustom(); renderTones(); saveSettings(); schedule();
    keepFocus('tone-add', 'tone-remove');
  });
  $('tone-remove').addEventListener('click', () => {
    if (p.tones.length <= MIN_TONES) return;
    p.tones.pop();
    p.thresholds = evenThresholds(p.tones.length);
    markCustom(); renderTones(); saveSettings(); schedule();
    keepFocus('tone-remove', 'tone-add');
  });
  $('th-even').addEventListener('click', () => { p.thresholds = evenThresholds(p.tones.length); renderTones(); saveSettings(); schedule(); });
  $('th-equalize').disabled = true;
  $('th-equalize').addEventListener('click', () => {
    if (!state.result) return;
    p.thresholds = equalizedThresholds(state.result.gray, p.tones.length);
    renderTones(); saveSettings(); schedule();
  });
  $('tone-sort').addEventListener('click', () => {
    p.tones = p.tones.map((t) => ({ t, b: apparentBrightness(t.bits, state.view) })).sort((a, b) => a.b - b.b).map((x) => x.t);
    markCustom(); renderTones(); saveSettings(); schedule();
  });

  $('mask').innerHTML = Object.entries(MASKS).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
  $('finish').innerHTML = Object.entries(FINISHES).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('');
  const modeButtons = [...document.querySelectorAll('.seg button')];
  modeButtons.forEach((b) => b.addEventListener('click', () => setView({ mode: b.dataset.mode })));
  document.querySelector('.seg').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = modeButtons.findIndex((b) => b.dataset.mode === state.view.mode);
    const next = modeButtons[(i + step + modeButtons.length) % modeButtons.length];
    setView({ mode: next.dataset.mode });
    next.focus();
  });
  $('mask').addEventListener('change', () => setView({ mask: $('mask').value }));
  $('finish').addEventListener('change', () => setView({ finish: $('finish').value }));
  $('light').addEventListener('input', () => setView({ light: Number($('light').value) }));
  $('flip').addEventListener('click', () => {
    state.side = preview.flip();
    $('flip').setAttribute('aria-pressed', String(state.side === 'bottom'));
    $('side-tag').textContent = state.side === 'top' ? 'Top' : 'Bottom';
  });
  $('layer-dialog-close').addEventListener('click', () => $('layer-dialog').close());
  // Browsers leave a partly visible thumbnail where it is when it gets focus; bring it fully into view.
  document.querySelector('.strip').addEventListener('focusin', (e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' }));

  // Net highlighting, as in a PCB editor: pointing at a layer column, cell or thumbnail
  // lights up everything on that layer and dims the other thumbnails.
  let net = '';
  const setNet = (id) => {
    if (id === net) return;
    net = id;
    document.querySelectorAll('.net-on').forEach((el) => el.classList.remove('net-on'));
    document.querySelector('.strip').classList.toggle('net-active', !!id);
    if (id) document.querySelectorAll(`[data-layer="${id}"]`).forEach((el) => el.classList.add('net-on'));
  };
  for (const host of [$('tone-head'), $('tones'), $('layer-thumbs')]) {
    host.addEventListener('pointerover', (e) => setNet(e.target.closest('[data-layer]')?.dataset.layer || ''));
    host.addEventListener('pointerleave', () => setNet(''));
    host.addEventListener('focusin', (e) => setNet(e.target.closest('[data-layer]')?.dataset.layer || ''));
    host.addEventListener('focusout', () => setNet(''));
  }
  $('layer-dialog').addEventListener('click', (e) => { if (e.target === $('layer-dialog')) $('layer-dialog').close(); });
  $('reset-view').addEventListener('click', () => preview.resetCamera());
  setView({});

  for (const id of ['open', 'open-quick']) $(id).addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  const useDemo = async () => { if (setImage(await demoImage(), 'demo')) setStatus('Loaded demo image.'); };
  for (const id of ['demo', 'demo-quick']) $(id).addEventListener('click', useDemo);
  $('exp-gerber').addEventListener('click', () => exportGerber().catch(reportError));
  $('order-link').addEventListener('click', () => { $('order-guide').open = true; });
  $('exp-kicad').addEventListener('click', exportKicad);
  $('exp-eagle').addEventListener('click', exportEagle);
  $('exp-png').addEventListener('click', () => exportPngs().catch((e) => setStatus(`PNG export failed: ${e.message}`, 'error')));

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    loadFile(e.dataTransfer?.files?.[0]);
  });
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });

  // expose the status bar height so the narrow layout can keep focused controls above it
  const bar = document.querySelector('.statusbar');
  const syncBar = () => document.documentElement.style.setProperty('--statusbar-h', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
  if ('ResizeObserver' in window) new ResizeObserver(syncBar).observe(bar);
  syncBar();
  // and the export dock height, so focused controls in the settings column stay above it
  const dock = document.querySelector('.export-dock');
  const syncDock = () => document.documentElement.style.setProperty('--dock-h', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
  if ('ResizeObserver' in window) new ResizeObserver(syncDock).observe(dock);
  syncDock();

  updateReadout();
  setStatus('Loading demo image…');
  demoImage().then((bm) => { if (!state.image) setImage(bm, 'demo'); });
}

// If saved settings ever break startup, clear them and start fresh once.
try {
  init();
  try { sessionStorage.removeItem(RESET_FLAG); } catch { /* storage unavailable */ }
  loadPreview();
} catch (err) {
  let retried = true;
  try { retried = sessionStorage.getItem(RESET_FLAG) === '1'; } catch { /* storage unavailable */ }
  if (!retried) {
    try { localStorage.removeItem(STORE); sessionStorage.setItem(RESET_FLAG, '1'); } catch { /* storage unavailable */ }
    location.reload();
  } else {
    reportError(err);
  }
}
