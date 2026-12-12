# City Pulse

A live, Google Earth-style 3D digital twin of **Bhayander East and West** (Mira-Bhayander, Maharashtra, India) that runs in any modern browser. No build step, no API keys, no server.

**Live site:** https://j9505765-crypto.github.io/city-pulse-2.0/  (this repo, build 5.1)
**Original repo:** https://github.com/jiteshoffice1234-star/city-pulse
**Accuracy report:** [ACCURACY.md](ACCURACY.md)  
**Living City asset shortlist:** [LIVING_CITY_ASSETS.md](LIVING_CITY_ASSETS.md)  
**Train model generator:** [blender_western_suburban_rake.py](blender_western_suburban_rake.py)  
**NPC animation baker:** [blender_build_living_city_npcs.py](blender_build_living_city_npcs.py)  
**Optional model folder:** [assets/living_city/README.md](assets/living_city/README.md)  
**Third-party notices:** [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
**Datasets and options considered:** [DATASETS.md](DATASETS.md)  
**Real data only** switch (Settings, off by default) hides simulated extras.

## What you can do

- **Explore** with drag, pan, zoom-to-cursor, right-drag tilt/rotate, double-click zoom, touch pan/pinch/twist, compass north reset and keyboard shortcuts (press `?` in the app).
- **Measure** straight-line distances by selecting two ground points; coordinates and distance appear in the place card.
- **Modes**: Explore, Drone tour, Fly (W A S D, Q E up/down, Shift fast, camera banks into turns), Tag (drop your own pins, saved in your browser only).
- **Layers**: Satellite (Sentinel-2 photo ground) or clean Map style.
- **Time of day** slider and a clock that can run on its own: sunrise, dusk, night with lit windows, street lights and train headlights.
- **Weather**: clear, rain, monsoon (with lightning).
- **Real geography**: 31,215 building footprints, 597 km of roads, 59 km of railway with moving Western Railway trains and overhead catenary, creek, wetlands, salt pans, 1,016 named places, 59 real bus stops, 57 railway level crossings, and real terrain elevation (hills up to ~215 m at the national-park edge).
- **Search** stations, areas, hospitals, schools, banks and more, with category chips (Stations, Hospitals, Pharmacies, Banks, Schools, Hotels, Worship, Parks) that list the nearest matches with distance.
- **Living City simulation:** varied NPC ages and body sizes, male/female silhouettes, walking, idle, talking gestures and seated poses around benches; roaming street dogs and cats; distinct cars, autos, buses and trucks with windows and wheels; nine-coach commuter trains with visible seats, riders, doors, bogies and roof details. Trains dwell at mapped Bhayandar/Mira Road stops and platform crowds board, ride and disembark.
- **Optional detailed GLB assets:** the runtime can load rigged human/dog/cat GLBs and a detailed nine-coach rake when the documented files are added. The procedural simulation remains the fallback. A Blender 4.x script generates the detailed train rake.
- Works on phones (adaptive quality) and desktop.

## Architecture

- Static site: `index.html` + `style.css` + ES modules in `js/`, vendored [three.js](https://threejs.org) (MIT) in `vendor/`. No build step; GitHub Pages serves the repo root.
- All geographic data is baked at build time into flat files in `data/` and loaded once; the site calls no live map or tile API except the imagery and elevation tile CDNs listed below.
- `city.json`: buildings, roads, railway, water, landuse, places, POIs (window of 9,560 x 8,940 m around 19.295 N, 72.855 E; equirectangular metre offsets).
- `roadnames.json`, `crossings.json` (derived road/rail intersections), `busstops.json` (real OSM bus stops), `terrain.bin` (24 m elevation grid, Int16, 0.25 m units, relief above a 20 m urban base).
- Rendering: buildings, roads and lights merged into 500 m chunks with distance culling; instanced meshes for trees, procedural people, animals, road vehicles and train parts; optional rigged GLB actors and detailed train rake. Adaptive quality reduces actor and vehicle counts on phones and falls back automatically if the frame rate drops.

## Data sources and licences

| Data | Source | Licence |
| --- | --- | --- |
| Roads, railway, water, landuse, places, POIs, bus stops | OpenStreetMap (Geofabrik India extract + Overpass) | [ODbL](https://www.openstreetmap.org/copyright) |
| Building footprints and most heights | Google Open Buildings and Microsoft ML Buildings via Overture Maps, merged with OSM | ODbL / CDLA-Permissive |
| Satellite ground imagery | EOX Sentinel-2 cloudless 2016, zoom 14 (~10 m/px) | [CC BY 4.0](https://cloudless.eox.at), contains modified Copernicus Sentinel data 2016 |
| Terrain elevation | Mapzen Terrarium tiles (AWS Open Data, includes Copernicus GLO-30) | free open-data usage, see AWS registry |
| three.js, OrbitControls | three.js project | MIT |

No paid service, API key or billing is used anywhere. Nothing is scraped from Google Maps or Google Earth.

## Accuracy methodology

See [ACCURACY.md](ACCURACY.md). In short: coverage metrics are labeled
source-coverage checks (they compare against the same OSM/Overture data the
map is built from, so they are not independent validation). Building
positions, heights, road/rail alignment, landmark positions, imagery
alignment and terrain accuracy are marked **unmeasured** unless an
independent reference exists, and unmeasured metrics never count toward an
accuracy percentage. Estimated building heights are never presented as
measured.

## Deployment

1. Edit files under `site/`.
2. `./pack.sh` flattens `site/` into `dist/` (rewrites the `data/` paths).
3. Upload the changed files in `dist/` to the repo root on `main` (GitHub web upload works).
4. GitHub Pages serves the repo root. Verify the live URL after each change.

Branches: `main` is live. `dev` is for development. `backup-v3.3` is a rollback baseline pinned at the v3.3 build.


## Build 5.1 realism pass (2026-12-12)

Changes, all renderer-side; no new data, no paid services, no API keys:

- **Shadows**: PCF soft shadows, shadow frustum that follows the view (0.1-1.1 km box, so texels stay small where the camera is), 1024/2048/4096 maps by quality, tuned bias. Buildings, trees, props and station roofs now cast; ground, roads, land-use, water and terrain receive. Low quality got cheap shadows instead of none.
- **Sun and ambient**: stronger directional sun, lower hemisphere fill, so shadowed faces and cast shadows actually read. Exposure 1.22 to 1.08.
- **Haze**: fog density roughly halved, so distance fades instead of washing the whole city grey.
- **Colour grade**: cool shadows, warm highlights (split tone) in the existing grade pass.
- **Water**: creek, sea and rivers now use a Phong surface with sky-fresnel reflection, sun glint and three ripple bands, instead of flat vertex colour.
- **Roads**: procedural asphalt grain.
- **Contact shading**: baked building-footprint AO is stronger and sharper; wall bases darken over the first 9 m; roofs take more of the Sentinel-2 colour under them, with per-building tone variation.

Still not photo-real, and cannot be on free data: the ground is a 2016 Sentinel-2 mosaic at about 10 m per pixel, building heights are partly floor-count estimates, and there is no photogrammetric mesh (Google's is paid).

## Known limitations

- Imagery is a 2016 Sentinel-2 mosaic at ~10 m/px: new construction since 2016 is not visible and fine detail is soft.
- ~49% of building heights are estimates; many dataset heights are level-count defaults, not measurements.
- Level-crossing positions are derived from road/track intersections; a crossing that is really a bridge may show a gate.
- Hawker stalls, auto-rickshaw queues, pedestrians, animals, vehicles and train operations are illustrative procedural simulations, not surveyed people, live traffic feeds or official railway timetables. Vehicle shapes are generic archetypes, not exact branded models.
- No Street View or photoreal 3D mesh: Google's Photorealistic 3D Tiles require an API key and billing, which this project deliberately avoids.
- Mobile is tested in a desktop test browser at a phone profile, not yet on a physical phone.

## Rebuilding the data

`bake.py` and `extract.py` (in `tools/` of the full source tree when present) read a Geofabrik `.pbf`, clip to the Bhayander window and write `city.json`. `terrain.bin` is generated from Terrarium z=13 tiles (elevation = R*256 + G + B/256 - 32768, relief clamped above 20 m). `busstops.json` comes from an Overpass `highway=bus_stop` query.

## Credits

- Map data: © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright). Please keep this credit if you reuse `city.json`.
- Code in this repo: MIT, see `LICENSE`. Three.js example loader utilities are documented in `THIRD_PARTY_NOTICES.md`.

## Main creek (Map and Terrain modes)
The wide Vasai/Ulhas creek is drawn from a water mask classified from the 2016 Sentinel-2 imagery (EOxCloudless, CC BY 4.0): smooth grey-brown surface, large connected area. It is a tide-dependent snapshot, not a surveyed shoreline. Satellite mode shows the imagery itself. Trees were not added: OSM has no tree nodes here and a vegetation mask from 10 m RGB imagery was too unreliable to place trees.
