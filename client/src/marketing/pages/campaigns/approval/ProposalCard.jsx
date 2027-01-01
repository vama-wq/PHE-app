// One campaign drafted for her OK (snapshot 'campaign_proposals', MARKETING_CAMPAIGN_MONTHS.md): who it is
// for, the goal, the dates, every touch, and "Read the emails". The buttons are the Ask-Claude ones
// (action campaign_approve): "Approve this campaign" asks Claude to mark it approved and prepare its month
// of emails, exactly as they would go, for her OK on this same tab. Nothing is sent or scheduled by it.
import { useState } from 'react';
import { CalendarDays, CheckCircle2, ExternalLink, Mail, MessageCircle, Phone, Target, Users } from 'lucide-react';
import { Button, Callout, Card, Pill, fmtDate, fmtNum, plural } from '../../../ui';
import { segmentShort } from '../../../labels';
import { RowActions } from '../../../requests/RequestBits';
import useRequests from '../../../requests/useRequests';
import { ROW_BUTTONS, targets } from '../../../requests/actionsUi';
import { MessageText } from '../MessageParts';
import { More } from '../bits';
import { fmtDay, fmtWindow } from '../util';
import { PROPOSAL_STATUS, anchorId, channelWords, monthName, starBold } from './data';

const CARD_TONE = { proposed: 'attention', approved: 'ok', not_now: 'muted' };
const LONG = 320;

const ChannelIcon = ({ ch, className }) => {
  const c = String(ch || '');
  if (/whatsapp/.test(c) && !/email/.test(c)) return <MessageCircle size={16} aria-hidden="true" className={className} />;
  if (/call/.test(c)) return <Phone size={16} aria-hidden="true" className={className} />;
  return <Mail size={16} aria-hidden="true" className={className} />;
};

function Who({ c }) {
  return (
    <div className="flex items-start gap-2 text-[15px] text-slate-700">
      <Users size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0">
        <span className="font-semibold text-slate-900">Who it is for: </span>
        {c.people !== null
          ? `${plural(c.people, 'person', 'people')}${c.withEmail !== null ? `, ${fmtNum(c.withEmail)} with an email` : ''}`
          : 'how many is not available yet'}
        {c.listsMissing.length > 0 && (
          <p className="mt-1 text-sm font-medium text-amber-800">
            Not built yet: {c.listsMissing.map((l) => l.name || segmentShort(l.segment)).join(', ')}.
          </p>
        )}
        {c.lists.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Lists in this campaign">
            {c.lists.map((l) => (
              <li key={l.segment || l.label}
                className="rounded-lg bg-slate-50 px-2 py-1 text-[13px] leading-tight text-slate-700 ring-1 ring-inset ring-slate-200">
                <span className="font-semibold">{l.label || (l.segment ? segmentShort(l.segment) : 'List')}</span>
                {l.people !== null && (
                  <span className="text-slate-500">: {plural(l.people, 'person', 'people')}{l.withEmail !== null ? `, ${fmtNum(l.withEmail)} with email` : ''}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {c.audience && (
          <More summary="Who exactly" className="mt-1">
            <p className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-[15px] text-slate-700">{c.audience}</p>
          </More>
        )}
      </div>
    </div>
  );
}

function Goal({ text }) {
  const [all, setAll] = useState(false);
  if (!text) return null;
  const long = text.length > LONG;
  const shown = long && !all ? `${text.slice(0, LONG).replace(/\s+\S*$/, '')}…` : text;
  return (
    <div className="flex items-start gap-2 text-[15px] text-slate-700">
      <Target size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0">
        <span className="font-semibold text-slate-900">Goal: </span>
        <span className="whitespace-pre-wrap">{shown}</span>
        {long && (
          <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)}
            className="ml-1 rounded px-1 py-2 font-semibold text-navy-700 underline-offset-2 hover:underline">
            {all ? 'Show less' : 'Read all'}
          </button>
        )}
      </div>
    </div>
  );
}

function Touches({ touches }) {
  if (!touches.length) return <p className="text-[15px] text-slate-500">The touches are not available yet.</p>;
  return (
    <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white" aria-label="The touches">
      {touches.map((t) => (
        <li key={t.n} className="px-3 py-2.5 sm:px-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px]">
            <span className="font-semibold text-slate-900">Touch {t.n}</span>
            <span className="inline-flex items-center gap-1 text-slate-600">
              <ChannelIcon ch={t.channel} className="text-navy-500" /> {channelWords(t.channel)}
            </span>
            {t.date && <span className="text-slate-600">· {fmtDay(t.date)}</span>}
          </div>
          {t.subject && <p className="mt-0.5 text-[15px] text-slate-800"><span className="text-slate-500">Subject: </span>{starBold(t.subject).text}</p>}
          {t.purpose && <p className="mt-0.5 line-clamp-3 text-sm text-slate-600">{t.purpose}</p>}
          {t.when && t.when.length < 200 && <p className="mt-0.5 text-[13px] text-slate-500">{t.when}</p>}
        </li>
      ))}
    </ol>
  );
}

function ReadTheEmails({ c }) {
  const withText = c.touches.filter((t) => t.text || t.waText);
  if (!withText.length) {
    return (
      <p className="text-[15px] text-slate-600">
        Full texts are on your 29 Dec approval page.
        {c.approvalUrl && (
          <a href={c.approvalUrl} target="_blank" rel="noopener noreferrer"
            className="ml-2 inline-flex items-center gap-1 font-semibold text-navy-700 hover:underline">
            Open it <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        As drafted on 29 Dec for one sample person. Once you approve, Claude writes each person&apos;s own email from these,
        and you see every one of them before anything is scheduled.
      </p>
      {withText.map((t) => {
        const email = starBold(t.text);
        if (!email.bold.length && t.bold.length) email.bold = t.bold;
        const wa = starBold(t.waText);
        return (
          <div key={t.n} className="space-y-2">
            <h4 className="text-[16px] font-semibold text-slate-900">Touch {t.n}: {channelWords(t.channel)}{t.date ? `, ${fmtDay(t.date)}` : ''}</h4>
            {t.text && (
              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-100 px-3 py-2.5 text-[15px] sm:px-4">
                  <span className="text-slate-500">Subject: </span>
                  <span className="font-semibold text-slate-900">{starBold(t.subject).text || 'not written'}</span>
                </div>
                <div className="px-3 py-3 sm:px-4"><MessageText text={email.text} kind="email" bold={email.bold} /></div>
              </div>
            )}
            {t.waText && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-3 sm:px-4">
                <p className="mb-1 text-sm font-semibold text-emerald-900">WhatsApp</p>
                <MessageText text={wa.text} kind="email" bold={wa.bold} />
              </div>
            )}
            {t.photo && <p className="text-sm text-slate-500">Photo: {t.photo}</p>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * c: one normProposals() entry · months: its month rows (for the "See its emails" link)
 * onOpenStall(): open the stall ★ tab · onOpenMonth(key): scroll to a month card
 */
/** "86 people with an email (of 100 on the lists)": the same two numbers as the approve summary. */
function whoLine(c) {
  if (c.withEmail === null) return c.people !== null ? plural(c.people, 'person', 'people') : null;
  const of = c.people !== null && c.people !== c.withEmail ? ` (of ${fmtNum(c.people)} on the ${(c.lists || []).length === 1 ? 'list' : 'lists'})` : '';
  return `${plural(c.withEmail, 'person', 'people')} with an email${of}`;
}

export default function ProposalCard({ c, months = [], onOpenStall, onOpenMonth }) {
  const r = useRequests();
  const st = PROPOSAL_STATUS[c.status] || PROPOSAL_STATUS.proposed;
  const target = targets.campaign(c);
  // The first month Claude prepares: the month it starts, or this month if it should already have started
  // (the same rule as the server's summary in lib/marketingActions.js).
  const thisMonth = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
  const startMonth = c.window.from ? (c.window.from.slice(0, 7) < thisMonth ? thisMonth : c.window.from.slice(0, 7)) : null;
  const firstMonth = startMonth ? monthName(startMonth) : null;
  // "Not now" only while it is still waiting (the server refuses it on a campaign already set aside).
  const buttons = c.status === 'not_now' ? ROW_BUTTONS.campaign.filter((b) => b.preset.decision !== 'not_now') : ROW_BUTTONS.campaign;
  const canAsk = r.ready && !!r.actions.campaign_approve;
  const isStall = c.key === 'kk-star';
  const compact = c.status === 'approved';

  return (
    <Card id={anchorId('campaign', c.key)} className="scroll-mt-24" tone={CARD_TONE[c.status] || 'default'}
      title={c.short}
      what={c.name !== c.short ? c.name : undefined}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={st.tone} icon={c.status === 'approved' ? CheckCircle2 : undefined}>{st.name}</Pill>
          {c.status === 'approved' && c.approvedOn && <span className="text-sm text-slate-500">on {fmtDate(c.approvedOn, { year: false })}</span>}
          {c.status === 'not_now' && c.decidedOn && <span className="text-sm text-slate-500">since {fmtDate(c.decidedOn, { year: false })}</span>}
        </div>

        <Who c={c} />
        <div className="flex items-start gap-2 text-[15px] text-slate-700">
          <CalendarDays size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
          <span>
            <span className="font-semibold text-slate-900">When: </span>
            {c.window.from ? fmtWindow(c.window.from, c.window.to || c.window.from) : c.window.text || 'dates not available yet'}
            {c.touches.length > 0 && <span className="text-slate-500"> · {plural(c.touches.length, 'touch', 'touches')}</span>}
          </span>
        </div>

        {c.blockers.length > 0 && c.status !== 'not_now' && (
          <Callout tone="warn" title="Before some of its emails can go">
            <ul className="mt-1 list-disc space-y-1 pl-5">{c.blockers.slice(0, 3).map((b) => <li key={b}>{b}</li>)}</ul>
            {c.blockers.length > 3 && (
              <More summary={`${fmtNum(c.blockers.length - 3)} more like this`} className="mt-1">
                <ul className="list-disc space-y-1 pl-5">{c.blockers.slice(3).map((b) => <li key={b}>{b}</li>)}</ul>
              </More>
            )}
          </Callout>
        )}

        {compact ? (
          <div className="flex flex-wrap gap-2">
            {isStall && onOpenStall && <Button size="sm" variant="secondary" onClick={onOpenStall}>Open the stall ★ campaign</Button>}
            {!isStall && months[0] && onOpenMonth && (
              <Button size="sm" variant="secondary" onClick={() => onOpenMonth(months[0])}>See its emails</Button>
            )}
            {!isStall && !months.length && (
              <p className="text-sm text-slate-600">Claude is preparing its {firstMonth || 'first month\u2019s'} emails. They appear on this tab for your OK.</p>
            )}
          </div>
        ) : (
          <>
            <Goal text={c.goal} />
            <More summary={`The touches (${fmtNum(c.touches.length)})`} defaultOpen={c.status === 'proposed'}>
              <Touches touches={c.touches} />
            </More>
            <More summary="Read the emails">
              <ReadTheEmails c={c} />
            </More>
          </>
        )}

        {c.status !== 'approved' && (
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <p className="text-sm text-slate-600">
              Approve it and Claude prepares its {firstMonth ? `${firstMonth} ` : ''}emails, exactly as they would go, for your OK
              here. Nothing is sent or scheduled until you approve that content.
            </p>
            {canAsk && target ? (
              <RowActions buttons={buttons} target={target} name={c.short} size="md"
                context={[whoLine(c), c.window.from ? fmtWindow(c.window.from, c.window.to || c.window.from) : null].filter(Boolean).join(' · ')} />
            ) : r.ready || r.actionsError ? (
              <p className="text-sm font-medium text-amber-800">
                The Approve button is not switched on yet on this dashboard. It appears here once it is.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Card>
  );
}
