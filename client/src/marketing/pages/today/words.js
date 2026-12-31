// Plain words for the codes the agents write (reply classes, enquiry outcomes, touches),
// used only on the Today page. Shared names (lists, statuses, agents) come from labels.js.
import { AGENTS, segmentShort } from '../../labels';

export const GMAIL = {
  drafts: 'https://mail.google.com/mail/u/0/#drafts',
  scheduled: 'https://mail.google.com/mail/u/0/#scheduled',
  replies: 'https://mail.google.com/mail/u/0/#label/PHE+Prospect+Reply',
};

// Email replies (replies snapshot).
const REPLY_CLASS = {
  interested: 'Interested',
  customer: 'From a customer',
  auto_reply: 'Automatic reply',
  bounce: 'Bounced',
  other: 'Other',
};
export const replyClassName = (c) => REPLY_CLASS[c] || (c ? String(c).replace(/_/g, ' ') : 'Not sorted');

// WhatsApp replies (wa_replies snapshot).
const WA_CLASS = {
  interested: 'Interested',
  question: 'Asked a question',
  kk_star_reply: 'Stall ★ visitor replied',
  kk_visit: 'Coming to the expo',
  customer_business: 'Customer business',
  thanks_ack: 'Said thanks',
  auto_reply: 'Automatic reply',
};
export const waClassName = (c) => WA_CLASS[c] || (c ? String(c).replace(/_/g, ' ') : 'Not sorted');

/** WhatsApp reply classes that usually need an answer from her. */
export const WA_TO_ANSWER = ['interested', 'question', 'kk_star_reply'];

// Enquiry outcomes (enquiries snapshot), as MARKETING_SNAPSHOTS.md words them.
const OUTCOME = {
  added: 'New lead added to Enquiries',
  customer: 'An existing customer wrote',
  matched: 'Already in the app',
  indiamart: 'IndiaMART lead to read (never buy credits)',
  suspicious: 'Looked suspicious, not added',
  not_our_product: 'Not a product PHE makes',
  skipped: 'Not an enquiry',
};
export const outcomeName = (o) => OUTCOME[o] || (o ? String(o).replace(/_/g, ' ') : 'Recorded');

const SOURCE = { email: 'Email', website: 'Website', indiamart: 'IndiaMART', exportersindia: 'ExportersIndia' };
export const enquirySource = (s) => SOURCE[s] || (s ? String(s) : '');

/** 't3' → 'Touch 3'. Other keys become readable words. */
export function touchName(key) {
  const m = String(key || '').match(/^t(\d+)$/i);
  if (m) return `Touch ${m[1]}`;
  return String(key || 'Message').replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export const channelWord = (channel, n) => {
  if (channel === 'whatsapp') return n === 1 ? 'WhatsApp' : 'WhatsApps';
  if (channel === 'call') return n === 1 ? 'call' : 'calls';
  return n === 1 ? 'email' : 'emails';
};

export const STALL_STAR = 'khadya-khurak-stall-star';
export const listShort = (code) => (code ? segmentShort(code) : 'No list');

/** The short name for an agent: labels.js first, then the app's own name without the "PHE" prefix. */
export function agentShortName(a) {
  if (AGENTS[a.id]?.name) return AGENTS[a.id].name;
  return String(a.name || a.id || 'Agent').replace(/^PHE\s*/i, '').replace(/\s*[(–-].*$/, '').trim() || a.id;
}

// The Israel trip (owner's plan): team away 2–8 Jan 2027, meetings Sun 3 – Thu 7.
export const ISRAEL_TRIP = { from: '2027-01-02', to: '2027-01-08', meetings: 'Sun 3 – Thu 7 Jan' };
