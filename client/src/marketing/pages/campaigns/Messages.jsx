// "The messages": one card per stall ★ touch with what it says, word for word, for any person on
// the list (a real person is shown first). The parts written for that person are softly marked.
// Also the gate that loads the texts only when the owner opens a part that needs them.
// READ ONLY: Copy is the only button that does anything to a text.
import { useMemo, useState } from 'react';
import { CalendarDays, FileText, Mail, MessageCircle, UserRound, Users } from 'lucide-react';
import { Button, Callout, Card, ErrorBox, Freshness, Loading, Pill, cx, fmtDate, fmtNum, plural } from '../../ui';
import { More, TierPill } from './bits';
import {
  EmailBox, PersonPicker, StateChip, TextLegend, WaBox, noMessageWhy, personLabel,
} from './MessageParts';
import { STALL_TOUCH_SHORT, fmtDay, fmtWindow, touchTitle, touchWhat } from './util';
import {
  CHANNEL_NAME, CHANNEL_ORDER, STATE_ORDER, exampleRow, istDay, otherTexts, personalRanges, rowsWithTouch, touchList,
} from './msgHelpers';

const COUNT_WORDS = {
  sent: 'sent', scheduled: 'scheduled', drafted: 'made, not seen in Sent', planned: 'still to come',
  held: 'held', stopped: 'stopped', skipped: 'skipped',
};

/** "15 sent · 10 made, not seen in Sent · 1 held" */
export function countsLine(counts) {
  const keys = [...STATE_ORDER, ...Object.keys(counts || {}).filter((k) => !STATE_ORDER.includes(k))];
  return keys.filter((k) => counts?.[k]).map((k) => `${fmtNum(counts[k])} ${COUNT_WORDS[k] || k}`).join(' · ');
}

/**
 * Shows `children(data)` once the texts are loaded. Before that: a short card with one button
 * that loads them (for every part of the page at once), then loading / not available / error.
 * The words default to the stall ★ ones; another campaign (useMonthMessages) passes its own:
 * blurb (under the button), loadingLabel, missingTitle, missingText, errorTitle.
 */
export function MessagesGate({
  msgs, what, children, compact = false, buttonLabel = 'Show the messages',
  blurb = 'Opens every stall ★ email and WhatsApp, word for word, with where each one stands. It loads once for this visit.',
  loadingLabel = 'Loading every message in the campaign…',
  missingTitle = 'The message texts are not available yet',
  missingText = 'Your Mac has not sent the message texts yet. They come with the other figures about every 30 minutes.',
  errorTitle = 'Could not load the messages',
}) {
  const waiting = msgs.opened && !msgs.data && !msgs.missing && !msgs.error;
  if (!msgs.opened) {
    return (
      <Card tone="muted">
        {what && <p className="mb-3 text-[15px] text-slate-700">{what}</p>}
        <Button icon={FileText} onClick={msgs.open}>{buttonLabel}</Button>
        {!compact && blurb && <p className="mt-2 text-sm text-slate-500">{blurb}</p>}
      </Card>
    );
  }
  if (waiting || msgs.loading) return <Loading label={loadingLabel} rows={compact ? 3 : 6} />;
  if (msgs.error) return <ErrorBox error={msgs.error} onRetry={msgs.reload} title={errorTitle} />;
  if (msgs.missing || !msgs.data) {
    return (
      <Callout tone="warn" title={missingTitle}>
        {msgs.readError ? `Your Mac could not read the campaign file (${msgs.readError}).` : missingText}
        <Freshness at={msgs.updated_at} className="mt-2" />
      </Callout>
    );
  }
  return children(msgs.data);
}

/** The sending days of a touch, as small chips. */
function DayChips({ window: win, today }) {
  if (!win?.days?.length) return null;
  const utt = new Set(win.uttarayan_days || []);
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Sending days">
      {win.days.map((d) => {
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
            {utt.has(d.date) ? <span className="block text-[12px] font-normal text-slate-500">Uttarayan line</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One channel's text for one person, with its personal parts marked. */
export function MessageFor({ data, touchKey, channel, row, today, showState = true }) {
  const m = row?.touches?.[touchKey]?.[channel];
  const text = channel === 'email' ? m?.body_text : m?.text;
  const ranges = useMemo(
    () => (text ? personalRanges(text, otherTexts(data, touchKey, channel, row.row)) : []),
    [data, touchKey, channel, row, text],
  );
  if (!m) return <p className="text-[15px] text-slate-500">{noMessageWhy(row, channel)}</p>;
  if (channel === 'email') {
    return <EmailBox m={m} photos={data.photos} ranges={ranges} today={today} waitsText={data.waits_for_text} showState={showState} />;
  }
  // A Gujarat person planned on an Uttarayan day gets one more line on that day (from the touch's own note).
  const touch = touchList(data).find((x) => x.key === touchKey);
  const utt = touch?.window?.uttarayan_days || [];
  const line = /"(Happy Uttarayan[^"]*)"/.exec(touch?.template_note || '')?.[1];
  const day = m.state === 'planned' ? istDay(m.at) : null;
  const note = m.exact && row.gujarat && day && utt.includes(day) && day !== data.today
    ? `If it goes on ${fmtDay(day)}, the greeting is followed by ${line ? `"${line}"` : 'the Uttarayan line'}.`
    : null;
  return <WaBox m={m} photos={data.photos} ranges={ranges} today={today} waitsText={data.waits_for_text} showState={showState} note={note} />;
}

function TouchMessageCard({ touch, data, today, onOpenPerson }) {
  const rows = useMemo(() => rowsWithTouch(data, touch.key), [data, touch.key]);
  const example = useMemo(() => exampleRow(data, touch), [data, touch]);
  const [rowNo, setRowNo] = useState(example?.row ?? null);
  const row = rows.find((r) => r.row === rowNo) || example;
  const chans = (touch.channels?.length ? touch.channels : CHANNEL_ORDER).filter((c) => CHANNEL_ORDER.includes(c));
  const win = touch.window;
  const t = row?.touches?.[touch.key];

  return (
    <Card id={`msg-${touch.key}`} className="scroll-mt-24"
      title={`${touchTitle(touch.key)}: ${touchWhat(touch.label) || STALL_TOUCH_SHORT[touch.key] || ''}`}>
      <div className="space-y-5">
        {/* Who and when */}
        <div className="space-y-2 text-[15px] text-slate-700">
          <p className="flex items-start gap-2">
            <Users size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span><span className="font-semibold text-slate-900">Who gets it:</span> {touch.who || 'not available yet'}
              {rows.length > 0 && <span className="text-slate-500"> ({plural(rows.length, 'person', 'people')} on your Mac's list, held and stopped included)</span>}
            </span>
          </p>
          <p className="flex items-start gap-2">
            <CalendarDays size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span><span className="font-semibold text-slate-900">When:</span> {win?.from ? fmtWindow(win.from, win.to) : 'no dates yet'}</span>
          </p>
          <div className="pl-7"><DayChips window={win} today={today} /></div>
          {chans.map((ch) => touch.counts?.[ch] && (
            <p key={ch} className="flex items-start gap-2">
              {ch === 'wa'
                ? <MessageCircle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-600" />
                : <Mail size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-navy-500" />}
              <span><span className="font-semibold text-slate-900">{CHANNEL_NAME[ch]}s:</span> {countsLine(touch.counts[ch]) || 'none yet'}</span>
            </p>
          ))}
          {(touch.template_note || touch.photo_note) && (
            <More summary="How these texts are written">
              <div className="space-y-1.5 rounded-xl bg-slate-50 p-3 text-[15px] text-slate-700">
                {touch.template_note && <p>{touch.template_note}</p>}
                {touch.photo_note && <p><span className="font-semibold text-slate-900">Photo: </span>{touch.photo_note}</p>}
              </div>
            </More>
          )}
        </div>

        {/* Whose message */}
        {row ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4">
            <PersonPicker label="See it for" rows={rows} value={row.row} onChange={setRowNo}
              describe={(r) => chans.map((ch) => {
                const m = r.touches[touch.key]?.[ch];
                return m ? `${CHANNEL_NAME[ch]}: ${m.state === 'planned' ? 'still to come' : (COUNT_WORDS[m.state] || m.state)}` : null;
              }).filter(Boolean).join(' · ')} />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-600">
                {row.row === example?.row && <Pill tone="navy">Example</Pill>}
                {row.tier && <TierPill tier={row.tier} />}
                {row.city && <span>{row.city}</span>}
                {row.gujarat && <span>· Gujarat</span>}
                {row.status === 'stopped' && <Pill tone="rose">Stopped</Pill>}
                {row.hold && <Pill tone="gray">Held</Pill>}
                {chans.map((ch) => t?.[ch] && <StateChip key={ch} m={t[ch]} channel={ch} today={today} />)}
              </div>
              <Button variant="ghost" size="sm" icon={UserRound} onClick={() => onOpenPerson({ row: row.row })} className="shrink-0 self-start">
                All messages to this person
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">Nobody on the list has this touch yet, so there is no text to show.</p>
        )}

        {/* The texts */}
        {row && (
          <div className={cx('grid gap-5', chans.length > 1 && 'xl:grid-cols-2')}>
            {chans.map((ch) => (
              <div key={ch} className="min-w-0">
                <h4 className="mb-2 flex items-start gap-2 text-[16px] font-semibold text-slate-900">
                  {ch === 'wa'
                    ? <MessageCircle size={18} aria-hidden="true" className="mt-[3px] shrink-0 text-emerald-600" />
                    : <Mail size={18} aria-hidden="true" className="mt-[3px] shrink-0 text-navy-500" />}
                  {CHANNEL_NAME[ch]} to {personLabel(row)}
                </h4>
                <MessageFor data={data} touchKey={touch.key} channel={ch} row={row} today={today} />
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

/** The whole "The messages" section body (inside MessagesGate). */
export default function StallMessages({ data, today, updatedAt, onOpenPerson }) {
  const touches = touchList(data);
  const rows = data.rows || [];
  const textsDay = data.today;
  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <PersonPicker label="Find a person" rows={rows} value={null}
          onChange={(rowNo) => onOpenPerson({ row: rowNo })}
          describe={(r) => (Object.keys(r.touches || {}).length ? `${plural(Object.keys(r.touches).length, 'touch', 'touches')}` : 'Nothing to send')} />
        <p className="text-sm text-slate-500">Opens every message to that person, with where each one stands.</p>
        <TextLegend />
        <p className="text-sm text-slate-500">
          Texts still to come are exactly what would go {textsDay && textsDay !== today ? `on ${fmtDay(textsDay)}` : 'today'}: the New Year and
          Uttarayan lines change by themselves on their days. Texts already sent, scheduled or made are the ones the agent wrote.
        </p>
        <Freshness at={updatedAt} />
      </div>

      {data.warnings?.length > 0 && (
        <Callout tone="warn" title="The campaign script changed after these texts were copied">
          <ul className="list-disc space-y-1 pl-5">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Callout>
      )}

      {touches.length ? touches.map((t) => (
        <TouchMessageCard key={t.key} touch={t} data={data} today={today} onOpenPerson={onOpenPerson} />
      )) : (
        <Callout tone="info" title="No touches recorded yet">The touches appear here once the campaign file lists them.</Callout>
      )}

      {data.scrubbed_texts > 0 && (
        <p className="text-sm text-slate-500">
          {plural(data.scrubbed_texts, 'text had', 'texts had')} an email address or phone number hidden before it reached this page.
        </p>
      )}
      <p className="text-sm text-slate-500">
        Copied from your Mac {fmtDate(updatedAt, { time: true, year: false, fallback: 'at a time not recorded' })}. Nothing here sends a message.
      </p>
    </div>
  );
}
