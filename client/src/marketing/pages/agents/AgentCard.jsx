// One agent: a card on the Agents page, and the Details drawer behind it.
import {
  AlertTriangle, ArrowRight, CalendarClock, ChevronRight, Clock, History, PackageOpen, ShieldCheck,
} from 'lucide-react';
import {
  Button, Card, CopyButton, Drawer, KeyValue, Pill, cx, fmtDate, fmtRel, plural, toDate,
} from '../../ui';
import {
  agentIcon, agentResults, agentWhat, modePill, plainAgentName,
} from './agentWords';
import { describeCron, fmtWhen, nextRun, prevRun, runsBetween } from './cron';

const HOUR = 3600000;

/** When the timer says it should have run, if the snapshot shows it has not run since. null = all fine / can't tell. */
export function missedRun(agent, snapshotAt) {
  if (agent?.mode !== 'timer' || !agent.cron) return null;
  const at = toDate(snapshotAt);
  if (!at) return null;
  const due = prevRun(agent.cron, at);
  if (!due) return null;
  if (at.getTime() - due.getTime() < HOUR) return null;          // too soon to tell: runs often start a few minutes late
  const last = toDate(agent.last_run_at);
  if (last && last.getTime() >= due.getTime() - 15 * 60000) return null;
  return due;
}

export const scheduleWords = (agent) => agent.schedule_human || describeCron(agent.cron) || 'not available yet';

/** "today at 5:10 pm (in 4 hours)" for timers; a plain sentence for the others. */
function nextWords(agent, now) {
  if (agent.mode === 'run-now') return { text: 'Only when you press Run now', soft: true };
  if (agent.mode !== 'timer') return { text: agent.off_note ? `Will not run. ${agent.off_note}.` : 'Will not run.', soft: true };
  const n = nextRun(agent.cron, now);
  if (!n) return { text: 'not available yet', soft: true };
  return { text: fmtWhen(n, now), rel: relExtra(n, now), date: n };
}

/** '(in 4 hours)' style extra, left out when the day word already says it ("tomorrow at 11 am"). */
export function relExtra(date, now) {
  const rel = fmtRel(date, { now });
  return ['today', 'tomorrow', 'yesterday'].includes(rel) ? null : rel;
}

function Row({ icon: Icon, label, children, className }) {
  return (
    <div className={cx('flex items-start gap-3', className)}>
      <Icon size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-slate-500">{label}</div>
        <div className="text-[15px] leading-snug text-slate-900">{children}</div>
      </div>
    </div>
  );
}

function lastRunWords(agent, now) {
  if (!agent.last_run_at) return 'Has not run yet';
  return fmtRel(agent.last_run_at, { now });
}

export function AgentCard({ agent, now, snapshotAt, onDetails }) {
  const Icon = agentIcon(agent.id);
  const pill = modePill(agent);
  const next = nextWords(agent, now);
  const missed = missedRun(agent, snapshotAt);
  const results = agentResults(agent.id);
  const off = agent.mode === 'off';
  const what = agentWhat(agent);

  return (
    <Card id={`agent-${agent.id}`} tone={missed ? 'warn' : (off ? 'muted' : 'default')} className="flex h-full scroll-mt-24 flex-col"
      bodyClassName="flex-1"
      title={(
        <span className="inline-flex items-center gap-2.5">
          <span className={cx('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
            off ? 'bg-slate-200 text-slate-500' : 'bg-navy-50 text-navy')}>
            <Icon size={19} aria-hidden="true" />
          </span>
          <span>{plainAgentName(agent)}</span>
        </span>
      )}
      actions={<Pill tone={pill.tone} icon={pill.icon} title={pill.what}>{pill.label}</Pill>}
      footer={(
        <div className="flex flex-wrap items-center gap-2">
          {results && !off && (
            <Button to={results.to} variant="secondary" size="sm" iconRight={ArrowRight}>{results.label}</Button>
          )}
          <Button variant="ghost" size="sm" iconRight={ChevronRight} onClick={() => onDetails(agent.id)}
            aria-label={`Details for ${plainAgentName(agent)}`}>
            Details
          </Button>
        </div>
      )}>
      <div className="space-y-4">
        {what && <p className="text-[15px] leading-relaxed text-slate-700">{what}</p>}

        {missed && (
          <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-[15px] text-amber-900 ring-1 ring-inset ring-amber-200">
            <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" />
            <span>
              It may have missed its run {fmtWhen(missed, now)}: the last run was {lastRunWords(agent, now)}.
              Your Mac may have been asleep. Press Run now if you need it today.
            </span>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Row icon={CalendarClock} label="When it runs">{scheduleWords(agent)}</Row>
          <Row icon={Clock} label="Next run">
            <span className={next.soft ? 'text-slate-600' : 'font-semibold text-navy'}>{next.text}</span>
            {next.rel && <span className="text-slate-500"> ({next.rel})</span>}
          </Row>
          <Row icon={History} label="Last run">
            <span title={agent.last_run_at ? fmtDate(agent.last_run_at, { time: true }) : undefined}>{lastRunWords(agent, now)}</span>
            {!off && Number.isFinite(agent.runs_last_7_days) && (
              <span className="text-slate-500"> · {plural(agent.runs_last_7_days, 'run')} in the last 7 days</span>
            )}
          </Row>
          <Row icon={PackageOpen} label="Where its work goes">{agent.produces || 'not available yet'}</Row>
        </div>

        {agent.never && (
          <div className="flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-[15px] text-emerald-900 ring-1 ring-inset ring-emerald-200">
            <ShieldCheck size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-600" />
            <span><span className="font-semibold">What it never does: </span>{agent.never}</span>
          </div>
        )}

        {agent.name && (
          <p className="text-sm text-slate-500">
            <span className="font-medium">In the Claude app: </span>{agent.name}
          </p>
        )}
      </div>
    </Card>
  );
}

export function AgentDrawer({ agent, now, snapshotAt, onClose }) {
  const open = !!agent;
  const a = agent || {};
  const pill = agent ? modePill(a) : null;
  const upcoming = agent && a.mode === 'timer' ? runsBetween(a.cron, now, now + 8 * 24 * HOUR, 5) : [];
  const missed = agent ? missedRun(a, snapshotAt) : null;
  const results = agent ? agentResults(a.id) : null;

  return (
    <Drawer open={open} onClose={onClose} title={agent ? plainAgentName(a) : ''}
      subtitle={pill ? `${pill.label} · ${scheduleWords(a)}` : undefined}
      footer={agent && (
        <div className="flex flex-wrap gap-2">
          {results && a.mode !== 'off' && <Button to={results.to} variant="secondary" size="sm" iconRight={ArrowRight}>{results.label}</Button>}
          <Button variant="primary" size="sm" onClick={onClose}>Close</Button>
        </div>
      )}>
      {agent && (
        <div className="space-y-6">
          {agentWhat(a) && <p className="text-[16px] leading-relaxed text-slate-700">{agentWhat(a)}</p>}

          {pill && (
            <div className="flex items-start gap-2">
              <Pill tone={pill.tone} icon={pill.icon}>{pill.label}</Pill>
              <span className="text-[15px] text-slate-600">{pill.what}</span>
            </div>
          )}

          {missed && (
            <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-[15px] text-amber-900 ring-1 ring-inset ring-amber-200">
              <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" />
              <span>It was due {fmtWhen(missed, now)} and has not run since. Your Mac may have been asleep or the Claude app closed.</span>
            </div>
          )}

          <KeyValue items={[
            ['When it runs', scheduleWords(a)],
            ['Next runs', a.mode === 'timer'
              ? (upcoming.length
                ? (
                  <ul className="space-y-0.5">
                    {upcoming.map((d) => (
                      <li key={d.getTime()}>
                        {fmtWhen(d, now)}
                        {relExtra(d, now) && <span className="text-slate-500"> ({relExtra(d, now)})</span>}
                      </li>
                    ))}
                  </ul>
                )
                : 'not available yet')
              : (a.mode === 'run-now' ? 'Only when you press Run now' : 'Will not run')],
            ['Why it is off', a.mode === 'off' ? (a.off_note || 'Switched off.') : null],
            ['Last run', a.last_run_at ? `${fmtDate(a.last_run_at, { time: true })} (${fmtRel(a.last_run_at, { now })})` : 'Has not run yet'],
            ['Last activity', a.last_session_activity_at
              ? `${fmtDate(a.last_session_activity_at, { time: true })} (${fmtRel(a.last_session_activity_at, { now })})` : null],
            ['Runs in the last 7 days', Number.isFinite(a.runs_last_7_days) ? plural(a.runs_last_7_days, 'run') : null],
            ['Where its work goes', a.produces || 'not available yet'],
            ['What it never does', a.never],
          ]} />

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="text-sm font-semibold text-slate-700">Name in the Claude app</div>
            <p className="mt-1 break-words text-[15px] text-slate-900">{a.name || 'not available yet'}</p>
            {a.name && <CopyButton text={a.name} label="Copy the name" className="mt-3" />}
            {a.mode === 'off' ? (
              <p className="mt-3 text-sm text-slate-500">
                It is switched off on purpose. Ask in a chat with Claude before turning it back on.
              </p>
            ) : (
              <p className="mt-3 text-sm text-slate-500">
                To start it now: Claude app → Scheduled → this task → Run now.
                {a.mode === 'timer' && a.cron && (
                  <> Its timer setting is <code className="rounded bg-white px-1 py-0.5 text-[13px] text-slate-700 ring-1 ring-slate-200">{a.cron}</code> (India time).</>
                )}
              </p>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}
