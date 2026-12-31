// Website & SEO → "Target keywords": the keyword tracker from the SEO report.
import { useId } from 'react';
import { ArrowDown, ArrowUp, Minus, Sparkles } from 'lucide-react';
import { Button, DataTable, Empty, Freshness, Pill, SearchBox, Section, cx, fmtDate, fmtNum, useQueryParam } from '../../ui';
import { FilterChips } from './bits';
import { useSetParams } from './params';
import { demandName, demandTone, fmtPos, googlePage, marketList } from './data';

const FILTERS = {
  all: { label: 'All', test: () => true },
  ranking: { label: 'Showing in Google', test: (k) => k.ranking },
  not: { label: 'Not showing yet', test: (k) => !k.ranking },
  up: { label: 'Moved up', test: (k) => k.ranking && Number(k.change) > 0 },
  down: { label: 'Dropped', test: (k) => k.ranking && Number(k.change) < 0 },
  new: { label: 'Newly showing', test: (k) => k.ranking && (k.prev_position === null || k.prev_position === undefined) },
};
const EVERY = 'Every market';

function PlaceCell({ k, prevDate }) {
  if (!k.ranking || k.position === null || k.position === undefined) {
    return <Pill tone="gray" title="Not among the Google searches the report saved">Not showing yet</Pill>;
  }
  const change = Number(k.change);
  const isNew = k.prev_position === null || k.prev_position === undefined;
  let line = null;
  if (isNew) {
    line = <Pill tone="sky" icon={Sparkles} title={prevDate ? `Not showing in the ${fmtDate(prevDate, { year: false })} report` : 'No earlier figure'}>New</Pill>;
  } else if (Number.isFinite(change) && change !== 0) {
    const up = change > 0;
    const Icon = up ? ArrowUp : ArrowDown;
    line = (
      <span className={cx('inline-flex items-center gap-0.5 text-sm font-semibold', up ? 'text-emerald-700' : 'text-amber-700')}>
        <Icon size={15} aria-hidden="true" />
        {up ? 'Up' : 'Down'} {fmtPos(Math.abs(change))}
        <span className="font-normal text-slate-500">&nbsp;(was {fmtPos(k.prev_position)})</span>
      </span>
    );
  } else {
    line = <span className="inline-flex items-center gap-0.5 text-sm text-slate-500"><Minus size={15} aria-hidden="true" />No change</span>;
  }
  return (
    <div className="whitespace-nowrap">
      <div>
        <span className="tabular text-[17px] font-bold text-slate-900">{fmtPos(k.position)}</span>
        <span className="ml-1 text-[13px] text-slate-500">({googlePage(k.position)})</span>
      </div>
      <div className="mt-0.5">{line}</div>
    </div>
  );
}

export default function Keywords({ seo, updatedAt }) {
  const all = Array.isArray(seo?.keywords) ? seo.keywords : [];
  const cmp = seo?.keywords_compared || {};
  const [filter, setFilter] = useQueryParam('kw', 'all');
  const [q, setQ] = useQueryParam('kq', '');
  const [market, setMarket] = useQueryParam('market', '');
  const selectId = useId();
  const setParams = useSetParams();

  if (!all.length) {
    return (
      <Empty title="The keyword tracker is not available yet">
        It appears after the SEO report agent runs (Mondays at 11:45 am) and your Mac sends its figures.
      </Empty>
    );
  }

  // Markets, most keywords first. Keywords meant for every market show under each market too.
  const marketCounts = {};
  all.forEach((k) => marketList(k.market).forEach((mk) => { if (mk !== EVERY) marketCounts[mk] = (marketCounts[mk] || 0) + 1; }));
  const markets = Object.entries(marketCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const everyCount = all.filter((k) => marketList(k.market).includes(EVERY)).length;

  const needle = q.trim().toLowerCase();
  const base = all.filter((k) => {
    if (market) {
      const list = marketList(k.market);
      if (!list.includes(market) && !list.includes(EVERY)) return false;
    }
    if (!needle) return true;
    return [k.keyword, k.matched_query, k.page_name, k.page].some((v) => String(v || '').toLowerCase().includes(needle));
  });
  const active = FILTERS[filter] ? filter : 'all';
  const rows = base.filter(FILTERS[active].test).map((k, i) => ({ ...k, id: `${k.keyword}-${k.page}-${i}` }));
  const count = (id) => base.filter(FILTERS[id].test).length;

  const found = all.filter(FILTERS.ranking.test).length;
  const ups = all.filter(FILTERS.up.test).length;
  const downs = all.filter(FILTERS.down.test).length;
  const news = all.filter(FILTERS.new.test).length;
  const go = (id) => setParams({ kw: id === 'all' ? '' : id, kq: '', market: '' });
  const num = (id, children) => (
    <button type="button" onClick={() => go(id)}
      className="-my-1 inline-flex min-h-[36px] items-center rounded-lg px-1 font-bold text-navy-700 underline decoration-navy-200 decoration-2 underline-offset-4 hover:bg-navy-50 hover:decoration-navy-500">
      {children}
    </button>
  );

  return (
    <Section
      title="Your target keywords"
      what={`The ${fmtNum(all.length)} search words you want PHE to be found for, and where each one stands in Google${cmp.latest ? ` in the report of ${fmtDate(cmp.latest, { year: false })}` : ''}${cmp.previous ? `, compared with ${fmtDate(cmp.previous, { year: false })}` : ''}.`}
      info='A keyword is "showing in Google" when a search containing all its words showed your site. "Not showing yet" means it was not among the Google searches the report saved, so it is not found yet or only very rarely. Place 1 is the top of Google; 1 to 10 is page 1.'
      actions={<Freshness at={updatedAt} />}
    >
      <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 text-[16px] leading-relaxed text-slate-700 shadow-sm sm:p-5">
        {num('ranking', `${fmtNum(found)} of ${fmtNum(all.length)}`)} target keywords show up in Google.
        {cmp.previous ? <> Since {fmtDate(cmp.previous, { year: false })}: {num('up', `${fmtNum(ups)} moved up`)}, {num('down', `${fmtNum(downs)} dropped`)} and {num('new', `${fmtNum(news)} ${news === 1 ? 'is' : 'are'} newly showing`)}.</> : null}
        {' '}{num('not', fmtNum(all.length - found))} {all.length - found === 1 ? 'does' : 'do'} not show yet.
      </div>

      <div className="mb-4 space-y-3">
        <FilterChips label="Show keywords" value={active} onChange={setFilter}
          options={Object.entries(FILTERS).map(([id, f]) => ({ id, label: f.label, count: count(id) }))} />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBox value={q} onChange={setQ} label="Find a keyword" placeholder="Find a keyword or page, e.g. fryer" className="w-full sm:max-w-sm" />
          <div className="flex items-center gap-2">
            <label htmlFor={selectId} className="shrink-0 text-[15px] font-medium text-slate-700">Market</label>
            <select id={selectId} value={market} onChange={(e) => setMarket(e.target.value)}
              className="h-11 min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200">
              <option value="">All markets</option>
              {markets.map(([mk, n]) => <option key={mk} value={mk}>{mk} ({fmtNum(n + everyCount)})</option>)}
            </select>
          </div>
        </div>
        {market && everyCount > 0 && (
          <p className="text-sm text-slate-500">Includes the {fmtNum(everyCount)} keywords meant for every market.</p>
        )}
      </div>

      <DataTable caption="Target keywords" rows={rows} rowKey="id" pageSize={30}
        initialSort={{ key: 'position', dir: 'asc' }}
        empty={base.length ? `No keyword is "${FILTERS[active].label.toLowerCase()}" with these filters.` : 'No keyword matches this search or market.'}
        columns={[
          { key: 'keyword', label: 'Keyword', minWidth: '14rem', sortValue: (r) => r.keyword,
            render: (r) => (
              <div>
                <div className="font-semibold text-slate-900">{r.keyword}</div>
                {r.matched_query && r.matched_query.toLowerCase() !== String(r.keyword).toLowerCase() && (
                  <div className="text-[13px] text-slate-500">Best search: &ldquo;{r.matched_query}&rdquo;</div>
                )}
              </div>
            ) },
          { key: 'position', label: 'Place in Google', sortValue: (r) => (r.ranking && r.position !== null ? Number(r.position) : null),
            render: (r) => <PlaceCell k={r} prevDate={cmp.previous} /> },
          { key: 'impressions', label: 'Impressions', align: 'right', nowrap: true, defaultDir: 'desc',
            sortValue: (r) => Number(r.impressions) || 0,
            render: (r) => <span className={cx('tabular', !r.impressions && 'text-slate-400')}>{fmtNum(r.impressions, { fallback: '0' })}</span> },
          { key: 'clicks', label: 'Clicks', align: 'right', nowrap: true, defaultDir: 'desc',
            sortValue: (r) => Number(r.clicks) || 0,
            render: (r) => <span className={cx('tabular', r.clicks ? 'font-semibold text-slate-900' : 'text-slate-400')}>{fmtNum(r.clicks, { fallback: '0' })}</span> },
          { key: 'page', label: 'Target page', minWidth: '14rem', sortValue: (r) => r.page_name || r.page,
            render: (r) => (
              <div>
                <div className="text-slate-800">{r.page_name || '—'}</div>
                {r.page && <div className="break-all text-[13px] text-slate-500">{r.page}</div>}
              </div>
            ) },
          { key: 'market', label: 'Market', minWidth: '9rem', sortValue: (r) => marketList(r.market).join(', '),
            render: (r) => <span className="text-sm text-slate-700">{marketList(r.market).join(', ') || '—'}</span> },
          { key: 'demand', label: 'Search demand', nowrap: true, sortValue: (r) => demandName(r.demand),
            render: (r) => (r.demand ? <Pill tone={demandTone(r.demand)}>{demandName(r.demand)}</Pill> : <span className="text-slate-400">—</span>) },
        ]} />

      <div className="mt-3 space-y-1 text-sm text-slate-500">
        <p>Impressions and clicks add up every saved Google search that contains the keyword, over 28 days.</p>
        <p>Target page = the page planned to rank for the keyword on the website plan. Search demand = how much search the plan expects.</p>
        {(filter !== 'all' || q || market) && (
          <Button variant="link" size="sm" onClick={() => setParams({ kw: '', kq: '', market: '' })}>Clear all filters</Button>
        )}
      </div>
    </Section>
  );
}
