/* My Roster tab: the owner's own sheet, read and written through their Google Apps Script
   (apps_script/MyRoster.gs). Nothing here goes through the shared encrypted roster. */
(function(){
const get = k => { try{ return localStorage.getItem(k); }catch(e){ return null; } };
const put = (k,v) => { try{ v===null ? localStorage.removeItem(k) : localStorage.setItem(k,v); }catch(e){} };
const APP = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
let conf = JSON.parse(get('fivelink-mine-conf') || 'null');
let rows = JSON.parse(get('fivelink-mine') || 'null');
let at = get('fivelink-mine-at'), editing = null, msg = '', note = '', busy = false, saving = false;

const el = () => $('view-mine');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const day = (s,o) => new Date(s+'T12:00:00').toLocaleDateString('en-GB',o);
const short = t => (t||'').replace(/^(\d\d?:\d\d):\d\d$/, '$1');

async function call(body){
  const r = await fetch(conf.url, {method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
    body: JSON.stringify({...body, key:conf.key})});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function keep(){ at = new Date().toISOString(); put('fivelink-mine', JSON.stringify(rows)); put('fivelink-mine-at', at); }
async function load(){
  if (busy || !conf) return;
  busy = true;
  try{
    const r = await call({op:'list'});
    if (r.error) msg = r.error;
    else { const first = !rows; rows = r.rows; msg = ''; keep(); if (first) { paint(); toToday(); } }
  }catch(e){ msg = 'Could not reach your sheet – showing the copy saved on this phone.'; }
  busy = false;
  if (!editing) paint();
}
function setupView(){
  return `<form class="lock setup"><p>Connect this phone to your own roster sheet. You only need to do this once.</p>
    <input name="url" type="url" autocapitalize="off" autocorrect="off" placeholder="Web app URL (…/exec)">
    <input name="key" type="password" autocapitalize="off" autocorrect="off" placeholder="Key">
    <button type="submit">Connect</button>${msg?`<div class="dwarn">${esc(msg)}</div>`:''}</form>`;
}
function editor(r){
  const item = (k,v) => v ? `<div><span>${k}</span><b>${esc(short(v))}</b></div>` : '';
  const info = item('Paid',r.paid)+item('1st Set',r.set1)+item('MB at',r.mbloc)+item('2nd Set',r.set2)+
    item('Line',r.line)+item('Max hour',r.max)+item('Worked',r.worked)+item('OT',r.ot);
  return `<tr class="edit"><td colspan="5">
    ${info?`<div class="dgrid">${info}</div>`:''}
    ${r.editable ? `<form class="medit"><label>Duty<input name="duty" value="${esc(r.duty)}" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck="false" maxlength="20"></label>
      <label>Remark<input name="remark" value="${esc(r.remark)}" maxlength="300"></label>
      <div class="mbtns"><button type="button" data-act="cancel">Cancel</button><button type="submit" ${saving?'disabled':''}>${saving?'Saving…':'Save to sheets'}</button></div></form>`
    : `<div class="dsrc">Frozen week – change it in Google Sheets.</div>`}
    ${msg?`<div class="dwarn" style="margin:0 12px 12px">${esc(msg)}</div>`:''}</td></tr>`;
}
function tableView(){
  if (!rows) return `<div class="dsum">${esc(msg || 'Loading your roster…')}</div>
    <div class="dfoot"><button data-act="disconnect">Disconnect this phone</button></div>`;
  const t = today();
  let month = '';
  const body = rows.map(r => {
    const m = day(r.date,{month:'long',year:'numeric'});
    const head = m !== month ? `<tr class="month"><td colspan="5">${esc(month = m)}</td></tr>` : '';
    const off = ['RD','ARD','AL','SL'].includes(r.duty);
    const wd = new Date(r.date+'T12:00:00').getDay();
    return `${head}<tr class="day${r.date===t?' now':''}${r.date<t?' past':''}${wd===1?' mon':''}" data-row="${r.date}">
      <th>${day(r.date,{weekday:'short'})} ${day(r.date,{day:'numeric'})}</th>
      <td class="mduty${off?' x':''}">${esc(r.duty.replace(/_.*/,''))}${r.remark?`<small>${esc(r.remark)}</small>`:''}</td>
      <td>${esc(short(r.on))}</td>
      <td class="mb">${r.mbs?`${esc(short(r.mbs))}–${esc(short(r.mbf))}`:''}</td>
      <td>${esc(short(r.off))}</td></tr>${editing===r.date?editor(r):''}`;
  }).join('');
  return `${note?`<div class="dwarn">${esc(note)}</div>`:''}${msg&&!editing?`<div class="dwarn">${esc(msg)}</div>`:''}
    <table class="mine"><thead><tr><th>Date</th><th>Duty</th><th>On</th><th>Meal break</th><th>Off</th></tr></thead><tbody>${body}</tbody></table>
    <button class="totoday" data-act="today">Today</button>
    <div class="dfoot">Loaded ${at?esc(new Date(at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})):'—'}<br>
    <button data-act="disconnect">Disconnect this phone</button></div>`;
}
function paint(){
  if (el().hidden) return;
  const a = document.activeElement;
  if (a && a.tagName === 'INPUT' && el().contains(a) && !saving) return;   // do not wipe typing
  el().innerHTML = conf ? tableView() : setupView();
}
function toToday(){
  const hit = el().querySelector(`[data-row="${today()}"]`);
  if (hit) hit.scrollIntoView({block:'center'});
}
async function save(r, duty, remark){
  saving = true; msg = ''; note = ''; paint();
  try{
    const out = await call({op:'save', date:r.date, duty, remark, was:r.duty});
    if (out.error){ msg = out.error; if (out.stale){ saving = false; await load(); msg = out.error; } }
    else{
      rows = rows.map(x => x.date === r.date ? out.row : x); keep(); editing = null;
      if (out.team !== 'ok') note = 'Saved to My Roster. ' + out.team;
      saving = false; paint(); return load();   // weekly totals move too
    }
  }catch(e){ msg = 'Not confirmed – check your signal, then reload and look before saving again.'; }
  saving = false;
  if (document.activeElement) document.activeElement.blur();
  paint();
}
window.showMine = function(){
  const fresh = !el().firstChild;
  paint();
  if (fresh) toToday();
  if (!editing && !saving) load();
};
el().addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  if (f.classList.contains('setup')){
    const url = f.url.value.trim(), key = f.key.value.trim().toLowerCase();
    f.url.blur(); f.key.blur();
    if (!APP.test(url) || !key){ msg = 'Paste the web app URL ending in /exec, and the key.'; return paint(); }
    conf = {url, key}; put('fivelink-mine-conf', JSON.stringify(conf)); msg = ''; paint(); load();
    return;
  }
  const r = rows.find(x => x.date === editing);
  const duty = f.duty.value.trim().toUpperCase(), remark = f.remark.value.trim();
  if (document.activeElement) document.activeElement.blur();
  if (r && !saving) save(r, duty, remark);
});
el().addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b && b.dataset.act === 'today') return toToday();
  if (b && b.dataset.act === 'cancel'){ editing = null; msg = ''; return paint(); }
  if (b && b.dataset.act === 'disconnect'){
    ['fivelink-mine-conf','fivelink-mine','fivelink-mine-at'].forEach(k => put(k, null));
    conf = rows = at = editing = null; msg = note = ''; return paint();
  }
  const tr = e.target.closest('tr.day');
  if (tr && !saving){ editing = editing === tr.dataset.row ? null : tr.dataset.row; msg = note = ''; if (document.activeElement) document.activeElement.blur(); paint(); }
});
})();
