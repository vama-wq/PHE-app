// Leads (/marketing/leads): everyone who contacted PHE and every lead on a list.
//   Enquiries  people who asked for a heater (enquiries agent notes + the app's Enquiries list)
//   Replies    email and WhatsApp replies from leads, customers' messages kept apart
//   All leads  every company on every list: search, filters, pipeline strip, table
// A lead opens in a side panel from any tab (?id=123), from the search at the top, or a link.
// Tab, filters and the open lead live in the address bar: see pages/leads/params.js.
// Rules: no delete, no WhatsApp / Zalo / SMS / share, no Zoho, no import. Stall ★ is read only.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Inbox, RefreshCw, Reply, Users } from 'lucide-react';
import { useApi } from '../api';
import useSnapshots from '../useSnapshots';
import { Button, Drawer, Freshness, Loading, Page, Section, Stat, StatGrid, Tabs, plural } from '../ui';
import { useLeadsParams } from './leads/params';
import { GlanceTiles } from './leads/bits';
import { buildEnquiries, buildReplies, snapData, snapError } from './leads/data';
import { inPeriod } from './leads/words';
import EnquiriesTab from './leads/EnquiriesTab';
import RepliesTab from './leads/RepliesTab';
import ProspectsTab from './leads/ProspectsTab';

// The lead panel carries the campaign texts (about 90 KB), so it loads the first time a lead opens.
const LeadDrawer = lazy(() => import('./leads/LeadDrawer.jsx'));

const TAB_LIST = [
  { id: 'enquiries', label: 'Enquiries', icon: Inbox },
  { id: 'replies', label: 'Replies', icon: Reply },
  { id: 'all', label: 'All leads', icon: Users },
];

export default function Leads() {
  const { values, set } = useLeadsParams();
  const navigate = useNavigate();
  const { items, loading: snapLoading, reload: reloadSnaps } = useSnapshots();
  const list = useApi('/marketing/leads/prospects');
  const prospects = list.data?.items;

  const byId = useMemo(() => new Map((prospects || []).map((p) => [p.id, p])), [prospects]);
  const enquiriesSnap = items.enquiries;
  const enquiryCards = useMemo(
    () => buildEnquiries(snapData(enquiriesSnap)?.entries, prospects, byId),
    [enquiriesSnap, prospects, byId],
  );
  const replies = useMemo(
    () => buildReplies(snapData(items.replies)?.entries, snapData(items.wa_replies)?.entries),
    [items.replies, items.wa_replies],
  );

  // At a glance: the four numbers that matter most, each a door into the right tab.
  const glance = useMemo(() => {
    const haveEnq = !!snapData(enquiriesSnap) || !!prospects;
    const haveReplies = !!snapData(items.replies) || !!snapData(items.wa_replies);
    const leadReplies7 = replies.filter((r) => r.group === 'leads' && inPeriod(r.at, '7'));
    // While a figure is still loading, show a dash rather than "not available yet".
    const wait = (ready, v) => (ready ? v : '…');
    const listReady = !!prospects || !list.loading;
    const snapReady = !snapLoading;
    return {
      enquiries7: wait(snapReady && listReady, haveEnq ? enquiryCards.filter((c) => !c.notEnquiry && inPeriod(c.date, '7')).length : null),
      replies7: wait(snapReady, haveReplies ? leadReplies7.length : null),
      interested7: leadReplies7.filter((r) => r.type === 'interested').length,
      interestedLeads: wait(listReady, prospects ? prospects.filter((p) => p.status === 'interested').length : null),
      total: wait(listReady, prospects ? prospects.length : null),
      lists: prospects ? new Set(prospects.map((p) => p.segment)).size : null,
    };
  }, [enquiriesSnap, items.replies, items.wa_replies, prospects, enquiryCards, replies, list.loading, snapLoading]);

  // Opening a lead adds a step to the browser history, so Back (or a phone's back swipe)
  // closes the panel. Closing with the button takes that same step back.
  const pushedRef = useRef(false);
  const openLead = useCallback((id, suggest = '') => {
    pushedRef.current = true;
    set({ id: String(id), suggest: suggest || '' }, { push: true });
  }, [set]);
  const closeLead = useCallback(() => {
    if (pushedRef.current) { pushedRef.current = false; navigate(-1); } else set({ id: '', suggest: '' });
  }, [navigate, set]);
  // Closed some other way (the browser's Back button): nothing left to step back from.
  useEffect(() => { if (!values.id) pushedRef.current = false; }, [values.id]);

  // A tapped number switches the tab below; bring the tabs into view so the change is seen.
  const tabsRef = useRef(null);
  const go = (patch) => {
    set(patch);
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }));
  };
  const showEnquiries7 = () => go({ tab: 'enquiries', days: '7', src: '', show: '' });
  const showReplies = () => go({ tab: 'replies', type: '' });
  const showInterested = () => go({ tab: 'all', list: '', status: 'interested', prio: '', q: '' });
  const showAllLeads = () => go({ tab: 'all', list: '', status: '', prio: '', q: '' });
  const glanceItems = [
    { value: glance.enquiries7, label: 'New enquiries', sub: 'last 7 days', onClick: showEnquiries7 },
    { value: glance.replies7, label: 'Replies from leads', sub: 'last 7 days', onClick: showReplies },
    { value: glance.interestedLeads, label: 'Interested leads', sub: 'want a price or sample', onClick: showInterested },
    { value: glance.total, label: 'Leads on your lists', sub: typeof glance.lists === 'number' ? `on ${plural(glance.lists, 'list')}` : 'every list', onClick: showAllLeads },
  ];

  const refreshAll = () => { list.reload(); reloadSnaps(); };
  const snapTimes = ['enquiries', 'replies', 'wa_replies'].map((k) => items[k]?.updated_at).filter(Boolean);
  const oldestSnap = snapTimes.length ? snapTimes.reduce((a, b) => (new Date(a) < new Date(b) ? a : b)) : null;

  return (
    <Page title="Leads"
      what="Everyone who wrote to PHE, every reply from a lead, and every company on your lists, with where each one stands."
      actions={<Button variant="secondary" icon={RefreshCw} onClick={refreshAll} loading={list.refreshing}>Refresh</Button>}>

      <Section title="At a glance" what="The main numbers. Tap one to see who they are.">
        {/* Phones: small tiles, so the tabs are near the top. Wider screens: full cards. */}
        <GlanceTiles className="sm:hidden" items={glanceItems} />
        <StatGrid cols={4} className="hidden sm:grid">
          <Stat value={glance.enquiries7} label="New enquiries" meaning="asked PHE for a heater in the last 7 days"
            cta="See them" onClick={showEnquiries7} />
          <Stat value={glance.replies7} label="Replies from leads"
            meaning={typeof glance.replies7 === 'number' ? `in the last 7 days, ${plural(glance.interested7, 'interested one', 'interested')}` : 'in the last 7 days'}
            cta="See them" onClick={showReplies} />
          <Stat value={glance.interestedLeads} label="Interested leads" meaning="want a price, a sample or a talk"
            cta="See them" onClick={showInterested}
            info="Leads whose status is Interested, on every list. The enquiries agent marks every new enquiry Interested." />
          <Stat value={glance.total} label="Leads on your lists"
            meaning={glance.lists === null ? 'on every list' : `on ${plural(glance.lists, 'list')}`}
            cta="See them all" onClick={showAllLeads} />
        </StatGrid>
        <Freshness at={oldestSnap} label="Enquiry and reply figures updated" className="mt-3" />
      </Section>

      <div ref={tabsRef} className="scroll-mt-20 space-y-6">
        <Tabs tabs={TAB_LIST} value={values.tab} onChange={(t) => set({ tab: t })} label="Lead views" />

        {values.tab === 'enquiries' && (
          <EnquiriesTab cards={enquiryCards} snap={enquiriesSnap} snapErr={snapError(enquiriesSnap)} snapLoading={snapLoading}
            listLoading={list.loading} listError={list.error && !prospects ? list.error : null}
            values={values} set={set} openLead={openLead} items={items} />
        )}
        {values.tab === 'replies' && (
          <RepliesTab replies={replies} emailSnap={items.replies} waSnap={items.wa_replies}
            emailErr={snapError(items.replies)} waErr={snapError(items.wa_replies)} snapLoading={snapLoading}
            byId={byId} listLoaded={!!prospects} values={values} set={set} openLead={openLead} items={items} />
        )}
        {values.tab === 'all' && (
          <ProspectsTab prospects={prospects} loading={list.loading} error={list.error} reload={list.reload}
            values={values} set={set} openLead={openLead} />
        )}
      </div>

      {values.id && (
        <Suspense fallback={<DrawerLoading onClose={closeLead} />}>
          <LeadDrawer id={values.id} suggest={values.suggest} onClose={closeLead} items={items} onChanged={list.reload} />
        </Suspense>
      )}
    </Page>
  );
}

// Shown for a moment while the lead panel's code loads the first time.
function DrawerLoading({ onClose }) {
  return (
    <Drawer open onClose={onClose} title="Lead" subtitle="Loading…" width="sm:max-w-2xl">
      <Loading label="Opening the lead…" rows={6} />
    </Drawer>
  );
}
