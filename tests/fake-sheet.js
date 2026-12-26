// Runs google-apps-script/Code.gs in Node against an in-memory spreadsheet.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');
module.exports = function makeBackend(master) {
  const tabs = {}; const props = { appOpen: 'yes' }, cache = {};
  const add = (name, head, rows = []) => { tabs[name] = [head, ...rows]; };
  add('Master', ['Store', 'ItemId', 'ItemType', 'Code', 'ProductCode', 'Item', 'Unit', 'Qty', 'PackSize', 'rID'], master);
  add('Scans', Array(17).fill('h')); add('Barcodes', Array(5).fill('h')); add('Edit log', Array(7).fill('h'));
  add('Staff IDs', ['ID', 'Name', 'Blocked', 'First'], [['4826', '', '', ''], [73910, 'typed as a number', '', '']]);
  const sheet = name => ({
    getLastRow: () => tabs[name].length, getMaxRows: () => 1e6, getName: () => name, setFrozenRows() {}, setColumnWidth() {}, deleteRow: n => { tabs[name].splice(n - 1, 1); },
    getRange: (r, c, n = 1, m = 1) => ({
      getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (tabs[name][r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
      setNumberFormats() { return this; }, setFontWeight() { return this; }, setFontColor() { return this; }, setBackground() { return this; },
      setValue(v) { (tabs[name][r - 1] = tabs[name][r - 1] || [])[c - 1] = v; return this; },
      setValues(v) { v.forEach((row, i) => { const t = tabs[name][r - 1 + i] = tabs[name][r - 1 + i] || []; row.forEach((x, j) => { if (typeof x === 'string' && x[0] === '=') throw new Error('formula written'); t[c - 1 + j] = x; }); }); return this; }
    })
  });
  const pad = n => String(n).padStart(2, '0');
  const g = {
    console: { error() {} }, Date, JSON, Math, Number, String, Object,
    SpreadsheetApp: { getActive: () => ({ getSheetByName: n => tabs[n] ? sheet(n) : null, getSheets: () => Object.keys(tabs), insertSheet: n => { tabs[n] = []; return sheet(n); }, getSpreadsheetTimeZone: () => 'UTC' }), flush() {} },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: t => ({ t, setMimeType() { return this; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    Utilities: {
      Charset: { UTF_8: 1 }, getUuid: () => crypto.randomUUID(),
      base64EncodeWebSafe: x => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: x => Buffer.from(x, 'base64url'), newBlob: b => ({ getDataAsString: () => b.toString('utf8') }),
      computeHmacSha256Signature: (t, k) => crypto.createHmac('sha256', k).update(t).digest(),
      parseDate: s => new Date(s + 'T00:00:00Z'),
      formatDate: (d, z, f) => f === 'HHmmss' ? pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) : d.toISOString().slice(0, 10)
    }
  };
  vm.createContext(g); vm.runInContext(fs.readFileSync(path.join(__dirname, '../google-apps-script/Code.gs'), 'utf8'), g);
  return { tabs, props, cache, post: body => JSON.parse(g.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).t) };
};
