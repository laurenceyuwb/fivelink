#!/usr/bin/env python3
"""Send the passwords in .logins.json to the live script (only keyed fingerprints leave this
machine). Edit .logins.json, then run this. Nobody has to paste or redeploy anything; a driver
whose password changed has to log in again."""
import base64, hashlib, hmac, json, pathlib, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
read = lambda name: (ROOT / name).read_text().strip()
secret = read(".token_secret").encode()
prints = {who: base64.b64encode(hmac.new(secret, f"{who}|{pw.strip().lower()}".encode(), hashlib.sha256).digest()).decode()
          for who, pw in json.loads(read(".logins.json")).items()}
body = json.dumps({"op": "setLogins", "key": read(".admin_key"), "logins": prints}).encode()
url = json.loads(read(".roster.conf"))["web_app"]
with urllib.request.urlopen(urllib.request.Request(url, body, {"Content-Type": "text/plain"}), timeout=60) as r:
    out = json.load(r)
if "set" not in out:
    raise SystemExit(f"not set: {out.get('error', out)} (is the new script deployed?)")
print("passwords set for:", ", ".join(out["set"]))
