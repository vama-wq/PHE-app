// Marketing dashboard: campaign months (owner, 1 Jan 2027). Design: MARKETING_CAMPAIGN_MONTHS.md at the repo root.
// Mounted at /api/marketing/campaign-months by ./index.js, which already requires the owner's login for everything here.
//
// After the owner approves a campaign (the "campaign_approve" Ask-Claude action), Claude on her Mac prepares that
// month's emails exactly as they would go and pushes them into table campaign_months (one row per campaign and month,
// scripts/outreach/campaign_month/month_sync.cjs). Here she reads them and gives (or withdraws) her OK. Nothing here
// sends or schedules anything: the Gmail agent on the Mac schedules only emails whose current hash is still the one
// she approved (same idea as the social plan's approved_hash).
//
// Row (written by the Mac): month_key '<campaign>__<YYYY-MM>', campaign, month, title, plan (the month file:
// { items: [{ id, kind: 'first'|'followup', touch, prospect_id, to, subject, html, send_at, ... }], photos, ... }),
// plan_hash, item_hashes { item_id: sha256 }, status draft | approved | changes_requested, results
// ({ item_id: { state: scheduled|sent|stopped|cancelled|failed, at, note } } plus gmail_scheduled_now: a number or
// { count, at }; the item map may also sit under results.items).
//
// An email counts as approved when approved_item_hashes[its id] === item_hashes[its id]. Emails that DROP OUT of the
// plan (reply, bounce, became a customer) do not undo her OK; an added or changed email is "changed since your OK".
//
//   GET  /                 → { months: [row summary…], gmail: { scheduled_now, checked_at, holds, keep_free } }
//                            Row summary = no plan bodies, no addresses: month_key, campaign, month, title, status,
//                            plan_hash (to notice a newer version; approve with the hash of the emails on screen),
//                            state (waiting|changed|approved|changes_requested|empty), needs_ok, approved,
//                            approved_at, approved_by, approved_by_owner, change_note, change_at, change_by, updated_at,
//                            counts { items, first, followup, people, days (send days), from, to,
//                            touches: [{ touch, items, first, followup }] }, approved_items, changed_since_ok (null
//                            before any OK), dropped_since_ok, missing_hashes, blockers { count, left_out } (what keeps
//                            some emails out, e.g. a flyer not made yet: shown on the card without opening the month),
//                            results_summary { scheduled, sent, stopped, cancelled, failed, other, total,
//                            first_total, first_<state>…, followup_total, followup_<state>… }, gmail_scheduled_now,
//                            gmail_checked_at
//   GET  /:key             → the row summary + plan, item_hashes, approved_hash, approved_item_hashes, results (as
//                            stored), changed_items [ids]. Gzipped when big.
//   POST /:key/approve     { hash } → { ok, month_key, status, approved_at, approved_items } ·
//                            409 if hash ≠ the current plan_hash (she must look again) or the month is still being made
//   POST /:key/unapprove   → { ok, month_key, status } (approval withdrawn: nothing more may be scheduled)
//   POST /:key/changes     { note ≤ 2000 } → { ok, month_key, status: 'changes_requested', change_at }. Pauses the month
//                            (nothing new is scheduled from it) but KEEPS her OK per email: after Claude redoes it, every
//                            email her note did not change keeps its OK and its time; changed ones wait for a fresh OK.
//                            Emails already in Gmail → Scheduled that the note changes are taken out first by the Gmail
//                            agent ("Cancel send", recorded as cancelled with redo); sent emails stay as they are.
//                            (Vama, 1 Jan 2027; CAMPAIGN_MONTH.md part b on the Mac.)
// Before the table exists (first deploy), GETs answer empty with a note and POSTs 503 "not ready yet".
const router = require('express').Router();
const zlib = require('zlib');
const { getDB } = require('../../db');

// Express 4 does not catch a rejected promise from an async handler; this sends it to the error handler.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}__\d{4}-(0[1-9]|1[0-2])$/;
const HASH_MAX = 200;
const NOTE_MAX = 2000;
const LIST_LIMIT = 200;
const GMAIL_HOLDS = 100;   // Gmail keeps about 100 scheduled emails at a time
const GMAIL_KEEP_FREE = 10; // the scheduler leaves 10 of them free
const STATES = ['scheduled', 'sent', 'stopped', 'cancelled', 'failed'];
const RESERVED_RESULT_KEYS = new Set(['gmail_scheduled_now', 'gmail_checked_at', 'items', 'updated_at', 'checked_at']);
const NOT_READY = 'Campaign months are not ready yet: the app is still being updated. Please try again in a few minutes.';
const HIDDEN_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

const missingTable = (e) => e && e.code === '42P01';
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const bad = (res, error) => res.status(400).json({ error });
const noSuch = (res) => res.status(404).json({ error: 'No such campaign month.' });
const ownerId = (req) => (req.user && req.user.role === 'owner' && Number.isInteger(req.user.id) ? req.user.id : null);

// Light view of plan.items, built in SQL so the list never loads the email bodies or photos.
// 'who' = the person (prospect id, else the address in lower case): only counted, never sent to the page.
const ITEMS_LIGHT = `COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', x.i->>'id', 'kind', x.i->>'kind', 'touch', x.i->'touch',
                                        'who', COALESCE(x.i->>'prospect_id', lower(x.i->>'to')), 'send_at', x.i->>'send_at')
                     ORDER BY x.ord)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.plan->'items') = 'array' THEN m.plan->'items' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS x(i, ord)), '[]'::jsonb) AS items`;
const WHO_COLS = `ua.name AS approved_by_name, ua.role AS approved_by_role, uc.name AS change_by_name`;
// How many things keep some emails out (plan.blockers) and how many emails that leaves out (plan.totals.left_out).
const BLOCKER_COLS = `CASE WHEN jsonb_typeof(m.plan->'blockers') = 'array' THEN jsonb_array_length(m.plan->'blockers') ELSE 0 END AS blocker_count,
       CASE WHEN jsonb_typeof(m.plan->'totals'->'left_out') = 'number' THEN (m.plan->'totals'->>'left_out')::numeric ELSE NULL END AS left_out`;
const WHO_JOIN = `LEFT JOIN users ua ON ua.id = m.approved_by LEFT JOIN users uc ON uc.id = m.change_by`;

/** Same as ITEMS_LIGHT, from a plan already loaded (the detail view). */
function lightItems(plan) {
  const items = isObj(plan) && Array.isArray(plan.items) ? plan.items : [];
  return items.map((i) => {
    if (!isObj(i)) return { id: null, kind: null, touch: null, who: null, send_at: null };
    const txt = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const to = txt(i.to);
    return { id: txt(i.id), kind: txt(i.kind), touch: i.touch === undefined ? null : i.touch,
      who: i.prospect_id != null ? txt(i.prospect_id) : to == null ? null : to.toLowerCase(), send_at: txt(i.send_at) };
  });
}

// t1 < t2 < t10 (or 1 < 2 < 10), then anything else by name.
function touchOrder(a, b) {
  const num = (t) => { const m = /^t?(\d{1,4})$/i.exec(String(t == null ? '' : t)); return m ? Number(m[1]) : null; };
  const na = num(a.touch); const nb = num(b.touch);
  if (na != null && nb != null) return na - nb;
  if (na != null) return -1;
  if (nb != null) return 1;
  return String(a.touch ?? '').localeCompare(String(b.touch ?? ''));
}

/** results → the item map ({ item_id: { state, at, note } }), flat or under results.items. */
function resultItems(results) {
  if (!isObj(results)) return {};
  if (isObj(results.items) && !('state' in results.items)) return results.items;
  const out = {};
  for (const [k, v] of Object.entries(results)) if (!RESERVED_RESULT_KEYS.has(k) && isObj(v) && 'state' in v) out[k] = v;
  return out;
}

function gmailNow(results) {
  if (!isObj(results)) return { count: null, at: null };
  const g = results.gmail_scheduled_now;
  const at = (v) => (typeof v === 'string' && v ? v : null);
  if (typeof g === 'number' && Number.isFinite(g)) return { count: g, at: at(results.gmail_checked_at) };
  if (isObj(g) && typeof g.count === 'number' && Number.isFinite(g.count)) return { count: g.count, at: at(g.at) };
  return { count: null, at: null };
}

const zeroStates = () => ({ scheduled: 0, sent: 0, stopped: 0, cancelled: 0, failed: 0, other: 0, total: 0 });

/**
 * One row (with light items) → the summary the page shows. Pure: no database.
 * row: { items, item_hashes, approved_item_hashes, results, status, approved_by_role, ... }
 */
function summarize(row) {
  const items = Array.isArray(row.items) ? row.items : [];
  const hashes = isObj(row.item_hashes) ? row.item_hashes : {};
  const okHashes = isObj(row.approved_item_hashes) ? row.approved_item_hashes : null;
  const counts = { items: 0, first: 0, followup: 0, people: 0, days: 0, from: null, to: null, touches: [] };
  const people = new Set();
  const days = new Set();
  const byTouch = new Map();
  const kindById = new Map();
  const ids = new Set();
  const changedItems = [];
  let approvedItems = 0; let missing = 0; let duplicates = 0;
  for (const it of items) {
    if (!isObj(it)) { counts.items += 1; missing += 1; if (okHashes) changedItems.push(null); continue; }
    counts.items += 1;
    const kind = it.kind === 'first' || it.kind === 'followup' ? it.kind : null;
    if (kind) counts[kind] += 1;
    if (it.who != null && it.who !== '') people.add(String(it.who));
    const tk = it.touch == null ? '' : String(it.touch);
    let t = byTouch.get(tk);
    if (!t) { t = { touch: it.touch == null ? null : it.touch, items: 0, first: 0, followup: 0 }; byTouch.set(tk, t); }
    t.items += 1;
    if (kind) t[kind] += 1;
    const id = it.id == null ? '' : String(it.id);
    if (id && ids.has(id)) duplicates += 1;
    if (id) { ids.add(id); if (kind) kindById.set(id, kind); }
    const h = id && typeof hashes[id] === 'string' && hashes[id] ? hashes[id] : null;
    if (!h) missing += 1;
    if (okHashes) {
      if (h && okHashes[id] === h) approvedItems += 1;
      else changedItems.push(id || null);
    }
    const day = typeof it.send_at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(it.send_at) ? it.send_at.slice(0, 10) : null;
    if (day) {
      days.add(day);
      if (!counts.from || day < counts.from) counts.from = day;
      if (!counts.to || day > counts.to) counts.to = day;
    }
  }
  counts.people = people.size;
  counts.days = days.size;
  counts.touches = [...byTouch.values()].sort(touchOrder);

  const dropped = okHashes ? Object.keys(okHashes).filter((id) => !ids.has(id)).length : null;
  const changed = okHashes ? changedItems.length : null;

  // Every recorded result counts (a stopped person's email may have dropped out of the plan); the per-kind figures
  // count only emails still in the plan. first_total / followup_total = how many the plan has.
  const results = zeroStates();
  for (const k of ['first', 'followup']) {
    results[`${k}_total`] = counts[k];
    for (const st of [...STATES, 'other']) results[`${k}_${st}`] = 0;
  }
  for (const [id, r] of Object.entries(resultItems(row.results))) {
    if (!isObj(r)) continue;
    // cancelled + redo = taken out of Gmail for her "Ask for changes": it comes back, so it is not counted as cancelled
    const st = r.state === 'cancelled' && r.redo ? 'other' : STATES.includes(r.state) ? r.state : 'other';
    results[st] += 1; results.total += 1;
    const k = kindById.get(id);
    if (k) results[`${k}_${st}`] += 1;
  }
  const g = gmailNow(row.results);

  // Same rule the Mac's scheduler uses: every current email carries the hash the owner approved (status is not needed:
  // a push that only dropped emails keeps it, one that changed an email is caught by `changed`).
  const approvedByOwner = row.approved_by_role === 'owner';
  const approved = !!okHashes && counts.items > 0 && changed === 0 && approvedByOwner && row.status !== 'changes_requested';
  let state;
  if (row.status === 'changes_requested') state = 'changes_requested';
  else if (approved) state = 'approved';
  else if (okHashes && changed > 0) state = 'changed';
  else if (counts.items === 0) state = 'empty';
  else state = 'waiting';

  return {
    summary: {
      state, needs_ok: state === 'waiting' || state === 'changed', approved,
      counts, approved_items: okHashes ? approvedItems : 0, changed_since_ok: changed, dropped_since_ok: dropped,
      missing_hashes: missing, results_summary: results, gmail_scheduled_now: g.count, gmail_checked_at: g.at,
    },
    changedItems, duplicates, missing,
  };
}

/** { count, left_out } of what blocks some emails: from the list's SQL columns, or from the plan (detail). */
function blockerCounts(row) {
  const plan = isObj(row.plan) ? row.plan : null;
  const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  if (plan) {
    return { count: Array.isArray(plan.blockers) ? plan.blockers.length : 0,
      left_out: isObj(plan.totals) && typeof plan.totals.left_out === 'number' ? plan.totals.left_out : null };
  }
  return { count: n(row.blocker_count) || 0, left_out: n(row.left_out) };
}

/** The list/detail row the page gets (no plan, no item hashes, no addresses). */
function publicRow(row, s) {
  return {
    month_key: row.month_key, campaign: row.campaign, month: row.month, title: row.title || null, status: row.status,
    plan_hash: row.plan_hash || null,
    ...s,
    blockers: blockerCounts(row),
    approved_at: row.approved_at || null, approved_by: row.approved_by_name || null,
    approved_by_owner: row.approved_by_role === 'owner',
    change_note: row.change_note || null, change_at: row.change_at || null, change_by: row.change_by_name || null,
    updated_at: row.updated_at || null,
  };
}

/** Note for "Ask for changes": line breaks kept, hidden characters out, at most NOTE_MAX letters. */
function cleanNote(raw) {
  if (typeof raw !== 'string') return { error: 'Say what to change.' };
  const v = raw.replace(/\r\n?/g, '\n').replace(HIDDEN_RE, '').replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!v) return { error: 'Say what to change.' };
  if (v.length > NOTE_MAX) return { error: `The note is too long: at most ${NOTE_MAX} letters (it has ${v.length}).` };
  return { value: v };
}

function keyFrom(req) {
  const k = String(req.params.key || '');
  return KEY_RE.test(k) ? k : null;
}

function onlyKeys(body, allowed) {
  if (body == null) return { body: {} };
  if (!isObj(body)) return { error: 'The request is not in the right form. Refresh the page and try again.' };
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) return { error: `"${String(k).slice(0, 40)}" is not part of this request.` };
  }
  return { body };
}

// ─── list ───────────────────────────────────────────────────────────────────────────────────────────────────────────

router.get('/', safe(async (req, res) => {
  let rows;
  try {
    rows = await getDB().all(
      `SELECT m.month_key, m.campaign, m.month, m.title, m.status, m.plan_hash, m.approved_at, m.change_note, m.change_at,
              m.updated_at, m.item_hashes, m.approved_item_hashes, m.results, ${WHO_COLS}, ${BLOCKER_COLS}, ${ITEMS_LIGHT}
         FROM campaign_months m ${WHO_JOIN}
        ORDER BY m.month DESC, m.campaign
        LIMIT ${LIST_LIMIT}`);
  } catch (e) {
    if (missingTable(e)) {
      return res.json({ months: [], gmail: { scheduled_now: null, checked_at: null, holds: GMAIL_HOLDS, keep_free: GMAIL_KEEP_FREE }, note: NOT_READY });
    }
    throw e;
  }
  const months = rows.map((r) => publicRow(r, summarize(r).summary));
  // Gmail's scheduled count is one figure for the whole mailbox: the freshest one any month carries.
  const withCount = months.filter((m) => m.gmail_scheduled_now != null)
    .sort((a, b) => String(b.gmail_checked_at || '').localeCompare(String(a.gmail_checked_at || '')));
  const g = withCount[0];
  res.json({
    months,
    gmail: { scheduled_now: g ? g.gmail_scheduled_now : null, checked_at: g ? g.gmail_checked_at : null,
      holds: GMAIL_HOLDS, keep_free: GMAIL_KEEP_FREE },
  });
}));

// ─── one month, in full ─────────────────────────────────────────────────────────────────────────────────────────────

router.get('/:key', safe(async (req, res) => {
  const key = keyFrom(req);
  if (!key) return noSuch(res);
  let row;
  try {
    row = await getDB().get(
      `SELECT m.*, ${WHO_COLS} FROM campaign_months m ${WHO_JOIN} WHERE m.month_key = $1`, [key]);
  } catch (e) {
    if (missingTable(e)) return res.status(404).json({ error: NOT_READY });
    throw e;
  }
  if (!row) return noSuch(res);
  const s = summarize({ ...row, items: lightItems(row.plan) });
  const out = {
    ...publicRow(row, s.summary),
    plan: row.plan, item_hashes: row.item_hashes || {},
    approved_hash: row.approved_hash || null, approved_item_hashes: row.approved_item_hashes || null,
    results: row.results || null, changed_items: s.changedItems,
  };
  const body = JSON.stringify(out);
  // A month is hundreds of emails plus photo thumbnails: gzip it when the browser accepts it.
  if (body.length > 32 * 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.send(zlib.gzipSync(body));
  }
  res.type('application/json').send(body);
}));

// ─── her OK ─────────────────────────────────────────────────────────────────────────────────────────────────────────

router.post('/:key/approve', safe(async (req, res) => {
  const key = keyFrom(req);
  if (!key) return noSuch(res);
  const who = ownerId(req);
  if (who == null) return res.status(403).json({ error: 'Only the owner can approve these emails.' });
  const b = onlyKeys(req.body, ['hash']);
  if (b.error) return bad(res, b.error);
  const hash = typeof b.body.hash === 'string' ? b.body.hash.trim() : '';
  if (!hash || hash.length > HASH_MAX || /[^A-Za-z0-9:_=+\/-]/.test(hash)) {
    return bad(res, 'The page did not say which version you saw. Refresh the page and try again.');
  }
  const db = getDB();
  let row;
  try {
    row = await db.get(
      `SELECT m.month_key, m.plan_hash, m.status, m.item_hashes, ${ITEMS_LIGHT} FROM campaign_months m WHERE m.month_key = $1`, [key]);
  } catch (e) {
    if (missingTable(e)) return res.status(503).json({ error: NOT_READY });
    throw e;
  }
  if (!row) return noSuch(res);
  // The page sends the hash of what it showed; if Claude changed the emails meanwhile, she must look again.
  if (hash !== row.plan_hash) {
    return res.status(409).json({ error: 'These emails changed since you opened them. Refresh and check them again.' });
  }
  const s = summarize({ ...row, approved_item_hashes: null });
  if (!s.summary.counts.items) return res.status(409).json({ error: 'There are no emails in this month to approve.' });
  if (s.missing || s.duplicates) {
    return res.status(409).json({ error: 'This month is still being prepared. Please try again in a few minutes.' });
  }
  // Pinned to the hash she saw in the same statement: if the plan changed after the read above, nothing is approved.
  const done = await db.get(
    `UPDATE campaign_months
        SET status = 'approved', approved_hash = plan_hash, approved_item_hashes = item_hashes,
            approved_by = $3, approved_at = NOW(), change_note = NULL
      WHERE month_key = $1 AND plan_hash = $2
      RETURNING month_key, status, approved_at`, [key, hash, who]);
  if (!done) return res.status(409).json({ error: 'These emails changed since you opened them. Refresh and check them again.' });
  res.json({ ok: true, month_key: done.month_key, status: done.status, approved_at: done.approved_at, approved_items: s.summary.counts.items });
}));

router.post('/:key/unapprove', safe(async (req, res) => {
  const key = keyFrom(req);
  if (!key) return noSuch(res);
  if (ownerId(req) == null) return res.status(403).json({ error: 'Only the owner can do this.' });
  try {
    const row = await getDB().get(
      `UPDATE campaign_months
          SET status = CASE WHEN status = 'approved' THEN 'draft' ELSE status END,
              approved_hash = NULL, approved_item_hashes = NULL, approved_by = NULL, approved_at = NULL
        WHERE month_key = $1
        RETURNING month_key, status`, [key]);
    if (!row) return noSuch(res);
    res.json({ ok: true, month_key: row.month_key, status: row.status });
  } catch (e) {
    if (missingTable(e)) return res.status(503).json({ error: NOT_READY });
    throw e;
  }
}));

router.post('/:key/changes', safe(async (req, res) => {
  const key = keyFrom(req);
  if (!key) return noSuch(res);
  const who = ownerId(req);
  if (who == null) return res.status(403).json({ error: 'Only the owner can do this.' });
  const b = onlyKeys(req.body, ['note']);
  if (b.error) return bad(res, b.error);
  const n = cleanNote(b.body.note);
  if (n.error) return bad(res, n.error);
  try {
    // Her OK per email is kept (the month is only paused): what her note does not change keeps its OK and its time.
    const row = await getDB().get(
      `UPDATE campaign_months
          SET status = 'changes_requested', change_note = $2, change_by = $3, change_at = NOW()
        WHERE month_key = $1
        RETURNING month_key, status, change_at`, [key, n.value, who]);
    if (!row) return noSuch(res);
    res.json({ ok: true, month_key: row.month_key, status: row.status, change_at: row.change_at });
  } catch (e) {
    if (missingTable(e)) return res.status(503).json({ error: NOT_READY });
    throw e;
  }
}));

// For tests.
router._internal = { summarize, lightItems, cleanNote, resultItems, gmailNow, blockerCounts, KEY_RE, ITEMS_LIGHT, BLOCKER_COLS };

module.exports = router;
