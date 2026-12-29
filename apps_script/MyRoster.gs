/* FiveLink "My Roster" web app. Runs in the owner's Google account and is the only thing that
   writes the sheets. Deploy: Execute as "Me", Who has access "Anyone". Every request must
   carry KEY. The filled-in copy holds secrets: never commit it. */
const KEY = '__KEY__';
const MY_SHEET = '__MY_SHEET__';      // tab "My Roster"
const TEAM_SHEET = '__TEAM_SHEET__';  // tab "Roster Duty"
const ME = 'LY';                      // column in the team sheet
const DAYS_BACK = 60, DAYS_AHEAD = 370;
const COLS = {date:'Date', duty:'Duty', on:'Sign On', mbs:'MB Start', mbf:'MB Finish', off:'Sign Off',
  paid:'Paid Time', set1:'1st Set', mbloc:'MB Location', set2:'2nd Set', line:'Line', max:'Max Hour',
  worked:'Worked Hour', ot:'OT', desc:'Description', remark:'Remark'};

function doGet() { return ContentService.createTextOutput('FiveLink My Roster is running.'); }

function doPost(e) {
  let out;
  try {
    const q = JSON.parse(e.postData.contents);
    if (q.key !== KEY) out = {error: 'Wrong key.'};
    else if (q.op === 'list') out = list_();
    else if (q.op === 'save') out = save_(q);
    else out = {error: 'Unknown request.'};
  } catch (err) { out = {error: String(err.message || err)}; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* Run this once from the editor to grant access and check both sheets can be read. */
function authorise() {
  const m = mine_();
  Logger.log('My Roster rows: ' + (m.sheet.getLastRow() - 1));
  Logger.log('Team sheet column for ' + ME + ': ' + team_().col);
}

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

function mine_() {
  const ss = SpreadsheetApp.openById(MY_SHEET), sheet = ss.getSheetByName('My Roster');
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0]
    .map(h => h.replace(/\s+/g, ' ').trim());
  const col = {};
  Object.keys(COLS).forEach(k => {
    col[k] = head.indexOf(COLS[k]);
    if (col[k] < 0) throw new Error('Column "' + COLS[k] + '" not found in My Roster.');
  });
  return {sheet: sheet, tz: ss.getSpreadsheetTimeZone(), col: col, width: head.length};
}

/* Rows [first, first+n) of My Roster as objects. A past row whose Sign On is no longer a
   formula has been frozen: changing its duty would leave the old times, so it is read only. */
function rows_(m, first, n) {
  const range = m.sheet.getRange(first, 1, n, m.width);
  const values = range.getValues(), shown = range.getDisplayValues();
  const formulas = m.sheet.getRange(first, m.col.on + 1, n, 1).getFormulas();
  const today = today_();
  return values.map((v, i) => {
    const r = {row: first + i, date: iso_(v[m.col.date], m.tz)};
    Object.keys(COLS).forEach(k => { if (k !== 'date') r[k] = shown[i][m.col[k]]; });
    r.editable = r.date >= today || formulas[i][0] !== '';
    return r;
  });
}

function list_() {
  const m = mine_(), today = today_();
  const from = shift_(today, -DAYS_BACK), to = shift_(today, DAYS_AHEAD);
  const all = rows_(m, 2, m.sheet.getLastRow() - 1);
  return {rows: all.filter(r => r.date >= from && r.date <= to)};
}

function team_() {
  const sheet = SpreadsheetApp.openById(TEAM_SHEET);
  const tab = sheet.getSheetByName('Roster Duty');
  const values = tab.getDataRange().getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() !== 'Date') continue;
    const col = values[i].findIndex(h => new RegExp('^' + ME + '\\s*\\(').test(String(h).trim()));
    if (col < 0) break;
    return {tab: tab, values: values, col: col + 1, tz: sheet.getSpreadsheetTimeZone()};
  }
  throw new Error('Column ' + ME + ' not found in the team sheet.');
}

function writeTeam_(date, duty) {
  try {
    const t = team_();
    const i = t.values.findIndex(v => iso_(v[0], t.tz) === date);
    if (i < 0) return 'Team sheet has no row for this date.';
    t.tab.getRange(i + 1, t.col).setValue(duty);
    return 'ok';
  } catch (err) { return 'Team sheet not updated: ' + (err.message || err); }
}

/* Text that Sheets must not read as a formula. */
function plain_(s) { return /^[=+\-@']/.test(s) ? "'" + s : s; }

function save_(q) {
  const duty = String(q.duty || '').trim().toUpperCase();
  const remark = String(q.remark || '').trim().slice(0, 300);
  if (!/^([A-Z0-9][A-Z0-9_<>:@ \-]{0,19})?$/.test(duty)) return {error: 'That duty has characters a duty cannot have.'};
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const m = mine_();
    const dates = m.sheet.getRange(2, m.col.date + 1, m.sheet.getLastRow() - 1, 1).getValues();
    const i = dates.findIndex(v => iso_(v[0], m.tz) === q.date);
    if (i < 0) return {error: 'No row for this date in My Roster.'};
    const now = rows_(m, i + 2, 1)[0];
    if (now.duty !== q.was) return {error: 'The sheet has changed since you opened it. Reloaded – check and save again.', stale: true};
    if (!now.editable) return {error: 'This week is frozen in the sheet; change it in Google Sheets.'};
    if (duty !== now.duty) m.sheet.getRange(i + 2, m.col.duty + 1).setValue(duty);
    if (remark !== now.remark) m.sheet.getRange(i + 2, m.col.remark + 1).setValue(plain_(remark));
    const team = writeTeam_(q.date, duty);
    SpreadsheetApp.flush();
    return {row: rows_(m, i + 2, 1)[0], team: team};
  } finally { lock.releaseLock(); }
}
