// The stall ★ campaign (Khadya Khurak 2026, people met at Stall 254): the only campaign running.
// The agents send it; this view shows where it stands, today's WhatsApps against the
// limits, every message word for word (per touch and per person), what went out each day and what
// goes next, who to call and who stopped. The message texts load only when she opens a part that
// shows them (useStallMessages).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, CalendarCheck, Megaphone } from 'lucide-react';
import { Callout, Card, Freshness, Pill, Section, Stat, StatGrid, fmtDate, fmtNum, istToday, plural, useNow } from '../../ui';
import { TOUCH_EXPLAINED } from '../../labels';
import { JumpLinks, More, scrollToId, useSetParams } from './bits';
import Timeline from './Timeline';
import PeopleTable from './PeopleTable';
import WaToday, { WA_TODAY_INFO } from './WaToday';
import StallMessages, { MessagesGate } from './Messages';
import SentEachDay from './SentEachDay';
import PersonDrawer from './PersonDrawer';
import useStallMessages from './useStallMessages';
import { RowActions } from '../../requests/RequestBits';
import { ROW_BUTTONS, targets } from '../../requests/actionsUi';
import { Activity, CallList, NeedsYou, StopsCard, TierBreakdown, WaitingForEmail, WhatsAppCard } from './StallParts';
import {
  STALL_TOUCH_ORDER, STALL_TOUCH_SHORT, TIERS, TIER_ORDER, companyIndex, fmtDay, fmtWindow, snapData, touchState, touchTitle, touchWhat,
} from './util';

const touchIdx = (k) => { const i = STALL_TOUCH_ORDER.indexOf(k); return i === -1 ? 99 : i; };
const sentOf = (t) => (t.email?.sent || 0) + (t.wa?.sent || 0);
const joinWords = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

function HowItWorks({ kk, touches }) {
  return (
    <More summary="How this campaign works: tiers, touches and who sends what">
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 text-[15px] leading-relaxed text-slate-700 shadow-sm sm:p-5">
        <p>
          <span className="font-semibold text-slate-900">Who sends it.</span> Your agents do. The Gmail outreach agent writes each
          person's email as a Gmail draft and schedules most of them; some wait in your Gmail Drafts for you to press Send.
          The stall ★ WhatsApp agent sends the WhatsApps, only in sittings you start, and only after that person's email has gone.
          Every message was written and checked before the campaign started.
        </p>
        <p><span className="font-semibold text-slate-900">What a touch is.</span> {TOUCH_EXPLAINED} There is no touch 2 in this campaign.</p>
        <div>
          <div className="font-semibold text-slate-900">The touches, in order</div>
          <ol className="mt-1 space-y-1.5">
            {touches.map((t) => (
              <li key={t.touch} className="flex gap-2">
                <span className="tabular w-16 shrink-0 font-semibold text-navy">{touchTitle(t.touch)}</span>
                <span>
                  {touchWhat(t.label) || STALL_TOUCH_SHORT[t.touch]}
                  <span className="text-slate-500"> · {t.who || 'who not recorded'}{t.planned_dates?.from ? ` · ${fmtWindow(t.planned_dates.from, t.planned_dates.to)}` : ''}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <div className="font-semibold text-slate-900">The tiers</div>
          <ul className="mt-1 space-y-1.5">
            {TIER_ORDER.map((k) => (
              <li key={k} className="flex gap-2">
                <span className="w-16 shrink-0 font-semibold text-navy">{TIERS[k].name}</span>
                <span>{TIERS[k].gets}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-slate-500">Touches 6 and 7 go to everyone who was emailed and has not stopped.</p>
        </div>
        <div>
          <div className="font-semibold text-slate-900">The rules</div>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {kk.no_sundays && <li>No messages on Sundays.</li>}
            {kk.quiet_days?.length > 0 && <li>Quiet days with no messages: {joinWords(kk.quiet_days.map(fmtDay))}.</li>}
            <li>Anyone who replies, bounces, asks to stop or starts a one-to-one chat with you gets nothing more from the campaign.</li>
            <li>You call each Tier A person 1–2 days after touch 1, and each Tier B person after touch 4.</li>
            <li>Held people (for example suppliers or doubtful cards) get nothing until the hold is cleared in a chat.</li>
          </ul>
        </div>
      </div>
    </More>
  );
}

export default function StallStar({ items, peopleApi }) {
  const now = useNow(60000);
  const today = useMemo(() => istToday(), [now]); // eslint-disable-line react-hooks/exhaustive-deps
  const kkItem = items.kk_star;
  const kk = snapData(kkItem);
  const gmItem = items.gmail;
  const gm = snapData(gmItem);
  const sw = snapData(items.switches);
  const setParams = useSetParams({ show: 'all' });
  const [highlight, setHighlight] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const wa = snapData(items.wa_today);

  // Message texts: loaded only once she opens a part that shows them.
  const msgs = useStallMessages();
  const [person, setPerson] = useState(null);          // { row } or { pid, company }: the open "Messages to …" drawer
  const [readTouch, setReadTouch] = useState(null);    // scroll to this touch's texts once they are on screen
  const openPerson = (target) => { msgs.open(); setPerson(target); };
  const goRead = (k) => { msgs.open(); setReadTouch(k); };
  useEffect(() => {
    if (!readTouch || !msgs.data) return;
    scrollToId(`msg-${readTouch}`);
    setReadTouch(null);
  }, [readTouch, msgs.data]);

  const touches = useMemo(() => [...(kk?.touches || [])].sort((a, b) => touchIdx(a.touch) - touchIdx(b.touch)), [kk]);
  const people = peopleApi.data?.people;
  const findLead = useMemo(() => companyIndex(people), [people]);
  const peopleByTouch = useMemo(() => {
    const out = {};
    for (const p of people || []) {
      const keys = new Set([...Object.keys(p.plan || {}), ...Object.keys(p.ticks || {})]);
      keys.forEach((k) => { out[k] = (out[k] || 0) + 1; });
    }
    return out;
  }, [people]);
  const personByRow = useMemo(() => {
    const m = new Map();
    for (const s of [...(gm?.last_7_days?.kk_star?.stops || []), ...(gm?.today?.kk_star?.stops || [])]) {
      if (s.row != null && s.person) m.set(s.row, s.person);
    }
    return m;
  }, [gm]);

  const pickTouch = (k) => {
    setHighlight(k);
    scrollToId(`touch-${k}`);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setHighlight(null), 2500);
  };
  const seePeople = (changes) => { setParams(changes); scrollToId('people'); };

  const switches = sw?.switches || [];
  const switchRow = switches.find((s) => s.key === 'stall_star_whatsapp');
  const coldRow = switches.find((s) => s.key === 'cold_whatsapp');
  const weekWarnings = gm?.last_7_days?.kk_star?.wa_warnings || [];

  // ── What needs her, most urgent first ──
  const needs = useMemo(() => {
    if (!kk) return [];
    const out = [];
    const waStopped = kk.wa_stop?.whatsapp_stopped || wa?.paused?.on || wa?.stop_until?.active;
    if (waStopped) {
      const s = kk.wa_stop?.switched_off || kk.wa_stop?.stopped_48h || (wa?.paused?.on ? wa.paused : wa?.stop_until);
      out.push({
        key: 'wa', tone: 'accent', title: wa?.paused?.on ? 'Campaign WhatsApp is paused' : 'Stall ★ WhatsApp is stopped',
        body: `${s?.why || 'No stall ★ WhatsApp goes out until this clears.'} It restarts only when you say so in a chat.`,
        action: { label: 'See WhatsApp today', onClick: () => scrollToId('wa-today') },
      });
    }
    const left = msgs.data?.drafts_left_in_gmail_for_stopped_or_held || [];
    if (left.length) {
      out.push({
        key: 'left', tone: 'accent',
        title: `${plural(left.length, 'email is', 'emails are')} still in your Gmail for someone who stopped or is held`,
        body: `${joinWords(left.map((d) => d.company))}. If it should not go, remove it in Gmail.`,
        action: { label: 'See which', onClick: () => scrollToId('whats-next') },
      });
    }
    const drafts = touches.filter((t) => t.email?.waiting_in_drafts > 0);
    const draftsTotal = drafts.reduce((n, t) => n + t.email.waiting_in_drafts, 0);
    const waiting = kk.waiting_for_email_send || [];
    if (draftsTotal > 0) {
      out.push({
        key: 'drafts', tone: 'accent',
        title: `${plural(draftsTotal, 'email is', 'emails are')} waiting in your Gmail Drafts`,
        body: `Open Gmail, go to Drafts and press Send (${drafts.map((t) => `${touchTitle(t.touch).toLowerCase()}: ${fmtNum(t.email.waiting_in_drafts)}`).join(', ')}).`
          + (waiting.length ? ` ${plural(waiting.length, 'WhatsApp waits', 'WhatsApps wait')} until the matching email has gone.` : ''),
        extra: (
          <>
            <WaitingForEmail rows={waiting} />
            <RowActions buttons={ROW_BUTTONS.kk_sent} target={targets.kkSent()} name="The stall ★ emails in your Gmail Drafts"
              context="After you press Send in Gmail" className="mt-2" />
          </>
        ),
      });
    } else if (waiting.length) {
      out.push({
        key: 'waiting', tone: 'amber',
        title: `${plural(waiting.length, 'WhatsApp is', 'WhatsApps are')} waiting for an email to go out first`,
        body: 'Each WhatsApp follows that person\'s email. Scheduled emails go by themselves.',
        extra: <WaitingForEmail rows={waiting} />,
      });
    }
    const calls = kk.calls || [];
    const callsNow = calls.filter((c) => c.due && c.due <= today);
    const callsLater = calls.length - callsNow.length;
    if (callsNow.length) {
      const names = callsNow.slice(0, 3).map((c) => c.company);
      out.push({
        key: 'calls', tone: 'accent',
        title: `Call ${plural(callsNow.length, 'person', 'people')} today`,
        body: `${joinWords(names)}${callsNow.length > 3 ? ` and ${fmtNum(callsNow.length - 3)} more` : ''}.`
          + (callsLater ? ` ${fmtNum(callsLater)} more from tomorrow.` : ''),
        action: { label: 'Open the call list', onClick: () => scrollToId('calls') },
      });
    } else if (callsLater) {
      out.push({
        key: 'calls', tone: 'amber',
        title: `${plural(callsLater, 'call is', 'calls are')} coming up`,
        body: 'The first ones are due tomorrow or later.',
        action: { label: 'Open the call list', onClick: () => scrollToId('calls') },
      });
    }
    for (const t of touches) {
      if (!t.waits_for || touchState(t, today).key === 'done') continue;
      out.push({
        key: `waits-${t.touch}`, tone: 'amber',
        title: `${touchTitle(t.touch)} (${STALL_TOUCH_SHORT[t.touch] || touchWhat(t.label)}) is waiting for you`,
        body: `${t.waits_for}${t.planned_dates?.from ? ` It is planned for ${fmtWindow(t.planned_dates.from, t.planned_dates.to)}.` : ''}`,
        action: { label: `See ${touchTitle(t.touch).toLowerCase()}`, onClick: () => pickTouch(t.touch) },
      });
    }
    return out;
  }, [kk, touches, today, wa, msgs.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const goingNow = touches.filter((t) => touchState(t, today).key === 'now');
  const next = touches.filter((t) => touchState(t, today).key === 'upcoming');
  const nextFrom = next.length ? next.reduce((m, t) => (t.planned_dates.from < m ? t.planned_dates.from : m), next[0].planned_dates.from) : null;
  const nextGroup = next.filter((t) => t.planned_dates.from === nextFrom);
  const approvedDay = /^\d{4}-\d{2}-\d{2}/.exec(String(kk?.approved || ''))?.[0];
  const snapshotSent = kk ? touches.reduce((n, t) => n + sentOf(t), 0) : null;
  const callsCount = kk?.calls?.length || 0;
  const stopsCount = kk?.stops?.length || 0;

  return (
    <div className="space-y-10">
      {/* ── The campaign at a glance ── */}
      <section aria-label="The stall ★ campaign at a glance" className="space-y-4">
        {!kk ? (
          <Callout tone="warn" title="The stall ★ figures from your Mac are not available yet">
            {kkItem?.data?.error
              ? `Your Mac could not read the campaign file (${kkItem.data.error}).`
              : 'They arrive from your Mac about every 30 minutes.'} The list of people below comes straight from the app.
            <Freshness at={kkItem?.updated_at} className="mt-2" />
          </Callout>
        ) : (
          <>
            <Card tone="navy" title={kk.name || 'Khadya Khurak · met at stall ★'}
              what="People who visited PHE's Stall 254 at Khadya Khurak 2026 and were marked ★. This is the only campaign running now.">
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  <Pill tone="green" icon={Megaphone}>Running</Pill>
                  {approvedDay && <Pill tone="navy" icon={CalendarCheck}>Approved by you on {fmtDate(approvedDay)}</Pill>}
                  <Pill tone="navy" icon={Bot}>Sent by your agents</Pill>
                </div>
                <p className="text-[16px] text-white">
                  {goingNow.length
                    ? <>Going out now: <span className="font-semibold">{joinWords(goingNow.map((t) => `${touchTitle(t.touch)} (${STALL_TOUCH_SHORT[t.touch] || touchWhat(t.label)})`))}</span>.</>
                    : 'Nothing is going out today.'}
                  {nextFrom && <> Next: <span className="font-semibold">{joinWords(nextGroup.map((t) => touchTitle(t.touch)))}</span> from {fmtDay(nextFrom)}.</>}
                </p>
              </div>
            </Card>
            <Freshness at={kkItem.updated_at} />
            <StatGrid cols={4}>
              <Stat value={kk.totals?.active} label="Still in the campaign" meaning="people getting messages"
                onClick={() => scrollToId('tiers')} cta="See the tiers" />
              <Stat value={kk.totals?.held} label="Held" meaning="kept out, for example suppliers or doubtful cards" tone="slate"
                onClick={() => seePeople({ show: 'held', tier: '', touch: '' })} cta="See who" />
              <Stat value={kk.totals?.stopped} label="Stopped" meaning="after a bounce, a reply or a chat with you" tone="slate"
                onClick={() => scrollToId('stopped')} cta="See why" />
              <Stat value={kk.totals?.all} label="In all" meaning="people in the campaign file on your Mac" tone="slate"
                info={`Your Mac's campaign file has ${fmtNum(kk.totals?.all)} people. The app's stall ★ list has ${peopleApi.data ? fmtNum(peopleApi.data.total) : 'its own count'}: existing customers, suppliers, service firms and heater makers stay out of the app's list on purpose.`}
                onClick={() => seePeople({ show: '', tier: '', touch: '' })} cta="See the list" />
            </StatGrid>
            <HowItWorks kk={kk} touches={touches} />
          </>
        )}
      </section>

      <JumpLinks links={[
        { id: 'wa-today', label: 'WhatsApp today', badge: wa?.paused?.on ? 'Paused' : wa?.stop_until?.active ? 'Stopped' : undefined },
        { id: 'needs-you', label: 'Needs you', count: needs.length, tone: 'accent' },
        { id: 'timeline', label: 'Timeline' },
        { id: 'messages', label: 'The messages', onGo: msgs.open },
        { id: 'sent-each-day', label: 'Sent each day', onGo: msgs.open },
        { id: 'tiers', label: 'Who is in it' },
        { id: 'calls', label: 'People to call', count: callsCount, tone: 'accent' },
        { id: 'stopped', label: 'Stopped and why', count: stopsCount },
        { id: 'whatsapp', label: 'WhatsApp switch' },
        { id: 'people', label: 'Everyone on the list', count: peopleApi.data?.total },
      ]} />

      <Section id="wa-today" title="WhatsApp today"
        what="Stall ★ WhatsApps sent today against the limits (10 at a sitting, 20 new chats a day), and whether they may go at all."
        info={WA_TODAY_INFO}>
        <WaToday item={items.wa_today} today={today} />
      </Section>

      {kk && (
        <>
          <Section id="needs-you" title="What needs you" what="Things only you can do for this campaign: press Send, make a call or decide something.">
            <NeedsYou items={needs} at={kkItem.updated_at} />
          </Section>

          <Section id="timeline" title="Where each touch stands"
            what="Each row is one touch. The red line is today. Tap a touch to see its counts."
            info="Counts come from your Mac's campaign file, the same numbers the agents use. Planned counts only people still in the campaign.">
            {touches.length ? (
              <Timeline touches={touches} today={today} quietDays={kk.quiet_days} noSundays={kk.no_sundays}
                highlighted={highlight} onPick={pickTouch} peopleByTouch={peopleByTouch}
                onSeePeople={(k) => seePeople({ touch: k, show: '', tier: '' })} onRead={goRead} />
            ) : (
              <Callout tone="info" title="No touches recorded yet">The touches appear here once the campaign file lists them.</Callout>
            )}
            <Freshness at={kkItem.updated_at} className="mt-4" />
          </Section>
        </>
      )}

      <Section id="messages" title="The messages"
        what="What each touch says, word for word: the email's subject and text, the WhatsApp and its photo, for any person on the list."
        info={'Each touch shows a real person\'s message first. Pick anyone under "See it for" to read their exact message. The softly marked words are the ones written for that person.'}>
        <MessagesGate msgs={msgs}
          what="See every email and WhatsApp in this campaign as it was written, or as it will go, for any person.">
          {(data) => <StallMessages data={data} today={today} updatedAt={msgs.updated_at} onOpenPerson={openPerson} />}
        </MessagesGate>
      </Section>

      <Section id="sent-each-day" title="Sent each day, and what goes next"
        what="How many emails and WhatsApps went out each day, and what goes out on each coming day.">
        <MessagesGate msgs={msgs} compact buttonLabel="Show the daily counts"
          what="The counts are worked out from each person's own messages, so they open together with the messages.">
          {(data) => <SentEachDay data={data} today={today} updatedAt={msgs.updated_at} />}
        </MessagesGate>
      </Section>

      {kk && (
        <>
          <div className="space-y-10">
            <Section id="tiers" title="Who is in it" what="How many people are in each tier, and how many are still getting messages. Tap a tier to see its people.">
              <TierBreakdown tiers={kk.tiers} tiersActive={kk.tiers_active}
                onPickTier={(k) => seePeople({ tier: k, touch: '', show: '' })} />
              <Freshness at={kkItem.updated_at} className="mt-3" />
            </Section>
            <Section title="Recent activity" what="Messages sent and drafts written, today and over the last 7 days.">
              <Activity today={gm?.today} week={gm?.last_7_days} at={gmItem?.updated_at} />
            </Section>
          </div>

          <Section title="People to call" what="Your calls after touch 1 and touch 4, with each number ready to tap.">
            <CallList calls={kk.calls} today={today} findLead={findLead} at={kkItem.updated_at} />
          </Section>

          <div className="grid grid-cols-1 gap-10 xl:grid-cols-2 xl:gap-6">
            <Section title="Stopped and why" what="Who stopped getting messages, grouped by the reason.">
              <StopsCard stops={kk.stops} personByRow={personByRow} findLead={findLead} at={kkItem.updated_at} />
            </Section>
            <Section title="WhatsApp switch and warning signs" what="Whether stall ★ WhatsApps may go out, any warning signs this week, and the safety limits.">
              <WhatsAppCard waStop={kk.wa_stop} limits={kk.limits} warnings={weekWarnings}
                switchRow={switchRow} coldRow={coldRow} at={kkItem.updated_at} />
            </Section>
          </div>
        </>
      )}

      <Section id="people" title="Everyone on the stall ★ list"
        what="Every person on the app's stall ★ list and where each message to them stands. Tap a row to see their messages."
        info="This list comes straight from the app. Each message's state and date come from your Mac's campaign file once the messages are open. Filters are kept in the address, so Back and reload keep them.">
        <PeopleTable data={peopleApi.data} loading={peopleApi.loading} error={peopleApi.error} reload={peopleApi.reload}
          touchOrder={touches.length ? touches.map((t) => t.touch) : STALL_TOUCH_ORDER} snapshotSent={snapshotSent}
          msgs={msgs} onOpenPerson={openPerson} today={today} />
      </Section>

      <PersonDrawer target={person} msgs={msgs} today={today} onClose={() => setPerson(null)} />
    </div>
  );
}
