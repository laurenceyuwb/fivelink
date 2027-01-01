#!/usr/bin/env python3
"""Where each part of a duty starts and ends, from the duty card PDF. No tokens, no network
unless --gsheet; run it again on every new PDF.

    PY=~/Projects/LBCScheduler/venv/bin/python
    $PY tools/card_locations.py "All Day baseline since 20260914.pdf"            # -> card_output/<name>.xlsx
    $PY tools/card_locations.py "<pdf>" --gsheet --set-name "Roster since 20260914"   # also tab "Card Locations"

The workbook keeps duty_card_parser.py's two sheets (roster, Set-Duty) and adds a third: the roster sheet again with the places after "Second Half Finish".
Station codes come from data/Station.csv; IB / OB is the card's own I/B / O/B.
Needs duty_card_parser.py (LBCScheduler, or beside this file) and poppler's pdftotext.
"""
import argparse, csv, json, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True                      # leave LBCScheduler's folder as it is
sys.path[:0] = [str(Path(__file__).resolve().parent), str(ROOT.parent / 'LBCScheduler')]
import duty_card_parser as P

TAB = 'Card Locations'
# (heading, key); every place sits beside its time so a row can be checked against the card
PARTS = [('1H Start', 'start'), ('1H Take Over', 'take'), ('1H Finish', 'end1'), ('MB Finish', 'mbend'),
         ('2H Start', 'start2'), ('2H Hand Over', 'hand'), ('2H Finish', 'end2')]
HEAD = ['Card Set', 'Days', 'Commencing', 'Schedule', 'Duty', 'Sign On At']
for label, _ in PARTS:
    HEAD += [label + ' Time', label + ' At']
HEAD += ['Check']

# names the cards print that differ from the Station tab
ALIAS = {'piccadilly': 'PIC', 'piccadillystation': 'PIC', 'sheffieldstreetturnback': 'PIC(SS)',
         'stpeterssquare': 'SPS', 'stwerburghsroad': 'SWR', 'mediacityuk': 'MEC', 'wythenshawetowncentre': 'WYC',
         'rochdaletowncentre': 'RTC', 'velopark': 'VEL', 'crumpsallbay': 'CRP', 'veloparkturnback': 'VEL',
         'queensroad': 'QNS', 'queensroaddepot': 'QRD', 'trafforddepot': 'TRD', 'oldtrafford': 'OLD',
         'piccadillygardens': 'PCG', 'etihadcampus': 'SPC', 'traffordcentre': 'TRC', 'newtonheathandmoston': 'NHM'}
norm = lambda s: re.sub(r'[^a-z]', '', s.lower().replace('&', 'and'))


def station_codes():
    codes = {}
    with open(ROOT / 'data' / 'Station.csv', encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            codes[norm(row['Station Name'])] = row['Station Code'].strip()
    codes.update(ALIAS)
    return codes


def place(text, codes, unknown):
    """'Victoria O/B 0823' -> 'VIC OB'; a depot gate counts as the depot."""
    name = re.sub(r'\s*\d{4}$', '', (text or '').strip())
    if not name:
        return ''
    way = re.search(r'\s+([IO])/B$', name)
    if way:
        name = name[:way.start()]
    extra = re.search(r'\s+(CP)$', name)
    if extra:
        name = name[:extra.start()]
    low = name.lower()
    if 'gate' in low and ('trafford' in low or 'queens road' in low):
        code = 'TRD' if 'trafford' in low else 'QRD'
    elif low.startswith('queens road depot') or low.startswith('trafford depot'):
        code = 'QRD' if low.startswith('queens') else 'TRD'
    else:
        code = codes.get(norm(name))
    if not code:
        unknown.add(name)
        code = name
    return code + (f' {way.group(1)}B' if way else '') + (' CP' if extra else '')


def hhmm(digits):
    return f'{digits[:2]}:{digits[2:]}'


def locate(pages, geo, row, codes, unknown):
    """The places of one card. `row` is duty_card_parser's summary of the same card."""
    L = P.card_lines(pages, geo)
    n = len(L)
    text = lambda i: L[i]['text']
    idx = lambda pred, a=0: next((i for i in range(a, n) if pred(L[i])), -1)
    at_line = lambda i: text(i + 1)[3:] if i + 1 < n and text(i + 1).lower().startswith('at ') else ''
    out = {k: ('', '') for _, k in PARTS}

    def stop(key, i):
        if i >= 0:
            out[key] = (L[i]['time'], place(text(i), codes, unknown))

    def relieving(key, i):                          # "Relieve Duty X at 0908" / "at Victoria O/B"
        m = P.RE_AT_TIME.search(text(i))
        out[key] = (hhmm(m.group(1)) if m else '', place(at_line(i), codes, unknown))

    timed = [i for i in range(n) if L[i]['time']]
    brk = idx(lambda l: 'MEAL BREAK' in l['text'])
    first_end = brk if brk >= 0 else n
    stop('start', timed[0] if timed else -1)

    # take-over point of the first half: the relief if you rode out to it, else where you start
    rel = idx(lambda l: P.RE_RELIEVE.match(l['text']))
    ride = idx(lambda l: 'Travel Passenger between' in l['text'])
    if 0 <= rel < first_end and (not timed or rel < timed[0] or 0 <= ride < rel):
        relieving('take', rel)
    else:
        out['take'] = out['start']

    if row['First Half Finish']:
        same = [i for i in timed if i < first_end and L[i]['time'] == row['First Half Finish']]
        stop('end1', same[-1] if same else -1)
        if not same:
            out['end1'] = (row['First Half Finish'], '')

    # last stop driven to: the ride back to the depot at the very end doesn't count
    limit = n
    for i in range(n):
        if 'Travel Passenger between' in text(i) and not any(
                'Set No.' in text(j) or 'LN - RC' in text(j) for j in range(i + 1, n)):
            limit = i
    driven = [i for i in timed if i < limit]

    if brk >= 0 and row['Second Half Start']:
        rel2 = idx(lambda l: P.RE_RELIEVE.match(l['text']), brk)
        if rel2 >= 0:
            relieving('start2', rel2)
        else:
            stop('start2', P._first_driven_after(L, brk))
        # the break is over where you next are: the start of a ride to the take-over, else the take-over
        ride2 = idx(lambda l: 'Travel Passenger between' in l['text'], brk)
        if 0 <= ride2 and (rel2 < 0 or ride2 < rel2):
            stop('mbend', idx(lambda l: bool(l['time']), ride2))
        else:
            out['mbend'] = out['start2']
        stop('hand', driven[-1] if driven else -1)
        stop('end2', timed[-1] if timed else -1)
    else:
        stop('hand', driven[-1] if driven else -1)
        out['end2'] = (timed and L[timed[-1]]['time'] or '', place(text(timed[-1]), codes, unknown) if timed else '')

    # transparent: say where a time here differs from the summary row, or a place is missing
    bad = []
    for key, col in (('start', 'First Half Start'), ('start2', 'Second Half Start'), ('end2', 'Second Half Finish')):
        if row[col] and out[key][0] != row[col]:
            bad.append(f'{key} time {out[key][0] or "-"} / summary {row[col]}')
    bad += [f'{label}: no place' for label, key in PARTS if out[key][0] and not out[key][1]]
    return out, '; '.join(bad)


def legs(pages, geo, codes, unknown):
    """The whole day of one card in order, exactly as printed:
      ["ride", time, place, time, place]      travelling as a passenger
      ["drive", set, time, place, time, place, relieve, relieved by, out gate, in gate]
      ["break"]                               the meal break
    "out gate" is filled when the tram is taken out of a depot, "in gate" when it is parked."""
    L = P.card_lines(pages, geo)
    out, seg, relief, ride = [], None, None, None

    def close():
        nonlocal seg
        if seg and seg['stops']:
            stops = seg['stops']                       # (time, printed name)
            kinds = [P._depot_of(name)[0] for _, name in stops]
            gate = lambda i: f"{re.sub(r'^(Queens Road Depot|Trafford) ', '', stops[i][1])} {stops[i][0]}"
            out_gate = gate(1) if kinds[:2] == ['depot', 'gate'] else ''
            in_gate = gate(-2) if kinds[-2:] == ['gate', 'depot'] else ''
            who, t1, p1 = seg['relief'] or ('', stops[0][0], place(stops[0][1], codes, unknown))
            out.append(['drive', seg['set'], t1, p1, stops[-1][0], place(stops[-1][1], codes, unknown),
                        who, seg['by'], out_gate, in_gate])
        seg = None

    for i, line in enumerate(L):
        text, time = line['text'], line['time']
        if 'Travel Passenger between' in text:
            close()
            ride = []
        elif P.RE_RELIEVE.match(text):
            close()
            who = P.RE_DUTY.search(text)
            m = P.RE_AT_TIME.search(text)
            nxt = L[i + 1]['text'] if i + 1 < len(L) else ''
            relief = (who.group(0) if who else '', hhmm(m.group(1)) if m else '',
                      place(nxt[3:], codes, unknown) if nxt.lower().startswith('at ') else '')
        elif P.RE_SET.search(text):
            close()
            seg = {'set': P.RE_SET.search(text).group(1), 'relief': relief, 'stops': [], 'by': ''}
            relief = None
        elif 'MEAL BREAK' in text:
            close()
            out.append(['break'])
        elif text.startswith('LN - RC') and seg is None and ride is None:
            seg = {'set': '', 'relief': relief, 'stops': [], 'by': ''}   # same set again: no "Set No." line
            relief = None
        elif seg and not seg['set'] and re.search(r' - \d+[A-Z][A-Za-z]$', text):
            seg['set'] = re.search(r'(\d+)[A-Z][A-Za-z]$', text).group(1)
        elif seg and ('Relieved by' in text or re.match(r'\(Duty ', text)):
            who = P.RE_DUTY.search(text)
            seg['by'] = who.group(0) if who else ''
        elif time:
            name = re.sub(r'\s*\d{4}$', '', text).strip()
            if ride is not None:
                ride.append((time, place(name, codes, unknown)))
                if len(ride) == 2:
                    out.append(['ride', *ride[0], *ride[1]])
                    ride = None
            elif seg and (not seg['stops'] or seg['stops'][-1] != (time, name)):
                seg['stops'].append((time, name))
    close()
    return out


def read_cards(pdf):
    geo = P.detect_geometry(pdf)
    cards = {}
    for words in P.pages_words(pdf):
        m = P.RE_DUTY.search(P.header_text(words, geo))
        if m:
            cards.setdefault(m.group(0), []).append(words)
    return geo, cards


def extract(pdf, set_name):
    geo, cards = read_cards(pdf)
    codes, unknown, rows, summary = station_codes(), set(), [], []
    for duty in sorted(cards):
        values = P.parse_card(cards[duty], geo)
        summary.append(values)
        head = P.header_text(cards[duty][0], geo)
        grab = lambda rx: (re.search(rx, head) or [None, ''])[1].strip()
        out, check = locate(cards[duty], geo, dict(zip(P.HEADERS, values)), codes, unknown)
        depot = 'TRD' if 'TRAFFORD DEPOT' in head else 'QRD' if 'QUEENS ROAD' in head else ''
        row = [set_name, grab(r'Days:\s*([A-Z]+)'), grab(r'Commencing:\s*([\d-]+)'),
               grab(r'Schedule:\s*(.*?)(?:\s+Duty:|\s+Sign ON:|$)'), duty, depot]
        for _, key in PARTS:
            row += list(out[key])
        rows.append(row + [check])
    return rows, summary, unknown


# the columns the third sheet puts after "Second Half Finish" (times already there aren't repeated)
EXTRA = ['Sign On At', '1H Start At', '1H Take Over Time', '1H Take Over At', '1H Finish At', 'MB Finish Time',
         'MB Finish At', '2H Start At', '2H Hand Over Time', '2H Hand Over At', '2H Finish At']


def workbook(path, set_name, summary, rows):
    """Sheets 1 and 2 as duty_card_parser writes them; sheet 3 is sheet 1 with the places after
    "Second Half Finish", ready to paste over the live baseline tab."""
    P.export_to_excel(summary, str(path), set_name)
    import openpyxl
    from openpyxl.styles import Font
    wb = openpyxl.load_workbook(path)
    first = [list(r) for r in wb.worksheets[0].values]
    cut = first[0].index('Second Half Finish') + 1
    places = {r[HEAD.index('Duty')]: [r[HEAD.index(h)] for h in EXTRA] for r in rows}
    ws = wb.create_sheet((set_name[:24] + ' places'))
    ws.append(first[0][:cut] + EXTRA + first[0][cut:])
    for r in first[1:]:
        ws.append(r[:cut] + places[r[0]] + r[cut:])
    ws.freeze_panes = 'B2'
    for cell in ws[1]:
        cell.font = Font(bold=True)
        ws.column_dimensions[cell.column_letter].width = max(9, len(cell.value) + 2)
    wb.save(path)


def to_sheet(set_name, rows):
    """One tab for every card set: this set's rows are replaced, the others stay."""
    import gspread
    conf = json.loads((ROOT / '.roster.conf').read_text())
    creds = ROOT.parent / 'LBCScheduler' / 'service_account.json'
    sh = gspread.service_account(filename=str(creds)).open_by_key(conf['card_sheet'])
    try:
        ws = sh.worksheet(TAB)
        old = ws.get_all_values()
        if old and old[0] != HEAD:
            sys.exit(f'Tab "{TAB}" has different headings – not touched.')
    except gspread.WorksheetNotFound:
        ws = sh.add_worksheet(title=TAB, rows=len(rows) + 10, cols=len(HEAD))
        old = []
    values = [HEAD] + [r for r in old[1:] if r and r[0] != set_name] + rows
    if ws.row_count < len(values):
        ws.add_rows(len(values) - ws.row_count)
    ws.update(values, 'A1', value_input_option='RAW')
    if len(old) > len(values):
        ws.batch_clear([f'A{len(values) + 1}:ZZ{len(old)}'])
    ws.freeze(rows=1, cols=5)
    return sh.url


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('pdf', nargs='+')
    ap.add_argument('--set-name', help='name of this card set (default: the file name); one PDF only')
    ap.add_argument('--out', default=str(ROOT / 'card_output'))
    ap.add_argument('--gsheet', action='store_true', help=f'also write the tab "{TAB}" of the roster sheet')
    a = ap.parse_args()
    if a.set_name and len(a.pdf) > 1:
        ap.error('--set-name goes with one PDF')
    os.makedirs(a.out, exist_ok=True)
    for pdf in a.pdf:
        name = a.set_name or Path(pdf).stem
        rows, summary, unknown = extract(pdf, name)
        if not rows:
            print(f'{pdf}: no duty cards found')
            continue
        path = Path(a.out) / (Path(pdf).stem + '.xlsx')
        workbook(path, name[:31], summary, rows)
        checks = [r for r in rows if r[-1]]
        print(f'{name}: {len(rows)} cards, {len(checks)} to check -> {path}')
        for r in checks[:8]:
            print(f'    {r[4]}: {r[-1]}')
        if unknown:
            print('    station names not in the Station list:', ', '.join(sorted(unknown)))
        if a.gsheet:
            print('    sheet tab updated:', to_sheet(name, rows))


if __name__ == '__main__':
    main()
