// Eagle .brd (XML). Legacy format: Eagle was discontinued in June 2026, but
// Fusion Electronics, KiCad and Altium still import it. Eagle's Y axis points up.
import { boardGeometry, rectMmYUp, num } from './geometry.js';

export const EAGLE_LAYERS = { fcu: 1, bcu: 16, fmask: 29, bmask: 30, fsilk: 21, bsilk: 22 };

const LAYER_DEFS = [
  [1, 'Top', 4, 1, 'yes'], [16, 'Bottom', 1, 1, 'yes'], [17, 'Pads', 2, 1, 'yes'], [18, 'Vias', 2, 1, 'yes'],
  [19, 'Unrouted', 6, 1, 'yes'], [20, 'Dimension', 15, 1, 'yes'], [21, 'tPlace', 7, 1, 'yes'], [22, 'bPlace', 7, 1, 'yes'],
  [23, 'tOrigins', 15, 1, 'yes'], [24, 'bOrigins', 15, 1, 'yes'], [25, 'tNames', 7, 1, 'yes'], [26, 'bNames', 7, 1, 'yes'],
  [27, 'tValues', 7, 1, 'yes'], [28, 'bValues', 7, 1, 'yes'], [29, 'tStop', 7, 3, 'yes'], [30, 'bStop', 7, 6, 'yes'],
  [31, 'tCream', 7, 4, 'no'], [32, 'bCream', 7, 5, 'no'], [35, 'tGlue', 7, 4, 'no'], [36, 'bGlue', 7, 5, 'no'],
  [39, 'tKeepout', 4, 11, 'yes'], [40, 'bKeepout', 1, 11, 'yes'], [41, 'tRestrict', 4, 10, 'yes'], [42, 'bRestrict', 1, 10, 'yes'],
  [43, 'vRestrict', 2, 10, 'yes'], [44, 'Drills', 7, 1, 'no'], [45, 'Holes', 7, 1, 'no'], [46, 'Milling', 3, 1, 'no'],
  [47, 'Measures', 7, 1, 'no'], [48, 'Document', 7, 1, 'yes'], [49, 'Reference', 7, 1, 'yes'], [51, 'tDocu', 7, 1, 'yes'], [52, 'bDocu', 7, 1, 'yes'],
];

export function eagleBrd({ rects, layerIds, w, h, pitchMm, marginMm }) {
  const g = boardGeometry({ w, h, pitchMm, marginMm });
  const n = (v) => num(v, 6);
  const out = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!DOCTYPE eagle SYSTEM "eagle.dtd">',
    '<eagle version="7.6.0">',
    '<drawing>',
    '<settings>',
    '<setting alwaysvectorfont="no"/>',
    '<setting verticaltext="up"/>',
    '</settings>',
    '<grid distance="0.1" unitdist="mm" unit="mm" style="lines" multiple="1" display="no" altdistance="0.01" altunitdist="mm" altunit="mm"/>',
    '<layers>',
    ...LAYER_DEFS.map(([num_, name, color, fill, vis]) => `<layer number="${num_}" name="${name}" color="${color}" fill="${fill}" visible="${vis}" active="yes"/>`),
    '</layers>',
    '<board>',
    '<plain>',
  ];
  const W = n(g.widthMm), H = n(g.heightMm);
  for (const [x1, y1, x2, y2] of [[0, 0, W, 0], [W, 0, W, H], [W, H, 0, H], [0, H, 0, 0]]) {
    out.push(`<wire x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" width="0" layer="20"/>`);
  }
  layerIds.forEach((id, li) => {
    const layer = EAGLE_LAYERS[id];
    const r = rects[li];
    for (let i = 0; i < r.length; i += 4) {
      const [x0, y0, x1, y1] = rectMmYUp(g, r[i], r[i + 1], r[i + 2], r[i + 3]);
      out.push(`<rectangle x1="${n(x0)}" y1="${n(y0)}" x2="${n(x1)}" y2="${n(y1)}" layer="${layer}"/>`);
    }
  });
  out.push(
    '</plain>',
    '<libraries>', '</libraries>',
    '<attributes>', '</attributes>',
    '<variantdefs>', '</variantdefs>',
    '<classes>', '<class number="0" name="default" width="0" drill="0">', '</class>', '</classes>',
    '<designrules name="default">',
    '<param name="layerSetup" value="(1*16)"/>',
    '</designrules>',
    '<elements>', '</elements>',
    '<signals>', '</signals>',
    '</board>',
    '</drawing>',
    '</eagle>',
  );
  return out.join('\n') + '\n';
}
