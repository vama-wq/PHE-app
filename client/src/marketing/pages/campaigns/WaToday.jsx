// "WhatsApp today": the stall ★ WhatsApps sent today against the safety limits (10 at a sitting,
// 20 new chats a day), and whether campaign WhatsApp may go at all. From the 'wa_today' snapshot,
// counted exactly like the WhatsApp helper on the Mac. READ ONLY: no send button, on purpose.
import { CalendarOff, Clock, Hourglass, Info, MessageCircle, PauseCircle, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Callout, Card, Freshness, Pill, ProgressBar, cx, fmtDate, fmtNum, fmtRel, plural } from '../../ui';
import { More } from './bits';
import { STALL_TOUCH_SHORT, fmtDay, snapData, touchTitle } from './util';

const HELPER_TONE = {
  stopped_48h: 'attention', paused: 'attention', sunday: 'info', quiet_day: 'info', sitting_full: 'warn', wait_gap: 'info',
  t5_waits_visit_days: 'warn', day_full: 'warn', nothing_due: 'ok', can_send: 'ok',
};

const timeOnly = (iso) => fmtDate(iso, { time: true, year: false });
/** A bare India time like "2026-11-16 17:00 IST" → an ISO time fmtDate can read. */
const bareIst = (s) => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(String(s || '')) ? `${String(s).slice(0, 16).replace(' ', 'T')}:00+05:30` : s);

/** Big red box: campaign WhatsApp may not go. */
function StoppedBox({ title, since, until, why, foot }) {
  return (
    <div className="-mx-1 rounded-2xl bg-accent-50 p-3 ring-1 ring-inset ring-accent-200 sm:mx-0 sm:p-5" role="alert">
      <div className="flex items-start gap-2.5 sm:gap-3">
        <PauseCircle size={26} aria-hidden="true" className="mt-0.5 shrink-0 text-accent sm:h-[30px] sm:w-[30px]" />
        <div className="min-w-0 space-y-1.5">
          <p className="text-[22px] font-bold leading-tight text-accent-700 sm:text-[26px]">{title}</p>
          {since && <p className="text-[15px] text-accent-900">Since {fmtDate(since, { time: true, weekday: true })} ({fmtRel(since)})</p>}
          {until && <p className="text-[15px] text-accent-900">Until {fmtDate(until, { time: true, weekday: true })} ({fmtRel(until)})</p>}
          <p className="text-[15px] text-accent-900"><span className="font-semibold">Why: </span>{why || 'not recorded'}</p>
          {foot && <p className="text-[16px] font-semibold text-accent-800">{foot}</p>}
        </div>
      </div>
    </div>
  );
}

/** "2 of 20" with a bar. */
function Limit({ value, max, label, meaning }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[15px] font-semibold text-slate-800">{label}</span>
        <span className="tabular text-[22px] font-bold text-navy">
          {fmtNum(value, { fallback: '–' })}<span className="text-[15px] font-semibold text-slate-500"> of {fmtNum(max, { fallback: 'not available yet' })}</span>
        </span>
      </div>
      <ProgressBar value={value} max={max} showNumbers={false} tone={Number(max) > 0 && value >= max ? 'accent' : 'navy'} className="mt-2" />
      {meaning && <p className="mt-1.5 text-sm text-slate-500">{meaning}</p>}
    </div>
  );
}

/** For the section's (i): how today's WhatsApps are counted. */
export const WA_TODAY_INFO = 'Counted exactly like the WhatsApp helper on your Mac. A new chat is a touch 1 or touch 4 WhatsApp (the 20-a-day limit). Every WhatsApp counts in its sitting (the 10-a-sitting limit). The morning sitting is before 2:30 pm, the afternoon from 2:30 pm.';

export default function WaToday({ item, today }) {
  const w = snapData(item);
  if (!w) {
    return (
      <Card id="wa-today-card">
        <p className="text-[15px] text-slate-500">
          Not available yet.{item?.data?.error ? ` Your Mac could not read the WhatsApp figures (${item.data.error}).` : ' These figures come from your Mac about every 30 minutes.'}
        </p>
        <Freshness at={item?.updated_at} className="mt-3" />
      </Card>
    );
  }

  const paused = !!w.paused?.on;
  const stop48 = w.stop_until?.active ? w.stop_until : null;
  const stopped = paused || !!stop48;
  const oldDay = w.date && today && w.date !== today;
  const sittingName = w.sitting === 'afternoon' ? 'afternoon' : 'morning';
  const sent = w.sent_today || [];
  const nextUp = w.next_up || { count: 0, items: [] };
  const waiting = w.waiting_for_email_send || [];
  const helperTone = HELPER_TONE[w.helper?.code] || 'info';
  const nextAt = w.next_allowed?.at;

  return (
    <Card id="wa-today-card" tone={stopped ? 'attention' : 'default'}
      footer={<Freshness at={item.updated_at} label={w.now ? `Counted at ${timeOnly(w.now)} · updated` : 'Updated'} />}>
      <div className="space-y-5">
        {oldDay && (
          <Callout tone="warn" title={`These figures are for ${fmtDay(w.date)}, not today`}>
            Your Mac has not sent today's WhatsApp figures yet. Today's count starts at 0 once it does.
          </Callout>
        )}

        {/* The big state */}
        {paused ? (
          <StoppedBox title="Campaign WhatsApp is PAUSED" since={w.paused.since} why={w.paused.why}
            foot="It restarts only when you say so in a chat." />
        ) : stop48 ? (
          <StoppedBox title="Campaign WhatsApp is stopped for 48 hours" since={stop48.since} until={stop48.until} why={stop48.why}
            foot="A warning sign in WhatsApp stopped it by itself. It goes back on after the 48 hours only when you say so in a chat." />
        ) : (
          <div className="-mx-1 rounded-2xl bg-navy-50/60 p-3 ring-1 ring-inset ring-navy-100 sm:mx-0 sm:p-5">
            <div className="flex items-start gap-2.5 sm:gap-3">
              <MessageCircle size={26} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-600" />
              <div className="min-w-0">
                <p className="tabular text-[22px] font-bold leading-tight text-navy sm:text-[26px]">
                  {fmtNum(w.new_chats_today, { fallback: '–' })} of {fmtNum(w.limit_new_per_day, { fallback: '–' })} new chats today
                  <span className="text-slate-400"> · </span>
                  {fmtNum(w.per_sitting_now, { fallback: '–' })} of {fmtNum(w.limit_per_sitting, { fallback: '–' })} this sitting
                </p>
                <p className="mt-1.5 text-[15px] text-slate-700">
                  <span className="font-semibold text-slate-900">Next WhatsApp: </span>
                  {w.next_allowed?.why || 'not available yet'}
                  {nextAt && !/^now\b/i.test(w.next_allowed?.why || '') ? ` (${fmtDate(nextAt, { time: true, weekday: true, year: false })})` : ''}
                  {/^now\b/i.test(w.next_allowed?.why || '') && w.now ? ` (as of ${timeOnly(w.now)})` : ''}
                </p>
                <p className="mt-0.5 text-sm text-slate-500">Sent only in sittings you start. Nothing on this page sends a WhatsApp.</p>
              </div>
            </div>
          </div>
        )}

        {/* Today against the limits (shown even when paused, so the day's count is clear) */}
        <div className="grid gap-3 sm:grid-cols-2">
          <Limit value={w.new_chats_today} max={w.limit_new_per_day} label="New chats today"
            meaning="Touch 1 and touch 4 WhatsApps. The limit is per day." />
          <Limit value={w.per_sitting_now} max={w.limit_per_sitting} label={`This sitting (${sittingName})`}
            meaning={`Every WhatsApp sent in the ${sittingName} sitting.${w.gap_seconds ? ` At least ${fmtNum(w.gap_seconds)} seconds between sends.` : ''}`} />
        </div>

        {/* Why not now, in the helper's own words */}
        {!stopped && w.helper?.reason && w.helper.code !== 'can_send' && (
          <Callout tone={helperTone} title="Right now">{w.helper.reason}</Callout>
        )}
        {stopped && w.helper?.code && !['paused', 'stopped_48h'].includes(w.helper.code) && w.helper.reason && (
          <p className="text-sm text-slate-500">The helper also says: {w.helper.reason}</p>
        )}

        {/* Sunday, quiet day and other notes */}
        {(w.sunday || w.quiet_day || (w.notes || []).length > 0) && (
          <ul className="space-y-2 text-[15px] text-slate-700">
            {w.sunday && (
              <li className="flex items-start gap-2"><CalendarOff size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
                Today is Sunday: no campaign messages go on Sundays.</li>
            )}
            {w.quiet_day && (
              <li className="flex items-start gap-2"><CalendarOff size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
                Today is a quiet day: no campaign messages today.</li>
            )}
            {(w.notes || []).map((n) => (
              <li key={n} className="flex items-start gap-2"><Info size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-navy-400" />{n}</li>
            ))}
          </ul>
        )}

        {/* Today's sends */}
        <div>
          <h4 className="text-[15px] font-semibold text-slate-900">
            {sent.length ? `Sent today: ${plural(sent.length, 'WhatsApp')}` : 'Nothing sent today'}
          </h4>
          {sent.length > 0 ? (
            <ul className="mt-1 divide-y divide-slate-100">
              {sent.map((s) => (
                <li key={`${s.row}-${s.touch}-${s.at}`} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="min-w-0">
                    <span className="text-[15px] font-semibold text-slate-900">{s.company}</span>
                    <span className="text-sm text-slate-500"> · {touchTitle(s.touch)}{STALL_TOUCH_SHORT[s.touch] ? ` (${STALL_TOUCH_SHORT[s.touch]})` : ''}</span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 text-sm text-slate-600">
                    <span className="tabular">{fmtDate(s.at, { time: true, year: false })}</span>
                    <Pill tone="slate">{s.sitting === 'afternoon' ? 'Afternoon' : 'Morning'}</Pill>
                    <Pill tone={s.counts_as_new ? 'navy' : 'gray'}>{s.counts_as_new ? 'New chat' : 'Follow-up'}</Pill>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-0.5 text-[15px] text-slate-600">No stall ★ WhatsApp has gone out today{w.now ? ` (as of ${timeOnly(w.now)})` : ''}.</p>
          )}
        </div>

        {/* Who is next in line */}
        {nextUp.count > 0 && (
          <More summary={`Next in line: ${plural(nextUp.count, 'WhatsApp')}${stopped ? ' once WhatsApp is back on' : ''}`}>
            <p className="mb-2 text-sm text-slate-500">
              The order the helper would offer them in a sitting{nextUp.items?.length < nextUp.count ? ` (the first ${fmtNum(nextUp.items.length)} shown)` : ''}.
              Check that the greeting names the right company.
            </p>
            <ol className="space-y-1.5">
              {(nextUp.items || []).map((it, i) => (
                <li key={`${it.row}-${it.touch}`} className="flex gap-2 text-[15px] text-slate-700">
                  <span className="tabular w-6 shrink-0 text-right text-slate-400">{i + 1}.</span>
                  <span className="min-w-0">
                    <span className="font-semibold text-slate-900">{it.company}</span>
                    <span className="text-sm text-slate-500"> · {touchTitle(it.touch)}</span>
                    <span className="block text-sm text-slate-500">
                      {it.company_in_greeting
                        ? <>Greeting names: <span className={cx('font-medium', it.company_in_greeting !== it.company ? 'text-amber-800' : 'text-slate-700')}>{it.company_in_greeting}</span></>
                        : 'Greeting: the person\'s name only'}
                      {it.photo ? ` · photo: ${it.photo.replace(/\.[a-z]+$/i, '').replace(/^\d+\s+/, '')}` : ' · no photo'}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </More>
        )}

        {waiting.length > 0 && (
          <p className="flex items-start gap-2 text-[15px] text-slate-700">
            <Hourglass size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" />
            <span>{plural(waiting.length, 'WhatsApp waits', 'WhatsApps wait')} until that person's email has gone ({[
              [waiting.filter((r) => /gmail drafts/i.test(r.email)).length, 'in your Gmail Drafts'],
              [waiting.filter((r) => /^scheduled/i.test(r.email)).length, 'scheduled in Gmail'],
              [waiting.filter((r) => /not drafted/i.test(r.email)).length, 'not written yet'],
              [waiting.filter((r) => !/gmail drafts|^scheduled|not drafted/i.test(r.email)).length, 'other'],
            ].filter(([n]) => n > 0).map(([n, what]) => `${fmtNum(n)} ${what}`).join(', ')}).</span>
          </p>
        )}
        {w.t5_waiting_for_visit_days > 0 && (
          <p className="flex items-start gap-2 text-[15px] text-slate-700">
            <Clock size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" />
            {plural(w.t5_waiting_for_visit_days, 'factory-visit WhatsApp waits', 'factory-visit WhatsApps wait')} for you to confirm the visit days.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
          {stopped ? <ShieldAlert size={16} aria-hidden="true" className="text-accent" /> : <ShieldCheck size={16} aria-hidden="true" className="text-emerald-600" />}
          <span>
            {w.cold_lists_paused?.on
              ? `Cold WhatsApp to the other lists stays stopped${w.cold_lists_paused.since ? ` (since ${fmtDate(bareIst(w.cold_lists_paused.since), { fallback: w.cold_lists_paused.since })})` : ''}. `
              : ''}
            There is no send button here on purpose.
          </span>
        </div>
      </div>
    </Card>
  );
}
