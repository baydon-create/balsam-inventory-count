/* Reads the text of a medicine barcode. Works in the browser and in Node (tests). */
(function (root) {
  const GS = String.fromCharCode(29);
  // Characters after the first two digits, for GS1 fields whose length is fixed by the standard.
  const FIXED = { '00': 18, '01': 14, '02': 14, '03': 14, '04': 16, '11': 6, '12': 6, '13': 6, '14': 6, '15': 6, '16': 6, '17': 6, '18': 6, '19': 6, '20': 2,
    '31': 8, '32': 8, '33': 8, '34': 8, '35': 8, '36': 8, '41': 14 };

  function checkDigitOK(code) {
    if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
    const d = code.padStart(14, '0').split('').map(Number);
    const sum = d.slice(0, 13).reduce((t, n, i) => t + n * (i % 2 ? 1 : 3), 0);
    return (10 - sum % 10) % 10 === d[13];
  }

  // YYMMDD to YYYY-MM-DD. Day 00 means "end of that month" in the GS1 standard.
  function toISO(ymd) {
    if (!/^\d{6}$/.test(ymd)) return null;
    const y = 2000 + +ymd.slice(0, 2), m = +ymd.slice(2, 4), last = m >= 1 && m <= 12 ? new Date(Date.UTC(y, m, 0)).getUTCDate() : 0;
    const d = +ymd.slice(4, 6) || last;
    if (!last || d > last) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function parseGS1(raw) {
    const s = raw.replace(/^\](d2|C1|Q3|e0)/, '').replace(/#/g, GS).replace(new RegExp('^' + GS), '');
    const r = { gtin: null, expiry: null, batch: null, serial: null, unsure: false };
    const noSeparators = !s.includes(GS);
    let i = 0;
    while (i < s.length - 1) {
      if (s[i] === GS) { i++; continue; }
      const ai = s.substr(i, 2);
      if (FIXED[ai]) {
        const v = s.substr(i + 2, FIXED[ai]);
        if (ai === '01') r.gtin = v; else if (ai === '17') r.expiry = toISO(v);
        i += 2 + FIXED[ai];
        continue;
      }
      let end = s.indexOf(GS, i);
      if (end === -1) end = s.length;
      let v = s.substring(i + 2, end);
      // Some boxes are printed without separators, so the expiry gets stuck to the batch or serial.
      if ((ai === '10' || ai === '21') && noSeparators && !r.expiry) {
        const m = v.match(/^(.{1,20}?)(17\d{6})(?=$|10|11|21)/);
        if (m && toISO(m[2].slice(2))) { v = m[1]; end = i + 2 + v.length; r.unsure = true; }
      }
      if (ai === '10') r.batch = v; else if (ai === '21') r.serial = v;
      i = end;
    }
    return r;
  }

  /** Returns {key, expiry, batch, serial, unsure, medicine} or null when the code is of no use. */
  function readCode(text, format, isGS1) {
    text = String(text || '').trim();
    const link = text.match(/^https?:\/\/[^?]*\/01\/(\d{8,14})(?:[/?]|$)/);     // GS1 web-link QR
    if (link && checkDigitOK(link[1])) {
      const exp = text.match(/[?&]17=(\d{6})/), lot = text.match(/\/10\/([^/?]+)/), ser = text.match(/\/21\/([^/?]+)/);
      const dec = m => { try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return m[1]; } };
      return { key: link[1].padStart(14, '0'), expiry: exp ? toISO(exp[1]) : null, batch: dec(lot), serial: dec(ser), unsure: false, medicine: true };
    }
    if (/^https?:|^www\./i.test(text)) return null;                              // leaflet / marketing QR
    const bare = text.replace(/^\](d2|C1|Q3|e0)/, '').replace(new RegExp('^' + GS), '');
    if (/^01\d{14}/.test(bare) && (isGS1 || (bare.length > 16 && checkDigitOK(bare.substr(2, 14))))) {
      const g = parseGS1(bare);
      return checkDigitOK(g.gtin || '') ? { key: g.gtin, expiry: g.expiry, batch: g.batch, serial: g.serial, unsure: g.unsure, medicine: true } : null;
    }
    if (checkDigitOK(text)) return { key: text.padStart(14, '0'), expiry: null, batch: null, serial: null, unsure: false, medicine: false };
    if (text.length < 3 || text.length > 100) return null;
    return { key: text, expiry: null, batch: null, serial: null, unsure: false, medicine: false };
  }

  const api = { parseGS1, readCode, toISO, checkDigitOK };
  if (typeof module !== 'undefined') module.exports = api; else root.GS1 = api;
})(this);
