"""Takes the pictures of the step by step Tutorial (help/t-<guide>-<step>.jpg): each step is really done on test data in
the real pages, with the place to press circled. Run: python3 tests/e2e/tutorial_shots.py [staging intake planner dashboard]
"""
import asyncio, json, sys
from pathlib import Path
from PIL import Image

E = Path(__file__).resolve().parent
src = (E / 'spk_scan_check.py').read_text()
exec(src[:src.index('async def main():')], globals())     # servers, fake WMS rows, new_page, scan
DEST = REPO / 'help'
TMP = OUT / 'tutorial'; TMP.mkdir(exist_ok=True)
ONLY = set(sys.argv[1:])
fl = lambda fn, *a: gas({'fn': fn, 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': list(a)})

RING = """([sel, n]) => { const e = [...document.querySelectorAll(sel)].find(x => x.getClientRects().length && x.getBoundingClientRect().width > 0); if (!e) throw new Error('nothing to circle: ' + sel);
    const b0 = e.getBoundingClientRect(); if (b0.top < 120 || b0.bottom > innerHeight - 40) e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(), d = document.createElement('div'); d.className = 'tut-ring';
    d.style.cssText = `position:fixed;z-index:99999;left:${Math.max(2, r.left - 7)}px;top:${Math.max(2, r.top - 7)}px;width:${Math.min(innerWidth - 4 - Math.max(2, r.left - 7), r.width + 14)}px;height:${r.height + 14}px;border:5px solid #dc2626;border-radius:12px;box-shadow:0 0 0 3px #fff,0 0 0 9999px rgba(15,23,42,.18);pointer-events:none`;
    document.body.appendChild(d); }"""


async def step(pg, name, sel):
    """Circle sel, take the picture, take the circle away."""
    await pg.evaluate("(document.getElementById('toast-container')?.replaceChildren(), document.querySelectorAll('#toast').forEach(t => { t.classList.add('hidden'); t.hidden = true; }))")
    await pg.evaluate(RING, [sel, name]); await pg.wait_for_timeout(150)
    png = TMP / f'{name}.png'
    await pg.screenshot(path=str(png))
    await pg.evaluate("document.querySelectorAll('.tut-ring').forEach(e => e.remove())")
    im = Image.open(png).convert('RGB'); im.save(DEST / f't-{name}.jpg', quality=74, optimize=True)
    print('  ', name)


async def page(browser, user, path):
    pg = await new_page(browser, user)
    await pg.set_viewport_size({'width': 1240, 'height': 700})
    await pg.goto(f'http://127.0.0.1:{SITE_PORT}/{path}', wait_until='domcontentloaded'); await pg.wait_for_timeout(1800)
    return pg


async def staging(b):
    sg = await page(b, 'Kim', 'index.html?wh=ONT')
    if await sg.is_visible('#access-code-input'):
        await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]'); await sg.wait_for_timeout(2500)
    await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
    add = 'form[onsubmit^="handleQuickScanSubmit"] button[type=submit]'

    async def scan_order(n): await sg.fill('#quick-order-input', n); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(500)

    async def ok():
        for _ in range(3):
            if await sg.is_visible('#confirm-modal-ok-btn'): await sg.click('#confirm-modal-ok-btn'); await sg.wait_for_timeout(400)

    async def put(n, count, lane, carrier=''):
        await sg.evaluate("([n, c, l, k]) => requestAddShipment({ orderNumber: n, count: c, columnId: appState.columns.find(x => x.name === l).id, carrier: k })", [n, count, lane, carrier]); await sg.wait_for_timeout(300); await ok()
    await sg.evaluate("""() => { const at = n => appState.columns.find(c => c.name === n); ['S60', 'S61'].forEach(n => { if (at(n)) at(n).smallParcel = true; }); saveState(); renderBoard(); }""")
    await put('SPK202612310031', 3, 'S51', 'Saia'); await put('SPK202612310032', 2, 'S52', 'Estes Express')
    # stage
    await sg.fill('#quick-order-input', 'SPK202612310021'); await step(sg, 'stage-1', '#quick-order-input')
    await scan_order('SPK202612310021'); await step(sg, 'stage-2', '#quick-scan-location')
    await sg.fill('#quick-pallet-count', '3'); await step(sg, 'stage-3', '#quick-pallet-count')
    await step(sg, 'stage-4', add); await sg.click(add); await sg.wait_for_timeout(600); await ok()
    # small parcel
    await scan_order('SPK202612310041'); await step(sg, 'parcel-1', '#quick-order-input')
    await sg.select_option('#quick-scan-location', 'parcel:UPS'); await sg.wait_for_timeout(300); await step(sg, 'parcel-2', '#quick-scan-location')
    await sg.fill('#quick-pallet-count', '3'); await step(sg, 'parcel-3', add); await sg.click(add); await sg.wait_for_timeout(600); await ok()
    # two carriers
    await scan_order('SPK202612310042'); await step(sg, 'two-1', '#carrier-window > div')
    await sg.fill('[data-cw-count="0"]', '2'); await sg.fill('[data-cw-count="1"]', '1'); await step(sg, 'two-2', '[data-cw-count="0"]')
    await step(sg, 'two-3', '[data-cw-go]'); await sg.click('[data-cw-cancel]'); await sg.fill('#quick-order-input', '')
    # PCL
    await scan_order('SPK202612310052'); await step(sg, 'pcl-1', '#quick-order-input')
    await sg.press('#quick-pallet-count', 'Enter'); await sg.wait_for_timeout(500)
    await step(sg, 'pcl-2', '#pcl-count-title'); await step(sg, 'pcl-3', '[data-pcl-count-ok]')
    await sg.click('[data-pcl-count-ok]'); await sg.wait_for_timeout(600); await ok(); await sg.fill('#quick-order-input', ''); await sg.fill('#quick-pallet-count', '')
    # ship
    await sg.fill('#search-filter-input', 'SPK202612310031'); await sg.wait_for_timeout(600); await step(sg, 'ship-1', '#search-filter-input')
    card = '.board-card:has-text("SPK202612310031") button[onclick*="confirmShipWholeOrder"]'
    h = sg.locator('.board-card', has_text='SPK202612310031').get_by_role('button', name='Ship', exact=True).first
    await h.evaluate("e => e.id = 'tut-ship'"); await step(sg, 'ship-2', '#tut-ship'); await h.click(); await sg.wait_for_timeout(400)
    await step(sg, 'ship-3', '#confirm-modal-ok-btn'); await sg.evaluate("closeConfirmModal()")
    # ship some
    await sg.evaluate("handleSearchFilter('')"); await sg.fill('#search-filter-input', '')
    await sg.evaluate("confirmShipWholeOrder('SPK202612310041', appState.pallets.find(p => p.orderNumber === 'SPK202612310041').id)"); await sg.wait_for_timeout(300)
    await step(sg, 'shipsome-1', '[data-ship-some]'); await sg.click('[data-ship-some]'); await sg.wait_for_timeout(200)
    await step(sg, 'shipsome-2', '[data-ship-pallet]'); await sg.locator('[data-ship-pallet]').first.check(); await sg.wait_for_timeout(100)
    await step(sg, 'shipsome-3', '[data-ship-go]'); await sg.click('[data-ship-cancel]')
    await sg.wait_for_timeout(2500)
    # put back
    fl('setOrderStatus', 'SPK202612310032', 'Cancelled', 'Amy')
    await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(1500)
    await step(sg, 'putback-1', '#header-putback-btn'); await sg.click('#header-putback-btn'); await sg.wait_for_timeout(1500)
    await sg.fill('#putback-name', 'Kim'); await step(sg, 'putback-2', '[data-putback-confirm]')
    await sg.evaluate("document.getElementById('putback-modal').classList.add('hidden')")
    # today
    await step(sg, 'today-1', '#header-ship-today-btn'); await sg.click('#header-ship-today-btn'); await sg.wait_for_timeout(1500)
    box = await sg.evaluate("(() => { const m = [...document.querySelectorAll('[id$=-modal]')].find(x => /ship-?today/i.test(x.id) && !x.classList.contains('hidden')); return m ? '#' + m.id + ' > div' : ''; })()")
    await step(sg, 'today-2', box)
    # a loaded dock for the TV
    await sg.evaluate("""() => { document.querySelectorAll('[id$=-modal]').forEach(m => m.classList.add('hidden')); appState.pallets.filter(p => p.orderNumber === 'SPK202612310031').forEach(p => { p.dockNumber = 'DOCK-07'; }); saveState(); }"""); await sg.wait_for_timeout(2500)
    assert not sg.errs, sg.errs


async def intake(b):
    it = await page(b, 'Amy', 'intake.html?wh=ONT')
    if await it.is_visible('#signin-code'):
        await it.fill('#signin-code', 'cs-e2e'); await it.fill('#signin-name', 'Amy'); await it.click('#signin-btn'); await it.wait_for_timeout(2500)
    tab = lambda v: f'#tabs button[data-view="{v}"]'
    top = lambda: it.evaluate("window.scrollTo(0, 0)")
    # new order, filters, report, cancel
    await step(it, 'new-1', '#new-btn'); await it.click('#new-btn'); await it.wait_for_timeout(400)
    await it.fill('#f-orderNumber', 'SPK202612310088'); await it.fill('#f-customer', 'Etekcity'); await step(it, 'new-2', '#f-orderNumber')
    await step(it, 'new-3', '#save-btn'); await it.click('#form-close-btn'); await it.wait_for_timeout(300); await top()
    await step(it, 'report-1', '#status-filter'); await step(it, 'report-2', '#export-xlsx-btn')
    await step(it, 'cancel-1', 'tr[data-order="SPK202612310021"]'); await it.click('tr[data-order="SPK202612310021"] .cust'); await it.wait_for_timeout(500)
    await step(it, 'cancel-2', '#cancel-order-btn'); await it.click('#form-close-btn'); await top()
    # carriers by ARN
    await step(it, 'arn-1', '#carrier-fill-btn')
    rpt = OUT / 'label report.csv'; rpt.write_text('ARN,Carrier\n77003,FedEx\n77001,UPS\n')
    await it.set_input_files('#carrier-file', str(rpt)); await it.wait_for_timeout(1500); await step(it, 'arn-2', '#cf-arn'); await step(it, 'arn-3', '#cf-go'); await it.click('#cf-close'); await top()
    # the paper
    fl('setPickStatus', 'SPK202612310021', 'picking', 'Lee', None, 'Jose M.'); fl('setPickStatus', 'SPK202612310022', 'picking', 'Lee', None, 'Maria L.')
    await it.click(tab('paper')); await it.wait_for_timeout(900); await it.fill('#paper-in', 'SPK202612310021'); await step(it, 'paper-1', '#paper-in')
    await it.press('#paper-in', 'Enter'); await it.wait_for_timeout(1500); await step(it, 'paper-2', '#view-paper .grid2, #paper-out')
    # DN to SPK
    fl('upsertOrders', [{'orderNumber': 'DN2612310024', 'customer': 'Etekcity', 'pallets': 2, 'carrier': 'Saia'}, {'orderNumber': 'DN2612310025', 'customer': 'Levoit', 'pallets': 1, 'carrier': 'Estes Express'}], {'enteredBy': 'Amy'})
    await it.click(tab('api')); await it.wait_for_timeout(1200)
    await step(it, 'spk-1', '#wms-spk-btn'); await it.click('#wms-spk-btn'); await it.wait_for_timeout(2500)
    await step(it, 'spk-2', '#wms-spk-go'); await it.click('#wms-spk-go'); await it.wait_for_timeout(3000); await step(it, 'spk-3', '#wms-test-out .note')
    # pull
    WMS_ROWS.extend([wms_row('DN2612310061', 'SPK202612310061', ttl_pallet=4, ttl_box=96), wms_row('DN2612310062', 'SPK202612310062', carrier_name='UPS', ttl_box=12)])
    await it.click(tab('orders')); await top(); await step(it, 'pull-1', tab('api')); await it.click(tab('api')); await it.wait_for_timeout(500)
    await step(it, 'pull-2', '#wms-wh-no'); await step(it, 'pull-3', '#wms-created-range'); await step(it, 'pull-4', '#wms-pull-btn')
    await it.click('#wms-pull-btn'); await it.wait_for_timeout(3500); await step(it, 'pull-5', '#imp-preview-btn'); await it.click('#imp-preview-btn'); await it.wait_for_timeout(500)
    await step(it, 'pull-6', '#imp-go-btn')
    # file
    WMS_ROWS.append(wms_row('DN2612310071', 'SPK202612310071'))
    await it.click(tab('orders')); await it.reload(); await it.wait_for_timeout(2500); await it.click(tab('import')); await it.wait_for_timeout(500); await step(it, 'file-1', '#drop')
    f = OUT / 'orders.csv'; f.write_text('SPK,DN,Customer,Pallets,Cartons,Carrier\nSPK202612310070,DN2612310070,Etekcity,4,96,Saia\n,DN2612310071,Etekcity,2,48,Saia\n')
    await it.set_input_files('#imp-file', str(f)); await it.wait_for_timeout(1200); await step(it, 'file-2', '#field-slots .slots'); await step(it, 'file-3', '#imp-preview-btn')
    await it.click('#imp-preview-btn'); await it.wait_for_timeout(500); await step(it, 'file-4', '#imp-go-btn'); await it.click('#imp-go-btn')
    await it.wait_for_function("() => /now go by/.test((document.querySelector('#imp-spk') || {}).textContent || '')", timeout=20000); await step(it, 'file-5', '#imp-spk')
    assert not it.errs, it.errs


async def planner(b):
    pl = await page(b, 'Lee', 'pick-planner.html')
    await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
    tab = lambda v: f'nav.tabs button[data-view="{v}"]'
    await step(pl, 'plan-1', tab('intake')); await step(pl, 'plan-2', '#runBtn'); await pl.click('#runBtn'); await pl.wait_for_timeout(1500)
    await step(pl, 'plan-3', tab('dash'))
    await pl.click(tab('scan')); await pl.wait_for_timeout(500); await step(pl, 'assign-1', '[data-smode="auto"]')
    await pl.click('[data-smode="auto"]'); await pl.fill('#scanIn', 'SPK202612310023'); await step(pl, 'assign-2', '#scanIn')
    await pl.press('#scanIn', 'Enter'); await pl.wait_for_timeout(900); await step(pl, 'assign-3', '.scan-card [data-driver]'); await pl.click('.scan-card [data-driver]'); await pl.wait_for_timeout(1200)
    await scan(pl, 'SPK202612310023'); await step(pl, 'done-1', '#v-scan .msg.ok')
    await scan(pl, 'SPK202612310023')
    await pl.fill('#palIn', '3'); await step(pl, 'pack-1', '#palIn'); await step(pl, 'pack-2', '#palForm button')
    await pl.click('#palForm button'); await pl.wait_for_timeout(1200)
    await step(pl, 'combine-1', '[data-smode="combine"]'); await pl.click('[data-smode="combine"]'); await pl.wait_for_timeout(600)
    for n in ('SPK202612310043', 'SPK202612310044'): await scan(pl, n); await pl.wait_for_timeout(700)
    await pl.fill('#scanIn', 'SPK202612310044'); await step(pl, 'combine-2', '#scanIn'); await pl.fill('#scanIn', '')
    await pl.locator('[data-pclcount]').first.fill('2'); await step(pl, 'combine-3', '[data-pclcount]'); await step(pl, 'combine-4', '[data-pclclose]')
    assert not pl.errs, pl.errs
    bd = await page(pl.context.browser, 'Lee', 'pick-board.html')
    await step(bd, 'board-1', '.d-sec:has(#gp)'); nx = await bd.evaluate("(() => { const e = [...document.querySelectorAll('*')].find(x => !x.children.length && x.textContent.trim() === 'NEXT' && !x.closest('.legend') && x.getClientRects().length); if (!e) return ''; e.id = 'tut-next'; return '#tut-next'; })()")
    await step(bd, 'board-2', nx or 'main')


async def dashboard(b):
    tv = await page(b, 'TV', 'dashboard.html?wh=ONT'); await tv.set_viewport_size({'width': 1600, 'height': 900})
    if await tv.is_visible('#signin-code'): await tv.fill('#signin-code', 'ont-e2e'); await tv.click('#signin-btn')
    await tv.wait_for_timeout(3500)
    await step(tv, 'tv-1', '#floor, .floor, main'); await step(tv, 'tv-2', '#kpis'); await step(tv, 'dock-1', '.door.active')
    await tv.locator('.door.active').first.click(force=True); await tv.wait_for_timeout(700); await step(tv, 'dock-2', '#ship-dock-go')
    assert not tv.errs, tv.errs


async def main():
    site = http.server.ThreadingHTTPServer(('127.0.0.1', SITE_PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(REPO))); site.RequestHandlerClass.log_message = lambda *a: None
    threading.Thread(target=site.serve_forever, daemon=True).start()
    wms = http.server.ThreadingHTTPServer(('127.0.0.1', WMS_PORT), Wms); threading.Thread(target=wms.serve_forever, daemon=True).start()
    gp = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE, env=dict(os.environ, FAKE_WMS_BASE=f'http://127.0.0.1:{WMS_PORT}')); gp.stdout.readline()
    import datetime
    today = datetime.date.today().isoformat()
    WMS_ROWS[:] = [wms_row('DN2612310024', 'SPK202612310024'), wms_row('DN2612310025', 'SPK202612310025', owner_name='Levoit')]
    o = lambda n, c, k, p, ctn, **kw: dict({'orderNumber': f'SPK2026123100{n}', 'customer': c, 'carrier': k, 'pallets': p, 'cartons': ctn, 'dn': f'DN26123100{n}', 'arn': f'770{n}', 'shipDate': today, 'shipKind': 'Regular'}, **kw)
    fl('upsertOrders', [o(21, 'Etekcity', 'Saia', 3, 72), o(22, 'Levoit', 'Estes Express', 5, 110), o(23, 'Etekcity', 'XPO Logistics', 3, 64), o(31, 'Cosori', 'Saia', 3, 80), o(32, 'Etekcity', 'Estes Express', 2, 40),
        o(33, 'Levoit', '', 1, 16, arn='77003'), o(41, 'Etekcity', 'UPS', 3, 60, shipKind='Small parcel', orderType='Drop'),
        o(42, 'Levoit', 'UPS + FedEx', 3, 20, shipKind='Small parcel', orderType='Drop', carrierSplit='UPS: 12; FedEx: 8')]
        + [o(n, 'Etekcity', 'UPS', 1, 9, shipKind='Small parcel', orderType='Drop') for n in (43, 44)] + [o(n, 'Cosori', 'FedEx', 1, 8, shipKind='Small parcel', orderType='Drop') for n in (51, 52, 53)], {'enteredBy': 'Amy'})
    for n in (51, 52, 53): pcl = fl('combineParcel', {'orderNumber': f'SPK2026123100{n}', 'carrier': 'FedEx', 'cartons': 8, 'by': 'Lee'})['pallet']['orderNumber']
    fl('closeParcelPallet', pcl, 'Lee', 2)
    fl('savePickSettings', {'settings': {'autoSchedule': False}, 'pickers': [{'id': f'p{i}', 'name': n, 'speed': 1, 'group': 'etek', 'groups': ['etek']} for i, n in enumerate(['Jose M.', 'Maria L.', 'David R.', 'Ana P.'])]}, 'Lee')
    fl('wmsPullSaveConfig', {'name': 'ONUS WMS', 'url': 'https://fake-wms.local/q', 'method': 'POST', 'auth': 'bearer', 'paging': 'rows', 'pageSize': '50', 'maxPages': '5', 'body': '{}', 'skipField': 'outbound_status', 'skipValues': 'SHIPPED', 'whNo': 'ONUS-ONT'}, 'tok')
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            for name, fn in (('staging', staging), ('dashboard', dashboard), ('intake', intake), ('planner', planner)):
                if ONLY and name not in ONLY: continue
                print(name); await fn(b)
            await b.close()
    finally:
        gp.kill(); site.shutdown(); wms.shutdown()

asyncio.run(main())
