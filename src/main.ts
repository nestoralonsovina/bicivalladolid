import maplibregl from "maplibre-gl";
import { BikeGraph, type LonLat, type RouteResult } from "./graph.ts";
import { Geocoder, type Suggestion } from "./geocode.ts";

// ---- basemap (no API key: CARTO Positron raster) ----
const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {
      carto: {
        type: "raster",
        tiles: [
          "https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png",
          "https://b.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png",
          "https://c.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png",
        ],
        tileSize: 256,
        attribution: "© OpenStreetMap, © CARTO",
      },
    },
    layers: [{ id: "carto", type: "raster", source: "carto" }],
  },
  center: [-4.728, 41.652],
  zoom: 13,
});
map.addControl(new maplibregl.NavigationControl(), "top-right");

let graph: BikeGraph;
const geocoder = new Geocoder();
let start: LonLat | null = null;
let end: LonLat | null = null;
let startMarker: maplibregl.Marker | null = null;
let endMarker: maplibregl.Marker | null = null;

const $ = (id: string) => document.getElementById(id)!;

// Slider 0..100 -> laneWeight. Squared so the high end ramps up hard: at 100 a
// big road costs ~46× its length vs a bike lane, forcing long detours onto lanes.
const sliderToWeight = (s: number) => (s / 100) ** 2 * 10;

const opts = () => ({
  respectOneWay: (($("oneway") as HTMLInputElement).checked),
  laneWeight: sliderToWeight(+($("prefer") as HTMLInputElement).value),
});

function prefLabel(s: number): string {
  if (s === 0) return "Ruta más corta";
  if (s <= 33) return "Ligera";
  if (s <= 66) return "Equilibrada";
  if (s < 100) return "Fuerte";
  return "Máxima (a toda costa)";
}

const LANE_COLOR: maplibregl.ExpressionSpecification = [
  "match",
  ["get", "TIPO"],
  "exclusivo", "#15803d",
  "compartido", "#f59e0b",
  "ciclocarri", "#6366f1",
  "ciclocarril", "#6366f1",
  "#15803d",
];

const loadJSON = (p: string) => fetch(p).then((r) => r.json());

function showDiag() {
  const sizes = [...graph.componentSizes.values()].sort((a, b) => b - a);
  const total = graph.nodes.length;
  const giant = total ? Math.round((sizes[0] / total) * 100) : 0;
  $("diag").innerHTML =
    `Grafo: ${total.toLocaleString("es")} nodos · ${graph.componentSizes.size} ` +
    `componentes · mayor = ${giant}% de la red.<br>` +
    `Red de calles (OpenStreetMap) + carril bici oficial. El enrutado prefiere ` +
    `el carril bici y usa la calle solo cuando hace falta.`;
}

function computeRoute() {
  if (!start || !end) return;
  const res = graph.route(start, end, opts());
  drawRoute(res);
  showResult(res);
  if (res && res.coords.length) fitTo(res.coords);
}

function fitTo(coords: LonLat[]) {
  const b = coords.reduce(
    (acc, c) => acc.extend(c as [number, number]),
    new maplibregl.LngLatBounds(coords[0] as [number, number], coords[0] as [number, number])
  );
  map.fitBounds(b, { padding: 70, maxZoom: 16, duration: 600 });
}

function drawRoute(res: RouteResult | null) {
  (map.getSource("route") as maplibregl.GeoJSONSource).setData({
    type: "FeatureCollection",
    features: res
      ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: res.coords } }]
      : [],
  } as any);
}

const fmt = (m: number) => (m >= 1000 ? (m / 1000).toFixed(2) + " km" : Math.round(m) + " m");

function showResult(res: RouteResult | null) {
  const el = $("result");
  el.classList.remove("hidden");
  if (!res) {
    el.innerHTML =
      `<strong>Sin ruta</strong><div class="warn">Los puntos están en partes ` +
      `desconectadas de la red. Prueba otra ubicación.</div>`;
    return;
  }
  const pct = res.distM ? Math.round((res.onLaneM / res.distM) * 100) : 0;
  const rows = Object.entries(res.byKind)
    .sort((a, b) => b[1] - a[1])
    .map(([k, m]) => `<div class="stat"><span>${k}</span><span>${fmt(m)}</span></div>`)
    .join("");
  el.innerHTML =
    `<div class="big">${fmt(res.distM)}</div>` +
    `<div class="stat"><span>En carril bici</span><span>${fmt(res.onLaneM)} (${pct}%)</span></div>` +
    `<div class="stat"><span>Por calle</span><span>${fmt(res.streetM)}</span></div>` +
    `<hr style="border:none;border-top:1px solid #d1fae5;margin:8px 0">` +
    `<div style="font-size:11px;color:#666;margin-bottom:4px">Desglose por vía</div>` +
    rows +
    `<div class="warn" style="margin-top:8px">PoC: coste = distancia ponderada por tipo de vía, no tiempo real.</div>`;
}

function setEndpoint(which: "start" | "end", p: LonLat, label?: string) {
  if (which === "start") {
    start = p;
    startMarker?.remove();
    startMarker = new maplibregl.Marker({ color: "#16a34a" }).setLngLat(p).addTo(map);
    if (label !== undefined) ($("from") as HTMLInputElement).value = label;
  } else {
    end = p;
    endMarker?.remove();
    endMarker = new maplibregl.Marker({ color: "#dc2626" }).setLngLat(p).addTo(map);
    if (label !== undefined) ($("to") as HTMLInputElement).value = label;
  }
  if (start && end) computeRoute();
  else map.flyTo({ center: p, zoom: Math.max(map.getZoom(), 15), duration: 600 });
}

function placePoint(lngLat: { lng: number; lat: number }) {
  const p: LonLat = [lngLat.lng, lngLat.lat];
  const coordLabel = `📍 ${p[1].toFixed(5)}, ${p[0].toFixed(5)}`;
  if (!start || (start && end)) {
    // start a fresh pair
    end = null;
    endMarker?.remove();
    endMarker = null;
    ($("to") as HTMLInputElement).value = "";
    drawRoute(null);
    $("result").classList.add("hidden");
    setEndpoint("start", p, coordLabel);
  } else {
    setEndpoint("end", p, coordLabel);
  }
}

function clearRoute() {
  start = end = null;
  startMarker?.remove();
  endMarker?.remove();
  startMarker = endMarker = null;
  ($("from") as HTMLInputElement).value = "";
  ($("to") as HTMLInputElement).value = "";
  drawRoute(null);
  $("result").classList.add("hidden");
}

// ---- address autocomplete ----
function setupAutocomplete(inputId: string, listId: string, which: "start" | "end") {
  const input = $(inputId) as HTMLInputElement;
  const list = $(listId) as HTMLUListElement;
  let items: Suggestion[] = [];
  let active = -1;
  let timer: number | undefined;

  const close = () => {
    list.classList.remove("open");
    list.innerHTML = "";
    active = -1;
  };

  const render = () => {
    list.innerHTML = items
      .map((s, i) => `<li data-i="${i}" class="${i === active ? "active" : ""}">${s.label}</li>`)
      .join("");
    list.classList.toggle("open", items.length > 0);
  };

  const choose = async (i: number) => {
    const s = items[i];
    if (!s) return;
    input.value = s.label;
    close();
    const pt = await geocoder.resolve(s);
    if (pt) setEndpoint(which, pt, s.label);
    else input.value = s.label + " (no encontrado)";
  };

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      items = geocoder.suggest(input.value);
      active = -1;
      render();
    }, 120);
  });

  input.addEventListener("keydown", (e) => {
    if (!list.classList.contains("open")) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(active + 1, items.length - 1); render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(active - 1, 0); render(); }
    else if (e.key === "Enter") { e.preventDefault(); choose(active >= 0 ? active : 0); }
    else if (e.key === "Escape") close();
  });

  list.addEventListener("mousedown", (e) => {
    const li = (e.target as HTMLElement).closest("li");
    if (li) { e.preventDefault(); choose(parseInt(li.getAttribute("data-i")!, 10)); }
  });

  input.addEventListener("blur", () => window.setTimeout(close, 150));
}

map.on("load", async () => {
  const [lanes, parking, biki, g] = await Promise.all([
    loadJSON("/data/carril_bici.geojson"),
    loadJSON("/data/aparcamiento.geojson"),
    loadJSON("/data/biki.geojson"),
    BikeGraph.load("/data/graph.json"),
  ]);
  graph = g;
  geocoder.load().catch(() => {/* search degrades to map-click only */});

  map.addSource("lanes", { type: "geojson", data: lanes });
  map.addSource("parking", { type: "geojson", data: parking });
  map.addSource("biki", { type: "geojson", data: biki });
  map.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });

  map.addLayer({
    id: "lanes",
    type: "line",
    source: "lanes",
    paint: { "line-color": LANE_COLOR, "line-width": 2.5, "line-opacity": 0.85 },
  });
  map.addLayer({
    id: "parking",
    type: "circle",
    source: "parking",
    layout: { visibility: "none" },
    paint: { "circle-radius": 3.5, "circle-color": "#0ea5e9", "circle-stroke-width": 1, "circle-stroke-color": "#fff" },
  });
  map.addLayer({
    id: "biki",
    type: "circle",
    source: "biki",
    layout: { visibility: "none" },
    paint: { "circle-radius": 4.5, "circle-color": "#dc2626", "circle-stroke-width": 1, "circle-stroke-color": "#fff" },
  });
  map.addLayer({
    id: "route",
    type: "line",
    source: "route",
    paint: { "line-color": "#111", "line-width": 5, "line-opacity": 0.9 },
    layout: { "line-cap": "round", "line-join": "round" },
  });

  showDiag();
  map.on("click", (e) => placePoint(e.lngLat));
  map.getCanvas().style.cursor = "crosshair";

  (window as any).bici = {
    get map() { return map; },
    get graph() { return graph; },
    geocoder,
    route: (a: LonLat, b: LonLat) => graph.route(a, b, opts()),
    place: (lng: number, lat: number) => placePoint({ lng, lat }),
  };

  applyUrlParams();
});

// Shareable/deep-link route: ?from=lon,lat&to=lon,lat&w=0..100 (&fl=&tl= labels)
function applyUrlParams() {
  const q = new URLSearchParams(location.search);
  const w = q.get("w");
  if (w !== null) {
    ($("prefer") as HTMLInputElement).value = w;
    $("prefer-val").textContent = prefLabel(+w);
  }
  const coord = (s: string | null): LonLat | null => {
    const [lon, lat] = (s ?? "").split(",").map(Number);
    return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
  };
  const label = (p: LonLat) => `📍 ${p[1].toFixed(5)}, ${p[0].toFixed(5)}`;
  const f = coord(q.get("from"));
  const t = coord(q.get("to"));
  if (f) setEndpoint("start", f, q.get("fl") ?? label(f));
  if (t) setEndpoint("end", t, q.get("tl") ?? label(t));
}

// ---- UI wiring ----
$("clear").addEventListener("click", clearRoute);
$("oneway").addEventListener("change", computeRoute);

let sliderTimer: number | undefined;
$("prefer").addEventListener("input", (e) => {
  $("prefer-val").textContent = prefLabel(+(e.target as HTMLInputElement).value);
  window.clearTimeout(sliderTimer);
  sliderTimer = window.setTimeout(computeRoute, 60); // debounce live drag
});
setupAutocomplete("from", "from-list", "start");
setupAutocomplete("to", "to-list", "end");

const layerToggle = (id: string, layer: string) =>
  $(id).addEventListener("change", (e) => {
    map.setLayoutProperty(layer, "visibility", (e.target as HTMLInputElement).checked ? "visible" : "none");
  });
layerToggle("lyr-lanes", "lanes");
layerToggle("lyr-parking", "parking");
layerToggle("lyr-biki", "biki");
