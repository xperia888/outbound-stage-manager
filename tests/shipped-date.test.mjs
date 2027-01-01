// Run with: node --test tests/
// Loads Code.gs into a sandbox with a fake Orders sheet and tests the Shipped Date field:
// setShippedDates_ (CS / bulk entry) and the staging-board sync that fills it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');

function fakeSheet(rows) {
    const data = rows.map(r => r.slice());
    const range = (row, col, nRows, nCols) => ({
        getValues: () => data.slice(row - 1, row - 1 + nRows).map(r => {
            const out = []; for (let c = 0; c < nCols; c++) out.push(r[col - 1 + c] === undefined ? '' : r[col - 1 + c]); return out;
        }),
        setValues: vals => { vals.forEach((v, i) => { const r = data[row - 1 + i] || (data[row - 1 + i] = []); v.forEach((x, j) => { r[col - 1 + j] = x; }); }); return range(row, col, nRows, nCols); },
        setNumberFormat: () => range(row, col, nRows, nCols),
        setFontWeight: () => range(row, col, nRows, nCols)
    });
    return { data, getRange: range, getLastRow: () => data.length, getName: () => 'Orders', setFrozenRows: () => {} };
}

function load(rows) {
    const sheet = fakeSheet(rows);
    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet, insertSheet: () => sheet }), flush() {} },
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
        PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty() {} }) },
        CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
        Session: { getScriptTimeZone: () => 'UTC' },
        Utilities: { formatDate: (d, tz, f) => d.toISOString().slice(0, 10) },
        ContentService: {}, HtmlService: {}, UrlFetchApp: {}
    };
    vm.createContext(ctx);
    vm.runInContext(code + '\nthis.__api = { ORDER_FIELDS_, setShippedDates_, syncFloorToOrders_ };', ctx);
    return { api: ctx.__api, sheet };
}

function rowsFor(api, orders) {
    const head = api.ORDER_FIELDS_.map(f => f.header);
    return [head, ...orders.map(o => api.ORDER_FIELDS_.map(f => (o[f.key] === undefined ? '' : o[f.key])))];
}

const colOf = (api, key) => api.ORDER_FIELDS_.findIndex(f => f.key === key);

test('Shipped Date is its own column and Ship / Appt Date is renamed Schedule Pickup Date', () => {
    const { api } = load([]);
    const headers = api.ORDER_FIELDS_.map(f => f.header);
    assert.ok(headers.includes('Shipped Date'));
    assert.ok(headers.includes('Schedule Pickup Date'));
    assert.ok(!headers.includes('Ship / Appt Date'));
    // new columns go at the end so old rows stay lined up: only columns added after Shipped Date may follow it
    const ADDED_LATER = ['Carrier Split', 'Combined Into', 'Combined Orders', 'Combine Status',
        'Cancelled At', 'Cancelled By', 'Put Back At', 'Put Back By', 'Put Back Note',
        'Order Ready At', 'Pallets Packed', 'Pallets Final', 'DN #', 'ARN', 'Ship Kind'];
    assert.deepEqual([...headers.slice(headers.indexOf('Shipped Date') + 1)], ADDED_LATER, 'columns are only ever added at the end');
});

test('setShippedDates_ writes Shipped Date only, and skips orders shipped over the staging board', () => {
    const { api: a0 } = load([]);
    const { api, sheet } = load(rowsFor(a0, [
        { orderNumber: 'P1', customer: 'A', shipDate: '2026-12-01' },
        { orderNumber: 'P2', customer: 'A', palletsShipped: 2, shippedDate: '2026-12-03' },
        { orderNumber: 'P3', customer: 'A' }
    ]));
    const r = api.setShippedDates_([{ orderNumber: 'p1', shippedDate: '2026-12-05' }, { orderNumber: 'P2', shippedDate: '2026-12-09' }, { orderNumber: 'NOPE', shippedDate: '2026-12-05' }], { by: 'Test' });
    assert.equal(r.ok, true);
    assert.equal(r.updated, 1);
    assert.deepEqual([...r.skippedBoardShipped], ['P2']);
    assert.deepEqual([...r.notFound], ['NOPE']);
    const sc = colOf(api, 'shippedDate'), pc = colOf(api, 'shipDate');
    assert.equal(sheet.data[1][sc], '2026-12-05');
    assert.equal(sheet.data[1][pc], '2026-12-01', 'schedule pickup date untouched');
    assert.equal(sheet.data[2][sc], '2026-12-03', 'board-shipped order keeps the board date');
    assert.equal(sheet.data[3][sc], '');
});

test('setShippedDates_ rejects a bad date and needs a name', () => {
    const { api } = load([]);
    assert.equal(api.setShippedDates_([{ orderNumber: 'P1', shippedDate: '12/05/2026' }], { by: 'Test' }).ok, false);
    assert.equal(api.setShippedDates_([{ orderNumber: 'P1', shippedDate: '2026-12-05' }], {}).ok, false);
});

test('the staging board fills Shipped Date from the last pallet shipped', () => {
    const { api: a0 } = load([]);
    const { api, sheet } = load(rowsFor(a0, [
        { orderNumber: 'S1', customer: 'A' },
        { orderNumber: 'S2', customer: 'A', shippedDate: '2026-11-30' },
        { orderNumber: 'S3', customer: 'A', shippedDate: '2026-11-29' }
    ]));
    const t = Date.parse('2026-12-08T18:00:00Z');
    api.syncFloorToOrders_({
        S1: { staged: 0, atDock: 0, docks: [], lanes: ['S51'], shipped: 3, firstStagedAt: t - 3600e3, lastShippedAt: t },
        S2: { staged: 2, atDock: 0, docks: [], lanes: ['S52'], shipped: 0, firstStagedAt: t, lastShippedAt: null }
    });
    const sc = colOf(api, 'shippedDate');
    assert.equal(sheet.data[1][sc], '2026-12-08');
    assert.equal(sheet.data[2][sc], '2026-11-30', 'nothing shipped on the board: entered date kept');
    assert.equal(sheet.data[3][sc], '2026-11-29', 'not on the board: entered date kept');
});
