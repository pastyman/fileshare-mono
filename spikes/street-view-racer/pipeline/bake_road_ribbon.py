#!/usr/bin/env python3
"""Bake an OSM centerline GeoJSON into a DEM-draped road ribbon mesh.

Inputs:  data/sample_route.geojson (WGS84 LineString)
Outputs: output/road_ribbon.gltf, output/road_ribbon.obj, output/track_mesh.json

Hard rules for this spike:
  - OpenStreetMap + DEM only for bakeable geometry
  - Do NOT scrape Street View or download Google imagery/tiles for baking
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

try:
    from scipy.ndimage import uniform_filter1d
except ImportError:  # pragma: no cover
    uniform_filter1d = None


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ROUTE = ROOT / "data" / "sample_route.geojson"
DEFAULT_OUT = ROOT / "output"
USER_AGENT = "street-view-racer-spike/0.1 (OSM+DEM bake; no Google tile download)"


def haversine_m(a: np.ndarray, b: np.ndarray) -> float:
    """Great-circle distance in metres between lon/lat pairs."""
    r = 6371000.0
    lon1, lat1 = np.radians(a)
    lon2, lat2 = np.radians(b)
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def load_centerline(path: Path) -> tuple[np.ndarray, dict]:
    data = json.loads(path.read_text())
    feat = data["features"][0]
    coords = np.asarray(feat["geometry"]["coordinates"], dtype=np.float64)  # lon, lat
    if coords.shape[1] < 2:
        raise ValueError("expected lon/lat coordinates")
    return coords[:, :2], feat.get("properties", {})


def resample_polyline(lonlat: np.ndarray, spacing_m: float = 2.0) -> np.ndarray:
    if len(lonlat) < 2:
        return lonlat
    seg = np.array([haversine_m(lonlat[i], lonlat[i + 1]) for i in range(len(lonlat) - 1)])
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    total = float(cum[-1])
    if total < spacing_m:
        return lonlat
    samples = np.arange(0.0, total, spacing_m)
    if samples[-1] < total:
        samples = np.append(samples, total)
    out = []
    for s in samples:
        j = int(np.searchsorted(cum, s, side="right") - 1)
        j = max(0, min(j, len(seg) - 1))
        t = 0.0 if seg[j] == 0 else (s - cum[j]) / seg[j]
        out.append(lonlat[j] * (1 - t) + lonlat[j + 1] * t)
    return np.asarray(out)


def fetch_elevations(
    lonlat: np.ndarray,
    dataset: str = "mapzen",
    stride: int = 8,
) -> np.ndarray:
    """Sample DEM via OpenTopoData (Mapzen/SRTM-style). Not Google elevation.

    Samples every `stride` vertex then linearly interpolates — fewer HTTP calls,
    still captures major grades for an arcade ribbon.
    """
    n = len(lonlat)
    sample_idx = list(range(0, n, max(1, stride)))
    if sample_idx[-1] != n - 1:
        sample_idx.append(n - 1)

    sample_elev = np.zeros(len(sample_idx), dtype=np.float64)
    batch = 40
    for i in range(0, len(sample_idx), batch):
        idxs = sample_idx[i : i + batch]
        chunk = lonlat[idxs]
        locs = "|".join(f"{lat:.6f},{lon:.6f}" for lon, lat in chunk)
        url = f"https://api.opentopodata.org/v1/{dataset}?locations={urllib.parse.quote(locs, safe='|,')}"
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        last_err: Exception | None = None
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=45) as resp:
                    payload = json.load(resp)
                if payload.get("status") != "OK":
                    raise RuntimeError(f"OpenTopoData error: {payload}")
                for k, row in enumerate(payload["results"]):
                    e = row.get("elevation")
                    sample_elev[i + k] = 0.0 if e is None else float(e)
                last_err = None
                break
            except Exception as exc:  # noqa: BLE001 — retry network flakes
                last_err = exc
                import time

                time.sleep(1.5 * (attempt + 1))
        if last_err is not None:
            raise RuntimeError(f"OpenTopoData failed after retries: {last_err}") from last_err

    # Interpolate sparse samples back onto full centerline index
    elev = np.interp(np.arange(n), np.asarray(sample_idx, dtype=np.float64), sample_elev)
    return elev


def smooth_elev(elev: np.ndarray, size: int = 5) -> np.ndarray:
    if uniform_filter1d is None or len(elev) < size:
        return elev
    return uniform_filter1d(elev.astype(np.float64), size=size, mode="nearest")


def lonlat_to_local_en(lonlat: np.ndarray, origin_lonlat: np.ndarray) -> np.ndarray:
    """Approximate local east/north metres (ENU without up)."""
    lon0, lat0 = origin_lonlat
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * math.cos(math.radians(lat0))
    east = (lonlat[:, 0] - lon0) * m_per_deg_lon
    north = (lonlat[:, 1] - lat0) * m_per_deg_lat
    return np.column_stack([east, north])


def build_ribbon(
    en: np.ndarray,
    elev: np.ndarray,
    half_width_m: float = 4.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return vertices (N*2,3), triangles (M,3), centerline XYZ for spawn."""
    n = len(en)
    if n < 2:
        raise ValueError("need at least 2 centerline samples")

    tangents = np.zeros_like(en)
    tangents[0] = en[1] - en[0]
    tangents[-1] = en[-1] - en[-2]
    tangents[1:-1] = en[2:] - en[:-2]
    norms = np.linalg.norm(tangents, axis=1, keepdims=True)
    norms[norms < 1e-9] = 1.0
    tangents = tangents / norms
    # left normal in EN plane
    left = np.column_stack([-tangents[:, 1], tangents[:, 0]])

    left_pts = en + left * half_width_m
    right_pts = en - left * half_width_m

    verts = np.zeros((n * 2, 3), dtype=np.float64)
    # Unity-friendly: X=east, Y=up, Z=north
    verts[0::2, 0] = left_pts[:, 0]
    verts[0::2, 1] = elev
    verts[0::2, 2] = left_pts[:, 1]
    verts[1::2, 0] = right_pts[:, 0]
    verts[1::2, 1] = elev
    verts[1::2, 2] = right_pts[:, 1]

    tris = []
    for i in range(n - 1):
        a = i * 2
        b = i * 2 + 1
        c = (i + 1) * 2
        d = (i + 1) * 2 + 1
        # CCW when viewed from above (Y up)
        tris.append((a, c, b))
        tris.append((b, c, d))
    tris_arr = np.asarray(tris, dtype=np.int32)

    center = np.column_stack([en[:, 0], elev, en[:, 1]])
    return verts, tris_arr, center


def write_obj(path: Path, verts: np.ndarray, tris: np.ndarray) -> None:
    lines = ["# street-view-racer spike road ribbon", "o RoadRibbon"]
    for v in verts:
        lines.append(f"v {v[0]:.6f} {v[1]:.6f} {v[2]:.6f}")
    for t in tris:
        # OBJ is 1-indexed
        lines.append(f"f {t[0]+1} {t[1]+1} {t[2]+1}")
    path.write_text("\n".join(lines) + "\n")


def write_gltf(path: Path, verts: np.ndarray, tris: np.ndarray) -> None:
    """Minimal glTF 2.0 (embedded buffer) — no Google assets."""
    v32 = verts.astype(np.float32)
    i32 = tris.reshape(-1).astype(np.uint32)
    v_bytes = v32.tobytes()
    i_bytes = i32.tobytes()
    # pad v_bytes to 4-byte boundary
    pad = (4 - (len(v_bytes) % 4)) % 4
    blob = v_bytes + (b"\x00" * pad) + i_bytes

    mins = v32.min(axis=0).tolist()
    maxs = v32.max(axis=0).tolist()
    v_len = len(v_bytes)
    i_len = len(i_bytes)
    i_offset = v_len + pad

    gltf = {
        "asset": {"version": "2.0", "generator": "street-view-racer-spike bake_road_ribbon"},
        "scenes": [{"nodes": [0]}],
        "scene": 0,
        "nodes": [{"mesh": 0, "name": "RoadRibbon"}],
        "meshes": [
            {
                "name": "RoadRibbon",
                "primitives": [
                    {
                        "attributes": {"POSITION": 0},
                        "indices": 1,
                        "mode": 4,
                    }
                ],
            }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(v32),
                "type": "VEC3",
                "max": maxs,
                "min": mins,
            },
            {
                "bufferView": 1,
                "componentType": 5125,
                "count": len(i32),
                "type": "SCALAR",
            },
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": v_len, "target": 34962},
            {"buffer": 0, "byteOffset": i_offset, "byteLength": i_len, "target": 34963},
        ],
        "buffers": [
            {
                "byteLength": len(blob),
                "uri": "data:application/octet-stream;base64,"
                + __import__("base64").b64encode(blob).decode("ascii"),
            }
        ],
    }
    path.write_text(json.dumps(gltf, indent=2))


def write_track_json(
    path: Path,
    verts: np.ndarray,
    tris: np.ndarray,
    center: np.ndarray,
    props: dict,
    origin: np.ndarray,
) -> None:
    # spawn: first centerline point, facing along first segment
    spawn = center[0]
    forward = center[min(1, len(center) - 1)] - center[0]
    yaw = math.degrees(math.atan2(forward[0], forward[2]))  # atan2(x,z) for Unity Y-up
    # Flat arrays for Unity JsonUtility (no jagged arrays).
    payload = {
        "name": props.get("name", "track"),
        "attribution": props.get("attribution", "© OpenStreetMap contributors (ODbL 1.0)"),
        "osm_way_ids": props.get("osm_way_ids", []),
        "origin_lonlat": [float(origin[0]), float(origin[1])],
        "half_width_m": 4.0,
        "vertex_count": int(len(verts)),
        "triangle_count": int(len(tris)),
        "vertices": verts.round(4).reshape(-1).tolist(),
        "triangles": tris.reshape(-1).tolist(),
        "centerline": center.round(4).reshape(-1).tolist(),
        "spawn_position": [float(spawn[0]), float(spawn[1] + 1.0), float(spawn[2])],
        "spawn_yaw_degrees": float(yaw),
        "notes": "Baked local collision/layout mesh. No Google Street View or Google tiles.",
    }
    path.write_text(json.dumps(payload))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--route", type=Path, default=DEFAULT_ROUTE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--spacing", type=float, default=2.0, help="resample spacing metres")
    parser.add_argument("--half-width", type=float, default=4.0, help="road half-width metres")
    parser.add_argument(
        "--synthetic-dem",
        action="store_true",
        help="skip network DEM and use a gentle synthetic grade (offline CI)",
    )
    args = parser.parse_args()

    lonlat, props = load_centerline(args.route)
    print(f"loaded {len(lonlat)} vertices from {args.route}")
    lonlat = resample_polyline(lonlat, spacing_m=args.spacing)
    print(f"resampled to {len(lonlat)} @ {args.spacing}m")

    if args.synthetic_dem:
        # Gentle sinusoidal grade for offline runs — still OSM plan, not Google
        s = np.linspace(0, 2 * math.pi, len(lonlat), endpoint=False)
        elev = 15.0 + 2.0 * np.sin(s)
        print("using synthetic DEM profile")
    else:
        elev = fetch_elevations(lonlat)
        elev = smooth_elev(elev, size=5)
        print(f"DEM elev range {elev.min():.1f} .. {elev.max():.1f} m")

    origin = lonlat[0].copy()
    en = lonlat_to_local_en(lonlat, origin)
    verts, tris, center = build_ribbon(en, elev, half_width_m=args.half_width)

    args.out.mkdir(parents=True, exist_ok=True)
    obj_path = args.out / "road_ribbon.obj"
    gltf_path = args.out / "road_ribbon.gltf"
    json_path = args.out / "track_mesh.json"
    write_obj(obj_path, verts, tris)
    write_gltf(gltf_path, verts, tris)
    write_track_json(json_path, verts, tris, center, props, origin)

    # Also copy JSON into Unity StreamingAssets for runtime load
    unity_sa = ROOT / "unity" / "StreetViewRacerSpike" / "Assets" / "StreamingAssets"
    if unity_sa.is_dir():
        (unity_sa / "track_mesh.json").write_text(json_path.read_text())
        print(f"copied track_mesh.json → {unity_sa}")

    print(f"wrote {obj_path}")
    print(f"wrote {gltf_path}")
    print(f"wrote {json_path}")
    print(f"verts={len(verts)} tris={len(tris)} length≈{sum(haversine_m(lonlat[i], lonlat[i+1]) for i in range(len(lonlat)-1)):.0f}m")
    return 0


if __name__ == "__main__":
    sys.exit(main())
