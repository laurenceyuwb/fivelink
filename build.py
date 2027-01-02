#!/usr/bin/env python3
"""Build fivelink.html - a single self-contained offline lookup tool.

Reads data/TMS.csv, data/IBIS.csv, data/Station.csv and injects them as JSON
into app.template.html, producing fivelink.html.

Re-run this whenever a CSV changes:   python3 build.py
"""
import csv
import json
import re
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).parent
DATA = ROOT / "data"

# Depots / non-passenger points. Fine as an origin or a final destination,
# but a service must never be routed *through* one as a code-change point.
NO_THROUGH = {"TRD", "QRD", "MDTB"}

# Which lines call at each stop, inverted from LINES below.
def _station_lines(lines):
    m = defaultdict(list)
    for key, codes in lines.items():
        for c in codes.split():
            m[c].append(key)
    return dict(m)

# Which line each stop belongs to, off the network map. Junction stops such as
# Trafford Bar and Cornbrook appear on every line that calls there — that is correct,
# and means a tram starting from one is offered every option that applies. The shared
# city core is deliberately left out, since it identifies no particular line.
# These are in running order, outer end first. The order matters: it is what tells the
# app which stations a tram has already passed, and so which IBIS code is the nearest
# one behind the driver when none starts where they are standing.
# Every line that reaches Cornbrook carries on to Deansgate-Castlefield, and the stop
# after Deansgate is St Peter's Square, where the 1CC/2CC crossing begins.
LINES = {
    "altrincham":    "ALT NAV TMP BRK SAL DAN STR OLD TFB CNK DCF",
    "bury":          "BRY RAD WFD BOB PRS HPK BKV CRP ABM QNS",
    "rochdale":      "RTC ROC NEB KIN MIL NEH SHC DER OHM OHC OHK WWD FRE SOC HOL "
                     "FAL NHM CEP MON",
    # Barlow Moor Road sits on the Airport branch, between Sale Water Park and
    # St Werburgh's Road — not on the Didsbury branch, which runs Withington to
    # St Werburgh's Road direct. The two share everything from St Werburgh's Road in.
    "airport":       "AIR SHD PLH RBN WYC CRO BCH MAR RTH BAG MRD WPK NMR SWP BMR "
                     "SWR CHO FIR TFB CNK DCF",
    "didsbury":      "EDD DDV WDD BRT WTH SWR CHO FIR TFB CNK DCF",
    "eccles":        "ECC LDW WST LGW BDW MEC HBC ANC SFQ EXQ POM CNK DCF",
    "trafford_park": "TRC EVC PWY VIL IWM WSD POM CNK DCF",
    "ashton":        "ASH ASW ASM AUD DYL CER EDL CLA VEL SPC HOT NIS PIC",
}

# MediaCityUK is a spur off the Eccles line. To make up time a tram can be sent
# Broadway to Harbour City direct, missing it out — which needs a different route code
# and a different IBIS code, so the link has to exist in the network.
BYPASS_LINKS = [("BDW", "HBC")]

# Signalled turnback points (Type 1) — where a tram reverses under signal, so the points
# a driving route can be set to terminate at, and the stops a short service can announce
# to. Manual turnbacks (Type 2: Sale Water Park, Roundthorn, Wythenshawe …) need the
# driver to walk the points by hand and carry no route code, so they are left out. The
# natural line ends and the depots are terminals too.
TURNBACKS = ("BDW CLA CNK CRP DCF IWM OLD PIC QNS VEL VIC "     # signalled turnbacks
             "ALT BRY AIR ECC RTC EDD ASH TRC "                # line ends
             "TRD QRD").split()                                # depots

# Most stations are never a destination in their own right — you cannot show "to
# Baguley", because no service terminates there. To carry passengers to such a stop you
# run the line's normal terminal service and detrain at the stop with the display set to
# Not In Service. These are the terminal pairs, in order of how normal each is; the far
# end of a pair, past the stop the driver wants, is the terminal to announce to.
TERMINAL_LINES = [
    ("ALT", "BRY"), ("ALT", "PIC"), ("ALT", "VEL"),
    ("BRY", "PIC"),
    ("ECC", "ASH"), ("MEC", "ASH"), ("MEC", "VEL"),
    ("EDD", "SHC"), ("EDD", "RTC"),
    ("TRC", "DCF"), ("TRC", "CRP"),
    ("AIR", "VIC"),
]

# Inbound and outbound turn over at a point in the middle of a link, not at a stop. A
# tram leaving St Peter's Square for Market Street is still inbound until it passes the
# midpoint and outbound the instant it does, so the boundary sits on the link itself.
# Each crossing has its own, all of them on the way out of St Peter's Square. Inbound
# means running toward the boundary, outbound means running away from it — which is why
# Altrincham to Bury reads OLD(IB) at Old Trafford and QNS(OB) at Queens Road, and Bury
# to Altrincham reads the other way round.
IB_OB_BOUNDARY = [
    ("SPS", "MKT"),      # 1CC, via Market Street
    ("SPS", "PCG"),      # 1CC branch, via Piccadilly Gardens
    ("SPS", "EXS"),      # 2CC, via Exchange Square
]

# The city centre is a mesh rather than a line, so its links are listed as pairs.
CITY_LINKS = [
    ("CNK", "DCF"), ("DCF", "SPS"),                  # in from Cornbrook
    ("SPS", "MKT"), ("MKT", "SHL"), ("SHL", "VIC"),  # 1CC
    ("SPS", "EXS"), ("EXS", "VIC"),                  # 2CC
    ("PIC", "PCG"), ("PCG", "SPS"), ("PCG", "MKT"),  # the Piccadilly branch, both ways
    ("VIC", "QNS"),                                  # on to the Bury line
    ("VIC", "MON"),                                  # on to the Rochdale line
]


def _network(lines, extra):
    """Undirected station adjacency, from the running orders plus the city links."""
    adj = defaultdict(set)
    for codes in lines.values():
        seq = codes.split()
        for a, b in zip(seq, seq[1:]):
            adj[a].add(b)
            adj[b].add(a)
    for a, b in extra:
        adj[a].add(b)
        adj[b].add(a)
    return {k: sorted(v) for k, v in adj.items()}


# The three ways through town run in parallel between Deansgate and Victoria, which
# makes shortest-path distance ambiguous there: a station on the 1CC platforms can look
# no nearer than the same journey routed 2CC, and "which stop is behind me" stops
# meaning anything. So besides the full mesh (used only to ask whether a run passes the
# crossing at all), one network is built per crossing, each carrying just its own way
# through — within one of these, distance is unambiguous again.
STEM = [("CNK", "DCF"), ("DCF", "SPS"), ("VIC", "QNS"), ("VIC", "MON")]
CROSSINGS = {
    "1CC":    [("SPS", "MKT"), ("MKT", "SHL"), ("SHL", "VIC")],
    "2CC":    [("SPS", "EXS"), ("EXS", "VIC")],
    "branch": [("SPS", "PCG"), ("PCG", "PIC"),
               ("PCG", "MKT"), ("MKT", "SHL"), ("SHL", "VIC")],
}


def _crossing_nets(lines, bypass):
    return {cc: _network(lines, bypass + STEM + links)
            for cc, links in CROSSINGS.items()}


# ---------------------------------------------------------------- platform network
# The stop-level map cannot say which platform a tram is standing on, and that is the
# question the driver is really asking: a tram at Queens Road outbound faces Abraham
# Moss and cannot set off for Altrincham, whatever code the table holds. So a second
# network is built where the nodes are platforms and the links have a direction. A
# journey is possible without reversing exactly when this network has a path for it,
# and the path's two ends name the platform it leaves from and the one it arrives at.
#
# Every stop is split inbound/outbound here, whatever the From/To lists offer — the
# driver picks a stop, the routing works in platforms.

# Stops that are one platform, not two: MediaCityUK is a stub, reached from Broadway on
# one side and Harbour City on the other, and depots are not on the line at all.
_FACELESS = set(NO_THROUGH) | {"MEC"}

# A line end has no siding — the tram arrives, the driver changes ends, and it leaves
# from where it stopped. That is still a reversal, and it has to cost what a reversal
# costs: made free, the routing would rather run Bury to Altrincham and back than use
# the Old Trafford turnback. So the two faces are kept apart and joined by a link that
# is priced like any other turnback.
LINE_ENDS = ["ALT", "BRY", "ASH", "ECC", "RTC", "EDD", "AIR", "TRC"]


def _plat_seq_dir(a, b, lines):
    """Which way a run from `a` to `b` is facing, off the running orders. Written outer
    end first, so a later position is nearer town, hence inbound."""
    for seq in lines.values():
        s = seq.split()
        if a in s and b in s:
            return "IB" if s.index(b) > s.index(a) else "OB"
    return None


# A turnback or a siding is a move a driver makes on purpose, not a step on an ordinary
# run, so it must not be taken as a short cut: Bury to Old Trafford is two stops past
# Cornbrook on the outbound line, not one hop over the RC 29 turnback. Weighting those
# links keeps the plain route plain while leaving the special one available when it is
# the only way, or the thing actually asked for.
#
# A centre platform or a siding is not itself expensive — a code running through
# Deansgate-Castlefield takes the inbound or the centre platform as they come free. What
# is expensive is turning round on one. Left as a single node, Cornbrook inbound to the
# centre platform and out to Cornbrook outbound would reverse the tram for nothing, so
# each of these is held as two: facing in and facing out, with a turnback between them.
# A plain step; arriving on a siding or centre platform, which is not a turnback but is
# not the ordinary way through either — enough to break the tie so a run across town is
# shown on the through platforms, with the centre still there when it is asked for; and
# a turnback, which is a different kind of thing altogether.
_STEP, _ASIDE, _SPECIAL = 1, 2, 50

# Running through a depot is allowed and is sometimes the sensible thing — Altrincham to
# Old Trafford outbound is normally OLD(IB), into Trafford Depot by gate 1, change ends
# and out to OLD(OB). It is a turnback like any other and costs the same: whether the
# tram swings round in the Cornbrook siding or in the depot, the driver sets a code
# twice either way, so nothing but the distance should decide between them.
_DEPOT = _SPECIAL


def _plat_face(tok):
    s = re.search(r"\(([^)]+)\)", tok)
    return s.group(1) if s else ""


def _plat_id(tok, d):
    """The node for `tok` on a run facing `d`. Platforms named inbound or outbound say
    which way they face already; a siding or centre platform has one node per way."""
    f = _plat_face(tok)
    return f"{tok}#{d}" if f and f not in ("IB", "OB") else tok


def _plat_cost(kind, into):
    if into.split("(")[0] in NO_THROUGH:
        return _DEPOT
    # MediaCityUK is a stub: every tram that calls there changes ends. That is a
    # turnback, in service or not, and left free it was a way of reversing anywhere on
    # the network for nothing — Bury to DCF(IB) came out as an ordinary run that had
    # quietly gone out to Harbour City and back.
    if into == "MEC":
        return _SPECIAL
    # Running into a siding or centre platform is not itself the turnback — the turnback
    # is swinging round on it, and that is charged between the two facings. Charging the
    # way in as well would price the move twice, and send a tram from Piccadilly
    # outbound all the way to Ashton to turn instead of using the siding it is next to.
    if "#" in into:
        return _ASIDE
    return _SPECIAL if kind == "term" else _STEP


def _plat_net(lines, extra, links, same_place):
    """Directed platform-to-platform network, each link with a cost.

    Faces come from three places, in order: the running order where both stops are on
    one line, the distance to the crossing boundary where they are not (the city mesh
    has no single order), and `data/LINKS.csv` for everything neither can give —
    turnbacks, sidings and depot gates.
    """
    stops = _network(lines, extra)

    # distance to each boundary, over a map with the boundary as a node of its own
    cut = defaultdict(set)
    for k, v in stops.items():
        cut[k] = set(v)
    marks = []
    for i, (a, b) in enumerate(IB_OB_BOUNDARY):
        m = f"*B{i}"
        cut[a].discard(b)
        cut[b].discard(a)
        cut[a].add(m)
        cut[b].add(m)
        cut[m] = {a, b}
        marks.append(m)

    def _dist(src):
        d, q = {src: 0}, deque([src])
        while q:
            x = q.popleft()
            for y in cut[x]:
                if y not in d:
                    d[y] = d[x] + 1
                    q.append(y)
        return d

    dbs = [_dist(m) for m in marks]
    crossing = {frozenset(p) for p in IB_OB_BOUNDARY}

    # The three ways through town run side by side, so a stop on one can be no further
    # from another crossing's boundary than from its own — Shudehill and Victoria tie
    # that way, and the direction between them stops meaning anything. So a link inside
    # the city is judged only against the boundary of the crossing it belongs to.
    own = defaultdict(set)
    for i, cc in enumerate(("1CC", "branch", "2CC")):
        for a, b in CROSSINGS[cc]:
            own[frozenset((a, b))].add(i)

    def _boundaries(a, b):
        return [dbs[i] for i in own[frozenset((a, b))]] or dbs

    net = defaultdict(dict)
    for a, nbrs in stops.items():
        for b in nbrs:
            # over the boundary the face flips: still inbound on the way to it,
            # outbound the instant it is behind you
            if frozenset((a, b)) in crossing:
                net[a if a in _FACELESS else f"{a}(IB)"][
                    b if b in _FACELESS else f"{b}(OB)"] = _STEP
                continue
            d = _plat_seq_dir(a, b, lines)
            if d is None:
                d = "OB"
                for db in _boundaries(a, b):
                    if a in db and b in db and db[b] < db[a]:
                        d = "IB"
                        break
            fa = a if a in _FACELESS else f"{a}({d})"
            fb = b if b in _FACELESS else f"{b}({d})"
            net[fa][fb] = _SPECIAL if b == "MEC" else _STEP

    # A link may be written with a bare stop where the face is not the point being made
    # — "DER > SHC(OB)" is about Shaw and Crompton, not about Derker. Where the two are
    # neighbours the face follows from the direction, so fill it in rather than making
    # every link spell out both ends. Stops with no face of their own (MediaCityUK is a
    # stub; depots are not on the line) are left alone.
    faceless = _FACELESS

    def _resolve(tok, other, toward):
        if "(" in tok or tok in faceless or tok not in stops:
            return tok, True
        o = other.split("(")[0]
        if o not in stops.get(tok, ()):
            return tok, False                       # not neighbours — cannot tell
        a, b = (tok, o) if toward else (o, tok)
        if frozenset((a, b)) in crossing:
            return f"{tok}(IB)" if toward else f"{tok}(OB)", True
        d = _plat_seq_dir(a, b, lines)
        if d is None:
            d = "OB"
            for db in _boundaries(a, b):
                if a in db and b in db and db[b] < db[a]:
                    d = "IB"
                    break
        return f"{tok}({d})", True

    unresolved = []
    twoway = set()
    for a, b, kind in links:
        ra, oka = _resolve(a, b, True)
        rb, okb = _resolve(b, a, False)
        if not (oka and okb):
            unresolved.append((a, b))
        # which way the run is facing over this link: whichever end says so, else the
        # stops themselves; a move inside one stop into a siding is facing outward
        d = _plat_face(ra) if _plat_face(ra) in ("IB", "OB") else (
            _plat_face(rb) if _plat_face(rb) in ("IB", "OB") else None)
        if d is None:
            ab, bb = ra.split("(")[0], rb.split("(")[0]
            d = "OB" if ab == bb else (_plat_seq_dir(ab, bb, lines) or "OB")
        ia, ib_ = _plat_id(ra, d), _plat_id(rb, d)
        for n, tok in ((ia, ra), (ib_, rb)):
            if "#" in n:
                twoway.add(tok)
        net[ia][ib_] = min(net[ia].get(ib_, 99), _plat_cost(kind, ib_))

    # turning round on a siding or a centre platform is a turnback like any other
    for tok in twoway:
        net[f"{tok}#IB"][f"{tok}#OB"] = _SPECIAL
        net[f"{tok}#OB"][f"{tok}#IB"] = _SPECIAL

    for e in LINE_ENDS:
        net[f"{e}(OB)"][f"{e}(IB)"] = _SPECIAL

    # Two names for one place travel together: whatever Queens Road Depot reaches, the
    # turnback inside it reaches, and anything that reaches the depot reaches the
    # turnback. Otherwise MDTB would be a stop with no way in or out.
    for alias, real in same_place.items():
        net[alias].update(net.get(real, {}))
        for k in list(net):
            if real in net[k]:
                net[k][alias] = net[k][real]

    _plat_net.unresolved = unresolved
    return {k: dict(sorted(v.items())) for k, v in sorted(net.items())}

# A depot has no IBIS destination of its own. Running to one, you set IBIS to the last
# passenger stop before the gate and detrain everybody there; leaving one, to the first
# stop after. Which stop that is depends on the line you are coming off, so each depot
# lists its options per line. `lines: []` means the rule applies whatever the approach.
# `notInService` marks a run that still has passenger stops between the detrain point
# and the depot gate — Victoria to Queens Road Depot calls at Queens Road — so the
# display has to read Not In Service to stop anyone boarding.
NOT_IN_SERVICE = "2"

# A depot's detrain stop depends on which GATE the route arrives at, and that is a fact
# of direction, not of line name — a Rochdale tram and an Ashton tram both reach Trafford
# Depot through town and Trafford Bar. So each depot lists its gates: the stop just
# outside each gate, the stop passengers actually come off at, and whether the remaining
# run still passes a platform (Not In Service). The app picks the gate nearest the
# journey's origin over the real network — from→to decides, never the line name.
#   TRD sits between OLD (gate 1, from the Altrincham side), TFB (gate 2, from town)
#   and FIR (gate 3, from the East Didsbury / Airport side).
#   QRD: ABM from the Bury side (still passes Queens Road → NIS), MON from the Rochdale
#   side, and from town the detrain is VIC with the QNS-passing leg run Not In Service.
DEPOT_GATES = {
    "TRD": [
        {"stop": "OLD", "detrain": "OLD", "nis": False},
        {"stop": "TFB", "detrain": "TFB", "nis": False},
        {"stop": "FIR", "detrain": "FIR", "nis": False},
    ],
    # QNS is listed before MON: both sit one stop off Victoria, so from town they tie
    # on distance, and the town approach enters by the Queens Road gate — first-listed
    # wins a tie. From the Rochdale side MON is strictly nearer, so it still wins there.
    "QRD": [
        {"stop": "ABM", "detrain": "ABM", "nis": True},
        {"stop": "QNS", "detrain": "VIC", "nis": True},
        {"stop": "MON", "detrain": "MON", "nis": False},
    ],
    "MDTB": [
        {"stop": "MON", "detrain": "MON", "nis": False},
    ],
}


# Instructions that sit beside the TMS table, tied to the rows they belong to.
ROW_NOTES = {
    "VIC(CT)>VIC(MG)": "Route from Victoria centre platform to Millgate siding via "
                       "the stabling area.",
    "VIC(CT/OB)>VIC(MG)": "Route from Victoria centre or outbound platform to "
                          "Millgate siding via the outbound line.",
    "QRD>QNS(IB)": "For any line code with route code 48, please update your next "
                   "route code at Queens Road IB platform.",
    # Crossing from the outbound platform to the inbound one is the same move, and is
    # set the same way — the tram comes off the depot road either way.
    "QNS(OB)>QNS(IB)": "For any line code with route code 48, please update your next "
                       "route code at Queens Road IB platform.",
}

# Instructions attached to a place rather than a single row.
POINT_NOTES = {
    "VEL(TB)": "Use the “To VEL(TB)” code to reach Velopark, then the "
               "“From VEL(TB)” code to get into the siding. "
               "DO NOT SYNC until Etihad Campus.",
}

# Not a public station, so absent from Station.csv.
EXTRA_STATIONS = {
    "MDTB": {"code": "MDTB", "name": "Monsall Depot Exit TB", "addr": "", "post": ""},
}

# What the From/To lists offer for a station, where the platforms a driver stands on
# don't line up with the tokens the table happens to record. Replaces the derived list.
# Inbound and outbound normally fold into the bare code, but at Queens Road both are
# worked as turnbacks, so they are worth telling apart. Crumpsall and Shaw & Crompton
# each have a third, turnback platform that the table never names.
POINT_OVERRIDES = {
    "QNS": ["QNS(IB)", "QNS(OB)"],
    "CRP": ["CRP", "CRP(TB)"],
    "SHC": ["SHC", "SHC(TB)"],
    # Old Trafford is a signalled turnback worked on either face, so both are real
    # choices and the bare code is dropped as it is at Piccadilly and Victoria. Only
    # the inbound face is named by a code — CNK→OLD(IB), LN 1/2/3, RC 29; a tram from
    # the Bury side reaches the outbound face on the Altrincham service, which no code
    # names, so a pick of OLD(OB) is answered by the routes that serve the stop.
    "OLD": ["OLD(IB)", "OLD(OB)"],
    # Piccadilly's three positions are all real choices. Moving away from town a tram
    # passes PIC(OB); moving toward town, PIC(IB) — except that a tram terminating AT
    # Piccadilly always takes the outbound platform, which is why the terminal routes
    # in the table are ASH→PIC(OB) and the siding beyond is PIC(SS).
    "PIC": ["PIC(IB)", "PIC(OB)", "PIC(SS)"],
    # Victoria's four positions. VIC(CT/OB) is a table token, not a place — a row so
    # marked answers to a pick of either the centre or the outbound platform.
    "VIC": ["VIC(IB)", "VIC(CT)", "VIC(OB)", "VIC(MG)"],
    # Deansgate-Castlefield's three platforms.
    "DCF": ["DCF(IB)", "DCF(OB)", "DCF(CT)"],
}

SUFFIX = {
    "IB": "Inbound platform",
    "OB": "Outbound platform",
    "PK": "Pocket track",
    "TB": "Turnback",
    "CT": "Centre platform",
    "SS": "Sheffield Street siding",
    "MG": "Millgate siding",
    "SG": "Siding",
    "CT/OB": "Centre or Outbound platform",
}

VIA_MARKERS = {
    "*1": "1CC",
    "*2": "2CC",
    "*3": "via I/B track",
    "*4": "via O/B track",
    "*5": "via I/B track & Wash Rd",
    "*6": "via O/B track & Wash Rd",
    "*7": "via I/B track & Depot Rd",
    "*8": "via O/B track & Depot Rd",
    "*9": "via Monsall Gate",
    "*10": "via QNS23/21M to O/B (M1)",
}


def base(token):
    """CNK(SG) -> CNK ;  ASH v MEC -> ASH"""
    return token.split("(")[0].replace(" v MEC", "").strip()


def suffix_of(token):
    m = re.search(r"\(([^)]+)\)", token)
    return m.group(1) if m else ""


def split_via(via):
    """'*1*5' -> ['*1', '*5'] ; '*10' -> ['*10']"""
    return re.findall(r"\*\d+", via or "")


def cc_of(via):
    """Which city-crossing variant this row belongs to: '1CC', '2CC' or ''."""
    marks = split_via(via)
    if "*1" in marks:
        return "1CC"
    if "*2" in marks:
        return "2CC"
    return ""


# ---------------------------------------------------------------- platform links
# Directed platform links the running orders cannot give. `term` is a terminating move,
# which sets to the face the tram will leave from — the opposite of the one a through
# run uses there. `inside` says two names are the same place: the Monsall depot turnback
# is inside Queens Road Depot, not somewhere the line goes.
links, same_place = [], {}
for row in csv.DictReader(
        l for l in (DATA / "LINKS.csv").read_text().splitlines()
        if l.strip() and not l.startswith("#")):
    a, b = row["From"].strip(), row["To"].strip()
    if row.get("Kind", "").strip() == "inside":
        same_place[a] = b
    else:
        links.append((a, b, row.get("Kind", "").strip()))

# ---------------------------------------------------------------- stations
stations = {}
for row in csv.DictReader(open(DATA / "Station.csv")):
    code = (row["Station Code"] or "").strip()
    if not code or "(" in code:          # skip PIC(SS) style rows here
        continue
    stations[code] = {
        "code": code,
        "name": (row["Station Name"] or "").strip(),
        "addr": (row["Address"] or "").strip(),
        "post": (row["Postcode"] or "").strip(),
    }
stations.update(EXTRA_STATIONS)

# ---------------------------------------------------------------- TMS
# Columns 5+ of TMS.csv are a free-floating legend block, not row data.
tms = []
for row in list(csv.reader(open(DATA / "TMS.csv")))[1:]:
    if len(row) < 5:
        continue
    f, t, via, line, code = (c.strip() for c in row[:5])
    if not f or not t or not code:
        continue
    tms.append({
        "f": f, "t": t,
        "fb": base(f), "tb": base(t),
        "fs": suffix_of(f), "ts": suffix_of(t),
        "via": via,
        "marks": split_via(via),
        "cc": cc_of(via),
        "line": line,
        "code": code,
    })

# ---------------------------------------------------------------- IBIS
ibis = []
for row in list(csv.reader(open(DATA / "IBIS.csv")))[1:]:
    if len(row) < 4:
        continue
    f, t, via, code = (c.strip() for c in row[:4])
    note = row[4].strip() if len(row) > 4 else ""
    if not f or not t or not code.isdigit():
        continue
    ibis.append({
        "f": base(f), "t": base(t),
        "vmec": "v MEC" in f,
        "via": via,
        "cc": cc_of(via),
        "code": code,
        "grp": int(code) // 100,
        "note": note,
    })

# ------------------------------------------------- service groups (x00 anchor)
# Each 100-block of IBIS codes is one service. The code ending in 00 is that
# service's full end-to-end run, which is what TMS has to be routed towards.
services = {}
for e in ibis:
    if int(e["code"]) % 100 == 0:
        services[e["grp"]] = {
            "grp": e["grp"],
            "from": e["f"],
            "to": e["t"],
            "cc": e["cc"],
            "note": e["note"],
            "vmec": e["vmec"],
        }

# ------------------------------------------------- which way through the city
# 1CC is DCF - St Peter's Square - Market Street - Shudehill - Victoria. It also has a
# branch from Piccadilly through Piccadilly Gardens, and that branch splits again:
# north to Market Street (east <-> north, e.g. Ashton - Bury) or west to St Peter's
# Square (east <-> south/west, e.g. Ashton - Altrincham). It carries the Ashton line,
# the late-evening Altrincham extension and the MediaCityUK - Etihad service. 2CC is
# DCF - St Peter's Square - Exchange Square - Victoria and has no branch (verified: no
# 2CC service in the data touches Piccadilly). Which a service uses is readable from
# the stops it serves — Piccadilly plus Victoria means it ran the northern branch and
# the Market Street section; Piccadilly alone means it turned west at the Gardens.
grp_stops = defaultdict(set)
grp_ccs = defaultdict(set)
for e in ibis:
    grp_stops[e["grp"]].update((e["f"], e["t"]))
    if e["cc"]:
        grp_ccs[e["grp"]].add(e["cc"])

cc_path = {}
for g, stops in grp_stops.items():
    ccs = grp_ccs.get(g, set())
    if len(ccs) != 1:
        continue                       # no marker, or contradictory - say nothing
    cc = next(iter(ccs))
    if cc == "2CC":
        cc_path[g] = "exchange"
    else:
        branch = bool(stops & {"PIC", "PCG"})
        market = bool(stops & {"VIC", "MKT"})
        # a 1CC service touching neither runs the Market Street section by default
        cc_path[g] = "both" if branch and market else ("branch" if branch else "market")

# ------------------------------------------------------------- pickable points
# Where the table names a platform or siding explicitly — QNS(IB) against QNS(OB),
# VIC(CT) against VIC(MG) — those are different places and each gets its own entry
# in the From/To lists. Selecting the bare station code means "any platform".
points = defaultdict(set)
for e in tms:
    points[e["fb"]].add(e["f"])
    points[e["tb"]].add(e["t"])
for e in ibis:
    points[e["f"]].add(e["f"])
    points[e["t"]].add(e["t"])
for b in list(points):
    points[b].add(b)


# Where a station names any variant at all, only the variants are offered — a platform
# or siding is a different place and has to be picked as one. Rows that the table
# leaves unqualified still surface under any variant of their station, so nothing is
# hidden by dropping the bare code.
def _entries(base_code, toks):
    """What the From/To lists offer for one station.

    The bare code covers the platforms: inbound and outbound are two faces of the same
    stop and picking between them changes nothing you would search for. Anything that
    is a different place — a siding, a turnback, a centre platform — earns its own
    entry, so Velopark and the Velopark turnback are both on the list.
    """
    out = [base_code]
    for t in sorted(toks):
        suf = suffix_of(t)
        if suf and suf not in ("IB", "OB"):
            out.append(t)
    return out


for _c in stations:
    points[_c].add(_c)          # every station is selectable, named by a code or not

points = {
    b: (POINT_OVERRIDES[b] if b in POINT_OVERRIDES else _entries(b, v))
    for b, v in points.items()
    if b in stations
}

# ---------------------------------------------------------------- TMS graph
graph = defaultdict(set)
for e in tms:
    graph[e["fb"]].add(e["tb"])

tms_dest = {e["tb"] for e in tms}
tms_orig = {e["fb"] for e in tms}

payload = {
    "stations": stations,
    "tms": tms,
    "ibis": ibis,
    "services": services,
    "graph": {k: sorted(v) for k, v in graph.items()},
    "tmsDest": sorted(tms_dest),
    "tmsOrig": sorted(tms_orig),
    "noThrough": sorted(NO_THROUGH),
    "depotGates": DEPOT_GATES,
    "notInService": NOT_IN_SERVICE,
    "stationLines": _station_lines(LINES),
    "net": _network(LINES, CITY_LINKS + BYPASS_LINKS),
    "nets": _crossing_nets(LINES, BYPASS_LINKS),
    "pnet": _plat_net(LINES, CITY_LINKS + BYPASS_LINKS, links, same_place),
    "samePlace": same_place,
    "ibisDests": sorted({e["t"] for e in ibis}),
    "terminalLines": TERMINAL_LINES,
    "turnbacks": sorted(set(TURNBACKS)),
    "lineSeq": {k: v.split() for k, v in LINES.items()},
    "lineNames": {k: k.replace("_", " ").title() + " line" for k in LINES},
    "ccPath": cc_path,
    "points": points,
    "rowNotes": ROW_NOTES,
    "pointNotes": POINT_NOTES,
    "suffix": SUFFIX,
    "viaMarkers": VIA_MARKERS,
}

# The login/edit web app's address, from the private config; empty means not switched on yet.
_conf = ROOT / ".roster.conf"
WEB_APP = json.loads(_conf.read_text()).get("web_app", "") if _conf.exists() else ""
template = (ROOT / "app.template.html").read_text()
out = (template.replace("/*__ROSTER_CSS__*/", (ROOT / "roster.css").read_text())
       .replace("/*__ROSTER_JS__*/", (ROOT / "roster.js").read_text().replace("__WEB_APP__", WEB_APP)
                     .replace("__CASCADE_KEY__", (ROOT / "cascade.pub").read_text().strip())))
out = out.replace("/*__DATA__*/null", json.dumps(payload, separators=(",", ":")))
(ROOT / "fivelink.html").write_text(out)

# ---------------------------------------------------------------- publish (PWA)
# docs/ is what GitHub Pages serves. The app is the same build, named index.html; a
# manifest and a service worker turn it into an installable, offline app. The cache
# name carries a hash of the app, so a changed app forces the phone to fetch the new
# one on its next online open — otherwise the service worker would serve the old copy
# for ever.
import hashlib
import shutil

docs = ROOT / "docs"
docs.mkdir(exist_ok=True)
(docs / "index.html").write_text(out)

digest = hashlib.sha256(out.encode()).hexdigest()[:12]

manifest = {
    "name": "FiveLink — Code Finder",
    "short_name": "Code Finder",
    "description": "Metrolink TMS & IBIS code finder",
    "start_url": ".",
    "scope": ".",
    "display": "standalone",
    "orientation": "portrait",
    "background_color": "#0e1222",
    "theme_color": "#0e1222",
    "icons": [
        {"src": "icon-192.png", "sizes": "192x192", "type": "image/png",
         "purpose": "any"},
        {"src": "icon-512.png", "sizes": "512x512", "type": "image/png",
         "purpose": "any"},
        {"src": "icon-512.png", "sizes": "512x512", "type": "image/png",
         "purpose": "maskable"},
    ],
}
(docs / "manifest.json").write_text(json.dumps(manifest, indent=2))

sw = f"""// FiveLink service worker — caches the whole app so it opens offline.
const CACHE = 'fivelink-{digest}';
const ASSETS = ['./', './index.html', './manifest.json',
                './icon-192.png', './icon-512.png', './metrolink-map.svg'];

self.addEventListener('install', e => {{
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, {{cache:'reload'}})))).then(() => self.skipWaiting()));
}});

self.addEventListener('activate', e => {{
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
}});

// Cache-first: the app is fully static, so serve from cache and fall back to network.
self.addEventListener('fetch', e => {{
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
}});
"""
(docs / "sw.js").write_text(sw)

for ic in ("icon-192.png", "icon-512.png", "metrolink-map.svg"):
    shutil.copy(ROOT / ic, docs / ic)
(docs / ".nojekyll").write_text("")     # serve every file as-is, no Jekyll processing

print(f"stations : {len(stations)}")
print(f"TMS rows : {len(tms)}")
print(f"IBIS rows: {len(ibis)}")
print(f"services : {len(services)}")
print(f"wrote    : fivelink.html  ({(ROOT / 'fivelink.html').stat().st_size/1024:.0f} KB)")
print(f"published: docs/  (index.html, manifest.json, sw.js [{digest}], icons)")
