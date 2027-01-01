// Every other list in the database (not stall ★, not Enquiries): how many people, their statuses,
// whether a campaign is approved (gmail HOLD), and every message the app has recorded for the list.
// Then "Older campaigns (paused)": every old list campaign with its texts step by step and how many went
// out (./gmail/OldCampaigns.jsx). READ ONLY: no send, schedule, export or delete buttons.
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpenText, ChevronRight, History, Mail, MessageCircle, Phone, Users } from 'lucide-react';
import {
  Button, Callout, Card, Empty, ErrorBox, Freshness, Loading, Pill, Section, Stat, StatGrid, cx, fmtDate, fmtNum, fmtRel, plural,
} from '../../ui';
import { STATUSES, channelName, segmentName, segmentSort, segmentWhat } from '../../labels';
import { useSnapshotKey } from '../../useSnapshots';
import { JumpLinks, More, scrollToId } from './bits';
import { ENQUIRIES, STALL, leadsUrl, listTouchName, snapData } from './util';
import OldCampaigns from './gmail/OldCampaigns';
import { OLD_CAMPAIGN_LISTS } from './gmail/data';

const BAR_BG = {
  slate: 'bg-slate-400', gray: 'bg-slate-300', sky: 'bg-sky-500', navy: 'bg-navy', violet: 'bg-violet-500',
  amber: 'bg-amber-500', orange: 'bg-orange-500', green: 'bg-emerald-600', rose: 'bg-rose-500',
};
const CHANNEL_ICON = { email: Mail, whatsapp: MessageCircle, call: Phone };

function StatusBreakdown({ list }) {
  const parts = STATUSES.map((s) => ({ ...s, n: list.by_status?.[s.key] || 0 })).filter((s) => s.n > 0);
  if (!list.total || !parts.length) return null;
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100" role="img"
        aria-label={parts.map((p) => `${p.name}: ${p.n}`).join(', ')}>
        {parts.map((p) => (
          <span key={p.key} className={cx('h-full', BAR_BG[p.tone] || 'bg-slate-400')} style={{ width: `${(p.n / list.total) * 100}%` }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-1 gap-y-0">
        {parts.map((p) => (
          <li key={p.key}>
            <Link to={leadsUrl({ list: list.segment, status: p.key })} title={p.what}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-1.5 text-[15px] text-slate-700 hover:bg-navy-50 hover:text-navy">
              <span className={cx('inline-block h-2.5 w-2.5 rounded-full', BAR_BG[p.tone] || 'bg-slate-400')} aria-hidden="true" />
              {p.name} <span className="tabular font-semibold text-slate-900">{fmtNum(p.n)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PastMessages({ list }) {
  const touches = [...(list.touches || [])].sort((a, b) => String(b.last_at || '').localeCompare(String(a.last_at || '')));
  if (!touches.length) {
    return <p className="text-[15px] text-slate-500">No messages recorded in the app for this list yet.</p>;
  }
  const row = (t) => {
    const Icon = CHANNEL_ICON[t.channel] || Mail;
    const same = t.first_at && t.last_at && fmtDate(t.first_at) === fmtDate(t.last_at);
    return (
      <li key={`${t.touch_key}-${t.channel}`} className="flex items-start gap-2.5 py-1.5">
        <Icon size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
        <span className="min-w-0 text-[15px] text-slate-700">
          <span className="font-medium text-slate-900">{listTouchName(list.segment, t.touch_key)}</span>
          {' · '}{channelName(t.channel)}{' · '}{plural(t.n, 'person', 'people')}
          <span className="block text-sm text-slate-500">
            {same ? fmtDate(t.last_at) : `${fmtDate(t.first_at, { year: false })} – ${fmtDate(t.last_at)}`}
          </span>
        </span>
      </li>
    );
  };
  return (
    <div>
      <ul>{touches.slice(0, 3).map(row)}</ul>
      {touches.length > 3 && (
        <More summary={`Show ${plural(touches.length - 3, 'older message')}`}>
          <ul>{touches.slice(3).map(row)}</ul>
        </More>
      )}
    </div>
  );
}

function ListCard({ list, hold, holdSince, inSequence, onShowCampaign }) {
  const seg = list.segment;
  return (
    <Card id={`list-${seg}`} className="scroll-mt-24" title={segmentName(seg)} what={segmentWhat(seg) || undefined}
      footer={(
        <Button to={leadsUrl({ list: seg })} variant="secondary" size="sm" iconRight={ChevronRight}>
          See the {plural(list.total, 'person', 'people')}
        </Button>
      )}>
      <div className="space-y-4">
        {hold === null ? (
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-[15px] text-slate-600 ring-1 ring-inset ring-slate-200">
            Whether a campaign is approved for this list is not available yet.
          </div>
        ) : hold ? (
          <div className="rounded-xl bg-amber-50 px-3 py-2.5 text-[15px] text-amber-900 ring-1 ring-inset ring-amber-200">
            <Pill tone="amber" className="mb-1.5">On hold</Pill>
            <div>
              <span className="font-semibold">No campaign approved yet: on hold</span>
              {holdSince ? ` since ${fmtDate(holdSince)}` : ''}. Nothing goes to this list until you approve a campaign for it under Campaigns → Waiting for your OK.
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-[15px] text-slate-700 ring-1 ring-inset ring-slate-200">
            <Pill tone="slate" className="mb-1.5">No campaign running</Pill>
            <div>Nothing is being sent to this list now.</div>
          </div>
        )}

        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <div>
            <div className="tabular text-[30px] font-bold leading-none text-navy">{fmtNum(list.total)}</div>
            <div className="mt-1 text-[15px] font-semibold text-slate-800">{list.total === 1 ? 'person' : 'people'} on the list</div>
          </div>
          <div className="text-[15px] text-slate-600">
            <div className="flex items-center gap-1.5"><Mail size={16} aria-hidden="true" className="text-slate-400" /> {fmtNum(list.with_email)} with an email</div>
            <div className="flex items-center gap-1.5"><Phone size={16} aria-hidden="true" className="text-slate-400" /> {fmtNum(list.with_phone)} with a phone number</div>
          </div>
        </div>

        <StatusBreakdown list={list} />

        {inSequence > 0 && (
          <p className="flex items-start gap-2 text-[15px] text-slate-700">
            <Users size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
            <span>
              {plural(inSequence, 'person is', 'people are')} part-way through their Gmail emails
              {hold ? ', paused while the list is on hold' : ''}.
            </span>
          </p>
        )}

        <div>
          <h4 className="flex items-center gap-2 text-[15px] font-semibold text-slate-900">
            <History size={17} aria-hidden="true" className="shrink-0 text-slate-400" /> Messages sent before
          </h4>
          {list.last_touch_at && <p className="text-sm text-slate-500">Last one {fmtRel(list.last_touch_at)}</p>}
          <div className="mt-1"><PastMessages list={list} /></div>
          {onShowCampaign && (
            <Button variant="link" size="sm" icon={BookOpenText} onClick={onShowCampaign} className="-ml-1 mt-1">
              Read its old campaign, step by step
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function ListsPart({ items, listsApi, onShowCampaign }) {
  const { data, loading, error, reload } = listsApi;
  const gmItem = items.gmail;
  const gm = snapData(gmItem);
  const sw = snapData(items.switches);

  if (loading) return <Loading label="Loading the lists…" rows={6} />;
  if (error) return <ErrorBox error={error} onRetry={reload} title="Could not load the lists" />;

  const lists = (data?.lists || [])
    .filter((l) => l.segment !== STALL && l.segment !== ENQUIRIES)
    .sort((a, b) => segmentSort(a.segment, b.segment));
  if (!lists.length) {
    return <Empty title="No other lists yet">When a new list of companies is added to the app, it shows here.</Empty>;
  }

  const holdSet = new Set((gm?.hold_lists || []).map((h) => h.list));
  const holdSince = new Map((sw?.switches || []).filter((s) => s.state === 'hold' && s.list).map((s) => [s.list, s.since]));
  const activeBy = gm?.totals?.active_by_list || {};
  const people = lists.reduce((n, l) => n + (l.total || 0), 0);
  const onHold = lists.filter((l) => holdSet.has(l.segment)).length;
  const running = lists.filter((l) => !holdSet.has(l.segment) && (activeBy[l.segment] || 0) > 0).length;

  return (
    <div className="space-y-6">
      <StatGrid cols={3}>
        <Stat value={lists.length} label="Lists" meaning="besides stall ★ and Enquiries" />
        <Stat value={people} label="People on them" meaning="companies and contacts, all lists together" tone="slate" />
        <Stat value={gm ? onHold : null} label="On hold" meaning="waiting for you to approve a campaign" tone={onHold ? 'amber' : 'slate'} />
      </StatGrid>

      {gm && running === 0 && (
        <Callout tone="info" title="No campaign is running for any of these lists">
          Lists marked On hold wait until you approve a new campaign for each. Approve it under Campaigns → Waiting for your OK. Nothing is sent to them until then.
          Enquiries are on the <Link to="/leads" className="font-semibold underline">Leads page</Link>.
        </Callout>
      )}
      {!gm && (
        <Callout tone="warn" title="Which lists are on hold is not available yet">
          The hold list comes from your Mac with the Gmail outreach numbers. The people and messages below come straight from the app.
        </Callout>
      )}
      <Freshness at={gmItem?.updated_at} label="On-hold states updated" />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {lists.map((l) => (
          <ListCard key={l.segment} list={l} hold={gm ? holdSet.has(l.segment) : null} holdSince={holdSince.get(l.segment)}
            inSequence={activeBy[l.segment] || 0}
            onShowCampaign={OLD_CAMPAIGN_LISTS.includes(l.segment) ? () => onShowCampaign(l.segment) : undefined} />
        ))}
      </div>
      <p className="text-sm text-slate-500">
        People, statuses and past messages come straight from the app. Past messages are only the ones the app has a
        record of (old campaigns and Gmail emails).
      </p>
    </div>
  );
}

export default function OtherLists({ items, listsApi }) {
  const gm = snapData(items.gmail);
  const sw = snapData(items.switches);
  const msgs = useSnapshotKey('gmail_messages');
  const msgData = msgs.data && !msgs.data.error ? msgs.data : null;
  const [openOld, setOpenOld] = useState(() => new Set());
  const toggleOld = useCallback((code) => setOpenOld((prev) => {
    const next = new Set(prev);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  }), []);
  const showOld = useCallback((code) => {
    setOpenOld((prev) => new Set(prev).add(code));
    scrollToId(`old-${code}`);
  }, []);

  return (
    <div className="space-y-10">
      <JumpLinks links={[
        { id: 'other-lists', label: 'The lists' },
        { id: 'old-campaigns', label: 'Older campaigns (paused)' },
      ]} />

      <Section id="other-lists" title="The other lists" what="Every list besides stall ★ and Enquiries: who is on it, where they stand, and what the app recorded.">
        <ListsPart items={items} listsApi={listsApi} onShowCampaign={showOld} />
      </Section>

      <Section id="old-campaigns" title="Older campaigns (paused)"
        what="Every campaign written before the stall ★ campaign: its texts step by step, and how many went out. No agent sends any of them now. Tap one to open it."
        info="These are the list-wide texts. Each person's email had their company's name where it says company name. Nothing here sends a message.">
        <OldCampaigns codes={OLD_CAMPAIGN_LISTS} msgs={msgData} msgsReady={!!msgData} msgsLoading={msgs.loading}
          msgsError={!msgs.loading && !msgData ? (msgs.error || msgs.data?.error || true) : null}
          lists={listsApi.data?.lists} listsReady={!!listsApi.data}
          switches={sw?.switches} holdFallback={(gm?.hold_lists || []).map((h) => h.list)}
          openSet={openOld} toggle={toggleOld} />
        <Freshness at={msgs.updated_at} label="Gmail send record updated" className="mt-3" />
      </Section>
    </div>
  );
}
