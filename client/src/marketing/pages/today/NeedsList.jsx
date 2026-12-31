// "Needs you today": the ranked list. Each line: a red count, a plain title, one sentence
// on why, an "Open" button, and (when there are names) a "Show the names" list underneath.
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Phone } from 'lucide-react';
import { Button, Callout, Empty, InfoTip, Pill, cx, fmtNum } from '../../ui';
import { URGENCY } from './needs';

const FIRST_ROWS = 8;

/** '+919876543210' → '+91 98765 43210' (Indian mobiles); anything else as it is. */
const fmtPhone = (p) => {
  const d = String(p || '').replace(/[^\d+]/g, '');
  const m = d.match(/^\+91(\d{5})(\d{5})$/);
  return m ? `+91 ${m[1]} ${m[2]}` : p;
};

function Rows({ rows, note, id }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <div id={id} className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70">
      <ul className="divide-y divide-slate-200">
        {shown.map((r) => (
          <li key={r.key} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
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

function Line({ line }) {
  const [open, setOpen] = useState(false);
  const rid = useId();
  const u = URGENCY[line.urgency] || URGENCY.today;
  const hasRows = Array.isArray(line.rows) && line.rows.length > 0;
  const ext = !!line.open.href;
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
            {line.info && <InfoTip title={line.title}>{line.info}</InfoTip>}
          </div>
          {line.why && <p className="mt-1 text-[15px] leading-relaxed text-slate-600">{line.why}</p>}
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
            {hasRows && (
              <Button variant="ghost" size="sm" icon={open ? ChevronUp : ChevronDown}
                aria-expanded={open} aria-controls={rid} onClick={() => setOpen((v) => !v)}>
                {open ? 'Hide the names' : `Show the ${line.rows.length === 1 ? 'name' : `${fmtNum(line.rows.length)} names`}`}
              </Button>
            )}
          </div>
        </div>
      </div>
      {/* The names use the full width on phones, and line up under the title on wider screens. */}
      {hasRows && open && <div className="sm:pl-20"><Rows rows={line.rows} note={line.rowsNote} id={rid} /></div>}
    </li>
  );
}

/** needs: buildNeeds() result. */
export default function NeedsList({ needs }) {
  const { lines, unavailable, alerts } = needs;
  return (
    <div className="space-y-3">
      {alerts.map((a) => <Callout key={a.key} tone={a.tone} title={a.title}>{a.text}</Callout>)}
      {lines.length ? (
        <ol className={cx('divide-y divide-slate-100')} aria-label="Things that need you, most urgent first">
          {lines.map((l) => <Line key={l.key} line={l} />)}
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
      {unavailable.length > 0 && (
        <p className="text-sm text-slate-500">
          Not checked, because the figures are not available yet: {unavailable.join(', ')}.
        </p>
      )}
    </div>
  );
}
