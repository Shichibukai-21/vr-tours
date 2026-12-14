// Gaussian-splat walkthrough: rooms trained from Cycles renders, walkable on PC and in VR (Quest browser).
import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';

const qs = new URLSearchParams(location.search);
const PID = qs.get('p') || 'karbalaa-gf';
const BASE = `projects/${PID}/`;
const EYE = 1.6;
const $ = (id) => document.getElementById(id);
const b2t = (x, y) => new THREE.Vector3(x, 0, -y);          // Blender (x, y) -> three (x, 0, -y)

// ---------- renderer ----------
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d0c0a);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 200);
camera.rotation.order = 'YXZ';
const rig = new THREE.Group(); rig.add(camera); scene.add(rig);
// Headsets get their own small model (trained with a splat budget) and a lighter render setup.
// ?quest=1 tests the headset path on a PC; ?hud=1 shows the frame rate (also inside VR).
const QUEST = /OculusBrowser|Quest/i.test(navigator.userAgent) || qs.get('quest') === '1';
const HUD = qs.get('hud') === '1';
const spark = new SparkRenderer({ renderer }); scene.add(spark);

// ---------- headset quality levels: step down when the frame rate drops ----------
// Each level limits how much screen a single splat may paint (the Quest is limited by pixels painted).
const LEVELS = [
  { minAlpha: 0.5 / 255, maxPixelRadius: 512, maxStdDev: Math.sqrt(8) },   // full (PC)
  { minAlpha: 1.5 / 255, maxPixelRadius: 256, maxStdDev: Math.sqrt(8) },   // ~no visible change
  { minAlpha: 3 / 255, maxPixelRadius: 160, maxStdDev: 2.5 },
  { minAlpha: 5 / 255, maxPixelRadius: 100, maxStdDev: 2.2 },
];
let level = 0;
const setLevel = (l) => { level = l; Object.assign(spark, LEVELS[l]); };
if (QUEST) setLevel(1);
const fps = { frames: 0, t0: performance.now(), value: 0, slow: 0 };
function trackFps(xr) {
  fps.frames++;
  const now = performance.now(), dt = now - fps.t0;
  if (dt < 1000) return;
  fps.value = Math.round(fps.frames * 1000 / dt); fps.frames = 0; fps.t0 = now;
  if (xr && QUEST && fps.value < 60) { if (++fps.slow >= 2 && level < LEVELS.length - 1) { setLevel(level + 1); fps.slow = 0; } }
  else fps.slow = 0;
  if (HUD) drawHud();
}
let hudCtx = null, hudTex = null, hudDiv = null;
function drawHud() {
  const text = `${fps.value} fps · level ${level} · ${(window.__walk?.mesh?.numSplats / 1e6 || 0).toFixed(2)}M splats`;
  if (!hudDiv) { hudDiv = document.createElement('div'); hudDiv.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:9;color:#fff;background:#000a;padding:4px 8px;font:13px monospace'; document.body.appendChild(hudDiv); }
  hudDiv.textContent = text;
  if (!hudCtx) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 64; hudCtx = c.getContext('2d');
    hudTex = new THREE.CanvasTexture(c);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.05), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, depthTest: false }));
    plane.position.set(0, -0.25, -1); plane.renderOrder = 999; camera.add(plane); hudCtx.plane = plane;
  }
  hudCtx.plane.visible = renderer.xr.isPresenting;
  hudCtx.clearRect(0, 0, 512, 64); hudCtx.fillStyle = '#000a'; hudCtx.fillRect(0, 0, 512, 64);
  hudCtx.fillStyle = '#fff'; hudCtx.font = '30px monospace'; hudCtx.fillText(text, 12, 42); hudTex.needsUpdate = true;
}

// ---------- walkable area (same grid the 360 tour uses) ----------
let walk = null, zone = [-1e9, 1e9];
function walkable(t, need = 0.25) {          // t = three-space position
  if (!walk) return true;
  const bx = t.x, by = -t.z;
  if (by < zone[0] || by > zone[1]) return false;
  const i = Math.floor((bx - walk.x0) / walk.cell), j = Math.floor((by - walk.y0) / walk.cell);
  if (i < 0 || j < 0 || i >= walk.w || j >= walk.h) return false;
  const k = j * walk.w + i;
  return walk.grid.charCodeAt(k) === 49 && walk.clear[k] >= need;
}

// ---------- floor cursor (ring where you would walk to) ----------
function ringTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.arc(128, 128, 118, 0, 7); g.fill();
  g.lineWidth = 16; g.strokeStyle = '#fff'; g.beginPath(); g.arc(128, 128, 104, 0, 7); g.stroke();
  g.lineWidth = 7; g.strokeStyle = '#c9a45c'; g.beginPath(); g.arc(128, 128, 84, 0, 7); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const cursor = new THREE.Mesh(new THREE.CircleGeometry(0.28, 40),
  new THREE.MeshBasicMaterial({ map: ringTexture(), transparent: true, depthTest: false }));
cursor.rotation.x = -Math.PI / 2; cursor.renderOrder = 10; cursor.visible = false; scene.add(cursor);
const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

// ---------- moving ----------
let move = null;                   // smooth glide to a clicked point
function walkTo(p) {
  const from = rig.position.clone(), to = new THREE.Vector3(p.x, 0, p.z);
  const d = from.distanceTo(to); if (d < 0.05) return;
  move = { from, to, t0: performance.now(), dur: THREE.MathUtils.clamp(d / 2.2, 0.35, 2.2) * 1000 };
}
function tryStep(dx, dz) {         // walk with sliding along edges
  const p = rig.position;
  const n = new THREE.Vector3(p.x + dx, 0, p.z + dz);
  if (walkable(n)) { p.x = n.x; p.z = n.z; return; }
  if (walkable(new THREE.Vector3(p.x + dx, 0, p.z))) p.x += dx;
  else if (walkable(new THREE.Vector3(p.x, 0, p.z + dz))) p.z += dz;
}

// ---------- desktop controls ----------
let yaw = 0, pitch = -0.05, drag = null, moved = 0;
const keys = new Set();
const el = renderer.domElement;
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
function floorAt(e) {
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (!ray.ray.intersectPlane(floor, hit)) return null;
  if (hit.distanceTo(rig.position) > 12 || !walkable(hit, 0.3)) return null;
  return hit.clone();
}
el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; moved = 0; el.setPointerCapture(e.pointerId); });
el.addEventListener('pointermove', (e) => {
  if (drag) {
    const k = (camera.fov / 70) * 0.004;
    yaw = drag.yaw + (e.clientX - drag.x) * k; pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.y) * k, -1.4, 1.4);
    moved = Math.max(moved, Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y));
  }
  const f = !renderer.xr.isPresenting && floorAt(e);
  cursor.visible = !!f && !drag; if (f) cursor.position.set(f.x, 0.01, f.z);
  el.style.cursor = f ? 'pointer' : 'grab';
});
el.addEventListener('pointerup', (e) => { if (drag && moved < 6) { const f = floorAt(e); if (f) walkTo(f); } drag = null; });
el.addEventListener('wheel', (e) => { camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.03, 40, 95); camera.updateProjectionMatrix(); }, { passive: true });
addEventListener('keydown', (e) => keys.add(e.key.toLowerCase()));
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

// ---------- VR controllers: left stick walks, right stick turns, trigger jumps to the ring ----------
const ctrlFactory = new XRControllerModelFactory(), handFactory = new XRHandModelFactory();
const beamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthTest: false });
const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.004, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2), beamMat);
  beam.renderOrder = 40; c.add(beam);
  c.userData = { beam, gp: null, hand: '', target: null };
  rig.add(c);
  const grip = renderer.xr.getControllerGrip(i); grip.add(ctrlFactory.createControllerModel(grip)); rig.add(grip);
  const hand = renderer.xr.getHand(i); hand.add(handFactory.createHandModel(hand, 'mesh')); rig.add(hand);
  c.addEventListener('connected', (ev) => { c.userData.gp = ev.data.gamepad; c.userData.hand = ev.data.handedness; c.visible = true; });
  c.addEventListener('disconnected', () => { c.userData.gp = null; c.visible = false; });
  c.addEventListener('selectstart', () => { const t = c.userData.target; if (t) teleport(t); });
  return c;
});
const vrCursor = cursor.clone(); vrCursor.material = cursor.material; scene.add(vrCursor);
const tmpM = new THREE.Matrix4(), head = new THREE.Vector3(), headDir = new THREE.Vector3();
let snapReady = true;
function teleport(t) {
  // put the user's head (not the rig origin) on the chosen spot
  const xrCam = renderer.xr.getCamera(); xrCam.getWorldPosition(head);
  rig.position.x += t.x - head.x; rig.position.z += t.z - head.z;
}
function vrInput(dt) {
  let shown = false;
  for (const c of controllers) {
    const u = c.userData;
    if (!c.visible) continue;
    tmpM.identity().extractRotation(c.matrixWorld);
    ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
    ray.ray.direction.set(0, 0, -1).applyMatrix4(tmpM);
    u.target = null;
    if (ray.ray.intersectPlane(floor, hit) && hit.distanceTo(ray.ray.origin) < 10 && walkable(hit, 0.3)) {
      u.target = hit.clone(); u.beam.scale.z = hit.distanceTo(ray.ray.origin);
      if (!shown) { vrCursor.position.set(hit.x, 0.01, hit.z); shown = true; }
    } else u.beam.scale.z = 2;
    const gp = u.gp; if (!gp || gp.axes.length < 4) continue;
    const ax = gp.axes[2], ay = gp.axes[3];
    if (u.hand === 'left' && Math.hypot(ax, ay) > 0.15) {          // smooth walk where you look
      renderer.xr.getCamera().getWorldDirection(headDir); headDir.y = 0; headDir.normalize();
      const right = new THREE.Vector3(-headDir.z, 0, headDir.x);
      const sp = 1.4 * dt;
      tryStep((headDir.x * -ay + right.x * ax) * sp, (headDir.z * -ay + right.z * ax) * sp);
    }
    if (u.hand === 'right') {                                       // snap turn around the head
      if (Math.abs(ax) > 0.7 && snapReady) {
        const xrCam = renderer.xr.getCamera(); xrCam.getWorldPosition(head);
        const a = -Math.sign(ax) * Math.PI / 6;
        rig.position.sub(head).applyAxisAngle(new THREE.Vector3(0, 1, 0), a).add(head);
        rig.rotation.y += a; snapReady = false;
      }
      if (Math.abs(ax) < 0.3) snapReady = true;
    }
  }
  vrCursor.visible = shown;
}

// ---------- VR button ----------
async function setupVR() {
  if (!navigator.xr || !(await navigator.xr.isSessionSupported('immersive-vr').catch(() => false))) return;
  const b = $('vr'); b.style.display = 'block';
  b.onclick = async () => {
    if (renderer.xr.isPresenting) { renderer.xr.getSession().end(); return; }
    try {
      const s = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
      renderer.xr.setFramebufferScaleFactor(QUEST ? +(qs.get('scale') || 0.75) : 1.0);
      await renderer.xr.setSession(s);
      renderer.xr.setFoveation(1);            // paint less detail at the edges of the lenses
      rig.rotation.y = yaw; camera.rotation.set(0, 0, 0); cursor.visible = false;
      b.textContent = 'EXIT VR';
      s.addEventListener('end', () => { b.textContent = 'ENTER VR'; rig.rotation.y = 0; vrCursor.visible = false; });
    } catch (e) { alert('Could not start VR: ' + e.message); }
  };
}

// ---------- frame loop ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const xr = renderer.xr.isPresenting;
  if (move) {
    const p = Math.min(1, (performance.now() - move.t0) / move.dur);
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    rig.position.lerpVectors(move.from, move.to, e);
    if (p >= 1) move = null;
  }
  if (!xr) {
    camera.position.set(0, EYE, 0);
    camera.rotation.set(pitch, yaw, 0);
    const f = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0);
    const r = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
    if (keys.has('arrowleft')) yaw += 1.6 * dt; if (keys.has('arrowright')) yaw -= 1.6 * dt;
    if (f || r) {
      move = null;
      const sp = (keys.has('shift') ? 2.6 : 1.4) * dt;
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      tryStep((fx * f - fz * r) * sp, (fz * f + fx * r) * sp);      // right = (-fz, fx)
    }
  } else { camera.position.set(0, 0, 0); vrInput(dt); }
  renderer.render(scene, camera);
  trackFps(xr);
});
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// ---------- start ----------
(async () => {
  try {
    const project = await (await fetch(BASE + 'project.json', { cache: 'no-cache' })).json();
    const S = project.splat;
    const title = project.title + (project.subtitle ? ' · ' + project.subtitle : '');
    document.title = project.title + ' — Walkthrough';
    $('ltitle').textContent = title; $('ptitle').textContent = title; $('room').textContent = S.name || '';
    if (project.spots) $('p360').href = 'pano.html?p=' + encodeURIComponent(PID); else $('p360').remove();
    walk = await (await fetch(BASE + 'walk.json', { cache: 'no-cache' })).json();
    zone = S.zone || zone;
    const start = b2t(S.start[0], S.start[1]); rig.position.copy(start);
    yaw = -((S.startYaw || 0) * Math.PI) / 180;
    // download with progress, then hand the bytes to Spark
    // headsets load their own small model when there is one; ?file= overrides (testing)
    const file = qs.get('file') || (QUEST && S.fileHeadset ? S.fileHeadset : S.file);
    S.file = file;
    const res = await fetch(BASE + file);
    const total = +res.headers.get('content-length') || S.bytes || 0;
    const reader = res.body.getReader(); const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      parts.push(value); got += value.length;
      if (total) $('lbar').style.width = (100 * got / total) + '%';
      $('lsub').textContent = `Loading ${(got / 1e6).toFixed(0)}${total ? ' / ' + (total / 1e6).toFixed(0) : ''} MB`;
    }
    const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
    $('lsub').textContent = 'Preparing…';
    const mesh = new SplatMesh({ fileBytes: bytes.buffer, fileName: S.file });
    mesh.rotation.x = -Math.PI / 2;            // Blender is Z-up, three.js is Y-up
    scene.add(mesh);
    if (mesh.initialized) await mesh.initialized;
    $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 500);
    setupVR();
    // shot(): render from an exact Blender camera (used to compare against held-out Cycles renders)
    const shot = async (c, w = 1280, h = 960) => {
      const oldSize = [innerWidth, innerHeight], oldPR = renderer.getPixelRatio(), oldFov = camera.fov, oldPos = rig.position.clone();
      renderer.setPixelRatio(1); renderer.setSize(w, h, false); camera.aspect = w / h;
      // Blender fov is horizontal for landscape images
      camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(c.fov) / 2) * h / w));
      camera.updateProjectionMatrix();
      rig.position.set(c.x, c.z - EYE, -c.y); yaw = THREE.MathUtils.degToRad(c.yaw); pitch = THREE.MathUtils.degToRad(c.pitch);
      camera.position.set(0, EYE, 0); camera.rotation.set(pitch, yaw, 0);
      for (let i = 0; i < 12; i++) { renderer.render(scene, camera); await new Promise((r) => requestAnimationFrame(r)); }
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/jpeg', 0.92);
      renderer.setPixelRatio(oldPR); renderer.setSize(oldSize[0], oldSize[1]); camera.aspect = oldSize[0] / oldSize[1];
      camera.fov = oldFov; camera.updateProjectionMatrix(); rig.position.copy(oldPos);
      return url;
    };
    window.__walk = { setLevel, fps, renderer, scene, camera, rig, mesh, spark, shot, setYaw: (v) => (yaw = v), setPitch: (v) => (pitch = v) };
  } catch (e) { $('lsub').textContent = 'Could not load: ' + e.message; console.error(e); }
})();
