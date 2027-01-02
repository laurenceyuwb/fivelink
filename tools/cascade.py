"""Fill a driver's Cascade timesheet week from FiveLink's own published data (phase one: the owner).

  ~/Projects/LBCScheduler/venv/bin/python tools/cascade.py 2027-01-04            # show the week, compare
  ... --dry-run                        # also log in and fill the form, never press Save
  ... --save                           # create the record and save it, Completed = NO
  ... --ot 2027-01-07 --ot 2027-01-09  # overtime days
  ... --stored                         # log in with what the driver saved in the app's profile

The sums and the browser steps are LBCScheduler's main.py, imported, not copied: only where the week's
duties come from differs. A record that already exists is saved again only if every box already agrees; otherwise it is left alone.
"""
import argparse, base64, datetime as dt, json, os, pathlib, re, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / 'tools'), str(ROOT.parent / 'LBCScheduler')]
import main as lbc                      # noqa: E402  LBCScheduler
import publish_admin as admin           # noqa: E402

OFF = {'RD', 'ARD', 'AL', 'SL'}


def card(data, date, duty):
    """The same choice as card() in roster.js: (sign on, sign off, paid)."""
    m = re.fullmatch(r'(TD|QR)(\d{4})', duty)
    if not m:
        return None
    board = int(m[2][0])
    special = data['special'].get(f'{date}|{m[1]}{m[2][1:]}')
    if special and (board >= 5 or special[0]):
        return special[2:5]
    if board >= 5:
        return None
    cards = [b['cards'] for b in data['base'] if b['from'] <= date]
    row = cards[-1].get(duty) if cards else None
    return row[:3] if row else None


def week_rows(data, who, monday, ot):
    """The week as rows shaped like My Roster's, from the day before (a late duty can run into a holiday)."""
    k = [p['id'] for p in data['people']].index(who)
    rows = []
    for n in range(-1, 7):
        date = str(monday + dt.timedelta(days=n))
        day = data['days'].get(date)
        code = (day[k] if day else '').strip().upper()
        if not day and n >= 0:
            raise SystemExit(f'No roster for {date} yet.')
        times = None
        spare = re.fullmatch(r'(SP|SB)\d*_(\d\d)(\d\d)>(\d\d)(\d\d)', code)
        if spare:
            on, off = f'{spare[2]}:{spare[3]}', f'{spare[4]}:{spare[5]}'
            paid = (lbc._to_mins(off) - lbc._to_mins(on)) % 1440 - 30
            times = (on, off, f'{paid // 60}:{paid % 60:02d}')
        elif code and code not in OFF:
            times = card(data, date, code)
            if not times and n >= 0:
                raise SystemExit(f'{date} {code}: no times for this duty, so nothing is filled.')
        on, off, paid = times or ('', '', '')
        rows.append({'Date': date, 'Duty': code, 'Sign\nOn': on, 'Sign\nOff': off, 'Paid\nTime': paid,
                     'OT': 'Y' if date in ot else ''})
    return rows


def stored_login(who):
    """What the driver typed into the app, opened with the private key that never leaves this server."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    held = admin.call('cascade').get('logins', {}).get(who)
    if not held:
        raise SystemExit('No Cascade login saved in the app yet.')
    key = serialization.load_pem_private_key((ROOT / '.cascade_key.pem').read_bytes(), None)
    oaep = padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None)
    return json.loads(key.decrypt(base64.b64decode(held['box']), oaep))


def show(week):
    for name, d in week.items():
        print(f'  {name:<9}', '—' if d is None else f"{d['duty']:<7} {d['sign_on']}-{d['sign_off']}"
              f"  enh {d['enhancement']:.2f}  OT1.5 {d['ot_hours']:.2f}  BH {d['bh_hours']:.2f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('monday', type=dt.date.fromisoformat)
    ap.add_argument('--ot', action='append', default=[])
    how = ap.add_mutually_exclusive_group()
    how.add_argument('--dry-run', action='store_true')
    how.add_argument('--save', action='store_true')
    ap.add_argument('--stored', action='store_true')
    a = ap.parse_args()
    if a.monday.weekday():
        raise SystemExit('The date must be a Monday.')
    data = admin.branch_files('data')[0]
    who = admin.CONF['me']
    monday = dt.datetime.combine(a.monday, dt.time())

    theirs = lbc.get_week_data(monday)                        # from My Roster, before the source is swapped
    rows = week_rows(data, who, a.monday, set(a.ot))
    lbc.fetch_sheet_rows = lambda: rows
    week = lbc.get_week_data(monday)
    print(f'Week of {a.monday:%d/%m/%Y} for {who}, from FiveLink:')
    show(week)
    same = lbc.week_fingerprint(week) == lbc.week_fingerprint(theirs)
    print('Same as LBCScheduler would file: ' + ('yes' if same else 'NO'))
    if not same:
        show(theirs)
    if not (a.dry_run or a.save):
        return
    if a.save and not same:
        raise SystemExit('Not saved: it differs from what LBCScheduler would file.')

    out = pathlib.Path(tempfile.mkdtemp(prefix='cascade-'))  # screenshots: never into LBCScheduler's folder
    (out / 'screenshots').mkdir()
    os.chdir(out)
    make = lbc.make_driver

    def tall():
        driver = make()
        driver.set_window_size(1280, 2600)                   # the whole form in one picture
        return driver
    lbc.make_driver = tall

    week_str = a.monday.strftime('%d/%m/%Y')
    if a.stored:
        login = stored_login(who)
        lbc.CASCADE_USERNAME, lbc.CASCADE_PASSWORD = login['u'], login['p']
        print('Using the login saved in the app.')
    driver = lbc.make_driver()                                # read what is there first; never save over it
    try:
        wait = lbc.WebDriverWait(driver, 25)
        lbc.cascade_login(driver, wait)
        lbc.navigate_to_timesheet_list(driver, wait)
        if lbc.find_week_record(driver, wait, week_str)[0]:
            bad = lbc.read_back(driver, wait, week_str, week)
            print('A record is already there: ' + ('it agrees with FiveLink in every box.' if not bad else
                  'it differs:\n  ' + '\n  '.join(bad)))
            if a.save and bad:
                return print('Left alone.')
    finally:
        driver.quit()
    found, _, bad = lbc._submit_once(monday, week, week_str, dry_run=a.dry_run,
                                     edit_only=not any(week.values()))
    print('Record ' + ('was there already' if found else 'was new') + (', NOT saved (dry run)' if a.dry_run else ', saved'))
    if bad:
        print('Read back differs:\n  ' + '\n  '.join(bad))
    print('Screenshots:', out / 'screenshots')


if __name__ == '__main__':
    main()
