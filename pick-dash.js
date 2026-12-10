/* Picker Group Board dashboard: works out the overview numbers from the plan, the Scan Station statuses and the Rules.
 * Pure functions, no DOM: compute(feed, status, packed, info, settings, now) → exceptions, cutoffs, group progress,
 * Small parcel / LTL driver leaderboards and cartons picked per hour (picked vs planned).
 * Shared by pick-board.html and the unit tests (tests/pick-dash.test.mjs). */
(function (root) {
  'use strict';
  // Order Intake release windows (the same list as the Pick Planner)
  const RELEASE_WINDOWS = [
    { label: '8:30am-10:00am', start: '08:30', end: '10:00' },
    { label: '10:00am-12:00pm', start: '10:00', end: '12:00' },
    { label: '12:30pm-14:00pm', start: '12:30', end: '14:00' },
    { label: '14:00pm-16:00pm', start: '14:00', end: '16:00' },
  ];
  const LONG_MIN = 45;      // picking longer than this is flagged
  const UNPACKED_MIN = 30;  // picked but not packed for longer than this is flagged
  const SOON_MIN = 30;      // a cutoff this close with lists still open turns red

  const pad = n => String(n).padStart(2, '0');
  const toMin = hhmm => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '').trim()); return m ? (+m[1]) * 60 + (+m[2]) : NaN; };
  // "16:30", "4:30 PM", "11am" → minutes after midnight
  function parseTime(v) {
    const s = String(v || '').trim(); if (!s) return NaN;
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(s); if (!m) return NaN;
    let h = +m[1]; const mi = +(m[2] || 0); const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    return h < 24 && mi < 60 ? h * 60 + mi : NaN;
  }
  const times = v => String(v || '').split(/[,;\n]+/).map(parseTime).filter(n => !isNaN(n)).sort((a, b) => a - b);
  const fmt12 = min => { min = Math.round(min); const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
  const hourLabel = h => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
  const dayOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const minOf = d => d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  const when = iso => { const t = Date.parse(iso || ''); return isNaN(t) ? null : new Date(t); };
  const kindOf = o => (o.lane === 'ltl' ? 'ltl' : 'sp');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  // on pace when no more than 5 points behind; behind up to 20; late past that
  const paceState = (pct, pace) => (pct - pace >= -0.05 ? 'ok' : pct - pace >= -0.2 ? 'behind' : 'late');

  function compute(feed, status, packed, info, settings, now) {
    status = status || {}; packed = packed || {}; info = info || {}; settings = settings || {};
    now = now || new Date();
    const lists = (feed && feed.lists) || [];
    const groups = (root.PickRules && root.PickRules.GROUPS) || [];
    const gName = id => (groups.find(g => g.id === id) || {}).name || id || '';
    const today = dayOf(now), nowMin = minOf(now);
    let s = toMin(settings.shiftStart), e = toMin(settings.shiftEnd);
    if (isNaN(s)) s = 510; if (isNaN(e) || e <= s) e = Math.max(s + 60, 1020);
    const frac = Math.min(1, Math.max(0, (nowMin - s) / (e - s)));
    const stage = o => (packed[o.id] != null ? 'packed' : status[o.id] || 'waiting');
    const done = o => { const st = stage(o); return st === 'picked' || st === 'packed'; };
    const inf = o => info[o.id] || {};
    const pickedWhen = o => when(inf(o).pickedAt) || when(inf(o).packedAt);
    const ago = d => (now - d) / 60000;

    // ---- exceptions ----
    const exceptions = [];
    const listEx = (arr, kind, level, label, text) => {
      arr.slice(0, 3).forEach(o => exceptions.push({ kind, level, label, pl: o.pl, text: text(o), id: o.id }));
      if (arr.length > 3) exceptions.push({ kind, level, label, pl: '', text: `${arr.length - 3} more` });
    };
    listEx(lists.filter(o => o.prio === 'rush' && !done(o)), 'rush', 'bad', 'RUSH', o => `${gName(o.group)} · ${stage(o) === 'picking' ? 'picking' : 'not started'}`);
    listEx(lists.filter(o => o.channel === 'VCDF' && stage(o) === 'waiting'), 'vcdf', 'bad', 'VCDF OPEN', o => (o.at ? `released ${o.at} · ` : '') + 'waiting');
    const long = lists.filter(o => stage(o) === 'picking' && when(inf(o).assignedAt) && ago(when(inf(o).assignedAt)) > LONG_MIN)
      .sort((a, b) => when(inf(a).assignedAt) - when(inf(b).assignedAt));
    listEx(long, 'long', 'warn', 'TOO LONG', o => `${inf(o).driver || o.picker || 'driver?'} · picking ${Math.round(ago(when(inf(o).assignedAt)))} min`);
    const unpacked = lists.filter(o => stage(o) === 'picked' && when(inf(o).pickedAt) && ago(when(inf(o).pickedAt)) > UNPACKED_MIN);
    if (unpacked.length) exceptions.push({ kind: 'unpacked', level: 'warn', label: 'PICKED, NOT PACKED', pl: '', text: `${plural(unpacked.length, 'list')} over ${UNPACKED_MIN} min` });
    const held = lists.filter(o => o.prio === 'hold' && !done(o));
    if (held.length) exceptions.push({ kind: 'hold', level: 'info', label: 'ON HOLD', pl: '', text: plural(held.length, 'list') });

    // ---- cutoff countdown ----
    const cutoffs = [];
    const open = lists.filter(o => !done(o));
    const card = (at, title, ls, extra) => {
      const n = ls.length, left = at - nowMin;
      cutoffs.push(Object.assign({ at, left, title, lists: n, cartons: sum(ls, o => o.cartons), level: n ? (left <= SOON_MIN ? 'bad' : 'warn') : 'ok' }, extra || {}));
    };
    (settings.parcelPickups || []).forEach(r => {
      const c = String(r.carrier || '').trim(); if (!c) return;
      const t = times(r.times).find(x => x > nowMin); if (t == null) return;
      const lc = c.toLowerCase();
      card(t, `${c} pickup ${fmt12(t)}`, open.filter(o => kindOf(o) === 'sp' && ((o.carrier || '') + ' ' + (o.scac || '')).toLowerCase().includes(lc)), { kind: 'pickup' });
    });
    if (e > nowMin) card(e, `Shift end ${fmt12(e)} (freight due)`, open.filter(o => kindOf(o) === 'ltl'), { kind: 'shift' });
    const w = RELEASE_WINDOWS.find(x => toMin(x.start) > nowMin);
    if (w) cutoffs.push({ at: toMin(w.start), left: toMin(w.start) - nowMin, title: `Next release ${fmt12(toMin(w.start))}–${fmt12(toMin(w.end))}`, level: '', kind: 'release', lists: 0, cartons: 0 });
    cutoffs.sort((a, b) => a.at - b.at);

    // ---- picker group progress ----
    const progress = groups.map(g => {
      const ls = lists.filter(o => o.group === g.id);
      const cartons = sum(ls, o => o.cartons), ctnDone = sum(ls.filter(done), o => o.cartons);
      const pct = cartons ? ctnDone / cartons : (ls.length ? 1 : 0);
      const all = ls.length > 0 && ls.every(done);
      return { id: g.id, name: g.name, lists: ls.length, done: ls.filter(done).length, picking: ls.filter(o => stage(o) === 'picking').length,
        cartons, ctnDone, ctnPicking: sum(ls.filter(o => stage(o) === 'picking'), o => o.cartons), pct, pace: frac,
        state: !ls.length ? 'none' : all ? 'done' : frac === 0 ? 'early' : paceState(pct, frac), behind: Math.max(0, Math.round((frac - pct) * 100)) };
    });

    // ---- driver leaderboards (Small parcel and LTL apart, so cartons per hour compare fairly) ----
    const nowHour = Math.floor(nowMin / 60);
    // the shift's hours, stretched to cover picking done before or after it today (and the hour running now)
    const pickHours = lists.map(pickedWhen).filter(p => p && dayOf(p) === today).map(p => p.getHours());
    const h0 = Math.min(Math.floor(s / 60), ...pickHours), h1 = Math.max(Math.ceil(e / 60), nowHour + 1, ...pickHours.map(h => h + 1));
    const board = kind => {
      const ls = lists.filter(o => kindOf(o) === kind);
      const by = new Map();
      const d = name => { if (!by.has(name)) by.set(name, { name, group: '', lists: 0, cartons: 0, mins: 0, now: null, last: 0 }); return by.get(name); };
      const pickedToday = [];
      ls.forEach(o => {
        const i = inf(o), st = stage(o), who = String(i.driver || '').trim() || (st === 'picking' ? String(o.picker || '').trim() : '');
        if (st === 'picking' && who) {
          const a = when(i.assignedAt), x = d(who);
          if (!x.now || (a && a > x.nowAt)) { x.now = { pl: o.pl, min: a ? Math.max(0, Math.round(ago(a))) : null }; x.nowAt = a || 0; }
          if (!x.group) x.group = o.group;
        }
        if (st !== 'picked' && st !== 'packed') return;
        const p = pickedWhen(o); if (!p || dayOf(p) !== today) return;
        pickedToday.push({ o, p });
        if (!who) return;
        const x = d(who), a = when(i.assignedAt);
        x.lists++; x.cartons += Number(o.cartons) || 0;
        if (a) { const m = (p - a) / 60000; if (m > 0 && m < 600) x.mins += m; }
        if (+p >= x.last) { x.last = +p; x.group = o.group; }
      });
      const drivers = [...by.values()].map(x => ({ name: x.name, group: x.group, lists: x.lists, cartons: x.cartons, now: x.now,
        rate: x.mins >= 5 && x.cartons ? Math.round(x.cartons / (x.mins / 60)) : null }))
        .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.cartons - a.cartons || a.name.localeCompare(b.name));
      const total = sum(ls, o => o.cartons);
      const picked = sum(pickedToday, x => x.o.cartons);
      const planned = Math.round(total * frac);
      const hours = [];
      for (let h = h0; h < h1; h++) {
        const overlap = Math.max(0, Math.min(e, (h + 1) * 60) - Math.max(s, h * 60));
        hours.push({ h, label: hourLabel(h), planned: Math.round(total * overlap / (e - s)), now: h === nowHour,
          picked: h > nowHour ? null : sum(pickedToday.filter(x => x.p.getHours() === h), x => x.o.cartons) });
      }
      return { kind, drivers, total, picked, planned, state: frac === 0 ? 'early' : total && picked >= total ? 'done' : paceState(total ? picked / total : 1, frac),
        behind: total ? Math.max(0, Math.round((planned - picked) / total * 100)) : 0, hours };
    };

    return { day: today, nowMin, shift: { start: s, end: e }, frac, exceptions, cutoffs, progress, boards: { sp: board('sp'), ltl: board('ltl') } };
  }

  root.PickDash = { compute, RELEASE_WINDOWS, LONG_MIN, UNPACKED_MIN, SOON_MIN, fmt12, parseTime, times, kindOf };
})(typeof window !== 'undefined' ? window : globalThis);
