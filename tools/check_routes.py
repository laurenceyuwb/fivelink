"""Run the driver's confirmed journeys against the platform network.

Each row of data/ROUTE_FACTS.csv is something the driver has settled: this journey
arrives at that platform. The network is asked to route it and the answer has to match.
A failure means the model has drifted away from what the driver said, which is the one
thing no amount of internal consistency can catch.
"""
import csv
import heapq
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
D = json.loads(re.search(r"const D = (\{.*?\});\n",
                         (ROOT / "fivelink.html").read_text(), re.S).group(1))
NET = D["pnet"]
NODES = set(NET) | {y for v in NET.values() for y in v}


def nodes_for(tok):
    """The platforms a From/To choice can mean. A named face means that face; a bare
    stop means any of its platforms."""
    exact = [n for n in NODES if n == tok]
    if "(" in tok and exact:
        return exact
    base = tok.split("(")[0]
    return [n for n in NODES if n == base or n.startswith(base + "(")]


DEPOTS = set(D["noThrough"])


def route(a, b):
    """Cheapest run from `a` to `b`, or None if the tram would have to reverse.

    A depot can be where a run starts or where it ends, never somewhere it passes
    through: routing Bury to Old Trafford in through Trafford Depot and out again is
    not a journey, it is two.
    """
    goals, dist, prev, pq = set(nodes_for(b)), {}, {}, []
    for s in nodes_for(a):
        dist[s], prev[s] = 0, None
        heapq.heappush(pq, (0, s))
    while pq:
        d, x = heapq.heappop(pq)
        if d > dist.get(x, 1 << 30):
            continue
        if x in goals:
            out = []
            while x is not None:
                out.append(x)
                x = prev[x]
            return out[::-1]
        for y, c in NET.get(x, {}).items():
            if y in DEPOTS and y not in goals:
                continue
            if d + c < dist.get(y, 1 << 30):
                dist[y], prev[y] = d + c, x
                heapq.heappush(pq, (d + c, y))
    return None


rows = [r for r in csv.DictReader(
    l for l in (ROOT / "data" / "ROUTE_FACTS.csv").read_text().splitlines()
    if l.strip() and not l.startswith("#"))]

bad = []
for r in rows:
    f, t, want = r["From"].strip(), r["To"].strip(), r["Arrives"].strip()
    got = route(f, t)
    if r.get("Kind", "").strip() == "reachable":
        if not got:
            bad.append((f, t, want, "no route at all", None))
    elif not got or got[-1] != want:
        bad.append((f, t, want, got[-1] if got else "no route", got))

print(f"confirmed journeys : {len(rows)}")
print(f"WRONG              : {len(bad)}")
for f, t, want, got, path in bad:
    print(f"  {f} → {t}: arrives {got}, should be {want}")
    if path:
        print(f"      {' '.join(path)}")
sys.exit(1 if bad else 0)
