"""Directional audit: does every code the app gives suit where the driver is standing?

Two things can only be checked against the network, never against the tables:

  Origin face  A tram at QNS(OB) faces Abraham Moss. It cannot set off for Altrincham
               from that platform, so any straight-run answer for QNS(OB) → ALT is
               wrong however good the code is. The face the driver picked must be the
               one that faces the first stop on the way to their destination.

  Depot exit   A tram in Queens Road Depot has not come from Bury, so it cannot take
               Bury's code and wind it forward. It has to be routed out of the depot
               first — QRD → QNS(IB) on RC 48 — and set the onward code there.

Codes the table publishes for exactly the pair the driver picked are trusted and never
flagged: those are given, not worked out. Everything else is derived, and derived is
what this checks.
"""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "fivelink.html"

SCRIPT = r"""
() => {
  const PTS = [];
  Object.keys(D.points).sort().forEach(b => D.points[b].forEach(t => PTS.push(t)));
  const box = document.getElementById('results');

  /* hop counts over one crossing's network */
  function dist(src, net){
    const d = { [src]: 0 }, q = [src];
    while (q.length){
      const n = q.shift();
      for (const m of (net[n] || [])) if (!(m in d)){ d[m] = d[n] + 1; q.push(m); }
    }
    return d;
  }

  /* Which faces of `fB` a run to `tB` could legitimately leave from: the first stop on
     the way is either nearer the heart of the crossing (inbound) or further (outbound).
     Every crossing is tried, since the same stop can be on more than one. */
  function originFaces(fB, tB){
    const out = new Set();
    for (const cc in D.nets){
      const net = D.nets[cc];
      if (!(fB in net) || !(tB in net)) continue;
      const dT = dist(tB, net), dS = dist('SPS', net);
      if (!(fB in dT)) continue;
      for (const m of (net[fB] || [])){
        if (dT[m] !== dT[fB] - 1) continue;          // not a step toward the goal
        if (!(m in dS) || !(fB in dS)) continue;
        out.add(dS[m] < dS[fB] ? 'IB' : 'OB');
      }
    }
    return out;
  }

  /* Every LN/RC the page is showing, with the endpoints printed beside it. */
  function shownCodes(){
    return [...box.querySelectorAll('.rc')].map(el => {
      const v = [...el.querySelectorAll('.v')].map(x => x.textContent.trim());
      const e = (el.querySelector('.e') || {}).textContent || '';
      return { ln: v[0], rc: v[1], leg: e.replace(/\s+/g, ' ').trim() };
    });
  }
  const legOrigin = leg => (leg.split('→')[0] || '').trim().split(' ')[0];
  const plainTok = t => tok(t).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

  /* printed endpoint text back to the token it was rendered from */
  const BACK = {};
  new Set([...D.tms.map(e => e.f), ...D.tms.map(e => e.t), ...PTS])
    .forEach(t => { BACK[plainTok(t)] = t; });
  const resolve = txt => BACK[txt.replace(/\s+/g, ' ').trim()] || null;

  const bad = [];
  for (const from of PTS){
    const fB = baseOf(from), fs = sufOf(from);
    const isDepot = D.noThrough.includes(fB);
    for (const to of PTS){
      if (from === to) continue;
      const tB = baseOf(to);
      if (fB === tB) continue;
      sel = { from, to };
      try { render(); } catch (e) { continue; }
      const codes = shownCodes();
      if (!codes.length) continue;
      const txt = box.innerText.replace(/\s+/g, ' ');

      /* Published for exactly this pair — given, not worked out. A row written against
         the bare station does not count when the driver picked a platform: "QNS → ALT"
         never says which face it leaves from, and that is the whole question. */
      const direct = D.tms.some(e =>
        tokMatch(e.f, from) && tokMatch(e.t, to) && (!fs || sufOf(e.f) === fs));

      /* There was a third check here — "the code's origin names another part of this
         station, so the driver is not standing there". It was wrong. A terminus is
         worked as arrive on one face, sit in the siding, leave from the other: Bury to
         Piccadilly is BRY … PIC(OB) then PIC(SS), and Piccadilly to Bury is PIC(SS)
         then PIC(IB) … BRY. So a code written from PIC(SS) is the whole journey, and a
         driver on PIC(IB) is one step into it — borrowing it is right, not wrong.
         Removed rather than patched: the same reasoning would apply at every terminus,
         and the routes have to be defined before it can be checked at all. */

      if ((fs === 'IB' || fs === 'OB') && !direct){
        const ok = originFaces(fB, tB);
        if (ok.size && !ok.has(fs)){
          bad.push({ kind: 'origin-face', from, to, faces: [...ok].join('/'),
                     codes: codes.slice(0, 2),
                     flagged: txt.includes('cannot be reached') || txt.includes('turnback') });
        }
      }

      if (isDepot){
        const foreign = codes.filter(c => legOrigin(c.leg) !== fB);
        if (foreign.length === codes.length){
          bad.push({ kind: 'depot-exit', from, to, codes: foreign.slice(0, 2),
                     flagged: false });
        }
      }
    }
  }
  return { points: PTS.length, bad };
}
"""


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(APP.as_uri())
        page.wait_for_function("typeof render === 'function'")
        page.evaluate("() => { const v = document.getElementById('view-code'); if (v) v.hidden = false; }")
        res = page.evaluate(SCRIPT)
        browser.close()

    bad = res["bad"]
    by = {}
    for b in bad:
        by.setdefault(b["kind"], []).append(b)

    print(f"points        : {res['points']}")
    print(f"VIOLATIONS    : {len(bad)}")
    for kind, rows in sorted(by.items()):
        print(f"\n=== {kind} — {len(rows)}")
        for b in rows[:400]:
            c = "; ".join(f"LN {x['ln']} RC {x['rc']} ({x['leg']})" for x in b["codes"])
            extra = f" expects {b['faces']}" if b.get("faces") else ""
            print(f"  {b['from']:>10} → {b['to']:<12}{extra}  ⇒  {c}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
