#!/usr/bin/env python3
"""Fill apps_script/FiveLink.gs with this install's secrets -> .fivelink_script.gs (private).

Reads .roster.conf (sheet IDs, "writer" and "notify" addresses). Creates, once, the login
passwords (.logins.json: 6 digits, the owner keeps the current passcode), the key the app's
data will use once the script is live (.data_key) and the token secret (.token_secret).
"""
import json, os, pathlib, secrets

ROOT = pathlib.Path(__file__).resolve().parent.parent
conf = json.loads((ROOT / ".roster.conf").read_text())


def private(name, make):
    f = ROOT / name
    if not f.exists():
        f.write_text(make())
        os.chmod(f, 0o600)
    return f.read_text().strip()


owner = conf.get("me", "LY")
drivers = ["VC", "BM", "JC", "SL", owner, "WC", "JL"]
logins = private(".logins.json", lambda: json.dumps(
    {d: (ROOT / ".roster_pass").read_text().strip() if d == owner else f"{secrets.randbelow(10**6):06d}"
     for d in drivers}, indent=1))
s = (ROOT / "apps_script" / "FiveLink.gs").read_text()
for key, value in (("__WRITER__", conf["writer"].lower()), ("__NOTIFY__", conf["notify"]),
                   ("__SECRET__", private(".token_secret", lambda: secrets.token_hex(32))),
                   ("__DATA_KEY__", private(".data_key", lambda: secrets.token_urlsafe(24))),
                   ("__LOGINS__", json.dumps(json.loads(logins))),
                   ("__MY_SHEET__", conf["card_sheet"]), ("__TEAM_SHEET__", conf["team_sheet"])):
    s = s.replace(key, value)
out = ROOT / ".fivelink_script.gs"
out.write_text(s)
os.chmod(out, 0o600)
print("wrote", out.name)
