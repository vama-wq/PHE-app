// Social & LinkedIn (route /social): the owner's weekly posts to approve, her LinkedIn network
// work (invitations, thank-yous, groups, ideas) and the reach figures for LinkedIn and YouTube.
//
// Data:
//   GET  /api/prospects/social                       weekly plan (approve / unapprove / changes, plan_hash rule)
//   GET  /api/linkedin, /api/linkedin/people          LinkedIn work + ticks (same endpoints as the old page)
//   GET  /api/marketing/snapshots → social, seo, agents   Mac-side figures (calendar, series, Runway, reach)
// Rules: Instagram shows "Paused" only. Sales Navigator was cancelled 30 Dec 2026. No button acts on
// LinkedIn, WhatsApp or any other site: she does those clicks herself.
// Helpers live in ./social/.
import { useRef, useState } from 'react';
import { CalendarDays, Eye, Linkedin, RefreshCw } from 'lucide-react';
import { useApi } from '../api';
import useSnapshots from '../useSnapshots';
import {
  Button, Callout, Page, Stat, StatGrid, Tabs, fmtDate, fmtNum, istToday, useNow,
} from '../ui';
import PostsView from './social/PostsView';
import NetworkView from './social/NetworkView';
import ReachView from './social/ReachView';
import { weekFacts } from './social/WeekCard';
import { snapData, useAgentInfo, useChoiceParam, useSetParams } from './social/shared';

const VIEWS = ['posts', 'network', 'reach'];
const DEFAULTS = { view: 'posts', li: 'send', who: 'unsent', weeks: 'upcoming' };

export default function Social() {
  useNow(5 * 60000);   // keeps "today" right if the page stays open past midnight
  const view = useChoiceParam('view', VIEWS);
  const setParams = useSetParams(DEFAULTS);
  const plan = useApi('/prospects/social');
  const li = useApi('/linkedin');
  const { items, loading: snapLoading, reload: reloadSnaps } = useSnapshots();
  const socialAgent = useAgentInfo(items, 'phe-social-agent');
  const linkedinAgent = useAgentInfo(items, 'phe-linkedin-check');
  const [refreshKey, setRefreshKey] = useState(0);
  const tabsRef = useRef(null);

  const today = istToday();
  const weeks = Array.isArray(plan.data) ? plan.data : null;
  const facts = weeks ? weeks.map((w) => weekFacts(w, today)) : null;
  const waiting = facts ? facts.filter((f) => f.needsYou).length : null;
  const comingWeeks = facts ? facts.filter((f) => f.upcoming && f.state !== 'instagram-only').length : null;
  const d = li.data;
  const sendCount = d ? (d.send || []).length : null;
  const thankCount = d ? (d.thank || []).length : null;

  const seo = snapData(items, 'seo');
  const trend = Array.isArray(seo?.trend)
    ? seo.trend.filter((t) => t.linkedin && t.linkedin.followers !== null && t.linkedin.followers !== undefined)
    : [];
  const followersNow = trend.length ? trend[trend.length - 1] : null;
  const followersBefore = trend.length > 1 ? trend[trend.length - 2] : null;
  const followerChange = followersNow && followersBefore ? followersNow.linkedin.followers - followersBefore.linkedin.followers : null;
  // While a figure is on its way it shows "…", never "not available yet".
  const shown = (loading, value) => (loading ? '…' : value);
  let followerMeaning = null;
  if (followersNow) {
    const change = followerChange === null ? '' : `${followerChange >= 0 ? '+' : '−'}${Math.abs(followerChange)} since ${fmtDate(followersBefore.date, { year: false })} · `;
    followerMeaning = `${change}report of ${fmtDate(followersNow.date, { year: false })}`;
  }

  const go = (changes) => {
    setParams(changes);
    setTimeout(() => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const refresh = () => {
    plan.reload();
    li.reload();
    reloadSnaps();
    setRefreshKey((k) => k + 1);
  };

  return (
    <Page
      title="Social & LinkedIn"
      what="Your weekly posts waiting for your OK, your LinkedIn invitations and thank-yous, and how many people see PHE on LinkedIn and YouTube."
      actions={(
        <Button variant="secondary" icon={RefreshCw} loading={plan.refreshing || li.refreshing} onClick={refresh}>
          Refresh
        </Button>
      )}>
      <section aria-label="At a glance" className="space-y-4">
        <StatGrid cols={4}>
          <Stat value={shown(plan.loading, waiting)} label="Weeks waiting for your OK" tone={waiting ? 'accent' : waiting === 0 ? 'green' : 'navy'}
            meaning={waiting === null ? null
              : waiting ? 'posts that go out only after you approve'
                : comingWeeks ? 'nothing waiting: every coming week is handled' : 'no coming weeks planned yet'}
            onClick={() => go({ view: 'posts', weeks: 'upcoming' })} cta="See the weeks" />
          <Stat value={shown(li.loading, sendCount)} label="Invitations to send today"
            meaning={d ? `${fmtNum(d.stats?.sent_today ?? 0)} of ${d.daily} sent today · ${fmtNum(d.stats?.sent_7d ?? 0)} of ${d.weeklyCap} this week` : null}
            onClick={() => go({ view: 'network', li: 'send' })} cta="Send them" />
          <Stat value={shown(li.loading, thankCount)} label="Thank-yous waiting" tone={thankCount ? 'accent' : thankCount === 0 ? 'green' : 'navy'}
            meaning={thankCount === null ? null : thankCount ? 'people who accepted and need a thank-you' : 'everyone who accepted has been thanked'}
            onClick={() => go({ view: 'network', li: 'thank' })} cta="See who" />
          <Stat value={shown(snapLoading && !seo, followersNow ? followersNow.linkedin.followers : null)} label="LinkedIn page followers"
            meaning={followerMeaning}
            onClick={() => go({ view: 'reach' })} cta="See reach" />
        </StatGrid>
        <Callout tone="info" title="Stopped on purpose">
          Instagram is paused (the account was disabled on 26 Nov 2026). Sales Navigator was cancelled on 30 Dec 2026.
          Neither has buttons here. Nothing on this page posts or clicks on LinkedIn for you.
        </Callout>
      </section>

      <div ref={tabsRef} className="scroll-mt-20 space-y-8">
        <Tabs label="Parts of this page" value={view} onChange={(v) => setParams({ view: v })} tabs={[
          { id: 'posts', label: 'Weekly posts', icon: CalendarDays, count: waiting ?? undefined },
          { id: 'network', label: 'LinkedIn network', icon: Linkedin, count: d ? sendCount + thankCount : undefined },
          { id: 'reach', label: 'Reach', icon: Eye },
        ]} />

        {view === 'posts' && (
          <PostsView plan={plan} items={items} snapLoading={snapLoading} socialAgent={socialAgent} />
        )}
        {view === 'network' && (
          <NetworkView li={li} linkedinAgent={linkedinAgent} refreshKey={refreshKey} />
        )}
        {view === 'reach' && (
          <ReachView items={items} snapLoading={snapLoading} />
        )}
      </div>
    </Page>
  );
}
