// Small pieces used only by the Social & LinkedIn page (pages/Social.jsx).
// Kept here, not in ui.jsx, because the shared kit belongs to the skeleton.
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import { cx, fmtDate, fmtNum } from '../../ui';
import { AGENTS } from '../../labels';

// ── Address-bar state ────────────────────────────────────────────────────────

/**
 * Change several ?name=value pairs in ONE step (two useQueryParam setters called one after
 * the other would overwrite each other). A value equal to its default, '' or null is removed.
 *   const setParams = useSetParams({ view: 'posts', li: 'send' });
 *   setParams({ view: 'network', li: 'thank' });
 */
export function useSetParams(defaults = {}) {
  const [, setSearch] = useSearchParams();
  return useCallback((changes) => {
    setSearch((prev) => {
      const p = new URLSearchParams(prev);
      Object.entries(changes).forEach(([k, v]) => {
        if (v === undefined || v === null || v === '' || v === defaults[k]) p.delete(k);
        else p.set(k, String(v));
      });
      return p;
    }, { replace: true });
  }, [setSearch, defaults]);
}

/** A value from the address bar, but only if it is one of `allowed` (else the first allowed value). */
export function useChoiceParam(name, allowed) {
  const [params] = useSearchParams();
  const v = params.get(name);
  return allowed.includes(v) ? v : allowed[0];
}

// ── Text and links ───────────────────────────────────────────────────────────

/** Only http(s) links and site paths ('/phe-flyer.jpg') are used; anything else is dropped. */
export function safeUrl(url) {
  const s = String(url || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  return null;
}

/** '19:00' → '7:00 pm'. Anything else is returned as it is. */
export function fmtClock(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return hhmm || '';
  const h = Number(m[1]);
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}

/** A link that opens outside the dashboard (LinkedIn, YouTube, the website) in a new tab. */
export function OutLink({ href, children, className }) {
  const url = safeUrl(href);
  if (!url) return <span className={className}>{children}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      className={cx('inline-flex items-center gap-1 font-medium text-navy-600 underline-offset-2 hover:underline', className)}>
      {children}
      <ExternalLink size={14} aria-hidden="true" className="shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/**
 * Text written by an agent (a caption, a note, a message), shown exactly as written, line breaks kept.
 * Long text is cut after `lines` lines with a "Show all" button.
 */
export function TextBlock({ text, lines = 8, tone = 'plain', label, empty = 'Not written yet.', className }) {
  const [open, setOpen] = useState(false);
  const value = String(text ?? '');
  const long = value.split('\n').length > lines || value.length > lines * 70;
  const tones = {
    plain: 'border-slate-200 bg-slate-50',
    amber: 'border-amber-200 bg-amber-50',
    white: 'border-slate-200 bg-white',
  };
  if (!value.trim()) {
    return <p className={cx('rounded-xl border border-dashed border-slate-300 p-3 text-[15px] text-slate-500', className)}>{empty}</p>;
  }
  return (
    <div className={cx('rounded-xl border p-3', tones[tone] || tones.plain, className)}>
      {label && <div className="mb-1 text-sm font-semibold text-slate-600">{label}</div>}
      <div
        className={cx('whitespace-pre-wrap break-words text-[15px] leading-relaxed text-slate-800', long && !open && 'overflow-hidden')}
        style={long && !open ? { display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical' } : undefined}>
        {value}
      </div>
      {long && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="-mb-2 -ml-2 mt-1 inline-flex min-h-[44px] items-center rounded-lg px-2 text-sm font-semibold text-navy-600 hover:underline">
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

// ── Filter chips ─────────────────────────────────────────────────────────────

/**
 * A row of filter buttons where exactly one is on. Scrolls sideways on phones.
 *   <Chips label="Which weeks" value={v} onChange={set} options={[{ id: 'upcoming', label: 'Coming up', count: 3 }]} />
 */
export function Chips({ options, value, onChange, label, className }) {
  return (
    <div className={cx('-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 scrollbar-thin', className)}>
      <div role="group" aria-label={label} className="inline-flex gap-2 pb-1">
        {options.map((o) => {
          const on = o.id === value;
          return (
            <button key={o.id} type="button" aria-pressed={on} onClick={() => onChange(o.id)}
              className={cx('inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[15px] font-semibold transition',
                on ? 'border-navy bg-navy text-white' : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50')}>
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

// ── Numbers that changed ─────────────────────────────────────────────────────

/**
 * "+2 since 1 Dec" in green, "−25 since 1 Dec" in red, "no change since 1 Dec" in grey.
 * Missing numbers → "no earlier figure to compare".
 */
export function Change({ now, before, since, decimals, className }) {
  if (now === null || now === undefined || before === null || before === undefined) {
    return <span className={cx('text-sm text-slate-500', className)}>No earlier figure to compare</span>;
  }
  const diff = Number(now) - Number(before);
  const rounded = decimals !== undefined ? Number(diff.toFixed(decimals)) : diff;
  const when = since ? ` since ${fmtDate(since, { year: false })}` : '';
  if (rounded === 0) {
    return (
      <span className={cx('inline-flex items-center gap-1 text-sm text-slate-500', className)}>
        <Minus size={14} aria-hidden="true" /> No change{when}
      </span>
    );
  }
  const up = rounded > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  const shown = fmtNum(Math.abs(rounded), decimals !== undefined ? { decimals } : {});
  return (
    <span className={cx('inline-flex items-center gap-1 text-sm font-semibold', up ? 'text-emerald-700' : 'text-accent-700', className)}>
      <Icon size={15} aria-hidden="true" /> {up ? '+' : '−'}{shown}{when}
    </span>
  );
}

// ── Agents ───────────────────────────────────────────────────────────────────

/**
 * When an agent runs and when it last ran, from the Mac's agents snapshot when it is there,
 * else from labels.js. → { schedule, lastRun, name }
 */
export function useAgentInfo(items, id) {
  return useMemo(() => {
    const list = Array.isArray(items?.agents?.data?.agents) ? items.agents.data.agents : [];
    const a = list.find((x) => x && x.id === id);
    return {
      name: AGENTS[id]?.name || a?.name || id,
      schedule: a?.schedule_human || AGENTS[id]?.when || null,
      lastRun: a?.last_run_at || a?.last_session_started_at || null,
    };
  }, [items, id]);
}

/**
 * A schedule line that reads well after "runs": 'Thursdays at 12 pm' → 'on Thursdays at 12 pm',
 * 'Every day at 11 am' → 'every day at 11 am', 'Weekdays (Mon–Fri) at 11:30 am' → 'on weekdays (Mon–Fri) at 11:30 am'.
 */
export function scheduleWords(s) {
  if (!s) return null;
  const t = String(s).trim();
  if (/^(Every|Only|Off)\b/.test(t)) return t.charAt(0).toLowerCase() + t.slice(1);
  return `on ${t.replace(/^Weekdays\b/, 'weekdays')}`;
}

/** A snapshot's data, or null when it is missing or the Mac could not read its file. */
export function snapData(items, key) {
  const d = items?.[key]?.data;
  if (!d || typeof d !== 'object' || d.error) return null;
  return d;
}
