// Gerber RS-274X with X2 attributes. One region (G36/G37) per rectangle.
import { boardGeometry, rectMmYUp } from './geometry.js';
import { VERSION } from '../tones.js';

export const GERBER_LAYERS = {
  fcu:   { ext: 'gtl', func: 'Copper,L1,Top',   polarity: 'Positive', file: 'F_Cu' },
  bcu:   { ext: 'gbl', func: 'Copper,L2,Bot',   polarity: 'Positive', file: 'B_Cu' },
  fmask: { ext: 'gts', func: 'Soldermask,Top',  polarity: 'Negative', file: 'F_Mask' },
  bmask: { ext: 'gbs', func: 'Soldermask,Bot',  polarity: 'Negative', file: 'B_Mask' },
  fsilk: { ext: 'gto', func: 'Legend,Top',      polarity: 'Positive', file: 'F_Silkscreen' },
  bsilk: { ext: 'gbo', func: 'Legend,Bot',      polarity: 'Positive', file: 'B_Silkscreen' },
};

const coord = (mm) => String(Math.round(mm * 1e6)); // format 4.6, leading zeros omitted

function header(func, polarity, date) {
  return [
    `%TF.GenerationSoftware,PCBArt,PCBArt Web,${VERSION}*%`,
    `%TF.CreationDate,${date}*%`,
    '%TF.Part,Single*%',
    '%TF.SameCoordinates,Original*%',
    `%TF.FileFunction,${func}*%`,
    `%TF.FilePolarity,${polarity}*%`,
    '%FSLAX46Y46*%',
    '%MOMM*%',
    '%LPD*%',
    'G01*',
  ];
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

export function gerberLayer(rects, g, layerId, date = new Date()) {
  const L = GERBER_LAYERS[layerId];
  const lines = header(L.func, L.polarity, isoDate(date));
  for (let i = 0; i < rects.length; i += 4) {
    const [x0, y0, x1, y1] = rectMmYUp(g, rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
    const X0 = coord(x0), Y0 = coord(y0), X1 = coord(x1), Y1 = coord(y1);
    lines.push('G36*', `X${X0}Y${Y0}D02*`, `X${X1}Y${Y0}D01*`, `X${X1}Y${Y1}D01*`, `X${X0}Y${Y1}D01*`, `X${X0}Y${Y0}D01*`, 'G37*');
  }
  lines.push('M02*');
  return lines.join('\n') + '\n';
}

export function gerberProfile(g, date = new Date()) {
  const lines = header('Profile,NP', 'Positive', isoDate(date));
  const W = coord(g.widthMm), H = coord(g.heightMm);
  lines.push('%TA.AperFunction,Profile*%', '%ADD10C,0.100000*%', '%TD*%', 'D10*',
    'X0Y0D02*', `X${W}Y0D01*`, `X${W}Y${H}D01*`, `X0Y${H}D01*`, 'X0Y0D01*', 'M02*');
  return lines.join('\n') + '\n';
}

// Excellon file with no holes; some fab uploaders insist on a drill file.
export function emptyDrill() {
  return ['M48', `; PCBArt ${VERSION} - board has no holes`, '; #@! TF.FileFunction,NonPlated,1,2,NPTH', 'FMAT,2', 'METRIC', '%', 'G90', 'G05', 'M30', ''].join('\n');
}

/** All files for a Gerber package: [{ name, data }]. */
export function gerberFiles({ base, rects, layerIds, w, h, pitchMm, marginMm, date = new Date() }) {
  const g = boardGeometry({ w, h, pitchMm, marginMm });
  const files = layerIds.map((id, i) => ({
    name: `${base}-${GERBER_LAYERS[id].file}.${GERBER_LAYERS[id].ext}`,
    data: gerberLayer(rects[i], g, id, date),
  }));
  files.push({ name: `${base}-Edge_Cuts.gm1`, data: gerberProfile(g, date) });
  files.push({ name: `${base}.drl`, data: emptyDrill() });
  return files;
}
