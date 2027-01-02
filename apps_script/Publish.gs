/* Publishing: reads the sheets, encrypts what the app needs and puts it on the repo's data branch,
   so that no server of our own is needed. tools/make_script.py appends this to FiveLink.gs.
   Private things that are not in the two roster sheets (contacts, access codes, hand-kept events,
   past weeks) live in the spreadsheet "FiveLink Data", made by setupPublish(). */
const PUB_KEY = '__PUB_KEY__';        // AES key made from the passcode (base64)
const PUB_SALT = '__PUB_SALT__';      // the app remakes the key from the passcode and this salt
const PUB_ITERATIONS = 600000;
const REPO = '__REPO__';
const HK_TEAM = __HK_TEAM__;
const CARD_COLS = ['Sign On', 'Sign Off', 'Paid Time', '1st Set', 'MB Location', '2nd Set',
  'First Half Start', 'First Half Finish', 'Second Half Start', 'Second Half Finish',
  'Driving %', 'Type', 'FHNDT', 'SHNDT', 'FHDT', 'SHDT', 'TDT', 'TNDT'];
/* where each part of a duty starts and ends: only the card tables made from the PDF have these */
const PLACE_COLS = ['Sign On At', '1H Start At', '1H Take Over Time', '1H Take Over At', '1H Finish At',
  'MB Finish Time', 'MB Finish At', '2H Start At', '2H Hand Over Time', '2H Hand Over At', '2H Finish At', 'Legs'];
const DATA_TABS = {
  Contacts: ['name', 'number'],
  Codes: ['area', 'place', 'code', 'note'],
  Events: ['dates', 'kind', 'title', 'venue', 'when', 'stop', 'busy'],
  History: ['date', 'days', 'special'],
  Cache: ['key', 'value'],
  Lines: ['driver', 'from', 'roster', 'line', 'max'],
  Users: ['driver', 'team', 'email', 'last opened', 'note'],       // "note" stays last
  Base: ['version', 'roster', 'line', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
};
const prop_ = () => PropertiesService.getScriptProperties();
const dataSheet_ = () => SpreadsheetApp.openById(prop_().getProperty('data_sheet'));

/* Run once from the editor, signed in as WRITER. Safe to run again. */
function setupPublish() {
  assertWriter_();
  const props = prop_();
  let ss = props.getProperty('data_sheet') ? dataSheet_() : null;
  if (!ss) {
    ss = SpreadsheetApp.create('FiveLink Data');
    props.setProperty('data_sheet', ss.getId());
  }
  Object.keys(DATA_TABS).forEach(name => {
    if (ss.getSheetByName(name)) return;
    const tab = ss.insertSheet(name, ss.getNumSheets());
    tab.getRange(1, 1, tab.getMaxRows(), tab.getMaxColumns()).setNumberFormat('@');
    tab.getRange(1, 1, 1, DATA_TABS[name].length).setValues([DATA_TABS[name]]).setFontWeight('bold');
    tab.setFrozenRows(1);
  });
  const blank = ss.getSheetByName('Sheet1');
  if (blank) ss.deleteSheet(blank);
  if (NOTIFY.toLowerCase() !== WRITER) ss.addEditor(NOTIFY);
  ScriptApp.getProjectTriggers().filter(x => x.getHandlerFunction() === 'publish').forEach(x => ScriptApp.deleteTrigger(x));
  ScriptApp.newTrigger('publish').timeBased().everyMinutes(15).create();
  /* triggers belong to whoever made them, so a new owner needs the Log's one again */
  if (SpreadsheetApp.openById(TEAM_SHEET).getSheetByName(LOG)) {
    ScriptApp.getProjectTriggers().filter(x => x.getHandlerFunction() === 'logEdited').forEach(x => ScriptApp.deleteTrigger(x));
    ScriptApp.newTrigger('logEdited').forSpreadsheet(TEAM_SHEET).onEdit().create();
  }
  DriveApp.getFileById(MY_SHEET).getLastUpdated();               // asks for the Drive permission now
  if (calendarOn_()) Calendar.CalendarList.list({maxResults: 1});  // ... the Calendar permission
  else Logger.log('Calendars are off: add the Google Calendar API under Services, then run this again.');
  const gh = github_('get', '/git/ref/heads/data');              // ... and checks the GitHub token
  Logger.log(gh ? 'Ready. GitHub token works.' : 'GitHub token is missing or cannot see the repository.');
}

/* rows below the header, as text */
function read_(tab) {
  const last = tab.getLastRow();
  return last < 2 ? [] : tab.getRange(2, 1, last - 1, tab.getLastColumn()).getDisplayValues();
}
function write_(tab, rows) {
  const last = tab.getLastRow(), need = rows.length + 1;
  if (tab.getMaxRows() < need) tab.insertRowsAfter(tab.getMaxRows(), need - tab.getMaxRows());
  if (last > 1) tab.getRange(2, 1, last - 1, tab.getMaxColumns()).clearContent();
  if (!rows.length) return;
  if (tab.getMaxColumns() < rows[0].length) tab.insertColumnsAfter(tab.getMaxColumns(), rows[0].length - tab.getMaxColumns());
  tab.getRange(2, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
}
const records_ = (ss, name) => read_(ss.getSheetByName(name)).filter(r => r.join('').trim())
  .map(r => DATA_TABS[name].reduce((o, k, i) => { o[k] = String(r[i] || '').trim(); return o; }, {}));

/* When each driver last opened the app, from "Usage" (on the team sheet until it has been moved). */
function lastOpened_(ss) {
  const tab = ss.getSheetByName('Usage') || SpreadsheetApp.openById(TEAM_SHEET).getSheetByName('Usage');
  const rows = tab ? read_(tab) : [];
  return rows.reduce((all, r) => {                              // Date, Driver, First, Last, Opens
    const at = r[0] + ' ' + r[3];
    if (r[1] && at > (all[r[1]] || '')) all[r[1]] = at;
    return all;
  }, {});
}
/* The "Users" tab: one row a driver. "team" and "note" are typed by hand (a driver with no team gets
   no Team tab); "email" and "last opened" are only shown there, written by the script. Columns are
   found by their heading, so a new one can go in before "note" without losing what was typed. */
function users_(ss) {
  const props = prop_(), cols = DATA_TABS.Users;
  let tab = ss.getSheetByName('Users');
  if (!tab && (tab = ss.getSheetByName('Teams'))) tab.setName('Users');          // its first name
  if (!tab) {
    tab = ss.insertSheet('Users', ss.getNumSheets());
    tab.getRange(1, 1, tab.getMaxRows(), tab.getMaxColumns()).setNumberFormat('@');
    tab.setFrozenRows(1);
  }
  if (tab.getMaxColumns() < cols.length) tab.insertColumnsAfter(tab.getMaxColumns(), cols.length - tab.getMaxColumns());
  const head = tab.getLastRow() ? tab.getRange(1, 1, 1, tab.getLastColumn()).getDisplayValues()[0] : [];
  const had = read_(tab).filter(r => r.join('').trim())
    .map(r => cols.map(c => String(r[head.indexOf(c)] || '').trim()));
  const fill = !props.getProperty('teams_filled') && !had.some(r => r[1]);        // the first list, once
  const listed = had.map(r => r[0].toUpperCase()), seen = lastOpened_(ss);
  const rows = had.concat(drivers_().filter(who => listed.indexOf(who) < 0).map(who => [who, '', '', '', '']))
    .map(r => {
      const who = r[0].toUpperCase();
      return [who, fill && HK_TEAM.indexOf(who) >= 0 ? 'HK' : r[1], props.getProperty('calmail_' + who) || '',
        seen[who] || r[3], r[4]];
    });
  const moved = cols.some((c, i) => head[i] !== c);
  if (moved) tab.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
  if (moved || JSON.stringify(rows) !== JSON.stringify(had)) write_(tab, rows);
  props.setProperty('teams_filled', '1');
  return rows.reduce((all, r) => { if (r[0] && r[1]) all[r[0]] = r[1]; return all; }, {});
}

/* The Cache tab holds what is too big for script properties, cut into cells. */
function cacheGet_(ss, key) {
  const row = read_(ss.getSheetByName('Cache')).find(r => r[0] === key);
  return row ? JSON.parse(row.slice(1).join('')) : null;
}
function cachePut_(ss, key, value) {
  const tab = ss.getSheetByName('Cache'), text = JSON.stringify(value), parts = [];
  for (let i = 0; i < text.length; i += 45000) parts.push(text.slice(i, i + 45000));
  const rows = read_(tab).filter(r => r[0] && r[0] !== key).concat([[key].concat(parts)]);
  const width = Math.max.apply(null, rows.map(r => r.length));
  write_(tab, rows.map(r => r.concat(new Array(width - r.length).fill(''))));
}

/* ---------- the two roster sheets ---------- */
/* A cell as the server's reader saw it: times as HH:MM, whole numbers without ".0", errors empty. */
function text_(value, shown) {
  if (value === null || value === '') return '';
  if (value instanceof Date || typeof value === 'number') {
    const t = /^(\d{1,3}):(\d\d)(:\d\d)?(\s*[AP]M)?$/i.exec(shown.trim());
    if (t) {
      let h = Number(t[1]);
      if (t[4]) h = h % 12 + (/p/i.test(t[4]) ? 12 : 0);
      return String(h).padStart(2, '0') + ':' + t[2];
    }
    return value instanceof Date ? shown.trim() : String(value);
  }
  const s = String(value).trim();
  return s.charAt(0) === '#' ? '' : s;
}
function table_(ss, name) {
  const tab = ss.getSheetByName(name);
  if (!tab) throw new Error('Tab "' + name + '" is missing.');
  const range = tab.getDataRange(), values = range.getValues(), shown = range.getDisplayValues();
  return values.map((row, i) => row.map((v, j) => text_(v, shown[i][j])));
}
function header_(row, need) {
  const h = {};
  row.forEach((c, i) => { h[String(c).trim()] = i; });
  const missing = need.filter(c => !(c in h));
  if (missing.length) throw new Error('Sheet layout changed, columns missing: ' + missing.join(', '));
  return h;
}
const cardRow_ = (h, row) => CARD_COLS.map(c => row[h[c]] || '');
function readTeam_() {
  const t = team_(), ids = [], people = [], days = {};
  t.shown[t.head].forEach((h, c) => {
    const m = /^([A-Z]{2,3})\s*(?:\(([^)]*)\))?$/.exec(h.trim());
    if (m) { ids.push(c); people.push({id: m[1], line: m[2] || ''}); }
  });
  t.dates.forEach((d, i) => {
    if (!d) return;
    const duties = ids.map(c => { const s = t.shown[i][c].trim(); return s.charAt(0) === '#' ? '' : s; });
    if (duties.some(x => x)) days[d] = duties;
  });
  if (!people.length || !Object.keys(days).length) throw new Error('Team sheet: no drivers or no dated rows found.');
  return {people: people, days: days};
}
/* Which baseline card tabs, and from when: FiveLink Data's own list once it has been filled
   (publish_admin.py cards), else "Base Tables" of the roster sheet. */
const CARD_LIST = 'Card Tables';
function cardList_(mine) {
  const own = dataSheet_(), tab = own.getSheetByName(CARD_LIST);
  const ss = tab && tab.getLastRow() > 1 ? own : mine;
  return {ss: ss, rows: ss.getSheetByName(ss === own ? CARD_LIST : 'Base Tables').getDataRange().getValues().slice(1)};
}
/* one baseline from the duty card PDF: its own tab, and its line in the list */
function putCards_(q) {
  const head = q.head || [], rows = q.rows || [];
  if (!/^Cards \d{8}$/.test(q.name) || !/^\d{4}-\d\d-\d\d$/.test(q.from) || rows.length < 100) return {error: 'Not a card table.'};
  header_(head, ['Duty'].concat(CARD_COLS));
  const ss = dataSheet_(), make = name => ss.getSheetByName(name) || ss.insertSheet(name, ss.getNumSheets());
  const title = (tab, cells) => {
    if (tab.getMaxColumns() < cells.length) tab.insertColumnsAfter(tab.getMaxColumns(), cells.length - tab.getMaxColumns());
    tab.getRange(1, 1, 1, cells.length).setNumberFormat('@').setValues([cells]).setFontWeight('bold');
    tab.setFrozenRows(1);
  };
  const tab = make(q.name);
  tab.clearContents();
  title(tab, head);
  write_(tab, rows);
  tab.setFrozenColumns(1);
  const list = make(CARD_LIST);
  title(list, ['Start Date', 'Tab Name', 'Updated']);
  write_(list, read_(list).filter(r => r[0] && r[0] !== q.from).map(r => r.slice(0, 3))
    .concat([[q.from, q.name, new Date().toISOString()]]).sort());
  return {tab: q.name, cards: rows.length};
}
function readCards_() {
  const ss = SpreadsheetApp.openById(MY_SHEET), base = [], special = {};
  const list = cardList_(ss), tz = list.ss.getSpreadsheetTimeZone();
  list.rows.forEach(row => {
    const from = iso_(row[0], tz), name = String(row[1]).trim();
    if (!from) return;
    const rows = table_(list.ss, name), h = header_(rows[0], ['Duty'].concat(CARD_COLS)), cards = {};
    const places = r => PLACE_COLS.some(c => c in h) ? PLACE_COLS.map(c => r[h[c]] || '') : [];
    rows.slice(1).forEach(r => { if (r[h.Duty]) cards[r[h.Duty]] = cardRow_(h, r).concat(places(r)); });
    if (Object.keys(cards).length < 100) throw new Error('Base tab "' + name + '": only ' + Object.keys(cards).length + ' cards.');
    base.push({from: from, cards: cards});
  });
  if (!base.length) throw new Error('The list of card tables is empty.');
  base.sort((a, b) => a.from < b.from ? -1 : 1);
  const rows = table_(ss, 'Special Duties'), h = header_(rows[0], ['Key', 'Duty', 'Schedule'].concat(CARD_COLS));
  rows.slice(1).forEach(r => {
    const key = r[h.Key];
    if (key && !(key in special)) special[key] = [r[h.Schedule] || '', r[h.Duty] || ''].concat(cardRow_(h, r));
  });
  return {base: base, special: special};
}
/* The sheets prune past weeks; keep the dates that have gone, so they stay viewable. */
function history_(ss, days, special) {
  const tab = ss.getSheetByName('History'), today = today_(), limit = shift_(today, -400), keep = {};
  read_(tab).forEach(r => {
    if (r[0] >= limit) keep[r[0]] = {days: r[1] ? JSON.parse(r[1]) : null, special: r[2] ? JSON.parse(r[2]) : {}};
  });
  const live = {};
  Object.keys(special).forEach(k => { live[k.slice(0, 10)] = true; });
  Object.keys(keep).forEach(d => {
    if (d >= today) return;
    if (!(d in days) && keep[d].days) days[d] = keep[d].days;
    if (!live[d]) Object.assign(special, keep[d].special);
  });
  const next = {};
  const at = d => next[d] || (next[d] = {days: null, special: {}});
  Object.keys(days).forEach(d => { at(d).days = days[d]; });
  Object.keys(special).forEach(k => { at(k.slice(0, 10)).special[k] = special[k]; });
  const rows = Object.keys(next).filter(d => d >= limit && d <= shift_(today, 1)).sort()
    .map(d => [d, next[d].days ? JSON.stringify(next[d].days) : '', JSON.stringify(next[d].special)]);
  const later = Object.keys(keep).filter(d => d > shift_(today, 1)).length;     // seeded rows ahead of today
  if (later || JSON.stringify(read_(tab).map(r => r.slice(0, 3))) !== JSON.stringify(rows)) write_(tab, rows);
}

/* ---------- Key Events (all public) ---------- */
const FIXTURES = 'https://fixturedownload.com/feed/json/epl-';
const ARENA = 'https://www.ao-arena.com/events';
const CLUBS = {'Man Utd': ['Man United', 'Old Trafford', 'Old Trafford / Wharfside'],
  'Man City': ['Man City', 'Etihad Stadium', 'Etihad Campus']};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function get_(url, headers) {
  const r = UrlFetchApp.fetch(url, {headers: headers || {}, muteHttpExceptions: true});
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' from ' + url.split('/')[2]);
  return r.getContentText('UTF-8');
}
const london_ = (date, fmt) => Utilities.formatDate(date, 'Europe/London', fmt);
const plain_ = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&rsquo;/g, '’').replace(/&lsquo;/g, '‘').replace(/&ndash;/g, '–').replace(/&amp;/g, '&').trim();
function football_() {
  const now = new Date(), year = Number(london_(now, 'yyyy')), season = Number(london_(now, 'M')) >= 7 ? year : year - 1;
  const out = [];
  JSON.parse(get_(FIXTURES + season)).forEach(m => {
    const club = CLUBS[m.HomeTeam];
    if (!club) return;
    const ko = new Date(m.DateUtc.replace(' ', 'T'));
    const clock = minutes => london_(new Date(ko.getTime() + minutes * 60000), 'HH:mm');
    out.push({date: london_(ko, 'yyyy-MM-dd'), kind: 'football',
      title: club[0] + ' v ' + (m.AwayTeam === 'Spurs' ? 'Tottenham' : m.AwayTeam), venue: club[1],
      when: 'KO ' + clock(0) + ' · ends about ' + clock(105), stop: club[2],
      busy: 'very busy from ' + clock(-120) + ' · busiest ' + clock(105) + ' – ' + clock(165)});
  });
  if (!out.length) throw new Error('no fixtures');
  return out;
}
function arena_() {
  const first = get_(ARENA), times = {}, out = [];
  const re = /"@type": "Event",\s*"name": "([^"]+)"[\s\S]*?"startDate": "([^"]+)"/g;
  for (let m; (m = re.exec(first));) times[m[1] + '|' + m[2].slice(0, 10)] = m[2].slice(11, 16);
  const hhmm = (at, minutes) => {
    const v = (Number(at.slice(0, 2)) * 60 + Number(at.slice(3)) + minutes + 1440) % 1440;
    return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
  };
  for (let offset = 0; offset < 300; offset += 6) {
    const part = JSON.parse(get_(ARENA + '/events_ajax/' + offset + '?category=0&venue=0&team=0&per_page=6&came_from_page=event-list-page',
      {'X-Requested-With': 'XMLHttpRequest'}));
    const items = part.split('class="eventItem').slice(1);
    items.forEach(item => {
      const title = /<h3 class="title[^>]*>\s*<a [^>]*>([\s\S]*?)<\/a>/.exec(item);
      const block = /class="date">([\s\S]*?)<h3/.exec(item);
      if (!title || !block) return;
      const name = plain_(title[1]);
      if (name.indexOf('Manchester Storm') === 0) return;       // ice hockey: a small crowd
      /* a range names the month and year once, at its end: fill them in from the right */
      const found = [], part_ = /m-date__(day|month|year)">([^<]*)</g;
      for (let m; (m = part_.exec(block[1]));) found.unshift([m[1], m[2].replace(/^[\s,|]+|[\s,|]+$/g, '')]);
      let month = 0, year = 0, dates = [];
      found.forEach(f => {
        if (f[0] === 'year') year = Number(f[1]);
        else if (f[0] === 'month') month = MONTHS.indexOf(f[1].slice(0, 3).toLowerCase()) + 1;
        else if (month && year) dates.unshift(year + '-' + String(month).padStart(2, '0') + '-' + String(Number(f[1])).padStart(2, '0'));
      });
      if (dates.length === 2) {
        const span = (new Date(dates[1]) - new Date(dates[0])) / 86400000;
        if (span > 0 && span <= 4) dates = Array.from({length: span + 1}, (_, n) => shift_(dates[0], n));
      }
      dates.forEach(d => {
        const at = times[title[1].trim() + '|' + d];
        out.push({date: d, kind: 'show', title: name, venue: 'AO Arena',
          when: at ? 'Starts ' + at : 'Time not listed – usually evening', stop: 'Victoria',
          busy: at ? 'busy from ' + hhmm(at, -90) + ' · crowds out about 3 hours after the start' : ''});
      });
    });
    if (items.length < 6) break;
  }
  if (!out.length) throw new Error('no arena events');
  return out;
}
/* Sources are read at most every 12 hours; one that fails keeps what it gave last time. */
function events_(ss) {
  const cache = cacheGet_(ss, 'events') || {}, today = today_();
  if (!cache.read || Date.now() - Date.parse(cache.read) > 12 * 3600000) {
    const failed = [];
    [['football', football_], ['AO Arena', arena_]].forEach(src => {
      try { cache[src[0]] = src[1](); }
      catch (err) { failed.push(src[0]); console.warn('events: ' + src[0] + ' not read: ' + err.message); }
    });
    cache.read = new Date().toISOString();
    cache.failed = failed;
    cachePut_(ss, 'events', cache);
  }
  const manual = [];
  records_(ss, 'Events').forEach(e => e.dates.split(/[,\s]+/).filter(String).forEach(d =>
    manual.push({date: d, kind: e.kind, title: e.title, venue: e.venue, when: e.when, stop: e.stop, busy: e.busy})));
  const list = (cache.football || []).concat(cache['AO Arena'] || [], manual).filter(e => e.date >= today);
  const key = e => e.date + '|' + e.venue + '|' + e.title;
  list.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  return {read: cache.read, failed: cache.failed || [], list: list};
}

/* ---------- Metrolink vacancies (public) ---------- */
const JOBS_HOST = 'https://metrolinkjobs.current-vacancies.com';
function jobPage_(kind) {
  const url = JOBS_HOST + '/Careers/KeolisAmey%20VSP%20' + kind + '-1911';
  const page = UrlFetchApp.fetch(url), html = page.getContentText();
  const form = html.slice(html.indexOf('id="formVacancySearch"'));
  const token = /name="__RequestVerificationToken" type="hidden" value="([^"]+)"/.exec(form);
  const pageId = /InitialiseVacancySearch\([^)]*?cid,\s*(-?\d+)|InitialiseVacancySearch\([^)]*,\s*(-?\d+)\)/.exec(html);
  if (!token || !pageId) throw new Error('jobs page layout changed');
  const cookie = [].concat(page.getAllHeaders()['Set-Cookie'] || []).map(c => c.split(';')[0]).join('; ');
  const data = {ClientID: 1911, OnboardingPageID: Number(pageId[1] || pageId[2]), DynamicFields: [], SearchResultFields: [],
    CurrentPage: 1, PageSearchResults: true, SearchResultPageSize: 100, keywords: '', Locations: ['0'], 'Salary_All Salaries': ['0']};
  const out = JSON.parse(UrlFetchApp.fetch(JOBS_HOST + '/Careers/SearchVacancies', {method: 'post',
    payload: {__RequestVerificationToken: token[1], data: JSON.stringify(data), hdnNewWorld: 'True'},
    headers: {__RequestVerificationToken: token[1], Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest', Referer: url}}).getContentText());
  if (!out.OK) throw new Error('jobs search refused');
  return out.Data || [];
}
function jobs_(ss) {
  const cache = cacheGet_(ss, 'jobs') || {}, today = today_();
  if (cache.read && Date.now() - Date.parse(cache.read) < 12 * 3600000) return cache.result || null;
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  try {
    const merged = {}, seen = cache.seen || null, next = {};
    [['Internal', 'Internal'], ['External', 'Public']].forEach(k => jobPage_(k[0]).forEach(j => {
      const title = clean(j.VacancyTitle);
      const d = /(\d\d)\/(\d\d)\/(\d{4})/.exec(j.ExpiryDate || '');
      const deadline = d ? d[3] + '-' + d[2] + '-' + d[1] : '';
      if (!deadline || deadline < today) return;
      if (merged[title]) { merged[title].company = 'Metrolink (All)'; return; }
      const salary = Object.keys(j).find(x => /(^|_)Salary$/.test(x));
      merged[title] = {title: title, company: 'Metrolink (' + k[1] + ')', location: clean(j.Location),
        salary: clean(salary ? j[salary] : ''), deadline: deadline, link: clean(j.ApplyLink)};
    }));
    const list = Object.keys(merged).map(t => {
      next[t] = !seen ? '' : t in seen ? seen[t] : today;
      return Object.assign(merged[t], {new: next[t] === today});
    });
    cache.result = {scanned: today, list: list};
    cache.seen = Object.assign({}, seen, next);
  } catch (err) { console.warn('jobs not read: ' + err.message); }      // keep the previous list
  cache.read = new Date().toISOString();
  cachePut_(ss, 'jobs', cache);
  return cache.result || null;
}

/* ---------- AES-256-GCM, which Apps Script lacks. Checked against Node in tools/publish_test.js ---------- */
function aes_(key) {
  const S = new Array(256), xt = a => ((a << 1) ^ (a & 128 ? 27 : 0)) & 255;
  let p = 1, q = 1;
  do {
    p ^= xt(p);
    q ^= (q << 1) & 255; q ^= (q << 2) & 255; q ^= (q << 4) & 255; if (q & 128) q ^= 9;
    S[p] = (q ^ (q << 1 | q >> 7) ^ (q << 2 | q >> 6) ^ (q << 3 | q >> 5) ^ (q << 4 | q >> 4) ^ 0x63) & 255;
  } while (p !== 1);
  S[0] = 0x63;
  const w = Array.from(key);
  for (let i = 32, rc = 1; i < 240; i += 4) {
    let t = w.slice(i - 4, i);
    if (i % 32 === 0) { t = [S[t[1]] ^ rc, S[t[2]], S[t[3]], S[t[0]]]; rc = xt(rc); }
    else if (i % 32 === 16) t = t.map(b => S[b]);
    for (let j = 0; j < 4; j++) w[i + j] = w[i + j - 32] ^ t[j];
  }
  const s = new Array(16), n = new Array(16);
  return input => {
    for (let i = 0; i < 16; i++) s[i] = input[i] ^ w[i];
    for (let round = 1; round < 15; round++) {
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) n[c * 4 + r] = S[s[((c + r) % 4) * 4 + r]];
      for (let c = 0; c < 16; c += 4) {
        const a = n[c], b = n[c + 1], d = n[c + 2], e = n[c + 3];
        if (round < 14) {
          s[c] = xt(a) ^ xt(b) ^ b ^ d ^ e;
          s[c + 1] = a ^ xt(b) ^ xt(d) ^ d ^ e;
          s[c + 2] = a ^ b ^ xt(d) ^ xt(e) ^ e;
          s[c + 3] = xt(a) ^ a ^ b ^ d ^ xt(e);
        } else { s[c] = a; s[c + 1] = b; s[c + 2] = d; s[c + 3] = e; }
      }
      for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
    }
    return s.slice();
  };
}
function gcm_(key, iv, plain) {                       // byte arrays 0..255 -> ciphertext followed by the tag
  const enc = aes_(key), word = (b, i) => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) | 0;
  const h = enc(new Array(16).fill(0)), H = [word(h, 0), word(h, 4), word(h, 8), word(h, 12)];
  let y0 = 0, y1 = 0, y2 = 0, y3 = 0;
  const ghash = block => {
    const x = [y0 ^ word(block, 0), y1 ^ word(block, 4), y2 ^ word(block, 8), y3 ^ word(block, 12)];
    let z0 = 0, z1 = 0, z2 = 0, z3 = 0, v0 = H[0], v1 = H[1], v2 = H[2], v3 = H[3];
    for (let i = 0; i < 128; i++) {
      if (x[i >> 5] & (0x80000000 >>> (i & 31))) { z0 ^= v0; z1 ^= v1; z2 ^= v2; z3 ^= v3; }
      const low = v3 & 1;
      v3 = (v3 >>> 1) | (v2 << 31); v2 = (v2 >>> 1) | (v1 << 31); v1 = (v1 >>> 1) | (v0 << 31); v0 >>>= 1;
      if (low) v0 ^= 0xe1000000;
    }
    y0 = z0; y1 = z1; y2 = z2; y3 = z3;
  };
  const counter = n => iv.concat([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const out = new Array(plain.length);
  for (let at = 0, n = 2; at < plain.length; at += 16, n++) {
    const stream = enc(counter(n)), block = new Array(16).fill(0);
    for (let i = 0; i < 16 && at + i < plain.length; i++) block[i] = out[at + i] = plain[at + i] ^ stream[i];
    ghash(block);
  }
  const bits = plain.length * 8;
  ghash([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, bits >>> 24, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255]);
  const mask = enc(counter(1)), y = [y0, y1, y2, y3];
  return out.concat(mask.map((m, i) => m ^ ((y[i >> 2] >>> (24 - 8 * (i % 4))) & 255)));
}

const signed_ = bytes => bytes.map(b => b > 127 ? b - 256 : b);
const unsigned_ = bytes => bytes.map(b => b & 255);
/* The same envelope roster_sync.py wrote, so the app reads it unchanged. */
function seal_(payload) {
  const text = JSON.stringify(payload);
  const raw = unsigned_(Utilities.gzip(Utilities.newBlob(text, 'application/json', 'data.json')).getBytes());
  const key = unsigned_(Utilities.base64Decode(PUB_KEY));
  const iv = unsigned_(Utilities.computeHmacSha256Signature(Utilities.getUuid() + text.length, PUB_KEY)).slice(0, 12);
  return JSON.stringify({v: 1, iter: PUB_ITERATIONS, salt: PUB_SALT, iv: Utilities.base64Encode(signed_(iv)),
    data: Utilities.base64Encode(signed_(gcm_(key, iv, raw)))});
}

/* ---------- GitHub ---------- */
function github_(method, path, body) {
  const token = prop_().getProperty('github_token');
  if (!token) return null;
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO + path, {method: method, muteHttpExceptions: true,
    contentType: 'application/json', payload: body ? JSON.stringify(body) : undefined,
    headers: {Authorization: 'Bearer ' + token.trim(), Accept: 'application/vnd.github+json'}});
  const code = r.getResponseCode();
  if (code === 404 && method === 'get') return null;
  if (code >= 300) throw new Error('GitHub ' + code + ' on ' + method + ' ' + path + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
/* A single parentless commit, forced: the data branch never grows history. maps.enc is carried over. */
function push_(branch, files) {
  const source = github_('get', '/git/ref/heads/' + branch) || github_('get', '/git/ref/heads/data');
  if (!source) throw new Error('Cannot read the repository: check the script property "github_token".');
  const tree = github_('get', '/git/trees/' + source.object.sha).tree;      // a commit sha gives its tree
  const entries = tree.filter(e => e.path === 'maps.enc').map(e => ({path: e.path, mode: e.mode, type: 'blob', sha: e.sha}));
  Object.keys(files).forEach(name => entries.push({path: name, mode: '100644', type: 'blob',
    sha: github_('post', '/git/blobs', {content: files[name], encoding: 'utf-8'}).sha}));
  const made = github_('post', '/git/trees', {tree: entries});
  const commit = github_('post', '/git/commits', {message: 'roster data', tree: made.sha, parents: []});
  if (github_('get', '/git/ref/heads/' + branch)) github_('patch', '/git/refs/heads/' + branch, {sha: commit.sha, force: true});
  else github_('post', '/git/refs', {ref: 'refs/heads/' + branch, sha: commit.sha});
}

/* ---------- calendar subscriptions: one private feed per driver, built at each publish ---------- */
/* The same choice of card as the app's card() in roster.js. */
function cardFor_(body, date, duty) {
  const m = /^(TD|QR)(\d{4})$/.exec(duty);
  if (!m) return null;
  const board = +m[2][0], sp = body.special[date + '|' + m[1] + m[2].slice(1)];
  if (sp && (board >= 5 || sp[0])) return sp.slice(2);
  if (board >= 5) return null;
  let ver = null;
  body.base.forEach(b => { if (b.from <= date) ver = b; });
  return (ver && ver.cards[duty]) || null;
}
const calName_ = who => 'fivelink ' + who + ' Work Schedule';
const ICS_ZONE = ['BEGIN:VTIMEZONE', 'TZID:Europe/London',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T010000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0100', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'DTSTART:19701025T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0000', 'END:STANDARD',
  'END:VTIMEZONE'];
/* What a driver wants to see, chosen in the app: the parts of the title in their order, and the
   lines inside the entry. */
const CAL_PARTS = ['code', 'on', 'off', 'mbloc', 'paid', 'h1', 'mb', 'h2', 'sets'];
const CAL_NOTES = ['paid', 'h1', 'mb', 'h2', 'sets', 'mbloc'];
const CAL_SYMBOLS = [',', '.', '~', '(', ')', '[', ']', '<', '>', '|', '@', '/'];
/* Words are spaced; brackets, commas and full stops hug their neighbour. A bracket pair left empty
   (a duty without that detail) is dropped. "<" and ">" count as brackets only when paired. */
function calJoin(items) {
  let list = items.filter(Boolean), cut = true;
  while (cut) {
    cut = false;
    for (let i = 0; i + 1 < list.length; i++)
      if (['()', '[]', '<>'].indexOf(list[i] + list[i + 1]) >= 0) { list.splice(i, 2); cut = true; break; }
  }
  let out = '', angle = 0, glue = true;
  list.forEach((t, i) => {
    const open = t === '(' || t === '[' || (t === '<' && list.indexOf('>', i) > i);
    const close = t === ')' || t === ']' || t === ',' || t === '.' || (t === '>' && angle > 0);
    if (t === '<' && open) angle++;
    if (t === '>' && close) angle--;
    out += (glue || close ? '' : ' ') + t;
    glue = open;
  });
  return out;
}
function calOpt_(who) {
  const kept = JSON.parse(prop_().getProperty('calopt_' + who) || 'null');
  return kept || {title: ['code'], notes: CAL_NOTES};
}
const calOpts_ = () => drivers_().reduce((all, who) => { all[who] = calOpt_(who); return all; }, {});
/* One day of one driver as a calendar entry, or null for a day off. */
function dutyEntry_(body, date, code, opt) {
  if (!code || ['RD', 'ARD', 'AL', 'SL'].indexOf(code) >= 0) return null;     // days off stay empty
  const spare = /^(SP|SB)\d*_(\d\d)(\d\d)>(\d\d)(\d\d)$/.exec(code);
  let on = '', off = '', name = code, v = null;
  if (spare) {
    name = code.split('_')[0];
    on = spare[2] + ':' + spare[3];
    off = spare[4] + ':' + spare[5];
  } else {
    v = cardFor_(body, date, code);
    if (v) { on = v[0]; off = v[1]; }
  }
  const want = opt || {title: ['code'], notes: CAL_NOTES}, c = v || [];
  const span = (a, b) => a && b ? a + '>>' + b : '', sets = [c[3], c[5]].filter(Boolean).join('/');
  const part = {code: name, on: on, off: off, mbloc: c[4], paid: c[2], h1: span(c[6], c[7]), mb: span(c[7], c[8]),
    h2: span(c[8], c[9]), sets: sets ? 'Set ' + sets : ''};
  const piece = k => k.indexOf('text:') === 0 ? k.slice(5) : CAL_SYMBOLS.indexOf(k) >= 0 ? k : part[k];
  const own = k => part[k] || (k.indexOf('text:') === 0 && k.slice(5));      // more than symbols alone
  const title = want.title.some(own) ? calJoin(want.title.map(piece)) : name;
  const has = k => want.notes.indexOf(k) >= 0, notes = [], left = [];
  const set = n => !n || !has('sets') ? '' : ' · set ' + n;
  if (v) {
    if (has('paid') && v[2]) notes.push('Paid ' + v[2]);
    if (has('h1') && v[7]) notes.push('First half ' + v[6] + ' >> ' + v[7] + set(v[3])); else if (v[3]) left.push(v[3]);
    if (has('mb') && v[7] && v[8]) notes.push('Meal break ' + v[7] + ' >> ' + v[8] + (has('mbloc') && v[4] ? ' (' + v[4] + ')' : ''));
    else if (has('mbloc') && v[4]) notes.push('Meal location ' + v[4]);
    if (has('h2') && v[8]) notes.push('Second half ' + v[8] + ' >> ' + v[9] + set(v[5])); else if (v[5]) left.push(v[5]);
    if (has('sets') && left.length) notes.push('Set ' + left.join(' / '));
  }
  if (date > body.board_until) notes.push('Base roster – may change');
  const timed = /^\d\d:\d\d$/.test(on) && /^\d\d:\d\d$/.test(off);
  return {title: title, notes: notes.join('\n'),
    start: timed ? date + 'T' + on + ':00' : date,
    end: timed ? (off <= on ? shift_(date, 1) : date) + 'T' + off + ':00' : shift_(date, 1)};
}
function icsEvent_(body, who, date, code, stamp, opt) {
  const e = dutyEntry_(body, date, code, opt);
  if (!e) return [];
  const flat = v => v.replace(/[-:]/g, ''), text = v => String(v).replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
  const kind = e.start.length > 10 ? ';TZID=Europe/London:' : ';VALUE=DATE:';
  return ['BEGIN:VEVENT', 'UID:' + flat(date) + '-' + who + '@fivelink', 'DTSTAMP:' + stamp,
    'DTSTART' + kind + flat(e.start), 'DTEND' + kind + flat(e.end), 'SUMMARY:' + text(e.title)]
    .concat(e.notes ? ['DESCRIPTION:' + text(e.notes)] : [], ['END:VEVENT']);
}
/* Every day the sheet holds; days past the notice board (base roster) say they may change. */
function feeds_(body, opts) {
  const out = {}, stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), from = shift_(today_(), -90);
  const dates = Object.keys(body.days).filter(d => d >= from).sort();
  body.people.forEach((p, k) => {
    let lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FiveLink//Duties//EN', 'METHOD:PUBLISH',
      'X-WR-CALNAME:' + calName_(p.id), 'X-WR-TIMEZONE:Europe/London',
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'].concat(ICS_ZONE);
    dates.forEach(d => { lines = lines.concat(icsEvent_(body, p.id, d, String(body.days[d][k] || '').trim(), stamp, (opts || {})[p.id])); });
    out[p.id] = lines.concat('END:VCALENDAR', '').join('\r\n');
  });
  return out;
}
/* Whoever has the address can read that driver's duties, so it carries a key nobody can guess. */
const calKey_ = who => Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature('cal|' + who, SECRET)).slice(0, 32);
function calendar_(who, key) {
  if (key !== calKey_(who)) return ContentService.createTextOutput('Not found.');
  const feed = (cacheGet_(dataSheet_(), 'ics') || {})[who];
  return ContentService.createTextOutput(feed || 'Not ready yet.').setMimeType(ContentService.MimeType.ICAL);
}

/* ---------- every 15 minutes ---------- */
function publish() {
  try { publish_(false); console.log(syncCalendars_(150000)); }
  catch (err) {
    const props = prop_();
    if (Date.now() - Number(props.getProperty('pub_err_at') || 0) > 6 * 3600000) {
      props.setProperty('pub_err_at', String(Date.now()));
      MailApp.sendEmail(NOTIFY, '[FiveLink] App data is not being updated', String(err.message || err));
    }
    throw err;
  }
}
/* ---------- real Google calendars, one per driver who asked, shared read only ----------
   Needs the "Google Calendar API" service (editor: Services +). Without it nothing here runs. */
const calendarOn_ = () => typeof Calendar !== 'undefined';
const WANT_DAYS_BACK = 14;
function wanted_(body, opts) {
  const out = {}, from = shift_(today_(), -WANT_DAYS_BACK);
  body.people.forEach((p, k) => {
    out[p.id] = {};
    Object.keys(body.days).filter(d => d >= from).forEach(d => {
      const e = dutyEntry_(body, d, String(body.days[d][k] || '').trim(), (opts || {})[p.id]);
      if (e) out[p.id][d] = [e.title, e.start, e.end, e.notes];
    });
  });
  return out;
}
/* The same day always has the same id, so writing it twice never doubles it. */
const eventId_ = (who, date) => 'fl' + date.replace(/-/g, '') +
  who.split('').map(c => c.charCodeAt(0).toString(16)).join('');
function eventBody_(id, w) {
  const at = v => v.length > 10 ? {dateTime: v, timeZone: 'Europe/London'} : {date: v};
  return {id: id, status: 'confirmed', summary: w[0], description: w[3], start: at(w[1]), end: at(w[2])};
}
/* Writes only what changed. A first filling may take several runs: it stops at the time budget. */
function syncCalendars_(budget) {
  if (!calendarOn_()) return 'calendar service not added';
  const props = prop_(), ss = dataSheet_(), started = Date.now(), from = shift_(today_(), -WANT_DAYS_BACK);
  let wanted = null, written = 0, left = 0;
  drivers_().forEach(who => {
    const cal = props.getProperty('cal_' + who);
    if (!cal) return;
    wanted = wanted || cacheGet_(ss, 'gwant') || {};
    const want = wanted[who];
    if (!want) return;
    const state = cacheGet_(ss, 'gcal_' + who) || {};
    let touched = false, broken = false;
    const todo = Object.keys(Object.assign({}, state, want)).sort()
      .filter(d => (want[d] ? JSON.stringify(want[d]) : '') !== (state[d] || ''));
    todo.forEach(d => {
      if (!want[d] && d < from) { delete state[d]; touched = true; return; }     // old entries stay
      if (broken || Date.now() - started > budget) { left++; return; }
      const id = eventId_(who, d);
      try {
        if (!want[d]) {
          try { Calendar.Events.remove(cal, id); } catch (err) { if (!/not found|deleted/i.test(err.message)) throw err; }
          delete state[d];
        } else {
          const ev = eventBody_(id, want[d]);
          if (state[d]) Calendar.Events.update(ev, cal, id);
          else try { Calendar.Events.insert(ev, cal); }
               catch (err) { if (!/already exists|duplicate/i.test(err.message)) throw err; Calendar.Events.update(ev, cal, id); }
          state[d] = JSON.stringify(want[d]);
        }
        written++; touched = true;
      } catch (err) { broken = true; left++; console.warn('calendar ' + who + ' ' + d + ': ' + err.message); }
    });
    if (touched) cachePut_(ss, 'gcal_' + who, state);
  });
  return written + ' calendar entries written' + (left ? ', ' + left + ' to go' : '');
}
function gcalStatus_(q) {
  return {email: prop_().getProperty('calmail_' + q.who) || '', name: calName_(q.who), available: calendarOn_(),
    opt: calOpt_(q.who)};
}
function gcalUnshare_(cal, email) {
  try { Calendar.Acl.remove(cal, 'user:' + email); } catch (err) { if (!/not found/i.test(err.message)) throw err; }
}
/* A logged-in driver can only ever share their own calendar. */
function gcalJoin_(q) {
  assertWriter_();
  const email = String(q.email || '').trim().toLowerCase(), props = prop_();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email)) return {error: 'That does not look like an email address.'};
  if (!calendarOn_()) return {error: 'Calendars are not switched on yet.'};
  let cal = props.getProperty('cal_' + q.who);
  if (!cal) {
    cal = Calendar.Calendars.insert({summary: calName_(q.who), timeZone: 'Europe/London'}).id;
    props.setProperty('cal_' + q.who, cal);
  } else Calendar.Calendars.patch({summary: calName_(q.who)}, cal);
  const old = props.getProperty('calmail_' + q.who);
  if (old && old !== email) gcalUnshare_(cal, old);
  try { Calendar.Acl.insert({role: 'reader', scope: {type: 'user', value: email}}, cal); }
  catch (err) { console.warn('share ' + q.who + ': ' + err.message); return {error: 'Google would not share with that address. It must be a Google account.'}; }
  props.setProperty('calmail_' + q.who, email);
  return gcalStatus_(q);
}
/* Kept now, written to the calendar by the next publish. */
function gcalOptions_(q) {
  assertWriter_();
  const pick = (list, all) => (Array.isArray(list) ? list : []).filter((k, i) => all.indexOf(k) >= 0 && list.indexOf(k) === i);
  const tidy = k => String(k).indexOf('text:') === 0 ? 'text:' + String(k).slice(5).replace(/\s+/g, ' ').trim().slice(0, 40) : k;
  const title = (Array.isArray(q.title) ? q.title : []).map(tidy).filter((k, i) => CAL_SYMBOLS.indexOf(k) >= 0 ||
    (String(k).indexOf('text:') === 0 && k.length > 5) ||
    (CAL_PARTS.indexOf(k) >= 0 && q.title.indexOf(k) === i)).slice(0, 30);     // symbols and texts may repeat
  prop_().setProperty('calopt_' + q.who, JSON.stringify({title: title, notes: pick(q.notes, CAL_NOTES)}));
  return gcalStatus_(q);
}
function gcalLeave_(q) {
  assertWriter_();
  const props = prop_(), cal = props.getProperty('cal_' + q.who), email = props.getProperty('calmail_' + q.who);
  if (calendarOn_() && cal && email) gcalUnshare_(cal, email);
  props.deleteProperty('calmail_' + q.who);
  return gcalStatus_(q);
}

function publish_(force) {
  assertWriter_();
  const props = prop_(), busy = CacheService.getScriptCache(), started = Date.now();
  if (busy.get('publishing')) return 'already running';
  busy.put('publishing', '1', 360);
  try {
    const ss = dataSheet_(), branch = props.getProperty('publish_branch') || 'data-test';
    const info = {contacts: records_(ss, 'Contacts'), codes: records_(ss, 'Codes')};
    const state = JSON.parse(props.getProperty('pub_state') || '{}');
    const teams = users_(ss);
    const hash = v => Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(v), Utilities.Charset.UTF_8));
    /* The team sheet also holds "Usage", written at every app open: compare its duties, not its
       date of change. */
    const team_ss = SpreadsheetApp.openById(TEAM_SHEET);
    const duties = ['Roster Duty', 'Manual', 'Log'].map(n => team_ss.getSheetByName(n))
      .map(tab => tab ? tab.getDataRange().getDisplayValues() : null);
    const own = hash([info, records_(ss, 'Events'), branch, PUB_SALT, PUB_KEY, teams, source_(), duties,
      ss.getSheetByName('Lines') ? plan_(ss) : null, calOpts_(),
      (tab => tab ? read_(tab) : null)(ss.getSheetByName(CARD_LIST))]);
    const age = (started - (state.published || 0)) / 3600000;
    /* the card tabs are slow to read: skip it all while nothing has changed */
    const touched = DriveApp.getFileById(MY_SHEET).getLastUpdated().getTime() > (state.read || 0);
    if (!force && !touched && own === state.own && state.day === today_() && age < 12) return 'nothing touched';
    const cards = readCards_();
    let logError = null;                        // a fault in the Log must not stop the app's data
    if (ss.getSheetByName('Lines'))
      try { locked_(() => logRefresh_(cards)); } catch (err) { logError = err; }
    const team = readTeam_();
    history_(ss, team.days, cards.special);
    const monday = (new Date(today_() + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const body = {me: OWNER, people: team.people, days: team.days, base: cards.base, special: cards.special,
      board_until: shift_(today_(), 20 - monday), teams: teams, hk_team: Object.keys(teams), profiles: {}, info: info};
    const vacancies = jobs_(ss), coming = events_(ss);
    try { cachePut_(ss, 'ics', feeds_(body, calOpts_())); } catch (err) { console.warn('calendars not built: ' + err.message); }
    try { cachePut_(ss, 'gwant', wanted_(body, calOpts_())); } catch (err) { console.warn('calendar days not built: ' + err.message); }
    const digest = hash([body, vacancies, coming.list, coming.failed, PUB_KEY, branch]);
    const changed = digest !== state.digest;
    if (force || changed || age >= 12) {
      body.checked = new Date().toISOString().slice(0, 19) + '+00:00';
      push_(branch, {'roster.enc': seal_(body), 'jobs.json': JSON.stringify(vacancies), 'events.json': JSON.stringify(coming)});
      state.published = started;
      state.digest = digest;
    }
    Object.assign(state, {read: started, own: own, day: today_()});
    props.setProperty('pub_state', JSON.stringify(state));
    const result = (state.published === started ? 'published to ' + branch : 'unchanged') + ' · ' + team.people.length + ' drivers, ' +
      Object.keys(team.days).length + ' days, ' + Object.keys(cards.special).length + ' special cards, ' +
      coming.list.length + ' events (failed: ' + (coming.failed.join(', ') || 'none') + '), ' +
      (vacancies ? vacancies.list.length : 'no') + ' jobs · ' + Math.round((Date.now() - started) / 1000) + ' s';
    console.log(result);
    if (logError) throw new Error('App data ' + result + ', but the Log tab was not updated: ' + logError.message);
    return result;
  } finally { busy.remove('publishing'); }
}

/* ---------- from the server, with the admin key: first filling, test runs, the switch over ---------- */
function admin_(q) {
  if (q.key !== ADMIN_KEY) return {error: 'Not allowed.'};
  if (!prop_().getProperty('data_sheet')) return {error: 'Run setupPublish in the editor first.'};
  if (q.what === 'cascade_note') {                   // what the server last did, for the driver to see
    prop_().setProperty('cascadenote_' + q.who, String(q.note).slice(0, 200));
    return {ok: true};
  }
  if (q.what === 'cascade') {                        // locked logins: only the server's private key opens them
    const all = prop_().getProperties(), logins = {};
    Object.keys(all).filter(k => k.indexOf('cascade_') === 0).forEach(k => { logins[k.slice(8)] = JSON.parse(all[k]); });
    return {logins: logins};
  }
  if (q.what === 'seed') {
    const ss = dataSheet_(), done = [];
    Object.keys(q.tabs || {}).forEach(name => {       // fills empty tabs only: nothing typed is overwritten
      const tab = ss.getSheetByName(name);
      if (!DATA_TABS[name] || tab.getLastRow() > 1) return;
      write_(tab, q.tabs[name]);
      done.push(name);
    });
    Object.keys(q.cache || {}).forEach(k => { if (!cacheGet_(ss, k)) { cachePut_(ss, k, q.cache[k]); done.push(k); } });
    return {seeded: done};
  }
  if (q.what === 'branch') {
    if (['data', 'data-test'].indexOf(q.branch) < 0) return {error: 'Unknown branch.'};
    prop_().setProperty('publish_branch', q.branch);
    return {branch: q.branch};
  }
  if (q.what === 'publish') return {result: publish_(true), calendars: syncCalendars_(150000)};
  if (q.what === 'cards') return locked_(() => putCards_(q));
  if (q.what === 'buildLog') return locked_(() => buildLog_(q));
  if (q.what === 'checkLog') return checkLog_();
  if (q.what === 'readLog') return readLog_(q);
  if (q.what === 'moveUsage') return locked_(moveUsage_);
  if (q.what === 'addRows') return locked_(() => addRows_(q));
  if (q.what === 'source') {
    if (['tables', 'log'].indexOf(q.source) < 0) return {error: 'Unknown source.'};
    prop_().setProperty('source', q.source);
    if (q.source === 'log') {
      const t = plainTeam_(), sample = t.ss.getSheetByName('Log sample');
      if (sample) t.ss.deleteSheet(sample);
    }
    return {source: q.source};
  }
  return {error: 'Unknown request.'};
}

