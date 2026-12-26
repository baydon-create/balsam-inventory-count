/**
 * ScanCount backend. Lives inside the Google Sheet (Extensions > Apps Script).
 * The phone app talks only to this script; staff never need access to the Sheet.
 */
const TAB = { scans: 'Scans', master: 'Master', barcodes: 'Barcodes', staff: 'Staff IDs', log: 'Edit log', deleted: 'Deleted scans', adjust: 'Adjustment' };
const SCAN_COLS = ['Counted at', 'Counted by', 'Item ID', 'Code', 'Item', 'Unit', 'Pack', 'Quantity', 'Expiry',
  'Batch', 'Barcode', 'Serial', 'Status', 'Edited by', 'Edited at', 'Scan ID', 'Updated'];
const C = {}; SCAN_COLS.forEach((n, i) => { C[n] = i; });
const TOKEN_HOURS = 16;
const MAX_FAILED_IDS = 10;        // only when new IDs are not allowed: then sign-in pauses for 10 minutes

function doGet() {
  return ContentService.createTextOutput('ScanCount is running. Copy this page address into the app.');
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    if (!appOpen_()) out = { ok: false, code: 'CLOSED', error: 'The app is closed. Contact Dr. Mohamed Baydon, 00966596535552.' };
    else if (req.action === 'status') out = { ok: true, open: true };
    else if (req.action === 'login') out = login_(req);
    else {
      const user = checkToken_(req.token);
      if (!user) out = { ok: false, code: 'AUTH', error: 'Please sign in again.' };
      else if (req.action === 'sync') out = sync_(req, user);
      else out = { ok: false, error: 'Unknown action' };
    }
  } catch (err) {
    console.error(err && err.stack || err);
    out = { ok: false, code: 'SERVER', error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- open or closed ----------
/** Closed until the owner opens it from the ScanCount menu. While closed, nothing is read from or written to the Sheet. */
function appOpen_() { return PropertiesService.getScriptProperties().getProperty('appOpen') === 'yes'; }

// ---------- sign-in by ID number ----------
/** Everyone who has signed in. The tab is made on first use; new IDs are added by themselves. */
function staffSheet_() {
  const ss = SpreadsheetApp.getActive();
  let s = ss.getSheetByName(TAB.staff);
  if (!s) {
    s = ss.insertSheet(TAB.staff);
    write_(s, 1, ['ID number', 'Name (optional)', 'Blocked (type yes)', 'First sign-in']);
    s.setFrozenRows(1);
    s.getRange('A1:D1').setFontWeight('bold').setFontColor('#ffffff').setBackground('#0b548b');
    [130, 220, 150, 150].forEach((w, i) => s.setColumnWidth(i + 1, w));
  }
  return s;
}
function staff_() {
  staffSheet_();
  return rows_(TAB.staff, 4).filter(r => cleanId_(r[0]))
    .map(r => ({ id: cleanId_(r[0]), blocked: /^\s*(yes|y|true|نعم)\s*$/i.test(String(r[2])) }));
}
function cleanId_(v) {
  return String(v == null ? '' : v).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\s/g, '');   // Arabic keyboards type Arabic digits
}
function listedOnly_() { return PropertiesService.getScriptProperties().getProperty('listedOnly') === 'yes'; }

function login_(req) {
  if (req.id === undefined) return { ok: false, code: 'OLD', error: 'The app was updated. Close it fully and open it again.' };
  const cache = CacheService.getScriptCache(), fails = Number(cache.get('idFails') || 0);
  if (listedOnly_() && fails >= MAX_FAILED_IDS) return { ok: false, code: 'LOCKED', error: 'Too many wrong IDs. Wait 10 minutes and try again.' };
  const id = cleanId_(req.id);
  if (!/^\d{3,12}$/.test(id)) return { ok: false, code: 'ID', error: 'Write your ID number, 3 to 12 digits.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const known = staff_().filter(s => s.id === id);
    if (known.some(s => s.blocked)) return { ok: false, code: 'ID', error: 'This ID is blocked. Ask the pharmacy manager.' };
    if (!known.length) {
      if (listedOnly_()) { cache.put('idFails', String(fails + 1), 600); return { ok: false, code: 'ID', error: 'This ID is not on the staff list. Ask the pharmacy manager.' }; }
      if (!req.confirmed) return { ok: false, code: 'NEW', id: id };
      append_(staffSheet_(), [id, '', '', new Date()]);
    }
  } finally { lock.releaseLock(); }
  return { ok: true, name: id, token: makeToken_(id) };
}

function secret_() {
  const p = PropertiesService.getScriptProperties();
  let s = p.getProperty('secret');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('secret', s); }
  return s;
}
function sign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, secret_(), Utilities.Charset.UTF_8));
}
function makeToken_(name) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify([name, Date.now() + TOKEN_HOURS * 3600000]), Utilities.Charset.UTF_8);
  return body + '.' + sign_(body);
}
function checkToken_(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) return null;
  const data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  if (data[1] < Date.now()) return null;
  return staff_().some(s => s.id === data[0] && !s.blocked) ? data[0] : null;   // blocked or removed staff lose access at once
}

// ---------- sync: apply the phone's changes, return everyone else's ----------
function sync_(req, user) {
  const ops = (req.ops || []).slice(0, 100);
  const lock = ops.length ? LockService.getScriptLock() : null;   // only writes need to queue
  if (lock) lock.waitLock(25000);
  try {
    const countId = countId_();
    const rev = PropertiesService.getScriptProperties().getProperty('rev') || '0';
    const full = req.countId !== countId || req.rev !== rev || !req.since;
    const results = ops.length ? applyOps_(ops, user, countId) : [];
    const now = Date.now();
    const since = full ? 0 : Number(req.since) - 10000;
    const out = { ok: true, now: now, countId: countId, rev: rev, full: full, results: results, name: user };
    out.scans = readScans_(since);
    out.links = rows_(TAB.barcodes, 5).filter(r => r[0] !== '' && (full || ms_(r[4]) >= since || !ms_(r[4])))
      .map(r => [String(r[0]), String(r[1])]);
    // System quantity is deliberately not sent: staff count without seeing the expected number.
    const master = rows_(TAB.master, 10).filter(r => r[1] !== '');
    out.items = (full ? master : master.filter(r => String(r[1]).indexOf('NEW-') === 0))
      .map(r => [String(r[1]), String(r[3]), String(r[5]), String(r[6]).trim(), String(r[8])]);
    return out;
  } finally { if (lock) lock.releaseLock(); }
}

function applyOps_(ops, user, countId) {
  const scanSheet = sheet_(TAB.scans);
  const names = {}; staff_().forEach(s => { if (!s.blocked) names[s.id] = true; });
  const master = {}; rows_(TAB.master, 10).forEach(r => { if (r[1] !== '') master[String(r[1])] = r; });
  const index = {}; rows_(TAB.scans, SCAN_COLS.length).forEach((r, i) => { if (r[C['Scan ID']]) index[r[C['Scan ID']]] = { row: i + 2, v: r }; });
  const links = {}; rows_(TAB.barcodes, 5).forEach((r, i) => { if (r[0] !== '') links[String(r[0])] = { row: i + 2, item: String(r[1]) }; });
  const gone = {}; deletedRows_().forEach((r, i) => { gone[r[C['Scan ID']]] = { row: i + 2, v: r }; });
  const log = [];

  const results = ops.map(op => {
    try {
      const by = names[op.by] ? op.by : user;   // a scan saved offline keeps the ID of whoever made it
      if (op.type === 'item') {
        if (!/^NEW-[A-Z0-9]{6}$/.test(op.itemId)) throw new Error('Bad item');
        const name = clean_(op.name, 120);
        if (!name) throw new Error('Item name is empty');
        if (!master[op.itemId]) {
          const r = [Object.values(master).length ? Object.values(master)[0][0] : '', op.itemId, 'Added while counting', '', '', name, clean_(op.unit, 30), 0, '1 x 1', ''];
          append_(sheet_(TAB.master), r);
          master[op.itemId] = r;
        }
      } else if (op.type === 'link') {
        const code = clean_(op.barcode, 120), item = master[String(op.itemId)];
        if (!code || !item) throw new Error('Item is not in the Master tab');
        const r = [code, item[1], item[5], by, new Date()], old = links[code];
        if (!old) { append_(sheet_(TAB.barcodes), r); links[code] = { row: sheet_(TAB.barcodes).getLastRow(), item: String(item[1]) }; }
        else if (old.item !== String(item[1])) {
          write_(sheet_(TAB.barcodes), old.row, r);
          log.push([new Date(), by, 'Barcode ' + code + ' re-linked', item[5], 'Item ' + old.item, 'Item ' + item[1], '']);
          old.item = String(item[1]);
        }
      } else if (op.type === 'scan') {
        if (op.countId !== countId) throw new Error('This count was closed before the scan was sent');
        const item = master[String(op.itemId)];
        if (!item) throw new Error('Item is not in the Master tab');
        if (!/^[\w-]{8,60}$/.test(op.id)) throw new Error('Bad scan ID');
        const qty = Number(op.qty);
        if (!(qty >= 0 && qty <= 9999999) || Math.floor(qty) !== qty) throw new Error('Bad quantity');
        const expiry = op.expiry ? parseDay_(op.expiry) : '';
        const status = op.deleted ? 'Deleted' : 'Active';
        const old = index[op.id], bin = gone[op.id];
        if (!old && bin) {   // already deleted: a delete is final, whatever an offline phone sends later
          const r = bin.v.slice(), was = describe_(r);
          r[C['Item']] = item[5]; r[C['Quantity']] = qty; r[C['Expiry']] = expiry; r[C['Batch']] = clean_(op.batch, 40);
          sheet_(TAB.deleted).getRange(bin.row, C['Updated'] + 1).setValue(Date.now());   // tells that phone to remove it too
          if (!op.deleted && describe_(r) !== was) throw new Error('Someone deleted this scan before your change was sent');
        } else if (!old) {
          const at = Math.min(Number(op.at) || Date.now(), Date.now());
          const r = [new Date(at), by, item[1], item[3], item[5], String(item[6]).trim(), item[8], qty, expiry,
            clean_(op.batch, 40), clean_(op.barcode, 120), clean_(op.serial, 40), status, '', '', op.id, Date.now()];
          append_(scanSheet, r);
          index[op.id] = { row: scanSheet.getLastRow(), v: r };
        } else {
          const r = old.v.slice(), before = describe_(r);
          r[C['Item ID']] = item[1]; r[C['Code']] = item[3]; r[C['Item']] = item[5]; r[C['Unit']] = String(item[6]).trim(); r[C['Pack']] = item[8];
          r[C['Quantity']] = qty; r[C['Expiry']] = expiry; r[C['Batch']] = clean_(op.batch, 40); r[C['Status']] = status;
          const after = describe_(r);
          if (after !== before) {
            r[C['Edited by']] = by; r[C['Edited at']] = new Date(); r[C['Updated']] = Date.now();
            write_(scanSheet, old.row, r);
            log.push([new Date(), by, op.deleted ? 'Scan deleted' : 'Scan edited', item[5], before, after, op.id]);
            old.v = r;
          }
        }
      } else throw new Error('Unknown change');
      return { op: op.op, ok: true };
    } catch (err) { return { op: op.op, ok: false, error: String(err.message || err) }; }
  });
  log.forEach(r => append_(sheet_(TAB.log), r));
  moveDeleted_();
  SpreadsheetApp.flush();
  return results;
}

/** Takes deleted scans out of the Scans tab. They are kept in "Deleted scans", so nothing is lost and other phones learn about it. */
function moveDeleted_() {
  const scans = sheet_(TAB.scans), at = [];
  const rows = rows_(TAB.scans, SCAN_COLS.length);
  rows.forEach((r, i) => { if (r[C['Status']] === 'Deleted') at.push(i); });
  if (!at.length) return;
  const ss = SpreadsheetApp.getActive();
  let bin = ss.getSheetByName(TAB.deleted);
  if (!bin) {
    bin = ss.insertSheet(TAB.deleted, ss.getSheets().length);
    write_(bin, 1, scans.getRange(1, 1, 1, SCAN_COLS.length).getValues()[0]);
    bin.setFrozenRows(1);
    bin.getRange(1, 1, 1, SCAN_COLS.length).setFontWeight('bold').setFontColor('#ffffff').setBackground('#0b548b');
  }
  at.forEach(i => { const r = rows[i].slice(); r[C['Updated']] = Date.now(); append_(bin, r); });
  SpreadsheetApp.flush();   // copied first, removed second
  at.reverse().forEach(i => scans.deleteRow(i + 2));
}
function deletedRows_() { return SpreadsheetApp.getActive().getSheetByName(TAB.deleted) ? rows_(TAB.deleted, SCAN_COLS.length) : []; }

function describe_(r) {
  return [r[C['Item']], 'qty ' + r[C['Quantity']], 'exp ' + (day_(r[C['Expiry']]) || 'none'), 'batch ' + (r[C['Batch']] || 'none'), r[C['Status']]].join(' | ');
}

function readScans_(since) {
  const rows = rows_(TAB.scans, SCAN_COLS.length);   // read before the deleted ones, so a scan being moved is never missed
  return rows.concat(since ? deletedRows_() : [])
    .filter(r => r[C['Scan ID']] && Number(r[C['Updated']]) >= since && (since || r[C['Status']] !== 'Deleted'))
    .map(r => ({
      id: String(r[C['Scan ID']]), at: ms_(r[C['Counted at']]), by: String(r[C['Counted by']]), itemId: String(r[C['Item ID']]),
      qty: Number(r[C['Quantity']]) || 0, expiry: day_(r[C['Expiry']]), batch: String(r[C['Batch']]), barcode: String(r[C['Barcode']]),
      serial: String(r[C['Serial']]), deleted: r[C['Status']] === 'Deleted', editedBy: String(r[C['Edited by']])
    }));
}

// ---------- sheet helpers ----------
function sheet_(name) {
  const s = SpreadsheetApp.getActive().getSheetByName(name);
  if (!s) throw new Error('The "' + name + '" tab is missing from the Google Sheet');
  return s;
}
function rows_(name, cols) {
  const s = sheet_(name), last = s.getLastRow();
  return last < 2 ? [] : s.getRange(2, 1, last - 1, cols).getValues();
}
function append_(s, row) {
  const at = s.getLastRow() + 1;
  if (at > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), 500);
  write_(s, at, row);
}
function write_(s, at, row) {
  // Text stays text, so barcodes keep their leading zeros.
  const formats = row.map(v => v instanceof Date ? (isMidnight_(v) ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm') : typeof v === 'number' ? '0' : '@');
  s.getRange(at, 1, 1, row.length).setNumberFormats([formats]).setValues([row]);
}
/** Tidies text from a phone. A leading = + or @ is removed so the Sheet can never run it as a formula. */
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\x00-\x1f]/g, ' ').replace(/^[\s=+@]+/, '').trim().slice(0, max); }
function tz_() { return SpreadsheetApp.getActive().getSpreadsheetTimeZone(); }
function isMidnight_(d) { return Utilities.formatDate(d, tz_(), 'HHmmss') === '000000'; }
function parseDay_(s) {
  if (!/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)) throw new Error('Bad expiry date');
  return Utilities.parseDate(s, tz_(), 'yyyy-MM-dd');
}
const dayCache_ = {};
function day_(v) {
  if (!(v instanceof Date)) return v ? String(v) : '';
  const k = v.getTime();
  return dayCache_[k] || (dayCache_[k] = Utilities.formatDate(v, tz_(), 'yyyy-MM-dd'));
}
function ms_(v) { return v instanceof Date ? v.getTime() : 0; }
function countId_() {
  const p = PropertiesService.getScriptProperties();
  let id = p.getProperty('countId');
  if (!id) { id = String(Date.now()); p.setProperty('countId', id); }
  return id;
}

// ---------- live formulas ----------
const FORMULAS = {
  "Adjustment": {
    "A2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!B2:B))",
    "B2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!D2:D))",
    "C2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!F2:F))",
    "D2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!G2:G))",
    "E2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!I2:I))",
    "F2": "=ARRAYFORMULA(IF(Master!B2:B=\"\",,Master!H2:H))",
    "G2": "=ARRAYFORMULA(IF(A2:A=\"\",,IF(COUNTIF(Scans!C2:C&\"|\"&Scans!M2:M,A2:A&\"|Active\")=0,,SUMIF(Scans!C2:C&\"|\"&Scans!M2:M,A2:A&\"|Active\",Scans!H2:H))))",
    "H2": "=ARRAYFORMULA(IF(G2:G=\"\",,G2:G-F2:F))",
    "I2": "=ARRAYFORMULA(IF(A2:A=\"\",,IF(G2:G=\"\",\"Not counted\",IF(H2:H=0,\"Match\",IF(H2:H<0,\"Short\",\"Over\")))))",
    "J2": "=ARRAYFORMULA(IF(A2:A=\"\",,IFERROR(VLOOKUP(A2:A,SORT(FILTER({Scans!C2:C,Scans!I2:I},Scans!M2:M=\"Active\",Scans!I2:I<>\"\"),2,TRUE),2,FALSE))))",
    "M2": "=COUNTA(Master!B2:B)",
    "M3": "=M2-M4",
    "M4": "=COUNTIF(I2:I,L4)",
    "M5": "=COUNTIF(I2:I,L5)",
    "M6": "=COUNTIF(I2:I,L6)",
    "M7": "=COUNTIF(I2:I,L7)"
  },
  "Expiry": {
    "A2": "=IFERROR(QUERY(Scans!A2:M,\"select E, I, J, sum(H) where M = 'Active' and I is not null group by E, I, J order by I label sum(H) ''\",0),)",
    "E2": "=ARRAYFORMULA(IF(B2:B=\"\",,B2:B-TODAY()))",
    "F2": "=ARRAYFORMULA(IF(B2:B=\"\",,IF(E2:E<0,\"Expired\",IF(E2:E<=30,\"Within 30 days\",IF(E2:E<=90,\"Within 90 days\",\"Later\")))))"
  }
};
const SUMMARY = ['Items in system', 'Counted', 'Not counted', 'Match', 'Short', 'Over'];

/** Run once after pasting this script. Safe to run again: it repairs formulas and colours, and never touches scans. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('Asia/Riyadh');
  staffSheet_(); sheet_(TAB.master); sheet_(TAB.scans); sheet_(TAB.barcodes); sheet_(TAB.log);   // stops here if a tab is missing
  Object.keys(FORMULAS).forEach(name => {
    const s = sheet_(name);
    s.getRange(2, 1, s.getMaxRows() - 1, name === TAB.adjust ? 10 : 6).clearContent();
    Object.keys(FORMULAS[name]).forEach(a1 => s.getRange(a1).setFormula(FORMULAS[name][a1]));
  });
  const adjust = sheet_(TAB.adjust), expiry = sheet_('Expiry');
  adjust.getRange(2, 12, SUMMARY.length, 1).setValues(SUMMARY.map(x => [x]));
  adjust.getRange('F2:G').setNumberFormat('#,##0'); adjust.getRange('H2:H').setNumberFormat('+#,##0;-#,##0;0');
  adjust.getRange('J2:J').setNumberFormat('d mmm yyyy'); expiry.getRange('B2:B').setNumberFormat('d mmm yyyy');
  expiry.getRange('D2:E').setNumberFormat('#,##0');
  colour_(adjust, 'I2:I', { Match: '#d9f2e6', Short: '#fbd9d9', Over: '#fdf0cc' });
  colour_(expiry, 'F2:F', { 'Expired': '#fbd9d9', 'Within 30 days': '#fde3cc', 'Within 90 days': '#fdf0cc' });
  if (!adjust.getFilter()) adjust.getRange('A1:J').createFilter();
  sheet_(TAB.scans).getRange('B1').setValue('Counted by (ID)'); sheet_(TAB.scans).getRange('N1').setValue('Edited by (ID)');
  sheet_(TAB.barcodes).getRange('D1').setValue('Linked by (ID)'); sheet_(TAB.log).getRange('B1').setValue('Who (ID)');
  moveDeleted_();
  secret_(); countId_();
  ss.toast('ScanCount is ready.');
}
function colour_(s, a1, map) {
  s.setConditionalFormatRules(Object.keys(map).map(t =>
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(t).setBackground(map[t]).setRanges([s.getRange(a1)]).build()));
}

// ---------- menu inside the Google Sheet ----------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('ScanCount')
    .addItem('Open or close the app', 'toggleApp')
    .addItem('Start a new count (archives this one)', 'startNewCount')
    .addItem('Repair formulas and colours', 'setup')
    .addItem('Refresh all phones after editing Master or Barcodes', 'refreshPhones')
    .addItem('Allow new IDs: turn on or off', 'toggleNewIds')
    .addToUi();
}

/** A correction typed straight into the Scans tab also reaches the phones. */
function onEdit(e) {
  const s = e.range.getSheet();
  if (s.getName() !== TAB.scans) return;
  const first = Math.max(2, e.range.getRow()), n = e.range.getLastRow() - first + 1;
  if (n > 0) s.getRange(first, C['Updated'] + 1, n, 1).setValue(Date.now());
}

function toggleApp() {
  const ui = SpreadsheetApp.getUi(), open = appOpen_();
  const answer = ui.alert(open ? 'The app is OPEN. Close it?' : 'The app is CLOSED. Open it?',
    open ? 'Everyone will see the closed screen, and nobody can sign in or count. Scans not sent yet stay on the phones until you open it again.' : 'Anyone with the app link will be able to sign in and count.', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty('appOpen', open ? 'no' : 'yes');
  ui.alert(open ? 'The app is now CLOSED.' : 'The app is now OPEN.');
}

function toggleNewIds() {
  const p = PropertiesService.getScriptProperties(), close = !listedOnly_();
  p.setProperty('listedOnly', close ? 'yes' : 'no');
  SpreadsheetApp.getUi().alert(close ? 'New IDs are now refused. Only IDs in the "Staff IDs" tab can sign in.' : 'New IDs are now allowed. Anyone with the app link can sign in with their ID number.');
}

function refreshPhones() {
  PropertiesService.getScriptProperties().setProperty('rev', String(Date.now()));
  SpreadsheetApp.getActive().toast('Every open phone reloads within about 30 seconds.');
}

function startNewCount() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('Start a new count?',
    'The current scans and adjustment are copied to dated tabs, then the Scans tab is emptied. Make sure every phone shows "All saved" first.', ui.ButtonSet.OK_CANCEL);
  if (answer !== ui.Button.OK) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const ss = SpreadsheetApp.getActive(), stamp = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HHmm');
    [TAB.adjust, TAB.scans].forEach(name => {
      const src = sheet_(name), copy = src.copyTo(ss).setName(name + ' ' + stamp), all = src.getDataRange();
      copy.clearContents();
      copy.getRange(1, 1, all.getNumRows(), all.getNumColumns()).setValues(all.getValues());   // values, so the archive never changes
    });
    const scans = sheet_(TAB.scans);
    if (scans.getLastRow() > 1) scans.getRange(2, 1, scans.getLastRow() - 1, SCAN_COLS.length).clearContent();
    PropertiesService.getScriptProperties().setProperty('countId', String(Date.now()));
  } finally { lock.releaseLock(); }
  ui.alert('New count started. The previous one is saved in the dated tabs.');
}
