// 360-only tour: shows the Cycles panoramas exactly as rendered, with markers pointing at the real
// direction of the other rooms. Works on desktop, phone and in VR (Quest browser).
import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
const EYE = 1.6;                        // panoramas were rendered 1.6 m above the floor

const qs = new URLSearchParams(location.search);
const PID = qs.get('p') || 'karbalaa-gf';
const BASE = `projects/${PID}/`;
const PANO_ROT = Math.PI / 2;           // pano image centre faces Blender +Y (verified in the walk viewer)
const $ = (id) => document.getElementById(id);

// ---------- renderer: no tone mapping, the JPEGs are already final Cycles output ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local');
renderer.xr.setFramebufferScaleFactor(1.3);     // sharper panoramas in the headset
document.body.prepend(renderer.domElement);
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
scene.backgroundRotation.set(0, PANO_ROT, 0);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 100);
camera.rotation.order = 'YXZ';
const rig = new THREE.Group(); rig.add(camera); scene.add(rig);

// everything around the viewer (markers, fade, VR menu) follows the head position, not its rotation
const around = new THREE.Group(); scene.add(around);
const headPos = new THREE.Vector3();

// ---------- data ----------
let project, spots = [], cur = null;
const texCache = new Map();
const loader = new THREE.TextureLoader();
const fileOf = (s) => BASE + 'pano/' + s.name.toLowerCase().replace(/ /g, '-') + '.jpg';
function loadPano(s, onProgress) {
  if (texCache.has(s.name)) return texCache.get(s.name);
  const p = new Promise((res, rej) => loader.load(fileOf(s), (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.mapping = THREE.EquirectangularReflectionMapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = MAX_ANISO; t.generateMipmaps = true;
    res(t);
  }, onProgress, rej));
  texCache.set(s.name, p);
  return p;
}

// ---------- canvas-drawn labels ----------
function labelTexture(draw, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
const GOLD = '#c9a45c';

// flat ring that lies on the floor, chevron pointing away from you (Street View style)
let ringTex = null;
function ringTexture() {
  if (ringTex) return ringTex;
  ringTex = labelTexture((g, w) => {
    const c = w / 2;
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.beginPath(); g.arc(c, c, c - 8, 0, Math.PI * 2); g.fill();
    g.lineWidth = 20; g.strokeStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.arc(c, c, c - 22, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 8; g.strokeStyle = GOLD; g.beginPath(); g.arc(c, c, c - 44, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 22; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#fff';
    g.beginPath(); g.moveTo(c - 62, c + 26); g.lineTo(c, c - 36); g.lineTo(c + 62, c + 26); g.stroke();
  }, 256, 256);
  return ringTex;
}
function nameTexture(name, meters) {
  return labelTexture((g, w, h) => {
    g.font = '600 64px Segoe UI, system-ui, sans-serif';
    const txt = name + (meters >= 1 ? '  ·  ' + Math.round(meters) + ' m' : '');
    const tw = Math.min(w - 16, g.measureText(txt).width + 72);
    g.fillStyle = 'rgba(10,9,7,0.74)'; roundRect(g, (w - tw) / 2, 8, tw, h - 16, (h - 16) / 2); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, h / 2 + 3);
  }, 1024, 128);
}

function buttonTexture(text, on) {
  return labelTexture((g, w, h) => {
    g.fillStyle = on ? GOLD : 'rgba(10,9,7,0.82)'; roundRect(g, 4, 4, w - 8, h - 8, (h - 8) / 2); g.fill();
    g.lineWidth = 4; g.strokeStyle = on ? GOLD : 'rgba(255,255,255,0.25)'; g.stroke();
    g.font = '600 52px Segoe UI, system-ui, sans-serif'; g.fillStyle = on ? '#15120c' : '#fff';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 2);
  }, 640, 120);
}

// ---------- markers toward the other rooms ----------
// markers live in the world (on the pano's floor), not on your head
const markerRoot = new THREE.Group(); scene.add(markerRoot);
const markers = [];      // {group, ring, label, spot}
function buildMarkers() {
  markers.forEach((m) => { markerRoot.remove(m.group, m.label); m.label.material.map.dispose(); m.label.material.dispose(); m.ring.material.dispose(); });
  markers.length = 0;
  for (const s of neighbours(cur)) {
    const dx = s.x - cur.x, dz = -(s.y - cur.y);            // Blender (x, y) -> three (x, -z)
    const dist = Math.hypot(dx, dz), ang = Math.atan2(dx, dz);
    const R = THREE.MathUtils.clamp(dist * 0.6, 1.6, 3.0);
    const group = new THREE.Group();
    group.position.set(Math.sin(ang) * R, -EYE + 0.02, Math.cos(ang) * R);
    group.rotation.y = ang + Math.PI;                       // chevron points toward the room
    const ring = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48),
      new THREE.MeshBasicMaterial({ map: ringTexture(), transparent: true, depthTest: false, toneMapped: false }));
    ring.rotation.x = -Math.PI / 2; ring.renderOrder = 10;
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.1375),
      new THREE.MeshBasicMaterial({ map: nameTexture(s.name, dist), transparent: true, depthTest: false, toneMapped: false }));
    label.renderOrder = 11;
    ring.userData.spot = label.userData.spot = s;
    group.add(ring); markerRoot.add(group); markerRoot.add(label);
    label.position.set(group.position.x, -EYE + 0.5, group.position.z);
    markers.push({ group, ring, label, spot: s });
  }
}

// ---------- VR room list (hidden until you press A / X) + arrival title ----------
const menu = new THREE.Group(); around.add(menu); menu.visible = false;
let menuButtons = [], menuOpen = false;
function buildMenu() {
  menuButtons.forEach((b) => { menu.remove(b); b.material.map.dispose(); b.material.dispose(); });
  menuButtons = [];
  spots.forEach((s, i) => {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.094),
      new THREE.MeshBasicMaterial({ map: buttonTexture(s.name, s === cur), transparent: true, depthTest: false, toneMapped: false }));
    b.position.set(0, -i * 0.11, 0);
    b.renderOrder = 20; b.userData.spot = s;
    menu.add(b); menuButtons.push(b);
  });
}
function toggleMenu(open = !menuOpen) {
  menuOpen = open;
  if (open) {   // place it 1.2 m in front of you, slightly below eye level
    const y = headYawNow();
    menu.position.set(-Math.sin(y) * 1.2, 0.1, -Math.cos(y) * 1.2); menu.rotation.set(0, y, 0);
  }
}
let titleMesh = null, titleT = 0;
function showTitle(text) {
  if (titleMesh) { around.remove(titleMesh); titleMesh.material.map.dispose(); }
  titleMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.17),
    new THREE.MeshBasicMaterial({ map: buttonTexture(text, true), transparent: true, depthTest: false, toneMapped: false }));
  titleMesh.renderOrder = 30; around.add(titleMesh); titleT = 2.6;
}

// fade sphere for VR (desktop uses the CSS overlay too)
const fader = new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 12),
  new THREE.MeshBasicMaterial({ color: 0, side: THREE.BackSide, transparent: true, opacity: 0, depthTest: false }));
fader.renderOrder = 100; around.add(fader);

// ---------- the panorama sphere (Street View-style projection) ----------
// Each pano is projected from its own capture point onto a room-sized sphere. Flying the camera from A to B
// while blending A (seen from A's point) into B (seen from B's point) gives the stretch-and-merge effect.
const sphMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  side: THREE.BackSide, depthWrite: false, depthTest: false,
  uniforms: { mapA: { value: null }, mapB: { value: null }, cA: { value: new THREE.Vector3() }, cB: { value: new THREE.Vector3() },
              t: { value: 0 }, rot: { value: -Math.PI / 2 }, flip: { value: 1 },   // calibrated against the verified orientation
              R: { value: 6 }, eyeH: { value: EYE } },
  // the shell is a flat floor 1.6 m below the eye plus a round wall, so in stereo the floor sits where it should
  vertexShader: /* glsl */`
    uniform float R, eyeH;
    out vec3 vW;
    void main() {
      vec3 d = normalize(position); float t = R;
      if (d.y < -0.001) t = min(t, eyeH / -d.y);
      vec4 w = modelMatrix * vec4(d * t, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */`
    layout(location = 0) out highp vec4 pc_fragColor;
    #define gl_FragColor pc_fragColor
    uniform sampler2D mapA, mapB; uniform vec3 cA, cB; uniform float t, rot, flip;
    in vec3 vW;
    vec2 eq(vec3 d) {
      float c = cos(rot), s = sin(rot);
      d = vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z); d.x *= flip;
      return vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
    }
    vec4 samp(sampler2D m, vec3 d) {
      vec2 uv = eq(normalize(d));
      // seam-safe mip selection (no line where the image wraps around)
      vec2 u2 = vec2(fract(uv.x + 0.5), uv.y);
      vec2 dx = dFdx(uv), dy = dFdy(uv), dx2 = dFdx(u2), dy2 = dFdy(u2);
      if (dot(dx2, dx2) < dot(dx, dx)) dx = dx2; if (dot(dy2, dy2) < dot(dy, dy)) dy = dy2;
      return textureGrad(m, uv, dx, dy);
    }
    void main() {
      vec4 a = samp(mapA, vW - cA);
      gl_FragColor = t > 0.001 ? mix(a, samp(mapB, vW - cB), t) : a;
      #include <colorspace_fragment>
    }`,
});
const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), sphMat);
sphere.renderOrder = -1; sphere.frustumCulled = false; scene.add(sphere);

// only the nearest point in each direction is offered (spots.json may list "links" to override)
function neighbours(s) {
  if (s.links) return spots.filter((o) => s.links.includes(o.name));
  const out = [];
  const others = spots.filter((o) => o !== s).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y));
  for (const o of others) {
    const ang = Math.atan2(o.x - s.x, o.y - s.y);
    const blocked = out.some((n) => { const a2 = Math.atan2(n.x - s.x, n.y - s.y); return Math.abs(Math.atan2(Math.sin(a2 - ang), Math.cos(a2 - ang))) < 0.33; });   // ~19 degrees = "same direction"
    if (!blocked) out.push(o);
  }
  return out;
}

// ---------- moving between rooms ----------
let busy = false, glide = null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
async function go(s, first = false) {
  if (busy || s === cur) return; busy = true;
  const texP = loadPano(s);
  const neighbour = cur && neighbours(cur).includes(s);
  if (first) {
    sphMat.uniforms.mapA.value = await texP;
  } else if (neighbour) {
    // glide: fly toward the next point while the two panoramas merge
    const tex = await texP;
    const d = new THREE.Vector3(s.x - cur.x, 0, -(s.y - cur.y));
    const dist = d.length();
    sphMat.uniforms.mapB.value = tex; sphMat.uniforms.cB.value.copy(d);
    sphMat.uniforms.R.value = Math.max(6, dist + 4);
    markerRoot.visible = false; toggleMenu(false);
    const dur = THREE.MathUtils.clamp(0.75 + dist * 0.05, 0.9, 1.5) * 1000;
    await new Promise((done) => (glide = { d, start: performance.now(), dur, done }));
    glide = null;
    sphMat.uniforms.mapA.value = tex; sphMat.uniforms.t.value = 0; sphMat.uniforms.cB.value.set(0, 0, 0);
    rig.position.set(0, 0, 0); sphMat.uniforms.R.value = 6;
  } else {
    // far jump (room list): quick fade
    toggleMenu(false);
    fadeTarget = 1; $('fade').style.opacity = 1; await wait(320);
    sphMat.uniforms.mapA.value = await texP;
  }
  cur = s;
  buildMarkers(); buildMenu(); markerRoot.visible = true;
  $('room').textContent = s.name;
  document.querySelectorAll('#rooms button').forEach((b) => b.classList.toggle('on', b.textContent === s.name));
  if (renderer.xr.isPresenting) showTitle(s.name);
  fadeTarget = 0; $('fade').style.opacity = 0;
  busy = false;
  // quietly preload the rooms you can go to next
  spots.forEach((o) => o !== s && loadPano(o));
}
let fadeTarget = 0;

// ---------- desktop / touch look ----------
let yaw = 0, pitch = 0, drag = null, moved = 0;
const el = renderer.domElement;
el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; moved = 0; el.setPointerCapture(e.pointerId); });
el.addEventListener('pointermove', (e) => {
  if (drag) {
    const k = (camera.fov / 75) * 0.0042;
    yaw = drag.yaw + (e.clientX - drag.x) * k; pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.y) * k, -1.45, 1.45);
    moved = Math.max(moved, Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y));
  }
  hoverScreen(e);
});
el.addEventListener('pointerup', (e) => { if (drag && moved < 6) clickScreen(e); drag = null; });
el.addEventListener('wheel', (e) => { camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.03, 35, 95); camera.updateProjectionMatrix(); }, { passive: true });
addEventListener('keydown', (e) => {
  const step = 0.08;
  if (e.key === 'ArrowLeft' || e.key === 'a') yaw += step;
  if (e.key === 'ArrowRight' || e.key === 'd') yaw -= step;
  if (e.key === 'ArrowUp' || e.key === 'w') pitch = Math.min(1.45, pitch + step);
  if (e.key === 'ArrowDown' || e.key === 's') pitch = Math.max(-1.45, pitch - step);
});

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const pickables = () => (menuOpen && renderer.xr.isPresenting ? menuButtons : markers.flatMap((m) => [m.ring, m.label]));
function pickAt(e) {
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  return ray.intersectObjects(pickables(), false)[0];
}
let hovered = null;
function setHover(obj) { hovered = obj; el.style.cursor = obj ? 'pointer' : 'grab'; }
function hoverScreen(e) { if (!drag) { const h = pickAt(e); setHover(h ? h.object : null); } }
function clickScreen(e) { const h = pickAt(e); if (h) go(h.object.userData.spot); }

// ---------- VR controllers ----------
const ctrlFactory = new XRControllerModelFactory(), handFactory = new XRHandModelFactory();
const beamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: false });
const dotMat = new THREE.MeshBasicMaterial({ color: 0xc9a45c, depthTest: false });
const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  // thin beam (unit length along -Z, stretched to whatever it touches) + a dot where it lands
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.004, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2), beamMat);
  beam.renderOrder = 40; c.add(beam);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 8), dotMat); dot.renderOrder = 41; dot.visible = false;
  scene.add(dot);
  c.userData = { beam, dot, hit: null, gp: null, hand: '', btn: false };
  rig.add(c);
  const grip = renderer.xr.getControllerGrip(i); grip.add(ctrlFactory.createControllerModel(grip)); rig.add(grip);
  const hand = renderer.xr.getHand(i); hand.add(handFactory.createHandModel(hand, 'mesh')); rig.add(hand);
  c.addEventListener('connected', (ev) => { c.userData.gp = ev.data.gamepad; c.userData.hand = ev.data.handedness; c.visible = true; });
  c.addEventListener('disconnected', () => { c.userData.gp = null; c.visible = false; });
  c.addEventListener('selectstart', () => { const h = c.userData.hit; if (h) { if (menuOpen) toggleMenu(false); go(h.userData.spot); } });
  return c;
});
const tmpM = new THREE.Matrix4();
let snapReady = true;
function vrInput() {
  let hit = null;
  for (const c of controllers) {
    const u = c.userData;
    if (!c.visible) { u.dot.visible = false; continue; }
    tmpM.identity().extractRotation(c.matrixWorld);
    ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
    ray.ray.direction.set(0, 0, -1).applyMatrix4(tmpM);
    const h = ray.intersectObjects(pickables(), false)[0];
    u.hit = h ? h.object : null; if (h) hit = h.object;
    u.beam.scale.z = h ? h.distance : 2.5;
    u.dot.visible = !!h; if (h) u.dot.position.copy(h.point);
    const gp = u.gp;
    if (!gp) continue;
    // A or X (or B / Y): open / close the room list
    const pressed = !!(gp.buttons[4]?.pressed || gp.buttons[5]?.pressed);
    if (pressed && !u.btn) toggleMenu();
    u.btn = pressed;
    if (gp.axes.length >= 4 && u.hand === 'right') {   // right stick: snap turn
      const x = gp.axes[2];
      if (Math.abs(x) > 0.7 && snapReady) { rig.rotation.y -= Math.sign(x) * Math.PI / 6; snapReady = false; }
      if (Math.abs(x) < 0.3) snapReady = true;
    }
  }
  hovered = hit;
}
function headYawNow() {
  const v = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  v.getWorldDirection(camDir); return Math.atan2(-camDir.x, -camDir.z);
}

// ---------- VR button ----------
async function setupVR() {
  if (!navigator.xr || !(await navigator.xr.isSessionSupported('immersive-vr').catch(() => false))) return;
  const b = $('vr'); b.style.display = 'block';
  b.onclick = async () => {
    if (renderer.xr.isPresenting) { renderer.xr.getSession().end(); return; }
    try {
      const s = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
      await renderer.xr.setSession(s);
      rig.rotation.y = yaw; camera.rotation.set(0, 0, 0);
      showTitle(cur.name); b.textContent = 'EXIT VR';
      s.addEventListener('end', () => { b.textContent = 'ENTER VR'; });
    } catch (e) { alert('Could not start VR: ' + e.message); }
  };
}

// ---------- frame loop ----------
const clock = new THREE.Clock();
const camDir = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const xr = renderer.xr.isPresenting;
  if (glide) {
    const p = Math.min(1, (performance.now() - glide.start) / glide.dur);
    rig.position.copy(glide.d).multiplyScalar(ease(p));
    sphMat.uniforms.t.value = THREE.MathUtils.smoothstep(p, 0.2, 0.85);
    if (p >= 1) glide.done();
  }
  if (!xr) { camera.rotation.set(pitch, yaw, 0); }
  else vrInput();
  const viewCam = xr ? renderer.xr.getCamera() : camera;
  viewCam.getWorldPosition(headPos); around.position.copy(headPos);
  viewCam.getWorldDirection(camDir);
  const headYaw = Math.atan2(-camDir.x, -camDir.z);
  // labels face the viewer; a ring grows and turns gold-bright when pointed at
  const k = Math.min(1, dt * 12);
  for (const m of markers) {
    m.label.lookAt(headPos.x, m.label.position.y, headPos.z);
    const on = hovered && hovered.userData.spot === m.spot;
    const sc = m.group.scale.x + ((on ? 1.25 : 1) - m.group.scale.x) * k;
    m.group.scale.setScalar(sc); m.label.scale.setScalar(sc);
    m.ring.material.color.setScalar(on ? 1 : 0.85);
  }
  for (const b of menuButtons) { const t = b === hovered ? 1.08 : 1; b.scale.setScalar(b.scale.x + (t - b.scale.x) * k); }
  menu.visible = xr && menuOpen;
  if (titleMesh) {
    titleT -= dt; titleMesh.visible = xr && titleT > 0;
    titleMesh.position.set(-Math.sin(headYaw) * 2.2, 0.45, -Math.cos(headYaw) * 2.2); titleMesh.rotation.set(0, headYaw, 0);
    titleMesh.material.opacity = Math.min(1, Math.max(0, titleT));
  }
  fader.material.opacity += (fadeTarget - fader.material.opacity) * Math.min(1, dt * 14);
  fader.visible = xr && fader.material.opacity > 0.01;
  renderer.render(scene, camera);
});
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// ---------- start ----------
(async () => {
  try {
    project = await (await fetch(BASE + 'project.json', { cache: 'no-cache' })).json();
    const all = await (await fetch(BASE + (project.spots || 'spots.json'), { cache: 'no-cache' })).json();
    spots = all.filter((s) => s.kind.includes('pano'));
    document.title = project.title + ' — 360 Tour';
    $('ltitle').textContent = project.title + (project.subtitle ? ' · ' + project.subtitle : '');
    $('ptitle').textContent = project.title + (project.subtitle ? ' · ' + project.subtitle : '');
    for (const s of spots) {
      const b = document.createElement('button'); b.textContent = s.name; b.onclick = () => go(s); $('rooms').appendChild(b);
    }
    const start = spots.find((s) => s.name === (qs.get('room') || project.start)) || spots[0];
    yaw = -((project.startYaw || 0) * Math.PI) / 180;
    await loadPano(start, (e) => { if (e.total) $('lbar').style.width = (100 * e.loaded / e.total) + '%'; });
    await go(start, true);
    $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 500);
    setupVR();
    window.__pano = { go, spots, camera, renderer, scene, sphere, sphMat, texCache, neighbours, setYaw: (d) => (yaw = d), setPitch: (p) => (pitch = p) };
  } catch (e) { $('ltitle').textContent = 'Could not load: ' + e.message; console.error(e); }
})();
