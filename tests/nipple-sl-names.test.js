import test from 'node:test';
import assert from 'node:assert/strict';
import { isBuilderNippleTitle, isBuilderNippleLine } from '../_lib/nipple-lines.js';
import { cartNippleOf } from '../_lib/nipple-build.js';
import { nippleLineNotice } from '../_lib/order-lines.js';

const NAMES = ['Sapim Brass Nipples', 'Sapim Brass Nipples - SL (Secure Lock)', 'Sapim SL Brass Nipples'];
const OTHERS = ['Sapim Brass Nipples - Polyax Standard', 'Sapim Brass Nipples - Polyax Secure Lock', 'Sapim Aluminum Nipples - Hex Polyax Secure Lock', 'Sapim Brass Spoke Nipples - 14G', 'Berd Nipples'];
const recipe = (title) => ({ buildType: 'Front', specs: { frontSpokeCount: '28h' }, components: { frontNipples: { title, variantTitle: 'Black', price: 63, vendor: 'Sapim' } } });
const build = { title: 'Wheel', properties: [{ name: '_is_custom_wheel_build', value: 'true' }, { name: '_build', value: '{}' }] };
const line = (title, quantity) => ({ title, variant_title: 'Black', price: '0.63', quantity, properties: [] });
const notices = (comp, ...lines) => nippleLineNotice({ order_number: 1, line_items: [build, ...lines] }, recipe(comp));

test('all three titles are the builder nipple product; other nipple products are not', () => {
  for (const t of NAMES) { assert.equal(isBuilderNippleTitle(t), true, t); assert.equal(isBuilderNippleLine({ title: t }), true, t); }
  for (const t of ['Sapim SL Aluminum Nipples', 'Sapim Aluminum Nipples - SL (Secure Lock)']) assert.equal(isBuilderNippleTitle(t), true, t);
  for (const t of OTHERS) assert.equal(isBuilderNippleTitle(t), false, t);
});

test('the missing nipple line is warned for under every title', () => {
  for (const t of NAMES) { const n = notices(t); assert.equal(n.length, 1, t); assert.match(n[0], /^NIPPLE LINE MISSING/); }
});

test('a full line is quiet and a short one is reported, also when the cart and the line carry different titles', () => {
  for (const comp of NAMES) for (const t of NAMES) {
    assert.deepEqual(notices(comp, line(t, 28)), [], `${comp} / ${t}`);
    const short = notices(comp, line(t, 1));
    assert.equal(short.length, 1); assert.match(short[0], /^NIPPLE LINE QUANTITY TOO LOW/);
  }
});

test('the short material name stays "Brass"; the product name is kept in full', () => {
  for (const t of NAMES) { const c = cartNippleOf(recipe(t), 'front'); assert.equal(c.material, 'Brass', t); assert.equal(c.product, t); }
  assert.equal(cartNippleOf(recipe('Sapim Polyax Brass Nipples'), 'front').material, 'Polyax Brass');
});
