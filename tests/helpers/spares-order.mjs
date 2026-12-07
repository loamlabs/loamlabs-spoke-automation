// Builds test orders for the System spare spokes: order #1466 (tests/fixtures/order-1466.json, never edited) plus spares lines in the final contract shape.
//   product = the spares product ("Industry Nine SYSTEM Spare Spokes"), properties _spare_spokes, _spare_for_build, Wheel, _spare_color, quantity = number of spokes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SPARES_PRODUCT_ID = '15999999999999';
export const BUILD_ID = '777152'; // _BuildID of order #1466
export const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, '..', 'fixtures', 'order-1466.json'), 'utf8'));

let lineNo = 20000;
/** One spares cart line. Any property can be overridden or dropped (null) to build a broken line. */
export function sparesLine({ wheel = 'Front', color = 'Black', qty = 2, forBuild = BUILD_ID, productId = SPARES_PRODUCT_ID, marker = '1', variantTitle, title = 'Industry Nine SYSTEM Spare Spokes', extraProps = [] } = {}) {
  const props = [
    ['_spare_spokes', marker], ['_spare_for_build', forBuild], ['Wheel', wheel], ['_spare_color', color],
    ['_parent_build_id', `${forBuild}-ACC`], ['_category', 'Spare Spokes']
  ].filter(([, v]) => v != null).map(([name, value]) => ({ name, value: String(value) }));
  return { id: ++lineNo, title, variant_title: variantTitle === undefined ? color : variantTitle, quantity: qty, price: '9.50', product_id: Number(productId), variant_id: 61000000000 + lineNo, sku: null, properties: [...props, ...extraProps] };
}
/** #1466 with extra lines appended. */
export function withSpares(lines, base = order1466()) { const o = JSON.parse(JSON.stringify(base)); o.line_items.push(...lines); return o; }
/** The spares-only version: the order without any build or hub/rim line, just spares. */
export function sparesOnly(lines) {
  const o = order1466();
  o.line_items = [...lines];
  return o;
}
