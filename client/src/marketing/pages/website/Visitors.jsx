// Website & SEO → "Visitors": how people reach phe.co.in, from where, and what they open (Google Analytics).
import { Card, DataTable, Empty, Freshness, Section, fmtDate, fmtNum } from '../../ui';
import { BarList, ChangeLine, ExtLink } from './bits';
import { changeOf, channelName, channelWhat, compareReports, isOldAddress, niceRange, pageTitle, pathOf, siteUrl } from './data';

export default function Visitors({ seo, updatedAt }) {
  const latest = seo?.latest || {};
  const ga = latest.ga4 || null;
  const trend = Array.isArray(seo?.trend) ? seo.trend : [];
  const range = niceRange(ga?.range);

  if (!ga) {
    return (
      <Empty title="Visitor figures are not available yet">
        {latest.note
          ? `The last report could not read Google Analytics. ${latest.note}`
          : 'They appear after the next SEO report (Mondays at 11:45 am) reads Google Analytics.'}
      </Empty>
    );
  }

  const users = ga.users;
  const channels = Array.isArray(ga.channels) ? ga.channels : [];
  const channelTotal = channels.reduce((s, c) => s + (Number(c.users) || 0), 0);

  const channelRows = channels.map((c) => {
    const cmp = compareReports(trend, (p) => (p.channels ? (p.channels[c.channel] ?? null) : null));
    const ch = changeOf(cmp);
    return {
      key: c.channel,
      label: channelName(c.channel),
      sub: channelWhat(c.channel),
      value: c.users,
      muted: c.channel === 'Unassigned',
      extra: ch.text && cmp.prev !== null && c.channel !== 'Unassigned' ? <ChangeLine change={ch} /> : null,
    };
  });

  const countries = (Array.isArray(ga.countries) ? ga.countries : []).map((c) => ({ key: c.country, label: c.country, value: c.users }));
  const pages = (Array.isArray(ga.pages) ? ga.pages : []).map((p, i) => ({ ...p, id: `${p.page}-${i}` }));
  const top = channels[0];

  return (
    <div className="space-y-10">
      <Section
        title="How people find you"
        what={`Where your ${fmtNum(users)} visitors (${range || 'last 28 days'}) came from, as Google Analytics sorts them. Arrows compare with the report before.`}
        info="Google Analytics puts every visit in one group by how it started: a search, a typed address, another website, an AI assistant and so on. The share is out of all visitors in the list."
        actions={<Freshness at={updatedAt} />}
      >
        <Card
          title={top && channelTotal > 0
            ? `${channelName(top.channel)} brings the most visitors: ${Math.round((Number(top.users) / channelTotal) * 100)}%`
            : 'Visitors by how they arrived'}
          what={`${fmtNum(channelTotal)} visitors${range ? `, ${range}` : ''}`}>
          <BarList rows={channelRows} total={channelTotal} unit="visitors" limit={10}
            empty="Not available yet: this report did not list channels." />
        </Card>
      </Section>

      <div className="grid grid-cols-1 gap-10 xl:grid-cols-2 xl:gap-6">
        <Section title="Where visitors are" what={`Visitors by country, ${range || 'last 28 days'} (top ${fmtNum(countries.length)}).`}
          actions={<Freshness at={updatedAt} />}>
          <Card>
            <BarList rows={countries} total={users} unit="visitors" limit={10}
              empty="Not available yet: this report did not list countries." />
            <p className="mt-3 text-sm text-slate-500">The share is out of all {fmtNum(users)} visitors, so the list adds up to less than 100%.</p>
          </Card>
        </Section>

        <Section title="Pages people opened most" what={`Page views by page, ${range || 'last 28 days'} (top ${fmtNum(pages.length)}). Tap a page to open it on phe.co.in.`}
          actions={<Freshness at={updatedAt} />}>
          <DataTable caption="Most-viewed pages" rows={pages} rowKey="id" pageSize={10}
            empty="Not available yet: this report did not list pages."
            columns={[
              { key: 'page', label: 'Page', minWidth: '13rem', sortValue: (r) => pageTitle(r.page),
                render: (r) => (
                  <div>
                    <ExtLink href={siteUrl(r.page)}>{pageTitle(r.page)}</ExtLink>
                    <div className="break-all text-[13px] text-slate-500">{pathOf(r.page)}{isOldAddress(r.page) ? ' · old site address' : ''}</div>
                  </div>
                ) },
              { key: 'views', label: 'Page views', align: 'right', nowrap: true, sortValue: (r) => Number(r.views) || 0, defaultDir: 'desc',
                render: (r) => <span className="tabular font-semibold">{fmtNum(r.views, { fallback: '—' })}</span> },
            ]} />
        </Section>
      </div>

      <p className="text-sm text-slate-500">
        All figures on this tab are from the SEO report of {fmtDate(latest.date)}.
        LinkedIn and YouTube figures are on the Social &amp; LinkedIn page.
      </p>
    </div>
  );
}
