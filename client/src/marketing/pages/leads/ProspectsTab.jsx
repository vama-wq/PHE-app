// Leads → All leads: every company on every list, with search, list / status / priority
// filters, a "pipeline" strip of counts per status (tap one to filter) and a compact table.
// Tapping a row opens the lead in the side panel.
import { useEffect, useMemo, useRef } from 'react';
import { Mail, MessageCircle, Phone, RotateCcw } from 'lucide-react';
import {
  Button, Callout, DataTable, ErrorBox, InfoTip, Loading, Pill, Section, SearchBox, StatusPill, cx, fmtDate, fmtNum, fmtRel, plural,
} from '../../ui';
import {
  PRIORITIES, STATUSES, TOUCH_EXPLAINED, channelName, priorityName, segmentName, segmentShort, segmentSort, segmentWhat, statusName,
} from '../../labels';
import { SelectField } from './bits';
import { placeOf, touchShort } from './words';

const STALL_STAR = 'khadya-khurak-stall-star';
const PRIO_RANK = { H: 0, M: 1, L: 2 };
const CHANNEL_ICON = { email: Mail, whatsapp: MessageCircle, call: Phone };
const digits = (s) => String(s || '').replace(/\D/g, '');

function matches(p, q, qDigits) {
  if (!q) return true;
  const hay = [p.company, p.person, p.city, p.state, p.country, p.email, p.product_fit, p.application, p.phone, p.office_phone]
    .map((v) => String(v || '').toLowerCase());
  if (hay.some((v) => v.includes(q))) return true;
  return qDigits.length >= 4 && (digits(p.phone).includes(qDigits) || digits(p.office_phone).includes(qDigits));
}

export default function ProspectsTab({ prospects, loading, error, reload, values, set, openLead }) {
  const { list, status, prio, q } = values;
  const all = prospects || [];

  const listCounts = useMemo(() => {
    const m = new Map();
    for (const p of all) m.set(p.segment, (m.get(p.segment) || 0) + 1);
    return m;
  }, [all]);
  const inList = useMemo(() => (list ? all.filter((p) => p.segment === list) : all), [all, list]);
  const statusCounts = useMemo(() => {
    const m = {};
    for (const p of inList) m[p.status] = (m[p.status] || 0) + 1;
    return m;
  }, [inList]);
  const term = q.trim().toLowerCase();
  const rows = useMemo(() => {
    const qd = digits(term);
    return inList.filter((p) => (!status || p.status === status) && (!prio || p.priority === prio) && matches(p, term, qd));
  }, [inList, status, prio, term]);

  if (error && !prospects) return <ErrorBox error={error} onRetry={reload} title="Could not load the leads" />;
  if (loading && !prospects) return <Loading label="Loading every lead…" rows={6} />;

  const segments = [...listCounts.keys()];
  if (list && !listCounts.has(list)) segments.push(list);
  segments.sort(segmentSort);
  const listOptions = [
    { value: '', label: `All lists (${fmtNum(all.length)})` },
    ...segments.map((s) => ({ value: s, label: `${segmentName(s)} (${fmtNum(listCounts.get(s) || 0)})` })),
  ];
  const statusOptions = [
    { value: '', label: 'Any status' },
    ...STATUSES.map((s) => ({ value: s.key, label: `${s.name} (${fmtNum(statusCounts[s.key] || 0)})` })),
  ];
  const prioOptions = [
    { value: '', label: 'Any priority' },
    ...Object.entries(PRIORITIES).map(([k, v]) => ({ value: k, label: v.name })),
  ];
  const filtered = !!(status || prio || term);
  const listWords = list ? segmentName(list) : 'all lists';

  const columns = [
    {
      key: 'company', label: 'Company', minWidth: '13rem', sortValue: (p) => p.company,
      render: (p) => (
        <div className="min-w-0">
          <div className="font-semibold text-slate-900">{p.company}</div>
          {p.person && <div className="mt-0.5 text-sm text-slate-500">{p.person}</div>}
        </div>
      ),
    },
    { key: 'segment', label: 'List', sortValue: (p) => segmentShort(p.segment), render: (p) => <Pill tone="slate" title={segmentWhat(p.segment)}>{segmentShort(p.segment)}</Pill> },
    { key: 'place', label: 'City', sortValue: (p) => placeOf(p) || null, render: (p) => placeOf(p) || <span className="text-slate-400">Not recorded</span> },
    { key: 'status', label: 'Status', sortValue: (p) => STATUSES.findIndex((s) => s.key === p.status), nowrap: true, render: (p) => <StatusPill status={p.status} /> },
    {
      key: 'last_touch_at', label: 'Last touch', defaultDir: 'desc', nowrap: true,
      sortValue: (p) => (p.last_touch_at ? new Date(p.last_touch_at).getTime() : null),
      render: (p) => {
        if (!p.last_touch_at) return <span className="text-slate-400">None yet</span>;
        const Icon = CHANNEL_ICON[p.last_touch_channel] || Mail;
        return (
          <div title={`${touchShort(p.last_touch_key)} · ${fmtDate(p.last_touch_at, { time: true })}`}>
            <div className="inline-flex items-center gap-1.5 text-slate-800">
              <Icon size={15} aria-hidden="true" className="text-slate-400" />
              {fmtDate(p.last_touch_at, { year: false })}
            </div>
            <div className="text-sm text-slate-500">{channelName(p.last_touch_channel)} · {fmtRel(p.last_touch_at)}</div>
          </div>
        );
      },
    },
    {
      key: 'priority', label: 'Priority', nowrap: true, sortValue: (p) => PRIO_RANK[p.priority] ?? 1,
      render: (p) => <Pill tone={PRIORITIES[p.priority]?.tone || 'slate'}>{priorityName(p.priority)}</Pill>,
    },
  ];

  return (
    <Section title={`${plural(inList.length, 'lead', 'leads')} on ${listWords}`}
      what="Every company on your lists. Pick a list, tap a status to see who is at that stage, or search. Tap a row to open the lead."
      info={`${TOUCH_EXPLAINED} "Last touch" is the newest one that went to them, and when.`}>
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:gap-4 sm:p-5 xl:grid-cols-4">
          <div className="col-span-2 xl:col-span-1">
            <div className="mb-1.5 text-sm font-medium text-slate-600">Search</div>
            <SearchBox value={q} onChange={(v) => set({ q: v })} label="Search the leads"
              placeholder="Company, person, city, email, phone or product" />
          </div>
          <SelectField label="List" value={list} onChange={(v) => set({ list: v, status: '' })} options={listOptions}
            className="col-span-2 xl:col-span-1" />
          <SelectField label="Status" value={status} onChange={(v) => set({ status: v })} options={statusOptions} />
          <SelectField label="Priority" value={prio} onChange={(v) => set({ prio: v })} options={prioOptions} />
          {list && segmentWhat(list) && (
            <p className="col-span-2 text-[15px] text-slate-600 xl:col-span-4">
              <span className="font-semibold text-slate-700">{segmentName(list)}: </span>{segmentWhat(list)}
            </p>
          )}
        </div>

        {list === STALL_STAR && (
          <Callout tone="info" title="The agents send this campaign">
            Every stall ★ email and WhatsApp is written and sent by the agents, and they record each one here. Open a lead to read
            exactly what they get. Nothing needs marking by hand. The day-by-day progress is on the Campaigns page.
          </Callout>
        )}

        <Pipeline counts={statusCounts} total={inList.length} value={status} onChange={(v) => set({ status: v })} listWords={listWords} />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[15px] text-slate-700" aria-live="polite">
            Showing <span className="tabular font-semibold">{fmtNum(rows.length)}</span> of {fmtNum(inList.length)}
            {status && <> · status <strong>{statusName(status)}</strong></>}
            {prio && <> · <strong>{priorityName(prio)}</strong> priority</>}
            {term && <> · matching “{q.trim()}”</>}
            <span className="block text-sm text-slate-500 sm:inline sm:pl-2">Tap a row to see the lead, its history and to change its status.</span>
          </p>
          {(filtered || list) && (
            <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => set({ list: '', status: '', prio: '', q: '' })}>
              Clear filters
            </Button>
          )}
        </div>

        <DataTable columns={columns} rows={rows} rowKey="id" onRowClick={(p) => openLead(p.id)} caption={`Leads on ${listWords}`}
          empty={filtered ? 'No leads match these filters. Try another status or clear the search.' : 'No leads on this list yet.'} />
      </div>
    </Section>
  );
}

// Counts per status for the chosen list. Tap a count to show only those leads; tap it again for all.
function Pipeline({ counts, total, value, onChange, listWords }) {
  const items = [{ key: '', name: 'All', tone: 'navy', what: `Every lead on ${listWords}.` }, ...STATUSES];
  // On a phone the strip scrolls sideways: keep the chosen count in view (sideways only, never the page).
  const strip = useRef(null);
  useEffect(() => {
    const box = strip.current;
    const btn = box?.querySelector('[aria-pressed="true"]');
    if (!box || !btn || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = Math.max(0, btn.offsetLeft - (box.clientWidth - btn.offsetWidth) / 2);
  }, [value]);
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1 text-sm font-medium text-slate-600">
        Where they stand
        <InfoTip title="Where they stand">
          How many leads on {listWords} are at each status, in the order a lead usually moves. Tap a number to see only those leads.
          “Not interested” and “Left out” get no campaign messages.
        </InfoTip>
      </div>
      <div ref={strip} className="relative -mx-4 overflow-x-auto px-4 pb-1 scrollbar-thin sm:mx-0 sm:px-0">
        <ol className="inline-flex min-w-full gap-2 sm:grid sm:min-w-0 sm:grid-cols-5 xl:grid-cols-10">
          {items.map((s) => {
            const n = s.key ? counts[s.key] || 0 : total;
            const on = value === s.key;
            return (
              <li key={s.key || 'all'} className="shrink-0">
                <button type="button" onClick={() => onChange(on && s.key ? '' : s.key)} aria-pressed={on} title={s.what}
                  disabled={!n && !on && !!s.key}
                  className={cx('flex h-full min-h-[64px] w-28 flex-col justify-center rounded-2xl border px-3 py-2 text-left transition sm:w-full',
                    on ? 'border-navy bg-navy text-white shadow-sm' : 'border-slate-200 bg-white hover:border-navy-300 hover:shadow-sm',
                    !n && !on && 'cursor-default opacity-50 hover:border-slate-200 hover:shadow-none')}>
                  <span className={cx('tabular text-[22px] font-bold leading-none', on ? 'text-white' : 'text-navy')}>{fmtNum(n)}</span>
                  <span className={cx('mt-1 text-[13px] font-semibold leading-tight', on ? 'text-navy-100' : 'text-slate-600')}>{s.name}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
