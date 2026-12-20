/* Orderflow preview: pages that pick their warehouse while loading (staging board, TV dashboard) follow the
   warehouse chosen in the test WMS. Runs before the page's own script, so it asks the WMS synchronously, once.
   With no WMS sign-in in this browser it does nothing (the page uses ?wh= / its saved warehouse, and a key). */
(function () {
  'use strict';
  const MAP = { 'ONUS-ONT': 'ONT', 'ONUS-CHINO': 'CHINO' };
  function token() {
    try {
      const d = JSON.parse(localStorage.getItem('ACCESS-TOKEN') || 'null');
      if (!d || !d.value || (d.expire != null && d.expire < Date.now())) return '';
      return String(d.value).replace(/^Bearer\s+/i, '');   // the WMS stores 'Bearer <token>'
    } catch (e) { return ''; }
  }
  function wmsWarehouse(sync) {
    const t = token();
    if (!t) return sync ? null : Promise.resolve(null);
    const read = x => { try { return x.status === 200 ? MAP[String(JSON.parse(x.responseText).data.wh).toUpperCase()] || null : null; } catch (e) { return null; } };
    const x = new XMLHttpRequest();
    x.open('GET', '/api/orderflow/info', !sync);
    x.setRequestHeader('Accept', 'application/json');
    x.setRequestHeader('Authorization', 'Bearer ' + t);
    if (sync) { try { x.send(); } catch (e) { return null; } return read(x); }
    return new Promise(resolve => { x.onload = () => resolve(read(x)); x.onerror = () => resolve(null); x.send(); });
  }
  const wh = wmsWarehouse(true);
  if (wh) {
    try { localStorage.setItem('outbound_active_warehouse', wh); localStorage.setItem('outbound_intake_warehouse', wh); } catch (e) { /* blocked */ }
    const u = new URL(location.href);
    if (u.searchParams.get('wh') && u.searchParams.get('wh').toUpperCase() !== wh) { u.searchParams.set('wh', wh); history.replaceState(null, '', u.toString()); }
  }
  // switched the warehouse in the test WMS (another tab), then came back: reload into it
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !wh) return;
    const now = await wmsWarehouse(false);
    if (now && now !== wh) {
      const u = new URL(location.href); u.searchParams.set('wh', now); location.replace(u.toString());
    }
  });
})();
