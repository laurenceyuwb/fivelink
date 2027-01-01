# FiveLink

A single-file offline lookup tool for Metrolink drivers. Pick **From** and **To**;
it returns the **TMS** line + route code (driving) and the **IBIS** code (passenger
display and auto-PA), and explains when the two do not point at the same place.

## Using it

`fivelink.html` is the whole app — HTML, CSS, JavaScript and all three tables in
one file. No web server, no install, no internet.

To share it: email or WhatsApp `fivelink.html`. The recipient opens it and it works.
On a phone, open it once in the browser and use **Share → Add to Home Screen**; it
then behaves like an app, with the red diamond as its icon, and still works with no
signal — useful in tunnels and at Queens Road.

## What it does

**Direct code.** Where the table has a single line + route code for the journey, it
shows it, with the exact endpoint spelled out — `CNK (Siding)` is not the same as
`CNK (Inbound platform)`.

**Routed beyond your destination.** Many IBIS destinations are not TMS route-setting
points. IBIS codes are grouped in blocks of 100, one block per service, and the code
ending in `00` is that service's full run — so `1011` (ALT → St Peters Square) sits in
the `10xx` block whose full run is ALT → BRY. The app sets TMS towards BRY and says so.

**City crossing.** `*1` and `*2` mean 1CC and 2CC, and an IBIS code only belongs with
a TMS code on the same crossing, so the two are paired on it. The same station pair
can be run either way during disruption, each with its own IBIS code.

| | |
|---|---|
| 1CC | DCF · St Peter's Sq · **Market St** · Shudehill · VIC |
| 2CC | DCF · St Peter's Sq · **Exchange Sq** · VIC |
| 1CC branch, east ↔ north | PIC · Piccadilly Gdns · **Market St** · Shudehill · VIC — no call at St Peter's Square |
| 1CC branch, east ↔ south/west | PIC · Piccadilly Gdns · **St Peter's Sq** · DCF and onward |

The branch carries the Ashton line, the after-8pm Altrincham extension and the
MediaCityUK – Etihad service; 2CC has no branch. The branch splits again at Piccadilly
Gardens, but that is routing detail a driver does not act on, so both forms display as
`via Piccadilly` — what matters when picking a code is 1CC against 2CC, since that is
what pairs the IBIS code with the right TMS code. The classification is still derived
per service from the stops in its own IBIS block; the sub-branch is kept internal.
Where a leg has no code for your crossing, the app shows what there is and says so
rather than passing off the other variant.

**One journey, one IBIS code.** One IBIS code covers the whole journey from A to B —
whatever it runs through on the way, and whether or not it reverses. A line + route
code is different: it covers a single direction with no turnback, so a journey that
reverses needs two sets, sometimes more. MediaCityUK is the case met in service —
every tram changes ends there — so `v MEC` services are always split at MEC, and the
direct code for the same pair is deliberately *not* offered, because it is a different
journey. Ashton via MediaCityUK to Eccles is IBIS `5505`, TMS `Line 4 / Code 15` then
`Line 4 / Code 4`. Bury via MediaCityUK to Eccles takes three: `5600`, then
`Line 1 / Code 38`, `Line 4 / Code 11`, `Line 4 / Code 4`.

**Platforms and sidings are separate places.** Where the table names one explicitly it
gets its own entry in the From/To lists — Queens Road inbound and Queens Road outbound
are two choices, not one, and so are the five Victoria points. A station that names any
variant offers only its variants: there is no bare "Cornbrook", just inbound, outbound
and siding. Rows the table leaves unqualified still surface under any variant of their
station, so dropping the bare code hides nothing. IBIS is always looked up on the bare
code, since it names stations and never platforms.

This is what makes a move within one station reachable at all: `VIC(CT) → VIC(MG)`
returns its ten codes and the stabling-area instruction, where before it was rejected
as "origin and destination are the same".

Sidings are always spelled out — `PIC (Sheffield Street siding)`, `CNK (Siding)`,
`VEL (Turnback)`. Bury to Piccadilly is the pattern: IBIS reads PIC because passengers
detrain there, while the line + route code takes the tram on into Sheffield Street.
The instructions printed beside the table — Millgate via the stabling area, the
VEL(TB) sync warning, QRD to QNS on Code 48 — are attached to the rows they govern in
`ROW_NOTES` and `POINT_NOTES`, so they appear with the code rather than in a footnote.

**Early Airport Services.** `EAS` in the IBIS note column means Early Airport
Services. It sits on 63 rows, all of them in the four Airport ↔ Rochdale service
blocks (`72xx`, `73xx`, `77xx`, `78xx`) — the Airport line normally runs only as far
as Victoria, so those codes are for the special case rather than the timetable.

Nineteen journeys have both a normal and an EAS code on the same crossing. The app
badges the normal one **DEFAULT** and leaves `EAS` on the other, so Manchester Airport
to Victoria on 1CC reads `7011` DEFAULT and `7211` EAS.

**Depot moves.** A depot has no passenger destination, so IBIS is looked up against
the stop before the gate — and which stop that is depends on the line the tram is
coming off, so `DEPOT_RULES` holds one rule per line. EDD → TRD returns TMS
`Line 5 / Code 80` and IBIS `6102` (EDD → Firswood), with a reminder to detrain there.
Where a rule only applies to the last trip, the app says so.

Trafford Depot (via Old Trafford, Firswood or Trafford Bar) and the Monsall turnback
run straight in — no passenger stop between the detrain point and the gate, so no
Not In Service leg. Queens Road Depot is the one exception: off the Rochdale line
Monsall is the last stop, off the Bury line Abraham Moss is, and off every other line
passengers come off at Victoria — but the run on to the depot still calls at Queens
Road, so that leg goes **IBIS 2 — Not In Service**, shown as its own block. Queens Road
itself is an emergency-and-disruption alternative, not the normal answer. `2` is not in
IBIS.csv — the table starts at 1000 — so it lives in `NOT_IN_SERVICE`, and the same
code covers a move within one station, which carries no passengers either.

**Code changes en route.** Where no single code covers the journey, it searches the
table for a combination and tells you which station to change at. The search is
restricted to stations that service actually calls at — without that guard it returns
paths that are valid on paper and impossible on the ground.

**When the table has no answer.** For a fair number of journeys the published table
simply has no route-setting path, and no honest combination exists either. The app
says so and lists every route you *can* set from where you are, filtered to your city
crossing, so you can pick the first leg yourself.

## Rebuilding after a table change

Edit the CSVs in `data/`, then:

```
python3 build.py
```

That regenerates `fivelink.html` from `app.template.html`. Nothing else to do.

Three things in `build.py` are operational knowledge rather than table data, and are
marked as such:

- `DEPOT_RULES` — the detrain stop for each depot, per line. TRD takes Old Trafford or
  Trafford Bar off the Altrincham line, Firswood or Trafford Bar off the Didsbury and
  Airport lines, and Trafford Bar on the last trip of the Ashton and Trafford Park
  lines. QRD takes Queens Road or Abraham Moss off the Bury line and on the last trip
  of the Trafford Park line, Monsall off the Rochdale line, and Victoria off the
  Airport line and on the last trip of the Ashton, Eccles and Didsbury lines.
- `LINES` — which stops belong to which line, off the network map. Junction stops such
  as Trafford Bar and Cornbrook appear on every line calling there, which is what lets
  a depot rule be picked from the other end of the journey.
- `NO_THROUGH` — depots, which may be an origin or a destination but are never a
  code-change point mid-service.

## Coverage

480 TMS rows, 1067 IBIS rows, 102 stations, 64 services. Of the 1067
origin/destination/service combinations, 268 have a direct TMS code, 202 resolve to a
code change, and the rest fall back to the browse list. All 3422 station pairs render
without error.

## Checking a build

Both need `playwright` and run against the built `fivelink.html`:

```bash
python3 build.py
python3 tools/verify_pairs.py     # every pair renders            → 0 failures
python3 tools/coverage_rows.py    # every table row is reachable   → 0 not covered
```

`verify_pairs` catches a change that breaks the page. `coverage_rows` catches the
opposite — a row in the tables that no From/To choice can bring up, so a published
code would be invisible to the driver. It matches a TMS row on its LN, RC *and* its
own endpoints, because three LN+RC combinations are shared by more than one row and
would otherwise vouch for each other.

## Caveat

FiveLink reads the published tables and nothing else. Where it suggests a code change
it says so explicitly — that part is calculated, not published. Always check against
current instructions and signalling.

## Files

| | |
|---|---|
| `fivelink.html` | the app — this is the file you share |
| `app.template.html` | source template |
| `build.py` | generator |
| `data/*.csv` | TMS, IBIS and station tables |
| `tools/verify_pairs.py` | renders every ordered From/To pair, reports throws and blank panes |
| `tools/coverage_rows.py` | checks every TMS and IBIS row can actually be surfaced in the app |
| `index.html`, `codesearch.html` | earlier attempts, superseded — safe to delete |

## Duty and Team tabs

**Publishing (since 2026-12-30): no server.** `apps_script/Publish.gs`, appended to the deployed
script by `tools/make_script.py`, runs every 15 minutes as the writer account: it reads the two
sheets, the public event and vacancy sites and the private sheet "FiveLink Data" (Contacts, Codes,
Events, History, Cache, Lines, Base), encrypts, and force-pushes the `data` branch with the GitHub token
in the script property `github_token`. It emails on failure. `setupPublish()` sets it up once.
From a machine with `.admin_key`: `tools/publish_admin.py` (`publish`, `compare`, `live`, `test`,
`maps`); `tools/publish_test.js` tests it outside Google. Contacts, codes and hand-kept events are
edited in "FiveLink Data", not in the local files. What follows about `roster_sync.py` describes the
retired server job (same output format).

`roster_sync.py` (run with `.venv/bin/python`, needs `openpyxl` and `cryptography`) reads the
two roster sheets, encrypts the result and force-pushes it as `roster.enc`, the only file on
the `data` branch. The app (`roster.js`, `roster.css`, inlined by `build.py`) downloads it and
decrypts it with the passcode. Cron runs it every 30 minutes, logging to `roster_sync.log`.

This repo is public. The sheet IDs (`.roster.conf`), the passcode (`.roster_pass`) and the
cached roster (`.roster_cache.json`) are gitignored and must stay that way. To change the
passcode, edit `.roster_pass`; the next run republishes, and each phone asks again.

The card look-up mirrors columns C–J of the roster sheet: a duty whose first digit is 5–9 comes
from "Special Duties" only; 1–4 use "Special Duties" when it names a schedule, else the base tab
in force on that date.

Rows later than this week and the two after it are marked in the app as not yet on the notice
board. Dates past the team sheet show no roster.

**One table (from 2026-12-31, parallel run first).** `apps_script/Log.gs` keeps the team sheet's tab
"Log": Date, Driver, Roster, Line, Duty, Paid, Base Duty, Base Paid, Baseline version, Set By, Set At.
`publish_admin.py buildlog` makes it, `checklog` compares it with "Roster Duty", `source log`
switches the app and sync over to it ("Roster Duty" then only shows it; "Manual" is no longer used),
`source tables` switches back. `tools/log_test.js` tests it. A new roster year: add rows to the
"Lines" tab (and "Base" for a new base roster) in FiveLink Data.
A new driver is a row on "Lines" plus a starting password (`set_logins.py`): the script adds their
Log rows and, after the switch, their "Roster Duty" column; new dates are added too. `readlog`,
`moveusage` ("Usage" to FiveLink Data) and `addrows` are further `publish_admin.py` commands.

## Jobs (Info tab)

Metrolink vacancies from the newest result of `~/Projects/LYJobScraper` (daily 07:00 cron), published
as plain `jobs.json` (public information), so no passcode is needed. Closed vacancies are hidden.

## Profiles

Each phone picks a driver (person icon, top right); My Duty and the highlights follow it.
Switching asks for that driver's password from the gitignored `.profiles.json`. It is a
convenience lock only: the data is protected by the passcode, not by profile passwords.

## Login and editing (on once `web_app` is set in `.roster.conf`)

`apps_script/FiveLink.gs`, filled in by `tools/make_script.py` and deployed by the `writer`
account, checks each driver's password, hands the app its data key and writes the sheets: a
driver's own column in "Roster Duty" (from today on) and, for the owner, Duty and the OT tick in
"My Roster". In List, the pen button edits many days and saves them together.
With no signal a save waits on the phone and is sent when the app is next open online; a day that
changed in the meantime is shown for the driver to decide.
Info > Depot Map draws the two depots from the private `.maps.json`; `roster_sync.py` encrypts it
to `maps.enc` (only when it changes) and the app keeps a copy for offline use.

When a logged-in driver opens the app it sends `seen` (at most every 10 minutes); the script keeps
one row per driver per day on the tab `Usage` of the owner's sheet (first, last, opens).

The same trigger keeps the owner's two sheets together from today on: whichever of My Roster and
the LY column changed is copied to the other (AL/SL/ARD count as RD, and AL, SL or ARD
is written to the team sheet as RD for everyone, and shown as RD in the app). Changes coming from the team
sheet are only taken up to 14 days ahead, at most 7 at once; anything odd is emailed, not copied.
A "Manual" tab, laid out like "Roster Duty", says who set each duty: `muse` (the automatic update
may change it) or a driver's initials (a person set it); a 30-minute trigger puts a person's duty back
if it is overwritten. Vacancies are published unencrypted as `jobs.json`.

No password is written in the script, only a keyed fingerprint of each starting one
(`.logins.json`, gitignored). Drivers change their own in the app (profile, "Change my password").
To reset someone, edit `.logins.json` and run `python3 tools/set_logins.py VC`. Neither needs the
script to be pasted or redeployed.

## Info tab
Key Events comes from `events.py` (Premier League home games, AO Arena's list, and
`events_manual.json` for running races, stadium and park shows; add dates there). It is published
unencrypted as `events.json`. Contacts and access codes start from the gitignored `.info.json`,
published only inside the encrypted data. Edit that file to change them. Never commit them.

The HK Team tab is shown only to the initials in `hk_team` in `.roster.conf` (interface only; the data
is still on the phone).

## Duty card places (station and IB/OB for each half)

`tools/card_locations.py` reads a duty card PDF (free, repeatable) and writes `card_output/<name>.xlsx`
(roster, Set-Duty, and the roster again with the places after "Second Half Finish"); `--gsheet` also puts the Locations rows in tab `Card Locations` of the
roster sheet, replacing only that card set. It uses LBCScheduler's `duty_card_parser.py` and its Python:

    ~/Projects/LBCScheduler/venv/bin/python tools/card_locations.py "<cards>.pdf" --set-name "Roster since 20270104" --gsheet

Give a baseline the name of its roster tab with `--set-name`; other cards keep their file name.
Extraction needs this server; the app doesn't.

Baseline cards for the app: `~/Projects/LBCScheduler/venv/bin/python tools/publish_admin.py cards "All Day baseline since YYYYMMDD.pdf"` (add `--dry` to only read) writes the tab `Cards YYYYMMDD` of FiveLink Data and lists it in `Card Tables`, which the script then uses instead of My Roster's `Base Tables`.
