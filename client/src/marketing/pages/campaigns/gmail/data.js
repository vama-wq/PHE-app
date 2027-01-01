// Plain helpers for the Gmail lists and older-campaign screens. Nothing here talks to the server.
// Sources: the gmail_messages snapshot (MARKETING_SNAPSHOTS.md), the app's campaign texts
// (campaigns/listCampaigns.js) and GET /marketing/campaigns/lists (what the app recorded per list).
import { campaignFor } from '../../../campaigns/listCampaigns';
import { SEGMENTS, STOPPED, segmentName } from '../../../labels';
import { fmtDate, toDate } from '../../../ui';
import { gmailReason } from '../util';

const TZ = 'Asia/Kolkata';
const titleFromCode = (code) => String(code || '').replace(/[-_]+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());

/** Any date-ish value → its India day 'YYYY-MM-DD', or null. */
export function istDay(value) {
  const d = toDate(value);
  return d ? d.toLocaleDateString('en-CA', { timeZone: TZ }) : null;
}
const ms = (v) => toDate(v)?.getTime() || 0;

/** A list's name: the app's friendly name, else the name the snapshot gives (old lists no longer in the app). */
export const listLabel = (code, snapName) => (SEGMENTS[code] ? segmentName(code) : snapName || segmentName(code));
/** Short list name for counts and chips. */
export const listShort = (code, snapName) => SEGMENTS[code]?.short
  || (snapName ? snapName.replace(/^Khadya Khurak 2026 · /, 'KK ') : segmentName(code));

// ── Steps ───────────────────────────────────────────────────────────────────
/** A campaign touch of the app's list campaign (for steps whose text the app holds), or null. */
export function findTouch(code, key) {
  const c = campaignFor(code);
  if (!c || !key) return null;
  const index = (c.touches || []).findIndex((t) => t.key === key);
  return index >= 0 ? { campaign: c, index, touch: c.touches[index] } : null;
}

/** 'g2' → 'Email 2'; a campaign touch → its label ('Invite + flyer'); else words from the key. */
export function stepName(code, key) {
  const k = String(key || '');
  const g = /^g(\d+)$/.exec(k);
  if (g) return `Email ${g[1]}`;
  const t = findTouch(code, k);
  if (t) return t.touch.label;
  return k ? titleFromCode(k) : 'Next email';
}

/** The person's next email (always the last step), or null. */
export const waitingStep = (p) => {
  const s = (p.steps || [])[(p.steps || []).length - 1];
  return s && s.state === 'waiting' ? s : null;
};

/**
 * Every step of a list, in order: the plan's steps, then any step key seen on people but not in the plan.
 * Each: { n, key, name, what, day, date, gap, sent, drafted, waiting, held, due: [[day, n]], subjects: [[subject, n]],
 *         first, last, touch } — touch is the app campaign touch when the app holds this step's text.
 * nextNew: people whose next email has no step yet (an expo campaign that finished): { count, held, what, why }.
 */
export function listSteps(list) {
  const people = list.people || [];
  const planSteps = list.plan?.steps || [];
  const keys = planSteps.map((s) => s.key);
  for (const p of people) for (const s of p.steps || []) if (s.key && !keys.includes(s.key)) keys.push(s.key);

  let prevDay = null;
  const rows = keys.map((key, i) => {
    const ps = planSteps.find((s) => s.key === key) || null;
    let sent = 0; let drafted = 0; let waiting = 0; let held = 0; let first = null; let last = null;
    const subjects = new Map(); const due = new Map();
    for (const p of people) {
      for (const s of p.steps || []) {
        if (s.key !== key) continue;
        if (s.state === 'sent') {
          sent += 1;
          const d = istDay(s.at);
          if (d && (!first || d < first)) first = d;
          if (d && (!last || d > last)) last = d;
        } else if (s.state === 'drafted') {
          drafted += 1;
        } else if (s.state === 'waiting') {
          waiting += 1;
          if (s.held) held += 1;
          else if (s.at) due.set(s.at, (due.get(s.at) || 0) + 1);
        }
        if ((s.state === 'sent' || s.state === 'drafted') && s.subject) subjects.set(s.subject, (subjects.get(s.subject) || 0) + 1);
      }
    }
    const day = typeof ps?.day === 'number' ? ps.day : null;
    const gap = day !== null && prevDay !== null ? day - prevDay : null;
    if (day !== null) prevDay = day;
    return {
      n: i + 1,
      key,
      name: stepName(list.list, key),
      what: ps?.what || null,
      day,
      date: ps?.date || null,
      gap,
      inPlan: !!ps,
      sent,
      drafted,
      waiting,
      held,
      due: [...due].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      subjects: [...subjects].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
      first,
      last,
      touch: /^g\d+$/.test(key) ? null : findTouch(list.list, key),
    };
  });

  const next = people.filter((p) => p.status !== 'stopped').map(waitingStep).filter((s) => s && !s.key);
  const nextNew = next.length
    ? { count: next.length, held: next.filter((s) => s.held).length, what: next[0].what || null, why: next[0].why || null }
    : null;
  return { rows, nextNew };
}

/** Agent-written text with 'YYYY-MM-DD' days → the same text with '7 Dec 2026'. */
export const prettyDates = (text) => String(text || '').replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (d) => fmtDate(d));

/** 'Email 2 (day 3): a gentle nudge …' → 'A gentle nudge …' (the step name and day are shown beside it). */
export function whatWords(w) {
  const rest = String(w || '').replace(/^[^:]{1,40}:\s*/, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** When a step goes: 'First email', '3 days after email 1 (3 days after the step before)', 'Dated 26 Nov 2026'. */
export function stepWhen(row) {
  if (row.date) return { main: `Dated ${fmtDate(row.date)}`, date: row.date };
  if (row.day === 0) return { main: 'The first email' };
  if (row.day !== null) {
    const after = row.gap !== null && row.gap !== row.day ? `, ${row.gap} ${row.gap === 1 ? 'day' : 'days'} after the step before` : '';
    return { main: `${row.day} ${row.day === 1 ? 'day' : 'days'} after email 1${after}` };
  }
  return { main: row.inPlan ? 'No set day' : 'Not in the plan: sent to some people' };
}

// ── People ──────────────────────────────────────────────────────────────────
const STOP_TONE = (reason) => {
  const r = String(reason || '').toLowerCase();
  if (/bounc/.test(r)) return 'rose';
  if (/repl/.test(r)) return 'violet';
  if (/removed/.test(r)) return 'gray';
  return 'slate';
};

/** One row of a list's people table. */
export function personRow(list, p) {
  const steps = p.steps || [];
  const sent = steps.filter((s) => s.state === 'sent');
  const drafts = steps.filter((s) => s.state === 'drafted');
  const lastSent = sent[sent.length - 1] || null;
  const lastSentAt = sent.reduce((m, s) => (ms(s.at) > ms(m) ? s.at : m), null);
  const w = waitingStep(p);
  let state; let tone; let why = null; let order;
  if (p.status === 'stopped') {
    state = 'Stopped';
    tone = STOP_TONE(p.stopped?.reason);
    why = p.stopped?.reason ? gmailReason(p.stopped.reason) : 'The reason is not available yet.';
    order = 3;
  } else if (w) {
    state = w.held ? 'Waiting · on hold' : 'Waiting';
    tone = w.held ? 'amber' : 'sky';
    why = w.held ? (w.why || null) : (w.at ? `Due ${fmtDate(w.at)}` : (w.why || null));
    order = w.held ? 1 : 0;
  } else {
    state = 'All emails sent';
    tone = 'green';
    order = 2;
  }
  let reached = 'Nothing sent yet';
  if (lastSent) reached = stepName(list.list, lastSent.key);
  else if (drafts.length) reached = `${stepName(list.list, drafts[drafts.length - 1].key)}: written, not sent`;
  return {
    id: p.prospect_id,
    company: p.company || 'Name not available yet',
    reached,
    reachedN: lastSent ? lastSent.n || sent.length : 0,
    sentCount: sent.length,
    lastSentAt,
    state,
    tone,
    why,
    order,
    stoppedAt: p.stopped?.at || null,
    next: w,
    person: p,
  };
}

// ── Older campaigns ─────────────────────────────────────────────────────────
// Every list campaign in campaigns/listCampaigns.js except the stall ★ one (live, sent by the agents).
// listCampaigns.js keeps its campaign map private, so when a campaign is added there, add its list here.
export const OLD_CAMPAIGN_LISTS = [
  'khadya-khurak-exhibitors', 'khadya-khurak-visitors', 'pharma-tech-expo',
  'oman', 'qatar', 'vietnam', 'zambia', 'existing-customers',
];

/** The switch row for a key from the switches snapshot, else the fixed STOPPED entry from labels.js. */
function switchSince(switches, key, stoppedKey) {
  const row = (switches || []).find((s) => s.key === key);
  if (row) return { word: row.label || null, since: row.since || null, why: row.why || null };
  const fixed = STOPPED.find((s) => s.key === stoppedKey);
  return fixed ? { word: null, since: fixed.since, why: fixed.why } : { word: null, since: null, why: null };
}

/**
 * Where an old campaign stands, from the snapshots (never guessed):
 *   retired — its list is in the Gmail agent's RETIRED list
 *   paused  — its list is on hold (cold lists: Zoho paused 14 Nov, campaign WhatsApp stopped 16 Nov)
 *   idle    — neither: no agent sends it
 * Returns { key, label, lines: [{ label, word?, since?, why? }] }: 'Zoho emails: Paused since 14 Nov 2026. <why>'.
 */
export function campaignState(code, { msgList, holdSet, retiredSet, switches, coldWhatsapp = true, touches = [] }) {
  const zoho = switchSince(switches, 'zoho', 'zoho');
  const coldWa = switchSince(switches, 'cold_whatsapp', 'whatsapp-cold');
  const hold = (switches || []).find((s) => s.key === `hold:${code}`);
  const zohoLine = { label: 'Zoho emails', word: zoho.word || 'Paused', since: zoho.since, why: zoho.why };
  const waLine = coldWhatsapp ? { label: 'Campaign WhatsApp', word: coldWa.word || 'Stopped', since: coldWa.since, why: coldWa.why } : null;
  if (retiredSet.has(code)) {
    return {
      key: 'retired',
      label: 'Retired',
      lines: [
        { label: 'Gmail emails', word: 'Retired', why: msgList?.why || null },
        msgList && msgList.in_app === false ? { label: 'In the app', why: 'This list was removed from the app on 29 Dec 2026.' } : null,
        zohoLine,
        waLine,
      ].filter(Boolean),
    };
  }
  if (holdSet.has(code)) {
    return {
      key: 'paused',
      label: 'Paused',
      lines: [
        zohoLine,
        waLine,
        { label: 'Gmail emails to this list', word: hold?.label || 'On hold', since: hold?.since || null, why: hold?.why || 'Until you approve a new campaign for this list: approve it under Campaigns → Waiting for your OK.' },
      ].filter(Boolean),
    };
  }
  const dated = touches.map((t) => t.day).filter((d) => typeof d === 'string' && d);
  return {
    key: 'idle',
    label: 'Not running',
    lines: [
      { label: 'Who sends it', why: 'No agent sends this campaign. Its messages were sent one by one from the app.' },
      dated.length > 1 ? { label: 'Its dates', why: `${dated[0]} to ${dated[dated.length - 1]} 2026.` } : null,
    ].filter(Boolean),
  };
}

/** The touches the app recorded for a list (GET /marketing/campaigns/lists), by touch key: { [key]: [{ channel, n, first_at, last_at }] }. */
export function appTouchesByKey(lists, code) {
  const l = (lists || []).find((x) => x.segment === code);
  const out = {};
  for (const t of l?.touches || []) (out[t.touch_key] ||= []).push(t);
  return out;
}

/** Gmail record for a list (gmail_messages): { [stepKey]: { sent, drafted, first, last } }. */
export function gmailByKey(msgList) {
  const out = {};
  for (const p of msgList?.people || []) {
    for (const s of p.steps || []) {
      if (!s.key || (s.state !== 'sent' && s.state !== 'drafted')) continue;
      const o = (out[s.key] ||= { sent: 0, drafted: 0, first: null, last: null });
      if (s.state === 'drafted') { o.drafted += 1; continue; }
      o.sent += 1;
      const d = istDay(s.at);
      if (d && (!o.first || d < o.first)) o.first = d;
      if (d && (!o.last || d > o.last)) o.last = d;
    }
  }
  return out;
}

/** '22 Oct' (a fixed date) or 0 / 3 / 18 (days after the first message) → words. */
export function touchWhen(day) {
  if (typeof day === 'number') return day === 0 ? 'The first message' : `${day} ${day === 1 ? 'day' : 'days'} after the first message`;
  return day ? `Planned for ${day}` : '';
}
