#!/usr/bin/env python3
"""Build the private copy of the app: the same tabs, plus a forecast from the base roster.

The base roster is marked COMMERCIAL, so nothing built here may go into this repo or onto
GitHub. Everything is written under ~/.private_data/, and that copy of the app is served to
the tailnet only. Data is kept in SQLite there, so past weeks survive the sheets' pruning.
"""
import datetime as dt
import hashlib
import json
import os
import pathlib
import shutil
import sqlite3

import roster_sync as rs

ROOT = pathlib.Path(__file__).resolve().parent
PRIVATE = pathlib.Path.home() / ".private_data"
SITE = PRIVATE / "fivelink-site"
DB = PRIVATE / "fivelink.db"
CARD = ["sign_on", "sign_off", "paid", "set1", "mb_location", "set2", "h1_start", "h1_finish",
        "h2_start", "h2_finish", "driving_pct", "type", "fh_ndt", "sh_ndt", "fh_dt", "sh_dt",
        "tdt", "tndt"]
COLS = ", ".join(CARD)
MARKS = ", ".join("?" * len(CARD))


def store(db, days, people, base, special):
    db.executescript(f"""
        CREATE TABLE IF NOT EXISTS roster(date TEXT, driver TEXT, duty TEXT, PRIMARY KEY(date, driver));
        CREATE TABLE IF NOT EXISTS card(valid_from TEXT, duty TEXT, {COLS}, PRIMARY KEY(valid_from, duty));
        CREATE TABLE IF NOT EXISTS special(date TEXT, key TEXT PRIMARY KEY, schedule TEXT, printed TEXT, {COLS});
    """)
    for d, duties in days.items():
        db.executemany("REPLACE INTO roster VALUES(?,?,?)",
                       [(d, p["id"], duty) for p, duty in zip(people, duties)])
    for b in base:                                  # a base version is replaced whole
        db.execute("DELETE FROM card WHERE valid_from=?", (b["from"],))
        db.executemany(f"INSERT INTO card VALUES(?,?,{MARKS})",
                       [(b["from"], duty, *v) for duty, v in b["cards"].items()])
    for d in {k[:10] for k in special}:             # so are the dates still on the sheet
        db.execute("DELETE FROM special WHERE date=?", (d,))
    db.executemany(f"INSERT INTO special VALUES(?,?,?,?,{MARKS})",
                   [(k[:10], k, *v) for k, v in special.items()])


def load(db, people):
    ids = [p["id"] for p in people]
    days = {}
    for d, driver, duty in db.execute("SELECT * FROM roster"):
        if driver in ids:
            days.setdefault(d, [""] * len(ids))[ids.index(driver)] = duty
    base = {}
    for start, duty, *v in db.execute("SELECT * FROM card ORDER BY valid_from"):
        base.setdefault(start, {})[duty] = v
    special = {k: v for _, k, *v in db.execute("SELECT * FROM special")}
    return days, [{"from": s, "cards": c} for s, c in base.items()], special


def forecast(days, people):
    conf = json.loads((PRIVATE / "fivelink_forecast.json").read_text())
    roster = json.loads((PRIVATE / conf["base_roster"]).read_text())
    start = dt.date.fromisoformat(roster["effective"])
    ids = [p["id"] for p in people]
    drivers = {}
    for who, (block, line) in conf["drivers"].items():
        lines = roster["blocks"][block]
        match = total = 0                           # does the notice board agree so far?
        for d, duties in days.items():
            n = (dt.date.fromisoformat(d) - start).days
            if n < 0 or d <= rs.board_until() or who not in ids or not duties[ids.index(who)]:
                continue
            want = lines[str((line - 1 + n // 7) % len(lines) + 1)][f"{dt.date.fromisoformat(d):%a}"]
            if want == "OS" or duties[ids.index(who)] in ("AL", "SL"):    # open day or leave: nothing to compare
                continue
            total += 1
            match += want == duties[ids.index(who)]
        drivers[who] = {"block": block, "line": line, "match": match, "total": total,
                        "verified": who in conf.get("verified", [])}
    return {"from": roster["effective"], "drivers": drivers,
            "blocks": {d["block"]: roster["blocks"][d["block"]] for d in drivers.values()}}


def write(path, data):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data)
    os.replace(tmp, path)


def main():
    os.umask(0o077)
    password = (ROOT / ".roster_pass").read_text().strip()
    people, days = rs.read_team(rs.workbook(rs.CONF["team_sheet"]))
    base, special = rs.read_cards(rs.workbook(rs.CONF["card_sheet"]))
    with sqlite3.connect(DB) as db:
        store(db, days, people, base, special)
        days, base, special = load(db, people)
    fc = forecast(days, people)
    body = {"me": rs.CONF.get("me", ""), "people": people, "days": days, "base": base,
            "special": special, "forecast": fc, "board_until": rs.board_until(),
            "checked": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}

    SITE.mkdir(exist_ok=True)
    state = PRIVATE / "fivelink_salt"
    if not state.exists():
        state.write_bytes(os.urandom(16))
    write(SITE / "roster.enc", rs.encrypt(body, password, state.read_bytes()))

    app = (ROOT / "fivelink.html").read_text()
    public = "const URL_ = 'https://raw.githubusercontent.com/laurenceyuwb/fivelink/data/roster.enc';"
    if app.count(public) != 1:
        raise SystemExit("data address not found in fivelink.html")
    app = app.replace(public, "const URL_ = 'roster.enc';")
    write(SITE / "index.html", app)
    sw = (ROOT / "docs" / "sw.js").read_text()
    name = sw.split("const CACHE = '")[1].split("'")[0]
    write(SITE / "sw.js", sw.replace(name, "fivelink-private-" + hashlib.sha256(app.encode()).hexdigest()[:12]))
    for f in ("manifest.json", "icon-192.png", "icon-512.png"):
        shutil.copy(ROOT / "docs" / f, SITE / f)
    checks = ", ".join(f"{k} {v['match']}/{v['total']}" for k, v in fc["drivers"].items())
    print(f"{body['checked']} private site built: {len(days)} days; base roster vs board: {checks}")


if __name__ == "__main__":
    main()
