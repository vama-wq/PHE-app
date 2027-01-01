// One month of one campaign's emails: "<Campaign>: <Month YYYY> emails". Her OK is tied to exactly what she saw
// (MARKETING_CAMPAIGN_MONTHS.md, same rule as the social weeks in social/WeekCard.jsx):
//   - "Approve content and schedule" sends the plan_hash of the emails on screen. If Claude changed the month
//     after the page loaded them, the server answers 409: the page reloads the emails and says so.
//   - Any email added or changed after her OK shows "N emails changed since your OK" and needs a fresh OK.
//   - "Ask for changes" sends her note. The month pauses; Claude redoes only the emails the note is about. Sent emails
//     stay as they are; scheduled ones the note changes are taken out of Gmail → Scheduled first (the Gmail agent,
//     "Cancel send"); the rest keep her OK and their times. The redone emails come back here for her OK.
//   - "Withdraw approval" stops any more scheduling from this month.
// After her OK: scheduling progress (first emails scheduled, follow-ups the day before, people stopped).
// Nothing here sends or schedules an email itself: the Gmail agent on her Mac does, from the approved content.
import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Info, MessageSquare, Undo2 } from 'lucide-react';
import api, { clearApiCache, errorText } from '../../../api';
import { Button, Callout, Card, Dialog, Pill, ProgressBar, fmtDate, fmtNum, fmtRel, plural, useToast } from '../../../ui';
import { MessagesGate } from '../Messages';
import { More } from '../bits';
import { fmtWindow } from '../util';
import useMonthMessages from '../useMonthMessages';
import MonthMessages from './MonthMessages';
import {
  MONTH_STATE, PERSON_STATE, anchorId, monthBlockers, monthCounts, monthFacts, monthKeyOf, monthProgress, monthStateName,
  monthTitle, monthView, rowProgress,
} from './data';

const GMAIL_CAP = 100;

/** The two facts that shape the scheduling, in plain words (shown on every month card). */
export function HowItGoes({ className }) {
  return (
    <Callout tone="info" icon={Info} title="How these emails go out" className={className}>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>First emails are scheduled in your Gmail ahead of their day.</li>
        <li>
          Each follow-up is a reply in the same email thread, so it is written and scheduled the day before it is due,
          word for word as you see it here. Nobody who replies, bounces or says no gets another.
        </li>
        <li>Gmail holds about {GMAIL_CAP} scheduled emails at a time, so the Gmail agent tops up every weekday.</li>
      </ul>
    </Callout>
  );
}

/** "First emails: 48 of 60 scheduled · Follow-ups: … · 3 stopped" with a bar, and each person's state. */
function Progress({ prog, perPerson }) {
  const [showAll, setShowAll] = useState(false);
  if (!prog) return null;
  const { firstTotal, firstDone, firstSent, stoppedPeople, stoppedEmails, gmailNow, failed } = prog;
  const people = perPerson || [];
  const shown = showAll ? people : people.slice(0, 24);
  return (
    <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 sm:p-4">
      <h4 className="text-[16px] font-semibold text-slate-900">Scheduling progress</h4>
      <ProgressBar value={firstDone} max={firstTotal} label="First emails scheduled in Gmail" tone="green" />
      <p className="text-[15px] text-slate-700">
        First emails: {firstTotal === null || firstDone === null ? 'not available yet' : `${fmtNum(firstDone)} of ${fmtNum(firstTotal)} scheduled`}
        {firstSent ? ` (${fmtNum(firstSent)} sent so far)` : ''}
        {' · '}Follow-ups: scheduled the day before each is due
        {stoppedPeople !== null && stoppedPeople !== undefined
          ? ` · ${fmtNum(stoppedPeople)} stopped (replied / bounced)`
          : stoppedEmails ? ` · ${plural(stoppedEmails, 'email')} stopped (replied / bounced)` : ''}
      </p>
      {failed > 0 && (
        <p className="text-sm font-medium text-amber-800">
          {plural(failed, 'email', 'emails')} could not be scheduled exactly as approved. Claude left {failed === 1 ? 'it' : 'them'} and reported why.
        </p>
      )}
      {gmailNow !== null && gmailNow !== undefined && (
        <p className="text-sm text-slate-600">Gmail Scheduled now: {fmtNum(gmailNow)} of about {GMAIL_CAP}.</p>
      )}
      {people.length > 0 && (
        <More summary={`Where each person stands (${fmtNum(people.length)})`}>
          <ul className="flex flex-wrap gap-1.5" aria-label="Where each person stands">
            {shown.map((p) => {
              const w = PERSON_STATE[p.state] || PERSON_STATE.waiting;
              return (
                <li key={p.row}>
                  <Pill tone={w.tone} title={`${p.company}: ${w.name}`}>{p.company}: {w.name}</Pill>
                </li>
              );
            })}
          </ul>
          {people.length > shown.length && (
            <Button variant="link" size="sm" onClick={() => setShowAll(true)}>Show all {fmtNum(people.length)}</Button>
          )}
        </More>
      )}
    </div>
  );
}

function ConfirmApprove({ open, onClose, onYes, busy, title, counts }) {
  return (
    <Dialog open={open} onClose={onClose} title="Approve these emails and schedule them?" width="max-w-lg"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button icon={CheckCircle2} loading={busy} onClick={onYes}>Yes, approve and schedule</Button>
        </>
      )}>
      <p className="font-semibold text-slate-900">{title}</p>
      <p className="mt-1">
        {counts.emails !== null ? `${plural(counts.emails, 'email')}` : 'The emails'}
        {counts.people !== null ? ` to ${plural(counts.people, 'person', 'people')}` : ''}, exactly as you saw them.
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5">
        <li>The Gmail agent schedules the first emails in your Gmail ahead of their day.</li>
        <li>Each follow-up is scheduled the day before it is due, word for word, and only if that person has not replied, bounced or said no.</li>
        <li>If Claude changes any email after this, it comes back here for a fresh OK before it can be scheduled.</li>
      </ul>
    </Dialog>
  );
}

function ConfirmWithdraw({ open, onClose, onYes, busy }) {
  return (
    <Dialog open={open} onClose={onClose} title="Withdraw your OK?"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Keep my OK</Button>
          <Button variant="accent" icon={Undo2} loading={busy} onClick={onYes}>Withdraw approval</Button>
        </>
      )}>
      <p>The Gmail agent stops scheduling emails from this month.</p>
      <p className="mt-2">
        Emails already in Gmail → Scheduled stay there. To stop or change some of them, use “Ask for changes” and say which:
        the Gmail agent takes those out of Scheduled on its next weekday run.
      </p>
    </Dialog>
  );
}

/**
 * row: a list row of GET /api/marketing/campaign-months · proposals: normProposals() · focus: opened from a link
 * onChanged(): reload the list after a change.
 */
export default function MonthCard({ row, proposals, focus = false, onChanged, today }) {
  const key = monthKeyOf(row);
  const toast = useToast();
  const msgs = useMonthMessages(key, { startOpen: focus });
  const proposal = proposals.find((c) => c.key === String(row.campaign || '')) || null;
  const title = monthTitle(row, proposals);
  const blk = monthBlockers(row);
  const view = useMemo(() => (msgs.data ? monthView(msgs.data, { proposal }) : null), [msgs.data, proposal]);
  // Facts from the full month when it is loaded (it has the hashes), else from the list row.
  const facts = monthFacts(msgs.data || row);
  const pill = MONTH_STATE[facts.state] || MONTH_STATE.waiting;
  const counts = view ? { ...monthCounts(row), ...view.totals, from: view.perDay[0]?.date || null, to: view.perDay[view.perDay.length - 1]?.date || null } : monthCounts(row);
  const prog = view ? monthProgress(view) : rowProgress(row);
  const showProgress = facts.okBefore || facts.state === 'approved' || (prog && (prog.firstDone > 0 || prog.stoppedPeople > 0 || prog.stoppedEmails > 0));

  const [busy, setBusy] = useState('');
  const [stale, setStale] = useState(false);
  const [confirm, setConfirm] = useState('');   // 'approve' | 'withdraw' | ''
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const noteId = useId();

  // The list says the month changed after the emails on screen were loaded: load them again before she approves.
  useEffect(() => {
    const newer = (a, b) => a && b && new Date(a).getTime() > new Date(b).getTime();
    if (msgs.data && (newer(row.updated_at, msgs.data.updated_at) || (row.plan_hash && msgs.data.plan_hash && row.plan_hash !== msgs.data.plan_hash))) msgs.reload();
  }, [row.updated_at, row.plan_hash, msgs.data?.updated_at, msgs.data?.plan_hash]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (path, body, okMessage) => {
    setBusy(path);
    try {
      await api.post(`/marketing/campaign-months/${encodeURIComponent(key)}/${path}`, body || {});
      setStale(false);
      toast(okMessage, { ms: 5000 });
      return true;
    } catch (e) {
      if (e.response?.status === 409) {
        // Claude changed the month after this page loaded it: reload and make her look again.
        setStale(true);
        toast('These emails changed since you opened them. They have been loaded again: please check them before approving.', { tone: 'error', ms: 7000 });
      } else {
        toast(errorText(e), { tone: 'error' });
      }
      return false;
    } finally {
      setBusy('');
      clearApiCache('/marketing/campaign-months');
      msgs.reload();
      onChanged?.();
    }
  };

  // The hash sent is the one of the emails this page loaded and showed (never a fresh one).
  const approve = async () => {
    if (!msgs.data?.plan_hash) return;
    await act('approve', { hash: msgs.data.plan_hash }, 'Approved. The Gmail agent will schedule exactly these emails, starting on its next weekday run.');
    setConfirm('');
  };
  const withdraw = async () => {
    const ok = await act('unapprove', {}, 'Approval withdrawn. Nothing more from this month will be scheduled.');
    if (ok) setConfirm('');
  };
  const sendChanges = async () => {
    const ok = await act('changes', { note: note.trim().slice(0, 2000) }, 'Sent to Claude. Nothing new is scheduled from this month until the redone emails come back here for your OK.');
    if (ok) { setAsking(false); setNote(''); }
  };

  const loaded = !!view;
  const canApprove = loaded && (facts.state === 'waiting' || facts.state === 'changed' || facts.state === 'changes') && view.items.length > 0;
  const canWithdraw = facts.state === 'approved' || facts.state === 'changed';
  const actions = (
    <>
      {canApprove && (
        <Button icon={CheckCircle2} disabled={!!busy || !msgs.data?.plan_hash || msgs.refreshing} loading={busy === 'approve'}
          onClick={() => setConfirm('approve')}>
          Approve content and schedule
        </Button>
      )}
      {loaded && (
        <Button variant="secondary" size="sm" icon={MessageSquare} aria-expanded={asking} onClick={() => setAsking((v) => !v)}>
          Ask for changes
        </Button>
      )}
      {canWithdraw && (
        <Button variant="secondary" size="sm" icon={Undo2} disabled={!!busy} loading={busy === 'unapprove'} onClick={() => setConfirm('withdraw')}>
          Withdraw approval
        </Button>
      )}
    </>
  );

  const countBits = [
    counts.emails !== null ? plural(counts.emails, 'email') : null,
    counts.people !== null ? `to ${plural(counts.people, 'person', 'people')}` : null,
  ].filter(Boolean).join(' ');
  const splitBits = [
    counts.first !== null ? `${fmtNum(counts.first)} first ${counts.first === 1 ? 'email' : 'emails'}` : null,
    counts.followup !== null ? `${fmtNum(counts.followup)} follow-up${counts.followup === 1 ? '' : 's'}` : null,
    counts.days !== null ? `${plural(counts.days, 'send day')}` : null,
    counts.from ? fmtWindow(counts.from, counts.to || counts.from) : null,
  ].filter(Boolean);

  return (
    <Card id={anchorId('month', key)} className="scroll-mt-24" tone={pill.card}
      title={title}
      what={proposal && proposal.name !== proposal.short ? proposal.name : (msgs.data?.plan?.campaign_name || undefined)}
      actions={actions}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={pill.tone} icon={facts.needsYou ? AlertTriangle : facts.state === 'approved' ? CheckCircle2 : MessageSquare}>
            {monthStateName(facts)}
          </Pill>
          {row.updated_at && (
            <span className="text-sm text-slate-500" title={fmtDate(row.updated_at, { time: true })}>
              Prepared {fmtRel(row.updated_at)}
            </span>
          )}
        </div>

        <p className="text-[15px] text-slate-700">
          {countBits || 'How many emails: not available yet'}
          {splitBits.length > 0 && <span className="text-slate-500"> · {splitBits.join(' · ')}</span>}
        </p>

        {facts.state === 'approved' && (
          <p className="text-[15px] text-emerald-800">
            Approved{row.approved_at ? ` on ${fmtDate(row.approved_at, { time: true })}` : ''}. The Gmail agent schedules exactly what you approved.
          </p>
        )}
        {facts.state === 'changed' && (
          <Callout tone="attention" title={`${plural(facts.changed, 'email was', 'emails were')} added or changed after your OK`}>
            Those emails wait until you approve again. The rest of the month goes on as approved.
            {!loaded && ' Show the emails to see which ones changed.'}
          </Callout>
        )}
        {facts.state === 'changes' && (
          <Callout tone="warn" title={`You asked for changes${row.change_at ? ` on ${fmtDate(row.change_at, { time: true })}` : ''}`}>
            {row.change_note ? <span className="whitespace-pre-wrap">&ldquo;{row.change_note}&rdquo;</span> : null}
            <span className="mt-1 block">
              Claude redoes the emails your note is about; they come back here for your OK. Nothing new is scheduled from
              this month meanwhile. Emails your note does not change keep your OK and their times.
            </span>
          </Callout>
        )}
        {stale && (
          <Callout tone="attention" title="These emails changed while you were looking">
            Claude changed them after this page loaded, so your OK was not saved. The new version is below: please read it again
            before approving.
          </Callout>
        )}

        {showProgress && <Progress prog={prog} perPerson={view ? prog.perPerson : null} />}

        {asking && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
            <label htmlFor={noteId} className="text-[15px] font-semibold text-slate-800">What should change?</label>
            <p className="text-sm text-slate-500">
              Claude redoes only the emails your note is about. Emails already sent stay as they are; any already in Gmail →
              Scheduled that your note changes are taken out of Scheduled first. The rest keep your OK and their times.
            </p>
            <textarea id={noteId} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
              placeholder="For example: use the finned heater photo for the dryer makers, make the second email shorter"
              className="mt-2 w-full rounded-xl border border-slate-300 bg-white p-3 text-base text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
            <div className="mt-2 flex flex-wrap gap-2">
              <Button icon={MessageSquare} disabled={!!busy || !note.trim()} loading={busy === 'changes'} onClick={sendChanges}>Send to Claude</Button>
              <Button variant="ghost" onClick={() => { setAsking(false); setNote(''); }}>Cancel</Button>
            </div>
          </div>
        )}

        {!view && blk.count > 0 && (
          <p className="flex items-center gap-1.5 text-[15px] font-medium text-amber-800">
            <AlertTriangle size={16} aria-hidden="true" className="shrink-0" />
            {blk.count === 1 ? '1 thing blocks some emails' : `${fmtNum(blk.count)} things block some emails`}
            {blk.leftOut ? ` (${plural(blk.leftOut, 'email')} left out)` : ''}. Show the emails to see what.
          </p>
        )}

        {view && view.blockers.length > 0 && (
          <Callout tone="warn" title="Some emails cannot go yet">
            <ul className="mt-1 list-disc space-y-1 pl-5">{view.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </Callout>
        )}

        <HowItGoes />

        <MessagesGate msgs={msgs} compact={false} buttonLabel="Show the emails"
          what={facts.needsYou ? 'Read the emails first: the Approve button appears once they are on screen.' : undefined}
          blurb="Opens every email of this month, word for word, for each person, with its day and time. It loads once for this visit."
          loadingLabel="Loading every email of this month…"
          missingTitle="These emails are not available"
          missingText="This month is not on the server any more, or its emails could not be read. Refresh the page."
          errorTitle="Could not load the emails">
          {() => (
            <>
              <MonthMessages view={view} today={today} onReload={msgs.reload} reloading={msgs.refreshing} />
              {canApprove && (
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
                  <FileText size={18} aria-hidden="true" className="shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 text-[15px] text-slate-700">Read them all? Your OK is for exactly these emails.</span>
                  <Button icon={CheckCircle2} disabled={!!busy || msgs.refreshing} onClick={() => setConfirm('approve')}>Approve content and schedule</Button>
                </div>
              )}
            </>
          )}
        </MessagesGate>
      </div>

      <ConfirmApprove open={confirm === 'approve'} onClose={() => setConfirm('')} onYes={approve} busy={busy === 'approve'}
        title={title} counts={counts} />
      <ConfirmWithdraw open={confirm === 'withdraw'} onClose={() => setConfirm('')} onYes={withdraw} busy={busy === 'unapprove'} />
    </Card>
  );
}
