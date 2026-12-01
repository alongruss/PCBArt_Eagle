# PCBArt web port: plan

The goal: turn a raster image into a manufacturable 2-layer PCB, where each image
tone is a stack of PCB layers (copper, solder mask, silkscreen on both sides).
Runs in the browser, needs no install or build step, and exports formats that
fabs and current EDA tools accept.

## Pipeline

```
image ─► grayscale (+invert, gamma) ─► resample to board grid (aspect kept)
      ─► tone index map (N thresholds, optional Floyd–Steinberg to N levels)
      ─► 6 layer bitmaps via a tone → layer-stack lookup table
      ─► manufacturability cleanup (morphological open/close per layer)
      ─► rectangle decomposition (row runs merged vertically)
      ─► exporters (Gerber zip, KiCad, Eagle, PNG layers)
      └► rasterise rectangles back ─► 3D preview textures
```

The pipeline (`src/pipeline.js`) is pure functions on typed arrays and runs in a
Web Worker (`src/worker.js`), so the UI never blocks. Each run carries a
generation number and stale results are dropped.

The 3D preview is drawn from the **rectangles that get exported**, not from the
threshold images, so the preview always matches the files.

## Layers

| id      | KiCad     | Gerber     | Eagle | meaning of a drawn pixel |
|---------|-----------|------------|-------|--------------------------|
| `fcu`   | F.Cu      | .gtl       | 1     | top copper               |
| `bcu`   | B.Cu      | .gbl       | 16    | bottom copper            |
| `fmask` | F.Mask    | .gts       | 29    | top mask **opening**     |
| `bmask` | B.Mask    | .gbs       | 30    | bottom mask **opening**  |
| `fsilk` | F.SilkS   | .gto       | 21    | top silkscreen           |
| `bsilk` | B.SilkS   | .gbo       | 22    | bottom silkscreen        |
| outline | Edge.Cuts | .gm1       | 20    | board outline            |

## Tones

A tone table replaces the old bitwise formulas. Each row (darkest first) holds an
upper threshold and the set of layers drawn for pixels in that tone. Presets:

- **Front-lit** (reflective, how a board on a desk looks):
  mask on FR4 → mask over bottom copper → mask over top copper
  → exposed copper (finish) → bare FR4 → silkscreen.
- **Backlit** (the original 2016 "brightness = opacity" idea):
  top copper (opaque) → silk both sides → top silk → mask both sides
  → bottom mask open → both masks open (bare FR4, most light).

"Sort by brightness" orders rows using the same shading model as the
3D preview, for the current mask colour and lighting mode. "Equalize" sets
thresholds from histogram quantiles.

## Exports

- **Gerber RS-274X with X2 attributes, zipped**: copper, mask (negative
  polarity, as X2 specifies), silkscreen, profile, plus an empty Excellon drill
  file because some fab uploaders expect one. Each rectangle is a region
  (G36/G37). Y axis flipped (Gerber Y points up).
- **KiCad `.kicad_pcb`** (version 20240108, KiCad 8 syntax; KiCad 9 opens it):
  filled `gr_rect` primitives plus an `Edge.Cuts` outline. KiCad Y points down
  like images, so no flip.
- **Eagle `.brd`** (legacy; Fusion Electronics, KiCad and Altium import it):
  `rectangle` elements, Y flipped, plus a layer 20 Dimension outline.
- **Layer PNGs** (zip): one image per layer for inspection or other tools.

The zip writer is a small implementation (`src/export/zip.js`) that deflates entries with the
browser's CompressionStream, so there are no dependencies except three.js.

## 3D preview (three.js 0.170.0, vendored in vendor/three/)

- Board is a box of the chosen thickness. Top and bottom faces use
  `MeshPhysicalMaterial` with colour, roughness, metalness and bump data textures at
  the art's own resolution (one texel per pixel, filled from a 64-entry lookup table).
  The bottom texture is mirrored so the back looks right when flipped.
- Front-lit mode shades mask colour over FR4 or copper, the surface finish
  (HASL / ENIG), and bare FR4. Bottom copper and silk show faintly through FR4.
  Ink over mask holes is removed when "Remove ink that lands on mask holes" is on (default).
- Backlit mode computes light transmission per pixel (copper opaque; mask and
  silk attenuate) and renders it as emission from behind.
- The 3D module loads lazily; without WebGL the rest of the app still works.
- Controls: orbit / zoom (two fingers on touch screens), flip, light angle, mask colour (green, black, matte
  black, white, blue, red, purple, yellow), finish, mode.

## Fix map (old issue → how the port handles it)

| Old issue | Port |
|---|---|
| Bitwise compose didn't match the published tone table | Explicit, editable tone → layer table |
| Board exported upside down (no Y flip) | Gerber/Eagle flip Y; KiCad is Y-down already; tested |
| No board outline | Outline on Edge.Cuts / profile / layer 20 |
| Quadtree "threads" ran synchronously on UI thread | Pipeline in a Web Worker |
| `rect_array` never cleared; O(n²) `append` | Rectangles rebuilt from scratch each run into flat typed arrays |
| Export used stale quadtree after slider changes | Export always uses the latest pipeline result; preview built from the same rects |
| Mixed quadtree leaves always filled (edges dilated, ~0.55 mm resolution) | Exact pixel decomposition; feature size set by explicit min-feature cleanup |
| Preview accumulators never reset (colour smear); silk ignored | Per-pixel physical shading of all 6 layers in 3D |
| Progress bar integer division, never finishes | Status bar shows real timings and counts |
| New sliders created on every image load | UI built once; tone rows re-rendered from state |
| Dithering disabled and indexes out of row at x = 0 | Bounds-correct multi-level Floyd–Steinberg |
| Images squashed to 500×500; fixed 70 mm | Aspect ratio kept; board width and grid resolution configurable |
| Windows-only paths; fixed `positions.brd`; no date | Browser download, name = image name + date-time stamp |
| `.jpeg`/`.gif`/`.webp` rejected; misleading messages | Any browser-decodable image; drag-drop, paste, file picker; clear errors |
| Leftover debug overlay | Removed |
| No minimum-feature handling | Per-layer min feature (copper / mask / silk) with warnings |
| Sketch folder/name mismatch, unused Arial font, inconsistent versions | Legacy sketch moved to `legacy/PCBArt_Eagle/` with matching main file; font removed; single version constant |
| Eagle discontinued (June 2026) | Gerber and KiCad are the primary formats; `.brd` kept as legacy |

## Layout

```
index.html          app shell (import map for three.js)
styles.css
src/main.js         state, UI wiring, worker client
src/pipeline.js     pure image → layers → rects functions
src/worker.js       runs the pipeline off the main thread
src/tones.js        layer definitions, tone presets, shading model
src/preview3d.js    three.js scene and texture baking
src/export/*.js     gerber, kicad, eagle, zip, png
test/*.test.mjs     node:test unit tests
tools/serve.mjs     zero-dependency static dev server
legacy/             original Processing sketch (2016)
```

## Out of scope for now

SVG/vector input, merging art into an existing functional board, Gerber job
files, ODB++/IPC-2581.
