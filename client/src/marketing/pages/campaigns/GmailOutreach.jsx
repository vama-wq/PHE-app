// One-to-one Gmail outreach to the cold lists (the gmail snapshot), plus every list step by step with
// its texts and people (the gmail_messages snapshot, fetched only on this view). Every cold list is on
// hold since 29 Dec 2026 until the owner approves a new campaign for it.
// READ ONLY: no send, schedule, mark-sent, export or delete buttons. Copying a text is the only action.
import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Inbox, MailCheck, MessageSquareReply } from 'lucide-react';
import {
  Callout, Card, DataTable, Empty, ErrorBox, Freshness, KeyValue, Loading, Pill, Section, Stat, StatGrid, fmtDate, fmtNum, plural,
} from '../../ui';
import { SEGMENTS, segmentName, segmentShort, segmentSort, segmentWhat } from '../../labels';
import { useSnapshotKey } from '../../useSnapshots';
import { scrollToId } from './bits';
import { STALL, gmailReason, leadsUrl, snapData } from './util';
import GmailListCard from './gmail/GmailListCard';
import PersonDrawer from './gmail/PersonDrawer';
import SentByDay from './gmail/SentByDay';
import { waitingStep } from './gmail/data';

const REPLY_CLASS = {
  interested: { name: 'Interested', tone: 'amber' },
  customer: { name: 'Existing customer', tone: 'green' },
  auto_reply: { name: 'Automatic reply', tone: 'gray' },
  bounce: { name: 'Bounce', tone: 'rose' },
  other: { name: 'Other', tone: 'slate' },
};
const replyClass = (c) => REPLY_CLASS[c] || { name: c ? String(c).replace(/_/g, ' ') : 'Not sorted', tone: 'slate' };
const sum = (o) => Object.values(o || {}).reduce((n, v) => n + (Number(v) || 0), 0);
const listName = (code, fallback) => (SEGMENTS[code] ? segmentName(code) : fallback || segmentName(code));

/** How the outreach works, from gmail_messages.rules (only what the snapshot says). */
function RulesBox({ rules }) {
  if (!rules) return null;
  const days = Array.isArray(rules.steps_days) && rules.steps_days.length
    ? `Days ${rules.steps_days.slice(0, -1).join(', ')}${rules.steps_days.length > 1 ? ` and ${rules.steps_days[rules.steps_days.length - 1]}` : ''} after the first email`
    : null;
  return (
    <Card title="How the Gmail outreach works" what="One email at a time from your own Gmail. The agent writes it as a draft; it goes when you press Send or at its Gmail send time.">
      <KeyValue items={[
        ['Steps for a usual list', days],
        ['New people a day', typeof rules.new_per_day === 'number' ? `Up to ${rules.new_per_day}` : null],
        ['Emails a day in all', typeof rules.max_total_per_day === 'number' ? `Up to ${rules.max_total_per_day}` : null],
        ['Which days', rules.weekdays_only ? 'Weekdays only' : null],
      ]} />
    </Card>
  );
}

export default function GmailOutreach({ items }) {
  const navigate = useNavigate();
  const gmItem = items.gmail;
  const gm = snapData(gmItem);
  const sw = snapData(items.switches);
  const at = gmItem?.updated_at;
  const msgs = useSnapshotKey('gmail_messages');
  const md = msgs.data && !msgs.data.error ? msgs.data : null;
  const [openLists, setOpenLists] = useState(() => new Set());
  const [person, setPerson] = useState(null);     // { list, row }
  const toggleList = useCallback((code) => setOpenLists((prev) => {
    const next = new Set(prev);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  }), []);
  // Lists with steps (the stall ★ list is sent by its own agents and has its own view).
  const detailLists = useMemo(() => (md?.lists || []).filter((l) => l.list !== STALL), [md]);
  const detailCodes = useMemo(() => new Set(detailLists.map((l) => l.list)), [detailLists]);
  const openList = (code) => {
    setOpenLists((prev) => new Set(prev).add(code));
    scrollToId(`gm-list-${code}`);
  };

  return (
    <div className="space-y-10">
      {gm ? (
        <GmailNumbers gm={gm} sw={sw} at={at}
          onList={(code) => (detailCodes.has(code) ? openList(code) : SEGMENTS[code] ? navigate(leadsUrl({ list: code })) : null)} />
      ) : (
        <Callout tone="warn" title="The Gmail outreach figures are not available yet">
          {gmItem?.data?.error ? `Your Mac could not read them (${gmItem.data.error}). ` : ''}
          They arrive from your Mac about every 30 minutes, with the same numbers as your 6:30 pm report.
          <Freshness at={at} className="mt-2" />
        </Callout>
      )}

      <Section id="gmail-days" title="Emails sent each day"
        what="How many one-to-one Gmail emails went out on each day, and to which lists. Newest first.">
        <Card footer={<Freshness at={msgs.updated_at} />}>
          {msgs.loading ? <Loading label="Loading the day-by-day figures…" rows={4} />
            : md ? <SentByDay byDay={md.sent_by_day} lists={md.lists || []} today={md.today} />
              : <p className="text-[15px] text-slate-500">The day-by-day figures are not available yet.</p>}
        </Card>
      </Section>

      <Section id="gmail-steps" title="Each list, step by step"
        what="Every Gmail list: its steps, what each email says, how many got it, who waits for the next one, and each person's emails. Tap a list to open it."
        info="Only each email's subject is kept on your Mac, because the agent wrote every email for its person. Where a step used the app campaign's text (the expo lists), the text is shown in full.">
        <StepsPart msgs={msgs} md={md} lists={detailLists} openLists={openLists} toggleList={toggleList}
          onPerson={(list, row) => setPerson({ list, row })} />
      </Section>

      {gm && <GmailTail gm={gm} at={at} />}

      <PersonDrawer list={person?.list} row={person?.row} bodiesNote={md?.bodies_note} onClose={() => setPerson(null)} />
    </div>
  );
}

/** Steps, texts and people for every list (gmail_messages). */
function StepsPart({ msgs, md, lists, openLists, toggleList, onPerson }) {
  if (msgs.loading) return <Loading label="Loading every list's steps and people…" rows={6} />;
  if (!md) {
    const notYet = msgs.error?.response?.status === 404 || msgs.data?.error;
    return notYet ? (
      <Callout tone="warn" title="The steps and people are not available yet">
        {msgs.data?.error ? `Your Mac could not read them (${msgs.data.error}). ` : ''}
        They come from your Mac with the other Gmail figures.
      </Callout>
    ) : (
      <ErrorBox error={msgs.error} onRetry={msgs.reload} title="Could not load the steps and people" />
    );
  }
  // What goes next: everyone whose next email is waiting, and whether any of it can go.
  let waiting = 0; let held = 0; const due = new Map();
  for (const l of lists) {
    for (const p of l.people || []) {
      if (p.status === 'stopped') continue;
      const w = waitingStep(p);
      if (!w) continue;
      waiting += 1;
      if (w.held) held += 1;
      else if (w.at) due.set(w.at, (due.get(w.at) || 0) + 1);
    }
  }
  const dueList = [...due].sort((a, b) => a[0].localeCompare(b[0]));
  const live = lists.filter((l) => l.state !== 'retired');
  const retired = lists.filter((l) => l.state === 'retired');
  const card = (l) => (
    <GmailListCard key={l.list} list={l} open={openLists.has(l.list)} onToggle={() => toggleList(l.list)}
      bodiesNote={md.bodies_note} today={md.today} onPerson={onPerson} />
  );
  return (
    <div className="space-y-6">
      {waiting === 0 ? (
        <Callout tone="info" title="Nobody is waiting for a next email" />
      ) : held === waiting ? (
        <Callout tone="warn" title={`What goes next: nothing. ${plural(waiting, 'person waits', 'people wait')} for a next email, all on lists that are on hold.`}>
          Nothing is written or sent to them until you approve a new campaign for their list. Each list below shows who waits and for which step.
        </Callout>
      ) : (
        <Callout tone="info" title={`What goes next: ${plural(waiting - held, 'email')} due`}>
          {dueList.length ? dueList.map(([d, n]) => `${fmtDate(d)}: ${fmtNum(n)}`).join(' · ') : 'The due days are not available yet.'}
          {held > 0 && ` ${plural(held, 'more person waits', 'more people wait')} on lists that are on hold.`}
        </Callout>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-3">
          {live.map(card)}
          {retired.length > 0 && (
            <>
              <h3 className="pt-3 text-[17px] font-semibold text-slate-700">Retired lists</h3>
              <p className="text-[15px] text-slate-600">Taken out of the Gmail outreach. Nothing more goes to them; their record is kept here.</p>
              {retired.map(card)}
            </>
          )}
        </div>
        <div className="space-y-4">
          <RulesBox rules={md.rules} />
          <Freshness at={msgs.updated_at} />
        </div>
      </div>
    </div>
  );
}

/** The numbers and the per-list table (the gmail snapshot). */
function GmailNumbers({ gm, sw, at, onList }) {
  const t = gm.totals || {};
  const holds = gm.hold_lists || [];
  const retired = gm.retired_lists || [];
  const holdSet = new Set(holds.map((h) => h.list));
  const retiredSet = new Set(retired.map((r) => r.list));
  const holdSince = (sw?.switches || []).filter((s) => s.state === 'hold' && s.since).map((s) => s.since).sort()[0] || null;
  const activeBy = t.active_by_list || {};
  const pausedActive = Object.entries(activeBy).filter(([k]) => holdSet.has(k)).reduce((n, [, v]) => n + v, 0);
  const stopped = t.stopped || {};
  const stoppedTotal = sum(stopped);
  const drafts = t.drafts_waiting || [];
  const sentToday = gm.today?.gmail_sent || {};
  const sent7 = gm.last_7_days?.gmail_sent || {};

  // Every list the outreach knows about: in a sequence, on hold, retired, or sent to this week.
  const codes = [...new Set([...Object.keys(activeBy), ...holdSet, ...retiredSet, ...Object.keys(sent7)])].sort(segmentSort);
  const nameFromSnap = new Map([...holds, ...retired].map((l) => [l.list, l.name]));
  const rows = codes.map((code) => ({
    code,
    name: listName(code, nameFromSnap.get(code)),
    what: SEGMENTS[code] ? segmentWhat(code) : '',
    active: activeBy[code] || 0,
    state: holdSet.has(code) ? 'hold' : code === STALL ? 'agents' : retiredSet.has(code) ? 'retired' : (activeBy[code] ? 'running' : 'none'),
    today: sentToday[code] || 0,
    week: sent7[code] || 0,
  }));
  const STATE_PILL = {
    hold: <Pill tone="amber">On hold</Pill>,
    agents: <Pill tone="navy">Sent by the stall ★ agents</Pill>,
    retired: <Pill tone="gray">Retired</Pill>,
    running: <Pill tone="green">Running</Pill>,
    none: <Pill tone="slate">No sequence</Pill>,
  };
  const STATE_ORDER = { running: 0, hold: 1, agents: 2, none: 3, retired: 4 };

  return (
    <>
      {holds.length > 0 ? (
        <Callout tone="warn"
          title={`All cold lists are on hold since ${holdSince ? fmtDate(holdSince, { year: false }) : '29 Dec'} until you approve a new campaign for each.`}>
          Nothing new is written or sent to these {plural(holds.length, 'list')}. People part-way through their emails wait where they are.
          To start a list again, approve it under Campaigns → Waiting for your OK.
        </Callout>
      ) : gm.lists_error ? (
        <Callout tone="warn" title="Which lists are on hold is not available yet">{gm.lists_error}</Callout>
      ) : (
        <Callout tone="info" title="No cold list is on hold right now" />
      )}

      <Section title="Gmail outreach in numbers"
        what="One-to-one emails from your own Gmail to the cold lists. The agent writes drafts; you or Gmail send them."
        info="Cold lists are companies that have not met PHE. Since Zoho was paused on 14 Nov 2026, each cold email goes from your Gmail, one person at a time.">
        <StatGrid cols={4}>
          <Stat value={t.active} label="Part-way through their emails"
            meaning={!t.active ? 'people in a Gmail sequence'
              : pausedActive >= t.active ? 'all of them on lists that are on hold'
                : `${fmtNum(pausedActive)} of them on lists that are on hold`}
            onClick={() => scrollToId('gmail-lists')} cta="See by list" />
          <Stat value={t.emails_sent} label="Emails sent" meaning="all time, one-to-one from your Gmail" tone="slate" />
          <Stat value={drafts.length} label="Drafts waiting for your Send" meaning="cold-email drafts you have not sent"
            tone={drafts.length ? 'accent' : 'slate'} onClick={() => scrollToId('gmail-drafts')} cta="See them" />
          <Stat value={stoppedTotal} label="Stopped" tone="slate"
            meaning={stopped.removed ? `including ${fmtNum(stopped.removed)} taken out with the old Khadya Khurak lists` : 'see why below'}
            onClick={() => scrollToId('gmail-stops')} cta="See why" />
        </StatGrid>
        <Freshness at={at} className="mt-3" />
      </Section>

      <Section id="gmail-lists" title="Each list and its Gmail emails"
        what="Who is part-way through their emails on each list, whether the list is on hold, and what went out recently. Tap a list to open its steps, texts and people below.">
        <DataTable caption="Gmail outreach by list" rows={rows} rowKey="code"
          onRowClick={(r) => onList(r.code)}
          initialSort={{ key: 'state', dir: 'asc' }}
          empty="No lists in the Gmail outreach yet."
          columns={[
            {
              key: 'name', label: 'List', sortValue: (r) => r.name,
              render: (r) => (
                <div>
                  <div className="font-semibold text-slate-900">{r.name}</div>
                  {r.what && <div className="text-sm text-slate-500">{r.what}</div>}
                </div>
              ),
            },
            {
              key: 'state', label: 'State', nowrap: true, sortValue: (r) => STATE_ORDER[r.state],
              render: (r) => (
                <div className="space-y-0.5">
                  {STATE_PILL[r.state]}
                  {r.state === 'hold' && holdSince && <div className="text-sm text-slate-500">since {fmtDate(holdSince, { year: false })}</div>}
                </div>
              ),
            },
            { key: 'active', label: 'Part-way through', align: 'right', nowrap: true, defaultDir: 'desc', sortValue: (r) => r.active, render: (r) => fmtNum(r.active) },
            { key: 'today', label: 'Sent today', align: 'right', nowrap: true, defaultDir: 'desc', sortValue: (r) => r.today, render: (r) => fmtNum(r.today) },
            { key: 'week', label: 'Sent in 7 days', align: 'right', nowrap: true, defaultDir: 'desc', sortValue: (r) => r.week, render: (r) => fmtNum(r.week) },
          ]} />
        <p className="mt-2 text-sm text-slate-500">
          The stall ★ list is not emailed from here: its own agents send it (see the Stall ★ campaign tab). Stops are counted for all lists together, below.
        </p>
      </Section>
    </>
  );
}

/** Why emails stopped, drafts waiting, replies (the gmail snapshot). */
function GmailTail({ gm, at }) {
  const t = gm.totals || {};
  const holds = gm.hold_lists || [];
  const drafts = t.drafts_waiting || [];
  const reasons = Object.entries(t.stopped_by_reason || {}).sort((a, b) => b[1] - a[1]);
  const weekStops = gm.last_7_days?.gmail_stops || {};
  const weekStopList = [
    ...(weekStops.replied || []).map((s) => ({ ...s, group: 'They replied' })),
    ...(weekStops.bounced || []).map((s) => ({ ...s, group: 'Email bounced' })),
    ...(weekStops.other || []).map((s) => ({ ...s, group: gmailReason(s.reason) })),
  ];
  const replies = gm.last_7_days?.replies || [];

  return (
    <>
      <div className="grid grid-cols-1 gap-10 xl:grid-cols-2 xl:gap-6">
        <Section id="gmail-stops" title="Why emails stopped" what="Everyone whose Gmail emails stopped, by reason, since the outreach began.">
          <Card footer={<Freshness at={at} />}>
            {reasons.length ? (
              <ul className="divide-y divide-slate-100">
                {reasons.map(([reason, n]) => (
                  <li key={reason} className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                    <span className="text-[15px] text-slate-700">{gmailReason(reason)}</span>
                    <span className="tabular text-[20px] font-bold text-navy">{fmtNum(n)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[15px] text-slate-500">Nobody has stopped yet.</p>
            )}
            <div className="mt-5 border-t border-slate-100 pt-4">
              <h4 className="text-[15px] font-semibold text-slate-900">Stopped in the last 7 days</h4>
              {weekStopList.length ? (
                <ul className="mt-1 space-y-1.5 text-[15px] text-slate-700">
                  {weekStopList.map((s, i) => (
                    <li key={`${s.company}-${i}`}>
                      <span className="font-medium text-slate-900">{s.company}</span>
                      <span className="text-slate-500"> · {s.group}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-0.5 text-[15px] text-slate-500">Nobody in the last 7 days.</p>
              )}
            </div>
          </Card>
        </Section>

        <Section id="gmail-drafts" title="Drafts waiting for you" what="Cold-email drafts the agent wrote that you have not sent yet.">
          <Card footer={<Freshness at={at} />}>
            {drafts.length ? (
              <ul className="divide-y divide-slate-100">
                {drafts.map((d) => (
                  <li key={d.id || `${d.company}-${d.step}`} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="text-[15px] font-semibold text-slate-900">{d.company}</div>
                    <div className="text-sm text-slate-500">
                      {[d.list ? segmentShort(d.list) : null, d.step ? `email ${d.step}` : null, d.made ? `written ${fmtDate(d.made, { year: false })}` : null].filter(Boolean).join(' · ')}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty icon={Inbox} title="No drafts waiting">
                When the agent writes a cold email for you to send, it shows here until you press Send in Gmail.
                {holds.length ? ' While every cold list is on hold, it writes none.' : ''}
              </Empty>
            )}
          </Card>
        </Section>
      </div>

      <Section title="Replies in the last 7 days" what="People who wrote back to an outreach email, sorted by the replies agent.">
        <Card footer={<Freshness at={at} />}>
          {replies.length ? (
            <ul className="divide-y divide-slate-100">
              {replies.map((r, i) => {
                const c = replyClass(r.class);
                return (
                  <li key={`${r.company}-${i}`} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-slate-900">{r.company}</span>
                      <Pill tone={c.tone}>{c.name}</Pill>
                      {r.has_draft && <Pill tone="red" icon={MessageSquareReply}>Draft answer waiting in Gmail</Pill>}
                    </div>
                    <div className="text-[15px] text-slate-700">{r.summary}</div>
                    <div className="text-sm text-slate-500">
                      {[r.date ? fmtDate(r.date) : null, r.list ? segmentShort(r.list) : null].filter(Boolean).join(' · ')}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty icon={MailCheck} title="No replies in the last 7 days">
              When someone answers an outreach email, the replies agent sorts it and it shows here (and on the Leads page).
            </Empty>
          )}
        </Card>
      </Section>
    </>
  );
}
