// Marketing dashboard: "Ask Claude to do this" (owner, 1 Jan 2027). Design: MARKETING_REQUESTS.md at the repo root.
// Mounted at /api/marketing by ./index.js, which already requires the owner's login for everything here.
//
// The owner presses a button on a red "Needs you" item → the dashboard shows exactly what Claude will do → she presses
// Yes → a request row waits here → an agent on her Mac picks it up (every 30 minutes, 11 am to 8 pm, Mon to Sat, while
// the Mac is on) and writes back what it did. Lines only she can do get a "Done" tick instead.
//
// Every request is one fixed action from lib/marketingActions.js (the single source of truth). The title and summary
// are built HERE from the action, the target and the inputs, never taken from the browser, and stored with the request:
// the press is her yes for exactly that summary. Nothing here sends a message, spends money or touches other tables.
//
//   GET    /actions            → public part of the registry: { actions, tick_lines, limits, schedule }
//   POST   /requests/preview   { action, target, inputs } → { title, summary, already? } or 400 { error }  (no write)
//   POST   /requests           { action, target, inputs } → 201 row; an open (waiting/working) request with the same
//                                target → 200 { ...that row, already: true }
//   GET    /requests           → { requests: [open first, then the last 14 days], agent: { last_check_at, pending, updated_at } }
//   POST   /requests/:id/cancel → the row (status cancelled), only while it is waiting; else 409 { error }
//   GET    /ticks              → { ticks: [the last 7 days] }
//   POST   /ticks              { line_key, fingerprint } → 201 tick (ticking the same list again refreshes it)
//   DELETE /ticks/:id          → { ok: true, id } (undo a Done tick: removes only that tick)
const router = require('express').Router();
const { getDB } = require('../../db');
const { checkRequest, publicRegistry, snapKeysFor, TICK_LINE_KEYS } = require('../../lib/marketingActions');

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const OPEN = ['waiting', 'working'];
const LIST_DAYS = 14;
const LIST_LIMIT = 300;
const TICK_DAYS = 7;
const FINGERPRINT_MAX = 2000;
const NOT_READY = 'Asking Claude is not ready yet: the app is still being updated. Please try again in a few minutes.';
const ID_RE = /^\d{1,9}$/;
const HIDDEN_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/;

const missingTable = (e) => e && e.code === '42P01';
const bad = (res, error) => res.status(400).json({ error });

/** { [key]: data } for the snapshot keys an action needs. No table yet → {} (the check then says "not here yet"). */
async function loadSnaps(db, keys) {
  if (!keys.length) return {};
  try {
    const rows = await db.all('SELECT key, data FROM marketing_snapshots WHERE key = ANY($1)', [keys]);
    return Object.fromEntries(rows.map((r) => [r.key, r.data]));
  } catch (e) {
    if (missingTable(e)) return {};
    throw e;
  }
}

async function checked(db, body) {
  const keys = body && typeof body === 'object' && typeof body.action === 'string' ? snapKeysFor(body.action) : [];
  return checkRequest(body, await loadSnaps(db, keys));
}

const findOpen = (db, targetKey) => db.get(
  `SELECT * FROM marketing_requests WHERE target_key = $1 AND status = ANY($2) ORDER BY id LIMIT 1`, [targetKey, OPEN]);

// ─── registry ───────────────────────────────────────────────────────────────────────────────────────────────────────

router.get('/actions', (req, res) => {
  res.json(publicRegistry());
});

// ─── requests ───────────────────────────────────────────────────────────────────────────────────────────────────────

router.post('/requests/preview', safe(async (req, res) => {
  const db = getDB();
  const c = await checked(db, req.body);
  if (!c.ok) return bad(res, c.error);
  const out = { title: c.title, summary: c.summary };
  try {
    const open = await findOpen(db, c.targetKey);
    if (open) out.already = { id: open.id, status: open.status, requested_at: open.requested_at, summary: open.summary };
  } catch (e) {
    if (!missingTable(e)) throw e;
  }
  res.json(out);
}));

router.post('/requests', safe(async (req, res) => {
  const db = getDB();
  const c = await checked(db, req.body);
  if (!c.ok) return bad(res, c.error);
  const params = [c.action, JSON.stringify(c.target), c.targetKey, JSON.stringify(c.inputs), c.title, c.summary,
    Number.isInteger(req.user && req.user.id) ? req.user.id : null];
  const COLS = `INSERT INTO marketing_requests (kind, action, target, target_key, inputs, title, summary, requested_by)
                VALUES ('claude', $1, $2::jsonb, $3, $4::jsonb, $5, $6, $7)`;
  try {
    // Two quick presses: the partial unique index on open target_keys lets only one in; the other gets the first.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const open = await findOpen(db, c.targetKey);
      if (open) return res.status(200).json({ ...open, already: true });
      let row;
      try {
        row = await db.get(`${COLS} ON CONFLICT (target_key) WHERE status IN ('waiting', 'working') DO NOTHING RETURNING *`, params);
      } catch (e) {
        if (e.code !== '42P10') throw e; // the unique index is missing: plain insert (the check above still de-duplicates)
        row = await db.get(`${COLS} RETURNING *`, params);
      }
      if (row) return res.status(201).json(row);
    }
    return res.status(409).json({ error: 'Something changed while saving. Please press the button again.' });
  } catch (e) {
    if (missingTable(e)) return res.status(503).json({ error: NOT_READY });
    throw e;
  }
}));

router.get('/requests', safe(async (req, res) => {
  const db = getDB();
  let agent = { last_check_at: null, pending: null, updated_at: null };
  try {
    const a = await db.get(`SELECT data, updated_at FROM marketing_snapshots WHERE key = 'requests_agent'`);
    if (a && a.data && typeof a.data === 'object') {
      agent = {
        last_check_at: a.data.last_check_at || null,
        pending: typeof a.data.pending === 'number' && Number.isFinite(a.data.pending) ? a.data.pending : null,
        updated_at: a.updated_at || null,
      };
    }
  } catch (e) {
    if (!missingTable(e)) throw e;
  }
  let requests = [];
  try {
    requests = await db.all(
      `SELECT * FROM marketing_requests
        WHERE status = ANY($1)
           OR requested_at > NOW() - make_interval(days => $2)
           OR updated_at > NOW() - make_interval(days => $2)
        ORDER BY (status = ANY($1)) DESC, requested_at DESC, id DESC
        LIMIT ${LIST_LIMIT}`, [OPEN, LIST_DAYS]);
  } catch (e) {
    if (!missingTable(e)) throw e;
    return res.json({ requests: [], agent, note: NOT_READY });
  }
  res.json({ requests, agent });
}));

router.post('/requests/:id/cancel', safe(async (req, res) => {
  const id = String(req.params.id || '');
  if (!ID_RE.test(id)) return res.status(404).json({ error: 'No such request.' });
  const db = getDB();
  try {
    const row = await db.get(
      `UPDATE marketing_requests
          SET status = 'cancelled', result = COALESCE(result, 'You cancelled this.'), done_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = 'waiting'
        RETURNING *`, [Number(id)]);
    if (row) return res.json(row);
    const now = await db.get('SELECT id, status FROM marketing_requests WHERE id = $1', [Number(id)]);
    if (!now) return res.status(404).json({ error: 'No such request.' });
    const why = now.status === 'working' ? 'Claude has already started on this, so it cannot be cancelled now.'
      : now.status === 'cancelled' ? 'This was already cancelled.'
        : 'This is already finished, so it cannot be cancelled.';
    return res.status(409).json({ error: why, status: now.status });
  } catch (e) {
    if (missingTable(e)) return res.status(404).json({ error: 'No such request.' });
    throw e;
  }
}));

// ─── Done ticks (lines only she can do) ─────────────────────────────────────────────────────────────────────────────

router.get('/ticks', safe(async (req, res) => {
  try {
    const ticks = await getDB().all(
      `SELECT id, line_key, fingerprint, ticked_by, ticked_at FROM marketing_ticks
        WHERE ticked_at > NOW() - make_interval(days => $1)
        ORDER BY ticked_at DESC, id DESC LIMIT 500`, [TICK_DAYS]);
    res.json({ ticks });
  } catch (e) {
    if (missingTable(e)) return res.json({ ticks: [], note: NOT_READY });
    throw e;
  }
}));

router.post('/ticks', safe(async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad(res, 'The tick is empty.');
  for (const k of Object.keys(body)) {
    if (k !== 'line_key' && k !== 'fingerprint') return bad(res, `"${String(k).slice(0, 40)}" is not part of a tick.`);
  }
  const lineKey = body.line_key;
  if (typeof lineKey !== 'string' || !TICK_LINE_KEYS.has(lineKey)) return bad(res, 'Only lines that only you can do get a Done tick.');
  const fp = typeof body.fingerprint === 'string' ? body.fingerprint.trim() : '';
  if (!fp || fp.length > FINGERPRINT_MAX || HIDDEN_RE.test(fp)) return bad(res, 'The tick is not in the right form. Refresh the page and try again.');
  try {
    const row = await getDB().get(
      `INSERT INTO marketing_ticks (line_key, fingerprint, ticked_by) VALUES ($1, $2, $3)
       ON CONFLICT (line_key, fingerprint) DO UPDATE SET ticked_at = NOW(), ticked_by = EXCLUDED.ticked_by
       RETURNING id, line_key, fingerprint, ticked_by, ticked_at`,
      [lineKey, fp, Number.isInteger(req.user && req.user.id) ? req.user.id : null]);
    res.status(201).json(row);
  } catch (e) {
    if (missingTable(e)) return res.status(503).json({ error: NOT_READY });
    throw e;
  }
}));

router.delete('/ticks/:id', safe(async (req, res) => {
  const id = String(req.params.id || '');
  if (!ID_RE.test(id)) return res.status(404).json({ error: 'No such tick.' });
  try {
    const row = await getDB().get('DELETE FROM marketing_ticks WHERE id = $1 RETURNING id', [Number(id)]);
    if (!row) return res.status(404).json({ error: 'No such tick.' });
    res.json({ ok: true, id: row.id });
  } catch (e) {
    if (missingTable(e)) return res.status(404).json({ error: 'No such tick.' });
    throw e;
  }
}));

module.exports = router;
