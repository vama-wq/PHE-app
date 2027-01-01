// Today → "Your requests to Claude": what she asked Claude to do from the dashboard, open ones
// first, then the last 14 days. Cancel while it waits; follow-up buttons such as "Use this email".
import { useState } from 'react';
import { Bot, ExternalLink, RotateCcw } from 'lucide-react';
import { Button, Card, Empty, ErrorBox, Loading, fmtNum } from '../ui';
import useRequests, { isOpen } from './useRequests';
import { useAsk } from './AskClaude';
import { followUpsFor } from './actionsUi';
import { AgentLine, RequestStatus, useCancel, whenWords } from './RequestBits';

const FIRST = 8;
const at = (r) => new Date(r.requested_at || r.updated_at || 0).getTime() || 0;
const newestFirst = (a, b) => at(b) - at(a);

function safeUrl(u) {
  try {
    const url = new URL(String(u));
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch { return null; }
}

function Item({ req, onAsk, onCancel }) {
  const follow = onAsk ? followUpsFor(req) : [];
  const src = safeUrl(req.proposal?.source_url);
  const times = [
    req.requested_at && `Asked ${whenWords(req.requested_at)}`,
    req.picked_at && `picked up ${whenWords(req.picked_at)}`,
    req.done_at && req.status !== 'cancelled' && `finished ${whenWords(req.done_at)}`,
  ].filter(Boolean).join(' · ');
  const said = {
    done: 'What Claude did',
    needs_you: 'Why Claude needs you',
    failed: 'What went wrong',
  }[req.status];
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <RequestStatus req={req} showResult={false} />
      <h3 className="mt-2 break-words text-[16px] font-semibold leading-snug text-slate-900">{req.title || 'Request to Claude'}</h3>
      {isOpen(req) && req.summary && (
        <p className="mt-1 text-[15px] leading-relaxed text-slate-700"><span className="font-semibold">Claude will: </span>{req.summary}</p>
      )}
      {said && req.result && (
        <p className="mt-1 text-[15px] leading-relaxed text-slate-700"><span className="font-semibold">{said}: </span>{req.result}</p>
      )}
      {req.status === 'cancelled' && <p className="mt-1 text-[15px] text-slate-600">You cancelled it, so Claude did not do it.</p>}
      {src && (
        <p className="mt-1 text-sm text-slate-600">
          Found on{' '}
          <a href={src.href} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center gap-1 font-medium text-navy-600 underline-offset-2 hover:underline">
            {src.hostname} <ExternalLink size={14} aria-hidden="true" />
          </a>
        </p>
      )}
      {times && <p className="mt-1 text-sm text-slate-500">{times}</p>}
      {(req.status === 'waiting' || follow.length > 0 || (onAsk && ['needs_you', 'failed'].includes(req.status))) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {follow.map((f) => (
            <Button key={f.label} size="sm" icon={Bot}
              onClick={() => onAsk({ action: f.action, target: f.target || req.target, preset: f.preset, context: f.context })}>
              {f.label}
            </Button>
          ))}
          {onAsk && ['needs_you', 'failed'].includes(req.status) && (
            <Button size="sm" variant="secondary" icon={RotateCcw} aria-label={`Ask again: ${req.title || 'this request'}`}
              onClick={() => onAsk({ action: req.action, target: req.target, preset: req.inputs, name: req.title })}>
              Ask again
            </Button>
          )}
          {req.status === 'waiting' && (
            <Button size="sm" variant="secondary" onClick={() => onCancel(req)} aria-label={`Cancel: ${req.title || 'this request'}`}>
              Cancel
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export default function RequestsPanel() {
  const r = useRequests();
  const ask = useAsk();
  const cancel = useCancel();
  const [all, setAll] = useState(false);
  const canAsk = r.ready && ask ? ask : null;

  const open = r.requests.filter(isOpen).sort(newestFirst);
  const past = r.requests.filter((q) => !isOpen(q)).sort(newestFirst);
  const pastShown = all ? past : past.slice(0, FIRST);
  const notOnServer = r.error?.response?.status === 404;

  return (
    <Card footer={<AgentLine agent={r.agent} />}>
      {r.loading ? <Loading label="Loading your requests…" rows={3} /> : notOnServer ? (
        <Empty icon={Bot} title="Not switched on yet">
          Asking Claude from the dashboard starts after the next update of the app.
        </Empty>
      ) : r.error && !r.requests.length ? (
        <ErrorBox error={r.error} onRetry={r.reload} title="Could not load your requests to Claude" />
      ) : !r.requests.length ? (
        <Empty icon={Bot} title="You have not asked Claude for anything yet">
          Lines marked &ldquo;Claude can do this&rdquo; under Needs you today have a button. Press it, check what Claude will do,
          and say yes. Your requests show here with what Claude did.
        </Empty>
      ) : (
        <div className="space-y-6">
          <div>
            <h3 className="text-[15px] font-semibold text-slate-800">
              Waiting or in progress <span className="tabular font-normal text-slate-500">({fmtNum(open.length)})</span>
            </h3>
            {open.length ? (
              <ul className="mt-3 divide-y divide-slate-100">
                {open.map((q) => <Item key={q.id} req={q} onAsk={canAsk} onCancel={cancel} />)}
              </ul>
            ) : (
              <p className="mt-1 text-[15px] text-slate-500">Nothing waiting. Claude has picked up everything you asked.</p>
            )}
          </div>
          {past.length > 0 && (
            <div className="border-t border-slate-100 pt-4">
              <h3 className="text-[15px] font-semibold text-slate-800">
                Last 14 days <span className="tabular font-normal text-slate-500">({fmtNum(past.length)})</span>
              </h3>
              <ul className="mt-3 divide-y divide-slate-100">
                {pastShown.map((q) => <Item key={q.id} req={q} onAsk={canAsk} onCancel={cancel} />)}
              </ul>
              {past.length > FIRST && (
                <Button variant="link" size="sm" className="mt-2" onClick={() => setAll((v) => !v)}>
                  {all ? 'Show fewer' : `Show all ${fmtNum(past.length)}`}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
