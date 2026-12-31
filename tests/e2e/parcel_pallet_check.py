"""
Combined parcel pallets end to end: Pick Planner (Combine parcels) → PCL label → staging stages and ships the
PCL number → Order Intake shows its pick lists shipped. Runs the real Code.gs in fake-apps-script.mjs.
Usage: python3 parcel_pallet_check.py
"""
import asyncio, functools, http.server, json, re, subprocess, threading, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

REPO = Path(__file__).resolve().parents[2]
E2E = Path(__file__).resolve().parent
OUT = E2E / 'out'; OUT.mkdir(exist_ok=True)
SITE_PORT, GAS_PORT = 8767, 8790
results = []


def record(step, ok, detail=''):
    results.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'}  {step}{'  — ' + str(detail)[:400] if detail and not ok else ''}", flush=True)


def gas(body):
    req = urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=json.dumps(body).encode(), method='POST')
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


def orders():
    return {o['orderNumber']: o for o in gas({'fn': 'listOrders', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [{'days': 0}]})['orders']}


async def new_page(browser, user):
    ctx = await browser.new_context(viewport={'width': 1440, 'height': 950})
    await ctx.add_init_script("""n => { if (!localStorage.getItem('outbound_intake_code_v1')) { localStorage.setItem('outbound_intake_code_v1', 'ont-e2e'); localStorage.setItem('outbound_intake_user', n); } }""".replace('n => ', '(n => ') + f")({json.dumps(user)})")
    tw_css = (E2E / 'tw.css').read_text()
    tw_js = "(function(){var s=document.createElement('style');s.textContent=" + json.dumps(tw_css) + ";document.head.appendChild(s);})();"
    for u in ('https://cdn.tailwindcss.com/**', 'https://cdn.tailwindcss.com'):
        await ctx.route(u, lambda r: r.fulfill(body=tw_js, content_type='application/javascript'))
    lucide = (E2E / 'node_modules/lucide/dist/umd/lucide.min.js').read_text()
    qr = (E2E / 'node_modules/html5-qrcode/html5-qrcode.min.js').read_text()
    await ctx.route('https://unpkg.com/lucide**', lambda r: r.fulfill(body=lucide, content_type='application/javascript'))
    await ctx.route('https://unpkg.com/html5-qrcode**', lambda r: r.fulfill(body=qr, content_type='application/javascript'))
    await ctx.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    await ctx.route('https://fonts.gstatic.com/**', lambda r: r.fulfill(body='', status=204))

    async def to_gas(route):
        data = route.request.post_data or ''
        resp = await asyncio.to_thread(lambda: urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=data.encode(), method='POST')).read())
        await route.fulfill(body=resp, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'})
    await ctx.route('https://script.google.com/**', to_gas)
    pg = await ctx.new_page()
    pg.errs = []
    pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    return pg


async def scan(pg, code):
    await pg.fill('#scanIn', code); await pg.press('#scanIn', 'Enter'); await pg.wait_for_timeout(900)


async def main():
    site = http.server.ThreadingHTTPServer(('127.0.0.1', SITE_PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(REPO)))
    site.RequestHandlerClass.log_message = lambda *a: None
    threading.Thread(target=site.serve_forever, daemon=True).start()
    proc = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE)
    proc.stdout.readline()
    try:
        up = gas({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [[
            {'orderNumber': 'P100', 'customer': 'Etekcity', 'carrier': 'UPS', 'cartons': 30, 'orderType': 'Drop Ship - TikTok'},
            {'orderNumber': 'SUB200', 'customer': 'SS', 'carrier': 'UPS', 'cartons': 12, 'orderType': 'SUB - AVC'},
            {'orderNumber': 'SPK300', 'customer': 'MFYC', 'carrier': 'UPS + FedEx', 'carrierSplit': 'UPS: 5; FedEx: 8', 'cartons': 13, 'orderType': 'Drop - Pena'},
            {'orderNumber': 'P400', 'customer': 'MFYC', 'cartons': 3, 'orderType': 'Drop - Pena'}], {'enteredBy': 'Amy'}]})
        record('seed small parcel pick lists', up.get('ok'), up)
        gas({'fn': 'savePickSettings', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': [{'settings': {'autoSchedule': False}}, 'Test']})
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            # ---------------- Pick Planner: Combine parcels ----------------
            pl = await new_page(browser, 'Lee')
            await pl.goto(f'http://127.0.0.1:{SITE_PORT}/pick-planner.html')
            await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]')
            await pl.click('[data-smode="combine"]'); await pl.wait_for_timeout(500)
            record('Scan Station has a Combine parcels mode', await pl.is_visible('#combineCard'))
            await scan(pl, 'P100')
            flash = await pl.text_content('.pcl-flash') or ''
            record('1st scan starts the UPS pallet and says where it goes', 'UPS → PCL-UPS-' in flash and '-01' in flash, flash)
            pcl = (await pl.text_content('.pcl-card.hot .num')).strip()
            await scan(pl, 'SUB200')
            await scan(pl, 'sub200')
            record('scanning the same pick list again does not add it twice', 'already on it' in (await pl.text_content('.pcl-flash') or ''), await pl.text_content('.pcl-flash'))
            await scan(pl, 'SPK300')
            flash = await pl.text_content('.pcl-flash') or ''
            record('a two-carrier SPK goes on the UPS and the FedEx pallet', f'UPS → {pcl}' in flash and 'FedEx → PCL-FEDEX-' in flash, flash)
            await scan(pl, 'P400')
            record('a pick list without a carrier asks for it', await pl.is_visible('[data-pclcarrier="UPS"]'))
            await pl.click('[data-pclcarrier="UPS"]'); await pl.wait_for_timeout(1000)
            cards = await pl.evaluate("[...document.querySelectorAll('.pcl-card')].map(c => c.textContent.replace(/\\s+/g, ' '))")
            ups_card = next((c for c in cards if pcl in c), '')
            record('UPS pallet card: 4 pick lists · 50 ctn', '4 pick lists · 50 ctn' in ups_card, cards)
            await pl.wait_for_timeout(600)
            record('the chosen carrier is saved to Order Intake', orders()['P400']['carrier'] == 'UPS', orders()['P400'])
            await pl.click('#pclUndo'); await pl.wait_for_timeout(1200)
            o = orders()
            record('Undo last scan takes P400 off the pallet', 'P400' not in o[pcl]['combinedOrders'] and o['P400']['combinedInto'] == '' and o[pcl]['cartons'] == 47, (o[pcl], o['P400']))
            st = gas({'fn': 'loadPickPlan', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': []})['status']
            record('combined pick lists are packed (no pallets of their own); the undone one is back to picked',
                   st.get('P100', {}).get('s') == 'packed' and st.get('P100', {}).get('pallets') == 0 and st.get('P400', {}).get('s') == 'picked', {k: st.get(k) for k in ('P100', 'P400')})
            await pl.screenshot(path=str(OUT / 'planner_combine.png'), full_page=True)
            await pl.click(f'[data-pclclose="{pcl}"]'); await pl.wait_for_timeout(1500)
            label = await pl.evaluate("document.getElementById('pclPrintFrame').srcdoc")
            record('Close & print labels: a 4x6 label with the PCL number, a barcode, a QR code and the pick lists',
                   pcl in label and '<svg' in label and 'size: 4in 6in' in label and 'P100' in label and 'SPK300' in label and '3 pick lists' in label and '47 cartons' in label and label.count('<svg') == 2, label[:300])
            record('the print frame is on the page', await pl.evaluate("!!document.getElementById('pclPrintFrame')"))
            o = orders()
            record('pallet closed in Order Intake', o[pcl]['combineStatus'] == 'closed', o[pcl])
            label_pg = await browser.new_page(viewport={'width': 384, 'height': 576}, device_scale_factor=3)   # 4x6 in at 96 px/in
            await label_pg.set_content(label); await label_pg.screenshot(path=str(OUT / 'pcl_label.png'))
            await label_pg.close()
            import cv2
            img = cv2.imread(str(OUT / 'pcl_label.png'))
            qr_text = cv2.QRCodeDetector().detectAndDecode(img)[0]
            record('label QR code reads the PCL number', qr_text == pcl, qr_text)
            gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
            cols = (gray < 128).any(axis=0).nonzero()[0]
            left, right = int(cols.min()), int(img.shape[1] - 1 - cols.max())
            record('label content is centered (left and right margins within 0.1 in)', abs(left - right) <= 29 and left >= 45, (left, right))
            record('closed pallet listed with Reprint label', await pl.is_visible(f'[data-pclprint="{pcl}"]'))
            await scan(pl, 'P400')
            record('next UPS scan starts pallet 02', '-02' in (await pl.text_content('.pcl-flash') or ''), await pl.text_content('.pcl-flash'))
            planned = await pl.evaluate("[...document.querySelectorAll('#v-dash td.mono, #v-dash b.mono')].map(e => e.textContent.trim())")
            record('PCL pallets are not planned as orders to pick', not any(n.startswith('PCL-') for n in planned), planned)
            record('no planner page errors', not pl.errs, pl.errs)

            # ---------------- Staging: stage and ship the PCL number ----------------
            sg = await new_page(browser, 'Floor')
            await sg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded')
            await sg.wait_for_selector('#access-code-input', timeout=8000)
            await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]')
            await sg.wait_for_timeout(1500)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(300)
            avail = await sg.evaluate("availableIntakeOrders().map(o => o.orderNumber)")
            record('Select Order: the closed PCL is offered; its pick lists and the open pallets are not',
                   pcl in avail and not any(n in avail for n in ('P100', 'SUB200', 'SPK300', 'P400')) and not any(n.startswith('PCL-FEDEX') for n in avail), avail)
            await sg.fill('#quick-order-input', 'SUB200'); await sg.dispatch_event('#quick-order-input', 'input'); await sg.wait_for_timeout(300)
            record('typing a combined pick list offers its PCL', await sg.is_visible(f'[data-use-pcl="{pcl}"]'))
            await sg.screenshot(path=str(OUT / 'staging_use_pcl.png'))
            await sg.click(f'[data-use-pcl="{pcl}"]'); await sg.wait_for_timeout(300)
            record('…and puts the PCL number in the box', await sg.input_value('#quick-order-input') == pcl)
            await sg.fill('#quick-order-input', '')
            # staging a pick list by any button is redirected to the PCL
            await sg.evaluate("requestAddShipment({ orderNumber: 'P100', count: 1, columnId: appState.columns[2].id })"); await sg.wait_for_timeout(300)
            msg = await sg.text_content('#pcl-count-modal') or ''
            record('staging a combined pick list: count the pick lists of its PCL first', pcl in msg and 'there must be 3' in msg and all(n in msg for n in ('P100', 'SUB200', 'SPK300')), msg[:300])
            await sg.click('[data-pcl-count-ok]'); await sg.wait_for_timeout(400)
            if await sg.is_visible('#confirm-modal-ok-btn'): await sg.click('#confirm-modal-ok-btn'); await sg.wait_for_timeout(300)
            pals = await sg.evaluate("appState.pallets.map(p => [p.orderNumber, p.carrier])")
            record('one pallet staged as the PCL, carrier UPS (not P100)', pals == [[pcl, 'UPS']], pals)
            pid = await sg.evaluate(f"appState.pallets.find(p => p.orderNumber === '{pcl}').id")
            await sg.evaluate(f"openPalletDetailModal('{pid}')"); await sg.wait_for_timeout(300)
            box = await sg.text_content('#detail-pcl-list') or ''
            record('pallet window lists the pick lists on the PCL', 'P100' in box and 'SUB200' in box and 'SPK300' in box, box)
            await sg.screenshot(path=str(OUT / 'staging_pcl_detail.png'))
            await sg.evaluate("closePalletDetailModal()")
            await sg.evaluate(f"shipWholeOrder('{pcl}')"); await sg.wait_for_timeout(3500)
            o = orders()
            record('shipping the PCL marks its pick lists shipped in Order Intake', o['P100']['shippedDate'] and o['SUB200']['shippedDate'] == o['P100']['shippedDate'], {k: o[k]['shippedDate'] for k in ('P100', 'SUB200', pcl)})
            record('the two-carrier SPK waits for its FedEx pallet', o['SPK300']['shippedDate'] == '', o['SPK300'])
            record('no staging page errors', not sg.errs, sg.errs)

            # ---------------- Order Intake ----------------
            it = await new_page(browser, 'Amy')
            await it.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html?wh=ONT'); await it.wait_for_timeout(2500)
            if await it.is_visible('#signin-name'):
                await it.fill('#signin-name', 'Amy')
                if await it.is_visible('#signin-code'): await it.fill('#signin-code', 'cs-e2e')
                await it.click('#signin-btn'); await it.wait_for_timeout(2000)
            await it.select_option('#days-filter', '0'); await it.wait_for_timeout(300)
            await it.select_option('#status-filter', 'all'); await it.wait_for_timeout(300)
            rows = await it.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
            record('Order Intake list leaves the PCL pallets out', not any(r.startswith('PCL-') for r in rows) and 'P100' in rows, rows)
            st = await it.evaluate("['P100', 'SPK300', 'P400'].map(n => floorState(orders.find(o => o.orderNumber === n)).label)")
            record('pick list states: P100 Shipped, SPK300 Packed (PCL) (FedEx pallet not staged), P400 Packed (PCL)', st == ['Shipped', 'Packed (PCL)', 'Packed (PCL)'], st)
            spk = await it.text_content('tr[data-order="SPK300"]') or ''
            record('the row shows which PCL pallets it is on', 'On ' in spk and pcl in spk and 'PCL-FEDEX-' in spk, spk[:300])
            await it.select_option('#status-filter', 'pclpallets'); await it.wait_for_timeout(300)
            rows = await it.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
            record('Parcel pallets filter lists the PCLs', pcl in rows and all(r.startswith('PCL-') for r in rows), rows)
            await it.screenshot(path=str(OUT / 'intake_pcl.png'))
            record('no Order Intake page errors', not it.errs, it.errs)

            # ---------------- several pallets per PCL, staged already, Load now ----------------
            def call(fn, *args): return gas({'fn': fn, 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': list(args)})
            def board(): return json.loads(call('loadBoardState')['stateJson'])
            call('upsertOrders', [{'orderNumber': n, 'customer': 'C', 'carrier': 'USPS', 'cartons': 10, 'orderType': 'Drop'} for n in ('P501', 'P502', 'P503')], {'enteredBy': 'Amy'})
            await sg.evaluate("loadState({ isBackgroundPoll: true })"); await sg.wait_for_timeout(800)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
            st = board(); lane = st['columns'][3]
            st['pallets'].append({'id': 'plt-own', 'slp': 'P502-01', 'orderNumber': 'P502', 'columnId': lane['id'], 'carrier': 'USPS', 'dockNumber': '', 'createdAt': 1, 'history': []})
            r = call('saveBoardState', json.dumps(st), call('loadBoardState')['updatedAt'])
            record('P502 staged on its own', r.get('ok'), r)
            await pl.reload(); await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]'); await pl.click('[data-smode="combine"]'); await pl.wait_for_timeout(500)
            await scan(pl, 'P501'); await scan(pl, 'P502')
            record('a pick list staged on its own asks first, nothing saved yet', await pl.is_visible('#pclFloorYes') and not orders()['P502']['combinedInto'], await pl.text_content('#combineCard'))
            await pl.screenshot(path=str(OUT / 'planner_staged_ask.png'), full_page=True)
            await pl.click('#pclFloorYes'); await pl.wait_for_timeout(1500)
            o = orders(); usps = o['P502']['combinedInto']
            record('yes: on the PCL, its own pallet off the board', usps.startswith('PCL-USPS') and not any(x['orderNumber'] == 'P502' for x in board()['pallets']), (usps, await pl.text_content('.pcl-flash')))
            await scan(pl, 'P503')
            await pl.fill(f'[data-pclcount="{usps}"]', '3')
            await pl.screenshot(path=str(OUT / 'planner_pallets.png'), full_page=True)
            await pl.click(f'[data-pclload="{usps}"]'); await pl.wait_for_timeout(500)
            record('Load now asks for the dock, 3 pallets', '3 pallets' in await pl.text_content('#combineCard') and await pl.is_visible('[data-pcldock="DOCK-03"]'))
            await pl.screenshot(path=str(OUT / 'planner_load_now.png'), full_page=True)
            await pl.click('[data-pcldock="DOCK-03"]'); await pl.wait_for_timeout(1500)
            b = board(); load = next((c for c in b['columns'] if c['name'] == 'LOADING'), {})
            mine = [x for x in b['pallets'] if x['orderNumber'] == usps]
            record('3 pallets at DOCK-03 in LOADING, no staging lane', len(mine) == 3 and all(x['dockNumber'] == 'DOCK-03' and x['columnId'] == load.get('id') for x in mine) and len({x['slp'] for x in mine}) == 3, mine)
            o = orders()
            record('loaded is not shipped', o['P501']['shippedDate'] == '' and o[usps]['combineStatus'] == 'closed' and o[usps]['pallets'] == 3, o[usps])
            record('closing the PCL sets its order ready date', bool(o[usps]['readyAt']), o[usps])
            record('the closed list shows the dock', 'At DOCK-03' in await pl.text_content('.pcl-closed'))
            r = call('loadParcelPallet', usps, 'DOCK-04', {'by': 'x'})
            record('Load now again only changes the dock', r.get('ok') and len([x for x in board()['pallets'] if x['orderNumber'] == usps]) == 3, r)
            record('fewer pallets than on the board is refused', not call('closeParcelPallet', usps, 'x', 2).get('ok'))
            await sg.evaluate("loadState({ isBackgroundPoll: true })"); await sg.wait_for_timeout(1000)
            s2 = await sg.evaluate("({ n: appState.pallets.filter(p => appState.columns.find(c => c.id === p.columnId).name === 'LOADING').length, best: getBestAvailableLocationForOrder('P999', false, 'USPS', 1), total: buildEodReportDataset().totalCapacity, all: appState.columns.reduce((t, c) => t + c.capacity, 0) })")
            record('staging page: in LOADING, never suggested, not in the capacity', s2['n'] == 3 and 'LOADING' not in json.dumps(s2['best']) and s2['all'] - s2['total'] == 50, s2)
            ids = [x['id'] for x in board()['pallets'] if x['orderNumber'] == usps]
            call('shipDock', 'DOCK-04', {'palletIds': ids[:2], 'by': 'x'})
            record('2 of 3 pallets left: its pick lists are not shipped yet', orders()['P501']['shippedDate'] == '', orders()['P501'])
            call('shipDock', 'DOCK-04', {'palletIds': ids[2:], 'by': 'x'})
            o = orders()
            record('the last pallet left: all its pick lists shipped', all(o[n]['shippedDate'] for n in ('P501', 'P502', 'P503')), o['P501'])
            record('a shipped PCL cannot be loaded again', not call('loadParcelPallet', usps, 'DOCK-01', {}).get('ok'))
            await pl.click(f'[data-pclprint="{usps}"]'); await pl.wait_for_timeout(500)
            html = await pl.evaluate("document.getElementById('pclPrintFrame').srcdoc")
            lp = await browser.new_page(viewport={'width': 384, 'height': 576}); await lp.set_content(html)
            await lp.pdf(path=str(OUT / 'pcl_labels.pdf'), prefer_css_page_size=True); await lp.close()
            pages = (OUT / 'pcl_labels.pdf').read_bytes(); pages = len(re.findall(rb'/Type\s*/Page\b', pages))
            record('3 pallets: 3 labels, one per page', 'Pallet 3 of 3' in html and pages == 3, pages)
            record('no page errors after Load now', not pl.errs and not sg.errs, (pl.errs, sg.errs))

            # ---------------- one scan puts away the whole PCL; pallets are never asked per pick list ----------------
            async def slow(route):
                await asyncio.sleep(0.8); await route.fallback()
            async def fresh(): await sg.evaluate("loadState({ isBackgroundPoll: true })"); await sg.wait_for_timeout(700); await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(200)
            async def count(n): return await sg.evaluate("n => appState.pallets.filter(p => p.orderNumber === n).length", n)
            async def quick(n): await sg.fill('#quick-order-input', n); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(200)
            async def box(): return [await sg.input_value('#quick-order-input'), await sg.input_value('#quick-pallet-count'), await sg.evaluate('document.activeElement.id')]
            async def ok():
                txt = ''
                for _ in range(3):
                    if await sg.is_visible('#pcl-count-modal'):
                        txt += await sg.text_content('#pcl-count-modal') or ''
                        await sg.click('[data-pcl-count-ok]'); await sg.wait_for_timeout(900)
                    if not await sg.is_visible('#confirm-modal-ok-btn'): break
                    txt += await sg.text_content('#confirm-modal') or ''
                    await sg.click('#confirm-modal-ok-btn'); await sg.wait_for_timeout(900)
                return txt
            names = ('P601', 'P602', 'P603', 'P604')
            call('upsertOrders', [{'orderNumber': n, 'customer': 'C', 'carrier': 'DHL', 'cartons': 5, 'orderType': 'Drop'} for n in names] + [
                {'orderNumber': 'P650', 'customer': 'C', 'cartons': 5, 'orderType': 'Drop'},
                {'orderNumber': 'SPK700', 'customer': 'C', 'carrier': 'DHL + USPS', 'carrierSplit': 'DHL: 2; USPS: 3', 'cartons': 5, 'orderType': 'Drop'}], {'enteredBy': 'Amy'})
            await pl.reload(); await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]'); await pl.click('[data-smode="pack"]')
            await scan(pl, 'P601')
            record('Packing: a small parcel list offers Combine parcels', await pl.is_visible('#packCombine') and await pl.is_visible('#palForm'))
            await pl.click('#packCombine'); await pl.wait_for_timeout(1200)
            dhl = orders()['P601']['combinedInto']
            record('…it goes on the PCL and the next scans do too', dhl.startswith('PCL-DHL') and await pl.is_visible('#combineCard'), dhl)
            await pl.route('https://script.google.com/**', slow)
            for n in ('P602', 'P650', 'P603', 'P604'):
                await pl.fill('#scanIn', n); await pl.press('#scanIn', 'Enter'); await pl.wait_for_timeout(100)
            await pl.wait_for_timeout(2500)
            record('fast scans: the one without a carrier asks, the others wait', await pl.is_visible('[data-pclcarrier="DHL"]') and 'P603, P604' in (await pl.text_content('#combineQueued') or ''))
            await pl.click('[data-pclcarrier="DHL"]'); await pl.wait_for_timeout(5500)
            await pl.unroute('https://script.google.com/**', slow)
            o = orders()
            record('…and none is lost', all(o[n]['combinedInto'] == dhl for n in names + ('P650',)), {n: o[n]['combinedInto'] for n in names + ('P650',)})
            for mode in ('pack', 'auto'):
                await pl.click(f'[data-smode="{mode}"]'); await scan(pl, 'P602')
                record(f'{mode}: a combined pick list is not asked its pallets', await pl.is_visible('#packCombined') and not await pl.is_visible('#palForm'))
            await pl.click('[data-smode="combine"]'); await pl.wait_for_timeout(500)
            # staging opened before the PCL was closed: its copy of Order Intake is old, the scan looks again
            await sg.evaluate("intakeOrders.forEach(o => { if (o.orderNumber === 'P602') o.combinedInto = ''; }); intakeOrdersLoadedAt = Date.now() - 30000")
            await pl.fill(f'[data-pclcount="{dhl}"]', '3'); await pl.click(f'[data-pclclose="{dhl}"]'); await pl.wait_for_timeout(1200)
            await quick('P602'); await sg.wait_for_timeout(1500)
            record('staging: one scan fills in the PCL and its 3 pallets', await box() == [dhl, '3', 'quick-pallet-count'], await box())
            await sg.screenshot(path=str(OUT / 'staging_scan_one.png'))
            await sg.press('#quick-pallet-count', 'Enter'); await sg.wait_for_timeout(500)
            cnt = await sg.text_content('#pcl-count-modal') or ''
            record('then: count the paper pick lists, all 5 listed; nothing put away yet', 'there must be 5' in cnt and all(n in cnt for n in names + ('P650',)) and await count(dhl) == 0, cnt[:300])
            await sg.keyboard.type('P999'); await sg.keyboard.press('Enter'); await sg.wait_for_timeout(100)
            record('a scan there never confirms: a stray pick list is refused', 'P999 is NOT in this group' in (await sg.text_content('#pcl-count-modal') or '') and await count(dhl) == 0)
            for n in ('P601', 'p602', 'P603', 'P604'):
                await sg.keyboard.type(n); await sg.keyboard.press('Enter')
            record('…and the missing one is named', '4 of 5 checked. Not checked yet: P650' in (await sg.text_content('#pcl-count-modal') or ''), await sg.text_content('#pcl-count-modal'))
            await sg.screenshot(path=str(OUT / 'staging_pcl_count.png'))
            await sg.keyboard.press('Escape'); await sg.wait_for_timeout(200)
            record('Cancel puts nothing away and keeps the box', await count(dhl) == 0 and (await box())[:2] == [dhl, '3'], await box())
            await sg.press('#quick-pallet-count', 'Enter'); await sg.wait_for_timeout(300)
            await sg.keyboard.press('Enter'); await sg.wait_for_timeout(500); await ok()
            record('Enter puts all 3 away', await count(dhl) == 3 and await box() == ['', '', 'quick-order-input'], (await count(dhl), await box()))
            await quick('P603')
            record('the next pick list of it: nothing asked, nothing added', await count(dhl) == 3 and await box() == ['', '', 'quick-order-input'], await box())
            await quick(dhl)
            record('its PCL label again: the same', await count(dhl) == 3 and await box() == ['', '', 'quick-order-input'], await box())
            await sg.evaluate("requestAddShipment({ orderNumber: 'P601', count: 3, columnId: appState.columns[2].id })"); await sg.wait_for_timeout(300)
            record('…from any other button too', await count(dhl) == 3 and not await sg.is_visible('#confirm-modal-ok-btn'))
            await sg.evaluate(f"requestAddShipment({{ orderNumber: '{dhl}', count: 1, columnId: appState.columns[2].id }})"); await sg.wait_for_timeout(300)
            txt = await ok()
            record('one more than packed asks, and changes the PCL to 4', 'Change it to 4' in txt and await count(dhl) == 4 and orders()[dhl]['pallets'] == 4, (txt[:200], await count(dhl)))
            # two carriers, still open in the Pick Planner
            await scan(pl, 'SPK700'); await pl.wait_for_timeout(500); await fresh()
            two = orders()['SPK700']['combinedInto'].split('; ')
            await quick('SPK700')
            record('a two-carrier pick list on two PCLs: one window, a line each', await sg.locator('#carrier-window [data-cw-count]').count() == 2 and two[0] in await sg.text_content('#carrier-window') and two[1] in await sg.text_content('#carrier-window'), two)
            record('an open PCL asks its pallets once', await sg.input_value('[data-cw-count="0"]') == '' and 'still packing' in await sg.text_content('[data-cw-row="0"]'))
            await sg.fill('[data-cw-count="0"]', '2'); await sg.click('[data-cw-go]'); await sg.wait_for_timeout(300); txt = await ok()
            o = orders()
            record('…all 2 staged, and the PCL closed with 2 pallets', 'packing finished' in txt and await count(two[0]) == 2 and o[two[0]]['combineStatus'] == 'closed' and o[two[0]]['pallets'] == 2, (txt[:200], o[two[0]]))
            await quick('SPK700')
            record('scanning it again goes to its other carrier', (await box())[0] == two[1], await box())
            await sg.fill('#quick-order-input', ''); await sg.fill('#quick-pallet-count', '')
            # both packed (closed): pallets filled in, Enter puts both away in different lanes
            call('upsertOrders', [{'orderNumber': 'SPK701', 'customer': 'C', 'carrier': 'UPS + FedEx', 'carrierSplit': 'UPS: 2; FedEx: 3', 'cartons': 5, 'orderType': 'Drop'}], {'enteredBy': 'Amy'})
            both = [call('combineParcel', {'orderNumber': 'SPK701', 'carrier': c, 'cartons': 2, 'by': 'x'})['pallet']['orderNumber'] for c in ('UPS', 'FedEx')]
            for num, k in zip(both, (2, 1)): call('closeParcelPallet', num, 'x', k)
            await fresh(); await quick('SPK701')
            record('two packed PCLs: pallets filled in, ready to confirm', await sg.input_value('[data-cw-count="0"]') == '2' and await sg.input_value('[data-cw-count="1"]') == '1' and await sg.text_content('[data-cw-go]') == 'Put away 3 pallets')
            await sg.keyboard.press('Enter'); await sg.wait_for_timeout(400); txt = await ok()
            record('two carriers: the pick lists are counted once for both', txt.count('Count your pick lists') == 1 and both[0] in txt and both[1] in txt and 'there must be 3' in txt, txt[:300])
            lanes = [await sg.evaluate("n => [...new Set(appState.pallets.filter(p => p.orderNumber === n).map(p => p.columnId))]", n) for n in both]
            record('…both put away, each carrier in its own lane', await count(both[0]) == 2 and await count(both[1]) == 1 and not set(lanes[0]) & set(lanes[1]), lanes)
            # camera window
            await sg.evaluate("openScannerModal()"); await sg.wait_for_timeout(300)
            await sg.fill('#scanner-order-input', 'P604'); await sg.press('#scanner-order-input', 'Enter'); await sg.wait_for_timeout(300)
            record('scanner window: an already staged one is cleared, no pallets asked', await sg.input_value('#scanner-order-input') == '' and await sg.input_value('#scanner-pallet-count') == '')
            await sg.fill('#scanner-order-input', 'P999'); await sg.press('#scanner-order-input', 'Enter'); await sg.wait_for_timeout(300)
            record('other orders ask their pallets as before', await sg.evaluate('document.activeElement.id') == 'scanner-pallet-count')
            await sg.evaluate("closeScannerModal()")
            await sg.evaluate("(() => { const c = appState.columns.find(x => x.id === appState.pallets.find(p => p.carrier === 'DHL').columnId); c.smallParcel = true; renderBoard(); })()")
            strip = await sg.evaluate("[...document.querySelectorAll('[data-lane-carriers] span')].map(e => [e.textContent, getComputedStyle(e).backgroundColor])")
            record('a parcel lane shows its carrier under the lane name, in its color', ['DHL', 'rgb(250, 204, 21)'] in strip, strip)
            await sg.screenshot(path=str(OUT / 'staging_carrier_strip.png'))
            # ---------------- several pallets: Ship ships all; small parcel can leave in part ----------------
            call('upsertOrders', [{'orderNumber': n, 'customer': 'C', 'carrier': c, 'cartons': 30, 'pallets': 3, 'orderType': 'Drop'} for n, c in (('BIG-3', 'XPO'), ('P903', 'UPS'), ('P904', 'UPS'))], {'enteredBy': 'Amy'})
            await fresh()
            async def left(n): return await sg.evaluate("n => appState.pallets.filter(p => p.orderNumber === n).map(p => p.slp)", n)
            async def stage3(n, c, i):
                await sg.evaluate("([n, c, i]) => requestAddShipment({ orderNumber: n, count: 3, columnId: appState.columns[i].id, carrier: c })", [n, c, i]); await sg.wait_for_timeout(300); await ok()
                return await left(n)
            async def ship_card(slp): await sg.locator('.board-card', has_text=slp).get_by_role('button', name='Ship', exact=True).click(); await sg.wait_for_timeout(200)
            big = await stage3('BIG-3', 'XPO', 6); await ship_card(big[1])
            record('LTL: Ship on a card is the whole order, no part option', await sg.is_visible('#confirm-modal-ok-btn') and not await sg.is_visible('#ship-choose-modal'))
            await ok(); record('…all 3 shipped', await left('BIG-3') == [])
            slps = await stage3('P903', 'UPS', 7); await ship_card(slps[1])
            record('small parcel: Ship all is the default, the list is closed', await sg.evaluate("document.activeElement.dataset.shipAll") == '1' and not await sg.is_visible('[data-ship-pallet]') and not await sg.is_visible('[data-ship-go]'))
            await sg.screenshot(path=str(OUT / 'staging_ship_default.png'))
            await sg.click('[data-ship-some]')
            sel = await sg.evaluate("[...document.querySelectorAll('[data-ship-pallet]')].map(x => x.checked)")
            record('Ship individual pallets: the list opens with that pallet ticked', sel == [False, True, False] and await sg.text_content('[data-ship-go]') == 'Ship 1 pallet' and not await sg.is_visible('[data-ship-all]'), sel)
            await sg.screenshot(path=str(OUT / 'staging_ship_choose.png'))
            await sg.click('[data-ship-cancel]'); record('Cancel ships nothing', len(await left('P903')) == 3)
            await ship_card(slps[1]); await sg.click('[data-ship-some]'); await sg.click('[data-ship-go]'); await sg.wait_for_timeout(2500)
            record('…one pallet shipped, the other two stay', await left('P903') == [slps[0], slps[2]], await left('P903'))
            call('orderProgress'); o = orders()['P903']
            record('the order is not shipped yet', not o.get('shippedDate'), o.get('shippedDate'))
            await ship_card(slps[0]); await sg.press('[data-ship-all]', 'Enter'); await sg.wait_for_timeout(2500); call('orderProgress')
            record('Enter ships the rest; Shipped Date set', await left('P903') == [] and bool(orders()['P903'].get('shippedDate')), orders()['P903'].get('shippedDate'))

            # ---------------- one PCL per truck: UPS services together, FedEx Ground and Express apart ----------------
            put = lambda n, c: call('combineParcel', {'orderNumber': n, 'carrier': c, 'cartons': 2, 'by': 'x'})['pallet']
            cars = ['UPS Ground', 'UPS', 'UPS_NEXT_DAY_AIR', 'UPS Freight', 'FedEx Ground', 'FEDEX_HOME_DELIVERY', 'FedEx', 'FedEx Express', 'FedEx 2Day', 'USPS Priority', 'USPS']
            call('upsertOrders', [{'orderNumber': f'P95{i}', 'customer': 'C', 'carrier': c, 'cartons': 2, 'orderType': 'Drop'} for i, c in enumerate(cars)] + [
                {'orderNumber': 'SPK990', 'customer': 'C', 'carrier': 'UPS Ground + UPS Next Day', 'carrierSplit': 'UPS Ground: 5; UPS Next Day: 3', 'cartons': 8, 'orderType': 'Drop'}], {'enteredBy': 'Amy'})
            for x in call('listParcelPallets')['pallets']:
                if x['status'] == 'open': call('closeParcelPallet', x['orderNumber'], 'x', 1)
            got = {c: put(f'P95{i}', c) for i, c in enumerate(cars)}; num = {c: x['orderNumber'] for c, x in got.items()}
            groups = [cars[0:3], cars[3:4], cars[4:7], cars[7:9], cars[9:11]]
            record('one PCL per truck', all(len({num[c] for c in g}) == 1 for g in groups) and len(set(num.values())) == len(groups), num)
            record('…the UPS one is called UPS', got['UPS']['carrier'] == 'UPS', got['UPS'])
            rule = (REPO / 'pick-planner.html').read_text().split('const carrierGroup = ')[1].split('\n};')[0] + '\n}'
            same = await pl.evaluate("([rule, cars]) => cars.map((0, eval)('(' + rule + ')'))", [rule, cars])
            record('…the Pick Planner has the same rule', [same.index(x) for x in same] == [list(num.values()).index(x) for x in num.values()], same)
            await pl.reload(); await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]'); await pl.wait_for_timeout(600); await scan(pl, 'SPK990'); await pl.wait_for_timeout(1200)
            ups = next(x for x in call('listParcelPallets')['pallets'] if x['orderNumber'] == num['UPS'])
            record('a pick list with two UPS services goes on it once, with all 8 cartons', orders()['SPK990']['combinedInto'] == num['UPS'] and ups['cartons'] == 14, (orders()['SPK990']['combinedInto'], ups['cartons']))
            record('no page errors after one-scan put away', not pl.errs and not sg.errs, (pl.errs, sg.errs))
            await browser.close()
    finally:
        proc.terminate(); site.shutdown()
    print(f'\n{sum(results)}/{len(results)} checks passed')

asyncio.run(main())
