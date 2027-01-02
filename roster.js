/* Duty lookup and team roster tabs. The data is published encrypted on the repo's
   `data` branch by roster_sync.py; it is decrypted here with the passcode and kept
   (still encrypted) on the phone, so both tabs also work with no signal. */
(function(){
const URL_ = 'https://raw.githubusercontent.com/laurenceyuwb/fivelink/data/roster.enc';
const JOBS_URL = URL_.replace('roster.enc', 'jobs.json');
const EVENTS_URL = URL_.replace('roster.enc', 'events.json');
const MAPS_URL = URL_.replace('roster.enc', 'maps.enc');
/* The owner's Google Apps Script. Set at build time; until then there is no login or editing
   and the passcode works as before. */
const API = '__WEB_APP__'.startsWith('https://') ? '__WEB_APP__' : '';
const OFF = ['RD','ARD','AL','SL'], UNKNOWN = ['OS','E','L','M','D','SP'];
const store = {
  get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
  set(k,v){ try{ localStorage.setItem(k,v); }catch(e){} },
  del(k){ try{ localStorage.removeItem(k); }catch(e){} }
};
let R = null, blob = store.get('fivelink-roster'), pass = store.get('fivelink-pass');
let msg = '', tab = store.get('fivelink-tab') || 'duty';
let teamDate = today(), lookDate = today(), lookDuty = '';
/* One day for My Duty and HK Team: choosing it on either chooses it on both. */
const choose = d => { teamDate = lookDate = d; };
let seenToday = today(), open = {}, mode = store.get('fivelink-team') || 'day';
let person = null, openDays = {};          // Team > Driver: whose week, and which days are unfolded
let listMode = store.get('fivelink-duty-view') === 'list', editing = null, bulk = null, comparing = false, swap = null, timeline = store.get('fivelink-duty-view') === 'time';
let session = JSON.parse(store.get('fivelink-session') || 'null');      // {who, token}
let names = JSON.parse(store.get('fivelink-names') || '[]');
let jobs = JSON.parse(store.get('fivelink-jobs') || 'null');
let coming = JSON.parse(store.get('fivelink-events') || 'null');
let infoPage = store.get('fivelink-info-page') || 'events', later = false;
let adminPage = store.get('fivelink-admin-page') || 'cards';

function iso(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function today(){ return iso(new Date()); }
/* The earliest day whose duty may still change: a day closes at 03:00 the next morning. */
function openDay(){ return iso(new Date(Date.now() - 3*3600e3)); }
/* Nothing before this week is shown (older rosters are still kept in the data). Counted from the
   open day, so Sunday stays reachable until 03:00 on Monday. */
function firstDay(){ const d = openDay(); return shift(d, -((new Date(d+'T12:00:00').getDay()+6)%7)); }
function shift(s,n){ const d = new Date(s+'T12:00:00'); d.setDate(d.getDate()+n); return iso(d); }
function nice(s){ return new Date(s+'T12:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric'}); }
function mins(t){ const m = /^(\d\d?):(\d\d)/.exec(t||''); return m ? +m[1]*60 + +m[2] : null; }
function hm(m){ return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`; }
function span(a,b){ return mins(a)===null||mins(b)===null ? '' : `${a}–${b}`; }

/* ---------------------------------------------------------------- crypto */
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function unseal(text, password){
  const j = JSON.parse(text);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({name:'PBKDF2', hash:'SHA-256', salt:bytes(j.salt), iterations:j.iter},
    base, {name:'AES-GCM', length:256}, false, ['decrypt']);
  const gz = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(j.iv)}, key, bytes(j.data));
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}
async function decrypt(text, password){
  const data = await unseal(text, password);
  const me = store.get('fivelink-me');                 // the profile chosen on this phone
  data.owner = data.me;
  data.me = data.people.some(p => p.id === me) ? me : '';
  applyPending(data);
  overlay(data);
  return data;
}
/* Duties saved from this phone stay shown until something newer says what the sheet holds: newer
   published data, a later direct read, or 45 minutes (the server looks every 30 and publishes only
   what differs, so by then silence means the published copy is right). */
function applyPending(data){
  const list = JSON.parse(store.get('fivelink-pending') || '[]').filter(p => p.at > data.checked &&
    Date.now() - Date.parse(p.at) < 45*60e3 &&
    !(known && known.who === p.who && known.days[p.date] && known.at > Date.parse(p.at)));
  list.forEach(p => { const k = data.people.findIndex(x => x.id === p.who);
    if (data.days[p.date] && k >= 0) data.days[p.date][k] = p.duty; });
  store.set('fivelink-pending', JSON.stringify(list));
}
async function call(body, ms){
  const signal = AbortSignal.timeout ? AbortSignal.timeout(ms || 45000) : undefined;   // a weak signal must not hang
  const r = await fetch(API, {method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body:JSON.stringify(body), signal});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
/* Tells the script a logged-in driver has the app open (tab "Usage"); at most once in 10 minutes. */
async function ping(){
  if (!API || !session || !navigator.onLine) return;
  const [who, at] = (store.get('fivelink-seen') || '').split(' ');
  if (who === session.who && Date.now() - Number(at) < 10*60e3) return;
  const mine = session.who;
  store.set('fivelink-seen', mine + ' ' + Date.now());
  try{ await call({op:'seen', who:mine, token:session.token}, 20000); }catch(e){}
}
/* Vacancies are public, so they are published unencrypted and need no passcode. */
async function loadJobs(){
  try{
    const r = await fetch(JOBS_URL + '?t=' + Date.now(), {cache:'no-store'});
    if (!r.ok) return;
    jobs = await r.json(); store.set('fivelink-jobs', JSON.stringify(jobs)); paint();
  }catch(e){}
}
async function fetchBlob(){
  const r = await fetch(URL_ + '?t=' + Date.now(), {cache:'no-store'});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
let busy = false;
async function refresh(){
  if (busy) return;
  busy = true;
  try{
    const fresh = await fetchBlob();
    if (fresh !== blob){
      let changed = false;
      if (pass){
        try{ R = await decrypt(fresh, pass); }
        catch(e){ changed = true; R = pass = null; store.del('fivelink-pass'); }
      }
      blob = fresh; store.set('fivelink-roster', blob);
      if (changed){ msg = API ? 'Please log in again.' : 'The passcode has changed – enter the new one.'; busy = false; return paint(); }
    }
    msg = '';
  }catch(e){ msg = 'Could not update – showing the copy saved on this phone.'; }
  busy = false;
  paint();
  flush(); learn();
}
async function sha(text){
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2,'0')).join('');
}
async function unlock(password, typed){
  try{
    if (!blob){ blob = await fetchBlob(); store.set('fivelink-roster', blob); }
  }catch(e){ msg = 'No data yet – connect to the internet once.'; return paint(); }
  try{ R = await decrypt(blob, password); }
  catch(e){
    try{ const fresh = await fetchBlob(); R = await decrypt(fresh, password); blob = fresh; store.set('fivelink-roster', blob); }
    catch(e2){ msg = 'Wrong passcode.'; return paint(); }
  }
  pass = password; store.set('fivelink-pass', pass); msg = '';
  /* a typed passcode that is also one driver's password signs that driver in: no second prompt */
  if (typed && !R.me && R.profiles){
    const hex = await sha(password), who = Object.keys(R.profiles).find(id => R.profiles[id] === hex);
    if (who){ R.me = who; store.set('fivelink-me', who); }
  }
  paint(); refresh();
}

/* ---------------------------------------------------------- duty look-up */
/* A card's row as published: CARD_COLS, then for baseline cards PLACE_COLS (Publish.gs). */
const pack = (v, src, printed, warn) => whole({on:v[0], off:v[1], paid:v[2], set1:v[3], mbLoc:v[4], set2:v[5],
  h1s:v[6], h1f:v[7], h2s:v[8], h2f:v[9], drive:v[10], type:v[11], dt:v[16], ndt:v[17], depot:v[18],
  at: v[19] ? {s1:v[19], takeT:v[20], takeAt:v[21], end1:v[22], mbT:v[23], mbAt:v[24], s2:v[25], handT:v[26], handAt:v[27], end2:v[28]} : null,
  legs: parseLegs(v[29]), src, printed, warn});
/* Non-driving and the driving share are of the whole day at work, sign on to sign off, the unpaid 30
   minutes included: the app is about where a driver is and when, not about pay (user 2027-01-02). The
   card's own figures are kept, so they read exactly as LBCScheduler wrote them; only older rows that
   still count paid time alone are worked out here. */
function whole(d){
  const on = mins(d.on), off = mins(d.off), drive = mins(d.dt);
  if (on === null || off === null || drive === null) return d;
  const day = (off - on + 1440) % 1440;
  if (day < drive || !day) return d;
  const rest = day - drive;
  if (mins(d.ndt) === rest) return d;
  d.ndt = `${String(Math.floor(rest/60)).padStart(2,'0')}:${String(rest%60).padStart(2,'0')}`;
  d.drive = String(Math.round(drive*1000/day)/10);
  return d;
}
function parseLegs(text){
  try{ const l = JSON.parse(text); return Array.isArray(l) && l.some(x => x[0] === 'drive') ? l : null; }catch(e){ return null; }
}
/* Same rule as columns C–J of the roster sheet. */
function card(date, duty){
  const m = /^(TD|QR)(\d{4})$/.exec(duty);
  if (!m) return null;
  const board = +m[2][0], sp = R.special[`${date}|${m[1]}${m[2].slice(1)}`];
  if (sp && (board >= 5 || sp[0])){
    const how = sp[0]==='manual' ? 'entered by hand' : sp[0] ? 'card ' + sp[0] : 'read by OCR';
    return pack(sp.slice(2), `Special card (${how})`, sp[1] !== duty ? sp[1] : '',
      sp[0] ? '' : 'Read automatically from a picture – check it against the paper card.');
  }
  if (board >= 5) return null;
  let ver = null;
  R.base.forEach(b => { if (b.from <= date) ver = b; });
  const v = ver && ver.cards[duty];
  return v ? pack(v, `Baseline card from ${nice(ver.from)}`, '', '') : null;
}
/* Leave (AL, SL, ARD) is shown as it is on a driver's own My Duty, and as RD on HK Team. An edit box
   starts empty, with the duty now held as its grey hint; left empty, nothing changes. */
const LEAVE = /^(AL|SL|ARD)$/i;
const shown = c => LEAVE.test((c||'').trim()) ? 'RD' : c;
const typed = (v, was) => v || was;
function info(date, code, own){
  const c = ((own ? code : shown(code))||'').trim();
  if (!c) return {code:'—', kind:'none'};
  if (OFF.includes(c)) return {code:c, kind:'off'};
  if (UNKNOWN.includes(c)) return {code:c, kind:'work', tbc:true, note:'TBC – duty number not out yet'};   // as on My Roster: no times
  const t = /^(SP|SB)\d*_(\d\d)(\d\d)>(\d\d)(\d\d)$/.exec(c);
  if (t){
    const on = `${t[2]}:${t[3]}`, off = `${t[4]}:${t[5]}`;
    const paid = hm((mins(off) - mins(on) + 1440) % 1440 - 30);
    return {code:`${c.split('_')[0]}_${on}>${off}`, kind:'work',
            d:{on, off, paid, src: t[1]==='SB' ? 'Standby – times from the roster' : 'Spare – times from the roster'}};
  }
  const d = card(date, c);
  return {code:c, kind:'work', d, note: d ? '' : 'No card for this duty on this date'};
}
function times(i){
  if (i.kind==='off') return '<div class="dtimes" style="color:var(--red)">Off</div>';
  const d = i.d;
  if (i.tbc) return '<div class="dtimes">TBC</div>';
  if (!d) return '';
  if (d.h1f && d.h2s) return `<div class="dtimes"><div><small>1st</small>${span(d.on,d.h1f)}</div><div><small>2nd</small>${span(d.h2s,d.off)}</div></div>`;
  return `<div class="dtimes"><div>${span(d.on,d.off)}</div>${d.paid?`<div><small>Paid ${esc(d.paid)}</small></div>`:''}</div>`;
}
function grid(i){
  const d = i.d;
  if (!d) return i.note ? `<div class="dsrc" style="padding-top:12px;border-top:1px solid var(--line)">${esc(i.note)}</div>` : '';
  const cell = (k,v) => `<div><span>${k}</span><b>${esc(v||'—')}</b></div>`;
  return `<div class="dgrid">${
    cell('Sign On',d.on)}${cell('Sign Off',d.off)}${cell('Paid Time',d.paid)}${
    cell('1st Set',d.set1)}${cell('2nd Set',d.set2)}${cell('MB Location',d.mbLoc)}${
    cell('1st Half',span(d.h1s,d.h1f))}${cell('2nd Half',span(d.h2s,d.h2f))}${cell('MB Time',span(d.h1f,d.h2s))}${
    cell('Driving %',d.drive)}${cell('Driving Time',d.dt)}${cell('Non-driving',d.ndt)}</div>
    <div class="dsrc">${esc(d.src)}${d.printed?` · printed as ${esc(d.printed)}`:''}</div>${
    d.warn?`<div class="dwarn" style="margin:0 14px 12px">${esc(d.warn)}</div>`:''}`;
}

/* ------------------------------------------------------------------ views */
function freshness(){
  if (!R) return '';
  const at = new Date(R.checked), old = Date.now() - at > 36*3600e3;
  return `${msg?`<div class="dwarn">${esc(msg)}</div>`:''}${
    old?'<div class="dwarn">This data is more than a day old – check the notice board.</div>':''}
    <div class="dfoot">Synced ${esc(at.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}
    ${tab==='info' && infoPage==='jobs'?'':'· read automatically from photos, so check the paper roster if in doubt'}</div>`;
}
function lockView(){
  if (API) return `<div class="lock"><p>Log in to see duties.</p><button type="button" data-act="login">Log in</button>${
    msg?`<div class="dwarn">${esc(msg)}</div>`:''}</div>`;
  return `<form class="lock"><p>Enter the passcode to see duties. You only need to do this once on this phone.</p>
    <input type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" placeholder="Passcode">
    <button type="submit">Unlock</button>${msg?`<div class="dwarn">${esc(msg)}</div>`:''}</form>`;
}
function modeBar(){
  const b = (m,l) => `<button data-mode="${m}" class="${mode===m?'on':''}">${l}</button>`;
  return `<div class="dmode">${b('day','Day')}${b('week','Week')}${b('driver','Driver')}</div>`;
}
const monday = d => shift(d, -((new Date(d+'T12:00:00').getDay()+6)%7));
const short = (d,o) => new Date(d+'T12:00:00').toLocaleDateString('en-GB',o);
/* The seven days around teamDate, and the controls to move between weeks (Week and Driver). */
function weekDates(d = teamDate){ return [0,1,2,3,4,5,6].map(n => shift(monday(d),n)); }
function weekBar(d){
  const dates = weekDates(d), start = dates[0], t = today();
  const step = (to,l,label,off) => `<button type="button" data-date="${to}" class="wstep" aria-label="${label}" ${off?'disabled':''}>${l}</button>`;
  return `<div class="wrange">${step(shift(start,-7),'‹','Previous week', start <= firstDay())}
    <button type="button" data-date="${t}" class="wlabel" title="This week">${short(start,{day:'numeric',month:'short'})} – ${short(dates[6],{day:'numeric',month:'short'})}</button>
    ${step(shift(start,7),'›','Next week')}</div>`;
}
/* One driver's week, a card a day, with the week's paid time. */
function driverView(){
  const team = mates().map(m => m.p);
  const who = team.some(p => p.id === person) ? person : (team.find(p => p.id === R.me) || team[0]).id;
  const k = R.people.findIndex(p => p.id === who), t = today(), dates = weekDates();
  const rows = dates.map(d => ({d, i:info(d, R.days[d] ? R.days[d][k] : '')}));
  let total = 0, unknown = 0;
  rows.forEach(({i}) => {
    if (i.kind !== 'work') return;
    const paid = mins(i.d && i.d.paid);
    if (paid === null) unknown++; else total += paid;
  });
  const cards = rows.map(({d,i}) => {
    const x = i.d;
    const when = i.kind==='off' ? '<div class="dtimes" style="color:var(--red)">Off</div>' : !x ? times(i) : `<div class="dtimes">${
      x.h1f && x.h2s ? `<div><small>1st</small>${span(x.on,x.h1f)}</div><div><small>2nd</small>${span(x.h2s,x.off)}</div>` : `<div>${span(x.on,x.off)}</div>`}${
      x.paid?`<div><small>Paid ${esc(x.paid)}</small></div>`:''}</div>`;
    return `<div class="drow${d===t?' today':''}${redDay(d)?' hol':''}">
      <button class="dhead" data-more="${d}" aria-expanded="${!!openDays[d]}">
        <span class="ddate"><small>${short(d,{weekday:'short',day:'numeric',month:'short'})}</small>
        <span class="dcode${i.kind==='off'?' off':''}">${esc(i.code)}</span></span>${when}</button>
      ${openDays[d] && i.kind==='work' ? grid(i) : ''}</div>`;
  }).join('');
  const later = R.board_until && dates[6] > R.board_until;
  return `<div class="dbar">${modeBar()}
    <div class="plist">${team.map(p => `<button type="button" data-pick="${esc(p.id)}" class="${p.id===who?'on':''}">${esc(p.id)}</button>`).join('')}</div>
    ${weekBar()}</div>
    ${later?'<div class="dwarn">Days beyond the notice board come from the base roster and may change.</div>':''}
    <div class="dsum">${esc(who)} · Paid total <b class="w">${hm(total)}</b>${unknown?` · ${unknown} ${unknown>1?'duties':'duty'} without paid time`:''}</div>
    ${cards}${freshness()}`;
}
function weekView(){
  const t = today(), dates = weekDates();
  const week = dates.map(d => R.days[d]);
  const cell = (date, code) => {
    const i = info(date, code);
    if (i.kind==='none') return '<span>—</span>';
    if (i.kind==='off') return `<span class="x">${esc(i.code)}</span>`;
    const name = /^(SP|SB)\d*_/.test(code) ? code.slice(0,2) : code;
    return `<span>${esc(name)}</span>${i.d?`<small>${esc(i.d.on)}</small><small>${esc(i.d.off)}</small>`:i.tbc?'<small>TBC</small>':''}`;
  };
  const rows = dates.map((d,n) => `<tr class="${d===t?'now':''}${R.board_until && d > R.board_until?' guess':''}${redDay(d)?' hol':''}">
    <th><button data-day="${d}">${short(d,{weekday:'short'})}<small>${short(d,{day:'numeric',month:'short'})}</small></button></th>${
    mates().map(({p,k}) => `<td class="${p.id===R.me?'me':''}"><button data-day="${d}" data-who="${esc(p.id)}">${
      week[n] ? cell(d, week[n][k]) : '<span>—</span>'}</button></td>`).join('')}</tr>`).join('');
  const later = R.board_until && dates[6] > R.board_until;
  return `<div class="dbar">${modeBar()}${weekBar()}</div>
    ${later?'<div class="dwarn">Faded days are beyond the notice board (base roster) and may change.</div>':''}
    <table class="week"><thead><tr><th></th>${mates().map(({p}) => `<th class="${p.id===R.me?'me':''}">${esc(p.id)}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table>${freshness()}`;
}
function teamView(){
  if (mode === 'week') return weekView();
  if (mode === 'driver') return driverView();
  const day = R.days[teamDate];
  const later = day && R.board_until && teamDate > R.board_until;
  let body = '<div class="dsum">No roster for this date in the sheet.</div>';
  if (day) body = (later ?
    '<div class="dwarn" style="margin:0 0 10px">Beyond the notice board: these come from the base roster and may change.</div>' : '') +
    dayChart(mates().map(({p,k}) => ({p, i:info(teamDate, day[k])})));
  return `<div class="dbar">${modeBar()}${weekNav(teamDate)}</div>${body}${freshness()}`;
}
/* Team Day: one bar a driver on a 04:00 to 04:00 line (wider if a duty starts earlier or ends later),
   a dashed line at the time now, and the meal breaks that put drivers in the same place. */
const PLACES = {VIC:'Victoria', QRD:'Queens Road', TRD:'Trafford', DCF:'Deansgate-Castlefield', PIC:'Piccadilly'};
const clock = m => `${String(Math.floor(m/60)%24).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
const after = (t, from) => { const m = mins(t); return m === null ? null : m < from ? m + 1440 : m; };
function axis(rows){
  const bars = rows.map(r => {
    const d = r.i.kind==='work' && r.i.d;
    const a = d ? mins(d.on) : null;
    return {...r, d, a, z: a === null ? null : after(d.off, a + 1)};
  });
  const timed = bars.filter(b => b.a !== null && b.z !== null);
  const lo = Math.min(240, ...timed.map(b => Math.floor(b.a/60)*60));
  const hi = Math.max(1680, ...timed.map(b => Math.ceil(b.z/60)*60));
  const at = m => ((m - lo) / (hi - lo) * 100).toFixed(2);
  const marks = [];
  for (let m = 240; m <= hi; m += 240) if (m >= lo) marks.push(`<span style="left:${at(m)}%">${clock(m).slice(0,2)}</span>`);
  const uh = [360, 1320];                                     // unsocial hours: before 06:00, after 22:00
  marks.splice(1, 0, ...uh.map(m => `<span class="uh" style="left:${at(m)}%">${clock(m).slice(0,2)}</span>`));   // not first or last: those hug the edges
  return {bars, lo, hi, at, marks:marks.join(''), uh:uh.map(m => `<i class="uhl" style="left:${at(m)}%"></i>`).join('')};
}
const gbar = (b, at) => `<span class="gbar" style="left:${at(b.a)}%;width:${(at(b.z) - at(b.a)).toFixed(2)}%"><b>${esc(b.i.code.split('_')[0])}</b><small>${esc(b.d.on)}–${esc(b.d.off)}</small></span>`;
function dayChart(rows){
  const {bars, lo, hi, at, marks, uh} = axis(rows);
  const line = b => {
    const {p, i} = b;
    const inside = b.a !== null && b.z !== null
      ? gbar(b, at)
      : `<span class="gnone${i.kind==='off'?' off':''}">${i.kind==='off' ? 'Rest day' : i.kind==='none' ? '—' : esc(i.code) + (i.tbc ? ' · TBC' : ' · no times')}</span>`;
    return `<button class="grow${p.id===R.me?' me':''}" data-person="${esc(p.id)}" aria-expanded="${!!open[p.id]}">
      <b class="gwho">${esc(p.id)}</b><span class="gtrack">${inside}${uh}<i class="gnl"></i></span></button>${
      open[p.id] && i.kind==='work' ? `<div class="gmore">${grid(i)}</div>` : ''}`;
  };
  const order = [...bars].sort((a,b) => (a.i.kind==='off') - (b.i.kind==='off'));      // rest days sink to the bottom
  const meet = together(bars), chart = `<div class="gantt" data-date="${teamDate}" data-lo="${lo}" data-hi="${hi}">
    <div class="ghours">${marks}</div>
    <div class="grows">${order.map(line).join('')}<i class="gnow" hidden><small></small></i></div>
  </div>`;
  return meet.mine ? meet.html + chart : chart + meet.html;      // first if I am in it
}
/* One of us taking a tram from another of us: the giver's card names the duty that relieves them. */
function handovers(bars){
  const out = [];
  bars.forEach(a => ((a.d && a.d.legs) || []).forEach(l => {
    if (l[0] !== 'drive' || !l[7]) return;
    const b = bars.find(x => x !== a && x.i.code === l[7]), at = b && after(l[4], a.a);
    if (b && at !== null) out.push({at, place:l[5], from:a.p.id, to:b.p.id});
  }));
  return out;
}
/* When the card has a driver standing at a place: signed on and not gone yet, between two legs (waiting to
   take a tram over), or finished driving and not signed off. Platforms and crew points count as the station. */
const station = p => (p || '').trim().replace(/\s+(IB|OB|CP)$/, '');
function idle(b){
  const d = b.d, legs = [];
  let broke = false;
  ((d && d.legs) || []).forEach(l => {
    if (l[0] === 'break'){ broke = true; return; }
    const [t1, p1, t2, p2] = l[0] === 'ride' ? l.slice(1, 5) : l.slice(2, 6);
    legs.push({t1:after(t1, b.a), p1:station(p1), t2:after(t2, b.a), p2:station(p2), broke});
    broke = false;
  });
  if (!legs.length) return [];
  const depot = d.depot, last = legs[legs.length - 1];
  const out = [{place:depot, from:b.a, to:legs[0].t1, tag:'signed on'}];
  legs.slice(1).forEach((y, n) => {                          // the break has its own times, from the card
    if (!y.broke && legs[n].p2 === y.p1) out.push({place:y.p1, from:legs[n].t2, to:y.t1, tag:'waiting'});
  });
  out.push({place:depot, from:last.t2, to:b.z, tag:'finishing'});
  return out.filter(w => w.place && w.from !== null && w.to > w.from).map(w => ({...w, who:b.p.id}));
}
/* Times two or more of us are at one place, at least one of them not on a break (breaks together have
   their own rows); anything under three minutes is left out. */
function alongside(bars, breaks){
  const spots = {};
  Object.entries(breaks).forEach(([place, list]) => spots[place] = list.map(x => ({...x, tag:'on break'})));
  bars.flatMap(idle).forEach(w => (spots[w.place] = spots[w.place] || []).push(w));
  const found = [];
  Object.entries(spots).forEach(([place, list]) => {
    const edges = [...new Set(list.flatMap(x => [x.from, x.to]))].sort((a,b) => a - b);
    let last = null;
    for (let n = 0; n + 1 < edges.length; n++){
      const here = list.filter(x => x.from <= edges[n] && x.to >= edges[n+1]);
      if (new Set(here.map(x => x.who)).size < 2 || here.every(x => x.tag === 'on break')){ last = null; continue; }
      const key = here.map(x => x.who + x.tag).join();
      if (last && last.key === key) last.to = edges[n+1];
      else found.push(last = {key, place, from:edges[n], to:edges[n+1], here});
    }
  });
  return found.filter(f => f.to - f.from >= 3);
}
/* The same meetings drawn as bars: a box for each place and stretch of time, a line for each of us showing the
   whole time there (solid: meal break; dashed: anything else), gold behind where two or more coincide. */
function meetBars(rows){
  const places = {};
  rows.forEach(f => {
    const at = places[f.place] = places[f.place] || {spans:[], seen:new Map()};
    at.spans.push(f);
    f.here.forEach(x => at.seen.set(`${x.who} ${x.from} ${x.to}`, {...x, brk: !x.tag || x.tag === 'on break'}));
  });
  return Object.entries(places).flatMap(([place, at]) => {
    const boxes = [];
    [...at.seen.values()].sort((a,b) => a.from - b.from || a.to - b.to).forEach(x => {
      const box = boxes[boxes.length - 1];
      if (box && x.from < box.to){ box.list.push(x); box.to = Math.max(box.to, x.to); }
      else boxes.push({from:x.from, to:x.to, list:[x]});
    });
    return boxes.map(box => {
      const pc = v => (v - box.from) / (box.to - box.from) * 100;
      const bands = at.spans.filter(f => f.from < box.to && f.to > box.from).map(f =>
        `<i class="mband" style="left:${pc(f.from).toFixed(2)}%;width:${(pc(f.to) - pc(f.from)).toFixed(2)}%"></i>`).join('');
      const line = x => {
        const l = pc(x.from), w = pc(x.to) - l;
        const text = `${clock(x.from)}–${clock(x.to)}${x.via ? ` ${x.via}` : ''}${x.brk || x.tag === 'waiting' ? '' : ` ${x.tag}`}`;
        const need = text.length * 2.6 + 3;                      // roughly, as a share of the track
        const inside = w >= need, right = l + w + need <= 100;
        const out = inside ? '' : `<small style="${right ? `left:${(l + w).toFixed(2)}%` : `right:${(100 - l).toFixed(2)}%`}">${esc(text)}</small>`;
        return `<div class="mrow"><em class="${x.who===R.me?'me':''}">${esc(x.who)}</em><span class="mtrack">${bands}<i class="mbar${x.brk?'':' wait'}" style="left:${l.toFixed(2)}%;width:${w.toFixed(2)}%">${
          inside ? `<b>${esc(text)}</b>` : ''}</i>${out}</span></div>`;
      };
      return {from:box.from, html:`<div class="gmeet"><span class="gplace">${esc(PLACES[place] || place)}</span><div class="mrows">${box.list.map(line).join('')}</div></div>`};
    });
  });
}
/* Who is on a meal break at the same place at the same time. A break written "VIC > QRD" counts at both. */
function together(bars){
  const spots = {};
  bars.forEach(b => {
    const d = b.d;
    if (!d || !d.h1f || !d.h2s || !d.mbLoc) return;
    const from = after(d.h1f, b.a), to = after(d.h2s, from);
    if (from === null || to === null) return;
    d.mbLoc.split('>').map(x => x.trim()).filter(Boolean).forEach(place =>
      (spots[place] = spots[place] || []).push({who:b.p.id, from, to, via: d.mbLoc.includes('>') ? d.mbLoc : ''}));
  });
  const found = [];
  Object.entries(spots).forEach(([place, list]) => {
    const edges = [...new Set(list.flatMap(x => [x.from, x.to]))].sort((a,b) => a - b);
    let last = null;
    for (let n = 0; n + 1 < edges.length; n++){
      const here = list.filter(x => x.from <= edges[n] && x.to >= edges[n+1]);
      if (here.length < 2){ last = null; continue; }
      const key = here.map(x => x.who).join();
      if (last && last.key === key) last.to = edges[n+1];
      else found.push(last = {key, place, from:edges[n], to:edges[n+1], here});
    }
  });
  found.sort((a,b) => a.from - b.from);
  const swaps = handovers(bars);
  const em = who => `<em class="mdmate">${esc(who)}</em>`;
  const handed = swaps.map(s => ({from:s.at, html:`<div class="gmeet">
      <b class="gtime">${clock(s.at)}</b><span class="gplace">${esc(placeName(s.place))}</span>
      <span class="gpeople">${s.from===R.me ? `Relieved by ${em(s.to)}` : s.to===R.me ? `Relieve ${em(s.from)}` : `${em(s.from)} relieved by ${em(s.to)}`}</span></div>`}));
  const waits = alongside(bars, spots);
  const mine = [...found, ...waits].some(f => f.here.some(x => x.who === R.me)) || swaps.some(s => s.from === R.me || s.to === R.me);
  const rows = meetBars([...found, ...waits]).concat(handed).sort((a,b) => a.from - b.from);
  return {mine, html:`<div class="gsame"><h4>Same place, same time</h4>${rows.length ? rows.map(r => r.html).join('')
    : '<p>Nobody is at the same place at the same time.</p>'}<p class="gnote">Solid: meal break. Dashed: waiting. Gold: together.</p></div>`};
}
/* The dashed line, moved without redrawing the page. */
function placeNow(){
  const g = document.querySelector('.gantt');
  if (!g) return;
  const line = g.querySelector('.gnow'), now = new Date(), t = today();
  let m = now.getHours()*60 + now.getMinutes();
  if (g.dataset.date === shift(t, -1)) m += 1440; else if (g.dataset.date !== t) m = -1;
  const lo = +g.dataset.lo, hi = +g.dataset.hi;
  line.hidden = m < lo || m > hi;
  g.classList.toggle('live', !line.hidden);
  if (line.hidden) return;
  g.style.setProperty('--f', (m - lo) / (hi - lo));
  line.firstChild.textContent = clock(m);
}
setInterval(placeNow, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) placeNow(); });
/* The duties a typed number stands for that day: 4 digits may be either depot. */
function lookCards(){
  const q = lookDuty.toUpperCase().replace(/\s+/g,'');
  return q ? (/^\d{4}$/.test(q) ? ['TD'+q,'QR'+q] : [q]).map(c => info(lookDate, c)).filter(i => i.d || i.kind!=='work') : [];
}
const offAt = d => { const on = mins(d.on), off = mins(d.off); return on===null || off===null ? null : off <= on ? off + 1440 : off; };
/* Which neighbouring day of mine leaves less than 12 hours' rest beside this duty (none if its times aren't known). */
function shortRest(i){
  const d = i.d, out = [];
  if (!d || offAt(d) === null) return out;
  const prev = myDuty(shift(lookDate,-1)).d, next = myDuty(shift(lookDate,1)).d;
  if (prev && offAt(prev) !== null && 1440 + mins(d.on) - offAt(prev) < 720) out.push({day:'previous', rest:1440 + mins(d.on) - offAt(prev)});
  if (next && mins(next.on) !== null && 1440 + mins(next.on) - offAt(d) < 720) out.push({day:'next', rest:1440 + mins(next.on) - offAt(d)});
  return out;
}
function restWarn(){
  if (editable(lookDate) && editable(lookDate).duty && signedOn(lookDate)) return '<div class="restwarn">Sign-on time has passed – this day can\'t be swapped.</div>';
  const cards = lookCards().filter(i => i.code !== rawDuty(lookDate));
  return cards.map(i => shortRest(i).map(w => `<div class="restwarn">${cards.length > 1 ? esc(dutyName(i)) + ': ' : ''
    }You can't swap this as less than 12 hours between ${w.day} day duty (${hm(w.rest)})</div>`).join('')).join('');
}
function lookResult(){
  let q = lookDuty.toUpperCase().replace(/\s+/g,'');
  if (!q) return '';
  const tries = /^\d{4}$/.test(q) ? ['TD'+q,'QR'+q] : [q];
  const found = lookCards();
  if (!found.length){
    const special = /^(TD|QR)?[5-9]\d{3}$/.test(q);
    return `<div class="dwarn">No card for <b>${esc(q)}</b> on ${esc(nice(lookDate))}.${
      special?' Numbers starting 5–9 are special cards – it may not have been published or read yet.':''}</div>`;
  }
  const mine = myDuty(lookDate);
  return found.map(i => versus(mine, i)).join('');
}
/* One duty: the number with sign on and off large, then the day as a timeline (the set to take and
   the break's length in squares), then the driving figures. The meal break is the driver's own: from
   leaving the tram to the start of the second half, not the 30 minutes printed on the card.
   `own` is my duty for the day looked at: it carries the pen and the countdown. */
const DEPOT_OF = {TD:'Trafford Depot', QR:'Queens Road Depot'};
/* 'VIC OB' on the card tables is shown as 'Victoria OB'; IB / OB / CP is the platform. */
function placeName(p){
  const m = /^(.*?)((?: IB| OB)?(?: CP)?)$/.exec(p || '');
  return m && m[1] ? ({TRD:DEPOT_OF.TD, QRD:DEPOT_OF.QR}[m[1]] || nameOf(m[1])) + m[2] : '';
}
function dutyCard(i, own, date){
  const day = date || lookDate;
  const d = i.d, special = !!d && /^Special card/.test(d.src);
  /* minutes after sign-on, so a duty that runs past midnight still counts in order */
  const on = d ? mins(d.on) : null, after = x => on===null || mins(x)===null ? null : (mins(x) - on + 1440) % 1440;
  const clock = n => new Date(day+'T00:00:00').getTime() + (on+n)*60000;
  const end = d ? after(d.off) : null;
  let soon = '';
  if (own && on!==null && end!==null){
    const face = countFace(clock(0), clock(end));
    soon = `<span class="mdchip" data-s="${clock(0)}" data-e="${clock(end)}" ${face?'':'hidden'}>${face}</span>`;
  }
  const legs = d && (d.h1s || d.h1f || d.h2s || d.h2f);
  const big = (label, v) => `<div><span>${label}</span><b>${esc(v||'—')}</b></div>`;
  const name = d && !legs ? i.code.split('_')[0] : i.code;
  /* the card's own order of events; special cards have none and keep the plain timeline */
  const day_ = d && d.legs ? d.legs : null;
  const drives = day_ ? day_.filter(x => x[0] === 'drive') : [];
  const outs = drives.filter(x => x[8]).length, ins = drives.filter(x => x[9]).length;
  const moves = (outs ? `<span class="mdmove out">Tram out${outs > 1 ? ` ×${outs}` : ''}</span>` : '') + (ins ? `<span class="mdmove park">Stabling${ins > 1 ? ` ×${ins}` : ''}</span>` : '');
  const hero = `<div class="mdcard mdhero">
    <div class="mdtop"><div class="mdno${i.kind==='off'?' off':''}">${esc(name)}</div>${own ? editPen(lookDate) + cmpBtn() : ''}<div class="mdright">${moves ? `<div class="mdmoves">${moves}</div>` : ''}${soon}</div></div>
    ${special?'<span class="chip">Special card</span>':''}
    ${i.kind==='off' ? '<div class="mdoff">Off</div>' : ''}${i.note ? `<div class="mdnote">${esc(i.note)}</div>` : ''}
    ${d ? `<div class="mdtimes">${big('Sign on',d.on)}<i><svg viewBox="0 0 46 32" aria-hidden="true"><path d="M4 16h36M27 4l13 12-13 12"/></svg></i>${big('Sign off',d.off)}</div>` : ''}
    ${d && d.paid ? `<div class="mdpaid">Paid ${esc(d.paid)}</div>` : ''}
    ${d && d.warn ? `<div class="dwarn">${esc(d.warn)}</div>` : ''}</div>`;
  if (!d) return hero;
  const step = (time, title, sub, side, cls) => `<li class="${cls||''}${side?' has':''}"><time>${esc(time||'—')}</time>
    <div><b>${title}</b>${sub?`<small>${sub}</small>`:''}</div>${side||''}</li>`;
  const set = v => v ? `<div class="dcset"><small>SET</small>${esc(v)}</div>` : '';
  const half = (title, no, from, to) => !from && !to ? '' : step(from, title, `Until ${esc(to||'—')}`, set(no));
  let timeline = '';
  if (day_) timeline = legLine();
  else if (legs){
    let meal = '';
    if (d.h1f && d.h2s){
      const a = after(d.h1f), b = after(d.h2s);
      const side = a!==null && b!==null && b>a
        ? `<div class="dcset brk${breakState(clock(a), clock(b))}" data-s="${clock(a)}" data-e="${clock(b)}">${breakFace(clock(a), clock(b))}</div>` : '';
      meal = step(d.h1f, `Meal break${d.mbLoc?` (${esc(d.mbLoc)})`:''}`, `Until ${esc(d.h2s)}`, side, 'meal');
    }
    const depotName = DEPOT_OF[i.code.slice(0,2)] || '';
    timeline = `<ol class="mdcard mdline">${step(d.on, 'Sign on', depotName)}${
      half(d.h1f && d.h2s ? 'First half' : 'Driving', d.set1, d.h1s, d.h1f)}${meal}${
      half('Second half', d.set2, d.h2s, d.h2f)}${step(d.off, 'Sign off', '')}</ol>`;
  }
  /* The card's own order of events. Each half is boxed, from taking the tram over to leaving it;
     rides as a passenger and the break sit between the boxes. */
  function legLine(){
    const depotName = DEPOT_OF[i.code.slice(0,2)] || '';
    const node = (time, title, subs, side, cls) => step(time, title, subs.filter(Boolean).map(esc).join('<br>'), side, cls);
    const at = d.legs.findIndex(x => x[0] === 'break'), cut = at < 0 ? d.legs.length : at;
    const gateName = g => g.replace(/ \d\d:\d\d$/, '');            // small print says where, never when
    /* one of us holding that duty today is named beside it */
    const who = code => {
      const held = own && R.days[day], mate = held && mates().find(({p,k}) => p.id !== R.me && held[k] === code);
      return (mate ? `<span class="mdmate">${esc(mate.p.id)}</span> ` : '') + esc(code);
    };
    const ride = x => node(x[1], 'Travel as passenger', [`${placeName(x[2])} → ${placeName(x[4])}`], '', 'ride');
    const drive = x => {
      const [, no, t1, p1, t2, p2, from, to, out, into] = x;
      /* beside the time: what to do; under it, in small: where */
      return node(t1, out ? 'Take tram out' : from ? `Relieve ${who(from)}` : 'Take over',
          [placeName(p1), out && `Leave via ${gateName(out)}`], set(no) + (out ? '<div class="dcset out"><small>OUT</small>O</div>' : ''), out ? 'drv out' : 'drv')
        + node(t2, into ? 'Stabling' : to ? `Relieved by ${who(to)}` : 'Hand over', [placeName(p2), into && `In via ${gateName(into)}`],
          into ? '<div class="dcset park"><small>STABLE</small>S</div>' : '', into ? 'park' : '');
    };
    const half = (items, word) => {
      const first = items.findIndex(x => x[0] === 'drive');
      if (first < 0) return items.map(ride).join('');
      const last = items.length - 1 - items.slice().reverse().findIndex(x => x[0] === 'drive');
      const driven = items.filter(x => x[0] === 'drive').reduce((n, x) => n + (mins(x[4]) - mins(x[2]) + 1440) % 1440, 0);
      return items.slice(0, first).map(ride).join('')
        + `<li class="mdhalf"><div class="mdhalfhead"><b>${word}</b><span>Driving ${hm(driven)}</span></div><ol>${
          items.slice(first, last + 1).map(x => x[0] === 'drive' ? drive(x) : ride(x)).join('')}</ol></li>`
        + items.slice(last + 1).map(ride).join('');
    };
    const before = d.legs.slice(0, cut), behind = d.legs.slice(cut + 1);
    const left = before.filter(x => x[0] === 'drive').pop(), back = behind.find(x => x[0] === 'drive');
    let meal = '';
    if (left && back){
      const a = after(left[4]), b = after(back[2]);
      const side = a!==null && b!==null && b>a
        ? `<div class="dcset brk${breakState(clock(a), clock(b))}" data-s="${clock(a)}" data-e="${clock(b)}">${breakFace(clock(a), clock(b))}</div>` : '';
      meal = node(left[4], 'Meal break', [], side, 'meal');
    }
    return `<ol class="mdcard mdline legs">${node(d.on, 'Sign on', [depotName])}${half(before, left && back ? '1st half' : 'Driving')}${meal}${
      half(behind, '2nd half')}${node(d.off, 'Sign off', [depotName])}</ol>`;
  }
  const pc = parseFloat(d.drive);
  const figure = (k,v) => `<div><span>${k}</span><b>${esc(v||'—')}</b></div>`;
  const stats = d.drive || d.dt || d.ndt ? `<div class="mdcard mdstats">
    <div class="mdring" style="--pc:${pc >= 0 && pc <= 100 ? pc : 0}" role="img" aria-label="Driving ${esc(d.drive||'unknown')} per cent"><div>${esc(d.drive||'—')}<small>%</small></div></div>
    <div class="mdfig">${figure('Driving Time', d.dt)}${figure('Non-driving', d.ndt)}</div></div>` : '';
  return `${hero}${timeline}${stats}<div class="dcsrc">${esc(d.src)}${d.printed?` · printed as ${esc(d.printed)}`:''}</div>`;
}
/* Time to sign on in the day before it, then time to sign off; nothing otherwise. */
function countFace(start, end){
  const now = Date.now(), to = now < start ? start : end;
  if (now >= end || start - now > 24*3600e3) return '';
  return `${now < start ? 'Sign on' : 'Sign off'} in ${hm(Math.ceil((to - now) / 60000))}`;
}
/* Big events on the day looked at, after the whole duty card. */
function dayEvents(date){
  const list = ((coming && coming.list) || []).filter(e => e.date === date);
  if (!list.length) return '';
  return `<div class="mdcard mdevents"><h4>${date === today() ? 'Busy today' : 'Busy that day'}</h4>${list.map(e =>
    `<div class="mdev"><h3>${EVENT_ICON[e.kind]||''} ${esc(e.title)}</h3><div>${esc(e.venue)}${e.when?' · '+esc(e.when):''}</div>
     ${e.stop?`<div><b>${esc(e.stop)}</b>${e.busy?` · ${esc(e.busy)}`:''}</div>`:''}</div>`).join('')}</div>`;
}
/* The break square: its length, or during the break the minutes left. */
function breakFace(start, end){
  const now = Date.now(), live = now >= start && now < end;
  return `<small>${live?'LEFT':'MINS'}</small>${Math.ceil((end - (live?now:start)) / 60000)}`;
}
const breakState = (start, end) => { const now = Date.now();
  return now < start || now >= end ? '' : end - now <= 5*60000 ? ' live soon' : ' live'; };
/* Only the squares are redrawn, so an open edit box is left alone. */
function tick(){
  document.querySelectorAll('.dcset.brk').forEach(el => {
    const start = +el.dataset.s, end = +el.dataset.e, now = Date.now(), live = now >= start && now < end;
    el.classList.toggle('live', live);
    el.classList.toggle('soon', live && end - now <= 5*60000);
    el.innerHTML = breakFace(start, end);
  });
  document.querySelectorAll('.mdchip').forEach(el => {
    const face = countFace(+el.dataset.s, +el.dataset.e);
    el.textContent = face; el.hidden = !face;
  });
}
setInterval(tick, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
function myDuty(date){
  const k = R.people.findIndex(p => p.id === R.me);
  return info(date, R.days[date] && k >= 0 ? R.days[date][k] : '', true);
}
/* The searched duty beside mine that day, to help decide on a swap. */
const dutyName = i => i.code.split('_')[0];
function versus(mine, other){
  const a = mine.d, b = other.d;
  if (!a || !b) return `${a ? '' : `<div class="dwarn">You have no duty times on this day (${esc(mine.code)}), so there is nothing to compare with.</div>`}
    <div class="cmpcard">${dutyCard(other)}</div>`;
  const meal = d => d.h1f && d.h2s ? (mins(d.h2s) - mins(d.h1f) + 1440) % 1440 : null;
  /* One box a figure, theirs against mine. `good` is which way is welcome: less paid time (less work), a longer
     meal break, less driving. Sign on and off carry no colour. */
  const box = (label, x, y, words, good, clock) => {
    if (x === null || y === null) return `<div><small>${label}</small><b>—</b><span></span></div>`;
    let n = y - x;
    if (clock) n = ((n + 2160) % 1440) - 720;          // nearest way round midnight
    const mark = !n || !good ? '' : (n > 0) === (good > 0) ? 'good' : 'bad';
    return `<div class="${mark}"><small>${label}</small><b>${n && !clock ? (n>0?'+':'−') : ''}${hm(Math.abs(n)).replace(/^0/,'')}</b><span>${n ? words[n>0?1:0] : 'same'}</span></div>`;
  };
  const grid = `<div class="g5">${box('ON', mins(a.on), mins(b.on), ['earlier','later'], 0, true)}${
    box('OFF', mins(a.off), mins(b.off), ['earlier','later'], 0, true)}${
    box('PAID', mins(a.paid), mins(b.paid), ['less','more'], -1)}${
    box('MB TIME', meal(a), meal(b), ['shorter','longer'], 1)}${
    box('DRIVING', mins(a.dt), mins(b.dt), ['less','more'], -1)}</div>`;
  const row = (label, f) => {
    const x = f(a), y = f(b);
    return x || y ? `<div class="cr"><label>${label}</label><b>${esc(x||'—')}</b><b>${esc(y||'—')}</b></div>` : '';
  };
  const half = (s, f) => d => d[s] && d[f] ? `${d[s]}–${d[f]}` : '';
  return `${grid}${swapChart(mine, other)}
  <details class="cmpmore"><summary>More details</summary>
    <div class="cmp">${row('1st half', half('h1s','h1f'))}${row('Meal break', d => { const n = meal(d); return n === null ? '' : `${hm(n)}${d.mbLoc ? ` ${d.mbLoc}` : ''}`; })}${
      row('2nd half', half('h2s','h2f'))}${row('Driving', d => d.dt)}${row('Non-driving', d => d.ndt)}${row('Driving %', d => d.drive)}</div>
    ${restAround(a, b)}
    <details class="cmpcard"><summary>${esc(dutyName(other))} duty card</summary>${dutyCard(other)}</details>
  </details>`;
}
/* Both duties on one clock, mine above theirs, each with its sets and paid time. */
function swapChart(mine, other){
  const span = d => { const a = mins(d.on); return a === null ? null : [a, after(d.off, a + 1)]; };
  const both = [mine, other].map(i => ({i, t:span(i.d)}));
  const timed = both.filter(x => x.t && x.t[1] !== null);
  if (!timed.length) return '';
  const lo = Math.floor(Math.min(...timed.map(x => x.t[0]))/180)*180, hi = Math.ceil(Math.max(...timed.map(x => x.t[1]))/180)*180;
  const at = m => ((m - lo) / (hi - lo) * 100).toFixed(2);
  const uh = [360, 1320, 1800].filter(m => m >= lo && m <= hi);         // 06:00 and 22:00, as on the other charts
  const marks = [];
  for (let m = lo; m <= hi; m += 180) if (!uh.some(u => Math.abs(u - m) < 120 && u !== m)) marks.push([m, '']);
  uh.forEach(u => { const k = marks.findIndex(x => x[0] === u); if (k < 0) marks.push([u, 'uh']); else marks[k][1] = 'uh'; });
  const hours = marks.map(([m, c]) => `<span class="${c}" style="left:${at(m)}%;transform:translateX(-${at(m)}%)">${clock(m).slice(0,2)}</span>`).join('');
  const line = ({i, t}, who, theirs) => {
    const d = i.d, sets = [d.set1, d.set2].filter(Boolean).map(x => `<span>Set ${esc(x)}</span>`).join('');
    const bar = t && t[1] !== null ? `<div class="sct">${uh.map(u => `<i class="uhl" style="left:${at(u)}%"></i>`).join('')
      }<div class="scb${theirs?' theirs':''}" style="left:${at(t[0])}%;width:${(at(t[1]) - at(t[0])).toFixed(2)}%">${sets}</div></div>
      <div class="sce" style="margin-left:min(${at(t[0])}%, 100% - 96px);width:max(${(at(t[1]) - at(t[0])).toFixed(2)}%, 96px)"><b>${esc(d.on)}</b><b>${esc(d.off)}</b></div>` : '';
    return `<div class="scl"><div class="sch"><small>${who}</small><b>${esc(dutyName(i))}</b><em>Paid <b>${esc(d.paid||'—')}</b></em></div>${bar}</div>`;
  };
  return `<div class="schart"><div class="schrs">${hours}</div>${line(both[0], 'MINE', false)}${line(both[1], 'THEIRS', true)}</div>`;
}
/* Time off between this duty and the ones I hold the night before and the morning after. */
function restAround(a, b){
  const prev = myDuty(shift(lookDate,-1)), next = myDuty(shift(lookDate,1));
  const end = offAt;
  const word = i => i.kind==='off' ? 'Rest day' : '—';
  const before = d => { const e = prev.d && end(prev.d), on = mins(d.on);
    return e == null || on === null ? word(prev) : hm(1440 + on - e); };
  const after = d => { const e = end(d), on = next.d ? mins(next.d.on) : null;
    return e === null || on === null ? word(next) : hm(1440 + on - e); };
  const row = (label, f, i) => `<div class="cr"><label>${label} · my ${esc(dutyName(i))}</label><b>${f(a)}</b><b>${f(b)}</b></div>`;
  return `<div class="cmp"><h4>Rest around this duty</h4>${row('Night before', before, prev)}${row('Morning after', after, next)}</div>`;
}
/* England and Wales bank holidays, from gov.uk/bank-holidays.json (published to 2029). */
const HOLIDAYS = new Set(('2026-01-01 2026-04-03 2026-04-06 2026-05-04 2026-05-25 2026-08-31 2026-12-25 2026-12-28 ' +
  '2027-01-01 2027-03-26 2027-03-29 2027-05-03 2027-05-31 2027-08-30 2027-12-27 2027-12-28 ' +
  '2028-01-03 2028-04-14 2028-04-17 2028-05-01 2028-05-29 2028-08-28 2028-12-25 2028-12-26 ' +
  '2029-01-01 2029-03-30 2029-04-02 2029-05-07 2029-05-28 2029-08-27 2029-12-25 2029-12-26').split(' '));
const redDay = d => HOLIDAYS.has(d) || new Date(d+'T12:00:00').getDay() === 0;
/* My Duty and Team Day: every day on a wheel that a finger spins. A gold square names each month before
   its first day shown, and stays at the left until the next month's square pushes it out (CSS sticky
   inside one box per month). Turning the wheel chooses nothing; a tap does. */
function weekNav(d){
  const t = today(), ends = [...Object.keys(R.days), shift(t, 90), d].sort().pop(), months = [];
  for (let x = firstDay(), held = ''; x <= ends; x = shift(x,1)){
    const o = new Date(x+'T12:00:00');
    if (x.slice(0,7) !== held){ held = x.slice(0,7); months.push([`<i class="wmon"><b>${short(x, {month:'short'}).slice(0,3).toUpperCase()}</b><small>${x.slice(0,4)}</small></i>`]); }
    months[months.length-1].push(`<button data-date="${x}" class="${x===d?'on':''}${x===t?' today':''}${redDay(x)?' hol':''}" aria-label="${nice(x)}"><small>${
      o.toLocaleDateString('en-GB',{weekday:'short'})}</small><b>${o.getDate()}</b></button>`);
  }
  return `<div class="wheelbox"><div class="wknav wheel" data-sel="${d}">${months.map(m => `<div class="wgroup">${m.join('')}</div>`).join('')}</div></div>
    <div class="dpick"><button type="button" data-date="${t}" class="todaybtn">Today</button>
      <span class="calbtn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4M7.5 14h1M11.5 14h1M15.5 14h1M7.5 17.5h1M11.5 17.5h1"/></svg>
      <input type="date" value="${d}" min="${firstDay()}" aria-label="Pick a date"></span></div>`;
}
/* Where each page's wheel was left, so a repaint does not move it; it moves only to show a newly chosen
   day that is out of sight, and on Today. A fresh wheel starts at the Sunday before the chosen week. */
const wheels = {};
function setWheel(el){
  const w = el.querySelector('.wheel');
  if (!w || !w.clientWidth) return;
  const kept = wheels[el.id], on = w.querySelector('button.on');
  if (kept) w.scrollLeft = kept.left;
  if (on && (!kept || kept.sel !== w.dataset.sel)){
    const x = on.offsetLeft - w.offsetLeft, slot = on.offsetWidth + 4;   // the month square covers the first slot
    if (!kept || x < w.scrollLeft + slot || x + on.offsetWidth > w.scrollLeft + w.clientWidth){
      const all = [...w.querySelectorAll('button')];
      const first = all[Math.max(0, all.indexOf(on) - (new Date(w.dataset.sel+'T12:00:00').getDay() + 6) % 7 - 1)];
      w.scrollLeft = first.offsetLeft - w.offsetLeft - slot;
    }
  }
  wheels[el.id] = {sel:w.dataset.sel, left:w.scrollLeft};
}
document.addEventListener('scroll', e => {
  const w = e.target.classList && e.target.classList.contains('wheel') && e.target;
  if (!w) return;
  wheels[w.closest('[id^="view-"]').id] = {sel:w.dataset.sel, left:w.scrollLeft};
}, {capture:true, passive:true});
document.addEventListener('click', e => {
  if (e.target.closest && e.target.closest('.todaybtn')) Object.keys(wheels).forEach(k => delete wheels[k]);
}, true);
function dutyBar(){
  const now = listMode ? 'list' : timeline ? 'time' : 'day';
  const b = (v,l) => `<button data-view="${v}" class="${v===now?'on':''}">${l}</button>`;
  return `<div class="dmode">${b('day','Day')}${b('list','List')}${b('time','Timeline')}</div>`;
}
/* Who may change what: the duty until 03:00 the next morning; the owner's OT tick up to a week back. */
function editable(date){
  if (!API || !session || !R.me || session.who !== R.me) return null;
  const duty = date >= openDay(), ot = R.me === R.owner && date >= shift(today(), -7);
  return duty || ot ? {duty, ot} : null;
}
/* Once my sign-on time has passed, the duty may only become SL. */
function signedOn(date){
  const d = myDuty(date).d, on = d ? mins(d.on) : null;
  return on !== null && Date.now() >= new Date(date+'T00:00:00').getTime() + on*60000;
}
const tooLate = (date, duty, was) => signedOn(date) && duty.trim() !== '' && duty.trim().toUpperCase() !== (was||'').trim().toUpperCase() && duty.trim().toUpperCase() !== 'SL';
const LATE = 'Sign-on time has passed – the duty can only be changed to SL.';
const PEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
/* The pen beside the day's title, grey once the day has closed (a past OT tick is done in List);
   the form it opens sits under that line. */
/* Beside the edit pencil: a pair of scales, opening the comparison page. */
function cmpBtn(){
  return `<button type="button" class="editpen" data-act="compare" aria-label="Compare with another duty" ${lookDate >= openDay() && !signedOn(lookDate) ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M8 20h8M5 7h14M5 7l-3 7a3 2.4 0 0 0 6 0zM19 7l-3 7a3 2.4 0 0 0 6 0z"/></svg></button>`;
}
function compareView(){
  return `<div class="cmptop"><div class="cmphead"><button type="button" data-act="cback" aria-label="Back to My Duty">‹</button><h3>Compare · ${esc(nice(lookDate))}</h3></div>
    <div class="dbar">${weekNav(lookDate)}</div>
    <div class="dbar"><label for="dutyNo">THEIR DUTY NUMBER</label>
    <div class="swaprow"><input id="dutyNo" value="${esc(lookDuty)}" placeholder="${esc(store.get('fivelink-duty') || 'e.g. TD5028')}" autocapitalize="characters"
      autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search">${
    editable(lookDate) && editable(lookDate).duty && !signedOn(lookDate) ? `<button type="button" id="swapBtn" data-act="swap" ${swapTarget() && !(swap && swap.busy) ? '' : 'disabled'}>${swap && swap.busy ? 'Saving…' : 'Swap'}</button>` : ''}</div></div>
    <div id="restWarn">${restWarn()}</div></div>
    ${swapNote()}
    <div id="lookOut">${lookResult()}</div>${freshness()}`;
}
/* Swap: take the duty typed on the compare page as my own for that day, with one tap. */
const rawDuty = date => { const k = R.people.findIndex(p => p.id === R.me); return ((R.days[date] && R.days[date][k]) || '').trim(); };
function swapTarget(){
  const can = editable(lookDate), q = lookDuty.toUpperCase().replace(/\s+/g,'');
  if (!can || !can.duty || !q || signedOn(lookDate)) return '';
  const found = (/^\d{4}$/.test(q) ? ['TD'+q,'QR'+q] : [q]).filter(c => { const i = info(lookDate, c, true); return i.d || i.kind==='off'; });
  if (found.length !== 1 || found[0] === rawDuty(lookDate) || shortRest(info(lookDate, found[0], true)).length) return '';
  return found[0];
}
function swapNote(){
  const w = swap;
  if (!w || w.date !== lookDate || w.busy) return '';
  if (w.error) return `<div class="dwarn">${esc(w.error)}</div>`;
  return `<div class="swapped"><span><b>${esc(w.from || '—')} → ${esc(w.to)}</b>${w.queued ? ' · waiting for signal' : ' · saved'}</span></div>`;
}
async function doSwap(to, date){
  if (!to || (swap && swap.busy) || !canBulk()) return;
  const from = rawDuty(date), c = waiting()[date];
  const done = more => {                         // back to My Duty, the note there for five seconds
    const note = swap = {date, from, to, ...more}; lookDuty = ''; comparing = false; paint(); window.scrollTo(0,0);
    setTimeout(() => { if (swap === note){ swap = null; document.querySelectorAll('.swapped').forEach(x => x.remove()); } }, 5000);
  };
  const later = () => {                          // no signal: as with the pencil, it waits on the phone
    const v = offlineDay(date);
    if (!v){ swap = {date, error:'Could not reach the sheet – nothing was changed.'}; return paint(); }
    enqueue(date, to, v.was, v.ot, v.wasOt); done({queued:true});
  };
  if (c && !c.problem){ later(); return flush(); }
  swap = {date, busy:true}; paint();
  let now;
  try{ now = await call({op:'day', who:session.who, token:session.token, date}, 8000); }
  catch(e){ return later(); }
  if (now.login){ swap = null; return expired(); }
  if (now.error){ swap = {date, error:now.error}; return paint(); }
  if ((now.duty || '').trim() !== from){         // not what was compared: show it, change nothing
    keep(date, now.duty);
    swap = {date, error:`The sheet now says ${now.duty || 'nothing'} – nothing was changed. Check and try again.`};
    return paint();
  }
  try{
    const out = await call({op:'save', who:session.who, token:session.token, date, duty:to, was:now.duty, ot:now.ot});
    if (out.login){ swap = null; return expired(); }
    if (out.error){ swap = {date, error:out.error}; return paint(); }
    noteSaved(date, out.duty, out.ot); keep(date, out.duty); dequeue(date);
    msg = out.team === 'ok' ? '' : 'Saved to your own sheet. ' + out.team;
    done({to:out.duty});
  }catch(e){ enqueue(date, to, now.duty, now.ot, now.ot); done({queued:true}); }
}
function editPen(date){
  if (!canBulk() || (editing && editing.date === date)) return '';
  return `<button class="editpen" data-act="edit" aria-label="Edit duty" ${date >= openDay() ?'':'disabled'}>${PEN}</button>`;
}
function editBox(date){
  const can = editable(date);
  if (!can) return '';
  const e = editing;
  if (!e || e.date !== date) return '';
  if (e.loading) return '<div class="dsum">Reading the sheet…</div>';
  return `<form class="dedit">${e.ready ? `<label>Duty number<input id="editDuty" value="${esc(can.duty && e.duty === e.was ? '' : e.duty)}" placeholder="${esc(e.was)}" ${can.duty?'':'disabled'}
      autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="20"></label>
    ${can.ot?`<label class="ot"><input type="checkbox" id="editOt" ${e.ot?'checked':''}> OT</label>`:''}` : ''}
    ${can.duty && signedOn(date)?`<div class="bnote">${LATE}</div>`:''}
    ${e.offline?'<div class="bnote">No signal – Save keeps it on this phone and sends it later.</div>':''}
    ${e.error?`<div class="dwarn">${esc(e.error)}</div>`:''}
    <div class="mbtns"><button type="button" data-act="cancel">Cancel</button>${
      e.ready?`<button type="submit" ${e.saving?'disabled':''}>${e.saving?'Saving…':'Save'}</button>`:''}</div></form>`;
}
function expired(){
  session = editing = bulk = null; store.del('fivelink-session');
  msg = ''; asking = {who:R ? R.me : null}; paint(); paintProfile('Please log in again.');
}
async function startEdit(){
  const date = lookDate;
  editing = {date, loading:true}; paint();
  try{
    const out = await call({op:'day', who:session.who, token:session.token, date}, 8000);
    if (!editing || editing.date !== date) return;
    if (out.login) return expired();
    const c = waiting()[date];
    editing = out.error ? {date, error:out.error}
      : {date, ready:true, ...(c && !c.problem ? offlineDay(date) : {duty:out.duty, was:out.duty, ot:out.ot, wasOt:out.ot})};
  }catch(e){
    if (!editing || editing.date !== date) return;
    const v = offlineDay(date);
    editing = v ? {date, ready:true, offline:true, ...v} : {date, error:'Could not reach the sheet – check your signal.'};
  }
  paint();
}
/* A save also updates the phone's copy of the sheet, so it still shows with no signal. */
function noteSaved(date, duty, ot){
  if (!known || known.who !== session.who || !known.days[date]) return;
  known.days[date] = {duty, ot:!!ot}; store.set('fivelink-range', JSON.stringify(known));
}
/* Show a saved duty at once; the next sync confirms it. */
function keep(date, duty){
  const k = R.people.findIndex(p => p.id === R.me);
  if (R.days[date]) R.days[date][k] = duty;
  const list = JSON.parse(store.get('fivelink-pending') || '[]').filter(p => !(p.date===date && p.who===R.me));
  list.push({date, who:R.me, duty, at:new Date().toISOString()});
  store.set('fivelink-pending', JSON.stringify(list));
}
/* ---------- offline: a change waits on the phone and is sent when there is signal ---------- */
let queue = JSON.parse(store.get('fivelink-queue') || '{}');     // {driver: {date: {duty, was, ot, wasOt, problem, server}}}
let known = JSON.parse(store.get('fivelink-range') || 'null');   // {who, at, days}: the sheet as last read
let sending = false, asked = 0;      // asked: when this open of the app last read the sheet
const waiting = () => (R && queue[R.me]) || {};
const saveQueue = () => store.set('fivelink-queue', JSON.stringify(queue));
function overlay(data){
  const k = data.people.findIndex(p => p.id === data.me);
  /* my own days as last read straight from the sheet, when that is newer than the published copy */
  /* the published copy only says RD for leave, so my own kind of leave stays however old the read */
  if (k >= 0 && known && known.who === data.me){
    const newer = known.at > Date.parse(data.checked);
    Object.entries(known.days).forEach(([d,v]) => {
      if (data.days[d] && (newer || (LEAVE.test(v.duty) && data.days[d][k] === 'RD'))) data.days[d][k] = v.duty;
    });
  }
  Object.entries(queue[data.me] || {}).forEach(([d,c]) => {
    if (k >= 0 && data.days[d] && !c.problem && c.duty !== c.was) data.days[d][k] = c.duty;
  });
}
function enqueue(date, duty, was, ot, wasOt){
  const q = queue[session.who] = queue[session.who] || {}, old = q[date];
  if (old && !old.problem){ was = old.was; wasOt = old.wasOt; }
  if (duty === was && ot === wasOt) delete q[date]; else q[date] = {duty, was, ot, wasOt};
  saveQueue();
  const k = R.people.findIndex(p => p.id === R.me);
  if (k >= 0 && R.days[date]) R.days[date][k] = duty;
}
function dequeue(date){ if (queue[session.who]){ delete queue[session.who][date]; saveQueue(); } }
function remember(days, at){
  known = {who:session.who, at, days}; store.set('fivelink-range', JSON.stringify(known));
  if (R && R.me === known.who){ applyPending(R); overlay(R); }
}
/* Read my editable days straight from the sheet: shown at once, and kept for editing offline. */
async function learn(force){
  if (!canBulk() || (!force && Date.now() - asked < 30e3)) return;
  const at = asked = Date.now();
  try{
    const out = await call({op:'range', who:session.who, token:session.token}, 20000);
    if (out.days){ remember(out.days, at); paint(); }
  }catch(e){}
}
/* One day as the editor should start: a waiting change first, else the copy kept on the phone. */
function offlineDay(date){
  const c = waiting()[date];
  if (c && !c.problem) return {duty:c.duty, was:c.was, ot:c.ot, wasOt:c.wasOt};
  const v = known && known.who === session.who && known.days[date];
  return v ? {duty:v.duty, was:v.duty, ot:v.ot, wasOt:v.ot} : null;
}
async function flush(){
  if (sending || !canBulk()) return;
  const q = queue[session.who] || {};
  const items = Object.entries(q).filter(([,c]) => !c.problem).map(([date,c]) => ({date, duty:c.duty, was:c.was, ot:c.ot}));
  if (!items.length) return;
  sending = true;
  try{
    const out = await call({op:'saveMany', who:session.who, token:session.token, items});
    if (out.login){ sending = false; return expired(); }
    for (const r of out.results || []){
      const c = q[r.date], sent = items.find(i => i.date === r.date);
      if (!c || c.duty !== sent.duty || c.ot !== sent.ot) continue;        // changed again while sending
      if (!r.error){ noteSaved(r.date, r.duty, r.ot); if (sent.duty !== sent.was) keep(r.date, r.duty); delete q[r.date]; }
      else if (r.stale && sent.duty === sent.was){ c.duty = c.was = r.duty; }  // only the OT tick: goes next round
      else {                       // not sent: show what the sheet says, the note shows what was entered
        c.problem = r.error; c.server = r.stale ? r.duty : '';
        const k = R.people.findIndex(p => p.id === R.me);
        if (k >= 0 && R.days[r.date]) R.days[r.date][k] = c.server || c.was;
      }
    }
    saveQueue(); learn(true);
  }catch(e){}
  sending = false; paint();
}
function queueNote(){
  const all = Object.entries(waiting()).sort();
  if (!all.length) return '';
  const day = d => new Date(d+'T12:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});
  const what = c => `${esc(c.duty)}${c.ot !== c.wasOt ? (c.ot ? ' · OT' : ' · no OT') : ''}`;
  const ok = all.filter(([,c]) => !c.problem);
  return (ok.length ? `<div class="qnote"><b>Waiting to send</b> ${ok.map(([d,c]) => `${day(d)} → ${what(c)}`).join(', ')}
      <div class="qsub">Sent when FiveLink is open with signal.</div><button data-act="send">Send now</button></div>` : '') +
    all.filter(([,c]) => c.problem).map(([d,c]) => `<div class="qnote bad"><b>Not sent</b> ${day(d)} → ${what(c)}.
      <div class="qsub">${c.server ? `The sheet now says ${esc(c.server)}.` : esc(c.problem)}</div>
      ${c.server ? `<button data-act="qmine" data-q="${d}">Send mine</button>` : ''}<button data-act="qdrop" data-q="${d}">Drop</button></div>`).join('');
}
async function settle(date, mine){
  const c = waiting()[date];
  if (!c) return;
  if (mine){ c.was = c.server; delete c.problem; delete c.server; saveQueue(); return flush(); }
  dequeue(date);
  try{ R = await decrypt(blob, pass); }catch(e){}
  paint();
}

/* ---------- bulk edit in List: change many days, save once ---------- */
const canBulk = () => !!(API && session && R && R.me && session.who === R.me);
const bulkItems = () => Object.entries(bulk.rows).filter(([,r]) => r.duty !== r.was || r.ot !== r.wasOt)
  .map(([date,r]) => ({date, duty:r.duty, was:r.was, ot:r.ot}));
const saveLabel = () => { const n = bulkItems().length; return bulk.saving ? 'Saving…' : n ? `Save ${n} day${n>1?'s':''}` : 'Save'; };
async function startBulk(){
  const b = bulk = {loading:true, rows:{}, errors:{}}; paint(); toToday();
  const fill = days => {
    for (const [d,v] of Object.entries(days)) b.rows[d] = {duty:v.duty, was:v.duty, ot:v.ot, wasOt:v.ot};
    for (const [d,c] of Object.entries(waiting())) if (!c.problem) b.rows[d] = {duty:c.duty, was:c.was, ot:c.ot, wasOt:c.wasOt};
  };
  try{
    const out = await call({op:'range', who:session.who, token:session.token}, 8000);
    if (bulk !== b) return;
    if (out.login) return expired();
    if (out.error) b.error = out.error === 'Unknown request.' ? 'Update the Google script first (deploy a new version).' : out.error;
    else { remember(out.days, Date.now()); fill(out.days); }
  }catch(e){
    if (bulk !== b) return;
    if (known && known.who === session.who){ b.offline = true; fill(known.days); }
    else b.error = 'Could not reach the sheet – check your signal.';
  }
  b.loading = false; paint(); toToday();
}
async function saveBulk(){
  const b = bulk;
  if (!b || b.saving || b.loading) return;
  const items = bulkItems();
  if (!items.length){ bulk = null; return paint(); }
  const late = items.filter(i => tooLate(i.date, i.duty, i.was));
  if (late.length){ b.errors = {}; late.forEach(i => { b.errors[i.date] = LATE; }); b.error = 'Nothing was saved – see the red rows.'; return paint(); }
  b.saving = true; b.error = ''; b.errors = {}; paint();
  try{
    const out = await call({op:'saveMany', who:session.who, token:session.token, items});
    if (out.login) return expired();
    if (out.error) b.error = out.error;
    else{
      let warn = '';
      for (const r of out.results){
        const row = b.rows[r.date], sent = items.find(i => i.date === r.date);
        if (r.error){
          b.errors[r.date] = r.error;
          if (r.stale){ row.duty = row.was = r.duty; row.ot = row.wasOt = r.ot; }
        }else{
          dequeue(r.date);
          noteSaved(r.date, r.duty, r.ot);
          if (sent.duty !== sent.was) keep(r.date, r.duty);
          row.duty = row.was = r.duty; row.ot = row.wasOt = r.ot;
          if (r.team !== 'ok') warn = 'Saved to your own sheet. ' + r.team;
        }
      }
      msg = warn;
      const bad = Object.keys(b.errors).length;
      if (bad) b.error = `${bad} day${bad>1?'s were':' was'} not saved – see the red rows.`;
      else if (bulk === b) bulk = null;
    }
  }catch(err){
    items.forEach(i => enqueue(i.date, i.duty, i.was, i.ot, b.rows[i.date].wasOt));
    if (bulk === b) bulk = null;
  }
  b.saving = false; paint();
}
async function saveEdit(){
  const e = editing;
  if (!e || e.saving) return;
  if (tooLate(e.date, e.duty, e.was)){ e.error = LATE; return paint(); }
  e.saving = true; e.error = ''; paint();
  try{
    const out = await call({op:'save', who:session.who, token:session.token, date:e.date,
      duty:e.duty, was:e.was, ot:e.ot});
    if (out.login) return expired();
    if (out.error){
      e.error = out.error;
      if (out.stale){ e.duty = e.was = out.duty; e.ot = out.ot; }
    }else{
      noteSaved(e.date, out.duty, out.ot);
      keep(e.date, out.duty);
      dequeue(e.date);
      editing = null;
      msg = out.team === 'ok' ? '' : 'Saved to your own sheet. ' + out.team;
    }
  }catch(err){ enqueue(e.date, e.duty.trim(), e.was, e.ot, e.wasOt); editing = null; }
  if (editing) editing.saving = false;
  paint();
}
/* The whole roster for one driver, one line a day, to scroll like the sheet. */
function listView(){
  const k = R.people.findIndex(p => p.id === R.me), t = today();
  let month = '';
  const from = firstDay();
  const e = bulk, otCol = !!e && R.me === R.owner;
  const rows = Object.keys(R.days).filter(d => d >= from).sort().map(d => {
    const i = info(d, k >= 0 ? R.days[d][k] : '', true), at = new Date(d+'T12:00:00');
    const m = at.toLocaleDateString('en-GB',{month:'long',year:'numeric'});
    const head = m !== month ? `<tr class="month"><td colspan="${e ? (otCol ? 3 : 2) : 5}">${esc(month = m)}</td></tr>` : '';
    const cls = `day${d===t?' now':''}${d<t?' past':''}${redDay(d)?' hol':''}${at.getDay()===1?' mon':''}`;
    const th = `<th>${at.toLocaleDateString('en-GB',{weekday:'short'})} ${at.getDate()}</th>`;
    const code = esc(/^(SP|SB)\d*_/.test(i.code) ? i.code.split('_')[0] : i.code);
    const plain = `<td class="mduty${i.kind==='off'?' x':''}">${code}</td>`;
    if (!e) return `${head}<tr class="${cls}" data-go="${d}">${th}${plain}
      ${['on','off','paid'].map(x => `<td class="mtime">${esc(i.d ? i.d[x] : i.tbc && x==='on' ? 'TBC' : '')}</td>`).join('')}</tr>`;
    const r = e.rows[d], otOk = otCol && r && d >= shift(t,-7);
    const duty = r && d >= openDay() ? `<td><input class="bduty" data-d="${d}" value="${esc(r.duty === r.was ? '' : r.duty)}" placeholder="${esc(r.was)}" ${e.saving?'disabled':''}
        aria-label="Duty ${esc(nice(d))}" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="20"></td>` : plain;
    const ot = otCol ? `<td class="bot">${otOk?`<input type="checkbox" data-o="${d}" aria-label="OT ${esc(nice(d))}" ${r.ot?'checked':''} ${e.saving?'disabled':''}>`:''}</td>` : '';
    const bad = e.errors[d];
    return `${head}<tr class="${cls}${bad?' bad':''}" data-row="${d}">${th}${duty}${ot}</tr>${
      bad?`<tr class="why"><td colspan="3">${esc(bad)}</td></tr>`:''}`;
  }).join('');
  const cols = e ? `<th>Date</th><th>Duty</th>${otCol?'<th>OT</th>':''}` : '<th>Date</th><th>Duty</th><th>Sign On</th><th>Sign Off</th><th>Paid</th>';
  const pen = canBulk() && !e ? `<button class="editpen" data-act="bulk" aria-label="Edit many duties">${PEN}</button>` : '';
  const foot = !e ? '<button class="totoday" data-act="today">Today</button>' : `<div class="bbar">
      ${e.loading?'<div class="bnote">Reading the sheet…</div>':''}${e.offline?'<div class="bnote">No signal – Save keeps changes on this phone and sends them later.</div>':''}${e.error?`<div class="dwarn">${esc(e.error)}</div>`:''}
      <div class="mbtns"><button type="button" data-act="bcancel" ${e.saving?'disabled':''}>Cancel</button>
      <button type="button" data-act="bsave" ${e.loading||e.saving?'disabled':''}>${saveLabel()}</button></div></div>`;
  return `<div class="dbar lbar tlbar">${dutyBar()}${pen}</div>${queueNote()}
    <table class="mine${e?' bulk':''}"><thead><tr>${cols}</tr></thead><tbody>${rows}</tbody></table>
    ${foot}${freshness()}`;
}
/* My own days as bars: time across, one row a day, every day in one long page that scrolls up and down,
   the hours and the month staying at the top. */
function timelineView(){
  const dates = Object.keys(R.days).filter(d => d >= firstDay()).sort();
  const now = new Date().getHours() < 4 ? shift(today(), -1) : today();      // a late duty is still running
  const rows = dates.map(date => ({date, i:myDuty(date)}));
  const {bars, lo, hi, at, marks, uh} = axis(rows);
  const line = b => {
    const {date:d, i} = b, o = new Date(d+'T12:00:00');
    const inside = b.a !== null && b.z !== null ? gbar(b, at)
      : `<span class="gnone${i.kind==='off'?' off':''}">${i.kind==='off' && i.code==='RD' ? 'Rest day' : i.kind==='none' ? '—' : esc(i.code) + (i.tbc ? ' · TBC' : i.kind==='off' ? '' : ' · no times')}</span>`;
    return `<button type="button" class="grow${o.getDay()===1?' mon':''}${d===today()?' today':''}${d===now?' nowrow':''}${redDay(d)?' hol':''}" data-go="${d}" aria-label="${esc(nice(d))}">
      <b class="gwho">${o.toLocaleDateString('en-GB',{weekday:'short'})} ${o.getDate()}</b><span class="gtrack">${inside}${uh}<i class="gnl"></i></span></button>`;
  };
  const months = () => [...new Set(dates.map(d => d.slice(0,7)))].map(m => `<div class="tlm"><h4 class="tlmon">${
    short(m+'-01', {month:'long', year:'numeric'})}</h4>${bars.filter(b => b.date.startsWith(m)).map(line).join('')}</div>`).join('');
  return `<div class="dbar tlbar">${dutyBar()}</div>${queueNote()}
    <div class="gantt tl tlong" data-date="${dates.includes(now) ? now : ''}" data-lo="${lo}" data-hi="${hi}">
      <div class="ghours">${marks}</div>
      <div class="grows">${months()}<i class="gnow" hidden><small></small></i></div>
    </div><button class="totoday" data-act="today">Today</button>${freshness()}`;
}
/* The long timeline opens at the chosen day's week, its Monday just under the hours and month. */
function toWeek(){
  const v = $('view-duty'), first = v.querySelector('.tlong .grow');
  if (!first) return;
  const row = v.querySelector(`.tlong [data-go="${monday(lookDate)}"]`);
  if (!row || row === first) return window.scrollTo(0,0);
  window.scrollBy(0, row.getBoundingClientRect().top - v.querySelector('.tlmon').offsetHeight - v.querySelector('.ghours').getBoundingClientRect().height - v.querySelector('.tlbar').offsetHeight - document.querySelector('header').offsetHeight);
}
/* Where the sticky parts of the long timeline and the list sit: the Day/List/Timeline bar under the app's header,
   then the hours or the column names. */
function setTop(){
  const bar = $('view-duty').querySelector('.tlbar'), root = document.documentElement.style;
  root.setProperty('--headh', document.querySelector('header').offsetHeight + 'px');
  if (bar && bar.offsetHeight) root.setProperty('--barh', bar.offsetHeight + 'px');
}
function toToday(){
  const hit = $('view-duty').querySelector(`[data-go="${today()}"],[data-row="${today()}"]`);
  if (hit) hit.scrollIntoView({block:'center'});
}
function dutyView(){
  if (listMode) return listView();
  if (timeline) return timelineView();
  if (comparing) return compareView();
  const mine = myDuty(lookDate);
  return `<div class="dbar">${dutyBar()}${weekNav(lookDate)}</div>${swapNote()}${queueNote()}
    ${editBox(lookDate)}
    ${mine.kind==='none' ? `<div class="mdcard mdhero"><div class="mdtop"><div class="mdnote">No roster for this date in the sheet.</div>${editPen(lookDate)}${cmpBtn()}</div></div>` : dutyCard(mine, true)}
    ${dayEvents(lookDate)}
    ${freshness()}`;
}
function jobsView(){
  const j = jobs || (R && R.jobs), t = today();
  if (!j) return `<div class="dsum">No job scan yet.</div>${freshness()}`;
  const list = j.list.filter(x => x.deadline >= t).sort((a,b) => a.deadline.localeCompare(b.deadline));
  const left = d => Math.round((new Date(d+'T12:00:00') - new Date(t+'T12:00:00')) / 864e5);
  const cards = list.map(x => {
    const n = left(x.deadline), who = (/\((.+)\)/.exec(x.company)||[])[1] || x.company;
    return `<div class="job"><div class="jtags"><span>${esc(who)}</span>${x.new && j.scanned===t?'<span class="new">New</span>':''}</div>
      <h3>${esc(x.title)}</h3>
      <div class="jmeta">${esc(x.location)} · ${esc(x.salary)}</div>
      <div class="jmeta">Closes <b>${esc(nice(x.deadline))}</b> · ${n===0?'today':n===1?'tomorrow':n+' days left'}</div>
      ${/^https:\/\//.test(x.link)?`<a href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">View job</a>`:''}</div>`;
  }).join('');
  const stale = j.scanned < shift(t,-2);
  return `<div class="dsum">Metrolink vacancies <b class="w">${list.length}</b> · scanned ${esc(nice(j.scanned))}</div>
    ${stale?'<div class="dwarn" style="margin:0 0 10px">The job site has not been read for a few days – check it directly.</div>':''}
    ${cards || '<div class="dsum">No vacancies open.</div>'}${freshness()}`;
}
/* ------------------------------------------------------------------- info */
const EVENT_ICON = {football:'⚽', show:'🎤', run:'🏃'};
async function loadEvents(){
  try{
    const r = await fetch(EVENTS_URL + '?t=' + Date.now(), {cache:'no-store'});
    if (!r.ok) return;
    coming = await r.json(); store.set('fivelink-events', JSON.stringify(coming)); paint();
  }catch(e){}
}
const infoList = kind => (R && R.info && R.info[kind]) || [];
function eventList(){
  if (!coming) return '<div class="dsum">No event list yet.</div>';
  const t = today(), end = shift(t, 30);
  const list = coming.list.filter(e => e.date >= t), shownNow = later ? list : list.filter(e => e.date <= end);
  const part = (d, o) => new Date(d+'T12:00:00').toLocaleDateString('en-GB', o);
  /* One card a day: the date down the left, that day's events beside it. */
  const cards = [...new Set(shownNow.map(e => e.date))].map(d => {
    const items = shownNow.filter(e => e.date === d).map(e => `<div class="eitem"><h3>${EVENT_ICON[e.kind]||''} ${esc(e.title)}</h3>
      <div class="jmeta">${esc(e.venue)}${e.when?' · '+esc(e.when):''}</div>
      ${e.stop?`<div class="estop${/very busy/i.test(e.busy||'')?' hot':''}"><b>${esc(e.stop)}</b>${e.busy?`<span>${esc(e.busy)}</span>`:''}</div>`:''}</div>`).join('');
    const soon = d===t ? 'Today' : d===shift(t,1) ? 'Tmrw' : part(d,{month:'short'});
    return `<div class="eday${d===t?' now':''}" aria-label="${esc(nice(d))}"><div class="ewhen"><small>${part(d,{weekday:'short'})}</small><b>${part(d,{day:'numeric'})}</b><small>${soon}</small></div><div>${items}</div></div>`;
  }).join('');
  const read = new Date(coming.read);
  return `<div class="dsum">Big events · times can change, check with control</div>
    ${coming.failed.length?`<div class="dwarn" style="margin:0 0 10px">Could not read: ${esc(coming.failed.join(', '))}. That part may be out of date.</div>`:''}
    ${cards || '<div class="dsum">Nothing big in the next 30 days.</div>'}
    ${!later && list.length > shownNow.length ? `<button type="button" class="infobtn iwide" data-act="later">Show later events (${list.length - shownNow.length})</button>` : ''}
    <div class="dfoot">Updated ${esc(read.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))} · Premier League home games, AO Arena, and others added by hand. Co-op Live and cup games are not included. Busy times are estimates.</div>`;
}
/* Codes by area, a tile each; the whole tile copies. A note written "label – code" is a second
   code and gets its own tile. */
function codeList(){
  const items = infoList('codes');
  const tile = (place, code, label) => `<button type="button" class="ktile" data-copy="${esc(code)}" aria-label="Copy ${esc(place)} ${esc(label)} code"><span>${esc(place)}${label?`<small>${esc(label)}</small>`:''}</span><b>${esc(code)}</b></button>`;
  const both = x => {
    const extra = /^(.+?)\s+[–-]\s+(\S+)$/.exec(x.note || '');
    return extra ? tile(x.place, x.code, '') + tile(x.place, extra[2], extra[1]) : tile(x.place, x.code, x.note);
  };
  return [...new Set(items.map(x => x.area || 'Other'))].map(area =>
    `<h4 class="carea">${esc(area)}</h4><div class="ktiles">${items.filter(x => (x.area || 'Other') === area).map(both).join('')}</div>`).join('');
}
/* ---------------------------------------------------------------- depot maps */
let maps = null, mapsNote = '', mapsBusy = false;
/* which of the three maps: Queens Road, Trafford or the network */
let depot = ['Q','TF'].includes(store.get('fivelink-depot')) ? store.get('fivelink-depot') : 'net', zoom = innerWidth < 600 ? 2.2 : 1;
/* The maps are a big file of their own: fetched when first wanted, then kept on the phone. */
async function loadMaps(){
  if (mapsBusy || !pass) return;
  mapsBusy = true;
  const open_ = async text => { maps = await unseal(text, pass); };
  const kept = store.get('fivelink-maps');
  if (kept && !maps){ try{ await open_(kept); paintMaps(); }catch(e){} }
  try{
    const r = await fetch(MAPS_URL + '?t=' + Date.now(), {cache:'no-store'});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    if (text !== kept || !maps){ await open_(text); store.set('fivelink-maps', text); paintMaps(); }
  }catch(e){ if (!maps){ mapsNote = 'Could not load the maps – connect to the internet once.'; paintMaps(); } }
  mapsBusy = false;
}
function paintMaps(){
  if (tab !== 'info' || infoPage !== 'map' || depot === 'net') return;
  const box = document.querySelector('#view-info .mapbox'); if (box) box.remove();
  paint();
}
const MAPS = {Q:'Queens Road Depot', TF:'Trafford Depot', net:'Metrolink Map'};
function depotSvg(){
  if (depot === 'TF') return {w:2800, h:1450, box:'250 600 2800 1450', body:maps.TF.svg};
  return {w:maps.qw, h:maps.qh, box:`0 0 ${maps.qw} ${maps.qh}`, body:maps.QR};
}
/* One Map page, three maps. The depot plans are private; TfGM's network map is public (and kept
   for offline use by the service worker). */
function mapView(){
  const pick = `<div class="dmode mpick">${Object.entries(MAPS).map(([k,l]) => `<button type="button" data-depot="${k}" class="${depot===k?'on':''}">${l.replace(/ (?=\S+$)/,'<br>')}</button>`).join('')}</div>`;
  const zooms = note => `<div class="mzoom"><button type="button" data-zoom="-1" aria-label="Zoom out">−</button><button type="button" data-zoom="1" aria-label="Zoom in">+</button>${note}</div>`;
  if (depot === 'net') return `${pick}<div class="mapbox" data-d="net">${zooms('<span class="dsum">© TfGM · September 2026</span>')}
    <div class="mwrap"><img class="msvg" src="metrolink-map.svg" alt="Metrolink network map" data-w="6250" data-h="4442"></div></div>`;
  if (!R) return pick + lockView();
  loadMaps();
  if (!maps || !maps.QR) return `${pick}<div class="dsum">${esc(mapsNote || 'Loading the maps…')}</div>`;
  const m = depotSvg();
  return `${pick}<div class="mapbox" data-d="${depot}">${zooms('')}
    <div class="mwrap"><svg class="msvg" viewBox="${m.box}" data-w="${m.w}" data-h="${m.h}" xmlns="http://www.w3.org/2000/svg">${m.body}</svg></div></div>`;
}
function fitMap(){
  const wrap = document.querySelector('#view-info .mwrap'); if (!wrap || !wrap.clientWidth) return;
  const svg = wrap.firstElementChild, k = wrap.clientWidth / Number(svg.dataset.w) * zoom;
  svg.style.width = Number(svg.dataset.w) * k + 'px'; svg.style.height = Number(svg.dataset.h) * k + 'px';
}
/* Zoom about a point of the window on the map, so that the spot under the fingers stays there. */
function zoomMap(next, x, y){
  const wrap = document.querySelector('#view-info .mwrap'); if (!wrap) return;
  const was = zoom; zoom = Math.min(6, Math.max(.8, next));
  const left = (wrap.scrollLeft + x) * zoom / was - x, top = (wrap.scrollTop + y) * zoom / was - y;
  fitMap(); wrap.scrollLeft = left; wrap.scrollTop = top;
}
/* Two fingers on the map zoom the map, not the page; one finger still scrolls it. */
let pinch = null;
function pinched(e){
  const wrap = e.target.closest && e.target.closest('.mwrap');
  if (!wrap || e.touches.length !== 2) return pinch = null;
  e.preventDefault();
  const [a, b] = e.touches, box = wrap.getBoundingClientRect(), apart = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const x = (a.clientX + b.clientX) / 2 - box.left, y = (a.clientY + b.clientY) / 2 - box.top;
  if (pinch){
    zoomMap(zoom * apart / pinch.apart, pinch.x, pinch.y);
    wrap.scrollLeft += pinch.x - x; wrap.scrollTop += pinch.y - y;
  }
  pinch = {apart, x, y};
}
['touchstart','touchmove'].forEach(n => $('view-info').addEventListener(n, pinched, {passive:false}));
['touchend','touchcancel'].forEach(n => $('view-info').addEventListener(n, () => { pinch = null; }));
/* Owner only: every baseline card as the app received it, to check the extraction against the PDF. */
const CARD_FIELDS = [['Type',11],['Sign On',0],['Sign On At',18],['1st Set',3],['First Half Start',6],['1H Start At',19],
  ['1H Take Over Time',20],['1H Take Over At',21],['First Half Finish',7],['1H Finish At',22],['MB Location',4],['MB Finish Time',23],
  ['MB Finish At',24],['2nd Set',5],['Second Half Start',8],['2H Start At',25],['2H Hand Over Time',26],['2H Hand Over At',27],
  ['Second Half Finish',9],['2H Finish At',28],['Sign Off',1],['Paid Time',2],['FHNDT',12],['SHNDT',13],['FHDT',14],['SHDT',15],
  ['TDT',16],['TNDT',17],['Driving %',10]];
let cardFrom = '', cardNo = '', cardFind = '';
const isOwner = () => !!R && R.me === R.owner;
/* the set in force today, unless another was picked */
function cardSet(){
  const now = R.base.filter(b => b.from <= today()).pop() || R.base[0];
  return R.base.find(b => b.from === cardFrom) || now;
}
const cardList = () => { const q = cardFind.toUpperCase().replace(/\s+/g,''); return Object.keys(cardSet().cards).sort().filter(n => n.includes(q)); };
function cardGrid(){
  const list = cardList();
  return `<div class="dsum">${list.length} cards</div><div class="cardgrid">${list.map(n => `<button type="button" data-card="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
}
function cardsView(){
  const set = cardSet(), v = set.cards[cardNo];
  const btn = (act, label) => `<button type="button" data-act="${act}">${label}</button>`;
  const sets = R.base.map(b => `<button type="button" data-cset="${b.from}" class="${b === set ? 'on' : ''}">From ${esc(nice(b.from).replace(/^\S+ /,''))}</button>`).join('');
  if (!v){
    return `<div class="dmode cardsets">${sets}</div><div class="cardbar"><input id="cardFind" type="search" inputmode="numeric" placeholder="Duty number" value="${esc(cardFind)}" autocomplete="off">${btn('crand','Random')}</div><div id="cardGrid">${cardGrid()}</div>`;
  }
  const rows = CARD_FIELDS.map(([k,i]) => `<div><span>${k}</span><b>${esc(v[i] || '—')}</b></div>`).join('');
  return `<div class="dmode cardsets">${sets}</div><div class="cardbar nav">${btn('clist','‹ List')}${btn('cprev','‹ Prev')}${btn('cnext','Next ›')}${btn('crand','Random')}</div>${
    dutyCard({code:cardNo, kind:'work', d:pack(v, `Baseline card from ${nice(set.from)}`, '', '')}, false, '2000-01-01')}<div class="mdcard cardraw">${rows}</div>`;
}
function adminView(){
  const bar = `<div class="dmode">${[['cards','Duty Card'],['usage','Usage']].map(([k,l]) =>
    `<button type="button" data-admin="${k}" class="${adminPage===k?'on':''}">${l}</button>`).join('')}</div>`;
  return bar + (adminPage === 'usage' ? '<div class="dsum">Not built yet.</div>' : cardsView());
}
function infoView(){
  if (infoPage === 'maps' || infoPage === 'net') infoPage = 'map';          // the two map tabs became one
  const tabs = [['events','Events'],['contacts','Contacts'],['codes','Amenities Code'],['map','Map'],['jobs','Jobs']];
  if (infoPage === 'cards') infoPage = 'admin';                              // Duty Card moved under Admin
  if (isOwner()) tabs.push(['admin','Admin']);
  else if (infoPage === 'admin' && R) infoPage = 'events';               // not before we know who this is
  const bar = `<div class="dbar"><div class="dmode"${tabs.length > 5 ? ` style="--tabs:${tabs.length}"` : ''}>${tabs.map(([k,l]) => `<button type="button" data-info="${k}" class="${infoPage===k?'on':''}">${l.replace(/ /g,'<br>')}</button>`).join('')}</div></div>`;
  if (infoPage === 'events') return bar + eventList();
  if (infoPage === 'jobs') return bar + jobsView();          // public: no login needed
  if (infoPage === 'map') return bar + mapView();
  if (!R) return bar + lockView();
  if (infoPage === 'contacts') return bar + contactList();
  if (infoPage === 'admin') return bar + adminView();
  return `${bar}<div class="dsum">Tap a code to copy it</div>
    ${codeList() || '<div class="dsum">Nothing here yet.</div>'}`;
}
/* The first contact gets the full width, the rest sit two by two; the whole tile dials.
   A leading depot code ("TRD Driver Supervisor") is the tile's heading. */
const PHONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1z"/></svg>';
function contactList(){
  const tiles = infoList('contacts').map(x => {
    const dial = String(x.number).replace(/[^\d+]/g,''), part = String(x.name).match(/^([A-Z0-9]{2,4})\s+(.+)$/);
    const shown = /^0161\d{7}$/.test(dial) ? `${dial.slice(0,4)} ${dial.slice(4,7)} ${dial.slice(7)}` : x.number;
    return `<a class="ctile" href="tel:${esc(dial)}" aria-label="Call ${esc(x.name)}"><b>${esc(part ? part[1] : x.name)}</b>${
      part ? `<span>${esc(part[2])}</span>` : ''}<small>${esc(shown)}</small><i>${PHONE}</i></a>`;
  }).join('');
  return tiles ? `<div class="ctiles">${tiles}</div>` : '<div class="dsum">Nothing here yet.</div>';
}
/* ---------------------------------------------------------------- profile */
let asking = null;          // {who} while the profile sheet is open
/* A line that says something was done, then goes. */
function toast(text){
  const old = document.querySelector('.toast'); if (old) old.remove();
  const el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role','status'); el.textContent = text;
  document.body.append(el); setTimeout(() => el.remove(), 4000);
}
/* While the sheet is up the page behind it is pinned, or a swipe past its end drags the page. */
let pinned = null;
function pinPage(on){
  const s = document.body.style;
  if (on && pinned === null){ pinned = window.scrollY; Object.assign(s, {position:'fixed', top:`-${pinned}px`, left:'0', right:'0'}); }
  else if (!on && pinned !== null){ Object.assign(s, {position:'', top:'', left:'', right:''}); window.scrollTo(0, pinned); pinned = null; }
}
function paintProfile(error){
  const box = $('profile');
  pinPage(!!asking);
  box.classList.toggle('on', !!asking);
  if (!asking) return box.innerHTML = '';
  const who = asking.who;
  const list = R ? R.people.map(p => p.id) : names;
  const choosing = !API && R && R.profiles && !R.me;          // without a login, a first choice cannot be skipped
  const signed = API && session && R;
  const kept = signed ? calKept() : null;
  const calendar = kept && kept.email
    ? '<div class="mbtns calbtns"><button type="button" data-p="calstop">Unlink calendar</button><button type="button" data-p="calopt">Customise calendar</button></div>'
    : '<button type="button" class="chpw" data-p="gcal">Add my duties to Google Calendar</button>';
  const change = signed && !who
    ? calendar + (isOwner() ? '<button type="button" class="chpw" data-p="casc">Cascade timesheet</button>' : '')
      + '<button type="button" class="chpw" data-p="change">Change my password</button>' : '';
  const foot = who || asking.change || asking.done || asking.cal || asking.casc ? '' : `${change}<div class="mbtns pfoot">${choosing ? '' : '<button type="button" data-p="close">Cancel</button>'}${
    R ? '<button type="button" data-p="logout">Logout</button>' : ''}</div>`;
  let body;
  const field = (name, label, auto) => `<input type="password" name="${name}" placeholder="${label}" aria-label="${label}"
    autocapitalize="off" autocorrect="off" autocomplete="${auto}">`;
  if (asking.casc) body = cascBody(asking.casc);
  else if (asking.cal) body = calBody(asking.cal);
  else if (asking.done) body = `<p>Password changed for <b>${esc(session.who)}</b>.</p><div class="mbtns"><button type="button" data-p="close">Done</button></div>`;
  else if (asking.change) body = `<form><p>New password for <b>${esc(session.who)}</b> (6 characters or more)</p>
      ${field('current','Current password','current-password')}${field('next','New password','new-password')}${field('again','New password again','new-password')}
      ${error?`<div class="dwarn">${esc(error)}</div>`:''}
      <div class="mbtns"><button type="button" data-p="back">Back</button><button type="submit" ${asking.busy?'disabled':''}>${
        asking.busy?'Saving…':'Save'}</button></div></form>`;
  else if (!API && (!R || !R.profiles)) body = '<p>Unlock with the passcode on the My Duty tab first.</p>';
  else if (who) body = `<form><p>Password for <b>${esc(who)}</b></p>
      <input type="password" autocapitalize="off" autocorrect="off" autocomplete="current-password" placeholder="Password">
      ${error?`<div class="dwarn">${esc(error)}</div>`:''}
      <div class="mbtns"><button type="button" data-p="back">Back</button><button type="submit" ${asking.busy?'disabled':''}>${
        asking.busy?'Checking…':API?'Log in':'Switch'}</button></div></form>`;
  else if (signed) body = `<p>You are <b>${esc(session.who)}</b>. To change driver, log out and log in again.</p>`;
  else body = `<p>${R && R.me && !API?`You are <b>${esc(R.me)}</b>. Tap another name to switch.`:'Who are you?'}</p>
      ${error?`<div class="dwarn">${esc(error)}</div>`:''}
      <div class="plist">${list.map(id => `<button data-who="${esc(id)}" class="${R && id===R.me?'on':''}">${esc(id)}</button>`).join('')}</div>`;
  const was = box.firstElementChild ? box.firstElementChild.scrollTop : 0;
  const title = asking.casc ? 'Cascade timesheet' : asking.cal && asking.cal.page === 'opt' ? 'Calendar display' : 'Profile';
  const shut = title === 'Profile' ? '' : '<button type="button" class="calx" data-p="close" aria-label="Close">✕</button>';
  box.innerHTML = `<div class="card${shut ? ' calpage' : ''}">${shut}<h3>${title}</h3>${body}${foot}</div>`;
  box.firstElementChild.scrollTop = was;
}
/* Cascade: the login is locked on this phone with the server's public key before it leaves, so the script
   that keeps it cannot read it. Nothing reads it back to the phone. */
const CASCADE_KEY = '__CASCADE_KEY__';
async function lockLogin(u, p){
  const raw = Uint8Array.from(atob(CASCADE_KEY), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', raw, {name:'RSA-OAEP', hash:'SHA-256'}, false, ['encrypt']);
  const out = await crypto.subtle.encrypt({name:'RSA-OAEP'}, key, new TextEncoder().encode(JSON.stringify({u, p})));
  return btoa(String.fromCharCode(...new Uint8Array(out)));
}
/* The phone's own check (Face ID, fingerprint or passcode) before the login is saved or removed. It guards an
   unlocked phone in someone else's hands and nothing more: the script does not verify it. A phone that offers
   no such check is let through. The passkey is made on first use; a failed attempt forgets its id, so one
   deleted from the keychain does not lock the driver out (making it again asks for the same check). */
let canCheck = false;
const findCheck = async () => { try {
  canCheck = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
} catch (e) { canCheck = false; } };
async function ownerCheck(){
  if (!canCheck) return true;
  const challenge = crypto.getRandomValues(new Uint8Array(32)), kept = store.get('fivelink-pk');
  try {
    if (kept) await navigator.credentials.get({publicKey:{challenge, userVerification:'required', timeout:60000,
      allowCredentials:[{type:'public-key', id:Uint8Array.from(atob(kept), c => c.charCodeAt(0)), transports:['internal']}]}});
    else {
      const made = await navigator.credentials.create({publicKey:{challenge, timeout:60000, rp:{name:'FiveLink'},
        user:{id:new TextEncoder().encode(session.who), name:session.who, displayName:'FiveLink ' + session.who},
        pubKeyCredParams:[{type:'public-key', alg:-7}, {type:'public-key', alg:-257}],
        authenticatorSelection:{authenticatorAttachment:'platform', userVerification:'required', residentKey:'preferred'}}});
      store.set('fivelink-pk', btoa(String.fromCharCode(...new Uint8Array(made.rawId))));
    }
    return true;
  } catch (e) { store.del('fivelink-pk'); return false; }
}
const UNCHECKED = 'Not verified – nothing was changed.';
function cascBody(c){
  if (c.loading) return '<p>Checking…</p>';
  const field = (name, label, type) => `<input type="${type}" name="${name}" placeholder="${label}" aria-label="${label}"
    autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="${type === 'password' ? 'new-password' : 'off'}" maxlength="100">`;
  return `${c.saved ? `<p><b>Login saved</b> ${esc(new Date(c.saved).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</p>` : ''}
    ${c.note ? `<p><b>Last:</b> ${esc(c.note)}</p>` : ''}
    <form><p>${c.saved ? 'Type both again to replace it.' : 'Your Cascade login.'}</p>
    ${field('user','Cascade username','text')}${field('pass','Cascade password','password')}
    ${c.error ? `<div class="dwarn">${esc(c.error)}</div>` : ''}
    <div class="mbtns"><button type="button" data-p="back">Back</button><button type="submit" ${c.busy?'disabled':''}>${c.busy?'Saving…':'Save login'}</button></div></form>
    ${c.saved ? '<button type="button" class="chpw" data-p="cascdrop">Remove my login</button>' : ''}
    <p class="calhint">Locked on this phone before it is sent; only the FiveLink server can open it. Your week is filled when you first save your login, when your duties change, and each Monday, usually within 20 minutes. Your own changes in Cascade and submitted weeks are never overwritten; submitting stays with you.</p>`;
}
async function cascCall(more){
  const mine = asking;
  try {
    const out = await call({op:'cascade', who:session.who, token:session.token, ...more});
    if (asking !== mine) return;
    if (out.login) return expired();
    asking.casc = out.error ? {saved:mine.casc.saved, error:out.error === 'Unknown request.' ? 'The script has not been updated yet.' : out.error}
      : {saved:out.saved, note:out.note};
  } catch (e) {
    if (asking !== mine) return;
    asking.casc = {saved:mine.casc.saved, error:'No signal – nothing was changed.'};
  }
  paintProfile();
}
async function cascSave(form){
  const u = form.elements.user.value.trim(), p = form.elements.pass.value;
  if (!u || !p || new TextEncoder().encode(u + p).length > 250){ asking.casc.error = 'Type both your username and password.'; return paintProfile(); }
  const mine = asking, saved = asking.casc.saved;
  document.activeElement.blur();
  const ok = await ownerCheck();
  if (asking !== mine) return;
  asking.casc = ok ? {saved, busy:true} : {saved, error:UNCHECKED};
  paintProfile();
  if (ok) cascCall({box: await lockLogin(u, p)});
}
async function cascDrop(){
  /* the phone's check is the confirmation where there is one; a dialog first would use up the tap iOS needs */
  if (!canCheck && !confirm('Remove your Cascade login?')) return;
  const mine = asking, saved = asking.casc.saved;
  const ok = await ownerCheck();
  if (asking !== mine) return;
  asking.casc = ok ? {loading:true} : {saved, error:UNCHECKED};
  paintProfile();
  if (ok) cascCall({drop:true});
}
/* Google Calendar: the driver gives an address, the script shares their own calendar with it. */
const calKept = () => {
  const k = JSON.parse(store.get('fivelink-cal') || 'null');
  return k && session && k.who === session.who ? k : null;
};
const calKeep = out => store.set('fivelink-cal', JSON.stringify({who:session.who, email:out.email, name:out.name, opt:out.opt}));
/* Ask the script quietly, so the sheet shows the right buttons. */
async function calStatus(){
  let out;
  try{ out = await call({op:'calendar', who:session.who, token:session.token}); }
  catch(e){ return; }
  if (out.login) return expired();
  if (out.error) return;
  calKeep(out);
  if (asking && !asking.who && !asking.cal && !asking.change && !asking.done) paintProfile();
}
const CAL_PARTS = [['code','Duty code'],['on','Sign on'],['off','Sign off'],['mbloc','Meal location'],['paid','Paid hours'],
  ['h1','First half'],['mb','Meal break'],['h2','Second half'],['sets','Set numbers']];
const CAL_NOTES = ['paid','h1','mb','h2','sets','mbloc'];
const CAL_SYMBOLS = [',','.','~','(',')','[',']','<','>','|','@','/'];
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
/* A box of the driver's own words is kept as "text:…". */
const isText = k => k.startsWith('text:');
const textOf = k => isText(k) ? k.slice(5) : '';
/* The next duty with a card, to show what the choice looks like (made-up times if there is none). */
function calSample(){
  const k = R.people.findIndex(p => p.id === session.who);
  for (const date of Object.keys(R.days).filter(d => d >= today()).sort()){
    const i = info(date, R.days[date][k]);
    if (i.d && i.d.h1f) return {code:i.code, date, d:i.d};
  }
  return {code:'QR0000', date:today(), d:{on:'06:00', off:'14:00', paid:'07:30', set1:'1', mbLoc:'VIC > QRD', set2:'2',
    h1s:'06:15', h1f:'10:00', h2s:'11:00', h2f:'13:55'}};
}
/* The same wording as dutyEntry_ in apps_script/Publish.gs. */
function calPreview(c){
  const s = calSample(), d = s.d, has = k => c.notes.includes(k);
  const span = (a, b) => a && b ? `${a}>>${b}` : '', sets = [d.set1, d.set2].filter(Boolean).join('/');
  const part = {code:s.code, on:d.on, off:d.off, mbloc:d.mbLoc, paid:d.paid, h1:span(d.h1s, d.h1f), mb:span(d.h1f, d.h2s),
    h2:span(d.h2s, d.h2f), sets:sets ? `Set ${sets}` : ''};
  const set = n => !n || !has('sets') ? '' : ` · set ${n}`, notes = [], left = [];
  if (has('paid') && d.paid) notes.push(`Paid ${d.paid}`);
  if (has('h1') && d.h1f) notes.push(`First half ${d.h1s} >> ${d.h1f}${set(d.set1)}`); else if (d.set1) left.push(d.set1);
  if (has('mb') && d.h1f && d.h2s) notes.push(`Meal break ${d.h1f} >> ${d.h2s}${has('mbloc') && d.mbLoc ? ` (${d.mbLoc})` : ''}`);
  else if (has('mbloc') && d.mbLoc) notes.push(`Meal location ${d.mbLoc}`);
  if (has('h2') && d.h2s) notes.push(`Second half ${d.h2s} >> ${d.h2f}${set(d.set2)}`); else if (d.set2) left.push(d.set2);
  if (has('sets') && left.length) notes.push(`Set ${left.join(' / ')}`);
  const day = new Date(s.date + 'T12:00:00').toLocaleDateString('en-GB', {weekday:'short', day:'numeric', month:'short'});
  return `<div class="calprev"><b>${esc(c.title.some(k => part[k] || textOf(k)) ? calJoin(c.title.map(k => isText(k) ? textOf(k) : CAL_SYMBOLS.includes(k) ? k : part[k])) : s.code)}</b>
    <div>${esc(day)} · ${esc(d.on)} – ${esc(d.off)}</div>${notes.length ? `<div class="n">${notes.map(esc).join('<br>')}</div>` : ''}</div>`;
}
function calOptions(c){
  const label = k => isText(k) ? esc(textOf(k) || 'Text') : CAL_SYMBOLS.includes(k) ? esc(k) : CAL_PARTS.find(p => p[0] === k)[1];
  const typing = c.at != null && isText(c.title[c.at])
    ? `<input type="text" class="caltext" maxlength="40" value="${esc(textOf(c.title[c.at]))}" placeholder="Type anything" aria-label="Your text" enterkeyhint="done">` : '';
  const mine = c.title.map((k, i) => `<button type="button" class="calchip${c.at===i?' on':''}" data-at="${i}">${label(k)}</button>`).join('');
  const tools = c.at == null ? '' : `${typing}<div class="calmove"><button type="button" data-move="-1" ${c.at?'':'disabled'}>◀ Move</button><button
    type="button" data-move="1" ${c.at < c.title.length - 1?'':'disabled'}>Move ▶</button><button type="button" data-drop="1">✕ Remove</button></div>`;
  const words = CAL_PARTS.filter(([k]) => !c.title.includes(k))
    .map(([k, l]) => `<button type="button" class="calchip" data-add="${k}">＋ ${l}</button>`).join('');
  const symbols = CAL_SYMBOLS.map(k => `<button type="button" class="calsym" data-add="${esc(k)}">${esc(k)}</button>`).join('');
  const ticks = CAL_NOTES.map(k => `<button type="button" class="caltick${c.notes.includes(k)?' on':''}" data-note="${k}" aria-pressed="${c.notes.includes(k)}"><i>${
    c.notes.includes(k)?'✓':''}</i>${CAL_PARTS.find(p => p[0] === k)[1]}</button>`).join('');
  return `<h4>Preview</h4>${calPreview(c)}
    <h4>Your title</h4><p class="calhint">Tap a box to move or remove it.</p><div class="calmine">${mine || '<p class="calhint">Empty – shows the duty code.</p>'}</div>${tools}
    <h4>Add</h4><div><button type="button" class="calchip" data-add="text:">＋ Text</button>${words}</div><div class="calsyms">${symbols}</div>
    <h4>Notes (inside the entry)</h4><div>${ticks}</div>
    <button type="button" class="chpw" data-p="calhelp">How to see it on your phone</button>
    ${c.error ? `<div class="dwarn">${esc(c.error)}</div>` : ''}
    <div class="mbtns"><button type="button" data-p="back">Back</button><button type="button" class="calsave" data-p="calsave" ${c.busy?'disabled':''}>${c.busy?'Saving…':'Save'}</button></div>`;
}
function calBody(c){
  const back = '<button type="button" data-p="back">Back</button>';
  const err = c.error ? `<div class="dwarn">${esc(c.error)}</div>` : '';
  if (c.loading) return `<p>Checking…</p><div class="mbtns">${back}</div>`;
  if (c.page === 'opt') return calOptions(c);
  if (c.email) return `<p><b>${esc(c.name)}</b> is shared with <b>${esc(c.email)}</b>.</p>
    <ol class="calhelp"><li>Open the email from Google at that address and tap <b>Add this calendar</b>.</li>
    <li><b>${esc(c.name)}</b> appears under <b>Other calendars</b>. Duties fill in within about 30 minutes.</li>
    <li><b>iPhone (Apple Calendar):</b> Settings → Apps → Calendar → Calendar Accounts → Add Account → Google.
      Then open <a href="https://calendar.google.com/calendar/syncselect" target="_blank" rel="noopener noreferrer">calendar.google.com/calendar/syncselect</a>,
      tick <b>${esc(c.name)}</b> and Save.</li>
    <li><b>Android:</b> Google Calendar app → ☰ → tick <b>${esc(c.name)}</b>.</li></ol>
    ${err}<div class="mbtns">${back}</div>`;
  return `<form><p>Your Google account email. Your duties are shared to it as a calendar you can read.</p>
    <input type="email" name="email" value="${esc(c.typed||'')}" placeholder="name@gmail.com" aria-label="Email" autocapitalize="off" autocorrect="off" autocomplete="email">
    ${err}<div class="mbtns">${back}<button type="submit" ${c.busy?'disabled':''}>${c.busy?'Sharing…':'Submit'}</button></div></form>`;
}
async function calCall(op, extra){
  const c = asking.cal;
  c.busy = true; c.error = ''; paintProfile();
  let out;
  try{ out = await call({op, who:session.who, token:session.token, ...extra}); }
  catch(e){ out = {error:'No signal – try again.'}; }
  if (!asking || asking.cal !== c) return;
  if (out.login) return expired();
  c.busy = c.loading = false;
  if (out.error) c.error = out.error === 'Unknown request.' ? 'Calendars are not switched on yet.' : out.error;
  else {
    calKeep(out);
    if (op === 'calendarLeave') asking = {who:null};
    else if (op === 'calendarOptions'){ asking = null; toast('Saved – your calendar updates within about 30 minutes.'); }
    else Object.assign(c, {email:out.email, name:out.name});
  }
  paintProfile();
}
async function openLogin(){
  asking = {who:null}; paintProfile();
  if (API && session && R) calStatus();
  if (!API || R) return;
  try{ const out = await call({op:'names'}); names = out.names || names; store.set('fivelink-names', JSON.stringify(names)); }
  catch(e){ if (!names.length) return paintProfile('Connect to the internet to log in.'); }
  if (asking && !asking.who) paintProfile();
}
async function logIn(who, typed){
  asking.busy = true; paintProfile();
  let out;
  try{ out = await call({op:'login', who, password:typed}); }
  catch(e){ out = {error:'Could not reach the login – check your signal.'}; }
  if (!asking) return;
  if (out.error){ asking.busy = false; return paintProfile(out.error); }
  session = {who, token:out.token}; store.set('fivelink-session', JSON.stringify(session));
  store.set('fivelink-me', who); asking = null; editing = bulk = null; open = {}; paintProfile();
  ping();
  if (R && pass === out.key){ R.me = who; show(tab); flush(); return learn(true); }
  blob = null; store.del('fivelink-roster'); R = null;
  await unlock(out.key);
}
/* Errors are written into the form as it stands, so nothing typed is lost. */
function formError(form, text){
  let box = form.querySelector('.dwarn');
  if (!box){ box = document.createElement('div'); box.className = 'dwarn'; form.querySelector('.mbtns').before(box); }
  box.textContent = text;
}
async function changePassword(form){
  const value = n => form.elements[n].value.trim().toLowerCase(), save = form.querySelector('[type=submit]');
  if (value('next').length < 6) return formError(form, 'Use at least 6 characters.');
  if (value('next') !== value('again')) return formError(form, 'The two new passwords are not the same.');
  save.disabled = true; save.textContent = 'Saving…';
  let out;
  try{ out = await call({op:'password', who:session.who, token:session.token, current:value('current'), password:value('next')}); }
  catch(e){ out = {error:'No signal – the password was not changed.'}; }
  if (!asking || !asking.change) return;
  if (!out.token){
    save.disabled = false; save.textContent = 'Save';
    return formError(form, out.error === 'Unknown request.' ? 'Changing passwords is not switched on yet.' : out.error || 'Not changed.');
  }
  session.token = out.token; store.set('fivelink-session', JSON.stringify(session));
  asking = {who:null, done:true}; paintProfile();
}
window.openProfile = openLogin;
$('profile').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.p === 'close'){ asking = null; paintProfile(); }
  else if (b.dataset.p === 'logout'){
    if (Object.values(queue).some(q => Object.keys(q).length) && !confirm('Changes not yet sent will be lost. Log out?')) return;
    /* forget everything private on this phone, then start again from the lock screen */
    ['pass','roster','me','session','pending','queue','range','mine-conf','mine','mine-at','cal'].forEach(k => store.del('fivelink-' + k));
    location.reload();
  }
  else if (b.dataset.p === 'back'){ asking = {who:null}; paintProfile(); }
  else if (b.dataset.p === 'change'){ asking = {who:null, change:true}; paintProfile(); }
  else if (b.dataset.p === 'casc'){ asking = {who:null, casc:{loading:true}}; paintProfile(); findCheck(); cascCall(); }
  else if (b.dataset.p === 'cascdrop') cascDrop();
  else if (b.dataset.p === 'gcal'){ asking = {who:null, cal:{loading:true}}; calCall('calendar'); }
  else if (b.dataset.p === 'calstop'){
    const k = calKept();
    if (!k || !confirm(`Stop sharing your duty calendar with ${k.email}?`)) return;
    asking = {who:null, cal:{email:k.email, name:k.name}}; calCall('calendarLeave');
  }
  else if (b.dataset.p === 'calopt'){
    const k = calKept(), opt = k.opt || {title:['code'], notes:CAL_NOTES};
    asking = {who:null, cal:{page:'opt', email:k.email, name:k.name, title:[...opt.title], notes:[...opt.notes]}}; paintProfile();
  }
  else if (b.dataset.p === 'calhelp'){ asking.cal.page = ''; paintProfile(); }
  else if (b.dataset.p === 'calsave') calCall('calendarOptions', {title:asking.cal.title, notes:asking.cal.notes});
  else if (b.dataset.at){ const c = asking.cal; c.at = c.at === +b.dataset.at ? null : +b.dataset.at; paintProfile(); }
  else if (b.dataset.add || b.dataset.move || b.dataset.drop || b.dataset.note){
    const c = asking.cal, at = c.at;
    if (b.dataset.note) c.notes = c.notes.includes(b.dataset.note) ? c.notes.filter(x => x !== b.dataset.note) : [...c.notes, b.dataset.note];
    else if (b.dataset.drop){ c.title.splice(at, 1); c.at = null; }
    else if (b.dataset.move){ const to = at + +b.dataset.move; [c.title[at], c.title[to]] = [c.title[to], c.title[at]]; c.at = to; }
    else if (c.title.length < 30){                      // after the chosen box, or at the end
      const where = at == null ? c.title.length : at + 1;
      c.title.splice(where, 0, b.dataset.add); if (at != null || isText(b.dataset.add)) c.at = where;
    }
    paintProfile();
    if (b.dataset.add === 'text:'){                   // straight to the keyboard
      const input = $('profile').querySelector('.caltext');
      if (input){ input.focus(); input.scrollIntoView({block:'center'}); }
    }
  }
  else if (b.dataset.who){
    if (R && b.dataset.who === R.me && (!API || session)){ asking = null; paintProfile(); }
    else { asking = {who:b.dataset.who}; paintProfile(); }
  }
});
/* Typing changes the box and the preview in place: repainting would close the keyboard. */
$('profile').addEventListener('input', e => {
  if (!e.target.classList.contains('caltext')) return;
  const c = asking.cal, box = $('profile');
  c.title[c.at] = 'text:' + e.target.value;
  box.querySelector(`[data-at="${c.at}"]`).textContent = e.target.value || 'Text';
  box.querySelector('.calprev').outerHTML = calPreview(c);
});
$('profile').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('caltext')) e.target.blur(); });
$('profile').addEventListener('submit', async e => {
  e.preventDefault();
  if (asking.change) return changePassword(e.target);
  if (asking.casc) return cascSave(e.target);
  if (asking.cal){ asking.cal.typed = e.target.elements.email.value.trim(); return calCall('calendarJoin', {email:asking.cal.typed}); }
  const who = asking.who, typed = e.target.querySelector('input').value.trim().toLowerCase();
  if (API) return logIn(who, typed);
  if (await sha(typed) !== R.profiles[who]) return paintProfile('Wrong password.');
  document.activeElement.blur();
  R.me = who; store.set('fivelink-me', who); asking = null; open = {};
  paintProfile(); show(tab);
});
/* The first time a phone shows duties it is asked who it belongs to. */
let prompted = false;
function promptProfile(){
  if (asking) return;
  if (API){ if (!prompted && !session && (tab === 'duty' || tab === 'team')){ prompted = true; openLogin(); } }
  else if (R && R.profiles && Object.keys(R.profiles).length && !R.me) openLogin();
}

/* The Team tab is only offered to a driver who is in a team, and lists that team. This hides the
   rest; it does not lock the data. */
const viewer = () => session ? session.who : R && R.me;    // the login decides, when there is one
const teamOk = () => {
  const who = viewer();
  if (!R || !who) return true;
  return R.teams ? !!R.teams[who] : !R.hk_team || R.hk_team.includes(who);
};
/* The viewer's team mates, each with their column k in R.days. */
const mates = () => {
  const mine = R.teams && R.teams[viewer()];
  return R.people.map((p, k) => ({p, k})).filter(m => !mine || R.teams[m.p.id] === mine);
};
/* the page's name and today's date, beside the 5 board */
function heading(){
  $('htitle').textContent = document.querySelector(`.tabs [data-tab="${tab}"] span`).textContent;
  /* the profile button shows whose app this is, as in the design; the silhouette before log-in */
  const me = $('meBtn');
  if (!me.dataset.icon) me.dataset.icon = me.innerHTML;
  me.innerHTML = session ? esc(session.who) : me.dataset.icon;
  $('hsub').textContent = new Date().toLocaleDateString('en-GB',{weekday:'short', day:'numeric', month:'short'});
}
function paint(){
  const teamTab = document.querySelector('.tabs [data-tab="team"]');
  teamTab.hidden = !teamOk();
  teamTab.querySelector('span').textContent = R && R.teams && R.teams[viewer()] ? `${R.teams[viewer()]} Team` : 'HK Team';
  heading();
  if (tab === 'team' && !teamOk()) return show('duty');
  promptProfile();
  if (tab === 'code') return;
  const el = $('view-' + tab);
  /* a background refresh must not wipe what is being typed */
  const a = document.activeElement;
  if (a && el.contains(a) && (a.id === 'dutyNo' || a.type === 'password') && !msg) {
    if (a.id === 'dutyNo' && R){ $('lookOut').innerHTML = lookResult(); $('restWarn').innerHTML = restWarn(); }
    return;
  }
  if (a && a.id === 'editDuty' && editing && !editing.saving) return;
  if (a && a.classList.contains('bduty') && bulk && !bulk.saving) return;
  if (a && a.id === 'cardFind') return;
  const map = el.querySelector('.mapbox');                    // keep the map's zoom and place
  if (tab === 'info' && infoPage === 'map' && map && map.dataset.d === depot && (depot === 'net' || R))
    return void (depot !== 'net' && loadMaps());
  el.innerHTML = tab === 'info' ? infoView() : !R ? lockView() : tab === 'team' ? teamView() : dutyView();
  if (tab === 'info') fitMap();
  setWheel(el);
  setTop();
  placeNow();
  const net = tab === 'info' && infoPage === 'map' && depot === 'net' && el.querySelector('.mwrap');   // opens on the city centre
  if (net){ net.scrollLeft = (net.scrollWidth - net.clientWidth) / 2; net.scrollTop = (net.scrollHeight - net.clientHeight) / 2; }
}
function show(name){
  if (name === 'jobs'){ name = 'info'; infoPage = 'jobs'; }        // Jobs used to be a tab of its own
  tab = ['duty','team','code','info'].includes(name) ? name : 'duty';
  comparing = false;
  later = false;
  store.set('fivelink-tab', tab);
  ['duty','team','code','info'].forEach(n => $('view-'+n).hidden = n !== tab);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  window.scrollTo(0,0);
  paint();
  if (tab === 'duty' && listMode && R) toToday();
  if (tab === 'duty' && timeline && R) toWeek();
  if (tab === 'info' && infoPage === 'jobs') loadJobs();
  if (tab === 'info' || tab === 'duty') loadEvents();
}

document.querySelector('.tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (b) show(b.dataset.tab);
});
['duty','team','info'].forEach(n => {
  const el = $('view-'+n);
  el.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    /* phones open the calendar on tap; a desktop browser has to be asked */
    if (e.target.type === 'date'){ try{ e.target.showPicker(); }catch(err){} return; }
    if (go){ choose(go.dataset.go); listMode = timeline = false; store.set('fivelink-duty-view', 'day'); paint(); window.scrollTo(0,0); return; }
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.act === 'login') openLogin();
    else if (b.dataset.act === 'edit') startEdit();
    else if (b.dataset.act === 'cancel'){ editing = null; paint(); }
    else if (b.dataset.act === 'today') toToday();
    else if (b.dataset.act === 'compare' || b.dataset.act === 'cback'){
      comparing = b.dataset.act === 'compare'; editing = swap = null; lookDuty = ''; b.blur(); paint(); window.scrollTo(0,0);
      if (comparing && $('dutyNo')) $('dutyNo').focus({preventScroll:true});     // inside the tap, so the keyboard opens
    }
    else if (b.dataset.act === 'swap'){
      const to = swapTarget(), date = lookDate;
      if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur();
      doSwap(to, date);
    }
    else if (b.dataset.act === 'bulk') startBulk();
    else if (b.dataset.act === 'send') flush();
    else if (b.dataset.act === 'qmine') settle(b.dataset.q, true);
    else if (b.dataset.act === 'qdrop') settle(b.dataset.q, false);
    else if (b.dataset.act === 'bsave') saveBulk();
    else if (b.dataset.act === 'bcancel'){ bulk = null; msg = ''; paint(); toToday(); }
    else if (b.dataset.view){ listMode = b.dataset.view === 'list'; timeline = b.dataset.view === 'time'; editing = bulk = null; store.set('fivelink-duty-view', b.dataset.view); window.scrollTo(0,0); paint(); if (listMode) toToday(); if (timeline) toWeek(); }
    else if (b.dataset.info){ infoPage = b.dataset.info; store.set('fivelink-info-page', infoPage); paint(); window.scrollTo(0,0); if (infoPage === 'jobs') loadJobs(); }
    else if (b.dataset.cset){ cardFrom = b.dataset.cset; paint(); }
    else if (b.dataset.admin){ adminPage = b.dataset.admin; store.set('fivelink-admin-page', adminPage); paint(); window.scrollTo(0,0); }
    else if (b.dataset.card){ cardNo = b.dataset.card; paint(); window.scrollTo(0,0); }
    else if (b.dataset.act === 'clist'){ cardNo = ''; paint(); }
    else if (b.dataset.act === 'cprev' || b.dataset.act === 'cnext' || b.dataset.act === 'crand'){
      /* from an open card they step through the whole set, not just what was searched for */
      const all = cardNo ? Object.keys(cardSet().cards).sort() : cardList(), n = all.length, k = all.indexOf(cardNo);
      if (n) cardNo = all[b.dataset.act === 'crand' ? Math.floor(Math.random()*n) : (k + (b.dataset.act === 'cnext' ? 1 : n - 1)) % n];
      b.blur(); paint(); window.scrollTo(0,0);
    }
    else if (b.dataset.depot){ depot = b.dataset.depot; store.set('fivelink-depot', depot); paint(); }
    else if (b.dataset.zoom){ const w = el.querySelector('.mwrap'); zoomMap(zoom * (b.dataset.zoom > 0 ? 1.3 : 1/1.3), w.clientWidth/2, w.clientHeight/2); }
    else if (b.dataset.act === 'later'){ later = true; paint(); }
    else if (b.dataset.copy){
      const code = b.dataset.copy, at = b.querySelector('b') || b, done = ok => { at.textContent = ok ? 'Copied ✓' : code; setTimeout(() => { at.textContent = code; }, 1200); };
      if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => done(true), () => done(false));
    }
    else if (b.dataset.pick){ person = b.dataset.pick; openDays = {}; paint(); }
    else if (b.dataset.more){ openDays[b.dataset.more] = !openDays[b.dataset.more]; paint(); }
    else if (b.dataset.mode){ mode = b.dataset.mode; store.set('fivelink-team', mode); paint(); }
    else if (b.dataset.day){
      choose(b.dataset.day); mode = 'day'; store.set('fivelink-team', mode);
      open = b.dataset.who ? {[b.dataset.who]:true} : {}; paint();
      const hit = b.dataset.who && el.querySelector(`[data-person="${b.dataset.who}"]`);
      if (hit) hit.scrollIntoView({block:'center'}); else window.scrollTo(0,0);
    }
    else if (b.dataset.date){ if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur(); choose(b.dataset.date); paint(); }
    else if (b.dataset.person){ open[b.dataset.person] = !open[b.dataset.person]; paint(); }
  });
  el.addEventListener('change', e => {
    if (e.target.type !== 'date' || !e.target.value) return;
    const picked = e.target.value < firstDay() ? firstDay() : e.target.value;   // not every phone honours min
    choose(picked);
    e.target.blur(); paint();
  });
  el.addEventListener('input', e => {
    if (editing && e.target.id === 'editDuty') editing.duty = typed(e.target.value.toUpperCase(), editing.was);
    if (editing && e.target.id === 'editOt') editing.ot = e.target.checked;
    if (bulk && (e.target.dataset.d || e.target.dataset.o)){
      const t = e.target, row = bulk.rows[t.dataset.d || t.dataset.o];
      if (t.dataset.d) row.duty = typed(t.value.trim().toUpperCase(), row.was); else row.ot = t.checked;
      el.querySelector('[data-act=bsave]').textContent = saveLabel();
      return;
    }
    if (e.target.id === 'cardFind'){ cardFind = e.target.value; $('cardGrid').innerHTML = cardGrid(); return; }
    if (e.target.id !== 'dutyNo') return;
    lookDuty = e.target.value; if (lookDuty.trim()) store.set('fivelink-duty', lookDuty);
    $('restWarn').innerHTML = restWarn();
    $('lookOut').innerHTML = lookResult();
    if ($('swapBtn')) $('swapBtn').disabled = !swapTarget();
  });
  el.addEventListener('keydown', e => { if (e.key==='Enter' && e.target.id==='dutyNo') e.target.blur(); });
  el.addEventListener('submit', e => {
    e.preventDefault();
    if (e.target.classList.contains('dedit')){ if (document.activeElement) document.activeElement.blur(); return saveEdit(); }
    const v = e.target.querySelector('input').value.trim().toLowerCase();
    e.target.querySelector('input').blur();
    if (v) unlock(v, true);
  });
});
/* Table headings stick just under the page header, whose height depends on the phone. */
const header = document.querySelector('header');
const setHeader = () => document.documentElement.style.setProperty('--hdr', header.offsetHeight + 'px');
setHeader();
if (window.ResizeObserver) new ResizeObserver(setHeader).observe(header);
window.addEventListener('online', () => { flush(); if (pass) refresh(); });
setInterval(() => { if (!document.hidden) flush(); }, 30000);
/* A home-screen app stays alive for days: move "today" on and re-check the data. */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (today() !== seenToday){ seenToday = teamDate = lookDate = today(); }
  paint(); if (pass) refresh();
  ping();
});

/* A link ending #key=<passcode> unlocks the phone without typing. The part after # never
   leaves the browser, and is removed from the address bar at once. */
const given = /^#key=(.+)$/.exec(location.hash);
if (given){
  pass = decodeURIComponent(given[1]); store.set('fivelink-pass', pass);
  history.replaceState(null, '', location.pathname + location.search);
}
show(tab);
loadJobs();
ping();
if (pass){
  (async () => {
    if (blob){ try{ R = await decrypt(blob, pass); paint(); }catch(e){ blob = null; } }
    if (!R) await unlock(pass); else refresh();
  })();
}
})();
