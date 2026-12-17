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

/** Path-frame helpers shared by road, bed, shoulders, terrain. */
function pathFrame(i) {
  const n = centerline.length;
  let tan;
  if (i <= 0) tan = centerline[1].clone().sub(centerline[0]);
  else if (i >= n - 1) tan = centerline[n - 1].clone().sub(centerline[n - 2]);
  else {
    const t0 = centerline[i].clone().sub(centerline[i - 1]).setY(0).normalize();
    const t1 = centerline[i + 1].clone().sub(centerline[i]).setY(0).normalize();
    tan = t0.add(t1);
  }
  tan.y = 0;
  if (tan.lengthSq() < 1e-8) tan.set(0, 0, 1);
  else tan.normalize();
  const normal = new THREE.Vector3(-tan.z, 0, tan.x);
  return { point: centerline[i], tangent: tan, normal };
}

/** Soft-capped miter offset so sharp OSM corners don't spike. */
function miterOffset(i, halfW) {
  const n = centerline.length;
  if (i === 0 || i === n - 1) {
    return pathFrame(i).normal.clone().multiplyScalar(halfW);
  }
  const t0 = centerline[i].clone().sub(centerline[i - 1]).setY(0).normalize();
  const t1 = centerline[i + 1].clone().sub(centerline[i]).setY(0).normalize();
  const n0 = new THREE.Vector3(-t0.z, 0, t0.x);
  const n1 = new THREE.Vector3(-t1.z, 0, t1.x);
  const m = n0.clone().add(n1);
  if (m.lengthSq() < 1e-8) return n0.multiplyScalar(halfW);
  m.normalize();
  const dot = THREE.MathUtils.clamp(n0.dot(m), 0.88, 1);
  return m.multiplyScalar(halfW / dot);
}

/** Mitered ribbon; vertex Y from heightFn(x,z) so layers share one surface. */
function buildRibbon(halfW, heightFn) {
  const n = centerline.length;
  const left = new Array(n);
  const right = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = centerline[i];
    const offset = miterOffset(i, halfW);
    const lx = p.x + offset.x;
    const lz = p.z + offset.z;
    const rx = p.x - offset.x;
    const rz = p.z - offset.z;
    left[i] = new THREE.Vector3(lx, heightFn(lx, lz, p.y), lz);
    right[i] = new THREE.Vector3(rx, heightFn(rx, rz, p.y), rz);
  }
  const positions = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  for (let i = 0; i < n; i++) {
    const u = (i / Math.max(1, n - 1)) * (trackLen / 8);
    positions[i * 6] = left[i].x; positions[i * 6 + 1] = left[i].y; positions[i * 6 + 2] = left[i].z;
    positions[i * 6 + 3] = right[i].x; positions[i * 6 + 4] = right[i].y; positions[i * 6 + 5] = right[i].z;
    uvs[i * 4] = 0; uvs[i * 4 + 1] = u;
    uvs[i * 4 + 2] = 1; uvs[i * 4 + 3] = u;
  }
  const indices = [];
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2; const b = a + 1; const c = a + 2; const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingBox();
  return { geom: g, left, right };
}

/**
 * Per-segment side strips (no cross-corner miter). Skips sharp bends and
 * strips that fold into the asphalt (overlapping loop arms / hairpins).
 */
function buildSideStrips(innerHalf, outerHalf, heightFn, material) {
  const n = centerline.length;
  const positions = [];
  const indices = [];
  let v = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = pathFrame(i);
    const b = pathFrame(i + 1);
    if (a.tangent.dot(b.tangent) < 0.62) continue;
    for (const side of [-1, 1]) {
      const i0x = a.point.x + a.normal.x * side * innerHalf;
      const i0z = a.point.z + a.normal.z * side * innerHalf;
      const o0x = a.point.x + a.normal.x * side * outerHalf;
      const o0z = a.point.z + a.normal.z * side * outerHalf;
      const i1x = b.point.x + b.normal.x * side * innerHalf;
      const i1z = b.point.z + b.normal.z * side * innerHalf;
      const o1x = b.point.x + b.normal.x * side * outerHalf;
      const o1z = b.point.z + b.normal.z * side * outerHalf;
      // Mid-outer sample: if it projects inside the road, this strip folded in
      const mx = (o0x + o1x) * 0.5;
      const mz = (o0z + o1z) * 0.5;
      const folded = localPathSample(mx, mz);
      if (Math.abs(folded.lateral) < innerHalf + 0.35) continue;

      const y = (x, z, py) => heightFn(x, z, py);
      positions.push(
        i0x, y(i0x, i0z, a.point.y), i0z,
        o0x, y(o0x, o0z, a.point.y), o0z,
        i1x, y(i1x, i1z, b.point.y), i1z,
        o1x, y(o1x, o1z, b.point.y), o1z,
      );
      if (side > 0) indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      else indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      v += 4;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

const bbPad = 90;
let worldMinX = Infinity; let worldMaxX = -Infinity;
let worldMinZ = Infinity; let worldMaxZ = -Infinity;
for (const p of centerline) {
  worldMinX = Math.min(worldMinX, p.x); worldMaxX = Math.max(worldMaxX, p.x);
  worldMinZ = Math.min(worldMinZ, p.z); worldMaxZ = Math.max(worldMaxZ, p.z);
}
worldMinX -= bbPad; worldMaxX += bbPad;
worldMinZ -= bbPad; worldMaxZ += bbPad;

/** Closest centerline sample in XZ — used for coloring / setback checks. */
function nearestCenterline(x, z) {
  let bestI = 0;
  let bestD = Infinity;
  for (let i = 0; i < centerline.length; i++) {
    const dx = centerline[i].x - x;
    const dz = centerline[i].z - z;
    const d = dx * dx + dz * dz;
    if (d < bestD) { bestD = d; bestI = i; }
  }
  const fr = pathFrame(bestI);
  const lateral = (x - fr.point.x) * fr.normal.x + (z - fr.point.z) * fr.normal.z;
  return { point: fr.point, dist: Math.sqrt(bestD), lateral, tangent: fr.tangent, normal: fr.normal, idx: bestI };
}

/** Path sample biased to the nearest centerline arm (loop-safe). */
function localPathSample(x, z) {
  const near = nearestCenterline(x, z);
  const preferT = cum[near.idx] / trackLen;
  return projectToPath(new THREE.Vector3(x, 0, z), preferT);
}

/**
 * Shared surface height for road stack, shoulders, and building feet.
 * Near the ribbon: DEM along path. Farther: soft regional roll.
 */
function terrainHeight(x, z) {
  const proj = localPathSample(x, z);
  const roadY = proj.point.y;
  const lat = Math.abs(proj.lateral);
  const mid = centerline[Math.floor(centerline.length / 2)];
  const regional = mid.y
    + Math.sin(x * 0.012) * 1.4
    + Math.cos(z * 0.01) * 1.1
    + Math.sin((x + z) * 0.008) * 0.8;

  // Full street corridor (asphalt + kerb + sidewalk) locked to DEM
  const corridor = halfWidth + 4.0;
  const blendEnd = halfWidth + 42;
  if (lat <= corridor) return roadY;
  if (lat >= blendEnd) return regional;
  const u = (lat - corridor) / (blendEnd - corridor);
  const s = u * u * (3 - 2 * u);
  return THREE.MathUtils.lerp(roadY, regional, s);
}

/**
 * Grass mesh only: carve under asphalt so grid faces never poke through,
 * then rise to meet the sidewalk outer edge (no ditch under the verge).
 */
function grassMeshHeight(x, z) {
  const proj = localPathSample(x, z);
  const base = terrainHeight(x, z);
  const lat = Math.abs(proj.lateral);
  const asphalt = halfWidth + 0.2;
  const meet = halfWidth + 2.7;
  if (lat <= asphalt) return base - 0.65;
  if (lat <= meet) {
    const u = (lat - asphalt) / (meet - asphalt);
    return base - 0.65 * (1 - u) * (1 - u);
  }
  return base;
}

function buildTerrain() {
  // Dense enough that corridor verts hit the DEM bed under the road
  const segs = 192;
  const geo = new THREE.PlaneGeometry(
    worldMaxX - worldMinX,
    worldMaxZ - worldMinZ,
    segs,
    segs,
  );
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const cx = (worldMinX + worldMaxX) / 2;
  const cz = (worldMinZ + worldMaxZ) / 2;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + cx;
    const z = pos.getZ(i) + cz;
    pos.setXYZ(i, x, grassMeshHeight(x, z), z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x3a5540,
    roughness: 0.98,
    metalness: 0,
    flatShading: false,
  });
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const lat = Math.abs(nearestCenterline(pos.getX(i), pos.getZ(i)).lateral);
    const verge = lat < halfWidth + 5;
    const g = verge ? 0.38 : 0.32 + (Math.sin(pos.getX(i) * 0.05) * 0.04);
    colors[i * 3] = verge ? 0.22 : 0.16 + g * 0.12;
    colors[i * 3 + 1] = 0.26 + g;
    colors[i * 3 + 2] = verge ? 0.18 : 0.18 + g * 0.08;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  mat.vertexColors = true;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}
scene.add(buildTerrain());

// Exact DEM road-bed under asphalt (guarantees land meets track even if
// the coarse terrain grid misses a corridor sample).
const roadLift = 0.12;

/** Asphalt as per-segment quads (butt joins) — avoids miter black shards at OSM corners. */
function buildRoadSegments(halfW, heightFn, material) {
  const n = centerline.length;
  const positions = [];
  const uvs = [];
  const indices = [];
  let v = 0;
  let dist = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = pathFrame(i);
    const b = pathFrame(i + 1);
    const seg = a.point.distanceTo(b.point);
    const l0x = a.point.x + a.normal.x * halfW;
    const l0z = a.point.z + a.normal.z * halfW;
    const r0x = a.point.x - a.normal.x * halfW;
    const r0z = a.point.z - a.normal.z * halfW;
    const l1x = b.point.x + b.normal.x * halfW;
    const l1z = b.point.z + b.normal.z * halfW;
    const r1x = b.point.x - b.normal.x * halfW;
    const r1z = b.point.z - b.normal.z * halfW;
    const y = (x, z, py) => heightFn(x, z, py);
    positions.push(
      l0x, y(l0x, l0z, a.point.y), l0z,
      r0x, y(r0x, r0z, a.point.y), r0z,
      l1x, y(l1x, l1z, b.point.y), l1z,
      r1x, y(r1x, r1z, b.point.y), r1z,
    );
    const u0 = dist / 8;
    const u1 = (dist + seg) / 8;
    uvs.push(0, u0, 1, u0, 0, u1, 1, u1);
    indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    v += 4;
    dist += seg;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingBox();
  return new THREE.Mesh(g, material);
}

const roadTex = makeRoadTexture();
roadTex.repeat.set(1, 1);
const road = buildRoadSegments(
  halfWidth,
  (x, z) => terrainHeight(x, z) + roadLift,
  new THREE.MeshStandardMaterial({
    map: roadTex,
    roughness: 0.88,
    metalness: 0.04,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  }),
);
road.renderOrder = 2;
scene.add(road);
const geom = road.geometry;

// Continuous kerb + sidewalk strips, per-segment so corners don't tear
const kerbMat = new THREE.MeshStandardMaterial({
  color: 0xff5a2e, roughness: 0.55, metalness: 0.08, side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
});
const walkMat = new THREE.MeshStandardMaterial({
  color: 0xb0b4ab, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});
const kerbs = buildSideStrips(
  halfWidth,
  halfWidth + 0.55,
  (x, z) => terrainHeight(x, z) + roadLift + 0.12,
  kerbMat,
);
kerbs.renderOrder = 3;
scene.add(kerbs);
const walks = buildSideStrips(
  halfWidth + 0.55,
  halfWidth + 2.6,
  (x, z) => terrainHeight(x, z) + roadLift + 0.03,
  walkMat,
);
walks.renderOrder = 3;
scene.add(walks);

/** Buildings planted on the draped terrain (bases flush with land). */
function buildCityBlocks() {
  const mats = [
    new THREE.MeshStandardMaterial({ color: 0x8a8f88, roughness: 0.92, metalness: 0.05 }),
    new THREE.MeshStandardMaterial({ color: 0x7a827c, roughness: 0.9, metalness: 0.04 }),
    new THREE.MeshStandardMaterial({ color: 0x949088, roughness: 0.93, metalness: 0.04 }),
    new THREE.MeshStandardMaterial({ color: 0x6e7570, roughness: 0.95, metalness: 0.03 }),
  ];
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x1c2428, roughness: 0.35, metalness: 0.2, emissive: 0x0a1014, emissiveIntensity: 0.15,
  });
  const group = new THREE.Group();
  const rng = (s) => {
    let x = Math.sin(s * 127.1) * 43758.5453;
    return x - Math.floor(x);
  };

  const minSetback = halfWidth + 6.5; // past sidewalk
  for (let i = 8; i < centerline.length - 8; i += 12) {
    const fr = pathFrame(i);
    const tan = fr.tangent;
    const n = fr.normal;
    for (const side of [-1, 1]) {
      const seed = i * 17 + (side > 0 ? 3 : 9);
      if (rng(seed) < 0.22) continue;
      const offset = minSetback + 1.5 + rng(seed + 1) * 14;
      const bx = fr.point.x + n.x * side * offset;
      const bz = fr.point.z + n.z * side * offset;
      const near = projectToPath(new THREE.Vector3(bx, 0, bz));
      if (Math.abs(near.lateral) < minSetback) continue;

      const h = 7 + rng(seed + 2) * 16;
      const w = 5.5 + rng(seed + 3) * 7;
      const d = 5.5 + rng(seed + 4) * 9;
      // Deep sink + grass plinth so coarse terrain never leaves a float gap
      const groundY = terrainHeight(bx, bz) - 1.4;
      const mat = mats[Math.floor(rng(seed + 5) * mats.length)];
      const yaw = Math.atan2(tan.x, tan.z) + (rng(seed + 6) - 0.5) * 0.12;

      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.6, 2.8, d + 0.6),
        new THREE.MeshStandardMaterial({ color: 0x3a5540, roughness: 1, metalness: 0 }),
      );
      plinth.position.set(bx, groundY + 0.3, bz);
      plinth.rotation.y = yaw;
      group.add(plinth);

      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      body.position.set(bx, groundY + h * 0.5, bz);
      body.rotation.y = yaw;
      group.add(body);

      const face = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.72, h * 0.55, 0.12),
        windowMat,
      );
      face.position.set(bx, groundY + h * 0.52, bz);
      face.rotation.y = body.rotation.y;
      face.translateZ(side > 0 ? d * 0.51 : -d * 0.51);
      group.add(face);

      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.3, 0.25, d + 0.3),
        mats[0],
      );
      roof.position.set(bx, groundY + h + 0.05, bz);
      roof.rotation.y = body.rotation.y;
      group.add(roof);
    }
  }
  scene.add(group);
}
buildCityBlocks();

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
    pole.position.copy(start).addScaledVector(n, s * (halfWidth + 2.4));
    pole.position.y = terrainHeight(pole.position.x, pole.position.z) + 2.1;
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
  raycaster.set(tmp.set(x, (fallbackY ?? 30) + 50, z), down);
  const hits = raycaster.intersectObject(road, false);
  if (hits.length) return hits[0].point.y;
  return terrainHeight(x, z);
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
