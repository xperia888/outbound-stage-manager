"""Click-through checks for intake.html (Order Intake portal) against the real Code.gs on an
in-memory sheet. Seeds a staging board so floor progress shows, then: CS sign-in, new order,
edit, cancel/restore, CSV and Excel import with column matching, WMS API push, API page,
phone layout. Screenshots go to out/intake_*.png. Exit code 1 if any check fails."""
import asyncio, re, functools, http.server, threading, json, subprocess, time, urllib.request, os, sys
from playwright.async_api import async_playwright
import openpyxl

E2E = os.path.dirname(os.path.abspath(__file__)); REPO = os.path.abspath(os.path.join(E2E, '..', '..'))
OUT = os.path.join(E2E, 'out'); os.makedirs(OUT, exist_ok=True)
GAS_PORT, SITE_PORT = 8791, 8771
now = int(time.time() * 1000)
results = []

def record(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  → {detail}'))

# A fake WMS API: GET /orders?page=N&limit=2 with header X-Key → {"data": {"orders": [...]}}
WMS_PORT = GAS_PORT + 7
WMS_KEY = 'wms-secret-123'
WMS_ORDERS = [
    {'order_no': 'DN-E2E-1', 'account': {'name': 'SHOULD NOT OVERWRITE'}, 'pallet_count': 99, 'carrier': {'name': 'UPS'}},
    {'order_no': 'DN-WMS-1', 'account': {'name': 'Pull Co'}, 'pallet_count': 6, 'carrier': {'name': 'Saia'}, 'lines': [{'cartons': 40}, {'cartons': 60}]},
    {'order_no': 'DN-WMS-2', 'account': {'name': 'Pull Co'}, 'pallet_count': 2, 'carrier': {'name': 'UPS'}, 'lines': [{'cartons': 10}]},
]
wms_calls = []
ONUS_TOKEN = 'onus-bearer-xyz'
ONUS_USER, ONUS_PW = 'tester@example.com', 'test-pw-1'   # fake WMS account (test server only)
import datetime as _dt
TODAY_WMS = _dt.datetime.now().strftime('%Y-%m-%d 09:00:00')          # WMS local time, no zone
OLD_WMS = (_dt.datetime.now() - _dt.timedelta(days=10)).strftime('%Y-%m-%d 09:00:00')
ONUS_ROWS = [  # shaped like the ONUS WMS Outbound Query answer (plain array)
    {'outbound_id': 434200, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-CHINO', 'outbound_no': 'DN-CHINO-1', 'order_no': 'OB9', 'outbound_status': 'ALLOCATED', 'pickinglist_no_byproduct': 'SPK-CHINO-1',
     'owner_name': 'CHINO ONLY', 'ttl_pallet': 2, 'carrier_name': 'Saia'},
    {'outbound_id': 434126, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN2611201697', 'order_no': 'OB20261120241167', 'po_no': 'SF-RO-20261120-27139', 'outbound_status': 'ALLOCATED',
     'pickinglist_no_byproduct': 'SPK202611200082', 'owner_name': 'Etekcity Corp', 'outbound_type': 'dropship', 'ttl_box': 12, 'ttl_pallet': 3,
     'carrier_name': 'UPS Ground', 'scac': 'UPSN', 'bol_no': None, 'consignee_city': 'Reno', 'consignee_state': 'NV', 'ship_no_later': '2026-11-29 00:00:00', 'outbound_note': None},
    {'outbound_id': 434123, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN2611201694', 'order_no': 'OB20261120241164', 'po_no': 'SF-RO-20261120-27140', 'outbound_status': 'ALLOCATED',
     'pickinglist_no_byproduct': 'SPK202611200082', 'owner_name': 'Etekcity Corp', 'ttl_box': 2, 'ttl_pallet': 1, 'carrier_name': 'UPS Ground', 'consignee_city': 'Reno', 'consignee_state': 'NV'},
    {'outbound_id': 434130, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN2611201700', 'order_no': 'OB5', 'po_no': 'PO-LTL', 'outbound_status': 'ALLOCATED', 'pickinglist_no_byproduct': 'SPK202611200090',
     'owner_name': 'Etekcity Corp', 'ttl_box': 60, 'ttl_pallet': 6, 'carrier_name': 'Saia', 'reference_no2': '900700'},
    {'outbound_id': 434127, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN2611201698', 'order_no': 'OB2', 'po_no': 'PO-2', 'outbound_status': 'SHIPPED', 'owner_name': 'Etekcity Corp', 'ttl_pallet': 1},
    {'outbound_id': 434128, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN-E2E-1', 'order_no': 'OB3', 'po_no': 'PO-3', 'outbound_status': 'PICKING', 'pickinglist_no_byproduct': 'SPK-E2E-1', 'owner_name': 'NOT THIS', 'ttl_pallet': 50},
    {'outbound_id': 434129, 'created_at': TODAY_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN-OLD-7', 'order_no': 'OB4', 'outbound_status': 'SHIPPED', 'owner_name': 'NOT THIS EITHER', 'pickinglist_no_byproduct': 'SPK-OLD-7'},
    {'outbound_id': 434300, 'created_at': OLD_WMS, 'wh_no': 'ONUS-ONT', 'outbound_no': 'DN-OLD-CREATED', 'order_no': 'OB77', 'outbound_status': 'ALLOCATED',
     'pickinglist_no_byproduct': 'SPK-OLD-CR', 'owner_name': 'Old Co', 'ttl_pallet': 1, 'carrier_name': 'Saia'},   # created 10 days ago: outside the default range
]
ONUS_TASKS = [
    {'task_id': 9001, 'type': 'PICKING', 'status': 'COMPLETED', 'group_no': 'SPK202611200082', 'assigned_to': 'Maria L', 'assigned_to_id': 77, 'assigned_by': 'Lead Lee', 'created_by': 'Lead Lee', 'created_at': '2026-11-24 10:15:00'},
    {'task_id': 9004, 'type': 'PICKING', 'status': 'ASSIGNED', 'group_no': 'SPK202611200090', 'assigned_to': None, 'created_at': '2026-11-24 13:05:00'},
    {'task_id': 9005, 'type': 'PICKING', 'status': 'ASSIGNED', 'group_no': 'SPK-E2E-1', 'assigned_to': None, 'created_at': '2026-11-23 09:00:00'},
    {'task_id': 9006, 'type': 'PICKING', 'status': 'ASSIGNED', 'group_no': 'SPK-CHINO-1', 'assigned_to': 'Chino Pat', 'created_at': '2026-11-24 11:00:00'},
    {'task_id': 9002, 'type': 'PICKING', 'status': 'ASSIGNED', 'group_no': 'SPK-OLD-7', 'assigned_to': 'Jose M', 'assigned_to_id': 78},
    {'task_id': 9003, 'type': 'LOADING', 'status': 'ASSIGNED', 'group_no': 'SPK-OLD-7', 'assigned_to': 'Loader Lou'},
]
class WmsHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        if self.path.endswith('/api/login'):   # WMS login API: {username, password, client} -> token
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
            wms_calls.append({'path': self.path, 'key': self.headers.get('Authorization'), 'login_user': body.get('username'), 'client': body.get('client')})
            good = body.get('username') == ONUS_USER and body.get('password') == ONUS_PW and body.get('client') == 'web_client'
            out = json.dumps({'success': True, 'data': {'token': ONUS_TOKEN}} if good else {'success': False, 'msg': 'Invalid username or password'}).encode()
            self.send_response(200 if good else 401); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(out); return
        if '/task/' in self.path:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
            wms_calls.append({'path': self.path, 'key': self.headers.get('Authorization'), 'task_body': body})
            if self.headers.get('Authorization') != 'Bearer ' + ONUS_TOKEN:
                self.send_response(401); self.end_headers(); return
            out = json.dumps(ONUS_TASKS[body.get('startRow', 0):body.get('endRow', 50000)]).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(out); return
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        wms_calls.append({'path': self.path, 'key': self.headers.get('Authorization'), 'body': body})
        if self.headers.get('Authorization') != 'Bearer ' + ONUS_TOKEN:
            self.send_response(401); self.end_headers(); self.wfile.write(b'{"message":"Unauthenticated."}'); return
        out = json.dumps(ONUS_ROWS[body.get('startRow', 0):body.get('endRow', 100)]).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(out)
    def do_GET(self):
        from urllib.parse import urlparse, parse_qs
        q = parse_qs(urlparse(self.path).query)
        wms_calls.append({'path': self.path, 'key': self.headers.get('X-Key')})
        if self.headers.get('X-Key') != WMS_KEY:
            self.send_response(401); self.end_headers(); self.wfile.write(b'{"error":"bad key"}'); return
        page, size = int(q.get('page', ['1'])[0]), int(q.get('limit', ['100'])[0])
        body = json.dumps({'data': {'orders': WMS_ORDERS[(page - 1) * size: page * size]}}).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(body)
wms_srv = http.server.ThreadingHTTPServer(('127.0.0.1', WMS_PORT), WmsHandler)
threading.Thread(target=wms_srv.serve_forever, daemon=True).start()
os.environ['FAKE_WMS_BASE'] = f'http://127.0.0.1:{WMS_PORT}'

gas = subprocess.Popen(['node', E2E + '/fake-apps-script.mjs', REPO + '/Code.gs', str(GAS_PORT)], stdout=subprocess.PIPE)
gas.stdout.readline()
def req(body):
    return json.loads(urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=json.dumps(body).encode(), method='POST')).read())
def dump():
    return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{GAS_PORT}/dump').read())['sheets']

# Staging board with pallets for DN-E2E-1 (4 on floor, 2 at DOCK-03) and DN-OLD-7 (all shipped)
board = {
    'columns': [{'id': 'c51', 'name': 'S51', 'capacity': 8}, {'id': 'c52', 'name': 'S52', 'capacity': 8}],
    'pallets': [{'id': f'p{i}', 'slp': f'DN-E2E-1-0{i}', 'orderNumber': 'DN-E2E-1', 'columnId': 'c51' if i < 3 else 'c52',
                 'dockNumber': 'DOCK-03' if i < 2 else '', 'createdAt': now - 3600_000} for i in range(4)],
    'shippedPallets': [{'id': f's{i}', 'slp': f'DN-OLD-7-0{i}', 'orderNumber': 'DN-OLD-7', 'shippedAt': now - 600_000} for i in range(3)],
    'docks': ['DOCK-03'], 'carriers': []
}
record('seed board', req({'fn': 'saveBoardState', 'args': [json.dumps(board), ''], 'key': 'ont-e2e', 'warehouse': 'ONT'})['ok'])

# Access rules straight against the server
r = req({'fn': 'loadBoardState', 'key': 'cs-e2e', 'warehouse': 'ONT'})
record('CS code cannot read the staging board', r.get('unauthorized') is True, r)
r = req({'fn': 'resolveWarehouse', 'key': 'wms-e2e'})
record('WMS key is not a sign-in code', r.get('ok') is False, r)

site = http.server.ThreadingHTTPServer(('127.0.0.1', SITE_PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=REPO))
site.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=site.serve_forever, daemon=True).start()

# Files a WMS might export (odd column names on purpose)
csv_path = os.path.join(OUT, 'wms_export.csv')
with open(csv_path, 'w', newline='') as f:
    f.write('﻿Delivery No,Ship To Name,Ctns,Plts,ARN,Ship Via,Created Date,Remarks,Picked By,VRID,Order Ready\r\n'
            'dn-imp-1,"Globex, Inc.",120,6,ARN-1001,Saia,11/24/2026 9:15 AM,,Maria,vr-001,11/25/2026\r\n'
            'DN-IMP-2,Initech,80,4,ARN-1002,Estes Express,11/24/2026 10:40 AM,"Call ""before"" pickup",,,\r\n'
            'DN-E2E-1,,,7,,,,,,,\r\n'                      # existing order: only pallets changes
            'DN-IMP-3,Umbrella,ten,2,ARN-1003,UPS,11/24/2026 11:00 AM,,,,\r\n'  # bad cartons
            'DN-IMP-1,Globex,1,1,,,,,,,\r\n'                # duplicate in file
            ',No Number Co,1,1,,,,,,,\r\n')
split_path = os.path.join(OUT, 'split_release.csv')
with open(split_path, 'w', newline='') as f:
    f.write('Order,Customer,Carrier,Release Date,Release Time\r\nDN-SPLIT-1,Split Co,UPS,11/23/2026,3:45 PM\r\nDN-SPLIT-2,Split Co,UPS,2026-11-23,1405\r\nDN-SPLIT-3,Split Co,UPS,11/23/2026,25:99\r\nDN-SPLIT-4,Split Co,UPS,11/23/2026,8:30am-10:00am\r\nDN-SPLIT-5,Split Co,UPS,11/23/2026,12:30pm - 14:00pm\r\n')
xlsx_path = os.path.join(OUT, 'wms_export.xlsx')
wb = openpyxl.Workbook(); ws = wb.active
ws.append(['Order Number', 'Customer', 'Cartons', 'Pallets', 'PO', 'Carrier', 'Release Date'])
from datetime import datetime
ws.append(['DN-XL-1', 'Stark Industries', 300, 12, 'PO-77', 'Old Dominion', datetime(2026, 11, 24, 13, 30)])
ws.append(['DN-XL-2', 'Wayne Enterprises', 40, 2, 'PO-78', 'XPO Logistics', datetime(2026, 11, 24, 14, 0)])
wb.save(xlsx_path)

def amazon_report(path, rows):
    wb2 = openpyxl.Workbook()
    summ = wb2.active; summ.title = 'Summary'
    summ.append(['Total orders', len(rows)])
    ws2 = wb2.create_sheet('Orders Export')
    ws2.append(['Outbound report - Nov 24'])
    ws2.append([])
    ws2.append(['Delivery #', 'Account', 'City', 'State', 'Plt Qty', 'Box Qty', 'Load VRID', 'Pick Associate', 'Remark'])
    for r in rows: ws2.append(r)
    wb2.save(path)
amz1 = os.path.join(OUT, 'amazon_report_1.xlsx')
amazon_report(amz1, [['DN-AMZ-1', 'Amazon ONT8', 'Reno', 'NV', 10, 400, '115abc', 'Luis', ''],
                     ['DN-AMZ-2', 'Amazon LGB8', 'Rialto', 'CA', 4, 120, '116def', 'Kim', 'Floor load']])
amz2 = os.path.join(OUT, 'amazon_report_2.xlsx')
amazon_report(amz2, [['DN-AMZ-3', 'Amazon SBD1', 'Bloomington', 'CA', 7, 260, '117ghi', 'Luis', '']])

async def to_gas(route):
    data = route.request.post_data or ''
    resp = await asyncio.to_thread(lambda: urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{GAS_PORT}/exec', data=data.encode(), method='POST')).read())
    await route.fulfill(body=resp, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'})

async def sheetjs(route):
    await route.fulfill(path=os.path.join(E2E, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js'), content_type='application/javascript')

def orders_rows():
    rows = dump().get('Orders', [])
    head = rows[0] if rows else []
    return [dict(zip(head, r)) for r in rows[1:]]

async def local_iso(page, local):
    """The UTC ISO time (to the minute) of a local date-time in the browser's time zone."""
    return (await page.evaluate("s => new Date(s).toISOString()", local))[:16]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
        await ctx.route('https://script.google.com/**', to_gas)
        await ctx.route('https://cdn.sheetjs.com/**', sheetjs)
        pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: (errs.append(str(e)), print('PAGEERROR', e)))

        # --- Sign in with the CS code -----------------------------------------------------------
        await pg.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html'); await pg.wait_for_timeout(500)
        record('sign-in shows on a new device', await pg.is_visible('#signin'))
        await pg.fill('#signin-code', 'cs-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(300)
        record('name is required at sign-in', await pg.is_visible('#signin') and 'Enter your name' in (await pg.text_content('#signin-error') or ''))
        await pg.fill('#signin-name', 'Amy')
        await pg.fill('#signin-code', 'wms-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(600)
        record('WMS key rejected at sign-in', 'not recognized' in (await pg.text_content('#signin-error') or ''))
        await pg.fill('#signin-code', 'cs-e2e'); await pg.fill('#signin-name', 'Amy'); await pg.click('#signin-btn')
        await pg.wait_for_timeout(1200)
        record('version number shown in the header', (await pg.text_content('#app-ver') or '').startswith('v1.'), await pg.text_content('#app-ver'))
        # The fixtures use fixed November dates: show all time so they don't fall out of "Last 3 weeks" as the calendar moves on
        DEFAULT_DAYS = await pg.input_value('#days-filter')
        await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(300)
        record('CS code signs in to ONT', not await pg.is_visible('#signin') and (await pg.text_content('#wh-chip')) == 'ONUS-ONT')
        record('name shown as Entered by', (await pg.text_content('#user-btn')) == 'Amy')

        # --- New order --------------------------------------------------------------------------
        await pg.click('#new-btn'); await pg.wait_for_timeout(200)
        rel0 = (await pg.input_value('#f-releaseDate'), await pg.input_value('#f-releaseTime'))
        opts = await pg.evaluate("[...document.querySelectorAll('#f-releaseTime option')].map(o => o.textContent)")
        now_win = await pg.evaluate("(windowAt(toLocalInput(null).split('T')[1]) || {label: ''}).label")
        record('release time is a drop-down of the CS time windows, preset to the current window', opts[1:] == ['8:30am-10:00am', '10:00am-12:00pm', '12:30pm-14:00pm', '14:00pm-16:00pm']
               and bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}', rel0[0])) and rel0[1] == now_win, (opts, rel0, now_win))
        await pg.click('#save-btn'); await pg.wait_for_timeout(200)
        record('form requires Order # and customer', 'required' in (await pg.text_content('#form-error') or ''))
        await pg.fill('#f-orderNumber', 'dn-e2e-1'); await pg.fill('#f-customer', 'Acme Corp')
        await pg.select_option('#f-orderType', 'LTL'); await pg.fill('#f-cartons', '240'); await pg.fill('#f-pallets', '6')
        await pg.select_option('#f-refType', 'ARN#'); await pg.fill('#f-reference', 'ARN-0001')
        await pg.fill('#f-carrier', 'Saia'); await pg.fill('#f-scac', 'saia'); await pg.fill('#f-shipDate', '2026-11-26'); await pg.fill('#f-readyDate', '2026-11-25')
        await pg.fill('#f-destination', 'Phoenix, AZ')
        await pg.fill('#f-picker', 'Jose M.'); await pg.fill('#f-vrid', '115xyz7ab')
        await pg.fill('#f-releaseDate', '2026-11-24'); await pg.select_option('#f-releaseTime', '')
        await pg.click('#save-btn'); await pg.wait_for_timeout(200)
        record('a release date without a window is refused', 'Choose the release time window' in (await pg.text_content('#form-error') or ''))
        await pg.select_option('#f-releaseTime', '12:30pm-14:00pm')
        await pg.screenshot(path=f'{OUT}/intake_form_window.png', clip={'x': 80, 'y': 100, 'width': 1280, 'height': 300})
        await pg.screenshot(path=f'{OUT}/intake_form.png', full_page=True)
        await pg.click('#save-btn'); await pg.wait_for_timeout(1500)
        rows = orders_rows()
        o = next((x for x in rows if x.get('Order #') == 'DN-E2E-1'), {})
        record('new order saved to the Orders tab', o.get('Customer') == 'Acme Corp' and o.get('Pallets') == 6 and o.get('Reference Type') == 'ARN#'
               and o.get('SCAC') == 'SAIA' and o.get('Entered By') == 'Amy' and o.get('Source') == 'Manual' and o.get('Status') == 'Released'
               and o.get('Picker') == 'Jose M.' and o.get('VRID') == '115XYZ7AB' and o.get('FRD Date') == '2026-11-25', o)
        record('release date + window saved (window start + label)', str(o.get('Released to Warehouse', '')).startswith(await local_iso(pg, '2026-11-24T12:30'))
               and o.get('Release Window') == '12:30pm-14:00pm', (o.get('Released to Warehouse'), o.get('Release Window')))
        await pg.click('tr[data-order="DN-E2E-1"]'); await pg.wait_for_timeout(200)
        back = (await pg.input_value('#f-releaseDate'), await pg.input_value('#f-releaseTime'))
        record('editing shows the saved release date and window', back == ('2026-11-24', '12:30pm-14:00pm'), back)
        await pg.click('#form-close-btn'); await pg.wait_for_timeout(150)
        other = await pg.evaluate("openForm({ orderNumber: 'X-OLD', customer: 'C', releasedAt: new Date('2026-11-20T17:10').toISOString() }); [$('f-releaseTime').value, $('f-releaseTime').selectedOptions[0].textContent, readForm().releasedAt === new Date('2026-11-20T17:10').toISOString()]")
        record('an older order outside the windows keeps its exact time', other == ['t:17:10', 'Other: 5:10 PM', True], other)
        await pg.click('#form-close-btn'); await pg.wait_for_timeout(150)
        row_text = await pg.text_content('tr[data-order="DN-E2E-1"]') or ''
        record('list shows floor progress from the board (At D3, 4/6)', 'At D3' in row_text and '4/6' in row_text, row_text)
        lane_cell = await pg.evaluate("[...document.querySelectorAll('tr[data-order=\"DN-E2E-1\"] .lane-chip')].map(e => e.textContent).join(',')")
        record('Stage Lane column shows the floor lanes', lane_cell == 'S51,S52', lane_cell)
        o = next((x for x in orders_rows() if x.get('Order #') == 'DN-E2E-1'), {})
        record('stage lanes written back to the Orders tab', o.get('Stage Lanes') == 'S51, S52' and o.get('Dock') == 'D3'
               and o.get('Pallets On Floor') == 4 and o.get('Pallets Shipped') == 0 and bool(o.get('Floor Updated')), o)
        await pg.fill('#search', 's52'); await pg.wait_for_timeout(150)
        record('search by lane finds the order', await pg.locator('#orders-body tr[data-order]').count() == 1)
        await pg.fill('#search', '')

        # second order + "Save & add another"
        await pg.click('#new-btn'); await pg.wait_for_timeout(150); await pg.fill('#f-orderNumber', 'DN-OLD-7'); await pg.fill('#f-customer', 'Hooli'); await pg.fill('#f-pallets', '3'); await pg.select_option('#f-releaseTime', '8:30am-10:00am')
        await pg.click('#save-new-btn')
        try:
            await pg.wait_for_function("!document.getElementById('view-form').classList.contains('hidden') && document.getElementById('f-orderNumber').value === '' && !document.getElementById('save-new-btn').disabled", timeout=8000)
        except Exception:
            pass
        record('Save & add another opens a blank form', await pg.is_visible('#view-form') and (await pg.input_value('#f-orderNumber')) == '',
               [await pg.is_visible('#view-form'), await pg.input_value('#f-orderNumber'), await pg.text_content('#form-error'), await pg.text_content('#toast')])
        await pg.click('#form-close-btn'); await pg.wait_for_timeout(200)
        old_text = await pg.text_content('tr[data-order="DN-OLD-7"]') if await pg.locator('tr[data-order="DN-OLD-7"]').count() else ''
        await pg.select_option('#status-filter', 'shipped'); await pg.wait_for_timeout(200)
        record('shipped filter shows the fully shipped order', await pg.locator('tr[data-order="DN-OLD-7"]').count() == 1 and await pg.locator('tr[data-order="DN-E2E-1"]').count() == 0)
        sa = await pg.text_content('tr[data-order="DN-OLD-7"] .shipped-at') if await pg.locator('tr[data-order="DN-OLD-7"] .shipped-at').count() else ''
        want_sa = await pg.evaluate("fmtShort(progress['DN-OLD-7'].lastShippedAt)")
        record('shipped order shows when it shipped', sa == f'Shipped {want_sa}', (sa, want_sa))
        await pg.select_option('#status-filter', 'all'); await pg.wait_for_timeout(200)
        old_rel = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 50 * 3600))
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[{'orderNumber': 'DN-WAIT-2D', 'customer': 'Slow Co', 'carrier': 'Saia', 'releasedAt': old_rel}], {}]})
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1200)
        fl = await pg.evaluate("""(() => {
            const e = document.querySelector('tr[data-order="DN-E2E-1"] .since');
            const wrow = [...document.querySelectorAll('#orders-body tr[data-order]')].find(r => r.querySelector('.chip.waiting'));
            const o = wrow && orders.find(x => x.orderNumber === wrow.dataset.order);
            const w = wrow && wrow.querySelector('.since');
            const rel = o && Date.parse(o.releasedAt);
            return {
                staged: e ? e.textContent : null, stagedWant: 'On floor since ' + fmtShort(progress['DN-E2E-1'].firstStagedAt),
                waiting: w ? w.textContent : null, waitingWant: rel ? 'Waiting since ' + fmtShort(rel) : '',
                late: w ? w.classList.contains('late') : null, lateWant: rel ? Date.now() - rel > 24 * 3600000 : null, order: o && o.orderNumber
            };
        })()""")
        record('staged order shows "On floor since" (first pallet staged)', fl['staged'] == fl['stagedWant'], fl)
        record('waiting orders show no date under the status', fl['order'] and fl['waiting'] is None, fl)
        await pg.context.grant_permissions(['clipboard-read', 'clipboard-write'])
        await pg.click('tr[data-order="DN-OLD-7"] .copy-btn'); await pg.wait_for_timeout(250)
        clip = await pg.evaluate("navigator.clipboard.readText()")
        record('copy button copies the order # (and does not open the order)', clip == 'DN-OLD-7' and await pg.is_hidden('#view-form')
               and 'Copied DN-OLD-7' in (await pg.text_content('#toast') or ''), clip)
        await pg.select_option('#status-filter', 'open'); await pg.wait_for_timeout(200)

        # duplicate warning
        await pg.click('#new-btn'); await pg.wait_for_timeout(150); await pg.fill('#f-orderNumber', 'DN-E2E-1'); await pg.press('#f-orderNumber', 'Tab'); await pg.wait_for_timeout(100)
        record('typing an existing Order # warns', 'already in the portal' in (await pg.text_content('#form-error') or ''))
        await pg.click('#form-close-btn')

        # --- Edit, cancel, restore --------------------------------------------------------------
        await pg.click('tr[data-order="DN-E2E-1"]'); await pg.wait_for_timeout(200)
        record('edit form opens with values and floor box', (await pg.input_value('#f-customer')) == 'Acme Corp' and await pg.is_visible('#form-floor')
               and await pg.get_attribute('#f-orderNumber', 'readonly') is not None)
        await pg.fill('#f-cartons', '250'); await pg.click('#save-btn'); await pg.wait_for_timeout(1400)
        o = next((x for x in orders_rows() if x.get('Order #') == 'DN-E2E-1'), {})
        record('edit saved', o.get('Cartons') == 250 and o.get('Carrier') == 'Saia', o)
        await pg.click('tr[data-order="DN-E2E-1"]'); await pg.click('#cancel-order-btn'); await pg.wait_for_timeout(150)
        record('cancel asks first', await pg.is_visible('#confirm'))
        await pg.click('#confirm-yes'); await pg.wait_for_timeout(1400)
        o = next((x for x in orders_rows() if x.get('Order #') == 'DN-E2E-1'), {})
        record('cancel marks the row Cancelled (not deleted)', o.get('Status') == 'Cancelled', o)
        await pg.select_option('#status-filter', 'cancelled'); await pg.wait_for_timeout(150)
        await pg.click('tr[data-order="DN-E2E-1"]'); await pg.click('#restore-order-btn'); await pg.click('#confirm-yes'); await pg.wait_for_timeout(1400)
        o = next((x for x in orders_rows() if x.get('Order #') == 'DN-E2E-1'), {})
        record('restore sets it back to Released', o.get('Status') == 'Released', o)
        await pg.select_option('#status-filter', 'open')

        # --- CSV import -------------------------------------------------------------------------
        await pg.click('#tabs button[data-view="import"]')
        await pg.screenshot(path=f'{OUT}/intake_import_start.png')
        await pg.set_input_files('#imp-file', csv_path); await pg.wait_for_timeout(500)
        MAPPED = "Object.fromEntries(Object.entries(imp.mapping).map(([k, v]) => [k, v.map(i => imp.headers[i]).join(' + ')]))"
        mapped = await pg.evaluate(MAPPED)
        want = {'orderNumber': 'Delivery No', 'customer': 'Ship To Name', 'cartons': 'Ctns', 'pallets': 'Plts', 'reference': 'ARN', 'carrier': 'Ship Via', 'releaseDate': 'Created Date', 'notes': 'Remarks', 'picker': 'Picked By', 'vrid': 'VRID', 'readyDate': 'Order Ready'}
        record('columns matched from WMS header names', all(mapped.get(k) == v for k, v in want.items()), mapped)
        await pg.fill('input[data-default="refType"]', 'ARN#')
        await pg.screenshot(path=f'{OUT}/intake_import_map.png', full_page=True)
        await pg.set_viewport_size({'width': 1280, 'height': 900})
        await pg.screenshot(path=f'{OUT}/intake_import_map_1280.png', full_page=True)
        await pg.set_viewport_size({'width': 1024, 'height': 800})
        await pg.screenshot(path=f'{OUT}/intake_import_map_1024.png', full_page=True)
        await pg.set_viewport_size({'width': 1440, 'height': 900})
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        await pg.set_viewport_size({'width': 1280, 'height': 720})
        pv = await pg.evaluate("(e => e.scrollWidth - e.clientWidth)(document.querySelector('.preview-wrap'))")
        record('import preview fits a 1280px laptop', pv <= 0, pv)
        await pg.set_viewport_size({'width': 1440, 'height': 900})
        counts = await pg.get_attribute('#imp-counts', 'data-summary') or ''
        record('preview: 2 new, 1 update, 3 problems', counts == '2 new · 1 update · 0 skip · 3 with problems', counts)
        await pg.screenshot(path=f'{OUT}/intake_import_preview.png', full_page=True)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(2000)
        res = await pg.text_content('#imp-result')
        record('import result shown', '2 added, 1 updated' in res, res)
        rows = {x['Order #']: x for x in orders_rows()}
        g = rows.get('DN-IMP-1', {})
        record('imported order saved with mapped fields', g.get('Customer') == 'Globex, Inc.' and g.get('Cartons') == 120 and g.get('Pallets') == 6
               and g.get('Reference') == 'ARN-1001' and g.get('Reference Type') == 'ARN#' and g.get('Source') == 'WMS import'
               and g.get('Picker') == 'Maria' and g.get('VRID') == 'VR-001' and g.get('FRD Date') == '2026-11-25', g)
        record('quoted CSV text kept', rows.get('DN-IMP-2', {}).get('Notes') == 'Call "before" pickup', rows.get('DN-IMP-2'))
        e1 = rows.get('DN-E2E-1', {})
        record('import update changes only columns that have values', e1.get('Pallets') == 7 and e1.get('Customer') == 'Acme Corp' and e1.get('Cartons') == 250, e1)
        record('rows with problems not imported', 'DN-IMP-3' not in rows)

        # mapping remembered for the next file with the same columns
        await pg.reload(); await pg.wait_for_timeout(1200); await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(300)
        await pg.click('#tabs button[data-view="import"]')
        await pg.set_input_files('#imp-file', csv_path); await pg.wait_for_timeout(400)
        record('default value remembered for next import', (await pg.input_value('input[data-default="refType"]')) == 'ARN#')

        # --- Excel import -----------------------------------------------------------------------
        await pg.click('#imp-change-file')
        await pg.set_input_files('#imp-file', xlsx_path); await pg.wait_for_timeout(1200)
        await pg.select_option('#tpl-select', '')  # no template: plain name matching
        await pg.wait_for_timeout(200)
        record('Excel file read', '2 row(s)' in (await pg.text_content('#imp-row-count') or ''))
        await pg.fill('input[data-default="refType"]', 'PO#')
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(1800)
        x = {r['Order #']: r for r in orders_rows()}.get('DN-XL-1', {})
        record('Excel order saved (dates and numbers)', x.get('Customer') == 'Stark Industries' and x.get('Pallets') == 12 and x.get('Reference') == 'PO-77'
               and x.get('Reference Type') == 'PO#' and str(x.get('Released to Warehouse', '')).startswith('2026-11-24'), x)

        # --- Release date and release time in two columns --------------------------------------
        await pg.click('#imp-back-btn'); await pg.wait_for_timeout(150)
        await pg.click('#imp-change-file')
        await pg.set_input_files('#imp-file', split_path); await pg.wait_for_timeout(800)
        mapped = await pg.evaluate(MAPPED)
        record('separate Release Date / Release Time columns match their own fields', mapped.get('releaseDate') == 'Release Date' and mapped.get('releaseTime') == 'Release Time', mapped)
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        counts = await pg.get_attribute('#imp-counts', 'data-summary') or ''
        record('a bad release time is flagged', counts.startswith('4 new') and '1 with problems' in counts, counts)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(1800)
        rows = {r['Order #']: r for r in orders_rows()}
        rw = lambda k: (str(rows.get(k, {}).get('Released to Warehouse', ''))[:16], rows.get(k, {}).get('Release Window'))
        record('date + time columns combined; times land in their window', rw('DN-SPLIT-1') == (await local_iso(pg, '2026-11-23T15:45'), '14:00pm-16:00pm')
               and rw('DN-SPLIT-2') == (await local_iso(pg, '2026-11-23T14:05'), '14:00pm-16:00pm') and 'DN-SPLIT-3' not in rows,
               (rw('DN-SPLIT-1'), rw('DN-SPLIT-2')))
        record('window labels from the CS sheet import as-is (even with spaces)', rw('DN-SPLIT-4') == (await local_iso(pg, '2026-11-23T08:30'), '8:30am-10:00am')
               and rw('DN-SPLIT-5') == (await local_iso(pg, '2026-11-23T12:30'), '12:30pm-14:00pm'), (rw('DN-SPLIT-4'), rw('DN-SPLIT-5')))

        # --- Any Excel layout: drag-and-match, combine, save as template ------------------------
        await pg.click('#imp-back-btn'); await pg.wait_for_timeout(150)
        await pg.click('#imp-change-file')
        await pg.set_input_files('#imp-file', amz1); await pg.wait_for_timeout(1500)
        info = await pg.evaluate("({ sheet: imp.sheet, sheets: imp.sheetNames, header: +document.getElementById('imp-header-row').value, rows: imp.rows.length })")
        record('Excel: picks the data sheet and finds the header row under a title', info['sheet'] == 'Orders Export' and info['header'] == 3 and info['rows'] == 2, info)
        mapped = await pg.evaluate(MAPPED)
        record('auto-match finds what it can (Delivery #, Account, VRID, Associate)', mapped.get('orderNumber') == 'Delivery #' and mapped.get('customer') == 'Account'
               and mapped.get('vrid') == 'Load VRID' and mapped.get('picker') == 'Pick Associate' and 'pallets' not in mapped, mapped)
        col = lambda name: pg.locator(f'.col-chip[title="{name}"]')
        await pg.set_viewport_size({'width': 1440, 'height': 2200})  # whole matching screen visible, so the mouse drag doesn't scroll
        async def dnd(src, dst):
            # Exact HTML5 drag events (dragstart → dragover → drop), like a browser sends them
            dt = await pg.evaluate_handle('new DataTransfer()')
            await src.dispatch_event('dragstart', {'dataTransfer': dt})
            await dst.dispatch_event('dragover', {'dataTransfer': dt})
            await dst.dispatch_event('drop', {'dataTransfer': dt})
            await pg.wait_for_timeout(120)
        await pg.evaluate('window.scrollTo(0, 0)')
        # drag "Plt Qty" → Pallets, City and State → Destination (combined)
        await col('Plt Qty').drag_to(pg.locator('[data-drop="pallets"]')); await pg.wait_for_timeout(150)
        await dnd(col('City'), pg.locator('[data-drop="destination"]'))
        await dnd(col('State'), pg.locator('[data-drop="destination"]'))
        # tap-to-match: "Box Qty" → Cartons
        await col('Box Qty').click(); await pg.locator('[data-drop="cartons"]').click(); await pg.wait_for_timeout(150)
        # a mistaken drop, then removed with ×
        await dnd(col('Remark'), pg.locator('[data-drop="reference"]'))
        await pg.click('[data-unmatch="reference"]'); await pg.wait_for_timeout(150)
        await dnd(col('Remark'), pg.locator('[data-drop="notes"]'))
        await pg.fill('input[data-default="orderType"]', 'FTL'); await pg.fill('input[data-default="carrier"]', 'Amazon Freight')
        mapped = await pg.evaluate(MAPPED)
        record('drag-and-drop and tap matched the columns', mapped.get('pallets') == 'Plt Qty' and mapped.get('cartons') == 'Box Qty'
               and mapped.get('destination') == 'City + State' and mapped.get('notes') == 'Remark' and 'reference' not in mapped, mapped)
        dest_ex = await pg.text_content('[data-field="destination"] .ex')
        record('combined example shows "Reno, NV"', 'Reno, NV' in (dest_ex or ''), dest_ex)
        await pg.set_viewport_size({'width': 1440, 'height': 900})
        await pg.screenshot(path=f'{OUT}/intake_dnd.png', full_page=True)
        await pg.click('#tpl-save'); await pg.wait_for_timeout(150)
        await pg.fill('#prompt-input', 'Amazon VRID report'); await pg.click('#prompt-yes'); await pg.wait_for_timeout(1500)
        tdump = dump().get('Import Templates', [])
        record('template saved to the Import Templates tab', len(tdump) == 2 and tdump[1][0] == 'Amazon VRID report' and tdump[1][3] == 'Amy', tdump[:2])
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(1800)
        a1 = {r['Order #']: r for r in orders_rows()}.get('DN-AMZ-1', {})
        record('Amazon rows imported with combined and default values', a1.get('Destination') == 'Reno, NV' and a1.get('Pallets') == 10 and a1.get('Cartons') == 400
               and a1.get('VRID') == '115ABC' and a1.get('Picker') == 'Luis' and a1.get('Order Type') == 'FTL' and a1.get('Carrier') == 'Amazon Freight'
               and a1.get('Source') == 'Import: Amazon VRID report', a1)

        # A new device / later day: same report layout → template applied by itself
        await pg.reload(); await pg.wait_for_timeout(1200); await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(300)
        await pg.evaluate("localStorage.removeItem('outbound_intake_import_map_v1')")
        await pg.click('#tabs button[data-view="import"]'); await pg.wait_for_timeout(800)
        await pg.set_input_files('#imp-file', amz2); await pg.wait_for_timeout(1800)
        sel = await pg.input_value('#tpl-select')
        mapped = await pg.evaluate(MAPPED)
        record('saved template applied automatically to a matching file', sel == 'Amazon VRID report' and mapped.get('destination') == 'City + State'
               and mapped.get('pallets') == 'Plt Qty' and (await pg.input_value('input[data-default="carrier"]')) == 'Amazon Freight', (sel, mapped))
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(1800)
        a3 = {r['Order #']: r for r in orders_rows()}.get('DN-AMZ-3', {})
        record('second file imported with the template', a3.get('Destination') == 'Bloomington, CA' and a3.get('Pallets') == 7, a3)
        # Delete the template
        await pg.click('#imp-back-btn'); await pg.wait_for_timeout(150)
        await pg.click('#tpl-delete'); await pg.click('#confirm-yes'); await pg.wait_for_timeout(1500)
        names = [r[0] for r in dump().get('Import Templates', [])[1:] if r and r[0]]
        record('template deleted', names == [] and (await pg.input_value('#tpl-select')) == '', names)

        # --- WMS API push -----------------------------------------------------------------------
        r = req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[{'orderNumber': 'DN-API-9', 'customer': 'Cyberdyne', 'pallets': 9, 'carrier': 'ABF Freight'}], {}]})
        record('WMS key can push orders', r.get('ok') and r.get('inserted') == 1, r)
        api_row = {x['Order #']: x for x in orders_rows()}.get('DN-API-9', {})
        record('API orders marked Source = WMS API', api_row.get('Source') == 'WMS API', api_row)
        r = req({'fn': 'listOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [{'since': '2000-01-01T00:00:00Z'}]})
        record('WMS key can list orders', r.get('ok') and len(r.get('orders', [])) >= 6, len(r.get('orders', [])))
        await pg.click('#tabs button[data-view="orders"]'); await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        record('pushed order appears in the list', await pg.locator('tr[data-order="DN-API-9"]').count() == 1)
        await pg.select_option('#status-filter', 'all'); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{OUT}/intake_orders.png', full_page=True)

        # search
        await pg.fill('#search', 'globex'); await pg.wait_for_timeout(200)
        record('search filters the list', await pg.locator('#orders-body tr[data-order]').count() == 1)
        await pg.fill('#search', '')

        # export
        async with pg.expect_download() as dl:
            await pg.click('#export-btn')
        path = await (await dl.value).path()
        text = open(path, encoding='utf-8-sig').read()
        record('Export CSV includes orders and floor status', 'DN-IMP-1' in text and 'Floor status' in text)

        # --- API page ---------------------------------------------------------------------------
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        api_text = await pg.text_content('#view-api')
        record('API page shows key status and request format', 'WMS key is set' in api_text and 'upsertOrders' in api_text and 'WMS_API_KEY' in api_text
               and 'wms-e2e' not in api_text)
        await pg.screenshot(path=f'{OUT}/intake_api.png', full_page=True)

        # --- Summary tiles follow the search; missing-carrier count -----------------------------
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[{'orderNumber': 'DN-NOCAR-1', 'customer': 'Zeta Supply', 'pallets': 2}], {}]})
        await pg.click('#tabs button[data-view="orders"]'); await pg.click('#refresh-btn'); await pg.wait_for_timeout(1200)
        tiles = lambda: pg.evaluate("Object.fromEntries([...document.querySelectorAll('#tiles .tile')].map(t => [t.dataset.tile, parseInt(t.querySelector('.n').textContent, 10)]))")
        t_all = await tiles()
        record('Missing carrier tile counts open orders with no carrier', t_all.get('nocarrier') == 1
               and await pg.evaluate("document.querySelector('.tile.nocarrier').classList.contains('has')"), t_all)
        await pg.click('.tile.nocarrier'); await pg.wait_for_timeout(200)
        rows_nc = await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
        record('clicking it lists just those orders, marked No carrier', rows_nc == ['DN-NOCAR-1'] and await pg.is_visible('#orders-body .no-carrier'), rows_nc)
        # Missing ship date: open orders without a Ship / Appt Date
        want_ns = await pg.evaluate("orders.filter(o => !String(o.shipDate || '').trim() && ['waiting','partial','staged','dock'].includes(floorState(o).key)).map(o => o.orderNumber).sort()")
        units = await pg.evaluate("[...document.querySelectorAll('#tiles .tile .n')].map(n => n.textContent)")
        record('top cards show the unit (1 order / N orders)', all(__import__('re').fullmatch(r'(1order|\d+orders)', u) for u in units) and '1order' in units, units)
        # Released window: default Last 3 weeks, by the release date (an old order imported today is hidden)
        old_rel = (_dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(days=25)).strftime('%Y-%m-%dT%H:%M:%SZ')
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[{'orderNumber': 'DN-OLD-25D', 'customer': 'Old Co', 'releasedAt': old_rel, 'pallets': 1}], {}]})
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1200)
        shown = lambda: pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
        await pg.select_option('#days-filter', '21'); await pg.wait_for_timeout(1500)
        hid = 'DN-OLD-25D' not in await shown() and DEFAULT_DAYS == '21'
        await pg.select_option('#days-filter', '30'); await pg.wait_for_timeout(1500)
        back = 'DN-OLD-25D' in await shown()
        await pg.select_option('#days-filter', '21'); await pg.wait_for_timeout(1500)
        record('Released: Last 3 weeks by default; an order released 25 days ago is hidden (even though imported today), shown with Last 30 days', hid and back, (hid, back))
        await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(1200)
        t_all = await tiles()
        want_ns = await pg.evaluate("inReleaseWindow(orders).filter(o => !String(o.shipDate || '').trim() && ['waiting','partial','staged','dock'].includes(floorState(o).key)).map(o => o.orderNumber).sort()")
        # Shipped today: the card counts only orders that shipped today (here: by their Shipped date)
        days = await pg.evaluate("[localDay(Date.now()), localDay(Date.now() - 86400000)]")
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [[{'orderNumber': 'DN-SHIP-TODAY', 'customer': 'Acme', 'shippedDate': days[0]},
             {'orderNumber': 'DN-SHIP-YDAY', 'customer': 'Acme', 'shippedDate': days[1]}], {'enteredBy': 'Amy'}]})
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        t_all = await tiles()
        want_st = await pg.evaluate("searchedOrders().filter(o => shippedToday(o)).map(o => o.orderNumber).sort()")
        labels = await pg.evaluate("[...document.querySelectorAll('#tiles .tile .t')].map(t => t.textContent)")
        await pg.click('.tile.shippedtoday'); await pg.wait_for_timeout(300)
        rows_st = sorted(await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)"))
        record('Shipped today card: counts only orders shipped today (not the total shipped), click lists them',
               'Shipped today' in labels and 'Shipped' not in labels and 'DN-SHIP-TODAY' in want_st and 'DN-SHIP-YDAY' not in want_st
               and t_all.get('shippedtoday') == len(want_st) and rows_st == want_st and await pg.input_value('#status-filter') == 'shippedtoday', (t_all.get('shippedtoday'), want_st, rows_st, labels))
        await pg.select_option('#status-filter', 'open'); await pg.wait_for_timeout(300)
        t_all = await tiles()
        record('Missing ship date tile counts open orders with no ship date', t_all.get('noship') == len(want_ns) and len(want_ns) > 0 and 'DN-NOCAR-1' in want_ns, (t_all.get('noship'), want_ns))
        await pg.click('.tile.noship'); await pg.wait_for_timeout(200)
        rows_ns = sorted(await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)"))
        record('clicking it lists just those orders, marked No ship date', rows_ns == want_ns and await pg.is_visible('#orders-body .no-ship')
               and await pg.input_value('#status-filter') == 'noship', rows_ns)
        await pg.screenshot(path=f'{OUT}/intake_noship.png', full_page=False)
        await pg.select_option('#status-filter', 'all')
        await pg.fill('#search', 'amazon'); await pg.wait_for_timeout(200)
        t_amz = await tiles()
        note = await pg.text_content('#tiles-note') or ''
        record('tiles update to the search result', t_amz.get('waiting') == 3 and t_amz.get('nocarrier') == 0 and t_amz.get('shippedtoday') == 0
               and t_all.get('waiting', 0) > 3 and 'amazon' in note and '3 of' in note, (t_amz, note))
        await pg.screenshot(path=f'{OUT}/intake_tiles.png', full_page=False)
        await pg.fill('#search', ''); await pg.wait_for_timeout(200)
        record('clearing the search restores the totals', await tiles() == t_all and await pg.is_hidden('#tiles-note'))

        # --- Name is entered on the sign-in page only ---------------------------------------------
        await pg.click('#tabs button[data-view="orders"]')
        await pg.evaluate("userName = ''; localStorage.removeItem(INTAKE_USER_KEY); applyWarehouseLabel()")
        await pg.click('#new-btn'); await pg.wait_for_timeout(200)
        record('no name: + New Order goes back to the sign-in page, no pop-up', await pg.is_visible('#signin') and await pg.is_hidden('#prompt') and await pg.is_hidden('#view-form'))
        await pg.fill('#signin-name', 'Amy'); await pg.click('#signin-btn'); await pg.wait_for_timeout(300)
        record('still signed in: entering just the name is enough', await pg.is_hidden('#signin') and (await pg.text_content('#user-btn')) == 'Amy')
        await pg.click('#tabs button[data-view="import"]'); await pg.wait_for_timeout(200)
        record('import opens once a name is set', await pg.is_visible('#view-import'))
        nn = req({'fn': 'upsertOrders', 'key': 'cs-e2e', 'warehouse': 'ONT', 'args': [[{'orderNumber': 'DN-NONAME', 'customer': 'X'}], {}]})
        record('server refuses orders without a name', nn.get('ok') is False and nn.get('needName') is True, nn)

        # --- Reports ----------------------------------------------------------------------------
        tnow = int(time.time() * 1000)
        evs = [{'id': 'r1', 'time': tnow - 6000, 'action': 'SCAN', 'slp': 'DN-OLD-7-01', 'orderNumber': 'DN-OLD-7', 'toLane': 'S60'},
               {'id': 'r2', 'time': tnow - 5000, 'action': 'SCAN', 'slp': 'DN-OLD-7-02', 'orderNumber': 'DN-OLD-7', 'toLane': 'S60'},
               {'id': 'r3', 'time': tnow - 5000, 'action': 'SCAN', 'slp': 'DN-OLD-7-03', 'orderNumber': 'DN-OLD-7', 'toLane': 'S61'},
               {'id': 'r4', 'time': tnow - 4000, 'action': 'DOCK', 'slp': 'DN-OLD-7-01', 'orderNumber': 'DN-OLD-7', 'toLane': 'DOCK-05'},
               {'id': 'r5', 'time': tnow - 3000, 'action': 'SHIP', 'slp': 'DN-OLD-7-01', 'orderNumber': 'DN-OLD-7', 'dockNumber': 'DOCK-05'},
               {'id': 'r6', 'time': tnow - 3000, 'action': 'SHIP', 'slp': 'DN-OLD-7-02', 'orderNumber': 'DN-OLD-7', 'dockNumber': 'DOCK-05'},
               {'id': 'r7', 'time': tnow - 2000, 'action': 'SHIP', 'slp': 'DN-OLD-7-03', 'orderNumber': 'DN-OLD-7', 'dockNumber': 'DOCK-05'},
               {'id': 'r8', 'time': tnow - 2000, 'action': 'SCAN', 'slp': 'DN-E2E-1-09', 'orderNumber': 'DN-E2E-1', 'toLane': 'S52'},
               {'id': 'r9', 'time': tnow - 1000, 'action': 'SCAN', 'slp': 'DN-GHOST-5-01', 'orderNumber': 'DN-GHOST-5', 'toLane': 'W06.74'}]
        record('seed scan log', req({'fn': 'logScanEvents', 'key': 'ont-e2e', 'warehouse': 'ONT', 'args': [evs]}).get('ok'))
        # Orders shipped outside the board (Shipped date), one with a future "Shipped date"
        dd = await pg.evaluate("[localDay(Date.now() - 86400000), localDay(Date.now()), localDay(Date.now() + 3 * 86400000), new Date(Date.now() - 3 * 86400000).toISOString()]")
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'cs-e2e', 'args': [[
            {'orderNumber': 'DN-SHIPD-PAST', 'customer': 'Acme', 'releasedAt': dd[3], 'shippedDate': dd[0]},
            {'orderNumber': 'DN-SHIPD-TODAY', 'customer': 'Acme', 'releasedAt': dd[3], 'shippedDate': dd[1], 'cartons': 12},
            {'orderNumber': 'DN-OLD-7', 'cartons': 40},
            {'orderNumber': 'DN-SHIPD-FUT', 'customer': 'Acme', 'releasedAt': dd[3], 'shippedDate': dd[2]}], {'enteredBy': 'Amy'}]})
        await pg.click('#tabs button[data-view="orders"]'); await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        fut_state = await pg.evaluate("floorState(orders.find(o => o.orderNumber === 'DN-SHIPD-FUT')).label + '/' + floorState(orders.find(o => o.orderNumber === 'DN-SHIPD-PAST')).label")
        record('a future "Shipped date" does not make an order shipped (it stays open); a past one does', fut_state == 'Waiting/Shipped', fut_state)
        await pg.click('#tabs button[data-view="reports"]'); await pg.wait_for_timeout(1800)
        out = await pg.text_content('#report-out') or ''
        record('EOD report builds for today', 'End of Day' in out and 'Shipped volume' in out, out[:200])
        kp = await pg.evaluate("[...document.querySelectorAll('#report-out .kpi')].map(k => k.querySelector('.t').textContent + '=' + k.querySelector('.n').textContent)")
        record('EOD totals: 5 staged, 3 shipped, 1 completed', 'Pallets staged=5' in kp and any(k.startswith('Shipped volume=3 plt') for k in kp) and 'Orders completed=1' in kp, kp)
        record('EOD cartons shipped beside pallets: 40 (board) + 12 (Shipped date today)', 'Shipped volume=3 plt · 52 ctn' in kp, kp)
        st_rows = await pg.evaluate("[...document.querySelectorAll('#rep-shipped-today tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim()))")
        st_hdr = await pg.evaluate("[...document.querySelectorAll('#rep-shipped-today thead th')].map(c => c.dataset.autoTitle ? c.title : c.textContent.trim())")
        old7_row = next((r for r in st_rows if r[0] == 'DN-OLD-7'), [])
        record('EOD Shipped today table has a Cartons shipped column (40 for DN-OLD-7)', 'Cartons shipped' in st_hdr and old7_row and old7_row[st_hdr.index('Cartons shipped')] == '40', (st_hdr, old7_row))
        bu_hdr = await pg.evaluate("[...document.querySelectorAll('#rep-by-user thead th')].map(c => c.dataset.autoTitle ? c.title : c.textContent.trim())")
        record('EOD By user shows cartons shipped today', 'Their cartons shipped today' in bu_hdr, bu_hdr)
        # Headers: whole name when it fits, abbreviation (whole name on hover) when it doesn't
        hdr_js = "[...document.querySelectorAll('#rep-by-user thead th')].map(c => [c.textContent.trim(), c.title, c.classList.contains('abbr-th')])"
        await pg.set_viewport_size({'width': 2560, 'height': 1000}); await pg.wait_for_timeout(500)
        wide_h = await pg.evaluate(hdr_js)
        record('wide screen: whole header names', not any(a for _, _, a in wide_h) and any(t == 'Their cartons shipped today' for t, _, _ in wide_h), wide_h)
        await pg.set_viewport_size({'width': 760, 'height': 1000}); await pg.wait_for_timeout(500)
        nar_h = await pg.evaluate(hdr_js)
        ab = [x for x in nar_h if x[2]]
        record('narrow screen: headers that do not fit are abbreviated, whole name on hover',
               ab and all(t != title and title for t, title, _ in ab) and any(t == 'Ctn shp today' and title == 'Their cartons shipped today' for t, title, _ in ab), nar_h)
        await pg.set_viewport_size({'width': 1440, 'height': 900}); await pg.wait_for_timeout(500)
        shipped_tbl = await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec')].find(s => s.textContent.includes('Shipped today'))?.textContent || ''")
        record('EOD lists the shipped order with dock and lead time', 'DN-OLD-7' in shipped_tbl and 'D5' in shipped_tbl, shipped_tbl[:200])
        exc = await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec')].find(s => s.textContent.includes('Exceptions'))?.textContent || ''")
        record('EOD exceptions include a floor order missing from intake', 'DN-GHOST-5' in exc and 'not in Order Intake' in exc, exc[:200])
        open_sec = await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec')].find(s => s.textContent.includes('Open at end of day'))?.textContent || ''")
        record('EOD open orders include DN-E2E-1 with its lanes', 'DN-E2E-1' in open_sec and 'S51' in open_sec, open_sec[:200])
        record('EOD open at end of today: not orders shipped by Shipped date (yesterday / today); a future Shipped date is still open',
               'DN-SHIPD-FUT' in open_sec and 'DN-SHIPD-PAST' not in open_sec and 'DN-SHIPD-TODAY' not in open_sec, open_sec[:300])
        open_n = await pg.evaluate("+[...document.querySelectorAll('#report-out .kpi')].find(k => k.querySelector('.t').textContent === 'Open at end of day').querySelector('.n').textContent")
        record('EOD "Open at end of day" number matches its list', open_n == await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec')].find(s => s.textContent.includes('Open at end of day')).querySelectorAll('tbody tr').length"), open_n)
        await pg.fill('#rep-day', dd[0]); await pg.dispatch_event('#rep-day', 'change'); await pg.wait_for_timeout(1800)
        y_sec = await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec')].find(s => s.textContent.includes('Open at end of day'))?.textContent || ''")
        record('EOD for yesterday: an order shipped today was still open at the end of yesterday; one shipped yesterday was not',
               'DN-SHIPD-TODAY' in y_sec and 'DN-SHIPD-FUT' in y_sec and 'DN-SHIPD-PAST' not in y_sec, y_sec[:300])
        await pg.fill('#rep-day', dd[1]); await pg.dispatch_event('#rep-day', 'change'); await pg.wait_for_timeout(1800)
        by_user = await pg.evaluate("[...document.querySelectorAll('#rep-by-user tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim()))")
        amy = next((r for r in by_user if r[0] == 'Amy'), None)
        win_rows = await pg.evaluate("[...document.querySelectorAll('#rep-by-window tbody tr')].map(r => r.cells[0].textContent.trim())")
        record('EOD shows released orders by time window', win_rows[:4] == ['8:30am-10:00am', '10:00am-12:00pm', '12:30pm-14:00pm', '14:00pm-16:00pm'], win_rows)
        record('EOD By user counts orders each person created', amy is not None and int(amy[1]) >= 3, by_user)
        await pg.screenshot(path=f'{OUT}/intake_eod.png', full_page=True)
        await pg.click('.seg button[data-kind="life"]'); await pg.wait_for_timeout(1800)
        rows_life = await pg.evaluate("[...document.querySelectorAll('#report-out .rep-sec:last-of-type tbody tr')].map(r => r.textContent)")
        old7 = next((r for r in rows_life if 'DN-OLD-7' in r), '')
        record('Lifecycle shows every order with milestones and status', len(rows_life) >= 8 and 'Shipped' in old7 and 'D5' in old7, (len(rows_life), old7[:200]))
        life_user = await pg.evaluate("[...document.querySelectorAll('#rep-life-user tbody tr')].map(r => r.cells[0].textContent.trim())")
        record('Lifecycle By user and Created by column', 'Amy' in life_user and 'Amy' in old7, (life_user, old7[:120]))
        record('Lifecycle every-order row shows cartons shipped', '40 ctn' in old7, old7[:300])
        life_txt = await pg.text_content('#report-out') or ''
        lu_hdr = await pg.evaluate("[...document.querySelectorAll('#rep-life-user thead th')].map(c => c.dataset.autoTitle ? c.title : c.textContent.trim())")
        record('Lifecycle shows cartons shipped of total, and per user / customer', 'Cartons: ' in life_txt and 'shipped of' in life_txt and 'Cartons shipped' in lu_hdr, lu_hdr)
        await pg.screenshot(path=f'{OUT}/intake_lifecycle.png', full_page=True)
        async with pg.expect_download() as dl:
            await pg.click('#rep-csv')
        csv_text = open(await (await dl.value).path(), encoding='utf-8-sig').read()
        record('Lifecycle CSV export', csv_text.startswith('Order #,DN #,ARN,Customer,Created by,Last edited by') and 'DN-OLD-7' in csv_text and 'Release to shipped (h)' in csv_text and 'Cartons shipped' in csv_text, csv_text[:120])

        # --- Staging app and board untouched --------------------------------------------------
        st = req({'fn': 'loadBoardState', 'key': 'ont-e2e', 'warehouse': 'ONT'})
        record('staging board unchanged by intake', json.loads(st['stateJson']) == board)

        # --- Every screen size, phone to ultra-wide ---------------------------------------------
        sizes = [(360, 780), (768, 1024), (1024, 768), (1440, 900), (1920, 1080), (2560, 1440), (3440, 1440)]
        views = [('orders', "showView('orders')"), ('form', "openForm(null)"), ('import', "showView('import')"),
                 ('eod', "showView('reports'); setReportKind('eod')"), ('life', "showView('reports'); setReportKind('life')")]
        bad = []
        for w, h in sizes:
            await pg.set_viewport_size({'width': w, 'height': h})
            for name, js in views:
                await pg.evaluate(js); await pg.wait_for_timeout(900 if name in ('eod', 'life') else 150)
                over = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
                if over > 0: bad.append((w, name, over))
                if w in (360, 1024, 2560, 3440):
                    await pg.screenshot(path=f'{OUT}/size_{w}_{name}.png', full_page=False)
        record('no sideways scrolling on any view, 360px to 3440px', not bad, bad)
        # Laptop screens: the tables themselves fit too (no scrolling inside them)
        wide = []
        for w, h in [(1280, 720), (1366, 768), (1440, 900), (1536, 864)]:
            await pg.set_viewport_size({'width': w, 'height': h})
            for name, js in views:
                await pg.evaluate(js); await pg.wait_for_timeout(900 if name in ('eod', 'life') else 150)
                m = await pg.evaluate("[...document.querySelectorAll('.table-wrap, .rep-table, .preview-wrap')].filter(e => e.offsetParent).map(e => e.scrollWidth - e.clientWidth)")
                if any(x > 0 for x in m): wide.append((w, name, m))
            if w == 1366:
                await pg.evaluate("showView('orders')"); await pg.wait_for_timeout(200)
                await pg.screenshot(path=f'{OUT}/laptop_1366_orders.png')
                await pg.evaluate("showView('reports'); setReportKind('life')"); await pg.wait_for_timeout(900)
                await pg.screenshot(path=f'{OUT}/laptop_1366_life.png', full_page=True)
        record('laptop screens (1280-1536px): every table fits without sideways scrolling', not wide, wide)
        await pg.set_viewport_size({'width': 1440, 'height': 900})
        await pg.evaluate("showView('orders')")

        # --- WMS pull connector ---------------------------------------------------------------
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(500)
        record('API page: WMS pull starts "Not set up"', 'Not set up' in (await pg.text_content('#wms-status') or ''))
        await pg.fill('#wms-name', 'Fake WMS'); await pg.fill('#wms-url', 'https://fake-wms.local/orders?since={{from}}')
        await pg.select_option('#wms-auth', 'header'); await pg.fill('#wms-header-name', 'X-Key'); await pg.fill('#wms-secret', 'wrong-key')
        await pg.click('.wms-more summary')
        await pg.fill('#wms-list-path', 'data.orders'); await pg.select_option('#wms-paging', 'page')
        await pg.fill('#wms-page-param', 'page'); await pg.fill('#wms-size-param', 'limit'); await pg.fill('#wms-page-size', '2')
        await pg.click('#wms-test-btn'); await pg.wait_for_timeout(1500)
        record('a wrong key is reported clearly', 'refused the sign-in' in (await pg.text_content('#wms-test-out') or ''))
        await pg.fill('#wms-secret', WMS_KEY)
        await pg.click('#wms-test-btn'); await pg.wait_for_timeout(1500)
        test_out = await pg.text_content('#wms-test-out') or ''
        record('Test connection reads the first page and lists the fields', 'Connected' in test_out and '2 order(s)' in test_out and 'account.name' in test_out, test_out[:200])
        cfg = req({'fn': 'wmsPullGetConfig', 'key': 'cs-e2e', 'warehouse': 'ONT', 'args': []})
        page_secret = await pg.input_value('#wms-secret')
        record('the key is saved in Apps Script and never sent back to the page', cfg.get('hasSecret') and WMS_KEY not in json.dumps(cfg) and page_secret == ''
               and 'saved' in (await pg.get_attribute('#wms-secret', 'placeholder') or ''), cfg)
        before = {r[0]: r for r in dump()['Orders'][1:]}
        orders_before = len(before)
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(2500)
        record('Pull reads all pages and opens the import matching', await pg.is_visible('#imp-step2') and await pg.is_visible('#imp-wms-note')
               and '3 order(s)' in (await pg.text_content('#imp-file-name') or ''), await pg.text_content('#imp-file-name'))
        record('WMS pull is locked to "Only add new orders"', await pg.is_checked('input[name=imp-mode][value=insertOnly]')
               and await pg.is_disabled('input[name=imp-mode][value=upsert]'))
        await pg.evaluate("""(() => { const i = h => imp.headers.indexOf(h);
            imp.mapping = { orderNumber: [i('order_no')], customer: [i('account.name')], pallets: [i('pallet_count')], carrier: [i('carrier.name')], cartons: [i('lines[].cartons (total)')] };
            renderImportMatching(); })()""")
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(400)
        counts = await pg.get_attribute('#imp-counts', 'data-summary') or ''
        record('preview: 2 new, the existing order is skipped', counts.startswith('2 new') and '1 skip' in counts, counts)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(2000)
        after_rows = dump()['Orders']
        after = {r[0]: r for r in after_rows[1:]}
        untouched = all(after.get(k) == v for k, v in before.items())
        hdr = after_rows[0]
        wms1 = dict(zip(hdr, after.get('DN-WMS-1', [])))
        record('existing orders are untouched (every cell the same)', untouched and len(after) == orders_before + 2,
               [k for k, v in before.items() if after.get(k) != v][:5])
        record('new WMS orders added with the mapped fields', wms1.get('Customer') == 'Pull Co' and wms1.get('Pallets') == 6 and wms1.get('Cartons') == 100
               and wms1.get('Carrier') == 'Saia' and wms1.get('Source') == 'WMS pull' and wms1.get('Created By') == 'Amy', wms1)
        backups = [n for n in dump().keys() if n.startswith('Orders backup ')]
        record('the Orders tab was backed up before the pull import', len(backups) == 1 and len(dump()[backups[0]]) == orders_before + 1, backups)
        record('every WMS call carried the key; pages requested in order', all(c['key'] == WMS_KEY for c in wms_calls[1:])
               and [c['path'].split('page=')[1][:1] for c in wms_calls[-5:]] == ['1', '2', '3', '4', '5'], wms_calls[-5:])
        await pg.screenshot(path=f'{OUT}/wms_pull_done.png', full_page=True)
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'{OUT}/wms_pull_setup.png', full_page=True)
        # A file import afterwards is a normal import again
        # ONUS WMS preset: POST outbound query, Bearer token, startRow/endRow paging, built-in matching
        await pg.click('#wms-preset-btn'); await pg.wait_for_timeout(200)
        preset = await pg.evaluate("[$('wms-url').value, $('wms-method').value, $('wms-auth').value, $('wms-paging').value, $('wms-skip-field').value, JSON.parse($('wms-body').value).endRow]")
        record('"Use ONUS WMS settings" fills in the Outbound Query setup', preset == ['https://prd-onus.target-ai.com:18890/api/outbound/query', 'POST', 'login', 'rows', 'outbound_status', 500], preset)
        record('ONUS preset reads up to 10,000 orders a pull (500 × 20)', await pg.input_value('#wms-max-pages') == '20' and '10,000' in (await pg.text_content('#wms-limit-hint') or ''), await pg.text_content('#wms-limit-hint'))
        record('ONUS preset signs in through the WMS login API', await pg.input_value('#wms-login-url') == 'https://prd-onus.target-ai.com:18890/api/login'
               and json.loads(await pg.input_value('#wms-login-body')).get('client') == 'web_client' and await pg.is_visible('#wms-login-btn'))
        await pg.fill('#wms-url', 'https://fake-wms.local/api/outbound/query')   # the test WMS instead of the real one
        await pg.fill('#wms-task-url', 'https://fake-wms.local/api/task/query/for/outbound')
        await pg.fill('#wms-login-url', 'https://fake-wms.local/api/login')
        await pg.fill('#wms-page-size', '2')
        # Wrong password: refused with the WMS's message, nothing kept
        await pg.fill('#wms-username', ONUS_USER); await pg.fill('#wms-secret', 'wrong-pw')
        await pg.click('#wms-login-btn'); await pg.wait_for_timeout(1500)
        record('WMS login: wrong password is refused with the WMS message', 'Invalid username or password' in (await pg.text_content('body')) and 'Not signed in' in (await pg.text_content('#wms-login-state')))
        await pg.fill('#wms-secret', ONUS_PW)
        await pg.click('#wms-login-btn'); await pg.wait_for_timeout(1500)
        record('WMS login: signed in, password box cleared', ONUS_USER in (await pg.text_content('#wms-login-state')) and await pg.input_value('#wms-secret') == '')
        full = urllib.request.urlopen(f'http://127.0.0.1:{GAS_PORT}/dump').read().decode()
        props_now = json.loads(full)['props']
        record('WMS login: the password is not stored anywhere', ONUS_PW not in json.dumps(props_now) and ONUS_PW not in json.dumps(json.loads(full)['sheets'])
               and 'token' in props_now.get('WMS_PULL_TOKEN', ''))
        await pg.click('#wms-save-btn'); await pg.wait_for_timeout(1200)
        props_now = json.loads(urllib.request.urlopen(f'http://127.0.0.1:{GAS_PORT}/dump').read().decode())['props']
        record('WMS login: Save settings keeps the username on this PC only, not on the server',
               ONUS_USER not in json.dumps(props_now) and await pg.evaluate("localStorage.getItem('outbound_intake_wms_user_v1')") == ONUS_USER,
               [k for k, v in props_now.items() if ONUS_USER in str(v)])
        await pg.reload(); await pg.wait_for_timeout(1500); await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(300)
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(800)
        record('WMS login: after a reload the username comes back from this PC and it is still signed in',
               await pg.input_value('#wms-username') == ONUS_USER and ONUS_USER in (await pg.text_content('#wms-login-state') or ''),
               await pg.text_content('#wms-login-state'))
        # A WMS warehouse (wh_no) must be chosen before pulling
        calls_before = len(wms_calls)
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(800)
        record('WMS warehouse: pulling without choosing one is stopped before asking the WMS', 'Choose the WMS warehouse' in (await pg.text_content('#wms-test-out') or '')
               and len(wms_calls) == calls_before and await pg.is_visible('#view-api'))
        await pg.click('#wms-test-btn'); await pg.wait_for_timeout(2000)
        opts = await pg.evaluate("[...$('wms-wh-no').options].map(o => o.value)")
        record('WMS warehouse: Test connection lists the warehouses the WMS sent', 'ONUS-ONT' in opts and 'ONUS-CHINO' in opts, opts)
        # Another warehouse than this page's needs a yes
        await pg.select_option('#wms-wh-no', 'ONUS-CHINO'); await pg.wait_for_timeout(800)
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(500)
        record('WMS warehouse: choosing another warehouse than this page asks first', await pg.is_visible('#confirm') and 'ONUS-CHINO' in (await pg.text_content('#confirm-title') or ''))
        await pg.click('#confirm-no'); await pg.wait_for_timeout(300)
        await pg.select_option('#wms-wh-no', 'ONUS-ONT'); await pg.wait_for_timeout(800)
        await pg.locator('#wms-pull-card').screenshot(path=f'{OUT}/wms_onus_preset.png')
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(2500)
        mapped = await pg.evaluate("Object.fromEntries(Object.entries(imp.mapping).map(([k, v]) => [k, v.map(i => imp.headers[i]).join(' + ')]))")
        record('ONUS pull: picker comes from the picking task (assigned_to)', mapped.get('picker') == 'picker_name', mapped)
        record('Created range: default is yesterday + today; the order created 10 days ago is left out',
               await pg.evaluate("[...document.querySelectorAll('#wms-created-range .chip-btn.on')].map(b => b.dataset.range).join()") == '2d'
               and 'DN-OLD-CREATED' not in json.dumps(await pg.evaluate("imp.sheets.WMS")) and 'created' in (await pg.text_content('#imp-file-name') or ''),
               await pg.text_content('#imp-file-name'))
        record('ONUS pull: Order # = the SPK, with its DN, ARN and kind', mapped.get('orderNumber') == 'order_number' and mapped.get('customer') == 'owner_name'
               and mapped.get('pallets') == 'ttl_pallet' and mapped.get('destination') == 'consignee_city + consignee_state' and 'status' not in mapped and [mapped.get(k) for k in ('dn', 'arn', 'shipKind')] == ['dn_no', 'arn_no', 'ship_kind'], mapped)
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(400)
        counts = await pg.get_attribute('#imp-counts', 'data-summary') or ''
        record('ONUS pull: SHIPPED left out, SPK of DN-E2E-1 (here under its DN) left out, 2 new SPKs', counts.startswith('2 new') and '0 skip' in counts, counts)
        before2 = {r[0]: r for r in dump()['Orders'][1:]}
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(2000)
        rows2 = dump()['Orders']; after2 = {r[0]: r for r in rows2[1:]}
        o = dict(zip(rows2[0], after2.get('SPK202611200082', [])))
        ltl = dict(zip(rows2[0], after2.get('SPK202611200090', [])))
        record('ONUS pull: UPS DNs saved as ONE order under the SPK pick list number, nothing else changed', all(after2.get(k) == v for k, v in before2.items()) and len(after2) == len(before2) + 2
               and 'DN2611201697' not in after2 and 'DN2611201694' not in after2
               and o.get('Customer') == 'Etekcity Corp' and o.get('Pallets') == 4 and o.get('Cartons') == 14 and o.get('Carrier') == 'UPS Ground'
               and o.get('DN #') == 'DN2611201697, DN2611201694' and 'DNs:' not in str(o.get('Notes')) and o.get('Ship Kind') == 'Small parcel' and o.get('Reference') == 'SF-RO-20261120-27139, SF-RO-20261120-27140' and o.get('Destination') == 'Reno, NV' and o.get('Source') == 'WMS pull'
               and o.get('Picker') == 'Maria L', o)
        record('ONUS pull: LTL goes by its SPK, with its DN and ARN kept, and is not small parcel', ltl.get('DN #') == 'DN2611201700' and ltl.get('ARN') == '900700' and ltl.get('Ship Kind') == 'Regular' and not ltl.get('Schedule Pickup Date') and ltl.get('Pallets') == 6 and ltl.get('Carrier') == 'Saia', ltl)
        record('ONUS pull: Released to Warehouse = committed date (pick task created), window from its time',
               str(o.get('Released to Warehouse', '')).startswith('2026-11-24') and o.get('Release Window') == '10:00am-12:00pm'
               and str(ltl.get('Released to Warehouse', '')).startswith('2026-11-24') and ltl.get('Release Window') == '12:30pm-14:00pm',
               [o.get('Released to Warehouse'), o.get('Release Window'), ltl.get('Released to Warehouse'), ltl.get('Release Window')])
        onus_bodies = [c['body'] for c in wms_calls if c.get('body') is not None]
        record('ONUS pull: startRow/endRow paged in the body until an empty page', [(b['startRow'], b['endRow']) for b in onus_bodies[-5:]] == [(0, 2), (2, 4), (4, 6), (6, 8), (8, 10)], onus_bodies[-5:])
        tb = [c['task_body'] for c in wms_calls if c.get('task_body')]
        record('task query sent with the PICKING filter and the CANCLE spelling', tb and tb[-1]['filterModel']['type']['values'] == ['PICKING']
               and 'CANCLE' in tb[-1]['filterModel']['status']['values'] and tb[-1]['endRow'] == 50000, tb[-1:] )
        # A matching saved on a WMS pull is used on the next pull — also after a page reload, and when a
        # field it uses is missing from that pull
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(3000)
        await pg.evaluate("imp.mapping.reference = [imp.headers.indexOf('order_no')]; renderImportMatching()")
        await pg.click('#tpl-save'); await pg.wait_for_timeout(300)
        await pg.fill('#prompt-input', 'ONUS custom'); await pg.press('#prompt-input', 'Enter'); await pg.wait_for_timeout(2000)
        tl = req({'fn': 'listImportTemplates', 'key': 'cs-e2e', 'warehouse': 'ONT'})
        mine = next(t for t in tl['templates'] if t['name'] == 'ONUS custom')
        record('WMS template: saved from a pull (marked as a WMS template)', mine['template'].get('fromWms') is True and mine['template']['mapping'].get('reference') == ['order_no'], mine['template'].get('mapping', {}).get('reference'))
        mine['template']['mapping']['notes'] = ['ghost_field', 'outbound_note']   # a field this pull won't have
        req({'fn': 'saveImportTemplate', 'key': 'cs-e2e', 'warehouse': 'ONT', 'args': ['ONUS custom', mine['template'], 'E2E']})
        await pg.reload(); await pg.wait_for_timeout(1500); await pg.select_option('#days-filter', '0'); await pg.wait_for_timeout(300)
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(500)
        await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(3500)
        again = await pg.evaluate("({ t: imp.template, ref: (imp.mapping.reference || []).map(i => imp.headers[i]), notes: (imp.mapping.notes || []).map(i => imp.headers[i]), ord: (imp.mapping.orderNumber || []).map(i => imp.headers[i]), msg: $('tpl-msg').textContent })")
        record('WMS template: the next pull (after a reload) uses the saved matching, even with a field missing',
               again['t'] == 'ONUS custom' and again['ref'] == ['order_no'] and again['notes'] == ['outbound_note'] and again['ord'] == ['order_number'] and 'ghost_field' in again['msg'], again)
        await pg.evaluate("setWmsImportLock(false); showView('orders')")
        # "Why isn't an order pulled?"
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        await pg.fill('#wms-explain-q', 'SPK202611200082'); await pg.click('#wms-explain-btn'); await pg.wait_for_timeout(3000)
        ex1 = await pg.text_content('#wms-explain-out') or ''
        await pg.fill('#wms-explain-q', 'DN-CHINO-1'); await pg.press('#wms-explain-q', 'Enter'); await pg.wait_for_timeout(3000)
        ex2 = await pg.text_content('#wms-explain-out') or ''
        await pg.fill('#wms-explain-q', 'DN-NOT-THERE'); await pg.click('#wms-explain-btn'); await pg.wait_for_timeout(3000)
        ex3 = await pg.text_content('#wms-explain-out') or ''
        record('Why isn\'t it pulled: explains already-imported, other warehouse and not-in-the-WMS cases',
               'SPK202611200082 is already in Order Intake' in ex1 and 'small parcel' in ex1
               and 'not the chosen ONUS-ONT' in ex2 and 'is not in what the pull reads' in ex3, [ex1[:200], ex2[:200], ex3[:160]])
        await pg.locator('#wms-pull-card').screenshot(path=f'{OUT}/wms_explain.png')
        # A pull that hits Page size × Max pages says so plainly
        await pg.evaluate("document.querySelector('#wms-pull-card details')?.setAttribute('open', '')")
        await pg.fill('#wms-max-pages', '1'); await pg.click('#wms-pull-btn'); await pg.wait_for_timeout(3000)
        warn = await pg.text_content('#imp-more-warn') if await pg.is_visible('#imp-more-warn') else ''
        record('Pull limit: when the WMS has more orders than the pull reads, the import screen says so', 'more orders than this pull reads' in warn and '(Page size × Max pages = 2)' in warn, warn)
        await pg.evaluate("setWmsImportLock(false); showView('api')"); await pg.fill('#wms-max-pages', '20'); await pg.click('#wms-save-btn'); await pg.wait_for_timeout(1000)
        await pg.evaluate("showView('orders')")
        # Fill missing pickers on orders already here (DN-OLD-7 has none): list, then fill only that cell
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        before3 = dump()['Orders']
        await pg.click('#wms-fill-btn'); await pg.wait_for_timeout(2500)
        fill_txt = await pg.text_content('#wms-test-out') or ''
        record('Fill missing pickers lists what it would fill, writes nothing yet', 'DN-OLD-7' in fill_txt and 'Jose M' in fill_txt and dump()['Orders'] == before3, fill_txt[:200])
        await pg.click('#wms-fill-go'); await pg.wait_for_timeout(2000)
        after3 = dump()['Orders']; h3 = after3[0]; pidx = h3.index('Picker')
        changed = [(after3[i][0], h3[j]) for i in range(1, len(after3)) for j in range(len(h3)) if (after3[i][j] if j < len(after3[i]) else '') != (before3[i][j] if j < len(before3[i]) else '')]
        record('only the blank Picker of DN-OLD-7 was filled — nothing else changed', changed == [('DN-OLD-7', 'Picker')]
               and next(r for r in after3 if r[0] == 'DN-OLD-7')[pidx] == 'Jose M', changed)
        await pg.screenshot(path=f'{OUT}/wms_fill_pickers.png')
        await pg.evaluate("setWmsImportLock(false)")
        record('a normal file import can update again', not await pg.is_disabled('input[name=imp-mode][value=upsert]'))
        await pg.evaluate("showView('orders')")

        # Check WMS shipped: an order the WMS shows SHIPPED leaves the open list (kept in the sheet, under Shipped)
        req({'fn': 'upsertOrders', 'args': [[{'orderNumber': 'DN2611201698', 'customer': 'Etekcity Corp', 'pallets': 1}], {'enteredBy': 'Amy'}], 'key': 'cs-e2e', 'warehouse': 'ONT'})
        await pg.select_option('#status-filter', 'open'); await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        open_before = 'DN2611201698' in await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
        rows_before = len(dump()['Orders'])
        await pg.click('#wms-shipped-btn'); await pg.wait_for_timeout(3500)
        open_after = await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
        hdr = dump()['Orders'][0]; row98 = next(r for r in dump()['Orders'][1:] if r[0] == 'DN2611201698')
        await pg.select_option('#status-filter', 'shipped'); await pg.wait_for_timeout(300)
        shipped_txt = await pg.text_content('tr[data-order="DN2611201698"]') or ''
        record('Check WMS shipped: the WMS-shipped order leaves the open list, shows under Shipped as "Shipped (WMS)", nothing deleted',
               open_before and 'DN2611201698' not in open_after and 'Shipped (WMS)' in shipped_txt and len(dump()['Orders']) == rows_before
               and row98[hdr.index('WMS Status')] == 'SHIPPED' and row98[hdr.index('WMS Shipped')], (open_before, shipped_txt[:80], row98[-2:]))
        await pg.select_option('#status-filter', 'open')

        # Picker names: PDA account → person's name
        req({'fn': 'upsertOrders', 'args': [[{'orderNumber': 'DN-PDA-7', 'customer': 'Acme', 'picker': 'picker7'}], {'enteredBy': 'Amy'}], 'key': 'cs-e2e', 'warehouse': 'ONT'})
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        await pg.click('#tabs button[data-view="api"]'); await pg.wait_for_timeout(300)
        record('Picker names: accounts on orders without a name are offered', 'picker7' in (await pg.text_content('#pn-unnamed') or ''), await pg.text_content('#pn-unnamed'))
        await pg.click('#pn-unnamed .pn-pick[data-acct="picker7"]')
        await pg.locator('#pn-rows tr').last.locator('.pn-name').fill('Pat Rivera')
        await pg.click('#pn-save'); await pg.wait_for_timeout(1500)
        await pg.locator('#picker-names-card').screenshot(path=f'{OUT}/picker_names.png')
        record('Picker names: saved', 'picker7' in json.dumps(json.loads(urllib.request.urlopen(f'http://127.0.0.1:{GAS_PORT}/dump').read())['props'].get('PICKER_NAMES', '')))
        await pg.evaluate("showView('orders')"); await pg.wait_for_timeout(300)
        row_txt = await pg.text_content('tr[data-order="DN-PDA-7"]') or ''
        stored = next(r for r in dump()['Orders'][1:] if r[0] == 'DN-PDA-7')
        record('Picker names: an order saved with the account shows the name, the stored value is unchanged', 'Pat Rivera' in row_txt and 'picker7' in stored, row_txt)
        req({'fn': 'upsertOrders', 'args': [[{'orderNumber': 'DN-PDA-8', 'customer': 'Acme', 'picker': 'picker7'}], {'enteredBy': 'Amy'}], 'key': 'cs-e2e', 'warehouse': 'ONT'})
        hdr = dump()['Orders'][0]
        new8 = next(r for r in dump()['Orders'][1:] if r[0] == 'DN-PDA-8')
        record('Picker names: a new order with the account is saved with the name', new8[hdr.index('Picker')] == 'Pat Rivera', new8)

        # Bulk delete: a batch imported by mistake
        req({'fn': 'upsertOrders', 'args': [[{'orderNumber': f'DN-OOPS-{i}', 'customer': 'Oops Co'} for i in range(1, 4)], {'enteredBy': 'Amy', 'source': 'File'}], 'key': 'cs-e2e', 'warehouse': 'ONT'})
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        await pg.click('#select-btn'); await pg.wait_for_timeout(200)
        batch = await pg.evaluate("[...$('bulk-batch').options].find(o => / 3 orders$/.test(o.textContent) && o.textContent.includes('File'))?.value")
        await pg.select_option('#bulk-batch', batch); await pg.wait_for_timeout(300)
        sel_txt = await pg.text_content('#bulk-count')
        record('Bulk delete: picking an import batch selects its orders', sel_txt == '3 selected' and await pg.locator('#orders-body tr.selected').count() == 3, sel_txt)
        await pg.click('#bulk-delete'); await pg.wait_for_timeout(300)
        await pg.fill('#prompt-input', 'delet'); await pg.press('#prompt-input', 'Enter'); await pg.wait_for_timeout(800)
        still = [r[0] for r in dump()['Orders'][1:] if str(r[0]).startswith('DN-OOPS')]
        record('Bulk delete: nothing deleted without typing DELETE', len(still) == 3, still)
        await pg.click('#bulk-delete'); await pg.wait_for_timeout(300)
        await pg.fill('#prompt-input', 'DELETE'); await pg.press('#prompt-input', 'Enter'); await pg.wait_for_timeout(2000)
        d = dump()
        gone = [r[0] for r in d['Orders'][1:] if str(r[0]).startswith('DN-OOPS')]
        logged = [r[0] for r in d.get('Orders Deleted', [])[1:]]
        record('Bulk delete: the batch is deleted, copies kept in the Deleted tab, other orders untouched',
               gone == [] and sorted(logged) == ['DN-OOPS-1', 'DN-OOPS-2', 'DN-OOPS-3'] and any(r[0] == 'DN-PDA-7' for r in d['Orders'][1:])
               and await pg.locator('tr[data-order^="DN-OOPS"]').count() == 0, [gone, logged])
        # Batch ship / appt date on the selected orders
        await pg.click(f'tr[data-order="DN-PDA-7"] .sel-row'); await pg.click(f'tr[data-order="DN-PDA-8"] .sel-row'); await pg.wait_for_timeout(200)
        await pg.click('#bulk-shipdate'); await pg.wait_for_timeout(300)
        is_date = await pg.evaluate("$('prompt-input').type") == 'date'
        await pg.fill('#prompt-input', '2026-12-03'); await pg.press('#prompt-input', 'Enter'); await pg.wait_for_timeout(2000)
        d = dump(); hdr = d['Orders'][0]
        rowsd = {r[0]: dict(zip(hdr, r)) for r in d['Orders'][1:]}
        record('Batch ship / appt date: only the selected orders get the date; Entered By unchanged',
               is_date and rowsd['DN-PDA-7']['Schedule Pickup Date'] == '2026-12-03' and rowsd['DN-PDA-8']['Schedule Pickup Date'] == '2026-12-03'
               and rowsd['DN-PDA-7']['Entered By'] == 'Amy' and sum(1 for r in rowsd.values() if r['Schedule Pickup Date'] == '2026-12-03') == 2,
               [rowsd['DN-PDA-7'].get('Schedule Pickup Date'), rowsd['DN-PDA-7'].get('Entered By')])
        await pg.click('#select-btn')

        # --- Small parcel pick list with more than one carrier (Carrier Split) --------------------
        await pg.evaluate("showView('orders')"); await pg.wait_for_timeout(200)
        await pg.click('#new-btn'); await pg.wait_for_timeout(150)
        await pg.fill('#f-orderNumber', 'SPK-MC-1'); await pg.fill('#f-customer', 'Parcel Co'); await pg.fill('#f-cartons', '20'); await pg.fill('#f-carrier', 'UPS'); await pg.select_option('#f-releaseTime', '8:30am-10:00am')
        await pg.click('#split-add-btn'); await pg.wait_for_timeout(100)
        rows0 = await pg.evaluate("[...document.querySelectorAll('#split-rows .sp-carrier')].map(i => i.value)")
        record('Add carrier starts with the order carrier plus a blank row', rows0 == ['UPS', ''], rows0)
        await pg.fill('#split-rows tr:nth-child(1) .sp-cartons', '12')
        await pg.fill('#split-rows tr:nth-child(2) .sp-carrier', 'FedEx'); await pg.fill('#split-rows tr:nth-child(2) .sp-cartons', '5')
        record('carton split that does not add up is flagged', 'doesn' in (await pg.text_content('#split-sum') or ''), await pg.text_content('#split-sum'))
        await pg.fill('#split-rows tr:nth-child(2) .sp-cartons', '8'); await pg.wait_for_timeout(50)
        await pg.screenshot(path=f'{OUT}/intake_carrier_split.png')
        await pg.click('#save-btn'); await pg.wait_for_timeout(1500)
        o = next((x for x in orders_rows() if x.get('Order #') == 'SPK-MC-1'), {})
        record('Carrier Split saved; Carrier shows both', o.get('Carrier Split') == 'UPS: 12; FedEx: 8' and o.get('Carrier') == 'UPS + FedEx', o)
        # The floor stages UPS pallets and adds USPS, then ships one UPS pallet
        st_r = req({'fn': 'loadBoardState', 'key': 'ont-e2e', 'warehouse': 'ONT'}); st = json.loads(st_r['stateJson'])
        st['pallets'] += [{'id': 'mc1', 'slp': 'SPK-MC-1-01', 'orderNumber': 'SPK-MC-1', 'carrier': 'UPS', 'columnId': 'c51', 'dockNumber': 'DOCK-03', 'createdAt': now - 1800_000},
                          {'id': 'mc2', 'slp': 'SPK-MC-1-02', 'orderNumber': 'SPK-MC-1', 'carrier': 'USPS', 'columnId': 'c52', 'dockNumber': '', 'createdAt': now - 1700_000}]
        st['shippedPallets'] += [{'id': 'mc3', 'slp': 'SPK-MC-1-03', 'orderNumber': 'SPK-MC-1', 'carrier': 'UPS', 'shippedAt': now - 600_000}]
        record('board saved with carrier pallets', req({'fn': 'saveBoardState', 'args': [json.dumps(st), st_r.get('updatedAt', '')], 'key': 'ont-e2e', 'warehouse': 'ONT'})['ok'])
        await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        await pg.select_option('#status-filter', 'multicarrier'); await pg.wait_for_timeout(300)
        mc_rows = await pg.evaluate("[...document.querySelectorAll('#orders-body tr[data-order]')].map(r => r.dataset.order)")
        record('Multi-carrier filter shows the split pick list', 'SPK-MC-1' in mc_rows and 'DN-E2E-1' not in mc_rows, mc_rows)
        rt = await pg.text_content('tr[data-order="SPK-MC-1"]') or ''
        record('row shows each carrier on the floor and the one the floor added', '3 carriers' in rt and 'UPS 12 ctn' in rt and 'UPS 1 on floor' in rt and 'FedEx' in rt and 'USPS' in rt and 'added on floor' in rt, rt)
        await pg.screenshot(path=f'{OUT}/intake_multicarrier.png')
        await pg.click('tr[data-order="SPK-MC-1"]'); await pg.wait_for_timeout(300)
        rows1 = await pg.evaluate("[...document.querySelectorAll('#split-rows .sp-carrier')].map(i => i.value)")
        record('editing lists the floor-added carrier so CS can keep it', rows1 == ['UPS', 'FedEx', 'USPS'], rows1)
        await pg.fill('#split-rows tr:nth-child(3) .sp-cartons', '0')
        await pg.fill('#split-rows tr:nth-child(2) .sp-cartons', '8')
        await pg.click('#save-btn'); await pg.wait_for_timeout(1500)
        o = next((x for x in orders_rows() if x.get('Order #') == 'SPK-MC-1'), {})
        record('floor-added carrier saved into the split', o.get('Carrier Split') == 'UPS: 12; FedEx: 8; USPS: 0' and o.get('Carrier') == 'UPS + FedEx + USPS', o)
        # put the board back as it was
        st_r = req({'fn': 'loadBoardState', 'key': 'ont-e2e', 'warehouse': 'ONT'})
        req({'fn': 'saveBoardState', 'args': [json.dumps(board), st_r.get('updatedAt', '')], 'key': 'ont-e2e', 'warehouse': 'ONT'})
        await pg.select_option('#status-filter', 'open')

        # --- Long Amazon VRID: shown short, whole ID on hover, click copies (doesn't open the order) ---
        long_vrid = '9C2AE7F41EC54E2E9059594BF289E1A3'
        req({'fn': 'upsertOrders', 'warehouse': 'ONT', 'key': 'wms-e2e', 'args': [[{'orderNumber': 'DN-VRID-1', 'customer': 'Amazon', 'carrier': 'UPS', 'vrid': long_vrid}], {}]})
        await pg.evaluate("showView('orders')"); await pg.click('#refresh-btn'); await pg.wait_for_timeout(1500)
        await pg.select_option('#status-filter', 'all'); await pg.fill('#search', 'DN-VRID-1'); await pg.dispatch_event('#search', 'input'); await pg.wait_for_timeout(400)
        vb = await pg.evaluate("(() => { const b = document.querySelector('tr[data-order=\"DN-VRID-1\"] .vrid-btn'); const td = b && b.closest('td'); return b ? [b.textContent, b.title, td.scrollWidth <= td.clientWidth + 1] : null; })()")
        record('long VRID shown short (first 8 … last 4) inside its column, whole ID on hover', vb and vb[0] == '9C2AE7F4…E1A3' and long_vrid in vb[1] and vb[2], vb)
        await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        await pg.click('tr[data-order="DN-VRID-1"] .vrid-btn'); await pg.wait_for_timeout(300)
        clip = await pg.evaluate("navigator.clipboard.readText()")
        record('clicking the VRID copies the whole ID and does not open the order', clip == long_vrid and not await pg.is_visible('#view-form'), clip)
        await pg.fill('#search', ''); await pg.dispatch_event('#search', 'input'); await pg.select_option('#status-filter', 'open')

        # --- Import: a pick list with two carriers comes as one row per carrier ------------------
        mc_csv = os.path.join(OUT, 'wms_multicarrier.csv')
        td = time.strftime('%Y-%m-%d')
        with open(mc_csv, 'w', newline='') as f:
            f.write('Delivery No,Ship To Name,Ctns,Plts,ARN,Ship Via,Created Date,Remarks,Picked By,VRID,Order Ready\r\n'
                    f'SPK-IMP-9,Parcel Co,12,1,,UPS,{td},,,,\r\n'
                    f'SPK-IMP-9,Parcel Co,8,1,,FedEx,{td},,,,\r\n'
                    f'SPK-IMP-8,Dup Co,5,1,,UPS,{td},,,,\r\n'
                    f'SPK-IMP-8,Dup Co,6,1,,UPS,{td},,,,\r\n'
                    f'SPK-MC-1,Parcel Co,20,,,UPS,{td},,,,\r\n')
        await pg.click('#tabs button[data-view="import"]'); await pg.wait_for_timeout(200)
        if await pg.is_visible('#imp-back-btn'): await pg.click('#imp-back-btn'); await pg.wait_for_timeout(150)
        await pg.set_input_files('#imp-file', mc_csv); await pg.wait_for_timeout(500)
        await pg.check('input[name=imp-mode][value=upsert]')
        await pg.click('#imp-preview-btn'); await pg.wait_for_timeout(300)
        counts = await pg.get_attribute('#imp-counts', 'data-summary') or ''
        record('import: two rows of one pick list (UPS, FedEx) = 1 new order; same carrier twice = the 2nd row is a problem', counts == '2 new · 1 update · 0 skip · 1 with problems', counts)
        pv_rows = await pg.evaluate("Object.fromEntries(imp.parsed.map(p => [p.o.orderNumber + (p.result === 'error' ? '!' : ''), [p.line, p.result, p.o.carrier || '', p.o.carrierSplit || '', p.o.cartons, p.o.pallets, p.problems.join('; '), p.note]]))")
        record('preview combines them: UPS + FedEx, split UPS: 12; FedEx: 8, 20 cartons, 2 pallets', pv_rows.get('SPK-IMP-9', [])[2:6] == ['UPS + FedEx', 'UPS: 12; FedEx: 8', 20, 2], pv_rows.get('SPK-IMP-9'))
        record('same Order # and same carrier: 2nd row flagged', 'Same Order # and carrier as row' in pv_rows.get('SPK-IMP-8!', [''] * 7)[6] and pv_rows.get('SPK-IMP-8', [''] * 2)[1] == 'new', (pv_rows.get('SPK-IMP-8'), pv_rows.get('SPK-IMP-8!')))
        record('updating a split pick list with a one-carrier row keeps its carriers', pv_rows.get('SPK-MC-1', [''] * 8)[1] == 'update' and pv_rows['SPK-MC-1'][2] == '' and 'Keeps its carriers' in (pv_rows['SPK-MC-1'][7] or ''), pv_rows.get('SPK-MC-1'))
        prev_txt = await pg.text_content('#imp-preview-body') or ''
        record('preview shows "2 carriers" and the split', '2 carriers' in prev_txt and 'UPS: 12 · FedEx: 8' in prev_txt, prev_txt[:300])
        await pg.screenshot(path=f'{OUT}/intake_import_multicarrier.png', full_page=True)
        await pg.click('#imp-go-btn'); await pg.wait_for_timeout(2000)
        rows = {x['Order #']: x for x in orders_rows()}
        i9 = rows.get('SPK-IMP-9', {})
        record('saved: Carrier Split, carrier, totals', i9.get('Carrier Split') == 'UPS: 12; FedEx: 8' and i9.get('Carrier') == 'UPS + FedEx' and i9.get('Cartons') == 20 and i9.get('Pallets') == 2, i9)
        m1 = rows.get('SPK-MC-1', {})
        record('re-import kept SPK-MC-1 carriers and split', m1.get('Carrier Split') == 'UPS: 12; FedEx: 8; USPS: 0' and m1.get('Carrier') == 'UPS + FedEx + USPS', m1)
        record('the duplicate row was not imported (first one was)', rows.get('SPK-IMP-8', {}).get('Cartons') == 5, rows.get('SPK-IMP-8'))
        await pg.evaluate("showView('orders')"); await pg.wait_for_timeout(200)

        await pg.click('#signout-btn'); await pg.wait_for_timeout(150); await pg.click('#confirm-yes'); await pg.wait_for_timeout(300)
        record('sign out clears the name for the next person', await pg.is_visible('#signin') and await pg.input_value('#signin-name') == '')
        record('no page errors', not errs, errs)

        # --- Phone ------------------------------------------------------------------------------
        ph = await b.new_context(viewport={'width': 390, 'height': 844})
        await ph.route('https://script.google.com/**', to_gas)
        pp = await ph.new_page()
        await pp.goto(f'http://127.0.0.1:{SITE_PORT}/intake.html'); await pp.wait_for_timeout(300)
        await pp.fill('#signin-code', 'cs-e2e'); await pp.fill('#signin-name', 'Kim'); await pp.click('#signin-btn'); await pp.wait_for_timeout(1500)
        overflow = await pp.evaluate("document.documentElement.scrollWidth - innerWidth")
        record('phone: page does not scroll sideways', overflow <= 0, overflow)
        await pp.screenshot(path=f'{OUT}/intake_phone.png', full_page=False)
        await pp.click('#new-btn'); await pp.wait_for_timeout(200)
        await pp.screenshot(path=f'{OUT}/intake_phone_form.png', full_page=False)
        await pp.click('#tabs button[data-view="import"]'); await pp.wait_for_timeout(200)
        await pp.set_input_files('#imp-file', csv_path); await pp.wait_for_timeout(600)
        await pp.screenshot(path=f'{OUT}/intake_phone_import.png', full_page=True)
        ov = await pp.evaluate("document.documentElement.scrollWidth - innerWidth")
        record('phone: import matching fits the screen', ov <= 0, ov)
        await b.close()

try:
    asyncio.run(main())
finally:
    gas.terminate(); site.shutdown()
failed = [n for n, ok in results if not ok]
print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
