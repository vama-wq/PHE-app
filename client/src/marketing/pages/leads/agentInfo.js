// When an agent runs and when it last ran: the live figures from the `agents` snapshot
// (Mac), or the usual timing written in labels.js when the snapshot is not there.
import { AGENTS } from '../../labels';
import { snapData } from './data';

/** agentLine(items, 'phe-enquiries') → { schedule: 'Every day at 11:10 am and 5:10 pm', last_run_at } */
export function agentLine(items, id) {
  const live = (snapData(items?.agents)?.agents || []).find((a) => a.id === id);
  return {
    schedule: live?.schedule_human || AGENTS[id]?.when || 'on its usual timer',
    last_run_at: live?.last_run_at || live?.last_session_started_at || null,
    name: AGENTS[id]?.name || live?.name || id,
  };
}
