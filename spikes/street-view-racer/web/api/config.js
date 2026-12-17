/**
 * Published-app config: expose Cesium / Google keys from environment to the
 * browser (client-side ion/Maps keys are expected; restrict by referrer in
 * the provider console). Never commit real values.
 *
 * Cursor / Node hosts that invoke this as a route should return JSON.
 * Local `python -m http.server` will 404 — photoreal.js falls back to localStorage.
 */
export default function handler(_req, res) {
  const body = {
    CESIUM_ION_ACCESS_TOKEN: process.env.CESIUM_ION_ACCESS_TOKEN || '',
    GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
  };
  if (typeof res?.status === 'function') {
    res.status(200).json(body);
    return;
  }
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
