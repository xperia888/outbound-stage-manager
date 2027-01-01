// Run with: node --test tests/
// Loads the real <script> from index.html into a sandbox with minimal browser stubs,
// then tests the sync, merge and escaping fixes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scriptStart = html.lastIndexOf('<script>');
const scriptEnd = html.indexOf('</script>', scriptStart);   // the app script's own end (help.js is loaded after it)
const appScript = html.slice(scriptStart + '<script>'.length, scriptEnd);

function decodeHtmlAttr(str) {
    return str
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** Fake google.script.run: each server call answers from a queue of responses. */
function createFakeAppsScript() {
    const calls = [];
    const responses = { saveBoardState: [], loadBoardState: [], logScanEvents: [] };
    const respond = (fn, args) => {
        if (fn === 'saveBoardState') return responses.saveBoardState.shift() || { ok: true, updatedAt: `t-save-${calls.length}` };
        if (fn === 'loadBoardState') return responses.loadBoardState.shift() || { ok: true, stateJson: null, updatedAt: null };
        if (fn === 'logScanEvents') return responses.logScanEvents.shift() || { ok: true, loggedIds: args[0].map(e => e.id) };
        if (fn === 'resolveWarehouse') return (responses.resolveWarehouse || []).shift() || { ok: false, unauthorized: true };
        return { ok: false, error: 'unknown' };
    };
    const makeRunner = () => {
        let onSuccess = () => {};
        const runner = {
            withSuccessHandler(fn) { onSuccess = fn; return runner; },
            withFailureHandler() { return runner; },
            api(request) {
                const { fn, args, key, warehouse } = JSON.parse(JSON.stringify(request));
                calls.push({ fn, args, key, warehouse });
                onSuccess(respond(fn, args));
            }
        };
        return runner;
    };
    const google = { script: {} };
    Object.defineProperty(google.script, 'run', { get: makeRunner });
    return { google, calls, responses, respond };
}

function loadApp({ withAppsScript = false, accessCode = 'test-code', cloudApiUrl = '', fetchImpl = null, googleImpl = null, search = '' } = {}) {
    const timers = [];
    const longTimers = []; // e.g. the 25 s request time limit: only fired when a test asks
    const storage = () => {
        const data = new Map();
        return {
            getItem: k => (data.has(k) ? data.get(k) : null),
            setItem: (k, v) => data.set(k, String(v)),
            removeItem: k => data.delete(k)
        };
    };
    const ctx = {
        console: { log() {}, error() {}, warn() {} },
        localStorage: storage(),
        sessionStorage: storage(),
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            documentElement: { clientWidth: 1280 },
            addEventListener() {}
        },
        setTimeout: (fn, ms) => { (ms >= 20000 ? longTimers : timers).push({ fn, ms }); return timers.length + longTimers.length; },
        clearTimeout: () => {},
        setInterval: () => 0,
        requestAnimationFrame: () => 0,
        innerWidth: 1280,
        name: '',
        addEventListener() {},
        JSON, Math, Date, Map, Set, Array, Object, String, Number, Boolean, Promise, Error, URL, URLSearchParams
    };
    ctx.window = ctx;
    if (accessCode) {
        ctx.localStorage.setItem('outbound_access_code_v2', accessCode);
        ctx.localStorage.setItem('outbound_access_code_v2_chino', accessCode);
    }
    if (search) ctx.location = { search, href: `https://example.test/${search}` };
    if (fetchImpl) ctx.fetch = fetchImpl;
    const fake = createFakeAppsScript();
    if (withAppsScript) ctx.google = googleImpl || fake.google;
    vm.createContext(ctx);
    // Tests never talk to the real sheet: CLOUD_API_URL is blank unless a test sets one
    const script = appScript.replace(/const CLOUD_API_URL = '[^']*';/, `const CLOUD_API_URL = ${JSON.stringify(cloudApiUrl)};`);
    vm.runInContext(script, ctx);
    const run = code => vm.runInContext(code, ctx);
    const flushTimers = () => { while (timers.length) timers.shift().fn(); };
    const fireLongTimers = () => { const due = longTimers.splice(0); due.forEach(t => t.fn()); };
    return { ctx, run, flushTimers, fireLongTimers, fake };
}

const pallet = (id, slp, extra = {}) => ({
    id, slp, orderNumber: 'SO-1', columnId: 'col-s51', carrier: '', destination: '',
    dockNumber: '', notes: '', doubleStacked: false, createdAt: 1, history: [], ...extra
});

test('jsArg keeps apostrophes, quotes and backslashes intact in inline handlers', () => {
    const { run } = loadApp();
    const tricky = `Bob's "Fast" Trucking \\ </button>`;
    const attrValue = run(`jsArg(${JSON.stringify(tricky)})`);
    assert.ok(!attrValue.includes('"'), 'raw double quote would end the HTML attribute');
    assert.equal(vm.runInNewContext(decodeHtmlAttr(attrValue)), tricky);
});

test('3-way merge keeps both devices\' changes', () => {
    const { run } = loadApp();
    const base = { columns: [{ id: 'col-s51', name: 'S51', capacity: 8 }], pallets: [pallet('a', 'SLP-A'), pallet('b', 'SLP-B')], shippedPallets: [] };
    // This device: shipped A, scanned C
    const local = { ...base, pallets: [pallet('b', 'SLP-B'), pallet('c', 'SLP-C')], shippedPallets: [{ id: 'a', slp: 'SLP-A', shippedAt: 10 }] };
    // Other device: moved B, scanned D
    const remote = { ...base, pallets: [pallet('a', 'SLP-A'), pallet('b', 'SLP-B', { columnId: 'col-s52' }), pallet('d', 'SLP-D')], shippedPallets: [] };

    const merged = run(`mergeBoardStates(${JSON.stringify(base)}, ${JSON.stringify(local)}, ${JSON.stringify(remote)})`);
    const ids = merged.pallets.map(p => p.id).sort();
    assert.deepEqual(ids, ['b', 'c', 'd']);
    assert.equal(merged.pallets.find(p => p.id === 'b').columnId, 'col-s52', 'unchanged-here pallet takes the other device\'s move');
    assert.deepEqual(merged.shippedPallets.map(s => s.id), ['a']);
});

test('merge: a pallet shipped on another device stays shipped; same SLP scanned twice is kept once', () => {
    const { run } = loadApp();
    const base = { columns: [], pallets: [pallet('a', 'SLP-A')], shippedPallets: [] };
    const local = { ...base, pallets: [pallet('a', 'SLP-A', { notes: 'edited here' }), pallet('x1', 'SLP-X')] };
    const remote = { ...base, pallets: [pallet('x2', 'SLP-X')], shippedPallets: [{ id: 'a', slp: 'SLP-A', shippedAt: 5 }] };

    const merged = run(`mergeBoardStates(${JSON.stringify(base)}, ${JSON.stringify(local)}, ${JSON.stringify(remote)})`);
    assert.deepEqual(merged.pallets.map(p => p.slp), ['SLP-X']);
    assert.deepEqual(merged.shippedPallets.map(s => s.id), ['a']);
});

test('background polling resumes after a debounced save (debounce timer is reset)', () => {
    const { run, flushTimers, fake } = loadApp({ withAppsScript: true });
    run(`saveState()`);
    assert.notEqual(run('cloudSaveDebounceTimer'), null);
    flushTimers();
    assert.equal(run('cloudSaveDebounceTimer'), null);

    const loadsBefore = fake.calls.filter(c => c.fn === 'loadBoardState').length;
    run(`loadState({ isBackgroundPoll: true, silent: true })`);
    const loadsAfter = fake.calls.filter(c => c.fn === 'loadBoardState').length;
    assert.equal(loadsAfter, loadsBefore + 1, 'background poll should reach the server');
});

test('save conflict merges the other device\'s board and re-saves against its version', () => {
    const { run, fake } = loadApp({ withAppsScript: true });
    const baseState = run('JSON.parse(JSON.stringify(appState))');
    run(`lastCloudUpdatedAt = 't-1'; lastSyncedStateJson = ${JSON.stringify(JSON.stringify(baseState))};`);

    // This device scans a new SLP
    run(`appState.pallets.push(${JSON.stringify(pallet('mine', 'SLP-MINE'))})`);
    // Meanwhile another device scanned SLP-THEIRS
    const remoteState = { ...baseState, pallets: [...baseState.pallets, pallet('theirs', 'SLP-THEIRS')] };
    fake.responses.saveBoardState.push(
        { ok: false, conflict: true, stateJson: JSON.stringify(remoteState), updatedAt: 't-2' },
        { ok: true, updatedAt: 't-3' }
    );

    run('executeCloudSaveNow()');

    const saves = fake.calls.filter(c => c.fn === 'saveBoardState');
    assert.equal(saves.length, 2);
    assert.equal(saves[0].args[1], 't-1');
    assert.equal(saves[1].args[1], 't-2', 'second save is based on the other device\'s version');
    const savedSlps = JSON.parse(saves[1].args[0]).pallets.map(p => p.slp);
    assert.ok(savedSlps.includes('SLP-MINE') && savedSlps.includes('SLP-THEIRS'));
    assert.equal(run('lastCloudUpdatedAt'), 't-3');
});

test('scan log: scans and shipments are queued, sent in one batch, then cleared', () => {
    const { run, flushTimers, fake } = loadApp({ withAppsScript: true });
    run(`addSlpToStaging({ slp: 'SLP-LOG1', orderNumber: 'SO-9', columnId: 'col-s52' })`);
    run(`addSlpToStaging({ slp: 'SLP-LOG2', orderNumber: 'SO-9', columnId: 'col-s52', doubleStacked: true })`);
    run(`shipWholeOrder('SO-9')`);
    assert.equal(run('scanLogQueue.length'), 4);

    flushTimers();
    const logCalls = fake.calls.filter(c => c.fn === 'logScanEvents');
    assert.equal(logCalls.length, 1, 'quick scans are batched into one call');
    const events = logCalls[0].args[0];
    assert.deepEqual(events.map(e => `${e.action} ${e.slp}`), ['SCAN SLP-LOG1', 'SCAN SLP-LOG2', 'SHIP SLP-LOG1', 'SHIP SLP-LOG2']);
    assert.equal(events[0].toLane, 'S52');
    assert.equal(events[2].fromLane, 'S52');
    assert.equal(events[1].doubleStacked, true);
    assert.equal(run('scanLogQueue.length'), 0);
    assert.equal(run(`JSON.parse(safeStorageGet(SCAN_LOG_QUEUE_KEY)).length`), 0);
});

test('scan log: events stay queued and are retried when the sheet is unreachable', () => {
    const { run, flushTimers, fake } = loadApp({ withAppsScript: true });
    fake.responses.logScanEvents.push({ ok: false, error: 'Busy — try again' });
    run(`addSlpToStaging({ slp: 'SLP-RETRY', orderNumber: 'SO-7', columnId: 'col-s51' })`);
    run('flushScanLog()');
    assert.equal(run('scanLogQueue.length'), 1, 'kept after a failed send');
    assert.notEqual(run('scanLogFlushTimer'), null, 'retry scheduled');

    flushTimers(); // retry succeeds (default response)
    assert.equal(fake.calls.filter(c => c.fn === 'logScanEvents').length, 2);
    assert.equal(run('scanLogQueue.length'), 0);
});

test('scan log: nothing is queued in Local Mode', () => {
    const { run } = loadApp();
    run(`addSlpToStaging({ slp: 'SLP-LOCAL', orderNumber: 'SO-1', columnId: 'col-s51' })`);
    assert.equal(run('scanLogQueue.length'), 0);
});

function loadCodeGs({ accessCode = 'secret-1', chinoCode = null, testMode = null, extraProps = {}, fetch = null } = {}) {
    const code = readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');
    const sheets = new Map();
    const fetchBatches = [];
    const makeSheet = (sheetName = '') => {
        const rows = [];
        const range = (r, c, nr = 1, nc = 1) => ({
            setValues(vals) {
                vals.forEach((v, i) => {
                    const row = (rows[r - 1 + i] = rows[r - 1 + i] || []);
                    v.forEach((x, j) => { row[c - 1 + j] = x; });
                });
                return this;
            },
            setValue(v) { (rows[r - 1] = rows[r - 1] || [])[c - 1] = v; return this; },
            getValue() { return (rows[r - 1] || [])[c - 1] ?? ''; },
            getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rows[r - 1 + i] || [])[c - 1 + j] ?? '')); },
            clearContent() { for (let i = 0; i < nr; i++) if (rows[r - 1 + i]) rows[r - 1 + i][c - 1] = ''; return this; },
            setNumberFormat() { return this; },
            setFontWeight() { return this; }
        });
        return {
            rows,
            getRange(a, c, nr, nc) {
                if (typeof a !== 'string') return range(a, c, nr, nc);
                const m = /^([A-Z])(\d+)(?::([A-Z])(\d+))?$/.exec(a);
                if (!m) return range(1, 1); // whole-column refs like 'A:A' (formatting only)
                const col = m[1].charCodeAt(0) - 64, row = Number(m[2]);
                const ncols = m[3] ? m[3].charCodeAt(0) - 64 - col + 1 : 1;
                return range(row, col, 1, ncols);
            },
            getLastRow() { return rows.length; },
            deleteRows(start, n) { rows.splice(start - 1, n); },
            setFrozenRows() {},
            getName: () => sheetName,
            copyTo() { const c = makeSheet('Copy of ' + sheetName); rows.forEach(r => c.rows.push((r || []).slice())); return c; },
            setName(n) { sheets.delete(sheetName); sheetName = n; sheets.set(n, this); return this; }
        };
    };
    const cacheStore = new Map();
    const ctx = {
        SpreadsheetApp: {
            getActiveSpreadsheet: () => ({
                getSheetByName: n => sheets.get(n) || null,
                getSheets: () => [...sheets.values()], deleteSheet: x => sheets.delete(x.getName()),
                insertSheet: n => { const s = makeSheet(n); sheets.set(n, s); return s; }
            }),
            flush() {}
        },
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
        CacheService: {
            getScriptCache: () => ({
                getAll: keys => Object.fromEntries(keys.filter(k => cacheStore.has(k)).map(k => [k, cacheStore.get(k)])),
                putAll: obj => Object.entries(obj).forEach(([k, v]) => cacheStore.set(k, v)),
                get: k => (cacheStore.has(k) ? cacheStore.get(k) : null),
                put: (k, v) => cacheStore.set(k, v)
            })
        },
        Session: { getActiveUser: () => ({ getEmail: () => 'lead@example.com' }), getScriptTimeZone: () => 'America/Los_Angeles' },
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: k => (k in extraProps ? extraProps[k] : k === 'ACCESS_CODE' ? accessCode : k === 'ACCESS_CODE_CHINO' ? chinoCode : k === 'TEST_MODE' ? testMode : null),
                setProperty: (k, v) => { extraProps[k] = String(v); },
                deleteProperty: k => { delete extraProps[k]; }
            })
        },
        // fetch(url, options) → { code, body } (a fake WMS for the pull connector)
        UrlFetchApp: {
            fetch: (url, o) => {
                const r = fetch ? fetch(url, o || {}) : { code: 500, body: 'no fake WMS' };
                return { getResponseCode: () => r.code, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
            },
            // Requests sent together: logged as one batch
            fetchAll: reqs => { fetchBatches.push(reqs.map(r => r.url)); return reqs.map(r => ctx.UrlFetchApp.fetch(r.url, r)); }
        },
        Utilities: { base64Encode: t => Buffer.from(String(t)).toString('base64'), formatDate: (d, tz, f) => (f === 'yyyy-MM-dd' ? new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d)) : new Date(d).toISOString()) },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: text => ({ text, setMimeType() { return this; } })
        },
        HtmlService: {},
        Date, JSON, Number, String, Array, Object
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    return { ctx, sheets, fetchBatches };
}

test('Code.gs logScanEvents writes one row per event and skips retried duplicates', () => {
    const { ctx, sheets } = loadCodeGs();
    const evt = (id, action) => ({ id, time: 1763700000000, action, slp: '00884101', orderNumber: 'SO-1', toLane: 'S51' });

    const log = events => ctx.api({ fn: 'logScanEvents', args: [events], key: 'secret-1' });
    const first = log([evt('e1', 'SCAN'), evt('e2', 'MOVE')]);
    assert.equal(first.ok, true);
    assert.deepEqual([...first.loggedIds], ['e1', 'e2']);

    // Retry of e2 (response was lost) plus a new event
    const second = log([evt('e2', 'MOVE'), evt('e3', 'SHIP')]);
    assert.deepEqual([...second.loggedIds], ['e2', 'e3'], 'duplicate is confirmed so the page can drop it');

    const rows = sheets.get('Scan Log').rows;
    assert.equal(rows.length, 4, 'header + 3 events, no duplicate');
    assert.equal(rows[0][0], 'Timestamp');
    assert.deepEqual(rows.slice(1).map(r => r[12]), ['e1', 'e2', 'e3']);
    assert.equal(rows[1][2], '00884101', 'SLP kept as text');
    assert.equal(rows[1][11], 'lead@example.com');
});

test('Code.gs api() requires the access code and only exposes the three board functions', () => {
    const { ctx } = loadCodeGs();
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [], key: 'wrong' }).unauthorized, true);
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [] }).unauthorized, true);
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [], key: 'secret-1' }).ok, true);
    assert.equal(ctx.api({ fn: 'getStateSheet_', args: [], key: 'secret-1' }).ok, false);

    const viaPost = JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'loadBoardState', args: [], key: 'secret-1' }) } }).text);
    assert.equal(viaPost.ok, true, 'GitHub Pages POST reaches the same api()');

    const { ctx: unset } = loadCodeGs({ accessCode: null });
    const res = unset.api({ fn: 'loadBoardState', args: [], key: '' });
    assert.equal(res.ok, false);
    assert.match(res.error, /ACCESS_CODE/);
});

test('GitHub Pages copy syncs through CLOUD_API_URL with the access code', async () => {
    const posts = [];
    const fakeServer = createFakeAppsScript();
    const fetchImpl = async (url, opts) => {
        const req = JSON.parse(opts.body);
        posts.push({ url, contentType: opts.headers['Content-Type'], ...req });
        return { json: async () => fakeServer.respond(req.fn, req.args) };
    };
    const { run } = loadApp({ cloudApiUrl: 'https://script.google.com/macros/s/ABC/exec', fetchImpl });
    assert.equal(run('isAppsScriptAvailable()'), true);

    run(`addSlpToStaging({ slp: 'SLP-PAGES', orderNumber: 'SO-5', columnId: 'col-s51' })`);
    run('executeCloudSaveNow()');
    await new Promise(r => setTimeout(r, 10));

    const save = posts.find(p => p.fn === 'saveBoardState');
    assert.ok(save, 'board saved over fetch');
    assert.equal(save.url, 'https://script.google.com/macros/s/ABC/exec');
    assert.equal(save.key, 'test-code');
    assert.match(save.contentType, /^text\/plain/, 'text/plain avoids a CORS preflight');
    assert.ok(JSON.parse(save.args[0]).pallets.some(p => p.slp === 'SLP-PAGES'));
    assert.equal(run('lastCloudUpdatedAt') !== null, true);
});

test('no access code: the page waits instead of calling the server; a wrong code is cleared', () => {
    const { run, fake } = loadApp({ withAppsScript: true, accessCode: '' });
    run('executeCloudSaveNow()');
    assert.equal(fake.calls.length, 0, 'no request without a code');

    const second = loadApp({ withAppsScript: true, accessCode: 'old-code' });
    second.fake.responses.loadBoardState.push({ ok: false, unauthorized: true });
    second.run(`loadState({ isBackgroundPoll: true, silent: true })`);
    assert.equal(second.run(`safeStorageGet(ACCESS_CODE_KEY)`), '', 'wrong code forgotten so the device asks again');
});

/** Two devices whose google.script.run talks to one real Code.gs (fake sheet). */
function twoDevicesOnOneSheet({ legacyJson = null, legacyAt = '', searchA = '', searchB = '', chinoCode = null } = {}) {
    const server = loadCodeGs({ accessCode: 'test-code', chinoCode });
    if (legacyJson !== null) {
        const legacy = server.ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet('State');
        legacy.rows[0] = [legacyJson, legacyAt];
    }
    const pending = [];
    const googleFor = () => {
        const g = { script: {} };
        Object.defineProperty(g.script, 'run', {
            get() {
                let ok = () => {};
                const r = {
                    withSuccessHandler(f) { ok = f; return r; },
                    withFailureHandler() { return r; },
                    api(req) {
                        const res = JSON.parse(JSON.stringify(server.ctx.api(JSON.parse(JSON.stringify(req)))));
                        pending.push(() => ok(res));
                    }
                };
                return r;
            }
        });
        return g;
    };
    const A = loadApp({ withAppsScript: true, googleImpl: googleFor(), search: searchA });
    const B = loadApp({ withAppsScript: true, googleImpl: googleFor(), search: searchB });
    const settle = () => {
        for (let i = 0; i < 50 && (pending.length || true); i++) {
            while (pending.length) pending.shift()();
            A.flushTimers(); B.flushTimers();
            if (!pending.length) break;
        }
    };
    const slps = d => d.run('appState.pallets.map(p => p.slp).sort().join(",")');
    return { A, B, settle, slps, server };
}

test('two devices converge when the stored board has no timestamp (old State!A1 data)', () => {
    const legacyJson = JSON.stringify({
        columns: [{ id: 'col-s51', name: 'S51', capacity: 8 }, { id: 'col-s52', name: 'S52', capacity: 8 }],
        pallets: [pallet('old', 'SLP-OLD')], shippedPallets: []
    });
    const { A, B, settle, slps } = twoDevicesOnOneSheet({ legacyJson, legacyAt: '' });
    for (const d of [A, B]) { d.run('loadState({ isBackgroundPoll: false, silent: true })'); settle(); }

    A.run(`addSlpToStaging({ slp: 'SLP-FROM-A', orderNumber: 'SO-A', columnId: 'col-s51' })`); settle();
    B.run(`addSlpToStaging({ slp: 'SLP-FROM-B', orderNumber: 'SO-B', columnId: 'col-s52' })`); settle();
    for (let i = 0; i < 3; i++) for (const d of [A, B]) { d.run('loadState({ isBackgroundPoll: true, silent: true })'); settle(); }

    assert.equal(slps(A), 'SLP-FROM-A,SLP-FROM-B,SLP-OLD');
    assert.equal(slps(B), slps(A));
    assert.match(A.run('lastCloudUpdatedAt'), /^\d{4}-\d\d-\d\dT/, 'a real timestamp once a save lands');
});

test('a background load never overwrites scans the sheet has not accepted yet', () => {
    const { A, settle, slps } = twoDevicesOnOneSheet();
    A.run('loadState({ isBackgroundPoll: false, silent: true })'); settle();
    A.run(`lastCloudSaveFailed = true; appState.pallets.push(${JSON.stringify(pallet('unsaved', 'SLP-UNSAVED'))})`);
    A.run('loadState({ isBackgroundPoll: true, silent: true })'); settle();
    assert.ok(slps(A).includes('SLP-UNSAVED'), 'unsaved scan kept');
    assert.equal(A.run('lastCloudSaveFailed'), false, 'the retried save landed');
});

test('no access code: the page asks with its own box, never the browser pop-up', () => {
    const { ctx, run } = loadApp({ withAppsScript: true, accessCode: '' });
    let promptCalls = 0;
    ctx.prompt = () => { promptCalls++; return 'x'; };
    let boxShown = 0;
    run('showAccessCodeBox = () => {}'); // DOM-free stub; count calls through a wrapper below
    ctx.__countBox = () => { boxShown++; };
    run('showAccessCodeBox = () => __countBox()');
    run('loadState({ isBackgroundPoll: false, silent: true })');
    assert.equal(promptCalls, 0);
    assert.equal(boxShown, 1);
});

test('data from an older, different app version in the sheet is replaced, and devices then converge', () => {
    // What the old ONT/CHINO page left in State!A1
    const oldFormat = JSON.stringify({ version: 'v2', facility: 'ONUS-ONT', updatedAt: 1763751769161, detail: 'Staged 4 pallets' });
    const { A, B, settle, slps } = twoDevicesOnOneSheet({ legacyJson: oldFormat, legacyAt: '2026-11-21T19:02:49.161Z' });

    A.run('loadState({ isBackgroundPoll: false, silent: true })'); settle();
    assert.equal(A.run('lastCloudSaveFailed'), false, 'first device replaced the unreadable data');
    assert.match(A.run('lastCloudUpdatedAt'), /^2026|^\d{4}-/, 'real timestamp after the save');

    B.run('loadState({ isBackgroundPoll: false, silent: true })'); settle();
    A.run(`addSlpToStaging({ slp: 'SLP-FROM-A', orderNumber: 'SO-A', columnId: 'col-s52' })`); settle();
    B.run(`addSlpToStaging({ slp: 'SLP-FROM-B', orderNumber: 'SO-B', columnId: 'col-s54' })`); settle();
    for (let i = 0; i < 3; i++) for (const d of [A, B]) { d.run('loadState({ isBackgroundPoll: true, silent: true })'); settle(); }

    assert.ok(slps(A).includes('SLP-FROM-A') && slps(A).includes('SLP-FROM-B'));
    assert.equal(slps(B), slps(A));
    assert.equal(A.run('lastCloudSaveFailed') || B.run('lastCloudSaveFailed'), false);
});

test('Code.gs: each warehouse needs its own access code and has its own tabs', () => {
    const { ctx, sheets } = loadCodeGs({ accessCode: 'ont-code', chinoCode: 'chino-code' });
    const call = (warehouse, key, fn, args = []) => ctx.api({ fn, args, key, warehouse });

    assert.equal(call('CHINO', 'ont-code', 'loadBoardState').unauthorized, true, 'ONT code cannot open CHINO');
    assert.equal(call('ONT', 'chino-code', 'loadBoardState').unauthorized, true, 'CHINO code cannot open ONT');
    assert.equal(call('CHINO', 'chino-code', 'loadBoardState').ok, true);
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [], key: 'ont-code' }).ok, true, 'no warehouse = ONT (older pages)');
    assert.equal(call('NOWHERE', 'ont-code', 'loadBoardState').ok, false);

    const board = JSON.stringify({ columns: [], pallets: [{ id: 'c1', slp: 'SLP-CHINO' }], shippedPallets: [] });
    assert.equal(call('CHINO', 'chino-code', 'saveBoardState', [board, '']).ok, true);
    assert.equal(call('ONT', 'ont-code', 'loadBoardState').stateJson, null, 'ONT board untouched');
    assert.match(call('CHINO', 'chino-code', 'loadBoardState').stateJson, /SLP-CHINO/);
    assert.ok(sheets.has('StateChunks CHINO'), 'CHINO board saved in its own tab');

    call('CHINO', 'chino-code', 'logScanEvents', [[{ id: 'ev1', action: 'SCAN', slp: 'SLP-CHINO' }]]);
    assert.ok(sheets.has('Scan Log CHINO') && !sheets.has('Scan Log'));

    const { ctx: noChino } = loadCodeGs({ accessCode: 'ont-code', chinoCode: null });
    assert.match(noChino.api({ fn: 'loadBoardState', args: [], key: 'x', warehouse: 'CHINO' }).error, /ACCESS_CODE_CHINO/);
});

test('page: ?wh=CHINO opens the Chino board with its own storage and code', () => {
    const { run, fake } = loadApp({ withAppsScript: true, search: '?wh=chino' });
    assert.equal(run('WAREHOUSE_ID'), 'CHINO');
    assert.equal(run('WAREHOUSE_NAME'), 'ONUS-CHINO');
    assert.equal(run('STORAGE_KEY'), 'outbound_pallet_staging_v2_chino');
    assert.equal(run('ACCESS_CODE_KEY'), 'outbound_access_code_v2_chino');
    run('loadState({ isBackgroundPoll: false, silent: true })');
    assert.ok(fake.calls.some(c => c.fn === 'loadBoardState'));
    assert.ok(fake.calls.every(c => c.warehouse === 'CHINO'), 'every request is tagged CHINO');

    const ont = loadApp({ withAppsScript: true });
    assert.equal(ont.run('WAREHOUSE_ID'), 'ONT', 'default stays ONT');
    assert.equal(ont.run('STORAGE_KEY'), 'outbound_pallet_staging_v2', 'ONT keeps its original storage');
});

test('an ONT device and a CHINO device never see each other\'s pallets', () => {
    const { A, B, settle, slps } = twoDevicesOnOneSheet({ searchA: '', searchB: '?wh=CHINO', chinoCode: 'test-code' });
    for (const d of [A, B]) { d.run('loadState({ isBackgroundPoll: false, silent: true })'); settle(); }
    A.run(`addSlpToStaging({ slp: 'SLP-ONT-1', orderNumber: 'SO-1', columnId: 'col-s52' })`); settle();
    B.run(`addSlpToStaging({ slp: 'SLP-CHINO-1', orderNumber: 'SO-2', columnId: 'col-s52' })`); settle();
    for (let i = 0; i < 2; i++) for (const d of [A, B]) { d.run('loadState({ isBackgroundPoll: true, silent: true })'); settle(); }
    assert.ok(slps(A).includes('SLP-ONT-1') && !slps(A).includes('SLP-CHINO-1'));
    assert.ok(slps(B).includes('SLP-CHINO-1') && !slps(B).includes('SLP-ONT-1'));
});

test('Code.gs TEST board: closed unless TEST_MODE is on, and only writes its own tabs', () => {
    const closed = loadCodeGs({ accessCode: 'ont-code', testMode: null });
    const res = closed.ctx.api({ fn: 'loadBoardState', args: [], warehouse: 'TEST' });
    assert.equal(res.ok, false);
    assert.match(res.error, /TEST_MODE/);
    assert.ok(!res.unauthorized, 'not treated as a wrong code');

    const { ctx, sheets } = loadCodeGs({ accessCode: 'ont-code', testMode: 'on' });
    const board = JSON.stringify({ columns: [], pallets: [{ id: 't1', slp: 'SLP-TEST' }], shippedPallets: [] });
    assert.equal(ctx.api({ fn: 'saveBoardState', args: [board, ''], warehouse: 'TEST' }).ok, true, 'no code needed');
    ctx.api({ fn: 'logScanEvents', args: [[{ id: 't-ev', action: 'SCAN', slp: 'SLP-TEST' }]], warehouse: 'TEST' });
    assert.ok(sheets.has('StateChunks TEST') && sheets.has('Scan Log TEST'));
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [], key: 'ont-code' }).stateJson, null, 'ONT untouched');
    assert.equal(ctx.api({ fn: 'loadBoardState', args: [], key: 'wrong', warehouse: 'ONT' }).unauthorized, true, 'ONT still needs its code');
});

test('page ?wh=TEST syncs without asking for a code', () => {
    const { run, fake } = loadApp({ withAppsScript: true, accessCode: '', search: '?wh=TEST' });
    let boxShown = 0;
    run('showAccessCodeBox = () => {}');
    run('loadState({ isBackgroundPoll: false, silent: true })');
    assert.equal(run('WAREHOUSE_NAME'), 'ONUS-TEST');
    assert.ok(fake.calls.length > 0 && fake.calls.every(c => c.warehouse === 'TEST'));
    assert.equal(boxShown, 0);
});


test('over-capacity check counts floor spots (2x pairs = 1 spot) and ignores pallets already in the lane', () => {
    const { run } = loadApp();
    run(`appState.columns = [{ id: 'L1', name: 'L1', capacity: 2 }, { id: 'L2', name: 'L2', capacity: 8 }];
         appState.pallets = [${JSON.stringify(pallet('a', 'SLP-A', { columnId: 'L1' }))}, ${JSON.stringify(pallet('b', 'SLP-B', { columnId: 'L1' }))}];`);
    assert.equal(run(`getOverCapacityInfo('L1', [{ doubleStacked: false }])?.after`), 3, 'third single pallet → 3 of 2');
    assert.equal(run(`getOverCapacityInfo('L2', [{ doubleStacked: false }])`), null, 'fits');
    assert.equal(run(`getOverCapacityInfo('L1', [appState.pallets[0]])`), null, 'a pallet already in the lane is not counted twice');
    run(`appState.pallets = [${JSON.stringify(pallet('c', 'SLP-C', { columnId: 'L1', doubleStacked: true }))}, ${JSON.stringify(pallet('d', 'SLP-D', { columnId: 'L1' }))}];`);
    assert.equal(run(`getOverCapacityInfo('L1', [{ doubleStacked: true }])`), null, '2x pallet pairs with the existing 2x → still 2 spots');
    assert.equal(run(`getOverCapacityInfo('L1', [{ doubleStacked: false }])?.after`), 3);
});

test('quick add into a full lane asks first; "Put it anyway" adds it, cancel does not', () => {
    const { run, ctx } = loadApp();
    run(`appState.columns = [{ id: 'L1', name: 'L1', capacity: 1 }];
         appState.pallets = [${JSON.stringify(pallet('a', 'SLP-A', { columnId: 'L1' }))}];`);
    const fields = { 'quick-scan-location': { value: 'L1' }, 'quick-order-input': { value: 'SO-9', focus() {} }, 'quick-pallet-count': { value: '1', focus() {} }, 'quick-doublestack-chk': { checked: false } };
    ctx.document.getElementById = id => fields[id] || null;
    run(`openConfirmModal = (title, message, onConfirm, okLabel, okColor, onCancel) => { globalThis.__confirm = { title, message, onConfirm, onCancel }; }`);

    run(`handleQuickScanSubmit({ preventDefault() {} })`);
    assert.match(run('__confirm.message'), /L1 would use 2 of 1 floor spots/);
    assert.equal(run(`appState.pallets.some(p => p.orderNumber === 'SO-9')`), false, 'nothing added before answering');
    run('__confirm.onCancel()');
    assert.equal(run(`appState.pallets.some(p => p.orderNumber === 'SO-9')`), false, 'cancel → not added');

    run(`handleQuickScanSubmit({ preventDefault() {} })`);
    run('__confirm.onConfirm()');
    assert.equal(run(`appState.pallets.find(p => p.orderNumber === 'SO-9')?.columnId`), 'L1', '"Put it anyway" → added');
    assert.equal(fields['quick-order-input'].value, '', 'order box cleared for the next shipment');
});

test('shipment: order number + pallet count creates that many pallets, labelled ORDER-01…', () => {
    const { run } = loadApp();
    run(`appState.columns = [{ id: 'L1', name: 'S51', capacity: 8 }, { id: 'L2', name: 'S52', capacity: 8 }];
         appState.pallets = []; appState.shippedPallets = [{ id: 'x', slp: 'SO-41200-02', orderNumber: 'SO-41200' }];`);
    run(`requestAddShipment({ orderNumber: 'so-41200', count: '5', columnId: 'L1', carrier: 'Saia' })`);
    const labels = JSON.parse(run(`JSON.stringify(appState.pallets.map(p => p.slp))`));
    assert.deepEqual(labels, ['SO-41200-03', 'SO-41200-04', 'SO-41200-05', 'SO-41200-06', 'SO-41200-07'], 'numbering continues after shipped pallets');
    assert.equal(run(`appState.pallets.every(p => p.columnId === 'L1' && p.carrier === 'Saia' && p.orderNumber === 'SO-41200')`), true);
    run(`requestAddShipment({ orderNumber: 'SO-41200', count: '2', columnId: 'L1' })`);
    assert.equal(run(`appState.pallets.filter(p => p.columnId === 'L1').length`), 7);
    assert.equal(run(`appState.pallets[6].slp`), 'SO-41200-09');
    assert.equal(run(`appState.pallets[6].carrier`), 'Saia', 'later pallets inherit the carrier');
    assert.equal(run(`requestAddShipment({ orderNumber: '', count: '3', columnId: 'L1' })`), false, 'order number required');
    assert.equal(run(`requestAddShipment({ orderNumber: 'SO-1', count: '0', columnId: 'L1' })`), false, 'count required');
    assert.equal(run(`appState.pallets.length`), 7);
});

test('shipment too big for the lane → offer to spread over the next lanes (skipping lanes with other orders)', () => {
    const { run } = loadApp();
    run(`appState.columns = [{ id: 'c53', name: 'S53', capacity: 8 }, { id: 'c51', name: 'S51', capacity: 8 },
                             { id: 'c52', name: 'S52', capacity: 8 }, { id: 'c54', name: 'S54', capacity: 4 }, { id: 'c55', name: 'S55', capacity: 8 }];
         appState.pallets = [${JSON.stringify(pallet('o1', 'SO-7-01', { columnId: 'c51', orderNumber: 'SO-7' }))},
                             ${JSON.stringify(pallet('o2', 'SO-7-02', { columnId: 'c51', orderNumber: 'SO-7' }))},
                             ${JSON.stringify(pallet('x1', 'X-01', { columnId: 'c53', orderNumber: 'SO-OTHER' }))}];
         openConfirmModal = (title, message, onConfirm, okLabel) => { globalThis.__confirm = { title, message, onConfirm, okLabel }; };`);
    run(`requestAddShipment({ orderNumber: 'SO-7', count: '12', columnId: 'c51' })`);
    assert.equal(run('__confirm.title'), 'S51 has room for 6 of 12 pallets');
    assert.equal(run('__confirm.message'), 'Spread SO-7 over S51 (6), S52 (6)?', 'next lanes in number order');
    assert.equal(run('__confirm.okLabel'), 'Spread over lanes');
    assert.equal(run('appState.pallets.length'), 3, 'nothing added before answering');
    run('__confirm.onConfirm()');
    assert.equal(run(`appState.pallets.filter(p => p.columnId === 'c51').length`), 8);
    assert.equal(run(`appState.pallets.filter(p => p.columnId === 'c52').length`), 6);

    // S53 holds another order → skipped while lanes with room for only this order remain
    run(`requestAddShipment({ orderNumber: 'SO-7', count: '8', columnId: 'c52' })`);
    assert.equal(run('__confirm.message'), 'Spread SO-7 over S52 (2), S54 (4), S55 (2)?');

    // 2x pallets: 2 per floor spot
    run(`appState.pallets = []; globalThis.__confirm = null;`);
    run(`requestAddShipment({ orderNumber: 'SO-8', count: '16', columnId: 'c51', doubleStacked: true })`);
    assert.equal(run('__confirm'), null, '16 double-stacked pallets fit in 8 spots');
    assert.equal(run(`appState.pallets.filter(p => p.columnId === 'c51' && p.doubleStacked).length`), 16);
});

test('merge: same generated label from two devices keeps both pallets; a real SLP twice keeps one', () => {
    const { run } = loadApp();
    const a = [pallet('id-a1', 'SO-5-01', { orderNumber: 'SO-5' }), pallet('id-a2', 'SO-5-02', { orderNumber: 'SO-5' })];
    const b = [pallet('id-b1', 'SO-5-01', { orderNumber: 'SO-5' }), pallet('id-b2', 'SO-5-02', { orderNumber: 'SO-5' }), pallet('id-b3', 'SO-5-03', { orderNumber: 'SO-5' })];
    const dupSlp = [pallet('x1', 'SLP-884101', { orderNumber: 'SO-6' }), pallet('x2', 'SLP-884101', { orderNumber: 'SO-6' })];
    const ab = JSON.parse(run(`JSON.stringify(resolveDuplicatePalletLabels(${JSON.stringify([...a, ...b, ...dupSlp])}))`));
    const ba = JSON.parse(run(`JSON.stringify(resolveDuplicatePalletLabels(${JSON.stringify([...b, ...a, ...dupSlp])}))`));
    const labels = list => Object.fromEntries(list.map(p => [p.id, p.slp]));
    assert.equal(ab.filter(p => p.orderNumber === 'SO-5').length, 5, 'all 5 pallets kept');
    assert.equal(new Set(ab.map(p => p.slp)).size, ab.length, 'labels are unique');
    assert.deepEqual(labels(ab), labels(ba), 'every device ends up with the same labels');
    assert.equal(ab.filter(p => p.slp === 'SLP-884101').length, 1, 'a real barcode scanned twice is kept once');
});

test('built-in demo pallets never come back: new devices start empty and merges drop them', () => {
    const { run } = loadApp();
    assert.equal(run('createInitialDemoState().pallets.length'), 0);
    const demo = pallet('plt-demo-1', 'SLP-884101', { orderNumber: 'SO-40118' });
    const real = pallet('p-1', 'SO-1-01', { orderNumber: 'SO-1' });
    const merged = JSON.parse(run(`JSON.stringify(mergeBoardStates(null, { ...appState, pallets: [${JSON.stringify(demo)}] }, { ...appState, pallets: [${JSON.stringify(real)}] }))`));
    assert.deepEqual(merged.pallets.map(p => p.id), ['p-1']);
});

test('board: lanes in number order; search shows only lanes with a match', () => {
    const { run, ctx } = loadApp();
    const board = { innerHTML: '', className: '', style: {}, classList: { add() {}, remove() {} } };
    const realGet = ctx.document.getElementById;
    ctx.document.getElementById = id => (id === 'staging-board' ? board : realGet(id));
    run(`appState.columns = [{ id: 'c62', name: 'S62', capacity: 8 }, { id: 'c30', name: 'S30', capacity: 8 }, { id: 'c51', name: 'S51', capacity: 8 }, { id: 'c5', name: 'S5', capacity: 8 }];
         appState.pallets = [${JSON.stringify(pallet('a', 'SO-1-01', { columnId: 'c51', orderNumber: 'SO-1', carrier: 'Saia' }))},
                             ${JSON.stringify(pallet('b', 'SO-2-01', { columnId: 'c62', orderNumber: 'SO-2', carrier: 'Estes Express' }))}];
         searchQuery = ''; selectedCarrierFilter = ''; renderBoard();`);
    assert.deepEqual(JSON.parse(run('JSON.stringify(appState.columns.map(c => c.name))')), ['S5', 'S30', 'S51', 'S62']);
    run(`const zoneCols = appState.columns.slice(); appState.columns = [{ id: 'w1', name: 'W05.100', capacity: 4 }, { id: 'n1', name: 'N09.12', capacity: 12 },
         { id: 'w2', name: 'W05.89', capacity: 4 }, ...zoneCols, { id: 'n2', name: 'N09.5', capacity: 4 }, { id: 'w3', name: 'W06.61', capacity: 4 }];
         sortColumnsByLaneNumber(appState.columns);`);
    assert.deepEqual(JSON.parse(run('JSON.stringify(appState.columns.map(c => c.name))')),
        ['S5', 'S30', 'S51', 'S62', 'N09.5', 'N09.12', 'W05.89', 'W05.100', 'W06.61'], 'S lanes first, then zones in order');
    run(`appState.columns = appState.columns.filter(c => /^S/.test(c.name));`);
    const lanesIn = () => [...board.innerHTML.matchAll(/id="lane-card-([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(lanesIn(), ['c5', 'c30', 'c51', 'c62']);
    run(`searchQuery = 'estes'; renderBoard();`);
    assert.deepEqual(lanesIn(), ['c62'], 'carrier search → only that lane');
    run(`searchQuery = 'so-1'; renderBoard();`);
    assert.deepEqual(lanesIn(), ['c51'], 'order search → only that lane');
    run(`searchQuery = 's30'; renderBoard();`);
    assert.deepEqual(lanesIn(), ['c30'], 'lane name still finds the (empty) lane');
    run(`searchQuery = 'nothing-here'; renderBoard();`);
    assert.match(board.innerHTML, /No lane has a pallet matching/);
});

test('delete order: asks first, then removes only that order (not shipped) and logs REMOVE', () => {
    const { run } = loadApp();
    run(`appState.columns = [{ id: 'c51', name: 'S51', capacity: 8 }, { id: 'c52', name: 'S52', capacity: 8 }];
         appState.pallets = [${JSON.stringify(pallet('a', 'SO-1-01', { columnId: 'c51', orderNumber: 'SO-1' }))},
                             ${JSON.stringify(pallet('b', 'SO-1-02', { columnId: 'c52', orderNumber: 'SO-1' }))},
                             ${JSON.stringify(pallet('c', 'SO-2-01', { columnId: 'c51', orderNumber: 'SO-2' }))}];
         appState.shippedPallets = [];
         globalThis.__logged = []; logScanEvent = (action, p) => __logged.push(action + ':' + p.slp);
         openConfirmModal = (title, message, onConfirm, okLabel) => { globalThis.__confirm = { title, message, onConfirm, okLabel }; };`);
    run(`confirmDeleteWholeOrder('so-1')`);
    assert.equal(run('__confirm.title'), 'Delete Order SO-1?');
    assert.match(run('__confirm.message'), /all 2 pallet\(s\) of SO-1 from S51, S52/);
    assert.equal(run('appState.pallets.length'), 3, 'nothing removed before confirming');
    run('__confirm.onConfirm()');
    assert.deepEqual(JSON.parse(run('JSON.stringify(appState.pallets.map(p => p.slp))')), ['SO-2-01']);
    assert.equal(run('appState.shippedPallets.length'), 0, 'not logged as shipped');
    assert.deepEqual(JSON.parse(run('JSON.stringify(__logged)')), ['REMOVE:SO-1-01', 'REMOVE:SO-1-02']);
});

test('order picker: lists released intake orders with pallets left, oldest first; carrier comes from intake', () => {
    const { run } = loadApp();
    run(`appState.columns = [{ id: 'c51', name: 'S51', capacity: 8 }, { id: 'c52', name: 'S52', capacity: 8 }];
         appState.pallets = [${JSON.stringify(pallet('a', 'DN1-01', { columnId: 'c51', orderNumber: 'DN1' }))},
                             ${JSON.stringify(pallet('b', 'DN1-02', { columnId: 'c51', orderNumber: 'DN1' }))},
                             ${JSON.stringify(pallet('c', 'DN3-01', { columnId: 'c52', orderNumber: 'DN3' }))}];
         appState.shippedPallets = [{ id: 's', slp: 'DN1-03', orderNumber: 'DN1', shippedAt: 1 }];
         intakeOrders = [
            { orderNumber: 'dn1', customer: 'Acme', pallets: 6, carrier: 'Saia', destination: 'Phoenix', status: 'Released', releasedAt: '2026-11-24T10:00:00Z' },
            { orderNumber: 'DN2', customer: 'Beta', pallets: 2, carrier: 'Estes Express', status: 'Released', releasedAt: '2026-11-24T08:00:00Z' },
            { orderNumber: 'DN3', customer: 'Done', pallets: 1, status: 'Released', releasedAt: '2026-11-24T07:00:00Z' },
            { orderNumber: 'DN4', customer: 'No count', pallets: null, status: 'Released', releasedAt: '2026-11-24T09:00:00Z' },
            { orderNumber: 'DN5', customer: 'Gone', pallets: 3, status: 'Cancelled', releasedAt: '2026-11-24T06:00:00Z' }
         ];
         intakeOrdersLoadedAt = Date.now();`);
    const list = JSON.parse(run('JSON.stringify(availableIntakeOrders().map(o => [o.orderNumber, o.remaining]))'));
    assert.deepEqual(list, [['DN2', 2], ['DN4', null], ['DN1', 3]], 'fully staged and cancelled orders are left out');

    run(`openConfirmModal = (t, m, ok) => ok();`);
    run(`requestAddShipment({ orderNumber: 'DN2', count: '2', columnId: 'c52' })`);
    assert.equal(run(`appState.pallets.filter(p => p.orderNumber === 'DN2' && p.carrier === 'Estes Express').length`), 2);
    assert.deepEqual(JSON.parse(run('JSON.stringify(availableIntakeOrders().map(o => o.orderNumber))')), ['DN4', 'DN1'], 'DN2 drops off once staged');
    run(`requestAddShipment({ orderNumber: 'DN1', count: '1', columnId: 'c51', carrier: 'Own carrier' })`);
    assert.equal(run(`appState.pallets.filter(p => p.orderNumber === 'DN1').pop().carrier`), 'Own carrier', 'a carrier typed on the floor wins');
});

test('Code.gs resolveWarehouse: the code says which warehouse it opens', () => {
    const { ctx } = loadCodeGs({ accessCode: 'ont-code', chinoCode: 'chino-code', testMode: 'on' });
    const r = key => JSON.parse(JSON.stringify(ctx.api({ fn: 'resolveWarehouse', key })));
    assert.deepEqual(r('ont-code'), { ok: true, warehouse: 'ONT', role: 'floor' });
    assert.deepEqual(r('chino-code'), { ok: true, warehouse: 'CHINO', role: 'floor' });
    assert.equal(r('nope').unauthorized, true);
    assert.equal(r('').unauthorized, true);
    assert.equal(r('test-mode').unauthorized, true, 'TEST is never chosen by a code');
});

test('page: entering the Chino code on the ONT page saves it for Chino and switches warehouse', () => {
    const { run, ctx, fake } = loadApp({ withAppsScript: true, accessCode: '' });
    fake.responses.resolveWarehouse = [{ ok: true, warehouse: 'CHINO' }];
    run(`switchWarehouse = id => { globalThis.__switchedTo = id; }; showToast = () => {};`);
    const calls = [];
    run(`resolveWarehouseFromCode('chino-code', { onWarehouse: id => openWarehouseWithCode(id, 'chino-code'), onRejected() {}, onOffline() {} })`);
    assert.equal(run('__switchedTo'), 'CHINO');
    assert.equal(ctx.localStorage.getItem('outbound_access_code_v2_chino'), 'chino-code', 'code saved for Chino');
    assert.equal(ctx.localStorage.getItem('outbound_access_code_v2') || '', '', 'not saved as the ONT code');
    const lookup = fake.calls.find(c => c.fn === 'resolveWarehouse');
    assert.equal(lookup.key, 'chino-code');
});

test('page: an unknown code is rejected in the box and nothing is saved', () => {
    const { run, ctx, fake } = loadApp({ withAppsScript: true, accessCode: '' });
    fake.responses.resolveWarehouse = [{ ok: false, unauthorized: true }];
    run(`resolveWarehouseFromCode('bad', { onWarehouse() { globalThis.__r = 'opened'; }, onRejected() { globalThis.__r = 'rejected'; }, onOffline() { globalThis.__r = 'offline'; } })`);
    assert.equal(run('__r'), 'rejected');
    assert.equal(ctx.localStorage.getItem('outbound_access_code_v2') || '', '');
});

test('page: an older server without the lookup uses the code for the warehouse on screen', () => {
    const { run, fake } = loadApp({ withAppsScript: true, accessCode: '' });
    fake.responses.resolveWarehouse = [{ ok: false, error: 'Unknown request: resolveWarehouse' }];
    run(`resolveWarehouseFromCode('x', { onWarehouse: id => { globalThis.__r = id; }, onRejected() {}, onOffline() {} })`);
    assert.equal(run('__r'), 'ONT');
});

test('a request Google never answers times out, and syncing recovers instead of staying stuck', () => {
    // google.script.run that never calls back (a stalled request)
    const hanging = { script: {} };
    Object.defineProperty(hanging.script, 'run', {
        get() { const r = { withSuccessHandler() { return r; }, withFailureHandler() { return r; }, api() { /* never answers */ } }; return r; }
    });
    const { run, fireLongTimers } = loadApp({ withAppsScript: true, googleImpl: hanging });
    run('loadState({ isBackgroundPoll: false, silent: true })');
    assert.equal(run('isCloudLoadInFlight'), true, 'waiting on the stalled request');
    fireLongTimers(); // 25 s pass
    assert.equal(run('isCloudLoadInFlight'), false, 'time limit released the load');

    run('executeCloudSaveNow()');
    assert.equal(run('isCloudSaveInFlight'), true);
    fireLongTimers();
    assert.equal(run('isCloudSaveInFlight'), false, 'time limit released the save');
    assert.equal(run('lastCloudSaveFailed'), true, 'reported as a failed save, so it is retried');
});

test('a late answer after the time limit is ignored (no double handling)', () => {
    let answer = null;
    const slow = { script: {} };
    Object.defineProperty(slow.script, 'run', {
        get() { let ok = () => {}; const r = { withSuccessHandler(f) { ok = f; return r; }, withFailureHandler() { return r; }, api() { answer = ok; } }; return r; }
    });
    const { run, fireLongTimers } = loadApp({ withAppsScript: true, googleImpl: slow });
    run(`globalThis.__calls = 0; callCloud('loadBoardState', [], () => { __calls++; }, () => { __calls += 10; })`);
    fireLongTimers();
    answer({ ok: true });
    assert.equal(run('__calls'), 10, 'only the timeout was handled');
});

test('merge keeps docks and carriers added on either device', () => {
    const { run } = loadApp();
    const base = { columns: [], pallets: [], shippedPallets: [], docks: ['DOCK-01', 'DOCK-02'], carriers: ['FedEx'] };
    const local = { ...base, docks: ['DOCK-01', 'DOCK-02', 'DOCK-13'], carriers: ['FedEx', 'Saia'] };
    const remote = { ...base, docks: ['DOCK-01', 'DOCK-02', 'DOCK-14'], carriers: ['FedEx'] };
    const m = run(`JSON.stringify(mergeBoardStates(${JSON.stringify(base)}, ${JSON.stringify(local)}, ${JSON.stringify(remote)}))`);
    const merged = JSON.parse(m);
    assert.deepEqual(merged.docks, ['DOCK-01', 'DOCK-02', 'DOCK-14', 'DOCK-13']);
    assert.deepEqual(merged.carriers, ['FedEx', 'Saia']);

    const removed = JSON.parse(run(`JSON.stringify(mergeBoardStates(${JSON.stringify(base)}, ${JSON.stringify({ ...base, docks: ['DOCK-01'] })}, ${JSON.stringify(remote)}))`));
    assert.deepEqual(removed.docks, ['DOCK-01', 'DOCK-14'], 'a dock removed on this device stays removed');

    const noBase = JSON.parse(run(`JSON.stringify(mergeBoardStates(null, ${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));
    assert.ok(noBase.docks.includes('DOCK-13') && noBase.docks.includes('DOCK-14'), 'never-synced device: keep both sides');
});


// ---------------------------------------------------------------------------------------------
// Order intake (Orders tab)
// ---------------------------------------------------------------------------------------------
function intakeGs({ autoName = true } = {}) {
    const gs = loadCodeGs({ extraProps: { CS_CODE: 'cs-1', WMS_API_KEY: 'wms-key-1', CS_CODE_CHINO: 'cs-chino', ACCESS_CODE_CHINO: 'chino-1' } });
    if (autoName) {
        // The page always sends the user's name; tests that don't care about names get "Tester"
        const api = gs.ctx.api;
        gs.ctx.api = req => (req.fn === 'upsertOrders'
            ? api({ ...req, args: [req.args[0], { enteredBy: 'Tester', ...(req.args[1] || {}) }] })
            : api(req));
    }
    return gs;
}

test('orders: FRD date (readyDate) is saved, updated and listed', () => {
    const { ctx } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    assert.equal(call('upsertOrders', [[{ orderNumber: 'R1', customer: 'Acme', readyDate: '2026-11-27', shipDate: '2026-11-28' }]]).inserted, 1);
    assert.equal(call('listOrders', []).orders.find(o => o.orderNumber === 'R1').readyDate, '2026-11-27');
    call('upsertOrders', [[{ orderNumber: 'R1', readyDate: '2026-11-29' }]], 'wms-key-1');
    const r1 = call('listOrders', []).orders.find(o => o.orderNumber === 'R1');
    assert.equal(r1.readyDate, '2026-11-29', 'the WMS can update it too');
    assert.equal(r1.shipDate, '2026-11-28', 'other fields kept');
});

test('orders: a name is required to create, import or cancel; Created By is kept from the first save', () => {
    const { ctx } = intakeGs({ autoName: false });
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const noName = call('upsertOrders', [[{ orderNumber: 'N1', customer: 'Acme' }]]);
    assert.equal(noName.ok, false);
    assert.equal(noName.needName, true);
    assert.equal(call('upsertOrders', [[{ orderNumber: 'N1', customer: 'Acme', enteredBy: '  ' }], { enteredBy: '' }]).needName, true, 'blank names do not count');
    assert.equal(call('upsertOrders', [[{ orderNumber: 'N1', customer: 'Acme' }], { enteredBy: 'Amy' }]).inserted, 1, 'batch-level name');
    assert.equal(call('upsertOrders', [[{ orderNumber: 'N2', customer: 'Acme', enteredBy: 'Bo' }]]).inserted, 1, 'per-order name');
    assert.equal(call('upsertOrders', [[{ orderNumber: 'N1', pallets: 4 }], { enteredBy: 'Cy' }]).updated, 1);
    assert.equal(call('upsertOrders', [[{ orderNumber: 'W1', customer: 'Feed' }]], 'wms-key-1').inserted, 1, 'the WMS key needs no name');
    assert.equal(call('setOrderStatus', ['N2', 'Cancelled', '']).needName, true);
    const list = call('listOrders', []).orders;
    const n1 = list.find(o => o.orderNumber === 'N1');
    assert.equal(n1.createdBy, 'Amy', 'created by the first person');
    assert.equal(n1.enteredBy, 'Cy', 'entered by the last person to save');
    assert.equal(list.find(o => o.orderNumber === 'N2').createdBy, 'Bo');
    assert.equal(list.find(o => o.orderNumber === 'W1').createdBy, '');
});

test('orders: CS code and WMS key reach only the order functions; WMS key is not a sign-in code', () => {
    const { ctx } = intakeGs();
    const call = (fn, key, args = [], warehouse) => ctx.api({ fn, key, args, warehouse });
    assert.equal(call('listOrders', 'cs-1').ok, true);
    assert.equal(call('loadBoardState', 'cs-1').unauthorized, true, 'CS code cannot read the board');
    assert.equal(call('saveBoardState', 'cs-1', ['{}', null]).unauthorized, true);
    assert.equal(call('orderProgress', 'cs-1').ok, true);
    assert.equal(call('upsertOrders', 'wms-key-1', [[{ orderNumber: 'A1', customer: 'Acme' }]]).ok, true);
    assert.equal(call('orderProgress', 'wms-key-1').unauthorized, true, 'WMS key only pushes/lists orders');
    assert.equal(call('listOrders', 'cs-1', [], 'CHINO').unauthorized, true, 'ONT CS code does not open Chino');
    assert.equal(call('listOrders', 'cs-chino', [], 'CHINO').ok, true);
    assert.equal(call('listOrders', 'secret-1').ok, true, 'floor code can do everything');
    const r = JSON.parse(JSON.stringify(ctx.api({ fn: 'resolveWarehouse', key: 'cs-chino' })));
    assert.deepEqual(r, { ok: true, warehouse: 'CHINO', role: 'cs' });
    assert.equal(ctx.api({ fn: 'resolveWarehouse', key: 'wms-key-1' }).ok, false);
});

test('orders: upsert adds, updates only the fields sent, validates, and keeps history on cancel', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'cs-1', args })));
    const first = call('upsertOrders', [[
        { orderNumber: ' dn2611190307 ', customer: 'Acme Corp', cartons: '1,200', pallets: 16, refType: 'ARN#', reference: 'ARN-889', orderType: 'LTL', carrier: 'Saia', enteredBy: 'Amy' },
        { orderNumber: 'DN2', customer: 'Beta', releasedAt: '2026-11-24T15:30:00Z', pallets: 'x' },
        { orderNumber: '', customer: 'No number' },
        { orderNumber: 'DN3', cartons: 5 }
    ], { source: 'Manual' }]);
    assert.equal(first.inserted, 1);
    assert.deepEqual(first.errors.map(e => e.error), ['Pallets must be a whole number', 'Order # is missing', 'Customer is missing']);

    // WMS import of the same order with only some columns: carrier stays, pallets updated
    const second = call('upsertOrders', [[{ orderNumber: 'DN2611190307', pallets: 18, cartons: '' }], { source: 'WMS import' }]);
    assert.deepEqual([second.inserted, second.updated], [0, 1]);
    const skip = call('upsertOrders', [[{ orderNumber: 'DN2611190307', pallets: 1 }], { mode: 'insertOnly' }]);
    assert.equal(skip.skipped, 1);

    let o = call('listOrders', [{ days: 0 }]).orders[0];
    assert.equal(o.orderNumber, 'DN2611190307');
    assert.equal(o.pallets, 18);
    assert.equal(o.cartons, null, 'blank sent → cleared');
    assert.equal(o.carrier, 'Saia', 'not sent → kept');
    assert.equal(o.status, 'Released');
    assert.equal(o.source, 'Manual');
    assert.ok(o.releasedAt, 'release time defaults to now');

    assert.equal(call('setOrderStatus', ['dn2611190307', 'cancelled', 'Amy']).order.status, 'Cancelled');
    o = call('listOrders', [{ days: 0 }]).orders[0];
    assert.equal(o.status, 'Cancelled');
    const rows = sheets.get('Orders').rows;
    assert.equal(rows.length, 2, 'header + 1 order, nothing deleted');
    assert.equal(rows[0][0], 'Order #');
    assert.equal(call('upsertOrders', [[{ orderNumber: 'A', customer: 'x' }, { orderNumber: 'a', customer: 'y' }]]).errors[0].error.startsWith('Order # appears twice'), true);
});

test('orders: Picker and VRID are saved; an older Orders tab gets the new headers added at the end', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'cs-1', args })));
    // An Orders tab created before Picker/VRID existed (19 columns)
    const oldHeaders = ['Order #', 'Customer', 'Released to Warehouse', 'Cartons', 'Pallets', 'Reference Type', 'Reference', 'Order Type',
        'Carrier', 'SCAC', 'PRO / BOL', 'Ship / Appt Date', 'Destination', 'Notes', 'Status', 'Source', 'Entered By', 'Created', 'Updated'];
    const ss = ctx.SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.insertSheet('Orders');
    sheet.getRange(1, 1, 1, oldHeaders.length).setValues([oldHeaders]);
    sheet.getRange(2, 1, 1, oldHeaders.length).setValues([['OLD-1', 'Old Co', '', 3, 2, '', '', '', 'Saia', '', '', '', '', '', 'Released', 'Manual', '', '', '']]);
    const r = call('upsertOrders', [[{ orderNumber: 'NEW-1', customer: 'New Co', picker: 'Jose', vrid: '115XYZ7AB' }, { orderNumber: 'OLD-1', vrid: 'VR-9' }]]);
    assert.deepEqual([r.inserted, r.updated], [1, 1]);
    const rows = sheets.get('Orders').rows;
    assert.deepEqual(rows[0].slice(19, 21), ['Picker', 'VRID']);
    assert.equal(rows[1][8], 'Saia', 'old row stays lined up');
    const list = call('listOrders', [{ days: 0 }]).orders;
    assert.equal(list.find(o => o.orderNumber === 'NEW-1').picker, 'Jose');
    assert.equal(list.find(o => o.orderNumber === 'OLD-1').vrid, 'VR-9');
});

test('import templates: saved per warehouse, replaced by name, listed A→Z, deleted; WMS key cannot use them', () => {
    const { ctx } = intakeGs();
    const call = (fn, args, key = 'cs-1', warehouse) => JSON.parse(JSON.stringify(ctx.api({ fn, key, args, warehouse })));
    const t1 = { mapping: { orderNumber: ['Delivery No'], destination: ['City', 'State'] }, defaults: { refType: 'ARN#' }, headerRow: 3, sheetName: 'Orders' };
    assert.equal(call('saveImportTemplate', ['  Amazon   VRID report ', t1, 'Amy']).name, 'Amazon VRID report');
    assert.equal(call('saveImportTemplate', ['Daily WMS', { mapping: { orderNumber: ['Order'] } }, 'Bo']).ok, true);
    const again = call('saveImportTemplate', ['amazon vrid REPORT', Object.assign({}, t1, { headerRow: 1 }), 'Amy']);
    assert.equal(again.replaced, true, 'same name (any case) replaces');
    let list = call('listImportTemplates', []).templates;
    assert.deepEqual(list.map(x => x.name), ['amazon vrid REPORT', 'Daily WMS']);
    assert.equal(list[0].template.headerRow, 1);
    assert.deepEqual(list[0].template.mapping.destination, ['City', 'State']);
    assert.equal(list[0].updatedBy, 'Amy');
    assert.equal(call('saveImportTemplate', ['', {}]).ok, false, 'name required');
    assert.equal(call('listImportTemplates', [], 'cs-chino', 'CHINO').templates.length, 0, 'Chino has its own templates');
    assert.equal(call('listImportTemplates', [], 'wms-key-1').unauthorized, true);
    assert.equal(call('deleteImportTemplate', ['Daily wms']).ok, true);
    list = call('listImportTemplates', []).templates;
    assert.deepEqual(list.map(x => x.name), ['amazon vrid REPORT']);
    assert.equal(call('deleteImportTemplate', ['nope']).ok, false);
});

test('orders: stage lanes from the board are written into the Orders tab by Order #', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const save = state => ctx.api({ fn: 'saveBoardState', key: 'secret-1', args: [JSON.stringify(state), null] });
    // No Orders tab yet: saving the board must not create one
    save({ columns: [], pallets: [] });
    assert.equal(sheets.has('Orders'), false);

    call('upsertOrders', [[{ orderNumber: 'DN1', customer: 'A' }, { orderNumber: 'DN2', customer: 'B' }]]);
    const cols = [{ id: 'c52', name: 'S52' }, { id: 'c51', name: 'S51' }, { id: 'w', name: 'W05.90' }];
    save({ columns: cols, pallets: [
        { id: 'p1', orderNumber: 'dn1', columnId: 'c52', dockNumber: 'DOCK-03' },
        { id: 'p2', orderNumber: 'DN1', columnId: 'c51', dockNumber: '' },
        { id: 'p3', orderNumber: 'DN1', columnId: 'w', dockNumber: '' }
    ], shippedPallets: [] });
    let o = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(x => [x.orderNumber, x]));
    assert.equal(o.DN1.stageLanes, 'S51, S52, W05.90');
    assert.equal(o.DN1.dock, 'D3');
    assert.equal(o.DN1.palletsOnFloor, 3);
    assert.equal(o.DN1.palletsShipped, 0);
    assert.ok(o.DN1.floorUpdatedAt);
    assert.equal(o.DN2.stageLanes, '', 'not on the floor');
    assert.equal(o.DN2.palletsOnFloor, null);

    // Everything ships: lanes kept for history, counts updated
    save({ columns: cols, pallets: [], shippedPallets: [{ id: 's1', orderNumber: 'DN1' }, { id: 's2', orderNumber: 'DN1' }, { id: 's3', orderNumber: 'DN1' }] });
    o = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(x => [x.orderNumber, x]));
    assert.deepEqual([o.DN1.stageLanes, o.DN1.dock, o.DN1.palletsOnFloor, o.DN1.palletsShipped], ['S51, S52, W05.90', '', 0, 3]);

    // An order entered after the floor already staged it gets its lanes right away
    save({ columns: cols, pallets: [{ id: 'p9', orderNumber: 'DN9', columnId: 'c51' }], shippedPallets: [] });
    call('upsertOrders', [[{ orderNumber: 'DN9', customer: 'Late entry' }]]);
    o = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(x => [x.orderNumber, x]));
    assert.equal(o.DN9.stageLanes, 'S51');
    assert.deepEqual(sheets.get('Orders').rows[0].slice(-26), ['Stage Lanes', 'Dock', 'Pallets On Floor', 'Pallets Shipped', 'Floor Updated', 'Created By', 'FRD Date', 'Release Window', 'WMS Status', 'WMS Shipped', 'Shipped Date', 'Carrier Split', 'Combined Into', 'Combined Orders', 'Combine Status', 'Cancelled At', 'Cancelled By', 'Put Back At', 'Put Back By', 'Put Back Note', 'Order Ready At', 'Pallets Packed', 'Pallets Final', 'DN #', 'ARN', 'Ship Kind']);
});

test('reports: floor history from the Scan Log per order, activity in range, floor orders missing from intake', () => {
    const { ctx } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const day = Date.parse('2026-11-24T08:00:00Z');
    const H = 3600000;
    call('upsertOrders', [[
        { orderNumber: 'DN1', customer: 'Acme', pallets: 2, releasedAt: new Date(day).toISOString() },
        { orderNumber: 'DN2', customer: 'Beta', pallets: 3, releasedAt: new Date(day + 2 * H).toISOString() },
        { orderNumber: 'OLD', customer: 'Gone', pallets: 1, releasedAt: new Date(day - 30 * 24 * H).toISOString() }
    ]]);
    const ev = (id, h, action, slp, ord, toLane = '', dock = '') => ({ id, time: day + h * H, action, slp, orderNumber: ord, toLane, dockNumber: dock });
    ctx.api({ fn: 'logScanEvents', key: 'secret-1', args: [[
        ev('e1', 1, 'SCAN', 'DN1-01', 'DN1', 'S51'), ev('e2', 1, 'SCAN', 'DN1-02', 'DN1', 'S51'),
        ev('e3', 3, 'MOVE', 'DN1-02', 'DN1', 'S52'), ev('e4', 4, 'DOCK', 'DN1-01', 'DN1', 'DOCK-03'),
        ev('e5', 5, 'SHIP', 'DN1-01', 'DN1', '', 'DOCK-03'), ev('e6', 5.5, 'SHIP', 'DN1-02', 'DN1', '', 'DOCK-03'),
        ev('e7', 6, 'SCAN', 'DN2-01', 'DN2', 'S53'),
        ev('e8', 6, 'SCAN', 'X-01', 'DN9', 'W06.74'),
        ev('e9', -48, 'SCAN', 'OLD-01', 'OLD', 'S60'), ev('e10', -47, 'SHIP', 'OLD-01', 'OLD')
    ]] });
    ctx.api({ fn: 'saveBoardState', key: 'secret-1', args: [JSON.stringify({ columns: [{ id: 'c', name: 'S53' }, { id: 'w', name: 'W06.74' }],
        pallets: [{ id: 'a', orderNumber: 'DN2', columnId: 'c' }, { id: 'b', orderNumber: 'DN9', columnId: 'w' }] }), null] });

    const r = call('reportData', [{ from: new Date(day).toISOString(), to: new Date(day + 24 * H).toISOString() }]);
    assert.equal(r.ok, true);
    assert.deepEqual(r.orders.map(o => o.orderNumber).sort(), ['DN1', 'DN2'], 'old shipped order left out');
    const f = r.floor.DN1;
    assert.deepEqual([f.scanned, f.shipped, f.firstScanAt, f.firstDockAt, f.lastShipAt], [2, 2, day + H, day + 4 * H, day + 5.5 * H]);
    assert.deepEqual(f.lanes, ['S51', 'S52']);
    assert.deepEqual(f.docks, ['DOCK-03']);
    assert.equal(r.activity.SCAN, 4);
    assert.equal(r.activity.SHIP, 2);
    assert.equal(r.progress.DN2.staged, 1);
    assert.deepEqual(r.floorOnly.map(x => [x.orderNumber, x.onFloor, x.lanes.join()]), [['DN9', 1, 'W06.74']]);
    assert.equal(call('reportData', [{ from: '2026-11-25T00:00:00Z', to: '2026-11-24T00:00:00Z' }]).ok, false);
    assert.equal(call('reportData', [{}], 'wms-key-1').unauthorized, true);
});

test('orders: progress counts staged, at dock and shipped pallets per order from the board', () => {
    const { ctx } = intakeGs();
    const state = {
        columns: [{ id: 'c1', name: 'S51' }, { id: 'c2', name: 'S52' }],
        pallets: [
            { id: 'p1', orderNumber: 'dn9', columnId: 'c1', dockNumber: 'DOCK-03', createdAt: 100 },
            { id: 'p2', orderNumber: 'DN9', columnId: 'c2', dockNumber: '', createdAt: 50 },
            { id: 'p3', orderNumber: 'DN8', columnId: 'c1', dockNumber: '', createdAt: 70 }
        ],
        shippedPallets: [{ id: 's1', orderNumber: 'DN9', shippedAt: 500 }]
    };
    ctx.api({ fn: 'saveBoardState', key: 'secret-1', args: [JSON.stringify(state), null] });
    const p = JSON.parse(JSON.stringify(ctx.api({ fn: 'orderProgress', key: 'cs-1' }))).progress;
    const { byCarrier, ...dn9 } = p.DN9;
    assert.deepEqual(dn9, { staged: 2, atDock: 1, docks: ['DOCK-03'], lanes: ['S51', 'S52'], shipped: 1, firstStagedAt: 50, lastShippedAt: 500 });
    assert.deepEqual(byCarrier, { '—': { staged: 2, atDock: 1, shipped: 1, lanes: ['S51', 'S52'] } }, 'no carrier on the pallets');
    assert.equal(p.DN8.staged, 1);
});

test('multi-carrier pick list: Carrier Split is saved with the order; progress counts pallets per carrier', () => {
    const { ctx } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    assert.equal(call('upsertOrders', [[{ orderNumber: 'SPK202612160007', customer: 'Acme', carrier: 'UPS + FedEx', carrierSplit: 'UPS: 12; FedEx: 8' }], { enteredBy: 'Amy' }]).inserted, 1);
    const o = call('listOrders', [{ days: 0 }]).orders.find(x => x.orderNumber === 'SPK202612160007');
    assert.equal(o.carrierSplit, 'UPS: 12; FedEx: 8');
    // Edit later (e.g. the floor's extra carrier is added in Order Intake)
    assert.equal(call('upsertOrders', [[{ orderNumber: 'SPK202612160007', carrierSplit: 'UPS: 12; FedEx: 6; USPS: 2' }], { enteredBy: 'Amy' }]).updated, 1);
    assert.equal(call('listOrders', [{ days: 0 }]).orders.find(x => x.orderNumber === 'SPK202612160007').carrierSplit, 'UPS: 12; FedEx: 6; USPS: 2');
    const state = {
        columns: [{ id: 'c1', name: 'USPS' }, { id: 'c2', name: 'S60' }],
        pallets: [
            { id: 'p1', orderNumber: 'SPK202612160007', columnId: 'c2', carrier: 'UPS', createdAt: 100 },
            { id: 'p2', orderNumber: 'SPK202612160007', columnId: 'c2', carrier: 'UPS', dockNumber: 'DOCK-02', createdAt: 100 },
            { id: 'p3', orderNumber: 'SPK202612160007', columnId: 'c1', carrier: 'FedEx', createdAt: 100 }
        ],
        shippedPallets: [{ id: 's1', orderNumber: 'SPK202612160007', carrier: 'USPS', shippedAt: 500 }]
    };
    ctx.api({ fn: 'saveBoardState', key: 'secret-1', args: [JSON.stringify(state), null] });
    const p = call('orderProgress', []).progress.SPK202612160007;
    assert.deepEqual(p.byCarrier, { UPS: { staged: 2, atDock: 1, shipped: 0, lanes: ['S60'] }, FedEx: { staged: 1, atDock: 0, shipped: 0, lanes: ['USPS'] }, USPS: { staged: 0, atDock: 0, shipped: 1, lanes: [] } });
});

// ---------------------------------------------------------------------------------------------
// WMS pull connector
// ---------------------------------------------------------------------------------------------
function wmsGs(fetch) {
    const props = { CS_CODE: 'cs-1', WMS_API_KEY: 'wms-key-1' };
    const gs = loadCodeGs({ extraProps: props, fetch });
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(gs.ctx.api({ fn, key, args })));
    return { ...gs, props, call };
}

test('WMS pull: settings saved, key is write-only and never returned', () => {
    const { call, props } = wmsGs();
    assert.match(call('wmsPullSaveConfig', [{ url: 'http://wms.example.com/orders' }, 'k']).error, /https/);
    const saved = call('wmsPullSaveConfig', [{ name: 'Acme WMS', url: 'https://wms.example.com/orders', auth: 'header', headerName: 'X-Key' }, 'super-secret']);
    assert.equal(saved.ok, true);
    assert.equal(saved.hasSecret, true);
    assert.equal(JSON.stringify(saved).includes('super-secret'), false, 'the key is never sent back');
    assert.equal(props.WMS_PULL_SECRET, 'super-secret');
    // Saving again with a blank key keeps the saved one
    call('wmsPullSaveConfig', [{ name: 'Acme WMS 2', url: 'https://wms.example.com/orders', auth: 'header' }, '']);
    assert.equal(props.WMS_PULL_SECRET, 'super-secret');
    assert.equal(call('wmsPullGetConfig', []).config.name, 'Acme WMS 2');
    assert.equal(call('wmsPullSaveConfig', [{ url: 'https://wms.example.com/orders' }, '', { clearSecret: true }]).hasSecret, false);
    // The WMS push key can't read or change the pull settings
    assert.equal(call('wmsPullGetConfig', [], 'wms-key-1').ok, false);
});

test('WMS pull: fetches every page with the key, flattens records, saves nothing', () => {
    const seen = [];
    const pages = { 1: [{ orderNo: 'W-1', customer: { name: 'Acme' }, lines: [{ sku: 'A', qty: 5 }, { sku: 'B', qty: 7 }], tags: ['rush', 'ltl'] },
                        { orderNo: 'W-2', customer: { name: 'Globex' }, lines: [] }],
                    2: [{ orderNo: 'W-3', customer: { name: 'Initech' } }] };
    const { call, sheets } = wmsGs((url, o) => {
        seen.push({ url, headers: o.headers });
        const page = Number(/[?&]page=(\d+)/.exec(url)[1]);
        return { code: 200, body: { data: { orders: pages[page] || [] } } };
    });
    call('wmsPullSaveConfig', [{ url: 'https://wms.example.com/orders?since={{from}}', auth: 'bearer', listPath: 'data.orders',
        paging: 'page', pageParam: 'page', sizeParam: 'limit', pageSize: '2', lookbackDays: '3' }, 'tok-1']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.orderNo), ['W-1', 'W-2', 'W-3']);
    assert.equal(r.pages, 2, 'stops at the short page');
    assert.equal(seen[0].headers.Authorization, 'Bearer tok-1');
    assert.match(seen[0].url, /since=\d{4}-\d{2}-\d{2}&page=1&limit=2$/);
    const w1 = r.records[0];
    assert.equal(w1['customer.name'], 'Acme');
    assert.equal(w1['lines[].qty (total)'], 12);
    assert.equal(w1['lines[] (count)'], 2);
    assert.equal(w1['lines[0].sku'], 'A');
    assert.equal(w1.tags, 'rush, ltl');
    assert.ok(r.keys.includes('customer.name'));
    assert.equal(sheets.get('Orders'), undefined, 'reading the WMS writes nothing to Orders');
    // test = first page only
    assert.equal(call('wmsPullFetch', [{ test: true }]).records.length, 2);
});

test('WMS pull: basic, query and OAuth2 sign-in; clear errors', () => {
    let last;
    const { call } = wmsGs((url, o) => {
        last = { url, headers: o.headers, payload: o.payload };
        if (url.includes('/token')) return { code: 200, body: { access_token: 'oauth-xyz', expires_in: 3600 } };
        if (url.includes('/denied')) return { code: 401, body: 'nope' };
        if (url.includes('/html')) return { code: 200, body: '<html>login</html>' };
        return { code: 200, body: [{ id: 1 }] };
    });
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/o', auth: 'basic', username: 'svc' }, 'pw']);
    call('wmsPullFetch', [{ test: true }]);
    assert.equal(last.headers.Authorization, 'Basic ' + Buffer.from('svc:pw').toString('base64'));
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/o?x=1', auth: 'query', queryName: 'apikey' }, 'qk']);
    call('wmsPullFetch', [{ test: true }]);
    assert.equal(last.url, 'https://w.example.com/o?x=1&apikey=qk');
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/o', auth: 'oauth2', tokenUrl: 'https://w.example.com/token', clientId: 'cid' }, 'csecret']);
    assert.equal(call('wmsPullFetch', [{ test: true }]).ok, true);
    assert.equal(last.headers.Authorization, 'Bearer oauth-xyz');
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/denied', auth: 'bearer' }, 't']);
    assert.match(call('wmsPullFetch', [{}]).error, /refused the sign-in \(HTTP 401\)/);
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/html', auth: 'bearer' }]);
    assert.match(call('wmsPullFetch', [{}]).error, /did not answer with JSON/);
});

test('WMS pull import: only adds new orders — existing orders are never changed, even if asked to update', () => {
    const { call, sheets } = wmsGs();
    call('upsertOrders', [[{ orderNumber: 'DN-1', customer: 'Acme', pallets: 4, carrier: 'Saia', enteredBy: 'Amy' }]]);
    const before = JSON.stringify(sheets.get('Orders').rows[1]);
    const r = call('upsertOrders', [[
        { orderNumber: 'DN-1', customer: 'CHANGED', pallets: 99, carrier: 'UPS' },
        { orderNumber: 'DN-2', customer: 'Globex', pallets: 2 }
    ], { wmsPull: true, mode: 'upsert', enteredBy: 'Bo' }]);
    assert.equal(r.ok, true);
    assert.equal(r.inserted, 1);
    assert.equal(r.updated, 0);
    assert.equal(r.skipped, 1);
    const rows = sheets.get('Orders').rows;
    assert.equal(JSON.stringify(rows[1]), before, 'DN-1 row untouched');
    const dn2 = call('listOrders', []).orders.find(o => o.orderNumber === 'DN-2');
    assert.equal(dn2.source, 'WMS pull');
    assert.equal(dn2.createdBy, 'Bo');
});

test('WMS pull: ONUS style — POST body startRow/endRow, plain-array answer, SHIPPED left out, stops on an empty or repeated page', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ outbound_no: 'DN' + i, owner_name: 'Etekcity Corp', outbound_status: i === 1 ? 'SHIPPED' : 'ALLOCATED', ttl_pallet: i + 1, po_no: null }));
    const bodies = [];
    const { call } = wmsGs((url, o) => {
        const b = JSON.parse(o.payload);
        bodies.push(b);
        assert.equal(o.method, 'post');
        assert.equal(o.headers.Authorization, 'Bearer tkn');
        return { code: 200, body: rows.slice(b.startRow, b.endRow) };
    });
    call('wmsPullSaveConfig', [{ url: 'https://prd.example.com:18890/api/outbound/query', method: 'POST', auth: 'bearer', paging: 'rows', pageSize: '2',
        body: JSON.stringify({ startRow: 0, endRow: 100, filterModel: {}, sortModel: [] }), skipField: 'outbound_status', skipValues: 'SHIPPED, CANCELLED' }, 'tkn']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.outbound_no), ['DN0', 'DN2', 'DN3', 'DN4'], 'SHIPPED DN1 left out');
    assert.equal(r.skippedByRule, 1);
    // Pages are asked for 5 at a time; reading stops at the first empty one
    assert.deepEqual(bodies.map(b => [b.startRow, b.endRow]), [[0, 2], [2, 4], [4, 6], [6, 8], [8, 10]], 'keeps paging past a short page until an empty one');
    assert.equal(r.pages, 4, 'pages after the empty one are not used');
    assert.deepEqual(bodies[0].filterModel, {}, 'the rest of the body is sent as entered');
    assert.equal(r.records[0].po_no, '', 'null fields are kept as blanks');

    // A WMS that ignores startRow/endRow returns the same rows each time → stop after one repeat
    let n = 0;
    const g2 = wmsGs(() => { n++; return { code: 200, body: rows.slice(0, 2) }; });
    g2.call('wmsPullSaveConfig', [{ url: 'https://x.example.com/q', method: 'POST', auth: 'bearer', paging: 'rows', pageSize: '2', body: '{}' }, 't']);
    const rep = g2.call('wmsPullFetch', [{}]);
    assert.equal(rep.records.length, 2);
    assert.equal(rep.pages, 2, 'stopped when the page repeated');
    assert.equal(n, 5, 'one batch of 5 asked for, no more');
});

const SPK_WMS = [
    { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', carrier_name: 'Saia', outbound_status: 'ALLOCATED', owner_name: 'A', reference_no2: 'arn-1' },
    { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK2', carrier_name: 'Saia', outbound_status: 'ALLOCATED', owner_name: 'A', reference_no2: 'ARN2' },
    { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK3', carrier_name: 'UPS Ground', outbound_status: 'ALLOCATED', owner_name: 'A', reference_no2: 'ARN3', ttl_box: 2 },
    { outbound_no: 'DN3B', pickinglist_no_byproduct: 'SPK3', carrier_name: 'UPS Ground', outbound_status: 'ALLOCATED', owner_name: 'A', reference_no2: 'ARN3B', ttl_box: 3 },
    { outbound_no: 'DN4', pickinglist_no_byproduct: '-', carrier_name: 'Saia', outbound_status: 'ALLOCATED', owner_name: 'A' },
    { outbound_no: 'DN5', pickinglist_no_byproduct: 'SPK5', carrier_name: 'Saia', outbound_status: 'SHIPPED', owner_name: 'A' },
    { outbound_no: 'DN6', pickinglist_no_byproduct: 'SPK6', carrier_name: '', outbound_status: 'ALLOCATED', owner_name: 'A', reference_no2: '0012345' },
    { outbound_no: 'DN6X', pickinglist_no_byproduct: 'SPK6', carrier_name: '', outbound_status: 'CANCELLED', owner_name: 'A' }];
function spkGs() {
    const gs = wmsGs((url, o) => { const b = JSON.parse(o.payload); return { code: 200, body: SPK_WMS.slice(b.startRow, b.endRow) }; });
    gs.setup = () => gs.call('wmsPullSaveConfig', [{ url: 'https://x.example.com/q', method: 'POST', auth: 'bearer', paging: 'rows', pageSize: '50', body: '{}', skipField: 'outbound_status', skipValues: 'SHIPPED, CANCELLED' }, 't']);
    gs.get = n => gs.call('listOrders', [{ days: 0 }]).orders.find(o => o.orderNumber === n);
    return gs;
}

test('WMS pull: every pick list comes in under its SPK, with its DNs, ARNs and kind', () => {
    const { call, setup, get } = spkGs();
    setup();
    const r = call('wmsPullFetch', [{}]);
    assert.deepEqual(r.records.map(x => [x.order_number, x.dn_no, x.arn_no, x.ship_kind]), [
        ['SPK1', 'DN1', 'ARN-1', 'Regular'], ['SPK2', 'DN2', 'ARN2', 'Regular'], ['SPK3', 'DN3, DN3B', 'ARN3, ARN3B', 'Small parcel'], ['SPK6', 'DN6', '0012345', 'Regular']]);
    assert.equal(r.records[2].ttl_box, 5);
    call('upsertOrders', [r.records.map(x => ({ orderNumber: x.order_number, customer: 'A', carrier: x.carrier_name, dn: x.dn_no, arn: x.arn_no, shipKind: x.ship_kind })), { enteredBy: 'Amy', wmsPull: true }]);
    assert.equal(get('SPK1').shipDate, '', 'LTL under an SPK gets no small parcel pickup date');
    assert.notEqual(get('SPK3').shipDate, '', 'small parcel still does');
    // A file that still goes by the DN never makes a second order
    let u = call('upsertOrders', [[{ orderNumber: 'dn1', customer: 'A', notes: 'from file' }], { enteredBy: 'Amy' }]);
    assert.deepEqual([u.inserted, u.updated, get('SPK1').notes], [0, 1, 'from file']);
    u = call('upsertOrders', [[{ orderNumber: 'DN3B', customer: 'A', cartons: 1 }], { enteredBy: 'Amy' }]);
    assert.equal(u.errors.length, 1, 'one of several DNs must not overwrite the whole pick list');
    assert.match(call('wmsExplain', ['DN1']).rows[0].reasons.join(), /already in Order Intake/);
});

test('An SPK typed with a freight carrier is not small parcel; an old SPK without a kind still is', () => {
    const { call, get } = spkGs();
    call('upsertOrders', [[{ orderNumber: 'SPK70', customer: 'A', carrier: 'Saia' }, { orderNumber: 'SPK71', customer: 'A', carrier: 'UPS' }, { orderNumber: 'SPK72', customer: 'A' }], { enteredBy: 'Amy' }]);
    assert.deepEqual(['SPK70', 'SPK71', 'SPK72'].map(n => [get(n).shipKind, !!get(n).shipDate]), [['Regular', false], ['Small parcel', true], ['', true]]);
});

test('Change DN to SPK: orders, board, pick plan, statuses and combined parcels change together; old pages cannot bring the DN back', () => {
    const { call: cs, setup, get, sheets } = spkGs();
    const FLOOR = ['saveBoardState', 'loadBoardState', 'logScanEvents', 'setFinalPallets'];   // not open to the CS code
    const call = (fn, args) => cs(fn, args, FLOOR.includes(fn) ? 'secret-1' : 'cs-1');
    setup();
    call('upsertOrders', [[
        { orderNumber: 'DN1', customer: 'Mine', pallets: 4, notes: 'keep', carrier: 'Saia' },
        { orderNumber: 'DN2', customer: 'Mine', carrier: 'Saia' }, { orderNumber: 'SPK2', customer: 'Already' },
        { orderNumber: 'DN3', customer: 'Part of a parcel list' }, { orderNumber: 'DN4', customer: 'No list yet' },
        { orderNumber: 'DN5', customer: 'Shipped', carrier: 'Saia' }, { orderNumber: 'DN6', customer: 'Parcel', carrier: 'UPS', cartons: 7 }, { orderNumber: 'PO-OTHER', customer: 'Other WMS' }], { enteredBy: 'Amy' }]);
    const pcl = call('combineParcel', [{ orderNumber: 'DN6', carrier: 'UPS', cartons: 7, by: 'Lee' }]).pallet.orderNumber;
    const pal = (id, ord, extra = {}) => Object.assign({ id, slp: ord + '-01', orderNumber: ord, columnId: 'c1', carrier: 'Saia', createdAt: Date.now(), history: [] }, extra);
    const board = { columns: [{ id: 'c1', name: 'S01', capacity: 9 }], docks: [], carriers: [], pallets: [pal('p1', 'DN1'), pal('p2', 'PO-OTHER')], shippedPallets: [pal('p5', 'DN5', { shippedAt: Date.now() })] };
    const t0 = call('saveBoardState', [JSON.stringify(board), '']).updatedAt;
    call('logScanEvents', [[{ id: 'e1', time: Date.now(), action: 'SCAN', slp: 'DN1-01', orderNumber: 'DN1', toLane: 'S01' }]]);
    call('setPickStatus', ['DN1#2', 'picking', 'Amy', null, 'Jo']);
    const day = new Date().toISOString().slice(0, 10);
    const list = (id, ord) => ({ id, pl: ord + '-2', order: ord, part: 2, parts: 2, cartons: 5, group: 'etek', lane: 'ltl' });
    call('savePickPlan', [{ day, version: '1.39', lists: [list('DN1#2', 'DN1')], arranged: ['DN1', 'PO-OTHER'], adjust: { DN1: { picker: 'Jo' } } }, 'Lee']);

    const see = call('wmsSwitchToSpk', [{ apply: false }]);
    assert.deepEqual(see.changes.map(c => c.dn + '>' + c.spk), ['DN1>SPK1', 'DN5>SPK5', 'DN6>SPK6']);
    assert.deepEqual(see.check.map(c => c.dn), ['DN2', 'DN3'], 'an SPK already here, and one that has other DNs, are left to a person');
    assert.equal(see.openNotFound, 1, 'DN4 has no pick list yet');
    assert.ok(get('DN1') && !get('SPK1'), 'looking changes nothing');
    assert.equal(call('wmsSwitchToSpk', [{ apply: true }]).needName, true);

    const done = call('wmsSwitchToSpk', [{ apply: true, by: 'Amy' }]);
    assert.equal(done.ok, true, done.error);
    assert.deepEqual([done.changes.length, done.pallets, done.lists, done.warning], [3, 2, 1, '']);
    assert.equal(done.backups.length, 3);
    const copy = sheets.get(done.backups.find(n => n.startsWith('Orders')));
    assert.equal(copy.rows[1][0], 'DN1', 'the copy has the old number');
    const o = get('SPK1');
    assert.deepEqual([o.dn, o.arn, o.shipKind, o.notes, o.pallets, o.customer], ['DN1', 'ARN-1', 'Regular', 'keep', 4, 'Mine']);
    assert.equal(get('DN1'), undefined);
    assert.equal(get(pcl).combinedOrders, 'SPK6: 7');
    assert.equal(get('PO-OTHER').dn, '', 'orders of another WMS are untouched');
    const now = () => JSON.parse(call('loadBoardState', []).stateJson);
    assert.deepEqual(now().pallets.map(p => [p.orderNumber, p.slp]), [['SPK1', 'DN1-01'], ['PO-OTHER', 'PO-OTHER-01']], 'the printed label stays');
    assert.equal(now().shippedPallets[0].orderNumber, 'SPK5');
    assert.equal(get('SPK1').palletsOnFloor, 1);
    let plan = call('loadPickPlan', []);
    assert.deepEqual(Object.keys(plan.status), ['SPK1#2']);
    assert.deepEqual([plan.plan.lists[0].id, plan.plan.lists[0].pl, plan.plan.lists[0].order, plan.plan.arranged[0], plan.plan.adjust.SPK1.picker], ['SPK1#2', 'SPK1-2', 'SPK1', 'SPK1', 'Jo']);

    // Pages that were open during the change still send the DN
    const cur = call('loadBoardState', []).updatedAt;
    assert.notEqual(cur, t0);
    board.pallets[0].dockNumber = 'DOCK-01';
    assert.equal(call('saveBoardState', [JSON.stringify(board), cur]).ok, true);
    assert.deepEqual(now().pallets.map(p => [p.orderNumber, p.dockNumber || '']), [['SPK1', 'DOCK-01'], ['PO-OTHER', '']]);
    assert.deepEqual(Object.keys(call('setPickStatus', ['DN1#2', 'picked', 'Amy']).status), ['SPK1#2']);
    call('savePickPlan', [{ day, version: '1.39', lists: [list('DN1#2', 'DN1')], arranged: ['DN1'] }, 'Lee']);
    plan = call('loadPickPlan', []);
    assert.equal(plan.plan.lists[0].id, 'SPK1#2');
    assert.equal(call('setFinalPallets', ['DN1', 3]).ok, true);
    assert.equal(get('SPK1').palletsFinal, 3);

    // The report joins what was scanned under the DN
    const rep = call('reportData', [{ from: new Date(Date.now() - 864e5).toISOString(), to: new Date(Date.now() + 1000).toISOString() }]);
    assert.ok(rep.floor.SPK1 && rep.floor.SPK1.scanned === 1 && !rep.floorOnly.some(x => x.orderNumber === 'DN1'));
    // Running it again changes nothing, and a pull doesn't bring them in twice
    const again = call('wmsSwitchToSpk', [{ apply: true, by: 'Amy' }]);
    assert.deepEqual([again.changes.length, again.pallets, again.lists, again.backups.length], [0, 0, 0, 0]);
    const have = new Set(call('listOrders', [{ days: 0 }]).orders.map(x => x.orderNumber));
    assert.deepEqual(call('wmsPullFetch', [{}]).records.map(x => x.order_number).filter(n => !have.has(n)), []);
    assert.equal(call('wmsSyncShipped', []).ok, true);
    assert.equal(get('SPK5').wmsStatus, 'SHIPPED');
    // The printed list comes back: SPK, or the DN typed
    assert.equal(call('setPicklistBack', ['SPK1#2', 'Amy']).id, 'SPK1#2');
});

test('DN and ARN are filled on orders already here, nothing else; Test connection writes nothing', () => {
    const { call, setup, get, sheets } = spkGs();
    call('upsertOrders', [[{ orderNumber: 'SPK3', customer: 'Old', carrier: 'UPS', shipDate: '2027-01-05' }, { orderNumber: 'DN1', customer: 'Old' }], { enteredBy: 'Amy' }]);
    setup();
    call('wmsPullFetch', [{ test: true }]);
    assert.equal(get('SPK3').dn, '');
    const row = JSON.stringify(sheets.get('Orders').rows[1].slice(0, -3));
    assert.equal(call('wmsPullFetch', [{}]).numbersFilled, 2);
    assert.deepEqual([get('SPK3').dn, get('SPK3').arn, get('DN1').arn, get('DN1').dn], ['DN3, DN3B', 'ARN3, ARN3B', 'ARN-1', '']);
    assert.equal(JSON.stringify(sheets.get('Orders').rows[1].slice(0, -3)), row);
    assert.equal(call('wmsPullFetch', [{}]).numbersFilled, 0);
    assert.equal(call('wmsSyncShipped', []).stillDn, 1);
});

test('Carriers from the label report: matched by ARN only, blank ones filled, the rest left to a person', () => {
    const { call, get } = spkGs();
    call('upsertOrders', [[
        { orderNumber: 'SPK1', customer: 'A', arn: '0012345' }, { orderNumber: 'SPK2', customer: 'A', arn: 'ARN 2', carrier: 'Saia', scac: 'SAIA' },
        { orderNumber: 'SPK3', customer: 'A', arn: 'A3, B3' }, { orderNumber: 'SPK4', customer: 'A', arn: 'A4', carrier: 'ups' },
        { orderNumber: 'SPK5', customer: 'A', reference: 'ARN 0055' }, { orderNumber: 'SPK6', customer: 'A', refType: 'PO#', reference: 'A6' },
        { orderNumber: 'SPK7', customer: 'A', arn: 'A7', status: 'Cancelled' }, { orderNumber: 'SPK8', customer: 'A', arn: '12345' }], { enteredBy: 'Amy' }]);
    const items = [{ arn: 12345, carrier: 'FedEx' }, { arn: 'arn2', carrier: 'UPS' }, { arn: 'A3', carrier: 'UPS' }, { arn: 'B3', carrier: 'FedEx' }, { arn: 'A4', carrier: 'UPS' },
        { arn: 55, carrier: 'USPS' }, { arn: 'A6', carrier: 'UPS' }, { arn: 'A7', carrier: 'UPS' }, { arn: '', carrier: 'UPS' }];
    const see = call('fillCarriersByArn', [items, { apply: false }]);
    assert.deepEqual(see.fills.map(f => f.orderNumber + '=' + f.carrier), ['SPK1=FedEx', 'SPK5=USPS', 'SPK8=FedEx'], 'one ARN can be on several orders');
    assert.deepEqual([see.replaces.map(f => f.orderNumber), see.check.map(f => f.orderNumber), see.same, see.cancelled, see.notFound], [['SPK2'], ['SPK3'], 1, 1, ['A6']]);
    assert.equal(get('SPK1').carrier, '');
    assert.equal(call('fillCarriersByArn', [items, { apply: true }]).needName, true);
    assert.equal(call('fillCarriersByArn', [items, { apply: true, by: 'Amy' }]).updated, 3);
    assert.deepEqual(['SPK1', 'SPK2', 'SPK3', 'SPK5', 'SPK6', 'SPK7'].map(n => get(n).carrier), ['FedEx', 'Saia', '', 'USPS', '', '']);
    assert.equal(call('fillCarriersByArn', [items, { apply: true, replace: true, by: 'Amy' }]).updated, 1);
    assert.deepEqual([get('SPK2').carrier, get('SPK2').scac], ['UPS', '']);
});

function onusFake(outbound, tasks, calls = []) {
    return (url, o) => {
        const b = JSON.parse(o.payload || '{}');
        calls.push({ url, b });
        if (url.includes('/task/')) return { code: 200, body: tasks.slice(b.startRow, b.endRow) };
        return { code: 200, body: outbound.slice(b.startRow, b.endRow) };
    };
}
const ONUS_CFG = {
    url: 'https://wms.example.com/api/outbound/query', method: 'POST', auth: 'bearer', paging: 'rows', pageSize: '100',
    body: '{"startRow":0,"endRow":100,"filterModel":{}}', skipField: 'outbound_status', skipValues: 'SHIPPED',
    taskUrl: 'https://wms.example.com/api/task/query/for/outbound', taskPageSize: '50000', taskType: 'PICKING',
    taskBody: '{"startRow":0,"endRow":50000,"filterModel":{"type":{"values":["PICKING"],"filterType":"set"}}}',
    groupField: 'pickinglist_no_byproduct', taskGroupField: 'group_no', pickerField: 'assigned_to', pickerIdField: 'assigned_to_id', orderKeyField: 'outbound_no'
};

test('WMS pickers: outbound pick list = task group_no; only PICKING tasks; no task / unassigned / duplicate tasks handled', () => {
    const outbound = [
        { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK1', outbound_status: 'ALLOCATED' },   // same pick list → same picker
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK2', outbound_status: 'ALLOCATED' },   // task not assigned yet
        { outbound_no: 'DN4', pickinglist_no_byproduct: null, outbound_status: 'ALLOCATED' },     // not committed yet
        { outbound_no: 'DN5', pickinglist_no_byproduct: 'SPK3', outbound_status: 'ALLOCATED' }    // two picking tasks → check
    ];
    const tasks = [
        { task_id: 1, type: 'PICKING', status: 'COMPLETED', group_no: 'SPK1', assigned_to: 'Maria L', assigned_to_id: 77, assigned_by: 'Boss', created_by: 'Boss', created_at: '2026-11-24T17:05:00+00:00' },
        { task_id: 2, type: 'LOADING', status: 'ASSIGNED', group_no: 'SPK2', assigned_to: 'Loader Lou' },   // not a picking task
        { task_id: 3, type: 'PICKING', status: 'ASSIGNED', group_no: 'SPK2', assigned_to: null, assigned_by: 'Boss' },
        { task_id: 4, type: 'PICKING', status: 'ASSIGNED', group_no: 'SPK3', assigned_to: 'A' },
        { task_id: 5, type: 'PICKING', status: 'ASSIGNED', group_no: 'SPK3', assigned_to: 'B' }
    ];
    const { call } = wmsGs(onusFake(outbound, tasks));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    const by = Object.fromEntries(r.records.map(x => [x.outbound_no, x]));
    assert.equal(by.DN1['picker_name'], 'Maria L');
    assert.equal(by.DN1['picker_id'], '77');
    assert.equal(by.DN2, undefined, 'same pick list: one order');
    assert.deepEqual([by.DN1.order_number, by.DN1.dn_no], ['SPK1', 'DN1, DN2']);
    assert.equal(by.DN3['picker_name'], '', 'unassigned: no other user is used instead');
    assert.equal(by.DN4, undefined, 'not committed (no picking task): left out until it is');
    assert.equal(by.DN1.committed_at, '2026-11-24T17:05:00+00:00', 'committed time kept as the WMS gives it');
    assert.equal(by.DN5['picker_name'], '', 'two picking tasks: none is picked');
    assert.match(by.DN5.picker_exception, /2 PICKING tasks share pick list SPK3/);
    assert.equal(by.DN1.picking_task_id, '1');
    assert.equal(by.DN1.picking_task_status, 'COMPLETED');
    assert.equal(by.DN1.pickinglist_no_byproduct, 'SPK1', 'original fields kept');
    assert.deepEqual(JSON.parse(JSON.stringify(r.pickers)), { tasks: 4, matched: 2, noTask: 1, noPicker: 1, conflicts: 1, notCommitted: 1 });
});

test('WMS fill pickers: fills ONLY blank Pickers, only the Picker cell; lists first, writes on apply', () => {
    const outbound = [
        { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', outbound_status: 'SHIPPED' },   // shipped orders still get their picker
        { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK2', outbound_status: 'PICKING' },
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK3', outbound_status: 'PICKING' }
    ];
    const tasks = [
        { type: 'PICKING', group_no: 'SPK1', assigned_to: 'Maria L' },
        { type: 'PICKING', group_no: 'SPK2', assigned_to: 'Jose M' },
        { type: 'PICKING', group_no: 'SPK3', assigned_to: 'Kim' }
    ];
    const { call, sheets } = wmsGs(onusFake(outbound, tasks));
    call('upsertOrders', [[
        { orderNumber: 'DN1', customer: 'Acme', pallets: 4 },
        { orderNumber: 'DN2', customer: 'Acme', picker: 'Typed By CS' },   // already has a picker: kept
        { orderNumber: 'DN9', customer: 'Other' }                          // not in the WMS
    ], { enteredBy: 'Amy' }]);
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const before = JSON.parse(JSON.stringify(sheets.get('Orders').rows));
    const dry = call('wmsFillPickers', [{ apply: false }]);
    assert.equal(dry.ok, true, dry.error);
    assert.deepEqual(dry.fills, [{ orderNumber: 'DN1', picker: 'Maria L' }]);
    assert.equal(dry.alreadySet, 1);
    assert.equal(dry.notFound, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(sheets.get('Orders').rows)), before, 'listing writes nothing');
    const done = call('wmsFillPickers', [{ apply: true }]);
    assert.equal(done.fills.length, 1);
    const after = sheets.get('Orders').rows;
    const hdr = after[0];
    const pIdx = hdr.indexOf('Picker');
    after.forEach((row, i) => row.forEach((v, j) => {
        if (i === 1 && j === pIdx) assert.equal(v, 'Maria L');
        else assert.equal(JSON.stringify(v), JSON.stringify(before[i][j]), `row ${i} col ${hdr[j]} unchanged`);
    }));
    assert.equal(after[2][pIdx], 'Typed By CS', 'an entered picker is never overwritten');
    // The WMS push key can't run it
    assert.equal(call('wmsFillPickers', [{ apply: true }], 'wms-key-1').ok, false);
});


test('WMS login: signs in with username + password, keeps only the token, sends it as Bearer', () => {
    const seen = [];
    const { call, props } = wmsGs((url, o) => {
        seen.push({ url, headers: o.headers, payload: o.payload });
        if (url.endsWith('/api/login')) {
            const b = JSON.parse(o.payload);
            if (b.password !== 'p"w\\1' || b.client !== 'web_client') return { code: 401, body: { success: false, msg: 'Wrong password' } };
            return { code: 200, body: { success: true, data: { user: { token: 'Bearer tok-abc' } } } };
        }
        if (o.headers.Authorization !== 'Bearer tok-abc') return { code: 401, body: {} };
        return { code: 200, body: [{ outbound_no: 'OB-1' }] };
    });
    const cfg = { url: 'https://w.example.com/api/outbound/query', method: 'POST', auth: 'login', username: 'jli@ongfs.com',
        loginUrl: 'https://w.example.com/api/login', loginBody: '{"username":"{{username}}","password":"{{password}}","client":"web_client"}' };
    // The password is never saved with the settings
    call('wmsPullSaveConfig', [cfg, 'should-not-save']);
    assert.equal(props.WMS_PULL_SECRET, undefined);
    assert.match(call('wmsPullFetch', [{ test: true }]).error, /Sign in to the WMS first/);
    // Wrong password: the WMS's own message is shown
    assert.match(call('wmsLogin', ['jli@ongfs.com', 'bad']).error, /sign-in failed \(HTTP 401\): Wrong password/);
    // Right password (JSON-escaped): the token is found at data.user.token and "Bearer " removed
    const ok = call('wmsLogin', ['jli@ongfs.com', 'p"w\\1']);
    assert.equal(ok.ok, true, ok.error);
    assert.ok(ok.login && ok.login.at, 'signed in');
    assert.equal(JSON.stringify(props).includes('jli@ongfs.com'), false, 'the WMS username is not kept on the server');
    assert.equal(JSON.stringify(ok).includes('tok-abc'), false, 'the token never goes to the browser');
    assert.equal(Object.values(props).some(v => String(v).includes('p"w')), false, 'the password is never stored');
    assert.equal(seen.at(-1).headers.Authorization, undefined, 'no Authorization header on the login call');
    const r = call('wmsPullFetch', [{ test: true }]);
    assert.equal(r.ok, true, r.error);
    assert.equal(seen.at(-1).headers.Authorization, 'Bearer tok-abc');
    // Saving the same settings keeps the sign-in; a 401 later signs out and asks to sign in again
    call('wmsPullSaveConfig', [cfg, '']);
    assert.ok(call('wmsPullGetConfig', []).login);
    props.WMS_PULL_TOKEN = JSON.stringify({ token: 'old', user: 'jli@ongfs.com', at: 1, expires: 0 });
    assert.match(call('wmsPullFetch', [{ test: true }]).error, /sign-in has expired/);
    assert.equal(call('wmsPullGetConfig', []).login, null);
    assert.equal(call('wmsSignOut', []).login, null);
});

test('WMS login: no token → lists field names only; failed sign-ins are limited', () => {
    let answer = { code: 200, body: { success: true, data: { sessionKey: 'secret-value-1' } } };
    const { call } = wmsGs(() => answer);
    call('wmsPullSaveConfig', [{ url: 'https://w.example.com/q', auth: 'login', loginUrl: 'https://w.example.com/api/login' }]);
    const e = call('wmsLogin', ['u', 'p']).error;
    assert.match(e, /fields: success, data, data\.sessionKey/);
    assert.equal(e.includes('secret-value-1'), false, 'never shows values');
    answer = { code: 200, body: { success: false, message: 'Account locked' } };
    for (let i = 0; i < 5; i++) assert.match(call('wmsLogin', ['u', 'p']).error, /Account locked/);
    assert.match(call('wmsLogin', ['u', 'p']).error, /Too many failed WMS sign-ins/);
});

test('WMS pull: small parcel and regular orders use the pick list number (SPK…) as Order #, DNs kept', () => {
    const outbound = [
        { outbound_no: 'DN100', pickinglist_no_byproduct: 'SPK7', carrier_name: 'UPS Ground', ttl_box: 3, ttl_pallet: 1, po_no: 'PO-1', ship_no_later: '2026-11-30', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN101', pickinglist_no_byproduct: 'SPK7', carrier_name: 'UPS Ground', ttl_box: '2', ttl_pallet: 0, po_no: 'PO-2', ship_no_later: '2026-11-28', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN102', pickinglist_no_byproduct: 'SPK8', carrier_name: 'Saia', ttl_box: 40, ttl_pallet: 4, outbound_status: 'ALLOCATED' },      // LTL
        { outbound_no: 'DN103', pickinglist_no_byproduct: 'SPK9', carrier_name: 'FedEx Freight', ttl_pallet: 2, outbound_status: 'ALLOCATED' },  // freight
        { outbound_no: 'DN104', pickinglist_no_byproduct: null, ship_method: 'USPS Priority', outbound_status: 'ALLOCATED' },   // no pick list yet: later
        { outbound_no: 'DN105', pickinglist_no_byproduct: 'SPK10', carrier_name: 'DHL', outbound_status: 'ALLOCATED' },          // DN already in Order Intake
        { outbound_no: 'DN106', pickinglist_no_byproduct: 'SPK11', carrier_name: 'FedEx', outbound_status: 'ALLOCATED' }
    ];
    const tasks = ['SPK7', 'SPK8', 'SPK9', 'SPK10', 'SPK11'].map((g, i) => ({ type: 'PICKING', group_no: g, assigned_to: { SPK7: 'Maria L', SPK11: 'Kim' }[g] || null, created_at: '2026-11-2' + i + ' 09:00:00' }));
    const { call, sheets, fetchBatches } = wmsGs(onusFake(outbound, tasks));
    call('upsertOrders', [[{ orderNumber: 'DN105', customer: 'Acme' }, { orderNumber: 'SPK11', customer: 'Acme' }], { enteredBy: 'Amy' }]);
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.order_number), ['SPK7', 'SPK8', 'SPK9', 'SPK11']);
    assert.deepEqual(r.records.map(x => x.ship_kind), ['Small parcel', 'Regular', 'Regular', 'Small parcel']);
    const spk7 = r.records[0];
    assert.equal(spk7.dn_no, 'DN100, DN101');
    assert.equal(spk7.ttl_box, 5);
    assert.equal(spk7.ttl_pallet, 1);
    assert.equal(spk7.po_no, 'PO-1, PO-2');
    assert.equal(spk7.ship_no_later, '2026-11-28', 'earliest ship-by date');
    assert.equal(spk7.picker_name, 'Maria L');
    assert.equal(spk7.outbound_no, 'DN100', 'original fields kept');
    assert.deepEqual(r.parcel, { pickLists: 4, dns: 5, parcelOrders: 2, waitingForPickList: 0, alreadyAsDn: 1, regularSeveralDns: [] });
    assert.equal(r.pickers.notCommitted, 1, 'DN104 has no pick list = not committed yet');
    assert.equal(spk7.committed_at, '2026-11-20 09:00:00', 'release date = the pick list task created_at, unchanged');
    assert.ok(r.keys.includes('order_number'));
    // The pick-task query goes out together with the first order pages, not after them
    assert.ok(fetchBatches[0].some(u => u.includes('/task/')) && fetchBatches[0].some(u => u.includes('/outbound/')), JSON.stringify(fetchBatches[0]));
    assert.equal(typeof r.seconds.total, 'number');
    // Fill missing pickers matches small parcel orders by their SPK number
    call('upsertOrders', [[{ orderNumber: 'DN101', customer: 'Acme' }], { enteredBy: 'Amy' }]);   // still under its DN: gets the picker too
    const before = JSON.stringify(sheets.get('Orders').rows[1]);
    const fill = call('wmsFillPickers', [{ apply: false }]);
    assert.deepEqual(fill.fills, [{ orderNumber: 'SPK11', picker: 'Kim' }, { orderNumber: 'DN101', picker: 'Maria L' }]);
    assert.equal(JSON.stringify(sheets.get('Orders').rows[1]), before);
});

test('WMS pull: a WMS warehouse (wh_no) must be chosen; only its orders and pick tasks are used', () => {
    const outbound = [
        { outbound_no: 'DN1', wh_no: 'ONUS-ONT', pickinglist_no_byproduct: 'SPK1', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN2', wh_no: 'ONUS-CHINO', pickinglist_no_byproduct: 'SPK2', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN3', wh_no: 'onus-ont ', pickinglist_no_byproduct: 'SPK3', outbound_status: 'ALLOCATED' }
    ];
    const tasks = [
        { type: 'PICKING', group_no: 'SPK1', wh_no: 'ONUS-ONT', assigned_to: 'Maria L', created_at: '2026-11-24 10:00:00' },
        { type: 'PICKING', group_no: 'SPK2', wh_no: 'ONUS-CHINO', assigned_to: 'Chino Pat', created_at: '2026-11-24 10:00:00' },
        { type: 'PICKING', group_no: 'SPK3', wh_no: 'ONUS-CHINO', assigned_to: 'Wrong WH', created_at: '2026-11-24 10:00:00' }   // task of another warehouse: not used
    ];
    const { call } = wmsGs(onusFake(outbound, tasks));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    // Test connection works without a choice and lists the warehouses it saw
    const t = call('wmsPullFetch', [{ test: true }]);
    assert.equal(t.ok, true, t.error);
    assert.deepEqual(t.warehouses, { 'ONUS-ONT': 1, 'ONUS-CHINO': 1, 'onus-ont': 1 });
    // A pull (and Fill missing pickers) needs one chosen
    const no = call('wmsPullFetch', [{}]);
    assert.equal(no.ok, false);
    assert.equal(no.needWarehouse, true);
    assert.match(no.error, /Choose the WMS warehouse/);
    assert.equal(call('wmsFillPickers', [{ apply: false }]).needWarehouse, true);
    call('wmsPullSaveConfig', [Object.assign({}, ONUS_CFG, { whNo: 'ONUS-ONT' }), 'tok']);
    assert.equal(call('wmsPullGetConfig', []).config.whNo, 'ONUS-ONT');
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.outbound_no), ['DN1', 'DN3'], 'CHINO left out; DN3 comes in without a picker (its task is of another warehouse)');
    assert.equal(r.records[1].picker_name, '', 'no picker from another warehouse\'s task');
    assert.equal(r.otherWarehouse, 1);
    assert.equal(r.records[0].picker_name, 'Maria L');
});

test('WMS pull: an order with no pick list (not committed) never comes in; parcel carriers recognised from codes', () => {
    const outbound = [
        { outbound_no: 'DN2611272478', pickinglist_no_byproduct: null, carrier_name: 'UPS_GROUND', outbound_status: 'ALLOCATED' },   // no SPK yet
        { outbound_no: 'DN2', pickinglist_no_byproduct: '', carrier_name: 'Saia', outbound_status: 'ALLOCATED' },                   // regular, not committed
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK3', scac: 'FDEG', outbound_status: 'ALLOCATED' },                       // FedEx by SCAC
        { outbound_no: 'DN4', pickinglist_no_byproduct: 'SPK4', carrier_name: 'UPS_GROUND', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN5', pickinglist_no_byproduct: 'SPK5', carrier_name: 'UPS-Freight', scac: 'UPGF', outbound_status: 'ALLOCATED' },  // freight
        { outbound_no: 'DN6', pickinglist_no_byproduct: 'SPK6', carrier_name: 'Saia', outbound_status: 'ALLOCATED' }
    ];
    // Without the task API too: the blank pick list alone leaves them out
    const cfg = Object.assign({}, ONUS_CFG, { taskUrl: '' });
    const { call } = wmsGs(onusFake(outbound, []));
    call('wmsPullSaveConfig', [cfg, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.order_number), ['SPK3', 'SPK4', 'SPK5', 'SPK6']);
    assert.deepEqual(r.records.map(x => x.ship_kind), ['Small parcel', 'Small parcel', 'Regular', 'Regular']);
    assert.equal(r.notCommitted, 2);
});

test('WMS pull: a drop ship order with the pick list missing or a placeholder ("-", "N/A") is not pulled in', () => {
    const outbound = [
        { outbound_no: 'DN2611273651', outbound_type: 'dropship', carrier_name: 'FedEx', outbound_status: 'ALLOCATED' },          // field left out
        { outbound_no: 'DN7', pickinglist_no_byproduct: '-', outbound_type: 'dropship', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN8', pickinglist_no_byproduct: 'N/A', outbound_type: 'dropship', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN9', pickinglist_no_byproduct: 'null', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN10', pickinglist_no_byproduct: 'SPK10', carrier_name: 'Saia', outbound_status: 'ALLOCATED' }
    ];
    for (const taskUrl of ['', ONUS_CFG.taskUrl]) {
        const tasks = [{ type: 'PICKING', group_no: 'SPK10', created_at: '2026-11-27 09:00:00' }, { type: 'PICKING', group_no: '-', created_at: '2026-11-27 09:00:00' }];
        const { call } = wmsGs(onusFake(outbound, tasks));
        call('wmsPullSaveConfig', [Object.assign({}, ONUS_CFG, { taskUrl }), 'tok']);
        const r = call('wmsPullFetch', [{}]);
        assert.equal(r.ok, true, r.error);
        assert.deepEqual(r.records.map(x => x.order_number), ['SPK10'], 'task API ' + (taskUrl ? 'set' : 'blank'));
        assert.equal(r.notCommitted, 4);
    }
});

test('WMS pull: drop ship orders are small parcel — Order # is the SPK pick list even with no carrier', () => {
    const outbound = [
        { outbound_no: 'DN2611273651', pickinglist_no_byproduct: 'SPK202611270050', outbound_type: 'dropship', carrier_name: null, ttl_pallet: 1, outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN2611273148', pickinglist_no_byproduct: 'SPK202611270050', outbound_type: 'Drop Ship', carrier_name: '', ttl_pallet: 2, outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN2611273652', pickinglist_no_byproduct: 'SPK202611270060', outbound_type: 'regular', carrier_name: null, outbound_status: 'ALLOCATED' }
    ];
    const tasks = [{ type: 'PICKING', group_no: 'SPK202611270050', assigned_to: 'picker4', created_at: '2026-11-27 12:40:00' },
                   { type: 'PICKING', group_no: 'SPK202611270060', assigned_to: 'picker4', created_at: '2026-11-27 12:45:00' }];
    const { call } = wmsGs(onusFake(outbound, tasks));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.order_number), ['SPK202611270050', 'SPK202611270060']);
    assert.deepEqual(r.records.map(x => x.ship_kind), ['Small parcel', 'Regular']);
    assert.equal(r.records[0].dn_no, 'DN2611273651, DN2611273148');
    assert.equal(r.records[0].ttl_pallet, 3);
});

test('picker names: PDA account → person name per warehouse; saved Pickers get the name, the WMS pull shows it', () => {
    const outbound = [{ outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', outbound_type: 'regular', outbound_status: 'ALLOCATED' }];
    const tasks = [{ type: 'PICKING', group_no: 'SPK1', assigned_to: 'picker4', created_at: '2026-11-27 12:40:00' }];
    const { call, props } = wmsGs(onusFake(outbound, tasks));
    assert.deepEqual(call('getPickerNames', []).names, {});
    assert.match(call('savePickerNames', [[{ account: 'picker4', name: '' }]]).error, /both/);
    assert.match(call('savePickerNames', [[{ account: 'picker4', name: 'A' }, { account: 'PICKER4', name: 'B' }]]).error, /twice/);
    const saved = call('savePickerNames', [[{ account: 'Picker4', name: 'Maria Lopez' }, { account: 'picker1', name: 'Jose Martinez' }, { account: '', name: '' }]]);
    assert.equal(saved.ok, true, saved.error);
    assert.deepEqual(saved.names, { picker4: 'Maria Lopez', picker1: 'Jose Martinez' });
    assert.ok(props.PICKER_NAMES, 'ONT list in its own property');
    // Pull: picker_name is the person, picker_account the PDA login
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.records[0].picker_name, 'Maria Lopez');
    assert.equal(r.records[0].picker_account, 'picker4');
    // Saving orders: an account becomes the name; a typed name or an unknown account stays as it is
    call('upsertOrders', [[
        { orderNumber: 'DN-A', customer: 'Acme', picker: 'PICKER1' },
        { orderNumber: 'DN-B', customer: 'Acme', picker: 'Kim Lee' },
        { orderNumber: 'DN-C', customer: 'Acme', picker: 'picker9' }
    ], { enteredBy: 'Amy' }]);
    const by = Object.fromEntries(call('listOrders', []).orders.map(o => [o.orderNumber, o.picker]));
    assert.deepEqual([by['DN-A'], by['DN-B'], by['DN-C']], ['Jose Martinez', 'Kim Lee', 'picker9']);
    // The WMS push key can't read or change the list
    assert.equal(call('getPickerNames', [], 'wms-key-1').ok, false);
});

test('bulk delete: CS code only; floor-touched orders kept; deleted rows copied to the Deleted tab first', () => {
    const { call, sheets, ctx } = wmsGs();
    call('upsertOrders', [['A1', 'A2', 'A3', 'A4', 'KEEP', 'STAGED', 'SHIPPED'].map(n => ({ orderNumber: n, customer: 'Acme' })), { enteredBy: 'Amy' }]);
    const state = { columns: [{ id: 'c1', name: 'S51' }], pallets: [{ id: 'p1', columnId: 'c1', orderNumber: 'STAGED', createdAt: 1 }],
        shippedPallets: [{ id: 'p2', orderNumber: 'SHIPPED', shippedAt: 2 }] };
    ctx.api({ fn: 'saveBoardState', key: 'secret-1', args: [JSON.stringify(state), null] });
    // Not for the floor code or the WMS API key; a name is needed
    assert.equal(JSON.parse(JSON.stringify(ctx.api({ fn: 'deleteOrders', key: 'secret-1', args: [['A1'], { by: 'X' }] }))).ok, false);
    assert.equal(call('deleteOrders', [['A1'], { by: 'X' }], 'wms-key-1').ok, false);
    assert.match(call('deleteOrders', [['A1'], {}]).error, /name/);
    const r = call('deleteOrders', [['a1', 'A2', 'A4', 'STAGED', 'SHIPPED', 'NOPE'], { by: 'Amy' }]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.deletedOrders.sort(), ['A1', 'A2', 'A4']);
    assert.deepEqual(r.keptOnBoard.sort(), ['SHIPPED', 'STAGED']);
    assert.deepEqual(r.notFound, ['NOPE']);
    const left = call('listOrders', [{ days: 0 }]).orders.map(o => o.orderNumber).sort();
    assert.deepEqual(left, ['A3', 'KEEP', 'SHIPPED', 'STAGED']);
    const log = sheets.get('Orders Deleted').rows;
    assert.equal(log[0].at(-1), 'Deleted By');
    assert.deepEqual(log.slice(1).map(x => [x[0], x.at(-1)]).sort(), [['A1', 'Amy'], ['A2', 'Amy'], ['A4', 'Amy']]);
    assert.equal(log[1][1], 'Acme', 'the whole order is kept');
});

test('WMS login: Save settings never stores the username on the server; older saved usernames are removed', () => {
    const { call, props } = wmsGs();
    const cfg = { url: 'https://w.example.com/q', auth: 'login', loginUrl: 'https://w.example.com/api/login', username: 'jli@ongfs.com' };
    const r = call('wmsPullSaveConfig', [cfg, 'pw-should-not-save']);
    assert.equal(r.config.username, undefined);
    assert.equal(JSON.stringify(props).includes('jli@ongfs.com'), false);
    assert.equal(JSON.stringify(props).includes('pw-should-not-save'), false);
    // Basic auth still needs its username on the server (it sends it on every request)
    assert.equal(call('wmsPullSaveConfig', [Object.assign({}, cfg, { auth: 'basic' }), 'x']).config.username, 'jli@ongfs.com');
    // A username saved by an older version (and an old sign-in with the user) is removed when settings are read
    props.WMS_PULL_CONFIG = JSON.stringify(cfg);
    props.WMS_PULL_TOKEN = JSON.stringify({ token: 't', user: 'jli@ongfs.com', at: 1, expires: 0 });
    const g = call('wmsPullGetConfig', []);
    assert.equal(g.config.username, undefined);
    assert.ok(g.login, 'still signed in');
    assert.equal(JSON.stringify(props).includes('jli@ongfs.com'), false);
});

test('batch ship / appt date: only that field (and Updated) changes; unknown orders are not created', () => {
    const { call, ctx } = wmsGs();
    call('upsertOrders', [[{ orderNumber: 'B1', customer: 'Acme', shipDate: '11/20', carrier: 'Saia' }, { orderNumber: 'B2', customer: 'Acme' }, { orderNumber: 'B3', customer: 'Acme', shipDate: '11/21' }], { enteredBy: 'Amy' }]);
    assert.match(call('setShipDates', [['B1'], '2026-11-30', {}]).error, /name/);
    assert.equal(call('setShipDates', [['B1'], '2026-11-30', { by: 'X' }], 'wms-key-1').ok, false, 'not for the WMS API key');
    const r = call('setShipDates', [['b1', 'B2', 'NOPE'], '2026-11-30', { by: 'Bob' }]);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.updated, 2);
    assert.deepEqual(r.notFound, ['NOPE']);
    const by = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(o => [o.orderNumber, o]));
    assert.equal(by.B1.shipDate, '2026-11-30');
    assert.equal(by.B2.shipDate, '2026-11-30');
    assert.equal(by.B3.shipDate, '11/21', 'not selected: unchanged');
    assert.equal(by.B1.enteredBy, 'Amy', 'Entered By is not changed');
    assert.equal(by.B1.carrier, 'Saia');
    assert.equal(by.NOPE, undefined, 'not created');
    // The floor code may set it too; blank clears it
    assert.equal(JSON.parse(JSON.stringify(ctx.api({ fn: 'setShipDates', key: 'secret-1', args: [['B1'], '', { by: 'Floor' }] }))).ok, true);
    assert.equal(call('listOrders', [{ days: 0 }]).orders.find(o => o.orderNumber === 'B1').shipDate, '');
});

test('lane flash: the staging page sends a search, the dashboard reads it with the board (floor code only)', () => {
    const { ctx, call } = wmsGs();
    const api = (fn, args, key = 'secret-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    assert.equal(api('loadBoardState', []).flash, null);
    assert.equal(call('flashLanes', [{ label: 'x', lanes: ['S51'] }]).ok, false, 'not for the CS code');
    assert.match(api('flashLanes', [{ label: 'x', lanes: [] }]).error, /No lanes/);
    assert.match(api('flashLanes', [{ label: 'x', lanes: Array.from({ length: 81 }, (_, i) => 'S' + i) }]).error, /specific/);
    const r = api('flashLanes', [{ label: 'DN123', kind: 'order', lanes: ['S51', 'S52'] }]);
    assert.equal(r.ok, true, r.error);
    const f = api('loadBoardState', []).flash;
    assert.deepEqual([f.id, f.kind, f.label, f.lanes], [r.id, 'order', 'DN123', ['S51', 'S52']]);
    assert.ok(f.ageMs >= 0 && f.ageMs < 5000);
    assert.equal(api('flashLanes', [{ label: 'y', kind: 'weird', lanes: ['S1'] }]).ok, true);
    assert.equal(api('loadBoardState', []).flash.kind, 'search');
});

test('wmsExplain: says why a DN / pick list is not pulled, or which Order # it would get (nothing saved)', () => {
    const outbound = [
        { outbound_no: 'DN1', order_no: 'OB1', pickinglist_no_byproduct: 'SPK202611300121', outbound_type: 'dropship', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN2', order_no: 'OB2', pickinglist_no_byproduct: 'SPK202611300121', outbound_type: 'dropship', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK8', carrier_name: 'UPS', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN9', pickinglist_no_byproduct: 'SPK9', carrier_name: 'Saia', outbound_status: 'ALLOCATED' },
        { outbound_no: 'DN10', pickinglist_no_byproduct: 'SPK10', carrier_name: 'Saia', outbound_status: 'SHIPPED' }
    ];
    const tasks = [{ type: 'PICKING', group_no: 'SPK202611300121', assigned_to: 'picker4', created_at: '2026-11-30 09:00:00' },
                   { type: 'PICKING', group_no: 'SPK9', assigned_to: 'picker1', created_at: '2026-11-30 10:00:00' },
                   { type: 'PICKING', group_no: 'SPK10', created_at: '2026-11-29 10:00:00' }];
    const { call, sheets } = wmsGs(onusFake(outbound, tasks));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    call('upsertOrders', [[{ orderNumber: 'DN2', customer: 'Acme' }], { enteredBy: 'Amy' }]);
    const before = JSON.stringify(sheets.get('Orders').rows);
    // Pick list blocked by a DN already in Order Intake
    const a = call('wmsExplain', ['spk202611300121']);
    assert.equal(a.ok, true, a.error);
    assert.equal(a.found, true);
    assert.equal(a.rows.length, 2);
    assert.equal(a.rows[0].orderNumber, 'SPK202611300121');
    assert.equal(a.rows[0].smallParcel, true);
    assert.deepEqual(a.rows[0].dnsOnPickList, ['DN1', 'DN2']);
    assert.equal(a.rows[0].task.picker, 'picker4');
    assert.equal(a.rows[0].wouldImport, false);
    assert.match(a.rows[0].reasons.join(' '), /DN2 on this pick list is already in Order Intake/);
    // No picking task / no picker yet: still pulled, without a picker
    const nt = call('wmsExplain', ['DN3']).rows[0];
    assert.equal(nt.wouldImport, true);
    assert.equal(nt.task, null);
    assert.equal(nt.orderNumber, 'SPK8');
    // Fine: would come in under its SPK
    const ok = call('wmsExplain', ['SPK9']).rows[0];
    assert.equal(ok.wouldImport, true);
    assert.equal(ok.orderNumber, 'SPK9');
    // Shipped: left out by the rule
    assert.match(call('wmsExplain', ['DN10']).rows[0].reasons.join(' '), /SHIPPED/);
    // Not sent by the WMS at all; OB number also works
    const nf = call('wmsExplain', ['NOPE']);
    assert.equal(nf.found, false);
    assert.match(nf.reasons[0], /Not in the \d+ orders/);
    assert.equal(call('wmsExplain', ['OB1']).rows[0].dn, 'DN1');
    assert.equal(JSON.stringify(sheets.get('Orders').rows), before, 'nothing saved');
});

test('WMS pull: a pick list without a picking task or picker still comes in; the picker is filled later', () => {
    const outbound = [
        { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK202611300121', outbound_type: 'dropship', outbound_status: 'ALLOCATED' },   // no task yet
        { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK5', carrier_name: 'Saia', outbound_status: 'ALLOCATED' },                    // task, no picker
        { outbound_no: 'DN3', pickinglist_no_byproduct: null, carrier_name: 'Saia', outbound_status: 'ALLOCATED' }                       // no pick list: not committed
    ];
    const tasks = [{ type: 'PICKING', group_no: 'SPK5', assigned_to: null, created_at: '2026-11-30 10:00:00' }];
    const { call } = wmsGs(onusFake(outbound, tasks));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{}]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.order_number), ['SPK202611300121', 'SPK5']);
    assert.equal(r.records[0].picker_name, '');
    assert.equal(r.records[0].committed_at, '', 'no task: release date is set at import');
    assert.equal(r.records[1].committed_at, '2026-11-30 10:00:00');
    assert.equal(r.notCommitted, 1);
});

test('WMS pull: created date range (warehouse day); a pick list stays whole; no created_at → no filter', () => {
    const outbound = [
        { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', carrier_name: 'Saia', created_at: '2026-11-30T17:00:00+00:00', outbound_status: 'ALLOCATED' },   // Nov 30 9am PT
        { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK2', carrier_name: 'Saia', created_at: '2026-11-30T05:00:00+00:00', outbound_status: 'ALLOCATED' },   // Nov 29 9pm PT
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK3', carrier_name: 'Saia', created_at: '2026-11-28T20:00:00+00:00', outbound_status: 'ALLOCATED' },   // Nov 28 → out
        { outbound_no: 'DN4', pickinglist_no_byproduct: 'SPK9', outbound_type: 'dropship', created_at: '2026-11-30 08:00:00', outbound_status: 'ALLOCATED' },    // no zone: Nov 30
        { outbound_no: 'DN5', pickinglist_no_byproduct: 'SPK9', outbound_type: 'dropship', created_at: '2026-11-20 08:00:00', outbound_status: 'ALLOCATED' }     // old, but on SPK9 → kept
    ];
    const { call } = wmsGs(onusFake(outbound, []));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r = call('wmsPullFetch', [{ createdFrom: '2026-11-29', createdTo: '2026-11-30' }]);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.records.map(x => x.order_number), ['SPK1', 'SPK2', 'SPK9']);
    assert.equal(r.records[2].dn_no, 'DN4, DN5', 'the pick list stays whole');
    assert.equal(r.created.outOfRange, 1);
    // Only today: the 9pm-yesterday (Pacific) order is out
    assert.deepEqual(call('wmsPullFetch', [{ createdFrom: '2026-11-30', createdTo: '2026-11-30' }]).records.map(x => x.order_number), ['SPK1', 'SPK9']);
    // No range: everything
    assert.equal(call('wmsPullFetch', [{}]).records.length, 4);
    // A WMS without created_at: the range isn't applied
    const { call: call2 } = wmsGs(onusFake(outbound.map(({ created_at, ...o }) => o), []));
    call2('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const r2 = call2('wmsPullFetch', [{ createdFrom: '2026-11-30', createdTo: '2026-11-30' }]);
    assert.equal(r2.records.length, 4);
    assert.equal(r2.created.noField, true);
});

test('shipDock: ships only the pallets seen at that dock, like the staging page; floor code only; SHIP scan events', () => {
    const { ctx, call, sheets } = wmsGs();
    const api = (fn, args, key = 'secret-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const state = { columns: [{ id: 'c1', name: 'S51' }, { id: 'c2', name: 'S52' }],
        pallets: [
            { id: 'p1', slp: 'SLP1', columnId: 'c1', orderNumber: 'so-1', dockNumber: 'D7', carrier: 'Saia', createdAt: 100 },
            { id: 'p2', slp: 'SLP2', columnId: 'c2', orderNumber: 'SO-1', dockNumber: 'd7', carrier: 'Saia', doubleStacked: true, createdAt: 200 },
            { id: 'p3', slp: 'SLP3', columnId: 'c2', orderNumber: 'SO-2', dockNumber: 'D7', createdAt: 300 },   // arrived after the TV showed D7
            { id: 'p4', slp: 'SLP4', columnId: 'c1', orderNumber: 'SO-3', dockNumber: 'D3', createdAt: 400 },
            { id: 'p5', slp: 'SLP5', columnId: 'c1', orderNumber: 'SO-4', createdAt: 500 }],
        shippedPallets: [{ id: 'old', orderNumber: 'SO-0', shippedAt: Date.now() - 60000 }] };
    api('saveBoardState', [JSON.stringify(state), null]);
    assert.equal(call('shipDock', ['D7', { palletIds: ['p1'] }]).ok, false, 'not for the CS code');
    assert.match(api('shipDock', ['D7', { palletIds: [] }]).error, /No pallets/);
    const r = api('shipDock', ['D7', { palletIds: ['p1', 'p2', 'p4'], by: 'Lee', device: 'TV dashboard' }]);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.shipped, 2, 'p4 is at another dock');
    assert.deepEqual(r.orders, ['SO-1']);
    const after = JSON.parse(api('loadBoardState', []).stateJson);
    assert.deepEqual(after.pallets.map(p => p.id), ['p3', 'p4', 'p5']);
    assert.deepEqual(after.shippedPallets.map(p => p.id), ['p1', 'p2', 'old']);
    const s1 = after.shippedPallets[0];
    assert.deepEqual([s1.slp, s1.orderNumber, s1.fromLocation, s1.dockNumber, s1.carrier, s1.stagedAt], ['SLP1', 'SO-1', 'S51', 'D7', 'Saia', 100]);
    assert.equal(after.shippedPallets[1].doubleStacked, true);
    assert.ok(s1.shippedAt > 1000);
    const log = sheets.get('Scan Log').rows.slice(1);
    assert.deepEqual(log.map(x => [x[1], x[2], x[5], x[10], x[11]]), [['SHIP', 'SLP1', 'D7', 'TV dashboard', 'Lee'], ['SHIP', 'SLP2', 'd7', 'TV dashboard', 'Lee']]);
    // Again: nothing left of what was seen
    assert.match(api('shipDock', ['D7', { palletIds: ['p1', 'p2'] }]).error, /shipped already/);
});

// =====================================================================================
// Pick Planner + Picker Group Board: plan, pick status and settings in the "Pick Plan" tab
// =====================================================================================
function pickGs() {
    const props = { CS_CODE: 'cs-1', WMS_API_KEY: 'wms-key-1' };
    const gs = loadCodeGs({ extraProps: props });
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(gs.ctx.api({ fn, key, args })));
    return { ...gs, call };
}
const pickList = (id, extra = {}) => ({ id, pl: 'PL-' + id, order: id.split('#')[0], part: 1, parts: 1, cartons: 5, group: 'etek', lane: 'drop', sub: 1, channel: 'TikTok', prev: 0, rel: 600, ...extra });

test('Pick plan: floor and CS codes may use it, the WMS key may not', () => {
    const { call } = pickGs();
    assert.equal(call('loadPickPlan', [], 'secret-1').ok, true, 'floor code');
    assert.equal(call('loadPickPlan', []).ok, true, 'CS code');
    for (const fn of ['loadPickPlan', 'savePickPlan', 'setPickStatus', 'clearPickStatus', 'savePickSettings']) {
        assert.equal(call(fn, [], 'wms-key-1').ok, false, fn + ' is not for the WMS key');
    }
    const empty = call('loadPickPlan', []);
    assert.deepEqual([empty.plan, empty.status, empty.settings], [null, {}, null]);
});

test('Pick plan: saved plan is cleaned, validated and read back', () => {
    const { call, sheets } = pickGs();
    assert.match(call('savePickPlan', [{ day: '2026-12-04', version: '1.20' }, 'Lee']).error, /no pick lists/);
    assert.match(call('savePickPlan', [{ day: 'today', version: '1.20', lists: [] }, 'Lee']).error, /YYYY-MM-DD/);
    const r = call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: [pickList('DN1', { evil: 'x', picker: 'Jose' }), pickList('DN2#1'), { pl: 'no id' }],
        pickers: [{ name: 'Jose', group: 'etek', team: '1', speed: 9 }], arranged: ['DN1', 'DN2'], runs: [{ n: 1 }] }, 'Lee']);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.lists, 2, 'a list without id is dropped');
    const back = call('loadPickPlan', []);
    assert.equal(back.plan.day, '2026-12-04');
    assert.equal(back.plan.savedBy, 'Lee');
    assert.deepEqual(back.plan.lists.map(l => l.id), ['DN1', 'DN2#1']);
    assert.equal('evil' in back.plan.lists[0], false, 'unknown fields are not stored');
    assert.equal(back.plan.lists[0].picker, 'Jose');
    assert.deepEqual(back.plan.pickers, [{ name: 'Jose', group: 'etek', team: '1' }]);
    assert.deepEqual(back.plan.arranged, ['DN1', 'DN2']);
    assert.ok(back.planUpdatedAt);
    assert.deepEqual(sheets.get('Pick Plan').rows[0], ['Key', 'Part', 'Updated', 'Data']);
});

test('Pick plan: a big plan is split into chunks and a smaller one removes the extra rows', () => {
    const { call, sheets } = pickGs();
    const lists = Array.from({ length: 900 }, (_, i) => pickList('DN' + i, { channel: 'x'.repeat(100) }));
    assert.equal(call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists }, 'Lee']).ok, true);
    call('setPickStatus', ['DN1', 'picking', 'Ana']);
    const rows = () => sheets.get('Pick Plan').rows.slice(1).filter(r => r && r[0]);
    const planRows = rows().filter(r => r[0] === 'plan');
    assert.ok(planRows.length > 1, 'split into ' + planRows.length + ' chunks');
    assert.equal(call('loadPickPlan', []).plan.lists.length, 900);
    assert.equal(call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: [pickList('DN1')] }, 'Lee']).ok, true);
    assert.equal(rows().filter(r => r[0] === 'plan').length, 1);
    assert.equal(sheets.get('Pick Plan').rows.length, 3, 'header + plan + status, no leftover rows');
    const back = call('loadPickPlan', []);
    assert.equal(back.plan.lists.length, 1);
    assert.equal(back.status.DN1.s, 'picking', 'status kept when the plan is saved again');
    assert.equal(call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: Array.from({ length: 3001 }, (_, i) => pickList('X' + i)) }, 'Lee']).ok, false, 'too many lists');
});

test('Picker names: one person typed several ways is merged everywhere, and later imports are corrected', () => {
    const { call } = pickGs();
    const by = { enteredBy: 'CS Amy' };
    assert.equal(call('upsertOrders', [[
        { orderNumber: 'M1', customer: 'Acme', picker: 'David L.' },
        { orderNumber: 'M2', customer: 'Acme', picker: 'david l' },
        { orderNumber: 'M3', customer: 'Acme', picker: 'Ana P.' }], by]).inserted, 3);
    call('savePickSettings', [{ settings: { autoSchedule: false }, pickers: [{ name: 'David L.', group: 'ss', groups: ['ss'] }, { name: 'DAVID  L', group: 'etek', groups: ['etek'], team: 'A' }, { name: 'Ana P.', group: 'mfyc' }] }, 'Lee']);
    call('savePickPlan', [{ day: '2026-12-04', version: '1.22', lists: [pickList('M2', { picker: 'david l' }), pickList('M3', { picker: 'Ana P.' })], adjust: { M2: { picker: 'DAVID  L' } } }, 'Lee']);
    call('setPickStatus', ['M2', 'picking', 'Lee', null, 'david l']);
    const r = call('mergePickerNames', [['david l', 'DAVID  L'], 'David L.', 'Lee']);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual([r.orders, r.statuses, r.lists, r.roster], [1, 1, 2, 1]);
    const orders = call('listOrders', []).orders;
    assert.deepEqual(['M1', 'M2', 'M3'].map(n => orders.find(o => o.orderNumber === n).picker), ['David L.', 'David L.', 'Ana P.']);
    const back = call('loadPickPlan', []);
    assert.equal(back.status.M2.driver, 'David L.');
    assert.equal(back.status.M2.s, 'picking', 'status kept');
    assert.deepEqual(back.plan.lists.map(l => l.picker), ['David L.', 'Ana P.']);
    assert.equal(back.plan.adjust.M2.picker, 'David L.');
    const dl = back.settings.pickers.filter(p => /david/i.test(p.name));
    assert.equal(dl.length, 1, 'one David left in the roster');
    assert.deepEqual([dl[0].name, dl[0].groups.sort().join(','), dl[0].team], ['David L.', 'etek,ss', 'A'], 'groups joined');
    // the planner saving its rules again keeps the merges
    call('savePickSettings', [{ settings: { autoSchedule: false }, pickers: back.settings.pickers }, 'Lee']);
    assert.equal(call('loadPickPlan', []).settings.nameFixes['david l'], 'David L.');
    // imported later with another spelling (or accents): corrected to the kept name
    call('upsertOrders', [[{ orderNumber: 'M4', customer: 'Acme', picker: ' dávid   L. ' }, { orderNumber: 'M5', customer: 'Acme', picker: 'ana p' }, { orderNumber: 'M6', customer: 'Acme', picker: 'Davide L' }], by]);
    const later = call('listOrders', []).orders;
    assert.deepEqual(['M4', 'M5', 'M6'].map(n => later.find(o => o.orderNumber === n).picker), ['David L.', 'Ana P.', 'Davide L'], 'only the same name is corrected, a different one is left');
    assert.equal(call('mergePickerNames', [['x'], 'Y', 'Lee'], 'wms-key-1').ok, false, 'not for the WMS key');
});

test('Pick plan: an out-of-date planner page cannot overwrite the plan', () => {
    const { call } = pickGs();
    const old = call('savePickPlan', [{ day: '2026-12-04', lists: [pickList('OLD1')] }, 'Jack']);
    assert.equal(old.ok, false); assert.equal(old.outdated, true); assert.match(old.error, /out of date/);
    assert.equal(call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: [pickList('DN1')] }, 'Lee']).ok, true);
    const older = call('savePickPlan', [{ day: '2026-12-04', version: '1.9', lists: [pickList('OLD1')] }, 'Jack']);
    assert.equal(older.outdated, true, '1.9 is older than 1.20'); assert.match(older.error, /v1\.20 is in use/);
    assert.equal(call('savePickPlan', [{ day: '2026-12-04', version: '1.21', lists: [pickList('DN2')] }, 'Lee']).ok, true, 'a newer page may save');
    const back = call('loadPickPlan', []).plan;
    assert.deepEqual(back.lists.map(l => l.id), ['DN2']); assert.equal(back.version, '1.21');
});

test('Pick status: scan station keeps the driver and when each step happened', () => {
    const { call } = pickGs();
    const a = call('setPickStatus', ['DN7', 'picking', 'Lead Lee', null, 'Jose M.']).status.DN7;
    assert.deepEqual([a.s, a.driver, a.assignedBy], ['picking', 'Jose M.', 'Lead Lee']);
    assert.ok(a.assignedAt);
    const b = call('setPickStatus', ['DN7', 'picked', 'Jose M.']).status.DN7;
    assert.deepEqual([b.s, b.driver, b.pickedBy, b.assignedAt], ['picked', 'Jose M.', 'Jose M.', a.assignedAt], 'driver and assign time kept');
    const c = call('setPickStatus', ['DN7', 'packed', 'Packer Kim', 3]).status.DN7;
    assert.deepEqual([c.s, c.pallets, c.driver, c.packedBy, c.pickedAt], ['packed', 3, 'Jose M.', 'Packer Kim', b.pickedAt]);
    assert.equal(call('setPickStatus', ['DN7', 'picking', 'Lead Lee', null, 'Ana P.']).status.DN7.driver, 'Ana P.', 'reassign');
});

test('Pick status: picking / picked / packed, waiting removes, clear keeps packed', () => {
    const { call } = pickGs();
    assert.match(call('setPickStatus', ['', 'picking', 'Ana']).error, /missing/);
    assert.match(call('setPickStatus', ['DN1', 'lost', 'Ana']).error, /Status must be/);
    assert.match(call('setPickStatus', ['DN1', 'packed', 'Ana', 1.5]).error, /whole number/);
    assert.match(call('setPickStatus', ['DN1', 'packed', 'Ana', -1]).error, /whole number/);
    assert.equal(call('setPickStatus', ['DN1', 'picking', 'Ana']).status.DN1.s, 'picking');
    assert.equal(call('setPickStatus', ['DN2', 'picked', 'Ana']).ok, true);
    const p = call('setPickStatus', ['DN3', 'PACKED', 'Lee', 2]);
    assert.deepEqual([p.status.DN3.s, p.status.DN3.pallets, p.status.DN3.by], ['packed', 2, 'Lee']);
    assert.equal('DN1' in call('setPickStatus', ['DN1', 'waiting', 'Ana']).status, false);
    const c = call('clearPickStatus', [true]);
    assert.deepEqual(Object.keys(c.status), ['DN3']);
    assert.deepEqual(call('loadPickPlan', [], 'secret-1').status, c.status, 'the floor code sees the same map');
    assert.deepEqual(call('clearPickStatus', [false]).status, {});
});

test('Pick settings: shared between PCs, must be an object', () => {
    const { call } = pickGs();
    assert.equal(call('savePickSettings', [['x'], 'Lee']).ok, false);
    assert.equal(call('savePickSettings', [{ big: 'x'.repeat(100001) }, 'Lee']).ok, false);
    assert.equal(call('savePickSettings', [{ settings: { groupKeys: { mfyc: 'mfyc, pena co' } }, pickers: [{ name: 'Ana', group: 'mfyc' }] }, 'Lee']).ok, true);
    const s = call('loadPickPlan', [], 'secret-1').settings;
    assert.equal(s.settings.groupKeys.mfyc, 'mfyc, pena co');
    assert.equal(s.pickers[0].name, 'Ana');
    assert.equal(s.savedBy, 'Lee');
});

test('Pick plan: each warehouse has its own tab', () => {
    const gs = loadCodeGs({ chinoCode: 'chino-1' });
    const api = (fn, args, key, warehouse) => JSON.parse(JSON.stringify(gs.ctx.api({ fn, key, args, warehouse })));
    api('setPickStatus', ['DN1', 'picking', 'Ana'], 'secret-1');
    assert.equal(api('loadPickPlan', [], 'secret-1', 'CHINO').ok, false, 'the ONT code does not open CHINO');
    assert.deepEqual(api('loadPickPlan', [], 'chino-1', 'CHINO').status, {});
    assert.equal(api('loadPickPlan', [], 'secret-1').status.DN1.s, 'picking');
    assert.ok(gs.sheets.get('Pick Plan CHINO'));
});

// ---------- shared browser modules: pick-rules.js and pick-cloud.js ----------
function loadPickModules(storage = {}) {
    const win = {
        localStorage: { getItem: k => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: k => { delete storage[k]; } },
        location: { search: '' }
    };
    const ctx = vm.createContext({ window: win, globalThis: win, URLSearchParams, Date, JSON, Object, Array, String, Number, RegExp, Set, Map, Math, isNaN, setTimeout, clearTimeout });
    for (const f of ['../pick-rules.js', '../pick-cloud.js']) vm.runInContext(readFileSync(new URL(f, import.meta.url), 'utf8'), ctx);
    return { PR: win.PickRules, PC: win.PickCloud, storage, win };
}

test('pick-rules: customer → group, channel word → lane', () => {
    const { PR } = loadPickModules();
    const c = o => { const r = PR.classify(o); return [r.group, r.lane, r.sub ?? null, r.channel]; };   // plain array built here
    assert.deepEqual(c({ customer: 'Etekcity', orderType: 'Drop Ship - VCDF' }), ['etek', 'drop', 0, 'VCDF']);
    assert.deepEqual(c({ customer: 'Etekcity', orderType: 'LTL', freight: true }), ['etek', 'ltl', null, 'LTL']);
    assert.deepEqual(c({ customer: 'Etekcity', orderType: 'Drop Ship - TikTok' }), ['etek', 'drop', 1, 'TikTok']);
    assert.deepEqual(c({ customer: 'MFYC', orderType: 'Drop - Pena' }), ['mfyc', 'pena', null, 'Pena']);
    assert.deepEqual(c({ customer: 'MFYC', notes: 'ss scan' }).slice(0, 2), ['mfyc', 'ssscan']);
    assert.deepEqual(c({ customer: 'SS', orderType: 'SUB - AVC' }).slice(0, 2), ['ss', 'avc'], 'AVC is not read as VC');
    assert.deepEqual(c({ customer: 'SS', orderType: 'SUB - THD' }).slice(0, 2), ['ss', 'vc']);
    assert.deepEqual(c({ customer: 'SS', orderType: 'SUB - Vira' }).slice(0, 2), ['ss', 'vira']);
    assert.equal(PR.classify({ customer: 'Mystery Co' }).unmatched, true);
    assert.equal(PR.classify({ customer: 'Pena Co' }, { mfyc: 'pena co' }).group, 'mfyc', 'words set in Rules');
});

test('pick-rules: VCDF cuts in, previous-day lists next, LTL split across sub-teams, Vira last', () => {
    const { PR } = loadPickModules();
    const etek = PR.GROUPS.find(g => g.id === 'etek'), ss = PR.GROUPS.find(g => g.id === 'ss');
    const items = [
        { id: 'tik', group: 'etek', lane: 'drop', sub: 1, channel: 'TikTok', rel: 500 },
        { id: 'ltlA', group: 'etek', lane: 'ltl', channel: 'LTL', frd: '2026-12-05', carrier: 'Saia', rel: 510, cartons: 100 },
        { id: 'ltlB', group: 'etek', lane: 'ltl', channel: 'LTL', frd: '2026-12-04', carrier: 'Saia', rel: 520, cartons: 30 },
        { id: 'ltlC', group: 'etek', lane: 'ltl', channel: 'LTL', frd: '2026-12-04', carrier: 'ABF', rel: 530, cartons: 30 },
        { id: 'old', group: 'etek', lane: 'drop', sub: 2, channel: 'Wayfair', prev: 1, rel: 0 },
        { id: 'vcdf', group: 'etek', lane: 'drop', sub: 0, channel: 'VCDF', rel: 900 }
    ];
    const plain = v => JSON.parse(JSON.stringify(v));
    const lanes = PR.arrange(etek, items, { teams: true });
    assert.deepEqual(plain(lanes.map(l => l.id)), ['rush', 'cut', 'prev', 'ltl', 'drop', 'hold'], 'Rush and On hold lanes are empty unless set by hand');
    assert.deepEqual(plain(lanes.flatMap(l => l.items).map(o => o.id)), ['vcdf', 'old', 'ltlC', 'ltlB', 'ltlA', 'tik'], 'FRD then carrier');
    assert.deepEqual(['ltlC', 'ltlB', 'ltlA'].map(id => items.find(o => o.id === id).team), ['1', '2', '1'], 'dealt to the sub-team with fewer cartons');
    const next = PR.nextMap(etek, lanes, () => 'waiting', true);
    assert.deepEqual(plain(next), { vcdf: '1', old: '2' }, 'one NEXT per sub-team');
    const ssLanes = PR.arrange(ss, [{ id: 'v', group: 'ss', lane: 'vira' }, { id: 'a', group: 'ss', lane: 'avc' }, { id: 'b', group: 'ss', lane: 'vc' }], {});
    assert.deepEqual(plain(ssLanes.flatMap(l => l.items).map(o => o.id)), ['b', 'a', 'v']);
    assert.deepEqual(PR.rank(items, {}).vcdf, 1);
    // without auto-scheduling: same order, but LTL is one list and the group has one NEXT
    const one = PR.arrange(etek, items, {});
    assert.deepEqual(plain(one.flatMap(l => l.items).map(o => o.id + o.team)), ['vcdf', 'old', 'ltlC', 'ltlB', 'ltlA', 'tik'], 'no sub-team is set');
    assert.deepEqual(plain(PR.nextMap(etek, one, () => 'waiting')), { vcdf: '' });
    assert.deepEqual(plain(PR.nextMap(etek, one, o => (['vcdf', 'old'].includes(o.id) ? 'picked' : 'waiting'))), { ltlC: '' }, 'an LTL list can be NEXT');
    assert.equal(PR.AUTO_SCHEDULE_READY, false, 'automatic scheduling stays locked off until it is ready');
});

test('pick-cloud: Order Intake order → planner row; cancelled and staged orders are left out', () => {
    const { PC } = loadPickModules();
    const rel = new Date(2026, 11, 4, 10, 20);
    const o = PC.toPlannerOrder({ orderNumber: ' DN1 ', customer: 'SS', releasedAt: rel.toISOString(), releaseWindow: '10:00am-12:00pm', cartons: '1,200', readyDate: '2026-12-05', shipDate: '2026-12-06T08:00:00.000Z', orderType: 'SUB - AVC' });
    assert.deepEqual([o.orderNumber, o.releaseDate, o.relMin, o.cartons, o.readyDate], ['DN1', '2026-12-04', 600, 1200, '2026-12-05'], 'window start wins');
    assert.equal(PC.toPlannerOrder({ orderNumber: 'X', releasedAt: rel.toISOString() }).relMin, 620, 'no window: release time');
    assert.equal(PC.windowStart('Other: 5:10 PM'), 17 * 60 + 10);
    assert.equal(PC.isOpen({ orderNumber: 'A', status: 'Released' }), true);
    assert.equal(PC.isOpen({ orderNumber: 'A', status: 'Cancelled' }), false);
    assert.equal(PC.isOpen({ orderNumber: 'A', palletsOnFloor: 2 }), false);
    assert.equal(PC.isOpen({ orderNumber: 'A', palletsShipped: 1 }), false);
    assert.equal(PC.isOpen({ orderNumber: 'A', shippedDate: '2026-12-08' }), false, 'shipped date in Order Intake');
    assert.equal(PC.isOpen({ orderNumber: 'A', wmsShippedAt: '2026-12-08T10:00:00Z' }), false, 'shipped in the WMS');
    assert.equal(PC.isOpen({ orderNumber: '' }), false);
    const sp = JSON.parse(JSON.stringify(PC.splitStatus({ a: { s: 'picking', driver: 'Jose M.', assignedAt: 'T1' }, b: { s: 'packed', pallets: 3 }, c: { s: 'picked' } })));
    assert.deepEqual({ status: sp.status, packed: sp.packed }, { status: { a: 'picking', c: 'picked' }, packed: { b: 3 } });
    assert.deepEqual([sp.info.a.driver, sp.info.a.assignedAt, Object.keys(sp.info).sort().join()], ['Jose M.', 'T1', 'a,b,c'], 'scan station info');
    assert.equal(PC.planToFeed(null), null);
    assert.equal(PC.planToFeed({ day: '2026-12-04', lists: [], savedBy: 'Lee' }, '').source, 'Live, planned by Lee');
});

test('pick-cloud: uses the Order Intake / staging board code and warehouse', () => {
    const { PC } = loadPickModules({ outbound_intake_warehouse: 'CHINO', outbound_access_code_v2_chino: 'floor-c', outbound_intake_user: 'Ana' });
    assert.equal(PC.warehouse(), 'CHINO');
    assert.equal(PC.key(), 'floor-c', 'falls back to the staging board code');
    assert.equal(PC.userName(), 'Ana');
    const t = loadPickModules({ outbound_intake_warehouse: 'TEST' }).PC;
    assert.equal(t.key(), 'test-mode');
    assert.equal(loadPickModules().PC.signedIn(), false);
});

test('pick-rules: customer list pasted from Excel (lines or tabs) needs no commas', () => {
    const { PR } = loadPickModules();
    assert.deepEqual(JSON.parse(JSON.stringify(PR.words('Etekcity\r\nLevoit\n\nCosori \n'))), ['etekcity', 'levoit', 'cosori']);
    assert.deepEqual(JSON.parse(JSON.stringify(PR.words('Etekcity\tLevoit\tAcme, Inc.'))), ['etekcity', 'levoit', 'acme, inc.'], 'pasted cells keep commas in a name');
    assert.deepEqual(JSON.parse(JSON.stringify(PR.words('mfyc, pena co'))), ['mfyc', 'pena co'], 'typed list still uses commas');
    assert.equal(PR.classify({ customer: 'Levoit Home' }, { etek: 'Etekcity\nLevoit', mfyc: '', ss: '' }).group, 'etek');
    assert.equal(PR.classify({ customer: 'Acme, Inc.' }, { etek: 'x', mfyc: 'Pena Co\nAcme, Inc.', ss: '' }).group, 'mfyc');
});

test('pick-rules: a driver can work in several groups', () => {
    const { PR } = loadPickModules();
    const plain = v => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(PR.groupsOf({ group: 'ss' })), ['ss'], 'older saved pickers');
    assert.deepEqual(plain(PR.groupsOf({ group: 'etek', groups: ['etek', 'ss', 'ss', 'nope'] })), ['etek', 'ss']);
    assert.deepEqual(plain(PR.groupsOf({ group: 'etek, mfyc' })), ['etek', 'mfyc'], 'as saved on the board');
    assert.deepEqual(plain(PR.groupsOf({})), []);
    const driver = { groups: ['etek', 'mfyc'], team: '2' };
    assert.equal(PR.canPick(driver, 'mfyc', ''), true);
    assert.equal(PR.canPick(driver, 'ss', ''), false);
    assert.equal(PR.canPick(driver, 'etek', '2'), true);
    assert.equal(PR.canPick(driver, 'etek', '1'), false, 'LTL sub-team still applies inside Etek');
    assert.equal(PR.canPick({ groups: ['etek'], team: '' }, 'etek', '1'), true, 'no sub-team: any LTL');
});

test('pick-rules: adjusted by hand: Rush goes first, On hold last, moved group wins', () => {
    const { PR } = loadPickModules();
    const plain = v => JSON.parse(JSON.stringify(v));
    const etek = PR.GROUPS.find(g => g.id === 'etek');
    const items = [
        { id: 'vcdf', group: 'etek', lane: 'drop', sub: 0, channel: 'VCDF', rel: 900 },
        { id: 'tik', group: 'etek', lane: 'drop', sub: 1, channel: 'TikTok', rel: 500, prio: 'rush' },
        { id: 'old', group: 'etek', lane: 'drop', sub: 2, channel: 'Wayfair', prev: 2, rel: 0, prio: 'hold' },
        { id: 'ltl', group: 'etek', lane: 'ltl', channel: 'LTL', frd: '2026-12-04', carrier: 'Saia', rel: 510, cartons: 50 },
        { id: 'vc2', group: 'etek', lane: 'drop', sub: 0, channel: 'VCDF', rel: 950, prio: 'hold' }
    ];
    const lanes = PR.arrange(etek, items, { teams: true });
    assert.deepEqual(plain(lanes.flatMap(l => l.items).map(o => o.id)), ['tik', 'vcdf', 'ltl', 'old', 'vc2'], 'rush beats the VCDF cut-in, hold goes after everything');
    assert.equal(items.find(o => o.id === 'tik').team, '', 'a rushed list is open to both LTL sub-teams');
    assert.deepEqual(plain(PR.nextMap(etek, lanes, () => 'waiting', true)), { tik: '1', vcdf: '2' });
    assert.equal(PR.classify({ customer: 'Etekcity', orderType: 'SUB - AVC' }, null, 'ss').lane, 'avc', 'moved to SS: lane follows SS rules');
    assert.equal(PR.classify({ customer: 'Etekcity' }, null, 'nope').group, 'etek', 'unknown group is ignored');
});

test('Pick plan: manual adjustments and Rush / On hold are saved with the plan', () => {
    const { call } = pickGs();
    const r = call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: [pickList('DN1', { prio: 'rush' }), pickList('DN2', { prio: 'evil' })],
        adjust: { DN1: { prio: 'rush', group: 'ss', junk: 1 }, DN2: { picker: 'Ana' }, DN3: {}, DN4: { prio: 'later' } } }, 'Lee']);
    assert.equal(r.ok, true, r.error);
    const plan = call('loadPickPlan', []).plan;
    assert.deepEqual(plan.lists.map(l => l.prio), ['rush', '']);
    assert.deepEqual(plan.adjust, { DN1: { group: 'ss', picker: '', prio: 'rush' }, DN2: { group: '', picker: 'Ana', prio: '' } });
    assert.deepEqual(call('savePickPlan', [{ day: '2026-12-04', version: '1.20', lists: [], adjust: 'x' }, 'Lee']).ok, true);
    assert.deepEqual(call('loadPickPlan', []).plan.adjust, {});
});

test('pick-rules: lane words are read from Reference and the Customer name too, same rules', () => {
    const { PR } = loadPickModules();
    const c = o => { const r = PR.classify(o); return r.group + '/' + r.lane + (r.sub == null ? '' : '/' + r.sub); };
    assert.equal(c({ customer: 'Etekcity', orderType: 'Drop Ship', reference: 'VCDF-88812' }), 'etek/drop/0', 'VCDF in Reference cuts in');
    assert.equal(c({ customer: 'Etekcity', refType: 'TikTok order', reference: '5512' }), 'etek/drop/1', 'TikTok in Reference type');
    assert.equal(c({ customer: 'Etekcity TikTok Shop', orderType: 'Drop Ship' }), 'etek/drop/1', 'TikTok in the Customer name');
    assert.equal(c({ customer: 'MFYC', reference: 'PENA-2201' }), 'mfyc/pena');
    assert.equal(c({ customer: 'SS', reference: 'AVC 7781' }), 'ss/avc');
    assert.equal(c({ customer: 'SS Repack Center' }), 'ss/repack');
    assert.equal(c({ customer: 'SS', reference: 'PO-VIRA-1' }), 'ss/vira', 'Vira still last');
    assert.equal(c({ customer: 'Pena Home' }), 'mfyc/pena', 'customer not in any group list: the channel word picks the group');
});

test('orders: a new SUB… (LTL) order without a ship date gets one 72 hours after the import; a given date or an update is left alone', () => {
    const { ctx } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const la = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    const want = la(Date.now() + 72 * 3600000);
    assert.equal(call('upsertOrders', [[
        { orderNumber: 'sub2612090001', customer: 'Acme' },
        { orderNumber: 'SUB2612090002', customer: 'Acme', shipDate: '2026-12-20' },
        { orderNumber: 'DN2612090003', customer: 'Acme' }
    ]]).inserted, 3);
    // The WMS push / pull add orders the same way
    assert.equal(call('upsertOrders', [[{ orderNumber: 'SUB2612090004', customer: 'Acme' }], { mode: 'insertOnly' }], 'wms-key-1').inserted, 1);
    const ship = no => call('listOrders', []).orders.find(o => o.orderNumber === no).shipDate;
    assert.equal(ship('SUB2612090001'), want);
    assert.equal(ship('SUB2612090004'), want);
    assert.equal(ship('SUB2612090002'), '2026-12-20', 'a ship date from the import is kept');
    assert.equal(ship('DN2612090003'), '', 'only SUB… orders');
    // Clearing it later is allowed; an update doesn't put it back
    assert.equal(call('setShipDates', [['SUB2612090001'], '', { by: 'Tester' }]).ok, true);
    call('upsertOrders', [[{ orderNumber: 'SUB2612090001', cartons: 5 }]]);
    assert.equal(ship('SUB2612090001'), '');
});


test('orders: small parcel orders without a schedule pickup date get one 36 hours after the release date', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const la = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    const rel = '2026-12-16T18:30:00.000Z';   // 10:30am in LA → +36 h = Dec 17, 10:30pm (LA)
    const want = la(Date.parse(rel) + 36 * 3600000);
    assert.equal(want, '2026-12-17');
    assert.equal(call('upsertOrders', [[
        { orderNumber: 'SPK100', customer: 'Acme', releasedAt: rel },
        { orderNumber: 'DN201', customer: 'Acme', releasedAt: rel, carrier: 'UPS Ground' },
        { orderNumber: 'DN202', customer: 'Acme', releasedAt: rel, orderType: 'Drop Ship' },
        { orderNumber: 'DN203', customer: 'Acme', releasedAt: rel, carrier: 'FedEx', shipDate: '2026-12-20' },
        { orderNumber: 'DN204', customer: 'Acme', releasedAt: rel, carrier: 'FedEx Freight' },
        { orderNumber: 'DN205', customer: 'Acme', releasedAt: rel, carrier: 'Saia' },
        { orderNumber: 'DN206', customer: 'Acme', releasedAt: rel }
    ]]).inserted, 7);
    const ship = no => call('listOrders', [{ days: 0 }]).orders.find(o => o.orderNumber === no).shipDate;
    assert.equal(ship('SPK100'), want, 'pick list order #');
    assert.equal(ship('DN201'), want, 'UPS carrier');
    assert.equal(ship('DN202'), want, 'drop ship');
    assert.equal(ship('DN203'), '2026-12-20', 'a given date is kept');
    assert.equal(ship('DN204'), '', 'freight is not small parcel');
    assert.equal(ship('DN205'), '', 'LTL carrier');
    assert.equal(ship('DN206'), '', 'no carrier yet');
    // The carrier is set later: the date follows
    call('upsertOrders', [[{ orderNumber: 'DN206', carrier: 'USPS' }]]);
    assert.equal(ship('DN206'), want);
    // Cleared on purpose (date sent empty): stays empty
    call('upsertOrders', [[{ orderNumber: 'DN201', shipDate: '' }]]);
    assert.equal(ship('DN201'), '');

    // Orders already in the sheet without a date (saved before this rule) are filled once, when the list is first read
    // after the update; shipped / cancelled ones are not
    ctx.PropertiesService.getScriptProperties().deleteProperty('PARCEL_PICKUP_BACKFILL_Orders');
    const sheet = sheets.get('Orders');
    const head = sheet.rows[0];
    const c = k => head.indexOf({ orderNumber: 'Order #', shipDate: 'Schedule Pickup Date', status: 'Status', shippedDate: 'Shipped Date', carrier: 'Carrier' }[k]);
    const rowOf = no => sheet.rows.find(r => r[c('orderNumber')] === no);
    ['DN202', 'DN206', 'SPK100'].forEach(no => { rowOf(no)[c('shipDate')] = ''; });
    rowOf('DN206')[c('status')] = 'Cancelled';
    rowOf('SPK100')[c('shippedDate')] = '2026-12-17';
    assert.equal(ship('DN202'), want, 'open order filled on read');
    assert.equal(rowOf('DN202')[c('shipDate')], want, 'and saved to the sheet');
    assert.equal(ship('DN206'), '', 'cancelled left alone');
    assert.equal(ship('SPK100'), '', 'shipped left alone');
    assert.equal(ship('DN204'), '', 'freight left alone');
    assert.equal(ship('DN201'), want, 'the cleared one too (it was saved before the rule, as far as the backfill knows)');
    // Only once: cleared later, it stays clear
    call('setShipDates', [['DN202'], '', { by: 'Tester' }]);
    assert.equal(ship('DN202'), '');
});
test('Check WMS shipped: orders the WMS shows shipped get WMS Shipped (DN, pick list when all DNs shipped, DN in Reference); nothing else changes', () => {
    const outbound = [
        { outbound_no: 'DN1', pickinglist_no_byproduct: 'SPK1', outbound_status: 'SHIPPED', outbound_type: 'regular', carrier_name: 'Saia' },
        { outbound_no: 'DN2', pickinglist_no_byproduct: 'SPK2', outbound_status: 'COMMITTED', outbound_type: 'regular', carrier_name: 'Saia' },
        { outbound_no: 'DN3', pickinglist_no_byproduct: 'SPK9', outbound_status: 'SHIPPED', outbound_type: 'dropship' },
        { outbound_no: 'DN4', pickinglist_no_byproduct: 'SPK9', outbound_status: 'SHIPPED', outbound_type: 'dropship' },
        { outbound_no: 'DN5', pickinglist_no_byproduct: 'SPK8', outbound_status: 'SHIPPED', outbound_type: 'dropship' },
        { outbound_no: 'DN6', pickinglist_no_byproduct: 'SPK8', outbound_status: 'ALLOCATED', outbound_type: 'dropship' },
        { outbound_no: 'DN7', pickinglist_no_byproduct: 'SPK7', outbound_status: 'SHIPPED', outbound_type: 'regular', carrier_name: 'XPO' },
        { outbound_no: 'DN8', pickinglist_no_byproduct: 'SPK6', outbound_status: 'SHIPPED', outbound_type: 'regular', carrier_name: 'XPO' }
    ];
    const { call } = wmsGs(onusFake(outbound, []));
    call('wmsPullSaveConfig', [ONUS_CFG, 'tok']);
    const add = list => call('upsertOrders', [list.map(o => ({ customer: 'Acme', ...o })), { enteredBy: 'Tester' }]);
    add([{ orderNumber: 'DN1', shipDate: '2026-12-01' }, { orderNumber: 'DN2' }, { orderNumber: 'SPK9' }, { orderNumber: 'SPK8' },
         { orderNumber: 'SPK7', reference: 'DN7' }, { orderNumber: 'DN8' }, { orderNumber: 'DN-NOT-IN-WMS' }]);
    call('setOrderStatus', ['DN8', 'Cancelled', 'Tester']);
    const r = call('wmsSyncShipped', []);
    assert.equal(r.ok, true, r.error);
    const orders = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(o => [o.orderNumber, o]));
    const st = n => [orders[n].wmsStatus, Boolean(orders[n].wmsShippedAt)];
    assert.deepEqual(st('DN1'), ['SHIPPED', true]);
    assert.deepEqual(st('DN2'), ['COMMITTED', false]);
    assert.deepEqual(st('SPK9'), ['SHIPPED', true], 'all DNs on the pick list shipped');
    assert.deepEqual(st('SPK8'), ['ALLOCATED', false], 'one DN not shipped yet');
    assert.deepEqual(st('SPK7'), ['SHIPPED', true], 'the DN in Reference');
    assert.deepEqual(st('DN8'), ['', false], 'cancelled orders are left alone');
    assert.deepEqual(st('DN-NOT-IN-WMS'), ['', false]);
    assert.deepEqual([r.newlyShipped, r.shipped, r.found, r.notFound], [3, 3, 5, 1]);
    assert.equal(orders.DN1.shipDate, '2026-12-01', 'nothing else changes');
    assert.equal(orders.DN1.customer, 'Acme');
    // Again: nothing new; the first shipped time is kept
    const first = orders.DN1.wmsShippedAt;
    assert.equal(call('wmsSyncShipped', []).newlyShipped, 0);
    assert.equal(call('listOrders', [{ days: 0 }]).orders.find(o => o.orderNumber === 'DN1').wmsShippedAt, first);
    // A later pull never brings a shipped order back (shipped ones are left out, and it's already here anyway)
    assert.equal(call('listOrders', [{ days: 0 }]).orders.length, 7);
});

test('shipped pallets older than 7 days move to the Shipped Pallets tab once a day; Order Intake keeps the counts', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, args, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args })));
    const floor = (fn, args = []) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'secret-1', args })));
    const D = 86400000, now = Date.now();
    call('upsertOrders', [[{ orderNumber: 'OLD1', customer: 'A', pallets: 2 }, { orderNumber: 'NEW1', customer: 'B', pallets: 1 }]]);
    const shipped = [
        { id: 'n1', slp: 'NEW1-01', orderNumber: 'NEW1', fromLocation: 'S51', carrier: 'UPS', stagedAt: now - D, shippedAt: now - 2 * D },
        { id: 'o1', slp: 'OLD1-01', orderNumber: 'OLD1', fromLocation: 'S52', dockNumber: 'DOCK-03', carrier: 'Saia', doubleStacked: true, stagedAt: now - 11 * D, shippedAt: now - 10 * D },
        { id: 'o2', slp: 'OLD1-02', orderNumber: 'OLD1', fromLocation: 'S52', carrier: 'Saia', stagedAt: now - 11 * D, shippedAt: now - 9 * D }
    ];
    // The board saved these before (as it does on every save): Orders tab has the shipped counts
    assert.equal(floor('saveBoardState', [JSON.stringify({ columns: [], pallets: [{ id: 'p1', orderNumber: 'NEW1', columnId: 'x' }], shippedPallets: shipped }), null]).ok, true);

    // First board load of the day archives
    const loaded = floor('loadBoardState');
    const st = JSON.parse(loaded.stateJson);
    assert.deepEqual(st.shippedPallets.map(s => s.id), ['n1'], 'only the last 7 days stay on the board');
    assert.equal(st.pallets.length, 1, 'pallets on the floor untouched');
    const tab = sheets.get('Shipped Pallets').rows;
    assert.equal(tab[0][0], 'Shipped At');
    assert.deepEqual(tab.slice(1).map(r => [r[1], r[2], r[3], r[4], r[5], r[8], r[10], r[12]]), [
        ['OLD1-01', 'OLD1', 'S52', 'DOCK-03', 'Saia', '2x', 'o1', `o1|${now - 10 * D}`],
        ['OLD1-02', 'OLD1', 'S52', '', 'Saia', '', 'o2', `o2|${now - 9 * D}`]
    ], 'oldest first, all details kept');
    assert.ok(tab[1][0] instanceof Date && tab[1][0].getTime() === now - 10 * D, 'Shipped At is a real date-time');

    // Order Intake still sees OLD1 as shipped (count + date in the Orders tab)
    const o = Object.fromEntries(call('listOrders', [{ days: 0 }]).orders.map(x => [x.orderNumber, x]));
    assert.equal(o.OLD1.palletsShipped, 2);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(o.OLD1.shippedDate), 'shipped date kept');
    assert.equal(call('orderProgress', []).progress.OLD1, undefined, 'no longer on the board');

    // Once a day: a device that still has the old pallets puts them back → not archived again today
    floor('saveBoardState', [JSON.stringify({ ...st, shippedPallets: shipped }), null]);
    assert.equal(JSON.parse(floor('loadBoardState').stateJson).shippedPallets.length, 3, 'runs once a day');
    // Next run (e.g. tomorrow): the rows already in the tab are not written twice
    const again = floor('archiveShippedPalletsNow_') ;
    assert.equal(again.ok, false, 'not callable from the pages');
    const r = JSON.parse(JSON.stringify(ctx.archiveShippedPallets_()));
    assert.deepEqual([r.ok, r.archived, r.written, r.kept], [true, 2, 0, 1]);
    assert.equal(sheets.get('Shipped Pallets').rows.length, 3, 'no duplicates');
    assert.equal(JSON.parse(floor('loadBoardState').stateJson).shippedPallets.length, 1);
    // Nothing old: nothing to do
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.archiveShippedPallets_())), { ok: true, archived: 0, kept: 1 });
});

test('merge without a base (just after a reload) does not bring back shipped pallets the cloud archived', () => {
    const { run } = loadApp();
    const D = 86400000, now = Date.now();
    const local = { columns: [], pallets: [], shippedPallets: [{ id: 'old', shippedAt: now - 9 * D }, { id: 'new', shippedAt: now - 60000 }, { id: 'kept', shippedAt: now - 8 * D }] };
    const remote = { columns: [], pallets: [], shippedPallets: [{ id: 'kept', shippedAt: now - 8 * D }] };
    const merged = run(`mergeBoardStates(null, ${JSON.stringify(local)}, ${JSON.stringify(remote)})`);
    assert.deepEqual(merged.shippedPallets.map(s => s.id), ['new', 'kept'], 'archived "old" stays out; just shipped "new" is added');
});

test('parcel pallets: pick lists combined one pallet per carrier, closed, undone, and shipped with the pallet', () => {
    const { ctx, sheets } = intakeGs();
    const call = (fn, ...args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'secret-1', args })));
    const cs = (fn, ...args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'cs-1', args })));
    cs('upsertOrders', [
        { orderNumber: 'P100', customer: 'A', carrier: 'UPS', cartons: 30 },
        { orderNumber: 'SUB200', customer: 'B', carrier: 'UPS', cartons: 12 },
        { orderNumber: 'SPK300', customer: 'C', carrier: 'UPS + FedEx', carrierSplit: 'UPS: 5; FedEx: 8', cartons: 13 },
        { orderNumber: 'P400', customer: 'D', cartons: 3 }
    ], { enteredBy: 'Amy' });
    const a = call('combineParcel', { orderNumber: 'P100', carrier: 'UPS', cartons: 30, by: 'Lee' });
    assert.equal(a.ok, true); assert.equal(a.created, true);
    assert.match(a.pallet.orderNumber, /^PCL-UPS-\d{4}-01$/);
    const pcl = a.pallet.orderNumber;
    const b = call('combineParcel', { orderNumber: 'SUB200', carrier: 'UPS', cartons: 12, by: 'Lee' });
    assert.deepEqual([b.created, b.pallet.orderNumber, b.pallet.cartons], [false, pcl, 42], 'same open UPS pallet');
    assert.equal(call('combineParcel', { orderNumber: 'SUB200', carrier: 'UPS', cartons: 12 }).already, true, 'scanned twice: not added again');
    const c1 = call('combineParcel', { orderNumber: 'SPK300', carrier: 'UPS', cartons: 5 });
    const c2 = call('combineParcel', { orderNumber: 'SPK300', carrier: 'FedEx', cartons: 8 });
    assert.equal(c1.pallet.orderNumber, pcl);
    assert.match(c2.pallet.orderNumber, /^PCL-FEDEX-\d{4}-01$/, 'FedEx gets its own pallet');
    assert.equal(call('combineParcel', { orderNumber: 'P400', cartons: 3 }).needCarrier, true);
    assert.equal(call('combineParcel', { orderNumber: 'NOPE', carrier: 'UPS' }).ok, false);

    const orders = () => Object.fromEntries(cs('listOrders', { days: 0 }).orders.map(o => [o.orderNumber, o]));
    let o = orders();
    assert.equal(o[pcl].combinedOrders, 'P100: 30; SUB200: 12; SPK300: 5');
    assert.deepEqual([o[pcl].customer, o[pcl].carrier, o[pcl].cartons, o[pcl].pallets, o[pcl].combineStatus, o[pcl].createdBy], ['Parcel pallet', 'UPS', 47, 1, 'open', 'Lee']);
    assert.equal(o.SPK300.combinedInto, `${pcl}; ${c2.pallet.orderNumber}`);

    // undo, close, next scan starts pallet 02
    assert.equal(call('removeFromParcelPallet', pcl, 'SUB200', 'Lee').pallet.cartons, 35);
    assert.equal(orders().SUB200.combinedInto, '');
    const closed = call('closeParcelPallet', pcl, 'Lee');
    assert.equal(closed.pallet.status, 'closed');
    assert.match(call('combineParcel', { orderNumber: 'SUB200', carrier: 'UPS', cartons: 12 }).pallet.orderNumber, /-02$/);
    const list = call('listParcelPallets').pallets.map(p => [p.orderNumber.replace(/\d{4}/, 'D'), p.status]);
    assert.deepEqual(list, [['PCL-UPS-D-01', 'closed'], ['PCL-FEDEX-D-01', 'open'], ['PCL-UPS-D-02', 'open']]);

    // the floor stages and ships the UPS pallet: P100 shipped; SPK300 waits for its FedEx pallet
    const now = Date.now();
    call('saveBoardState', JSON.stringify({ columns: [], pallets: [], shippedPallets: [{ id: 'x1', orderNumber: pcl, carrier: 'UPS', shippedAt: now - 60000 }] }), null);
    o = orders();
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(o.P100.shippedDate), 'pick list shipped with its pallet');
    assert.equal(o[pcl].shippedDate, o.P100.shippedDate);
    assert.equal(o.SPK300.shippedDate, '', 'still on an unshipped FedEx pallet');
    const fdx = c2.pallet.orderNumber;
    call('saveBoardState', JSON.stringify({ columns: [], pallets: [], shippedPallets: [{ id: 'x1', orderNumber: pcl, carrier: 'UPS', shippedAt: now - 60000 }, { id: 'x2', orderNumber: fdx, carrier: 'FedEx', shippedAt: now - 30000 }] }), JSON.parse(call('loadBoardState').updatedAt ? JSON.stringify(call('loadBoardState').updatedAt) : 'null'));
    assert.equal(orders().SPK300.shippedDate, o.P100.shippedDate, 'both pallets shipped');
    assert.equal(cs('combineParcel', { orderNumber: 'P400', carrier: 'UPS' }).ok, true, 'CS code may combine too');
});

test('put back: a cancelled order with pallets staged or pick lists in progress is listed, confirmed in place, and never shipped', () => {
    const { ctx } = intakeGs();
    const call = (fn, ...args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'secret-1', args })));
    const cs = (fn, ...args) => JSON.parse(JSON.stringify(ctx.api({ fn, key: 'cs-1', args })));
    cs('upsertOrders', [
        { orderNumber: 'DN1', customer: 'A', carrier: 'Saia', pallets: 2 },
        { orderNumber: 'DN2', customer: 'B', carrier: 'UPS', cartons: 9 },
        { orderNumber: 'DN3', customer: 'C', carrier: 'Estes' },
        { orderNumber: 'DN4', customer: 'D', carrier: 'Estes' }
    ], { enteredBy: 'Amy' });
    const board = { columns: [{ id: 'c1', name: 'S51' }], pallets: [
        { id: 'p1', slp: 'DN1-01', orderNumber: 'DN1', columnId: 'c1', carrier: 'Saia' },
        { id: 'p2', slp: 'DN1-02', orderNumber: 'DN1', columnId: 'c1', dockNumber: 'DOCK-03', carrier: 'Saia' },
        { id: 'p3', slp: 'DN4-01', orderNumber: 'DN4', columnId: 'c1', dockNumber: 'DOCK-03' }], shippedPallets: [] };
    assert.equal(call('saveBoardState', JSON.stringify(board), null).ok, true);
    call('setPickStatus', 'DN2', 'picking', 'Lee', null, 'Jose M.');
    call('setPickStatus', 'DN3', 'picking', 'Lee', null, 'Jose M.');
    call('setPickStatus', 'DN3', 'waiting', 'Lee');   // not started any more: nothing to put back
    // cancelled in Order Intake: when / who
    for (const n of ['DN1', 'DN2', 'DN3']) assert.equal(cs('setOrderStatus', n, 'Cancelled', 'Amy').ok, true);
    const o1 = cs('listOrders', { days: 0 }).orders.find(o => o.orderNumber === 'DN1');
    assert.equal(o1.cancelledBy, 'Amy'); assert.ok(o1.cancelledAt);

    const list = call('putBackList').items;
    assert.deepEqual(list.map(i => [i.orderNumber, i.pallets.map(p => p.lane + (p.dock ? '/' + p.dock : '')), i.lists.map(l => l.id + ':' + l.stage + ':' + l.driver)]),
        [['DN1', ['S51', 'S51/DOCK-03'], []], ['DN2', [], ['DN2:Picking:Jose M.']]], 'DN3 had nothing picked or staged');

    // the TV dashboard's Ship dock never loads a cancelled order
    const sd = call('shipDock', 'DOCK-03', { palletIds: ['p2', 'p3'], by: 'Kim' });
    assert.deepEqual([sd.ok, sd.shipped, sd.cancelledSkipped], [true, 1, 1], 'DN4 ships, DN1 is held');
    assert.equal(call('shipDock', 'DOCK-03', { palletIds: ['p2'] }).cancelled, true);

    // confirm in place
    assert.equal(call('confirmPutBack', 'DN1', {}).needName, true);
    const r1 = call('confirmPutBack', 'DN1', { by: 'Kim' });
    assert.deepEqual([r1.ok, r1.pallets, r1.lists], [true, 2, 0]);
    assert.match(r1.note, /^2 plt from S51, DOCK-03$/);
    const st = JSON.parse(call('loadBoardState').stateJson);
    assert.deepEqual(st.pallets.map(p => p.id), [], 'pallets off the board');
    assert.equal(st.shippedPallets.filter(p => p.orderNumber === 'DN1').length, 0, 'not shipped');
    const r2 = call('confirmPutBack', 'DN2', { by: 'Kim' });
    assert.deepEqual([r2.pallets, r2.lists, r2.note], [0, 1, 'pick list DN2 picking (Jose M.)']);
    assert.equal(call('loadPickPlan').status.DN2, undefined, 'pick list cleared from the planner status');
    assert.deepEqual(call('putBackList').items, []);
    assert.equal(call('confirmPutBack', 'DN2', { by: 'Kim' }).already, true);
    assert.equal(call('confirmPutBack', 'DN4', { by: 'Kim' }).ok, false, 'not cancelled');
    const o = Object.fromEntries(cs('listOrders', { days: 0 }).orders.map(x => [x.orderNumber, x]));
    assert.deepEqual([o.DN1.putBackBy, Boolean(o.DN1.putBackAt)], ['Kim', true]);
    // released again: the put back is kept in the note only
    cs('setOrderStatus', 'DN1', 'Released', 'Amy');
    const again = cs('listOrders', { days: 0 }).orders.find(x => x.orderNumber === 'DN1');
    assert.deepEqual([again.status, again.putBackAt, again.cancelledAt], ['Released', '', '']);
    assert.match(again.putBackNote, /^Released again after put back\. 2 plt/);
});

test('A dropped connection: the answer of a long request is kept and can be fetched with its job id', () => {
    const { call, setup, ctx } = spkGs();
    setup();
    call('upsertOrders', [[{ orderNumber: 'DN1', customer: 'A' }, { orderNumber: 'DN2', customer: 'A' }], { enteredBy: 'Amy' }]);
    const ask = (fn, args, job, key = 'cs-1') => JSON.parse(JSON.stringify(ctx.api({ fn, key, args, job })));
    const direct = ask('wmsSwitchToSpk', [{ apply: false }], 'job-1');
    assert.deepEqual(ask('jobResult', ['job-1']).answer, direct);
    assert.equal(ask('jobResult', ['never']).unknown, true);
    assert.equal(ask('jobResult', ['job-1'], undefined, 'wrong').unauthorized, true);
    // long answers come back whole
    const many = Array.from({ length: 1500 }, (_, i) => ({ orderNumber: 'X' + i, customer: '客户'.repeat(20) }));
    const big = ask('upsertOrders', [many.map(o => ({ ...o, pallets: 'x' })), { enteredBy: 'Amy' }], 'job-2');
    assert.equal(big.errors.length, 1500);
    assert.deepEqual(ask('jobResult', ['job-2']).answer, big);
});

test('Change DN to SPK for the orders of one import only', () => {
    const { call, setup, get, sheets } = spkGs();
    setup();
    call('upsertOrders', [[{ orderNumber: 'DN1', customer: 'A' }, { orderNumber: 'DN2', customer: 'A' }, { orderNumber: 'DN4', customer: 'A' }], { enteredBy: 'Amy' }]);
    const r = call('wmsSwitchToSpk', [{ apply: true, by: 'Amy', only: ['dn2', 'DN4'] }]);
    assert.deepEqual([r.changes.map(c => c.dn), r.openNotFound], [['DN2'], 1]);
    assert.ok(get('SPK2') && get('DN1') && get('DN4'));
    assert.ok([...sheets.keys()].some(n => n.startsWith('Orders before SPK (import) ')));
});

test('Change DN to SPK asks the WMS for exactly these DNs: old orders are found, far beyond the newest ones a pull reads', () => {
    const old = Array.from({ length: 450 }, (_, i) => ({ outbound_no: 'DN9' + String(i).padStart(4, '0'), pickinglist_no_byproduct: 'SPK9' + String(i).padStart(4, '0'), carrier_name: 'Saia', outbound_status: 'SHIPPED', reference_no2: 'R' + i }));
    const wms = [...Array.from({ length: 3000 }, (_, i) => ({ outbound_no: 'NEW' + i, pickinglist_no_byproduct: 'SPKN' + i, outbound_status: 'ALLOCATED' })), ...old,
        { outbound_no: 'DN80001', pickinglist_no_byproduct: 'SPK80', carrier_name: 'UPS', outbound_status: 'SHIPPED' }, { outbound_no: 'DN80002', pickinglist_no_byproduct: 'SPK80', carrier_name: 'UPS', outbound_status: 'SHIPPED' },
        { outbound_no: 'DN70001', pickinglist_no_byproduct: 'SPK70', carrier_name: 'UPS', outbound_status: 'SHIPPED', reference_no2: 'R70' }];
    let biggest = 0, requests = 0;
    const gs = wmsGs((url, o) => {
        const b = JSON.parse(o.payload); requests++;
        const rows = wms.filter(r => Object.entries(b.filterModel || {}).every(([k, f]) => f.values.includes(r[k])));
        Object.values(b.filterModel || {}).forEach(f => { biggest = Math.max(biggest, f.values.length); });
        return { code: 200, body: rows.slice(b.startRow, b.endRow) };
    });
    gs.call('wmsPullSaveConfig', [{ url: 'https://x.example.com/q', method: 'POST', auth: 'bearer', paging: 'rows', pageSize: '100', maxPages: '5', body: '{"filterModel":{}}' }, 't']);
    gs.call('upsertOrders', [[...old.map(r => ({ orderNumber: r.outbound_no, customer: 'A', shippedDate: '2026-12-01' })), { orderNumber: 'DN80001', customer: 'A' }, { orderNumber: 'SPK70', customer: 'A' },
        { orderNumber: 'DN2612015459 + DN2612073539', customer: 'A' }, { orderNumber: 'DN5', customer: 'A' }], { enteredBy: 'Amy' }]);
    const see = gs.call('wmsSwitchToSpk', [{ apply: false }]);
    assert.equal(see.ok, true, see.error);
    assert.deepEqual([see.changes.length, see.check.map(c => c.why), see.fills, see.notFound, see.openNotFound, see.lookedUp], [450, ['SPK80 also has DN80002'], 1, 2, 2, true]);
    assert.ok(biggest <= 200 && requests <= 8, `${requests} requests, up to ${biggest} numbers`);
    const done = gs.call('wmsSwitchToSpk', [{ apply: true, by: 'Amy' }]);
    assert.equal(done.changes.length, 450);
    const get = n => gs.call('listOrders', [{ days: 0 }]).orders.find(o => o.orderNumber === n);
    assert.deepEqual([get('SPK90449').dn, get('SPK90449').arn, get('SPK70').dn, get('SPK70').arn], ['DN90449', 'R449', 'DN70001', 'R70']);
    assert.ok(get('DN2612015459 + DN2612073539'));
    assert.equal(gs.call('wmsSwitchToSpk', [{ apply: false }]).fills, 0);
});
