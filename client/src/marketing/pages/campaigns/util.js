// Helpers for the Campaigns page: words for touches, tiers and stop reasons, date maths on
// plain 'YYYY-MM-DD' India days, and the link to a lead. Nothing here talks to the server.
import { campaignFor } from '../../campaigns/listCampaigns';
import { statusName } from '../../labels';
import { fmtDate } from '../../ui';

export const STALL = 'khadya-khurak-stall-star';
export const ENQUIRIES = 'inbound-enquiries';

/**
 * Link to a lead (or a list) on the Leads page. Kept in one place so the query names can change
 * with the Leads page: ?id=<lead>, ?list=<segment>, &status=<status>.
 */
export function leadsUrl({ id, list, status } = {}) {
  const p = new URLSearchParams();
  if (id) p.set('id', String(id));
  if (list) p.set('list', list);
  if (status) p.set('status', status);
  const qs = p.toString();
  return qs ? `/leads?${qs}` : '/leads';
}

// ── Snapshot access ─────────────────────────────────────────────────────────
/** A snapshot's data, or null when it is missing or the Mac could not read its file. */
export const snapData = (item) => (item && item.data && !item.data.error ? item.data : null);

// ── Days (India calendar days as 'YYYY-MM-DD') ──────────────────────────────
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v) => typeof v === 'string' && DAY.test(v);
const dayNo = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
/** Whole days from a to b (b − a). */
export const dayDiff = (a, b) => dayNo(b) - dayNo(a);
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday. */
export const weekday = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
/** 'Wed 30 Dec' */
export const fmtDay = (ymd) => fmtDate(ymd, { weekday: true, year: false, fallback: '' }).replace(',', '');
/** '30 Dec' */
export const fmtShort = (ymd) => fmtDate(ymd, { year: false, fallback: '' });
/** '30 Dec – 5 Jan', or one day. */
export function fmtWindow(from, to) {
  if (!from) return '';
  if (!to || to === from) return fmtShort(from);
  return `${fmtShort(from)} – ${fmtShort(to)}`;
}
/** 'today', 'tomorrow', 'in 5 days', '3 days ago' for a plain day. */
export function relDay(ymd, today) {
  if (!isDay(ymd) || !isDay(today)) return '';
  const n = dayDiff(today, ymd);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

// ── Stall ★ touches ─────────────────────────────────────────────────────────
// Short names match the app's old stall ★ campaign (listCampaigns.js STALL_TOUCHES).
export const STALL_TOUCH_ORDER = ['t1', 't3', 't4', 't5', 't6', 't7'];
export const STALL_TOUCH_SHORT = {
  t1: 'Thank-you, Tier A',
  t3: 'Thank-you email',
  t4: 'WhatsApp + photo',
  t5: 'Factory visit',
  t6: 'Flyer email',
  t7: 'Closing email',
};
export const touchNumber = (key) => String(key || '').replace(/^t/i, '');
/** 'Touch 1' */
export const touchTitle = (key) => (/^t\d+$/i.test(key) ? `Touch ${touchNumber(key)}` : key);

/** The snapshot's label "Touch 4: WhatsApp with photo" → "WhatsApp with photo". */
export function touchWhat(label) {
  const rest = String(label || '').replace(/^touch\s*\d+\s*[:·-]\s*/i, '').trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : '';
}

/**
 * Where a touch stands on `today`:
 *   upcoming (dates ahead) · now (today is inside its dates) · done · behind (dates passed, not all sent)
 */
export function touchState(t, today) {
  const pd = t.planned_dates;
  const chans = [t.email, t.wa].filter(Boolean);
  const planned = chans.reduce((n, c) => n + (c.planned || 0), 0);
  const settled = chans.reduce((n, c) => n + (c.sent || 0) + (c.skipped || 0), 0);
  if (!pd || !pd.from) return { key: 'nodates', label: 'No dates yet', tone: 'slate' };
  if (today < pd.from) {
    const n = dayDiff(today, pd.from);
    return { key: 'upcoming', label: n === 1 ? 'Starts tomorrow' : `Starts in ${n} days`, tone: 'slate' };
  }
  if (today <= (pd.to || pd.from)) return { key: 'now', label: 'Going out now', tone: 'solidNavy' };
  if (planned > 0 && settled >= planned) return { key: 'done', label: 'Done', tone: 'green' };
  return { key: 'behind', label: 'Dates passed, not all sent', tone: 'amber' };
}

// ── Tiers ───────────────────────────────────────────────────────────────────
// What each tier gets in the approved plan (KK_STAR_AGENT.md); touches 6 and 7 go to everyone emailed.
export const TIERS = {
  A: {
    name: 'Tier A', tone: 'navy',
    gets: 'A personal email, then a WhatsApp the same day (touch 1), the factory-visit WhatsApp (touch 5), and a call from you 1–2 days after touch 1.',
  },
  B: {
    name: 'Tier B', tone: 'sky',
    gets: 'The thank-you email (touch 3), a WhatsApp with a photo if they have a mobile (touch 4), and a call from you after touch 4.',
  },
  C: {
    name: 'Tier C', tone: 'slate',
    gets: 'The thank-you email (touch 3) if they have an email. No WhatsApp.',
  },
  X: {
    name: 'Tier X', tone: 'gray',
    gets: 'Kept out (held). They get no campaign messages.',
  },
};
export const TIER_ORDER = ['A', 'B', 'C', 'X'];
export const tierTone = (t) => TIERS[t]?.tone || 'gray';

// ── Why someone stopped ─────────────────────────────────────────────────────
export const STOP_GROUPS = {
  bounced: {
    name: 'Email bounced',
    what: 'Their email address does not work, so the campaign stopped for them. Claude can look for a correct one, or you can give a new one.',
    tone: 'rose',
  },
  asked: {
    name: 'Asked to stop or said no',
    what: 'They asked for no more messages. Nobody writes to them again from this campaign.',
    tone: 'rose',
  },
  one_to_one: {
    name: 'Already talking with you on WhatsApp',
    what: 'They are in a one-to-one chat with you, so the campaign leaves them to you and sends them nothing automatic.',
    tone: 'violet',
  },
  replied: {
    name: 'They replied',
    what: 'They wrote back. You answer them yourself; the campaign sends them nothing more.',
    tone: 'violet',
  },
  other: { name: 'Other reasons', what: 'Stopped for the reason written beside each one.', tone: 'slate' },
};
export const STOP_ORDER = ['bounced', 'asked', 'one_to_one', 'replied', 'other'];

export function stopGroup(reason) {
  const r = String(reason || '').toLowerCase();
  if (/bounc/.test(r)) return 'bounced';
  if (/unsubscri|asked (us )?to stop|not interested|said no|opt(ed)? out/.test(r)) return 'asked';
  if (/1:1|one-to-one|whatsapp/.test(r)) return 'one_to_one';
  if (/repl/.test(r)) return 'replied';
  return 'other';
}

/** Gmail outreach stop reason → plain words. */
export function gmailReason(reason) {
  const r = String(reason || '');
  if (r === 'bounced') return 'Email bounced';
  if (r === 'replied') return 'They replied';
  const m = /^app status is (\w+)/i.exec(r);
  if (m) return `You marked them "${statusName(m[1])}" in the app`;
  return r.replace(/\(Vama, /, '(you, ');
}

// ── Names ───────────────────────────────────────────────────────────────────
/** True when the name looks like the brand on a visiting card rather than the company. */
export const looksLikeBrand = (name) => /\bbrand\b/i.test(String(name || ''));

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** company name → lead id, only when exactly one lead on the list has that name. */
export function companyIndex(people) {
  const map = new Map();
  for (const p of people || []) {
    const k = norm(p.company);
    if (!k) continue;
    map.set(k, map.has(k) ? null : p.id);
  }
  return (company) => map.get(norm(company)) || null;
}

// ── Touch names for the other lists (old campaigns and Gmail steps) ─────────
export function listTouchName(segment, key) {
  const g = /^g(\d+)$/i.exec(String(key || ''));
  if (g) return `Gmail email ${g[1]}`;
  const c = campaignFor(segment);
  const t = c && Array.isArray(c.touches) ? c.touches.find((x) => x.key === key) : null;
  if (t && t.label) return t.label;
  if (segment === STALL && STALL_TOUCH_SHORT[key]) return STALL_TOUCH_SHORT[key];
  if (/^t\d+$/i.test(key)) return touchTitle(key);
  const words = String(key || '').replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Message';
}
