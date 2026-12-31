// "Sent each day": how many stall ★ emails and WhatsApps went out each day (India time), and what
// goes next and when. Worked out from each person's own record in 'kk_star_messages'. READ ONLY.
import { useMemo } from 'react';
import { AlertTriangle, CalendarClock, Clock, Mail, MessageCircle } from 'lucide-react';
import { Callout, Card, Freshness, cx, fmtDate, fmtNum, plural } from '../../ui';
import { More } from './bits';
import { fmtDay, relDay, touchTitle } from './util';
import { countByDay } from './msgHelpers';

/** "Touch 1: 14 emails and 2 WhatsApps · Touch 3: 20 emails" */
const splitWords = (byTouch) => Object.entries(byTouch || {})
  .filter(([, v]) => v.email || v.wa)
  .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
  .map(([k, v]) => `${touchTitle(k)}: ${[v.email ? plural(v.email, 'email') : '', v.wa ? plural(v.wa, 'WhatsApp') : ''].filter(Boolean).join(' and ')}`)
  .join(' · ');

const touchesOf = (byTouch, ch) => Object.entries(byTouch || {})
  .filter(([, v]) => v[ch])
  .map(([k]) => touchTitle(k).toLowerCase())
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600" aria-label="What the colours mean">
      <li className="inline-flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm bg-navy" aria-hidden="true" />Email</li>
      <li className="inline-flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm bg-emerald-600" aria-hidden="true" />WhatsApp</li>
    </ul>
  );
}

/** The days that went out, oldest first, with a bar each. */
function SentBars({ data, counts }) {
  const days = useMemo(() => {
    const keys = new Set([...Object.keys(data.sent_by_day || {}), ...Object.keys(counts.sent)]);
    return [...keys].sort().map((day) => {
      const official = data.sent_by_day?.[day];
      const mine = counts.sent[day];
      const email = official ? official.email || 0 : mine?.email || 0;
      const wa = official ? official.wa || 0 : mine?.wa || 0;
      // The per-touch split is shown only when it adds up to the day's own count.
      const split = mine && mine.email === email && mine.wa === wa ? mine.byTouch : null;
      return { day, email, wa, total: email + wa, split };
    }).filter((d) => d.total > 0);
  }, [data, counts]);
  const max = Math.max(1, ...days.map((d) => d.total));
  const totals = days.reduce((a, d) => ({ email: a.email + d.email, wa: a.wa + d.wa }), { email: 0, wa: 0 });

  if (!days.length) return <p className="text-[15px] text-slate-500">Nothing has gone out yet.</p>;
  return (
    <div className="space-y-4">
      <p className="text-[15px] text-slate-700">
        <span className="font-semibold text-slate-900">{plural(totals.email, 'email')}</span> and{' '}
        <span className="font-semibold text-slate-900">{plural(totals.wa, 'WhatsApp')}</span> have gone out so far,
        over {plural(days.length, 'day')}.
      </p>
      <ul className="space-y-3">
        {days.map((d) => (
          <li key={d.day}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[15px]">
              <span className="font-semibold text-slate-900">{fmtDay(d.day)}</span>
              <span className="tabular text-slate-600">
                {plural(d.email, 'email')} · {plural(d.wa, 'WhatsApp')}
              </span>
            </div>
            <div className="mt-1 flex h-4 overflow-hidden rounded-full bg-slate-100" role="img"
              aria-label={`${fmtDay(d.day)}: ${plural(d.email, 'email')} and ${plural(d.wa, 'WhatsApp')}`}
              style={{ width: `${Math.max(6, (d.total / max) * 100)}%` }}>
              {d.email > 0 && <span className="h-full bg-navy" style={{ width: `${(d.email / d.total) * 100}%` }} />}
              {d.wa > 0 && <span className="h-full bg-emerald-600" style={{ width: `${(d.wa / d.total) * 100}%` }} />}
            </div>
            {d.split && (
              <p className="mt-0.5 text-sm text-slate-500">
                {splitWords(d.split)}
              </p>
            )}
          </li>
        ))}
      </ul>
      <Legend />
    </div>
  );
}

/** What goes out on each coming day. */
function NextDays({ counts, today }) {
  const days = useMemo(() => {
    const keys = new Set([
      ...Object.keys(counts.scheduled).filter((d) => d >= today),
      ...Object.keys(counts.planned),
    ]);
    return [...keys].sort().map((day) => ({ day, scheduled: counts.scheduled[day], planned: counts.planned[day] }));
  }, [counts, today]);
  if (!days.length) return <p className="text-[15px] text-slate-500">Nothing has a day planned yet.</p>;

  const est = counts.estimated;
  const line = (day) => {
    const out = [];
    const s = day.scheduled;
    const p = day.planned;
    if (s?.email) {
      out.push({ key: 's', icon: CalendarClock, cls: 'text-navy-500',
        text: `${plural(s.email, 'email')} scheduled in Gmail (${touchesOf(s.byTouch, 'email').join(', ')})${s.pending ? `: ${s.pending === s.email ? (s.email === 1 ? 'its' : 'their') : `${fmtNum(s.pending)} past their`} time, not seen in Sent yet` : ''}` });
    }
    if (p?.email) {
      const ts = touchesOf(p.byTouch, 'email');
      const about = Object.keys(p.byTouch).some((k) => p.byTouch[k].email && est.has(k));
      out.push({ key: 'pe', icon: Mail, cls: 'text-navy-500',
        text: `${about ? 'About ' : ''}${plural(p.email, 'email')} still to come (${ts.join(', ')})` });
    }
    if (p?.wa) {
      const ts = touchesOf(p.byTouch, 'wa');
      const about = Object.keys(p.byTouch).some((k) => p.byTouch[k].wa && est.has(k));
      out.push({ key: 'pw', icon: MessageCircle, cls: 'text-emerald-600',
        text: `${about ? 'About ' : ''}${plural(p.wa, 'WhatsApp')} still to come (${ts.join(', ')})` });
    }
    return out;
  };

  const row = (day) => (
    <li key={day.day} className="py-2.5">
      <div className="text-[15px] font-semibold text-slate-900">
        {fmtDay(day.day)}
        {day.day === today ? <span className="ml-1.5 rounded-full bg-accent px-2 text-[13px] leading-5 text-white">today</span>
          : <span className="ml-1.5 text-sm font-normal text-slate-500">{relDay(day.day, today)}</span>}
      </div>
      <ul className="mt-1 space-y-0.5">
        {line(day).map((l) => (
          <li key={l.key} className="flex items-start gap-2 text-[15px] text-slate-700">
            <l.icon size={16} aria-hidden="true" className={cx('mt-[3px] shrink-0', l.cls)} />{l.text}
          </li>
        ))}
      </ul>
    </li>
  );

  const first = days.slice(0, 6);
  const rest = days.slice(6);
  return (
    <div>
      <ul className="divide-y divide-slate-100">{first.map(row)}</ul>
      {rest.length > 0 && (
        <More summary={`Show the next ${plural(rest.length, 'day')} of the plan`}>
          <ul className="divide-y divide-slate-100">{rest.map(row)}</ul>
        </More>
      )}
      {est.size > 0 && (
        <p className="mt-2 text-sm text-slate-500">
          "About" means an estimate for {[...est].sort().map((k) => touchTitle(k).toLowerCase()).join(', ')}: worked out from the daily limits
          in the agent's order. These days move when people stop or reply.
        </p>
      )}
    </div>
  );
}

export default function SentEachDay({ data, today, updatedAt }) {
  const counts = useMemo(() => countByDay(data, today), [data, today]);
  const overdue = Object.entries(counts.overdue);
  const overdueWa = overdue.reduce((n, [, o]) => n + o.wa, 0);
  const overdueEmail = overdue.reduce((n, [, o]) => n + o.email, 0);
  const left = data.drafts_left_in_gmail_for_stopped_or_held || [];
  const drafted = Object.entries(counts.drafted).filter(([, n]) => n);
  const windows = Object.entries(counts.window);
  const noDay = Object.entries(counts.noDay);
  const wt = data.waits_for_text || {};

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <Card title="What went out each day" what="Emails and WhatsApps sent, by day (India time)." footer={<Freshness at={updatedAt} />}>
        <SentBars data={data} counts={counts} />
      </Card>

      <Card id="whats-next" className="scroll-mt-24" title="What goes next, and when"
        what="Every coming day with something to go out. Scheduled emails go by themselves; WhatsApps go only in sittings you start."
        footer={<Freshness at={updatedAt} />}>
        <div className="space-y-4">
          {(overdueWa > 0 || overdueEmail > 0) && (
            <Callout tone="attention" title={`${[overdueWa ? plural(overdueWa, 'WhatsApp') : '', overdueEmail ? plural(overdueEmail, 'email') : ''].filter(Boolean).join(' and ')} past ${overdueWa + overdueEmail === 1 ? 'its' : 'their'} day`}>
              {overdue.map(([k, o]) => (
                <span key={k} className="block">
                  {touchTitle(k)}: {[o.wa ? plural(o.wa, 'WhatsApp') : '', o.email ? plural(o.email, 'email') : ''].filter(Boolean).join(' and ')} planned
                  for a day before today (the earliest {fmtDay(o.since)}), not sent yet.
                  {Object.entries(o.waits).map(([c, n]) => ` ${fmtNum(n)} of them: ${(wt[c] || c).replace(/^W/, 'w')}.`).join('')}
                </span>
              ))}
              <span className="mt-1 block">WhatsApps go only in sittings you start, while campaign WhatsApp is on.</span>
            </Callout>
          )}
          {left.length > 0 && (
            <Callout tone="attention" title={`${plural(left.length, 'email is', 'emails are')} still in your Gmail for someone who stopped or is held`}>
              <ul className="space-y-1">
                {left.map((d) => (
                  <li key={`${d.row}-${d.touch}`}>
                    <span className="font-semibold">{d.company}</span> · {touchTitle(d.touch)} · {d.state === 'held' ? 'held' : 'stopped'}
                    {d.scheduled_for ? ` · scheduled for ${fmtDate(d.scheduled_for, { time: true, year: false })}` : ' · in your Gmail Drafts'}
                  </li>
                ))}
              </ul>
              <span className="mt-1 block">If it should not go, remove it in Gmail. This page cannot change it.</span>
            </Callout>
          )}

          <NextDays counts={counts} today={today} />

          {(drafted.length > 0 || windows.length > 0 || noDay.length > 0) && (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <h4 className="text-[15px] font-semibold text-slate-900">Not on a day yet</h4>
              <ul className="space-y-2 text-[15px] text-slate-700">
                {drafted.map(([k, n]) => (
                  <li key={`d-${k}`} className="flex items-start gap-2">
                    <AlertTriangle size={16} aria-hidden="true" className="mt-[3px] shrink-0 text-amber-600" />
                    <span>{touchTitle(k)}: {plural(n, 'email is', 'emails are')} made but not seen in Sent yet: in your Gmail Drafts for your Send, or scheduled in Gmail without a recorded time.</span>
                  </li>
                ))}
                {windows.map(([k, w]) => (
                  <li key={`w-${k}`} className="flex items-start gap-2">
                    <Clock size={16} aria-hidden="true" className="mt-[3px] shrink-0 text-slate-400" />
                    <span>
                      {touchTitle(k)}: {plural(w.count, w.ch === 'wa' ? 'WhatsApp' : 'email')} from {fmtDay(w.from)}, the start of its days.
                      {Object.entries(w.waits).map(([c, n]) => (
                        <span key={c} className="block text-sm text-slate-500">{wt[c] || c} ({fmtNum(n)})</span>
                      ))}
                    </span>
                  </li>
                ))}
                {noDay.map(([k, n]) => (
                  <li key={`n-${k}`} className="flex items-start gap-2">
                    <Clock size={16} aria-hidden="true" className="mt-[3px] shrink-0 text-slate-400" />
                    <span>{touchTitle(k)}: {plural(n.count, n.ch === 'wa' ? 'WhatsApp has' : 'email has', n.ch === 'wa' ? 'WhatsApps have' : 'emails have')} no day yet{n.why ? `: ${n.why.charAt(0).toLowerCase()}${n.why.slice(1)}` : ''}.</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
