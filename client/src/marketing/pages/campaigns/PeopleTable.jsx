// Everyone on the stall ★ list in the app, with a tick for every message really sent
// (prospect_touches) and where each person stands (campaign_sequence). Read-only.
// Filters live in the address: ?tier=A&touch=t3&show=sent&q=rajkot
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Mail, MessageCircle, Phone, RotateCcw } from 'lucide-react';
import {
  Button, Callout, DataTable, Empty, ErrorBox, Loading, SearchBox, StatusPill, cx, fmtDate, fmtNum, fmtRel, plural, useQueryParam,
} from '../../ui';
import { STATUS_KEYS } from '../../labels';
import { FilterChips, TierPill, useSetParams } from './bits';
import { STALL_TOUCH_SHORT, TIER_ORDER, leadsUrl, touchTitle } from './util';

// Replied / Not interested / Left out: the sync moves stopped and held people to these statuses.
const STOP_STATUSES = ['skip', 'not_interested', 'replied'];
const STOP_LINE = /\b(held|stopped):/i;

const hasAny = (o) => !!o && Object.keys(o).length > 0;
export const isHeld = (p) => STOP_STATUSES.includes(p.status) || p.tier === 'X'
  || Object.values(p.plan || {}).some((x) => STOP_LINE.test(x?.status || ''));
const inTouch = (p, k) => !!p.plan?.[k] || hasAny(p.ticks?.[k]);
const sentFor = (p, k) => (k ? hasAny(p.ticks?.[k]) : hasAny(p.ticks));
const waitingFor = (p, k) => {
  if (isHeld(p)) return false;
  if (k) return !!p.plan?.[k] && !hasAny(p.ticks?.[k]);
  return hasAny(p.plan) && !hasAny(p.ticks);
};

const SHOWS = [
  { id: 'all', label: 'Everyone', test: () => true },
  { id: 'sent', label: 'Got a message', test: (p, k) => sentFor(p, k) },
  { id: 'notyet', label: 'Nothing sent yet', test: (p, k) => waitingFor(p, k) },
  { id: 'held', label: 'Stopped or held', test: (p) => isHeld(p) },
];

function standing(p, order) {
  for (const k of order) {
    const pl = p.plan?.[k];
    if (!pl) continue;
    const t = p.ticks?.[k] || {};
    if ((pl.email && !t.email) || (pl.wa && !t.whatsapp)) return { touch: k, text: pl.status || 'Planned' };
  }
  return { touch: null, text: hasAny(p.plan) ? 'Every planned message so far has gone' : 'No messages planned for them' };
}

const CHANNELS = [
  ['email', 'email', Mail, 'Email'],
  ['whatsapp', 'wa', MessageCircle, 'WhatsApp'],
  ['call', null, Phone, 'Call'],
];

function TickCell({ plan, ticks }) {
  const shown = CHANNELS.filter(([tk, pk]) => (pk && plan?.[pk]) || ticks?.[tk]);
  if (!shown.length) return <span className="text-slate-300" title="Not in their plan">—<span className="sr-only">Not in their plan</span></span>;
  return (
    <span className="inline-flex gap-1.5">
      {shown.map(([tk, , Icon, name]) => {
        const at = ticks?.[tk];
        const label = at ? `${name} sent ${fmtDate(at, { time: true, year: false })}` : `${name} planned, not sent yet`;
        return (
          <span key={tk} role="img" aria-label={label} title={label}
            className={cx('relative inline-flex h-8 w-8 items-center justify-center rounded-full',
              at ? 'bg-emerald-600 text-white' : 'bg-white text-slate-400 ring-1 ring-inset ring-slate-300')}>
            <Icon size={16} aria-hidden="true" />
            {at && (
              <Check size={12} strokeWidth={3} aria-hidden="true"
                className="absolute -bottom-0.5 -right-0.5 rounded-full bg-white text-emerald-700 ring-1 ring-emerald-600" />
            )}
          </span>
        );
      })}
    </span>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600" aria-label="What the marks mean">
      <li className="inline-flex items-center gap-2">
        <span className="relative inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-white">
          <Mail size={14} aria-hidden="true" />
        </span>
        Sent (the app has a tick)
      </li>
      <li className="inline-flex items-center gap-2">
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white text-slate-400 ring-1 ring-inset ring-slate-300">
          <Mail size={14} aria-hidden="true" />
        </span>
        In their plan, not sent yet
      </li>
      <li className="inline-flex items-center gap-2"><span className="w-7 text-center text-slate-300">—</span> Not in their plan</li>
      <li className="inline-flex items-center gap-3 text-slate-500">
        <span className="inline-flex items-center gap-1"><Mail size={15} aria-hidden="true" /> email</span>
        <span className="inline-flex items-center gap-1"><MessageCircle size={15} aria-hidden="true" /> WhatsApp</span>
      </li>
    </ul>
  );
}

/**
 * data: GET /marketing/campaigns/people → { people, total, ticks_total, last_tick_at, touch_keys }
 * touchOrder: the campaign's touches in order (from the snapshot), so t6 and t7 show before they exist.
 * snapshotSent: messages the Mac counts as sent, to explain when the app's ticks are behind.
 */
export default function PeopleTable({ data, loading, error, reload, touchOrder, snapshotSent }) {
  const navigate = useNavigate();
  const [q, setQ] = useQueryParam('q', '');
  const [tier, setTier] = useQueryParam('tier', '');
  const [touch, setTouch] = useQueryParam('touch', '');
  const [show, setShow] = useQueryParam('show', 'all');
  const setParams = useSetParams({ show: 'all' });

  const people = useMemo(() => data?.people || [], [data]);
  const order = useMemo(() => {
    const keys = [...(touchOrder || [])];
    for (const k of data?.touch_keys || []) if (!keys.includes(k)) keys.push(k);
    return keys;
  }, [touchOrder, data]);

  const showDef = SHOWS.find((s) => s.id === show) || SHOWS[0];
  const touchKey = order.includes(touch) ? touch : '';
  const tierKey = TIER_ORDER.includes(tier) || people.some((p) => p.tier === tier) ? tier : '';

  const { rows, counts } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const base = needle
      ? people.filter((p) => [p.company, p.person, p.city, p.state].some((v) => String(v || '').toLowerCase().includes(needle)))
      : people;
    const byTier = (p) => !tierKey || p.tier === tierKey;
    const byTouch = (p) => !touchKey || inTouch(p, touchKey);
    const byShow = (p) => showDef.test(p, touchKey);
    const tierCounts = {};
    const touchCounts = {};
    const showCounts = {};
    for (const p of base) {
      if (byTouch(p) && byShow(p)) {
        tierCounts[''] = (tierCounts[''] || 0) + 1;
        if (p.tier) tierCounts[p.tier] = (tierCounts[p.tier] || 0) + 1;
      }
      if (byTier(p) && byShow(p)) {
        touchCounts[''] = (touchCounts[''] || 0) + 1;
        for (const k of order) if (inTouch(p, k) && showDef.test(p, k)) touchCounts[k] = (touchCounts[k] || 0) + 1;
      }
      if (byTier(p) && byTouch(p)) for (const s of SHOWS) if (s.test(p, touchKey)) showCounts[s.id] = (showCounts[s.id] || 0) + 1;
    }
    return {
      rows: base.filter((p) => byTier(p) && byTouch(p) && byShow(p)),
      counts: { tier: tierCounts, touch: touchCounts, show: showCounts },
    };
  }, [people, q, tierKey, touchKey, showDef, order]);

  const filtered = !!(q || tierKey || touchKey || show !== 'all');
  const clear = () => setParams({ q: '', tier: '', touch: '', show: '' });

  // Touch columns only for touches someone already has (touches 6 and 7 appear once the agent writes them).
  const tableKeys = useMemo(() => order.filter((k) => people.some((p) => inTouch(p, k))), [order, people]);
  const hiddenKeys = order.filter((k) => !tableKeys.includes(k));

  const columns = useMemo(() => [
    {
      key: 'company', label: 'Company and person', minWidth: '14rem', sortValue: (p) => p.company,
      render: (p) => (
        <div className="min-w-0">
          <div className="font-semibold text-slate-900">{p.company || 'No company written'}</div>
          {(p.person || p.city) && (
            <div className="text-sm text-slate-500">{[p.person, p.city].filter(Boolean).join(' · ')}</div>
          )}
        </div>
      ),
    },
    { key: 'tier', label: 'Tier', nowrap: true, sortValue: (p) => p.tier, render: (p) => <TierPill tier={p.tier} /> },
    {
      key: 'standing', label: 'Where it stands', minWidth: '17rem',
      sortValue: (p) => standing(p, order).text,
      render: (p) => {
        const s = standing(p, order);
        return (
          <div className="text-[15px] text-slate-700">
            {s.touch && <span className="font-semibold text-slate-900">{touchTitle(s.touch)}: </span>}
            {s.text}
          </div>
        );
      },
    },
    ...tableKeys.map((k) => ({
      key: `touch_${k}`,
      label: <span title={STALL_TOUCH_SHORT[k] || ''}>{touchTitle(k).replace('Touch ', 'T')}</span>,
      align: 'center', nowrap: true, defaultDir: 'desc',
      sortValue: (p) => (inTouch(p, k) ? Object.keys(p.ticks?.[k] || {}).length + 0.5 : null),
      render: (p) => <TickCell plan={p.plan?.[k]} ticks={p.ticks?.[k]} />,
    })),
    {
      key: 'status', label: 'Status in the app', nowrap: true,
      sortValue: (p) => STATUS_KEYS.indexOf(p.status), render: (p) => <StatusPill status={p.status} />,
    },
  ], [order, tableKeys]);

  if (loading) return <Loading label="Loading the people on this list…" rows={6} />;
  if (error) return <ErrorBox error={error} onRetry={reload} title="Could not load the people on the stall ★ list" />;
  if (!people.length) {
    return (
      <Empty title="Nobody is on the stall ★ list in the app yet">
        The agents copy the list into the app after each run. People appear here once they are copied.
      </Empty>
    );
  }

  const behind = Number.isFinite(snapshotSent) && snapshotSent > (data?.ticks_total || 0);

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <SearchBox value={q} onChange={setQ} placeholder="Search company, person or city" label="Search the stall ★ list" className="max-w-xl" />
        <FilterChips label="Tier" value={tierKey} onChange={setTier} options={[
          { id: '', label: 'All', count: counts.tier[''] || 0 },
          ...TIER_ORDER.filter((t) => people.some((p) => p.tier === t)).map((t) => ({ id: t, label: t, count: counts.tier[t] || 0 })),
        ]} />
        <FilterChips label="Touch" value={touchKey} onChange={setTouch} options={[
          { id: '', label: 'All', count: counts.touch[''] || 0 },
          ...order.map((k) => ({ id: k, label: touchTitle(k), count: counts.touch[k] || 0 })),
        ]} />
        <FilterChips label="Show" value={showDef.id} onChange={setShow}
          options={SHOWS.map((s) => ({ id: s.id, label: s.label, count: counts.show[s.id] || 0 }))} />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <p className="text-[15px] text-slate-600" aria-live="polite">
            Showing <span className="font-semibold text-slate-900">{fmtNum(rows.length)}</span> of {plural(people.length, 'person', 'people')}
            {touchKey ? ` · ${touchTitle(touchKey).toLowerCase()} (${STALL_TOUCH_SHORT[touchKey] || ''})` : ''}
          </p>
          {filtered && <Button variant="ghost" size="sm" icon={RotateCcw} onClick={clear}>Clear filters</Button>}
        </div>
      </div>

      <Legend />
      {hiddenKeys.length > 0 && (
        <p className="-mt-2 text-sm text-slate-500">
          {hiddenKeys.map(touchTitle).join(' and ')} {hiddenKeys.length === 1 ? 'gets its column' : 'get their columns'} once the agent writes {hiddenKeys.length === 1 ? 'it' : 'them'}.
          On a phone, slide the table sideways to see every touch.
        </p>
      )}

      <DataTable caption="People on the stall ★ list" columns={columns} rows={rows} rowKey="id"
        onRowClick={(p) => navigate(leadsUrl({ id: p.id }))}
        initialSort={{ key: 'tier', dir: 'asc' }} pageSize={50}
        empty={touchKey === 't6' || touchKey === 't7'
          ? 'Nobody yet: the agent adds touches 6 and 7 to each person when it writes those emails.'
          : 'Nobody matches these filters. Try "Clear filters".'} />

      <div className="space-y-2 text-sm text-slate-500">
        <p>
          Tap a row to open the lead. Ticks are copied into the app by the agents at the end of each Gmail outreach run
          (weekdays) and each WhatsApp sitting.
          {data?.last_tick_at ? ` Newest tick: ${fmtDate(data.last_tick_at, { time: true })} (${fmtRel(data.last_tick_at)}).` : ' No ticks yet.'}
        </p>
      </div>
      {behind && (
        <Callout tone="info" title="The app's ticks are behind your Mac">
          Your Mac counts {plural(snapshotSent, 'message')} sent in this campaign; the app has ticks for {fmtNum(data?.ticks_total || 0)} so far.
          The rest are ticked when the agents next copy the list into the app. The timeline above uses your Mac's figures.
        </Callout>
      )}
    </div>
  );
}
