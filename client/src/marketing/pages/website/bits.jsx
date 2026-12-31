// Small pieces used only by the Website & SEO page. (They sit here, not in the shared kit,
// so other pages are not affected.)
//   KpiTile      a big number with its meaning and the change since the report before
//   ChangeLine   the arrow + words for a change (green = better, amber = worse)
//   BarList      ranked rows with a thin bar, the number and its share
//   FilterChips  a row of toggle buttons with counts (filters kept in the address)
//   Segmented    a two- or three-way switch
//   ExtLink      a link that opens phe.co.in (or another site) in a new tab
import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, ExternalLink, Minus } from 'lucide-react';
import { Button, InfoTip, cx, fmtNum } from '../../ui';

export function ChangeLine({ change, className }) {
  if (!change || !change.text) return null;
  const Icon = change.arrow === 'up' ? ArrowUp : change.arrow === 'down' ? ArrowDown : Minus;
  const tone = change.dir === 'better' ? 'text-emerald-700' : change.dir === 'worse' ? 'text-amber-700' : 'text-slate-500';
  return (
    <div className={cx('flex items-start gap-1 text-sm leading-snug', className)}>
      {change.arrow && <Icon size={16} aria-hidden="true" className={cx('mt-0.5 shrink-0', tone)} />}
      <span>
        <span className={cx('font-semibold', tone)}>{change.text}</span>
        {change.since && <span className="text-slate-500">, {change.since}</span>}
        {change.dir && <span className="sr-only"> ({change.dir === 'better' ? 'good news' : change.dir === 'worse' ? 'worse than before' : 'no change'})</span>}
      </span>
    </div>
  );
}

/**
 * A KPI box. value null → "Not available yet" (never a made-up 0).
 * The whole box is clickable when onClick is given (one real button, stretched over the box);
 * the (i) sits above it, so the two never nest.
 *   <KpiTile icon={MousePointerClick} label="Google clicks" value={312} meaning="From Google search, 28 days"
 *            change={changeOf(…)} onClick={() => go('searches')} cta="See the searches" info="…" />
 */
export function KpiTile({ icon: Icon, label, value, display, meaning, change, onClick, cta = 'See details', info, children }) {
  const missing = value === null || value === undefined || value === '';
  return (
    <div className={cx('group relative flex h-full flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5',
      onClick && 'transition hover:border-navy-300 hover:shadow-md focus-within:ring-2 focus-within:ring-navy-400')}>
      <div className="flex items-start justify-between gap-1">
        <div className="flex min-w-0 items-center gap-2 pt-0.5 text-[15px] font-semibold leading-snug text-slate-800">
          {Icon && <Icon size={18} aria-hidden="true" className="shrink-0 text-navy-500" />}
          <span>{label}</span>
        </div>
        {info && <span className="relative z-10 -mr-2 -mt-2"><InfoTip title={label} align="right">{info}</InfoTip></span>}
      </div>
      <div className="tabular mt-2 text-[30px] font-bold leading-none tracking-tight text-navy">
        {missing ? <span className="text-base font-medium tracking-normal text-slate-500">Not available yet</span> : (display ?? fmtNum(value))}
      </div>
      {meaning && <div className="mt-1.5 text-sm leading-snug text-slate-500">{meaning}</div>}
      {!missing && change && <ChangeLine change={change} className="mt-2" />}
      {children}
      {onClick && (
        <button type="button" onClick={onClick}
          className="mt-auto inline-flex items-center gap-0.5 self-start pt-3 text-sm font-medium text-navy-600 outline-none after:absolute after:inset-0 after:rounded-2xl after:content-[''] group-hover:underline">
          {cta}<span className="sr-only">: {label}</span> <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/**
 * Ranked rows with a thin bar. rows: [{ key, label, sub?, value, muted?, extra? }].
 * total → share in % beside each number. limit rows first, then "Show all".
 */
export function BarList({ rows, total, unit, limit = 8, empty = 'Not available yet', valueText }) {
  const [all, setAll] = useState(false);
  const list = (rows || []).filter((r) => r && Number.isFinite(Number(r.value)));
  if (!list.length) return <p className="text-[15px] text-slate-500">{empty}</p>;
  const max = Math.max(...list.map((r) => Number(r.value)), 1);
  const shown = all ? list : list.slice(0, limit);
  return (
    <div>
      <ul className="space-y-3">
        {shown.map((r) => {
          const v = Number(r.value);
          const share = total > 0 ? Math.round((v / total) * 100) : null;
          return (
            <li key={r.key ?? r.label}>
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <div className={cx('break-words text-[15px] font-medium leading-snug', r.muted ? 'text-slate-500' : 'text-slate-800')}>{r.label}</div>
                  {r.sub && <div className="break-words text-[13px] leading-snug text-slate-500">{r.sub}</div>}
                </div>
                <div className="shrink-0 text-right">
                  <span className="tabular text-[15px] font-semibold text-slate-900">{valueText ? valueText(v) : fmtNum(v)}</span>
                  {unit && <span className="text-sm text-slate-500"> {unit}</span>}
                  {share !== null && <span className="tabular ml-1.5 text-sm text-slate-500">{share}%</span>}
                </div>
              </div>
              <div className="mt-1.5 h-2 w-full rounded-full bg-slate-100" aria-hidden="true">
                <div className={cx('h-2 rounded-full', r.muted ? 'bg-slate-300' : 'bg-navy-500')}
                  style={{ width: `${Math.max(1.5, (v / max) * 100)}%` }} />
              </div>
              {r.extra && <div className="mt-1">{r.extra}</div>}
            </li>
          );
        })}
      </ul>
      {list.length > limit && (
        <Button variant="link" size="sm" className="mt-3" onClick={() => setAll((x) => !x)}>
          {all ? 'Show fewer' : `Show all ${fmtNum(list.length)}`}
        </Button>
      )}
    </div>
  );
}

/** options: [{ id, label, count? }]. */
export function FilterChips({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" aria-pressed={on} onClick={() => onChange(o.id)}
            className={cx('inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 text-[15px] font-semibold ring-1 ring-inset transition',
              on ? 'bg-navy text-white ring-navy' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50 hover:ring-slate-400')}>
            {o.label}
            {o.count !== undefined && o.count !== null && (
              <span className={cx('tabular rounded-full px-2 text-[13px] leading-5', on ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                {fmtNum(o.count)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** options: [{ id, label }]. */
export function Segmented({ options, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-xl bg-slate-100 p-1">
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.id)}
            className={cx('min-h-[40px] rounded-lg px-4 text-[15px] font-semibold transition',
              on ? 'bg-white text-navy shadow-sm' : 'text-slate-600 hover:text-slate-900')}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function ExtLink({ href, children, className }) {
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer"
      className={cx('inline-flex items-start gap-1 font-medium text-navy-700 underline-offset-2 hover:underline', className)}
      onClick={(e) => e.stopPropagation()}>
      <span className="break-words">{children}</span>
      <ExternalLink size={14} aria-hidden="true" className="mt-1 shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
