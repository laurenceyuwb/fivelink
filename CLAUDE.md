# FiveLink

This repo is **public**: never commit sheet IDs, passcodes, keys, roster data or conversation logs, and never write them in this file.

- Reply to the user in Cantonese; app UI in English.
- Tabs: Duty, Team, My Roster, Jobs, Codes. Build with `python3 build.py`, then run the checks in `tools/` (see README.md).
- `gh-pages` holds the contents of `docs/`, not a mirror of master. No `zip` on this server: use `python3 -m zipfile`.
- `roster_sync.py` (cron :12/:42, `.venv/bin/python`) reads the two Google Sheets and publishes only encrypted data. muse.ai keeps filling the team sheet.
- No base-roster forecast (removed 2026-12-28 at the user's request); show sheet data only.
- My Roster writes only "My Roster" column B and the LY column of the team sheet.
