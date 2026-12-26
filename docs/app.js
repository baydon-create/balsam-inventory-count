'use strict';
const $ = id => document.getElementById(id);
const SOON_DAYS = 90;
const KEY = 'scancount';
// The published Google Apps Script (Deploy > Web app). Change it here if the script ever gets a new address.
const API = 'https://script.google.com/macros/s/AKfycbzeeOVoyjHIYxEE7nBiPhtmjcqPQhXHIP2xMhbh41cy20y9P6w6mi3J9VNZxcP4Kv3z/exec';

// ---------- saved state ----------
const blank = { open: false, token: '', name: '', countId: '', rev: '', since: 0, items: [], links: {}, scans: {}, queue: [], problems: [] };
let S = blank;
try { S = Object.assign(S, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* start clean */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); return true; }
  catch (e) { toast('This phone cannot store data. Keep the app open until it says "All saved".'); return false; }
}
let items = new Map();
function indexItems() {
  items = new Map(S.items.map(([id, code, name, unit, pack]) => {
    const words = (name + ' ' + code).toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    return [id, { id, code, name, unit, pack, words, squashed: words.replace(/ /g, '') }];
  }));
}
indexItems();

// ---------- small helpers ----------
function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  kids.forEach(k => k != null && n.append(k));
  return n;
}
const uid = () => Date.now().toString(36) + '-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
const show = id => ['closed', 'login', 'main'].forEach(x => { $(x).hidden = x !== id; });
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2600); }
function daysLeft(iso) { const t = new Date(); return Math.round((Date.parse(iso) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); }
function niceDate(iso) { return iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : ''; }
function expiryPill(iso) { const d = iso ? daysLeft(iso) : 0; return el('span', { className: 'pill ' + (!iso ? '' : d < 0 ? 'bad' : d <= SOON_DAYS ? 'warn' : 'good'), textContent: expiryText(iso) }); }
const icon = d => { const t = document.createElement('template'); t.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>'; return t.content.firstChild; };
function expiryText(iso) { if (!iso) return 'No expiry'; return (daysLeft(iso) < 0 ? 'Expired ' : 'Exp ') + niceDate(iso); }
const activeScans = () => Object.values(S.scans).filter(s => !s.deleted);
const person = by => /^\d+$/.test(by) ? 'ID ' + by : by;   // counts made before ID sign-in carry a name
const itemName = id => items.has(id) ? items.get(id).name : 'Item ' + id;

// ---------- talking to the Google Sheet ----------
async function call(body) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 45000);
  try {
    // Plain-text body on purpose: Google Apps Script cannot answer the browser's extra JSON permission check.
    const res = await fetch(API, { method: 'POST', body: JSON.stringify(body), signal: ctl.signal });
    return JSON.parse(await res.text());
  } finally { clearTimeout(t); }
}

let syncing = false, lastError = '';
async function sync() {
  if (syncing || !S.token || !S.open) return;
  syncing = true; renderStatus();
  let more = false;
  try {
    const ops = S.queue.slice(0, 50);
    const r = await call({ action: 'sync', token: S.token, countId: S.countId, rev: S.rev, since: S.since, ops });
    if (!r.ok) {
      if (r.code === 'CLOSED') { closeApp(); return; }
      if (r.code === 'AUTH') { S.token = ''; save(); stopCamera(); openLogin(); $('loginErr').textContent = 'Please sign in again. Your scans are kept.'; return; }
      throw new Error(r.error);
    }
    (r.results || []).forEach(x => {
      const op = ops.find(o => o.op === x.op);
      S.queue = S.queue.filter(o => o.op !== x.op);
      if (!x.ok && op) S.problems.push((op.type === 'scan' ? itemName(op.itemId) + ', quantity ' + op.qty : op.name || op.barcode) + ': ' + x.error);
    });
    const waiting = new Set(S.queue.filter(o => o.type === 'scan').map(o => o.id));
    if (r.full) {
      const keep = {}; waiting.forEach(id => { if (S.scans[id]) keep[id] = S.scans[id]; });
      const added = S.items.filter(i => S.queue.some(o => o.type === 'item' && o.itemId === i[0]));
      const links = {}; S.queue.forEach(o => { if (o.type === 'link') links[o.barcode] = o.itemId; });
      S.scans = keep; S.items = r.items.concat(added); S.links = Object.assign(Object.fromEntries(r.links), links);
      indexItems();
    } else {
      const known = r.items.filter(i => !items.has(i[0]));
      if (known.length) { S.items.push(...known); indexItems(); }
      const mine = new Set(S.queue.filter(o => o.type === 'link').map(o => o.barcode));
      r.links.forEach(([code, id]) => { if (!mine.has(code)) S.links[code] = id; });
    }
    r.scans.forEach(s => { if (!waiting.has(s.id)) { if (s.deleted) delete S.scans[s.id]; else S.scans[s.id] = s; } });
    S.countId = r.countId; S.rev = r.rev; S.since = r.now; lastError = '';
    save(); render();
    more = S.queue.length > 0 && ops.length > 0;
  } catch (e) {
    lastError = navigator.onLine === false || e.name === 'TypeError' || e.name === 'AbortError' ? 'Offline' : 'Sheet problem: ' + e.message;
  } finally { syncing = false; renderStatus(); }
  if (more) sync();
}
function push(op) { S.queue.push(Object.assign({ op: uid(), by: S.name }, op)); }
setInterval(() => { if (!document.hidden) sync(); }, 25000);
addEventListener('online', sync);
addEventListener('beforeunload', e => { if (S.queue.length && S.token && !save()) e.preventDefault(); });

// ---------- open or closed ----------
// The owner opens and closes the app from the ScanCount menu in the Sheet. Unless the script says "open", the app stays shut.
function closeApp() {
  S.open = false; save(); stopCamera(); $('entry').hidden = $('picker').hidden = $('toast').hidden = true; E = null;
  $('closedMsg').textContent = 'The app is closed'; $('closedMore').hidden = false; document.title = 'ScanCount'; show('closed');
}
async function checkOpen() {
  let r = null;
  try { r = await call({ action: 'status' }); } catch (e) { /* no answer: stay shut */ }
  if (!r || !r.open) { closeApp(); return; }
  S.open = true; save(); start();
}

// ---------- sign-in ----------
function openLogin() { show('login'); $('staffId').value = ''; $('loginErr').textContent = ''; $('entry').hidden = $('picker').hidden = true; $('staffId').focus(); }
$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginBtn').disabled = true; $('loginBtn').textContent = 'Starting...'; $('loginErr').textContent = '';
  try {
    const id = $('staffId').value;
    let r = await call({ action: 'login', id });
    if (r.code === 'NEW') {
      if (!confirm('First time using ID ' + r.id + '.\n\nIs this number correct? Your counts are recorded under it.')) return;
      r = await call({ action: 'login', id, confirmed: true });
    }
    if (r.code === 'CLOSED') { closeApp(); return; }
    if (r.ok) { S.token = r.token; S.name = r.name; save(); show('main'); render(); sync(); }
    else $('loginErr').textContent = r.code === 'PIN' ? 'The Google script is still the old version. Publish the new one in Apps Script.' : r.error;
  } catch (err) { $('loginErr').textContent = 'Cannot reach the Google Sheet. Check the internet connection.'; }
  finally { $('loginBtn').disabled = false; $('loginBtn').textContent = 'Start'; }
};
$('who').onclick = () => {
  if (confirm('Signed in as ' + person(S.name) + '. Sign out?' + (S.queue.length ? '\n\nScans waiting to be sent are kept on this phone.' : ''))) { S.token = ''; save(); openLogin(); }
};

// ---------- main list ----------
let filter = 'all', openItem = null;
function render() {
  $('whoName').textContent = $('me').textContent = person(S.name); $('who').setAttribute('aria-label', 'Signed in as ' + person(S.name) + '. Sign out');
  const groups = new Map();
  activeScans().forEach(s => { if (!groups.has(s.itemId)) groups.set(s.itemId, []); groups.get(s.itemId).push(s); });
  $('done').textContent = groups.size.toLocaleString();
  $('total').textContent = S.items.length ? 'of ' + S.items.length.toLocaleString() + ' items counted' : 'items counted';
  $('barFill').style.width = S.items.length ? Math.min(100, groups.size / S.items.length * 100) + '%' : 0;

  const soon = s => s.expiry && daysLeft(s.expiry) >= 0 && daysLeft(s.expiry) <= SOON_DAYS, gone = s => s.expiry && daysLeft(s.expiry) < 0;
  const all = [...groups.entries()].map(([id, scans]) => {
    scans.sort((a, b) => b.at - a.at);
    return { id, scans, qty: scans.reduce((t, s) => t + s.qty, 0), first: scans.map(s => s.expiry).filter(Boolean).sort()[0] || '' };
  });
  const tests = { all: () => true, soon: g => g.scans.some(soon), gone: g => g.scans.some(gone) };
  $('chips').replaceChildren(...[['all', 'All'], ['soon', 'Expiring soon'], ['gone', 'Expired']].map(([k, label]) => {
    const b = el('button', { onclick: () => { filter = k; render(); } }, label, el('b', { textContent: all.filter(tests[k]).length }));
    b.setAttribute('aria-pressed', filter === k); return b;
  }));
  const words = terms($('q').value);
  const rows = all.filter(tests[filter]).filter(g => matches(items.get(g.id), words)).sort((a, b) => b.scans[0].at - a.scans[0].at);
  $('list').replaceChildren(...(rows.length ? rows.slice(0, 300).flatMap(groupRows) : [all.length ? el('p', { className: 'empty dim', textContent: 'Nothing matches.' }) : el('div', { className: 'empty' }, $('emptyArt').content.cloneNode(true), el('b', { textContent: 'Nothing counted yet' }), el('p', { className: 'dim', textContent: 'Scan a box, or find it by name.' }))]));
  $('head').hidden = !rows.length;
  $('problems').replaceChildren(...(S.problems.length ? [el('div', { className: 'note bad', role: 'alert' },
    el('b', { textContent: 'Not saved to the Google Sheet. Count these again:' }),
    ...S.problems.map(p => el('p', { className: 'small', textContent: p })),
    el('button', { className: 'link', textContent: 'Clear this message', onclick: () => { S.problems = []; save(); render(); } }))] : []));
  renderStatus();
}
function groupRows(g) {
  const many = g.scans.length > 1, open = openItem === g.id;
  const batches = new Set(g.scans.map(s => s.batch));
  const cells = (name, exp, batch, who, qty) => [el('span', { className: 'n', textContent: name }),
    el('span', { className: 'meta' }, expiryPill(exp), el('span', { textContent: batch }), el('span', { textContent: who })),
    el('span', { className: 'q', textContent: qty.toLocaleString() })];
  const head = el('button', { className: 'row', onclick: () => { if (many) { openItem = open ? null : g.id; render(); } else openEntry({ scan: g.scans[0] }); } },
    ...cells(itemName(g.id), g.first, batches.size > 1 ? batches.size + ' batches' : g.scans[0].batch, many ? g.scans.length + ' scans' : person(g.scans[0].by), g.qty));
  if (many) { head.setAttribute('aria-expanded', open); head.lastChild.append(icon('M6 9l6 6 6-6')); }
  return [head].concat(open ? g.scans.map(s => el('button', { className: 'row sub', onclick: () => openEntry({ scan: s }) },
    ...cells('', s.expiry, s.batch, person(s.by) + ', ' + when(s.at) + (s.editedBy ? ', edited' : ''), s.qty))) : []);
}
function when(ms) { const d = new Date(ms), today = d.toDateString() === new Date().toDateString(); return d.toLocaleString('en-GB', today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
function renderStatus() {
  const n = S.queue.filter(o => o.type === 'scan').length, p = $('sync');
  p.className = lastError ? 'warn' : '';
  p.textContent = lastError ? lastError + '. ' + (n ? n + ' waiting to send' : 'Trying again')
    : S.queue.length ? 'Saving...' : S.since ? 'All saved' : 'Loading items...';
}
$('q').oninput = render;
function toggleSearch(open) {
  $('searchBox').hidden = !open; $('searchTxt').textContent = open ? 'Close search' : 'Search counted'; $('searchBtn').setAttribute('aria-expanded', open);
  if (open) $('q').focus(); else if ($('q').value) { $('q').value = ''; render(); }   // a hidden search must never keep hiding counts
}
$('searchBtn').onclick = () => toggleSearch($('searchBox').hidden);
$('q').onkeydown = e => { if (e.key === 'Escape') toggleSearch(false); };
const terms = q => q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const matches = (it, words) => !words.length || !!it && words.every(w => it.words.includes(w) || it.squashed.includes(w));

// ---------- choosing an item by name ----------
let onPick = null, onPickCancel = null;
function openPicker(title, info, done, cancel) {
  if (!S.items.length) { toast('The item list is still loading.'); if (cancel) cancel(); return; }
  onPick = done; onPickCancel = cancel || null;
  $('pTitle').textContent = title; $('pInfo').textContent = info || ''; $('pInfo').hidden = !info; $('pq').value = '';
  $('toast').hidden = true; $('picker').hidden = false; $('picker').scrollTop = 0; renderPicker(); $('pq').focus();
}
function renderPicker() {
  const words = terms($('pq').value), typed = $('pq').value.trim();
  if (!words.length) { $('pList').replaceChildren(el('p', { className: 'empty dim', textContent: 'Start typing the name on the box.' })); return; }
  const linked = new Set(Object.values(S.links));
  const found = [...items.values()].filter(it => matches(it, words))
    .sort((a, b) => (b.words.startsWith(words[0]) - a.words.startsWith(words[0])) || (linked.has(a.id) - linked.has(b.id)) || a.name.localeCompare(b.name));
  $('pList').replaceChildren(...found.slice(0, 40).map(it => el('button', { className: 'row', onclick: () => pick(it.id) },
    el('span', { className: 'n', textContent: it.name }), el('span', { className: 'meta', textContent: [it.code, it.unit, 'pack ' + it.pack].filter(Boolean).join(', ') }))),
    el('p', { className: 'small dim', style: 'padding:16px 0 4px', textContent: found.length > 40 ? found.length + ' matches. Type more of the name.' : found.length ? 'Not here?' : 'No item with that name.' }),
    typed.length > 2 ? el('button', { textContent: 'Add "' + typed + '" as a new item', onclick: () => {
      if (!confirm('Add "' + typed + '" to the item list? Only do this when it is truly missing from the system.')) return;
      const id = 'NEW-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
      S.items.push([id, '', typed.toUpperCase().slice(0, 120), '', '1 x 1']); indexItems();
      push({ type: 'item', itemId: id, name: typed.toUpperCase().slice(0, 120), unit: '' }); save(); sync(); pick(id);
    } }) : null);
}
function pick(id) { $('picker').hidden = true; const f = onPick; onPick = onPickCancel = null; f(id); }
$('pq').oninput = renderPicker;
$('pClose').onclick = () => { $('picker').hidden = true; const f = onPickCancel; onPick = onPickCancel = null; if (f) f(); };
$('manualBtn').onclick = () => openPicker('Find an item', '', id => openEntry({ itemId: id }));
$('camManual').onclick = () => { paused = true; openPicker('Find an item', '', id => openEntry({ itemId: id }), resume); };

// ---------- quantity screen ----------
let E = null;
function openEntry({ scan, itemId, code }) {
  E = scan ? { edit: scan, itemId: scan.itemId, expiry: scan.expiry, batch: scan.batch, barcode: scan.barcode, serial: scan.serial, qty: String(scan.qty), fresh: true }
    : { itemId, expiry: code && code.expiry || '', batch: code && code.batch || '', barcode: code && code.key || '', serial: code && code.serial || '', unsure: code && code.unsure, noExpiry: !(code && code.expiry), qty: '', relink: code && S.links[code.key] !== itemId };
  $('eFacts').hidden = !scan;
  $('toast').hidden = true;
  $('entry').hidden = false; renderEntry(); document.querySelector('.sheet').scrollTop = 0;
}
function renderEntry() {
  const it = items.get(E.itemId) || { name: itemName(E.itemId), unit: '', pack: '' };
  $('eName').textContent = it.name;
  $('eInfo').textContent = [it.unit, it.pack && 'pack ' + it.pack].filter(Boolean).join(', ');
  $('eScan').replaceChildren(expiryPill(E.expiry), E.batch ? '  Batch ' + E.batch : '');
  $('eScan').hidden = !$('eFacts').hidden;
  $('eExp').value = E.expiry.slice(0, 7); $('eBatch').value = E.batch;
  const notes = [];
  if (E.expiry && daysLeft(E.expiry) < 0) notes.push(['bad', 'Expired. Keep it apart from the stock.']);
  if (E.unsure) notes.push(['warn', 'Check this expiry against the box.']);
  if (!E.edit) {
    const before = activeScans().filter(s => s.itemId === E.itemId);
    if (E.serial && before.some(s => s.serial === E.serial && s.barcode === E.barcode)) notes.push(['warn', 'Same box scanned before. Saving counts it again.']);
    else if (before.length) {
      const last = before.sort((a, b) => b.at - a.at)[0];
      notes.push(['', 'Already counted: ' + before.reduce((t, s) => t + s.qty, 0).toLocaleString() + ' (last by ' + person(last.by) + ', ' + when(last.at) + '). This will be added.']);
    }
  }
  $('eNotes').replaceChildren(...notes.map(([c, t]) => el('p', { className: 'note ' + c, textContent: t })));
  $('eEdit').hidden = !$('eFacts').hidden; $('eEdit').textContent = E.noExpiry ? 'Add expiry' : 'Correct expiry';
  $('eDelete').hidden = !E.edit;
  $('eQty').textContent = E.qty === '' ? '0' : Number(E.qty).toLocaleString();
  $('eSave').disabled = E.qty === ''; $('eQty').className = E.qty === '' ? 'none' : E.qty.length > 5 ? 'long' : '';
  $('eSave').textContent = E.edit ? 'Save changes' : camOn ? 'Save and scan next' : 'Save';
}
$('eEdit').onclick = () => { $('eFacts').hidden = false; renderEntry(); };
$('eExp').onchange = () => {
  const v = $('eExp').value.trim();
  if (!v) E.expiry = '';
  else if (/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) { if (v !== E.expiry.slice(0, 7)) E.expiry = GS1.toISO(v.slice(2, 4) + v.slice(5, 7) + '00'); }   // month only: end of month
  else toast('Write the expiry as year-month, for example 2027-10');
  E.unsure = false; renderEntry();
};
$('eBatch').onchange = () => { E.batch = $('eBatch').value.trim(); };
$('eChange').onclick = () => openPicker('Which item is it?', E.barcode ? 'The barcode will be remembered for the item you choose.' : '', id => { E.itemId = id; E.relink = !!E.barcode; renderEntry(); });
function key(k) {
  if (k === 'C') E.qty = '';
  else if (k === '⌫') E.qty = E.fresh ? '' : E.qty.slice(0, -1);
  else { const next = (E.fresh ? '' : E.qty) + k; if (next.length <= 7) E.qty = String(Number(next)); }
  E.fresh = false;
  $('eQty').textContent = E.qty === '' ? '0' : Number(E.qty).toLocaleString(); $('eSave').disabled = E.qty === ''; $('eQty').className = E.qty === '' ? 'none' : E.qty.length > 5 ? 'long' : '';
}
$('keys').replaceChildren(...['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map(k => {
  const b = el('button', { onclick: () => key(k) }, k === '⌫' ? icon('M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7zM12 9.5l5 5M17 9.5l-5 5') : k);
  if (k === 'C') b.setAttribute('aria-label', 'Clear'); if (k === '⌫') b.setAttribute('aria-label', 'Delete last digit');
  return b;
}));
addEventListener('keydown', e => {
  if ($('entry').hidden || !$('picker').hidden || e.target.tagName === 'INPUT') return;
  if (/^\d$/.test(e.key)) key(e.key); else if (e.key === 'Backspace') key('⌫');
  else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && E.qty !== '') $('eSave').click();
  else if (e.key === 'Escape') $('eClose').click();
});
function store(scan) {
  S.scans[scan.id] = scan;
  // A newer change to the same scan is added after the older one, so the Sheet always ends on the latest.
  push(Object.assign({ type: 'scan', countId: S.countId }, scan, { by: S.name }));
  save(); render(); sync();
}
$('eSave').onclick = () => {
  if (!E || E.qty === '') return;
  if (!S.countId) { toast('Still loading. Try again in a moment.'); return; }
  E.batch = $('eFacts').hidden ? E.batch : $('eBatch').value.trim();
  if (E.relink && E.barcode) { S.links[E.barcode] = E.itemId; push({ type: 'link', barcode: E.barcode, itemId: E.itemId }); }
  const data = { itemId: E.itemId, qty: Number(E.qty), expiry: E.expiry, batch: E.batch, barcode: E.barcode, serial: E.serial, deleted: false };
  if (E.edit) store(Object.assign({}, E.edit, data, { editedBy: S.name }));
  else store(Object.assign({ id: uid(), at: Date.now(), by: S.name, editedBy: '' }, data));
  const done = 'Saved ' + data.qty.toLocaleString() + ' of ' + itemName(E.itemId);
  closeEntry();
  if (camOn && stream) $('camMsg').textContent = done + '. Ready for the next box.'; else toast(done);   // on the camera, a pop-up would cover the view
};
$('eDelete').onclick = () => {
  if (!confirm('Delete this scan of ' + itemName(E.edit.itemId) + ', quantity ' + E.edit.qty + '?')) return;
  store(Object.assign({}, E.edit, { deleted: true, editedBy: S.name })); toast('Deleted'); closeEntry();
};
$('eClose').onclick = closeEntry;
function closeEntry() { $('entry').hidden = true; E = null; resume(); }

// ---------- camera ----------
ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p, base) => p.endsWith('.wasm') ? 'vendor/' + p : base + p } });
const READ = { formats: ['DataMatrix', 'EANUPC', 'Code128', 'QRCode', 'ITF14', 'DataBar'], tryHarder: true, textMode: 'Plain', maxNumberOfSymbols: 4 };
let camOn = false, paused = false, stream = null, track = null, zoomed = false, lit = false, audio = null, plain = { key: '', n: 0 }, wake = null, handled = { id: '', seen: 0 };
const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });

async function decode(source, w, h) {
  canvas.width = w; canvas.height = h; source(ctx);
  const found = await ZXingWASM.readBarcodes(ctx.getImageData(0, 0, w, h), READ);
  const codes = found.filter(f => f.isValid).map(f => GS1.readCode(f.text, f.format, f.contentType === 'GS1')).filter(Boolean);
  return codes.find(c => c.medicine) || codes[0] || null;
}
function beep() {
  if (navigator.vibrate) navigator.vibrate(60);
  if (!audio) return;
  const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 1200; g.gain.value = .15; o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .09);
}
$('scanBtn').onclick = async () => {
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) { audio = null; }
  $('toast').hidden = true; $('scanner').hidden = false; camOn = true; handled = { id: '', seen: 0 }; startCamera();
};
async function startCamera() {
  $('camMsg').textContent = 'Starting camera...';
  try {
    if (!navigator.mediaDevices) throw new Error('insecure');
    const got = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (!camOn) { got.getTracks().forEach(t => t.stop()); return; }
    stream = got; track = got.getVideoTracks()[0]; $('video').srcObject = got; await $('video').play();
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('torch').hidden = !caps.torch; $('zoom').hidden = !(caps.zoom && caps.zoom.max >= 2); lit = zoomed = false;
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(w => { if (camOn) wake = w; else w.release(); }).catch(() => {});
    resume(); loop(got);
  } catch (e) {
    if (!camOn) return;
    $('camMsg').textContent = e.name === 'NotAllowedError' ? 'Camera is blocked. Allow it in the browser settings, or take a photo instead.' : 'The live camera did not start. Take a photo instead.';
  }
}
async function loop(mine) {
  const v = $('video'); let turn = 0;
  while (stream === mine) {
    if (!paused && v.videoWidth) {
      // Most looks are at the square in the middle, at full sharpness; every third look covers the whole picture.
      const W = v.videoWidth, H = v.videoHeight, whole = turn++ % 3 === 2, side = Math.round(Math.min(W, H) * .75);
      try {
        const c = whole ? await decode(x => x.drawImage(v, 0, 0), W, H) : await decode(x => x.drawImage(v, (W - side) / 2, (H - side) / 2, side, side, 0, 0, side, side), side, side);
        // The box just handled is ignored until it has been out of view for a moment.
        const same = c && handled.id === c.key + '|' + (c.serial || '') && Date.now() - handled.seen < 1500;
        if (same) handled.seen = Date.now();
        if (c && !same && !paused && stream === mine) {
          // Many boxes carry both codes. Wait briefly before accepting the plain one, which has no expiry.
          if (!c.medicine) plain = { key: c.key, n: plain.key === c.key ? plain.n + 1 : 1 };
          if (c.medicine || plain.n >= 4) gotCode(c);
        }
      } catch (e) { $('camMsg').textContent = 'The scanner could not load. Check the connection and reopen the app.'; console.error(e); }
    }
    await new Promise(r => setTimeout(r, 60));
  }
}
function gotCode(c) {
  paused = true; beep(); handled = { id: c.key + '|' + (c.serial || ''), seen: 0 };
  const known = S.links[c.key];
  if (known && items.has(known)) openEntry({ itemId: known, code: c });
  else openPicker('New barcode. Which item is it?', 'You choose once, then every phone knows it. ' + (c.expiry ? expiryText(c.expiry) : 'Code ' + c.key),
    id => openEntry({ itemId: id, code: c }), resume);
}
function resume() { if (!camOn) return; plain = { key: '', n: 0 }; paused = false; handled.seen = Date.now(); if (stream) $('camMsg').textContent = handled.id ? 'Ready for the next box' : 'Point at the small square code on the box'; }
function stopCamera() {
  camOn = false; paused = false; if (stream) stream.getTracks().forEach(t => t.stop());
  stream = track = null; $('video').srcObject = null; $('scanner').hidden = true; if (wake) { wake.release(); wake = null; }
}
$('camClose').onclick = stopCamera;
$('torch').onclick = () => { lit = !lit; track.applyConstraints({ advanced: [{ torch: lit }] }).catch(() => {}); };
$('zoom').onclick = () => { zoomed = !zoomed; track.applyConstraints({ advanced: [{ zoom: zoomed ? 2 : 1 }] }).catch(() => {}); };
$('photoBtn').onclick = () => $('photo').click();
$('photo').onchange = async () => {
  const f = $('photo').files[0]; $('photo').value = ''; if (!f) return;
  paused = true; $('camMsg').textContent = 'Reading photo...';
  try {
    const img = await createImageBitmap(f);
    let c = null;
    for (const size of [2400, 1400, 4000]) {
      const k = Math.min(1, size / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k);
      const r = await decode(x => x.drawImage(img, 0, 0, w, h), w, h);
      if (r && (!c || r.medicine)) c = r;
      if (c && c.medicine || k === 1 && size > 2000) break;
    }
    if (c) return gotCode(c);
    resume(); $('camMsg').textContent = 'No code found in the photo. Move closer, keep the code sharp, and try again.';
  } catch (e) { resume(); $('camMsg').textContent = 'That photo could not be read. Try again.'; }
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
  else { if (camOn && !stream) startCamera().then(() => { if (E || !$('picker').hidden) paused = true; }); if (S.open) sync(); else checkOpen(); }
});

// ---------- sharing the app with staff ----------
$('sync').onclick = sync;
$('share').onclick = async () => {
  const url = location.origin + location.pathname;
  try { if (navigator.share) await navigator.share({ title: 'ScanCount', url }); else { await navigator.clipboard.writeText(url); toast('App link copied'); } }
  catch (e) { if (e.name !== 'AbortError') prompt('App link', url); }
};

// ---------- start ----------
function start() { document.title = 'ScanCount · Balsam Hospital'; if (S.token) { show('main'); render(); sync(); } else openLogin(); }
if (S.open && S.token) start(); else { show('closed'); checkOpen(); }   // a signed-in phone keeps working without signal; its next sync finds out if the app was closed
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
