"""
Every WMS order goes by its pick list number (SPK…), the barcode on the printed list; its DN is kept next to it.
Order Intake: Change DN to SPK… (orders, staging board and pick lists together), the DN column, Export report and
Fill carriers (ARN)…. Then the floor: SPK and DN scans on the staging page, Scan Station and Picklists Back, and an
LTL SPK is never treated as small parcel. Runs the real Code.gs against a fake WMS. Usage: python3 spk_scan_check.py
"""
import sys, asyncio, functools, http.server, json, os, subprocess, threading, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

REPO = Path(__file__).resolve().parents[2]
E2E = Path(__file__).resolve().parent
OUT = E2E / 'out'; OUT.mkdir(exist_ok=True)
SITE_PORT, GAS_PORT, WMS_PORT = 8768, 8790, 8793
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


def wms_row(dn, spk, **kw):
    return dict({'outbound_no': dn, 'pickinglist_no_byproduct': spk, 'wh_no': 'ONUS-ONT', 'outbound_status': 'ALLOCATED', 'owner_name': 'Etekcity', 'carrier_name': 'Saia', 'ttl_box': 10, 'ttl_pallet': 1}, **kw)


WMS_ROWS = [wms_row('DN-L-1', 'SPK900001', reference_no2='0077001'), wms_row('DN-L-2', 'SPK900002', carrier_name='', reference_no2='77002'),
            wms_row('DN-L-3', 'SPK900003'), wms_row('DN-P-1', 'SPK800001', carrier_name='UPS', reference_no2='77003'), wms_row('DN-P-2', 'SPK800001', carrier_name='UPS', reference_no2='77004'),
            wms_row('DN-C-1', 'SPK700001', wh_no='ONUS-CHINO')]


class Wms(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        rows = [r for r in WMS_ROWS if all(r.get(k) in f['values'] for k, f in (b.get('filterModel') or {}).items())]
        out = json.dumps(rows[b.get('startRow', 0):b.get('endRow', 100)]).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(out)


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
    xlsx = (E2E / 'node_modules/xlsx/dist/xlsx.full.min.js').read_text()
    await ctx.route('https://cdn.sheetjs.com/**', lambda r: r.fulfill(body=xlsx, content_type='application/javascript'))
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
    wms = http.server.ThreadingHTTPServer(('127.0.0.1', WMS_PORT), Wms)
    threading.Thread(target=wms.serve_forever, daemon=True).start()
    gp = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE, env=dict(os.environ, FAKE_WMS_BASE=f'http://127.0.0.1:{WMS_PORT}'))
    gp.stdout.readline()
    up = lambda rows: gas({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': [rows, {'enteredBy': 'Amy'}]})
    fl = lambda fn, *a: gas({'fn': fn, 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': list(a)})
    try:
        # As it is today: LTL under its DN, one of them staged and one being picked
        up([{'orderNumber': 'DN-L-1', 'customer': 'Etekcity', 'cartons': 40, 'pallets': 3, 'carrier': 'Saia'},
            {'orderNumber': 'DN-L-2', 'customer': 'Etekcity', 'cartons': 10, 'pallets': 1},
            {'orderNumber': 'DN-L-3', 'customer': 'Etekcity', 'cartons': 10, 'pallets': 1, 'carrier': 'Saia'},
            {'orderNumber': 'SPK800001', 'customer': 'Parcel', 'cartons': 5, 'pallets': 1, 'carrier': 'UPS'},
            {'orderNumber': 'SUB-77', 'customer': 'Other WMS', 'cartons': 5, 'pallets': 1, 'carrier': 'Saia'}])
        fl('setOrderStatus', 'DN-L-3', 'Cancelled', 'Amy')
        fl('setPickStatus', 'DN-L-1', 'picking', 'Lee', None, 'Jose')
        fl('wmsPullSaveConfig', {'name': 'Fake', 'url': 'https://fake-wms.local/q', 'method': 'POST', 'auth': 'bearer', 'paging': 'rows', 'pageSize': '50', 'maxPages': '5', 'body': '{}', 'skipField': 'outbound_status', 'skipValues': 'SHIPPED', 'whNo': 'ONUS-ONT'}, 'tok')
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            # A staging device that is open all along, with a pallet of the DN on its board
            old = await new_page(browser, 'Old')
            await old.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded'); await old.wait_for_timeout(1500)
            if await old.is_visible('#access-code-input'):
                await old.fill('#access-code-input', 'ont-e2e'); await old.click('#access-code-box button[type=submit]'); await old.wait_for_timeout(1500)
            await old.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
            put = "handleQuickScanSubmit({ preventDefault() {} })"
            await old.fill('#quick-order-input', 'DN-L-1'); await old.fill('#quick-pallet-count', '1'); await old.evaluate(put); await old.wait_for_timeout(1800)
            board = lambda: [(x['orderNumber'], x['slp']) for x in json.loads(fl('loadBoardState')['stateJson'])['pallets']]
            record('before: the pallet is on the board under the DN', board() == [('DN-L-1', 'DN-L-1-01')], board())

            # ---- Order Intake: the change
            it = await new_page(browser, 'Amy')
            await it.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html?wh=ONT'); await it.wait_for_timeout(2500)
            if await it.is_visible('#signin-code'):
                await it.fill('#signin-code', 'cs-e2e'); await it.fill('#signin-name', 'Amy'); await it.click('#signin-btn'); await it.wait_for_timeout(2500)
            await it.click('button[data-view="api"]'); await it.wait_for_timeout(1000)
            await it.click('#wms-spk-btn'); await it.wait_for_timeout(2500)
            out = await it.text_content('#wms-test-out') or ''
            record('change: lists DN → SPK first, nothing changed yet', '3 order(s) will go by their SPK' in out and 'SPK900001' in out and 'DN-L-1' in orders(), out)
            await it.screenshot(path=str(OUT / 'spk_change.png'), full_page=True)
            await it.click('#wms-spk-go'); await it.wait_for_timeout(3000)
            out = await it.text_content('#wms-test-out') or ''
            os_ = orders()
            record('change: orders, board and pick lists together', '3 order(s) now go by their SPK' in out and '1 pallet(s)' in out and '1 pick list(s)' in out
                   and set(os_) == {'SPK900001', 'SPK900002', 'SPK900003', 'SPK800001', 'SUB-77'} and os_['SPK900001']['dn'] == 'DN-L-1' and board() == [('SPK900001', 'DN-L-1-01')], [out, sorted(os_), board()])
            # The device that was open: its next save must not bring the DN back
            await old.fill('#quick-order-input', 'SUB-77'); await old.fill('#quick-pallet-count', '1'); await old.evaluate(put); await old.wait_for_timeout(4500)
            record('a staging page open during the change keeps working, no DN comes back', sorted(x[0] for x in board()) == ['SPK900001', 'SUB-77'], board())
            record('old page: no errors', not old.errs, old.errs)

            # ---- Order Intake: list, report, carriers
            await it.click('#wms-pull-btn'); await it.wait_for_timeout(3000)
            os_ = orders()
            record('DN and ARN of the small parcel list already here are filled', os_['SPK800001']['dn'] == 'DN-P-1, DN-P-2' and os_['SPK800001']['arn'] == '77003, 77004', os_['SPK800001'])
            await it.click('button[data-view="orders"]'); await it.select_option('#status-filter', 'all'); await it.click('#refresh-btn'); await it.wait_for_timeout(1500)
            heads = await it.evaluate("[...document.querySelectorAll('#orders-table thead th')].map(t => t.title || t.textContent)")
            cell = await it.text_content('tr[data-order="SPK800001"] td:nth-child(4)') or ''
            record('intake: DN has its own column', len(heads) == 13 and 'DN' in heads[3] and 'DN-P-1' in cell and '+1' in cell, [heads, cell])
            await it.screenshot(path=str(OUT / 'spk_intake.png'))
            wide = await it.evaluate("(() => { const w = document.querySelector('#orders-table').parentElement; return w.scrollWidth - w.clientWidth; })()")
            record('intake: the list still fits the screen', wide <= 1, wide)
            for q in ('DN-P-2', '77004', 'spk800001'):
                await it.fill('#search', q); await it.dispatch_event('#search', 'input'); await it.wait_for_timeout(300)
                rows = await it.evaluate("[...document.querySelectorAll('tr[data-order]')].map(r => r.dataset.order)")
                record(f'intake: search {q}', rows == ['SPK800001'], rows)
            await it.fill('#search', ''); await it.dispatch_event('#search', 'input')
            async with it.expect_download() as d: await it.click('#export-xlsx-btn')
            f = await d.value; path = str(OUT / 'report.xlsx'); await f.save_as(path)
            rep = json.loads(subprocess.check_output(['node', '-e', "const X=require('xlsx');const w=X.readFile(process.argv[1]);console.log(JSON.stringify(X.utils.sheet_to_json(w.Sheets[w.SheetNames[0]])))", path], cwd=str(E2E)))
            r1 = next((r for r in rep if r['SPK / Order #'] == 'SPK900001'), {})
            record('Export report: Excel with SPK, DN, ARN (zeros kept) and the rest', f.suggested_filename.startswith('order-report-') and len(rep) == 5 and r1.get('DN #') == 'DN-L-1' and r1.get('ARN') == '0077001'
                   and r1.get('Carrier') == 'Saia' and r1.get('Customer') == 'Etekcity' and r1.get('Pallets on floor') == 1 and 'WMS status' in json.dumps(list(rep[0])) + json.dumps(rep), r1)
            # label report: title row above, ARN as a number in Excel (leading zeros gone)
            rpt = str(OUT / 'label_report.xlsx')
            subprocess.check_call(['node', '-e', "const X=require('xlsx');const w=X.utils.book_new();X.utils.book_append_sheet(w,X.utils.aoa_to_sheet([['Shipping label report'],[],['ARN Number','Boxes','Carrier'],[77001,3,'UPS'],[77002,2,'FedEx'],[77003,1,'UPS'],[99999,1,'UPS']]),'R');X.writeFile(w,process.argv[1])", rpt], cwd=str(E2E))
            await it.set_input_files('#carrier-file', rpt); await it.wait_for_timeout(1500)
            out = await it.text_content('#carrier-fill') or ''
            record('Fill carriers: finds the columns and shows what it will do', '1 order(s) get their carrier' in out and '1 order(s) have another carrier now' in out and '1 ARN(s) not in Order Intake' in out and '1 order(s) already have' in out, out)
            await it.screenshot(path=str(OUT / 'spk_carriers.png'))
            await it.click('#cf-go'); await it.wait_for_timeout(2000)
            os_ = orders()
            record('Fill carriers: the blank one is filled, Saia stays', os_['SPK900002']['carrier'] == 'FedEx' and os_['SPK900001']['carrier'] == 'Saia', [os_['SPK900002'], os_['SPK900001']])
            bad = str(OUT / 'no_arn.csv'); Path(bad).write_text('Ref,Via\nA1,UPS\n')
            await it.set_input_files('#carrier-file', bad); await it.wait_for_timeout(600)
            record('Fill carriers: a file without these names asks for the columns', 'Choose the column' in (await it.text_content('#carrier-fill') or ''))
            await it.click('#cf-close')
            await it.click('#new-btn'); await it.wait_for_timeout(300)
            await it.fill('#f-orderNumber', 'DN-L-1'); await it.fill('#f-customer', 'X'); await it.select_option('#f-releaseTime', index=1); await it.click('#save-btn'); await it.wait_for_timeout(500)
            record('New order with a DN that is here under its SPK is stopped', 'already here as SPK900001' in (await it.text_content('#form-error') or '') and 'DN-L-1' not in orders())
            await it.click('#form-close-btn')

            # ---- a file that goes by DN, on a network that drops every request that takes long (the server still finishes)
            dropped = []
            async def drop(route):
                b = json.loads(route.request.post_data or '{}')
                if b.get('fn') in ('wmsSwitchToSpk', 'upsertOrders'):
                    await asyncio.to_thread(lambda: urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=route.request.post_data.encode(), method='POST')).read())
                    dropped.append(b['fn']); await route.abort(); return
                await route.fallback()
            await it.context.route('https://script.google.com/**', drop)
            WMS_ROWS.append(wms_row('DN-IMP-1', 'SPK900020', reference_no2='88001'))
            csv = str(OUT / 'cs_import.csv'); Path(csv).write_text('Order Number,Customer,# of PLT,Carrier\nDN-IMP-1,Etekcity,2,Saia\nDN-IMP-2,Etekcity,1,Saia\nP778,Other,1,Saia\n')
            await it.click('button[data-view="import"]'); await it.set_input_files('#imp-file', csv); await it.wait_for_timeout(1200)
            await it.click('#imp-preview-btn'); await it.wait_for_timeout(500); await it.click('#imp-go-btn')
            await it.wait_for_function("() => /now go by their SPK|still under/.test((document.querySelector('#imp-spk') || {}).textContent || '')", timeout=40000)
            out = await it.text_content('#imp-result') or ''
            os_ = orders()
            record('import by DN: gets its SPK by itself, also when the connection drops', dropped == ['upsertOrders', 'wmsSwitchToSpk'] and '3 added' in out and '1 order(s) now go by their SPK' in out and '1 have no pick list' in out
                   and os_['SPK900020']['dn'] == 'DN-IMP-1' and os_['SPK900020']['arn'] == '88001' and 'DN-IMP-2' in os_ and 'P778' in os_, [dropped, out, sorted(os_)])
            await it.screenshot(path=str(OUT / 'spk_import.png'))
            # CS's file from now on: an SPK column and a DN column, with the template saved for the old file
            gas({'fn': 'saveImportTemplate', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': ['Import', {'mapping': {'orderNumber': ['Order Number'], 'customer': ['Customer'], 'pallets': ['# of PLT'], 'carrier': ['Carrier'], 'notes': ['NOTE']}, 'defaults': {}, 'mode': 'upsert'}, 'Amy']})
            for head, name in (('Order Number,SPK', 'next to Order Number'), ('SPK,DN', 'SPK and DN columns'), ('Order Number,DN', 'SPK typed under Order Number')):
                spk_first = not head.endswith('SPK')
                row = lambda s, d: f'{s},{d}' if spk_first else f'{d},{s}'
                Path(csv).write_text(f'{head},Customer,# of PLT,Carrier,NOTE\n{row("SPK900031", "DN-CS-1")},Etekcity,2,Saia,hi\n{row("", "DN-CS-2")},Etekcity,1,Saia,\n')
                await it.click('button[data-view="import"]'); await it.click('#imp-change-file') if await it.is_visible('#imp-change-file') else None
                await it.set_input_files('#imp-file', csv); await it.wait_for_timeout(1800); await it.click('#imp-preview-btn'); await it.wait_for_timeout(300)
                got = await it.evaluate("imp.parsed.map(x => [x.o.orderNumber, x.o.dn || '', x.o.pallets, x.o.notes || '', x.result])")
                record(f'CS file, {name}: Order # = SPK, DN kept, a row without SPK goes by its DN', got == [['SPK900031', 'DN-CS-1', 2, 'hi', 'new'], ['DN-CS-2', '', 1, '', 'new']], got)
            Path(csv).write_text('SPK,DN,Customer,# of PLT,Carrier,NOTE\nSPK900099,DN-IMP-2,Etekcity,1,Saia,\n')
            await it.click('#imp-back-btn'); await it.click('#imp-change-file'); await it.set_input_files('#imp-file', csv); await it.wait_for_timeout(1800); await it.click('#imp-preview-btn'); await it.wait_for_timeout(300)
            record('CS file: an SPK whose order is still here under its DN is not added twice', 'already here under its DN' in (await it.text_content('#imp-preview-body') or ''), await it.text_content('#imp-preview-body'))
            await it.context.unroute('https://script.google.com/**', drop)

            # ---- Pick Planner
            pl = await new_page(browser, 'Lee')
            await pl.goto(f'http://127.0.0.1:{SITE_PORT}/pick-planner.html')
            await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]')
            up([{'orderNumber': 'SPK900010', 'customer': 'Etekcity', 'cartons': 9, 'pallets': 2, 'carrier': 'Saia', 'dn': 'DN-L-10', 'shipKind': 'Regular'}])
            await pl.reload(); await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]')
            st = lambda: fl('loadPickPlan')['status']
            record('planner: the list being picked under the DN goes on under the SPK', st().get('SPK900001', {}).get('driver') == 'Jose' and 'DN-L-1' not in st(), st())
            await scan(pl, 'spk900010')
            card = await pl.text_content('.scan-card') or ''
            record('planner: the LTL SPK opens its list, the DN is shown', 'SPK900010' in card and 'DN-L-10' in card, card)
            await pl.screenshot(path=str(OUT / 'spk_planner.png'))
            await pl.click('.scan-card [data-driver]'); await pl.wait_for_timeout(1200)
            record('planner: the driver is saved on the SPK', st().get('SPK900010', {}).get('s') == 'picking', st())
            await scan(pl, 'DN-L-10')
            record('planner: 2nd scan by the DN is the same list: picking done', st()['SPK900010']['s'] == 'picked' and 'DN-L-10' not in st(), st())
            await scan(pl, 'SPK900003')
            record('planner: cancelled SPK says CANCELLED', 'SPK900003 was CANCELLED' in (await pl.text_content('#v-scan') or ''))
            await scan(pl, 'SPK111')
            record('planner: unknown SPK says so', 'No picklist SPK111' in (await pl.text_content('#v-scan') or ''))
            record('planner: no page errors', not pl.errs, pl.errs)

            # ---- Staging
            sg = await new_page(browser, 'Kim')
            await sg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded'); await sg.wait_for_timeout(1500)
            if await sg.is_visible('#access-code-input'):
                await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]'); await sg.wait_for_timeout(1500)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
            kinds = await sg.evaluate("['SPK900001', 'SPK900010', 'SPK900002', 'SPK800001', 'SUB-77'].map(n => isParcelShipment(n))")
            record('staging: LTL under an SPK is not small parcel; UPS / FedEx ones are', kinds == [False, False, True, True, False], kinds)
            await sg.fill('#quick-order-input', 'SPK900010'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(300)
            record('staging: scan the SPK, next is the pallet count', await sg.get_attribute('#quick-pallet-count', 'placeholder') == '2 left' and await sg.evaluate("document.activeElement.id") == 'quick-pallet-count')
            await sg.screenshot(path=str(OUT / 'spk_staging.png'))
            await sg.fill('#quick-order-input', 'dn-l-10'); await sg.fill('#quick-pallet-count', '2'); await sg.evaluate(put); await sg.wait_for_timeout(1500)
            nums = await sg.evaluate("appState.pallets.map(p => p.orderNumber).sort()")
            record('staging: a DN typed without Enter still stages the SPK', nums.count('SPK900010') == 2 and 'DN-L-10' not in nums, nums)
            lanes = await sg.evaluate("appState.pallets.filter(p => p.orderNumber === 'SPK900010').map(p => isParcelLaneCol(appState.columns.find(c => c.id === p.columnId)))")
            record('staging: LTL did not go to a small parcel lane', not any(lanes), lanes)
            await sg.fill('#quick-order-input', 'SPK900003'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(400)
            record('staging: cancelled SPK: put back', 'CANCELLED' in (await sg.text_content('#quick-carrier-row') or ''))
            await sg.evaluate("intakeOrdersLoadedAt = 0")
            await sg.fill('#quick-order-input', 'SPK222'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(1500)
            record('staging: unknown SPK says to pull orders', 'press Pull orders' in await sg.evaluate("document.body.innerText"))
            record('staging: no page errors', not sg.errs, sg.errs)

            # ---- TV dashboard
            tv = await new_page(browser, 'TV')
            await tv.goto(f'http://127.0.0.1:{SITE_PORT}/dashboard.html?wh=ONT'); await tv.wait_for_timeout(1500)
            if await tv.is_visible('#signin-code'):
                await tv.fill('#signin-code', 'ont-e2e'); await tv.click('#signin-btn'); await tv.wait_for_timeout(3000)
            k = await tv.evaluate("['SPK900010', 'SPK800001'].map(n => { const o = intakeOrders.find(x => x.orderNumber === n); return isSmallParcelOrder(o, n); })")
            record('TV: LTL under an SPK is not small parcel', k == [False, True] and not tv.errs, [k, tv.errs])

            # ---- the paper comes back
            await it.click('button[data-view="paper"]'); await it.wait_for_timeout(800)
            await it.fill('#paper-in', 'SPK900001'); await it.press('#paper-in', 'Enter'); await it.wait_for_timeout(1500)
            msg = await it.text_content('#paper-msg') or ''
            record('intake: Picklists Back takes the SPK', 'SPK900001 is back in the office' in msg, msg)
            await it.fill('#paper-in', 'DN-L-10'); await it.press('#paper-in', 'Enter'); await it.wait_for_timeout(1500)
            msg = await it.text_content('#paper-msg') or ''
            record('intake: and the DN', 'SPK900010 is back in the office' in msg, msg)
            record('intake: no page errors', not it.errs, it.errs)
            await browser.close()
    finally:
        gp.kill(); site.shutdown(); wms.shutdown()
    print(f'{sum(results)}/{len(results)} checks passed')
    sys.exit(0 if results and all(results) else 1)


asyncio.run(main())
