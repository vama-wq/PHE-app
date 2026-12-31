// Small pieces used only by the Campaigns page. (Local to this folder; the shared kit is ../../ui.jsx.)
import { useCallback, useId } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { InfoTip, Pill, cx, fmtNum } from '../../ui';
import { TIERS, tierTone } from './util';

/**
 * Change several ?name=value filters in ONE step. (Calling two useQueryParam setters in the same
 * click keeps only the last one: React Router builds each from the same old address.)
 *   const setParams = useSetParams();
 *   setParams({ tier: 'A', touch: '', show: null });   // '' / null / undefined remove the name
 * defaults: values that also remove the name, e.g. { show: 'all' }.
 */
export function useSetParams(defaults = {}) {
  const [, setSearchParams] = useSearchParams();
  const defaultsKey = JSON.stringify(defaults);
  return useCallback((changes) => {
    const dflt = JSON.parse(defaultsKey);
    // Read the live address so two quick calls still build on each other.
    const p = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === null || v === '' || v === dflt[k]) p.delete(k);
      else p.set(k, String(v));
    }
    setSearchParams(p, { replace: true });
  }, [setSearchParams, defaultsKey]);
}

/** Smooth-scroll to an element on this page by id (on the next tick, so new content exists). */
export function scrollToId(id) {
  // setTimeout, not requestAnimationFrame: rAF never fires in a background tab.
  setTimeout(() => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const startY = window.scrollY;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    // Some browsers skip smooth scrolling (power saving, hidden windows): jump if nothing moved.
    if (!reduce) {
      setTimeout(() => {
        if (window.scrollY === startY && Math.abs(el.getBoundingClientRect().top) > 120) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }, 450);
    }
  }, 0);
}

/**
 * A row of tappable choices (one can be on). options: [{ id, label, count? }].
 *   <FilterChips label="Tier" value={tier} onChange={setTier} options={[…]} />
 */
export function FilterChips({ label, value, onChange, options, className }) {
  const lid = useId();
  return (
    <div className={cx('flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3', className)}>
      <span id={lid} className="shrink-0 text-sm font-semibold text-slate-600 sm:w-20">{label}</span>
      <div role="group" aria-labelledby={lid} className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = o.id === value;
          return (
            <button key={o.id || 'all'} type="button" aria-pressed={on} onClick={() => onChange(o.id)}
              className={cx('inline-flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-[15px] font-semibold ring-1 ring-inset transition',
                on ? 'bg-navy text-white ring-navy' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50 hover:ring-slate-400')}>
              {o.label}
              {o.count !== undefined && o.count !== null && (
                <span className={cx('tabular rounded-full px-2 text-[13px] leading-5', on ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                  {fmtNum(o.count, { fallback: '–' })}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const COUNT_TONES = {
  default: 'text-slate-900',
  muted: 'text-slate-400',
  accent: 'text-accent',
  green: 'text-emerald-700',
  navy: 'text-navy',
  amber: 'text-amber-700',
};

/**
 * Small grid of labelled counts ("Planned 25 · Sent 14 …"). items: [{ label, value, tone?, info? }].
 * value null/undefined shows '—' (the figure does not apply).
 */
export function CountGrid({ items, cols = 3, className }) {
  const grid = cols === 2 ? 'grid-cols-2' : 'grid-cols-2 min-[400px]:grid-cols-3';
  return (
    <dl className={cx('grid gap-x-3 gap-y-2', grid, className)}>
      {items.map((it) => (
        <div key={it.label} className="min-w-0 rounded-xl bg-slate-50 px-3 py-2">
          <dt className="flex items-center text-[13px] font-medium leading-tight text-slate-500">
            <span>{it.label}</span>
            {it.info && <InfoTip title={it.label}>{it.info}</InfoTip>}
          </dt>
          <dd className={cx('tabular mt-0.5 text-[20px] font-bold leading-tight', COUNT_TONES[it.tone] || COUNT_TONES.default)}>
            {fmtNum(it.value, { fallback: '—' })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * "On this page" links that scroll to a section. links: [{ id, label, count?, tone?, badge?, onGo? }]
 * badge: a short red word instead of a count (e.g. "Paused"). onGo runs before the scroll.
 */
export function JumpLinks({ links, className }) {
  return (
    <nav aria-label="On this page" className={cx('flex flex-wrap items-center gap-2', className)}>
      <span className="text-sm font-semibold text-slate-500">Jump to:</span>
      {links.map((l) => (
        <a key={l.id} href={`#${l.id}`}
          onClick={(e) => { e.preventDefault(); l.onGo?.(); scrollToId(l.id); }}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white px-3 text-[15px] font-medium text-navy-700 ring-1 ring-inset ring-slate-200 hover:bg-navy-50 hover:ring-navy-200">
          {l.label}
          {l.badge && (
            <span className="rounded-full bg-accent px-2 text-[13px] font-semibold leading-5 text-white">{l.badge}</span>
          )}
          {!l.badge && l.count !== undefined && l.count !== null && (
            <span className={cx('tabular rounded-full px-2 text-[13px] leading-5',
              l.tone === 'accent' && l.count > 0 ? 'bg-accent text-white' : 'bg-slate-100 text-slate-600')}>
              {fmtNum(l.count, { fallback: '–' })}
            </span>
          )}
        </a>
      ))}
    </nav>
  );
}

/** Tier label with its colour. */
export function TierPill({ tier, className }) {
  if (!tier) return <span className="text-slate-400">—</span>;
  return <Pill tone={tierTone(tier)} title={TIERS[tier]?.gets} className={className}>{TIERS[tier]?.name || `Tier ${tier}`}</Pill>;
}

/** A plain disclosure ("Show the 11 companies"). Native <details>, so it works without script and with a keyboard. */
export function More({ summary, children, defaultOpen = false, className }) {
  return (
    <details className={cx('group rounded-xl', className)} open={defaultOpen || undefined}>
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 rounded-xl text-[15px] font-semibold text-navy-700 hover:underline [&::-webkit-details-marker]:hidden">
        <ChevronDown size={18} aria-hidden="true" className="transition group-open:rotate-180" />
        {summary}
      </summary>
      <div className="pt-1">{children}</div>
    </details>
  );
}
