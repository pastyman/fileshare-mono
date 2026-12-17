import * as THREE from 'three';

const canvas = document.getElementById('c');
const errEl = document.getElementById('err');
const attribEl = document.getElementById('attrib');
const spdEl = document.getElementById('spd');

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
attribEl.textContent = track.attribution || '© OpenStreetMap contributors';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fb4c8);
scene.fog = new THREE.Fog(0x8fb4c8, 80, 420);

const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

const hemi = new THREE.HemisphereLight(0xddeeff, 0x445544, 1.05);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2dd, 1.15);
sun.position.set(40, 80, 20);
scene.add(sun);

const positions = new Float32Array(track.vertices);
const indices = new Uint32Array(track.triangles);
const geom = new THREE.BufferGeometry();
geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
geom.setIndex(new THREE.BufferAttribute(indices, 1));
geom.computeVertexNormals();
geom.computeBoundingBox();

const roadMat = new THREE.MeshStandardMaterial({
  color: 0x2a2d31,
  roughness: 0.92,
  metalness: 0.05,
  side: THREE.DoubleSide,
});
const road = new THREE.Mesh(geom, roadMat);
scene.add(road);

// Soft ground plane under ribbon for visual context
const bb = geom.boundingBox;
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(Math.max(200, bb.max.x - bb.min.x + 80), Math.max(200, bb.max.z - bb.min.z + 80)),
  new THREE.MeshStandardMaterial({ color: 0x3d5a45, roughness: 1, metalness: 0 }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.set((bb.min.x + bb.max.x) / 2, bb.min.y - 0.4, (bb.min.z + bb.max.z) / 2);
scene.add(ground);

const car = new THREE.Group();
const body = new THREE.Mesh(
  new THREE.BoxGeometry(1.6, 0.55, 3.1),
  new THREE.MeshStandardMaterial({ color: 0xc4f04a, roughness: 0.55, metalness: 0.15 }),
);
body.position.y = 0.45;
car.add(body);
const cabin = new THREE.Mesh(
  new THREE.BoxGeometry(1.35, 0.4, 1.4),
  new THREE.MeshStandardMaterial({ color: 0x1a2220, roughness: 0.4, metalness: 0.2 }),
);
cabin.position.set(0, 0.85, -0.15);
car.add(cabin);
scene.add(car);

const spawn = track.spawn_position || [0, 23, 0];
const spawnYaw = THREE.MathUtils.degToRad(track.spawn_yaw_degrees || 0);
let pos = new THREE.Vector3(spawn[0], spawn[1], spawn[2]);
let yaw = spawnYaw;
let speed = 0;
const velocity = new THREE.Vector3();

const raycaster = new THREE.Raycaster();
const down = new THREE.Vector3(0, -1, 0);
const tmp = new THREE.Vector3();

function reset() {
  pos.set(spawn[0], spawn[1], spawn[2]);
  yaw = spawnYaw;
  speed = 0;
  velocity.set(0, 0, 0);
}

function sampleGround(x, z, fallbackY) {
  raycaster.set(tmp.set(x, fallbackY + 40, z), down);
  const hits = raycaster.intersectObject(road, false);
  return hits.length ? hits[0].point.y : fallbackY;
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

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (restartQueued) {
    restartQueued = false;
    reset();
  }

  const throttle = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0)
    - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const steer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0)
    - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
  const braking = keys.has('Space');

  const maxSpeed = 28; // m/s
  const accel = 18;
  const brake = 35;
  const drag = 2.5;

  if (braking) {
    speed -= Math.sign(speed || 1) * brake * dt;
    if (Math.abs(speed) < 0.4) speed = 0;
  } else {
    speed += throttle * accel * dt;
    speed -= Math.sign(speed) * drag * dt;
  }
  speed = THREE.MathUtils.clamp(speed, -8, maxSpeed);

  const steerRate = 1.6 * Math.min(1, Math.abs(speed) / 6);
  yaw += steer * steerRate * Math.sign(speed || throttle || 1) * dt;

  const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  pos.addScaledVector(forward, speed * dt);

  const gy = sampleGround(pos.x, pos.z, pos.y);
  pos.y = THREE.MathUtils.lerp(pos.y, gy + 0.55, 1 - Math.exp(-10 * dt));

  // Soft reset if we fall off
  if (pos.y < gy - 5 || pos.y < (bb.min.y - 20)) reset();

  car.position.copy(pos);
  car.rotation.set(0, yaw, 0);

  const camTarget = pos.clone().add(new THREE.Vector3(0, 1.2, 0));
  const camPos = pos.clone()
    .add(new THREE.Vector3(-Math.sin(yaw) * 8, 4.2, -Math.cos(yaw) * 8));
  camera.position.lerp(camPos, 1 - Math.exp(-6 * dt));
  camera.lookAt(camTarget);

  spdEl.textContent = String(Math.round(Math.abs(speed) * 3.6));
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

reset();
requestAnimationFrame(frame);
