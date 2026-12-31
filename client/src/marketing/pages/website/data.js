// Website & SEO page: plain helpers that read the `seo` and `blog` snapshots
// (shapes: MARKETING_SNAPSHOTS.md, keys "seo" and "blog"). No React here.
import { fmtDate, fmtNum, toDate } from '../../ui';

export const SITE = 'https://www.phe.co.in';

/** Snapshot item → { data, error, updatedAt }. data is null when missing or when the Mac sent { error }. */
export function readSnap(item) {
  if (!item || item.data === undefined || item.data === null) return { data: null, error: null, updatedAt: item?.updated_at || null };
  if (item.data && typeof item.data === 'object' && item.data.error) {
    return { data: null, error: String(item.data.error), updatedAt: item.updated_at || null };
  }
  return { data: item.data, error: null, updatedAt: item.updated_at || null };
}

export const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
export const num = (v) => (isNum(v) ? Number(v) : null);
const round1 = (n) => Math.round(n * 10) / 10;

/** Average position to one decimal ("6.5"); missing → fallback. */
export function fmtPos(v, fallback = 'not available yet') {
  if (!isNum(v)) return fallback;
  const n = round1(Number(v));
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** "page 1" for positions 1–10, "page 2" for 11–20 … (Google shows about 10 results a page). */
export function googlePage(v) {
  if (!isNum(v)) return null;
  return `page ${Math.max(1, Math.ceil(Number(v) / 10))}`;
}

/** Percent with at most one decimal: 1 → "1%", 0.8 → "0.8%". */
export function fmtPct(v, fallback = '—') {
  if (!isNum(v)) return fallback;
  const n = round1(Number(v));
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
}

/** "28/12/2026" (Search Console's last day) → "2026-12-28". */
export function dmyToIso(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** "2 Dec - 29 Dec 2026" → "2 Dec – 29 Dec 2026". */
export const niceRange = (s) => (s ? String(s).replace(/\s+-\s+/g, ' – ').replace(/(\d)-(\d)/g, '$1 – $2') : null);

/** Whole days from an IST calendar day ('YYYY-MM-DD') to today (IST). */
export function daysSince(ymd, now = Date.now()) {
  const d = toDate(ymd);
  if (!d) return null;
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const [y, m, dd] = today.split('-').map(Number);
  const [y2, m2, d2] = String(ymd).slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, dd) - Date.UTC(y2, m2 - 1, d2)) / 864e5);
}

// ── Change between two reports ──────────────────────────────────────────────

/**
 * The newest report's value and the closest EARLIER report that has one (a report that could
 * not read a figure is skipped, and that is said in the words).
 * → { now, prev, prevDate, nowDate }
 */
export function compareReports(trend, get) {
  const list = Array.isArray(trend) ? trend : [];
  if (!list.length) return { now: null, prev: null, prevDate: null, nowDate: null };
  const last = list.length - 1;
  const now = num(get(list[last]));
  const nowDate = list[last]?.date || null;
  if (now === null) return { now: null, prev: null, prevDate: null, nowDate };
  for (let i = last - 1; i >= 0; i -= 1) {
    const v = num(get(list[i]));
    if (v !== null) return { now, prev: v, prevDate: list[i].date, nowDate };
  }
  return { now, prev: null, prevDate: null, nowDate };
}

/**
 * Change words for a KPI tile: text "Up 127 (69%)", since "was 185 on 7 Dec".
 * lowerIsBetter (position): a smaller number is good news.
 * → { dir: 'better'|'worse'|'same'|null, arrow: 'up'|'down'|'flat'|null, text, since }
 */
export function changeOf({ now, prev, prevDate }, { lowerIsBetter = false, decimals = 0 } = {}) {
  if (now === null || now === undefined) return { dir: null, arrow: null, text: null, since: null };
  if (prev === null || prev === undefined) {
    return { dir: null, arrow: null, text: 'No earlier report to compare with', since: null };
  }
  const show = (n) => (decimals ? fmtPos(n) : fmtNum(n));
  const since = `was ${show(prev)}${prevDate ? ` on ${fmtDate(prevDate, { year: false })}` : ' before'}`;
  const diff = decimals ? round1(now - prev) : now - prev;
  if (diff === 0) return { dir: 'same', arrow: 'flat', text: 'No change', since };
  if (lowerIsBetter) {
    const better = diff < 0;
    return { dir: better ? 'better' : 'worse', arrow: better ? 'up' : 'down', text: `${better ? 'Better' : 'Worse'} by ${fmtPos(Math.abs(diff))}`, since };
  }
  const pct = prev > 0 ? Math.round((Math.abs(diff) / prev) * 100) : null;
  return {
    dir: diff > 0 ? 'better' : 'worse',
    arrow: diff > 0 ? 'up' : 'down',
    text: `${diff > 0 ? 'Up' : 'Down'} ${show(Math.abs(diff))}${pct !== null ? ` (${pct}%)` : ''}`,
    since,
  };
}

// ── Friendly names ──────────────────────────────────────────────────────────

const NOT_SET = /^\(?not set\)?$/i;
export const isNotSet = (name) => !name || NOT_SET.test(String(name).trim());

/** Lead button names from Google Analytics. Unknown words are shown as they are. */
export function methodName(key) {
  const k = String(key || '').trim();
  const lower = k.toLowerCase();
  if (isNotSet(k)) return 'Not recorded';
  if (lower === 'whatsapp') return 'WhatsApp';
  if (lower === 'phone') return 'Phone call';
  if (lower === 'email') return 'Email';
  if (lower === 'form') return 'Enquiry form';
  return k.charAt(0).toUpperCase() + k.slice(1);
}

/** Google Analytics channels in plain words. */
export const CHANNELS = {
  'Organic Search': { name: 'Google or Bing search', what: 'Found you in the normal (unpaid) search results.' },
  Direct: { name: 'Direct', what: 'Typed the address, used a bookmark, or tapped a link in an app that hides where it came from (WhatsApp and email links often count here).' },
  'AI Assistant': { name: 'AI assistants', what: 'Came from ChatGPT, Gemini, Perplexity, Copilot and similar tools.' },
  Referral: { name: 'Other websites', what: 'Clicked a link to phe.co.in on another website.' },
  'Referral + Unassigned': { name: 'Other websites or unknown', what: 'Clicked a link on another website, or Google could not tell where they came from.' },
  Unassigned: { name: 'Unknown', what: 'Google Analytics could not tell where they came from.' },
  'Organic Video': { name: 'Video sites', what: 'Came from YouTube or another video site.' },
  'Organic Social': { name: 'Social media', what: 'Came from LinkedIn, Facebook or another social site (not ads).' },
  'Paid Search': { name: 'Paid search ads', what: 'Clicked a paid ad in search results.' },
  'Paid Social': { name: 'Paid social ads', what: 'Clicked a paid ad on social media.' },
  Email: { name: 'Email', what: 'Clicked a link in an email that was tagged as email.' },
  'Organic Shopping': { name: 'Shopping results', what: 'Came from free shopping listings.' },
};
export const channelName = (c) => CHANNELS[c]?.name || c || 'Unknown';
export const channelWhat = (c) => CHANNELS[c]?.what || null;

/**
 * Where on the page a lead button was tapped. The website records the nearest part of the page
 * (assets/site.js: the box id or class), e.g. "ask-sheet" is the "Get a quote" pop-up.
 */
export function sectionName(key) {
  const k = String(key || '').trim();
  if (isNotSet(k)) return 'Not recorded';
  const known = {
    'ask-sheet': '"Get a quote" pop-up',
    'site-footer': 'Footer (bottom of the page)',
    footer: 'Footer (bottom of the page)',
    topbar: 'Top bar',
    header: 'Top of the page (menu)',
    hero: 'Top banner of the page',
    'page-hero': 'Top banner of the page',
    enquiry: 'Enquiry band',
    section: 'A part of the page with no name',
    dialog: 'A pop-up',
  };
  if (known[k]) return known[k];
  const measure = /^measure-(.+)$/.exec(k);
  if (measure) return `"How to measure" part: ${words(measure[1])}`;
  return words(k);
}

/** "zig-zag-serpentine-heaters" → "Zig zag serpentine heaters". */
export function words(slug) {
  const t = String(slug || '').replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

/** A full URL or a path → the path ("/blog/x/"). */
export function pathOf(urlOrPath) {
  const s = String(urlOrPath || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try { return new URL(s).pathname || '/'; } catch { return s; }
  }
  return s.startsWith('/') ? s : `/${s}`;
}

/** Link on the live website for a path or URL. */
export const siteUrl = (urlOrPath) => (/^https?:\/\//i.test(String(urlOrPath || '')) ? String(urlOrPath) : `${SITE}${pathOf(urlOrPath)}`);

/** "/blog/how-to-test-a-heating-element/" → "Blog › How to test a heating element"; "/" → "Home page". */
export function pageTitle(urlOrPath) {
  const p = pathOf(urlOrPath).split('#')[0].split('?')[0];
  if (!p || p === '/') return 'Home page';
  const segs = p.split('/').filter(Boolean).map(words).filter(Boolean);
  return segs.join(' › ') || p;
}
export const isOldAddress = (urlOrPath) => /\.html?$/i.test(pathOf(urlOrPath));

/** Same path, ignoring a missing trailing slash and upper/lower case. */
export const samePath = (a, b) => {
  const n = (x) => pathOf(x).toLowerCase().replace(/\/+$/, '') || '/';
  return n(a) === n(b);
};

export const DEMAND = {
  strong: { name: 'Strong', tone: 'green' },
  medium: { name: 'Medium', tone: 'sky' },
  weak: { name: 'Low', tone: 'gray' },
  '?': { name: 'Not known', tone: 'gray' },
  blog: { name: 'Blog article', tone: 'violet' },
};
export const demandName = (d) => DEMAND[d]?.name || (d ? words(d) : '—');
export const demandTone = (d) => DEMAND[d]?.tone || 'gray';

const MARKET_WORDS = { SA: 'South Africa', VN: 'Vietnam', All: 'Every market' };
/** "India · SA · Gulf" → ["India", "South Africa", "Gulf"]. */
export function marketList(m) {
  return String(m || '').split('·').map((s) => s.trim()).filter(Boolean).map((s) => MARKET_WORDS[s] || s);
}

/** Make agent-written notes a little plainer (field names → words). The meaning is unchanged. */
export function plainNote(s) {
  if (!s) return null;
  return String(s)
    .replace(/\bgsc_28\b/g, 'Google (28 days)')
    .replace(/\bgsc_7\b/g, 'Google (7 days)')
    .replace(/\bga4\b/gi, 'Google Analytics')
    .replace(/\bpos (\d)/g, 'position $1')
    .replace(/\bimpr\b/g, 'impressions');
}

// ── Agent timing ────────────────────────────────────────────────────────────

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Next run of a simple weekly cron ("45 11 * * 1" = Mondays 11:45) in India time, as an ISO string.
 * Anything more complex → null (we only show what we can work out for sure).
 */
export function nextWeeklyRun(cron, now = Date.now()) {
  const m = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+([0-6])$/.exec(String(cron || '').trim());
  if (!m) return null;
  const [min, hour, dow] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Work in IST (UTC+5:30, no daylight saving).
  const IST = 330 * 60000;
  const ist = new Date(now + IST);
  for (let add = 0; add <= 7; add += 1) {
    const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + add, hour, min));
    if (d.getUTCDay() !== dow) continue;
    const utc = d.getTime() - IST;
    if (utc > now) return new Date(utc).toISOString();
  }
  return null;
}
export const dayName = (i) => DAY_NAMES[i] || '';
