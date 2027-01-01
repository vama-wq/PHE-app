// Marketing dashboard API (owner, 31 Dec 2026). Mounted at /api/marketing in src/index.js.
// OWNER ONLY: every route below, including the per-tab sub-routers, needs the owner's login.
//
//   GET /api/marketing/snapshots  → { items: { [key]: { data, updated_at } }, on_demand: { [key]: { updated_at, stored_bytes } } }
//        Figures copied from the owner's Mac (SEO, tenders, blog, Gmail outreach, agents…) into
//        table marketing_snapshots. Keys and shapes: MARKETING_SNAPSHOTS.md at the repo root.
//        The big keys (every campaign text: ON_DEMAND_KEYS) are left out of items, so every page stays light;
//        on_demand says when each was last pushed.
//   GET /api/marketing/snapshots/:key → { key, data, updated_at }, or 404. One key, big ones included (gzipped).
//   GET /api/marketing/overview   → database figures for the dashboard (lib/marketingOverview.js)
//   GET /api/marketing/search?q=  → { items: [...up to 12 leads], more } by company, person, email or phone
//   /api/marketing/<tab>/*         → today, leads, campaigns, website, social, tenders (one file each)
//   /api/marketing/actions, /requests*, /ticks*  → "Ask Claude to do this" buttons and Done ticks (./requests.js,
//        registry in lib/marketingActions.js, design MARKETING_REQUESTS.md)
//   /api/marketing/campaign-months*  → each approved campaign's month of emails, exactly as they would go, for the
//        owner's OK (./campaignMonths.js, design MARKETING_CAMPAIGN_MONTHS.md). Nothing there sends or schedules.
const router = require('express').Router();
const zlib = require('zlib');
const { getDB } = require('../../db');
const { authenticate, authorize } = require('../../middleware/auth');
const { buildOverview } = require('../../lib/marketingOverview');

router.use(authenticate, authorize('owner'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Keys too big for the all-in-one answer: fetched one at a time from /snapshots/:key (useSnapshotKey).
const ON_DEMAND_KEYS = ['kk_star_messages', 'gmail_messages'];

router.get('/snapshots', safe(async (req, res) => {
  try {
    const rows = await getDB().all(
      `SELECT key, CASE WHEN key = ANY($1) THEN NULL ELSE data END AS data, updated_at,
              CASE WHEN key = ANY($1) THEN pg_column_size(data) END AS stored_bytes
         FROM marketing_snapshots ORDER BY key`, [ON_DEMAND_KEYS]);
    const items = {}, on_demand = {};
    for (const r of rows) {
      if (ON_DEMAND_KEYS.includes(r.key)) on_demand[r.key] = { updated_at: r.updated_at, stored_bytes: r.stored_bytes };
      else items[r.key] = { data: r.data, updated_at: r.updated_at };
    }
    res.json({ items, on_demand });
  } catch (e) {
    // The table appears once the snapshot job on the Mac first runs (or the next deploy's
    // migrations). Until then there is simply nothing from the Mac yet.
    if (e.code === '42P01') return res.json({ items: {}, note: 'No snapshots yet: the Mac job has not run.' });
    throw e;
  }
}));

router.get('/snapshots/:key', safe(async (req, res) => {
  const key = String(req.params.key || '');
  if (!/^[a-z0-9_]{1,64}$/.test(key)) return res.status(404).json({ error: 'No such snapshot.' });
  let row;
  try {
    row = await getDB().get('SELECT key, data, updated_at FROM marketing_snapshots WHERE key = $1', [key]);
  } catch (e) {
    if (e.code === '42P01') return res.status(404).json({ error: 'No snapshots yet: the Mac job has not run.' });
    throw e;
  }
  if (!row) return res.status(404).json({ error: 'This snapshot is not available yet.' });
  const body = JSON.stringify({ key: row.key, data: row.data, updated_at: row.updated_at });
  // The big keys are several hundred KB of text: gzip them when the browser accepts it (no compression middleware here).
  if (body.length > 32 * 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.send(zlib.gzipSync(body));
  }
  res.type('application/json').send(body);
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

// "Ask Claude to do this": fixed actions the owner hands to the agent on her Mac, and her Done ticks.
router.use(require('./requests'));

// One sub-router per tab. Each tab's builder edits only its own file.
router.use('/today', require('./today'));
router.use('/leads', require('./leads'));
router.use('/campaigns', require('./campaigns'));
router.use('/campaign-months', require('./campaignMonths'));
router.use('/website', require('./website'));
router.use('/social', require('./social'));
router.use('/tenders', require('./tenders'));

module.exports = router;
