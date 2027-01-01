// Campaigns (owner, 31 Dec 2026). Three views, kept in the address as ?view=:
//   stall  — Khadya Khurak · met at stall ★, the only campaign running (default)
//   gmail  — one-to-one Gmail outreach to the cold lists (all on hold since 29 Dec)
//   lists  — every other list, its statuses and whether a campaign is approved
// No send, export or "mark sent" buttons of any kind: the agents send, and the owner approves
// campaigns in a chat. The only buttons that do something ask Claude (requests/): "Log this call"
// and the bounce fixes, each after a confirm box; they never send a message. Helpers: ./campaigns/.
import { useEffect, useState } from 'react';
import { ListChecks, Mail, Megaphone, RefreshCw } from 'lucide-react';
import { useApi } from '../api';
import useSnapshots from '../useSnapshots';
import { Button, ErrorBox, Loading, Page, Stat, StatGrid, Tabs, fmtNum, useQueryParam } from '../ui';
import StallStar from './campaigns/StallStar';
import GmailOutreach from './campaigns/GmailOutreach';
import OtherLists from './campaigns/OtherLists';
import { scrollToId } from './campaigns/bits';
import { ENQUIRIES, STALL, snapData } from './campaigns/util';

const VIEWS = ['stall', 'gmail', 'lists'];

export default function Campaigns() {
  const snaps = useSnapshots();
  const { items } = snaps;
  const [viewParam, setView] = useQueryParam('view', 'stall');
  const view = VIEWS.includes(viewParam) ? viewParam : 'stall';
  const peopleApi = useApi('/marketing/campaigns/people', { params: { segment: STALL } });
  const listsApi = useApi('/marketing/campaigns/lists');
  const [pendingScroll, setPendingScroll] = useState(null);

  // After switching view, scroll once the new view is on screen.
  useEffect(() => {
    if (!pendingScroll) return;
    scrollToId(pendingScroll);
    setPendingScroll(null);
  }, [view, pendingScroll]);
  const go = (v, anchor) => {
    setView(v);
    if (anchor) setPendingScroll(anchor);
    else window.scrollTo({ top: 0 });
  };

  const kk = snapData(items.kk_star);
  const gm = snapData(items.gmail);
  const calls = kk?.calls?.length;
  const draftsStall = kk ? (kk.touches || []).reduce((n, t) => n + (t.email?.waiting_in_drafts || 0), 0) : null;
  const draftsCold = gm ? (gm.totals?.drafts_waiting || []).length : null;
  const draftsAll = draftsStall === null && draftsCold === null ? null : (draftsStall || 0) + (draftsCold || 0);
  const holds = gm?.hold_lists ? gm.hold_lists.length : null;
  const otherCount = listsApi.data
    ? listsApi.data.lists.filter((l) => l.segment !== STALL && l.segment !== ENQUIRIES).length
    : undefined;

  const busy = snaps.loading || peopleApi.refreshing || listsApi.refreshing;
  const refresh = () => { snaps.reload(); peopleApi.reload(); listsApi.reload(); };

  return (
    <Page title="Campaigns"
      what="Which messages go out when, how many have gone, who to call, and which lists wait for your OK."
      actions={<Button variant="secondary" icon={RefreshCw} loading={busy} onClick={refresh}>Refresh</Button>}>

      <section aria-label="Campaigns at a glance">
        <StatGrid cols={4}>
          <Stat value={kk?.totals?.active ?? null} label="In the stall ★ campaign" meaning="people still getting messages: the only campaign running"
            onClick={() => go('stall')} cta="Open the campaign" />
          <Stat value={kk ? calls : null} label="People to call" meaning="Tier A after touch 1, Tier B after touch 4"
            tone={calls ? 'accent' : 'slate'} onClick={() => go('stall', 'calls')} cta="See who to call" />
          <Stat value={draftsAll} label="Emails waiting for your Send" meaning="drafts in your Gmail with no send time"
            tone={draftsAll ? 'accent' : 'slate'}
            onClick={() => (draftsCold && !draftsStall ? go('gmail', 'gmail-drafts') : go('stall', 'needs-you'))} cta="See them" />
          <Stat value={holds} label="Cold lists on hold" meaning="until you approve a new campaign for each"
            tone={holds ? 'amber' : 'slate'} onClick={() => go('gmail')} cta="See the lists" />
        </StatGrid>
      </section>

      <div className="space-y-6">
        <Tabs label="Campaign views" value={view} onChange={(v) => go(v)} tabs={[
          { id: 'stall', label: 'Stall ★ campaign', icon: Megaphone, count: kk?.totals?.active },
          { id: 'gmail', label: 'Gmail cold lists', icon: Mail, count: holds ?? undefined },
          { id: 'lists', label: 'Other lists', icon: ListChecks, count: otherCount },
        ]} />

        {snaps.error && (
          <ErrorBox error={snaps.error} onRetry={snaps.reload} title="Could not load the figures from your Mac" />
        )}

        {view === 'lists' ? (
          <OtherLists items={items} listsApi={listsApi} />
        ) : snaps.loading ? (
          <Loading label="Loading the campaign figures…" rows={8} />
        ) : view === 'gmail' ? (
          <GmailOutreach items={items} />
        ) : (
          <StallStar items={items} peopleApi={peopleApi} />
        )}
      </div>

      <p className="border-t border-slate-200 pt-4 text-sm text-slate-500">
        Nothing here sends a message: the agents send the stall ★ campaign, you press Send on drafts in Gmail, and new
        campaigns are approved in a chat with Claude. The &ldquo;Ask Claude&rdquo; buttons only leave a request that Claude picks up
        within 30 minutes while your Mac is on.
        {otherCount !== undefined && view !== 'lists' && ` ${fmtNum(otherCount)} other lists are under "Other lists".`}
      </p>
    </Page>
  );
}
