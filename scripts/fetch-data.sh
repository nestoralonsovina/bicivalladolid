#!/usr/bin/env bash
# Refresh all data and rebuild the routable graph.
#   1. city bike-lane / parking / BIKI layers  (ArcGIS, CC BY 3.0 ES)
#   2. OSM street network for Valladolid        (Overpass, ODbL)
#   3. build public/data/graph.json             (streets + lanes + connectors)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p public/data scripts/cache

BASE="https://gisava.valladolid.es/server/rest/services/CarrilBiciTematico_Feature/MapServer"
Q='query?where=1%3D1&outSR=4326&returnGeometry=true&f=geojson'

echo "[1/3] City layers (Ayuntamiento de Valladolid)…"
curl -s "$BASE/4/$Q&outFields=TIPO,SENTIDO,OBJECTID" -o public/data/carril_bici.geojson
curl -s "$BASE/0/$Q&outFields=*" -o public/data/aparcamiento.geojson
curl -s "$BASE/1/$Q&outFields=*" -o public/data/biki.geojson

echo "[2/3] OSM street network (Overpass)…"
BBOX="41.533,-4.815,41.711,-4.637"   # Valladolid + margin
curl -s --max-time 180 \
  -H "User-Agent: BiciValladolid-PoC/0.1" \
  -X POST "https://overpass-api.de/api/interpreter" \
  --data-urlencode "data=[out:json][timeout:120];(way[\"highway\"](${BBOX}););out body;>;out skel qt;" \
  -o scripts/cache/osm.json

echo "[3/3] Building graph…"
python3 scripts/build_graph.py   # stdlib only, no extra deps
echo "Done."
