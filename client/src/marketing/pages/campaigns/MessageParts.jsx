// Pieces for showing stall ★ messages word for word: the text with its bold words, links and the
// parts written for that person; a chip for where a message stands; the photo; the person picker.
// READ ONLY: the only button that does anything is Copy.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Ban, CalendarClock, Check, ChevronDown, Clock, Hand, Image as ImageIcon, Mail, MessageCircle, PenLine, X,
} from 'lucide-react';
import { CopyButton, Pill, SearchBox, cx, fmtDate, fmtNum } from '../../ui';
import { TierPill } from './bits';
import { fmtDay, fmtShort } from './util';
import { CHANNEL_NAME, MSG_STATES, isOverdue, istDay, rowMatches } from './msgHelpers';

const URL_RE = /https?:\/\/[^\s]+/g;

/**
 * A message's text. kind 'email': bold = the phrases the email shows in bold. kind 'wa': WhatsApp's own
 * *bold* stars are shown as bold. ranges = [{ s, e }] parts written for this person (soft highlight).
 */
export function MessageText({ text, kind = 'email', bold = [], ranges = [], className }) {
  const nodes = useMemo(() => {
    const s = String(text || '');
    const n = s.length;
    const hl = new Uint8Array(n); const bd = new Uint8Array(n); const hide = new Uint8Array(n);
    const link = new Int32Array(n).fill(-1);
    for (const r of ranges || []) for (let i = Math.max(0, r.s); i < Math.min(n, r.e); i += 1) if (s[i] !== '\n') hl[i] = 1;
    if (kind === 'wa') {
      const re = /\*([^*\n]+?)\*/g;
      let m;
      while ((m = re.exec(s)) !== null) {
        hide[m.index] = 1; hide[m.index + m[0].length - 1] = 1;
        for (let i = m.index + 1; i < m.index + m[0].length - 1; i += 1) bd[i] = 1;
      }
    } else {
      for (const phrase of bold || []) {
        if (!phrase) continue;
        let at = s.indexOf(phrase);
        while (at !== -1) {
          for (let i = at; i < at + phrase.length; i += 1) bd[i] = 1;
          at = s.indexOf(phrase, at + phrase.length);
        }
      }
    }
    const urls = [];
    URL_RE.lastIndex = 0;
    let u;
    while ((u = URL_RE.exec(s)) !== null) {
      let end = u.index + u[0].length;
      while (end > u.index && /[.,;:!?)]/.test(s[end - 1])) end -= 1;   // a full stop after a link is not part of it
      urls.push(s.slice(u.index, end));
      for (let i = u.index; i < end; i += 1) link[i] = urls.length - 1;
    }
    const out = [];
    let i = 0;
    while (i < n) {
      if (hide[i]) { i += 1; continue; }
      let j = i + 1;
      while (j < n && !hide[j] && hl[j] === hl[i] && bd[j] === bd[i] && link[j] === link[i]) j += 1;
      let node = s.slice(i, j);
      if (hl[i]) node = <mark className="rounded-sm bg-amber-100 px-0.5 text-inherit ring-1 ring-inset ring-amber-200/70">{node}</mark>;
      if (bd[i]) node = <strong className="font-semibold text-slate-900">{node}</strong>;
      if (link[i] >= 0) {
        node = (
          <a href={urls[link[i]]} target="_blank" rel="noopener noreferrer"
            className="break-all text-navy-600 underline underline-offset-2 hover:text-navy-800">{node}</a>
        );
      }
      out.push(<span key={i}>{node}</span>);
      i = j;
    }
    return out;
  }, [text, kind, bold, ranges]);
  return <div className={cx('whitespace-pre-wrap break-words text-[15px] leading-relaxed text-slate-800', className)}>{nodes}</div>;
}

/** What the soft highlight and the bold mean. */
export function TextLegend({ className }) {
  return (
    <ul className={cx('flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600', className)} aria-label="How the texts are marked">
      <li className="inline-flex items-center gap-2">
        <mark className="rounded-sm bg-amber-100 px-1 text-slate-800 ring-1 ring-inset ring-amber-200/70">Soft yellow</mark>
        Written for this person: their name, company, machines, the elements offered
      </li>
      <li className="inline-flex items-center gap-2">
        <strong className="font-semibold text-slate-900">Bold</strong> Shown in bold in the email or WhatsApp
      </li>
    </ul>
  );
}

// ── Where a message stands ──────────────────────────────────────────────────
const STATE_ICONS = { sent: Check, scheduled: CalendarClock, drafted: PenLine, planned: Clock, held: Hand, stopped: Ban, skipped: Ban };

/**
 * Short words for where a message stands, with its date: "Sent 30 Dec", "Scheduled 4 Jan, 10:30 am",
 * "About 21 Jan", "From 11 Jan", "Overdue since 30 Dec", "No day yet", "Stopped", "Held".
 * long: true adds the time and more words.
 */
export function stateWords(m, today, { long = false } = {}) {
  if (!m) return { label: 'Not in their plan', tone: 'gray' };
  const st = MSG_STATES[m.state] || { name: m.state, tone: 'slate' };
  const day = istDay(m.at);
  switch (m.state) {
    case 'sent':
      return { label: long ? `Sent ${fmtDate(m.at, { time: !/^\d{4}-\d{2}-\d{2}$/.test(m.at || ''), year: false })}` : `Sent ${fmtShort(day)}`, tone: 'green' };
    case 'scheduled':
      if (m.confirm_pending) {
        return { label: long ? `Scheduled for ${fmtDate(m.at, { time: true, year: false })}: the time has passed, not seen in Sent yet` : `Due ${fmtShort(day)}, not seen in Sent`, tone: 'amber' };
      }
      return { label: long ? `Scheduled in Gmail for ${fmtDate(m.at, { time: true, weekday: true, year: false })}` : `Scheduled ${fmtShort(day)}`, tone: 'navy' };
    case 'drafted':
      return { label: long ? `Made${day ? ` on ${fmtShort(day)}` : ''}, not seen in Sent yet` : `Made${day ? ` ${fmtShort(day)}` : ''}, not sent`, tone: 'amber' };
    case 'planned':
      if (!m.at) return { label: 'No day yet', tone: 'slate' };
      if (isOverdue(m, today)) return { label: `Overdue since ${fmtShort(day)}`, tone: 'red' };
      if (m.at_kind === 'estimate') return { label: long ? `Planned for about ${fmtDay(day)} (an estimate)` : `About ${fmtShort(day)}`, tone: 'slate' };
      if (m.at_kind === 'window') return { label: long ? `From ${fmtDay(day)}, the start of this touch's days` : `From ${fmtShort(day)}`, tone: 'slate' };
      return { label: long ? `Planned for ${fmtDay(day)}${day === today ? ' (today)' : ''}` : `Planned ${fmtShort(day)}`, tone: 'slate' };
    default:
      return { label: st.name, tone: st.tone };
  }
}

/** One message's state as a chip with its channel icon. */
export function StateChip({ m, channel, today, long = false, showChannel = true, className }) {
  const w = stateWords(m, today, { long });
  const ChIcon = channel === 'wa' ? MessageCircle : Mail;
  const StIcon = STATE_ICONS[m?.state] || Clock;
  const title = `${CHANNEL_NAME[channel] || ''}: ${w.label}${m?.why ? `. ${m.why}` : ''}`;
  return (
    <Pill tone={w.tone} icon={showChannel ? ChIcon : StIcon} title={title} className={className}>
      <span className="sr-only">{CHANNEL_NAME[channel]}: </span>{w.label}
    </Pill>
  );
}

// Same colours as ui.jsx's Pill, for a label that may wrap onto two lines on a phone.
const BADGE_TONES = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  navy: 'bg-navy-50 text-navy-700 ring-navy-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-accent-50 text-accent-800 ring-accent-200',
  rose: 'bg-rose-50 text-rose-800 ring-rose-200',
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  gray: 'bg-slate-50 text-slate-500 ring-slate-200',
};

/** A message's state in full words ("Scheduled in Gmail for Mon 4 Jan, 10:30 am"); wraps on a phone. */
export function StateBadge({ m, channel, today }) {
  const w = stateWords(m, today, { long: true });
  const ChIcon = channel === 'wa' ? MessageCircle : Mail;
  return (
    <span className={cx('inline-flex max-w-full items-start gap-1.5 rounded-xl px-2.5 py-1 text-[14px] font-semibold leading-snug ring-1 ring-inset',
      BADGE_TONES[w.tone] || BADGE_TONES.slate)}>
      <ChIcon size={15} aria-hidden="true" className="mt-[2px] shrink-0" />
      <span><span className="sr-only">{CHANNEL_NAME[channel]}: </span>{w.label}</span>
    </span>
  );
}

/** Everything known about where a message stands: the chip, why, and what it waits for. */
export function StateDetail({ m, channel, today, waitsText = {}, className }) {
  if (!m) return null;
  const waits = (m.waits_for || []).map((c) => waitsText[c] || c);
  return (
    <div className={cx('space-y-1', className)}>
      <StateBadge m={m} channel={channel} today={today} />
      {m.why && <p className="text-sm text-slate-600">{m.state === 'planned' ? m.why : `Why: ${m.why}`}</p>}
      {m.state === 'stopped' && m.at && <p className="text-sm text-slate-500">Stopped {fmtDate(m.at, { time: !/^\d{4}-\d{2}-\d{2}$/.test(m.at), year: false })}</p>}
      {waits.length > 0 && (
        <ul className="space-y-0.5 text-sm text-amber-800">
          {waits.map((w) => <li key={w} className="flex items-start gap-1.5"><Clock size={14} aria-hidden="true" className="mt-[3px] shrink-0" />{w}</li>)}
        </ul>
      )}
      {m.gmail_draft && (
        <p className="text-sm font-medium text-accent-800">
          Its Gmail draft is still in your Gmail
          {m.gmail_draft.scheduled_for ? `, scheduled for ${fmtDate(m.gmail_draft.scheduled_for, { time: true, year: false })}` : ''}
          {m.gmail_draft.made ? ` (made ${fmtShort(m.gmail_draft.made)})` : ''}. If it should not go, remove it in Gmail.
        </p>
      )}
    </div>
  );
}

// ── Photo ───────────────────────────────────────────────────────────────────
// A small picture carried inside the data (a campaign month's photos): base64 JPEG/PNG/WebP/GIF only.
const DATA_THUMB = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * The photo sent with a message: a thumbnail when it is a web address (or when photos[file].thumb holds a
 * small base64 picture, as a campaign month's plan does), else its name.
 */
export function PhotoLine({ file, photos, none = 'No photo: text only.', className }) {
  if (!file) return <p className={cx('flex items-center gap-2 text-sm text-slate-500', className)}><ImageIcon size={16} aria-hidden="true" />{none}</p>;
  const info = photos?.[file];
  const thumb = /^https?:\/\//i.test(file) ? file : (typeof info?.thumb === 'string' && DATA_THUMB.test(info.thumb) ? info.thumb : '');
  if (thumb) {
    const big = thumb !== file;
    return (
      <div className={cx('flex items-center gap-3', className)}>
        <img src={thumb} alt={info?.label || 'Photo sent with this message'} loading="lazy"
          className={cx('rounded-lg object-cover ring-1 ring-slate-200', big ? 'h-28 w-28' : 'h-20 w-20')} />
        <span className="min-w-0 break-all text-sm text-slate-600">
          {big && <span className="block font-semibold text-slate-900">Photo attached</span>}
          {info?.label || 'Photo'}
        </span>
      </div>
    );
  }
  return (
    <p className={cx('flex flex-wrap items-center gap-2 text-sm text-slate-700', className)}>
      <ImageIcon size={16} aria-hidden="true" className="shrink-0 text-slate-400" />
      <span><span className="font-semibold text-slate-900">Photo:</span> {info?.label || file}</span>
      {info && !info.ready && <Pill tone="amber">Not made yet</Pill>}
      {info?.label && info.label !== file && <span className="break-all text-[13px] text-slate-400">{file}</span>}
    </p>
  );
}

// ── One message, word for word ──────────────────────────────────────────────
export function EmailBox({ m, photos, ranges, today, waitsText, showState = true }) {
  const copy = `Subject: ${m.subject || ''}\n\n${m.body_text || ''}`;
  return (
    <div className="space-y-3">
      {showState && <StateDetail m={m} channel="email" today={today} waitsText={waitsText} />}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-2 border-b border-slate-100 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:px-4">
          <div className="min-w-0 text-[15px]">
            <span className="text-slate-500">Subject: </span>
            <span className="font-semibold text-slate-900">{m.subject || 'not available yet'}</span>
          </div>
          <CopyButton text={copy} label="Copy" className="shrink-0 self-start" />
        </div>
        <div className="px-3 py-3 sm:px-4">
          {m.body_text ? <MessageText text={m.body_text} kind="email" bold={m.bold} ranges={ranges} />
            : <p className="text-[15px] text-slate-500">The text is not available yet.</p>}
          <p className="mt-3 border-t border-dashed border-slate-200 pt-2 text-sm text-slate-400">Your Gmail signature is added here.</p>
        </div>
      </div>
      <PhotoLine file={m.photo} photos={photos} none="No photo attached." />
    </div>
  );
}

export function WaBox({ m, photos, ranges, today, waitsText, showState = true, note }) {
  return (
    <div className="space-y-3">
      {showState && <StateDetail m={m} channel="wa" today={today} waitsText={waitsText} />}
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/60">
        <div className="flex items-center justify-between gap-2 border-b border-emerald-100 px-3 py-2 sm:px-4">
          <span className="text-sm text-emerald-900">
            {m.exact ? 'Exactly what would go if sent today' : 'The text stored for its send day'}
          </span>
          <CopyButton text={m.text || ''} label="Copy" className="shrink-0" />
        </div>
        <div className="px-3 py-3 sm:px-4">
          {m.text ? <MessageText text={m.text} kind="wa" ranges={ranges} />
            : <p className="text-[15px] text-slate-500">The text is not available yet.</p>}
        </div>
      </div>
      {note && <p className="text-sm font-medium text-amber-800">{note}</p>}
      <PhotoLine file={m.photo} photos={photos} none="No photo: text only." />
      {m.photo && <p className="text-sm text-slate-500">The photo goes with the text as its caption, in one message.</p>}
      {!m.exact && (
        <p className="text-sm text-slate-500">
          The exact greeting that went out is not recorded: on 31 Dec one went out with the card's brand name instead of the company name.
        </p>
      )}
    </div>
  );
}

/** Why a person has no message on a channel for this touch. */
export function noMessageWhy(row, channel) {
  if (channel === 'email') return row?.has_email === false ? 'No email for this person: there is no email address.' : 'No email in this touch for this person.';
  if (row?.not_on_whatsapp) return 'No WhatsApp: this number is not on WhatsApp.';
  if (row?.has_mobile === false) return 'No WhatsApp for this person: there is no mobile number.';
  return 'No WhatsApp in this touch for this person.';
}

// ── Person picker ───────────────────────────────────────────────────────────
/** "A. Sample · Example Industries" */
export const personLabel = (r) => [r?.person || 'Name not written', r?.company].filter(Boolean).join(' · ');

/**
 * Pick one person from `rows` with a search. Opens as a panel under the button (fits a phone).
 *   <PersonPicker label="See it for" rows={rows} value={rowNo} onChange={setRowNo} describe={(r) => '…'} />
 */
export function PersonPicker({ label = 'See it for', rows, value, onChange, describe, placeholder = 'Search company, person or city', className }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const wrap = useRef(null);
  const listId = useId();
  const current = rows.find((r) => r.row === value) || null;
  const matches = useMemo(() => rows.filter((r) => rowMatches(r, q)), [rows, q]);
  const LIMIT = 60;

  useEffect(() => {
    if (!open) { setQ(''); return undefined; }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    const onDown = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [open]);

  const choose = (r) => { onChange(r.row); setOpen(false); setQ(''); };

  return (
    <div ref={wrap} className={cx('relative', className)}>
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <span className="shrink-0 text-sm font-semibold text-slate-600">{label}:</span>
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}
          className="flex min-h-[44px] w-full min-w-0 items-center justify-between gap-2 rounded-xl bg-white px-3 text-left text-[15px] text-slate-900 shadow-sm ring-1 ring-inset ring-slate-300 hover:ring-slate-400 sm:max-w-lg">
          <span className="min-w-0 truncate">
            {current ? <><span className="font-semibold">{current.person || 'Name not written'}</span><span className="text-slate-500"> · {current.company}</span></> : 'Pick a person'}
          </span>
          <ChevronDown size={18} aria-hidden="true" className={cx('shrink-0 text-slate-400 transition', open && 'rotate-180')} />
        </button>
      </div>
      {open && (
        <div id={listId} className="mkt-pop relative z-30 mt-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl sm:absolute sm:left-0 sm:right-0 sm:max-w-xl">
          <div className="flex items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder={placeholder} label={`Search: ${label}`} autoFocus className="min-w-0 flex-1"
              onSubmit={() => { if (matches.length === 1) choose(matches[0]); }} />
            <button type="button" onClick={() => setOpen(false)} aria-label="Close the list"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <p className="mt-2 text-sm text-slate-500" aria-live="polite">
            {matches.length ? `${fmtNum(matches.length)} ${matches.length === 1 ? 'person' : 'people'}${matches.length > LIMIT ? `, the first ${LIMIT} shown: type to narrow down` : ''}` : 'Nobody matches. Try fewer letters.'}
          </p>
          <ul className="mt-1 max-h-80 overflow-y-auto overscroll-contain scrollbar-thin" role="listbox" aria-label={label}>
            {matches.slice(0, LIMIT).map((r) => (
              <li key={r.row} role="option" aria-selected={r.row === value}>
                <button type="button" onClick={() => choose(r)}
                  className={cx('flex min-h-[44px] w-full flex-col items-start justify-center gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-navy-50',
                    r.row === value && 'bg-navy-50')}>
                  <span className="flex w-full flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold text-slate-900">{r.person || 'Name not written'}</span>
                    {r.tier && <TierPill tier={r.tier} />}
                    {r.status === 'stopped' && <Pill tone="rose">Stopped</Pill>}
                    {r.hold && <Pill tone="gray">Held</Pill>}
                  </span>
                  <span className="text-sm text-slate-600">{r.company}{r.city ? ` · ${r.city}` : ''}</span>
                  {describe && <span className="text-[13px] text-slate-500">{describe(r)}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
