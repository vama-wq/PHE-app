// Helpers for the stall ★ message texts (snapshot key 'kk_star_messages', shapes in MARKETING_SNAPSHOTS.md):
// words and colours for each message state, the order of touches, which people have which
// message, counts per day, and which words of a text are written for that person.
// Pure functions: no React and no server calls, so they can be tested with plain node.

export const MSG_KEY = 'kk_star_messages';
export const CHANNEL_ORDER = ['email', 'wa'];
export const CHANNEL_NAME = { email: 'Email', wa: 'WhatsApp' };

// ── Message states ──────────────────────────────────────────────────────────
// tone = a Pill tone in ui.jsx. `what` is the plain explanation shown on tap.
export const MSG_STATES = {
  sent: { name: 'Sent', tone: 'green', what: 'It has gone out.' },
  scheduled: { name: 'Scheduled', tone: 'navy', what: 'Written and scheduled in your Gmail. Gmail sends it by itself at that time.' },
  drafted: {
    name: 'Made, not seen in Sent yet', tone: 'amber',
    what: 'The agent wrote it as a Gmail draft. It is waiting in Gmail → Drafts for your Send, or the agent scheduled it in Gmail without recording the time.',
  },
  planned: { name: 'Still to come', tone: 'slate', what: 'Not written or sent yet. It goes on the day shown.' },
  skipped: { name: 'Skipped', tone: 'gray', what: 'Left out on purpose for this person.' },
  stopped: { name: 'Stopped', tone: 'rose', what: 'This person stopped getting campaign messages.' },
  held: { name: 'Held', tone: 'gray', what: 'This person is held: nothing goes to them until the hold is cleared in a chat.' },
};
export const STATE_ORDER = ['sent', 'scheduled', 'drafted', 'planned', 'held', 'stopped', 'skipped'];
export const stateName = (s) => MSG_STATES[s]?.name || String(s || 'Not recorded');

/** India calendar day ('YYYY-MM-DD') of an ISO time or a plain day. */
export function istDay(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/** A planned message's day ('YYYY-MM-DD') or null. */
export const plannedDay = (m) => (m && m.state === 'planned' && m.at ? istDay(m.at) : null);

/** True when a planned message on its own day (touch 1) is past that day. */
export const isOverdue = (m, today) => !!(m && m.state === 'planned' && m.at_kind === 'day' && m.at && istDay(m.at) < today);

// ── Rows and touches ────────────────────────────────────────────────────────
/** The touches in campaign order. */
export function touchList(data) {
  return Array.isArray(data?.touches) ? data.touches : [];
}

/** Every row that has this touch on this channel. */
export function rowsWith(data, touchKey, channel) {
  return (data?.rows || []).filter((r) => r.touches?.[touchKey]?.[channel]);
}

/** Rows that have this touch on any channel. */
export function rowsWithTouch(data, touchKey) {
  return (data?.rows || []).filter((r) => {
    const t = r.touches?.[touchKey];
    return t && (t.email || t.wa);
  });
}

const GOOD_EXAMPLE = ['planned', 'scheduled', 'sent', 'drafted'];

/**
 * A real person to show a touch's texts for: someone still in the campaign, with a name, whose
 * messages are going out normally. For touches with two channels, someone who gets both.
 */
export function exampleRow(data, touch) {
  const rows = rowsWithTouch(data, touch.key);
  if (!rows.length) return null;
  const chans = touch.channels?.length ? touch.channels : CHANNEL_ORDER;
  const score = (r) => {
    const t = r.touches[touch.key];
    let s = 0;
    if (r.status === 'active' && !r.hold) s += 8;
    if (r.person) s += 2;
    if (chans.every((c) => t[c])) s += 4;
    if (chans.every((c) => !t[c] || GOOD_EXAMPLE.includes(t[c].state))) s += 4;
    return s;
  };
  let best = rows[0]; let bestScore = score(best);
  for (const r of rows) {
    const s = score(r);
    if (s > bestScore) { best = r; bestScore = s; }
  }
  return best;
}

// ── Counting by day ─────────────────────────────────────────────────────────
const bump = (obj, day, ch, touch) => {
  if (!obj[day]) obj[day] = { email: 0, wa: 0, byTouch: {} };
  obj[day][ch] += 1;
  const bt = obj[day].byTouch;
  if (!bt[touch]) bt[touch] = { email: 0, wa: 0 };
  bt[touch][ch] += 1;
};

/**
 * Counts every message by India day, from each person's own record:
 *   sent       { day: { email, wa, byTouch: { t1: { email, wa } } } }
 *   scheduled  emails scheduled in Gmail, by the day they go (pending = their time has passed, not seen in Sent yet)
 *   planned    planned messages with a day or an estimate, today on
 *   overdue    planned on their own day before today, by touch, with what they wait for
 *   window     planned from the first day of their touch's window (no exact day), by touch
 *   noDay      planned with no day left, by touch, with the reason
 *   drafted    emails made but not seen in Sent, by touch
 *   estimated  touches whose days are estimates from the daily limits (a Set of touch keys)
 */
export function countByDay(data, today) {
  const out = { sent: {}, scheduled: {}, planned: {}, overdue: {}, window: {}, noDay: {}, drafted: {}, estimated: new Set() };
  for (const r of data?.rows || []) {
    for (const [touch, t] of Object.entries(r.touches || {})) {
      for (const ch of CHANNEL_ORDER) {
        const m = t?.[ch];
        if (!m) continue;
        if (m.state === 'sent') {
          const day = istDay(m.at);
          if (day) bump(out.sent, day, ch, touch);
        } else if (m.state === 'scheduled') {
          const day = istDay(m.at);
          if (day) {
            bump(out.scheduled, day, ch, touch);
            if (m.confirm_pending) out.scheduled[day].pending = (out.scheduled[day].pending || 0) + 1;
          }
        } else if (m.state === 'drafted') {
          out.drafted[touch] = (out.drafted[touch] || 0) + 1;
        } else if (m.state === 'planned') {
          if (!m.at) {
            const n = out.noDay[touch] || { count: 0, why: m.why || null, ch };
            n.count += 1;
            out.noDay[touch] = n;
          } else if (m.at_kind === 'window') {
            const w = out.window[touch] || { count: 0, from: istDay(m.at), ch, waits: {} };
            w.count += 1;
            for (const code of m.waits_for || []) w.waits[code] = (w.waits[code] || 0) + 1;
            out.window[touch] = w;
          } else if (isOverdue(m, today)) {
            const o = out.overdue[touch] || { email: 0, wa: 0, since: istDay(m.at), waits: {} };
            o[ch] += 1;
            if (istDay(m.at) < o.since) o.since = istDay(m.at);
            for (const code of m.waits_for || []) o.waits[code] = (o.waits[code] || 0) + 1;
            out.overdue[touch] = o;
          } else {
            const day = istDay(m.at);
            if (day && day >= today) bump(out.planned, day, ch, touch);
            if (m.at_kind === 'estimate') out.estimated.add(touch);
          }
        }
      }
    }
  }
  return out;
}

// ── Which words are written for this person ─────────────────────────────────
// The same touch goes to many people with the same template. Words of one person's text that
// most other texts of the same template do not have are that person's own: the name in the
// greeting, the company, the machines they build, the elements offered. Lines that change by
// date or region for everyone (the New Year line, the Uttarayan line) are not marked.
const SEASONAL = String.raw`Wishing you(?: and your team)? a happy New Year in advance\.|Happy New Year (?:to you and your team|from all of us)\.|Happy Uttarayan in advance!`;
const TOKEN_RE = new RegExp(String.raw`(https?:\/\/[^\s]+)|(${SEASONAL})|([\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*)|([^\s\p{L}\p{N}])`, 'gu');

/** Text → tokens { k: compare key, s: start, e: end, kind: 'url'|'season'|'word'|'punct' }. */
export function tokenise(text) {
  const out = [];
  const s = String(text || '');
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(s)) !== null) {
    const kind = m[1] ? 'url' : m[2] ? 'season' : m[3] ? 'word' : 'punct';
    out.push({ k: kind === 'season' ? '§season' : m[0], s: m.index, e: m.index + m[0].length, kind });
  }
  return out;
}

/** Longest common subsequence of two key arrays → which items of `a` are matched. */
function lcsMatched(a, b) {
  const n = a.length; const m = b.length;
  const W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * W + j] = a[i] === b[j]
        ? dp[(i + 1) * W + j + 1] + 1
        : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const matched = new Uint8Array(n);
  let i = 0; let j = 0; let count = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { matched[i] = 1; count += 1; i += 1; j += 1; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i += 1;
    else j += 1;
  }
  return { matched, count };
}

const MAX_TOKENS = 1500; // a text longer than this is not compared (none is near it)

/**
 * Character ranges [{ s, e }] of the words in `text` written for this person, compared with
 * `others` (the same touch and channel for other people). Empty when there is nothing to compare.
 */
export function personalRanges(text, others) {
  const A = tokenise(text);
  const list = (others || []).filter(Boolean);
  if (!A.length || !list.length || A.length > MAX_TOKENS) return [];
  const keys = A.map((t) => t.k);
  const results = [];
  for (const o of list) {
    const B = tokenise(o).map((t) => t.k);
    if (!B.length || B.length > MAX_TOKENS) continue;
    const { matched, count } = lcsMatched(keys, B);
    results.push({ matched, sim: (2 * count) / (keys.length + B.length) });
  }
  if (!results.length) return [];
  // Compare only with texts of the same template; if few are that close, with the closest five.
  let set = results.filter((r) => r.sim >= 0.6);
  if (set.length < 3) set = [...results].sort((x, y) => y.sim - x.sim).slice(0, 5);
  const hits = new Array(A.length).fill(0);
  for (const r of set) for (let i = 0; i < A.length; i += 1) if (r.matched[i]) hits[i] += 1;
  const own = A.map((t, i) => t.kind !== 'season' && hits[i] / set.length < 0.8);

  // A sentence that is mostly this person's own (a sentence picked for them) is marked whole,
  // so it does not read as a patchwork.
  const text0 = String(text || '');
  let start = 0;
  for (let i = 0; i < A.length; i += 1) {
    const last = i === A.length - 1;
    const ends = ['.', '?', '!'].includes(A[i].k) || last || text0.slice(A[i].e, A[i + 1].s).includes('\n');
    if (!ends) continue;
    const words = [];
    for (let j = start; j <= i; j += 1) if (A[j].kind === 'word' || A[j].kind === 'url') words.push(j);
    const mine = words.filter((j) => own[j]).length;
    if (words.length >= 3 && mine / words.length >= 0.67 && !words.some((j) => A[j].kind === 'season')) {
      for (let j = words[0]; j <= words[words.length - 1]; j += 1) own[j] = true;
    }
    start = i + 1;
  }

  // Tidy: a short word or a mark between two marked words is part of the same phrase
  // ("bain-marie and fryer elements"); a mark on its own (",", "*") is not marked.
  for (let i = 1; i < A.length - 1; i += 1) {
    if (own[i] || !own[i - 1] || !own[i + 1]) continue;
    const t = A[i];
    if (t.kind === 'punct' || (t.kind === 'word' && t.k.length <= 3)) own[i] = true;
  }
  for (let i = 0; i < A.length; i += 1) {
    if (!own[i] || A[i].kind !== 'punct') continue;
    const prev = own[i - 1] && A[i - 1].kind !== 'punct';
    const next = own[i + 1] && A[i + 1].kind !== 'punct';
    if (!(prev && next)) own[i] = false;
  }
  // Never mark WhatsApp's bold stars, or the greeting word itself ("Hello", "Namaste").
  for (let i = 0; i < A.length; i += 1) if (A[i].k === '*') own[i] = false;
  if (A[0] && /^(hello|namaste|dear|hi)$/i.test(A[0].k)) own[0] = false;

  const ranges = [];
  for (let i = 0; i < A.length; i += 1) {
    if (!own[i]) continue;
    let j = i;
    while (j + 1 < A.length && own[j + 1]) j += 1;
    let e = A[j].e;
    // "(Company" → "(Company)": keep a bracket's pair inside the mark.
    const piece = text0.slice(A[i].s, e);
    if (piece.split('(').length > piece.split(')').length && text0[e] === ')') e += 1;
    ranges.push({ s: A[i].s, e });
    i = j;
  }
  return ranges;
}

/** The texts of the same touch and channel for everyone else (what personalRanges compares with). */
export function otherTexts(data, touchKey, channel, rowNo) {
  const out = [];
  for (const r of data?.rows || []) {
    if (r.row === rowNo) continue;
    const m = r.touches?.[touchKey]?.[channel];
    const text = channel === 'email' ? m?.body_text : m?.text;
    if (text) out.push(text);
  }
  return out;
}

// ── Finding a person ────────────────────────────────────────────────────────
const norm = (v) => String(v || '').toLowerCase();
/** True when the row matches the search words (company, person, greeting name, city). */
export function rowMatches(r, needle) {
  const q = norm(needle).trim();
  if (!q) return true;
  const hay = [r.company, r.company_in_greeting, r.person, r.city].map(norm).join(' · ');
  return q.split(/\s+/).every((w) => hay.includes(w));
}
