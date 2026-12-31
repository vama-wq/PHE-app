// Stall ★ timeline: a horizontal date strip (one row per touch, a red line for today) and,
// under it, one card per touch with its dates and its counts per channel.
import { Fragment, useMemo } from 'react';
import { CalendarDays, FileText, Mail, MessageCircle, Users } from 'lucide-react';
import { Button, Callout, Card, InfoTip, Pill, ProgressBar, cx, fmtNum } from '../../ui';
import { CountGrid } from './bits';
import {
  STALL_TOUCH_SHORT, addDays, dayDiff, fmtDay, fmtShort, fmtWindow, touchState, touchTitle, touchWhat, weekday,
} from './util';

const BAR = {
  now: { win: 'bg-navy-100', day: 'bg-navy' },
  done: { win: 'bg-emerald-100', day: 'bg-emerald-600' },
  upcoming: { win: 'bg-slate-100', day: 'bg-navy-300' },
  behind: { win: 'bg-amber-100', day: 'bg-amber-500' },
  waiting: { win: 'bg-amber-50', day: 'bg-amber-400' },
  nodates: { win: 'bg-slate-100', day: 'bg-slate-300' },
};
const barKey = (t, st) => (t.waits_for && st.key !== 'done' ? 'waiting' : st.key);

/** The horizontal strip. Scrolls sideways inside its own box on phones. */
export function TimelineStrip({ touches, today, quietDays = [], noSundays = false, onPick }) {
  const range = useMemo(() => {
    const dated = touches.filter((t) => t.planned_dates?.from);
    if (!dated.length) return null;
    let start = dated.reduce((m, t) => (t.planned_dates.from < m ? t.planned_dates.from : m), dated[0].planned_dates.from);
    let end = dated.reduce((m, t) => {
      const to = t.planned_dates.to || t.planned_dates.from;
      return to > m ? to : m;
    }, dated[0].planned_dates.to || dated[0].planned_dates.from);
    if (today < start) start = today;
    if (today > end) end = today;
    start = addDays(start, -1);
    end = addDays(end, 1);
    const total = dayDiff(start, end) + 1;
    const days = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    return { start, end, total, days };
  }, [touches, today]);

  if (!range) return null;
  const { start, total, days } = range;
  const left = (ymd) => (dayDiff(start, ymd) / total) * 100;
  const span = (a, b) => ((dayDiff(a, b) + 1) / total) * 100;
  const dayW = 100 / total;
  const mondays = days.filter((d) => weekday(d) === 1);
  // Date labels near today would sit under the red "Today" label, so they are left out.
  const labelDays = mondays.filter((d) => Math.abs(dayDiff(today, d)) > 3);
  const sundays = noSundays ? days.filter((d) => weekday(d) === 0) : [];
  const quiet = quietDays.filter((d) => d >= range.start && d <= range.end);

  return (
    <div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm scrollbar-thin"
        role="region" aria-label="Timeline of the stall ★ touches" tabIndex={0}>
        <div className="flex min-w-[680px] gap-3 py-4 pr-4">
          {/* Row names: stay in view while the dates slide sideways on a phone */}
          <div className="sticky left-0 z-20 -my-4 w-44 shrink-0 border-r border-slate-100 bg-white py-4 pl-4">
            <div className="h-8" aria-hidden="true" />
            {touches.map((t) => {
              const st = touchState(t, today);
              return (
                <button key={t.touch} type="button" onClick={() => onPick?.(t.touch)}
                  aria-label={`${touchTitle(t.touch)}, ${STALL_TOUCH_SHORT[t.touch] || touchWhat(t.label)}: ${fmtWindow(t.planned_dates?.from, t.planned_dates?.to) || 'no dates yet'}, ${st.label}. Show its details.`}
                  className="flex h-12 w-full flex-col justify-center rounded-lg border-b border-slate-100 pr-1 text-left hover:bg-navy-50/60">
                  <span className="text-[15px] font-semibold leading-tight text-slate-900">{touchTitle(t.touch)}</span>
                  <span className="truncate text-[13px] leading-tight text-slate-500">{STALL_TOUCH_SHORT[t.touch] || touchWhat(t.label)}</span>
                </button>
              );
            })}
          </div>

          {/* Date track */}
          <div className="relative min-w-0 flex-1" aria-hidden="true">
            <div className="relative h-8 text-[12px] text-slate-500">
              {labelDays.map((d) => (
                <span key={d} className="absolute top-1 -translate-x-1/2 whitespace-nowrap" style={{ left: `${left(d) + dayW / 2}%` }}>
                  {fmtShort(d)}
                </span>
              ))}
            </div>
            <div className="relative">
              <div className="pointer-events-none absolute inset-0">
                {sundays.map((d) => (
                  <div key={`s${d}`} className="absolute inset-y-0 bg-slate-100" style={{ left: `${left(d)}%`, width: `${dayW}%` }} />
                ))}
                {quiet.map((d) => (
                  <div key={`q${d}`} className="absolute inset-y-0 bg-amber-100/80" style={{ left: `${left(d)}%`, width: `${dayW}%` }} />
                ))}
                {mondays.map((d) => (
                  <div key={`m${d}`} className="absolute inset-y-0 w-px bg-slate-200" style={{ left: `${left(d)}%` }} />
                ))}
              </div>
              {touches.map((t) => {
                const pd = t.planned_dates;
                const st = touchState(t, today);
                const tone = BAR[barKey(t, st)] || BAR.upcoming;
                return (
                  <button key={t.touch} type="button" tabIndex={-1} onClick={() => onPick?.(t.touch)}
                    className="relative block h-12 w-full border-b border-slate-100 hover:bg-navy-50/40">
                    {pd?.from && (
                      <>
                        <span className={cx('absolute top-1/2 h-3 -translate-y-1/2 rounded-full', tone.win)}
                          style={{ left: `${left(pd.from)}%`, width: `${span(pd.from, pd.to || pd.from)}%` }} />
                        {(pd.days?.length ? pd.days : [{ date: pd.from }]).map((d) => (
                          <span key={d.date} className={cx('absolute top-1/2 h-6 -translate-y-1/2 rounded-[4px] ring-1 ring-white', tone.day)}
                            style={{ left: `${left(d.date)}%`, width: `max(6px, ${dayW}%)` }} />
                        ))}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
            {today >= range.start && today <= range.end && (
              <div className="pointer-events-none absolute inset-y-0 z-10" style={{ left: `${left(today) + dayW / 2}%` }}>
                <div className="absolute bottom-0 top-6 w-0.5 -translate-x-1/2 bg-accent" />
                <span className="absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-2 text-[12px] font-semibold leading-5 text-white">
                  Today
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
      <p className="mt-2 text-sm text-slate-500 md:hidden">Slide the timeline sideways to see the later weeks.</p>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-slate-600" aria-label="What the colours mean">
        <Legend cls="bg-navy">Going out now</Legend>
        <Legend cls="bg-navy-300">Coming up</Legend>
        <Legend cls="bg-emerald-600">Done</Legend>
        <Legend cls="bg-amber-400">Waiting for you, or behind</Legend>
        <Legend cls="w-0.5 bg-accent" tall>Today</Legend>
        {quiet.length > 0 && <Legend cls="bg-amber-100 ring-1 ring-amber-200">Quiet day: no messages</Legend>}
        {sundays.length > 0 && <Legend cls="bg-slate-100 ring-1 ring-slate-200">Sunday: no messages</Legend>}
      </ul>
    </div>
  );
}

function Legend({ cls, tall, children }) {
  return (
    <li className="inline-flex items-center gap-2">
      <span className={cx('inline-block rounded-sm', tall ? 'h-4' : 'h-3.5 w-3.5', cls)} aria-hidden="true" />
      {children}
    </li>
  );
}

const INFO = {
  planned: 'People in this touch who are still in the campaign. Held and stopped people are not counted.',
  plannedLater: 'Everyone still in the campaign who has an email. The agent adds this touch to each person when it writes the email.',
  written: 'Emails the agent has written as Gmail drafts, including the ones already sent.',
  scheduled: 'Written, with a send time set in Gmail, and not sent yet. Gmail sends these by itself.',
  waiting: 'Written, with no send time. Open Gmail, go to Drafts and press Send on each one.',
  sentEmail: 'Seen in your Gmail Sent folder.',
  sentWa: 'Recorded as sent by the stall ★ WhatsApp agent.',
  skipped: 'Left out on purpose for this touch.',
};

function Meanings({ rows }) {
  return (
    <dl className="space-y-1.5">
      {rows.map(([k, v]) => (
        <div key={k}><dt className="inline font-semibold text-slate-900">{k}: </dt><dd className="inline">{v}</dd></div>
      ))}
    </dl>
  );
}

function ChannelHeading({ icon: Icon, iconCls, children, rows }) {
  return (
    <h4 className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-slate-900">
      <Icon size={18} aria-hidden="true" className={iconCls} /> {children}
      <InfoTip title={`${children}: what the numbers mean`}><Meanings rows={rows} /></InfoTip>
    </h4>
  );
}

/** One touch: dates, who gets it, and the counts per channel. onRead(touch) jumps to its texts. */
export function TouchCard({ t, today, highlighted, peopleCount, onSeePeople, onRead }) {
  const st = touchState(t, today);
  const pd = t.planned_dates;
  const inWindow = !!pd?.from && today >= pd.from && today <= (pd.to || pd.from);
  const later = t.touch === 't6' || t.touch === 't7';
  const e = t.email;
  const w = t.wa;
  return (
    <Card id={`touch-${t.touch}`}
      title={`${touchTitle(t.touch)}: ${touchWhat(t.label) || STALL_TOUCH_SHORT[t.touch] || ''}`}
      className={cx('scroll-mt-24 transition-shadow', inWindow && 'ring-2 ring-navy', highlighted && 'ring-4 ring-accent-300')}
      footer={(onSeePeople || onRead) && (
        <div className="flex flex-wrap gap-2">
          {onRead && (
            <Button variant="secondary" size="sm" icon={FileText} onClick={() => onRead(t.touch)}>Read what it says</Button>
          )}
          {onSeePeople && (
            <Button variant="secondary" size="sm" icon={Users} onClick={() => onSeePeople(t.touch)}>
              {peopleCount ? `See the ${fmtNum(peopleCount)} people in the app` : 'See who gets it'}
            </Button>
          )}
        </div>
      )}>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Pill tone={st.tone}>{st.label}</Pill>
          {t.waits_for && st.key !== 'done' && <Pill tone="amber">Needs you first</Pill>}
        </div>

        <div className="space-y-1.5 text-[15px] text-slate-700">
          <p className="flex items-start gap-2">
            <Users size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span><span className="font-semibold text-slate-900">Who:</span> {t.who || 'not available yet'}</span>
          </p>
          <p className="flex items-start gap-2">
            <CalendarDays size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span>
              <span className="font-semibold text-slate-900">When:</span>{' '}
              {pd?.from ? fmtWindow(pd.from, pd.to) : 'no dates yet'}
            </span>
          </p>
          {pd?.days?.length > 0 && (
            <ul className="flex flex-wrap gap-1.5 pl-7" aria-label="Sending days">
              {pd.days.map((d) => {
                const isToday = d.date === today;
                const past = d.date < today;
                return (
                  <li key={d.date}
                    className={cx('rounded-lg px-2 py-1 text-[13px] font-medium leading-tight ring-1 ring-inset',
                      isToday ? 'bg-accent-50 text-accent-800 ring-accent-300'
                        : past ? 'bg-slate-50 text-slate-400 ring-slate-200' : 'bg-white text-slate-700 ring-slate-200')}>
                    {fmtDay(d.date)}
                    {isToday && <span className="ml-1 font-semibold">· today</span>}
                    {d.max ? <span className="block text-[12px] font-normal text-slate-500">up to {fmtNum(d.max)}</span> : null}
                    {d.leftover ? <span className="block text-[12px] font-normal text-slate-500">catch-up day</span> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {t.waits_for && st.key !== 'done' && (
          <Callout tone="warn" title="Waiting for this first">{t.waits_for}</Callout>
        )}

        {e && (
          <div>
            <ChannelHeading icon={Mail} iconCls="text-navy-500" rows={[
              ['Planned', later ? INFO.plannedLater : INFO.planned],
              ['Written', INFO.written],
              ['Scheduled', INFO.scheduled],
              ['Waiting for your Send', INFO.waiting],
              ['Sent', INFO.sentEmail],
              ['Skipped', INFO.skipped],
            ]}>Email</ChannelHeading>
            <ProgressBar value={e.sent} max={e.planned} label="Sent" tone={e.sent >= e.planned && e.planned > 0 ? 'green' : 'navy'} />
            <CountGrid className="mt-3" items={[
              { label: 'Planned', value: e.planned },
              { label: 'Written', value: e.drafted },
              { label: 'Scheduled', value: e.scheduled },
              { label: 'Waiting for your Send', value: e.waiting_in_drafts, tone: e.waiting_in_drafts > 0 ? 'accent' : 'default' },
              { label: 'Sent', value: e.sent, tone: e.sent > 0 ? 'green' : 'default' },
              { label: 'Skipped', value: e.skipped, tone: 'muted' },
            ]} />
          </div>
        )}

        {w && (
          <div>
            <ChannelHeading icon={MessageCircle} iconCls="text-emerald-600" rows={[
              ['Planned', INFO.planned],
              ['Sent', INFO.sentWa],
              ['Skipped', INFO.skipped],
            ]}>WhatsApp</ChannelHeading>
            <ProgressBar value={w.sent} max={w.planned} label="Sent" tone={w.sent >= w.planned && w.planned > 0 ? 'green' : 'navy'} />
            <CountGrid className="mt-3" items={[
              { label: 'Planned', value: w.planned },
              { label: 'Sent', value: w.sent, tone: w.sent > 0 ? 'green' : 'default' },
              { label: 'Skipped', value: w.skipped, tone: 'muted' },
            ]} />
            <p className="mt-2 text-sm text-slate-500">Sent from your WhatsApp app only in sittings you start.</p>
          </div>
        )}

        {!e && !w && <p className="text-[15px] text-slate-500">No counts for this touch yet.</p>}
      </div>
    </Card>
  );
}

/** Strip + cards together. */
export default function Timeline({ touches, today, quietDays, noSundays, highlighted, onPick, peopleByTouch, onSeePeople, onRead }) {
  return (
    <Fragment>
      <TimelineStrip touches={touches} today={today} quietDays={quietDays} noSundays={noSundays} onPick={onPick} />
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {touches.map((t) => (
          <TouchCard key={t.touch} t={t} today={today} highlighted={highlighted === t.touch}
            peopleCount={peopleByTouch?.[t.touch]} onSeePeople={onSeePeople} onRead={onRead} />
        ))}
      </div>
    </Fragment>
  );
}
