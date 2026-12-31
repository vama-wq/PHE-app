// The Leads page keeps its tab, filters and open lead in the address bar, so a reload,
// the Back button or a link from another page lands on the same view.
//
//   /leads                                   Enquiries tab, last 30 days
//   /leads?tab=enquiries&days=7&src=email    Enquiries: period (7|30|all), source, show=all (also non-enquiries)
//   /leads?tab=replies&type=interested       Replies: reply type
//   /leads?tab=all&list=israel&status=replied&prio=H&q=steel
//                                            All leads: list, status, priority, search
//   …&id=123                                 Opens lead 123 in the side panel (any tab)
//   …&id=123&suggest=interested              …with the replies agent's suggested status ready
//
// For links from other pages: list= also accepts segment=, prio= also accepts priority=,
// and a link with only list / status / prio / q (no tab) opens the "All leads" tab.
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

export const TABS = ['enquiries', 'replies', 'all'];
export const DEFAULTS = { tab: 'enquiries', days: '30', src: '', show: '', type: '', list: '', status: '', prio: '', q: '' };
const ALIASES = { list: 'segment', prio: 'priority' };
const ALL_TAB_KEYS = ['list', 'status', 'prio', 'q', 'segment', 'priority'];

/** { values, set(patch, { push }) }. set() changes several values in one go; a default value is removed. */
export function useLeadsParams() {
  const [params, setParams] = useSearchParams();

  const values = useMemo(() => {
    const v = {};
    for (const k of Object.keys(DEFAULTS)) {
      v[k] = params.get(k) ?? (ALIASES[k] ? params.get(ALIASES[k]) : null) ?? DEFAULTS[k];
    }
    if (!params.get('tab') && ALL_TAB_KEYS.some((k) => params.get(k))) v.tab = 'all';
    if (!TABS.includes(v.tab)) v.tab = DEFAULTS.tab;
    if (!['7', '30', 'all'].includes(v.days)) v.days = DEFAULTS.days;
    if (v.prio) v.prio = v.prio.toUpperCase().slice(0, 1);
    v.id = params.get('id') || '';
    v.suggest = params.get('suggest') || '';
    return v;
  }, [params]);

  // React Router's own functional update does not queue, so two quick calls would lose the
  // first. This applies every change in one go, from the address as it is right now.
  const set = useCallback((patch, { push = false } = {}) => {
    const p = new URLSearchParams(window.location.search);
    // Aliases are only read; once a value is set here it is written under its own name.
    for (const [k, alias] of Object.entries(ALIASES)) {
      if (k in patch && p.has(alias)) p.delete(alias);
    }
    // Leaving the "All leads" defaults for a link without tab= keeps it on that tab.
    if (!p.get('tab') && !('tab' in patch) && ALL_TAB_KEYS.some((k) => p.get(k))) p.set('tab', 'all');
    for (const [k, val] of Object.entries(patch)) {
      const def = DEFAULTS[k] ?? '';
      // tab is always written: without it, a remaining list/status filter would open "All leads".
      if (k === 'tab') p.set('tab', TABS.includes(val) ? val : DEFAULTS.tab);
      else if (val === undefined || val === null || val === '' || val === def) p.delete(k);
      else p.set(k, String(val));
    }
    setParams(p, { replace: !push });
  }, [setParams]);

  return { values, set };
}
