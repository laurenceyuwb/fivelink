"""Coverage audit: is every row of TMS.csv and IBIS.csv reachable in the built app?

For each table row, works out which selectable From/To points answer to that row's
endpoints, renders those pairs, and checks the row's code actually appears in the
output. Reports any row the driver could never surface, and why.
"""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "fivelink.html"

SCRIPT = r"""
(maxPairs) => {
  const PTS = [];
  Object.keys(D.points).sort().forEach(b => D.points[b].forEach(t => PTS.push(t)));
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const box = document.getElementById('results');

  const cache = new Map();
  function draw(f, t){
    const k = f + '>' + t;
    if (cache.has(k)) return cache.get(k);
    sel = { from: f, to: t };
    let txt = '';
    try { render(); txt = norm(box.innerText); } catch (e) { txt = 'THREW: ' + e.message; }
    if (cache.size < 40000) cache.set(k, txt);
    return txt;
  }

  /* Points that answer to a row endpoint. A bare row token is satisfied by any
     platform of that station, so every variant counts. */
  const ends = tok => PTS.filter(p => tokMatch(tok, p));

  function audit(rows, kind){
    const bad = [];
    rows.forEach(e => {
      const froms = ends(e.f), tos = ends(e.t);
      if (!froms.length || !tos.length){
        bad.push({ kind, row: e, why: !froms.length
          ? 'origin ' + e.f + ' is not selectable'
          : 'destination ' + e.t + ' is not selectable' });
        return;
      }
      /* IBIS codes are unique network-wide, so the code alone identifies the row. Three
         LN+RC combinations are shared by more than one TMS row (LN 4 RC 60, LN 5 RC 50,
         LN ~ RC 48), so a TMS row must also show its own endpoints — otherwise one row
         would vouch for another. */
      const plain = t => t.replace(/<[^>]*>/g, '');
      const want = kind === 'TMS'
        ? 'LN ' + lineOf(e.line) + ' RC ' + e.code + ' ' + plain(tok(e.f)) + ' → ' + plain(tok(e.t))
        : e.code;
      let seen = false, tried = 0, sample = '';
      outer:
      for (const f of froms){
        for (const t of tos){
          if (f === t) continue;
          if (++tried > maxPairs) break outer;
          const txt = draw(f, t);
          if (!sample) sample = f + ' → ' + t;
          if (txt.indexOf(want) >= 0){ seen = true; break outer; }
        }
      }
      if (!seen) bad.push({ kind, row: e, why: 'code not shown', want, tried, sample });
    });
    return bad;
  }

  const t0 = audit(D.tms, 'TMS');
  const t1 = audit(D.ibis, 'IBIS');
  return { tms: D.tms.length, ibis: D.ibis.length, bad: t0.concat(t1) };
}
"""


def main():
    max_pairs = int(sys.argv[1]) if len(sys.argv) > 1 else 12
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(APP.as_uri())
        page.wait_for_function("typeof render === 'function'")
        page.evaluate("() => { const v = document.getElementById('view-code'); if (v) v.hidden = false; }")
        res = page.evaluate(SCRIPT, max_pairs)
        browser.close()

    print(f"TMS rows  : {res['tms']}")
    print(f"IBIS rows : {res['ibis']}")
    bad = res["bad"]
    print(f"NOT COVERED: {len(bad)}")
    for b in bad:
        e = b["row"]
        code = f"LN {e['line']} RC {e['code']}" if b["kind"] == "TMS" else e["code"]
        extra = f" [tried {b.get('tried')} pairs, e.g. {b.get('sample')}]" if b.get("tried") else ""
        print(f"  {b['kind']:4} {e['f']:>10} → {e['t']:<12} {code:<14} {b['why']}{extra}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
