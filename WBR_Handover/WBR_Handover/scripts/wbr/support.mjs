// WBR section "Customer support – tickets (by created date) and calls (by call date)", rows CS01–CS17.
//
// p = { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' (inclusive), cutoff: 'YYYY-MM-DD HH:MM:SS' (IST) }
// compute(p, { orders, fixes }) -> { [key]: { kind, value, num, den, matureShare, note, weeksCovered } }
//
// Sources (reverse-engineered from the 2026-10-19..25 WBR; see scripts/wbr/check_support.mjs)
//   Frido_BigQuery.Frido_freshdesk_unified        one row per ticket, times are IST text (current state)
//   Frido_BigQuery.Frido_freshdesk_tickets        Freshdesk API sync, one row per ticket per load
//                                                 (_sync_load_id = 'YYYYMMDDTHHMMSSZ_…', times UTC). The
//                                                 latest version from a load started before the cut-off
//                                                 gives status / association / resolved-at AS AT the
//                                                 cut-off (tickets junked or re-associated later).
//   Frido_BigQuery.Frido_freshdesk_conversations  messages, created_at UTC
//   frido_big_query.frido_ozonetel_cdr_detailed   Ozonetel calls, call_date + start_time IST, from 2026-10-01
//
// Ticket population: created in the period (IST) and known at the cut-off (created no later than the
// newest ticket the sync had loaded by then), excluding tickets whose status at the cut-off was Junk
// (status code 10). Association type at the cut-off: Parent / Child / anything else = blank.
//
// Definitions (as in the teammate's sheet):
//   CS01 tickets; .1 Parent; .2 Child; .3 blank/other
//   CS02 distinct customers (Contact_ID, else phone, else email) over all tickets; multi-week periods
//        = sum of the per-week (Mon–Sun) distinct counts
//   CS03 CS02 / (orders / 100)
//   CS04 public conversations (both directions, up to the cut-off) / tickets that have >= 1
//   CS05 first public outgoing conversation (bots included) - created, hours, tickets with a reply
//   CS06 Freshdesk stats.first_responded_at - created (agent first response), hours
//   CS07 ASA: avg time_to_answer over answered inbound CDR rows; .1 share <= 10 s
//   CS08 abandonment = (offered - answered) / offered, offered = distinct call_id with type Inbound
//        (all campaigns), answered = distinct call_id with an Answered row; .3 distinct caller_id
//   CS09 AHT = talk + hold + wrap-up, avg over answered rows; CS10 ACW = wrap-up
//   CS09.1 ART: Freshdesk's Resolution_Time_hrs (unified; truncated to 2 dp) over the CS11 tickets; for a
//        ticket whose resolution changed after the cut-off its TTR stands in
//   CS11 TTR = stats.resolved_at - created, avg / median (lower-middle value) over tickets resolved by the
//        cut-off; .2 child tickets only
//   CS12 of tickets created >= 120 h before the cut-off and resolved: share with TTR > 120 h
//   CS12.1 tickets created >= 120 h before the cut-off, not Resolved/Closed at the cut-off (whole period)
//   CS13 MCR = Child / (Parent + blank); CS14 FCR = 1 - MCR
//   CS16 tickets with a CXO stage set; .1 resolved by the cut-off; .2 not; .3 avg TTR of the resolved
//   CS17 tickets resolved in the period (any created date)
// Close / resolve times are missing for tickets created 14–20 Sep 2026: days whose resolved share is
// < 50 % (and that are > 7 days before the cut-off) are dropped from the close-time metrics
// (CS09.1, CS11*, CS12, CS16.3, CS17) and reported through note + weeksCovered.
//
// fixes: true (not part of the reproduced sheet):
//   CS05/CS06 on customer contacts only (Parent + blank) – child tickets are internal follow-up tasks
//   CS12 counts tickets still open after 120 h as "beyond 5 days" (num and den)
//   non-customer tickets (EXCL_REASON: the support team's list, outbound calls, misc noise, Type Call
//   Drop / Spam, Frido mailboxes) left out of every ticket metric incl. CS17; CS01.4–CS01.8 count them
//   base = Parent + standalone (customer tickets); child tickets only in CS01.2, CS11.2, CS13 / CS14
//   CS02 leaves out Frido agent / mailbox identities
//   calls: TESTDID test line excluded; ASA / <=10 s / AHT / ACW use one answered row per call_id
import { q, average } from './_q.mjs'

const FD = '`frido-429506.Frido_BigQuery`'
const OZ = '`frido-429506.frido_big_query.frido_ozonetel_cdr_detailed`'
const H = 3600e3
const CALL_DATA_START = '2026-10-01'

const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5) + 1
const mondayOf = (s) => { const d = new Date(s + 'T00:00:00Z'); return addDays(s, -((d.getUTCDay() + 6) % 7)) }
const istDate = (ms) => new Date(ms + 5.5 * H).toISOString().slice(0, 10)
const sum = (a) => a.reduce((s, v) => s + v, 0)
// Median as the sheet takes it: the lower middle value of the sorted list.
const medianLow = (sorted) => (sorted.length ? sorted[Math.ceil(sorted.length / 2) - 1] : null)
const fmtDay = (s) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })

// fixes: tickets that are not customer contacts, left out of every ticket metric (list from the
// support team, 4-Nov): the Outside Hours group, and these Disposition / Sub Category / Sub Category 2.
const EXCLUDED = `(IFNULL(Group_Name, '') = 'Outside Hours Of Operations'
    OR IFNULL(Disposition, '') IN ('SPAM', 'Outside Hours Of Operation', 'Call Drop')
    OR (IFNULL(Disposition, '') = 'Miscellaneous/Others.' AND (
      (Sub_Category = 'Others' AND Sub_Category_2 = 'Other')
      OR (Sub_Category = 'Incomplete conversation' AND Sub_Category_2 IN ('Call dropped', 'Spam call')))))`
// Requester is a Frido mailbox / agent (agents and the xyz@frido.com placeholder raise child tickets).
const INTERNAL = `REGEXP_CONTAINS(LOWER(CONCAT(IFNULL(Contact_ID, ''), ' ', IFNULL(Customer_Email, ''), ' ', IFNULL(Email, ''))), r'@(my)?frido\\.com')`
// Why a ticket is left out (first match wins; NULL = counted). Agreed with CS on 4-Nov:
//   list     the support team's list (EXCLUDED above)
//   outbound agent-initiated outbound calls ("Manual dialing ticket for agent …"), and any ticket with
//            disposition 'Outbound Call' (ring no answer, customer disconnected, missed call …)
//   misc     Misc/Others. › duplicate or merged, not a Frido customer, social greeting, abusive contact
//   type     Freshdesk Type 'Call Drop' / 'Spam'
//   system   raised by a Frido mailbox (not a child ticket, no CXO stage, not a forwarded escalation)
const EXCL_REASON = `CASE
    WHEN ${EXCLUDED} THEN 'list'
    WHEN LOWER(IFNULL(Subject, '')) LIKE 'manual dialing ticket%' THEN 'outbound'
    WHEN IFNULL(Disposition, '') = 'Miscellaneous/Others.' AND (
      IFNULL(Sub_Category_2, '') IN ('Duplicate or merged ticket', 'Opening/ Greeting/ Acknowledgement')
      OR IFNULL(Sub_Category, '') IN ('Not a Frido customer', 'Abusive or threatening contact')) THEN 'misc'
    WHEN IFNULL(Disposition, '') = 'Outbound Call' THEN 'outbound'
    WHEN IFNULL(Type, '') IN ('Call Drop', 'Spam') THEN 'type'
    WHEN ${INTERNAL} AND IFNULL(TRIM(Association_Type), '') <> 'Child' AND IFNULL(CXO_Stage, '') = ''
      AND NOT REGEXP_CONTAINS(LOWER(IFNULL(Subject, '')), r'escalat') THEN 'system'
  END`
export const EXCL_REASONS = ['list', 'outbound', 'misc', 'type', 'system']

// Channel of a ticket, as on the Customer Support dashboard (scripts/sql/cs_dashboard_unified.sql).
export function channelOf(source) {
  const s = source || ''
  if (s === 'WhatsApp') return 'Chat'
  if (['Email', 'Outbound Email', 'Portal'].includes(s)) return 'Email'
  if (s === '18' || s.startsWith('Instagram') || s.startsWith('Facebook')) return 'Social media'
  if (s === 'Phone') return 'Inbound'
  return 'Other'
}
// FRT rows by ticket source (phone's first response is the call answer, CS07). Order = CS05.c0….
const isSocial = s => s === '18' || s.startsWith('Instagram') || s.startsWith('Facebook')
export const CHANNELS = [
  ['WhatsApp', s => s === 'WhatsApp'],
  ['Social media', isSocial],
  ['Email', s => s === 'Email' || s === 'Outbound Email'],
  ['Portal / other', s => s !== 'Phone' && s !== 'WhatsApp' && !isSocial(s) && s !== 'Email' && s !== 'Outbound Email'],
]
// Freshdesk business hours per channel, as on the dashboard: social 08:00–22:00, the rest 10:00–19:00 IST, every day.
const BH = { 'Social media': [8, 22] }
// Business-hour time between two instants, in hours (null if the reply precedes the ticket).
function bhHours(fromMs, toMs, channel) {
  if (fromMs == null || toMs == null || toMs < fromMs) return null
  const [h0, h1] = BH[channel] || [10, 19]
  const f = fromMs + 5.5 * H, t = toMs + 5.5 * H // IST wall clock on a UTC axis
  let s = 0
  for (let d = Math.floor(f / 864e5) * 864e5; d <= t; d += 864e5) s += Math.max(0, Math.min(t, d + h1 * H) - Math.max(f, d + h0 * H))
  return s / H
}
// Child-ticket teams (Freshdesk group). Order = CS11.t0… in the sheet; null = all other groups.
export const CHILD_TEAMS = [
  ['Warehouse – after dispatch', ['Warehouse - After Dispatch (logistics)']],
  ['Warehouse – before dispatch', ['Warehouse - Before Dispatch']],
  ['Warehouse – reverse pickup', ['Warehouse - Reverse Pickup']],
  ['Backend – return / exchange', ['Backend - Return, Exchange']],
  ['Backend – cancellation', ['Backend - Cancellation']],
  ['Backend – order edit', ['Backend - Order Edit']],
  ['Backend – refund / UTR', ['Backend - Refund/UTR']],
  ['Other teams', null],
]

const CUT_CTE = `cut AS (
    SELECT TIMESTAMP(@cutoff, 'Asia/Kolkata') AS ts,
           FORMAT_TIMESTAMP('%Y%m%dT%H%M%S', TIMESTAMP(@cutoff, 'Asia/Kolkata')) AS lid
  ),
  -- Ticket as it stood at the cut-off: latest version from a sync load that started before it.
  s AS (
    SELECT * EXCEPT(rn) FROM (
      SELECT id, status, association_type, stats_resolved_at, custom_fields_cf_cxo_stage AS cxo_stage,
        stats_first_responded_at, stats_closed_at, stats_reopened_at,
        ROW_NUMBER() OVER (PARTITION BY id ORDER BY _sync_load_id DESC) rn
      FROM ${FD}.Frido_freshdesk_tickets, cut
      WHERE _sync_load_id <= cut.lid AND created_at >= @fromUtc)
    WHERE rn = 1
  ),
  -- Newest ticket the sync had seen by the cut-off: later tickets were not known yet.
  horizon AS (
    SELECT TIMESTAMP(MAX(created_at)) AS ts FROM ${FD}.Frido_freshdesk_tickets, cut WHERE _sync_load_id <= cut.lid
  )`

// Ticket rows created in [start, end] IST and known at the cut-off (junk included, flagged).
export async function fetchTickets(p) {
  const sql = `
  WITH ${CUT_CTE},
  u AS (
    SELECT Ticket_ID, Source, Association_Type, Status, Contact_ID, Customer_Phone, Customer_Email, Group_Name,
      Resolved_Time, Closed_Time, Reopened_Time, Initial_Response_Time, CXO_Stage, Resolution_Time_hrs,
      ${EXCL_REASON} AS excl_reason, ${INTERNAL} AS internal,
      TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', Created_Time), 'Asia/Kolkata') AS crt
    FROM ${FD}.Frido_freshdesk_unified
    WHERE Created_Time >= @start AND Created_Time < @endx
  ),
  conv AS (
    SELECT ticket_id, id, ANY_VALUE(incoming) incoming, ANY_VALUE(private) private, ANY_VALUE(user_id) user_id, TIMESTAMP(MIN(created_at)) cts
    FROM ${FD}.Frido_freshdesk_conversations
    WHERE created_at >= @fromUtc
    GROUP BY 1, 2
  ),
  ag AS (SELECT DISTINCT id FROM ${FD}.Frido_freshdesk_agents),
  cv AS (
    SELECT ticket_id,
      MIN(IF(incoming = 'False' AND private = 'False', cts, NULL)) first_pub,
      -- first public reply written by a real Freshdesk agent (bots are not in the agents list), as on the dashboard
      MIN(IF(incoming = 'False' AND private = 'False' AND ag.id IS NOT NULL, cts, NULL)) first_agent,
      COUNTIF(private = 'False') n_pub,
      -- customer-side messages only (incoming, public); the opening message is on the ticket, not here
      COUNTIF(incoming = 'True' AND private = 'False') n_cust
    FROM conv LEFT JOIN ag ON ag.id = conv.user_id CROSS JOIN cut
    WHERE conv.cts <= cut.ts
    GROUP BY 1
  )
  SELECT u.Ticket_ID AS id, FORMAT_TIMESTAMP('%Y-%m-%d %H:%M:%S', u.crt, 'Asia/Kolkata') AS created, u.Source AS source,
    CASE WHEN s.id IS NOT NULL THEN CASE s.association_type WHEN '1' THEN 'Parent' WHEN '2' THEN 'Child' ELSE '' END
         ELSE IF(TRIM(u.Association_Type) IN ('Parent', 'Child'), TRIM(u.Association_Type), '') END AS assoc,
    IF(s.id IS NOT NULL, s.status = '10', u.Status = 'Junk') AS junk,
    COALESCE(NULLIF(u.Contact_ID, ''), NULLIF(u.Customer_Phone, ''), NULLIF(u.Customer_Email, '')) AS cust,
    NULLIF(COALESCE(s.cxo_stage, u.CXO_Stage), '') AS cxo_stage,
    IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_resolved_at, '')),
       TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Resolved_Time, '')), 'Asia/Kolkata')) AS resolved_ts,
    IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_first_responded_at, '')),
       TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Initial_Response_Time, '')), 'Asia/Kolkata')) AS first_resp_ts,
    IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_closed_at, '')),
       TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Closed_Time, '')), 'Asia/Kolkata')) AS closed_ts,
    IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_reopened_at, '')),
       TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Reopened_Time, '')), 'Asia/Kolkata')) AS reopened_ts,
    u.Group_Name AS grp,
    IF(s.id IS NOT NULL, s.status, u.Status) AS status,
    -- Freshdesk's own resolution time; only valid for the cut-off if the ticket's resolution has not changed since
    IF(TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Resolved_Time, '')), 'Asia/Kolkata') <= cut.ts, u.Resolution_Time_hrs, NULL) AS fd_res_hrs,
    u.excl_reason, u.internal, u.crt, cv.first_pub, cv.first_agent, cv.n_pub, cv.n_cust, cut.ts AS cut_ts
  FROM u
  LEFT JOIN s ON s.id = u.Ticket_ID
  LEFT JOIN cv ON cv.ticket_id = u.Ticket_ID
  CROSS JOIN cut CROSS JOIN horizon
  WHERE u.crt <= LEAST(cut.ts, horizon.ts)`
  const rows = await q(sql, { start: p.start, endx: addDays(p.end, 1), cutoff: p.cutoff, fromUtc: addDays(p.start, -1) })
  const ts = (v) => (v == null ? null : new Date(v.value ?? v).getTime())
  return rows.map(r => {
    const cut = ts(r.cut_ts)
    const upToCut = (v) => { const t = ts(v); return t != null && t <= cut ? t : null }
    return {
      id: r.id, created: r.created, crt: ts(r.crt), source: r.source, assoc: r.assoc, junk: !!r.junk, excl: r.excl_reason || null, internal: !!r.internal,
      cust: r.cust, cxo: r.cxo_stage != null,
      resolved: upToCut(r.resolved_ts), firstResp: upToCut(r.first_resp_ts), firstPub: ts(r.first_pub),
      nPub: Number(r.n_pub || 0), nCust: Number(r.n_cust || 0), cut, closed: upToCut(r.closed_ts), status: r.status,
      reopened: upToCut(r.reopened_ts), grp: r.grp, firstAgent: ts(r.first_agent), channel: channelOf(r.source),
      fdResHrs: r.fd_res_hrs == null ? null : Number(r.fd_res_hrs),
    }
  })
}

// Tickets resolved per IST day in [start, end] (any created date), known and not junk at the cut-off.
async function fetchResolvedByDay(p, fixes) {
  const sql = `
  WITH ${CUT_CTE},
  u AS (SELECT Ticket_ID, Status, Resolved_Time, Closed_Time, Association_Type, ${EXCL_REASON} AS excl,
          TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', Created_Time), 'Asia/Kolkata') AS crt
        FROM ${FD}.Frido_freshdesk_unified),
  x AS (
    SELECT IF(s.id IS NOT NULL, s.status = '10', u.Status = 'Junk') AS junk, u.excl, u.crt,
      IF(s.id IS NOT NULL, s.association_type = '2', TRIM(u.Association_Type) = 'Child') AS child,
      ${fixes
        ? `IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_closed_at, '')),
         TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Closed_Time, '')), 'Asia/Kolkata'))`
        : `IF(s.id IS NOT NULL, TIMESTAMP(NULLIF(s.stats_resolved_at, '')),
         TIMESTAMP(SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(u.Resolved_Time, '')), 'Asia/Kolkata'))`} AS rts
    FROM u LEFT JOIN s ON s.id = u.Ticket_ID
  )
  SELECT CAST(DATE(rts, 'Asia/Kolkata') AS STRING) AS d, COUNT(*) AS n
  FROM x CROSS JOIN cut CROSS JOIN horizon
  WHERE NOT junk${fixes ? ' AND excl IS NULL AND NOT IFNULL(child, FALSE)' : ''} AND rts <= cut.ts AND crt <= LEAST(cut.ts, horizon.ts)
    AND DATE(rts, 'Asia/Kolkata') BETWEEN @start AND @end
  GROUP BY 1`
  const rows = await q(sql, { start: p.start, end: p.end, cutoff: p.cutoff, fromUtc: '2000-01-01' })
  return Object.fromEntries(rows.map(r => [r.d, Number(r.n)]))
}

// Inbound Ozonetel CDR rows in [start, end] (call_date, IST) with first ring up to the cut-off.
async function fetchCalls(p) {
  const sql = `
  CREATE TEMP FUNCTION secs(t STRING) AS (TIME_DIFF(SAFE.PARSE_TIME('%H:%M:%S', NULLIF(t, '')), TIME '00:00:00', SECOND));
  SELECT call_id, caller_id, campaign_name AS campaign, status = 'Answered' AS answered, start_time,
    secs(time_to_answer) AS tta, secs(talk_time) AS talk, secs(hold_duration) AS hold, secs(wrapup_duration) AS acw
  FROM ${OZ}
  WHERE type = 'Inbound' AND call_date BETWEEN @start AND @end
    AND CONCAT(call_date, ' ', start_time) <= @cutoff`
  const rows = await q(sql, { start: p.start, end: p.end, cutoff: p.cutoff })
  return rows.map(r => ({ ...r, tta: r.tta == null ? null : Number(r.tta), talk: Number(r.talk || 0), hold: Number(r.hold || 0), acw: Number(r.acw || 0) }))
}

export async function compute(p, { orders, fixes = false } = {}) {
  const [all, resolvedByDay, callRows] = await Promise.all([fetchTickets(p), fetchResolvedByDay(p, fixes), fetchCalls(p)])
  const out = {}
  const put = (key, kind, value, extra = {}) => { out[key] = { kind, value: value ?? null, num: null, den: null, matureShare: null, note: null, ...extra } }
  const rate = (num, den) => (den ? num / den : null)
  const periodDays = daysBetween(p.start, p.end)
  const fullWeeks = periodDays / 7
  const cutMs = new Date(p.cutoff.replace(' ', 'T') + '+05:30').getTime()

  // ---------------- tickets
  // fixes: non-customer tickets (EXCL_REASON above) are left out of every ticket metric, and the base
  // is customer tickets only = Parent + standalone. Child tickets (internal follow-ups) are counted on
  // their own (CS01.2) and used only by CS11.2 and CS13 / CS14.
  // fixes: every close-time metric (TTR, CS12, CXO, CS17) runs created → closed, not resolved.
  if (fixes) for (const r of all) r.resolved = r.closed
  const kept = all.filter(r => !r.junk && !(fixes && r.excl))
  const t = fixes ? kept.filter(r => r.assoc !== 'Child') : kept
  if (fixes) EXCL_REASONS.forEach((why, i) => put(`CS01.${4 + i}`, 'count', all.filter(r => !r.junk && r.excl === why).length, { weeksCovered: fullWeeks }))
  const par = kept.filter(r => r.assoc === 'Parent'), child = kept.filter(r => r.assoc === 'Child')
  const blank = kept.length - par.length - child.length
  put('CS01', 'count', t.length, { weeksCovered: fullWeeks })
  put('CS01.1', 'count', par.length, { weeksCovered: fullWeeks })
  put('CS01.2', 'count', child.length, { weeksCovered: fullWeeks })
  put('CS01.3', 'count', blank, { weeksCovered: fullWeeks })

  // CS02: distinct customers per Mon–Sun week, summed over the weeks of the period.
  const custByWeek = new Map()
  for (const r of t) {
    if (!r.cust || (fixes && r.internal)) continue // fixes: Frido agents / mailboxes are not customers
    const wk = mondayOf(r.created.slice(0, 10))
    if (!custByWeek.has(wk)) custByWeek.set(wk, new Set())
    custByWeek.get(wk).add(r.cust)
  }
  const uniq = sum([...custByWeek.values()].map(s => s.size))
  put('CS02', 'count', uniq, { weeksCovered: fullWeeks, note: custByWeek.size > 1 ? 'Sum of weekly distinct customers' : null })
  put('CS03', 'ratio', orders ? t.length / orders : null, { num: t.length, den: orders || null })

  if (fixes) {
    // Customer side only: the opening message (1) + the customer's later public messages, over all CS01 tickets.
    const custSum = sum(t.map(r => 1 + r.nCust))
    put('CS04', 'avg', rate(custSum, t.length), { num: custSum, den: t.length })
  } else {
    const withConv = t.filter(r => r.nPub > 0)
    const convSum = sum(withConv.map(r => r.nPub))
    put('CS04', 'avg', rate(convSum, withConv.length), { num: convSum, den: withConv.length })
  }
  if (fixes) {
    // Reopens: Freshdesk keeps only the last reopen time, so this is tickets reopened at least once by the cut-off.
    const reo = t.filter(r => r.reopened != null).length
    put('CS04.1', 'count', reo, { weeksCovered: fullWeeks })
    put('CS04.2', 'rate', rate(reo, t.length), { num: reo, den: t.length })
    put('CS04.3', 'ratio', rate(t.length + reo, t.length), { num: t.length + reo, den: t.length })
  }

  // FRT.
  //   reproduce: wall-clock, system = first public reply, agent = Freshdesk first_responded_at, all tickets.
  //   fixes: the Customer Support dashboard's method (scripts/sql/cs_dashboard_unified.sql) on the CS01
  //   base: business hours per channel (BH), agent = first public reply by a real Freshdesk agent, and
  //   written channels only – a phone ticket is answered on the call (CS07). The sheet shows the agent
  //   FRT per channel (CS05.c*): the first non-agent reply is an automatic "team is offline" /
  //   "request received" message, not a response.
  const frtBase = fixes ? t.filter(r => (r.source || '') !== 'Phone') : t
  const sysOf = rows => (fixes
    ? rows.map(r => r.firstPub != null && r.firstPub <= r.cut ? bhHours(r.crt, r.firstPub, r.channel) : null)
    : rows.filter(r => r.firstPub != null && r.firstPub <= r.cut).map(r => (r.firstPub - r.crt) / H)).filter(v => v != null).sort((a, b) => a - b)
  const agtOf = rows => (fixes
    ? rows.map(r => r.firstAgent != null ? bhHours(r.crt, r.firstAgent, r.channel) : null)
    : rows.filter(r => r.firstResp != null).map(r => (r.firstResp - r.crt) / H)).filter(v => v != null).sort((a, b) => a - b)
  const sys = sysOf(frtBase), agt = agtOf(frtBase)
  put('CS05', 'avg', average(sys), { num: sum(sys), den: sys.length })
  put('CS05.1', 'median', medianLow(sys), { den: sys.length })
  put('CS06', 'avg', average(agt), { num: sum(agt), den: agt.length })
  put('CS06.1', 'median', medianLow(agt), { den: agt.length })
  if (fixes) {
    CHANNELS.forEach(([, test], i) => {
      const a1 = agtOf(frtBase.filter(r => test(r.source || '')))
      put(`CS05.c${i}`, 'avg', average(a1), { num: sum(a1), den: a1.length })
    })
  }

  // Close-time gap: created days (> 7 days before the cut-off) where < 50 % of tickets have a resolution.
  const byDay = new Map()
  for (const r of t) {
    const d = r.created.slice(0, 10)
    const v = byDay.get(d) || [0, 0]; v[0]++; if (r.resolved != null) v[1]++; byDay.set(d, v)
  }
  const missing = new Set([...byDay].filter(([d, [n, res]]) => d <= addDays(p.cutoff.slice(0, 10), -8) && n > 0 && res / n < 0.5).map(([d]) => d))
  const gapNote = missing.size
    ? `${missing.size % 7 === 0 && periodDays > 7 ? `4-wk avg uses ${(periodDays - missing.size) / 7} weeks` : `${missing.size} day(s) excluded`} (${fmtDay([...missing].sort()[0])}–${fmtDay([...missing].sort().at(-1))} close times missing)`
    : null
  const closeWeeks = (periodDays - missing.size) / 7
  const tc = t.filter(r => !missing.has(r.created.slice(0, 10)))
  const ttrOf = (rows) => rows.filter(r => r.resolved != null).map(r => (r.resolved - r.crt) / H).sort((a, b) => a - b)
  const resShare = (rows) => (rows.length ? rows.filter(r => r.resolved != null).length / rows.length : null)
  const ttr = ttrOf(tc), ttrChild = ttrOf(kept.filter(r => r.assoc === 'Child' && !missing.has(r.created.slice(0, 10))))
  const cm = { note: gapNote, weeksCovered: closeWeeks }
  // ART: Freshdesk's own Resolution_Time_hrs (2 dp) for the same resolved tickets; when the ticket's
  // resolution changed after the cut-off (reopened) that value is gone, so its TTR stands in.
  const art = tc.filter(r => r.resolved != null).map(r => r.fdResHrs ?? (r.resolved - r.crt) / H)
  put('CS09.1', 'avg', average(art), { num: sum(art), den: art.length, matureShare: resShare(tc), ...cm })
  put('CS11', 'avg', average(ttr), { num: sum(ttr), den: ttr.length, matureShare: resShare(tc), ...cm })
  put('CS11.1', 'median', medianLow(ttr), { den: ttr.length, matureShare: resShare(tc), ...cm })
  put('CS11.2', 'avg', average(ttrChild), { num: sum(ttrChild), den: ttrChild.length, ...cm })
  if (fixes) {
    // Child TTR by the team the follow-up is raised to (Freshdesk group).
    const childC = kept.filter(r => r.assoc === 'Child' && !missing.has(r.created.slice(0, 10)))
    CHILD_TEAMS.forEach(([, groups], i) => {
      const v = ttrOf(childC.filter(r => groups ? groups.includes(r.grp) : !CHILD_TEAMS.some(([, g]) => g && g.includes(r.grp))))
      put(`CS11.t${i}`, 'avg', average(v), { num: sum(v), den: v.length, ...cm })
    })
  }

  // 5-day closure: only tickets created >= 120 h before the cut-off can be judged.
  const mature = tc.filter(r => r.crt <= cutMs - 120 * H)
  const matureRes = mature.filter(r => r.resolved != null)
  const late = matureRes.filter(r => (r.resolved - r.crt) / H > 120).length
  // Still open: not Resolved/Closed at the cut-off. Counted over the whole period – the tickets of the
  // close-time gap still carry their Closed status, only the times are missing.
  const CLOSED = new Set(fixes ? ['5', 'Closed'] : ['4', '5', 'Resolved', 'Closed'])
  const isOpenOld = (r) => r.crt <= cutMs - 120 * H && r.resolved == null && !CLOSED.has(r.status)
  const openOldAll = t.filter(isOpenOld).length
  const openOld = tc.filter(isOpenOld).length
  const allRes = tc.filter(r => r.resolved != null).length
  const share12 = allRes ? matureRes.length / allRes : null
  const note12 = share12 != null && share12 < 0.999 && matureRes.length
    ? `not final yet – only ${Math.round(share12 * 100)}% of the period is old enough to judge` : gapNote
  if (fixes) {
    // Still-open tickets older than 5 days have, by definition, not closed within 5 days.
    put('CS12', 'rate', rate(late + openOld, matureRes.length + openOld), { num: late + openOld, den: matureRes.length + openOld, matureShare: share12, note: note12, weeksCovered: closeWeeks })
  } else {
    put('CS12', 'rate', rate(late, matureRes.length), { num: late, den: matureRes.length, matureShare: share12, note: note12, weeksCovered: closeWeeks })
  }
  put('CS12.1', 'count', openOldAll, { matureShare: t.length ? t.filter(r => r.crt <= cutMs - 120 * H).length / t.length : null, weeksCovered: fullWeeks })

  put('CS13', 'rate', rate(child.length, par.length + blank), { num: child.length, den: par.length + blank })
  put('CS14', 'rate', par.length + blank ? 1 - child.length / (par.length + blank) : null, { num: par.length + blank - child.length, den: par.length + blank })

  const cxo = t.filter(r => r.cxo), cxoRes = cxo.filter(r => r.resolved != null)
  const cxoTtr = ttrOf(cxo.filter(r => !missing.has(r.created.slice(0, 10))))
  put('CS16', 'count', cxo.length, { weeksCovered: fullWeeks })
  put('CS16.1', 'count', cxoRes.length, { weeksCovered: fullWeeks })
  put('CS16.2', 'count', cxo.length - cxoRes.length, { weeksCovered: fullWeeks })
  put('CS16.3', 'avg', average(cxoTtr), { num: sum(cxoTtr), den: cxoTtr.length, ...cm })
  if (!cxoTtr.length) out['CS16.3'].note = `No value for the week of ${fmtDay(p.start)}: none of its CXO tickets is resolved yet`
  if (out.CS12.value == null && !mature.length) out.CS12.note = `No value for the week of ${fmtDay(p.start)}: none of its tickets is 5 days old yet`

  // Throughput: resolution events on the period's days, minus the days whose close times are missing.
  const thr = sum(Object.entries(resolvedByDay).filter(([d]) => !missing.has(d)).map(([, n]) => n))
  put('CS17', 'count', thr, cm)

  // ---------------- calls
  const callStart = p.start < CALL_DATA_START ? CALL_DATA_START : p.start
  const callDays = p.end < CALL_DATA_START ? 0 : daysBetween(callStart, p.end)
  const partialCalls = callDays < periodDays
  let calls = callRows
  if (fixes) {
    // Test line out; per call: one answered row (the first), so a call answered twice is not double-weighted.
    calls = calls.filter(r => !/^TESTDID/i.test(r.campaign || ''))
  }
  const offered = new Set(calls.map(r => r.call_id)).size
  const answeredIds = new Set(calls.filter(r => r.answered).map(r => r.call_id))
  let ansRows = calls.filter(r => r.answered)
  if (fixes) {
    const seen = new Set()
    ansRows = ansRows.sort((a, b) => (a.start_time < b.start_time ? -1 : 1)).filter(r => (seen.has(r.call_id) ? false : seen.add(r.call_id)))
  }
  const tta = ansRows.map(r => r.tta).filter(v => v != null)
  const le10 = tta.filter(v => v <= 10).length
  const aht = ansRows.map(r => r.talk + r.hold + r.acw), acw = ansRows.map(r => r.acw)
  const callers = new Set(calls.map(r => r.caller_id)).size
  // fixes: a period that starts before the call data uses the days it has (counts per week over those
  // days), as long as that is at least a week – fewer days would not stand for the period.
  const usePartial = fixes && callDays >= 7
  const callNote = !partialCalls ? null
    : usePartial ? `${periodDays > 7 ? '4-wk' : 'Period'} value uses ${fmtDay(callStart)}–${fmtDay(p.end)} only (call data starts ${fmtDay(CALL_DATA_START)})`
    : `No ${periodDays > 7 ? '4-wk' : 'full-period'} value: call data starts ${fmtDay(CALL_DATA_START)}${callDays > 0 ? `, only ${callDays} day(s) in the window` : ''}`
  const cv = (v) => (partialCalls && !usePartial ? null : v)
  const cx = (extra) => ({ note: callNote, weeksCovered: callDays / 7, partial: partialCalls ? extra.partialValue : undefined, ...extra })
  put('CS07', 'avg', cv(average(tta)), cx({ num: sum(tta), den: tta.length, partialValue: average(tta) }))
  put('CS07.1', 'rate', cv(rate(le10, tta.length)), cx({ num: le10, den: tta.length, partialValue: rate(le10, tta.length) }))
  put('CS08', 'rate', cv(rate(offered - answeredIds.size, offered)), cx({ num: offered - answeredIds.size, den: offered, partialValue: rate(offered - answeredIds.size, offered) }))
  put('CS08.1', 'count', cv(offered), cx({ partialValue: offered }))
  put('CS08.2', 'count', cv(answeredIds.size), cx({ partialValue: answeredIds.size }))
  put('CS08.3', 'count', cv(callers), cx({ partialValue: callers }))
  put('CS09', 'avg', cv(average(aht)), cx({ num: sum(aht), den: aht.length, partialValue: average(aht) }))
  put('CS10', 'avg', cv(average(acw)), cx({ num: sum(acw), den: acw.length, partialValue: average(acw) }))
  for (const v of Object.values(out)) delete v.partialValue

  // ---------------- top volume drivers (VD01–VD10)
  // Top 10 dispositions by ticket count, excluding Miscellaneous/Others and PCS, as % of D2C orders.
  if (fixes && orders) {
    const driverRows = await fetchDispositions(p)
    driverRows.slice(0, 10).forEach((r, i) => {
      const key = `VD${String(i + 1).padStart(2, '0')}`
      put(key, 'rate', r.n / orders, { num: r.n, den: orders, label: r.dispo, weeksCovered: fullWeeks })
    })
  }

  return out
}

// Top volume drivers: disposition ticket counts excluding Miscellaneous/Others and PCS.
async function fetchDispositions(p) {
  const sql = `
  SELECT COALESCE(NULLIF(TRIM(Disposition), ''), '(blank)') AS dispo, COUNT(*) AS n
  FROM ${FD}.Frido_freshdesk_unified
  WHERE Created_Time >= @start AND Created_Time < @endx
    AND IFNULL(Status, '') <> 'Junk'
    AND Association_Type <> 'Child'
    AND IFNULL(Disposition, '') NOT IN ('Miscellaneous/Others.', 'Miscellaneous/Others', 'PCS', 'Outbound Call')
    AND NOT (LOWER(IFNULL(Subject, '')) LIKE 'manual dialing ticket%')
  GROUP BY 1
  ORDER BY n DESC
  LIMIT 20`
  const rows = await q(sql, { start: p.start, endx: addDays(p.end, 1) })
  return rows.map(r => ({ dispo: r.dispo, n: Number(r.n) }))
}
