// Website & SEO → "Trends": one point per weekly SEO report, plus every report in one table.
import { useState } from 'react';
import { FileText } from 'lucide-react';
import { Card, DataTable, Drawer, Empty, Freshness, KeyValue, Pill, Section, fmtDate, fmtNum, useQueryParam } from '../../ui';
import LineChart from './LineChart';
import { Segmented } from './bits';
import { channelName, fmtPct, fmtPos, methodName, niceRange, plainNote } from './data';

/** Which reports could not read a figure, in words ("7 Dec"). */
function missingDates(trend, get) {
  return trend.filter((p) => {
    const v = get(p);
    return v === null || v === undefined;
  }).map((p) => fmtDate(p.date, { year: false }));
}

function GapNote({ trend, get, what }) {
  const gaps = missingDates(trend, get);
  if (!gaps.length) return null;
  return (
    <p className="mt-2 text-sm text-slate-500">
      No {what} for {gaps.join(', ')}: not read that week. The dashed line just joins the reports either side.
    </p>
  );
}

const dash = (v) => (v === null || v === undefined ? null : v);
const n = (v) => (v === null || v === undefined ? null : fmtNum(v));

/** Every figure of one report, in plain words. */
function ReportDrawer({ report, onClose }) {
  const r = report || {};
  const g28 = r.gsc_28 || {};
  const g7 = r.gsc_7 || {};
  const ga = r.ga4 || {};
  const methods = ga.leads_by_method ? Object.entries(ga.leads_by_method).map(([k, v]) => `${fmtNum(v)} ${methodName(k)}`).join(' · ') : null;
  const channels = r.channels ? Object.entries(r.channels).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${channelName(k)} ${fmtNum(v)}`).join(' · ') : null;
  return (
    <Drawer open={!!report} onClose={onClose} title={report ? `SEO report of ${fmtDate(r.date, { weekday: true })}` : ''}
      subtitle="Every figure this report saved. A missing line means it was not read that week.">
      {report && (
        <div className="space-y-6">
          {r.note && (
            <div className="rounded-xl bg-amber-50 p-4 text-[15px] text-amber-900 ring-1 ring-amber-200">
              <div className="font-semibold">Note from the agent</div>
              <p className="mt-1">{plainNote(r.note)}</p>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-[16px] font-semibold text-slate-900">Google, last 28 days</h3>
            <KeyValue items={[
              ['Clicks', n(g28.clicks)], ['Impressions', n(g28.impressions)],
              ['Click rate', g28.ctr !== undefined && g28.ctr !== null ? fmtPct(g28.ctr) : null], ['Average place', dash(g28.position) !== null ? fmtPos(g28.position) : null],
            ]} />
          </div>
          <div>
            <h3 className="mb-2 text-[16px] font-semibold text-slate-900">Google, last 7 days</h3>
            <KeyValue items={[
              ['Clicks', n(g7.clicks)], ['Impressions', n(g7.impressions)],
              ['Click rate', g7.ctr !== undefined && g7.ctr !== null ? fmtPct(g7.ctr) : null], ['Average place', dash(g7.position) !== null ? fmtPos(g7.position) : null],
            ]} />
          </div>
          <div>
            <h3 className="mb-2 text-[16px] font-semibold text-slate-900">Website visitors (Google Analytics)</h3>
            {r.ga4 ? (
              <KeyValue items={[
                ['Counted', niceRange(ga.range)], ['Visitors', n(ga.users)], ['Visits', n(ga.sessions)], ['Page views', n(ga.views)],
                ['Leads (button taps)', n(ga.leads)], ['People who tapped', n(ga.lead_users)], ['Taps by button', methods], ['How they arrived', channels],
              ]} />
            ) : <p className="text-[15px] text-slate-500">Not read for this report.</p>}
          </div>
          {r.bing_28 && (
            <div>
              <h3 className="mb-2 text-[16px] font-semibold text-slate-900">Bing, last 28 days</h3>
              <KeyValue items={[['Clicks', n(r.bing_28.clicks)], ['Impressions', n(r.bing_28.impressions)]]} />
            </div>
          )}
          <p className="text-sm text-slate-500">LinkedIn and YouTube figures from these reports are on the Social &amp; LinkedIn page.</p>
        </div>
      )}
    </Drawer>
  );
}

export default function Trends({ seo, updatedAt }) {
  const trend = Array.isArray(seo?.trend) ? seo.trend : [];
  const [range, setRange] = useQueryParam('range', '28');
  const [open, setOpen] = useState(null);
  const g = (p) => (range === '7' ? p.gsc_7 : p.gsc_28);
  const days = range === '7' ? 7 : 28;

  if (!trend.length) {
    return (
      <Empty title="No reports yet">
        The charts fill in after the SEO report agent runs (Mondays at 11:45 am) and your Mac sends its figures.
      </Empty>
    );
  }

  const first = trend[0]?.date;
  const last = trend[trend.length - 1]?.date;
  const tableRows = [...trend].reverse().map((p) => ({ ...p, id: p.date }));

  return (
    <div className="space-y-10">
      <Section
        title="How the numbers moved, report by report"
        what={`One point for each weekly SEO report: ${fmtNum(trend.length)} reports from ${fmtDate(first, { year: false })} to ${fmtDate(last)}. Hover or tap a point to read it.`}
        info="Each report counts Google over the days before it ran (28 days, or 7 if you switch below), and visitors and leads over the 28 days before it. So each point is a rolling total, not one week on its own."
        actions={<Freshness at={updatedAt} />}
      >
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <span className="text-[15px] font-medium text-slate-700">Google figures counted over</span>
          <Segmented label="Google figures counted over" value={range === '7' ? '7' : '28'} onChange={setRange}
            options={[{ id: '28', label: '28 days' }, { id: '7', label: '7 days' }]} />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card title="Google clicks" what={`People who clicked through to phe.co.in from a Google search, in the ${days} days before each report.`}>
            <LineChart points={trend} ariaLabel={`Google clicks over ${days} days, per report`}
              series={[{ key: 'clicks', label: 'Clicks', get: (p) => g(p)?.clicks }]} />
            <GapNote trend={trend} get={(p) => g(p)?.clicks} what="Google figures" />
          </Card>

          <Card title="Google impressions" what={`How many times phe.co.in showed up in Google results (seen, not clicked), in the ${days} days before each report.`}>
            <LineChart points={trend} ariaLabel={`Google impressions over ${days} days, per report`}
              series={[{ key: 'impressions', label: 'Impressions', get: (p) => g(p)?.impressions }]} />
            <GapNote trend={trend} get={(p) => g(p)?.impressions} what="Google figures" />
          </Card>

          <Card title="Average place in Google results"
            what="1 is the very top of the page. Lower numbers are better, so this chart is drawn upside down: a line going up means you moved up."
            info="Google's average across every search that showed your site. A position of 6.5 means you usually appear around the 6th or 7th result, which is page 1.">
            <LineChart points={trend} invert floor={1} format={(v) => fmtPos(v)} ariaLabel={`Average Google position over ${days} days, per report. Lower is better.`}
              series={[{ key: 'position', label: 'Average position', get: (p) => g(p)?.position }]} />
            <GapNote trend={trend} get={(p) => g(p)?.position} what="Google figures" />
          </Card>

          <Card title="Website visitors" what="From Google Analytics, each over the 28 days before the report: people (visitors), their visits, and the pages they opened."
            info="One person can visit more than once, and each visit can open several pages. That is why page views are higher than visits, and visits higher than visitors.">
            <LineChart points={trend} ariaLabel="Website visitors, visits and page views per report"
              tooltipExtra={(p) => (p.ga4?.range ? `Counted ${niceRange(p.ga4.range)}` : null)}
              series={[
                { key: 'users', label: 'Visitors', get: (p) => p.ga4?.users },
                { key: 'sessions', label: 'Visits', get: (p) => p.ga4?.sessions },
                { key: 'views', label: 'Page views', get: (p) => p.ga4?.views },
              ]} />
            <GapNote trend={trend} get={(p) => p.ga4?.users} what="visitor figures" />
          </Card>

          <Card title="Leads from the website" className="lg:col-span-2"
            what="Taps on the WhatsApp, phone or email buttons on phe.co.in (leads), and how many different people tapped, each over the 28 days before the report."
            info="A tap is counted when someone presses a contact button. Not every tap turns into a message, so real enquiries are fewer; those are on the Leads page.">
            <LineChart points={trend} ariaLabel="Website leads and people who tapped, per report"
              tooltipExtra={(p) => (p.ga4?.range ? `Counted ${niceRange(p.ga4.range)}` : null)}
              series={[
                { key: 'leads', label: 'Button taps (leads)', get: (p) => p.ga4?.leads },
                { key: 'lead_users', label: 'People who tapped', get: (p) => p.ga4?.lead_users },
              ]} />
            <GapNote trend={trend} get={(p) => p.ga4?.leads} what="lead figures" />
          </Card>
        </div>
      </Section>

      <Section
        title="Every report in one table"
        what="The same figures as the charts, newest report first. Tap a report to see every figure it saved and the agent's note."
        actions={<Freshness at={updatedAt} />}
      >
        <DataTable caption="Every SEO report" rows={tableRows} rowKey="id" initialSort={{ key: 'date', dir: 'desc' }} pageSize={20}
          onRowClick={(r) => setOpen(r)}
          columns={[
            { key: 'date', label: 'Report', nowrap: true, sortValue: (r) => r.date, defaultDir: 'desc', minWidth: '8.5rem',
              render: (r) => <span className="font-semibold text-slate-900">{fmtDate(r.date, { weekday: true })}</span> },
            { key: 'clicks', label: `Google clicks (${days} days)`, align: 'right', sortValue: (r) => g(r)?.clicks ?? null,
              render: (r) => <span className="tabular">{fmtNum(g(r)?.clicks, { fallback: '—' })}</span> },
            { key: 'impressions', label: 'Impressions', align: 'right', sortValue: (r) => g(r)?.impressions ?? null,
              render: (r) => <span className="tabular">{fmtNum(g(r)?.impressions, { fallback: '—' })}</span> },
            { key: 'position', label: 'Average place', align: 'right', sortValue: (r) => g(r)?.position ?? null,
              render: (r) => <span className="tabular">{fmtPos(g(r)?.position, '—')}</span> },
            { key: 'users', label: 'Visitors (28 days)', align: 'right', sortValue: (r) => r.ga4?.users ?? null,
              render: (r) => <span className="tabular">{fmtNum(r.ga4?.users, { fallback: '—' })}</span> },
            { key: 'leads', label: 'Leads (28 days)', align: 'right', sortValue: (r) => r.ga4?.leads ?? null,
              render: (r) => <span className="tabular">{fmtNum(r.ga4?.leads, { fallback: '—' })}</span> },
            { key: 'bing', label: 'Bing clicks (28 days)', align: 'right', sortValue: (r) => r.bing_28?.clicks ?? null,
              render: (r) => <span className="tabular">{fmtNum(r.bing_28?.clicks, { fallback: '—' })}</span> },
            { key: 'note', label: 'Note', nowrap: true,
              render: (r) => (r.note ? <Pill tone="amber" icon={FileText}>Has a note</Pill> : <span className="text-slate-400">—</span>) },
          ]} />
        <p className="mt-2 text-sm text-slate-500">A dash (—) means that figure was not read for that report. Tap any row to open that report.</p>
        <ReportDrawer report={open} onClose={() => setOpen(null)} />
      </Section>
    </div>
  );
}
