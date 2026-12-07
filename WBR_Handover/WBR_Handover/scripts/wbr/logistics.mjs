// WBR section: Logistics – shipments (by AWB creation date). Rows LG00–LG11, LG05L, RT01, RT02.
//
// compute(p, opts)
//   p    = { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' (inclusive, IST), cutoff: 'YYYY-MM-DD HH:MM:SS' (IST) }
//   opts = { fixes: false }  -> reproduces the teammate's WBR (2026-10-27 file) definitions
//          { fixes: true }   -> same, plus the corrections listed under FIXES below
//   returns { [key]: { kind, value, num, den, matureShare } }  (counts are raw totals; the
//   caller divides by the number of weeks for the 4-wk column)
//
// Source: production.Clickpost_Shipment_Tracking_Report, one row per AWB.
// Cohort: forward AWBs, channel_name='SHOPIFY', order_id without '_EX' (exchange/replacement
// shipments), created in [start, end] by IST date, and created before the cut-off.
//
// Time zones (verified on the data, 2026-10-30): created_at (and updated_at) are UTC strings;
// pickup_date, delivery_date, rto_mark_date and out_for_delivery_*_attempt are naive IST.
// So created_at is parsed with TIMESTAMP(x) and the event columns with TIMESTAMP(x,'Asia/Kolkata').
//
// Cut-off emulation: every event (pickup, delivery, RTO mark, delivery attempts) after the cut-off
// is treated as not having happened. Two inputs cannot be rewound: clickpost_unified_status
// (only used for 'Cancelled') and reason_for_last_failed_delivery (no timestamp), and the courier
// EDD, which couriers revise for late shipments – so EDD rows drift after the cut-off.
//
// Definitions (num / den; "nc" = status not Cancelled; all events capped at the cut-off;
// "RTO" = rto_mark_date by the cut-off, not delivered by the cut-off, status not 'Lost'):
//   LG00     count of AWBs (.1 payment_mode='COD', .2 the rest incl. NULL)
//   LG01     pickup <= created + 24h / nc AWBs created >= 24h before the cut-off
//   LG02     delivered <= pickup + 72h / nc AWBs picked up >= 72h before the cut-off, excluding
//            zero-attempt RTOs (RTO with no delivery attempt)
//   LG03     created -> pickup hours over picked-up AWBs (avg, median, p90; negatives dropped)
//   LG04     pickup -> delivery hours over delivered AWBs (avg, median, p90; negatives dropped)
//   LG05L    RTO / nc AWBs (live)
//   LG05     RTO / nc AWBs created >= 14 days before the cut-off ("frozen"; value shown on the
//            mature part as soon as any of the period is 14 days old, as the teammate did)
//   RT01/02  RTO marked within / after 72h of AWB creation / LG05 den
//   LG06     not delivered by end of EDD day / nc AWBs whose EDD day ended before the cut-off day
//   LG07     delivered within EDD+2 days / LG06 breaches whose EDD+2 day ended before the cut-off day
//   LG08     delivered with no 2nd attempt / attempted AWBs that are delivered or RTO
//   LG09     delivered / AWBs with a 2nd attempt that are delivered or RTO
//   LG10     NDR (failed-delivery reason on file, or a 2nd attempt) / AWBs with >= 1 attempt
//   LG11     NDR delivered / NDR AWBs that are delivered or RTO; LG11.1 delivered within 24h of
//            the 1st attempt, same den
// matureShare = den / the period's eligible population (nc AWBs; for LG07 the breaches; for
// LG09 the 2nd-attempt AWBs; for LG11 the NDR AWBs).
//
// FIXES (opts.fixes = true), each marked "Fix Fn" below:
//   F1 NDR also counts a single attempt -> RTO with no failure reason on file (4-wk +11, else 0)
//   F2 FASR success excludes delivered shipments that have a failure reason on file (they are
//      NDR in LG10 at the same time; 4-wk 2,130 such AWBs)
//   F3 LG05/RT02 "frozen 14-day" only counts RTOs marked within 14 days of creation
//   F5 LG05 value = null unless the whole period is 14 days old (matureShare = 1)
//   F6 LG00.1/.2 = COD / Prepaid share of AWBs instead of counts
//   F7 RT01/RT02 = live RTO split by mark time (<= / > 72h after creation) over nc AWBs; sums to LG05L
//   F8 LG09 RASR = delivered after a 2nd attempt / every attempted AWB (LG10 den)
// Added 4-Nov (always computed): LG12 delivered / nc AWBs (.1 COD, .2 prepaid); RT03 RTO marked after
//   the EDD day / nc AWBs (fixes only), RT03.1 the same / all RTOs.
import { q, percentile, average } from './_q.mjs'

const T = '`frido-429506.production.Clickpost_Shipment_Tracking_Report`'

function baseSql(fixes) {
  // NDR = a failed delivery attempt by the cut-off: a failed-delivery reason on file, or a 2nd
  // attempt. The reason has no timestamp, so when the shipment has activity after the cut-off
  // (2nd attempt / delivery / RTO mark) and its 1st attempt was within 12h of the cut-off, the
  // reason may describe a failure that happened after the cut-off – it is not counted then
  // (cut-off emulation; brings W-1 from 5,013 to 4,755 vs the teammate's 4,726).
  // Fix F1 (fixes only): also count a single attempt that was never delivered and went to RTO
  // with no reason on file (the "1 attempt -> RTO" gap of the older attempts>=2 definition).
  const ndr = `(f1 IS NOT NULL AND (f2 IS NOT NULL OR rlf_c${fixes ? ' OR (dl IS NULL AND rto IS NOT NULL)' : ''}))`
  return `
WITH raw AS (
  SELECT
    payment_mode = 'COD' AS cod,
    IFNULL(clickpost_unified_status, '') = 'Cancelled' AS canc,
    IFNULL(clickpost_unified_status, '') = 'Lost' AS lost,
    TIMESTAMP(created_at) AS cr,
    TIMESTAMP(pickup_date, 'Asia/Kolkata') AS pk0,
    TIMESTAMP(delivery_date, 'Asia/Kolkata') AS dl0,
    TIMESTAMP(rto_mark_date, 'Asia/Kolkata') AS rto0,
    TIMESTAMP(out_for_delivery_1st_attempt, 'Asia/Kolkata') AS a1,
    TIMESTAMP(out_for_delivery_2nd_attempt, 'Asia/Kolkata') AS a2,
    IFNULL(reason_for_last_failed_delivery, '') <> '' AS rlf,
    SAFE.PARSE_DATE('%Y-%m-%d', SUBSTR(expected_delivery_date_by_courier_partner, 1, 10)) AS edd,
    TIMESTAMP(@cutoff, 'Asia/Kolkata') AS C
  FROM ${T}
  WHERE shipment_type = 'Forward' AND channel_name = 'SHOPIFY' AND order_id NOT LIKE '%EX%'
    AND DATE(created_at) BETWEEN DATE_SUB(DATE(@start), INTERVAL 1 DAY) AND DATE_ADD(DATE(@end), INTERVAL 1 DAY)
), b AS (
  SELECT *,
    IF(pk0 <= C, pk0, NULL) AS pk, IF(dl0 <= C, dl0, NULL) AS dl,
    -- RTO = RTO marked by the cut-off, not delivered by the cut-off, and not (now) Lost
    IF(rto0 <= C AND NOT (dl0 <= C) IS TRUE AND NOT lost, rto0, NULL) AS rto,
    IF(a1 <= C, a1, NULL) AS f1, IF(a2 <= C, a2, NULL) AS f2,
    rlf AND NOT ((a2 > C OR dl0 > C OR rto0 > C) AND a1 > TIMESTAMP_SUB(C, INTERVAL 12 HOUR)) IS TRUE AS rlf_c,
    DATE(C, 'Asia/Kolkata') AS cd
  FROM raw
  WHERE DATE(cr, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@end) AND cr < C
), s AS (
  SELECT *, ${ndr} AS ndr,
    DATE(dl, 'Asia/Kolkata') AS dd,
    (rto IS NOT NULL AND f1 IS NULL) AS zrto
  FROM b
)`
}

const aggSql = (fixes) => `${baseSql(fixes)}
SELECT cod,
  COUNT(*) AS n,
  COUNTIF(NOT canc) AS nc,
  -- LG12 delivered by the cut-off
  COUNTIF(NOT canc AND dl IS NOT NULL) AS dlv,
  -- RT03 RTO marked after the courier's EDD day
  COUNTIF(NOT canc AND rto IS NOT NULL AND DATE(rto, 'Asia/Kolkata') > edd) AS rto_edd,
  -- LG01
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 24 HOUR)) AS l1_den,
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 24 HOUR) AND TIMESTAMP_DIFF(pk, cr, SECOND) <= 86400) AS l1_num,
  -- LG02
  COUNTIF(NOT canc AND NOT zrto) AS l2_pool,
  COUNTIF(NOT canc AND NOT zrto AND pk <= TIMESTAMP_SUB(C, INTERVAL 72 HOUR)) AS l2_den,
  COUNTIF(NOT canc AND NOT zrto AND pk <= TIMESTAMP_SUB(C, INTERVAL 72 HOUR) AND TIMESTAMP_DIFF(dl, pk, SECOND) <= 72*3600) AS l2_num,
  -- LG05 / LG05L / RT01 / RT02
  COUNTIF(NOT canc AND rto IS NOT NULL) AS rto_live,
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 14 DAY)) AS l5_den,
  -- Fix F3 (fixes only): "frozen 14-day" counts only RTOs marked within 14 days of creation,
  -- so the value stops moving once the cohort is 14 days old.
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 14 DAY) AND rto IS NOT NULL${fixes ? ' AND rto <= TIMESTAMP_ADD(cr, INTERVAL 14 DAY)' : ''}) AS l5_num,
  COUNTIF(NOT canc AND TIMESTAMP_DIFF(rto, cr, SECOND) <= 72*3600) AS rt1_live,
  COUNTIF(NOT canc AND TIMESTAMP_DIFF(rto, cr, SECOND) > 72*3600) AS rt2_live,
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 14 DAY) AND TIMESTAMP_DIFF(rto, cr, SECOND) <= 72*3600) AS rt1_num,
  COUNTIF(NOT canc AND cr <= TIMESTAMP_SUB(C, INTERVAL 14 DAY) AND TIMESTAMP_DIFF(rto, cr, SECOND) > 72*3600${fixes ? ' AND rto <= TIMESTAMP_ADD(cr, INTERVAL 14 DAY)' : ''}) AS rt2_num,
  -- LG06 / LG07
  COUNTIF(NOT canc AND edd < cd) AS l6_den,
  COUNTIF(NOT canc AND edd < cd AND (dd IS NULL OR dd > edd)) AS l6_num,
  COUNTIF(NOT canc AND DATE_ADD(edd, INTERVAL 2 DAY) < cd AND (dd IS NULL OR dd > edd)) AS l7_den,
  COUNTIF(NOT canc AND DATE_ADD(edd, INTERVAL 2 DAY) < cd AND dd > edd AND dd <= DATE_ADD(edd, INTERVAL 2 DAY)) AS l7_num,
  -- LG08 / LG09 / LG10 / LG11
  COUNTIF(f1 IS NOT NULL) AS att,
  COUNTIF(f1 IS NOT NULL AND (dl IS NOT NULL OR rto IS NOT NULL)) AS l8_den,
  -- Fix F2 (fixes only): a delivered shipment with a failed-delivery reason on file did not
  -- succeed at the first attempt even if no 2nd OFD scan was logged (it is already NDR in LG10).
  COUNTIF(f1 IS NOT NULL AND dl IS NOT NULL AND f2 IS NULL${fixes ? ' AND NOT rlf_c' : ''}) AS l8_num,
  COUNTIF(f2 IS NOT NULL) AS att2,
  COUNTIF(f2 IS NOT NULL AND (dl IS NOT NULL OR rto IS NOT NULL)) AS l9_den,
  COUNTIF(f2 IS NOT NULL AND dl IS NOT NULL) AS l9_num,
  COUNTIF(ndr) AS ndr,
  COUNTIF(ndr AND (dl IS NOT NULL OR rto IS NOT NULL)) AS l11_den,
  COUNTIF(ndr AND dl IS NOT NULL) AS l11_num,
  COUNTIF(ndr AND (dl IS NOT NULL OR rto IS NOT NULL) AND dl <= TIMESTAMP_ADD(f1, INTERVAL 24 HOUR)) AS l11_1_num,
  -- diagnostics
  COUNTIF(f1 IS NOT NULL AND f2 IS NULL AND dl IS NULL AND rto IS NOT NULL AND NOT rlf_c) AS ndr_gap_1att_rto,
  COUNTIF(f1 IS NOT NULL AND f2 IS NULL AND dl IS NOT NULL AND rlf_c) AS fasr_with_failure,
  COUNTIF(f2 IS NOT NULL) + 0 AS ndr_attempts2_only,
  COUNTIF(pk < cr) AS neg_ship_tat
FROM s
GROUP BY cod`

// Negative created->pickup / pickup->delivery durations (bad pickup dates; 3 rows in the 4-wk
// window, one of -1,414 h) are dropped: with them the 4-wk LG03 avg is 10.38 (-0.13% vs the
// teammate), without them 10.40 (+0.03%), so the teammate dropped them too.
const tatSql = (fixes) => `${baseSql(fixes)}
SELECT
  IF(pk IS NOT NULL AND pk >= cr, TIMESTAMP_DIFF(pk, cr, SECOND) / 3600, NULL) AS ship_h,
  IF(dl IS NOT NULL AND pk IS NOT NULL AND dl >= pk, TIMESTAMP_DIFF(dl, pk, SECOND) / 3600, NULL) AS del_h
FROM s
WHERE pk IS NOT NULL`

const rate = (num, den, matureShare = null) => ({ kind: 'rate', value: den ? num / den : null, num, den, matureShare })
const count = (n) => ({ kind: 'count', value: n, num: null, den: null, matureShare: null })
const share = (part, whole) => (whole ? Math.min(1, part / whole) : null)

function tatStats(arr) {
  const v = arr.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b)
  const sum = v.reduce((s, x) => s + x, 0)
  return {
    avg: { kind: 'avg', value: average(v), num: sum, den: v.length, matureShare: null },
    median: { kind: 'median', value: percentile(v, 0.5), num: null, den: v.length, matureShare: null },
    p90: { kind: 'p90', value: percentile(v, 0.9), num: null, den: v.length, matureShare: null },
  }
}

export async function compute(p, opts = {}) {
  const fixes = !!opts.fixes
  const params = { start: p.start, end: p.end, cutoff: p.cutoff }
  const [agg, tat] = await Promise.all([q(aggSql(fixes), params), q(tatSql(fixes), params)])

  const zero = () => Object.fromEntries(Object.keys(agg[0] || {}).filter((k) => k !== 'cod').map((k) => [k, 0]))
  const cod = { ...zero(), ...(agg.find((r) => r.cod === true) || {}) }
  const pre = { ...zero(), ...(agg.find((r) => r.cod !== true) || {}) }
  // payment_mode NULL rows land in "prepaid" (not COD), as in the teammate's split
  const all = {}
  for (const k of Object.keys(zero())) all[k] = agg.reduce((s, r) => s + Number(r[k] || 0), 0)
  for (const g of [cod, pre]) for (const k of Object.keys(g)) if (k !== 'cod') g[k] = Number(g[k] || 0)

  const out = {}
  out.LG00 = count(all.n)
  // Fix F6: the COD / Prepaid split is shown as a share of all AWBs.
  out['LG00.1'] = fixes ? rate(cod.n, all.n) : count(cod.n)
  out['LG00.2'] = fixes ? rate(pre.n, all.n) : count(pre.n)

  // LG12: delivered by the cut-off ÷ non-cancelled AWBs (live, still maturing).
  const lg12 = (g) => rate(g.dlv, g.nc)
  out.LG12 = lg12(all); out['LG12.1'] = lg12(cod); out['LG12.2'] = lg12(pre)

  out.LG01 = rate(all.l1_num, all.l1_den, share(all.l1_den, all.nc))

  const lg02 = (g) => rate(g.l2_num, g.l2_den, share(g.l2_den, g.nc))
  out.LG02 = lg02(all); out['LG02.1'] = lg02(cod); out['LG02.2'] = lg02(pre)

  const s3 = tatStats(tat.map((r) => r.ship_h))
  out.LG03 = s3.avg; out['LG03.1'] = s3.median; out['LG03.p90'] = s3.p90
  const s4 = tatStats(tat.map((r) => r.del_h))
  out.LG04 = s4.avg; out['LG04.1'] = s4.median; out['LG04.p90'] = s4.p90

  // LG05 frozen: teammate shows the rate on the mature part as soon as any of the week is
  // 14 days old (W-2 = 550/6620). With fixes, it is null until the whole week is mature.
  const lg05 = (g) => {
    const ms = share(g.l5_den, g.nc)
    const r = rate(g.l5_num, g.l5_den, ms)
    if (!g.l5_den || (fixes && ms < 1)) r.value = null
    return r
  }
  out.LG05 = lg05(all); out['LG05.1'] = lg05(cod); out['LG05.2'] = lg05(pre)
  const lg05l = (g) => rate(g.rto_live, g.nc, null)
  out.LG05L = lg05l(all); out['LG05L.1'] = lg05l(cod); out['LG05L.2'] = lg05l(pre)
  if (fixes) {
    // Fix F7: RT01/RT02 are the live split of LG05L (all weeks shown, still maturing): RT01 + RT02 = LG05L.
    out.RT01 = rate(all.rt1_live, all.nc)
    out.RT02 = rate(all.rt2_live, all.nc)
    // RT03: RTOs marked after the courier's EDD day (same base); .1 the same as a share of all RTOs.
    out.RT03 = rate(all.rto_edd, all.nc)
    out['RT03.1'] = rate(all.rto_edd, all.rto_live)
  } else {
    const ms5 = share(all.l5_den, all.nc)
    out.RT01 = rate(all.rt1_num, all.l5_den, ms5)
    out.RT02 = rate(all.rt2_num, all.l5_den, ms5)
    if (!all.l5_den) { out.RT01.value = null; out.RT02.value = null }
  }

  out.LG06 = rate(all.l6_num, all.l6_den, share(all.l6_den, all.nc))
  out.LG07 = rate(all.l7_num, all.l7_den, share(all.l7_den, all.l6_num))

  const lg08 = (g) => rate(g.l8_num, g.l8_den, null)
  out.LG08 = lg08(all); out['LG08.1'] = lg08(cod); out['LG08.2'] = lg08(pre)
  // Fix F8: RASR = AWBs delivered after a re-attempt / every attempted AWB.
  out.LG09 = fixes ? rate(all.l9_num, all.att) : rate(all.l9_num, all.l9_den, share(all.l9_den, all.att2))
  const lg10 = (g) => rate(g.ndr, g.att, null)
  out.LG10 = lg10(all); out['LG10.1'] = lg10(cod); out['LG10.2'] = lg10(pre)
  out.LG11 = rate(all.l11_num, all.l11_den, share(all.l11_den, all.ndr))
  out['LG11.1'] = rate(all.l11_1_num, all.l11_den, share(all.l11_den, all.ndr))

  out._diag = { ndr_gap_1att_rto: all.ndr_gap_1att_rto, fasr_with_failure: all.fasr_with_failure, ndr_attempts2_only: all.ndr_attempts2_only, neg_ship_tat: all.neg_ship_tat }
  return out
}
