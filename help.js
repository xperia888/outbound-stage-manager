/*
 * "How to use this page": short instructions with screenshots, at the top of every page.
 * Include with <script src="help.js" data-page="staging|intake|dashboard|planner|board" defer></script>
 *   - most pages: a slim bar at the very top, collapsed until clicked (the choice is remembered per page)
 *   - data-float: a "?" button instead of the bar (the TV dashboard keeps its full-screen layout); with
 *     data-after="#some-button" it sits right after that button and takes its look, else a corner button
 * Screenshots live in help/ (made by tests/e2e/help_shots.py on test data). Plain DOM, no libraries.
 */
(function () {
    const me = document.currentScript;
    const page = (me && me.dataset.page) || '';
    const float = Boolean(me && me.hasAttribute('data-float'));
    const after = (me && me.dataset.after) || '';   // float mode: put the button after this element (styled like it)
    const base = (me && me.src ? me.src.replace(/[^/]*$/, '') : '') + 'help/';

    const HELP = {
        staging: {
            title: 'Outbound Pallet Staging',
            intro: 'Track every outbound pallet from its staging lane to the dock to shipped. Every change syncs to all devices and the TV dashboard within seconds.',
            steps: [
                { h: 'Sign in', t: 'Enter the warehouse access code once on each device. The code picks the warehouse (ONT or CHINO).' },
                { h: 'Stage pallets', img: 'staging-add.jpg', t: 'In the bar under the header, scan the <b>SPK</b> QR code on the pick list (small parcel and LTL alike; a typed DN finds its SPK) and press Enter, then type the <b>number of pallets</b> and press Enter. The lane box suggests the best lane (the same order first, then the shortest empty lane) — keep it or choose another. Tick <b>2x Stack</b> for double-stacked pallets. <b>Select Order</b> lists the orders customer service released in Order Intake, with the pallets they (or packing) entered. You can stage more or fewer: if no more are coming, tick or press <b>That\'s all</b>, and your number becomes the total.' },
                { h: 'Small parcel: choose the carrier, not the lane', img: 'staging-parcel-lane.jpg', t: '<b>1</b> Scan the order. <b>2</b> In the lane box choose <b>UPS</b>, <b>FedEx</b>, <b>USPS</b> or <b>DHL</b>: the arrow shows the lane it goes to. <b>3</b> Type the pallets. <b>4</b> Press <b>Add Shipment</b>. One carrier per lane: the same carrier fills it, then 2 more pallets are fine; after that the pallets go to another parcel lane, or outside them when none is free (it asks first).' },
                { h: 'Set up a small parcel lane', img: 'staging-lane-extra.jpg', t: 'Press the settings icon on the lane. <b>1</b> Tick <b>Small parcel lane</b>. <b>2</b> <b>Extra pallets when full</b>: how many more of the same carrier may stand in front (2 to start; use 1 or 0 where the aisle is narrow). <b>3</b> <b>Save Location</b>. If the lane box says <b>no parcel lane free</b> while one is empty, that lane is not ticked.' },
                { h: 'Find an order, lane or carrier', img: 'staging-board.jpg', t: 'Type in the search box: matching lanes are highlighted here and flash on the TV dashboard. <b>Find Space</b> lists lanes with room, best fit first. Colours show how long pallets have waited.' },
                { h: 'Move, load and ship', img: 'staging-pallet.jpg', t: 'Tap a pallet card to open it: <b>Move This SLP to Location</b>, set its <b>Loading Dock</b>, or ship it with <b>Ship This SLP</b> / <b>Ship Whole Order</b>. Shipped pallets leave the floor and go into the Scan Log.' },
                { h: 'Ship: the whole order, or some pallets', img: 'staging-ship-some.jpg', t: '<b>Ship</b> on a card ships the whole order: press <b>1 Ship all</b>. Small parcel and the truck is full? Press <b>2 Ship individual pallets</b>, <b>3</b> tick the pallets that leave, and press <b>4 Ship</b>. The others stay on the floor, and the order counts as shipped when the last one leaves.' },
                { h: 'Pick lists with more than one carrier', img: 'staging-two-carriers.jpg', t: 'Some small parcel pick lists (SPK…) ship with two or more carriers. Scan one and press Enter: a window shows each carrier with its suggested lane. Type the pallets for <b>1</b> and <b>2</b>, then press <b>3 Put away</b> once for both. Leave 0 if a carrier isn\'t here yet: staging tells you it is not put away; scan the pick list again later. <b>+ Other carrier</b> adds one that isn\'t listed. Open a pallet to <b>Ship &lt;carrier&gt; pallets</b> for just that carrier.' },
                { h: 'Cancelled orders: put back', t: 'When CS cancels an order in Order Intake after it was picked or staged, its pallets turn <b>red</b> (CANCELLED) where they are, and the red <b>Put back</b> button counts them. It lists every cancelled order with its lanes / dock and pallets, and pick lists still being picked or packed (with the driver). Put the goods back right there, then press <b>Put back done</b> — no need to move them anywhere first. A cancelled order can\'t be staged, sent to a dock or shipped.' },
                { h: 'Combined parcel pallets (PCL)', img: 'staging-pcl.jpg', t: 'Small parcel pick lists packed together have a PCL label (e.g. <b>PCL-UPS-1217-02</b>). Scan that label <b>or any one of its pick lists</b>: <b>1</b> the PCL and <b>2</b> all its pallets are filled in, so press <b>Enter</b> once and they are all put away. No need to scan the other pick lists: a second one only says where they are. A two-carrier pick list shows both PCLs in one window. If the PCL is still being packed, enter its pallets once for all of them. Opening the pallet lists its pick lists. Shipping all its pallets ships all of them in Order Intake. Pallets sent straight to a dock from packing (<b>Load now</b>) are in <b>LOADING</b>: they take no staging spot, and ship with their dock.' },
                { h: 'Count the pick lists of the group', img: 'staging-pcl-count.jpg', t: 'Before a PCL goes on the floor, a window lists all its pick lists. <b>1</b> Count the paper pick lists in your hand: the number must be the same. <b>2</b> Same: press <b>All … here</b> (or Enter) and the pallets are put away. Not the same: scan each pick list in this window. The ones checked turn green, the missing one is named, and one that belongs to another group says <b>NOT in this group</b>.' },
                { h: 'Stay ahead of the day', img: 'staging-shiptoday.jpg', t: '<b>Ship Today</b> lists regular orders due today (and late ones) that haven\'t shipped; tick the box to include small parcel. <b>Alerts</b> shows pallets waiting too long. <b>Consolidate</b> suggests moves that free up lanes. <b>EOD Report</b> and <b>Backup</b> save the day. <b>Dashboard</b> (top right) opens the TV view.' }
            ]
        },
        intake: {
            title: 'Order Intake',
            intro: 'Customer service releases orders to the warehouse here. The staging board, the TV dashboard and the Pick Planner all read these orders.',
            steps: [
                { h: 'Sign in', t: 'Enter the customer service access code and <b>your name</b>. Every change is saved with your name. Sign out when you leave a shared PC.' },
                { h: 'Find orders', img: 'intake-orders.jpg', t: 'The cards at the top are filters — click <b>Waiting for floor</b>, <b>Missing carrier</b>, <b>Missing schedule date</b> and so on. Search by SPK, DN, ARN, customer, lane or carrier. Click a DN to copy it. <b>Released</b> shows the last 3 weeks by default. The Floor column shows live progress from the staging board. <b>Ready</b> is when packing entered the pallet qty in the Pick Planner; <b>Shipped</b> is when the last pallet was marked shipped. <b>Part shipped</b> = fewer pallets shipped than packed; if the rest isn\'t coming, the floor presses <b>That\'s all</b> in Select Order, or you enter the <b>Shipped date</b>.' },
                { h: 'Release one order', img: 'intake-new.jpg', t: '<b>+ New Order</b>: Order # and Customer are required; add the release window, pallets, carrier, SCAC and <b>schedule date</b>. Press <b>Release order</b> (or <b>Save &amp; add another</b>).' },
                { h: 'Pick lists with more than one carrier', t: 'The WMS gives a small parcel pick list one carrier. If it ships with several, open it and press <b>+ Add carrier</b> under Carrier, then enter each carrier and its cartons (e.g. UPS 12, FedEx 8). The Floor column shows each carrier\'s pallets, and carriers the floor added. The <b>Multi-carrier pick lists</b> filter lists them. In an import file, give each carrier its own row (same pick list #, its carrier and cartons) — they are combined into one pick list. The Pick Planner still plans it as one pick list.' },
                { h: 'Import a WMS file', img: 'intake-import.jpg', t: '<b>Import from WMS</b>: drop an Excel or CSV export, match its columns to the order fields (save the matching as a <b>template</b> for next time), check the preview, then import. Orders already here are updated by Order #. Rows that go by a DN get their SPK from the WMS right after the import (sign in to the WMS first, under API Connector).' },
                { h: 'Pull straight from the WMS', img: 'intake-api.jpg', t: '<b>API Connector</b>: press <b>Sign in to WMS</b>, choose the WMS warehouse, pick the <b>created</b> date range, then <b>Pull orders</b>. Every pick list comes in under its <b>SPK</b>, with its DN and ARN. A pull only adds new orders; on ones already here it only fills a missing DN or ARN. <b>Change DN to SPK…</b> puts older orders under their SPK: check the list, then press <b>Change</b> when nobody is scanning. <b>Why isn\'t an order pulled?</b> checks a DN or pick list.' },
                { h: 'Fill carriers from the label report', t: '<b>Fill carriers (ARN)…</b>: choose the report with <b>ARN</b> and <b>carrier</b>. Check the list, then press <b>Fill</b>. Orders with another carrier stay as they are unless you tick <b>Replace them too</b>.' },
                { h: 'Export a report', t: 'Set the filters so the list shows the orders you want, then press <b>Export report</b>: an Excel file with SPK, DN, ARN and everything else about them.' },
                { h: 'Change many at once', img: 'intake-select.jpg', t: '<b>☐ Select</b>, tick orders (or pick an import batch), then <b>Set schedule date…</b> or <b>Delete selected…</b>. <b>Check WMS shipped</b> moves orders the WMS shows shipped to Shipped. <b>Reports</b> has the day\'s summaries.' }
            ]
        },
        dashboard: {
            title: 'Outbound Staging — Live (TV dashboard)',
            intro: 'A live, read-only view of the staging floor for the warehouse TV. It refreshes every 10 seconds; nothing here changes the board except shipping a dock.',
            steps: [
                { h: 'Sign in once', t: 'Enter the warehouse access code on the TV. The code picks the warehouse; the TV stays signed in.' },
                { h: 'Read the floor', img: 'dashboard-floor.jpg', t: 'Loading docks across the top, the S lanes, then the other zones — laid out like the floor. Each square is a pallet: <b>blue</b> staged, <b>purple</b> at a dock, <b>amber → red</b> waiting too long, red stripes = late order. Small parcel shows the carrier letter (U UPS · F FedEx · P USPS · D DHL). The cards on top count pallets, open orders, docks, aging and <b>Ship today</b>.' },
                { h: 'Ship a whole dock', img: 'dashboard-dock.jpg', t: 'Click a loading dock card to see the orders and pallets loaded there, then <b>Ship</b> them all at once when the truck leaves.' },
                { h: 'Searches flash here', t: 'When someone searches the staging page for an order, location or carrier, the matching lanes flash on this screen for a few seconds. <b>Dark / Light theme</b> and <b>3D</b> (turn off on a slow PC) are next to the title.' }
            ]
        },
        planner: {
            title: 'Outbound Pick Planner',
            intro: 'Turns the orders released in Order Intake into pick lists, then tracks each list from picking to packing.',
            steps: [
                { h: 'Sign in', t: 'Use the same access code as Order Intake (it picks the warehouse) and your name. <b>Not now, use offline data</b> lets you try it on sample orders.' },
                { h: 'Make the pick lists', img: 'planner-intake.jpg', t: 'The <b>Order Intake</b> tab lists released orders not in the plan yet; the cards are filters (Ship today, Past ship date, Missing carrier…). Press <b>Run picking arrangement</b> to make pick lists in priority order, or tick orders and assign them by hand. Orders without a carrier wait until one is set in Order Intake.' },
                { h: 'Follow every list', img: 'planner-plan.jpg', t: '<b>Picklists</b> shows each list with its group and status: not assigned → picking → picked → packed. Click a card to filter.' },
                { h: 'Scan at the station', img: 'planner-scan.jpg', t: '<b>Scan Station</b>: scan or type the pick list # and press Enter. Scan the <b>SPK</b> QR code; a DN works too. <b>Auto</b> does the next step; or choose <b>Assign driver</b>, <b>Finish picking</b> or <b>Packing</b>. A pick list cancelled in Order Intake says <b>CANCELLED</b>: put the goods back and press <b>Put back done</b>.' },
                { h: 'Combine small parcel pick lists', t: '<b>Combine parcels</b> (Scan Station): scan each small parcel pick list (P…, SUB…, SPK…). It goes on its carrier\'s open pallet, shown in big letters, e.g. <b>UPS → PCL-UPS-1217-02</b>. Carriers on the same truck share one: all UPS services, all USPS services, FedEx Ground with Home Delivery. FedEx Express has its own. A two-carrier SPK goes on both pallets; one without a carrier asks for it. <b>Undo last scan</b> takes one off. Scan as fast as you like: scans wait their turn. The Packing step does not ask pallets for a combined pick list. Pick lists mixed over several pallets? Keep scanning, enter <b>Pallets</b> once at the end (e.g. 3), then press <b>Close &amp; print labels</b>: one label per pallet. <b>Load now</b> sends them straight to the dock without staging; they count as shipped when the truck leaves and that dock is shipped. The floor stages and ships the PCL number; its pick lists ship with it.' },
                { h: 'Tickets and rules', t: '<b>Picker Tickets</b> shows each picker\'s lists (search, by time or by priority). <b>Rules</b> sets pickers, picker groups, shift hours, Saturday work and small parcel pickup times — saved for every PC.' }
            ]
        },
        board: {
            title: 'Picker Group Board',
            intro: 'A read-only overview of picking for a TV or big screen, from the Pick Planner\'s pick lists.',
            steps: [
                { h: 'Sign in', t: 'Use the same access code as Order Intake, or open it from the Pick Planner on the same PC (<b>Picker Group Board →</b>).' },
                { h: 'Read the board', img: 'board-overview.jpg', t: '<b>Cutoff countdown</b> to each carrier pickup and shift end, <b>progress</b> per Picker Group, the leaderboards, then the <b>pick lists by group</b> — <b>NEXT</b> marks the list each group picks next.' },
                { h: 'Status comes from the Scan Station', t: 'Picking / Picked / Packed are set by scanning in the Pick Planner; this board never changes anything. Use <b>⛶ Full screen</b> on a TV, <b>Hide picked</b> to shorten the lists, and <b>Dark mode</b> as you like.' }
            ]
        }
    };
    const h = HELP[page];
    if (!h) return;

    const css = `
#ohelp-bar{font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#eef6ff;border-bottom:1px solid #bfdbfe;color:#0f172a;position:relative;z-index:40}
#ohelp-bar>.ohelp-row{display:flex;align-items:center;gap:10px;padding:5px 14px;flex-wrap:wrap}
#ohelp-toggle{display:inline-flex;align-items:center;gap:6px;background:#1d4ed8;color:#fff;border:0;border-radius:999px;padding:4px 12px;font:600 13px/1.4 inherit;cursor:pointer}
#ohelp-toggle:hover{background:#1e40af}#ohelp-toggle:focus-visible,.ohelp-shot:focus-visible,.ohelp-x:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
#ohelp-bar .ohelp-intro{color:#334155;font-size:13px;flex:1;min-width:200px}
.ohelp-panel{padding:4px 14px 14px;max-height:72vh;overflow:auto}
.ohelp-steps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;counter-reset:ohs}
.ohelp-steps li{background:#fff;border:1px solid #dbeafe;border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;counter-increment:ohs}
.ohelp-steps h3{margin:0;font-size:14px;font-weight:700;color:#0f172a;display:flex;gap:8px;align-items:center}
.ohelp-steps h3::before{content:counter(ohs);display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#1d4ed8;color:#fff;font-size:12px;flex:none}
.ohelp-steps p{margin:0;font-size:13px;color:#334155}
.ohelp-shot{display:block;padding:0;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;cursor:zoom-in;margin-top:auto}
.ohelp-shot img{display:block;width:100%;height:150px;object-fit:cover;object-position:top left}
.ohelp-note{margin:10px 0 0;font-size:12px;color:#64748b}
#ohelp-float{position:fixed;left:12px;bottom:12px;z-index:9000;width:38px;height:38px;border-radius:50%;border:0;background:#1d4ed8;color:#fff;font:700 18px/1 system-ui,sans-serif;cursor:pointer;opacity:.55;box-shadow:0 4px 14px rgba(0,0,0,.3)}
#ohelp-float:hover,#ohelp-float:focus-visible{opacity:1;outline:3px solid #f59e0b}
.ohelp-modal{position:fixed;inset:0;z-index:9500;background:rgba(15,23,42,.72);display:grid;place-items:center;padding:16px}
.ohelp-modal>.ohelp-card{background:#eef6ff;border-radius:14px;max-width:1200px;width:100%;max-height:92vh;overflow:auto;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a}
.ohelp-card-h{display:flex;align-items:center;gap:10px;padding:12px 14px 6px}.ohelp-card-h h2{margin:0;font-size:18px;flex:1}
.ohelp-x{border:0;background:#fff;border-radius:8px;width:36px;height:36px;font-size:20px;cursor:pointer;color:#0f172a}
.ohelp-big{max-width:96vw;max-height:88vh;border-radius:10px;box-shadow:0 20px 50px rgba(0,0,0,.5);background:#fff}
.ohelp-cap{color:#fff;font:600 14px/1.4 system-ui,sans-serif;margin-top:8px;text-align:center}
@media print{#ohelp-bar,#ohelp-float{display:none!important}}`;
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const key = 'ohelp.open.' + page;
    const store = { get: () => { try { return localStorage.getItem(key) === '1'; } catch (e) { return false; } },
                    set: v => { try { localStorage.setItem(key, v ? '1' : '0'); } catch (e) { /* private mode */ } } };

    function stepsHtml() {
        return `<ol class="ohelp-steps">${h.steps.map((s, i) => `<li><h3>${esc(s.h)}</h3><p>${s.t}</p>${s.img
            ? `<button type="button" class="ohelp-shot" data-img="${esc(s.img)}" data-cap="${esc((i + 1) + '. ' + s.h)}" aria-label="Enlarge screenshot: ${esc(s.h)}"><img src="${base + s.img}" alt="Screenshot: ${esc(s.h)}" loading="lazy"></button>` : ''}</li>`).join('')}</ol>
            <p class="ohelp-note">Screenshots are from a test board, so orders and numbers differ from yours.</p>`;
    }

    /** Full-size screenshot; Esc, a click or the button closes it. */
    function enlarge(img, cap) {
        const back = document.activeElement;
        const m = document.createElement('div');
        m.className = 'ohelp-modal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', cap);
        m.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center"><img class="ohelp-big" src="${base + img}" alt="${esc(cap)}"><div class="ohelp-cap">${esc(cap)} — click or press Esc to close</div></div>`;
        const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); if (back && back.focus) back.focus(); };
        const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
        m.addEventListener('click', close);
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(m);
        m.tabIndex = -1; m.focus();
    }
    function wireShots(root) {
        root.querySelectorAll('.ohelp-shot').forEach(b => b.addEventListener('click', () => enlarge(b.dataset.img, b.dataset.cap)));
    }

    function mountBar() {
        const bar = document.createElement('section');
        bar.id = 'ohelp-bar';
        bar.setAttribute('aria-label', 'How to use this page');
        bar.innerHTML = `<div class="ohelp-row"><button type="button" id="ohelp-toggle" aria-expanded="false" aria-controls="ohelp-panel">
            <span aria-hidden="true">?</span> How to use this page <span class="ohelp-caret" aria-hidden="true">▾</span></button>
            <span class="ohelp-intro">${esc(h.intro)}</span></div>
            <div class="ohelp-panel" id="ohelp-panel" hidden>${stepsHtml()}</div>`;
        document.body.insertBefore(bar, document.body.firstChild);
        const btn = bar.querySelector('#ohelp-toggle'), panel = bar.querySelector('#ohelp-panel'), caret = bar.querySelector('.ohelp-caret');
        const show = open => { panel.hidden = !open; btn.setAttribute('aria-expanded', String(open)); caret.textContent = open ? '▴' : '▾'; };
        btn.addEventListener('click', () => { const open = panel.hidden; show(open); store.set(open); });
        show(store.get());
        wireShots(bar);
    }

    function mountFloat() {
        const btn = document.createElement('button');
        btn.id = 'ohelp-float'; btn.type = 'button'; btn.textContent = '?';
        const anchor = after && document.querySelector(after);
        btn.title = 'How to use this page'; btn.setAttribute('aria-label', 'How to use this page');
        btn.addEventListener('click', () => {
            const m = document.createElement('div');
            m.className = 'ohelp-modal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'ohelp-h');
            m.innerHTML = `<div class="ohelp-card"><div class="ohelp-card-h"><h2 id="ohelp-h">How to use: ${esc(h.title)}</h2><button type="button" class="ohelp-x" aria-label="Close">×</button></div>
                <p style="margin:0 14px 8px;color:#334155">${esc(h.intro)}</p><div class="ohelp-panel">${stepsHtml()}</div></div>`;
            const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); btn.focus(); };
            const onKey = e => { if (e.key === 'Escape' && !document.querySelector('.ohelp-big')) { e.stopPropagation(); close(); } };
            m.addEventListener('click', e => { if (e.target === m) close(); });
            m.querySelector('.ohelp-x').addEventListener('click', close);
            document.addEventListener('keydown', onKey, true);
            document.body.appendChild(m);
            wireShots(m);
            m.querySelector('.ohelp-x').focus();
        });
        if (anchor) {
            btn.id = 'ohelp-inline'; btn.className = anchor.classList[0] || ''; btn.textContent = '? Help';
            anchor.insertAdjacentElement('afterend', btn);
        } else document.body.appendChild(btn);
    }

    function start() {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
        (float ? mountFloat : mountBar)();
    }
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
