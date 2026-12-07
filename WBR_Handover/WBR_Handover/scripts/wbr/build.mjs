// Builds the WBR data file for one report week and writes the workbook.
// Usage: node scripts/wbr/build.mjs [--cutoff "YYYY-MM-DD HH:MM:SS"] [--fixes] [--out file.xlsx]
//   cutoff defaults to now (IST). W0 = the week containing the cut-off, W-1/W-2/W-3 the three
//   weeks before it, 4-wk = the four weeks before W-3. Weeks are Mon–Sun IST.
//   --fixes = the corrected / redesigned definitions (the report that is sent); without it the
//   modules reproduce the teammate's 27-Oct definitions (used by check_*.mjs).
// Each section module returns { key: { kind, value, num, den, matureShare, note, weeksCovered } }
// for any date range; the 4-wk column runs the whole range once (pooled) and shows counts
// as total / weeks. The sheet's rows, units and "How it's calculated" text are in LAYOUT below.
import { writeFileSync, mkdirSync } from 'fs'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import { join, dirname } from 'path'
import * as ops from './ops.mjs'
import * as logistics from './logistics.mjs'
import * as returns from './returns.mjs'
import * as support from './support.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const args = process.argv.slice(2)
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null }
const FIXES = args.includes('--fixes')
const TEMPLATE = join(ROOT, 'wbr_template.xlsx')

// ---- Periods ----
function istNow() {
  const d = new Date(Date.now() + 5.5 * 3600e3)
  return d.toISOString().slice(0, 19).replace('T', ' ')
}
const cutoff = arg('--cutoff') || istNow()
const day = (s) => new Date(s.slice(0, 10) + 'T00:00:00Z')
const iso = (d) => d.toISOString().slice(0, 10)
const addDays = (d, n) => new Date(d.getTime() + n * 86400e3)
const c = day(cutoff)
const w0Start = addDays(c, -((c.getUTCDay() + 6) % 7))
const P = {
  wk4: { start: iso(addDays(w0Start, -49)), end: iso(addDays(w0Start, -22)), weeks: 4 },
  w3: { start: iso(addDays(w0Start, -21)), end: iso(addDays(w0Start, -15)), weeks: 1 },
  w2: { start: iso(addDays(w0Start, -14)), end: iso(addDays(w0Start, -8)), weeks: 1 },
  w1: { start: iso(addDays(w0Start, -7)), end: iso(addDays(w0Start, -1)), weeks: 1 },
  w0: { start: iso(w0Start), end: cutoff.slice(0, 10), weeks: 1 },
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dm = (s) => `${parseInt(s.slice(8, 10))} ${MON[parseInt(s.slice(5, 7)) - 1]}`
const range = (p) => `${dm(p.start)} – ${dm(p.end)}`
P.wk4.header = `4-wk avg\n${range(P.wk4)}`
P.w3.header = `W-3\n${range(P.w3)}`
P.w2.header = `W-2\n${range(P.w2)}`
P.w1.header = `W-1\n${range(P.w1)}`
P.w0.header = `W0 so far\n${range(P.w0)} ${cutoff.slice(11, 16)}`
console.log('Cut-off', cutoff, JSON.stringify(P))

// ---- Compute ----
const opts = { fixes: FIXES }
const results = {}
for (const [pk, p] of Object.entries(P)) {
  const period = { start: p.start, end: p.end, cutoff }
  const t0 = Date.now()
  const [o, l] = await Promise.all([ops.compute(period, opts), logistics.compute(period, opts)])
  const orders = { all: o.OP01.value, cod: o['OP01.1'].value, prepaid: o['OP01.2'].value }
  const [r, s] = await Promise.all([
    returns.compute(period, { ...opts, orders, shipments: l.LG00.value }),
    support.compute(period, { ...opts, orders: o.OP01.value }),
  ])
  results[pk] = { ...o, ...l, ...r, ...s }
  console.log(`${pk} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
}

// ---- Assemble per key ----
// Times are computed in hours; each row is shown in the unit that suits its size:
// turnaround times and ticket resolution in days, short response times in minutes / seconds.
// Support rows computed in hours that read better in another unit (sub-rows of a channel / team list
// each take the unit that suits their own size).
const UNIT_FACTOR = { sec: 3600, min: 60, hrs: 1, days: 1 / 24 }
const CS_UNIT = {
  // FRT (business hours): WhatsApp / social in minutes, email / portal in hours
  'CS05.c0': 'min', 'CS05.c1': 'min', 'CS05.c2': 'hrs', 'CS05.c3': 'hrs',
  'CS11.1': 'days', 'CS11.t4': 'hrs', 'CS11.t5': 'hrs',
}
const UNIT_WORD = { sec: 'seconds', min: 'minutes', hrs: 'hours', days: 'days' }
const FROM_HOURS = {
  ...Object.fromEntries(['OP08', 'OP09', 'LG04', 'RV03', 'RV05', 'EF04']
    .flatMap(k => [k, `${k}.1`, `${k}.p90`]).map(k => [k, 1 / 24])),
  'CS09.1': 1 / 24, CS11: 1 / 24, 'CS11.2': 1 / 24, 'CS16.3': 1 / 24,
  ...Object.fromEntries(support.CHILD_TEAMS.map((_, i) => [`CS11.t${i}`, 1 / 24])),
  // Units by size (4-Nov review): seconds < 1 min, minutes < 1 h, hours < 1 day, else days.
  ...Object.fromEntries(Object.entries(CS_UNIT).map(([k, u]) => [k, UNIT_FACTOR[u]])),
  CS09: 1 / 60, // AHT ~450 s -> minutes (calls are measured in seconds)
  'CS06.1': 60, 'CS05.1': 3600,
}
const values = {}
for (const [pk, res] of Object.entries(results)) {
  for (const [key, m] of Object.entries(res)) {
    if (key.startsWith('_')) continue
    const v = { ...m }
    if (pk === 'wk4' && m.kind === 'count' && m.value != null) {
      const weeks = m.weeksCovered ?? P.wk4.weeks
      v.value = weeks ? m.value / weeks : null
    }
    const f = FROM_HOURS[key]
    if (f) {
      if (v.value != null) v.value *= f
      if (v.num != null) v.num *= f
    }
    ;(values[key] ||= {})[pk] = v
  }
}

// ---- Layout: sections, rows, units and calculation logic ----
// fmt: count | pct | ratio2 | ratio1 | hrs | days | min | sec. Rows with an id are metric rows; the rest are
// sub-rows of the row above. tat() adds the avg / median / P90 rows of a turnaround time.
const tat = (id, key, name, unit, logic) => [
  { id, key, label: `${name}, avg (${unit})`, fmt: unit, logic },
  { key: `${key}.1`, label: `${name}, median (${unit})`, fmt: unit, logic: 'Middle value of the same list.' },
  { key: `${key}.p90`, label: `${name}, P90 (${unit})`, fmt: unit, logic: '90% of the same list are at or below this value.' },
]
// FRT, one row per channel (average only), each in the unit that suits it. FRT = first reply written by
// a real agent: the automatic "team is offline" / "request received" messages are not a response.
const FRT_SOURCES = ['WhatsApp', 'Facebook / Instagram comments and messages', 'Email and Outbound Email', 'Portal and any other written source']
const frtRows = () => support.CHANNELS.map(([label], i) => {
  const k = `CS05.c${i}`, u = CS_UNIT[k] || 'hrs'
  return { id: i ? `CS05.${i}` : 'CS05', key: k, label: `FRT – ${label}, avg (${UNIT_WORD[u]})`, fmt: u, logic: `Same method as the Customer Support dashboard's agent FRT: ticket creation → first public reply written by a Freshdesk agent (automatic "team is offline" / acknowledgement messages are not counted), in Freshdesk business hours only (${label === 'Social media' ? '08:00–22:00' : '10:00–19:00'} IST, every day; a message at 21:00 answered at 10:15 next day = 15 min). Customer tickets (CS01 base) from ${FRT_SOURCES[i]}. Phone is answered on the call: see CS07 ASA.` }
})
const ORDERS = 'D2C orders: MyFrido Shopify, India, excl. test, ₹0, POS and exchange-replacement (_EX) orders, by order time (IST)'
const AWBS = 'forward Clickpost AWBs, channel SHOPIFY, excl. exchange-replacement (_EX) AWBs, by AWB creation time (IST)'
const REQ = 'requests raised in the week (request time IST) on D2C orders, one per order (the latest request when an order was requested more than once)'
const RA_BASE = 'D2C orders placed in the week (sales fact table, Shopify excl. Retail Store and International, _EX orders excluded)'
const LAYOUT = [
  { title: 'Operations – orders & cancellations (by order date)', rows: [
    { id: 'OP01', key: 'OP01', label: 'Total orders', fmt: 'count', logic: `Count of ${ORDERS}.` },
    { key: 'OP01.1', label: 'COD orders (incl. PPCOD)', fmt: 'count', logic: 'Orders whose payment type is COD or PPCOD (part-paid COD) in fact_shopify_myfrido_mobility_all_orders.' },
    { key: 'OP01.2', label: 'Prepaid orders', fmt: 'count', logic: 'Total orders − COD orders.' },
    { key: 'OP01.3', label: 'COD share of orders', fmt: 'pct', logic: 'COD orders ÷ total orders.' },
    { id: 'OP02', key: 'OP02', label: 'Orders with 1 item', fmt: 'count', logic: 'Orders whose line items add up to 1 unit (quantity summed over the order\'s Shopify line items; ₹0 "FREE GIFT COUPON" lines, gift cards and non-shipping lines left out).' },
    { key: 'OP02.1', label: 'Orders with more than 1 item', fmt: 'count', logic: 'Orders whose line items add up to 2 or more units. OP02 + OP02.1 = total orders.' },
    { key: 'OP02.2', label: 'Multi-item share of orders', fmt: 'pct', logic: 'Orders with more than 1 item ÷ total orders.' },
    { id: 'OP03', key: 'OP03S', label: 'Split shipment % (multi-item orders)', fmt: 'pct', logic: 'Multi-item orders shipped in 2 or more live AWBs ÷ multi-item orders with at least one live AWB by the cut-off. Not counted as a split: AWBs cancelled later, and reshipments (an AWB created after an earlier AWB of the same order went RTO or Lost). Recent weeks can rise as the later parts of an order ship.' },
    { id: 'OP04', key: 'OP04', label: 'Stock availability at order time', fmt: 'pct', logic: 'Orders whose every live AWB was created within 72 h of ordering ÷ orders at least 72 h old (orders cancelled with no AWB within 72 h left out). Proxy for stock: a missing AWB is read as out of stock.' },
    { key: 'OP04.1', label: 'Partial availability (first AWB ≤ 72 h)', fmt: 'pct', logic: 'Orders whose first AWB was created within 72 h ÷ the same base as OP04.' },
    { key: 'OP04.2', label: 'OOS-blocked orders (no AWB within 72 h)', fmt: 'count', logic: 'Orders in the OP04 base with no AWB within 72 h of ordering.' },
    { id: 'OP05', key: 'OP05', label: 'Processed within 24 h', fmt: 'pct', logic: 'Orders whose first AWB was created within 24 h of ordering ÷ orders at least 24 h old (orders cancelled with no AWB within 24 h left out).' },
    { id: 'OP06', key: 'OP06', label: 'Fulfilled within 5 days (order creation → delivery)', fmt: 'pct', logic: 'Orders whose every live AWB was delivered within 120 h of order creation ÷ orders at least 120 h old (orders cancelled before any AWB, and orders whose AWBs were all cancelled, left out).' },
    ...tat('OP07', 'OP07', 'Order processed TAT (order → first AWB)', 'hrs', 'Order time → creation of the order\'s first AWB, in hours, over orders that have an AWB by the cut-off.'),
    ...tat('OP09', 'OP09', 'Order in-transit TAT (first pickup → final delivery)', 'days', 'First courier pickup of a live AWB → delivery of the order\'s last live AWB, in days, over orders whose live AWBs are all delivered. The gap between OP07 and OP09 is the AWB-to-pickup handover (LG03).'),
    ...tat('OP08', 'OP08', 'Order fulfilled TAT (order → final delivery)', 'days', 'Order time → delivery of the order\'s last live AWB, in days, over orders whose live AWBs are all delivered.'),
    { id: 'CN01', key: 'CN01', label: 'Total cancelled orders', fmt: 'count', logic: 'Orders placed in the week and cancelled in Shopify (cancelled_at) by the cut-off.' },
    { id: 'CN02', key: 'CN02', label: 'Cancellation %', fmt: 'pct', logic: 'Cancelled orders ÷ total orders of the same week.' },
    { key: 'CN02.1', label: 'Cancellation % – COD (incl. PPCOD)', fmt: 'pct', logic: 'Cancelled COD + PPCOD orders ÷ COD + PPCOD orders.' },
    { key: 'CN02.2', label: 'Cancellation % – Prepaid', fmt: 'pct', logic: 'Cancelled prepaid orders ÷ prepaid orders.' },
    { id: 'CN03', key: 'CN05', label: 'Cancelled in ≤ 15 min (% of total cancelled)', fmt: 'pct', logic: 'Cancellations within 15 min of ordering ÷ total cancelled (CN01). CN03 and its three sub-rows add up to 100%.' },
    { key: 'CN05.1', label: 'Cancelled in 15 min – 24 h', fmt: 'pct', logic: 'Cancellations 15 min – 24 h after ordering ÷ total cancelled.' },
    { key: 'CN05.2', label: 'Cancelled in 24 – 72 h', fmt: 'pct', logic: 'Cancellations 24 – 72 h after ordering ÷ total cancelled.' },
    { key: 'CN05.3', label: 'Cancelled after 3 days', fmt: 'pct', logic: 'Cancellations more than 72 h after ordering ÷ total cancelled.' },
  ] },
  { title: 'Logistics – shipments (by AWB creation date)', rows: [
    { id: 'LG00', key: 'LG00', label: 'Shipments created (forward AWBs)', fmt: 'count', logic: `Count of ${AWBS}, incl. AWBs cancelled later.` },
    { key: 'LG00.1', label: 'COD share of AWBs', fmt: 'pct', logic: 'AWBs with payment_mode COD ÷ all AWBs.' },
    { key: 'LG00.2', label: 'Prepaid share of AWBs', fmt: 'pct', logic: 'All other AWBs ÷ all AWBs.' },
    { id: 'LG12', key: 'LG12', label: 'Delivered % (live, still maturing)', fmt: 'pct', logic: 'AWBs delivered by the cut-off ÷ non-cancelled AWBs (same base as LG05). Recent weeks rise as shipments are delivered.' },
    { key: 'LG12.1', label: 'Delivered % – COD', fmt: 'pct', logic: 'Same, COD AWBs only.' },
    { key: 'LG12.2', label: 'Delivered % – Prepaid', fmt: 'pct', logic: 'Same, prepaid AWBs only.' },
    { id: 'LG01', key: 'LG01', label: 'Shipped within 24 h', fmt: 'pct', logic: 'AWBs picked up within 24 h of creation ÷ non-cancelled AWBs created at least 24 h before the cut-off.' },
    { id: 'LG02', key: 'LG02', label: 'Delivered within 3 days of pickup', fmt: 'pct', logic: 'AWBs delivered within 72 h of pickup ÷ non-cancelled AWBs picked up at least 72 h before the cut-off (RTOs with no delivery attempt left out).' },
    { key: 'LG02.1', label: 'Delivered in 3 days – COD', fmt: 'pct', logic: 'Same, COD AWBs only.' },
    { key: 'LG02.2', label: 'Delivered in 3 days – Prepaid', fmt: 'pct', logic: 'Same, prepaid AWBs only.' },
    ...tat('LG03', 'LG03', 'Order shipped TAT (AWB created → pickup)', 'hrs', 'AWB creation → courier pickup, in hours, over AWBs picked up by the cut-off (negative durations from bad pickup dates dropped).'),
    ...tat('LG04', 'LG04', 'Order in-transit TAT (pickup → delivery)', 'days', 'Courier pickup → delivery, in days, over AWBs delivered by the cut-off.'),
    { id: 'LG05', key: 'LG05L', label: 'RTO % (live, still maturing)', fmt: 'pct', logic: 'AWBs marked RTO by the cut-off (not delivered, not Lost) ÷ non-cancelled AWBs. Recent weeks keep rising for about 2–3 weeks as RTOs are marked.' },
    { key: 'LG05L.1', label: 'RTO % – COD', fmt: 'pct', logic: 'Same, COD AWBs only.' },
    { key: 'LG05L.2', label: 'RTO % – Prepaid', fmt: 'pct', logic: 'Same, prepaid AWBs only.' },
    { id: 'RT01', key: 'RT01', label: 'RTO within 3 days of shipment creation', fmt: 'pct', logic: 'RTOs marked within 72 h of AWB creation ÷ non-cancelled AWBs (live, same base as LG05).' },
    { id: 'RT02', key: 'RT02', label: 'RTO after 3 days of shipment creation', fmt: 'pct', logic: 'RTOs marked more than 72 h after AWB creation ÷ non-cancelled AWBs (live). RT01 + RT02 = LG05.' },
    { id: 'RT03', key: 'RT03', label: 'RTO after EDD breach', fmt: 'pct', logic: 'RTOs marked after the courier\'s EDD day (RTO mark date later than the EDD date) ÷ non-cancelled AWBs (live, same base as LG05).' },
    { key: 'RT03.1', label: 'RTO after EDD breach (% of all RTOs)', fmt: 'pct', logic: 'The same RTOs ÷ all RTOs (LG05 numerator).' },
    { id: 'LG06', key: 'LG06', label: 'EDD breach %', fmt: 'pct', logic: 'AWBs not delivered by the end of the courier\'s EDD day ÷ non-cancelled AWBs whose EDD day ended before the cut-off day.' },
    { id: 'LG07', key: 'LG07', label: 'Breaches delivered within 2 days of EDD', fmt: 'pct', logic: 'EDD breaches delivered within EDD + 2 days ÷ breaches whose EDD + 2 day ended before the cut-off day.' },
    { id: 'LG08', key: 'LG08', label: 'FASR (first-attempt success)', fmt: 'pct', logic: 'AWBs delivered on the first attempt (no 2nd attempt and no failed-delivery reason) ÷ attempted AWBs that are delivered or RTO.' },
    { key: 'LG08.1', label: 'FASR – COD', fmt: 'pct', logic: 'Same, COD AWBs only.' },
    { key: 'LG08.2', label: 'FASR – Prepaid', fmt: 'pct', logic: 'Same, prepaid AWBs only.' },
    { id: 'LG09', key: 'LG09', label: 'RASR (re-attempt success)', fmt: 'pct', logic: 'AWBs delivered after a re-attempt (2nd attempt or later) ÷ all attempted AWBs (at least one delivery attempt by the cut-off, the LG10 base).' },
    { id: 'LG10', key: 'LG10', label: 'NDR %', fmt: 'pct', logic: 'AWBs with a failed delivery attempt (failed-delivery reason on file, or a 2nd attempt) ÷ AWBs with at least one attempt.' },
    { key: 'LG10.1', label: 'NDR % – COD', fmt: 'pct', logic: 'Same, COD AWBs only.' },
    { key: 'LG10.2', label: 'NDR % – Prepaid', fmt: 'pct', logic: 'Same, prepaid AWBs only.' },
    { id: 'LG11', key: 'LG11', label: 'NDR resolved %', fmt: 'pct', logic: 'NDR AWBs delivered ÷ NDR AWBs that are delivered or RTO.' },
    { key: 'LG11.1', label: 'NDR resolved within 24 h of first attempt', fmt: 'pct', logic: 'NDR AWBs delivered within 24 h of the first attempt ÷ the same base as LG11.' },
  ] },
  { title: 'Returns, exchanges & refunds', rows: [
    { id: 'RE01', key: 'RE01', label: 'Total CIR orders (orders of the week now in CIR)', fmt: 'count', logic: `Order-to-order map, same as the dashboard's D2C Return Analysis page: ${RA_BASE} whose final status is CIR.` },
    { id: 'RE02', key: 'RE02', label: 'CIR % (revenue)', fmt: 'pct', logic: 'Value (incl. GST) of the week\'s order lines with status CIR ÷ value of all the week\'s order lines (cancelled and RTO included) – the Return Analysis page\'s CIR %. Orders under 14 days old are provisional (the page\'s rule).' },
    { key: 'RE02.1', label: 'CIR % – COD (incl. PPCOD)', fmt: 'pct', logic: 'Same, COD + PPCOD order lines only.' },
    { key: 'RE02.2', label: 'CIR % – Prepaid', fmt: 'pct', logic: 'Same, prepaid order lines only.' },
    { key: 'RE02.3', label: 'CIR % (qty)', fmt: 'pct', logic: 'Units of CIR lines ÷ units of all lines – the page\'s Qty view.' },
    { key: 'RE02.4', label: 'CIR % of delivered orders (revenue)', fmt: 'pct', logic: 'Value (incl. GST) of CIR lines ÷ value of the week\'s delivered lines, where delivered = status Delivered, CIR or Exchange (sales fact table; cancelled, RTO and still-in-transit lines left out).' },
    ...(FIXES ? [
      { id: 'RE04', key: 'RE04', label: 'CIR orders picked up', fmt: 'count', logic: 'Of the CIR orders in RE01 (same orders, order-to-order map), those whose return pickup was done by the cut-off (Clickpost reverse pickup date on any return request of the order), whenever it happened.' },
      { key: 'RE04.1', label: 'Pickup % of CIR orders', fmt: 'pct', logic: 'RE04 ÷ RE01. Recent weeks rise as pickups happen.' },
      { id: 'RE05', key: 'RE05', label: 'CIR orders refunded', fmt: 'count', logic: 'Of the CIR orders in RE01, those refunded by the cut-off, with or without a pickup: refund processed date on any return request of the order (Clickpost) or a refund on the order in Shopify.' },
      { key: 'RE05.1', label: 'Refund % of CIR orders', fmt: 'pct', logic: 'RE05 ÷ RE01.' },
      { key: 'RE05.2', label: 'Refund % of picked-up CIR orders', fmt: 'pct', logic: 'Picked-up CIR orders that are refunded ÷ picked-up CIR orders (RE04).' },
      { key: 'RE05.3', label: 'Refund % of CIR orders – Prepaid', fmt: 'pct', logic: 'Same as RE05.1, prepaid orders only.' },
      { key: 'RE05.4', label: 'Refund % of CIR orders – COD (incl. PPCOD)', fmt: 'pct', logic: 'Same as RE05.1, COD + PPCOD orders only (refund to bank / UPI / payout link).' },
    ] : []),
    ...tat('RE03', 'RE03', 'Return creation time after delivery', 'days', `Forward delivery → return request, in days, over return ${REQ}.`),
    { id: 'EX01', key: 'EX01', label: 'Total exchange orders (orders of the week now in Exchange)', fmt: 'count', logic: `Order-to-order map, same as the dashboard's D2C Return Analysis page: ${RA_BASE} whose final status is Exchange.` },
    { id: 'EX02', key: 'EX02', label: 'Exchange % (revenue)', fmt: 'pct', logic: 'Value (incl. GST) of the week\'s order lines with status Exchange ÷ value of all the week\'s order lines – the Return Analysis page\'s Exchange %. Orders under 14 days old are provisional.' },
    { key: 'EX02.1', label: 'Exchange % – COD (incl. PPCOD)', fmt: 'pct', logic: 'Same, COD + PPCOD order lines only.' },
    { key: 'EX02.2', label: 'Exchange % – Prepaid', fmt: 'pct', logic: 'Same, prepaid order lines only.' },
    { key: 'EX02.3', label: 'Exchange % (qty)', fmt: 'pct', logic: 'Units of Exchange lines ÷ units of all lines – the page\'s Qty view.' },
    { key: 'EX02.4', label: 'Exchange % of delivered orders (revenue)', fmt: 'pct', logic: 'Value (incl. GST) of Exchange lines ÷ value of the week\'s delivered lines (status Delivered, CIR or Exchange), same base as RE02.4.' },
    ...tat('EX03', 'EX03', 'Exchange creation time after delivery', 'days', `Forward delivery → exchange request, in days, over exchange ${REQ}.`),
    { id: 'RV01', key: 'RV01', label: 'Total RVP created (by request date)', fmt: 'count', logic: `Reverse pickups the team handled this week: return + exchange ${REQ}, one per order and type. Unlike RE01 / EX01 this is by request date, not order date.` },
    { key: 'RV01.1', label: 'RVP – CIR', fmt: 'count', logic: 'Return requests in RV01.' },
    { key: 'RV01.2', label: 'RVP – Exchange', fmt: 'count', logic: 'Exchange requests in RV01.' },
    { key: 'RV01.3', label: 'RVP cancelled before pickup', fmt: 'count', logic: 'RV01 requests whose reverse AWB has Clickpost status "Cancelled" (last updated by the cut-off) and no pickup date.' },
    { id: 'RV02', key: 'RV02', label: 'RVP pickup completed %', fmt: 'pct', logic: 'RV01 requests picked up by the cut-off (Clickpost reverse pickup date) ÷ RV01 (cancelled requests stay in the base). Recent weeks rise as pickups happen.' },
    ...tat('RV03', 'RV03', 'RVP pickup TAT (request → pickup)', 'days', 'Request time → reverse pickup, in days, over RV01 requests picked up by the cut-off.'),
    { id: 'RV04', key: 'RV04', label: 'RVP done within 2 days', fmt: 'pct', logic: 'Picked up within 48 h of the request ÷ non-cancelled RV01 requests raised at least 48 h before the cut-off.' },
    ...tat('RV05', 'RV05', 'RVP in-transit TAT (pickup → warehouse)', 'days', 'Reverse pickup → delivery at the warehouse, in days, over picked-up requests delivered by the cut-off.'),
    { id: 'RF01', key: 'RF01', label: 'Refund within 1 day of pickup', fmt: 'pct', logic: 'Return requests picked up in the week (at least 1 day before the cut-off) refunded within 24 h of pickup ÷ those requests.' },
    { key: 'RF01.1', label: 'Refund in 1 day – Prepaid', fmt: 'pct', logic: 'Same, order type PREPAID.' },
    { key: 'RF01.2', label: 'Refund in 1 day – COD (bank/UPI)', fmt: 'pct', logic: 'Same, order type COD (refund to bank / UPI / payout link).' },
    { id: 'EF01', key: 'EF01', label: 'Exchange forward orders (AWBs)', fmt: 'count', logic: 'Forward SHOPIFY _EX (exchange-replacement) AWBs created in the week.' },
    { id: 'EF02', key: 'EF02', label: 'Exchange forward delivered %', fmt: 'pct', logic: 'Delivered by the cut-off ÷ non-cancelled EF01 AWBs created at least 5 days before the cut-off.' },
    { id: 'EF03', key: 'EF03', label: 'Exchange forward RTO %', fmt: 'pct', logic: 'RTO ÷ non-cancelled EF01 AWBs; shown once the whole week is 14 days old.' },
    ...tat('EF04', 'EF04', 'Exchange fulfilment time (request → delivery)', 'days', 'Latest exchange request of the base order (at or before the _EX AWB) → delivery of the _EX AWB, in days.'),
  ] },
  { title: 'Customer support – tickets (by created date) and calls (by call date)', rows: [
    { id: 'CS01', key: 'CS01', label: FIXES ? 'Tickets created (customer tickets: parent + standalone)' : 'Tickets created', fmt: 'count', logic: FIXES
      ? 'Freshdesk tickets created in the week (IST) by customers: Parent tickets (a child follow-up was raised) + standalone tickets (no child). Left out: Junk; child tickets; the support team\'s list (Outside Hours group; SPAM / Outside Hours Of Operation / Call Drop; Misc › Others › Other; Misc › Incomplete conversation › Call dropped / Spam call); outbound call tickets ("Manual dialing ticket …" and disposition Outbound Call); Misc › Duplicate or merged, Not a Frido customer, social greeting, abusive; Type Call Drop / Spam; internal / system emails from Frido mailboxes (CXO escalations kept). Every ticket row below uses this base unless it says otherwise. All channels: tickets carry no sales-channel field.'
      : 'Freshdesk tickets created in the week (IST), Junk excluded. All channels: tickets carry no sales-channel field.' },
    { key: 'CS01.1', label: 'Parent tickets', fmt: 'count', logic: 'Association type Parent: customer tickets for which a child follow-up was raised.' },
    { key: 'CS01.3', label: FIXES ? 'Standalone tickets' : 'Blank / other association', fmt: 'count', logic: `No association: customer tickets handled without a child follow-up.${FIXES ? ' CS01.1 + CS01.3 = CS01.' : ''}` },
    { key: 'CS01.2', label: FIXES ? 'Child tickets (internal follow-ups, not in CS01)' : 'Child tickets', fmt: 'count', logic: `Association type Child: follow-ups raised by agents to warehouse / backend teams${FIXES ? ', same exclusions applied. Used only by CS11.2 and CS13 / CS14' : ''}.` },
    { id: 'CS02', key: 'CS02', label: 'Unique customers', fmt: 'count', logic: `Distinct customers (contact id, else phone, else email) over the week's tickets${FIXES ? ' (CS01 base), Frido agents and mailboxes (@myfrido.com / @frido.com) left out' : ''}.` },
    { id: 'CS03', key: 'CS03', label: 'Contact per order', fmt: 'ratio2', logic: 'Tickets created (CS01: customer tickets, parent + standalone) ÷ D2C orders. How many support tickets are raised per order placed.' },
    { id: 'CS04', key: 'CS04', label: FIXES ? 'Avg customer interactions per ticket' : 'Avg interactions per ticket', fmt: 'ratio2', logic: FIXES
      ? 'Customer-side messages only: the opening message (1) + the customer\'s later public messages up to the cut-off, ÷ tickets created (CS01). Agent replies, private notes and automated messages are not counted. Phone tickets mostly count 1 (calls are not stored as messages).'
      : 'Public conversations (both directions, up to the cut-off) ÷ tickets with at least one.' },
    { key: 'CS04.1', label: 'Reopened tickets (count)', fmt: 'count', logic: 'CS01 tickets reopened at least once by the cut-off (Freshdesk keeps only the last reopen time, so repeat reopens of one ticket count once).' },
    { key: 'CS04.2', label: 'Reopen %', fmt: 'pct', logic: 'Reopened tickets ÷ tickets created (CS01).' },
    { key: 'CS04.3', label: 'Contacts per ticket ((tickets + reopens) ÷ tickets)', fmt: 'ratio2', logic: '(Tickets created + reopened tickets) ÷ tickets created.' },
    ...(FIXES ? frtRows() : [
      { id: 'CS05', key: 'CS05', label: 'FRT – system (incl. bots), avg (hours)', fmt: 'hrs', logic: 'Ticket creation → first public outgoing reply (bots included), parent and standalone tickets.' },
      { key: 'CS05.1', label: 'FRT – system (incl. bots), median (seconds)', fmt: 'sec', logic: 'Middle value of the same list, in seconds.' },
      { id: 'CS06', key: 'CS06', label: 'Agent FRT (human), avg (hours)', fmt: 'hrs', logic: 'Ticket creation → Freshdesk first_responded_at (agent), parent and standalone tickets.' },
      { key: 'CS06.1', label: 'Agent FRT (human), median (minutes)', fmt: 'min', logic: 'Middle value of the same list, in minutes.' },
    ]),
    { id: 'CS07', key: 'CS07', label: 'ASA – answered inbound calls (seconds)', fmt: 'sec', logic: 'Average time to answer over answered inbound Ozonetel calls (test line excluded).' },
    { key: 'CS07.1', label: '% calls answered ≤ 10 s', fmt: 'pct', logic: 'Answered calls with time to answer ≤ 10 s ÷ answered calls.' },
    { id: 'CS08', key: 'CS08', label: 'Inbound call abandonment %', fmt: 'pct', logic: '(Calls offered − calls answered) ÷ calls offered.' },
    { key: 'CS08.1', label: 'Inbound calls offered', fmt: 'count', logic: 'Distinct inbound call ids, all campaigns except the test line.' },
    { key: 'CS08.2', label: 'Inbound calls answered', fmt: 'count', logic: 'Distinct call ids with an Answered leg.' },
    { key: 'CS08.3', label: 'Unique inbound callers', fmt: 'count', logic: 'Distinct caller numbers.' },
    { id: 'CS09', key: 'CS09', label: 'AHT – calls (talk + hold + ACW) (minutes)', fmt: 'min', logic: 'Talk + hold + wrap-up time, average over answered calls (one answered leg per call).' },
    ...(FIXES ? [] : [{ key: 'CS09.1', label: 'ART – tickets (Freshdesk resolution time) (days)', fmt: 'days', logic: 'Freshdesk Resolution_Time_hrs ÷ 24, average over tickets resolved by the cut-off.' }]),
    { id: 'CS10', key: 'CS10', label: 'ACW – calls (seconds)', fmt: 'sec', logic: 'Wrap-up time, average over answered calls.' },
    { id: 'CS11', key: 'CS11', label: FIXES ? 'TTR (created → closed), avg (days)' : 'TTR (created → resolved/closed), avg (days)', fmt: 'days', logic: FIXES ? 'Ticket creation → closed, in days, average over tickets closed by the cut-off. Closing comes after resolving (Freshdesk closes resolved tickets later), so this is longer than a created → resolved time.' : 'Ticket creation → resolved, in days, average over tickets resolved by the cut-off.' },
    { key: 'CS11.1', label: FIXES ? 'TTR (created → closed), median (days)' : 'TTR (created → resolved/closed), median (hours)', fmt: FIXES ? 'days' : 'hrs', logic: `Middle value of the same list, in ${FIXES ? 'days' : 'hours'}.` },
    { key: 'CS11.2', label: FIXES ? 'TTR – child tickets (created → closed), avg (days)' : 'TTR – child tickets, avg (days)', fmt: 'days', logic: 'Same as CS11, child tickets only (CS01.2): how fast internal follow-ups close.' },
    ...support.CHILD_TEAMS.map(([name], i) => ({ key: `CS11.t${i}`, label: `Child TTR – ${name}, avg (${UNIT_WORD[CS_UNIT[`CS11.t${i}`] || 'days']})`, fmt: CS_UNIT[`CS11.t${i}`] || 'days', logic: `Same as CS11.2, child tickets raised to ${i === support.CHILD_TEAMS.length - 1 ? 'any other team (Approval, Technology & Marketing, CS groups …)' : `the ${name} team`}.` })),
    { id: 'CS12', key: 'CS12', label: 'Closed beyond 5 days %', fmt: 'pct', logic: `Of tickets created at least 5 days before the cut-off: (${FIXES ? 'closed' : 'resolved'} after more than 5 days + still ${FIXES ? 'not closed' : 'open'}) ÷ (${FIXES ? 'closed' : 'resolved'} + still ${FIXES ? 'not closed' : 'open'}).` },
    { key: 'CS12.1', label: FIXES ? 'Not closed after 5 days (count)' : 'Still open > 5 days (count)', fmt: 'count', logic: FIXES ? 'Tickets older than 5 days not Closed at the cut-off (resolved-but-not-closed included).' : 'Tickets older than 5 days not Resolved / Closed at the cut-off.' },
    { id: 'CS13', key: 'CS13', label: 'MCR % (multi-contact)', fmt: 'pct', logic: 'Child tickets (CS01.2) ÷ (parent + standalone tickets).' },
    { id: 'CS14', key: 'CS14', label: 'FCR % (100% − MCR)', fmt: 'pct', logic: '1 − MCR.' },
    { id: 'CS16', key: 'CS16', label: 'CXO escalations', fmt: 'count', logic: 'Tickets with a CXO stage set.' },
    { key: 'CS16.1', label: FIXES ? 'CXO closed' : 'CXO resolved', fmt: 'count', logic: `CXO tickets ${FIXES ? 'closed' : 'resolved'} by the cut-off.` },
    { key: 'CS16.2', label: FIXES ? 'CXO not closed' : 'CXO still open', fmt: 'count', logic: `CXO tickets not ${FIXES ? 'closed' : 'resolved'} by the cut-off.` },
    { key: 'CS16.3', label: FIXES ? 'CXO avg TTR (created → closed) (days)' : 'CXO avg TTR (days)', fmt: 'days', logic: `Creation → ${FIXES ? 'closed' : 'resolved'}, in days, average over the ${FIXES ? 'closed' : 'resolved'} CXO tickets.` },
    { id: 'CS17', key: 'CS17', label: 'Tickets closed (throughput)', fmt: 'count', logic: FIXES ? 'Customer tickets (CS01 rules) closed on the week\'s days, whatever their created date.' : 'Tickets resolved on the week\'s days, whatever their created date.' },
    { id: 'SM01', key: 'SM01', label: 'Social media negative sentiment %', fmt: 'pct', logic: 'Share of social media tickets (Instagram, Facebook etc.) tagged Negative in the CSD tool, by ticket created week. Source: CSD weekly export.' },
    { key: 'SM02', label: 'Social media neutral sentiment %', fmt: 'pct', logic: 'Share tagged Neutral. SM01 + SM02 + SM03 = 100%.' },
    { key: 'SM03', label: 'Social media positive sentiment %', fmt: 'pct', logic: 'Share tagged Positive.' },
    ...(FIXES ? [
      { id: 'VD01', key: 'VD01', label: 'Top driver #1 (% of orders)', fmt: 'pct', logic: 'Top ticket volume driver (by disposition, excl. Miscellaneous/Others and PCS) as % of D2C orders. Label shows the disposition name.' },
      { key: 'VD02', label: 'Top driver #2 (% of orders)', fmt: 'pct', logic: 'Second top driver as % of D2C orders.' },
      { key: 'VD03', label: 'Top driver #3 (% of orders)', fmt: 'pct', logic: 'Third top driver as % of D2C orders.' },
      { key: 'VD04', label: 'Top driver #4 (% of orders)', fmt: 'pct', logic: 'Fourth top driver as % of D2C orders.' },
      { key: 'VD05', label: 'Top driver #5 (% of orders)', fmt: 'pct', logic: 'Fifth top driver as % of D2C orders.' },
      { key: 'VD06', label: 'Top driver #6 (% of orders)', fmt: 'pct', logic: 'Sixth top driver as % of D2C orders.' },
      { key: 'VD07', label: 'Top driver #7 (% of orders)', fmt: 'pct', logic: 'Seventh top driver as % of D2C orders.' },
      { key: 'VD08', label: 'Top driver #8 (% of orders)', fmt: 'pct', logic: 'Eighth top driver as % of D2C orders.' },
      { key: 'VD09', label: 'Top driver #9 (% of orders)', fmt: 'pct', logic: 'Ninth top driver as % of D2C orders.' },
      { key: 'VD10', label: 'Top driver #10 (% of orders)', fmt: 'pct', logic: 'Tenth top driver as % of D2C orders.' },
    ] : []),
  ] },
]

// ---- Notes (column K) ----
const ROW_NOTES = {
  OP04: 'Proxy: no AWB within 72 h counts as out of stock, whatever the reason',
  'OP04.2': 'Proxy: no AWB within 72 h counts as out of stock, whatever the reason',
  OP07: 'Only orders already shipped; recent weeks look faster until they mature',
  OP08: 'Only orders fully delivered; recent weeks look faster until they mature',
  OP09: 'Only orders fully delivered; recent weeks look faster until they mature',
  LG06: 'EDD is overwritten by couriers; correct as of the cut-off only, cannot be re-run later',
  LG07: 'EDD is overwritten by couriers; correct as of the cut-off only, cannot be re-run later',
  EF04: 'Definition not verified against the 27-Oct report (about 10% higher)',
}
const FIX_NOTES = {
  OP07: 'Shown in hours (4-Nov: all under ~2 days)', OP08: 'Changed 30-Oct: shown in days', OP09: 'New 30-Oct',
  CN01: 'Changed 30-Oct: pre/post-shipment split removed',
  CN05: 'Changed 30-Oct: timing buckets as % of total cancelled (were % of orders / counts)',
  'LG00.1': 'Changed 30-Oct: share instead of count', 'LG00.2': 'Changed 30-Oct: share instead of count',
  LG03: 'Shown in hours (4-Nov: all under ~1 day)', LG04: 'Changed 30-Oct: shown in days',
  LG05L: 'Changed 30-Oct: frozen 14-day RTO row removed; this live row is LG05 now; still maturing for recent weeks',
  RT01: 'Changed 30-Oct: live (same base as LG05), shown for every week; still maturing for recent weeks',
  RT02: 'Changed 30-Oct: live (same base as LG05), shown for every week; still maturing for recent weeks',
  LG08: 'Corrected 30-Oct: shipments with a failed-delivery reason no longer count as first-attempt success',
  LG09: 'Changed 30-Oct: ÷ all attempted AWBs (was ÷ re-attempted AWBs already delivered or RTO)',
  RE01: 'Changed 30-Oct: order-to-order map as on the Return Analysis page (was: requests raised in the week)',
  RE02: 'Changed 30-Oct: Return Analysis page formula, by order date (was requests ÷ AWBs delivered); 15-day cohort row removed',
  EX01: 'Changed 30-Oct: order-to-order map as on the Return Analysis page (was: requests raised in the week)',
  EX02: 'Changed 30-Oct: Return Analysis page formula, by order date (was requests ÷ AWBs delivered)',
  RV01: 'Changed 30-Oct: D2C orders only, one request per order and type (repeats removed)',
  'RV01.3': 'Changed 30-Oct: excludes requests that were picked up before being cancelled',
  RV02: 'Changed 30-Oct: picked up ÷ all requests, shown live (was: requests at least 5 days old)',
  RV03: 'Changed 30-Oct: shown in days', RV05: 'Changed 30-Oct: shown in days', EF04: 'Shown in days',
  EF03: 'Corrected 30-Oct: shown only once the whole week is mature',
  'CS05.c0': 'Changed 4-Nov: first agent reply in business hours, by channel (dashboard method); auto-replies not counted',
  CS08: 'Corrected 30-Oct: test call line (TESTDID) excluded',
  CS12: 'Corrected 30-Oct: tickets still open after 5 days now count as beyond 5 days',
  OP02: 'New 4-Nov', 'OP02.1': 'New 4-Nov',
  OP03S: 'Changed 4-Nov: split % of multi-item orders (was AWBs ÷ all orders)',
  LG12: 'New 4-Nov; still maturing for recent weeks', RT03: 'New 4-Nov; EDD is overwritten by couriers, so this cannot be re-run later',
  'RE02.4': 'New 4-Nov', 'EX02.4': 'New 4-Nov',
  RE04: 'New 4-Nov; still maturing for recent weeks', RE05: 'New 4-Nov; still maturing for recent weeks',
  CS04: 'Changed 4-Nov: customer messages only (was both directions), ÷ all customer tickets',
  CS01: 'Changed 4-Nov: customer tickets only (parent + standalone); child tickets and non-customer tickets left out (list in column N); all ticket rows follow',
  'CS01.2': 'Changed 4-Nov: no longer part of CS01',
  'CS01.4': 'New 4-Nov', 'CS01.5': 'New 4-Nov', 'CS01.6': 'New 4-Nov', 'CS01.7': 'New 4-Nov', 'CS01.8': 'New 4-Nov',
  CS02: 'Changed 4-Nov: Frido agents / mailboxes no longer counted as customers',
  'CS04.1': 'New 4-Nov', 'CS04.2': 'New 4-Nov', 'CS04.3': 'New 4-Nov',
  CS09: 'Shown in minutes (4-Nov)',
  CS11: 'Changed 4-Nov: created → closed (was → resolved)', 'CS11.2': 'Changed 4-Nov: created → closed', 'CS11.t0': 'New 4-Nov: child TTR by team',
  CS12: 'Changed 4-Nov: judged on closed time', 'CS12.1': 'Changed 4-Nov: not closed (was not resolved)',
  'CS16.1': 'Changed 4-Nov: closed (was resolved)', 'CS16.3': 'Changed 4-Nov: created → closed',
  CS17: 'Changed 4-Nov: tickets closed (was resolved), customer tickets only',
}
const addNote = (key, n) => {
  const v = values[key]
  if (!v) return
  const w1 = (v.w1 ||= {})
  w1.note = w1.note ? `${w1.note}; ${n}` : n
}
Object.entries(ROW_NOTES).forEach(([k, n]) => addNote(k, n))
if (FIXES) Object.entries(FIX_NOTES).forEach(([k, n]) => addNote(k, n))

// ---- Checks: internal consistency, run on every period ----
const checks = []
const near = (a, b) => a != null && b != null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
const LBL = { wk4: '4-wk', w3: 'W-3', w2: 'W-2', w1: 'W-1', w0: 'W0' }
// [label, total key (or the number 1), parts]
const SUMS = [['OP01', 'OP01', ['OP01.1', 'OP01.2']], ['CS01', 'CS01', FIXES ? ['CS01.1', 'CS01.3'] : ['CS01.1', 'CS01.2', 'CS01.3']], ['CS16', 'CS16', ['CS16.1', 'CS16.2']],
  ['RV01', 'RV01', ['RV01.1', 'RV01.2']], ['CN03', 1, ['CN05', 'CN05.1', 'CN05.2', 'CN05.3']], ['OP02', 'OP01', ['OP02', 'OP02.1']]]
if (FIXES) SUMS.push(['LG00', 1, ['LG00.1', 'LG00.2']], ['LG05', 'LG05L', ['RT01', 'RT02']])
else SUMS.push(['CN01', 'CN01', ['CN01.1', 'CN01.2']], ['LG00', 'LG00', ['LG00.1', 'LG00.2']])
// CIR / Exchange: the COD and Prepaid numerators and denominators add up to the total row's.
const PARTS = FIXES ? [['RE02', ['RE02.1', 'RE02.2']], ['EX02', ['EX02.1', 'EX02.2']], ['RE05.1', ['RE05.3', 'RE05.4']]] : []
for (const pk of Object.keys(P)) {
  const r = results[pk]
  for (const [label, tot, parts] of SUMS) {
    const total = tot === 1 ? 1 : r[tot]?.value
    if (total == null || parts.some(k => r[k]?.value == null)) continue
    const s = parts.reduce((a, k) => a + r[k].value, 0)
    // Internal keys -> the IDs shown in the sheet (CN05 is displayed as CN03).
    const shown = parts.join(' + ').replace(/CN05(\.\d)?/g, (_, s) => s ? `CN03${s}` : 'CN03')
    const what = tot === 1 ? `shares add up to 100%: ${shown}` : `total equals the sum of its parts: ${shown}`
    checks.push([label, LBL[pk], what, total, s, near(total, s) ? '✓' : '✗'])
  }
  for (const [tot, parts] of PARTS) {
    if (!r[tot]?.den || parts.some(k => r[k]?.den == null)) continue
    for (const f of ['num', 'den']) {
      const s = parts.reduce((a, k) => a + r[k][f], 0)
      checks.push([tot, LBL[pk], `${f === 'num' ? 'numerator' : 'denominator'} equals the sum of COD + Prepaid: ${parts.join(' + ')}`, r[tot][f], s, near(r[tot][f], s) ? '✓' : '✗'])
    }
  }
  for (const [key, m] of Object.entries(r)) {
    if (m.kind !== 'rate' && m.kind !== 'ratio') continue
    if (m.value == null || !m.den) continue
    checks.push([key, LBL[pk], 'value = numerator ÷ denominator', m.value, m.num / m.den, near(m.value, m.num / m.den) ? '✓' : '✗'])
  }
}
const bad = checks.filter(c => c[5] !== '✓')
console.log(`Checks: ${checks.length - bad.length} of ${checks.length} pass`)
bad.forEach(c => console.log('  FAIL', c.join(' | ')))
// The sheet lists the total-vs-parts checks and any failure; the many
// value = num ÷ den identities are only counted.
const isRatio = c => c[2] === 'value = numerator ÷ denominator'
const ratioChecks = checks.filter(isRatio)
const shownChecks = checks.filter(c => !isRatio(c) || c[5] !== '✓')

// ---- Sentiment data (from BQ sharepoint_to_gcp sentiment table) ----
try {
  const { BigQuery } = await import('@google-cloud/bigquery')
  const bqSm = new BigQuery({ projectId: 'frido-429506' })
  const smSql = `
    WITH weekly AS (
      SELECT
        DATE_TRUNC(Date, WEEK(MONDAY)) AS week_start,
        COUNTIF(LOWER(Sentiment) = 'negative') AS neg,
        COUNTIF(LOWER(Sentiment) = 'neutral')  AS neu,
        COUNTIF(LOWER(Sentiment) = 'positive') AS pos,
        COUNT(*) AS total
      FROM \`frido-429506.sharepoint_to_gcp.Sharepoint_To_GCP__Lingesh_Sentiment_Analysis_Report__Sentiment_Analysis_Reports\`
      WHERE Sentiment IS NOT NULL
        AND LOWER(Sentiment) IN ('negative','neutral','positive')
      GROUP BY 1
    )
    SELECT week_start, ROUND(neg/total,4) AS neg_pct, ROUND(neu/total,4) AS neu_pct, ROUND(pos/total,4) AS pos_pct
    FROM weekly ORDER BY week_start DESC LIMIT 6`
  const [smRows] = await bqSm.query({ query: smSql })
  // Map BQ week_start dates to WBR period keys (match on period start date)
  const smByWeek = {}
  for (const r of smRows) {
    const ws = (r.week_start?.value || String(r.week_start)).slice(0, 10)
    smByWeek[ws] = { neg: r.neg_pct, neu: r.neu_pct, pos: r.pos_pct }
  }
  for (const [pk, p] of Object.entries(P)) {
    const s = smByWeek[p.start]
    if (!s) continue
    ;(values['SM01'] ||= {})[pk] = { value: s.neg }
    ;(values['SM02'] ||= {})[pk] = { value: s.neu }
    ;(values['SM03'] ||= {})[pk] = { value: s.pos }
  }
  console.log('Sentiment data loaded from BQ:', Object.keys(smByWeek).join(', '))
} catch (e) {
  console.warn('Sentiment BQ query failed, falling back to SENTIMENT_DATA env var:', e.message)
  const sentimentRaw = process.env.SENTIMENT_DATA
  if (sentimentRaw) {
    try {
      const sm = JSON.parse(sentimentRaw)
      for (const [pk, s] of Object.entries(sm)) {
        if (!s) continue
        ;(values['SM01'] ||= {})[pk] = s.neg != null ? { value: s.neg } : {}
        ;(values['SM02'] ||= {})[pk] = s.neu != null ? { value: s.neu } : {}
        ;(values['SM03'] ||= {})[pk] = s.pos != null ? { value: s.pos } : {}
      }
    } catch (e2) { console.warn('SENTIMENT_DATA parse error:', e2.message) }
  }
}

// Inject dynamic disposition names as VD row labels (W-1 name used; fallback to 4-wk).
if (FIXES) {
  const vdSection = LAYOUT.flatMap(s => s.rows).filter(r => /^VD\d+$/.test(r.key))
  for (const row of vdSection) {
    const v = values[row.key]
    if (!v) continue
    const name = (v.w1 || v.wk4 || Object.values(v)[0] || {}).label
    if (name) row.label = name
  }
}

// Rows that only exist with --fixes are shown as "—" without it.
const missing = LAYOUT.flatMap(s => s.rows).filter(r => !values[r.key]).map(r => r.key)
if (missing.length) console.log('No data (shown as —):', missing.join(', '))
missing.forEach(k => { values[k] = {} })

const w1 = P.w1
const data = {
  title: `Weekly Business Review – Ops, Logistics & CX · W-1 (${range(w1)})`,
  subtitle: `Cut-off ${cutoff.slice(0, 16)} IST · D2C only: Frido Shopify orders, India (excl. test, ₹0, POS and exchange-replacement orders); support covers all channels · weeks Mon–Sun IST · 4-wk avg: counts = average week, rates/times = 4 weeks pooled${FIXES ? ' · column M explains each calculation; changes are listed in WBR_UPDATE_NOTES.md' : ''}`,
  verificationLine: `Generated by scripts/wbr/build.mjs straight from BigQuery (no hand-copied numbers)${FIXES ? '; definitions as in column M, changes marked in the Note column' : ', using definitions that reproduce the 27-Oct report'}. Consistency checks: ${checks.length - bad.length} of ${checks.length} pass (${ratioChecks.length} rate = numerator ÷ denominator checks, plus the checks listed below).`,
  verificationTitle: 'Verification – consistency checks on the numbers in this report',
  verificationColumns: ['Metric', 'Period', 'Check', 'Report value', 'Recomputed', 'Match'],
  periods: P,
  layout: LAYOUT,
  values,
  checks: shownChecks,
}
mkdirSync(join(ROOT, 'wbr_data'), { recursive: true })
const stamp = cutoff.slice(0, 10)
const dataFile = join(ROOT, 'wbr_data', `wbr_${w1.start}_to_${w1.end}_asof_${stamp}.json`)
writeFileSync(dataFile, JSON.stringify(data, null, 1))
console.log('Data:', dataFile)

const out = arg('--out') || join(ROOT, `WBR_${w1.start}_to_${w1.end}_asof_${stamp}.xlsx`)
execFileSync('node', [join(HERE, 'write_workbook.mjs'), TEMPLATE, dataFile, out], { stdio: 'inherit' })
