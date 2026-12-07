// WBR section: Returns, exchanges & refunds. Rows RE01–RE03, EX01–EX03, RV01–RV05, RF01, EF01–EF04.
//
// compute(p, opts)
//   p    = { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' (inclusive, IST), cutoff: 'YYYY-MM-DD HH:MM:SS' (IST) }
//   opts = { fixes: false } -> reproduces the teammate's WBR (2026-10-27 file) definitions
//          { fixes: true }  -> same, plus the corrections listed under FIXES below
//   returns { [key]: { kind, value, num, den, matureShare } } (counts are raw totals; the caller
//   divides by the number of weeks for the 4-wk column)
//
// Sources
//   production.stg_clickpost_returns_exchange (S): one row per return/exchange request (reverse AWB).
//     created_at = request time, naive IST, minute precision ('YYYY-MM-DD HH:MM').
//     forward_order_delivered_date carries '+00:00' but is really IST (it precedes created_at by
//       hours; read as UTC it would fall after the request) -> parsed as naive IST.
//     refund_processed_on carries '+00:00' and really is UTC -> TIMESTAMP(x), converted to IST.
//   production.Clickpost_Shipment_Tracking_Report (CP), shipment_type 'Reverse' joined on awb:
//     pickup_date / delivery_date / latest_timestamp naive IST; clickpost_unified_status.
//     (CP created_at is UTC and is NOT used for reverse cohorts – S.created_at is.)
//   CP shipment_type 'Forward', channel_name 'SHOPIFY': created_at UTC -> IST; delivery_date and
//     rto_mark_date naive IST. order_id LIKE '%_EX%' = exchange-replacement shipment.
//
// Cut-off emulation: requests, pickups, deliveries, refunds, RTO marks after the cut-off are ignored.
// 'Cancelled' status has no event time; a reverse AWB counts as cancelled when its status is
// Cancelled and latest_timestamp <= cut-off (cancellations whose record was touched after the cut-off
// are missed -> RV01.3 / RV02 / RV04 denominators drift by a few %).
//
// Definitions (reproduce mode). "Request cohort" = S rows created in [start, end] and <= cut-off.
//   RE01 / EX01  request cohort count, Return_Type 'Return' / 'Exchange'. RV01 = RE01 + EX01 (.1/.2)
//   RV01.3       request cohort with CP status Cancelled (latest_timestamp <= cut-off)
//   RE02 / EX02  RE01 / EX01 over forward SHOPIFY non-_EX AWBs delivered in the period (<= cut-off)
//   RE02.1       forward SHOPIFY non-_EX AWBs delivered in the period and >= 15 days before the cut-off;
//                num = AWBs whose order has a Return request created within [delivery, delivery+15d].
//                Shown on the mature part as soon as any of it is 15 days old (null if none).
//   RE03 / EX03  days from forward delivery (S.forward_order_delivered_date) to request, request
//                cohort, negatives dropped: avg, median, p90
//   nc           request cohort minus cancelled (above)
//   RV02         picked up (CP pickup_date <= cut-off) / nc created >= 5 days before the cut-off
//   RV03         request -> pickup hours, nc picked up by the cut-off: avg, median, p90
//   RV04         picked up within 48h of request / nc created >= 2 days before the cut-off
//   RV05         pickup -> CP delivery_date (warehouse) hours, nc delivered by the cut-off
//   RF01         Return requests with CP pickup in the period and >= 1 day before the cut-off;
//                num = refund_processed_on (UTC) <= pickup + 24h and <= cut-off.
//                .1 order_type PREPAID, .2 order_type COD (refund to bank / UPI / payout link)
//   EF01         forward SHOPIFY _EX AWBs created (IST) in the period, <= cut-off
//   EF02         delivered by the cut-off / non-Cancelled EF01 AWBs created >= 5 days before the cut-off
//   EF03         RTO (rto_mark_date <= cut-off, not delivered by then) / non-Cancelled EF01 AWBs
//                created >= 14 days before the cut-off (shown as soon as any part is mature)
//   EF04         NOT REPRODUCED (see report): best candidate = hours from the latest Exchange request
//                of the base order created at or before the _EX AWB's creation, to the _EX AWB's
//                delivery; non-Cancelled EF01 AWBs delivered by the cut-off. Runs ~8–12% above target.
// Median / p90 = PERCENTILE_DISC (smallest value with cumulative share >= p), which reproduces the
// teammate's medians exactly (the floor(p*n) rule in _q.mjs gives the upper middle for even n).
// matureShare = mature den / eligible population (null when the row is always final).
//
// FIXES (opts.fixes = true; opts.orders = { all, cod, prepaid } orders placed in the period and
// opts.shipments = forward AWBs created in the period, from the Operations / Logistics sections):
//   F2 EF03 value = null unless the whole period has passed its window (matureShare = 1);
//      the teammate showed EF03 W-2 off 401 of 3,213.
//   F3 Order-to-order map as on the dashboard's D2C Return Analysis page (replaces the delivered-AWB
//      flow ratio and the RE02.1 cohort): order lines of the period's orders in
//      fact_all_platform_sales_report by their final Order_Status. RE01 / EX01 = orders with a CIR /
//      Exchange line; RE02 / EX02 = CIR / Exchange revenue ÷ revenue of all lines (incl. GST),
//      .1 COD (incl. PPCOD), .2 Prepaid, .3 on quantity, .4 ÷ delivered revenue (lines with status
//      Delivered, CIR or Exchange). matureShare = revenue of orders >= 14 days old.
//      The RVP rows stay by request date: requests raised in the period on D2C orders, one per order
//      and type (the latest); RE03 / EX03 use the same requests; RV01.3 = cancelled and never picked up.
//      RE04 / RE05: CIR funnel on the RE01 orders – picked up and refunded by the cut-off (refund from
//      Clickpost refund_processed_on or a Shopify refund, with or without pickup).
//   F4 RV02 = picked up by the cut-off ÷ every request of the period (cancelled included), shown live.
import { q } from './_q.mjs'

const S = '`frido-429506.production.stg_clickpost_returns_exchange`'
const CP = '`frido-429506.production.Clickpost_Shipment_Tracking_Report`'
const H = 3600e3, D = 86400e3

// Naive 'YYYY-MM-DD[ T]HH:MM[:SS[.fff]]' -> ms on the IST wall clock (treated as UTC internally).
function ist(s) {
  if (s == null) return null
  if (typeof s === 'object' && 'value' in s) s = s.value
  s = String(s).trim()
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!m) return null
  return Date.parse(`${m[1]}T${m[2] || '00'}:${m[3] || '00'}:${m[4] || '00'}Z`)
}
// String that is really UTC -> ms on the IST wall clock.
const utcToIst = s => { const v = ist(s); return v == null ? null : v + 5.5 * H }

function pdisc(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
}
const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null

const count = n => ({ kind: 'count', value: n, num: n, den: null, matureShare: null })
function rate(num, den, matureShare = null, show = den > 0) {
  return { kind: 'rate', value: show && den > 0 ? num / den : null, num, den, matureShare }
}
function dist(out, key, vals) {
  const s = vals.slice().sort((a, b) => a - b)
  const sum = s.reduce((a, v) => a + v, 0)
  out[key] = { kind: 'avg', value: avg(s), num: s.length ? sum : null, den: s.length, matureShare: null }
  out[key + '.1'] = { kind: 'median', value: pdisc(s, 0.5), num: null, den: s.length, matureShare: null }
  out[key + '.p90'] = { kind: 'p90', value: pdisc(s, 0.9), num: null, den: s.length, matureShare: null }
}

const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s)
const isTs = s => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10)

export async function compute(p, opts = {}) {
  const fixes = !!opts.fixes
  if (!isDate(p.start) || !isDate(p.end) || !isTs(p.cutoff)) throw new Error('bad period ' + JSON.stringify(p))
  const CUT = ist(p.cutoff)
  const lo = ist(p.start), hi = Math.min(ist(p.end) + D, CUT + 1) // [lo, hi)
  const inP = ms => ms != null && ms >= lo && ms < hi
  const pullFrom = addDays(p.start, -60) // returns picked up in the period were requested before it
  const params = { pullFrom, start: p.start, end: p.end, endX: addDays(p.end, 1), cutoff: p.cutoff }

  const [reqRows, fwdRows, exRows] = await Promise.all([
    // Requests (+ their reverse AWB from CP)
    q(`
      WITH s AS (
        SELECT awb, Return_Type rt, created_at, forward_order_id fo, forward_awb fa, order_type,
               forward_order_delivered_date fodd, refund_processed_on rpo,
               COALESCE(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M', created_at), SAFE_CAST(created_at AS DATETIME)) c
        FROM ${S}),
      cp AS (
        SELECT awb, clickpost_unified_status cst, pickup_date cpick, delivery_date cdel, latest_timestamp clt
        FROM ${CP} WHERE shipment_type = 'Reverse'
        QUALIFY ROW_NUMBER() OVER (PARTITION BY awb ORDER BY data_date DESC) = 1),
      -- D2C order base, same rules as the Operations section (ops.mjs), for the order-to-order map
      ob AS (
        SELECT name FROM (
          SELECT name, test, SAFE_CAST(total_price AS FLOAT64) tp, source_name,
            JSON_VALUE(TO_JSON_STRING(shipping_address), '$[0].country_code') cc,
            ROW_NUMBER() OVER (PARTITION BY id ORDER BY _daton_batch_runtime DESC, updated_at DESC) rn
          FROM \`frido-429506.Frido_BigQuery.Frido_Shopify_orders\`
          WHERE DATE(created_at, 'Asia/Kolkata') >= DATE_SUB(DATE(@pullFrom), INTERVAL 365 DAY))
        WHERE rn = 1 AND NOT IFNULL(test, FALSE) AND tp > 0
          AND IFNULL(source_name, '') NOT IN ('Retail Store', '3366107') AND cc = 'IN'
        GROUP BY 1),
      pay AS (
        SELECT order_name, LOGICAL_OR(payment_type IN ('COD', 'PPCOD')) cod
        FROM \`frido-429506.production.fact_shopify_myfrido_mobility_all_orders\`
        WHERE order_date_ist >= DATE_SUB(DATE(@pullFrom), INTERVAL 365 DAY)
        GROUP BY 1)
      SELECT s.* EXCEPT(c), cp.cst, cp.cpick, cp.cdel, cp.clt, ob.name IS NOT NULL d2c, IFNULL(pay.cod, FALSE) cod
      FROM s LEFT JOIN cp USING (awb)
      LEFT JOIN ob ON ob.name = s.fo
      LEFT JOIN pay ON pay.order_name = s.fo
      WHERE s.c >= DATETIME(@pullFrom) AND s.c <= DATETIME(@cutoff)`, params),
    // Forward SHOPIFY non-_EX deliveries in the period (RE02/EX02 den, RE02.1 cohort)
    q(`
      WITH f AS (
        SELECT awb, order_id, SAFE_CAST(delivery_date AS DATETIME) d
        FROM ${CP}
        WHERE shipment_type = 'Forward' AND channel_name = 'SHOPIFY' AND order_id NOT LIKE '%_EX%'
          AND SAFE_CAST(delivery_date AS DATETIME) >= DATETIME(@start)
          AND SAFE_CAST(delivery_date AS DATETIME) < DATETIME(@endX)
          AND SAFE_CAST(delivery_date AS DATETIME) <= DATETIME(@cutoff)),
      r AS (
        SELECT forward_order_id fo, COALESCE(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M', created_at), SAFE_CAST(created_at AS DATETIME)) c
        FROM ${S} WHERE Return_Type = 'Return'),
      m AS (
        SELECT f.awb, f.d, LOGICAL_OR(r.c >= f.d AND r.c <= DATETIME_ADD(f.d, INTERVAL 15 DAY) AND r.c <= DATETIME(@cutoff)) ret15
        FROM f LEFT JOIN r ON r.fo = f.order_id
        GROUP BY f.awb, f.d)
      SELECT COUNT(*) del,
             COUNTIF(d <= DATETIME_SUB(DATETIME(@cutoff), INTERVAL 15 DAY)) mature15,
             COUNTIF(d <= DATETIME_SUB(DATETIME(@cutoff), INTERVAL 15 DAY) AND ret15) ret15
      FROM m`, params),
    // Exchange-replacement forward AWBs created (IST) in the period
    q(`
      WITH x AS (
        SELECT awb, order_id, REGEXP_REPLACE(order_id, r'_EX.*$', '') base,
               DATETIME(TIMESTAMP(created_at), 'Asia/Kolkata') c,
               clickpost_unified_status st, delivery_date d, rto_mark_date r
        FROM ${CP}
        WHERE shipment_type = 'Forward' AND channel_name = 'SHOPIFY' AND order_id LIKE '%_EX%'
          AND DATETIME(TIMESTAMP(created_at), 'Asia/Kolkata') >= DATETIME(@start)
          AND DATETIME(TIMESTAMP(created_at), 'Asia/Kolkata') < DATETIME(@endX)
          AND DATETIME(TIMESTAMP(created_at), 'Asia/Kolkata') <= DATETIME(@cutoff)),
      rq AS (
        SELECT forward_order_id fo, COALESCE(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M', created_at), SAFE_CAST(created_at AS DATETIME)) c
        FROM ${S} WHERE Return_Type = 'Exchange')
      SELECT x.awb, x.order_id, CAST(x.c AS STRING) c, x.st, x.d, x.r,
             CAST(MAX(IF(rq.c <= x.c, rq.c, NULL)) AS STRING) req
      FROM x LEFT JOIN rq ON rq.fo = x.base
      GROUP BY 1, 2, 3, 4, 5, 6`, params),
  ])

  const out = {}
  const R = reqRows.map(r => ({ ...r, tc: ist(r.created_at), tp: ist(r.cpick), td: ist(r.cdel), tl: ist(r.clt) }))
  const coh = R.filter(r => inP(r.tc))
  const cancelled = r => r.cst === 'Cancelled' && r.tl != null && r.tl <= CUT
  const picked = r => r.tp != null && r.tp <= CUT
  let ret = coh.filter(r => r.rt === 'Return'), exc = coh.filter(r => r.rt === 'Exchange')
  const isEXorder = r => /.+EX/.test(r.fo || '')

  if (fixes) {
    // Fix F3, order-to-order map: only requests on D2C base orders (same rules as OP01; this also drops
    // _EX orders), one per order and type – the latest request of the period (repeats are re-raises).
    const latest = rows => {
      const m = new Map()
      for (const r of rows) {
        const k = r.fo, o = m.get(k)
        if (!o || r.tc > o.tc || (r.tc === o.tc && String(r.awb) > String(o.awb))) m.set(k, r)
      }
      return [...m.values()]
    }
    ret = latest(ret.filter(r => r.d2c)); exc = latest(exc.filter(r => r.d2c))
    // Order-to-order map, exactly as the dashboard's Sales → D2C → Return Analysis page
    // (api/return-analysis.js + _bq.js buildQuery / netRevenueSelectFragment): order lines of the
    // period's orders (by OrderDate) in fact_all_platform_sales_report, D2C = Channel 'Shopify' minus
    // Retail Store and Shopify International, _EX orders excluded; each line carries its order's
    // final Order_Status. CIR % = CIR-line SellingPrice_Inc_GST ÷ all lines' (the page's default
    // revenue basis); .3 the same on ItemQty (the page's Qty view). Payment split by the line's
    // payment_type, PPCOD counted as COD. The page treats the last 14 days as provisional.
    const [fx] = await q(`
      WITH l AS (
        SELECT OrderId, OrderDate, payment_type IN ('COD', 'PPCOD') cod, Order_Status st,
          SellingPrice_Inc_GST rev, CAST(ItemQty AS FLOAT64) qty
        FROM \`frido-429506.production.fact_all_platform_sales_report\`
        WHERE OrderDate BETWEEN @start AND @end AND Channel = 'Shopify'
          AND SubChannel NOT IN ('Retail Store', 'Shopify International') AND NOT (OrderId LIKE '%_EX%'))
      SELECT
        SUM(rev) rev, SUM(IF(cod, rev, 0)) rev_cod, SUM(qty) qty,
        SUM(IF(OrderDate <= DATE_SUB(DATE(DATETIME(@cutoff)), INTERVAL 14 DAY), rev, 0)) rev_mature,
        SUM(IF(st = 'CIR', rev, 0)) cir, SUM(IF(st = 'CIR' AND cod, rev, 0)) cir_cod, SUM(IF(st = 'CIR', qty, 0)) cir_q,
        COUNT(DISTINCT IF(st = 'CIR', OrderId, NULL)) cir_o,
        SUM(IF(st = 'Exchange', rev, 0)) exc, SUM(IF(st = 'Exchange' AND cod, rev, 0)) exc_cod, SUM(IF(st = 'Exchange', qty, 0)) exc_q,
        COUNT(DISTINCT IF(st = 'Exchange', OrderId, NULL)) exc_o,
        -- delivered base: lines that reached the customer (Delivered, CIR, Exchange)
        SUM(IF(st IN ('Delivered', 'CIR', 'Exchange'), rev, 0)) rev_dlv
      FROM l`, params)
    const n = k => Number(fx[k] || 0)
    const ms = n('rev') ? n('rev_mature') / n('rev') : null
    for (const [key, f] of [['RE', 'cir'], ['EX', 'exc']]) {
      out[`${key}01`] = count(n(`${f}_o`))
      out[`${key}02`] = rate(n(f), n('rev'), ms)
      out[`${key}02.1`] = rate(n(`${f}_cod`), n('rev_cod'), ms)
      out[`${key}02.2`] = rate(n(f) - n(`${f}_cod`), n('rev') - n('rev_cod'), ms)
      out[`${key}02.3`] = rate(n(`${f}_q`), n('qty'), ms)
      out[`${key}02.4`] = rate(n(f), n('rev_dlv'), ms)
    }

    // CIR funnel on the same orders (RE01): of the period's orders now in CIR, how many were picked up
    // and how many refunded by the cut-off, whenever that happened. Picked up = any Return request of
    // the order whose reverse AWB has a Clickpost pickup date. Refunded = refund_processed_on on any
    // Return request of the order, or a Shopify refund on the order (each source misses some the other has;
    // a refund can happen without a pickup).
    const [cf] = await q(`
      WITH c AS (
        SELECT OrderId, LOGICAL_OR(payment_type IN ('COD', 'PPCOD')) cod
        FROM \`frido-429506.production.fact_all_platform_sales_report\`
        WHERE OrderDate BETWEEN @start AND @end AND Channel = 'Shopify'
          AND SubChannel NOT IN ('Retail Store', 'Shopify International') AND NOT (OrderId LIKE '%_EX%')
          AND Order_Status = 'CIR'
        GROUP BY 1),
      rq AS (
        SELECT forward_order_id fo, awb, refund_processed_on rpo,
          COALESCE(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M', created_at), SAFE_CAST(created_at AS DATETIME)) rc
        FROM ${S} WHERE Return_Type = 'Return'),
      cp AS (
        SELECT awb, SAFE_CAST(pickup_date AS DATETIME) pk FROM ${CP} WHERE shipment_type = 'Reverse'
        QUALIFY ROW_NUMBER() OVER (PARTITION BY awb ORDER BY data_date DESC) = 1),
      r AS (
        SELECT rq.fo, LOGICAL_OR(cp.pk <= DATETIME(@cutoff)) picked,
          LOGICAL_OR(DATETIME(TIMESTAMP(rq.rpo), 'Asia/Kolkata') <= DATETIME(@cutoff)) cp_ref
        FROM rq LEFT JOIN cp USING (awb) WHERE rq.rc <= DATETIME(@cutoff) GROUP BY 1),
      sh AS (
        SELECT name, LOGICAL_OR(EXISTS(SELECT 1 FROM UNNEST(refunds) x
          WHERE DATETIME(x.created_at, 'Asia/Kolkata') <= DATETIME(@cutoff))) sh_ref
        FROM \`frido-429506.Frido_BigQuery.Frido_Shopify_orders\`
        WHERE DATE(created_at, 'Asia/Kolkata') BETWEEN DATE_SUB(DATE(@start), INTERVAL 1 DAY) AND DATE_ADD(DATE(@end), INTERVAL 1 DAY)
        GROUP BY 1),
      m AS (
        SELECT c.cod, IFNULL(r.picked, FALSE) picked, IFNULL(r.cp_ref, FALSE) OR IFNULL(sh.sh_ref, FALSE) ref
        FROM c LEFT JOIN r ON r.fo = c.OrderId LEFT JOIN sh ON sh.name = c.OrderId)
      SELECT COUNT(*) n, COUNTIF(cod) n_cod, COUNTIF(picked) pk, COUNTIF(ref) rf,
        COUNTIF(ref AND cod) rf_cod, COUNTIF(picked AND ref) pk_rf
      FROM m`, params)
    const c = k => Number(cf[k] || 0)
    out.RE04 = count(c('pk'))
    out['RE04.1'] = rate(c('pk'), c('n'), ms)
    out.RE05 = count(c('rf'))
    out['RE05.1'] = rate(c('rf'), c('n'), ms)
    out['RE05.2'] = rate(c('pk_rf'), c('pk'), ms)
    out['RE05.3'] = rate(c('rf') - c('rf_cod'), c('n') - c('n_cod'), ms)
    out['RE05.4'] = rate(c('rf_cod'), c('n_cod'), ms)
  } else {
    out.RE01 = count(ret.length)
    out.EX01 = count(exc.length)
    // Flow ratios
    const del = Number(fwdRows[0].del), mature15 = Number(fwdRows[0].mature15), ret15 = Number(fwdRows[0].ret15)
    out.RE02 = rate(ret.length, del)
    out.EX02 = rate(exc.length, del)
    const ms15 = del ? mature15 / del : null
    out['RE02.1'] = rate(ret15, mature15, ms15, mature15 > 0)
  }

  // RVP counts
  const rvAll = ret.concat(exc)
  out.RV01 = count(rvAll.length)
  out['RV01.1'] = count(ret.length)
  out['RV01.2'] = count(exc.length)
  // fixes: cancelled before pickup = cancelled and never picked up
  out['RV01.3'] = count(rvAll.filter(r => cancelled(r) && !(fixes && picked(r))).length)

  // Request after delivery (days)
  const afterDel = rows => rows.filter(r => r.fodd).map(r => (r.tc - ist(r.fodd)) / D).filter(v => v != null && v >= 0)
  dist(out, 'RE03', afterDel(ret))
  dist(out, 'EX03', afterDel(exc))

  // Reverse pickup
  const nc = rvAll.filter(r => !cancelled(r))
  const m5 = nc.filter(r => r.tc <= CUT - 5 * D)
  // Fix F4: pickup completion over every request of the period (cancelled ones included), shown live.
  out.RV02 = fixes
    ? rate(rvAll.filter(picked).length, rvAll.length, rvAll.length ? rvAll.filter(r => r.tc <= CUT - 5 * D).length / rvAll.length : null)
    : rate(m5.filter(picked).length, m5.length, nc.length ? m5.length / nc.length : null)
  const pk = nc.filter(picked)
  dist(out, 'RV03', pk.map(r => (r.tp - r.tc) / H))
  const m2 = nc.filter(r => r.tc <= CUT - 2 * D)
  out.RV04 = rate(m2.filter(r => picked(r) && r.tp - r.tc <= 2 * D).length, m2.length, nc.length ? m2.length / nc.length : null)
  const wh = pk.filter(r => r.td != null && r.td <= CUT)
  dist(out, 'RV05', wh.map(r => (r.td - r.tp) / H))
  if (!wh.length) for (const k of ['RV05', 'RV05.1', 'RV05.p90']) out[k].value = null

  // Refunds: Return requests picked up in the period, >= 1 day before the cut-off
  const rfAll = R.filter(r => r.rt === 'Return' && inP(r.tp))
  const rfM = rfAll.filter(r => r.tp <= CUT - D)
  const refunded = r => { const v = utcToIst(r.rpo); return v != null && v <= CUT && v - r.tp <= D }
  const rfShare = rfAll.length ? rfM.length / rfAll.length : null
  out.RF01 = rate(rfM.filter(refunded).length, rfM.length, rfShare)
  const pre = rfM.filter(r => r.order_type === 'PREPAID'), cod = rfM.filter(r => r.order_type === 'COD')
  out['RF01.1'] = rate(pre.filter(refunded).length, pre.length, rfShare)
  out['RF01.2'] = rate(cod.filter(refunded).length, cod.length, rfShare)

  // Exchange forward
  const X = exRows.map(x => ({ ...x, tc: ist(x.c), td: ist(x.d), tr: ist(x.r), treq: ist(x.req) }))
  out.EF01 = count(X.length)
  const xnc = X.filter(x => x.st !== 'Cancelled')
  const xdel = x => x.td != null && x.td <= CUT
  const x5 = xnc.filter(x => x.tc <= CUT - 5 * D)
  out.EF02 = rate(x5.filter(xdel).length, x5.length, xnc.length ? x5.length / xnc.length : null)
  const x14 = xnc.filter(x => x.tc <= CUT - 14 * D)
  const ms14 = xnc.length ? x14.length / xnc.length : null
  const rto = x => x.tr != null && x.tr <= CUT && !xdel(x)
  out.EF03 = rate(x14.filter(rto).length, x14.length, ms14, fixes ? ms14 === 1 : x14.length > 0)
  const xd = xnc.filter(x => xdel(x) && x.treq != null)
  dist(out, 'EF04', xd.map(x => (x.td - x.treq) / H).filter(v => v >= 0))
  if (!xd.length) for (const k of ['EF04', 'EF04.1', 'EF04.p90']) out[k].value = null

  return out
}
