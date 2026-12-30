#!/usr/bin/env python3
"""Fill apps_script/FiveLink.gs with this install's secrets -> .fivelink_script.gs (private).

Reads .roster.conf (sheet IDs, "writer" and "notify" addresses). Creates, once, the starting
passwords (.logins.json; only their fingerprints go into the script), the data key (.data_key),
the token secret (.token_secret) and the key for resetting passwords (.admin_key).
"""
import base64, hashlib, hmac, json, os, pathlib, re, secrets, subprocess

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
logins = json.loads(private(".logins.json", lambda: json.dumps(
    {d: f"{secrets.randbelow(10**6):06d}" for d in drivers}, indent=1)))
token_secret = private(".token_secret", lambda: secrets.token_hex(32))
first = {who: base64.b64encode(hmac.new(token_secret.encode(), f"{who}|{pw.strip().lower()}".encode(),
                                        hashlib.sha256).digest()).decode() for who, pw in logins.items()}
s = "\n".join((ROOT / "apps_script" / n).read_text() for n in ("FiveLink.gs", "Publish.gs", "Log.gs"))
# the publishing key: derived here once, as Apps Script is too slow for 600,000 rounds. The salt is
# the one already published, so phones carry on as they are.
salt = private(".data_salt", lambda: json.loads((ROOT / ".roster_state.json").read_text())["salt"])
pub_key = base64.b64encode(hashlib.pbkdf2_hmac("sha256", (ROOT / ".roster_pass").read_text().strip().encode(),
                                                base64.b64decode(salt), 600_000, 32)).decode()
repo = re.search(r"github\.com[:/](.+?)(?:\.git)?$", subprocess.check_output(
    ["git", "-C", str(ROOT), "remote", "get-url", "origin"], text=True).strip())[1]
for key, value in (("__PUB_KEY__", pub_key), ("__PUB_SALT__", salt), ("__REPO__", repo),
                   ("__HK_TEAM__", json.dumps(conf.get("hk_team", []))),
                   ("__WRITER__", conf["writer"].lower()), ("__NOTIFY__", conf["notify"]),
                   ("__SECRET__", token_secret), ("__FIRST__", json.dumps(first)),
                   ("__DATA_KEY__", private(".data_key", lambda: secrets.token_urlsafe(24))),
                   ("__DRIVERS__", json.dumps(drivers)),
                   ("__ADMIN__", private(".admin_key", lambda: secrets.token_hex(32))),
                   ("__MY_SHEET__", conf["card_sheet"]), ("__TEAM_SHEET__", conf["team_sheet"])):
    s = s.replace(key, value)
out = ROOT / ".fivelink_script.gs"
out.write_text(s)
os.chmod(out, 0o600)
print("wrote", out.name)
