/* Connection to the Apps Script backend for the Pick Planner and the Picker Group Board.
   Same address, access codes, warehouse and user name as Order Intake (intake.html), so a PC
   that is signed in there is signed in here too. The pick plan and pick status live in the
   "Pick Plan" tab of the Google Sheet, so every device sees the same lists. */
(function (root) {
  'use strict';

  // Version of the Pick Planner + Picker Group Board, shown in both headers; raised with every change
  const VERSION = '1.39';
  const CLOUD_API_URL = 'https://script.google.com/macros/s/AKfycbyoegTKM7CG9WgCv5tfF0LONRXQ-26Smp45Ct9j1iqOCr6qSTATPl87NxeCQPRcX_MUnw/exec';
  const TIMEOUT_MS = 30000;
  const WAREHOUSES = {
    ONT: { name: 'ONUS-ONT', suffix: '' },
    CHINO: { name: 'ONUS-CHINO', suffix: '_chino' },
    TEST: { name: 'ONUS-TEST', suffix: '_test', noCode: true }
  };
  const WH_KEY = 'outbound_intake_warehouse';
  const USER_KEY = 'outbound_intake_user';
  const intakeCodeKey = wh => 'outbound_intake_code_v1' + WAREHOUSES[wh].suffix;
  const floorCodeKey = wh => 'outbound_access_code_v2' + WAREHOUSES[wh].suffix;

  const ls = {
    get(k) { try { return root.localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set(k, v) { try { root.localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } },
    del(k) { try { root.localStorage.removeItem(k); } catch (e) { /* storage blocked */ } }
  };

  function warehouse() {
    let fromUrl = '';
    try { fromUrl = String(new URLSearchParams(root.location.search).get('wh') || '').toUpperCase(); } catch (e) { /* no URL */ }
    if (WAREHOUSES[fromUrl]) return fromUrl;
    const saved = ls.get(WH_KEY).toUpperCase();
    return WAREHOUSES[saved] ? saved : 'ONT';
  }
  function key() {
    const wh = warehouse();
    if (WAREHOUSES[wh].noCode) return 'test-mode';
    return ls.get(intakeCodeKey(wh)) || ls.get(floorCodeKey(wh));
  }
  const signedIn = () => !!key();
  const userName = () => ls.get(USER_KEY);
  const warehouseName = () => WAREHOUSES[warehouse()].name;

  /** POST { fn, args, key, warehouse }. Always resolves to { ok, ... } and never throws. */
  async function call(fn, args, opts) {
    opts = opts || {};
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), opts.timeout || TIMEOUT_MS);
    try {
      const res = await root.fetch(CLOUD_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // no CORS preflight
        body: JSON.stringify({ fn, args: args || [], key: opts.key == null ? key() : opts.key, warehouse: warehouse() }),
        signal: ctrl ? ctrl.signal : undefined
      });
      const r = await res.json();
      if (r && r.error && /Unknown request/.test(r.error)) r.error = 'The Apps Script backend is an older version. Update Code.gs and deploy a new version.';
      return r || { ok: false, error: 'No answer' };
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? 'The server took too long to answer' : 'Could not reach the server' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function signIn(code, name) {
    code = String(code || '').trim();
    name = String(name || '').replace(/\s+/g, ' ').trim();
    if (!name) return { ok: false, error: 'Enter your name.' };
    if (!code && signedIn()) { ls.set(USER_KEY, name); return { ok: true }; }
    if (!code) return { ok: false, error: 'Enter the access code.' };
    const r = await call('resolveWarehouse', [], { key: code });
    if (!r.ok || !WAREHOUSES[r.warehouse]) return { ok: false, error: r.unauthorized ? 'That code was not recognized.' : (r.error || 'Could not sign in') };
    ls.set(WH_KEY, r.warehouse);
    ls.set(intakeCodeKey(r.warehouse), code);
    ls.set(USER_KEY, name);
    return { ok: true, warehouse: r.warehouse };
  }
  function signOut() { ls.del(intakeCodeKey(warehouse())); ls.del(USER_KEY); }

  /** Sign-in box. Resolves true once signed in, false if the user picks "Not now". */
  function askSignIn(message, opts) {
    opts = opts || {};
    const doc = root.document;
    const old = doc.getElementById('pc-signin'); if (old) old.remove();
    const box = doc.createElement('div');
    box.id = 'pc-signin';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'pc-signin-h');
    box.style.cssText = 'position:fixed;inset:0;z-index:100;display:grid;place-items:center;background:rgba(2,6,23,.6);padding:16px';
    box.innerHTML = `<form style="background:var(--surface,#fff);color:var(--ink,#0f172a);border-radius:14px;padding:22px;width:min(380px,100%);display:grid;gap:12px;box-shadow:0 10px 30px rgba(0,0,0,.3)">
      <h2 id="pc-signin-h" style="margin:0;font-size:18px">Sign in</h2>
      <p style="margin:0;color:var(--muted,#64748b);font-size:13px">Use the same access code as Order Intake or the staging board. The code also picks the warehouse.</p>
      <label style="display:grid;gap:4px;font-size:13px;font-weight:700">Your name<input name="name" autocomplete="name" style="padding:8px;border:1px solid var(--line-strong,#cbd5e1);border-radius:8px;font:inherit"></label>
      <label style="display:grid;gap:4px;font-size:13px;font-weight:700">Access code<input name="code" type="password" autocomplete="off" style="padding:8px;border:1px solid var(--line-strong,#cbd5e1);border-radius:8px;font:inherit"></label>
      <div class="pc-err" role="alert" style="color:var(--bad,#b91c1c);font-size:13px;min-height:1em"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
        ${opts.offline ? `<button type="button" class="btn" data-pc="later">${opts.offline}</button>` : ''}
        <button type="submit" class="btn primary">Sign in</button></div></form>`;
    doc.body.appendChild(box);
    const f = box.querySelector('form');
    f.name.value = userName();
    box.querySelector('.pc-err').textContent = message || '';
    setTimeout(() => (f.name.value ? f.code : f.name).focus(), 30);
    return new Promise(resolve => {
      const later = box.querySelector('[data-pc="later"]');
      if (later) later.onclick = () => { box.remove(); resolve(false); };
      f.addEventListener('submit', async e => {
        e.preventDefault();
        const btn = f.querySelector('button[type="submit"]');
        btn.disabled = true; btn.textContent = 'Checking…';
        const r = await signIn(f.code.value, f.name.value);
        btn.disabled = false; btn.textContent = 'Sign in';
        if (!r.ok) { box.querySelector('.pc-err').textContent = r.error; return; }
        box.remove(); resolve(true);
      });
    });
  }

  // ---------- data mapping ----------
  const pad = n => String(n).padStart(2, '0');
  const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function dayOf(v) {
    const s = String(v || '').trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    return isNaN(d) ? '' : isoDay(d);
  }
  /** "10:00am-12:00pm", "Other: 5:10 PM" → minutes from midnight of the start time, or NaN */
  function windowStart(v) {
    const s = String(v || '').replace(/^other:\s*/i, '').trim();
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(s);
    if (!m) return NaN;
    let h = +m[1]; const mi = +(m[2] || 0); const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    return h * 60 + mi;
  }

  /** Orders that still need picking: released, not cancelled, nothing staged or shipped yet. */
  function isOpen(o) {
    if (!o || !String(o.orderNumber || '').trim()) return false;
    if (/cancel/i.test(String(o.status || ''))) return false;
    if (/^PCL-/i.test(String(o.orderNumber).trim())) return false;   // a combined parcel pallet: nothing to pick
    if (Number(o.palletsOnFloor) > 0 || Number(o.palletsShipped) > 0) return false;
    // Shipped date entered in Order Intake, or shipped in the WMS: done, even if it never went over the board
    if (String(o.shippedDate || '').trim() || String(o.wmsShippedAt || '').trim()) return false;
    return true;
  }

  /** Order from listOrders → the planner's order row (same fields as an Order Intake CSV export). */
  function toPlannerOrder(o) {
    const rel = o.releasedAt ? new Date(o.releasedAt) : null;
    let relMin = windowStart(o.releaseWindow);
    if (isNaN(relMin) && rel && !isNaN(rel)) relMin = rel.getHours() * 60 + rel.getMinutes();
    const int = v => { const n = parseInt(String(v == null ? '' : v).replace(/,/g, ''), 10); return isNaN(n) ? 0 : n; };
    const txt = v => String(v == null ? '' : v).trim();
    return {
      orderNumber: txt(o.orderNumber), customer: txt(o.customer), releaseDate: rel && !isNaN(rel) ? isoDay(rel) : '', releaseTime: txt(o.releaseWindow), relMin,
      cartons: int(o.cartons), pallets: int(o.pallets), picker: txt(o.picker), refType: txt(o.refType), reference: txt(o.reference), orderType: txt(o.orderType),
      carrier: txt(o.carrier), scac: txt(o.scac), proBol: txt(o.proBol), vrid: txt(o.vrid), readyDate: dayOf(o.readyDate), shipDate: dayOf(o.shipDate),
      destination: txt(o.destination), notes: txt(o.notes), status: txt(o.status) || 'Released', floorStatus: 'Waiting', source: 'Order Intake',
      carrierSplit: txt(o.carrierSplit), combinedInto: txt(o.combinedInto), dn: txt(o.dn), shipKind: txt(o.shipKind)
    };
  }

  /** Server status map { id: { s, by, at, pallets } } → the pages' local shape. */
  // status: picking / picked; packed: pallet qty; info: the driver and when each step happened (scan stations)
  function splitStatus(map) {
    const status = {}, packed = {}, info = {};
    Object.keys(map || {}).forEach(id => {
      const e = map[id] || {};
      if (e.s === 'packed') packed[id] = Number(e.pallets) || 0;
      else if (e.s === 'picking' || e.s === 'picked') status[id] = e.s;
      if (e.s === 'picking' || e.s === 'picked' || e.s === 'packed') info[id] = { driver: e.driver || '', assignedAt: e.assignedAt || '', assignedBy: e.assignedBy || '',
        pickedAt: e.pickedAt || '', pickedBy: e.pickedBy || '', packedAt: e.packedAt || '', packedBy: e.packedBy || '',
        paperBackAt: e.paperBackAt || '', paperBackBy: e.paperBackBy || '' };
    });
    return { status, packed, info };
  }

  /** Saved plan → the board's feed */
  function planToFeed(plan, updatedAt) {
    if (!plan || !Array.isArray(plan.lists)) return null;
    const t = Date.parse(updatedAt);
    return { day: plan.day, updated: isNaN(t) ? Date.now() : t, source: 'Live' + (plan.savedBy ? ', planned by ' + plan.savedBy : ''),
      pickers: plan.pickers || [], lists: plan.lists };
  }

  // Light / dark mode switch, remembered on this device (shared by the planner and the board).
  // Until someone picks, the page follows the device setting. The <head> of each page applies the saved choice early.
  const THEME_KEY = 'pick.theme';
  const darkNow = () => {
    const t = document.documentElement.getAttribute('data-theme');
    return t ? t === 'dark' : !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches);
  };
  function paintThemeBtn(btn) {
    const dark = darkNow();
    btn.textContent = dark ? '☀ Light mode' : '☾ Dark mode';
    btn.title = dark ? 'Switch to light mode (saved on this device)' : 'Switch to dark mode (saved on this device)';
    btn.setAttribute('aria-label', btn.title);
  }
  function setTheme(t) {
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
    try { if (t) localStorage.setItem(THEME_KEY, t); else localStorage.removeItem(THEME_KEY); } catch (e) { /* private window: just this visit */ }
  }
  function themeButton(btn) {
    if (!btn) return;
    paintThemeBtn(btn);
    btn.addEventListener('click', () => { setTheme(darkNow() ? 'light' : 'dark'); paintThemeBtn(btn); });
    if (root.matchMedia) { const m = root.matchMedia('(prefers-color-scheme: dark)'); if (m.addEventListener) m.addEventListener('change', () => paintThemeBtn(btn)); }
    // the other page (planner / board) open in another tab changed it
    root.addEventListener('storage', e => { if (e.key === THEME_KEY) { const v = e.newValue; if (v === 'light' || v === 'dark') document.documentElement.setAttribute('data-theme', v); else document.documentElement.removeAttribute('data-theme'); paintThemeBtn(btn); } });
  }

  root.PickCloud = { VERSION, CLOUD_API_URL, WAREHOUSES, warehouse, warehouseName, key, signedIn, userName, call, signIn, signOut, askSignIn,
    isOpen, toPlannerOrder, splitStatus, planToFeed, windowStart, dayOf, setTheme, themeButton };
})(typeof window !== 'undefined' ? window : globalThis);
