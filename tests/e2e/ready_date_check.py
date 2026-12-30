"""Order ready date from packing, and Part shipped until every packed pallet left. Real Code.gs on an in-memory sheet.
Exit code 1 if any check fails."""
import asyncio, functools, http.server, json, subprocess, sys, threading, time, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

E2E = Path(__file__).resolve().parent; REPO = E2E.parent.parent; OUT = E2E / 'out'; OUT.mkdir(exist_ok=True)
GAS_PORT, SITE_PORT = 8796, 8776
results = []

def record(name, ok, detail=''):
    results.append(bool(ok)); print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  → {detail}'))

def call(fn, *args, key='ont-e2e'):
    req = urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=json.dumps({'fn': fn, 'warehouse': 'ONT', 'key': key, 'args': list(args)}).encode(), headers={'Content-Type': 'text/plain'})
    return json.loads(urllib.request.urlopen(req).read())

def orders(): return {o['orderNumber']: o for o in call('listOrders', {'days': 0})['orders']}

def stage(num, n, state):
    for i in range(n):
        state['pallets'].append({'id': f'{num}-{len(state["pallets"])}-{time.time_ns()}', 'slp': f'{num}-S{i}', 'orderNumber': num, 'columnId': 'c1', 'dockNumber': 'DOCK-01', 'createdAt': int(time.time() * 1000)})

def board():
    b = call('loadBoardState'); return json.loads(b['stateJson']) if b.get('stateJson') else {'columns': [{'id': 'c1', 'name': 'S01', 'capacity': 50}], 'pallets': [], 'shippedPallets': []}, b.get('updatedAt') or ''

def put(num, n):
    s, at = board(); stage(num, n, s); return call('saveBoardState', json.dumps(s), at)

def ship(num):
    s, _ = board(); return call('shipDock', 'DOCK-01', {'palletIds': [p['id'] for p in s['pallets'] if p['orderNumber'] == num], 'by': 'x'})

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


async def main():
    site = http.server.ThreadingHTTPServer(('127.0.0.1', SITE_PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(REPO)))
    site.RequestHandlerClass.log_message = lambda *a: None
    threading.Thread(target=site.serve_forever, daemon=True).start()
    proc = subprocess.Popen(['node', str(E2E / 'fake-apps-script.mjs'), str(REPO / 'Code.gs'), str(GAS_PORT)], stdout=subprocess.PIPE)
    proc.stdout.readline()
    try:
        base = {'customer': 'Etekcity', 'carrier': 'Saia', 'orderType': 'LTL', 'cartons': 50, 'pallets': 4}
        call('upsertOrders', [dict(base, orderNumber=n, readyDate='2026-12-20') for n in ('A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'B1', 'B2')], {'enteredBy': 'Amy'}, key='cs-e2e')
        # old shipped pallets: the first board load of the day archives them; part shipped orders stay on the board
        call('setPickStatus', 'A6', 'packed', 'Lee', 5); call('setPickStatus', 'A7', 'packed', 'Lee', 2)
        old = int(time.time() * 1000) - 9 * 86400000
        call('saveBoardState', json.dumps({'columns': [{'id': 'c1', 'name': 'S01', 'capacity': 50}], 'pallets': [], 'shippedPallets': [
            {'id': f'{n}-{i}', 'slp': f'{n}-S{i}', 'orderNumber': n, 'shippedAt': old, 'stagedAt': old} for n in ('A6', 'A7') for i in (1, 2)]}), '')
        board(); left = {p['orderNumber'] for p in board()[0]['shippedPallets']}
        record('archive leaves part shipped orders on the board', left == {'A6'}, left)
        record('not packed: no ready date', orders()['A1']['readyAt'] == '' and orders()['A1']['palletsPacked'] is None)
        call('upsertOrders', [{'orderNumber': 'A1', 'readyAt': '2020-01-01', 'palletsPacked': 9}], {'enteredBy': 'Amy'}, key='cs-e2e')
        record('it cannot be imported', orders()['A1']['readyAt'] == '')
        call('setPickStatus', 'A1', 'picked', 'Lee'); record('picked is not ready yet', orders()['A1']['readyAt'] == '')
        r = call('setPickStatus', 'A1', 'packed', 'Lee', 5); o = orders()['A1']
        record('packed: ready = packing time, 5 pallets', o['readyAt'] == r['status']['A1']['packedAt'] and o['palletsPacked'] == 5, o)
        record('FRD date is kept', o['readyDate'] == '2026-12-20', o)
        time.sleep(.05); call('setPickStatus', 'A1', 'packed', 'Lee', 3); o2 = orders()['A1']
        record('corrected qty keeps the first time', o2['readyAt'] == o['readyAt'] and o2['palletsPacked'] == 3, o2)
        call('setPickStatus', 'A1', 'picking', 'Lee'); o = orders()['A1']
        record('back to picking empties it', o['readyAt'] == '' and o['palletsPacked'] is None, o)
        call('setPickStatus', 'A1', 'packed', 'Lee', 5)
        # two pick lists on one order
        lists = [{'id': f'A2#{i}', 'pl': f'A2-{i}', 'order': 'A2', 'part': i, 'parts': 2, 'cartons': 25} for i in (1, 2)]
        call('savePickPlan', {'day': '2026-12-30', 'version': '9.0', 'lists': lists}, 'Lee')
        call('setPickStatus', 'A2#1', 'packed', 'Lee', 2); record('1 of 2 pick lists packed: not ready', orders()['A2']['readyAt'] == '')
        r = call('setPickStatus', 'A2#2', 'packed', 'Lee', 3); o = orders()['A2']
        record('both packed: last time, pallets added up', o['readyAt'] == r['status']['A2#2']['packedAt'] and o['palletsPacked'] == 5, o)
        # part shipped
        put('A1', 2); ship('A1'); o = orders()['A1']
        record('2 of 5 shipped: no Shipped date', o['palletsShipped'] == 2 and o['shippedDate'] == '', o)
        put('A3', 2); ship('A3'); record('never packed in the planner: shipped as before', orders()['A3']['shippedDate'] != '')
        # packed count lower than what CS gave: all of it shipped is shipped
        call('setPickStatus', 'A4', 'packed', 'Lee', 2); put('A4', 2); ship('A4')
        record('CS said 4, packed 2, shipped 2: shipped', orders()['A4']['shippedDate'] != '', orders()['A4'])
        call('setPickStatus', 'A5', 'packed', 'Lee', 5); put('A5', 1); ship('A5')
        call('upsertOrders', [{'orderNumber': 'A5', 'shippedDate': '2026-12-29'}], {'enteredBy': 'Amy'}, key='cs-e2e')
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            pg = await new_page(b, 'Amy'); await pg.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html')
            await pg.wait_for_selector('tr[data-order="A2"]', timeout=10000)
            await pg.select_option('#status-filter', 'all'); await pg.wait_for_timeout(500)
            t = {n: await pg.inner_text(f'tr[data-order="{n}"]') for n in ('A1', 'A2', 'A3', 'A4', 'A5')}
            record('list: Part shipped, 2/5, Ready and FRD', all(x in t['A1'] for x in ('Part shipped', '2/5', 'Ready', 'FRD', '5 packed')), t['A1'])
            record('list: Shipped for the finished ones', all('Shipped' in t[n] and 'Part shipped' not in t[n] for n in ('A3', 'A4')), t)
            record('Shipped date typed by CS closes a part shipped order', 'Part shipped' not in t['A5'], t['A5'])
            await pg.screenshot(path=str(OUT / 'ready_list.png'))
            await pg.click('tr[data-order="A1"] .cust'); await pg.wait_for_timeout(500)
            record('form: ready date shown, read only', '5 plt' in await pg.input_value('#f-readyAt') and await pg.get_attribute('#f-readyAt', 'readonly') is not None, await pg.input_value('#f-readyAt'))
            record('form: FRD date is its own field', await pg.input_value('#f-readyDate') == '2026-12-20')
            await pg.screenshot(path=str(OUT / 'ready_form.png'), full_page=True)
            record('no page errors', not pg.errs, pg.errs)
            sg = await new_page(b, 'Lee')
            await sg.goto(f'http://127.0.0.1:{SITE_PORT}/index.html?wh=ONT', wait_until='domcontentloaded')
            await sg.fill('#access-code-input', 'ont-e2e'); await sg.click('#access-code-box button[type=submit]')
            await sg.wait_for_timeout(1500)
            await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await sg.wait_for_timeout(300)
            av = await sg.evaluate("availableIntakeOrders().map(o => [o.orderNumber, o.remaining])")
            record('staging page: Select Order still offers the 3 left of A1, not the shipped ones', ['A1', 3] in av and not {'A3', 'A4', 'A5'} & {x[0] for x in av}, av)
            # The floor's own total: CS gave 4
            async def pick(num):
                await sg.evaluate("openOrderPickerModal()"); await sg.wait_for_timeout(500)
                await sg.evaluate(f"selectOrderFromPicker('{num}')"); await sg.wait_for_timeout(300)
            await pick('B1')
            record('Select Order starts from the CS count', await sg.input_value('#order-picker-count-input') == '4' and 'from customer service' in await sg.inner_text('#order-picker-selected') and not await sg.is_visible('#order-picker-final-box'))
            await sg.fill('#order-picker-count-input', '3')
            record('fewer: "That\'s all" is offered', "3 pallets, not 4" in await sg.inner_text('#order-picker-final-box'), await sg.inner_text('#order-picker-final-box'))
            await sg.check('#order-picker-final'); await sg.screenshot(path=str(OUT / 'final_add.png'))
            await sg.click('#order-picker-add-step button[type=submit]'); await sg.wait_for_timeout(2500)
            o = orders()['B1']; record('staged 3, total 3, CS count kept', (o['palletsFinal'], o['palletsOnFloor'], o['pallets']) == (3, 3, 4), o)
            av = await sg.evaluate("availableIntakeOrders().map(o => o.orderNumber)"); record('it leaves Select Order', 'B1' not in av, av)
            await pick('B2'); await sg.fill('#order-picker-count-input', '2'); await sg.click('#order-picker-add-step button[type=submit]'); await sg.wait_for_timeout(2000)
            record('fewer without the tick: still 2 to stage', orders()['B2']['palletsFinal'] is None and ['B2', 2] in await sg.evaluate("availableIntakeOrders().map(o => [o.orderNumber, o.remaining])"))
            await pick('B2'); await sg.screenshot(path=str(OUT / 'final_button.png'))
            await sg.click('#order-picker-thatsall'); await sg.wait_for_timeout(1500)
            record('"That\'s all" on a staged order sets the total', orders()['B2']['palletsFinal'] == 2, orders()['B2'])
            await sg.reload(); await sg.wait_for_timeout(1500); await sg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))")
            await pick('A1'); await sg.click('#order-picker-thatsall'); await sg.wait_for_timeout(1500)
            o = orders()['A1']; record('part shipped, no more coming: Shipped date filled', o['palletsFinal'] == 2 and o['shippedDate'] != '', o)
            put('B1', 1); await pg.evaluate("loadOrders()"); await pg.wait_for_timeout(1500); await pg.evaluate("showView('orders')"); t = await pg.inner_text('tr[data-order="B1"]')
            record('4th pallet after "That\'s all" still counts, list shows the floor total', '4/3 plt' in t and '3 by floor' in t, t)
            record('no page errors (staging)', not sg.errs and not pg.errs, (sg.errs, pg.errs))
            await b.close()
        put('A6', 3); ship('A6'); record('the rest shipped: Shipped date filled', orders()['A6']['shippedDate'] != '', orders()['A6'])
    finally:
        proc.terminate(); site.shutdown()
    print(f'\n{sum(results)}/{len(results)} checks passed'); sys.exit(0 if all(results) else 1)

asyncio.run(main())
