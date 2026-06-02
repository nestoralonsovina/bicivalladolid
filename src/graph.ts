// Routable graph for Valladolid, loaded from the prebuilt graph.json
// (see scripts/build_graph.py). It combines the OSM street network with the
// official city bike lanes; this module just applies cost preferences and runs
// Dijkstra. Cost factors and one-way enforcement are applied at query time, so
// the UI toggles take effect without rebuilding anything.

export type LonLat = [number, number];

export interface GraphData {
  nodes: [number, number][];
  kinds: string[];
  edges: [number, number, number, number, number][]; // a, b, dist, kindIdx, oneway
}

// Per-kind "discomfort" penalty (0 = ideal bike infrastructure). The route cost
// of an edge is  dist * (1 + laneWeight * penalty), so at laneWeight 0 every kind
// costs its plain distance (shortest path), and as laneWeight grows the gap
// between a bike lane (penalty ~0) and a big road (penalty ~4.5) widens without
// bound — the router will take ever-longer detours to stay on lanes.
const PENALTY: Record<string, number> = {
  // official city lanes (authoritative; TIPO is truncated to "ciclocarri")
  exclusivo: 0.0,
  compartido: 0.3,
  ciclocarri: 0.4,
  ciclocarril: 0.4,
  // OSM streets
  cycleway: 0.1,
  living_street: 0.6,
  residential: 1.0,
  connector: 1.0,
  unclassified: 1.2,
  service: 1.4,
  track: 1.5,
  path: 1.6,
  tertiary: 1.8,
  tertiary_link: 1.8,
  pedestrian: 2.0,
  footway: 2.0,
  secondary: 3.0,
  secondary_link: 3.0,
  primary: 4.5,
  primary_link: 4.5,
};
const DEFAULT_PENALTY = 1.5;

const LANE_KINDS = new Set(["exclusivo", "compartido", "ciclocarri", "ciclocarril"]);

export interface RouteResult {
  coords: LonLat[];
  distM: number;
  onLaneM: number; // metres on official bike lanes
  streetM: number; // metres on streets / connectors / cycleways
  byKind: Record<string, number>;
}

interface Adj {
  to: number;
  dist: number;
  kind: number;
  oneway: boolean;
  reverse: boolean; // true if traversing this edge against its stored direction
}

const R = 6371000;
function hav(a: LonLat, b: LonLat): number {
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const la1 = (a[1] * Math.PI) / 180;
  const la2 = (b[1] * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface RouteOpts {
  respectOneWay: boolean;
  laneWeight: number; // 0 = shortest path; higher = stronger bike-lane preference
}

export class BikeGraph {
  nodes: LonLat[];
  kinds: string[];
  adj: Adj[][];
  components: number[] = [];
  componentSizes = new Map<number, number>();

  constructor(data: GraphData) {
    this.nodes = data.nodes as LonLat[];
    this.kinds = data.kinds;
    this.adj = Array.from({ length: this.nodes.length }, () => []);
    for (const [a, b, dist, kind, ow] of data.edges) {
      const oneway = ow === 1;
      this.adj[a].push({ to: b, dist, kind, oneway, reverse: false });
      this.adj[b].push({ to: a, dist, kind, oneway, reverse: true });
    }
    this.computeComponents();
  }

  static async load(url: string): Promise<BikeGraph> {
    const data: GraphData = await (await fetch(url)).json();
    return new BikeGraph(data);
  }

  private computeComponents() {
    this.components = new Array(this.nodes.length).fill(-1);
    let c = 0;
    for (let s = 0; s < this.nodes.length; s++) {
      if (this.components[s] !== -1) continue;
      const stack = [s];
      this.components[s] = c;
      while (stack.length) {
        const n = stack.pop()!;
        for (const e of this.adj[n])
          if (this.components[e.to] === -1) {
            this.components[e.to] = c;
            stack.push(e.to);
          }
      }
      c++;
    }
    this.componentSizes.clear();
    for (const id of this.components)
      this.componentSizes.set(id, (this.componentSizes.get(id) ?? 0) + 1);
  }

  nearestNode(p: LonLat): { node: number; distM: number } {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const d = hav(p, this.nodes[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return { node: best, distM: bestD };
  }

  private cost(dist: number, kind: number, laneWeight: number): number {
    if (laneWeight <= 0) return dist; // pure shortest distance
    const penalty = PENALTY[this.kinds[kind]] ?? DEFAULT_PENALTY;
    return dist * (1 + laneWeight * penalty);
  }

  route(from: LonLat, to: LonLat, opts: RouteOpts): RouteResult | null {
    const s = this.nearestNode(from).node;
    const t = this.nearestNode(to).node;
    if (s < 0 || t < 0 || this.components[s] !== this.components[t]) return null;

    const N = this.nodes.length;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const prevKind = new Int32Array(N).fill(-1);
    dist[s] = 0;

    const heap: [number, number][] = [[0, s]];
    const push = (c: number, n: number) => {
      heap.push([c, n]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = (): [number, number] => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };

    while (heap.length) {
      const [c, n] = pop();
      if (c > dist[n]) continue;
      if (n === t) break;
      for (const e of this.adj[n]) {
        // can't go against a one-way edge when enforcement is on
        if (opts.respectOneWay && e.oneway && e.reverse) continue;
        const nc = c + this.cost(e.dist, e.kind, opts.laneWeight);
        if (nc < dist[e.to]) {
          dist[e.to] = nc;
          prev[e.to] = n;
          prevKind[e.to] = e.kind;
          push(nc, e.to);
        }
      }
    }

    if (prev[t] === -1 && t !== s) return null;

    const path: number[] = [];
    for (let n = t; n !== -1; n = prev[n]) path.push(n);
    path.reverse();

    const coords: LonLat[] = path.map((n) => this.nodes[n]);
    let onLaneM = 0, streetM = 0;
    const byKind: Record<string, number> = {};
    for (let i = 1; i < path.length; i++) {
      const seg = hav(this.nodes[path[i - 1]], this.nodes[path[i]]);
      const kind = this.kinds[prevKind[path[i]]] ?? "?";
      byKind[kind] = (byKind[kind] ?? 0) + seg;
      if (LANE_KINDS.has(kind)) onLaneM += seg;
      else streetM += seg;
    }
    return { coords, distM: onLaneM + streetM, onLaneM, streetM, byKind };
  }
}
