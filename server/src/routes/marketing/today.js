// Marketing dashboard: the "Today" page's own API, mounted at /api/marketing/today.
// The parent router (./index.js) already requires the owner's login for everything here.
// READ ONLY: only SELECTs. No hard deletes; no WhatsApp, Zalo, SMS or Zoho sends.
//
//   GET /api/marketing/today/day?date=YYYY-MM-DD   (default: today in India; at most 31 days back)
//     → everything the database recorded on that one day, for the "What happened" timeline:
//       {
//         date, today, timezone, generated_at,
//         touches:        { total, capped, groups: [{ segment, channel, touch_key, n, first_at, last_at,
//                                                     items: [{ prospect_id, company, done_at, note, done_by }] }] },
//         status_changes: { total, capped, items: [{ id, prospect_id, company, segment, from_status, to_status, note,
//                                                    changed_at, changed_by, is_note }] },
//         new_leads:      { total, by_segment: [{ segment, n, first_at, last_at }],
//                           enquiries: [{ id, company, contact_role, city, state, country, product_fit, application,
//                                         status, priority, source, created_at }] },
//         errors: { [part]: message }   // a part that failed is null; the rest still comes back
//       }
//     The overview (/api/marketing/overview) only has today's touches as totals and the newest
//     20 enquiries; this adds who was touched, every status change and every new lead of the day,
//     and works for yesterday too.
const router = require('express').Router();
const { getDB } = require('../../db');

const TZ = 'Asia/Kolkata';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS_BACK = 31;
const STATUS_LIMIT = 300;
const TOUCH_LIMIT = 1000;
const ITEMS_PER_GROUP = 60;
const ENQUIRY_LIMIT = 60;

const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const dayNum = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// The day runs from midnight to midnight India time. Comparing with these two timestamps
// (instead of converting every row) lets Postgres use plain ranges.
const FROM = `($1::date::timestamp AT TIME ZONE '${TZ}')`;
const TO = `(($1::date + 1)::timestamp AT TIME ZONE '${TZ}')`;

router.get('/day', safe(async (req, res) => {
  const today = istToday();
  const date = String(req.query.date || today).trim();
  if (!DAY.test(date) || Number.isNaN(Date.parse(date))) {
    return res.status(400).json({ error: 'The day must look like 2026-12-31.' });
  }
  const back = dayNum(today) - dayNum(date);
  if (back < 0) return res.status(400).json({ error: 'That day has not happened yet.' });
  if (back > MAX_DAYS_BACK) return res.status(400).json({ error: `Pick a day within the last ${MAX_DAYS_BACK} days.` });

  const db = getDB();
  const errors = {};
  const part = async (name, fn) => {
    try { return await fn(); } catch (e) { errors[name] = e.message; return null; }
  };

  const [touches, statusChanges, newLeads] = await Promise.all([

    // ── Messages recorded against leads (one row = one touch) ────────────────
    part('touches', async () => {
      const [rows, [{ total }]] = await Promise.all([
        db.all(`
          SELECT t.prospect_id, p.company, t.segment, t.channel, t.touch_key, t.note, t.done_at, u.name AS done_by
          FROM prospect_touches t
          LEFT JOIN prospects p ON p.id = t.prospect_id
          LEFT JOIN users u ON u.id = t.done_by
          WHERE t.done_at >= ${FROM} AND t.done_at < ${TO}
          ORDER BY t.done_at DESC, t.id DESC
          LIMIT ${TOUCH_LIMIT}`, [date]),
        db.all(`SELECT COUNT(*)::int AS total FROM prospect_touches WHERE done_at >= ${FROM} AND done_at < ${TO}`, [date]),
      ]);
      const groups = new Map();
      for (const r of rows) {
        const k = `${r.segment}|${r.channel}|${r.touch_key}`;
        let g = groups.get(k);
        if (!g) {
          g = { segment: r.segment, channel: r.channel, touch_key: r.touch_key, n: 0, first_at: r.done_at, last_at: r.done_at, items: [] };
          groups.set(k, g);
        }
        g.n += 1;
        if (r.done_at < g.first_at) g.first_at = r.done_at;
        if (r.done_at > g.last_at) g.last_at = r.done_at;
        if (g.items.length < ITEMS_PER_GROUP) {
          g.items.push({ prospect_id: r.prospect_id, company: r.company, done_at: r.done_at, note: r.note, done_by: r.done_by });
        }
      }
      return { total, capped: total > rows.length, groups: [...groups.values()].sort((a, b) => b.last_at - a.last_at) };
    }),

    // ── Status changes and notes ─────────────────────────────────────────────
    part('status_changes', async () => {
      const [items, [{ total }]] = await Promise.all([
        db.all(`
          SELECT l.id, l.prospect_id, p.company, p.segment, l.from_status, l.to_status, l.note, l.changed_at,
                 u.name AS changed_by, (l.from_status IS NOT DISTINCT FROM l.to_status) AS is_note
          FROM prospect_status_log l
          LEFT JOIN prospects p ON p.id = l.prospect_id
          LEFT JOIN users u ON u.id = l.changed_by
          WHERE l.changed_at >= ${FROM} AND l.changed_at < ${TO}
          ORDER BY l.changed_at DESC, l.id DESC
          LIMIT ${STATUS_LIMIT}`, [date]),
        db.all(`SELECT COUNT(*)::int AS total FROM prospect_status_log WHERE changed_at >= ${FROM} AND changed_at < ${TO}`, [date]),
      ]);
      return { total, capped: total > items.length, items };
    }),

    // ── Leads added that day (enquiries in full, other lists as counts) ──────
    part('new_leads', async () => {
      const [bySegment, enquiries] = await Promise.all([
        db.all(`
          SELECT segment, COUNT(*)::int AS n, MIN(created_at) AS first_at, MAX(created_at) AS last_at
          FROM prospects
          WHERE created_at >= ${FROM} AND created_at < ${TO}
          GROUP BY segment ORDER BY MAX(created_at) DESC`, [date]),
        db.all(`
          SELECT id, company, contact_role, city, state, country, product_fit, application, status, priority, source, created_at
          FROM prospects
          WHERE segment = 'inbound-enquiries' AND created_at >= ${FROM} AND created_at < ${TO}
          ORDER BY created_at DESC, id DESC
          LIMIT ${ENQUIRY_LIMIT}`, [date]),
      ]);
      return { total: bySegment.reduce((s, r) => s + r.n, 0), by_segment: bySegment, enquiries };
    }),
  ]);

  res.json({
    date,
    today,
    timezone: TZ,
    generated_at: new Date().toISOString(),
    touches,
    status_changes: statusChanges,
    new_leads: newLeads,
    errors,
  });
}));

module.exports = router;
