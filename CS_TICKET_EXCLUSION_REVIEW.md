# Freshdesk tickets in the WBR: what we exclude, and what to confirm

> **Status 4 Nov (applied in the WBR):**
> - "Tickets created" = parent + standalone (customer) tickets. Child tickets are out of the total and kept only for MCR / FCR and child TTR.
> - Exclusions A, C, D and E are applied. CXO-stage tickets are never excluded as "system".
> - Unique customers leave out @myfrido.com / @frido.com agents.
> - F (repeat tickets) and G (ad comments) stay counted for now.
>
> W-1 (26 Oct – 1 Nov): tickets created 21,874 → 13,691; unique customers 12,917 → 10,850.

**For:** CS Manager · **From:** Suraj (MIS) · **Date:** 4 Nov 2026
**Weeks reviewed:** W-2 = 19–25 Oct, W-1 = 26 Oct – 1 Nov (tickets by created date, Junk excluded)

The WBR's "Tickets created" is the base for every support metric: unique customers, contact rate, response times, resolution times, closed beyond 5 days, MCR/FCR, CXO and tickets closed. Anything in the base that isn't a customer contact distorts all of them. Please confirm each item below (**Yes / No / Change**).

## 1. Already excluded (your list, live from the 4-Nov WBR)

| Excluded | W-2 | W-1 |
|---|---|---|
| Miscellaneous/Others › Others › Other | 2,010 | 1,732 |
| Group "Outside Hours Of Operations", no disposition | 1,086 | 1,705 |
| Miscellaneous/Others › Incomplete conversation › Call dropped | 719 | 704 |
| Disposition "Outside Hours Of Operation" | 1,039 | 135 |
| Miscellaneous/Others › Incomplete conversation › Spam call | 35 | 51 |
| Disposition SPAM / Call Drop | 0 | 0 |
| Group "Outside Hours Of Operations" with a real disposition | 1 | 21 |
| **Total excluded** | **4,890** | **4,348** |
| **Tickets created after exclusion** | **22,810** | **21,874** |

**To confirm (1a):** the last row is mostly "Where is my order? › EDD Shared" (18 in W-1). They're excluded because the whole "Outside Hours" group is excluded. Should tickets in that group that have a real disposition be counted?

## 2. Proposed additional exclusions (found in the data review)

Each ticket is counted once, in the first row it fits.

| # | Ticket type | How we identify it | W-2 | W-1 | Recommendation |
|---|---|---|---|---|---|
| A | **Outbound call tickets** (agent-initiated) | Subject "Manual dialing ticket for agent …" (mainly CS Voice – Outbound Only, Backend-Outbound Call). Includes Outbound Call › RNA / NSZ / UNF / Customer busy, proactive feedback and delay calls | 3,840 | 2,989 | Exclude from "Tickets created"; show as a separate "Outbound call tickets" row |
| B | **Child tickets** (internal follow-ups to warehouse / backend teams) | Association = Child. 99.97% are raised by an agent or the placeholder contact xyz@frido.com, not by a customer | 4,892 | 4,916 | Exclude from "Tickets created"; keep the count as internal workload and keep MCR / FCR as now |
| C | **Miscellaneous noise** | Misc/Others › Incomplete conversation › Duplicate or merged ticket; › Not a Frido customer (Collaboration, Job/vendor enquiry, Wrong number); › Social Media › Opening/Greeting/Acknowledgement; › Abusive contact | 170 | 225 | Exclude |
| D | **Ticket Type "Call Drop" / "Spam"** not caught above | Freshdesk Type field = Call Drop or Spam | 28 | 29 | Exclude |
| E | **Internal / system emails** | Requester is a Frido mailbox: "archive mailbox is almost full", "Test Mail", internally forwarded escalations | 37 | 36 | Exclude system mails only; keep forwarded CXO / CEO escalations |
| | **Tickets created if A–E are approved** | | **≈ 13,840** | **≈ 13,680** | |

Note on D: about 1,600 tickets over the two weeks have Type = Call Drop. Almost all of them are outbound calls, so A already covers them.

## 3. Points to decide (not exclusions yet)

| # | Observation | W-2 + W-1 | Question |
|---|---|---|---|
| F | **Repeat tickets:** the same customer, same day, same disposition, mostly repeat phone calls (each call creates a ticket) | ≈ 2,900 extra tickets (≈ 1,450 a week) | Count each as a contact (current), or count one per customer per day per issue? "Unique customers" already removes them. |
| G | **Ad comments:** Facebook / Instagram "Commented on a sponsored post", mostly Product/General Enquiry › Product Information | 1,669 | These are pre-sales enquiries on ads. Count them in "Tickets created", or report them separately as social pre-sales? |

## 4. Checked and fine (no change)

- **Greeting-only chats** ("Hi", "Hello": ~6,000): agents gave them proper dispositions (WISMO, exchange, return …), so they're real contacts.
- **Blank disposition** (66): mostly tickets still open; they'll be tagged.
- **Tickets with no customer identity:** 7, which is negligible.
- **Call metrics** (Ozonetel ASA, abandonment, AHT) come from the call system, not tickets, so they're not affected.

## Needed from CS

1. Yes / No on **1a** and on **A–E** (and any change to the identification rules).
2. A decision on **F** and **G**.
3. Any other disposition, group or tag your team treats as non-customer that isn't listed here.

Once confirmed, the WBR will be regenerated with the agreed rules. The excluded count stays visible every week (row CS01.4), so the base is transparent.
