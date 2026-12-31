// "Coming up": key dates (stall ★ touch windows, quiet days, the Israel trip, tender closing
// dates, the next social posts) and the next run of every timer agent.
import { fmtNum } from '../../ui';
import { socialStatusName } from '../../labels';
import { TENDER_DONE, snapData, tenderStatusName } from './needs';
import { daysBetween, fmtRange } from './time';
import { GMAIL, ISRAEL_TRIP, touchName } from './words';

/**
 * → { dates: [{ key, from, to, title, detail (text, or a list of lines), tone, now, waits, link, more, kind }], usedMac: string[] }
 * tone: navy | amber (waits for something) | slate. now: true when the date range includes today.
 */
export function buildDates({ overview, snaps, today }) {
  const dates = [];
  const usedMac = new Set();
  const kk = snapData(snaps.kk_star);

  // Stall ★ touch windows
  if (kk && Array.isArray(kk.touches)) {
    usedMac.add('kk_star');
    for (const t of kk.touches) {
      const pd = t.planned_dates;
      if (!pd || !pd.from || (pd.to || pd.from) < today) continue;
      const bits = [];
      if (t.email) {
        let e = `Email: ${fmtNum(t.email.sent, { fallback: '0' })} of ${fmtNum(t.email.planned, { fallback: '0' })} sent`;
        if (t.email.scheduled) e += `, ${fmtNum(t.email.scheduled)} scheduled in Gmail`;
        if (t.email.waiting_in_drafts) e += `, ${fmtNum(t.email.waiting_in_drafts)} in Drafts for you`;
        bits.push(e);
      }
      if (t.wa) bits.push(`WhatsApp: ${fmtNum(t.wa.sent, { fallback: '0' })} of ${fmtNum(t.wa.planned, { fallback: '0' })} sent`);
      const caps = (pd.days || []).filter((d) => d.max).map((d) => d.max);
      dates.push({
        key: `kk-${t.touch}`, kind: 'campaign', from: pd.from, to: pd.to || pd.from,
        title: `Stall ★ ${t.label || touchName(t.touch)}`,
        detail: [t.who ? `Who: ${t.who}` : null, ...bits, caps.length ? `At most ${Math.max(...caps)} drafts a day` : null].filter(Boolean),
        waits: t.waits_for || null,
        tone: t.waits_for ? 'amber' : 'navy',
        link: { label: 'Open Campaigns', to: '/campaigns' },
        more: t.email?.scheduled ? { label: 'See scheduled emails in Gmail', href: GMAIL.scheduled } : null,
      });
    }
    const quiet = (kk.quiet_days || []).filter((d) => d >= today).sort();
    if (quiet.length) {
      dates.push({
        key: 'kk-quiet', kind: 'campaign', from: quiet[0], to: quiet[0],
        title: 'Quiet days: no campaign messages',
        detail: `${quiet.map((d) => fmtRange(d, d, today)).join(', ')}${kk.no_sundays ? ', and never on a Sunday' : ''}.`,
        tone: 'slate',
      });
    }
  }

  // The Israel trip
  if (today <= ISRAEL_TRIP.to) {
    dates.push({
      key: 'israel', kind: 'trip', from: ISRAEL_TRIP.from, to: ISRAEL_TRIP.to,
      title: 'Israel trip: the team is away',
      detail: `Meetings ${ISRAEL_TRIP.meetings}. If your Mac sleeps while you are away, the timer agents do not run and the figures here stop updating.`,
      tone: 'navy',
    });
  }

  // Tenders still open
  const tenders = snapData(snaps.tenders);
  if (tenders && Array.isArray(tenders.entries)) {
    usedMac.add('tenders');
    for (const t of tenders.entries) {
      if (!t.end_date || t.end_date < today || TENDER_DONE.has(t.status)) continue;
      dates.push({
        key: `tender-${t.id}`, kind: 'tender', from: t.end_date, to: t.end_date,
        title: `Tender closes: ${t.buyer || 'buyer not recorded'}`,
        detail: [t.items, t.end_time ? `closes at ${t.end_time}` : null, tenderStatusName(t.status)].filter(Boolean).join(' · '),
        tone: 'navy', link: { label: 'Open Tenders', to: '/tenders' },
      });
    }
  }

  // Next social posts: weeks in the app first, then the planned queue from the Mac
  const weeks = (overview?.social?.weeks || []).filter((w) => w.post_date && String(w.post_date).slice(0, 10) >= today);
  const seenKeys = new Set(weeks.map((w) => w.week_key));
  for (const w of weeks.slice(0, 3)) {
    const day = String(w.post_date).slice(0, 10);
    dates.push({
      key: `social-${w.week_key}`, kind: 'social', from: day, to: day,
      title: `Social post: ${w.topic || w.week_key}`,
      detail: socialStatusName(w.status),
      tone: w.status === 'draft' ? 'amber' : 'navy', waits: w.status === 'draft' ? 'Your OK on the Social page.' : null,
      link: { label: 'Open Social', to: '/social' },
    });
  }
  const social = snapData(snaps.social);
  if (social && Array.isArray(social.queue) && weeks.length < 3) {
    usedMac.add('social');
    for (const q of social.queue.filter((x) => x.date && x.date >= today && !seenKeys.has(x.key)).slice(0, 3 - weeks.length)) {
      dates.push({
        key: `queue-${q.key}`, kind: 'social', from: q.date, to: q.date,
        title: `Planned post: ${q.topic}`,
        detail: [q.series_name ? `Series: ${q.series_name}` : null, q.status === 'not built yet' ? 'Not made yet' : q.status].filter(Boolean).join(' · '),
        tone: 'slate', link: { label: 'Open Social', to: '/social' },
      });
    }
  }

  dates.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  for (const d of dates) {
    d.now = d.from <= today && today <= d.to;
    d.inDays = daysBetween(today, d.from);
  }
  return { dates, usedMac: [...usedMac] };
}
