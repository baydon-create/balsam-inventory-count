# ScanCount

Count pharmacy stock with a phone: scan the box, type the quantity, save. Everything lands in a Google Sheet that compares the count with the system.

- `docs/` is the app for phones and computers (plain files, no build step). It holds no pharmacy data. It does hold the public address of the script, and there is no password: anyone with the app link can count under any ID number. To shut it for everyone, use ScanCount > Open or close the app in the Sheet. To stop only new people, use ScanCount > Allow new IDs once all staff have signed in.
- `google-apps-script/Code.gs` runs inside the Google Sheet and is the only thing the app talks to.
- `tests/` checks barcode reading and the Sheet script: `node --test tests/unit.test.js`

**Never commit the stock file or the Google Sheet export here.** The app needs this repository to be public on GitHub's free plan.

## Set up once

1. **Script.** Open the Google Sheet on a computer, then Extensions > Apps Script. Delete what is there, paste all of `google-apps-script/Code.gs`, and save.
2. **Run `setup`.** Choose `setup` next to the Run button and press Run. Google asks for permission. It may warn that the app is not verified, because it is your own script: Advanced > Go to project > Allow.
3. **Publish the script.** Deploy > New deployment > type *Web app*. Execute as: *Me*. Who has access: *Anyone*. Deploy, copy the address ending in `/exec`, and put it in `API` at the top of `docs/app.js`.
4. **Publish the app.** In this repository: Settings > General > Change visibility > Public. Then Settings > Pages > Deploy from a branch > `main` and `/docs`. The address appears after a minute or two.
5. **Open the app and sign in.** The app starts closed. In the Sheet, choose ScanCount > Open or close the app. Then open the app on your phone and write your ID number.
6. **Invite staff.** Tap the person icon in the app and send the link.

If you change `Code.gs` later: Deploy > Manage deployments > Edit > Version: *New version*. This keeps the same address.

## The Google Sheet

| Tab | What it is for |
|---|---|
| Adjustment | Every item: system quantity, counted quantity, difference, and Match / Short / Over / Not counted |
| Scans | One row per scan |
| Expiry | Counted stock by expiry, soonest first |
| Master | The system export. Paste a new export over it, with the same columns |
| Barcodes | Which barcode belongs to which item, learned as staff scan |
| Staff IDs | Every ID that has signed in, added automatically. Type yes under Blocked to stop one |
| Edit log | Every correction and deletion, before and after |
| Deleted scans | Scans deleted in the app. Made by itself on the first deletion, and not counted |

The **ScanCount** menu in the Sheet starts a new count (the old one is kept in dated tabs), repairs formulas, and refreshes the phones after you edit Master or Barcodes.

## Scanner

Uses [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) 3.1.9 (MIT licence), stored in `docs/vendor`. It is free, with no key or trial period.

## Changing the app

Every time a file in `docs/` changes, raise the version number in `docs/index.html` (three `?v=` links) and `docs/sw.js`. Otherwise phones can mix old and new files. The tests check that the numbers match.
