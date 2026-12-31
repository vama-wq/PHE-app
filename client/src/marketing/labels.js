// Friendly names for everything the database stores as a code: lists (the `segment`
// column), lead statuses, channels, sources, social plan states and agents.
// Words for a busy owner: "list", not "segment"; statuses in plain words.
//
//   import { segmentName, STATUS, statusName, AGENTS, agentName } from '../labels';

// ── Lists (prospects.segment) ────────────────────────────────────────────────
// Every segment in the database on 31 Dec 2026. `short` fits a pill or a chart label;
// `what` is the one-line explanation. A new list the agents add later still shows,
// with a name made from its code (see segmentName).
export const SEGMENTS = {
  'inbound-enquiries': {
    name: 'Enquiries',
    short: 'Enquiries',
    what: 'People who contacted PHE: website, WhatsApp, ExportersIndia, IndiaMART or email.',
  },
  'existing-customers': {
    name: 'Existing customers',
    short: 'Customers',
    what: 'Companies that have ordered before. They get reorder reminders, not cold emails.',
  },
  'khadya-khurak-stall-star': {
    name: 'Khadya Khurak · met at stall ★',
    short: 'Stall ★',
    what: 'Visitors to the PHE stall at Khadya Khurak 2026 marked ★ (most promising). The agents send this campaign.',
  },
  'khadya-khurak-stall-general': {
    name: 'Khadya Khurak · met at stall',
    short: 'Stall (other)',
    what: 'The other visitors to the PHE stall at Khadya Khurak 2026.',
  },
  'khadya-khurak-interested': {
    name: 'Khadya Khurak · interested',
    short: 'KK interested',
    what: 'Khadya Khurak contacts who said they were interested.',
  },
  'pharma-tech-expo': {
    name: 'Pharma Tech Expo',
    short: 'Pharma Tech Expo',
    what: 'Contacts from the Pharma Tech Expo, held alongside Khadya Khurak 2026.',
  },
  israel: {
    name: 'Israel',
    short: 'Israel',
    what: 'Companies to meet on the Israel trip (2 to 8 Jan 2027).',
  },
  oman: { name: 'Oman', short: 'Oman', what: 'Machine makers and distributors in Oman.' },
  qatar: { name: 'Qatar', short: 'Qatar', what: 'Machine makers and distributors in Qatar.' },
  vietnam: { name: 'Vietnam', short: 'Vietnam', what: 'Machine makers and distributors in Vietnam.' },
  zambia: { name: 'Zambia', short: 'Zambia', what: 'Machine makers and distributors in Zambia.' },
  'sa-heating-partners': {
    name: 'South Africa · heating partners',
    short: 'South Africa',
    what: 'Heating companies in South Africa that could sell or use PHE heaters.',
  },
  pharma: {
    name: 'Pharma machine makers',
    short: 'Pharma',
    what: 'Companies that build pharma machines and use heaters inside them.',
  },
  defence: {
    name: 'Defence',
    short: 'Defence',
    what: 'Defence equipment makers and suppliers.',
  },
};

/** Display order for lists: enquiries and customers first, then events, then countries and industries. */
export const SEGMENT_ORDER = [
  'inbound-enquiries', 'existing-customers', 'khadya-khurak-stall-star', 'khadya-khurak-stall-general',
  'khadya-khurak-interested', 'pharma-tech-expo', 'israel', 'oman', 'qatar', 'vietnam', 'zambia',
  'sa-heating-partners', 'pharma', 'defence',
];

const titleFromCode = (code) => String(code || '')
  .replace(/[-_]+/g, ' ')
  .trim()
  .replace(/^\w/, (c) => c.toUpperCase());

/** Friendly list name for a segment code. Unknown codes become readable words. */
export const segmentName = (code) => SEGMENTS[code]?.name || titleFromCode(code) || 'No list';
/** Short list name for pills and chart labels. */
export const segmentShort = (code) => SEGMENTS[code]?.short || segmentName(code);
/** One line on what the list is, or '' if unknown. */
export const segmentWhat = (code) => SEGMENTS[code]?.what || '';
/** Sort helper: known lists in SEGMENT_ORDER, then the rest by name. */
export const segmentSort = (a, b) => {
  const ia = SEGMENT_ORDER.indexOf(a); const ib = SEGMENT_ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  return segmentName(a).localeCompare(segmentName(b));
};

// ── Lead statuses (prospects.status) ─────────────────────────────────────────
// The 9 statuses the server accepts, in pipeline order. `tone` is a Pill tone (ui.jsx).
// "not_interested" and "skip" stop every campaign message to that lead.
export const STATUSES = [
  { key: 'new', name: 'New', tone: 'slate', what: 'Not contacted yet.' },
  { key: 'exported', name: 'Old: in Zoho list', tone: 'sky', what: 'Was put in a Zoho list before Zoho was paused on 14 Nov. Not contacted since.' },
  { key: 'contacted', name: 'Contacted', tone: 'navy', what: 'At least one email, WhatsApp or call has gone to them.' },
  { key: 'replied', name: 'Replied', tone: 'violet', what: 'They wrote back.' },
  { key: 'interested', name: 'Interested', tone: 'amber', what: 'They want a price, a sample or a talk.' },
  { key: 'quoted', name: 'Quoted', tone: 'orange', what: 'A price has been sent to them.' },
  { key: 'won', name: 'Won', tone: 'green', what: 'They ordered.' },
  { key: 'not_interested', name: 'Not interested', tone: 'rose', what: 'They said no. They get no more campaign messages.' },
  { key: 'skip', name: 'Left out', tone: 'gray', what: 'Kept out of campaigns: wrong fit, already a customer, or a bad contact.' },
];
export const STATUS = Object.fromEntries(STATUSES.map((s) => [s.key, s]));
export const STATUS_KEYS = STATUSES.map((s) => s.key);
/** Statuses that stop all campaign messages. */
export const NO_CAMPAIGN_STATUSES = ['not_interested', 'skip'];
export const statusName = (key) => STATUS[key || 'new']?.name || titleFromCode(key);
export const statusTone = (key) => STATUS[key || 'new']?.tone || 'slate';
export const statusWhat = (key) => STATUS[key || 'new']?.what || '';

// ── Touches and channels (prospect_touches) ──────────────────────────────────
export const TOUCH_EXPLAINED = 'A touch is one message to a lead: an email, a WhatsApp or a phone call.';
export const CHANNELS = {
  email: { name: 'Email', tone: 'navy' },
  whatsapp: { name: 'WhatsApp', tone: 'green' },
  call: { name: 'Phone call', tone: 'amber' },
};
export const channelName = (key) => CHANNELS[key]?.name || titleFromCode(key);

// ── Where a lead came from (prospects.source) ────────────────────────────────
export const SOURCES = {
  enquiry: { name: 'They contacted us', tone: 'blue' },
  verified: { name: 'Checked contact', tone: 'green' },
  unverified: { name: 'Not checked yet', tone: 'gray' },
  'phone-only': { name: 'Phone only', tone: 'amber' },
  'stall-card': { name: 'Met at our stall', tone: 'violet' },
  'expo-card': { name: 'Card from an expo', tone: 'violet' },
  'customer-directory': { name: 'From our customer records', tone: 'navy' },
  'claude-research': { name: 'Found by research', tone: 'gray' },
};
export const sourceName = (key) => SOURCES[key]?.name || titleFromCode(key) || 'Not recorded';

export const PRIORITIES = {
  H: { name: 'High', tone: 'red' },
  M: { name: 'Medium', tone: 'slate' },
  L: { name: 'Low', tone: 'gray' },
};
export const priorityName = (key) => PRIORITIES[key]?.name || 'Medium';

// ── Social plan weeks (social_plan.status) ───────────────────────────────────
export const SOCIAL_STATUS = {
  draft: { name: 'Waiting for your OK', tone: 'red', what: 'The social agent wrote this. Nothing posts until you approve it.' },
  changes_requested: { name: 'Changes asked', tone: 'amber', what: 'You asked for changes. The social agent redoes it on its next run.' },
  approved: { name: 'Approved', tone: 'green', what: 'You approved it. The agent posts exactly what you saw.' },
};
export const socialStatusName = (key) => SOCIAL_STATUS[key]?.name || titleFromCode(key);

// ── Agents (Claude scheduled tasks on the owner's Mac) ───────────────────────
// Keyed by the scheduled task's id. `when` is the usual timing written in the task
// itself; the Agents page should prefer live figures from the snapshots when it has them.
// state: 'on' (runs on a timer), 'run-now' (only when she starts it), 'paused', 'off', 'one-off'.
export const AGENTS = {
  'phe-enquiries': {
    name: 'New enquiries',
    does: 'Catches new website, ExportersIndia, IndiaMART and email enquiries, checks each one is real, adds it to Enquiries and writes a draft answer. Never sends.',
    when: 'Every day, 11:10 am and 5:10 pm',
    state: 'on',
  },
  'phe-outreach-replies': {
    name: 'Email replies',
    does: 'Finds replies from leads in your Gmail, sorts them, writes draft answers and suggests status changes. Never sends.',
    when: 'Every day, 11 am and 5 pm',
    state: 'on',
  },
  'phe-whatsapp-replies': {
    name: 'WhatsApp replies',
    does: 'Reads a private copy of your WhatsApp chats with leads and customers only, lists new replies and suggests answers. Never opens or sends WhatsApp.',
    when: 'Every day, 5:25 pm',
    state: 'on',
  },
  'phe-gmail-outreach': {
    name: 'Gmail outreach',
    does: 'Writes the stall ★ emails as Gmail drafts and schedules them, records what was sent, and stops on a reply, a bounce or a "no".',
    when: 'Weekdays, 11:30 am',
    state: 'on',
  },
  'phe-whatsapp-campaign': {
    name: 'Stall ★ WhatsApp',
    does: 'Sends the next stall ★ WhatsApp follow-ups from your WhatsApp app, at most 10 at a sitting, and stops at any warning sign.',
    when: 'Only when you start it',
    state: 'run-now',
  },
  'phe-outreach-report': {
    name: 'Daily report',
    does: 'Emails you a short report: enquiries, replies, drafts waiting, the stall ★ campaign, Gmail outreach and tenders.',
    when: 'Every day, 6:30 pm',
    state: 'on',
  },
  'phe-seo-report': {
    name: 'SEO report',
    does: 'Reads Google Search Console, Google Analytics, Bing, LinkedIn page stats and YouTube, tracks your target keywords, proposes blog topics and emails you the report.',
    when: 'Mondays, 11:45 am',
    state: 'on',
  },
  'phe-blog-agent': {
    name: 'Blog writer',
    does: 'Writes the next blog article you approved for phe.co.in, shows it to you, and publishes only after your yes.',
    when: 'Only when you start it',
    state: 'run-now',
  },
  'phe-social-agent': {
    name: 'Social media planner',
    does: 'Plans the Monday, Wednesday and Friday posts with your real heater photos. Nothing is scheduled until you approve the week.',
    when: 'Thursdays, 12 noon',
    state: 'on',
  },
  'phe-linkedin-check': {
    name: 'LinkedIn check',
    does: 'Finds who accepted your invites, new people to invite with a note, thank-you messages, groups and posts for them. Never acts on LinkedIn.',
    when: 'Every day, 6 pm',
    state: 'on',
  },
  'phe-tenders': {
    name: 'Tenders',
    does: 'Researches the tenders in their folders, shows a bid or no-bid report, and prepares the bid for the ones you approve.',
    when: 'Only when you start it',
    state: 'run-now',
  },
  'phe-campaign-agent': {
    name: 'Zoho campaigns',
    does: 'Used to send email campaigns through Zoho.',
    when: 'Stopped',
    state: 'paused',
    stopped: 'Paused on 14 Nov 2026. Cold emails moved to one-to-one Gmail drafts.',
  },
  'phe-instagram-growth': {
    name: 'Instagram',
    does: 'Used to post and grow the Instagram account.',
    when: 'Stopped',
    state: 'paused',
    stopped: 'Paused. Instagram disabled the account on 26 Nov 2026. A new account must be warmed up by hand first.',
  },
  'phe-salesnav': {
    name: 'Sales Navigator',
    does: 'Used LinkedIn Sales Navigator to find people.',
    when: 'Stopped',
    state: 'off',
    stopped: 'Cancelled on 30 Dec 2026.',
  },
  'linkedin-khadya-remaining': {
    name: 'Khadya Khurak LinkedIn search',
    does: 'One-off job: found LinkedIn contacts for the Khadya Khurak companies not yet searched.',
    when: 'One-off',
    state: 'one-off',
  },
  'phe-arihant-existing-customer': {
    name: 'Add Arihant Tec',
    does: 'One-off job on 23 Dec 2026: added the customer Arihant Tec to Existing customers.',
    when: 'One-off',
    state: 'one-off',
  },
};
export const AGENT_STATES = {
  on: { name: 'On', tone: 'green' },
  'run-now': { name: 'Run when you start it', tone: 'navy' },
  paused: { name: 'Paused', tone: 'amber' },
  off: { name: 'Off', tone: 'gray' },
  'one-off': { name: 'One-off', tone: 'gray' },
};
export const agentName = (id) => AGENTS[id]?.name || titleFromCode(String(id || '').replace(/^phe-/, ''));

// ── Things that are stopped on purpose ──────────────────────────────────────
// Shown so nobody restarts them by accident. No page may offer a button for these.
export const STOPPED = [
  { key: 'whatsapp-cold', name: 'Cold WhatsApp campaigns', since: '2026-11-16', why: 'WhatsApp restricted the number after many campaign messages in one day. No campaign WhatsApp buttons anywhere.' },
  { key: 'zoho', name: 'Zoho email campaigns', since: '2026-11-14', why: 'Paused. Cold emails go as one-to-one Gmail drafts instead.' },
  { key: 'instagram', name: 'Instagram', since: '2026-11-26', why: 'Instagram disabled the account. Shown as Paused only.' },
  { key: 'salesnav', name: 'Sales Navigator', since: '2026-12-30', why: 'Cancelled.' },
];
