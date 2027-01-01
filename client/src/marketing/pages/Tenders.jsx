// Tenders: every tender in the register (snapshot `tenders`, MARKETING_SNAPSHOTS.md) — buyer,
// items, closing date, value, portal, what was decided and why, and the folder on the Mac.
// Filters live in the address: ?status=<status|open>&q=<words>; ?id=<tender id> opens one.
// A tender still waiting for her answer has "Go for it" / "No bid" buttons (requests/): each opens a
// confirm box, then Claude records the answer in the tender register. Nothing goes to the consultant
// from here; the tender agent still asks first.
import { useMemo } from 'react';
import { CalendarClock, ChevronRight, FolderOpen, Gavel, Info } from 'lucide-react';
import {
  Callout, DataTable, Empty, ErrorBox, Freshness, Loading, Page, Pill, SearchBox, Section, Stat, StatGrid, Tabs,
  cx, fmtDate, fmtNum, plural, useNow, useQueryParam,
} from '../ui';
import useSnapshots from '../useSnapshots';
import { JumpNav, useHashScroll } from './agents/JumpNav';
import TenderDrawer from './tenders/TenderDrawer';
import { RowActions } from '../requests/RequestBits';
import useRequests from '../requests/useRequests';
import { ROW_BUTTONS, targets } from '../requests/actionsUi';
import {
  closeWords, closesWithin, daysToClose, endTimeWords, isOpen, needsDecision, parseTenderTime, shortPath, tenderSearchText,
  tenderStatusName, tenderStatusOrder, tenderStatusShort, tenderStatusTone, tenderStatusWhat, valueWords,
  verdictName, verdictTone, verdictWhat,
} from './tenders/tenderWords';

const PAGE_WHAT = 'Every tender from the tender alerts: when it closes, what was decided and why.';
const SOON_DAYS = 7;
const scrollToId = (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' });

const statTone = (status, count) => {
  if (!count) return 'slate';
  const t = tenderStatusTone(status);
  if (t === 'red') return 'accent';
  if (t === 'green') return 'green';
  if (t === 'gray' || t === 'slate') return 'slate';
  return 'navy';
};

/** Go for it / No bid, for a tender still waiting for her answer. */
function TenderActions({ t, now, className, stopRow }) {
  if (!needsDecision(t, now)) return null;
  return (
    <RowActions buttons={ROW_BUTTONS.tender} target={targets.tender(t)} name={t.buyer || `Tender ${t.id}`}
      context={[`Tender ${t.id}`, closeWords(t, now)].filter(Boolean).join(' · ')} className={className} stopRow={stopRow} />
  );
}

function SoonCard({ t, now, onOpen }) {
  const n = daysToClose(t, now);
  const endTime = endTimeWords(t.end_time);
  const urgent = n !== null && n <= 2;
  return (
    <li className={cx('flex h-full flex-col rounded-2xl border bg-white shadow-sm transition hover:shadow-md',
      urgent ? 'border-accent-200 border-l-4 border-l-accent' : 'border-slate-200 hover:border-navy-300')}>
      <button type="button" onClick={() => onOpen(t.id)}
        className="group flex w-full flex-1 flex-col rounded-2xl p-4 text-left focus-visible:ring-2 focus-visible:ring-navy-400 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={urgent ? 'solidRed' : 'amber'} icon={CalendarClock}>{closeWords(t, now)}</Pill>
          <Pill tone={tenderStatusTone(t.status)} title={tenderStatusWhat(t.status)}>{tenderStatusName(t.status)}</Pill>
        </div>
        <div className="mt-3 text-[17px] font-semibold leading-snug text-slate-900">{t.buyer || 'Buyer not given'}</div>
        <p className="mt-1 line-clamp-2 text-[15px] text-slate-600">{t.items || 'Items not given'}</p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
          <span>
            Closes {fmtDate(t.end_date, { weekday: true, year: false })}{endTime ? `, ${endTime}` : ''}
            {valueWords(t.value) ? ` · ${valueWords(t.value)}` : ''}
          </span>
          <span className="inline-flex items-center gap-0.5 font-medium text-navy-600 group-hover:underline">
            Details <ChevronRight size={16} aria-hidden="true" />
          </span>
        </div>
      </button>
      <TenderActions t={t} now={now} className="border-t border-slate-100 px-4 pb-4 pt-3 sm:px-5" />
    </li>
  );
}

export default function Tenders() {
  const { items, loading, error, reload } = useSnapshots();
  const now = useNow(60000);
  const [status, setStatus] = useQueryParam('status', 'all');
  const [q, setQ] = useQueryParam('q', '');
  const [openId, setOpenId] = useQueryParam('id', '');
  const canAsk = useRequests().ready;

  const snap = items.tenders;
  const data = snap?.data;
  const usable = !!snap && !data?.error && Array.isArray(data?.entries);
  const entries = useMemo(() => (usable ? data.entries : []), [usable, data]);
  useHashScroll(!loading);

  const counts = useMemo(() => {
    const c = {};
    for (const t of entries) c[t.status || 'new'] = (c[t.status || 'new'] || 0) + 1;
    return c;
  }, [entries]);
  const statusKeys = useMemo(() => {
    const keys = Object.keys(counts);
    if (status !== 'all' && status !== 'open' && !keys.includes(status)) keys.push(status);
    return keys.sort((a, b) => tenderStatusOrder(a) - tenderStatusOrder(b));
  }, [counts, status]);

  const open = useMemo(() => entries.filter((t) => isOpen(t, now)), [entries, now]);
  const soon = useMemo(() => entries
    .filter((t) => closesWithin(t, SOON_DAYS, now))
    .sort((a, b) => (a.end_date + (a.end_time || '99')).localeCompare(b.end_date + (b.end_time || '99'))), [entries, now]);
  const newestAlert = useMemo(() => entries
    .map((t) => parseTenderTime(t.alert_at))
    .filter(Boolean)
    .sort((a, b) => b - a)[0] || null, [entries]);

  const filtered = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((t) => {
      if (status === 'open' && !isOpen(t, now)) return false;
      if (status !== 'all' && status !== 'open' && (t.status || 'new') !== status) return false;
      if (!words.length) return true;
      const text = tenderSearchText(t);
      return words.every((w) => text.includes(w));
    });
  }, [entries, status, q, now]);

  const openTender = entries.find((t) => String(t.id) === openId) || null;
  const pickStatus = (key) => { setStatus(key); setTimeout(() => scrollToId('all-tenders'), 0); };

  const columns = useMemo(() => [
    {
      key: 'buyer', label: 'Buyer', minWidth: '13rem', sortable: true,
      render: (t) => (
        <div>
          <div className="font-semibold text-slate-900">{t.buyer || 'Not given'}</div>
          {t.location && <div className="mt-0.5 text-sm text-slate-500">{t.location}</div>}
        </div>
      ),
    },
    {
      key: 'end_date', label: 'Closes', nowrap: true, sortable: true, defaultDir: 'desc',
      sortValue: (t) => (t.end_date ? `${t.end_date} ${t.end_time || '99:99'}` : null),
      render: (t) => {
        const n = daysToClose(t, now);
        return t.end_date ? (
          <div>
            <div className="font-medium text-slate-900">{fmtDate(t.end_date)}{endTimeWords(t.end_time) ? `, ${endTimeWords(t.end_time)}` : ''}</div>
            <div className={cx('text-sm', n !== null && n >= 0 && n <= 2 ? 'font-semibold text-accent-700' : n !== null && n >= 0 ? 'text-amber-700' : 'text-slate-500')}>
              {closeWords(t, now)}
            </div>
          </div>
        ) : <span className="text-slate-500">Not given</span>;
      },
    },
    {
      key: 'status', label: 'Where it stands', nowrap: true, sortValue: (t) => tenderStatusOrder(t.status),
      render: (t) => <Pill tone={tenderStatusTone(t.status)} title={tenderStatusWhat(t.status)}>{tenderStatusName(t.status)}</Pill>,
    },
    canAsk && {
      key: 'answer', label: 'Your answer', minWidth: '12rem',
      render: (t) => (needsDecision(t, now)
        ? <TenderActions t={t} now={now} stopRow />
        : <span className="text-slate-400">—</span>),
    },
    {
      key: 'items', label: 'What they want', minWidth: '18rem',
      render: (t) => <p className="line-clamp-3 text-slate-700" title={t.items || undefined}>{t.items || '—'}</p>,
    },
    {
      key: 'value', label: 'Value', minWidth: '8rem',
      render: (t) => (valueWords(t.value) || <span className="text-slate-400" title="Not given in the alert">—</span>),
    },
    {
      key: 'portal', label: 'Portal', nowrap: true, sortable: true,
      render: (t) => t.portal || <span className="text-slate-400" title="Not given in the alert">—</span>,
    },
    {
      key: 'verdict', label: 'First check', nowrap: true, sortValue: (t) => verdictName(t.verdict),
      render: (t) => (t.verdict
        ? <Pill tone={verdictTone(t.verdict)} title={verdictWhat(t.verdict)}>{verdictName(t.verdict)}</Pill>
        : <span className="text-slate-400">—</span>),
    },
    {
      key: 'reason', label: 'Why', minWidth: '18rem',
      render: (t) => <p className="line-clamp-3 text-slate-600" title={t.reason || undefined}>{t.reason || '—'}</p>,
    },
    {
      key: 'folder', label: 'Folder on your Mac', minWidth: '13rem',
      render: (t) => (t.folder ? (
        <span className="inline-flex items-start gap-1.5 break-all text-sm text-slate-700" title={t.folder}>
          <FolderOpen size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
          {shortPath(t.folder)}
        </span>
      ) : <span className="text-sm text-slate-400">No folder yet</span>),
    },
  ].filter(Boolean), [now, canAsk]);

  if (loading) {
    return (
      <Page title="Tenders" what={PAGE_WHAT}>
        <Loading label="Loading tenders…" rows={6} />
      </Page>
    );
  }

  return (
    <Page title="Tenders" what={PAGE_WHAT}>
      <Callout tone="info" icon={Info} title="How tenders reach you">
        Tenders are found by Janvi&apos;s alerts, and the tender agent researches them when you press Run now.
        WhatsApp forwarding happens in a chat when you type &lsquo;tenders&rsquo;.
        {newestAlert && (
          <span className="mt-1 block">
            The newest alert in the register came on {fmtDate(newestAlert)}. To check for new ones, type &lsquo;tenders&rsquo; in a Claude chat.
          </span>
        )}
      </Callout>

      {error && !snap && <ErrorBox error={error} onRetry={reload} title="Could not load the tenders" />}

      {!error && !usable && (
        <Empty icon={Gavel} title="Tenders not available yet">
          The tender list comes from your Mac. A small job there sends it every 30 minutes while the Mac is awake.
          {data?.error ? ' The last attempt could not read it.' : ''}
        </Empty>
      )}

      {usable && (
        <>
          <Section title={`${plural(entries.length, 'tender')} in the register`}
            what="How many tenders are at each stage. Tap a number to see those tenders."
            info="'Where it stands' is what actually happened to a tender. 'First check' is the automatic first look when the alert came in; it is not the decision.">
            <StatGrid cols={4}>
              <Stat value={soon.length} label={`Closing in the next ${SOON_DAYS} days`}
                meaning={soon.length ? 'soonest first, below' : 'nothing closes this week'}
                tone={soon.length ? 'accent' : 'slate'} onClick={() => scrollToId('closing-soon')} cta="See them" />
              <Stat value={open.length} label="Still open" meaning="being worked on, closing date not passed"
                tone={open.length ? 'navy' : 'slate'} onClick={() => pickStatus('open')} cta="Show these" />
              {statusKeys.filter((k) => counts[k]).map((k) => (
                <Stat key={k} value={counts[k]} label={tenderStatusName(k)} meaning={tenderStatusShort(k) || undefined}
                  tone={statTone(k, counts[k])} onClick={() => pickStatus(k)} cta="Show these" />
              ))}
            </StatGrid>
            <Freshness at={snap.updated_at} className="mt-3" />
          </Section>

          <JumpNav links={[
            { id: 'closing-soon', label: 'Closing soon', count: soon.length },
            { id: 'all-tenders', label: 'All tenders', count: entries.length },
          ]} />

          <Section id="closing-soon" title={soon.length ? `${plural(soon.length, 'tender')} closing in the next ${SOON_DAYS} days` : `Nothing closes in the next ${SOON_DAYS} days`}
            what="Tenders whose closing date is today or within a week, soonest first. Tap one for the details.">
            {soon.length ? (
              <ul className="grid gap-4 md:grid-cols-2">
                {soon.map((t) => <SoonCard key={t.id} t={t} now={now} onOpen={setOpenId} />)}
              </ul>
            ) : (
              <Empty icon={CalendarClock} title={`No tender closes in the next ${SOON_DAYS} days`}>
                When a new tender alert is recorded (you type &lsquo;tenders&rsquo; in a Claude chat), any tender closing within a week shows here first.
              </Empty>
            )}
          </Section>

          <Section id="all-tenders" title="All tenders"
            what="Every tender in the register, latest closing date first. Search or pick a stage; tap a row for everything about it.">
            <div className="space-y-4">
              <SearchBox value={q} onChange={setQ} label="Search tenders"
                placeholder="Buyer, item, place, tender number or reason" className="max-w-xl" />
              <Tabs label="Tender stage" value={status} onChange={setStatus} tabs={[
                { id: 'all', label: 'All', count: entries.length },
                { id: 'open', label: 'Still open', count: open.length },
                ...statusKeys.map((k) => ({ id: k, label: tenderStatusName(k), count: counts[k] || 0 })),
              ]} />
              <p className="text-sm text-slate-500" aria-live="polite">
                {filtered.length === entries.length
                  ? `Showing all ${fmtNum(entries.length)} tenders.`
                  : `Showing ${fmtNum(filtered.length)} of ${fmtNum(entries.length)} tenders.`}
                {status !== 'all' && tenderStatusWhat(status) ? ` ${tenderStatusName(status)}: ${tenderStatusWhat(status)}` : ''}
                {status === 'open' ? ' Still open: being worked on, and the closing date has not passed.' : ''}
              </p>
              <DataTable columns={columns} rows={filtered} rowKey="id" caption="All tenders"
                initialSort={{ key: 'end_date', dir: 'desc' }} onRowClick={(t) => setOpenId(String(t.id))}
                empty={entries.length
                  ? 'No tender matches. Clear the search or choose All.'
                  : 'No tenders in the register yet. They appear after the first alerts are recorded.'} />
            </div>
          </Section>
        </>
      )}

      <TenderDrawer tender={openTender} now={now} onClose={() => setOpenId('')} />
    </Page>
  );
}
