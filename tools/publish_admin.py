#!/usr/bin/env python3
"""Run the script's publishing from here, with the admin key (.admin_key).

  seed      first filling of "FiveLink Data" from the private files here (only empty tabs are filled)
  publish   publish now, and say what was read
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


def branch_files(branch):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    subprocess.run(["git", "-C", str(ROOT), "fetch", "-q", "origin", branch], check=True)
    show = lambda name: subprocess.check_output(["git", "-C", str(ROOT), "show", f"FETCH_HEAD:{name}"])
    box = json.loads(show("roster.enc"))
    b = base64.b64decode
    key = hashlib.pbkdf2_hmac("sha256", (ROOT / ".roster_pass").read_text().strip().encode(), b(box["salt"]), box["iter"], 32)
    body = json.loads(gzip.decompress(AESGCM(key).decrypt(b(box["iv"]), b(box["data"]), None)))
    return body, json.loads(show("jobs.json")), json.loads(show("events.json"))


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
    elif what == "compare":
        compare()
    elif what in ("live", "test"):
        print(call("branch", branch="data" if what == "live" else "data-test"))
    else:
        raise SystemExit(__doc__)
