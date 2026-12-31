"""Checks the "How to use this page" help on every page: collapsed bar (a "?" button on the TV dashboard),
opens with numbered steps, every screenshot loads, a screenshot enlarges and Esc closes it, and the open
state is remembered. Screenshots of the open help go to out/help_open_<page>.png."""
import asyncio, sys
from pathlib import Path
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
src = (HERE / 'dashboard_check.py').read_text()
exec(src[:src.index('async def main():')], globals())          # seed the board, start the servers
shots = (HERE / 'help_shots.py').read_text()
exec(shots[shots.index('async def externals'):shots.index('async def shot')], globals())
SITE = 'http://127.0.0.1:8769'
results = []
def record(name, ok, info=''):
    results.append(ok); print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  {info}'))

PAGES = [('index.html', 'staging', 12, 'ont'), ('intake.html', 'intake', 7, 'cs'), ('pick-planner.html', 'planner', 6, None),
         ('pick-board.html', 'board', 3, None), ('dashboard.html', 'dashboard', 4, 'dash')]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for file, page, n, signin in PAGES:
            ctx = await b.new_context(viewport={'width': 1440 if page != 'dashboard' else 1920, 'height': 900 if page != 'dashboard' else 1080})
            await externals(ctx)
            pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(f'{SITE}/{file}', wait_until='domcontentloaded'); await pg.wait_for_timeout(1500)
            if signin == 'ont':
                await pg.fill('#access-code-input', 'ont-e2e'); await pg.click('#access-code-box button[type=submit]'); await pg.wait_for_timeout(3000)
            elif signin == 'cs':
                await pg.fill('#signin-code', 'cs-e2e'); await pg.fill('#signin-name', 'Amy'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            elif signin == 'dash':
                await pg.fill('#signin-code', 'ont-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            elif await pg.is_visible('#pc-signin [data-pc="later"]'):
                await pg.click('#pc-signin [data-pc="later"]'); await pg.wait_for_timeout(800)
            if page == 'dashboard':
                ok = await pg.is_visible('#ohelp-inline') and not await pg.is_visible('#ohelp-bar') and await pg.evaluate("document.getElementById('fx-btn').nextElementSibling.id === 'ohelp-inline'")
                floor_top = await pg.evaluate("document.querySelector('header').getBoundingClientRect().top")
                record('dashboard: a "? Help" button next to 3D, no bar (layout unchanged)', ok and floor_top <= 1, floor_top)
                await pg.click('#ohelp-inline', force=True); await pg.wait_for_timeout(600)
                root = '.ohelp-modal'
            else:
                top = await pg.evaluate("document.getElementById('ohelp-bar') && document.getElementById('ohelp-bar').getBoundingClientRect().top")
                collapsed = await pg.is_visible('#ohelp-toggle') and not await pg.is_visible('#ohelp-panel')
                record(f'{page}: help bar at the very top, collapsed', top == 0 and collapsed, (top, collapsed))
                await pg.click('#ohelp-toggle'); await pg.wait_for_timeout(600)
                root = '#ohelp-panel'
            steps = await pg.locator(f'{root} .ohelp-steps li').count()
            imgs = await pg.evaluate(f"""Promise.all([...document.querySelectorAll('{root} .ohelp-shot img')].map(i => i.complete && i.naturalWidth ? i.naturalWidth
                : new Promise(r => {{ i.loading = 'eager'; i.onload = () => r(i.naturalWidth); i.onerror = () => r(0); }})))""")
            record(f'{page}: opens with {n} numbered steps, every screenshot loads', steps == n and len(imgs) >= 1 and all(w > 0 for w in imgs), (steps, imgs))
            await pg.screenshot(path=str(HERE / 'out' / f'help_open_{page}.png'))
            await pg.locator(f'{root} .ohelp-shot').first.click(); await pg.wait_for_timeout(500)
            big = await pg.is_visible('.ohelp-big')
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
            still = await pg.is_visible(root)
            record(f'{page}: a screenshot enlarges; Esc closes it and leaves the help open', big and not await pg.is_visible('.ohelp-big') and still)
            if page != 'dashboard':
                await pg.reload(wait_until='domcontentloaded'); await pg.wait_for_timeout(1500)
                if await pg.is_visible('#pc-signin [data-pc="later"]'): await pg.click('#pc-signin [data-pc="later"]')
                record(f'{page}: stays open after reload (remembered on this device)', await pg.is_visible('#ohelp-panel'))
                await pg.click('#ohelp-toggle'); await pg.wait_for_timeout(300)
                record(f'{page}: closes again', not await pg.is_visible('#ohelp-panel'))
            else:
                await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
                record('dashboard: Esc closes the help', not await pg.is_visible('.ohelp-modal'))
            record(f'{page}: no page errors', not errs, errs[:3])
            await ctx.close()
        await b.close()
    print(f'{sum(results)}/{len(results)} checks passed')

try:
    asyncio.run(main())
finally:
    gas.terminate()
sys.exit(0 if all(results) else 1)
