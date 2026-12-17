/**
 * Serve Cesium / Google stream credentials from the host environment.
 * Ion / Maps keys are client-side (restrict by referrer in provider consoles).
 * Never commit real values.
 */

function payload() {
  return {
    CESIUM_ION_ACCESS_TOKEN: process.env.CESIUM_ION_ACCESS_TOKEN || '',
    GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
  };
}

export default function handler(req, res) {
  const body = payload();
  if (res && typeof res.status === 'function') {
    res.setHeader?.('Cache-Control', 'no-store');
    res.status(200).json(body);
    return;
  }
  return Response.json(body, { headers: { 'cache-control': 'no-store' } });
}

// Node http / some hosts
export function GET() {
  return Response.json(payload(), { headers: { 'cache-control': 'no-store' } });
}
