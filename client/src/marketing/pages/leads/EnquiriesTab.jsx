// Leads → Enquiries: everyone who asked PHE for a heater, newest first, one card each.
// Merges the enquiries agent's notes (Mac snapshot) with the leads on the app's Enquiries list.
import { useMemo, useState } from 'react';
import {
  ExternalLink, FileText, Globe, Inbox, Mail, MessageCircle, ShieldAlert, ShieldCheck, ShieldQuestion, Store, UserRound,
} from 'lucide-react';
import {
  Button, Callout, Empty, Freshness, InfoTip, Loading, Pill, Section, StatusPill, cx, fmtDate, fmtRel, fmtNum, plural,
} from '../../ui';
import { ChoiceChips } from './bits';
import {
  ENQUIRY_SOURCES, ENQUIRY_SOURCE_ORDER, PERIODS, enquirySourceName, inPeriod, legitOf, outcomeOf,
} from './words';
import { agentLine } from './agentInfo';

const PAGE = 20;
const SOURCE_ICON = { email: Mail, website: Globe, 'website-whatsapp': MessageCircle, exportersindia: Store, indiamart: Store };
const LEGIT_ICON = { verified_business: ShieldCheck, likely_genuine: ShieldCheck, unverified: ShieldQuestion, suspicious: ShieldAlert };
const periodWords = (id) => (id === '7' ? 'in the last 7 days' : id === '30' ? 'in the last 30 days' : 'in all');

export default function EnquiriesTab({ cards, snap, snapErr, snapLoading, listLoading, listError, values, set, openLead, items }) {
  const [limit, setLimit] = useState(PAGE);
  const { days, src, show } = values;
  const showAll = show === 'all';

  // Counts for each chip, with the other filters applied (so a chip says what you would get).
  const facets = useMemo(() => {
    const keep = (c, { period = days, source = src, all = showAll } = {}) => (all || !c.notEnquiry)
      && inPeriod(c.date, period) && (!source || c.source === source);
    const periodCounts = Object.fromEntries(PERIODS.map((p) => [p.id, cards.filter((c) => keep(c, { period: p.id })).length]));
    const sourceCounts = {};
    for (const c of cards) if (keep(c, { source: '' })) sourceCounts[c.source] = (sourceCounts[c.source] || 0) + 1;
    const hidden = cards.filter((c) => c.notEnquiry && inPeriod(c.date, days) && (!src || c.source === src)).length;
    const visible = cards.filter((c) => keep(c));
    return { periodCounts, sourceCounts, hidden, visible };
  }, [cards, days, src, showAll]);

  const { visible } = facets;
  const breakdown = useMemo(() => {
    const n = (fn) => visible.filter(fn).length;
    return [
      [n((c) => c.outcome === 'added' || c.outcome === 'app'), 'new leads in the app'],
      [n((c) => c.outcome === 'customer'), 'from existing customers'],
      [n((c) => c.outcome === 'indiamart'), 'IndiaMART leads to read'],
      [n((c) => c.legit === 'unverified'), 'not confirmed online'],
      [n((c) => c.legit === 'suspicious' || c.outcome === 'suspicious'), 'look suspicious'],
    ].filter(([k]) => k > 0);
  }, [visible]);

  const sourceOptions = [
    { id: '', label: 'All sources', count: Object.values(facets.sourceCounts).reduce((a, b) => a + b, 0) },
    ...[...ENQUIRY_SOURCE_ORDER, ...Object.keys(facets.sourceCounts).filter((k) => !ENQUIRY_SOURCE_ORDER.includes(k))]
      .filter((k) => facets.sourceCounts[k] || k === src)
      .map((k) => ({ id: k, label: ENQUIRY_SOURCES[k]?.short || enquirySourceName(k), count: facets.sourceCounts[k] || 0 })),
  ];
  const agent = agentLine(items, 'phe-enquiries');
  const waiting = (snapLoading && !snap) || (listLoading && !cards.length);
  const title = waiting ? 'Enquiries' : `${plural(visible.length, showAll ? 'message' : 'enquiry', showAll ? 'messages' : 'enquiries')} ${periodWords(days)}`;

  return (
    <Section title={title}
      what="People who asked PHE for a heater: by email, the website form, WhatsApp from the website, ExportersIndia or IndiaMART. Newest first."
      info="The enquiries agent reads your inbox, website messages and the portals, checks each sender is a real business, adds new ones to the app and writes a draft answer in Gmail. It never sends anything.">
      <div className="space-y-5">
        <div className="space-y-1">
          <Freshness at={snap?.updated_at} label="Agent notes updated" />
          <p className="text-sm text-slate-500">
            The enquiries agent last checked {fmtRel(snap?.data?.last_checked || agent.last_run_at)}. It runs {agent.schedule.toLowerCase()}.
          </p>
        </div>

        {snapErr && (
          <Callout tone="warn" title="The enquiries agent's notes are not available yet">
            Only the enquiries saved in the app are shown, without the genuineness check or Gmail links. ({snapErr})
          </Callout>
        )}
        {listError && (
          <Callout tone="warn" title="The app's Enquiries list could not be loaded">
            Showing the agent's notes only. Lead status and "Open lead" come back when the list loads. Use Refresh at the top to try again.
          </Callout>
        )}

        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <ChoiceChips label="When" value={days} onChange={(v) => { set({ days: v }); setLimit(PAGE); }}
            options={PERIODS.map((p) => ({ id: p.id, label: p.label, count: facets.periodCounts[p.id] }))} />
          <ChoiceChips label="Came in by" value={src} onChange={(v) => { set({ src: v }); setLimit(PAGE); }} options={sourceOptions} />
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[15px] text-slate-700">
            <input type="checkbox" checked={showAll} onChange={(e) => { set({ show: e.target.checked ? 'all' : '' }); setLimit(PAGE); }}
              className="h-5 w-5 rounded border-slate-300 text-navy focus:ring-navy-300" />
            <span>
              Also show the {fmtNum(facets.hidden, { fallback: '0' })} {facets.hidden === 1 ? 'email' : 'emails'} that were not enquiries
              <span className="text-slate-500"> (bank mail, suppliers, repeats)</span>
            </span>
          </label>
        </div>

        {breakdown.length > 0 && (
          <p className="text-[15px] text-slate-700">
            <span className="font-semibold">Of these: </span>
            {breakdown.map(([k, words], i) => (
              <span key={words}>{i > 0 && <span className="text-slate-400"> · </span>}<span className="tabular font-semibold">{fmtNum(k)}</span> {words}</span>
            ))}
          </p>
        )}

        {waiting ? (
          <Loading label="Loading enquiries…" rows={4} />
        ) : !visible.length ? (
          <Empty icon={Inbox} title={cards.length ? `No enquiries ${periodWords(days)}${src ? ` by ${enquirySourceName(src)}` : ''}` : 'No enquiries yet'}
            action={cards.length ? (
              <div className="flex flex-wrap justify-center gap-2">
                {days !== 'all' && <Button variant="secondary" onClick={() => set({ days: 'all' })}>Show all days</Button>}
                {src && <Button variant="secondary" onClick={() => set({ src: '' })}>All sources</Button>}
              </div>
            ) : null}>
            New enquiries appear here after the enquiries agent's next run ({agent.schedule.toLowerCase()}).
          </Empty>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {visible.slice(0, limit).map((c) => <EnquiryCard key={c.key} card={c} openLead={openLead} />)}
            </div>
            {visible.length > limit && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500">
                <span>Showing {fmtNum(limit)} of {fmtNum(visible.length)}</span>
                <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
                  Show {fmtNum(Math.min(PAGE, visible.length - limit))} more
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

function EnquiryCard({ card: c, openLead }) {
  const legit = legitOf(c.legit);
  const outcome = outcomeOf(c.outcome);
  const SourceIcon = SOURCE_ICON[c.source] || Inbox;
  const LegitIcon = LEGIT_ICON[c.legit] || ShieldQuestion;
  const danger = c.legit === 'suspicious' || c.outcome === 'suspicious';
  return (
    <article className={cx('flex flex-col rounded-2xl border bg-white p-4 shadow-sm sm:p-5',
      danger ? 'border-accent-200 border-l-4 border-l-accent' : 'border-slate-200', c.notEnquiry && 'bg-slate-50/70')}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h3 className="break-words text-[17px] font-semibold leading-snug text-slate-900">{c.company || 'Name not given'}</h3>
          {(c.person || c.city) && <p className="mt-0.5 text-sm text-slate-500">{[c.person, c.city].filter(Boolean).join(' · ')}</p>}
        </div>
        <div className="whitespace-nowrap text-sm text-slate-500" title={fmtDate(c.date, { weekday: true })}>
          {fmtDate(c.date, { year: false, fallback: 'Date not recorded' })}
          {c.date && <span className="text-slate-400"> · {fmtRel(c.date)}</span>}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <Pill tone="slate" icon={SourceIcon}>{ENQUIRY_SOURCES[c.source]?.short || enquirySourceName(c.source)}</Pill>
        <Pill tone={outcome.tone} title={outcome.what}>{outcome.name}</Pill>
        {!c.notEnquiry && <Pill tone={legit.tone} icon={LegitIcon} title={legit.what}>{legit.name}</Pill>}
        {c.has_draft && <Pill tone="sky" icon={FileText} title="The agent wrote a draft answer in your Gmail Drafts. Check it there before sending.">Draft answer in Gmail</Pill>}
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-[15px] sm:grid-cols-[9rem_1fr]">
        {c.product && <Row label="What they need">{c.product}</Row>}
        {c.qty && <Row label="Quantity">{c.qty}</Row>}
        {!c.notEnquiry && (
          <Row label="Is it genuine?">{legit.what}</Row>
        )}
        <Row label="What the agent did">{outcome.what || outcome.name}</Row>
        {c.prospect && (
          <Row label="Lead status">
            <span className="inline-flex flex-wrap items-center gap-2">
              <StatusPill status={c.prospect.status} />
              <span className="text-sm text-slate-500">lead #{c.prospect.id}</span>
            </span>
          </Row>
        )}
      </dl>

      {c.summary && (
        <p className="mt-3 rounded-xl bg-slate-50 p-3 text-[15px] leading-relaxed text-slate-700">
          <span className="font-semibold text-slate-600">Agent&apos;s note: </span>{c.summary}
        </p>
      )}

      {c.followups.length > 0 && (
        <details className="group mt-3 rounded-xl border border-slate-200">
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 text-[15px] font-medium text-navy-700 hover:bg-slate-50">
            <span>{plural(c.followups.length, 'later note', 'later notes')} on this enquiry</span>
            <span className="text-sm text-slate-500 group-open:hidden">Show</span>
            <span className="hidden text-sm text-slate-500 group-open:inline">Hide</span>
          </summary>
          <ul className="space-y-3 border-t border-slate-100 px-3 py-3">
            {c.followups.map((f, i) => (
              <li key={i} className="text-[15px]">
                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
                  <span>{fmtDate(f.enquiry_date || f.at, { year: false })}</span>
                  <Pill tone={outcomeOf(f.outcome).tone}>{outcomeOf(f.outcome).name}</Pill>
                  {f.gmailUrl && f.gmailUrl !== c.gmailUrl && (
                    <a href={f.gmailUrl} target="_blank" rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-1 font-medium text-navy-600 hover:underline">
                      Open in Gmail <ExternalLink size={14} aria-hidden="true" />
                    </a>
                  )}
                </div>
                <p className="mt-1 text-slate-700">{f.summary}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        {c.gmailUrl && (
          <Button variant="secondary" size="sm" icon={Mail} iconRight={ExternalLink} href={c.gmailUrl}
            aria-label={`Open the ${c.company || 'enquiry'} email in Gmail (new tab)`}>
            Open in Gmail
          </Button>
        )}
        {c.prospect && (
          <Button size="sm" icon={UserRound} onClick={() => openLead(c.prospect.id)}>Open lead</Button>
        )}
        {c.missingLead && <span className="text-sm text-slate-500">This lead is no longer in the app.</span>}
        {c.outcome === 'indiamart' && (
          <span className="inline-flex items-center gap-1 text-sm text-slate-500">
            Read the buyer&apos;s details in IndiaMART.
            <InfoTip title="IndiaMART leads">The buyer&apos;s details are hidden on IndiaMART until you open the lead there. Never buy credits for these.</InfoTip>
          </span>
        )}
        {c.fromApp && !c.gmailUrl && (
          <span className="text-sm text-slate-500">Saved in the app; no Gmail thread is linked.</span>
        )}
      </div>
    </article>
  );
}

function Row({ label, children }) {
  return (
    <>
      <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">{label}</dt>
      <dd className="-mt-1.5 break-words text-slate-800 sm:mt-0">{children}</dd>
    </>
  );
}
