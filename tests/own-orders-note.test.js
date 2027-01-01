import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from '../api/own-orders.js';
import { BLOCK_START, BLOCK_END, proposeNote, lengthBlock } from '../_lib/own-orders.js';

Object.assign(process.env, { SHOPIFY_STORE_DOMAIN: 'shop.example.test', SHOPIFY_ADMIN_API_TOKEN: 'test-token', OWN_ORDERS_SECRET: 's' });
const W = { rim: 'Rim B', hub: 'Hub B', spoke: 'Sapim Race', spokeCount: 32, crossL: 3, crossR: 3, leftMm: 270, rightMm: 272 };
const REAR = { wheel: 'Rear', ...W }, FRONT = { wheel: 'Front', ...W, leftMm: 288, rightMm: 289 };
const stale = (W_, part = 'rim') => `${W_} WHEEL:\nCALC FAILED - Skipping calculation: Customer is supplying their own ${W_.toLowerCase()} ${part}.\n`;
const SLIP = 'CUSTOMER SLIP START\nYOUR WHEEL BUILD\n\nREAR WHEEL\nHub: Hope\nCUSTOMER SLIP END';
const head = 'AUTOMATED SPOKE CALCULATION & INVENTORY\n--------------------------------------------------\nFINAL SPOKE SUMMARY:\n';
const NOTE = `${head}--------------------------------------------------\n\n${stale('REAR')}\n--------------------------------------------------\nSPOKE COLORS:\nREAR WHEEL (Sapim Race, 32h)\n  Drive side (16): Black\n\n\n${SLIP}`;
const FRONT_DONE = '\nFRONT WHEEL\n(3-Cross):\n  Rim: Rim A\n  --- Calculated Lengths ---\n  Left (Geo):  290 mm\n  --- Inventory Adjustments ---\n  Left: 16 x 290mm (Adjusted)\n';
const TWO = `${head}FRONT:  L: 16x290mm\n--------------------------------------------------\n${FRONT_DONE}\n${stale('REAR', 'hub')}`;
const count = (t, x) => t.split(x).length - 1;

function world(note, { down = false, cancelledAt = null } = {}) {
  const w = { note, rows: [], writes: [] };
  const answer = (status, body) => ({ ok: status < 300, status, json: async () => body });
  w.fetchImpl = async (url, init = {}) => {
    if (url.includes('/rest/v1/')) {
      if (down) return answer(404, {});
      const id = Number((/id=eq\.(\d+)/.exec(url) || [])[1]);
      if (init.method === 'POST') { const row = { id: w.rows.length + 1, applied: false, restored_at: null, created_at: '2026-12-31', ...JSON.parse(init.body) }; w.rows.push(row); return answer(201, [row]); }
      if (init.method === 'PATCH') { Object.assign(w.rows.find((r) => r.id === id), JSON.parse(init.body)); return answer(204, {}); }
      return answer(200, [...w.rows].reverse().slice(0, 5));
    }
    const { query, variables } = JSON.parse(init.body);
    if (query.startsWith('mutation')) { assert.deepEqual(Object.keys(variables.input), ['id', 'note']); w.writes.push(variables.input.note); w.note = variables.input.note; return answer(200, { data: { orderUpdate: { order: { id: 'x' }, userErrors: [] } } }); }
    return answer(200, { data: { order: { id: 'g', note: w.note, cancelledAt } } });
  };
  w.call = async (body) => {
    process.env.SUPABASE_URL = 'https://db.example.test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
    const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await makeHandler({ fetchImpl: w.fetchImpl })({ method: 'POST', headers: { 'x-own-orders-secret': 's' }, body: { orderId: '1503', ...body } }, res);
    delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    return { code: res.code, ...res.body };
  };
  return w;
}

test('preview removes the stale line of the filled wheel, adds one block, keeps the rest; writes nothing', async () => {
  const w = world(NOTE);
  const p = await w.call({ action: 'preview', build: REAR });
  assert.equal(p.original, NOTE);
  assert.equal(p.proposed, `${NOTE.replace(`${stale('REAR')}\n`, '').replace(/\n\n\n(?=-{10})/, '\n\n')}\n\n${lengthBlock(REAR)}`);
  assert.deepEqual(p.removed, [{ wheel: 'Rear', text: stale('REAR').trim() }]);
  assert.equal(p.added, lengthBlock(REAR));
  assert.ok(p.proposed.includes(SLIP) && p.proposed.includes('SPOKE COLORS:'));
  assert.equal(w.writes.length + w.rows.length, 0);
});

test('two wheels, one own part: the other wheel is untouched; a fill of the other wheel removes nothing', () => {
  const p = proposeNote(TWO, REAR);
  assert.ok(p.proposed.includes(FRONT_DONE) && p.proposed.includes('FRONT:  L: 16x290mm'));
  assert.equal(p.proposed.includes('CALC FAILED'), false);
  const other = proposeNote(TWO, FRONT);
  assert.deepEqual(other.removed, []); assert.ok(other.proposed.includes(stale('REAR', 'hub')));
  const both = `${stale('FRONT')}\n${stale('REAR')}`;
  assert.deepEqual(proposeNote(both, REAR).removed.map((r) => r.wheel), ['Rear']);
  assert.ok(proposeNote(both, REAR).proposed.includes(stale('FRONT').trim()));
});

test('re-apply replaces the block (never two), and keeps a wheel that is only in the old block', () => {
  const once = proposeNote(NOTE, REAR).proposed;
  const again = proposeNote(`${once}\nafter`, { ...REAR, leftMm: 274 });
  assert.equal(count(again.proposed, BLOCK_START), 1); assert.equal(again.replacedBlock, true);
  assert.ok(again.proposed.includes('Left:  274 mm') && !again.proposed.includes('Left:  270 mm') && again.proposed.endsWith(`${BLOCK_END}\nafter`));
  const both = proposeNote(again.proposed, FRONT).proposed;
  assert.ok(both.indexOf('Left:  288 mm') < both.indexOf('Left:  274 mm')); assert.equal(count(both, BLOCK_END), 1);
  assert.equal(count(proposeNote(`${lengthBlock(REAR)}\n\n${lengthBlock(REAR)}`, REAR).proposed, BLOCK_START), 1);
});

test('write takes the edited text as given, backs up first, and restore brings the old note back once', async () => {
  const w = world(NOTE);
  const p = await w.call({ action: 'preview', build: REAR });
  const edited = `${p.proposed}\nmy own line`;
  const saved = await w.call({ action: 'note', note: edited, version: p.version });
  assert.equal(saved.code, 200); assert.equal(saved.slipChanged, false); assert.equal(w.note, edited);
  assert.deepEqual([w.rows[0].order_id, w.rows[0].note_before, w.rows[0].applied], ['1503', NOTE, true]);
  const back = await w.call({ action: 'restore' });
  assert.equal(back.code, 200); assert.equal(w.note, NOTE);
  assert.equal((await w.call({ action: 'restore' })).error, 'NOTHING_TO_UNDO'); assert.equal(w.writes.length, 2);
});

test('a note that changed since the preview is refused, on write and on restore', async () => {
  const w = world(NOTE);
  const p = await w.call({ action: 'preview', build: REAR });
  w.note = `${NOTE}\nadded meanwhile`;
  const r = await w.call({ action: 'note', note: p.proposed, version: p.version });
  assert.equal(r.code, 409); assert.equal(r.error, 'NOTE_CHANGED'); assert.equal(r.current, w.note); assert.equal(w.writes.length, 0);
  assert.equal((await w.call({ action: 'note', note: p.proposed, version: r.version })).code, 200);
  w.note += '\nlater';
  const u = await w.call({ action: 'restore' });
  assert.equal(u.error, 'NOTE_CHANGED'); assert.equal(w.writes.length, 1);
});

test('a changed customer slip is warned about; e-mail and phone are hidden but not lost', async () => {
  const mine = `please call 555-867-5309 or sam@example.com\n\n${NOTE}`;
  const w = world(mine);
  const p = await w.call({ action: 'preview', build: REAR });
  assert.equal(/@|5309/.test(JSON.stringify(p)), false);
  await w.call({ action: 'note', note: p.proposed, version: p.version });
  assert.ok(w.note.startsWith('please call 555-867-5309 or sam@example.com'));
  const q = await w.call({ action: 'preview', build: REAR });
  const r = await w.call({ action: 'note', note: q.proposed.replace('Hub: Hope', 'Hub: Other'), version: q.version });
  assert.equal(r.slipChanged, true); assert.match(r.warning, /slip/);
});

test('no backup, no write; too long, cancelled and missing version are refused', async () => {
  const down = world(NOTE, { down: true });
  assert.equal((await down.call({ action: 'note', note: 'x', version: (await down.call({ action: 'preview', build: REAR })).version })).error, 'BACKUP_NOT_AVAILABLE');
  assert.equal(down.writes.length, 0);
  const w = world(NOTE);
  const p = await w.call({ action: 'preview', build: REAR });
  assert.equal((await w.call({ action: 'note', note: 'x'.repeat(5001), version: p.version })).error, 'NOTE_TOO_LONG');
  assert.equal((await w.call({ action: 'note', note: 'x' })).code, 400);
  assert.equal((await world(NOTE, { cancelledAt: '2026-12-31' }).call({ action: 'note', note: 'x', version: p.version })).error, 'ORDER_CANCELLED');
  assert.equal(w.writes.length, 0);
});

test('the old call (build only) still works and is backed up when it can be', async () => {
  const w = world(NOTE);
  const r = await w.call({ action: 'note', build: REAR });
  assert.equal(r.replaced, false); assert.equal(r.backedUp, true); assert.equal(w.note, `${NOTE}\n\n${lengthBlock(REAR)}`);
  const down = world(NOTE, { down: true });
  assert.equal((await down.call({ action: 'note', build: REAR })).backedUp, false); assert.equal(down.writes.length, 1);
});
