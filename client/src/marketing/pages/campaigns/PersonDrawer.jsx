// "Messages to <company>": every stall ★ touch and channel for one person, top to bottom, with
// where each stands, its date and the full text (with a Copy button), plus a link to the lead.
// READ ONLY.
import { Ban, CalendarClock, Check, ChevronRight, Clock, Hand, Mail, MessageCircle, PenLine } from 'lucide-react';
import { Button, Callout, Drawer, Empty, ErrorBox, Freshness, Loading, Pill, cx, fmtDate } from '../../ui';
import { More, TierPill } from './bits';
import { MessageFor } from './Messages';
import { StateDetail } from './MessageParts';
import { STALL_TOUCH_SHORT, fmtDay, leadsUrl, touchTitle, touchWhat } from './util';
import { CHANNEL_NAME, CHANNEL_ORDER, touchList } from './msgHelpers';

const DOT = {
  sent: { cls: 'bg-emerald-600 text-white', icon: Check },
  scheduled: { cls: 'bg-navy text-white', icon: CalendarClock },
  drafted: { cls: 'bg-amber-500 text-white', icon: PenLine },
  planned: { cls: 'bg-white text-slate-500 ring-2 ring-slate-300', icon: Clock },
  held: { cls: 'bg-slate-300 text-slate-700', icon: Hand },
  stopped: { cls: 'bg-rose-500 text-white', icon: Ban },
  skipped: { cls: 'bg-slate-200 text-slate-600', icon: Ban },
};

/** Find the person: by the row on the Mac's list, or by the app's lead id. */
export function findRow(data, target) {
  if (!data || !target) return null;
  const rows = data.rows || [];
  if (target.row !== undefined && target.row !== null) return rows.find((r) => r.row === target.row) || null;
  if (target.pid) return rows.find((r) => r.prospect_id === target.pid) || null;
  return null;
}

function Timeline({ data, row, today }) {
  const items = [];
  for (const t of touchList(data)) {
    const tt = row.touches?.[t.key];
    if (!tt) continue;
    for (const ch of CHANNEL_ORDER) if (tt[ch]) items.push({ touch: t, ch, m: tt[ch], day: tt.day });
  }
  // Touches the list file has but the touch list does not (should not happen; shown so nothing is hidden).
  for (const [k, tt] of Object.entries(row.touches || {})) {
    if (touchList(data).some((t) => t.key === k)) continue;
    for (const ch of CHANNEL_ORDER) if (tt?.[ch]) items.push({ touch: { key: k, label: touchTitle(k) }, ch, m: tt[ch], day: tt.day });
  }
  if (!items.length) {
    return (
      <Empty title="Nothing to send to this person">
        {row.hold_reason ? `Held: ${row.hold_reason}` : 'This person has no messages in the campaign.'}
      </Empty>
    );
  }
  return (
    <ol className="relative space-y-6 border-l-2 border-slate-200 pl-6" aria-label="Every message to this person, in order">
      {items.map(({ touch, ch, m, day }, i) => {
        const dot = DOT[m.state] || DOT.planned;
        const Icon = dot.icon;
        const ChIcon = ch === 'wa' ? MessageCircle : Mail;
        const first = i === 0 || items[i - 1].touch.key !== touch.key;
        return (
          <li key={`${touch.key}-${ch}`} className="relative">
            <span className={cx('absolute -left-[37px] top-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full', dot.cls)} aria-hidden="true">
              <Icon size={14} strokeWidth={2.5} />
            </span>
            <div className="space-y-2">
              <div>
                <h3 className="flex flex-wrap items-center gap-2 text-[16px] font-semibold text-slate-900">
                  <ChIcon size={17} aria-hidden="true" className={cx('shrink-0', ch === 'wa' ? 'text-emerald-600' : 'text-navy-500')} />
                  {touchTitle(touch.key)} · {CHANNEL_NAME[ch]}
                </h3>
                {first && (
                  <p className="text-sm text-slate-500">
                    {touchWhat(touch.label) || STALL_TOUCH_SHORT[touch.key] || ''}
                    {day ? ` · their day: ${fmtDay(day)}` : ''}
                  </p>
                )}
              </div>
              <StateDetail m={m} channel={ch} today={today} waitsText={data.waits_for_text} />
              {ch === 'email' && m.subject && (m.state === 'stopped' || m.state === 'held') && (
                <p className="text-[15px]"><span className="text-slate-500">Subject: </span><span className="font-semibold text-slate-900">{m.subject}</span></p>
              )}
              <More summary={ch === 'wa' ? 'The WhatsApp, word for word' : 'The email, word for word'} defaultOpen={m.state !== 'stopped' && m.state !== 'held'}>
                <MessageFor data={data} touchKey={touch.key} channel={ch} row={row} today={today} showState={false} />
              </More>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * target: { row } (the Mac list's row) or { pid, company } (the app's lead id). null = closed.
 * msgs: from useStallMessages() (already opened by the caller).
 */
export default function PersonDrawer({ target, msgs, today, onClose }) {
  const data = msgs.data;
  const row = findRow(data, target);
  const company = row?.company || target?.company || 'this person';
  const pid = row?.prospect_id || target?.pid || null;
  const waiting = msgs.opened && !data && !msgs.missing && !msgs.error;

  const facts = row ? [
    row.has_email ? 'Has an email address' : 'No email address',
    row.not_on_whatsapp ? 'Not on WhatsApp' : row.has_mobile ? 'Has a mobile number' : 'No mobile number',
    row.gujarat ? 'In Gujarat' : row.city ? `In ${row.city}` : null,
  ].filter(Boolean) : [];

  return (
    <Drawer open={!!target} onClose={onClose} title={`Messages to ${company}`}
      subtitle={row ? (
        <span className="flex flex-wrap items-center gap-2">
          <span>{row.person || 'Name not written'}</span>
          {row.tier && <TierPill tier={row.tier} />}
          {row.city && <span>· {row.city}</span>}
        </span>
      ) : 'Stall ★ campaign'}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          {pid && row?.in_app !== 'kept_out'
            ? <Button to={leadsUrl({ id: pid })} variant="secondary" iconRight={ChevronRight}>Open the lead</Button>
            : <span className="text-sm text-slate-500">{row?.in_app === 'kept_out' ? 'Kept out of the app\'s list on purpose, so there is no lead to open.' : 'Not in the app\'s list yet.'}</span>}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      )}>
      {!target ? null : waiting || msgs.loading ? (
        <Loading label="Loading this person's messages…" rows={6} />
      ) : msgs.error ? (
        <ErrorBox error={msgs.error} onRetry={msgs.reload} title="Could not load the messages" />
      ) : msgs.missing || !data ? (
        <Callout tone="warn" title="The message texts are not available yet">
          Your Mac has not sent them yet. They come with the other figures about every 30 minutes.
        </Callout>
      ) : !row ? (
        <Empty title="No messages on your Mac's list for this person">
          The stall ★ list on your Mac has no row for this lead, so there are no campaign messages to show.
        </Empty>
      ) : (
        <div className="space-y-5">
          {row.company_in_greeting && row.company_in_greeting !== row.company && (
            <p className="text-[15px] text-slate-700">
              The WhatsApp greeting names them as <span className="font-semibold text-slate-900">{row.company_in_greeting}</span>.
            </p>
          )}
          {row.status === 'stopped' && (
            <Callout tone="attention" title="Stopped: they get no more campaign messages">
              {row.stop_reason || 'Reason not recorded'}{row.stopped_at ? ` (${fmtDate(row.stopped_at, { time: !/^\d{4}-\d{2}-\d{2}$/.test(row.stopped_at), year: false })})` : ''}
            </Callout>
          )}
          {row.hold && (
            <Callout tone="warn" title="Held: nothing goes to them until the hold is cleared in a chat">
              {row.hold_reason || 'Reason not recorded'}
            </Callout>
          )}
          {facts.length > 0 && (
            <div className="flex flex-wrap gap-2">{facts.map((f) => <Pill key={f} tone="slate">{f}</Pill>)}</div>
          )}
          <Timeline data={data} row={row} today={today} />
          <Freshness at={msgs.updated_at} />
        </div>
      )}
    </Drawer>
  );
}
