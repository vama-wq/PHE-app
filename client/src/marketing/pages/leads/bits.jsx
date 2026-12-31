// Small pieces only the Leads page uses (the shared kit in ../../ui.jsx has no chips or
// select). Same look as the kit: 44px tap targets, 15px text, navy for "chosen".
import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { cx, fmtNum } from '../../ui';
import { boldParts } from './words';

/**
 * A row of choices, one chosen (a filter). Scrolls sideways on phones.
 *   <ChoiceChips label="Period" value={days} onChange={…}
 *                options={[{ id: '7', label: 'Last 7 days', count: 4 }, …]} />
 * An option with count 0 stays clickable but looks quiet.
 */
export function ChoiceChips({ label, options, value, onChange, className }) {
  return (
    <div className={cx('min-w-0', className)}>
      {label && <div className="mb-1.5 text-sm font-medium text-slate-600">{label}</div>}
      <div className="-mx-4 overflow-x-auto px-4 pb-1 scrollbar-thin sm:mx-0 sm:px-0">
        <div role="radiogroup" aria-label={label} className="inline-flex gap-2">
          {options.map((o) => {
            const on = o.id === value;
            const quiet = o.count === 0 && !on;
            return (
              <button key={o.id || 'all'} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.id)}
                title={o.title}
                className={cx('inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-4 text-[15px] font-semibold ring-1 ring-inset transition',
                  on ? 'bg-navy text-white ring-navy' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50 hover:ring-slate-400',
                  quiet && 'text-slate-400')}>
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
    </div>
  );
}

/** A labelled drop-down (44px). options: [{ value, label }]. */
export function SelectField({ label, value, onChange, options, hint, className, id: idIn }) {
  const autoId = useId();
  const id = idIn || autoId;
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

/** Text that keeps line breaks and shows bold the way the email (**x**) or WhatsApp (*x*) shows it. */
export function RichText({ text, style = 'email', className }) {
  return (
    <div className={cx('whitespace-pre-wrap break-words text-[15px] leading-relaxed', className)}>
      {boldParts(text, style).map((p, i) => (p.bold ? <strong key={i} className="font-semibold">{p.text}</strong> : <span key={i}>{p.text}</span>))}
    </div>
  );
}

/** A titled block inside the lead panel: heading, one line on what it shows, then the content. */
export function PanelSection({ title, what, icon: Icon, actions, children, className }) {
  const hid = useId();
  return (
    <section aria-labelledby={hid} className={cx('border-t border-slate-200 pt-5 first:border-t-0 first:pt-0', className)}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={hid} className="flex items-center gap-2 text-[17px] font-semibold text-slate-900">
            {Icon && <Icon size={18} aria-hidden="true" className="shrink-0 text-navy-500" />}
            {title}
          </h3>
          {what && <p className="mt-0.5 text-[15px] text-slate-600">{what}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A plain text input with a label (44px). */
export function TextField({ label, value, onChange, placeholder, hint, required, maxLength, className, inputClassName, autoCapitalize }) {
  const id = useId();
  return (
    <div className={cx('min-w-0', className)}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-600">
        {label}{required && <span className="text-accent"> *</span>}
      </label>
      <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        maxLength={maxLength} autoCapitalize={autoCapitalize} required={required}
        className={cx('h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200', inputClassName)} />
      {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
    </div>
  );
}

/**
 * Phone-sized "at a glance": small number tiles, two across, each a button.
 *   <GlanceTiles items={[{ value: 12, label: 'New enquiries', sub: 'last 7 days', onClick }]} />
 * value null → 'Not available yet'; '…' while loading.
 */
export function GlanceTiles({ items, className }) {
  return (
    <div className={cx('grid grid-cols-2 gap-2', className)}>
      {items.map((it) => {
        const missing = it.value === null || it.value === undefined;
        return (
          <button key={it.label} type="button" onClick={it.onClick}
            className="flex min-h-[72px] flex-col justify-center rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-left shadow-sm transition hover:border-navy-300 focus-visible:ring-2 focus-visible:ring-navy-400">
            {missing
              ? <span className="text-sm font-medium text-slate-500">Not available yet</span>
              : <span className="tabular text-[24px] font-bold leading-none text-navy">{typeof it.value === 'number' ? fmtNum(it.value) : it.value}</span>}
            <span className="mt-1 text-[14px] font-semibold leading-tight text-slate-800">{it.label}</span>
            {it.sub && <span className="text-[13px] leading-tight text-slate-500">{it.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}
