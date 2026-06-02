# BiciValladolid — PoC

Proof-of-concept bike router for Valladolid that routes **door-to-door over the
real street network while strongly preferring the official bike lanes** — instead
of the illegal/awkward routes generic map apps produce.

Search an address (or click two points) → it computes a route. A slider sets how
hard to prefer bike lanes: far left is the plain shortest path (Google-style), far
right takes long detours to stay on lanes "a toda costa".

![BiciValladolid — route from Plaza Mayor to Paseo Zorrilla 100](docs/hero.png)

### The bike-lane preference slider

Move the slider, keep the same origin/destination — the route trades distance for
bike-lane coverage. Example, N→S across the city:

| Slider | Distance | On bike lane |
|--------|----------|--------------|
| Ruta más corta (0) | 7.4 km | 56% |
| Equilibrada (40) | 9.0 km | 83% |
| Máx. carril bici (100) | 12.2 km | 85% |

At the maximum it loops all the way onto the ring of segregated lanes rather than
cut through on main roads — much longer, but almost entirely on bike infrastructure.

```bash
npm install
npm run dev               # http://localhost:5173
./scripts/fetch-data.sh   # refresh all data + rebuild the graph (optional)
```

## Data sources

| What | Source | Layer | License |
|------|--------|-------|---------|
| Bike lanes, parking, BIKI | [Ayuntamiento de Valladolid ArcGIS](https://gisava.valladolid.es/server/rest/services/) | `CarrilBiciTematico_Feature/MapServer` 4 / 0 / 1 | CC BY 3.0 ES |
| Addresses (geocoding) | Ayuntamiento de Valladolid ArcGIS | `Buscar_partido140825/FeatureServer/0` (Portales) | CC BY 3.0 ES |
| Street network | [OpenStreetMap](https://www.openstreetmap.org/) via Overpass | `way[highway]` | ODbL |

The bike lanes carry `TIPO` (exclusivo / compartido / ciclocarril) and `SENTIDO`
(one-way). The city's `Calles` layer was **not** usable for routing — it's a
geocoding layer of disconnected stubs (planarizing 1929 streets gave a graph with
~2100 components, giant = 3%). OSM provides proper topology (ways share node ids
at intersections), so it's the routing base; the official lanes are the
authoritative overlay grafted on top.

## How it works

**Offline build — `scripts/build_graph.py`** (stdlib only) produces
`public/data/graph.json`:

1. **OSM streets** → split each bikeable way at shared/intersection nodes into
   graph edges. Excludes motorway/trunk/steps; allows footway/path only when
   `bicycle=yes|designated|permissive`. Carries `oneway`.
2. **City bike lanes** → exploded to per-vertex edges, snapped to a 5 m grid.
3. **Connectors** → each lane node is grafted to the nearest street node within
   25 m so you can get on/off a lane.

Result: **31k nodes, 46k edges, one giant component covering 99%** of the network.

**Browser — `src/graph.ts`** loads the graph and runs Dijkstra. Each edge has a
"discomfort" penalty (bike lanes ~0, residential 1.0, secondary 3.0, primary 4.5…)
and the cost is `dist × (1 + laneWeight × penalty)`. The **slider** sets
`laneWeight` (0 → shortest path; up to ~10 → big roads cost ~46× their length, so
the router takes long detours to stay on lanes). Penalties and one-way enforcement
are applied at query time — the slider re-routes live without rebuilding.

**Address search — `src/geocode.ts`.** ArcGIS `LIKE` is accent-sensitive and the
layer has 26k addresses, so the 1.6k distinct street names are preloaded once and
autocompleted in the browser with accent folding (so "agreda" matches "ÁGREDA").
The chosen street + house number is then resolved to a point with one targeted
query (falling back to the nearest number, then the street midpoint). Endpoints
snap to the nearest graph node (~within 20 m), so off-lane addresses route fine.

Verified example (NE → SW, both addresses off any lane, snapped within ~20 m):

| Mode | Distance | On bike lane |
|------|----------|--------------|
| Prefer bike lanes | 5.32 km | **96%** |
| Shortest (Google-style) | 4.69 km | 45% |

## Known limitations / next steps

- **Geocoding is substring-match, not fuzzy** — typos won't match, and it covers
  street names only (no POIs/landmarks). A typo-tolerant index or a POI layer
  would help.
- **Street edges are straight** between intersections (geometry collapsed to save
  size); bike-lane edges keep full detail. Store edge polylines if prettier street
  curves matter.
- **One-way** uses OSM `oneway` (+ `oneway:bicycle=no` contraflow) and the city
  `SENTIDO`; bike contraflow exceptions aren't exhaustively modelled.
- **Cost = weighted distance, not time** — no slope, surface, lights, or traffic.
- **Lane vs OSM-cycleway overlap** isn't deduplicated; both exist in the graph and
  the cheaper one is chosen. Fine for routing, slightly double-counts in stats.
