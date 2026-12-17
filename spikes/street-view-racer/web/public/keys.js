/**
 * Resolve Cesium / Google credentials for streamed Photorealistic 3D Tiles.
 * Never hardcode secrets. Order: /api/config (published env) → localStorage.
 */

const LS_ION = 'svr_cesium_ion_token';
const LS_GOOGLE = 'svr_google_maps_api_key';

export async function loadTileCredentials() {
  let ion = '';
  let google = '';
  try {
    const res = await fetch('./api/config');
    if (res.ok) {
      const cfg = await res.json();
      ion = (cfg.CESIUM_ION_ACCESS_TOKEN || cfg.cesiumIonToken || '').trim();
      google = (cfg.GOOGLE_MAPS_API_KEY || cfg.googleMapsApiKey || '').trim();
    }
  } catch {
    // static server / no API — fall through
  }
  if (!ion) ion = (localStorage.getItem(LS_ION) || '').trim();
  if (!google) google = (localStorage.getItem(LS_GOOGLE) || '').trim();
  return { ion, google };
}

export function saveLocalCredentials({ ion, google }) {
  if (ion != null) {
    if (ion) localStorage.setItem(LS_ION, ion);
    else localStorage.removeItem(LS_ION);
  }
  if (google != null) {
    if (google) localStorage.setItem(LS_GOOGLE, google);
    else localStorage.removeItem(LS_GOOGLE);
  }
}
