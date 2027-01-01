"""Takes the screenshots for the "How to use this page" panels (help/*.jpg).

Seeds the same realistic ONT board as dashboard_check.py into the in-memory sheet, then opens each page,
signs in and captures the views the instructions talk about. Run:  python3 tests/e2e/help_shots.py
"""
import asyncio, json, os, sys, urllib.request
from pathlib import Path
from PIL import Image
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
RAW = HERE / 'out' / 'help'; RAW.mkdir(parents=True, exist_ok=True)
DEST = ROOT / 'help'; DEST.mkdir(exist_ok=True)

# Seed the board + intake orders and start the servers (the part of dashboard_check.py before its main())
src = (HERE / 'dashboard_check.py').read_text()
exec(src[:src.index('async def main():')], globals())
SITE = 'http://127.0.0.1:8769'
# A few more Order Intake orders so the list looks like a normal day
more = [{'orderNumber': f'DN26121{n:05d}', 'customer': c, 'carrier': k, 'pallets': p, 'cartons': p * 24, 'reference': f'PO-{77000 + n}', 'refType': 'PO#'}
        for n, (c, k, p) in enumerate([('ETEKCITY', 'Saia', 6), ('LEVOIT', 'Estes Express', 4), ('COSORI', 'XPO Logistics', 9), ('ETEKCITY', 'UPS', 1),
                                       ('VCDF', 'R+L Carriers', 3), ('LEVOIT', 'FedEx Freight', 12), ('ETEKCITY', '', 2), ('COSORI', 'ABF Freight', 5)])]
print('more intake:', req({'fn': 'upsertOrders', 'args': [more, {'enteredBy': 'Amy'}], 'key': 'cs-e2e', 'warehouse': 'ONT'}).get('ok'))


async def externals(ctx):
    tw = (HERE / 'tw.css').read_text()
    tw_js = "(function(){var s=document.createElement('style');s.textContent=" + json.dumps(tw) + ";document.head.appendChild(s);})();"
    await ctx.route('https://cdn.tailwindcss.com**', lambda r: r.fulfill(body=tw_js, content_type='application/javascript'))
    lucide = (HERE / 'node_modules/lucide/dist/umd/lucide.min.js').read_text()
    qr = (HERE / 'node_modules/html5-qrcode/html5-qrcode.min.js').read_text()
    await ctx.route('https://unpkg.com/lucide**', lambda r: r.fulfill(body=lucide, content_type='application/javascript'))
    await ctx.route('https://unpkg.com/html5-qrcode**', lambda r: r.fulfill(body=qr, content_type='application/javascript'))
    await ctx.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    await ctx.route('https://fonts.gstatic.com/**', lambda r: r.fulfill(body='', status=204))
    await ctx.route('https://cdn.jsdelivr.net/**', lambda r: r.fulfill(body='', content_type='application/javascript'))

    async def to_gas(route):
        data = route.request.post_data or ''
        resp = await asyncio.to_thread(lambda: urllib.request.urlopen(
            urllib.request.Request('http://127.0.0.1:8790/exec', data=data.encode(), method='POST')).read())
        await route.fulfill(body=resp, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'})
    await ctx.route('https://script.google.com/**', to_gas)


async def shot(pg, name, target=None, clip=None):
    """Screenshot the page, an element or a clip box; hide the help bar itself."""
    await pg.add_style_tag(content='#ohelp-bar,#ohelp-float{display:none!important}')
    path = str(RAW / f'{name}.png')
    if target:
        await pg.locator(target).first.screenshot(path=path)
    else:
        await pg.screenshot(path=path, clip=clip)
    print('  shot', name)


async def mark(pg, selectors, first=1):
    """Red box and number on what to press."""
    await pg.evaluate("""([sels, first]) => sels.forEach((sel, i) => {
        const r = [...document.querySelectorAll(sel)].find(e => e.offsetParent !== null).getBoundingClientRect(), d = document.createElement('div');
        d.className = 'shot-mark'; d.style.cssText = `position:fixed;z-index:999;left:${r.left - 5}px;top:${r.top - 5}px;width:${r.width + 10}px;height:${r.height + 10}px;border:3px solid #dc2626;border-radius:8px;pointer-events:none`;
        d.innerHTML = `<b style="position:absolute;right:-13px;top:-13px;width:23px;height:23px;border-radius:50%;background:#dc2626;color:#fff;font:700 14px/23px sans-serif;text-align:center">${first + i}</b>`;
        document.body.appendChild(d); })""", [selectors, first])


async def unmark(pg): await pg.evaluate("document.querySelectorAll('.shot-mark').forEach(e => e.remove())")


async def around(pg, sel, pad=22):
    r = await pg.locator(sel).first.bounding_box()
    return {'x': r['x'] - pad, 'y': r['y'] - pad, 'width': r['width'] + 2 * pad, 'height': r['height'] + 2 * pad}


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

        # ---------------- Staging (index.html) ----------------
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
        await externals(ctx)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'{SITE}/index.html', wait_until='domcontentloaded')
        await pg.wait_for_selector('#access-code-input', timeout=10000)
        await pg.fill('#access-code-input', 'ont-e2e'); await pg.click('#access-code-box button[type=submit]')
        await pg.wait_for_timeout(5000)
        await shot(pg, 'staging-board')
        await pg.fill('#quick-order-input', 'SO-40210'); await pg.press('#quick-order-input', 'Enter'); await pg.wait_for_timeout(400)
        await pg.fill('#quick-pallet-count', '4'); await pg.wait_for_timeout(900)
        await shot(pg, 'staging-add', clip={'x': 0, 'y': 0, 'width': 1440, 'height': 330})
        await pg.fill('#quick-order-input', ''); await pg.fill('#quick-pallet-count', '')
        pid = await pg.evaluate("(appState.pallets.find(p => p.orderNumber === 'SO-40131') || {}).id")
        await pg.evaluate(f"openPalletDetailModal({json.dumps(pid)})"); await pg.wait_for_timeout(700)
        await shot(pg, 'staging-pallet')
        await pg.keyboard.press('Escape'); await pg.evaluate("document.querySelectorAll('[id$=-modal]').forEach(m => m.classList.add('hidden'))")
        await pg.click('#header-ship-today-btn'); await pg.wait_for_timeout(1500)
        await shot(pg, 'staging-shiptoday')
        print('  staging errors:', errs[:3])
        await ctx.close()

        # ---------------- Staging: small parcel (lanes by carrier, two carriers, PCL, part of an order), what to press circled ----------------
        def api(fn, *args): return req({'fn': fn, 'args': list(args), 'key': 'ont-e2e', 'warehouse': 'ONT'})
        req({'fn': 'upsertOrders', 'key': 'cs-e2e', 'warehouse': 'ONT', 'args': [[
            {'orderNumber': 'SPK-1230-01', 'customer': 'ETEKCITY', 'carrier': 'UPS', 'cartons': 18, 'orderType': 'Drop'},
            {'orderNumber': 'SPK-1230-02', 'customer': 'LEVOIT', 'carrier': 'UPS + FedEx', 'carrierSplit': 'UPS: 12; FedEx: 8', 'cartons': 20, 'orderType': 'Drop'},
            {'orderNumber': 'SPK-1230-09', 'customer': 'COSORI', 'carrier': 'UPS', 'cartons': 40, 'orderType': 'Drop'}]
            + [{'orderNumber': f'SPK-1230-0{n}', 'customer': c, 'carrier': 'FedEx', 'cartons': k, 'orderType': 'Drop'} for n, c, k in ((3, 'ETEKCITY', 9), (4, 'COSORI', 14), (5, 'VCDF', 6))], {'enteredBy': 'Amy'}]})
        for n, k in ((3, 9), (4, 14), (5, 6)):
            pcl = api('combineParcel', {'orderNumber': f'SPK-1230-0{n}', 'carrier': 'FedEx', 'cartons': k, 'by': 'Lee'})['pallet']['orderNumber']
        api('closeParcelPallet', pcl, 'Lee', 3)
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
        await externals(ctx)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'{SITE}/index.html', wait_until='domcontentloaded')
        await pg.fill('#access-code-input', 'ont-e2e'); await pg.click('#access-code-box button[type=submit]'); await pg.wait_for_timeout(4000)
        await pg.evaluate("new Promise(res => loadIntakeOrders({ force: true, onDone: res }))"); await pg.wait_for_timeout(500)
        # the parcel lanes: room for this example
        await pg.evaluate("""() => { const at = n => appState.columns.find(c => c.name === n);
            const ids = ['S60', 'S61', 'USPS', 'DHL'].map(at).filter(Boolean).map(c => c.id); appState.pallets = appState.pallets.filter(p => !ids.includes(p.columnId));
            if (!at('DHL')) appState.columns.push({ id: 'col-dhl', name: 'DHL', capacity: 6, smallParcel: true });
            saveState = () => {}; ['S60', 'S61'].forEach(n => { at(n).smallParcel = true; });
            ['UPS', 'FedEx'].forEach((c, k) => [1, 2, 3].forEach(i => appState.pallets.push({ id: `h${c}${i}`, slp: `SPK-0${k + 7}-0${i}`, orderNumber: `SPK-0${k + 7}`, columnId: at(k ? 'S61' : 'S60').id, carrier: c, createdAt: Date.now() - 36e5, history: [] })));
            renderBoard(); }""")
        await pg.add_style_tag(content='#ohelp-bar{display:none!important}'); await pg.wait_for_timeout(300)   # before marking: it moves the page
        async def top(): return (await pg.locator('form[onsubmit^="handleQuickScanSubmit"]').bounding_box())['y'] - 24
        async def order(n): await pg.fill('#quick-order-input', n); await pg.press('#quick-order-input', 'Enter'); await pg.wait_for_timeout(500)
        async def clear():
            await unmark(pg); await pg.evaluate("document.getElementById('toast-container')?.replaceChildren()")
        await clear(); await order('SPK-1230-01'); await pg.fill('#quick-pallet-count', '2')
        await pg.evaluate("(() => { const s = document.getElementById('quick-scan-location'); s.value = 'parcel:UPS'; s.size = 7; s.style.position = 'relative'; s.style.zIndex = 5; })()")
        await mark(pg, ['#quick-order-input', '#quick-scan-location', '#quick-pallet-count', 'form[onsubmit^="handleQuickScanSubmit"] button[type=submit]'])
        await shot(pg, 'staging-parcel-lane', clip={'x': 0, 'y': await top(), 'width': 900, 'height': 270})
        await pg.evaluate("document.getElementById('quick-scan-location').size = 0"); await clear()
        await order('SPK-1230-02'); await pg.fill('[data-cw-count="0"]', '2'); await pg.fill('[data-cw-count="1"]', '1')
        await mark(pg, ['[data-cw-count="0"]', '[data-cw-count="1"]', '[data-cw-go]'])
        await shot(pg, 'staging-two-carriers', clip=await around(pg, '#carrier-window > div'))
        await clear(); await pg.click('[data-cw-cancel]')
        await order('SPK-1230-04')
        await mark(pg, ['#quick-order-input', '#quick-pallet-count'])
        await shot(pg, 'staging-pcl', clip={'x': 0, 'y': await top(), 'width': 900, 'height': 190})
        await clear(); await pg.press('#quick-pallet-count', 'Enter'); await pg.wait_for_timeout(400)
        await mark(pg, ['#pcl-count-title', '[data-pcl-count-ok]'])
        await shot(pg, 'staging-pcl-count', clip=await around(pg, '#pcl-count-modal > div'))
        await clear(); await pg.click('[data-pcl-count-cancel]')
        await pg.fill('#quick-order-input', ''); await pg.fill('#quick-pallet-count', '')
        # Ship: all, or individual pallets
        await pg.evaluate("requestAddShipment({ orderNumber: 'SPK-1230-09', count: 3, columnId: appState.columns.find(c => c.name === 'S60').id, carrier: 'UPS' })"); await pg.wait_for_timeout(500)
        await pg.evaluate("confirmShipWholeOrder('SPK-1230-09', appState.pallets.filter(p => p.orderNumber === 'SPK-1230-09')[0].id)"); await pg.wait_for_timeout(300)
        await mark(pg, ['[data-ship-all]', '[data-ship-some]'])
        await shot(pg, '_ship1', clip=await around(pg, '#ship-choose-modal > div'))
        await clear(); await pg.click('[data-ship-some]'); await pg.wait_for_timeout(200)
        await mark(pg, ['[data-ship-pallet]', '[data-ship-go]'], first=3)
        await shot(pg, '_ship2', clip=await around(pg, '#ship-choose-modal > div'))
        await clear(); await pg.click('[data-ship-cancel]')
        a1, a2 = (Image.open(RAW / f'_ship{i}.png').convert('RGB') for i in (1, 2))
        both = Image.new('RGB', (a1.width + a2.width + 16, max(a1.height, a2.height)), 'white'); both.paste(a1, (0, 0)); both.paste(a2, (a1.width + 16, 0)); both.save(RAW / 'staging-ship-some.png')
        for i in (1, 2): (RAW / f'_ship{i}.png').unlink()
        await pg.evaluate("openLocationModal(appState.columns.find(c => c.name === 'S60').id)"); await pg.wait_for_timeout(300)
        await mark(pg, ['#location-small-parcel-chk', '#location-extra-input', '#location-modal button[type=submit]'])
        await shot(pg, 'staging-lane-extra', clip=await around(pg, '#location-modal > div'))
        print('  small parcel errors:', errs[:3])
        await ctx.close()

        # ---------------- Order Intake ----------------
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
        await externals(ctx)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'{SITE}/intake.html'); await pg.wait_for_timeout(800)
        await pg.fill('#signin-code', 'cs-e2e'); await pg.fill('#signin-name', 'Amy'); await pg.click('#signin-btn'); await pg.wait_for_timeout(3000)
        await shot(pg, 'intake-orders')
        await pg.click('#tabs button[data-view="form"]'); await pg.wait_for_timeout(500)
        await shot(pg, 'intake-new')
        await pg.click('#tabs button[data-view="import"]'); await pg.wait_for_timeout(500)
        await shot(pg, 'intake-import')
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(800)
        await shot(pg, 'intake-api')
        await pg.click('#tabs button[data-view="orders"]'); await pg.wait_for_timeout(500)
        await pg.click('#select-btn'); await pg.wait_for_timeout(300)
        await pg.locator('#orders-body input.sel-row').nth(0).check()
        await pg.locator('#orders-body input.sel-row').nth(1).check(); await pg.wait_for_timeout(300)
        await shot(pg, 'intake-select', clip={'x': 0, 'y': 0, 'width': 1440, 'height': 560})
        print('  intake errors:', errs[:3])
        await ctx.close()

        # ---------------- TV dashboard ----------------
        ctx = await b.new_context(viewport={'width': 1920, 'height': 1080})
        await externals(ctx)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'{SITE}/dashboard.html'); await pg.wait_for_timeout(800)
        await pg.fill('#signin-code', 'ont-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(3500)
        await shot(pg, 'dashboard-floor')
        await pg.locator('.door.active', has=pg.locator('.name', has_text='D7')).first.click(force=True, timeout=5000); await pg.wait_for_timeout(800)
        await shot(pg, 'dashboard-dock')
        print('  dashboard errors:', errs[:3])
        await ctx.close()

        # ---------------- Pick Planner + Picker Group Board (offline, sample orders) ----------------
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
        await externals(ctx)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'{SITE}/pick-planner.html'); await pg.wait_for_timeout(1500)
        if await pg.is_visible('#pc-signin [data-pc="later"]'):
            await pg.click('#pc-signin [data-pc="later"]'); await pg.wait_for_timeout(800)
        await shot(pg, 'planner-intake')
        await pg.click('#runBtn'); await pg.wait_for_timeout(1500)
        await pg.click('[role=tab][data-view="dash"]'); await pg.wait_for_timeout(1000)
        await shot(pg, 'planner-plan')
        await pg.click('[role=tab][data-view="scan"]'); await pg.wait_for_timeout(800)
        await shot(pg, 'planner-scan')
        print('  planner errors:', errs[:3])
        bp = await ctx.new_page(); errs = []; bp.on('pageerror', lambda e: errs.append(str(e)))
        await bp.goto(f'{SITE}/pick-board.html'); await bp.wait_for_timeout(1500)
        if await bp.is_visible('#pc-signin [data-pc="later"]'):
            await bp.click('#pc-signin [data-pc="later"]'); await bp.wait_for_timeout(800)
        await shot(bp, 'board-overview')
        print('  board errors:', errs[:3])
        await ctx.close()
        await b.close()

    # Smaller JPEGs for the page (max 1400 px wide)
    for f in sorted(RAW.glob('*.png')):
        im = Image.open(f).convert('RGB')
        if im.width > 1400:
            im = im.resize((1400, round(im.height * 1400 / im.width)), Image.LANCZOS)
        im.save(DEST / (f.stem + '.jpg'), quality=80)
        print('  ->', f.stem + '.jpg', (DEST / (f.stem + '.jpg')).stat().st_size // 1024, 'KB')

try:
    asyncio.run(main())
finally:
    gas.terminate()
