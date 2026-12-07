// I9-BUILD-GUIDE (Dec 7): the "I9 build guide" block of the internal System email. Saved orders and plain objects only; nothing touches a real store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wheelGuide, buildGuide, buildGuideHtml, tensionSideOf, TENSION_READINGS, GUIDE_HEADING, GUIDE_START, GUIDE_END, RUNOUT_LINE } from '../_lib/system-build-guide.js';
import { buildSystemReport, buildCustomerEmail } from '../_lib/system-report.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';
import { highSideOf } from '../_lib/system-report.js';
import { numberingFor } from '../_lib/spoke-numbering.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8'));
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const report1466 = async () => { const o = order1466(); return { order: o, report: await quiet(() => buildSystemReport({ recipe: findSystemBuildRecipe(o).recipe, orderData: o, renderPng: async () => Buffer.from('P') })) }; };
const blockOf = (html) => { const a = html.indexOf(GUIDE_START), b = html.indexOf(GUIDE_END); return a >= 0 && b > a ? html.slice(a, b + GUIDE_END.length) : ''; };

const pk = (target, model = 'Standard') => ({ target, model, noStock: !model });
const W = (position, hubModel, spacing = null) => ({ position, geometryInput: { hubModel, hubSpacing: spacing } });
const R = (frontCount, rearCount) => ({ specs: { frontSpokeCount: frontCount, rearSpokeCount: rearCount } });
const L = (rotor, drive) => ({ modelPick: { left: rotor, right: drive } });
const guide = (position, hub, count, lengths, spacing) => wheelGuide({ wheel: W(position, hub, spacing), lengths, recipe: R(count, count) });
const text = (g) => g.lines.join('\n');

test('THE SIDE: front = ROTOR side, rear = drive side (I9: "drive side rear / non-drive side front"), the same sides the pictures and the spoke numbering call high tension', () => {
  assert.equal(tensionSideOf('front'), 'rotor'); assert.equal(tensionSideOf('rear'), 'drive'); assert.equal(tensionSideOf('middle'), null);
  for (const p of ['front', 'rear']) { assert.equal(tensionSideOf(p), highSideOf(p)); assert.equal(tensionSideOf(p), numberingFor({}).highSide[p]); }
  assert.match(text(guide('front', 'Hydra2', '32h', L(pk(300), pk(302)))), /^Tension: set the ROTOR side: /);
  assert.match(text(guide('rear', 'Hydra2', '32h', L(pk(284), pk(282)))), /^Tension: set the DRIVE side: /);
});

test("the numbers are I9's service sheet: 108-132 kgf, average 120, DT and Park per spoke model, 0.25 mm runout and dish", () => {
  assert.deepEqual([TENSION_READINGS['Standard'].dt, TENSION_READINGS['Standard'].park], ['3.39-3.56', '32-33']);
  assert.deepEqual([TENSION_READINGS['DH Gauge'].dt, TENSION_READINGS['DH Gauge'].park], ['3.63-3.84', '33-34']);
  assert.deepEqual([TENSION_READINGS['Straight Gauge'].dt, TENSION_READINGS['Straight Gauge'].park], ['3.9-4.08', '34-35']);
  assert.equal(RUNOUT_LINE, 'True: lateral ±0.25 mm, radial ±0.25 mm, dish ±0.25 mm.');
  for (const [model, r] of Object.entries(TENSION_READINGS)) {
    const t = text(guide('rear', 'Hydra2', '32h', L(pk(298, model), pk(296, model))));
    assert.ok(t.includes(`108-132 kgf (target average 120). ${r.name} spoke: DT ${r.dt}, Park ${r.park}.`), model); assert.ok(t.includes(RUNOUT_LINE)); assert.ok(t.includes("Do not exceed the rim maker's maximum."));
  }
});

test('the reading follows the model on the side being set; two models on a wheel: the other side is named and gets no target', () => {
  const rear = text(guide('rear', 'Hydra2', '32h', L(pk(278, 'DH Gauge'), pk(300))));
  assert.match(rear, /Standard spoke: DT 3\.39-3\.56/); assert.match(rear, /The rotor side is DH Gauge: I9 gives no target for that side\./);
  const front = text(guide('front', 'Hydra2', '32h', L(pk(296.5, 'Straight Gauge'), pk(300))));
  assert.match(front, /Straight gauge spoke: DT 3\.9-4\.08/); assert.match(front, /The drive side is Standard: I9 gives no target/);
});

test('no spoke model (not computed, no stocked length): the range and the runout stay, the meter reading is not printed, nothing is guessed', () => {
  for (const lengths of [undefined, { pending: true }, L(pk(284), null), L(pk(284), pk(293, null))]) {
    const t = text(guide('rear', 'Hydra2', '32h', lengths));
    assert.match(t, /108-132 kgf/); assert.match(t, /Meter reading not printed: the spoke model is not decided\./); assert.equal(/Park \d|DT \d/.test(t), false); assert.ok(t.includes(RUNOUT_LINE));
  }
});

test('Solix 24h: the 16-spoke side is set (never called high tension), the 8-spoke side warning, the 24h steps; no 8-spoke reading and no 32h start sentence', () => {
  const rear = text(guide('rear', 'Solix', '24h', L(pk(294), pk(297)), '12x148mm (Boost)'));
  assert.match(rear, /Tension: set the DRIVE side \(16 spokes\): 108-132 kgf/); assert.match(rear, /The 8-spoke rotor side can read higher than this side: normal on a 2:1 wheel/);
  assert.match(rear, /Match the rim's high spoke count mark to the 16-spoke side\./); assert.match(rear, /two holes either side of the valve; drop spokes in pairs/);
  assert.equal(/high tension|Park 34-35|Start with|Hub shell/i.test(rear), false);
  const front = text(guide('front', 'Solix', '24h', L(pk(298), pk(295))));
  assert.match(front, /set the ROTOR side \(16 spokes\)/); assert.match(front, /The 8-spoke drive side can read higher/);
});

test('32h: I9 steps, start side with the short length, rear shell dot by spacing; never "first hole left of the valve"', () => {
  const rear = text(guide('rear', 'Hydra2', '32h', L(pk(284), pk(282)), '12x148mm (Boost)'));
  assert.match(rear, /Lacing \(32h\): boiled linseed oil on the spokes\. Check rim drilling orientation\. I9 logo on the hub toward the valve hole\./);
  assert.match(rear, /Start with the drive side \(the 282 mm spokes\)\. Inboard \/ outboard pattern on both sides\./);
  assert.match(rear, /Hub shell: single dot = 148 Boost\./); assert.equal(/left of the valve|CHECK/.test(rear), false);
  assert.match(text(guide('rear', 'Hydra2', '32h', L(pk(300), pk(298)), '12x157mm')), /double dot = 150\/157 Super Boost/);
  assert.match(text(guide('rear', 'Hydra2', '32h', L(pk(300), pk(298)), '12x142mm')), /no dot = 142\/135/);
  assert.equal(/Hub shell/.test(text(guide('rear', 'Hydra2', '32h', L(pk(300), pk(298)), '10x141mm'))), false, 'a spacing the guide does not name gets no line');
  assert.equal(/Hub shell/.test(text(guide('front', 'Hydra2', '32h', L(pk(300), pk(302)), '15x110mm'))), false);
  assert.match(text(guide('front', 'Hydra2', '32h', L(pk(300), pk(300)))), /Start with the rotor side\. /, 'equal lengths: no "short spokes" claim');
});

test('32h: if the calculated length of the start side is the LONGER one, a CHECK line says so instead of claiming it is the short side', () => {
  const t = text(guide('rear', 'Hydra2', '32h', L(pk(282), pk(284))));
  assert.match(t, /CHECK: I9 starts on the short spoke side, but the calculated drive length \(284 mm\) is longer than the rotor length \(282 mm\)\./); assert.equal(/\(the 284 mm spokes\)/.test(t), false);
});

test('28h: tension and runout, and a plain "none given for 28h": no lacing step is borrowed from 32h or 24h', () => {
  const t = text(guide('front', 'Hydra2', '28h', L(pk(305), pk(307))));
  assert.match(t, /set the ROTOR side: 108-132 kgf/); assert.match(t, /Lacing: I9's guide has steps for 32h and 24h only\. None given for 28h\./);
  assert.equal(/linseed|logo|Start with|Inboard|Hub shell/.test(t), false);
});

test('hub or spoke count not recognized: runout only; a missing count is never filled in from the drawing default; an unknown position gives nothing', () => {
  for (const g of [guide('rear', null, '32h', L(pk(284), pk(282))), guide('rear', 'Solix', '32h', L(pk(284), pk(282))), guide('rear', 'Hydra2', '24h', L(pk(284), pk(282))), guide('rear', 'Hydra2', '', L(pk(284), pk(282)))]) {
    assert.deepEqual(g.lines, ['Tension and lacing: the hub or spoke count is not recognized, so nothing is given for them.', RUNOUT_LINE]);
  }
  assert.equal(wheelGuide({ wheel: W('other', 'Hydra2') }), null); assert.deepEqual(buildGuide({ wheels: undefined }), []);
});

test('the block never breaks the report: no wheels or odd input give an empty string', () => {
  assert.equal(buildGuideHtml({ wheels: [] }), ''); assert.equal(buildGuideHtml({}), '');
  const e = console.error; console.error = () => {};
  try { assert.equal(buildGuideHtml({ wheels: [{ get position() { throw new Error('boom'); } }] }), ''); } finally { console.error = e; }
});

test('#1466: the exact block (front 28h, rear 32h, Standard), once, after the wheel sections and before the picture caption', async () => {
  const { report } = await report1466();
  const block = blockOf(report.html);
  assert.equal(report.html.split(GUIDE_START).length, 2);
  const plain = block.replace(/<!--.*?-->/g, '').replace(/<h3>/g, '').replace(/<\/h3>|<br>|<\/p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
  assert.equal(plain, [
    GUIDE_HEADING.replace(/'/g, "'"),
    'FRONT  Hydra2 28h',
    'Tension: set the ROTOR side: 108-132 kgf (target average 120). Standard spoke: DT 3.39-3.56, Park 32-33.',
    "Drive side follows from dish. Do not exceed the rim maker's maximum.",
    'True: lateral ±0.25 mm, radial ±0.25 mm, dish ±0.25 mm.',
    "Lacing: I9's guide has steps for 32h and 24h only. None given for 28h.",
    'REAR  Hydra2 32h',
    'Tension: set the DRIVE side: 108-132 kgf (target average 120). Standard spoke: DT 3.39-3.56, Park 32-33.',
    "Rotor side follows from dish. Do not exceed the rim maker's maximum.",
    'True: lateral ±0.25 mm, radial ±0.25 mm, dish ±0.25 mm.',
    'Lacing (32h): boiled linseed oil on the spokes. Check rim drilling orientation. I9 logo on the hub toward the valve hole.',
    'Start with the drive side (the 282 mm spokes). Inboard / outboard pattern on both sides.',
    'Hub shell: single dot = 148 Boost.'
  ].join('\n'));
  const at = report.html.indexOf(GUIDE_START);
  assert.ok(at > report.html.lastIndexOf('class="wheel-section"', at - 1) && at < report.html.indexOf('Images: every spoke'));
});

test('INTERNAL ONLY: nothing of the guide is in the order note or in the customer email', async () => {
  const { order, report } = await report1466();
  const customer = buildCustomerEmail({ wheels: report.wheels, images: report.images, orderData: order });
  for (const s of [report.note, customer.html, customer.subject]) assert.equal(/BUILD GUIDE|kgf|Park \d|linseed|runout|i9-guide/i.test(s), false);
});
