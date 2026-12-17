import {
  bakeTrackFromLonLat,
  pathLengthM,
  saveTrackForDrive,
  clearStoredTrack,
} from './bake.js';

const OSRM = 'https://router.project-osrm.org/route/v1/driving';
const MAX_ROUTE_M = 8000;

const statusEl = document.getElementById('status');
const listEl = document.getElementById('wpList');
const driveBtn = document.getElementById('driveBtn');
const progressEl = document.getElementById('progress');
const loopEl = document.getElementById('loopBack');

/** @type {{ lat: number, lng: number }[]} */
let waypoints = [];
/** @type {L.Marker[]} */
let markers = [];
/** @type {L.Polyline | null} */
let routeLine = null;
/** @type {number[][] | null} [lon,lat] */
let routedLonLat = null;

const map = L.map('map', { zoomControl: true }).setView([51.5005, -0.1755], 15);
// Do not use tile.openstreetmap.org from hosted apps — OSM blocks no-referrer /
// unidentified clients with a grid of 403 tiles. CARTO mirrors OSM data.
L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
  maxZoom: 19,
  subdomains: 'abcd',
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
}).addTo(map);

function setStatus(msg, kind = '') {
  statusEl.textContent = msg;
  statusEl.dataset.kind = kind;
}

function markerIcon(i) {
  const label = i === 0 ? 'A' : String(i + 1);
  return L.divIcon({
    className: 'wp-icon',
    html: `<span>${label}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function refreshList() {
  listEl.innerHTML = '';
  waypoints.forEach((wp, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<strong>${i === 0 ? 'Start' : `WP ${i + 1}`}</strong> `
      + `<span>${wp.lat.toFixed(5)}, ${wp.lng.toFixed(5)}</span>`;
    listEl.appendChild(li);
  });
  driveBtn.disabled = waypoints.length < 2;
}

function redrawMarkers() {
  markers.forEach((m) => map.removeLayer(m));
  markers = waypoints.map((wp, i) => {
    const m = L.marker([wp.lat, wp.lng], { icon: markerIcon(i), draggable: true }).addTo(map);
    m.on('dragend', () => {
      const ll = m.getLatLng();
      waypoints[i] = { lat: ll.lat, lng: ll.lng };
      refreshList();
      void previewRoute();
    });
    return m;
  });
  refreshList();
}

map.on('click', (e) => {
  if (waypoints.length >= 12) {
    setStatus('Max 12 waypoints for this spike.', 'warn');
    return;
  }
  waypoints.push({ lat: e.latlng.lat, lng: e.latlng.lng });
  redrawMarkers();
  void previewRoute();
});

document.getElementById('undoBtn').addEventListener('click', () => {
  waypoints.pop();
  redrawMarkers();
  void previewRoute();
});

document.getElementById('clearBtn').addEventListener('click', () => {
  waypoints = [];
  routedLonLat = null;
  if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
  redrawMarkers();
  setStatus('Click the map to place start, then more waypoints.');
  progressEl.style.width = '0%';
});

document.getElementById('sampleBtn').addEventListener('click', () => {
  clearStoredTrack();
  location.href = './photoreal.html?sample=1';
});

loopEl.addEventListener('change', () => { void previewRoute(); });

async function previewRoute() {
  routedLonLat = null;
  if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
  if (waypoints.length < 2) {
    setStatus('Need at least start + one more point.');
    return;
  }
  setStatus('Routing on OSM (OSRM)…');
  try {
    const coords = waypoints.map((w) => `${w.lng},${w.lat}`);
    if (loopEl.checked) coords.push(`${waypoints[0].lng},${waypoints[0].lat}`);
    const url = `${OSRM}/${coords.join(';')}?overview=full&geometries=geojson`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    if (data.code !== 'Ok' || !data.routes?.[0]) throw new Error(data.message || 'No route');
    const geom = data.routes[0].geometry.coordinates; // [lon,lat]
    routedLonLat = geom;
    const dist = data.routes[0].distance;
    routeLine = L.polyline(geom.map(([lon, lat]) => [lat, lon]), {
      color: '#e8ff47',
      weight: 5,
      opacity: 0.9,
    }).addTo(map);
    map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
    if (dist > MAX_ROUTE_M) {
      setStatus(
        `Route ${ (dist / 1000).toFixed(2) } km — over ${MAX_ROUTE_M / 1000} km spike limit. Shorten it.`,
        'warn',
      );
      driveBtn.disabled = true;
    } else {
      setStatus(`Route ready · ${(dist / 1000).toFixed(2)} km · ${geom.length} shape pts`, 'ok');
      driveBtn.disabled = false;
    }
  } catch (err) {
    console.error(err);
    setStatus(`Routing failed: ${err.message}`, 'err');
    driveBtn.disabled = true;
  }
}

driveBtn.addEventListener('click', async () => {
  if (!routedLonLat || routedLonLat.length < 2) {
    await previewRoute();
    if (!routedLonLat) return;
  }
  const len = pathLengthM(routedLonLat);
  if (len > MAX_ROUTE_M) {
    setStatus('Route too long for this spike.', 'warn');
    return;
  }

  driveBtn.disabled = true;
  progressEl.style.width = '0%';
  try {
    const track = await bakeTrackFromLonLat(routedLonLat, {
      name: loopEl.checked ? 'Custom OSM loop' : 'Custom OSM route',
      onProgress: (t, msg) => {
        progressEl.style.width = `${Math.round(t * 100)}%`;
        setStatus(msg);
      },
    });
    saveTrackForDrive(track);
    setStatus(`Baked ${track.length_m ? (track.length_m / 1000).toFixed(2) + ' km' : ''} · ${track.dem} · launching photoreal…`, 'ok');
    location.href = './photoreal.html';
  } catch (err) {
    console.error(err);
    setStatus(`Bake failed: ${err.message}`, 'err');
    driveBtn.disabled = false;
  }
});

document.getElementById('lowPolyBtn')?.addEventListener('click', async () => {
  if (!routedLonLat || routedLonLat.length < 2) {
    setStatus('Place a route first (or use Kensington sample).', 'warn');
    return;
  }
  driveBtn.disabled = true;
  try {
    const track = await bakeTrackFromLonLat(routedLonLat, {
      name: loopEl.checked ? 'Custom OSM loop' : 'Custom OSM route',
    });
    saveTrackForDrive(track);
    location.href = './drive.html';
  } catch (err) {
    setStatus(`Bake failed: ${err.message}`, 'err');
    driveBtn.disabled = false;
  }
});

setStatus('Click the map to place start (A), then waypoints. Bake opens photoreal drive (streamed 3D Tiles).');
