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
    `Imagery: ${label} · Drive path: © OpenStreetMap · Collision: OSM+DEM (not tiles) · Cesium`;
  modeLine.textContent = `${label} · ${(track.length_m / 1000).toFixed(2)} km OSM path`;

  // --- Cohesive height (one surface) ---
  // Car + yellow track + tiles must share the same mesh heights.
  // Snap every path point onto the photoreal tileset, despike tree hits,
  // then drive/draw on those elevations only (no DEM geoid guesses).
  const ROAD_CLEARANCE_M = 0.35;
  const GEOID_SEED = 45;
  for (const p of path.pts) {
    p.dem = p.elev;
    p.elev = p.dem + GEOID_SEED; // seed until snapped
  }

  function despikeAndSmoothElev(pts) {
    const n = pts.length;
    if (n < 5) return;
    const raw = pts.map((p) => p.elev);
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - 4);
      const hi = Math.min(n - 1, i + 4);
      const win = [];
      for (let j = lo; j <= hi; j++) {
        if (j === i) continue;
        win.push(raw[j]);
      }
      win.sort((a, b) => a - b);
      const med = win[Math.floor(win.length / 2)];
      // Tree/roof spikes sit well above the local road median — pull down
      if (raw[i] > med + 6) raw[i] = med;
      if (raw[i] < med - 12) raw[i] = med;
    }
    // Light smooth so the ribbon and car stay glued as one surface
    for (let i = 0; i < n; i++) {
      const a = raw[Math.max(0, i - 1)];
      const b = raw[i];
      const c = raw[Math.min(n - 1, i + 1)];
      pts[i].elev = (a + b * 2 + c) * 0.25;
    }
  }

  async function warmTilesAlongRoute() {
    modeLine.textContent = `${label} · loading tiles along route…`;
    const step = Math.max(1, Math.floor(path.pts.length / 12));
    for (let i = 0; i < path.pts.length; i += step) {
      const p = path.pts[i];
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.dem + GEOID_SEED + 280),
        orientation: {
          heading: 0,
          pitch: Cesium.Math.toRadians(-90),
          roll: 0,
        },
      });
      for (let f = 0; f < 8; f++) {
        await new Promise((r) => requestAnimationFrame(r));
      }
    }
    await Promise.race([
      new Promise((resolve) => {
        if (!tileset?.allTilesLoaded) {
          resolve();
          return;
        }
        const remove = tileset.allTilesLoaded.addEventListener(() => {
          remove();
          resolve();
        });
      }),
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }

  async function snapPathToTileMesh() {
    modeLine.textContent = `${label} · snapping route to photoreal mesh…`;
    const BATCH = 24;
    let snapped = 0;
    for (let start = 0; start < path.pts.length; start += BATCH) {
      const end = Math.min(path.pts.length, start + BATCH);
      const mid = path.pts[Math.floor((start + end) / 2)];
      // Keep the batch in view so tiles exist to clamp against
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(
          mid.lon,
          mid.lat,
          mid.dem + GEOID_SEED + 220,
        ),
        orientation: {
          heading: 0,
          pitch: Cesium.Math.toRadians(-88),
          roll: 0,
        },
      });
      for (let f = 0; f < 6; f++) {
        await new Promise((r) => requestAnimationFrame(r));
      }

      const probes = [];
      for (let i = start; i < end; i++) {
        const p = path.pts[i];
        probes.push(Cesium.Cartesian3.fromDegrees(
          p.lon,
          p.lat,
          p.dem + GEOID_SEED + 150,
        ));
      }
      try {
        const clamped = await viewer.scene.clampToHeightMostDetailed(probes, undefined, 0.15);
        for (let i = 0; i < clamped.length; i++) {
          const p = path.pts[start + i];
          if (!clamped[i]) continue;
          const h = Cesium.Cartographic.fromCartesian(clamped[i]).height;
          if (!Number.isFinite(h)) continue;
          p.elev = h;
          snapped += 1;
        }
      } catch (err) {
        console.warn('clamp batch failed', start, err);
      }
    }
    despikeAndSmoothElev(path.pts);
    return snapped;
  }

  await warmTilesAlongRoute();
  const snappedN = await snapPathToTileMesh();
  modeLine.textContent =
    `${label} · ${(track.length_m / 1000).toFixed(2)} km · mesh-snapped ${snappedN}/${path.pts.length}`;

  // Yellow ribbon uses the SAME snapped elevations as the car (one surface)
  viewer.entities.add({
    polyline: {
      positions: path.pts.map((p) =>
        Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.elev + 0.2),
      ),
      width: 4,
      material: Cesium.Color.fromCssColorString('#e8ff47').withAlpha(0.75),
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
    // Release any previous lookAt lock before free setView (cabin)
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    if (mode === 'cabin') {
      const mLat = 111320;
      const mLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
      const eyeLon = lon - (Math.sin(heading) * 0.35) / mLon;
      const eyeLat = lat - (Math.cos(heading) * 0.35) / mLat;
      const eye = Cesium.Cartesian3.fromDegrees(eyeLon, eyeLat, elev + 1.35);
      viewer.camera.setView({
        destination: eye,
        orientation: {
          heading,
          pitch: Cesium.Math.toRadians(-3),
          roll: 0,
        },
      });
      return;
    }

    // lookAt HPR heading is offset direction from target → camera.
    // Put the camera behind the car (heading + π), looking down at it.
    const pos = Cesium.Cartesian3.fromDegrees(lon, lat, elev + 0.9);
    const behind = heading + Math.PI;
    const hpr = new Cesium.HeadingPitchRange(
      behind,
      mode === 'chase' ? Cesium.Math.toRadians(-22) : Cesium.Math.toRadians(-12),
      mode === 'chase' ? 16 : 5.5,
    );
    viewer.camera.lookAt(pos, hpr);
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
    // Cesium heading increases clockwise; same steer sign as Three.js yaw would
    // turn the wrong way here, so subtract.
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
      // Rule: stay on calibrated road elev only (no live tile picks)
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
    spdEl.textContent = String(Math.round(Math.abs(speed) * 3.6));
  });
}

boot().catch((e) => {
  console.error(e);
  fail(e.message || String(e));
});
