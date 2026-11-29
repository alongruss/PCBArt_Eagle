# PCBArt

Turn an image into a manufacturable 2-layer PCB. Each brightness band of the
image becomes a stack of PCB layers (copper, solder mask openings and
silkscreen on either side), so the finished board shows the picture.

It runs in the browser: no install and no build step. **Try it: https://alongruss.github.io/PCBArt_Eagle/**

It exports:

- **Gerber X2** (`.zip`): what every PCB fab accepts (JLCPCB, PCBWay, OSH Park, Seeed…)
- **KiCad** (`.kicad_pcb`, KiCad 8 format, opens in KiCad 8 and later), to merge the art into a real design
- **Eagle** (`.brd`): legacy, for Fusion Electronics or for importing into KiCad or Altium
- **Layer PNGs**, with 2D and 3D previews

A three.js 3D preview shows the board front-lit or backlit, with a choice of
mask colours and surface finishes. The preview is drawn from the same
rectangles that go into the export files.

Background: [PCB as an art medium (Hackaday, 2016)](https://hackaday.io/project/18381-pcb-art-medium/log/49266-pcb-as-an-art-medium).

## Run it

```sh
npm start        # http://localhost:5173  (zero-dependency static server)
npm test         # unit tests (node:test)
```

Any static file server works too. The page must be served over HTTP (not
opened as a `file://` URL) because it uses ES modules and a Web Worker. three.js
loads from jsDelivr (pinned to 0.170.0).

## How it works

```
image → gray (invert, gamma) → board grid (aspect kept)
      → tones (thresholds, optional Floyd–Steinberg)
      → layer bitmaps via the tone table
      → minimum-feature cleanup → rectangles → exports + 3D preview
```

- **Tone table**: each row is a brightness band (darkest first) and the layers
  drawn for it. There are two presets. *Front-lit* is for a board viewed in
  reflected light. *Backlit* is the original "brightness = opacity" idea, with
  light shining through the FR4. "Sort by brightness" orders the rows using the
  preview's shading model for the current mask colour.
- **Manufacturing**: optional per-layer minimum feature (copper, mask, silk)
  removes slivers and fills gaps that fabs would reject. Silkscreen over mask
  openings is clipped, as fabs do.
- **Board**: width, grid resolution, margin and thickness are adjustable. A pixel
  is `(width − 2·margin) / grid` mm.

See [docs/PLAN.md](docs/PLAN.md) for the design and a map from the original
sketch's issues to how this version handles them.

## Layout

```
index.html, styles.css   app shell
src/                     main.js (UI), pipeline.js + worker.js, tones.js, preview3d.js
src/export/              gerber.js, kicad.js, eagle.js, zip.js, geometry.js
test/                    unit tests
tools/serve.mjs          dev server
legacy/                  original Processing 3 sketch (2016) and its Windows builds
```

## License

GPL-3.0, see [LICENSE](LICENSE). Created by Alon Gruss.
