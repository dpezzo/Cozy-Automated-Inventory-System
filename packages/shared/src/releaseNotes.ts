export interface ReleaseNoteEntry {
  /** YYYY-MM-DD. The newest entry's date is also shown as the app's version number (reformatted as YYYY.MM.DD). */
  date: string;
  items: string[];
}

/**
 * Short, plain-language release notes for the Settings page -- written for the people
 * using the app, not the people building it (no file names, no root-cause explanations;
 * see app/CHANGELOG.md for that level of detail). Newest entry first. Append a new entry
 * here, dated today, as part of each shipped change going forward.
 */
export const RELEASE_NOTES: ReleaseNoteEntry[] = [
  {
    date: "2026-12-22",
    items: [
      "Miva Catalog: new Non-dropship report (Excel). It lists every product the hub does not manage (blank Dropship Inventory Mgmt) with its current stock status, price, GTIN and MPN: an Active tab, an Inactive tab (variants sit under their parent) and a Notes tab. Run a new Miva pull first so the price column is filled in.",
      "Shopper Approved feed: the product description now comes from the category short description.",
    ],
  },
  {
    date: "2026-12-20",
    items: [
      "Shopper Approved feed is simpler: it now sends only the product code, name and image for every active parent and normal product. Variants are no longer included.",
    ],
  },
  {
    date: "2026-12-19",
    items: [
      "Settings: new Shopper Approved Feed page (admins). Turn it on to get a private link that Shopper Approved reads weekly, so its product list stays in step with the live Miva catalog.",
      "Run History has a new Started by column on both the Runs and Batches tables, and each run page shows it too: Autopilot for automatic runs, or the person who started it.",
    ],
  },
  {
    date: "2026-12-18",
    items: [
      "Autopilot now reuses a Miva pull made within the last hour instead of pulling again for every vendor file.",
      "Home and Miva Catalog dropdowns now show who added each file: Autopilot (automatic) or the person who uploaded or pulled it.",
      "Clear Data: new Dropdown history card (admins). Choose how many days of files the Home and Miva Catalog dropdowns show (default 30). Nothing is deleted.",
      "Clear Data: new Automatic clean-up card (admins). Check Run History and/or Miva Catalog, choose how many days to keep, and old data is cleared for you every night. Nothing runs until you check a box and Save.",
    ],
  },
  {
    date: "2026-12-16",
    items: [
      "Autopilot: once an email has been handled, it's moved out of the hubinventory inbox into a Gmail label: Hub/Processed, Hub/Needs attention, or Hub/Ignored. Nothing is deleted.",
    ],
  },
  {
    date: "2026-12-15",
    items: [
      "Runs now have a \"Download vendor file\" link at the top, so you can open the exact file a run used.",
      "Autopilot: a run is no longer flagged \"would have been held\" just because products that are already No Longer Available aren't in the vendor's file.",
    ],
  },
  {
    date: "2026-12-14",
    items: ["Autopilot: vendors with a download link can now be downloaded automatically once a day (7:00 AM Eastern to start; change it on the Autopilot page). The file is reviewed and reported like an emailed one; nothing is sent to Miva.", "Tracked products: your own stock still comes first, but once Miva's tracked count reaches 0 the vendor file takes over again. The row is flagged MIVA_TRACKED_STOCK_EMPTY and listed in the report emails so tracking can be turned off in Miva.", "Fixed: a product that Miva tracks itself (inventory tracking on) is no longer proposed as No Longer Available just because it is missing from the vendor's file. It shows as blocked instead. Runs created before this fix are unchanged, so don't approve that proposal in an older run.", "Autopilot: if checking the mailbox fails, the Autopilot page now says why (for example, the sign-in was refused) instead of just \"Command failed\".", "Report emails: if one can't be sent, the Activity Log now shows \"Email send failed\" with the reason. Placeholder addresses such as example.com are skipped."],
  },
  {
    date: "2026-12-04",
    items: [
      "New vendor: Warm & Safe. Upload their daily inventory file (SKU, Product Name, Stock Status) like any other vendor; \"In Stock\" and \"Out of Stock\" are converted to quantities automatically. Products match on Miva's MPN, so Warm & Safe products in Miva need their Warm & Safe SKU in the MPN field before they can update.",
    ],
  },
  {
    date: "2026-12-03",
    items: [
      "Run Review: rows already approved by a \"Remember for future runs\" standing approval are now hidden, since they need no action. They still go into the batch. Tick \"Show auto-approved\" to see them.",
      "Run Review takes less room above the table: run details, batches and links share one header line, and \"Hide summary\" shrinks the summary to a single line of counts (your choice is remembered on that computer).",
      "Every page is tighter: the title, Instructions button and back link now share one line, the separate \"Back to settings\" boxes are gone, and spacing between sections is smaller, so more of each table fits on screen. Batch pages show their status, vendor, run and date in the header line too.",
    ],
  },
  {
    date: "2026-12-02",
    items: [
      "New \"Remember for future runs\" checkbox under Acknowledge & approve, for Shared SKU/UPC and Replaced SKU warnings. Tick it and approve, and that warning is approved automatically on every later run, until something about those products changes (a SKU or UPC, a product joining or leaving the group, or another warning appearing). Then it comes back for review. Plain Acknowledge & approve still only covers the current run. It approves the warning, not the values: quantities and statuses are still recalculated every run.",
      "Only users marked \"Final approver\" in Manage Users see the checkbox. Auto-approved rows say \"Auto-approved (standing approval by ...)\" under the decision. Manage Vendors has a new Standing approvals list where any admin can revoke one.",
      "Edit user, Add user and Add vendor now open in a pop-up window, like Edit vendor.",
      "Run Review: products that share one SKU/UPC (the SHARED_MIVA_KEY warning) now say so under the warning. A product that already matches Miva says there is nothing to approve, and a product that needs approval says approving it only updates that one product.",
    ],
  },
  {
    date: "2026-12-01",
    items: [
      "When a supplier's file lists the same UPC under two or more SKUs (usually a replaced SKU still listed next to its replacement, like Olliix BR54-0664 and BR54-0664N), the hub no longer blocks them all as duplicates. The SKU that matches Miva's MPN updates the product as a Warning (VENDOR_SKU_REPLACED), showing the other SKUs and their quantities, so you can confirm Miva's MPN is on the current SKU. It warns every time, because the hub can't tell which SKU is the new one. The other SKUs show as \"Same UPC, other SKU\" for reference and need no action.",
      "If Miva's MPN matches none of the SKUs but the UPC matches one Miva product, the SKU with the most stock drives it as a Warning (VENDOR_SKU_REPLACED_MPN_UNMATCHED). Update Miva's MPN to the current SKU.",
      "New \"Export Miva MPN updates\" button in Run Review: an Excel list of every product affected, with its Miva MPN and every SKU sharing its UPC with quantities, so the MPN fixes can be done in one pass.",
      "Works for every supplier whose file has both UPC and SKU, on any match setting. Olliix can go back to matching on Both (UPC or SKU).",
    ],
  },
  {
    date: "2026-11-30",
    items: [
      "Fixed: for vendors matched on both UPC and SKU (Olliix), a product on the discontinued list with fewer units than the Discontinued threshold was proposed SOLD OUT instead of No Longer Available. It now follows the same discontinued rules as every other vendor. Re-run the latest Olliix file to see the corrected proposals.",
      "A product marked 1 or 2 in Dropship Inventory Management that no longer appears in a vendor's file is now a Warning proposing No Longer Available, instead of Blocked. Approve each one individually (they are never included in \"Approve all clean\"). Olliix products on its discontinued list, and Gobi products, show MISSING_FROM_VENDOR_PROPOSED_NLA; everything else shows MISSING_FROM_VENDOR_UNCONFIRMED_NLA. Products you brought back on the Discontinued List stay Blocked if they go missing, so you can take a closer look.",
    ],
  },
  {
    date: "2026-11-29",
    items: [
      "Discontinued List: tick several items (or the box at the top of the list to select everything shown) and use \"Bring back selected\" or \"Undo selected\" to change them all with one confirmation.",
      "New Settings > Discontinued List page shows every product Olliix has told us is discontinued. Olliix's emails only cover the past 7 days, so this list is the full record.",
      "Each item on the Discontinued List also shows what Miva has for it today (status and Dropship Inventory Management, from the latest catalog snapshot) and what the latest Olliix run saw (Olliix's quantity and what the hub proposed). An \"Only products in Miva\" filter hides the discontinued items we don't sell.",
      "Admins can click \"Bring back\" on an item that is returning. Runs then stop proposing No Longer Available for it when Olliix stock is low (it shows SOLD OUT instead). If Olliix later discontinues it again with a newer date, it goes back on the list by itself. \"Undo\" puts it straight back. Neither changes anything in Miva by itself.",
      "The Discontinued List now works for every vendor with a Discontinued threshold, with a vendor picker at the top. Gobi's list shows the products its own file marks End of Life or Discontinued, and \"Bring back\" works there too: runs then treat the product as active even while Gobi's file still says End of Life, until you click Undo.",
      "Simple CSV vendors in Manage Vendors have two new optional fields, \"Status column name\" and \"Discontinued status words\". If a vendor's file has a status column (for example Active / Discontinued) and the vendor has a Discontinued threshold, discontinued products go No Longer Available below the threshold, the same as Gobi, and appear on the Discontinued List.",
      "Vendors that give us a direct download link instead of emailing their file (K&H first) can now have that link saved in Manage Vendors (admins only). A \"Download from link\" tab on Home then fetches the latest file in one click. An unchanged file is not stored twice.",
      "Clear Data now opens with \"Choose what to clear\" and Run History checked, instead of \"Clear all\".",
    ],
  },
  {
    date: "2026-11-23",
    items: [
      "New Manage Vendors setting, \"Shared SKU / UPC across products\". When one supplier SKU matches several Miva products (for example a cat bowl and a dog bowl with the same MPN), the old behavior blocked all of them. With \"Update all products\" every one of them gets its own row with the same quantity and a SHARED_MIVA_KEY warning for review. It is on for FieldSheer and off for every other supplier.",
    ],
  },
  {
    date: "2026-11-21",
    items: [
      "The vendor exception report menu on Run Review has a new \"Export all records\" option. It exports every row from the vendor file and every Miva product for the brand, whatever its match status or warnings, with a Miva Active column, so you can see the full comparison in one Excel file.",
      "Gobi's new file layout (the Inventory_Report file with Product ID and UPC columns, no Ordering SKU) now uploads and runs again. It is read by a new Gobi parser, version 2. The original parser stays as version 1.",
      "In Manage Vendors, a vendor that has more than one file parser (Gobi for now) has an \"Active file parser\" setting. That version is tried first, and if a file does not fit it the other version is tried automatically, so you can switch back if Gobi ever returns to its old layout.",
      "The upload message, the Run History list (new Parser column), the run page and the autopilot report email now say which parser version read the file, and whether it had to fall back. A stored file is always re-read with the version that first read it.",
      "The Manage Vendors table now shows the In-stock threshold, Discontinued threshold and Active parser as separate columns, and all form fields and dropdowns now share the same white background and height.",
    ],
  },
  {
    date: "2026-11-18",
    items: [
      "Added an optional Autopilot (Settings > Autopilot, admins only, off until turned on in Settings > Features). Approved people can email a vendor file to the inventory mailbox, and the hub reads it, compares it to Miva, and emails the admins what it would have done. For now it only reviews and reports; it never sends anything to Miva.",
    ],
  },
  {
    date: "2026-10-30",
    items: [
      "On the run review page, \"Highlight differences\" now shades the Changed fields cell for every row where anything would change, including Availability, Datafeed, Shopping feed and Dropship Inventory Management. Rows where only those fields change are labeled \"Status and restock unchanged\", so they no longer look like nothing is changing.",
      "Fixed the \"An unexpected error occurred\" message when saving a vendor, such as setting Olliix's Discontinued threshold. The change itself was being saved, but the activity log entry for it failed and made the page report an error. Editing, adding and turning off vendors now saves cleanly.",
    ],
  },
  {
    date: "2026-10-29",
    items: [
      "The Catalog page can now export. \"Export view (CSV)\" downloads exactly what you're looking at (your visible columns and every row that matches your search and filters), and \"Download full snapshot\" saves the whole catalog file with every column. UPCs keep their leading zeros when opened in Excel.",
    ],
  },
  {
    date: "2026-10-28",
    items: [
      "You can now upload Olliix's \"Discontinued Items Notification\" file in the same Vendor Inventory Data box as every other vendor file. The app recognizes it on its own and adds those products to Olliix's running list of discontinued items. Uploading a newer list never removes anything already on it.",
      "On an Olliix run, a product on that list is shown as Discontinued in the Product phase column. Once its quantity drops below the Discontinued threshold it is proposed as NLA; above it, it stays live under the normal stock rules. Products are matched by UPC.",
      "A live Olliix product that is on the discontinued list but missing from the daily file is now proposed as NLA as a warning you approve individually. Products missing from the file that are not on the list are still blocked, as before.",
      "New Settings > Features page (admins only) with on/off switches for optional features. Saved Catalog views are off by default, so nothing changes on the Catalog until an admin turns them on there.",
      "The Catalog page now has saved Views. Set up the columns, column order and widths, filters and sort you want, then click Save as new view. Pick any saved view from the View dropdown to switch to it in one click. (Off until an admin enables it in Settings > Features.)",
      "Views are private to you until you choose Share with the team. Only the person who made a shared view (or an admin) can change it; everyone else can save their own copy. You can make any view your own default from the ... menu, and an admin can set the team default.",
      "The Catalog now shows a line above the table describing the filters and sort in effect, so you can always see why rows are hidden.",
      "The Catalog page has a new Vendor column next to Brand. Filter it to a vendor (for example Olliix) to see every product under all of that vendor's brands.",
      "Fixed the Manage Vendors edit form stretching wider than the screen. It now fits without sideways scrolling.",
      "Manage Vendors has a new \"Discontinued threshold\" setting for each vendor (leave it blank to turn it off). Olliix starts with it off, so nothing changes for Olliix runs until you set a number.",
    ],
  },
  {
    date: "2026-10-25",
    items: [
      "Gobi Heat's new inventory report (with the Product Phase column) now uploads, and the old format still works. If a required column ever can't be recognized, the upload stops with a clear message instead of guessing.",
      "Gobi products marked End of Life or Discontinued with fewer than 10 units are now proposed as NLA (taken out of rotation). At 10 or more units they follow the normal stock rules (6+ in stock, 5 and under sold out) so they stay live while inventory lasts. Active products work as before.",
      "If a product is already NLA in Miva but Gobi's file says it should be live, it shows as a warning that needs your individual approval. Approving it puts it back in stock with the normal tracking values.",
      "A live Gobi product in Miva that is missing from Gobi's file entirely now shows as a warning that proposes NLA (approve it individually) instead of a hard block.",
      "Gobi products that are already set up correctly as NLA no longer show up as warnings; they appear as unchanged.",
      "Dropship Inventory Management now has two new options in Miva: 2 keeps managing inventory like 1 but always keeps the product off the shopping feed (availability and datafeed blank, shopping feed Exclude), and 3 hides the product from reconciliation runs completely, so it never shows up as a row, warning or exception.",
      "The Excel version of the vendor exception report now opens as a formatted table (colored header with filter buttons, banded rows, frozen header row, sized columns).",
      "Fixed the vendor exception report not including any warnings: warning rows now export, with new options for Miva status warnings (already NLA, not tracked, parent inactive) and unrecognized product phase. The report also now includes every column from Run Review (outcome, class, proposed status and restock, product phase, changed fields, decision).",
      "Run Review has a new \"Product phase\" column (Active, End of Life, Discontinued) for vendors whose file includes one, so you can see why a product is being proposed as NLA. Runs created before this update won't show a phase.",
    ],
  },
  {
    date: "2026-10-19",
    items: [
      "If Miva already shows a product as in-house tracked (its built-in inventory tracking is on with a real stock count), reconciliation now blocks that row from being approved instead of letting a vendor update overwrite it -- it still shows up in the run for visibility, just marked blocked. It goes back to normal as soon as Miva's tracking is turned off for that product.",
      "Catalog page: the \"Stock level\" column now shows \"N/A\" for products where Miva's built-in inventory tracking is off, instead of a misleading 0. The separate \"Track inventory\" column was removed since Stock level now shows that on its own.",
    ],
  },
  {
    date: "2026-10-16",
    items: [
      "Added a banner at the top of every page showing whether you're on the Live or Development Miva store -- green for Live, red for Development, so it can't be missed or confused for the other. Admins also see a \"Switch connection\" link on the banner that jumps straight to the Miva Connection settings page.",
      "The instructions card at the top of every page, and the Changelog on the Settings page, now start collapsed instead of expanded -- click to expand either one, and your choice is remembered next time.",
      "Batch email report: the Live/Development store is now shown as a hard-to-miss colored banner (and in the subject line), the \"View Run\"/\"View Batch\" buttons are now different colors, and each Clean/Updated/Warning/Skipped line now has a \"View these rows\" link that opens Run Review pre-filtered to that set.",
      "Added an idle-timeout sign-out: after a set number of minutes of inactivity, you'll see a 60-second warning with a \"Stay signed in\" button before being signed out automatically. New Settings > Session Timeout page lets an admin change how many minutes that is.",
      "Fixed the app sometimes going \"stale\" after sitting open for a while -- it now notices right away when your session has ended and takes you to the sign-in page, instead of looking signed in but not working until you refresh.",
      "Fixed the batch email report's \"Skipped\" count sometimes showing a number larger than the total rows in the run.",
      "Fixed a link from an email (View Run / View Batch) opened while signed out: signing in now takes you straight to that page instead of the home page.",
    ],
  },
  {
    date: "2026-10-15",
    items: [
      "Added automatic email reports: whenever a batch is pushed or rolled back to Miva, an email summarizes what was clean, updated, flagged with a warning, or skipped, with links back to the run and the batch.",
      "New Settings > Email Reports page lets you choose who receives these emails and turn them on or off.",
      "Home page and Catalog page now only show Miva snapshots pulled from the currently active site (Development or Live) in their dropdowns -- no more accidentally picking a Live pull while Development is active, or vice versa. Visible snapshots show a \"Dev\" or \"Live\" tag.",
    ],
  },
  {
    date: "2026-10-14",
    items: [
      "Every timestamp in the app (Catalog, Run History, Run Review, Activity Log, and more) now always shows Eastern time, so everyone sees the same clock time no matter their own timezone.",
      "Added a new warning for a matched product whose parent item is inactive in Miva, even if the product itself still shows stock.",
      "Run Review's Warnings/Blockers column now shows each warning or blocker as its own colored tag instead of one long comma-separated list.",
      "Run Review toolbar cleanup: removed an unused approve-all button and all reject buttons (use \"Reset to pending\" instead), and \"Generate batch\" now looks visually distinct from \"Approve all clean.\"",
    ],
  },
  {
    date: "2026-10-13",
    items: [
      "Manage Vendors: added a new matching option, \"Both (UPC + SKU)\", for vendors whose file reliably provides both -- checks each independently and only blocks for review if they disagree, instead of relying on just one.",
      "Run Review: added a \"Show all Miva products\" checkbox to browse every product under this vendor's brand, including ones not currently matched or flagged -- informational only, never approvable.",
      "Added a new warning for a match where Miva's status already says a product is \"No longer available,\" even when its tracked flag is set correctly -- previously this could slip through as a plain, bulk-approvable match.",
    ],
  },
  {
    date: "2026-10-12",
    items: [
      "Run Review: added a new summary tile showing how many Miva products exist under this vendor's brand, regardless of tracked status.",
      "Run Review: simplified the filter row -- \"Changed only\" is gone (Review class now defaults to Clean+Warning instead), and the Decision filter is down to Pending/Approved/Rejected. Added tooltips throughout, including on the Decision and Item No/UPC-SKU columns.",
      "Renamed \"NLA (Miva only)\" to \"Miva only\" to stop it being confused with Miva's own NLA field value -- now explained separately in the Glossary.",
    ],
  },
  {
    date: "2026-10-09",
    items: [
      "Manage Vendors: added the Acme Test Brand test vendor and the TechNiche International (Occunomix) placeholder vendor, available in every environment.",
      "Fixed a matching regression where vendors could show far fewer matches than expected -- a product whose Miva tracked-flag wasn't set to 1 now shows up as a warning requiring your review instead of being silently invisible, with a one-click \"Approve all (blank tracked-flag only)\" action to clear a backlog of these at once.",
      "Fixed Audits & Reviews: the \"Select legacy audit\" dropdown could silently stay empty after a successful upload with no error shown -- failures are now shown on screen.",
    ],
  },
  {
    date: "2026-10-08",
    items: [
      "The Home page is now permanently named \"Inventory Update\" (previously a preview toggle between \"Home\" and \"Run Reconciliation\"), to describe what it actually does for anyone new to the app.",
      "A small badge in the sidebar now always shows whether you're pointed at the Dev or the LIVE Miva store.",
      "Clear Data redesigned: choose \"Clear all\" or pick exactly what to clear -- Run History, Miva Catalog (previously missed entirely if a snapshot was never used in a run), and optionally the Activity Log.",
    ],
  },
  {
    date: "2026-10-07",
    items: [
      "Miva Connection: switching the active site now requires clicking Save and confirming, instead of applying instantly, to prevent an accidental switch from breaking the catalog pull button.",
      "Miva Catalog: added Active (shown as Yes/No, matching Miva) and Parent Code columns, and a 'Vendor brands only' toggle that defaults the catalog to just your active vendors' brands.",
      "Settings: added this version number and changelog, plus a direct link to the Activity Log.",
      "Activity Log: now its own page (reached from Settings) with its own title and icon, instead of a tab that was easy to mistake for Audits & Reviews.",
      "Settings: Manage Users, Manage Vendors, Clear Data, and Miva Connection all now have a consistent 'Back to settings' link placed the same way.",
      "Miva Connection: Reset dev site products now only appears while Development is the active site, and its reference-file upload accepts a drag anywhere in that section instead of just the small upload box.",
      "Miva Catalog: columns can now be dragged into any order, with a Reset column order button if you want to put them back.",
    ],
  },
  {
    date: "2026-10-04",
    items: [
      "Renamed the internal 'Show in Darren Inventory Report' field to 'Dropship Inventory Management' everywhere it appears.",
      "Reconciliation now only processes products actually tracked for dropship inventory, instead of scanning the entire catalog.",
      "Added the Miva Connection page: switch between the Development and Live Miva store, and reset the dev store's products to a known baseline for testing.",
    ],
  },
  {
    date: "2026-09-24",
    items: [
      "Added plain-language explanations and tooltips throughout the app (statuses, vendor settings, run review columns, and more).",
      "Unified on \"snapshot\" as the term for a Miva catalog file, instead of a mix of \"snapshot\"/\"export\".",
      "Visual polish to the sidebar and page headers; dark mode toggle moved to a fixed button in the corner.",
      "Fixed the Run Review results table not resizing correctly on some screens.",
    ],
  },
  {
    date: "2026-09-23",
    items: [
      "Full visual restyle to match the CozyWinters brand, with a dark mode toggle.",
      "Added icons throughout the app for easier navigation.",
      "Friendlier error messages app-wide, plus confirmation dialogs before bulk actions (approve all, reject, generate batch, live push) and before deactivating a vendor or user.",
      "Added an in-app Glossary explaining common terms.",
    ],
  },
  {
    date: "2026-09-22",
    items: [
      "A batch's import status now updates itself automatically after a Miva push, instead of requiring a manual click.",
      "Run History and Run Review reorganized for clearer cross-linking between runs and batches.",
      "Legacy Comparison now shows a full field-by-field differences report.",
      "Added a new Vendor Exception Report you can export and send back to a vendor for clarification.",
    ],
  },
  {
    date: "2026-09-20",
    items: [
      "Added the Audits & Reviews page for one-time/periodic checks like legacy comparison.",
      "Added the admin Clear Data tool to permanently delete old runs/batches and free up space, with a preview before anything is deleted.",
      "Added a storage-size warning banner, shown app-wide once stored data grows too large.",
      "Admins can now edit a user's email, name, and password in place.",
      "Added the Activity Log -- an admin-only record of every significant action taken in the app.",
      "Added an \"Instructions\" card to every page explaining how to use it.",
      "Miva Catalog: added the original \"Pull latest catalog\" button and MPN search.",
    ],
  },
  {
    date: "2026-09-19",
    items: [
      "Added the ability to pull the Miva catalog directly from Miva's API, instead of only via manual file upload.",
      "Added the Miva Catalog browser page: search, filter, and sort the full catalog, with resizable and hideable columns.",
      "Added support for K&H Pet Products, Gobi Heat, and FieldSheer/Mobile Warming vendors, with automatic vendor detection from the uploaded file.",
      "Added \"Push to Miva via API\" directly from a batch, with automatic verification that the push actually took effect.",
      "Home page redesigned into a clear numbered Step 1/2/3 walkthrough.",
    ],
  },
  {
    date: "2026-09-18",
    items: [
      "Initial release: upload vendor and Miva files, review and approve changes, generate update/rollback files, compare against the legacy system, and verify after import.",
    ],
  },
];
