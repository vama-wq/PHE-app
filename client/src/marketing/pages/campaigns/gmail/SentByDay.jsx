// How many Gmail outreach emails went out each day (gmail_messages.sent_by_day), newest first,
// with the lists they went to. One series: navy bars, the number written beside each bar.
import { cx, fmtNum, plural } from '../../../ui';
import { fmtDay, fmtShort, relDay } from '../util';
import { listShort } from './data';

/**
 * byDay: { 'YYYY-MM-DD': n }. lists: gmail_messages.lists (each with sent_by_day) for the per-list words.
 * compact: one line of chips (inside a list card) instead of bars.
 */
export default function SentByDay({ byDay, lists = [], today, compact = false, className }) {
  const days = Object.entries(byDay || {}).filter(([, n]) => Number(n) > 0).sort((a, b) => b[0].localeCompare(a[0]));
  if (!days.length) return <p className={cx('text-[15px] text-slate-500', className)}>No email has gone out yet.</p>;
  const total = days.reduce((n, [, v]) => n + Number(v), 0);
  const lastDay = days[0][0];
  const firstDay = days[days.length - 1][0];
  const since = today && lastDay < today ? relDay(lastDay, today) : '';

  if (compact) {
    return (
      <div className={className}>
        <p className="text-[15px] text-slate-700">
          {plural(total, 'email')} on {plural(days.length, 'day')}, {fmtShort(firstDay)}{firstDay !== lastDay ? ` – ${fmtShort(lastDay)}` : ''}.
          {since && ` The last one went out ${since}.`}
        </p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {[...days].reverse().map(([d, n]) => (
            <li key={d} className="rounded-lg bg-slate-100 px-2 py-1 text-sm text-slate-700">
              {fmtShort(d)} <span className="tabular font-bold text-slate-900">{fmtNum(n)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const max = Math.max(...days.map(([, n]) => Number(n)));
  const perList = (day) => lists
    .map((l) => [listShort(l.list, l.name), Number(l.sent_by_day?.[day] || 0)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);

  return (
    <div className={className}>
      <p className="text-[15px] text-slate-700">
        <span className="font-semibold text-slate-900">{plural(total, 'email')}</span> on {plural(days.length, 'day')},
        {' '}{fmtShort(firstDay)} – {fmtShort(lastDay)}.
        {since && <> Nothing has gone out since {fmtShort(lastDay)} ({since}).</>}
      </p>
      <ol className="mt-3 space-y-2.5" aria-label="Emails sent each day, newest first">
        {days.map(([d, n]) => {
          const parts = perList(d);
          return (
            <li key={d}>
              <div className="grid grid-cols-[6.5rem_1fr_2.5rem] items-center gap-2">
                <span className="text-sm font-medium text-slate-700">{fmtDay(d)}</span>
                <span className="h-3 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                  <span className="block h-full rounded-full bg-navy" style={{ width: `${Math.max(4, (Number(n) / max) * 100)}%` }} />
                </span>
                <span className="tabular text-right text-[15px] font-bold text-slate-900">{fmtNum(n)}</span>
              </div>
              {parts.length > 0 && (
                <p className="mt-0.5 text-sm text-slate-500 sm:pl-[7rem]">
                  {parts.map(([name, k]) => `${name} ${fmtNum(k)}`).join(' · ')}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
