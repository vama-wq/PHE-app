// "Coming up": key dates on the left, the next run of each timer agent on the right.
import { Link } from 'react-router-dom';
import { CalendarClock, ExternalLink, Hourglass } from 'lucide-react';
import { Button, Card, Empty, Pill, cx } from '../../ui';
import { fmtRange } from './time';

const MONTH = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 6, 30)).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', month: 'short' });
};

function DateBadge({ from, to, now }) {
  return (
    <div className={cx('flex w-16 shrink-0 flex-col items-center self-start rounded-xl px-1 py-2 text-center ring-1 ring-inset',
      now ? 'bg-navy text-white ring-navy' : 'bg-white text-navy ring-slate-200')} aria-hidden="true">
      <span className="tabular text-[22px] font-bold leading-none">{Number(from.slice(8, 10))}</span>
      <span className={cx('mt-1 text-[13px] font-semibold uppercase', now ? 'text-navy-100' : 'text-slate-500')}>{MONTH(from)}</span>
      {to && to !== from && (
        <span className={cx('mt-1 text-xs leading-tight', now ? 'text-navy-100' : 'text-slate-500')}>
          to {Number(to.slice(8, 10))} {MONTH(to)}
        </span>
      )}
    </div>
  );
}

function when(d) {
  if (d.now) return { text: d.from === d.to ? 'Today' : 'Going on now', tone: 'solidNavy' };
  if (d.inDays === 1) return { text: 'Tomorrow', tone: 'navy' };
  if (d.inDays <= 7) return { text: `In ${d.inDays} days`, tone: 'navy' };
  return { text: `In ${d.inDays} days`, tone: 'slate' };
}

export function KeyDates({ dates, today }) {
  if (!dates.length) {
    return (
      <Empty icon={CalendarClock} title="No dates coming up">
        Stall ★ touch windows, tender closing dates, trips and planned posts appear here when they are set.
      </Empty>
    );
  }
  return (
    <ol className="space-y-3" aria-label="Key dates, soonest first">
      {dates.map((d) => {
        const w = when(d);
        return (
          <li key={d.key} className={cx('flex gap-3 rounded-2xl border bg-white p-3 shadow-sm sm:gap-4 sm:p-4',
            d.waits ? 'border-amber-200' : 'border-slate-200')}>
            <DateBadge from={d.from} to={d.to} now={d.now} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="break-words text-[16px] font-semibold leading-snug text-slate-900">
                  <span className="sr-only">{fmtRange(d.from, d.to, today)}: </span>{d.title}
                </h3>
                <Pill tone={w.tone}>{w.text}</Pill>
              </div>
              {Array.isArray(d.detail) ? (
                <ul className="mt-1 space-y-0.5 text-[15px] leading-relaxed text-slate-600">
                  {d.detail.map((line) => <li key={line} className="break-words">{line}</li>)}
                </ul>
              ) : d.detail && <p className="mt-1 break-words text-[15px] leading-relaxed text-slate-600">{d.detail}</p>}
              {d.waits && (
                <p className="mt-2 flex items-start gap-1.5 text-[15px] font-medium text-amber-800">
                  <Hourglass size={16} className="mt-[3px] shrink-0" aria-hidden="true" />
                  <span>Waiting for: {d.waits}</span>
                </p>
              )}
              {(d.link || d.more) && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {d.link && <Button variant="link" size="sm" to={d.link.to}>{d.link.label}</Button>}
                  {d.more && <Button variant="link" size="sm" href={d.more.href} iconRight={ExternalLink}>{d.more.label}</Button>}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** agents: agentsHealth() list. */
export function NextRuns({ agents, footer }) {
  const timers = (agents || []).filter((a) => a.mode === 'timer' && a.next).sort((a, b) => a.next - b.next);
  const manual = (agents || []).filter((a) => a.state === 'run-now');
  return (
    <Card title="When each agent runs next" what="Timer agents run on your Mac by themselves, in India time." footer={footer}
      info="An agent runs only while your Mac is awake and the Claude app is open. If the Mac sleeps, the run happens when it wakes up.">
      {timers.length ? (
        <ol className="divide-y divide-slate-100">
          {timers.map((a) => (
            <li key={a.id} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
              <div className="min-w-0">
                <Link to="/agents" className="text-[15px] font-semibold text-slate-900 hover:text-navy-700 hover:underline">{a.name}</Link>
                <p className="text-sm text-slate-500">{a.schedule}</p>
              </div>
              <span className="tabular shrink-0 text-[15px] font-semibold text-navy">{a.nextLabel}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-[15px] text-slate-500">Not available yet: the agent list from your Mac has not arrived.</p>
      )}
      {manual.length > 0 && (
        <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-600">
          <span className="font-semibold text-slate-700">Run only when you start them: </span>
          {manual.map((a) => a.name).join(', ')}.
        </p>
      )}
    </Card>
  );
}
