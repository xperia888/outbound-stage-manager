// Run with: node --test tests/
// The Orderflow preview bridge (preview/wms-bridge.js): WMS rows -> Order Intake orders and floor progress,
// and the calls it answers, with fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../preview/wms-bridge.js', import.meta.url), 'utf8');

function load(fetchImpl) {
    const store = {};
    const sandbox = {
        window: {}, URLSearchParams, Date, JSON, Promise,
        localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
        fetch: fetchImpl || (async () => { throw new Error('no fetch'); })
    };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox.window.WMS_BRIDGE;
}

const row = {
    order_no: 'SPK202612190018', kind: 'parcel', dns: ['DN1', 'DN2'], pick_list: 'SPK202612190018', customer: 'ONUS-001',
    customer_name: 'Etekcity', order_type: 'dropship', carrier: 'UPS', scac: 'UPSN', bol_no: null, pro_no: null, vrid: null,
    reference: 'PO1', po: 'PO1', cartons: 3, pallets: 0, released_at: '2026-12-19 10:30:00', release_window: '10:00am-12:00pm',
    ready_date: null, ship_date: null, ship_date_default: '2026-12-20', destination: 'Austin, TX', notes: '', status: 'COMMITTED',
    picker: 'Maria', carriers: { UPS: 1, FedEx: 1 }, floor: { lanes: ['S60'], dock: null, pallets_on_floor: 1, pallets_at_dock: 0, pallets_shipped: 0 },
    shipped_at: null, created_by: 'admin', updated_by: 'admin', created_at: '2026-12-19 09:00:00', updated_at: '2026-12-19 10:31:00'
};

test('a WMS row becomes an Order Intake order', () => {
    const b = load();
    const o = b.toOrder(row);
    assert.equal(o.orderNumber, 'SPK202612190018');
    assert.equal(o.orderType, 'Drop Ship');
    assert.equal(o.status, 'Released');
    assert.equal(o.shipDate, '2026-12-20', 'pickup default when no date is set');
    assert.equal(o.stageLanes, 'S60');
    assert.equal(o.carrierSplit, 'UPS: 1; FedEx: 1');
    assert.equal(b.toOrder({ ...row, order_no: 'DN9', pick_list: 'SPK9' }).pickList, 'SPK9', 'an LTL order keeps the SPK on its paper');
    assert.equal(b.toOrder({ ...row, pick_list: row.order_no }).pickList, '', 'an order named by its pick list does not');
    assert.equal(o.releaseWindow, '10:00am-12:00pm');
    assert.equal(b.toOrder({ ...row, status: 'CANCELED' }).status, 'Cancelled');
});

test('pallets become floor progress per order and carrier', () => {
    const b = load();
    const p = b.progressFrom([
        { order_no: 'dn9', carrier: 'ABF', lane: 'S51', state: 'floor', staged_at: '2026-12-19 08:00:00' },
        { order_no: 'DN9', carrier: 'ABF', lane: 'S52', state: 'floor', staged_at: '2026-12-19 07:00:00' },
        { order_no: 'DN9', carrier: 'ABF', lane: null, state: 'dock', dock: 'D3', staged_at: '2026-12-19 07:30:00' },
        { order_no: 'DN9', carrier: 'ABF', state: 'shipped', staged_at: '2026-12-18 07:00:00', shipped_at: '2026-12-19 11:00:00' }
    ]);
    assert.equal(p.DN9.staged, 3);
    assert.equal(p.DN9.atDock, 1);
    assert.equal(p.DN9.shipped, 1);
    assert.deepEqual([...p.DN9.lanes], ['S51', 'S52']);
    assert.deepEqual([...p.DN9.docks], ['D3']);
    assert.equal(p.DN9.firstStagedAt, Date.parse('2026-12-18T07:00:00Z'), 'WMS times are UTC');
    assert.equal(p.DN9.byCarrier.ABF.staged, 3);
});

test('listOrders leaves out orders not committed yet and sends the key', async () => {
    let seen;
    const b = load(async (url, init) => {
        seen = { url, init };
        return { status: 200, json: async () => ({ success: true, data: [row, { ...row, order_no: 'DN7', status: 'NEW' }] }) };
    });
    const r = await b.call('listOrders', [{ days: 7 }], { key: 'of_x', warehouse: 'CHINO', user: 'Amy' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.orders.map(o => o.orderNumber), ['SPK202612190018']);
    assert.match(seen.url, /^\/api\/orderflow\/orders\?/);
    assert.match(seen.url, /wh=ONUS-Chino/);
    assert.equal(seen.init.headers['X-Orderflow-Key'], 'of_x');
    assert.equal(seen.init.headers['X-Orderflow-User'], 'Amy');
});

test('saving an order only sends the fields that were filled, and new orders are refused', async () => {
    const calls = [];
    const b = load(async (url, init) => {
        calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
        if (url.includes('NEWORDER')) return { status: 422, json: async () => ({ success: false, message: 'NEWORDER is not an order of ONUS-ONT' }) };
        return { status: 200, json: async () => ({ success: true, data: {} }) };
    });
    const r = await b.call('upsertOrders', [[
        { orderNumber: 'DN1', readyDate: '2026-12-21', notes: '', vrid: 'V9', proBol: '' },
        { orderNumber: 'NEWORDER', notes: 'x' },
        { orderNumber: 'DN2', notes: '  ' }
    ]], { key: 'k', warehouse: 'ONT', user: 'Amy' });
    assert.equal(r.updated, 1);
    assert.equal(r.skipped, 1);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].error, /create the order in the WMS/);
    assert.deepEqual(calls[0].body, { ready_date: '2026-12-21', vrid: 'V9' }, 'blank cells never clear a field');
});

test('things the preview does in the WMS answer with a clear message', async () => {
    const b = load();
    for (const fn of ['setOrderStatus', 'deleteOrders', 'wmsSyncShipped']) {
        const r = await b.call(fn, [], { key: 'k', warehouse: 'ONT' });
        assert.equal(r.ok, false);
        assert.match(r.error, /WMS/);
    }
});

test('signed in to the test WMS in this browser: its token is used instead of a key', async () => {
    let headers;
    const b = load(async (url, init) => { headers = init.headers; return { status: 200, json: async () => ({ success: true, data: { wh: 'ONUS-ONT', write: true } }) }; });
    assert.equal(b.hasWmsSession(), false);
    // the sandbox's localStorage is shared with the bridge through load(); set the WMS app's token format (it stores 'Bearer <token>')
    const b2 = (() => {
        const sandbox = {
            window: {}, URLSearchParams, Date, JSON, Promise,
            localStorage: { getItem: k => (k === 'ACCESS-TOKEN' ? JSON.stringify({ value: 'Bearer tok123', expire: Date.now() + 60000 }) : null), setItem() {} },
            fetch: async (url, init) => { headers = init.headers; return { status: 200, json: async () => ({ success: true, data: { wh: 'ONUS-ONT', write: true } }) }; }
        };
        vm.createContext(sandbox);
        vm.runInContext(src, sandbox);
        return sandbox.window.WMS_BRIDGE;
    })();
    assert.equal(b2.hasWmsSession(), true);
    const r = await b2.call('resolveWarehouse', [], { key: b2.SESSION });
    assert.equal(r.warehouse, 'ONT');
    assert.equal(headers.Authorization, 'Bearer tok123');
    assert.equal(headers['X-Orderflow-Key'], undefined);
    assert.ok(b);
});

test('an expired WMS sign-in is dropped so the key sign-in shows', async () => {
    const sandbox = {
        window: {}, URLSearchParams, Date, JSON, Promise,
        localStorage: { getItem: k => (k === 'ACCESS-TOKEN' ? JSON.stringify({ value: 'old', expire: null }) : null), setItem() {} },
        fetch: async () => ({ status: 401, json: async () => ({ success: false, message: 'Sign in' }) })
    };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    const b = sandbox.window.WMS_BRIDGE;
    assert.equal(b.hasWmsSession(), true);
    const r = await b.call('listOrders', [{}], { key: b.SESSION, warehouse: 'ONT' });
    assert.equal(r.unauthorized, true);
    assert.equal(b.hasWmsSession(), false);
});

test('the warehouse comes from the WMS; warehouses Order Intake does not cover are not turned into ONT', async () => {
    let wh = 'ONUS-Chino';
    const b = load(async () => ({ status: 200, json: async () => ({ success: true, data: { wh, write: true } }) }));
    assert.equal((await b.call('resolveWarehouse', [], { key: 'k' })).warehouse, 'CHINO');
    wh = 'ONUS-ONT';
    assert.equal((await b.call('resolveWarehouse', [], { key: 'k' })).warehouse, 'ONT');
    wh = 'ONUS-NJ';
    const r = await b.call('resolveWarehouse', [], { key: 'k' });
    assert.equal(r.warehouse, null);
    assert.equal(r.wmsWarehouse, 'ONUS-NJ');
});

test('pick plan: WMS status times become ISO, an outdated planner is refused, Scan Station steps say the PDA does them', async () => {
    const sent = [];
    const b = load(async (url, init) => {
        sent.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
        if (init.method === 'GET') return { status: 200, json: async () => ({ success: true, data: { plan: { day: '2026-12-19', lists: [] }, plan_updated_at: '2026-12-19 22:00:00',
            settings: null, status: { T1: { s: 'picking', driver: 'Ana', assignedAt: '2026-12-19 21:30:00', pickedAt: '', packedAt: '', pallets: null } } } }) };
        return { status: 200, json: async () => ({ success: true, data: { outdated: true, message: 'This Pick Planner page is out of date.' } }) };
    });
    const p = await b.call('loadPickPlan', [], { key: 'k', warehouse: 'ONT' });
    assert.equal(p.ok, true);
    assert.equal(p.planUpdatedAt, '2026-12-19T22:00:00.000Z');
    assert.equal(p.status.T1.s, 'picking');
    assert.equal(p.status.T1.driver, 'Ana');
    assert.equal(p.status.T1.assignedAt, '2026-12-19T21:30:00.000Z');
    assert.ok(sent[0].url.includes('pick/plan') && sent[0].url.includes('wh=ONUS-ONT'));
    const s = await b.call('savePickPlan', [{ day: '2026-12-19', version: '1.0', lists: [] }, 'Lead'], { key: 'k', warehouse: 'ONT' });
    assert.equal(s.ok, false);
    assert.equal(s.outdated, true);
    assert.equal(sent[1].method, 'PUT');
    assert.deepEqual(sent[1].body.plan.lists, []);
    const st = await b.call('setPickStatus', ['T1', 'picked'], { key: 'k', warehouse: 'ONT' });
    assert.equal(st.ok, false);
    assert.match(st.error, /PDA/);
});

test('staging board: built from WMS lanes and pallets; changes become WMS moves, stagings, ships; refused ones are reported', async () => {
    const calls = [];
    let pallets = [
        { pallet_key: 'SLP-1', slp: true, order_no: 'DN1', lane: 'S01', stacked: false, state: 'floor', dock: null, carrier: 'ABF', staged_at: '2026-12-19 18:00:00' },
        { pallet_key: 'SPK9#1', slp: false, order_no: 'SPK9', lane: 'S02', stacked: false, state: 'floor', dock: null, carrier: 'UPS', staged_at: '2026-12-19 18:00:00' },
        { pallet_key: 'SLP-0', slp: true, order_no: 'DN0', lane: 'S01', stacked: false, state: 'shipped', dock: 'D1', carrier: 'ABF', staged_at: '2026-12-18 18:00:00', shipped_at: '2026-12-19 17:00:00' }
    ];
    const b = load(async (url, init) => {
        const path = url.replace(/^.*\/api\/orderflow\//, '').replace(/\?.*$/, '');
        const body = init.body ? JSON.parse(init.body) : null;
        if (init.method !== 'GET') calls.push([path, body]);
        if (path === 'stage/lanes' && init.method === 'GET') return { status: 200, json: async () => ({ success: true, data: { lanes: [{ code: 'S01', capacity: 8 }, { code: 'S02', capacity: 6, parcel_lane: true }], docks: [{ code: 'D1' }] } }) };
        if (path === 'stage/pallets') return { status: 200, json: async () => ({ success: true, data: pallets }) };
        if (path === 'stage/move' && body.to === 'D1') return { status: 422, json: async () => ({ success: false, message: 'truck pallets go to a dock through Outbound Entry and PDA loading' }) };
        return { status: 200, json: async () => ({ success: true, data: { shipped: 1 } }) };
    });
    const o = { key: 'k', warehouse: 'ONT' };
    const l = await b.call('loadBoardState', [], o);
    const st = JSON.parse(l.stateJson);
    assert.deepEqual(st.columns.map(c => [c.id, c.capacity, !!c.smallParcel]), [['S01', 8, false], ['S02', 6, true]]);
    assert.deepEqual(st.pallets.map(p => p.slp), ['SLP-1', 'SPK9#1']);
    assert.equal(st.shippedPallets[0].slp, 'SLP-0');
    assert.deepEqual(st.docks, ['D1']);

    // move the SLP, ship the parcel pallet, stage 2 new parcel pallets, change a lane capacity
    const next = JSON.parse(l.stateJson);
    next.pallets[0].columnId = 'S02';
    next.shippedPallets.unshift(Object.assign({}, next.pallets[1], { shippedAt: Date.now() }));
    next.pallets.splice(1, 1);
    next.pallets.push({ id: 'new1', slp: 'X1', orderNumber: 'SPK7', columnId: 'S02' }, { id: 'new2', slp: 'X2', orderNumber: 'SPK7', columnId: 'S02' });
    next.columns[0].capacity = 10;
    const s = await b.call('saveBoardState', [JSON.stringify(next), l.updatedAt], o);
    assert.equal(s.ok, true);
    assert.deepEqual(calls.map(c => c[0]), ['stage/lanes/S01', 'stage/move', 'stage/stage-order', 'stage/ship']);
    assert.deepEqual(calls[0][1], { capacity: 10 });
    assert.deepEqual(calls[1][1], { pallets: ['SLP-1'], to: 'S02', stacked: false });
    assert.deepEqual(calls[2][1], { order_no: 'SPK7', pallets: 2, lane: 'S02', stacked: false });
    assert.deepEqual(calls[3][1], { pallets: ['SPK9#1'] });

    // an SLP sent to a dock by hand is refused by the WMS: reported, and the board reloads the WMS state
    calls.length = 0;
    const l2 = await b.call('loadBoardState', [], o);
    const n2 = JSON.parse(l2.stateJson);
    n2.pallets[0].dockNumber = 'D1';
    n2.pallets.push({ id: 'new3', slp: 'SLP-NEW', orderNumber: 'DN5', columnId: 'S01' });
    const s2 = await b.call('saveBoardState', [JSON.stringify(n2), l2.updatedAt], o);
    assert.equal(s2.ok, true);
    assert.equal(s2.refused.length, 2);
    assert.match(s2.refused.join(' '), /SLPs come from PDA packing/);
    assert.match(s2.refused.join(' '), /Outbound Entry/);
    assert.ok(s2.updatedAt.endsWith('-refused'));

    // someone else changed the floor since: conflict with the WMS board
    pallets = pallets.concat([{ pallet_key: 'SLP-2', slp: true, order_no: 'DN2', lane: 'S01', state: 'floor' }]);
    const s3 = await b.call('saveBoardState', [JSON.stringify(n2), 'wms-old'], o);
    assert.equal(s3.conflict, true);
    assert.ok(JSON.parse(s3.stateJson).pallets.some(p => p.slp === 'SLP-2'));
});

test('every backend call of the plugin is handled by the bridge (preview/build.py --check)', async () => {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync('python3', ['preview/build.py', '--check'], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname });
    assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
});
