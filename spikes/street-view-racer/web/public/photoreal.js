import { loadStoredTrack, clearStoredTrack, bakeTrackFromLonLat } from './bake.js';
import { loadTileCredentials, saveLocalCredentials } from './keys.js';

const errEl = document.getElementById('err');
const gateEl = document.getElementById('gate');
const titleEl = document.getElementById('trackTitle');
const modeLine = document.getElementById('modeLine');
const spdEl = document.getElementById('spd');
const lapEl = document.getElementById('lap');
const bestEl = document.getElementById('best');
const offEl = document.getElementById('offtrack');
const countdownEl = document.getElementById('countdown');
const camBadge = document.getElementById('camBadge');
const ionIn = document.getElementById('ionIn');
const googleIn = document.getElementById('googleIn');
const gateErr = document.getElementById('gateErr');

/** @type {import('cesium').Viewer | null} */
let activeViewer = null;

function fail(msg) {
  errEl.style.display = 'flex';
  errEl.innerHTML = `${msg}<br/><a href="./index.html">Plan a route</a>`;
  throw new Error(msg);
}

function showGateError(msg) {
  if (gateErr) {
    gateErr.style.display = 'block';
    gateErr.textContent = msg;
  }
  modeLine.textContent = msg;
  modeLine.style.color = 'var(--warn)';
}

function clearGateError() {
  if (gateErr) {
    gateErr.style.display = 'none';
    gateErr.textContent = '';
  }
}

function destroyViewer() {
  try {
    activeViewer?.destroy?.();
  } catch {
    /* ignore */
  }
  activeViewer = null;
  const el = document.getElementById('cesiumContainer');
  if (el) el.innerHTML = '';
}

/** @returns {Promise<{name:string, half_width_m:number, centerline_lonlat:number[], length_m?:number}>} */
async function loadTrack() {
  const params = new URLSearchParams(location.search);
  const wantSample = params.get('sample') === '1';
  if (wantSample) clearStoredTrack();

  let track = wantSample ? null : loadStoredTrack();
  if (track?.centerline_lonlat?.length >= 6) return track;

  if (wantSample || !track) {
    const geo = await fetch('./sample_route.geojson').then((r) => {
      if (!r.ok) throw new Error('Missing sample_route.geojson');
      return r.json();
    });
    const coords = geo.features[0].geometry.coordinates.map((c) => [c[0], c[1]]);
    track = await bakeTrackFromLonLat(coords, {
      name: geo.features[0].properties?.name || 'Kensington sample loop',
    });
    return track;
  }

  // Legacy ENU-only track — rebuild lonlat from origin if possible is lossy; force replan
  fail('This route has no geodetic centerline. Plan it again from the map, then Bake & drive (photoreal).');
}

function pathFromTrack(track) {
  const flat = track.centerline_lonlat;
  const pts = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    pts.push({ lon: flat[i], lat: flat[i + 1], elev: flat[i + 2] });
  }
  const seg = [];
  const cum = [0];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = Cesium.Cartesian3.fromDegrees(pts[i].lon, pts[i].lat, pts[i].elev);
    const b = Cesium.Cartesian3.fromDegrees(pts[i + 1].lon, pts[i + 1].lat, pts[i + 1].elev);
    const d = Cesium.Cartesian3.distance(a, b);
    seg.push(d);
    cum.push(cum[cum.length - 1] + d);
  }
  return { pts, seg, cum, length: cum[cum.length - 1], halfWidth: track.half_width_m || 4 };
}

function samplePath(path, t01) {
  let t = ((t01 % 1) + 1) % 1;
  const dist = t * path.length;
  let i = 0;
  for (; i < path.cum.length - 1; i++) {
    if (dist <= path.cum[i + 1]) break;
  }
  i = Math.min(i, path.pts.length - 2);
  const local = path.seg[i] > 1e-6 ? (dist - path.cum[i]) / path.seg[i] : 0;
  const a = path.pts[i];
  const b = path.pts[i + 1];
  const lon = a.lon + (b.lon - a.lon) * local;
  const lat = a.lat + (b.lat - a.lat) * local;
  const elev = a.elev + (b.elev - a.elev) * local;
  const geodetic = new Cesium.Cartographic(
    Cesium.Math.toRadians(lon),
    Cesium.Math.toRadians(lat),
    elev,
  );
  // Tangent in EN frame
  const mLat = 111320;
  const mLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
  let east = (b.lon - a.lon) * mLon;
  let north = (b.lat - a.lat) * mLat;
  const len = Math.hypot(east, north) || 1;
  east /= len; north /= len;
  const heading = Math.atan2(east, north); // 0 = north
  const normalE = -north;
  const normalN = east;
  return { lon, lat, elev, geodetic, heading, normalE, normalN, t, idx: i };
}

function projectToPath(path, lon, lat, preferT) {
  let preferIdx = 0;
  if (preferT != null) {
    const target = preferT * path.length;
    for (let i = 0; i < path.cum.length - 1; i++) {
      if (path.cum[i] <= target && target <= path.cum[i + 1]) { preferIdx = i; break; }
      if (i === path.cum.length - 2) preferIdx = i;
    }
  }
  const window = 50;
  const start = preferT == null ? 0 : Math.max(0, preferIdx - window);
  const end = preferT == null ? path.pts.length - 1 : Math.min(path.pts.length - 1, preferIdx + window);
  const mLat = 111320;
  let best = null;
  for (let i = start; i < end; i++) {
    const a = path.pts[i];
    const b = path.pts[i + 1];
    const mLon = 111320 * Math.cos(Cesium.Math.toRadians((a.lat + b.lat) * 0.5));
    const ax = 0; const ay = 0;
    const bx = (b.lon - a.lon) * mLon;
    const by = (b.lat - a.lat) * mLat;
    const px = (lon - a.lon) * mLon;
    const py = (lat - a.lat) * mLat;
    const ab2 = bx * bx + by * by || 1e-9;
    let u = (px * bx + py * by) / ab2;
    u = Math.max(0, Math.min(1, u));
    const qx = ax + bx * u;
    const qy = ay + by * u;
    const dx = px - qx;
    const dy = py - qy;
    const dist = Math.hypot(dx, dy);
    const tanLen = Math.hypot(bx, by) || 1;
    const tx = bx / tanLen; const ty = by / tanLen;
    const nx = -ty; const ny = tx;
    const lateral = dx * nx + dy * ny;
    let score = dist;
    if (preferT != null) {
      const pt = (path.cum[i] + u * path.seg[i]) / path.length;
      let dProg = Math.abs(pt - preferT);
      if (dProg > 0.5) dProg = 1 - dProg;
      score += dProg * path.length * 0.35;
    }
    if (!best || score < best.score) {
      best = {
        score, dist, lateral,
        t: (path.cum[i] + u * path.seg[i]) / path.length,
        lon: a.lon + (b.lon - a.lon) * u,
        lat: a.lat + (b.lat - a.lat) * u,
        elev: a.elev + (b.elev - a.elev) * u,
        heading: Math.atan2(tx, ty),
        normalE: nx, normalN: ny,
      };
    }
  }
  return best;
}

function disableDynamicEnvMaps(tileset) {
  // Dynamic env maps sync lighting through skyAtmosphere/globe; with
  // globe:false that path throws setDynamicLighting is not a function.
  try {
    if (tileset.environmentMapManager) tileset.environmentMapManager.enabled = false;
  } catch {
    /* ignore */
  }
}

async function addTileset(viewer, tileset, label) {
  viewer.scene.primitives.add(tileset);
  disableDynamicEnvMaps(tileset);
  // Required for clamp-to-tiles / height sampling against photoreal meshes
  try {
    tileset.enableCollision = true;
  } catch {
    /* ignore */
  }
  return { tileset, label };
}

async function ensureTileset(viewer, creds) {
  const errors = [];

  // Prefer Cesium ion helper first (sets enableCollision). Never set
  // GoogleMaps.defaultApiKey first — that hits tile.googleapis.com and 403s.
  if (creds.ion) {
    Cesium.Ion.defaultAccessToken = creds.ion;
    try {
      const tileset = await Cesium.createGooglePhotorealistic3DTileset({
        onlyUsingWithGoogleGeocoder: true,
      });
      return addTileset(viewer, tileset, 'Google Photorealistic 3D Tiles via Cesium ion (streamed)');
    } catch (err) {
      console.warn('ion createGooglePhotorealistic3DTileset failed:', err);
      errors.push('Cesium ion Google Photorealistic helper failed');
    }
    try {
      const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(2275207);
      return addTileset(viewer, tileset, 'Cesium ion Photorealistic 3D Tiles (streamed)');
    } catch (err) {
      console.warn('Ion asset 2275207 failed:', err);
      errors.push('Cesium ion asset 2275207 failed (enable Photorealistic 3D Tiles on the token)');
    }
  }

  if (creds.google) {
    try {
      const tileset = await Cesium.createGooglePhotorealistic3DTileset({
        key: creds.google,
        onlyUsingWithGoogleGeocoder: true,
      });
      return addTileset(viewer, tileset, 'Google Photorealistic 3D Tiles (streamed)');
    } catch (err) {
      console.warn('Google Map Tiles API tileset failed:', err);
      errors.push(
        'Google Map Tiles API failed — enable Map Tiles API and allow this site as an HTTP referrer',
      );
    }
  }

  throw new Error(
    errors.length
      ? errors.join(' · ')
      : 'Could not load Photorealistic 3D Tiles. Add CESIUM_ION_ACCESS_TOKEN (preferred) or a Google Maps key with Map Tiles API.',
  );
}

async function boot() {
  const track = await loadTrack();
  titleEl.textContent = track.name || 'OSM route';

  let creds = await loadTileCredentials();
  const needGate = !creds.ion && !creds.google;

  const startWithCreds = async (c) => {
    clearGateError();
    gateEl.style.display = 'none';
    destroyViewer();
    try {
      await runDrive(track, c);
    } catch (e) {
      console.error(e);
      destroyViewer();
      gateEl.style.display = 'flex';
      showGateError(e.message || String(e));
      throw e;
    }
  };

  document.getElementById('saveKeys').onclick = async () => {
    const ion = ionIn.value.trim();
    const google = googleIn.value.trim();
    saveLocalCredentials({ ion, google });
    try {
      await startWithCreds({ ion, google });
    } catch {
      /* gate error already shown */
    }
  };
  document.getElementById('skipKeys').onclick = () => {
    location.href = './drive.html' + (new URLSearchParams(location.search).get('sample') === '1' ? '?sample=1' : '');
  };
  document.getElementById('lowPolyLink').href =
    './drive.html' + (new URLSearchParams(location.search).get('sample') === '1' ? '?sample=1' : '');

  addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.code === 'KeyK' && !e.repeat) {
      gateEl.style.display = gateEl.style.display === 'flex' ? 'none' : 'flex';
      if (gateEl.style.display === 'flex') {
        ionIn.value = '';
        googleIn.value = '';
      }
    }
  });

  if (needGate) {
    gateEl.style.display = 'flex';
    modeLine.textContent = 'Add a Cesium ion token or Google Maps key to stream photoreal tiles.';
    return;
  }

  try {
    await startWithCreds(creds);
  } catch {
    /* gate error already shown */
  }
}

async function runDrive(track, creds) {
  const path = pathFromTrack(track);
  if (path.pts.length < 2 || path.length < 10) fail('Route path too short.');

  // globe:false is required for global Photorealistic 3D Tiles — keeping a
  // hidden globe + skyAtmosphere triggers setDynamicLighting crashes.
  // Google Photorealistic tiles legally require the Google geocoder type.
  destroyViewer();
  const googleGeocode = Cesium.IonGeocodeProviderType?.GOOGLE;
  const viewer = new Cesium.Viewer('cesiumContainer', {
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    geocoder: googleGeocode || false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    // Do not pass terrain:false — with globe:false Cesium 1.134 throws
    // "Cannot set properties of undefined (setting 'terrainProvider')".
    globe: false,
    skyBox: false,
    skyAtmosphere: false,
    baseLayer: false,
  });
  activeViewer = viewer;
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString('#6f93a8');
  viewer.shadows = false;
  viewer.scene.fog.enabled = false;
  // Keep Google geocoder configured (ToS) but hide the search chrome for drive UI
  try {
    const gc = viewer.geocoder?.container || viewer._geocoder?.container;
    if (gc) gc.style.display = 'none';
  } catch {
    /* ignore */
  }
  if (viewer.scene.atmosphere) {
    try {
      viewer.scene.atmosphere.dynamicLighting = Cesium.DynamicAtmosphereLightingType?.OFF
        ?? 0;
    } catch {
      /* older Cesium */
    }
  }

  const { label, tileset } = await ensureTileset(viewer, creds);
  document.getElementById('attribBar').textContent =
    `Imagery: ${label} · One world: photoreal tiles height · OSM route XY · Cesium`;
  modeLine.textContent = `${label} · ${(track.length_m / 1000).toFixed(2)} km OSM path`;

  // --- ONE SOURCE OF TRUTH: photoreal 3D Tiles height ---
  // OSM / baked DEM = horizontal route only. Yellow line + car Z come only
  // from ray picks on the streamed tile mesh (no UK geoid offset, no DEM floor).
  const ROAD_CLEARANCE_M = 0.1;
  const LINE_EPS_M = 0.12; // sit on asphalt without z-fight dips
  const DRILL_TOP_M = 520;
  const DRILL_BOTTOM_M = -90;
  const ROAD_TIER_M = 3.8; // pavement thickness band above local ground tier
  const SPIKE_M = 1.8; // reject canopy highs and pit lows vs local median
  const LATERAL_M = 2.6;

  for (const p of path.pts) {
    p.elev = null;
    p.mesh = null; // measured tile road top (if any)
  }

  const _ray = new Cesium.Ray();
  const _dir = new Cesium.Cartesian3();

  /** All ellipsoid heights along a vertical ray (nearest geometry → farthest). */
  function drillHeightsNearToFar(lon, lat) {
    const above = Cesium.Cartesian3.fromDegrees(lon, lat, DRILL_TOP_M);
    const below = Cesium.Cartesian3.fromDegrees(lon, lat, DRILL_BOTTOM_M);
    Cesium.Cartesian3.subtract(below, above, _dir);
    Cesium.Cartesian3.normalize(_dir, _dir);
    _ray.origin = above;
    _ray.direction = _dir;
    const out = [];
    try {
      const hits = viewer.scene.drillPickFromRay?.(_ray, 32) || [];
      for (const hit of hits) {
        if (!hit?.position) continue;
        const h = Cesium.Cartographic.fromCartesian(hit.position).height;
        if (Number.isFinite(h)) out.push(h);
      }
    } catch {
      /* ignore */
    }
    return out;
  }

  /** Pick visible road wearing surface from a column of tile hits (no DEM seed). */
  function pickRoadSurfaceFromHits(heights) {
    if (!heights.length) return null;
    const asc = [...heights].sort((a, b) => a - b);
    if (asc.length === 1) return asc[0];
    const med = asc[Math.floor(asc.length / 2)];
    const tier = asc.filter((h) => h <= med + SPIKE_M);
    if (!tier.length) return med;
    const floor = Math.min(...tier);
    const pavement = tier.filter((h) => h <= floor + ROAD_TIER_M);
    return Math.max(...(pavement.length ? pavement : tier));
  }

  /** Top of asphalt at lon/lat (not underside, not canopy). */
  function sampleTileRoadTop(lon, lat, normalE, normalN) {
    const mLat = 111320;
    const mLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
    const probes = [[lon, lat]];
    if (normalE != null && normalN != null) {
      for (const s of [LATERAL_M, -LATERAL_M, LATERAL_M * 0.55, -LATERAL_M * 0.55]) {
        probes.push([lon + (normalE * s) / mLon, lat + (normalN * s) / mLat]);
      }
    }
    const tops = [];
    for (const [plo, pla] of probes) {
      const top = pickRoadSurfaceFromHits(drillHeightsNearToFar(plo, pla));
      if (top != null) tops.push(top);
    }
    if (!tops.length) return null;
    tops.sort((a, b) => a - b);
    return tops[Math.floor(tops.length / 2)];
  }

  function pathNormals(i) {
    const n = path.pts.length;
    const a = path.pts[Math.max(0, i - 1)];
    const b = path.pts[Math.min(n - 1, i + 1)];
    const mLat = 111320;
    const mLon = 111320 * Math.cos(Cesium.Math.toRadians(path.pts[i].lat));
    let east = (b.lon - a.lon) * mLon;
    let north = (b.lat - a.lat) * mLat;
    const len = Math.hypot(east, north) || 1;
    east /= len;
    north /= len;
    return { normalE: -north, normalN: east };
  }

  function fillNulls(arr) {
    const n = arr.length;
    let last = null;
    for (let i = 0; i < n; i++) {
      if (arr[i] != null) {
        last = arr[i];
        continue;
      }
      let next = null;
      let j = i + 1;
      for (; j < n; j++) {
        if (arr[j] != null) {
          next = arr[j];
          break;
        }
      }
      if (last != null && next != null) {
        const span = j - (i - 1);
        for (let k = i; k < j; k++) {
          const u = (k - (i - 1)) / span;
          arr[k] = last + (next - last) * u;
        }
        i = j - 1;
      } else if (last != null) {
        arr[i] = last;
      } else if (next != null) {
        arr[i] = next;
      }
    }
  }

  async function settlePathOntoTiles() {
    modeLine.textContent = `${label} · draping track onto photoreal road…`;
    const n = path.pts.length;
    const stepCam = Math.max(1, Math.floor(n / 18));

    // Three passes so tiles that streamed in late still get sampled
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < n; i++) {
        const p = path.pts[i];
        if (i % stepCam === 0) {
          viewer.camera.setView({
            destination: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, 280),
            orientation: {
              heading: 0,
              pitch: Cesium.Math.toRadians(-90),
              roll: 0,
            },
          });
          for (let f = 0; f < pass === 0 ? 5 : 8; f++) {
            await new Promise((r) => requestAnimationFrame(r));
          }
        }
        const { normalE, normalN } = pathNormals(i);
        const top = sampleTileRoadTop(p.lon, p.lat, normalE, normalN);
        if (top != null) p.mesh = top;
      }
    }

    const raw = path.pts.map((p) => p.mesh);
    const hitCount = raw.reduce((nHit, h) => nHit + (h != null ? 1 : 0), 0);

    // Drop canopy highs AND pit lows vs local median (V-dips under the road)
    const win = 10;
    for (let i = 0; i < n; i++) {
      if (raw[i] == null) continue;
      const lo = Math.max(0, i - win);
      const hi = Math.min(n - 1, i + win);
      const vals = [];
      for (let j = lo; j <= hi; j++) {
        if (raw[j] != null) vals.push(raw[j]);
      }
      if (vals.length < 3) continue;
      vals.sort((a, b) => a - b);
      const med = vals[Math.floor(vals.length / 2)];
      if (raw[i] > med + SPIKE_M || raw[i] < med - SPIKE_M) {
        raw[i] = null;
        path.pts[i].mesh = null;
      }
    }

    fillNulls(raw);
    // Remaining gaps = tiles not streamed yet; keep null, second fill pass from neighbors only
    fillNulls(raw);

    // Exact road elevation — no smoothing that creates pits
    for (let i = 0; i < n; i++) {
      path.pts[i].elev = raw[i];
    }

    if (path.pts.some((p) => p.elev == null || !Number.isFinite(p.elev))) {
      throw new Error(
        'Could not sample road height from photoreal tiles along the route. '
        + 'Wait for tiles to finish loading, then reload (hard refresh).',
      );
    }

    // Fill remaining V-dips: never allow a point below both neighbors
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 1; i < n - 1; i++) {
        const left = path.pts[i - 1].elev;
        const right = path.pts[i + 1].elev;
        const floor = Math.min(left, right) - 0.05;
        if (path.pts[i].elev < floor) {
          path.pts[i].elev = (left + right) * 0.5;
        }
      }
    }

    // Final raise onto Cesium surface clamp when it looks like asphalt (not canopy)
    try {
      const probes = path.pts.map((p) =>
        Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.elev + 80),
      );
      const clamped = await viewer.scene.clampToHeightMostDetailed(probes, undefined, 0.05);
      for (let i = 0; i < n; i++) {
        if (!clamped[i]) continue;
        const h = Cesium.Cartographic.fromCartesian(clamped[i]).height;
        if (!Number.isFinite(h)) continue;
        // Reject canopy / roofs far above the draped path (same spike rule as draping)
        if (h > path.pts[i].elev + SPIKE_M) continue;
        // Sit on the road — raise or snap down only near our mesh sample
        if (Math.abs(h - path.pts[i].elev) <= 1.2) {
          path.pts[i].elev = h;
          path.pts[i].mesh = h;
        } else if (h > path.pts[i].elev && h <= path.pts[i].elev + SPIKE_M) {
          path.pts[i].elev = h;
          path.pts[i].mesh = h;
        }
      }
    } catch (err) {
      console.warn('clamp raise skipped:', err);
    }

    // One more pit pass after clamp
    for (let i = 1; i < n - 1; i++) {
      const left = path.pts[i - 1].elev;
      const right = path.pts[i + 1].elev;
      if (path.pts[i].elev < Math.min(left, right) - 0.05) {
        path.pts[i].elev = (left + right) * 0.5;
      }
    }

    return hitCount;
  }

  const tileHits = await settlePathOntoTiles();
  modeLine.textContent =
    `${label} · ${(track.length_m / 1000).toFixed(2)} km · on-road tiles (${tileHits}/${path.pts.length}) · trees filtered`;
  document.getElementById('attribBar').textContent =
    `Imagery: ${label} · Track draped on photoreal road (trees filtered) · OSM XY · Cesium`;

  const lineColor = Cesium.Color.fromCssColorString('#e8ff47');
  viewer.entities.add({
    polyline: {
      positions: path.pts.map((p) =>
        Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.elev + LINE_EPS_M),
      ),
      width: 4,
      material: lineColor.withAlpha(0.85),
      // If precision still dips a hair under, keep the line visible on top
      depthFailMaterial: lineColor.withAlpha(0.55),
      clampToGround: false,
    },
  });

  function roadElevAtPath(projOrSample) {
    return (projOrSample?.elev ?? path.pts[0].elev) + ROAD_CLEARANCE_M;
  }

  const carEntity = viewer.entities.add({
    name: 'car',
    position: Cesium.Cartesian3.fromDegrees(
      path.pts[0].lon,
      path.pts[0].lat,
      roadElevAtPath(path.pts[0]),
    ),
    box: {
      dimensions: new Cesium.Cartesian3(1.9, 4.2, 1.35),
      material: Cesium.Color.fromCssColorString('#c8e84a'),
      outline: true,
      outlineColor: Cesium.Color.BLACK,
    },
  });

  // --- Google Maps–style nav minimap (OSM street tiles + route + chevron) ---
  const miniEl = document.getElementById('minimap');
  const miniMap = L.map(miniEl, {
    zoomControl: false,
    attributionControl: false,
    dragging: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false,
    touchZoom: false,
    tap: false,
  }).setView([path.pts[0].lat, path.pts[0].lon], 17);

  L.tileLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', {
    maxZoom: 19,
    opacity: 0.95,
  }).addTo(miniMap);

  const routeLatLngs = path.pts.map((p) => [p.lat, p.lon]);
  L.polyline(routeLatLngs, {
    color: '#e8ff47',
    weight: 5,
    opacity: 0.92,
    lineJoin: 'round',
    lineCap: 'round',
  }).addTo(miniMap);

  // Progress: dim remaining? keep full loop yellow; mark start with a small ring
  L.circleMarker(routeLatLngs[0], {
    radius: 5,
    color: '#fff',
    weight: 2,
    fillColor: '#e8ff47',
    fillOpacity: 1,
  }).addTo(miniMap);

  const carIcon = L.divIcon({
    className: 'mini-car-wrap',
    html: '<div class="mini-car-chevron" id="miniCarChevron"></div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
  const carMarker = L.marker([path.pts[0].lat, path.pts[0].lon], {
    icon: carIcon,
    interactive: false,
    keyboard: false,
    zIndexOffset: 1000,
  }).addTo(miniMap);

  requestAnimationFrame(() => {
    miniMap.invalidateSize();
    miniMap.setView([path.pts[0].lat, path.pts[0].lon], 17, { animate: false });
  });

  let miniChevron = null;
  function updateMinimap(carLon, carLat, carHeading) {
    carMarker.setLatLng([carLat, carLon]);
    miniMap.setView([carLat, carLon], miniMap.getZoom(), { animate: false });
    if (!miniChevron) miniChevron = document.getElementById('miniCarChevron');
    if (miniChevron) {
      // Cesium heading: 0 = north, clockwise. CSS rotate clockwise from up.
      const deg = (carHeading * 180) / Math.PI;
      miniChevron.style.transform = `rotate(${deg}deg)`;
    }
  }

  // --- Arcade drive state (same feel as low-poly) ---
  const keys = new Set();
  let restartQueued = false;
  addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.repeat) return;
    keys.add(e.code);
    if (e.code === 'KeyR') restartQueued = true;
    if (e.code === 'KeyC') setCamMode(camMode + 1);
    if (e.code === 'Digit1') setCamMode(0);
    if (e.code === 'Digit2') setCamMode(1);
    if (e.code === 'Digit3') setCamMode(2);
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));

  const CAM_MODES = ['chase', 'hood', 'cabin'];
  const CAM_LABELS = { chase: 'Chase', hood: 'Hood', cabin: 'Interior' };
  let camMode = 0;
  function setCamMode(i) {
    camMode = ((i % CAM_MODES.length) + CAM_MODES.length) % CAM_MODES.length;
    camBadge.textContent = `Cam · ${CAM_LABELS[CAM_MODES[camMode]]}`;
  }
  setCamMode(0);

  let progress = 0;
  let lon = path.pts[0].lon;
  let lat = path.pts[0].lat;
  let elev = path.pts[0].elev;
  let heading = samplePath(path, 0).heading;
  let speed = 0;
  let steer = 0;
  let racing = false;
  let lapStartedAt = 0;
  let bestLap = null;
  let crossedOnce = false;
  let prevProgress = 0;
  const MAX_STEER = 0.55;
  const WHEELBASE = 2.5;
  const maxSpeed = 26;
  const driveHalf = (track.half_width_m || 4) - 0.25;

  function formatTime(t) {
    if (t == null || Number.isNaN(t)) return '—.—';
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return m > 0 ? `${m}:${s.toFixed(2).padStart(5, '0')}` : s.toFixed(2);
  }

  function resetCar() {
    progress = 0;
    speed = 0;
    steer = 0;
    const s = samplePath(path, 0);
    lon = s.lon; lat = s.lat; heading = s.heading;
    elev = roadElevAtPath(s);
    racing = false;
    crossedOnce = false;
    lapStartedAt = 0;
    lapEl.textContent = '—.—';
    offEl.style.display = 'none';
    updateMinimap(lon, lat, heading);
    applyCam();
  }

  async function runCountdown() {
    countdownEl.style.opacity = '1';
    for (const label of ['3', '2', '1', 'GO']) {
      countdownEl.textContent = label;
      applyCam();
      await new Promise((r) => setTimeout(r, label === 'GO' ? 400 : 600));
    }
    countdownEl.style.opacity = '0';
    racing = true;
    lapStartedAt = performance.now();
  }

  function applyCam() {
    const mode = CAM_MODES[camMode];
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    const mLat = 111320;
    const mLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
    // Always place the eye behind the car and look along heading (W = into view).
    const back =
      mode === 'chase' ? 14 :
      mode === 'hood' ? 4.2 :
      0.4;
    const eyeH =
      mode === 'chase' ? elev + 4.8 :
      mode === 'hood' ? elev + 2.2 :
      elev + 1.35;
    const pitch =
      mode === 'chase' ? Cesium.Math.toRadians(-18) :
      mode === 'hood' ? Cesium.Math.toRadians(-10) :
      Cesium.Math.toRadians(-4);
    const eyeLon = lon - (Math.sin(heading) * back) / mLon;
    const eyeLat = lat - (Math.cos(heading) * back) / mLat;
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(eyeLon, eyeLat, eyeH),
      orientation: { heading, pitch, roll: 0 },
    });
  }

  resetCar();
  applyCam();
  void runCountdown();

  let last = performance.now();
  viewer.clock.onTick.addEventListener(() => {
    const now = performance.now();
    const rawDt = Math.min(0.12, (now - last) / 1000);
    last = now;

    if (restartQueued) {
      restartQueued = false;
      resetCar();
      void runCountdown();
    }

    // A/left = +1 (same as low-poly). Camera looks along heading, so left turn
    // must decrease Cesium heading (clockwise-from-north).
    const throttle = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0)
      - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const steerInput = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0)
      - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
    const braking = keys.has('Space');

    const steerTarget = racing ? steerInput * MAX_STEER : 0;
    steer += (steerTarget - steer) * Math.min(1, 6.5 * rawDt);
    if (!steerInput) steer *= Math.exp(-5 * rawDt);

    if (!racing) {
      speed *= Math.exp(-8 * rawDt);
    } else if (braking) {
      speed -= Math.sign(speed || 1) * 36 * rawDt;
      if (Math.abs(speed) < 0.35) speed = 0;
    } else {
      speed += throttle * 15 * rawDt;
      speed -= Math.sign(speed) * (2 + Math.abs(speed) * 0.05) * rawDt;
    }
    const steerEff = steer * (1 / (1 + (Math.abs(speed) / maxSpeed) * 1.4));
    if (Math.abs(speed) > 0.4) {
      heading -= (speed / WHEELBASE) * Math.tan(steerEff) * rawDt;
    }
    speed = Math.max(-7, Math.min(maxSpeed, speed));

    const mLat = 111320;
    const mLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
    lon += (Math.sin(heading) * speed * rawDt) / mLon;
    lat += (Math.cos(heading) * speed * rawDt) / mLat;

    const proj = projectToPath(path, lon, lat, progress);
    if (proj) {
      progress = proj.t;
      // Same tile-settled height as yellow line (one world)
      elev = roadElevAtPath(proj);
      const wallHit = Math.abs(proj.lateral) > driveHalf;
      if (wallHit) {
        const over = Math.abs(proj.lateral) - driveHalf;
        const push = Math.min(over, 4.5 * rawDt) * -Math.sign(proj.lateral);
        lon += (proj.normalE * push) / mLon;
        lat += (proj.normalN * push) / mLat;
        speed *= Math.exp(-1.8 * rawDt);
        offEl.style.display = Math.abs(speed) > 6 ? 'block' : 'none';
      } else {
        offEl.style.display = 'none';
      }
    }

    if (racing) {
      const lt = (now - lapStartedAt) / 1000;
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

    const carPos = Cesium.Cartesian3.fromDegrees(lon, lat, elev + 0.7);
    carEntity.position = carPos;
    carEntity.orientation = Cesium.Transforms.headingPitchRollQuaternion(
      carPos,
      new Cesium.HeadingPitchRoll(heading, 0, -steerEff * 0.35),
    );

    applyCam();
    updateMinimap(lon, lat, heading);
    spdEl.textContent = String(Math.round(Math.abs(speed) * 3.6));
  });
}

boot().catch((e) => {
  console.error(e);
  fail(e.message || String(e));
});
