// One person's Gmail outreach emails, step by step (gmail_messages), READ ONLY.
// Only each email's subject is kept on the Mac; the text itself is in her Gmail (Sent).
import { ChevronRight, Link as LinkIcon } from 'lucide-react';
import { Button, Callout, Drawer, Pill, fmtDate } from '../../../ui';
import { More } from '../bits';
import { leadsUrl } from '../util';
import { TouchText } from './campaignText';
import { findTouch, listLabel, stepName, whatWords } from './data';

function stepPill(s) {
  if (s.state === 'sent') return <Pill tone="green">Sent {fmtDate(s.at, { time: true })}</Pill>;
  if (s.state === 'drafted') return <Pill tone="amber">Written {fmtDate(s.made || s.at)}, not sent</Pill>;
  if (s.state === 'waiting') {
    if (s.held) return <Pill tone="amber">Waiting · on hold</Pill>;
    return <Pill tone="sky">{s.at ? `Due ${fmtDate(s.at)}` : 'Waiting'}</Pill>;
  }
  return <Pill tone="slate">{s.state || 'Not available yet'}</Pill>;
}

const shortLink = (url) => String(url || '').replace(/^https?:\/\/(www\.)?/, '');

export default function PersonDrawer({ list, row, bodiesNote, onClose }) {
  const open = !!(list && row);
  const p = row?.person;
  return (
    <Drawer open={open} onClose={onClose} title={row?.company}
      subtitle={open ? `${listLabel(list.list, list.name)} · ${row.state}` : undefined}
      footer={open && (list.in_app ? (
        <Button to={leadsUrl({ id: row.id })} iconRight={ChevronRight}>Open in Leads</Button>
      ) : (
        <p className="text-[15px] text-slate-600">This list was removed from the app on 29 Dec 2026, so there is no lead page for this person.</p>
      ))}>
      {open && (
        <div className="space-y-5">
          {p.status === 'stopped' && (
            <Callout tone="info" title={`Stopped${row.stoppedAt ? ` on ${fmtDate(row.stoppedAt)}` : ''}`}>{row.why}</Callout>
          )}
          <ol className="space-y-3">
            {(p.steps || []).map((s, i) => (
              <li key={`${s.n}-${s.key}-${i}`} className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-50 text-sm font-bold text-navy-700">{s.n}</span>
                  <span className="text-[15px] font-semibold text-slate-900">{stepName(list.list, s.key)}</span>
                  {stepPill(s)}
                </div>
                {s.subject ? (
                  <p dir="auto" className="mt-2 text-[15px] text-slate-800 [overflow-wrap:anywhere]">
                    <span className="text-slate-500">Subject: </span>{s.subject}
                  </p>
                ) : s.what ? (
                  <p className="mt-2 text-[15px] text-slate-700">{whatWords(s.what)}</p>
                ) : null}
                {s.state === 'waiting' && s.why && <p className="mt-1 text-sm text-slate-500">{s.why}</p>}
                {s.state !== 'waiting' && findTouch(list.list, s.key) && (
                  <More summary="Read this step's text" className="mt-1">
                    <p className="mb-3 text-sm text-slate-500">
                      The app campaign&apos;s general version. This company got the version for what it makes, with its name where it says &ldquo;company name&rdquo;.
                    </p>
                    <TouchText campaign={findTouch(list.list, s.key).campaign} index={findTouch(list.list, s.key).index} />
                  </More>
                )}
                {s.link && (
                  <a href={s.link} target="_blank" rel="noopener noreferrer"
                    className="mt-1 flex min-h-[44px] items-center gap-1.5 text-sm text-navy-700 hover:underline [overflow-wrap:anywhere]">
                    <LinkIcon size={15} aria-hidden="true" className="shrink-0" /> Link in this email: {shortLink(s.link)}
                  </a>
                )}
              </li>
            ))}
          </ol>
          {(p.steps || []).length === 0 && <p className="text-[15px] text-slate-500">No emails recorded for this person yet.</p>}
          <p className="text-sm text-slate-500">
            {bodiesNote || 'Only each email\'s subject is kept. The text itself is in your Gmail.'}
          </p>
        </div>
      )}
    </Drawer>
  );
}
