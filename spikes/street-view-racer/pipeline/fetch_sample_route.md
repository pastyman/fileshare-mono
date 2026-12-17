# Fetching / refreshing the sample OSM route

`data/sample_route.geojson` is already checked in. To rebuild a connected centerline from live OSM:

1. Prefer the public OSM map API (no Google):

   ```text
   https://api.openstreetmap.org/api/0.6/map?bbox=WEST,SOUTH,EAST,NORTH
   ```

   Kensington sample bbox used for the spike: `-0.1800,51.4965,-0.1700,51.5030`.

2. Keep only `highway` in `{primary,secondary,tertiary,residential,unclassified,trunk,living_street}`.

3. Chain ways by shared node ids into a closed loop (~0.5–2 km). Document way ids + any `reversed` flags in GeoJSON properties.

4. Re-run `bake_road_ribbon.py`.

Overpass is optional; it was flaky during this spike, so the GeoJSON was built from `/api/0.6/map` instead.
