// NIPPLE-BY-ID: nipple products are recognized by id, so a rename in the store does not silence the checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NIPPLE_CATALOG, nippleProductIdOf, isBuilderNippleComponent } from '../_lib/nipple-lines.js';
import { cartNippleOf, nippleInfoFor } from '../_lib/nipple-build.js';
import { nippleLineNotice } from '../_lib/order-lines.js';

const BRASS = 9737493905715, ALU = 9737495216435, BRASS14 = 15522769305907, ALU14 = 10191716548915;
const VARIANT = { [BRASS]: 51476658979123, [ALU]: 51476712554803, [BRASS14]: 68155717943603, [ALU14]: 53407206375731 };
const TITLES = {
  [BRASS]: ['Sapim Brass Nipples', 'Sapim Brass Nipples - SL (Secure Lock)', 'Sapim SL Brass Nipples', 'Some Later Name'],
  [ALU]: ['Sapim Aluminum Nipples', 'Sapim Aluminum Nipples - SL (Secure Lock)', 'Sapim SL Aluminum Nipples', 'Sapim Polyax Aluminum Nipples'],
  [BRASS14]: ['Sapim Brass Spoke Nipples - 14G'],
  [ALU14]: ['Sapim Aluminum Spoke Nipples - 14G', 'Some Later Name'],
};
const comp = (id, title) => ({ variantId: `gid://shopify/ProductVariant/${VARIANT[id]}`, title, variantTitle: 'Black', price: 63, vendor: 'Sapim' });
const recipe = (c) => ({ buildType: 'Front', specs: { frontSpokeCount: '28h' }, components: c ? { frontNipples: c } : {} });
const build = { title: 'Wheel', properties: [{ name: '_is_custom_wheel_build', value: 'true' }, { name: '_build', value: '{}' }] };
const line = (id, title, quantity) => ({ title, product_id: id, variant_id: VARIANT[id], variant_title: 'Black', price: '0.63', quantity, properties: [] });
const store = (id) => new Map([[`gid://shopify/ProductVariant/${VARIANT[id]}`, { _parent_product_id: `gid://shopify/Product/${id}` }]]);
const notices = (c, lines, data = null) => nippleLineNotice({ order_number: 1, line_items: [build, ...lines] }, recipe(c), data);
const material = (id) => ([BRASS, BRASS14].includes(id) ? 'Brass' : 'Aluminum');

for (const id of [BRASS, ALU, BRASS14, ALU14]) {
  test(`product ${id}: every title warns when the line is missing, is quiet when it is right, and reports a short line`, () => {
    for (const title of TITLES[id]) {
      const c = comp(id, title), data = store(id);
      assert.equal(nippleProductIdOf(c, { componentData: data }), id);
      const missing = notices(c, [], data);
      assert.equal(missing.length, 1, title); assert.match(missing[0], /^NIPPLE LINE MISSING/);
      for (const lineTitle of TITLES[id]) { // a cart saved before a rename, bought after it
        assert.deepEqual(notices(c, [line(id, lineTitle, 28)], data), [], `${title} / ${lineTitle}`);
        const short = notices(c, [line(id, lineTitle, 1)], data);
        assert.equal(short.length, 1, `${title} / ${lineTitle}`); assert.match(short[0], /^NIPPLE LINE QUANTITY TOO LOW/);
      }
      const order = { line_items: [line(id, title, 28)] };
      assert.equal(cartNippleOf(recipe(c), 'front', order).material, material(id), title);
    }
  });
}

test('the two SL products are recognized without any store data, by variant id', () => {
  for (const id of [BRASS, ALU]) {
    const c = comp(id, 'Some Later Name');
    assert.equal(nippleProductIdOf(c), id); assert.equal(isBuilderNippleComponent(c), true);
    assert.match(notices(c, [])[0], /^NIPPLE LINE MISSING/);
    assert.equal(cartNippleOf(recipe(c), 'front').material, material(id));
  }
});

test('the product id wins over a look-alike title', () => {
  const c = { ...comp(BRASS, 'Sapim Brass Nipples'), variantId: 'gid://shopify/ProductVariant/1' };
  const other = new Map([[c.variantId, { _parent_product_id: 'gid://shopify/Product/2' }]]);
  assert.equal(isBuilderNippleComponent(c, { componentData: other }), false);
  assert.deepEqual(notices(c, [], other), []);
});

test('with no id at all the title is the last fallback', () => {
  assert.equal(isBuilderNippleComponent({ title: 'Sapim SL Brass Nipples' }), true);
  assert.equal(isBuilderNippleComponent({ title: 'Berd Nipples' }), false);
});

test('a build with no nipple choice says nothing', () => {
  assert.deepEqual(notices(null, []), []);
  for (const extra of [{ isIncluded: true }, { isVirtual: true }, { supplied: true }, { vendor: 'Your Own Component' }]) assert.deepEqual(notices({ ...comp(BRASS, 'Sapim SL Brass Nipples'), ...extra }, []), []);
  assert.equal(nippleInfoFor(recipe(null), 'front', { drive: { n: 14 }, rotor: { n: 14 } }, null).nipples, null);
});

test('the list is one line per product and has no repeats', () => {
  const ids = NIPPLE_CATALOG.map((p) => p.productId);
  assert.equal(new Set(ids).size, ids.length);
});
