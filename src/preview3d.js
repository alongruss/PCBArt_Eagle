// three.js board preview. Textures are baked from the rasterised export
// rectangles, so the preview shows exactly what the files describe.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { shadeFace, transmission, transmittedTint, H_MAX } from './tones.js';

const EDGE_COLOR = '#bfae7c';
const MAX_TEX = 4096;

function lutFor(side, view) {
  const color = new Uint8Array(64 * 3), data = new Uint8Array(64 * 3), emis = new Uint8Array(64 * 3);
  for (let b = 0; b < 64; b++) {
    const s = shadeFace(b, side, view.mask, view.finish);
    color.set(s.color.map(Math.round), b * 3);
    data.set([Math.round((s.height / H_MAX) * 255), Math.round(s.rough * 255), Math.round(s.metal * 255)], b * 3);
    const t = Math.min(1, transmission(b, view.mask) * 1.8);
    const tint = transmittedTint(b, view.mask);
    emis.set(tint.map((v) => Math.round(v * t)), b * 3);
  }
  return { color, data, emis };
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/**
 * Bake colour, data (R height, G roughness, B metalness) and emissive canvases
 * for one face. The bottom face is mirrored horizontally so that it reads
 * correctly when the board is turned over.
 */
function bakeFace(side, src, view) {
  const { bits, w, h, geom } = src;
  const lut = lutFor(side, view);
  const scale = Math.max(1, Math.min(4, Math.floor(3000 / Math.max(w, h))));
  const texMm = geom.pitch / scale;
  let tw = Math.max(1, Math.round(geom.widthMm / texMm));
  let th = Math.max(1, Math.round(geom.heightMm / texMm));
  const shrink = Math.max(1, Math.max(tw, th) / MAX_TEX);
  tw = Math.round(tw / shrink); th = Math.round(th / shrink);

  const cc = makeCanvas(tw, th), dc = makeCanvas(tw, th), ec = makeCanvas(tw, th);
  const ci = cc.getContext('2d').createImageData(tw, th);
  const di = dc.getContext('2d').createImageData(tw, th);
  const ei = ec.getContext('2d').createImageData(tw, th);
  const mirror = side === 'bottom';

  const colPx = new Int32Array(tw);
  for (let tx = 0; tx < tw; tx++) {
    const xMm = ((tx + 0.5) / tw) * geom.widthMm;
    const px = Math.floor((xMm - geom.margin) / geom.pitch);
    colPx[mirror ? tw - 1 - tx : tx] = px >= 0 && px < w ? px : -1;
  }
  for (let ty = 0; ty < th; ty++) {
    const yMm = ((ty + 0.5) / th) * geom.heightMm;
    const py = Math.floor((yMm - geom.margin) / geom.pitch);
    const rowOk = py >= 0 && py < h;
    for (let tx = 0; tx < tw; tx++) {
      const px = colPx[tx];
      const b = rowOk && px >= 0 ? bits[py * w + px] : 0;
      const o = (ty * tw + tx) * 4, l = b * 3;
      ci.data[o] = lut.color[l]; ci.data[o + 1] = lut.color[l + 1]; ci.data[o + 2] = lut.color[l + 2]; ci.data[o + 3] = 255;
      di.data[o] = lut.data[l]; di.data[o + 1] = lut.data[l + 1]; di.data[o + 2] = lut.data[l + 2]; di.data[o + 3] = 255;
      ei.data[o] = lut.emis[l]; ei.data[o + 1] = lut.emis[l + 1]; ei.data[o + 2] = lut.emis[l + 2]; ei.data[o + 3] = 255;
    }
  }
  cc.getContext('2d').putImageData(ci, 0, 0);
  dc.getContext('2d').putImageData(di, 0, 0);
  ec.getContext('2d').putImageData(ei, 0, 0);
  return { color: cc, data: dc, emissive: ec };
}

export function createPreview(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#17191d');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  const hemi = new THREE.HemisphereLight('#ffffff', '#40444c', 0.35);
  const key = new THREE.DirectionalLight('#fff6e8', 2.4);
  scene.add(hemi, key, key.target);

  const group = new THREE.Group();
  scene.add(group);
  const edgeMat = new THREE.MeshStandardMaterial({ color: EDGE_COLOR, roughness: 0.85 });
  const faceMat = () => new THREE.MeshPhysicalMaterial({ roughness: 1, metalness: 1, clearcoat: 0, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0 });
  const topMat = faceMat(), botMat = faceMat();
  let mesh = null;
  let size = { w: 0, h: 0, t: 0 };
  let src = null;
  let view = { mode: 'front', mask: 'green', finish: 'enig', light: 40 };
  let flipped = false, flipAnim = null;
  let dirty = true;

  function setGeometry(wMm, hMm, tMm) {
    if (mesh && size.w === wMm && size.h === hMm && size.t === tMm) return false;
    if (mesh) { group.remove(mesh); mesh.geometry.dispose(); }
    mesh = new THREE.Mesh(new THREE.BoxGeometry(wMm, hMm, tMm), [edgeMat, edgeMat, edgeMat, edgeMat, topMat, botMat]);
    group.add(mesh);
    size = { w: wMm, h: hMm, t: tMm };
    return true;
  }

  function applyTextures(mat, baked) {
    for (const k of ['map', 'bumpMap', 'emissiveMap']) if (mat[k]) mat[k].dispose();
    const aniso = renderer.capabilities.getMaxAnisotropy();
    const color = new THREE.CanvasTexture(baked.color);
    color.colorSpace = THREE.SRGBColorSpace;
    const data = new THREE.CanvasTexture(baked.data);
    data.colorSpace = THREE.NoColorSpace;
    const emis = new THREE.CanvasTexture(baked.emissive);
    emis.colorSpace = THREE.SRGBColorSpace;
    for (const t of [color, data, emis]) t.anisotropy = aniso;
    mat.map = color;
    mat.bumpMap = data;       // R channel: height
    mat.roughnessMap = data;  // G channel
    mat.metalnessMap = data;  // B channel
    mat.emissiveMap = emis;
    mat.bumpScale = 1.2;
    mat.needsUpdate = true;
  }

  function applyLighting() {
    const backlit = view.mode === 'backlit';
    const el = THREE.MathUtils.degToRad(view.light);
    const az = THREE.MathUtils.degToRad(135);
    const d = Math.max(size.w, size.h, 10) * 2;
    key.position.set(Math.cos(el) * Math.cos(az) * d, Math.cos(el) * Math.sin(az) * d, Math.sin(el) * d);
    key.intensity = backlit ? 0.12 : 2.4;
    hemi.intensity = backlit ? 0.02 : 0.35;
    scene.environmentIntensity = backlit ? 0.04 : 0.75;
    for (const m of [topMat, botMat]) m.emissiveIntensity = backlit ? 1.6 : 0;
    dirty = true;
  }

  function rebake() {
    if (!src) return;
    applyTextures(topMat, bakeFace('top', src, view));
    applyTextures(botMat, bakeFace('bottom', src, view));
    dirty = true;
  }

  let userMoved = false;
  function resetCamera() {
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const w = Math.max(size.w, 10), h = Math.max(size.h, 10);
    const dist = Math.max((h / 2) / tan, (w / 2) / (tan * camera.aspect)) * 1.25 + size.t;
    camera.position.set(-w * 0.12, -h * 0.25, dist);
    controls.target.set(0, 0, 0);
    camera.near = dist / 100; camera.far = dist * 20;
    camera.updateProjectionMatrix();
    controls.update();
    userMoved = false;
    dirty = true;
  }

  function resize() {
    const r = container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (mesh && !userMoved) resetCamera();
    dirty = true;
  }
  new ResizeObserver(resize).observe(container);
  resize();

  controls.addEventListener('change', () => { dirty = true; });
  controls.addEventListener('start', () => { userMoved = true; });
  let raf = 0;
  function tick(t) {
    raf = requestAnimationFrame(tick);
    if (flipAnim) {
      const k = Math.min(1, (t - flipAnim.t0) / 600);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      group.rotation.y = flipAnim.from + (flipAnim.to - flipAnim.from) * e;
      dirty = true;
      if (k >= 1) flipAnim = null;
    }
    const moving = controls.update();
    if (dirty || moving) { renderer.render(scene, camera); dirty = false; }
  }
  raf = requestAnimationFrame(tick);

  return {
    /** src: { bits (Uint8Array, combined layer bits per art px), w, h, geom, thicknessMm } */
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
      const from = group.rotation.y;
      flipped = !flipped;
      flipAnim = { t0: performance.now(), from, to: flipped ? Math.PI : 0 };
      return flipped ? 'bottom' : 'top';
    },
    resetCamera,
    screenshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    dispose() { cancelAnimationFrame(raf); renderer.dispose(); },
  };
}
