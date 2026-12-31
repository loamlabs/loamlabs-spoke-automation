// Forcing a clean Vercel build environment
import { createHmac } from 'crypto';
import { Resend } from 'resend';

import {
    applyRounding,
    calculateElongation,
    calculateSpokeLength,
    isLacingPossible,
    calculateBerdFinalLength
} from '../_lib/calculator.js';
// I9-SYSTEM: Industry Nine System builds (Spoke Color Studio) take their own report path; Standard builds are untouched.
import { findSystemBuildRecipe, findWheelBuildLineItem } from '../_lib/system-build.js';
import { rimColorPolicy, rimLabel } from '../_lib/rim-color.js'; // RIM-COLOR: hub-choice orders name the rim color in the report
import { berdCross, berdNoRadialAlert, berdFlagInputs, berdFlagNotices, berdLengthWarnings, berdLengthNotices, isBerdSpokes } from '../_lib/berd-hub-check.js'; // BERD-NO-RADIAL, BERD-HUB-FLAG
import { hubInputsExtras, hubDisplayText, kitLineText, hubWarnings, addHubWarningNotice, attachKitLines } from '../_lib/hub-order-lines.js'; // HUB-KIT-NOTE
import { attachOrderLines,attachNippleRows, escapeText, extraBuildNotice, perSpokeLineNotice, nippleLineNotice, roadBodyNotices, buildRoadBodyOnlyEmail, hopeSteelInfo, buildSteelOnlyEmail, addAttentionNotice, reportNeedsAction, ruleNameOf } from '../_lib/order-lines.js'; // EMAIL-LINES: "Freehub body" and "Rule" lines in the key inputs; NIPPLES-ROW: the nipple product and color of a wheel without mixed nipples
import { addonLines, addAddonSection } from '../_lib/addon-lines.js';
import { doubleSquareInfo, addDoubleSquareBanner, tagDoubleSquare, buildRecipesOf } from '../_lib/double-square.js'; // DOUBLE-SQUARE: builder email, order tag, order sheet; never the order note
import { benchGrantsWanted, benchPlusLines, benchPlusEmailed, benchPlusWasEmailed, benchNoteLines, benchFailures, buildBenchFailureEmail, addBenchSection, benchNoteText } from '../_lib/bench-plus.js'; // BENCH-PLUS (off unless BENCH_PLUS_GRANTS=on)
import { buildSystemReport, buildFailureEmail, addNoteFailureNotice, sendSystemEmail, buildCustomerEmail, sendCustomerEmailIfEnabled } from '../_lib/system-report.js';
import { shopifyTimeoutMs, resendTimeoutMs, timeoutSignal, withTimeout } from '../_lib/http-timeout.js';
import { waitUntil } from '@vercel/functions';
import { slipBlock, systemSlipBlock, withSlipBlock } from '../_lib/slip-block.js'; // SLIP-BLOCK: the short customer block for the packing slip
import { claimSystemOrder, releaseSystemOrder, noteShowsProcessed, noteHasSystemReport, STANDARD_REPORT_MARKER } from '../_lib/system-dedupe.js';
// STANDARD-STUDIO: Standard orders that carry the standardStudio key get color images, a painted-spoke list and the customer email as ADDITIONS.
// Orders without the key take today's path unchanged.
import { isStandardStudioRecipe } from '../_lib/standard-build.js';
import { buildStandardAdditions } from '../_lib/standard-report.js';
import { linkMode as bundleLinkMode, handleBundleOrderCreate, handleBundleOrderCancelled, handleInventoryLevelUpdate } from '../_lib/bundle-stock.js'; // BUNDLE-STOCK-LINK
import { makeAdminGql as makeBundleGql } from '../_lib/bundle-stock-admin.js';
import { makeRecorder as makeBundleRecorder } from '../_lib/bundle-stock-record.js'; // BUNDLE-STOCK-LINK: lasting record (Vercel logs vanish)
import { systemStockMode, runSystemStock, restockSystemOrder, systemStockHtml } from '../_lib/system-stock.js'; // SYSTEM-SPOKE-STOCK (log by default)
import { spareSpokesMode, readSpareLines, looksLikeSpares, buildSparesOnlyEmail } from '../_lib/system-spares.js'; // SYSTEM-SPARES: spare spokes a customer added (log by default; nothing happens without spares lines)
import { computeStockAlerts, addStockAlertSection } from '../_lib/stock-alerts.js'; // SPOKE-STOCK-ALERTS: "Order these spokes" in the builder email
import { runSlipPictures, slipEnabled as slipPicturesOn } from '../_lib/slip-pictures.js'; // SLIP-PICTURES: wheel pictures for the packing slip (OFF unless SLIP_PICTURES is "on"; after the reply, never throws)
import { saveOrderSheetCopy } from '../_lib/order-sheet-store.js'; // ORDER-SHEET: the saved "as sent" copy (OFF unless ORDER_SHEET_SAVE is "on"; runs last, never throws)
import { LONG_FEE_QUERY, LONG_FEE_HANDLE, parseFeeSetting, checkLongSpokeFee, addCutToOrderSection } from '../_lib/long-spoke-fee.js'; // LONG-SPOKE-FEE: fee line cross-check and the "Cut to order" block (builder email only)

// --- Vercel Config ---
// maxDuration: 60 seconds for this function (the Node.js /api config export; was 30). The extra time is for the packing slip pictures (SLIP_PICTURES, _lib/slip-pictures.js), which wait for Shopify to finish processing an uploaded file (under 44 s seen). It is only a ceiling: nothing else uses more. Every outbound call has its own shorter limit (_lib/http-timeout.js).
export const config = { api: { bodyParser: false }, maxDuration: 60 };

async function getRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function shopifyAdminApiQuery(query, variables, retries = 3, delay = 500) {
    const storeDomain = process.env.SHOPIFY_STORE_DOMAIN;
    const apiToken = process.env.SHOPIFY_ADMIN_API_TOKEN;
    const url = `https://${storeDomain}/admin/api/2024-07/graphql.json`;

    for (let i = 0; i < retries; i++) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json', 
                    'X-Shopify-Access-Token': apiToken 
                },
                body: JSON.stringify({ query, variables }),
                signal: timeoutSignal(shopifyTimeoutMs()), // a hung call fails like any other network error (the retry loop below, then the caller's existing fallback)
            });

            // 1. Handle HTTP Level Errors (e.g., 429 Rate Limit or 500 Server Error)
            if (!response.ok) {
                if (response.status === 429 || response.status >= 500) {
                    throw new Error(`HTTP Error ${response.status}`);
                }
            }

            const result = await response.json();
            
            // 2. Handle GraphQL Level Errors (e.g., Throttling)
            if (result.errors) {
                 const isThrottled = result.errors.some(e => e.message && e.message.includes('Throttled'));
                 if (isThrottled) throw new Error('GraphQL Throttled');
                 
                 throw new Error(`Shopify GraphQL Error: ${JSON.stringify(result.errors)}`);
            }
            
            return result.data;

        } catch (error) {
            console.warn(`⚠️ Shopify API Attempt ${i + 1} failed: ${error.message}`);
            
            // If this was the last attempt, stop trying and throw the error to the main log
            if (i === retries - 1) throw error; 
            
            // Wait before retrying (Exponential backoff: 500ms -> 1000ms -> 2000ms)
            await new Promise(res => setTimeout(res, delay * Math.pow(2, i)));
        }
    }
}

// HUB-KIT-NOTE: the kit variants a hub variant names (custom.required_addon_variants), looked up in ONE request: title, SKU and product title. Display only.
const KIT_VARIANTS_QUERY = `query getKitVariants($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id title sku product { title } } } }`;
async function lookupKitVariants(ids) {
    const data = await shopifyAdminApiQuery(KIT_VARIANTS_QUERY, { ids });
    return (data && Array.isArray(data.nodes)) ? data.nodes : [];
}

// LONG-SPOKE-FEE: the setting (fee, vendor, "applies above" length) from the store product. Never throws: no answer = "unreadable", which the check reports instead of guessing.
async function readLongSpokeFeeSetting() {
    try {
        const data = await shopifyAdminApiQuery(LONG_FEE_QUERY, { handle: LONG_FEE_HANDLE }, 2);
        if (!data || data.productByHandle === undefined) return { readable: false, reason: 'the store gave no answer' };
        return parseFeeSetting(data.productByHandle);
    } catch (error) {
        console.warn('LONG-SPOKE-FEE: the fee product could not be read:', error.message);
        return { readable: false, reason: 'the store request failed' };
    }
}

async function fetchComponentData(buildRecipe) {
  const ids = new Set();
  
  // Collect IDs (Variant Only)
  Object.values(buildRecipe.components).forEach(comp => {
    if (comp && comp.variantId) {
      ids.add(comp.variantId);
    }
  });

  if (ids.size === 0) { return null; }
  
  const query = `
    query getComponentMetafields($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant {
          id
          metafields(first: 50) { nodes { key namespace value } }
          product {
            id
            metafields(first: 50) { nodes { key namespace value } }
          }
        }
      }
    }
  `;
  try {
    const data = await shopifyAdminApiQuery(query, { ids: Array.from(ids) });
    const componentDataMap = new Map();
    
    data.nodes.forEach(node => {
        if (node) {
            const mergedMetafields = {};
            
            // 1. Load Product Metafields
            if (node.product && node.product.metafields) {
                 node.product.metafields.nodes.forEach(mf => { 
                     if (mf.namespace === 'custom') { mergedMetafields[mf.key] = mf.value; } 
                 });
            }

            // 2. Load Variant Metafields
            if (node.metafields) {
                node.metafields.nodes.forEach(mf => { 
                    if (mf.namespace === 'custom') { mergedMetafields[mf.key] = mf.value; } 
                });
            }

            // --- THE FIX IS HERE ---
            // 3. Save the Parent Product ID so we can use it later for inventory
            if (node.product && node.product.id) {
                mergedMetafields['_parent_product_id'] = node.product.id;
            }
            // -----------------------

            componentDataMap.set(node.id, mergedMetafields);
        }
    });
    return componentDataMap;
  } catch (error) {
    console.error('Error fetching component data from Shopify:', error);
    return null;
  }
}

// --- CACHING LOGIC START ---
const variantCache = new Map();

async function getVariantsCached(productId) {
    // If we already fetched this product in this request, return it immediately
    if (variantCache.has(productId)) {
        console.log(`⚡ Using cached variants for product ${productId}`);
        return variantCache.get(productId);
    }
    
    // Otherwise, ask Shopify
    console.log(`🌐 Fetching variants from API for product ${productId}`);
    // BERD-NO-DEDUCT: page through ALL variants (Shopify returns at most 250 per page). Berd PolyLight has 267, so the last 17 used to be invisible.
    const query = `
      query getProductVariants($id: ID!, $after: String) {
        product(id: $id) {
          variants(first: 250, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              title
              inventoryItem { id }
            }
          }
        }
      }
    `;
    try {
        const variants = [];
        let after = null;
        for (let page = 0; page < 20; page++) { // 20 pages = 5,000 variants, a stop against a loop that never ends
            const data = await shopifyAdminApiQuery(query, { id: productId, after });
            const conn = data.product.variants;
            variants.push(...conn.nodes);
            if (!conn.pageInfo || !conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) break;
            after = conn.pageInfo.endCursor;
        }
        variantCache.set(productId, variants); // Save to cache
        return variants;
    } catch (error) {
        console.error(`Error fetching variants for ${productId}:`, error);
        return [];
    }
}

// BERD-NO-DEDUCT: product metafield custom.deduct_length_stock = "No" means this spoke product is not stocked by length (Berd): no length variant is looked up or deducted.
// Blank or any other value keeps today's behaviour exactly.
export const NOT_TRACKED_STATUS = 'not tracked, not stocked';
export function lengthStockNotTracked(meta) {
    const v = meta && meta.deduct_length_stock;
    return typeof v === 'string' && v.trim().toLowerCase() === 'no';
}

async function findVariantForLengthAndColor(productId, length, color) {
    // We now use the Cached helper instead of a raw query
    const variants = await getVariantsCached(productId);
    const targetLengthStr = `${length}mm`;
    
    // Search the list we already downloaded
    const variant = variants.find(v => 
        v.title.includes(color) && v.title.includes(targetLengthStr)
    );
    
    if (variant) {
        return { variantId: variant.id, inventoryItemId: variant.inventoryItem.id };
    }
    console.warn(`Could not find variant for product ${productId} with color "${color}" and length "${targetLengthStr}"`);
    return null;
}
// --- CACHING LOGIC END ---

async function adjustInventory(inventoryItemId, quantityDelta, locationId, orderGid) {
    const mutation = `
        mutation inventoryAdjustQuantities($input: InventoryAdjustQuantitiesInput!) {
            inventoryAdjustQuantities(input: $input) {
                inventoryAdjustmentGroup { id }
                userErrors { field message }
            }
        }
    `;
    try {
        const data = await shopifyAdminApiQuery(mutation, {
            input: {
                name: "available",
                reason: "correction", 
                changes: [{
                    delta: quantityDelta,
                    inventoryItemId: inventoryItemId,
                    locationId: locationId
                }],
                referenceDocumentUri: orderGid 
            }
        });
        if (data.inventoryAdjustQuantities.userErrors.length > 0) {
            throw new Error(JSON.stringify(data.inventoryAdjustQuantities.userErrors));
        }
        console.log(`✅ Successfully adjusted inventory for ${inventoryItemId} by ${quantityDelta}.`);
        return true;
    } catch (error) {
        console.error(`🚨 Failed to adjust inventory for ${inventoryItemId}:`, error);
        return false;
    }
}

// Writes the order note. Never throws. Returns { ok: true } or { ok: false, reason }. Round 9: Shopify answers a refused update with HTTP 200 and a non-empty
// orderUpdate.userErrors (for example an order that does not exist), so that list counts as a failed write, like a thrown error. A caller that sends an
// internal email puts the reason into it (addNoteFailureNotice).
async function addNoteToOrder(orderGid, note, orderNumber) {
    const mutation = `mutation orderUpdate($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }`;
    const n = orderNumber != null ? orderNumber : '?';
    try {
        const data = await shopifyAdminApiQuery(mutation, { input: { id: orderGid, note: note } });
        const result = data && data.orderUpdate;
        const userErrors = result && Array.isArray(result.userErrors) ? result.userErrors : [];
        if (!result || userErrors.length) {
            const reason = userErrors.length ? userErrors.map((e) => (e && e.message) || JSON.stringify(e)).join('; ') : 'Shopify returned no orderUpdate result';
            console.error(`🚨 ORDER #${n}: note write rejected: ${reason}`);
            return { ok: false, reason };
        }
        console.log(`✅ ORDER #${n}: successfully added note to order.`);
        return { ok: true };
    } catch (error) {
        console.error(`🚨 ORDER #${n}: failed to add note to order:`, error);
        return { ok: false, reason: (error && error.message) || String(error) };
    }
}

async function getPrimaryLocationId() {
    // 1. Check for Environment Variable first (FASTEST & SAFEST)
    if (process.env.SHOPIFY_PRIMARY_LOCATION_ID) {
        console.log("Using Primary Location ID from Environment Variables.");
        return process.env.SHOPIFY_PRIMARY_LOCATION_ID;
    }

    console.log("Fetching primary location ID as a fallback (API)...");
    
    // 2. If Env var is missing, try the API (Backup method)
    const query = `
        query {
            locations(first: 1, query: "is_primary:true AND status:active") {
                nodes {
                    id
                }
            }
        }
    `;
    try {
        const data = await shopifyAdminApiQuery(query, {});
        if (data.locations.nodes && data.locations.nodes.length > 0) {
            const locationGid = data.locations.nodes[0].id;
            return locationGid.split('/').pop();
        }
        return null;
    } catch (error) {
        console.error("🚨 Failed to fetch primary location ID via API:", error);
        return null;
    }
}

// ---- Round 8: answer the webhook first, do the heavy work after the answer ----
// handleOrderCreate() does what must happen before the answer and returns the rest as a function (or null). The handler answers 200, then runs that function
// through Vercel's waitUntil (the function instance stays alive until it ends, up to maxDuration). When there is no waitUntil (not on Vercel) the work is done
// before the answer, as before round 8.
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context'); // where @vercel/functions finds the request's waitUntil
function canRunAfterReply() {
    try { const ctx = globalThis[REQUEST_CONTEXT]; const c = ctx && ctx.get ? ctx.get() : null; return !!c && typeof c.waitUntil === 'function'; }
    catch (e) { return false; }
}

// The plain internal email for an order whose normal report could not be produced or delivered: order number, error, raw line items. Never throws.
// state.internalSent (shared with the caller) says whether an internal email already went out, in which case nothing more is sent. true = the builder has been told.
async function sendPlainFailureEmail(orderData, error, kind, state = {}) {
    const n = orderData && orderData.order_number;
    if (state.internalSent) return true;
    try {
        const report = buildFailureEmail({ orderData, error, kind });
        const road = roadBodyNotices(orderData); // ROAD-FREEHUB-FLAG: the red line also on the plain failure email
        if (road.length) { report.html = addAttentionNotice(report.html, road); report.subject = `ACTION REQUIRED: ${report.subject}`; }
        if (state.doubleSquare) { report.html = addDoubleSquareBanner(report.html, state.doubleSquare); report.subject = state.doubleSquare.prefix + report.subject; } // DOUBLE-SQUARE
        const sent = await sendSystemEmail({ report });
        state.internalSent = true;
        console.log(`✅ ORDER #${n}: plain failure email sent. Resend ID: ${sent.id}`);
        return true;
    } catch (sendError) {
        console.error(`🚨 ORDER #${n}: the plain failure email failed too: nobody was told about this order; look at the logs for it:`, sendError);
        return false;
    }
}

// The work after the answer. Whatever the work does, nothing leaves this function as an exception.
async function runAfterReply(orderData, work, kind) {
    const n = orderData && orderData.order_number;
    try { await work(); }
    catch (error) {
        console.error(`🚨 ORDER #${n}: the work after the webhook answer failed unexpectedly:`, error);
        await sendPlainFailureEmail(orderData, error, kind);
    }
}

// I9-SYSTEM: a System build has one spoke product ("Industry Nine SYSTEM Spokes", Color only, length "-"), so there is no Length
// Variant to deduct and no spoke length yet. This path never touches inventory (not for the spokes, not for the "Custom Spoke Color
// Configuration" fee line); it writes the color report to the order note and emails Jerry the report with the wheel images.
// It never throws: every failure is logged and the webhook still answers 200 (Shopify must not retry).
// The order's current note from Shopify, or null when it cannot be read (the caller then processes the order anyway).
async function getOrderNote(orderGid) {
    if (!orderGid) return null;
    try {
        const data = await shopifyAdminApiQuery(`query orderNote($id: ID!) { order(id: $id) { note } }`, { id: orderGid });
        return data && data.order ? (data.order.note || '') : null;
    } catch (error) {
        console.warn(`I9-SYSTEM: could not read the live order note (${error.message}); processing the order anyway.`);
        return null;
    }
}

// SYSTEM-SPOKE-STOCK: the step for one System order; returns the report html with the "Order these spokes" section and the stock table added. Never throws.
async function systemStockStep(orderData, report, html) {
    const mode = systemStockMode();
    if (mode === 'off') return html;
    const locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID || orderData.location_id || await getPrimaryLocationId();
    const record = makeBundleRecorder({ mode: mode === 'on' ? 'on' : 'dry-run' }); // the lasting record (kinds system-order / system-restock); nothing kept without the Upstash settings
    const result = await runSystemStock({ order: orderData, wheels: report.wheels, lengthsByPos: report.lengths, gql: shopifyAdminApiQuery, mode, locationId, log: console.log, record, spares: report.spares ? { mode: spareSpokesMode(), plan: report.spares } : null });
    let out = html;
    out = addStockAlertSection(out, result.alerts);
    const detail = systemStockHtml(result);
    if (detail) out = String(out).replace('<div class="container">', () => '<div class="container">' + detail);
    return out;
}

// SYSTEM-SPARES: an order with spare spokes but no wheel build has no lengths to read, so nothing is taken and nothing is written; one short internal email says so. Returns the work to do
// after the answer, or null (no spares lines, switch off, or a duplicate delivery on this instance). Never throws.
function spareSpokesOnlyWork(orderData) {
    try {
        const spares = spareSpokesMode() !== 'off' && (orderData.line_items || []).some((li) => looksLikeSpares(li));
        const road = roadBodyNotices(orderData); // ROAD-FREEHUB-FLAG: a hub bought alone with a road body also gets one short internal email
        const steel = hopeSteelInfo(orderData).orphan; // HOPE-STEEL-ADDON: a steel body whose wheel build left the order
        if (!spares && !road.length && !steel.length) return null;
        const prefix = spares ? 'spares-only:' : road.length ? 'road-body:' : 'steel-body:';
        const key = orderData.admin_graphql_api_id || (orderData.id != null ? prefix + String(orderData.id) : null);
        if (!claimSystemOrder(key ? prefix + key : key)) return null;
        return async () => {
            const what = spares ? 'SYSTEM-SPARES: spares-only' : road.length ? 'ROAD-FREEHUB-FLAG: road body' : 'HOPE-STEEL-ADDON: steel body';
            try {
                let report;
                if (spares) {
                    report = buildSparesOnlyEmail({ orderData, read: readSpareLines(orderData) });
                    if (road.length) { // ROAD-FREEHUB-FLAG: a road body bought on the same order as loose spares
                        report.html = report.html.replace('<h2>', () => `<p style="color:#D8000C;background-color:#FFD2D2;padding:10px;border-radius:3px"><strong>Check this order by hand:</strong> ${road.map(escapeText).join(' ')}</p><h2>`);
                        report.subject = `ACTION REQUIRED: ${report.subject}`;
                    }
                } else report = road.length ? buildRoadBodyOnlyEmail({ orderData, road }) : buildSteelOnlyEmail({ orderData });
                if (steel.length && (spares || road.length)) report.html = addAttentionNotice(report.html, steel);
                report.html = addBenchSection(report.html, await benchPlusLines(orderData)); // BENCH-PLUS: this order's note line is written by benchPlusNoteStep
                const sent = await sendSystemEmail({ report }); benchPlusEmailed(orderData); console.log(`✅ ${what} email sent for order #${orderData.order_number}. Resend ID: ${sent.id}`);
            }
            catch (error) { console.error(`🚨 ${what} email for order #${orderData.order_number} failed:`, error); }
        };
    } catch (error) { console.error('SYSTEM-SPARES: spares-only check failed:', error); return null; }
}

// Round 8: returns the work to do AFTER the webhook answer (or null for a duplicate delivery). What happens before the answer: only Layer 1 below.
function handleSystemOrderCreate(orderData, buildRecipe) {
    // Idempotency: Shopify can deliver orders/create more than once, and a duplicate must not send the internal or the customer email
    // again (see _lib/system-dedupe.js). Layer 1: claim the order in this process, synchronously, before any await.
    const dedupeKey = orderData.admin_graphql_api_id || (orderData.id != null ? String(orderData.id) : null);
    if (!claimSystemOrder(dedupeKey)) {
        console.log(`I9-SYSTEM: order #${orderData.order_number} is already being processed or was just processed (duplicate delivery); nothing sent.`);
        return null;
    }
    return async () => {
        const state = { internalSent: false }; // set once an internal email (the report, or the plain failure email) has gone out
        try {
            // Layer 2: the order's live note in Shopify holds the report marker that THIS path appended (written before any email goes out).
            // REVIEW: compared against the delivered note, not searched on its own: the delivered note is customer text (see _lib/system-dedupe.js).
            if (noteShowsProcessed(await getOrderNote(orderData.admin_graphql_api_id), orderData.note)) {
                console.log(`I9-SYSTEM: order #${orderData.order_number} already has its System report in the order note (duplicate delivery); nothing sent.`);
                return;
            }
            console.log(`I9-SYSTEM: System build detected on order #${orderData.order_number}; skipping Length Variant inventory.`);
            // metafields for the hub flange / rim ERD (null is fine: sample geometry). REVIEW: a recipe whose components is not an object
            // (tampered _build) used to throw inside fetchComponentData and drop the whole report; now it is reported with sample geometry.
            const componentData = buildRecipe.components && typeof buildRecipe.components === 'object' ? await fetchComponentData(buildRecipe) : null;
            let report;
            try {
                report = await buildSystemReport({ recipe: buildRecipe, orderData, componentData });
            } catch (error) {
                // The report itself failed (nothing in the data is expected to do that). The internal email still goes out: a plain one with the order number,
                // the error and the raw line items. No note is written and no customer email is sent; if even this email fails the claim is released.
                console.error(`🚨 I9-SYSTEM: could not build the System report for order #${orderData.order_number}; sending the plain internal email with the raw line items:`, error);
                if (!(await sendPlainFailureEmail(orderData, error, 'system', state))) releaseSystemOrder(dedupeKey);
                return;
            }
            report.warnings.forEach(w => console.warn('I9-SYSTEM note:', w));
            report.html = addAddonSection(report.html, addonLines(orderData)); // ADDON-LINES: first, so the red boxes added later stay above it
            { // ORDER-CHECK-FLAGS (System path): a second build line or a quantity above 1 is not reported; say so in the note, at the top of the email and in the subject
                const notice = extraBuildNotice(orderData, findWheelBuildLineItem(orderData));
                // NOT in the order note: the customer reads the note (packing slip), so every warning lives in the internal email and the subject only
                // SYSTEM-SPARES: a spares line that could not be read or taken (no length, unknown build, product id not set) is a red line too, and puts ACTION REQUIRED in the subject
                const notices = [...roadBodyNotices(orderData), notice, ...(report.spares && Array.isArray(report.spares.problems) ? report.spares.problems : [])].filter(Boolean);
                if (notices.length) { report.html = addAttentionNotice(report.html, notices); report.subject = `ACTION REQUIRED: ${report.subject}`; }
                report.html = addAttentionNotice(report.html, hopeSteelInfo(orderData).orphan); // HOPE-STEEL-ADDON: red line, subject unchanged
            }
            report.imageErrors.forEach(e => console.error('I9-SYSTEM image:', e));

            const bench = await benchPlusLines(orderData); // BENCH-PLUS: after the report work; never rejects
            report.html = addBenchSection(report.html, bench);

            // same note preservation as the Standard path
            let finalNote = report.note + benchNoteText(bench);
            if (orderData.note) {
                finalNote = orderData.note + "\n\n--------------------------------------------------\n\n" + finalNote;
            }
            // SLIP-BLOCK: last in the note. Not when the report failed, a second build or a quantity above 1 is not in it, or the delivered note already holds a System report.
            const systemLine = orderData.line_items.find(item => item.properties?.some(p => p.name === '_is_custom_wheel_build' && p.value === 'true'));
            if (report.wheels && !noteHasSystemReport(orderData.note) && !(systemLine && extraBuildNotice(orderData, systemLine))) {
                finalNote = withSlipBlock(finalNote, systemSlipBlock({ report, recipe: buildRecipe }), orderData.note);
            }
            const noteResult = await addNoteToOrder(orderData.admin_graphql_api_id, finalNote, orderData.order_number);
            if (!noteResult.ok) report.html = addNoteFailureNotice(report.html, noteResult.reason); // the internal email says the note is missing, and why

            // SYSTEM-SPOKE-STOCK: after the note (its marker is the duplicate guard) and before the email (the email carries the "Order these spokes" section and the stock table).
            // Mode log (default): nothing is written to the store. Own try/catch: whatever happens here cannot stop the email, and never holds the order.
            try { report.html = await systemStockStep(orderData, report, report.html); }
            catch (error) { console.error(`SYSTEM-STOCK: order #${orderData.order_number}: step failed (the order goes on):`, error); }

            try {
                const sent = await sendSystemEmail({ report, orderData });
                state.internalSent = true;
                benchPlusEmailed(orderData);
                console.log(`✅ I9-SYSTEM: report email sent (${sent.inline ? 'inline images' : 'text only'}). Resend ID: ${sent.id}`);
            } catch (error) {
                console.error(`🚨 I9-SYSTEM: failed to send the report email for order #${orderData.order_number}; trying the plain internal email:`, error);
                await sendPlainFailureEmail(orderData, error, 'system', state);
            }

            // Customer version (spoke colors and images only, no lengths or warnings). OFF unless env SYSTEM_CUSTOMER_EMAIL is "on" (the one switch for System and keyed Standard orders).
            // Own try/catch: whatever happens here cannot affect the internal email above or the webhook answer.
            try {
                const customer = buildCustomerEmail({ wheels: report.wheels, images: report.images, orderData });
                await sendCustomerEmailIfEnabled({ customer, orderData });
            } catch (error) {
                console.error("🚨 I9-SYSTEM: customer email step failed:", error);
            }

            // ORDER-SHEET: the saved "as sent" copy of the order sheet, the LAST thing here (after the note and the emails). OFF unless env ORDER_SHEET_SAVE is "on".
            // Best effort: it never throws and cannot change the note or an email above; its own time limit keeps it from holding the function.
            try { await saveOrderSheetCopy({ orderData, componentData, systemReport: report, images: report.images }); } catch (error) { console.warn('ORDER-SHEET: save step failed:', error && error.message); }
            await slipPicturesStep(orderData, report.wheels); // SLIP-PICTURES: after everything else, own try/catch inside
        } catch (error) {
            console.error(`🚨 I9-SYSTEM: CRASH inside the System order path for order #${orderData.order_number}:`, error);
            await sendPlainFailureEmail(orderData, error, 'system', state);
            releaseSystemOrder(dedupeKey); // nothing durable was written: let a re-delivery try again
        }
    };
}

// Round 8: returns the work to do after the webhook answer (a function), or null when there is none. Before the answer: the duplicate checks and, for Standard
// orders, everything that changes inventory (so that a re-delivery can never deduct twice). After: the images, the order note and the emails.
async function handleOrderCreate(orderData) {
    // I9-SYSTEM: System builds never reach the Length Variant logic below.
    const systemBuild = findSystemBuildRecipe(orderData);
    if (systemBuild) {
        return handleSystemOrderCreate(orderData, systemBuild.recipe);
    }

    // 1. Location ID Check
    let locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID;
    if (!locationId) {
        if (orderData.location_id) {
            locationId = orderData.location_id;
        } else {
            console.warn("Env var missing and Order has no location_id. Attempting API fallback...");
            locationId = await getPrimaryLocationId();
        }
    }

    if (!locationId) {
        console.error("CRITICAL: Could not determine any order location ID. Aborting inventory adjustments.");
        return null;
    }

    // 2. Find the Custom Build Item
    const wheelBuildLineItem = orderData.line_items.find(item => item.properties?.some(p => p.name === '_is_custom_wheel_build' && p.value === 'true'));

    if (wheelBuildLineItem) {
        let standardDedupeKey = null; // STANDARD-STUDIO: set only for orders that carry the standardStudio key
        let afterReply = null;        // round 8: the note, the images and the emails, run after the webhook answer
        try {
            const buildProperty = wheelBuildLineItem.properties.find(p => p.name === '_build');
            if (!buildProperty || !buildProperty.value) return null;

            const buildRecipe = JSON.parse(buildProperty.value);

            // STANDARD-STUDIO: duplicate-delivery guard (same layers as the System path, see _lib/system-dedupe.js), only for orders that carry the
            // standardStudio key. A re-delivered orders/create then sends no second email, writes no second note and deducts no second inventory.
            const standardKeyed = isStandardStudioRecipe(buildRecipe);
            if (standardKeyed) {
                standardDedupeKey = orderData.admin_graphql_api_id || (orderData.id != null ? String(orderData.id) : null);
                if (!claimSystemOrder(standardDedupeKey)) {
                    console.log(`STANDARD-STUDIO: order #${orderData.order_number} is already being processed or was just processed (duplicate delivery); nothing done.`);
                    standardDedupeKey = null;
                    return null;
                }
                if (noteShowsProcessed(await getOrderNote(orderData.admin_graphql_api_id), orderData.note, STANDARD_REPORT_MARKER)) {
                    console.log(`STANDARD-STUDIO: order #${orderData.order_number} already has its spoke report in the order note (duplicate delivery); nothing done.`);
                    return null;
                }
            }

            const componentData = await fetchComponentData(buildRecipe);
            
            if (componentData) {
                let buildReport = runCalculationEngine(buildRecipe, componentData, rimColorPolicy(buildRecipe, wheelBuildLineItem.properties));
                attachOrderLines(buildReport, buildRecipe, wheelBuildLineItem.properties, orderData); // EMAIL-LINES: display lines only; lengths and stock are decided above
                { try { await attachKitLines(buildReport, orderData, lookupKitVariants); } catch (error) { console.error('HUB-KIT-NOTE: kit lines skipped:', error); } const hw = hubWarnings(buildReport, orderData, buildRecipe); if (hw.length) buildReport.hubWarnings = hw; } // HUB-KIT-NOTE: warnings for the builder email only (not in the note, not an error)
                { // ORDER-CHECK-FLAGS: a second build line or a quantity above 1 is not calculated; say so (note WARNINGS, email top, subject). Nothing else changes.
                    const notice = extraBuildNotice(orderData, wheelBuildLineItem);
                    if (notice) { buildReport.attention = [notice]; buildReport.errors = [...(buildReport.errors || []), notice]; }
                }
                { // PER-SPOKE-LINE-NOTICE: a per-spoke variant (Length "Each") on spoke lines whose quantity is not the wheel's spoke count (too LOW = under-charge, too HIGH = over-charge): note WARNINGS,
                  // email top, subject ACTION REQUIRED. Lengths and stock are not affected; orders without Each lines get nothing; the function never throws (an unreadable order gives one neutral line).
                    const wrong = [...perSpokeLineNotice(orderData, buildRecipe), ...nippleLineNotice(orderData, buildRecipe, componentData)].map((n) => `${n}.`); // NIPPLE-LINE-NOTICE: the same box and subject for a nipple line whose quantity is not the wheel's hole count
                    if (wrong.length) { buildReport.attention = [...(buildReport.attention || []), ...wrong]; buildReport.errors = [...(buildReport.errors || []), ...wrong]; }
                }
                { // BERD-HUB-FLAG + BERD-LENGTH-WARNINGS: a hub flagged no or check in the store (custom.berd_compatible) with Berd spokes, or a Berd length out of range / a short PolyLight on a straight pull hub: note WARNINGS, red box, ACTION REQUIRED subject. Lengths and stock are not affected.
                    const flagged = [...berdFlagNotices(buildReport), ...berdLengthNotices(buildReport)]; // BERD-LENGTH-WARNINGS joins the hub flag lines
                    if (flagged.length) { buildReport.attention = [...(buildReport.attention || []), ...flagged]; buildReport.errors = [...(buildReport.errors || []), ...flagged]; }
                }
                { // DOUBLE-SQUARE: may these rims take double square nipples? A second build's rims are read too. Display only.
                    let rimData = componentData;
                    const others = buildRecipesOf(orderData).slice(1);
                    if (others.length) {
                        try {
                            const more = await fetchComponentData({ components: Object.fromEntries(others.flatMap((r, i) => ['frontRim', 'rearRim'].map((k) => [`${k}${i}`, r.components && r.components[k]]))) });
                            rimData = new Map([...componentData, ...(more || [])]);
                        } catch (e) { console.error('DOUBLE-SQUARE: rim data of the other wheel builds not read:', e && e.message); }
                    }
                    const ds = doubleSquareInfo(orderData, rimData);
                    if (ds) buildReport.doubleSquare = ds;
                }
                console.log("✅ Initial Build Report:", JSON.stringify(buildReport, null, 2));

                // Clear cache before starting processing
                variantCache.clear();
                const stockDeductions = []; // SPOKE-STOCK-ALERTS: every variant this order took spokes from (checked against its alert trigger after the answer)

                for (const position of ['front', 'rear']) {
                    const wheel = buildReport[position];
                    if (!wheel || !wheel.calculationSuccessful) continue; 

                    const spokeComponent = buildRecipe.components[`${position}Spokes`];
                    const spokeCountPerSide = parseInt(buildRecipe.specs[`${position}SpokeCount`]?.replace('h', '')) / 2;
                    
                    // --- SMART PRODUCT ID FINDER ---
                    // Try to get Product ID from JSON. If missing, get it from our fetched data.
                    let spokeProductId = spokeComponent?.productId;
                    if (!spokeProductId && spokeComponent?.variantId) {
                        const spokeData = componentData.get(spokeComponent.variantId);
                        spokeProductId = spokeData?.['_parent_product_id'];
                    }

                    if (!spokeProductId) {
                         console.error(`🚨 Could not determine Product ID for ${position} spokes. Inventory adjustment skipped.`);
                         wheel.inventory = stockFailed(wheel, spokeCountPerSide, 'FAIL: No Product ID');
                         continue;
                    }

                    const colorOption = spokeComponent.selectedOptions.find(opt => opt.name === 'Color');
                    const selectedColor = colorOption ? colorOption.value : null;

                    if (!selectedColor) {
                        wheel.inventory = stockFailed(wheel, spokeCountPerSide, 'FAIL: No Color');
                        continue;
                    }

                    let inventoryColor = selectedColor;
                    if (spokeComponent.vendor === 'Berd' && selectedColor !== 'Black Berd' && selectedColor !== 'White Berd') {
                        inventoryColor = 'White Berd';
                    }

                    // --- PARALLEL PROCESSING ---
                    const notTracked = lengthStockNotTracked(componentData && componentData.get(spokeComponent.variantId)); // BERD-NO-DEDUCT
                    const processSide = async (length) => {
                        if (notTracked) return { length, quantity: spokeCountPerSide, status: NOT_TRACKED_STATUS };
                        const variant = await findVariantForLengthAndColor(spokeProductId, length, inventoryColor);
                        let status = "ACTION REQUIRED: Variant not found!";
                        
                        if (variant) {
                            const success = await adjustInventory(variant.inventoryItemId, -spokeCountPerSide, `gid://shopify/Location/${locationId}`, orderData.admin_graphql_api_id);
                            status = success ? "Adjusted" : "FAILED to adjust";
                            if (success) stockDeductions.push({ variantId: variant.variantId, count: spokeCountPerSide, color: inventoryColor, label: `${length}mm` });
                        }
                        return { length, quantity: spokeCountPerSide, status };
                    };

                    const [leftResult, rightResult] = await Promise.all([
                        processSide(wheel.lengths.left.rounded),
                        processSide(wheel.lengths.right.rounded)
                    ]);

                    wheel.inventory = { left: leftResult, right: rightResult };
                }
                
                // Everything above changed inventory and must finish before the answer. The rest (images, note, emails) runs after it.
                standardDedupeKey = null; // inventory is done: a failure after this point must not release the claim (a manual re-delivery would deduct again)
                afterReply = async () => {
                const state = { internalSent: false, doubleSquare: buildReport.doubleSquare };
                try {
                // DOUBLE-SQUARE: the order tag first; when it cannot be added the banner says so. Never throws.
                if (buildReport.doubleSquare && !(await tagDoubleSquare(orderData, buildReport.doubleSquare, shopifyAdminApiQuery))) buildReport.doubleSquare.lines.push(`The order tag ${buildReport.doubleSquare.tags.join(', ')} could not be added; add it by hand.`);
                // SPOKE-STOCK-ALERTS: variants this order took spokes from that are now under their trigger (variant threshold, else 5). Never throws; a failed read only skips the section.
                { const r = await computeStockAlerts(shopifyAdminApiQuery, stockDeductions); buildReport.stockAlerts = r.alerts; if (r.problem) console.warn('SPOKE-STOCK-ALERTS:', r.problem); }
                // STANDARD-STUDIO: the color report additions (images, color tables, painted-spoke list). Never throws; absent for orders without the key.
                let standardExtra = null;
                if (standardKeyed) {
                    try { standardExtra = await buildStandardAdditions({ recipe: buildRecipe, orderData, componentData, buildReport }); }
                    catch (error) { console.error("🚨 STANDARD-STUDIO: could not build the color report additions:", error); }
                }
                // NIPPLES-ROW: display only (a "Nipples" row in the key inputs of a studio build's wheel whose nipples are one color); mixed wheels have their own nipple section
                if (standardExtra) { try { attachNippleRows(buildReport, buildRecipe, standardExtra.wheels); } catch (error) { console.error("🚨 NIPPLES-ROW: could not add the nipple rows:", error); } }

                // LONG-SPOKE-FEE: every Standard build. A missing, extra or wrong fee line goes to the red box and the subject (report.attention), the spokes over the length to the
                // "Cut to order" block. Email only: nothing here is added to the order note (the customer reads it), and lengths and stock were decided above.
                try {
                    const long = checkLongSpokeFee({ orderData, buildRecipe, buildReport, componentData, setting: await readLongSpokeFeeSetting() });
                    if (long.notices.length) buildReport.attention = [...(buildReport.attention || []), ...long.notices];
                    if (long.cuts.length) buildReport.cutToOrder = long.cuts;
                } catch (error) { console.error('LONG-SPOKE-FEE: step skipped:', error); }

                // ROAD-FREEHUB-FLAG: first in the red box and ACTION REQUIRED in the subject. attention only, never errors: errors are printed in the order note.
                { const road = roadBodyNotices(orderData); if (road.length) buildReport.attention = [...road, ...(buildReport.attention || [])]; }

                // --- NOTE PRESERVATION LOGIC ---
                let finalNote = formatNote(buildReport);
                if (standardExtra && standardExtra.noteText) finalNote += standardExtra.noteText;
                
                const bench = await benchPlusLines(orderData); // BENCH-PLUS: after the lengths and stock; never rejects
                buildReport.benchLines = bench;
                finalNote += benchNoteText(bench);

                // If the customer left a note, keep it and append our report below
                if (orderData.note) {
                    finalNote = orderData.note + "\n\n--------------------------------------------------\n\n" + finalNote;
                }
                
                // SLIP-BLOCK: last in the note. Not when a second build or a quantity above 1 is not calculated: that slip prints the full note, as before.
                if (!extraBuildNotice(orderData, wheelBuildLineItem)) {
                    const preconfigured = ruleNameOf(wheelBuildLineItem.properties) ? wheelBuildLineItem.title : null;
                    finalNote = withSlipBlock(finalNote, slipBlock({ recipe: buildRecipe, report: buildReport, studio: standardExtra && standardExtra.wheels, studioKeyed: standardKeyed, preconfigured }), orderData.note);
                }

                const noteResult = await addNoteToOrder(orderData.admin_graphql_api_id, finalNote, orderData.order_number);
                // -------------------------------
                const emailed = await sendEmailReport(buildReport, orderData, buildRecipe, standardExtra, { noteFailure: noteResult.ok ? null : noteResult.reason });
                if (emailed) { state.internalSent = true; benchPlusEmailed(orderData); }
                else await sendPlainFailureEmail(orderData, new Error('the spoke calculation email could not be sent'), 'standard', state);

                // STANDARD-STUDIO: the customer version (colors and images only), under the same flag as System (SYSTEM_CUSTOMER_EMAIL === 'on'), same
                // recipient rules, own try/catch: nothing here can affect the internal email, the note or the webhook answer.
                if (standardExtra && standardExtra.wheels.length) {
                    try {
                        const customer = buildCustomerEmail({ wheels: standardExtra.wheels, images: standardExtra.images, orderData });
                        await sendCustomerEmailIfEnabled({ customer, orderData });
                    } catch (error) {
                        console.error("🚨 STANDARD-STUDIO: customer email step failed:", error);
                    }
                }

                // ORDER-SHEET: the saved "as sent" copy of the order sheet, the LAST thing here (after the inventory, the note and the emails). OFF unless env ORDER_SHEET_SAVE is "on".
                // Best effort: it never throws and cannot change anything above; its own time limit keeps it from holding the function.
                try { await saveOrderSheetCopy({ orderData, componentData, buildReport, images: standardExtra ? standardExtra.images : [] }); } catch (error) { console.warn('ORDER-SHEET: save step failed:', error && error.message); }
                if (standardExtra && standardExtra.wheels.length) await slipPicturesStep(orderData, standardExtra.wheels); // SLIP-PICTURES: after everything else, own try/catch inside
                } catch (error) {
                    console.error(`🚨 CRASH after the webhook answer for order #${orderData.order_number}:`, error);
                    await sendPlainFailureEmail(orderData, error, 'standard', state);
                }
                };
            }
        } catch (error) {
            console.error(`🚨 CRASH inside main logic for order #${orderData.order_number}:`, error);
            if (standardDedupeKey) releaseSystemOrder(standardDedupeKey); // STANDARD-STUDIO: nothing durable was written: let a re-delivery try again
        }
        return afterReply;
    } else {
        console.log('ℹ️ No custom wheel build found in this order.');
        return spareSpokesOnlyWork(orderData); // SYSTEM-SPARES: spare spokes with no build: one short internal email, nothing written to the order
    }
}

async function handleOrderCancelled(orderData) {
    // I9-SYSTEM: nothing was deducted for a System build (and its note never carries "(Adjusted)" lines), so there is nothing to restock.
    if (findSystemBuildRecipe(orderData)) {
        // SYSTEM-SPOKE-STOCK: puts back exactly what the order took (the order tag + metafield written when it took them); an order made in log mode took nothing, so nothing comes back.
        try {
            const mode = systemStockMode();
            if (mode === 'off') { console.log(`I9-SYSTEM: cancelled order #${orderData.order_number} is a System build; System spoke stock is off, nothing to restock.`); return; }
            const locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID || orderData.location_id || await getPrimaryLocationId();
            await restockSystemOrder({ order: orderData, gql: shopifyAdminApiQuery, mode, locationId, log: console.log, record: makeBundleRecorder({ mode: mode === 'on' ? 'on' : 'dry-run' }) });
        } catch (error) {
            console.error(`SYSTEM-STOCK: cancelled order #${orderData.order_number}: restock step failed:`, error);
        }
        return;
    }

    const wheelBuildLineItem = orderData.line_items.find(item => item.properties?.some(p => p.name === '_is_custom_wheel_build' && p.value === 'true'));
    
    // Check if we should process this cancellation
    if (!wheelBuildLineItem || !orderData.note || !orderData.note.includes("AUTOMATED SPOKE CALCULATION")) {
        console.log("This is not a wheel build with an automated note. No restock needed.");
        return;
    }

    // 1. Get Location ID (Optimized)
    let locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID;
    if (!locationId) {
        if (orderData.location_id) {
            locationId = orderData.location_id;
        } else {
             locationId = await getPrimaryLocationId();
        }
    }

    if (!locationId) {
        console.error("CRITICAL: Could not determine location ID for restock. Aborting.");
        await addNoteToOrder(orderData.admin_graphql_api_id, "AUTOMATED RESTOCK FAILED: Could not determine location ID.", orderData.order_number);
        return;
    }

    // 2. Parse the Note to see what needs restocking
    const note = orderData.note;
    const regex = /(Left|Right):\s*(\d+)\s*x\s*(\d+)mm\s*\(Adjusted\)/g;
    let match;
    const restockActions = [];
    
    while ((match = regex.exec(note)) !== null) {
        restockActions.push({
            quantity: parseInt(match[2], 10),
            length: parseInt(match[3], 10),
        });
    }

    if (restockActions.length === 0) {
        console.log("No 'Adjusted' inventory lines found in the note. Nothing to restock.");
        return;
    }
    
    // 3. Parse the JSON Recipe
    const buildProperty = wheelBuildLineItem?.properties.find(p => p.name === '_build');
    if (!buildProperty || !buildProperty.value) {
         console.log("Could not find the original build recipe. Aborting restock.");
         return;
    }
    const buildRecipe = JSON.parse(buildProperty.value);

    // --- FIX: Fetch Component Data to get Parent Product IDs ---
    const componentData = await fetchComponentData(buildRecipe);
    // ----------------------------------------------------------

    let restockNote = "AUTOMATED RESTOCK COMPLETE\n--------------------------\n";
    let actionIndex = 0; // only used by notes without wheel headings
    const actionsByWheel = adjustedActionsByWheel(note);

    // Clear cache to ensure we get fresh inventory Item IDs
    variantCache.clear();

    for (const position of ['front', 'rear']) {
        const spokeComponent = buildRecipe.components[`${position}Spokes`];
        if (!spokeComponent) continue; 

        // --- FIX: Resolve Missing Product ID ---
        let spokeProductId = spokeComponent.productId;
        if (!spokeProductId && spokeComponent.variantId && componentData) {
             const spokeData = componentData.get(spokeComponent.variantId);
             spokeProductId = spokeData?.['_parent_product_id'];
        }

        if (!spokeProductId) {
             console.error(`Could not determine Product ID for ${position} spokes during restock.`);
             restockNote += `- ${position.toUpperCase()}: FAILED (Missing Product ID)\n`;
             // Skip the restock actions for this wheel side to keep the index aligned
             if (!actionsByWheel) actionIndex += 2; 
             continue;
        }
        // ---------------------------------------

        const colorOption = spokeComponent.selectedOptions.find(opt => opt.name === 'Color');
        const selectedColor = colorOption ? colorOption.value : null;

        if (!selectedColor) {
            restockNote += `- ${position.toUpperCase()}: SKIPPED (Could not determine original color)\n`;
            continue;
        }

        let inventoryColor = selectedColor;
        if (spokeComponent.vendor === 'Berd' && selectedColor !== 'Black Berd' && selectedColor !== 'White Berd') {
            inventoryColor = 'White Berd'; 
        }

        // CANCEL-WHEEL-MATCH: each "(Adjusted)" line belongs to the wheel section (FRONT WHEEL / REAR WHEEL) and side (Left / Right) it is written in. A wheel that was not deducted
        // (missing length variant) has no lines and must not take the other wheel's. Notes without those headings (very old format) keep the old order-based matching.
        let wheelActions;
        if (actionsByWheel) wheelActions = actionsByWheel[position] || [];
        else {
            wheelActions = [];
            for (const side of ['Left', 'Right']) if (actionIndex < restockActions.length) wheelActions.push({ side, ...restockActions[actionIndex++] });
        }
        // BERD-NO-DEDUCT: a product flagged "No" has no length variant to put stock back on. An order made after the flag has no "(Adjusted)" lines for this wheel (nothing to do);
        // an older order that did deduct gets "not restocked" lines, never FAILED.
        const notTracked = lengthStockNotTracked(componentData && componentData.get(spokeComponent.variantId));
        for (const action of wheelActions) {
            if (notTracked) {
                restockNote += `- ${action.side} (${position}): ${action.quantity} x ${action.length}mm (${inventoryColor}) - not restocked (not tracked)\n`;
                continue;
            }
            const variant = await findVariantForLengthAndColor(spokeProductId, action.length, inventoryColor);
            if (variant) {
                const success = await adjustInventory(variant.inventoryItemId, action.quantity, `gid://shopify/Location/${locationId}`, orderData.admin_graphql_api_id);
                const status = success ? "Restocked" : "FAILED";
                restockNote += `- ${action.side} (${position}): ${action.quantity} x ${action.length}mm (${inventoryColor}) - ${status}
`;
            } else {
                restockNote += `- ${action.side} (${position}): ${action.quantity} x ${action.length}mm (${inventoryColor}) - FAILED (Variant not found)
`;
            }
        }
    }

    await addNoteToOrder(orderData.admin_graphql_api_id, restockNote, orderData.order_number); // no internal email on this path: a rejected write is in the log (ORDER #n: note write rejected)
}

// CANCEL-WHEEL-MATCH: the "(Adjusted)" spoke lines of a saved note, per wheel section ("FRONT WHEEL" / "REAR WHEEL" headings written by formatNote) and side.
// Returns null when the note has no wheel headings (old format), so the caller falls back to the old order-based matching.
function adjustedActionsByWheel(note) {
    const start = note.indexOf('AUTOMATED SPOKE CALCULATION'); // a customer note may come first and could say anything
    const text = start >= 0 ? note.slice(start) : note;
    const heads = [...text.matchAll(/\n(FRONT|REAR) WHEEL\b/g)];
    if (heads.length === 0) return null;
    const out = { front: [], rear: [] };
    heads.forEach((m, i) => {
        const section = text.slice(m.index + m[0].length, i + 1 < heads.length ? heads[i + 1].index : text.length);
        const re = /(Left|Right):\s*(\d+)\s*x\s*(\d+)mm\s*\(Adjusted\)/g;
        let x;
        while ((x = re.exec(section)) !== null) out[m[1].toLowerCase()].push({ side: x[1], quantity: parseInt(x[2], 10), length: parseInt(x[3], 10) });
    });
    return out;
}

// RIM-ROW-OFFSET helpers. A run is the side's effective flange distance (hub flange to the rim's hole row, sideways) after the asymmetry and the row offset.
export const ROW_OFFSET_MIN_RUN_MM = 5;
export function rowOffsetText(v) {
    return `${Number(v).toFixed(1)} mm (${v > 0 ? "each side's spokes to the row on its own side" : "each side's spokes to the far row"})`;
}
export function rowOffsetWarning(runL, runR, min = ROW_OFFSET_MIN_RUN_MM) {
    const low = [['left', runL], ['right', runR]].filter(([, v]) => v < min);
    if (!low.length) return {};
    return { rimRowOffsetWarning: `the row offset leaves a very short spoke run (${low.map(([side, v]) => `${side} ${v.toFixed(1)} mm`).join(', ')}; under ${min} mm). Check the hub and the row before building.` };
}

export function runCalculationEngine(buildRecipe, componentData, rimColorPolicy_ = null) { // 3rd argument (optional): which orders name the rim color, see _lib/rim-color.js
    console.log("--- RUNNING CALCULATION ENGINE V4 (with FINAL buildType fix) ---");

    const results = { front: null, rear: null, errors: [] };

    const getMeta = (variantId, productId, key, isNumber = false, defaultValue = 0) => {
        const variantMeta = componentData.get(variantId) || {};
        const productMeta = componentData.get(productId) || {};
        const value = variantMeta[key] ?? productMeta[key];
        if (value === undefined || value === null || value === '') { return isNumber ? defaultValue : null; }
        if (isNumber) {
            const num = parseFloat(value);
            return isNaN(num) ? defaultValue : num;
        }
        return value;
    };

    // KIT-BY-FREEHUB: the rear hub variant's custom.required_addon_by_freehub with the wheel's freehub type (the hub's spec_freehub, else the build's freehubType). A front wheel passes nothing, so a front hub
    // never reads the field (fronts use required_addon_variants). Display only, like the flat kit list.
    const kitByFreehubOf = (hub, position) => position === 'rear' ? { raw: getMeta(hub.variantId, hub.productId, 'required_addon_by_freehub'), freehubType: hub.spec_freehub || (buildRecipe.specs && buildRecipe.specs.freehubType) || null } : undefined;

        const calculateForPosition = (position) => {
        const rim = buildRecipe.components[`${position}Rim`];
        const hub = buildRecipe.components[`${position}Hub`];
        const spokes = buildRecipe.components[`${position}Spokes`];
        const spokeCount = parseInt(buildRecipe.specs[`${position}SpokeCount`]?.replace('h', ''), 10);

        if (!rim || !hub || !spokes || !spokeCount) { 
            return { calculationSuccessful: false, error: `Skipping ${position} wheel: Missing component.` }; 
        }
        
        const rimTitleWithSize = rimLabel(rim, rimColorPolicy_); // "<title> - <size>", plus " - <color>" only for hub-choice rim-color orders (_lib/rim-color.js)

        if (hub.title.includes('Your Own')) {
            return { calculationSuccessful: false, error: `Skipping calculation: Customer is supplying their own ${position} hub.` };
        }
        if (rim.title.includes('Your Own')) {
            return { calculationSuccessful: false, error: `Skipping calculation: Customer is supplying their own ${position} rim.` };
        }

        // --- DATA THE CALCULATION CANNOT DO WITHOUT ---
        // A component that Shopify no longer returns (retired variant) or whose numbers are blank used to read as zeros and gave a silent wrong length
        // (and an inventory adjustment for it). Now the wheel says what is missing and nothing is deducted for it.
        const missingData = [];
        if (!(getMeta(rim.variantId, rim.productId, 'rim_erd', true) > 0)) missingData.push(`rim ERD (${rim.title})`);
        const hubKeys = [['hub_flange_diameter_left', 'left flange diameter'], ['hub_flange_diameter_right', 'right flange diameter'], ['hub_flange_offset_left', 'left flange offset'], ['hub_flange_offset_right', 'right flange offset']];
        const hubMissing = hubKeys.filter(([key]) => !(getMeta(hub.variantId, hub.productId, key, true) > 0)).map(([, label]) => label);
        // hub-choice launch (Jerry, 5 Nov): three more numbers that used to read as a silent default. A blank hub type changed the length with no message; a Mandatory washer with no
        // thickness left the ERD 2 x thickness short (FR 571: 2 mm short); a blank rim hole offset was read as 0. A real zero is fine (FR 571 has offset "0.0"): only BLANK counts.
        if (hubMissing.length) missingData.push(`hub ${hubMissing.join(', ')} (${hub.title})`);
        if (!getMeta(hub.variantId, hub.productId, 'hub_type')) missingData.push(`hub type (${hub.title})`);
        if (getMeta(rim.variantId, rim.productId, 'rim_washer_policy') === 'Mandatory' && !(getMeta(rim.variantId, rim.productId, 'nipple_washer_thickness', true) > 0)) missingData.push(`rim washer thickness, the washer is Mandatory (${rim.title})`);
        if (getMeta(rim.variantId, rim.productId, 'rim_spoke_hole_offset') === null) missingData.push(`rim spoke hole offset (${rim.title})`);
        if (missingData.length) {
            return { calculationSuccessful: false, error: `Missing data in Shopify, so the ${position} lengths were NOT calculated and no inventory was changed for this wheel: ${missingData.join('; ')}. Check the product's metafields, or whether the variant was retired.` };
        }

        // --- DETERMINING CROSS PATTERN ---
        let crossL, crossR;
        let lacingAlert = null;

        const hubLacingPolicy = getMeta(hub.variantId, hub.productId, 'hub_lacing_policy');
        const manualCrossOverride = getMeta(hub.variantId, hub.productId, 'hub_manual_cross_value', true, 0);

        // PRIORITY 1: Manual Override (Warranty/Special cases)
        if (hubLacingPolicy === 'Use Manual Override Field' && manualCrossOverride >= 0) {
            lacingAlert = `Hub policy override applied. Using ${manualCrossOverride}-cross.`;
            crossL = manualCrossOverride;
            crossR = manualCrossOverride;
        } 
        // PRIORITY 2: Front Rim Brake Default (RADIAL - ONLY for low spoke counts)
        else if (position === 'front' && buildRecipe.specs.brakeStyle === 'Rim Brake' && spokeCount <= 24) {
            lacingAlert = "Front Rim Brake (<=24h) detected. Defaulting to Radial (0-cross) lacing.";
            crossL = 0;
            crossR = 0;
        }
        // PRIORITY 3: Standard Defaults (Disc or Rear wheels)
        else {
    // If no specific policy exists, use standard geometric defaults.
    // Straight pull hubs are almost never radial, so we default to 2 or 3 crosses.
    const defaultCross = (spokeCount >= 28) ? 3 : 2;
    crossL = defaultCross;
    crossR = defaultCross;
}
        
        // BERD-NO-RADIAL (Jerry, Dec 17): Berd spokes are never laced radial. Where the rules above would lace this wheel radial (the front rim brake default, or a manual cross value of 0)
        // and the spokes are Berd, lace BERD_NO_RADIAL_CROSS instead. Steel spokes and every non-radial wheel pass through unchanged.
        if (isBerdSpokes(spokes) && !(crossL > 0 && crossR > 0)) {
            const fromRule = lacingAlert && lacingAlert.startsWith('Front Rim Brake');
            crossL = berdCross(crossL, true); crossR = berdCross(crossR, true);
            lacingAlert = berdNoRadialAlert(fromRule ? 'front wheel, rim brake, 24 holes or fewer' : "the hub's manual cross value was 0");
        }

        const hubType = getMeta(hub.variantId, hub.productId, 'hub_type');

        const hubDimensions = {
            hubType: hubType,
            pcd_l: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_left', true),
            pcd_r: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_right', true),
            flange_l: getMeta(hub.variantId, hub.productId, 'hub_flange_offset_left', true),
            flange_r: getMeta(hub.variantId, hub.productId, 'hub_flange_offset_right', true),
            shd: getMeta(hub.variantId, hub.productId, 'hub_spoke_hole_diameter', true, 2.6),
            spo_l: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_left', true),
            spo_r: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_right', true)
        };
        
        // --- Calculate effective flanges early to use for BOTH spoke types ---
        const rimAsymmetry = getMeta(rim.variantId, rim.productId, 'rim_spoke_hole_offset', true);
        const rawFlangeL = getMeta(hub.variantId, hub.productId, 'hub_flange_offset_left', true);
        const rawFlangeR = getMeta(hub.variantId, hub.productId, 'hub_flange_offset_right', true);

        let effectiveFlangeL, effectiveFlangeR;
        if (position === 'front') {
            effectiveFlangeL = rawFlangeL + rimAsymmetry;
            effectiveFlangeR = rawFlangeR - rimAsymmetry;
        } else { // 'rear'
            effectiveFlangeL = rawFlangeL - rimAsymmetry;
            effectiveFlangeR = rawFlangeR + rimAsymmetry;
        }
        // RIM-ROW-OFFSET: rims with two rows of spoke holes (WTB KOM Light i76). Product metafield custom.rim_spoke_row_offset = half the distance between
        // the rows in mm (the customer calculator's "Rim Hole Offset (RHO)"); blank = 0 = no change at all. Positive = each side's spokes go to the row on
        // its own side (both runs shorter), negative = the far row (both runs longer). Applied to BOTH sides after the asymmetry, so the Berd and the
        // steel branch both use it. Note, email and inputs only show it when it is not 0 (existing orders stay byte-identical).
        const rimRowOffset = getMeta(rim.variantId, rim.productId, 'rim_spoke_row_offset', true, 0);
        effectiveFlangeL -= rimRowOffset;
        effectiveFlangeR -= rimRowOffset;
        const rowOffsetInputs = rimRowOffset ? { rimRowOffset, ...rowOffsetWarning(effectiveFlangeL, effectiveFlangeR) } : {};
            
        if (spokes.vendor === 'Berd') {
            // REFINEMENT: Use .toLowerCase() so "PolyLightX" and "polylightx" both work.
            const spokeTitle = (spokes.title || "").toLowerCase();
            const spokeGroup = (getMeta(spokes.variantId, spokes.productId, 'spoke_model_group') || "").toLowerCase();
            const isPolylightX = spokeTitle.includes('polylightx') || spokeGroup.includes('polylightx');

            const baseErd = getMeta(rim.variantId, rim.productId, 'rim_erd', true);
            const washerThickness = getMeta(rim.variantId, rim.productId, 'nipple_washer_thickness', true);
            const finalErd = baseErd + (2 * washerThickness);
            
            const metalLengthL = calculateSpokeLength({ isLeft: true, hubType, baseCrossPattern: crossL, spokeCount, finalErd, hubFlangeDiameter: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_left', true), flangeOffset: effectiveFlangeL, spOffset: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_left', true), hubSpokeHoleDiameter: getMeta(hub.variantId, hub.productId, 'hub_spoke_hole_diameter', true, 2.6) });
            const metalLengthR = calculateSpokeLength({ isLeft: false, hubType, baseCrossPattern: crossR, spokeCount, finalErd, hubFlangeDiameter: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_right', true), flangeOffset: effectiveFlangeR, spOffset: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_right', true), hubSpokeHoleDiameter: getMeta(hub.variantId, hub.productId, 'hub_spoke_hole_diameter', true, 2.6) });
            const berdContext = { flangeL: effectiveFlangeL, flangeR: effectiveFlangeR, metalLengthL, metalLengthR };
            // EXTRALITE-BERD: custom.berd_length_adjust_mm (hub variant first, then product; blank = 0, so only hubs that carry it change) is added to the Berd length
            // before rounding. It is read here only: the steel path never sees it. The Extralite hubs carry it so that the printed Berd length follows Extralite's table for Berd with inserts.
            const berdAdjust = getMeta(hub.variantId, hub.productId, 'berd_length_adjust_mm', true, 0);
            const finalBerdLengthL = calculateBerdFinalLength(metalLengthL, hubType, true, berdContext) + berdAdjust;
            const finalBerdLengthR = calculateBerdFinalLength(metalLengthR, hubType, false, berdContext) + berdAdjust;
            const roundedBerdL = applyRounding(finalBerdLengthL, 'Berd', isPolylightX), roundedBerdR = applyRounding(finalBerdLengthR, 'Berd', isPolylightX);
            const berdLengthWarn = berdLengthWarnings({ isPolylightX, hubType, left: roundedBerdL, right: roundedBerdR }); // BERD-LENGTH-WARNINGS: display and warnings only, the lengths below are unchanged
            
            return {
                calculationSuccessful: true,
                crossPattern: { left: crossL, right: crossR },
                alert: lacingAlert,
                lengths: {
                    left: { 
                        geo: finalBerdLengthL.toFixed(2), 
                        rounded: roundedBerdL 
                    },
                    right: { 
                        geo: finalBerdLengthR.toFixed(2), 
                        rounded: roundedBerdR 
                    }
                },
                inputs: { 
                    rim: rimTitleWithSize, 
                    hub: hub.title, 
                    spokes: spokes.title, 
                    rimAsymmetry: rimAsymmetry, 
                    erd: baseErd, 
                    washerPolicy: "Mandatory (Berd)", 
                    washerThickness: washerThickness, 
                    finalErd: finalErd.toFixed(2), 
                    targetTension: getMeta(rim.variantId, rim.productId, 'rim_target_tension_kgf', true, 120),
                    hubDimensions: hubDimensions,
                    ...(() => { const f = berdFlagInputs(getMeta(hub.variantId, hub.productId, 'berd_compatible'), getMeta(hub.variantId, hub.productId, 'berd_note')); return f ? { berdFlag: { ...f, hub: hub.title } } : {}; })(), // BERD-HUB-FLAG: only when the hub is flagged no or check; nothing otherwise
                    ...(berdLengthWarn.length ? { berdLengthWarnings: berdLengthWarn } : {}), // BERD-LENGTH-WARNINGS: only when a side is out of range or a short PolyLight is on a straight pull hub
                    ...rowOffsetInputs, // RIM-ROW-OFFSET: only when not 0
                    ...hubInputsExtras(hub, getMeta(hub.variantId, hub.productId, 'required_addon_variants'), { berd: true, hubType, berdAdjust }, kitByFreehubOf(hub, position)) // HUB-KIT-NOTE: variant title and kit lines, display only; EXTRALITE-BERD: insert line, Berd wording, adjustment
                }
            };
        } else { // Steel spoke logic
            let erd = getMeta(rim.variantId, rim.productId, 'rim_erd', true); 
            const washerPolicy = getMeta(rim.variantId, rim.productId, 'rim_washer_policy');
            const washerThickness = getMeta(rim.variantId, rim.productId, 'nipple_washer_thickness', true);
            let finalErd = erd;
            if (washerPolicy !== 'Not Compatible') {
                finalErd += (2 * washerThickness);
            }
        
            // This ensures J-Bend AND Hook Flange are checked for safety.
// Straight Pull is excluded because it uses tangential geometry.
if (hubType !== 'Straight Pull') {
    if (!isLacingPossible(spokeCount, crossL) || !isLacingPossible(spokeCount, crossR)) {
        return { 
            calculationSuccessful: false, 
            error: `Lacing pattern ${crossL}/${crossR} is not geometrically possible for this ${hubType} hub.` 
        };
    }
}
            
            const commonParams = { hubType, spokeCount, finalErd, hubSpokeHoleDiameter: getMeta(hub.variantId, hub.productId, 'hub_spoke_hole_diameter', true, 2.6) };
            const paramsLeft = { ...commonParams, isLeft: true, baseCrossPattern: crossL, hubFlangeDiameter: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_left', true), flangeOffset: effectiveFlangeL, spOffset: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_left', true) };
            const paramsRight = { ...commonParams, isLeft: false, baseCrossPattern: crossR, hubFlangeDiameter: getMeta(hub.variantId, hub.productId, 'hub_flange_diameter_right', true), flangeOffset: effectiveFlangeR, spOffset: getMeta(hub.variantId, hub.productId, 'hub_sp_offset_spoke_hole_right', true) };
            
            const lengthL = calculateSpokeLength(paramsLeft);
            const lengthR = calculateSpokeLength(paramsRight);
            
            const tensionKgf = getMeta(rim.variantId, rim.productId, 'rim_target_tension_kgf', true, 120);
            const crossArea = getMeta(spokes.variantId, spokes.productId, 'spoke_cross_section_area_mm2', true);
            
            return {
                calculationSuccessful: true,
                crossPattern: { left: crossL, right: crossR },
                alert: lacingAlert,
                lengths: {
                    left: { geo: lengthL.toFixed(2), stretch: calculateElongation(lengthL, tensionKgf, crossArea).toFixed(2), rounded: applyRounding(lengthL, 'Steel') },
                    right: { geo: lengthR.toFixed(2), stretch: calculateElongation(lengthR, tensionKgf, crossArea).toFixed(2), rounded: applyRounding(lengthR, 'Steel') }
                },
                inputs: { rim: rimTitleWithSize, hub: hub.title, spokes: spokes.title, rimAsymmetry: rimAsymmetry, erd: erd, washerPolicy: washerPolicy, washerThickness: washerThickness, finalErd: finalErd.toFixed(2), targetTension: tensionKgf, hubDimensions: hubDimensions, ...rowOffsetInputs, ...hubInputsExtras(hub, getMeta(hub.variantId, hub.productId, 'required_addon_variants'), undefined, kitByFreehubOf(hub, position)) } // HUB-KIT-NOTE: variant title and kit lines, display only; KIT-BY-FREEHUB: the rear hub's kit for the wheel's freehub
            };
        }
    };
    
    try {
        if (buildRecipe.buildType === 'Front') { 
            results.front = calculateForPosition('front');
        } else if (buildRecipe.buildType === 'Rear') {
            results.rear = calculateForPosition('rear');
        } else if (buildRecipe.buildType === 'Wheel Set') {
            results.front = calculateForPosition('front');
            results.rear = calculateForPosition('rear');
        } else {
            results.errors.push(`Unknown buildType: ${buildRecipe.buildType}`);
        }
    } catch (e) {
        results.errors.push(e.message);
    }

    return results;
}

// Wording only: a side whose inventory status is not "Adjusted" was NOT deducted. These helpers only make that visible in the summary line and the email subject.
// STOCK-FAIL-LENGTHS: when the stock step cannot run (no spoke product id, no spoke Color), the report still shows the calculated lengths and the per-side spoke count with the failure
// status beside them ("16 x 290mm (FAIL: No Color)") instead of "undefined x undefinedmm". Display only: nothing is deducted, lengths and the NOT DEDUCTED flag are unchanged.
export function stockFailed(wheel, quantity, status) {
    return {
        left: { length: wheel.lengths.left.rounded, quantity, status },
        right: { length: wheel.lengths.right.rounded, quantity, status }
    };
}

// The staff test endpoint (api/test-system-email.js) shows lengths and adjusts nothing; its sides carry exactly this status, which is not a missing deduction, so it is not flagged.
export const TEST_ONLY_STATUS = 'test only, nothing adjusted';
function notDeductedFlag(side) {
    const status = side && side.status;
    if (status === 'Adjusted' || status === TEST_ONLY_STATUS || status === NOT_TRACKED_STATUS) return '';
    if (!status || /variant not found/i.test(status)) return ' NOT DEDUCTED (no variant)';
    if (/failed to adjust/i.test(status)) return ' NOT DEDUCTED (adjust failed)';
    return ` NOT DEDUCTED (${String(status).replace(/^FAIL:\s*/i, '').toLowerCase()})`;
}
export function anySideNotDeducted(report) {
    return ['front', 'rear'].some((pos) => {
        const w = report && report[pos];
        return !!(w && w.calculationSuccessful && w.inventory && ['left', 'right'].some((s) => notDeductedFlag(w.inventory[s])));
    });
}

export function formatNote(report) {
    let note = "AUTOMATED SPOKE CALCULATION & INVENTORY\n";
    
    // --- NEW: QUICK-SCAN SUMMARY AT THE TOP ---
    note += "--------------------------------------------------\n";
    note += "FINAL SPOKE SUMMARY:\n";
    
    // SUMMARY-CROSSES: each side says its crossing pattern, in the wheel header's words ("2-Cross"; radial is "0-Cross"). A report with no cross value prints none.
    const sideCross = (wheel, side) => {
        const c = wheel.crossPattern && typeof wheel.crossPattern === 'object' ? wheel.crossPattern[side] : wheel.crossPattern;
        return c === undefined || c === null ? '' : ` (${c}-Cross)`;
    };
    const addSummaryLine = (wheel, position) => {
        if (wheel && wheel.calculationSuccessful) {
            const left = wheel.inventory.left;
            const right = wheel.inventory.right;
            return `${position.toUpperCase()}:  L: ${left.quantity}x${left.length}mm${sideCross(wheel, 'left')}${notDeductedFlag(left)}  |  R: ${right.quantity}x${right.length}mm${sideCross(wheel, 'right')}${notDeductedFlag(right)}\n`;
        }
        return "";
    };

    note += addSummaryLine(report.front, 'Front');
    note += addSummaryLine(report.rear, 'Rear');
    note += "--------------------------------------------------\n";
    // ------------------------------------------

    const formatSide = (wheel, position) => {
        if (!wheel) return ``;
        if (!wheel.calculationSuccessful) return `\n${position.toUpperCase()} WHEEL:\nCALC FAILED - ${wheel.error}\n`;
        
        let crossText = (typeof wheel.crossPattern === 'object') 
            ? `L:${wheel.crossPattern.left}-Cross, R:${wheel.crossPattern.right}-Cross`
            : `${wheel.crossPattern}-Cross`;

        // Added line break after "WHEEL" as requested
        let wheelNote = `\n${position.toUpperCase()} WHEEL\n(${crossText}):\n`;
        
        if (wheel.alert) {
            wheelNote += `  ALERT: ${wheel.alert}\n`;
        }

        let rimLine = `  Rim: ${wheel.inputs.rim}`;
        if (wheel.inputs.rimAsymmetry && wheel.inputs.rimAsymmetry > 0) {
            rimLine += ` (Asym: ${wheel.inputs.rimAsymmetry.toFixed(1)} mm)`;
        }
        if (wheel.inputs.rimRowOffset) { // RIM-ROW-OFFSET: only when not 0
            rimLine += `
  Row offset: ${rowOffsetText(wheel.inputs.rimRowOffset)}`;
            if (wheel.inputs.rimRowOffsetWarning) rimLine += `
  CHECK: ${wheel.inputs.rimRowOffsetWarning}`;
        }
        
        let erdNote = `  ERD: ${wheel.inputs.erd} mm`;
        const totalWasherThickness = 2 * wheel.inputs.washerThickness;
        if (wheel.inputs.washerPolicy !== 'Not Compatible' && totalWasherThickness > 0) {
            erdNote += ` + (2x) ${wheel.inputs.washerThickness.toFixed(1)} mm Washers (Policy: ${wheel.inputs.washerPolicy}) = ${wheel.inputs.finalErd} mm Final`;
        } else {
            erdNote += ` (Final: ${wheel.inputs.finalErd} mm)`;
        }

        wheelNote += `${rimLine}\n` + 
               `${erdNote}\n` + 
               `  Hub: ${hubDisplayText(wheel.inputs.hub, wheel.inputs.hubVariant)}\n` +
               (wheel.inputs.berdInsertNote ? `  ${wheel.inputs.berdInsertNote}\n` : '') + // EXTRALITE-BERD: every non-hook-flange Berd wheel
               (wheel.inputs.hubEstimate ? `  ${wheel.inputs.hubEstimate}\n` : '') + // EXTRALITE-ESTIMATE
               (Array.isArray(wheel.inputs.kitNeeded) ? wheel.inputs.kitNeeded.map(k => kitLineText(k, { withNotFound: false })).filter(Boolean).map(l => `  Kit needed: ${l}\n`).join('') : '') +
               (wheel.inputs.freehubBody ? `  Freehub body: ${wheel.inputs.freehubBody}\n` : '') +
               `  Spokes: ${wheel.inputs.spokes}\n` +
               (wheel.inputs.nipplesRow ? `  Nipples: ${wheel.inputs.nipplesRow}\n` : '') +
               `  Target Tension: ${wheel.inputs.targetTension} kgf\n` +
               (wheel.inputs.ruleName ? `  Rule: ${wheel.inputs.ruleName}\n` : '') +
               `  --- Calculated Lengths ---\n`;

        if (wheel.inputs.spokes.includes("Berd")) {
            wheelNote += `  Left (Raw BERD): ${wheel.lengths.left.geo} mm\n` +
                         `  Right (Raw BERD): ${wheel.lengths.right.geo} mm\n` +
                         (wheel.inputs.berdAdjust ? `  (includes this hub's Berd length adjustment of ${wheel.inputs.berdAdjust.toFixed(1)} mm)\n` : ''); // EXTRALITE-BERD
        } else {
            wheelNote += `  Left (Geo):  ${wheel.lengths.left.geo} mm (Stretch: ${wheel.lengths.left.stretch} mm)\n` +
                         `  Right (Geo): ${wheel.lengths.right.geo} mm (Stretch: ${wheel.lengths.right.stretch} mm)\n`;
        }
        
        wheelNote += `  --- Inventory Adjustments ---\n` +
               `  Left: ${wheel.inventory.left.quantity} x ${wheel.inventory.left.length}mm (${wheel.inventory.left.status})\n` +
               `  Right: ${wheel.inventory.right.quantity} x ${wheel.inventory.right.length}mm (${wheel.inventory.right.status})\n`;
        
        return wheelNote;
    };

    note += formatSide(report.front, 'Front');
    note += formatSide(report.rear, 'Rear');

    if (report.errors && report.errors.length > 0) { 
        note += `\n\nWARNINGS:\n- ${report.errors.join('\n- ')}`; 
    }
    
    return note;
}

export async function sendEmailReport(report, orderData, buildRecipe, extra, options = {}) {
    // options.noteFailure (round 9): the reason the order note could not be written; the email then starts with a notice about it
    // STANDARD-STUDIO: extra = { html, images } for orders that carry standardStudio (color tables, images, painted-spoke list); undefined otherwise
    const extraHtml = extra && extra.html ? extra.html : '';
    const resend = new Resend(process.env.RESEND_API_KEY);
    const recipientEmail = process.env.BUILDER_EMAIL_ADDRESS;
    const orderNumber = orderData.order_number;
    const orderAdminUrl = `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${orderData.id}`;

    if (!recipientEmail) {
        console.error("CRITICAL: BUILDER_EMAIL_ADDRESS environment variable is not set. Cannot send email.");
        return false;
    }

    // --- Helper to generate the HTML for one wheel ---
    const generateWheelHtml = (wheel, position) => {
    if (!wheel) return '';
    if (!wheel.calculationSuccessful) {
        return `
            <h3>${position.toUpperCase()} WHEEL REPORT</h3>
            <p style="color: #D8000C; background-color: #FFD2D2; padding: 10px; border-radius: 3px;">
                <strong>CALCULATION FAILED:</strong> ${wheel.error}
            </p>
        `;
    }
    
    let crossText = (typeof wheel.crossPattern === 'object') 
        ? `L:${wheel.crossPattern.left}-Cross, R:${wheel.crossPattern.right}-Cross`
        : `${wheel.crossPattern}-Cross`;

        // --- Generate the Hub Dimensions table ---
        let hubDimensionsHtml = '';
        const hubDims = wheel.inputs.hubDimensions;
        if (hubDims) {
            hubDimensionsHtml = `
                <h4>Hub Dimensions</h4>
                <table class="data-table">
                    <tr><td>Hub Type</td><td>${hubDims.hubType || 'N/A'}</td></tr>
                    <tr><td>PCD (L/R)</td><td>${hubDims.pcd_l} mm / ${hubDims.pcd_r} mm</td></tr>
                    <tr><td>Flange Offset (L/R)</td><td>${hubDims.flange_l} mm / ${hubDims.flange_r} mm</td></tr>
            `;
            if (hubDims.hubType === 'Classic Flange' || hubDims.hubType === 'Hook Flange') { // Hook Flange lengths use the hole diameter too (Hook Flange fix, PR #22); shd already has the 2.6 default for a blank / "-" value
                hubDimensionsHtml += `<tr><td>Spoke Hole Diameter</td><td>${hubDims.shd} mm</td></tr>`;
            }
            if (hubDims.hubType === 'Straight Pull') {
                hubDimensionsHtml += `<tr><td>Spoke Offset (L/R)</td><td>${hubDims.spo_l} mm / ${hubDims.spo_r} mm</td></tr>`;
            }
            hubDimensionsHtml += '</table>';
        }
        
    // --- Build Rim and ERD HTML with all data ---
    let rimHtml = wheel.inputs.rim;
    if (wheel.inputs.rimAsymmetry && wheel.inputs.rimAsymmetry > 0) {
        rimHtml += ` (Asym: ${wheel.inputs.rimAsymmetry.toFixed(1)} mm)`;
    }
    if (wheel.inputs.rimRowOffset) { // RIM-ROW-OFFSET: only when not 0
        rimHtml += `<br/>Row offset: ${rowOffsetText(wheel.inputs.rimRowOffset)}`;
        if (wheel.inputs.rimRowOffsetWarning) rimHtml += `<br/><span style="color:#9F6000;"><strong>CHECK:</strong> ${wheel.inputs.rimRowOffsetWarning}</span>`;
    }

    const totalWasherThickness = 2 * wheel.inputs.washerThickness;
    let erdBreakdownHtml = `Base: ${wheel.inputs.erd} mm`;
    if (wheel.inputs.washerPolicy !== 'Not Compatible' && totalWasherThickness > 0) {
        erdBreakdownHtml += `<br/>+ (2x) ${wheel.inputs.washerThickness.toFixed(1)} mm Washers (${wheel.inputs.washerPolicy})`;
    }
    erdBreakdownHtml += `<br/><strong>Final: ${wheel.inputs.finalErd} mm</strong>`;
    // EMAIL-LINES: two optional rows; empty strings (no characters at all) when the order has no such value
    const kitRowHtml = Array.isArray(wheel.inputs.kitNeeded) && wheel.inputs.kitNeeded.length ? `\n                <tr><td>Kit needed</td><td>${wheel.inputs.kitNeeded.map(k => escapeText(kitLineText(k))).join('<br/>')}</td></tr>` : ''; // HUB-KIT-NOTE
    const berdInsertRowHtml = wheel.inputs.berdInsertNote ? `\n                <tr><td>Berd inserts</td><td style="color:#9F6000"><strong>${escapeText(wheel.inputs.berdInsertNote)}</strong></td></tr>` : ''; // EXTRALITE-BERD
    const berdAdjustRowHtml = wheel.inputs.berdAdjust ? `\n                <tr><td>Berd hub adjustment</td><td>${escapeText(wheel.inputs.berdAdjust.toFixed(1))} mm (already in the Berd lengths below)</td></tr>` : ''; // EXTRALITE-BERD
    const estimateRowHtml = wheel.inputs.hubEstimate ? `\n                <tr><td>Hub geometry</td><td style="color:#9F6000"><strong>${escapeText(wheel.inputs.hubEstimate)}</strong></td></tr>` : ''; // EXTRALITE-ESTIMATE
    const freehubRowHtml = (wheel.inputs.hopeFreehub || wheel.inputs.freehubBody) ? `\n                <tr><td>Freehub body</td><td>${escapeText(wheel.inputs.hopeFreehub || wheel.inputs.freehubBody)}</td></tr>` : '';
    const hopeRowHtml = (wheel.inputs.hopeLines || []).map(t => `\n                <tr><td>Hope order</td><td><strong>${escapeText(t)}</strong></td></tr>`).join(''); // HOPE-ORDER-LINES: email only
    const nipplesRowHtml = wheel.inputs.nipplesRow ? `\n                <tr><td>Nipples</td><td>${escapeText(wheel.inputs.nipplesRow)}</td></tr>` : ''; // NIPPLES-ROW
    const ruleRowHtml = wheel.inputs.ruleName ? `\n                <tr><td>Rule</td><td>${escapeText(wheel.inputs.ruleName)}</td></tr>` : '';
        
    return `
        <div class="wheel-section">
            <h3>${position.toUpperCase()} WHEEL DETAILS</h3>
            
            <h4>Lacing Decision</h4>
            <p>Final pattern used: <strong>${crossText}</strong>.</p>
            ${wheel.alert ? `<p class="alert"><strong>NOTE:</strong> ${wheel.alert}</p>` : (wheel.inputs.spokes.includes("Berd") ? '' : '<p>The default lacing pattern passed the interference check.</p>')}

            <h4>Key Inputs</h4>
            <table class="data-table">
                <tr><td>Rim</td><td>${rimHtml}</td></tr>
                <tr><td>Hub</td><td>${wheel.inputs.hub}${wheel.inputs.hubVariant ? ` (${escapeText(wheel.inputs.hubVariant)})` : ''}</td></tr>${berdInsertRowHtml}${estimateRowHtml}${berdAdjustRowHtml}${kitRowHtml}${freehubRowHtml}${hopeRowHtml}
                <tr><td>Spokes</td><td>${wheel.inputs.spokes}</td></tr>${nipplesRowHtml}
                <tr><td>ERD Breakdown</td><td>${erdBreakdownHtml}</td></tr>
                <tr><td>Target Tension</td><td>${wheel.inputs.targetTension} kgf</td></tr>${ruleRowHtml}
            </table>

            ${hubDimensionsHtml}

            <h4>Calculated Lengths (Pre-Rounding)</h4>
            <table class="data-table">
                ${wheel.inputs.spokes.includes("Berd") ? `
                    <tr><td>Left (Raw BERD)</td><td>${wheel.lengths.left.geo} mm</td></tr>
                    <tr><td>Right (Raw BERD)</td><td>${wheel.lengths.right.geo} mm</td></tr>
                ` : `
                    <tr><td>Left (Geo)</td><td>${wheel.lengths.left.geo} mm (Stretch: ${wheel.lengths.left.stretch} mm)</td></tr>
                    <tr><td>Right (Geo)</td><td>${wheel.lengths.right.geo} mm (Stretch: ${wheel.lengths.right.stretch} mm)</td></tr>
                `}
            </table>

            <h4>Inventory Adjustments (Final Lengths)</h4>
            <table class="data-table">
                <tr><td>Left</td><td><strong>${wheel.inventory.left.quantity} x ${wheel.inventory.left.length}mm</strong> (${wheel.inventory.left.status})</td></tr>
                <tr><td>Right</td><td><strong>${wheel.inventory.right.quantity} x ${wheel.inventory.right.length}mm</strong> (${wheel.inventory.right.status})</td></tr>
            </table>
        </div>
    `;
};
    
    // --- Main HTML Structure ---
    let emailHtml = `
        <!DOCTYPE html>
        <html>
        <head>
            <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #333; line-height: 1.6; }
                .container { max-width: 600px; margin: 20px auto; padding: 20px; border: 1px solid #ddd; border-radius: 5px; }
                h1, h2, h3, h4 { color: #111; }
                a { color: #007bff; text-decoration: none; }
                .summary-box { background-color: #f4f4f7; padding: 15px; border-radius: 5px; margin-bottom: 20px; }
                .summary-box h3 { margin-top: 0; }
                .summary-box p { margin: 5px 0; font-size: 1.1em; }
                .wheel-section { margin-top: 20px; border-top: 1px solid #eee; padding-top: 20px; }
                .data-table { border-collapse: collapse; width: 100%; margin-bottom: 15px; }
                .data-table td { padding: 8px; border: 1px solid #ddd; }
                .data-table td:first-child { font-weight: bold; background-color: #f9f9f9; width: 150px; }
                .alert { color: #9F6000; background-color: #FEEFB3; padding: 10px; border-radius: 3px; }
            </style>
        </head>
        <body>
            <div class="container">
                <h2>Spoke Report for Order #${orderNumber}</h2>
                <p>Build ID: ${buildRecipe.buildId} | <a href="${orderAdminUrl}"><strong>View Order in Shopify →</strong></a></p>

                <!-- At-a-Glance Summary Box -->
                <div class="summary-box">
    <h3>Final Spoke Lengths</h3>
    ${report.front && report.front.calculationSuccessful ? `
        <p><strong>Front Wheel (${typeof report.front.crossPattern === 'object' ? `L:${report.front.crossPattern.left}, R:${report.front.crossPattern.right}` : report.front.crossPattern}-Cross):</strong></p>
        <p style="margin-left: 20px;">Left: ${report.front.inventory.left.quantity} x ${report.front.inventory.left.length}mm</p>
        <p style="margin-left: 20px;">Right: ${report.front.inventory.right.quantity} x ${report.front.inventory.right.length}mm</p>
    ` : ''}
    ${report.rear && report.rear.calculationSuccessful ? `
        <p><strong>Rear Wheel (${typeof report.rear.crossPattern === 'object' ? `L:${report.rear.crossPattern.left}, R:${report.rear.crossPattern.right}` : report.rear.crossPattern}-Cross):</strong></p>
        <p style="margin-left: 20px;">Left: ${report.rear.inventory.left.quantity} x ${report.rear.inventory.left.length}mm</p>
        <p style="margin-left: 20px;">Right: ${report.rear.inventory.right.quantity} x ${report.rear.inventory.right.length}mm</p>
    ` : ''}
</div>

                <!-- Full Details -->
                ${generateWheelHtml(report.front, 'Front')}
                ${generateWheelHtml(report.rear, 'Rear')}${extraHtml}
            </div>
        </body>
        </html>
    `;
    emailHtml = addAddonSection(emailHtml, addonLines(orderData)); // ADDON-LINES: applied first, so every box below ends up above it
    { const steel = hopeSteelInfo(orderData); emailHtml = addAttentionNotice(emailHtml, [...steel.extra.map((t) => `${t}.`), ...steel.orphan]); } // HOPE-STEEL-ADDON: the Hope lines of builds that are not in this report, and the orphan line; subject unchanged
    emailHtml = addBenchSection(emailHtml, report.benchLines); // BENCH-PLUS
    if (options && options.noteFailure) emailHtml = addNoteFailureNotice(emailHtml, options.noteFailure);
    emailHtml = addCutToOrderSection(emailHtml, report.cutToOrder); // LONG-SPOKE-FEE: "Cut to order" (under "Order these spokes")
    emailHtml = addStockAlertSection(emailHtml, report.stockAlerts); // SPOKE-STOCK-ALERTS: "Order these spokes" (under the red check box, above the report)
    emailHtml = addAttentionNotice(emailHtml, report.attention); // ORDER-CHECK-FLAGS
    emailHtml = addHubWarningNotice(emailHtml, report.hubWarnings, escapeText); // HUB-KIT-NOTE: yellow, not an error, no subject change
    emailHtml = addDoubleSquareBanner(emailHtml, report.doubleSquare); // DOUBLE-SQUARE: last, so it is the top banner
    const emailSubject = `${report.doubleSquare ? report.doubleSquare.prefix : ''}${reportNeedsAction(report, anySideNotDeducted(report)) ? 'ACTION REQUIRED: ' : ''}Spoke Calculation Complete for Order #${orderNumber}`;

    // STANDARD-STUDIO: with images the email goes through the Resend REST API so the wheel images can be inline attachments (content ids), like System;
    // the sender, reply-to and subject are exactly today's. If that fails the normal SDK send below still runs (without images).
    if (extra && extra.images && extra.images.length) {
        try {
            const sent = await sendSystemEmail({
                report: { subject: emailSubject, html: emailHtml, images: extra.images },
                to: recipientEmail, from: 'Spoke Calculator <calculator@loamlabsusa.com>', replyTo: 'LoamLabs Support <info@loamlabsusa.com>'
            });
            console.log(`✅ Successfully sent email report to ${recipientEmail} (${sent.inline ? 'inline images' : 'text only'}). Resend ID: ${sent.id}`);
            return true;
        } catch (error) {
            console.error("🚨 STANDARD-STUDIO: the email with images failed, sending it without images:", error);
        }
    }

    try {
        const { data, error } = await withTimeout(resend.emails.send({
            from: 'Spoke Calculator <calculator@loamlabsusa.com>',
            to: [recipientEmail],
            reply_to: 'LoamLabs Support <info@loamlabsusa.com>',
            subject: emailSubject,
            html: emailHtml,
        }), resendTimeoutMs(), 'Resend SDK send'); // the SDK takes no signal: the webhook stops waiting after the limit

        if (error) {
            console.error(`🚨 Failed to send email report for order #${orderNumber}. Resend API returned an error:`, error);
            return false;
        }

        console.log(`✅ Successfully sent email report to ${recipientEmail}. Resend ID: ${data.id}`);
        return true;

    } catch (error) {
        console.error(`🚨 A critical error occurred while trying to send the email for order #${orderNumber}:`, error);
        return false;
    }
}

// --- MAIN HANDLER FUNCTION with Event Routing ---
// BUNDLE-STOCK-LINK: runs one bundle-stock step with this file's Admin API helper; never throws (a failure is logged and the order path goes on).
// Off unless env BUNDLE_STOCK_LINK is "dry-run" or "on" (see _lib/bundle-stock.js).
// SLIP-PICTURES: draws the packing slip wheel pictures of a qualifying order, uploads them to Shopify Files and tags the order (see _lib/slip-pictures.js). The LAST thing in the after-reply work, after the
// saved copy. Off unless env SLIP_PICTURES is exactly "on". Never throws, never touches the note, an email, the saved sheet or the stock; its own time limit keeps it from holding the function.
async function slipPicturesStep(orderData, wheels) {
    if (!slipPicturesOn()) return;
    try { await runSlipPictures({ orderData, wheels }, { gql: makeBundleGql(process.env), log: console.log }); }
    catch (error) { console.warn('SLIP-PICTURES: step failed:', error && error.message); }
}
function orderHasWheelBuild(orderData) {
    return !!findSystemBuildRecipe(orderData) || (orderData.line_items || []).some((item) => item.properties?.some((p) => p.name === '_is_custom_wheel_build' && p.value === 'true'));
}
async function runBundleStock(what, step) {
    const mode = bundleLinkMode();
    if (mode === 'off') return null;
    const record = makeBundleRecorder({ mode }); // never throws; nothing kept without the Upstash settings
    try {
        const locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID || await getPrimaryLocationId();
        if (!locationId) { console.error(`BUNDLE-STOCK: ${what}: no location id; nothing done`); return null; }
        // its own client: a throttled call waits and retries (about 25 s at most, with random spacing), see _lib/bundle-stock-admin.js
        const gql = makeBundleGql(process.env, undefined, { onRetry: (n, ms, e) => { console.log(`BUNDLE-STOCK: ${what}: ${e.message}, retry ${n} in ${ms} ms`); record({ kind: 'retry', what, attempt: n, waitMs: ms, error: String(e.message).slice(0, 200) }); } });
        return await step({ gql, mode, locationId, log: console.log, record });
    } catch (error) {
        console.error(`BUNDLE-STOCK: ${what} failed (the nightly reconcile corrects bundle quantities):`, error);
        await record({ kind: 'failed', what, error: String((error && error.message) || error).slice(0, 300) });
        return null;
    }
}

// BENCH-PLUS: the last step of a new order. Grants what no spoke report path asked for (a Plus bought alone, or a build whose report did not get that far), puts the success line in the
// order note and, for a failure that no other email carried, sends one short internal email. A failure never goes in the order note (the customer reads it). Never throws.
async function benchPlusNoteStep(orderData) {
    try {
        const lines = await benchPlusLines(orderData); // memoized: no second call to the endpoint
        const failures = benchFailures(lines);
        if (failures.length && !benchPlusWasEmailed(orderData)) {
            try { await sendSystemEmail({ report: buildBenchFailureEmail(orderData, failures) }); }
            catch (error) { console.error(`BENCH-PLUS: order #${orderData.order_number}: the failure email could not be sent:`, error && error.message); }
        }
        const success = benchNoteLines(lines);
        if (!success.length) return;
        const live = await getOrderNote(orderData.admin_graphql_api_id);
        const note = live === null ? (orderData.note || '') : live;
        if (note.includes('Bench Plus:')) return; // the report path wrote it, or a second delivery of the same order
        await addNoteToOrder(orderData.admin_graphql_api_id, (note ? note + benchNoteText(success) : success.join('\n')), orderData.order_number);
    } catch (error) { console.error('BENCH-PLUS: note step failed:', error && error.message); }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end('Method Not Allowed');
  }

  try {
    const rawBody = await getRawBody(req);
    const hmacHeader = req.headers['x-shopify-hmac-sha256'];
    const secret = process.env.SHOPIFY_WEBHOOK_SECRET;

    if (!hmacHeader || !secret || createHmac('sha256', secret).update(rawBody).digest('base64') !== hmacHeader) {
        console.error('🚨 Verification failed.');
        return res.status(401).send('Could not verify webhook.');
    }
    
    console.log('✅ Verification successful!');
    const orderData = JSON.parse(rawBody.toString());
    const eventTopic = req.headers['x-shopify-topic'];
    let afterReply = null; // round 8: work for orders/create that runs after the answer
    let benchStep = false; // BENCH-PLUS: true for a new order that asks for a grant
    let bundleWork = null; // BUNDLE-STOCK-LINK: runs after the answer (a throttled step may wait up to ~25 s; Shopify wants the answer within 5 s)
    const bundleOn = bundleLinkMode() !== 'off';

    switch (eventTopic) {
        case 'orders/create':
            console.log(`Handling new order: #${orderData.order_number}`);
            if (bundleOn) bundleWork = () => runBundleStock('orders/create', (deps) => handleBundleOrderCreate(orderData, { ...deps, noteLines: !orderHasWheelBuild(orderData) })); // BUNDLE-STOCK-LINK (off by default)
            afterReply = await handleOrderCreate(orderData);
            benchStep = benchGrantsWanted(orderData).length > 0;
            break;
        case 'orders/cancelled':
            console.log(`Handling cancelled order: #${orderData.order_number}`);
            await handleOrderCancelled(orderData);
            if (bundleOn) bundleWork = () => runBundleStock('orders/cancelled', (deps) => handleBundleOrderCancelled(orderData, deps)); // BUNDLE-STOCK-LINK: after the build restock (that one rewrites the note)
            break;
        case 'inventory_levels/update': // BUNDLE-STOCK-LINK: a builder spoke length changed -> re-set its bundle quantities (bundle items are ignored)
            if (bundleOn) bundleWork = () => runBundleStock('inventory_levels/update', (deps) => handleInventoryLevelUpdate(orderData, deps));
            break;
        default:
            console.log(`Received unhandled event topic: ${eventTopic}`);
    }
    
    const earlier = []; // BENCH-PLUS: the note step waits for the work that also writes the note
    if (afterReply) {
        if (canRunAfterReply()) {
            // Answer first (Shopify wants the answer within about 5 seconds), then do the note, the images and the emails. The work starts one event-loop turn
            // after the answer so that the answer is on its way before the CPU-heavy image rendering begins; waitUntil keeps the function alive until it ends.
            const kind = findSystemBuildRecipe(orderData) ? 'system' : 'standard';
            const reportWork = new Promise((resolve) => setImmediate(resolve)).then(() => runAfterReply(orderData, afterReply, kind));
            earlier.push(reportWork); waitUntil(reportWork);
            console.log(`Order #${orderData.order_number}: answering the webhook now; the report work continues in the background.`);
        } else {
            await runAfterReply(orderData, afterReply, findSystemBuildRecipe(orderData) ? 'system' : 'standard'); // no waitUntil here: work first, answer after (as before round 8)
        }
    }
    if (bundleWork) { // BUNDLE-STOCK-LINK: never throws (runBundleStock catches)
        if (canRunAfterReply()) { const stockWork = new Promise((resolve) => setImmediate(resolve)).then(bundleWork); earlier.push(stockWork); waitUntil(stockWork); }
        else await bundleWork();
    }
    if (benchStep) { // BENCH-PLUS: after the spoke report and bundle work
        const step = () => benchPlusNoteStep(orderData);
        if (canRunAfterReply()) waitUntil(Promise.allSettled(earlier).then(step));
        else await step();
    }
    return res.status(200).json({ message: 'Webhook processed.' });

  } catch (error) {
    console.error('An error occurred in the webhook handler:', error);
    return res.status(500).send('Internal Server Error.');
  }
}
