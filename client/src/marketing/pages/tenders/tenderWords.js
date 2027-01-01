// Plain words for the tender register (phe-claude-code/scripts/tenders/register.py and score.py).
//
// status  = where the tender stands now (the register's own word)
// verdict = the first automatic check when the alert came in (score.py). It is a first pass,
//           not the decision; the status says what actually happened.

// Statuses in the order a tender moves through them. `open` = still being worked on.
export const TENDER_STATUSES = [
  { key: 'new', short: 'not decided yet', name: 'New', tone: 'navy', open: true, what: 'Read from the tender alerts; not decided yet.' },
  { key: 'maybe', short: 'need your yes before details are asked', name: 'Waiting for your yes', tone: 'red', open: true,
    what: 'Close to what PHE makes, or one line in a mixed list. The details are asked for only after your yes.' },
  { key: 'asked', short: 'waiting for the tender papers', name: 'Details asked', tone: 'sky', open: true,
    what: 'Forwarded to the GEM & TENDER group with "Send me details for this". Waiting for the papers.' },
  { key: 'docs_received', short: 'papers in, ready for the tender agent', name: 'Papers received', tone: 'violet', open: true,
    what: 'The tender papers came and are saved in the tender folder. The tender agent researches them when you press Run now.' },
  { key: 'reported', short: 'reports waiting for your decision', name: 'Report ready for you', tone: 'red', open: true,
    what: 'The bid or no-bid report is written. Read it, then say Go for it or No bid here or in the tender agent\'s chat.' },
  { key: 'bid_approved', short: 'bid papers being prepared', name: 'You approved a bid', tone: 'amber', open: true,
    what: 'You said yes to bidding. The tender agent prepares the bid papers.' },
  { key: 'bid_prepared', short: 'bid papers ready in the tender folder', name: 'Bid prepared', tone: 'green', open: true,
    what: 'The bid papers are ready in the tender folder.' },
  { key: 'confirmed', short: 'confirmation sent to the consultant', name: 'Confirmed to the consultant', tone: 'green', open: true,
    what: 'Your confirmation went to the GEM & TENDER group.' },
  { key: 'submitted', short: 'submitted by the consultant', name: 'Submitted', tone: 'green', open: false, what: 'The consultant says the bid is submitted.' },
  { key: 'won', short: 'tenders PHE won', name: 'Won', tone: 'green', open: false, what: 'PHE won this tender.' },
  { key: 'lost', short: 'another bidder won', name: 'Lost', tone: 'rose', open: false, what: 'Another bidder won.' },
  { key: 'no_bid', short: 'you decided not to bid', name: 'You said no', tone: 'gray', open: false, what: 'You decided not to bid.' },
  { key: 'skipped', short: 'not for PHE (the reason is kept)', name: 'Skipped', tone: 'gray', open: false,
    what: 'Not for PHE: an auction, a product PHE does not make, or no matching word. The reason is kept.' },
  { key: 'missed', short: 'closed before a bid could be made', name: 'Missed', tone: 'slate', open: false, what: 'The closing date passed before a bid could be made.' },
  { key: 'closed', short: 'closing date passed', name: 'Closed', tone: 'slate', open: false, what: 'The closing date has passed.' },
];
const STATUS = Object.fromEntries(TENDER_STATUSES.map((s) => [s.key, s]));
const titleFromCode = (code) => String(code || '').replace(/[-_]+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());

export const tenderStatusName = (k) => STATUS[k || 'new']?.name || titleFromCode(k);
export const tenderStatusTone = (k) => STATUS[k || 'new']?.tone || 'slate';
export const tenderStatusWhat = (k) => STATUS[k || 'new']?.what || '';
export const tenderStatusShort = (k) => STATUS[k || 'new']?.short || '';
export const tenderStatusOrder = (k) => {
  const i = TENDER_STATUSES.findIndex((s) => s.key === k);
  return i === -1 ? 99 : i;
};

export const VERDICTS = {
  forward: { name: 'Our product', tone: 'green', what: 'A product PHE makes, so the alert is forwarded to ask for details.' },
  maybe: { name: 'Maybe', tone: 'amber', what: 'Close to what PHE makes, or one line in a mixed list. Needs your yes first.' },
  skip: { name: 'Not ours', tone: 'gray', what: 'Not a product PHE makes.' },
  too_late: { name: 'Too late', tone: 'slate', what: 'It had closed, or closed in under 2 days, when the alert came.' },
};
export const verdictName = (k) => VERDICTS[k]?.name || titleFromCode(k) || 'Not checked';
export const verdictTone = (k) => VERDICTS[k]?.tone || 'slate';
export const verdictWhat = (k) => VERDICTS[k]?.what || '';

// ── Dates (India time) ──────────────────────────────────────────────────────

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const BARE_IST = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A register time → Date. Bare "YYYY-MM-DD HH:MM" strings are India time (Safari can't read them as they are). */
export function parseTenderTime(value) {
  if (!value) return null;
  const s = String(value).trim();
  const m = s.match(BARE_IST);
  const d = m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4] || '00'}+05:30`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dayNum = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 864e5);
};
const istYmd = (now) => new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Whole India calendar days from today to the closing date (0 = closes today, negative = closed). null if no date. */
export function daysToClose(t, now = Date.now()) {
  if (!t?.end_date || !DAY_ONLY.test(t.end_date)) return null;
  return dayNum(t.end_date) - dayNum(istYmd(now));
}

/** 'closes today' | 'closes tomorrow' | 'in 5 days' | 'closed yesterday' | 'closed 40 days ago'. */
export function closeWords(t, now = Date.now()) {
  const n = daysToClose(t, now);
  if (n === null) return null;
  if (n === 0) return 'closes today';
  if (n === 1) return 'closes tomorrow';
  if (n > 1) return `in ${n} days`;
  if (n === -1) return 'closed yesterday';
  return `closed ${-n} days ago`;
}

/** '2:00 pm' from the register's "14:00". */
export function endTimeWords(endTime) {
  const m = String(endTime || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2]);
  const h12 = h % 12 || 12;
  return `${h12}:${String(min).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Still being worked on: an open status and the closing date not passed. */
export function isOpen(t, now = Date.now()) {
  const s = STATUS[t.status];
  if (s && !s.open) return false;
  const n = daysToClose(t, now);
  return n === null || n >= 0;
}

// Stages before a bid / no-bid answer (the same list as Today's Needs you).
const UNDECIDED = new Set(['new', 'maybe', 'asked', 'docs_received', 'reported']);

/** Still waiting for her Go for it / No bid, and not closed yet. */
export function needsDecision(t, now = Date.now()) {
  if (!UNDECIDED.has(t?.status || 'new')) return false;
  const n = daysToClose(t, now);
  return n === null || n >= 0;
}

/** Closing within the next `days` days (today included). */
export const closesWithin = (t, days = 7, now = Date.now()) => {
  const n = daysToClose(t, now);
  return n !== null && n >= 0 && n <= days;
};

// ── Small text helpers ──────────────────────────────────────────────────────

/** "Refer to Document" → 'In the tender papers'; empty → null. */
export function valueWords(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  if (/refer|see (the )?doc|as per doc/i.test(String(value))) return 'In the tender papers';
  return String(value);
}

/** "/Users/x/Desktop/Prime Tender Consultant/Tenders/47303997 - Yantra" → "Tenders/47303997 - Yantra". */
export function shortPath(p) {
  if (!p) return null;
  const s = String(p);
  const i = s.indexOf('/Tenders/');
  if (i !== -1) return s.slice(i + 1);
  return s.replace(/^\/Users\/[^/]+\//, '~/');
}

/** Lower-case text of everything searchable in one tender. */
export function tenderSearchText(t) {
  return [
    t.id, t.tender_no, t.buyer, t.items, t.location, t.portal, t.value, t.reason,
    tenderStatusName(t.status), verdictName(t.verdict), ...(Array.isArray(t.matched) ? t.matched : []),
    t.last_update?.note,
  ].filter(Boolean).join(' ').toLowerCase();
}
