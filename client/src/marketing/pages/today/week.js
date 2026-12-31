// "This week": six figures, each with what it means and where it leads.
// A figure that cannot be worked out shows "not available yet" (value null), never a made-up 0.
import { fmtDate } from '../../ui';
import { snapData } from './needs';
import { toTime } from './time';
import { STALL_STAR } from './words';
import { NEW_ENQUIRY_NOTE } from './timelineData';

const sumObj = (o) => Object.values(o || {}).reduce((s, v) => s + (Number(v) || 0), 0);

/** → [{ key, value, label, meaning, to, cta, info, mac }] */
export function buildWeek({ overview, snaps, today, now }) {
  const out = [];
  const gmail = snapData(snaps.gmail);
  const wa = snapData(snaps.wa_replies);
  const seo = snapData(snaps.seo);
  const touches = overview?.touches;

  // 1. Messages sent to leads: stall ★ from the campaign file (when the Mac sent today's
  //    figures), every other list from the app's records.
  {
    let value = null;
    let meaning = 'emails, WhatsApps and calls to leads in the last 7 days';
    let info = 'Counted from the app\'s records of each message.';
    let mac = false;
    const rows = touches?.by_segment_channel || [];
    const appOther = rows.filter((r) => r.segment !== STALL_STAR).reduce((s, r) => s + (r.last7 || 0), 0);
    const appStall = rows.filter((r) => r.segment === STALL_STAR).reduce((s, r) => s + (r.last7 || 0), 0);
    const k7 = gmail?.last_7_days?.to === today ? gmail.last_7_days.kk_star : null;
    if (touches && k7) {
      value = appOther + sumObj(k7.emails_sent) + sumObj(k7.wa_sent);
      meaning = 'emails and WhatsApps to leads in the last 7 days';
      info = 'Stall ★ messages are counted from the campaign file on your Mac (the agents send them). Other lists are counted from the app\'s records.';
      mac = true;
    } else if (touches) {
      value = appOther + appStall;
    }
    out.push({ key: 'messages', value, label: 'Messages sent to leads', meaning, to: '/campaigns', cta: 'See Campaigns', info, mac });
  }

  // 2. New enquiries (database)
  out.push({
    key: 'enquiries',
    value: overview?.enquiries ? overview.enquiries.last7 : null,
    label: 'New enquiries',
    meaning: 'added to the Enquiries list in the last 7 days',
    to: '/leads?list=inbound-enquiries',
    cta: 'See the enquiries',
    info: 'People who contacted PHE by website, WhatsApp, ExportersIndia, IndiaMART or email, added by the enquiries agent.',
  });

  // 3. Replies from leads (Mac: email replies + WhatsApp replies from prospects)
  {
    const emails = Array.isArray(gmail?.last_7_days?.replies) ? gmail.last_7_days.replies.length : null;
    const was = Array.isArray(wa?.entries)
      ? wa.entries.filter((e) => e.kind === 'prospect' && toTime(e.at) && now - toTime(e.at).getTime() <= 7 * 864e5).length
      : null;
    const value = emails === null && was === null ? null : (emails || 0) + (was || 0);
    const bits = [];
    if (emails !== null) bits.push(`${emails} by email`);
    if (was !== null) bits.push(`${was} on WhatsApp`);
    out.push({
      key: 'replies', value, label: 'Replies from leads',
      meaning: bits.length ? `${bits.join(', ')}, last 7 days` : 'last 7 days',
      to: '/leads?status=replied',
      cta: 'See the replies',
      info: 'Email replies sorted by the replies agent and WhatsApp replies from leads found by the WhatsApp replies agent. Customers\' everyday WhatsApps are not counted.',
      mac: true,
    });
  }

  // 4. Leads that moved forward (database status changes). New enquiries are filed as
  //    "Interested" by the enquiries agent; they are the tile before, so they are left out here
  //    whenever the full week's list is at hand.
  {
    const sc = overview?.status_changes;
    const FORWARD = ['replied', 'interested', 'quoted', 'won'];
    let by = null;
    let leftOut = false;
    if (sc && !sc.capped && Array.isArray(sc.items)) {
      by = {};
      for (const r of sc.items) {
        if (r.is_note || !FORWARD.includes(r.to_status)) continue;
        if (NEW_ENQUIRY_NOTE.test(r.note || '')) { leftOut = true; continue; }
        by[r.to_status] = (by[r.to_status] || 0) + 1;
      }
    } else if (sc?.last7_by_status) by = sc.last7_by_status;
    const value = by ? FORWARD.reduce((s, k) => s + (by[k] || 0), 0) : null;
    out.push({
      key: 'forward', value, label: 'Leads moved forward',
      meaning: by ? `${by.replied || 0} replied, ${by.interested || 0} interested, ${by.quoted || 0} quoted, ${by.won || 0} won (7 days)` : 'replied, interested, quoted or won (7 days)',
      to: '/leads?status=interested',
      cta: 'See interested leads',
      info: `Each time a lead's status changed to Replied, Interested, Quoted or Won in the last 7 days, by you or an agent.${leftOut ? ' New enquiries, which the enquiries agent files as Interested, are counted under New enquiries instead.' : ''}`,
    });
  }

  // 5. Google clicks (weekly SEO report)
  {
    const trend = Array.isArray(seo?.trend) ? seo.trend : [];
    const last = [...trend].reverse().find((p) => p.gsc_7);
    out.push({
      key: 'google', value: last ? last.gsc_7.clicks : null, label: 'Google clicks',
      meaning: last ? `people who clicked phe.co.in in Google, 7 days to ${fmtDate(last.date, { year: false })}` : 'from the weekly SEO report',
      to: '/website',
      cta: 'See Website & SEO',
      info: 'From Google Search Console, read by the SEO report agent every Monday. Google\'s figures arrive 2 to 3 days late, so the newest days are not in yet.',
      mac: true,
    });
  }

  // 6. LinkedIn invites sent (database)
  {
    const li = overview?.linkedin;
    out.push({
      key: 'linkedin', value: li ? li.sent_7d : null, label: 'LinkedIn invites sent',
      meaning: li ? `marked sent in the last 7 days (limit ${li.weekly_cap} a week)` : 'last 7 days',
      to: '/social',
      cta: 'See LinkedIn',
      info: 'Invites you sent on LinkedIn and marked as sent on the Social & LinkedIn page. The weekly limit keeps your account safe.',
    });
  }
  return out;
}
