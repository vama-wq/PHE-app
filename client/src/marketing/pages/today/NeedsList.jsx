// "Needs you today": the ranked list. Each line: a red count, a plain title, one sentence
// on why, who can do it ("Claude can do this" or "Only you"), an "Open" button, and (when there
// are names) a "Show the names" list underneath.
// - Claude can do this: the line's or each name's "Ask Claude" buttons (requests/actionsUi.js).
//   A button only opens a confirm box; nothing is sent from here.
// - Only you: Open, and on some lines a Done tick that hides the line until a new name arrives. Lines
//   that clear by themselves (campaigns and months of emails waiting for her OK) have no tick and a hint.
// - "Claude needs you": a request Claude handed back shows first, in red, with why.
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bot, Check, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Eye, EyeOff, Hand, Phone, RotateCcw, Undo2,
} from 'lucide-react';
import { errorText } from '../../api';
import { Button, Callout, Empty, InfoTip, Pill, cx, fmtNum, useToast } from '../../ui';
import { URGENCY } from './needs';
import { useAsk } from '../../requests/AskClaude';
import { RowActions, WhoPill, whenWords } from '../../requests/RequestBits';
import { fingerprintOf } from '../../requests/actionsUi';

const FIRST_ROWS = 8;

// One line on how Claude helps with each line it can do.
const CLAUDE_HINT = {
  'kk-drafts': 'After you press Send in Gmail, press the button below. Claude checks which emails went, so each person\u2019s WhatsApp can follow.',
  'kk-calls': 'After each call, open the names, press \u201cLog this call\u201d under the person and say how it went. Claude saves it.',
  'kk-bounced': 'Open the names: Claude can look for a correct email on the company\u2019s own website, or you can give a new one.',
  tenders: 'Open the names and press \u201cGo for it\u201d or \u201cNo bid\u201d under the tender. Claude records your answer in the tender register.',
  blog: 'Open the names to approve or turn down each topic.',
};

/** '+919876543210' → '+91 98765 43210' (Indian mobiles); anything else as it is. */
const fmtPhone = (p) => {
  const d = String(p || '').replace(/[^\d+]/g, '');
  const m = d.match(/^\+91(\d{5})(\d{5})$/);
  return m ? `+91 ${m[1]} ${m[2]}` : p;
};

const scrollToRequests = () => {
  const el = document.getElementById('requests');
  if (!el) return;
  el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  const h = el.querySelector('h2');
  if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
};

function Rows({ rows, note, id, buttons }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <div id={id} className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70">
      <ul className="divide-y divide-slate-200">
        {shown.map((r) => (
          <li key={r.key} className="px-3 py-2.5 sm:px-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {r.to ? (
                    <Link to={r.to} className="break-words text-[15px] font-semibold text-navy-700 hover:underline">{r.title}</Link>
                  ) : (
                    <span className="break-words text-[15px] font-semibold text-slate-900">{r.title}</span>
                  )}
                  {r.badge && <Pill tone={r.badge === 'Late' ? 'amber' : 'red'}>{r.badge}</Pill>}
                </div>
                {r.sub && <p className="mt-0.5 break-words text-sm text-slate-600">{r.sub}</p>}
              </div>
              {(r.phone || r.href) && (
                <div className="flex shrink-0 flex-wrap gap-2">
                  {r.phone && (
                    <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-white px-3 text-sm font-semibold text-navy-700 ring-1 ring-inset ring-slate-300 hover:bg-navy-50">
                      <Phone size={16} aria-hidden="true" /> <span className="tabular">Call {fmtPhone(r.phone)}</span>
                    </a>
                  )}
                  {r.href && (
                    <a href={r.href} target="_blank" rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-white px-3 text-sm font-semibold text-navy-700 ring-1 ring-inset ring-slate-300 hover:bg-navy-50">
                      {r.hrefLabel || 'Open'} <ExternalLink size={15} aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>
            {buttons && r.target && (
              <RowActions buttons={buttons} target={r.target} name={r.title} context={r.context} className="mt-2" />
            )}
          </li>
        ))}
      </ul>
      {(rows.length > FIRST_ROWS || note) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 text-sm text-slate-500 sm:px-4">
          <span>{note}</span>
          {rows.length > FIRST_ROWS && (
            <Button variant="link" size="sm" onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${fmtNum(rows.length)}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function TickButton({ line, reqs }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    try {
      await reqs.tick(line.key, fingerprintOf(line));
      toast('Marked done. It comes back if a new one arrives.');
    } catch (e) {
      toast(`Could not save the tick. ${errorText(e)}`, { tone: 'error' });
      setBusy(false);
    }
  };
  return (
    <Button variant="secondary" size="sm" icon={Check} loading={busy} onClick={press} aria-label={`Done: ${line.title}`}>
      Done
    </Button>
  );
}

function Line({ line, reqs }) {
  const [open, setOpen] = useState(false);
  const rid = useId();
  const u = URGENCY[line.urgency] || URGENCY.today;
  const hasRows = Array.isArray(line.rows) && line.rows.length > 0;
  const ext = !!line.open.href;
  const claude = line.claude;
  const rowButtons = claude?.level === 'row' && reqs?.ready ? claude.buttons : null;
  const asked = claude?.level === 'row' && reqs ? reqs.openFor(line.key).length : 0;
  return (
    <li className="py-4 first:pt-1 last:pb-1">
      <div className="flex gap-3 sm:gap-4">
        <div className="w-12 shrink-0 pt-0.5 text-right sm:w-16" aria-hidden="true">
          <span className="tabular block text-[30px] font-bold leading-none text-accent sm:text-[34px]">{fmtNum(line.count)}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[17px] font-semibold leading-snug text-slate-900">
              <span className="sr-only">{fmtNum(line.count)} </span>{line.title}
            </h3>
            <Pill tone={u.tone}>{u.name}</Pill>
            {line.who && <WhoPill who={line.who} />}
            {line.info && <InfoTip title={line.title}>{line.info}</InfoTip>}
          </div>
          {line.why && <p className="mt-1 text-[15px] leading-relaxed text-slate-600">{line.why}</p>}
          {/* Lines with no Done tick that clear by themselves (e.g. campaigns waiting for her OK) say so. */}
          {line.hint && <p className="mt-1 text-sm text-slate-500">{line.hint}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {ext ? (
              <Button href={line.open.href} size="sm" iconRight={ExternalLink}>{line.open.label}</Button>
            ) : (
              <Button to={line.open.to} size="sm">{line.open.label}</Button>
            )}
            {(line.more || []).map((m) => (
              m.href
                ? <Button key={m.label} href={m.href} variant="secondary" size="sm" iconRight={ExternalLink}>{m.label}</Button>
                : <Button key={m.label} to={m.to} variant="secondary" size="sm">{m.label}</Button>
            ))}
            {line.tickable && reqs?.ready && <TickButton line={line} reqs={reqs} />}
            {hasRows && (
              <Button variant="ghost" size="sm" icon={open ? ChevronUp : ChevronDown}
                aria-expanded={open} aria-controls={rid} onClick={() => setOpen((v) => !v)}>
                {open ? 'Hide the names' : `Show the ${line.rows.length === 1 ? 'name' : `${fmtNum(line.rows.length)} names`}`}
              </Button>
            )}
          </div>
          {claude && reqs?.ready && CLAUDE_HINT[line.key] && (
            <p className="mt-2 flex items-start gap-1.5 text-sm text-violet-900">
              <Bot size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-violet-600" />
              <span>
                {CLAUDE_HINT[line.key]}
                {asked > 0 && <span className="font-semibold"> You asked Claude about {fmtNum(asked)} of these; it shows under each name.</span>}
              </span>
            </p>
          )}
          {claude?.level === 'line' && (
            <RowActions buttons={claude.buttons} target={{}} name={line.title} className="mt-2" />
          )}
        </div>
      </div>
      {/* The names use the full width on phones, and line up under the title on wider screens. */}
      {hasRows && open && <div className="sm:pl-20"><Rows rows={line.rows} note={line.rowsNote} id={rid} buttons={rowButtons} /></div>}
    </li>
  );
}

function ClaudeNeedsLine({ req, onDismiss }) {
  const ask = useAsk();
  return (
    <li className="py-4 first:pt-1 last:pb-1">
      <div className="flex gap-3 sm:gap-4">
        <div className="flex w-12 shrink-0 justify-end pt-0.5 sm:w-16" aria-hidden="true">
          <Hand size={30} className="text-accent" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="break-words text-[17px] font-semibold leading-snug text-accent-800">
              Claude needs you: {req.title || 'a request you made'}
            </h3>
            <Pill tone="solidRed">Claude needs you</Pill>
          </div>
          <p className="mt-1 text-[15px] leading-relaxed text-slate-700">
            {req.result || 'Claude could not finish this and needs a word from you.'}
          </p>
          {req.requested_at && <p className="mt-0.5 text-sm text-slate-500">You asked {whenWords(req.requested_at)}.</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {ask && (
              <Button size="sm" icon={RotateCcw}
                onClick={() => ask({ action: req.action, target: req.target, preset: req.inputs, name: req.title })}>
                Ask again
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={scrollToRequests}>See your requests</Button>
            <Button variant="ghost" size="sm" icon={EyeOff} onClick={() => onDismiss?.(req.id)}
              aria-label={`Hide this: ${req.title || 'request'}`}>
              Hide this
            </Button>
          </div>
        </div>
      </div>
    </li>
  );
}

function HiddenLines({ hidden, reqs }) {
  const [show, setShow] = useState(false);
  const toast = useToast();
  const undo = async (tick) => {
    try {
      await reqs.untick(tick.id);
      toast('The line is back on the list.');
    } catch (e) {
      toast(`Could not undo. ${errorText(e)}`, { tone: 'error' });
    }
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {hidden.length === 1 ? '1 line is hidden' : `${fmtNum(hidden.length)} lines are hidden`} because you ticked Done.
          {' '}It comes back when a new name arrives.
        </span>
        <Button variant="link" size="sm" icon={show ? EyeOff : Eye} aria-expanded={show} onClick={() => setShow((v) => !v)}>
          {show ? 'Hide them' : 'Show them'}
        </Button>
      </div>
      {show && (
        <ul className="mt-1 divide-y divide-slate-200">
          {hidden.map(({ line, tick }) => (
            <li key={line.key} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0">
                <span className="font-semibold text-slate-800">{fmtNum(line.count)} {line.title}</span>
                <span className="block text-slate-500">You ticked it done {whenWords(tick.ticked_at)}.</span>
              </span>
              <Button variant="secondary" size="sm" icon={Undo2} onClick={() => undo(tick)}
                aria-label={`Undo the tick: ${line.title}`} className="self-start sm:self-auto">
                Undo
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** needs: buildNeeds() result with requests applied (useNeedsView); reqs: useRequests(); onDismiss(id). */
export default function NeedsList({ needs, reqs, onDismiss }) {
  const { lines, unavailable, alerts } = needs;
  const hidden = needs.hidden || [];
  const claudeNeeds = needs.claudeNeeds || [];
  const any = lines.length + claudeNeeds.length > 0;
  return (
    <div className="space-y-3">
      {alerts.map((a) => <Callout key={a.key} tone={a.tone} title={a.title}>{a.text}</Callout>)}
      {any ? (
        <ol className={cx('divide-y divide-slate-100')} aria-label="Things that need you, most urgent first">
          {claudeNeeds.map((r) => <ClaudeNeedsLine key={`req-${r.id}`} req={r} onDismiss={onDismiss} />)}
          {lines.map((l) => <Line key={l.key} line={l} reqs={reqs} />)}
        </ol>
      ) : unavailable.length ? (
        <Empty icon={CheckCircle2} title="Nothing needs you in the figures that are in">
          Some figures have not arrived yet (listed below), so this list may be missing things. It fills in by itself
          once they arrive.
        </Empty>
      ) : (
        <Empty icon={CheckCircle2} title="Nothing needs you right now">
          New enquiries, replies and drafts appear here as the agents find them. The enquiries and replies agents
          check twice a day, around 11 am and 5 pm.
        </Empty>
      )}
      {hidden.length > 0 && reqs && <HiddenLines hidden={hidden} reqs={reqs} />}
      {unavailable.length > 0 && (
        <p className="text-sm text-slate-500">
          Not checked, because the figures are not available yet: {unavailable.join(', ')}.
        </p>
      )}
    </div>
  );
}
