# Campaign approval → month content approval → scheduling (design, 1 Jan 2027)

Vama, 1 Jan 2027: "when i approve a campaign get the content approved from me and then schedule the emails for that
month". Memory: feedback_campaign_approval_schedule_month.md. Builds on MARKETING_REQUESTS.md (the Ask-Claude buttons).

## What she sees

1. **Campaigns → Waiting for your OK**: one card per campaign drafted on 29 Dec (israel-after, kk-general, gulf-trip,
   pharma-lab, africa-partners, vietnam; kk-star shows as approved). Each card: who it is for (lists, how many with an
   email), goal, the touches with dates, a "Read the emails" fold with each touch's text as approved-for-review on
   29 Dec. Buttons **Approve this campaign** / **Not now** (an Ask-Claude request, action `campaign_approve`).
2. After she approves a campaign, Claude prepares **that month's emails exactly as they will go** and they appear as a
   month card: **"<Campaign>: <Month YYYY> emails"** (waiting for your OK): every touch, a person picker showing each
   person's exact email (subject, text with bold, the photo as a thumbnail), its date and time (IST and their local
   time), per-day counts, totals. Buttons **Approve content and schedule** / **Ask for changes** (note) / later
   **Withdraw approval**. Same exact-content rule as social posts: her OK is tied to what she saw.
3. After her OK: **scheduling progress**: "First emails: 48 of 60 scheduled in Gmail · Follow-ups: scheduled the day
   before each is due · 3 stopped (replied / bounced)". Per person: scheduled / sent / stopped.
4. Around the 25th of each month, the next month's emails for every running campaign come back as a new month card
   for her OK.
5. Today → Needs you: "N campaigns waiting for your OK" and "<Campaign> <Month> emails waiting for your OK".

## The two facts that shape it (explain them to her in plain words)

- **Follow-ups are replies in the same email thread**, so they can only be drafted after the earlier email has really
  gone, and they must stop if the person replies, bounces or says no. So: first emails are scheduled ahead; each
  follow-up is drafted and scheduled the day before it is due, word for word from the approved content.
- **Gmail holds about 100 scheduled emails at a time** (everything, including anything she schedules herself). The
  scheduler keeps 10 spare and tops up every weekday as earlier ones go out.

## Limits the month plan must obey (the capacity calculator enforces them)

- At most **20 new first emails and 40 emails in total per send day**, across ALL campaigns including kk-star
  (kk-star's committed days come from data/outreach/kk_star.json `schedule`; its touch 6/7 count towards the 40).
- Days: weekdays; Israel and the Gulf work Sun–Thu, so for those lists Sunday is a send day and Friday/Saturday are not.
  Never 14, 15 or 26 Jan 2027 (quiet days). Vietnam: nothing 1–14 Feb (Tet). Each campaign's own rules from its plan
  (exclusions such as Sapac and A.A.A. Tassa; Sun–Thu for Israel; trip wording).
- Send times: **local mid-morning** for first emails (India 10:30 IST; Oman 10:30–12:00 IST; Qatar/Saudi/UAE
  11:30–13:00 IST; Israel 12:30–14:00 IST; Vietnam 07:00–08:30 IST; Zambia/South Africa 12:30–14:00 IST; Australia
  05:00 IST). Follow-ups: the next free slot after the 11:30 Gmail run on their day (same-day 14:30 IST slot, local
  equivalents) — shown to her as the planned time.
- Every email: 50–90 words, bold 5–7 phrases, ONE product photo from phe-claude-code/output/ whose name matches the
  product, one link, includeSignature, facts only (no band/nozzle heaters except the Israel spares rows the plan allows,
  no prices, no lead times, no customer names; ISO 9001:2015 and CE only in the exact words).
- WhatsApp touches in a campaign are shown in the month view for information ("sent by hand / in your WhatsApp
  sittings"); this flow schedules **emails only**. Cold WhatsApp stays stopped.

## Data

- **Campaign definitions** (durable copy made 1 Jan): phe-claude-code/data/outreach/campaigns_2027/campaigns_ordered.json
  (+ meta.json, approval_page.html). New: data/outreach/campaign_proposals.json — one entry per campaign: key, name,
  lists (app segments), people/with-email counts, goal, touches (n, channel, date rule, subject, purpose, photo),
  status proposed | approved | not_now, approved_on, source. Pushed as snapshot key `campaign_proposals`.
- **Per-row personal fields**: data/outreach/campaign_months/<campaign>.fields.json — written by Claude once per
  campaign from the app DB lists (first name only when the address is the person's own, short company, what they build,
  product phrase, variant group such as OEM / distributor / spares). Reviewed by her through the month view.
- **Month file**: data/outreach/campaign_months/<campaign>__<YYYY-MM>.json, built by a deterministic renderer from the
  approved templates + fields + capacity (same inputs → same output, so hashes are stable). Items:
  `{id, campaign, month, prospect_id, segment, company, to, touch, kind:'first'|'followup', thread_of, subject, html,
    text, bold:[...], photo:{file, sha256}, send_at (IST ISO), local_label, country}`; plus `photos` (sha256 → small
  JPEG thumbnail as data URL for the dashboard), per-day counts, totals.
- **Table campaign_months** (server/src/db/index.js, end of initDB, idempotent, no FKs, RLS on):
  `month_key TEXT PK ('<campaign>__<YYYY-MM>'), campaign TEXT, month TEXT, title TEXT, plan JSONB, plan_hash TEXT,
   item_hashes JSONB ({item_id: sha256}), status TEXT (draft|approved|changes_requested), approved_hash TEXT,
   approved_item_hashes JSONB, approved_by INT, approved_at TIMESTAMPTZ, change_note TEXT, change_by INT,
   change_at TIMESTAMPTZ, results JSONB ({item_id: {state: scheduled|sent|stopped|cancelled|failed, at, note}} +
   gmail_scheduled_now), updated_at TIMESTAMPTZ`.
- **Approval rule**: approve sends the plan_hash the page showed (409 if it changed). It stores approved_hash and copies
  item_hashes → approved_item_hashes. An item may be scheduled only if its current hash is in approved_item_hashes and
  the approver is the owner. Items that DROP OUT (reply, bounce, became a customer, stopped) do not clear the approval;
  any ADDED or CHANGED item shows "N emails changed since your OK" and needs a fresh OK before it can be scheduled.

## Server (new router file server/src/routes/marketing/campaignMonths.js; campaigns.js stays read-only)

- `GET /api/marketing/campaign-months` → list (no plan bodies): key, campaign, month, title, status, counts,
  approved/changed counts, results summary.
- `GET /api/marketing/campaign-months/:key` → full plan + hashes + results.
- `POST …/:key/approve {hash}` (owner; 409 if plan_hash ≠ hash) · `POST …/:key/unapprove` · `POST …/:key/changes {note ≤ 2000}`.
- Registry: new action **`campaign_approve`** (target `{campaign}`, decision approve | not_now; facts from snapshot
  `campaign_proposals`; summary e.g. "Mark Pharma & Lab approved and prepare its January emails, exactly as they would
  go, for your OK here. Nothing is sent or scheduled until you approve that content.").

## Mac

- `scripts/outreach/campaign_month/capacity.cjs` — room per send day (new / total) after kk-star and approved months;
  `--month 2027-01` prints the table.
- `scripts/outreach/campaign_month/render_month.cjs <campaign> <YYYY-MM>` — deterministic renderer → month file.
- `scripts/outreach/campaign_month/month_sync.cjs` — `push <key>` (like social sync_plan: upsert; changed items →
  status draft), `--check <key> <item_id>` → {approved:true|false}, `--notes`, `results <key> <results-json-file>`;
  added 1 Jan 2027: `sent`, `stop` (all months), `take-out`, `pull`, `mark … cancelled --redo` (see As built).
- `scripts/outreach/campaign_month/CAMPAIGN_MONTH.md` — instructions: preparing a month (run by the dashboard-requests
  agent on `campaign_approve`, and on the 25th for next month), handling "Ask for changes" notes (redo only the emails
  her note is about; scheduled ones it changes are taken out of Gmail first; changed emails come back for her OK, the
  rest keep it; never send), and the scheduling top-up below.
- **Scheduling = the phe-gmail-outreach agent** (it has Gmail + Claude in Chrome and the Schedule-send procedure).
  New step after kk-star each weekday run: for every approved month (catch-up first: sent / replied / bounced →
  results; a stopped person's still-scheduled emails → Chrome "Cancel send", recorded; if that fails, tell her):
  (1) first emails with send_at in the next 7 days, in date order, while Gmail Scheduled < 90; (2) follow-ups whose
  earlier email is SENT and whose send_at is tomorrow or today-after-14:00, as replies in the thread; every draft
  created word for word from the item's html + photo (create_draft, htmlBody, includeSignature), then Schedule send at
  the item's send_at; verify in:scheduled; record per item. Never change a word; an item that cannot go exactly as
  approved is left and reported. The doc changes are STAGED (GMAIL_OUTREACH_AGENT.next.md, SKILL.next.md) and applied
  only at go-live after her yes.

## Dashboard (client/src/marketing)

- Campaigns: new first tab **Waiting for your OK** (`?view=ok`): campaign cards + month cards + progress. Reuse the
  stall ★ "The messages" pieces (MessagesGate/TouchMessageCard/PersonPicker/EmailBox/MessageText/DayChips/
  TimelineStrip/SentEachDay) through a keyed twin of useStallMessages, and the social WeekCard hash pattern for the
  buttons. Photos as thumbnails (data URLs from the plan's `photos`). Times shown IST + local.
- Today: two Needs-you lines (campaigns waiting; month content waiting).
- Wording: replace "approve a campaign … in a chat with Claude" (Campaigns.jsx, GmailOutreach.jsx, OtherLists.jsx,
  gmail/data.js) with "approve it under Campaigns → Waiting for your OK".

## As built (1 Jan 2027)

- **API field names.** List `GET /api/marketing/campaign-months` → `{ months: [row], gmail: { scheduled_now, checked_at, holds: 100, keep_free: 10 } }`;
  row = `month_key, campaign, month, title, status, plan_hash, state (waiting | changed | approved | changes_requested | empty),
  needs_ok, approved, counts { items, first, followup, people, days (send days), from, to, touches[] }, approved_items,
  changed_since_ok, dropped_since_ok (both null before any OK), missing_hashes, results_summary { scheduled, sent, stopped,
  cancelled, failed, other, total, first_total, first_<state>…, followup_total, followup_<state>… }, gmail_scheduled_now,
  gmail_checked_at, approved_at, approved_by, approved_by_owner, change_note, change_at, change_by, updated_at,
  blockers { count, left_out }` (no plan bodies, no addresses; `blockers` comes from `plan.blockers` / `plan.totals.left_out`
  in SQL, so the month card shows "2 things block some emails" without opening the month). Detail `GET /:key` adds `plan, item_hashes, approved_hash, approved_item_hashes, results` (the column
  as stored) and `changed_items`. Before the table exists: list `{ months: [] , note }`, detail 404, POSTs 503.
- **Approved** = every current email has `approved_item_hashes[id] === item_hashes[id]`, the approver is the owner, and the
  status is not changes_requested (server summary and Mac `month_sync.cjs --check` use the same rule). Approve with a stale
  hash → 409, and the UPDATE is pinned to the hash (`WHERE plan_hash = $2`), so a push landing mid-approve approves nothing.
- **"Ask for changes" (fix of 1 Jan 2027)** pauses the month (status changes_requested: the Gmail agent schedules nothing new
  from it) but keeps her OK on each email. Emails already sent stay. An email her note changes that is already in Gmail →
  Scheduled is flagged by the requests agent (`month_sync.cjs take-out` → `results[id].take_out`); the Gmail agent runs Chrome
  "Cancel send" and records `cancelled` with `redo: true` (taken out for her changes, not a stop; the dashboard shows
  "Taken out for your changes: comes back for your OK"). The redo push keeps her OK on every unchanged email (status
  `approved` again if nothing needs an OK, else `draft`); changed or added emails need a fresh OK.
- **Emails in Gmail never move.** render_month.cjs reads `<key>.results.json` (written by month_sync.cjs; `pull` refreshes
  it) and keeps every email that is scheduled, sent, stopped, or cancelled without redo exactly as it was (same id, day, time,
  words, photo, so the same hash). It counts them once, and re-places only emails not scheduled yet. `push` refuses a month
  that would change or drop one. Capacity counts only emails that still go (not stopped, not cancelled).
- **Sent and stopped in the app.** `month_sync.cjs sent <key> <item_id> <messageId> <threadId> <at>` records the email and,
  like `record.cjs sent`, adds a `prospect_touches` row (`<campaign>-t<n>`, email) and moves New / In Zoho list to Contacted
  (`prospect_status_log`). `month_sync.cjs stop <key> <prospect_id> "<reason>"` stops the person in every month in the app
  that has them and lists their scheduled emails to cancel. Like the replies agent, it never sets the app status itself: it
  returns `suggest_status` (replied / not_interested / skip) for her yes.
- **Titles** everywhere: "<Campaign>: <Month YYYY> emails". The approve summary says "N people with an email (of M on the
  lists)". The renderer accepts only "ISO 9001:2015", "CE marking" and "CE marked".
- **Month file** (render_month.cjs): items as in Data above; plus `title, campaign_name, campaign_status, rules {limits,
  campaign_new_per_day, campaign_total_per_day, quiet_days, first_email_times_ist, followup_times_ist}, source, totals, days
  [{date, first, followup, total}], blockers [{touch, what, text, items?}], notes [{touch, text}], excluded,
  carried_to_next_month, starting_later, info_touches, capacity_used_before, photos {sha256: data URL ≤ 25 KB}`.
  `results` (written by month_sync.cjs) = `{ <item_id>: { state, at, note?, draft_id?, message_id?, thread_id?, redo? (only
  with cancelled), take_out? (only with scheduled) }, gmail_scheduled_now: { count, at } }`.
- **Snapshot** `campaign_proposals` (MARKETING_SNAPSHOTS.md). The `campaign_approve` summary names the lists by their
  names and the month to prepare (the later of the campaign's start month and this month).
- **Go-live, in this order, each after her yes:** deploy the app (the table is created at start-up, at the end of initDB);
  check `node month_sync.cjs todo` says `table_missing: false`; create the scheduled task `phe-dashboard-requests`
  (SCHEDULED_TASK_PROMPT.md); apply the staged Gmail docs (`GMAIL_OUTREACH_AGENT.next.md` → `.md`,
  `phe-gmail-outreach/SKILL.next.md` → `SKILL.md`, backups first). Until the Gmail docs are applied, an approved month is
  never scheduled.
