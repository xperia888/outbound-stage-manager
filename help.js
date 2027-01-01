/*
 * "Tutorial": step by step guides, one picture per step, in Chinese and English.
 * Include with <script src="help.js" data-page="staging|intake|dashboard|planner|board" data-after="#some-button" defer></script>
 *   - the Tutorial button sits right after data-after, at the top right of the page
 *   - it opens a list of things to do; a guide shows one step at a time with Back / Next (arrow keys work too)
 * Pictures live in help/: t-<guide>-<step>.jpg, made by tests/e2e/tutorial_shots.py on test data, the place to press
 * circled. "More details" keeps the longer notes (pictures by tests/e2e/help_shots.py). Plain DOM, no libraries.
 */
(function () {
    const me = document.currentScript;
    const page = (me && me.dataset.page) || '';
    const after = (me && me.dataset.after) || '';
    const base = (me && me.src ? me.src.replace(/[^/]*$/, '') : '') + 'help/';

    // Each guide: id (also the picture name), the title and its steps, [Chinese, English]
    const GUIDES = {
        staging: [
            { id: 'stage', t: ['放板（LTL 和一般单）', 'Stage pallets (LTL and regular)'], s: [
                ['扫拣货单上的 SPK，按 Enter。', 'Scan the SPK on the pick list and press Enter.'],
                ['看一下建议的 lane。要放别的地方就在这里改。', 'Check the suggested lane. Change it here if you want another.'],
                ['填这次放几版。', 'Type how many pallets you are putting away.'],
                ['按 Add Shipment。板就出现在那条 lane 里。', 'Press Add Shipment. The pallets show in that lane.']] },
            { id: 'parcel', t: ['小包放板：选承运商', 'Small parcel: choose the carrier'], s: [
                ['扫小包拣货单的 SPK，按 Enter。', 'Scan the SPK of the small parcel list and press Enter.'],
                ['在 lane 里选承运商，例如 UPS。系统自动给 lane 号。', 'In the lane box choose the carrier, e.g. UPS. The system picks the lane.'],
                ['填版数，按 Add Shipment。一条 lane 只放一个承运商。', 'Type the pallets and press Add Shipment. One carrier per lane.']] },
            { id: 'two', t: ['一张单有两个承运商', 'One pick list, two carriers'], s: [
                ['扫 SPK，按 Enter，会跳出这个窗口。', 'Scan the SPK and press Enter. This window opens.'],
                ['每个承运商分别填版数。还没到的填 0。', 'Type the pallets of each carrier. Leave 0 if one is not here yet.'],
                ['按 Put away，一次放好。', 'Press Put away once for both.']] },
            { id: 'pcl', t: ['合并小包（PCL）', 'Combined small parcel (PCL)'], s: [
                ['扫 PCL 标签，或扫里面任何一张拣货单。PCL 和版数会自动填好，按 Enter。', 'Scan the PCL label or any one of its pick lists. The PCL and pallets are filled in. Press Enter.'],
                ['数手上的拣货单，张数要跟窗口一样。不一样就在这里一张一张扫。', 'Count the pick lists in your hand: the number must match. If not, scan them here one by one.'],
                ['张数对了，按绿色按钮，整组放好。', 'It matches: press the green button and the whole group is put away.']] },
            { id: 'ship', t: ['发货', 'Ship'], s: [
                ['在搜索框输入单号，找到那张单的板。', 'Type the order in the search box to find its pallets.'],
                ['按板上的 Ship。', 'Press Ship on a pallet.'],
                ['确认窗口会写明几版。没错就确认，整张单发走。', 'The window says how many pallets. Confirm, and the whole order ships.']] },
            { id: 'shipsome', t: ['车装不下，只发几版（小包）', 'Truck is full: ship some pallets (small parcel)'], s: [
                ['按 Ship 后，选 Ship individual pallets。', 'After Ship, choose Ship individual pallets.'],
                ['勾这次装车的板。', 'Tick the pallets that leave now.'],
                ['按 Ship。没勾的留在现场，下次再发。', 'Press Ship. The others stay on the floor for the next truck.']] },
            { id: 'putback', t: ['订单取消了：放回去', 'Cancelled order: put it back'], s: [
                ['红色的板就是已取消的单。按 Put back。', 'Red pallets are cancelled orders. Press Put back.'],
                ['填你的名字。把货放回原位后，按 Put back done。', 'Type your name. When the goods are back in place, press Put back done.']] },
            { id: 'today', t: ['看今天要发什么', 'See what ships today'], s: [
                ['按 Ship Today。', 'Press Ship Today.'],
                ['这里列出今天要发的单、在哪里、哪些迟了。', 'It lists today\'s orders, where they are and which are late.']] }
        ],
        intake: [
            { id: 'pull', t: ['从 WMS 拉单', 'Pull orders from the WMS'], s: [
                ['打开 API Connector。', 'Open API Connector.'],
                ['选仓库。第一次或登录过期时，先登录 WMS。', 'Choose the warehouse. Sign in to the WMS first if asked.'],
                ['选日期范围，平常用 Yesterday + today。', 'Choose the dates. Normally Yesterday + today.'],
                ['按 Pull orders，等大约 1 分钟。', 'Press Pull orders and wait about a minute.'],
                ['按 Check rows。', 'Press Check rows.'],
                ['看一下新单数量，按 Import。', 'Check the number of new orders and press Import.']] },
            { id: 'file', t: ['导入 Excel 文件', 'Import an Excel file'], s: [
                ['打开 Import from WMS，把文件拖进来。', 'Open Import from WMS and drop the file here.'],
                ['检查栏位有没有对上。SPK 对到 Order #，DN 对到 DN #。', 'Check that the columns match: SPK to Order #, DN to DN #.'],
                ['按 Check rows。', 'Press Check rows.'],
                ['有红色 Problem 的行不会导入。没问题就按 Import。', 'Rows with a red Problem are not imported. Press Import.'],
                ['等它显示换好 SPK。没填 SPK、只有 DN 的单会自动去 WMS 补，WMS 要先登录。', 'Wait for the SPK line. Rows with only a DN get their SPK from the WMS by themselves; be signed in to the WMS.']] },
            { id: 'spk', t: ['把 DN 改成 SPK', 'Change DN to SPK'], s: [
                ['在 API Connector 按 Change DN to SPK…，等大约 1 分钟。', 'In API Connector press Change DN to SPK… and wait about a minute.'],
                ['先看清单。再按黄色按钮，这一步才会真的改。最好在没人扫描时做。', 'Check the list, then press the yellow button: only this changes them. Best when nobody is scanning.'],
                ['看到绿色结果就完成了。刷新其他设备的页面。', 'The green line means done. Refresh the pages on the other devices.']] },
            { id: 'new', t: ['手动加一张单', 'Add one order by hand'], s: [
                ['按 + New Order。', 'Press + New Order.'],
                ['填 Order #（SPK）和 Customer，这两个一定要填。', 'Fill in Order # (SPK) and Customer. Both are required.'],
                ['按 Release order，现场马上看得到。', 'Press Release order. The floor sees it right away.']] },
            { id: 'arn', t: ['用打单报表补 carrier', 'Fill carriers from the label report'], s: [
                ['按 Fill carriers (ARN)…，选打单程序给的报表。', 'Press Fill carriers (ARN)… and choose the label report.'],
                ['检查 ARN 和 Carrier 两栏有没有选对。', 'Check that the ARN and Carrier columns are right.'],
                ['看清单，按 Fill。已有别的 carrier 的单，勾了才会换。', 'Check the list and press Fill. Orders with another carrier only change if you tick the box.']] },
            { id: 'report', t: ['导出报表', 'Export a report'], s: [
                ['用筛选选出要的单。列表里看到什么，就导出什么。', 'Filter the list. The report has exactly the orders you see.'],
                ['按 Export report，下载 Excel。', 'Press Export report to download the Excel file.']] },
            { id: 'cancel', t: ['取消订单', 'Cancel an order'], s: [
                ['点那张单。', 'Click the order.'],
                ['按 Cancel order。现场会看到红色，要把货放回去。', 'Press Cancel order. The floor sees it in red and puts the goods back.']] },
            { id: 'paper', t: ['拣货单回到办公室', 'Pick lists back in the office'], s: [
                ['打开 Picklists Back，扫拣货单上的 SPK。', 'Open Picklists Back and scan the SPK on the paper.'],
                ['左边是还没回来的单，右边是今天回来的。', 'On the left the ones still out, on the right the ones back today.']] }
        ],
        planner: [
            { id: 'plan', t: ['排拣货单', 'Make the pick lists'], s: [
                ['在 Order Intake 这页，看还没排的单。', 'The Order Intake tab shows the orders not planned yet.'],
                ['按 Run picking arrangement，按优先顺序排好。', 'Press Run picking arrangement to put them in priority order.'],
                ['到 Picklists 看每张单的进度。', 'Open Picklists to follow every list.']] },
            { id: 'assign', t: ['第 1 次扫：派给司机', '1st scan: assign the driver'], s: [
                ['打开 Scan Station，选 Auto。', 'Open Scan Station and choose Auto.'],
                ['扫拣货单上的 SPK。', 'Scan the SPK on the pick list.'],
                ['点司机的名字。', 'Tap the driver.']] },
            { id: 'done', t: ['第 2 次扫：拣完了', '2nd scan: picking is done'], s: [
                ['拣完后再扫同一张 SPK，就会记成拣完。', 'Scan the same SPK again when picking is done. That is all.']] },
            { id: 'pack', t: ['第 3 次扫：打包，填版数', '3rd scan: packing, enter the pallets'], s: [
                ['打包完再扫一次 SPK，填版数。', 'Scan the SPK again after packing and type the pallets.'],
                ['按保存。Order Intake 会显示 Ready。', 'Save it. Order Intake shows the order as Ready.']] },
            { id: 'combine', t: ['几张小包单混在一起打包', 'Pack several small parcel lists together'], s: [
                ['在 Scan Station 选 Combine parcels。', 'In Scan Station choose Combine parcels.'],
                ['一张一张扫。系统按承运商分 PCL。', 'Scan the lists one by one. Each carrier gets its own PCL.'],
                ['全部扫完，填总共几版。', 'When all are scanned, type the total pallets.'],
                ['按 Close & print labels，一版贴一张标签。', 'Press Close & print labels: one label per pallet.']] }
        ],
        dashboard: [
            { id: 'tv', t: ['看懂大屏', 'Read the screen'], s: [
                ['每个方块是一版。蓝色在 lane，紫色在 dock，黄到红是放太久。', 'Each square is a pallet. Blue is in a lane, purple at a dock, amber to red is waiting too long.'],
                ['上面的卡片是总数和今天要发的单。', 'The cards on top are the totals and what ships today.']] },
            { id: 'dock', t: ['整个 dock 发车', 'Ship a whole dock'], s: [
                ['点有货的 dock。', 'Click the dock that is loaded.'],
                ['核对单号和版数。车走了再按 Ship。', 'Check the orders and pallets. Press Ship when the truck leaves.']] }
        ],
        board: [
            { id: 'board', t: ['看懂拣货大屏', 'Read the picking board'], s: [
                ['上面是各承运商的截止倒数和进度。', 'On top: the countdown to each carrier pickup and the progress.'],
                ['每组下面标 NEXT 的，就是下一张要拣的单。', 'NEXT marks the list each group picks next.']] }
        ]
    };
    const MORE = ['更多说明（英文）', 'More details'];

    const DETAILS = {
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
    const d = DETAILS[page], guides = GUIDES[page];
    if (!d || !guides) return;

    const css = `
#tut-btn{display:inline-flex;align-items:center;gap:6px;background:#facc15;color:#111827;border:0;border-radius:8px;padding:7px 12px;font:800 13px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;white-space:nowrap;flex:none}
#tut-btn:hover{background:#fde047}#tut-btn:focus-visible,.tut button:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
.tut{position:fixed;inset:0;z-index:9500;background:rgba(15,23,42,.75);display:flex;align-items:center;justify-content:center;padding:14px;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;color:#0f172a}
.tut *{box-sizing:border-box}.tut button{font:inherit;cursor:pointer}
.tut-card{background:#fff;border-radius:16px;width:min(1120px,100%);max-height:96vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.tut-h{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #e2e8f0}.tut-h h2{margin:0;font-size:19px;font-weight:800;flex:1;min-width:0}
.tut-h button{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:6px 12px;font-weight:700;font-size:14px}
.tut-b{overflow:auto;padding:16px;flex:1;min-height:0}
.tut-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
.tut-list button{display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;border:2px solid #dbeafe;background:#f8fbff;color:#0f172a;border-radius:12px;padding:16px;font-size:17px;font-weight:700}
.tut-list button:hover{border-color:#1d4ed8;background:#eff6ff}.tut-list small{color:#64748b;font-size:13px;font-weight:600;white-space:nowrap}
.tut-say{display:flex;gap:12px;align-items:center;margin:0 0 12px;font-size:20px;font-weight:700}
.tut-say b{flex:none;width:36px;height:36px;border-radius:50%;background:#dc2626;color:#fff;display:grid;place-items:center;font-size:18px}
.tut-pic{display:block;max-width:100%;max-height:60vh;margin:0 auto;border:1px solid #cbd5e1;border-radius:10px}
.tut-f{display:flex;align-items:center;gap:10px;padding:12px 16px;border-top:1px solid #e2e8f0}
.tut-dots{flex:1;display:flex;justify-content:center;gap:8px}.tut-dots i{width:10px;height:10px;border-radius:50%;background:#cbd5e1}.tut-dots i.on{background:#1d4ed8}
.tut-f button{border-radius:10px;padding:11px 22px;font-weight:800;border:1px solid #cbd5e1;background:#fff;color:#0f172a}.tut-f .go{background:#1d4ed8;border-color:#1d4ed8;color:#fff;min-width:130px}
.tut-f button:disabled{visibility:hidden}
.tut-more{margin-top:16px;background:none;border:0;color:#1d4ed8;text-decoration:underline;padding:4px 0;font-size:14px}
.tut-notes{margin:0;padding:0;list-style:none;display:grid;gap:12px}.tut-notes li{border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;font-size:14px}.tut-notes h3{margin:0 0 4px;font-size:15px;font-weight:800}.tut-notes p{margin:0;color:#334155}.tut-notes img{display:block;max-width:100%;max-height:340px;margin-top:8px;border:1px solid #e2e8f0;border-radius:8px}
.tut-note{margin:12px 0 0;font-size:13px;color:#64748b}
@media (max-width:640px){.tut{padding:0}.tut-card{max-height:100vh;height:100%;border-radius:0}.tut-say{font-size:18px}}
@media print{#tut-btn,.tut{display:none!important}}`;
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    let lang = 1;   // 0 Chinese, 1 English
    try { const v = localStorage.getItem('tutorial.lang'); lang = v === '0' || v === '1' ? Number(v) : (/^zh/i.test(navigator.language || '') ? 0 : 1); } catch (e) { /* private mode */ }
    const say = (zh, en) => (lang ? en : zh);

    function open() {
        const back = document.activeElement;
        let guide = null, n = 0, notes = false;
        const m = document.createElement('div');
        m.className = 'tut'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'tut-title');
        const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); if (back && back.focus) back.focus(); };
        function draw() {
            const steps = guide ? guide.s : [], last = n === steps.length - 1;
            const body = guide
                ? `<p class="tut-say" aria-live="polite"><b>${n + 1}</b><span>${esc(steps[n][lang])}</span></p><img class="tut-pic" src="${base}t-${guide.id}-${n + 1}.jpg" alt="${esc(steps[n][lang])}">`
                : notes ? `<ol class="tut-notes">${d.steps.map(x => `<li><h3>${esc(x.h)}</h3><p>${x.t}</p>${x.img ? `<img src="${base + x.img}" alt="${esc(x.h)}" loading="lazy">` : ''}</li>`).join('')}</ol>`
                    : `<div class="tut-list">${guides.map((g, i) => `<button type="button" data-tut-guide="${i}"><span>${esc(g.t[lang])}</span><small>${g.s.length} ${say('步', g.s.length === 1 ? 'step' : 'steps')}</small></button>`).join('')}</div>
                       <button type="button" class="tut-more" data-tut-notes="1">${MORE[lang]}</button><p class="tut-note">${say('图片是测试数据，单号和你的不一样。', 'The pictures show test data, so the numbers differ from yours.')}</p>`;
            m.innerHTML = `<div class="tut-card"><div class="tut-h">${guide || notes ? `<button type="button" data-tut-list="1">← ${say('全部教程', 'All guides')}</button>` : ''}
                <h2 id="tut-title">${esc(guide ? guide.t[lang] : notes ? MORE[lang] : say('你想做什么？', 'What do you want to do?'))}</h2>
                <button type="button" data-tut-lang="1">${say('English', '中文')}</button><button type="button" data-tut-close="1" aria-label="${say('关闭', 'Close')}">✕</button></div>
                <div class="tut-b">${body}</div>
                ${guide ? `<div class="tut-f"><button type="button" data-tut-go="-1" ${n ? '' : 'disabled'}>${say('上一步', 'Back')}</button><div class="tut-dots" aria-label="${n + 1} / ${steps.length}">${steps.map((_, i) => `<i class="${i === n ? 'on' : ''}"></i>`).join('')}</div>
                <button type="button" class="go" data-tut-go="1">${last ? say('完成', 'Done') : say('下一步', 'Next')}</button></div>` : ''}</div>`;
            if (guide && !last) { const next = new Image(); next.src = `${base}t-${guide.id}-${n + 2}.jpg`; }
            (m.querySelector('.go') || m.querySelector('[data-tut-guide]') || m.querySelector('[data-tut-list]')).focus({ preventScroll: true });
        }
        const go = by => {
            if (!guide) return;
            if (by > 0 && n === guide.s.length - 1) { guide = null; n = 0; } else n = Math.max(0, n + by);
            draw();
        };
        // The page behind never gets keys (or a scan) while the tutorial is open
        const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(e.key === 'ArrowRight' ? 1 : -1); return; }
            if (e.key === 'Tab') {
                const all = [...m.querySelectorAll('button:not(:disabled)')], i = all.indexOf(document.activeElement);
                e.preventDefault(); e.stopPropagation();
                all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
                return;
            }
            if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); if (!m.contains(document.activeElement)) e.preventDefault(); return; }
            e.stopPropagation(); if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) e.preventDefault();
        };
        m.addEventListener('click', e => {
            const b = e.target.closest('button');
            if (e.target === m) { close(); return; }
            if (!b) return;
            if (b.dataset.tutClose) close();
            else if (b.dataset.tutLang) { lang = lang ? 0 : 1; try { localStorage.setItem('tutorial.lang', String(lang)); } catch (x) { /* private mode */ } btn.textContent = label(); draw(); }
            else if (b.dataset.tutList) { guide = null; notes = false; n = 0; draw(); }
            else if (b.dataset.tutNotes) { notes = true; draw(); }
            else if (b.dataset.tutGuide) { guide = guides[Number(b.dataset.tutGuide)]; n = 0; draw(); }
            else if (b.dataset.tutGo) go(Number(b.dataset.tutGo));
        });
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(m);
        draw();
    }

    const label = () => say('❓ 教程', '❓ Tutorial');
    let btn;
    function start() {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
        btn = document.createElement('button');
        btn.type = 'button'; btn.id = 'tut-btn'; btn.textContent = label();
        btn.addEventListener('click', open);
        const anchor = after && document.querySelector(after);
        if (anchor) anchor.insertAdjacentElement('afterend', btn);
        else { btn.style.cssText = 'position:fixed;top:10px;right:10px;z-index:9000'; document.body.appendChild(btn); }
    }
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
