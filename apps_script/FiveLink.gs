/* FiveLink web app: logs drivers in and is the only thing that writes the sheets. It must be
   deployed by WRITER (Execute as "Me", Who has access "Anyone") and refuses to write as anyone
   else. Run setup() once. The filled-in copy holds secrets: never commit it. */
const WRITER = '__WRITER__';          // the only account that may write
const NOTIFY = '__NOTIFY__';          // told when the guard puts a manual duty back
const SECRET = '__SECRET__';          // signs login tokens
const DATA_KEY = '__DATA_KEY__';      // opens the app's encrypted data
const ADMIN_KEY = '__ADMIN__';        // lets the server set the passwords (tools/set_logins.py)
const DRIVERS = __DRIVERS__;
const FIRST = __FIRST__;              // fingerprints of the starting passwords
/* DRIVERS are the first seven; anyone added on the "Lines" tab of FiveLink Data joins them. */
const drivers_ = () => {
  const more = JSON.parse(PropertiesService.getScriptProperties().getProperty('drivers') || '[]');
  return DRIVERS.concat(more.filter(d => DRIVERS.indexOf(d) < 0));
};
const MIN_PASSWORD = 6;
const MY_SHEET = '__MY_SHEET__';      // tab "My Roster"
const TEAM_SHEET = '__TEAM_SHEET__';  // tabs "Roster Duty" and "Manual"
const OWNER = 'LY';                   // also has My Roster, and the OT tick
const AUTO = 'muse';                  // on "Manual": the automatic update may change this duty
const OT_DAYS = 7, GUARD_DAYS = 30, MAX_WRONG = 10, LOCK_MINUTES = 10;
const SYNC_DAYS = 14;                 // team sheet -> My Roster: only this many days ahead
const SYNC_MAX = 7;                   // ... and more days than this at once looks like a misread
const NORMAL = /^(RD|ARD|AL|SL|OS|SP|E|L|M|D)$|^(TD|QR)\d{4}$|^(SP|SB)\d*_\d{4}[>\-]\d{4}$|^(TD|QR)_?[A-Z]{3,8}$/;

function doGet(e) {
  const q = (e && e.parameter) || {};
  if (q.cal) return calendar_(String(q.cal), String(q.key || ''));
  return ContentService.createTextOutput('FiveLink is running.');
}

function doPost(e) {
  let out;
  try {
    const q = JSON.parse(e.postData.contents);
    if (q.op === 'names') out = {names: drivers_()};
    else if (q.op === 'login') out = locked_(() => login_(q));
    else if (q.op === 'setLogins') out = locked_(() => setLogins_(q));
    else if (q.op === 'admin') out = admin_(q);
    else if (!logins_()[q.who] || q.token !== token_(q.who)) out = {error: 'Please log in again.', login: true};
    else if (q.op === 'seen') out = locked_(() => seen_(q));
    else if (q.op === 'live') out = live_(q);
    else if (q.op === 'password') out = locked_(() => password_(q));
    else if (q.op === 'day') out = day_(q);
    else if (q.op === 'calendar') out = gcalStatus_(q);
    else if (q.op === 'calendarJoin') out = locked_(() => listed_(gcalJoin_(q)));
    else if (q.op === 'calendarLeave') out = locked_(() => listed_(gcalLeave_(q)));
    else if (q.op === 'calendarOptions') out = locked_(() => gcalOptions_(q));
    else if (q.op === 'save') out = locked_(() => save_(q));
    else if (q.op === 'range') out = range_(q);
    else if (q.op === 'saveMany') out = locked_(() => ({results: apply_(q.who, (q.items || []).slice(0, 400))}));
    else out = {error: 'Unknown request.'};
  } catch (err) { out = {error: String(err.message || err)}; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* The "Users" tab shows the address at once; the 15-minute run would anyway. */
function listed_(out) {
  try { users_(dataSheet_()); } catch (err) { console.warn('Users tab: ' + err.message); }
  return out;
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function assertWriter_() {
  if (Session.getEffectiveUser().getEmail().toLowerCase() !== WRITER)
    throw new Error('Nothing written: this script must be run by ' + WRITER + '.');
}

/* ---------- Live arrivals: a test, for the owner only ----------
   TfGM issues no new API keys, so one stop's public departures page is read when somebody is
   looking at it, and kept 30 seconds. If TfGM refuses, we say so and stop: no working round it. */
const LIVE_PAGE = 'https://tfgm.com/travel-updates/live-departures/tram/';
function live_(q) {
  if (q.who !== OWNER) return {error: 'Not allowed.'};
  const stop = String(q.stop || '');
  if (!/^[a-z0-9-]{2,60}-tram$/.test(stop)) return {error: 'Unknown stop.'};
  const cache = CacheService.getScriptCache(), kept = cache.get('live_' + stop);
  if (kept) return JSON.parse(kept);
  const r = UrlFetchApp.fetch(LIVE_PAGE + stop, {muteHttpExceptions: true});
  const code = r.getResponseCode();
  const out = code === 200 ? departures_(r.getContentText('UTF-8'))
    : {error: code === 403 ? 'TfGM refused the request.' : 'TfGM answered ' + code + '.'};
  if (!out.error) out.read = new Date().toISOString();
  cache.put('live_' + stop, JSON.stringify(out), 30);
  return out;
}
function departures_(html) {
  const at = html.indexOf('aria-label="live departures"');
  if (at < 0) return {error: 'The TfGM page has changed, so it cannot be read.'};
  const text = s => s.replace(/<[^>]+>/g, '').replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&').trim();
  const rows = html.slice(at, html.indexOf('</section>', at)).split('data-testid="departure-row"').slice(1).map(row => {
    const to = /<h3[^>]*>([\s\S]*?)<\/h3>/.exec(row), p = row.match(/<p[^>]*>[\s\S]*?<\/p>/g) || [];
    return to && p.length ? {to: text(to[1]), tram: p.length > 1 ? text(p[0]) : '', due: text(p[p.length - 1])} : null;
  }).filter(Boolean);
  return {rows: rows};
}

/* ---------- login ---------- */
/* No password is written in this code, only a keyed fingerprint of each starting one. A change
   (by the driver in the app, or a reset from the server) is kept in the script's properties and
   wins, so it needs no new deployment. */
function hmac_(text) { return Utilities.base64Encode(Utilities.computeHmacSha256Signature(text, SECRET)); }
function stored_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('logins') || '{}'); }
function logins_() { return Object.assign({}, FIRST, stored_()); }
function token_(who) { return hmac_('token|' + who + '|' + logins_()[who]); }
function setLogins_(q) {
  if (q.key !== ADMIN_KEY) return {error: 'Not allowed.'};
  const props = PropertiesService.getScriptProperties(), map = stored_();
  const set = drivers_().filter(who => (q.logins || {})[who]);       // the others keep what they chose
  set.forEach(who => { map[who] = String(q.logins[who]); props.deleteProperty('try_' + who); });
  props.setProperty('logins', JSON.stringify(map));
  return {set: set};
}
function login_(q) {
  const who = String(q.who);
  if (drivers_().indexOf(who) < 0) return {error: 'Unknown driver.'};
  return check_(who, q.password) || {key: DATA_KEY, token: token_(who), owner: who === OWNER};
}
function password_(q) {
  const who = String(q.who), next = String(q.password || '').trim().toLowerCase();
  const wrong = check_(who, q.current);
  if (wrong) return wrong;
  if (next.length < MIN_PASSWORD) return {error: 'Use at least ' + MIN_PASSWORD + ' characters.'};
  const map = stored_();
  map[who] = hmac_(who + '|' + next);
  PropertiesService.getScriptProperties().setProperty('logins', JSON.stringify(map));
  return {token: token_(who)};              // other phones of this driver have to log in again
}
/* null when the password is right; wrong tries are counted and locked out. */
function check_(who, password) {
  const props = PropertiesService.getScriptProperties();
  const held = logins_()[who];
  if (!held) return {error: 'No password has been set for this driver yet.'};
  const s = JSON.parse(props.getProperty('try_' + who) || '{"n":0,"until":0}'), now = Date.now();
  if (s.until > now) return {error: 'Too many wrong tries. Wait ' + Math.ceil((s.until - now) / 60000) + ' minutes.'};
  if (hmac_(who + '|' + String(password || '').trim().toLowerCase()) !== held) {
    s.n += 1;
    if (s.n >= MAX_WRONG) { s.n = 0; s.until = now + LOCK_MINUTES * 60000; }
    props.setProperty('try_' + who, JSON.stringify(s));
    return {error: s.until > now ? 'Too many wrong tries. Wait ' + LOCK_MINUTES + ' minutes.' : 'Wrong password.'};
  }
  props.deleteProperty('try_' + who);
  return null;
}

/* ---------- who uses the app: one row per driver per day, on the tab "Usage" of FiveLink Data
   (of the team sheet until it has been moved) ---------- */
function seen_(q) {
  assertWriter_();
  const own = PropertiesService.getScriptProperties().getProperty('data_sheet');
  const data = own && SpreadsheetApp.openById(own);
  const ss = data && data.getSheetByName('Usage') ? data : SpreadsheetApp.openById(TEAM_SHEET), now = new Date();
  const day = Utilities.formatDate(now, 'Europe/London', 'yyyy-MM-dd');
  const time = Utilities.formatDate(now, 'Europe/London', 'HH:mm');
  let tab = ss.getSheetByName('Usage');
  if (!tab) {
    tab = ss.insertSheet('Usage', ss.getNumSheets());
    tab.getRange(1, 1, 1, 5).setValues([['Date', 'Driver', 'First', 'Last', 'Opens']]);
    tab.setFrozenRows(1);
  }
  const last = tab.getLastRow(), from = Math.max(2, last - 99);      // today's rows are at the bottom
  const rows = last >= 2 ? tab.getRange(from, 1, last - from + 1, 5).getDisplayValues() : [];
  const i = rows.findIndex(r => r[0] === day && r[1] === q.who);
  if (i < 0) tab.getRange(last + 1, 1, 1, 5).setNumberFormat('@').setValues([[day, q.who, time, time, '1']]);
  else tab.getRange(from + i, 4, 1, 2).setNumberFormat('@').setValues([[time, String(Number(rows[i][4]) + 1)]]);
  return {ok: true};
}

/* ---------- sheets ---------- */
function iso_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v).trim();
  return /^\d{4}-\d\d-\d\d$/.test(s) ? s : '';
}
function shift_(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function today_() { return Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd'); }
/* The earliest day whose duty may still change: a day closes at 03:00 the next morning. */
function open_() { return Utilities.formatDate(new Date(Date.now() - 3 * 3600000), 'Europe/London', 'yyyy-MM-dd'); }

/* A tab laid out like "Roster Duty": a header row starting "Date", one column per driver. */
function grid_(tab, tz) {
  const range = tab.getDataRange(), values = range.getValues(), shown = range.getDisplayValues();
  const head = shown.findIndex(r => r[0].trim() === 'Date');
  if (head < 0) return null;
  const cols = {};
  shown[head].forEach((h, c) => {
    const m = /^([A-Z]{2,3})\s*(\(|$)/.exec(h.trim());
    if (m) cols[m[1]] = c;
  });
  const dates = values.map((r, i) => i > head ? iso_(r[0], tz) : '');
  return {tab: tab, shown: shown, head: head, cols: cols, dates: dates};
}
/* The sheet functions see one grid of duties. After the switch it is filled from the "Log" tab. */
function team_() {
  const t = plainTeam_();
  return source_() === 'log' ? fromLog_(t) : t;
}
function plainTeam_() {
  const ss = SpreadsheetApp.openById(TEAM_SHEET), tz = ss.getSpreadsheetTimeZone();
  const t = grid_(ss.getSheetByName('Roster Duty'), tz);
  if (!t || !Object.keys(t.cols).length) throw new Error('Team sheet layout not recognised.');
  t.ss = ss; t.tz = tz;
  t.put = (i, who, duty) => t.tab.getRange(i + 1, t.cols[who] + 1).setValue(duty);
  return t;
}
function mine_() {
  const ss = SpreadsheetApp.openById(MY_SHEET), tab = ss.getSheetByName('My Roster');
  const head = tab.getRange(1, 1, 1, tab.getLastColumn()).getDisplayValues()[0].map(h => h.replace(/\s+/g, ' ').trim());
  const col = {};
  ['Date', 'Duty', 'OT'].forEach(name => {
    col[name] = head.indexOf(name) + 1;
    if (!col[name]) throw new Error('Column "' + name + '" not found in My Roster.');
  });
  const tz = ss.getSpreadsheetTimeZone();
  const dates = tab.getRange(2, col.Date, tab.getLastRow() - 1, 1).getValues().map(r => iso_(r[0], tz));
  return {tab: tab, col: col, dates: dates, row: date => { const i = dates.indexOf(date); return i < 0 ? 0 : i + 2; }};
}
const cell_ = (m, row, name) => m.tab.getRange(row, m.col[name]).getDisplayValues()[0][0].trim();

/* ---------- the "Manual" tab: who set each duty, at the same cell as "Roster Duty" ----------
   "muse" = the automatic update may change it. A driver's initials = a person set it: leave it.
   The duty that person set is remembered in the script's properties, as "v_<date>|<driver>". */
function marks_(t) { return t.log ? logMarks_(t) : tableMarks_(t); }
function tableMarks_(t) {
  const tab = t.ss.getSheetByName('Manual'), map = {};
  if (!tab || tab.getLastRow() === 0) return map;
  const g = grid_(tab, t.tz);
  if (!g) throw new Error('The "Manual" tab has lost its "Date" header row.');
  g.dates.forEach((d, i) => {
    if (!d) return;
    Object.keys(g.cols).forEach(id => {
      const v = g.shown[i][g.cols[id]].trim().toUpperCase();
      if (v && v !== AUTO.toUpperCase()) map[d + '|' + id] = drivers_().indexOf(v) >= 0 ? v : id;   // anything else: that driver
    });
  });
  return map;
}
/* Keep the tab lined up with "Roster Duty", even after rows were added or removed. It is
   written in one go and only when something differs, never cleared first. */
function writeManual_(t, map) {
  if (t.log) return writeLogMarks_(t, map);
  const tab = t.ss.getSheetByName('Manual') || t.ss.insertSheet('Manual', t.ss.getNumSheets());
  const out = t.shown.map((row, i) => {
    if (i <= t.head) return row.slice();
    const line = new Array(row.length).fill('');
    line[0] = t.dates[i];
    if (t.dates[i]) Object.keys(t.cols).forEach(id => { line[t.cols[id]] = map[t.dates[i] + '|' + id] || AUTO; });
    return line;
  });
  const rows = Math.max(out.length, tab.getLastRow()), width = Math.max(t.shown[0].length, tab.getLastColumn());
  if (tab.getMaxRows() < rows) tab.insertRowsAfter(tab.getMaxRows(), rows - tab.getMaxRows());
  if (tab.getMaxColumns() < width) tab.insertColumnsAfter(tab.getMaxColumns(), width - tab.getMaxColumns());
  const full = Array.from({length: rows}, (_, i) => Array.from({length: width}, (_, j) => String((out[i] || [])[j] || '')));
  const range = tab.getRange(1, 1, rows, width);
  if (JSON.stringify(range.getDisplayValues()) !== JSON.stringify(full)) range.setNumberFormat('@').setValues(full);
}

/* ---------- read and save one day ---------- */
/* The team sheet only ever says RD for leave, so which kind is kept here, for that driver's own
   eyes: it is sent back to them alone. My Roster keeps the owner's. */
const leave_ = who => JSON.parse(PropertiesService.getScriptProperties().getProperty('leave_' + who) || '{}');
const real_ = (kept, date, team) => team.toUpperCase() === 'RD' && kept[date] ? kept[date] : team;
function now_(who, date) {
  if (who === OWNER) {
    const m = mine_(), row = m.row(date);
    if (!row) throw new Error('No row for this date in My Roster.');
    return {duty: cell_(m, row, 'Duty'), ot: cell_(m, row, 'OT').toLowerCase() === 'y', m: m, row: row};
  }
  const t = team_(), i = t.dates.indexOf(date);
  if (i < 0 || !(who in t.cols)) throw new Error('No roster for this date in the team sheet.');
  return {duty: real_(leave_(who), date, t.shown[i][t.cols[who]].trim())};
}
function day_(q) {
  const n = now_(q.who, q.date);
  return {duty: n.duty, ot: !!n.ot};
}
/* Every day the bulk editor may change, read in one go. */
function range_(q) {
  const days = {}, today = today_(), open = open_();
  if (q.who === OWNER) {
    const m = mine_(), from = shift_(today, -OT_DAYS), n = m.dates.length;
    const duty = m.tab.getRange(2, m.col.Duty, n, 1).getDisplayValues();
    const ot = m.tab.getRange(2, m.col.OT, n, 1).getDisplayValues();
    m.dates.forEach((d, i) => {
      if (d && d >= from) days[d] = {duty: duty[i][0].trim(), ot: ot[i][0].trim().toLowerCase() === 'y'};
    });
  } else {
    const t = team_();
    if (!(q.who in t.cols)) return {error: 'No column for you in the team sheet.'};
    const kept = leave_(q.who);                 // past days only when they were leave
    t.dates.forEach((d, i) => {
      if (!d) return;
      const cell = t.shown[i][t.cols[q.who]].trim(), duty = real_(kept, d, cell);
      if (d >= open || duty !== cell) days[d] = {duty: duty, ot: false};
    });
  }
  return {days: days};
}

function save_(q) {
  const r = apply_(q.who, [q])[0];
  delete r.date;
  return r;
}
/* Check every change first, then write. A refused day does not stop the others. */
function apply_(who, items) {
  assertWriter_();
  const owner = who === OWNER, today = today_(), open = open_(), m = owner ? mine_() : null;
  let t = null, map = null;
  const kept = owner ? {} : leave_(who);
  const team = () => t || (t = team_());
  let mineDuty = null, mineOt = null;
  if (owner) {
    mineDuty = m.tab.getRange(2, m.col.Duty, m.dates.length, 1).getDisplayValues();
    mineOt = m.tab.getRange(2, m.col.OT, m.dates.length, 1).getDisplayValues();
  }
  const plan = items.map(q => {
    const date = String(q.date);
    let row = 0, i = -1, now = '', ot = false;
    if (owner) {
      row = m.row(date);
      if (!row) return {date: date, error: 'No row for this date in My Roster.'};
      now = mineDuty[row - 2][0].trim();
      ot = mineOt[row - 2][0].trim().toLowerCase() === 'y';
    } else {
      i = team().dates.indexOf(date);
      if (i < 0 || !(who in t.cols)) return {date: date, error: 'No roster for this date in the team sheet.'};
      now = real_(kept, date, t.shown[i][t.cols[who]].trim());
    }
    const duty = String(q.duty || '').trim().toUpperCase();
    const newOt = owner && typeof q.ot === 'boolean' && q.ot !== ot;
    let newDuty = duty !== now.toUpperCase();
    if (!newDuty && !newOt && owner && duty && date >= open) {      // saved as it was: repair the team sheet
      const at = team().dates.indexOf(date);
      newDuty = at >= 0 && who in t.cols && !same_(duty, t.shown[at][t.cols[who]].trim());
    }
    if (newDuty) {
      if (date < open) return {date: date, error: 'This day closed at 03:00 the next morning.'};
      const asTeam = !owner && q.was === 'RD' && public_(now) === 'RD';   // a phone that only knows RD
      if (now !== q.was && !asTeam) return {date: date, error: 'The sheet has changed since you opened it – check and save again.', stale: true, duty: now, ot: ot};
      if (!/^[A-Z0-9][A-Z0-9_<>:\-]{0,19}$/.test(duty)) return {date: date, error: 'Enter a duty, for example TD1062 or RD.'};
    }
    if (newOt && date < shift_(today, -OT_DAYS)) return {date: date, error: 'OT can only be changed within ' + OT_DAYS + ' days.'};
    return {date: date, row: row, newDuty: newDuty, newOt: newOt, duty: newDuty ? duty : now, ot: newOt ? q.ot : ot};
  });
  const duties = plan.filter(p => p.newDuty);
  if (duties.length) { team(); map = marks_(t); }       // read both before writing anything
  plan.forEach(p => {
    if (p.newOt) m.tab.getRange(p.row, m.col.OT).setValue(p.ot ? 'y' : '');
    if (p.newDuty && owner) m.tab.getRange(p.row, m.col.Duty).setValue(p.duty);
  });
  const props = PropertiesService.getScriptProperties(), cells = [];
  duties.forEach(p => {
    const i = t.dates.indexOf(p.date);
    if (i < 0 || !(who in t.cols)) { p.team = 'The team sheet has no row for this date.'; return; }
    map[p.date + '|' + who] = who;
    props.setProperty('v_' + p.date + '|' + who, public_(p.duty));
    cells.push([i, public_(p.duty)]);
    if (/^(AL|SL|ARD)$/.test(p.duty)) kept[p.date] = p.duty; else delete kept[p.date];
  });
  if (cells.length) {
    const old = shift_(today, -400);
    Object.keys(kept).forEach(d => { if (d < old) delete kept[d]; });
    if (!owner) props.setProperty('leave_' + who, JSON.stringify(kept));
    writeManual_(t, map);                               // mark first, so the other updater sees it
    cells.forEach(c => t.put(c[0], who, c[1]));
    if (!t.log && t.ss.getSheetByName(LOG)) {          // parallel run: the Log gets it at once
      try {
        SpreadsheetApp.flush();
        mirror_(plainTeam_(), tableMarks_(t), cacheGet_(dataSheet_(), 'pay'));
      } catch (err) { console.warn('Log not updated, the 15-minute run will: ' + err.message); }
    }
  }
  /* the sync must not take what the app has just written for a change still to be copied */
  if (owner) duties.filter(p => !p.team).forEach(p => {
    const month = 'snap_' + p.date.slice(0, 7), seen = JSON.parse(props.getProperty(month) || '{}');
    seen[p.date] = [p.duty, public_(p.duty)];
    props.setProperty(month, JSON.stringify(seen));
  });
  SpreadsheetApp.flush();
  return plan.map(p => p.error ? p : {date: p.date, duty: p.duty, ot: p.ot, team: p.team || 'ok'});
}

/* ---------- every 30 minutes: keep the two sheets together ---------- */
/* The team sheet says RD for any day off; My Roster may know which kind. */
function same_(mine, team) {
  const a = mine.toUpperCase(), b = team.toUpperCase();
  return a === b || (b === 'RD' && ['AL', 'SL', 'ARD'].indexOf(a) >= 0);
}
/* Leave stays private: AL, SL and ARD go on the team sheet as RD, whoever's they are. */
const public_ = duty => /^(AL|SL|ARD)$/i.test(duty) ? 'RD' : duty;
function guard() {
  try { locked_(run_); }
  catch (err) {                        // say so, at most every 6 hours, rather than stop quietly
    const props = PropertiesService.getScriptProperties();
    if (Date.now() - Number(props.getProperty('err_at') || 0) > 6 * 3600000) {
      props.setProperty('err_at', String(Date.now()));
      MailApp.sendEmail(NOTIFY, '[FiveLink] Roster sync is not working', String(err.message || err));
    }
    throw err;
  }
}
function run_() {
  assertWriter_();
  const t = team_();
  if (!t.log && !t.ss.getSheetByName('Manual')) throw new Error('The "Manual" tab is missing.');
  if (!(OWNER in t.cols)) throw new Error('No "' + OWNER + '" column in "Roster Duty".');
  const map = marks_(t), from = shift_(today_(), -GUARD_DAYS);
  const props = PropertiesService.getScriptProperties();
  const notes = {toMine: [], toTeam: [], back: [], skipped: []};

  /* colleagues: put back any duty set by a person that was overwritten */
  Object.keys(map).forEach(k => {
    const [date, who] = k.split('|'), i = t.dates.indexOf(date);
    if (who === OWNER || date < from || i < 0 || !(who in t.cols)) return;
    const c = t.cols[who], was = t.shown[i][c].trim(), held = props.getProperty('v_' + k);
    const want = public_(held || was); // initials typed by hand: hold the duty as it is now
    if (want !== held) props.setProperty('v_' + k, want);
    if (was !== want) {
      t.put(i, who, want);
      notes.back.push(date + '  ' + who + ':  ' + (was || '(empty)') + '  ->  ' + want);
    }
  });

  sync_(t, map, props, notes);

  Object.keys(props.getProperties()).forEach(p => {       // handed back to the automatic update
    if (p.indexOf('v_') === 0 && !map[p.slice(2)]) props.deleteProperty(p);
  });
  writeManual_(t, map);
  report_(notes);
}

/* The owner's two sheets, from today on. Whichever changed since the last run is copied to the
   other; "snap_yyyy-mm" properties remember what both said. My Roster wins a tie. */
function sync_(t, map, props, notes) {
  const m = mine_(), today = open_(), limit = shift_(today_(), SYNC_DAYS), c = t.cols[OWNER];
  const duty = m.tab.getRange(2, m.col.Duty, m.dates.length, 1).getDisplayValues();
  const all = props.getProperties(), seen = [], pulls = [];
  m.dates.forEach((date, n) => {
    if (!date || date < today) return;
    const i = t.dates.indexOf(date);
    if (i < 0) return;
    const k = date + '|' + OWNER, month = 'snap_' + date.slice(0, 7);
    const day = {date: date, n: n, i: i, mine: duty[n][0].trim(), team: t.shown[i][c].trim()};
    seen.push(day);
    const last = all[month] ? JSON.parse(all[month])[date] : null;
    const mineChanged = !!last && day.mine !== last[0], teamChanged = !!last && day.team !== last[1];
    if (same_(day.mine, day.team)) return;
    const toTeam = list => {
      const value = public_(day.mine);
      t.put(i, OWNER, value);
      list.push(date + ':  ' + (day.team || '(empty)') + '  ->  ' + value);
      day.team = value;
    };
    if (mineChanged) {
      if (!NORMAL.test(day.mine.toUpperCase()))
        notes.skipped.push(date + ': My Roster now says "' + day.mine + '"; team sheet still "' + day.team + '"');
      else {
        map[k] = OWNER;
        props.setProperty('v_' + k, day.mine);
        toTeam(notes.toTeam);
        if (teamChanged) notes.toTeam[notes.toTeam.length - 1] += '  (both had changed: My Roster kept)';
      }
    } else if (map[k]) {                 // set by a person: My Roster is the master copy
      if (day.mine) toTeam(notes.back);
    } else if (teamChanged) {
      const why = !NORMAL.test(day.team.toUpperCase()) ? 'not a normal duty'
        : date > limit ? 'more than ' + SYNC_DAYS + ' days ahead' : '';
      if (why) notes.skipped.push(date + ': team sheet now says "' + day.team + '" (' + why + '); My Roster still "' + day.mine + '"');
      else pulls.push(day);
    }
  });
  if (pulls.length > SYNC_MAX) pulls.forEach(d =>
    notes.skipped.push(d.date + ': team sheet now says "' + d.team + '" (' + pulls.length + ' days changed at once – check them); My Roster still "' + d.mine + '"'));
  else pulls.forEach(d => {
    m.tab.getRange(d.n + 2, m.col.Duty).setValue(d.team);
    notes.toMine.push(d.date + ':  ' + (d.mine || '(empty)') + '  ->  ' + d.team);
    d.mine = d.team;
  });

  const next = {};
  seen.forEach(d => {
    const month = 'snap_' + d.date.slice(0, 7);
    (next[month] = next[month] || {})[d.date] = [d.mine, d.team];
  });
  Object.keys(next).forEach(k => { const v = JSON.stringify(next[k]); if (all[k] !== v) props.setProperty(k, v); });
  Object.keys(all).forEach(k => { if (k.indexOf('snap_') === 0 && !next[k]) props.deleteProperty(k); });
}

function report_(notes) {
  const part = (title, list) => list.length ? title + '\n' + list.join('\n') + '\n\n' : '';
  const body = part('Copied from the team sheet to My Roster:', notes.toMine) +
    part('Copied from My Roster to the team sheet:', notes.toTeam) +
    part('Put back in the team sheet (set by a person):', notes.back) +
    part('NOT copied – please check:', notes.skipped);
  if (body) MailApp.sendEmail(NOTIFY, '[FiveLink] Roster ' + (notes.skipped.length ? 'needs checking' : 'sync'), body +
    'Check these against the notice board.');
}

/* Run once from the editor, signed in as WRITER. */
function setup() {
  assertWriter_();
  const t = team_();
  Logger.log('Team drivers: ' + Object.keys(t.cols).join(', '));
  mine_();
  writeManual_(t, marks_(t));
  ScriptApp.getProjectTriggers().filter(x => x.getHandlerFunction() === 'guard').forEach(x => ScriptApp.deleteTrigger(x));
  ScriptApp.newTrigger('guard').timeBased().everyMinutes(30).create();
  guard();                               // the first run records what both sheets say now
  Logger.log('Ready. Now deploy as a web app.');
}
