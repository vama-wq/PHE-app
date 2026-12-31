// Search box at the top of every page: finds a lead by company, person, email or phone
// (GET /api/marketing/search) and opens it on the Leads page (/leads?id=<id>).
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import api, { errorText } from './api';
import { SearchBox, StatusPill, cx } from './ui';
import { segmentShort } from './labels';

export default function GlobalSearch({ autoFocus = false, onDone, className }) {
  const [q, setQ] = useState('');
  const [result, setResult] = useState({ term: '', items: [], more: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const navigate = useNavigate();
  const listId = useId();
  const wrap = useRef(null);
  const term = q.trim();

  useEffect(() => {
    let cancelled = false;
    if (term.length < 2) {
      setBusy(false); setError(null); setResult({ term: '', items: [], more: false });
      return undefined;
    }
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const res = await api.get('/marketing/search', { params: { q: term } });
        if (cancelled) return;
        setResult({ term, items: res.data?.items || [], more: !!res.data?.more });
        setActive(-1);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err);
      } finally {
        if (!cancelled) setBusy(false);
      }
    }, 200);
    return () => { cancelled = true; clearTimeout(t); };
  }, [term]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  const items = result.items;
  const choose = (item) => {
    if (!item) return;
    navigate(`/leads?id=${item.id}`);
    setQ(''); setOpen(false); setActive(-1);
    onDone?.();
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(-1, i - 1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (items.length) choose(items[active >= 0 ? active : 0]);
    } else if (e.key === 'Escape') {
      if (open) { e.stopPropagation(); setOpen(false); } else onDone?.();
    }
  };

  const showList = open && term.length >= 2;
  const optId = (i) => `${listId}-opt-${i}`;

  return (
    <div ref={wrap} className={cx('relative', className)}>
      <SearchBox value={q} onChange={(v) => { setQ(v); setOpen(true); }} autoFocus={autoFocus}
        label="Find a lead" placeholder="Find a lead: company, person, email or phone"
        inputProps={{
          role: 'combobox',
          'aria-expanded': showList,
          'aria-controls': listId,
          'aria-autocomplete': 'list',
          'aria-activedescendant': showList && active >= 0 ? optId(active) : undefined,
          onKeyDown,
          onFocus: () => setOpen(true),
        }} />
      {showList && (
        <div className="mkt-pop absolute left-0 right-0 top-full z-40 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl bg-white py-1 shadow-xl ring-1 ring-slate-200">
          <ul id={listId} role="listbox" aria-label="Matching leads">
            {items.map((p, i) => (
              <li key={p.id} id={optId(i)} role="option" aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p)} onMouseEnter={() => setActive(i)}
                className={cx('cursor-pointer px-4 py-2.5', i === active ? 'bg-navy-50' : 'hover:bg-slate-50')}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold text-slate-900">{p.company}</span>
                  <StatusPill status={p.status} />
                </div>
                <div className="mt-0.5 text-sm text-slate-500">
                  {[segmentShort(p.segment), p.contact_role, p.email, p.phone, [p.city, p.country].filter(Boolean).join(', ')]
                    .filter(Boolean).join(' · ')}
                </div>
              </li>
            ))}
          </ul>
          <div className="px-4 py-2 text-sm text-slate-500" aria-live="polite">
            {busy && <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" aria-hidden="true" /> Searching…</span>}
            {!busy && error && <span className="text-accent-700">{errorText(error)}</span>}
            {!busy && !error && result.term === term && !items.length && <>No lead matches “{term}”.</>}
            {!busy && !error && result.more && <>Showing the first {items.length} matches. Type more to narrow it down.</>}
          </div>
        </div>
      )}
    </div>
  );
}
