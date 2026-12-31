// Turns the raw figures into what the Leads tabs show.
// - Enquiries: the enquiries agent's notes (snapshot `enquiries`, from the Mac) merged with
//   the leads saved on the app's Enquiries list (database). One card per enquiry: the agent's
//   later notes on the same lead (follow-ups, repeats) sit inside that card.
// - Replies: email replies (snapshot `replies`) and WhatsApp replies (snapshot `wa_replies`)
//   in one list, split into replies from leads, messages from customers, and automatic ones.
import { toDate } from '../../ui';
import { istDay, sourceFromApplication } from './words';

const time = (v) => toDate(v)?.getTime() || 0;
/** A snapshot whose data is missing or { error } counts as not available. */
export const snapData = (item) => (item && item.data && !item.data.error ? item.data : null);
export const snapError = (item) => (item?.data?.error ? String(item.data.error) : null);

/**
 * Enquiry cards, newest first:
 * [{ key, date, company, city, product, qty, source, legit, outcome, summary, gmailUrl,
 *    has_draft, prospect_id, prospect, followups: [entry…], latestAt, notEnquiry, fromApp }]
 */
export function buildEnquiries(entries, prospects, byId) {
  const groups = new Map();
  (entries || []).forEach((e, i) => {
    const key = e.prospect_id ? `p${e.prospect_id}` : `e${i}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  });

  const cards = [];
  const seen = new Set();
  for (const [key, list] of groups) {
    const ordered = [...list].sort((a, b) => time(a.enquiry_date || a.at) - time(b.enquiry_date || b.at)
      || time(a.at) - time(b.at));
    const main = ordered.find((e) => e.outcome && e.outcome !== 'skipped') || ordered[0];
    const followups = ordered.filter((e) => e !== main);
    const pid = main.prospect_id || null;
    const prospect = pid ? byId.get(pid) || null : null;
    if (pid) seen.add(pid);
    const withGmail = [main, ...followups].find((e) => e.gmailUrl);
    const date = prospect?.enquiry_date || main.enquiry_date || istDay(main.at) || istDay(prospect?.created_at);
    const latestAt = [...list].reduce((m, e) => Math.max(m, time(e.at)), 0);
    cards.push({
      key,
      date,
      company: main.company || prospect?.company || null,
      person: prospect?.person || main.person || null,
      city: main.city || [prospect?.city, prospect?.country && !/^india$/i.test(prospect.country) ? prospect.country : null].filter(Boolean).join(', ') || null,
      product: main.product || prospect?.product_fit || null,
      qty: main.qty || null,
      source: sourceFromApplication(prospect?.application) || main.source || 'other',
      legit: main.legit || null,
      outcome: main.outcome || null,
      summary: main.summary || '',
      gmailUrl: withGmail?.gmailUrl || null,
      has_draft: list.some((e) => e.has_draft),
      prospect_id: pid,
      prospect,
      missingLead: !!(pid && !prospect),
      followups,
      latestAt: latestAt || null,
      notEnquiry: list.every((e) => e.outcome === 'skipped') && !(prospect && prospect.segment === 'inbound-enquiries'),
      fromApp: false,
    });
  }

  // Leads on the Enquiries list that the agent's latest notes do not mention (for example the
  // website WhatsApp leads, or ones older than the newest 80 notes).
  for (const p of prospects || []) {
    if (p.segment !== 'inbound-enquiries' || seen.has(p.id)) continue;
    const [product, qty] = String(p.product_fit || '').split(' · ');
    cards.push({
      key: `db${p.id}`,
      date: p.enquiry_date || istDay(p.created_at),
      company: p.company,
      person: p.person || null,
      city: [p.city, p.country && !/^india$/i.test(p.country) ? p.country : null].filter(Boolean).join(', ') || null,
      product: product || null,
      qty: qty || null,
      source: sourceFromApplication(p.application) || 'other',
      legit: null,
      outcome: 'app',
      summary: '',
      gmailUrl: null,
      has_draft: false,
      prospect_id: p.id,
      prospect: p,
      missingLead: false,
      followups: [],
      latestAt: null,
      notEnquiry: false,
      fromApp: true,
    });
  }

  return cards.sort((a, b) => time(b.date) - time(a.date) || (b.latestAt || 0) - (a.latestAt || 0));
}

const CUSTOMER_TYPES = new Set(['customer', 'customer_business']);
const AUTO_TYPES = new Set(['auto_reply', 'bounce']);

/**
 * One list of replies, newest first:
 * [{ key, channel: 'email'|'whatsapp', at, company, list, type, text, suggested, has_draft,
 *    prospect_id, customer_id, group: 'leads'|'customers'|'automatic' }]
 */
export function buildReplies(emailEntries, waEntries) {
  const out = [];
  (emailEntries || []).forEach((e, i) => {
    const type = e.class || null;
    out.push({
      key: `em${i}`,
      channel: 'email',
      at: e.at,
      company: e.company || null,
      list: e.list || null,
      type,
      text: e.summary || '',
      suggested: e.suggestedStatus || null,
      has_draft: !!e.has_draft,
      prospect_id: e.prospect_id || null,
      customer_id: null,
      group: CUSTOMER_TYPES.has(type) ? 'customers' : AUTO_TYPES.has(type) ? 'automatic' : 'leads',
    });
  });
  (waEntries || []).forEach((e, i) => {
    const type = e.class || null;
    const isCustomer = e.kind === 'customer' || CUSTOMER_TYPES.has(type);
    out.push({
      key: `wa${i}`,
      channel: 'whatsapp',
      at: e.at,
      company: e.company || null,
      list: e.list || null,
      type,
      text: e.gist || '',
      suggested: e.suggested_status || null,
      has_draft: false,
      prospect_id: e.prospect_id || null,
      customer_id: e.customer_id || null,
      group: isCustomer ? 'customers' : AUTO_TYPES.has(type) ? 'automatic' : 'leads',
    });
  });
  return out.sort((a, b) => time(b.at) - time(a.at));
}

/** Everything the agents noted about one lead (enquiries + replies), newest first. */
export function agentNotesFor(id, items) {
  if (!id) return [];
  const n = Number(id);
  const out = [];
  for (const e of snapData(items.enquiries)?.entries || []) {
    if (Number(e.prospect_id) === n) out.push({ kind: 'enquiry', at: e.at, date: e.enquiry_date, text: e.summary, outcome: e.outcome, gmailUrl: e.gmailUrl, product: e.product, qty: e.qty });
  }
  for (const e of snapData(items.replies)?.entries || []) {
    if (Number(e.prospect_id) === n) out.push({ kind: 'email', at: e.at, text: e.summary, type: e.class, suggested: e.suggestedStatus, has_draft: e.has_draft });
  }
  for (const e of snapData(items.wa_replies)?.entries || []) {
    if (Number(e.prospect_id) === n) out.push({ kind: 'whatsapp', at: e.at, text: e.gist, type: e.class, suggested: e.suggested_status });
  }
  return out.sort((a, b) => time(b.at) - time(a.at));
}
