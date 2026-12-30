"""Big events that fill the trams, for the Info tab. All public information.

Premier League home games of both clubs (fixturedownload.com), the AO Arena's own list, and
events_manual.json for the rest (running races, stadium and park shows). Co-op Live refuses
automated reading, so it is not included. Sources are read at most every 12 hours; one that fails
keeps what it gave last time."""
import datetime as dt, html, json, pathlib, re, time, urllib.request
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parent
CACHE = ROOT / ".events_cache.json"
UK = ZoneInfo("Europe/London")
EVERY_HOURS = 12
FIXTURES = "https://fixturedownload.com/feed/json/epl-{}"
ARENA = "https://www.ao-arena.com/events"
CLUBS = {"Man Utd": ("Man United", "Old Trafford", "Old Trafford / Wharfside"),
         "Man City": ("Man City", "Etihad Stadium", "Etihad Campus")}


def get(url, **headers):
    req = urllib.request.Request(url, headers={"User-Agent": "FiveLink events", **headers})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode("utf-8", "replace")


def clock(t, minutes):
    return f"{t + dt.timedelta(minutes=minutes):%H:%M}"


def football(today):
    season = today.year if today.month >= 7 else today.year - 1
    out = []
    for m in json.loads(get(FIXTURES.format(season))):
        if m["HomeTeam"] not in CLUBS:
            continue
        team, ground, stop = CLUBS[m["HomeTeam"]]
        ko = dt.datetime.fromisoformat(m["DateUtc"].replace("Z", "+00:00")).astimezone(UK)
        away = {"Spurs": "Tottenham"}.get(m["AwayTeam"], m["AwayTeam"])
        out.append({"date": f"{ko:%Y-%m-%d}", "kind": "football", "title": f"{team} v {away}",
                    "venue": ground, "when": f"KO {ko:%H:%M} · ends about {clock(ko, 105)}",
                    "stop": stop, "busy": f"very busy from {clock(ko, -120)} · busiest "
                                          f"{clock(ko, 105)} – {clock(ko, 165)}"})
    if not out:
        raise ValueError("no fixtures")
    return out


def arena(today):
    first = get(ARENA)
    times = {(n, d[:10]): d[11:16] for n, d in re.findall(
        r'"@type": "Event",\s*"name": "([^"]+)".*?"startDate": "([^"]+)"', first, re.S)}
    out = []
    for offset in range(0, 300, 6):
        part = json.loads(get(f"{ARENA}/events_ajax/{offset}?category=0&venue=0&team=0&per_page=6"
                              "&came_from_page=event-list-page", **{"X-Requested-With": "XMLHttpRequest"}))
        items = part.split('class="eventItem')[1:]
        for item in items:
            title = re.search(r'<h3 class="title[^>]*>\s*<a [^>]*>(.*?)</a>', item, re.S)
            block = re.search(r'class="date">(.*?)<h3', item, re.S)
            if not title or not block:
                continue
            name = html.unescape(title.group(1)).strip()
            if name.startswith("Manchester Storm"):       # ice hockey: a small crowd
                continue
            # a range names the month and year once, at its end: fill them in from the right
            found = re.findall(r'm-date__(day|month|year)">([^<]*)<', block.group(1))
            month = year = None
            dates = []
            for kind, value in reversed(found):
                value = value.strip(" ,|")
                if kind == "year":
                    year = int(value)
                elif kind == "month":
                    month = dt.datetime.strptime(value[:3], "%b").month
                elif month and year:
                    dates.insert(0, dt.date(year, month, int(value)))
            if len(dates) == 2 and 0 < (dates[1] - dates[0]).days <= 4:
                dates = [dates[0] + dt.timedelta(n) for n in range((dates[1] - dates[0]).days + 1)]
            for d in dates:
                at = times.get((title.group(1).strip(), d.isoformat()))
                t = dt.datetime.fromisoformat(f"{d}T{at}") if at else None
                out.append({"date": d.isoformat(), "kind": "show", "title": name, "venue": "AO Arena",
                            "when": f"Starts {at}" if at else "Time not listed – usually evening",
                            "stop": "Victoria", "busy": f"busy from {clock(t, -90)} · crowds out "
                                                        "about 3 hours after the start" if t else ""})
        if len(items) < 6:
            break
        time.sleep(1)
    if not out:
        raise ValueError("no arena events")
    return out


def manual():
    out = []
    for e in json.loads((ROOT / "events_manual.json").read_text()):
        for d in e["dates"]:
            out.append({"date": d, "kind": e["kind"], "title": e["title"], "venue": e["venue"],
                        "when": e.get("when", ""), "stop": e.get("stop", ""), "busy": e.get("busy", "")})
    return out


def events():
    now = dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(UK).date()
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    last = cache.get("read")
    if not last or (now - dt.datetime.fromisoformat(last)).total_seconds() > EVERY_HOURS * 3600:
        failed = []
        for name, read in (("football", football), ("AO Arena", arena)):
            try:
                cache[name] = read(today)
            except Exception as err:                       # keep the previous list
                failed.append(name)
                print(f"events: {name} not read: {err}")
        cache.update(read=now.isoformat(timespec="seconds"), failed=failed)
        CACHE.write_text(json.dumps(cache))
    found = cache.get("football", []) + cache.get("AO Arena", []) + manual()
    found = sorted((e for e in found if e["date"] >= today.isoformat()),
                   key=lambda e: (e["date"], e["venue"], e["title"]))
    return {"read": cache["read"], "failed": cache.get("failed", []), "list": found}


if __name__ == "__main__":
    out = events()
    print(len(out["list"]), "events; failed:", out["failed"])
    for e in out["list"][:8]:
        print(e["date"], e["title"], "|", e["venue"], "|", e["when"])
