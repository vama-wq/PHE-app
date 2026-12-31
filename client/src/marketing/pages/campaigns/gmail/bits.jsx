// Small pieces for the Gmail lists and older-campaign screens (same look as ../../../ui.jsx:
// 44px tap targets, 15px text, navy for "chosen", grey for what is paused).
import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { cx, fmtNum } from '../../../ui';

/**
 * A card that opens and closes (controlled, so another part of the page can open it and scroll to it).
 *   <Fold id="gm-oman" open={open} onToggle={() => …} title="Oman" badges={<Pill…/>} summary="3 people · 3 sent">…</Fold>
 */
export function Fold({ id, open, onToggle, title, badges, summary, children, muted = false, className }) {
  const bodyId = useId();
  return (
    <div id={id} className={cx('scroll-mt-24 rounded-2xl border shadow-sm', muted ? 'border-slate-200 bg-slate-50/70' : 'border-slate-200 bg-white', className)}>
      <h3>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId}
          className="flex min-h-[56px] w-full items-start gap-3 rounded-2xl px-4 py-3 text-left hover:bg-navy-50/40 focus-visible:ring-2 focus-visible:ring-navy-400 sm:px-5">
          <ChevronDown size={20} aria-hidden="true" className={cx('mt-0.5 shrink-0 text-navy-600 transition', open && 'rotate-180')} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={cx('text-[17px] font-semibold leading-snug', muted ? 'text-slate-700' : 'text-slate-900')}>{title}</span>
              {badges}
            </span>
            {summary && <span className="mt-0.5 block text-sm text-slate-500">{summary}</span>}
          </span>
        </button>
      </h3>
      {open && <div id={bodyId} className="border-t border-slate-100 px-4 py-4 sm:px-5">{children}</div>}
    </div>
  );
}

/** A labelled drop-down (44px), to pick which version of a text to read. options: [{ value, label }]. */
export function Picker({ label, value, onChange, options, hint, className }) {
  const id = useId();
  return (
    <div className={cx('min-w-0', className)}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-600">{label}</label>
      <div className="relative">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}
          className="h-11 w-full appearance-none rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-base text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200">
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <ChevronDown size={18} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
      </div>
      {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
    </div>
  );
}

const CHIP_TONES = {
  navy: 'bg-navy-50 text-navy-800 ring-navy-100',
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-100',
  amber: 'bg-amber-50 text-amber-900 ring-amber-100',
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  muted: 'bg-white text-slate-400 ring-slate-200',
};

/** "Sent 42" style counts in a row. items: [{ label, value, tone? }]; value null → 'not available yet'. */
export function CountChips({ items, className }) {
  return (
    <ul className={cx('flex flex-wrap gap-1.5', className)}>
      {items.filter(Boolean).map((it) => (
        <li key={it.label}
          className={cx('inline-flex items-baseline gap-1.5 rounded-lg px-2.5 py-1 text-sm ring-1 ring-inset',
            CHIP_TONES[it.value === 0 ? 'muted' : it.tone || 'slate'])}>
          <span>{it.label}</span>
          <span className="tabular font-bold">{it.value === null || it.value === undefined ? 'not available yet' : fmtNum(it.value)}</span>
        </li>
      ))}
    </ul>
  );
}
