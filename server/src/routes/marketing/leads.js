// Marketing dashboard: the "leads" tab's own API, mounted at /api/marketing/leads.
// The parent router (./index.js) already requires the owner's login for everything here.
// READ ONLY: changes (status, notes, "became a customer") go through the existing
// /api/prospects endpoints. No hard deletes; no WhatsApp, Zalo, SMS or Zoho sends.
//
//   GET /api/marketing/leads/prospects      → { generated_at, items: [...] }
//        Every lead on every list, in a compact shape for the Leads table and filters
//        (no notes, no campaign texts). Sorted High → Low priority, then company.
//   GET /api/marketing/leads/prospects/:id  → { prospect: {...} }
//        One lead in full for the side panel, with the customer it became (if any) and
//        its stall ★ campaign texts parsed from campaign_sequence (sequence, or null).
const zlib = require('zlib');
const router = require('express').Router();
const { getDB } = require('../../db');

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// The full lead list is about 300 KB of JSON for ~1,000 leads; gzipped it is ~70 KB, which
// matters on a phone. The app has no compression middleware, so this route gzips its own
// big answers when the browser accepts it.
function sendJson(req, res, payload) {
  const body = JSON.stringify(payload);
  res.vary('Accept-Encoding');
  res.type('application/json');
  if (body.length > 16 * 1024 && req.acceptsEncodings('gzip')) {
    res.set('Content-Encoding', 'gzip');
    return res.send(zlib.gzipSync(body));
  }
  return res.send(body);
}

router.get('/prospects', safe(async (req, res) => {
  const items = await getDB().all(`
    WITH last_touch AS (
      SELECT DISTINCT ON (prospect_id) prospect_id, done_at, channel, touch_key
      FROM prospect_touches ORDER BY prospect_id, done_at DESC
    ),
    touch_count AS (SELECT prospect_id, count(*)::int AS n FROM prospect_touches GROUP BY prospect_id),
    last_change AS (SELECT prospect_id, max(changed_at) AS at FROM prospect_status_log GROUP BY prospect_id)
    SELECT p.id, p.company, p.contact_role AS person, p.city, p.state, p.country, p.segment,
           coalesce(p.status, 'new') AS status, coalesce(p.priority, 'M') AS priority, p.source, p.application,
           left(p.product_fit, 140) AS product_fit, p.email, p.phone, p.office_phone, p.created_at, p.customer_id,
           -- enquiries: the agent writes "Enquiry YYYY-MM-DD via …" at the start of the notes
           CASE WHEN p.segment = 'inbound-enquiries'
                THEN substring(p.notes from '^Enquiry (\\d{4}-\\d{2}-\\d{2})') END AS enquiry_date,
           lt.done_at AS last_touch_at, lt.channel AS last_touch_channel, lt.touch_key AS last_touch_key,
           coalesce(tc.n, 0) AS touches, lc.at AS last_change_at,
           (p.campaign_sequence IS NOT NULL AND p.campaign_sequence <> '') AS has_sequence
    FROM prospects p
    LEFT JOIN last_touch lt ON lt.prospect_id = p.id
    LEFT JOIN touch_count tc ON tc.prospect_id = p.id
    LEFT JOIN last_change lc ON lc.prospect_id = p.id
    ORDER BY CASE p.priority WHEN 'H' THEN 0 WHEN 'M' THEN 1 ELSE 2 END, p.company, p.id`);
  sendJson(req, res, { generated_at: new Date().toISOString(), items });
}));

router.get('/prospects/:id', safe(async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'That is not a lead number.' });
  const row = await getDB().get(`
    SELECT p.id, p.company, p.contact_role AS person, p.city, p.state, p.country, p.segment,
           coalesce(p.status, 'new') AS status, coalesce(p.priority, 'M') AS priority, p.source, p.application,
           p.product_fit, p.email, p.phone, p.office_phone, p.notes, p.created_at, p.customer_id,
           p.campaign_sequence, c.customer_code, c.name AS customer_name
    FROM prospects p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.id = $1`, [id]);
  if (!row) {
    return res.status(404).json({
      error: 'This lead is no longer in the app. It may have been on a list that was taken out (a backup was kept).',
    });
  }
  // The stall ★ agents store each person's own messages here as JSON (kk_star_app_sync.cjs).
  let sequence = null;
  let sequence_error = null;
  if (row.campaign_sequence) {
    try { sequence = JSON.parse(row.campaign_sequence); } catch { sequence_error = 'The saved campaign texts could not be read.'; }
  }
  delete row.campaign_sequence;
  res.json({ prospect: { ...row, sequence, sequence_error } });
}));

module.exports = router;
