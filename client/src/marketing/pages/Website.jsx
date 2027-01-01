// Website & SEO (route /marketing/website). Everything here comes from the `seo` and `blog`
// snapshots the Mac sends (MARKETING_SNAPSHOTS.md). Nothing on this page changes the website;
// the Blog agent does that, and only after her yes in its chat. The Blog tab's topic buttons only
// ask Claude to update the blog list on her Mac (requests/).
//
// Layout: what each agent does → this week at a glance (5 tiles + "worth knowing") →
// tabs (kept in ?view=): Trends · Visitors · Leads · Google searches · Target keywords · Blog.
// Helpers live in ./website/.
import { useRef } from 'react';
import {
  ArrowDown, ArrowUp, BarChart3, ChevronRight, ExternalLink, Eye, FileText, Gauge, Globe, Hand, LineChart as LineIcon, ListChecks,
  MousePointerClick, PenLine, RefreshCw, Search, Target, TrendingUp, Users,
} from 'lucide-react';
import {
  Button, Callout, Card, ErrorBox, Freshness, Loading, Page, Pill, Section, Tabs, fmtDate, fmtNum, fmtRel, plural,
  useNow, useQueryParam,
} from '../ui';
import { useSnapshots } from '../useSnapshots';
import { AGENTS } from '../labels';
import { KpiTile } from './website/bits';
import {
  changeOf, channelName, compareReports, daysSince, dmyToIso, fmtPos, methodName, niceRange, nextWeeklyRun, pageTitle, readSnap,
} from './website/data';
import { useSetParams } from './website/params';
import Trends from './website/Trends';
import Visitors from './website/Visitors';
import Leads from './website/Leads';
import Searches from './website/Searches';
import Keywords from './website/Keywords';
import Blog from './website/Blog';

const VIEWS = [
  { id: 'trends', label: 'Trends', icon: LineIcon },
  { id: 'visitors', label: 'Visitors', icon: Users },
  { id: 'leads', label: 'Leads', icon: Hand },
  { id: 'searches', label: 'Searches', icon: Search },
  { id: 'keywords', label: 'Keywords', icon: Target },
  { id: 'blog', label: 'Blog', icon: PenLine },
];

// ── Which agent does what ───────────────────────────────────────────────────

function AgentRow({ icon: Icon, name, when, what, agent, fallbackWhen }) {
  const now = useNow(60000);
  const next = agent?.mode === 'timer' ? nextWeeklyRun(agent.cron, now) : null;
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-navy-50 text-navy">
        <Icon size={20} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[16px] font-semibold text-slate-900">{name}</span>
          <Pill tone="navy">{agent?.schedule_human || when || fallbackWhen}</Pill>
        </div>
        <p className="mt-1 text-[15px] text-slate-700">{what}</p>
        <p className="mt-1 text-sm text-slate-500">
          {agent?.last_run_at ? `Last ran ${fmtRel(agent.last_run_at, { now })} (${fmtDate(agent.last_run_at, { time: true, year: false })})` : 'Last run: not available yet'}
          {next ? ` · Next: ${fmtDate(next, { weekday: true, time: true, year: false })}` : ''}
        </p>
      </div>
    </div>
  );
}

function WhichAgent({ agentsItem }) {
  const { data } = readSnap(agentsItem);
  const list = Array.isArray(data?.agents) ? data.agents : [];
  const seoAgent = list.find((a) => a.id === 'phe-seo-report');
  const blogAgent = list.find((a) => a.id === 'phe-blog-agent');
  return (
    <Card title="Which agent does what" what="Two agents look after the website. Only one of them can change it."
      footer={<Freshness at={agentsItem?.updated_at} />}>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <AgentRow icon={BarChart3} name="SEO report agent" agent={seoAgent} fallbackWhen={AGENTS['phe-seo-report']?.when || 'Mondays, 11:45 am'}
          what="Only READS Google, Bing, LinkedIn and YouTube figures and emails you the report. It never changes the website." />
        <AgentRow icon={PenLine} name="Blog agent" agent={blogAgent} when="Run now only"
          what="The only one that CHANGES the website: it writes a topic you approved and publishes it only after your yes in its chat." />
      </div>
    </Card>
  );
}

// ── This week at a glance ───────────────────────────────────────────────────

function Glance({ seo, blog, updatedAt, go }) {
  const trend = Array.isArray(seo?.trend) ? seo.trend : [];
  const L = seo?.latest || {};
  const ga = L.ga4 || null;
  const lastDay = dmyToIso(L.gsc_last_day);
  const gRange = lastDay ? `the 28 days to ${fmtDate(lastDay, { year: false })}` : 'the last 28 days';
  const aRange = niceRange(ga?.range);

  const pick = (get, fallback) => {
    const c = compareReports(trend, get);
    if (c.now === null && fallback !== null && fallback !== undefined) return { now: Number(fallback), prev: null, prevDate: null };
    return c;
  };
  const clicks = pick((p) => p.gsc_28?.clicks, L.gsc_28_totals?.clicks);
  const impressions = pick((p) => p.gsc_28?.impressions, L.gsc_28_totals?.impressions);
  const position = pick((p) => p.gsc_28?.position, L.gsc_28_totals?.position);
  const users = pick((p) => p.ga4?.users, ga?.users);
  const leads = pick((p) => p.ga4?.leads, ga?.leads);

  const methods = (Array.isArray(ga?.lead_by_button) ? ga.lead_by_button : [])
    .filter((m) => Number(m.count) > 0)
    .map((m) => `${fmtNum(m.count)} ${methodName(m.name).replace('Phone call', 'phone').replace('Email', 'email')}`);

  // "Worth knowing": short facts, each opening the tab that explains it.
  const keywords = Array.isArray(seo?.keywords) ? seo.keywords : [];
  const found = keywords.filter((k) => k.ranking).length;
  const ups = keywords.filter((k) => k.ranking && Number(k.change) > 0).length;
  const downs = keywords.filter((k) => k.ranking && Number(k.change) < 0).length;
  const prevKw = seo?.keywords_compared?.previous;
  const topPage = Array.isArray(L.top_pages) ? L.top_pages[0] : null;
  const topQuery = Array.isArray(L.top_queries) ? L.top_queries[0] : null;
  const channels = Array.isArray(ga?.channels) ? ga.channels : [];
  const chTotal = channels.reduce((s, c) => s + (Number(c.users) || 0), 0);
  const topCh = channels[0];
  const proposed = blog ? (blog.counts?.proposed ?? (blog.proposed || []).length) : null;
  const publishedList = blog && Array.isArray(blog.published) ? blog.published : [];
  const newestPost = [...publishedList].sort((a, b) => String(b.published_on || '').localeCompare(String(a.published_on || '')))[0];

  const facts = [];
  const newKw = keywords.filter((k) => k.ranking && (k.prev_position === null || k.prev_position === undefined));
  const bestNew = [...newKw].sort((a, b) => (Number(b.impressions) || 0) - (Number(a.impressions) || 0))[0];
  if (newKw.length && prevKw) {
    facts.push({ icon: Target, view: 'keywords', extra: { kw: 'new' }, text: `${plural(newKw.length, 'target keyword')} now ${newKw.length === 1 ? 'shows' : 'show'} up in Google that ${newKw.length === 1 ? 'was' : 'were'} not found in the ${fmtDate(prevKw, { year: false })} report${bestNew ? `, for example "${bestNew.keyword}" at place ${fmtPos(bestNew.position)}` : ''}.` });
  }
  if (topPage) facts.push({ icon: FileText, view: 'searches', text: `Google sent the most clicks to "${pageTitle(topPage.page)}": ${plural(topPage.clicks, 'click')} in ${gRange}.` });
  if (topQuery) facts.push({ icon: Search, view: 'searches', text: `The search that brought the most clicks: "${topQuery.query}" (${plural(topQuery.clicks, 'click')}).` });
  if (topCh && chTotal) facts.push({ icon: Globe, view: 'visitors', text: `${Math.round((Number(topCh.users) / chTotal) * 100)}% of visitors came through ${channelName(topCh.channel)}.` });
  if (blog) {
    facts.push({
      icon: PenLine, view: 'blog', attention: proposed > 0,
      text: `${plural(publishedList.length, 'article')} published${newestPost?.published_on ? `, the newest on ${fmtDate(newestPost.published_on, { year: false })}` : ''}. ${proposed ? `${plural(proposed, 'topic idea')} ${proposed === 1 ? 'waits' : 'wait'} for your OK.` : 'No topic ideas waiting.'}`,
    });
  }

  return (
    <Section
      title="This week at a glance"
      what={L.date
        ? `From the SEO report of ${fmtDate(L.date, { weekday: true })}. Google figures cover ${gRange}; visitors and leads ${aRange || 'the last 28 days'}. Arrows compare with the report before. Tap a box for details.`
        : 'The main website figures from the latest SEO report.'}
      actions={<Freshness at={updatedAt} />}
    >
      <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 sm:gap-4 md:grid-cols-3 2xl:grid-cols-6">
        <KpiTile icon={MousePointerClick} label="Google clicks" value={clicks.now} meaning="From Google search, over 28 days"
          change={changeOf(clicks)} onClick={() => go('searches')} cta="See the searches"
          info="A click is one person going from a Google search result to phe.co.in." />
        <KpiTile icon={Eye} label="Google impressions" value={impressions.now} meaning="Times you showed in Google results, 28 days"
          change={changeOf(impressions)} onClick={() => go('trends')} cta="See the trend"
          info="An impression is one time your site appeared in someone's Google results, even if they did not click." />
        <KpiTile icon={Gauge} label="Average place in Google" value={position.now} display={fmtPos(position.now)}
          meaning="1 is the top, so lower is better"
          change={changeOf(position, { lowerIsBetter: true, decimals: 1 })} onClick={() => go('trends')} cta="See the trend"
          info="Google's average across all searches that showed your site. Places 1 to 10 are page 1 of Google." />
        <KpiTile icon={Users} label="Website visitors" value={users.now} meaning="People on phe.co.in, over 28 days"
          change={changeOf(users)} onClick={() => go('visitors')} cta="How they found you"
          info="Counted by Google Analytics. One person visiting twice counts once." />
        <KpiTile icon={Hand} label="Leads" value={leads.now} meaning="Taps on WhatsApp, phone or email buttons, 28 days"
          change={changeOf(leads)} onClick={() => go('leads')} cta="See leads detail"
          info="A lead here is a tap on a contact button. Not every tap becomes a message.">
          {methods.length > 0 && <div className="mt-1.5 text-sm text-slate-600">{methods.join(' · ')}</div>}
        </KpiTile>
        <KpiTile icon={Target} label="Target keywords in Google" value={keywords.length ? found : null}
          meaning={keywords.length ? `of your ${fmtNum(keywords.length)} target keywords show up in Google` : null}
          onClick={() => go('keywords')} cta="See your keywords"
          info="The search words you want PHE to be found for. A keyword shows up when a Google search containing all its words showed your site.">
          {keywords.length > 0 && prevKw && (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700"><ArrowUp size={15} aria-hidden="true" />{fmtNum(ups)} moved up</span>
              <span className={downs ? 'inline-flex items-center gap-1 font-semibold text-amber-700' : 'inline-flex items-center gap-1 text-slate-500'}><ArrowDown size={15} aria-hidden="true" />{fmtNum(downs)} dropped</span>
              <span className="text-slate-500">since {fmtDate(prevKw, { year: false })}</span>
            </div>
          )}
        </KpiTile>
      </div>

      {facts.length > 0 && (
        <Card title="Worth knowing" className="mt-4" bodyClassName="px-2 pb-2 pt-1 sm:px-3">
          <ul className="divide-y divide-slate-100">
            {facts.map((f) => {
              const Icon = f.icon;
              return (
                <li key={f.text}>
                  <button type="button" onClick={() => go(f.view, f.extra)}
                    className="flex min-h-[48px] w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-slate-50 sm:px-3">
                    <Icon size={18} aria-hidden="true" className={f.attention ? 'mt-0.5 shrink-0 text-accent' : 'mt-0.5 shrink-0 text-navy-500'} />
                    <span className="min-w-0 flex-1 text-[15px] text-slate-800">{f.text}</span>
                    <ChevronRight size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </Section>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

export default function Website() {
  const { items, loading, error, reload } = useSnapshots();
  const [view] = useQueryParam('view', 'trends');
  const setParams = useSetParams();
  const tabsRef = useRef(null);
  const now = useNow(60000);

  const seoSnap = readSnap(items.seo);
  const blogSnap = readSnap(items.blog);
  const seo = seoSnap.data;
  const blog = blogSnap.data;
  const active = VIEWS.some((v) => v.id === view) ? view : 'trends';

  // Open a tab (and any filters) and bring the tabs into view. Smooth where the browser animates it;
  // a plain jump otherwise (some browsers skip smooth scrolling, e.g. with reduced motion).
  const go = (id, extra = {}) => {
    setParams({ view: id === 'trends' ? '' : id, ...extra });
    setTimeout(() => {
      const el = tabsRef.current;
      if (!el) return;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      setTimeout(() => {
        const top = el.getBoundingClientRect().top;
        if (top > window.innerHeight * 0.6 || top < -40) el.scrollIntoView({ block: 'start' });
      }, 700);
    }, 60);
  };

  const actions = (
    <>
      <Button variant="secondary" icon={RefreshCw} onClick={reload}>Refresh</Button>
      <Button variant="secondary" href="https://www.phe.co.in/" icon={ExternalLink}>Open phe.co.in</Button>
    </>
  );
  const pageWhat = 'How people find phe.co.in on Google, what they do there, where your target keywords rank, and the blog. All from the weekly SEO report.';

  if (loading) {
    return <Page title="Website & SEO" what={pageWhat}><Loading label="Loading the website figures…" rows={6} /></Page>;
  }
  if (error && !items.seo && !items.blog) {
    return (
      <Page title="Website & SEO" what={pageWhat} actions={actions}>
        <ErrorBox error={error} onRetry={reload} title="Could not load the website figures" />
      </Page>
    );
  }

  const proposed = blog ? (blog.counts?.proposed ?? (blog.proposed || []).length) : 0;
  const reportAge = seo?.latest?.date ? daysSince(seo.latest.date, now) : null;
  const seoMissing = !seo;

  return (
    <Page title="Website & SEO" what={pageWhat} actions={actions}>
      {(proposed > 0 || (reportAge !== null && reportAge > 8) || seoSnap.error) && (
        <div className="space-y-3">
          {proposed > 0 && (
            <Callout tone="attention" icon={PenLine}
              title={`${plural(proposed, 'blog topic')} ${proposed === 1 ? 'is' : 'are'} waiting for your OK`}
              action={<Button size="sm" variant="secondary" iconRight={ChevronRight} onClick={() => go('blog')}>See the topics</Button>}>
              To approve one, tell Claude in a chat which topic. Nothing is written or published without your yes.
            </Callout>
          )}
          {reportAge !== null && reportAge > 8 && (
            <Callout tone="warn" title={`The latest SEO report is ${plural(reportAge, 'day')} old`}>
              It is from {fmtDate(seo.latest.date, { weekday: true })}. The report normally runs every Monday at 11:45 am;
              if your Mac was asleep or switched off, that run was missed. You can start it from the Claude app.
            </Callout>
          )}
          {seoSnap.error && (
            <Callout tone="warn" title="Your Mac could not read the SEO figures">
              They will come back after the next successful push from your Mac.
              <span className="mt-1 block text-sm opacity-80">Technical detail: {seoSnap.error}</span>
            </Callout>
          )}
        </div>
      )}

      <WhichAgent agentsItem={items.agents} />

      {seoMissing ? (
        <Section title="This week at a glance" what="The main website figures from the latest SEO report."
          actions={<Freshness at={seoSnap.updatedAt} />}>
          <Callout tone="info" icon={TrendingUp} title="Website figures are not available yet">
            They appear after the SEO report agent runs (Mondays at 11:45 am) and your Mac sends the figures, about every 30 minutes while it is awake.
          </Callout>
        </Section>
      ) : (
        <Glance seo={seo} blog={blog} updatedAt={seoSnap.updatedAt} go={go} />
      )}

      <div ref={tabsRef} className="scroll-mt-20">
        <h2 className="mb-1 flex items-center gap-2 text-[21px] font-semibold text-slate-900">
          <ListChecks size={21} aria-hidden="true" className="text-navy-500" /> The details
        </h2>
        <p className="mb-3 max-w-3xl text-[15px] text-slate-600">Pick a part to look into. Your choice and filters stay in the address, so Back and reload keep them.</p>
        <Tabs label="Website and SEO details" value={active}
          onChange={(id) => setParams({ view: id === 'trends' ? '' : id })}
          tabs={VIEWS.map((v) => ({ ...v, count: v.id === 'blog' && proposed > 0 ? proposed : undefined }))} />
        <div role="tabpanel" aria-label={VIEWS.find((v) => v.id === active)?.label} className="pt-6">
          {active === 'blog' ? (
            <Blog blog={blog} blogError={blogSnap.error} blogUpdatedAt={blogSnap.updatedAt} seo={seo} />
          ) : seoMissing ? (
            <Callout tone="info" title="Not available yet">
              {seoSnap.error
                ? 'Your Mac could not read the SEO figures this time (see the note at the top). They come back after its next successful push.'
                : 'These figures appear after the SEO report agent runs (Mondays at 11:45 am) and your Mac sends them.'}
            </Callout>
          ) : active === 'visitors' ? (
            <Visitors seo={seo} updatedAt={seoSnap.updatedAt} />
          ) : active === 'leads' ? (
            <Leads seo={seo} updatedAt={seoSnap.updatedAt} />
          ) : active === 'searches' ? (
            <Searches seo={seo} updatedAt={seoSnap.updatedAt} />
          ) : active === 'keywords' ? (
            <Keywords seo={seo} updatedAt={seoSnap.updatedAt} />
          ) : (
            <Trends seo={seo} updatedAt={seoSnap.updatedAt} />
          )}
        </div>
      </div>
    </Page>
  );
}
