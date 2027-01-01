// Campaigns (owner, 31 Dec 2026; "Waiting for your OK" 1 Jan 2027). Four views, kept in the address as ?view=:
//   ok     — Waiting for your OK: campaigns drafted for her OK and each month of their emails, exactly as they
//            would go, with the approve buttons (MARKETING_CAMPAIGN_MONTHS.md; ?month=<key> opens one month)
//   stall  — Khadya Khurak · met at stall ★, the campaign running now (default)
//   gmail  — one-to-one Gmail outreach to the cold lists (all on hold since 29 Dec)
//   lists  — every other list, its statuses and whether a campaign is approved
// No send, export or "mark sent" buttons of any kind: the agents send. She approves a campaign with the
// Ask-Claude buttons under Waiting for your OK, then its month of emails there (the Gmail agent schedules only
// what she approved). The other buttons that do something ask Claude (requests/): "Log this call" and the
// bounce fixes, each after a confirm box; they never send a message. Helpers: ./campaigns/.
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ListChecks, Mail, Megaphone, RefreshCw } from 'lucide-react';
import { useApi } from '../api';
import useSnapshots from '../useSnapshots';
import { Button, Callout, ErrorBox, Loading, Page, Stat, StatGrid, Tabs, fmtNum, istToday, plural, useQueryParam } from '../ui';
import StallStar from './campaigns/StallStar';
import GmailOutreach from './campaigns/GmailOutreach';
import OtherLists from './campaigns/OtherLists';
import WaitingForOk, { okCounts } from './campaigns/WaitingForOk';
import { normProposals } from './campaigns/approval/data';
import { scrollToId } from './campaigns/bits';
import { ENQUIRIES, STALL, snapData } from './campaigns/util';

const VIEWS = ['ok', 'stall', 'gmail', 'lists'];

export default function Campaigns() {
  const snaps = useSnapshots();
  const { items } = snaps;
  const [viewParam, setView] = useQueryParam('view', 'stall');
  const view = VIEWS.includes(viewParam) ? viewParam : 'stall';
  const peopleApi = useApi('/marketing/campaigns/people', { params: { segment: STALL } });
  const listsApi = useApi('/marketing/campaigns/lists');
  const monthsApi = useApi('/marketing/campaign-months');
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

  // Waiting for your OK: campaigns drafted for her OK (Mac snapshot) + months of emails (database).
  const proposalsItem = items.campaign_proposals;
  const proposals = useMemo(() => normProposals(snapData(proposalsItem)), [proposalsItem]);
  const ok = okCounts(proposals, monthsApi.data);
  const okKnown = !!snapData(proposalsItem) || monthsApi.data !== undefined;
  const okWords = [
    ok.campaigns ? plural(ok.campaigns, 'campaign') : null,
    ok.months ? plural(ok.months, 'month of emails', 'months of emails') : null,
  ].filter(Boolean).join(' and ');

  const busy = snaps.loading || peopleApi.refreshing || listsApi.refreshing || monthsApi.refreshing;
  const refresh = () => { snaps.reload(); peopleApi.reload(); listsApi.reload(); monthsApi.reload(); };

  return (
    <Page title="Campaigns"
      what="Which messages go out when, how many have gone, who to call, and which lists wait for your OK."
      actions={<Button variant="secondary" icon={RefreshCw} loading={busy} onClick={refresh}>Refresh</Button>}>

      {ok.total > 0 && view !== 'ok' && (
        <Callout tone="warn" title={`${okWords} ${ok.total === 1 ? 'is' : 'are'} waiting for your OK`}
          action={<Button size="sm" icon={CheckCircle2} onClick={() => go('ok')}>Open Waiting for your OK</Button>}>
          Nothing in {ok.total === 1 ? 'it' : 'them'} is sent or scheduled until you approve.
        </Callout>
      )}

      <section aria-label="Campaigns at a glance">
        <StatGrid cols={4}>
          <Stat value={kk?.totals?.active ?? null} label="In the stall ★ campaign" meaning="people still getting messages: the only campaign running"
            onClick={() => go('stall')} cta="Open the campaign" />
          <Stat value={kk ? calls : null} label="People to call" meaning="Tier A after touch 1, Tier B after touch 4"
            tone={calls ? 'accent' : 'slate'} onClick={() => go('stall', 'calls')} cta="See who to call" />
          <Stat value={draftsAll} label="Emails waiting for your Send" meaning="drafts in your Gmail with no send time"
            tone={draftsAll ? 'accent' : 'slate'}
            onClick={() => (draftsCold && !draftsStall ? go('gmail', 'gmail-drafts') : go('stall', 'needs-you'))} cta="See them" />
          <Stat value={okKnown ? ok.total : null} label="Waiting for your OK" meaning="new campaigns and months of emails to approve"
            tone={ok.total ? 'accent' : 'slate'} onClick={() => go('ok')} cta="Open them" />
        </StatGrid>
      </section>

      <div className="space-y-6">
        <Tabs label="Campaign views" value={view} onChange={(v) => go(v)} tabs={[
          { id: 'ok', label: 'Waiting for your OK', icon: CheckCircle2, count: okKnown ? ok.total : undefined },
          { id: 'stall', label: 'Stall ★ campaign', icon: Megaphone, count: kk?.totals?.active },
          { id: 'gmail', label: 'Gmail cold lists', icon: Mail, count: holds ?? undefined },
          { id: 'lists', label: 'Other lists', icon: ListChecks, count: otherCount },
        ]} />

        {snaps.error && (
          <ErrorBox error={snaps.error} onRetry={snaps.reload} title="Could not load the figures from your Mac" />
        )}

        {view === 'lists' ? (
          <OtherLists items={items} listsApi={listsApi} />
        ) : view === 'ok' && !snaps.loading ? (
          <WaitingForOk proposals={proposals} proposalsAt={proposalsItem?.updated_at} proposalsMissing={!snapData(proposalsItem)}
            monthsApi={monthsApi} go={go} today={istToday()} />
        ) : snaps.loading ? (
          <Loading label="Loading the campaign figures…" rows={8} />
        ) : view === 'gmail' ? (
          <GmailOutreach items={items} />
        ) : (
          <StallStar items={items} peopleApi={peopleApi} />
        )}
      </div>

      <p className="border-t border-slate-200 pt-4 text-sm text-slate-500">
        Nothing here sends a message: the agents send the stall ★ campaign, you press Send on drafts in Gmail, and you
        approve a new campaign under Campaigns → Waiting for your OK, then its emails there before anything is scheduled.
        The &ldquo;Ask Claude&rdquo; buttons only leave a request that Claude picks up within 30 minutes while your Mac is on.
        {otherCount !== undefined && view !== 'lists' && ` ${fmtNum(otherCount)} other lists are under "Other lists".`}
      </p>
    </Page>
  );
}
