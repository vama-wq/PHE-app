// Small pieces for "Ask Claude to do this": the status chip, the action buttons on a row or a
// line, the "Claude can do this" / "Only you" label, and the line that says when Claude last checked.
import { AlertTriangle, Bot, CheckCircle2, Clock, Hand, Loader2, User, XCircle } from 'lucide-react';
import { errorText } from '../api';
import { Button, Pill, cx, fmtDate, useNow, useToast } from '../ui';
import { fmtTime, istDay } from '../pages/today/time';
import useRequests, { isOpen } from './useRequests';
import { useAsk } from './AskClaude';
import { followUpsFor, inHelperHours, missedChecks } from './actionsUi';

const Spin = ({ className, ...p }) => <Loader2 {...p} className={cx(className, 'animate-spin motion-reduce:animate-none')} />;

/** '2:10 pm' today, otherwise '31 Dec, 2:10 pm'. */
export function whenWords(value) {
  if (!value) return '';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return istDay(value) === today ? fmtTime(value) : fmtDate(value, { time: true, year: false, fallback: '' });
}

export const STATUS = {
  waiting: { tone: 'sky', icon: Clock, name: 'Waiting for Claude' },
  working: { tone: 'navy', icon: Spin, name: 'Claude is on it' },
  done: { tone: 'green', icon: CheckCircle2, name: 'Done' },
  needs_you: { tone: 'red', icon: Hand, name: 'Needs you' },
  failed: { tone: 'rose', icon: XCircle, name: 'Failed' },
  cancelled: { tone: 'gray', icon: XCircle, name: 'Cancelled' },
};

/** The chip's words: 'Waiting for Claude · asked 2:10 pm', 'Claude is on it', 'Done', … */
export function statusLabel(req) {
  const s = STATUS[req?.status] || STATUS.waiting;
  if (req?.status === 'waiting' && req.requested_at) return `${s.name} · asked ${whenWords(req.requested_at)}`;
  return s.name;
}

/**
 * Status chip with what Claude did or why not. onCancel shows a Cancel button while it waits.
 *   <RequestStatus req={req} />
 */
export function RequestStatus({ req, onCancel, cancelling, showResult = true, className }) {
  if (!req) return null;
  const s = STATUS[req.status] || STATUS.waiting;
  const result = showResult && req.result && ['done', 'needs_you', 'failed'].includes(req.status) ? req.result : '';
  return (
    <div className={cx('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <Pill tone={s.tone} icon={s.icon} title={statusLabel(req)}>{statusLabel(req)}</Pill>
      {result && <span className="min-w-0 break-words text-sm text-slate-700">{result}</span>}
      {onCancel && req.status === 'waiting' && (
        <Button variant="link" size="sm" onClick={onCancel} loading={cancelling}>Cancel</Button>
      )}
    </div>
  );
}

/** "Claude can do this" or "Only you" on a Needs-you line. */
export function WhoPill({ who }) {
  return who === 'claude'
    ? <Pill tone="violet" icon={Bot}>Claude can do this</Pill>
    : <Pill tone="slate" icon={User}>Only you</Pill>;
}

/** Cancel a waiting request, with a toast either way. */
export function useCancel() {
  const r = useRequests();
  const toast = useToast();
  return async (req) => {
    try {
      await r.cancel(req.id);
      toast('Cancelled. Claude will not do it.');
    } catch (e) {
      r.reload();
      // 409: Claude has already started or it is finished (the server says which, in plain words).
      toast(errorText(e) || 'Could not cancel it.', { tone: 'error' });
    }
  };
}

/**
 * The action buttons for one row or line, with the latest request's status.
 *   buttons: ROW_BUTTONS.kk_call (see actionsUi.js) · target: targets.kkCall(c) · name: shown in the dialog
 * Shows nothing until the server's registry has loaded, and no button whose action it does not list.
 * While a request is waiting or Claude is on it, the buttons hide and the chip shows instead.
 * stopRow: inside a clickable table row, so a press here does not also open the row.
 */
export function RowActions({ buttons, target, name, context, className, stopRow = false, size = 'sm' }) {
  const r = useRequests();
  const ask = useAsk();
  const cancel = useCancel();
  if (!r.ready || !ask || !target) return null;
  const usable = (buttons || []).filter((b) => r.actions[b.action]);
  if (!usable.length) return null;
  const latest = r.statusFor([...new Set(usable.map((b) => b.action))], target);
  const open = isOpen(latest);
  const follow = followUpsFor(latest).filter((f) => r.actions[f.action]);
  const stop = stopRow ? { onClick: (e) => e.stopPropagation(), onKeyDown: (e) => e.stopPropagation() } : {};
  const who = name ? `: ${name}` : '';
  return (
    <div className={cx('flex min-w-0 flex-col gap-2', className)} {...stop}>
      {latest && <RequestStatus req={latest} onCancel={() => cancel(latest)} />}
      {!open && (
        <div className="flex flex-wrap gap-2">
          {follow.map((f) => (
            <Button key={`f-${f.label}`} size={size} icon={Bot} aria-label={`${f.label}${who}`}
              onClick={() => ask({ action: f.action, target: f.target || target, preset: f.preset, name, context: f.context || context })}>
              {f.label}
            </Button>
          ))}
          {usable.map((b, i) => (
            <Button key={b.label} size={size} variant={follow.length ? 'secondary' : (b.variant || 'primary')}
              icon={i === 0 && !follow.length ? Bot : undefined} aria-label={`${b.label}${who}`}
              onClick={() => ask({ action: b.action, target, preset: b.preset, name, context })}>
              {b.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

const HOURS = 'every 30 minutes, 11 am–8 pm, Mon–Sat, while your Mac is on';

/** "Claude last checked at 3:30 pm · every 30 minutes, …", or a warning when the Mac seems asleep. */
export function AgentLine({ agent, className }) {
  const now = useNow(60000);
  const at = agent?.last_check_at ? new Date(agent.last_check_at) : null;
  const ok = at && !Number.isNaN(at.getTime());
  if (!ok) {
    return (
      <p className={cx('flex items-start gap-1.5 text-sm text-slate-500', className)}>
        <Clock size={14} aria-hidden="true" className="mt-[3px] shrink-0" />
        <span>Not checked yet. Claude&apos;s helper on your Mac checks {HOURS}.</span>
      </p>
    );
  }
  const late = inHelperHours(now) && missedChecks(at.getTime(), now) >= 4;
  if (late) {
    return (
      <p className={cx('flex items-start gap-1.5 text-sm font-medium text-amber-800', className)}>
        <AlertTriangle size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-amber-600" />
        <span>
          Claude last checked at {whenWords(at)}, more than 2 hours ago. Your Mac may be asleep or off, so requests wait
          until it is back. It checks {HOURS}.
        </span>
      </p>
    );
  }
  return (
    <p className={cx('flex items-start gap-1.5 text-sm text-slate-500', className)}>
      <Clock size={14} aria-hidden="true" className="mt-[3px] shrink-0" />
      <span>Claude last checked at {whenWords(at)} · {HOURS}</span>
    </p>
  );
}
