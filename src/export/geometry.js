// Board geometry shared by the exporters.
// Art pixels sit inside a margin; the outline is the art plus the margin on all sides.

export function boardGeometry({ w, h, pitchMm, marginMm = 0 }) {
  const m = Math.max(0, marginMm);
  return {
    w, h, pitch: pitchMm, margin: m,
    widthMm: w * pitchMm + 2 * m,
    heightMm: h * pitchMm + 2 * m,
  };
}

/** Rect in art px -> mm, Y down (KiCad, image space). */
export function rectMmYDown(g, x, y, rw, rh) {
  return [g.margin + x * g.pitch, g.margin + y * g.pitch, g.margin + (x + rw) * g.pitch, g.margin + (y + rh) * g.pitch];
}

/** Rect in art px -> mm, Y up (Gerber, Eagle). Returns [x0, y0, x1, y1] with y0 < y1. */
export function rectMmYUp(g, x, y, rw, rh) {
  const [x0, y0, x1, y1] = rectMmYDown(g, x, y, rw, rh);
  return [x0, g.heightMm - y1, x1, g.heightMm - y0];
}

/** Compact decimal: up to `d` decimals, no trailing zeros. */
export function num(v, d = 6) {
  const s = v.toFixed(d);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
