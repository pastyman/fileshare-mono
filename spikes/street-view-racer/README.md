# Street View Racer — OSM + Unity spike

Minimal MVP spike: **OpenStreetMap centerline → DEM drape → baked road ribbon → Unity arcade drive**.

Optional: stub for **Cesium for Unity** Photorealistic 3D Tiles (**stream only** + attribution).

## Hard rules

- **Do not** scrape Google Street View.
- **Do not** download/cache Google imagery or 3D tiles for offline baking or collision.
- Drive mesh and collision are **local/baked** from OSM + DEM only.
- Public track sharing is **out of scope** for this spike.

## Sample route

Kensington (London) closed loop ~1.2 km near the Royal Albert Hall.

| | |
| --- | --- |
| Start | lat **51.500067**, lon **-0.174448** |
| Ways | Prince Consort Road, Queen's Gate, Kensington Road/Gore, Exhibition Road |
| Details | [`data/sample_route.geojson`](data/sample_route.geojson), [`data/ATTRIBUTION.md`](data/ATTRIBUTION.md) |

OSM way ids (see GeoJSON for reverse flags):  
`299032751`, `943673803`, `943673804`, `5079973`, `72454100`, `1418842639`, `198261233`, `1418842641`, `372971026`, `1418842640`, `813381224`, `198261231`, `389104336`, `34401602`

## Pipeline (OSM → DEM → mesh)

```bash
cd spikes/street-view-racer
python3 -m pip install -r pipeline/requirements.txt
python3 pipeline/bake_road_ribbon.py
# offline / no DEM network:
python3 pipeline/bake_road_ribbon.py --synthetic-dem
```

**Steps the script performs**

1. Load GeoJSON centerline (lon/lat).
2. Resample ≈ every 2 m.
3. Sample elevation via OpenTopoData Mapzen (or `--synthetic-dem`).
4. Smooth Z; project to local east/north metres (origin = first point).
5. Extrude a road ribbon (±4 m half-width by default).
6. Write:
   - `output/road_ribbon.gltf` — interchange mesh  
   - `output/road_ribbon.obj` — easy Unity/DCC import  
   - `output/track_mesh.json` — flat arrays for Unity `JsonUtility`  
   - copies JSON → `unity/.../StreamingAssets/track_mesh.json`

## Browser drive (quick play)

No Unity Editor required — OSM route planner + Three.js drive:

```bash
cd spikes/street-view-racer
cp output/track_mesh.json web/track_mesh.json   # if you re-baked the sample
python3 -m http.server 8765 --bind 127.0.0.1 --directory web
# open http://127.0.0.1:8765/  → plan a route (or Kensington sample) → drive
```

**Plan route UI** (`index.html`): click map waypoints → OSRM (OSM) routing → DEM drape → bake ribbon → `drive.html`.

**Drive controls:** WASD / arrows · Space brake · C / 1–3 camera · R restart.

Spike route length cap ≈ 8 km. No Google Street View / tile bake.

## Unity drive spike

Requires **Unity 2022.3 LTS** (or compatible). This VM does not ship the Editor; open the project on a machine with Unity Hub.

1. Bake the track (above) so `StreamingAssets/track_mesh.json` exists.
2. Open `unity/StreetViewRacerSpike/` in Unity Hub.
3. Open scene `Assets/Scenes/DriveSpike.unity` (or press Play — `SpikeBootstrap` also auto-wires a blank scene).
4. Play.

**Controls:** WASD / arrows throttle & steer · Space brake · **R** restart at spawn.

**What you get:** baked ribbon with `MeshCollider`, cube arcade car (`ArcadeVehicle`), chase camera, on-screen hint. No Google assets.

### Optional Cesium Photorealistic 3D Tiles

1. Install [Cesium for Unity](https://cesium.com/learn/unity/) via Package Manager (not bundled here).
2. Set env vars (never commit keys):

   ```bash
   export GOOGLE_MAPS_API_KEY=your_key_here
   # and/or
   export CESIUM_ION_ACCESS_TOKEN=your_ion_token
   ```

3. Enable `CesiumTilesStub.enableStreamingOverlay` in the scene.
4. Wire a `Cesium3DTileset` as noted in `Assets/Scripts/CesiumTilesStub.cs`.
5. Keep driving on the **baked OSM** collider; stream tiles for scenery only; show attribution.

## Layout

```
spikes/street-view-racer/
  data/                 sample GeoJSON + attribution
  pipeline/             bake_road_ribbon.py
  output/               glTF / OBJ / track_mesh.json (generated)
  unity/StreetViewRacerSpike/
    Assets/Scripts/     loader, vehicle, camera, Cesium stub
    Assets/Scenes/      DriveSpike.unity
    Assets/StreamingAssets/track_mesh.json
```

## License notes

- OSM-derived geometry: **ODbL 1.0** — attribute OpenStreetMap contributors.
- Spike code in this folder: same as the host monorepo unless noted otherwise.
