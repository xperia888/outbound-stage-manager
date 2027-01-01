/*
 * Orderflow preview bridge.
 *
 * The live pages talk to Google Apps Script (Sheets). In the preview build, the page's cloud(fn, args)
 * calls come here instead and go to the WMS Orderflow API on the same server (/api/orderflow/...).
 * Only the preview uses this file; the live pages and their Sheets are never touched.
 *
 * Sign-in: the "access code" is an Orderflow key of the test WMS (one per warehouse). The name typed
 * at sign-in is sent with every change, so the WMS records who did it.
 */
(function () {
  'use strict';
  const API = '/api/orderflow/';
  // page warehouse id <-> WMS warehouse code
  const WH_TO_WMS = { ONT: 'ONUS-ONT', CHINO: 'ONUS-Chino', TEST: 'ONUS-ONT' };
  const WMS_TO_WH = { 'ONUS-ONT': 'ONT', 'ONUS-CHINO': 'CHINO' };
  const TEMPLATE_KEY = wh => 'orderflow_preview_templates_' + wh;

  /** the test WMS web app (same server) keeps its sign-in in localStorage ACCESS-TOKEN: reuse it */
  function wmsToken() {
    try {
      const raw = localStorage.getItem('ACCESS-TOKEN');
      if (!raw) return '';
      const d = JSON.parse(raw);
      if (d && d.value && (d.expire == null || d.expire >= Date.now())) return String(d.value).replace(/^Bearer\s+/i, '');   // the WMS stores 'Bearer <token>'
    } catch (e) { /* not signed in */ }
    return '';
  }
  const SESSION = 'wms-session';
  let sessionRefused = false;   // the WMS sign-in in this browser has expired: use an Orderflow key instead

  async function api(method, path, { key, user, wh, body, query } = {}) {
    const q = new URLSearchParams(Object.assign({}, query || {}, wh ? { wh } : {}));
    const auth = key === SESSION ? { Authorization: 'Bearer ' + wmsToken() } : { 'X-Orderflow-Key': key || '' };
    const res = await fetch(API + path + (q.toString() ? '?' + q : ''), {
      method,
      headers: Object.assign({ Accept: 'application/json', 'X-Orderflow-User': user || '' }, auth,
        body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    let j = null;
    try { j = await res.json(); } catch (e) { /* not JSON */ }
    if (!j) return { ok: false, error: 'The WMS did not answer (' + res.status + ')' };
    if (res.status === 401) {
      if (key === SESSION) sessionRefused = true;
      return { ok: false, unauthorized: true, error: key === SESSION ? 'Your test WMS sign-in has expired: sign in to the test WMS again, or enter an Orderflow key' : (j.message || 'Sign in again') };
    }
    if (!j.success) return { ok: false, forbidden: res.status === 403, error: j.message || 'Failed' };
    return { ok: true, data: j.data };
  }

  // WMS date-times are stored in UTC ("2026-12-19 18:30:00"); plain dates ("2026-12-20") are warehouse dates
  const ms = s => {
    if (!s) return null;
    const str = String(s);
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str) ? str.replace(' ', 'T') + 'Z' : str);
    return isNaN(t) ? null : t;
  };
  const iso = s => { const t = ms(s); return t ? new Date(t).toISOString() : ''; };
  const day = s => (s ? String(s).slice(0, 10) : '');
  const localDay = s => {   // the local (warehouse) date of a UTC time
    const t = ms(s); if (!t) return '';
    const d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  /** WMS order row -> the order object the page knows (Orders tab columns) */
  function toOrder(r) {
    const cancelled = r.status === 'CANCELED';
    return {
      orderNumber: r.order_no,
      customer: r.customer_name || r.customer || '',
      releasedAt: iso(r.released_at || r.created_at),
      cartons: r.cartons, pallets: r.pallets || null,
      refType: r.po ? 'PO#' : '', reference: r.reference || '',
      orderType: r.kind === 'parcel' ? 'Drop Ship' : (r.order_type || ''),
      carrier: r.carrier || '', scac: r.scac || '', proBol: r.pro_no || r.bol_no || '',
      shipDate: day(r.ship_date || r.ship_date_default),
      destination: r.destination || '', notes: r.notes || '',
      status: cancelled ? 'Cancelled' : 'Released',
      source: 'WMS', enteredBy: r.updated_by || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
      picker: r.picker || '', vrid: r.vrid || '',
      stageLanes: (r.floor.lanes || []).join(', '), dock: r.floor.dock || '',
      palletsOnFloor: r.floor.pallets_on_floor, palletsShipped: r.floor.pallets_shipped,
      floorUpdatedAt: '', createdBy: r.created_by || '', readyDate: day(r.ready_date),
      releaseWindow: r.release_window || '', wmsStatus: r.status, wmsShippedAt: iso(r.shipped_at),
      shippedDate: localDay(r.shipped_at), carrierSplit: Object.entries(r.carriers || {}).map(([c, n]) => c + ': ' + n).join('; '),   // the pages' own format: "UPS: 1; FedEx: 1"
      combinedInto: '', combinedOrders: '', combineStatus: '',
      // The test WMS still names LTL orders by their DN: its SPK goes along here, so scanning the paper finds the order
      dn: [r.pick_list].concat(r.dns || []).filter((n, i, l) => n && n !== r.order_no && l.indexOf(n) === i).join(', '),
      arn: '', shipKind: r.kind === 'parcel' ? 'Small parcel' : 'Regular',
      _wms: { dns: r.dns, kind: r.kind, pickList: r.pick_list, status: r.status }
    };
  }

  /** pallets -> { ORDER: { staged, atDock, docks, lanes, shipped, firstStagedAt, lastShippedAt, byCarrier } } */
  function progressFrom(pallets) {
    const out = {};
    pallets.forEach(p => {
      const ord = String(p.order_no || '').toUpperCase();
      const e = out[ord] = out[ord] || { staged: 0, atDock: 0, docks: [], lanes: [], shipped: 0, firstStagedAt: null, lastShippedAt: null, byCarrier: {} };
      const c = e.byCarrier[p.carrier || '—'] = e.byCarrier[p.carrier || '—'] || { staged: 0, atDock: 0, shipped: 0, lanes: [] };
      const staged = ms(p.staged_at);
      if (staged && (!e.firstStagedAt || staged < e.firstStagedAt)) e.firstStagedAt = staged;
      if (p.state === 'shipped') {
        e.shipped++; c.shipped++;
        const s = ms(p.shipped_at);
        if (s && (!e.lastShippedAt || s > e.lastShippedAt)) e.lastShippedAt = s;
        return;
      }
      e.staged++; c.staged++;
      if (p.state === 'dock') { e.atDock++; c.atDock++; if (p.dock && !e.docks.includes(p.dock)) e.docks.push(p.dock); }
      else if (p.lane) { if (!e.lanes.includes(p.lane)) e.lanes.push(p.lane); if (!c.lanes.includes(p.lane)) c.lanes.push(p.lane); }
    });
    return out;
  }

  const notHere = what => ({ ok: false, error: what + ' — in the preview this is done in the WMS.' });

  async function call(fn, args, { key, warehouse, user }) {
    const wh = WH_TO_WMS[warehouse] || warehouse;
    const o = { key, user, wh };
    const a = args || [];
    switch (fn) {
      case 'resolveWarehouse': {
        const r = await api('GET', 'info', { key });
        if (!r.ok) return { ok: false, unauthorized: true, error: r.error };
        return { ok: true, warehouse: WMS_TO_WH[String(r.data.wh).toUpperCase()] || null, wmsWarehouse: r.data.wh, role: r.data.write ? 'floor' : 'cs' };
      }
      case 'intakeStatus': {
        const r = await api('GET', 'info', o);
        return r.ok ? { ok: true, role: r.data.write ? 'floor' : 'cs', csCodeSet: false, apiKeySet: false, preview: true } : r;
      }
      case 'listOrders': {
        const days = a[0] && a[0].days != null ? Number(a[0].days) : 30;
        const from = days > 0 ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 10) : '2020-01-01';
        const r = await api('GET', 'orders', Object.assign({}, o, { query: { from } }));
        if (!r.ok) return r;
        // like the WMS pull: an order counts as released once it is committed (NEW / failed commits are not)
        const orders = r.data.filter(x => !['NEW', 'COMMIT_FAILED'].includes(x.status)).map(toOrder);
        return { ok: true, orders, total: orders.length };
      }
      case 'orderProgress': {
        const r = await api('GET', 'stage/pallets', o);
        return r.ok ? { ok: true, progress: progressFrom(r.data), boardUpdatedAt: new Date().toISOString() } : r;
      }
      case 'upsertOrders': {
        const list = a[0] || [];
        const result = { ok: true, inserted: 0, updated: 0, skipped: 0, errors: [] };
        for (const ord of list) {
          const body = {};
          const map = { readyDate: 'ready_date', shipDate: 'ship_date', vrid: 'vrid', notes: 'notes', releaseWindow: 'release_window', carrier: 'carrier', scac: 'scac' };
          Object.keys(map).forEach(k => { if (ord[k] !== undefined && String(ord[k]).trim() !== '') body[map[k]] = ord[k]; });
          if (ord.proBol !== undefined && String(ord.proBol).trim() !== '') body.pro_no = ord.proBol;
          if (!Object.keys(body).length) { result.skipped++; continue; }
          const r = await api('PATCH', 'orders/' + encodeURIComponent(ord.orderNumber), Object.assign({}, o, { body }));
          if (r.ok) result.updated++;
          else result.errors.push({ orderNumber: ord.orderNumber, error: /not an order/.test(r.error) ? 'Not in the WMS — create the order in the WMS first' : r.error });
        }
        return result;
      }
      case 'setShipDates': {
        const nums = a[0] || [];
        let updated = 0; const notFound = [];
        for (const n of nums) {
          const r = await api('PATCH', 'orders/' + encodeURIComponent(n), Object.assign({}, o, { body: { ship_date: a[1] || null } }));
          r.ok ? updated++ : notFound.push(n);
        }
        return { ok: true, updated, shipDate: a[1] || '', notFound };
      }
      case 'reportData': return reportData(a[0] || {}, o);
      case 'getPickerNames': return { ok: true, names: {} };
      case 'listImportTemplates': {
        let t = []; try { t = JSON.parse(localStorage.getItem(TEMPLATE_KEY(wh)) || '[]'); } catch (e) { t = []; }
        return { ok: true, templates: t };
      }
      case 'saveImportTemplate': {
        let t = []; try { t = JSON.parse(localStorage.getItem(TEMPLATE_KEY(wh)) || '[]'); } catch (e) { t = []; }
        t = t.filter(x => x.name !== a[0]).concat([{ name: a[0], template: a[1], updated: new Date().toISOString(), updatedBy: a[2] || user }]);
        try { localStorage.setItem(TEMPLATE_KEY(wh), JSON.stringify(t)); } catch (e) { /* storage full */ }
        return { ok: true, templates: t };
      }
      case 'deleteImportTemplate': {
        let t = []; try { t = JSON.parse(localStorage.getItem(TEMPLATE_KEY(wh)) || '[]'); } catch (e) { t = []; }
        t = t.filter(x => x.name !== a[0]);
        try { localStorage.setItem(TEMPLATE_KEY(wh), JSON.stringify(t)); } catch (e) { /* ignore */ }
        return { ok: true, templates: t };
      }
      // ---- Pick Planner / Picker Group Board: plan and rules kept in the WMS, status read from WMS tasks ----
      case 'loadPickPlan': {
        const r = await api('GET', 'pick/plan', o);
        if (!r.ok) return r;
        const status = {};
        Object.keys(r.data.status || {}).forEach(id => {
          const e = r.data.status[id];
          status[id] = { s: e.s, driver: e.driver || '', pallets: e.pallets, assignedAt: iso(e.assignedAt), pickedAt: iso(e.pickedAt), packedAt: iso(e.packedAt),
            assignedBy: '', pickedBy: e.s !== 'picking' ? 'PDA' : '', packedBy: e.s === 'packed' ? 'PDA' : '' };
        });
        return { ok: true, plan: r.data.plan, planUpdatedAt: iso(r.data.plan_updated_at), status, settings: r.data.settings };
      }
      case 'savePickPlan': {
        const r = await api('PUT', 'pick/plan', Object.assign({}, o, { body: { plan: a[0] || {} } }));
        if (!r.ok) return r;
        if (r.data.outdated) return { ok: false, outdated: true, error: r.data.message };
        return { ok: true, updatedAt: iso(r.data.updated_at), lists: r.data.lists, wms: r.data.wms };
      }
      case 'savePickSettings': {
        const r = await api('PUT', 'pick/settings', Object.assign({}, o, { body: { settings: a[0] || {} } }));
        return r.ok ? { ok: true, updatedAt: iso(r.data.updated_at) } : r;
      }
      case 'mergePickerNames': {
        const r = await api('POST', 'pick/merge-names', Object.assign({}, o, { body: { from: a[0] || [], to: a[1] || '' } }));
        return r.ok ? { ok: true, orders: 0, statuses: 0, lists: r.data.lists, roster: r.data.roster } : r;
      }
      case 'setPickStatus': return { ok: false, error: 'In the WMS the PDA does this: scanning the pick list starts picking, packing on the PDA makes the pallets.' };
      case 'setOrderPicker': return notHere('Assign pickers with "Assign to" in the plan;');
      case 'listParcelPallets': return { ok: true, pallets: [] };
      case 'combineParcel': case 'closeParcelPallet': case 'loadParcelPallet': case 'removeFromParcelPallet': return notHere('Parcel pallets are made at packing on the PDA;');
      case 'setFinalPallets': return notHere('The pallet total comes from packing on the PDA;');
      case 'confirmPutBack': return notHere('Putting a cancelled order back');
      case 'loadBoardState': {
        const b = await wmsBoard(o);
        if (!b.ok) return b;
        lastBoard.prevGiven = lastBoard.prevGiven || {};
        lastBoard.prevGiven[o.wh] = { version: b.version, state: b.state };
        return { ok: true, stateJson: JSON.stringify(b.state), updatedAt: b.version };
      }
      case 'saveBoardState': {
        let next; try { next = JSON.parse(a[0] || '{}'); } catch (e) { return { ok: false, error: 'Board state is not valid JSON' }; }
        return saveBoard(o, next, typeof a[1] === 'string' ? a[1] : '');
      }
      case 'logScanEvents': return { ok: true, loggedIds: (a[0] || []).map(e => e && e.id).filter(Boolean) };   // the WMS logs every move itself
      case 'putBackList': return { ok: true, items: [] };
      case 'flashLanes': return notHere('Flashing lanes on the TV');
      case 'shipDock': {
        const ids = (a[1] && a[1].palletIds) || [];
        const slps = ids.filter(id => /^SLP/i.test(id));
        const rest = ids.filter(id => !/^SLP/i.test(id));
        let shipped = 0;
        if (rest.length) { const r = await api('POST', 'stage/ship', Object.assign({}, o, { body: { pallets: rest } })); if (!r.ok) return r; shipped = r.data.shipped || rest.length; }
        return { ok: true, shipped, orders: [], skipped: slps.length, cancelledSkipped: 0, updatedAt: new Date().toISOString(),
          note: slps.length ? `${slps.length} truck pallet(s) ship when PDA loading is completed in the WMS` : '' };
      }
      case 'setOrderStatus': return notHere('Cancel / re-release');
      case 'deleteOrders': return notHere('Deleting orders');
      case 'jobResult': return { ok: true, unknown: true };   // the WMS answers directly
      case 'fillCarriersByArn': return notHere('Filling carriers by ARN');
      case 'savePickerNames': return notHere('Picker names come from the WMS roster;');
      case 'setPicklistBack': return notHere('Sending a pick list back');
      case 'setShippedDates': return notHere('Shipped dates are set by the WMS when an order ships;');
      case 'clearPickStatus': return notHere('Pick status comes from the PDA;');
      case 'wmsPullGetConfig': return { ok: true, config: {}, preview: true };
      case 'wmsLogin': case 'wmsSignOut': case 'wmsPullSaveConfig': case 'wmsExplain': case 'wmsSyncShipped': case 'wmsPullFetch': case 'wmsFillPickers': case 'wmsSwitchToSpk':
        return { ok: false, error: 'The preview reads the WMS directly — no pull or WMS sign-in needed.' };
      default:
        return { ok: false, error: 'Not available in the preview yet: ' + fn };
    }
  }

  // ---- Outbound Staging board + TV dashboard: the board state is built from WMS lanes and pallets ----
  const VIEW_KEY = wh => 'orderflow_preview_board_view_' + wh;   // layout / dwell settings stay per device
  const VIEW_FIELDS = ['layoutMode', 'autoResize', 'columnWidth', 'cardGroupMode', 'carriers', 'dwellSettings', 'shipTodaySettings'];
  const lastBoard = {};   // wh → { version, state } the device was last given
  function hashStr(t) { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h.toString(36); }

  async function wmsBoard(o) {
    const [rl, rp] = await Promise.all([api('GET', 'stage/lanes', o), api('GET', 'stage/pallets', o)]);
    if (!rl.ok) return rl;
    if (!rp.ok) return rp;
    const lanes = rl.data.lanes || [];
    const laneSet = new Set(lanes.map(l => l.code));
    const firstLane = lanes.length ? lanes[0].code : 'STAGE';
    let view = {}; try { view = JSON.parse(localStorage.getItem(VIEW_KEY(o.wh)) || '{}'); } catch (e) { view = {}; }
    const state = Object.assign({}, view, {
      docks: (rl.data.docks || []).map(d => d.code),
      columns: (lanes.length ? lanes : [{ code: firstLane, capacity: 8 }]).map(l => Object.assign({ id: l.code, name: l.code, capacity: l.capacity || 8 }, l.parcel_lane ? { smallParcel: true } : {})),
      pallets: rp.data.filter(p => p.state === 'floor' || p.state === 'dock').map(p => ({
        id: p.pallet_key, slp: p.pallet_key, orderNumber: String(p.order_no || '').toUpperCase(), columnId: laneSet.has(p.lane) ? p.lane : firstLane,
        carrier: p.carrier || '', destination: p.destination || '', dockNumber: p.state === 'dock' ? (p.dock || '') : '', notes: '',
        doubleStacked: !!p.stacked, createdAt: ms(p.staged_at) || Date.now(), history: [] })),
      shippedPallets: rp.data.filter(p => p.state === 'shipped').map(p => ({
        id: p.pallet_key, slp: p.pallet_key, orderNumber: String(p.order_no || '').toUpperCase(), fromLocation: p.lane || '', dockNumber: p.dock || '',
        carrier: p.carrier || '', destination: p.destination || '', notes: '', doubleStacked: !!p.stacked, stagedAt: ms(p.staged_at) || 0,
        shippedAt: ms(p.shipped_at) || 0 })).sort((a, b) => b.shippedAt - a.shippedAt)
    });
    const version = 'wms-' + hashStr(JSON.stringify([state.columns, state.pallets.map(p => [p.id, p.columnId, p.dockNumber, p.doubleStacked]), state.shippedPallets.length]));
    lastBoard[o.wh] = { version, state };
    return { ok: true, version, state };
  }

  /** what the board changed since the WMS state it was given → WMS moves; refused ones are reported */
  async function saveBoard(o, next, base) {
    const view = {}; VIEW_FIELDS.forEach(k => { if (next[k] !== undefined) view[k] = next[k]; });
    try { localStorage.setItem(VIEW_KEY(o.wh), JSON.stringify(view)); } catch (e) { /* storage full */ }
    const fresh = await wmsBoard(o);
    if (!fresh.ok) return fresh;
    const prevB = lastBoard.prevGiven && lastBoard.prevGiven[o.wh];
    if (base && base !== fresh.version && (!prevB || prevB.version !== base)) {
      return { ok: false, conflict: true, stateJson: JSON.stringify(fresh.state), updatedAt: fresh.version };
    }
    const prev = prevB && prevB.version === base ? prevB.state : fresh.state;
    const refused = [];
    const run = async (r, what) => { if (!r.ok) refused.push(what + ': ' + (r.error || 'refused')); };
    const docks = new Set(fresh.state.docks);
    // lanes: capacity / small-parcel flag; new lanes are set up in the WMS (stage locations)
    const prevCols = new Map(prev.columns.map(c => [c.id, c]));
    for (const c of next.columns || []) {
      const pc = prevCols.get(c.id) || prev.columns.find(x => x.name === c.name);
      if (!pc) { refused.push(`${c.name}: add new stage lanes as stage locations in the WMS`); continue; }
      const body = {};
      if (Number(c.capacity) !== Number(pc.capacity)) body.capacity = Number(c.capacity);
      if (!!c.smallParcel !== !!pc.smallParcel) body.parcel_lane = !!c.smallParcel;
      if (Object.keys(body).length) await run(await api('PATCH', 'stage/lanes/' + encodeURIComponent(pc.id), Object.assign({}, o, { body })), pc.name);
    }
    const colName = id => { const c = (next.columns || []).find(x => x.id === id) || prev.columns.find(x => x.id === id); return c ? c.name : id; };
    const prevP = new Map(prev.pallets.map(p => [p.id, p]));
    const nextP = new Map((next.pallets || []).map(p => [p.id, p]));
    const shippedIds = new Set((next.shippedPallets || []).map(x => x.id));
    const newParcel = {};
    for (const p of nextP.values()) {
      const was = prevP.get(p.id) || prev.pallets.find(x => x.slp === String(p.slp || '').toUpperCase());
      if (!was) {
        if (/^SLP/i.test(p.slp)) { refused.push(`${p.slp}: SLPs come from PDA packing in the WMS`); continue; }
        const k = p.orderNumber + '|' + p.columnId + '|' + (p.doubleStacked ? 1 : 0);
        (newParcel[k] = newParcel[k] || { order: p.orderNumber, lane: colName(p.columnId), stacked: !!p.doubleStacked, n: 0 }).n++;
        continue;
      }
      const dock = String(p.dockNumber || '').trim().toUpperCase();
      if (dock && dock !== was.dockNumber) {
        if (!docks.has(dock)) refused.push(`${was.slp}: ${dock} is not a dock in the WMS`);
        else await run(await api('POST', 'stage/move', Object.assign({}, o, { body: { pallets: [was.id], to: dock } })), was.slp);
      } else if (p.columnId !== was.columnId || (!dock && was.dockNumber) || !!p.doubleStacked !== was.doubleStacked) {
        await run(await api('POST', 'stage/move', Object.assign({}, o, { body: { pallets: [was.id], to: colName(p.columnId), stacked: !!p.doubleStacked } })), was.slp);
      }
    }
    for (const g of Object.values(newParcel)) {
      await run(await api('POST', 'stage/stage-order', Object.assign({}, o, { body: { order_no: g.order, pallets: g.n, lane: g.lane, stacked: g.stacked } })), g.order);
    }
    for (const was of prevP.values()) {
      if (nextP.has(was.id)) continue;
      const path = shippedIds.has(was.id) ? 'stage/ship' : 'stage/remove';
      await run(await api('POST', path, Object.assign({}, o, { body: { pallets: [was.id] } })), was.slp);
    }
    const after = await wmsBoard(o);
    if (!after.ok) return after;
    lastBoard.prevGiven = lastBoard.prevGiven || {};
    lastBoard.prevGiven[o.wh] = { version: after.version, state: after.state };
    if (refused.length) {
      try { if (typeof window.showToast === 'function') window.showToast('Not saved in the WMS — ' + refused.slice(0, 3).join(' · ') + (refused.length > 3 ? ` (+${refused.length - 3})` : ''), 'error'); } catch (e) { /* no toast */ }
      // a different version makes the board reload the WMS state on its next check, so the refused change is undone on screen
      return { ok: true, updatedAt: after.version + '-refused', refused };
    }
    return { ok: true, updatedAt: after.version };
  }

  /** End of Day / Order Lifecycle data from WMS orders + pallet positions */
  async function reportData(opts, o) {
    const fromMs = Date.parse(opts.from), toMs = Date.parse(opts.to);
    if (!(toMs > fromMs)) return { ok: false, error: 'The end of the range must be after the start' };
    const fromDay = new Date(fromMs - 30 * 86400000).toISOString().slice(0, 10);
    const [ro, rp] = await Promise.all([
      api('GET', 'orders', Object.assign({}, o, { query: { from: fromDay, to: new Date(toMs).toISOString().slice(0, 10) } })),
      api('GET', 'stage/pallets', o)
    ]);
    if (!ro.ok) return ro;
    if (!rp.ok) return rp;
    const progress = progressFrom(rp.data);
    const floor = {}; const hourly = {};
    rp.data.forEach(p => {
      const ord = String(p.order_no || '').toUpperCase();
      const f = floor[ord] = floor[ord] || { scanned: 0, shipped: 0, lanes: [], docks: [], firstScanAt: null, lastScanAt: null, lastShipAt: null, firstDockAt: null, scannedInRange: 0, shippedInRange: 0 };
      const st = ms(p.staged_at), sh = ms(p.shipped_at);
      f.scanned++;
      if (st) { f.firstScanAt = Math.min(f.firstScanAt || st, st); f.lastScanAt = Math.max(f.lastScanAt || 0, st); }
      if (st && st >= fromMs && st < toMs) { f.scannedInRange++; const h = new Date(st).getHours(); (hourly[h] = hourly[h] || { SCAN: 0, SHIP: 0 }).SCAN++; }
      if (p.state === 'shipped') {
        f.shipped++;
        if (sh) { f.lastShipAt = Math.max(f.lastShipAt || 0, sh); }
        if (sh && sh >= fromMs && sh < toMs) { f.shippedInRange++; const h = new Date(sh).getHours(); (hourly[h] = hourly[h] || { SCAN: 0, SHIP: 0 }).SHIP++; }
      }
      if (p.lane && !f.lanes.includes(p.lane)) f.lanes.push(p.lane);
      if (p.dock && !f.docks.includes(p.dock)) f.docks.push(p.dock);
    });
    const orders = ro.data.map(toOrder).filter(x => {
      const rel = Date.parse(x.releasedAt) || 0;
      const f = floor[String(x.orderNumber).toUpperCase()];
      const p = progress[String(x.orderNumber).toUpperCase()];
      const active = f && (f.scannedInRange || f.shippedInRange);
      const open = x.status !== 'Cancelled' && x.wmsStatus !== 'SHIPPED' && (!p || p.staged > 0 || !p.shipped) && rel < toMs;
      return (rel >= fromMs && rel < toMs) || active || open;
    });
    return { ok: true, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), generatedAt: new Date().toISOString(),
      orders, floor, progress, activity: {}, hourly, floorOnly: [] };
  }

  window.WMS_BRIDGE = { call, toOrder, progressFrom, hasWmsSession: () => !sessionRefused && Boolean(wmsToken()), SESSION };
})();
