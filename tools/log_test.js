/* The one-table layout over made-up sheets: build, parallel run, switch, and work from the Log. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), assert = require('assert');
const src = ['FiveLink.gs', 'Publish.gs', 'Log.gs'].map(n => fs.readFileSync(path.join(__dirname, '..', 'apps_script', n), 'utf8')).join('\n')
  .replace('__DRIVERS__', '["VC","LY"]').replace('__FIRST__', '{}').replace('__HK_TEAM__', '[]')
  .replace("'__WRITER__'", "'w@x'").replace("'__MY_SHEET__'", "'M'").replace("'__TEAM_SHEET__'", "'T'");

const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
function Tab(rows) {
  const grid = rows.map(r => r.slice());
  const t = {grid, getLastRow: () => grid.length, getLastColumn: () => Math.max(0, ...grid.map(r => r.length)),
    getMaxRows: () => 5000, getMaxColumns: () => 30, insertRowsAfter() {}, insertColumnsAfter() {}, setFrozenRows() {},
    getProtections: () => [], getName: () => t.name, getDataRange: () => t.getRange(1, 1, grid.length, t.getLastColumn()),
    getRange(a, b, n = 1, m = 1) {
      if (typeof a === 'string') return {protect: () => ({setDescription() { return this; }, setWarningOnly() {}})};
      const cut = () => Array.from({length: n}, (_, i) => Array.from({length: m}, (_, j) => (grid[a - 1 + i] || [])[b - 1 + j] ?? ''));
      const put = (i, j, v) => { while (grid.length < i + 1) grid.push([]); grid[i][j] = v; };
      const r = {getValue: () => cut()[0][0], getValues: cut, getDisplayValues: () => cut().map(x => x.map(String)), setNumberFormat: () => r, setFontWeight: () => r,
        setDataValidation: () => r, clearContent: () => { grid.splice(a - 1); return r; },
        setValue: v => { put(a - 1, b - 1, v); return r; },
        setValues: v => { v.forEach((row, i) => row.forEach((x, j) => put(a - 1 + i, b - 1 + j, x))); return r; }};
      return r;
    }};
  return t;
}
function Book(tabs) {
  Object.entries(tabs).forEach(([n, t]) => { t.name = n; });
  return {tabs, getSheetByName: n => tabs[n] || null, getSpreadsheetTimeZone: () => 'UTC', getNumSheets: () => 1,
    insertSheet: n => { const t = Tab([]); t.name = n; return tabs[n] = t; }, deleteSheet: t => { delete tabs[t.name]; }, addEditor() {}};
}
const cardHead = ['Duty', 'Sign On', 'Sign Off', 'Paid Time', '1st Set', 'MB Location', '2nd Set', 'First Half Start', 'First Half Finish',
  'Second Half Start', 'Second Half Finish', 'Driving %', 'Type', 'FHNDT', 'SHNDT', 'FHDT', 'SHDT', 'TDT', 'TNDT'];
const card = i => ['TD' + (1000 + i), '05:00', '13:00', i === 2 ? '08:01' : '08:00', ...Array(15).fill('x')];
const DAYS = [0, 1, 2, 3];
const books = {
  M: Book({'My Roster': Tab([['Date', 'Duty', 'OT'], ...DAYS.map(n => [day(n), 'TD1001', ''])]),
    'Base Tables': Tab([['From', 'Tab'], ['2020-01-01', 'Base']]), Base: Tab([cardHead, ...Array.from({length: 120}, (_, i) => card(i))]),
    'Special Duties': Tab([['Key', 'Schedule', ...cardHead]]), Usage: Tab([['Date', 'Driver', 'First', 'Last', 'Opens'], [day(-1), 'LY', '09:00', '10:00', '2']])}),
  T: Book({'Roster Duty': Tab([['Date', '', 'VC', 'LY'], ...DAYS.map(n => [day(n), '', 'TD1001', 'TD1001'])]),
    Manual: Tab([['Date', '', 'VC', 'LY'], ...DAYS.map(n => [day(n), '', 'muse', 'muse'])])}),
  D: Book({Cache: Tab([['key', 'value']]), Usage: Tab([['Date', 'Driver', 'First', 'Last', 'Opens'], [day(-1), 'LY', '09:00', '11:00', '3']])}),
};
const props = {data_sheet: 'D'}, mails = [], made = [];
const chain = () => new Proxy(function () {}, {get: (_, k) => k === 'create' || k === 'build' ? () => { made.push(1); } : () => chain()});
const google = {
  PropertiesService: {getScriptProperties: () => ({getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; }, getProperties: () => ({...props})})},
  SpreadsheetApp: {openById: id => books[id], flush() {}, ProtectionType: {}, newDataValidation: chain},
  ScriptApp: {getProjectTriggers: () => [], newTrigger: chain},
  Session: {getEffectiveUser: () => ({getEmail: () => 'w@x'})},
  MailApp: {sendEmail: (...a) => mails.push(a)},
  Utilities: {formatDate: (d, tz, f) => { const s = d.toISOString(); return f === 'yyyy-MM-dd' ? s.slice(0, 10) : f === 'HH:mm' ? s.slice(11, 16) : s.slice(0, 16).replace('T', ' '); },
    base64Encode: b => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (t, k) => crypto.createHmac('sha256', k).update(t).digest()},
};
const api = new Function(...Object.keys(google), src + '\nreturn {buildLog_, checkLog_, admin_, apply_, run_, seen_, moveUsage_, addRows_, readLog_, drivers_, logRefresh_, readCards_, logEdited};')(...Object.values(google));

const week = d => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(d + 'T12:00:00Z').getUTCDay()];
const base = [['2020-01-01', 'R', '2', 'TD1001', 'TD1001', 'TD1001', 'TD1001', 'TD1001', 'TD1001', 'TD1001']];
api.buildLog_({first: day(0), final: day(1), tabs: {Lines: [['LY', day(0), 'R', '2', '12'], ['VC', day(0), 'R', '2', '12']], Base: base}});
const log = () => books.T.tabs.Log.grid, row = (n, who) => log().find(r => r[0] === day(n) && r[1] === who);
assert.strictEqual(log().length, 1 + DAYS.length * 2);
assert.deepStrictEqual(row(0, 'LY').slice(2), ['R', '2', 'TD1001', '08:00', 'TD1001', '08:00', '2020-01-01', 'muse', '', '']);
assert.strictEqual(row(2, 'LY')[9], 'base');
delete books.D.tabs.Usage;
books.T.insertSheet('Usage').getRange(1, 1, 2, 5).setValues([['Date', 'Driver', 'First', 'Last', 'Opens'], [day(-1), 'LY', '09:00', '11:00', '3']]);
assert.deepStrictEqual(api.moveUsage_(), {moved: 1});
assert(!books.T.tabs.Usage, 'gone from the team sheet');
api.seen_({who: 'LY'});
assert.strictEqual(books.D.tabs.Usage.grid.length, 3);

/* parallel run: an app save goes into the Log at once, with the initials and the paid time */
let r = api.apply_('LY', [{date: day(2), duty: 'TD1002', was: 'TD1001'}]);
assert(!r[0].error, r[0].error);
assert.deepStrictEqual([row(2, 'LY')[4], row(2, 'LY')[5], row(2, 'LY')[9]], ['TD1002', '08:01', 'LY']);
assert(row(2, 'LY')[10], 'stamped');
assert.strictEqual(api.checkLog_().different, 0);
/* muse writes the Log only: reported, and left as it is */
row(3, 'VC')[4] = 'TD1002'; row(3, 'VC')[9] = 'muse';
api.logRefresh_(api.readCards_());
assert.strictEqual(row(3, 'VC')[5], '08:01');
assert.strictEqual(api.checkLog_().different, 1);
/* a new code is reported once */
row(3, 'VC')[4] = 'ZZ9'; api.logRefresh_(); api.logRefresh_();
assert.strictEqual(mails.filter(m => /New duty code/.test(m[1])).length, 1);
/* a typed duty gets paid time from the trigger */
row(3, 'VC')[4] = 'TD1002'; row(3, 'VC')[5] = '';
const n = log().indexOf(row(3, 'VC'));
api.logEdited({range: {getSheet: () => books.T.tabs.Log, getColumn: () => 5, getLastColumn: () => 5, getRow: () => n + 1, getLastRow: () => n + 1}});
assert.strictEqual(row(3, 'VC')[5], '08:01');

/* after the switch */
props.source = 'log';
api.logRefresh_(api.readCards_());
const view = (n, col) => books.T.tabs['Roster Duty'].grid[1 + DAYS.indexOf(n)][col];
assert.strictEqual(view(3, 2), 'TD1002', 'view follows the Log');
r = api.apply_('VC', [{date: day(1), duty: 'RD', was: 'TD1001'}]);
assert(!r[0].error, r[0].error);
assert.deepStrictEqual([row(1, 'VC')[4], row(1, 'VC')[9], view(1, 2)], ['RD', 'VC', 'RD']);
const manual = JSON.stringify(books.T.tabs.Manual.grid);
r = api.apply_('LY', [{date: day(1), duty: 'AL', was: 'TD1001'}]);
assert.deepStrictEqual([row(1, 'LY')[4], row(1, 'LY')[9], books.M.tabs['My Roster'].grid[2][1]], ['RD', 'LY', 'AL']);
row(1, 'VC')[4] = 'TD1002';                       // someone overwrites a person's duty without the initials changing
api.run_();
assert.strictEqual(row(1, 'VC')[4], 'RD', 'guard puts it back');
assert.strictEqual(JSON.stringify(books.T.tabs.Manual.grid), manual, 'Manual no longer written');
/* an eighth driver: one row on "Lines", nothing else */
assert.deepStrictEqual(api.addRows_({tab: 'Lines', rows: [['ZZ', day(0), 'R', '2', '12']]}), {added: 1});
api.logRefresh_(api.readCards_());
assert.deepStrictEqual([row(1, 'ZZ')[4], row(1, 'ZZ')[9]], ['TD1001', 'muse']);
assert.deepStrictEqual([row(3, 'ZZ')[4], row(3, 'ZZ')[9]], ['TD1001', 'base']);
const head = books.T.tabs['Roster Duty'].grid[0];
assert.strictEqual(head[head.length - 1], 'ZZ');
assert.strictEqual(books.T.tabs['Roster Duty'].grid[2][head.length - 1], 'TD1001');
assert(api.drivers_().includes('ZZ'));
assert(books.T.tabs['Roster Duty'].grid.length > 300, 'a year more once under 90 days remain');
assert.strictEqual(api.readLog_({from: day(0), to: day(0)}).rows.length, 3);
console.log('log tests passed');
