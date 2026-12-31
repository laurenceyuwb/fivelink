# FiveLink

This repo is **public**: never commit sheet IDs, passcodes, keys, roster data or conversation logs, and never write them in this file.

- Reply to the user in Cantonese; app UI in English.
- Tabs: My Duty, Team (Day, Week, Driver; lists the viewer's team from tab `Users` of FiveLink Data, which also shows calendar email and last app open (written by the script) and a free `note`, always the last column; hand-added columns are not kept, hidden for a driver with no team; `hk_team` in `.roster.conf` only filled it the first time), Codes, Info (Key Events, Contacts, Access Codes, Depot Map, Metrolink Map (TfGM network map `metrolink-map.svg`, public), Jobs) (no My Roster tab).
- No Live tab (removed 2026-12-31 until the user confirms a layout; the owner-only test is in commit 5fe4559). TfGM refused the script's page read: do not work around it; no other person's key or proxy.
- Depot maps (two depots and zoom only: no search, legend or bay colours, at the user's request) are private: `.maps.json` (gitignored), published only as `maps.enc` on the `data` branch (after a change: `.venv/bin/python tools/publish_admin.py maps`). It is hand-made (Queens Road traced as vector lines and text, Trafford restyled black and white without road names; source data kept in `.maps.orig.json`): do not overwrite it with a fresh copy from the source site.
- Contacts and access codes are private: in the private sheet "FiveLink Data" (tabs Contacts, Codes, Events; `.info.json` was only the first filling) and the encrypted data. No editing in the app (the user removed it). Build with `python3 build.py`, then run the checks in `tools/` (see README.md).
- `gh-pages` holds the contents of `docs/`, not a mirror of master. No `zip` on this server: use `python3 -m zipfile`.
- No server job: `apps_script/Publish.gs` (in the deployed script, every 15 minutes, as the FiveLink account: `writer` in .roster.conf) reads the sheets, encrypts and pushes the `data` branch. `roster_sync.py` and its cron were retired 2026-12-30. My Roster is deliberately not link-shared. `tools/publish_admin.py` (publish, compare, maps, live/test) drives it from here.
- Sheet writes go only through `apps_script/FiveLink.gs`, run as the FiveLink account (not prodigyyu since 2026-12-31; muse.ai still writes as prodigyyu). After changing it, run `tools/make_script.py`; the user pastes and redeploys (New version, same URL). The generated script holds the keys (not the passwords).
- Passwords: drivers change their own in the app; reset with `.logins.json` + `python3 tools/set_logins.py VC`. Never needs a redeploy. `.logins.json` holds only starting/reset values.
- The script writes "My Roster" Duty and OT, the team sheet's driver cells and its `Manual` tab (`muse` or the initials of whoever set the duty).
- App opens by logged-in drivers are recorded on the tab `Usage` of FiveLink Data (`op: seen`, at most every 10 minutes).
- `AL`/`SL`/`ARD` are written as `RD` to the team sheet and show as `RD` on HK Team; a driver's own My Duty shows the real code, sent only to that login (My Roster for the owner, script property `leave_<who>` for the others).
- One-table layout (`apps_script/Log.gs`, tab `Log` in the team sheet): muse/people write Duty, Set By (`base`, `muse`, initials), Set At; the script the rest, values not formulas. Script property `source`: `tables` = parallel run, `log` = the Log rules and `Roster Duty` is its view. Line starts (`.lines.json`, private) and base roster go to FiveLink Data tabs `Lines`/`Base`.
- A duty closes at 03:00 the next morning (app and script). Views start at the current week; older records are kept 400 days in `.roster_cache.json` (don't delete it).
- No base-roster forecast (removed 2026-12-28 at the user's request); show sheet data only.
