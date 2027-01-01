# outbound-stage-manager

Outbound pallet management app: ONUS-ONT Outbound Pallet Staging Manager (v2). A single-page web app for managing outbound pallet (SLP) staging lanes on the warehouse floor, with an optional Google Sheets backend for multi-device sync.

## Features

- Staging board for lanes S51–S62 (configurable), with floor-spot capacity and 2-high double-stack support (2 stacked pallets = 1 floor spot)
- Add a shipment by scanning or typing the order number and entering the number of pallets (no SLP barcodes)
- Drag and drop pallets or whole orders between lanes
- Orders overview, whole-order editing, loading dock assignment, ship order
- Dwell-time alerts (warning / overdue / over a week) with snooze
- Find Space finder and Smart Consolidate plan (no order blocking)
- End of Day report with CSV export and print
- JSON backup and restore

## Files

| File | Purpose |
|---|---|
| `index.html` | The full app (HTML, Tailwind CSS, JavaScript) |
| `Code.gs` | Apps Script backend: serves the page, stores board state in the `StateChunks` tab and writes the `Scan Log` tab |
| `tests/board-sync.test.mjs` | Tests for sync, merge, scan log and handler escaping (`node --test`) |
| `dashboard.html` | Big-screen TV dashboard (read-only, auto-refresh) |
| `intake.html` | Order Intake portal for customer service: new orders, WMS import, API connector |
| `tests/e2e/` | Browser click-through tests (`npm test`) and `dashboard_check.py` |
| `pick-planner.html` | Pick Planner: turns released Order Intake orders into pick lists per picker group |
| `pick-board.html` | Picker Group Board: floor dashboard (needs attention, cutoff countdown, group progress, Small parcel / LTL driver leaderboards with cartons per hour) above each group's pick lists in whiteboard priority order; overview only (status comes from the Scan Station); full screen shows only the dashboard |
| `pick-dash.js` | Dashboard numbers for the board (from the plan, Scan Station times and Rules); tested in `tests/pick-dash.test.mjs` |
| `pick-rules.js`, `pick-cloud.js`, `pick-theme.css` | Shared by the two pick pages: priority rules, backend connection, theme |

## Tutorial (built-in help)

- **Every page** has a yellow **Tutorial** button at the top right. It asks what you want to do, then shows one step at a time: a picture with the place to press circled, **Back** / **Next**. Chinese and English; each device remembers the language. While it is open, typing or scanning does not reach the page behind it.
- **More details** has the longer notes (English).
- **Files:** the guides and notes are in `help.js`; the pictures are in `help/`, taken on test data. After changing a page run `python3 tests/e2e/tutorial_shots.py` (step pictures `t-*.jpg`; it really does every step), `python3 tests/e2e/help_shots.py` (pictures of the notes), then `python3 tests/e2e/help_check.py`.

## One board on every link

Both links show the same board, stored in one Google Sheet:

- **GitHub Pages** (`https://xperia888.github.io/outbound-stage-manager/`): talks to the sheet through the Apps Script web-app URL set in `CLOUD_API_URL` in `index.html`. Phone camera scanning works here.
- **Apps Script web-app link** (ends in `/exec`): talks to the sheet directly.

Every device asks for the **access code** once, then remembers it. Without `CLOUD_API_URL`, or when opening the file directly, the app runs in **Local Mode**, where the board is saved in that browser only.

## Warehouses (ONT and CHINO)

Each warehouse has its own board, access code, Scan Log tab and saved data on each device.

**Shipped pallet archive:** the board keeps the last **7 days** of shipped pallets (`SHIPPED_KEEP_DAYS_` in `Code.gs`). Once a day, on the first board load, older ones move to the **Shipped Pallets** tab (one row per pallet: shipped at, SLP, order, lane, dock, carrier, destination, notes, stack, staged at). Rows are written before the pallets leave the board, and never twice. Order Intake keeps each order's Pallets Shipped and Shipped Date. Reports read the Scan Log, so they're unaffected. To run it now: Apps Script editor → `archiveShippedPalletsNow` → Run. Switch with the warehouse selector in the header. Chino is amber, so it's easy to tell apart.

| Warehouse | Link | Access code (Script Property) | Sheet tabs |
|---|---|---|---|
| ONUS-ONT | `https://xperia888.github.io/outbound-stage-manager/` (or `?wh=ONT`) | `ACCESS_CODE` | `StateChunks`, `Scan Log`, `Shipped Pallets` |
| ONUS-CHINO | `https://xperia888.github.io/outbound-stage-manager/?wh=CHINO` | `ACCESS_CODE_CHINO` | `StateChunks CHINO`, `Scan Log CHINO`, `Shipped Pallets CHINO` |

**The access code picks the warehouse.** Open the normal link and enter your code: the ONT code opens ONUS-ONT, and the Chino code opens ONUS-CHINO. A device remembers its warehouse and code after that. A code only opens its own warehouse. The header switcher and `?wh=` links still work for people who have both codes. Keep the two codes different.

## Setup

1. Create or open a Google Sheet, then go to **Extensions → Apps Script**.
2. Replace `Code.gs` with this repo's `Code.gs`.
3. Add an HTML file named **`Index`** and paste in `index.html`.
4. Set the access codes: **Project Settings (gear) → Script Properties → Add script property**. Add `ACCESS_CODE` for ONT and `ACCESS_CODE_CHINO` for Chino, each with a different value of your choice. Share each code only with that warehouse's staff.
5. **Deploy → New deployment → Web app**, with **Execute as: Me** and **Who has access: Anyone**. The access code is what keeps outsiders out. Approve the permissions Google asks for. To update later, use **Manage deployments → Edit → Version: New version**, which keeps the same URL.
6. Copy the web-app URL (ends in `/exec`), paste it into `const CLOUD_API_URL = '...';` in `index.html`, and commit. GitHub Pages republishes within a minute or two.

Board state is saved to the `StateChunks` tab, split across rows to stay under the 50,000-character cell limit. Data from the old single-cell `State!A1` layout is read once if `StateChunks` is empty.

## TV dashboard

`https://xperia888.github.io/outbound-stage-manager/dashboard.html` is a full-screen live view for a big-screen TV:
- **Layout:** it follows the warehouse floor, left to right.
  - **Loading docks:** D9 → D1, then the ramp, in a steel-grey band so they stand apart from the storage lanes. Each shows the order being loaded, its carrier, pallet count and the lanes it's coming from.
  - **Staging lanes:** every lane named S + number (now S30–S80) in **one line**, as on the floor. Each lane is a column of floor spots, with every pallet in its spot, 2x stacks split in two, dwell alerts (⚠ aging, ⏱ overdue, ⛔ over a week), and the door it's assigned to underneath.
  - **Parcel block:** USPS, DHL and every lane ticked "Small parcel lane" (e.g. S60, S61 — they leave the S line) in one block at the top, **on the right of the S lanes** (`FLOOR_LAYOUT.besideLanes`).
  - **Small parcel by carrier:** a small parcel pallet (pick list SPK… / P…, drop ship, or UPS / FedEx / USPS / DHL; not freight) shows in its carrier's color with a letter, wherever it is: **U** UPS (brown), **F** FedEx (purple), **P** USPS (slate), **D** DHL (yellow). One staged **before today** has a red ring (waiting too long). A parcel lane's tag shows its carrier (MIX if more than one). A freight pallet in a parcel lane stays a normal tile.
  - **Parcel overflow:** any lane outside the Parcel block holding parcel pallets gets a dashed purple outline and a **PCL n** tag. While there is overflow, the title row shows **PARCEL OVERFLOW** with where they are (in place of the legend), the Parcel block shows **+n overflow** in red, and a **Parcel to load** card appears in the top bar: parcel pallets on the floor, overflow count, how many are from before today, and a count per carrier. With no overflow, none of this shows. The Parcel block turns amber at 80% full. The top cards shrink a little when they don't all fit.
  - **N8 → N08:** the staging app renames locations N8.xx to N08.xx once, the first time a device with v1.68 loads the board (pallets stay in them; if an N08 name already exists, that N8 location is left as it is). Rules in `LOCATION_RENAMES` in index.html.
  - **Other zones:** N08, N09, W05 and W06 locations sit in a row under the S lanes, filling the bottom of the screen (N08 on the left of N09; N8.xx locations not yet renamed are shown there too). N08 and N09 get the full height; **W05 and W06 are stacked** (they hold fewer pallets, so their lanes get wider) — a list inside `FLOOR_LAYOUT.zones` stacks zones, one block per zone, in location-number order. Locations holding 12 show their spots in two columns. Zones are set in `FLOOR_LAYOUT.zones`.
  - **Order line:** a bracket under the lanes shows which order sits in which lanes.
  - **New lanes:** lanes added in the app appear on the dashboard automatically.
- **Top cards:** pallets staged, floor spots used, open orders, orders at dock, **dwell** (⚠ aging · ⏱ overdue · ⛔ over a week, with the oldest pallet and its lane), **ship today** (amber, glowing, so it stands out: the **regular** orders whose Ship / appt date in Order Intake is today and that aren't fully shipped, of all regular orders due today, and their pallets on the floor; small parcel is not counted — Order # SPK… or P + digits, drop ship, UPS / FedEx / USPS / DHL; it turns green with ✓ when all have shipped; a red **+N late** shows regular orders past their ship date that haven't shipped, and their pallets on the floor are drawn **red with a "!"** (striped, so they aren't mistaken for ⛔ over a week) with a red order label under the lanes; Order Intake is read once a minute), staged today and shipped today. Locations not on the plan and other docks in use are in the footer line.
- **3D look** (on by default; the **3D** button next to the theme button, key `3`, or `?fx=off` in the address turns it off for a slow TV): pallets are drawn as small 3D blocks (lit top, darker front edge), empty spots are set into the floor, lanes and sections are raised cards on a soft gradient, and the header cards are frosted glass. Animations: on first load the sections rise into place; a **newly staged pallet drops into its slot** (only new ones, not on every refresh); a top card whose number changed flips once; loading docks gently breathe; the logo cube turns now and then. Devices set to reduce motion get the 3D look without the animations.
- **Ship a whole dock from the dashboard:** click (or tap) a loading dock card → a box lists the orders and pallets loaded there → **Ship N pallets** marks them Loaded & Shipped and takes them off the floor, exactly like shipping in the staging app (same shipped records, a SHIP scan event each, with the optional name and device "TV dashboard"). Only the pallets shown in the box ship — one that reaches the dock meanwhile stays. Done on the server (`shipDock`, floor code) through the board's conflict check, so staging devices pick it up on their next sync. Cancel / Esc / clicking outside ships nothing.
- **Search flash:** when someone searches the staging page for an order, a location or a carrier (or picks a carrier filter), the matching lanes **flash on the dashboard for ~12 s** with a banner (e.g. "🔍 Order SO-40122 · 4 lanes"). The staging page sends the lanes ~1.5 s after the search stops changing (once per different result, at most 80 lanes); the server keeps it ~90 s in the script cache only (never in the board), and the dashboard picks it up on its next refresh (within ~10 s).
- **Version:** shown next to the warehouse name (`APP_VERSION` in `dashboard.html`).
- **Updates:** it refreshes every 10 seconds and warns if the connection drops.
- **Read-only:** it never changes the board.
- **Sign in:** enter the access code once on the TV. The code picks the warehouse.
- **Screen size:** it's designed for 1920×1080 and scales to fit any screen.

- **Theme:** the dashboard uses the Outbound Staging app's colours (slate, amber, sky) in both light and dark. The **Dark theme / Light theme** button in the header switches the look, and each screen remembers its choice. You can also press **T** or open `dashboard.html?theme=dark`.

To change the doors or their order, or to flip the lane direction (lowest number on the right), edit `FLOOR_LAYOUT` near the top of `dashboard.html`.

## Order Intake portal (`intake.html`)

Customer service releases orders to the warehouse here: https://xperia888.github.io/outbound-stage-manager/intake.html

- **Separate from staging:** each order is one row in an **Orders** tab per warehouse (`Orders`, `Orders CHINO`, `Orders TEST`). The staging board, app and dashboard are not changed.
- **Fields:**
  - Order # (must match what the floor scans)
  - Customer
  - **Release date** and **release time window**. The time is a drop-down of the CS hand-out windows: `8:30am-10:00am`, `10:00am-12:00pm`, `12:30pm-14:00pm`, `14:00pm-16:00pm` (same as the CS sheet).
    - A new order starts on today and the current window. Outside the windows, pick one.
    - Saved as **Released to Warehouse** = date + window start, plus a **Release Window** column with the label.
    - Older orders outside every window keep their exact time ("Other: 5:10 PM").
    - **Import:** the Release time slot takes the window labels as written in the CS sheet (spaces don't matter), or a plain time, which is put in its window and keeps the exact time. A file with one date-and-time column goes on Release date. Older matchings and templates still work.
    - The **End of Day** report shows orders released by time window.
  - Cartons, expected pallets and picker
  - Reference type + reference (ARN#, Repack, PO#…)
  - Order type
  - **Order ready date**: filled by the server when packing enters the pallet qty in the Pick Planner (date and time; an order in several pick lists: the last one). Empty until then, emptied again if the list goes back to picking. A corrected pallet qty keeps the first time. It can't be typed or imported. The Orders tab keeps it in **Order Ready At**, with the pallet qty in **Pallets Packed**. A combined parcel pallet (PCL) is ready when it is closed.
  - **FRD date** (typed or imported): the Pick Planner orders Etek LTL by it. It is matched during import from "FRD", "Ready Date" or "Order Ready" columns. This is the old Order ready date column of the Orders tab, renamed **FRD Date**; its values stay
  - Carrier, SCAC, PRO/BOL, VRID, ship/appointment date
  - Destination, notes
  - Status, source, entered by, created/updated (kept by the server)
  - Picker and VRID are the last two columns of the Orders tab; older tabs get them added automatically
  - New columns are added at the end of the Orders tab; older tabs get them automatically
- **Order list:** shows each order's floor progress, read from the staging board (read only): waiting, partly staged, staged, at dock, or shipped, with lanes and counts. You can search, filter and export to CSV.
- **Stage lanes from the floor:** orders are matched to the staging board by Order #.
  - The list has a **Stage Lane** column, live from the board; grey chips mean the order's last lanes after it shipped.
  - The Orders tab gets **Stage Lanes**, **Dock**, **Pallets On Floor**, **Pallets Shipped** and **Floor Updated** columns.
  - These columns are filled in whenever the floor changes the board, when the intake page refreshes, or when an order is entered that the floor had already staged.
- **Cancel:** marks the row Cancelled. Rows are never deleted, so there's always a history, and a cancelled order can be restored.
- **Import from WMS (any Excel or CSV):**
  - Load any export. Pick the **sheet** and the **header row**; title rows above the headers are found automatically.
  - **Drag** each file column onto an order field, or **tap** a column and then a field (phones). Drop two columns on one text field to combine them, e.g. City + State → Destination. Click × to remove a match.
  - Columns are auto-matched by name where possible (e.g. "Delivery #" → Order #).
  - **If empty, use** fills a value for empty cells (e.g. Carrier = Amazon Freight).
  - **Templates:** **Save as template…** stores the matching, defaults, sheet and header row under a name (e.g. "Amazon VRID report") in the **Import Templates** tab. Everyone in that warehouse can use it. When a file with the same columns is loaded, its template is applied automatically. Templates can be updated or deleted.
  - Rows are checked before importing (new, update, skip, problem). Existing orders are updated by Order #, and blank cells never wipe what was already entered.
- **API connector:** a WMS or a small script can POST orders as JSON. The **API Connector** tab has the exact request format.
- **Order list:** each Order # has a **copy** button. Under each status the list shows the matching date: **On floor since** the first pallet was staged (Staged, Partly staged, At dock), or when it **shipped** (last pallet out; "Last shipped" for a part-shipped order). Hover for the exact time and how long. The CSV export has *Staged on floor at* and *Shipped at* columns.
- **Summary tiles** follow the search box, so their totals cover only the matching orders. The **Missing carrier** tile counts open orders (not shipped or cancelled) with no carrier. Click it to list them; they show **No carrier** in the table.
- **Any screen size:** works from phones up to ultra-wide monitors. On a regular laptop (1280-1536px wide) every table fits without sideways scrolling. The order list combines related columns (Order # / Type, Plt / Ctn, Ready / Ship) and long text wraps. On screens 2200px wide and up the page gets wider and scales up a little.
- **Name on the sign-in page.** Sign-in asks for the access code and your name. Signing out clears the name, so the next person enters their own. The server refuses orders saved without a name (the WMS API key is exempt). The name is saved in two columns:
  - **Created By:** set once, when the order is first created.
  - **Entered By:** whoever saved the order last.
- **Shipping type and source:** under each Order # the list shows the shipping type (LTL, Small parcel, Amazon, Truckload — the same rules as the Pick Planner, read from Order type, Carrier / SCAC and VRID), plus the WMS order type when it says more. Where the order came from (WMS import, Manual, WMS API…) is in the last column, **Source**.
- **Version:** the header shows the page version (`APP_VERSION` in `intake.html`, raised with each change).
- **Released window** (Orders list, next to the status filter): **Last 3 weeks** by default (also today, 7, 30, 90 days, all time). It goes by the **release date**: older orders are hidden even if they were imported or changed lately, except orders on the floor or at a dock, which always show. The summary cards count what's shown.
- **Check WMS shipped** (Orders list toolbar): reads every order's outbound status from the WMS (the same pages a pull reads, shipped ones included; needs the WMS sign-in). An order the WMS shows **SHIPPED** (or DELIVERED) gets **WMS Shipped** (when first seen) and moves out of the open list to **Shipped**, shown as "Shipped (WMS)". It's matched by Order # = pick list (shipped once all its DNs are), a DN, or a DN in Reference. Each order's WMS status is kept in the **WMS Status** column. Nothing else in the order changes, no row is deleted, cancelled orders are left alone, and orders older than the pages the pull reads are left as they are. Orders still on the staging board stay on the floor. Needs the updated Code.gs.
- **Shipped date** is the day the last pallet was marked shipped on the staging board; while any pallet of the order is still on the floor it stays empty. When packing entered the pallet qty, an order with fewer pallets shipped than packed is **Part shipped** (still open, no Shipped date, still in Select Order on the staging page). If the rest is not coming, press **That's all** in Select Order (or enter the Shipped date by hand) to close it.
- **How many pallets to stage:** the staging page starts from the count CS entered, or packing's pallet qty once it is there. The floor can override it in **Select Order**: stage more (it asks once), stage fewer and tick **That's all**, or press **That's all: N pallets** when some are staged already. The floor's total is kept in **Pallets Final** and wins over both; CS's own number stays as entered.
- **Orders not packed in the planner:** they count as shipped when nothing is left on the floor, as before.
- **Future Shipped date:** an order with a Shipped date counts as shipped only once that date has come (today or earlier). A future date (e.g. a ship-by date imported into Shipped date) leaves it open.
- **End of Day report, "Open at end of day":** orders released by the end of that day and not yet shipped or cancelled by then. Orders shipped without the board (Shipped date, Check WMS shipped) count as shipped, and a past day counts orders finished later as still open that night.
- **Shipped today** (summary card, also in the status filter): orders that shipped **today** — by when their last pallet left the staging board, else their Shipped date, else when Check WMS shipped first saw them shipped. It replaced the all-time Shipped card; the filter's **Shipped** choice still lists every shipped order.
- **Missing ship date** (Orders list): a summary card and a status-filter choice for open orders (not shipped, not cancelled) with no Ship / Appt Date; the list marks them **No ship date**. Use **☐ Select** → **Set ship / appt date…** to fill them in. The summary cards show their unit (1 order / N orders).
- **SUB… orders get a ship date:** a **new** order whose Order # starts with **SUB** (LTL) and comes in **without** a Ship / Appt Date gets one **72 hours after it was imported** (the warehouse date then), from any import: file import, WMS pull or WMS push. A ship date in the import is kept, and updating an order that already exists never sets or changes it. Change it like any other date (e.g. **Set ship / appt date…**). Needs the updated Code.gs.
- **Small parcel orders get a schedule pickup date:** a small parcel order (Order # = pick list SPK… / P…, Drop Ship, or a UPS / FedEx / USPS / DHL carrier or SCAC; freight / LTL is not) with **no** Schedule Pickup Date gets one **36 hours after its release date** (Released to Warehouse, warehouse date). It's set when the order is saved (form, file import, WMS pull or push), including when a carrier is added later. A date in the import is kept, and a date sent empty on purpose stays empty. Open small parcel orders already saved without a date are filled **once**, the first time the list is read after updating Code.gs (shipped and cancelled orders are left alone). Needs the updated Code.gs.
- **Batch ship / appt date** (Orders list → **☐ Select** → tick orders or pick an import batch → **Set ship / appt date…**): sets the date on all selected orders; empty clears it. Only the Ship / Appt Date (and Updated) changes — not Entered By or anything else — and orders not in Order Intake are never created. CS and floor codes.
- **Bulk delete** (Orders list → **☐ Select**): tick orders (or all shown), or pick an **import batch** — orders saved together, by created time, person and source — then **Delete selected…** and type `DELETE`. CS code only (not the floor code or the WMS API key). Orders with pallets on the floor or shipped are never deleted. Each deleted row is copied first, with who and when, to the **"Orders Deleted"** tab (one per warehouse), so it can be pasted back if needed.
- **Picker names** (API Connector tab): the WMS gives the picker's PDA account (e.g. `picker4`). List who uses each account, per warehouse (Script Property `PICKER_NAMES` / `PICKER_NAMES_CHINO`). Any order saved with an account as Picker (WMS pull, file import, the form, the WMS API) is saved with the person's name; orders already saved with an account show the name (account underneath) without changing them, and the reports count by name. Accounts on orders that have no name yet are offered for quick adding.
- **Why isn't an order pulled?** (API Connector, under the buttons): enter a DN, pick list (SPK…) or OB number and press **Check**. It reads the WMS like a pull (nothing saved) and shows what the WMS sent for it (status, warehouse, type, carrier, pick list, picking task, the DNs on the pick list, small parcel or regular) and either the Order # it would come in as or each rule that keeps it out: not in the orders the pull reads (raise Max pages), left-out status, another warehouse, no pick list / no picking task (not committed), a DN on the pick list already in Order Intake, or already in Order Intake.
- **WMS warehouse (wh_no):** choose it in the API Connector before pulling. Test connection lists the warehouses the WMS sent (with counts); **Pull orders** and **Fill missing pickers** refuse to run until one is chosen, and use only that warehouse's orders and picking tasks. Choosing a warehouse other than the page's own (e.g. ONUS-CHINO on the ONT page) asks first. A WMS that sends no `wh_no` isn't blocked.
- **Created date range** (above the Pull orders button): pull only orders the WMS created **from … to …** (default **yesterday + today**; quick picks Today / Yesterday + today / Last 7 days / Any date). It goes by `created_at` as the warehouse day: a time with a zone (`+00:00`) is put in the Apps Script time zone; one without a zone keeps its date. A pick list comes in whole if any of its DNs was created in the range. If the WMS sends no `created_at`, the range isn't applied (the page says so). The pull message says how many were left out by the range.
- **Pull size:** a pull reads up to **Page size × Max pages** orders, newest first (the ONUS preset: 500 × 20 = **10,000**; shown under Max pages). Server caps: 100 pages, 20,000 orders. If the WMS has more, the import screen says so plainly: import the newest, then raise Max pages and pull again.
- **WMS speed:** order pages are asked for 5 at a time, and the picking-task query goes out together with the first pages. WMS actions wait up to 6 minutes (the Apps Script limit) with a running timer, and Test connection shows how long it took.
- **Pull orders from the WMS** (API Connector tab): Apps Script reads orders from the WMS API and they go through the same import matching. **A WMS pull only adds new orders.** Orders already in Order Intake are skipped and never changed, the server enforces this, and the Orders tab is copied to "Orders backup …" first (newest 3 kept).
  - **ONUS WMS:** press **Use ONUS WMS settings** (POST `/api/outbound/query`, `startRow`/`endRow` paging, SHIPPED / CANCELLED left out, sign-in through the WMS login API), enter your WMS username and password and press **Sign in to WMS**, then **Test connection** and **Pull orders**. **Order #:** the pick list number (`pickinglist_no_byproduct`, SPK…) for LTL and small parcel alike. DNs on the same pick list become one order (cartons and pallets added up, POs joined, earliest ship-by date, the DNs in DN #, `reference_no2` in ARN). An order with no pick list yet (not committed in the WMS) is left for a later pull, and a pick list whose DN is already in Order Intake under that DN is left out so the shipment isn't entered twice (**Change DN to SPK…** puts it under its SPK). **Fill missing pickers** matches by the same Order #. **Released to Warehouse = the committed date:** an order is committed in the WMS when its picking task is created, so the release date and time come from that task's `created_at` (used as the WMS gives it — a time with a zone is shown in local time, one without is not shifted), and the Release Window is the CS window that time falls in (blank outside the windows). Orders not committed yet — no pick list (no SPK… number: the field blank, left out of the answer, or a placeholder like `-`, `N/A`, `null`) — are left out and come in on a later pull. A pick list **without a picking task or picker yet still comes in** (the WMS only creates the task when a picker is assigned): its release date is the pull time, and **Fill missing pickers** adds the picker later. Small parcel is also recognised from WMS codes like `UPS_GROUND` and parcel SCACs (UPSN, FDEG, FDXG, USPS, DHL…); freight / LTL is not. The rest of the built-in matching (`order_no` is the WMS's own OB… number): `owner_name` → Customer, `ttl_box` → Cartons, `ttl_pallet` → Pallets, `carrier_name`/`scac`/`bol_no`, `po_no` → Reference (PO#), `outbound_type` → Order type, `ship_no_later` → Ship date, consignee city + state → Destination. Save it as your own template to change it: the next pull uses the template last saved or chosen on a WMS pull (on that device; otherwise the best template saved from a pull), even after a page reload. It's applied as long as its Order # column is in the pull. Fields that only some pulls have (e.g. `parcel_dns`) are just listed as "not in this pull".
  - **Picker from pick tasks** (ONUS Outbound Task Query, same token), following the "Outbound & Picker Data Integration Rules":
    - Each outbound's `pickinglist_no_byproduct` is matched to the one PICKING task with that `group_no`. The task's `assigned_to` is the Picker, and every outbound on that pick list gets it.
    - Pulled records gain `picker_name`, `picker_id`, `picking_task_id`, `picking_task_status`. Without a task they stay empty; no other user field is used instead.
    - Two picking tasks on one pick list are reported in `picker_exception`, and no picker is chosen.
    - Pick tasks only exist once the order is committed. **Fill missing pickers…** lists the orders already in Order Intake that can get a picker, then writes **only the blank Picker cells**. A picker already entered is never overwritten, and nothing else changes.
  - **WMS login** sign-in type (WMS login API, `POST /api/login` with `username`, `password`, `client: "web_client"`): Apps Script exchanges the username + password for a Bearer token. The password goes straight to the WMS and is **never saved or logged**, and the **username is kept on the PC only** (browser storage; **Save settings** doesn't send it — a username saved by an older version is removed). Only the token is kept in Script Properties (the server needs it to call the WMS; never sent to the browser). The token is found at the usual places (`token`, `access_token`, `data.token`, `data.user.token`, …, a leading `Bearer ` removed) or at **Where the token is**; if none matches, the error lists the answer's field names only. When the WMS answers 401 the token is dropped and the page asks you to sign in again. After 5 failed sign-ins in 15 minutes sign-in pauses so a wrong password can't lock the WMS account. The WMS shows only the warehouse of the signed-in account, so ONT and CHINO each sign in with their own account. The production login address is assumed to be on the same host as the outbound query (`https://prd-onus.target-ai.com:18890/api/login`); change **WMS login address** if the WMS team says otherwise.
  - Any other WMS: API address, GET/POST + body, sign-in (header key, Bearer, username + password, WMS login, key in the address, OAuth2 client credentials), where the orders are, paging, and a rule to leave records out.
  - The key / token is stored in Script Properties (`WMS_PULL_SECRET`, `_CHINO`) and never sent back to the page. Enter it only in the page.
- **Reports** tab (floor leads and customer service), with **Export CSV** and **Print / PDF**. Each report combines intake orders with the staging floor history from the **Scan Log** and the live board:
  - **End of Day** (pick a day; default is today):
    - Totals: orders released, pallets and cartons released, pallets staged, pallets shipped, orders completed, and orders still open.
    - Floor activity by hour.
    - Shipped orders, with dock, last pallet out and the time from release to shipped.
    - Orders still open at end of day, with their age and stage lanes.
    - **By user:** orders each person created (with pallets and cartons), other orders they edited, orders they cancelled, and their pallets shipped that day.
    - Orders released, by customer and by picker.
    - Exceptions: orders waiting more than 24h, over/short shipments, cancelled orders still on the floor, and floor orders that are missing from intake.
  - **Order Lifecycle** (pick a date range, or a 7 days / 30 days / This month shortcut): every order released in the range, with each milestone:
    - Released, first staged, at dock and shipped.
    - The time between milestones.
    - Pallets expected vs staged vs shipped.
    - **Created by** for each order, and a **By user** summary: orders, pallets, cartons, shipped complete and average release → shipped.
    - Averages for the whole range and for each customer.

**Access (Script Properties):**

| Property | Who | Can do |
|---|---|---|
| `ACCESS_CODE` / `ACCESS_CODE_CHINO` | Floor leads | Everything, including the portal |
| `CS_CODE` / `CS_CODE_CHINO` | Customer service | Orders and reports; cannot change the staging board |
| `WMS_API_KEY` / `WMS_API_KEY_CHINO` | The WMS connection | `upsertOrders` and `listOrders` only; not a sign-in code |

**Setup:** update `Code.gs` in Apps Script, add the properties you need, then use **Deploy → Manage deployments → Edit → New version**. The `Orders` tab is created on the first save.

## Pick Planner and Picker Group Board

- **Pick Planner:** https://xperia888.github.io/outbound-stage-manager/pick-planner.html
- **Picker Group Board:** https://xperia888.github.io/outbound-stage-manager/pick-board.html

Sign in with the same code as Order Intake or the staging board (floor or CS code); the code picks the warehouse. A PC already signed in to Order Intake is signed in here too.

- **Orders:** the planner reads released orders from Order Intake (`listOrders`, last 14 days) and refreshes every minute. Cancelled orders and orders with pallets on the floor or shipped are left out.
- **Picker groups and priorities** (`pick-rules.js`, used by both pages): orders go to Etek, MFYC or SS by the Customer field (names set in Rules: paste a column from Excel, one per line, or type them with commas) and to a lane by the channel word in Order type, Reference or Notes.
  - Every group: previous-day lists first, oldest first.
  - Etek: every VCDF order cuts in ahead of everything; then LTL by FRD date (else Schedule date), carrier, SKU count (one list: the lead decides who picks what; the split into sub-teams ① and ② by cartons only happens with automatic scheduling); then Drop: TikTok, all others.
  - MFYC: Pena, SS scan, all others. SS: VC / B2C / THD, AVC, Repack, all others, Vira last.
- **Run picking arrangement** saves the pick lists to the **Pick Plan** tab (`Pick Plan CHINO` for CHINO). The board on every device reads that tab every 20 seconds.
- **Status:** tapping a list on the board sets waiting → picking → picked; **Finish packing** on a planner ticket sets packed with the pallet qty. **Clear statuses** on the board keeps packed lists.
- **Auto-scheduling is off by default** (Rules → Schedule pickers automatically). The planner only makes the pick lists, in priority order; nobody gets times or tickets until a lead assigns them. The Plan tab is then called **Picklists** and shows every list with its status (Not assigned, Picking, Picked · to pack, Packed), driver, scan times and pallets. Turn the rule on to get the old timeline and automatic tickets back.
- **Picker names:** one person typed several ways (other capitals, spaces, dots or accents, e.g. `David L.` / `david l` / `DAVID  L`) is merged by itself when the planner loads: roster, Order Intake Picker, Scan Station drivers and the saved plan all get one name, and orders imported later with another spelling get that name too. Names that only look alike (one letter apart, or `Jose M.` / `Jose Martinez`) are listed in Rules → Picker names to merge or mark as different people.
- **Light / dark mode:** the ☾ / ☀ button in the header of the planner and the board. The choice is saved on that device and shared by both pages; until someone picks, they follow the device setting.
- **Scan Station** (use a barcode scanner, or type the pick list # and press Enter):
  - **Auto** (the default) is for a scanner left ready all day: the pick list's status picks the step. 1st scan → choose the driver, 2nd scan → picking finished (confirmed by the scan), 3rd scan → pallet box. A pick list scanned into the pallet box opens that pick list instead. A list stays on the 1st step until a driver is tapped; one that already has a picker in Order Intake shows that picker as the first button (**Assign to …**). Drivers are listed A–Z under the first letter of their name. The other three buttons fix the station to one step.
  - A pick list # that is released in Order Intake but was never arranged is added to the plan on its first scan (logged as "Scanned N" under Arrangement runs; Undo takes it back out). This works even if the order has no carrier yet.
  - **Assign driver:** the lead scans a pick list and taps the driver. The list goes to picking and onto that driver's tickets. Scanning it again and tapping another driver reassigns it. The driver is also written to the order's **Picker** in Order Intake, overwriting what was there (needs the Apps Script deployment from v1.15).
  - **Finish picking:** the driver scans the pick list and confirms picking is finished.
  - **Packing:** the packer scans the pick list, types the number of pallets and presses Enter.
  - Each step is saved to the Pick Plan tab with who did it and when (`driver`, `assignedAt/By`, `pickedAt/By`, `packedAt/By`), so earlier steps are kept. Scanning an order number works when the order has one pick list.
- **Rules** (pickers, groups, LTL sub-teams, timings) are saved to the same tab, so every PC plans the same way.
- **Automatic scheduling is locked off** (`AUTO_SCHEDULE_READY` in `pick-rules.js`) until it is ready: the switch in Rules is greyed out and a saved "on" is ignored. So the planner never assigns a driver by itself (a picker from Order Intake is offered as the first button and the lead taps it), never shares LTL between sub-teams, and never adds a group to a driver.
- **Pick list #** is the order number — one order is one pick list. Only with **Schedule pickers automatically** on, a big order is split across pickers and adds the part: `DN123-1`, `DN123-2`. Parts already assigned, picked or packed before v1.34 stay split until they are done.
- **Batches:** each run adds only the new orders that can be picked before shift end (past-due orders always go in), optionally capped by **Max orders per batch**; the rest stay Not planned for the next run. Turn off **Arrange in batches** in Rules to plan everything at once.
- **Picker already set:** an order that has a Picker in Order Intake goes straight into the plan and that picker's tickets, without a run (Rules → Keep the picker customer service assigned).
- **No carrier, no arrangement:** orders without a carrier (or SCAC) show **Needs carrier** in Released orders and are left out until it is set in Order Intake.
- **Picker Tickets** has a search box that looks through every picker's tickets (order #, reference, customer, carrier…) and shows whose ticket each match is.
- **Working hours:** set from / to right on the Plan tab's picker timeline (same as Shift start / end in Rules).
- **Lane words** (VCDF, TikTok, Pena, SS scan, VC, B2C, THD, AVC, Repack, Vira) are read from Order type, Reference type, Reference, Notes and the Customer name, with the same priority rules.
- **Released orders** show the reference and have a search box (order #, reference, customer, carrier, PRO / BOL, VRID, picker, notes).
- **Assign by hand:** tick released orders, choose a picker (and Rush / On hold if needed), then **Assign and add to plan**; **Take out of plan** removes ticked orders.
- **Undo:** the Arrangement runs panel (below Released orders) has **Undo run N** (or **Undo assignment N**), which puts those orders back to Not planned on every device. Runs made before v1.3 can be undone too.
- **Adjust after the arrangement:** **Adjust** on a picker ticket moves the order to another group, sets its picker, or sets its priority: **Rush** (top of its group, ahead of the VCDF cut-in) or **On hold** (end of its group). Adjustments stay when the plan is run again and are saved with the plan.
- **Drivers across groups:** tick more than one group for a picker or driver in Rules; they get the most urgent list in any of their groups (the LTL sub-team still applies inside Etek).
- **Small parcel pickups by carrier:** Rules → Small parcel pickups lists each carrier (matched on Carrier or SCAC) with one or more pickup times a day, for example UPS `11:00, 4:30 PM`. A small parcel order is due by the first pickup of its carrier at or after its release; any other carrier uses the "Any other small parcel carrier" time. Freight that ships today is due by shift end (there is no separate freight ready-by time). Pickups show as red dashed lines on the timeline.
- **Picking speed estimates** (seconds per carton, minutes per pallet, and so on) sit in a collapsed section in Rules; click it to open.
- **Pickers from Order Intake:** a picker name on an Order Intake order (or set with Adjust) that is not in Rules yet is added automatically, and a picker who is picking a customer's list gets that customer's group added to their groups.
- **One day per page:** the Plan tab's picker timeline shows one working day. Work that doesn't fit before shift end starts the next morning, and **Previous day / Next day** pages through those days.
- **Work on Saturday:** a switch in Rules (and next to Working hours on the Plan timeline). Off: work that doesn't fit rolls from Friday to Monday. Sunday is always off.
- **Sort by priority:** Picker Tickets has **By time / By priority**. By priority sorts tickets by the Picker Group Board rules and groups them under each group's numbered priority (Etek: 1 VCDF cut-in, 2 Previous orders, 3 LTL, 4 Drop; R = Rush, H = On hold). **All tickets** shows every picker's tickets together.
- **Run on a pasted list:** Order Intake tab → **Run on a pasted list**. Paste pick list / order numbers (a column from Excel, or separated by commas or spaces; `DN123-2` counts as `DN123`) and click **Run arrangement on these**: only those orders join the plan, with no batch limit. **Tick them in Released orders** selects them instead, for Assign by hand. Numbers not found, already planned or without a carrier are listed.
- **Cards are filters:** click a summary card on the Order Intake tab (Not planned, Ship today, Past ship date, Missing carrier, CS-assigned picker…) to filter Released orders, or on the Plan tab (Ship today, Picking done by → rolling past today's shift, Labor needed → most labor first, Progress → not packed yet) to filter the Order plan. **Show all** clears it.
- **Layout:** Released orders fits its panel without scrolling sideways (headers and long numbers wrap; on small screens Released, Reference and Picker columns hide, and on phones Picker group, Carrier and Ship too). On the Plan tab, How it was arranged sits below the Order plan.
- **Version:** shown next to each page title (`VERSION` in `pick-cloud.js`, raised with each change).
- **Offline:** without signing in, the planner runs on sample orders or an Order Intake CSV export and the two pages sync only inside one browser.
- **Not in Order Intake yet:** SKU count and item data, so LTL's 3rd key and "Group same item" have nothing to work with.

After updating `Code.gs`, deploy a new version (**Deploy → Manage deployments → Edit → New version**); the `Pick Plan` tab is created on first use.

## Adding a shipment

No SLP barcodes are needed. A shipment is an order number plus a number of pallets.
- **Select Order** (header button): lists the orders customer service released in Order Intake that still have pallets to stage, oldest first.
  - Each entry shows the customer, carrier, reference, pallets left and progress.
  - Tap an order, or scan or type its number into the search box and press Enter.
  - The pallet count is prefilled with what's left, and a lane is suggested. **Add Shipment** stages them.
  - Carrier and destination come from the intake order.
  - Fully staged and cancelled orders drop off the list. The list refreshes every minute.
  - **Order not listed? Scan / type it** opens the scan window for orders that aren't in Order Intake.

- **Quick bar:** scan or type the order number and press Enter. The cursor jumps to **Pallets**; type the count and press Enter.
- **Scan Order:** the same with the camera. Scanning the order barcode fills in the order number, then you enter the number of pallets. Carrier and destination can be added here.
- **Pallet labels:** each pallet gets a label from the order number, e.g. `SO-41200-01`, `SO-41200-02`. Numbering carries on when more pallets are added to the same order later.
- **Lane:** the lane box picks a lane automatically (same order first, then an empty lane), or choose one yourself.
- **Edit order:** use **Add pallets** to add more to an existing order.

## Smart lane suggestion (short lanes first)

**Auto** in the quick bar, **Select Order** and **Find Space** suggest a lane for the whole shipment, using the number of pallets and whether they are single or 2x stacked (2x = 2 pallets per floor spot). The order of preference:

1. The lane already holding this order, if it takes the whole shipment.
2. Small parcel orders: a parcel lane that takes it all.
3. The **shortest empty lane** (smallest capacity) that takes it all, leaving as few spots unused as possible.
4. The order is already on the floor but its lane is too small: keep going in its own lane; the rest is spread over the next lanes.
5. Any lane that takes it all (least left over).
6. Nothing takes it all: start in the lane with the most room; the rest is spread over the next lanes.

Pallet count used:
- **Quick bar:** the Pallets box, or what Order Intake says is still left. Changing the count or 2x re-suggests, but a lane you picked by hand stays until you change the order or press **Auto**.
- **Select Order:** the "Pallets to stage now" box.
- **Find Space:** "Pallets to Stage", with the new default sort **Best Fit (short lanes first)**. The top lane is marked ★ Best fit.

## Small parcel lanes

Open a lane's settings (the sliders icon) and tick **Small parcel lane**. The lane gets a purple **PARCEL** badge.

- **Suggestions:** a parcel lane is only suggested for orders whose carrier is **UPS, FedEx, USPS or DHL**. The carrier comes from the order's pallets or Order Intake. The freight services of those companies (e.g. "FedEx Freight") count as regular freight.
- Small parcel orders try parcel lanes first, after their own lane, and fall back to regular lanes when the parcel lanes are full.
- When a big shipment is spread over several lanes, a regular order never spills into a parcel lane. You can still pick a parcel lane yourself.
- **Find Space:** with an order typed in, parcel lanes only show for small parcel orders. With no order, they show last, marked "Small parcel only".
- **Consolidate:** leaves small parcel pallets and parcel lanes alone (nothing is moved out of or into them).
- **Ship Today** (header button next to **Alerts**): **regular** orders whose **Ship / appt date** in Order Intake is today and that **haven't shipped yet**, with their status on the board — *Not staged yet*, *On floor* (pallets, lanes) or *At dock* — plus orders from an earlier date that still haven't shipped (**late**, listed first, in red). **Locate** highlights the order on the board. Small parcel orders are not listed (Order # starting with SPK or P + digits, drop ship, or a UPS / FedEx / USPS / DHL carrier), and shipped orders drop off the list. Tick **Small parcel orders** in the Ship Today window to also be reminded of **late** small parcel orders (past their ship date, not shipped). They're tagged "Small parcel" and added to the late count. The choice is saved in the board (`shipTodaySettings.parcelLate`), so every staging device and the TV dashboard follow it: the dashboard's Ship today card then shows **+PCL**, counts late small parcel orders in **+N late**, and draws their pallets red. The button shows the regular orders left (+ late) and turns amber while orders are left, red when any are late, green when all of today's shipped. Order Intake is re-read every minute. Dates like `2026-11-27`, `11/27/2026` or `11/27` are understood.
- **Dashboard button** (top-right corner of the header): opens the live TV dashboard for the same warehouse in a new tab (`dashboard.html?wh=ONT` / `CHINO`). On phones it shows just the monitor icon.
- **Version:** the header badge shows the app version (`APP_VERSION` in `index.html`).
- **Staging page, small parcel:** suggestions keep carriers apart: a parcel lane already holding the same carrier, then an empty parcel lane (never one holding another carrier). When the parcel lanes are full, overflow goes next to that carrier's overflow, else an empty S or N09 lane first. Staging a parcel pallet outside the parcel lanes, or into a parcel lane holding another carrier, asks first ("Stage as overflow" / "Mix carriers here").
- **Put back (cancelled orders):** when CS cancels an order after it was picked or staged (Order Intake records Cancelled At / By), its pallets turn red (CANCELLED) where they are and the red **Put back** button lists every such order: pallets with their lane / dock, and pick lists still picking / picked / packed with their driver (from the Pick Planner). The floor puts the goods back in place and presses **Put back done** (name required): the pallets come off the board, logged as PUT BACK in the Scan Log (never shipped), the pick lists leave the planner status, and the order gets Put Back At / By / Note. The Scan Station says CANCELLED for such a pick list and can confirm the put back too. A cancelled order can't be staged, sent to a dock or shipped (the TV dashboard's Ship dock skips it). Released again after a put back: the note keeps it.
- **Order # = the WMS pick list (SPK…):** every WMS order, LTL and small parcel, goes by the number on the printed list's barcode. Its DNs are in **DN #** and its ARNs (`reference_no2`) in **ARN**, several separated by commas. A DN scanned or typed still finds its order on every page, and a file row that goes by a DN updates that order instead of adding a second one. Orders of other WMSs (P…, SUB…) keep their own numbers. **Ship Kind** (`Regular` / `Small parcel`, from the WMS) decides what is small parcel, because SPK… alone no longer does; an SPK order without it counts as small parcel.
- **Change DN to SPK…** (API Connector): orders entered under their DN get their SPK. It asks the WMS for exactly those DNs (`wmsLookup_`, 200 at a time), so old orders are found as well, and fills DN # and ARN on orders that go by an SPK already. Order numbers with more text in them (`DN… / 12345`) are left. Lists them first. Then it changes the Orders tab, the staging board (live and shipped pallets; printed pallet labels keep their text), the pick plan and the pick statuses, after copying those three tabs (`… before SPK <date>`). Left alone and listed: an SPK that is an order already, or that has other DNs. The Scan Log is not changed; reports match it by DN #. For 7 days, pages that were open during the change may still send a DN: it is turned into the SPK. Nothing is written to the WMS.
- **File with SPK and DN columns:** the SPK column is the Order #, DN goes to DN #, also with a template saved for the old file. A row without an SPK goes by its DN. An SPK whose order is still here under its DN is not imported: change that DN first.
- **File import by DN:** right after the import, those orders get their SPK from the WMS (needs the WMS sign-in). Ones without a pick list yet stay under the DN and are counted.
- **Dropped connections:** some networks cut a request that waits more than a few seconds, though the script finishes. Long requests carry a job id, the answer is kept 30 minutes (`runJob_`), and the page fetches it (`jobResult`).
- **Fill carriers (ARN)…** (Orders): reads the shipping label report (CSV / Excel), matches by ARN only (case, spaces and leading zeros don't matter) and fills blank carriers on every order with that ARN. Another carrier is only replaced when ticked. ARNs with different carriers on one order are listed, not filled.
- **Export report** (Orders): an Excel file of the orders listed with the current filters, with all their fields.
- **Counting a combined parcel's pick lists:** when the first pallets of a PCL are put away, the staging page lists all its pick lists and asks to count the paper ones in hand. Scanning one in that window only checks it. For a two-carrier pick list both PCLs are counted once.
- **Combined parcel pallets (PCL):** at the Pick Planner's Scan Station, **Combine parcels** puts each scanned small parcel pick list (P…, SUB…, SPK…) on its carrier's open pallet — one carrier per pallet, one pallet per PCL number (`PCL-UPS-1217-02`). A two-carrier SPK goes on both carriers' pallets (its Carrier Split); a pick list without a carrier asks for it and saves it to Order Intake. **Close & print label** prints a centered 4×6 label (PCL number, Code 128 barcode, QR code, carrier, the pick lists and cartons). The QR code uses `vendor/qrcode-generator.js` (Kazuhiko Arase, MIT license). The PCL is an order in Order Intake (`Combined Orders`, `Combine Status`; each pick list has `Combined Into`), so staging stages and ships the PCL number like any order. Typing a pick list that's on a PCL offers the PCL; Select Order leaves out combined pick lists and open pallets. When a PCL ships, its pick lists get its Shipped Date (a two-carrier SPK once both pallets shipped). Order Intake lists PCLs only under **Parcel pallets** and leaves them out of counts and reports.
- **Two-carrier window (staging):** scanning (or choosing in Select Order) a pick list with two carriers opens one window with a line per carrier: pallets, suggested lane (never the same empty lane for both), where its pallets are already. One confirm puts them all away; a carrier left at 0 is named as not put away yet.
- **A carrier as the lane (staging):** the lane menus start with `UPS → S60`, `FedEx → S61`, `USPS`, `DHL`: the pallets go to that carrier's parcel lane (same rules as the suggestion: the carrier's own lane when one is named after it (`USPS`, `DHL`), a lane with that carrier, an empty parcel lane, another carrier's own lane, else a lane outside the parcel lanes) and the lane number is saved. An order without a carrier gets that carrier; another parcel carrier asks first; LTL and another carrier's PCL are refused.
- **Parcel lanes, one carrier each:** pallets of one carrier share a lane until it is full, and then up to 2 more (**Edit Location → Extra pallets when full**, `extraSpots` on the lane, 0–10). A shipment that would go further over goes together to the next parcel lane, or outside when none is free. Putting it there by hand asks first. The TV shows a parcel lane in red only past the extra pallets.
- **One PCL per truck:** all UPS services go on one PCL (carrier `UPS`), all USPS services on one, FedEx Ground / Home Delivery / plain FedEx on one, FedEx Express on its own; freight and other carriers by exact name (`carrierGroup_` in `Code.gs`, `carrierGroup` in the Pick Planner).
- **Scan one, put away all:** on the staging page, scanning a PCL or any one pick list on it (scan box, camera) fills in the PCL and the pallets left; Enter puts all of them away. Scanning another of its pick lists afterwards adds nothing and says where the pallets are. A pick list on two PCLs (two carriers) opens the two-carrier window with both. A PCL still open asks its pallets once and is closed with that number (`closeParcelPallet`); more pallets than packed asks first and changes the PCL. In the Pick Planner, Auto / Packing don't ask pallets for a combined pick list and offer **Combine parcels** for a small parcel one; scans made while one is being saved wait in line.
- **PCL with several pallets, and Load now:** pick lists mixed over several pallets share one PCL number. Enter **Pallets** once when closing; **Close & print labels** prints "Pallet 1 of 3"… (**Pallets…** on a closed PCL changes it). The system knows which pick lists are on the PCL, not on which of its pallets. Its pick lists are shipped when **all** its pallets shipped. **Load now** sends all its pallets from packing (or their lane) to a dock without staging: they are put in the `LOADING` location (made by the server the first time, no floor space, never suggested) with that dock, and ship with the dock when the truck leaves. Scanning a pick list that is already staged on its own asks first, then takes its own pallets off the board (Scan Log: `COMBINE`).
- **Select Order** leaves out shipped pick lists: nothing on the floor and shipped from the board, in the WMS ("Check WMS shipped" in Order Intake) or by a Shipped date that has come. A multi-carrier pick list stays while one of its carriers hasn't shipped.
- **Pick lists with more than one carrier:** some small parcel pick lists (SPK…) ship with two or more carriers. The WMS only gives one, so CS enters the split in Order Intake (**Carrier Split**, e.g. `UPS: 12; FedEx: 8`). An import file can carry it as one row per carrier (same Order #, each row its own Carrier and Cartons): the import combines them into one order (Carrier `UPS + FedEx`, Carrier Split, cartons and pallets added up). Re-importing a one-carrier row for a pick list that already has a split keeps its carriers. The Pick Planner plans it as one pick list, by the earliest pickup of its carriers. On the staging page:
  - typing the order shows **Carrier:** chips in the quick bar (cartons, pallets already staged) plus **Other…** for a carrier the floor adds;
  - every way of adding pallets asks for the carrier if none was chosen; each pallet keeps its own carrier (ready for the carrier on the SLP label);
  - suggestions put a carrier's pallets with that carrier's pallets of the order, in their own lanes;
  - **Ship** ships the whole order. For small parcel on several pallets the window also has **Ship individual pallets** (truck full): tick the ones that leave; the rest stay on the floor.
  - the pallet window has **Ship &lt;carrier&gt; pallets (n)** next to Ship Whole Order.
- **Live dashboard:** parcel lanes show the lane number with the carrier's name under it, across the lane in the carrier's color (UPS brown, FedEx violet, USPS slate, DHL yellow; two carriers get a line each; — when nothing is there), in place of the count. The staging page shows the same strip under its parcel lanes' headers. **USPS**, **DHL** and all small parcel lanes share the **Parcel** block on the right of the S lanes. Add them in the staging app with exactly those names (and tick Small parcel lane); until then they show dimmed.

## Search by location

The board's search box also finds **locations**. Type a lane name, or the start of one, to show just those lanes with all their pallets, empty lanes included. Each lane found is outlined in blue.

- `S55`, or just `55`, shows lane S55.
- `s5` shows S50–S59.
- `N09` shows every N09 location; `w06.7` shows W06.70–W06.79.
- Order #, pallet, carrier and dock searches work as before.

## Locate

**Locate** (in Alerts, Consolidate, or a card's order chip) makes the order's cards glow amber and lifts them above the rest, outlines its lanes, and fades every other card. Clear it with the **×** on the "Highlighted Order" chip.

## Pallet age on cards

Each pallet card shows how long that pallet has been on the floor: minutes, then hours, then days + hours (`2d 14h`). The colour follows the dwell alert levels: grey when normal, amber when aging, red when overdue, purple when over a week. In **Grouped** view, each order card shows **Age** = the age of the order's oldest pallet on the floor.

## Lane capacity

When a shipment doesn't fit in the chosen lane, the page offers to spread it over the next lanes in number order, for example "S52 has room for 8 of 12 pallets. Spread SO-41200 over S52 (8), S54 (4)?". It uses empty lanes, or lanes holding only that order, before lanes with other orders. 2x-stacked pairs count as one spot.
- **Spread over lanes** places them.
- **Cancel** adds nothing.
- If there isn't room anywhere, it warns instead, for example "S52 would use 20 of 8 floor spots. Put it there anyway?". **Put it anyway** puts them all in that lane.
- Moving pallets into a full lane gives the same over-capacity warning.

## Multi-device sync

Each save sends the cloud version the device last saw. If another device saved in the meantime, the server returns its board instead of overwriting it. The page then merges the two boards, keeping scans, moves and shipments from both devices, and saves again. A pallet shipped on one device stays shipped even if another device edited it.

## Scan Log

When running from Apps Script, every action is also written as a row in the sheet's **Scan Log** tab (created automatically):

| Timestamp | Action | SLP | Order | From Lane | To Lane | Stack | Carrier | Destination | Dock | Device | User | Event ID |
|---|---|---|---|---|---|---|---|---|---|---|---|---|

Actions: `SCAN`, `MOVE`, `CONSOLIDATE`, `DOCK`, `SHIP` (To Lane = dock), `REMOVE`.

- Events wait in a queue saved on the device and are sent in batches. If the connection drops, they are retried until the sheet confirms them, so nothing is lost when wifi drops.
- Retried events are never written twice (matched by Event ID).
- **Device** is a short ID saved in each browser (for example `Android-K3F9`). **User** is the Google account email, which Google only provides when the web app runs as the user accessing it, or within your Workspace domain.
- SLP and order codes are stored as text, so leading zeros are kept.

## Test board (writes test data to the sheet safely)

`…/outbound-stage-manager/?wh=TEST` opens **ONUS-TEST**, a separate board for trying things out. It needs no access code, and it only writes to the `StateChunks TEST` and `Scan Log TEST` tabs. The server allows it only while Script Property **`TEST_MODE`** is `on`. Delete that property to close it again.

## Tests

```bash
node --test tests/board-sync.test.mjs
```

Requires Node 18 or newer. No install needed.

Browser click-through tests (two devices per warehouse, real `Code.gs` against an in-memory sheet, every main button and dialog):

```bash
cd tests/e2e && npm install && npm test     # needs Python 3 + Playwright and Google Chrome
python3 tests/e2e/intake_check.py           # Order Intake portal (also needs openpyxl)
python3 tests/e2e/multicarrier_check.py     # Staging a pick list with more than one carrier
node tests/e2e/pick_check.cjs               # Pick Planner + Picker Group Board (needs the playwright npm package)
```
