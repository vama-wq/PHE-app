// Campaigns → "Waiting for your OK" (?view=ok), MARKETING_CAMPAIGN_MONTHS.md:
//   1. campaigns drafted for her OK (snapshot 'campaign_proposals'), each with the Ask-Claude buttons
//      "Approve this campaign" / "Not now" (action campaign_approve);
//   2. each approved campaign's month of emails, exactly as they would go (GET /api/marketing/campaign-months),
//      with "Approve content and schedule" / "Ask for changes" / "Withdraw approval";
//   3. scheduling progress on approved months.
// Deep links: ?view=ok&month=<month_key> opens and scrolls to a month; &campaign=<key> scrolls to a campaign.
// Nothing here sends or schedules an email itself.
import { useEffect, useMemo, useRef } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Callout, ErrorBox, Freshness, Loading, Section, useQueryParam } from '../../ui';
import { scrollToId } from './bits';
import ProposalCard from './approval/ProposalCard';
import MonthCard from './approval/MonthCard';
import { anchorId, monthFacts, monthKeyOf, monthRows, waitingProposals } from './approval/data';

const STEPS = [
  { n: 1, title: 'You approve a campaign', body: 'Who it is for, the goal, the dates and the drafted emails are on its card below.' },
  { n: 2, title: 'Claude prepares that month\u2019s emails', body: 'Every email exactly as it would go, for each person, with its day and time. They appear here for your OK.' },
  { n: 3, title: 'You approve the emails', body: 'The Gmail agent schedules exactly those. Around the 25th, next month\u2019s emails come back here.' },
];

function HowItWorks() {
  return (
    <ol className="grid gap-3 sm:grid-cols-3" aria-label="How a campaign gets approved">
      {STEPS.map((s) => (
        <li key={s.n} className="flex gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy text-[15px] font-bold text-white" aria-hidden="true">{s.n}</span>
          <span className="min-w-0">
            <span className="block text-[16px] font-semibold leading-snug text-slate-900">{s.title}</span>
            <span className="mt-0.5 block text-sm text-slate-600">{s.body}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** How many things wait for her OK: campaigns still proposed + months waiting or changed since her OK. */
export function okCounts(proposals, monthsData) {
  const months = monthRows(monthsData);
  const campaigns = waitingProposals(proposals).length;
  const monthsWaiting = months.filter((m) => monthFacts(m).needsYou).length;
  return { campaigns, months: monthsWaiting, total: campaigns + monthsWaiting };
}

/**
 * proposals: normProposals(snapshot) · proposalsAt: its updated_at · proposalsMissing: the snapshot is not there
 * monthsApi: useApi('/marketing/campaign-months') · go(view, anchor): switch the Campaigns view
 */
export default function WaitingForOk({ proposals, proposalsAt, proposalsMissing, monthsApi, go, today }) {
  const [monthParam] = useQueryParam('month', '');
  const [campaignParam] = useQueryParam('campaign', '');
  const notOnServer = monthsApi.error?.response?.status === 404;
  const months = useMemo(() => monthRows(monthsApi.data), [monthsApi.data]);

  const groups = useMemo(() => {
    const withFacts = months.map((m) => ({ m, f: monthFacts(m) }));
    const byMonth = (a, b) => String(a.m.month || '').localeCompare(String(b.m.month || '')) || String(a.m.campaign || '').localeCompare(String(b.m.campaign || ''));
    return {
      waiting: withFacts.filter((x) => x.f.needsYou).sort(byMonth),
      changes: withFacts.filter((x) => x.f.state === 'changes').sort(byMonth),
      approved: withFacts.filter((x) => x.f.state === 'approved').sort(byMonth),
      empty: withFacts.filter((x) => x.f.state === 'empty').sort(byMonth),
    };
  }, [months]);
  const proposed = proposals.filter((c) => c.status === 'proposed');
  const others = proposals.filter((c) => c.status !== 'proposed')
    .sort((a, b) => (a.status === 'approved' ? 0 : 1) - (b.status === 'approved' ? 0 : 1) || a.n - b.n);
  const monthsOf = (key) => months.filter((m) => String(m.campaign || '') === key).map(monthKeyOf);

  // Scroll once to what a link asked for (after the cards are on screen).
  const scrolled = useRef('');
  useEffect(() => {
    const want = monthParam ? anchorId('month', monthParam) : campaignParam ? anchorId('campaign', campaignParam) : '';
    if (!want || scrolled.current === want) return;
    if (monthParam && monthsApi.loading) return;
    scrolled.current = want;
    scrollToId(want);
  }, [monthParam, campaignParam, monthsApi.loading, months.length, proposals.length]);

  const openMonth = (key) => scrollToId(anchorId('month', key));
  const nothing = !proposed.length && !groups.waiting.length && !groups.changes.length;
  const monthCard = (x) => (
    <MonthCard key={monthKeyOf(x.m)} row={x.m} proposals={proposals} today={today}
      focus={monthKeyOf(x.m) === monthParam} onChanged={monthsApi.reload} />
  );

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <p className="text-[15px] text-slate-700">
          New campaigns, and each month of their emails exactly as they would go. Nothing is sent or scheduled until you approve it here.
        </p>
        <HowItWorks />
      </div>

      {nothing && !monthsApi.loading && !proposalsMissing && (
        <Callout tone="ok" icon={CheckCircle2} title="Nothing is waiting for your OK">
          New campaigns and each month&apos;s emails appear here when they are ready for you.
        </Callout>
      )}

      <Section id="ok-campaigns" title={proposed.length ? `Campaigns waiting for your OK (${proposed.length})` : 'Campaigns waiting for your OK'}
        what="Drafted on 29 Dec. Approving one only starts Claude on its emails; you approve those emails too before anything is scheduled."
        info="The buttons leave a request for Claude's helper on your Mac, which checks every 30 minutes, 11 am–8 pm, Monday to Saturday, while the Mac is on.">
        {proposalsMissing ? (
          <Callout tone="warn" title="The campaigns are not on this page yet">
            They come from your Mac with the other figures, about every 30 minutes.
          </Callout>
        ) : proposed.length ? (
          <div className="space-y-4">
            {proposed.map((c) => (
              <ProposalCard key={c.key} c={c} months={monthsOf(c.key)} onOpenMonth={openMonth} onOpenStall={() => go('stall')} />
            ))}
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">No campaign is waiting for your OK.</p>
        )}
        {!proposalsMissing && <Freshness at={proposalsAt} className="mt-3" label="Campaign list updated" />}
      </Section>

      <Section id="ok-months" title="Emails waiting for your OK"
        what="Each approved campaign's emails for one month, word for word, for each person. Your OK is for exactly what you see.">
        {monthsApi.loading ? (
          <Loading label="Loading the months of emails…" rows={3} />
        ) : monthsApi.error && !notOnServer ? (
          <ErrorBox error={monthsApi.error} onRetry={monthsApi.reload} title="Could not load the months of emails" />
        ) : groups.waiting.length || groups.changes.length || groups.empty.length ? (
          <div className="space-y-5">
            {groups.waiting.map(monthCard)}
            {groups.changes.map(monthCard)}
            {groups.empty.map(monthCard)}
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">
            No emails are waiting for your OK. After you approve a campaign, its month of emails appears here.
          </p>
        )}
      </Section>

      {groups.approved.length > 0 && (
        <Section id="ok-approved" title="Approved months: scheduling"
          what="What the Gmail agent has scheduled from each approved month, and who stopped.">
          <div className="space-y-5">{groups.approved.map(monthCard)}</div>
        </Section>
      )}

      {others.length > 0 && (
        <Section id="ok-others" title="Other campaigns" what="Approved already, or put off with Not now.">
          <div className="grid gap-4 xl:grid-cols-2">
            {others.map((c) => (
              <ProposalCard key={c.key} c={c} months={monthsOf(c.key)} onOpenMonth={openMonth} onOpenStall={() => go('stall')} />
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
