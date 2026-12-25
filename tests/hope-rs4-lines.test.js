import test from 'node:test';
import assert from 'node:assert/strict';
import { hopeOrderLines, hopeSheetChecks, attachOrderLines, hopeSteelInfo } from '../_lib/order-lines.js';

const recipe = (body, { spacing = '10x130mm QR', holes = '28h', color = 'Black', title = 'Hope RS4 Road Rear Hub - Rim Brake', product = 'Hope Pro5 Aluminum Freehub' } = {}) => ({
  components: {
    rearHub: { vendor: 'Hope', title, selectedOptions: [{ name: 'Spoke Count', value: holes }, { name: 'Color', value: color }, { name: 'Hub Spacing', value: spacing }] },
    ...(body ? { rearComponentFreehub: { title: product, variantTitle: body } } : {})
  }
});
const code = (r) => hopeOrderLines(r, 'rear')[0];

test('RS4 codes for XD-R and HG-R on both widths', () => {
  assert.match(code(recipe('XD-R')), /RHRS428N0XDR \(/);
  assert.match(code(recipe('HG-R')), /RHRS428N0SA \(/);
  assert.match(code(recipe('XD-R', { spacing: '10x135mm QR', holes: '32h', color: 'Purple' })), /RHRS432PU5XDR \(/);
});

test('no code for Campagnolo, an unlisted hole count or an unknown spacing', () => {
  for (const r of [recipe('Campy 11/12s'), recipe('HG-R', { spacing: '10x135mm QR', holes: '24h' }), recipe('HG-R', { spacing: '12x142mm' })]) {
    assert.equal(code(r), "Hope hub part code: check on Hope's order page");
  }
});

test('the Pro 5 body warning shows only while the body product is a Pro 5 one', () => {
  assert.equal(hopeOrderLines(recipe('HG-R'), 'rear').length, 2);
  assert.equal(hopeOrderLines(recipe('HG-R', { product: 'Hope RS4 Freehub Body' }), 'rear').length, 1);
});

test('sheet, email keys and a second build carry the RS4 body', () => {
  assert.equal(hopeSheetChecks(recipe('XD-R'), {})[0], 'Rear hub: Freehub body: SRAM XD-R, Hope RS4 body (code ends XDR)');
  const report = attachOrderLines({ rear: { calculationSuccessful: true, inputs: {} } }, recipe('XD-R'), [], {});
  assert.match(report.rear.inputs.hopeFreehub, /RS4 body/);
  const line = (r, id) => ({ properties: [{ name: '_is_custom_wheel_build', value: 'true' }, { name: '_BuildID', value: id }, { name: '_build', value: JSON.stringify(r) }] });
  const info = hopeSteelInfo({ line_items: [line(recipe('XD-R'), 'a'), line(recipe('HG-R'), 'b')] });
  assert.ok(info.extra.some((t) => t.startsWith('Wheel build 2') && t.includes('RHRS428N0SA')));
});

test('nothing for other hubs, no body, or bad input; never throws', () => {
  assert.deepEqual(hopeOrderLines(recipe('XD-R', { title: 'Hope Pro5 Rear Hub - 6-Bolt' }), 'rear'), []);
  assert.deepEqual(hopeOrderLines(recipe(null), 'rear'), []);
  for (const r of [null, {}, { components: {} }]) assert.deepEqual(hopeOrderLines(r, 'rear'), []);
});
