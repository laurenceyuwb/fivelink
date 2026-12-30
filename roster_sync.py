#!/usr/bin/env python3
"""Read the roster sheets, encrypt what the app needs, publish it to the `data` branch.

The repo and site are public, so only AES-GCM ciphertext ever leaves this machine.
Read: team sheet tab "Roster Duty"; card sheet tabs "Base Tables", the base card
tabs it names, and "Special Duties" (without its Source/Updated columns). Nothing
else in either sheet is used. The Jobs tab is the Metrolink part of the newest
LYJobScraper result (../LYJobScraper, its own daily cron).

Run with .venv/bin/python. --dry-run builds roster.enc but does not push.
Private, gitignored: .roster.conf (sheet IDs), .roster_pass (passcode).
"""
import base64, datetime as dt, gzip, hashlib, io, json, os, pathlib, re, subprocess, sys, urllib.request
from zoneinfo import ZoneInfo

import openpyxl
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from events import events

ROOT = pathlib.Path(__file__).resolve().parent
CONF = json.loads((ROOT / ".roster.conf").read_text())
CACHE = ROOT / ".roster_cache.json"
STATE = ROOT / ".roster_state.json"
OUT = ROOT / "roster.enc"
JOBS_OUT = ROOT / "jobs.json"            # public vacancies, not encrypted
EVENTS_OUT = ROOT / "events.json"        # public events, not encrypted
INFO = ROOT / ".info.json"              # private: contacts and access codes, goes in encrypted
MAPS = ROOT / ".maps.json"              # private: depot maps
MAPS_OUT = ROOT / "maps.enc"            # ... encrypted apart, as they are big and rarely change
JOB_RESULTS = ROOT.parent / "LYJobScraper" / "state" / "results"
ITERATIONS = 600_000
REPUBLISH_HOURS = 12          # publish even if unchanged, so the app can show freshness
UK = ZoneInfo("Europe/London")
CARD_COLS = ["Sign On", "Sign Off", "Paid Time", "1st Set", "MB Location", "2nd Set",
             "First Half Start", "First Half Finish", "Second Half Start",
             "Second Half Finish", "Driving %", "Type", "FHNDT", "SHNDT", "FHDT",
             "SHDT", "TDT", "TNDT"]


def workbook(sheet_id):
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx"
    with urllib.request.urlopen(url, timeout=90) as r:
        return openpyxl.load_workbook(io.BytesIO(r.read()), data_only=True, read_only=True)


def text(v):
    if v is None:
        return ""
    if isinstance(v, (dt.time, dt.datetime)):
        return v.strftime("%H:%M")
    if isinstance(v, dt.timedelta):
        m = int(v.total_seconds()) // 60
        return f"{m // 60:02d}:{m % 60:02d}"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    s = str(v).strip()
    return "" if s.startswith("#") else s


def day(v):
    if isinstance(v, dt.datetime):
        return v.strftime("%Y-%m-%d")
    s = str(v or "").strip()
    return s if re.fullmatch(r"\d{4}-\d\d-\d\d", s) else None


def board_until():
    """Last day the notice board can cover: this week and the two after it. Later rows in
    the team sheet come from the base roster, and the app says so."""
    now = dt.datetime.now(UK).date()
    return (now + dt.timedelta(days=20 - now.weekday())).isoformat()


def card_row(header, row):
    return [text(row[header[c]]) if header[c] < len(row) else "" for c in CARD_COLS]


def header_of(row, need):
    h = {str(c).strip(): i for i, c in enumerate(row) if c is not None}
    missing = [c for c in need if c not in h]
    if missing:
        raise SystemExit(f"sheet layout changed, columns missing: {missing}")
    return h


def read_team(wb):
    people, cols, days = [], [], {}
    for row in wb["Roster Duty"].iter_rows(values_only=True):
        if not cols:
            if row and text(row[0]) == "Date":
                for i, c in enumerate(row):
                    m = re.fullmatch(r"([A-Z]{2,3})\s*(?:\(([^)]*)\))?", text(c))
                    if m:
                        cols.append(i)
                        people.append({"id": m[1], "line": m[2] or ""})
            continue
        d = day(row[0]) if row else None
        if d:
            duties = [text(row[i]) if i < len(row) else "" for i in cols]
            if any(duties):
                days[d] = duties
    if not people or not days:
        raise SystemExit("team sheet: no drivers or no dated rows found")
    return people, days


def read_cards(wb):
    base = []
    for row in wb["Base Tables"].iter_rows(min_row=2, values_only=True):
        start = day(row[0]) if row else None
        if not start:
            continue
        rows = wb[text(row[1])].iter_rows(values_only=True)
        header = header_of(next(rows), ["Duty"] + CARD_COLS)
        cards = {text(r[header["Duty"]]): card_row(header, r) for r in rows if text(r[header["Duty"]])}
        if len(cards) < 100:
            raise SystemExit(f"base tab {text(row[1])!r}: only {len(cards)} cards")
        base.append({"from": start, "cards": cards})
    if not base:
        raise SystemExit("Base Tables is empty")
    base.sort(key=lambda b: b["from"])

    special = {}
    rows = wb["Special Duties"].iter_rows(values_only=True)
    header = header_of(next(rows), ["Key", "Duty", "Schedule"] + CARD_COLS)
    for r in rows:
        key = text(r[header["Key"]])
        if key and key not in special:          # first match wins, as VLOOKUP does
            sched = text(r[header["Schedule"]]) if header["Schedule"] < len(r) else ""
            special[key] = [sched, text(r[header["Duty"]])] + card_row(header, r)
    return base, special


def jobs():
    """Metrolink vacancies from the last daily scan that could read the site. A missing or
    odd result file only empties the Jobs tab; it never stops the roster."""
    for f in sorted(JOB_RESULTS.glob("*.json"), reverse=True):
        try:
            for r in json.loads(f.read_text()):
                if r["module"] == "metrolink" and r["status"] in ("ok", "empty"):
                    return {"scanned": dt.datetime.strptime(f.stem, "%Y%m%d_%H%M").date().isoformat(),
                            "list": [{"title": j["Job Title"], "company": j["Company"],
                                      "location": j["Location"], "salary": j["Salary"],
                                      "deadline": j["Deadline"], "link": j["Link"],
                                      "new": bool(j.get("_new"))} for j in r["jobs"]]}
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return None


def profiles(people):
    """Password needed on a phone to switch to each driver (.profiles.json, private). This
    only picks whose duties the app shows; the passcode is what protects the data."""
    f = ROOT / ".profiles.json"
    if not f.exists():
        return {}
    conf = json.loads(f.read_text())
    return {p["id"]: hashlib.sha256(conf[p["id"]].strip().lower().encode()).hexdigest()
            for p in people if conf.get(p["id"])}


def merge_history(days, special):
    """The sheets prune past weeks; keep the dates that have gone, so they stay viewable."""
    old = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    now = dt.datetime.now(UK).date()
    today, limit = now.isoformat(), (now - dt.timedelta(days=400)).isoformat()
    for d, v in old.get("days", {}).items():
        if d not in days and limit <= d < today:
            days[d] = v
    live = {k[:10] for k in special}
    for k, v in old.get("special", {}).items():
        if k[:10] not in live and limit <= k[:10] < today:
            special[k] = v
    CACHE.write_text(json.dumps({"days": days, "special": special}))
    os.chmod(CACHE, 0o600)


def encrypt(payload, password, salt):
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS, 32)
    iv = os.urandom(12)
    raw = gzip.compress(json.dumps(payload, separators=(",", ":")).encode())
    b64 = lambda b: base64.b64encode(b).decode()
    return json.dumps({"v": 1, "iter": ITERATIONS, "salt": b64(salt), "iv": b64(iv),
                       "data": b64(AESGCM(key).encrypt(iv, raw, None))})


def git(*args, stdin=None):
    return subprocess.run(["git", "-C", str(ROOT), *args], input=stdin, check=True,
                          capture_output=True, text=True, timeout=120).stdout.strip()


def push():
    """A single parentless commit, force-pushed: the data branch never grows history."""
    files = [(git("hash-object", "-w", str(f)), f.name)
             for f in (EVENTS_OUT, JOBS_OUT, OUT, MAPS_OUT) if f.exists()]
    tree = git("mktree", stdin="".join(f"100644 blob {blob}\t{name}\n" for blob, name in files))
    commit = git("commit-tree", tree, "-m", "roster data")
    git("push", "-q", "-f", "origin", f"{commit}:refs/heads/data")


def main():
    dry = "--dry-run" in sys.argv
    password = (ROOT / ".roster_pass").read_text().strip()
    if len(password) < 8:
        raise SystemExit("passcode in .roster_pass is too short for public ciphertext")

    people, days = read_team(workbook(CONF["team_sheet"]))
    base, special = read_cards(workbook(CONF["card_sheet"]))
    merge_history(days, special)
    body = {"me": CONF.get("me", ""), "people": people, "days": days,
            "base": base, "special": special, "board_until": board_until(),
            "hk_team": CONF.get("hk_team", []),        # who is shown the HK Team tab
            "profiles": {} if CONF.get("web_app") else profiles(people)}
    # with the web app, logins are checked there; no password material goes in the data
    vacancies = jobs()
    if INFO.exists():
        body["info"] = json.loads(INFO.read_text())
    coming = events()

    plan = MAPS.read_text() if MAPS.exists() else ""
    maps = hashlib.sha256((password + plan).encode()).hexdigest()
    digest = hashlib.sha256((password + json.dumps([body, vacancies, coming["list"], coming["failed"], maps], sort_keys=True)).encode()).hexdigest()
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    now = dt.datetime.now(dt.timezone.utc)
    changed = digest != state.get("digest")
    age = (now - dt.datetime.fromisoformat(state["published"])).total_seconds() / 3600 \
        if "published" in state else 1e9
    stamp = f"{now:%Y-%m-%d %H:%M}Z"
    if not (changed or age >= REPUBLISH_HOURS or dry):
        print(f"{stamp} unchanged")
        return

    salt = base64.b64decode(state["salt"]) if "salt" in state else os.urandom(16)
    JOBS_OUT.write_text(json.dumps(vacancies, separators=(",", ":")))
    EVENTS_OUT.write_text(json.dumps(coming, separators=(",", ":")))
    body["checked"] = now.isoformat(timespec="seconds")
    OUT.write_text(encrypt(body, password, salt))
    if plan and (maps != state.get("maps") or not MAPS_OUT.exists()):
        MAPS_OUT.write_text(encrypt(json.loads(plan), password, salt))
    info = (f"{len(people)} drivers, {len(days)} days, "
            f"{sum(len(b['cards']) for b in base)} base cards, {len(special)} special cards, "
            f"{OUT.stat().st_size // 1024} KB")
    if dry:
        print(f"{stamp} dry run: {info}")
        return
    push()
    STATE.write_text(json.dumps({"digest": digest, "published": now.isoformat(),
                                 "salt": base64.b64encode(salt).decode(), "maps": maps}))
    print(f"{stamp} published ({'changed' if changed else 'refresh'}): {info}")


if __name__ == "__main__":
    main()
