// 360-only tour: shows the Cycles panoramas exactly as rendered, with markers pointing at the real
// direction of the other rooms. Works on desktop, phone and in VR (Quest browser).
import * as THREE from 'three';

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

function markerTexture(name, meters) {
  return labelTexture((g, w, h) => {
    // circle with arrow
    const cx = w / 2, cy = 120, r = 92;
    g.fillStyle = 'rgba(10,9,7,0.72)'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.lineWidth = 9; g.strokeStyle = GOLD; g.stroke();
    g.fillStyle = '#fff'; g.beginPath();
    g.moveTo(cx, cy - 52); g.lineTo(cx + 44, cy + 6); g.lineTo(cx + 15, cy + 6); g.lineTo(cx + 15, cy + 48);
    g.lineTo(cx - 15, cy + 48); g.lineTo(cx - 15, cy + 6); g.lineTo(cx - 44, cy + 6); g.closePath(); g.fill();
    // name plate
    g.font = '600 58px Segoe UI, system-ui, sans-serif'; const tw = g.measureText(name).width;
    const pw = Math.min(w - 20, tw + 70), px = cx - pw / 2;
    g.fillStyle = 'rgba(10,9,7,0.78)'; roundRect(g, px, 236, pw, 92, 46); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, cx, 284);
    g.font = '500 40px Segoe UI, system-ui, sans-serif'; g.fillStyle = GOLD;
    g.fillText(meters < 1 ? '' : Math.round(meters) + ' m', cx, 370);
  }, 640, 400);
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
const markers = [];      // {mesh, spot}
function buildMarkers() {
  markers.forEach((m) => { around.remove(m.mesh); m.mesh.material.map.dispose(); m.mesh.material.dispose(); });
  markers.length = 0;
  const placed = [];       // angles already used, to stack markers that point the same way
  const others = neighbours(cur)
    .map((s) => ({ s, dx: s.x - cur.x, dz: -(s.y - cur.y) }))      // Blender (x, y) -> three (x, -z)
    .sort((a, b) => Math.hypot(a.dx, a.dz) - Math.hypot(b.dx, b.dz));
  for (const { s, dx, dz } of others) {
    const dist = Math.hypot(dx, dz);
    const ang = Math.atan2(dx, dz);
    const stack = placed.filter((a) => Math.abs(Math.atan2(Math.sin(a - ang), Math.cos(a - ang))) < 0.22).length;
    placed.push(ang);
    const R = THREE.MathUtils.clamp(dist * 0.55, 2.2, 4.2); // nearer rooms appear nearer
    const dir = new THREE.Vector3(dx, 0, dz).normalize();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.6),
      new THREE.MeshBasicMaterial({ map: markerTexture(s.name, dist), transparent: true, depthTest: false, toneMapped: false }));
    mesh.position.copy(dir.multiplyScalar(R)); mesh.position.y = -0.95 + stack * 0.62;   // ~0.65 m above the floor, farther rooms stacked above
    mesh.renderOrder = 10; mesh.userData.spot = s; mesh.userData.base = 1;
    around.add(mesh); markers.push({ mesh, spot: s });
  }
}

// ---------- VR menu (look down) + arrival title ----------
const menu = new THREE.Group(); around.add(menu);
let menuButtons = [];
function buildMenu() {
  menuButtons.forEach((b) => { menu.remove(b); b.material.map.dispose(); b.material.dispose(); });
  menuButtons = [];
  const n = spots.length;
  spots.forEach((s, i) => {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.06),
      new THREE.MeshBasicMaterial({ map: buttonTexture(s.name, s === cur), transparent: true, depthTest: false, toneMapped: false }));
    const col = i % 2, row = Math.floor(i / 2);
    b.position.set(n === 1 ? 0 : (col ? 0.17 : -0.17), -row * 0.075, 0);
    b.renderOrder = 20; b.userData.spot = s; b.userData.base = 1;
    menu.add(b); menuButtons.push(b);
  });
  menu.position.set(0, -0.62, -0.55); menu.rotation.x = -0.95;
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
              t: { value: 0 }, rot: { value: -Math.PI / 2 }, flip: { value: 1 } },   // calibrated against the verified orientation
  vertexShader: /* glsl */`
    out vec3 vW;
    void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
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
sphere.renderOrder = -1; sphere.frustumCulled = false; sphere.scale.setScalar(12); scene.add(sphere);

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
    sphere.scale.setScalar(dist + 7);
    markers.forEach((m) => (m.mesh.visible = false));
    const dur = THREE.MathUtils.clamp(0.75 + dist * 0.05, 0.9, 1.5) * 1000;
    await new Promise((done) => (glide = { d, start: performance.now(), dur, done }));
    glide = null;
    sphMat.uniforms.mapA.value = tex; sphMat.uniforms.t.value = 0; sphMat.uniforms.cB.value.set(0, 0, 0);
    rig.position.set(0, 0, 0); sphere.scale.setScalar(12);
  } else {
    // far jump (room list): quick fade
    fadeTarget = 1; $('fade').style.opacity = 1; await wait(320);
    sphMat.uniforms.mapA.value = await texP;
  }
  cur = s;
  buildMarkers(); buildMenu();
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
const pickables = () => [...markers.map((m) => m.mesh), ...(renderer.xr.isPresenting ? menuButtons : [])];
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
const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xc9a45c, transparent: true, opacity: 0.8 }));
  line.scale.z = 6; c.add(line); rig.add(c);
  c.addEventListener('connected', (ev) => { c.userData.gp = ev.data.gamepad; c.userData.hand = ev.data.handedness; });
  c.addEventListener('selectstart', () => { const h = c.userData.hit; if (h) go(h.userData.spot); });
  return c;
});
const tmpM = new THREE.Matrix4();
let snapReady = true;
function vrInput() {
  let hit = null;
  for (const c of controllers) {
    tmpM.identity().extractRotation(c.matrixWorld);
    ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
    ray.ray.direction.set(0, 0, -1).applyMatrix4(tmpM);
    const h = ray.intersectObjects(pickables(), false)[0];
    c.userData.hit = h ? h.object : null; if (h) hit = h.object;
    const gp = c.userData.gp;
    if (gp && gp.axes.length >= 4 && c.userData.hand === 'right') {   // right stick: snap turn
      const x = gp.axes[2];
      if (Math.abs(x) > 0.7 && snapReady) { rig.rotation.y -= Math.sign(x) * Math.PI / 6; snapReady = false; }
      if (Math.abs(x) < 0.3) snapReady = true;
    }
  }
  hovered = hit;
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
  // markers face the viewer and gently grow on hover
  for (const m of markers) {
    m.mesh.lookAt(headPos.x, m.mesh.getWorldPosition(new THREE.Vector3()).y, headPos.z);
    const target = m.mesh === hovered ? 1.15 : 1; const sc = m.mesh.scale.x + (target - m.mesh.scale.x) * Math.min(1, dt * 12);
    m.mesh.scale.setScalar(sc);
  }
  for (const b of menuButtons) { const t = b === hovered ? 1.08 : 1; b.scale.setScalar(b.scale.x + (t - b.scale.x) * Math.min(1, dt * 12)); }
  // VR menu stays below you and turns with you when you turn away
  menu.visible = xr;
  if (xr) {
    const my = menu.userData.yaw;
    if (my === undefined || Math.abs(Math.atan2(Math.sin(headYaw - my), Math.cos(headYaw - my))) > 0.9) menu.userData.yaw = headYaw;
    const y = menu.userData.yaw;
    menu.position.set(-Math.sin(y) * 0.55, -0.62, -Math.cos(y) * 0.55); menu.rotation.set(-0.95, y, 0, 'YXZ');
  }
  if (titleMesh) {
    titleT -= dt; titleMesh.visible = xr && titleT > 0;
    titleMesh.position.set(-Math.sin(headYaw) * 1.6, 0.35, -Math.cos(headYaw) * 1.6); titleMesh.rotation.set(0, headYaw, 0);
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
