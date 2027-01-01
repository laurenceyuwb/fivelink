#!/usr/bin/env python3
"""Run the script's publishing from here, with the admin key (.admin_key).

  seed      first filling of "FiveLink Data" from the private files here (only empty tabs are filled)
  publish   publish now, and say what was read
  buildlog  make the "Log" tab (parallel run)      checklog  where it differs from "Roster Duty"
  source log|tables   which of the two rules the app
  readlog FROM TO     rows of the Log      moveusage   "Usage" to FiveLink Data
  addrows Base|Lines rows.json   a new base roster, or a new start for drivers
  cards PDF... [--dry]    baseline duty cards ("… since YYYYMMDD.pdf") to their tab of FiveLink Data,
            oldest first; needs LBCScheduler's python
  maps      after editing .maps.json: encrypt it and put it on `data` (add --dry to only build it)
  compare   what the script put on `data-test` against what this server put on `data`
  live      publish to `data` from now on      test: back to `data-test`
"""
import base64, gzip, hashlib, json, pathlib, subprocess, sys, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONF = json.loads((ROOT / ".roster.conf").read_text())


def read(name, default=None):
    f = ROOT / name
    return json.loads(f.read_text()) if f.exists() else default


def call(what, **more):
    body = json.dumps({"op": "admin", "what": what, "key": (ROOT / ".admin_key").read_text().strip(), **more})
    req = urllib.request.Request(CONF["web_app"], body.encode(), {"Content-Type": "text/plain"})
    with urllib.request.urlopen(req, timeout=400) as r:
        return json.loads(r.read())


def seed():
    info, manual, past = read(".info.json", {}), read("events_manual.json", []), read(".roster_cache.json", {})
    history = {}
    for d, duties in past.get("days", {}).items():
        history.setdefault(d, [None, {}])[0] = duties
    for key, card in past.get("special", {}).items():
        history.setdefault(key[:10], [None, {}])[1][key] = card
    compact = lambda v: json.dumps(v, separators=(",", ":"))
    tabs = {"Contacts": [[c.get("name", ""), c.get("number", "")] for c in info.get("contacts", [])],
            "Codes": [[c.get(k, "") for k in ("area", "place", "code", "note")] for c in info.get("codes", [])],
            "Events": [[", ".join(e["dates"])] + [e.get(k, "") for k in ("kind", "title", "venue", "when", "stop", "busy")]
                       for e in manual],
            "History": [[d, compact(v[0]) if v[0] else "", compact(v[1])] for d, v in sorted(history.items())]}
    jobs = read("jobs.json") or {}
    cache = {"jobs": {"result": jobs, "seen": {j["title"]: "" for j in jobs.get("list", [])}}}
    return call("seed", tabs={k: v for k, v in tabs.items() if v}, cache=cache)


# the columns of a "Cards YYYYMMDD" tab, in the order of a working day
CARD_ORDER = ['Duty', 'Type', 'Sign On', 'Sign On At', '1st Set', 'First Half Start', '1H Start At',
              '1H Take Over Time', '1H Take Over At', 'First Half Finish', '1H Finish At', 'MB Location',
              'MB Finish Time', 'MB Finish At', '2nd Set', 'Second Half Start', '2H Start At',
              '2H Hand Over Time', '2H Hand Over At', 'Second Half Finish', '2H Finish At', 'Sign Off',
              'Paid Time', 'FHNDT', 'SHNDT', 'FHDT', 'SHDT', 'TDT', 'TNDT', 'Driving %', 'Legs']


def cards(pdfs, dry):
    import re
    import card_locations as C
    out = []
    for pdf in sorted(pdfs, key=lambda p: re.search(r"since (\d{8})", p)[1]):
        day = re.search(r"since (\d{8})", pdf)[1]
        places, summary, unknown = C.extract(pdf, day)
        checks = [r for r in places if r[-1]]
        if unknown or checks:
            raise SystemExit(f"{pdf}: not sent - unknown stations {sorted(unknown)}, {len(checks)} cards to check")
        at = {r[C.HEAD.index("Duty")]: dict(zip(C.HEAD, r)) for r in places}
        geo, pages = C.read_cards(pdf)
        codes, rows = C.station_codes(), []
        for values in summary:
            one = {**at[values[0]], **dict(zip(C.P.HEADERS, values))}
            one["Legs"] = json.dumps(C.legs(pages[values[0]], geo, codes, unknown), separators=(",", ":"))
            rows.append(["" if one[h] is None else f"{one[h]:g}" if h == "Driving %" else str(one[h])
                         for h in CARD_ORDER])
        if unknown:
            raise SystemExit(f"{pdf}: not sent - unknown stations {sorted(unknown)}")
        sent = f"{len(rows)} cards" if dry else call("cards", name=f"Cards {day}", head=CARD_ORDER, rows=rows,
                                                     **{"from": f"{day[:4]}-{day[4:6]}-{day[6:]}"})
        out.append(f"Cards {day}: {sent}")
    return "\n".join(out)


def branch_files(branch):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    subprocess.run(["git", "-C", str(ROOT), "fetch", "-q", "origin", branch], check=True)
    show = lambda name: subprocess.check_output(["git", "-C", str(ROOT), "show", f"FETCH_HEAD:{name}"])
    box = json.loads(show("roster.enc"))
    b = base64.b64decode
    key = hashlib.pbkdf2_hmac("sha256", (ROOT / ".roster_pass").read_text().strip().encode(), b(box["salt"]), box["iter"], 32)
    body = json.loads(gzip.decompress(AESGCM(key).decrypt(b(box["iv"]), b(box["data"]), None)))
    return body, json.loads(show("jobs.json")), json.loads(show("events.json"))


def build_log():
    """Line starts (.lines.json) and the base roster (~/.private_data) go to the private sheet; the
    script then makes the "Log" tab and keeps it from there."""
    starts = read(".lines.json")
    base = json.loads((pathlib.Path.home() / ".private_data" / "base_roster_20270104.json").read_text())
    lines = [[who, frm, roster, str(line), str(starts["lines"].get(roster, 12))]
             for who, (roster, frm, line) in starts["start"].items()]
    week = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    used = {l[2] for l in lines}
    rows = [["2027-01-04", roster, str(n)] + [days.get(d, "") for d in week]
            for roster, block in base["blocks"].items() if roster in used for n, days in block.items()]
    return call("buildLog", first="2027-01-04", final="2027-01-17", tabs={"Lines": lines, "Base": rows})


def maps(dry):
    """The script carries maps.enc over from one publish to the next, so it only needs replacing."""
    import os
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    git = lambda *a, stdin=None: subprocess.run(["git", "-C", str(ROOT), *a], input=stdin, check=True,
                                                capture_output=True, text=True).stdout.strip()
    b64 = lambda b: base64.b64encode(b).decode()
    salt, iv = base64.b64decode((ROOT / ".data_salt").read_text().strip()), os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", (ROOT / ".roster_pass").read_text().strip().encode(), salt, 600_000, 32)
    raw = gzip.compress(json.dumps(read(".maps.json"), separators=(",", ":")).encode())
    (ROOT / "maps.enc").write_text(json.dumps({"v": 1, "iter": 600_000, "salt": b64(salt), "iv": b64(iv),
                                               "data": b64(AESGCM(key).encrypt(iv, raw, None))}))
    git("fetch", "-q", "origin", "data")
    entries = [l for l in git("ls-tree", "FETCH_HEAD").splitlines() if not l.endswith("\tmaps.enc")]
    entries.append(f"100644 blob {git('hash-object', '-w', 'maps.enc')}\tmaps.enc")
    commit = git("commit-tree", git("mktree", stdin="".join(e + "\n" for e in entries)), "-m", "roster data")
    if dry:
        return "built " + git("ls-tree", "--name-only", commit).replace("\n", " ")
    git("push", "-q", "-f", "origin", f"{commit}:refs/heads/data")
    return "maps published"


def differences(a, b, where, out):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            differences(a.get(k), b.get(k), f"{where}/{k}", out)
    elif isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for i, (x, y) in enumerate(zip(a, b)):
            differences(x, y, f"{where}[{i}]", out)
    elif a != b:
        out.append(f"{where}: server {str(a)[:60]!r} | script {str(b)[:60]!r}")


def compare():
    old, new = branch_files("data"), branch_files("data-test")
    for x in (old, new):
        x[0].pop("checked", None)
        x[2].pop("read", None)
    out = []
    for name, a, b in zip(("roster", "jobs", "events"), old, new):
        differences(a, b, name, out)
    print(len(out), "differences")
    print("\n".join(out[:40]))


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else ""
    if what == "seed":
        print(seed())
    elif what == "publish":
        print(call("publish"))
    elif what == "cards":
        print(cards([a for a in sys.argv[2:] if a != "--dry"], "--dry" in sys.argv))
    elif what == "maps":
        print(maps("--dry" in sys.argv))
    elif what == "buildlog":
        print(build_log())
    elif what == "readlog":
        print(json.dumps(call("readLog", **{"from": sys.argv[2], "to": sys.argv[3]}), indent=1))
    elif what == "moveusage":
        print(call("moveUsage"))
    elif what == "addrows":                 # addrows Base|Lines rows.json
        print(call("addRows", tab=sys.argv[2], rows=json.loads(pathlib.Path(sys.argv[3]).read_text())))
    elif what == "checklog":
        print(json.dumps(call("checkLog"), indent=1))
    elif what == "source":
        print(call("source", source=sys.argv[2]))
    elif what == "compare":
        compare()
    elif what in ("live", "test"):
        print(call("branch", branch="data" if what == "live" else "data-test"))
    else:
        raise SystemExit(__doc__)
