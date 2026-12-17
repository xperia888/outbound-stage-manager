"""
Staging: a small parcel pick list that ships with more than one carrier (Order Intake "Carrier Split").

Each carrier's pallets are staged in their own lanes, the floor can add a carrier, and one carrier's
pallets can be shipped on their own. Runs the real Code.gs in fake-apps-script.mjs.
Usage: python3 multicarrier_check.py
"""
import asyncio, functools, http.server, json, subprocess, threading, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

REPO = Path(__file__).resolve().parents[2]
E2E = Path(__file__).resolve().parent
OUT = E2E / 'out'; OUT.mkdir(exist_ok=True)
SITE_PORT, GAS_PORT = 8766, 8790
import datetime as _dt
YESTERDAY = (_dt.date.today() - _dt.timedelta(days=1)).isoformat()
TOMORROW = (_dt.date.today() + _dt.timedelta(days=1)).isoformat()
results = []


def record(step, ok, detail=''):
    results.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'}  {step}{'  — ' + str(detail)[:300] if detail and not ok else ''}", flush=True)


def gas_call(body):
    req = urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=json.dumps(body).encode(), method='POST')
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


async def route_externals(context):
    tw_css = (E2E / 'tw.css').read_text()
    tw_js = "(function(){var s=document.createElement('style');s.textContent=" + json.dumps(tw_css) + ";document.head.appendChild(s);})();"
    await context.route('https://cdn.tailwindcss.com/**', lambda r: r.fulfill(body=tw_js, content_type='application/javascript'))
    await context.route('https://cdn.tailwindcss.com', lambda r: r.fulfill(body=tw_js, content_type='application/javascript'))
    lucide = (E2E / 'node_modules/lucide/dist/umd/lucide.min.js').read_text()
    qr = (E2E / 'node_modules/html5-qrcode/html5-qrcode.min.js').read_text()
    await context.route('https://unpkg.com/lucide**', lambda r: r.fulfill(body=lucide, content_type='application/javascript'))
    await context.route('https://unpkg.com/html5-qrcode**', lambda r: r.fulfill(body=qr, content_type='application/javascript'))
    await context.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    await context.route('https://fonts.gstatic.com/**', lambda r: r.fulfill(body='', status=204))

    async def to_gas(route):
        data = route.request.post_data or ''
        resp = await asyncio.to_thread(lambda: urllib.request.urlopen(
            urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=data.encode(), method='POST')).read())
        await route.fulfill(body=resp, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'})
    await context.route('https://script.google.com/**', to_gas)


async def confirm_if_asked(pg):
    """Capacity / confirm modal: accept it."""
    await pg.wait_for_timeout(300)
    if await pg.is_visible('#confirm-modal-ok-btn'):
        await pg.click('#confirm-modal-ok-btn'); await pg.wait_for_timeout(300)


async def type_order(pg, ord):
    await pg.fill('#quick-order-input', ord)
    await pg.dispatch_event('#quick-order-input', 'input'); await pg.wait_for_timeout(250)


async def submit_quick(pg, count):
    await pg.fill('#quick-pallet-count', str(count))
    await pg.evaluate("handleQuickScanSubmit({ preventDefault() {} })")
    await pg.wait_for_timeout(300)


async def main():
    site = http.server.ThreadingHTTPServer(('127.0.0.1', SITE_PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(REPO)))
    site.RequestHandlerClass.log_message = lambda *a: None
    threading.Thread(target=site.serve_forever, daemon=True).start()
    gas = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE)
    gas.stdout.readline()
    try:
        r = gas_call({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[
            {'orderNumber': 'SPK-MC-9', 'customer': 'Parcel Co', 'cartons': 20, 'carrier': 'UPS + FedEx', 'carrierSplit': 'UPS: 12; FedEx: 8'},
            {'orderNumber': 'SPK-ONE-1', 'customer': 'Solo Co', 'cartons': 4, 'carrier': 'UPS'},
            {'orderNumber': 'SHIP-DATE-1', 'customer': 'Done Co', 'pallets': 2, 'carrier': 'Saia', 'shippedDate': YESTERDAY},
            {'orderNumber': 'SHIP-FUT-1', 'customer': 'Later Co', 'pallets': 2, 'carrier': 'Saia', 'shippedDate': TOMORROW},
            {'orderNumber': 'SHIP-BRD-1', 'customer': 'Board Co', 'pallets': 3, 'carrier': 'Saia'},
            {'orderNumber': 'SPK-MC-8', 'customer': 'Parcel Co', 'pallets': 2, 'carrier': 'UPS + FedEx', 'carrierSplit': 'UPS: 3; FedEx: 2'}], {}]})
        record('seed a split pick list in Order Intake', r.get('ok'), r)
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            ctx = await browser.new_context(viewport={'width': 1440, 'height': 900})
            await route_externals(ctx)
            pg = await ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded')
            await pg.wait_for_selector('#access-code-input', timeout=8000)
            await pg.fill('#access-code-input', 'ont-e2e'); await pg.click('#access-code-box button[type=submit]')
            await pg.wait_for_timeout(1500)
            await pg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await pg.wait_for_timeout(300)

            # one-carrier order: no carrier chips
            await type_order(pg, 'SPK-ONE-1')
            record('a one-carrier order shows no carrier chooser', not await pg.is_visible('#quick-carrier-row'))

            await type_order(pg, 'SPK-MC-9')
            chips = await pg.evaluate("[...document.querySelectorAll('#quick-carrier-row button')].map(b => b.dataset.qc || 'Other')")
            record('quick bar offers each carrier of the pick list, plus Other', chips == ['UPS', 'FedEx', 'Other'], chips)
            await pg.screenshot(path=str(OUT / 'multicarrier_quickbar.png'))

            # no carrier chosen: staging asks which carrier
            await submit_quick(pg, 2)
            record('staging without a carrier asks which carrier', await pg.is_visible('#carrier-choose-modal'))
            await pg.screenshot(path=str(OUT / 'multicarrier_choose.png'))
            await pg.click('#carrier-choose-modal [data-cc="UPS"]'); await confirm_if_asked(pg)
            ups = await pg.evaluate("appState.pallets.filter(p => p.orderNumber === 'SPK-MC-9').map(p => [p.carrier, p.columnId])")
            record('2 pallets staged as UPS', len(ups) == 2 and all(c == 'UPS' for c, _ in ups), ups)

            # FedEx chip → its own lane
            await type_order(pg, 'SPK-MC-9')
            await pg.click('#quick-carrier-row button[data-qc="FedEx"]'); await pg.wait_for_timeout(200)
            sugg = await pg.input_value('#quick-scan-location')
            await submit_quick(pg, 1); await confirm_if_asked(pg)
            record('choosing a chip stages without asking again', not await pg.is_visible('#carrier-choose-modal'))
            fx = await pg.evaluate("appState.pallets.filter(p => p.orderNumber === 'SPK-MC-9' && p.carrier === 'FedEx').map(p => p.columnId)")
            ups_lanes = {c for _, c in ups}
            record('FedEx pallet goes to a different lane than the UPS pallets', len(fx) == 1 and fx[0] not in ups_lanes and fx[0] == sugg, (fx, ups_lanes, sugg))

            # the floor adds a carrier
            await type_order(pg, 'SPK-MC-9')
            await pg.click('#quick-carrier-row button[data-qc-other]'); await pg.wait_for_timeout(200)
            await pg.fill('#cc-other-input', 'USPS'); await pg.click('#cc-other button[type=submit]'); await pg.wait_for_timeout(200)
            await submit_quick(pg, 1); await confirm_if_asked(pg)
            usps = await pg.evaluate("appState.pallets.filter(p => p.orderNumber === 'SPK-MC-9' && p.carrier === 'USPS').length")
            record('floor can add a carrier (Other… → USPS)', usps == 1, usps)
            await type_order(pg, 'SPK-MC-9')
            chips = await pg.evaluate("[...document.querySelectorAll('#quick-carrier-row button')].map(b => b.dataset.qc || 'Other')")
            record('the added carrier is offered next time', chips == ['UPS', 'FedEx', 'USPS', 'Other'], chips)
            await type_order(pg, '')

            # a 3rd UPS pallet joins the UPS lane (same order + carrier)
            rec = await pg.evaluate("(() => { const r = getBestAvailableLocationForOrder('SPK-MC-9', false, 'UPS', 1); return r && r.col.id; })()")
            record('more UPS pallets are suggested next to the UPS pallets', rec in ups_lanes, (rec, ups_lanes))

            # ship UPS only
            pid = await pg.evaluate("appState.pallets.find(p => p.orderNumber === 'SPK-MC-9' && p.carrier === 'UPS').id")
            await pg.evaluate(f"openPalletDetailModal('{pid}')"); await pg.wait_for_timeout(300)
            label = await pg.text_content('#detail-ship-carrier-label')
            record('pallet detail offers "Ship UPS pallets (2)"', await pg.is_visible('#detail-ship-carrier-btn') and label == 'Ship UPS pallets (2)', label)
            await pg.screenshot(path=str(OUT / 'multicarrier_detail.png'))
            await pg.click('#detail-ship-carrier-btn'); await pg.wait_for_timeout(200)
            await pg.click('#confirm-modal-ok-btn'); await pg.wait_for_timeout(400)
            left = await pg.evaluate("appState.pallets.filter(p => p.orderNumber === 'SPK-MC-9').map(p => p.carrier).sort()")
            shipped = await pg.evaluate("(appState.shippedPallets || []).filter(p => p.orderNumber === 'SPK-MC-9').map(p => p.carrier)")
            record('only the UPS pallets shipped; FedEx and USPS stay on the floor', left == ['FedEx', 'USPS'] and shipped == ['UPS', 'UPS'], (left, shipped))

            # the server sees carriers per pallet (Order Intake shows them)
            await pg.wait_for_timeout(2500)
            prog = gas_call({'fn': 'orderProgress', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [['SPK-MC-9']]})
            bc = (((prog.get('progress') or {}).get('SPK-MC-9')) or {}).get('byCarrier', {})
            record('saved board gives Order Intake the pallets per carrier', bc.get('UPS', {}).get('shipped') == 2 and bc.get('FedEx', {}).get('staged') == 1 and bc.get('USPS', {}).get('staged') == 1, prog)
            # Select Order leaves shipped pick lists out
            await pg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await pg.wait_for_timeout(300)
            avail = lambda: pg.evaluate("availableIntakeOrders().map(o => o.orderNumber)")
            a0 = await avail()
            record('Select Order: a pick list whose Shipped date has come is left out; a future one stays', 'SHIP-DATE-1' not in a0 and 'SHIP-FUT-1' in a0 and 'SHIP-BRD-1' in a0 and 'SPK-MC-8' in a0, a0)
            for ord, carrier in (('SHIP-BRD-1', ''), ('SPK-MC-8', 'UPS')):
                await pg.evaluate(f"requestAddShipment({{ orderNumber: '{ord}', count: 1, columnId: appState.columns[5].id, carrier: '{carrier}' }})"); await confirm_if_asked(pg)
                await pg.evaluate(f"shipWholeOrder('{ord}')"); await pg.wait_for_timeout(200)
            a1 = await avail()
            record('Select Order: shipped from the board → left out (even if fewer pallets than expected)', 'SHIP-BRD-1' not in a1, a1)
            record('Select Order: a multi-carrier pick list stays while a carrier is not shipped yet', 'SPK-MC-8' in a1, a1)
            await pg.click('button:has-text("Select Order")'); await pg.wait_for_timeout(400)
            listed = await pg.evaluate("[...document.querySelectorAll('#order-picker-list button')].map(b => b.textContent.trim().split(/\\s+/)[0])")
            record('Select Order window lists no shipped pick list', 'SHIP-DATE-1' not in listed and 'SHIP-BRD-1' not in listed and 'SHIP-FUT-1' in listed, listed)
            await pg.screenshot(path=str(OUT / 'select_order_no_shipped.png'))
            record('no page errors', not errs, errs)
            await browser.close()
    finally:
        gas.terminate(); site.shutdown()
    print(f'\n{sum(results)}/{len(results)} checks passed')

asyncio.run(main())
