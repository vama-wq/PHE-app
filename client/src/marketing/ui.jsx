// Shared kit for the marketing dashboard. Every page builds from these pieces so the
// whole dashboard looks and behaves the same.
//
// Colours (tailwind.marketing.config.js): navy (#000072, primary), accent (#e60000, ONLY
// for what needs the owner), slate for text, Tailwind's green / amber / sky / violet for
// states. Type: page title 28–32px, body 15–16px, nothing under 12px (text-xs = 12px is
// the floor). Every tap target is at least 44px high. Icons: lucide-react, no emoji.
//
// Layout      Page, Section, Card, StatGrid, Stat, KeyValue
// Labels      Pill, StatusPill, InfoTip
// States      Loading, ErrorBox, Empty, Callout, Freshness, ProgressBar
// Data        DataTable, Tabs, SearchBox
// Overlays    Drawer, Dialog, ToastProvider + useToast
// Actions     Button, CopyButton
// Helpers     cx, fmtDate, fmtRel, fmtNum, plural, istToday, toDate, useNow, useQueryParam

import {
  Children, createContext, forwardRef, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, ChevronsUpDown, Clock, Copy, Inbox,
  Info, Loader2, RefreshCw, Search, X,
} from 'lucide-react';
import { errorText } from './api';
import { statusName, statusTone, statusWhat } from './labels';

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Join class names, skipping empty ones. */
export const cx = (...parts) => parts.filter(Boolean).join(' ');

const TZ = 'Asia/Kolkata';
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
export const NOT_AVAILABLE = 'not available yet';

/**
 * Any date-ish value → Date (or null). A plain 'YYYY-MM-DD' is a calendar day in India,
 * so it is read as noon IST and never slips to the day before.
 */
export function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' && DAY_ONLY.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 6, 30));
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Today's date in India as 'YYYY-MM-DD'. */
export const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const istDayOf = (d) => d.toLocaleDateString('en-CA', { timeZone: TZ });
const dayNumber = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };

/**
 * '31 Dec 2026'. Options: { time: true } → '31 Dec 2026, 2:30 pm'; { weekday: true } → 'Thu, 31 Dec 2026';
 * { year: false } → '31 Dec'. Shown in India time. Missing → 'not available yet' (or opts.fallback).
 */
export function fmtDate(value, { time = false, weekday = false, year = true, fallback = NOT_AVAILABLE } = {}) {
  const d = toDate(value);
  if (!d) return fallback;
  const opts = { timeZone: TZ, day: 'numeric', month: 'short' };
  if (year) opts.year = 'numeric';
  if (weekday) opts.weekday = 'short';
  if (time && !(typeof value === 'string' && DAY_ONLY.test(value))) {
    opts.hour = 'numeric'; opts.minute = '2-digit'; opts.hour12 = true;
  }
  return d.toLocaleString('en-GB', opts);
}

/**
 * Relative time in plain words: 'just now', '5 minutes ago', '3 hours ago', 'yesterday', '4 days ago',
 * 'in 2 hours', 'tomorrow'. Older than a week → the date. A plain 'YYYY-MM-DD' is compared by day:
 * 'today', 'tomorrow', 'in 3 days'.
 */
export function fmtRel(value, { now = Date.now(), fallback = NOT_AVAILABLE } = {}) {
  const d = toDate(value);
  if (!d) return fallback;
  const days = dayNumber(istDayOf(d)) - dayNumber(istDayOf(new Date(now)));
  if (typeof value === 'string' && DAY_ONLY.test(value)) {
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days === -1) return 'yesterday';
    if (days > 1 && days <= 14) return `in ${days} days`;
    if (days < -1 && days >= -14) return `${-days} days ago`;
    return fmtDate(value);
  }
  const diff = d.getTime() - now;
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  const hours = Math.round(abs / 3600000);
  const word = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (abs < 60000) return 'just now';
  if (mins < 60) return diff < 0 ? `${word(mins, 'minute')} ago` : `in ${word(mins, 'minute')}`;
  if (hours < 24 && Math.abs(days) <= 1 && (days === 0 || hours < 12)) {
    return diff < 0 ? `${word(hours, 'hour')} ago` : `in ${word(hours, 'hour')}`;
  }
  if (days === -1) return 'yesterday';
  if (days === 1) return 'tomorrow';
  if (days < 0 && days >= -7) return `${-days} days ago`;
  if (days > 0 && days <= 7) return `in ${days} days`;
  return fmtDate(d);
}

const NUM = new Intl.NumberFormat('en-IN');
/** 1234567 → '12,34,567' (Indian grouping). Missing → 'not available yet' (or opts.fallback, e.g. '—' in tables). */
export function fmtNum(value, { fallback = NOT_AVAILABLE, decimals } = {}) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return fallback;
  const n = Number(value);
  if (decimals !== undefined) {
    return new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(n);
  }
  return NUM.format(n);
}

/** plural(1, 'lead') → '1 lead'; plural(3, 'lead') → '3 leads'; plural(2, 'reply', 'replies'). */
export const plural = (n, one, many) => `${fmtNum(n, { fallback: '0' })} ${Number(n) === 1 ? one : (many || `${one}s`)}`;

/** Re-render every `ms` (default a minute) so 'Updated 5 minutes ago' stays true. Returns Date.now(). */
export function useNow(ms = 60000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * Keep a value in the address bar (?name=value) so a filter or tab survives reload and the Back button:
 *   const [tab, setTab] = useQueryParam('tab', 'all');
 * Setting the default value (or '') removes it from the address.
 */
export function useQueryParam(name, defaultValue = '') {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) ?? defaultValue;
  const setValue = useCallback((next) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === undefined || next === null || next === '' || next === defaultValue) p.delete(name);
      else p.set(name, String(next));
      return p;
    }, { replace: true });
  }, [name, defaultValue, setParams]);
  return [value, setValue];
}

// ── Layout ──────────────────────────────────────────────────────────────────

/**
 * One page. `what` is the one line under the title that says what the page shows.
 *   <Page title="Leads" what="Everyone who wrote to PHE and every lead on a list." actions={<Button…/>}>
 */
export function Page({ title, what, actions, children, className }) {
  useEffect(() => {
    document.title = title ? `${title} · PHE Marketing` : 'PHE Marketing';
  }, [title]);
  return (
    <div className={cx('mx-auto w-full max-w-page px-4 pb-16 pt-5 sm:px-6 lg:px-8 lg:pt-8', className)}>
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold leading-tight tracking-tight text-navy sm:text-[32px]">{title}</h1>
          {what && <p className="mt-1.5 max-w-3xl text-base text-slate-600">{what}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="space-y-10">{children}</div>
    </div>
  );
}

/**
 * A titled part of a page. Starts with one line saying what it shows.
 *   <Section title="New enquiries" what="People who contacted PHE in the last 7 days." info="…">
 */
export function Section({ title, what, info, actions, children, id, className }) {
  const hid = useId();
  return (
    <section id={id} aria-labelledby={title ? hid : undefined} className={cx('scroll-mt-24', className)}>
      {(title || actions) && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            {title && (
              <h2 id={hid} className="flex items-center gap-1 text-[21px] font-semibold leading-snug text-slate-900">
                <span>{title}</span>
                {info && <InfoTip title={typeof title === 'string' ? title : undefined}>{info}</InfoTip>}
              </h2>
            )}
            {what && <p className="mt-1 max-w-3xl text-[15px] text-slate-600">{what}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

const CARD_TONES = {
  default: 'bg-white border border-slate-200',
  attention: 'bg-white border border-accent-200 border-l-4 border-l-accent',
  navy: 'bg-navy text-white border border-navy',
  muted: 'bg-slate-100/70 border border-slate-200',
  ok: 'bg-white border border-emerald-200 border-l-4 border-l-emerald-500',
  warn: 'bg-white border border-amber-200 border-l-4 border-l-amber-500',
};

/**
 * A box with a title that states the point ("3 emails bounced", not "Bounces").
 * tone: default | attention (red edge: needs her) | warn | ok | muted | navy.
 *   <Card title="Waiting for your OK" what="Social weeks the agent wrote." info="…" footer={<Freshness …/>}>
 */
export function Card({ title, what, info, actions, footer, tone = 'default', children, className, bodyClassName, id }) {
  const hid = useId();
  const dark = tone === 'navy';
  return (
    <div id={id} className={cx('rounded-2xl shadow-sm', CARD_TONES[tone] || CARD_TONES.default, className)}
      role={title ? 'group' : undefined} aria-labelledby={title ? hid : undefined}>
      {(title || actions) && (
        <div className="flex flex-col gap-2 px-4 pt-4 sm:flex-row sm:items-start sm:justify-between sm:px-5 sm:pt-5">
          <div className="min-w-0">
            {title && (
              <h3 id={hid} className={cx('flex items-center gap-1 text-[17px] font-semibold leading-snug', dark ? 'text-white' : 'text-slate-900')}>
                <span>{title}</span>
                {info && <InfoTip title={typeof title === 'string' ? title : undefined} dark={dark}>{info}</InfoTip>}
              </h3>
            )}
            {what && <p className={cx('mt-0.5 text-[15px]', dark ? 'text-navy-100' : 'text-slate-600')}>{what}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cx('px-4 py-4 sm:px-5', bodyClassName)}>{children}</div>
      {footer && (
        <div className={cx('border-t px-4 py-3 sm:px-5', dark ? 'border-navy-600' : 'border-slate-100')}>{footer}</div>
      )}
    </div>
  );
}

/** Grid for Stat boxes: 2 across on phones, up to `cols` (default 4) on desktop. */
export function StatGrid({ children, cols = 4, className }) {
  const lg = { 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4', 5: 'lg:grid-cols-5', 6: 'lg:grid-cols-6' }[cols] || 'lg:grid-cols-4';
  return <div className={cx('grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-4', lg, className)}>{children}</div>;
}

const STAT_VALUE_TONES = {
  navy: 'text-navy', accent: 'text-accent', green: 'text-emerald-700', amber: 'text-amber-700', slate: 'text-slate-800',
};

/**
 * A big number with its meaning. Clickable when `to` (a dashboard route, e.g. '/leads?status=replied')
 * or `onClick` is given. value null/undefined → 'Not available yet' (never a made-up 0).
 *   <Stat value={312} label="Google clicks" meaning="in the last 28 days" to="/website" />
 * tone: navy (default) | accent (needs her) | green | amber | slate. cta: the link words (default 'See the list').
 */
export function Stat({ value, label, meaning, to, onClick, tone = 'navy', info, suffix, cta = 'See the list', className }) {
  const missing = value === null || value === undefined || value === '';
  const shown = missing ? null : (typeof value === 'number' ? fmtNum(value) : value);
  const clickable = !!(to || onClick);
  const inner = (
    <>
      <div className={cx('tabular text-[30px] font-bold leading-none tracking-tight', STAT_VALUE_TONES[tone] || STAT_VALUE_TONES.navy)}>
        {missing ? <span className="text-base font-medium tracking-normal text-slate-500">Not available yet</span> : shown}
        {!missing && suffix && <span className="ml-1 text-lg font-semibold text-slate-500">{suffix}</span>}
      </div>
      <div className="mt-2 text-[15px] font-semibold leading-snug text-slate-800">{label}</div>
      {meaning && <div className="mt-0.5 text-sm leading-snug text-slate-500">{meaning}</div>}
      {clickable && (
        <div className="mt-2 inline-flex items-center gap-0.5 text-sm font-medium text-navy-600 group-hover:underline">
          {cta} <ChevronRight size={16} aria-hidden="true" />
        </div>
      )}
    </>
  );
  const box = cx(
    'group block h-full rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm sm:p-5',
    clickable && 'transition hover:border-navy-300 hover:shadow-md focus-visible:ring-2 focus-visible:ring-navy-400',
    info && 'pr-11',
  );
  let body;
  if (to) body = <Link to={to} className={box}>{inner}</Link>;
  else if (onClick) body = <button type="button" onClick={onClick} className={cx(box, 'w-full')}>{inner}</button>;
  else body = <div className={box}>{inner}</div>;
  return (
    <div className={cx('relative', className)}>
      {body}
      {info && <span className="absolute right-2 top-2"><InfoTip title={typeof label === 'string' ? label : undefined} align="right">{info}</InfoTip></span>}
    </div>
  );
}

/** Label / value list for drawers and detail boxes. items: [[label, value], …]; empty values are skipped. */
export function KeyValue({ items, className }) {
  const rows = (items || []).filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false);
  return (
    <dl className={cx('grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[minmax(8rem,auto)_1fr]', className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">{k}</dt>
          <dd className="-mt-2 break-words text-[15px] text-slate-900 sm:mt-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Labels ──────────────────────────────────────────────────────────────────

const PILL_TONES = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  gray: 'bg-slate-50 text-slate-500 ring-slate-200',
  navy: 'bg-navy-50 text-navy-700 ring-navy-200',
  red: 'bg-accent-50 text-accent-800 ring-accent-200',
  accent: 'bg-accent-50 text-accent-800 ring-accent-200',
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  orange: 'bg-orange-50 text-orange-800 ring-orange-200',
  blue: 'bg-blue-50 text-blue-800 ring-blue-200',
  sky: 'bg-sky-50 text-sky-800 ring-sky-200',
  violet: 'bg-violet-50 text-violet-800 ring-violet-200',
  rose: 'bg-rose-50 text-rose-800 ring-rose-200',
  solidNavy: 'bg-navy text-white ring-navy',
  solidRed: 'bg-accent text-white ring-accent',
};
export const PILL_TONE_NAMES = Object.keys(PILL_TONES);

/** Small rounded label. tone: slate | gray | navy | red | green | amber | orange | blue | sky | violet | rose | solidNavy | solidRed. */
export function Pill({ tone = 'slate', icon: Icon, children, title, className }) {
  return (
    <span title={title}
      className={cx('inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-semibold leading-5 ring-1 ring-inset',
        PILL_TONES[tone] || PILL_TONES.slate, className)}>
      {Icon && <Icon size={14} aria-hidden="true" className="shrink-0" />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A lead's status in plain words with its colour (from labels.js). */
export function StatusPill({ status, className }) {
  return <Pill tone={statusTone(status)} title={statusWhat(status)} className={className}>{statusName(status)}</Pill>;
}

/**
 * "What is this?" — a small (i) button that opens 1–3 plain sentences. On phones it opens as a sheet
 * at the bottom of the screen; on wider screens beside the button. Escape or a tap outside closes it.
 *   <InfoTip title="Touch">A touch is one message to a lead…</InfoTip>
 */
export function InfoTip({ children, title, label = 'What is this?', align = 'left', dark = false }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span ref={wrap} className="relative inline-flex align-middle font-normal">
      <button type="button" aria-expanded={open} aria-controls={id}
        aria-label={title ? `${label} ${title}` : label} title={label}
        onClick={() => setOpen((v) => !v)}
        className={cx('-my-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition',
          dark ? 'text-navy-200 hover:bg-white/10 hover:text-white' : 'text-slate-400 hover:bg-navy-50 hover:text-navy')}>
        <Info size={18} aria-hidden="true" />
      </button>
      {open && (
        <span id={id} role="note"
          className={cx('mkt-pop fixed inset-x-3 bottom-3 z-[60] block rounded-2xl bg-white p-4 text-left text-[15px] font-normal leading-relaxed text-slate-700 shadow-2xl ring-1 ring-slate-200',
            'sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:mt-1 sm:w-80',
            align === 'right' ? 'sm:right-0' : 'sm:left-0')}>
          <span className="mb-1 flex items-start justify-between gap-2">
            <span className="text-sm font-semibold text-navy">{title || label}</span>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close"
              className="-m-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-400 hover:text-slate-700 sm:h-8 sm:w-8">
              <X size={16} aria-hidden="true" />
            </button>
          </span>
          <span className="block">{children}</span>
        </span>
      )}
    </span>
  );
}

// ── States ──────────────────────────────────────────────────────────────────

/** Waiting for data. rows > 0 adds grey placeholder lines. */
export function Loading({ label = 'Loading…', rows = 0, className }) {
  return (
    <div role="status" aria-live="polite" className={cx('py-6', className)}>
      <div className="flex items-center gap-2 text-[15px] text-slate-500">
        <Loader2 size={18} className="animate-spin text-navy-400" aria-hidden="true" /> {label}
      </div>
      {rows > 0 && (
        <div className="mt-4 space-y-3" aria-hidden="true">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="h-4 animate-pulse rounded bg-slate-200" style={{ width: `${90 - ((i * 17) % 40)}%` }} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A request failed: plain message and a "Try again" button. */
export function ErrorBox({ error, onRetry, title = 'Could not load this', className }) {
  return (
    <div role="alert" className={cx('rounded-2xl border border-accent-200 bg-accent-50 p-4 text-[15px] text-accent-900 sm:p-5', className)}>
      <div className="flex items-start gap-3">
        <AlertTriangle size={20} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{title}</div>
          <div className="mt-0.5 text-accent-800">{errorText(error) || 'Something went wrong.'}</div>
          {onRetry && (
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onRetry} className="mt-3">Try again</Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Nothing to show (yet). Say why in the children, and what will fill it. */
export function Empty({ icon: Icon = Inbox, title = 'Nothing here yet', children, action, className }) {
  return (
    <div className={cx('flex flex-col items-center rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-8 text-center', className)}>
      <Icon size={28} className="text-slate-300" aria-hidden="true" />
      <div className="mt-2 text-[16px] font-semibold text-slate-700">{title}</div>
      {children && <div className="mt-1 max-w-md text-[15px] text-slate-500">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const CALLOUT_TONES = {
  info: { box: 'border-navy-100 bg-navy-50 text-navy-900', icon: Info, iconCls: 'text-navy-500' },
  attention: { box: 'border-accent-200 bg-accent-50 text-accent-900', icon: AlertTriangle, iconCls: 'text-accent' },
  warn: { box: 'border-amber-200 bg-amber-50 text-amber-900', icon: AlertTriangle, iconCls: 'text-amber-600' },
  ok: { box: 'border-emerald-200 bg-emerald-50 text-emerald-900', icon: CheckCircle2, iconCls: 'text-emerald-600' },
};

/** A notice. tone: info | attention (needs her) | warn | ok. */
export function Callout({ tone = 'info', title, children, icon, action, className }) {
  const t = CALLOUT_TONES[tone] || CALLOUT_TONES.info;
  const Icon = icon || t.icon;
  return (
    <div className={cx('rounded-2xl border p-4 text-[15px]', t.box, className)} role={tone === 'attention' ? 'alert' : undefined}>
      <div className="flex items-start gap-3">
        <Icon size={20} className={cx('mt-0.5 shrink-0', t.iconCls)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {title && <div className="font-semibold">{title}</div>}
          {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
          {action && <div className="mt-3">{action}</div>}
        </div>
      </div>
    </div>
  );
}

/**
 * How old figures from the owner's Mac are. Put it on every block that uses snapshots:
 *   <Freshness at={items.seo?.updated_at} />
 * Older than `staleHours` (3) → amber "Your Mac may be asleep, so these figures may be old."
 * No time at all → "Not updated yet".
 */
export function Freshness({ at, staleHours = 3, label = 'Updated', className }) {
  const now = useNow(60000);
  const d = toDate(at);
  if (!d) {
    return (
      <p className={cx('flex items-start gap-1.5 text-sm text-slate-500', className)}>
        <Clock size={14} aria-hidden="true" className="mt-[3px] shrink-0" />
        <span>Not updated yet: the summary job on your Mac has not sent these figures.</span>
      </p>
    );
  }
  const stale = now - d.getTime() > staleHours * 3600000;
  return (
    <p className={cx('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm', className)}>
      <span className="inline-flex items-center gap-1.5 text-slate-500" title={fmtDate(d, { time: true })}>
        <Clock size={14} aria-hidden="true" className="shrink-0" /> {label} {fmtRel(d, { now })}
      </span>
      {stale && (
        <span className="inline-flex items-start gap-1.5 font-medium text-amber-700">
          <AlertTriangle size={14} aria-hidden="true" className="mt-[3px] shrink-0" />
          <span>Your Mac may be asleep, so these figures may be old.</span>
        </span>
      )}
    </p>
  );
}

const BAR_TONES = { navy: 'bg-navy', accent: 'bg-accent', green: 'bg-emerald-600', amber: 'bg-amber-500' };

/** A bar with "20 of 90" and an optional label. Missing max → 'not available yet'. */
export function ProgressBar({ value, max, label, tone = 'navy', showNumbers = true, className }) {
  const ok = Number.isFinite(Number(value)) && Number(max) > 0;
  const pct = ok ? Math.max(0, Math.min(100, (Number(value) / Number(max)) * 100)) : 0;
  return (
    <div className={className}>
      {(label || showNumbers) && (
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
          {label && <span className="font-medium text-slate-700">{label}</span>}
          {showNumbers && (
            <span className="tabular text-slate-500">
              {ok ? `${fmtNum(value)} of ${fmtNum(max)}` : NOT_AVAILABLE}
            </span>
          )}
        </div>
      )}
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar"
        aria-valuemin={0} aria-valuemax={ok ? Number(max) : undefined} aria-valuenow={ok ? Number(value) : undefined}
        aria-label={typeof label === 'string' ? label : undefined}>
        <div className={cx('h-full rounded-full', BAR_TONES[tone] || BAR_TONES.navy)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ── Actions ─────────────────────────────────────────────────────────────────

const BTN_VARIANTS = {
  primary: 'bg-navy text-white hover:bg-navy-700 shadow-sm',
  accent: 'bg-accent text-white hover:bg-accent-700 shadow-sm',
  secondary: 'bg-white text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 hover:ring-slate-400 shadow-sm',
  ghost: 'text-navy-700 hover:bg-navy-50',
  link: 'text-navy-600 underline-offset-2 hover:underline px-1',
};

/**
 * Button (44px high). variant: primary | accent | secondary | ghost | link. size: md | sm.
 * to → a dashboard route (router Link); href → a normal link (external opens in a new tab).
 *   <Button icon={RefreshCw} variant="secondary" onClick={reload}>Refresh</Button>
 *   <Button to="/leads?status=replied">See replies</Button>
 */
export const Button = forwardRef(function Button(
  { variant = 'primary', size = 'md', icon: Icon, iconRight: IconRight, loading = false, to, href, external,
    className, children, disabled, type = 'button', ...rest },
  ref,
) {
  const cls = cx(
    'inline-flex min-h-[44px] select-none items-center justify-center gap-2 rounded-xl font-semibold transition',
    'disabled:cursor-not-allowed disabled:opacity-50',
    size === 'sm' ? 'px-3 text-sm' : 'px-4 text-[15px]',
    BTN_VARIANTS[variant] || BTN_VARIANTS.primary,
    className,
  );
  const content = (
    <>
      {loading ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : Icon && <Icon size={18} aria-hidden="true" />}
      {children}
      {IconRight && <IconRight size={18} aria-hidden="true" />}
    </>
  );
  if (to && !disabled) return <Link ref={ref} to={to} className={cls} {...rest}>{content}</Link>;
  if (href && !disabled) {
    const ext = external ?? /^https?:/i.test(href);
    return (
      <a ref={ref} href={href} className={cls} {...(ext ? { target: '_blank', rel: 'noopener noreferrer' } : {})} {...rest}>
        {content}
      </a>
    );
  }
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
}

/** Copies `text` and shows "Copied" for 2 seconds. */
export function CopyButton({ text, label = 'Copy', variant = 'secondary', size = 'sm', className }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return undefined;
    const t = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <Button variant={variant} size={size} icon={done ? Check : Copy} className={className}
      onClick={async () => setDone(await copyText(String(text ?? '')))} aria-live="polite">
      {done ? 'Copied' : label}
    </Button>
  );
}

// ── Data ────────────────────────────────────────────────────────────────────

/**
 * Search input with a search icon and a clear (×) button. Forwards its ref to the input.
 *   <SearchBox value={q} onChange={setQ} placeholder="Company, person, email or phone" />
 * inputProps go on the <input> (e.g. ARIA combobox attributes, onKeyDown).
 */
export const SearchBox = forwardRef(function SearchBox(
  { value, onChange, placeholder = 'Search', label = 'Search', onSubmit, autoFocus, className, inputProps = {} },
  ref,
) {
  const id = useId();
  return (
    <form role="search" className={cx('relative', className)}
      onSubmit={(e) => { e.preventDefault(); onSubmit?.(value); }}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      <input ref={ref} id={id} type="text" inputMode="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
        value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoFocus={autoFocus}
        className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-11 text-base text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200"
        {...inputProps} />
      {value && (
        <button type="button" aria-label="Clear search" onClick={() => onChange('')}
          className="absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-xl text-slate-400 hover:text-slate-700">
          <X size={18} aria-hidden="true" />
        </button>
      )}
    </form>
  );
});

/**
 * Tabs inside a page. tabs: [{ id, label, count?, icon? }]. Scrolls sideways on phones.
 *   const [tab, setTab] = useQueryParam('tab', 'new');
 *   <Tabs tabs={[{ id: 'new', label: 'New', count: 5 }, …]} value={tab} onChange={setTab} label="Lead views" />
 */
export function Tabs({ tabs, value, onChange, label = 'Views', className }) {
  const refs = useRef({});
  const onKey = (e, i) => {
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    if (e.key === 'Home') j = 0;
    if (e.key === 'End') j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    onChange(tabs[j].id);
    refs.current[tabs[j].id]?.focus();
  };
  return (
    <div className={cx('-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 scrollbar-thin', className)}>
      <div role="tablist" aria-label={label} className="inline-flex min-w-full gap-1 border-b border-slate-200 sm:min-w-0">
        {tabs.map((t, i) => {
          const on = t.id === value;
          const Icon = t.icon;
          return (
            <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab"
              aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => onChange(t.id)} onKeyDown={(e) => onKey(e, i)}
              className={cx('-mb-px inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap border-b-[3px] px-3 text-[15px] font-semibold transition',
                on ? 'border-navy text-navy' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800')}>
              {Icon && <Icon size={17} aria-hidden="true" />}
              {t.label}
              {t.count !== undefined && t.count !== null && (
                <span className={cx('tabular rounded-full px-2 text-[13px] leading-5', on ? 'bg-navy text-white' : 'bg-slate-100 text-slate-600')}>
                  {fmtNum(t.count, { fallback: '–' })}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const compare = (a, b) => {
  const an = a === null || a === undefined || a === ''; const bn = b === null || b === undefined || b === '';
  if (an && bn) return 0;
  if (an) return 1;      // empty values always last
  if (bn) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a instanceof Date && b instanceof Date) return a - b;
  return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' });
};

/**
 * Table that scrolls sideways inside its own box on phones, sorts by clicking a header, and shows
 * `pageSize` rows with a "Show more" button.
 *   columns: [{ key, label, render?: row => node, sortValue?: row => value, sortable?: true,
 *               align?: 'left'|'right'|'center', nowrap?: true, className?, width?, minWidth? }]
 * The first column is at least 11rem wide (so names do not squeeze on phones) unless it sets minWidth.
 *   <DataTable columns={cols} rows={leads} rowKey="id" onRowClick={open} caption="Leads"
 *              initialSort={{ key: 'created_at', dir: 'desc' }} empty="No leads match these filters." />
 * A column sorts when it has sortValue or sortable: true (then it sorts by row[key]).
 */
export function DataTable({
  columns, rows, rowKey = 'id', onRowClick, caption, empty = 'Nothing to show.', initialSort, pageSize = 50,
  className, rowClassName,
}) {
  const [sort, setSort] = useState(initialSort || null);
  const [limit, setLimit] = useState(pageSize);
  const count = Array.isArray(rows) ? rows.length : 0;
  useEffect(() => { setLimit(pageSize); }, [count, pageSize]);

  const sorted = useMemo(() => {
    const list = Array.isArray(rows) ? [...rows] : [];
    if (!sort) return list;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return list;
    const get = col.sortValue || ((r) => r[col.key]);
    list.sort((a, b) => {
      const av = get(a); const bv = get(b);
      const an = av === null || av === undefined || av === ''; const bn = bv === null || bv === undefined || bv === '';
      if (an || bn) return compare(av, bv);           // empties last in both directions
      return sort.dir === 'desc' ? compare(bv, av) : compare(av, bv);
    });
    return list;
  }, [rows, sort, columns]);

  if (!sorted.length) return <Empty title={empty} className={className} />;

  const shown = sorted.slice(0, limit);
  const keyOf = (r, i) => (typeof rowKey === 'function' ? rowKey(r) : r[rowKey]) ?? i;
  const align = (a) => (a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left');
  const toggle = (c) => setSort((s) => (s && s.key === c.key
    ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
    : { key: c.key, dir: c.defaultDir || 'asc' }));

  return (
    <div className={className}>
      {/* relative: the box holds its sr-only labels (position: absolute) too, otherwise a wide
          table's hidden labels widen the whole page on a phone and it zooms out */}
      <div className="relative overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm scrollbar-thin"
        role="region" aria-label={caption || 'Table'} tabIndex={0}>
        <table className="min-w-full border-collapse text-left text-[15px]">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead className="bg-slate-50">
            <tr>
              {columns.map((c, ci) => {
                const sortable = !!(c.sortValue || c.sortable);
                const on = sort && sort.key === c.key;
                const Arrow = on ? (sort.dir === 'asc' ? ChevronUp : ChevronDown) : ChevronsUpDown;
                return (
                  <th key={c.key} scope="col" style={{ width: c.width, minWidth: c.minWidth ?? (ci === 0 ? '11rem' : undefined) }}
                    aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cx('whitespace-nowrap border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600', align(c.align))}>
                    {sortable ? (
                      <button type="button" onClick={() => toggle(c)}
                        className={cx('-mx-2 inline-flex min-h-[40px] items-center gap-1 rounded-lg px-2 hover:bg-slate-100 hover:text-slate-900', on && 'text-navy')}>
                        {c.label}
                        <Arrow size={15} aria-hidden="true" className={on ? '' : 'text-slate-300'} />
                      </button>
                    ) : c.label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={keyOf(r, i)}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(r); } } : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                className={cx('border-b border-slate-100 last:border-0',
                  onRowClick && 'cursor-pointer hover:bg-navy-50/50 focus-visible:bg-navy-50',
                  typeof rowClassName === 'function' ? rowClassName(r) : rowClassName)}>
                {columns.map((c) => (
                  <td key={c.key} className={cx('px-4 py-3 align-top text-slate-800', align(c.align), c.nowrap && 'whitespace-nowrap', c.className)}>
                    {c.render ? c.render(r) : (r[c.key] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > pageSize && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500">
          <span>Showing {fmtNum(shown.length)} of {fmtNum(sorted.length)}</span>
          {shown.length < sorted.length && (
            <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + pageSize)}>
              Show {fmtNum(Math.min(pageSize, sorted.length - shown.length))} more
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Overlays ────────────────────────────────────────────────────────────────

// Escape closes, the page behind does not scroll, focus moves in and comes back on close.
function useOverlay(open, onClose, panelRef) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const before = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => panelRef.current?.focus(), 0);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeRef.current?.(); return; }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll('a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (before && typeof before.focus === 'function') before.focus();
    };
  }, [open, panelRef]);
}

/**
 * Side panel for details (a lead, a tender, an agent). Full width on phones.
 *   <Drawer open={!!lead} onClose={() => setLead(null)} title={lead?.company} subtitle="Enquiries · New" footer={…}>
 * side: right (default) | left.
 */
export function Drawer({ open, onClose, title, subtitle, children, footer, side = 'right', width = 'sm:max-w-xl' }) {
  const panel = useRef(null);
  const hid = useId();
  useOverlay(open, onClose, panel);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex">
      <div className="mkt-fade absolute inset-0 bg-slate-900/40" onClick={onClose} aria-hidden="true" />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={title ? hid : undefined} tabIndex={-1}
        className={cx('relative flex h-full w-full flex-col bg-white shadow-2xl outline-none', width,
          side === 'left' ? 'mkt-slide-left mr-auto' : 'mkt-slide-right ml-auto')}>
        <div className="flex items-start gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1 py-1.5">
            {title && <h2 id={hid} className="break-words text-[20px] font-semibold leading-snug text-slate-900">{title}</h2>}
            {subtitle && <div className="mt-0.5 text-[15px] text-slate-500">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-5">{children}</div>
        {footer && <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Small centred box for a question ("Mark as replied?"). footer holds the buttons.
 * A long body scrolls inside the box (the title and the buttons stay in view). width: a max-w class.
 */
export function Dialog({ open, onClose, title, children, footer, width = 'max-w-md' }) {
  const panel = useRef(null);
  const hid = useId();
  useOverlay(open, onClose, panel);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
      <div className="mkt-fade absolute inset-0 bg-slate-900/40" onClick={onClose} aria-hidden="true" />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={title ? hid : undefined} tabIndex={-1}
        className={cx('mkt-pop relative flex max-h-[calc(100dvh-1.5rem)] w-full flex-col rounded-2xl bg-white p-5 shadow-2xl outline-none', width)}>
        {title && <h2 id={hid} className="pr-10 text-[19px] font-semibold text-slate-900">{title}</h2>}
        <button type="button" onClick={onClose} aria-label="Close"
          className="absolute right-2 top-2 inline-flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100">
          <X size={20} aria-hidden="true" />
        </button>
        <div className="-mx-5 mt-2 min-h-0 overflow-y-auto px-5 text-[15px] text-slate-700">{children}</div>
        {footer && <div className="mt-5 flex shrink-0 flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// Toasts: short confirmations ("Saved"). App wraps everything in <ToastProvider>.
const ToastCtx = createContext(() => {});

/** const toast = useToast(); toast('Status saved'); toast('Could not save', { tone: 'error' }); */
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const seq = useRef(0);
  const toast = useCallback((message, { tone = 'ok', ms = 3500 } = {}) => {
    const id = ++seq.current;
    setItems((list) => [...list.slice(-2), { id, message, tone }]);
    setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), ms);
  }, []);
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div aria-live="polite" role="status"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[70] flex flex-col items-center gap-2 px-3"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        {items.map((t) => (
          <div key={t.id}
            className={cx('mkt-pop pointer-events-auto flex max-w-md items-center gap-2 rounded-xl px-4 py-3 text-[15px] font-medium shadow-lg',
              t.tone === 'error' ? 'bg-accent text-white' : 'bg-slate-900 text-white')}>
            {t.tone === 'error' ? <AlertTriangle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Count of real children (helper for "show only if there is something"). */
export const hasChildren = (children) => Children.toArray(children).length > 0;
