/**
 * ONUS-ONT Outbound Pallet Staging Manager — Apps Script backend
 *
 * Serves the board (Index.html) and answers the page's cloud requests. Both links
 * reach the same sheet through api(request):
 *   - the Apps Script /exec link calls it with google.script.run.api(...)
 *   - the GitHub Pages link POSTs the same request to the /exec URL (doPost)
 * Each warehouse has its own board, Scan Log tab and access code (Script Properties):
 *   ONT   → ACCESS_CODE,       tabs "StateChunks" and "Scan Log"
 *   CHINO → ACCESS_CODE_CHINO, tabs "StateChunks CHINO" and "Scan Log CHINO"
 *   TEST  → no code, but only while Script Property TEST_MODE is "on";
 *           tabs "StateChunks TEST" and "Scan Log TEST" (for trying the app safely)
 * A request only reaches the warehouse whose code it carries.
 * api({ fn: 'resolveWarehouse', key }) tells the page which warehouse a code opens.
 *
 * Order intake (intake.html) keeps one row per order in an "Orders" tab per warehouse
 * ("Orders", "Orders CHINO", "Orders TEST"). Who can reach it:
 *   - the floor access code (everything),
 *   - a customer-service code, CS_CODE / CS_CODE_CHINO (orders only, no board changes),
 *   - a WMS key, WMS_API_KEY / WMS_API_KEY_CHINO, for a WMS or middleware pushing orders
 *     (upsertOrders and listOrders only). See the README for the request format.
 *
 * The board JSON is split across many cells (a single cell holds max 50,000
 * characters), so the board can grow without saves failing.
 *
 * Setup: in the Apps Script editor add an HTML file named "Index" containing
 * the page, paste this file as Code.gs, then Deploy > New deployment > Web app.
 */

/** Per-warehouse storage. ONT keeps the original tab names so existing data stays put. */
const WAREHOUSES_ = {
  ONT: { codeProperty: 'ACCESS_CODE', stateSheet: 'StateChunks', scanLogSheet: 'Scan Log', legacySheet: 'State' },
  CHINO: { codeProperty: 'ACCESS_CODE_CHINO', stateSheet: 'StateChunks CHINO', scanLogSheet: 'Scan Log CHINO', legacySheet: null },
  // Test board: no access code, open only while TEST_MODE is "on". Delete TEST_MODE to close it.
  TEST: { codeProperty: null, stateSheet: 'StateChunks TEST', scanLogSheet: 'Scan Log TEST', legacySheet: null }
};
// Shipped pallets older than SHIPPED_KEEP_DAYS_ move off the board into this tab (the board stays small and fast)
WAREHOUSES_.ONT.shippedArchiveSheet = 'Shipped Pallets';
WAREHOUSES_.CHINO.shippedArchiveSheet = 'Shipped Pallets CHINO';
WAREHOUSES_.TEST.shippedArchiveSheet = 'Shipped Pallets TEST';
Object.keys(WAREHOUSES_).forEach(id => { WAREHOUSES_[id].id = id; });
WAREHOUSES_.ONT.ordersSheet = 'Orders';
WAREHOUSES_.ONT.csCodeProperty = 'CS_CODE';
WAREHOUSES_.ONT.apiKeyProperty = 'WMS_API_KEY';
WAREHOUSES_.CHINO.ordersSheet = 'Orders CHINO';
WAREHOUSES_.CHINO.csCodeProperty = 'CS_CODE_CHINO';
WAREHOUSES_.CHINO.apiKeyProperty = 'WMS_API_KEY_CHINO';
WAREHOUSES_.TEST.ordersSheet = 'Orders TEST';
WAREHOUSES_.ONT.templatesSheet = 'Import Templates';
WAREHOUSES_.CHINO.templatesSheet = 'Import Templates CHINO';
WAREHOUSES_.TEST.templatesSheet = 'Import Templates TEST';
// WMS pull connector settings (Script Properties): <prefix>_CONFIG (JSON), <prefix>_SECRET (key / password), <prefix>_LAST
WAREHOUSES_.ONT.wmsPullPrefix = 'WMS_PULL';
WAREHOUSES_.CHINO.wmsPullPrefix = 'WMS_PULL_CHINO';
WAREHOUSES_.TEST.wmsPullPrefix = 'WMS_PULL_TEST';
// Picker names: PDA user account (e.g. picker4) → the person's name. Script Property, JSON { account: name }
WAREHOUSES_.ONT.pickerNamesProperty = 'PICKER_NAMES';
WAREHOUSES_.CHINO.pickerNamesProperty = 'PICKER_NAMES_CHINO';
WAREHOUSES_.TEST.pickerNamesProperty = 'PICKER_NAMES_TEST';
// Pick planner + Picker Group Board (pick-planner.html, pick-board.html): the day's pick lists, pick status and planner settings
WAREHOUSES_.ONT.pickSheet = 'Pick Plan';
WAREHOUSES_.CHINO.pickSheet = 'Pick Plan CHINO';
WAREHOUSES_.TEST.pickSheet = 'Pick Plan TEST';

/** What each kind of key may call. */
const ROLE_FUNCTIONS_ = {
  floor: ['loadBoardState', 'saveBoardState', 'logScanEvents', 'flashLanes', 'shipDock', 'listOrders', 'upsertOrders', 'setOrderStatus', 'setShipDates', 'setShippedDates', 'orderProgress', 'intakeStatus',
    'listImportTemplates', 'saveImportTemplate', 'deleteImportTemplate', 'reportData',
    'wmsPullGetConfig', 'wmsPullSaveConfig', 'wmsPullFetch', 'wmsFillPickers', 'wmsLogin', 'wmsSignOut', 'getPickerNames', 'savePickerNames', 'wmsExplain', 'wmsSyncShipped', 'wmsSwitchToSpk', 'fillCarriersByArn', 'jobResult',
    'loadPickPlan', 'savePickPlan', 'savePickSettings', 'setPickStatus', 'clearPickStatus', 'setOrderPicker', 'mergePickerNames', 'setPicklistBack',
    'combineParcel', 'closeParcelPallet', 'removeFromParcelPallet', 'listParcelPallets', 'loadParcelPallet', 'putBackList', 'confirmPutBack', 'setFinalPallets'],
  cs: ['listOrders', 'upsertOrders', 'setOrderStatus', 'deleteOrders', 'setShipDates', 'setShippedDates', 'orderProgress', 'intakeStatus',
    'listImportTemplates', 'saveImportTemplate', 'deleteImportTemplate', 'reportData',
    'wmsPullGetConfig', 'wmsPullSaveConfig', 'wmsPullFetch', 'wmsFillPickers', 'wmsLogin', 'wmsSignOut', 'getPickerNames', 'savePickerNames', 'wmsExplain', 'wmsSyncShipped', 'wmsSwitchToSpk', 'fillCarriersByArn', 'jobResult',
    'loadPickPlan', 'savePickPlan', 'savePickSettings', 'setPickStatus', 'clearPickStatus', 'setOrderPicker', 'mergePickerNames', 'setPicklistBack',
    'combineParcel', 'closeParcelPallet', 'removeFromParcelPallet', 'listParcelPallets', 'loadParcelPallet', 'putBackList', 'confirmPutBack'],
  api: ['listOrders', 'upsertOrders']
};
let ACTIVE_WH_ = WAREHOUSES_.ONT; // set per request by api(); each request runs on its own
const CHUNK_SIZE = 40000;            // safely under the 50,000-char cell limit
const CHUNK_PREFIX = '~';            // keeps chunks from being read as formulas/numbers/dates
const SCAN_LOG_HEADERS = [
  'Timestamp', 'Action', 'SLP', 'Order', 'From Lane', 'To Lane', 'Stack',
  'Carrier', 'Destination', 'Dock', 'Device', 'User', 'Event ID'
];
const SCAN_LOG_MAX_BATCH = 500;
const SHIPPED_KEEP_DAYS_ = 7;   // shipped pallets kept on the board (Scan Log, End of Day, Order Intake progress)
const SHIPPED_ARCHIVE_HEADERS_ = [
  'Shipped At', 'SLP', 'Order', 'From Lane', 'Dock', 'Carrier', 'Destination', 'Notes', 'Stack',
  'Staged At', 'Pallet ID', 'Archived At', 'Key'
];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('ONUS • Outbound Pallet Staging')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // allows Google Sites embed
}

/** POST endpoint used by the GitHub Pages copy of the app. */
function doPost(e) {
  let request = {};
  try {
    request = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    request = {};
  }
  return ContentService.createTextOutput(JSON.stringify(api(request)))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Single entry point for both links: { fn, args, key, warehouse }.
 * Only the functions listed here can be called, and only with that warehouse's access code.
 * Requests without a warehouse (older pages) are ONT.
 */
function api(request) {
  const req = request || {};

  // Which warehouse does this access code open? Lets the page pick the warehouse from the code.
  if (req.fn === 'resolveWarehouse') return resolveWarehouse_(req.key);

  const whId = String(req.warehouse || 'ONT').toUpperCase();
  if (!WAREHOUSES_[whId]) return { ok: false, error: 'Unknown warehouse: ' + whId };
  ACTIVE_WH_ = WAREHOUSES_[whId];

  if (!ACTIVE_WH_.codeProperty) {
    const testMode = String(PropertiesService.getScriptProperties().getProperty('TEST_MODE') || '').toLowerCase();
    if (testMode !== 'on') return { ok: false, error: 'Test mode is off (set Script Property TEST_MODE to "on")' };
    return runJob_(req, 'floor');
  }

  const props = PropertiesService.getScriptProperties();
  const expected = props.getProperty(ACTIVE_WH_.codeProperty);
  if (!expected) {
    return { ok: false, error: 'Set ' + ACTIVE_WH_.codeProperty + ' in Apps Script → Project Settings → Script Properties' };
  }
  const role = roleForKey_(props, ACTIVE_WH_, req.key);
  if (!role) return { ok: false, unauthorized: true, error: 'Wrong or missing access code' };
  if (ROLE_FUNCTIONS_[role].indexOf(req.fn) === -1) {
    return { ok: false, unauthorized: true, forbidden: true, error: 'This code cannot do ' + req.fn };
  }
  return runJob_(req, role);
}

/**
 * Some networks drop a connection that waits more than a few seconds, while the script runs on and finishes. A page sends
 * a job id with these requests; the answer is also kept for 30 minutes, and the page asks for it with jobResult.
 */
const JOB_FUNCTIONS_ = ['wmsPullFetch', 'wmsFillPickers', 'wmsExplain', 'wmsSyncShipped', 'wmsSwitchToSpk', 'wmsLogin', 'fillCarriersByArn', 'upsertOrders', 'reportData'];
const JOB_TTL_S_ = 1800, JOB_CHUNK_ = 30000, JOB_MAX_CHUNKS_ = 600;   // a cache value holds 100 KB; 30,000 characters always fit
const jobKey_ = id => 'JOB_' + ACTIVE_WH_.id + '_' + String(id).replace(/[^\w-]/g, '').slice(0, 60);
function runJob_(req, role) {
  if (!req.job || JOB_FUNCTIONS_.indexOf(req.fn) === -1) return runRequest_(req, role);
  const cache = CacheService.getScriptCache(), key = jobKey_(req.job);
  let r;
  try { cache.put(key, 'running', JOB_TTL_S_); } catch (e) { /* the answer still goes back directly */ }
  try { r = runRequest_(req, role); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
  try {
    let json = JSON.stringify(r);
    if (json.length > JOB_CHUNK_ * JOB_MAX_CHUNKS_) json = JSON.stringify({ ok: false, error: 'The answer is too large. Choose fewer days.' });
    const n = Math.ceil(json.length / JOB_CHUNK_);
    for (let i = 0; i < n; i += 20) {
      const part = {};
      for (let j = i; j < Math.min(n, i + 20); j++) part[key + '_' + j] = json.slice(j * JOB_CHUNK_, (j + 1) * JOB_CHUNK_);
      cache.putAll(part, JOB_TTL_S_);
    }
    cache.put(key, String(n), JOB_TTL_S_);   // last: everything is there
  } catch (e) { console.log('Job answer not kept: ' + e); }
  return r;
}
/** { ok, waiting: true } while it runs, { ok, answer } when done. */
function jobResult_(id) {
  const cache = CacheService.getScriptCache(), key = jobKey_(id);
  const state = cache.get(key);
  if (!state) return { ok: true, unknown: true };
  if (state === 'running') return { ok: true, waiting: true };
  const keys = Array.from({ length: Number(state) }, (_, i) => key + '_' + i);
  const got = cache.getAll(keys);
  if (keys.some(k => got[k] == null)) return { ok: true, unknown: true };
  return { ok: true, answer: JSON.parse(keys.map(k => got[k]).join('')) };
}

/** floor / cs / api for a warehouse's floor code, CS code or WMS key; null if none match. */
function roleForKey_(props, wh, key) {
  const k = String(key || '');
  if (!k) return null;
  const match = prop => {
    if (!prop) return false;
    const v = props.getProperty(prop);
    return Boolean(v) && String(v) === k;
  };
  if (match(wh.codeProperty)) return 'floor';
  if (match(wh.csCodeProperty)) return 'cs';
  if (match(wh.apiKeyProperty)) return 'api';
  return null;
}

/** Returns the warehouse whose access code matches, or unauthorized. TEST is never matched by a code. */
function resolveWarehouse_(key) {
  const code = String(key || '');
  if (!code) return { ok: false, unauthorized: true, error: 'Missing access code' };
  const props = PropertiesService.getScriptProperties();
  const ids = Object.keys(WAREHOUSES_);
  for (let i = 0; i < ids.length; i++) {
    const wh = WAREHOUSES_[ids[i]];
    if (!wh.codeProperty) continue;
    const role = roleForKey_(props, wh, code);
    // The WMS key is for machines only and is never accepted as a sign-in code
    if (role === 'floor' || role === 'cs') return { ok: true, warehouse: ids[i], role: role };
  }
  return { ok: false, unauthorized: true, error: 'Access code not recognized' };
}

function runRequest_(req, role) {
  const args = Array.isArray(req.args) ? req.args : [];
  switch (req.fn) {
    case 'loadBoardState': {
      try { maybeArchiveShippedPallets_(); } catch (err) { console.log('Shipped pallet archive skipped: ' + err); }
      const r = loadBoardState_();
      if (r && r.ok) r.flash = readLaneFlash_();   // a search on the staging page, for the dashboard to flash
      return r;
    }
    case 'flashLanes': return flashLanes_(args[0]);
    case 'shipDock': return shipDock_(args[0], args[1]);
    case 'saveBoardState': return saveBoardState_(args[0], args[1]);
    case 'logScanEvents': return logScanEvents_(args[0]);
    case 'listOrders': return listOrders_(args[0]);
    case 'upsertOrders': return upsertOrders_(args[0], args[1], role);
    case 'wmsPullGetConfig': return wmsPullGetConfig_();
    case 'wmsPullSaveConfig': return wmsPullSaveConfig_(args[0], args[1], args[2]);
    case 'wmsPullFetch': return wmsPullFetch_(args[0]);
    case 'wmsFillPickers': return wmsFillPickers_(args[0]);
    case 'wmsExplain': return wmsExplain_(args[0]);
    case 'wmsSyncShipped': return wmsSyncShipped_();
    case 'jobResult': return jobResult_(args[0]);
    case 'wmsSwitchToSpk': return wmsSwitchToSpk_(args[0]);
    case 'fillCarriersByArn': return fillCarriersByArn_(args[0], args[1]);
    case 'wmsLogin': return wmsLogin_(args[0], args[1]);
    case 'wmsSignOut': return wmsSignOut_();
    case 'getPickerNames': return { ok: true, names: readPickerNames_() };
    case 'savePickerNames': return savePickerNames_(args[0]);
    case 'setOrderStatus': return setOrderStatus_(args[0], args[1], args[2]);
    case 'deleteOrders': return deleteOrders_(args[0], args[1]);
    case 'setShipDates': return setShipDates_(args[0], args[1], args[2]);
    case 'setShippedDates': return setShippedDates_(args[0], args[1]);
    case 'setPicklistBack': return setPicklistBack_(args[0], args[1], args[2]);
    case 'orderProgress': return orderProgress_();
    case 'intakeStatus': return intakeStatus_(role);
    case 'listImportTemplates': return listImportTemplates_();
    case 'saveImportTemplate': return saveImportTemplate_(args[0], args[1], args[2]);
    case 'deleteImportTemplate': return deleteImportTemplate_(args[0]);
    case 'reportData': return reportData_(args[0]);
    case 'loadPickPlan': return loadPickPlan_();
    case 'savePickPlan': return savePickPlan_(args[0], args[1]);
    case 'savePickSettings': return savePickSettings_(args[0], args[1]);
    case 'setPickStatus': return setPickStatus_(args[0], args[1], args[2], args[3], args[4]);
    case 'combineParcel': return combineParcel_(args[0]);
    case 'closeParcelPallet': return closeParcelPallet_(args[0], args[1], args[2]);
    case 'removeFromParcelPallet': return removeFromParcelPallet_(args[0], args[1], args[2]);
    case 'listParcelPallets': return listParcelPallets_();
    case 'loadParcelPallet': return loadParcelPallet_(args[0], args[1], args[2]);
    case 'setFinalPallets': return setFinalPallets_(args[0], args[1]);
    case 'putBackList': return putBackList_();
    case 'confirmPutBack': return confirmPutBack_(args[0], args[1]);
    case 'clearPickStatus': return clearPickStatus_(args[0]);
    case 'setOrderPicker': return setOrderPicker_(args[0], args[1], args[2]);
    case 'mergePickerNames': return mergePickerNames_(args[0], args[1], args[2]);
    default: return { ok: false, error: 'Unknown request: ' + req.fn };
  }
}

function getStateSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.stateSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.stateSheet);
    sheet.getRange('A:A').setNumberFormat('@');
    sheet.getRange('B2').setNumberFormat('@');
    sheet.getRange('A1').setValue('updatedAt');
    sheet.getRange('B1').setValue('chunks');
  }
  return sheet;
}

/** Layout: B2 = updatedAt (ISO), C2 = chunk count, A3:A = chunks. */
/**
 * Version marker for a stored board that has no timestamp (e.g. old data in State!A1
 * with B1 empty). Without a stable marker every save looked like a conflict and
 * nothing was ever written.
 */
const UNVERSIONED_ = 'unversioned';

/** Sheets may turn an ISO timestamp into a Date; always hand back the same ISO string. */
function toIsoString_(value) {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function loadBoardState_() {
  try {
    const sheet = getStateSheet_();
    const updatedAt = toIsoString_(sheet.getRange('B2').getValue());
    const count = Number(sheet.getRange('C2').getValue()) || 0;

    if (count > 0) {
      const values = sheet.getRange(3, 1, count, 1).getValues();
      const json = values.map(r => String(r[0]).replace(/^~/, '')).join('');
      return { ok: true, stateJson: json, updatedAt: updatedAt || UNVERSIONED_ };
    }

    // One-time fallback to the old single-cell layout
    const legacy = ACTIVE_WH_.legacySheet
      ? SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.legacySheet)
      : null;
    if (legacy) {
      const raw = legacy.getRange('A1').getValue();
      const legacyAt = legacy.getRange('B1').getValue();
      if (raw) {
        return {
          ok: true,
          stateJson: String(raw),
          updatedAt: toIsoString_(legacyAt) || UNVERSIONED_
        };
      }
    }
    return { ok: true, stateJson: null, updatedAt: null };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Saves the board. If baseUpdatedAt is passed (the cloud version the device last saw)
 * and another device has saved since then, nothing is written: the current cloud board
 * is returned with conflict: true so the device can merge and save again.
 * An empty baseUpdatedAt means "never synced" and conflicts with any existing board.
 */
function saveBoardState_(stateJson, baseUpdatedAt) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    let json = String(stateJson || '');
    const parsed = JSON.parse(json); // reject anything that isn't valid JSON

    if (typeof baseUpdatedAt === 'string') {
      const current = loadBoardState_();
      if (!current.ok) return current;
      if (current.stateJson && current.updatedAt !== baseUpdatedAt) {
        return { ok: false, conflict: true, stateJson: current.stateJson, updatedAt: current.updatedAt };
      }
    }
    // A page opened before the DN → SPK change still has the old numbers: they never come back
    if (dnSwitchedLately_() && renameBoardOrders_(parsed, dnToOrder_())) json = JSON.stringify(parsed);

    const chunks = [];
    for (let i = 0; i < json.length; i += CHUNK_SIZE) {
      chunks.push([CHUNK_PREFIX + json.slice(i, i + CHUNK_SIZE)]);
    }

    const sheet = getStateSheet_();
    const oldCount = Number(sheet.getRange('C2').getValue()) || 0;

    if (chunks.length > 0) {
      const range = sheet.getRange(3, 1, chunks.length, 1);
      range.setNumberFormat('@');
      range.setValues(chunks);
    }
    if (oldCount > chunks.length) {
      sheet.getRange(3 + chunks.length, 1, oldCount - chunks.length, 1).clearContent();
    }

    // Each save gets a strictly newer timestamp, so devices can always tell versions apart
    let nowMs = Date.now();
    const prevMs = Date.parse(toIsoString_(sheet.getRange('B2').getValue()));
    if (!isNaN(prevMs) && nowMs <= prevMs) nowMs = prevMs + 1;
    const now = new Date(nowMs).toISOString();
    sheet.getRange('B2').setNumberFormat('@');
    sheet.getRange('B2:C2').setValues([[now, chunks.length]]);
    SpreadsheetApp.flush();
    try { syncFloorToOrders_(boardProgress_(JSON.parse(json))); } catch (err) { /* the board save itself succeeded */ }
    return { ok: true, updatedAt: now };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

function getShippedArchiveSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.shippedArchiveSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.shippedArchiveSheet);
    sheet.getRange(1, 1, 1, SHIPPED_ARCHIVE_HEADERS_.length).setValues([SHIPPED_ARCHIVE_HEADERS_]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.getRange('B:I').setNumberFormat('@');   // SLP / order codes stay text
    sheet.getRange('J:L').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.getRange('M:M').setNumberFormat('@');
  }
  return sheet;
}

/**
 * Moves shipped pallets older than `days` (default SHIPPED_KEEP_DAYS_) from the board into the
 * "Shipped Pallets" tab. Nothing is deleted: rows are written to the tab first, and only then taken
 * off the board (a retry never writes a row twice). Order Intake keeps each order's "Pallets Shipped"
 * and "Shipped Date", which the board already wrote to the Orders tab.
 */
function archiveShippedPallets_(options) {
  const opts = options || {};
  const days = opts.days == null ? SHIPPED_KEEP_DAYS_ : Math.max(1, Number(opts.days) || SHIPPED_KEEP_DAYS_);
  const cutoff = Date.now() - days * 86400000;
  const keyOf = s => String(s.id) + '|' + String(s.shippedAt);
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = loadBoardState_();
    if (!cur.ok) return cur;
    if (!cur.stateJson) return { ok: true, archived: 0, kept: 0 };
    const state = JSON.parse(cur.stateJson);
    const shipped = Array.isArray(state.shippedPallets) ? state.shippedPallets : [];
    // Part shipped orders keep their shipped pallets on the board, or the count would start again when the rest ships
    const part = partShippedOrders_(state);
    const old = shipped.filter(s => s && Number(s.shippedAt) > 0 && Number(s.shippedAt) < cutoff && !part[normalizeOrderNumber_(s.orderNumber)]);
    if (!old.length) return { ok: true, archived: 0, kept: shipped.length };

    // Order Intake: make sure every order has its shipped count and date before the pallets leave the board
    try { syncFloorToOrders_(boardProgress_(state)); } catch (err) { /* saved on earlier board saves too */ }

    const sheet = getShippedArchiveSheet_();
    const last = sheet.getLastRow();
    const keyCol = SHIPPED_ARCHIVE_HEADERS_.length;
    const have = {};
    if (last > 1) sheet.getRange(2, keyCol, last - 1, 1).getValues().forEach(r => { have[String(r[0])] = true; });
    const now = new Date();
    const asDate = ms => (Number(ms) > 0 ? new Date(Number(ms)) : '');
    const rows = old.filter(s => !have[keyOf(s)])
      .sort((a, b) => Number(a.shippedAt) - Number(b.shippedAt))
      .map(s => [asDate(s.shippedAt), String(s.slp || ''), String(s.orderNumber || ''), String(s.fromLocation || ''),
        String(s.dockNumber || ''), String(s.carrier || ''), String(s.destination || ''), String(s.notes || ''),
        s.doubleStacked ? '2x' : '', asDate(s.stagedAt), String(s.id || ''), now, keyOf(s)]);
    if (rows.length) {
      sheet.getRange(last + 1, 1, rows.length, keyCol).setValues(rows);
      SpreadsheetApp.flush();
    }

    const gone = {};
    old.forEach(s => { gone[keyOf(s)] = true; });
    state.shippedPallets = shipped.filter(s => !(s && gone[keyOf(s)]));
    const json = JSON.stringify(state);
    const saved = saveBoardState_(json, cur.updatedAt || '');
    if (saved.conflict) continue;   // a device saved just now: read again (rows already written are skipped)
    if (!saved.ok) return saved;
    return { ok: true, archived: old.length, written: rows.length, kept: state.shippedPallets.length, boardKB: Math.round(json.length / 1024) };
  }
  return { ok: false, error: 'The board kept changing — try again' };
}

/** Once a day per warehouse, on the first board load of the day. */
function maybeArchiveShippedPallets_() {
  if (!ACTIVE_WH_.shippedArchiveSheet) return null;
  const props = PropertiesService.getScriptProperties();
  const prop = 'SHIPPED_ARCHIVE_DAY_' + ACTIVE_WH_.id;
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (props.getProperty(prop) === today) return null;
  props.setProperty(prop, today);   // first: other devices loading at the same moment don't run it again
  const r = archiveShippedPallets_();
  if (!r.ok) props.deleteProperty(prop);   // try again on the next load
  return r;
}

/** Run from the Apps Script editor to archive now, for every warehouse. */
function archiveShippedPalletsNow() {
  return Object.keys(WAREHOUSES_).map(id => {
    ACTIVE_WH_ = WAREHOUSES_[id];
    try { return id + ': ' + JSON.stringify(archiveShippedPallets_()); } catch (err) { return id + ': ' + err; }
  }).join('\n');
}

function getScanLogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.scanLogSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.scanLogSheet);
    sheet.getRange(1, 1, 1, SCAN_LOG_HEADERS.length).setValues([SCAN_LOG_HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.getRange('B:M').setNumberFormat('@'); // keep SLP/order codes as text (no lost leading zeros)
  }
  return sheet;
}

/**
 * Appends one row per scan/move/ship event to the "Scan Log" tab.
 * Events already logged (same Event ID, e.g. a retry after a dropped connection)
 * are skipped. Returns the IDs the page can now forget.
 */
/**
 * Ship everything loaded at one dock (from the TV dashboard): moves those pallets to Shipped exactly as the
 * staging page does (same shipped record, a SHIP scan event each). Only the pallets the person saw are shipped
 * (options.palletIds) — one that arrived at the dock meanwhile stays. Saved through saveBoardState_'s conflict
 * check, retried if another device saved in between.
 * options: { palletIds: [...], by: name, device: label }
 */
function shipDock_(dock, options) {
  const opts = options || {};
  const key = String(dock || '').trim().toUpperCase();
  if (!key) return { ok: false, error: 'No dock' };
  const ids = Array.isArray(opts.palletIds) ? opts.palletIds.map(String) : null;
  if (!ids || !ids.length) return { ok: false, error: 'No pallets to ship' };
  const want = {};
  ids.forEach(id => { want[id] = true; });
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = loadBoardState_();
    if (!cur.ok) return cur;
    if (!cur.stateJson) return { ok: false, error: 'The board is empty' };
    const state = JSON.parse(cur.stateJson);
    const pallets = Array.isArray(state.pallets) ? state.pallets : [];
    const colName = {};
    (state.columns || []).forEach(c => { colName[c.id] = c.name; });
    const atDock = pallets.filter(p => p && want[String(p.id)] && String(p.dockNumber || '').trim().toUpperCase() === key);
    // a cancelled order is put back, never shipped
    const cancelled = cancelledOrderSet_();
    const blocked = atDock.filter(p => cancelled[normalizeOrderNumber_(p.orderNumber)]);
    const ship = atDock.filter(p => !cancelled[normalizeOrderNumber_(p.orderNumber)]);
    if (!ship.length && blocked.length) return { ok: false, cancelled: true, error: 'Cancelled in Order Intake — put back, do not load: ' + blocked.map(p => normalizeOrderNumber_(p.orderNumber)).filter((x, i, a) => a.indexOf(x) === i).join(', ') };
    if (!ship.length) return { ok: false, error: 'Nothing at ' + dock + ' to ship any more — it may have been shipped already' };
    const now = Date.now();
    const shippedIds = {};
    const records = ship.map(p => {
      shippedIds[p.id] = true;
      return {
        id: p.id, slp: p.slp, orderNumber: normalizeOrderNumber_(p.orderNumber),
        fromLocation: colName[p.columnId] || 'Unknown', dockNumber: p.dockNumber || '',
        carrier: p.carrier || '', destination: p.destination || '', notes: p.notes || '',
        doubleStacked: Boolean(p.doubleStacked), stagedAt: p.createdAt || now, shippedAt: now
      };
    });
    state.pallets = pallets.filter(p => !shippedIds[p.id]);
    state.shippedPallets = records.concat(Array.isArray(state.shippedPallets) ? state.shippedPallets : []);
    const saved = saveBoardState_(JSON.stringify(state), cur.updatedAt || '');
    if (saved.conflict) continue;   // another device saved just now: read again and retry
    if (!saved.ok) return saved;
    const device = String(opts.device || 'TV dashboard').slice(0, 60);
    const by = String(opts.by || '').trim().slice(0, 80);
    try {
      logScanEvents_(ship.map((p, i) => ({
        id: 'evt-' + now + '-dock-' + i + '-' + String(p.id).slice(-6), time: now, action: 'SHIP', slp: p.slp || '',
        orderNumber: normalizeOrderNumber_(p.orderNumber), fromLane: colName[p.columnId] || '', toLane: p.dockNumber || '',
        doubleStacked: Boolean(p.doubleStacked), carrier: p.carrier || '', destination: p.destination || '',
        dockNumber: p.dockNumber || '', device: device, user: by
      })));
    } catch (e) { /* the board is already saved */ }
    const orders = [];
    records.forEach(r => { if (orders.indexOf(r.orderNumber) === -1) orders.push(r.orderNumber); });
    return { ok: true, shipped: records.length, orders: orders, skipped: ids.length - records.length, cancelledSkipped: blocked.length, updatedAt: saved.updatedAt };
  }
  return { ok: false, error: 'The board kept changing — try again' };
}

// ---------------------------------------------------------------------------------------------
// Put back: an order cancelled in Order Intake after it was picked or staged. Its pallets stay where they are
// (red on the board) and go on the Put back list; the floor puts the goods back in place and confirms there.
// ---------------------------------------------------------------------------------------------
/** Order numbers cancelled and not put back yet → true. */
function cancelledOrderSet_() {
  const out = {};
  const fi = k => ORDER_FIELDS_.findIndex(f => f.key === k);
  const st = fi('status'), pb = fi('putBackAt');
  readOrderRows_(getOrdersSheet_()).forEach(r => { if (r[st] === 'Cancelled' && !r[pb]) out[normalizeOrderNumber_(r[0])] = true; });
  return out;
}

const PUTBACK_PICK_STAGES_ = { picking: 'Picking', picked: 'Picked', packed: 'Packed' };

/**
 * The Put back list: cancelled orders (not put back yet) that have pallets on the staging board, or pick lists
 * being picked, picked or packed. Read only.
 */
function putBackList_() {
  const orders = readOrderRows_(getOrdersSheet_()).map(rowToOrder_).filter(o => o.status === 'Cancelled' && !o.putBackAt);
  if (!orders.length) return { ok: true, items: [] };
  const board = loadBoardState_();
  const state = board.ok && board.stateJson ? JSON.parse(board.stateJson) : {};
  const colName = {};
  (state.columns || []).forEach(c => { colName[c.id] = c.name; });
  const pick = readPickDoc_(readPickRows_(getPickSheet_()), 'status');
  const status = pick && pick.value && typeof pick.value === 'object' ? pick.value : {};
  const items = [];
  orders.forEach(o => {
    const ord = normalizeOrderNumber_(o.orderNumber);
    const pallets = (state.pallets || []).filter(p => p && normalizeOrderNumber_(p.orderNumber) === ord)
      .map(p => ({ id: p.id, slp: p.slp || '', lane: colName[p.columnId] || '', dock: p.dockNumber || '', carrier: p.carrier || '' }));
    const lists = Object.keys(status).filter(id => normalizeOrderNumber_(String(id).split('#')[0]) === ord && PUTBACK_PICK_STAGES_[status[id] && status[id].s])
      .map(id => ({ id, stage: PUTBACK_PICK_STAGES_[status[id].s], driver: status[id].driver || '', pallets: status[id].pallets == null ? null : status[id].pallets, at: status[id].at || '' }));
    if (!pallets.length && !lists.length) return;
    items.push({ orderNumber: ord, customer: o.customer, carrier: o.carrier, cartons: o.cartons, cancelledAt: o.cancelledAt || o.updatedAt, cancelledBy: o.cancelledBy || o.enteredBy, pallets, lists });
  });
  items.sort((a, b) => String(a.cancelledAt).localeCompare(String(b.cancelledAt)));
  return { ok: true, items };
}

/**
 * The goods of a cancelled order were put back: its pallets come off the board (Scan Log: PUT BACK, never shipped),
 * its pick lists leave the Pick Planner's status, and the order gets Put Back At / By / Note.
 * opts: { by, device }.
 */
function confirmPutBack_(orderNumber, options) {
  const ord = currentOrderNumber_(orderNumber);
  const opts = options || {};
  const by = String(opts.by || '').trim().slice(0, 80);
  if (!ord) return { ok: false, error: 'Order # is missing' };
  if (!by) return { ok: false, needName: true, error: 'Name is required' };
  const order = readOrderRows_(getOrdersSheet_()).map(rowToOrder_).find(o => normalizeOrderNumber_(o.orderNumber) === ord);
  if (!order) return { ok: false, error: 'Order ' + ord + ' not found' };
  if (order.status !== 'Cancelled') return { ok: false, error: ord + ' is not cancelled — nothing to put back' };
  if (order.putBackAt) return { ok: true, already: true, order };
  // 1) pallets off the board
  let removed = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = loadBoardState_();
    if (!cur.ok) return cur;
    if (!cur.stateJson) break;
    const state = JSON.parse(cur.stateJson);
    const colName = {};
    (state.columns || []).forEach(c => { colName[c.id] = c.name; });
    const mine = (state.pallets || []).filter(p => p && normalizeOrderNumber_(p.orderNumber) === ord);
    if (!mine.length) break;
    state.pallets = state.pallets.filter(p => !(p && normalizeOrderNumber_(p.orderNumber) === ord));
    const saved = saveBoardState_(JSON.stringify(state), cur.updatedAt || '');
    if (saved.conflict) continue;
    if (!saved.ok) return saved;
    removed = mine.map(p => Object.assign({}, p, { lane: colName[p.columnId] || '' }));
    break;
  }
  const now = Date.now();
  if (removed.length) {
    try {
      logScanEvents_(removed.map((p, i) => ({
        id: 'evt-' + now + '-putback-' + i + '-' + String(p.id).slice(-6), time: now, action: 'PUTBACK', slp: p.slp || '',
        orderNumber: ord, fromLane: p.dockNumber || p.lane || '', toLane: 'PUT BACK', doubleStacked: Boolean(p.doubleStacked),
        carrier: p.carrier || '', destination: p.destination || '', dockNumber: p.dockNumber || '',
        device: String(opts.device || 'Put back').slice(0, 60), user: by
      })));
    } catch (e) { /* the board is already saved */ }
  }
  // 2) pick lists out of the planner status
  let lists = [];
  const lock = LockService.getScriptLock();
  if (lock.tryLock(15000)) {
    try {
      const sheet = getPickSheet_();
      const rows = readPickRows_(sheet);
      const doc = readPickDoc_(rows, 'status');
      const map = doc && doc.value && typeof doc.value === 'object' ? doc.value : {};
      lists = Object.keys(map).filter(id => normalizeOrderNumber_(String(id).split('#')[0]) === ord && PUTBACK_PICK_STAGES_[map[id] && map[id].s])
        .map(id => { const e = map[id]; delete map[id]; return id + ' ' + PUTBACK_PICK_STAGES_[e.s].toLowerCase() + (e.driver ? ' (' + e.driver + ')' : '') + (e.pallets ? ', ' + e.pallets + ' plt' : ''); });
      if (lists.length) { writePickDoc_(sheet, rows, 'status', map); SpreadsheetApp.flush(); }
    } finally { lock.releaseLock(); }
  }
  // 3) the order
  const lanes = removed.map(p => p.dockNumber || p.lane).filter((x, i, a) => x && a.indexOf(x) === i);
  const note = [removed.length ? removed.length + ' plt from ' + (lanes.join(', ') || 'the floor') : '', lists.length ? 'pick list ' + lists.join('; ') : '']
    .filter(Boolean).join(' · ') || 'Nothing on the floor';
  const res = withOrdersLocked_(ctx => {
    const i = ctx.index[ord];
    if (i == null) return { ok: false, error: 'Order ' + ord + ' not found' };
    const r = ctx.rows[i];
    r[ctx.col.putBackAt] = ctx.now;
    r[ctx.col.putBackBy] = by;
    r[ctx.col.putBackNote] = note.slice(0, 500);
    r[ctx.col.updatedAt] = ctx.now;
    ctx.save(i);
    return { ok: true, order: rowToOrder_(r) };
  });
  if (!res.ok) return res;
  return { ok: true, orderNumber: ord, pallets: removed.length, lists: lists.length, note, order: res.order };
}

function logScanEvents_(events) {
  const list = Array.isArray(events) ? events.slice(0, SCAN_LOG_MAX_BATCH) : [];
  if (list.length === 0) return { ok: true, loggedIds: [] };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const cache = CacheService.getScriptCache();
    const ids = list.map(e => String((e && e.id) || '')).filter(Boolean);
    const seen = cache.getAll(ids.map(id => 'scanlog:' + id));
    let user = '';
    try { user = Session.getActiveUser().getEmail() || ''; } catch (err) { /* not available for this deployment */ }

    const rows = [];
    const newIds = [];
    list.forEach(e => {
      const id = String((e && e.id) || '');
      if (!id || seen['scanlog:' + id] || newIds.indexOf(id) !== -1) return;
      newIds.push(id);
      rows.push([
        new Date(Number(e.time) || Date.now()),
        String(e.action || ''),
        String(e.slp || ''),
        String(e.orderNumber || ''),
        String(e.fromLane || ''),
        String(e.toLane || ''),
        e.doubleStacked ? '2x' : '1x',
        String(e.carrier || ''),
        String(e.destination || ''),
        String(e.dockNumber || ''),
        String(e.device || ''),
        String(e.user || user),
        id
      ]);
    });

    if (rows.length > 0) {
      const sheet = getScanLogSheet_();
      const start = sheet.getLastRow() + 1;
      sheet.getRange(start, 2, rows.length, SCAN_LOG_HEADERS.length - 1).setNumberFormat('@');
      sheet.getRange(start, 1, rows.length, SCAN_LOG_HEADERS.length).setValues(rows);
      const marks = {};
      newIds.forEach(id => { marks['scanlog:' + id] = '1'; });
      cache.putAll(marks, 21600); // remember for 6 hours (cache maximum)
      SpreadsheetApp.flush();
    }
    return { ok: true, loggedIds: ids };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}


// =====================================================================================
// Order intake: one row per order in the warehouse's "Orders" tab
// =====================================================================================

/** Sheet columns, in order. `key` is the field name used by the page and the API. */
const ORDER_FIELDS_ = [
  { key: 'orderNumber', header: 'Order #', type: 'text' },
  { key: 'customer', header: 'Customer', type: 'text' },
  { key: 'releasedAt', header: 'Released to Warehouse', type: 'datetime' },
  { key: 'cartons', header: 'Cartons', type: 'int' },
  { key: 'pallets', header: 'Pallets', type: 'int' },
  { key: 'refType', header: 'Reference Type', type: 'text' },
  { key: 'reference', header: 'Reference', type: 'text' },
  { key: 'orderType', header: 'Order Type', type: 'text' },
  { key: 'carrier', header: 'Carrier', type: 'text' },
  { key: 'scac', header: 'SCAC', type: 'text' },
  { key: 'proBol', header: 'PRO / BOL', type: 'text' },
  // When the carrier is scheduled to pick up (YYYY-MM-DD); the key stays shipDate so older pages and the WMS still work
  { key: 'shipDate', header: 'Schedule Pickup Date', type: 'text' },
  { key: 'destination', header: 'Destination', type: 'text' },
  { key: 'notes', header: 'Notes', type: 'text' },
  { key: 'status', header: 'Status', type: 'text' },
  { key: 'source', header: 'Source', type: 'text' },
  { key: 'enteredBy', header: 'Entered By', type: 'text' },
  { key: 'createdAt', header: 'Created', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated', type: 'datetime' },
  // Added later: kept at the end so rows already in the sheet stay lined up
  { key: 'picker', header: 'Picker', type: 'text' },
  { key: 'vrid', header: 'VRID', type: 'text' },
  // Written by the server from the staging board (matched by Order #); not set by people or the WMS
  { key: 'stageLanes', header: 'Stage Lanes', type: 'text' },
  { key: 'dock', header: 'Dock', type: 'text' },
  { key: 'palletsOnFloor', header: 'Pallets On Floor', type: 'int' },
  { key: 'palletsShipped', header: 'Pallets Shipped', type: 'int' },
  { key: 'floorUpdatedAt', header: 'Floor Updated', type: 'datetime' },
  // Who first entered the order (set once, on create; "Entered By" is whoever saved it last)
  { key: 'createdBy', header: 'Created By', type: 'text' },
  // FRD date, typed or imported (YYYY-MM-DD): the Pick Planner orders Etek LTL lists by it. The key stays readyDate so
  // older pages, import templates and the WMS still work; when packing was really done is readyAt.
  { key: 'readyDate', header: 'FRD Date', type: 'text' },
  // CS hand-out window, e.g. "8:30am-10:00am" (Released to Warehouse holds the date + window start)
  { key: 'releaseWindow', header: 'Release Window', type: 'text' },
  // Written by "Check WMS shipped": the order's outbound status in the WMS, and when it was first seen shipped
  { key: 'wmsStatus', header: 'WMS Status', type: 'text' },
  { key: 'wmsShippedAt', header: 'WMS Shipped', type: 'datetime' },
  // The day the order actually shipped (YYYY-MM-DD). The staging board fills it when pallets ship;
  // CS can enter it for orders that never went over the board.
  { key: 'shippedDate', header: 'Shipped Date', type: 'text' },
  // A small parcel pick list that ships with more than one carrier: cartons per carrier, "UPS: 12; FedEx: 8".
  // The Pick Planner picks it as one list; the staging board stages each carrier's pallets in their own lanes.
  { key: 'carrierSplit', header: 'Carrier Split', type: 'text' },
  // Small parcel pick lists packed together on one pallet per carrier (Pick Planner → Combine parcels).
  // The pallet is its own order "PCL-UPS-1217-02": Combined Orders lists its pick lists with their cartons,
  // Combine Status is open / closed; each pick list on it has the pallet in Combined Into.
  { key: 'combinedInto', header: 'Combined Into', type: 'text' },
  { key: 'combinedOrders', header: 'Combined Orders', type: 'text' },
  { key: 'combineStatus', header: 'Combine Status', type: 'text' },
  // Cancelled orders: when / who, and the put back of what was picked or staged (Put back list on the staging page)
  { key: 'cancelledAt', header: 'Cancelled At', type: 'date' },
  { key: 'cancelledBy', header: 'Cancelled By', type: 'text' },
  { key: 'putBackAt', header: 'Put Back At', type: 'date' },
  { key: 'putBackBy', header: 'Put Back By', type: 'text' },
  { key: 'putBackNote', header: 'Put Back Note', type: 'text' },
  // Written by the server when packing enters the pallet qty in the Pick Planner: when that was, and how many pallets.
  // Not set by people or the WMS. An order in several pick lists is ready when the last one is packed.
  { key: 'readyAt', header: 'Order Ready At', type: 'datetime' },
  { key: 'palletsPacked', header: 'Pallets Packed', type: 'int' },
  // The floor's own total from the staging page ("That's all"): wins over Pallets Packed and the count CS entered
  { key: 'palletsFinal', header: 'Pallets Final', type: 'int' },
  // Order # is the WMS pick list (SPK…); these are its delivery numbers and ARNs (reference_no2), "A, B" when several.
  // A DN scanned or typed finds the order; an ARN takes the carrier from the shipping label report.
  { key: 'dn', header: 'DN #', type: 'text', max: 20000 },
  { key: 'arn', header: 'ARN', type: 'text', max: 20000 },
  // 'Regular' (LTL, truckload…) or 'Small parcel', from the WMS. SPK… orders without it count as small parcel
  { key: 'shipKind', header: 'Ship Kind', type: 'text' }
];
/** Fields a person or the WMS may set (the rest are kept by the server). */
const ORDER_INPUT_KEYS_ = ['customer', 'releasedAt', 'cartons', 'pallets', 'refType', 'reference', 'orderType',
  'carrier', 'scac', 'proBol', 'shipDate', 'destination', 'notes', 'enteredBy', 'picker', 'vrid', 'readyDate', 'releaseWindow', 'shippedDate', 'carrierSplit', 'dn', 'arn', 'shipKind'];
const ORDER_STATUSES_ = ['Released', 'Cancelled'];
const ORDERS_MAX_BATCH_ = 2000;

/** Same rule as the staging app: trimmed, upper case. */
function normalizeOrderNumber_(raw) {
  return String(raw == null ? '' : raw).trim().toUpperCase();
}

function getOrdersSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.ordersSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.ordersSheet);
    sheet.getRange(1, 1, 1, ORDER_FIELDS_.length).setValues([ORDER_FIELDS_.map(f => f.header)]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    // A tab made before new columns were added: add the missing headers at the end
    const head = sheet.getRange(1, 1, 1, ORDER_FIELDS_.length).getValues()[0];
    const missing = ORDER_FIELDS_.some((f, i) => String(head[i] || '') !== f.header);
    if (missing) {
      sheet.getRange(1, 1, 1, ORDER_FIELDS_.length).setValues([ORDER_FIELDS_.map(f => f.header)]).setFontWeight('bold');
    }
  }
  return sheet;
}

function formatOrderColumns_(sheet, startRow, count) {
  if (count <= 0) return;
  ORDER_FIELDS_.forEach((f, i) => {
    const fmt = f.type === 'datetime' ? 'yyyy-mm-dd hh:mm' : f.type === 'int' ? '0' : '@';
    sheet.getRange(startRow, i + 1, count, 1).setNumberFormat(fmt);
  });
}

function readOrderRows_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, ORDER_FIELDS_.length).getValues();
}

// ---------------------------------------------------------------------------------------------
// Combined parcel pallets: small parcel pick lists (P…, SUB…, SPK…) packed together, one PCL number per carrier,
// on as many pallets as it takes.
// ---------------------------------------------------------------------------------------------
const PCL_PREFIX_ = 'PCL-';
const PCL_MAX_PALLETS_ = 50;
const isParcelPalletNumber_ = n => String(n || '').toUpperCase().indexOf(PCL_PREFIX_) === 0;
const parseCombined_ = text => String(text || '').split(/[;\n]+/).map(part => {
  const m = /^\s*(.*?)\s*(?::\s*(\d+))?\s*$/.exec(part);
  return m && m[1] ? { orderNumber: m[1], cartons: m[2] === undefined ? 0 : Number(m[2]) } : null;
}).filter(Boolean);
const formatCombined_ = list => list.map(x => x.orderNumber + ': ' + (Number(x.cartons) || 0)).join('; ');
const listField_ = text => String(text || '').split(/[;,]\s*/).map(x => x.trim()).filter(Boolean);
/** "UPS" → "UPS", "FedEx Ground" → "FEDEX", "Amazon Freight" → "AMAZO": letters and digits of the first word, at most 5. */
const carrierCode_ = c => (String(c || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().split(/\s+/)[0] || 'PARCEL').slice(0, 5);

/**
 * Carriers that leave on the same truck go on one PCL: every UPS service, every USPS service, FedEx Ground (Home Delivery,
 * SmartPost, plain "FedEx"); FedEx Express apart. Freight and all others: only the same name. Same rule in pick-planner.html (carrierGroup).
 */
const carrierGroup_ = c => {
  const t = String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (/freight|\bltl\b|mail innovations/.test(t)) return t;
  if (/\bups\b/.test(t)) return 'ups';
  if (/\busps\b/.test(t)) return 'usps';
  if (!/\bfed ?ex/.test(t)) return t;
  return !/ground|home/.test(t) && /express|overnight|priority|2 ?day|\bfirst\b|international/.test(t) ? 'fedex express' : 'fedex';
};

function parcelPalletView_(o) {
  return { orderNumber: o.orderNumber, carrier: o.carrier, cartons: Number(o.cartons) || 0, pallets: Math.max(1, Number(o.pallets) || 1), status: o.combineStatus || '',
    orders: parseCombined_(o.combinedOrders), createdAt: o.createdAt, createdBy: o.createdBy, updatedAt: o.updatedAt, cancelled: o.status === 'Cancelled' };
}

/** Runs fn(ctx) with the Orders tab under the lock; ctx.save(i) marks a row changed, ctx.add(row) appends one. */
function withOrdersLocked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const index = {};
    rows.forEach((r, i) => { const k = normalizeOrderNumber_(r[0]); if (k) index[k] = i; });
    const changed = {}, added = [];
    const ctx = { rows, col, index, now: new Date(), save: i => { changed[i] = true; }, add: row => { index[normalizeOrderNumber_(row[0])] = rows.length; rows.push(row); added.push(row); } };
    const result = fn(ctx);
    Object.keys(changed).forEach(i => { if (Number(i) < rows.length - added.length) sheet.getRange(Number(i) + 2, 1, 1, ORDER_FIELDS_.length).setValues([rows[Number(i)]]); });
    if (added.length) {
      const start = Math.max(sheet.getLastRow(), 1) + 1;
      formatOrderColumns_(sheet, start, added.length);
      sheet.getRange(start, 1, added.length, ORDER_FIELDS_.length).setValues(added);
    }
    if (Object.keys(changed).length || added.length) SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Puts a pick list on its carrier's open parcel pallet (making one when none is open).
 * input: { orderNumber, carrier, cartons, by, takeOffFloor }. A pick list with two carriers is sent once per carrier.
 * - The pick list is staged on its own already: nothing changes and { onFloor: [...] } comes back; sent again with
 *   takeOffFloor its own pallets leave the board, so the cartons aren't on the floor twice.
 */
function combineParcel_(input) {
  const inp = input || {};
  const ord = currentOrderNumber_(inp.orderNumber);
  const carrier = String(inp.carrier || '').trim().slice(0, 60);
  const by = String(inp.by || '').trim().slice(0, 80);
  const cartons = Math.max(0, Math.floor(Number(inp.cartons) || 0));
  if (!ord) return { ok: false, error: 'Scan a pick list' };
  if (!carrier) return { ok: false, needCarrier: true, error: 'Which carrier?' };
  if (isParcelPalletNumber_(ord)) return { ok: false, error: ord + ' is a parcel pallet — scan the pick lists on it' };
  let floorIds = [];
  const result = withOrdersLocked_(ctx => {
    const { rows, col, index, now } = ctx;
    const mi = index[ord];
    if (mi == null) return { ok: false, error: 'No order ' + ord + ' in Order Intake' };
    const member = rows[mi];
    if (member[col.status] === 'Cancelled') return { ok: false, error: ord + ' is cancelled' };
    const group = carrierGroup_(carrier);
    const sameCarrier = r => carrierGroup_(r[col.carrier]) === group;
    // already on a pallet of this carrier?
    const onPallets = listField_(member[col.combinedInto]);
    const already = onPallets.map(n => index[normalizeOrderNumber_(n)]).filter(i => i != null && rows[i][col.status] !== 'Cancelled' && sameCarrier(rows[i]));
    if (already.length) {
      const on = rows[already.find(i => rows[i][col.combineStatus] === 'open') || already[already.length - 1]];
      return { ok: true, already: true, combinedInto: String(member[col.combinedInto] || ''), pallet: parcelPalletView_(rowToOrder_(on)) };
    } else if (Number(member[col.palletsOnFloor]) > 0 || Number(member[col.palletsShipped]) > 0) {
      const own = ownPalletsOnBoard_(ord);
      if (!own.ok) return own;
      if (own.onFloor.length && !inp.takeOffFloor) return { ok: false, onFloor: own.onFloor, error: ord + ' is already staged on its own' };
      if (!own.onFloor.length && own.shipped.some(c => !c || carrierGroup_(c) === group)) return { ok: false, shipped: true, error: ord + ' already shipped from the staging board' };
      floorIds = own.onFloor.map(p => p.id);
    }
    // the open pallet of this carrier, else a new one: PCL-UPS-1217-02
    let pi = rows.findIndex(r => isParcelPalletNumber_(r[0]) && r[col.combineStatus] === 'open' && r[col.status] !== 'Cancelled' && sameCarrier(r));
    let created = false;
    if (pi < 0) {
      const day = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd').slice(5).replace('-', '');   // MMdd
      const stem = PCL_PREFIX_ + carrierCode_(carrier) + '-' + day + '-';
      let seq = 0;
      rows.forEach(r => { const n = String(r[0] || '').toUpperCase(); if (n.indexOf(stem) === 0) seq = Math.max(seq, Number(n.slice(stem.length)) || 0); });
      const row = ORDER_FIELDS_.map(() => '');
      row[col.orderNumber] = stem + String(seq + 1).padStart(2, '0');
      row[col.customer] = 'Parcel pallet';
      row[col.carrier] = group === 'ups' || group === 'usps' ? group.toUpperCase() : carrier;   // it can hold every UPS service
      row[col.orderType] = 'Parcel pallet';
      row[col.pallets] = 1;
      row[col.cartons] = 0;
      row[col.status] = 'Released';
      row[col.releasedAt] = now;
      row[col.source] = 'Combine parcels';
      row[col.createdAt] = now;
      row[col.updatedAt] = now;
      row[col.createdBy] = by;
      row[col.enteredBy] = by;
      row[col.combineStatus] = 'open';
      row[col.combinedOrders] = '';
      row[col.shipDate] = String(member[col.shipDate] || '');
      ctx.add(row);
      pi = rows.length - 1;
      created = true;
    }
    const pallet = rows[pi];
    const list = parseCombined_(pallet[col.combinedOrders]).filter(x => normalizeOrderNumber_(x.orderNumber) !== ord);
    list.push({ orderNumber: ord, cartons });
    pallet[col.combinedOrders] = formatCombined_(list);
    pallet[col.cartons] = list.reduce((n, x) => n + (Number(x.cartons) || 0), 0);
    // earliest pickup date of the pick lists on it
    const sd = String(member[col.shipDate] || '');
    if (sd && (!pallet[col.shipDate] || sd < String(pallet[col.shipDate]))) pallet[col.shipDate] = sd;
    pallet[col.updatedAt] = now;
    if (!created) ctx.save(pi);
    member[col.combinedInto] = onPallets.concat(String(pallet[col.orderNumber])).join('; ');
    member[col.updatedAt] = now;
    ctx.save(mi);
    return { ok: true, created, combinedInto: member[col.combinedInto], pallet: parcelPalletView_(rowToOrder_(pallet)) };
  });
  if (result.ok && floorIds.length) {
    const off = takePalletsOffBoard_(ord, floorIds, result.pallet.orderNumber, by);
    result.takenOff = off.ok ? off.removed : 0;
    if (!off.ok) result.floorError = off.error || 'not saved';
  }
  return result;
}

/** A pick list's own pallets on the staging board, and the carriers (lower case) of the ones that shipped. */
function ownPalletsOnBoard_(ord) {
  const cur = loadBoardState_();
  if (!cur.ok) return cur;
  const state = cur.stateJson ? JSON.parse(cur.stateJson) : {};
  const colName = {};
  (state.columns || []).forEach(c => { colName[c.id] = c.name; });
  const mine = list => (Array.isArray(list) ? list : []).filter(p => p && normalizeOrderNumber_(p.orderNumber) === ord);
  return { ok: true,
    onFloor: mine(state.pallets).map(p => ({ id: String(p.id), slp: p.slp || '', lane: colName[p.columnId] || '', dock: p.dockNumber || '' })),
    shipped: mine(state.shippedPallets).map(p => String(p.carrier || '').trim().toLowerCase()) };
}

/**
 * Reads the board, lets change(state) edit it and saves it, again if another device saved in between.
 * change returns { ok: false, error } to stop, or { ok: true, events, … } (events go to the Scan Log).
 */
function changeBoard_(change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = loadBoardState_();
    if (!cur.ok) return cur;
    if (!cur.stateJson) return { ok: false, error: 'The staging board is empty' };
    const state = JSON.parse(cur.stateJson);
    if (!Array.isArray(state.pallets)) state.pallets = [];
    const r = change(state);
    if (!r.ok) return r;
    const saved = saveBoardState_(JSON.stringify(state), cur.updatedAt || '');
    if (saved.conflict) continue;
    if (!saved.ok) return saved;
    try { logScanEvents_(r.events || []); } catch (e) { /* the board is already saved */ }
    delete r.events;
    return r;
  }
  return { ok: false, error: 'The board kept changing — try again' };
}

/** Takes a pick list's own pallets off the board: its cartons are on a parcel pallet now. */
function takePalletsOffBoard_(ord, ids, palletNumber, by) {
  return changeBoard_(state => {
    const colName = {};
    (state.columns || []).forEach(c => { colName[c.id] = c.name; });
    const gone = state.pallets.filter(p => p && ids.indexOf(String(p.id)) !== -1 && normalizeOrderNumber_(p.orderNumber) === ord);
    state.pallets = state.pallets.filter(p => gone.indexOf(p) === -1);
    const now = Date.now();
    return { ok: true, removed: gone.length, events: gone.map((p, i) => ({
      id: 'evt-' + now + '-pcl-' + i + '-' + String(p.id).slice(-6), time: now, action: 'COMBINE', slp: p.slp || '', orderNumber: ord,
      fromLane: colName[p.columnId] || '', toLane: palletNumber, doubleStacked: Boolean(p.doubleStacked), carrier: p.carrier || '',
      destination: p.destination || '', dockNumber: p.dockNumber || '', device: 'Pick Planner', user: by })) };
  });
}

// Parcel pallets loaded straight from packing are kept in this location, so they take no staging spot.
// The pages know it by its name; "small parcel" keeps regular orders out of it on a page not refreshed yet.
const LOADING_LANE_ = 'LOADING';
const DEFAULT_DOCKS_ = ['DOCK-01', 'DOCK-02', 'DOCK-03', 'DOCK-04', 'DOCK-05', 'DOCK-06', 'DOCK-07', 'DOCK-08', 'DOCK-09', 'DOCK-10', 'DOCK-11', 'DOCK-12'];

/**
 * Load now: a parcel pallet goes from packing (or from its lane) straight to a dock. An open one is closed first.
 * It is at the dock, not shipped: it ships with the dock when the truck leaves, like every other pallet.
 * All its pallets go: the ones staged already move, the others are added.
 * opts: { by, pallets }
 */
function loadParcelPallet_(palletNumber, dock, opts) {
  const pn = normalizeOrderNumber_(palletNumber);
  const door = String(dock || '').trim().toUpperCase().slice(0, 30);
  const by = String((opts && opts.by) || '').trim().slice(0, 80);
  if (!door) return { ok: false, error: 'Which dock?' };
  const row = readOrderRows_(getOrdersSheet_()).find(r => normalizeOrderNumber_(r[0]) === pn);
  const order = row && isParcelPalletNumber_(pn) ? rowToOrder_(row) : null;
  if (!order) return { ok: false, error: 'No parcel pallet ' + pn };
  if (order.status === 'Cancelled') return { ok: false, error: pn + ' is cancelled' };
  let view = parcelPalletView_(order);
  if (!view.orders.length) return { ok: false, error: pn + ' is empty' };
  const count = opts && opts.pallets != null ? opts.pallets : null;
  if (view.status === 'open' || count != null) {
    const c = closeParcelPallet_(pn, by, count);
    if (!c.ok) return c;
    view = c.pallet;
  }
  const r = changeBoard_(state => {
    const gone = (state.shippedPallets || []).filter(s => s && normalizeOrderNumber_(s.orderNumber) === pn);
    if (!Array.isArray(state.columns)) state.columns = [];
    const now = Date.now();
    let lane = state.columns.find(c => c && String(c.name || '').trim().toUpperCase() === LOADING_LANE_);
    if (!lane) { lane = { id: 'col-loading', name: LOADING_LANE_, capacity: 50, smallParcel: true }; state.columns.push(lane); }
    const mine = state.pallets.filter(p => p && normalizeOrderNumber_(p.orderNumber) === pn);
    const from = {};
    mine.forEach(p => { from[p.id] = (state.columns.find(c => c.id === p.columnId) || {}).name || ''; });
    const labels = mine.concat(gone).map(p => String(p.slp || '').toUpperCase());
    for (let n = 1; mine.length + gone.length < view.pallets; n++) {
      const slp = pn + '-' + String(n).padStart(2, '0');
      if (labels.indexOf(slp) !== -1) continue;
      const p = { id: 'plt-' + now + '-' + n + Math.random().toString(36).slice(2, 6), slp, orderNumber: pn, carrier: view.carrier,
        destination: '', notes: '', doubleStacked: false, createdAt: now, history: [] };
      from[p.id] = 'PACKING';
      mine.push(p);
      state.pallets.push(p);
    }
    if (!mine.length) return { ok: false, error: pn + ' already shipped' };
    mine.forEach(p => {
      p.columnId = lane.id;
      p.dockNumber = door;
      p.history = (Array.isArray(p.history) ? p.history : []).concat({ time: now, text: 'Load now: ' + from[p.id] + ' → ' + door + (by ? ' by ' + by : '') });
    });
    return { ok: true, events: mine.map((p, i) => ({ id: 'evt-' + now + '-load-' + i + '-' + String(p.id).slice(-6), time: now, action: 'DOCK', slp: p.slp || '',
      orderNumber: pn, fromLane: from[p.id], toLane: door, doubleStacked: Boolean(p.doubleStacked), carrier: p.carrier || '', destination: p.destination || '',
      dockNumber: door, device: 'Pick Planner', user: by })) };
  });
  // closed but not on the board: the page shows it as closed, with Load now to try again
  view.dock = r.ok ? door : '';
  view.lane = r.ok ? LOADING_LANE_ : '';
  return r.ok ? { ok: true, pallet: view } : { ok: false, error: r.error, pallet: view };
}

/**
 * Closes a PCL (the packer prints its labels); the next scan for that carrier starts a new one.
 * pallets: how many pallets its pick lists were packed on (one label each). A closed PCL can be sent again to change it.
 */
function closeParcelPallet_(palletNumber, by, pallets) {
  const pn = normalizeOrderNumber_(palletNumber);
  const count = pallets == null || pallets === '' ? null : Number(pallets);
  if (count != null && !(Math.floor(count) === count && count >= 1 && count <= PCL_MAX_PALLETS_)) return { ok: false, error: 'Pallets: 1 to ' + PCL_MAX_PALLETS_ };
  return withOrdersLocked_(ctx => {
    const i = ctx.index[pn];
    if (i == null || !isParcelPalletNumber_(pn)) return { ok: false, error: 'No parcel pallet ' + pn };
    const r = ctx.rows[i];
    if (!parseCombined_(r[ctx.col.combinedOrders]).length) return { ok: false, error: pn + ' is empty' };
    if (count != null) {
      const onBoard = (Number(r[ctx.col.palletsOnFloor]) || 0) + (Number(r[ctx.col.palletsShipped]) || 0);
      if (count < onBoard) return { ok: false, error: pn + ' has ' + onBoard + ' pallets on the staging board already' };
      r[ctx.col.pallets] = count;
    }
    r[ctx.col.combineStatus] = 'closed';
    if (!r[ctx.col.readyAt]) r[ctx.col.readyAt] = ctx.now;   // packing done: the pallets are entered here
    r[ctx.col.updatedAt] = ctx.now;
    if (by) r[ctx.col.enteredBy] = String(by).slice(0, 80);
    ctx.save(i);
    return { ok: true, pallet: parcelPalletView_(rowToOrder_(r)) };
  });
}

/** Takes a pick list off a parcel pallet (undo). An open pallet left empty is cancelled. */
function removeFromParcelPallet_(palletNumber, orderNumber, by) {
  const pn = normalizeOrderNumber_(palletNumber), ord = normalizeOrderNumber_(orderNumber);
  return withOrdersLocked_(ctx => {
    const { rows, col, index, now } = ctx;
    const pi = index[pn];
    if (pi == null || !isParcelPalletNumber_(pn)) return { ok: false, error: 'No parcel pallet ' + pn };
    const pallet = rows[pi];
    const list = parseCombined_(pallet[col.combinedOrders]);
    const left = list.filter(x => normalizeOrderNumber_(x.orderNumber) !== ord);
    if (left.length === list.length) return { ok: false, error: ord + ' is not on ' + pn };
    pallet[col.combinedOrders] = formatCombined_(left);
    pallet[col.cartons] = left.reduce((n, x) => n + (Number(x.cartons) || 0), 0);
    if (!left.length && pallet[col.combineStatus] === 'open') pallet[col.status] = 'Cancelled';
    pallet[col.updatedAt] = now;
    if (by) pallet[col.enteredBy] = String(by).slice(0, 80);
    ctx.save(pi);
    const mi = index[ord];
    if (mi != null) {
      rows[mi][col.combinedInto] = listField_(rows[mi][col.combinedInto]).filter(n => normalizeOrderNumber_(n) !== pn).join('; ');
      rows[mi][col.updatedAt] = now;
      ctx.save(mi);
    }
    return { ok: true, pallet: parcelPalletView_(rowToOrder_(pallet)) };
  });
}

/** Open parcel pallets, and the ones closed in the last 2 days (for reprinting labels) with where they are; the docks to load at. */
function listParcelPallets_() {
  const sheet = getOrdersSheet_();
  const since = Date.now() - 2 * 86400000;
  const pallets = readOrderRows_(sheet).filter(r => isParcelPalletNumber_(r[0])).map(rowToOrder_)
    .filter(o => o.status !== 'Cancelled' && (o.combineStatus === 'open' || (Date.parse(o.updatedAt) || 0) >= since))
    .map(parcelPalletView_);
  let state = {};
  try { const b = loadBoardState_(); state = b.ok && b.stateJson ? JSON.parse(b.stateJson) : {}; } catch (e) { /* the list works without the board */ }
  const progress = boardProgress_(state);
  pallets.forEach(p => {
    const g = progress[normalizeOrderNumber_(p.orderNumber)];
    if (!g) return;
    p.lane = g.lanes.join(', '); p.shipped = !g.staged && g.shipped >= p.pallets;
    p.dock = g.staged && g.atDock === g.staged && g.staged + g.shipped >= p.pallets ? g.docks.join(', ') : '';   // all of it is at a dock
  });
  return { ok: true, pallets, docks: Array.isArray(state.docks) && state.docks.length ? state.docks : DEFAULT_DOCKS_ };
}

function rowToOrder_(row) {
  const o = {};
  ORDER_FIELDS_.forEach((f, i) => {
    const v = row[i];
    if (f.type === 'datetime') o[f.key] = v instanceof Date ? v.toISOString() : (v ? String(v) : '');
    else if (f.type === 'int') o[f.key] = v === '' || v == null ? null : Number(v);
    else o[f.key] = v == null ? '' : String(v);
  });
  return o;
}

/** Turns one incoming value into what is stored, or throws a readable message. */
function cleanOrderValue_(field, value) {
  if (value == null) return '';
  if (field.type === 'int') {
    if (String(value).trim() === '') return '';
    const n = Number(String(value).replace(/,/g, '').trim());
    if (!isFinite(n) || n < 0 || Math.floor(n) !== n) throw new Error(field.header + ' must be a whole number');
    if (n > 100000) throw new Error(field.header + ' looks too large');
    return n;
  }
  if (field.type === 'datetime') {
    if (String(value).trim() === '') return '';
    const d = value instanceof Date ? value : new Date(String(value));
    if (isNaN(d.getTime())) throw new Error(field.header + ' is not a date/time');
    return d;
  }
  return String(value).trim().slice(0, field.max || 500);
}

/**
 * Adds or updates orders by Order #.
 * orders: [{ orderNumber, customer, releasedAt, cartons, pallets, refType, reference, orderType,
 *            carrier, scac, proBol, shipDate, readyDate, destination, notes, enteredBy }]
 * options.mode: 'upsert' (default) adds new orders and updates existing ones;
 *               'insertOnly' skips orders that already exist.
 * Only the fields present on an order are changed, so an import that has no Carrier
 * column leaves carriers already entered alone. New orders default to Released, now.
 */
/** { account (lower case): name } for this warehouse. */
function readPickerNames_() {
  const key = ACTIVE_WH_.pickerNamesProperty;
  if (!key) return {};
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '{}') || {}; } catch (e) { return {}; }
}

/** list: [{ account, name }] — replaces the whole list. Blank rows are dropped; an account appears once. */
function savePickerNames_(list) {
  const key = ACTIVE_WH_.pickerNamesProperty;
  if (!key) return { ok: false, error: 'No picker names for this warehouse' };
  if (!Array.isArray(list)) return { ok: false, error: 'Send a list of { account, name }' };
  if (list.length > 500) return { ok: false, error: 'At most 500 pickers' };
  const out = {};
  for (const row of list) {
    const account = String((row && row.account) || '').trim().slice(0, 80);
    const name = String((row && row.name) || '').trim().slice(0, 80);
    if (!account && !name) continue;
    if (!account || !name) return { ok: false, error: 'Each row needs both the PDA account and the name' + (account ? ' (' + account + ')' : '') };
    const k = account.toLowerCase();
    if (out[k] && out[k] !== name) return { ok: false, error: 'PDA account ' + account + ' is listed twice' };
    out[k] = name;
  }
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(out));
  return { ok: true, names: out };
}

/** The person's name for a PDA account; anything else is returned as it is. */
/** Same person, typed differently: "David L.", "david l", " DAVID  L" and "Dávid L" all give "david l". */
function pickNameKey_(v) {
  return String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Picker names the pick planner knows (its roster), plus merges done there: name key → the name to use. */
function readPickerCanon_() {
  const canon = {};
  try {
    if (!ACTIVE_WH_.pickSheet) return canon;
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.pickSheet);
    if (!sheet) return canon;
    const doc = readPickDoc_(readPickRows_(sheet), 'settings');
    const v = doc && doc.value ? doc.value : {};
    (Array.isArray(v.pickers) ? v.pickers : []).forEach(p => { const k = pickNameKey_(p && p.name); if (k && !canon[k]) canon[k] = String(p.name).replace(/\s+/g, ' ').trim(); });
    const fixes = v.nameFixes && typeof v.nameFixes === 'object' ? v.nameFixes : {};
    Object.keys(fixes).forEach(k => { if (fixes[k]) canon[k] = String(fixes[k]); });
  } catch (e) { /* no planner yet */ }
  return canon;
}

/** A picker typed with a different case, spacing, dots or accents becomes the name the planner uses. */
function canonPickerName_(value, canon) {
  const v = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const k = pickNameKey_(v);
  return (k && canon && canon[k]) || v;
}

function pickerDisplayName_(value, names) {
  const v = String(value == null ? '' : value).trim();
  const n = names && v ? names[v.toLowerCase()] : '';
  return n || v;
}

/** SUB… (LTL) orders without a ship date get one this long after they are imported. */
const SUB_SHIP_AFTER_MS_ = 72 * 3600000;
/** Small parcel orders without a schedule pickup date get one this long after their release date. */
const PARCEL_SHIP_AFTER_MS_ = 36 * 3600000;

/** Small parcel order row: P + digits, SPK… not marked Regular, drop ship, or a UPS / FedEx / USPS / DHL carrier or SCAC. */
function orderRowIsSmallParcel_(row, col) {
  const ord = normalizeOrderNumber_(row[col.orderNumber]);
  if (/^P\d/.test(ord) || (/^SPK/.test(ord) && row[col.shipKind] !== 'Regular')) return true;
  return wmsIsSmallParcel_({ outbound_type: row[col.orderType], carrier_name: row[col.carrier], scac: row[col.scac] });
}

/** Schedule pickup date (warehouse date, YYYY-MM-DD) 36 hours after the row's release date; '' when it has none. */
function parcelPickupDate_(row, col) {
  const rel = row[col.releasedAt];
  const d = rel instanceof Date ? rel : (rel ? new Date(String(rel)) : null);
  if (!d || isNaN(d.getTime())) return '';
  return Utilities.formatDate(new Date(d.getTime() + PARCEL_SHIP_AFTER_MS_), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/** Small parcel + no schedule pickup date → 36 hours after release. Returns true when it set one. */
function fillParcelPickupDate_(row, col) {
  if (String(row[col.shipDate] || '').trim() || !orderRowIsSmallParcel_(row, col)) return false;
  const v = parcelPickupDate_(row, col);
  if (!v) return false;
  row[col.shipDate] = v;
  return true;
}

/**
 * Once per warehouse: open small parcel orders saved before the 36-hour rule, with no schedule pickup date, get one.
 * Cancelled and shipped orders are left alone. Writes only the cells it fills; tried again on the next read when the
 * sheet is busy. After that, new and updated orders get the date when saved, and a date cleared on purpose stays clear.
 */
function backfillParcelPickupDates_(sheet, rows) {
  const props = PropertiesService.getScriptProperties();
  const doneKey = 'PARCEL_PICKUP_BACKFILL_' + ACTIVE_WH_.ordersSheet;
  if (props.getProperty(doneKey)) return 0;
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const open = r => normalizeOrderNumber_(r[col.orderNumber]) && String(r[col.status] || '') !== 'Cancelled' &&
    !String(r[col.shippedDate] || '').trim() && !r[col.wmsShippedAt];
  const todo = rows.map((r, i) => i).filter(i => open(rows[i]) && !String(rows[i][col.shipDate] || '').trim() &&
    orderRowIsSmallParcel_(rows[i], col) && parcelPickupDate_(rows[i], col));
  if (!todo.length) { props.setProperty(doneKey, new Date().toISOString()); return 0; }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 0;
  try {
    const now = new Date();
    todo.forEach(i => {
      if (!fillParcelPickupDate_(rows[i], col)) return;
      rows[i][col.updatedAt] = now;
      sheet.getRange(i + 2, col.shipDate + 1).setNumberFormat('@').setValue(rows[i][col.shipDate]);
      sheet.getRange(i + 2, col.updatedAt + 1).setValue(now);
    });
    SpreadsheetApp.flush();
    props.setProperty(doneKey, new Date().toISOString());
    console.log('Filled the schedule pickup date on ' + todo.length + ' small parcel order(s) in ' + ACTIVE_WH_.ordersSheet);
    return todo.length;
  } finally {
    lock.releaseLock();
  }
}

function upsertOrders_(orders, options, role) {
  const list = Array.isArray(orders) ? orders : [];
  if (list.length === 0) return { ok: true, inserted: 0, updated: 0, skipped: 0, errors: [] };
  if (list.length > ORDERS_MAX_BATCH_) return { ok: false, error: 'Send at most ' + ORDERS_MAX_BATCH_ + ' orders per request' };
  const opts = options || {};
  // Orders pulled from the WMS only ever ADD new orders: existing orders are never changed
  const fromWmsPull = Boolean(opts.wmsPull);
  const mode = fromWmsPull || opts.mode === 'insertOnly' ? 'insertOnly' : 'upsert';
  const source = String(fromWmsPull ? 'WMS pull' : (opts.source || (role === 'api' ? 'WMS API' : 'Manual'))).slice(0, 40);
  // People must say who they are (for the reports); the WMS connection may leave it blank
  const batchUser = String(opts.enteredBy == null ? '' : opts.enteredBy).trim().slice(0, 80);
  if (role !== 'api' && !batchUser && list.some(o => !String((o && o.enteredBy) || '').trim())) {
    return { ok: false, needName: true, error: 'Name is required' };
  }

  const pickerNames = readPickerNames_();
  const pickerCanon = readPickerCanon_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    if (fromWmsPull) backupOrdersSheet_(sheet);
    const rows = readOrderRows_(sheet);
    const index = {};
    rows.forEach((r, i) => { const k = normalizeOrderNumber_(r[0]); if (k) index[k] = i; });
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const byDn = dnToOrder_(rows);

    const now = new Date();
    const added = [];
    const changedRows = {};
    const errors = [];
    let updated = 0, skipped = 0;
    const seenInBatch = {};

    list.forEach((input, n) => {
      const o = input || {};
      let orderNumber = normalizeOrderNumber_(o.orderNumber);
      try {
        if (!orderNumber) throw new Error('Order # is missing');
        // A DN of an order that is here under its SPK: the same order, never a second one
        const spk = index[orderNumber] == null ? byDn[orderNumber] : '';
        if (spk) {
          const dns = listField_(rows[index[spk]][col.dn]);
          if (dns.length > 1) throw new Error('This DN is on ' + spk + ' with ' + (dns.length - 1) + ' other DN(s). Use ' + spk + ' as the Order #');
          orderNumber = spk;
        }
        if (seenInBatch[orderNumber] != null) throw new Error('Order # appears twice in this batch (first at #' + (seenInBatch[orderNumber] + 1) + ')');
        seenInBatch[orderNumber] = n;

        const values = {};
        ORDER_INPUT_KEYS_.forEach(key => {
          if (!Object.prototype.hasOwnProperty.call(o, key) || o[key] === undefined) return;
          values[key] = cleanOrderValue_(ORDER_FIELDS_[col[key]], o[key]);
        });
        if (!values.enteredBy && batchUser) values.enteredBy = batchUser;
        ['dn', 'arn'].forEach(k => { if (values[k]) values[k] = joinNumbers_([values[k]]); });
        if (values.dn === orderNumber) values.dn = '';   // the Order # is the DN itself
        if (values.picker) values.picker = canonPickerName_(pickerDisplayName_(values.picker, pickerNames), pickerCanon);   // PDA account → the person's name, spelled as in the planner
        if (o.status !== undefined && o.status !== '') {
          const st = ORDER_STATUSES_.find(x => x.toLowerCase() === String(o.status).trim().toLowerCase());
          if (!st) throw new Error('Status must be Released or Cancelled');
          values.status = st;
        }

        const existing = index[orderNumber];
        if (existing != null) {
          if (mode === 'insertOnly') { skipped++; return; }
          const row = rows[existing];
          Object.keys(values).forEach(key => { row[col[key]] = values[key]; });
          // Small parcel still without a pickup date (e.g. its carrier was just set): 36 hours after release,
          // unless this update sent the date itself (an empty date sent on purpose stays empty)
          if (!Object.prototype.hasOwnProperty.call(values, 'shipDate')) fillParcelPickupDate_(row, col);
          row[col.updatedAt] = now;
          if (!row[col.source]) row[col.source] = source;
          changedRows[existing] = true;
          updated++;
        } else {
          if (!values.customer) throw new Error('Customer is missing');
          const row = ORDER_FIELDS_.map(() => '');
          Object.keys(values).forEach(key => { row[col[key]] = values[key]; });
          row[col.orderNumber] = orderNumber;
          // LTL orders numbered SUB…: no ship date given → 72 hours after the import (warehouse date)
          if (!String(row[col.shipDate] || '').trim() && (/^SUB/i.test(orderNumber) || /^SUB/i.test(String(values.dn || '')))) {
            row[col.shipDate] = Utilities.formatDate(new Date(now.getTime() + SUB_SHIP_AFTER_MS_), Session.getScriptTimeZone(), 'yyyy-MM-dd');
          }
          if (!row[col.releasedAt]) row[col.releasedAt] = now;
          // An SPK typed or imported with a freight carrier is not small parcel
          if (!row[col.shipKind] && /^SPK/.test(orderNumber) && String(row[col.carrier] || row[col.scac] || '').trim()) {
            row[col.shipKind] = wmsIsSmallParcel_({ outbound_type: row[col.orderType], carrier_name: row[col.carrier], scac: row[col.scac] }) ? 'Small parcel' : 'Regular';
          }
          // Small parcel without a schedule pickup date: 36 hours after the release date
          fillParcelPickupDate_(row, col);
          if (!row[col.status]) row[col.status] = 'Released';
          row[col.source] = source;
          row[col.createdAt] = now;
          row[col.updatedAt] = now;
          row[col.createdBy] = values.enteredBy || '';
          index[orderNumber] = rows.length + added.length;
          added.push(row);
        }
      } catch (err) {
        errors.push({ index: n, orderNumber: orderNumber, error: String(err && err.message || err) });
      }
    });

    // Rewrite changed rows (one write per row) and append new ones in a single write
    Object.keys(changedRows).forEach(i => {
      const r = Number(i);
      sheet.getRange(r + 2, 1, 1, ORDER_FIELDS_.length).setValues([rows[r]]);
    });
    if (added.length) {
      const start = Math.max(sheet.getLastRow(), 1) + 1;
      formatOrderColumns_(sheet, start, added.length);
      sheet.getRange(start, 1, added.length, ORDER_FIELDS_.length).setValues(added);
    }
    SpreadsheetApp.flush();
    if (added.length) {
      // Orders entered after the floor already staged them get their lanes right away
      try {
        const board = loadBoardState_();
        if (board.ok && board.stateJson) syncFloorToOrders_(boardProgress_(JSON.parse(board.stateJson)));
      } catch (err) { /* the orders are saved either way */ }
    }
    return { ok: true, inserted: added.length, updated: updated, skipped: skipped, errors: errors };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Orders, newest release first. options.days: only orders released in the last N days
 * (default 30, 0 = all). options.since: ISO time, only orders updated after it (for the WMS).
 */
function listOrders_(options) {
  try {
    const opts = options || {};
    const days = opts.days == null ? 30 : Number(opts.days) || 0;
    const fromMs = days > 0 ? Date.now() - days * 86400000 : 0;
    const sinceMs = opts.since ? Date.parse(String(opts.since)) : NaN;
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    try { backfillParcelPickupDates_(sheet, rows); } catch (err) { console.log('Pickup date backfill skipped: ' + err); }
    const orders = rows
      .filter(r => normalizeOrderNumber_(r[0]))
      .map(rowToOrder_)
      .filter(o => {
        // Released, or changed, within the window
        if (fromMs && !(Date.parse(o.releasedAt) >= fromMs) && !(Date.parse(o.updatedAt) >= fromMs)) return false;
        if (!isNaN(sinceMs) && !(Date.parse(o.updatedAt) > sinceMs)) return false;
        return true;
      })
      .sort((a, b) => (Date.parse(b.releasedAt) || 0) - (Date.parse(a.releasedAt) || 0));
    return { ok: true, orders: orders.slice(0, 5000), total: orders.length };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Cancel or re-release an order. Rows are never deleted, so the history stays. */
function setOrderStatus_(orderNumber, status, enteredBy) {
  const ord = currentOrderNumber_(orderNumber);
  const st = ORDER_STATUSES_.find(x => x.toLowerCase() === String(status || '').toLowerCase());
  if (!ord) return { ok: false, error: 'Order # is missing' };
  if (!st) return { ok: false, error: 'Status must be Released or Cancelled' };
  if (!String(enteredBy || '').trim()) return { ok: false, needName: true, error: 'Name is required' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const i = rows.findIndex(r => normalizeOrderNumber_(r[0]) === ord);
    if (i === -1) return { ok: false, error: 'Order ' + ord + ' not found' };
    const statusCol = ORDER_FIELDS_.findIndex(f => f.key === 'status');
    const updatedCol = ORDER_FIELDS_.findIndex(f => f.key === 'updatedAt');
    const byCol = ORDER_FIELDS_.findIndex(f => f.key === 'enteredBy');
    const fc = k => ORDER_FIELDS_.findIndex(f => f.key === k);
    if (st === 'Cancelled' && rows[i][statusCol] !== 'Cancelled') {
      rows[i][fc('cancelledAt')] = new Date();
      rows[i][fc('cancelledBy')] = String(enteredBy || '').slice(0, 80);
    } else if (st === 'Released' && rows[i][statusCol] === 'Cancelled') {
      // released again: no longer to put back (a put back already done stays in the note)
      rows[i][fc('cancelledAt')] = '';
      rows[i][fc('cancelledBy')] = '';
      if (rows[i][fc('putBackAt')]) {
        rows[i][fc('putBackNote')] = 'Released again after put back. ' + String(rows[i][fc('putBackNote')] || '');
        rows[i][fc('putBackAt')] = '';
        rows[i][fc('putBackBy')] = '';
      }
    }
    rows[i][statusCol] = st;
    rows[i][updatedCol] = new Date();
    if (enteredBy) rows[i][byCol] = String(enteredBy).slice(0, 80);
    sheet.getRange(i + 2, 1, 1, ORDER_FIELDS_.length).setValues([rows[i]]);
    SpreadsheetApp.flush();
    return { ok: true, order: rowToOrder_(rows[i]) };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * What the floor has done with each order, read from the staging board (read only):
 * { ORDER: { staged, atDock, docks, lanes, shipped, firstStagedAt, lastShippedAt } }
 */
function orderProgress_() {
  try {
    const board = loadBoardState_();
    if (!board.ok) return board;
    let state = {};
    try { state = board.stateJson ? JSON.parse(board.stateJson) : {}; } catch (e) { state = {}; }
    const out = boardProgress_(state);
    // Keep the Orders tab's floor columns current too (skipped if another request is busy)
    const lock = LockService.getScriptLock();
    if (lock.tryLock(3000)) {
      try { syncFloorToOrders_(out); } catch (err) { /* reading progress still works */ } finally { lock.releaseLock(); }
    }
    return { ok: true, progress: out, boardUpdatedAt: board.updatedAt || null };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Per order on a board: { ORDER: { staged, atDock, docks, lanes, shipped, firstStagedAt, lastShippedAt } } */
function boardProgress_(state) {
  const st = state || {};
  const lanes = {};
  (Array.isArray(st.columns) ? st.columns : []).forEach(c => { if (c && c.id) lanes[c.id] = c.name; });
  const out = {};
  const get = ord => (out[ord] = out[ord] || { staged: 0, atDock: 0, docks: [], lanes: [], shipped: 0, firstStagedAt: null, lastShippedAt: null, byCarrier: {} });
  // Per carrier (each pallet keeps its own carrier): staged / at dock / shipped, for pick lists split by carrier
  const byC = (e, carrier) => { const c = String(carrier || '').trim() || '—'; return (e.byCarrier[c] = e.byCarrier[c] || { staged: 0, atDock: 0, shipped: 0, lanes: [] }); };
  (Array.isArray(st.pallets) ? st.pallets : []).forEach(p => {
    const ord = normalizeOrderNumber_(p && p.orderNumber);
    if (!ord) return;
    const e = get(ord);
    e.staged++;
    if (p.dockNumber) { e.atDock++; if (e.docks.indexOf(p.dockNumber) === -1) e.docks.push(p.dockNumber); }
    const lane = lanes[p.columnId];
    if (lane && e.lanes.indexOf(lane) === -1) e.lanes.push(lane);
    const c = byC(e, p.carrier);
    c.staged++;
    if (p.dockNumber) c.atDock++;
    if (lane && c.lanes.indexOf(lane) === -1) c.lanes.push(lane);
    const t = Number(p.createdAt) || 0;
    if (t && (!e.firstStagedAt || t < e.firstStagedAt)) e.firstStagedAt = t;
  });
  (Array.isArray(st.shippedPallets) ? st.shippedPallets : []).forEach(s => {
    const ord = normalizeOrderNumber_(s && s.orderNumber);
    if (!ord) return;
    const e = get(ord);
    e.shipped++;
    byC(e, s.carrier).shipped++;
    const t = Number(s.shippedAt) || 0;
    if (t && (!e.lastShippedAt || t > e.lastShippedAt)) e.lastShippedAt = t;
  });
  Object.keys(out).forEach(k => {
    out[k].lanes.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
    out[k].docks.sort();
  });
  return out;
}

/**
 * Writes where each order is on the floor into the Orders tab (Stage Lanes, Dock, Pallets On Floor,
 * Pallets Shipped, Floor Updated), matching by Order #. Only runs if the warehouse has an Orders tab,
 * and only writes when something changed. Once an order has fully shipped its last lanes are kept.
 */
function syncFloorToOrders_(progress) {
  if (!ACTIVE_WH_.ordersSheet) return 0;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.ordersSheet);
  if (!sheet || sheet.getLastRow() < 2) return 0;
  getOrdersSheet_(); // adds the floor headers to an older tab
  const rows = readOrderRows_(sheet);
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const first = col.stageLanes, width = col.floorUpdatedAt - col.stageLanes + 1;
  const now = new Date();
  let changed = 0;
  const block = rows.map(r => {
    const cur = r.slice(first, first + width);
    const ord = normalizeOrderNumber_(r[0]);
    const p = ord ? progress[ord] : null;
    if (!p) {
      // Not on the board (any more): clear live counts, keep the last lanes for history
      const next = [cur[0], '', cur[2] === '' ? '' : 0, cur[3], cur[4]];
      if (String(cur[1]) !== '' || (cur[2] !== '' && Number(cur[2]) !== 0)) { next[4] = now; changed++; return next; }
      return cur;
    }
    const lanes = p.lanes.length ? p.lanes.join(', ') : String(cur[0] || '');
    const dock = p.docks.map(d => String(d).replace(/^DOCK-?0*(?=\d)/i, 'D')).join(', ');
    const next = [lanes, dock, p.staged, p.shipped, cur[4]];
    const same = String(cur[0]) === lanes && String(cur[1]) === dock && Number(cur[2]) === p.staged && cur[2] !== ''
      && Number(cur[3]) === p.shipped && cur[3] !== '';
    if (same) return cur;
    next[4] = now;
    changed++;
    return next;
  });
  // Shipped Date: the board is the record for orders shipped over it (local day of the last pallet shipped)
  const shippedCol = col.shippedDate;
  let shippedChanged = 0;
  // A pick list packed on parcel pallets (Combined Into) shipped when every one of its pallets shipped
  const palletDay = {};
  rows.forEach(r => {
    const ord = normalizeOrderNumber_(r[0]);
    if (!isParcelPalletNumber_(ord) || r[col.status] === 'Cancelled') return;
    // …and a PCL of several pallets shipped when none is left: not on the floor, and none still to stage
    const g = progress[ord];
    if (g && g.shipped > 0 && (g.staged > 0 || g.shipped < (Number(r[col.pallets]) || 1))) { palletDay[ord] = ''; return; }
    palletDay[ord] = boardShippedDay_(g) || String(r[shippedCol] || '');
  });
  const memberDay = r => {
    const ps = listField_(r[col.combinedInto]).map(normalizeOrderNumber_).filter(n => Object.prototype.hasOwnProperty.call(palletDay, n));
    if (!ps.length || ps.some(n => !palletDay[n])) return '';
    return ps.map(n => palletDay[n]).sort().pop();
  };
  const shippedBlock = rows.map(r => {
    const ord = normalizeOrderNumber_(r[0]);
    const p = ord ? progress[ord] : null;
    // Some of it still on the floor, or packed on more pallets than shipped so far: part shipped, no Shipped Date yet
    if (p && p.shipped > 0 && (p.staged > 0 || p.shipped < (Number(r[col.palletsFinal]) || Number(r[col.palletsPacked]) || 0))) return [r[shippedCol]];
    const day = boardShippedDay_(p) || memberDay(r);
    const cur = String(r[shippedCol] || '');
    if (!day || cur === day) return [r[shippedCol]];
    shippedChanged++;
    return [day];
  });
  if (changed) sheet.getRange(2, first + 1, block.length, width).setValues(block);
  if (shippedChanged) sheet.getRange(2, shippedCol + 1, shippedBlock.length, 1).setNumberFormat('@').setValues(shippedBlock);
  if (changed || shippedChanged) SpreadsheetApp.flush();
  return changed + shippedChanged;
}

/** Staging page, "That's all": the order has this many pallets in all, whatever CS or packing entered. */
function setFinalPallets_(orderNumber, count) {
  const ord = currentOrderNumber_(orderNumber), n = Number(count);
  if (!ord) return { ok: false, error: 'Order # is missing' };
  if (!(Math.floor(n) === n && n >= 1 && n <= 999)) return { ok: false, error: 'Pallets: 1 to 999' };
  if (isParcelPalletNumber_(ord)) return { ok: false, error: 'Change the pallets of a PCL in the Pick Planner' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const i = readOrderRows_(sheet).findIndex(r => normalizeOrderNumber_(r[0]) === ord);
    if (i === -1) return { ok: false, error: 'Order ' + ord + ' not found' };
    sheet.getRange(i + 2, ORDER_FIELDS_.findIndex(f => f.key === 'palletsFinal') + 1).setNumberFormat('0').setValue(n);
    SpreadsheetApp.flush();
    // All of them shipped already: the Shipped Date can be written now
    const board = loadBoardState_();
    if (board.ok && board.stateJson) syncFloorToOrders_(boardProgress_(JSON.parse(board.stateJson)));
    return { ok: true, orderNumber: ord, palletsFinal: n };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/** { ORDER: true } for orders with pallets still on the floor or packed on more pallets than shipped so far, and not closed by a Shipped Date or the WMS. */
function partShippedOrders_(state) {
  const out = {};
  const sheet = ACTIVE_WH_.ordersSheet && SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.ordersSheet);
  if (!sheet) return out;
  const progress = boardProgress_(state);
  readOrderRows_(sheet).map(rowToOrder_).forEach(o => {
    const p = progress[normalizeOrderNumber_(o.orderNumber)];
    if (p && p.shipped > 0 && (p.staged > 0 || p.shipped < (o.palletsFinal || o.palletsPacked || 0)) && o.status !== 'Cancelled' && !o.shippedDate && !o.wmsShippedAt) out[normalizeOrderNumber_(o.orderNumber)] = true;
  });
  return out;
}

/** YYYY-MM-DD (warehouse time) of the last pallet shipped on the board, or '' when none shipped. */
function boardShippedDay_(p) {
  if (!p || !(p.shipped > 0) || !p.lastShippedAt) return '';
  return Utilities.formatDate(new Date(Number(p.lastShippedAt)), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/** For the portal's API page: is a WMS key / CS code set? (Never returns the values.) */
function intakeStatus_(role) {
  const props = PropertiesService.getScriptProperties();
  const has = p => Boolean(p && props.getProperty(p));
  return {
    ok: true,
    role: role,
    csCodeProperty: ACTIVE_WH_.csCodeProperty || null,
    csCodeSet: has(ACTIVE_WH_.csCodeProperty),
    apiKeyProperty: ACTIVE_WH_.apiKeyProperty || null,
    apiKeySet: has(ACTIVE_WH_.apiKeyProperty)
  };
}


// =====================================================================================
// Import templates: saved column matchings for the portal's import, shared by everyone
// Tab "Import Templates": Name | Template (JSON) | Updated | Updated By
// =====================================================================================
const TEMPLATE_HEADERS_ = ['Name', 'Template', 'Updated', 'Updated By'];
const TEMPLATE_MAX_CHARS_ = 30000;

function getTemplatesSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.templatesSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.templatesSheet);
    sheet.getRange(1, 1, 1, TEMPLATE_HEADERS_.length).setValues([TEMPLATE_HEADERS_]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readTemplateRows_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, TEMPLATE_HEADERS_.length).getValues();
}

function cleanTemplateName_(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 60);
}

function listImportTemplates_() {
  try {
    const templates = [];
    readTemplateRows_(getTemplatesSheet_()).forEach(r => {
      const name = cleanTemplateName_(r[0]);
      if (!name) return;
      let template = null;
      try { template = JSON.parse(String(r[1] || '{}')); } catch (e) { template = null; }
      if (!template) return;
      templates.push({
        name: name,
        template: template,
        updatedAt: r[2] instanceof Date ? r[2].toISOString() : String(r[2] || ''),
        updatedBy: String(r[3] || '')
      });
    });
    templates.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return { ok: true, templates: templates };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Adds a template, or replaces the one with the same name (case-insensitive). */
function saveImportTemplate_(name, template, updatedBy) {
  const clean = cleanTemplateName_(name);
  if (!clean) return { ok: false, error: 'Give the template a name' };
  let json = '';
  try { json = JSON.stringify(template || {}); } catch (e) { return { ok: false, error: 'Template is not valid' }; }
  if (json.length > TEMPLATE_MAX_CHARS_) return { ok: false, error: 'Template is too large' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getTemplatesSheet_();
    const rows = readTemplateRows_(sheet);
    const i = rows.findIndex(r => cleanTemplateName_(r[0]).toLowerCase() === clean.toLowerCase());
    const row = [clean, json, new Date(), String(updatedBy || '').slice(0, 80)];
    if (i === -1) {
      const start = Math.max(sheet.getLastRow(), 1) + 1;
      sheet.getRange(start, 1, 1, 2).setNumberFormat('@');
      sheet.getRange(start, 1, 1, TEMPLATE_HEADERS_.length).setValues([row]);
    } else {
      sheet.getRange(i + 2, 1, 1, TEMPLATE_HEADERS_.length).setValues([row]);
    }
    SpreadsheetApp.flush();
    return { ok: true, name: clean, replaced: i !== -1 };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/** Removes a template (the row is cleared and the rows below move up). */
function deleteImportTemplate_(name) {
  const clean = cleanTemplateName_(name);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getTemplatesSheet_();
    const rows = readTemplateRows_(sheet);
    const keep = rows.filter(r => cleanTemplateName_(r[0]).toLowerCase() !== clean.toLowerCase() && cleanTemplateName_(r[0]));
    if (keep.length === rows.filter(r => cleanTemplateName_(r[0])).length) return { ok: false, error: 'Template "' + clean + '" not found' };
    if (rows.length) sheet.getRange(2, 1, rows.length, TEMPLATE_HEADERS_.length).clearContent();
    if (keep.length) sheet.getRange(2, 1, keep.length, TEMPLATE_HEADERS_.length).setValues(keep);
    SpreadsheetApp.flush();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}


// =====================================================================================
// Reports: intake orders + the Scan Log (every scan / move / dock / ship) + the live board
// =====================================================================================
const REPORT_MAX_LOG_ROWS_ = 60000;

/**
 * options: { from, to } ISO times (the page sends its own local day boundaries).
 * Returns per-order floor history from the Scan Log, activity counts inside the range,
 * the intake orders that matter for the range, and floor orders that are not in intake.
 */
function reportData_(options) {
  try {
    const opts = options || {};
    const fromMs = Date.parse(String(opts.from || '')) || 0;
    const toMs = Date.parse(String(opts.to || '')) || Date.now();
    if (toMs <= fromMs) return { ok: false, error: 'The end of the range must be after the start' };

    // --- Scan Log → per order
    const floor = {};
    const activity = { SCAN: 0, MOVE: 0, CONSOLIDATE: 0, DOCK: 0, SHIP: 0, REMOVE: 0 };
    const hourly = {};
    const get = ord => (floor[ord] = floor[ord] || {
      firstScanAt: null, lastScanAt: null, firstDockAt: null, firstShipAt: null, lastShipAt: null,
      scanned: {}, shipped: {}, removed: {}, lanes: {}, docks: {},
      scannedInRange: 0, shippedInRange: 0, carrier: ''
    });
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const logSheet = ss.getSheetByName(ACTIVE_WH_.scanLogSheet);
    const byDn = ss.getSheetByName(ACTIVE_WH_.ordersSheet) ? dnToOrder_() : {};   // logged under the DN before the order went by its SPK
    if (logSheet && logSheet.getLastRow() > 1) {
      const last = logSheet.getLastRow();
      const start = Math.max(2, last - REPORT_MAX_LOG_ROWS_ + 1);
      const rows = logSheet.getRange(start, 1, last - start + 1, SCAN_LOG_HEADERS.length).getValues();
      rows.forEach(r => {
        const t = r[0] instanceof Date ? r[0].getTime() : Date.parse(String(r[0] || ''));
        const action = String(r[1] || '').toUpperCase();
        const slp = String(r[2] || '');
        const logged = normalizeOrderNumber_(r[3]), ord = byDn[logged] || logged;
        if (!t || !ord) return;
        const e = get(ord);
        const inRange = t >= fromMs && t < toMs;
        if (inRange && activity[action] != null) {
          activity[action]++;
          const h = new Date(t).getHours();
          hourly[h] = hourly[h] || { SCAN: 0, SHIP: 0 };
          if (action === 'SCAN' || action === 'SHIP') hourly[h][action]++;
        }
        if (r[7] && !e.carrier) e.carrier = String(r[7]);
        if (action === 'SCAN') {
          e.scanned[slp] = true;
          if (!e.firstScanAt || t < e.firstScanAt) e.firstScanAt = t;
          if (!e.lastScanAt || t > e.lastScanAt) e.lastScanAt = t;
          if (r[5]) e.lanes[String(r[5])] = true;
          if (inRange) e.scannedInRange++;
        } else if (action === 'MOVE' || action === 'CONSOLIDATE') {
          if (r[5]) e.lanes[String(r[5])] = true;
        } else if (action === 'DOCK') {
          if (!e.firstDockAt || t < e.firstDockAt) e.firstDockAt = t;
          if (r[5]) e.docks[String(r[5])] = true;
        } else if (action === 'SHIP') {
          e.shipped[slp] = true;
          if (!e.firstShipAt || t < e.firstShipAt) e.firstShipAt = t;
          if (!e.lastShipAt || t > e.lastShipAt) e.lastShipAt = t;
          if (r[9]) e.docks[String(r[9])] = true;
          if (inRange) e.shippedInRange++;
        } else if (action === 'REMOVE') {
          e.removed[slp] = true;
        }
      });
    }
    const floorOut = {};
    Object.keys(floor).forEach(ord => {
      const e = floor[ord];
      floorOut[ord] = {
        firstScanAt: e.firstScanAt, lastScanAt: e.lastScanAt, firstDockAt: e.firstDockAt,
        firstShipAt: e.firstShipAt, lastShipAt: e.lastShipAt,
        scanned: Object.keys(e.scanned).length, shipped: Object.keys(e.shipped).length, removed: Object.keys(e.removed).length,
        lanes: Object.keys(e.lanes).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
        docks: Object.keys(e.docks).sort(),
        scannedInRange: e.scannedInRange, shippedInRange: e.shippedInRange, carrier: e.carrier
      };
    });

    // --- Live board
    let progress = {};
    const board = loadBoardState_();
    if (board.ok && board.stateJson) {
      try { progress = boardProgress_(JSON.parse(board.stateJson)); } catch (e) { progress = {}; }
    }

    // --- Intake orders that matter: released before the range ends, and either released in the range,
    //     active in the range, or still open at its end
    const orders = [];
    const known = {};
    const ordersSheet = ss.getSheetByName(ACTIVE_WH_.ordersSheet);
    if (ordersSheet) {
      readOrderRows_(ordersSheet).filter(r => normalizeOrderNumber_(r[0])).map(rowToOrder_).forEach(o => {
        const ord = normalizeOrderNumber_(o.orderNumber);
        known[ord] = true;
        const rel = Date.parse(o.releasedAt) || 0;
        const f = floorOut[ord];
        const p = progress[ord];
        const activeInRange = f && (f.scannedInRange || f.shippedInRange);
        const open = o.status !== 'Cancelled' && (!f || !f.lastShipAt || (p && p.staged > 0)) && rel < toMs;
        if ((rel >= fromMs && rel < toMs) || activeInRange || open) orders.push(o);
      });
    }
    const floorOnly = Object.keys(Object.assign({}, floorOut, progress)).filter(ord => !known[ord]).map(ord => {
      const f = floorOut[ord] || {};
      const p = progress[ord] || {};
      return {
        orderNumber: ord, onFloor: p.staged || 0, lanes: (p.lanes && p.lanes.length ? p.lanes : f.lanes) || [],
        scannedInRange: f.scannedInRange || 0, shippedInRange: f.shippedInRange || 0, lastActivityAt: f.lastShipAt || f.lastScanAt || p.firstStagedAt || null
      };
    }).filter(x => x.onFloor || x.scannedInRange || x.shippedInRange);

    // Send only what the report needs
    const wanted = {};
    orders.forEach(o => { wanted[normalizeOrderNumber_(o.orderNumber)] = true; });
    floorOnly.forEach(x => { wanted[x.orderNumber] = true; });
    const pick = src => { const out = {}; Object.keys(src).forEach(k => { if (wanted[k]) out[k] = src[k]; }); return out; };

    return { ok: true, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), generatedAt: new Date().toISOString(),
      orders: orders, floor: pick(floorOut), progress: pick(progress), activity: activity, hourly: hourly, floorOnly: floorOnly };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}


// =====================================================================================
// WMS pull connector: Apps Script fetches orders from the WMS API (the browser can't, and
// this keeps the key off the page). Settings are kept in Script Properties; the key /
// password is write-only (never sent back). Pulled orders go through the portal's import
// matching and are imported "add new only": orders already in Order Intake are never changed.
// =====================================================================================
const WMS_PULL_MAX_RECORDS_ = 20000;   // most orders one pull returns (Page size × Max pages is the usual limit)
const WMS_PULL_MAX_PAGES_ = 100;
const WMS_PULL_BATCH_ = 5;   // order pages asked for at the same time
const WMS_PULL_KEEP_BACKUPS_ = 3;
const WMS_PULL_FIELDS_ = ['name', 'url', 'method', 'body', 'auth', 'headerName', 'username', 'queryName', 'tokenUrl', 'clientId', 'scope',
  'extraHeaders', 'listPath', 'paging', 'pageParam', 'sizeParam', 'pageSize', 'firstPage', 'maxPages', 'lookbackDays', 'skipField', 'skipValues',
  // Picker from pick tasks (same sign-in): task list address + body, and the fields that link them
  'loginUrl', 'loginBody', 'tokenPath',
  'taskUrl', 'taskBody', 'taskPageSize', 'taskType', 'taskGroupField', 'groupField', 'pickerField', 'pickerIdField', 'orderKeyField', 'whNo'];

function wmsPullProps_() {
  const props = PropertiesService.getScriptProperties();
  const prefix = ACTIVE_WH_.wmsPullPrefix || 'WMS_PULL';
  return { props: props, config: prefix + '_CONFIG', secret: prefix + '_SECRET', last: prefix + '_LAST', token: prefix + '_TOKEN' };
}

function readWmsPullConfig_() {
  const p = wmsPullProps_();
  let cfg = {};
  try { cfg = JSON.parse(p.props.getProperty(p.config) || '{}') || {}; } catch (e) { cfg = {}; }
  return cfg;
}

function wmsPullGetConfig_() {
  const p = wmsPullProps_();
  const config = readWmsPullConfig_();
  if (config.auth === 'login' && config.username) {
    // Saved by an older version: a WMS login username isn't kept on the server any more
    delete config.username;
    p.props.setProperty(p.config, JSON.stringify(config));
  }
  try {
    const s = JSON.parse(p.props.getProperty(p.token) || 'null');
    if (s && s.user) { delete s.user; p.props.setProperty(p.token, JSON.stringify(s)); }
  } catch (e) { /* no sign-in */ }
  return {
    ok: true,
    config: config,
    hasSecret: Boolean(p.props.getProperty(p.secret)),
    lastPullAt: p.props.getProperty(p.last) || '',
    login: (s => (s ? { at: s.at, expires: s.expires } : null))(wmsLoginSession_())
  };
}

/** Saves the settings. secret: a new key / password (blank = keep the saved one); options.clearSecret removes it. */
function wmsPullSaveConfig_(config, secret, options) {
  const c = config || {};
  const clean = {};
  WMS_PULL_FIELDS_.forEach(k => { if (c[k] != null && c[k] !== '') clean[k] = String(c[k]).slice(0, k === 'body' || k === 'extraHeaders' ? 4000 : 500); });
  if (clean.url && !/^https:\/\//i.test(clean.url)) return { ok: false, error: 'The API address must start with https://' };
  if (clean.tokenUrl && !/^https:\/\//i.test(clean.tokenUrl)) return { ok: false, error: 'The token address must start with https://' };
  if (clean.loginUrl && !/^https:\/\//i.test(clean.loginUrl)) return { ok: false, error: 'The WMS login address must start with https://' };
  if (clean.auth === 'login') delete clean.username;   // WMS login: the username stays on the user's PC, never on the server
  const p = wmsPullProps_();
  const before = readWmsPullConfig_();
  p.props.setProperty(p.config, JSON.stringify(clean));
  const sec = secret == null || clean.auth === 'login' ? '' : String(secret);   // WMS login: the password is never stored
  if (options && options.clearSecret) p.props.deleteProperty(p.secret);
  else if (sec.trim()) p.props.setProperty(p.secret, sec.trim());
  // Keep a WMS sign-in while it signs in at the same address; anything else drops the saved token
  const keepLogin = clean.auth === 'login' && before.auth === 'login' && clean.loginUrl === before.loginUrl;
  if (!keepLogin) { try { p.props.deleteProperty(p.token); } catch (e) { /* no cached token */ } }
  return wmsPullGetConfig_();
}

/** {{from}} {{to}} (yyyy-MM-dd), {{fromIso}} {{toIso}} {{now}} in the URL / body: from = lookbackDays ago. */
function wmsPullFill_(text, cfg) {
  const days = Math.max(0, Math.min(365, Number(cfg.lookbackDays) || 7));
  const now = new Date();
  const from = new Date(now.getTime() - days * 86400000);
  const ymd = d => d.toISOString().slice(0, 10);
  return String(text || '')
    .replace(/\{\{from\}\}/g, ymd(from)).replace(/\{\{to\}\}/g, ymd(now))
    .replace(/\{\{fromIso\}\}/g, from.toISOString()).replace(/\{\{toIso\}\}/g, now.toISOString())
    .replace(/\{\{now\}\}/g, now.toISOString());
}

function wmsPullHeaders_(cfg, secret) {
  const headers = { Accept: 'application/json' };
  String(cfg.extraHeaders || '').split(/\r?\n/).forEach(line => {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  });
  const auth = cfg.auth || 'none';
  if (auth === 'header') headers[cfg.headerName || 'X-API-Key'] = secret;
  else if (auth === 'bearer') headers.Authorization = 'Bearer ' + secret;
  else if (auth === 'basic') headers.Authorization = 'Basic ' + Utilities.base64Encode(String(cfg.username || '') + ':' + secret);
  else if (auth === 'oauth2') headers.Authorization = 'Bearer ' + wmsPullOAuthToken_(cfg, secret);
  else if (auth === 'login') {
    const sess = wmsLoginSession_();
    if (!sess) throw new Error('Sign in to the WMS first (API Connector → Sign in to WMS)');
    headers.Authorization = 'Bearer ' + sess.token;
  }
  return headers;
}

/**
 * WMS login API (POST {BASE}/api/login {username, password, client}): exchanges the user's WMS username + password
 * for a Bearer token. The password is passed straight to the WMS and never stored or logged; only the token is
 * kept (Script Properties, server side — never sent to the browser). A 401 later = token expired → sign in again.
 * Failed sign-ins are limited (5 per 15 minutes) so a wrong password can't lock the WMS account.
 */
const WMS_LOGIN_MAX_FAILS_ = 5;
const WMS_LOGIN_FAIL_WINDOW_MS_ = 15 * 60000;

function wmsLogin_(username, password) {
  const cfg = readWmsPullConfig_();
  const p = wmsPullProps_();
  const user = String(username || '').trim();
  const pw = password == null ? '' : String(password);
  if (!cfg.loginUrl) return { ok: false, error: 'Enter and save the WMS login address first' };
  if (!user || !pw) return { ok: false, error: 'Enter the WMS username and password' };
  const failKey = p.config.replace('_CONFIG', '_LOGIN_FAILS');
  let fails = { n: 0, since: Date.now() };
  try { fails = JSON.parse(p.props.getProperty(failKey) || 'null') || fails; } catch (e) { /* new window */ }
  if (Date.now() - fails.since > WMS_LOGIN_FAIL_WINDOW_MS_) fails = { n: 0, since: Date.now() };
  if (fails.n >= WMS_LOGIN_MAX_FAILS_) {
    return { ok: false, error: 'Too many failed WMS sign-ins — wait ' + Math.ceil((fails.since + WMS_LOGIN_FAIL_WINDOW_MS_ - Date.now()) / 60000) + ' minute(s) so the WMS account is not locked' };
  }
  const fail = err => {
    fails.n++;
    p.props.setProperty(failKey, JSON.stringify(fails));
    return { ok: false, error: err };
  };
  const jsonText = v => JSON.stringify(String(v)).slice(1, -1);   // safe inside a JSON string
  const body = String(cfg.loginBody || '{"username":"{{username}}","password":"{{password}}","client":"web_client"}')
    .replace(/\{\{username\}\}/g, jsonText(user)).replace(/\{\{password\}\}/g, jsonText(pw));
  let resp;
  try {
    resp = UrlFetchApp.fetch(cfg.loginUrl, { method: 'post', contentType: 'application/json', payload: body,
      headers: { Accept: 'application/json' }, muteHttpExceptions: true, followRedirects: true });
  } catch (e) {
    return { ok: false, error: 'Cannot reach the WMS login: ' + String(e && e.message || e).slice(0, 160) };
  }
  const code = resp.getResponseCode();
  let data = null;
  try { data = JSON.parse(resp.getContentText()); } catch (e) { data = null; }
  // The WMS's own message, if any (message → msg → errorMessage)
  const msg = data && typeof data === 'object' ? (data.message || data.msg || data.errorMessage || '') : '';
  const said = msg ? ': ' + String(msg).slice(0, 160) : '';
  if ([400, 401, 403, 422].indexOf(code) !== -1 || (code < 300 && data && data.success === false)) {
    return fail('The WMS sign-in failed' + (code >= 400 ? ' (HTTP ' + code + ')' : '') + said + '. Check the username and password.');
  }
  if (code >= 500) return { ok: false, error: 'The WMS server had an error at sign-in (HTTP ' + code + ')' + said };
  if (code >= 400) return { ok: false, error: 'The WMS sign-in answered HTTP ' + code + said };
  if (data == null) return { ok: false, error: 'The WMS sign-in did not answer with JSON' };
  const token = wmsFindToken_(data, cfg.tokenPath);
  if (!token) {
    // Field names only — never their values
    const names = [];
    const walk = (o, pre, d) => { if (!o || typeof o !== 'object' || d > 3) return; Object.keys(o).forEach(k => { names.push(pre + k); walk(o[k], pre + k + '.', d + 1); }); };
    walk(data, '', 0);
    return { ok: false, error: 'Signed in, but no token was found. The answer has these fields: ' + names.slice(0, 40).join(', ') + ' — enter which one holds the token in "Where the token is".' };
  }
  const ttl = Number(wmsFindKey_(data, ['expires_in', 'expiresIn'])) || 0;
  // Only the token is kept on the server (it calls the WMS); the username and password are not
  p.props.setProperty(p.token, JSON.stringify({ token: token, at: Date.now(), expires: ttl ? Date.now() + ttl * 1000 : 0 }));
  p.props.deleteProperty(failKey);
  return wmsPullGetConfig_();
}

function wmsSignOut_() {
  const p = wmsPullProps_();
  p.props.deleteProperty(p.token);
  return wmsPullGetConfig_();
}

/** The saved WMS sign-in, or null (none / expired). */
function wmsLoginSession_() {
  const p = wmsPullProps_();
  try {
    const s = JSON.parse(p.props.getProperty(p.token) || 'null');
    if (s && s.token && s.at && (!s.expires || s.expires > Date.now() + 30000)) return s;
  } catch (e) { /* none */ }
  return null;
}

function wmsFindKey_(o, names, depth) {
  if (!o || typeof o !== 'object' || (depth || 0) > 4) return null;
  for (const n of names) if (o[n] != null && typeof o[n] !== 'object') return o[n];
  for (const k of Object.keys(o)) { const f = wmsFindKey_(o[k], names, (depth || 0) + 1); if (f != null) return f; }
  return null;
}

/**
 * The token in the login answer: tokenPath if given, else the first non-empty string at the paths the
 * WMS login spec lists (in its order), else "data" itself when it is a long string. A leading "Bearer " is removed.
 */
const WMS_TOKEN_PATHS_ = ['token', 'access_token', 'accessToken', 'jwt', 'id_token', 'data.token', 'data.access_token',
  'data.accessToken', 'data.jwt', 'result.token', 'result.access_token', 'result.accessToken', 'data.user.token'];
function wmsFindToken_(data, tokenPath) {
  const at = path => {
    let node = data;
    String(path).split('.').filter(Boolean).forEach(k => { node = node == null || typeof node !== 'object' ? null : node[k]; });
    return typeof node === 'string' && node.trim() ? node.trim() : null;
  };
  let t = tokenPath ? at(tokenPath) : null;
  if (!t && !tokenPath) {
    for (const path of WMS_TOKEN_PATHS_) { t = at(path); if (t) break; }
    if (!t && data && typeof data.data === 'string' && data.data.length >= 20) t = data.data.trim();
  }
  return t ? t.replace(/^Bearer\s+/i, '') : null;
}

/** OAuth2 client credentials: client id + secret → access token (kept until it expires). */
function wmsPullOAuthToken_(cfg, secret) {
  const p = wmsPullProps_();
  try {
    const saved = JSON.parse(p.props.getProperty(p.token) || 'null');
    if (saved && saved.token && saved.expires > Date.now() + 60000) return saved.token;
  } catch (e) { /* fetch a new one */ }
  if (!cfg.tokenUrl) throw new Error('Enter the token address for OAuth2');
  const resp = UrlFetchApp.fetch(cfg.tokenUrl, {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: 'grant_type=client_credentials' + (cfg.scope ? '&scope=' + encodeURIComponent(cfg.scope) : ''),
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(String(cfg.clientId || '') + ':' + secret), Accept: 'application/json' },
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code >= 400) throw new Error('The token request was refused (HTTP ' + code + '). Check the client ID and secret.');
  let data;
  try { data = JSON.parse(resp.getContentText()); } catch (e) { throw new Error('The token address did not answer with JSON'); }
  const token = data.access_token || data.accessToken || data.token;
  if (!token) throw new Error('No access token in the token answer');
  p.props.setProperty(p.token, JSON.stringify({ token: token, expires: Date.now() + (Number(data.expires_in) || 3000) * 1000 }));
  return token;
}

/** The array of orders inside the answer: listPath ("data.orders"), or the answer itself, or its first list. */
function wmsPullList_(data, listPath) {
  let node = data;
  if (listPath) {
    String(listPath).split('.').filter(Boolean).forEach(k => { node = node == null ? null : node[k]; });
    if (!Array.isArray(node)) throw new Error('Nothing is a list at "' + listPath + '" in the WMS answer');
    return node;
  }
  if (Array.isArray(node)) return node;
  const find = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 2) return null;
    for (const k of Object.keys(o)) if (Array.isArray(o[k]) && o[k].some(x => x && typeof x === 'object')) return o[k];
    for (const k of Object.keys(o)) { const f = find(o[k], depth + 1); if (f) return f; }
    return null;
  };
  const found = find(node, 0);
  if (!found) throw new Error('No list of orders found in the WMS answer — enter where the orders are (e.g. data.orders)');
  return found;
}

/** One WMS record → flat columns: "shipTo.city", "lines[].qty (total)", "lines[0].sku"; lists of values are joined. */
function wmsPullFlatten_(rec) {
  const out = {};
  const put = (k, v) => { if (Object.keys(out).length < 300) out[k] = v; };
  const walk = (v, key, depth) => {
    if (v == null) { if (key) put(key, ''); return; }
    if (Array.isArray(v)) {
      if (!v.some(x => x && typeof x === 'object')) { put(key, v.join(', ')); return; }
      put(key + '[] (count)', v.length);
      const objs = v.filter(x => x && typeof x === 'object' && !Array.isArray(x));
      const keys = {};
      objs.forEach(o => Object.keys(o).forEach(k => { keys[k] = true; }));
      Object.keys(keys).forEach(k => {
        const nums = objs.map(o => o[k]).filter(x => typeof x === 'number' || (typeof x === 'string' && x.trim() !== '' && !isNaN(Number(x))));
        if (nums.length) put(key + '[].' + k + ' (total)', nums.reduce((a, b) => a + Number(b), 0));
        if (depth < 3 && objs[0] && objs[0][k] != null && typeof objs[0][k] !== 'object') put(key + '[0].' + k, objs[0][k]);
      });
      return;
    }
    if (typeof v === 'object') {
      if (depth >= 3) { put(key, JSON.stringify(v).slice(0, 200)); return; }
      Object.keys(v).forEach(k => walk(v[k], key ? key + '.' + k : k, depth + 1));
      return;
    }
    put(key, v);
  };
  walk(rec, '', 0);
  return out;
}

function wmsPullRequest_(url, cfg, secret, bodyText) {
  return wmsPullRequestAll_([wmsPullBuild_(url, cfg, secret, bodyText)], cfg)[0];
}

/** One WMS request, ready for UrlFetchApp.fetch / fetchAll. */
function wmsPullBuild_(url, cfg, secret, bodyText) {
  const method = String(cfg.method || 'GET').toLowerCase() === 'post' ? 'post' : 'get';
  let fullUrl = url;
  if (cfg.auth === 'query') fullUrl += (fullUrl.indexOf('?') === -1 ? '?' : '&') + encodeURIComponent(cfg.queryName || 'api_key') + '=' + encodeURIComponent(secret);
  const opt = { url: fullUrl, method: method, headers: wmsPullHeaders_(cfg, secret), muteHttpExceptions: true, followRedirects: true };
  if (method === 'post' && (bodyText || cfg.body)) { opt.payload = bodyText || wmsPullFill_(cfg.body, cfg); opt.contentType = 'application/json'; }
  return opt;
}

/** Sends several WMS requests at the same time (UrlFetchApp.fetchAll) and reads each answer. */
function wmsPullRequestAll_(reqs, cfg) {
  const resps = reqs.length > 1 && typeof UrlFetchApp.fetchAll === 'function'
    ? UrlFetchApp.fetchAll(reqs)
    : reqs.map(r => UrlFetchApp.fetch(r.url, Object.assign({}, r, { url: undefined })));
  return resps.map(resp => wmsPullParse_(resp, cfg));
}

function wmsPullParse_(resp, cfg) {
  const code = resp.getResponseCode();
  if (code === 401 && cfg.auth === 'login') {
    // Token expired: drop it and ask for a new sign-in (the password is never kept, so no silent re-login)
    wmsSignOut_();
    throw new Error('The WMS sign-in has expired — press "Sign in to WMS" again');
  }
  const text = resp.getContentText();
  if (code === 401 || code === 403) throw new Error('The WMS refused the sign-in (HTTP ' + code + '). Check the key / password and the sign-in type.');
  if (code >= 400) throw new Error('The WMS answered HTTP ' + code + ': ' + String(text || '').replace(/\s+/g, ' ').slice(0, 200));
  try { return JSON.parse(text); } catch (e) { throw new Error('The WMS did not answer with JSON: ' + String(text || '').replace(/\s+/g, ' ').slice(0, 120)); }
}

/**
 * Reads orders from the WMS (read-only — nothing is saved here). options.test = first page only.
 * Returns flat records for the portal's import matching.
 */
/**
 * "Why isn't this order pulled?" — reads the WMS like a pull (nothing is saved) and explains, for an outbound DN,
 * a pick list (SPK…) or an OB number, what the WMS sent and which rule keeps it out, or which Order # it would get.
 */
function wmsExplain_(query) {
  const q = normalizeOrderNumber_(query);
  if (!q) return { ok: false, error: 'Enter a DN, pick list (SPK…) or OB number' };
  const cfg = readWmsPullConfig_();
  if (!cfg.url) return { ok: false, error: 'Enter and save the WMS API address first' };
  const p = wmsPullProps_();
  const secret = p.props.getProperty(p.secret) || '';
  if (!['none', 'login'].includes(cfg.auth || 'none') && !secret) return { ok: false, error: 'Enter and save the API key / password first' };
  const dnField = cfg.orderKeyField || 'outbound_no';
  const plField = cfg.groupField || 'pickinglist_no_byproduct';
  const str = v => String(v == null ? '' : v).trim();
  let got, pick = null;
  try {
    got = wmsPullRecords_(cfg, secret, { noSkip: true, extra: cfg.taskUrl ? [wmsTaskFirstRequest_(cfg, secret)] : [] });
    if (cfg.taskUrl) pick = wmsAddPickers_(cfg, secret, got.records, got.extraAnswers[0]);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  const read = { orders: got.records.length, pages: got.pages, morePages: got.morePages,
    limit: (Number(cfg.pageSize) || 100) * (Number(cfg.maxPages) || 10), tasks: pick ? pick.tasks : null };
  const hits = got.records.filter(r => [r[dnField], r[plField], r.order_no].some(v => normalizeOrderNumber_(v) === q));
  if (!hits.length) {
    return { ok: true, query: q, found: false, read: read,
      reasons: ['Not in the ' + read.orders + ' orders this pull reads (the newest ' + read.limit + ': Page size × Max pages)' +
        (read.morePages ? ' — the WMS has more. Raise Max pages in More options, or the order is older than that.' : '.') +
        ' Also check the number, and that it is an outbound order of this WMS account\'s warehouse.'] };
  }
  const existing = wmsExistingOrderNumbers_();
  const skipValues = String(cfg.skipValues || '').split(',').map(v => v.trim().toUpperCase()).filter(Boolean);
  const want = String(cfg.whNo || '').trim().toUpperCase();
  const pickLists = {};
  got.records.forEach(r => { const pl = wmsPickList_(r, plField); if (pl) (pickLists[pl] = pickLists[pl] || []).push(r); });
  const rows = hits.map(r => {
    const dn = str(r[dnField]);
    const pl = wmsPickList_(r, plField);
    const parcel = (plField in r) && wmsIsSmallParcel_(r);
    const reasons = [];
    const status = str(r[cfg.skipField || 'outbound_status']);
    if (cfg.skipField && skipValues.indexOf(status.toUpperCase()) !== -1) reasons.push('Its ' + cfg.skipField + ' is ' + status + ' — these are left out (More options → Leave out records).');
    if (want && 'wh_no' in r && str(r.wh_no).toUpperCase() !== want) reasons.push('Its warehouse is ' + (str(r.wh_no) || 'blank') + ', not the chosen ' + cfg.whNo + '.');
    if (!pl) reasons.push('It has no pick list yet (' + plField + ' is ' + (str(r[plField]) || 'blank') + ') — not committed in the WMS, so not released yet.');
    // (No picking task / no picker yet is fine: it comes in without a picker — see "task" below)
    const orderNumber = pl || dn;
    const dnsOnList = pl ? (pickLists[pl] || []).map(x => str(x[dnField])) : [];
    const already = dnsOnList.filter(d => existing[normalizeOrderNumber_(d)] && d !== pl);
    if (already.length) reasons.push('DN ' + already.join(', ') + ' on this pick list is already in Order Intake under its DN, so the pick list is left out (it would be entered twice). Press Change DN to SPK… to put it under ' + pl + '.');
    if (existing[normalizeOrderNumber_(orderNumber)]) reasons.push(orderNumber + ' is already in Order Intake — a pull skips it and never changes it.');
    return {
      dn: dn, pickList: pl, orderNo: str(r.order_no), status: status, whNo: str(r.wh_no), carrier: str(r.carrier_name),
      scac: str(r.scac), shipMethod: str(r.ship_method), orderType: str(r.outbound_type),
      smallParcel: parcel, orderNumber: orderNumber, dnsOnPickList: dnsOnList,
      task: pick ? (r.__committed ? { picker: str(r.picker_account || r.picker_name), committedAt: str(r.committed_at), exception: str(r.picker_exception) } : null) : undefined,
      reasons: reasons, wouldImport: !reasons.length
    };
  });
  return { ok: true, query: q, found: true, read: read, rows: rows };
}

/** Outbound statuses that mean the order has left the warehouse. */
const WMS_SHIPPED_STATUSES_ = ['SHIPPED', 'DELIVERED'];

/**
 * "Check WMS shipped": reads the outbound orders from the WMS (the same pages a pull reads, shipped ones
 * included) and writes each Order Intake order's WMS status. An order the WMS shows shipped gets "WMS Shipped"
 * (the first time) and leaves the open list. Matched by Order # = a pick list (SPK… / P…: shipped when
 * all its DNs are), a DN, or a DN in Reference. Nothing else in the order changes and no row is deleted; orders the
 * WMS doesn't list (older than the pages read) are left as they are.
 */
function wmsSyncShipped_() {
  const cfg = readWmsPullConfig_();
  if (!cfg.url) return { ok: false, error: 'Enter and save the WMS API address first' };
  const p = wmsPullProps_();
  const secret = p.props.getProperty(p.secret) || '';
  if (!['none', 'login'].includes(cfg.auth || 'none') && !secret) return { ok: false, error: 'Enter and save the API key / password first' };
  const statusField = String(cfg.skipField || 'outbound_status');
  const dnField = cfg.orderKeyField || 'outbound_no';
  const plField = cfg.groupField || 'pickinglist_no_byproduct';
  const str = v => String(v == null ? '' : v).trim();
  let got;
  try {
    got = wmsPullRecords_(cfg, secret, { noSkip: true });
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  const wh = wmsByWarehouse_(cfg, got.records);
  if (wh.hasField && !cfg.whNo) return { ok: false, needWarehouse: true, error: 'Choose the WMS warehouse (wh_no) first (API Connector)' };
  const byDn = {}, byList = {};
  wh.records.forEach(r => {
    const st = str(r[statusField]).toUpperCase();
    const dn = normalizeOrderNumber_(r[dnField]);
    if (dn) byDn[dn] = st;
    const ob = normalizeOrderNumber_(r.order_no);
    if (ob && !byDn[ob]) byDn[ob] = st;
    const pl = wmsPickList_(r, plField);
    if (pl) (byList[normalizeOrderNumber_(pl)] = byList[normalizeOrderNumber_(pl)] || []).push(st);
  });
  const shippedSt = st => WMS_SHIPPED_STATUSES_.indexOf(st) !== -1;
  const statusOf = (orderNumber, reference) => {
    const k = normalizeOrderNumber_(orderNumber);
    if (byDn[k] != null) return byDn[k];
    if (byList[k]) return byList[k].every(shippedSt) ? 'SHIPPED' : (byList[k].find(st => !shippedSt(st)) || byList[k][0]);
    const ref = normalizeOrderNumber_(reference);
    if (ref && byDn[ref] != null) return byDn[ref];
    return null;
  };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const now = new Date();
    let found = 0, shipped = 0, newlyShipped = 0, changed = false;
    const out = rows.map(r => [r[col.wmsStatus], r[col.wmsShippedAt]]);
    rows.forEach((r, i) => {
      if (!normalizeOrderNumber_(r[col.orderNumber]) || str(r[col.status]) === 'Cancelled') return;
      const st = statusOf(r[col.orderNumber], r[col.reference]);
      if (st == null) return;
      found++;
      if (st !== str(out[i][0])) { out[i][0] = st; changed = true; }
      if (shippedSt(st)) {
        shipped++;
        if (!out[i][1]) { out[i][1] = now; newlyShipped++; changed = true; }
      }
    });
    if (changed && rows.length) {
      sheet.getRange(2, col.wmsStatus + 1, rows.length, 2).setValues(out);
      sheet.getRange(2, col.wmsStatus + 1, rows.length, 1).setNumberFormat('@');
      sheet.getRange(2, col.wmsShippedAt + 1, rows.length, 1).setNumberFormat('yyyy-mm-dd hh:mm');
    }
    const numbersFilled = rows.length ? fillNumbers_(cfg, wh.records, sheet, rows) : 0;
    return { ok: true, read: wh.records.length, morePages: Boolean(got.morePages), checked: rows.length, found: found, numbersFilled: numbersFilled, stillDn: dnOrdersLeft_(cfg, wh.records, rows),
      shipped: shipped, newlyShipped: newlyShipped, notFound: rows.filter(r => normalizeOrderNumber_(r[col.orderNumber]) && str(r[col.status]) !== 'Cancelled').length - found };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------------------------
// Order # = the WMS pick list (SPK…); the DNs and ARNs are kept on the order.
// ---------------------------------------------------------------------------------------------
/** ["A, B", "b", "C"] → "A, B, C": upper case, each number once. */
function joinNumbers_(values) {
  const out = [];
  values.forEach(v => listField_(v).forEach(x => { const n = normalizeOrderNumber_(x); if (n && out.indexOf(n) === -1) out.push(n); }));
  return out.join(', ');
}

/** { DN: Order # } for orders that go by another number than their DN. A DN on two orders, or that is an Order # itself, is left out. */
function dnToOrder_(orderRows) {
  const rows = orderRows || readOrderRows_(getOrdersSheet_());
  const dnCol = ORDER_FIELDS_.findIndex(f => f.key === 'dn');
  const own = {}, out = {}, twice = {};
  rows.forEach(r => { own[normalizeOrderNumber_(r[0])] = true; });
  rows.forEach(r => {
    const ord = normalizeOrderNumber_(r[0]);
    if (!ord || !r[dnCol]) return;
    listField_(r[dnCol]).map(normalizeOrderNumber_).forEach(dn => {
      if (own[dn]) return;
      if (out[dn] && out[dn] !== ord) twice[dn] = true;
      out[dn] = ord;
    });
  });
  Object.keys(twice).forEach(dn => { delete out[dn]; });
  return out;
}

/** The change was made in the last 7 days: pages that were open then may still send the old numbers. */
const dnSwitchProp_ = () => 'DN_SWITCHED_AT_' + ACTIVE_WH_.ordersSheet;
function dnSwitchedLately_() {
  const at = Number(PropertiesService.getScriptProperties().getProperty(dnSwitchProp_())) || 0;
  return at > 0 && Date.now() - at < 7 * 86400000;
}
function currentOrderNumber_(raw) {
  const ord = normalizeOrderNumber_(raw);
  return ord && dnSwitchedLately_() ? dnToOrder_()[ord] || ord : ord;
}
/** "DN123" → "SPK9", "DN123#2" → "SPK9#2". */
const renameListId_ = (id, byDn) => {
  const m = /^(.*?)(#\d+)?$/.exec(String(id));
  const to = byDn[normalizeOrderNumber_(m[1])];
  return to ? to + (m[2] || '') : String(id);
};
function currentListId_(id) { return id && dnSwitchedLately_() ? renameListId_(id, dnToOrder_()) : id; }

/** Pallets on the board and shipped ones: old number → SPK. Pallet labels (SLP) stay: they are printed. Returns how many. */
function renameBoardOrders_(state, byDn) {
  let n = 0;
  [state && state.pallets, state && state.shippedPallets].forEach(list => (Array.isArray(list) ? list : []).forEach(p => {
    const to = p && byDn[normalizeOrderNumber_(p.orderNumber)];
    if (to) { p.orderNumber = to; n++; }
  }));
  return n;
}
/** The saved pick plan: its lists, arranged orders and changes made by hand. */
function renamePlanOrders_(plan, byDn) {
  let n = 0;
  (Array.isArray(plan.lists) ? plan.lists : []).forEach(l => {
    const old = normalizeOrderNumber_(l.order), to = byDn[old];
    if (!to) return;
    l.id = renameListId_(l.id, byDn);
    if (normalizeOrderNumber_(l.pl).indexOf(old) === 0) l.pl = to + String(l.pl).trim().slice(old.length);
    l.order = to;
    n++;
  });
  if (Array.isArray(plan.arranged)) plan.arranged = plan.arranged.map(x => byDn[normalizeOrderNumber_(x)] || x);
  const adj = plan.adjust || {};
  Object.keys(adj).forEach(k => { const to = byDn[normalizeOrderNumber_(k)]; if (to) { if (!adj[to]) adj[to] = adj[k]; delete adj[k]; n++; } });
  return n;
}
/** Pick statuses (driver, picked, packed) by list. When both numbers have one, the later one is kept. */
function renameStatusLists_(map, byDn) {
  let n = 0;
  Object.keys(map).forEach(id => {
    const to = renameListId_(id, byDn);
    if (to === id) return;
    if (!map[to] || String(map[id] && map[id].at || '') > String(map[to].at || '')) map[to] = map[id];
    delete map[id];
    n++;
  });
  return n;
}

/** The WMS records by DN and by pick list, without cancelled and merged ones. */
function wmsNumbers_(cfg, records) {
  const dnField = cfg.orderKeyField || 'outbound_no', plField = cfg.groupField || 'pickinglist_no_byproduct';
  const byDn = {}, byList = {};
  records.forEach(r => {
    if (/^(cancel|void|merged)/i.test(String(r.outbound_status || '').trim())) return;
    const dn = normalizeOrderNumber_(r[dnField]), pl = normalizeOrderNumber_(wmsPickList_(r, plField));
    if (!dn) return;
    const x = { dn: dn, pl: pl === dn ? '' : pl, arn: joinNumbers_([r.reference_no2]), parcel: wmsIsSmallParcel_(r) };
    byDn[dn] = x;
    if (x.pl) (byList[pl] = byList[pl] || []).push(x);
  });
  return { byDn: byDn, byList: byList };
}

/**
 * Adds the DNs and ARNs the WMS has to the orders already here. Only the DN # and ARN cells are written, and a number
 * already there stays. Returns how many orders changed. The caller holds the lock.
 */
function fillNumbers_(cfg, records, sheet, rows) {
  const w = wmsNumbers_(cfg, records);
  const dnCol = ORDER_FIELDS_.findIndex(f => f.key === 'dn'), arnCol = ORDER_FIELDS_.findIndex(f => f.key === 'arn');
  let n = 0;
  const cells = rows.map(r => {
    const ord = normalizeOrderNumber_(r[0]);
    const list = w.byList[ord] || (w.byDn[ord] ? [w.byDn[ord]] : []);
    if (!list.length) return [r[dnCol], r[arnCol]];
    const next = [w.byList[ord] ? joinNumbers_([r[dnCol]].concat(list.map(x => x.dn))) : r[dnCol], joinNumbers_([r[arnCol]].concat(list.map(x => x.arn)))];
    if (next[0] === String(r[dnCol] || '') && next[1] === String(r[arnCol] || '')) return [r[dnCol], r[arnCol]];
    r[dnCol] = next[0]; r[arnCol] = next[1];
    n++;
    return next;
  });
  if (n) sheet.getRange(2, dnCol + 1, cells.length, 2).setNumberFormat('@').setValues(cells);
  return n;
}

/** The same for a pull. Skipped when the sheet is busy. */
function pullNumbers_(cfg, records) {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.ordersSheet)) return 0;   // no orders yet
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 0;
  try {
    const sheet = getOrdersSheet_();
    return fillNumbers_(cfg, records, sheet, readOrderRows_(sheet));
  } catch (e) {
    console.log('DN / ARN not filled: ' + e);
    return 0;
  } finally {
    lock.releaseLock();
  }
}

const WMS_LOOKUP_BATCH_ = 200;
/**
 * The WMS records of just these DNs, with every other DN on the same pick lists, and of these pick lists: however old, and
 * much faster than reading the newest orders. null when this WMS can't be asked that way (no startRow / endRow body, or it
 * ignores the filter): the caller then reads the newest orders like a pull.
 */
function wmsLookup_(cfg, secret, dns, lists) {
  if ((cfg.paging || '') !== 'rows') return null;
  const dnField = cfg.orderKeyField || 'outbound_no', plField = cfg.groupField || 'pickinglist_no_byproduct';
  const url = wmsPullFill_(cfg.url, cfg);
  const body = JSON.parse(wmsPullFill_(cfg.body || '{}', cfg));
  const PAGE = 2000;
  const ask = (field, values) => {
    const out = [], want = {};
    values.forEach(v => { want[v] = true; });
    let jobs = [];
    for (let i = 0; i < values.length; i += WMS_LOOKUP_BATCH_) jobs.push({ values: values.slice(i, i + WMS_LOOKUP_BATCH_), start: 0 });
    while (jobs.length) {
      const now = jobs.splice(0, WMS_PULL_BATCH_);
      const answers = wmsPullRequestAll_(now.map(j => wmsPullBuild_(url, cfg, secret, JSON.stringify(Object.assign({}, body, { startRow: j.start, endRow: j.start + PAGE,
        filterModel: Object.assign({}, body.filterModel, { [field]: { filterType: 'set', values: j.values } }) })))), cfg);
      for (let n = 0; n < now.length; n++) {
        const list = wmsPullList_(answers[n], cfg.listPath).map(wmsPullFlatten_);
        if (list.some(r => !want[normalizeOrderNumber_(r[field])])) return null;   // the filter was ignored
        list.forEach(r => out.push(r));
        if (list.length === PAGE) jobs.push({ values: now[n].values, start: now[n].start + PAGE });
      }
    }
    return out;
  };
  const first = dns.length ? ask(dnField, dns) : [];
  if (!first) return null;
  const spks = {};
  lists.forEach(x => { spks[x] = true; });
  first.forEach(r => { const pl = normalizeOrderNumber_(wmsPickList_(r, plField)); if (pl) spks[pl] = true; });
  const whole = Object.keys(spks).length ? ask(plField, Object.keys(spks)) : [];
  if (!whole) return null;
  const seen = {};
  return first.concat(whole).filter(r => { const k = String(r[dnField]) + '|' + String(r[plField]); if (seen[k]) return false; seen[k] = true; return true; });
}

/** How many orders are still here under their DN although the WMS has an SPK for them. */
function dnOrdersLeft_(cfg, records, rows) {
  const w = wmsNumbers_(cfg, records);
  return rows.filter(r => { const x = w.byDn[normalizeOrderNumber_(r[0])]; return x && x.pl; }).length;
}

/**
 * "Change DN to SPK…": orders entered under their DN get the WMS pick list (SPK…) as Order #, and the DN moves to DN #.
 * options.apply false: only says what would change. Changed together: the Orders tab (also inside combined parcels), the
 * pallets on the staging board, the pick plan and the pick statuses. The Scan Log keeps what was scanned; reports match it
 * by DN #. Copies of the three tabs are made first; without them nothing changes. Nothing is written to the WMS.
 * options.only: just these DNs (after a file import that goes by DN); of those copies only the newest 3 are kept.
 * Asks the WMS for exactly these DNs (wmsLookup_), so old orders are found too. Orders under an SPK without DN or ARN get them.
 * Left alone and listed in `check`: an SPK that is an order here already, or that also has other DNs.
 */
function wmsSwitchToSpk_(options) {
  const opts = options || {};
  const by = String(opts.by || '').trim().slice(0, 80);
  if (opts.apply && !by) return { ok: false, needName: true, error: 'Name is required' };
  const cfg = readWmsPullConfig_();
  if (!cfg.url) return { ok: false, error: 'Enter and save the WMS API address first' };
  const p = wmsPullProps_();
  const secret = p.props.getProperty(p.secret) || '';
  if (!['none', 'login'].includes(cfg.auth || 'none') && !secret) return { ok: false, error: 'Enter and save the API key / password first' };
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const only = Array.isArray(opts.only) ? opts.only.reduce((o, n) => { o[normalizeOrderNumber_(n)] = true; return o; }, {}) : null;
  let got, wh, looked = true;
  try {
    const nums = readOrderRows_(getOrdersSheet_());
    const dns = nums.map(r => normalizeOrderNumber_(r[0])).filter(n => /^DN\S*$/.test(n) && (!only || only[n]));
    // orders that go by their SPK already but have no DN or no ARN yet
    const bare = only ? [] : nums.filter(r => /^SPK\S*$/.test(normalizeOrderNumber_(r[0])) && (!r[col.dn] || !r[col.arn])).map(r => normalizeOrderNumber_(r[0]));
    const found = wmsLookup_(cfg, secret, dns, bare);
    if (found && (found.length || !(dns.length + bare.length))) got = { records: found, morePages: false };
    else { looked = false; got = wmsPullRecords_(cfg, secret, { noSkip: true }); }
    wh = wmsByWarehouse_(cfg, got.records);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  if (wh.hasField && !cfg.whNo) return { ok: false, needWarehouse: true, warehouses: wh.warehouses, error: 'Choose the WMS warehouse (wh_no) first' };
  const w = wmsNumbers_(cfg, wh.records);

  const planFor = rows => {
    const have = {}, want = {}, change = [], check = [];
    let openNotFound = 0, notFound = 0, fills = 0;
    rows.forEach(r => { const k = normalizeOrderNumber_(r[0]); if (k) { have[k] = true; const x = w.byDn[k]; if (x && x.pl) want[x.pl] = (want[x.pl] || 0) + 1; } });
    rows.forEach((r, i) => {
      const dn = normalizeOrderNumber_(r[0]);
      if (only && !only[dn]) return;
      if (!only && w.byList[dn]) {
        if (joinNumbers_([r[col.dn]].concat(w.byList[dn].map(y => y.dn))) !== String(r[col.dn] || '') || joinNumbers_([r[col.arn]].concat(w.byList[dn].map(y => y.arn))) !== String(r[col.arn] || '')) fills++;
        return;
      }
      const x = w.byDn[dn];
      if (!x || !x.pl) {
        if (/^DN/.test(dn)) notFound++;
        if (/^DN/.test(dn) && r[col.status] !== 'Cancelled' && !r[col.shippedDate] && !r[col.wmsShippedAt] && !(Number(r[col.palletsShipped]) > 0)) openNotFound++;
        return;
      }
      const others = w.byList[x.pl].filter(y => y.dn !== dn).map(y => y.dn);
      const why = have[x.pl] ? x.pl + ' is an order here already'
        : want[x.pl] > 1 || others.length ? x.pl + ' also has ' + others.join(', ') : '';
      if (why) check.push({ dn: dn, spk: x.pl, why: why });
      else change.push({ row: i, dn: dn, spk: x.pl, arn: x.arn, customer: String(r[col.customer] || ''), kind: x.parcel ? 'Small parcel' : 'Regular' });
    });
    return { change: change, check: check, openNotFound: openNotFound, notFound: notFound, fills: fills };
  };
  const answer = (pl, extra) => Object.assign({ ok: true, applied: Boolean(opts.apply), read: wh.records.length, morePages: Boolean(got.morePages),
    changes: pl.change.map(c => ({ dn: c.dn, spk: c.spk, customer: c.customer })), check: pl.check, openNotFound: pl.openNotFound, notFound: pl.notFound, fills: pl.fills, lookedUp: looked }, extra || {});

  if (!opts.apply) return answer(planFor(readOrderRows_(getOrdersSheet_())));

  const first = planFor(readOrderRows_(getOrdersSheet_()));
  const backups = [];
  if (first.change.length) {
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
      const label = only ? ' before SPK (import) ' : ' before SPK ';
      [ACTIVE_WH_.ordersSheet, ACTIVE_WH_.stateSheet, ACTIVE_WH_.pickSheet].forEach(name => {
        const sheet = ss.getSheetByName(name);
        if (!sheet) return;
        backups.push(sheet.copyTo(ss).setName(name + label + stamp).getName());
        if (only) ss.getSheets().filter(x => x.getName().indexOf(name + label) === 0).sort((a, b) => (a.getName() < b.getName() ? 1 : -1)).slice(3).forEach(x => ss.deleteSheet(x));
      });
    } catch (e) {
      return { ok: false, error: 'The copies could not be made, so nothing was changed: ' + (e && e.message || e) };
    }
  }

  // 1) Orders, in one go
  let done;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    done = planFor(rows);
    if (done.change.length) {
      const spkOf = {};
      done.change.forEach(c => {
        spkOf[c.dn] = c.spk;
        const r = rows[c.row];
        r[0] = c.spk;
        r[col.dn] = joinNumbers_([r[col.dn], c.dn]);
        r[col.arn] = joinNumbers_([r[col.arn], c.arn]);
        r[col.shipKind] = c.kind;
      });
      rows.forEach(r => {
        const list = parseCombined_(r[col.combinedOrders]);
        if (!list.some(x => spkOf[normalizeOrderNumber_(x.orderNumber)])) return;
        r[col.combinedOrders] = formatCombined_(list.map(x => ({ orderNumber: spkOf[normalizeOrderNumber_(x.orderNumber)] || x.orderNumber, cartons: x.cartons })));
      });
      // The switch is noted first: from here on every save with an old number is put right
      PropertiesService.getScriptProperties().setProperty(dnSwitchProp_(), String(Date.now()));
      const write = (k, wide) => sheet.getRange(2, col[k] + 1, rows.length, wide).setNumberFormat('@').setValues(rows.map(r => r.slice(col[k], col[k] + wide)));
      // DN # first: if a write fails halfway, every order still has its number
      write('dn', 3);
      write('combinedOrders', 1);
      write('orderNumber', 1);
      SpreadsheetApp.flush();
      console.log('wmsSwitchToSpk: ' + by + ' changed ' + done.change.length + ' order(s) in ' + ACTIVE_WH_.ordersSheet);
    }
    if (!only) fillNumbers_(cfg, wh.records, sheet, rows);
  } catch (err) {
    return { ok: false, error: 'Stopped: ' + err + '. Press Change DN to SPK… again; copies are in ' + backups.join(', ') };
  } finally {
    lock.releaseLock();
  }

  // 2) The staging board and 3) the pick plan. Also run when no order changed, so pressing it again finishes a run that stopped here.
  const warn = [];
  let pallets = 0, lists = 0;
  const byDn = dnToOrder_();
  let saved = false;
  for (let attempt = 0; attempt < 3 && !saved; attempt++) {
    const cur = loadBoardState_();
    if (!cur.ok) break;
    if (!cur.stateJson) { saved = true; break; }
    const state = JSON.parse(cur.stateJson);
    pallets = renameBoardOrders_(state, byDn);
    if (!pallets) { saved = true; break; }
    saved = Boolean(saveBoardState_(JSON.stringify(state), cur.updatedAt || '').ok);
  }
  if (!saved) warn.push('the staging board was busy');
  if (!lock.tryLock(20000)) warn.push('the pick plan was busy');
  else {
    try {
      const sheet = getPickSheet_();
      let rows = readPickRows_(sheet);
      const st = readPickDoc_(rows, 'status');
      if (st && st.value && typeof st.value === 'object') {
        lists = renameStatusLists_(st.value, byDn);
        if (lists) { writePickDoc_(sheet, rows, 'status', st.value); rows = readPickRows_(sheet); }
      }
      const pl = readPickDoc_(rows, 'plan');
      if (pl && pl.value && renamePlanOrders_(pl.value, byDn)) writePickDoc_(sheet, rows, 'plan', pl.value);
      SpreadsheetApp.flush();
    } catch (err) {
      warn.push('the pick plan: ' + err);
    } finally {
      lock.releaseLock();
    }
  }
  return answer(done, { pallets: saved ? pallets : 0, lists: lists, backups: backups, warning: warn.length ? 'Not finished: ' + warn.join('; ') + '. Press it again.' : '' });
}

// ---------------------------------------------------------------------------------------------
// Carriers from the shipping label report: ARN + carrier.
// ---------------------------------------------------------------------------------------------
/** Same form on both sides: no spaces, upper case, no "ARN" in front, no leading zeros (Excel drops them). */
const arnKey_ = v => String(v == null ? '' : v).toUpperCase().replace(/[\s#]+/g, '').replace(/^ARN[:\-]*(?=\d)/, '').replace(/^0+(?=.)/, '');

/**
 * items: [{ arn, carrier }]. Fills Carrier on every order with that ARN (ARN column, or Reference when its type is ARN or not set).
 * options: { apply, replace, by }. Without replace only blank carriers are filled. Never filled: cancelled orders, orders
 * whose ARNs have different carriers in the file, orders with a Carrier Split; a shipped order keeps the carrier it has.
 */
function fillCarriersByArn_(items, options) {
  const opts = options || {};
  const by = String(opts.by || '').trim().slice(0, 80);
  if (opts.apply && !by) return { ok: false, needName: true, error: 'Name is required' };
  if (!Array.isArray(items) || !items.length) return { ok: false, error: 'No ARN in the file' };
  if (items.length > 20000) return { ok: false, error: 'At most 20,000 rows at a time' };
  const byArn = {}, shown = {};
  items.forEach(it => {
    const k = arnKey_(it && it.arn), c = String((it && it.carrier) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!k || !c) return;
    shown[k] = shown[k] || String(it.arn).trim();
    const list = byArn[k] = byArn[k] || [];
    if (!list.some(x => x.toLowerCase() === c.toLowerCase())) list.push(c);
  });
  if (!Object.keys(byArn).length) return { ok: false, error: 'No row has both an ARN and a carrier' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const now = new Date();
    const fills = [], replaces = [], check = [], used = {}, changed = [];
    let same = 0, cancelled = 0;
    rows.forEach((r, i) => {
      const ord = normalizeOrderNumber_(r[0]);
      if (!ord || isParcelPalletNumber_(ord)) return;
      const arns = listField_(r[col.arn]).concat(/arn|^$/i.test(String(r[col.refType] || '').trim()) ? listField_(r[col.reference]) : []).map(arnKey_).filter((x, n, a) => byArn[x] && a.indexOf(x) === n);
      if (!arns.length) return;
      arns.forEach(a => { used[a] = true; });
      if (r[col.status] === 'Cancelled') { cancelled++; return; }
      const carriers = [];
      arns.forEach(a => byArn[a].forEach(c => { if (!carriers.some(x => x.toLowerCase() === c.toLowerCase())) carriers.push(c); }));
      const was = String(r[col.carrier] || '').trim();
      const row = { orderNumber: ord, dn: String(r[col.dn] || ''), arn: arns.map(a => shown[a]).join(', '), carrier: carriers.join(' + '), was: was };
      if (carriers.length > 1) { check.push(Object.assign(row, { why: 'More than one carrier in the file' })); return; }
      if (was.toLowerCase() === carriers[0].toLowerCase()) { same++; return; }
      if (String(r[col.carrierSplit] || '').trim()) { check.push(Object.assign(row, { why: 'This pick list has a Carrier Split' })); return; }
      if (was && (r[col.shippedDate] || r[col.wmsShippedAt])) { check.push(Object.assign(row, { why: 'Shipped with ' + was })); return; }
      (was ? replaces : fills).push(row);
      if (was && !opts.replace) return;
      r[col.carrier] = carriers[0];
      if (was) r[col.scac] = '';   // it was the other carrier's
      fillParcelPickupDate_(r, col);
      r[col.updatedAt] = now;
      changed.push(i);
    });
    if (opts.apply && changed.length) {
      ['carrier', 'scac', 'shipDate'].forEach(k => sheet.getRange(2, col[k] + 1, rows.length, 1).setNumberFormat('@').setValues(rows.map(r => [r[col[k]]])));
      sheet.getRange(2, col.updatedAt + 1, rows.length, 1).setValues(rows.map(r => [r[col.updatedAt]]));
      SpreadsheetApp.flush();
      console.log('fillCarriersByArn: ' + by + ' set ' + changed.length + ' carrier(s) in ' + ACTIVE_WH_.ordersSheet);
    }
    return { ok: true, applied: Boolean(opts.apply), updated: opts.apply ? changed.length : 0, fills: fills, replaces: replaces, check: check, same: same, cancelled: cancelled,
      arns: Object.keys(byArn).length, notFound: Object.keys(byArn).filter(a => !used[a]).map(a => shown[a]) };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

function wmsPullFetch_(options) {
  const opts = options || {};
  const cfg = readWmsPullConfig_();
  if (!cfg.url) return { ok: false, error: 'Enter and save the WMS API address first' };
  const p = wmsPullProps_();
  const secret = p.props.getProperty(p.secret) || '';
  if (!['none', 'login'].includes(cfg.auth || 'none') && !secret) return { ok: false, error: 'Enter and save the API key / password first' };
  try {
    const t0 = Date.now();
    const got = wmsPullRecords_(cfg, secret, Object.assign({}, opts, { extra: cfg.taskUrl ? [wmsTaskFirstRequest_(cfg, secret)] : [] }));
    const t1 = Date.now();
    // Only the chosen warehouse (wh_no). A pull needs one chosen; Test connection lists the warehouses it saw.
    const wh = wmsByWarehouse_(cfg, got.records);
    got.warehouses = wh.warehouses;
    if (wh.hasField && !cfg.whNo && !opts.test) {
      return { ok: false, needWarehouse: true, warehouses: wh.warehouses, error: 'Choose the WMS warehouse (wh_no) before pulling orders' };
    }
    got.records = wh.records;
    got.otherWarehouse = wh.otherWarehouse;
    if (!opts.test) got.numbersFilled = pullNumbers_(cfg, got.records);
    // Created date range (e.g. yesterday → today). A pick list stays whole: if any DN on it is in range, all come in.
    if (opts.createdFrom || opts.createdTo) {
      const cr = wmsByCreated_(cfg, got.records, opts.createdFrom, opts.createdTo);
      got.records = cr.records;
      got.created = cr.stats;
    }
    const pick = cfg.taskUrl ? wmsAddPickers_(cfg, secret, got.records, got.extraAnswers[0]) : null;
    got.seconds = { wms: Math.round((t1 - t0) / 100) / 10, total: Math.round((Date.now() - t0) / 100) / 10 };
    delete got.extraAnswers;
    // Released to Warehouse = the committed date. Not committed yet → not released: comes in on a later pull.
    // Committed = it has a pick list (SPK…). A picking task (and its picker) may come later — the WMS only
    // creates it when a picker is assigned — so orders without one still come in; Fill missing pickers adds the picker.
    const plField = cfg.groupField || 'pickinglist_no_byproduct';
    // This WMS uses pick lists if any record has the field (some answers leave the field out when it's empty)
    const usesPickLists = Boolean(pick) || got.records.some(r => plField in r);
    const before = got.records.length;
    got.records = got.records.filter(r => !usesPickLists || wmsPickList_(r, plField));
    got.notCommitted = before - got.records.length;
    if (pick) pick.notCommitted = got.notCommitted;
    const parcel = wmsOrderNumbers_(cfg, got.records, wmsExistingOrderNumbers_());
    got.records = parcel.records;
    got.parcel = parcel.stats;
    const keys = [];
    const seen = {};
    got.records.forEach(r => Object.keys(r).forEach(k => { if (!seen[k]) { seen[k] = true; keys.push(k); } }));
    if (!opts.test) p.props.setProperty(p.last, new Date().toISOString());
    return Object.assign({ ok: true, keys: keys, pickers: pick }, got);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

/** The order's pick list number, or '' when it has none: missing, blank, or a placeholder such as "-", "N/A", "null", "0". */
function wmsPickList_(r, plField) {
  const v = String(r[plField] == null ? '' : r[plField]).trim();
  if (!/[a-z0-9]/i.test(v) || /^(null|none|n\/?a|undefined|0+)$/i.test(v)) return '';
  return v;
}

/**
 * Keeps only the records of the chosen WMS warehouse (wh_no). Returns { records, warehouses: {wh_no: count} } —
 * the counts are of everything read, so the page can offer the warehouses the WMS sent.
 */
function wmsByWarehouse_(cfg, records) {
  const warehouses = {};
  let hasField = false;
  records.forEach(r => {
    if ('wh_no' in r) hasField = true;
    const w = String(r.wh_no == null ? '' : r.wh_no).trim();
    if (w) warehouses[w] = (warehouses[w] || 0) + 1;
  });
  const want = String(cfg.whNo || '').trim().toUpperCase();
  if (!hasField || !want) return { records: records, warehouses: warehouses, hasField: hasField, otherWarehouse: 0 };
  const kept = records.filter(r => String(r.wh_no == null ? '' : r.wh_no).trim().toUpperCase() === want);
  return { records: kept, warehouses: warehouses, hasField: true, otherWarehouse: records.length - kept.length };
}

/**
 * The warehouse day ("YYYY-MM-DD") an order was created on. A time with a zone (…Z, +00:00) is put in the
 * script's time zone (the warehouse's); one without a zone keeps its own date — nothing is shifted.
 */
function wmsCreatedDay_(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    if (isNaN(d)) return '';
    const tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone) ? Session.getScriptTimeZone() : 'America/Los_Angeles';
    return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}

/** Keeps orders created from..to (inclusive, "YYYY-MM-DD"); every DN of a pick list that has one in range. */
function wmsByCreated_(cfg, records, from, to) {
  const f = String(cfg.createdField || 'created_at');
  const plField = cfg.groupField || 'pickinglist_no_byproduct';
  // The WMS sends no created date at all: no date filter (rather than leaving everything out)
  if (!records.some(r => f in r)) return { records: records, stats: { from: from || '', to: to || '', kept: records.length, outOfRange: 0, noField: true } };
  const inRange = r => { const d = wmsCreatedDay_(r[f]); return d && (!from || d >= from) && (!to || d <= to); };
  const keepLists = {};
  records.forEach(r => { const pl = wmsPickList_(r, plField); if (pl && inRange(r)) keepLists[pl] = true; });
  const kept = records.filter(r => inRange(r) || keepLists[wmsPickList_(r, plField)]);
  return { records: kept, stats: { from: from || '', to: to || '', kept: kept.length, outOfRange: records.length - kept.length,
    noDate: records.filter(r => !wmsCreatedDay_(r[f])).length } };
}

/** UPS / FedEx / USPS / DHL (not "… Freight") — same rule as the staging page's small parcel lanes. */
// SCAC codes of small parcel services (UPS, FedEx, USPS, DHL); freight ones (UPGF, FXFE, FXNL, …) are not here
const WMS_PARCEL_SCACS_ = ['UPSN', 'UPSS', 'UPSC', 'FDEG', 'FDXG', 'FDXE', 'FDE', 'FEDX', 'FXSP', 'USPS', 'DHL', 'DHLC', 'DHLG', 'DHLE'];
function wmsIsSmallParcel_(r) {
  // Drop ship orders go out as small parcel, even when the WMS has no carrier on them yet
  if (/^drop[\s_-]*ship/i.test(String(r.outbound_type == null ? '' : r.outbound_type).trim())) return true;
  return ['carrier_name', 'ship_method', 'delivery_service', 'delivery_service_code', 'scac'].some(k => {
    const raw = String(r[k] == null ? '' : r[k]).trim();
    if (!raw) return false;
    // "UPS_GROUND", "FedEx-2Day", "usps.priority": split on anything that isn't a letter or digit
    const c = raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    if (/freight|\bltl\b/.test(c)) return false;
    if (/\bups\b|fed ?ex|\busps\b|postal|\bdhl\b/.test(c)) return true;
    return WMS_PARCEL_SCACS_.indexOf(raw.toUpperCase()) !== -1;
  });
}

function wmsExistingOrderNumbers_() {
  const have = {};
  try {
    if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.ordersSheet)) return have;   // reading never creates the tab
    const sheet = getOrdersSheet_();
    const col = ORDER_FIELDS_.findIndex(f => f.key === 'orderNumber');
    readOrderRows_(sheet).forEach(r => { const k = normalizeOrderNumber_(r[col]); if (k) have[k] = true; });
  } catch (e) { /* no Orders tab yet */ }
  return have;
}

/**
 * Adds order_number to each record — what Order Intake uses as the Order #: the pick list number on the printed list
 * (SPK…, pickinglist_no_byproduct). DNs on the same pick list become ONE order: cartons + pallets added up. The DNs come
 * along in dn_no, the ARNs (reference_no2) in arn_no, and ship_kind says Regular or Small parcel.
 * Only a WMS that sends no pick list field keeps the DN as Order #. Small parcel without a pick list yet (not committed in
 * the WMS) is left for a later pull, and a pick list whose DN is in Order Intake under that DN is left out, so the same
 * shipment is never entered twice.
 */
function wmsOrderNumbers_(cfg, records, existing) {
  const dnField = cfg.orderKeyField || 'outbound_no';
  const plField = cfg.groupField || 'pickinglist_no_byproduct';
  const stats = { pickLists: 0, dns: 0, parcelOrders: 0, waitingForPickList: 0, alreadyAsDn: 0, regularSeveralDns: [] };
  const has = existing || {};
  const out = [];
  const groups = {};
  const kind = r => (wmsIsSmallParcel_(r) ? 'Small parcel' : 'Regular');
  records.forEach(r => {
    const pl = wmsPickList_(r, plField);
    if (!pl) {
      if (plField in r && wmsIsSmallParcel_(r)) { stats.waitingForPickList++; return; }
      r.order_number = String(r[dnField] == null ? '' : r[dnField]).trim();
      r.dn_no = ''; r.arn_no = joinNumbers_([r.reference_no2]); r.ship_kind = kind(r);
      out.push(r);
      return;
    }
    if (!groups[pl]) { groups[pl] = []; out.push({ __group: pl }); }
    groups[pl].push(r);
  });
  const num = v => Number(String(v == null ? '' : v).replace(/,/g, '')) || 0;
  const uniq = (list, k) => list.map(r => String(r[k] == null ? '' : r[k]).trim()).filter((v, i, a) => v && a.indexOf(v) === i);
  const result = [];
  out.forEach(r => {
    if (!r.__group) { result.push(r); return; }
    const list = groups[r.__group];
    const dns = uniq(list, dnField);
    if (dns.some(d => has[normalizeOrderNumber_(d)] && d !== r.__group)) { stats.alreadyAsDn++; return; }
    const m = Object.assign({}, list[0]);
    m.order_number = r.__group;
    m.dn_no = joinNumbers_(dns.filter(d => d !== r.__group));
    m.arn_no = joinNumbers_(uniq(list, 'reference_no2'));
    m.ship_kind = list.some(wmsIsSmallParcel_) ? 'Small parcel' : 'Regular';
    if (list.length > 1) {
      m.ttl_box = list.reduce((t, x) => t + num(x.ttl_box), 0);
      m.ttl_pallet = list.reduce((t, x) => t + num(x.ttl_pallet), 0);
      ['po_no', 'outbound_note', 'bol_no'].forEach(k => { if (k in m) m[k] = uniq(list, k).join(', '); });
      const dates = uniq(list, 'ship_no_later').sort();
      if (dates.length) m.ship_no_later = dates[0];   // the earliest ship-by date
      if (m.ship_kind === 'Regular') stats.regularSeveralDns.push(r.__group);
    }
    stats.pickLists++;
    stats.dns += list.length;
    if (m.ship_kind === 'Small parcel') stats.parcelOrders++;
    result.push(m);
  });
  return { records: result, stats: stats };
}

/** Reads the outbound records (all pages); options.test = first page; options.noSkip = keep the leave-out records too. */
function wmsPullRecords_(cfg, secret, opts) {
    const base = wmsPullFill_(cfg.url, cfg);
    const paging = cfg.paging || 'none';
    const size = Math.max(1, Math.min(1000, Number(cfg.pageSize) || 100));
    const maxPages = opts.test ? 1 : Math.max(1, Math.min(WMS_PULL_MAX_PAGES_, Number(cfg.maxPages) || 10));
    const first = cfg.firstPage === '0' || cfg.firstPage === 0 ? 0 : 1;
    const records = [];
    const seenRec = {};
    let pages = 0, more = false, skippedByRule = 0;
    // Records to leave out, e.g. outbound_status = SHIPPED, CANCELLED
    const skipField = opts.noSkip ? '' : String(cfg.skipField || '').trim();
    const skipValues = String(cfg.skipValues || '').split(',').map(v => v.trim().toUpperCase()).filter(Boolean);
    let bodyObj = null;
    if (paging === 'rows') {
      try { bodyObj = JSON.parse(wmsPullFill_(cfg.body || '{}', cfg)); } catch (e) { throw new Error('The request body is not valid JSON'); }
    }
    const pageRequest = i => {
      let url = base;
      let bodyText = null;
      if (paging === 'rows') {
        // AG Grid style: startRow / endRow in the POST body
        bodyText = JSON.stringify(Object.assign({}, bodyObj, { startRow: i * size, endRow: (i + 1) * size }));
      } else if (paging !== 'none') {
        const add = (k, v) => { url += (url.indexOf('?') === -1 ? '?' : '&') + encodeURIComponent(k) + '=' + encodeURIComponent(v); };
        if (paging === 'page') add(cfg.pageParam || 'page', first + i);
        else add(cfg.pageParam || 'offset', i * size);
        if (cfg.sizeParam) add(cfg.sizeParam, size);
      }
      return wmsPullBuild_(url, cfg, secret, bodyText);
    };
    // Pages are asked for a few at a time (in parallel); extra requests (the pick tasks) go with the first batch
    const batch = paging === 'none' ? 1 : WMS_PULL_BATCH_;
    const extra = opts.extra || [];
    let extraAnswers = [];
    let done = false;
    for (let i = 0; i < maxPages && !done; i += batch) {
      const idx = [];
      for (let j = i; j < Math.min(maxPages, i + batch); j++) idx.push(j);
      const reqs = idx.map(pageRequest).concat(i === 0 ? extra : []);
      const answers = wmsPullRequestAll_(reqs, cfg);
      if (i === 0) extraAnswers = answers.slice(idx.length);
      for (let n = 0; n < idx.length; n++) {
        const list = wmsPullList_(answers[n], cfg.listPath);
        pages++;
        let fresh = 0;
        list.forEach(r => {
          const sig = JSON.stringify(r);
          if (seenRec[sig]) return;          // a WMS that ignores paging sends the same rows again
          seenRec[sig] = true;
          fresh++;
          const flat = r && typeof r === 'object' ? wmsPullFlatten_(r) : { value: r };
          if (skipField && skipValues.indexOf(String(flat[skipField] == null ? '' : flat[skipField]).trim().toUpperCase()) !== -1) { skippedByRule++; return; }
          if (records.length < WMS_PULL_MAX_RECORDS_) records.push(flat);
        });
        // 'rows' paging: the WMS gives no total, so keep going until a page is empty (or repeats)
        if (paging === 'none' || list.length === 0 || fresh === 0 || (paging !== 'rows' && list.length < size) || records.length >= WMS_PULL_MAX_RECORDS_) { done = true; break; }
        if (idx[n] === maxPages - 1) more = true;
      }
    }
    return { records: records, pages: pages, skippedByRule: skippedByRule, truncated: records.length >= WMS_PULL_MAX_RECORDS_, morePages: more, extraAnswers: extraAnswers };
}

/**
 * Picking tasks → picker per pick list. Returns { byGroup: { group_no: { picker, pickerId, status, taskId } | { conflict: n } }, tasks }.
 * Only tasks of taskType (PICKING). Two tasks on one pick list = a data problem: no picker is chosen for it.
 */
function wmsTaskFirstRequest_(cfg, secret) {
  const size = Math.max(1, Math.min(50000, Number(cfg.taskPageSize) || 50000));
  let body;
  try { body = JSON.parse(wmsPullFill_(cfg.taskBody || '{}', cfg)); } catch (e) { throw new Error('The task request body is not valid JSON'); }
  body.startRow = 0;
  body.endRow = size;
  return wmsPullBuild_(cfg.taskUrl, Object.assign({}, cfg, { method: 'POST', listPath: '' }), secret, JSON.stringify(body));
}

function wmsPickTasks_(cfg, secret, firstAnswer) {
  const size = Math.max(1, Math.min(50000, Number(cfg.taskPageSize) || 50000));
  const type = String(cfg.taskType || 'PICKING').toUpperCase();
  const gField = cfg.taskGroupField || 'group_no', pField = cfg.pickerField || 'assigned_to', idField = cfg.pickerIdField || 'assigned_to_id';
  let body;
  try { body = JSON.parse(wmsPullFill_(cfg.taskBody || '{}', cfg)); } catch (e) { throw new Error('The task request body is not valid JSON'); }
  const taskCfg = Object.assign({}, cfg, { method: 'POST', listPath: '' });
  const byGroup = {};
  let total = 0;
  for (let i = 0; i < 20; i++) {
    body.startRow = i * size;
    body.endRow = (i + 1) * size;
    const answer = i === 0 && firstAnswer !== undefined ? firstAnswer : wmsPullRequest_(cfg.taskUrl, taskCfg, secret, JSON.stringify(body));
    const list = wmsPullList_(answer, '');
    list.forEach(t => {
      if (!t || String(t.type || '').toUpperCase() !== type) return;   // only picking tasks
      if (cfg.whNo && t.wh_no != null && String(t.wh_no).trim().toUpperCase() !== String(cfg.whNo).trim().toUpperCase()) return;   // another warehouse
      total++;
      const g = String(t[gField] == null ? '' : t[gField]).trim();
      if (!g) return;
      const cur = byGroup[g];
      // The picking task is created when the order is committed: its created_at = the committed time (kept as the WMS gives it)
      const created = t.created_at == null ? '' : String(t.created_at).trim();
      const earlier = (a, b) => (!a ? b : !b ? a : ((Date.parse(b) || Infinity) < (Date.parse(a) || Infinity) ? b : a));
      if (cur) { byGroup[g] = { conflict: (cur.conflict || 1) + 1, createdAt: earlier(cur.createdAt, created) }; return; }
      byGroup[g] = { picker: t[pField] == null ? '' : String(t[pField]).trim(), pickerId: t[idField] == null ? '' : String(t[idField]), status: t.status || '', taskId: t.task_id == null ? '' : String(t.task_id), createdAt: created };
    });
    if (list.length < size) break;   // a full page means there may be more
  }
  return { byGroup: byGroup, tasks: total };
}

/** Adds picker_id / picker_name / picking_task_id / picking_task_status (+ picker_exception) to each outbound record
 *  by pick list (pickinglist_no_byproduct = group_no). The original fields are kept as they are. */
function wmsAddPickers_(cfg, secret, records, firstTaskAnswer) {
  const t = wmsPickTasks_(cfg, secret, firstTaskAnswer);
  const names = readPickerNames_();
  const gField = cfg.groupField || 'pickinglist_no_byproduct';
  const out = { tasks: t.tasks, matched: 0, noTask: 0, noPicker: 0, conflicts: 0 };
  records.forEach(r => {
    const g = wmsPickList_(r, gField);   // '' for a missing or placeholder pick list: no task can match it
    const task = g ? t.byGroup[g] : null;
    // Field names from the "Outbound & Picker Data Integration Rules"; empty when there is no single matching task
    r.picker_id = ''; r.picker_name = ''; r.picker_account = ''; r.picking_task_id = ''; r.picking_task_status = ''; r.picker_exception = ''; r.committed_at = '';
    Object.defineProperty(r, '__committed', { value: Boolean(task), enumerable: false });   // has a picking task = committed
    if (!task) { out.noTask++; return; }
    r.committed_at = task.createdAt || '';
    if (task.conflict) { out.conflicts++; r.picker_exception = task.conflict + ' PICKING tasks share pick list ' + g + ' — none was chosen'; return; }
    // assigned_to is the PDA account (e.g. picker4): the Picker Names list gives the person's name
    r.picker_account = task.picker; r.picker_name = pickerDisplayName_(task.picker, names); r.picker_id = task.pickerId; r.picking_task_status = task.status; r.picking_task_id = task.taskId;
    if (task.picker) out.matched++; else out.noPicker++;
  });
  return out;
}

/**
 * Fills the Picker on orders already in Order Intake — ONLY where Picker is blank, and nothing else.
 * options.apply = false → just lists what would be filled. Picks come from the WMS: order (orderKeyField,
 * e.g. outbound_no) → pick list → its one picking task's assigned_to.
 */
function wmsFillPickers_(options) {
  const opts = options || {};
  const cfg = readWmsPullConfig_();
  if (!cfg.url || !cfg.taskUrl) return { ok: false, error: 'Enter and save the WMS API and the task API addresses first' };
  const p = wmsPullProps_();
  const secret = p.props.getProperty(p.secret) || '';
  if (!['none', 'login'].includes(cfg.auth || 'none') && !secret) return { ok: false, error: 'Enter and save the API key / password first' };
  let got, stats;
  try {
    got = wmsPullRecords_(cfg, secret, { noSkip: true, extra: [wmsTaskFirstRequest_(cfg, secret)] });
    const wh = wmsByWarehouse_(cfg, got.records);
    if (wh.hasField && !cfg.whNo) return { ok: false, needWarehouse: true, warehouses: wh.warehouses, error: 'Choose the WMS warehouse (wh_no) first' };
    got.records = wh.records;
    stats = wmsAddPickers_(cfg, secret, got.records, got.extraAnswers[0]);
    got.records = wmsOrderNumbers_(cfg, got.records, {}).records;
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  const pickerByOrder = {};
  got.records.forEach(r => {
    const k = normalizeOrderNumber_(r.order_number);
    if (!k || !r.picker_name) return;
    [k].concat(listField_(r.dn_no).map(normalizeOrderNumber_)).forEach(n => { pickerByOrder[n] = String(r.picker_name).slice(0, 80); });   // also orders still under their DN
  });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const fills = [];
    let alreadySet = 0, notFound = 0;
    rows.forEach((r, i) => {
      const ord = normalizeOrderNumber_(r[col.orderNumber]);
      if (!ord) return;
      const picker = pickerByOrder[ord];
      if (!picker) { notFound++; return; }
      if (String(r[col.picker] || '').trim()) { alreadySet++; return; }   // never overwrite a picker
      fills.push({ row: i, orderNumber: ord, picker: picker });
    });
    if (opts.apply && fills.length) {
      if (typeof sheet.getRange === 'function') {
        fills.forEach(f => sheet.getRange(f.row + 2, col.picker + 1).setValue(f.picker));   // only the Picker cell
        SpreadsheetApp.flush();
      }
    }
    return {
      ok: true, applied: Boolean(opts.apply), fills: fills.map(f => ({ orderNumber: f.orderNumber, picker: f.picker })),
      alreadySet: alreadySet, notFound: notFound, wmsRecords: got.records.length, pickers: stats
    };
  } finally {
    lock.releaseLock();
  }
}

/** Before a WMS pull adds orders: copy of the Orders tab ("Orders backup 2026-11-27 14:50"); the newest 3 are kept. */
/**
 * Sets the Ship / Appt Date of existing orders (blank clears it). Only that field and Updated change —
 * not Entered By or anything else; orders not in Order Intake are reported, never created.
 */
/**
 * Pick planner: a picker / driver assigned there overwrites the Picker on those orders in Order Intake,
 * so both pages show the same person. Only the Picker (and Updated) columns are written.
 */
function setOrderPicker_(orderNumbers, picker, by) {
  by = String(by || '').trim();
  if (!by) return { ok: false, error: 'Enter your name first' };
  if (!Array.isArray(orderNumbers) || !orderNumbers.length) return { ok: false, error: 'No orders given' };
  if (orderNumbers.length > DELETE_ORDERS_MAX_) return { ok: false, error: 'At most ' + DELETE_ORDERS_MAX_ + ' orders at a time' };
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const value = cleanOrderValue_(ORDER_FIELDS_[col.picker], picker == null ? '' : picker);
  if (!value) return { ok: false, error: 'No picker name' };
  const want = {};
  const lately = dnSwitchedLately_() ? dnToOrder_() : {};
  orderNumbers.forEach(n => { const k = normalizeOrderNumber_(n); if (k) want[lately[k] || k] = true; });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const now = new Date();
    const found = {};
    let updated = 0;
    const pk = rows.map(r => [r[col.picker]]);
    const upd = rows.map(r => [r[col.updatedAt]]);
    rows.forEach((r, i) => {
      const k = normalizeOrderNumber_(r[0]);
      if (!k || !want[k]) return;
      found[k] = true;
      if (String(pk[i][0] || '') === value) return;
      pk[i][0] = value;
      upd[i][0] = now;
      updated++;
    });
    if (updated) {
      sheet.getRange(2, col.picker + 1, rows.length, 1).setNumberFormat('@').setValues(pk);
      sheet.getRange(2, col.updatedAt + 1, rows.length, 1).setValues(upd);
    }
    console.log('setOrderPicker: ' + by + ' set ' + updated + ' order(s) to "' + value + '" in ' + ACTIVE_WH_.ordersSheet);
    return { ok: true, updated: updated, picker: value, notFound: Object.keys(want).filter(k => !found[k]) };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

function setShipDates_(orderNumbers, shipDate, options) {
  const by = String((options && options.by) || '').trim();
  if (!by) return { ok: false, error: 'Enter your name first' };
  if (!Array.isArray(orderNumbers) || !orderNumbers.length) return { ok: false, error: 'No orders selected' };
  if (orderNumbers.length > DELETE_ORDERS_MAX_) return { ok: false, error: 'At most ' + DELETE_ORDERS_MAX_ + ' orders at a time' };
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const value = cleanOrderValue_(ORDER_FIELDS_[col.shipDate], shipDate == null ? '' : shipDate);
  const want = {};
  orderNumbers.forEach(n => { const k = normalizeOrderNumber_(n); if (k) want[k] = true; });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const now = new Date();
    const found = {};
    let updated = 0;
    // Whole columns are read and written once (fast for many orders); other columns are not touched
    const ship = rows.map(r => [r[col.shipDate]]);
    const upd = rows.map(r => [r[col.updatedAt]]);
    rows.forEach((r, i) => {
      const k = normalizeOrderNumber_(r[0]);
      if (!k || !want[k]) return;
      found[k] = true;
      ship[i][0] = value;
      upd[i][0] = now;
      updated++;
    });
    if (updated) {
      sheet.getRange(2, col.shipDate + 1, rows.length, 1).setNumberFormat('@').setValues(ship);
      sheet.getRange(2, col.updatedAt + 1, rows.length, 1).setValues(upd);
    }
    const notFound = Object.keys(want).filter(k => !found[k]);
    console.log('setShipDates: ' + by + ' set ' + updated + ' order(s) to "' + value + '" in ' + ACTIVE_WH_.ordersSheet);
    return { ok: true, updated: updated, shipDate: value, notFound: notFound };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Sets Shipped Date on many orders at once. items: [{ orderNumber, shippedDate }] (YYYY-MM-DD, '' clears).
 * Orders that shipped over the staging board are left alone: the board's date is the record for them.
 */
function setShippedDates_(items, options) {
  const by = String((options && options.by) || '').trim();
  if (!by) return { ok: false, error: 'Enter your name first' };
  if (!Array.isArray(items) || !items.length) return { ok: false, error: 'No orders given' };
  if (items.length > DELETE_ORDERS_MAX_) return { ok: false, error: 'At most ' + DELETE_ORDERS_MAX_ + ' orders at a time' };
  const want = {};
  for (const it of items) {
    const k = normalizeOrderNumber_(it && it.orderNumber);
    if (!k) continue;
    const v = String((it && it.shippedDate) == null ? '' : it.shippedDate).trim();
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, error: 'Shipped date must be YYYY-MM-DD (' + k + ')' };
    want[k] = v;
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const col = {};
    ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const now = new Date();
    const found = {}, skippedBoard = [];
    let updated = 0;
    const shipped = rows.map(r => [r[col.shippedDate]]);
    const upd = rows.map(r => [r[col.updatedAt]]);
    rows.forEach((r, i) => {
      const k = normalizeOrderNumber_(r[0]);
      if (!k || !Object.prototype.hasOwnProperty.call(want, k)) return;
      found[k] = true;
      if (Number(r[col.palletsShipped]) > 0) { skippedBoard.push(k); return; }
      if (String(r[col.shippedDate] || '') === want[k]) return;
      shipped[i][0] = want[k];
      upd[i][0] = now;
      updated++;
    });
    if (updated) {
      sheet.getRange(2, col.shippedDate + 1, rows.length, 1).setNumberFormat('@').setValues(shipped);
      sheet.getRange(2, col.updatedAt + 1, rows.length, 1).setValues(upd);
    }
    const notFound = Object.keys(want).filter(k => !found[k]);
    console.log('setShippedDates: ' + by + ' set ' + updated + ' order(s) in ' + ACTIVE_WH_.ordersSheet);
    return { ok: true, updated: updated, skippedBoardShipped: skippedBoard, notFound: notFound };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------------------------
// Lane flash: a search on the staging page (order, location, carrier) makes the matching lanes
// flash on the TV dashboard. Kept ~90 s in the script cache only — never in the board.
// ---------------------------------------------------------------------------------------------
const LANE_FLASH_TTL_S_ = 90;
function laneFlashKey_() { return 'LANE_FLASH_' + (ACTIVE_WH_.stateSheet || ''); }

/** payload: { label, kind: 'order' | 'location' | 'carrier' | 'search', lanes: [lane names] } */
function flashLanes_(payload) {
  const p = payload || {};
  const lanes = (Array.isArray(p.lanes) ? p.lanes : []).map(x => String(x || '').trim().slice(0, 40)).filter(Boolean);
  if (!lanes.length) return { ok: false, error: 'No lanes to flash' };
  if (lanes.length > 80) return { ok: false, error: 'Too many lanes — search for something more specific' };
  const kind = ['order', 'location', 'carrier', 'search'].indexOf(p.kind) !== -1 ? p.kind : 'search';
  const flash = { id: Utilities.getUuid ? Utilities.getUuid() : String(Date.now()) + Math.random(), at: Date.now(), kind: kind,
    label: String(p.label || '').trim().slice(0, 80), lanes: lanes };
  CacheService.getScriptCache().put(laneFlashKey_(), JSON.stringify(flash), LANE_FLASH_TTL_S_);
  return { ok: true, id: flash.id };
}

/** The last lane flash (or null), with how long ago it was sent (ageMs, by the server's clock). */
function readLaneFlash_() {
  try {
    const f = JSON.parse(CacheService.getScriptCache().get(laneFlashKey_()) || 'null');
    if (!f || !f.id) return null;
    f.ageMs = Math.max(0, Date.now() - Number(f.at || 0));
    return f;
  } catch (e) { return null; }
}

const DELETE_ORDERS_MAX_ = 2000;

/**
 * Deletes orders (e.g. a batch imported by mistake). CS code only.
 * - Orders with pallets on the floor or shipped are never deleted (reported in keptOnBoard).
 * - Every deleted row is first copied, with who / when, to the "<Orders> Deleted" tab, so it can be put back.
 * options: { by: name }
 */
function deleteOrders_(orderNumbers, options) {
  const opts = options || {};
  const by = String(opts.by || '').trim().slice(0, 80);
  if (!by) return { ok: false, error: 'Enter your name first' };
  if (!Array.isArray(orderNumbers) || !orderNumbers.length) return { ok: false, error: 'No orders selected' };
  if (orderNumbers.length > DELETE_ORDERS_MAX_) return { ok: false, error: 'At most ' + DELETE_ORDERS_MAX_ + ' orders at a time' };
  const want = {};
  orderNumbers.forEach(n => { const k = normalizeOrderNumber_(n); if (k) want[k] = true; });

  // Orders the floor has touched stay
  let onBoard = {};
  try {
    const board = loadBoardState_();
    const state = board.ok && board.stateJson ? JSON.parse(board.stateJson) : {};
    onBoard = boardProgress_(state);
  } catch (e) {
    return { ok: false, error: 'Could not read the staging board, so nothing was deleted: ' + e };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getOrdersSheet_();
    const rows = readOrderRows_(sheet);
    const del = [], keptOnBoard = [];
    const found = {};
    rows.forEach((r, i) => {
      const k = normalizeOrderNumber_(r[0]);
      if (!k || !want[k]) return;
      found[k] = true;
      const p = onBoard[k];
      if (p && (p.staged > 0 || p.shipped > 0)) { keptOnBoard.push(k); return; }
      del.push(i);
    });
    const notFound = Object.keys(want).filter(k => !found[k]);
    if (!del.length) return { ok: true, deleted: 0, deletedOrders: [], keptOnBoard: keptOnBoard, notFound: notFound };

    // 1) Keep a copy of every row being deleted
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const logName = ACTIVE_WH_.ordersSheet + ' Deleted';
    let log = ss.getSheetByName(logName);
    if (!log) {
      log = ss.insertSheet(logName);
      log.getRange(1, 1, 1, ORDER_FIELDS_.length + 2).setValues([ORDER_FIELDS_.map(f => f.header).concat(['Deleted At', 'Deleted By'])]);
      if (log.setFrozenRows) log.setFrozenRows(1);
    }
    const now = new Date();
    const copy = del.map(i => rows[i].slice(0, ORDER_FIELDS_.length).concat([now, by]));
    const start = Math.max(log.getLastRow(), 1) + 1;
    log.getRange(start, 1, copy.length, ORDER_FIELDS_.length + 2).setValues(copy);

    // 2) Delete, bottom-up, in runs of neighbouring rows
    const sheetRows = del.map(i => i + 2).sort((a, b) => b - a);
    let i = 0;
    while (i < sheetRows.length) {
      let j = i;
      while (j + 1 < sheetRows.length && sheetRows[j + 1] === sheetRows[j] - 1) j++;
      sheet.deleteRows(sheetRows[j], j - i + 1);
      i = j + 1;
    }
    const deletedOrders = del.map(i => normalizeOrderNumber_(rows[i][0]));
    console.log('deleteOrders: ' + by + ' deleted ' + deletedOrders.length + ' order(s) in ' + ACTIVE_WH_.ordersSheet);
    return { ok: true, deleted: deletedOrders.length, deletedOrders: deletedOrders, keptOnBoard: keptOnBoard, notFound: notFound, logSheet: logName };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

function backupOrdersSheet_(sheet) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!sheet || typeof sheet.copyTo !== 'function' || typeof ss.getSheets !== 'function') return;
    const base = ACTIVE_WH_.ordersSheet + ' backup ';
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone ? Session.getScriptTimeZone() : 'America/Los_Angeles', 'yyyy-MM-dd HH:mm:ss');
    const copy = sheet.copyTo(ss);
    copy.setName(base + stamp);
    const old = ss.getSheets().filter(s => s.getName().indexOf(base) === 0).sort((a, b) => (a.getName() < b.getName() ? 1 : -1));
    old.slice(WMS_PULL_KEEP_BACKUPS_).forEach(s => ss.deleteSheet(s));
  } catch (e) {
    // A failed backup never blocks the import (it only adds rows), but say so in the log
    console.warn('Orders backup before WMS pull failed: ' + e);
  }
}


// =====================================================================================
// Pick planning: the Pick Planner saves the day's pick lists here, the Picker Group Board
// reads them and both set each list's pick status, so every device sees the same thing.
// One "Pick Plan" tab per warehouse; each document (plan, status, settings) is JSON split
// into chunks (a cell holds max 50,000 characters): columns Key | Part | Updated | Data.
// =====================================================================================
const PICK_DOCS_ = ['plan', 'status', 'settings'];
const PICK_STATUSES_ = ['waiting', 'picking', 'picked', 'packed'];
const PICK_MAX_LISTS_ = 3000;
const PICK_TEXT_MAX_ = 120;
const PICK_PRIOS_ = ['', 'rush', 'hold'];

/** Changes made by hand after the arrangement, per order #: { group, picker, prio } */
function cleanPickAdjust_(adjust) {
  const out = {};
  if (!adjust || typeof adjust !== 'object' || Array.isArray(adjust)) return out;
  Object.keys(adjust).slice(0, 5000).forEach(k => {
    const a = adjust[k] || {};
    const key = pickText_(k).trim();
    const e = { group: pickText_(a.group), picker: pickText_(a.picker), prio: PICK_PRIOS_.indexOf(String(a.prio || '')) === -1 ? '' : String(a.prio || '') };
    if (key && (e.group || e.picker || e.prio)) out[key] = e;
  });
  return out;
}

function getPickSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ACTIVE_WH_.pickSheet);
  if (!sheet) {
    sheet = ss.insertSheet(ACTIVE_WH_.pickSheet);
    sheet.getRange(1, 1, 1, 4).setValues([['Key', 'Part', 'Updated', 'Data']]).setFontWeight('bold');
    sheet.getRange('D:D').setNumberFormat('@');
  }
  return sheet;
}

function readPickRows_(sheet) {
  const last = sheet.getLastRow();
  return last < 2 ? [] : sheet.getRange(2, 1, last - 1, 4).getValues();
}

/** { value, updatedAt } of one document, or null if it was never saved. */
function readPickDoc_(rows, key) {
  const mine = rows.filter(r => String(r[0]) === key).sort((a, b) => Number(a[1]) - Number(b[1]));
  if (!mine.length) return null;
  const json = mine.map(r => String(r[3] || '').replace(CHUNK_PREFIX, '')).join('');
  const updated = mine[0][2];
  return { value: JSON.parse(json), updatedAt: updated instanceof Date ? updated.toISOString() : String(updated || '') };
}

/** Replaces one document; the other documents' rows stay as they are. */
function writePickDoc_(sheet, rows, key, value) {
  const json = JSON.stringify(value);
  const now = new Date();
  const fresh = [];
  for (let i = 0, part = 0; i < json.length || part === 0; i += CHUNK_SIZE, part++) {
    fresh.push([key, part, now, CHUNK_PREFIX + json.slice(i, i + CHUNK_SIZE)]);
  }
  const keep = rows.filter(r => String(r[0]) !== key && PICK_DOCS_.indexOf(String(r[0])) !== -1);
  const all = keep.concat(fresh);
  sheet.getRange(2, 1, all.length, 4).setValues(all);
  const extra = rows.length - all.length;
  if (extra > 0) sheet.deleteRows(all.length + 2, extra);
  return now.toISOString();
}

const pickText_ = v => String(v == null ? '' : v).slice(0, PICK_TEXT_MAX_);
const pickNum_ = v => (isFinite(Number(v)) ? Number(v) : 0);

/** Everything the board and the planner need in one read. */
function loadPickPlan_() {
  try {
    const rows = readPickRows_(getPickSheet_());
    const plan = readPickDoc_(rows, 'plan');
    const status = readPickDoc_(rows, 'status');
    const settings = readPickDoc_(rows, 'settings');
    return { ok: true, plan: plan ? plan.value : null, planUpdatedAt: plan ? plan.updatedAt : '',
      status: status ? status.value : {}, settings: settings ? settings.value : null };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Pick planner: several spellings of one picker / driver become one name everywhere:
 * the Picker on orders in Order Intake, the driver on pick statuses, the picker on the saved plan and its
 * hand adjustments, and the planner roster (groups joined). The merge is remembered (settings.nameFixes),
 * so orders imported later with the old spelling get the kept name.
 */
function mergePickerNames_(fromNames, toName, by) {
  by = String(by || '').trim();
  if (!by) return { ok: false, error: 'Enter your name first' };
  const to = String(toName == null ? '' : toName).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!to) return { ok: false, error: 'Name to keep is missing' };
  const from = (Array.isArray(fromNames) ? fromNames : []).map(n => String(n == null ? '' : n).replace(/\s+/g, ' ').trim()).filter(n => n && n !== to);
  if (!from.length) return { ok: true, orders: 0, statuses: 0, lists: 0, roster: 0 };
  if (from.length > 50) return { ok: false, error: 'At most 50 names at a time' };
  // each name given, and any spelling of it (or of the kept name) that differs only in case, spaces, dots or accents
  const keys = {}; from.concat([to]).forEach(n => { const k = pickNameKey_(n); if (k) keys[k] = true; });
  const hit = v => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return !!t && t !== to && !!keys[pickNameKey_(t)]; };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy — try again' };
  try {
    const out = { ok: true, orders: 0, statuses: 0, lists: 0, roster: 0 };
    // Order Intake: the Picker column only
    const col = {}; ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
    const osheet = getOrdersSheet_();
    const rows = readOrderRows_(osheet);
    if (rows.length) {
      const pk = rows.map(r => [r[col.picker]]), upd = rows.map(r => [r[col.updatedAt]]), now = new Date();
      rows.forEach((r, i) => { if (hit(pk[i][0])) { pk[i][0] = to; upd[i][0] = now; out.orders++; } });
      if (out.orders) {
        osheet.getRange(2, col.picker + 1, rows.length, 1).setNumberFormat('@').setValues(pk);
        osheet.getRange(2, col.updatedAt + 1, rows.length, 1).setValues(upd);
      }
    }
    // Pick Plan tab: statuses, plan, settings
    const sheet = getPickSheet_();
    let prow = readPickRows_(sheet);
    const st = readPickDoc_(prow, 'status');
    if (st && st.value && typeof st.value === 'object') {
      Object.keys(st.value).forEach(id => { const e = st.value[id]; if (e && typeof e === 'object' && hit(e.driver)) { e.driver = to; out.statuses++; } });
      if (out.statuses) { writePickDoc_(sheet, prow, 'status', st.value); prow = readPickRows_(sheet); }
    }
    const pl = readPickDoc_(prow, 'plan');
    if (pl && pl.value) {
      let n = 0;
      (pl.value.lists || []).forEach(l => { if (hit(l.picker)) { l.picker = to; n++; } });
      const adj = pl.value.adjust || {};
      Object.keys(adj).forEach(k => { if (adj[k] && hit(adj[k].picker)) { adj[k].picker = to; n++; } });
      out.lists = n;
      if (n) { writePickDoc_(sheet, prow, 'plan', pl.value); prow = readPickRows_(sheet); }
    }
    const se = readPickDoc_(prow, 'settings');
    const sv = se && se.value && typeof se.value === 'object' ? se.value : {};
    const ps = Array.isArray(sv.pickers) ? sv.pickers : [];
    let keep = ps.find(p => p && String(p.name || '').replace(/\s+/g, ' ').trim() === to);
    const gone = ps.filter(p => p && hit(p.name));
    if (gone.length) {
      if (!keep) { keep = gone.shift(); keep.name = to; }
      const gs = {};
      [keep].concat(gone).forEach(p => { (Array.isArray(p.groups) ? p.groups : [p.group]).forEach(g => { if (g) gs[g] = true; }); });
      if (Object.keys(gs).length) { keep.groups = Object.keys(gs); keep.group = keep.groups[0]; }
      if (!keep.team) { const t = gone.find(p => p.team); if (t) keep.team = t.team; }
      sv.pickers = ps.filter(p => gone.indexOf(p) === -1);
      out.roster = gone.length;
    }
    sv.nameFixes = sv.nameFixes && typeof sv.nameFixes === 'object' ? sv.nameFixes : {};
    from.forEach(n => { const k = pickNameKey_(n); if (k) sv.nameFixes[k] = to; });
    sv.nameFixes[pickNameKey_(to)] = to;
    writePickDoc_(sheet, prow, 'settings', sv);
    SpreadsheetApp.flush();
    console.log('mergePickerNames: ' + by + ' merged ' + JSON.stringify(from) + ' into "' + to + '": ' + JSON.stringify(out));
    return out;
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/** "1.9" < "1.20": compares version numbers part by part */
function pickVersionCmp_(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

/** The planner saves the arranged day: pick lists (one per ticket) plus which orders are arranged. */
function savePickPlan_(plan, by) {
  const p = plan || {};
  if (!Array.isArray(p.lists)) return { ok: false, error: 'The plan has no pick lists' };
  if (p.lists.length > PICK_MAX_LISTS_) return { ok: false, error: 'Too many pick lists (max ' + PICK_MAX_LISTS_ + ')' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.day || ''))) return { ok: false, error: 'Plan day must be YYYY-MM-DD' };
  // A planner page left open from an older version (cached) would keep saving its own, wrong lists over the
  // current ones and the board would flip between them. Such pages send no version, or an older one: refuse them.
  const ver = String(p.version || '');
  if (!/^\d+(\.\d+)*$/.test(ver)) return { ok: false, outdated: true, error: 'This Pick Planner page is out of date. Refresh it (Ctrl+Shift+R).' };
  const clean = {
    day: String(p.day),
    version: ver,
    savedBy: pickText_(by),
    lists: p.lists.map(l => ({
      id: pickText_(l.id), pl: pickText_(l.pl), order: pickText_(l.order), part: pickNum_(l.part), parts: pickNum_(l.parts), cartons: pickNum_(l.cartons),
      group: pickText_(l.group), lane: pickText_(l.lane), sub: l.sub == null ? null : pickNum_(l.sub), channel: pickText_(l.channel), unmatched: Boolean(l.unmatched),
      prev: pickNum_(l.prev), frd: pickText_(l.frd), carrier: pickText_(l.carrier), rel: pickNum_(l.rel), at: pickText_(l.at), picker: pickText_(l.picker), start: pickText_(l.start),
      prio: PICK_PRIOS_.indexOf(String(l.prio || '')) === -1 ? '' : String(l.prio)
    })).filter(l => l.id),
    pickers: (Array.isArray(p.pickers) ? p.pickers : []).slice(0, 200).map(x => ({ name: pickText_(x.name), group: pickText_(x.group), team: pickText_(x.team) })),
    arranged: (Array.isArray(p.arranged) ? p.arranged : []).slice(0, 10000).map(pickText_),
    runs: (Array.isArray(p.runs) ? p.runs : []).slice(-50),
    adjust: cleanPickAdjust_(p.adjust)
  };
  if (dnSwitchedLately_()) renamePlanOrders_(clean, dnToOrder_());
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getPickSheet_();
    const rows = readPickRows_(sheet);
    const cur = readPickDoc_(rows, 'plan');
    const curVer = cur && cur.value && cur.value.version;
    if (curVer && pickVersionCmp_(ver, curVer) < 0) return { ok: false, outdated: true, error: 'This Pick Planner page is v' + ver + ' but v' + curVer + ' is in use. Refresh it (Ctrl+Shift+R).' };
    const updatedAt = writePickDoc_(sheet, rows, 'plan', clean);
    SpreadsheetApp.flush();
    return { ok: true, updatedAt: updatedAt, lists: clean.lists.length };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/** Planner rules shared by every PC: pickers (group, LTL sub-team, speed), customer words per group, timings. */
function savePickSettings_(settings, by) {
  const s = settings || {};
  if (typeof s !== 'object' || Array.isArray(s)) return { ok: false, error: 'Settings must be an object' };
  const json = JSON.stringify(s);
  if (json.length > 100000) return { ok: false, error: 'Settings are too large' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getPickSheet_();
    const rows = readPickRows_(sheet);
    // name merges (mergePickerNames) are kept: the planner page doesn't send them
    const prev = readPickDoc_(rows, 'settings');
    const fixes = Object.assign({}, prev && prev.value && prev.value.nameFixes, s.nameFixes);
    const updatedAt = writePickDoc_(sheet, rows, 'settings', Object.assign({}, s, { nameFixes: fixes, savedBy: pickText_(by) }));
    SpreadsheetApp.flush();
    return { ok: true, updatedAt: updatedAt };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * One pick list's status: waiting | picking | picked | packed (packed carries the pallet qty).
 * Returns the whole status map so the page is up to date after every tap.
 */
/**
 * Pick list status: waiting → picking (assigned to a driver) → picked (driver scanned it finished) → packed (packer entered pallets).
 * driver: who picks it (set when the list is assigned). Each step keeps when and by whom it happened
 * (assignedAt/By, pickedAt/By, packedAt/By), so earlier steps are not lost when the next one is scanned.
 */
function setPickStatus_(listId, status, by, pallets, driver) {
  const id = currentListId_(pickText_(listId).trim());
  const st = String(status || '').toLowerCase();
  if (!id) return { ok: false, error: 'Pick list is missing' };
  if (PICK_STATUSES_.indexOf(st) === -1) return { ok: false, error: 'Status must be ' + PICK_STATUSES_.join(', ') };
  let qty = null;
  if (st === 'packed') {
    qty = Number(pallets);
    if (!isFinite(qty) || qty < 0 || Math.floor(qty) !== qty || qty > 999) return { ok: false, error: 'Pallet qty must be a whole number' };
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getPickSheet_();
    const rows = readPickRows_(sheet);
    const doc = readPickDoc_(rows, 'status');
    const map = doc && doc.value && typeof doc.value === 'object' ? doc.value : {};
    const wasPacked = Boolean(map[id] && map[id].s === 'packed');
    if (st === 'waiting') delete map[id];
    else {
      const prev = map[id] && typeof map[id] === 'object' ? map[id] : {};
      const now = new Date().toISOString(), who = pickText_(by);
      const e = Object.assign({}, prev, { s: st, by: who, at: now, pallets: qty });
      const packedBefore = prev.s === 'packed' && st === 'packed' ? prev.packedAt : '';
      const d = pickText_(driver).trim();
      if (d) e.driver = d.slice(0, 80);
      const step = { picking: 'assigned', picked: 'picked', packed: 'packed' }[st];
      e[step + 'At'] = now; e[step + 'By'] = who;
      if (packedBefore) e.packedAt = packedBefore;   // a corrected pallet qty: packing was done when it was first entered
      map[id] = e;
    }
    writePickDoc_(sheet, rows, 'status', map);
    if (st === 'packed' || wasPacked) {
      // The pick status is saved either way; the next packed list fills in what is missing here
      try {
        const plan = readPickDoc_(rows, 'plan');
        syncReadyToOrders_(map, plan && plan.value && plan.value.lists, id);
      } catch (err) { console.error('Order ready date for ' + id + ' not written: ' + err); }
    }
    SpreadsheetApp.flush();
    return { ok: true, status: map };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Order Intake's Order Ready At / Pallets Packed, from the pick statuses. The order of listId is brought up to date:
 * filled when all its pick lists are packed, emptied when one goes back. Other packed orders only get a missing
 * ready time (e.g. packed before this column existed); their pallet qty is left alone, so orders that shipped
 * earlier don't turn into part shipped. The caller holds the lock.
 */
function syncReadyToOrders_(map, lists, listId) {
  if (!ACTIVE_WH_.ordersSheet) return;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ACTIVE_WH_.ordersSheet);
  if (!sheet || sheet.getLastRow() < 2) return;
  getOrdersSheet_();   // adds the headers to an older tab
  const orderOf = {}, idsOf = {};
  const put = (id, order) => {
    const ord = normalizeOrderNumber_(order);
    if (!ord || orderOf[id]) return;
    orderOf[id] = ord;
    (idsOf[ord] = idsOf[ord] || []).push(id);
  };
  (Array.isArray(lists) ? lists : []).forEach(l => { if (l && l.id) put(String(l.id), l.order); });
  // Lists no longer in the plan: the id is the order number, "DN123#2" for a part. An order still in the plan goes by the plan.
  const inPlan = Object.assign({}, idsOf);
  Object.keys(map).concat(listId).forEach(id => {
    const ord = String(id).replace(/#\d+$/, '');
    if (!inPlan[normalizeOrderNumber_(ord)]) put(id, ord);
  });
  const target = orderOf[listId] || normalizeOrderNumber_(String(listId).replace(/#\d+$/, ''));
  const col = {};
  ORDER_FIELDS_.forEach((f, i) => { col[f.key] = i; });
  const rows = readOrderRows_(sheet);
  let changed = false;
  const block = rows.map(r => {
    const ord = normalizeOrderNumber_(r[0]);
    const cur = [r[col.readyAt], r[col.palletsPacked]];
    const ids = ord && idsOf[ord];
    if (!ids && ord !== target) return cur;
    const all = (ids || []).map(id => map[id]);
    const done = all.length > 0 && all.every(e => e && e.s === 'packed');
    const ms = done ? Math.max.apply(null, all.map(e => Date.parse(e.packedAt || e.at) || 0)) : 0;
    const at = ms ? new Date(ms) : '';
    if (ord !== target) {
      if (cur[0] || !at) return cur;
      changed = true;
      return [at, cur[1]];
    }
    changed = true;
    // 0 pallets (packed on a combined parcel pallet): the count is on the PCL
    return [at, done ? all.reduce((n, e) => n + (Number(e.pallets) || 0), 0) || '' : ''];
  });
  if (!changed) return;
  sheet.getRange(2, col.readyAt + 1, block.length, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sheet.getRange(2, col.palletsPacked + 1, block.length, 1).setNumberFormat('0');
  sheet.getRange(2, col.readyAt + 1, block.length, 2).setValues(block);
}

/**
 * Paperwork: the printed picklist came back to the office. The Scan Station's driver assignment is the "sent out" scan
 * (assignedAt); this stamps paperBackAt / paperBackBy on the same status entry. undo: true takes the stamp off.
 */
function setPicklistBack_(listId, by, undo) {
  let want = pickText_(listId).trim().toUpperCase().replace(/\s+/g, '');
  const who = pickText_(by).trim();
  if (!want) return { ok: false, error: 'Scan or type a picklist number' };
  if (!who && !undo) return { ok: false, error: 'Enter your name first' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getPickSheet_();
    const rows = readPickRows_(sheet);
    const doc = readPickDoc_(rows, 'status');
    const map = doc && doc.value && typeof doc.value === 'object' ? doc.value : {};
    let id = Object.keys(map).find(k => k.toUpperCase() === want);
    if (!id) {   // a DN scanned or typed: the list goes by its SPK
      const spk = dnToOrder_()[want];
      if (spk) { want = spk; id = Object.keys(map).find(k => k.toUpperCase() === spk); }
    }
    if (!id) {
      const parts = Object.keys(map).filter(k => k.toUpperCase().replace(/-\d{1,2}$/, '') === want);
      if (parts.length) return { ok: false, error: 'Order ' + want + ' has ' + parts.length + ' picklists (' + parts.join(', ') + '). Scan the picklist number.', parts: parts };
      return { ok: false, notAssigned: true, error: want + ' was never assigned to a driver at the Scan Station, so it was not sent out yet.' };
    }
    const e = Object.assign({}, map[id]);
    if (undo) { delete e.paperBackAt; delete e.paperBackBy; }
    else if (e.paperBackAt) return { ok: true, id: id, already: true, entry: e };
    else { e.paperBackAt = new Date().toISOString(); e.paperBackBy = who.slice(0, 80); }
    map[id] = e;
    writePickDoc_(sheet, rows, 'status', map);
    SpreadsheetApp.flush();
    return { ok: true, id: id, entry: e };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/** Clears picking / picked marks. keepPacked: lists already packed (pallet qty entered) stay packed. */
function clearPickStatus_(keepPacked) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Busy — try again' };
  try {
    const sheet = getPickSheet_();
    const rows = readPickRows_(sheet);
    const doc = readPickDoc_(rows, 'status');
    const map = {};
    if (keepPacked && doc && doc.value) Object.keys(doc.value).forEach(k => { if (doc.value[k] && doc.value[k].s === 'packed') map[k] = doc.value[k]; });
    writePickDoc_(sheet, rows, 'status', map);
    SpreadsheetApp.flush();
    return { ok: true, status: map };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}
