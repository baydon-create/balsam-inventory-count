const test = require('node:test'), A = require('node:assert'), G = require('../docs/gs1.js'), backend = require('./fake-sheet.js');
const GS = '\x1d', pick = r => [r.key, r.expiry, r.batch, r.serial];
test('the three real boxes', () => {
  A.deepEqual(pick(G.readCode('0106286740000409' + '2189283844686573' + GS + '17290930' + '1026101800', 'DataMatrix', true)), ['06286740000409', '2029-09-30', '26101800', '89283844686573']);
  A.deepEqual(pick(G.readCode('0108002660016492' + '17280331' + '1076923PC' + GS + '21572444348273', 'DataMatrix', true)), ['08002660016492', '2028-03-31', '76923PC', '572444348273']);
  A.deepEqual(pick(G.readCode('0106285128013154' + '10CL0276' + GS + '11251023' + '17271023' + '212074074003489', 'DataMatrix', true)), ['06285128013154', '2027-10-23', 'CL0276', '2074074003489']);
});
test('awkward codes', () => {
  A.equal(G.toISO('271000'), '2027-10-31'); A.equal(G.toISO('280200'), '2028-02-29'); A.equal(G.toISO('271301'), null); A.equal(G.toISO('270230'), null);
  const r = G.readCode('010628512801315410CL02761727102321207407', 'DataMatrix', false);
  A.deepEqual([r.expiry, r.batch, r.unsure], ['2027-10-23', 'CL0276', true]);
  A.equal(G.readCode('https://example.com/leaflet', 'QRCode'), null);
  A.equal(G.readCode('4006381333931', 'EAN13').key, '04006381333931');
  A.equal(G.readCode('0106286740000409' + '71012345' + GS + '17290930', 'DataMatrix', true).expiry, '2029-09-30');
  A.deepEqual(pick(G.readCode('https://id.gs1.org/01/06286740000409/10/AB%2F1?17=290930', 'QRCode')), ['06286740000409', '2029-09-30', 'AB/1', null]);
});
const M = [['Main', 2283, 'M', 'PHA1', '1', 'LIDOCAINE', 'POWDER', 55, '1 x 1', 1], ['Main', 1804, 'M', 'PHA2', '2', 'A- LAX', 'Tablet', 68, '1 x 30', 2]];
function signed(b) { const t = b.post({ action: 'login', id: '4826' }).token; const first = b.post({ action: 'sync', token: t }); return { t, first, sync: (ops, since) => b.post({ action: 'sync', token: t, countId: first.countId, rev: first.rev, since: since || first.now, ops }) }; }
const scan = (o, c) => Object.assign({ op: 'o1', type: 'scan', countId: c, id: 'scan-0001', at: Date.now(), itemId: '1804', qty: 5, expiry: '2027-10-31', batch: 'B1', barcode: '06286740000409', serial: 'S', deleted: false }, o);
test('sign-in rules', () => {
  const b = backend(M.map(r => [...r]));
  A.equal(b.post({ action: 'sync', token: 'x.y' }).code, 'AUTH'); A.equal(b.post({ action: 'sync' }).code, 'AUTH');
  const { t, first } = signed(b); A.equal(first.items.length, 2);
  A.ok(!JSON.stringify(first.items).includes('68'), 'system quantity must not reach the phone');
  const go = (id, confirmed) => b.post({ action: 'login', id, confirmed }), list = b.tabs['Staff IDs'];
  A.equal(b.post({ action: 'login', pin: '4826' }).code, 'OLD');
  for (const bad of ['', '12', 'abc', '=1+1', '1234567890123']) A.equal(go(bad, true).code, 'ID', bad);
  A.equal(go('73910').ok, true); A.equal(go('00155').code, 'NEW'); A.equal(list.length, 3, 'an unconfirmed ID is not stored');
  const n = go('٠٠١٥٥', true); A.equal(n.name, '00155'); A.equal(list[3][0], '00155'); A.ok(go('00155').ok); A.equal(list.length, 4);
  A.equal(b.post({ action: 'sync', token: n.token }).ok, true);
  list[3][2] = 'Yes'; A.equal(b.post({ action: 'sync', token: n.token }).code, 'AUTH'); A.equal(go('00155', true).ok, false);
  b.props.listedOnly = 'yes'; A.ok(go('4826').ok); A.equal(go('999', true).code, 'ID'); A.equal(list.length, 4);
  for (let i = 0; i < 10; i++) go('999'); A.equal(go('4826').code, 'LOCKED');
});
test('saving, repeats, edits, deletes', () => {
  const b = backend(M.map(r => [...r])), s = signed(b), c = s.first.countId;
  A.ok(s.sync([scan({}, c)]).results[0].ok); s.sync([scan({}, c)]);
  A.equal(b.tabs.Scans.length, 2, 'a repeated send must not count twice'); A.equal(b.tabs.Scans[1][1], '4826', 'the Sheet records the ID'); A.equal(b.tabs['Edit log'].length, 1);
  let r = s.sync([scan({ op: 'o2', qty: 9 }, c)]); A.equal(r.scans[0].qty, 9); A.equal(r.scans[0].expiry, '2027-10-31'); A.equal(b.tabs['Edit log'].length, 2);
  r = s.sync([scan({ op: 'o3', qty: 9, deleted: true }, c)]); A.equal(r.scans[0].deleted, true); A.equal(b.post({ action: 'sync', token: s.t }).scans.length, 0);
  for (const bad of [{ qty: -1 }, { qty: 1.5 }, { qty: 'x' }, { itemId: '999' }, { expiry: '2027-13-01' }, { countId: 'old' }]) A.equal(s.sync([scan(Object.assign({ id: 'scan-bad1' }, bad), bad.countId || c)]).results[0].ok, false, JSON.stringify(bad));
  A.equal(b.tabs.Scans.length, 2);
  A.ok(s.sync([scan({ id: 'scan-0002', batch: '=HYPERLINK("x")' }, c)]).results[0].ok);
});
test('linking and new items', () => {
  const b = backend(M.map(r => [...r])), s = signed(b), c = s.first.countId;
  const r = s.sync([{ op: 'a', type: 'item', itemId: 'NEW-ABC234', name: '=NEW THING' }, { op: 'b', type: 'link', barcode: '04006381333931', itemId: 'NEW-ABC234' }, scan({ op: 'c', itemId: 'NEW-ABC234' }, c)]);
  A.ok(r.results.every(x => x.ok), JSON.stringify(r.results)); A.deepEqual(r.links, [['04006381333931', 'NEW-ABC234']]); A.equal(r.items[0][2], 'NEW THING');
  s.sync([{ op: 'd', type: 'link', barcode: '04006381333931', itemId: '1804' }]); A.equal(b.tabs.Barcodes.length, 2); A.equal(b.tabs.Barcodes[1][1], 1804);
});
test('every file carries the same version, so phones never mix old and new', () => {
  const read = f => require('fs').readFileSync(__dirname + '/../docs/' + f, 'utf8'), v = read('sw.js').match(/scancount-(\d+)/)[1];
  for (const f of ['style.css', 'gs1.js', 'app.js']) A.ok(read('index.html').includes('"' + f + '?v=' + v + '"'), f);
});
