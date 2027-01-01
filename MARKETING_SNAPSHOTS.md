# Marketing snapshots (Mac-side figures)

Some figures for the `/marketing` dashboard exist only as files on Vama's Mac: agent state and logs, SEO snapshots, and the Claude app's list of scheduled tasks. A Mac script copies a summary of them into the production table `marketing_snapshots` every 30 minutes (launchd).

> **31 Dec 2026:** the launchd job is not loaded yet (`launchctl list` shows only `com.phe.backup*`), so the snapshots change only when someone runs the script. The amber "may be old" note will show after 3 hours.

- **Script:** `/Users/vamashah/Desktop/Clients - AHM/phe-claude-code/scripts/marketing/push_snapshot.cjs`
  - `node push_snapshot.cjs` writes to the live database.
  - `node push_snapshot.cjs --dry` prints each key's size and a sample, and writes nothing.
  - `node push_snapshot.cjs --dry --show=<key>` prints one key in full, and writes nothing.
  - Tests only: `PUSH_TEST_OUTREACH=<a copy of data/outreach> PUSH_FAKE_NOW=<ISO> node push_snapshot.cjs --dry --show=<key>` reads the copy and uses that clock. Both are ignored without `--dry`.
- **Table:**
  ```sql
  marketing_snapshots (
    key        TEXT PRIMARY KEY,
    data       JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
  ```
  - Row level security is ON with no policies, like every other app table.
  - The server connects as the table owner (`postgres`), so its reads work. Supabase's anon and authenticated REST roles see nothing.
- **API:**
  - `GET /api/marketing/snapshots` returns `{ items: { [key]: { data, updated_at } }, on_demand: { [key]: { updated_at, stored_bytes } } }`. The client reads it with `useSnapshots()`, which also returns `onDemand`.
  - The two big keys, `kk_star_messages` and `gmail_messages` (every campaign text), are **not** in `items`. `on_demand` says when each was last pushed, without its data.
  - `GET /api/marketing/snapshots/:key` returns one key, big ones included: `{ key, data, updated_at }`, or 404 `{ error }` when it doesn't exist yet. Answers over 32 KB are gzipped (`kk_star_messages` is about 500 KB of JSON, about 27 KB on the wire). Owner only, like every marketing route.
  - The client fetches one key with `useSnapshotKey(key)` → `{ data, updated_at, loading, error, reload }`. It is fetched once, cached per key, and fetched again when the tab comes back into view after 15 minutes, or on `reload()`. Use it only on the screen that shows the texts.
- **Freshness:** `updated_at` is set on every push. If it is more than 3 hours old, show in amber: "Your Mac may be asleep, so these figures may be old." Every key is pushed on each run, so `meta.data.pushed_at` is the same moment, give or take a few seconds.
- **Errors:** if a source file can't be read, that key's data is `{ "error": "<message>" }` and the other keys are still written. Always check `data.error` first, and show "not available yet" when it is set.
- **Privacy:**
  - No email addresses or phone numbers appear anywhere, with two exceptions:
    - `kk_star.calls[].phone`, because she needs it to call;
    - `enquiries.entries[].gmailUrl`, a link that opens the thread in her own Gmail (it contains her own address as `authuser`).
  - Free-text fields have any email replaced by `(email hidden)` and any phone number by `(number hidden)`.
  - Message texts (`kk_star_messages`) get the same scrub. On 31 Dec no text needed it (`scrubbed_texts: 0`); only two hold reasons had a number hidden.
- **Times:** fields named `*_at` / `at` are ISO-8601 timestamps. Many carry `+05:30` (IST) or `Z` (UTC); parse them with `new Date()`. Some agent-written fields are bare IST strings like `"2026-12-31 12:06"` or plain dates `"2026-12-31"`; this is noted beside each one. Plain `YYYY-MM-DD` dates are IST calendar days.
- **Words for the UI:**
  - "list" = the app's segment. The snapshot keeps the slug in `list` and gives a friendly `name` where it is useful.
  - "touch" = one planned message (an email or a WhatsApp) in a campaign's sequence.

Keys: `meta`, `agents`, `kk_star`, `kk_star_messages` (on demand), `wa_today`, `gmail`, `gmail_messages` (on demand), `enquiries`, `replies`, `wa_replies`, `seo`, `blog`, `social`, `tenders`, `switches`, `campaign_proposals`.

All examples below are made up. They show shape only.

---

## meta

Shows when the Mac last pushed, and the last-changed time of every file it read.

```ts
{
  version: 1,
  pushed_at: string,                 // ISO, when this run started
  today_ist: "YYYY-MM-DD",
  errors: { [key: string]: string }, // keys whose data is { error }, empty when all good
  files: { [relativePath: string]: string | null }   // file → mtime ISO (null = missing)
}
```

- Paths under phe-claude-code are relative to it, for example `data/outreach/kk_star.json`. Home paths start with `~/`.
- The Claude session files are summarised as a single entry, `~/Library/Application Support/Claude/claude-code-sessions/*/*/local_*.json`, with the newest file's mtime.

```json
{ "version": 1, "pushed_at": "2026-12-31T06:40:53.900Z", "today_ist": "2026-12-31", "errors": {},
  "files": { "data/outreach/kk_star.json": "2026-12-31T06:36:53.079Z", "data/seo/keywords.json": "2026-11-12T10:00:00.000Z" } }
```

---

## agents

Shows every scheduled agent in the Claude desktop app: what it does, when it runs, when it last ran, where its output goes, and what it never does.

```ts
{
  timezone: "IST (Asia/Kolkata)",    // cron times are the Mac's local time (IST)
  session_files_read: number,
  agents: Array<{
    id: string,                      // e.g. "phe-enquiries"
    name: string,                    // the app's display name
    what: string,                    // one plain line
    schedule_human: string,          // "Every day at 11 am and 5 pm" | "Weekdays (Mon–Fri) at 11:30 am"
                                     // | "Mondays at 11:45 am" | "Mon, Wed, Fri at 5:30 pm"
                                     // | "Only when you press Run now" | "Off (was Mon–Sat at 11:15 am)"
    cron: string | null,             // raw cron; null = no timer
    enabled: boolean,                // the app's own flag (the blog agent is false but is "run-now")
    mode: "timer" | "run-now" | "off",
    off_note: string | null,         // only when mode = "off", e.g. "Cancelled 30 Dec 2026"
    last_run_at: string | null,      // ISO, from the app's task list
    last_session_started_at: string | null,   // ISO, newest session created for this task
    last_session_activity_at: string | null,  // ISO, last activity in that session
    runs_last_7_days: number,        // sessions started in the last 7 days
    produces: string | null,         // where the output goes
    never: string | null             // what it never does
  }>                                 // sorted: timer, then run-now, then off; by name
}
```

- `mode` rules:
  - `run-now`: tasks with no cron (phe-tenders, phe-whatsapp-campaign), and phe-blog-agent.
  - `off`: the app's `enabled` is false. Today that is phe-instagram-growth (show "Paused") and phe-salesnav (show "Cancelled").
- A task with no hand-written line gets `what` from its SKILL.md description, with `produces` and `never` set to null.

```json
{ "timezone": "IST (Asia/Kolkata)", "session_files_read": 279, "agents": [
  { "id": "phe-enquiries", "name": "PHE enquiries: catch, check, record, draft (11:10 am & 5:10 pm)",
    "what": "Catches new enquiries (website, ExportersIndia, IndiaMART, email), checks each one is genuine, adds it to the app and writes a draft answer.",
    "schedule_human": "Every day at 11:10 am and 5:10 pm", "cron": "10 11,17 * * *", "enabled": true, "mode": "timer", "off_note": null,
    "last_run_at": "2026-12-31T05:53:50.179Z", "last_session_started_at": "2026-12-31T05:53:50.178Z", "last_session_activity_at": "2026-12-31T06:01:12.000Z",
    "runs_last_7_days": 8, "produces": "App (Inbound enquiries list) and Gmail drafts", "never": "Never sends a reply." },
  { "id": "phe-salesnav", "name": "PHE Sales Navigator – CANCELLED 30 Dec (keep off)", "what": "Sales Navigator searches.",
    "schedule_human": "Off (was Mon–Sat at 11:15 am)", "cron": "15 11 * * 1-6", "enabled": false, "mode": "off", "off_note": "Cancelled 30 Dec 2026",
    "last_run_at": "2026-12-28T05:47:05.718Z", "last_session_started_at": "2026-12-28T05:47:05.717Z", "last_session_activity_at": null,
    "runs_last_7_days": 3, "produces": "Nothing (cancelled)", "never": "Stays off: you cancelled Sales Navigator on 30 Dec 2026." } ] }
```

---

## kk_star

Shows the stall ★ campaign (Khadya Khurak 2026, people met at Stall 254): where every touch stands, who to call, and who stopped. It is **read-only**: the agents send this campaign, so show no "mark sent" buttons.

```ts
{
  name: string, approved: string | null, today: "YYYY-MM-DD",
  totals: { active: number, held: number, stopped: number, other: number, all: number },
            // held = kept out (supplier, existing customer, no usable email...); active excludes held
  tiers: { [tier: "A"|"B"|"C"|"X"]: number },        // all rows
  tiers_active: { [tier]: number },                  // active rows only
  touches: Array<{
    touch: "t1"|"t3"|"t4"|"t5"|"t6"|"t7",            // there is no touch 2
    label: string,                                   // "Touch 4: WhatsApp with photo"
    who: string,                                     // "Tier B with a mobile"
    planned_dates: { from: "YYYY-MM-DD", to: "YYYY-MM-DD",
                     days: Array<{ date: "YYYY-MM-DD", max?: number, leftover?: true }> } | null,
                     // max = most drafts that day (touches 6 and 7)
    email: { planned, drafted, scheduled, waiting_in_drafts, sent, skipped } | null,   // null = this touch has no email
    wa:    { planned, drafted: null, scheduled: null, sent, skipped } | null,          // null = no WhatsApp; drafted/scheduled don't apply
    waits_for: string | null         // e.g. "The campaign flyer is not ready yet."
  }>,
  waiting_for_email_send: Array<{ row: number, company: string, touch: "t1"|"t4",
                                  email: "in Gmail Drafts" | "scheduled for <text>" | "not drafted yet" | "sent" }>,
  calls: Array<{ row: number, company: string, person: string | null, tier: string, touch: "t1"|"t4",
                 sent_at: string /*ISO*/, due: "YYYY-MM-DD", due_by: "YYYY-MM-DD", phone: string | null /* "+91..." */ }>,
  stops: Array<{ row: number, company: string, reason: string, at: string | null }>,   // newest first; at = ISO or a bare date
  wa_stop: {
    stopped_48h: { since, until, why, active: boolean } | null,   // from kk_star_wa_stop.json (a warning sign stops WhatsApp for 48 h)
    switched_off: { since, why } | null,                          // kk_star_wa_off.json present
    whatsapp_stopped: boolean
  },
  quiet_days: string[],              // no messages on these days ("YYYY-MM-DD")
  no_sundays: true,
  limits: { email_new_per_day, email_total_per_day, wa_new_per_day, wa_per_sitting, wa_gap_sec } | null,
  visit_days: string | null, visit_days_confirmed: boolean, flyer_ready: boolean
}
```

- **Counting rules** (the same as `kk_star.cjs status`, counted over active rows):
  - `drafted` includes drafts that were later sent.
  - `scheduled` = drafted, has a Gmail send time, and has not been seen in Sent yet.
  - `waiting_in_drafts` = drafted, with no send time and not sent. Vama presses Send on these.
  - For touches 6 and 7, `planned` = active rows with an email address. Those touches are added to a row only when drafted.
- `waiting_for_email_send`: the row's WhatsApp is due, but the helper holds it until that row's email has gone out (touch 1 waits for its own email; touch 4 waits for the touch-3 email).
- `calls`:
  - Covers touch 1 or 4 sent (email or WhatsApp) in the last 2 days to a row that has not stopped, the same as `kk_star.cjs calls`.
  - Vama calls each person between `due` and `due_by` (1–2 days after the send). Tier A is called after touch 1, Tier B after touch 4.

```json
{ "name": "Khadya Khurak 2026 · Met at stall ★", "approved": "2026-12-29", "today": "2026-12-31",
  "totals": { "active": 143, "held": 75, "stopped": 11, "other": 0, "all": 229 },
  "tiers": { "A": 42, "B": 82, "C": 82, "X": 23 }, "tiers_active": { "A": 37, "B": 71, "C": 35 },
  "touches": [
    { "touch": "t1", "label": "Touch 1: email, then WhatsApp the same day", "who": "Tier A",
      "planned_dates": { "from": "2026-12-30", "to": "2026-12-31", "days": [{ "date": "2026-12-30" }, { "date": "2026-12-31" }] },
      "email": { "planned": 25, "drafted": 25, "scheduled": 0, "waiting_in_drafts": 11, "sent": 14, "skipped": 0 },
      "wa": { "planned": 37, "drafted": null, "scheduled": null, "sent": 1, "skipped": 0 }, "waits_for": null },
    { "touch": "t6", "label": "Touch 6: flyer email (reply in the same thread)", "who": "Everyone emailed",
      "planned_dates": { "from": "2027-01-21", "to": "2027-01-28", "days": [{ "date": "2027-01-21", "max": 30 }] },
      "email": { "planned": 111, "drafted": 0, "scheduled": 0, "waiting_in_drafts": 0, "sent": 0, "skipped": 0 },
      "wa": null, "waits_for": "The campaign flyer is not ready yet." } ],
  "waiting_for_email_send": [{ "row": 12, "company": "Example Kitchen Equipment", "touch": "t1", "email": "in Gmail Drafts" }],
  "calls": [{ "row": 40, "company": "Example Machines Pvt Ltd", "person": "A. Sample", "tier": "A", "touch": "t1",
              "sent_at": "2026-12-31T05:00:00.000Z", "due": "2027-01-01", "due_by": "2027-01-02", "phone": "+910000000000" }],
  "stops": [{ "row": 77, "company": "Example Foods", "reason": "bounced", "at": "2026-12-31T06:36:53.076Z" }],
  "wa_stop": { "stopped_48h": null, "switched_off": null, "whatsapp_stopped": false },
  "quiet_days": ["2027-01-14", "2027-01-15", "2027-01-26"], "no_sundays": true,
  "limits": { "email_new_per_day": 20, "email_total_per_day": 40, "wa_new_per_day": 20, "wa_per_sitting": 10, "wa_gap_sec": 90 },
  "visit_days": null, "visit_days_confirmed": false, "flyer_ready": false }
```

---

## gmail

Shows the one-to-one Gmail outreach: the same numbers as `scripts/outreach/gmail_stats.cjs` (used in the 6:30 pm report), plus which lists are on hold or retired.

```ts
type Period = {
  from: "YYYY-MM-DD", to: "YYYY-MM-DD",
  replies: Array<Reply>,
  gmail_sent: { [list: string]: number },             // emails Vama sent, by list
  gmail_stops: { replied: Array<{company, reason}>, bounced: Array<{company, reason}>, other: Array<{company, reason}>,
                 removed: number },                    // removed = taken out with the old Khadya Khurak lists, NOT replies
  kk_star: {
    emails_drafted: { [touch]: number }, emails_sent: { [touch]: number }, wa_sent: { [touch]: number },
    stops: Array<{ row, company?, person?, why, at /* bare IST "YYYY-MM-DD HH:MM" */ }>,
    wa_warnings: Array<{ what, why, at /* bare IST */ }>
  }
};
type Reply = { date: "YYYY-MM-DD" | null, company: string, list: string | null, class: string, summary: string, has_draft: boolean };
{
  totals: {
    active: number,                                    // prospects still in a Gmail sequence
    active_by_list: { [list: string]: number },
    drafts_waiting: Array<{ id, company, list, step, touch, made /* date */ }>,   // drafts Vama hasn't sent
    emails_sent: number,                               // all-time
    stopped: { replied, bounced, other, removed },
    stopped_by_reason: { [reason: string]: number }
  },
  reply_drafts_7d: Reply[],          // replies in the last 7 days that have a draft answer
  today: Period,
  last_7_days: Period,
  hold_lists: Array<{ list: string, name: string }> | null,      // parsed from pick.cjs HOLD
  retired_lists: Array<{ list: string, name: string }> | null,   // parsed from pick.cjs RETIRED
  lists_error: string | null
}
```

- Since 29 Dec 2026 every cold list is on hold.
- The stall ★ list is in `retired_lists` because pick.cjs never emails it; `kk_star` runs it.

```json
{ "totals": { "active": 79, "active_by_list": { "pharma-tech-expo": 47, "israel": 16 }, "drafts_waiting": [], "emails_sent": 279,
              "stopped": { "replied": 3, "bounced": 4, "other": 3, "removed": 70 }, "stopped_by_reason": { "bounced": 4, "replied": 3 } },
  "reply_drafts_7d": [],
  "today": { "from": "2026-12-31", "to": "2026-12-31", "replies": [], "gmail_sent": {},
             "gmail_stops": { "replied": [], "bounced": [], "other": [], "removed": 0 },
             "kk_star": { "emails_drafted": { "t1": 11 }, "emails_sent": { "t1": 14 }, "wa_sent": { "t1": 1 },
                          "stops": [{ "row": 77, "company": "Example Foods", "person": "B. Sample", "why": "bounced", "at": "2026-12-31 12:06" }],
                          "wa_warnings": [] } },
  "last_7_days": { "from": "2026-12-25", "to": "2026-12-31", "...": "same shape as today" },
  "hold_lists": [{ "list": "pharma", "name": "Pharma OEMs" }, { "list": "oman", "name": "Oman (Gulf)" }],
  "retired_lists": [{ "list": "khadya-khurak-stall-star", "name": "Khadya Khurak 2026 · Met at stall ★" }], "lists_error": null }
```

---

## kk_star_messages (on demand)

Every stall ★ message, per person and channel: the exact text, the photo, and where it stands (sent, scheduled, drafted, still to come, or stopped and why). About 500 KB, so it is **not** in `GET /snapshots`: fetch it with `useSnapshotKey('kk_star_messages')`. Read-only: show no send, schedule or "mark sent" buttons. Copying a text is fine.

```ts
type State = "sent" | "scheduled" | "drafted" | "planned" | "skipped" | "stopped" | "held";
type Email = {
  subject: string | null,
  body_text: string,                 // plain text from the email's HTML: paragraphs split by "\n\n", links written out
  bold: string[],                    // the phrases the email shows in bold (to highlight inside body_text)
  photo: string | null,              // attached photo's file name; label + "ready" in photos[file]
  state: State,
  at?: string | null,                // sent: ISO sentAt · scheduled: ISO +05:30 send time · drafted: "YYYY-MM-DD" made
                                     // planned: "YYYY-MM-DD" (see at_kind) · stopped: when the person was stopped (ISO or date)
  at_kind?: "day" | "estimate" | "window",   // planned only
  why?: string,                      // stopped / held / skipped reason, or why a planned one has no day
  waits_for?: Array<keyof waits_for_text>,   // planned only
  confirm_pending?: true,            // scheduled time has passed but the agent hasn't seen it in Sent yet
  gmail_draft?: { scheduled_for: string | null /* ISO */, made: string | null }   // stopped/held person whose draft is still in Gmail
};
type WhatsApp = {
  text: string,                      // keeps WhatsApp's own *bold* stars and "•" bullets
  photo: string | null,              // sent with the text as its caption; null = text only (touch 5 outside Gujarat)
  exact: boolean,                    // true: exactly what the helper would send today · false: already sent (stored text)
  state: Exclude<State, "scheduled" | "drafted">,
  at?, at_kind?, why?, waits_for?    // as for Email
};
{
  version: 1, name: string, today: "YYYY-MM-DD",
  limits: { email_new_per_day, email_total_per_day, wa_new_per_day, wa_per_sitting, wa_gap_sec },
  quiet_days: string[], no_sundays: true, flyer_ready: boolean, visit_days: string | null, visit_days_confirmed: boolean,
  wa_paused: boolean,                // kk_star_wa_off.json present (details in wa_today.paused)
  waits_for_text: { [code: string]: string },        // plain words for every waits_for code
  touches: Array<{
    key: "t1" | "t3" | "t4" | "t5" | "t6" | "t7",    // there is no touch 2
    label: string, channels: Array<"email" | "wa">, who: string,
    window: { from, to, days: Array<{ date, max?: number, leftover?: true }>, uttarayan_days?: string[] /* t4 */ } | null,
    photo: string | null,            // t5: the factory photo (Gujarat only) · t6: the flyer · t7: the same photo for all · else null
    photo_note: string, template_note: string,       // plain lines for the screen
    counts: { email?: { [state]: number }, wa?: { [state]: number } }   // every row, held and stopped included
  }>,
  photos: { [file: string]: { label: string, ready: boolean } },        // ready = the file exists on the Mac (the flyer: false)
  sent_by_day:      { ["YYYY-MM-DD"]: { email: number, wa: number } },  // IST day of each send
  scheduled_by_day: { ["YYYY-MM-DD"]: number },                          // emails scheduled in Gmail, not yet seen in Sent
  planned_by_day:   { ["YYYY-MM-DD"]: { email: number, wa: number } },  // planned items with a day or an estimate, today on
  next: {
    overdue: { email: number, wa: number },          // planned for a day before today and not sent yet
    scheduled: Array<{ date, email }>,               // next 5 days with scheduled emails
    planned: Array<{ date, email, wa }>              // next 5 days with planned items
  },
  drafts_left_in_gmail_for_stopped_or_held: Array<{ row, company, touch, state: "stopped" | "held", scheduled_for: string | null }>,
  rows: Array<{
    row: number,                     // the row number in kk_star.json
    prospect_id: number | null,      // the app's prospects.id (list khadya-khurak-stall-star); null when kept out
    in_app: "yes" | "kept_out" | "elsewhere" | "not_yet",   // kept_out = existing customers, suppliers, service firms, heater makers
    company: string,                 // as written in the visitor book / card (may be a brand)
    company_in_greeting: string | null,   // the tidied name the helper now puts in the WhatsApp greeting (touches 1 and 5)
    person: string | null, tier: "A" | "B" | "C" | "X" | null, city: string | null, gujarat: boolean,
    status: "active" | "stopped", hold: boolean, hold_reason: string | null,
    stop_reason: string | null, stopped_at: string | null,
    has_email: boolean, has_mobile: boolean, not_on_whatsapp: boolean,
    touches: { [key in "t1"|"t3"|"t4"|"t5"|"t6"|"t7"]?: { day?: "YYYY-MM-DD" /* t1 */, email: Email | null, wa: WhatsApp | null } }
  }>,                                // sorted by tier, then row; rows with nothing to send have touches {}
  scrubbed_texts: number,            // texts that had an email or phone hidden (0 on 31 Dec)
  warnings: string[]                 // kk_star.cjs changed since this was written: check the copy
}
```

- **Which touches a row has:**
  - t1: Tier A (email only when they have an address; 38 WhatsApps, 26 emails).
  - t3: Tier B and C with an email.
  - t4: Tier B with a mobile.
  - t5: Tier A.
  - t6 and t7: everyone with an email address, held and stopped people included (shown as held / stopped).
- **How each state is worked out**, first match wins:
  1. `sent`: the state file has a send time.
  2. `held`: the person is held (`hold_reason`).
  3. `stopped`: the person is stopped (`stop_reason`, `at` = when).
  4. `skipped`: this message was skipped (`why`), or a WhatsApp with no number ("No WhatsApp number").
  5. `scheduled` (email only): a Gmail draft with a recorded send time.
  6. `drafted` (email only): a Gmail draft with no recorded send time. It is waiting in Gmail → Drafts, or the agent scheduled it in Gmail without recording the time (the agent has schedule-sent each new batch since 31 Dec; the state file has no field for that). Say "made, not seen in Sent yet".
  7. `planned`: everything else.
- **Dates of planned items (`at_kind`):**
  - `day`: touch 1's own day. A day before today means it is overdue.
  - `estimate`: worked out from the queue order and the plan's daily limits, from today on. Touch 4: 20 a day on its days, in the helper's order. Touches 6 and 7: the caps on their days, Tier A first, then by row (the same order as the helper). An estimate changes when people stop. `at: null` with `why` = no day left: at 13:30 on 31 Dec, 109 people still in the campaign have an email address, but touch 6's days hold 90 and touch 7's hold 80, so 19 and 29 people have no day yet.
  - `window`: the first day of the touch's window, from today on. Used for touch 5 and undrafted touch 3. These are **not** counted in `planned_by_day`.
- **Texts:**
  - Emails that are sent, scheduled or drafted show what was drafted. Planned emails show what would be drafted today.
  - Gmail adds her signature under every email; it is not in `body_text`.
  - WhatsApp texts with `exact: true` are exactly what the helper would send today: touch 1's New Year line swap from 1 Jan, the company name in the greeting, the Uttarayan line for Gujarat rows on 11–13 Jan, and touch 5 filled from the template. They change by themselves as the days pass.
  - Sent WhatsApps (`exact: false`) show the stored text for their send day. The exact greeting that went out isn't recorded (on 31 Dec one went out with the card's brand name instead of the company name).
  - Checked on 31 Dec against the helper's own functions on copies of the state: every touch-1, touch-4 and touch-5 WhatsApp, and touch 1, 6 and 7 emails, matched word for word (981 checks).
- **Needs her (show in red):**
  - `drafts_left_in_gmail_for_stopped_or_held`: a stopped or held person whose Gmail draft or scheduled email is still there. At 13:30 on 31 Dec there were two: a bounced address with a touch-3 email scheduled for 10:30 that day, and a person held in the number recheck whose touch-1 draft (made 31 Dec) is still in Gmail.
  - `next.overdue.wa`: touch-1 WhatsApps past their day.
  - `wa_paused`.

```json
{ "version": 1, "name": "Khadya Khurak 2026 · Met at stall ★", "today": "2026-12-31",
  "limits": { "email_new_per_day": 20, "email_total_per_day": 40, "wa_new_per_day": 20, "wa_per_sitting": 10, "wa_gap_sec": 90 },
  "quiet_days": ["2027-01-14", "2027-01-15", "2027-01-26"], "no_sundays": true, "flyer_ready": false, "visit_days": null, "visit_days_confirmed": false,
  "wa_paused": true,
  "waits_for_text": { "email_first": "Waits until this person's email for this touch has gone", "visit_days": "Waits for you to confirm the factory-visit days" },
  "touches": [{ "key": "t4", "label": "Touch 4: WhatsApp with photo", "channels": ["wa"], "who": "Tier B with a mobile",
                "window": { "from": "2027-01-11", "to": "2027-01-19", "days": [{ "date": "2027-01-11" }], "uttarayan_days": ["2027-01-11"] },
                "photo": null, "photo_note": "A product photo picked for each person (see each row).", "template_note": "Written for each person: …",
                "counts": { "wa": { "planned": 69, "held": 2, "stopped": 7 } } }],
  "photos": { "05 Example finned heater.jpg": { "label": "Example finned heater", "ready": true }, "PHE-kk-star-flyer.jpg": { "label": "PHE-kk-star-flyer", "ready": false } },
  "sent_by_day": { "2026-12-30": { "email": 21, "wa": 0 } }, "scheduled_by_day": { "2027-01-04": 20 },
  "planned_by_day": { "2027-01-11": { "email": 0, "wa": 20 } },
  "next": { "overdue": { "email": 0, "wa": 18 }, "scheduled": [{ "date": "2027-01-04", "email": 20 }], "planned": [{ "date": "2027-01-11", "email": 0, "wa": 20 }] },
  "drafts_left_in_gmail_for_stopped_or_held": [{ "row": 300, "company": "Example Machines", "touch": "t3", "state": "stopped", "scheduled_for": "2026-12-31T10:30:00+05:30" }],
  "rows": [{ "row": 12, "prospect_id": 1500, "in_app": "yes", "company": "Example Brand (Example Industries)", "company_in_greeting": "Example Industries",
             "person": "A. Sample", "tier": "A", "city": null, "gujarat": true, "status": "active", "hold": false, "hold_reason": null,
             "stop_reason": null, "stopped_at": null, "has_email": true, "has_mobile": true, "not_on_whatsapp": false,
             "touches": {
               "t1": { "day": "2026-12-31",
                       "email": { "subject": "Good to meet you at Khadya Khurak", "body_text": "Hello Aji,\n\nThank you for visiting …",
                                  "bold": ["to your drawing", "6-month guarantee"], "photo": "05 Example finned heater.jpg", "state": "drafted", "at": "2026-12-31" },
                       "wa": { "text": "Namaste Aji (Example Industries),\n\nVama here from *Peena Heat Elements* …", "photo": "05 Example finned heater.jpg",
                               "exact": true, "state": "planned", "at": "2026-12-31", "at_kind": "day", "waits_for": ["email_first"] } },
               "t5": { "email": null, "wa": { "text": "Namaste Aji (Example Industries),\n\nWould you like to see …", "photo": "01 Example factory photo.jpg",
                                              "exact": true, "state": "planned", "at": "2027-01-11", "at_kind": "window", "waits_for": ["t1_wa_first", "visit_days"] } },
               "t6": { "email": { "subject": "Re: Good to meet you at Khadya Khurak", "body_text": "Hello Aji,\n\nThank you again …", "bold": ["Stall 254"],
                                  "photo": "PHE-kk-star-flyer.jpg", "state": "planned", "at": "2027-01-21", "at_kind": "estimate", "waits_for": ["flyer", "first_email_first"] }, "wa": null } } }],
  "scrubbed_texts": 0, "warnings": [] }
```

---

## wa_today

Today's stall ★ WhatsApp against the limits, and whether campaign WhatsApp may go at all. Counted exactly like `waNext()` in `kk_star.cjs`.

```ts
{
  date: "YYYY-MM-DD", now: string /* ISO */,
  sitting: "morning" | "afternoon", sitting_rule: string,   // morning = before 14:30 IST
  new_chats_today: number,           // touch 1 and 4 WhatsApps sent today (the 20-a-day limit)
  per_sitting_now: number,           // WhatsApps of any touch sent in the current sitting (the 10-a-sitting limit)
  sent_today_total: number,
  limit_new_per_day: number | null, limit_per_sitting: number | null, gap_seconds: number | null,
  sent_today: Array<{ row, company, touch, at /* ISO */, sitting: "morning" | "afternoon", counts_as_new: boolean }>,   // oldest first
  paused: { on: boolean, since: string | null, why: string | null, file: "data/outreach/kk_star_wa_off.json" },
  stop_until: { since, until, why, active: boolean } | null,     // the 48-hour stop after a warning sign (kk_star_wa_stop.json)
  sunday: boolean, quiet_day: boolean,
  helper: { code: "stopped_48h" | "paused" | "sunday" | "quiet_day" | "sitting_full" | "wait_gap"
                | "t5_waits_visit_days" | "day_full" | "nothing_due" | "can_send",
            reason: string },        // the helper's answer right now, in plain words, checked in waNext()'s order
  can_send_now: boolean,             // can_send and it is 12:00 IST or later
  next_allowed: { at: string | null /* ISO */, why: string },    // at null = no time can be given (paused, waiting for you…)
  next_up: { count: number,          // messages the helper would offer now if WhatsApp were on (the day limit applied)
             items: Array<{ row, company, company_in_greeting: string | null, touch, photo: string | null }> },   // first 20, in order
  waiting_for_email_send: Array<{ row, company, touch: "t1" | "t4",
                                  email: "in Gmail Drafts" | "scheduled" | "not drafted yet" | "sent", email_scheduled_for: string | null }>,
  t5_waiting_for_visit_days: number,
  cold_lists_paused: { on: boolean, since: string | null } | null,   // wa_paused.json: cold lists, stopped since 16 Nov 2026
  notes: string[]                    // e.g. "No sittings 2–8 Jan 2027: the team is in Israel."
}
```

- **Counting is the helper's own:**
  - A send counts for today when its `sentAt` starts with today's date. `sentAt` is UTC, so a send after 00:00 IST but before 05:30 IST would count for the day before; sittings never run then.
  - Its sitting is its UTC hour + 5.5 (minutes ignored) before or after 14:30.
  - Touch 5 counts in the sitting but not in the 20 new chats.
- **`next_allowed`:**
  - Sittings start only after that day's Gmail outreach run, about 12:00 (KK_STAR_AGENT.md).
  - Paused: `at` is null; WhatsApp goes back on only on her word.
  - The helper doesn't know about the Israel trip, so read `notes` too.
- **`waiting_for_email_send`:** `"in Gmail Drafts"` means a draft with no recorded send time. The agent may have scheduled it in Gmail (see `kk_star_messages`, state `drafted`).

```json
{ "date": "2026-12-31", "now": "2026-12-31T07:55:00.000Z", "sitting": "morning", "sitting_rule": "morning = before 14:30 IST, afternoon = from 14:30",
  "new_chats_today": 2, "per_sitting_now": 2, "sent_today_total": 2, "limit_new_per_day": 20, "limit_per_sitting": 10, "gap_seconds": 90,
  "sent_today": [{ "row": 4, "company": "Example Industries", "touch": "t1", "at": "2026-12-31T06:37:53.911Z", "sitting": "morning", "counts_as_new": true }],
  "paused": { "on": true, "since": "2026-12-31T12:18:18+05:30", "why": "Vama, 31 Dec: pause and recheck all the numbers (…).", "file": "data/outreach/kk_star_wa_off.json" },
  "stop_until": null, "sunday": false, "quiet_day": false,
  "helper": { "code": "paused", "reason": "Campaign WhatsApp is paused (since 2026-12-31T12:18:18+05:30): …" },
  "can_send_now": false, "next_allowed": { "at": null, "why": "Only when you say so: the pause file is removed on your word." },
  "next_up": { "count": 24, "items": [{ "row": 72, "company": "Example Engineering", "company_in_greeting": "Example Engineering", "touch": "t1", "photo": "05 Example finned heater.jpg" }] },
  "waiting_for_email_send": [{ "row": 5, "company": "Example Kitchen", "touch": "t1", "email": "in Gmail Drafts", "email_scheduled_for": null }],
  "t5_waiting_for_visit_days": 0, "cold_lists_paused": { "on": true, "since": "2026-11-16 17:00 IST" },
  "notes": ["No sittings 2–8 Jan 2027: the team is in Israel (KK_STAR_AGENT.md)."] }
```

---

## gmail_messages (on demand)

The one-to-one Gmail outreach list by list and step by step: each list's steps, and each person's emails with their subjects and where they stand. About 125 KB: fetch it with `useSnapshotKey('gmail_messages')`.

```ts
{
  version: 1, today: "YYYY-MM-DD", started: "YYYY-MM-DD" | null,
  rules: { new_per_day: number | null, max_total_per_day: number | null, steps_days: number[] /* [0,3,7,14,21] */,
           weekdays_only: true, note: string | null },
  hold_lists: Array<{ list, name }>, retired_lists: Array<{ list, name }>,   // from pick.cjs HOLD / RETIRED
  bodies_available: false,           // only subjects are kept: show "not available yet" for an email's text
  bodies_note: string,
  drafts_waiting: number,            // drafts made for active people, not seen in Sent
  sent_by_day: { ["YYYY-MM-DD"]: number },           // IST day, every list
  lists: Array<{
    list: string, name: string,
    state: "active" | "hold" | "retired", why: string,
    in_app: boolean,                 // false: the list was removed from the app on 29 Dec 2026, so prospect_id opens nothing
    plan: { kind: "sequence" | "israel" | "expo", name: string, note: string,
            steps: Array<{ key: string /* g1…g5, or the app campaign touch key */, what: string,
                           day: number | null /* days after email 1 was sent */, date: "YYYY-MM-DD" | null /* expo touch date */ }> } | null,
    plan_note: string | null,        // when plan is null (nobody on this list has had an email from this agent)
    counts: { people, active, stopped, emails_sent, drafts_waiting },
    sent_by_day: { ["YYYY-MM-DD"]: number },
    people: Array<{
      prospect_id: number, company: string, list: string, status: "active" | "stopped",
      steps: Array<
        | { n: number, key: string, subject: string, state: "sent" | "drafted",
            at: string /* sent: ISO · drafted: "YYYY-MM-DD" made */, made: "YYYY-MM-DD" | null,
            thread: boolean /* has a Gmail thread */, link: string | null /* the one link the email carries */ }
        | { n: number, key: string | null, what: string, subject: null, state: "waiting",
            at: "YYYY-MM-DD" | null /* due day, when it can be worked out */, held: boolean, why: string }   // the next one, last
      >,
      stopped: { reason: string, at: "YYYY-MM-DD" | null } | null
    }>                               // active first, then by company
  }>                                 // active, then hold, then retired lists; bigger lists first
}
```

- **Steps:** a sent or drafted step's `key` matches `plan.steps[].key`, which gives its plain description (`what`).
  - Generic lists: g1 to g5 on days 0, 3, 7, 14 and 21 after email 1 was sent.
  - Israel: its own five meeting-request steps.
  - Expo lists (PharmaTech and the two Khadya Khurak lists): email 1, sometimes the old day-3 email, then the app campaign's dated touches. Those texts are in the app's list campaign (`client/src/marketing/campaigns/listCampaigns.js`, the same touch keys).
- **The `waiting` step** is the next email, when there is one:
  - `held: true` on every list on hold (all of them since 29 Dec 2026): "On hold until you approve a new campaign for this list."
  - A list's new campaign replaces the old steps, so a held step has no date.
- **Email texts aren't stored:** only subjects. Show "not available yet" for the text, with `bodies_note`.
- **Old campaigns:** the paused campaigns' texts are the app's list campaigns. This key is their send history.

```json
{ "version": 1, "today": "2026-12-31", "started": "2026-11-14",
  "rules": { "new_per_day": 20, "max_total_per_day": 40, "steps_days": [0, 3, 7, 14, 21], "weekdays_only": true, "note": "1:1 Gmail drafts …" },
  "hold_lists": [{ "list": "zambia", "name": "Zambia" }], "retired_lists": [{ "list": "khadya-khurak-exhibitors", "name": "Khadya Khurak 2026 · Exhibitors" }],
  "bodies_available": false, "bodies_note": "Only each email's subject is kept on the Mac. The email text itself is in your Gmail (Sent or Drafts).",
  "drafts_waiting": 0, "sent_by_day": { "2026-11-16": 23 },
  "lists": [{ "list": "zambia", "name": "Zambia", "state": "hold", "why": "On hold since 29 Dec 2026, until you approve a new campaign for this list. …",
              "in_app": true,
              "plan": { "kind": "sequence", "name": "Zambia", "note": "Each email is written for the person …",
                        "steps": [{ "key": "g1", "what": "Email 1: what they build, who we are, …", "day": 0, "date": null },
                                  { "key": "g2", "what": "Email 2 (day 3): a gentle nudge in the same thread; …", "day": 3, "date": null }] },
              "plan_note": null,
              "counts": { "people": 2, "active": 2, "stopped": 0, "emails_sent": 2, "drafts_waiting": 0 }, "sent_by_day": { "2026-11-16": 2 },
              "people": [{ "prospect_id": 1132, "company": "Example Ovens Ltd", "list": "zambia", "status": "active",
                           "steps": [{ "n": 1, "key": "g1", "subject": "Oven elements for your workshop", "state": "sent", "at": "2026-11-16T06:14:31Z",
                                       "made": "2026-11-14", "thread": true, "link": null },
                                     { "n": 2, "key": "g2", "what": "Email 2 (day 3): a gentle nudge …", "subject": null, "state": "waiting",
                                       "at": null, "held": true, "why": "On hold until you approve a new campaign for this list." }],
                           "stopped": null }] }] }
```

---

## enquiries

Shows incoming enquiries the enquiries agent caught (website, ExportersIndia, IndiaMART, email). It holds the newest 80 entries and counts over the whole log.

```ts
{
  total: number,                     // every log line, including skipped non-enquiries (bank mail, newsletters...)
  last_checked: string | null,       // ISO with +05:30, the agent's last run
  by_source:  { [source: "email"|"website"|"indiamart"|"exportersindia"|string]: number },
  by_outcome: { [outcome: string]: number },
  by_legit:   { [legit: string]: number },               // "not checked" when blank
  by_month:   { ["YYYY-MM"]: number },                   // by the log's date, all lines
  by_month_not_skipped: { ["YYYY-MM"]: number },         // same, leaving out outcome "skipped"
  entries: Array<{
    at: string,                      // ISO +05:30 when the agent recorded it
    enquiry_date: "YYYY-MM-DD" | null,
    source: string | null, company: string | null, person: string | null,   // person: the log doesn't record it yet (always null today)
    city: string | null, product: string | null, qty: string | null,
    legit: "verified_business"|"likely_genuine"|"unverified"|"suspicious"|null,
    outcome: "added"|"skipped"|"customer"|"matched"|"suspicious"|"not_our_product"|"indiamart"|string|null,
    summary: string,
    gmailUrl: string | null,         // opens the thread in her Gmail
    has_whatsapp_link: boolean, has_draft: boolean,
    prospect_id: number | null,      // the app prospect (link to /leads)
    list: string | null
  }>                                 // newest first
}
```

- Outcome words for the UI:
  - `added` = new lead added to the app.
  - `customer` = an existing customer wrote.
  - `matched` = already in the app.
  - `indiamart` = a portal lead to read in IndiaMART (never buy credits).
  - `skipped` = not an enquiry.

```json
{ "total": 80, "last_checked": "2026-12-31T11:39:19+05:30",
  "by_source": { "email": 54, "exportersindia": 18, "website": 4, "indiamart": 4 },
  "by_outcome": { "added": 31, "skipped": 38, "customer": 3 }, "by_legit": { "verified_business": 11, "not checked": 41 },
  "by_month": { "2026-12": 49, "2026-11": 13 }, "by_month_not_skipped": { "2026-12": 20, "2026-11": 9 },
  "entries": [{ "at": "2026-12-31T11:39:00+05:30", "enquiry_date": "2026-12-30", "source": "email", "company": "Example Marine Co",
                "person": null, "city": "Jakarta, Indonesia", "product": "Tubular heater type W for dishwasher, 3 kW 230 V", "qty": "2 pcs",
                "legit": "verified_business", "outcome": "added", "summary": "RFQ forwarded by an agent; offer emailed 31 Dec.",
                "gmailUrl": "https://mail.google.com/mail/?authuser=<her address>#all/thread-f:123", "has_whatsapp_link": false,
                "has_draft": false, "prospect_id": 1934, "list": "inbound-enquiries" }] }
```

---

## replies

Shows email replies from prospects that the replies agent sorted. It holds the newest 60.

```ts
{
  total: number,
  by_class: { [class: string]: number },
  entries: Array<{
    at: string,                      // ISO +05:30
    company: string, list: string | null,
    class: "interested"|"customer"|"auto_reply"|"bounce"|"other"|string,
    summary: string,
    suggestedStatus: string | null,  // app status the agent suggests (Vama decides)
    has_draft: boolean,              // a draft answer is waiting in Gmail
    prospect_id: number | null
  }>                                 // newest first
}
```

```json
{ "total": 14, "by_class": { "interested": 5, "auto_reply": 5, "customer": 2, "bounce": 1, "other": 1 },
  "entries": [{ "at": "2026-12-08T11:13:00+05:30", "company": "Example Engineering", "list": "israel", "class": "interested",
                "summary": "CEO happy for the team to visit their factory.", "suggestedStatus": "interested", "has_draft": true, "prospect_id": 1222 }] }
```

---

## wa_replies

Shows WhatsApp replies from prospects and customers, found by the WhatsApp replies agent. It holds the newest 60. It contains no phone numbers: website leads with no company show as "Website WhatsApp lead (number hidden)".

```ts
{
  total: number,
  by_class: { [class: string]: number },
  entries: Array<{
    at: string,                      // ISO +05:30
    company: string | null,
    kind: "prospect" | "customer" | string | null,
    class: "interested"|"customer_business"|"thanks_ack"|"kk_star_reply"|"kk_visit"|"auto_reply"|string|null,
    gist: string,
    suggested_status: string | null,
    prospect_id: number | null, customer_id: number | null, list: string | null
  }>                                 // newest first
}
```

```json
{ "total": 23, "by_class": { "customer_business": 11, "interested": 5, "thanks_ack": 4 },
  "entries": [{ "at": "2026-12-30T13:13:00+05:30", "company": "Example Biochem", "kind": "prospect", "class": "interested",
                "gist": "Sent a photo, wants a rate for 6 pcs in copper.", "suggested_status": "interested",
                "prospect_id": 1858, "customer_id": null, "list": "khadya-khurak-stall-general" }] }
```

---

## seo

Shows website and search figures from the weekly SEO report: a trend over every saved snapshot, the newest snapshot in detail, and where each target keyword ranks.

```ts
type GscTotals = { clicks: number, impressions: number, ctr: number /* % */, position: number /* average */ };
{
  snapshots: number,
  trend: Array<{                     // one point per snapshot, oldest first
    date: "YYYY-MM-DD",
    gsc_28: GscTotals | null,        // Google Search Console, last 28 days
    gsc_7:  GscTotals | null,        // last 7 days
    ga4: { range: string|null, users, sessions, views, leads, lead_users,
           leads_by_method: { [method: "whatsapp"|"phone"|"email"|"(not set)"|string]: number } | null } | null,
           // leads = enquiry button clicks (generate_lead); "(not set)" = clicks before details were recorded
    channels: { [channel: string]: number /* users */ } | null,
    linkedin: { followers, impressions, new_followers_30d: number|null, page_views: number|null, range: string|null } | null,
    youtube:  { subscribers, views_28, watch_hours_28: number|null } | null,
    bing_28:  { clicks, impressions } | null,
    note: string | null              // e.g. why a part was not read that week
  }>,
  latest: {
    date: "YYYY-MM-DD", note: string|null, gsc_last_day: string|null /* "DD/MM/YYYY" */,
    queries_total_in_gsc: number|null, queries_saved: number,
    gsc_28_totals: GscTotals|null, gsc_7_totals: GscTotals|null,
    top_queries: Array<{ query, clicks, impressions, ctr, position }>,     // ≤ 50, by clicks then impressions
    top_pages:   Array<{ page, clicks, impressions, ctr, position }>,      // ≤ 30, page = path or full URL
    countries:   Array<{ country, clicks, impressions, ctr, position }>,   // Search Console countries
    ga4: {
      range, users, sessions, views, leads, lead_users, lead_details_note: string|null,
      lead_details: Array<{ button, product, section, page, country, count }> | null,
      lead_by_button | lead_by_product | lead_by_section | lead_by_country: Array<{ name, count }> | null,
      channels: Array<{ channel, users }> | null, pages: Array<{ page, views }> | null, countries: Array<{ country, users }> | null
    } | null,
    linkedin: { range, followers, new_followers_30d, impressions, reactions, comments, reposts, page_views, unique_visitors,
                top_locations: string[] /* "Delhi 25" */, posts: Array<{ date, type, title, impressions, clicks, engagement }>,
                posts_note: string|null } | null,
    youtube: { subscribers, views_28, watch_hours_28, monthly_audience: number|null, latest_short: string|null,
               latest_short_views: number|null } | null
  },
  keywords_compared: { latest: "YYYY-MM-DD", previous: "YYYY-MM-DD" | null },
  keywords_found: number, keywords_total: number,
  keywords: Array<{
    keyword: string, page: string|null /* planned URL path */, page_name: string|null, market: string|null,
    wave: number|null, demand: string|null,
    ranking: boolean,                // a Search Console query contains all its words
    matched_query: string|null,      // the best-ranked matching query
    position: number|null, prev_position: number|null,
    change: number|null,             // prev − now: POSITIVE = moved UP (better)
    impressions: number, clicks: number   // summed over all matching queries
  }>
}
```

- Keyword matching is the same as `scripts/seo/seo_snapshot.py` (`match_targets`), checked to give identical results.
- Snapshots save only part of Search Console's queries (top by impressions, everything with clicks, and every target-keyword query). So `ranking: false` means "not in the saved queries".
- A snapshot that couldn't read Analytics or social has `ga4`, `linkedin` and `youtube` set to null, with the reason in `note`. Show "not available yet" for those.

```json
{ "snapshots": 7,
  "trend": [{ "date": "2026-12-30", "gsc_28": { "clicks": 312, "impressions": 31700, "ctr": 1, "position": 6.5 },
              "gsc_7": { "clicks": 63, "impressions": 7490, "ctr": 0.8, "position": 6.6 },
              "ga4": { "range": "2 Dec - 29 Dec 2026", "users": 661, "sessions": 765, "views": 962, "leads": 42, "lead_users": 37,
                       "leads_by_method": { "whatsapp": 37, "phone": 3, "email": 2 } },
              "channels": { "Organic Search": 384, "Direct": 313, "AI Assistant": 55 },
              "linkedin": { "followers": 215, "impressions": 133, "new_followers_30d": 3, "page_views": 40, "range": "29 Nov-28 Dec 2026" },
              "youtube": { "subscribers": 1, "views_28": 239, "watch_hours_28": 0.4 }, "bing_28": null, "note": "Fresh baseline after a gap." }],
  "latest": { "date": "2026-12-30", "top_queries": [{ "query": "u type heating element", "clicks": 2, "impressions": 22, "ctr": 9.1, "position": 7.3 }],
              "top_pages": [{ "page": "/blog/how-to-test-a-heating-element/", "clicks": 83, "impressions": 9056, "ctr": 0.9, "position": 5.8 }],
              "...": "see the type above" },
  "keywords_compared": { "latest": "2026-12-30", "previous": "2026-12-07" }, "keywords_found": 17, "keywords_total": 98,
  "keywords": [{ "keyword": "defrost heater", "page": "/applications/refrigeration-defrost/", "page_name": "Refrigeration & cold room defrost heaters",
                 "market": "India", "wave": 2, "demand": "strong", "ranking": true, "matched_query": "where is the defrost heater",
                 "position": 1, "prev_position": 8.2, "change": 7.2, "impressions": 242, "clicks": 3 }] }
```

---

## blog

Shows blog topics waiting for her yes, approved and waiting to be written, and published.

```ts
type Topic = { topic: string, target_keyword: string|null, why: string|null,
               proposed_on: string|null, approved_on: string|null, published_on: string|null,
               url: string|null, status: string|null };
{ counts: { proposed: number, approved: number, published: number },
  proposed: Topic[], approved: Topic[], published: Topic[] }
```

- `proposed` = ideas from the SEO report waiting for her yes.
- Approving a topic happens in a chat with the blog agent; the dashboard shows status only.

```json
{ "counts": { "proposed": 5, "approved": 0, "published": 6 },
  "proposed": [{ "topic": "Copper or stainless steel water heater element: which one suits your water",
                 "target_keyword": "water heater element copper vs stainless", "why": "84 impressions, position 3.4",
                 "proposed_on": "2026-12-30", "approved_on": null, "published_on": null, "url": null, "status": null }],
  "approved": [],
  "published": [{ "topic": "How to test a heating element", "target_keyword": "how to test a heating element", "why": null,
                  "proposed_on": null, "approved_on": "2026-11-02", "published_on": "2026-11-13",
                  "url": "https://www.phe.co.in/blog/how-to-test-a-heating-element/", "status": "published" }] }
```

---

## social

Shows the social calendar (LinkedIn, YouTube; Instagram is paused), the content queue, Runway credits used this week, and the Instagram pause.

```ts
type Platform = { status: string|null,           // "planned"|"scheduled"|"live"|"n/a"|"waiting-for-setup"|"needs-photo"|...
                  url: string|null, scheduled_at: string|null, live_at: string|null,   // bare IST "YYYY-MM-DDTHH:MM"
                  time_ist: string|null /* "10:30" */, format: string|null,
                  note: string|null, caption_preview: string|null /* ≤160 chars */ };
{
  weeks: Array<{ key: string, date: "YYYY-MM-DD"|null, time_ist: string|null, topic: string, kind: string|null, series: string|null,
                 linkedin: Platform|null, youtube: Platform|null,
                 instagram: Platform | { status: "paused" } | null }>,   // ALWAYS { status: "paused" } while Instagram is paused
  queue: Array<{ date: "YYYY-MM-DD"|null, key: string, series: string|null, series_name: string|null, topic: string,
                 status: string /* free text, or "not built yet" */ }>,  // oldest first
  series_list: Array<{ key, name, day: string|null, format: string|null }>,
  runway: { week_start: "YYYY-MM-DD" /* Monday */, week_end: "YYYY-MM-DD", credits_used_this_week: number,
            weekly_cap: number|null, warn_below_credits: number|null, plan: string|null,
            recent: Array<{ at: "YYYY-MM-DD", post: string|null, credits: number, note: string|null }> },   // newest first, ≤10
  instagram: { paused: boolean, since: string|null, why: string|null, resume_only_when: string|null }
}
```

- Instagram rule: show "Paused" only, never the old Instagram statuses or captions. The snapshot already replaces them with `{ status: "paused" }`.
- Captions are Vama's approved text and may contain an emoji character.

```json
{ "weeks": [{ "key": "w10", "date": "2026-12-30", "time_ist": "10:30", "topic": "Gulf & Vietnam", "kind": "flyer", "series": null,
              "linkedin": { "status": "planned", "url": null, "scheduled_at": null, "live_at": null, "time_ist": "10:30", "format": "document",
                            "note": null, "caption_preview": "Building equipment in the Gulf or Vietnam? …" },
              "youtube": { "status": "n/a", "url": null, "scheduled_at": null, "live_at": null, "time_ist": null, "format": "skip", "note": null, "caption_preview": null },
              "instagram": { "status": "paused" } }],
  "queue": [{ "date": "2027-01-08", "key": "s0108", "series": "inside", "series_name": "Inside the machine", "topic": "Inside a hood dishwasher", "status": "not built yet" }],
  "series_list": [{ "key": "inside", "name": "Inside the machine", "day": "fri", "format": "reel 15–20 s" }],
  "runway": { "week_start": "2026-12-28", "week_end": "2027-01-03", "credits_used_this_week": 0, "weekly_cap": 40, "warn_below_credits": 80,
              "plan": "Free plan, images only.", "recent": [{ "at": "2026-11-22", "post": "s1130", "credits": 4, "note": "(lab water bath)" }] },
  "instagram": { "paused": true, "since": "2026-12-01", "why": "Account disabled by Instagram on 26 Nov 2026.", "resume_only_when": "Vama says so in chat" } }
```

---

## tenders

Shows every tender in the register: buyer, items, closing date, what was decided, and why.

```ts
{
  total: number,
  by_status:  { [status: "missed"|"skipped"|"bid_prepared"|string]: number },
  by_verdict: { [verdict: "too_late"|"forward"|"maybe"|"skip"|string]: number },
  entries: Array<{
    id: string,                      // Tender ID (tbid)
    tender_no: string|null, buyer: string, items: string, location: string|null,
    end_date: "YYYY-MM-DD"|null, end_time: string|null, value: string|null, portal: string|null,
    alert_at: string|null,           // bare IST "YYYY-MM-DD HH:MM", when the alert arrived
    status: string|null, verdict: string|null, reason: string|null, matched: string[],   // keywords that matched
    folder: string|null, report: string|null,   // local Mac paths (text only, not links)
    last_update: { at: string|null, status: string|null, note: string|null } | null
  }>                                 // latest closing date first
}
```

```json
{ "total": 15, "by_status": { "missed": 8, "skipped": 6, "bid_prepared": 1 }, "by_verdict": { "too_late": 7, "maybe": 3, "skip": 3, "forward": 2 },
  "entries": [{ "id": "46954760", "tender_no": null, "buyer": "Example State Power Corporation",
                "items": "Supply of U shaped heating element 160 mm for dryer 1.5 kW 415 V", "location": "Example City, Uttar Pradesh",
                "end_date": "2026-11-02", "end_time": null, "value": null, "portal": null, "alert_at": "2026-10-27 11:05",
                "status": "missed", "verdict": "too_late", "reason": "closes in -11 day(s)", "matched": ["heating element", "u shaped"],
                "folder": null, "report": null, "last_update": { "at": "2026-11-13T23:51+05:30", "status": "missed", "note": "closes in -11 day(s)" } }] }
```

---

## switches

Shows what is stopped, paused or on hold, since when, and why, all in one place.

```ts
{ switches: Array<{
    key: "cold_whatsapp" | "stall_star_whatsapp" | "instagram" | "sales_navigator" | "zoho" | `hold:${list}`,
    name: string,
    state: "stopped" | "on" | "hold",
    label: "Stopped" | "Paused" | "Cancelled" | "Switched off" | "Stopped for 48 hours" | "On hold" | "On",   // show this word
    since: string | null,            // "YYYY-MM-DD" or ISO
    until?: string | null,           // stall ★ 48-hour stop only
    why: string,                     // one plain line
    detail?: string | null,          // cold_whatsapp: the original note
    list?: string                    // hold rows: the list slug
  }> }
```

- Today's rows, in order:
  - cold WhatsApp (stopped since 16 Nov 2026);
  - stall ★ WhatsApp (on; sent only in runs she starts);
  - Instagram (Paused);
  - Sales Navigator (Cancelled 30 Dec 2026);
  - Zoho (Paused since 14 Nov 2026);
  - one `hold:<list>` row for each Gmail list on hold since 29 Dec 2026, saying "On hold until you approve a new campaign for this list."
- These rows are information only: no buttons. Changing a switch happens in a chat.

```json
{ "switches": [
  { "key": "cold_whatsapp", "name": "Cold WhatsApp campaign messages", "state": "stopped", "label": "Stopped", "since": "2026-11-16T17:00:00+05:30",
    "why": "WhatsApp restricted your number on 16 Nov 2026 after 49 first-contact messages. Stays stopped until you decide how to continue.", "detail": "…" },
  { "key": "instagram", "name": "Instagram", "state": "stopped", "label": "Paused", "since": "2026-12-01",
    "why": "Instagram disabled the account on 26 Nov 2026. Paused in every agent until you say so." },
  { "key": "hold:pharma", "list": "pharma", "name": "Emails to \"Pharma OEMs\"", "state": "hold", "label": "On hold", "since": "2026-12-29",
    "why": "On hold until you approve a new campaign for this list." } ] }
```

---

## campaign_proposals

The 7 campaigns drafted on 29 Dec 2026 (design: `MARKETING_CAMPAIGN_MONTHS.md`) and where each stands. Used by Campaigns → Waiting for your OK, the Today line "campaigns waiting for your OK", and the `campaign_approve` request check.

Source on the Mac: `data/outreach/campaign_proposals.json`, built by `scripts/outreach/campaign_month/proposals.cjs` from `campaigns_2027/campaigns_ordered.json` + `meta.json`, with list counts read from the app database (read-only). The dashboard-requests agent changes a status with `proposals.cjs set <key> approved|not_now`; the next push (every 30 minutes) shows it.

```ts
{ version: 1,
  counts_at: string | null,               // ISO: when the people counts were read from the app database
  limits: { new_per_day: 20, total_per_day: 40 } | null,   // shared by ALL campaigns per send day (kk-star included)
  total: number,
  by_status: { proposed?: number, approved?: number, not_now?: number },
  campaigns: Array<{
    key: string,                          // "kk-star" | "israel-after" | "kk-general" | "gulf-trip" | "pharma-lab" | "africa-partners" | "vietnam"
    order: number | null,                 // 1..7, the order Vama saw on 29 Dec
    name: string, short_name: string | null,
    status: "proposed" | "approved" | "not_now",
    approved_on: string | null,           // YYYY-MM-DD (IST)
    decided_on: string | null,            // YYYY-MM-DD: the last approve / not-now
    request_id: number | null,            // the marketing_requests row that changed it, if any
    lists: Array<{ segment: string, name: string | null, country: string | null,
                   people: number | null, with_email: number | null,
                   open_with_email: number | null }>,   // open = with email and not stopped / not a customer
    lists_missing: Array<{ segment: string, name: string | null, why: string | null }>,   // e.g. no UAE list yet
    people: number | null, with_email: number | null,
    first_emails: number | null,          // sum of open_with_email: at most this many first emails
    audience: string | null, goal: string | null,
    window: { from: string | null, to: string | null },   // YYYY-MM-DD, first and last planned touch
    channels: string[],                   // ["email"] or ["email", "whatsapp"]
    touches: Array<{
      n: number | null, channel: string | null,            // "email" | "whatsapp" | "email+whatsapp" | "call" | "visit"
      date: string | null,                // YYYY-MM-DD of the first send of this touch, if fixed
      date_rule: string | null, send_time: string | null,  // plain words from the plan
      audience: string | null, purpose: string | null,
      subject: string | null,
      email_text: string | null,          // the approved text; **bold** marks bold; may name variants in [brackets]
      bold: string[], whatsapp_text: string | null, link: string | null, word_count: number | null,
      photo: string[],                    // photo file names named by the plan
      photo_note: string | null,
      photos_missing: string[]            // named photos not found in phe-claude-code/output/
    }>,
    open_questions: string[],             // questions for Vama written with the plan
    notes: string[],
    blockers: Array<{ what: "list_missing" | "photo_missing" | "flyer_missing", touch: number | null, list: string | null, text: string }>
  }> }
```

- Large (about 165 KB on 1 Jan 2027, almost all of it `touches[].email_text`). It comes with the normal GET today; if that list gets slow, move it to the on-demand keys and give the Today line a small summary instead.
- Statuses: a new campaign is `proposed`; `approved` after her "Approve this campaign"; `not_now` after "Not now" (she can still approve it later). `kk-star` is `approved` (29 Dec 2026).
- A `blockers` row means some emails of that campaign cannot go yet (a flyer or photo missing, a list missing). The month file leaves those emails out and lists the same blocker.
- No email addresses or phone numbers: hidden on the Mac (`(email hidden)`, `(number hidden)`) and scrubbed again by the pusher.

```json
{ "version": 1, "counts_at": "2027-01-01T06:00:00.000Z", "limits": { "new_per_day": 20, "total_per_day": 40 },
  "total": 2, "by_status": { "approved": 1, "proposed": 1 },
  "campaigns": [
    { "key": "example-lab", "order": 5, "name": "Example Lab Makers 2027", "short_name": "Example Lab", "status": "proposed",
      "approved_on": null, "decided_on": null, "request_id": null,
      "lists": [ { "segment": "example-lab", "name": "Example lab makers", "country": "India", "people": 40, "with_email": 35, "open_with_email": 33 } ],
      "lists_missing": [], "people": 40, "with_email": 35, "first_emails": 33,
      "audience": "Makers of example ovens who visited the stall.", "goal": "One photo or drawing from each.",
      "window": { "from": "2027-01-12", "to": "2027-03-19" }, "channels": ["email"],
      "touches": [ { "n": 1, "channel": "email", "date": "2027-01-12", "date_rule": "Tuesday", "send_time": "10:30 IST",
        "audience": "All 33", "purpose": "First email", "subject": "Oven heaters matched from one photo",
        "email_text": "Hello Example team,\n\nI'm Vama from **Peena Heat Elements** …", "bold": ["Peena Heat Elements"],
        "whatsapp_text": null, "link": "https://www.phe.co.in/", "word_count": 70,
        "photo": ["05 Example photo.jpg"], "photo_note": null, "photos_missing": [] } ],
      "open_questions": ["Which days can you host plant visits?"], "notes": [],
      "blockers": [ { "what": "flyer_missing", "touch": 5, "list": null, "text": "Touch 5: the flyer example-flyer.jpg is not in phe-claude-code/output/ yet, so those emails cannot go." } ] } ] }
```
