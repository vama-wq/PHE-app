// "What happened": the day's timeline, newest first, with a Today / Yesterday switch and
// a filter by kind. Both choices live in the address (?day=yesterday&show=replies).
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRightLeft, Ban, Bot, ChevronDown, ChevronUp, ExternalLink, Inbox, Mail, MessageCircle, Phone,
  Reply, Send, StickyNote, UserPlus, Users,
} from 'lucide-react';
import { Button, Pill, cx, fmtNum } from '../../ui';
import { fmtTime } from './time';
import { KINDS } from './timelineData';

const PAGE = 25;
const FIRST_ROWS = 10;

const ICONS = {
  campaign: { icon: Send, cls: 'bg-navy text-white' },
  email: { icon: Mail, cls: 'bg-navy-50 text-navy-700' },
  whatsapp: { icon: MessageCircle, cls: 'bg-emerald-50 text-emerald-700' },
  call: { icon: Phone, cls: 'bg-amber-50 text-amber-700' },
  warning: { icon: AlertTriangle, cls: 'bg-accent-50 text-accent' },
  stop: { icon: Ban, cls: 'bg-rose-50 text-rose-700' },
  status: { icon: ArrowRightLeft, cls: 'bg-violet-50 text-violet-700' },
  note: { icon: StickyNote, cls: 'bg-slate-100 text-slate-600' },
  added: { icon: Users, cls: 'bg-slate-100 text-slate-600' },
  enquiry: { icon: UserPlus, cls: 'bg-blue-50 text-blue-700' },
  customer: { icon: Inbox, cls: 'bg-blue-50 text-blue-700' },
  skipped: { icon: Inbox, cls: 'bg-slate-100 text-slate-500' },
  'email-reply': { icon: Reply, cls: 'bg-violet-50 text-violet-700' },
  'wa-reply': { icon: MessageCircle, cls: 'bg-emerald-50 text-emerald-700' },
  agent: { icon: Bot, cls: 'bg-slate-100 text-navy-600' },
};
const KIND_WORD = { messages: 'Message', leads: 'Lead change', enquiries: 'Enquiry', replies: 'Reply', agents: 'Agent' };

function ItemRows({ rows, note, id }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <div id={id} className="mt-2 rounded-xl border border-slate-200 bg-slate-50/70">
      <ul className="divide-y divide-slate-200">
        {shown.map((r) => (
          <li key={r.key} className="px-3 py-2 sm:px-4">
            <div className="flex flex-wrap items-baseline gap-x-2">
              {r.to
                ? <Link to={r.to} className="break-words text-[15px] font-medium text-navy-700 hover:underline">{r.title}</Link>
                : <span className="break-words text-[15px] font-medium text-slate-900">{r.title}</span>}
              {r.at && <span className="tabular text-sm text-slate-500">{fmtTime(r.at)}</span>}
            </div>
            {r.sub && <p className="mt-0.5 break-words text-sm text-slate-600">{r.sub}</p>}
          </li>
        ))}
      </ul>
      {(rows.length > FIRST_ROWS || note) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-1.5 text-sm text-slate-500 sm:px-4">
          <span>{note}</span>
          {rows.length > FIRST_ROWS && (
            <Button variant="link" size="sm" onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${fmtNum(rows.length)}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Item({ item, last }) {
  const [open, setOpen] = useState(false);
  const rid = useId();
  const look = ICONS[item.type] || ICONS.note;
  const Icon = look.icon;
  const hasRows = Array.isArray(item.rows) && item.rows.length > 0;
  return (
    <li className="relative pb-5 pl-14 last:pb-0">
      {!last && <span className="absolute bottom-0 left-[21px] top-11 w-0.5 bg-slate-200" aria-hidden="true" />}
      <span className={cx('absolute left-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-full ring-4 ring-white', look.cls)} aria-hidden="true">
        <Icon size={19} />
      </span>
      <div className="min-w-0 pt-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-500">
          <span className="tabular font-medium text-slate-600">
            {item.at ? `${item.atPrefix ? `${item.atPrefix} ` : ''}${fmtTime(item.at)}` : 'Time not recorded'}
          </span>
          <span aria-hidden="true">·</span>
          <span>{KIND_WORD[item.kind] || 'Event'}</span>
          {item.by && <><span aria-hidden="true">·</span><span>by {item.by}</span></>}
        </div>
        <h3 className="mt-0.5 break-words text-[16px] font-semibold leading-snug text-slate-900">
          {item.to && !hasRows
            ? <Link to={item.to} className="hover:text-navy-700 hover:underline">{item.title}</Link>
            : item.title}
        </h3>
        {item.detail && <p className="mt-0.5 break-words text-[15px] leading-relaxed text-slate-600">{item.detail}</p>}
        {item.extra && <p className="mt-1 break-words text-sm text-slate-500">{item.extra}</p>}
        {item.untilAt && <p className="mt-1 text-sm text-slate-500">Worked until {fmtTime(item.untilAt)}.</p>}
        {(item.badge || hasRows || item.href || (item.to && hasRows)) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {item.badge && <Pill tone="red">{item.badge}</Pill>}
            {hasRows && (
              <Button variant="ghost" size="sm" icon={open ? ChevronUp : ChevronDown}
                aria-expanded={open} aria-controls={rid} onClick={() => setOpen((v) => !v)}>
                {open ? 'Hide the names' : `Show the ${item.rows.length === 1 ? 'name' : `${fmtNum(item.rows.length)} names`}`}
              </Button>
            )}
            {item.to && hasRows && <Button variant="link" size="sm" to={item.to}>Open</Button>}
            {item.href && (
              <Button variant="link" size="sm" href={item.href} iconRight={ExternalLink}>Open in Gmail</Button>
            )}
          </div>
        )}
        {hasRows && open && <ItemRows rows={item.rows} note={item.rowsNote} id={rid} />}
      </div>
    </li>
  );
}

/** Today / Yesterday switch (two buttons). */
export function DaySwitch({ value, onChange }) {
  const opts = [{ id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }];
  return (
    <div role="group" aria-label="Which day" className="inline-flex rounded-xl bg-slate-100 p-1">
      {opts.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={cx('min-h-[44px] rounded-lg px-4 text-[15px] font-semibold transition',
            value === o.id ? 'bg-white text-navy shadow-sm' : 'text-slate-600 hover:text-slate-900')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Filter chips by kind, with counts. */
export function KindFilter({ value, onChange, counts }) {
  const box = useRef(null);
  // On a phone the chips scroll sideways: keep the chosen one in view (e.g. after a reload with ?show=replies).
  useEffect(() => {
    const el = box.current?.querySelector('[aria-pressed="true"]');
    if (!el || !box.current) return;
    const b = box.current;
    if (el.offsetLeft < b.scrollLeft || el.offsetLeft + el.offsetWidth > b.scrollLeft + b.clientWidth) {
      b.scrollLeft = Math.max(0, el.offsetLeft - 16);
    }
  }, [value]);
  return (
    <div ref={box} className="-mx-4 overflow-x-auto px-4 scrollbar-thin sm:mx-0 sm:px-0">
      <div role="group" aria-label="Show" className="flex gap-2 pb-1 sm:flex-wrap">
        {KINDS.map((k) => {
          const on = value === k.id;
          return (
            <button key={k.id} type="button" aria-pressed={on} onClick={() => onChange(k.id)}
              className={cx('inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-4 text-[15px] font-semibold ring-1 ring-inset transition',
                on ? 'bg-navy text-white ring-navy' : 'bg-white text-slate-700 ring-slate-300 hover:ring-slate-400')}>
              {k.label}
              <span className={cx('tabular rounded-full px-2 text-[13px] leading-5', on ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                {fmtNum(counts?.[k.id] ?? 0)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The list itself. items: already filtered. */
export function TimelineList({ items, emptyText }) {
  const [limit, setLimit] = useState(PAGE);
  const shown = items.slice(0, limit);
  if (!items.length) {
    return <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-6 text-center text-[15px] text-slate-500">{emptyText}</p>;
  }
  return (
    <div>
      <ol aria-label="Timeline, newest first">
        {shown.map((it, i) => <Item key={it.key} item={it} last={i === shown.length - 1} />)}
      </ol>
      {items.length > limit && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-slate-500">
          <span>Showing {fmtNum(shown.length)} of {fmtNum(items.length)}</span>
          <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
            Show {fmtNum(Math.min(PAGE, items.length - limit))} more
          </Button>
        </div>
      )}
    </div>
  );
}
