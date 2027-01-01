// "Needs you today": one ranked list built from the database overview (/api/marketing/overview)
// and the Mac snapshots (MARKETING_SNAPSHOTS.md). A line with nothing to do is left out.
// Nothing here sends anything: every "Open" goes to Gmail or to a dashboard page, and the
// "Ask Claude" buttons (requests/actionsUi.js) only leave a note for the helper on her Mac.
// Rows Claude can act on carry a `target` (requests/actionsUi.js → targets); lines she ticks
// "Done" carry `fpKeys`, one stable key per name, so a new name brings the line back.
import { fmtDate } from '../../ui';
import { segmentShort } from '../../labels';
import { dayInline, daysBetween, istDay, onDay, toTime } from './time';
import { GMAIL, WA_TO_ANSWER, replyClassName, touchName, waClassName, enquirySource } from './words';
import { targets } from '../../requests/actionsUi';
import {
  monthCounts, monthFacts, monthKeyOf, monthName, monthRows, normProposals, waitingProposals,
} from '../campaigns/approval/data';

export const URGENCY = {
  now: { name: 'Do first', tone: 'solidRed', order: 0 },
  today: { name: 'Today', tone: 'red', order: 1 },
  week: { name: 'This week', tone: 'amber', order: 2 },
  later: { name: 'When you have time', tone: 'slate', order: 3 },
};

// Tender register statuses (phe-claude-code/scripts/tenders/register.py) before a bid / no-bid decision.
const TENDER_UNDECIDED = new Set(['new', 'maybe', 'asked', 'docs_received', 'reported', '', null, undefined]);
export const TENDER_DONE = new Set(['skipped', 'no_bid', 'submitted', 'won', 'lost', 'missed', 'closed']);
const TENDER_STATUS = {
  new: 'Not decided yet', maybe: 'Waiting for your yes', asked: 'Details asked from the consultant',
  docs_received: 'Documents received', reported: 'Bid report ready for you', bid_approved: 'You approved the bid',
  bid_prepared: 'Bid pack made', confirmed: 'Confirmed to the consultant', submitted: 'Submitted',
};
export const tenderStatusName = (s) => TENDER_STATUS[s] || (s ? String(s).replace(/_/g, ' ') : 'Not decided yet');

/** Snapshot data, or null when the key is missing or the Mac could not read its file. */
export const snapData = (snap) => (snap && snap.data && !snap.data.error ? snap.data : null);

const n1 = (n, one, many) => (n === 1 ? one : many);
const within = (at, now, hours) => { const d = toTime(at); return !!d && now - d.getTime() <= hours * 3600000 && d.getTime() <= now + 3600000; };
const sum = (vals) => vals.reduce((s, v) => s + (Number(v) || 0), 0);

/**
 * buildNeeds({ overview, snaps, today, now, campaignMonths, monthsError })
 *   campaignMonths: the answer of GET /api/marketing/campaign-months (undefined while loading), monthsError: its error
 * → { lines, unavailable, alerts, macKeys }
 *   lines: [{ key, rank, urgency, count, title, why, hint?, open: { label, to | href }, more?: [{ label, to | href }],
 *             rows?: [{ key, title, sub, to?, href?, hrefLabel?, phone?, target?, context? }], rowsNote?, info,
 *             source: 'app' | 'mac', fpKeys?: [string] }]
 *   unavailable: names of checks that could not run (data not available yet)
 *   alerts: [{ key, tone, title, text }] for things that are stopped right now
 *   macKeys: snapshot keys the lines used (for the "Updated" line)
 */
export function buildNeeds({ overview, snaps, today, now, campaignMonths, monthsError }) {
  const lines = [];
  const unavailable = [];
  const alerts = [];
  const macKeys = new Set();
  const add = (line) => { if (line.count > 0) lines.push(line); };

  const kk = snapData(snaps.kk_star);
  const tenders = snapData(snaps.tenders);
  const enquiries = snapData(snaps.enquiries);
  const replies = snapData(snaps.replies);
  const gmail = snapData(snaps.gmail);
  const wa = snapData(snaps.wa_replies);
  const blog = snapData(snaps.blog);

  // 1. Tenders closing within 5 days with no decision ─────────────────────────
  if (tenders && Array.isArray(tenders.entries)) {
    macKeys.add('tenders');
    const soon = tenders.entries
      .filter((t) => t.end_date && TENDER_UNDECIDED.has(t.status))
      .map((t) => ({ ...t, left: daysBetween(today, t.end_date) }))
      .filter((t) => t.left >= 0 && t.left <= 5)
      .sort((a, b) => a.left - b.left);
    const first = soon[0];
    add({
      key: 'tenders', rank: 1, source: 'mac',
      urgency: first && first.left <= 2 ? 'now' : 'today',
      count: soon.length,
      short: `${soon.length} ${n1(soon.length, 'tender', 'tenders')} closing soon`,
      title: n1(soon.length, 'tender closes within 5 days with no decision yet', 'tenders close within 5 days with no decision yet'),
      why: first ? `Say Go for it or No bid before it closes, or the chance is lost. The first one closes ${onDay(first.end_date, today)}.` : '',
      open: { label: 'Open Tenders', to: '/tenders' },
      rows: soon.map((t) => ({
        key: t.id,
        title: t.buyer || 'Buyer not recorded',
        sub: [t.items, `Closes ${onDay(t.end_date, today)}${t.end_time ? ` at ${t.end_time}` : ''}`, tenderStatusName(t.status)].filter(Boolean).join(' · '),
        to: `/tenders?id=${encodeURIComponent(t.id)}`,
        target: targets.tender(t),
        context: `Tender ${t.id} · closes ${onDay(t.end_date, today)}`,
      })),
      info: 'Tender alerts the tender agent saved. "No decision yet" means nobody has said bid or no bid. Your Go for it or No bid is saved in the tender register; the tender agent still asks you before anything goes to the consultant.',
    });
  } else unavailable.push('tenders');

  // 2–3. Stall ★ campaign: drafts to send, people to call, bounces ────────────
  if (kk) {
    macKeys.add('kk_star');
    const touches = Array.isArray(kk.touches) ? kk.touches : [];
    const inDrafts = sum(touches.map((t) => t.email?.waiting_in_drafts));
    const waiting = (kk.waiting_for_email_send || []);
    const blocked = waiting.filter((w) => /draft/i.test(w.email || ''));
    const notForHer = waiting.length - blocked.length;
    const count = Math.max(inDrafts, blocked.length);
    add({
      key: 'kk-drafts', rank: 2, source: 'mac', urgency: 'now', count,
      short: `${count} stall ★ ${n1(count, 'email', 'emails')} to send`,
      title: n1(count, 'stall ★ email is waiting for you to press Send', 'stall ★ emails are waiting for you to press Send'),
      why: blocked.length
        ? `They are in Gmail Drafts. ${blocked.length === count ? (count === 1 ? 'It holds' : 'Each one holds') : `${blocked.length} of them hold`} back that person's WhatsApp until the email has gone.`
        : 'They are in Gmail Drafts. The campaign moves on once they are sent.',
      open: { label: 'Open Gmail Drafts', href: GMAIL.drafts },
      rows: blocked.map((w, i) => ({
        key: `${w.row}-${w.touch}-${i}`, title: w.company || `Row ${w.row}`,
        sub: `${touchName(w.touch)} email is ${w.email}; their WhatsApp waits for it`,
      })),
      rowsNote: notForHer > 0 ? `${notForHer} more ${n1(notForHer, 'is', 'are')} scheduled or not drafted yet. Nothing for you to do there.` : '',
      info: 'The stall ★ campaign is sent by the agents. A draft waits in Gmail until you press Send; the WhatsApp to that person follows once the email has gone.',
    });

    const calls = Array.isArray(kk.calls) ? [...kk.calls].sort((a, b) => String(a.due).localeCompare(String(b.due))) : [];
    const dueNow = calls.filter((c) => c.due && c.due <= today).length;
    const late = calls.filter((c) => c.due_by && c.due_by < today).length;
    const later = calls.length - dueNow;
    let callWhy = 'Call each one 1 to 2 days after their message, while it is fresh.';
    if (dueNow && later) callWhy = `${dueNow} ${n1(dueNow, 'is', 'are')} due today and ${later} from tomorrow. Call 1 to 2 days after their message.`;
    else if (dueNow) callWhy = `All due today. Call 1 to 2 days after their message, while it is fresh.`;
    else if (later) callWhy = 'The first calls are due tomorrow. Call 1 to 2 days after their message.';
    if (late) callWhy += ` ${late} ${n1(late, 'is', 'are')} past the 2-day window.`;
    add({
      key: 'kk-calls', rank: 3, source: 'mac', urgency: dueNow ? 'today' : 'week', count: calls.length,
      short: `${calls.length} stall ★ ${n1(calls.length, 'call', 'calls')} to make`,
      title: n1(calls.length, 'stall ★ visitor to call', 'stall ★ visitors to call'),
      why: callWhy,
      open: { label: 'Open Campaigns', to: '/campaigns' },
      rows: calls.map((c, i) => ({
        key: `${c.row}-${c.touch}-${i}`,
        title: [c.company, c.person].filter(Boolean).join(' · ') || `Row ${c.row}`,
        sub: [`Tier ${c.tier}`, `after ${touchName(c.touch)}`, `call ${c.due === c.due_by ? dayInline(c.due, today) : `${dayInline(c.due, today)} or ${dayInline(c.due_by, today)}`}`].filter(Boolean).join(' · '),
        phone: c.phone || null,
        badge: c.due_by && c.due_by < today ? 'Late' : c.due && c.due <= today ? 'Today' : null,
        target: targets.kkCall(c),
        context: `Tier ${c.tier} · after ${touchName(c.touch)}`,
      })),
      info: 'Tier A visitors are called after touch 1, Tier B after touch 4. The list shows everyone messaged in the last 2 days who has not stopped.',
    });

    const bounced = (kk.stops || []).filter((s) => /bounce/i.test(s.reason || ''));
    add({
      key: 'kk-bounced', rank: 7, source: 'mac', urgency: 'week', count: bounced.length,
      short: `${bounced.length} bounced ${n1(bounced.length, 'email', 'emails')} to fix`,
      title: n1(bounced.length, 'stall ★ email bounced', 'stall ★ emails bounced'),
      why: 'The address did not work, so the campaign stopped for them. Claude can look for a correct email on their own website, or you can give a new one.',
      open: { label: 'Open Campaigns', to: '/campaigns' },
      rows: bounced.map((s, i) => ({
        key: `${s.row}-${i}`, title: s.company || `Row ${s.row}`, sub: `Bounced ${s.at ? fmtDate(istDay(s.at) || s.at, { year: false }) : ''}`.trim(),
        target: targets.kkRow(s), context: 'Their email bounced',
      })),
      info: 'A bounce means the email came back undelivered. Claude only looks on the company\'s own website and published listings and never guesses. A new address replaces the old one, which is kept in the notes.',
    });

    const ws = kk.wa_stop || {};
    if (ws.stopped_48h?.active) {
      alerts.push({ key: 'wa48', tone: 'attention', title: 'Stall ★ WhatsApp is stopped for 48 hours',
        text: `${ws.stopped_48h.why || 'A warning sign was seen.'} It starts again after ${fmtDate(toTime(ws.stopped_48h.until), { time: true })}.` });
    } else if (ws.switched_off) {
      alerts.push({ key: 'waoff', tone: 'warn', title: 'Stall ★ WhatsApp is switched off',
        text: `${ws.switched_off.why || ''} Since ${fmtDate(toTime(ws.switched_off.since), { time: true })}.`.trim() });
    }
  } else unavailable.push('the stall ★ campaign');

  // 4. Enquiries with a draft answer (last 3 days) ────────────────────────────
  if (enquiries && Array.isArray(enquiries.entries)) {
    macKeys.add('enquiries');
    const seen = new Set();
    const rows = [];
    for (const e of enquiries.entries) {
      if (!e.has_draft || !within(e.at, now, 72)) continue;
      const k = e.prospect_id || (e.company || '').toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({
        key: `${k}-${e.at}`, title: e.company || 'Company not recorded',
        sub: [e.product, e.qty, e.city, enquirySource(e.source)].filter(Boolean).join(' · '),
        href: e.gmailUrl || null, hrefLabel: 'Open in Gmail',
        to: !e.gmailUrl && e.prospect_id ? `/leads?id=${e.prospect_id}` : null,
      });
    }
    add({
      key: 'enquiry-drafts', rank: 4, source: 'mac', urgency: 'today', count: rows.length,
      short: `${rows.length} enquiry ${n1(rows.length, 'answer', 'answers')} to check and send`,
      title: n1(rows.length, 'enquiry has a draft answer ready', 'enquiries have a draft answer ready'),
      why: 'A buyer asked, and the enquiries agent wrote the answer. Check it and press Send in Gmail.',
      open: { label: 'Open Gmail Drafts', href: GMAIL.drafts },
      rows,
      fpKeys: rows.map((r) => r.key),
      info: 'Enquiries from the last 3 days where the agent left a draft in Gmail. The agent never sends anything itself.',
    });
  } else unavailable.push('enquiries');

  // 5. Prospect reply drafts (last 7 days) ────────────────────────────────────
  {
    let rows = null;
    if (replies && Array.isArray(replies.entries)) {
      macKeys.add('replies');
      rows = replies.entries.filter((r) => r.has_draft && within(r.at, now, 24 * 7)).map((r, i) => ({
        key: `${r.prospect_id || r.company}-${r.at}-${i}`, fp: `${r.prospect_id || r.company}-${r.at}`, title: r.company || 'Company not recorded',
        sub: [r.list ? segmentShort(r.list) : null, replyClassName(r.class), r.summary].filter(Boolean).join(' · '),
        to: r.prospect_id ? `/leads?id=${r.prospect_id}` : null,
      }));
    } else if (gmail && Array.isArray(gmail.reply_drafts_7d)) {
      macKeys.add('gmail');
      rows = gmail.reply_drafts_7d.map((r, i) => ({
        key: `${r.company}-${i}`, fp: `${r.company}-${r.at || r.summary || ''}`, title: r.company || 'Company not recorded',
        sub: [r.list ? segmentShort(r.list) : null, replyClassName(r.class), r.summary].filter(Boolean).join(' · '),
      }));
    }
    if (rows) {
      add({
        key: 'reply-drafts', rank: 5, source: 'mac', urgency: 'today', count: rows.length,
        short: `${rows.length} reply ${n1(rows.length, 'draft', 'drafts')} to check and send`,
        title: n1(rows.length, 'reply from a lead has a draft answer waiting', 'replies from leads have a draft answer waiting'),
        why: 'Leads wrote back by email, and a draft answer is waiting in Gmail. Check it and press Send.',
        open: { label: 'Open Gmail Drafts', href: GMAIL.drafts },
        more: [{ label: 'See the replies in Gmail', href: GMAIL.replies }],
        rows,
        fpKeys: rows.map((r) => r.fp),
        info: 'Replies from the last 7 days that the replies agent sorted and answered with a draft. It never sends anything itself.',
      });
    } else unavailable.push('email replies');
  }

  // 6. WhatsApp replies to answer (last 2 days) ───────────────────────────────
  if (wa && Array.isArray(wa.entries)) {
    macKeys.add('wa_replies');
    const rows = wa.entries.filter((e) => WA_TO_ANSWER.includes(e.class) && within(e.at, now, 48)).map((e, i) => ({
      key: `${e.prospect_id || e.customer_id || i}-${e.at}`, fp: `${e.prospect_id || e.customer_id || e.company}-${e.at}`, title: e.company || 'Name not recorded',
      sub: [waClassName(e.class), e.gist].filter(Boolean).join(' · '),
      to: e.prospect_id ? `/leads?id=${e.prospect_id}` : null,
    }));
    add({
      key: 'wa-replies', rank: 6, source: 'mac', urgency: 'today', count: rows.length,
      short: `${rows.length} WhatsApp ${n1(rows.length, 'reply', 'replies')} to look at`,
      title: n1(rows.length, 'WhatsApp reply to look at', 'WhatsApp replies to look at'),
      why: 'Leads showed interest or asked something on WhatsApp in the last 2 days. Answer them in WhatsApp yourself; some may already have your answer.',
      open: { label: 'Open Leads', to: '/leads' },
      rows,
      fpKeys: rows.map((r) => r.fp),
      info: 'Found by the WhatsApp replies agent, which only reads a private copy of your chats and never opens or sends WhatsApp. Counted: replies sorted as "interested", "asked a question" or "stall ★ visitor replied".',
    });
  } else unavailable.push('WhatsApp replies');

  // 8. Social weeks waiting for her OK (database) ─────────────────────────────
  const social = overview?.social;
  if (social) {
    const weeks = (social.weeks || []).filter((w) => w.waiting_for === 'owner' && !w.is_past)
      .sort((a, b) => String(a.post_date).localeCompare(String(b.post_date)));
    const first = weeks[0];
    add({
      key: 'social', rank: 8, source: 'app',
      urgency: first && daysBetween(today, String(first.post_date).slice(0, 10)) <= 2 ? 'today' : 'week',
      count: weeks.length,
      short: `${weeks.length} social ${n1(weeks.length, 'week', 'weeks')} to approve`,
      title: n1(weeks.length, 'social week is waiting for your OK', 'social weeks are waiting for your OK'),
      why: first ? `Nothing posts until you approve it. The first one posts ${onDay(String(first.post_date).slice(0, 10), today)}.` : '',
      open: { label: 'Open Social', to: '/social' },
      rows: weeks.map((w) => ({ key: w.week_key, title: w.topic || w.week_key, sub: `Posts ${onDay(String(w.post_date).slice(0, 10), today)}`, to: '/social' })),
      info: 'The social agent writes each week\'s posts with your real heater photos. Nothing is scheduled until you approve the week. Instagram is paused.',
    });
  } else unavailable.push('social posts');

  // 9. LinkedIn thank-yous and invites (database) ─────────────────────────────
  const li = overview?.linkedin;
  if (li) {
    const thanks = li.thank_yous_due || 0;
    const invites = li.invites_due_today || 0;
    const parts = [];
    if (thanks) parts.push(`${thanks} ${n1(thanks, 'person', 'people')} accepted your invite and ${n1(thanks, 'waits', 'wait')} for a thank-you note.`);
    if (invites) parts.push(`${invites} ${n1(invites, 'invite is', 'invites are')} ready for today (at most ${li.daily_limit} a day and ${li.weekly_cap} a week).`);
    let title = 'LinkedIn thank-yous and invites due';
    if (thanks && !invites) title = n1(thanks, 'LinkedIn thank-you due', 'LinkedIn thank-yous due');
    if (!thanks && invites) title = n1(invites, 'LinkedIn invite ready for today', 'LinkedIn invites ready for today');
    add({
      key: 'linkedin', rank: 9, source: 'app', urgency: 'week', count: thanks + invites, title,
      short: `${thanks + invites} LinkedIn ${title.replace(/^LinkedIn /, '').replace(/ (due|ready for today)$/, '')}`,
      why: parts.join(' '),
      open: { label: 'Open Social & LinkedIn', to: '/social' },
      // No names here: the tick covers today's numbers, so tomorrow's invites show again.
      fpKeys: [`${today}|thanks:${thanks}|invites:${invites}`],
      info: 'You send these yourself on LinkedIn; the LinkedIn agent only finds people and writes the notes. The limits keep your account safe.',
    });
  } else unavailable.push('LinkedIn');

  // 10. Blog topics waiting for her OK ────────────────────────────────────────
  if (blog && Array.isArray(blog.proposed)) {
    macKeys.add('blog');
    add({
      key: 'blog', rank: 10, source: 'mac', urgency: 'later', count: blog.proposed.length,
      short: `${blog.proposed.length} blog ${n1(blog.proposed.length, 'topic', 'topics')} to approve`,
      title: n1(blog.proposed.length, 'blog topic is waiting for your OK', 'blog topics are waiting for your OK'),
      why: 'Ideas from the weekly SEO report. Approve one here and the blog agent writes it; nothing goes on the website until you say yes to the finished article.',
      open: { label: 'Open Website & SEO', to: '/website?view=blog' },
      rows: blog.proposed.map((t, i) => ({
        key: `${i}-${t.topic}`, title: t.topic,
        sub: [t.target_keyword ? `Search words: "${t.target_keyword}"` : null, t.why, t.proposed_on ? `suggested ${fmtDate(t.proposed_on, { year: false })}` : null].filter(Boolean).join(' · '),
        target: targets.blog(t), context: 'Blog topic idea',
      })),
      info: 'A topic is proposed when people already search for it and PHE could rank. "Approve" puts it next in line; "Approve and write now" also starts the blog agent, which still waits for your yes before publishing.',
    });
  } else unavailable.push('blog topics');

  // 11. Campaigns drafted for her OK (snapshot 'campaign_proposals', MARKETING_CAMPAIGN_MONTHS.md) ──────────
  // "Only you", no Done tick: the line clears by itself when she approves each one or says Not now.
  const proposalsData = snapData(snaps.campaign_proposals);
  const proposals = proposalsData ? normProposals(proposalsData) : [];
  if (proposalsData) {
    macKeys.add('campaign_proposals');
    const waiting = waitingProposals(proposals);
    add({
      key: 'campaigns-ok', rank: 11, source: 'mac', urgency: 'week', count: waiting.length,
      short: `${waiting.length} ${n1(waiting.length, 'campaign', 'campaigns')} to approve`,
      title: n1(waiting.length, 'campaign is waiting for your OK', 'campaigns are waiting for your OK'),
      why: 'Drafted on 29 Dec. Approve one and Claude prepares its first month of emails, exactly as they would go, for your OK. Nothing is sent before that.',
      hint: 'This line clears by itself when you approve each one or say Not now.',
      open: { label: 'Open Campaigns', to: '/campaigns?view=ok' },
      rows: waiting.map((c) => ({
        key: c.key, title: c.short,
        sub: [c.people !== null ? `${c.people} ${n1(c.people, 'person', 'people')}` : null,
          c.window.from ? `from ${fmtDate(c.window.from, { year: false })}` : null].filter(Boolean).join(' · '),
        to: `/campaigns?view=ok&campaign=${encodeURIComponent(c.key)}`,
      })),
      info: 'Each campaign card shows who it is for, the goal, the dates and the drafted emails. Approving it only starts Claude on its emails: you approve those emails too, before anything is scheduled.',
    });
  } else unavailable.push('campaigns waiting for your OK');

  // 12. A month of campaign emails waiting for her OK (database, GET /api/marketing/campaign-months) ─────────
  // "Only you", no Done tick: it clears by itself when she approves the emails.
  if (campaignMonths !== undefined) {
    const shortOf = (m) => proposals.find((c) => c.key === String(m.campaign || ''))?.short || null;
    const phrase = (m) => {
      if (m.title) return String(m.title);
      const name = shortOf(m) || String(m.campaign || 'Campaign');
      return `${name} ${monthName(m.month, today)} emails`;
    };
    const waiting = monthRows(campaignMonths).map((m) => ({ m, f: monthFacts(m), c: monthCounts(m) }))
      .filter((x) => x.f.needsYou)
      .sort((a, b) => String(a.c.from || a.m.month || '').localeCompare(String(b.c.from || b.m.month || '')));
    const soonest = waiting.map((x) => x.c.from).filter(Boolean).sort()[0] || null;
    const one = waiting.length === 1 ? waiting[0] : null;
    const emails = waiting.reduce((s, x) => s + (x.f.state === 'changed' ? (x.f.changed || 0) : (x.c.emails || 0)), 0);
    const count = one ? (one.f.state === 'changed' ? one.f.changed : one.c.emails) || 1 : waiting.length;
    let title = n1(waiting.length, 'month of campaign emails is waiting for your OK', 'months of campaign emails are waiting for your OK');
    if (one) {
      title = one.f.state === 'changed'
        ? `${phrase(one.m)}: ${n1(one.f.changed, 'email', 'emails')} changed since your OK`
        : `${phrase(one.m)} waiting for your OK`;
    }
    add({
      key: 'campaign-months', rank: 12, source: 'app',
      urgency: soonest && daysBetween(today, soonest) <= 2 ? 'today' : 'week',
      count: waiting.length ? count : 0,
      short: one ? `${phrase(one.m)} to approve` : `${waiting.length} months of emails to approve`,
      title,
      why: `${emails ? `${emails} ${n1(emails, 'email', 'emails')}, exactly as they would go. ` : ''}Nothing is scheduled until you approve${soonest ? `; the first goes ${onDay(soonest, today)}` : ''}.`,
      hint: 'This line clears by itself when you approve the emails.',
      open: { label: 'Open the emails', to: `/campaigns?view=ok&month=${encodeURIComponent(monthKeyOf((one || waiting[0] || {}).m))}` },
      rows: one ? undefined : waiting.map((x) => ({
        key: monthKeyOf(x.m), title: phrase(x.m),
        sub: [x.f.state === 'changed' ? `${x.f.changed} changed since your OK` : x.c.emails !== null ? `${x.c.emails} ${n1(x.c.emails, 'email', 'emails')}` : null,
          x.c.from ? `first ${onDay(x.c.from, today)}` : null].filter(Boolean).join(' · '),
        to: `/campaigns?view=ok&month=${encodeURIComponent(monthKeyOf(x.m))}`,
      })),
      info: 'After you approve a campaign, Claude prepares each month of its emails for every person, with the photo and the send time. The Gmail agent schedules only what you approved; a changed email comes back here.',
    });
  } else if (monthsError && monthsError.response?.status !== 404) unavailable.push('campaign emails waiting for your OK');

  lines.sort((a, b) => (URGENCY[a.urgency].order - URGENCY[b.urgency].order) || (a.rank - b.rank));
  return { lines, unavailable, alerts, macKeys: [...macKeys] };
}
