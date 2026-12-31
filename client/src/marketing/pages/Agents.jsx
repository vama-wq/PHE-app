// Agents: every Claude helper on the owner's Mac — what it does, when it runs next (from its
// timer, in India time), when it last ran, where its work goes and what it never does.
// Then the safety switches and how to start an agent. Data: snapshots `agents` and `switches`
// (MARKETING_SNAPSHOTS.md). Read-only: no buttons that start, stop or change anything.
// Links in: /agents?agent=<task id> opens that agent's details; /agents#how-to-run, #switches.
import { useMemo } from 'react';
import { AlertTriangle, Bot, CalendarClock, ChevronRight, HelpCircle } from 'lucide-react';
import {
  Button, Callout, Card, Empty, ErrorBox, Freshness, Loading, Page, Section, Stat, StatGrid,
  plural, useNow, useQueryParam,
} from '../ui';
import useSnapshots from '../useSnapshots';
import { AgentCard, AgentDrawer, missedRun, relExtra } from './agents/AgentCard';
import { GROUPS, agentGroup, plainAgentName } from './agents/agentWords';
import { fmtClock, fmtWhen, istDaysFromNow, nextRun, runsBetween } from './agents/cron';
import HowToRun from './agents/HowToRun';
import { JumpNav, useHashScroll } from './agents/JumpNav';
import Switches from './agents/Switches';

const DAY = 864e5;
const PAGE_WHAT = 'Your helpers on the Mac: what each one does, when it runs next, and what it never does.';
const scrollToId = (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' });

function NextDay({ runs, now }) {
  if (!runs.length) {
    return (
      <Empty icon={CalendarClock} title="No timed runs in the next 24 hours">
        The next timed run is further away. Each card below shows its own next run.
      </Empty>
    );
  }
  // Group under "Today" / "Tomorrow" (India calendar days).
  const groups = [];
  for (const r of runs) {
    const d = istDaysFromNow(r.at, now);
    const label = d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : 'Later';
    let g = groups.find((x) => x.label === label);
    if (!g) { g = { label, items: [] }; groups.push(g); }
    g.items.push(r);
  }
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={g.label}>
          <div className="mb-1.5 text-sm font-semibold uppercase tracking-wide text-slate-500">{g.label}</div>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {g.items.map((r) => (
              <li key={`${r.agent.id}-${r.at.getTime()}`}>
                <a href={`#agent-${r.agent.id}`}
                  className="flex min-h-[48px] items-center gap-3 px-3 py-2 text-[15px] hover:bg-navy-50/60">
                  <span className="tabular w-20 shrink-0 font-semibold text-navy">{fmtClock(r.at)}</span>
                  <span className="min-w-0 flex-1 text-slate-800">{plainAgentName(r.agent)}</span>
                  {relExtra(r.at, now) && <span className="hidden shrink-0 text-sm text-slate-500 sm:inline">{relExtra(r.at, now)}</span>}
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-slate-300" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export default function Agents() {
  const { items, loading, error, reload } = useSnapshots();
  const now = useNow(60000);
  const [openId, setOpenId] = useQueryParam('agent', '');

  const snap = items.agents;
  const data = snap?.data;
  const list = useMemo(() => (Array.isArray(data?.agents) ? data.agents : []), [data]);
  const usable = !!snap && !data?.error && Array.isArray(data?.agents);
  useHashScroll(!loading);

  const grouped = useMemo(() => {
    const out = Object.fromEntries(GROUPS.map((g) => [g.id, []]));
    for (const a of list) out[agentGroup(a)].push(a);
    const nextOf = (a) => nextRun(a.cron, now)?.getTime() ?? Infinity;
    out.daily.sort((a, b) => nextOf(a) - nextOf(b));
    out.weekly.sort((a, b) => nextOf(a) - nextOf(b));
    return out;
  }, [list, now]);

  const timed = useMemo(() => list.filter((a) => a.mode === 'timer'), [list]);
  const nextDay = useMemo(() => timed
    .flatMap((a) => runsBetween(a.cron, now, now + DAY, 10).map((at) => ({ agent: a, at })))
    .sort((x, y) => x.at - y.at), [timed, now]);
  const soonest = nextDay[0] || timed
    .map((a) => ({ agent: a, at: nextRun(a.cron, now) }))
    .filter((x) => x.at)
    .sort((x, y) => x.at - y.at)[0];
  const missed = useMemo(() => list
    .map((a) => ({ agent: a, due: missedRun(a, snap?.updated_at) }))
    .filter((x) => x.due), [list, snap?.updated_at]);

  const openAgent = list.find((a) => a.id === openId) || null;

  if (loading) {
    return (
      <Page title="Agents" what={PAGE_WHAT}>
        <Loading label="Loading your agents…" rows={6} />
      </Page>
    );
  }

  return (
    <Page title="Agents" what={PAGE_WHAT}
      actions={<Button variant="secondary" icon={HelpCircle} href="#how-to-run" external={false}>How to run an agent</Button>}>
      {error && !snap && <ErrorBox error={error} onRetry={reload} title="Could not load the agents" />}

      {!error && !usable && (
        <Empty icon={Bot} title="Agent list not available yet">
          The list of agents comes from your Mac. A small job there sends it every 30 minutes while the Mac is awake.
          {data?.error ? ' The last attempt could not read it.' : ''}
        </Empty>
      )}

      {usable && (
        <>
          {missed.length > 0 && (
            <Callout tone="warn" icon={AlertTriangle}
              title={missed.length === 1 ? '1 agent may have missed its last run' : `${missed.length} agents may have missed their last run`}>
              <ul className="mt-1 space-y-1">
                {missed.map(({ agent, due }) => (
                  <li key={agent.id}>
                    <a href={`#agent-${agent.id}`} className="font-semibold underline-offset-2 hover:underline">{plainAgentName(agent)}</a>
                    {' '}was due {fmtWhen(due, now)}. Your Mac may have been asleep; press Run now if you need it today.
                  </li>
                ))}
              </ul>
            </Callout>
          )}

          <Section title={`You have ${plural(list.length, 'agent')}`}
            what="How many run by themselves, how many wait for you, and which one runs next."
            info="An agent is a Claude helper on your Mac. Each one does one job, such as catching enquiries or writing the daily report. All times are India time.">
            <StatGrid cols={4}>
              <Stat value={timed.length} label="On a timer" meaning="run by themselves at set times" tone="green"
                onClick={() => scrollToId('daily')} cta="Jump to them" />
              <Stat value={grouped['run-now'].length} label="Run now only" meaning="start only when you press Run now"
                onClick={() => scrollToId('run-now')} cta="Jump to them" />
              <Stat value={grouped.off.length} label="Switched off" meaning="paused or cancelled; they will not run" tone="slate"
                onClick={() => scrollToId('off')} cta="Jump to them" />
              <Stat value={soonest ? fmtClock(soonest.at) : null}
                label={soonest ? `Next: ${plainAgentName(soonest.agent)}` : 'Next timed run'}
                meaning={soonest ? `${fmtWhen(soonest.at, now)}${relExtra(soonest.at, now) ? ` (${relExtra(soonest.at, now)})` : ''}` : undefined}
                onClick={soonest ? () => scrollToId(`agent-${soonest.agent.id}`) : undefined} cta="See this agent" />
            </StatGrid>
            <Freshness at={snap.updated_at} className="mt-3" />
          </Section>

          <JumpNav links={[
            { id: 'next-24-hours', label: 'Next 24 hours', count: nextDay.length },
            ...GROUPS.map((g) => ({ id: g.id, label: g.title, count: grouped[g.id].length })),
            { id: 'switches', label: 'Safety switches' },
            { id: 'how-to-run', label: 'How to run an agent' },
          ]} />

          <Section id="next-24-hours" title="Coming up in the next 24 hours"
            what="Every timed run from now until this time tomorrow, in India time. Tap one to see that agent.">
            <Card bodyClassName="py-4">
              <NextDay runs={nextDay} now={now} />
            </Card>
          </Section>

          {GROUPS.map((g) => (
            <Section key={g.id} id={g.id} title={`${g.title} (${grouped[g.id].length})`} what={g.what}>
              {grouped[g.id].length ? (
                <div className="grid gap-4">
                  {grouped[g.id].map((a) => (
                    <AgentCard key={a.id} agent={a} now={now} snapshotAt={snap.updated_at} onDetails={setOpenId} />
                  ))}
                </div>
              ) : (
                <Empty title={g.empty}>A card appears here when an agent is set this way in the Claude app.</Empty>
              )}
            </Section>
          ))}
        </>
      )}

      <Section id="switches" title="Safety switches"
        what="What is stopped, paused or on hold on purpose, since when, and why."
        info="These protect your WhatsApp number, your accounts and your lists. They are changed only in a chat with Claude, never from this dashboard.">
        {error && !items.switches
          ? <ErrorBox error={error} onRetry={reload} title="Could not load the switches" />
          : <Switches snap={items.switches} now={now} />}
      </Section>

      <Section id="how-to-run" title="How to run an agent"
        what="Start any agent yourself from the Claude app on your Mac, for example after the Mac was asleep.">
        <HowToRun />
      </Section>

      <AgentDrawer agent={openAgent} now={now} snapshotAt={snap?.updated_at} onClose={() => setOpenId('')} />
    </Page>
  );
}
