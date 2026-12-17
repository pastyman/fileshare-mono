/**
 * Browser-side OSM centerline → local track_mesh.json (same shape as pipeline bake).
 * DEM via OpenTopoData Mapzen; falls back to synthetic grade if blocked/unavailable.
 * No Google tiles / Street View.
 */

const R_EARTH = 6371000;
const ATTR = '© OpenStreetMap contributors (ODbL 1.0) · OSRM routing · Open-Meteo elevation';

export function haversineM(a, b) {
  const toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR;
  const dLon = (b[0] - a[0]) * toR;
  const lat1 = a[1] * toR;
  const lat2 = b[1] * toR;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

export function pathLengthM(lonlat) {
  let d = 0;
  for (let i = 0; i < lonlat.length - 1; i++) d += haversineM(lonlat[i], lonlat[i + 1]);
  return d;
}

export function resamplePolyline(lonlat, spacingM = 2) {
  if (lonlat.length < 2) return lonlat.slice();
  const seg = [];
  for (let i = 0; i < lonlat.length - 1; i++) seg.push(haversineM(lonlat[i], lonlat[i + 1]));
  const cum = [0];
  for (const s of seg) cum.push(cum[cum.length - 1] + s);
  const total = cum[cum.length - 1];
  if (total < spacingM) return lonlat.slice();
  const samples = [];
  for (let s = 0; s < total; s += spacingM) samples.push(s);
  if (samples[samples.length - 1] < total - 1e-6) samples.push(total);
  const out = [];
  for (const s of samples) {
    let j = 0;
    while (j < seg.length - 1 && cum[j + 1] < s) j++;
    const t = seg[j] < 1e-9 ? 0 : (s - cum[j]) / seg[j];
    out.push([
      lonlat[j][0] * (1 - t) + lonlat[j + 1][0] * t,
      lonlat[j][1] * (1 - t) + lonlat[j + 1][1] * t,
    ]);
  }
  return out;
}

function lonlatToLocalEn(lonlat, origin) {
  const [lon0, lat0] = origin;
  const mLat = 111320;
  const mLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  return lonlat.map(([lon, lat]) => [(lon - lon0) * mLon, (lat - lat0) * mLat]);
}

async function fetchElevations(lonlat, stride = 10, onProgress) {
  // Open-Meteo elevation (browser CORS). Not Google.
  const n = lonlat.length;
  const sampleIdx = [];
  for (let i = 0; i < n; i += Math.max(1, stride)) sampleIdx.push(i);
  if (sampleIdx[sampleIdx.length - 1] !== n - 1) sampleIdx.push(n - 1);

  const sampleElev = new Array(sampleIdx.length).fill(0);
  const batch = 80;
  for (let i = 0; i < sampleIdx.length; i += batch) {
    const slice = sampleIdx.slice(i, i + batch);
    const lats = slice.map((idx) => lonlat[idx][1].toFixed(6)).join(',');
    const lons = slice.map((idx) => lonlat[idx][0].toFixed(6)).join(',');
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Elevation HTTP ${res.status}`);
    const payload = await res.json();
    const elevs = payload.elevation;
    if (!Array.isArray(elevs) || elevs.length !== slice.length) {
      throw new Error('Elevation response incomplete');
    }
    elevs.forEach((e, k) => {
      sampleElev[i + k] = e == null ? 0 : Number(e);
    });
    if (onProgress) onProgress(Math.min(1, (i + batch) / sampleIdx.length) * 0.7);
  }

  const elev = new Array(n);
  for (let i = 0; i < n; i++) {
    let a = 0;
    while (a < sampleIdx.length - 2 && sampleIdx[a + 1] < i) a++;
    const i0 = sampleIdx[a];
    const i1 = sampleIdx[a + 1];
    const t = i1 === i0 ? 0 : (i - i0) / (i1 - i0);
    elev[i] = sampleElev[a] * (1 - t) + sampleElev[a + 1] * t;
  }
  return elev;
}

function syntheticElev(n) {
  const elev = [];
  for (let i = 0; i < n; i++) {
    const s = (i / Math.max(1, n - 1)) * Math.PI * 2;
    elev.push(18 + 2.2 * Math.sin(s));
  }
  return elev;
}

function smoothElev(elev, size = 5) {
  if (elev.length < size) return elev.slice();
  const half = Math.floor(size / 2);
  const out = new Array(elev.length);
  for (let i = 0; i < elev.length; i++) {
    let sum = 0;
    let c = 0;
    for (let k = -half; k <= half; k++) {
      const j = Math.max(0, Math.min(elev.length - 1, i + k));
      sum += elev[j];
      c++;
    }
    out[i] = sum / c;
  }
  return out;
}

/**
 * @param {number[][]} lonlat [lon,lat][]
 * @param {{ name?: string, halfWidth?: number, spacing?: number, onProgress?: (t:number, msg:string)=>void }} opts
 */
export async function bakeTrackFromLonLat(lonlat, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const spacing = opts.spacing ?? 2;
  const halfWidth = opts.halfWidth ?? 4;
  const name = opts.name || 'Custom OSM route';

  onProgress(0.05, 'Resampling centerline…');
  let samples = resamplePolyline(lonlat, spacing);
  if (samples.length < 2) throw new Error('Route too short to bake.');

  // Cap points for browser perf (~6 km @ 2 m)
  const maxPts = 3200;
  if (samples.length > maxPts) {
    const step = Math.ceil(samples.length / maxPts);
    samples = samples.filter((_, i) => i % step === 0 || i === samples.length - 1);
  }

  onProgress(0.15, 'Sampling DEM…');
  let elev;
  let demNote = 'Open-Meteo elevation';
  try {
    elev = await fetchElevations(samples, 10, (t) => onProgress(0.15 + t * 0.55, 'Sampling DEM…'));
    elev = smoothElev(elev, 5);
  } catch (err) {
    console.warn('DEM unavailable, synthetic grade:', err);
    elev = syntheticElev(samples.length);
    demNote = 'synthetic grade (DEM unavailable)';
  }

  onProgress(0.85, 'Building local mesh…');
  const origin = samples[0];
  const en = lonlatToLocalEn(samples, origin);

  const center = [];
  for (let i = 0; i < en.length; i++) {
    center.push(en[i][0], elev[i], en[i][1]);
  }

  const verts = [];
  const tris = [];
  for (let i = 0; i < en.length; i++) {
    let tx; let tz;
    if (i === 0) {
      tx = en[1][0] - en[0][0];
      tz = en[1][1] - en[0][1];
    } else if (i === en.length - 1) {
      tx = en[i][0] - en[i - 1][0];
      tz = en[i][1] - en[i - 1][1];
    } else {
      tx = en[i + 1][0] - en[i - 1][0];
      tz = en[i + 1][1] - en[i - 1][1];
    }
    const len = Math.hypot(tx, tz) || 1;
    tx /= len; tz /= len;
    const lx = -tz * halfWidth;
    const lz = tx * halfWidth;
    verts.push(en[i][0] + lx, elev[i], en[i][1] + lz);
    verts.push(en[i][0] - lx, elev[i], en[i][1] - lz);
  }
  for (let i = 0; i < en.length - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    tris.push(a, c, b, b, c, d);
  }

  const fwdX = center[3] - center[0];
  const fwdZ = center[5] - center[2];
  const yaw = (Math.atan2(fwdX, fwdZ) * 180) / Math.PI;

  const round4 = (arr) => arr.map((v) => Math.round(v * 10000) / 10000);

  onProgress(1, 'Done');
  return {
    name,
    attribution: ATTR,
    osm_way_ids: [],
    origin_lonlat: [origin[0], origin[1]],
    half_width_m: halfWidth,
    vertex_count: verts.length / 3,
    triangle_count: tris.length / 3,
    vertices: round4(verts),
    triangles: tris,
    centerline: round4(center),
    // WGS84 samples for Cesium photoreal georeference [lon,lat,elev_m] flat
    centerline_lonlat: samples.flatMap((p, i) => [
      Math.round(p[0] * 1e7) / 1e7,
      Math.round(p[1] * 1e7) / 1e7,
      Math.round(elev[i] * 100) / 100,
    ]),
    spawn_position: [center[0], center[1] + 1, center[2]],
    spawn_yaw_degrees: yaw,
    length_m: pathLengthM(samples),
    dem: demNote,
    notes: 'OSM route + DEM for drive path. Photoreal scenery is streamed live (not baked).',
  };
}

export const TRACK_STORAGE_KEY = 'svr_track_mesh_v1';

export function saveTrackForDrive(track) {
  sessionStorage.setItem(TRACK_STORAGE_KEY, JSON.stringify(track));
}

export function loadStoredTrack() {
  const raw = sessionStorage.getItem(TRACK_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearStoredTrack() {
  sessionStorage.removeItem(TRACK_STORAGE_KEY);
}
