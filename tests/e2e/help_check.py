"""Checks the Tutorial on every page: the button at the top right, a list of guides, every step has its picture,
Back / Next / arrow keys / Esc, Chinese and English (remembered), and nothing typed reaches the page behind it."""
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

PAGES = [('index.html', 'staging', 'ont'), ('intake.html', 'intake', 'cs'), ('pick-planner.html', 'planner', None),
         ('pick-board.html', 'board', None), ('dashboard.html', 'dashboard', 'dash')]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for file, page, signin in PAGES:
            ctx = await b.new_context(locale='en-US', viewport={'width': 1440 if page != 'dashboard' else 1920, 'height': 900 if page != 'dashboard' else 1080})
            await externals(ctx)
            pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
            missing = []; pg.on('response', lambda r: missing.append(r.url) if '/help/' in r.url and r.status >= 400 else None)
            await pg.goto(f'{SITE}/{file}', wait_until='domcontentloaded'); await pg.wait_for_timeout(1500)
            if signin == 'ont':
                await pg.fill('#access-code-input', 'ont-e2e'); await pg.click('#access-code-box button[type=submit]'); await pg.wait_for_timeout(3000)
            elif signin == 'cs':
                await pg.fill('#signin-code', 'cs-e2e'); await pg.fill('#signin-name', 'Amy'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            elif signin == 'dash':
                await pg.fill('#signin-code', 'ont-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            elif await pg.is_visible('#pc-signin [data-pc="later"]'):
                await pg.click('#pc-signin [data-pc="later"]'); await pg.wait_for_timeout(800)
            r = await pg.evaluate("(() => { const e = document.getElementById('tut-btn'), r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return [r.top, r.right, innerWidth, t === e]; })()")
            record(f'{page}: Tutorial button in the header, not covered', r[0] >= 0 and r[0] < 110 and r[3], r)
            await pg.screenshot(path=str(HERE / 'out' / f'tut_header_{page}.png'), clip={'x': 0, 'y': 0, 'width': pg.viewport_size['width'], 'height': 160})
            await pg.click('#tut-btn', force=page == 'dashboard'); await pg.wait_for_timeout(300)
            n = await pg.locator('[data-tut-guide]').count()
            record(f'{page}: lists its guides', n >= 1, n)
            await pg.screenshot(path=str(HERE / 'out' / f'tut_list_{page}.png'))
            bad = []
            for g in range(n):
                await pg.locator('[data-tut-guide]').nth(g).click()
                steps = await pg.locator('.tut-dots i').count()
                for k in range(steps):
                    w = await pg.evaluate("new Promise(r => { const i = document.querySelector('.tut-pic'); if (i.complete) r(i.naturalWidth); else { i.onload = () => r(i.naturalWidth); i.onerror = () => r(0); } })")
                    fits = await pg.evaluate("(() => { const a = document.querySelector('.tut-pic').getBoundingClientRect(), f = document.querySelector('.tut-f').getBoundingClientRect(); return a.bottom <= f.top + 1 && f.bottom <= innerHeight; })()")
                    if not w or not fits or (await pg.text_content('.tut-say b')) != str(k + 1): bad.append([g, k, w, fits])
                    if g == 0 and k == 1: await pg.screenshot(path=str(HERE / 'out' / f'tut_step_{page}.png'))
                    await pg.click('[data-tut-go="1"]')
                if not await pg.is_visible('.tut-list'): bad.append([g, 'not back at the list'])
            record(f'{page}: every step shows its picture and fits the screen; Done goes back to the list', not bad and not missing, [bad, missing])
            await pg.locator('[data-tut-guide]').first.click(); await pg.keyboard.press('ArrowRight'); two = await pg.text_content('.tut-say b'); await pg.keyboard.press('ArrowLeft')
            record(f'{page}: arrow keys go forward and back', two == '2' and await pg.text_content('.tut-say b') == '1')
            await pg.click('[data-tut-lang]'); zh = await pg.text_content('.tut-say')
            record(f'{page}: switches to Chinese', any('\u4e00' <= c <= '\u9fff' for c in zh) and '教程' in await pg.text_content('#tut-btn'), zh)
            before = await pg.evaluate("[...document.querySelectorAll('input')].map(i => i.value).join('|')")
            await pg.keyboard.type('SPK123'); await pg.wait_for_timeout(100)
            record(f'{page}: typing does not reach the page behind', before == await pg.evaluate("[...document.querySelectorAll('input')].map(i => i.value).join('|')"))
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
            record(f'{page}: Esc closes it', not await pg.is_visible('.tut'))
            await pg.reload(wait_until='domcontentloaded'); await pg.wait_for_timeout(1200)
            record(f'{page}: the language is remembered', '教程' in await pg.text_content('#tut-btn'))
            record(f'{page}: no page errors', not errs, errs[:3])
            await ctx.close()
        await b.close()
    print(f'{sum(results)}/{len(results)} checks passed')

try:
    asyncio.run(main())
finally:
    gas.terminate()
sys.exit(0 if all(results) else 1)
