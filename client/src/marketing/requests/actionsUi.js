// Which buttons show where, in the design's words (MARKETING_REQUESTS.md, "The actions (v1)").
// The server's registry (GET /api/marketing/actions) decides which actions exist and what each
// one asks for; this file only says where its buttons go and what they say. A button whose
// action is not in the registry is not shown.
import { targetText } from './useRequests';

/** Buttons per kind of row. preset = inputs the button fills in (she can still change them in the dialog). */
export const ROW_BUTTONS = {
  kk_sent: [{ action: 'kk_sent_check', label: 'I\u2019ve sent them: update the campaign' }],
  kk_call: [{ action: 'kk_log_call', label: 'Log this call' }],
  kk_bounced: [
    { action: 'kk_find_email', label: 'Find a correct email' },
    { action: 'kk_use_email', label: 'I have a new email', variant: 'secondary' },
  ],
  tender: [
    { action: 'tender_decide', label: 'Go for it', preset: { decision: 'pursue' } },
    { action: 'tender_decide', label: 'No bid', preset: { decision: 'no_bid' }, variant: 'secondary' },
  ],
  blog: [
    { action: 'blog_topic', label: 'Approve', preset: { decision: 'approve' } },
    { action: 'blog_topic', label: 'Approve and write now', preset: { decision: 'approve_write' }, variant: 'secondary' },
    { action: 'blog_topic', label: 'Not this one', preset: { decision: 'decline' }, variant: 'secondary' },
  ],
  // Campaigns → Waiting for your OK (MARKETING_CAMPAIGN_MONTHS.md). Approving only marks the campaign approved
  // and asks Claude to prepare its month of emails for her OK on the same tab; nothing is sent or scheduled.
  campaign: [
    { action: 'campaign_approve', label: 'Approve this campaign', preset: { decision: 'approve' } },
    { action: 'campaign_approve', label: 'Not now', preset: { decision: 'not_now' }, variant: 'secondary' },
  ],
};

/**
 * Needs-you lines Claude can do. level 'line': one button for the whole line; 'row': a button on each name.
 * Every other line is "Only you"; the ones in TICK_LINES also get a Done tick.
 */
export const CLAUDE_LINES = {
  'kk-drafts': { level: 'line', buttons: ROW_BUTTONS.kk_sent },
  'kk-calls': { level: 'row', buttons: ROW_BUTTONS.kk_call },
  'kk-bounced': { level: 'row', buttons: ROW_BUTTONS.kk_bounced },
  tenders: { level: 'row', buttons: ROW_BUTTONS.tender },
  blog: { level: 'row', buttons: ROW_BUTTONS.blog },
};
export const TICK_LINES = ['enquiry-drafts', 'reply-drafts', 'wa-replies', 'linkedin'];

/**
 * Targets, in one place so they match the server's registry (server/src/lib/marketingActions.js, each
 * action's `target` fields). null = this row cannot be targeted (the buttons then do not show).
 */
const rowNo = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : null; };
export const targets = {
  kkSent: () => ({}),
  kkCall: (c) => (rowNo(c?.row) && c.touch ? { row: rowNo(c.row), touch: String(c.touch) } : null),
  kkRow: (s) => (rowNo(s?.row) ? { row: rowNo(s.row) } : null),
  tender: (t) => (t?.id !== undefined && t?.id !== null && String(t.id).trim() ? { id: String(t.id).trim() } : null),
  blog: (t) => (t?.target_keyword && String(t.target_keyword).trim() ? { target_keyword: String(t.target_keyword).trim() } : null),
  campaign: (c) => (c?.key && /^[a-z0-9][a-z0-9-]{0,60}$/.test(String(c.key)) ? { campaign: String(c.key) } : null),
};

/** Extra buttons a finished request offers, e.g. "Use this email" after Claude found one. */
export function followUpsFor(req) {
  if (!req || req.status !== 'done') return [];
  const p = req.proposal && typeof req.proposal === 'object' ? req.proposal : null;
  if (req.action === 'kk_find_email' && p?.email) {
    let host = '';
    try { host = new URL(String(p.source_url)).hostname; } catch { host = ''; }
    return [{
      action: 'kk_use_email', label: 'Use this email', target: req.target, preset: { email: p.email }, primary: true,
      context: `Claude found this email${host ? ` on ${host}` : ''}. Check it before you say yes.`,
    }];
  }
  return [];
}

// ── Inputs: which ones show ────────────────────────────────────────────────
/**
 * showWhen, read leniently: { outcome: 'call_back' } · { outcome: ['a', 'b'] } ·
 * { key: 'outcome', equals: 'x' } · { key: 'outcome', in: [...] } · { field, value | values }.
 */
export function inputShown(input, values) {
  const w = input?.showWhen || input?.show_when;
  if (!w || typeof w !== 'object') return true;
  const field = w.key || w.field || w.input;
  if (field && (w.equals !== undefined || w.in !== undefined || w.value !== undefined || w.values !== undefined)) {
    const allowed = [].concat(w.in ?? w.values ?? w.equals ?? w.value).map(String);
    return allowed.includes(String(values?.[field] ?? ''));
  }
  return Object.entries(w).every(([k, v]) => [].concat(v).map(String).includes(String(values?.[k] ?? '')));
}

/** The inputs to send: only the ones shown, without empty values. */
export function visibleInputs(action, values) {
  const out = {};
  for (const i of action?.inputs || []) {
    if (!inputShown(i, values)) continue;
    const v = values?.[i.key];
    if (v !== undefined && v !== null && String(v).trim() !== '') out[i.key] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

// ── Done ticks ─────────────────────────────────────────────────────────────
// A tick saves a short code for each name on the line. The line stays hidden while every name
// on it was there when she ticked; a new name brings it back.

function fnv(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** The line's fingerprint: its sorted row codes. */
export function fingerprintOf(line) {
  const keys = Array.isArray(line.fpKeys) && line.fpKeys.length ? line.fpKeys : [`count:${line.count}`];
  return [...new Set(keys.map(fnv))].sort().join(',');
}

function tickCovers(tick, line) {
  const have = new Set(String(tick.fingerprint || '').split(',').filter(Boolean));
  const now = fingerprintOf(line).split(',').filter(Boolean);
  return now.length > 0 && now.every((k) => have.has(k));
}

/**
 * Needs-you lines with the owner's ticks and Claude's requests applied:
 *   lines: shown lines, each with who ('claude' | 'you'), claude (buttons), tickable
 *   hidden: [{ line, tick }] ticked lines (shown only when she asks)
 *   claudeNeeds: requests Claude sent back ("Claude needs you"), newest first
 */
export function applyRequests(needs, reqs, { dismissed = [] } = {}) {
  if (!needs) return null;
  const lines = [];
  const hidden = [];
  for (const l of needs.lines) {
    const claude = CLAUDE_LINES[l.key] || null;
    const tickable = TICK_LINES.includes(l.key);
    const line = { ...l, who: claude ? 'claude' : 'you', claude, tickable };
    const tick = tickable ? (reqs.ticks || []).find((t) => t.line_key === l.key && tickCovers(t, line)) : null;
    if (tick) hidden.push({ line, tick });
    else lines.push(line);
  }
  const requests = reqs.requests || [];
  const claudeNeeds = requests
    .filter((r) => r.status === 'needs_you' && !dismissed.includes(String(r.id)))
    // Only the newest request for the same thing: asking again replaces it.
    .filter((r) => !requests.some((o) => o !== r && o.action === r.action && o.status !== 'cancelled'
      && targetText(o.target) === targetText(r.target)
      && new Date(o.requested_at || 0) > new Date(r.requested_at || 0)))
    .sort((a, b) => new Date(b.updated_at || b.requested_at || 0) - new Date(a.updated_at || a.requested_at || 0));
  return { ...needs, lines, hidden, claudeNeeds };
}

// "Hide this" on a "Claude needs you" line is kept on this device only.
const DISMISS_KEY = 'phe-mkt-claude-needs-hidden';
export function readDismissed() {
  try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]').map(String); } catch { return []; }
}
export function writeDismissed(ids) {
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify(ids.slice(-100))); } catch { /* private mode */ }
}

// ── The Mac helper's timetable: every 30 minutes, 11:00–19:30 India time, Monday to Saturday ──
const IST_MS = 330 * 60000;
const istParts = (ms) => { const d = new Date(ms + IST_MS); return { day: d.getUTCDay(), h: d.getUTCHours(), m: d.getUTCMinutes() }; };
const inSlot = (ms) => { const p = istParts(ms); return p.day !== 0 && p.h >= 11 && p.h <= 19 && (p.m === 0 || p.m === 30); };

/** True inside the helper's hours (11 am–8 pm, Monday to Saturday, India time). */
export function inHelperHours(now = Date.now()) {
  const p = istParts(now);
  return p.day !== 0 && p.h >= 11 && p.h < 20;
}

/** How many checks should have run after `lastMs` and at least 5 minutes before now. */
export function missedChecks(lastMs, now = Date.now()) {
  if (!lastMs) return 0;
  let t = Math.floor(lastMs / 1800000) * 1800000 + 1800000;
  let n = 0;
  for (let i = 0; t <= now - 5 * 60000 && i < 2000; i++, t += 1800000) if (inSlot(t)) n++;
  return n;
}
