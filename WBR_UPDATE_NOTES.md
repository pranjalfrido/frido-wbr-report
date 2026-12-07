# WBR update notes – 30 Oct 2026

**Report:** `WBR_2026-10-19_to_2026-10-25_asof_2026-10-30.xlsx` (W-1 = 19–25 Oct, cut-off 30 Oct evening IST – exact time in the W0 header).
It replaces `…_asof_2026-10-30_v2.xlsx` and `…_UPDATED_2026-10-30.xlsx`.

**Scope:** Operations, Logistics and Returns are D2C only (MyFrido Shopify orders, India, excluding test, ₹0, POS and exchange-replacement orders). Customer Support covers all channels, because tickets and calls have no sales-channel field.

## How to read the sheet

- **Header:** one header row at the top (row 3, frozen). Each section starts with a title row.
- **Columns:**
  - B: ID
  - C: Metric
  - D–H: 4-wk avg / W-3 / W-2 / W-1 / W0. The 4-wk average covers the four weeks **before W-3**: 7 Sep – 4 Oct for this report.
  - I–J: change (W-1 vs W-2, W-1 vs 4-wk)
  - K–L: W-1 numerator / denominator
  - M: Note (maturity warnings, and what changed on 30 Oct)
  - N: How it's calculated
- **Units follow the size of the number:**
  - Turnaround times are in days ("d").
  - Ticket resolution times (ART, TTR averages, CXO TTR) are in days.
  - Response-time averages are in hours; agent first-response median is in minutes; bot first-response median is in seconds.
  - Calls are in seconds.
- **Footer:** scope, cut-off and the consistency checks are below the last section.
- **Regenerating:** `node scripts/wbr/build.mjs --fixes`. Weeks roll forward on their own. Add `--cutoff "YYYY-MM-DD HH:MM:SS"` for a past cut-off.

## Changes on 4 Nov

Latest report: `WBR_2026-10-26_to_2026-11-01_asof_2026-11-04.xlsx` (W-1 = 26 Oct – 1 Nov, cut-off 4 Nov 14:14 IST). Values below are W-2 (19–25 Oct, the most settled full week) / W-1.

| Row | Change | W-2 / W-1 |
|---|---|---|
| OP02 (new) | Orders with 1 item / more than 1 item, plus the multi-item share. Items = units on the order's paid, shippable Shopify lines (₹0 "FREE GIFT COUPON" vouchers left out; they inflated multi-item orders to ~47% in September) | multi-item 11,436 (25.7%) / 10,479 (24.1%) |
| OP03 | Replaces "Split-shipment ratio (AWBs ÷ orders)": multi-item orders shipped in 2+ live AWBs ÷ multi-item orders with a live AWB | 48.5% / 40.7% (still filling in) |
| LG12 (new) | Delivered %, right after the shipments-created rows: delivered by the cut-off ÷ non-cancelled AWBs, with COD / Prepaid | 90.1% / 67.7% (still maturing) |
| RT03 (new) | RTO after EDD breach: RTOs marked after the courier's EDD day ÷ non-cancelled AWBs; RT03.1 = share of all RTOs | 2.1% (29.0% of RTOs) / 1.0% |
| RE02.4 / EX02.4 (new) | CIR % and Exchange % on delivered orders: ÷ value of lines with status Delivered + CIR + Exchange (sales fact table) | CIR 7.2% / 5.2%, Exch 7.1% / 5.9% |
| CS01 and all ticket rows | **Base = customer tickets only: parent + standalone.** Child tickets (internal follow-ups) are shown in CS01.2, outside the total, and are used only for CS11.2 (child TTR) and CS13 / CS14 (MCR / FCR). Left out of every ticket metric, one row per reason: CS01.4 the support team's list (Outside Hours group; SPAM / Outside Hours / Call Drop; Misc › Others › Other; Misc › Incomplete conversation › Call dropped / Spam call); CS01.5 outbound call tickets ("Manual dialing ticket …"); CS01.6 Misc noise (duplicate or merged, not a Frido customer, social greeting, abusive); CS01.7 Type Call Drop / Spam; CS01.8 internal / system emails from Frido mailboxes (CXO / escalations kept). Repeat tickets and ad comments stay counted. Calls (CS07–CS10) unchanged | tickets 22,810 → 13,860 / 21,874 → 13,691 |
| CS02 / CS03 | Unique customers leave out Frido agents and mailboxes (@myfrido.com / @frido.com) | 13,134 → 10,943 / 12,917 → 10,850; contact rate 29.7 → 24.9 per 100 orders (W-1) |
| CS01 (review remarks, 2nd round) | Also out: every ticket with disposition "Outbound Call" (missed call, not connected, customer disconnected). The per-reason "Left out" rows are no longer shown in the sheet; column N lists the rules | 13,860 → 13,841 / 13,691 → 13,682 |
| CS04.1–CS04.3 (new) | Reopened tickets (reopened at least once; Freshdesk keeps only the last reopen), Reopen %, Contacts per ticket = (tickets + reopens) ÷ tickets | 3,292 · 23.8% · 1.24 / 3,362 · 24.6% · 1.25 |
| CS05 FRT (revised; CS06 removed) | Four rows, average only: **WhatsApp, Social media, Email, Portal / other**. FRT = ticket creation → **first reply written by a real Freshdesk agent**, in **business hours only** (10:00–19:00, social 08:00–22:00 IST, every day), as the dashboard's agent FRT. The automatic "team is offline" WhatsApp message (≈7,300 tickets a week) and Instagram acknowledgements aren't counted. No system / bot rows, no medians. Phone is answered on the call (CS07 ASA). Portal / other has no 4-wk value (no such tickets with an agent reply before 12 Oct) | W-1: WhatsApp 58.3 min, Social 10.1 min, Email 2.8 hrs, Portal / other 0.9 hrs |
| CS09.1 ART | Removed | – |
| CS11, CS11.1, CS11.2, CS12, CS16, CS17 | All time-to-resolve rows now run created → **closed** (were → resolved); "CXO resolved / still open" are now "closed / not closed"; CS17 counts customer tickets closed. **Caution:** 42% of tickets are closed by Freshdesk's auto-close exactly ~48 h after resolving, so these times include that wait (W-1 median TTR 0.9 h → 48 h) | avg TTR 1.38 → 2.22 d / 0.90 → 1.75 d |
| CS11.t0–t7 (new) | Child TTR by the team the follow-up is raised to: Warehouse after / before dispatch, Reverse pickup, Backend return-exchange, Cancellation, Order edit, Refund-UTR, Other | W-1: reverse pickup 2.9 d, return/exchange 2.4 d, after dispatch 1.9 d, cancellation 0.2 d |
| Units (all sections) | Each time row is shown in the unit that suits its size: seconds under a minute, minutes under an hour, hours under a day, days above that. Changed: OP07 order → first AWB and LG03 AWB → pickup now in hours (were days); WhatsApp bot FRT in seconds; Social FRT (bot and agent) in minutes; AHT in minutes; TTR median, child cancellation / order-edit TTR in days / hours as fits. Phone FRT rows removed (answered on the call, see CS07) | e.g. OP07 W-1 0.6 d → 14.1 hrs; LG03 median 0.2 d → 5.2 hrs |
| OP03 (manager review) | Reshipments are not splits: an AWB created after an earlier AWB of the same order was RTO-marked or Lost is left out of the split count (≈ 1–7 orders a week) | 48.47% / 40.68% |
| RE04 / RE05 (new, manager review) | CIR funnel on the **same CIR orders as RE01** (order-to-order map), picked up / refunded by the cut-off whenever it happened. RE04 picked up, RE04.1 pickup % of CIR; RE05 refunded (Clickpost refund date **or** Shopify refund, with or without pickup), RE05.1 refund % of CIR, RE05.2 refund % of picked-up, RE05.3 / .4 Prepaid / COD. Still maturing for recent weeks | CIR 1,921 / 957 · picked 87.4% / 64.1% · refunded 87.4% / 66.7% of CIR, 98.9% / 97.4% of picked-up |
| CS04 (manager review) | Interactions = **customer side only**: the opening message (1) + the customer's later public messages, ÷ all customer tickets (CS01). Agent replies, notes and automated messages not counted | 3.22 / 3.18 |
| CS11.2 verification | `WBR_child_ticket_TTR_sample_W-1_2026-10-26.xlsx`: 48 child tickets (4 per team) with created / resolved / closed times for CS to check in Freshdesk | – |

## Changes on 30 Oct (W-1 values, old → new)

| Row | Change | W-1 |
|---|---|---|
| OP06 | Renamed "Fulfilled within 5 days (order creation → delivery)" | – |
| OP07 / OP08 | Shown in days | 1.1 d / 4.5 d |
| OP09 (new) | Order in-transit TAT: first pickup → final delivery, between OP07 and OP08 | 3.0 d |
| CN01 | Pre-/post-shipment split removed. CN02 split is COD (PPCOD counted as COD) and Prepaid | – |
| CN03 | Cancellation timing as % of total cancelled: ≤ 15 min, 15 min–24 h, 24–72 h, > 3 days (sums to 100%). Replaces the old CN03/CN04 rows | 53.8% / 20.6% / 9.4% / 16.2% |
| LG00 | COD / Prepaid shown as % of AWBs | 31.6% / 68.4% |
| LG03 / LG04 | Shown in days | – |
| LG05 | Frozen 14-day RTO row removed; the live row is now LG05 | 5.05% |
| RT01 / RT02 | Live: RTOs so far, split by mark time; shown for every week. RT01 + RT02 = LG05 | "—" → 0.96% / 4.09% |
| LG09 RASR | Delivered after a re-attempt ÷ all attempted AWBs | 77.8% → 6.9% |
| RE01 / RE02 | Same order-to-order map as the dashboard's Sales → D2C → Return Analysis page: lines of the week's orders (sales fact table, by order date) whose final status is CIR. CIR % = their value (incl. GST) ÷ value of all the week's lines. COD (incl. PPCOD) / Prepaid split, plus the page's Qty view as a sub-row | Was requests ÷ AWBs delivered (4.87%). Now 4-wk 6.06%, W-2 5.86%, W-1 4.08% (still filling in) |
| EX01 / EX02 | Same, status Exchange | 4-wk 6.82%, W-2 5.92%, W-1 4.19% (still filling in); qty 8.42% / 7.67% / 5.44% |
| RE02.1 (cohort) | Removed: the main CIR row is now order-based | – |
| RV01 | By request date (pickup workload): D2C orders, one request per order and type | 5,834 → 5,247 |
| RV01.3 | Cancelled before pickup = Clickpost status Cancelled **and** no pickup date | 477 → 395 |
| RV02 | Picked up ÷ all requests of the week (cancelled included), shown live | 97.1% → 89.3% |
| RV03 / RV05 / EF04 | Shown in days | – |
| CS05.1 / CS06.1 | Medians in seconds / minutes (they were showing 0.0 hrs) | 1 sec / 14.9 min |
| CS09.1, CS11, CS11.2, CS16.3 | Shown in days | – |
| CS07–CS10 | Call data starts 1 Oct. A period with at least a week of call data uses the days it has; with less, it shows "—". The 4-wk window (7 Sep – 4 Oct) has only 1–4 Oct, so it stays "—"; W-3 onwards is filled | – |

Corrections already made earlier on 30 Oct are still in, marked in the Note column: LG08 FASR, CS05/CS06, CS08 and CS12.

## Answers to the review questions

- **Is exchange % inflated by duplicates?** No. Each order line has one final status (Delivered, Exchange, CIR, RTO, Cancelled …), and the `_EX` replacement orders are excluded, the same as on the Return Analysis page. So nothing is counted twice.
- **When are CIR / exchange final?** The Return Analysis page treats orders under 14 days old as provisional, and the Note column flags the same. W-1 (19–25 Oct) is not final until 8 Nov. Returns can arrive a little later still, so recent weeks may creep up for a few more days.
- **COD vs prepaid returns:** COD orders return far less (CIR 3.6% vs 6.8% prepaid in W-2, revenue). COD customers tend to refuse at the door, which shows up as RTO instead.
- **RVP rows (RV01–RV05) stay by request date:** they measure the pickup work done in the week, so they don't match RE01 / EX01, which are by order date.

## Things to know when reading it

- **Still-maturing rows:** recent weeks keep moving for CIR / exchange, LG05, RT01/RT02, RV02, OP07–OP09 and the support close times. The Note column says so.
- **Call rows, W-3:** W-3 (5–11 Oct) includes 5 Oct, when about 70% of calls were abandoned (the first working day after a holiday and a Sunday), so W-3 abandonment (41%) is high.
- **W0 COD split:** the payment table loads less often than the order feed. Orders it doesn't have yet count as prepaid, and the Note column shows how many.
- **"—" in W0 for CS12 and CS16.3:** no W0 ticket is 5 days old yet, and no W0 CXO ticket is resolved yet.
- **Known limits:**
  - LG06/LG07: EDD gets overwritten by couriers, so these can't be rerun later.
  - EF04: not reproduced against the 27-Oct report (about 10% higher).
  - OP04: a proxy.

## Files

- `scripts/wbr/build.mjs`: runs everything. It holds the row layout, units, the column M text and the checks. The checks include: the COD and Prepaid CIR / exchange numerators and denominators add up to the total row, and the cancellation-timing shares sum to 100%.
- `scripts/wbr/ops.mjs`, `logistics.mjs`, `returns.mjs`, `support.mjs`: one module per section. `--fixes` selects the definitions above. Without it, the modules reproduce the 27-Oct report, which `check_*.mjs` compares row by row.
- `scripts/wbr/write_workbook.py`: writes the sheet using your original file's styles.
- `wbr_data/`: the JSON behind each report.
