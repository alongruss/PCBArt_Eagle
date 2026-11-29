// Layer definitions, tone presets and the shading model shared by the
// tone table swatches, "sort by brightness" and the 3D preview.
// Pure module: no DOM access, safe to import from workers and node tests.

export const VERSION = '0.3.0';

// Bit flags. A set bit means "this layer is drawn" (for mask layers: an opening).
export const FCU = 1, BCU = 2, FMASK = 4, BMASK = 8, FSILK = 16, BSILK = 32;

export const LAYERS = [
  { id: 'fcu',   bit: FCU,   label: 'F.Cu',   title: 'Top copper' },
  { id: 'bcu',   bit: BCU,   label: 'B.Cu',   title: 'Bottom copper' },
  { id: 'fmask', bit: FMASK, label: 'F.Mask', title: 'Top solder mask opening' },
  { id: 'bmask', bit: BMASK, label: 'B.Mask', title: 'Bottom solder mask opening' },
  { id: 'fsilk', bit: FSILK, label: 'F.Silk', title: 'Top silkscreen' },
  { id: 'bsilk', bit: BSILK, label: 'B.Silk', title: 'Bottom silkscreen' },
];

// Tone rows are ordered darkest first. `name` is a human description.
export const PRESETS = {
  front: {
    label: 'Front-lit (reflective)',
    mode: 'front',
    tones: [
      { bits: 0,            name: 'Mask on FR4' },
      { bits: BCU,          name: 'Mask, copper behind' },
      { bits: FCU,          name: 'Mask over copper' },
      { bits: FCU | FMASK,  name: 'Exposed copper' },
      { bits: FMASK,        name: 'Bare FR4' },
      { bits: FSILK,        name: 'Silkscreen' },
    ],
  },
  backlit: {
    label: 'Backlit (original 2016 idea)',
    mode: 'backlit',
    tones: [
      { bits: FCU,            name: 'Copper (opaque)' },
      { bits: FSILK | BSILK,  name: 'Silk both sides' },
      { bits: FSILK,          name: 'Top silk' },
      { bits: 0,              name: 'Mask both sides' },
      { bits: BMASK,          name: 'Top mask only' },
      { bits: FMASK | BMASK,  name: 'Bare FR4' },
    ],
  },
};

export function evenThresholds(n) {
  const th = [];
  for (let k = 0; k < n - 1; k++) th.push(Math.round((256 * (k + 1)) / n));
  return th;
}

export const MASKS = {
  green:      { label: 'Green',       overFr4: '#1e5b2c', overCu: '#3f8d46', rough: 0.32, tint: '#62d66c', trans: 0.50, silk: '#f2f2ec' },
  black:      { label: 'Black',       overFr4: '#141414', overCu: '#262626', rough: 0.30, tint: '#303030', trans: 0.05, silk: '#f2f2ec' },
  matteblack: { label: 'Matte black', overFr4: '#161616', overCu: '#222222', rough: 0.85, tint: '#303030', trans: 0.05, silk: '#f2f2ec' },
  white:      { label: 'White',       overFr4: '#e6e6e0', overCu: '#f1f1ec', rough: 0.40, tint: '#fff8e4', trans: 0.55, silk: '#1b1b1b' },
  blue:       { label: 'Blue',        overFr4: '#163b88', overCu: '#2d5fbb', rough: 0.32, tint: '#5b8dff', trans: 0.40, silk: '#f2f2ec' },
  red:        { label: 'Red',         overFr4: '#891b1b', overCu: '#b73535', rough: 0.32, tint: '#ff6b5c', trans: 0.40, silk: '#f2f2ec' },
  purple:     { label: 'Purple',      overFr4: '#4a1e6d', overCu: '#723d99', rough: 0.32, tint: '#b27be2', trans: 0.35, silk: '#f2f2ec' },
  yellow:     { label: 'Yellow',      overFr4: '#c4aa18', overCu: '#dcc63e', rough: 0.35, tint: '#fff07c', trans: 0.55, silk: '#1b1b1b' },
};

export const FINISHES = {
  enig: { label: 'ENIG (gold)', color: '#dcb46a', rough: 0.22 },
  hasl: { label: 'HASL (silver)', color: '#cfd3d7', rough: 0.36 },
};

const FR4 = '#cdbb8c';
const FR4_TINT = '#ffe7ad';
const COPPER_BEHIND = '#857148';
const FR4_TRANS = 0.55;
const SILK_TRANS = 0.25;

// Heights in mm for the bump map.
export const H_CU = 0.035, H_MASK = 0.02, H_SILK = 0.015, H_MAX = 0.08;

export function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// sRGB 0..255 -> relative luminance 0..1
export function luminance(rgb) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

// Fraction of back light that passes through the board for a layer stack.
export function transmission(bits, maskKey) {
  if (bits & (FCU | BCU)) return 0;
  const m = MASKS[maskKey] || MASKS.green;
  let t = FR4_TRANS;
  for (const [maskBit, silkBit] of [[FMASK, FSILK], [BMASK, BSILK]]) {
    if (!(bits & maskBit)) {
      t *= m.trans;
      if (bits & silkBit) t *= SILK_TRANS;
    }
  }
  return t;
}

// Colour of transmitted light (sRGB 0..255) for a stack, before scaling by transmission.
export function transmittedTint(bits, maskKey) {
  const m = MASKS[maskKey] || MASKS.green;
  let c = hexToRgb(FR4_TINT);
  const tint = hexToRgb(m.tint);
  const masks = (bits & FMASK ? 0 : 1) + (bits & BMASK ? 0 : 1);
  for (let i = 0; i < masks; i++) c = [c[0] * tint[0] / 255, c[1] * tint[1] / 255, c[2] * tint[2] / 255];
  // keep the hue but normalise so the brightest channel is 255
  const mx = Math.max(c[0], c[1], c[2], 1);
  return c.map((v) => (v * 255) / mx);
}

/**
 * Surface appearance of one face. `bits` are board bits; `side` is 'top' or 'bottom'.
 * Returns { color:[r,g,b] sRGB 0..255, rough, metal, height(mm) }.
 */
export function shadeFace(bits, side, maskKey, finishKey) {
  const m = MASKS[maskKey] || MASKS.green;
  const f = FINISHES[finishKey] || FINISHES.enig;
  const top = side === 'top';
  const cu = !!(bits & (top ? FCU : BCU));
  const open = !!(bits & (top ? FMASK : BMASK));
  const silk = !!(bits & (top ? FSILK : BSILK));
  const ocu = !!(bits & (top ? BCU : FCU));
  const oopen = !!(bits & (top ? BMASK : FMASK));
  const osilk = !!(bits & (top ? BSILK : FSILK));

  const base = cu ? H_CU : 0;
  if (silk && !open) {
    return { color: hexToRgb(m.silk), rough: 0.8, metal: 0, height: base + H_MASK + H_SILK };
  }
  if (open && cu) {
    return { color: hexToRgb(f.color), rough: f.rough, metal: 1, height: base + 0.003 };
  }
  if (open) {
    let c = hexToRgb(FR4);
    if (ocu) c = mix(c, hexToRgb(COPPER_BEHIND), 0.45);
    else if (osilk && !oopen) c = mix(c, [255, 255, 255], 0.12);
    else if (oopen) c = mix(c, [255, 250, 230], 0.08);
    return { color: c, rough: 0.7, metal: 0, height: 0 };
  }
  let c = hexToRgb(cu ? m.overCu : m.overFr4);
  if (!cu && ocu) c = mix(c, hexToRgb(m.overCu), 0.25);
  return { color: c, rough: m.rough, metal: 0, height: base + H_MASK };
}

/** What the viewer sees for a stack, as sRGB, in the given lighting mode (top side). */
export function apparentColor(bits, view) {
  if (view.mode === 'backlit') {
    const t = transmission(bits, view.mask);
    const tint = transmittedTint(bits, view.mask);
    const s = Math.min(1, t * 1.8);
    const surf = shadeFace(bits, 'top', view.mask, view.finish).color;
    return tint.map((v, i) => Math.min(255, v * s + surf[i] * 0.08));
  }
  const s = shadeFace(bits, 'top', view.mask, view.finish);
  // metals look bright under typical light but not as bright as their albedo
  return s.metal ? s.color.map((v) => v * 0.85) : s.color;
}

export function apparentBrightness(bits, view) {
  return luminance(apparentColor(bits, view));
}

export function bitsLabel(bits) {
  const parts = LAYERS.filter((l) => bits & l.bit).map((l) => l.label);
  return parts.length ? parts.join(' + ') : 'nothing';
}
