// Agent health for the Today page, from the `agents` snapshot (MARKETING_SNAPSHOTS.md).
// A timer agent is "on time" when it ran at or after its last scheduled time, as far as the
// Mac knew when it last sent figures. The check uses the snapshot's time, not "now", so a
// sleeping Mac never makes every agent look late; the page shows the Mac warning instead.
import { dayWord, fmtTime, istDay, nextRun, prevRun, toTime } from './time';
import { agentShortName } from './words';

const GRACE_MS = 60 * 60000;      // a run may start up to an hour late before we call it missed
const EARLY_MS = 2 * 60000;
const STALE_MS = 3 * 3600000;    // same as the "Your Mac may be asleep" warning

const latest = (...vals) => vals.map(toTime).filter(Boolean).sort((a, b) => b - a)[0] || null;

/**
 * → { id, name, what, schedule, mode, tone, state, stateLabel, lastRun, next, nextLabel, missedAt, offNote }
 * state: ok | due | missed | unknown (Mac quiet for 3+ hours since a run was due) | run-now | stopped.
 * tone: green (on time) | amber (due / missed / not known) | navy (run when you start it) | gray (stopped).
 */
export function agentHealth(a, { snapshotAt, now, today }) {
  const name = agentShortName(a);
  const lastRun = latest(a.last_run_at, a.last_session_started_at);
  const base = {
    id: a.id, name, fullName: a.name, what: a.what, schedule: a.schedule_human, mode: a.mode,
    lastRun, lastActivity: toTime(a.last_session_activity_at), offNote: a.off_note, runs7: a.runs_last_7_days,
    next: null, nextLabel: '', missedAt: null,
  };
  if (a.mode === 'off') {
    const word = /cancel/i.test(`${a.off_note} ${a.name}`) ? 'Cancelled' : /pause/i.test(`${a.off_note}`) || a.id === 'phe-instagram-growth' ? 'Paused' : 'Off';
    return { ...base, tone: 'gray', state: 'stopped', stateLabel: word };
  }
  if (a.mode === 'run-now' || !a.cron) {
    return { ...base, tone: 'navy', state: 'run-now', stateLabel: 'Runs when you start it' };
  }
  const snapMs = toTime(snapshotAt)?.getTime() ?? now;
  const ref = Math.min(now, snapMs);
  const prev = prevRun(a.cron, ref);
  const next = nextRun(a.cron, now);
  const nextLabel = next ? `${dayWord(istDay(next), today)}, ${fmtTime(next)}` : '';
  // The Mac has been quiet for hours and a run was due since: we cannot know whether it ran.
  const stale = now - snapMs > STALE_MS;
  const unknown = (due) => ({ ...base, tone: 'amber', state: 'unknown', stateLabel: `Not known: due at ${fmtTime(due)}, but your Mac has sent nothing since`, next, nextLabel });
  const latestDue = prevRun(a.cron, now);
  if (stale && latestDue && latestDue.getTime() > snapMs) return unknown(latestDue);
  if (!prev) return { ...base, tone: 'green', state: 'ok', stateLabel: 'On', next, nextLabel };
  const ranSincePrev = lastRun && lastRun.getTime() >= prev.getTime() - EARLY_MS;
  if (ranSincePrev) return { ...base, tone: 'green', state: 'ok', stateLabel: 'On time', next, nextLabel };
  if (ref - prev.getTime() <= GRACE_MS) {
    if (stale) return unknown(prev);
    return { ...base, tone: 'amber', state: 'due', stateLabel: `Due at ${fmtTime(prev)}, starting soon`, next, nextLabel, missedAt: prev };
  }
  if (!lastRun) return { ...base, tone: 'amber', state: 'missed', stateLabel: 'Has not run yet', next, nextLabel, missedAt: prev };
  const when = istDay(prev) === today ? fmtTime(prev) : `${dayWord(istDay(prev), today)} ${fmtTime(prev)}`;
  return { ...base, tone: 'amber', state: 'missed', stateLabel: `Missed the ${when} run`, next, nextLabel, missedAt: prev };
}

/** All agents with health, in the snapshot's order (timer, then run-now, then off). */
export function agentsHealth(snap, { now, today }) {
  const list = snap?.data?.agents;
  if (!Array.isArray(list)) return null;
  return list.map((a) => agentHealth(a, { snapshotAt: snap.updated_at, now, today }));
}
