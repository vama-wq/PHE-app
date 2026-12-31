// Marketing dashboard overview (owner, 31 Dec 2026: "make a different dashboard for all my
// marketing and agent stuff"). Everything here is read from the database the agents write
// to, so it is always live. READ ONLY: only SELECTs.
//
//   const { buildOverview } = require('./marketingOverview');
//   const data = await buildOverview(getDB());          // the app's db wrapper (has .all)
//   const data = await buildOverview(new Pool({...}));  // or a plain pg Pool / Client (has .query)
//
// "Today" is the calendar day in India (Asia/Kolkata). "Last 7 days" = today and the 6 days
// before it. If one part fails (a table missing, a slow query) the rest still comes back and
// errors[part] says what went wrong; that part is null.

const TZ = 'Asia/Kolkata';
const STATUSES = ['new', 'exported', 'contacted', 'replied', 'interested', 'quoted', 'won', 'not_interested', 'skip'];
// Mirrors routes/linkedin.js: at most 15 invitations a day and 80 in 7 days.
const LI_DAILY = 15;
const LI_WEEKLY_CAP = 80;

const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });   // YYYY-MM-DD
const zeroStatuses = () => Object.fromEntries(STATUSES.map((s) => [s, 0]));

function lastDays(today, n) {
  const [y, m, d] = today.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  return out;
}

async function buildOverview(db) {
  const all = typeof db.all === 'function'
    ? (sql, params = []) => db.all(sql, params)
    : async (sql, params = []) => (await db.query(sql, params)).rows;
  const today = istToday();
  const days7 = lastDays(today, 7);
  const errors = {};
  const part = async (name, fn) => {
    try { return await fn(); } catch (e) { errors[name] = e.message; return null; }
  };

  const [prospects, touches, statusChanges, enquiries, social, linkedin] = await Promise.all([

    // ── Prospects per list, with a count per status ──────────────────────────
    part('prospects', async () => {
      const [lists, byStatus] = await Promise.all([
        all(`SELECT segment,
               COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE priority = 'H')::int AS high_priority,
               COUNT(*) FILTER (WHERE coalesce(email, '') <> '')::int AS with_email,
               COUNT(*) FILTER (WHERE coalesce(phone, '') <> '')::int AS with_phone,
               COUNT(*) FILTER (WHERE customer_id IS NOT NULL)::int AS linked_customers,
               COUNT(*) FILTER (WHERE (created_at AT TIME ZONE '${TZ}')::date = $1::date)::int AS added_today,
               COUNT(*) FILTER (WHERE (created_at AT TIME ZONE '${TZ}')::date >= $1::date - 6)::int AS added_7d,
               MAX(created_at) AS newest_at
             FROM prospects GROUP BY segment ORDER BY segment`, [today]),
        all(`SELECT segment, coalesce(status, 'new') AS status, COUNT(*)::int AS n
             FROM prospects GROUP BY 1, 2`),
      ]);
      const bySeg = new Map(lists.map((r) => [r.segment, { ...r, by_status: zeroStatuses() }]));
      const totals = { total: 0, by_status: zeroStatuses() };
      for (const r of byStatus) {
        const seg = bySeg.get(r.segment);
        if (seg) seg.by_status[r.status] = (seg.by_status[r.status] || 0) + r.n;
        totals.by_status[r.status] = (totals.by_status[r.status] || 0) + r.n;
        totals.total += r.n;
      }
      return { lists: [...bySeg.values()], totals, statuses: STATUSES };
    }),

    // ── Touches (one message to a lead) today and in the last 7 days ─────────
    part('touches', async () => {
      const [rows, daily] = await Promise.all([
        all(`SELECT segment, channel, touch_key,
               COUNT(*) FILTER (WHERE (done_at AT TIME ZONE '${TZ}')::date = $1::date)::int AS today,
               COUNT(*)::int AS last7,
               MAX(done_at) AS last_at
             FROM prospect_touches
             WHERE (done_at AT TIME ZONE '${TZ}')::date >= $1::date - 6
             GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, [today]),
        all(`SELECT ((done_at AT TIME ZONE '${TZ}')::date)::text AS day, channel, COUNT(*)::int AS n
             FROM prospect_touches
             WHERE (done_at AT TIME ZONE '${TZ}')::date >= $1::date - 6
             GROUP BY 1, 2`, [today]),
      ]);
      const seg = new Map();
      for (const r of rows) {
        const k = `${r.segment}|${r.channel}`;
        const cur = seg.get(k) || { segment: r.segment, channel: r.channel, today: 0, last7: 0 };
        cur.today += r.today; cur.last7 += r.last7;
        seg.set(k, cur);
      }
      const perDay = days7.map((day) => {
        const out = { day, total: 0, by_channel: {} };
        for (const r of daily.filter((x) => x.day === day)) { out.by_channel[r.channel] = r.n; out.total += r.n; }
        return out;
      });
      return {
        today_total: rows.reduce((s, r) => s + r.today, 0),
        last7_total: rows.reduce((s, r) => s + r.last7, 0),
        by_segment_channel: [...seg.values()],
        by_touch: rows,
        per_day: perDay,
      };
    }),

    // ── Status changes (and notes) today and in the last 7 days ──────────────
    part('status_changes', async () => {
      const rows = await all(`
        SELECT l.id, l.prospect_id, p.company, p.segment, l.from_status, l.to_status, l.note, l.changed_at,
               u.name AS changed_by,
               ((l.changed_at AT TIME ZONE '${TZ}')::date = $1::date) AS is_today,
               (l.from_status IS NOT DISTINCT FROM l.to_status) AS is_note
        FROM prospect_status_log l
        LEFT JOIN prospects p ON p.id = l.prospect_id
        LEFT JOIN users u ON u.id = l.changed_by
        WHERE (l.changed_at AT TIME ZONE '${TZ}')::date >= $1::date - 6
        ORDER BY l.changed_at DESC, l.id DESC
        LIMIT 500`, [today]);
      // Counts come from the database, so they stay right even when the list is cut at 500.
      const counts = await all(`
        SELECT to_status, COUNT(*)::int AS last7,
               COUNT(*) FILTER (WHERE (changed_at AT TIME ZONE '${TZ}')::date = $1::date)::int AS today
        FROM prospect_status_log
        WHERE (changed_at AT TIME ZONE '${TZ}')::date >= $1::date - 6
          AND from_status IS DISTINCT FROM to_status
        GROUP BY to_status`, [today]);
      const pick = (field) => Object.fromEntries(counts.filter((c) => c[field]).map((c) => [c.to_status, c[field]]));
      return {
        today_count: counts.reduce((n, c) => n + c.today, 0),
        last7_count: counts.reduce((n, c) => n + c.last7, 0),
        today_by_status: pick('today'),
        last7_by_status: pick('last7'),
        capped: rows.length === 500,
        items: rows,
      };
    }),

    // ── Newest enquiries (the Enquiries list) ────────────────────────────────
    part('enquiries', async () => {
      const [items, [counts]] = await Promise.all([
        all(`SELECT id, company, contact_role, city, state, country, product_fit, application, status, source, priority,
               created_at, left(notes, 300) AS notes, (length(notes) > 300) AS notes_trimmed
             FROM prospects WHERE segment = 'inbound-enquiries'
             ORDER BY created_at DESC NULLS LAST, id DESC LIMIT 20`),
        all(`SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE (created_at AT TIME ZONE '${TZ}')::date = $1::date)::int AS today,
               COUNT(*) FILTER (WHERE (created_at AT TIME ZONE '${TZ}')::date >= $1::date - 6)::int AS last7,
               COUNT(*) FILTER (WHERE coalesce(status, 'new') = 'new')::int AS still_new
             FROM prospects WHERE segment = 'inbound-enquiries'`, [today]),
      ]);
      return { ...counts, items };
    }),

    // ── Social plan weeks ────────────────────────────────────────────────────
    part('social', async () => {
      const rows = await all(`
        SELECT s.week_key, s.post_date::text AS post_date, s.topic, s.status, s.approved_at, ua.name AS approved_by,
               s.change_note, s.change_at, s.updated_at
        FROM social_plan s LEFT JOIN users ua ON ua.id = s.approved_by
        ORDER BY s.post_date, s.week_key`);
      const weeks = rows.map((w) => ({
        ...w,
        // draft = written by the agent, waiting for the owner's OK; changes_requested = back with the agent
        waiting_for: w.status === 'draft' ? 'owner' : w.status === 'changes_requested' ? 'agent' : null,
        is_past: w.post_date < today,
      }));
      return {
        weeks,
        waiting_for_you: weeks.filter((w) => w.waiting_for === 'owner' && !w.is_past).length,
        with_agent: weeks.filter((w) => w.waiting_for === 'agent' && !w.is_past).length,
        past_not_approved: weeks.filter((w) => w.status !== 'approved' && w.is_past).length,
        next_week: weeks.find((w) => !w.is_past) || null,
      };
    }),

    // ── LinkedIn: same counting rules as routes/linkedin.js ──────────────────
    part('linkedin', async () => {
      const [[s], [extra], [check]] = await Promise.all([
        all(`SELECT
               COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE sent_at IS NOT NULL)::int AS sent,
               COUNT(*) FILTER (WHERE sent_at IS NOT NULL AND accepted_on IS NULL)::int AS pending,
               COUNT(*) FILTER (WHERE accepted_on IS NOT NULL)::int AS accepted,
               COUNT(*) FILTER (WHERE thanked_at IS NOT NULL)::int AS thanked,
               COUNT(*) FILTER (WHERE accepted_on IS NOT NULL AND thanked_at IS NULL AND skipped_at IS NULL)::int AS thank_yous_due,
               COUNT(*) FILTER (WHERE sent_at IS NULL AND skipped_at IS NULL AND accepted_on IS NULL)::int AS unsent_left,
               COUNT(*) FILTER (WHERE sent_at IS NULL AND skipped_at IS NULL AND accepted_on IS NULL
                                  AND (plan_date IS NULL OR plan_date <= $1::date))::int AS due_now,
               COUNT(*) FILTER (WHERE sent_at >= NOW() - INTERVAL '7 days' AND sent_how = 'app')::int AS sent_7d,
               COUNT(*) FILTER (WHERE (sent_at AT TIME ZONE '${TZ}')::date = $1::date AND sent_how = 'app')::int AS sent_today,
               COUNT(*) FILTER (WHERE added_at >= NOW() - INTERVAL '1 day' AND source = 'agent')::int AS added_today,
               COUNT(*) FILTER (WHERE check_note LIKE 'NOT FOUND%' AND accepted_on IS NULL AND skipped_at IS NULL)::int AS not_found
             FROM li_people`, [today]),
        all(`SELECT
               (SELECT COUNT(*)::int FROM li_groups WHERE status = 'suggested') AS groups_suggested,
               (SELECT COUNT(*)::int FROM li_groups WHERE status = 'requested') AS groups_requested,
               (SELECT COUNT(*)::int FROM li_groups WHERE status = 'joined') AS groups_joined,
               (SELECT COUNT(*)::int FROM li_group_posts WHERE status = 'ready') AS group_posts_ready,
               (SELECT COUNT(*)::int FROM li_ideas WHERE done_at IS NULL) AS ideas_open`),
        all(`SELECT checked_at, connections_read, pending, accepted_new, note FROM li_checks ORDER BY checked_at DESC LIMIT 1`),
      ]);
      const room = Math.max(0, Math.min(LI_DAILY - s.sent_today, LI_WEEKLY_CAP - s.sent_7d));
      return {
        ...s,
        ...extra,
        daily_limit: LI_DAILY,
        weekly_cap: LI_WEEKLY_CAP,
        room_today: room,
        invites_due_today: Math.min(s.due_now, room),
        last_check: check || null,
      };
    }),
  ]);

  return {
    generated_at: new Date().toISOString(),
    today,
    timezone: TZ,
    last7: { from: days7[0], to: today },
    prospects,
    touches,
    status_changes: statusChanges,
    enquiries,
    social,
    linkedin,
    errors,
  };
}

module.exports = { buildOverview, istToday, STATUSES };
