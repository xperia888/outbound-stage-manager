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
