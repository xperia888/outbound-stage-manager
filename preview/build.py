#!/usr/bin/env python3
"""
Build the Orderflow preview: copies of the plugin pages wired to the WMS Orderflow API (preview/wms-bridge.js)
instead of Google Apps Script. Only pages that are already wired are copied, so no page in the preview can
reach the live Sheets. The build stops if any Apps Script address is left in what it writes.

  python3 preview/build.py OUT_DIR
  python3 preview/build.py --check    # only check that the bridge handles every backend call of the plugin
"""
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != '--check' else os.path.join(ROOT, 'preview', 'dist')

WIRED = ['intake.html', 'pick-planner.html', 'pick-board.html', 'staging.html', 'dashboard.html']   # pages wired to the WMS so far
SOURCE = {'staging.html': 'index.html'}   # the staging board is index.html in the plugin; index.html here is the menu
PICK_JS = ['pick-cloud.js']             # the Pick Planner / board connection, patched like the pages
ASSETS = ['help.js', 'help', 'pick-rules.js', 'pick-dash.js', 'pick-theme.css', 'vendor']   # shared files, copied as they are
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
    html = outbound_control(name, html)
    return html


# Order Intake becomes Outbound Control: orders come from the WMS, so entry, WMS import / shipped check, paper
# tracking and the Apps Script connector go; the list opens on what needs attention.
CONTROL_CSS = """
<style id="orderflow-preview-control">
  #tabs [data-view="form"], #tabs [data-view="import"], #tabs [data-view="paper"], #tabs [data-view="api"],
  #wms-shipped-btn, #select-btn, #new-btn { display: none !important; }
  .tile.exceptions { border-top-color: var(--bad); }
  .tile.exceptions.has .n { color: var(--bad); }
</style>"""
NEEDS_ATTENTION_JS = """
    /** Outbound Control: open orders someone has to act on — no carrier, no pickup date, released 4+ hours ago and
     *  still not on the floor, or the pickup date has passed and it hasn't shipped. */
    const NEEDS_FLOOR_HOURS = 4;
    const todayIso = () => new Date().toLocaleDateString('en-CA');
    const waitingTooLong = o => floorState(o).key === 'waiting' && Date.parse(o.releasedAt) < Date.now() - NEEDS_FLOOR_HOURS * 3600000;
    const pastPickup = o => !!o.shipDate && String(o.shipDate).slice(0, 10) < todayIso() && ['waiting', 'partial', 'staged', 'dock'].includes(floorState(o).key);
    const needsAttention = o => missingCarrier(o) || missingShipDate(o) || waitingTooLong(o) || pastPickup(o);
"""


def must(name: str, html: str, old: str, new: str) -> str:
    if html.count(old) != 1:
        raise SystemExit(f'{name}: expected once: {old[:60]!r} ({html.count(old)})')
    return html.replace(old, new)


def outbound_control(name: str, html: str) -> str:
    html = html.replace('</head>', CONTROL_CSS + '\n</head>', 1)
    html = must(name, html, '<h1>Order Intake</h1>', '<h1>Outbound Control</h1>')
    html = html.replace("document.title = `TEST · Order Intake — ", "document.title = `TEST · Outbound Control — ")
    html = re.sub(r'<title>TEST · [^<]*</title>', '<title>TEST · Outbound Control</title>', html, count=1)
    html = must(name, html, '<option value="open">Open (not shipped)</option>',
                '<option value="exceptions" selected>Needs attention</option>\n                        <option value="open">Open (not shipped)</option>')
    html = must(name, html, "        open: ['waiting', 'partial', 'staged', 'dock'],\n",
                "        exceptions: ['waiting', 'partial', 'staged', 'dock'],   // Outbound Control: needs attention\n        open: ['waiting', 'partial', 'staged', 'dock'],\n")
    html = must(name, html, "    const missingShipDate = o => ", NEEDS_ATTENTION_JS + "    const missingShipDate = o => ")
    html = must(name, html, "(sel !== 'nocarrier' || missingCarrier(o))", "(sel !== 'exceptions' || needsAttention(o)) && (sel !== 'nocarrier' || missingCarrier(o))")
    html = must(name, html, "nocarrier: 0, noship: 0 };", "nocarrier: 0, noship: 0, exceptions: 0 };")
    html = must(name, html, "            if (missingCarrier(o)) counts.nocarrier++;\n", "            if (needsAttention(o)) counts.exceptions++;\n            if (missingCarrier(o)) counts.nocarrier++;\n")
    html = must(name, html, "$('tiles').innerHTML = tile('today', counts.today, 'Released today')",
                "$('tiles').innerHTML = tile('exceptions', counts.exceptions, 'Needs attention', counts.exceptions ? ' has' : '') + tile('today', counts.today, 'Released today')")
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


def banner(name: str, html: str) -> str:
    html = html.replace('</head>', BANNER_CSS + '\n<script src="preview/wms-bridge.js"></script>\n</head>', 1)
    html, n = re.subn(r'<body([^>]*)>', lambda m: f'<body{m.group(1)}>\n{BANNER}', html, count=1)
    if n != 1:
        raise SystemExit(f'{name}: <body> not found')
    return re.sub(r'<title>([^<]*)</title>', r'<title>TEST · \1</title>', html, count=1)


# Pick Planner: no Scan Station (the PDA starts picking) and no CSV load (orders come from the WMS)
PLANNER_CSS = """
<style id="orderflow-preview-planner">
  nav.tabs [data-view="scan"], nav.tabs [data-view="data"], [data-goto="scan"] { display: none !important; }
</style>"""


def patch_pick_page(name: str, html: str) -> str:
    html = banner(name, html)
    if name == 'pick-planner.html':
        html = html.replace('</head>', PLANNER_CSS + '\n</head>', 1)
        html = html.replace('Leads assign each picklist to a driver at the Scan Station; drivers and packers scan there too.',
                            'Leads assign pickers with Assign to; the PDA starts picking when the pick list is scanned.')
    if name == 'pick-board.html':
        for a, b in [('Picking / Picked / Packed come from the Scan Station in the Pick Planner.', 'Picking / Picked / Packed come from the PDA in the WMS.'),
                     ('Drivers show up here once the Scan Station assigns them a list.', 'Drivers show up here once they start a list on the PDA.'),
                     ('<b>Status comes from the Scan Station.</b> Assign, Finish picking and Packing scans in the Pick Planner show here',
                      '<b>Status comes from the PDA in the WMS.</b> Starting a pick list, finishing it and packing on the PDA show here')]:
            html = must(name, html, a, b)
    return html


PICK_CALL = """  async function call(fn, args, opts) {
    // Orderflow preview: every backend call goes to the test WMS (preview/wms-bridge.js), never to Apps Script
    opts = opts || {};
    const r = await root.WMS_BRIDGE.call(fn, args || [], { key: opts.key == null ? key() : opts.key, warehouse: warehouse(), user: userName() });
    return r || { ok: false, error: 'No answer' };
  }
  async function callSheetsNotUsedInPreview(fn, args, opts) {"""

PICK_SIGNIN = """    {   // preview: signed in to the test WMS in this browser = no access code
      const viaWms = key() === root.WMS_BRIDGE.SESSION;
      box.querySelector('input[name="code"]').closest('label').style.display = viaWms ? 'none' : '';
      box.querySelector('form p').innerHTML = viaWms ? 'You are signed in to the test WMS in this browser. Enter your name.'
        : 'Sign in to the <a href="/" target="_blank">test WMS</a> in this browser first, then reload this page. (The live access codes do not work here.)';
    }
"""

PICK_FOLLOW = """  // preview: follow the warehouse chosen in the test WMS (on opening, and when coming back after switching it there)
  async function followWmsWarehouse() {
    if (!root.WMS_BRIDGE || key() !== root.WMS_BRIDGE.SESSION) return;
    const r = await call('resolveWarehouse', [], { key: root.WMS_BRIDGE.SESSION });
    if (r.ok && r.warehouse && r.warehouse !== warehouse()) {
      ls.set(WH_KEY, r.warehouse);
      const u = new URL(root.location.href); u.searchParams.delete('wh'); root.location.replace(u.toString());
    }
  }
  followWmsWarehouse();
  root.document.addEventListener('visibilitychange', () => { if (!root.document.hidden) followWmsWarehouse(); });
"""


def patch_pick_cloud(name: str, js: str) -> str:
    js, n = re.subn(r"const CLOUD_API_URL = '[^']*';", "const CLOUD_API_URL = ''; // preview: no Apps Script", js)
    if n != 1:
        raise SystemExit(f'{name}: CLOUD_API_URL not found')
    js, n = re.subn(r"  async function call\(fn, args, opts\) \{\n", PICK_CALL + "\n", js, count=1)
    if n != 1:
        raise SystemExit(f'{name}: call() not found')
    js, n = re.subn(r"  function key\(\) \{\n    const wh = warehouse\(\);\n",
                    "  function key() {\n    const wh = warehouse();\n    if (!ls.get(intakeCodeKey(wh)) && !ls.get(floorCodeKey(wh)) && root.WMS_BRIDGE && root.WMS_BRIDGE.hasWmsSession()) return root.WMS_BRIDGE.SESSION;\n", js, count=1)
    if n != 1:
        raise SystemExit(f'{name}: key() not found')
    js, n = re.subn(r"(    doc\.body\.appendChild\(box\);\n)", lambda m: m.group(1) + PICK_SIGNIN, js, count=1)
    if n != 1:
        raise SystemExit(f'{name}: sign-in box not found')
    js, n = re.subn(r"(  root\.PickCloud = )", lambda m: PICK_FOLLOW + m.group(1), js, count=1)
    if n != 1:
        raise SystemExit(f'{name}: PickCloud export not found')
    return js


INDEX = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TEST · Orderflow preview</title>""" + BANNER_CSS + """
<style>body{margin:0;font:15px/1.4 Inter,system-ui,sans-serif;background:#0f172a;color:#e2e8f0}
main{max-width:640px;margin:40px auto;padding:0 16px}h1{font-size:22px}p{color:#94a3b8}
a.card{display:block;padding:16px 18px;margin:12px 0;border:1px solid #334155;border-radius:12px;color:#e2e8f0;text-decoration:none;background:#1e293b}
a.card:hover{border-color:#38bdf8}a.card b{display:block;font-size:17px;margin-bottom:4px}a.card span{color:#94a3b8;font-size:13px}</style></head>
<body>""" + BANNER + """
<main><h1>Orderflow preview</h1>
<p>Sign in to the <a href="/" style="color:#38bdf8">test WMS</a> in this browser first. These pages follow the warehouse chosen there.</p>
<a class="card" href="intake.html"><b>Outbound Control (Order Intake)</b><span>Orders, floor progress, exceptions, reports</span></a>
<a class="card" href="pick-planner.html"><b>Pick Planner</b><span>Plan the day and assign pickers; the PDA shows each picker's lists</span></a>
<a class="card" href="pick-board.html"><b>Picker Group Board</b><span>TV board of the plan, with status from the PDA</span></a>
<a class="card" href="staging.html"><b>Outbound Staging</b><span>Lanes and pallets from the WMS; moving an SLP moves it in the WMS</span></a>
<a class="card" href="dashboard.html"><b>Staging TV dashboard</b><span>Floor and dock overview for a TV</span></a>
<a class="card" href="roster.html"><b>Picker List</b><span>Names and badge codes the PDA asks for at login; merge temporary names; print badges</span></a>
</main></body></html>"""


BOARD_FETCH_RE = re.compile(r"fetch\(CLOUD_API_URL, \{\s*method: 'POST',\s*headers: \{ 'Content-Type': 'text/plain;charset=utf-8' \},\s*body: JSON\.stringify\(request\),\s*signal: abortCtl \? abortCtl\.signal : undefined\s*\}\)\s*\.then\(r => r\.json\(\)\)")
BOARD_CALL = "Promise.resolve(window.WMS_BRIDGE.call(request.fn, request.args || [], { key: request.key, warehouse: request.warehouse, user: '' }))   // preview: the test WMS"
TV_CLOUD_OLD = """    async function cloud(fn, key, warehouse, args = []) {
        const res = await fetch(CLOUD_API_URL, {"""
TV_CLOUD_NEW = """    async function cloud(fn, key, warehouse, args = []) {
        return window.WMS_BRIDGE.call(fn, args, { key, warehouse, user: '' });   // preview: the test WMS, never Apps Script
    }
    async function cloudSheetsNotUsedInPreview(fn, key, warehouse, args = []) {
        const res = await fetch(CLOUD_API_URL, {"""
TV_KEY = "(store.get(codeKey(WH)) || (window.WMS_BRIDGE && window.WMS_BRIDGE.hasWmsSession() ? window.WMS_BRIDGE.SESSION : ''))"


def patch_staging_page(name: str, html: str) -> str:
    """Outbound Staging board (staging.html) and TV dashboard: board state from WMS lanes and pallets; moves are WMS moves."""
    html = banner(name, html)
    # follow the WMS warehouse before the page picks its own
    html = html.replace('<script src="preview/wms-bridge.js"></script>', '<script src="preview/follow-wh.js"></script>\n<script src="preview/wms-bridge.js"></script>', 1)
    html, n = re.subn(r"const CLOUD_API_URL = '[^']*';", "const CLOUD_API_URL = 'wms-preview'; // preview: the test WMS (preview/wms-bridge.js), no Apps Script", html)
    if n != 1:
        raise SystemExit(f'{name}: CLOUD_API_URL not found ({n})')
    if name == 'staging.html':
        html, n = BOARD_FETCH_RE.subn(BOARD_CALL, html)
        if n != 1:
            raise SystemExit(f'{name}: callCloud fetch not found ({n})')
        html = must(name, html, "            if (WAREHOUSES[WAREHOUSE_ID].noCode) return 'test-mode';\n            const code = safeStorageGet(ACCESS_CODE_KEY) || '';\n",
                    "            if (WAREHOUSES[WAREHOUSE_ID].noCode) return 'test-mode';\n"
                    "            if (!safeStorageGet(ACCESS_CODE_KEY) && window.WMS_BRIDGE && window.WMS_BRIDGE.hasWmsSession()) return window.WMS_BRIDGE.SESSION;   // preview\n"
                    "            const code = safeStorageGet(ACCESS_CODE_KEY) || '';\n")
        html = must(name, html, "Your code opens your warehouse's staging board (ONUS-ONT or ONUS-CHINO). Needed once on this device.",
                    "Sign in to the <a class=\"underline\" href=\"/\" target=\"_blank\">test WMS</a> in this browser, then reload: no code needed. Or enter an Orderflow key of the test WMS. (The live access codes do not work here.)")
        html = html.replace("new URL('dashboard.html', location.href).href", "new URL('dashboard.html', location.href).href", 1)
        html = html.replace("Couldn't reach Google Sheets", "Couldn't reach the test WMS").replace("No answer from Google Sheets", "No answer from the test WMS")
    else:
        html = must(name, html, TV_CLOUD_OLD, TV_CLOUD_NEW)
        n = html.count("store.get(codeKey(WH))")
        if n < 1:
            raise SystemExit(f'{name}: access code reads not found')
        html = html.replace("WAREHOUSES[WH].noCode ? 'test-mode' : store.get(codeKey(WH))", "WAREHOUSES[WH].noCode ? 'test-mode' : " + TV_KEY)
    return html


def backend_calls_in_plugin() -> dict:
    """Every backend function the plugin can ask for: the Apps Script dispatcher (Code.gs) and the calls in the pages."""
    found = {}
    with open(os.path.join(ROOT, 'Code.gs'), encoding='utf-8') as f:
        gs = f.read()
    start = gs.find('switch (req.fn)')
    if start < 0:
        raise SystemExit('STOP: Code.gs has no "switch (req.fn)" dispatcher any more; update backend_calls_in_plugin() in preview/build.py')
    for fn in re.findall(r"case '([A-Za-z_]\w*)'", gs[start:gs.find('default:', start)]):
        found.setdefault(fn, set()).add('Code.gs')
    pages = sorted(n for n in os.listdir(ROOT) if n.endswith(('.html', '.js')))
    for name in pages:
        with open(os.path.join(ROOT, name), encoding='utf-8', errors='ignore') as f:
            for fn in re.findall(r"\b(?:cloud|call|callCloud)\(\s*['\"]([A-Za-z_]\w*)['\"]", f.read()):
                found.setdefault(fn, set()).add(name)
    return found


def check_bridge() -> None:
    """Stop when the plugin can call a backend function that preview/wms-bridge.js does not handle.
    Each one needs a case in the bridge: wired to a WMS API, or answered with notHere(...) on purpose."""
    with open(os.path.join(ROOT, 'preview', 'wms-bridge.js'), encoding='utf-8') as f:
        handled = set(re.findall(r"case '([A-Za-z_]\w*)'", f.read()))
    missing = {fn: where for fn, where in backend_calls_in_plugin().items() if fn not in handled}
    if missing:
        lines = '\n'.join(f'  - {fn}  (used in {", ".join(sorted(where))})' for fn, where in sorted(missing.items()))
        raise SystemExit('STOP: the plugin calls backend functions the WMS preview does not handle yet:\n' + lines +
                         '\nAdd a case for each in preview/wms-bridge.js: wire it to /api/orderflow/... (with the WMS endpoint), '
                         "or answer notHere('...') if the preview does not do it.")


def main():
    check_bridge()
    if len(sys.argv) > 1 and sys.argv[1] == '--check':
        print('bridge check passed')
        return
    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, 'preview'))
    for page in WIRED:
        with open(os.path.join(ROOT, SOURCE.get(page, page)), encoding='utf-8') as f:
            src = f.read()
        if page == 'intake.html':
            html = patch_page(page, src)
        elif page in ('staging.html', 'dashboard.html'):
            html = patch_staging_page(page, src)
        else:
            html = patch_pick_page(page, src)
        with open(os.path.join(OUT, page), 'w', encoding='utf-8') as f:
            f.write(html)
    for a in ASSETS:
        src = os.path.join(ROOT, a)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(OUT, a))
        elif os.path.exists(src):
            shutil.copy2(src, os.path.join(OUT, a))
    # pages written for the WMS (no plugin page behind them)
    for page in ('roster.html',):
        with open(os.path.join(ROOT, 'preview', page), encoding='utf-8') as f:
            html = banner(page, f.read())
        with open(os.path.join(OUT, page), 'w', encoding='utf-8') as f:
            f.write(html)
    for js in ('wms-bridge.js', 'follow-wh.js'):
        shutil.copy2(os.path.join(ROOT, 'preview', js), os.path.join(OUT, 'preview', js))
    for js in PICK_JS:
        with open(os.path.join(ROOT, js), encoding='utf-8') as f:
            out = patch_pick_cloud(js, f.read())
        with open(os.path.join(OUT, js), 'w', encoding='utf-8') as f:
            f.write(out)
    with open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8') as f:
        f.write(INDEX)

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
