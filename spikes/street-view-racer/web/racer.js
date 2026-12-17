import * as THREE from 'three';

const canvas = document.getElementById('c');
const errEl = document.getElementById('err');
const attribEl = document.getElementById('attrib');
const spdEl = document.getElementById('spd');
const lapEl = document.getElementById('lap');
const bestEl = document.getElementById('best');
const offEl = document.getElementById('offtrack');
const countdownEl = document.getElementById('countdown');
const mini = document.getElementById('minimap');
const mctx = mini.getContext('2d');

function fail(msg) {
  errEl.style.display = 'flex';
  errEl.textContent = msg;
  throw new Error(msg);
}

const keys = new Set();
let restartQueued = false;
addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'KeyR') restartQueued = true;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));

const res = await fetch('./track_mesh.json');
if (!res.ok) fail('Missing track_mesh.json — run pipeline/bake_road_ribbon.py first.');
const track = await res.json();
attribEl.textContent = `${track.attribution || '© OpenStreetMap'} · local bake only`;

/** @type {THREE.Vector3[]} */
const centerline = [];
for (let i = 0; i + 2 < track.centerline.length; i += 3) {
  centerline.push(new THREE.Vector3(
    track.centerline[i],
    track.centerline[i + 1],
    track.centerline[i + 2],
  ));
}
const halfWidth = track.half_width_m || 4;
const driveHalf = halfWidth - 0.25; // keep almost full ribbon width

// Cumulative arc length along centerline
const segLen = [];
const cum = [0];
for (let i = 0; i < centerline.length - 1; i++) {
  const d = centerline[i].distanceTo(centerline[i + 1]);
  segLen.push(d);
  cum.push(cum[cum.length - 1] + d);
}
const trackLen = cum[cum.length - 1];

function projectToPath(p, preferT = null) {
  // Prefer segments near expected progress so sharp corners don't snap to the wrong arm.
  let preferIdx = 0;
  if (preferT != null) {
    const target = preferT * trackLen;
    for (let i = 0; i < cum.length - 1; i++) {
      if (cum[i] <= target && target <= cum[i + 1]) { preferIdx = i; break; }
      if (i === cum.length - 2) preferIdx = i;
    }
  }
  const window = 40;
  const start = preferT == null ? 0 : Math.max(0, preferIdx - window);
  const end = preferT == null ? centerline.length - 1 : Math.min(centerline.length - 1, preferIdx + window);

  let best = null;
  for (let i = start; i < end; i++) {
    const a = centerline[i];
    const b = centerline[i + 1];
    const ab = b.clone().sub(a);
    const abLen2 = ab.lengthSq() || 1e-9;
    let t = p.clone().sub(a).dot(ab) / abLen2;
    t = THREE.MathUtils.clamp(t, 0, 1);
    const point = a.clone().lerp(b, t);
    const flat = new THREE.Vector3(p.x - point.x, 0, p.z - point.z);
    const tangent = ab.clone().setY(0);
    if (tangent.lengthSq() < 1e-8) continue;
    tangent.normalize();
    const normal = new THREE.Vector3(-tangent.z, 0, tangent.x);
    const lateral = flat.dot(normal);
    const dist = Math.hypot(flat.x, flat.z);
    // Penalize large progress jumps when we have a preference
    let score = dist;
    if (preferT != null) {
      const pt = (cum[i] + t * segLen[i]) / trackLen;
      let dProg = Math.abs(pt - preferT);
      if (dProg > 0.5) dProg = 1 - dProg; // wrap
      score += dProg * trackLen * 0.35;
    }
    if (!best || score < best.score) {
      best = {
        score,
        dist,
        t: (cum[i] + t * segLen[i]) / trackLen,
        idx: i,
        point,
        tangent,
        lateral,
      };
    }
  }
  return best || {
    dist: 0, t: 0, idx: 0, point: centerline[0].clone(),
    tangent: new THREE.Vector3(0, 0, 1), lateral: 0,
  };
}

function makeRoadTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#2c3036';
  g.fillRect(0, 0, 256, 256);
  // asphalt noise
  for (let i = 0; i < 4000; i++) {
    const a = 20 + Math.random() * 30;
    g.fillStyle = `rgba(${a},${a},${a + 4},0.35)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  // edge lines
  g.strokeStyle = '#f2efe6';
  g.lineWidth = 8;
  g.beginPath(); g.moveTo(18, 0); g.lineTo(18, 256); g.stroke();
  g.beginPath(); g.moveTo(238, 0); g.lineTo(238, 256); g.stroke();
  // center dashes
  g.strokeStyle = '#e8ff47';
  g.lineWidth = 5;
  g.setLineDash([28, 22]);
  g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 256); g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x6f93a8);
scene.fog = new THREE.FogExp2(0x6f93a8, 0.0032);

const camera = new THREE.PerspectiveCamera(58, 1, 0.15, 2500);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x3a4a38, 0.85));
const sun = new THREE.DirectionalLight(0xffe6c4, 1.35);
sun.position.set(60, 110, 30);
scene.add(sun);

const positions = new Float32Array(track.vertices);
const indices = new Uint32Array(track.triangles);
const geom = new THREE.BufferGeometry();
geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
geom.setIndex(new THREE.BufferAttribute(indices, 1));
// UVs along ribbon length / width for paint
{
  const pos = geom.attributes.position;
  const uvs = new Float32Array(pos.count * 2);
  const nPairs = Math.floor(pos.count / 2);
  for (let i = 0; i < nPairs; i++) {
    const u = (i / Math.max(1, nPairs - 1)) * (trackLen / 8);
    uvs[i * 4] = 0; uvs[i * 4 + 1] = u;
    uvs[i * 4 + 2] = 1; uvs[i * 4 + 3] = u;
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}
geom.computeVertexNormals();
geom.computeBoundingBox();

const roadTex = makeRoadTexture();
roadTex.repeat.set(1, 1);
const road = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
  map: roadTex,
  roughness: 0.88,
  metalness: 0.04,
  side: THREE.DoubleSide,
}));
scene.add(road);

// Kerbs as thin colored strips along edges
function buildKerbs() {
  const left = [];
  const right = [];
  for (let i = 0; i < centerline.length; i++) {
    let tan;
    if (i === 0) tan = centerline[1].clone().sub(centerline[0]);
    else if (i === centerline.length - 1) tan = centerline[i].clone().sub(centerline[i - 1]);
    else tan = centerline[i + 1].clone().sub(centerline[i - 1]);
    tan.y = 0; tan.normalize();
    const n = new THREE.Vector3(-tan.z, 0, tan.x);
    const p = centerline[i];
    left.push(p.clone().addScaledVector(n, halfWidth + 0.15).add(new THREE.Vector3(0, 0.04, 0)));
    right.push(p.clone().addScaledVector(n, -(halfWidth + 0.15)).add(new THREE.Vector3(0, 0.04, 0)));
  }
  const mk = (pts, color) => {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const m = new THREE.LineBasicMaterial({ color });
    return new THREE.Line(g, m);
  };
  scene.add(mk(left, 0xff4d2e));
  scene.add(mk(right, 0xff4d2e));
}
buildKerbs();

const bb = geom.boundingBox;
const groundSize = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) + 120;
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(groundSize, groundSize, 32, 32),
  new THREE.MeshStandardMaterial({ color: 0x2f4a38, roughness: 1, metalness: 0 }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.set((bb.min.x + bb.max.x) / 2, bb.min.y - 0.55, (bb.min.z + bb.max.z) / 2);
// gentle undulation
{
  const pos = ground.geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i); const y = pos.getY(i);
    pos.setZ(i, Math.sin(x * 0.03) * Math.cos(y * 0.04) * 1.2);
  }
  ground.geometry.computeVertexNormals();
}
scene.add(ground);

// Simple block “buildings” near the corridor for depth (not OSM footprints — vibe only)
const buildingMat = new THREE.MeshStandardMaterial({ color: 0x8d9490, roughness: 0.95, metalness: 0.05 });
for (let i = 0; i < centerline.length; i += 18) {
  const p = centerline[i];
  let tan = i < centerline.length - 1
    ? centerline[i + 1].clone().sub(p)
    : p.clone().sub(centerline[i - 1]);
  tan.y = 0; tan.normalize();
  const n = new THREE.Vector3(-tan.z, 0, tan.x);
  for (const side of [-1, 1]) {
    if (Math.random() < 0.35) continue;
    const h = 8 + Math.random() * 18;
    const w = 6 + Math.random() * 8;
    const d = 6 + Math.random() * 10;
    const box = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), buildingMat);
    const offset = halfWidth + 8 + Math.random() * 14;
    box.position.copy(p).addScaledVector(n, side * offset);
    box.position.y = p.y + h * 0.5 - 0.5;
    box.rotation.y = Math.atan2(tan.x, tan.z) + (Math.random() - 0.5) * 0.2;
    scene.add(box);
  }
}

function makeCar() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd6ff3d, roughness: 0.45, metalness: 0.2 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x141816, roughness: 0.35, metalness: 0.4 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.42, 3.4), bodyMat);
  body.position.y = 0.42;
  g.add(body);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.28, 0.7), bodyMat);
  nose.position.set(0, 0.38, 1.55);
  g.add(nose);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.42, 1.5), dark);
  cabin.position.set(0, 0.78, -0.15);
  g.add(cabin);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 0.35), dark);
  wing.position.set(0, 0.72, -1.55);
  g.add(wing);
  for (const [x, z] of [[-0.75, 1.05], [0.75, 1.05], [-0.75, -1.15], [0.75, -1.15]]) {
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.28, 12), dark);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x, 0.32, z);
    g.add(wheel);
  }
  return g;
}
const car = makeCar();
scene.add(car);

// Start / finish gate
{
  const start = centerline[0];
  let tan = centerline[1].clone().sub(start); tan.y = 0; tan.normalize();
  const n = new THREE.Vector3(-tan.z, 0, tan.x);
  const gate = new THREE.Group();
  for (const s of [-1, 1]) {
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 4.2, 8),
      new THREE.MeshStandardMaterial({ color: 0xf2efe6 }),
    );
    pole.position.copy(start).addScaledVector(n, s * (halfWidth + 0.6));
    pole.position.y = start.y + 2.1;
    gate.add(pole);
  }
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(halfWidth * 2 + 1.4, 0.35, 0.12),
    new THREE.MeshStandardMaterial({ color: 0xe8ff47 }),
  );
  banner.position.copy(start);
  banner.position.y = start.y + 4.0;
  banner.lookAt(start.clone().add(tan));
  gate.add(banner);
  scene.add(gate);
}

const spawn = track.spawn_position || [0, 23, 0];
let pos = new THREE.Vector3(spawn[0], spawn[1], spawn[2]);
let yaw = THREE.MathUtils.degToRad(track.spawn_yaw_degrees || 0);
let speed = 0;
let progress = 0;
let lateralOffset = 0; // metres from centerline (rail model)
let lapStartedAt = 0;
let bestLap = null;
let racing = false;
let crossedOnce = false;
let camYaw = yaw;
let shake = 0;

const raycaster = new THREE.Raycaster();
const down = new THREE.Vector3(0, -1, 0);
const tmp = new THREE.Vector3();

function sampleGround(x, z, fallbackY) {
  raycaster.set(tmp.set(x, fallbackY + 50, z), down);
  const hits = raycaster.intersectObject(road, false);
  return hits.length ? hits[0].point.y : fallbackY;
}

function snapCamera() {
  const back = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  camera.position.copy(pos).addScaledVector(back, 8.4);
  camera.position.y = pos.y + 3.6;
  camYaw = yaw;
  const look = pos.clone().add(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(12));
  look.y = pos.y + 1.2;
  camera.lookAt(look);
  camera.fov = 58;
  camera.updateProjectionMatrix();
}

function reset(withCountdown = true) {
  pos.set(spawn[0], spawn[1], spawn[2]);
  const proj = projectToPath(pos);
  yaw = Math.atan2(proj.tangent.x, proj.tangent.z);
  speed = 0;
  progress = 0;
  lateralOffset = 0;
  lapStartedAt = 0;
  racing = false;
  crossedOnce = false;
  shake = 0;
  lapEl.textContent = '—.—';
  offEl.style.display = 'none';
  // Snap pose onto rails
  {
    const sample = samplePath(0);
    pos.copy(sample.point);
    pos.y = sampleGround(pos.x, pos.z, sample.point.y);
    yaw = Math.atan2(sample.tangent.x, sample.tangent.z);
  }
  snapCamera();
  if (withCountdown) runCountdown();
}

function samplePath(t01) {
  let t = ((t01 % 1) + 1) % 1;
  const dist = t * trackLen;
  let i = 0;
  for (; i < cum.length - 1; i++) {
    if (dist <= cum[i + 1]) break;
  }
  i = Math.min(i, centerline.length - 2);
  const a = centerline[i];
  const b = centerline[i + 1];
  const local = segLen[i] > 1e-6 ? (dist - cum[i]) / segLen[i] : 0;
  const point = a.clone().lerp(b, THREE.MathUtils.clamp(local, 0, 1));
  const tangent = b.clone().sub(a).setY(0);
  if (tangent.lengthSq() < 1e-8) tangent.set(0, 0, 1);
  else tangent.normalize();
  const normal = new THREE.Vector3(-tangent.z, 0, tangent.x);
  return { point, tangent, normal, idx: i };
}

function formatTime(t) {
  if (t == null || Number.isNaN(t)) return '—.—';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m > 0 ? `${m}:${s.toFixed(2).padStart(5, '0')}` : s.toFixed(2);
}

function currentLapTime(now) {
  if (!racing || !lapStartedAt) return 0;
  return (now - lapStartedAt) / 1000;
}

async function runCountdown() {
  countdownEl.style.opacity = '1';
  snapCamera();
  for (const label of ['3', '2', '1', 'GO']) {
    countdownEl.textContent = label;
    snapCamera();
    await new Promise((r) => setTimeout(r, label === 'GO' ? 400 : 600));
  }
  countdownEl.style.opacity = '0';
  racing = true;
  lapStartedAt = performance.now();
}

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
addEventListener('resize', resize);
resize();

// Minimap prep in track local XZ
const miniPad = 18;
function drawMinimap(carPos, carYaw) {
  const w = mini.width; const h = mini.height;
  mctx.clearRect(0, 0, w, h);
  mctx.fillStyle = 'rgba(10,14,12,0.2)';
  mctx.fillRect(0, 0, w, h);
  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  for (const p of centerline) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const sx = (w - miniPad * 2) / Math.max(1, maxX - minX);
  const sz = (h - miniPad * 2) / Math.max(1, maxZ - minZ);
  const s = Math.min(sx, sz);
  const ox = (w - (maxX - minX) * s) / 2;
  const oz = (h - (maxZ - minZ) * s) / 2;
  const mapX = (x) => ox + (x - minX) * s;
  const mapZ = (z) => h - (oz + (z - minZ) * s);

  mctx.strokeStyle = '#5a635c';
  mctx.lineWidth = 6;
  mctx.lineJoin = 'round';
  mctx.beginPath();
  centerline.forEach((p, i) => {
    const x = mapX(p.x); const y = mapZ(p.z);
    if (i === 0) mctx.moveTo(x, y); else mctx.lineTo(x, y);
  });
  mctx.stroke();
  mctx.strokeStyle = '#e8ff47';
  mctx.lineWidth = 2;
  mctx.stroke();

  // car
  const cx = mapX(carPos.x); const cy = mapZ(carPos.z);
  mctx.save();
  mctx.translate(cx, cy);
  mctx.rotate(-carYaw);
  mctx.fillStyle = '#d6ff3d';
  mctx.strokeStyle = '#07100c';
  mctx.lineWidth = 2;
  mctx.beginPath();
  mctx.moveTo(0, -11); mctx.lineTo(8, 9); mctx.lineTo(-8, 9); mctx.closePath();
  mctx.fill();
  mctx.stroke();
  mctx.restore();
}

// Lightweight engine tone
let audioCtx = null;
let osc = null;
let gain = null;
function ensureAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  osc = audioCtx.createOscillator();
  gain = audioCtx.createGain();
  osc.type = 'sawtooth';
  gain.gain.value = 0;
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 900;
  osc.connect(filter); filter.connect(gain); gain.connect(audioCtx.destination);
  osc.start();
}
addEventListener('pointerdown', () => { ensureAudio(); audioCtx?.resume(); }, { once: true });
addEventListener('keydown', () => { ensureAudio(); audioCtx?.resume(); }, { once: true });

let last = performance.now();
let prevProgress = 0;

function frame(now) {
  const rawDt = Math.min(0.12, (now - last) / 1000); // real elapsed (soft GPUs can be slow)
  const dt = Math.min(0.05, rawDt); // for damping / camera only
  last = now;

  if (restartQueued) {
    restartQueued = false;
    reset(true);
  }

  const throttle = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0)
    - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const steerInput = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0)
    - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
  const braking = keys.has('Space');

  const maxSpeed = 24;
  const accel = racing ? 16 : 0;
  const brake = 38;
  const drag = 2.2;

  if (!racing) {
    speed = THREE.MathUtils.damp(speed, 0, 8, dt);
  } else if (braking) {
    speed -= Math.sign(speed || 1) * brake * rawDt;
    if (Math.abs(speed) < 0.35) speed = 0;
  } else {
    speed += throttle * accel * rawDt;
    speed -= Math.sign(speed) * (drag + Math.abs(speed) * 0.05) * rawDt;
  }
  speed = THREE.MathUtils.clamp(speed, -6, maxSpeed);

  // Rail model: advance along centerline using real elapsed time
  progress = (progress + (speed * rawDt) / trackLen + 1) % 1;
  const latRate = 7.5; // m/s of lateral shift at full steer
  lateralOffset += -steerInput * latRate * rawDt; // A = left (+)
  const wallHit = Math.abs(lateralOffset) > driveHalf;
  if (wallHit) {
    lateralOffset = THREE.MathUtils.clamp(lateralOffset, -driveHalf, driveHalf);
    speed *= 0.97;
    shake = Math.min(1, shake + dt * 4);
  } else {
    shake = Math.max(0, shake - dt * 2.5);
  }

  const sample = samplePath(progress);
  pos.copy(sample.point).addScaledVector(sample.normal, lateralOffset);
  const gy = sampleGround(pos.x, pos.z, sample.point.y);
  pos.y = THREE.MathUtils.damp(pos.y, gy + 0.02, 14, dt);

  const desiredYaw = Math.atan2(sample.tangent.x, sample.tangent.z);
  // Blend a little steer lean into visual yaw
  const visualYaw = desiredYaw - steerInput * 0.12;
  let dy = visualYaw - yaw;
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  yaw += dy * Math.min(1, dt * 10);

  offEl.style.display = wallHit && Math.abs(speed) > 8 ? 'block' : 'none';

  if (racing) {
    const lt = currentLapTime(now);
    lapEl.textContent = formatTime(lt);
    if (crossedOnce && prevProgress > 0.88 && progress < 0.08 && Math.abs(speed) > 2) {
      if (bestLap == null || lt < bestLap) {
        bestLap = lt;
        bestEl.textContent = formatTime(bestLap);
      }
      lapStartedAt = now;
    }
    if (progress > 0.12) crossedOnce = true;
  }
  prevProgress = progress;

  car.position.copy(pos);
  const lean = THREE.MathUtils.clamp(-steerInput * 0.18 - lateralOffset * 0.02, -0.25, 0.25);
  car.rotation.set(0, yaw, lean);

  // Camera — stable chase
  camYaw = THREE.MathUtils.damp(camYaw, yaw, 7, dt);
  const look = pos.clone().add(new THREE.Vector3(Math.sin(camYaw), 0, Math.cos(camYaw)).multiplyScalar(12));
  look.y = pos.y + 1.15;
  const back = new THREE.Vector3(-Math.sin(camYaw), 0, -Math.cos(camYaw));
  const camPos = pos.clone().addScaledVector(back, 8.2 + Math.abs(speed) * 0.05);
  camPos.y = pos.y + 3.55;
  if (shake > 0.05) {
    camPos.x += (Math.random() - 0.5) * shake * 0.12;
    camPos.y += (Math.random() - 0.5) * shake * 0.08;
  }
  camera.position.lerp(camPos, 1 - Math.exp(-9 * dt));
  camera.lookAt(look);
  camera.fov = THREE.MathUtils.damp(camera.fov, 57 + Math.abs(speed) * 0.28, 5, dt);
  camera.updateProjectionMatrix();

  // Audio
  if (gain && osc && audioCtx) {
    const target = racing ? 0.015 + Math.abs(speed) / maxSpeed * 0.04 : 0;
    gain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.05);
    osc.frequency.setTargetAtTime(70 + Math.abs(speed) * 12, audioCtx.currentTime, 0.08);
  }

  spdEl.textContent = String(Math.round(Math.abs(speed) * 3.6));
  drawMinimap(pos, yaw);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

reset(true);
requestAnimationFrame(frame);
