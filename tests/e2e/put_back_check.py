"""
Put back end to end: orders cancelled in Order Intake after staging or picking show on staging (red, Put back
list), cannot be staged or shipped, and are confirmed put back in place (staging or Scan Station).
Usage: python3 put_back_check.py
"""
import asyncio, functools, http.server, json, subprocess, threading, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

REPO = Path(__file__).resolve().parents[2]
E2E = Path(__file__).resolve().parent
OUT = E2E / 'out'; OUT.mkdir(exist_ok=True)
SITE_PORT, GAS_PORT = 8768, 8790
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
            {'orderNumber': 'DN-PB-1', 'customer': 'Acme', 'carrier': 'Saia', 'pallets': 2},
            {'orderNumber': 'DN-PB-2', 'customer': 'Beta', 'carrier': 'Estes', 'cartons': 20},
            {'orderNumber': 'DN-OK-3', 'customer': 'Gamma', 'carrier': 'Saia', 'pallets': 1}], {'enteredBy': 'Amy'}]})
        record('seed orders', up.get('ok'), up)
        gas({'fn': 'savePickSettings', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': [{'settings': {'autoSchedule': False}}, 'Test']})
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            sg = await new_page(browser, 'Floor')
            await sg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded')
            await sg.wait_for_selector('#access-code-input', timeout=8000)
            await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]')
            await sg.wait_for_timeout(1500)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(300)
            for ord, n in (('DN-PB-1', 2), ('DN-OK-3', 1)):
                await sg.evaluate(f"requestAddShipment({{ orderNumber: '{ord}', count: {n}, columnId: appState.columns[1].id }})"); await sg.wait_for_timeout(300)
                if await sg.is_visible('#confirm-modal-ok-btn'): await sg.click('#confirm-modal-ok-btn'); await sg.wait_for_timeout(300)
            record('staged DN-PB-1 (2) and DN-OK-3 (1)', await sg.evaluate("appState.pallets.length") == 3)
            record('no Put back button while nothing is cancelled', not await sg.is_visible('#header-putback-btn'))
            await sg.wait_for_timeout(2500)   # board synced
            gas({'fn': 'setPickStatus', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': ['DN-PB-2', 'picking', 'Lee', None, 'Jose M.']})
            for n in ('DN-PB-1', 'DN-PB-2'):
                r = gas({'fn': 'setOrderStatus', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [n, 'Cancelled', 'Amy']})
                record(f'{n} cancelled in Order Intake', r.get('ok'), r)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(1500)
            record('Put back button shows 2', await sg.is_visible('#header-putback-btn') and (await sg.text_content('#header-putback-badge')).strip() == '2', await sg.text_content('#header-putback-badge'))
            red = await sg.evaluate("[...document.querySelectorAll('.pallet-cancelled')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())")
            record('cancelled pallets are red and say CANCELLED on the board', red and all('DN-PB-1' in t and 'CANCELLED' in t for t in red) and not any('DN-OK-3' in t for t in red), red)
            await sg.screenshot(path=str(OUT / 'putback_board.png'))
            await sg.evaluate("requestAddShipment({ orderNumber: 'DN-PB-1', count: 1, columnId: appState.columns[2].id })"); await sg.wait_for_timeout(300)
            msg = await sg.text_content('#confirm-modal') or ''
            record('staging a cancelled order is refused with the Put back list', 'is cancelled' in msg and 'put the goods back' in msg, msg[:200])
            await sg.evaluate("closeConfirmModal()")
            await sg.evaluate("shipWholeOrder('DN-PB-1')"); await sg.wait_for_timeout(300)
            record('shipping a cancelled order is refused', await sg.evaluate("appState.pallets.filter(p => p.orderNumber === 'DN-PB-1').length") == 2 and await sg.evaluate("!(appState.shippedPallets || []).some(p => p.orderNumber === 'DN-PB-1')"))
            await sg.evaluate("closeConfirmModal()")
            await sg.fill('#quick-order-input', 'DN-PB-1'); await sg.dispatch_event('#quick-order-input', 'input'); await sg.wait_for_timeout(300)
            record('typing it in the quick bar says CANCELLED, put back', 'CANCELLED' in (await sg.text_content('#quick-carrier-row') or ''))
            await sg.fill('#quick-order-input', ''); await sg.dispatch_event('#quick-order-input', 'input')
            await sg.click('#header-putback-btn'); await sg.wait_for_timeout(1500)
            items = await sg.evaluate("[...document.querySelectorAll('#putback-list [data-putback-order]')].map(e => [e.dataset.putbackOrder, e.textContent.replace(/\\s+/g, ' ')])")
            record('Put back list: DN-PB-1 with its 2 pallets and lane, DN-PB-2 picking with its driver',
                   [i[0] for i in items] == ['DN-PB-1', 'DN-PB-2'] and '2 pallet(s)' in items[0][1] and 'Picking' in items[1][1] and 'Jose M.' in items[1][1], items)
            await sg.screenshot(path=str(OUT / 'putback_list.png'))
            await sg.click('[data-putback-confirm="DN-PB-1"]'); await sg.wait_for_timeout(300)
            record('a name is needed', await sg.evaluate("document.activeElement.id") == 'putback-name')
            await sg.fill('#putback-name', 'Kim')
            await sg.click('[data-putback-confirm="DN-PB-1"]'); await sg.wait_for_timeout(300)
            await sg.click('#confirm-modal-ok-btn'); await sg.wait_for_timeout(2500)
            record('put back done: pallets off the board, not shipped', await sg.evaluate("appState.pallets.map(p => p.orderNumber)") == ['DN-OK-3'] and await sg.evaluate("!(appState.shippedPallets || []).some(p => p.orderNumber === 'DN-PB-1')"))
            o = orders()
            record('Order Intake has who / when / what', o['DN-PB-1']['putBackBy'] == 'Kim' and o['DN-PB-1']['putBackAt'] and o['DN-PB-1']['putBackNote'].startswith('2 plt from'), o['DN-PB-1'])
            await sg.wait_for_timeout(3000)
            st = json.loads(gas({'fn': 'loadBoardState', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': []})['stateJson'])
            record('the cloud board agrees after the device syncs', [p['orderNumber'] for p in st['pallets']] == ['DN-OK-3'], [p['orderNumber'] for p in st['pallets']])
            record('Put back button now shows 1', (await sg.text_content('#header-putback-badge')).strip() == '1')
            record('no staging page errors', not sg.errs, sg.errs)

            pl = await new_page(browser, 'Lee')
            await pl.goto(f'http://127.0.0.1:{SITE_PORT}/pick-planner.html')
            await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]')
            await pl.fill('#scanIn', 'DN-PB-2'); await pl.press('#scanIn', 'Enter'); await pl.wait_for_timeout(500)
            m = await pl.text_content('#v-scan .msg') or ''
            record('Scan Station: a cancelled pick list says CANCELLED, put back', 'CANCELLED' in m and 'put the goods back' in m, m)
            await pl.screenshot(path=str(OUT / 'putback_scan.png'))
            await pl.click('#putBackBtn'); await pl.wait_for_timeout(1500)
            record('Put back done from the Scan Station', orders()['DN-PB-2']['putBackBy'] == 'Lee', orders()['DN-PB-2'])
            ps = gas({'fn': 'loadPickPlan', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': []})['status']
            record('its pick list left the planner status', 'DN-PB-2' not in ps, ps.get('DN-PB-2'))
            record('no planner page errors', not pl.errs, pl.errs)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.evaluate("refreshPutBack(true)"); await sg.wait_for_timeout(1500)
            record('nothing left to put back: the button hides', not await sg.is_visible('#header-putback-btn'))

            it = await new_page(browser, 'Amy')
            await it.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html?wh=ONT'); await it.wait_for_timeout(2500)
            await it.select_option('#days-filter', '0'); await it.select_option('#status-filter', 'cancelled'); await it.wait_for_timeout(400)
            row = await it.text_content('tr[data-order="DN-PB-1"]') or ''
            record('Order Intake shows Put back · Kim', 'Put back · Kim' in row, row[:300])
            record('no Order Intake page errors', not it.errs, it.errs)
            await browser.close()
    finally:
        proc.terminate(); site.shutdown()
    print(f'\n{sum(results)}/{len(results)} checks passed')

asyncio.run(main())
