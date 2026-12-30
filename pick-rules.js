/* Picker group priority rules, shared by the Pick Planner and the Picker Group Board.
   Both pages load this file, so the planner schedules in exactly the order the board shows. */
(function (root) {
  'use strict';

  const GROUPS = [
    { id: 'etek', name: 'Etek', kind: 'LTL + Drop', teams: ['1', '2'], lanes: [
      { id: 'ltl', n: '1', t: 'LTL', rule: 'Sorted by FRD date · Carrier · SKU count', ltl: true },
      { id: 'drop', n: '2', t: 'Drop', rule: '② TikTok · ③ All others (① VCDF is in the cut-in lane)', subs: ['VCDF', 'TikTok', 'All others'] } ] },
    { id: 'mfyc', name: 'MFYC', kind: 'Drop', lanes: [
      { id: 'pena', n: '1', t: 'Pena' }, { id: 'ssscan', n: '2', t: 'SS scan' }, { id: 'other', n: '3', t: 'All others' } ] },
    { id: 'ss', name: 'SS', kind: 'SUB', lanes: [
      { id: 'vc', n: '1', t: 'VC / B2C / THD' }, { id: 'avc', n: '2', t: 'AVC' }, { id: 'repack', n: '3', t: 'Repack' },
      { id: 'other', n: '4', t: 'All others' }, { id: 'vira', n: '5', t: 'Vira', rule: 'Always last' } ] }
  ];
  const TEAM_MARK = { 1: '①', 2: '②' };

  // Which customer goes to which picker group (comma-separated, matched inside the Customer field)
  const DEFAULT_KEYS = { etek: 'etek', mfyc: 'mfyc', ss: 'ss' };
  // A list pasted from Excel (one name per line, or cells separated by tabs) is split on lines and tabs only,
  // so a name like "Acme, Inc." stays whole; a typed list is split on commas
  const words = s => { const t = String(s || ''); return t.split(/[\r\n\t]/.test(t) ? /[\r\n\t]+/ : ',').map(x => x.trim().toLowerCase()).filter(Boolean); };
  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = (text, k) => (k.length <= 3 ? new RegExp('(^|[^a-z0-9])' + reEsc(k) + '([^a-z0-9]|$)') : new RegExp(reEsc(k))).test(text);

  // Channel words the whiteboard uses, read from Order type, Reference, Notes and Customer
  const CHANNELS = [
    { re: /vcdf/, group: 'etek', label: 'VCDF' }, { re: /tik ?tok/, group: 'etek', label: 'TikTok' },
    { re: /pena/, group: 'mfyc', label: 'Pena' }, { re: /ss ?scan/, group: 'mfyc', label: 'SS scan' },
    { re: /(^|[^a-z])avc([^a-z]|$)/, group: 'ss', label: 'AVC' }, { re: /repack/, group: 'ss', label: 'Repack' }, { re: /(^|[^a-z])vira([^a-z]|$)/, group: 'ss', label: 'Vira' },
    { re: /(^|[^a-z])(vc|b2c|thd)([^a-z]|$)/, group: 'ss', label: null }
  ];

  /* o: { customer, orderType, refType, reference, notes, freight (LTL / truckload / Amazon) } → where it is picked */
  function classify(o, keys, forceGroup) {
    keys = Object.assign({}, DEFAULT_KEYS, keys || {});
    const cust = String(o.customer || '').toLowerCase();
    const text = [o.orderType, o.refType, o.reference, o.notes, o.customer].join(' ').toLowerCase();
    const ch = CHANNELS.find(c => c.re.test(text));
    // forceGroup: moved to another group by hand after the arrangement
    let group = GROUPS.some(g => g.id === forceGroup) ? forceGroup : (GROUPS.find(g => words(keys[g.id]).some(k => hit(cust, k))) || {}).id;
    let unmatched = false;
    if (!group) { group = ch ? ch.group : 'etek'; unmatched = !ch; }
    const other = String(o.orderType || '').replace(/^.*?[-–:]\s*/, '') || o.customer || 'Other';
    if (group === 'etek') {
      if (/vcdf/.test(text)) return { group, lane: 'drop', sub: 0, channel: 'VCDF', unmatched };
      if (o.freight) return { group, lane: 'ltl', channel: 'LTL', unmatched };
      if (/tik ?tok/.test(text)) return { group, lane: 'drop', sub: 1, channel: 'TikTok', unmatched };
      return { group, lane: 'drop', sub: 2, channel: other, unmatched };
    }
    if (group === 'mfyc') {
      if (/pena/.test(text)) return { group, lane: 'pena', channel: 'Pena', unmatched };
      if (/ss ?scan/.test(text)) return { group, lane: 'ssscan', channel: 'SS scan', unmatched };
      return { group, lane: 'other', channel: other, unmatched };
    }
    if (/(^|[^a-z])vira([^a-z]|$)/.test(text)) return { group, lane: 'vira', channel: 'Vira', unmatched };
    const vc = /(^|[^a-z])(vc|b2c|thd)([^a-z]|$)/.exec(text);
    if (vc) return { group, lane: 'vc', channel: vc[2].toUpperCase(), unmatched };
    if (/(^|[^a-z])avc([^a-z]|$)/.test(text)) return { group, lane: 'avc', channel: 'AVC', unmatched };
    if (/repack/.test(text)) return { group, lane: 'repack', channel: 'Repack', unmatched };
    return { group, lane: 'other', channel: other, unmatched };
  }

  // Same-item grouping: only inside one priority block, never across a higher priority
  function cluster(arr, key, on) {
    if (!on) { arr.forEach(o => { o.gsize = 1; o.gpos = 0; o.gid = o.id; }); return arr; }
    const out = [], used = new Set();
    arr.forEach((o, i) => {
      if (used.has(o)) return;
      const g = [o]; used.add(o);
      if (o.item) for (let j = i + 1; j < arr.length; j++) { const x = arr[j]; if (!used.has(x) && x.item === o.item && key(x) === key(o)) { g.push(x); used.add(x); } }
      g.forEach((x, k) => { x.gsize = g.length; x.gpos = k; x.gid = o.id; });
      out.push(...g);
    });
    return out;
  }

  /* items of one group: { id, group, lane, sub, channel, prev (days old), frd, carrier, skus, rel, cartons, item, prio }
     → lanes in priority order: Rush (set by hand), VCDF cut-in (Etek), previous orders, the whiteboard lanes, then On hold (set by hand).
     opts.teams (auto-scheduling only): LTL is shared out between the two sub-teams, setting item.team. Without it LTL is
     one list: the lead decides who picks what. */
  function arrange(g, items, opts) {
    opts = opts || {};
    const on = !!opts.groupItems;
    const laneIdx = id => g.lanes.findIndex(l => l.id === id);
    const manual = o => o.prio === 'rush' || o.prio === 'hold';
    const isCut = o => g.id === 'etek' && o.channel === 'VCDF' && !manual(o);
    const byManual = (a, b) => (b.prev || 0) - (a.prev || 0) || (a.rel || 0) - (b.rel || 0) || a.id.localeCompare(b.id);
    const out = [];
    out.push({ id: 'rush', n: 'R', t: 'Rush', rule: 'Moved to the top by hand in the Pick Planner', prev: true, manual: true,
      items: cluster(items.filter(o => o.prio === 'rush').sort(byManual), () => 0, on) });
    items = items.filter(o => o.prio !== 'rush');
    const held = items.filter(o => o.prio === 'hold');
    items = items.filter(o => o.prio !== 'hold');
    if (g.id === 'etek') out.push({ id: 'cut', n: '!', t: 'VCDF cut-in', rule: 'Every VCDF order ships right away: ahead of everything, oldest first', cut: true,
      items: cluster(items.filter(isCut).sort((a, b) => (b.prev || 0) - (a.prev || 0) || (a.rel || 0) - (b.rel || 0) || a.id.localeCompare(b.id)), o => o.prev, on) });
    out.push({ id: 'prev', n: 'P', t: 'Previous orders', rule: 'Carried over from earlier days, oldest first', prev: true,
      items: cluster(items.filter(o => o.prev > 0 && !isCut(o)).sort((a, b) => b.prev - a.prev || laneIdx(a.lane) - laneIdx(b.lane) || (a.sub || 0) - (b.sub || 0) || (a.rel || 0) - (b.rel || 0)), o => o.prev + o.lane, on) });
    const rest = items.filter(o => !(o.prev > 0) && !isCut(o));
    const byRel = (a, b) => (a.rel || 0) - (b.rel || 0) || a.id.localeCompare(b.id);
    for (const lane of g.lanes) {
      let li = rest.filter(o => o.lane === lane.id);
      if (lane.ltl) {
        li = cluster(li.sort((a, b) => String(a.frd || '9').localeCompare(String(b.frd || '9')) || String(a.carrier || '').localeCompare(String(b.carrier || '')) || (a.skus || 0) - (b.skus || 0) || byRel(a, b)), o => o.frd + o.carrier, on);
        const load = { 1: 0, 2: 0 }; let t = '1';
        if (!opts.teams) li.forEach(o => { o.team = ''; });
        else li.forEach(o => { if (o.gpos === 0) t = load[1] <= load[2] ? '1' : '2'; o.team = t; load[t] += o.cartons || 0; });
      } else if (lane.subs) li = cluster(li.sort((a, b) => (a.sub || 0) - (b.sub || 0) || byRel(a, b)), o => o.sub, on);
      else li = cluster(li.sort(byRel), () => 0, on);
      out.push(Object.assign({}, lane, { items: li }));
    }
    out.push({ id: 'hold', n: 'H', t: 'On hold', rule: 'Moved to the end by hand in the Pick Planner', prev: true, manual: true, items: cluster(held.sort(byManual), () => 0, on) });
    items.forEach(o => { if (!(o.lane === 'ltl' && !(o.prev > 0) && !isCut(o))) o.team = ''; });
    out[0].items.concat(held).forEach(o => { o.team = ''; });
    return out;
  }

  /* Groups a picker works in. A driver can work in several: p.groups (array) or p.group ("etek" or "etek,ss"). */
  function groupsOf(p) {
    const raw = p && Array.isArray(p.groups) && p.groups.length ? p.groups : String((p && p.group) || '').split(',');
    const ids = GROUPS.map(g => g.id);
    return raw.map(x => String(x).trim()).filter((x, i, a) => ids.indexOf(x) !== -1 && a.indexOf(x) === i);
  }
  /* Can picker p take a list in group `group` (LTL sub-team `team`)? The sub-team only matters inside Etek. */
  function canPick(p, group, team) {
    if (groupsOf(p).indexOf(group) === -1) return false;
    return group !== 'etek' || !team || !p.team || p.team === team;
  }

  /* Rank of every item across its group (1 = first to pick) */
  function rank(items, opts) {
    const out = {};
    for (const g of GROUPS) arrange(g, items.filter(o => o.group === g.id), opts).flatMap(l => l.items).forEach((o, i) => { out[o.id] = i + 1; });
    return out;
  }

  /* Who picks what next: one NEXT per group (with split: one per LTL sub-team in Etek). st(o) → 'waiting' | 'picking' | 'picked' */
  function nextMap(g, lanes, st, split) {
    const map = {};
    if (!g.teams || !split) { const n = lanes.flatMap(l => l.items).find(o => st(o) === 'waiting'); if (n) map[n.id] = ''; return map; }
    for (const t of g.teams) {
      const q = lanes.flatMap(l => l.items.filter(o => !l.ltl || o.team === t));
      const n = q.find(o => st(o) === 'waiting' && !(o.id in map));
      if (n) map[n.id] = t;
    }
    return map;
  }

  // Automatic scheduling (the planner choosing pickers, times, sub-teams and splitting big orders) isn't ready for the
  // floor: locked off on every page, whatever is saved in Rules. Set to true to bring the switch in Rules back.
  const AUTO_SCHEDULE_READY = false;

  root.PickRules = { AUTO_SCHEDULE_READY, GROUPS, TEAM_MARK, DEFAULT_KEYS, words, groupsOf, canPick, classify, arrange, rank, nextMap,
    FEED_KEY: 'pg.feed', STATUS_KEY: 'pg.status', PACKED_KEY: 'opp.packed', UI_KEY: 'pgb.ui' };
})(window);
