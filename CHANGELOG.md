# Changelog

All notable changes to the CozyWinters Olliix inventory reconciliation app are documented here, newest first. This is a living document — updated as part of each significant change going forward, not just at release time.

## 2026-12-30 - Chatbot: spending alerts instead of a hard shutoff, spam protection, visitor IP saved (T30)

- **The monthly cap is now a warning.** Reaching it (default $25) emails the alert list once for the month and the bots keep answering. They stop only at a **hard stop**, the cap plus an extra-room amount (default $10, so $35), which sends a second email once. Both amounts and the alert list are changed in Chatbot > Settings ("Change the cap, extra room and alert emails", confirmed by typing MONTHLY CAP like before), and each change is written to the change history. Alert recipients default to Cale and Darren. The emails go out through Resend like the autopilot reports; if Resend is not set up, nothing is sent and chats are unaffected. The "already emailed" marks reset each month. The admin test box obeys the hard stop too.
- **Spam protection** on the public chat route, all before the AI is called (so spam costs nothing): an hourly limit of 60 chats per visitor on top of the per-minute one; a strike for every refused request, and five strikes in ten minutes block that visitor for an hour; and a hidden form field (`sbot_trap_x`, off-screen, skipped by keyboard and screen readers, marked so password managers ignore it) that only a script fills in, which blocks the visitor for an hour at once. Blocked visitors get the same "slow down" message. This is kept in memory, so a server restart clears the blocks. MaxMind country or datacenter blocking was left out on purpose: watch the transcripts first.
- **The visitor's IP address is now saved with each chat** and shown in the admin (Chats list under the location, and in the transcript heading). It is saved once, when the chat starts, and deleted with the chat (90 days live, 14 test). Chats saved before today have none. This reverses the earlier "IP address is never saved" rule, so the privacy policy (Termageddon, T43) needs a line that the IP address is saved with chats to prevent abuse.
- New migration `0026_chat_ip_address.sql` (Postgres and SQLite): one new empty column on `chat_conversations`. Additive only.

## 2026-12-30 - Chatbot: Quinn, header title, greets visitors by name, smaller notice (T30)

- The Alpine Dryers bot is now named **Quinn** (greeting and locked rules). Winnie for CozyWinters is unchanged. A look already saved for a target keeps its saved name until it is edited or reset.
- The chat header's bold title is now its own setting, **Header title** (Appearance > Words and shape): "Alpine Dryers Assistant" and "CozyWinters Assistant" by default. The bot's name appears only in the greeting. A saved look without a header title picks up the store default.
- If a shopper enters their first name, the AI is now told it (as a label only, never as an instruction): its first reply greets and thanks them by name, later replies use it only now and then. This replaces the earlier note that the name was not sent to the AI; the name is still limited to letters, spaces, hyphens, apostrophes and periods, 30 characters.
- The "AI answers can be wrong..." notice under the chat is smaller (9.5px, was 11px).
- The name is no longer typed into the greeting or the locked rules: the **Assistant name** setting now feeds both. The greeting uses a `{name}` token (default greetings already do; a saved greeting that began "Hi! I'm Aspen," or "Hi! I'm Winnie," is converted automatically), and the rules' `{{assistant_name}}` is filled in when the prompt is built. A greeting that names the bot outright (for example "Quinn") still shows what was typed until it is changed to `{name}`.
- No database change.

## 2026-12-24 - Chatbot gets a name per store: Aspen (Alpine Dryers), Winnie (CozyWinters) (T30)

- New defaults under Appearance: **Aspen** for Alpine Dryers and **Winnie** for CozyWinters, each with the tagline "<store> AI assistant" and a greeting that introduces the name and says it is an AI assistant. A look that was already saved for a target keeps its saved values until "Reset to default" is used.
- Alpine's locked behavior rules now start with the bot's name and an AI line: it says plainly that it is Aspen, an AI assistant, if asked who or what it is; never claims to be human, to work in the office or warehouse, or to have a personal history or product experience; uses the name only in a greeting. A test checks the line reaches the prompt.
- CozyWinters has no behavior rules yet (it cannot be switched on), so Winnie's matching AI line must be added when the Cozy rules are written.

## 2026-12-24 - Chatbot: shoppers can optionally give their first name (T30)

- The chat window has a small optional **Your name** box. If a shopper types a first name, it is saved with the chat and shows in the Chats list (above the visitor code) and in the transcript window ("says their name is ..."). It is display only: the browser reports it and nobody checks it, so it is never used to look up orders or accounts.
- The notice under the chat now says "AI answers can be wrong. Chats, and your name if you enter it, are saved N days." (it wraps instead of cutting off). The name is deleted with its chat by the 14 day test / 90 day live purge or the "Delete this chat" button.
- The name is trimmed to 30 characters of letters, spaces, hyphens, apostrophes and periods; markup, digits and symbols are removed. It is not sent to the AI model unless the shopper types it in a message. The name persists across pages with the rest of the chat (this tab only).
- New migration `0025_chat_visitor_name.sql` (Postgres and SQLite): one new empty column on `chat_conversations`. Additive only.
- Decided against reading the customer's name from checkout: both live stores have Miva's page cache on (a checkout URL answered "miss" then "hit"), so printing a customer's name into a template could show it to the next visitor.
- Privacy policy (Termageddon, T43) needs a line that an optional first name can be saved with chats.

## 2026-12-24 - Chatbot Chats list shows the page and where each chat came from (T30)

- The Chats list has two new columns. **Page** is the page the visitor was on (a link to it). **Location** is where the chat came from, shown as region and country, with a short visitor code under it so repeat visitors can be spotted. The chat transcript window shows the full location (city, region, country) and the visitor code too.
- Location is looked up from the visitor's IP address when a chat starts, using MaxMind's free GeoLite2 City file kept on our own server (no outside call per chat). Only country, region and city are saved; the IP address is never saved. Chats saved before this change stay blank because the IP was never kept.
- The lookup is off until `MAXMIND_ACCOUNT_ID` and `MAXMIND_LICENSE_KEY` are added as Railway variables. Without them, or if the download ever fails, chats work exactly as before and Location shows "Unknown". The file refreshes about weekly. Optional `GEOIP_DIR` sets where it is kept, and optional `MAXMIND_EDITION` names the database to download (default `GeoLite2-City`; use `GeoIP2-City` if the account is a paid GeoIP2 one).
- New migration `0024_chat_location.sql` (Postgres and SQLite): three new empty columns on `chat_conversations`. Additive only. New `maxmind` package.
- Country fallback from Cloudflare: all three stores sit behind Cloudflare, which serves a free `/cdn-cgi/trace` page that tells the visitor's browser their own country code. The chat widget reads it (best effort, no key, no template change) and sends it with the chat; the server saves it as the chat's country only when the MaxMind lookup found nothing and it is a real two-letter code. Country only, no region or city, and reported by the browser, so it is approximate.
- Fix found while testing on the preview: behind Railway the server was seeing one of Railway's edge servers (a different one from request to request) instead of the visitor, so the same visitor got different visitor codes and location could not work. The server now uses the visitor address Railway's edge sets in `X-Real-IP` (checked: a fake one sent by a visitor is overwritten), detected automatically when running on Railway. Elsewhere it uses the connection address, and only trusts `X-Forwarded-For` (from the right) when the connection came through an internal proxy. This also makes the per-visitor chat limits track the real visitor instead of a Railway server.
- Privacy policy (Termageddon, T43) needs a line about the approximate location before the bot goes live.

## 2026-12-24 - Chatbot band shows the website by color and logo (T30)

The band at the top of the Chatbot screens was changed so the color says which website you are on, and live versus test is shown another way. Screens only: no server, database or safety-rule changes.

- Color is now the website: Alpine Dryers is orange and CozyWinters is deep red (the same colors each store's chat window uses). Each band shows that store's white logo, and the Website buttons carry a small color chip.
- Live versus test no longer uses color: Live is a solid band with a white LIVE badge, Test is a diagonal-striped band with a black TEST ONLY badge, and the sentence under it stays.
- The Live/Test switch moved out of the band's button group into a "Switch to Live" / "Switch to Test" link on the right of the band, like "Switch connection" on the inventory banner. Switching to Live opens a confirmation window naming the website; switching to Test does not ask. The unsaved-edits warning still applies.
- The "LIVE Miva store" / "Dev Miva store" pill in the left menu is hidden on Chatbot pages, because it only describes the inventory Miva connection.

## 2026-12-23 - Chatbot admin screens made simpler (T30)

The Chatbot screens (Overview, Chats, Bot answers, Appearance, Controls) were reorganized so they are easier to follow. Screens only: no server, database or safety-rule changes, and the four-target protections (red Live band, typed confirmations) are unchanged.

- One header: the red Live / blue Test band now holds the Website and Version switches, replacing the separate switcher row. Tabs renamed (Transcripts to Chats, Answers to Bot answers, Look to Appearance, Settings to Controls) with a one-line description under the active tab. The web addresses did not change.
- Overview leads with a "Needs your attention" list (chat off, nothing published, draft waiting, flagged answers, spend near the cap), each with a link to the fix. "Read the flagged chats" opens Chats already filtered (`?flagged=1`).
- Bot answers: a sticky bar at the bottom with Undo, Save draft and Publish; sections open and close with a one-line summary; clearer section names; import and copy tools moved under "More tools"; version history collapsed; 1-2-3 steps explain edit, try, publish.
- Controls: grouped (on or off, how long chats are kept, monthly cap with a progress bar); change history collapsed.
- Chats: the two filters are now toggle buttons, with clearer empty-state wording.
- Unsaved edits now ask in a window on the page (and on closing the browser tab) instead of the browser's plain pop-up.
- Fixed: the "type MONTHLY CAP" box on the cap dialog could not be typed into (its value was derived from a flag, so each key press cleared it).
- Full web build and 60 server test files pass; the chat screens have no web tests.

## 2026-12-22 - Non-dropship products report (T47)

Cale wants to review the stock status of every Miva product the hub does not manage (not flagged dropship), the way dropship products are reviewed, with no vendor file involved.

- New report on the Miva Catalog page: "Non-dropship report (Excel)" downloads a workbook for the selected snapshot (`GET /api/files/:id/non-dropship-report`, `domain/nonDropshipReport.ts`).
- Non-dropship means a blank Dropship Inventory Mgmt value (Cale to say if other values should count). Tabs: Active, Inactive, Notes. Miva variants are never active, so each variant sits under its parent and follows the parent's Active status; a parent row (shaded) appears only when at least one of its variants is unmanaged; variants with no parent in the pull go on Inactive.
- Columns: product code and name, type, parent code, active, brand, vendor (from the vendor brand lists), GTIN, MPN, built-in stock level (N/A when Miva tracking is off), simple inventory, availability, restock message, price, product page, and a blank "Change needed" column for Cale or Justin.
- New optional snapshot column `PRICE` (Miva's `price`, confirmed present on the live API) so price can be shown; a Miva pull is needed to fill it. Older snapshots show a blank price.
- `csv/writeXlsx.ts` now has `sheetsToXlsx` for multi-tab workbooks (`rowsToXlsx` is a wrapper, output unchanged). Tests added for the multi-tab writer and the report rules; full build and 282 server tests pass.
- Not built: a "days out of stock" column (Darren said Cale only wants the current state) and an import-ready tab (an Excel tab cannot be saved as the all-quoted CSV Miva needs; edits come back as a file and get turned into an import).

## 2026-12-22 - Shopper Approved feed: use the category short description

Every row in the feed had a blank description (the catalog snapshot predated the feed description field). Cale asked for the category short description instead.

- Description now comes from the Miva category short description (`customfields.SHORTDESC`, import header `*CAT-SHORT_PRODUCT_DESCRIPTION`), included in the catalog pull as a new optional snapshot column (`shortDescription`). It is filled on 677 of 708 active products.
- Order of preference: the product's short description, its parent's short description (for variants), then the old feed description field, then its parent's. Descriptions are plain text: HTML tags (for example the red "Official Supplier US Ski Team" span) are stripped, entities decoded and whitespace collapsed.
- Tests added for the preference order, the parent fallback and the plain-text cleanup. Full build and 275 server tests pass.
- To fill the feed: run a Miva catalog pull after this deploys (or wait for the next scheduled one), then the feed picks the new field up at its next refresh.

## 2026-12-21 - Shopper Approved feed: full product feed

Shopper Approved support (Colton) declined to map the 3-column feed: the product page URL is required, plus a brand and MPN (or a GTIN) on every product, and their article says products must be listed at the variant (child) level with a parent ID.

- Feed columns are now `id, title, description, brand, link, image_link, mpn, item_group_id, gtin`.
- Rows: every active Normal product; every Variant of an active Parent (item_group_id = the parent code, brand falls back to the parent's), judged by its parent because Miva variants are always inactive themselves, and skipping variants whose simple inventory says NO LONGER AVAILABLE; and an active Parent only if it has no such variants, so a parent code is never both a row and a group ID. Inactive parents drop their variants. Variants with no parent code set in Miva are not listed.
- Description comes from the Miva feed description custom field (`customfields.feed_description`, *DF-PRODUCT_DESCRIPTION), now included in the catalog pull (new optional snapshot column). Most products are blank until that field is filled; it is recommended, not required. Older snapshots lack the column and give blank descriptions until the next pull (the nightly pull refreshes it).
- Settings > Shopper Approved Feed: "What is in it" shows normal, variant and parent counts, and how many have no image, no page link, no GTIN or brand + MPN, or no description. Tests updated.

## 2026-12-20 - Shopper Approved feed simplified

### Why
Cale confirmed Shopper Approved only needs a product code, a name and an image, so the feed no longer sends anything else and no longer includes variants.

### Changed
- `domain/shopperApprovedFeed.ts`: the feed now has three columns, `id` (Miva product code), `title` (product name) and `image_link` (thumbnail). Rows are every ACTIVE Normal and ACTIVE Parent product, once each. Variants are never included. Removed the description, brand/manufacturer, link, mpn, item_group_id and gtin columns, and the counts that went with them (`variants`, `variantsSkipped`, `missingIdentifiers`, `missingLink`). `missingImage` stays.
- Settings > Shopper Approved Feed: "What is in it" now shows the active normal and parent counts and how many have no image.
- Tests rewritten for the new shape. The secret link, nightly refresh and everything else are unchanged.
- Open point: Shopper Approved's own CSV template lists more columns than these three. The first upload through Setup > Product Integration is the real test; if it complains, the old columns are in git (commit 35d59e9).

## 2026-12-19 - Shopper Approved product feed

### Why
Shopper Approved's product list was loaded once by hand and had drifted from Miva. Its Product Integration page can read a CSV from a link once a week, so the hub now serves one.

### Added
- `domain/shopperApprovedFeed.ts`: builds the feed from the newest snapshot pulled from the LIVE Miva store (dev pulls and manual uploads are never used). Included: active Normal products, active Parent products, and Variants of active parents (a variant's own active flag is ignored). Columns follow Shopper Approved's CSV template: `id, title, description, brand/manufacturer, link, image_link, mpn, item_group_id, gtin`. `id` is the Miva product code (the checkout page sends the ordered item's code); `item_group_id` is the parent's code for variants (the product page asks for reviews by the parent's code). Description repeats the name, as the snapshot has no description. Missing brand or MPN values are left blank and counted, never invented.
- Public link `GET /feeds/shopperapproved/<secret>.csv` (index.ts, before the session and API routes). Wrong or missing secret returns 404; no live snapshot returns 503; never cached. Each successful read is recorded.
- Nightly refresh at 04:30 Eastern (checked every 10 minutes, once per Eastern day): when the feed is on, the hub points at the live store and the newest live snapshot is over 20 hours old, it pulls a fresh one as Autopilot.
- Settings > Shopper Approved Feed (admins): turn on (creates the secret), copy the link, download a preview CSV, replace the link, turn off, and see counts, last read by Shopper Approved and the last nightly check. Routes `GET /api/admin/shopper-approved-feed`, `POST .../enable|regenerate|disable`, `GET .../preview.csv`. Activity log: `SHOPPER_APPROVED_FEED_ENABLED`, `_LINK_REPLACED`, `_DISABLED` (the secret itself is never logged). Off by default. Tests added.

## 2026-12-19 - Run History shows who started each run

### Why
Cale wanted to tell at a glance whether a run came from Autopilot or was started by a person.

### Added
- `RunRecord.createdBy` (read from `runs.created_by`, both databases). `GET /api/runs` and `GET /api/runs/:id` add `createdByLabel`: "Autopilot" or the person's name. New shared helper `domain/actorLabel.ts`, now also used by the dropdown file labels.
- Run History: new "Started by" column on both the Runs and Batches tables. Run page: "Started by ..." in the header row. `BatchRecord.createdBy` (from `batches.created_by`); `GET /api/batches` and `/api/batches/:id` add `createdByLabel` (the person who generated the batch).

## 2026-12-18 - Miva pull reused within an hour; dropdown history window

### Why
Cale wanted one Miva pull shared by vendor files that arrive close together, and shorter file dropdowns.

### Added
- `miva/snapshotReuse.ts`: autopilot and scheduled-download runs reuse the newest API pull of the active Miva store if it is under 60 minutes old, otherwise pull fresh. The manual Pull buttons always pull.
- `domain/pickerHistory.ts` + `GET/PUT /api/admin/picker-history` (logged as `PICKER_HISTORY_UPDATED`): days of history shown in the Home vendor-file and Miva snapshot dropdowns and the Miva Catalog snapshot dropdown. Default 30. Display only, nothing is deleted. Settings > Clear Data, new "Dropdown history" card.
- `listFiles(kind, since)` and `GET /api/files?recent=1`: a date window replaces the old latest-50 cap for those dropdowns (the cap could hide days of pulls). Tests added.
- Dropdowns now end each entry with who did it: "Autopilot" (mailbox or scheduled download) or the person's name. `FileRecord.uploadedBy` is read from `files.uploaded_by`; `GET /api/files` adds `uploadedByLabel`.

## 2026-12-18 - Automatic nightly clean-up of old data

### Why
Cale was purging run history by hand every time the storage alert fired, using the default of everything older than two weeks.

### Added
- `domain/autoPurge.ts`: a nightly job (default 3:00 AM Eastern, checked every 10 minutes, once per Eastern day) that clears whatever is checked on the Clear Data page. Run History keeps the last N days (default 14) and Miva Catalog snapshots keep the last N days (default 30). Both boxes start unchecked, so nothing is deleted until an admin saves the settings. Days must be a whole number, 7 or more.
- It calls the same `clearData` as the manual page, so the two cannot disagree. It never includes the activity log, users or vendor settings. Each run is written to the activity log as `DATA_CLEARED_AUTOMATIC` (no actor); a failure as `DATA_CLEARED_AUTOMATIC_FAILED`. The day is marked before deleting, so a failure never loops.
- `ClearDataScope.catalogBeforeDate` (optional): limits the catalog category to snapshots uploaded before a date, in both SQLite and Postgres. The manual page does not set it, so manual behaviour is unchanged.
- Clear Data page, admins only: "Automatic clean-up" card with the two checkboxes, days, run time, a live "if it ran right now it would delete..." preview, and the last run's result.
- Routes `GET/PUT /api/admin/auto-purge` (settings changes are logged as `AUTO_PURGE_SETTINGS_UPDATED`). `autopilot/easternTime.ts` shared with the scheduled downloads. Tests added.

## 2026-12-16 - Autopilot files handled emails into Gmail labels

### Why
Every handled email stayed in the hubinventory@ inbox marked read, so processed, rejected and ignored mail all looked the same.

### Added
- `autopilot/filing.ts`: after each mailbox check, read inbox messages with a recorded outcome are moved to `Hub/Processed` (reviewed, held, already processed), `Hub/Needs attention` (rejected, failed, too large) or `Hub/Ignored`. Labels are created as needed. Existing handled mail is filed on the first pass.
- Move only, never delete: filing refuses to run if the server has no IMAP MOVE. Mail the hub has no record of, and mail from before autopilot was switched on, stays in the inbox. Tests added.

## 2026-12-15 - Download a run's vendor file; safety brake ignores already-discontinued products

### Why
The first scheduled K&H run had nothing wrong but was flagged "would have been held": the brake counted products that are already No Longer Available as missing from the file (about 59% against a 5% limit). There was also no way to open the file a run had used.

### Changed
- `autopilot/brake.ts`: `countCarriedRows` leaves out products that are already NLA and absent from the file. A live product that newly disappears still counts. Tests added.
- Run Review header: "Download vendor file" link, using the existing `/api/files/:id/download` route.
- Existing runs keep the brake result they were given.

## 2026-12-14 - Scheduled daily download for vendors with a download link

### Why
K&H gives a download link instead of emailing its file, and autopilot only read the mailbox.

### Added
- `autopilot/scheduledDownload.ts`: once per vendor per day, at the first check at or after a set Eastern time (default 7:00 AM), downloads the file and puts it through the same run, safety brake and report steps as an emailed one. Unchanged files are recorded but not emailed; failures are emailed and not retried until the next day.
- Autopilot page: "Scheduled downloads" card (per-vendor checkbox and the daily time). Works without a mailbox; needs the feature on and mode not Off.
- Vendor-agnostic: any vendor with a download link. Review only, nothing is pushed.

### Fixed
- The emailed-file Autopilot report did not include the used-up tracked products list added earlier today (it was only stored with the message).

## 2026-12-14 - Used-up tracked products go back to the vendor file, and are flagged

### Why
Cale sells his own warehouse stock first. Once Miva's tracked count reaches 0 the vendor may still have the product, so it should keep selling even if tracking has not been turned off yet, and Cale needs to be told to turn it off.

### Changed
- `shared/reconcile.ts`: Miva controls a tracked product only while its stock is above 0. At 0 or below the vendor file drives it, with the new warning `MIVA_TRACKED_STOCK_EMPTY` (a CLEAN row becomes WARNING). A product missing from the file is proposed NLA again, with the same flag.
- Batch report and Autopilot report list those products. When there are any, the batch report also goes to the active admins.
- Replaces the "0 or more" rule in the entry below.

## 2026-12-14 - Miva-tracked products missing from a vendor file are no longer proposed NLA

### Why
`mw-7v-car-charger` has Miva inventory tracking on with 6 in stock, but a run proposed NO LONGER AVAILABLE because it was not in the vendor file. The tracking check only ran for products found in the file.

### Changed
- `shared/reconcile.ts`: both missing-from-vendor passes (single-identifier and UPC-or-SKU) now check Miva tracking first. A tracked product with a stock count of 0 or more is BLOCKED (`MIVA_BUILT_IN_INVENTORY_TRACKED`) with nothing proposed. Tests added.
- Existing runs are not recalculated.

## 2026-12-14 - Refused report emails are recorded

### Why
The first Autopilot test processed the email but no report arrived, and nothing said why. Resend reports a refusal in its return value instead of throwing, and both report senders ignored it. An active placeholder admin (`darren@example.com`) was in the recipient list, the suspected cause (not confirmed).

### Changed
- `mail/deliverEmail.ts` (new): the one send path for the batch report and the Autopilot report. Drops placeholder addresses (example.com and other reserved domains) and writes an `EMAIL_SEND_FAILED` Activity Log entry when a send is refused, throws, or has no usable recipient. Tests added.

## 2026-12-14 - Autopilot shows why the mailbox check failed

### Why
First live test: the Autopilot page showed only "Last check ... with an error: Command failed", which is what the IMAP library says for almost any server refusal. Darren's test email sat unprocessed with no way to tell why.

### Changed
- `autopilot/imapError.ts`: the poll error now names a refused sign-in and includes the mail server's own reply (or the connection error code). No credentials are included. Test added.

## 2026-12-04 - Warm & Safe vendor added

### Why
Darren asked to add Warm & Safe as the next vendor from a sample file (`Vendors/wns-inventory-2026-12-04.csv`), pushed straight to the app rather than entered through the Manage Vendors form.

### Added
- Migration 0022 (Postgres + SQLite) inserts vendor `wns` ("Warm & Safe"): simple_csv, SKU matched to Miva MPN (`sku-to-mpn`), brand allowlist `Warm & Safe` (338 products in the 11/22 Miva pull), in-stock threshold 6, columns SKU / Product Name / Stock Status with stock words "In Stock" -> 6 and "Out of Stock" -> 0. `ON CONFLICT DO NOTHING` / `INSERT OR IGNORE`. No code changes: the generic parser already handles status-word files.

### Notes (checked against the sample file and the 11/22 Miva pull, with the real parsers and reconcile)
- Detection is clean: none of the built-in parsers or Acme accept the file, so uploads are identified as Warm & Safe.
- A run today would match almost nothing: 1 of 587 rows (SKU 71014004). Miva's Warm & Safe products don't carry W&S SKUs: 42 of 338 have an MPN, mostly names like "G4 Mens 90W" on parent products; size variants have none; no GTINs. Miva MPNs must be filled with W&S SKUs before this vendor is useful.
- 373 rows are blocked DUPLICATE_VENDOR_SKU: the file repeats each product's SKU on its "Trade Up" / "Trade In" listings (126 SKUs repeated). Only 3 repeated SKUs disagree on stock status (31747013, 31747014, 31957132).
- 18 rows have a blank SKU (gift certificates and some Dark Grey / colors sizes) and are blocked BLANK_VENDOR_SKU.
- Every Warm & Safe product has a blank DS_INV_MGT, so matches will carry the MIVA_NOT_DROPSHIP_TRACKED warning until it is set.

## 2026-12-03 - Run Review: hide auto-approved rows, compact header

### Why
Cale ticked "Remember for future runs" on two Olliix replaced-SKU rows, pushed the batch, and re-ran. The standing approval worked (both rows said "Auto-approved"), but they still sat in the review list with the Acknowledge button and checkbox, so they looked like open work. Darren also asked for less vertical space above the table: only 2 to 4 rows were visible at normal zoom.

### Changed (follow-up, same day: "tighten up the other pages as needed")
- Every page now uses a shared `.page-header` row: title, collapsed Instructions, page details and the back link on one line (expanded instructions drop to their own full-width line). The nine settings pages lose their separate "Back to settings" card; the link sits at the right of the header, before the Add button on Manage Users/Vendors. Batch detail's info card (status, vendor, run, created) moves into its header with back links to run history and the run.
- Global spacing: `.card` padding 20 to 16 and margin 20 to 14, `.grid` gap 16 to 12, `.main` top padding 24 to 18, stat tiles smaller (value 26px to 22px). Viewport-filling tables' bottom offset updated 64 to 54px to match.
- Cards no longer add the browser's default heading/paragraph margins inside their padding: `.card > :first-child` has no top margin and `.card > :last-child` no bottom margin (card titles keep 10px below). Tightens Run History's Runs/Batches cards and every settings sub-page card (Users, Vendors, Miva connection, Session timeout, Email reports, Features, Autopilot, Clear data, Activity log, Discontinued list).

### Changed
- Run Review hides rows a standing approval already approved, with a "Show auto-approved (n)" filter toggle. They still go into the batch. When shown, they offer only Reset to pending (no Acknowledge or Remember).
- Run id, Instructions, status, vendor, run date, parser, settings ID, batches and the back/legacy links now share one header row (the separate status card and Batches table are gone). Expanded instructions drop onto their own line.
- Summary tiles show by default (Cale keeps them open); "Hide summary" collapses them to a single line of counts, remembered per browser. (Initially shipped collapsed by default; switched the same day at Darren's request.)

## 2026-12-02 - Standing approvals ("Remember for future runs"), Final approver flag, edit dialogs

### Why
Cale (2026-12-02, by phone via Darren): for SHARED_MIVA_KEY and VENDOR_SKU_REPLACED, plain "Acknowledge & approve" stays per run, but ticking "Remember for future runs" keeps the warning approved until something changes it. Only a final approver (Cale) may do that. Step toward autopilot, where clean rows will be batched automatically and only new or changed warnings reach Cale. Darren chose a per-user flag over a new role tier. Darren also asked for every add/edit form to open in a dialog like Edit vendor.

### Added
- `shared/standingApprovals.ts`: `attachStandingApprovalTargets` (run server-side after reconcile, reconcile itself untouched) gives every MATCHED row whose warnings all belong to one family a target: vendor, scope, group key and a fingerprint. SHARED_MIVA_KEY: every product the identifier matched, each with its Miva GTIN and MPN. VENDOR_SKU_REPLACED (incl. _MPN_UNMATCHED): the product's GTIN/MPN, the matched SKU and every SKU on the UPC. Quantities excluded. A row with any other warning gets no target. `isStandingApprovalEligible`.
- Migration 0021: `users.is_final_approver`, table `standing_approvals` (one active per vendor + scope + group key; a new one revokes the old), `reconciliation_rows.standing_approval`, `decisions.standing_approval_id`.
- `server/domain/standingApprovalService.ts`: `applyStandingApprovals(runId)` runs in `createRun` (so autopilot runs get it too) and auto-approves PENDING eligible WARNING rows whose fingerprint matches exactly, as APPROVED_WARNING_ACK by the approval's creator, one `STANDING_APPROVAL_APPLIED` audit entry per row. `createStandingApprovalFromRow` (final approvers only, re-checked from the DB) also applies to the rest of the group in the same run. Revoke: `STANDING_APPROVAL_REVOKED`.
- API: `rememberForFutureRuns` on `POST /runs/:id/decisions/:rowId`; `GET /standing-approvals` (any signed-in user); `DELETE /standing-approvals/:id` (admin); `isFinalApprover` on `/auth/me` (read fresh) and `PATCH /users/:id` (audit-logged).
- Web: Run Review "Remember for future runs" checkbox under Acknowledge & approve (final approvers, eligible rows only) and an "Auto-approved (standing approval by ..., date)" line under the decision. A person changing an auto-approved row clears the link. Manage Vendors: Standing approvals list with Revoke and Show revoked. Manage Users: Final approver column and checkbox.
- Shared `components/EditModal.tsx`; Edit user, Add user and Add vendor now open in it (Edit vendor already did).
- Tests: `shared/standingApprovals.test.ts`, `server/domain/standingApprovals.integration.test.ts` (real SQLite, across runs: final-approver gate, group auto-approval, MPN change breaks it, reject clears link, revoke stops it).

### Notes
- No one has the Final approver flag after deploy; tick it for Cale in Manage Users.
- Approves the warning, not the values: quantities and statuses are recalculated every run.

## 2026-12-02 - Run Review: explain shared-key rows that need no approval

### Why
K&H (Shared SKU / UPC set to Update all): one vendor row fans out to several Miva products, all flagged `SHARED_MIVA_KEY`. Only the product whose Miva values differ (here Datafeed and Shopping feed) is a WARNING; the others already match, resolve UNCHANGED (reconcile.ts classes by `changed` before warnings) and show the same pill with no button, which looked inconsistent.

### Changed
- Run Review: rows carrying `SHARED_MIVA_KEY` now show a detail line under the pills. UNCHANGED: "already matches, nothing to approve". Changed: "approving this one updates only this product". Web only; no reconcile or approval behavior change.

## 2026-12-01 - Same UPC, different SKU ("SKU replaced"): Warning instead of Blocked, plus Miva MPN updates export

### Why
Olliix replaced BR54-0664 (qty 0) with BR54-0664N (qty 791) under the same UPC and lists both. On "Both" every row in such a group was BLOCKED (DUPLICATE_VENDOR_UPC). On SKU to MPN with Miva still holding the old SKU, the old row matched and proposed a CLEAN Sold Out while the new SKU had stock. Proposal emailed to Cale 2026-11-30; Cale approved 2026-12-01 and chose to warn "every time" (not only when stock disagrees). Darren: don't assume the "N" suffix is consistent; build the MPN export.

### Added
- `shared/reconcile.ts` `analyzeSkuSiblings` (vendor-agnostic, all three match strategies): groups vendor rows sharing a UPC under pairwise-different SKUs. The row(s) whose SKU equals a Miva MPN drive the product and always get WARNING `VENDOR_SKU_REPLACED`, even when nothing changes. Other SKUs become informational `SAME UPC - OTHER SKU MATCHED` rows (UNCHANGED, never approvable). If no SKU matches an MPN but the UPC matches exactly one Miva product by GTIN, the row with the most stock drives it as WARNING `VENDOR_SKU_REPLACED_MPN_UNMATCHED`. Never decided by the SKU's shape.
- Left on the old handling: a repeated SKU (true duplicate), a row without a SKU, a SKU matching several Miva products, or no Miva product by MPN or GTIN. A row blocked for its own reason (quantity, Miva tracking) stays blocked but keeps the sibling details.
- `ReconciliationRow.skuSiblings` (UPC, row SKU, Miva MPN, other SKUs with qty), stored in new column `reconciliation_rows.sku_siblings` (migration 0020, Postgres JSONB / SQLite TEXT).
- Run Review: "Same UPC, other SKU" outcome label, a sibling detail line under the warning pills, and an "Export Miva MPN updates" button (`GET /api/runs/:id/miva-mpn-updates`, Excel, read-only; `toMivaMpnUpdateRows` in `shared/reports.ts`).
- `legacyCompare.ts`: same-UPC group rows are NOT_COMPARABLE (legacy blocked every duplicate UPC).
- Frozen fixture: SYN-007 (two SKUs on one UPC, Miva MPN matching neither) added to `KNOWN_FIXTURE_DIVERGENCES`, now keyable per source row (`CASE@ROW`); frozen CSVs not edited. New `skuSiblings.test.ts` (16 tests across all strategies).
- Existing runs are not recomputed; re-run the Olliix file. Olliix can be switched back to "Both".

## 2026-11-30 - Fix: "Both" (upc-or-sku) matching ignored the Discontinued threshold

### Why
Darren found Olliix product br-heated-throw-ogee-GY (UPC 675716640170) on the discontinued list, Olliix qty 1, threshold 10, proposed SOLD OUT -> SOLD OUT (UNCHANGED) instead of NLA, while Run Review showed Product phase "Discontinued (vendor list)". Olliix is configured with match strategy "Both", and `buildDualMatchedRow` only ever chose IN STOCK / SOLD OUT: it never called `resolveStockStatus`, so phase and Discontinued threshold were silently ignored on that path (the list phase was still stamped, which is why the display looked right).

### Fixed
- `shared/reconcile.ts` `buildDualMatchedRow`: uses `resolveStockStatus` (phase + threshold -> NLA, UNRECOGNIZED_PRODUCT_PHASE warning), and skips the Miva-state warnings when the row proposes NLA, matching the single-identifier path. Brought-back products still read as Active.
- Test in `reconcile.test.ts`: listed product below threshold -> NLA, above -> IN STOCK, brought back -> SOLD OUT, all on the Both path.
- Existing runs are not recomputed; re-run the Olliix file.

## 2026-11-30 - Missing-from-vendor products: Warning proposing NLA instead of Blocked

### Why
Live Miva products (Dropship Inventory Management 1 or 2) that vanished from a vendor's file were BLOCKED (MISSING_FROM_OLLIIX / MISSING_FROM_VENDOR) and could not be approved, even though the usual fix is to mark them No Longer Available. Darren asked for them to be a Warning instead, for every vendor.

### Changed
- `shared/reconcile.ts` pass 2 (single-identifier and "Both"/upc-or-sku paths): a missing live product, not already NO LONGER AVAILABLE, now gets a WARNING row proposing NLA (Shopping-feed exclusion 2 kept), approvable row by row only. New helper `missingProposedNlaRow`.
- Warning codes: `MISSING_FROM_VENDOR_PROPOSED_NLA` for vendors with a Discontinued threshold, limited to listed products where the vendor sends a discontinued list (so: Olliix listed products, and every missing Gobi product, as before); new `MISSING_FROM_VENDOR_UNCONFIRMED_NLA` otherwise. Darren confirmed (2026-11-30) Gobi keeps PROPOSED_NLA even though a missing row carries no phase. Both in the vendor exception report's "Missing from vendor file" bucket.
- A brought-back product (Discontinued List) that goes missing keeps the hard block, since someone explicitly said it's active.
- Already NO LONGER AVAILABLE products stay UNCHANGED, blank Dropship Inventory Management stays excluded, and 3 is still ignored, as before.
- `legacyCompare.ts`: the new warning rows still count as approved deviation DEV-001 (legacy discontinued immediately; the app needs a person to approve).
- Frozen fixture: SYN-022 added to `KNOWN_FIXTURE_DIVERGENCES` in `fixture.test.ts` (frozen CSVs not edited, per the bundle's README); unit tests updated, plus new tests for brought-back missing rows, Shopping-feed exclusion, and the "Both" path.

## 2026-11-29 - Discontinued List: select several items at once

### Why
Cale and Darren may need to bring back (or undo) several items together; one button per row meant one confirm per item.

### Added
- Discontinued List (admins): a checkbox per row plus a select-all header checkbox (all rows currently shown), like Run Review. "Bring back selected (n)" and "Undo selected (n)" sit in an always-visible toolbar above the filters (disabled until something is selected, so ticking a box never shifts the table under the mouse) and act on the selected rows that are currently shown, with one confirm for the whole group, a "Saving x of y" progress note, and a list of any item that failed. Single-row buttons still work and still confirm first. Client-side loop over the existing `PUT /discontinued-items/:vendorKey/:key/brought-back` route, so each item still gets its own audit entry.

## 2026-11-29 - Discontinued List for every vendor; status column for simple CSV vendors

### Why
Discontinued handling was Olliix-only on the page and for "Bring back". Gobi already reports discontinued products in its own file (Product Phase), with the same gap: a product Cale reactivates is proposed No Longer Available again while Gobi still calls it End of Life. Simple CSV vendors had no way to say "this column is the status" at all. Darren wants vendor features to work for any vendor where sensible.

### Added
- Engine (`shared/reconcile.ts`): `broughtBackKeys` option and `BROUGHT_BACK_PHASE` ("Active (brought back)"). A vendor row whose UPC or SKU was brought back reads as Active whatever its own phase or the Olliix list says, and a brought-back missing product keeps the ordinary block instead of an NLA proposal. Only applies to vendors with a Discontinued threshold. Tests: `broughtBack.test.ts`.
- Runs pass every vendor's brought-back keys (`listBroughtBackKeys`) when it has a Discontinued threshold (`runPipeline.ts`).
- Migration 0019: `source` on `vendor_discontinued_items` ('list' default, or 'vendor_file'). Vendor-file items are read live from the vendor's latest run and only stored once someone brings them back.
- Discontinued List page: vendor picker (vendors with a Discontinued threshold, plus any with stored items), Source column (vendor list with date, or vendor file with its status text), Miva matched on the vendor's own identifier (GTIN, MPN, or both), wording and confirmations follow the vendor and its threshold. Routes: `GET /discontinued-items?vendor=`, `PUT /discontinued-items/:vendorKey/:key/brought-back`.
- Manage Vendors (simple CSV vendors, add and edit): optional "Status column name" and "Discontinued status words". With a threshold set, matching rows are treated as discontinued exactly like Gobi's Product Phase (`phaseFromStatus` in `genericCsvParser.ts`); with no words, anything reading as discontinued / end of life / EOL counts. Vendors without a status column are byte-for-byte unchanged. Tests in `genericCsvParser.test.ts` and an end-to-end `discontinuedVendorFile.integration.test.ts` (status column, run, page, bring back, next run, undo).

## 2026-11-29 - Discontinued List: Miva and latest-run columns

### Added
- Miva column: each listed UPC's matching Miva product(s) from the newest catalog snapshot usable for the active site (same rule as Home's picker), matched on GTIN with the same normalization runs use. Shows product code, status, Dropship Inventory Management in words (Retired (3) highlighted) and inactive products. "Not in Miva" when nothing matches.
- Latest run column: from the most recent ready Olliix run, Olliix's quantity (or "Not in Olliix file" for a missing row), the hub's proposal (Blocked / No change / the new status) and any approve/reject decision.
- The page header names the snapshot file and links the run used. New "Only products in Miva" filter; search also matches product codes.
- `GET /discontinued-items` now returns `{ items, mivaSnapshot, latestRun }` (`getDiscontinuedListPage`). Test: `discontinuedListPage.integration.test.ts` with a real snapshot and run.

## 2026-11-29 - Discontinued List page with "Bring back"

### Why
The Olliix discontinued list only ever grew: once an item was listed, every run proposed No Longer Available whenever Olliix had fewer than 10, even after Cale reactivated the product in Miva, and that proposal was a CLEAN change that "Approve all clean" would push. There was also no way to see the list. Deleting a row is not enough, because Olliix repeats each item on its weekday email for about 7 days and the next upload would re-add it.

### Added
- Migration 0018 (Postgres and SQLite): `revived_at`, `revived_by`, `revived_discontinued_date` on `vendor_discontinued_items`. No data change; every existing item stays on the list.
- "Bring back" marks an item revived instead of deleting it. Revived items are left out of `listDiscontinuedUpcs`, so runs treat them as ordinary products (low stock is SOLD OUT, a missing product keeps the normal MISSING_FROM_OLLIIX block). Re-uploads with the same discontinued date leave it revived; a newer discontinued date (Olliix discontinued it again) puts it back on the list automatically and is counted as `relisted` in the import result, the activity log and the Home upload message.
- Settings > Discontinued List page (`DiscontinuedListPage.tsx`): every signed-in user can view and search; admins get Bring back / Undo with a confirmation. Routes `GET /discontinued-items` and admin-only `PUT /discontinued-items/:upc/brought-back`.
- Activity log: DISCONTINUED_ITEM_BROUGHT_BACK, DISCONTINUED_ITEM_RELISTED, and `relisted` in DISCONTINUED_LIST_IMPORTED.
- Tests added to `discontinuedList.integration.test.ts` (bring back changes a run's proposal, same-date repeat keeps it revived, newer date re-lists, undo, unknown item). Postgres code reviewed by hand only (no local Postgres).
- In-app release notes entry for 2026-11-29 (also covers the download link and Clear Data changes, which had been left out).

## 2026-11-29 - Download a vendor's file from a direct link

### Why
K&H (via the PSUSA distributor feed) gives us a direct download link for its inventory file instead of emailing it. Downloading it by hand and re-uploading it is an extra step, and the same link is what a future scheduled download will use.

### Added
- Optional "Download link" field per vendor in Manage Vendors (edit form). Admin only. Stored in app settings, not on the vendor record, because the link usually contains the vendor's access key: it is never shown to non-admins, sent to the browser on Home, written to the activity log, or included in error messages (only the host name is logged).
- "Download from link" tab on Home's Vendor Inventory Data card, shown once any active vendor has a link, with one "Download latest <vendor> file" button per vendor. The server fetches the file and stores it exactly like an upload, then selects it for Step 3.
- If the downloaded file is identical to one already stored, nothing new is saved; Home says "No change" with the date of the stored copy and selects it.
- Safety checks: an error status, a web page instead of a file (for example an expired-link or login page), an empty file, a file over 25 MB, a 60-second timeout, or a file that is detected as a different vendor's all fail with a plain message and store nothing.
- Activity log entries: VENDOR_DOWNLOAD_LINK_SET / VENDOR_DOWNLOAD_LINK_REMOVED, VENDOR_FILE_DOWNLOADED, VENDOR_FILE_DOWNLOAD_FAILED.
- Tests in `vendorDownload.integration.test.ts`. Checked against the real K&H download: 1,403 distributor rows, 242 K&H rows parsed, same as a manual upload.
- Scheduled daily downloads are not part of this change; they will plug into Autopilot once its email Stage 1 has been tested.

## 2026-11-29 - Clear Data defaults to "Choose what to clear"

### Changed
- Clear Data now opens with "Choose what to clear" selected instead of "Clear all", and that option is listed first. "Clear all" moved below the category checkboxes, so the safer choice is the default.
- The Run History checkbox (with its "Only runs created before" date) is now checked by default, since that's the usual choice. Nothing is deleted until DELETE is typed.

## 2026-11-25 - SKU shown and searchable for rows without a UPC; File parser always shows a version

### Fixed
- With "Both (UPC + SKU)" matching, a file row whose UPC cell was empty showed a blank UPC / SKU column on Run Review, and searching its SKU found nothing. It now falls back to the SKU. Found with the Volt Heat file (173 of 390 rows have no UPC).

### Changed
- "File parser" on Run Review and Run History shows "v1" instead of a dash or blank for vendors with a single parser and for older runs.

## 2026-11-25 - Vendors whose file only says In Stock / Out of Stock

### Why
Volt Heat's inventory file has no quantities, only a "Stock Status" column ("In Stock" / "Out of Stock").

### Added
- Optional "In-stock words" / "Out-of-stock words" boxes on simple CSV vendors in Manage Vendors (stored inside the vendor's column mapping, so no migration). When filled in, the quantity column is read as words: an in-stock word becomes the vendor's in-stock threshold, an out-of-stock word becomes 0, and the normal rules take over. Matching ignores case and spaces.
- Any word in neither list (or a blank) is left as-is and shows as an invalid quantity blocker on Run Review, instead of being guessed.
- Left empty, vendors behave exactly as before. Tests in `genericCsvParser.test.ts`.
- The vendors list shows N/A for the in-stock threshold on these vendors.
- Note: the Qty column on Run Review shows the threshold (not a real count) for in-stock rows of these vendors.

## 2026-11-23 - Option to update every Miva product that shares one SKU

### Why
Cale sometimes lists one physical item under two Miva product codes with the same MPN (for example a heated cat bowl and a heated dog bowl). A vendor row matching both used to be blocked as "BLOCKED AMBIGUOUS MIVA KEY" / DUPLICATE_MIVA_MPN, so neither product was ever updated (and neither appeared under Miva only).

### Added
- New per-vendor setting "Shared SKU / UPC across products" in Manage Vendors (Block, or Update all products), stored as `vendor_configs.update_all_on_shared_key` (migration 0017, both dialects). Default is Block; it is turned on for FieldSheer/MobileWarming.
- When on, the vendor row is split into one row per Miva product. Each is compared against its own current Miva values, gets the same file quantity, and carries a SHARED_MIVA_KEY warning, so it lands in WARNING (approved individually, not by Approve all clean). A vendor row that is itself duplicated in the vendor file stays blocked.
- Applies to the UPC to GTIN and SKU to MPN strategies only; the "Both (UPC + SKU)" strategy still blocks ambiguous rows. The setting only changes the rule config hash (Settings ID) when it is on, so other vendors' hashes are unchanged.
- Tests in `sharedMivaKey.test.ts`.

## 2026-11-23 - Large Excel files no longer fail to read; clearer unreadable-file message

### Fixed
- The app's .xlsx reader gave up with "Entity expansion limit exceeded" on sheets with more than about 1,000 escaped characters (apostrophes, ampersands, quotes), for example the 3,000-row FieldSheer exception export. It now allows far more (decompressed size is still capped), and a test reads back a 3,000-row sheet full of such characters.
- When a file cannot be read at all (broken spreadsheet XML, a reader limit), the upload now says "The file could not be read as a spreadsheet or CSV (<reason>)" instead of "Could not identify which vendor this file belongs to", which wrongly pointed at the vendor's layout. Applies to manual uploads and autopilot.

## 2026-11-21 - Export all records on the vendor exception report

### Added
- Run Review > Export vendor exception report now has an "Export all records" checkbox. When ticked it ignores the category boxes and exports every row from the vendor file plus every Miva product for the brand that the file never mentions (the same rows as "Show all Miva products"), regardless of match outcome, review class or warnings. The all-records file adds a MIVA_ACTIVE column (Yes/No, from the run's Miva snapshot) and is named `<vendor>-all-records-<date>`. Reason: the normal report lists problem rows only, so matched/clean/unchanged rows were missing, and Cale needs a full Miva-versus-file comparison.
- The all-records export also has IN_FILE and IN_MIVA (Yes/No) columns, placed before MIVA_ACTIVE: IN_FILE is No for Miva-only and not-tracked rows, IN_MIVA is No for file rows that matched no Miva product. They make it easy to filter for "in the file but not in Miva" and the reverse.
- With "Export all records" ticked, every category box now shows as ticked (greyed out) and the intro text describes the all-records export, so it no longer looks like a filter is still applied.
- `toVendorExceptionRows(rows, categories, { all: true })`, `includeAll` on `POST /runs/:id/vendor-exception-report`, test in `vendorExceptionRows.test.ts`.

## 2026-11-21 - Versioned vendor file parsers (Gobi v2) and an active-parser setting

### Why
Gobi switched its export on 2026-11-06 to `Inventory_Report_YYYYMMDD.xlsx` (Product ID, UPC, Style, Description, QTY Available, Wholesale Price, Product Phase; no Ordering SKU; about 800 rows instead of 1,100). `gobiParser.ts` required an Ordering SKU column, so every upload since then failed.

### Added
- `vendor/gobiParserV2.ts`: reads the new layout. Product ID is both the item number and the SKU (matches Miva MPN on 487 of 797 rows in the 11/21 file; UPC matches GTIN on only 131 and has duplicates, so Gobi stays on sku-to-mpn and UPC is not carried). `gobiParser.ts` is untouched and is now v1.
- `vendor/parserVersions.ts`: registry of versioned parsers per vendor (Gobi v1 and v2) and `parseWithVersions`: the active version is tried first, then the others in order; a forced version (used when a stored file is re-read) never falls back. v1 requires Ordering SKU and v2 requires Product ID, so a file only ever fits one.
- Migration 0016 (both dialects): `vendor_configs.active_parser_version` (Gobi set to v2) and `files.parser_version`. Run creation re-reads a vendor file with the version stored on it, so changing the setting never changes how an existing file is read. Files uploaded before this have no stored version and are read active-then-fallback.
- Manage Vendors: "Active file parser" dropdown, shown only for vendors with more than one parser; validated server side and written to the audit log. `GET /api/vendors` now includes `parserVersions`.
- The parser version shows in the upload message (including when it fell back), a new Parser column on Run History, the Run Review header, run records (`RunRecord.parserVersion`, joined from the vendor file), the FILE_UPLOADED audit entry and the autopilot report email and saved details.
- Tests: `vendor/parserVersions.test.ts` and `domain/parserVersions.integration.test.ts` (15 new; 118 shared and 209 server pass).

### Manage Vendors polish (same day)
- The vendors table now has separate "In-stock threshold" and "Discontinued threshold" columns (Off when unset) and an "Active parser" column (a dash for single-parser vendors).
- Follow-up: the edit form is now laid out in fixed pairs (Vendor label / Timezone, In-stock / Discontinued threshold, Match strategy / Active file parser, then Brand allowlist full width) so the fields no longer jumble. Every vendor shows an Active file parser field: a dropdown when there is more than one version, otherwise a disabled "v1"; the table shows "v1" for single-parser vendors. Text boxes without an explicit `type` (Vendor label, Timezone, Brand allowlist) were missing the shared style, so the rule now also matches `input:not([type])`.
- Editing a vendor now opens in a pop-up window (title "Edit vendor: <name>") instead of expanding inline under the table row. Escape or the X closes it; clicking the dimmed background does not, so a stray click can't discard unsaved changes. Save and Cancel are unchanged.
- Run Review header: "Rule" is now "Rule ID" and "Parser" is now "File parser" (placed next to Vendor, on the same row), and Run History's columns are "Rule ID / hash" and "File parser". Reason: the "v1" in `gobi-inventory-v1` is the fixed reconciliation rule label, and it was being read as the parser version even though the same header correctly showed Parser v2. Added a `.grid.cols-6` style so the header stays on one row.
- Simplified: the rule ID (`gobi-inventory-v1`) is no longer shown on the Run Review header or Run History, since its "v1" was being read as the parser version. The header now reads Status, Vendor, File parser, Run date and Settings ID (the short settings hash, hover for the full value); Run History's "Rule ID / hash" column is now "Settings ID". Run History search still matches the vendor.
- Form controls share one look in `styles.css`: dropdowns no longer fall back to the browser's gray, and text, password, email, number and select controls are all white with the same 34px height. This is global, so number inputs on the Autopilot, Clear Data and Session Timeout pages pick it up too.

### Not changed
- The vendor exception report and batch exception files do not yet carry the parser version.
- The "v1" in Rule / hash on the Runs page (`gobi-inventory-v1`) is the reconciliation rule id, a fixed label, not a parser version.
- Gobi has not confirmed Product ID equals the old Ordering SKU; the data strongly suggests it does.

## 2026-11-19 - Olliix SKU change review export (read-only, no Miva writes)

### Added
- `POST /api/olliix/sku-change-review` (admin only): upload Olliix's Running Change SKU list, the latest dealer inventory file and the discontinued items list; the server cross-references them with the newest stored Miva snapshot and returns an Excel review for Cale. Nothing is stored or pushed to Miva.
- Join is UPC to Miva GTIN (same as reconciliation). Each row is RENAME (tier 1A/1B, new SKU in the dealer file, not discontinued, Miva MPN equals the old SKU), HOLD (with the reason: no Miva match, new SKU not in dealer file yet, discontinued, MPN mismatch, tier 1C) or SKIP (tier 2/3, or MPN already the new SKU). Olliix's own action text, notes and pack quantity are carried through unchanged.
- Rows are color coded: blue = ready to rename, green = Miva MPN already the new SKU, yellow = new SKU not in the dealer file yet, red = held for another reason, grey = tier 2/3 no action. `writeXlsx.ts` gained an optional `rowFillColors` option for this.
- Against the 11/19 files and the 11/20 Miva pull: 0 RENAME (all 13 already carry the new MPN), 6 HOLD, 50 SKIP.
- Code: `vendor/runningChangeParser.ts`, `domain/skuChangeReview.ts` (pure, unit tested), `domain/skuChangeReviewService.ts`.

### Not yet built
- Writing the new SKU and MPN into Miva (Phase 2) and any screen for this; both wait on Cale's review and Olliix confirming the pack-quantity change.

## 2026-11-19 - Housekeeping: project moved, favicons added

### Changed
- Project folder moved out of the bake-off workspace to `Documents\Projects\Cozywinters.com\AIS - Automated Inventory System\` (repo is the `app` subfolder; `Vendors` and `docs` sit beside it). Bake-off material is archived in `_archive-bakeoff`.
- `runFullSize.ts` now looks for the seed package in `_archive-bakeoff/Claude-package`.
- `CLAUDE.md` describes the SessionStart hook that shows the handoff file at session start.

### Added
- Delutti favicon set (`Delutti-favicons/`) and the session-start handoff hook (`.claude/hooks/`).
- `.gitignore` now skips `.claude/settings.local.json`, `handoff-archive/` and the favicon zip.

## 2026-11-18 - Email autopilot, Stage 1 (review only, behind a feature flag, off by default)

### Added
- A mailbox poller (`src/autopilot/`) that logs in to hubinventory@delutti.com over IMAP (`imapflow` + `mailparser`, Google app password in `AUTOPILOT_IMAP_*` variables) every 2 minutes. It does nothing unless the new `autopilot` feature flag is on (Settings > Features) AND the mode in Settings > Autopilot is "Review only"; both are read fresh each pass, so no redeploy is needed. Only mail received after autopilot was first switched on is touched.
- Per message: sender must be on the vendor's approved list AND the message must carry a passing DMARC result from our mail server (unknown or forged senders are ignored silently). Attachments (.xlsx/.csv, under 25 MB) are identified by content, the Olliix discontinued-items list is merged first, then a fresh Miva snapshot is pulled and a normal run is created under a login-less, inactive "Autopilot" service user. Nothing is approved, batched or pushed.
- Safety brake (`brake.ts`, pure and unit tested): file under 80% of the previous row count, over 25% of carried products changing, over 25 No Longer Available proposals, or over 5% of carried products missing or blocked. All measured against products we carry, so Olliix's ~6,000 daily rows that are not in Miva cannot trip it. In Stage 1 a trip only labels the run "would have been held"; every number is recorded on the message to tune the limits.
- Report email through Resend to every active admin (and a copy to the approved sender) for each reviewed, held, duplicate, rejected or failed message.
- Settings > Autopilot page: mode, per-vendor on/off checkbox, comma-separated approved senders per vendor (default `cale@delutti.com, dpezzo@gmail.com`), hold minutes (default 10, stored now, used by a later stage), brake limits, mailbox status, and the last 50 emails with their outcome.
- New table `autopilot_messages` (migration 0015, both dialects), keyed on the email's Message-ID so a message is never handled twice. `file_id` and `run_id` are deliberately not foreign keys so Clear Data cannot fail on them.

### Tests
- `brake.test.ts` (limits, boundaries, zero carried products, Gobi 11/6 case), sender and DMARC checks, and `processMessage.integration.test.ts` on real SQLite and real file storage with the synthetic Olliix fixtures (ignored sender, forged sender, no attachment, unknown file, good file creates a run and no batch, same email twice, duplicate file, per-vendor approval, discontinued list alone).

### Notes
- Not exercised against a real mailbox yet: the IMAP code path needs the app password on Railway and a live test email.
- Autopilot in this stage never calls the Miva push. Push to Development, then Live, are later, separate stages.

## 2026-10-30 - Run Review: "Highlight differences" now marks every changed field

### Fixed
- Cale reported no differences with Highlight differences on (run fc7e1f50, Olliix 2026-10-30). The run was correct (243 matched, 213 unchanged on status and restock, checked against an independent calculation), but the 30 WARNING rows differ only in Shopping feed and Dropship Inventory Management, which the highlight never colored: it shaded just the Proposed status and Proposed restock cells. Those rows read "IN STOCK to IN STOCK" with nothing marked.
- With Highlight differences on, the Changed fields cell is now shaded amber for any row where a managed field differs, and says "Status and restock unchanged" when only the other fields (Availability, Datafeed, Shopping feed, Dropship Inventory Management) would change.

### Notes
- Display-only change in `RunReviewPage.tsx`; reconciliation output is unchanged. The web package has no test runner, so no committed test.
- Not changed, flagged for Cale: duplicate-UPC blocking hides a real change on `br-heated-throw-ff-GY` (BR50-0753N has 1,167 units, BR50-0753 has 0, Miva shows SOLD OUT).

## 2026-10-30 - Fix: saving a vendor failed on Postgres ("An unexpected error occurred")

### Fixed
- Root cause of the failed Olliix Discontinued threshold save on Railway, found from the new request-aware error log: `Unhandled error on PATCH /api/vendors/olliix [db code=22P02]: invalid input syntax for type uuid: "olliix"`. The vendor config create, update and deactivate paths wrote the vendor key into `audit_log.entity_id`, which is a UUID column on Postgres (SQLite stores it as text, so local tests never saw it). The vendor change itself was already committed when the audit insert threw, so the setting saved but the user saw a 500.
- `vendorConfigService` now logs those entries with a null entity id and the vendor key in `details.vendorKey`.
- `PostgresRepository.insertAuditLog` now also guards against any non-UUID entity id: it logs the entry with a null entity id and keeps the value in `details.entityRef`, so one bad caller can no longer fail a request whose real work already succeeded.

### Tests
- `vendorConfigService.integration.test.ts` checks the audit entry has a null entity id and the vendor key in details.

### Notes
- Earlier vendor edits on Railway (including the first Olliix threshold attempts) saved their changes but have no VENDOR_CONFIG_* entry in the activity log.

## 2026-10-29 - Catalog: export what you see, and download the full snapshot

### Added
- **Export view (CSV)** on the Miva Catalog page downloads exactly what the table shows: the visible columns in their current order, for every row that passes the search, "Vendor brands only" switch, column filters and sort (so a Vendor = Olliix + Status = NO LONGER AVAILABLE filter exports just those). The file is named after the snapshot (`<snapshot>-view.csv`).
- **Download full snapshot** link (when a snapshot is selected) saves the stored snapshot file as pulled or uploaded, every row and every Miva column, ignoring filters. It uses the existing `/api/files/:id/download` route.
- The CSV is built in the browser (`web/src/lib/csv.ts`), UTF-8 with a BOM and CRLF lines. Digit-only values of 8+ characters or with a leading zero (UPC/GTIN such as 022164437034) are written as `="022164437034"` so Excel and Google Sheets keep the exact text instead of dropping the leading zero; a text value starting with `=`, `+`, `-` or `@` gets a leading apostrophe so it can't run as a formula (plain numbers, including negatives, are untouched).

### Notes
- The CSV helper was checked with a throwaway script (12 cases); the web package has no test runner yet, so there is no committed unit test for it.
- A snapshot's stored file only exists while the server's file storage does (the same limit the other downloads have).

## 2026-10-29 - Server errors now say which request failed (investigating a failed vendor save)

### Investigating (not yet resolved)
- Saving the Olliix vendor with a Discontinued threshold of 10 on Railway returned "An unexpected error occurred." (a 500). Through the real service on SQLite the same save works (new `vendorConfigService.integration.test.ts`, sending the exact fields the edit form sends), and a read-through of the route, service and both repositories found no defect, so the cause is probably specific to the Railway database (the Postgres queries have never been run locally). The Railway log line is needed to name it; the change below makes that line useful.

### Changed
- `errorHandler` (`routes.ts`) now logs `Unhandled error on <METHOD> <path> [db code=... table=... column=... constraint=... detail=...]` followed by the stack, so a user's "unexpected error" can be found in the Railway logs by route, and a Postgres failure shows its error code and column. Row values are never logged. The message users see is unchanged.
- A request body that is too large or isn't valid JSON now returns its real 413 / 400 (codes `REQUEST_TOO_LARGE` / `INVALID_REQUEST`) instead of a generic 500.

### Tests
- New service-level test for saving, clearing and rejecting the discontinued threshold, and new error handler tests in `routes.test.ts`.

## 2026-10-28 - Settings > Features: saved Catalog views are now off by default

### Changed
- **Saved Catalog views are switched off until an admin turns them on.** New admin-only Settings > Features page with one checkbox per optional feature (so far only "Saved Catalog views"). While it is off: the Catalog's View bar is hidden, the page behaves as it did before views existed (it never loads views or applies a default), and every `/api/catalog-views` route refuses with 403 and the message "Saved Catalog views are turned off. An admin can turn them on in Settings > Features." Views people already saved are kept in the database and come back when it is turned on. Existing browsers keep their own column/filter choices either way. The change applies the next time a page is loaded or refreshed.
- The filter/sort summary line above the Catalog table is not part of the switch; it stays on.

### Added
- `domain/featureFlags.ts`: a small registry of app-wide on/off switches stored in `app_settings`, each with a default (off for anything not ready for everyone), plus `assertFeatureEnabled`. A future feature can ship the same way by adding an entry there and one checkbox in `FeaturesPage.tsx`. `GET /api/features` (any signed-in user) and `PUT /api/admin/features` (admin only; unknown names and non-boolean values are rejected; each change is written to the activity log as `FEATURES_CHANGED`). New repository methods `getAppSetting` / `setAppSetting` (SQLite and Postgres; the Postgres version is untested locally).

### Tests
- New `featureFlags.integration.test.ts` (default off, persistence, guard message, validation).

## 2026-10-28 - Catalog saved views (columns, filters, sort), shareable, with defaults

### Added
- **Saved views on the Miva Catalog page.** A new View bar above the toolbar lets you pick a saved view, "Save as new view" from your current setup, "Update view" (when a view you can edit has been changed), "Revert", and a "..." menu for Rename, Share with the team / Make private, Make this my default, and Delete. A view stores visible columns, column order and widths, the per-column filters, the sort, and the "Vendor brands only" switch. It does not store the search box (a one-off lookup you wouldn't want to carry into the next view).
- **Private by default, shareable.** Every view is private to its owner until they share it, after which every signed-in user can apply it. Only the owner or an admin can update, rename, share/unshare or delete a shared view; everyone else gets "Save as new view" to keep their own copy. Someone else's private view is reported as not found, even to an admin. Names are unique per owner (case-insensitive), at most 60 characters, and can't reuse a built-in name.
- **Defaults.** Anyone can set their own default view. An admin can set the team default (it must be a shared or built-in view). On page load the person's own default wins, then the team default; with neither, the page opens exactly as before, with the columns this browser last had. Unsharing or deleting a view clears every default pointing at it.
- **Built-in views** live in code (`BUILTIN_CATALOG_VIEWS` in `packages/shared/src/catalogView.ts`) and cannot be edited or deleted. Only "All columns" exists so far; add more there and everyone gets them without a migration.
- **Applying a view replaces everything** (columns, filters, sort, brand switch), never merges. A line above the table now states what is hiding rows ("Filtered by Vendor: Olliix | ...", "Sorted by ..."), and a note appears if a view filters on values the loaded snapshot doesn't contain, instead of silently showing an empty table. A filter on a hidden column still applies and still appears in that line. The dropdown shows "(modified)" once you change anything after picking a view.
- New tables `catalog_views` and `catalog_view_defaults` (migration 0014, SQLite and Postgres), repository methods, `catalogViewService.ts`, and routes `GET/POST /api/catalog-views`, `PATCH/DELETE /api/catalog-views/:id`, `PUT /api/catalog-views/default`. A view's settings are stored as versioned JSON (`version: 1`) and validated on write and on read (`parseCatalogViewConfig`), so a bad or future row is skipped rather than breaking the list, and adding editable columns later won't invalidate saved views.

### Notes
- The Postgres versions of the new queries are untested locally (same as the discontinued list); the SQLite path is covered end to end.
- The Catalog table height is now recomputed whenever the area above it changes size (the views bar, its name form, the filter line).

### Tests
- New `catalogViewService.integration.test.ts` (real SQLite: privacy, sharing, admin rights, names, defaults, cleanup on unshare/delete) and `catalogView.test.ts` (config validation).

## 2026-10-28 - Catalog: Vendor column

### Added
- The Miva Catalog page has a new **Vendor** column next to Brand. It shows the active vendor(s) whose brand list (Manage Vendors) contains the product's brand, matched case-insensitively. It uses the same column filter funnel as every other column, so filtering Vendor to "Olliix" shows every product under all of Olliix's brands (Beautyrest, Serta, True North by Sleep Philosophy, Woolrich, Sharper Image). A brand carried by two vendors shows both labels; a brand no active vendor carries is blank. Deactivated vendors are not shown.
- New `GET /api/vendors/brand-groups` (`listVendorBrandGroups`): each active vendor's label and brand names. Not admin-only, same exposure as `/vendors/active-brands`. The Vendor value is computed in the browser (`CatalogPage.tsx`), not stored anywhere.

### Notes
- Existing users' saved column order puts the new column at the end until they drag it or use reset order. Brand stays the source of truth: changing a vendor's brand list changes the Vendor column immediately.

## 2026-10-28 - Manage Vendors edit form no longer stretches past the screen

### Fixed
- Opening a vendor's edit form on Manage Vendors made the whole page wider than the screen, so the form needed horizontal scrolling and some fields (In-stock threshold, Timezone) were pushed out of view. The vendors table sizes itself to its widest unwrapped content, and the form's long hint paragraphs stretched it. The edit row's form is now wrapped in a zero-width, `min-width: 100%` container so it fills the row without affecting the table's sizing, and `.grid.cols-2` uses `minmax(0, 1fr)` columns (as the wider grids already did) so a long child can't force a column open. `ManageVendorsPage.tsx`, `styles.css`.
- Follow-up: the hint text under the fields still ran off the card and overlapped the neighboring column's hint, because every `td` is `white-space: nowrap` and the form inherited it. The form wrapper now sets `white-space: normal` so the hints wrap inside their columns.

## 2026-10-28 - Olliix discontinued items list (cumulative) and a per-vendor discontinued threshold

### Added
- **Upload the "Discontinued Items Notification" workbook** Olliix emails into the same Vendor Inventory Data box as any vendor file. It is recognized by its worksheet name and headers (never the filename), merged into a cumulative per-vendor list, and kept as a stored file of the new kind `discontinued_list`. It never becomes a run input. Each upload only adds or refreshes entries, so a later, shorter notification cannot un-discontinue an earlier item. The upload message reports how many were added, refreshed and skipped (no usable UPC). `discontinuedListParser.ts` (UPC is the key; item number, description, division, category and the Excel-serial discontinued date are kept), `discontinuedListService.ts`, `uploadService.uploadVendorFileAutoDetect`. Re-uploading an identical file is the usual duplicate warning.
- **Overlay on the daily feed:** a run for the list-driven vendor (currently only `olliix`, `DISCONTINUED_LIST_VENDOR_KEY`) loads its listed UPCs and passes them to the rule engine (`ReconcileOptions.discontinuedUpcs`). A feed row whose UPC is listed gets the phase "Discontinued (vendor list)" (shown in Run Review's Product phase column), so the existing Gobi rule applies: below the vendor's discontinued threshold it becomes NLA, at or above it follows the normal in-stock rule so it stays live while real stock remains. A phase the vendor's own file already supplied is never overridden.
- **Missing from the feed:** with a list, a live Miva product absent from the feed is proposed as NLA (a WARNING needing individual approval) only if its UPC is listed. Every other missing product keeps the original hard block (`MISSING_FROM_OLLIIX`). An empty list therefore changes nothing. Gobi is untouched: it never receives a list, so its "any missing product proposes NLA" behavior is as before.
- **Editable "Discontinued threshold"** per vendor on Manage Vendors (blank turns it off). The `vendor_configs.discontinued_threshold` column already existed (migration 0011) but could only be set by SQL. Validation: a positive whole number or null. Olliix is off until someone sets it; Cale's Gobi value of 10 is the suggested starting point.
- New table `vendor_discontinued_items` (migration 0013, both SQLite and Postgres), keyed by vendor and normalized UPC, with repository methods `upsertDiscontinuedItems`, `listDiscontinuedItems`, `listDiscontinuedUpcs`.

### Notes
- Match is on UPC only. The feed's item numbers carry a suffix the notification's lack (`BR54-0308N` vs `BR54-0308`), so item number is display only. Against the 2026-10-23 samples, 9 of the 36 listed items are in the feed (the BR54 throws, 127 to 1,786 units on hand) and 27 are not in it at all.
- A run reads the list as it stands when the run is created, so re-running an old file pair after the list grows can give different results. The phase text is stored on each row, so past runs stay explainable.
- The Olliix entry in `VENDOR_REGISTRY` was not touched, so the frozen fixture and its rule config hash are unchanged (asserted in a test).
- The Postgres version of the upsert and list queries is untested locally (no Postgres in the dev environment); the SQLite path is covered end to end.

### Tests
- New `discontinuedListParser.test.ts` (real notification file), `discontinuedList.test.ts` in shared (overlay and missing-from-feed rules), and `discontinuedList.integration.test.ts` (real SQLite: upload, refresh, never-removes, threshold edit, and a run).

## 2026-10-25 - DS_INV_MGT values 2 (no shopping feed) and 3 (hidden from the app)

### Added
- Dropship Inventory Management now understands four values (Cale's new Miva rules): blank = do not manage inventory (unchanged), `1` = manage dropship inventory (unchanged), `2` = manage inventory exactly like 1 but never push the product to the shopping feed, `3` = hide from the app entirely.
- **2:** stock status (IN STOCK / SOLD OUT / NLA) and restock message follow the normal rules, but availability and datafeed are always blank, shopping feed is always `Exclude`, and DS_INV_MGT stays `2` (never rewritten to 1, including when the product goes NLA or comes back). A product at 2 already set up this way resolves UNCHANGED; one that isn't is a normal CLEAN fix-up. A 2 counts as managed, so it never gets the "not tracked" warning. `managedValues.ts`: `computeProposedManagedValues(..., { feedExcluded })`, constants `DS_INV_MGT_NO_FEED` / `DS_INV_MGT_HIDDEN`; applied in both reconcile paths and the missing-from-file NLA proposal.
- **3:** a product set to 3 never becomes a run row: not matched, not "missing from vendor", not counted in the Miva brand total, and not in Run Review's "Show all Miva products". A vendor file row that can only match a hidden product is skipped silently instead of becoming an unmatched/blocked exception; if a visible product shares the identifier, the row still matches that one. Only products inside the vendor's brand scope can hide a vendor row. `reconcile.ts` (`excludeHiddenProducts`) and `runService.ts`.

### Notes
- Nothing in Miva is set to 2 or 3 yet. As of the 2026-10-25 export, 1,322 products have DS_INV_MGT 1 with shopping feed Exclude; until those are moved to 2 in Miva, the value-1 recipe (blank shopping feed) would clear their Exclude if a run ever changed them.
- Not yet built: the "do not sell" mark that writes 3 to Miva for an unmatched SKU's product.

### Tests
- New `dsInvMgt.test.ts` (13 tests).

## 2026-10-25 - Vendor exception report: warnings now export, and it carries every Run Review column

### Fixed
- The vendor exception report never contained warning rows, whichever boxes were ticked. `toVendorExceptionRows` (`packages/shared/src/reports.ts`) only looked at a WARNING row's warning codes, but the category lists held almost none of the warning codes the engine actually produces (only the Olliix date warnings), so every warning row was dropped. A row's reasons are now its warnings and blockers together, and new categories were added: "Miva status warnings" (`MIVA_NOT_DROPSHIP_TRACKED`, `MIVA_CURRENTLY_NLA`, `MIVA_MARKED_DISCONTINUED`, `MIVA_PARENT_INACTIVE`) and "Unrecognized product phase". The new `MISSING_FROM_VENDOR_PROPOSED_NLA` warning was also added to "Missing from vendor file", otherwise those rows (a hard block before the Gobi change) would have silently vanished from that category. Both new categories are ticked by default in the export menu.

- Run Review's new Product phase column (added earlier today) only had its header: the row cells were hardcoded and missing the matching cell, so every later cell shifted one column left (Decision text showed under Product phase, the Decision pill and buttons under Actions, and Actions looked empty). `RunReviewPage.tsx` now renders the phase cell whenever the column is shown.

### Changed
- The Excel (.xlsx) vendor exception report now opens as a real Excel table: blue header with filter/sort buttons, light-blue banded rows, frozen header row, and sized columns, and Total qty is stored as a number. `writeXlsx.ts` now writes a shared-strings table plus an `xl/tables/table1.xml` part (style `TableStyleMedium2`); with zero data rows it falls back to just a header row. CSV is unchanged. New `writeXlsx.test.ts`.
- The export now has every column Run Review shows, in the same order: `MIVA_PRODUCT_CODE, ITEM_NO, VENDOR_UPC, OUTCOME, CLASS, WARNINGS_BLOCKERS, TOTAL_QTY, CURRENT_STATUS, PROPOSED_STATUS, PROPOSED_RESTOCK, PRODUCT_PHASE, CHANGED_FIELDS, DECISION`, then `DESCRIPTION, DETAIL`. The old `STATUS` and `REASON` headers are now `CURRENT_STATUS` and `WARNINGS_BLOCKERS`. `sortForReview` is now generic so extra per-row fields (the decision) pass through.

### Tests
- New `vendorExceptionRows.test.ts`.

## 2026-10-25 - Gobi Heat: new report format and Product Phase (End of Life / Discontinued) NLA rule

### Added
- Gobi's revised inventory report (renamed headers, renamed worksheet, new `Product Phase` column with Active / End of Life (EOL) / Discontinued) now uploads. `gobiParser.ts` matches each logical column against a short, explicit alias list (case, spacing and punctuation insensitive, not fuzzy): ID = `Gobi Heat ID` / `Gobo Heat ID (internal use only)` / `GOBI SKU`, quantity = the old long `Remaining after reservations ...` header / `QTY Available`, phase = `Product Phase` (optional, so the old format still parses and is treated as all Active). The worksheet is found by the legacy name, a similar "main inventory" name, or the workbook's only sheet. A required column that matches no alias still fails the upload with a clear `REQUIRED_COLUMNS_MISSING` error rather than guessing.
- New NLA outcome for phase-aware vendors (opt-in per vendor via the new `discontinuedThreshold` rule setting; Gobi = 10). A row whose phase is End of Life or Discontinued with fewer than 10 units is now proposed as NLA instead of IN STOCK / SOLD OUT. At 10+ units it follows the normal stock rule (6+ in stock, 5 and under sold out) so a discontinued product stays live while real inventory remains. Active products are unchanged. Phase text is read by a tolerant normalized match (`productPhase.ts`: "End of Life (EOL)", "EOL", "discontinued" all work); an unrecognized phase value is treated as Active and flagged with the new `UNRECOGNIZED_PRODUCT_PHASE` warning.
- The standard NLA recipe (agreed with Cale): status `NO LONGER AVAILABLE`, availability / restock message / datafeed / DS_INV_MGT blank, shopping feed `Exclude` (`managedValues.ts`).
- New migration `0011_vendor_discontinued_threshold.sql` (Postgres and SQLite) adds `vendor_configs.discontinued_threshold`, set to 10 for Gobi and NULL (off) for every other vendor. `computeRuleConfigHash` only includes it when set, so every other vendor's rule config hash is unchanged.

### Changed
- A live Miva Gobi product that no longer appears in the vendor file used to be a hard block (`MISSING_FROM_VENDOR`). For phase-aware vendors it is now a WARNING row (`MISSING_FROM_VENDOR_PROPOSED_NLA`) that proposes the NLA values and can be approved individually; it can never be bulk-approved. A product Miva already shows as NO LONGER AVAILABLE is still quietly UNCHANGED, and vendors that have not opted in keep the original block.
- When a row is itself proposing NLA, the "Miva state" warnings (`MIVA_NOT_DROPSHIP_TRACKED`, `MIVA_CURRENTLY_NLA`, `MIVA_MARKED_DISCONTINUED`, `MIVA_PARENT_INACTIVE`) are skipped: a product already set up as NLA resolves UNCHANGED, and one that only needs its NLA fields tidied is an ordinary CLEAN change. Reactivation is unchanged: an NLA product the vendor now says should be live is still a WARNING needing individual approval, and approving it writes the full IN STOCK / SOLD OUT values (including DS_INV_MGT = 1 and a cleared shopping feed).

### Checked against real data (Gobi report 2026-10-24 vs Miva export 2026-10-25)
- 1,105 rows parsed (820 Active, 116 EOL, 169 Discontinued). Reconciliation: 85 CLEAN changes to NLA (62 live Discontinued/EOL products under 10 units plus 23 existing NLA products whose fields get tidied), 94 already-correct NLA rows UNCHANGED, 37 reactivation warnings for NLA products the vendor says are live, 8 missing-from-file warnings, 407 unmatched file SKUs still BLOCKED (`NO_MIVA_MATCH` / `UNKNOWN_MIVA_BRAND`), 1 duplicate-MPN block (fixed in Miva since the export).

### Run Review
- New "Product phase" column in Run Review, between the proposed restock and the Changed fields / Decision columns. It shows the vendor's own phase text per row (Active, End of Life (EOL), Discontinued) and only appears when the run's vendor file has a phase column (today only Gobi), so other vendors' runs look the same as before. Stored per row in the new `reconciliation_rows.product_phase` column (migration `0012_reconciliation_rows_product_phase.sql`, Postgres and SQLite); runs created before this change show no phase. `reconcile()` copies the vendor phase onto vendor-sourced rows in one place, and only when present, so every other vendor's row output is unchanged.

### Tests
- New `gobiNla.test.ts` (22 tests: phase parsing, NLA recipe, thresholds at 5/9/10, Active unaffected, old format, unrecognized phase, already-NLA UNCHANGED, reactivation warnings, missing-from-vendor behavior, config hash stability). `gobiParser.test.ts` and `vendorFileRegistry.test.ts` now cover the new report (1,105 rows, phase counts, detected as Gobi).

## 2026-10-19 — Reconciliation now respects Miva's built-in inventory tracking

### Added
- New `MIVA_BUILT_IN_INVENTORY_TRACKED` blocker code: when a vendor row genuinely matches a Miva product whose native "Track Inventory" flag is on *and* Miva's own stock count is a valid, non-negative number, the row is now blocked from approval instead of being silently proposed as a managed-field change. Reason: Cale occasionally stocks a product himself in his own warehouse and flips Miva's native tracking on for it -- while that's true, the vendor's dropship file must not drive it. It reverts to normal dropship reconciliation automatically once Cale depletes his stock and turns Miva's tracking back off (the check is purely data-driven off Miva's own flag, no manual toggle in this app). Row still appears in the output for visibility, same as every other blocked row, just not eligible for approval/push. Implemented in `packages/shared/src/reconcile.ts` (both the single-identifier and `upc-or-sku` dual-identifier match paths) and `packages/shared/src/types.ts`. Confirmed a no-op against the frozen bake-off fixture bundle, which has no `TRACK_INVENTORY`/`CURRENT_STOCK_LEVEL` columns at all.

### Changed
- Catalog page's "Stock level" column now shows "N/A" instead of a raw (often misleadingly `0`) number whenever Miva's native inventory tracking is off for that product, derived from the existing `trackInventory` flag already pulled from Miva. Removed the separate "Track inventory" Yes/No column since Stock level alone (a number vs. "N/A") now fully conveys that status. `packages/web/src/pages/CatalogPage.tsx`.

## 2026-10-16 — Fixed banner's "Switch connection" link overlapping the theme toggle

### Fixed
- The app banner's "Switch connection" link (flush right via `marginLeft: auto`) was sitting directly underneath the fixed top-right theme toggle button, in both light and dark mode, making it unreadable/hard to click. `ActiveSiteBanner.tsx` now reserves 72px of right padding to clear the toggle button.

## 2026-10-16 — Instructions cards and Settings changelog now start collapsed

### Changed
- The "how this page works" instructions card (`InstructionsCard.tsx`, used on every page) now defaults to collapsed on first visit instead of expanded -- a viewer who's never touched it before sees the compact "Instructions" button, not the full walkthrough. Anyone who has already explicitly expanded or collapsed it (localStorage per user per page) keeps seeing their own choice; this only changes the *first-ever* default.
- The Changelog section on the Settings page (`SettingsPage.tsx`) is now collapsible and also starts collapsed by default, same per-user-remembered pattern as the instructions cards.

## 2026-10-16 — Live/Dev banner colors swapped to green/red; admin quick-switch link

### Changed
- The app-wide `ActiveSiteBanner` and the batch-push email's own site banner now use green (`#16a34a`) for Live and red (`#dc2626`) for Development, matching the more conventional "green = safe, red = caution" reading -- the original red/slate pairing had Live in red, which read backwards to users. `ActiveSiteBanner.tsx` and `batchReportTemplate.ts`.
- Admins now see a "Switch connection" link on the right side of the app banner that jumps straight to Settings > Miva Connection; non-admin users don't see it, since only admins can change the active site.
- The sidebar's small "LIVE Miva store" / "Dev Miva store" pill (`App.tsx`'s `Shell`) was still using the old pairing (red for Live, green for Dev) and now reads the opposite of the top banner -- swapped its `clean`/`blocked` classes so it matches the banner (green for Live, red for Dev).

## 2026-10-16 — App-wide Live/Development banner

### Added
- A persistent, impossible-to-miss banner now appears at the top of every page's main content, naming which Miva site (Development or Live) every action on that page actually hits -- bright red "⚠ LIVE STORE" or slate "Development Store", with an icon and plain-language explanation. New `packages/web/src/components/ActiveSiteBanner.tsx`, mounted in `Shell` (`App.tsx`) above all page content, reusing the `activeSite` state `Shell` already tracked. Added after a real incident: the only prior indicator was a small pill at the bottom of the sidebar, easy to miss -- someone ran a catalog pull, saw a drastically different record count than expected, and didn't realize until after the fact they were looking at the other site.
- Uses fixed hex colors (`#dc2626` live / `#334155` dev), not the app's theme-adaptive `--red`/`--charcoal` tokens -- `--charcoal` flips to a *light* gray in dark mode, which would have made the Development banner's white text nearly unreadable (caught via a dark-mode screenshot check before shipping). Same color pairing as the batch-push email's own site banner, so the visual language for "which site" stays consistent between the email and the app, in both themes.

## 2026-10-16 — Email report: prominent Live/Dev banner, distinct CTA colors, per-section filter links

### Changed
- Batch push/rollback email now makes which Miva site it hit impossible to miss: a full-width colored banner (`#dc2626` bright red "⚠ LIVE STORE" / `#334155` slate "DEVELOPMENT STORE") sits right under the header, independent of the success/failure header color, and the subject line gets a leading "🔴 LIVE --" shout-prefix (instead of a trailing, easily-truncated "(Live)") so it survives inbox list truncation. `packages/server/src/mail/batchReportTemplate.ts`.
- "View Run" and "View Batch" buttons now use two visually distinct colors (charcoal `#333333` / brand red `#9d1c20`), matching the app's own existing two-sequential-action button convention (Run Review's "Approve all clean" vs "Generate batch").
- Each Clean/Updated/Warning/Skipped section now has a small "View these rows →" link that deep-links into Run Review pre-filtered to roughly that set: Clean/Warning map directly to `reviewClass`; Updated maps to `decisionStatus=APPROVED` (exactly the rows a generated batch locks and pushes); Skipped maps to `decisionStatus=PENDING,REJECTED` (everything not approved, matching how `skippedCount` itself is computed). `RunReviewPage.tsx` now reads `reviewClass`/`decisionStatus` query params once on first render to seed its filter checkboxes, so these are real, working deep links, not just decoration.

## 2026-10-16 — Idle-timeout sign-out, with a warning dialog; fixed stale-session UI

### Added
- Configurable idle-timeout sign-out: after N minutes of no mouse/keyboard/scroll activity, a warning dialog appears with a live countdown (fixed 60s) and a "Stay signed in" button; if it's not clicked before the countdown ends, the user is signed out (server session destroyed via the real logout call, not just a client-side state clear). New `packages/web/src/components/IdleTimeoutGuard.tsx`, mounted once in `Shell` (`App.tsx`) so it only runs for an authenticated session. Once the warning is showing, only the explicit button resets the timer -- incidental mouse movement near the dialog can't silently dismiss it.
- New Settings > Session Timeout page (`packages/web/src/pages/SessionTimeoutPage.tsx`) lets an admin set the idle-timeout minutes (5-480) app-wide. Backed by a new `app_settings` key (`idle_timeout_minutes`, default 30) via new `GET /session-config` (any signed-in user -- every browser needs this to run its own timer) and `PUT /admin/session-config` (admin-gated) routes.
- The login page now shows a one-line reason ("signed out after a period of inactivity" / "your session expired") when it was reached via an automatic sign-out, stashed through `sessionStorage` across the redirect and cleared immediately after being read once.

### Fixed
- Root cause of the reported "app goes stale after inactivity" behavior: the frontend's `AuthContext` only ever checked login state once, on page load -- if the session cookie expired (or was destroyed) while the tab sat open, the UI kept rendering as if still signed in until a manual refresh happened to notice. `packages/web/src/api.ts`'s request helper now dispatches a `session-expired` window event on any `401 AUTHENTICATION_REQUIRED` response, which `AuthContext` listens for to clear the signed-in user immediately, letting `RequireAuth` redirect to `/login` right away instead of silently breaking mid-session.

## 2026-10-16 — Fix: email report "Skipped" count exceeding total rows; post-login redirect back to the originally requested page
## 2026-10-16 — Fix: email report "Skipped" count exceeding total rows; post-login redirect back to the originally requested page

### Fixed
- Batch push/rollback email's "Skipped" stat could report a count larger than the run's own total rows (e.g. 13,203 skipped out of 6,841 total, seen on a real test push). Root cause: `skippedCount` summed `byReviewClass.BLOCKED + byDecisionStatus.PENDING`, but those two buckets overlap -- a BLOCKED row is always PENDING, and an UNCHANGED-but-undecided row is PENDING too, so both got double-counted. `packages/server/src/mail/sendBatchReportEmail.ts` now computes it as `total - APPROVED - APPROVED_WARNING_ACK`, the only partition of `byDecisionStatus` that's guaranteed not to overlap. New regression test in `sendBatchReportEmail.test.ts` reproduces the exact real-world numbers.
- Clicking "View Run" or "View Batch" in the email, while signed out in that browser, dropped the user on the Home page after logging in instead of the page they actually clicked through to. `RequireAuth` (`packages/web/src/App.tsx`) now passes the originally-requested path through `Navigate`'s `state.from`, and `LoginPage.tsx` redirects back to it (sanitized to a same-app relative path only, never an external URL) after a successful sign-in instead of always going to `/`.

## 2026-10-15 — Miva snapshot pulls now carry their source site; dropdowns filter to the active one

### Added
- New nullable `files.source_site` column (migration `0010_files_source_site.sql`, both Postgres and SQLite) recording which Miva site (Development or Live) a `miva_snapshot` file was pulled from via the API, captured from `getMivaActiveSite()` at the moment of the pull (`pullMivaSnapshotFromApi()` in `packages/server/src/miva/mivaProducts.ts`). Null for manually-uploaded files and anything pulled before this migration -- that history is genuinely unrecoverable, not backfilled.

### Changed
- Home page's and Catalog page's Miva snapshot dropdowns now only show an API-pulled snapshot while its own site is the currently active one (manual uploads always show, since they're not attributable to either site) -- previously an API pull from Development and one from Live were visually indistinguishable and both always listed together, so switching the active site risked running a reconciliation or browsing a catalog view against the wrong store's data without any warning. Visible snapshots also show a "· Dev" / "· Live" tag in the dropdown for clarity.

## 2026-10-15 — Batch push/rollback email reports

### Added
- Automatic HTML email report sent whenever a batch push or rollback to Miva finishes -- on success, partial failure, or full failure, for either the Development or Live site. Summarizes clean/updated/warning/skipped counts and a per-warning-code breakdown (not a full row dump), plus a capped sample of any failed rows, with "View Run" and "View Batch" links back into the app. Built with Resend; new server module `packages/server/src/mail/` (`resendClient.ts`, `batchReportTemplate.ts`, `sendBatchReportEmail.ts`), hooked into `pushBatchToMiva()` (`packages/server/src/miva/mivaApiPush.ts`). A failed or unconfigured email send never affects the push's own result -- it's swallowed and logged internally.
- New Settings > Email Reports page (`packages/web/src/pages/EmailReportsPage.tsx`) lets an admin change the recipient (defaults to `dev@delutti.com`) and turn the reports on/off entirely. Backed by two new `app_settings` keys (`report_recipient_email`, `report_enabled`) via new `GET`/`PUT /admin/report-settings` routes.
- New optional env vars (`.env.example`): `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `APP_BASE_URL` (used to build the run/batch links in the email). All optional -- leaving `RESEND_API_KEY` unset keeps the app in "no email" mode exactly as before.

## 2026-10-14 — Eastern-pinned timestamps everywhere

### Changed
- Extended the Eastern-pinned "ET"-suffixed timestamp formatting (added earlier today for Catalog/Run History/Run Review) to every remaining timestamp in the app: Home page's vendor-file and Miva-snapshot selectors, Activity Log, Audits & Reviews, and Batch Detail's "Created" line. Every timestamp in the app now consistently reads in Eastern time for all viewers.

## 2026-10-14 — Eastern-pinned timestamps, MIVA_PARENT_INACTIVE warning, Run Review toolbar cleanup

### Added
- New warning `MIVA_PARENT_INACTIVE`: a matched variant whose parent product (`parentCode` lookup against the Miva catalog) is inactive now carries this warning, even when the variant itself still shows stock. Triggered by a real case (a Serta plush heated throw variant) where every other variant of the family was NLA/discontinued and Cale decided to stop selling the whole line, even though this one variant still had stock -- previously there was no way to see that decision reflected in the review table. Computed in `reconcile.ts` via a `productCode -> MivaRawRow` lookup built once per run, checked against both the single-identifier and dual-identifier (upc-or-sku) match paths.
- Run Review's Warnings/Blockers column now renders each warning/blocker code as its own colored pill (amber for warnings, red for blockers) instead of one unreadable comma-joined string -- multi-warning rows are now scannable at a glance.

### Changed
- Catalog-pull and inventory-run timestamps (Catalog snapshot list, Miva Connection reference file, Run History, Run Review) now always render in `America/New_York` regardless of the viewer's own browser/system timezone, with a fixed " ET" suffix appended. Previously these used the browser's local timezone with no indicator of which zone was shown, so two people in different timezones viewing the exact same event (e.g. a catalog pull) would see different clock times with no label explaining why -- now everyone sees the same Eastern time for these shared business events.
- Run Review toolbar: removed "Approve all (blank tracked-flag only)" (confirmed unused, confusing) and all reject functionality (the toolbar's "Reject selected" and both per-row "Reject" buttons) -- an already-approved row can still be reverted via the existing "Reset to pending" control, which was judged sufficient. "Approve selected clean rows" is now hidden entirely (not just disabled/dimmed) until at least one row is selected. "Generate batch" switched from the same red/brand color as "Approve all clean" to the existing neutral `charcoal` button style, so the two steps of the review workflow (approve, then batch) are visually distinguishable instead of looking identical.

## 2026-10-13 — Delutti favicon

### Added
- App favicon (browser tab icon), from the Delutti brand favicon set (`favicon.ico`, `favicon.svg`, `favicon-16x16.png`, `favicon-32x32.png`) -- previously none was set. Files live in `packages/web/public/` (Vite's static-assets convention) and are linked from `index.html`.

## 2026-10-13 — Fix: Catalog stock-level/tracking columns blank on API pull; new Track inventory column

### Fixed
- "Pull latest catalog" populated the Stock level column with the Miva API, but every row came back blank even on products confirmed to have stock in Miva. Root cause: `product_inventory` is an on-demand column in Miva's JSON API (confirmed against the official docs), so it must be explicitly requested in `ProductList_Load_Query`'s `Filter` the same way `CustomField_Values:*` already is -- without it, Miva silently omits the field from every record rather than erroring. `mivaProducts.ts` now requests `["CustomField_Values:*", "product_inventory"]`.

### Added
- New "Track inventory" Catalog column: Miva's `product_inventory_active` flag (whether inventory tracking is turned on for this product), returned by the same `product_inventory` on-demand column fixed above. Informational only, like Stock level -- not used by matching/the rule engine, not pushed back to Miva. The manual-CSV-upload header (`TRACK_INVENTORY`) is an unconfirmed placeholder, same caveat as `ACTIVE`/`PARENT_CODE`.

## 2026-10-13 — Fix: sidebar LIVE/Dev badge not refreshing on same-page site switch

### Fixed
- Sidebar's "LIVE Miva store"/"Dev Miva store" badge only refetched on route navigation (`App.tsx`), so switching the active site on the Miva Connection page -- without navigating away -- left it showing the stale value until the admin left the page or hard-refreshed the browser. `MivaConnectionPage.tsx`'s `SiteSwitcher` now broadcasts a `miva-active-site-changed` window event right after a successful save, which the sidebar also listens for, so the badge updates immediately.

## 2026-10-13 — Catalog: CURRENT_STOCK_LEVEL column

### Added
- New "Stock level" column on the Catalog page, sourced from Miva's native `CURRENT_STOCK_LEVEL` field (on-hand stock quantity). Informational only -- not used by matching or the rule engine, and not pushed back to Miva (read-only, like Active/Product type/URL/thumbnail).
- Wired through the manual-CSV-upload path (`MIVA_HEADER_MAP` in `mivaCsv.ts`) end to end. The "Pull latest catalog" API path (`mivaProducts.ts`) also populates it, but the Miva JSON API field name (`product_inventory`) is an unconfirmed guess pending verification against a real `ProductList_Load_Query` response -- same caveat already flagged on the `active` field.

## 2026-10-13 — New safety net: MIVA_MARKED_DISCONTINUED

### Added
- Third warning alongside `MIVA_NOT_DROPSHIP_TRACKED` and `MIVA_CURRENTLY_NLA`: a genuine match now also forces `WARNING` when Miva's *status* field (`simpleInventory`) already says "NO LONGER AVAILABLE" -- independent of the tracked-flag field, since a product can be properly tracked (`"1"`) and still have this status set separately (by hand, or mid-transition). Previously such a row resolved `CLEAN` -- eligible for "Approve all clean" -- with no indication Miva already showed it discontinued. Found by Darren asking whether a specific example (a blank-tracked-flag product he'd seen reactivated) was the only scenario this app catches; it wasn't.

## 2026-10-13 — Run Review: "Show all Miva products" browsing toggle

### Added
- New Run Review checkbox, "Show all Miva products": fills in every brand-eligible Miva product this run's reconciliation has nothing to say about -- not matched, not already flagged "Missing" -- almost always because its tracked flag is blank. Previously completely invisible (deliberately excluded from the real "missing from vendor" scan to avoid flooding it before the tracked-flag backfill). New matchOutcome `IN MIVA - NOT TRACKED` ("Not tracked" in the UI), shown with the same full current-value detail as any other row.
- Computed on demand (`listUntrackedBrandRows` in `runService.ts`), never persisted to `reconciliation_rows` -- purely a browsing aid. These rows are always `UNCHANGED` and never eligible for approval, so there's no path for one to end up in a batch. Deliberately kept separate from the still-open question of whether this population should ever become real, actionable "missing" rows -- that's parked pending a live walkthrough, not decided by this toggle.
- Verified against real production data that every brand-eligible Miva product is accounted for exactly once across Matched / Missing / Not tracked / already-referenced-by-a-duplicate-blocked-row, reconciling exactly to the existing "Miva catalog (this brand)" summary count.

## 2026-10-13 — New vendor match strategy: UPC + SKU together ("upc-or-sku")

### Added

**Dual-identifier matching**
- New `matchStrategy` option, "Both (UPC + SKU)", alongside the existing UPC-to-GTIN and SKU-to-MPN. Checks a vendor row's UPC-to-GTIN and SKU-to-MPN independently rather than picking one identifier pair for the whole vendor: whichever one resolves to a confident, unique, brand-eligible Miva product is used (so a blank or stale value in either column doesn't lose the row); if both resolve and agree, nothing changes; if both resolve to two *different* products, the row is hard-blocked with a new `IDENTIFIER_MISMATCH` code rather than silently trusting either one. A uniquely-resolving identifier can also disambiguate the *other* identifier when it's ambiguous (e.g. a UPC duplicated across two Miva products) -- if only one of the ambiguous candidates also matches the SKU, that one wins instead of staying blocked.
- Vendor-file-side duplicate detection and the "missing from vendor" scan both now consider both identifiers independently for a "both"-strategy vendor: a row can be blocked for a duplicated SKU even with a unique UPC (or vice versa), and a Miva product only counts as missing from the vendor's file once neither its GTIN nor its MPN appears anywhere in it.
- Implemented as a fully separate code path (`reconcileDual` in `reconcile.ts`) rather than a refactor of the existing single-identifier matching, which is exercised byte-for-byte by the frozen bake-off fixture bundle -- zero behavior change for any vendor still on a single-identifier strategy.
- Olliix's parser now also populates `skuRaw` from its "Item No" column (confirmed to correspond to Miva's MPN field) -- previously display-only, needed for this vendor to actually use the new strategy. Verified against a real production Olliix file + Miva snapshot locally: identical match/missing/duplicate counts to the existing UPC-only strategy, zero identifier mismatches found.
- Manage Vendors: a vendor configured via the generic CSV/XLSX form can now specify a second identifier column when "Both" is selected.

## 2026-10-12 — Run Review: summary stat, filter-row cleanup, source tooltips, NLA rename

### Added
- New Run Review summary tile, "Miva catalog (this brand)": total Miva rows under the vendor's brand allowlist regardless of tracked flag/active status, computed by re-reading the run's stored Miva snapshot -- a denominator independent of what the run actually matched or missed.
- Tooltips on every Review class and Decision filter checkbox (previously zero on Decision, and Review class only had one combined tooltip on the "Class" column header). Added the four Decision states (Pending/Approved/Approved (ack)/Rejected) to the in-app Glossary -- a real content gap before, not just a discoverability one.
- Tooltips on the Item No and UPC/SKU column headers explaining their source varies by row (vendor file for a Matched row, Miva's own GTIN/MPN for a "Miva only" row with no vendor counterpart).

### Changed
- Removed the standalone "Changed only" checkbox -- verified in `reconcile.ts` that it's mathematically identical to "Review class = CLEAN or WARNING" (every BLOCKED/UNCHANGED row is `changed: false`, every CLEAN/WARNING row is `changed: true`), so folding it into the Review class checkboxes (now defaulting to CLEAN+WARNING checked) loses no capability.
- Collapsed the Decision filter from 4 checkboxes to 3 (Pending/Approved/Rejected) -- "Approved" now covers both `APPROVED` and `APPROVED_WARNING_ACK` as a filter, since reviewing whether a row needed warning acknowledgement isn't a distinction anyone filters by day to day. The underlying statuses, and `setRowDecision`'s enforcement of them, are unchanged -- this only simplifies the filter.
- Renamed "NLA (Miva only)" to "Miva only" throughout Run Review (Outcome column, Match filter, summary tile). "NLA" was being used for two different things on the same page -- this match-outcome label, and the literal value of Miva's Dropship Inventory Management field (what `MIVA_CURRENTLY_NLA` checks) -- now it means only the latter. Also matches the wording Legacy Comparison already used for this same concept.

## 2026-10-09 — DS_INV_MGT tracked-flag safety nets, Legacy Comparison fix

### Added

**DS_INV_MGT tracked-flag safety nets**
- Root-caused the overnight matching regression (Gobi/K&H/TechNiche matching zero products): `runService.ts` was silently discarding every Miva row with a blank `DROPSHIP_INVENTORY_MANAGEMENT` field *before* matching ever ran, so a vendor's genuine match against one of those rows looked identical to "doesn't exist in Miva at all." Confirmed via a full catalog export that the Live store's tracked flag is in fact blank on almost everything except the new Acme Test Brand vendor's products -- a real data gap from the recent field rename, not a code bug.
- The blank-flag pre-filter is removed; the full Miva catalog now reaches the matching engine. Two new warning codes instead catch the cases that actually need a human's attention: `MIVA_NOT_DROPSHIP_TRACKED` (a genuine match against a blank-flagged Miva product -- forces `WARNING`, never silently `CLEAN`, so it can't be swept up by "Approve all clean") and `MIVA_CURRENTLY_NLA` (a genuine match against a product already marked discontinued in Miva -- also forced to `WARNING`, so a vendor still shipping something you'd written off can't silently reactivate it). The "missing from vendor" review-required scan still excludes blank-flagged products, so this doesn't flood Run Review with thousands of fake "missing" rows for the untracked majority of the catalog.
- New dedicated bulk action on Run Review, "Approve all (blank tracked-flag only)", for clearing the one-time backlog this surfaces -- it only sweeps rows whose *sole* warning is the blank flag; anything with a second warning mixed in (date conflicts, warehouse mismatches) still requires individual review, same as every other warning today.
- Repopulating the Live store's historical tracked-flag data was deliberately left out of the app -- it's a one-time Miva-side cleanup (native product import), not an ongoing rule worth building into the most safety-critical code in the app.

**Legacy Comparison dropdown fix**
- Root-caused "Select legacy audit" showing no options after a successful-looking upload: `AuditsReviewsPage.tsx`'s run list and legacy-file list were both fetched with no error handling at all -- any failed request left the dropdown silently empty with zero feedback. Both now surface failures through the page's existing error banner instead of failing silently.

## 2026-10-09 — Acme Test Brand and TechNiche vendors backfilled, plugin files now ship via git

### Added
- New migration (`0009_acme_test_and_techniche_vendors.sql`, both DB drivers) backfills two vendor_configs rows that previously only existed as live rows created through the Manage Vendors UI on the local dev database, so they now reach every environment including production: `acme-test` ("Acme Test Brand", a synthetic simple-CSV test vendor matching the 10 Acme Test Brand products imported into the live Miva store, UPC/Description/Quantity columns), and `techniche` (relabeled "TechNiche International (Occunomix)" -- its `plugin_filename` actually parses Occunomix's UTF-16LE/tab-delimited export, not a real TechNiche file; it's a placeholder with no matching inventory until TechNiche's real file is available).
- Vendor parser plugin files (`vendor/pluginLoader.ts`) previously had to be copied onto a server's filesystem by hand. New `vendor/seedPluginFiles.ts`, called on every boot from `migrate.ts`, copies any `.js` file checked into the new `packages/server/vendor-plugins-seed/` directory into the runtime plugins directory, skipping files that already exist there. `occunomix.js` is the first file seeded this way; Dockerfile now copies `vendor-plugins-seed/` into the runtime image. Lets a plugin ship through a normal git push + deploy instead of manual server/volume access.

## 2026-10-08 — Home page name finalized, live Miva credentials, Dev/Live indicator, selective Clear Data

### Added

**Dev/Live Miva site indicator**
- A colored pill in the sidebar (above the user email/Sign out) now always shows "Dev Miva store" (green) or "LIVE Miva store" (red), refetched on every navigation. Exists so it's never ambiguous which store pull/push actions are about to hit, especially now that real Live credentials are configured.

**Live Miva credentials wired up**
- `MIVA_STORE_URL_LIVE`/`MIVA_STORE_CODE_LIVE`/`MIVA_API_TOKEN_LIVE`/`MIVA_API_SIGNING_KEY_LIVE` populated in both Railway and local `.env`, using the `_LIVE`-suffixed credential scheme already built on 2026-10-04. Removed the now-fully-dead `MIVA_ENVIRONMENT` env var (confirmed zero remaining runtime reads) from both.

**Selective Clear Data**
- Root-caused a real gap: Clear Data only ever deleted a Miva catalog file if it had been used to start a run that got deleted -- a snapshot pulled/uploaded on the Catalog page but never used in a run was invisible to it entirely. Confirmed live against this project's own dev data (2 orphaned catalog files, ~5MB, previously unreachable by any Clear Data scope).
- Replaced the single `beforeDate` clear with a `ClearDataScope` (`runHistory` + optional `runHistoryBeforeDate`, `catalog`, `activityLog`), implemented identically in both `sqliteRepository.ts` and `postgresRepository.ts`. Run-history deletion runs first within the same transaction so the catalog category's "still referenced?" check only ever sees rows that survive the same clear -- a catalog file a kept run still points at is never deleted even when Catalog is selected.
- Activity Log is now a clearable category, but deliberately excluded from "Clear all" and requires explicitly checking it under "Choose what to clear" (with an on-page warning) -- it's the audit trail of who cleared what, including past clears, so it shouldn't be erasable by accident. The clear action itself is always re-logged as a fresh entry afterward, even when it just wiped the table being written back into.
- `ClearDataPage.tsx` redesigned: radio between "Clear all" (run history + catalog, all runs, never the log) and "Choose what to clear" (per-category checkboxes, with the before-date filter now scoped specifically to Run History instead of being a page-wide mode).

### Changed
- Resolved the temporary "Home" vs "Run Reconciliation" owner-decision switcher (live since 2026-09-23) by permanently naming the page **Inventory Update** -- chosen over "Run Reconciliation" because "reconciliation" is internal jargon a new warehouse employee won't know, and over plain "Home" because it tells a first-time user what the page actually does, consistent with the 2026-09-24 login-tagline change that already reframed the app around "updating inventory" rather than "reconciliation" for the same reason. Removed `HomeLabelContext.tsx` and the preview switcher UI/CSS now that the decision is final; sidebar nav, page heading, and icon (`RefreshCcw`) are hardcoded. The underlying "reconciliation" terminology used on Run History/Run Review and the "Start Reconciliation" action were left as-is -- out of scope for this naming decision.

## 2026-10-07 — Catalog Active/Parent Code/brand filter, Miva site-switch safety, Settings version/changelog/activity log, column reordering

### Added

**Miva Catalog: Active, Parent Code, and a default vendor-brand filter**
- Added `active` (Miva's native per-product flag, rendered as Yes/No to match Miva's own display) and `parentCode` (custom field `customfields`/`parent_code`, confirmed against the dev store) end-to-end: `MivaRawRow`/`MivaCatalogRow` types, `MIVA_HEADER_MAP` (optional physical headers), `mivaProducts.ts`'s `toPhysicalRow()`, and new `ColumnDef` entries in `CatalogPage.tsx` positioned Image → Parent Code → Product Code → Active.
- New `GET /vendors/active-brands` endpoint (not admin-gated, brand names only -- same non-sensitive precedent as `/vendors/summary`) backing a new "Vendor brands only" toggle on the Catalog page (default on, persisted), which filters the catalog to only the brands configured on currently-active vendors.
- Catalog columns can now be dragged (via the header label) into any order, persisted to `localStorage`; a "Reset column order" button in the Columns menu restores the built-in default order.

**Miva Connection: site-switch safety + reset-dev-products changes**
- `SiteSwitcher`'s radios no longer apply instantly -- selecting Development/Live now stages a pending choice that only takes effect after clicking Save and confirming via `window.confirm()` (root cause of a real incident: the active site was accidentally left on Live, which silently broke the Catalog page's "Pull latest catalog" button since only Development has credentials configured).
- "Reset dev site products" merged into the same card as the site switcher and now only renders while Development is the actual (saved) active site, instead of being a separate always-visible card with a "switch to Development" message. Its reference-file upload is now a scoped drag-anywhere dropzone (heading through the upload box) instead of only the small upload control.

**Settings: version number, changelog, and a dedicated Activity Log page**
- New `app/packages/shared/src/releaseNotes.ts` (`RELEASE_NOTES`), a short plain-language list for end users, rendered on the Settings page alongside a date-derived version number (`RELEASE_NOTES[0].date` reformatted `YYYY.MM.DD`) and the existing commit-hash "Build" line. Served via new `GET /release-notes` (not admin-gated). Backfilled with one entry per `CHANGELOG.md` date back to the 2026-09-18 initial release.
- Activity Log split out of Audits & Reviews (where it was an admin-only tab easily mistaken for the page itself) into its own page/route (`ActivityLogPage.tsx`, `/settings/activity-log`), reached via a new admin-only Settings tile. Audits & Reviews is back to being just Legacy Comparison, no tabs.
- Every Settings sub-page (Manage Users, Manage Vendors, Clear Data, Miva Connection, Activity Log) now has a consistent "Back to settings" link, placed as its own card between the instructions card and the main content.

## 2026-10-04 — Dropship Inventory Management field, tracked-only filtering, Miva site switcher, dev reset

### Added

**`DS_INV_MGT` field rename and real three-value logic**
- Renamed the Miva custom field previously tracked as `dp_inv_rpt` ("Show in Darren Inventory Report (1)") to `DS_INV_MGT` ("Dropship Inventory Management"), per the business's updated field spec: `1` = Tracking Inventory, `NLA` = No Longer Available, blank = Not tracking. Renamed the internal identifier (`reportFlag` → `dsInvMgt`) and every CSV header/label end-to-end (Miva field map, physical/legacy/batch CSV headers, UI labels on Catalog/Run Review/Audits & Reviews).
- `NLA`/blank are business-set states in Miva the app only ever reads, never writes — `computeProposedManagedValues` still always proposes `"1"` for both IN STOCK and SOLD OUT, functionally unchanged from before the rename.

**Tracked-only Miva row filtering**
- A run's Miva snapshot is now filtered to only `DS_INV_MGT`-tracked products (non-blank) before reconciliation, cutting the working set down from the full ~8,000+ SKU catalog to the ~5 vendors actually managed. The stored `miva_snapshot` file itself is untouched (full catalog, for audit/legacy tooling) — only what reaches `reconcile()` and `reconciliation_rows` is scoped. Confirmed via Miva's own docs that custom-field server-side filtering isn't available today; this is a client-side filter in `runService.ts`, not a smaller Miva API pull.

**Dev/Live Miva site switcher**
- New Settings > Miva Connection page: switches which Miva store's credentials are active (`MIVA_STORE_URL`/etc. for Development, new `_LIVE`-suffixed vars for Live, placeholders until that store exists) via a DB-backed `miva_active_site` setting (`app_settings`), not an env var.
- Unified the production-push confirmation gate (`resolveMivaPushEnvironment`) with this same setting, retiring the separate `MIVA_ENVIRONMENT` env var — previously two independently-set values that could drift out of sync (the exact bug class a prior incident already flagged); now one switch drives both which credentials are used and whether a push requires confirmation.

**Dev site product reset**
- New "Reset dev site products" action on the same Settings page: uploads a reference CSV (seeded from `Vendors/dev-miva-products-reset.csv`) and pushes it wholesale to Miva via the same `Product_Update`/verification machinery as a real batch push, restoring the dev store to a known-good baseline. Hard-gated to the Development site unconditionally — no confirmation override can make it reach Live.

## 2026-09-24 — Full UX audit pass, Run Review layout fixes, and deployment prep

### Added

**Full UI/UX audit pass** (completing the deferred findings from the prior session's focused pass)
- Import-status pills (`GENERATED`/`DOWNLOADED`/`API_PUSH_SUCCEEDED`/etc.) now have plain-language tooltips everywhere they're shown (Run History, Run Review, Batch Detail), consolidated into a shared `IMPORT_STATUS_TOOLTIPS` map (`lib/format.ts`). Batch Detail's import status is now a color-coded pill matching the other pages instead of plain text. Run-status pills (`validating`/`normalizing`/etc.) similarly tooltipped.
- Manage Vendors: inline explanations added for Match strategy, In-stock threshold, and Timezone fields (previously unexplained settings with real reconciliation-logic consequences); vendor key immutability now a bold warning instead of easy-to-miss inline text; vendor table shows humanized labels and actual brand names instead of raw enums/counts; deactivate confirmation now states the actual consequence.
- Run Review: Outcome column/cell now shows "Matched"/"NLA (Miva only)" consistently instead of a raw enum in the table body; tooltips added for the rule/config hash, the vendor exception report's purpose, the Legacy Comparison link, and the "Changed fields" column.
- Terminology unified on "snapshot" (was a mix of "snapshot"/"export" for the same Miva catalog file across pages). Duplicate-file upload warning now explains why it matters and names the dropdown to use instead.
- Clear Data's storage-alert section now says where the resulting banner appears; "Everything" option relabeled and visually flagged. Manage Users: Admin vs. Member permissions now explained. Catalog's remaining column headers tooltipped. Run History shows empty-state copy instead of a blank grid. Login page tells a new hire to ask an admin for an account.
- The two temporary owner-decision switchers' on-page copy reworded from "(tell me which one to keep)" to "(preview -- pending final decision)" since the original phrasing read like an internal note left in the shipped UI; the switchers themselves are unchanged, still pending Cale's review.

**Run Reconciliation icon + sidebar polish**
- Wired an icon (`RefreshCcw`) to the "Run Reconciliation" preview label, switching automatically with the Home/Run Reconciliation toggle, in both the sidebar nav and the page heading.
- Sidebar nav and all page-heading icons made bolder and larger; sidebar widened so "Run Reconciliation" and "Audits & Reviews" no longer wrap; brand subtitle resized to match the logo's width exactly.
- Run History and Settings page headings were missing their icon (inconsistent with every other page) — added, matching their sidebar entries.
- Dark mode toggle moved from the sidebar footer to a fixed icon button in the top-right corner of every page.
- Login page tagline reworded to lead with updating inventory ("Update your Miva store's inventory using vendor stock files") rather than reconciliation, since that's the app's actual point from a user's perspective.

### Fixed
- **Run Review page's row table stuck at a fixed 400px height regardless of screen size** — root cause: the fill-the-viewport height calculation ran once before the run/summary data finished loading (the page shows a "Loading..." fallback first, so the table wasn't in the DOM yet), then never recomputed afterward. Now recomputes whenever the run/summary/batches data changes.
- **The same fill-the-viewport technique (also used by Run History, Miva Catalog, and Activity Log) didn't react to the Instructions card being collapsed/expanded**, since that changes page layout without resizing the window or visibly resizing `document.body` (pinned to `min-height: 100vh`). `InstructionsCard` now dispatches a synthetic `resize` event on toggle, fixing this for all four pages at the source.
- Run Review's trailing "Back to run history / Legacy comparison" links were forcing an extra scroll below the now-taller table; moved above the table as a breadcrumb (matching the pattern already used on Manage Vendors/Users) so nothing sits below the auto-fitting table anymore.

### Deployment
- Restored `Dockerfile` (deleted during troubleshooting) with its one Railway-incompatible line removed -- Railway rejects the Docker `VOLUME` instruction and expects a Railway Volume configured separately in its dashboard instead. Deploy is otherwise blocked on Railway usage credits resetting.

## 2026-09-23 — CozyWinters brand restyle, dark mode, icon pass, and novice-usability UX pass

### Added

**Brand restyle + dark mode**
- Full re-theme around the CozyWinters brand (colors pixel-sampled from the actual logo files), replacing the generic blue admin-tool palette. New CSS custom-property token set (`styles.css`) covers light and dark themes, including re-tokenized status colors, surfaces, and shadows.
- Dark mode with a sidebar toggle: detects OS preference on first visit, persists an explicit user choice to `localStorage`, and applies before first paint (no flash-of-wrong-theme). Brand logo swaps to the dark variant automatically.
- Adopted `lucide-react` as a real dependency (replacing an initial hand-drawn-SVG icon set) and added icons across the whole app: sidebar nav, Settings tiles (3-across grid with icon badges), section headings, primary action buttons, non-tabular status badges, and shared components (`UploadBox`, `InstructionsCard`, `DataSizeAlert`, new `ErrorBanner`). Deliberately left dense per-row table pills and config forms icon-free.
- Zebra-striped table rows (`tbody tr:nth-child(even)`) app-wide for readability on large tables.
- Temporary owner-decision switchers (Home page name: "Home" vs "Run Reconciliation"; Catalog Data layout: Tabs vs Side-by-side) — still live pending a final call, not yet removed.

**Novice-usability pass** (informed by a full audit of every page for a first-time employee with no inventory-domain knowledge)
- Centralized friendly error messages (`lib/errors.ts`) — removed raw `CODE: message` strings shown to users in several places.
- Run Review: tooltips on the Class/Outcome columns and the "(frozen)" decision suffix explaining what they mean and why BLOCKED rows have no action buttons. Confirmation dialogs added to "Approve all clean," "Reject selected," and "Generate batch" (previously zero friction on actions affecting many rows at once).
- Batch Detail: confirmation dialog before a live Miva push (states target and destination); tooltips on the four "Mark ..." import-outcome buttons.
- Vendor/user deactivation now requires confirmation (vendor deactivation previously had none, despite being unreversible from the UI).
- Humanized raw enum values shown in the UI (Audits & Reviews' class filters/pills and Activity Log actions/entities; previously showed constants like `UNEXPLAINED_DIFFERENCE` directly). Added GTIN/MPN column tooltips on the Catalog page.
- New in-app Glossary (sidebar "?" button) defining the ten most-used domain terms in plain language; one-line orientation copy added to the Login page (previously had none); Home page instructions extended to describe the full workflow instead of stopping after "start reconciliation."
- `InstructionsCard`'s collapsed/expanded state is now remembered per user instead of per browser, so one person collapsing it on a shared machine no longer hides it from the next person who signs in there.

**Batch Detail page restructure**
- Vendor added to the top summary strip (previously showed Run/Import status/Created only, with no indication of which vendor the batch belonged to).
- "Push to Miva via API" and the CSV downloads are now tabs in one card instead of two separately stacked cards, defaulting to the API tab (the recommended path). "Import outcome" and "Post-import verification" moved under the CSV tab, since both are artifacts of the manual-import path — an API push already reports its own pushed/failed/verification-mismatch counts. "Immutable generated files" heading simplified to "Downloadable files."
- Instructions/wording pass on Home, Run History, and Batch Detail to remove phrasing that implied one action (e.g. "generate a batch," "open a batch") automatically performed a separate one (e.g. "send to Miva," "push via API").

### Fixed
- **Crash on opening any run whose summary lacked `byMatchOutcome`** (`Cannot read properties of undefined`, blanking the whole page) — root cause was a stale compiled server build that predated the `byMatchOutcome` field already present in source; fixed by rebuilding `packages/server`. Added defensive optional-chaining around the run-summary stat grid regardless, so a similar mismatch degrades to showing `0` instead of crashing.

## 2026-09-22 — Batch push status tracking, Run History/Run Review overhaul, Legacy comparison detail, and Vendor Exception Report

### Added

**Batch import status now tracks Miva API pushes automatically**
- A batch's Import Status updates itself when pushed to Miva (`API_PUSH_SUCCEEDED` / `API_PUSH_FAILED` / `API_PUSH_PARTIAL_FAILURE`) instead of requiring a manual "Mark..." click afterward. A rollback push no longer changes Import Status at all — it's tracked separately via a new "rolled back" badge, since a rollback restores prior values rather than reporting on the batch's own import.
- One-time backfill script (`backfillImportStatusFromPushHistory.ts`) to correct batches that were pushed before this shipped, using their existing Activity Log entries.

**Run History and Run Review page overhaul**
- Runs and Batches tables now cross-link both ways (a run shows its batch + batch status; a batch shows its run), with aligned, `Columns`-consistent formatting between the two tables (shared pixel widths via `table-layout: fixed`, matching pill styling for every status column).
- Sidebar's "Run History" highlight now correctly stays active on a run's detail page and a batch's detail page, regardless of which page you navigated in from.
- Run Review: added Vendor to the run info card; split the "Matched" stat into a true `matchOutcome: MATCHED` count and a separate "NLA (Miva only)" count (previously blended non-blocked rows together, which didn't line up with any real-world reference count); added a "Matched"/"NLA" filter toggle.

**Legacy Comparison "Differences" report (Audits & Reviews)**
- Full field-level review table (previously just pass/fail counts): grouped column headers + tooltips naming each value's true source (vendor file / Miva / calculated / legacy file), a per-row "Vendor + Miva" vs. "Miva only" origin badge, an expandable per-row detail panel comparing Miva's current value / our calculation / the legacy file side by side (with mismatches highlighted), and a `Columns` show/hide menu matching the Miva Catalog page's pattern.
- Traced and fixed a real data gap surfaced while building this: a vendor UPC duplicated across two rows in the vendor file was silently "spending" the Miva lookup before being blocked, making that product invisible to both the Matched and NLA counts with no record anywhere it needed review.

**Vendor Exception Report**
- New exportable report (CSV or Excel) from Run Review, for sending back to a vendor to get exceptions clarified — separate from the existing internal batch exception CSV, which mixes every blocker/warning reason (including Miva-side-only issues that aren't the vendor's problem) and only exists after a batch is generated.
- Checkbox-selectable categories (duplicate UPC/SKU, missing/invalid identifier, missing/invalid quantity, missing-from-vendor/NLA candidates, data warnings; "unmatched in Miva" available but off by default since it's usually not a vendor error). Duplicate-UPC rows list their sibling row(s) directly in a `DETAIL` column. Includes Miva's current status per row.
- Minimal, dependency-free `.xlsx` writer (`writeXlsx.ts`, built on the same `jszip` already used to *read* `.xlsx` files) — no new library needed for Excel export.

### Fixed
- `getRunSummary` now also reports `byMatchOutcome`, needed for the Matched/NLA split above (previously only `byReviewClass`/`byDecisionStatus`).

## 2026-09-20 — Audits & Reviews page, storage cleanup + alerting, and page-wide UX pass

### Added

**Audits & Reviews page**
- New dedicated page (`/audits`) for one-time/periodic checks that don't belong in the regular reconciliation workflow. Legacy comparison (upload + run + results) moved here from the run detail page, with a run picker so it works standalone instead of requiring entry from a specific run.
- Structured for future audit types to be added alongside legacy comparison without a redesign.

**Admin: Clear Data**
- New Settings tool to permanently delete old runs and everything generated from them — reconciliation rows, decisions, batches, legacy comparisons, post-import verifications — plus the uploaded/generated files that become orphaned as a result, both the DB rows *and* the files on disk (nothing previously cleaned up files on disk at all).
- Two modes: clear everything (fresh-install reset) or clear runs created before a chosen date (periodic cleanup). A live preview shows exact counts and disk space before anything is deleted.
- Type-to-confirm safety gate (must type `DELETE`), backed by a server-side confirmation requirement as a second gate. Every clear is recorded in the audit log. Users, vendor configuration, and the audit log itself are never touched.
- Correctly handles files shared across multiple runs (via the checksum-dedupe upload flow) — a file is only deleted once nothing else still references it.

**Storage-size alert**
- Global, collapsible banner (visible on every page) warning that stored data has crossed a configurable size threshold — admins get a direct link to Clear Data; other users are told to ask an admin.
- Threshold (default 250,000 reconciliation rows or 500MB of files) is admin-configurable from the Clear Data page, with a one-click "Reset to default."

**Admin: edit users**
- Manage Users now supports editing a user's email, display name, and password in place, in addition to the existing role/active-status controls.

**Activity log**
- Admin-only browser for the `audit_log` table, which was previously written on every significant action but never surfaced anywhere in the UI. Lives on its own tab on the Audits & Reviews page (separate from Legacy comparison), with its table sized to fill the available viewport height — adapting to monitor size and to the instructions card being expanded or collapsed, same as Run History and Miva Catalog.

**Vendor onboarding: .xlsx support for "simple CSV" vendors**
- A dynamically-configured vendor (Manage Vendors → simple CSV column mapping) now accepts either a plain CSV or an `.xlsx` workbook for its inventory file — the parser detects which one it got from the file's own bytes (the zip "PK" signature), never the filename, so nothing about vendor setup changes.
- Verified end-to-end against the real upload/auto-detect pipeline with a temporary dummy vendor: a matching `.xlsx` parsed correctly (`rowCount` and detected vendor both correct) and one missing a mapped column was correctly rejected with the same `REQUIRED_COLUMNS_MISSING` message the CSV path already gives. No real vendor has needed this yet — first real use should still get a quick sanity check (row count matches the source file) the way any new vendor onboarding would.

**Page-wide UX pass**
- Every page now has a collapsible "Instructions" card explaining what the page does and how to use it — collapsed state remembered per page (per browser).
- Run History's Runs/Batches tables now scroll independently within a fixed page height instead of one long page scroll; copy expanded to explain what a run vs. a batch actually is.
- Miva Catalog: added a "Pull latest catalog" button (previously only available from Home); MPN added to the free-text search; fixed a bug where per-column filter dropdowns appeared to silently fail to open for *every* column (not just high-cardinality ones) due to the header clipping its own popover; capped filter dropdowns to 200 rendered values for near-unique columns (GTIN, MPN) to keep them responsive.
- Home: removed the redundant "Recent runs" table (already covered by Run History) and the "Advanced / one-time options" section (post-import-verification upload moved to the batch detail page, where it's actually used).

### Fixed
- Legacy comparison and post-import-verification file uploads were only reachable from Home, disconnected from where they're actually used (a specific run's audit, a specific batch's verification).

## 2026-09-19 — Miva API integration, multi-vendor support, and review UX

### Added

**Miva JSON API — read (Phase A)**
- Signed HMAC-SHA256 API client (`packages/server/src/miva/mivaApiClient.ts`) for Miva's JSON API, including the dev store's additional `.htaccess` HTTP Basic Auth layer.
- "Pull from Miva API" as an alternative to manually uploading a Miva catalog CSV export — fetches the full catalog via `ProductList_Load_Query`, confirmed against the real development store.
- New **Miva Catalog** browser page: search/filter/sort across the full catalog, with Product Type, thumbnail image, and clickable product-page columns, row virtualization for performance, and resizable/hideable columns.

**Home page redesign**
- Reorganized into a numbered Step 1/2/3 walkthrough (vendor data → Miva data → start reconciliation) instead of a stack of unrelated upload cards.
- Advanced/one-time uploads (legacy audit, post-import verification) collapsed out of the main flow.
- Drag-and-drop anywhere on a card, not just a small dropzone strip.
- Start Reconciliation now gates on an actual file being *selected*, not merely present in the system, with a clear "still needed" checklist.

**Multi-vendor support**
- Generalized the rule engine from Olliix-only to a vendor registry (`packages/shared/src/vendorRegistry.ts`): matching strategy (UPC→GTIN or SKU→MPN), in-stock threshold, and Miva-side brand scope are now one config entry per vendor.
- Added K&H Pet Products, Gobi Heat, and FieldSheer/MobileWarming as fully supported vendors, each with its own parser, verified against real vendor files.
- Per-warehouse incoming-date tracking (previously assumed for every vendor) is now optional — only Olliix has it.
- Replaced the four per-vendor upload tabs with a single upload area that **auto-detects the vendor from the file's own content** (sheet name / required columns), never the filename — removes the "wrong tab" failure mode entirely.

**Miva JSON API — write (Phase B)**
- "Push to Miva via API" on the batch detail page — pushes an approved batch's Update CSV rows directly to Miva via `Product_Update`, as an alternative to manually importing the CSV. Both outputs are generated from the same immutable approved change set.
- Post-update read-back verification — re-fetches every pushed product and confirms each managed field actually landed, never trusting a bare success response.
- Production-write confirmation gate (`MIVA_ENVIRONMENT=production` requires an explicit checkbox before anything is pushed).

**Review table improvements**
- "Highlight differences" checkbox — adds a compact "Changed fields" column and highlights cells for exactly which of the six managed fields differ (a row can show "changed" from fields like Datafeed or Report Flag even when the visible Current/Proposed status looks identical).
- Select-all checkbox in the table header for all currently visible, eligible rows.
- Renamed the identifier column from "UPC" to "UPC / SKU" to reflect that it holds a barcode for Olliix/K&H or a SKU for Gobi/FieldSheer, depending on the vendor's match strategy.

### Fixed
- `extensionFor()` was assuming a file's extension from its `FileKind` label instead of the actual uploaded filename — harmless for Olliix (`.xlsx`-only) but would have silently mislabeled a future CSV vendor's file.
- `buildCustomFieldValuesPayload()` was missing `simpleInventory` (the actual in-stock/sold-out field) from the six fields it could push to Miva.
- Miva API client's success/error check assumed every response was a plain object; multicall (`Iterations`) responses are actually a bare JSON array, one entry per call.

### Changed (schema / internal)
- Dropped the database-level `CHECK` constraint restricting `files.kind` to a hardcoded list — valid vendor kinds are now enforced by the application's `FileKind` union and vendor registry only, so adding a future vendor never requires a schema migration.
- Renamed `runs.olliix_file_id` to `runs.vendor_file_id` (and the matching API/TypeScript field) to reflect that a run references "a vendor file," not specifically an Olliix file.

## 2026-09-18 — Initial MVP (bake-off submission)

Built the Olliix/Miva inventory reconciliation MVP from scratch against the CozyWinters bake-off spec: Olliix workbook + Miva CSV upload, exact UPC-to-GTIN matching, review/approval workflow, immutable paired update/rollback CSV generation, legacy system comparison, and post-import verification. Won the three-way bake-off (Replit, Codex, Claude). Full methodology and architecture in `app/CONTESTANT_DEBRIEF.md`.
