# Marketing snapshots (Mac-side figures)

Some figures for the `/marketing` dashboard exist only as files on Vama's Mac: agent state and logs, SEO snapshots, and the Claude app's list of scheduled tasks. A Mac script copies a summary of them into the production table `marketing_snapshots` every 30 minutes (launchd).

- **Script:** `/Users/vamashah/Desktop/Clients - AHM/phe-claude-code/scripts/marketing/push_snapshot.cjs`
  - `node push_snapshot.cjs` writes to the live database.
  - `node push_snapshot.cjs --dry` prints each key's size and a sample, and writes nothing.
  - `node push_snapshot.cjs --dry --show=<key>` prints one key in full, and writes nothing.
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
- **API:** `GET /api/marketing/snapshots` returns `{ items: { [key]: { data, updated_at } } }`. The client reads it with `useSnapshots()`.
- **Freshness:** `updated_at` is set on every push. If it is more than 3 hours old, show in amber: "Your Mac may be asleep, so these figures may be old." Every key is pushed on each run, so `meta.data.pushed_at` is the same moment, give or take a few seconds.
- **Errors:** if a source file can't be read, that key's data is `{ "error": "<message>" }` and the other keys are still written. Always check `data.error` first, and show "not available yet" when it is set.
- **Privacy:**
  - No email addresses or phone numbers appear anywhere, with two exceptions:
    - `kk_star.calls[].phone`, because she needs it to call;
    - `enquiries.entries[].gmailUrl`, a link that opens the thread in her own Gmail (it contains her own address as `authuser`).
  - Free-text fields have any email replaced by `(email hidden)` and any phone number by `(number hidden)`.
- **Times:** fields named `*_at` / `at` are ISO-8601 timestamps. Many carry `+05:30` (IST) or `Z` (UTC); parse them with `new Date()`. Some agent-written fields are bare IST strings like `"2026-12-31 12:06"` or plain dates `"2026-12-31"`; this is noted beside each one. Plain `YYYY-MM-DD` dates are IST calendar days.
- **Words for the UI:**
  - "list" = the app's segment. The snapshot keeps the slug in `list` and gives a friendly `name` where it is useful.
  - "touch" = one planned message (an email or a WhatsApp) in a campaign's sequence.

Keys: `meta`, `agents`, `kk_star`, `gmail`, `enquiries`, `replies`, `wa_replies`, `seo`, `blog`, `social`, `tenders`, `switches`.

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
