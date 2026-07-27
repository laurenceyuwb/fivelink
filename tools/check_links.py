"""Cross-check data/LINKS.csv against what the network already implies.

The driver's directed links are written down, and most of them the running orders plus
the inbound/outbound boundary can work out on their own. Keeping both is only safe if
they are compared, so this does that: every link that is derivable must agree with the
derivation, and the rest are listed as what they are — facts only the driver can supply.

A disagreement means one of two things, and both are worth stopping for: the running
order is wrong, or the stop is an exception the model does not yet know about.
"""
import ast
import csv
import pathlib
import re
import sys
from collections import defaultdict, deque

ROOT = pathlib.Path(__file__).resolve().parent.parent


def consts(names):
    """Module-level literals out of build.py, without running the build."""
    tree = ast.parse((ROOT / "build.py").read_text())
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            n = node.targets[0].id
            if n in names:
                out[n] = ast.literal_eval(node.value)
    return out


C = consts({"LINES", "CITY_LINKS", "BYPASS_LINKS", "IB_OB_BOUNDARY"})

base = lambda t: t.split("(")[0]
suf = lambda t: (re.search(r"\(([^)]+)\)", t) or [None, ""])[1]

# ---------------------------------------------------------------- the network
adj = defaultdict(set)
for seq in C["LINES"].values():
    s = seq.split()
    for a, b in zip(s, s[1:]):
        adj[a].add(b)
        adj[b].add(a)
for a, b in C["CITY_LINKS"] + C["BYPASS_LINKS"]:
    adj[a].add(b)
    adj[b].add(a)

# The boundary is a point on a link, so it becomes a node of its own and the link it
# sits on is cut in two. Distance to it is then just distance.
BOUND = []
for i, (a, b) in enumerate(C["IB_OB_BOUNDARY"]):
    n = f"*B{i}"
    adj[a].discard(b)
    adj[b].discard(a)
    adj[a].add(n)
    adj[b].add(n)
    adj[n].update({a, b})
    BOUND.append(n)


def dist(src):
    d, q = {src: 0}, deque([src])
    while q:
        x = q.popleft()
        for y in adj[x]:
            if y not in d:
                d[y] = d[x] + 1
                q.append(y)
    return d


DB = [dist(n) for n in BOUND]
CUT = {frozenset(p) for p in C["IB_OB_BOUNDARY"]}


# Running orders are written outer end first, so a later position is nearer town. This,
# not hop count, is what says which way a tram is facing: the MediaCityUK spur puts
# Broadway and MediaCityUK the same number of hops from the boundary, and only the
# order tells you that Broadway to MediaCityUK is heading in.
SEQ = {k: v.split() for k, v in C["LINES"].items()}


def faces(a, b):
    """The faces a run from `a` to `b` uses at each end. Crossing the boundary is the
    one case where they differ."""
    if frozenset((a, b)) in CUT:
        return {"IB"}, {"OB"}
    for s in SEQ.values():
        if a in s and b in s:
            f = "IB" if s.index(b) > s.index(a) else "OB"
            return {f}, {f}
    fa, fb = set(), set()          # city mesh: no single order, so fall back to the map
    for d in DB:
        if a in d and b in d:
            f = "IB" if d[b] < d[a] else "OB"
            fa.add(f)
            fb.add(f)
    return fa, fb


# ---------------------------------------------------------------- the check
rows = [r for r in csv.DictReader(
    l for l in (ROOT / "data" / "LINKS.csv").read_text().splitlines()
    if not l.startswith("#") and l.strip())]

derivable, stated_only, bad, term, inside = 0, [], [], [], []
for r in rows:
    f, t = r["From"].strip(), r["To"].strip()
    fb, tb = base(f), base(t)
    kind = r.get("Kind", "").strip()
    # Two points of the same place — the Monsall depot turnback is inside Queens Road
    # Depot, a name for a move rather than somewhere the line goes.
    if kind == "inside":
        inside.append((f, t, r["Note"]))
        continue
    # A terminating move sets to the face the tram will leave from, the opposite of the
    # one a through run uses at that stop — so the network cannot derive it.
    if kind == "term":
        term.append((f, t, r["Note"]))
        continue
    if tb not in adj[fb]:
        stated_only.append((f, t, r["Note"]))
        continue
    exp_f, exp_t = faces(fb, tb)
    if not exp_f:
        stated_only.append((f, t, r["Note"]))
        continue
    derivable += 1
    for tok, exp in ((f, exp_f), (t, exp_t)):
        s = suf(tok)
        if s in ("IB", "OB") and s not in exp:
            bad.append((f, t, tok, s, "/".join(sorted(exp))))

print(f"links in LINKS.csv : {len(rows)}")
print(f"  through, derivable : {derivable}  (checked against the running orders)")
print(f"  terminating        : {len(term)}  (sets to the face it will leave from)")
print(f"  driver-only        : {len(stated_only)}  (not adjacent on the network)")
print(f"  same place         : {len(inside)}")
print(f"DISAGREEMENTS      : {len(bad)}")
for f, t, tok, got, exp in bad:
    print(f"  {f} > {t}: says {tok}, the network implies {base(tok)}({exp})")
if not bad:
    for f, t, note in term:
        print(f"  terminating : {f} > {t}" + (f"   — {note}" if note else ""))
    for f, t, note in inside:
        print(f"  same place  : {f} > {t}" + (f"   — {note}" if note else ""))
    for f, t, note in stated_only:
        print(f"  driver-only : {f} > {t}" + (f"   — {note}" if note else ""))
sys.exit(1 if bad else 0)
