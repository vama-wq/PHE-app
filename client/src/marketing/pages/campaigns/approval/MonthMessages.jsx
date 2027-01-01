// One campaign month's emails, exactly as they would go: per-day counts, one card per touch with a
// person picker showing that person's own email (subject, text with its bold words, the photo, the send
// time in India and in their own time), and "All emails to this person". Built from the stall ★ pieces
// (PersonPicker, EmailBox → MessageText, PhotoLine, TextLegend, personalRanges).
// READ ONLY: Copy is the only button here that does anything to a text.
import { useMemo, useState } from 'react';
import { CalendarClock, CalendarDays, Mail, MessageCircle, RefreshCw, UserRound, Users } from 'lucide-react';
import { Button, Callout, Card, Drawer, Empty, Pill, cx, fmtDate, fmtNum, plural } from '../../../ui';
import { EmailBox, MessageText, PersonPicker, TextLegend } from '../MessageParts';
import { personalRanges } from '../msgHelpers';
import { More } from '../bits';
import { fmtDay, fmtWindow } from '../util';
import { RESULT_WORDS, channelWords, itemResult, starBold } from './data';

const touchName = (t) => (t.n ? `Touch ${t.n}` : 'Emails');
const KIND_WORDS = {
  first: 'first email (a new email thread)',
  followup: 'follow-up (a reply in the same email thread)',
  mixed: 'first emails and follow-ups',
};

/**
 * Their own time from the plan's local_label ('Tue 12 Jan 2027, 09:00 in Muscat (10:30 IST)') → '09:00 in Muscat',
 * with the day when it is not the India day. '' for India (the label then is the India time itself).
 */
export function localWords(it) {
  const s = String(it?.localLabel || '');
  if (!s || /^india$/i.test(it?.country || '') || !/\sin\s/.test(s)) return '';
  const m = /^(.*?),\s*(\d{1,2}:\d{2})\s+in\s+([^(]+?)\s*(?:\((.*)\))?$/.exec(s);
  if (!m) return s;
  const otherDay = /\bon\b/.test(m[4] || '');
  return `${otherDay ? `${m[1].replace(/\s\d{4}$/, '')}, ` : ''}${m[2]} in ${m[3]}`;
}

/** 'Tue, 12 Jan, 10:30 am India time · 09:00 in Muscat' */
export function sendWords(it) {
  if (!it?.sendAt) return 'No send time yet';
  const ist = fmtDate(it.sendAt, { time: true, weekday: true, year: false, fallback: '' });
  if (!ist) return 'No send time yet';
  const local = localWords(it);
  return `${ist}${/^\d{4}-\d{2}-\d{2}$/.test(it.sendAt) ? '' : ' India time'}${local ? ` · ${local} (their time)` : ''}`;
}

/** Where one email stands after her OK: a chip, or nothing while it is not scheduled yet. */
export function ResultChip({ result, className }) {
  if (!result) return null;
  const w = RESULT_WORDS[result.state] || { name: result.state, tone: 'slate' };
  const at = result.at ? ` ${fmtDate(result.at, { time: true, year: false, fallback: '' })}` : '';
  return <Pill tone={w.tone} title={result.note || undefined} className={className}>{`${w.name}${at}`}</Pill>;
}

/** Per-day chips: 'Tue 12 Jan' with '9 first · 4 follow-ups'. */
export function MonthDayChips({ days, today, label = 'Send days' }) {
  if (!days?.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={label}>
      {days.map((d) => {
        const isToday = d.date === today;
        const past = d.date < today;
        const parts = [d.first ? `${fmtNum(d.first)} first` : '', d.followup ? `${fmtNum(d.followup)} follow-up${d.followup === 1 ? '' : 's'}` : ''].filter(Boolean);
        return (
          <li key={d.date}
            className={cx('rounded-lg px-2 py-1 text-[13px] font-medium leading-tight ring-1 ring-inset',
              isToday ? 'bg-accent-50 text-accent-800 ring-accent-300'
                : past ? 'bg-slate-50 text-slate-400 ring-slate-200' : 'bg-white text-slate-700 ring-slate-200')}>
            {fmtDay(d.date)}
            {isToday && <span className="ml-1 font-semibold">· today</span>}
            <span className="block text-[12px] font-normal text-slate-500">
              {parts.length ? parts.join(' · ') : `${fmtNum(d.total)} ${d.total === 1 ? 'email' : 'emails'}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** EmailBox wants the stall ★ shape: { subject, body_text, bold, photo }. */
const asMessage = (it) => ({ subject: it.subject, body_text: it.text, bold: it.bold, photo: it.photoKey || null });

/** One email as it will go, with its recipient, time and state above it. */
export function MonthEmail({ view, it, today, others = [] }) {
  const ranges = useMemo(() => (it.text && others.length ? personalRanges(it.text, others) : []), [it.text, others]);
  const result = itemResult(view, it);
  const changed = view.changedIds.has(it.id);
  return (
    <div className="space-y-2">
      <div className="space-y-1 text-[15px] text-slate-700">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-slate-500">To:</span>
          <span className="break-all font-semibold text-slate-900">{it.to || 'no address recorded'}</span>
          {changed && <Pill tone="solidRed">Changed since your OK</Pill>}
          <ResultChip result={result} />
        </p>
        <p className="flex items-start gap-2">
          <CalendarClock size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
          <span><span className="font-semibold text-slate-900">Goes:</span> {sendWords(it)}</span>
        </p>
        {it.kind === 'followup' && (
          <p className="text-sm text-slate-500">
            A reply in the same email thread. It is written and scheduled the day before it is due, word for word as below,
            and only if they have not replied, bounced or said no.
          </p>
        )}
        {result?.note && <p className="text-sm text-slate-600">Note: {result.note}</p>}
      </div>
      <EmailBox m={asMessage(it)} photos={view.photos} ranges={ranges} today={today} showState={false} />
    </div>
  );
}

function MonthTouchCard({ view, touch, today, onOpenPerson }) {
  const rows = useMemo(() => {
    const keys = new Set(touch.items.map((i) => i.personKey));
    return view.people.filter((p) => keys.has(p.row));
  }, [view.people, touch.items]);
  // Opens on the first email changed since her OK, if any, so she sees what changed; else the first person.
  const [rowKey, setRowKey] = useState(() => touch.items.find((i) => view.changedIds.has(i.id))?.personKey ?? rows[0]?.row ?? null);
  const row = rows.find((r) => r.row === rowKey) || rows[0] || null;
  const it = row ? touch.items.find((i) => i.personKey === row.row) : null;
  // Other people's texts of the same touch: the words only this person gets are softly marked.
  const others = useMemo(() => touch.items.filter((i) => i.personKey !== row?.row && i.text).slice(0, 40).map((i) => i.text), [touch.items, row]);
  const p = touch.proposal;
  const changedHere = touch.items.filter((i) => view.changedIds.has(i.id)).length;

  return (
    <Card title={`${touchName(touch)}: ${KIND_WORDS[touch.kind] || 'emails'}`}
      what={p?.purpose || undefined} className="scroll-mt-24">
      <div className="space-y-4">
        <div className="space-y-2 text-[15px] text-slate-700">
          <p className="flex items-start gap-2">
            <Users size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span><span className="font-semibold text-slate-900">Who gets it:</span> {plural(touch.people, 'person', 'people')}
              {touch.items.length !== touch.people && <span className="text-slate-500"> ({plural(touch.items.length, 'email')})</span>}
              {changedHere > 0 && <span className="font-semibold text-accent-800"> · {plural(changedHere, 'email')} changed since your OK</span>}
            </span>
          </p>
          <p className="flex items-start gap-2">
            <CalendarDays size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span><span className="font-semibold text-slate-900">When:</span> {touch.from ? fmtWindow(touch.from, touch.to) : 'no dates yet'}</span>
          </p>
          {touch.perDay.length > 1 && <div className="pl-7"><MonthDayChips days={touch.perDay} today={today} label={`Send days of ${touchName(touch)}`} /></div>}
        </div>

        {row ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4">
            <PersonPicker label="See it for" rows={rows} value={row.row} onChange={setRowKey}
              describe={(r) => {
                const x = touch.items.find((i) => i.personKey === r.row);
                return x ? sendWords(x) : '';
              }} />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm text-slate-600">
                {row === rows[0] && <Pill tone="navy" className="mr-2">Example</Pill>}
                {plural(rows.length, 'person', 'people')} get this touch: pick anyone to read their own email.
              </span>
              <Button variant="ghost" size="sm" icon={UserRound} onClick={() => onOpenPerson(row.row)} className="shrink-0 self-start">
                All emails to this person
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">Nobody has this touch this month.</p>
        )}

        {it && (
          <div className="min-w-0">
            <h4 className="mb-2 flex items-start gap-2 text-[16px] font-semibold text-slate-900">
              <Mail size={18} aria-hidden="true" className="mt-[3px] shrink-0 text-navy-500" />
              Email to {[row.contact, row.name].filter(Boolean).join(', ')}
            </h4>
            <MonthEmail view={view} it={it} today={today} others={others} />
          </div>
        )}
      </div>
    </Card>
  );
}

/** Every email of the month to one person, in date order. */
export function MonthPersonDrawer({ view, personKey, today, onClose }) {
  const p = view.people.find((x) => x.row === personKey) || null;
  return (
    <Drawer open={!!p} onClose={onClose} width="sm:max-w-2xl"
      title={p ? p.name : ''}
      subtitle={p ? [p.contact, p.to, p.city].filter(Boolean).join(' · ') : ''}>
      {p && (
        p.items.length ? (
          <ol className="space-y-6" aria-label="Every email to this person this month, in order">
            {p.items.map((it) => {
              const touch = view.touches.find((t) => t.key === it.touch);
              const others = (touch?.items || []).filter((i) => i.personKey !== p.row && i.text).slice(0, 40).map((i) => i.text);
              return (
                <li key={it.id} className="space-y-2 border-b border-slate-100 pb-6 last:border-0">
                  <h3 className="text-[16px] font-semibold text-slate-900">
                    {touch ? touchName(touch) : 'Email'}: {it.kind === 'followup' ? 'follow-up' : 'first email'}
                  </h3>
                  <MonthEmail view={view} it={it} today={today} others={others} />
                </li>
              );
            })}
          </ol>
        ) : <Empty title="No emails to this person this month" />
      )}
    </Drawer>
  );
}

/** The whole month's emails (inside MessagesGate). */
export default function MonthMessages({ view, today, onReload, reloading }) {
  const [person, setPerson] = useState(null);
  const personRows = view.people;
  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div>
          <h4 className="text-[16px] font-semibold text-slate-900">Emails per day</h4>
          <p className="text-sm text-slate-500">India days. First emails open a new thread; follow-ups are replies in it.</p>
        </div>
        <MonthDayChips days={view.perDay} today={today} />
        <PersonPicker label="Find a person" rows={personRows} value={null} onChange={(k) => setPerson(k)}
          describe={(r) => plural(r.items.length, 'email')} />
        <p className="text-sm text-slate-500">Opens every email to that person this month, with its day and time.</p>
        <TextLegend />
        {onReload && (
          <Button variant="link" size="sm" icon={RefreshCw} loading={reloading} onClick={onReload}>Load the emails again</Button>
        )}
      </div>

      {(view.leftOut.leftOut > 0 || view.leftOut.carried > 0 || view.leftOut.later > 0 || view.leftOut.excluded > 0) && (
        <p className="text-sm text-slate-600">
          {[
            view.leftOut.leftOut ? `${plural(view.leftOut.leftOut, 'email')} left out (see why above)` : null,
            view.leftOut.excluded ? `${plural(view.leftOut.excluded, 'person', 'people')} kept out on purpose` : null,
            view.leftOut.carried ? `${plural(view.leftOut.carried, 'person', 'people')} carried to next month (no room left)` : null,
            view.leftOut.later ? `${plural(view.leftOut.later, 'person', 'people')} ${view.leftOut.later === 1 ? 'starts' : 'start'} in a later month` : null,
          ].filter(Boolean).join(' · ')}.
        </p>
      )}

      {view.notes.length > 0 && (
        <More summary={`Notes from Claude (${fmtNum(view.notes.length)})`}>
          <ul className="list-disc space-y-1 rounded-xl bg-slate-50 p-3 pl-8 text-[15px] text-slate-700">
            {view.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </More>
      )}

      {view.wa.length > 0 && (
        <Callout tone="info" icon={MessageCircle} title="Not emails: for your information">
          <ul className="mt-1 space-y-2">
            {view.wa.map((w) => (
              <li key={`${w.touch}-${w.from || ''}`}>
                <span className="font-semibold">{w.n ? `Touch ${w.n}` : w.touch}{w.channel ? ` · ${channelWords(w.channel)}` : ''}</span>
                {w.from ? `, ${fmtWindow(w.from, w.to || w.from)}` : w.when ? `, ${w.when}` : ''}
                {w.count !== null ? ` · ${plural(w.count, 'person', 'people')}` : ''}
                {w.audience && <span className="block text-sm">{w.audience.length > 220 ? `${w.audience.slice(0, 220).replace(/\s+\S*$/, '')}…` : w.audience}</span>}
                {w.text && (
                  <More summary="Read the text" className="mt-1">
                    <div className="rounded-xl border border-emerald-200 bg-white px-3 py-2"><MessageText text={starBold(w.text).text} kind="email" bold={starBold(w.text).bold} /></div>
                  </More>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2">WhatsApps are sent by hand in your WhatsApp sittings. This page schedules emails only; cold WhatsApp stays stopped.</p>
        </Callout>
      )}

      {view.touches.length ? view.touches.map((t) => (
        <MonthTouchCard key={t.key} view={view} touch={t} today={today} onOpenPerson={setPerson} />
      )) : (
        <Callout tone="info" title="No emails in this month">There is nothing to send in this month.</Callout>
      )}

      {view.rules && (
        <More summary="How these emails were put together">
          <p className="rounded-xl bg-slate-50 p-3 text-[15px] text-slate-700">{view.rules}</p>
        </More>
      )}

      <MonthPersonDrawer view={view} personKey={person} today={today} onClose={() => setPerson(null)} />
    </div>
  );
}
