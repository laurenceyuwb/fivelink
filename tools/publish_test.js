/* Publish.gs outside Google: the cipher against Node's own, the public sources for real (through
   curl), and one whole publish_() over made-up sheets. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const cp = require('child_process'), os = require('os'), assert = require('assert');
const root = path.join(__dirname, '..');
const src = ['FiveLink.gs', 'Publish.gs', 'Log.gs'].map(n => fs.readFileSync(path.join(root, 'apps_script', n), 'utf8')).join('\n')
  .replace('__DRIVERS__', '["VC","LY"]').replace('__FIRST__', '{}').replace('__HK_TEAM__', '["LY"]');

const KEY = crypto.randomBytes(32), props = {}, pushed = {};
const jar = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-'));
function fetch(url, o = {}) {
  if (url.startsWith('https://api.github.com/')) return github(url, o);
  const head = path.join(jar, 'h'), args = ['-sSL', '--compressed', '-m', '40', '-D', head, '-A', 'FiveLink events', url];
  Object.entries(o.headers || {}).forEach(([k, v]) => args.push('-H', k + ': ' + v));
  if (o.payload) args.push('--data', new URLSearchParams(o.payload).toString());
  const text = cp.execFileSync('curl', args, {maxBuffer: 1 << 26}).toString();
  const lines = fs.readFileSync(head, 'utf8').split('\r\n');
  return reply(Number(lines.filter(l => /^HTTP/.test(l)).pop().split(' ')[1]), text,
    {'Set-Cookie': lines.filter(l => /^set-cookie:/i.test(l)).map(l => l.slice(11).trim())});
}
const reply = (code, text, headers) => ({getResponseCode: () => code, getContentText: () => text, getAllHeaders: () => headers || {}});
function github(url, o) {
  const p = url.split('/repos/x/y')[1], body = o.payload && JSON.parse(o.payload), ok = v => reply(200, JSON.stringify(v));
  if (p === '/git/ref/heads/data') return ok({object: {sha: 'c0'}});
  if (p === '/git/ref/heads/data-test') return reply(404, '');
  if (p === '/git/trees/c0') return ok({tree: [{path: 'maps.enc', mode: '100644', sha: 'm1'}, {path: 'roster.enc', sha: 'old'}]});
  if (p === '/git/blobs') { const sha = 'b' + Object.keys(pushed).length; pushed[sha] = body.content; return ok({sha}); }
  if (p === '/git/trees') { pushed.tree = body.tree; return ok({sha: 't1'}); }
  return ok({sha: 'new'});
}

function sheet(rows) {
  const grid = rows.map(r => r.slice());
  return {grid, getLastRow: () => grid.length, getLastColumn: () => Math.max(...grid.map(r => r.length)),
    getMaxRows: () => 10000, getMaxColumns: () => 100,
    getDataRange: () => ({getValues: () => grid, getDisplayValues: () => grid.map(r => r.map(String))}),
    getRange(a, b, n = 1, m = 1) {
      const cut = () => Array.from({length: n}, (_, i) => Array.from({length: m}, (_, j) => String((grid[a - 1 + i] || [])[b - 1 + j] ?? '')));
      const range = {getDisplayValues: cut, getValues: cut, setNumberFormat: () => range, setFontWeight: () => range,
        clearContent: () => { grid.splice(a - 1); return range; },
        setValues: v => { v.forEach((r, i) => { grid[a - 1 + i] = r.slice(); }); return range; }};
      return range;
    }};
}
const book = tabs => ({getSheetByName: n => tabs[n] || null, getSpreadsheetTimeZone: () => 'Europe/London'});
const cardHead = ['Duty', 'Sign On', 'Sign Off', 'Paid Time', '1st Set', 'MB Location', '2nd Set', 'First Half Start', 'First Half Finish',
  'Second Half Start', 'Second Half Finish', 'Driving %', 'Type', 'FHNDT', 'SHNDT', 'FHDT', 'SHDT', 'TDT', 'TNDT'];
const card = n => ['TD' + (1000 + n), '05:12', '13:40', '07:58', ...Array(15).fill('x')];
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const books = {
  __MY_SHEET__: book({'Base Tables': sheet([['From', 'Tab'], ['2026-01-01', 'Base']]),
    Base: sheet([cardHead, ...Array.from({length: 120}, (_, i) => card(i))]),
    'Special Duties': sheet([['Key', 'Schedule', ...cardHead], [day(1) + 'TD9000', 'Sunday', ...card(8000)]])}),
  __TEAM_SHEET__: book({'Roster Duty': sheet([['Date', 'Day', 'VC (23)', 'LY'], [day(0), '', 'RD', 'TD1001'], [day(1), '', 'E', '#N/A']])}),
  data: book({Contacts: sheet([['name', 'number'], ['Desk', '0100']]), Codes: sheet([['area', 'place', 'code', 'note']]),
    Events: sheet([['dates', 'kind', 'title', 'venue', 'when', 'stop', 'busy'], [day(3) + ', ' + day(4), 'run', 'Race', 'City', '', '', '']]),
    Users: sheet([['driver', 'team', 'note'], ['VC', '', 'keep me']]),
    Usage: sheet([['Date', 'Driver', 'First', 'Last', 'Opens'], ['2027-01-02', 'VC', '08:00', '09:00', '2'], ['2027-01-01', 'VC', '07:00', '23:00', '1']]),
    History: sheet([['date', 'days', 'special'], [day(-3), '["RD","SP"]', '{}']]), Cache: sheet([['key', 'value']])}),
};
props.data_sheet = 'data'; props.calmail_VC = 'v@example.com'; props.github_token = 't';
const google = {
  PropertiesService: {getScriptProperties: () => ({getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; }, getProperties: () => ({...props})})},
  CacheService: {getScriptCache: () => ({get: () => null, put() {}, remove() {}})},
  SpreadsheetApp: {openById: id => books[id]},
  DriveApp: {getFileById: () => ({getLastUpdated: () => new Date(0)})},
  Session: {getEffectiveUser: () => ({getEmail: () => '__WRITER__'.toLowerCase()})},
  UrlFetchApp: {fetch},
  Utilities: {
    formatDate: (d, tz, f) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(d).map(x => [x.type, x.value]));
      return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace(/^M$/, String(Number(p.month)));
    },
    newBlob: text => text, gzip: text => ({getBytes: () => [...zlib.gzipSync(text)].map(b => b > 127 ? b - 256 : b)}),
    base64Encode: b => Buffer.from(Array.from(b, x => x & 255)).toString('base64'),
    base64Decode: s => [...Buffer.from(s, 'base64')],
    computeHmacSha256Signature: (t, k) => [...crypto.createHmac('sha256', k).update(t).digest()],
    computeDigest: (_, t) => [...crypto.createHash('sha256').update(t).digest()],
    DigestAlgorithm: {}, Charset: {}, getUuid: () => crypto.randomUUID(),
  },
};
const code = src.replace("'__PUB_KEY__'", JSON.stringify(KEY.toString('base64'))).replace("'__REPO__'", "'x/y'").replace("'__WRITER__'", "'__writer__'");
const api = new Function(...Object.keys(google), code + '\nreturn {gcm_, publish_, admin_, events_, jobs_};')(...Object.values(google));

for (const n of [0, 1, 15, 16, 17, 1000, 130000]) {
  const plain = crypto.randomBytes(n), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const want = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  const t = Date.now(), got = Buffer.from(api.gcm_([...KEY], [...iv], [...plain]));
  assert(got.equals(want), 'gcm ' + n);
  if (n > 100000) console.log('cipher matches; 130 KB in', Date.now() - t, 'ms');
}

console.log(api.publish_(true));
const entry = name => pushed[pushed.tree.find(e => e.path === name).sha];
assert.deepStrictEqual(pushed.tree.map(e => e.path), ['maps.enc', 'roster.enc', 'jobs.json', 'events.json']);
const box = JSON.parse(entry('roster.enc')), raw = Buffer.from(box.data, 'base64');
const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(box.iv, 'base64'));
d.setAuthTag(raw.subarray(-16));
const body = JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(raw.subarray(0, -16)), d.final()])));
assert.deepStrictEqual(body.people, [{id: 'VC', line: '23'}, {id: 'LY', line: ''}]);
assert.deepStrictEqual(body.days[day(1)], ['E', '']);
assert.deepStrictEqual(body.days[day(-3)], ['RD', 'SP'], 'past day kept');
assert.strictEqual(body.base[0].cards.TD1001[0], '05:12');
assert.strictEqual(body.info.contacts[0].number, '0100');
assert(body.special[day(1) + 'TD9000']);
assert.deepStrictEqual(body.teams, {LY: 'HK'}, 'team list filled once from the old one');
assert.deepStrictEqual(books.data.getSheetByName('Users').grid.slice(0, 3), [['driver', 'team', 'email', 'last opened', 'note'],
  ['VC', '', 'v@example.com', '2027-01-02 09:00', 'keep me'], ['LY', 'HK', '', '', '']]);
const events = JSON.parse(entry('events.json')), jobs = JSON.parse(entry('jobs.json'));
assert(events.list.some(e => e.title === 'Race'));
console.log('jobs:', JSON.stringify(jobs.list.map(j => [j.title, j.company, j.salary, j.deadline, j.new])));
console.log('events:', events.list.length, 'first', JSON.stringify(events.list[0]));
console.log(api.publish_(false));
assert.strictEqual(api.admin_({key: 'no'}).error, 'Not allowed.');
console.log('publish tests passed');
