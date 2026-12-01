# PCBArt

<p align="center"><a href="https://alongruss.github.io/PCBArt_Eagle/"><img src="assets/og-image.png" width="720" alt="A picture turned into a green, gold and white circuit board in PCBArt’s 3D preview"></a></p>

Turn a picture into a real circuit board you can order. Each brightness band of
the picture becomes a stack of PCB layers (copper, solder mask holes and
silkscreen ink on either side), so the finished board shows the picture.

It runs in your browser: no install, no upload, no build step. **Try it: https://alongruss.github.io/PCBArt_Eagle/**

## Using it

1. **Image**: open a picture (or paste or drop one), or start from the demo.
   Invert, dither and midtones adjust how its greys are read.
2. **Look**: pick a look such as *Gold on green* or *Backlit glow*. Under
   *Advanced: edit layers* you can choose exactly what the factory puts in each
   brightness band and set the manufacturing limits.
3. **Board & export**: set the width, detail, margin and thickness, then
   download the Gerber zip and upload it to a PCB maker (JLCPCB, PCBWay,
   OSH Park, Aisler and others). The app's *How to order this board* guide lists
   what to choose on the order form, and the zip's README.txt repeats it.

The 3D preview shows the board front-lit or backlit, with a choice of mask
colours and surface finishes. Mask colour and finish are **preview only**: the
files don't carry colour, so you choose them when you order. The preview is
drawn from the same rectangles that go into the export files.

## Exports

- **Gerber X2** (`.zip`): what PCB makers accept, with an order-notes README
- **KiCad** (`.kicad_pcb`, KiCad 8 format, opens in KiCad 8 and later), to merge the art into a real design
- **Eagle** (`.brd`): legacy, for Fusion Electronics (for KiCad use the KiCad file)
- **Layer PNGs**, with 2D and 3D previews

Background: the backlit look is the original 2016 idea, written up in
[PCB as an art medium (Hackaday, 2016)](https://hackaday.io/project/18381-pcb-art-medium/log/49266-pcb-as-an-art-medium).

## Run it locally

```sh
npm start        # http://127.0.0.1:5173  (zero-dependency static server)
npm test         # unit tests (node:test)
```

Any static file server works too. The page must be served over HTTP (not
opened as a `file://` URL) because it uses ES modules and a Web Worker.
three.js 0.170.0 is vendored in `vendor/three/`.

## How it works

```
image → gray (invert, gamma) → board grid (aspect kept)
      → tones (thresholds, optional Floyd–Steinberg dithering)
      → layer bitmaps via the tone table
      → minimum-feature cleanup → rectangles → exports + 3D preview
```

- **Tone table**: each row is a brightness band (darkest first) and the layers
  drawn for it. *Front-lit tones* suit a board seen in reflected light;
  *Backlit tones* use light shining through the board. "Sort by brightness"
  orders the rows using the preview's shading model for the current lighting,
  mask colour and finish.
- **Manufacturing limits**: optional per-layer-type minimum feature (copper,
  mask hole, ink) removes slivers and fills gaps that PCB makers would reject.
  "Remove ink that lands on mask holes" is on by default.
- **Board**: width, detail, margin and thickness are adjustable. A pixel is
  `(width − 2 × margin) / detail` mm.

See [docs/PLAN.md](docs/PLAN.md) for the design and a map from the original
sketch's issues to how this version handles them.

## Layout

```
index.html, styles.css   app shell
src/                     main.js (UI), settings.js, pipeline.js + worker.js, tones.js, preview3d.js
src/export/              gerber.js, kicad.js, eagle.js, zip.js, geometry.js
vendor/three/            three.js 0.170.0 (MIT)
test/                    unit tests
tools/serve.mjs          dev server
legacy/                  original Processing 3 sketch (2016) and its Windows builds
```

## License

GPL-3.0, see [LICENSE](LICENSE). Created by Alon Gruss. three.js is MIT-licensed (`vendor/three/LICENSE`).
