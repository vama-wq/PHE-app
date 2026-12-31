// "On this page" links for the long pages (Agents, Tenders, Help), plus a hook that scrolls
// to #section when the page is opened from a link such as /agents#how-to-run.
// Local to these pages (not part of the shared kit).
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { cx, fmtNum } from '../../ui';

/**
 * links: [{ id, label, count? }]. Plain #anchors, so Back works and the browser scrolls
 * (sections carry scroll-mt-24, which keeps them clear of the phone's top bar).
 */
export function JumpNav({ links, label = 'On this page', className }) {
  const shown = (links || []).filter(Boolean);
  if (!shown.length) return null;
  return (
    <nav aria-label={label} className={cx('-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 scrollbar-thin', className)}>
      <div className="flex min-w-max items-center gap-2 sm:min-w-0 sm:flex-wrap">
        <span className="mr-1 text-sm font-medium text-slate-500">{label}:</span>
        {shown.map((l) => (
          <a key={l.id} href={`#${l.id}`}
            className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3.5 text-[15px] font-medium text-navy-700 shadow-sm transition hover:border-navy-300 hover:bg-navy-50">
            {l.label}
            {l.count !== undefined && l.count !== null && (
              <span className="tabular rounded-full bg-slate-100 px-2 text-[13px] leading-5 text-slate-600">{fmtNum(l.count, { fallback: '–' })}</span>
            )}
          </a>
        ))}
      </div>
    </nav>
  );
}

/**
 * Scroll to location.hash once `ready` is true (the section exists). The layout scrolls to the
 * top when a page opens, so this waits a moment and runs after it.
 */
export function useHashScroll(ready = true) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || !hash || hash.length < 2) return undefined;
    const t = setTimeout(() => {
      let el = null;
      try { el = document.getElementById(decodeURIComponent(hash.slice(1))); } catch { el = null; }
      if (el) el.scrollIntoView({ block: 'start' });
    }, 80);
    return () => clearTimeout(t);
  }, [hash, ready]);
}
