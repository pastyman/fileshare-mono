# Sample route attribution

## OpenStreetMap

Route geometry is derived from OpenStreetMap ways.

- **License:** ODbL 1.0 — © OpenStreetMap contributors  
- **Credit:** https://www.openstreetmap.org/copyright  

### Sample: Kensington loop (London)

Approximate closed urban loop near the Royal Albert Hall (~1.2 km).

| Field | Value |
| --- | --- |
| Start / join | lat **51.500067**, lon **-0.174448** (Exhibition Road ∩ Prince Consort Road) |
| Bbox (approx) | S 51.4997, W -0.1791, N 51.5019, E -0.1744 |

**OSM way ids** (order along the sample centerline; some segments reversed when chaining):

- `299032751`, `943673803`, `943673804` — Prince Consort Road  
- `5079973` — Queen's Gate  
- `72454100` — Kensington Road  
- `1418842639`, `198261233`, `1418842641`, `372971026`, `1418842640`, `813381224`, `198261231` — Kensington Gore  
- `389104336`, `34401602` — Exhibition Road  

See `sample_route.geojson` for full properties and coordinates.

## Elevation (DEM)

Heights are sampled from **OpenTopoData** (`mapzen` dataset) — not Google Elevation / Street View.

## Explicitly not used

- Google Street View imagery or panoramas  
- Google Maps / Photorealistic 3D Tiles downloaded or cached for baking  
- Any Google-derived mesh for collision or layout  
