// Website & SEO → "Google searches": what people typed, which pages Google sent them to, and from which country.
import { Card, DataTable, Empty, Freshness, Pill, SearchBox, Section, fmtDate, fmtNum, useQueryParam } from '../../ui';
import { ExtLink } from './bits';
import { dmyToIso, fmtPct, fmtPos, googlePage, isOldAddress, pageTitle, pathOf, siteUrl } from './data';

const BRAND = /\bpeena\b|\bphe\b/i;

function Position({ value }) {
  if (value === null || value === undefined) return <span className="text-slate-400">—</span>;
  return (
    <span className="whitespace-nowrap">
      <span className="tabular font-semibold text-slate-900">{fmtPos(value)}</span>
      <span className="ml-1 text-[13px] text-slate-500">({googlePage(value)})</span>
    </span>
  );
}

const numCol = (key, label, extra = {}) => ({
  key, label, align: 'right', nowrap: true, defaultDir: 'desc',
  sortValue: (r) => (r[key] === null || r[key] === undefined ? null : Number(r[key])),
  render: (r) => <span className="tabular">{fmtNum(r[key], { fallback: '—' })}</span>,
  ...extra,
});
const ctrCol = {
  key: 'ctr', label: 'Click rate', align: 'right', nowrap: true, defaultDir: 'desc',
  sortValue: (r) => (r.ctr === null || r.ctr === undefined ? null : Number(r.ctr)),
  render: (r) => <span className="tabular text-slate-600">{fmtPct(r.ctr)}</span>,
};
const posCol = {
  key: 'position', label: 'Average place', align: 'right', nowrap: true,
  sortValue: (r) => (r.position === null || r.position === undefined ? null : Number(r.position)),
  render: (r) => <Position value={r.position} />,
};

export default function Searches({ seo, updatedAt }) {
  const latest = seo?.latest || {};
  const [q, setQ] = useQueryParam('q', '');
  const lastDay = dmyToIso(latest.gsc_last_day);
  const period = lastDay ? `the 28 days to ${fmtDate(lastDay, { year: false })}` : 'the last 28 days';

  const queries = (Array.isArray(latest.top_queries) ? latest.top_queries : []).map((r, i) => ({ ...r, id: `${r.query}-${i}`, rank: i + 1 }));
  const needle = q.trim().toLowerCase();
  const shownQueries = needle ? queries.filter((r) => String(r.query || '').toLowerCase().includes(needle)) : queries;
  const pages = (Array.isArray(latest.top_pages) ? latest.top_pages : []).map((r, i) => ({ ...r, id: `${r.page}-${i}` }));
  const countries = (Array.isArray(latest.countries) ? latest.countries : []).map((r, i) => ({ ...r, id: `${r.country}-${i}` }));

  if (!queries.length && !pages.length) {
    return (
      <Empty title="Search figures are not available yet">
        They appear after the SEO report agent reads Google Search Console (Mondays at 11:45 am).
      </Empty>
    );
  }

  const totalQueries = latest.queries_total_in_gsc;
  const topQuery = queries[0];

  return (
    <div className="space-y-10">
      <Section
        title="What people searched on Google"
        what={`The searches that brought the most clicks to phe.co.in in ${period}${totalQueries ? `. Your site showed up for ${fmtNum(totalQueries)} different searches; here are the top ${fmtNum(queries.length)}` : ''}.`}
        info="Clicks = people who clicked through to your site. Impressions = times your site was shown for that search. Click rate = clicks out of impressions. Average place = where you usually appear (1 is the top; 1 to 10 is page 1). Google hides rare searches for privacy, so these clicks add up to fewer than your total Google clicks."
        actions={<Freshness at={updatedAt} />}
      >
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <SearchBox value={q} onChange={setQ} label="Find a search" placeholder="Find a search, e.g. defrost" className="w-full sm:max-w-sm" />
          <p className="text-sm text-slate-500">
            {needle ? `${fmtNum(shownQueries.length)} of ${fmtNum(queries.length)} searches match` : topQuery ? `Most clicks: "${topQuery.query}"` : null}
          </p>
        </div>
        <DataTable caption="Top Google searches" rows={shownQueries} rowKey="id" pageSize={25}
          empty={needle ? `No saved search contains "${q.trim()}". Only the top ${fmtNum(queries.length)} searches are kept here.` : 'Not available yet.'}
          columns={[
            { key: 'query', label: 'What they typed', minWidth: '14rem', sortValue: (r) => r.query,
              render: (r) => (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{r.query}</span>
                  {BRAND.test(r.query || '') && <Pill tone="navy" title="This search has your company name in it">Your name</Pill>}
                </span>
              ) },
            numCol('clicks', 'Clicks', { render: (r) => <span className="tabular font-semibold text-slate-900">{fmtNum(r.clicks, { fallback: '—' })}</span> }),
            numCol('impressions', 'Impressions'),
            ctrCol,
            posCol,
          ]} />
      </Section>

      <Section
        title="Pages Google sends people to"
        what={`Your pages by clicks from Google in ${period} (top ${fmtNum(pages.length)}). Tap a page to open it on phe.co.in.`}
        actions={<Freshness at={updatedAt} />}
      >
        <DataTable caption="Top pages in Google" rows={pages} rowKey="id" pageSize={15}
          empty="Not available yet: this report did not list pages."
          columns={[
            { key: 'page', label: 'Page', minWidth: '15rem', sortValue: (r) => pageTitle(r.page),
              render: (r) => (
                <div>
                  <ExtLink href={siteUrl(r.page)}>{pageTitle(r.page)}</ExtLink>
                  <div className="break-all text-[13px] text-slate-500">{pathOf(r.page)}{isOldAddress(r.page) ? ' · old site address' : ''}</div>
                </div>
              ) },
            numCol('clicks', 'Clicks', { render: (r) => <span className="tabular font-semibold text-slate-900">{fmtNum(r.clicks, { fallback: '—' })}</span> }),
            numCol('impressions', 'Impressions'),
            ctrCol,
            posCol,
          ]} />
      </Section>

      <Section
        title="Google searches by country"
        what={`Where the people searching were, in ${period}. This is Google Search only; website visitors by country are on the Visitors tab.`}
        actions={<Freshness at={updatedAt} />}
      >
        {countries.length ? (
          <DataTable caption="Google searches by country" rows={countries} rowKey="id" pageSize={15}
            columns={[
              { key: 'country', label: 'Country', minWidth: '10rem', sortValue: (r) => r.country,
                render: (r) => <span className="font-medium text-slate-900">{r.country}</span> },
              numCol('clicks', 'Clicks', { render: (r) => <span className="tabular font-semibold text-slate-900">{fmtNum(r.clicks, { fallback: '—' })}</span> }),
              numCol('impressions', 'Impressions'),
              ctrCol,
              posCol,
            ]} />
        ) : (
          <Card><p className="text-[15px] text-slate-500">Not available yet: this report did not list countries.</p></Card>
        )}
      </Section>
    </div>
  );
}
