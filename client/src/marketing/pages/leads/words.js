// Plain words for the Leads page: enquiry checks and outcomes, reply types, where an
// enquiry came from, touch names and history lines. Shared lists, statuses and agents
// live in ../../labels.js; only what the Leads page alone needs is here.
import { toDate } from '../../ui';

const TZ = 'Asia/Kolkata';
const titleFromCode = (code) => String(code || '').replace(/[-_]+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());

// ── Dates (India calendar days) ─────────────────────────────────────────────
/** Any date-ish value → 'YYYY-MM-DD' in India, or null. */
export function istDay(value) {
  const d = toDate(value);
  return d ? d.toLocaleDateString('en-CA', { timeZone: TZ }) : null;
}
const dayNum = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
/** How many India calendar days ago a value was (0 = today), or null. */
export function daysAgo(value, now = Date.now()) {
  const day = istDay(value);
  return day ? dayNum(istDay(now)) - dayNum(day) : null;
}
/** Period filter values → label and the number of days (null = all). */
export const PERIODS = [
  { id: '7', label: 'Last 7 days', days: 7 },
  { id: '30', label: 'Last 30 days', days: 30 },
  { id: 'all', label: 'All', days: null },
];
export const inPeriod = (value, periodId, now) => {
  const p = PERIODS.find((x) => x.id === periodId);
  if (!p || p.days === null) return true;
  const ago = daysAgo(value, now);
  return ago !== null && ago < p.days;
};

// ── Enquiries ──────────────────────────────────────────────────────────────
/** The enquiries agent's genuineness check, in plain words. */
export const LEGIT = {
  verified_business: { name: 'Real business', tone: 'green', what: 'Checked online: the company has a website, GST number or listing that matches.' },
  likely_genuine: { name: 'Looks genuine', tone: 'sky', what: 'The details hang together, but the company was not fully confirmed online.' },
  unverified: { name: 'Not confirmed', tone: 'amber', what: 'The company could not be found online. Ask for full details before you quote.' },
  suspicious: { name: 'Looks suspicious', tone: 'red', what: 'Signs of a scam or phishing. Do not open links or attachments, and do not quote.' },
};
export const NOT_CHECKED = { name: 'Not checked', tone: 'gray', what: 'The agent did not run a genuineness check on this one.' };
export const legitOf = (key) => LEGIT[key] || NOT_CHECKED;

/** What the enquiries agent did with each message. */
export const OUTCOMES = {
  added: { name: 'Added as a new lead', tone: 'navy', what: 'A new lead was added to the app, on the Enquiries list.' },
  customer: { name: 'From a customer', tone: 'green', what: 'An existing customer wrote. They are answered as a customer, not as a new lead.' },
  matched: { name: 'Already in the app', tone: 'violet', what: 'This company was already a lead, so nothing new was added.' },
  indiamart: { name: 'IndiaMART lead', tone: 'orange', what: 'A portal lead. Read the buyer details in IndiaMART yourself; never buy credits.' },
  suspicious: { name: 'Held back', tone: 'red', what: 'Held back because it looks suspicious.' },
  not_our_product: { name: 'Not our product', tone: 'gray', what: 'They asked for something PHE does not make.' },
  skipped: { name: 'Not an enquiry', tone: 'gray', what: 'Bank mail, newsletters, suppliers selling to PHE, or a repeat of an earlier message.' },
  app: { name: 'Saved in the app', tone: 'navy', what: 'Saved on the Enquiries list. The agent notes for it are not in the latest summary from your Mac.' },
};
export const outcomeOf = (key) => OUTCOMES[key] || { name: titleFromCode(key) || 'Not recorded', tone: 'slate', what: '' };

/** Where an enquiry came from. Keys mix the agent's `source` and the app's `application`. */
export const ENQUIRY_SOURCES = {
  email: { name: 'Email', short: 'Email' },
  website: { name: 'Website form', short: 'Website form' },
  'website-whatsapp': { name: 'WhatsApp from the website', short: 'Website WhatsApp' },
  exportersindia: { name: 'ExportersIndia', short: 'ExportersIndia' },
  indiamart: { name: 'IndiaMART', short: 'IndiaMART' },
  other: { name: 'Not recorded', short: 'Not recorded' },
};
export const ENQUIRY_SOURCE_ORDER = ['email', 'website', 'website-whatsapp', 'exportersindia', 'indiamart', 'other'];
export const enquirySourceName = (key) => ENQUIRY_SOURCES[key]?.name || titleFromCode(key) || 'Not recorded';

/** The app's `application` on an Enquiries lead → a source key. */
export function sourceFromApplication(app) {
  const a = String(app || '').toLowerCase();
  if (!a) return null;
  if (a.includes('whatsapp')) return 'website-whatsapp';
  if (a.includes('exporters')) return 'exportersindia';
  if (a.includes('indiamart')) return 'indiamart';
  if (a.includes('website')) return 'website';
  if (a.includes('email')) return 'email';
  return null;
}

// ── Replies ────────────────────────────────────────────────────────────────
/** Reply types the email and WhatsApp replies agents use. */
export const REPLY_TYPES = {
  interested: { name: 'Interested', tone: 'amber', what: 'Wants a price, a sample, a visit or a talk.' },
  question: { name: 'Question', tone: 'sky', what: 'Asked something that needs an answer.' },
  not_interested: { name: 'Not interested', tone: 'rose', what: 'Said no, or asked not to be contacted.' },
  referral: { name: 'Passed you on', tone: 'violet', what: 'Sent you to someone else in their company or outside it.' },
  kk_star_reply: { name: 'Answered the stall ★ message', tone: 'violet', what: 'Wrote back to the Khadya Khurak stall ★ follow-up.' },
  kk_visit: { name: 'About visiting the stall', tone: 'violet', what: 'Wrote about visiting the PHE stall at Khadya Khurak.' },
  customer: { name: 'Customer business', tone: 'green', what: 'An existing customer writing about an order, payment, delivery or quote.' },
  customer_business: { name: 'Customer business', tone: 'green', what: 'An existing customer writing about an order, payment, delivery or quote.' },
  thanks_ack: { name: 'Thanks or OK', tone: 'slate', what: 'A short thank-you, OK or thumbs up. Nothing to answer.' },
  auto_reply: { name: 'Automatic reply', tone: 'gray', what: 'An out-of-office note, a receipt or a spam check, not a person.' },
  bounce: { name: 'Bounced', tone: 'rose', what: 'The email did not arrive: the address does not work.' },
  other: { name: 'Other', tone: 'slate', what: 'Did not fit the other types.' },
};
export const replyTypeOf = (key) => REPLY_TYPES[key] || { name: titleFromCode(key) || 'Not sorted', tone: 'slate', what: '' };
/** Display order for the reply-type filter. */
export const REPLY_TYPE_ORDER = ['interested', 'question', 'kk_star_reply', 'kk_visit', 'referral', 'not_interested', 'other', 'customer', 'customer_business', 'thanks_ack', 'auto_reply', 'bounce'];

// ── Touches (short form) ───────────────────────────────────────────────────
// The full names (with each campaign's own touch labels) are in ./touches.js, which loads the
// big campaign texts file, so it is only used inside the lead panel.
/** A touch key in short words, without campaign labels: 'g1' → 'Gmail email 1', 't3' → 'Touch 3'. */
export function touchShort(key) {
  const k = String(key || '').replace(/^[^:]+:/, '');
  const g = /^g(\d+)$/.exec(k);
  if (g) return `Gmail email ${g[1]}`;
  const c = /^call(\d+)$/.exec(k);
  if (c) return `Call ${c[1]}`;
  if (/^t\d+$/.test(k)) return `Touch ${k.slice(1)}`;
  return titleFromCode(k) || 'A touch';
}

// ── Text with bold ──────────────────────────────────────────────────────────
/**
 * Split text into plain and bold parts. Email bodies mark bold as **x** (htmlToBody);
 * WhatsApp marks it as *x*. Returns [{ text, bold }].
 */
export function boldParts(text, style = 'email') {
  const s = String(text || '');
  const re = style === 'whatsapp' ? /(\*[^*\n]+\*)/g : /(\*\*[^*]+?\*\*)/g;
  return s.split(re).filter((p) => p !== '').map((p) => {
    if (style === 'whatsapp' && /^\*[^*\n]+\*$/.test(p)) return { text: p.slice(1, -1), bold: true };
    if (style !== 'whatsapp' && /^\*\*[^*]+?\*\*$/.test(p)) return { text: p.slice(2, -2), bold: true };
    return { text: p, bold: false };
  });
}

/** "City, Country" (country left out for India unless there is no city). */
export function placeOf(p) {
  if (!p) return '';
  const country = p.country && !/^india$/i.test(p.country) ? p.country : '';
  const parts = [p.city || (country ? '' : p.state), country].filter(Boolean);
  if (!parts.length && p.country) return p.country;
  return parts.join(', ');
}
