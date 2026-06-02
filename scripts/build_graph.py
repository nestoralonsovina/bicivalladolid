#!/usr/bin/env python3
"""Build a routable bike graph for Valladolid.

Sources:
  - OSM (scripts/cache/osm.json) -> connected, bike-tagged STREET network.
    OSM ways share node ids at intersections, so topology is native: we just
    split ways at shared nodes into edges.
  - public/data/carril_bici.geojson -> the OFFICIAL city bike lanes, the
    authoritative overlay. Noded among themselves and grafted onto the street
    graph with short "connector" edges so you can get on/off a lane.

Output: public/data/graph.json  (nodes + interned edge kinds + edges)
The browser applies cost factors per kind and decides one-way enforcement,
so routing preferences stay tunable without rebuilding.
"""
import json
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OSM = os.path.join(ROOT, "scripts/cache/osm.json")
LANES = os.path.join(ROOT, "public/data/carril_bici.geojson")
OUT = os.path.join(ROOT, "public/data/graph.json")

SNAP_M = 5            # bike-lane vertex merge tolerance
CONNECT_M = 25        # graft distance: lane node -> nearest street node

# Streets a bicycle may legally/safely use. Value = ROUTING NOTE only; the
# actual cost factor lives in the browser. Anything not listed is excluded
# (motorway, trunk, steps, raceway, ...). footway/path/pedestrian are allowed
# only when bicycle tags permit (handled below).
STREET_KINDS = {
    "cycleway", "living_street", "residential", "unclassified", "service",
    "tertiary", "tertiary_link", "secondary", "secondary_link",
    "primary", "primary_link", "track", "path", "pedestrian", "footway",
}
ALWAYS_EXCLUDE = {
    "motorway", "motorway_link", "trunk", "trunk_link", "steps", "raceway",
    "proposed", "construction", "via_ferrata", "elevator", "corridor",
    "bus_guideway", "escape",
}

R = 6371000.0
def hav(a, b):
    dlat = math.radians(b[1] - a[1]); dlon = math.radians(b[0] - a[0])
    la1 = math.radians(a[1]); la2 = math.radians(b[1])
    h = math.sin(dlat/2)**2 + math.cos(la1)*math.cos(la2)*math.sin(dlon/2)**2
    return 2*R*math.asin(math.sqrt(h))


def way_is_bikeable(tags):
    hw = tags.get("highway")
    if hw in ALWAYS_EXCLUDE or hw not in STREET_KINDS:
        return False
    bike = tags.get("bicycle")
    if bike == "no":
        return False
    # foot-oriented ways only if bikes are explicitly welcome
    if hw in ("footway", "pedestrian", "path"):
        if bike not in ("yes", "designated", "permissive"):
            # paths are often shared in ES; allow generic 'path' but not footway
            if hw == "path" and bike is None:
                return True
            return False
    return True


def way_oneway(tags):
    if tags.get("oneway:bicycle") == "no":
        return 0           # bikes have contraflow
    ow = tags.get("oneway")
    if ow in ("yes", "true", "1"):
        return 1           # forward (way direction)
    if ow == "-1":
        return -1          # reversed
    if tags.get("junction") == "roundabout":
        return 1
    return 0


class Builder:
    def __init__(self):
        self.nodes = []                 # [lon,lat]
        self.kinds = []                 # interned kind names
        self._kind_idx = {}
        self.edges = []                 # [a,b,dist,kindIdx,oneway]

    def kind(self, name):
        i = self._kind_idx.get(name)
        if i is None:
            i = len(self.kinds); self.kinds.append(name); self._kind_idx[name] = i
        return i

    def add_edge(self, a, b, dist, kind, oneway=0):
        if a == b:
            return
        self.edges.append([a, b, round(dist, 1), self.kind(kind), oneway])

    # ---- OSM streets ----
    def add_osm(self, osm):
        coord = {}
        for e in osm["elements"]:
            if e["type"] == "node":
                coord[e["id"]] = (e["lon"], e["lat"])
        ways = [e for e in osm["elements"]
                if e["type"] == "way" and way_is_bikeable(e.get("tags", {}))]

        # a node is a graph vertex if used by >1 kept way, or is a way endpoint
        use = {}
        for w in ways:
            for nid in w["nodes"]:
                use[nid] = use.get(nid, 0) + 1
        is_vertex = set()
        for w in ways:
            nds = w["nodes"]
            for nid in nds:
                if use[nid] > 1:
                    is_vertex.add(nid)
            is_vertex.add(nds[0]); is_vertex.add(nds[-1])

        osm_node = {}   # osm id -> graph index (only for vertices)
        def gidx(nid):
            i = osm_node.get(nid)
            if i is None:
                i = len(self.nodes); self.nodes.append(list(coord[nid]))
                osm_node[nid] = i
            return i

        for w in ways:
            tags = w.get("tags", {})
            hw = tags["highway"]
            ow = way_oneway(tags)
            nds = [n for n in w["nodes"] if n in coord]
            if len(nds) < 2:
                continue
            seg_a = nds[0]; dist = 0.0; prev = coord[nds[0]]
            for nid in nds[1:]:
                cur = coord[nid]
                dist += hav(prev, cur); prev = cur
                if nid in is_vertex:
                    a = gidx(seg_a); b = gidx(nid)
                    if ow == -1:
                        self.add_edge(b, a, dist, hw, 1)
                    else:
                        self.add_edge(a, b, dist, hw, 1 if ow == 1 else 0)
                    seg_a = nid; dist = 0.0
        self.osm_node_indices = list(osm_node.values())
        print(f"  OSM: {len(ways)} bikeable ways -> {len(osm_node)} street nodes")

    # ---- city bike lanes (authoritative overlay) ----
    def add_lanes(self, fc):
        cell = SNAP_M / 111320.0
        index = {}
        lane_nodes = []
        def lnode(c):
            k = (round(c[0]/cell), round(c[1]/cell))
            i = index.get(k)
            if i is None:
                i = len(self.nodes); self.nodes.append([c[0], c[1]]); index[k] = i
                lane_nodes.append(i)
            return i
        ne = 0
        for f in fc["features"]:
            tipo = (f["properties"].get("TIPO") or "exclusivo").strip()
            ow = 1 if f["properties"].get("SENTIDO") == "1" else 0
            g = f["geometry"]
            parts = g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]
            for line in parts:
                for c0, c1 in zip(line, line[1:]):
                    a = lnode(c0); b = lnode(c1)
                    self.add_edge(a, b, hav(c0, c1), tipo, ow); ne += 1
        print(f"  lanes: {ne} lane edges -> {len(lane_nodes)} lane nodes")
        return lane_nodes

    # ---- graft lanes onto streets ----
    def connect(self, lane_nodes):
        cell = CONNECT_M / 111320.0
        buckets = {}
        for i in self.osm_node_indices:
            x, y = self.nodes[i]
            buckets.setdefault((round(x/cell), round(y/cell)), []).append(i)
        n = 0
        for li in lane_nodes:
            x, y = self.nodes[li]
            cx, cy = round(x/cell), round(y/cell)
            best = None; bestd = 1e9
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for j in buckets.get((cx+dx, cy+dy), []):
                        d = hav((x, y), self.nodes[j])
                        if d < bestd:
                            bestd = d; best = j
            if best is not None and bestd <= CONNECT_M:
                self.add_edge(li, best, bestd, "connector", 0); n += 1
        print(f"  connectors: {n} lane<->street grafts")

    def components(self):
        adj = [[] for _ in self.nodes]
        for a, b, *_ in self.edges:
            adj[a].append(b); adj[b].append(a)
        seen = [False]*len(self.nodes); sizes = []
        for s in range(len(self.nodes)):
            if seen[s]:
                continue
            stack = [s]; seen[s] = True; sz = 0
            while stack:
                n = stack.pop(); sz += 1
                for m in adj[n]:
                    if not seen[m]:
                        seen[m] = True; stack.append(m)
            sizes.append(sz)
        sizes.sort(reverse=True)
        giant = sizes[0]/len(self.nodes)*100
        print(f"  graph: {len(self.nodes)} nodes, {len(self.edges)} edges, "
              f"{len(sizes)} components, giant={giant:.0f}%")

    def write(self):
        for nd in self.nodes:
            nd[0] = round(nd[0], 6); nd[1] = round(nd[1], 6)
        with open(OUT, "w") as f:
            json.dump({"nodes": self.nodes, "kinds": self.kinds, "edges": self.edges},
                      f, separators=(",", ":"))
        mb = os.path.getsize(OUT)/1e6
        print(f"  wrote {OUT} ({mb:.1f} MB)")


def main():
    print("Building routable graph…")
    b = Builder()
    b.add_osm(json.load(open(OSM)))
    lane_nodes = b.add_lanes(json.load(open(LANES)))
    b.connect(lane_nodes)
    b.components()
    b.write()


if __name__ == "__main__":
    main()
