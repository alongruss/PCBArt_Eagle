// three.js board preview. Textures are built from the rasterised export
// rectangles, so the preview shows exactly what the files describe.
//
// Each face uses three data textures at the art's own resolution (one texel per
// art pixel, nearest-filtered so pixels stay crisp): colour, data (R height,
// G roughness, B metalness) and emissive. They are filled straight from a
// 64-entry lookup table (one entry per layer combination), so a change costs a
// few milliseconds instead of a full canvas bake.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { shadeFace, transmission, transmittedTint, H_MAX } from './tones.js';

const EDGE_COLOR = '#bfae7c';
const FLIP_MS = 600;

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

const lutCache = new Map();
function lutFor(side, view) {
  const key = `${side}|${view.mask}|${view.finish}`;
  if (lutCache.has(key)) return lutCache.get(key);
  const color = new Uint8Array(64 * 3), data = new Uint8Array(64 * 3), emis = new Uint8Array(64 * 3);
  for (let b = 0; b < 64; b++) {
    const s = shadeFace(b, side, view.mask, view.finish);
    color.set(s.color.map(Math.round), b * 3);
    data.set([Math.round((s.height / H_MAX) * 255), Math.round(s.rough * 255), Math.round(s.metal * 255)], b * 3);
    // Scale the glow in linear light, then store it sRGB-encoded (the emissive map is sRGB).
    const t = Math.min(1, transmission(b, view.mask) * 1.8);
    const tint = transmittedTint(b, view.mask);
    emis.set(tint.map((v) => Math.round(toSrgb(toLinear(v / 255) * t) * 255)), b * 3);
  }
  const lut = { color, data, emis };
  lutCache.set(key, lut);
  return lut;
}

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {HTMLElement} container
 * @param {{ topInset?: () => number }} [opts] topInset: pixels at the top of the viewer covered by an overlay
 */
export function createPreview(container, opts = {}) {
  const topInset = opts.topInset || (() => 0);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  const canvas = renderer.domElement;
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#050606');
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomScene = new RoomEnvironment();
  let envTarget = null;
  function buildEnvironment() {
    envTarget?.dispose();
    envTarget = pmrem.fromScene(roomScene, 0.04);
    scene.environment = envTarget.texture;
  }
  buildEnvironment();

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 5000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !reduceMotion();
  controls.dampingFactor = 0.08;
  // Keep the board readable: no edge-on or underside views (Flip shows the back).
  controls.minPolarAngle = Math.PI * 0.2;
  controls.maxPolarAngle = Math.PI * 0.8;
  controls.minAzimuthAngle = -Math.PI * 0.4;
  controls.maxAzimuthAngle = Math.PI * 0.4;
  // Touch: one finger scrolls the page, two fingers turn and zoom the board.
  controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  canvas.style.touchAction = 'pan-y';

  const hemi = new THREE.HemisphereLight('#ffffff', '#40444c', 0.35);
  const key = new THREE.DirectionalLight('#fff6e8', 2.4);
  scene.add(hemi, key, key.target);

  const group = new THREE.Group();
  scene.add(group);
  const edgeMat = new THREE.MeshStandardMaterial({ color: EDGE_COLOR, roughness: 0.85 });
  const faceMat = () => new THREE.MeshPhysicalMaterial({ roughness: 1, metalness: 1, clearcoat: 0, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0, bumpScale: 1.2 });
  const faces = { top: { mat: faceMat(), tex: null }, bottom: { mat: faceMat(), tex: null } };
  let mesh = null;
  let size = { w: 0, h: 0, t: 0 };
  let src = null;
  let layout = null; // { tw, th, pad, w, h }
  let view = { mode: 'front', mask: 'green', finish: 'enig', light: 40 };
  let flipped = false, flipAnim = null;

  // ------------------------------------------------------------- rendering on demand
  let raf = 0, lost = false;
  function requestRender() { if (!raf && !lost) raf = requestAnimationFrame(tick); }
  function tick(t) {
    raf = 0;
    let again = false;
    if (flipAnim) {
      const k = Math.min(1, (t - flipAnim.t0) / FLIP_MS);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      group.rotation.y = flipAnim.from + (flipAnim.to - flipAnim.from) * e;
      if (k >= 1) flipAnim = null; else again = true;
    }
    if (controls.update()) again = true; // still damping
    renderer.render(scene, camera);
    if (again) requestRender();
  }

  // ------------------------------------------------------------- geometry and textures
  function setGeometry(wMm, hMm, tMm) {
    if (mesh && size.w === wMm && size.h === hMm && size.t === tMm) return false;
    if (mesh) { group.remove(mesh); mesh.geometry.dispose(); }
    mesh = new THREE.Mesh(new THREE.BoxGeometry(wMm, hMm, tMm), [edgeMat, edgeMat, edgeMat, edgeMat, faces.top.mat, faces.bottom.mat]);
    group.add(mesh);
    size = { w: wMm, h: hMm, t: tMm };
    return true;
  }

  function makeTexture(arr, tw, th, colorSpace) {
    const tex = new THREE.DataTexture(arr, tw, th, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.colorSpace = colorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  /** (Re)allocate per-face textures when the art size or margin changes. */
  function ensureLayout(next) {
    const { w, h, geom } = next;
    const pad = Math.max(0, Math.ceil(geom.margin / geom.pitch - 1e-9));
    if (layout && layout.w === w && layout.h === h && layout.pad === pad) return;
    const tw = w + 2 * pad, th = h + 2 * pad;
    for (const face of Object.values(faces)) {
      if (face.tex) for (const t of Object.values(face.tex)) t.dispose();
      const make = () => new Uint8Array(tw * th * 4).fill(255);
      face.tex = {
        color: makeTexture(make(), tw, th, THREE.SRGBColorSpace),
        data: makeTexture(make(), tw, th, THREE.NoColorSpace),
        emis: makeTexture(make(), tw, th, THREE.SRGBColorSpace),
      };
      const m = face.mat;
      m.map = face.tex.color;
      m.bumpMap = m.roughnessMap = m.metalnessMap = face.tex.data; // R height, G roughness, B metalness
      m.emissiveMap = face.tex.emis;
      m.needsUpdate = true;
    }
    layout = { w, h, pad, tw, th };
  }

  /** Map the padded texture onto the board exactly: texel (pad, pad) starts where the art starts. */
  function applyUvTransform(geom) {
    const { tw, th, pad } = layout;
    const extra = pad * geom.pitch - geom.margin; // texture overhang beyond the board edge, per side
    const rx = geom.widthMm / (tw * geom.pitch), ry = geom.heightMm / (th * geom.pitch);
    const ox = extra / (tw * geom.pitch), oy = extra / (th * geom.pitch);
    for (const face of Object.values(faces)) {
      for (const t of Object.values(face.tex)) { t.repeat.set(rx, ry); t.offset.set(ox, oy); }
    }
  }

  /** Fill one face's textures from the lookup table. Texture row 0 is the bottom of the board. */
  function fillFace(side) {
    const { bits, w, h } = src;
    const { tw, th, pad } = layout;
    const lut = lutFor(side, view);
    const { color, data, emis } = faces[side].tex;
    const C = color.image.data, D = data.image.data, E = emis.image.data;
    const mirror = side === 'bottom';
    for (let ty = 0; ty < th; ty++) {
      const py = th - 1 - ty - pad; // art row shown at this texture row
      const rowOk = py >= 0 && py < h;
      const rowBase = py * w;
      for (let tx = 0; tx < tw; tx++) {
        const px = (mirror ? tw - 1 - tx : tx) - pad;
        const b = rowOk && px >= 0 && px < w ? bits[rowBase + px] : 0;
        const o = (ty * tw + tx) * 4, l = b * 3;
        C[o] = lut.color[l]; C[o + 1] = lut.color[l + 1]; C[o + 2] = lut.color[l + 2];
        D[o] = lut.data[l]; D[o + 1] = lut.data[l + 1]; D[o + 2] = lut.data[l + 2];
        E[o] = lut.emis[l]; E[o + 1] = lut.emis[l + 1]; E[o + 2] = lut.emis[l + 2];
      }
    }
    color.needsUpdate = data.needsUpdate = emis.needsUpdate = true;
  }

  function rebake() {
    if (!src) return;
    ensureLayout(src);
    applyUvTransform(src.geom);
    fillFace('top');
    fillFace('bottom');
    requestRender();
  }

  function applyLighting() {
    const backlit = view.mode === 'backlit';
    const el = THREE.MathUtils.degToRad(view.light);
    const az = THREE.MathUtils.degToRad(135);
    const d = Math.max(size.w, size.h, 10) * 2;
    key.position.set(Math.cos(el) * Math.cos(az) * d, Math.cos(el) * Math.sin(az) * d, Math.sin(el) * d);
    key.intensity = backlit ? 0.12 : 2.4;
    hemi.intensity = backlit ? 0.02 : 0.35;
    scene.environmentIntensity = backlit ? 0.04 : 1.0;
    for (const face of Object.values(faces)) face.mat.emissiveIntensity = backlit ? 1.6 : 0;
    requestRender();
  }

  // ------------------------------------------------------------- camera
  let userMoved = false;
  let viewport = { w: 1, h: 1 };
  function applyViewOffset() {
    const inset = Math.min(Math.max(0, topInset()), viewport.h * 0.4);
    // Shift the picture down by half the covered strip so the board centres in the visible area.
    if (inset > 0) camera.setViewOffset(viewport.w, viewport.h, 0, -inset / 2, viewport.w, viewport.h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    return inset;
  }
  function resetCamera() {
    const inset = applyViewOffset();
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const w = Math.max(size.w, 10), h = Math.max(size.h, 10);
    const visible = (viewport.h - inset) / viewport.h; // share of the height not under the overlay
    const dist = Math.max((h / 2) / (tan * visible), (w / 2) / (tan * camera.aspect)) * 1.25 + size.t;
    camera.position.set(-w * 0.12, -h * 0.25, dist);
    controls.target.set(0, 0, 0);
    camera.near = dist / 100; camera.far = dist * 20;
    controls.minDistance = dist * 0.15;
    controls.maxDistance = dist * 3;
    camera.updateProjectionMatrix();
    controls.update();
    userMoved = false;
    requestRender();
  }

  function resize() {
    const r = container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    viewport = { w, h };
    camera.aspect = w / h;
    applyViewOffset();
    if (mesh && !userMoved) resetCamera();
    requestRender();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  controls.addEventListener('change', requestRender);
  controls.addEventListener('start', () => { userMoved = true; requestRender(); });

  // Keyboard: the canvas is focusable; arrows turn the board, + and − zoom, 0 resets.
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D view of the board. Arrow keys turn it, plus and minus zoom, 0 resets the view.');
  canvas.addEventListener('keydown', (e) => {
    const step = Math.PI / 24;
    const act = {
      ArrowLeft: () => controls._rotateLeft(-step), ArrowRight: () => controls._rotateLeft(step),
      ArrowUp: () => controls._rotateUp(-step), ArrowDown: () => controls._rotateUp(step),
      '+': () => controls._dollyIn(1.15), '=': () => controls._dollyIn(1.15),
      '-': () => controls._dollyOut(1.15), _: () => controls._dollyOut(1.15),
      0: () => resetCamera(),
    }[e.key];
    if (!act || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (e.key !== '0') userMoved = true;
    act();
    controls.update();
    requestRender();
  });

  // ------------------------------------------------------------- context loss
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    container.dispatchEvent(new CustomEvent('preview-lost'));
  });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    buildEnvironment();
    for (const face of Object.values(faces)) if (face.tex) for (const t of Object.values(face.tex)) t.needsUpdate = true;
    container.dispatchEvent(new CustomEvent('preview-restored'));
    requestRender();
  });

  return {
    /** next: { bits (Uint8Array, combined layer bits per art px), w, h, geom, thicknessMm } */
    update(next) {
      src = next;
      const first = !mesh;
      const changed = setGeometry(next.geom.widthMm, next.geom.heightMm, next.thicknessMm);
      rebake();
      applyLighting();
      if (first || changed) resetCamera();
    },
    setView(next) {
      const needBake = next.mask !== view.mask || next.finish !== view.finish;
      view = { ...view, ...next };
      if (needBake) rebake();
      applyLighting();
    },
    flip() {
      flipped = !flipped;
      const to = flipped ? Math.PI : 0;
      if (reduceMotion()) { group.rotation.y = to; flipAnim = null; }
      else flipAnim = { t0: performance.now(), from: group.rotation.y, to };
      requestRender();
      return flipped ? 'bottom' : 'top';
    },
    resetCamera,
    /** Re-fit the camera, e.g. after the overlay above the canvas changes height. */
    refit() { applyViewOffset(); if (!userMoved) resetCamera(); else requestRender(); },
    screenshot() { renderer.render(scene, camera); return canvas.toDataURL('image/png'); },
    dispose() {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      if (mesh) mesh.geometry.dispose();
      for (const face of Object.values(faces)) {
        if (face.tex) for (const t of Object.values(face.tex)) t.dispose();
        face.mat.dispose();
      }
      edgeMat.dispose();
      envTarget?.dispose();
      pmrem.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}
