// Run with: node --test tests/
// Tests the Picker Group Board dashboard numbers (pick-dash.js): exceptions, cutoff countdown,
// group progress, Small parcel / LTL leaderboards and cartons picked per hour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = vm.createContext({ console }); ctx.window = ctx;
for (const f of ['../pick-rules.js', '../pick-dash.js']) vm.runInContext(readFileSync(new URL(f, import.meta.url), 'utf8'), ctx);
const PD = ctx.PickDash;

const day = new Date(2026, 11, 10);
const at = (h, m) => { const d = new Date(day); d.setHours(h, m, 0, 0); return d; };
const iso = (h, m) => at(h, m).toISOString();
const settings = { shiftStart: '08:30', shiftEnd: '17:00', parcelPickups: [{ carrier: 'UPS', times: '11:00, 4:30 PM' }, { carrier: 'FedEx', times: '15:00' }] };
const feed = { day: '2026-12-10', lists: [
  { id: 'L1', pl: 'L1', group: 'etek', lane: 'ltl', cartons: 100, carrier: 'Saia' },
  { id: 'L2', pl: 'L2', group: 'etek', lane: 'ltl', cartons: 60, carrier: 'XPO' },
  { id: 'S1', pl: 'S1', group: 'mfyc', lane: 'pena', cartons: 10, carrier: 'UPS' },
  { id: 'S2', pl: 'S2', group: 'mfyc', lane: 'pena', cartons: 20, carrier: 'FedEx Ground' },
  { id: 'S3', pl: 'S3', group: 'ss', lane: 'vc', cartons: 30, carrier: 'UPS', prio: 'rush' },
  { id: 'V1', pl: 'V1', group: 'etek', lane: 'vcdf', channel: 'VCDF', cartons: 2, carrier: 'UPS', at: '1:05 PM' },
  { id: 'H1', pl: 'H1', group: 'ss', lane: 'hold', cartons: 4, carrier: 'UPS', prio: 'hold' },
] };
const status = { L1: 'picked', L2: 'picking', S1: 'picked', S2: 'picking' };
const packed = { S3: 2 };
const info = {
  L1: { driver: 'Jose', assignedAt: iso(9, 0), pickedAt: iso(10, 40) },     // 100 ctn in 100 min → 60/hr
  L2: { driver: 'Kevin', assignedAt: iso(13, 0) },                          // picking 60 min at 2 PM → too long
  S1: { driver: 'Ana', assignedAt: iso(9, 10), pickedAt: iso(9, 40) },      // 10 ctn in 30 min → 20/hr, picked > 30 min ago, not packed
  S2: { driver: 'Ana', assignedAt: iso(13, 50) },
  S3: { driver: 'Maria', assignedAt: iso(10, 0), pickedAt: iso(11, 0), packedAt: iso(11, 30) },  // 30 ctn in 60 min → 30/hr
};
const d = PD.compute(feed, status, packed, info, settings, at(14, 0));

test('exceptions: VCDF still open, list picking too long, picked not packed, on hold; a packed rush list is not flagged', () => {
  const kinds = d.exceptions.map(x => x.kind);
  assert.deepEqual([...kinds].sort(), ['hold', 'long', 'unpacked', 'vcdf']);
  assert.match(d.exceptions.find(x => x.kind === 'long').text, /Kevin · picking 60 min/);
  assert.equal(d.exceptions.find(x => x.kind === 'vcdf').pl, 'V1');
  assert.match(d.exceptions.find(x => x.kind === 'unpacked').text, /^2 lists over 30 min/);
});

test('rush list not picked yet is flagged', () => {
  const r = PD.compute(feed, status, {}, info, settings, at(14, 0));
  const x = r.exceptions.find(e => e.kind === 'rush');
  assert.ok(x && x.pl === 'S3' && /not started/.test(x.text));
});

test('cutoff countdown: next pickup per carrier with its open lists, shift end for freight, next release window', () => {
  const t = [...d.cutoffs].map(c => `${c.title}|${c.lists}|${c.level}|${Math.round(c.left)}`);
  assert.deepEqual(t, [
    'FedEx pickup 3:00 PM|1|warn|60',            // S2 still picking
    'UPS pickup 4:30 PM|2|warn|150',              // V1 + H1 open (S1 picked, S3 packed)
    'Shift end 5:00 PM (freight due)|1|warn|180', // L2
  ]);
  const early = PD.compute(feed, status, packed, info, settings, at(14, 45));
  assert.equal(early.cutoffs[0].level, 'bad', 'red when 30 min or less with lists open');
  const morning = PD.compute(feed, status, packed, info, settings, at(9, 0));
  assert.ok(morning.cutoffs.some(c => c.kind === 'release' && c.title === 'Next release 10:00 AM–12:00 PM'));
  assert.ok(morning.cutoffs.some(c => c.title === 'UPS pickup 11:00 AM'));
});

test('group progress: lists and cartons done against the shift pace', () => {
  const g = Object.fromEntries(d.progress.map(x => [x.id, x]));
  assert.equal(g.etek.done, 1); assert.equal(g.etek.lists, 3); assert.equal(g.etek.ctnDone, 100); assert.equal(g.etek.cartons, 162);
  assert.ok(Math.abs(d.frac - 330 / 510) < 1e-9);
  assert.equal(g.ss.ctnDone, 30); assert.equal(g.ss.state, 'ok'); assert.equal(g.mfyc.state, 'late');
  assert.equal(g.etek.state, 'ok');   // 62% done vs 65% of the shift
});

test('leaderboards split Small parcel and LTL, ranked by cartons per hour of picking time', () => {
  const sp = d.boards.sp, ltl = d.boards.ltl;
  assert.deepEqual([...ltl.drivers].map(x => `${x.name}:${x.rate}:${x.lists}`), ['Jose:60:1', 'Kevin:null:0']);
  assert.equal(ltl.drivers[1].now.pl, 'L2'); assert.equal(ltl.drivers[1].now.min, 60);
  assert.deepEqual([...sp.drivers].map(x => `${x.name}:${x.rate}:${x.cartons}`), ['Maria:30:30', 'Ana:20:10']);
  assert.equal(sp.drivers[1].now.pl, 'S2');
  assert.equal(ltl.total, 160); assert.equal(ltl.picked, 100);
});

test('cartons picked per hour: picked by finish hour, planned spread over the shift, later hours empty', () => {
  const h = Object.fromEntries(d.boards.sp.hours.map(x => [x.label, x]));
  assert.equal(d.boards.sp.hours[0].label, '8a'); assert.equal(d.boards.sp.hours.at(-1).label, '4p');
  assert.equal(h['9a'].picked, 10); assert.equal(h['11a'].picked, 30); assert.equal(h['3p'].picked, null);
  assert.ok(h['2p'].now);
  const total = d.boards.sp.total;   // 66 ctn over 510 min: 30 min in the 8 AM hour, a full hour after
  assert.equal(h['8a'].planned, Math.round(total * 30 / 510)); assert.equal(h['10a'].planned, Math.round(total * 60 / 510));
});

test('pickup times read "4:30 PM", "16:30" and "11am"', () => {
  assert.deepEqual([...PD.times('16:30, 4:30 PM; 11am')], [660, 990, 990]);
});
