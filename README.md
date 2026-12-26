# دفترة كاشير — Daftara Cashier

Offline-first point of sale, inventory, invoicing and reporting for small shops in Gaza
(groceries, clothing, fabrics, phone accessories, pharmacies, stationery). Arabic, RTL,
Western numerals, one-hand use. Made by **MakeFlow**.

Same stack and conventions as Daftara (the debt ledger app):

- Vanilla HTML / CSS / ES modules — no framework, no bundler. Light on cheap Android phones.
- [Dexie.js](https://dexie.org/) over IndexedDB as the on-device database (`vendor/dexie.min.js`).
- [Capacitor 8](https://capacitorjs.com/) wraps the same web files as an Android app (minSdk 26 = Android 8).
- Self-hosted Supabase (the same instance as Daftara) for sync, with this app's own `cashier_*` tables.

## Layout

```
index.html, styles/app.css     app shell and the whole design system (tokens, components; always light)
src/main.js                    boot: opens the device DB, first-run setup or home
src/core/                      app context, DB schema (db.js), the single write path (store.js), router, queries
src/domain/                    PURE business logic — no DOM, no DB, fully unit-tested
  money.js currency.js         integer money (minor units), parsing/formatting, exchange rates (×1,000,000)
  units.js                     quantities ×1000 (fractional meters/kg), pack conversions
  stock.js                     stock = sum of movements, weighted average cost
  numbering.js                 offline-safe invoice numbers (device letter + sequence: A-0042)
  features.js                  shop types → enabled features, defaults
  merge.js                     sync conflict rules (last-write-wins / append-only)
src/sync/                      tables registry, tiny Supabase client (fetch only), sync engine, scheduler
src/ui/                        DOM helper, icons (inline SVG), components, sheets, undo toasts, scan feedback
src/features/<module>/         one folder per feature module; register routes in src/features/index.js
supabase/migrations/           server schema (RLS on every table); supabase/tests/ runs it on real Postgres
tests/                         node --test: domain, store, two-device sync, schema ↔ app column match
android/                       Capacitor project, flavors `direct` and `play`
```

Adding a module = a new folder in `src/features/` + one entry in `src/features/index.js`.
Nothing else needs to change.

## Products, images, scanning (milestone 1)

- `src/features/products/` — list (Arabic-normalized search, category chips, chunked rendering, lazy
  thumbnails), product form (prices, opening stock as a movement, packs, expiry, quick-item, images),
  rapid-add (continuous scanning, minimal sheet for unknown barcodes), categories. `repo.js` holds the data logic.
- Scanner: `@capacitor-mlkit/barcode-scanning`, with Gradle substituting the **unbundled** Play-services
  ML Kit model (`android/build.gradle`) so the APK stays small; manual entry is always available.
- Images: compressed on device to WebP ≤800px (~100KB) + 160px thumbnail (`src/core/media.js`), kept in
  the device DB for offline viewing, uploaded to Storage `cashier-media/<shop_id>/products/` after sync
  (`src/sync/media.js`). Other devices download thumbnails only when a row is visible.
- Shared barcode catalog: naming a real barcode queues `{barcode, name}`; it is sent after sync, and
  unknown scans get a suggested name. Internal barcodes (EAN-13 starting with 2) are never shared.

## Sale screen and payments (milestone 2)

- `src/domain/cart.js` — pure: lines (pieces, packs, fractional units), line and invoice discounts,
  totals and profit after transfer fees, split payments, cash change, credit validation, `buildSale`
  and `buildReturn` (refund share of the invoice discount, never more than sold). Fully unit-tested.
- `src/features/sale/` — POS screen (inline camera window over the native preview, search, quick items,
  steppers, line editor, discount, customer, hold/resume, crash-safe current cart), pay sheet
  (cash with change and foreign currency, transfer methods with fee %, credit, split), returns.
- Manual invoice (`src/features/sale/manual.js`, pure parts in `src/domain/manual.js`): a sheet where the seller types the
  invoice row by row — name, quantity, unit price — with no barcode. Registered products are suggested while typing
  (their price, their stock); anything else becomes a typed line (`makeCustomLine` with `qty`, no stock movement) and is
  remembered on the device with its last price (`meta` key `sale:manualItems`).
- A sale is one transaction: invoice + lines + payments + stock movements + customer credit entry.
  Invoice numbers come from a per-device counter (`A-0001`, returns `A-R0001`).
- Migration `0002` adds `cashier_invoice_lines.position` (run it if you already ran `0001`).

## Customers and debts (milestone 3)

- `src/domain/ledger.js` — pure: balance and running statement, oldest unpaid debt, phone → WhatsApp
  number, reminder and statement texts, Daftara backup parser (decimals → agorot).
- Debt discount: «استلمت دفعة» has an optional «خصم» (owner or staff with the discount permission) — "owes 2710,
  paid 2700, forgive 10". `recordPayment(id, amount, method, { discount, note })` writes the payment plus an
  `adjustment` entry with a negative amount (no new server type; `isDiscountEntry` in `domain/ledger.js`), 1 ms before
  the payment so the receipt shows it and its balance is the one after both. It never exceeds what is left after the
  payment, does not touch the drawer, and reduces sales in the books. Amount 0 + discount = discount alone (no receipt).
- `src/features/customers/` — list (largest debt first, total owed), customer page (two big buttons:
  payment received / new debt), statement with invoice receipts, WhatsApp reminder and statement,
  call, edit/delete with undo, and **Import from Daftara** (pick the Daftara backup JSON; re-importing
  never duplicates).
- The scanner counts a barcode once while it stays in view; move away and scan again (or use +) for more.

## Inventory (milestone 4)

- `src/domain/inventory.js` — pure: purchase invoices (packs → base units, per-unit cost), alerts
  (out, low, expiring ≤30 days, dead ≥60 days), suggested reorder quantity and WhatsApp text, stock count diffs.
- `src/features/inventory/` — hub (actions, stock value, alerts, reorder to supplier), purchase screen
  (scan/search, qty + cost, new product inline, paper-invoice photo, cash or on account), suppliers
  (balances, pay, statement), stock count (scan → actual → adjustments + difference value), damage.
- A purchase sets each product's cost to the new weighted average and logs it in price history.

## Invoices and sharing (milestone 5)

- `src/domain/invoice.js` — pure: one receipt model (no cost/profit) for screen, image, text and PDF;
  WhatsApp text; invoice history filter (number, party, product, type, date); `pdfFromJpeg` (no library).
- `src/features/invoices/` — canvas renderer (device shapes the Arabic), share (image / PDF / text),
  history screen. The receipt sheet has an optional one-tap «أرسل واتساب».
- POS devices («أجهزة الكاشير», per device, never synced). `src/core/devices.js` sends ready bytes to a *target*:
  `win` (Windows spooler, RAW), `net` (port 9100, private IPv4 only), `com` (serial), `bt` and `usb` (Android), or
  `dialog` (system print dialog). The page draws the receipt as an image and encodes it (`src/domain/printer.js`), so
  Arabic prints on any ESC/POS printer. Bytes and parsers are pure in `src/domain/devices.js`.
  - Drawer: `ESC p` through the receipt printer (or another target); in the same connection as the receipt on Bluetooth/USB.
  - Customer display: `display.html` on the second screen (Electron window, Android `Presentation`, browser popup) fed by
    `domain/display.js`, a whitelist: items and amounts only — never a customer name, debt or profit. Pole displays: COM.
  - Wired scale (`liveScale`, Windows app): auto-detects baud rate and poll command, types the settled weight in the sale.
  - Labels: `src/core/labels.js` draws the label and sends TSPL or ZPL. Scanner: a keyboard; `/settings/scanner` checks it.
  - Desktop side: `desktop/spooler.js` (one persistent PowerShell helper), `devices.js` (network, serial), `screens.js`.
    Android side: `ThermalPrinterPlugin` (paired Bluetooth only: no scanning, no location), `CustomerDisplayPlugin`.
  - CI prints through a real Windows printer and, on the emulator, to a network printer and a simulated second display.
- Shop catalog: `shop.html?s=<shop id>` (web build) reads `cashier_shop_catalog` (`0006_shop_catalog.sql`, callable
  without sign-in, returns data only when the owner enabled the catalog; never cost, stock or customers).
  Each product is ordered in its own unit (`src/domain/catalog.js`: pieces by 1, kilos by quarters, ounces by halves…)
  and shows its first image when it has one (`0009`: the RPC returns `image`; a storage policy lets `anon` read
  `<shop>/products/*` only while that shop's catalog is on). The page fetches thumbnails lazily, the full image on tap.
- Units: `ounce` (أوقية = 250 g) joins piece/meter/kg/gram/liter (`0009` widens the check constraint). On a server that
  has not run `setup.sql` yet, a product by the ounce waits in the outbox (`serverBehind` in `sync/engine.js`) and
  uploads by itself afterwards — **run `supabase/setup.sql` after releasing 1.8.0**.
- Staff (`src/domain/staff.js`), offers (`offers.js`), supplier due dates (`dues.js`) and the daily report settings
  live in `cashier_shops.settings` — no new synced tables. Invoices/payments carry the employee id in `created_by`.
- Android: `InvoiceSharePlugin` opens WhatsApp (or WhatsApp Business) on the customer's chat with the
  file attached; falls back to the system share sheet.

## Cash closing (milestone 6)

- `src/domain/cash.js` — pure: expected drawer (opening + cash in − cash out), totals per transfer
  method and credit, closing result (match / over / short), WhatsApp summary text.
- `src/features/cash/` — drawer screen: live expected cash, close with one number (counted cash),
  optional start-of-day opening cash (suggested from the last closing), closings history.
  Selling never depends on opening the drawer.

## Reports (milestone 7)

- `src/domain/reports.js` — pure: period ranges, `buildReport` (sales, returns, profit, per day, best and
  least sellers, by category, by payment method), `reportSections` (one model for screen, PDF and Excel;
  hides profit/cost for non-owners), `reportSheets`.
- `src/features/reports/` — one page with period chips, daily bars, tables, and PDF / Excel export
  (`vendor/xlsx.js` is Daftara's library-free xlsx writer, loaded only on export).
- `vendor/qrcode.js` — [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4 (MIT), copied from
  `node_modules/qrcode-generator/dist/qrcode.js`; loaded only on the wallet QR screen (`src/features/wallet/`), works offline.

## Tools (milestone 8)

- `src/domain/files.js` — pure, no libraries: inflate (RFC 1951), zip reader, xlsx reader (first sheet),
  CSV parser. `src/domain/tools.js` — import column guessing and row conversion, bulk price changes with
  rounding, EAN-13/EAN-8 module encoding for labels, backup validation.
- `src/features/tools/` — Excel/CSV import with a column-mapping screen, products export, bulk price
  update with preview and undo (price history batch), A4 label sheets (3×8) as multi-page PDF,
  backup and restore (`src/core/backup.js`; images are not included).

## Whole and split, and purchase invoices from Excel (1.72.0)

- **One product, two prices** (`src/domain/split.js`): a litre at 75 and 50 ml of it at 15. The product is stored in the
  small unit (`ml`, new in `units.js`; also gram, kg, piece); the whole and the part are ordinary packs (`product_units`)
  with their own prices. The card's «تبيعه كاملًا ومجزأً؟» sheet fills unit, prices, cost and stock; the sale sheet of a
  measured product shows a button per priced pack. Changing the unit of a stocked product writes two `opening`
  movements (old quantity out, new in), so the books show no profit or loss.
- Migration `0035_unit_ml.sql` widens the unit check — **run `supabase/setup.sql` after releasing 1.72.0**. Until then
  products in ml wait in the outbox like any newer unit (`serverBehind`).
- Text fields take quantities from `qtyValue` (no thousands separator): `parseQty('1,000')` is 1, a decimal comma.
- **Purchase invoices from Excel** (`/tools/purchases`): `src/domain/purchase-file.js` reads the file as another program
  exported it — an invoice row with item rows under it, or one row per item — for all suppliers at once. The written
  line total decides the cost. `src/features/tools/purchases-repo.js` saves real purchase invoices on their dates:
  - ids derive from supplier + number + date, so the same file twice adds nothing;
  - what was paid before is one `opening` supplier entry: no payment, no drawer movement;
  - a product whose quantity was typed or counted here after the invoice date keeps it: a compensating `opening`
    movement (`ref_type = purchase_void`, so the average cost ignores both), marked in `invoice.notes.counted`;
  - undo voids the invoices of the last import (except those already sold from) and removes what only they added.

## Moving from Al-Aseel (الأصيل الذهبي) (1.16.0)

Shops that come from the «الأصيل الذهبي» accounting program (Castle Soft) move their data through the files
Al-Aseel itself exports (any index or report → right-click → «تصدير إلى Excel»). No access to its database.

- `src/domain/files.js` — `readTable(bytes, fileName)` picks the reader by content, not by extension: xlsx,
  legacy `.xls` (`readXls`: OLE2 container with FAT/DIFAT/mini-stream, then `readBiff` for BIFF8/BIFF5 and raw
  BIFF2–4 streams, shared strings across CONTINUE records, RK/MULRK/formula results), HTML tables saved as
  `.xls` (`readHtmlTable`), SpreadsheetML (`readSpreadsheetXml`) and CSV/TSV. Text is decoded as UTF-8,
  UTF-16 (BOM) or Windows-1256 (`decodeText`, `decodeAnsi`).
- `src/domain/migrate.js` — pure: finds the header row inside a report (titles above, two-line headers, repeated
  page headers, total rows), maps columns by Al-Aseel wording (`ITEM_FIELDS`, `PARTY_FIELDS`, `guessMapping`),
  `rowsToItems` (group rows become categories, code as barcode when asked), `rowsToParties` (balance from a
  balance column, debit/credit columns or a مدين/دائن word; a positive balance is always a debt: the customer
  owes the shop, the shop owes the supplier), `planItems` / `planParties` (what a re-import adds, changes, keeps).
- `src/features/tools/migrate-repo.js` — `app.migrate`: writes in chunks of 100 through `store.write`. Quantities
  become `opening` movements and balances `opening` entries (note «نقل من الأصيل»), so the books post them
  against capital and nothing reaches profit. Re-import matches by barcode then name (customers by the saved
  `external_ref` then name, suppliers by name) and never touches a record the shop already used; the difference is posted, the
  history is never rewritten. `undo(kind)` reverses the last batch (negative `opening` movements, `void:`
  entries, soft delete) and skips anything used since.
- `src/features/tools/migrate.js` — `/tools/migrate` (owner only): three stations (items, customers, suppliers),
  each with export instructions, a summary to compare with Al-Aseel before saving, column selects, and undo.
  Deep link `?kind=items|customer|supplier`.
- `tests/migrate.test.mjs` with real BIFF8 files in `tests/fixtures/`. The column wording comes from Al-Aseel's
  terminology, not from a customer's export: when a real file is misread, add its header words to the `hints`
  in `domain/migrate.js` and a case to the test.

## Usability pass

- Navigation: «المزيد» is a hub of large colored tiles (reports, invoices, drawer, inventory, suppliers,
  tools, settings, help, feedback); settings holds shop configuration only.
- Home: colored header with today's sales, tappable pills, a three-step "start here" guide for new
  shops, and a beta banner that opens the feedback sheet.
- `src/features/help/` — FAQ with search and deep links, and feedback (bug / feature request / note)
  sent to MakeFlow on WhatsApp with app version and shop name.
- Product form shows only the essentials; the rest is under «خيارات إضافية». Sale screen buttons carry
  visible labels. Tajawal font (two weights, 18 KB) and light page transitions.

## User guide and per-page help

- `src/domain/guide.js` — pure data: one topic per screen (`why`, `steps`, `tips`, `shots`, `routes`), grouped in
  categories, plus search. `src/domain/faq.js` — the FAQ (an item belongs to a topic through its `go` route or `t`).
- `src/features/help/` — `/help` (illustrated guide + FAQ, one search over both), `/help/topic?id=…`, and `sheet.js`:
  the «شرح» button. `header()` in `ui/components.js` adds it to every screen automatically (the help module registers
  itself with `setHelpButton`); home, first-run setup, the lock screen and the scanner add it by hand.
- Screenshots live in `guide/*.webp` (540px, ~20 KB each, shipped with the app). `npm run guide:shots` rebuilds them
  from the real app with a demo shop (needs Playwright + Chromium: `npm i --no-save playwright`).
- `guide/hw-*.webp` are drawings (`npm run guide:art`, `scripts/guide-art.mjs`). A topic's `pics: [[step, image]]` puts an
  image under that step. `site/devices/index.html` is generated from the same topics: `npm run guide:site` (tested).
- Public guide for customers: `site/guide/index.html` (static, plain wording, linked from the download page), live at
  `https://makeflow.tech/apps/cashier/guide/`. Its screenshots are the web app's copies in `../app/guide/`, so nothing is duplicated.
- A new route must be listed in a topic's `routes`: `tests/guide.test.mjs` fails otherwise, and also checks that
  every image, FAQ link and «open» button points at something that exists.

## Desktop layout, keyboard and external scanner

- Wide screens (`min-width:1000px`, `src/ui/wide.js` + the matching media query at the end of `styles/app.css`): a fixed
  sidebar (`src/domain/nav.js`, drawn by `features/shell/shell.js`) replaces the tab bar, sheets open as centered
  dialogs, and products / invoices / customers / suppliers render `dataTable()` (`ui/components.js`: sortable columns,
  arrow keys + Enter) instead of the phone list. Crossing the breakpoint re-renders the current route.
- `src/ui/shortcuts.js` — global shortcuts (set by the shell: F1 help, F2 sale, F3 search, Alt+digit sidebar) and
  per-screen ones (`pageShortcuts([...])`, returned function goes in the screen cleanup). `kbd('F4')` puts the key hint
  on a button (visible on wide screens only). The help sheet lists whatever is active.
- `src/ui/keyscan.js` — one document listener for USB/Bluetooth scanners. A screen that knows what to do with a
  barcode calls `listenKeyScanner(fn)`; everywhere else the code goes to `features/shell/scan.js` (price/stock card,
  «sell now» → `/sale?scan=…`, or «add as a new product»).
- `SHOTS_VIEW=1366x768 SHOTS_RAW=1 SHOTS_DIR=… npm run guide:shots` screenshots the desktop layout for review.

## Licensing (milestone 9)

30-day free trial from install, then 30 ₪/month or 300 ₪/year (50 / 500 with the smart assistant, see below). After expiry (plus 3 grace days for paid
plans) the app is **read-only**: selling, purchasing and product edits are locked; reading, reports, debt
payments and backup stay open.

- `src/domain/license.js` — pure: state machine (trial / active / grace / expired / blocked), device code,
  activation code format (`DCS-<payload>.<Ed25519 signature>`, payload = device | expiry | plan).
- `src/core/license.js` — service: trusted clock (never goes back), stored code re-verified on every start,
  `guard()` used by `store.js` (locked tables throw), `gate()` used by the sync engine (asks the server).
- `src/features/subscribe/` — status, plans, **pay with Jawwal Pay** (activates at once), and behind «وسيلة دفع
  أخرى، أو التفعيل عبر الدعم الفني»: WhatsApp request with the device code and paste-the-code activation.
- `src/core/pay.js` — Jawwal Pay: wallet number → SMS code → active. The app calls MakeFlow's payment endpoint
  (`https://makeflow.tech/apps/pay/?app=cashier`; `pay/index.php` and `supabase/pay.sql` live in the **daftara**
  repository, with the gateway keys and the prices). A paid payment returns a signed `DCS-` code, verified here
  like any other, and a shop that has synced is also extended on the server. The button shows only when the
  endpoint says it is on; never in the `play` flavor. A started payment is remembered (`pay:pending`) and applied
  at the next open if the app was closed. `node scripts/pay-e2e.mjs` drives the screen in a real browser.
- Why editing the code no longer unlocks it (the Daftara crack):
  1. Activation codes are **signed by MakeFlow's private key** for one device; the app only holds the public key.
  2. `Integrity.java` compares the installed APK's signing certificate with the one recorded at build time
     (`BuildConfig.CERT_SHA256`): a modified, re-signed APK refuses to start (the emulator test checks this).
  3. The **server** enforces it too (`0003_licensing.sql`): RLS rejects writes from a shop without a valid
     trial/subscription, verifies codes with Ed25519 in SQL, and ties the trial to the device so reinstalling
     or creating a new shop does not restart it.
- Owner tool: `tools/license-generator.html` (one offline file, built by `node scripts/build-generator.mjs`).
  The Cashier's own Ed25519 private key is embedded **sealed** (`scripts/license-vault.txt`: PBKDF2-SHA256
  600k → AES-256-GCM) and opens only with MakeFlow's password, in memory; it relocks after 15 idle minutes.
  Published at `https://makeflow.tech/apps/cashier/admin/` (noindex).
- Manual activation without a code (Supabase SQL editor): see the header of `0003_licensing.sql`.
- `play` flavor: `BillingPlugin.java` (Google Play subscriptions `cashier_monthly`, `cashier_yearly`).
  Server-side verification of Play purchases (Play Developer API) is not done yet.

## Raff store link (متجر رفّ)

Raff (`raffy.sbs`, repo `raff`) is MakeFlow's WhatsApp storefront. A shop pairs with its store once and the
cashier keeps it up to date; everything goes straight to Raff's own API (`/api/pos/*`), not through the sync server.

- `src/domain/raff.js` — pure: what is published (`desiredProducts`: name, price in shekels, unit label, category,
  first photo, «available» = stock > 0 unless the owner turns that off), `publishPlan` (the diff against what the
  store holds; on Raff's free plan it keeps what is already published and fills the rest by priority, reporting how
  many were left out), and `orderCart` (a store order → cart lines at the ordered prices; unknown items become
  plain amounts, the delivery fee its own line).
- `src/core/raff.js` — service: `link(code)` (the 8-digit code from the Raff app → a token kept in
  `settings.raff`, so every device of the shop publishes), `run()` after product/stock changes (debounced), after
  each sync, on reconnect and every 2 minutes (a tiny `state?lite=1` call that also counts new orders),
  `orders()` / `cartFor()` / `closeOrder()` (closing waits in `meta raff:done` while offline).
  `probe()` asks Raff once whether the link is live; until then an unlinked shop does not see the entry.
- `src/features/raff/` — `/raff` (pairing, status, options), `/raff/products` (which products are in the store),
  `/raff/orders` (new orders → «حوّله إلى فاتورة» opens `/sale?raff=<id>`; after payment the order is closed in the
  store with the invoice number). Home shows a banner while orders wait.
- Receipts advertise the store: `storePromo()` in `domain/invoice.js` adds a QR (drawn on the receipt canvas, so it is
  printed, shared as image/PDF and shown on screen) and the link in the WhatsApp text, for sale invoices and payment
  vouchers of a linked shop; `settings.raff.receiptQr = false` turns it off. `src/ui/qr.js` is the shared QR helper.
- `RAFF_URL` (build variable, optional) points the app at another Raff server; the end-to-end test lives in the
  Raff repo (`tests/cashier-e2e.mjs`: this app in a browser against a real Raff + Supabase).

## Customer messages (SMS)

- `src/domain/sms.js`, `src/core/sms.js`, Settings → «رسائل SMS للزبائن»: off by default. Optional automatic SMS after a
  debt, a credit sale or a payment, with editable templates ({الاسم} {المبلغ} {الرصيد} {المحل} {التاريخ} {منذ}).
- Periodic debt reminders (`src/domain/reminders.js`, `src/core/reminders.js`): monthly on a chosen day (1–28 or last
  day) or weekly, at a chosen hour, for customers above a minimum balance / debt age, with per-customer opt-out.
  Checked when the app opens and every 10 minutes; once per period (stored in shop settings, so devices agree).
  Mode «ask» shows a home banner → review list (`/customers/remind`); mode «auto» sends by itself.
- Sending by itself needs the `direct` APK (`SmsPlugin.java`, `SEND_SMS` in `src/direct/AndroidManifest.xml`);
  Google Play does not allow that permission, so `play` and desktop open WhatsApp / the messages app per customer.

## Scale barcodes, quick buttons, web app

- `src/domain/scale.js` — pure: scale label parsing (EAN-13, prefixes like `20-29`, 4/5/6-digit item code, weight in grams
  or price in agorot), quantity from weight or price (price labels: rounded up, the 1–2 agorot difference becomes a line
  discount so the line equals the label). Settings → «الميزان» (`shop.settings.scale`, off by default).
  Products carry `scale_code` (PLU, normalized without leading zeros; migration `0005`). `repo.resolveScan()`:
  an exact product/pack barcode always wins, then the scale label. Each label is its own cart line.
- Quick buttons (products with `is_quick`, usually no barcode): a «زر جديد» tile on the sale screen opens the product
  form with the switch on. At ≥900px (desktop, tablets) the sale screen is two columns: cart on the right, a large
  quick-button grid with category chips on the left.
- Web app (flavor `web`, `npm run serve:web`): same files plus `manifest.webmanifest`, iPhone icons, `sw.js` (precaches
  every file, offline after the first visit) and ZXing WebAssembly (`zxing-wasm`, copied at build, web only) for the
  camera, since Safari has no `BarcodeDetector` (`src/ui/detector.js`). Published with the site at
  `https://makeflow.tech/apps/cashier/app/`. The device key on the web is the random id stored in the browser, so
  clearing site data gives a new device (trial/activation codes are per device).

## Expenses, payroll, net profit, warehouses, vouchers, chat (phase 2)

- `src/domain/expenses.js` — pure: expense categories (fixed + the shop's own in `settings.expenseCategories`), totals per
  category, what left the cash drawer, and payroll: employees live in `settings.payroll.employees`
  (`{ id, name, salary, payDay, staffId, since, active }`); paying a salary is an expense with `category = 'salary'`,
  `employee_id` and `period` (`YYYY-MM`), so "paid / partial / late" is derived, never stored.
- `src/features/expenses/` — expenses screen (month by month, by category) and payroll screen (owner only).
  `src/core/payroll.js` reminds once a day; the home screen lists due and late salaries.
  A cash expense reduces the expected drawer (`features/cash/repo.js`); "outside the drawer" and transfers do not.
- Reports: `buildReport` also takes `expenses` and `movements` → `expensesTotal`, `damageTotal`, `netProfit`, `byMonth`,
  and the "profit and loss" sections (hidden from staff without `see_profit`, since they include salaries).
- Cost of goods: `knownCost()` in `domain/stock.js` — an average cost of 0 means "unknown", so the product card cost is
  used; positive adjustments with a cost count in the weighted average; editing the cost on the card revalues the stock.
  Reports repair old invoice lines saved with zero cost from the product card (`missingCost` in `domain/reports.js`).
- Warehouses: a warehouse is a non-main row in `branches`; its movements carry `branch_id`, so they never enter the
  shop's sellable stock. Local cache `wh_stock` (`[branch_id+product_id]`) is rebuilt from movements like `stock`
  (`foldByLocation`). `buildTransfer` writes a `transfer_out` / `transfer_in` pair sharing one `ref_id`.
  Screens in `src/features/inventory/warehouses.js`; a purchase can be received into a warehouse (`branchId`).
- Receipt voucher: every customer debt payment gets `payments.number` (`A-V0001`, counter `seq:receipt`);
  `voucherModel` reuses the invoice renderer for screen, image, text and print (`features/customers/voucher.js`).
- Exchange: "return, then swap for other goods" records the return (cash out) and opens the sale with that credit;
  the pay sheet records the matching part in cash and only the difference with the chosen method, so the drawer moves
  by the real difference.
- Internal chat and announcements: one append-only table `messages` (`kind`: `chat` | `announce` | `read`).
  Identity is the staff member, `owner`, or `dev:<prefix>` for a shop without staff. Private messages are filtered in
  the UI (`domain/chat.js`); read state per person is device-local, announcement reads are synced.
- Migration `0007` adds the new columns and `cashier_messages` — **run `supabase/setup.sql` before releasing**.
  Until then the app keeps working: unknown columns are dropped from uploads and messages wait in the outbox
  (`schemaGap` in `sync/engine.js`), but voucher numbers and salary links uploaded in that window stay device-only.

## Accounting: cashboxes, vouchers, cheques and the books

Nobody posts a journal entry to sell. The books are **derived** from what the shop already records, so they can never
drift from the rest of the app, and nothing is stored as a balance.

- `src/domain/accounting.js` — pure. `makeChart` (fixed numbered accounts + one per transfer payment method, cashbox,
  expense category and custom account), `buildJournal` (every invoice, payment, expense, stock movement, cheque, voucher
  and drawer session becomes a balanced double-entry; a row whose counterpart has not synced yet lands in «فروقات تحتاج
  مراجعة» instead of unbalancing anything), `trialBalance`, `accountLedger`, `incomeStatement`, `balanceSheet`, `position`
  («where is my money»), `simulateDrawer` (mirrors the cash screen: without a session each day starts from zero, a session
  starts from its opening cash, closing compares the count and hands the cash to the owner's current account).
  Guaranteed by `tests/accounting.test.mjs`: AR = customer statements, AP = supplier statements, drawer = «يجب أن يكون في
  الدرج الآن», inventory = stock value (a dated revaluation entry absorbs cost edits and rounding), net income = the
  profit report.
- `src/domain/cheques.js` — pure: received (`in`) and issued (`out`) cheques, what can be done with one (`clear`,
  `bounce`, `endorse` to a supplier, `cancel`), due list and reminder texts. A cheque's effect on a customer or supplier
  statement is append-only entries carrying `payment_id = cheque.id` — the statement screens open the cheque for them
  instead of the edit sheet.
- Tables (migration `0010_accounting.sql`): `vouchers` (receipt / payment / transfer / journal; written once, then only
  `status = void`) and `cheques` (status changes). Cashboxes and custom accounts live in `cashier_shops.settings`
  (`boxes`, `accounts`). A cashbox is used as a payment method (`method_id = box id`, `method_kind = 'transfer'`), so
  customer payments, supplier payments and expenses can go to or from a box with no schema change.
  Supplier payments now get a voucher number in `payments.number` (`A-S0001`, counter `seq:payment`).
- An expense voucher is an ordinary `expenses` row plus a `vouchers` row with `ref_table = 'expenses'` (the document:
  number, payee); its money effect is counted once, from the expense.
- `src/features/accounting/` — `repo.js` (books cached until any data change), `hub.js` (`/accounting`: net worth, where
  the money is, three big actions; «أدوات المحاسب» is a per-device switch), `boxes.js`, `vouchers.js`, `cheques.js`,
  `books.js` (trial balance, chart + ledger, journal with manual entries, statements; PDF/Excel through
  `exportSections` in `features/reports/reports.js`).
- The cash screen adds voucher, transfer and cashed-cheque flows to the expected drawer (`drawerExtras`).
- Feature flag `accounting` (on for every shop type; off hides the tile and the sidebar item). Books need `reports` +
  `see_profit`; boxes, vouchers and cheques need `cash`.
- **Run `supabase/setup.sql` after releasing 1.9.0.** Until then vouchers and cheques wait in the outbox (missing table →
  `schemaGap`), while the statement entries they wrote sync normally.

## Purchase returns, direct sale, tax and cost centres (1.10.0)

- **Purchase returns** — `buildPurchaseReturn` / `purchaseReturnable` in `domain/inventory.js`, `returnPurchase` in the
  inventory repo, screen `features/inventory/purchase-return.js` (`/inventory/purchase-return`, also a button on every
  purchase receipt). Invoice type `purchase_return` (`A-Q0001`), movements `purchase_return` from where the goods entered
  (shop or warehouse), limited to what was bought and is still in stock. Refund `credit` writes a supplier entry of type
  `return`; `cash` writes an incoming cash payment and leaves the statement alone; `transfer` sends the money back to the
  card or account the purchase was paid from.
- **Paying for a purchase** — `paid` is `cash`, `credit` or `transfer` (card, bank, wallet or box: never touches the drawer).
  «فيزا» is always offered (`withCard` in `domain/features.js`). The method is created on its first use with an id derived
  from the shop id, inactive, so it does not appear on the sale screen until the owner turns it on. «طريقة أخرى» does the
  same with a name the owner types (`isPayOnly`: inactive with `PAY_ONLY_SORT`, unlike a method the owner switched off).
- **Duplicate people** — `domain/same.js` finds a customer or supplier with the same name or phone; `features/customers/same.js`
  asks before a second one is saved. It never blocks: two people can share a name.
- **Direct sale** — feature `directSale` (off by default): a «نقدًا» button on the sale screen checks out in cash for the
  exact total with no pay sheet and no receipt sheet (F5 on desktop); a «آخر بيع» line reopens the receipt. Edits,
  exchanges and zero totals still go through the pay sheet. Device preference `openSale` opens the app on `/sale`.
- **Tax (VAT)** — `domain/tax.js`; shop setting `settings.tax = { enabled, rate (bp), inclusive, number, name }`,
  screen `/settings/tax`. `cartTotals(lines, discount, fees, tax)` returns `tax`; inclusive tax is part of the total,
  exclusive tax is added on top; `invoices.tax` (migration `0011`) stores it. Returns give back the proportional share.
  Purchases: `purchaseTax` — «prices include tax» converts unit costs to net, so stock enters at cost before tax and
  `invoice.total` stays what the supplier is owed. Tax is never profit: reports, today's summary and the sale screen
  subtract it. Books: one liability account `vat` (credited by sales, debited by purchases and by a payment voucher with
  contra `vat`); `taxReport` and `/accounting/tax`.
- **Cost centres** — `domain/centers.js`; `settings.costCenters = [{ id, name, categories, active }]`. A category belongs
  to one centre: its sales (after invoice discount and inclusive tax) and cost of goods go to that centre. Expenses and
  vouchers carry `cost_center` (migration `0011`). transfer fees go to «بلا مركز» and damaged goods to their category's centre, so `centerReport` rows add up to the
  profit report's net profit plus voucher income and expenses (`/accounting/centers`). The picker only appears once a centre exists.
- **Device clock** — records carry the device's own time, so a PC with a wrong time zone shifts its sales into another day on
  every other device. `domain/clock.js` compares the device with the `Date` header of each server reply (`app.clockSkew`), and a
  healthy device spots invoices from the future; both show a home banner with the steps to fix it. Stored times are never rewritten.
- **Sync** — a column an older server does not know is still stripped on upload, but rows that carried a value in it
  are remembered (`meta stripped:<table>`) and re-sent with a fresh `updated_at` as soon as the server accepts full rows
  (LWW tables). On pull, a row from an older server no longer wipes local values of columns it does not return.
- **Run `supabase/setup.sql` after releasing 1.10.0** (`0011_tax_cost_centers.sql`).

## Fiscal-year closing (إقفال السنة المالية) (1.24.0)

The books stay derived (`buildJournal`); a closing is only a date kept in shop settings
(`settings.closings: [{ id, date, closed_at, by, snap }]`, synced with the shop row — no migration).

- `src/domain/closing.js` — pure: `shopClosings`, `lockOf` (latest closing → `{ day, end }`), `touchesLocked`
  (does this write touch a closed period?), `closingFigures`, `closingDrift`, `auditSections` (the auditor copy).
- **Closing entries** are generated in `buildJournal` from `data.closings` (kind `closing`, ids `close:<id>:1|2`,
  dated the last millisecond of the closing day): every income/expense balance and the owner current account
  (`owner`) move to `capital`. `incomeStatement` ignores them; `trialBalance(…, { closing: false })` gives the
  pre-closing balances of a period (entries before `from` always count as opening).
- **The lock** lives in the single write layer (`core/store.js`, `lock` dep): a new row dated before the lock, or an
  edit of an old row that changes what the books show (amount, status, deleted…), throws `lockedError` — its
  `errors` proxy returns the message for any field, and `main.js` toasts it for handlers that do not catch.
  Rows applied by sync bypass the store; `snap` (pre-closing balances at closing time) lets the screen report such
  drift (`closingDrift`) and the owner accept it.
- `src/features/accounting/closing.js` — `/accounting/closing`: preview, close, auditor copy (PDF/Excel), reopen
  (latest only, owner only).

## Orders book (دفتر الطلبيات) (1.23.0)

For shops that take an order now and hand it over later (print shops, tailors, repairs). Feature flag `orders`
(`domain/features.js`; on by default for every shop type except grocery and pharmacy).

- `src/domain/orders.js` — pure: cleaning and validation, due dates, tabs/search, home alerts, the customer card
  (`orderDoc`, same model as a receipt: screen, image, print), WhatsApp texts, and the order → cart mapping.
- `src/features/orders/repo.js` — table `orders` (`cashier_orders`, lww, migration `0014`), numbers `A-D0007`.
- `src/features/orders/orders.js` — list (`/orders`), new/edit form, order sheet, customer card.
- **Money.** An order is not a sale. A deposit is a receipt voucher whose contra is the fixed liability account
  `deposits` (2401 «عربون الطلبيات»); `orders.deposits` only references those vouchers, and what is paid is always
  computed from the live ones (`orderPaid`) — voiding a voucher on the vouchers screen lowers it by itself.
- **Delivery** is an ordinary sale invoice: «سلّمها» opens `/sale?order=<id>` with one custom line at the agreed price;
  the pay sheet gets the deposit as `prior` (the invoice-edit mechanism: re-recorded by its own method, the customer
  pays the rest). Inside the checkout transaction (`sales.checkout({ inTx })` → `orders.settle`) a payment voucher takes
  the deposit out of `deposits` and the order is closed on the invoice — both or nothing. So the drawer and the books
  are right on both days, and revenue/profit land on the delivery day.
- **Cancelling** with a deposit: refund (payment voucher from the account it entered) or keep (journal voucher
  `deposits` → `other_income`).

## Wholesale price, credit limit, debt aging (1.25.0)

- **Wholesale price** — feature flag `wholesale` (on by default for grocery and «other»). `products.wholesale_price`
  and `product_units.wholesale_price` (nullable, migration `0015`). `src/domain/wholesale.js` is pure: a pack without
  its own wholesale price uses the piece price × factor. `makeLine(..., { tier })` gives each cart line both prices
  (`prices: { retail, wholesale }`) so the sale screen switches a whole invoice with `repriceLines` without reading
  products again; a line whose price was typed (`:custom`) and scale-label lines never change. Offers skip wholesale
  lines. Wholesale customers are `shop.settings.wholesaleCustomers[id] = true`; choosing one makes the invoice wholesale.
- **Credit limit** — `customers.credit_limit` (already on the server; null = no limit, 0 = no credit). `creditCheck` in
  `domain/ledger.js`; `src/features/customers/limit.js` `creditGate` runs before a credit sale and a manual debt. Going
  over needs the permission `over_limit` (manager role) or that person's PIN, and is written to `audit_log`
  (`credit_over_limit`).
- **Debt aging** — `/customers/aging` (`src/features/customers/aging.js`). `agingOf` settles payments, returns and
  discounts against the oldest debts first (FIFO); what is left is bucketed 0–30 / 31–60 / 61–90 / 90+ days.
  Export (PDF/Excel) through `agingSections`.

## Quotes and installment plans (1.26.0)

- **Quotes** — feature flag `quotes` (on by default for fabrics, accessories and «other»). Table `quotes`
  (migration `0016`), number type `E`. `src/domain/quotes.js` is pure: state (open / expired / accepted /
  cancelled; valid through its last day), actions per state, filters, the card and WhatsApp text. A quote is built
  in the sale screen and saved with «احفظها عرض سعر»; it moves no stock and no money. Converting loads it into the
  sale cart (`/sale?quote=<id>`, `&fresh=1` for today's prices): quoted prices become `:custom` lines so offers and
  wholesale repricing leave them alone. Checkout marks it accepted inside the sale's own transaction
  (`inTx` → `app.quotes.accept`), so the invoice and the quote change together or not at all.
- **Installment plans** — feature flag `installments` (on by default for clothing, accessories and «other»). Table
  `installment_plans` (number type `K`) and `customer_entries.plan_id`. A plan is a schedule over the customer's
  existing debt, not a new debt: `buildSchedule` splits the total into whole-unit equal parts (the last takes the
  rest) monthly or weekly; month steps clamp to the month's end. A payment taken «عن التقسيط» carries `plan_id`;
  voids copy it so the reverse entry undoes it. `plansPaid` counts each plan's own payments and caps active plans'
  remaining at the customer's real balance (oldest plan first), so general payments and returns never leave a plan
  owing more than the customer owes. Cancelling a plan keeps the debt.
- Screens: `/quotes` (`src/features/quotes/quotes.js`), `/installments` (`src/features/installments/installments.js`),
  the receipt's «قسّط المبلغ الآجل», the customer page's plans section and the payment sheet's plan chips.

## Cash and app balance (1.58.0)

- `/liquidity` (`src/features/liquidity/liquidity.js`), owner only. Cash and banking-app money are not worth the same: converting
  one into the other costs a commission. The owner writes the rate and counts both once; settings live in
  `shops.settings.liquidity` (`{ on, side, bp, at, app: { amount, at }, cash: { amount, at }, accepts: { [supplierId]: 'app' | 'cash' } }`),
  so no migration is needed. `side` is the money that loses value when converted, so both directions work.
- All maths is pure in `src/domain/liquidity.js`: `moneyFlows` (what moved after the count; the fuzz test keeps it equal to the
  books' cash and app accounts), `coverage` (dated suppliers, own cheques and salaries against what is in hand; whoever takes
  either is paid with the cheaper money first), `realProfit` (net profit minus the commission on what is left of the period's
  cheaper money) and `thinMargins`. `src/core/liquidity.js` reads and saves; the agenda shows a shortage a week ahead.
- A conversion is saved by `accounting.saveConversion`: a transfer voucher plus an expense «عمولة تحويل».
- Cash the owner keeps outside the drawer («كاش عندي») is the owner's account in the books. Vouchers that touch it carry a
  marker line `{ account: 'pocket', debit, credit }` that only `moneyFlows` reads. A supplier payment from it is a normal cash
  payment plus a receipt voucher with an id derived from the payment, so the drawer stays as counted and a void reverses both.
- The page, its reminder and the reports row are owner-only; nothing reaches receipts or the customer display, and no price changes.
  The vouchers and the commission expense of a conversion are ordinary records, visible to whoever has the cash permission.

## Several shops and sales reps (1.61.0)

- **One database per shop on the device.** The first shop keeps the database name `daftara-cashier`; every other shop gets
  `daftara-cashier-<suffix>` with its own session, outbox and counters, so two shops can never mix. The list and the open one are in
  localStorage `cashier-shops` (`core/shop-key.js`), rebuilt from the databases themselves if it is lost. Switching writes the active
  name and reloads the page. Anything kept in localStorage per shop goes through `shopKey()`.
- `core/shops.js` opens another shop in the background as a "side" app (no screens): to create it, log in to it, push what is still in
  its outbox, or read its numbers. A new branch copies goods with ids derived from the new shop id (`copyPlan` in `domain/shops.js`),
  never quantities, people or money.
- **Group on the server** (migration `0030`): `cashier_group_*`. The first shop is the root. Only the root's account password opens the
  group, once per device session; a branch's own password opens that branch alone. Joining and entering use short one-time tokens.
  `cashier_group_summary` must mean the same as `shopNumbers` in `domain/shops.js`, which is used offline and on servers without `0030`.
- A branch without its own account is not asked to create one (`meta group:root`), and can be left: it is reached again from the root.
- Subscriptions are unchanged: each shop has its own.
- **Sales rep**: staff role `rep`, and `place` on the member is a warehouse (the car). `ctx.place` puts that warehouse in
  `invoices.branch_id` and in the movements of the sale; returns made by the rep go to the car, and a void always goes back to the
  invoice's own place. `/reps` computes the day from the records (`repDay`); an invoice voided by someone else leaves the rep's cash.

## Financial auditor (1.67.0, experimental)
`/auditor`, owner only, behind the `auditor` feature flag (off for every shop type until the owner turns it on). No new table or column.

- **Rules find, AI explains.** `domain/auditor.js` (`runAudit`) is pure and runs on the device: 19 checks over 90/30/7 days. Every
  check in `tests/auditor.test.mjs` has a case it must find and a look-alike it must stay silent about. Add both with a new check.
- Money has three kinds that are never added together: `lost` (gone), `check` (missed profit, or needs a look) and `stuck` (still
  yours). Texts about an employee say "needs a look", never blame. Findings below `auditFloor` are not shown.
- `features/auditor/repo.js` loads the records and keeps `settings.auditor = { known, fixes }`: what the owner already knows about, and
  the prices corrected here. `fixGains` counts what those corrections earned from real later sales only.
- `glance()` runs once a day after the home page is drawn: a line appears for something new, or once a week. Nothing new, no line.
- **Explanation**: `domain/audit-explain.js` builds the text (employees and suppliers become `EMP_A`/`SUP_A`; customer names and
  transfer senders are left out) and `task: 'audit'` in `site/ai/index.php` answers in a strict JSON shape. `readExplain` drops every
  sentence with a number that is not in that finding, an accusation, a link or an unknown code. It costs one daily question.
- The assistant reads the same results through `get_more_records` kind `auditor` (tools version 5).

## Returns to suppliers, remote approval, partners, gift cards and nearby tills (1.66.0)
None of these adds a table or a column.

- `/inventory/goodsback` ("what can I return?"): the supplier's terms are in `settings.returnTerms[supplierId]`; everything else is
  recomputed from purchase invoices and stock (`domain/goodsback.js`). Stock on hand belongs to the newest purchases (FIFO), and
  "will not sell in time" uses the last 30 days of sales.
- Remote approval (`domain/approvals.js`, `core/approvals.js`): requests and answers travel in `messages` with `kind: 'read'` and a
  JSON body, which older versions ignore. A request is valid for 15 minutes, and the till checks the approver's permission itself.
- `/partners`: `settings.partners`, `settings.partnerPlans` (shares in basis points with the day they start) and one equity account
  per partner. Profit comes from the books; a withdrawal is an ordinary payment voucher against that account.
- `/gifts`: a gift card is a customer row with `source = 'gift'` and its code in `external_ref`. Selling it is a customer payment and
  spending it is a sale from the customer's balance (`notes.bal`), so the books carry it as money owed until it is spent. Such rows
  are left out of `customers.list()`. Coupons are `settings.coupons`; `notes.coupon` on the invoice is the only record of use.
- `/nearby`: two devices of one shop talk directly over the local network, with no server and no ICE servers. The WebRTC offer and
  answer are packed into QR codes (`domain/nearby.js`); Android and Windows supply their own LAN address because the browser may hide
  it behind an mDNS name. `core/nearby.js` holds the connection and `sync/nearby.js` moves rows: everything in the outbox, plus rows
  newer than the peer's last sync. Rows the peer has not uploaded also enter this device's outbox, so whichever gets internet first
  uploads both. The outbox entry keeps `peer`, the version received from the other device, as the base for the next merge.
  `shops` (settings) and images are never exchanged this way.

## Sales without a cost (1.65.0)

A line whose `unit_cost` is 0 means **"we do not know what it cost"**, never "it was free": typed by hand in «يدوي», an
amount without a product, or a product without a cost price. Counting it as 0 made its whole price profit.

- One rule in `src/domain/costing.js`, used by home, reports, the daily report, shop health, cost centres, the books, the shops
  and the assistant: what the owner set (`shop.settings.itemCosts`, by product or by normalised name: `{ c }` unit cost or
  `{ m }` margin in basis points, `m: 10000` = a service) → product card cost (same currency) → otherwise it earns zero and is
  shown apart as `uncosted`. Rows are never rewritten, so setting a cost corrects past sales too. Use `missingCosts()`; do not
  compute profit from `cost_total` alone.
- `/reports/costs` lists them; the hand-written sale has a «كم كلّفك؟» field (blank = unknown, 0 = service).
- Costs that change every day (chicken, meat, vegetables): an entry is dated (`d` = first day of the current value, `h` = earlier
  ones), so a new cost never moves yesterday's profit. `/products/today` writes today's cost and price for many products at once
  (`products.setToday`), and a cart line has the same cost field. `revalueMovements` also resets the average of a product whose
  stock is zero or negative.
- Books: accounts `unrecorded` (3301) and `uncosted` (5105). A year closed before this rule (its snapshot has no `unrecorded`)
  keeps its figures.
- Migration `0034_uncosted_sales.sql` applies the same rule to `cashier_group_summary` — **run `supabase/setup.sql` after
  releasing 1.65.0**. Until then the app replaces the profit of the shops that are on the device with its own figure.

## One invoice, two books (1.62.0)

- A sale invoice is sent to the customer's own book: `cashier_share_send` stores a **document** of what the printed invoice shows
  (`shareDoc` in `domain/shared.js`: never cost or profit) under a 12-character code. Whoever holds the code can read it
  (`receive.html?c=<code>`, copied into the web build like `shop.html`) and confirm once what arrived. The customer's balance is
  removed from that public answer; only the shop that took the invoice gets it.
- A shop with the app takes the code (`/shared`), reviews the goods in the same sheet as a photographed invoice
  (`reviewInvoice({ shared })`; matched by barcode, then by earlier choices, then by name) and saves an ordinary purchase with
  `notes.shared = <code>`. That note, not a flag, says that the invoice was entered, so voiding the purchase lets it be entered
  again. A pack the shop does not have is kept on the line itself (`factor` without `unit_id`).
- Received quantities go back per line of the document (`receivedLines`, `answerDiffs`) and wait on the device
  (`meta shared:answers`) until there is internet. The merchant sees the difference and opens a return with it filled in.
- Taking an invoice links the shop to that customer (`cashier_shop_partners`): the merchant's app then sends new invoices by
  itself after a sync, and cancels the ones that were voided. Either side can stop it (`cashier_share_stop`).
- Documents and answers come from another shop: always pass them through `cleanDoc` and `cleanAnswer`.
- Migration `0031_shared_invoices.sql`. Without it the server answers 404 and the app says that the feature needs a server update.

## Orders to suppliers and faster reports (1.60.0)

- **Supplier order**: table `cashier_supplier_orders` (migration `0029`), numbered `A-B0001`, with its items as JSON. It is not a
  purchase: no stock and no debt until goods arrive. A purchase invoice points at it with `notes.supply`, and what arrived is
  always recomputed from the live purchase invoices (`supplyProgress` in `domain/supply.js`), so voiding or editing a purchase
  corrects the order by itself. Its own status is only `open`, `closed` (the rest will not come) or `cancelled`.
- `/inventory/purchase?order=<id>` starts with what is still missing (`&scan=1` starts empty). `compareArrival` lists what is
  missing, short, over or never ordered before the purchase is saved.
- **Reads on big shops**: `rowsBy(db, table, index, keys)` in `core/db.js` replaces Dexie's `anyOf`, which walks a cursor row by
  row. Use it whenever rows are wanted for many ids. The daily report and shop health read one period and cut it up with
  `sliceData`; the books read only opening, count and damage movements (index `movements.type`, local database version 12).
  Measured with 60,000 invoices on a CPU slowed four times: daily report 10.2 s to 2.4 s, reports 2.9 s to 0.5 s,
  shop health 6.9 s to 3.3 s, accounting 7.2 s to 4.9 s.

## Due dates, customer prices and removed cart items (1.59.0)

- **Due date** of a credit invoice lives in `cashier_invoices.notes.due` (`YYYY-MM-DD`), so no server change.
  The usual term is `settings.customerTerms = { all, [customerId] }` in days (0 = none for this customer).
  `domain/terms.js` settles the ledger oldest debt first (`unpaidEntries` in `domain/ledger.js`), so a partly paid
  invoice is late only by what is left. An invoice turned into an installment plan follows the plan's dates instead.
  Shown on `/customers/dues`, the customer page, home (`domain/agenda.js` `credits`) and the pay sheet.
- **Customer prices**: table `cashier_customer_prices` (migration `0028`), one row per customer, product and unit, with an
  id derived from the three so two devices write the same row. `domain/custprices.js` puts the price in
  `line.prices.special`; `repriceLines` prefers special, then wholesale, then retail. A price typed by hand in the cart
  (`:custom` key) is never touched. A carton without its own special price uses pieces × factor only when that is cheaper.
- **Quantity price** is the offer type `volume` (`{ qty, price, unit }`): it is the only offer that also reaches wholesale
  and special-price lines, and only when it is cheaper.
- **Removed before payment** (`domain/removed.js`): the cart remembers the highest quantity each item reached (`cart.seen`);
  what is missing at checkout is written once to `audit_log` as `cart_removed` with the invoice, or on its own when the
  whole cart was emptied. Undo and re-adding cancel out. Shown in the trail with a total per person.

## Loyalty points, staff commission and sales targets (1.28.0)

- **Sizes and colours** — feature flag `variants` (on by default for clothing). `src/domain/variants.js`: a *model* is a product row
  with `parent_id = null` and `variant = { sizes, colors }`; it never holds stock. Each size/colour is an ordinary product
  (`parent_id` = model, `variant = { size, color }`, own barcode, price, movements), so sales, purchases and accounting need
  nothing special. `products.list()` returns what can be sold (no models); `{ families: true }` folds sizes under their model
  (`kids`, summed `qty`), `{ models: true }` returns both flat. `saveModel()` writes the model and its sizes in one transaction;
  turning a stocked product into a model moves its stock with `ref_type = 'link'` (no journal entry). Price and category
  changes on a model reach sizes still at the old value (`followModel`). Any screen that receives a product must handle a
  model with `pickVariant()` (`features/products/variants.js`); `pickProduct()` already does. Raff and the WhatsApp catalog
  publish the model once with the stock of its sizes (server side: `0027_catalog_variants.sql`).
- **Expiry dates by batch** — feature flag `expiry`. `movements.expiry_date` is written on purchases (from `line.expiry`, kept in
  `invoices.notes.expiry` as `{ position: date }`), their returns and voids, damage of a chosen batch and transfers. What is left of
  each date is replayed from the movements (`src/domain/lots.js` `foldLots`: nearest date first, expired goods last for sales and
  first for damage), so all tills agree without a new table. `redate()` moves a quantity between dates with a
  `transfer_out`/`transfer_in` pair, `ref_type = 'expiry'`: no effect on stock or books. `products.expiry_date` is the date
  of goods that have none of their own. Screens: `features/inventory/expiry.js`, tab `/inventory?tab=expiring`.
- **Serial numbers (IMEI)** — feature flag `serials` (on by default for phone shops), then per product
  (`products.track_serial`, `warranty_months`). Append-only table `serial_entries` (migration `0026`): `opening`, `purchase`,
  `sale`, `sale_return`, `sale_void`, `purchase_return`, `purchase_void`, `damage`, `remove`, `info`. A unit's state is replayed
  from its rows (`src/domain/serials.js` `foldUnit`), so two tills selling the same phone offline keep both sales and
  `conflict` is set; there is deliberately no unique constraint. `features/serials/repo.js` writes inside the sale, return
  and purchase transactions (`onSale` refuses a unit that is not in the shop). The numbers are also copied to
  `invoices.notes.serials` (`{ position: [{ n, n2?, w? }] }`): printed, searched, and used by `find()` when the rows have not
  arrived. A serial line sells at the unit's own cost, the stock average is left alone, and accounting's
  stock-difference matching absorbs the gap. Numbers never change the quantity. Not tracked: which warehouse a unit is in;
  a quote does not keep the number. Screens: `/serials`, sheets in `features/serials/ui.js`.
- **Loyalty points** — feature flag `loyalty` (on by default for grocery, clothing, pharmacy and «other»; the
  programme itself starts when the owner turns it on). Rules in `shop.settings.loyalty`
  `{ on, spend, per, worth, min }`: every `spend` (minor units) earns a point, every `per` points are worth `worth` off.
  Movements are the append-only table `loyalty_entries` (migration `0017`): `earn`, `redeem` (amount = discount
  value), `unearn`, `restore`, `adjust`; a balance is their sum. `src/domain/loyalty.js` is pure. Redeeming turns
  into one amount discount on top of the invoice discount (`redeemPlan`), so invoices, tax and reports need nothing
  new. `features/loyalty/repo.js` writes inside the sale transaction (`createSaleRepo({ loyalty })`): `onSale`
  (redeem then earn; not enough points rejects the whole sale), `onVoid` (also on edit, which voids then re-sells)
  and `onReturn` (proportional to what came back, partial returns round to the shop's side;
  the return that completes the invoice reverses everything). Points print on the receipt (`receiptModel({ loyalty })`).
- **Commission and sales target** — fields on the payroll employee (`settings.payroll.employees[]`): `commission`
  (basis points), `target`, `bonus`. Pure `src/domain/commission.js`: a staff member's sales are the sale invoices
  they created (`created_by` = their `staffId`) minus returns of those invoices, whoever took the return. Paying
  commission is an expense in category `commission` with `employee_id` and `period`. The employee sees their own
  card on home (`payroll.mine()`).

## Evening summary, notifications, store health and Ask Daftara (1.29.0)

- **Agenda** — pure `src/domain/agenda.js` (`agendaFor`) merges what is due into one list: installments, orders,
  cheques, salaries, supplier dues, stock running out, out of stock, expiring. `src/core/agenda.js` gathers the
  permission-filtered sources. Home alerts, the daily report's «غدًا ينتظرك» card/PDF and notifications all use it.
- **Evening text** — `eveningText()` in `src/domain/daily.js` builds the WhatsApp summary («ملخص نصي»).
- **Notifications** — `@capacitor/local-notifications` (pinned). `src/core/notify.js` schedules 7 days ahead
  (ids 41000–42099, inexact, `allowWhileIdle`; `SCHEDULE_EXACT_ALARM` is removed from the manifest) and
  reschedules on open, on hide and after data changes. Plan in `notificationPlan()`; settings in meta `notify`.
  Web/desktop: a once-a-day morning toast instead.
- **Store health** — pure `src/domain/health.js` (month-to-date comparison, weekday/hour rhythm, lapsed regulars,
  margins, tips); page `/reports/health`.
- **Ask Daftara** — `/ask`. Pure, offline Arabic intent matcher `src/domain/ask.js` (`understand`, `findByName`,
  `parsePeriod`); `src/features/ask/answer.js` answers from local data with the same permission checks as the
  screens. Used offline, when the smart assistant is off, or when it fails.

## Smart Ask Daftara (1.30.0)

- **Proxy** — `site/ai/index.php` (deployed to `makeflow.tech/apps/cashier/ai/`) holds the Azure key and the
  server-side instructions and tool list, and calls the Azure AI Foundry Responses API (`/openai/v1/responses`).
  `config.php` is written by CI from the `AZURE_AI_KEY` secret and is never committed; without the secret the proxy
  reports `on:false` and the app answers locally. Daily per-device limits (trial 150, licensed 400 — licence code
  verified with the Ed25519 public key), plus per-IP and global caps, counted in `ai/data/`.
- **Routing** — the fast model (`gpt-6-luna`) runs first; `startTier()` sends long/number-heavy/Latin questions
  straight to the smart model (`gpt-6.1-terra`). `escalateReason()` restarts on smart when the fast model calls
  `escalate`, sends bad arguments, finds nothing, errors twice or needs too many rounds.
- **Tools run on the device** — `src/features/ask/tools.js` answers read tools from local data with the screens'
  permission checks; `draft_*` tools only build drafts. `src/features/ask/drafts.js` shows each draft as a card;
  nothing is saved until «تأكيد». Sales and purchases open prefilled in their screens instead. No delete/void tool.
- Pure helpers in `src/domain/assistant.js` (tests in `tests/assistant.test.mjs`).

## Smart assistant plans (1.31.0)

- Plans: `monthly` 30, `yearly` 300, `monthly_ai` 50, `yearly_ai` 500, and `ai` — adding the assistant to a running
  subscription until its end, 20 ₪ per month left (or part of one), capped at 200 (`aiUpgradePrice`; the server
  computes the real price in `cashier_pay_begin`, daftara `supabase/pay.sql`).
- Codes carry the plan letter `m` / `y`, or `ma` / `ya` with the assistant (`verifyCode` → `ai: true`; older app
  versions read them as plain codes). `core/license.js` keeps the latest assistant code apart (`license:ai`) so a
  plain renewal does not drop it early; `aiCode` is what the app sends to the proxy.
- The proxy (`site/ai/`) counts **questions** (`q` id per question, a cap of calls per question), not calls:
  10 a day without the assistant (`limits.free`), 200 with it (`limits.ai`). Every answer returns `quota`.
- Google Play builds sell the plain plans only.
- Voice (1.31.1): `src/core/voice.js` — Android `SpeechPlugin.java` (system `RECOGNIZE_SPEECH` dialog, no mic
  permission of our own), Web Speech in browsers, none on desktop. Home shows the assistant card first («تكلّم» / «اكتب»).
- **Assistant v2 (1.32.0):** the app sends `v: 2` (`TOOLS_VERSION` in `domain/assistant.js`); the proxy offers the
  v2 instructions and tool list only then, so older apps keep the v1 set. Tools live in `features/ask/tools.js`
  + `tools-extra.js` (a test keeps the proxy list and the app list identical); every write is a draft card the user
  confirms (`drafts.js`), by button or by the word «أكّد». New ledger operation: customer credit payout
  (`customers.payOut` — an out payment + a positive adjustment entry noted «صرف رصيد»).
  Admin-enabled assistant without a signed code (1.32.1): the app also sends its shop id and Supabase access
  token; the proxy calls `cashier_license_checkin(shop, '')` with that token (membership is checked there) and
  treats `ai_until > now` as unlimited, cached 10 minutes (`data/shops.json`). Config: `supabase_url`, `supabase_anon`.
  Voice: in-app `SpeechRecognizer` with partial results (`RECORD_AUDIO`), falling back to the system dialog.
- **Admin switch (1.31.2):** `cashier_licenses.ai_until` (migration 0018). The MakeFlow panel calls
  `cashier_admin_ai(shop, monthly_ai | yearly_ai | ai | off, amount, note)`; `cashier_license_checkin`
  then returns `ai_code`, a `ma`/`ya` code signed for the calling device, and the app's `gate()` keeps it
  as the assistant code only (the subscription code is untouched). `cashier_admin_issue` (daftara
  `supabase/admin.sql`) also takes `monthly_ai` / `yearly_ai`.
- **Daily package (1.63.0):** `cashier_admin_ai_daily(shop, daily, until)` (migration 0032) gives any shop, trial
  included, its own number of questions a day: 11–200, `0` = no limit (200 per device, as subscribers), `null` =
  remove; `until` is optional. The trial or subscription is untouched and no payment is recorded. `checkin` returns
  the package in force as `ai_daily`; the proxy counts it per shop (`s:<shop>`), and each device keeps its 10 free
  questions besides. The proxy caches «nothing» for 2 minutes only, so a new package works almost at once, also in
  older app versions. **Run `supabase/setup.sql` after releasing 1.63.0.**
- **Empty trial shops (1.33.0):** a shop created on this device (`settings.createdOnDevice`) is not sent to
  the server until it is used: the first sale invoice or 3 products (`worthUploading` in `sync/engine.js`;
  status `local`). Account, subscription, WhatsApp catalog and «زامن الآن» call `sync.run({ force: true })`
  and upload it at once; `p_trial_days` passes only the trial left on the device. Migration 0019: `checkin`
  keeps the device key's last shop and marks the shop it left `cashier_licenses.replaced_by` when that one is
  empty (`cashier_shop_empty`: no account, sale, payment or paid plan, one member); `cashier_admin_data`
  adds `sales`, `products`, `replaced_by`. The panel lists those under «فارغة»; nothing is deleted.

## Starter packs, transfer notices, reading pictures, edit log and drawers per cashier (1.47.0)

- **Starter packs** — ready-made items by kind of shop (`src/domain/starter.js`): names, categories and units only,
  never prices or barcodes. The owner picks items; one left without a price is asked for at its first sale.
- **Transfers** — `/transfers` (`src/features/transfers/`): the notice's reference is checked against every earlier one
  before the sale is accepted (accepting a reused one is written to `audit_log`), and a bank or wallet statement is
  matched to the shop's transfers.
- **Reading pictures** — a purchase invoice, a transfer notice or a statement, on paper or a phone screen, is read
  through the `site/ai/` proxy and always shown for review before anything is saved. `scripts/ai-read-check.mjs` checks
  it with the real model on invented pictures (CI job `ai-read`, does not block a release).
- **Edit log** — `/trail`, owner only. `createStore({ trail })` compares every `put` with the stored row and appends one
  `audit_log` row per changed record inside the same transaction, so a failed save leaves none. `src/domain/trail.js`
  (pure) lists the watched tables and fields, folds more than 20 edits of one save into a `bulk_edit` row, never records
  a PIN, its hash or any setting that is not in `SETTINGS`, and turns the log plus price history, movements, voids and
  drawer closings into the lines shown.
- **A drawer per cashier** — `shop.settings.cashierDrawers`, switched in `/settings/staff` only while no drawer is open.
  A session's owner is `expected.user` (no new column); a shared session has none. `splitDrawers` / `drawerFinder`
  (`src/domain/cash.js`) give each cash flow to the drawer of whoever recorded it (`created_by`), and both the cash screen
  and the accounting books use them, so their totals agree (`tests/books-fuzz.test.mjs`). `app.can('drawer')` opens
  `/cash`: with the `cash` permission all drawers and their total, otherwise one's own drawer, counted blind (no expected
  amount, no difference). An older version treats a cashier's session as the shop's drawer: update every device first.

## Windows (desktop) and releases

- `desktop/` — Electron wrapper (same `www`, flavor `desktop`): pages served from `app://cashier` (ES modules,
  stable IndexedDB origin), device key from Windows MachineGuid, no camera — a USB barcode reader types the code
  (`src/ui/keyscan.js` catches it anywhere on the sale and purchase screens). Electron fuses: ASAR integrity
  validation, load only from ASAR, no Node mode, no devtools in the installed app.
  Local: `cd desktop && npm ci && npm start`; CI builds `daftara-cashier-setup.exe` on Windows and runs
  `desktop/test/smoke.mjs` against the real app.
- Customer release = a commit whose message starts with `Release v1.2.3` (or a `v1.2.3` tag): CI builds
  everything, creates the tag and publishes a normal GitHub Release (so
  `releases/latest/download/…` points to it) and uploads `site/` to `https://makeflow.tech/apps/cashier/`
  (download page; the `.apk`/`.exe` links redirect to the latest release) with the code page at
  `/apps/cashier/admin/`. Needs the `FTP_SERVER`, `FTP_USERNAME`, `FTP_PASSWORD` secrets (same Hostinger
  account as Daftara; only the `cashier/` folder is written).

## Data rules (non-negotiable)

- **Money** is an integer in the smallest unit (agorot for ₪). **Quantities** are integers ×1000.
  No floating point anywhere in a calculation.
- **Stock is never a stored number.** Every change is an `inventory_movements` row
  (sale, purchase, return, adjustment, damage…); stock is their sum. The local `stock` table is a
  cache rebuilt from movements.
- Every record has a client-generated UUID and a `shop_id`. Deleting = `deleted: true`.
- Movements, payments, invoice lines, customer/supplier entries and price history are **append-only**.
  Products, customers, settings… are **last-write-wins** by `updated_at`.
- Everything goes through `store.write(...)`: one transaction writes the rows, queues them in
  `outbox` and updates the stock cache.

## Sync

The device database is the source of truth for the UI; the app never waits for the network.
`src/sync/engine.js` pushes the outbox (oldest first, parents before children, bad rows isolated)
and pulls only the tables whose `cashier_shop_heads` counter moved — one small request when nothing
changed. The server stamps every write with `server_seq` under a per-shop lock, so a pull can never
miss a row, and rejects edits older than what it has.

Auth: the device signs in **anonymously** the first time it is online (no form to fill). The owner can then
protect the shop with a **phone number + password** («حسابي», `0004_accounts.sql`, no SMS): bcrypt hash on the
server, lockout after 5 wrong tries (30 s doubling), and on a new device «عندي حساب» makes that device a member
of the shop and pulls everything (`src/core/account.js`). Forgotten password: the app shows a request code
derived from the current hash; MakeFlow signs `cashier-reset-v1|phone|request` with the license key on the
codes page; the code works once.

The account is asked for only once there is work worth protecting (`accountStage` in `domain/account.js`): free
exploring below 3 sales however old the install is, a one-time nudge from 3 sales, required at 20 sales or at 3 sales
once the shop is 3 days old. Separately, a shop that is 5 days old and still has no password gets a home-screen sheet
«أمّن حسابك بكلمة سر» at most once a day (`passwordReminderDue`, owner only) whose button opens «حسابي» with the
cursor in the password field (`/account?secure=1`). The required screen offers both "create" and "I have an account". Logging in on a device
that already holds a (trial) shop replaces it with the account's shop: the device is snapshotted in memory, cleared
(`clearShopData` keeps session, licence state and printer), the shop is pulled, and the snapshot is
restored if the pull fails (`core/backup.js`). The device gets a **new device id** for the account's shop: the server
already knows the old id as a device of the trial shop and `cashier_devices.id` is a primary key, so registering it in a
second shop failed with 23505. The licence key stays the one derived from the old id (meta `deviceKey`), so the trial and
a web activation code still match. A 23505 is reported as "phone taken" only when it comes from `cashier_account_set`.

**Phone confirmation and password reset by SMS** (`0024_phone_otp.sql`, 1.49.0): the server makes a 6-digit code and sends
it itself through TweetSMS with the Postgres `http` extension; the key is entered once in the admin panel, and neither the
app nor this repository ever holds it. Codes last 10 minutes and 5 tries, one a minute and 5 a day per phone, with a daily
cap over all phones. `cashier_account_get` returns `verified` and `otp` (can we send to this phone now?); only when `otp` is
true does the app show «أكّد رقم جوالك» (banner, and a sheet once a day), so nothing changes before the key is set.
Reset by code needs a confirmed phone; everyone else keeps the WhatsApp code. Palestinian mobiles only (970/972 5x).

**Logging out** («حسابي» → `account.logout()`): needs internet and an account; syncs first, says how many records are
still unsent, leaves the membership (`cashier_account_logout`, optional on an older server), then `wipeForLogout` clears
the shop and the session from the device. The licence key, install date and printer stay (the trial does not restart), and
the device takes a new id, hence a new invoice letter at the next login, so numbers never repeat.

### Server setup (once)

1. Supabase Studio → SQL Editor → paste `supabase/setup.sql` (all migrations in one file, built by
   `node scripts/build-setup-sql.mjs`) → Run. Safe to re-run after every update.
   (1.1.0 adds `0006_shop_catalog.sql`: the WhatsApp catalog link shows "not available" until this is run.)
   (1.4.0 adds `0007_expenses_chat_warehouses.sql`: chat, announcements, salary links and voucher numbers sync only after this is run.)
   (1.9.0 adds `0010_accounting.sql`: vouchers and cheques sync only after this is run.)
   (1.10.0 adds `0011_tax_cost_centers.sql`: invoice tax and cost centres reach the server only after this is run; the app re-sends them by itself.)
   (1.22.0 adds `0013_invoice_contact.sql`: the delivery phone and address on a sale invoice reach the server only after this is run; the app re-sends them by itself.)
   (1.23.0 adds `0014_orders.sql`: the orders book syncs only after this is run; until then orders wait in the outbox.)
   (1.25.0 adds `0015_wholesale_price.sql`: wholesale prices reach the server only after this is run; the app re-sends them by itself.)
   (1.26.0 adds `0016_quotes_installments.sql`: quotes and installment plans sync only after this is run; until then they wait in the outbox.)
   (1.51.0 adds `0025_invoice_notes.sql`: notes on a sale invoice and its items reach the server only after this is run; the app re-sends them by itself.)
   (1.28.0 adds `0017_loyalty.sql`: loyalty points sync only after this is run; until then they wait in the outbox.)
2. Auth settings: enable **anonymous sign-ins** (`GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED=true`).
3. GitHub → Settings → Secrets and variables → Actions: add `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
   Without them the app builds and works fully on the device, with sync off.

Licenses live in `cashier_licenses` (`is_active`, `plan`, `expires_at`); only MakeFlow edits them.

**MakeFlow admin panel.** `0008_admin_panel.sql` adds the `cashier_admin_*` functions used by the unified panel at
`https://makeflow.tech/apps/admin/` (source: `daftara/admin/`, one page for Daftara and Cashier): list every
shop with its trial/subscription, activate a month or a year (starts after the current trial or subscription, and is
recorded in `cashier_admin_payments`), stop/resume, set dates by hand, and set a temporary password for an owner who
forgot it. `0012_admin_shop_password.sql` adds `cashier_admin_shop_password(shop, phone, password)`: the panel sets a
password for any shop, creating the account (phone + password) of a shop whose owner never protected it — the owner's
device then finds the account by itself on its next open (`cashier_account_get`), and a new device signs in with it.
Each function checks that the caller's Supabase Auth account is listed in `makeflow_admins` (shared with
Daftara's `supabase/admin.sql`); shop devices are `authenticated` too and are refused. Setup: run `supabase/setup.sql`,
create the admin user in Authentication, then
`insert into makeflow_admins (user_id) select id from auth.users where email = '…';`.
Every change is written to `makeflow_admin_log` with the admin who made it (the panel's *العمليات* tab).
`0023_logout_freeze_delete.sql` (**run `supabase/setup.sql` after releasing 1.48.0**): **freeze** is `is_active = false`
(read-only on the shop's devices, no uploads) and now also refuses sign-in (`reason: 'frozen'`, only after the right
password); **delete** is `cashier_admin_delete_shop(shop, name)`, refused unless the shop is frozen and the name matches.
It removes the shop with everything under it; its rows in `cashier_admin_payments` stay (income does not change) and
`cashier_deleted_shops` keeps its name so that its devices are told at check-in (`deleted: true`) and cannot create it again.
The panel also makes DCS/DCR codes (same format as `tools/license-generator.html`, which still works on its own).

## Build, test, release

Every push runs `.github/workflows/android.yml`: unit tests, schema tests on Postgres, the APKs
and AAB, a size report (in the run summary), a smoke test on an Android emulator, and publishes the
APK as the rolling **preview** pre-release:
`https://github.com/makeflow-LLC/Daftara-Cashier/releases/download/preview/daftara-cashier.apk`

Builds are signed with the official key `android/app/release.keystore` (PKCS12, AES-256, alias
`makeflow-cashier`) when the `ANDROID_KEYSTORE_PASSWORD` secret is set; its password exists only in that
secret and with MakeFlow. Without the secret, `android/app/preview.keystore` (testing only) is used.
Always the same key for every release — losing it means no more updates for installed apps.

Local: `npm ci && npm test && bash supabase/tests/run.sh`; try it in a browser with `npm run serve`.
