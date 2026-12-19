#!/usr/bin/env python3
"""
Build the Orderflow preview: copies of the plugin pages wired to the WMS Orderflow API (preview/wms-bridge.js)
instead of Google Apps Script. Only pages that are already wired are copied, so no page in the preview can
reach the live Sheets. The build stops if any Apps Script address is left in what it writes.

  python3 preview/build.py OUT_DIR
"""
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'preview', 'dist')

WIRED = ['intake.html']                 # pages wired to the WMS so far
ASSETS = ['help.js', 'help']            # shared files those pages load
BANNER_CSS = """
<style id="orderflow-preview-style">
  #orderflow-preview-bar{position:sticky;top:0;z-index:9999;background:repeating-linear-gradient(135deg,#b91c1c 0 14px,#991b1b 14px 28px);
    color:#fff;font:700 13px/1.2 Inter,system-ui,sans-serif;text-align:center;padding:6px 10px;letter-spacing:.04em}
  #orderflow-preview-bar span{font-weight:500;opacity:.9;margin-left:8px}
</style>"""
BANNER = ('<div id="orderflow-preview-bar">TEST · 测试版 — WMS PREVIEW'
          '<span>Data comes from the test WMS. Nothing here changes the live boards or Google Sheets.</span></div>')

CLOUD_RE = re.compile(r"async function cloud\(fn, args = \[\], \{ key = null, warehouse = null, timeout = CLOUD_TIMEOUT_MS \} = \{\}\) \{")
CLOUD_NEW = """async function cloud(fn, args = [], { key = null, warehouse = null } = {}) {
        // Orderflow preview: every backend call goes to the test WMS (preview/wms-bridge.js), never to Apps Script
        const r = await window.WMS_BRIDGE.call(fn, args, { key: key == null ? currentKey() : key, warehouse: warehouse || WH, user: userName });
        if (r && r.unauthorized && key == null && !r.forbidden) showSignIn('That key no longer works. Please sign in again.');
        return r || { ok: false, error: 'No answer' };
    }
    async function cloudSheetsNotUsedInPreview(fn, args = [], { key = null, warehouse = null, timeout = CLOUD_TIMEOUT_MS } = {}) {"""


def patch_page(name: str, html: str) -> str:
    html, n = re.subn(r"const CLOUD_API_URL = '[^']*';", "const CLOUD_API_URL = ''; // preview: no Apps Script", html)
    if n != 1:
        raise SystemExit(f'{name}: CLOUD_API_URL not found exactly once ({n})')
    html, n = CLOUD_RE.subn(CLOUD_NEW, html)
    if n != 1:
        raise SystemExit(f'{name}: cloud() not found exactly once ({n})')
    html = html.replace('</head>', BANNER_CSS + '\n<script src="preview/wms-bridge.js"></script>\n</head>', 1)
    html, n = re.subn(r'<body([^>]*)>', lambda m: f'<body{m.group(1)}>\n{BANNER}', html, count=1)
    if n != 1:
        raise SystemExit(f'{name}: <body> not found')
    html = re.sub(r'<title>([^<]*)</title>', r'<title>TEST · \1</title>', html, count=1)
    html = html.replace("document.title = `Order Intake — ", "document.title = `TEST · Order Intake — ")
    # sign-in: signed in to the test WMS in this browser = signed in here; else an Orderflow key of the test WMS
    html, n = re.subn(r"function currentKey\(\) \{", "function currentKey() {\n        if (!store.get(intakeCodeKey(WH)) && window.WMS_BRIDGE && window.WMS_BRIDGE.hasWmsSession()) return window.WMS_BRIDGE.SESSION;", html, count=1)
    if n != 1:
        raise SystemExit(f'{name}: currentKey() not found')
    html = html.replace('Enter the access code.', 'Sign in to the test WMS in this browser first, or enter an Orderflow key.')
    # the sign-in box: with a WMS sign-in only the name is asked; without one, say where to sign in
    html, n = re.subn(r"(function showSignIn\(message = ''\) \{\n)", r"\1" + SIGNIN_JS, html, count=1)
    if n != 1:
        raise SystemExit(f'{name}: showSignIn() not found')
    # with a WMS sign-in the page follows the warehouse chosen in the test WMS (also after switching it there)
    boot = "    applyWarehouseLabel();\n    if (currentKey()) { loadOrders(); loadApiStatus(); wmsLoad(); }\n    if (!currentKey() || !userName) showSignIn();\n"
    if html.count(boot) != 1:
        raise SystemExit(f'{name}: start-up code not found')
    html = html.replace(boot, "    (async () => {\n        await followWmsWarehouse();\n" + boot.replace('    ', '        ', 3) + "    })();\n" + FOLLOW_JS)
    return html


FOLLOW_JS = """    /** preview: signed in through the test WMS = use the warehouse chosen there */
    async function followWmsWarehouse() {
        if (!window.WMS_BRIDGE || currentKey() !== window.WMS_BRIDGE.SESSION) return false;
        const r = await cloud('resolveWarehouse', [], { key: window.WMS_BRIDGE.SESSION });
        if (!r.ok) return false;
        if (!r.warehouse) { toast(`The test WMS is set to ${r.wmsWarehouse}. Order Intake covers ONT and Chino: showing ${WAREHOUSES[WH].name}.`, true); return false; }
        if (r.warehouse === WH) return false;
        WH = r.warehouse;
        store.set(INTAKE_WH_KEY, WH);
        return true;
    }
    // switched the warehouse in the test WMS (another tab), then came back here: follow it
    document.addEventListener('visibilitychange', async () => {
        if (document.hidden) return;
        if (await followWmsWarehouse()) {
            const u = new URL(location.href); u.searchParams.delete('wh'); location.replace(u.toString());
        }
    });
"""


SIGNIN_JS = """        {   // preview: the test WMS sign-in replaces the access code
            const viaWms = currentKey() === (window.WMS_BRIDGE && window.WMS_BRIDGE.SESSION);
            $('signin-code').closest('.field').style.display = viaWms ? 'none' : '';
            $('signin').querySelector('.mb p').innerHTML = viaWms
                ? 'You are signed in to the test WMS in this browser. Enter your name.'
                : 'Sign in to the <a href="/" target="_blank">test WMS</a> in this browser first, then reload this page. '
                  + 'No access code is needed then. (The live access codes do not work here.)';
        }
        if (currentKey() !== (window.WMS_BRIDGE && window.WMS_BRIDGE.SESSION) && localStorage.getItem('ACCESS-TOKEN'))
            message = 'Your test WMS sign-in was not accepted. Sign out of the test WMS, sign in again, then reload this page.';
"""


def main():
    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, 'preview'))
    for page in WIRED:
        with open(os.path.join(ROOT, page), encoding='utf-8') as f:
            html = patch_page(page, f.read())
        with open(os.path.join(OUT, page), 'w', encoding='utf-8') as f:
            f.write(html)
    for a in ASSETS:
        src = os.path.join(ROOT, a)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(OUT, a))
        elif os.path.exists(src):
            shutil.copy2(src, os.path.join(OUT, a))
    shutil.copy2(os.path.join(ROOT, 'preview', 'wms-bridge.js'), os.path.join(OUT, 'preview', 'wms-bridge.js'))
    with open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8') as f:
        f.write('<!doctype html><meta charset="utf-8"><title>Orderflow preview</title>'
                '<meta http-equiv="refresh" content="0; url=intake.html"><a href="intake.html">Order Intake (preview)</a>')

    # safety: nothing written may point at Apps Script / the live Sheets
    for dirpath, _, files in os.walk(OUT):
        for fn in files:
            if fn.endswith(('.html', '.js')):
                with open(os.path.join(dirpath, fn), encoding='utf-8', errors='ignore') as f:
                    if 'script.google.com' in f.read():
                        raise SystemExit(f'STOP: {fn} still has an Apps Script address')
    print('preview built:', ', '.join(WIRED), '->', OUT)


if __name__ == '__main__':
    main()
