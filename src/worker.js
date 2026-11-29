// Runs the pipeline off the main thread. Messages: { gen, rgba, w, h, params }.
import { runPipeline } from './pipeline.js';

self.onmessage = (e) => {
  const { gen, rgba, w, h, params } = e.data;
  try {
    const r = runPipeline(rgba, w, h, params);
    const transfer = [r.gray.buffer, r.tones.buffer, ...r.raster.map((a) => a.buffer), ...r.rects.map((a) => a.buffer)];
    self.postMessage({ gen, ok: true, w, h, ...r }, transfer);
  } catch (err) {
    self.postMessage({ gen, ok: false, error: String((err && err.stack) || err) });
  }
};
