// Saved settings come from localStorage, which every page on the same origin can write to.
// Treat them as untrusted input: keep only known keys, with the right types and ranges.
import { PRESETS, MASKS, FINISHES, evenThresholds } from './tones.js';

export const MIN_TONES = 2, MAX_TONES = 8;
export const THICKNESSES = [0.8, 1.0, 1.2, 1.6, 2.0];

// Same ranges as the inputs in index.html.
export const NUMBER_RANGES = {
  widthMm: [10, 500],
  gridPx: [50, 2000],
  marginMm: [0.3, 20], // PCB makers want copper at least ~0.2 mm from a routed edge
  gamma: [0.3, 3],
  minCopperMm: [0, 2],
  minMaskMm: [0, 2],
  minSilkMm: [0, 2],
};
const BOOLEANS = ['invert', 'dither', 'enforceMin', 'clipSilk'];
const MODES = ['front', 'backlit'];
const LIGHT_RANGE = [5, 90];

const has = (obj, key) => typeof key === 'string' && Object.hasOwn(obj, key);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function defaultSettings() {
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

export function sanitizeTones(tones) {
  if (!Array.isArray(tones) || tones.length < MIN_TONES || tones.length > MAX_TONES) return null;
  const out = [];
  for (const t of tones) {
    if (!isObject(t) || !Number.isInteger(t.bits) || t.bits < 0 || t.bits > 63) return null;
    out.push({ bits: t.bits });
  }
  return out;
}

export function sanitizeThresholds(th, toneCount) {
  if (!Array.isArray(th) || th.length !== toneCount - 1) return null;
  let prev = 0;
  for (const v of th) {
    if (!Number.isInteger(v) || v < 1 || v > 255 || v < prev) return null;
    prev = v;
  }
  return th.slice();
}

/** Return a clean { params, view } built only from allowed keys of `raw`, falling back to defaults. */
export function sanitizeSettings(raw) {
  const d = defaultSettings();
  if (!isObject(raw)) return d;
  const sp = isObject(raw.params) ? raw.params : {};
  const sv = isObject(raw.view) ? raw.view : {};
  const params = d.params, view = d.view;

  for (const [key, [lo, hi]] of Object.entries(NUMBER_RANGES)) {
    const v = sp[key];
    if (typeof v === 'number' && Number.isFinite(v)) params[key] = clamp(v, lo, hi);
  }
  params.gridPx = Math.round(params.gridPx);
  if (params.marginMm > (params.widthMm - 5) / 2) params.marginMm = Math.max(0.3, (params.widthMm - 5) / 2);
  if (typeof sp.thicknessMm === 'number' && THICKNESSES.includes(sp.thicknessMm)) params.thicknessMm = sp.thicknessMm;
  for (const key of BOOLEANS) if (typeof sp[key] === 'boolean') params[key] = sp[key];

  const tones = sanitizeTones(sp.tones);
  if (tones) {
    params.tones = tones;
    params.preset = has(PRESETS, sp.preset) || sp.preset === 'custom' ? sp.preset : 'custom';
    params.thresholds = sanitizeThresholds(sp.thresholds, tones.length) || evenThresholds(tones.length);
  }
  // The user's last custom tones, kept while a preset is in use so they can return to them.
  if (isObject(sp.custom)) {
    const ct = sanitizeTones(sp.custom.tones);
    if (ct) params.custom = { tones: ct, thresholds: sanitizeThresholds(sp.custom.thresholds, ct.length) || evenThresholds(ct.length) };
  }

  if (MODES.includes(sv.mode)) view.mode = sv.mode;
  if (has(MASKS, sv.mask)) view.mask = sv.mask;
  if (has(FINISHES, sv.finish)) view.finish = sv.finish;
  if (typeof sv.light === 'number' && Number.isFinite(sv.light)) view.light = Math.round(clamp(sv.light, ...LIGHT_RANGE));

  return { params, view };
}
