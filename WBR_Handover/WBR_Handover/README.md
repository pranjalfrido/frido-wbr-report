# Weekly Business Review (WBR): end-to-end guide

The WBR is one Excel workbook covering D2C **Operations, Logistics, Returns and Customer Support**. Columns: **4-wk avg | W-3 | W-2 | W-1 | W0 so far**. W-1 is the week being reviewed. Every number is computed from BigQuery (project `frido-429506`) by the scripts in this folder.

This guide covers setup, running the report by hand, how it works, and how to schedule it as a weekly email.

---

## 1. Folder contents

| Path | What it is |
|---|---|
| `scripts/wbr/build.mjs` | **Entry point.** Works out the weeks from the cut-off, runs the 4 section modules, holds the row layout (labels, units, "How it's calculated" text, notes), runs the consistency checks, saves the JSON and calls the Excel writer. |
| `scripts/wbr/ops.mjs` | Operations rows `OP*`, `CN*`: orders, single / multi-item, split %, OOS proxy, processing and fulfilment TATs, cancellations. |
| `scripts/wbr/logistics.mjs` | Logistics rows `LG*`, `RT*`: shipments, delivered %, pickup and transit TATs, RTO % and splits, EDD breach, FASR / RASR, NDR. |
| `scripts/wbr/returns.mjs` | Returns rows `RE*`, `EX*`, `RV*`, `RF*`, `EF*`: CIR and Exchange %, the CIR pickup / refund funnel, reverse pickups, refund within 1 day, exchange forward shipments. |
| `scripts/wbr/support.mjs` | Support rows `CS*`: ticket base and exclusions, unique customers, interactions, reopens, FRT by channel, TTR, child TTR by team, MCR / FCR, CXO, throughput; calls (ASA, abandonment, AHT, ACW). |
| `scripts/wbr/_q.mjs` | BigQuery connection (reads the key from `SA_KEY_PATH`). |
| `scripts/wbr/write_workbook.py` | Writes the `.xlsx` from the JSON, styled like the template. |
| `WBR_2026-10-19_to_2026-10-25 1 (1).xlsx` | **Style template** used by `write_workbook.py`. Keep this exact name, in this exact place. |
| `scripts/send_email.py` | Emails the workbook with a short headline table. Skips the send if any check failed. |
| `scheduling/run_weekly.ps1` | One-command weekly run on Windows: build, then email. Used by Task Scheduler. |
| `scheduling/github-actions-wbr-weekly.yml` | The same weekly run as a GitHub Actions workflow. |
| `.env.example` | Settings template: key path, SMTP details, recipients. |
| `docs/WBR_UPDATE_NOTES.md` | Every change made to the report so far (30 Oct, 4 Nov), with old → new values and caveats. |
| `docs/CS_TICKET_EXCLUSION_REVIEW.md` | Which Freshdesk tickets are excluded and why. Sent to the CS manager for sign-off. |
| `reference/cs_dashboard_unified.sql` | The dashboard's CS query. The WBR's FRT method (business hours, first real-agent reply) copies it. |
| `latest_report/` | The last report sent (W-1 = 26 Oct – 1 Nov, cut-off 4 Nov 14:14 IST), its JSON, and a child-ticket TTR sample for CS to check. |
| `reports/`, `wbr_data/` | Filled by each run: the workbook, a run log, the email preview and the JSON. Not part of the code. |

There are no separate `.sql` files: each module writes its BigQuery SQL inline. Search for `` q(` `` inside a module to find its queries.

---

## 2. One-time setup

1. **Install Node.js 20 or newer** and **Python 3.10 or newer**.
2. **Install the packages**, in this folder:
   ```
   npm install
   pip install -r requirements.txt
   ```
3. **Get the BigQuery key.** You need a service-account key JSON for project `frido-429506`, with BigQuery Job User and read access to the datasets in section 5.
   - Keep it **outside** this folder, for example `C:\keys\sa_key.json`.
   - Never email, commit or copy it into shared folders.
4. **Create `.env`.** Copy `.env.example` to `.env` and fill in `SA_KEY_PATH` and the email settings (section 7).
5. **Test run.** In PowerShell, from this folder:
   ```
   powershell -ExecutionPolicy Bypass -File scheduling\run_weekly.ps1 -DryRun
   ```
   - It takes about 2 minutes and should end with `Checks: N of N pass` and a "Dry run" line. Nothing is emailed.
   - Open `reports\WBR_…xlsx` and `reports\email_preview.html` to check them.

---

## 3. Running the report by hand

```
set SA_KEY_PATH=C:\keys\sa_key.json          (PowerShell: $env:SA_KEY_PATH = 'C:\keys\sa_key.json')
node scripts/wbr/build.mjs --fixes --cutoff "2026-11-10 10:00:00"
```

- **`--fixes` is required.** It gives the current, corrected definitions. Without it you get the old 27-Oct definitions, kept only for comparison.
- **`--cutoff`** is an IST date and time. If you leave it out, the cut-off is now.
- **`--out file.xlsx`** is optional. By default the workbook is saved in this folder as `WBR_<W-1 start>_to_<W-1 end>_asof_<cut-off date>.xlsx`.
- The JSON with every value, numerator, denominator and check goes to `wbr_data/`.

To email a report you already built: `python scripts/send_email.py --xlsx <file> --json <file>`. Add `--dry-run` to only write the preview.

---

## 4. How it works, end to end

```
cut-off (IST) ──► build.mjs works out the weeks
                    │
                    ├─ for each period (4-wk, W-3, W-2, W-1, W0):
                    │     ops.compute + logistics.compute       (parallel)
                    │     returns.compute + support.compute     (parallel; they use the order count from ops)
                    │        └─ each module runs BigQuery SQL and returns
                    │           { key: { value, num, den, matureShare } }
                    ├─ unit conversion (hours → days / minutes / seconds per row)
                    ├─ LAYOUT: label, unit, "How it's calculated" text per row
                    ├─ consistency checks (totals = parts, value = num ÷ den)
                    ├─ wbr_data/wbr_….json
                    └─ write_workbook.py ──► WBR_….xlsx ──► send_email.py ──► inbox
```

### Periods

- Weeks run Monday to Sunday, IST.
- **W0** is the week that contains the cut-off, up to the cut-off.
- **W-1, W-2 and W-3** are the three full weeks before W0.
- **4-wk** is the four weeks before W-3, pooled:
  - count rows show the average per week;
  - rate and time rows are computed over all 4 weeks together.

### Cut-off emulation

Every event after the cut-off is ignored: deliveries, RTO marks, pickups, refunds, ticket closes, replies and so on. The numbers show what was known at the cut-off.

- Running at the same cut-off later still gives *slightly* different numbers. Source tables keep updating rows: late Shopify syncs, payment-type fixes, Freshdesk edits.
- **EDD rows (LG06, LG07, RT03) can't be re-run correctly later.** Couriers overwrite the EDD. So run the report on schedule; don't rebuild old weeks.

### Maturity

Recent weeks are incomplete for rows that need time to happen: delivered %, RTO %, pickups, refunds, TTR.

- These rows say "still maturing" or "live" in the notes column.
- Rows with a minimum age, such as "≥ 5 days before the cut-off", only count orders or tickets old enough.

### Checks

`build.mjs` checks every period. For example:
- OP01 = COD + Prepaid;
- CS01 = Parent + Standalone;
- RT01 + RT02 = LG05;
- RE05.1 numerator = Prepaid + COD numerators;
- every value = num ÷ den.

The sheet's last block lists them. `send_email.py` **won't send** if any check fails, and alerts `MAIL_ALERT_TO` instead.

### Where to read each rule

- **Column M** ("How it's calculated") of the workbook explains every row in plain words.
- **The comment block at the top of each module** gives the exact technical definition: source columns, time zones, cut-off handling.
- **`docs/WBR_UPDATE_NOTES.md`** explains why each rule is the way it is.

---

## 5. Data sources (all in BigQuery project `frido-429506`)

| Section | Tables | Key rules |
|---|---|---|
| Operations | `Frido_BigQuery.Frido_Shopify_orders`, `production.fact_shopify_myfrido_mobility_all_orders` (payment type), `production.Clickpost_Shipment_Tracking_Report` (forward AWBs) | D2C base: MyFrido Shopify, India; no test, ₹0, POS (Retail Store) or `_EX` exchange-replacement orders. Order time in IST. Items per order = paid, shippable line quantities (₹0 gift lines excluded). Split % = multi-item orders shipped in 2+ live AWBs ÷ multi-item orders with a live AWB; reshipments after an RTO / Lost AWB don't count. |
| Logistics | `production.Clickpost_Shipment_Tracking_Report` (shipment_type Forward, channel SHOPIFY) | By AWB creation date. Clickpost `created_at` is UTC; `delivery_date`, `pickup_date` and `rto_mark_date` are IST. Most rates use non-cancelled ("live") AWBs as the base. |
| Returns | `production.fact_all_platform_sales_report` (order-to-order map: Order_Status CIR / Exchange / Delivered …), `production.stg_clickpost_returns_exchange` (requests, `refund_processed_on`, which is UTC), Clickpost Reverse AWBs, Shopify `refunds` | CIR % / Exchange % = revenue (incl. GST) of the week's order lines by final status, as on the dashboard's Return Analysis page. RE04 / RE05 follow the **same CIR orders** to pickup and refund (refund = Clickpost refund date **or** Shopify refund). Request-based rows (RV, RF) are by request date. |
| Support (tickets) | `Frido_BigQuery.Frido_freshdesk_unified`, `Frido_freshdesk_tickets` (state at the cut-off), `Frido_freshdesk_conversations`, `Frido_freshdesk_agents` | **Base = customer tickets: Parent + Standalone.** Child tickets are counted separately, used only for MCR / FCR and child TTR. Excluded (rules in `support.mjs`, `EXCL_REASON`): Junk; the CS team's list (Outside Hours group, SPAM, Call Drop, Misc › Others › Other, Misc › Incomplete conversation › Call dropped / Spam call); outbound call tickets; Misc noise; Type Call Drop / Spam; internal / system emails (CXO escalations kept). Unique customers leave out @myfrido.com / @frido.com. FRT = creation → first reply by a real agent, business hours only (10:00–19:00, social 08:00–22:00 IST), for WhatsApp, Social, Email and Portal / other. Interactions = customer messages only (opening + replies) ÷ tickets. TTR = created → closed. |
| Support (calls) | `frido_big_query.frido_ozonetel_cdr_detailed` | Inbound calls, test line excluded. ASA, abandonment, AHT (talk + hold + wrap-up), ACW. |

---

## 6. Changing the report

| To change | Edit |
|---|---|
| A label, its unit, or the "How it's calculated" text | `LAYOUT` in `build.mjs` (search for the row id, e.g. `'RE05'`) |
| How a number is calculated | The section module that computes that key (`OP`, `CN` → ops; `LG`, `RT` → logistics; `RE`, `EX`, `RV`, `RF`, `EF` → returns; `CS` → support) |
| The notes column | `ROW_NOTES` / `FIX_NOTES` in `build.mjs` |
| A new total = parts check | `SUMS` / `PARTS` in `build.mjs` |
| Which rows appear in the email body | `HEADLINE` in `scripts/send_email.py` |
| Recipients or SMTP | `.env` (Windows) or repo secrets (GitHub) |

After any change:
1. Run a dry run and check that all checks pass.
2. Compare W-1 with the previous report.
3. Add a line to `docs/WBR_UPDATE_NOTES.md`.

---

## 7. Scheduling the weekly email

**Suggested time: Monday 10:00 IST.** W-1 is then the week that just ended (Mon–Sun). Change the time if the review meeting needs another day.

### Email account

`send_email.py` uses ordinary SMTP. Ask IT for a mailbox that is allowed to send by SMTP, for example `reports@myfrido.com`:

- **Microsoft 365:** `SMTP_HOST=smtp.office365.com`, `SMTP_PORT=587`. "Authenticated SMTP" must be enabled for that mailbox in the M365 admin centre. If MFA is on, use an app password.
- **Google Workspace:** `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`. Use an app password (needs 2-step verification on the account).

Put the details and the recipient list in `.env`. For GitHub, put them in repo secrets.

### Option A: Windows Task Scheduler

Use this on a PC or server that is on every Monday morning.

1. Finish the setup in section 2, with the email settings filled in.
2. Run `scheduling\run_weekly.ps1` once **without** `-DryRun` and send it to yourself first: put only your own address in `MAIL_TO`.
3. Create the task. In PowerShell (as yourself), replacing the path:
   ```
   schtasks /Create /TN "WBR weekly email" /SC WEEKLY /D MON /ST 10:00 ^
     /TR "powershell -ExecutionPolicy Bypass -File \"C:\path\to\WBR_Handover\scheduling\run_weekly.ps1\""
   ```
   - The time is the PC's local time. Use 10:00 if the PC is set to IST.
   - In Task Scheduler, tick "Run whether user is logged on or not" and "Wake the computer to run this task".
4. Each run writes `reports\run_<date>.log`. Check it if the email doesn't arrive.

### Option B: GitHub Actions

Use this if you'd rather not depend on a PC being on.

1. Put this folder in a **private** GitHub repo.
2. Copy `scheduling/github-actions-wbr-weekly.yml` to `.github/workflows/wbr-weekly.yml`, and set `WBR_DIR` to this folder's path in the repo.
3. In the repo, open Settings → Secrets and variables → Actions and add these secrets:
   - `GCP_SA_KEY`: the full key JSON text;
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`;
   - `MAIL_FROM`, `MAIL_TO`, `MAIL_CC`, `MAIL_ALERT_TO`.
4. Open Actions → "WBR weekly email" → **Run workflow** to test it.
5. After that it runs every Monday 10:00 IST (cron `30 4 * * 1`, which is UTC).
   - GitHub may start scheduled runs a few minutes late.
   - Each run keeps the workbook and JSON as a downloadable artifact for 90 days.

---

## 8. Good to know

- **Run time and cost.** About 2 minutes per run. Each query is capped at 30 GB scanned (`_q.mjs`). Data is read only; nothing is written to BigQuery.
- **Freshdesk ticket state at the cut-off** comes from the `Frido_freshdesk_tickets` sync table. A ticket edited after the cut-off may show its newer state.
- **Auto-close inflates TTR.** About 42% of tickets are closed automatically ~48 h after being resolved, so created → closed TTR includes that wait. Switching TTR to "created → resolved, else closed" is an open decision.
- **Open items, not yet decided:**
  - CS manager's sign-off on the ticket exclusions (`docs/CS_TICKET_EXCLUSION_REVIEW.md`);
  - whether repeat tickets and ad comments stay counted;
  - the TTR basis above.
- **Prepaid cancelled / RTO refund rows** were discussed but are **not** in the report yet.
- **Security:**
  - Never put the key or `.env` in this folder when sharing it.
  - `.gitignore` already excludes `sa_key.json`, `.env`, `reports/` and `wbr_data/`.

Owner of the logic so far: Suraj (MIS). See `docs/WBR_UPDATE_NOTES.md` for the history.
