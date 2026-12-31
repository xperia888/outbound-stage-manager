"""
LTL orders go by their DN, but the printed pick list only has the WMS number (SPK…) to scan. With the order's
Pick List # filled, scanning the SPK finds the DN: staging page, Pick Planner Scan Station, Picklists Back.
Runs the real Code.gs in fake-apps-script.mjs. Usage: python3 spk_scan_check.py
"""
import sys, asyncio, functools, http.server, json, subprocess, threading, urllib.request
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
    gp = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE)
    gp.stdout.readline()
    up = lambda rows: gas({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': [rows, {'enteredBy': 'Amy'}]})
    try:
        up([{'orderNumber': 'DN-L-1', 'customer': 'Etekcity', 'cartons': 40, 'pallets': 3, 'carrier': 'Saia', 'pickList': 'SPK900001'},
            {'orderNumber': 'DN-L-2', 'customer': 'Etekcity', 'cartons': 10, 'pallets': 1, 'carrier': 'Saia', 'pickList': 'SPK900002'},
            {'orderNumber': 'DN-L-3', 'customer': 'Etekcity', 'cartons': 10, 'pallets': 1, 'carrier': 'Saia', 'pickList': 'SPK900003'},
            {'orderNumber': 'DN-D-1', 'customer': 'Two', 'pallets': 1, 'carrier': 'Saia', 'pickList': 'SPK900009'},
            {'orderNumber': 'DN-D-2', 'customer': 'Two', 'pallets': 1, 'carrier': 'Saia', 'pickList': 'SPK900009'},
            {'orderNumber': 'SPK800001', 'customer': 'Parcel', 'cartons': 5, 'pallets': 1, 'carrier': 'UPS'}])
        gas({'fn': 'setOrderStatus', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': ['DN-L-3', 'Cancelled', 'Amy']})
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            pl = await new_page(browser, 'Lee')
            await pl.goto(f'http://127.0.0.1:{SITE_PORT}/pick-planner.html')
            await pl.wait_for_function("() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent)", timeout=10000)
            await pl.click('nav.tabs button[data-view="scan"]')
            await scan(pl, 'spk900001')
            card = await pl.text_content('.scan-card') or ''
            record('planner: the SPK opens the DN, both numbers shown', 'DN-L-1' in card and 'SPK900001' in card, card)
            await pl.screenshot(path=str(OUT / 'spk_planner.png'))
            await pl.click('.scan-card [data-driver]'); await pl.wait_for_timeout(1200)
            st = gas({'fn': 'loadPickPlan', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': []})['status']
            record('planner: the driver is saved on the DN', st.get('DN-L-1', {}).get('s') == 'picking' and 'SPK900001' not in st, st)
            await scan(pl, 'SPK900001')
            st = gas({'fn': 'loadPickPlan', 'warehouse': 'ONT', 'key': 'ont-e2e', 'args': []})['status']
            record('planner: 2nd scan of the SPK finishes picking', st['DN-L-1']['s'] == 'picked', st)
            await scan(pl, 'DN-L-2')
            record('planner: the DN still scans', 'DN-L-2' in (await pl.text_content('.scan-card') or ''))
            await scan(pl, 'SPK800001')
            record('planner: a small parcel SPK is its own order', 'SPK800001' in (await pl.text_content('.scan-card') or ''))
            await scan(pl, 'SPK900003')
            record('planner: SPK of a cancelled DN says CANCELLED', 'DN-L-3 was CANCELLED' in (await pl.text_content('#v-scan') or ''))
            await scan(pl, 'SPK111')
            record('planner: unknown SPK says to type the DN', 'type the DN' in (await pl.text_content('#v-scan') or ''))
            await scan(pl, 'SPK900009')
            record('planner: an SPK on two DNs is not guessed', 'No picklist SPK900009' in (await pl.text_content('#v-scan') or ''))
            record('planner: no page errors', not pl.errs, pl.errs)

            sg = await new_page(browser, 'Kim')
            await sg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded')
            await sg.wait_for_timeout(1500)
            if await sg.is_visible('#access-code-input'):
                await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]'); await sg.wait_for_timeout(1500)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
            await sg.fill('#quick-order-input', 'SPK900001'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(300)
            record('staging: Enter turns the SPK into its DN', await sg.input_value('#quick-order-input') == 'DN-L-1')
            record('staging: pallets left of the DN are shown', await sg.get_attribute('#quick-pallet-count', 'placeholder') == '3 left')
            record('staging: next is the pallet count', await sg.evaluate("document.activeElement.id") == 'quick-pallet-count')
            await sg.screenshot(path=str(OUT / 'spk_staging.png'))
            put = "handleQuickScanSubmit({ preventDefault() {} })"
            await sg.fill('#quick-pallet-count', '3'); await sg.evaluate(put); await sg.wait_for_timeout(400)
            await sg.fill('#quick-order-input', 'spk900002'); await sg.fill('#quick-pallet-count', '1'); await sg.evaluate(put); await sg.wait_for_timeout(400)
            nums = await sg.evaluate("appState.pallets.map(p => p.orderNumber).sort()")
            record('staging: pallets are the DN\'s, also when typed without Enter', nums == ['DN-L-1'] * 3 + ['DN-L-2'], nums)
            record('staging: board search by SPK finds the DN', await sg.evaluate("(handleSearchFilter('SPK900002'), document.querySelector('#board-container, #board')?.textContent || document.body.textContent).includes('DN-L-2')"))
            await sg.evaluate("handleSearchFilter('')")
            await sg.fill('#quick-order-input', 'SPK900003'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(400)
            record('staging: SPK of a cancelled DN: put back', 'CANCELLED' in (await sg.text_content('#quick-carrier-row') or ''))
            # released a moment ago: this page's copy is older than the order
            up([{'orderNumber': 'DN-L-4', 'customer': 'Etekcity', 'pallets': 2, 'carrier': 'Saia', 'pickList': 'SPK900004'}])
            await sg.evaluate("intakeOrdersLoadedAt = 0")
            await sg.fill('#quick-order-input', 'SPK900004'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(1500)
            record('staging: a DN released just now is found after a refresh', await sg.input_value('#quick-order-input') == 'DN-L-4')
            await sg.evaluate("intakeOrdersLoadedAt = 0")
            await sg.fill('#quick-order-input', 'SPK222'); await sg.press('#quick-order-input', 'Enter'); await sg.wait_for_timeout(1500)
            record('staging: unknown SPK says to use the DN', 'type the DN' in await sg.evaluate("document.body.innerText"))
            record('staging: no page errors', not sg.errs, sg.errs)

            it = await new_page(browser, 'Amy')
            await it.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html?wh=ONT'); await it.wait_for_timeout(2500)
            if await it.is_visible('#code-input'):
                await it.fill('#code-input', 'ont-e2e'); await it.press('#code-input', 'Enter'); await it.wait_for_timeout(2500)
            await it.fill('#search', 'SPK900001'); await it.dispatch_event('#search', 'input'); await it.wait_for_timeout(500)
            rows = await it.evaluate("[...document.querySelectorAll('tr[data-order]')].map(r => r.dataset.order)")
            record('intake: search by SPK, shown under the DN', rows == ['DN-L-1'] and 'SPK900001' in (await it.text_content('tr[data-order]') or ''), rows)
            await it.screenshot(path=str(OUT / 'spk_intake.png'))
            await it.click('button[data-view="paper"]'); await it.wait_for_timeout(800)
            await it.fill('#paper-in', 'SPK900001'); await it.press('#paper-in', 'Enter'); await it.wait_for_timeout(1200)
            if await it.is_visible('#name-input'):
                await it.fill('#name-input', 'Amy'); await it.press('#name-input', 'Enter'); await it.wait_for_timeout(1200)
            msg = await it.text_content('#paper-msg') or ''
            record('intake: Picklists Back takes the SPK', 'DN-L-1 is back in the office' in msg, msg)
            record('intake: no page errors', not it.errs, it.errs)
            await browser.close()
    finally:
        gp.kill(); site.shutdown()
    print(f'{sum(results)}/{len(results)} checks passed')
    sys.exit(0 if results and all(results) else 1)


asyncio.run(main())
