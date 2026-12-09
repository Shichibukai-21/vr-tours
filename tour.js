// VR tour viewer — one viewer for every project. Project data lives in projects/<id>/.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';

const qs = new URLSearchParams(location.search);
const PID = qs.get('p') || 'karbalaa-gf';
const BASE = `projects/${PID}/`;
const IS_QUEST = /OculusBrowser|Quest/i.test(navigator.userAgent);
const PRESET = qs.get('q') || (IS_QUEST ? 'quest' : 'pc');
const EYE = 1.6, SPEED = 1.1, SNAP = Math.PI / 6;
// Panoramas are rendered with their centre facing Blender +Y (= three -Z).
const PANO_ROT = Math.PI / 2;   // verified: Reception pano lines up with the model

const $ = (id) => document.getElementById(id);
// report problems back to the local server (tour-client.log) so they can be read without the headset off
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const report = (msg) => { if (!LOCAL) return; try { navigator.sendBeacon ? navigator.sendBeacon('log', String(msg)) : fetch('log', { method: 'POST', body: String(msg) }); } catch (_) {} };
addEventListener('error', (e) => report('ERROR ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
addEventListener('unhandledrejection', (e) => report('REJECT ' + (e.reason && (e.reason.stack || e.reason.message || e.reason))));
report('page open ' + navigator.userAgent);
const setMsg = (m, p) => { $('lmsg').textContent = m; if (p != null) $('lbar').style.width = Math.round(p * 100) + '%'; };

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, PRESET === 'pc' ? 2 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
if (PRESET === 'quest') renderer.xr.setFoveation(1);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const BG = new THREE.Color(0x2a2724);
scene.background = BG;
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const hemi = new THREE.HemisphereLight(0xfff3e2, 0x5a4a3a, 0.9);
scene.add(hemi);

const rig = new THREE.Group(); scene.add(rig);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 300);
camera.position.set(0, EYE, 0);
rig.add(camera);
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// ---------- data ----------
const getJSON = (u) => fetch(BASE + u).then((r) => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
let project, spots, walk, model;

function walkable(x, z) {
  if (!walk) return true;
  const i = Math.floor((x - walk.x0) / walk.cell), j = Math.floor((-z - walk.y0) / walk.cell);
  if (i < 0 || j < 0 || i >= walk.w || j >= walk.h) return false;
  return walk.grid.charCodeAt(j * walk.w + i) === 49;
}
const toWorld = (s) => new THREE.Vector3(s.x, 0, -s.y);

// ---------- bubbles ----------
const bubbles = [];
function bubbleTexture(label, kind) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  const cx = 256, cy = 190, r = 120;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = kind === 'pano' ? 'rgba(201,164,92,0.92)' : 'rgba(20,18,15,0.72)'; g.fill();
  g.lineWidth = 14; g.strokeStyle = kind === 'pano' ? '#fff' : '#c9a45c'; g.stroke();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '700 76px Segoe UI, sans-serif';
  g.fillText(kind === 'pano' ? '360°' : '➜', cx, cy + 4);
  g.font = '600 54px Segoe UI, sans-serif';
  const w = g.measureText(label).width + 50;
  g.fillStyle = 'rgba(0,0,0,0.65)'; g.beginPath(); g.roundRect(cx - w / 2, 350, w, 84, 42); g.fill();
  g.fillStyle = '#fff'; g.fillText(label, cx, 394);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function makeBubble(spot, kind) {
  const mat = new THREE.SpriteMaterial({ map: bubbleTexture(kind === 'pano' ? spot.name : spot.name, kind), depthTest: false, transparent: true });
  const s = new THREE.Sprite(mat);
  s.renderOrder = 10;
  const p = toWorld(spot);
  s.position.set(p.x, kind === 'pano' ? 1.05 : 2.05, p.z);
  s.userData = { spot, kind, base: kind === 'pano' ? 0.45 : 0.6 };
  s.scale.setScalar(s.userData.base);
  scene.add(s); bubbles.push(s);
}

// ---------- movement helpers ----------
const headPos = new THREE.Vector3(), tmpV = new THREE.Vector3();
function getHead(out) { (renderer.xr.isPresenting ? renderer.xr.getCamera() : camera).getWorldPosition(out); return out; }
function tryMove(dx, dz) {
  getHead(headPos);
  const x = headPos.x, z = headPos.z;
  if (walkable(x + dx, z + dz)) { rig.position.x += dx; rig.position.z += dz; return; }
  if (walkable(x + dx, z)) { rig.position.x += dx; return; }
  if (walkable(x, z + dz)) { rig.position.z += dz; }
}
function teleportTo(spot) {
  const p = toWorld(spot);
  getHead(headPos);
  rig.position.x += p.x - headPos.x; rig.position.z += p.z - headPos.z;
}
function snapTurn(a) {
  getHead(headPos);
  rig.rotation.y += a;
  rig.updateMatrixWorld(true);
  getHead(tmpV);
  rig.position.x += headPos.x - tmpV.x; rig.position.z += headPos.z - tmpV.z;
}

// ---------- panorama mode ----------
let panoOn = false; const panoCache = {};
const exitSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: (() => {
  const c = document.createElement('canvas'); c.width = 512; c.height = 160; const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,0.7)'; g.beginPath(); g.roundRect(8, 8, 496, 144, 72); g.fill();
  g.strokeStyle = '#c9a45c'; g.lineWidth = 8; g.stroke();
  g.fillStyle = '#fff'; g.font = '600 56px Segoe UI'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('✕  Back to walking', 256, 82);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })(), depthTest: false }));
exitSprite.scale.set(0.6, 0.19, 1); exitSprite.renderOrder = 11; exitSprite.visible = false; exitSprite.userData = { kind: 'exit', base: 0 };
scene.add(exitSprite);

function openPano(spot) {
  const file = 'pano/' + spot.name.toLowerCase().replace(/ /g, '-') + '.jpg';
  const show = (tex) => {
    teleportTo(spot);
    scene.background = tex; scene.backgroundRotation.set(0, PANO_ROT, 0);
    scene.backgroundIntensity = 1;
    if (model) model.visible = false;
    bubbles.forEach((b) => (b.visible = false));
    panoOn = true; $('exitpano').hidden = false;
    if (renderer.xr.isPresenting) {
      const cam = renderer.xr.getCamera(); cam.getWorldPosition(headPos);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new THREE.Quaternion())); fwd.y = 0; fwd.normalize();
      exitSprite.position.copy(headPos).addScaledVector(fwd, 1.4); exitSprite.position.y = headPos.y - 0.55;
      exitSprite.visible = true;
    }
  };
  if (panoCache[file]) return show(panoCache[file]);
  new THREE.TextureLoader().load(BASE + file, (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.mapping = THREE.EquirectangularReflectionMapping;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    panoCache[file] = t; show(t);
  }, undefined, () => alert('Panorama not found: ' + file));
}
function closePano() {
  scene.background = BG; if (model) model.visible = true;
  bubbles.forEach((b) => (b.visible = true));
  exitSprite.visible = false; panoOn = false; $('exitpano').hidden = true;
}
$('exitpano').onclick = closePano;

function activate(obj) {
  const d = obj.userData;
  if (d.kind === 'exit') return closePano();
  if (d.kind === 'pano') return openPano(d.spot);
  if (d.kind === 'zone') { if (panoOn) closePano(); teleportTo(d.spot); }
}

// ---------- picking ----------
const raycaster = new THREE.Raycaster();
function pick(origin, dir, cam) {
  raycaster.set(origin, dir); raycaster.camera = cam;
  const list = panoOn ? [exitSprite] : bubbles.filter((b) => b.visible);
  const hits = raycaster.intersectObjects(list, false);
  return hits.length ? hits[0].object : null;
}

// desktop: drag to look, click bubbles
let yaw = 0, pitch = 0, drag = null;
const el = renderer.domElement;
el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; el.setPointerCapture(e.pointerId); });
el.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.moved += Math.abs(dx) + Math.abs(dy);
  drag.x = e.clientX; drag.y = e.clientY;
  yaw += dx * 0.0035; pitch = THREE.MathUtils.clamp(pitch + dy * 0.0035, -1.4, 1.4);
});
el.addEventListener('pointerup', (e) => {
  if (drag && drag.moved < 6) {
    const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera); raycaster.camera = camera;
    const list = panoOn ? [] : bubbles.filter((b) => b.visible);
    const h = raycaster.intersectObjects(list, false);
    if (h.length) activate(h[0].object);
  }
  drag = null;
});
const keys = {};
addEventListener('keydown', (e) => { keys[e.code] = true; if (e.code === 'Escape' && panoOn) closePano(); });
addEventListener('keyup', (e) => { keys[e.code] = false; });

// ---------- XR controllers ----------
const ctrls = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xc9a45c, transparent: true, opacity: 0.8 }));
  line.scale.z = 8; c.add(line);
  c.addEventListener('selectstart', () => { const o = ctrlPick(c); if (o) activate(o); });
  rig.add(c);
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(new XRControllerModelFactory().createControllerModel(grip)); rig.add(grip);
  return c;
});
const ctrlQ = new THREE.Quaternion();
function ctrlPick(c) {
  c.getWorldPosition(tmpV); c.getWorldQuaternion(ctrlQ);
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(ctrlQ);
  return pick(tmpV.clone(), dir, renderer.xr.getCamera());
}
renderer.xr.addEventListener('sessionstart', () => {
  getHead(headPos); camera.position.set(0, 0, 0); camera.rotation.set(0, 0, 0);
  rig.rotation.y = yaw ? -yaw : rig.rotation.y; $('mode').textContent = 'VR · ' + PRESET;
});
renderer.xr.addEventListener('sessionend', () => { camera.position.set(0, EYE, 0); $('mode').textContent = PRESET; });

// ---------- loop ----------
const clock = new THREE.Clock();
let turnArmed = true, bArmed = true, fpsT = 0, fpsN = 0;
const fwd = new THREE.Vector3(), right = new THREE.Vector3(), q = new THREE.Quaternion();
let xrFrames = 0, stepErr = 0, xrT = 0;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (renderer.xr.isPresenting && xrFrames === 0) report('VR frame callback entered');
  try { step(dt); }
  catch (e) {
    if (stepErr++ < 3) report('STEP ERROR ' + (e.stack || e.message));
    try { renderer.render(scene, camera); } catch (e2) { if (stepErr < 6) report('RENDER ERROR ' + (e2.stack || e2.message)); }
  }
  if (renderer.xr.isPresenting) {
    xrFrames++; xrT += dt;
    if (xrFrames === 1) report('first VR frame drawn');
    if (xrT > 5) { report('VR fps ' + Math.round(xrFrames / xrT) + ' tris ' + renderer.info.render.triangles); xrFrames = 1; xrT = 0; }
  }
});
function step(dt) {
  let mx = 0, mz = 0;
  if (renderer.xr.isPresenting) {
    const session = renderer.xr.getSession();
    for (const src of session.inputSources) {
      const gp = src.gamepad; if (!gp) continue;
      const ax = gp.axes.length >= 4 ? [gp.axes[2], gp.axes[3]] : [gp.axes[0] || 0, gp.axes[1] || 0];
      if (src.handedness === 'left') { if (Math.hypot(ax[0], ax[1]) > 0.15) { mx += ax[0]; mz += ax[1]; } }
      if (src.handedness === 'right') {
        if (Math.abs(ax[0]) > 0.7 && turnArmed) { snapTurn(ax[0] > 0 ? -SNAP : SNAP); turnArmed = false; }
        if (Math.abs(ax[0]) < 0.3) turnArmed = true;
      }
      const b = gp.buttons[5];
      if (b && b.pressed && bArmed && panoOn) { closePano(); bArmed = false; }
      if (b && !b.pressed) bArmed = true;
    }
    renderer.xr.getCamera().getWorldQuaternion(q);
    // hover highlight
    for (const s of bubbles) s.scale.setScalar(s.userData.base);
    for (const c of ctrls) { const o = ctrlPick(c); if (o && o.userData.base) o.scale.setScalar(o.userData.base * 1.25); }
  } else {
    rig.rotation.y = -yaw; camera.rotation.set(-pitch, 0, 0, 'YXZ');
    mx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
    mz = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
    camera.getWorldQuaternion(q);
  }
  if (!panoOn && (mx || mz)) {
    fwd.set(0, 0, -1).applyQuaternion(q); fwd.y = 0; fwd.normalize();
    right.set(-fwd.z, 0, fwd.x);
    const len = Math.min(1, Math.hypot(mx, mz));
    const v = new THREE.Vector3().addScaledVector(right, mx).addScaledVector(fwd, -mz).normalize().multiplyScalar(SPEED * len * dt);
    tryMove(v.x, v.z);
  }
  // hide the zone bubble you're standing on, fade far ones a bit
  getHead(headPos);
  for (const s of bubbles) {
    const d = Math.hypot(s.position.x - headPos.x, s.position.z - headPos.z);
    if (!panoOn) s.visible = !(s.userData.kind === 'zone' && d < 1.5);
    s.material.opacity = THREE.MathUtils.clamp(1.15 - d / 30, 0.55, 1);
  }
  renderer.render(scene, camera);
  fpsN++; fpsT += dt; if (fpsT > 1) { $('mode').textContent = (renderer.xr.isPresenting ? 'VR · ' : '') + PRESET + ' · ' + Math.round(fpsN / fpsT) + ' fps'; fpsN = 0; fpsT = 0; }
}

// ---------- Enter VR button (shows what goes wrong instead of failing silently) ----------
function vrLog(msg, bad) {
  const el = $('vrlog'); el.hidden = false;
  el.textContent = msg; el.style.borderColor = bad ? '#d35454' : '#c9a45c';
  console.log('[VR]', msg); report('VR ' + msg);
}
async function makeVRButton() {
  const b = $('entervr');
  b.hidden = false;
  if (!navigator.xr) { b.textContent = 'VR not available in this browser'; b.disabled = true; vrLog('navigator.xr missing: use Chrome or Edge, and open the page as http://localhost:8080', true); return; }
  let ok = false;
  try { ok = await navigator.xr.isSessionSupported('immersive-vr'); } catch (e) { vrLog('isSessionSupported failed: ' + e.message, true); }
  if (!ok) { b.textContent = 'ENTER VR'; report('VR no headset detected at load'); }
  let session = null;
  b.onclick = async () => {
    if (session) { session.end(); return; }
    vrLog('Requesting VR session…');
    const tries = [
      { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] },
      { optionalFeatures: ['local-floor'] },
      {},
    ];
    let lastErr = null;
    for (const init of tries) {
      try { session = await navigator.xr.requestSession('immersive-vr', init); break; }
      catch (e) { lastErr = e; }
    }
    if (!session) { vrLog('Headset refused the session: ' + (lastErr && (lastErr.name + ': ' + lastErr.message)), true); return; }
    vrLog('Session started, connecting renderer…');
    try {
      try { renderer.xr.setReferenceSpaceType('local-floor'); await renderer.xr.setSession(session); }
      catch (e) { vrLog('local-floor not available, using local: ' + e.message); renderer.xr.setReferenceSpaceType('local'); await renderer.xr.setSession(session); rig.position.y = EYE; }
      vrLog('In VR - look in the headset. (Press the button again to exit.)');
      b.textContent = 'EXIT VR';
      session.addEventListener('end', () => { session = null; b.textContent = 'ENTER VR'; rig.position.y = 0; vrLog('Left VR'); });
    } catch (e) {
      vrLog('Renderer could not start VR: ' + e.name + ': ' + e.message, true);
      try { session.end(); } catch (_) {} session = null;
    }
  };
}

// ---------- boot ----------
(async () => {
  try {
    project = await getJSON('project.json');
    document.title = project.title + ' — VR Tour';
    $('ltitle').textContent = project.title + (project.subtitle ? ' · ' + project.subtitle : '');
    $('ptitle').textContent = $('ltitle').textContent;
    renderer.toneMappingExposure = project.exposure || 1;
    [spots, walk] = await Promise.all([getJSON(project.spots), getJSON(project.walk).catch(() => null)]);

    // light + reflections from one of the project's own Cycles panoramas (much more realistic than a studio env)
    if (project.envPano) {
      try {
        setMsg('Loading room lighting…', 0);
        const et = await new THREE.TextureLoader().loadAsync(BASE + project.envPano);
        et.colorSpace = THREE.SRGBColorSpace; et.mapping = THREE.EquirectangularReflectionMapping;
        scene.environment = pmrem.fromEquirectangular(et).texture;
        scene.environmentRotation.set(0, PANO_ROT, 0);
        scene.environmentIntensity = project.envIntensity ?? 1.0;
        hemi.intensity = project.hemi ?? 0.25;
        et.dispose();
      } catch (e) { report('envPano failed ' + e.message); }
    }

    const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const order = PRESET === 'quest' ? ['quest', 'pc'] : ['pc', 'quest'];
    let gltf = null;
    for (const k of order) {
      const f = project.models[k]; if (!f) continue;
      try {
        setMsg('Loading model (' + k + ')…', 0);
        gltf = await loader.loadAsync(BASE + f, (e) => e.total && setMsg('Loading model (' + k + ') ' + (e.loaded / 1e6).toFixed(0) + ' / ' + (e.total / 1e6).toFixed(0) + ' MB', e.loaded / e.total));
        break;
      } catch (err) { console.warn('model', k, err); }
    }
    if (!gltf) throw new Error('No model file found');
    model = gltf.scene;
    model.traverse((o) => {
      if (o.isMesh) {
        o.matrixAutoUpdate = false; o.updateMatrix();
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach((m) => {
          if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.7;
          // Blender's sheen is a subtle velvet glow; at glTF's full white strength it looks like frost
          if (m.sheen > 0) { m.sheen = Math.min(m.sheen, 0.3); m.sheenColor && m.sheenColor.copy(m.color).multiplyScalar(0.8); }
          // cut-out textures (leaves): hard edge, no sorting problems
          if (m.transparent && m.map && !(m.transmission > 0) && !/glass|glaz|mirror/i.test(m.name)) {
            m.transparent = false; m.alphaTest = 0.5; m.depthWrite = true; m.side = THREE.DoubleSide;
          }
          // glass: real transmission is slow and often turns opaque; use cheap clear glass with reflections
          if (m.transmission > 0 || /glass|glaz|mirror/i.test(m.name)) {
            if (/mirror/i.test(m.name)) { m.metalness = 1; m.roughness = 0.02; return; }
            m.transmission = 0; m.transparent = true; m.opacity = 0.18; m.roughness = 0.05; m.metalness = 0;
            m.depthWrite = false; m.envMapIntensity = 1.2;
          }
        });
      }
    });
    scene.add(model);

    // baked Cycles lighting on the architecture (optional per project)
    if (project.lightmap) {
      try {
        setMsg('Loading baked lighting…', 1);
        const lm = await getJSON(project.lightmap);
        const skip = new Set((project.lightmapSkip || []).map((n) => THREE.PropertyBinding.sanitizeNodeName(n)));
        const names = new Set(lm.objects.map((n) => THREE.PropertyBinding.sanitizeNodeName(n)).filter((n) => !skip.has(n)));
        const loadMap = async (file) => {
          const t = await new THREE.TextureLoader().loadAsync(BASE + file);
          t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 8;
          t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
          // one copy per UV channel: the lightmap UV is always the object's LAST UV map (uv, uv1, uv2 or uv3)
          const per = [t, ...[1, 2, 3].map((c) => { const x = t.clone(); x.channel = c; return x; })]; t.channel = 0;
          return per;
        };
        const split = lm.mode === 'split';
        // split: albedo (colour) + light maps; older bakes: one map
        const texC = await loadMap(split ? lm.light : lm.image), tex0 = texC[0];
        const albC = split ? await loadMap(lm.albedo) : [];
        const gain = (Math.PI / (lm.scale || 1)) * (project.lightMapGain || 1);
        // small copy of the colour (or single) map to detect surfaces Cycles sees as black (glossy/mirror materials)
        const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
        const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(tex0.image, 0, 0, S, S);   // black baked light = mirror-like surface -> keep real-time material
        const px = cx.getImageData(0, 0, S, S).data;
        const darkShare = (uv) => {
          let dark = 0, n = 0; const step = Math.max(1, Math.floor(uv.count / 300));
          for (let i = 0; i < uv.count; i += step) {
            const x = Math.min(S - 1, Math.max(0, Math.floor(uv.getX(i) * S))), y = Math.min(S - 1, Math.max(0, Math.floor(uv.getY(i) * S)));
            const k = (y * S + x) * 4; if (px[k] + px[k + 1] + px[k + 2] < 18) dark++; n++;
          }
          return n ? dark / n : 1;
        };
        const skipPrefix = (project.lightmapSkip || []).filter((n) => n.endsWith('*')).map((n) => THREE.PropertyBinding.sanitizeNodeName(n.slice(0, -1)));
        let n = 0, dropped = [];
        model.traverse((o) => {
          if (!o.isMesh) return;
          const owner = names.has(o.name) ? o : (o.parent && names.has(o.parent.name) ? o.parent : null);
          if (!owner) return;
          if (skipPrefix.some((p) => owner.name.startsWith(p))) return;
          const A = o.geometry.attributes;
          const ch = A.uv3 ? 3 : A.uv2 ? 2 : A.uv1 ? 1 : 0;
          const uvA = A[ch ? 'uv' + ch : 'uv'];
          const tex = texC[ch];
          const dark = uvA && darkShare(uvA) > (project.lightmapDarkLimit ?? (split ? 0.75 : 0.35));   // ~50% dark is normal: back faces against walls/ground
          if (split) {
            if (dark && !(project.glossyLightmap && new RegExp(project.glossyLightmap, 'i').test(owner.name))) { dropped.push(owner.name); return; }
            if (dark) {
              // glossy floor: keep its real material + reflections, add baked light & shadows
              const fixG = (m) => { m = m.clone(); m.lightMap = tex; m.lightMapIntensity = gain; m.envMapIntensity = project.glossyEnv ?? 0.6; return m; };
              o.material = Array.isArray(o.material) ? o.material.map(fixG) : fixG(o.material);
              dropped.push(owner.name + ' (glossy)');
            } else {
              // matte surface: Cycles colour x Cycles light (cheap and exact), light reflections from the room env
              const alb = albC[ch];
              // unlit material: result = Cycles colour x Cycles light, nothing added on top
              const fixM = (m) => new THREE.MeshBasicMaterial({ map: alb, lightMap: tex, lightMapIntensity: gain * (project.lightMapGain || 1), side: m.side });
              o.material = Array.isArray(o.material) ? o.material.map(fixM) : fixM(o.material);
            }
            n++; return;
          }
          if (dark) { dropped.push(owner.name); return; }
          const fix = lm.mode === 'shaded'
            // bake already holds colour x light: show it as-is (exactly the Cycles look of that surface)
            ? (m) => new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color().setScalar((1 / (lm.scale || 1)) * (project.lightMapGain || 1)),
                side: m.side, transparent: m.transparent, opacity: m.opacity, alphaMap: m.alphaMap || null })
            : (m) => { m = m.clone(); m.lightMap = tex; m.lightMapIntensity = gain; m.envMapIntensity = project.bakedEnv ?? 0.25; return m; };
          o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
          n++;
        });
        hemi.intensity = project.bakedHemi ?? 0.35;
        console.log('lightmapped meshes', n, 'kept real-time (dark bake):', dropped);
        window.__lm = { n, dropped };
      } catch (e) { console.warn('lightmap skipped', e); }
    }

    for (const s of spots) {
      if (s.kind.includes('zone')) makeBubble(s, 'zone');
      if (s.kind.includes('pano')) makeBubble(s, 'pano');
    }
    // HUD buttons
    for (const s of spots) {
      const row = document.createElement('div'); row.className = 'row';
      const b = document.createElement('button');
      b.textContent = s.name;
      b.onclick = () => { closePano(); teleportTo(s); };
      row.appendChild(b);
      if (s.kind.includes('pano')) {
        const p = document.createElement('button'); p.className = 'pb'; p.textContent = '360°';
        p.onclick = () => openPano(s); row.appendChild(p);
      }
      $('zones').appendChild(row);
    }
    const start = spots.find((s) => s.name === project.start) || spots[0];
    teleportTo(start); yaw = (project.startYaw || 0) * Math.PI / 180;

    makeVRButton();
    $('loading').remove(); $('hud').hidden = false;
    report('tour ready, preset ' + PRESET + ', gpu ' + (() => { try { const gl = renderer.getContext(); const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : '?'; } catch (_) { return '?'; } })());
    $('mode').textContent = PRESET;
    window.__tour = { scene, camera, rig, renderer, spots, walkable, openPano, closePano, teleportTo, step, keys, setYaw: (d) => (yaw = d * Math.PI / 180) };
  } catch (err) {
    console.error(err); setMsg('Could not load: ' + err.message); report('LOAD FAILED ' + err.message);
  }
})();
