// "What happened": one timeline for a day, newest first, built from
//   - the database (GET /api/marketing/today/day): messages recorded, status changes, new leads;
//   - the Mac snapshots: the stall ★ campaign's own counts, replies, enquiries the agent checked,
//     and each agent's latest run.
// Many changes made together (an agent moving 20 leads at once) become one line with the names inside.
import { segmentName, statusName } from '../../labels';
import { fmtTime, istDay, toTime } from './time';
import { snapData } from './needs';
import {
  STALL_STAR, agentShortName, channelWord, enquirySource, listShort, outcomeName, replyClassName, touchName, waClassName,
} from './words';

export const KINDS = [
  { id: 'all', label: 'Everything' },
  { id: 'messages', label: 'Messages sent' },
  { id: 'leads', label: 'Lead changes' },
  { id: 'enquiries', label: 'Enquiries' },
  { id: 'replies', label: 'Replies' },
  { id: 'agents', label: 'Agent runs' },
];

const GROUP_WINDOW_MS = 15 * 60000;
/** The enquiries agent's note when it adds a new enquiry (it files it as Interested). */
export const NEW_ENQUIRY_NOTE = /^Enquiry agent: added/i;
const GROUP_MIN = 3;
const leadLink = (id) => (id ? `/leads?id=${id}` : null);
const place = (...parts) => parts.filter(Boolean).join(', ');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sumObj = (o) => Object.values(o || {}).reduce((s, v) => s + (Number(v) || 0), 0);
const perTouch = (o, word) => Object.entries(o || {}).filter(([, n]) => n > 0)
  .map(([t, n]) => `${n} ${word(n)} (${touchName(t)})`);

/** Status-log rows → timeline items. Runs of the same change within 15 minutes become one line. */
function statusItems(rows) {
  const out = [];
  let group = null;
  const flush = () => {
    if (!group) return;
    const g = group;
    group = null;
    if (g.rows.length < GROUP_MIN) { g.rows.forEach((r) => out.push(single(r))); return; }
    const notes = [...new Set(g.rows.map((r) => r.note).filter(Boolean))];
    const first = g.rows[0];
    out.push({
      key: `sg-${first.id}`, kind: 'leads', type: first.is_note ? 'note' : 'status', at: toTime(first.changed_at),
      title: first.is_note
        ? `Notes added to ${g.rows.length} leads`
        : `${g.rows.length} leads moved from ${statusName(first.from_status)} to ${statusName(first.to_status)}`,
      detail: notes.length === 1 ? notes[0] : 'Open the list to see each one and why.',
      rows: g.rows.map((r) => ({
        key: r.id, title: r.company || `Lead ${r.prospect_id}`, sub: [listShort(r.segment), notes.length > 1 ? r.note : null].filter(Boolean).join(' · '),
        to: leadLink(r.prospect_id),
      })),
    });
  };
  const single = (r) => ({
    key: `s-${r.id}`, kind: 'leads', type: r.is_note ? 'note' : 'status', at: toTime(r.changed_at),
    title: r.is_note
      ? `Note on ${r.company || `lead ${r.prospect_id}`}`
      : `${r.company || `Lead ${r.prospect_id}`}: ${statusName(r.from_status)} → ${statusName(r.to_status)}`,
    detail: [r.note, r.segment ? `List: ${segmentName(r.segment)}` : null].filter(Boolean).join(' · '),
    by: r.changed_by || null,
    to: leadLink(r.prospect_id),
  });
  for (const r of rows) {
    const k = `${r.is_note ? 'note' : `${r.from_status}>${r.to_status}`}|${r.changed_by || ''}`;
    const t = toTime(r.changed_at)?.getTime() || 0;
    if (group && group.k === k && group.start - t <= GROUP_WINDOW_MS) group.rows.push(r);
    else { flush(); group = { k, start: t, rows: [r] }; }
  }
  flush();
  return out;
}

/**
 * → { items, counts: { [kind]: n }, notes: string[], usedMac: string[] }
 * date: the day shown ('YYYY-MM-DD', India). dayData: the /today/day answer (may be undefined).
 */
export function buildTimeline({ date, dayData, snaps }) {
  const items = [];
  const notes = [];
  const usedMac = new Set();
  const onDate = (v) => istDay(v) === date;

  const gmail = snapData(snaps.gmail);
  const kk = snapData(snaps.kk_star);
  const kkToday = gmail && gmail.today && gmail.today.from === date ? gmail.today.kk_star : null;

  // ── Stall ★ campaign, straight from the campaign file on the Mac ───────────
  if (kkToday) {
    usedMac.add('gmail');
    const parts = [
      ...perTouch(kkToday.emails_sent, (n) => `${channelWord('email', n)} sent`),
      ...perTouch(kkToday.wa_sent, (n) => `${channelWord('whatsapp', n)} sent`),
      ...perTouch(kkToday.emails_drafted, (n) => (n === 1 ? 'email draft made' : 'email drafts made')),
    ];
    if (parts.length) {
      const sent = sumObj(kkToday.emails_sent) + sumObj(kkToday.wa_sent);
      items.push({
        key: 'kk-today', kind: 'messages', type: 'campaign', at: toTime(snaps.gmail.updated_at), atPrefix: 'as of',
        title: sent ? `Stall ★ campaign: ${plural(sent, 'message', 'messages')} sent so far` : 'Stall ★ campaign: drafts made so far',
        detail: parts.join(' · '),
        to: '/campaigns',
      });
    }
    for (const w of kkToday.wa_warnings || []) {
      items.push({
        key: `kkw-${w.at}-${w.what}`, kind: 'messages', type: 'warning', at: toTime(w.at),
        title: `WhatsApp warning: ${w.what}`, detail: w.why || '', to: '/campaigns',
      });
    }
  }
  if (kk && Array.isArray(kk.stops)) {
    const stops = kk.stops.filter((s) => s.at && onDate(s.at));
    if (stops.length) usedMac.add('kk_star');
    for (const [i, s] of stops.entries()) {
      const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(s.at));
      items.push({
        key: `kks-${s.row}-${s.at}-${i}`, kind: 'leads', type: 'stop', at: dayOnly ? null : toTime(s.at),
        title: `${s.company || `Row ${s.row}`}: stall ★ messages stopped`,
        detail: `Why: ${s.reason || 'not recorded'}`, to: '/campaigns',
      });
    }
  }

  // ── Messages recorded in the app ────────────────────────────────────────────
  const touches = dayData?.touches;
  if (touches) {
    let hidStall = 0;
    for (const g of touches.groups || []) {
      if (g.segment === STALL_STAR && kkToday) { hidStall += g.n; continue; }
      items.push({
        key: `t-${g.segment}-${g.channel}-${g.touch_key}`, kind: 'messages', type: g.channel, at: toTime(g.last_at),
        title: `${plural(g.n, channelWord(g.channel, 1), channelWord(g.channel, 2))} to ${listShort(g.segment)} (${touchName(g.touch_key)})`,
        detail: g.n > 1 && toTime(g.first_at)?.getTime() !== toTime(g.last_at)?.getTime()
          ? `Recorded in the app between ${fmtTime(g.first_at)} and ${fmtTime(g.last_at)}.`
          : 'Recorded in the app.',
        rows: (g.items || []).map((r, i) => ({
          key: `${r.prospect_id}-${i}`, title: r.company || `Lead ${r.prospect_id}`, sub: r.note || '', to: leadLink(r.prospect_id), at: r.done_at,
        })),
        rowsNote: g.items && g.n > g.items.length ? `Showing ${g.items.length} of ${g.n}.` : '',
      });
    }
    if (hidStall) {
      notes.push(`The app has also recorded ${plural(hidStall, 'stall ★ message', 'stall ★ messages')} today. They are inside the stall ★ line above, which comes straight from the campaign file on your Mac.`);
    }
    if (touches.capped) notes.push('Only the newest 1,000 messages of the day are listed.');
  }

  // ── New enquiries: the app's Enquiries list, plus what the enquiries agent recorded ──
  const enq = snapData(snaps.enquiries);
  const macEnq = enq && Array.isArray(enq.entries) ? enq.entries.filter((e) => onDate(e.at)) : [];
  if (macEnq.length) usedMac.add('enquiries');
  const macById = new Map(macEnq.filter((e) => e.prospect_id && e.outcome !== 'skipped').map((e) => [e.prospect_id, e]));
  const newLeads = dayData?.new_leads;
  const shownIds = new Set();
  for (const p of newLeads?.enquiries || []) {
    const m = macById.get(p.id);
    shownIds.add(p.id);
    items.push({
      key: `e-${p.id}`, kind: 'enquiries', type: 'enquiry', at: toTime(p.created_at),
      title: `New enquiry: ${p.company || 'company not recorded'}`,
      detail: [p.product_fit, place(p.city, p.state, p.country), p.application].filter(Boolean).join(' · '),
      extra: m?.summary || null,
      to: leadLink(p.id),
      href: m?.gmailUrl || null,
    });
  }
  for (const [i, e] of macEnq.entries()) {
    if (e.outcome === 'skipped') continue;
    if (e.prospect_id && shownIds.has(e.prospect_id)) continue;
    if (e.prospect_id) shownIds.add(e.prospect_id);
    items.push({
      key: `me-${e.at}-${i}`, kind: 'enquiries', type: e.outcome === 'customer' ? 'customer' : 'enquiry', at: toTime(e.at),
      title: `${outcomeName(e.outcome)}: ${e.company || 'company not recorded'}`,
      detail: [e.product, e.qty, e.city, enquirySource(e.source)].filter(Boolean).join(' · '),
      extra: e.summary || null,
      to: leadLink(e.prospect_id),
      href: e.gmailUrl || null,
    });
  }
  // ── Status changes and notes ────────────────────────────────────────────────
  // A new enquiry is filed as "Interested" by the enquiries agent; that change is already
  // the "New enquiry" line above, so it is not listed twice.
  const sc = dayData?.status_changes;
  if (sc) {
    const rows = (sc.items || []).filter((r) => !(shownIds.has(r.prospect_id) && NEW_ENQUIRY_NOTE.test(r.note || '')));
    items.push(...statusItems(rows));
    if (sc.capped) notes.push(`Only the newest ${sc.items.length} of ${sc.total} lead changes are listed.`);
  }

  const skipped = macEnq.filter((e) => e.outcome === 'skipped');
  if (skipped.length) {
    const last = skipped.map((e) => toTime(e.at)).filter(Boolean).sort((a, b) => b - a)[0] || null;
    items.push({
      key: 'e-skipped', kind: 'enquiries', type: 'skipped', at: last,
      title: `${plural(skipped.length, 'email', 'emails')} checked and set aside`,
      detail: 'The enquiries agent looked at them and found no new enquiry (repeats, payment advices, newsletters, follow-ups).',
      rows: skipped.map((e, i) => ({ key: `${i}-${e.at}`, title: e.company || 'Sender not recorded', sub: e.summary || '' })),
    });
  }

  // ── Leads added to other lists (counts) ─────────────────────────────────────
  for (const s of newLeads?.by_segment || []) {
    if (s.segment === 'inbound-enquiries') continue;
    items.push({
      key: `nl-${s.segment}`, kind: 'leads', type: 'added', at: toTime(s.last_at),
      title: `${plural(s.n, 'lead', 'leads')} added to "${segmentName(s.segment)}"`,
      detail: 'Added to the app, for example from an agent loading a list.',
      to: `/leads?list=${encodeURIComponent(s.segment)}`,
    });
  }

  // ── Replies (found by the replies agents on the Mac) ────────────────────────
  const rep = snapData(snaps.replies);
  for (const [i, r] of (rep?.entries || []).filter((x) => onDate(x.at)).entries()) {
    usedMac.add('replies');
    items.push({
      key: `r-${r.at}-${i}`, kind: 'replies', type: 'email-reply', at: toTime(r.at),
      title: `Email reply: ${r.company || 'company not recorded'}`,
      detail: [replyClassName(r.class), r.summary].filter(Boolean).join(' · '),
      badge: r.has_draft ? 'Draft answer in Gmail' : null,
      to: leadLink(r.prospect_id),
    });
  }
  const war = snapData(snaps.wa_replies);
  for (const [i, r] of (war?.entries || []).filter((x) => onDate(x.at)).entries()) {
    usedMac.add('wa_replies');
    items.push({
      key: `w-${r.at}-${i}`, kind: 'replies', type: 'wa-reply', at: toTime(r.at),
      title: `WhatsApp ${r.kind === 'customer' ? 'from a customer' : 'reply'}: ${r.company || 'name not recorded'}`,
      detail: [waClassName(r.class), r.gist].filter(Boolean).join(' · '),
      to: leadLink(r.prospect_id),
    });
  }

  // ── Agent runs (each agent's latest run only) ───────────────────────────────
  const agents = snapData(snaps.agents);
  for (const a of agents?.agents || []) {
    const runAt = [a.last_run_at, a.last_session_started_at].map(toTime).filter(Boolean).sort((x, y) => y - x)[0];
    if (!runAt || istDay(runAt) !== date) continue;
    usedMac.add('agents');
    const until = toTime(a.last_session_activity_at);
    items.push({
      key: `a-${a.id}`, kind: 'agents', type: 'agent', at: runAt,
      title: `${agentShortName(a)} agent ran`,
      detail: a.what || '',
      untilAt: until && istDay(until) === date && until - runAt > 5 * 60000 ? until : null,
      to: '/agents',
    });
  }

  items.sort((x, y) => {
    if (!x.at && !y.at) return 0;
    if (!x.at) return 1;
    if (!y.at) return -1;
    return y.at - x.at;
  });
  const counts = { all: items.length };
  for (const k of KINDS) if (k.id !== 'all') counts[k.id] = items.filter((i) => i.kind === k.id).length;
  return { items, counts, notes, usedMac: [...usedMac] };
}
