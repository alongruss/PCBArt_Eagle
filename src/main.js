import {
  VERSION, LAYERS, PRESETS, MASKS, FINISHES, evenThresholds, apparentColor, apparentBrightness, bitsLabel,
} from './tones.js';
import { equalizedThresholds, minFeaturePx } from './pipeline.js';
import { createPreview } from './preview3d.js';
import { gerberFiles } from './export/gerber.js';
import { kicadPcb } from './export/kicad.js';
import { eagleBrd } from './export/eagle.js';
import { zip } from './export/zip.js';
import { boardGeometry } from './export/geometry.js';

const $ = (id) => document.getElementById(id);
const STORE = 'pcbart.settings.v1';
const MAX_TONES = 8, MIN_TONES = 2;
const LAYER_IDS = LAYERS.map((l) => l.id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const KNOWN_NAMES = new Map();
for (const p of Object.values(PRESETS)) for (const t of p.tones) if (!KNOWN_NAMES.has(t.bits)) KNOWN_NAMES.set(t.bits, t.name);
function toneName(bits) {
  const pr = PRESETS[state.params.preset];
  const own = pr && pr.tones.find((t) => t.bits === bits);
  return own ? own.name : KNOWN_NAMES.get(bits) || bitsLabel(bits);
}

// ---------------------------------------------------------------- state

function defaults() {
  return {
    params: {
      widthMm: 80, gridPx: 500, marginMm: 1, thicknessMm: 1.6,
      invert: false, gamma: 1, dither: false,
      preset: 'front',
      tones: PRESETS.front.tones.map((t) => ({ bits: t.bits })),
      thresholds: evenThresholds(PRESETS.front.tones.length),
      enforceMin: true, minCopperMm: 0.15, minMaskMm: 0.1, minSilkMm: 0.15, clipSilk: true,
    },
    view: { mode: 'front', mask: 'green', finish: 'enig', light: 40 },
  };
}

function loadSettings() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (!s) return d;
    const params = { ...d.params, ...s.params };
    const view = { ...d.view, ...s.view };
    const okTones = Array.isArray(params.tones) && params.tones.length >= MIN_TONES && params.tones.length <= MAX_TONES
      && params.tones.every((t) => Number.isInteger(t.bits) && t.bits >= 0 && t.bits < 64);
    if (!okTones) { params.tones = d.params.tones; params.preset = d.params.preset; }
    if (!Array.isArray(params.thresholds) || params.thresholds.length !== params.tones.length - 1) params.thresholds = evenThresholds(params.tones.length);
    if (!MASKS[view.mask]) view.mask = d.view.mask;
    if (!FINISHES[view.finish]) view.finish = d.view.finish;
    return { params, view };
  } catch { return d; }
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

function setStatus(msg, kind = '') {
  const el = $('status');
  el.textContent = msg;
  el.dataset.kind = kind;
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
  if (!r.ok) setStatus(`Processing failed: ${r.error.split('\n')[0]}`, 'error');
  else if (inflight && r.gen === inflight.gen) onResult({ ...r, meta: inflight.meta });
  if (pending) dispatch();
};
worker.onerror = (e) => { busy = false; clearTimeout(processingTimer); setStatus(`Worker error: ${e.message}`, 'error'); };

// ---------------------------------------------------------------- image input

async function loadFile(file) {
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) { setStatus(`"${file.name}" is not an image.`, 'error'); return; }
  let bm;
  try { bm = await createImageBitmap(file); } catch { setStatus(`Could not decode "${file.name}". Try PNG, JPEG or WebP.`, 'error'); return; }
  if (!bm.width || !bm.height) { setStatus('Image has no pixels.', 'error'); return; }
  if (bm.width > 20000 || bm.height > 20000) { setStatus('Image is larger than 20000 px on a side.', 'error'); return; }
  setImage(bm, file.name || 'pasted');
  setStatus(`Loaded ${file.name || 'image'} (${bm.width}×${bm.height}).`);
}

function setImage(bitmap, name) {
  state.image = bitmap;
  state.imageName = name;
  $('empty').hidden = true;
  resample();
  schedule();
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
  g.fillText('copper · mask · silkscreen', 62, 220);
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
  preview.update({ bits: combined, w, h, geom, thicknessMm: r.meta.thicknessMm });

  const total = r.stats.rectCounts.reduce((a, b) => a + b, 0);
  $('stats').textContent = `${r.stats.ms.toFixed(0)} ms · ${total.toLocaleString()} rects · ${geom.widthMm.toFixed(1)}×${geom.heightMm.toFixed(1)} mm`;
  setStatus('Ready.');
  for (const id of ['exp-gerber', 'exp-kicad', 'exp-eagle', 'exp-png']) $(id).disabled = false;
  $('th-equalize').disabled = false;
  renderWarnings(r);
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
  host.innerHTML = '';
  for (const l of LAYERS) {
    const fig = document.createElement('figure');
    fig.innerHTML = `<canvas data-layer="${l.id}" title="${l.title}"></canvas><figcaption>${l.label}</figcaption>`;
    host.appendChild(fig);
  }
}

function drawLayerThumbs(r) {
  LAYERS.forEach((l, i) => {
    const canvas = document.querySelector(`canvas[data-layer="${l.id}"]`);
    paintLayer(canvas, r.raster[i], r.w, r.h, THUMB_COLORS[l.id], [17, 17, 17]);
    canvas.nextElementSibling.textContent = `${l.label} · ${r.stats.rectCounts[i].toLocaleString()} rects`;
  });
}

function paintLayer(canvas, bm, w, h, on, off) {
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0, j = 0; i < bm.length; i++, j += 4) {
    const c = bm[i] ? on : off;
    img.data[j] = c[0]; img.data[j + 1] = c[1]; img.data[j + 2] = c[2]; img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function renderWarnings(r) {
  const p = state.params, m = r.meta;
  const out = [];
  const classes = [['copper', p.minCopperMm], ['mask', p.minMaskMm], ['silkscreen', p.minSilkMm]];
  if (!m.enforceMin) {
    const low = classes.filter(([, min]) => m.pitchMm < min);
    if (low.length) out.push(['warn', `One pixel is ${m.pitchMm.toFixed(3)} mm, below the ${low.map(([n, v]) => `${n} minimum (${v} mm)`).join(', ')}. Turn on “Enforce minimum features” or use a coarser grid.`]);
  } else {
    const changed = LAYERS.map((l, i) => [l.label, r.stats.removed[i]]).filter(([, v]) => v > r.w * r.h * 0.002);
    if (changed.length) out.push(['info', `Minimum-feature cleanup changed ${changed.map(([n, v]) => `${v.toLocaleString()} px on ${n}`).join(', ')}.`]);
    const k = Math.max(...classes.map(([, min]) => minFeaturePx(min, m.pitchMm)));
    if (m.dither && k > 1) out.push(['warn', `Dithering makes 1-pixel dots, but at ${m.pitchMm.toFixed(3)} mm per pixel the cleanup removes dots under ${k} px. Lower the grid resolution for a dithered look.`]);
  }
  if (r.stats.clippedSilk > 0) out.push(['info', `${r.stats.clippedSilk.toLocaleString()} px of silkscreen fell on mask openings and was clipped.`]);
  const g = boardGeometry(m);
  if (g.widthMm > 100 || g.heightMm > 100) out.push(['info', `Board is ${g.widthMm.toFixed(0)}×${g.heightMm.toFixed(0)} mm. Many fabs charge more above 100×100 mm.`]);
  const total = r.stats.rectCounts.reduce((a, b) => a + b, 0);
  if (total > 300000) out.push(['warn', `${total.toLocaleString()} rectangles: exports will be large and EDA tools may be slow to open them.`]);
  $('warnings').innerHTML = out.map(([k, t]) => `<li class="${k}">${t}</li>`).join('');
}

// ---------------------------------------------------------------- tone table

// The matrix groups layers by board side; each side reads Copper · Mask hole · Ink.
const KINDS = {
  cu: { word: 'Copper', hint: 'shiny metal' },
  mask: { word: 'Mask hole', hint: 'the green coating is left off' },
  silk: { word: 'Ink', hint: 'white silkscreen print' },
};
const kindOf = (id) => (id.endsWith('cu') ? 'cu' : id.endsWith('mask') ? 'mask' : 'silk');
const layerById = (id) => LAYERS.find((l) => l.id === id);
const SIDES = [
  { label: 'Top', layers: ['fcu', 'fmask', 'fsilk'].map(layerById) },
  { label: 'Bottom', layers: ['bcu', 'bmask', 'bsilk'].map(layerById) },
];
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.2 8.6l3.1 3.1 6.5-7.4"/></svg>';
const cellTitle = (l) => `${l.title} (${l.label})`;

function buildToneHead() {
  const sideHtml = (s, i) => `
    <span class="side-label s${i}">${s.label}</span>
    ${s.layers.map((l, j) => `<span class="col-label ${kindOf(l.id)} s${i} c${j}" title="${cellTitle(l)}">${KINDS[kindOf(l.id)].word.replace(' ', '<br>')}</span>`).join('')}`;
  $('tone-head').innerHTML = `
    <span class="head-tone" title="Brightness: 0 is black, 255 is white">Tone · brightness</span>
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
    const range = k < n - 1
      ? `<input type="range" class="th" min="1" max="255" step="1" value="${p.thresholds[k]}" aria-label="Tone ${k + 1} upper brightness limit">`
      : '<span class="th th-end" aria-hidden="true">to white</span>';
    const cells = SIDES.map((s, i) => s.layers.map((l, j) => {
      const kind = kindOf(l.id);
      return `<label class="cell ${kind} s${i} c${j}" title="${cellTitle(l)}"><input type="checkbox" data-bit="${l.bit}" ${t.bits & l.bit ? 'checked' : ''} aria-label="Tone ${k + 1}: ${l.title}">${CHECK_SVG}</label>`;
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
    sw.title = `Preview colour: ${bitsLabel(t.bits)}`;
    const name = toneName(t.bits);
    const el = row.querySelector('.tone-name');
    el.innerHTML = `<span class="k">${k + 1}</span>${name}`;
    el.title = `Tone ${k + 1}: ${name}`;
  });
}

function markCustom() {
  const p = state.params;
  const match = Object.entries(PRESETS).find(([, pr]) => pr.tones.length === p.tones.length && pr.tones.every((t, i) => t.bits === p.tones[i].bits));
  p.preset = match ? match[0] : 'custom';
  renderPresetSelect();
}

function renderPresetSelect() {
  const sel = $('preset');
  sel.innerHTML = Object.entries(PRESETS).map(([k, pr]) => `<option value="${k}">${pr.label}</option>`).join('')
    + `<option value="custom" ${state.params.preset === 'custom' ? '' : 'disabled'}>Custom</option>`;
  sel.value = state.params.preset;
}

function applyPreset(key) {
  const pr = PRESETS[key];
  if (!pr) return;
  const p = state.params;
  p.preset = key;
  p.tones = pr.tones.map((t) => ({ bits: t.bits }));
  p.thresholds = evenThresholds(p.tones.length);
  setView({ mode: pr.mode });
  renderPresetSelect();
  renderTones();
  saveSettings();
  schedule();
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
  preview.setView(state.view);
  updateToneLabels();
  drawResult2D();
  saveSettings();
}

// ---------------------------------------------------------------- board controls

function updateReadout() {
  const p = state.params;
  const w = state.gridW || p.gridPx;
  const h = state.gridH || '?';
  const pitch = pitchMm();
  const bh = typeof h === 'number' ? (h * pitch + 2 * p.marginMm).toFixed(1) : '?';
  $('board-readout').textContent = `Board ${p.widthMm.toFixed(1)} × ${bh} mm · grid ${w} × ${h} px · ${pitch.toFixed(3)} mm/px`;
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
function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  setStatus(`Saved ${name}.`);
}
function exportJob() {
  const r = state.result;
  return { rects: r.rects, layerIds: LAYER_IDS, w: r.w, h: r.h, pitchMm: r.meta.pitchMm, marginMm: r.meta.marginMm, thicknessMm: r.meta.thicknessMm };
}

function exportGerber() {
  const date = new Date();
  const base = slug(state.imageName);
  const job = exportJob();
  const files = gerberFiles({ base, ...job, date });
  const g = boardGeometry(job);
  const v = state.view;
  files.push({
    name: 'README.txt',
    data: [
      `PCBArt Web ${VERSION} - Gerber package`,
      '',
      `Board:      ${g.widthMm.toFixed(2)} x ${g.heightMm.toFixed(2)} mm, 2 layers, ${job.thicknessMm} mm thick, no holes`,
      `Preview:    ${MASKS[v.mask].label} solder mask, ${FINISHES[v.finish].label} finish`,
      '',
      'Files:',
      ...files.map((f) => `  ${f.name}`),
      '',
      'Solder mask files are negative: drawn areas are openings.',
      `Generated ${date.toISOString()}`,
      '',
    ].join('\n'),
  });
  download(`${base}-gerber-${stamp(date)}.zip`, zip(files, date), 'application/zip');
}

function exportKicad() {
  const date = new Date();
  const base = slug(state.imageName);
  download(`${base}-${stamp(date)}.kicad_pcb`, kicadPcb({ ...exportJob(), title: base, date }), 'text/plain');
}

function exportEagle() {
  const date = new Date();
  download(`${slug(state.imageName)}-${stamp(date)}.brd`, eagleBrd(exportJob()), 'application/xml');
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
  const shot = await fetch(preview.screenshot()).then((x) => x.arrayBuffer());
  files.push({ name: `${base}-preview-3d.png`, data: new Uint8Array(shot) });
  download(`${base}-layers-${stamp(date)}.zip`, zip(files, date), 'application/zip');
}

// ---------------------------------------------------------------- wiring

const preview = createPreview($('three'));

function init() {
  $('version').textContent = `v${VERSION}`;
  buildLayerThumbs();
  renderPresetSelect();
  buildToneHead();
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
  $('thickness').addEventListener('change', () => { p.thicknessMm = Number($('thickness').value); saveSettings(); schedule(); });

  bindNumber('width', 'widthMm', { min: 10, max: 500 });
  bindNumber('grid', 'gridPx', { min: 50, max: 2000, resample: true });
  bindNumber('margin', 'marginMm', { min: 0, max: 20 });
  bindNumber('min-cu', 'minCopperMm', { min: 0, max: 2 });
  bindNumber('min-mask', 'minMaskMm', { min: 0, max: 2 });
  bindNumber('min-silk', 'minSilkMm', { min: 0, max: 2 });

  $('preset').addEventListener('change', () => applyPreset($('preset').value));
  $('tone-add').addEventListener('click', () => {
    if (p.tones.length >= MAX_TONES) return;
    p.tones.push({ bits: 0 });
    p.thresholds = evenThresholds(p.tones.length);
    markCustom(); renderTones(); saveSettings(); schedule();
  });
  $('tone-remove').addEventListener('click', () => {
    if (p.tones.length <= MIN_TONES) return;
    p.tones.pop();
    p.thresholds = evenThresholds(p.tones.length);
    markCustom(); renderTones(); saveSettings(); schedule();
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
  $('flip').addEventListener('click', () => { state.side = preview.flip(); $('side-tag').textContent = state.side === 'top' ? 'Top' : 'Bottom'; });
  $('reset-view').addEventListener('click', () => preview.resetCamera());
  setView({});

  $('open').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('demo').addEventListener('click', async () => { setImage(await demoImage(), 'demo'); setStatus('Loaded demo image.'); });
  $('exp-gerber').addEventListener('click', exportGerber);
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

  updateReadout();
  demoImage().then((bm) => { if (!state.image) setImage(bm, 'demo'); });
}

init();
