// Marketing dashboard API (owner, 31 Dec 2026). Mounted at /api/marketing in src/index.js.
// OWNER ONLY: every route below, including the per-tab sub-routers, needs the owner's login.
//
//   GET /api/marketing/snapshots  → { items: { [key]: { data, updated_at } } }
//        Figures copied from the owner's Mac (SEO, tenders, blog, Gmail outreach, agents…) into
//        table marketing_snapshots. Keys and shapes: MARKETING_SNAPSHOTS.md at the repo root.
//   GET /api/marketing/overview   → database figures for the dashboard (lib/marketingOverview.js)
//   GET /api/marketing/search?q=  → { items: [...up to 12 leads], more } by company, person, email or phone
//   /api/marketing/<tab>/*         → today, leads, campaigns, website, social, tenders (one file each)
const router = require('express').Router();
const { getDB } = require('../../db');
const { authenticate, authorize } = require('../../middleware/auth');
const { buildOverview } = require('../../lib/marketingOverview');

router.use(authenticate, authorize('owner'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.get('/snapshots', safe(async (req, res) => {
  try {
    const rows = await getDB().all('SELECT key, data, updated_at FROM marketing_snapshots ORDER BY key');
    const items = {};
    for (const r of rows) items[r.key] = { data: r.data, updated_at: r.updated_at };
    res.json({ items });
  } catch (e) {
    // The table appears once the snapshot job on the Mac first runs (or the next deploy's
    // migrations). Until then there is simply nothing from the Mac yet.
    if (e.code === '42P01') return res.json({ items: {}, note: 'No snapshots yet: the Mac job has not run.' });
    throw e;
  }
}));

router.get('/overview', safe(async (req, res) => {
  res.json(await buildOverview(getDB()));
}));

const SEARCH_LIMIT = 12;
router.get('/search', safe(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q.length < 2) return res.json({ items: [], more: false });
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const digits = q.replace(/\D/g, '');
  const phoneLike = digits.length >= 4 ? `%${digits}%` : null;
  const rows = await getDB().all(`
    SELECT id, company, contact_role, email, phone, city, state, country, segment, coalesce(status, 'new') AS status, priority
    FROM prospects
    WHERE company ILIKE $1 OR contact_role ILIKE $1 OR email ILIKE $1 OR city ILIKE $1
       OR ($2::text IS NOT NULL AND (regexp_replace(coalesce(phone, ''), '\\D', '', 'g') LIKE $2
                                  OR regexp_replace(coalesce(office_phone, ''), '\\D', '', 'g') LIKE $2))
    ORDER BY (company ILIKE $3) DESC,
             CASE priority WHEN 'H' THEN 0 WHEN 'M' THEN 1 ELSE 2 END,
             company
    LIMIT ${SEARCH_LIMIT + 1}`, [like, phoneLike, `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`]);
  res.json({ items: rows.slice(0, SEARCH_LIMIT), more: rows.length > SEARCH_LIMIT });
}));

// One sub-router per tab. Each tab's builder edits only its own file.
router.use('/today', require('./today'));
router.use('/leads', require('./leads'));
router.use('/campaigns', require('./campaigns'));
router.use('/website', require('./website'));
router.use('/social', require('./social'));
router.use('/tenders', require('./tenders'));

module.exports = router;
