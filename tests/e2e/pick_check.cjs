// Pick Planner + Picker Group Board against the real Code.gs (fake-apps-script.mjs, in-memory sheet):
// live orders in, plan saved to the Pick Plan tab, a 2nd device's board shows it, statuses go both ways.
// Usage: npm i --no-save playwright && node tests/e2e/pick_check.cjs   (CHROME_PATH=/usr/bin/google-chrome to use an installed Chrome)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const REPO = path.resolve(__dirname, '..', '..');
const OUT = path.join(__dirname, 'out'); fs.mkdirSync(OUT, { recursive: true });
const PORT = 8791;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const post = async body => (await fetch(`http://127.0.0.1:${PORT}/exec`, { method: 'POST', body: JSON.stringify(body) })).json();
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
(async () => {
  const gas = spawn('node', [path.join(REPO, 'tests/e2e/fake-apps-script.mjs'), path.join(REPO, 'Code.gs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => gas.stdout.once('data', r));
  let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
  try {
    const now = new Date(), today = iso(now), y = new Date(now - 86400000);
    const at = (d, h, m) => { const x = new Date(d); x.setHours(h, m, 0, 0); return x.toISOString(); };
    const orders = [
      { orderNumber: 'DN-A1', customer: 'Etekcity', releasedAt: at(now, 9, 0), releaseWindow: '8:30am-10:00am', cartons: 40, orderType: 'LTL', carrier: 'Saia', shipDate: today, readyDate: today },
      { orderNumber: 'DN-A2', customer: 'Etekcity', releasedAt: at(now, 10, 15), cartons: 3, orderType: 'Drop Ship - TikTok', carrier: 'UPS', shipDate: today },
      { orderNumber: 'DN-A3', customer: 'Etekcity', releasedAt: at(now, 11, 0), cartons: 2, orderType: 'Drop Ship - VCDF', carrier: 'UPS', shipDate: today },
      { orderNumber: 'DN-B1', customer: 'MFYC', releasedAt: at(now, 9, 30), cartons: 5, orderType: 'Drop - Pena', carrier: 'FedEx', shipDate: today },
      { orderNumber: 'DN-C1', customer: 'SS', releasedAt: at(y, 15, 0), cartons: 8, orderType: 'SUB - AVC', carrier: 'UPS', shipDate: today },
      { orderNumber: 'DN-C2', customer: 'SS', releasedAt: at(now, 9, 45), cartons: 6, orderType: 'SUB - Vira', carrier: 'UPS', shipDate: today },
      { orderNumber: 'DN-N1', customer: 'MFYC', releasedAt: at(now, 9, 50), cartons: 4, orderType: 'Drop - Pena', refType: 'PO#', reference: 'PO-REF-777', shipDate: today },
      { orderNumber: 'DN-P1', customer: 'MFYC', releasedAt: at(now, 9, 40), cartons: 3, orderType: 'Drop - SS scan', carrier: 'UPS', picker: 'Ana P.', shipDate: today },
      { orderNumber: 'DN-X9', customer: 'SS', releasedAt: at(now, 9, 45), cartons: 6, orderType: 'SUB - VC', carrier: 'UPS', shipDate: today },
    ];
    const up = await post({ fn: 'upsertOrders', key: 'cs-e2e', args: [orders, { enteredBy: 'Test CS' }] });
    ok(up.ok, 'seed orders ' + JSON.stringify(up).slice(0, 120));
    const cx = await post({ fn: 'setOrderStatus', key: 'cs-e2e', args: ['DN-X9', 'Cancelled', 'Test CS'] });
    ok(cx.ok, 'cancel DN-X9');

    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {});
    // Automatic scheduling is locked off in pick-rules.js. Most checks below still test it, so those pages get it unlocked;
    // mk(name, true) opens the pages as they are on the floor.
    const mk = async (name, asIs) => {
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      await ctx.addInitScript(n => { if (!localStorage.getItem('outbound_intake_code_v1')) { localStorage.setItem('outbound_intake_code_v1', 'ont-e2e'); localStorage.setItem('outbound_intake_user', n); } }, name);
      await ctx.route('http://pick.test/**', r => { const f = path.join(REPO, new URL(r.request().url()).pathname); const ct = f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8'; let body = fs.readFileSync(f); if (!asIs && f.endsWith('pick-rules.js')) body = String(body).replace('AUTO_SCHEDULE_READY = false', 'AUTO_SCHEDULE_READY = true'); r.fulfill({ body, contentType: ct }); });
      await ctx.route('https://fonts.googleapis.com/**', r => r.fulfill({ body: '', contentType: 'text/css' }));
      await ctx.route('https://script.google.com/**', async r => { const res = await fetch(`http://127.0.0.1:${PORT}/exec`, { method: 'POST', body: r.request().postData() }); r.fulfill({ body: await res.text(), contentType: 'application/json' }); });
      const page = await ctx.newPage(); page.errs = []; page.on('pageerror', e => page.errs.push(String(e))); page.on('dialog', d => d.accept());
      return page;
    };
    // the timeline checks below need auto-scheduling (off by default since v1.13; the Scan Station section turns it off again)
    ok((await post({ fn: 'savePickSettings', key: 'ont-e2e', args: [{ settings: { autoSchedule: true } }, 'Test'] })).ok, 'seed rules: auto-scheduling on');
    const planner = await mk('Lead A');
    await planner.goto('http://pick.test/pick-planner.html');
    await planner.waitForFunction(() => /Live from Order Intake/.test(document.querySelector('#dataTag').textContent), null, { timeout: 10000 });
    const tag = await planner.textContent('#dataTag');
    ok(/8 open orders/.test(tag), 'planner loads 8 open live orders (cancelled left out): ' + tag);
    ok(/Planned · picker set/.test(await planner.textContent('#v-intake')), 'order with a picker from Order Intake is planned without a run');
    await sleep(1200);
    let dump0 = await (await fetch(`http://127.0.0.1:${PORT}/dump`)).json();
    const plan0 = (dump0.sheets['Pick Plan'] || []).filter(r => r[0] === 'plan').map(r => String(r[3]).replace(/^~/, '')).join('');
    ok(/"order":"DN-P1"[^}]*"picker":"Ana P\."/.test(plan0), 'picker-set order saved to the Sheet for the board before any run');
    await planner.click('nav.tabs button[data-view="tickets"]');
    await planner.evaluate(() => { const n = document.querySelectorAll('.picker-tabs button').length; for (let i = 0; i < n; i++) { const b = document.querySelectorAll('.picker-tabs button')[i]; if (/^Ana P\./.test(b.textContent)) { b.click(); return; } } });
    ok(!!(await planner.$('#tk-DN-P1')), "it shows on Ana P.'s picker tickets");
    await planner.click('nav.tabs button[data-view="intake"]');
    ok(/Needs carrier/.test(await planner.textContent('#v-intake')), 'order with no carrier is flagged');
    await planner.fill('#intakeQ', 'ref-777'); await sleep(200);
    const hits = await planner.$$eval('[data-selorder]', els => els.map(e => e.dataset.selorder));
    ok(hits.length === 1 && hits[0] === 'DN-N1' && /PO-REF-777/.test(await planner.textContent('#v-intake tbody')), 'search by reference finds DN-N1 and shows the reference: ' + hits.join(','));
    ok(await planner.evaluate(() => document.activeElement.id === 'intakeQ'), 'search box keeps focus while typing');
    await planner.fill('#intakeQ', ''); await sleep(200);
    await planner.screenshot({ path: path.join(OUT, 'planner-intake.png'), fullPage: false });
    await planner.click('#runBtn');
    await sleep(1500);
    let dump = await (await fetch(`http://127.0.0.1:${PORT}/dump`)).json();
    ok(dump.sheets['Pick Plan'] && dump.sheets['Pick Plan'].some(r => r[0] === 'plan'), 'plan saved to Pick Plan tab');
    // search every picker's tickets
    await planner.click('nav.tabs button[data-view="tickets"]'); await planner.fill('#ticketQ', 'dn-c'); await sleep(200);
    const found = await planner.$$eval('.ticket', els => els.map(e => e.id));
    ok(found.length === 2 && found.every(x => /DN-C/.test(x)) && await planner.evaluate(() => document.activeElement.id === 'ticketQ'), 'ticket search finds DN-C1 and DN-C2 across pickers: ' + found.join(','));
    ok(/David L\./.test(await planner.textContent('.ticket .seq .who')), 'search results show whose ticket it is');
    await planner.fill('#ticketQ', ''); await sleep(200);
    // working hours on the Plan timeline
    await planner.click('nav.tabs button[data-view="dash"]');
    await planner.fill('#wh-from', '07:00'); await planner.dispatchEvent('#wh-from', 'change'); await sleep(200);
    await planner.click('nav.tabs button[data-view="rules"]');
    ok((await planner.inputValue('#s-shiftStart')) === '07:00', 'working hours set on the timeline update Rules');
    await planner.click('nav.tabs button[data-view="dash"]');
    await planner.fill('#wh-to', '06:00'); await planner.dispatchEvent('#wh-to', 'change'); await sleep(200);
    ok((await planner.inputValue('#wh-to')) !== '06:00', 'end before start is refused');
    await planner.fill('#wh-from', '08:30'); await planner.dispatchEvent('#wh-from', 'change'); await sleep(200);

    const board = await mk('Floor B');
    await board.goto('http://pick.test/pick-board.html');
    await board.waitForSelector('li.pl', { timeout: 10000 });
    const n = await board.$$eval('li.pl', els => els.length);
    ok(n === 7, 'board on 2nd device shows 7 pick lists (no-carrier order left out): ' + n);
    const etekFirst = await board.$$eval('article.col', cols => cols.map(c => c.querySelector('h2').firstChild.textContent + ':' + [...c.querySelectorAll('li.pl .plno')].map(x => x.textContent).join(',')));
    console.log('  order:', etekFirst.join(' | '));
    ok(/Etek:DN-A3/.test(etekFirst[0]), 'VCDF DN-A3 is first in Etek');
    ok(/SS:DN-C1/.test(etekFirst[2]) && /DN-C2$/.test(etekFirst[2]), 'SS: previous-day DN-C1 first, Vira DN-C2 last');
    ok(/Live · ONUS-ONT/.test(await board.textContent('#tLive')), 'board shows live tag');
    const crews = await board.$$eval('article.col .crew', els => els.map(e => e.title));
    ok(crews.length === 3 && crews.every(t => /Carlos D\./.test(t)), 'driver set to all 3 groups is in every group crew: ' + crews.join(' | '));
    ok(/^v\d/.test(await board.textContent('#appVer')) && /^v\d/.test(await planner.textContent('#appVer')), 'version number shown on both pages');
    // the board is an overview only: tapping a list changes nothing
    await board.click('li.pl[data-id="DN-A3"]'); await board.focus('li.pl[data-id="DN-A3"]').catch(() => {}); await board.keyboard.press('Enter');
    await sleep(800);
    dump = await (await fetch(`http://127.0.0.1:${PORT}/dump`)).json();
    const stRows0 = dump.sheets['Pick Plan'].filter(r => r[0] === 'status').map(r => r[3].replace(/^~/, '')).join('');
    ok(!/DN-A3/.test(stRows0) && !/Picking/.test(await board.textContent('li.pl[data-id="DN-A3"]')) && !(await board.$('#tReset')), 'board is read-only: tapping a list changes no status, no Clear statuses button');
    // status set elsewhere (Scan Station) shows on the board
    ok(/VCDF OPEN\s*DN-A3/.test(await board.textContent('#exc')), 'dashboard: VCDF list still waiting shows in Needs attention: ' + (await board.textContent('#exc')).slice(0, 120));
    ok(await board.$$eval('#gp [data-gp]', els => els.length) === 3 && !!(await board.$('#lb-sp .chartbox svg')) && !!(await board.$('#lb-ltl .chartbox svg')), 'dashboard: 3 group progress bars and Small parcel / LTL charts');
    await post({ fn: 'setPickStatus', key: 'ont-e2e', args: ['DN-A3', 'picking', 'Floor B', null, 'Dana R.'] });
    await board.click('#tLive'); await sleep(1000);
    ok(/Picking/.test(await board.textContent('li.pl[data-id="DN-A3"]')), 'board shows Picking set from another device');
    ok(/DN-A3/.test(await board.textContent('#lb-sp tr[data-driver="Dana R."]')) && !(await board.$('#lb-ltl tr[data-driver="Dana R."]')), 'Small parcel leaderboard shows Dana R. picking DN-A3 (not on LTL)');
    ok(!/VCDF OPEN/.test(await board.textContent('#exc')), 'VCDF list leaves Needs attention once it is being picked');
    const chartTops = await board.$$eval('.lbs .chartbox', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    ok(chartTops.length === 2 && chartTops[0] === chartTops[1], 'both hourly charts line up at the same height: ' + chartTops.join(' / '));
    // planner sees it after refresh
    await planner.click('#liveBtn'); await sleep(1200);
    await planner.click('nav.tabs button[data-view="tickets"]');
    const picker = await planner.$$eval('.picker-tabs button', bs => bs.map(b => b.textContent));
    const names = await planner.$$eval('.picker-tabs button:not([data-sel="all"]) b', bs => bs.map(b => b.textContent));
    ok(names.length > 1 && names.join('|') === [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })).join('|'), 'picker tickets list pickers A to Z: ' + names.join(', '));
    console.log('  pickers:', picker.join(' / '));
    // find ticket DN-A3
    const sel = await planner.evaluate(() => { const n = document.querySelectorAll('.picker-tabs button').length; for (let i = 0; i < n; i++) { const b = document.querySelectorAll('.picker-tabs button')[i]; const t = b.textContent; b.click(); if (document.getElementById('tk-DN-A3')) return t; } return ''; });   // each click re-renders the tabs
    ok(sel, 'found DN-A3 ticket under ' + sel);
    ok(/Picking/.test(await planner.textContent('#tk-DN-A3')), 'planner ticket shows Picking from the other device');
    await planner.click('#tk-DN-A3 [data-startpack]');
    await planner.fill('#tk-DN-A3 input[type=number]', '1');
    await planner.click('#tk-DN-A3 button[type=submit]');
    await sleep(1200);
    await board.click('#tLive'); await sleep(1000);
    ok(/Packed/.test(await board.textContent('li.pl[data-id="DN-A3"]')), 'board shows Packed after planner packs it');
    const dana = await board.$$eval('#lb-sp tr[data-driver="Dana R."] td', tds => tds.map(t => t.textContent.trim()));
    ok(dana[3] === '1' && dana[4] === '2', 'leaderboard counts DN-A3 as 1 list, 2 ctn done by Dana R.: ' + dana.join(' | '));
    await board.screenshot({ path: path.join(OUT, 'board.png') });
    await board.click('#tLists'); await sleep(200);
    ok(!(await board.isVisible('#summary')) && !(await board.isVisible('#board')) && await board.isVisible('#lb-sp'), 'Hide pick lists hides the summary cards and group cards, keeps the dashboard');
    await board.click('#tLists'); await sleep(200);
    ok(await board.isVisible('#board'), 'pick lists come back');
    await board.click('#tFull'); await sleep(300);
    ok(!(await board.isVisible('header.top')) && !(await board.isVisible('#board')) && await board.isVisible('#fsClock') && await board.isVisible('#cd'), 'Full screen shows only the top section with a clock');
    await board.screenshot({ path: path.join(OUT, 'board-fullscreen.png') });
    await board.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : null); await board.keyboard.press('Escape'); await sleep(300);
    ok(await board.isVisible('header.top'), 'Esc leaves full screen');
    // rules sync to another device
    await planner.click('nav.tabs button[data-view="rules"]');
    await planner.fill('#gk-mfyc', 'mfyc\npena co');
    await planner.press('#gk-mfyc', 'Tab'); await sleep(2500);
    const p3 = await mk('Lead C'); await p3.goto('http://pick.test/pick-planner.html');
    await p3.waitForFunction(() => /Live from/.test(document.querySelector('#dataTag').textContent), null, { timeout: 10000 });
    await p3.click('nav.tabs button[data-view="rules"]');
    ok((await p3.inputValue('#gk-mfyc')) === 'mfyc\npena co', 'rules saved and loaded on another PC');
    ok(await p3.$eval('#newBadge', e => e.hidden), 'other PC sees orders as planned (arranged list shared)');
    // pick list # is the order number
    const pls = await board.$$eval('li.pl .plno', els => els.map(e => e.textContent));
    ok(pls.includes('DN-A1') && pls.every(x => /^DN-/.test(x)), 'pick list numbers are the order numbers: ' + pls.join(','));
    // adjust after the arrangement: DN-A2 (TikTok) → Rush, picker Ana P.; DN-B1 → moved to SS
    const openAdjust = async (pg, num) => {
      await pg.click('nav.tabs button[data-view="tickets"]');
      await pg.evaluate(num => { const n = document.querySelectorAll('.picker-tabs button').length; for (let i = 0; i < n; i++) { document.querySelectorAll('.picker-tabs button')[i].click(); if (document.querySelector(`[data-adjust="${num}"]`)) return; } }, num);
      await pg.click(`[data-adjust="${num}"]`);
    };
    await openAdjust(p3, 'DN-A2');
    await p3.selectOption('[data-adjustform="DN-A2"] select[name=prio]', 'rush');
    await p3.selectOption('[data-adjustform="DN-A2"] select[name=picker]', 'Ana P.');
    await p3.click('[data-adjustform="DN-A2"] button[type=submit]'); await sleep(1200);
    await openAdjust(p3, 'DN-B1');
    await p3.selectOption('[data-adjustform="DN-B1"] select[name=group]', 'ss');
    await p3.click('[data-adjustform="DN-B1"] button[type=submit]'); await sleep(1200);
    await board.click('#tLive'); await sleep(1000);
    const cols2 = await board.$$eval('article.col', cols => cols.map(c => c.querySelector('h2').firstChild.textContent + ':' + [...c.querySelectorAll('li.pl .plno')].map(x => x.textContent).join(',')));
    console.log('  after adjust:', cols2.join(' | '));
    ok(/^Etek:DN-A2,/.test(cols2[0]), 'rushed DN-A2 is first in Etek, ahead of the VCDF cut-in');
    ok(/DN-B1/.test(cols2[2]) && !/DN-B1/.test(cols2[1]), 'DN-B1 moved from MFYC to SS');
    ok(/Ana P\./.test(await board.textContent('li.pl[data-id="DN-A2"]')), 'DN-A2 assigned to Ana P. by hand');
    await board.screenshot({ path: path.join(OUT, 'board-adjusted.png') });
    // undo the run: everything back to Not planned, board empty
    await p3.click('nav.tabs button[data-view="intake"]');
    await p3.click('#undoRunBtn'); await sleep(1500);
    ok(!(await p3.$eval('#newBadge', e => e.hidden)), 'undo: orders back to Not planned');
    await board.click('#tLive'); await sleep(1000);
    ok((await board.$$eval('li.pl', els => els.map(e => e.dataset.id))).join(',') === 'DN-P1', 'undo: only the picker-set order stays on the board');
    // manual arrangement: tick DN-A1 + DN-C2 + DN-N1, assign to David L.
    for (const id of ['DN-A1', 'DN-C2', 'DN-N1']) await p3.check(`[data-selorder="${id}"]`);
    await p3.selectOption('#bulkPicker', 'David L.');
    await p3.click('#bulkAssign'); await sleep(1500);
    await board.click('#tLive'); await sleep(1000);
    const man = await board.$$eval('li.pl', els => els.filter(e => e.dataset.id !== 'DN-P1').map(e => e.dataset.id + ':' + (e.textContent.includes('David L.') ? 'David' : '?')));
    ok(man.sort().join(',') === 'DN-A1:David,DN-C2:David', 'bulk assign: 2 lists to David L., no-carrier order skipped: ' + man.join(','));
    ok(/Assigned by hand/.test(await p3.textContent('#v-intake')), 'manual assignment is logged as a run');
    await p3.click('#undoRunBtn'); await sleep(1500);
    await board.click('#tLive'); await sleep(1000);
    ok((await board.$$eval('li.pl', els => els.map(e => e.dataset.id))).join(',') === 'DN-P1', 'manual assignment can be undone');
    // sign-in box when no code
    const fresh = await browser.newContext(); await fresh.route('http://pick.test/**', r => { const f = path.join(REPO, new URL(r.request().url()).pathname); let body = fs.readFileSync(f); if (f.endsWith('pick-rules.js')) body = String(body).replace('AUTO_SCHEDULE_READY = false', 'AUTO_SCHEDULE_READY = true'); r.fulfill({ body, contentType: f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8' }); });
    await fresh.route('https://fonts.googleapis.com/**', r => r.fulfill({ body: '', contentType: 'text/css' }));
    await fresh.addInitScript(() => { if (!localStorage.getItem('opp.settings')) localStorage.setItem('opp.settings', JSON.stringify({ autoSchedule: true })); });
    const fp = await fresh.newPage(); const ferr = []; fp.on('pageerror', e => ferr.push(String(e)));
    await fp.goto('http://pick.test/pick-planner.html'); await sleep(500);
    ok(await fp.isVisible('#pc-signin'), 'not signed in: planner offers sign-in');
    await fp.screenshot({ path: path.join(OUT, 'signin.png') });
    await fp.click('[data-pc="later"]'); await sleep(300);
    ok(/Sample/.test(await fp.textContent('#dataTag')), 'Not now falls back to sample data');
    await fp.click('#runBtn'); await sleep(300);
    await fp.evaluate(() => { const d = JSON.parse(localStorage.getItem('opp.data')); d.runs.forEach(r => delete r.added); localStorage.setItem('opp.data', JSON.stringify(d)); });
    await fp.reload(); await sleep(500);
    if (await fp.isVisible('#pc-signin')) { await fp.click('[data-pc="later"]'); await sleep(200); }
    ok(await fp.$eval('#newBadge', e => e.hidden), 'old-style run: everything planned');
    ok(await fp.isEnabled('#undoRunBtn'), 'undo works for a run made before v1.3');
    await fp.click('#undoRunBtn'); await sleep(300);
    ok(!(await fp.$eval('#newBadge', e => e.hidden)) && !/Undo/.test(await fp.textContent('#v-intake')), 'old run undone: orders back to Not planned');
    // pickers named in Order Intake are added; a picker set on another group's order gets that group
    await fp.evaluate(() => { const d = JSON.parse(localStorage.getItem('opp.data')); const base = d.orders[0];
      d.orders.push(Object.assign({}, base, { orderNumber: 'DN-RN1', customer: 'SS', orderType: 'SUB - AVC', picker: 'Rosa N.', carrier: 'UPS' }));
      d.orders.push(Object.assign({}, base, { orderNumber: 'DN-AP1', customer: 'Etekcity', orderType: 'Drop Ship - TikTok', picker: 'Ana P.', carrier: 'UPS' }));
      localStorage.setItem('opp.data', JSON.stringify(d)); });
    await fp.reload(); await sleep(500);
    if (await fp.isVisible('#pc-signin')) { await fp.click('[data-pc="later"]'); await sleep(200); }
    await fp.click('nav.tabs button[data-view="rules"]');
    const roster = await fp.$$eval('.ptable tbody tr', rows => rows.map(r => { const n = r.querySelector('input[data-f="name"]'); return n ? n.value + ':' + [...r.querySelectorAll('input[data-g]:checked')].map(x => x.dataset.g).join('+') : ''; }).filter(Boolean));
    ok(roster.includes('Rosa N.:ss'), 'new picker from Order Intake added to SS: ' + roster.join(' | '));
    ok(roster.includes('Ana P.:etek+mfyc'), 'Ana P. picked an Etek order, so Etek is added to her groups');
    // small parcel pickups per carrier, several a day; speed estimates folded away
    ok(!(await fp.$eval('details.more', d => d.open)) && !(await fp.isVisible('#s-secPerCarton')), 'picking speed estimates are folded into a closed section');
    ok(!(await fp.$('#s-freightReadyBy')), 'freight ready-by time is gone');
    const upsIdx = await fp.$$eval('input[data-pp][data-f="carrier"]', els => els.findIndex(e => e.value === 'UPS'));
    await fp.fill(`#pp-t-${upsIdx}`, '11:00, 4:30 PM'); await fp.dispatchEvent(`#pp-t-${upsIdx}`, 'change'); await sleep(200);
    ok(/11:00 AM · 4:30 PM/.test(await fp.textContent(`#pp-t-${upsIdx} + small`)), 'UPS has two pickups: 11:00 AM and 4:30 PM');
    const due = await fp.evaluate(() => { const o = JSON.parse(localStorage.getItem('opp.settings')); return o.parcelPickups.find(r => r.carrier === 'UPS').times; });
    ok(due === '11:00, 4:30 PM', 'pickup times saved with the rules');
    // the Plan timeline shows one working day at a time; work past shift end rolls to the next day's page
    await fp.click('nav.tabs button[data-view="intake"]'); await fp.click('#runBtn'); await sleep(300);
    await fp.click('nav.tabs button[data-view="dash"]');
    await fp.fill('#wh-to', '09:30'); await fp.dispatchEvent('#wh-to', 'change'); await sleep(300);
    const pager = async () => (await fp.textContent('.day-pager')).replace(/\s+/g, ' ');
    ok(/Plan day · day 1 of [2-9]/.test(await pager()) && await fp.isDisabled('[aria-label="Previous day"]'), 'timeline opens on the plan day with more days to page: ' + await pager());
    const day1 = await fp.$$eval('#v-dash .g-block', els => els.length);
    await fp.click('[aria-label="Next day"]'); await sleep(200);
    ok(/Rolled over .* day 2 of/.test(await pager()) && (await fp.$$eval('#v-dash .g-block', els => els.length)) > 0, 'next day shows the rolled-over tickets: ' + await pager());
    await fp.click('[aria-label="Previous day"]'); await sleep(200);
    ok((await fp.$$eval('#v-dash .g-block', els => els.length)) === day1, 'previous day goes back to the plan day');
    // Saturday off: Friday's leftovers roll to Monday; on: to Saturday
    await fp.fill('#planDate', '2026-12-04'); await fp.dispatchEvent('#planDate', 'change'); await sleep(300);
    await fp.click('nav.tabs button[data-view="dash"]'); await fp.click('[aria-label="Next day"]'); await sleep(200);
    ok(/Mon, Dec 7/.test(await pager()), 'Saturday off: Friday work rolls to Monday: ' + await pager());
    await fp.check('#wh-sat'); await sleep(300);
    ok(/Sat, Dec 5/.test(await pager()), 'Saturday on: Friday work rolls to Saturday: ' + await pager());
    await fp.uncheck('#wh-sat'); await sleep(200);
    await fp.fill('#wh-to', '17:00'); await fp.dispatchEvent('#wh-to', 'change'); await sleep(200);
    // Picker tickets sorted by priority, under numbered tiers
    await fp.click('nav.tabs button[data-view="tickets"]'); await fp.click('[data-tsort="prio"]'); await fp.click('[data-sel="all"]'); await sleep(200);
    const tiers = await fp.$$eval('.tier-h', e => e.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
    ok(tiers.length > 1 && /^1 ?Etek/.test(tiers[0]), 'priority view groups tickets under numbered tiers: ' + tiers.slice(0, 3).join(' | '));
    const allN = await fp.$$eval('#v-tickets .ticket', e => e.length);
    ok(allN === await fp.evaluate(() => JSON.parse(localStorage.getItem('pg.feed')).lists.length), 'All tickets shows every picker\'s tickets');
    await fp.click('[data-tsort="time"]'); await sleep(100);
    ok(!(await fp.$('.tier-h')), 'By time has no tier headings');
    // Run on a pasted list: only the pasted orders join the plan
    await fp.click('nav.tabs button[data-view="intake"]');
    // take two planned orders back out first, so there is something to paste
    const two = await fp.evaluate(() => { const d = JSON.parse(localStorage.getItem('opp.data')); return (d.arranged || []).filter(n => !d.orders.find(o => o.orderNumber === n).picker).slice(-2); });
    for (const n of two) await fp.check(`[data-selorder="${n}"]`);
    await fp.click('#bulkRemove'); await sleep(300);
    const planned0 = await fp.evaluate(() => (JSON.parse(localStorage.getItem('opp.data')).arranged || []).length);
    const notPlanned = two;
    if (!(await fp.$eval('.paste-run', d => d.open))) await fp.click('.paste-run summary');
    await fp.fill('#pasteList', notPlanned[0] + '\n' + notPlanned[1] + '-2\tNOPE-404');
    await fp.click('#pasteRun'); await sleep(300);
    const arr = await fp.evaluate(() => JSON.parse(localStorage.getItem('opp.data')).arranged || []);
    ok(arr.length === planned0 + 2 && arr.includes(notPlanned[0]) && arr.includes(notPlanned[1]), 'pasted list: exactly those 2 orders (one as a pick list part) were added to the plan');
    await fp.click('nav.tabs button[data-view="intake"]');
    ok(/Not found in the released orders: NOPE-404/.test(await fp.textContent('.paste-msg')) && /Run on pasted list/.test(await fp.textContent('#v-intake')), 'pasted list: unknown numbers are listed and the run is logged');
    // Arrangement runs sits below Released orders
    const pos = await fp.$$eval('#v-intake .stack > .panel', e => e.map(x => [x.querySelector('h2').textContent, x.getBoundingClientRect().top]));
    ok(pos.length === 2 && pos[0][0] === 'Released orders' && pos[1][0] === 'Arrangement runs' && pos[1][1] > pos[0][1], 'Arrangement runs is below Released orders');
    // summary cards are filters on both tabs
    await fp.click('nav.tabs button[data-view="intake"]');
    await fp.click('[data-kf="cspicker"]'); await sleep(200);
    const csN = +(await fp.$eval('[data-kf="cspicker"] .val', e => e.textContent));
    ok(csN > 0 && (await fp.$$eval('#v-intake tbody tr [data-selorder]', e => e.length)) === csN, 'Order Intake card CS-assigned picker filters Released orders to ' + csN);
    await fp.click('[data-kf="all"]'); await sleep(150);
    await fp.click('nav.tabs button[data-view="dash"]');
    const planAll = await fp.$$eval('#orderPlanH ~ .tbl-wrap tbody tr', e => e.length);
    await fp.click('.kpi[data-pf="today"]'); await sleep(200);
    const todayN = +(await fp.$eval('.kpi[data-pf="today"] .val small', e => e.textContent.replace(/\D/g, '')));
    ok((await fp.$$eval('#orderPlanH ~ .tbl-wrap tbody tr', e => e.length)) === todayN && todayN < planAll, `Plan card Ship today filters the Order plan to ${todayN} of ${planAll}`);
    await fp.click('.filters [data-pf="all"]'); await sleep(150);
    ok((await fp.$$eval('#orderPlanH ~ .tbl-wrap tbody tr', e => e.length)) === planAll, 'Show all brings every order back');
    // How it was arranged sits below the Order plan; Released orders fits without sideways scrolling
    await fp.click('nav.tabs button[data-view="dash"]');
    const pp = await fp.$$eval('#v-dash .stack > .panel', e => e.map(x => [x.querySelector('h2').textContent, x.getBoundingClientRect().top]));
    ok(pp.length === 2 && pp[0][0] === 'Order plan' && pp[1][0] === 'How it was arranged' && pp[1][1] > pp[0][1], 'How it was arranged is below the Order plan');
    await fp.click('nav.tabs button[data-view="intake"]');
    for (const w of [1024, 1280, 390]) {
      await fp.setViewportSize({ width: w, height: 900 }); await sleep(150);
      const sw = await fp.$eval('.rel-tbl', t => t.closest('.tbl-wrap').scrollWidth - t.closest('.tbl-wrap').clientWidth);
      ok(sw <= 0, `Released orders fits ${w}px without sideways scrolling (${sw})`);
    }
    await fp.setViewportSize({ width: 1440, height: 900 });
    // As on the floor: scheduling is locked off even though the Sheet and this PC have it saved as on
    {
      const lp = await mk('Floor Lead', true);
      await lp.goto('http://pick.test/pick-planner.html'); await sleep(1500);
      const sheetOn = await lp.evaluate(() => JSON.parse(localStorage.getItem('opp.settings')).autoSchedule);
      const groups0 = await lp.evaluate(() => { const p = JSON.parse(localStorage.getItem('opp.pickers')).find(x => x.name === 'Ana P.'); return p && String(p.groups || p.group); });
      await lp.evaluate(() => {
        const g = k => JSON.parse(localStorage.getItem(k) || 'null'), set = (k, v) => localStorage.setItem(k, JSON.stringify(v));
        const d = g('opp.data'), base = d.orders.find(o => o.orderNumber === 'DN-A1');
        d.orders = [['DN-L1', 700, ''], ['DN-L2', 90, 'Ana P.'], ['DN-L3', 80, '']].map(([orderNumber, cartons, picker]) => ({ ...base, orderNumber, cartons, picker }));
        d.arranged = d.orders.map(o => o.orderNumber); d.adjust = {}; d.runs = [];
        set('opp.data', d); set('opp.mode', 'offline'); set('opp.settings', { ...g('opp.settings'), autoSchedule: true }); set('pg.status', {}); set('opp.packed', {}); set('opp.pickinfo', {});
      });
      await lp.reload(); await sleep(500);
      const feed = await lp.evaluate(() => JSON.parse(localStorage.getItem('pg.feed')).lists);
      ok(sheetOn === false && feed.length === 3 && feed.every(l => !l.start && l.pl === l.order), 'locked: a saved "on" is ignored, nothing is scheduled or split: ' + feed.map(l => l.pl).join(','));
      await lp.click('nav.tabs button[data-view="rules"]');
      ok(await lp.$eval('#s-autoSchedule', e => e.disabled && !e.checked) && /Locked off/.test(await lp.textContent('#v-rules')), 'locked: the switch in Rules is off and greyed out');
      await lp.screenshot({ path: path.join(OUT, 'locked-rules.png') });
      const groups1 = await lp.evaluate(() => { const p = JSON.parse(localStorage.getItem('opp.pickers')).find(x => x.name === 'Ana P.'); return p && String(p.groups || p.group); });
      ok(groups0 && groups1 === groups0, "an Etek order with Ana P. as picker doesn't change her groups: " + groups0 + ' → ' + groups1);
      const state = () => lp.evaluate(() => (JSON.parse(localStorage.getItem('pg.status') || '{}'))['DN-L2'] || 'waiting');
      await lp.click('nav.tabs button[data-view="scan"]'); await lp.click('[data-smode="auto"]');
      for (let i = 0; i < 2; i++) { await lp.fill('#scanIn', 'DN-L2'); await lp.press('#scanIn', 'Enter'); await sleep(300); }
      ok(await state() === 'waiting' && /Assign to Ana P\./.test(await lp.textContent('#presetDriver')) && await lp.evaluate(() => document.activeElement.id === 'scanIn'), 'a list with a picker already set is not assigned by scanning (even twice): that picker is offered');
      await lp.screenshot({ path: path.join(OUT, 'locked-preset.png') });
      await lp.click('#presetDriver'); await sleep(300);
      const drv = await lp.evaluate(() => (JSON.parse(localStorage.getItem('opp.pickinfo')) || {})['DN-L2']);
      ok(await state() === 'picking' && drv.driver === 'Ana P.', 'one tap assigns it');
      await lp.fill('#scanIn', 'DN-L1'); await lp.press('#scanIn', 'Enter'); await sleep(200);
      ok(!(await lp.$('#presetDriver')) && !!(await lp.$('.drivers button')), 'a list without a picker shows only the drivers');
      const lb = await lp.context().newPage(); lb.errs = []; lb.on('pageerror', e => lb.errs.push(String(e)));
      await lb.goto('http://pick.test/pick-board.html'); await sleep(1500);
      ok(!/sub-team/.test(await lb.textContent('#board')) && (await lb.$$('li.pl')).length > 0, 'board: LTL is one list, no sub-teams');
      ok(lp.errs.length + lb.errs.length === 0, 'no page errors with scheduling locked ' + lp.errs.concat(lb.errs).join(' | '));
      await lp.context().close();
    }
    // Big orders: auto-scheduling on splits them; off keeps one order = one picklist, except splits already on the floor
    {
      const bp = await mk('Split Test');
      await bp.goto('http://pick.test/pick-planner.html'); await sleep(1500);
      const lists = async (auto, status) => {
        await bp.evaluate(([auto, status]) => {
          const g = k => JSON.parse(localStorage.getItem(k) || 'null'), set = (k, v) => localStorage.setItem(k, JSON.stringify(v));
          const d = g('opp.data'), big = (n, picker = '') => ({ ...d.orders[0], orderNumber: n, cartons: 700, picker, carrier: 'Saia' });
          d.orders = [big('DN-BIG1'), big('DN-BIG2'), big('DN-BIG3', 'David L.')]; d.arranged = d.orders.map(o => o.orderNumber); d.adjust = {}; d.runs = [];
          set('opp.data', d); set('opp.mode', 'offline'); set('opp.settings', { ...g('opp.settings'), autoSchedule: auto }); set('pg.status', status); set('opp.packed', {});
        }, [auto, status]);
        await bp.reload(); await sleep(500);
        return bp.evaluate(() => JSON.parse(localStorage.getItem('pg.feed')).lists.map(l => l.pl).sort().join(','));
      };
      const got = {}, started = { 'DN-BIG2#1': 'picking', 'DN-BIG3#2': 'picking' };
      got.on = await lists(true, started);
      got.after = await lists(false, { 'DN-BIG2': 'picking', 'DN-BIG2#1': 'picking' });
      got.off = await lists(false, started);
      await bp.click('nav.tabs button[data-view="scan"]');
      await bp.fill('#scanIn', 'DN-BIG1-2'); await bp.press('#scanIn', 'Enter'); await sleep(200); got.slip = await bp.textContent('#v-scan .msg');
      await bp.fill('#scanIn', 'dn-big1'); await bp.press('#scanIn', 'Enter'); await sleep(200); got.whole = /700/.test(await bp.textContent('.scan-card')) ? 700 : 0;
      ok(/DN-BIG1-1,DN-BIG1-2/.test(got.on), 'auto-scheduling on: a big order is still split: ' + got.on);
      ok(/^DN-BIG1,DN-BIG2-1,DN-BIG2-2/.test(got.off), 'auto-scheduling off: one order = one picklist; a split already started stays split: ' + got.off);
      ok(/DN-BIG3-1,DN-BIG3-2/.test(got.off), 'a started split stays split when its driver was saved as the Picker');
      ok(got.whole === 700 && /Scan DN-BIG1\./.test(got.slip), 'scanning the order number finds all 700 cartons; an old -2 slip says what to scan: ' + got.slip);
      ok(got.after === 'DN-BIG1,DN-BIG2,DN-BIG3', 'whole order already assigned under its own number is not split: ' + got.after);
      ok(bp.errs.length === 0, 'no page errors in the split test ' + bp.errs.join(' | '));
      await bp.context().close();
    }
    // Scan Station (auto-scheduling off): lead assigns a driver, driver confirms picking, packer enters pallets; all saved to the Sheet
    await planner.click('nav.tabs button[data-view="rules"]'); await planner.uncheck('#s-autoSchedule'); await sleep(300);
    ok(/Picklists/.test(await planner.textContent('nav.tabs [data-view="dash"]')), 'auto-scheduling off: Plan tab becomes Picklists');
    await planner.click('nav.tabs button[data-view="scan"]');
    ok(await planner.evaluate(() => document.activeElement.id === 'scanIn'), 'Scan Station focuses the scan box');
    await planner.fill('#scanIn', 'nope-1'); await planner.press('#scanIn', 'Enter');
    ok(/No picklist/.test(await planner.textContent('#v-scan .msg')), 'unknown picklist is reported');
    await planner.fill('#scanIn', 'dn-c1'); await planner.press('#scanIn', 'Enter');
    ok(/DN-C1/.test(await planner.textContent('.scan-card')) && /Cartons/i.test(await planner.textContent('.scan-card')), 'scan shows picklist #, order # and cartons');
    await planner.evaluate(() => [...document.querySelectorAll('.drivers button')].find(b => /^David L\./.test(b.textContent)).click()); await sleep(800);
    await planner.click('[data-smode="finish"]'); await planner.fill('#scanIn', 'DN-C1'); await planner.press('#scanIn', 'Enter');
    await planner.click('#confirmPickBtn'); await sleep(800);
    await planner.click('[data-smode="pack"]'); await planner.fill('#scanIn', 'DN-C1'); await planner.press('#scanIn', 'Enter');
    ok(await planner.evaluate(() => document.activeElement.id === 'palIn'), 'packing scan jumps to the pallet box');
    await planner.fill('#palIn', '3'); await planner.press('#palIn', 'Enter'); await sleep(1200);
    const st = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status['DN-C1'] || {};
    ok(st.s === 'packed' && st.pallets === 3 && st.driver === 'David L.' && st.assignedAt && st.pickedAt && st.packedAt, 'Sheet has driver, pallets and every step: ' + JSON.stringify(st).slice(0, 160));
    // Order Intake → Picklists Back: the driver assignment is the "sent out" scan, the office scan marks it back
    {
      const ip = await mk('Office Kim'); await ip.goto('http://pick.test/intake.html'); await sleep(1500);
      await ip.click('#tabs button[data-view="paper"]'); await sleep(1500);
      ok(/DN-C1/.test(await ip.textContent('#paper-out')) && /David L\./.test(await ip.textContent('#paper-out')), 'Picklists Back: DN-C1 (assigned to David L.) is listed as still out');
      ok(await ip.evaluate(() => document.activeElement.id === 'paper-in'), 'Picklists Back: scan box is ready');
      await ip.fill('#paper-in', 'dn-c1'); await ip.press('#paper-in', 'Enter'); await sleep(1200);
      const pb = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status['DN-C1'] || {};
      ok(/DN-C1 is back in the office/.test(await ip.textContent('#paper-msg')) && /DN-C1/.test(await ip.textContent('#paper-back')) && !/DN-C1/.test(await ip.textContent('#paper-out'))
        && pb.paperBackAt && pb.paperBackBy === 'Office Kim' && pb.s === 'packed' && pb.driver === 'David L.', 'Picklists Back: scan marks DN-C1 back (time + who saved, status and driver kept): ' + JSON.stringify(pb).slice(0, 140));
      await ip.fill('#paper-in', 'DN-C1'); await ip.press('#paper-in', 'Enter'); await sleep(1000);
      ok(/already back/.test(await ip.textContent('#paper-msg')), 'Picklists Back: scanning it again says it is already back');
      await ip.fill('#paper-in', 'NOPE-9'); await ip.press('#paper-in', 'Enter'); await sleep(1000);
      ok(/never assigned/.test(await ip.textContent('#paper-msg')), 'Picklists Back: a picklist never assigned is refused');
      await ip.screenshot({ path: path.join(OUT, 'intake-paper.png') });
      await ip.click('[data-paper-undo="DN-C1"]'); await sleep(1200);
      const pu = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status['DN-C1'] || {};
      ok(!pu.paperBackAt && pu.s === 'packed' && /DN-C1/.test(await ip.textContent('#paper-out')), 'Picklists Back: Undo marks it out again');
      await ip.fill('#paper-in', 'DN-C1'); await ip.press('#paper-in', 'Enter'); await sleep(1000);
      ok(ip.errs.length === 0, 'no page errors on Order Intake ' + ip.errs.join(' | '));
      await ip.context().close();
    }
    // a released order that was never arranged gets its picklist on the first scan
    // Auto (scanner left ready, nobody clicks a tab): the number of scans picks the step
    await planner.click('[data-smode="auto"]');
    const autoId = await planner.evaluate(() => { const r = [...document.querySelectorAll('#v-dash tbody tr')].find(tr => /Not assigned/.test(tr.textContent)); return r && r.querySelector('td').textContent.trim(); });
    if (autoId) {
      await planner.fill('#scanIn', autoId); await planner.press('#scanIn', 'Enter'); await sleep(300);
      ok(await planner.$('.drivers button') && await planner.evaluate(() => document.activeElement.id === 'scanIn'), 'auto, 1st scan: driver buttons, scan box stays ready');
      const letters = await planner.$$eval('.drv-letter', els => els.map(e => [e.querySelector('b').textContent, [...e.querySelectorAll('[data-driver]')].map(b => b.dataset.driver)]));
      ok(letters.length > 1 && letters.every(([l, ns]) => ns.length && ns.every(n => n.trim()[0].toUpperCase() === l)) && letters.map(x => x[0]).join('') === letters.map(x => x[0]).sort().join(''), 'drivers grouped A-Z by first letter: ' + letters.map(([l, ns]) => l + ':' + ns.join('/')).join(' '));
      await planner.screenshot({ path: path.join(OUT, 'scan-drivers.png') });
      const drvFit = await planner.evaluate(() => { const bs = [...document.querySelectorAll('.drivers button')]; return { cols: new Set(bs.map(b => Math.round(b.getBoundingClientRect().left))).size, bottom: Math.max(...bs.map(b => b.getBoundingClientRect().bottom + scrollY)), vh: innerHeight }; });
      ok(drvFit.cols > 1 && drvFit.bottom <= drvFit.vh, 'every driver fits on one screen in columns: ' + JSON.stringify(drvFit));
      await planner.fill('#scanIn', autoId); await planner.press('#scanIn', 'Enter'); await sleep(300);
      ok(await planner.$('.drivers button') && /stays on this step/.test(await planner.textContent('.scan-card')) && (((await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status[autoId] || {}).s || 'waiting') === 'waiting', 'auto: scanning again without choosing a driver stays on the 1st step');
      await planner.evaluate(() => [...document.querySelectorAll('.drivers button')].find(b => /^David L\./.test(b.textContent)).click()); await sleep(800);
      await planner.fill('#scanIn', autoId); await planner.press('#scanIn', 'Enter'); await sleep(800);
      ok(/picking finished/.test(await planner.textContent('#v-scan .msg')), 'auto, 2nd scan: picking finished');
      await planner.fill('#scanIn', autoId); await planner.press('#scanIn', 'Enter'); await sleep(300);
      ok(await planner.evaluate(() => document.activeElement.id === 'palIn'), 'auto, 3rd scan: jumps to the pallet box');
      await planner.keyboard.type('2'); await planner.keyboard.press('Enter'); await sleep(1200);
      const sa = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status[autoId] || {};
      ok(sa.s === 'packed' && sa.pallets === 2 && sa.driver === 'David L.' && sa.pickedAt, 'auto: three scans take ' + autoId + ' to packed with 2 pallets: ' + JSON.stringify(sa).slice(0, 120));
      await planner.fill('#scanIn', autoId); await planner.press('#scanIn', 'Enter'); await sleep(300);
      await planner.keyboard.type('DN-C1'); await planner.keyboard.press('Enter'); await sleep(300);
      ok(/DN-C1/.test(await planner.textContent('.scan-card')), 'a picklist scanned into the pallet box opens that picklist');
      await planner.click('#scanClear');
      // a picklist whose order already has a picker in Order Intake: the 1st scan assigns that picker
      const preId = await planner.evaluate(() => { const r = [...document.querySelectorAll('#v-dash tbody tr')].find(tr => /Not assigned/.test(tr.textContent) && /DN-P1/.test(tr.textContent)); return r && r.querySelector('td').textContent.trim(); });
      if (preId) {
        await planner.fill('#scanIn', preId); await planner.press('#scanIn', 'Enter'); await sleep(400);
        const before = ((await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status[preId] || {}).s || 'waiting';
        await planner.click('#presetDriver'); await sleep(1000);
        const sp = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status[preId] || {};
        ok(/assigned to/.test(await planner.textContent('#v-scan .msg')) && before === 'waiting' && sp.s === 'picking' && sp.driver, 'auto: a list with its picker already set waits for one tap, then goes to that picker: ' + sp.driver);
      } else ok(false, 'DN-P1 not on the Picklists board as Not assigned');
      // Many lists, one driver: tap the driver once, then every scan goes to them; a packed list is left alone
      await planner.click('[data-smode="many"]');
      await planner.fill('#scanIn', 'DN-C1'); await planner.press('#scanIn', 'Enter'); await sleep(200);
      ok(/Tap the driver first/.test(await planner.textContent('#v-scan .msg')), 'many lists: scanning before choosing a driver asks for the driver');
      const many = await planner.evaluate(() => [...document.querySelectorAll('#v-dash tbody tr')].filter(tr => /Not assigned|Picking/.test(tr.textContent)).map(tr => tr.querySelector('td').textContent.trim()).slice(0, 2));
      await planner.evaluate(() => [...document.querySelectorAll('[data-batchdriver]')].find(b => /^Maria G\./.test(b.textContent)).click()); await sleep(200);
      ok(/Maria G\./.test(await planner.textContent('#batchName')) && await planner.evaluate(() => document.activeElement.id === 'scanIn'), 'many lists: driver chosen, scan box ready');
      for (const id of many) { await planner.fill('#scanIn', id); await planner.press('#scanIn', 'Enter'); await sleep(900); }
      await planner.fill('#scanIn', 'DN-C1'); await planner.press('#scanIn', 'Enter'); await sleep(600);
      ok(/already packed/.test(await planner.textContent('#v-scan .msg')), 'many lists: a packed picklist is not changed');
      const sm = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).status;
      ok(many.length === 2 && many.every(id => (sm[id] || {}).s === 'picking' && sm[id].driver === 'Maria G.') && (sm['DN-C1'] || {}).s === 'packed' && /2 picklists in this batch/.test(await planner.textContent('#batchCard')),
        'many lists: ' + many.join(', ') + ' both assigned to Maria G. in one go');
      await planner.screenshot({ path: path.join(OUT, 'scan-many.png') });
      await planner.click('#batchDone'); await sleep(200);
      ok(/Done: 2 picklists assigned to Maria G\./.test(await planner.textContent('#v-scan .msg')) && !(await planner.$('#batchName')), 'many lists: Done ends the batch');
    } else ok(false, 'no unassigned picklist left for the auto scan test');
    await sleep(800); await board.click('#tLive'); await sleep(1000);
    const savedC1 = (((await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).plan || {}).lists || []).find(l => l.id === 'DN-C1') || {};
    ok(savedC1.picker === 'David L.' && /David L\./.test(await board.textContent('li.pl[data-id="DN-C1"]').catch(() => '')), 'board shows the driver assigned at the Scan Station without a new run: ' + savedC1.picker);
    const lo = await post({ fn: 'listOrders', key: 'ont-e2e', args: [] });
    ok(((lo.orders || []).find(o => o.orderNumber === 'DN-C1') || {}).picker === 'David L.', 'driver assigned at the Scan Station overwrites the Picker in Order Intake');
    await planner.click('nav.tabs button[data-view="intake"]'); await sleep(200);
    const unplanned = await planner.evaluate(() => { const b = document.querySelector('#v-intake tr.new b.mono'); return b && b.textContent.trim(); });
    await planner.click('nav.tabs button[data-view="scan"]');
    if (unplanned) {
      await planner.click('[data-smode="assign"]'); await planner.fill("#scanIn", unplanned.toLowerCase()); await planner.press('#scanIn', 'Enter'); await sleep(800);
      ok(/added/.test(await planner.textContent('#v-scan .msg')) && (await planner.textContent('.scan-card')).includes(unplanned), "unplanned order is added to the plan when scanned: " + unplanned);
      const saved = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).plan || {};
      ok((saved.arranged || []).includes(unplanned), 'scanned order is saved in the Sheet plan');
      await planner.click('#scanClear');
      // CS cancels it in Order Intake: the planner's next refresh takes it off the board without anyone running anything
      const cx = await post({ fn: 'setOrderStatus', key: 'cs-e2e', args: [unplanned, 'Cancelled', 'Test CS'] });
      await planner.click('#liveBtn'); await sleep(1500); await board.click('#tLive'); await sleep(1000);
      const ids = await board.$$eval('li.pl', els => els.map(e => e.dataset.id));
      ok(cx.ok && !ids.includes(unplanned), 'order cancelled in Order Intake drops off the board: ' + ids.join(','));
    } else ok(false, 'no unplanned order left to test the scan-to-add');
    await planner.click('nav.tabs button[data-view="dash"]');
    ok(/DN-C1[\s\S]*Packed[\s\S]*David L\./.test(await planner.textContent('#v-dash tbody')), 'Picklists board shows DN-C1 packed by David L.');
    const mon = new Date().toLocaleString('en-US', { month: 'short' });
    const c1 = await planner.evaluate(() => { const r = [...document.querySelectorAll('#v-dash tbody tr')].find(x => /DN-C1/.test(x.textContent)); return r ? [...r.cells].slice(6, 9).map(c => c.textContent) : []; });
    ok(c1.length === 3 && c1.every(t => new RegExp('^' + mon + ' \\d{1,2}, \\d{1,2}:\\d{2}\\s?[AP]M$').test(t)), 'Picklists times show the date too: ' + c1.join(' / '));
    await planner.screenshot({ path: path.join(OUT, 'planner-picklists.png') });
    ok(await planner.evaluate(() => { const r = document.querySelector('header.top').getBoundingClientRect(); const help = document.getElementById('ohelp-bar'); const above = help ? help.getBoundingClientRect().bottom : 0; return r.left === 0 && Math.abs(r.top - above) < 0.5 && r.width === innerWidth - (innerWidth - document.documentElement.clientWidth); }), 'planner header runs edge to edge (no gap at the top or side; the How to use bar may sit above it)');
    // picker names typed several ways: same name (case / dots / spaces) is merged by itself, look-alikes wait in Rules
    {
      const cur = (await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] })).settings || {};
      const roster = (cur.pickers || []).concat([{ id: 'dup1', name: 'david l', speed: 1, group: 'etek', groups: ['etek'] }, { id: 'dup2', name: 'Jose Martinez', speed: 1, group: 'ss', groups: ['ss'] }]);
      await post({ fn: 'savePickSettings', key: 'ont-e2e', args: [{ settings: cur.settings, pickers: roster }, 'Test'] });
      await post({ fn: 'setPickStatus', key: 'ont-e2e', args: ['DN-C1', 'packed', 'Test', 3, 'DAVID  L'] });
      await post({ fn: 'setOrderPicker', key: 'ont-e2e', args: [['DN-A2'], 'david l.', 'Test'] });
      await planner.click('#liveBtn'); await sleep(2500);
      const after = await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] });
      const davids = after.settings.pickers.filter(p => /^david/i.test(p.name)).map(p => p.name);
      const a2 = ((await post({ fn: 'listOrders', key: 'ont-e2e', args: [] })).orders.find(o => o.orderNumber === 'DN-A2') || {}).picker;
      ok(davids.join() === 'David L.' && after.status['DN-C1'].driver === 'David L.' && a2 === 'David L.' && after.settings.nameFixes['david l'] === 'David L.', 'same name typed differently merged by itself (roster, driver, Order Intake picker): ' + davids.join('/') + ' / ' + after.status['DN-C1'].driver + ' / ' + a2);
      await planner.click('nav.tabs button[data-view="rules"]'); await sleep(300);
      const np = await planner.textContent('#namesPanel').catch(() => '');
      ok(/Jose M\./.test(np) && /Jose Martinez/.test(np), 'look-alike names listed in Rules to decide');
      await planner.click('#namesPanel [data-to="Jose M."]'); await sleep(1500);
      const after2 = await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] });
      ok(after2.settings.pickers.filter(p => /^jose/i.test(p.name)).map(p => p.name).join() === 'Jose M.', 'Keep Jose M. merges Jose Martinez into it');
      // auto detection missed one: correct it by hand
      await planner.selectOption('#fixFrom', 'Luis R.'); await planner.fill('#fixTo', 'Luis Ramos');
      await planner.click('#fixNameForm button[type=submit]'); await sleep(1500);
      const after3 = await post({ fn: 'loadPickPlan', key: 'ont-e2e', args: [] });
      ok(after3.settings.pickers.some(p => p.name === 'Luis Ramos') && !after3.settings.pickers.some(p => p.name === 'Luis R.') && after3.settings.nameFixes['luis r'] === 'Luis Ramos', 'a name corrected by hand is changed in the roster and remembered');
      await planner.screenshot({ path: path.join(OUT, 'picker-names.png') });
    }
    // group board: "Picker Group" after each group name, top cards filter the lists
    {
      await board.click('#tLive'); await sleep(1000);
      ok((await board.$$eval('.col-h h2', els => els.map(e => e.textContent))).every(t => /Picker Group$/.test(t)), 'board headings say "<group> Picker Group"');
      const all = (await board.$$('li.pl')).length;
      await board.click('.kpi[data-kf="picking"]'); await sleep(200);
      const picking = await board.$$eval('li.pl', els => els.length);
      const pressed = await board.getAttribute('.kpi[data-kf="picking"]', 'aria-pressed');
      await board.click('.kpi[data-kf="picking"]'); await sleep(200);
      ok(pressed === 'true' && picking < all && (await board.$$('li.pl')).length === all, `top card filters the board (${picking} of ${all}) and clicking again shows all`);
    }

    // light / dark switch: saved on this device, shared by the planner and the board
    const themeWas = await planner.evaluate(() => document.documentElement.dataset.theme || '');
    await planner.click('#themeBtn'); await sleep(300);
    const themeNow = await planner.evaluate(() => document.documentElement.dataset.theme);
    ok((themeNow === "dark" || themeNow === "light") && themeNow !== themeWas && await planner.evaluate(() => localStorage.getItem("pick.theme")) === themeNow, "theme switch flips the planner and saves the choice: " + themeNow);
    const bt = await planner.context().newPage(); await bt.goto('http://pick.test/pick-board.html'); await sleep(500);
    ok(await bt.evaluate(() => document.documentElement.dataset.theme) === themeNow && /mode/.test(await bt.textContent('#themeBtn')), 'board on the same device opens in the same mode');
    await bt.close();
    for (const pg of [planner, board, p3, fp]) ok(!(pg.errs || ferr).length, 'no page errors ' + (pg.errs || ferr).join(';'));
    await planner.click('nav.tabs button[data-view="dash"]'); await planner.screenshot({ path: path.join(OUT, 'planner-plan.png') });
    await browser.close();
  } catch (e) { console.log('ERROR', e); fails++; }
  gas.kill();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
