"""Fill Cascade by itself for whoever saved a login in the app (the owner only for now). Cron, every 5 minutes.

It signs in to Cascade only when there is something to file: a login just saved (this week), a week whose
duties changed since last looked at (this week and last), or Monday, the start of the week (this week, once). Otherwise it only
compares, on this server. A submitted week is never touched, and a record is written over only if it still
holds what was filed here; anything else in it was typed by hand. Completed is never set.

  ~/Projects/LBCScheduler/venv/bin/python tools/cascade_auto.py [--dry-run]
--dry-run says what it would do: no Cascade, nothing remembered, no note to the app.
"""
import argparse, datetime as dt, json, os, tempfile, traceback

import cascade
from cascade import ROOT, admin, lbc

STATE = ROOT / '.cascade_state.json'
SHEET = lbc.fetch_sheet_rows            # My Roster, kept before the source is swapped
TRIES, WAIT = 2, dt.timedelta(minutes=30)   # a wrong password must not be hammered


def weeks_of(today):
    this = today - dt.timedelta(days=today.weekday())
    return this, [this - dt.timedelta(days=7), this]


def build(data, who, monday):
    """(week as FiveLink has it, whether My Roster agrees). OT ticks are only in My Roster (owner)."""
    mine = SHEET()
    ot = {str(d.date()) for r in mine if r.get('OT', '').strip().upper() in ('Y', 'YES')
          for d in [lbc.parse_sheet_date(r.get('Date', ''))] if d}
    at = dt.datetime.combine(monday, dt.time())
    lbc.fetch_sheet_rows = lambda: mine
    theirs = lbc.get_week_data(at)
    rows = cascade.week_rows(data, who, monday, ot)
    lbc.fetch_sheet_rows = lambda: rows
    week = lbc.get_week_data(at)
    return week, lbc.week_fingerprint(week) == lbc.week_fingerprint(theirs)


def file_week(monday, week, last, login):
    """One sign-in: look, then create, write over our own, or leave alone. Returns (status, text)."""
    lbc.CASCADE_USERNAME, lbc.CASCADE_PASSWORD = login['u'], login['p']
    week_str = monday.strftime('%d/%m/%Y')
    at = dt.datetime.combine(monday, dt.time())
    here = os.getcwd()
    out = tempfile.mkdtemp(prefix='cascade-')
    os.mkdir(os.path.join(out, 'screenshots'))
    os.chdir(out)
    driver = lbc.make_driver()
    try:
        wait = lbc.WebDriverWait(driver, 25)
        lbc.cascade_login(driver, wait)
        lbc.navigate_to_timesheet_list(driver, wait)
        found, key = lbc.find_week_record(driver, wait, week_str)
        if found:
            if not key:
                raise RuntimeError('record found but not openable')
            lbc.navigate_to_edit(driver, wait, key)
            if lbc.read_form(driver, ['CTRL_timesheetcompletedud'])['CTRL_timesheetcompletedud'] == '1':
                return 'left', 'submitted – left alone'
            exp, _ = lbc.expected_fields(week)
            notes = driver.find_element(lbc.By.ID, 'CTRL_anyadditionalcommentsud').get_attribute('value') or ''
            if not lbc.compare_form(week, lbc.read_form(driver, exp), notes):
                return 'filed', 'already matches'
            if not last:
                return 'left', 'not overwritten – it holds entries FiveLink did not make'
            try:
                lbc.guard_manual(driver, last)
            except lbc.ManualEdit:
                return 'left', 'not overwritten – changed by hand in Cascade'
        elif not any(week.values()):
            return 'none', 'rest week, nothing to file'
        else:
            lbc.navigate_to_add(driver, wait)
        lbc.fill_and_submit(driver, wait, at, week, is_edit=found, dry_run=False)
        bad = lbc.read_back(driver, wait, week_str, week)
        if bad:
            raise RuntimeError('read back differs: ' + '; '.join(bad))
        return 'filed', 'filled and saved, not submitted'
    finally:
        driver.quit()
        os.chdir(here)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    now = dt.datetime.now()
    if dt.time(2, 50) <= now.time() < dt.time(3, 45):      # LBCScheduler files then
        return
    who = admin.CONF['me']
    held = admin.call('cascade').get('logins', {}).get(who)
    if not held:
        return
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    weeks = state.setdefault('weeks', {})
    data = admin.branch_files('data')[0]
    today = (now - dt.timedelta(hours=3)).date()            # a duty's day ends at 03:00
    this, mondays = weeks_of(today)

    def stamp():
        return f'{now:%-d %b %H:%M}'

    def note(text):
        print(stamp(), text)
        if not a.dry_run:
            try:
                out = admin.call('cascade_note', who=who, note=f'{stamp()} · {text}')
                if out.get('error'):
                    print(stamp(), 'note not kept:', out['error'])
            except Exception as e:
                print(stamp(), 'note not kept:', e)

    if state.get('login') != held['at']:                    # a new login: file this week, forget old failures
        state['login'] = held['at']
        for wk in weeks.values():
            wk.pop('fail', None)
        weeks.setdefault(str(this), {})['due'] = 'login saved'

    for monday in mondays:
        name = f'week {monday:%-d %b}'
        wk = weeks.setdefault(str(monday), {})
        try:
            week, agree = build(data, who, monday)
        except (SystemExit, ValueError) as e:              # no roster, no card, OT with no paid time
            if wk.get('stuck') != str(e):
                wk['stuck'] = str(e)
                note(f'{name}: not filled – {e}')
            continue
        wk.pop('stuck', None)
        now_fp = lbc.week_fingerprint(week)
        if 'seen' in wk and wk['seen'] != now_fp:
            wk['due'] = 'duties changed'
        elif monday == this and today.weekday() == 0 and not wk.get('weekly'):
            wk.setdefault('due', 'new week')
        wk['seen'] = now_fp
        why = wk.get('due')
        if not why:
            continue
        if not agree:                                      # the app's data is a few minutes behind the sheet
            print(stamp(), f'{name}: waiting, FiveLink and My Roster differ')
            continue
        fail = wk.get('fail', {})
        if fail.get('fp') == now_fp and (fail['n'] >= TRIES or now - dt.datetime.fromisoformat(fail['at']) < WAIT):
            continue
        if a.dry_run:
            print(stamp(), f'{name}: would file ({why})')
            cascade.show(week)
            continue
        print(stamp(), f'{name}: filing ({why})')
        try:
            status, text = file_week(monday, week, wk.get('filed'), cascade.stored_login(who))
        except Exception:
            traceback.print_exc()
            n = fail['n'] + 1 if fail.get('fp') == now_fp else 1
            wk['fail'] = {'fp': now_fp, 'n': n, 'at': now.isoformat()}
            if n >= TRIES:
                wk.pop('due')
            note(f'{name}: failed ({"will try again in 30 minutes" if n < TRIES else "gave up"})')
            continue
        wk.pop('fail', None)
        wk.pop('due')
        if today.weekday() == 0 and monday == this:
            wk['weekly'] = True
        if status == 'filed':
            fields, lines = lbc.expected_fields(week)
            wk['filed'] = {'fields': fields, 'lines': sorted(lines)}
        note(f'{name}: {text}')

    if not a.dry_run:
        for k in sorted(weeks)[:-12]:
            weeks.pop(k)
        STATE.write_text(json.dumps(state, indent=1))


if __name__ == '__main__':
    main()
