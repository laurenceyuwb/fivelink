"""Render every ordered From/To pair in the built app and report any that fail.

Loads fivelink.html once in headless chromium, then drives the app's own render()
through every ordered pair of selectable points, capturing JS exceptions and empty
result panes. Prints a count and the first failures.
"""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright


ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "fivelink.html"

SCRIPT = r"""
() => {
  const pts = [];
  Object.keys(D.points).sort().forEach(b => D.points[b].forEach(t => pts.push(t)));
  const bad = [];
  let n = 0;
  for (const f of pts) {
    for (const t of pts) {
      if (f === t) continue;
      n++;
      sel = { from: f, to: t };
      try {
        render();
      } catch (e) {
        bad.push({ f, t, why: 'throw: ' + (e && e.message) });
        continue;
      }
      const html = document.getElementById('results').innerHTML;
      if (!html || !html.trim()) bad.push({ f, t, why: 'empty' });
    }
  }
  return { n, points: pts.length, bad: bad.slice(0, 40), badCount: bad.length };
}
"""


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(APP.as_uri())
        page.wait_for_function("typeof render === 'function'")
        page.evaluate("() => { const v = document.getElementById('view-code'); if (v) v.hidden = false; }")
        res = page.evaluate(SCRIPT)
        browser.close()

    print(f"points   : {res['points']}")
    print(f"pairs    : {res['n']}")
    print(f"failures : {res['badCount']}")
    for b in res["bad"]:
        print("  ", b["f"], "->", b["t"], ":", b["why"])
    if errors:
        print(f"page errors: {len(errors)}")
        for e in errors[:10]:
            print("  ", e)
    return 1 if res["badCount"] or errors else 0


if __name__ == "__main__":
    sys.exit(main())
