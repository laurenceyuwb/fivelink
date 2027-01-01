/* The one-table layout: tab "Log" in the team sheet, one row per driver per day. muse.ai and people
   write Duty, Set By and Set At; this script writes the other columns. Script property "source":
   "tables" (parallel run: "Roster Duty" and "Manual" still rule, the Log is kept beside them) or
   "log" (the Log rules and "Roster Duty" is only a view of it). Line starts and the base roster are
   in the private sheet, tabs "Lines" and "Base": nothing about them is in this code. */
const LOG = 'Log';
const LOG_COLS = ['Date', 'Driver', 'Roster', 'Line', 'Duty', 'Paid', 'Base Duty', 'Base Paid', 'Baseline version', 'Set By', 'Set At', 'OT'];
const source_ = () => PropertiesService.getScriptProperties().getProperty('source') || 'tables';
const stamp_ = () => Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd HH:mm');
const byPerson_ = by => drivers_().indexOf(by) >= 0;

function logRows_(tab) {
  const rows = read_(tab).map(r => LOG_COLS.map((_, i) => String(r[i] || '').trim())), at = {};
  rows.forEach((r, i) => { if (r[0]) at[r[0] + '|' + r[1]] = i; });
  return {rows: rows, at: at};
}
function setCells_(tab, row, col, values) {          // row is the index below the header
  tab.getRange(row + 2, col, 1, values.length).setNumberFormat('@').setValues([values]);
}

/* ---------- paid time ---------- */
function payTable_(cards) {
  const pay = {base: cards.base.map(b => ({from: b.from, paid: {}})), special: {}};
  cards.base.forEach((b, i) => Object.keys(b.cards).forEach(d => { pay.base[i].paid[d] = b.cards[d][2]; }));
  Object.keys(cards.special).forEach(k => { pay.special[k] = [cards.special[k][0], cards.special[k][4]]; });
  return pay;
}
/* The same lookup as card() in the app. "special" is off for a base duty: the base roster's card. */
function paid_(pay, date, duty, special) {
  const sp = /^(?:SP|SB)\d*_(\d\d)(\d\d)>(\d\d)(\d\d)$/.exec(duty);
  if (sp) {
    const m = ((sp[3] * 60 + Number(sp[4])) - (sp[1] * 60 + Number(sp[2])) + 1440) % 1440 - 30;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }
  const t = /^(TD|QR)(\d{4})$/.exec(duty);
  if (!t || !pay) return '';
  const late = Number(t[2][0]) >= 5, card = special && pay.special[date + '|' + t[1] + t[2].slice(1)];
  if (card && (late || card[0])) return card[1];
  let ver = null;
  pay.base.forEach(b => { if (b.from <= date) ver = b; });
  return late || !ver ? '' : ver.paid[duty] || '';
}

/* ---------- roster, line and base duty ---------- */
function plan_(ss) {
  return {lines: records_(ss, 'Lines'), base: records_(ss, 'Base')};
}
function own_(plan, date, who) {
  const mine = plan.lines.filter(l => l.driver === who).sort((a, b) => a.from < b.from ? -1 : 1);
  if (!mine.length) return ['', '', '', ''];
  let start = mine[0];
  mine.forEach(l => { if (l.from <= date) start = l; });
  const weeks = Math.floor((Date.parse(date) - Date.parse(start.from)) / (7 * 86400000));
  const max = Number(start.max), line = ((Number(start.line) - 1 + weeks) % max + max) % max + 1;
  const rows = plan.base.filter(b => b.roster === start.roster && Number(b.line) === line && b.version <= date);
  const row = rows.sort((a, b) => a.version < b.version ? -1 : 1).pop();
  const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(date + 'T12:00:00Z').getUTCDay()];
  return [start.roster, String(line), row ? row[day] : '', row ? row.version : ''];
}

/* ---------- keeping the Log ---------- */
/* Adds rows for new dates, fills our columns, and keeps the Log and the old tables together.
   A day that has closed is left as it was written. */
function logRefresh_(cards) {
  const t = plainTeam_(), tab = t.ss.getSheetByName(LOG);
  if (!tab) return null;
  const ss = dataSheet_(), props = PropertiesService.getScriptProperties();
  const first = props.getProperty('log_first'), final = props.getProperty('log_final') || '';
  const marks = tableMarks_(t), open = open_();
  let pay = cacheGet_(ss, 'pay');
  if (cards) {
    const now = payTable_(cards);
    if (JSON.stringify(now) !== JSON.stringify(pay)) cachePut_(ss, 'pay', pay = now);
  }
  otColumn_(tab);
  let log = logRows_(tab);
  const plan = plan_(ss), ruled = source_() === 'log';
  const added = plan.lines.map(x => x.driver).filter((d, i, all) => /^[A-Z]{2,3}$/.test(d) && all.indexOf(d) === i);
  if (JSON.stringify(added) !== (props.getProperty('drivers') || '[]')) {
    props.setProperty('drivers', JSON.stringify(added));
    lockSetBy_(tab);
  }
  const extra = [];
  const add = (date, who, duty) => {
    if (date + '|' + who in log.at) return;
    const by = marks[date + '|' + who] || (date <= final ? 'muse' : 'base');
    extra.push([date, who, '', '', duty, '', '', '', '', by, '', '']);
  };
  if (ruled) {
    /* every date for everyone; a year more once less than 90 days are left */
    let last = first;
    log.rows.forEach(r => { if (r[0] > last) last = r[0]; });
    if (last < shift_(today_(), 90)) last = shift_(last, 364);
    for (let date = first; date <= last; date = shift_(date, 1))
      drivers_().forEach(who => {
        if (date >= open) add(date, who, own_(plan, date, who)[2]);
      });
  } else {
    t.dates.forEach((date, i) => {
      if (!date || date < first) return;
      Object.keys(t.cols).forEach(who => add(date, who, t.shown[i][t.cols[who]].trim()));
    });
  }
  if (extra.length) {
    const from = tab.getLastRow() + 1;
    if (tab.getMaxRows() < from + extra.length) tab.insertRowsAfter(tab.getMaxRows(), extra.length);
    tab.getRange(from, 1, extra.length, LOG_COLS.length).setNumberFormat('@').setValues(extra);
    lockSetBy_(tab);
    log = logRows_(tab);
  }
  const before = JSON.stringify(log.rows.map(r => [r[2], r[3], r[5], r[6], r[7], r[8]]));
  log.rows.forEach(r => {
    if (!r[0] || (r[0] < open && r[2])) return;
    const own = own_(plan, r[0], r[1]);
    r[2] = own[0]; r[3] = own[1];
    r[5] = paid_(pay, r[0], r[4], true);
    r[6] = own[2];
    r[7] = paid_(pay, r[0], own[2], false);
    r[8] = own[3];
  });
  if (JSON.stringify(log.rows.map(r => [r[2], r[3], r[5], r[6], r[7], r[8]])) !== before && log.rows.length) {
    /* our columns only, so that a duty being written at the same moment is not undone */
    tab.getRange(2, 3, log.rows.length, 2).setNumberFormat('@').setValues(log.rows.map(r => [r[2], r[3]]));
    tab.getRange(2, 6, log.rows.length, 4).setNumberFormat('@').setValues(log.rows.map(r => [r[5], r[6], r[7], r[8]]));
  }
  if (source_() === 'log') viewRefresh_(t, log);
  else mirror_(t, marks, pay);
  otRefresh_(tab, log);
  unknown_(log, open);
  return {added: extra.length, rows: log.rows.length};
}
/* "OT" (last column): y = an overtime day. Only the owner has a tick to copy so far, from My Roster. */
function otColumn_(tab) {
  const n = LOG_COLS.length;
  if (tab.getMaxColumns() < n) tab.insertColumnsAfter(tab.getMaxColumns(), n - tab.getMaxColumns());
  if (String(tab.getRange(1, n).getValue()) !== 'OT') tab.getRange(1, n).setValue('OT').setFontWeight('bold');
}
function otRefresh_(tab, log) {
  const m = mine_(), c = LOG_COLS.indexOf('OT');
  if (!log.rows.length) return;
  const ticks = m.tab.getRange(2, m.col.OT, m.dates.length, 1).getDisplayValues(), at = {};
  m.dates.forEach((d, i) => { if (d) at[d] = ticks[i][0].trim().toLowerCase() === 'y' ? 'y' : ''; });
  let changed = false;
  log.rows.forEach(r => {
    if (r[1] !== OWNER || !(r[0] in at) || r[c] === at[r[0]]) return;
    r[c] = at[r[0]]; changed = true;
  });
  if (changed) tab.getRange(2, c + 1, log.rows.length, 1).setNumberFormat('@').setValues(log.rows.map(r => [r[c]]));
}
/* Parallel run: what a person set in the old tables goes into the Log too. */
function mirror_(t, marks, pay) {
  const tab = t.ss.getSheetByName(LOG);
  if (!tab) return;
  const log = logRows_(tab), now = stamp_();
  Object.keys(marks).forEach(k => {
    const [date, who] = k.split('|'), n = log.at[k], i = t.dates.indexOf(date);
    if (n === undefined || i < 0 || !(who in t.cols) || date < open_()) return;
    const duty = t.shown[i][t.cols[who]].trim(), r = log.rows[n];
    if (r[4] === duty && r[9] === marks[k]) return;
    setCells_(tab, n, 5, [duty, paid_(pay, date, duty, true)]);
    setCells_(tab, n, 10, [marks[k], now]);
  });
}
/* After the switch: "Roster Duty" shows what the Log says. */
function viewRefresh_(t, log) {
  grow_(t, log);
  t.dates.forEach((date, i) => {
    if (!date) return;
    Object.keys(t.cols).forEach(who => {
      const n = log.at[date + '|' + who];
      if (n === undefined || log.rows[n][4] === t.shown[i][t.cols[who]].trim()) return;
      t.tab.getRange(i + 1, t.cols[who] + 1).setValue(log.rows[n][4]);
    });
  });
}
/* A new driver gets a column, a new date a row, so the view never has to be edited by hand. */
function grow_(t, log) {
  const tab = t.tab, cols = [], dates = [];
  log.rows.forEach(r => {
    if (r[1] && !(r[1] in t.cols) && cols.indexOf(r[1]) < 0) cols.push(r[1]);
    if (r[0] > (t.dates.filter(String).pop() || '') && dates.indexOf(r[0]) < 0) dates.push(r[0]);
  });
  cols.forEach(who => {
    const c = t.shown[t.head].length;
    if (tab.getMaxColumns() < c + 1) tab.insertColumnsAfter(tab.getMaxColumns(), 1);
    tab.getRange(t.head + 1, c + 1).setValue(who);
    t.cols[who] = c;
    t.shown.forEach((row, i) => row.push(i === t.head ? who : ''));
  });
  if (!dates.length) return;
  dates.sort();
  const from = t.dates.length + 1, width = t.shown[t.head].length;
  if (tab.getMaxRows() < from + dates.length) tab.insertRowsAfter(tab.getMaxRows(), dates.length);
  const rows = dates.map(d => {
    const row = new Array(width).fill('');
    row[0] = d;
    row[1] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T12:00:00Z').getUTCDay()];
    return row;
  });
  tab.getRange(from, 1, rows.length, width).setNumberFormat('@').setValues(rows);
  dates.forEach((d, i) => { t.dates.push(d); t.shown.push(rows[i].slice()); });
}
function lockSetBy_(tab) {
  tab.getRange(2, 10, tab.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['base', 'muse'].concat(drivers_()), true).setAllowInvalid(false).build());
}
/* muse writes whatever it sees; a code never met before has no paid time, so say so once. */
function unknown_(log, open) {
  const props = PropertiesService.getScriptProperties();
  const known = JSON.parse(props.getProperty('codes_told') || '[]');
  const odd = log.rows.filter(r => r[0] >= open && r[4] && !NORMAL.test(r[4].toUpperCase()) && known.indexOf(r[4]) < 0);
  if (!odd.length) return;
  MailApp.sendEmail(NOTIFY, '[FiveLink] New duty code on the roster', odd.map(r => r[0] + '  ' + r[1] + ':  ' + r[4]).join('\n'));
  props.setProperty('codes_told', JSON.stringify(known.concat(odd.map(r => r[4])).slice(-200)));
}

/* ---------- after the switch the sheet functions work on the Log through the same grid ---------- */
function fromLog_(t) {
  const tab = t.ss.getSheetByName(LOG);
  if (!tab) throw new Error('The "Log" tab is missing.');
  const log = logRows_(tab), shown = t.shown.map(r => r.slice()), view = t.put;
  t.dates.forEach((date, i) => {
    if (!date) return;
    Object.keys(t.cols).forEach(who => {
      const n = log.at[date + '|' + who];
      if (n !== undefined) shown[i][t.cols[who]] = log.rows[n][4];
    });
  });
  t.shown = shown;
  t.log = {tab: tab, rows: log.rows, at: log.at};
  t.put = (i, who, duty) => {
    const n = log.at[t.dates[i] + '|' + who];
    if (n !== undefined) {
      setCells_(tab, n, 5, [duty, paid_(cacheGet_(dataSheet_(), 'pay'), t.dates[i], duty, true)]);
      setCells_(tab, n, 11, [stamp_()]);
      log.rows[n][4] = duty;
    }
    view(i, who, duty);
  };
  return t;
}
function logMarks_(t) {
  const map = {};
  t.log.rows.forEach(r => { if (byPerson_(r[9])) map[r[0] + '|' + r[1]] = r[9]; });
  return map;
}
function writeLogMarks_(t, map) {
  const now = stamp_();
  Object.keys(map).forEach(k => {
    const n = t.log.at[k];
    if (n === undefined || t.log.rows[n][9] === map[k]) return;
    setCells_(t.log.tab, n, 10, [map[k], now]);
    t.log.rows[n][9] = map[k];
  });
}

/* Trigger on the team sheet: a duty typed into the Log gets its paid time at once. Writes made
   through Google's API do not set this off; the 15-minute run catches those. */
function logEdited(e) {
  const range = e && e.range;
  if (!range || range.getSheet().getName() !== LOG) return;
  if (range.getColumn() > 5 || range.getLastColumn() < 5) return;
  const tab = range.getSheet(), pay = cacheGet_(dataSheet_(), 'pay');
  const from = Math.max(2, range.getRow()), count = Math.min(range.getLastRow() - from + 1, 500);
  if (count < 1) return;
  const rows = tab.getRange(from, 1, count, 5).getDisplayValues();
  tab.getRange(from, 6, count, 1).setNumberFormat('@').setValues(rows.map(r => [paid_(pay, r[0], r[4].trim(), true)]));
}

/* ---------- from the server, with the admin key ---------- */
function buildLog_(q) {
  const ss = dataSheet_(), props = PropertiesService.getScriptProperties();
  ['Lines', 'Base'].forEach(name => {
    let tab = ss.getSheetByName(name);
    if (!tab) {
      tab = ss.insertSheet(name, ss.getNumSheets());
      tab.getRange(1, 1, tab.getMaxRows(), tab.getMaxColumns()).setNumberFormat('@');
      tab.getRange(1, 1, 1, DATA_TABS[name].length).setValues([DATA_TABS[name]]).setFontWeight('bold');
      tab.setFrozenRows(1);
    }
    if (tab.getLastRow() < 2 && (q.tabs || {})[name]) write_(tab, q.tabs[name]);
  });
  props.setProperty('log_first', q.first);
  props.setProperty('log_final', q.final);
  const t = plainTeam_();
  let tab = t.ss.getSheetByName(LOG);
  if (!tab) {
    tab = t.ss.insertSheet(LOG, t.ss.getNumSheets());
    tab.getRange(1, 1, 1, LOG_COLS.length).setValues([LOG_COLS]).setFontWeight('bold');
    tab.setFrozenRows(1);
  }
  const made = logRefresh_(readCards_());
  lockSetBy_(tab);
  /* a warning, not a lock, on the columns the script fills */
  if (!tab.getProtections(SpreadsheetApp.ProtectionType.RANGE).length)
    ['A:D', 'F:I'].forEach(a => tab.getRange(a).protect().setDescription('Filled by FiveLink').setWarningOnly(true));
  if (!ScriptApp.getProjectTriggers().some(x => x.getHandlerFunction() === 'logEdited'))
    ScriptApp.newTrigger('logEdited').forSpreadsheet(TEAM_SHEET).onEdit().create();
  return made;
}
/* Parallel run: where the Log and "Roster Duty" disagree, from today on. */
function checkLog_() {
  const t = plainTeam_(), tab = t.ss.getSheetByName(LOG), out = [], count = {};
  if (!tab) return {error: 'No Log tab yet.'};
  const log = logRows_(tab), today = open_();
  t.dates.forEach((date, i) => {
    if (!date || date < today) return;
    Object.keys(t.cols).forEach(who => {
      const n = log.at[date + '|' + who];
      if (n === undefined) return;
      const old = t.shown[i][t.cols[who]].trim(), r = log.rows[n];
      count[r[9]] = (count[r[9]] || 0) + 1;
      if (r[4] !== old) out.push(date + ' ' + who + ': Roster Duty "' + old + '" | Log "' + r[4] + '" (' + r[9] + ' ' + r[10] + ')');
    });
  });
  return {source: source_(), setBy: count, different: out.length, first: out.slice(0, 40)};
}

/* "Usage" moves from the team sheet (which muse and others can open) to FiveLink Data. The old tab
   is deleted only after the new one has been written. */
function moveUsage_() {
  const team = SpreadsheetApp.openById(TEAM_SHEET), old = team.getSheetByName('Usage');
  if (!old) return {moved: 0};
  const data = dataSheet_();
  let tab = data.getSheetByName('Usage');
  if (!tab) {
    tab = data.insertSheet('Usage', data.getNumSheets());
    tab.getRange(1, 1, 1, 5).setValues([['Date', 'Driver', 'First', 'Last', 'Opens']]);
    tab.setFrozenRows(1);
  }
  const rows = read_(tab).concat(read_(old)).filter(r => r[0]).map(r => r.slice(0, 5))
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  write_(tab, rows);
  SpreadsheetApp.flush();
  team.deleteSheet(old);
  return {moved: rows.length};
}
/* Rows of the Log, to look at from the server. */
function readLog_(q) {
  const tab = plainTeam_().ss.getSheetByName(LOG);
  if (!tab) return {error: 'No Log tab yet.'};
  return {rows: logRows_(tab).rows.filter(r => r[0] >= q.from && r[0] <= q.to).slice(0, 500)};
}
/* A new base roster ("Base") or a new start ("Lines"): added below, nothing typed is replaced. */
function addRows_(q) {
  if (['Base', 'Lines'].indexOf(q.tab) < 0) return {error: 'Unknown tab.'};
  const tab = dataSheet_().getSheetByName(q.tab), have = read_(tab).map(r => r.join('|'));
  const rows = (q.rows || []).filter(r => have.indexOf(r.join('|')) < 0);
  if (rows.length) write_(tab, read_(tab).concat(rows));
  return {added: rows.length};
}
