// The confirm box behind every "Ask Claude to do this" button: what it is about, the few things
// Claude needs to know (from the server's registry), and the server's own words for what Claude
// will do ("Claude will: …"), worked out again each time an answer changes. "Yes, ask Claude"
// works only when those words match the answers on screen, because pressing it is her yes for
// exactly that. Nothing is sent to anyone: the request waits for the helper on her Mac.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bot, Clock, Loader2 } from 'lucide-react';
import { errorText } from '../api';
import { Button, Callout, Dialog, cx, fmtDate, useToast } from '../ui';
import useRequests from './useRequests';
import { inputShown, visibleInputs } from './actionsUi';
import { addDays, fmtTime, istDay } from '../pages/today/time';

const NOTE_MAX = 300;
const PREVIEW_WAIT_MS = 350;
const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
/** '2:10 pm' today, otherwise '31 Dec, 2:10 pm'. */
const whenWords = (v) => (istDay(v) === istToday() ? fmtTime(v) : fmtDate(v, { time: true, year: false, fallback: '' }));
const fieldCls = 'h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200';

// 'Note (optional)' → 'Note' + a grey '(optional)'; a required field gets no mark.
const labelParts = (input) => {
  const bare = String(input.label || input.key).replace(/\s*\(optional\)\s*$/i, '');
  return { bare, optional: !input.required };
};

function Label({ htmlFor, input, id }) {
  const { bare, optional } = labelParts(input);
  return (
    <label htmlFor={htmlFor} id={id} className="block text-[15px] font-semibold text-slate-800">
      {bare}
      {optional && <span className="font-normal text-slate-500"> (optional)</span>}
    </label>
  );
}

function Help({ id, children }) {
  if (!children) return null;
  return <p id={id} className="mt-1 text-sm text-slate-500">{children}</p>;
}

function ChoiceInput({ input, value, onChange }) {
  const name = useId();
  const hid = useId();
  return (
    <fieldset aria-describedby={input.help ? hid : undefined}>
      <legend className="text-[15px] font-semibold text-slate-800">
        {labelParts(input).bare}
        {labelParts(input).optional && <span className="font-normal text-slate-500"> (optional)</span>}
      </legend>
      <Help id={hid}>{input.help}</Help>
      <div className="mt-2 grid gap-2">
        {input.options.map((o) => {
          const on = String(value) === o.value;
          return (
            <label key={o.value} className="block cursor-pointer">
              <input type="radio" className="peer sr-only" name={name} value={o.value} checked={on}
                onChange={() => onChange(o.value)} />
              <span className={cx('flex min-h-[52px] items-start gap-3 rounded-xl border bg-white px-3 py-2.5 transition',
                'peer-focus-visible:ring-2 peer-focus-visible:ring-navy-400 hover:border-navy-300',
                on ? 'border-navy bg-navy-50 ring-1 ring-navy' : 'border-slate-300')}>
                <span aria-hidden="true"
                  className={cx('mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2',
                    on ? 'border-navy' : 'border-slate-400')}>
                  {on && <span className="h-2.5 w-2.5 rounded-full bg-navy" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold leading-snug text-slate-900">{o.label}</span>
                  {o.hint && <span className="mt-0.5 block text-sm leading-snug text-slate-600">{o.hint}</span>}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function FieldInput({ input, value, onChange }) {
  const id = useId();
  const hid = useId();
  const today = istToday();
  const common = {
    id, value: value ?? '', onChange: (e) => onChange(e.target.value),
    'aria-describedby': hid, 'aria-required': input.required || undefined,
  };
  let field;
  let help = input.help;
  if (input.type === 'date') {
    const ahead = Number(input.daysAhead) > 0 ? Number(input.daysAhead) : 60;
    const from = Number(input.minDaysAhead) > 0 ? Number(input.minDaysAhead) : 0;
    field = <input type="date" min={addDays(today, from)} max={addDays(today, ahead)} className={fieldCls} {...common} />;
    help = help || (from > 0 ? `From tomorrow, within the next ${ahead} days.` : `Within the next ${ahead} days.`);
  } else if (input.type === 'mobile') {
    field = <input type="tel" inputMode="tel" autoComplete="off" placeholder={input.placeholder || '+91 00000 00000'} className={fieldCls} {...common} />;
    help = help || '10 to 13 digits. Spaces and + are fine.';
  } else if (input.type === 'email') {
    field = <input type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
      placeholder={input.placeholder || 'name@example.com'} className={fieldCls} {...common} />;
  } else {
    const len = String(value || '').length;
    const max = Number(input.max) > 0 ? Math.min(Number(input.max), NOTE_MAX) : NOTE_MAX;
    field = (
      <textarea rows={3} maxLength={max} placeholder={input.placeholder || ''} {...common}
        className={cx(fieldCls, 'h-auto min-h-[88px] py-2.5 leading-relaxed')} />
    );
    help = (
      <>
        {help || (input.placeholder ? '' : 'Kept as a note with the request. Claude does not follow it as an instruction.')}
        <span className="tabular ml-1 whitespace-nowrap">({len} of {max})</span>
      </>
    );
  }
  return (
    <div>
      <Label htmlFor={id} input={input} />
      <div className="mt-1.5">{field}</div>
      <Help id={hid}>{help}</Help>
    </div>
  );
}

/** request: { action, target, name?, context?, preset? } */
export default function AskClaudeDialog({ request, onClose }) {
  const r = useRequests();
  const toast = useToast();
  const action = r.actions[request.action];
  const [values, setValues] = useState(() => {
    const v = {};
    for (const i of action?.inputs || []) {
      const p = request.preset?.[i.key];
      v[i.key] = p !== undefined && p !== null ? String(p) : (i.default !== undefined && i.default !== null ? String(i.default) : '');
    }
    return v;
  });
  const sendable = useMemo(() => visibleInputs(action, values), [action, values]);
  const sig = JSON.stringify(sendable);
  // Required answers still empty: Claude's words wait until they are filled in.
  const missing = (action?.inputs || []).filter((i) => i.required && inputShown(i, values) && !String(values[i.key] ?? '').trim());
  const missingSig = missing.map((i) => i.key).join(',');

  // The server's words for what Claude will do, for exactly these answers.
  const [pv, setPv] = useState({ sig: null, loading: !!action, data: null, error: null });
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);
  const firstRun = useRef(true);
  useEffect(() => {
    if (!action) return undefined;
    const my = ++seq.current;
    if (missingSig) {
      setPv({ sig, loading: false, data: null, error: null });
      return undefined;
    }
    setPv((p) => ({ ...p, loading: true }));
    const wait = firstRun.current ? 0 : PREVIEW_WAIT_MS;
    firstRun.current = false;
    const t = setTimeout(() => {
      r.preview(request.action, request.target, JSON.parse(sig))
        .then((data) => { if (seq.current === my) setPv({ sig, loading: false, data, error: null }); })
        .catch((error) => { if (seq.current === my) setPv({ sig, loading: false, data: null, error }); });
    }, wait);
    return () => clearTimeout(t);
  }, [sig, missingSig, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState(null);
  const ready = !!action && !missing.length && !pv.loading && pv.sig === sig && !!pv.data?.summary && !pv.error;
  const badAnswer = pv.error && pv.error.response?.status === 400;

  const yes = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setSendError(null);
    try {
      const res = await r.ask(request.action, request.target, sendable);
      if (res?.already) {
        toast(res.status === 'working' ? 'You already asked; Claude is on it.' : 'You already asked; it is waiting.', { ms: 5000 });
      } else {
        toast('Claude will do this within 30 minutes while your Mac is on.', { ms: 5000 });
      }
      onClose();
    } catch (e) {
      setSendError(e);
      setBusy(false);
    }
  };

  const set = (key) => (v) => { setValues((old) => ({ ...old, [key]: v })); setSendError(null); };
  const shownInputs = (action?.inputs || []).filter((i) => inputShown(i, values));

  return (
    <Dialog open onClose={busy ? () => {} : onClose} title="Ask Claude to do this" width="max-w-lg"
      footer={action ? (
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button icon={Bot} onClick={yes} loading={busy} disabled={!ready}
            aria-describedby={!ready ? 'ask-claude-why-wait' : undefined}>
            Yes, ask Claude
          </Button>
        </>
      ) : <Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="space-y-5 pb-1">
        {(request.name || request.context) && (
          <div>
            {request.name && <p className="break-words text-[17px] font-semibold leading-snug text-slate-900">{request.name}</p>}
            {request.context && <p className="mt-0.5 text-[15px] text-slate-600">{request.context}</p>}
          </div>
        )}

        {!action ? (
          <Callout tone="warn" title="This button is not ready yet">
            {r.loading ? 'Still loading what Claude can do. Close this and try again in a moment.' : 'Please ask for this in a chat with Claude.'}
          </Callout>
        ) : (
          <>
            {action.help && <p className="text-[15px] text-slate-600">{action.help}</p>}
            {shownInputs.map((i) => (i.type === 'choice'
              ? <ChoiceInput key={i.key} input={i} value={values[i.key]} onChange={set(i.key)} />
              : <FieldInput key={i.key} input={i} value={values[i.key]} onChange={set(i.key)} />))}

            <div aria-live="polite" className="rounded-xl bg-navy-50 p-4 ring-1 ring-inset ring-navy-100">
              <div className="text-sm font-semibold uppercase tracking-wide text-navy-700">Claude will:</div>
              {missing.length > 0 && (
                <p className="mt-1 text-[15px] text-slate-600">
                  First answer {missing.map((i) => `“${labelParts(i).bare.replace(/[?:]$/, '')}”`).join(' and ')} above. Then Claude&apos;s words show here.
                </p>
              )}
              {!missing.length && pv.loading && !pv.data && (
                <p className="mt-1 flex items-center gap-2 text-[15px] text-slate-600">
                  <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Checking what Claude will do…
                </p>
              )}
              {!missing.length && pv.data && !pv.error && (
                <div className={cx('mt-1 transition-opacity', pv.loading || pv.sig !== sig ? 'opacity-50' : '')}>
                  {pv.data.title && <p className="text-[16px] font-semibold text-slate-900">{pv.data.title}</p>}
                  <p className="mt-0.5 whitespace-pre-line text-[15px] leading-relaxed text-slate-800">{pv.data.summary}</p>
                </div>
              )}
              {pv.data?.already && !pv.error && (
                <p className="mt-2 flex items-start gap-1.5 text-sm font-medium text-sky-900">
                  <Clock size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-sky-600" />
                  <span>
                    {pv.data.already.status === 'working'
                      ? 'You already asked for this and Claude is on it.'
                      : `You already asked for this${pv.data.already.requested_at ? ` at ${whenWords(pv.data.already.requested_at)}` : ''}; it is waiting. Pressing Yes will not ask twice.`}
                  </span>
                </p>
              )}
              {pv.error && !pv.loading && (
                <div className="mt-1 flex items-start gap-2 text-[15px] text-amber-900">
                  <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
                  <div className="min-w-0">
                    <p>{badAnswer ? errorText(pv.error) : `Could not check what Claude will do. ${errorText(pv.error)}`}</p>
                    {!badAnswer && (
                      <Button variant="secondary" size="sm" className="mt-2" onClick={() => setRetry((n) => n + 1)}>Try again</Button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <p id="ask-claude-why-wait" className="text-sm text-slate-500">
              {ready
                ? 'Nothing is sent by this button. Claude does only what it says above, within 30 minutes while your Mac is on.'
                : missing.length ? 'Yes works once you have answered, and Claude\u2019s words above are ready.'
                  : badAnswer ? 'Fix the answer above, then press Yes.' : 'Yes works once Claude\u2019s words above are ready.'}
            </p>
            {sendError && (
              <Callout tone="attention" title="Could not ask Claude">{errorText(sendError)}</Callout>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
