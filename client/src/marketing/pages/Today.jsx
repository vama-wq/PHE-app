// Today (/marketing): the owner's landing page, the answer to "what needs me now?".
//   1. Greeting, today's date and one line on how things stand.
//   2. Needs you today: ONE ranked list, each line with an Open button (Gmail or a dashboard page),
//      who can do it ("Claude can do this" buttons, or "Only you" with a Done tick on some lines),
//      and any request Claude handed back ("Claude needs you") at the top.
//   2b. Your requests to Claude: what she asked Claude to do from the dashboard (requests/).
//   3. Your agents: a compact strip of who ran on time.
//   4. What happened: a timeline for today or yesterday (?day=yesterday), filtered by kind (?show=…).
//   5. This week: six figures with their meaning, each leading to its list.
//   6. Coming up: key dates and the next run of every timer agent.
// Data: /api/marketing/overview (database, live), /api/marketing/today/day (database, one day),
// /api/marketing/campaign-months (months of campaign emails waiting for her OK)
// and the Mac snapshots (useSnapshots; shapes in MARKETING_SNAPSHOTS.md), plus the requests to
// Claude (/api/marketing/requests, /actions, /ticks). Nothing on this page sends a message or
// deletes anything: an "Ask Claude" button only leaves a request for the helper on her Mac, after
// she has read what Claude will do and pressed Yes, and a Done tick only hides a line.
import { useEffect, useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import { useApi } from '../api';
import { useAuth } from '../auth';
import { useSnapshots } from '../useSnapshots';
import { TOUCH_EXPLAINED } from '../labels';
import {
  Button, Card, ErrorBox, Freshness, Loading, Page, Section, Stat, StatGrid, istToday, toDate, useNow, useQueryParam,
} from '../ui';
import AgentStrip from './today/AgentStrip';
import NeedsList from './today/NeedsList';
import { DaySwitch, KindFilter, TimelineList } from './today/Timeline';
import { KeyDates, NextRuns } from './today/ComingUp';
import { agentsHealth } from './today/agents';
import { buildDates } from './today/coming';
import { buildNeeds } from './today/needs';
import { KINDS, buildTimeline } from './today/timelineData';
import { buildWeek } from './today/week';
import { addDays, fmtLongDate, fmtTime, istHour } from './today/time';
import { ISRAEL_TRIP } from './today/words';
import useNeedsView from '../requests/useNeedsView';
import useRequests from '../requests/useRequests';
import RequestsPanel from '../requests/RequestsPanel';

const AUTO_REFRESH_MS = 10 * 60 * 1000;
const STALE_MS = 3 * 3600 * 1000;

/** The oldest "updated_at" among the snapshot keys a block used (so its "Updated" line is honest). */
function oldestAt(items, keys) {
  const times = keys.map((k) => toDate(items[k]?.updated_at)).filter(Boolean);
  if (!times.length) return null;
  return new Date(Math.min(...times.map((d) => d.getTime()))).toISOString();
}

function greetingFor(now, name) {
  const h = istHour(now);
  const word = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = String(name || '').trim().split(/\s+/)[0];
  return first ? `${word}, ${first}` : word;
}

function stateSentence({ needs, agents, macAt, now, today }) {
  const bits = [];
  if (needs) {
    const back = (needs.claudeNeeds || []).length;
    const n = needs.lines.length + back;
    if (!n) bits.push(needs.unavailable.length ? 'Nothing needs you in the figures that are in; some have not arrived yet.' : 'Nothing needs you right now.');
    else {
      const first = back ? 'a request Claude handed back to you' : needs.lines[0].short;
      bits.push(n === 1 ? `1 thing needs you today: ${first}.` : `${n} things need you today, starting with ${first}.`);
    }
  }
  if (agents) {
    const missed = agents.filter((a) => a.state === 'missed').length;
    if (missed) bits.push(`${missed} ${missed === 1 ? 'agent' : 'agents'} missed ${missed === 1 ? 'its' : 'their'} last run.`);
    else if (agents.some((a) => a.state === 'ok')) bits.push('The agents ran on time.');
  }
  const mac = toDate(macAt);
  if (mac && now - mac.getTime() > STALE_MS) {
    const hours = Math.round((now - mac.getTime()) / 3600000);
    bits.push(`Your Mac last sent figures ${hours} hours ago, so some may be old.`);
  }
  if (today >= ISRAEL_TRIP.from && today <= ISRAEL_TRIP.to) bits.push('The team is in Israel until 8 Jan.');
  return bits.join(' ');
}

const NAV_ITEMS = [
  { id: 'needs', label: 'Needs you' },
  { id: 'requests', label: 'Your requests to Claude' },
  { id: 'agents', label: 'Agents' },
  { id: 'happened', label: 'What happened' },
  { id: 'week', label: 'This week' },
  { id: 'coming', label: 'Coming up' },
];

function JumpNav({ needsCount, openRequests }) {
  const go = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    // Move keyboard focus to the section's heading so Tab continues from there.
    const h = el.querySelector('h2');
    if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
  };
  return (
    <nav aria-label="On this page" className="-mx-4 overflow-x-auto px-4 scrollbar-thin sm:mx-0 sm:px-0">
      <ul className="flex gap-2 pb-1">
        {NAV_ITEMS.map((n) => (
          <li key={n.id} className="shrink-0">
            <button type="button" onClick={() => go(n.id)}
              className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-full bg-white px-4 text-[15px] font-semibold text-navy-700 ring-1 ring-inset ring-slate-300 hover:bg-navy-50 hover:ring-navy-300">
              {n.label}
              {n.id === 'needs' && needsCount > 0 && (
                <span className="tabular rounded-full bg-accent px-2 text-[13px] leading-5 text-white">{needsCount}</span>
              )}
              {n.id === 'requests' && openRequests > 0 && (
                <span className="tabular rounded-full bg-sky-100 px-2 text-[13px] leading-5 text-sky-800">{openRequests}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function Today() {
  const now = useNow(60000);
  const today = istToday();
  const { user } = useAuth();
  const overview = useApi('/marketing/overview');
  const snaps = useSnapshots();
  const [dayParam, setDayKey] = useQueryParam('day', 'today');
  const [kindParam, setKind] = useQueryParam('show', 'all');
  const dayKey = dayParam === 'yesterday' ? 'yesterday' : 'today';
  const kind = KINDS.some((k) => k.id === kindParam) ? kindParam : 'all';
  const date = dayKey === 'yesterday' ? addDays(today, -1) : today;
  const day = useApi('/marketing/today/day', { params: { date } });
  // Months of campaign emails waiting for her OK (MARKETING_CAMPAIGN_MONTHS.md). A 404 (not on the server yet) is quiet.
  const months = useApi('/marketing/campaign-months');
  const requests = useRequests();

  const greeting = greetingFor(now, user?.name);
  // Page sets the tab title from its title; the greeting is not a good tab name.
  useEffect(() => { document.title = 'Today · PHE Marketing'; }, [greeting]);

  const { reload: reloadOverview } = overview;
  const { reload: reloadDay } = day;
  const { reload: reloadMonths } = months;
  const { reload: reloadSnaps } = snaps;
  const { reload: reloadRequests } = requests;
  const refreshAll = () => { reloadOverview(); reloadDay(); reloadSnaps(); reloadRequests(); reloadMonths(); };
  // Keep the page fresh while it is open: every 10 minutes, when the tab is in view.
  // (Requests to Claude refresh every minute by themselves while one is waiting.)
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') { reloadOverview(); reloadDay(); reloadSnaps(); reloadRequests(); reloadMonths(); }
    }, AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, [reloadOverview, reloadDay, reloadSnaps, reloadRequests, reloadMonths]);

  const items = snaps.items || {};
  const settled = !overview.loading && !snaps.loading;
  const ov = overview.data;

  const agents = useMemo(() => agentsHealth(items.agents, { now, today }), [items.agents, now, today]);
  const built = useMemo(() => (settled ? buildNeeds({ overview: ov, snaps: items, today, now, campaignMonths: months.data, monthsError: months.error }) : null),
    [settled, ov, items, today, now, months.data, months.error]);
  // Her Done ticks hide lines; requests Claude handed back show first.
  const { view: needs, dismiss, reqs } = useNeedsView(built);
  const openRequests = requests.requests.filter((r) => r.status === 'waiting' || r.status === 'working').length;
  const timeline = useMemo(() => buildTimeline({ date, dayData: day.data, snaps: items }), [date, day.data, items]);
  const week = useMemo(() => buildWeek({ overview: ov, snaps: items, today, now }), [ov, items, today, now]);
  const coming = useMemo(() => buildDates({ overview: ov, snaps: items, today }), [ov, items, today]);

  const macAt = items.meta?.updated_at || oldestAt(items, Object.keys(items));
  const shownItems = kind === 'all' ? timeline.items : timeline.items.filter((i) => i.kind === kind);
  const kindLabel = { all: 'events', messages: 'messages', leads: 'lead changes', enquiries: 'enquiries', replies: 'replies', agents: 'agent runs' }[kind] || 'events';
  const busy = overview.refreshing || day.refreshing;
  const isToday = date === today;

  return (
    <Page
      title={greeting}
      what={`${fmtLongDate(now)}. ${settled ? stateSentence({ needs, agents, macAt, now, today }) : 'Checking what needs you…'}`}
      actions={(
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <Button variant="secondary" icon={RefreshCw} loading={busy} onClick={refreshAll}>Refresh</Button>
          {ov?.generated_at && <span className="text-sm text-slate-500">App figures checked at {fmtTime(ov.generated_at)}</span>}
        </div>
      )}
    >
      <div className="-mt-4">
        <JumpNav needsCount={needs ? needs.lines.length + (needs.claudeNeeds || []).length : 0} openRequests={openRequests} />
      </div>

      {/* ── Needs you today ─────────────────────────────────────────────── */}
      <Section id="needs" title="Needs you today"
        what="One list, most urgent first. Open takes you straight to the place to act. Where it says “Claude can do this”, press the button, check what Claude will do, and say yes."
        info="Worked out from the app's records and the figures your Mac sends every 30 minutes. Lines with nothing to do are hidden. “Only you” lines have a Done tick that hides them until a new name arrives. Nothing on this page sends a message.">
        {overview.error && (
          <ErrorBox className="mb-3" error={overview.error} onRetry={reloadOverview}
            title="Could not load the app's figures (social posts, LinkedIn)" />
        )}
        {snaps.error && (
          <ErrorBox className="mb-3" error={snaps.error} onRetry={reloadSnaps}
            title="Could not load the figures from your Mac (campaign, replies, enquiries, tenders, blog)" />
        )}
        <Card footer={(
          <div className="space-y-1">
            <Freshness at={needs ? oldestAt(items, needs.macKeys) : null} label="Figures from your Mac updated" />
            <p className="text-sm text-slate-500">Social posts and LinkedIn come straight from the app, so they are always current.</p>
          </div>
        )}>
          {needs ? <NeedsList needs={needs} reqs={reqs} onDismiss={dismiss} /> : <Loading label="Checking what needs you…" rows={4} />}
        </Card>
      </Section>

      {/* ── Your requests to Claude ─────────────────────────────────────── */}
      <Section id="requests" title="Your requests to Claude"
        what="What you asked Claude to do from this dashboard: waiting ones first, then the last 14 days, with what Claude did."
        info="A helper on your Mac checks for new requests every 30 minutes, 11 am to 8 pm, Monday to Saturday, while the Mac is on. It does only what the request said, and never sends an email, WhatsApp or LinkedIn message. You can cancel a request until Claude starts it.">
        <RequestsPanel />
      </Section>

      {/* ── Your agents (compact) ───────────────────────────────────────── */}
      <Section id="agents" title="Your agents"
        what="Whether each agent ran when it should. Tap one for what it does and when.">
        <AgentStrip agents={agents} updatedAt={items.agents?.updated_at} now={now} error={snaps.error} />
      </Section>

      {/* ── What happened ───────────────────────────────────────────────── */}
      <Section id="happened" title={isToday ? 'What happened today' : 'What happened yesterday'}
        what="Messages sent, lead changes, enquiries, replies and agent runs, newest first."
        info={`${TOUCH_EXPLAINED} Reply and enquiry times are when the agent found them. For agents, only each one's latest run is known, so an agent that also ran today shows under today only.`}
        actions={<DaySwitch value={dayKey} onChange={setDayKey} />}>
        <div className="space-y-4">
          <KindFilter value={kind} onChange={setKind} counts={timeline.counts} />
          <Card footer={(
            <div className="space-y-1">
              <Freshness at={timeline.usedMac.length ? oldestAt(items, timeline.usedMac) : items.meta?.updated_at} label="Figures from your Mac updated" />
              {day.data?.generated_at && <p className="text-sm text-slate-500">App records checked at {fmtTime(day.data.generated_at)}.</p>}
            </div>
          )}>
            {day.error && (
              <ErrorBox className="mb-4" error={day.error} onRetry={reloadDay} title="Could not load this day's records from the app" />
            )}
            {day.loading ? (
              <Loading label="Loading the day…" rows={5} />
            ) : (
              <>
                {timeline.notes.length > 0 && (
                  <ul className="mb-4 space-y-1 text-sm text-slate-500">
                    {timeline.notes.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                )}
                <TimelineList key={`${date}-${kind}`} items={shownItems}
                  emptyText={kind === 'all'
                    ? `Nothing recorded ${isToday ? 'yet today' : 'yesterday'}. Messages, replies and enquiries appear here as the agents and you work; the first agents run at 11 am.`
                    : `No ${kindLabel} ${isToday ? 'yet today' : 'yesterday'}. Pick "Everything" to see the rest.`} />
              </>
            )}
          </Card>
        </div>
      </Section>

      {/* ── This week ───────────────────────────────────────────────────── */}
      <Section id="week" title="This week"
        what="The last 7 days in six numbers. Tap one to see the list behind it."
        info="Messages sent, replies and Google clicks come from your Mac and are as fresh as its last update, shown below. The other figures are live from the app.">
        {overview.loading || snaps.loading ? <Loading rows={3} /> : (
          <>
            <StatGrid cols={3}>
              {week.map((s) => (
                <Stat key={s.key} value={s.value} label={s.label} meaning={s.meaning} to={s.to} info={s.info} cta={s.cta} />
              ))}
            </StatGrid>
            <Freshness className="mt-3" at={oldestAt(items, ['gmail', 'wa_replies', 'seo'])} label="Figures from your Mac updated" />
          </>
        )}
      </Section>

      {/* ── Coming up ───────────────────────────────────────────────────── */}
      <Section id="coming" title="Coming up"
        what="Campaign dates, trips, tender closing dates and planned posts, soonest first, and when each agent runs next.">
        <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="space-y-3">
            {snaps.loading ? <Loading rows={4} /> : <KeyDates dates={coming.dates} today={today} />}
            <Freshness at={coming.usedMac.length ? oldestAt(items, coming.usedMac) : null} label="Dates from your Mac updated" />
          </div>
          <NextRuns agents={agents} footer={<Freshness at={items.agents?.updated_at} />} />
        </div>
      </Section>
    </Page>
  );
}
