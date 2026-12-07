// WBR section: Operations & Cancellations (OP01–OP08, CN01–CN04), reverse-engineered from the
// teammate's WBR_2026-10-19_to_2026-10-25 workbook. Cohort = Frido (MyFrido) Shopify orders by
// order-created time (IST), India only, excluding test, ₹0, POS and exchange-replacement orders.
//
// Sources
//   Orders : Frido_BigQuery.Frido_Shopify_orders (raw Daton feed, deduped to the latest batch row
//            per order id; with p.asOf only batches loaded at/before asOf are used).
//            Exclusions: test=true, total_price<=0, source_name 'Retail Store' (POS), source_name
//            '3366107' (the _EX exchange-replacement orders), shipping country != 'IN'.
//   Payment: production.fact_shopify_myfrido_mobility_all_orders.payment_type, COD = 'COD' or 'PPCOD'.
//            PPCOD (part-paid COD) is also flagged on its own for CN02.3.
//            NOT an exact reproduction (teammate's COD rule not found; this is within ~0.25% on
//            closed weeks, cancellation-% by payment within ~1–2%).
//   AWBs   : production.Clickpost_Shipment_Tracking_Report, shipment_type='Forward',
//            channel_name='SHOPIFY', joined on order_id = Shopify order name.
//            created_at is naive UTC -> TIMESTAMP(created_at); delivery_date is naive IST.
//            "Live" AWB = clickpost_unified_status != 'Cancelled'.
//
// p = { start, end (inclusive, IST dates), cutoff: 'YYYY-MM-DD HH:MM:SS' IST,
//       asOf?: 'YYYY-MM-DD HH:MM:SS' IST  -> read the data as it stood then (Shopify batch filter +
//              BigQuery time travel on the two production tables; only works within 7 days),
//       filterEvents?: boolean (default true) -> drop cancellations / AWBs / deliveries after cutoff.
//              The teammate did NOT do this (events up to their data snapshot were counted), so
//              check_ops.mjs passes asOf + filterEvents:false to reproduce the workbook. }
import { q, percentile, average } from './_q.mjs'

const H = 3600000

export async function compute(p) {
  const filterEvents = p.filterEvents !== false
  const tt = p.asOf ? `FOR SYSTEM_TIME AS OF TIMESTAMP(@asOf, 'Asia/Kolkata')` : ''
  const batchFilter = p.asOf ? `AND TIMESTAMP_MILLIS(CAST(_daton_batch_runtime AS INT64)) <= TIMESTAMP(@asOf, 'Asia/Kolkata')` : ''
  const ev = (col) => filterEvents ? `IF(${col} <= cut, ${col}, NULL)` : col
  const sql = `
DECLARE cut TIMESTAMP DEFAULT TIMESTAMP(@cutoff, 'Asia/Kolkata');
WITH raw AS (
  SELECT id, name, created_at, cancelled_at, test, SAFE_CAST(total_price AS FLOAT64) tp, source_name,
    JSON_VALUE(TO_JSON_STRING(shipping_address), '$[0].country_code') cc,
    -- units: physical items only – ₹0 lines ("FREE GIFT COUPON" vouchers), gift cards and non-shipping lines left out
    (SELECT SUM(IFNULL(li.quantity, 0)) FROM UNNEST(line_items) li
     WHERE NOT IFNULL(li.gift_card, FALSE) AND IFNULL(li.requires_shipping, TRUE) AND SAFE_CAST(li.price AS FLOAT64) > 0) units,
    ROW_NUMBER() OVER (PARTITION BY id ORDER BY _daton_batch_runtime DESC, updated_at DESC) rn
  FROM \`frido-429506.Frido_BigQuery.Frido_Shopify_orders\`
  WHERE DATE(created_at, 'Asia/Kolkata') BETWEEN @start AND @end ${batchFilter}
),
o AS (
  SELECT name, created_at, ${ev('cancelled_at')} AS cancelled_at, units FROM raw
  WHERE rn = 1 AND created_at < cut AND NOT IFNULL(test, FALSE) AND tp > 0
    AND IFNULL(source_name, '') NOT IN ('Retail Store', '3366107') AND cc = 'IN'
),
pay AS (
  SELECT order_name, LOGICAL_OR(payment_type IN ('COD', 'PPCOD')) AS cod, LOGICAL_OR(payment_type = 'PPCOD') AS ppcod
  FROM \`frido-429506.production.fact_shopify_myfrido_mobility_all_orders\`  -- latest (time travel here is worse: the 18:30 snapshot misses W0 orders)
  WHERE order_date_ist BETWEEN DATE_SUB(@start, INTERVAL 1 DAY) AND DATE_ADD(@end, INTERVAL 1 DAY)
  GROUP BY 1
),
awb AS (
  SELECT order_id, TIMESTAMP(created_at) AS c, clickpost_unified_status != 'Cancelled' AS live,
    ${ev("TIMESTAMP(delivery_date, 'Asia/Kolkata')")} AS d,
    ${ev("TIMESTAMP(pickup_date, 'Asia/Kolkata')")} AS pk,
    -- when this AWB failed: RTO marked, or (status Lost, no event time) its creation
    IF(IFNULL(clickpost_unified_status, '') = 'Lost', TIMESTAMP(created_at), ${ev("TIMESTAMP(rto_mark_date, 'Asia/Kolkata')")}) AS failed
  FROM \`frido-429506.production.Clickpost_Shipment_Tracking_Report\` ${tt}
  WHERE shipment_type = 'Forward' AND channel_name = 'SHOPIFY' AND order_id NOT LIKE '%EX%'
    AND SAFE_CAST(LEFT(created_at, 10) AS DATE) >= DATE_SUB(@start, INTERVAL 1 DAY)
    ${filterEvents ? 'AND TIMESTAMP(created_at) <= cut' : ''}
),
-- Reshipment: an AWB created after an earlier AWB of the same order had failed (RTO / Lost).
awb2 AS (
  SELECT *, IFNULL(MIN(failed) OVER (PARTITION BY order_id ORDER BY c ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) <= c, FALSE) AS reship
  FROM awb
),
a AS (
  SELECT order_id, COUNT(*) n, COUNTIF(live AND NOT reship) n_ship, MIN(c) first_c, COUNTIF(live) n_live, MAX(IF(live, c, NULL)) last_live_c,
    LOGICAL_AND(IF(live, d IS NOT NULL, TRUE)) live_all_deliv, MAX(IF(live, d, NULL)) last_live_d,
    MIN(IF(live, pk, NULL)) first_live_pk
  FROM awb2 GROUP BY 1
)
SELECT UNIX_MILLIS(o.created_at) c, UNIX_MILLIS(o.cancelled_at) x, IFNULL(o.units, 0) units, IFNULL(pay.cod, FALSE) cod,
  IFNULL(pay.ppcod, FALSE) ppcod, pay.order_name IS NULL nopay,
  IFNULL(a.n, 0) n, IFNULL(a.n_ship, 0) ns, UNIX_MILLIS(a.first_c) fc, IFNULL(a.n_live, 0) nl, UNIX_MILLIS(a.last_live_c) llc,
  IFNULL(a.live_all_deliv, FALSE) lad, UNIX_MILLIS(a.last_live_d) lld, UNIX_MILLIS(a.first_live_pk) flp
FROM o LEFT JOIN pay ON pay.order_name = o.name LEFT JOIN a ON a.order_id = o.name`
  const params = { start: p.start, end: p.end, cutoff: p.cutoff }
  if (p.asOf) params.asOf = p.asOf
  const rows = (await q(sql, params)).map(r => {
    const o = {}
    for (const k of Object.keys(r)) o[k] = r[k] == null ? null : (typeof r[k] === 'boolean' ? r[k] : Number(r[k]))
    return o
  })
  const cut = Date.parse(p.cutoff.replace(' ', 'T') + '+05:30')

  const out = {}
  const count = v => ({ kind: 'count', value: v, num: null, den: null, matureShare: null })
  const rate = (num, den, matureShare = null, kind = 'rate') => ({ kind, value: den ? num / den : null, num, den, matureShare })
  const dist = (key, arr) => {
    arr.sort((x, y) => x - y)
    const s = arr.reduce((a, b) => a + b, 0)
    out[key] = { kind: 'avg', value: average(arr), num: s, den: arr.length, matureShare: null }
    out[key + '.1'] = { kind: 'median', value: percentile(arr, 0.5), num: null, den: arr.length, matureShare: null }
    out[key + '.p90'] = { kind: 'p90', value: percentile(arr, 0.9), num: null, den: arr.length, matureShare: null }
  }

  const N = rows.length
  const cod = rows.filter(o => o.cod).length
  out.OP01 = count(N)
  out['OP01.1'] = count(cod)
  out['OP01.2'] = count(N - cod)
  out['OP01.3'] = rate(cod, N)
  // The payment table loads less often than the order feed: orders it does not have yet count as prepaid.
  const nopay = rows.filter(o => o.nopay).length
  if (nopay > 0.005 * N) {
    const note = `${nopay.toLocaleString('en-IN')} orders of the week starting ${p.start.slice(8)}/${p.start.slice(5, 7)} are not in the payment table yet and count as prepaid; COD splits are understated`
    for (const k of ['OP01.1', 'OP01.2', 'OP01.3']) out[k].note = note
  }

  // OP03 – all forward SHOPIFY AWBs (incl. later-cancelled ones) per order
  out.OP03 = rate(rows.reduce((s, o) => s + o.n, 0), N, null, 'ratio')
  // OP02 – orders by item count (units ordered, gift cards left out); OP03S – split shipments among
  // multi-item orders: shipped in 2+ live AWBs ÷ multi-item orders with at least one live AWB.
  // Reshipments (an AWB created after an earlier AWB of the order went RTO / Lost) are not a split.
  const multi = rows.filter(o => o.units > 1)
  out.OP02 = count(rows.filter(o => o.units <= 1).length)
  out['OP02.1'] = count(multi.length)
  out['OP02.2'] = rate(multi.length, N)
  const shipped = multi.filter(o => o.ns > 0)
  out.OP03S = rate(shipped.filter(o => o.ns > 1).length, shipped.length, multi.length ? shipped.length / multi.length : null)

  // "Cancelled before it had an AWB, within h hours of ordering" -> dropped from the denominators
  const cancelledNoAwb = (o, h) => o.x != null && o.x - o.c <= h * H && !(o.fc != null && o.fc < o.x)
  const mature = (o, h) => o.c + h * H <= cut
  const share = (h, excl) => {
    const all = rows.filter(o => !excl(o)).length
    const m = rows.filter(o => mature(o, h) && !excl(o)).length
    return all ? m / all : null
  }

  // OP04 / OP04.1 / OP04.2 – 72 h window
  {
    const excl = o => cancelledNoAwb(o, 72)
    const den = rows.filter(o => mature(o, 72) && !excl(o))
    const full = den.filter(o => o.nl > 0 && o.llc - o.c <= 72 * H).length          // every live AWB within 72 h
    const partial = den.filter(o => o.fc != null && o.fc - o.c <= 72 * H).length     // first AWB within 72 h
    const ms = share(72, excl)
    out.OP04 = rate(full, den.length, ms)
    out['OP04.1'] = rate(partial, den.length, ms)
    out['OP04.2'] = { ...count(den.length - partial), matureShare: ms }
  }
  // OP05 – first AWB within 24 h
  {
    const excl = o => cancelledNoAwb(o, 24)
    const den = rows.filter(o => mature(o, 24) && !excl(o))
    out.OP05 = rate(den.filter(o => o.fc != null && o.fc - o.c <= 24 * H).length, den.length, share(24, excl))
  }
  // OP06 – every live AWB delivered within 120 h
  {
    const excl = o => cancelledNoAwb(o, Infinity) || (o.n > 0 && o.nl === 0)
    const den = rows.filter(o => mature(o, 120) && !excl(o))
    out.OP06 = rate(den.filter(o => o.nl > 0 && o.lad && o.lld - o.c <= 120 * H).length, den.length, share(120, excl))
  }
  // OP07 – order -> first AWB (hours); OP08 – order -> last live AWB delivered, all live AWBs delivered
  dist('OP07', rows.filter(o => o.fc != null).map(o => (o.fc - o.c) / H))
  dist('OP08', rows.filter(o => o.nl > 0 && o.lad).map(o => (o.lld - o.c) / H))
  // OP09 – in transit: first pickup of a live AWB -> last live AWB delivered, same orders as OP08
  dist('OP09', rows.filter(o => o.nl > 0 && o.lad && o.flp != null && o.lld >= o.flp).map(o => (o.lld - o.flp) / H))

  // Cancellations (Shopify cancelled_at)
  const canc = rows.filter(o => o.x != null)
  const mins = o => (o.x - o.c) / 60000
  const pre = canc.filter(o => o.nl === 0).length
  out.CN01 = count(canc.length)
  out['CN01.1'] = count(pre)
  out['CN01.2'] = count(canc.length - pre)
  out.CN02 = rate(canc.length, N)
  out['CN02.1'] = rate(canc.filter(o => o.cod).length, cod)
  out['CN02.2'] = rate(canc.filter(o => !o.cod).length, N - cod)
  out['CN02.3'] = rate(canc.filter(o => o.ppcod).length, rows.filter(o => o.ppcod).length)
  const c15 = canc.filter(o => mins(o) <= 15).length
  const c72p = canc.filter(o => mins(o) > 4320).length
  out.CN03 = rate(c15, N)
  out['CN03.1'] = count(canc.filter(o => mins(o) > 15 && mins(o) <= 1440).length)
  out['CN03.2'] = count(canc.filter(o => mins(o) > 1440 && mins(o) <= 4320).length)
  out.CN04 = rate(c72p, N)
  out['CN04.1'] = count(c15)
  out['CN04.2'] = count(c72p)
  // CN05 – when cancelled, as a share of all cancellations (the four buckets sum to 100%)
  const nc = canc.length
  out.CN05 = rate(c15, nc)
  out['CN05.1'] = rate(out['CN03.1'].value, nc)
  out['CN05.2'] = rate(out['CN03.2'].value, nc)
  out['CN05.3'] = rate(c72p, nc)
  return out
}
