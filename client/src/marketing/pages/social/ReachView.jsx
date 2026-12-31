// "Reach" part of the Social & LinkedIn page: LinkedIn page followers and impressions, YouTube
// subscribers and views, from the weekly SEO report (the Mac's "seo" snapshot, trend[]).
// Each figure is the newest report that has it, compared with the report before that.
import { useMemo } from 'react';
import { Eye, Linkedin, MapPin, Youtube } from 'lucide-react';
import {
  Button, Callout, Card, DataTable, Empty, Freshness, KeyValue, Loading, Section, StatGrid, fmtDate, fmtNum,
} from '../../ui';
import { Change, snapData } from './shared';

/** Newest trend point where pick(point) has a value, and the one before it that also has it. */
function latestPair(trend, pick) {
  const withIt = trend.filter((t) => { const v = pick(t); return v !== null && v !== undefined; });
  const now = withIt[withIt.length - 1] || null;
  const before = withIt[withIt.length - 2] || null;
  return { now, before, value: now ? pick(now) : null, prev: before ? pick(before) : null };
}

function Figure({ label, meaning, pair, decimals, info, newestDate }) {
  const missing = pair.value === null || pair.value === undefined;
  return (
    <div className="h-full rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="tabular text-[30px] font-bold leading-none tracking-tight text-navy">
        {missing
          ? <span className="text-base font-medium tracking-normal text-slate-500">Not available yet</span>
          : fmtNum(pair.value, decimals !== undefined ? { decimals } : {})}
      </div>
      <div className="mt-2 text-[15px] font-semibold leading-snug text-slate-800">{label}</div>
      {meaning && <div className="mt-0.5 text-sm leading-snug text-slate-500">{meaning}</div>}
      {!missing && (
        <div className="mt-2">
          <Change now={pair.value} before={pair.prev} since={pair.before?.date} decimals={decimals} />
        </div>
      )}
      {/* Only when this figure is older than the newest report (that week could not read it). */}
      {!missing && pair.now?.date && pair.now.date !== newestDate && (
        <div className="mt-1 text-sm text-amber-700">From the report of {fmtDate(pair.now.date, { year: false })}</div>
      )}
      {info && <div className="mt-1 text-sm text-slate-500">{info}</div>}
    </div>
  );
}

export default function ReachView({ items, snapLoading }) {
  const seo = snapData(items, 'seo');
  const updatedAt = items?.seo?.updated_at;
  const trend = useMemo(() => (Array.isArray(seo?.trend) ? seo.trend : []), [seo]);

  const li = {
    followers: latestPair(trend, (t) => t.linkedin?.followers),
    impressions: latestPair(trend, (t) => t.linkedin?.impressions),
    newFollowers: latestPair(trend, (t) => t.linkedin?.new_followers_30d),
    pageViews: latestPair(trend, (t) => t.linkedin?.page_views),
  };
  const yt = {
    subscribers: latestPair(trend, (t) => t.youtube?.subscribers),
    views: latestPair(trend, (t) => t.youtube?.views_28),
    hours: latestPair(trend, (t) => t.youtube?.watch_hours_28),
  };
  const liRange = li.impressions.now?.linkedin?.range || li.followers.now?.linkedin?.range || null;
  const latestLi = seo?.latest?.linkedin || null;
  const latestYt = seo?.latest?.youtube || null;
  const newest = trend[trend.length - 1] || null;
  const newestMissing = newest && !newest.linkedin && !newest.youtube;

  const history = [...trend].reverse();
  const cell = (v, d) => (v === null || v === undefined ? <span className="text-slate-400">not read</span> : fmtNum(v, d !== undefined ? { decimals: d } : {}));
  const columns = [
    { key: 'date', label: 'Report', nowrap: true, minWidth: '7.5rem', sortValue: (t) => t.date, render: (t) => fmtDate(t.date) },
    { key: 'lf', label: 'LinkedIn followers', align: 'right', sortValue: (t) => t.linkedin?.followers, render: (t) => cell(t.linkedin?.followers) },
    { key: 'li', label: 'LinkedIn impressions (30 days)', align: 'right', sortValue: (t) => t.linkedin?.impressions, render: (t) => cell(t.linkedin?.impressions) },
    { key: 'ys', label: 'YouTube subscribers', align: 'right', sortValue: (t) => t.youtube?.subscribers, render: (t) => cell(t.youtube?.subscribers) },
    { key: 'yv', label: 'YouTube views (28 days)', align: 'right', sortValue: (t) => t.youtube?.views_28, render: (t) => cell(t.youtube?.views_28) },
    { key: 'note', label: 'Note', minWidth: '14rem',
      render: (t) => (t.linkedin || t.youtube || !t.note ? <span className="text-slate-400">—</span> : <span className="text-sm text-slate-600">{t.note}</span>) },
  ];

  return (
    <Section
      title="Reach: how many people see PHE on LinkedIn and YouTube"
      what="Figures from the weekly SEO report (Mondays). Each number is compared with the report before it."
      info="Impressions = how many times your LinkedIn posts and page were shown on screen, over about 30 days. Views = how many times your YouTube videos were watched in the last 28 days. Google and website figures are on the Website & SEO page.">
      {snapLoading && !seo && <Loading label="Loading reach figures…" rows={4} />}
      {!snapLoading && !seo && (
        <Empty icon={Eye} title="Reach figures not available yet">
          They come from the weekly SEO report on your Mac. They appear here after its next update.
        </Empty>
      )}
      {seo && (
        <div className="space-y-6">
          {newestMissing && (
            <Callout tone="warn" title={`The report of ${fmtDate(newest.date, { year: false })} could not read LinkedIn or YouTube`}>
              {newest.note || 'No reason was recorded.'} The figures below are from the newest report that had them.
            </Callout>
          )}

          <Card title={<span className="inline-flex items-center gap-2"><Linkedin size={20} className="text-navy" aria-hidden="true" /> LinkedIn company page</span>}
            what={liRange ? `Your Peena Heat Elements page. Period: ${liRange}.` : 'Your Peena Heat Elements page on LinkedIn.'}>
            <div className="space-y-4">
              <StatGrid cols={4}>
                <Figure label="Followers" meaning="people who follow the PHE page" pair={li.followers} newestDate={newest?.date} />
                <Figure label="Impressions" meaning="times your posts and page were seen, about 30 days" pair={li.impressions} newestDate={newest?.date} />
                <Figure label="New followers" meaning="joined in the last 30 days" pair={li.newFollowers} newestDate={newest?.date} />
                <Figure label="Page views" meaning="visits to the page, about 30 days" pair={li.pageViews} newestDate={newest?.date} />
              </StatGrid>
              {latestLi && (
                <KeyValue items={[
                  ['Reactions, comments, reposts', [latestLi.reactions, latestLi.comments, latestLi.reposts].some((v) => v !== null && v !== undefined)
                    ? `${fmtNum(latestLi.reactions, { fallback: '–' })} reactions · ${fmtNum(latestLi.comments, { fallback: '–' })} comments · ${fmtNum(latestLi.reposts, { fallback: '–' })} reposts`
                    : null],
                  ['Different visitors', latestLi.unique_visitors !== null && latestLi.unique_visitors !== undefined ? `${fmtNum(latestLi.unique_visitors)} people visited the page` : null],
                  ['Where followers are', Array.isArray(latestLi.top_locations) && latestLi.top_locations.length
                    ? <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">{latestLi.top_locations.map((l) => (
                      <span key={l} className="inline-flex items-center gap-1"><MapPin size={14} aria-hidden="true" className="text-slate-400" />{l}</span>
                    ))}</span>
                    : null],
                  ['Posts in the report', latestLi.posts_note || (Array.isArray(latestLi.posts) && latestLi.posts.length ? `${fmtNum(latestLi.posts.length)} posts listed` : null)],
                ]} />
              )}
            </div>
          </Card>

          <Card title={<span className="inline-flex items-center gap-2"><Youtube size={20} className="text-navy" aria-hidden="true" /> YouTube channel</span>}
            what="Your Shorts on YouTube. Views and watch time cover the last 28 days.">
            <div className="space-y-4">
              <StatGrid cols={3}>
                <Figure label="Subscribers" meaning="people subscribed to the channel" pair={yt.subscribers} newestDate={newest?.date} />
                <Figure label="Views" meaning="times your videos were watched, last 28 days" pair={yt.views} newestDate={newest?.date} />
                <Figure label="Watch time" meaning="hours watched, last 28 days" pair={yt.hours} decimals={1} newestDate={newest?.date} />
              </StatGrid>
              {latestYt && (
                <KeyValue items={[
                  ['Monthly audience', latestYt.monthly_audience !== null && latestYt.monthly_audience !== undefined ? `${fmtNum(latestYt.monthly_audience)} different viewers in a month` : null],
                  ['Latest Short', latestYt.latest_short
                    ? `${latestYt.latest_short}${latestYt.latest_short_views !== null && latestYt.latest_short_views !== undefined ? ` (${fmtNum(latestYt.latest_short_views)} views)` : ''}`
                    : null],
                ]} />
              )}
            </div>
          </Card>

          <div className="space-y-3">
            <h3 className="text-[18px] font-semibold text-slate-900">Every report so far</h3>
            <p className="text-[15px] text-slate-600">One row per weekly report, newest first. "not read" means the report could not open that site that week.</p>
            <DataTable columns={columns} rows={history} rowKey="date" caption="Reach history" pageSize={10} empty="No reports yet." />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Freshness at={updatedAt} />
            <Button to="/website" variant="secondary" size="sm">See Google and website figures</Button>
          </div>
        </div>
      )}
    </Section>
  );
}
