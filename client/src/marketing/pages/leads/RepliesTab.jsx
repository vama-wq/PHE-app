// Leads → Replies: email replies and WhatsApp replies from leads, newest first, with the
// agent's sorting and suggested status. Customers' messages and automatic replies are kept
// in their own groups so real answers from leads stand out.
import { useMemo, useState } from 'react';
import { Bot, Building2, FileText, Mail, MessageCircle, Reply, UserRound } from 'lucide-react';
import {
  Button, Callout, Empty, Freshness, Loading, Pill, Section, StatusPill, cx, fmtDate, fmtNum, fmtRel, plural,
} from '../../ui';
import { segmentShort, statusName, STATUS } from '../../labels';
import { ChoiceChips } from './bits';
import { REPLY_TYPE_ORDER, replyTypeOf } from './words';
import { agentLine } from './agentInfo';

const PAGE = 20;

export default function RepliesTab({ replies, emailSnap, waSnap, emailErr, waErr, snapLoading, byId, listLoaded, values, set, openLead, items }) {
  const [limit, setLimit] = useState(PAGE);
  const type = values.type;

  const groups = useMemo(() => ({
    leads: replies.filter((r) => r.group === 'leads'),
    customers: replies.filter((r) => r.group === 'customers'),
    automatic: replies.filter((r) => r.group === 'automatic'),
  }), [replies]);

  const typeCounts = useMemo(() => {
    const m = {};
    for (const r of groups.leads) m[r.type || 'other'] = (m[r.type || 'other'] || 0) + 1;
    return m;
  }, [groups.leads]);
  const typeOptions = [
    { id: '', label: 'All types', count: groups.leads.length },
    ...[...REPLY_TYPE_ORDER, ...Object.keys(typeCounts).filter((k) => !REPLY_TYPE_ORDER.includes(k))]
      .filter((k) => typeCounts[k] || k === type)
      .map((k) => ({ id: k, label: replyTypeOf(k).name, count: typeCounts[k] || 0, title: replyTypeOf(k).what })),
  ];
  const shown = type ? groups.leads.filter((r) => (r.type || 'other') === type) : groups.leads;
  const emailAgent = agentLine(items, 'phe-outreach-replies');
  const waAgent = agentLine(items, 'phe-whatsapp-replies');
  const nothingYet = !emailSnap && !waSnap;

  if (snapLoading && nothingYet) return <Loading label="Loading replies…" rows={4} />;

  const freshness = (
    <div className="space-y-1">
      <Freshness at={emailSnap?.updated_at} label="Email replies updated" />
      <Freshness at={waSnap?.updated_at} label="WhatsApp replies updated" />
    </div>
  );

  return (
    <div className="space-y-10">
      <Section title={`${plural(groups.leads.length, 'reply', 'replies')} from leads`}
        what="People on your lists or enquiries who wrote back, by email or WhatsApp, newest first. The agents sort each reply and suggest a status; you decide."
        info={`The email replies agent reads your Gmail (${emailAgent.schedule.toLowerCase()}). The WhatsApp replies agent reads a private copy of your WhatsApp chats with leads and customers (${waAgent.schedule.toLowerCase()}); it never opens or sends WhatsApp. Neither one sends a reply.`}>
        <div className="space-y-5">
          {freshness}
          {(emailErr || waErr) && (
            <Callout tone="warn" title="Some replies are not available yet">
              {emailErr && <div>Email replies: {emailErr}</div>}
              {waErr && <div>WhatsApp replies: {waErr}</div>}
            </Callout>
          )}
          {groups.leads.length > 0 && (
            <ChoiceChips label="Type of reply" value={type} onChange={(v) => { set({ type: v }); setLimit(PAGE); }} options={typeOptions} />
          )}
          {!shown.length ? (
            <Empty icon={Reply} title={groups.leads.length ? `No “${replyTypeOf(type).name}” replies` : 'No replies from leads yet'}
              action={type ? <Button variant="secondary" onClick={() => set({ type: '' })}>Show all types</Button> : null}>
              Replies appear here after the replies agents&apos; next runs: email {emailAgent.schedule.toLowerCase()}, WhatsApp {waAgent.schedule.toLowerCase()}.
            </Empty>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {shown.slice(0, limit).map((r) => <ReplyCard key={r.key} r={r} byId={byId} listLoaded={listLoaded} openLead={openLead} />)}
              </div>
              {shown.length > limit && (
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500">
                  <span>Showing {fmtNum(limit)} of {fmtNum(shown.length)}</span>
                  <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
                    Show {fmtNum(Math.min(PAGE, shown.length - limit))} more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </Section>

      <Section title={`${plural(groups.customers.length, 'message', 'messages')} from customers`}
        what="Existing customers writing about orders, payments, deliveries and quotes. Kept apart so they do not get lost among leads.">
        {groups.customers.length ? (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {groups.customers.map((r) => <ReplyCard key={r.key} r={r} byId={byId} listLoaded={listLoaded} openLead={openLead} compact />)}
          </div>
        ) : (
          <Empty icon={Building2} title="No customer messages in the latest notes">
            Customer messages the replies agents find on WhatsApp or email appear here.
          </Empty>
        )}
      </Section>

      <Section title={`${plural(groups.automatic.length, 'automatic reply', 'automatic replies')} and bounces`}
        what="Out-of-office notes, receipts, spam checks and emails that bounced. Nothing to answer; a bounce means that email address does not work.">
        {groups.automatic.length ? (
          <details className="group rounded-2xl border border-slate-200 bg-white shadow-sm">
            <summary className="flex min-h-[48px] cursor-pointer list-none items-center justify-between gap-2 px-4 text-[15px] font-semibold text-navy-700 hover:bg-slate-50">
              <span className="inline-flex items-center gap-2"><Bot size={18} aria-hidden="true" /> Show {plural(groups.automatic.length, 'automatic reply', 'automatic replies')}</span>
              <span className="text-sm font-medium text-slate-500 group-open:hidden">Show</span>
              <span className="hidden text-sm font-medium text-slate-500 group-open:inline">Hide</span>
            </summary>
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {groups.automatic.map((r) => (
                <li key={r.key} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{r.company || 'Company not given'}</span>
                      <Pill tone={replyTypeOf(r.type).tone} title={replyTypeOf(r.type).what}>{replyTypeOf(r.type).name}</Pill>
                      <span className="text-sm text-slate-500">{fmtDate(r.at, { year: false })}</span>
                    </div>
                    <p className="mt-1 text-[15px] text-slate-700">{r.text}</p>
                  </div>
                  {r.prospect_id && byId.get(r.prospect_id) && (
                    <Button variant="secondary" size="sm" icon={UserRound} onClick={() => openLead(r.prospect_id)} className="shrink-0">Open lead</Button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <p className="text-[15px] text-slate-500">None in the latest notes.</p>
        )}
      </Section>
    </div>
  );
}

function ReplyCard({ r, byId, listLoaded, openLead, compact = false }) {
  const t = replyTypeOf(r.type);
  const lead = r.prospect_id ? byId.get(r.prospect_id) : null;
  const missing = r.prospect_id && listLoaded && !lead;
  const suggestion = r.suggested && STATUS[r.suggested] ? r.suggested : null;
  const differs = suggestion && lead && lead.status !== suggestion;
  const ChannelIcon = r.channel === 'email' ? Mail : MessageCircle;
  return (
    <article className={cx('flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm', compact ? 'p-4' : 'p-4 sm:p-5',
      r.type === 'interested' && !compact && 'border-l-4 border-l-amber-400')}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          {/* The app's company name is the record; if the agent wrote a different name, show it too so a mix-up is seen. */}
          <h3 className="break-words text-[17px] font-semibold leading-snug text-slate-900">{lead?.company || r.company || 'Company not given'}</h3>
          {lead && r.company && r.company.trim().toLowerCase() !== String(lead.company || '').trim().toLowerCase() && (
            <p className="mt-0.5 text-sm text-slate-500">The agent wrote: {r.company}</p>
          )}
          {(r.list || lead?.segment) && <p className="mt-0.5 text-sm text-slate-500">List: {segmentShort(lead?.segment || r.list)}</p>}
        </div>
        <div className="whitespace-nowrap text-sm text-slate-500" title={fmtDate(r.at, { time: true })}>
          {fmtDate(r.at, { year: false })} <span className="text-slate-400">· {fmtRel(r.at)}</span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <Pill tone={r.channel === 'email' ? 'navy' : 'green'} icon={ChannelIcon}>{r.channel === 'email' ? 'Email' : 'WhatsApp'}</Pill>
        <Pill tone={t.tone} title={t.what}>{t.name}</Pill>
        {r.has_draft && <Pill tone="sky" icon={FileText} title="The agent wrote a draft answer in your Gmail Drafts.">Draft answer in Gmail</Pill>}
      </div>
      {!compact && t.what && <p className="mt-2 text-sm text-slate-500">{t.what}</p>}

      <p className="mt-3 text-[15px] leading-relaxed text-slate-800">{r.text || 'No summary recorded.'}</p>

      {!compact && (suggestion || lead) && (
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-3 text-[15px] sm:grid-cols-[11rem_1fr]">
          {suggestion && (
            <>
              <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">Agent suggests</dt>
              <dd className="-mt-1.5 sm:mt-0"><StatusPill status={suggestion} /></dd>
            </>
          )}
          {lead && (
            <>
              <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">Status now</dt>
              <dd className="-mt-1.5 flex flex-wrap items-center gap-2 sm:mt-0">
                <StatusPill status={lead.status} />
                {suggestion && !differs && <span className="text-sm text-emerald-700">Already set</span>}
              </dd>
            </>
          )}
        </dl>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        {lead && (
          <Button size="sm" variant={differs ? 'primary' : 'secondary'} icon={UserRound}
            onClick={() => openLead(lead.id, differs ? suggestion : '')}>
            {differs ? `Open lead to set “${statusName(suggestion)}”` : 'Open lead'}
          </Button>
        )}
        {missing && <span className="text-sm text-slate-500">This lead is no longer in the app.</span>}
        {!r.prospect_id && r.customer_id && (
          <Button variant="secondary" size="sm" icon={Building2} href="/customers" external={false}>Customers in the factory app</Button>
        )}
      </div>
    </article>
  );
}
