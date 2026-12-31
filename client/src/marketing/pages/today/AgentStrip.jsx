// A compact strip of agent states on Today. Every chip goes to the Agents page.
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { Freshness, InfoTip, cx, fmtRel } from '../../ui';
import { fmtTime } from './time';

const DOT = { green: 'bg-emerald-500', amber: 'bg-amber-500', navy: 'bg-navy-400', gray: 'bg-slate-300' };
// Chips that need a look come first, so on a phone they are visible without scrolling sideways.
const TONE_ORDER = { amber: 0, green: 1, navy: 2, gray: 3 };

/** Counts for the strip's summary: [{ tone, text }]. */
export function agentCounts(agents) {
  if (!agents) return [];
  const c = (s) => agents.filter((a) => a.state === s).length;
  const out = [];
  if (c('ok')) out.push({ tone: 'green', text: `${c('ok')} on time` });
  if (c('due')) out.push({ tone: 'amber', text: `${c('due')} starting soon` });
  if (c('missed')) out.push({ tone: 'amber', text: `${c('missed')} missed ${c('missed') === 1 ? 'its' : 'their'} last run` });
  if (c('unknown')) out.push({ tone: 'amber', text: `${c('unknown')} not known (your Mac sent nothing new)` });
  if (c('run-now')) out.push({ tone: 'navy', text: `${c('run-now')} run when you start them` });
  if (c('stopped')) out.push({ tone: 'gray', text: `${c('stopped')} stopped` });
  return out;
}

function shortState(a, now) {
  if (a.state === 'ok') return a.lastRun ? `ran ${fmtRel(a.lastRun, { now })}` : 'on';
  if (a.state === 'due') return 'starting soon';
  if (a.state === 'missed') return a.missedAt ? `missed ${fmtTime(a.missedAt)}` : 'has not run';
  if (a.state === 'unknown') return 'not known';
  if (a.state === 'run-now') return 'when you start it';
  return a.stateLabel;
}

export default function AgentStrip({ agents, updatedAt, now, error }) {
  const counts = agentCounts(agents);
  const needsLook = (agents || []).some((a) => a.tone === 'amber');
  return (
    <div className={cx('rounded-2xl border bg-white p-4 shadow-sm sm:p-5', needsLook ? 'border-amber-300' : 'border-slate-200')}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-slate-700" aria-label="Agents in short">
          {counts.map((c) => (
            <li key={c.text} className="inline-flex items-center gap-1.5">
              <span className={cx('h-2.5 w-2.5 rounded-full', DOT[c.tone])} aria-hidden="true" />{c.text}
            </li>
          ))}
          <li>
            <InfoTip title="Agent colours">
              Green ran at its last planned time. Amber needs a look: it is due now, missed a run, or we cannot tell
              because your Mac has sent nothing new (usually it was asleep). Blue runs only when you start it. Grey is
              stopped on purpose.
            </InfoTip>
          </li>
        </ul>
        <Link to="/agents" className="inline-flex min-h-[44px] items-center gap-0.5 text-[15px] font-semibold text-navy-600 hover:underline">
          See all agents <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      {agents ? (
        <div className="-mx-4 mt-2 overflow-x-auto px-4 scrollbar-thin sm:mx-0 sm:px-0">
          <ul className="flex gap-2 pb-1 sm:flex-wrap">
            {[...agents].sort((x, y) => (TONE_ORDER[x.tone] ?? 9) - (TONE_ORDER[y.tone] ?? 9)).map((a) => (
              <li key={a.id} className="shrink-0">
                <Link to="/agents" title={`${a.fullName || a.name}: ${a.stateLabel}`}
                  className={cx('inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-full border px-3 text-sm transition hover:border-navy-300 hover:bg-navy-50/40',
                    a.tone === 'amber' ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white')}>
                  <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', DOT[a.tone] || DOT.gray)} aria-hidden="true" />
                  <span className="font-semibold text-slate-800">{a.name}</span>
                  <span className="text-slate-500">{shortState(a, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-2 text-[15px] text-slate-500">
          {error ? 'Could not load the agent list from your Mac.' : 'Not available yet: the agent list from your Mac has not arrived.'}
        </p>
      )}
      <Freshness at={updatedAt} className="mt-2" />
    </div>
  );
}
