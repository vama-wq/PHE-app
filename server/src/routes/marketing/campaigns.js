// Marketing dashboard: the "campaigns" tab's own API, mounted at /api/marketing/campaigns.
// The parent router (./index.js) already requires the owner's login for everything here.
// READ ONLY: every route is a SELECT. No hard deletes; no WhatsApp, Zalo, SMS or Zoho sends.
//
//   GET /people?segment=<list>   (default: the stall ★ list)
//       → { segment, generated_at, total, ticks_total, last_tick_at, touch_keys, people: [...] }
//       One lean row per lead on the list (no message texts, no email or phone), with
//         tier  — from campaign_sequence (stall ★: A, B, C or X), else null
//         plan  — { [touch]: { email: bool, wa: bool, status: '<where it stands>' } } from campaign_sequence
//         ticks — { [touch]: { [channel]: done_at } } from prospect_touches (what was really sent)
//       Used by the Campaigns page's people table instead of GET /api/prospects?segment=…, which
//       sends every column (the stall ★ list is ~400 kB with the message texts).
//
//   GET /touches?segment=<list>  (segment required)
//       → { segment, by_prospect: { [prospect_id]: { [touch]: { [channel]: done_at } } },
//           totals: [{ touch_key, channel, n, first_at, last_at }] }
//
//   GET /lists
//       → { generated_at, lists: [{ segment, total, by_status, with_email, with_phone, high_priority,
//            newest_at, touched_people, last_touch_at, touches: [{ touch_key, channel, n, first_at, last_at }] }] }
//       Every list in the database with a count per status and every message ever recorded for it.
const router = require('express').Router();
const { getDB } = require('../../db');

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const STALL = 'khadya-khurak-stall-star';
const SEGMENT_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const STATUSES = ['new', 'exported', 'contacted', 'replied', 'interested', 'quoted', 'won', 'not_interested', 'skip'];
const STATUS_MAX = 300;

function segmentFrom(req, fallback) {
  const s = String(req.query.segment || fallback || '').trim().toLowerCase();
  return SEGMENT_RE.test(s) ? s : null;
}

// t1 < t3 < t10, then anything else by name.
function touchSort(a, b) {
  const na = /^t(\d+)$/.exec(a); const nb = /^t(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  if (na) return -1;
  if (nb) return 1;
  return a.localeCompare(b);
}

// campaign_sequence is TEXT holding JSON (stall ★: { kk_star, tier, touches: { t1: { email, wa, status } } }).
function parseSequence(text) {
  if (!text) return null;
  try {
    const v = typeof text === 'string' ? JSON.parse(text) : text;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function planFrom(seq) {
  const out = {};
  const touches = seq && seq.touches && typeof seq.touches === 'object' ? seq.touches : null;
  if (!touches) return out;
  for (const [key, t] of Object.entries(touches)) {
    if (!t || typeof t !== 'object') continue;
    out[key] = {
      email: !!t.email,
      wa: !!t.wa,
      status: t.status ? String(t.status).slice(0, STATUS_MAX) : null,
    };
  }
  return out;
}

const iso = (v) => (v instanceof Date ? v.toISOString() : v || null);

router.get('/people', safe(async (req, res) => {
  const segment = segmentFrom(req, STALL);
  if (!segment) return res.status(400).json({ error: 'That list name is not valid.' });
  const db = getDB();
  const [rows, ticks] = await Promise.all([
    db.all(`
      SELECT id, company, contact_role AS person, city, state, country, priority, coalesce(status, 'new') AS status,
             source, customer_id, created_at, campaign_sequence,
             (coalesce(email, '') <> '') AS has_email,
             (coalesce(phone, '') <> '' OR coalesce(office_phone, '') <> '') AS has_phone
      FROM prospects WHERE segment = $1
      ORDER BY CASE priority WHEN 'H' THEN 0 WHEN 'M' THEN 1 ELSE 2 END, company`, [segment]),
    db.all(`
      SELECT t.prospect_id, t.touch_key, t.channel, t.done_at
      FROM prospect_touches t JOIN prospects p ON p.id = t.prospect_id
      WHERE p.segment = $1
      ORDER BY t.done_at`, [segment]),
  ]);

  const tickMap = new Map();
  const keys = new Set();
  let lastTick = null;
  for (const t of ticks) {
    const at = iso(t.done_at);
    if (!tickMap.has(t.prospect_id)) tickMap.set(t.prospect_id, {});
    const p = tickMap.get(t.prospect_id);
    (p[t.touch_key] ||= {})[t.channel] = at;
    keys.add(t.touch_key);
    if (at && (!lastTick || at > lastTick)) lastTick = at;
  }

  const people = rows.map((r) => {
    const seq = parseSequence(r.campaign_sequence);
    const plan = planFrom(seq);
    Object.keys(plan).forEach((k) => keys.add(k));
    const tier = seq && typeof seq.tier === 'string' ? seq.tier.slice(0, 3) : null;
    return {
      id: r.id,
      company: r.company,
      person: r.person,
      city: r.city,
      state: r.state,
      country: r.country,
      priority: r.priority,
      status: r.status,
      source: r.source,
      customer_id: r.customer_id,
      created_at: iso(r.created_at),
      has_email: r.has_email,
      has_phone: r.has_phone,
      tier,
      plan,
      ticks: tickMap.get(r.id) || {},
    };
  });

  res.json({
    segment,
    generated_at: new Date().toISOString(),
    total: people.length,
    ticks_total: ticks.length,
    last_tick_at: lastTick,
    touch_keys: [...keys].sort(touchSort),
    people,
  });
}));

router.get('/touches', safe(async (req, res) => {
  if (!req.query.segment) return res.status(400).json({ error: 'Say which list: ?segment=<list>.' });
  const segment = segmentFrom(req);
  if (!segment) return res.status(400).json({ error: 'That list name is not valid.' });
  const db = getDB();
  const [rows, totals] = await Promise.all([
    db.all(`SELECT prospect_id, touch_key, channel, done_at FROM prospect_touches WHERE segment = $1 ORDER BY done_at`, [segment]),
    db.all(`SELECT touch_key, channel, COUNT(*)::int AS n, MIN(done_at) AS first_at, MAX(done_at) AS last_at
            FROM prospect_touches WHERE segment = $1 GROUP BY 1, 2`, [segment]),
  ]);
  const byProspect = {};
  for (const r of rows) ((byProspect[r.prospect_id] ||= {})[r.touch_key] ||= {})[r.channel] = iso(r.done_at);
  res.json({
    segment,
    by_prospect: byProspect,
    totals: totals
      .map((t) => ({ ...t, first_at: iso(t.first_at), last_at: iso(t.last_at) }))
      .sort((a, b) => touchSort(a.touch_key, b.touch_key) || a.channel.localeCompare(b.channel)),
  });
}));

router.get('/lists', safe(async (req, res) => {
  const db = getDB();
  const [lists, byStatus, touches, touched] = await Promise.all([
    db.all(`SELECT segment,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE priority = 'H')::int AS high_priority,
              COUNT(*) FILTER (WHERE coalesce(email, '') <> '')::int AS with_email,
              COUNT(*) FILTER (WHERE coalesce(phone, '') <> '' OR coalesce(office_phone, '') <> '')::int AS with_phone,
              MAX(created_at) AS newest_at
            FROM prospects GROUP BY segment`),
    db.all(`SELECT segment, coalesce(status, 'new') AS status, COUNT(*)::int AS n FROM prospects GROUP BY 1, 2`),
    db.all(`SELECT segment, touch_key, channel, COUNT(*)::int AS n, MIN(done_at) AS first_at, MAX(done_at) AS last_at
            FROM prospect_touches GROUP BY 1, 2, 3`),
    db.all(`SELECT segment, COUNT(DISTINCT prospect_id)::int AS people, MAX(done_at) AS last_at
            FROM prospect_touches GROUP BY 1`),
  ]);
  const out = new Map(lists.map((l) => [l.segment, {
    ...l,
    newest_at: iso(l.newest_at),
    by_status: Object.fromEntries(STATUSES.map((s) => [s, 0])),
    touched_people: 0,
    last_touch_at: null,
    touches: [],
  }]));
  for (const r of byStatus) {
    const l = out.get(r.segment);
    if (l) l.by_status[r.status] = (l.by_status[r.status] || 0) + r.n;
  }
  for (const t of touches) {
    const l = out.get(t.segment);
    if (l) l.touches.push({ touch_key: t.touch_key, channel: t.channel, n: t.n, first_at: iso(t.first_at), last_at: iso(t.last_at) });
  }
  for (const t of touched) {
    const l = out.get(t.segment);
    if (l) { l.touched_people = t.people; l.last_touch_at = iso(t.last_at); }
  }
  for (const l of out.values()) {
    l.touches.sort((a, b) => (a.first_at || '').localeCompare(b.first_at || '') || touchSort(a.touch_key, b.touch_key));
  }
  res.json({ generated_at: new Date().toISOString(), lists: [...out.values()].sort((a, b) => a.segment.localeCompare(b.segment)) });
}));

module.exports = router;
