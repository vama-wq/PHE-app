// One tender in full: what the buyer wants, closing date, what was decided and why, and where
// its files are on the Mac (shown as text to copy; the dashboard can't open Mac folders).
import { FileText, FolderOpen } from 'lucide-react';
import {
  Button, CopyButton, Drawer, KeyValue, Pill, fmtDate,
} from '../../ui';
import {
  closeWords, endTimeWords, needsDecision, parseTenderTime, tenderStatusName, tenderStatusTone, tenderStatusWhat,
  valueWords, verdictName, verdictTone, verdictWhat,
} from './tenderWords';
import { RowActions } from '../../requests/RequestBits';
import useRequests from '../../requests/useRequests';
import { ROW_BUTTONS, targets } from '../../requests/actionsUi';

function PathBox({ icon: Icon, label, path, empty }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
        <Icon size={17} aria-hidden="true" className="text-slate-500" /> {label}
      </div>
      {path ? (
        <>
          <p className="mt-1.5 break-all font-mono text-[13px] leading-relaxed text-slate-800">{path}</p>
          <CopyButton text={path} label="Copy the path" className="mt-3" />
        </>
      ) : (
        <p className="mt-1.5 text-[15px] text-slate-500">{empty}</p>
      )}
    </div>
  );
}

export default function TenderDrawer({ tender, now, onClose }) {
  const canAsk = useRequests().ready;
  const t = tender || {};
  const close = tender ? closeWords(t, now) : null;
  const endTime = endTimeWords(t.end_time);
  const alertAt = parseTenderTime(t.alert_at);
  const lu = t.last_update;
  const luAt = parseTenderTime(lu?.at);

  return (
    <Drawer open={!!tender} onClose={onClose} title={t.buyer || 'Tender'}
      subtitle={tender ? `Tender ${t.id}${t.portal ? ` · ${t.portal}` : ''}` : undefined}
      footer={<Button variant="primary" size="sm" onClick={onClose}>Close</Button>}>
      {tender && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2">
            <Pill tone={tenderStatusTone(t.status)} title={tenderStatusWhat(t.status)}>{tenderStatusName(t.status)}</Pill>
            {t.verdict && <Pill tone={verdictTone(t.verdict)} title={verdictWhat(t.verdict)}>First check: {verdictName(t.verdict)}</Pill>}
          </div>

          {canAsk && needsDecision(t, now) && (
            <div className="rounded-2xl border border-accent-200 bg-accent-50/40 p-4">
              <div className="text-[15px] font-semibold text-slate-900">Your answer: bid or no bid?</div>
              <p className="mt-0.5 text-sm text-slate-600">
                Claude records it in the tender register. Nothing goes to the consultant from here; the tender agent still asks you first.
              </p>
              <RowActions buttons={ROW_BUTTONS.tender} target={targets.tender(t)} name={t.buyer || `Tender ${t.id}`}
                context={[`Tender ${t.id}`, close].filter(Boolean).join(' · ')} className="mt-3" />
            </div>
          )}

          <div>
            <div className="text-sm font-medium text-slate-500">What they want</div>
            <p className="mt-1 text-[16px] leading-relaxed text-slate-900">{t.items || 'not available yet'}</p>
          </div>

          <KeyValue items={[
            ['Closes', t.end_date
              ? <>{fmtDate(t.end_date, { weekday: true })}{endTime ? `, ${endTime}` : ''} <span className="text-slate-500">({close})</span></>
              : 'not available yet'],
            ['Where', t.location],
            ['Value', valueWords(t.value) || 'Not given in the alert'],
            ['Portal', t.portal || 'Not given in the alert'],
            ['Tender number', t.tender_no],
            ['Tender ID', t.id],
            ['Alert came', alertAt ? fmtDate(alertAt, { time: true }) : null],
            ['Where it stands', <><span className="font-semibold">{tenderStatusName(t.status)}.</span> {tenderStatusWhat(t.status)}</>],
            ['First check', t.verdict
              ? <><span className="font-semibold">{verdictName(t.verdict)}.</span> {verdictWhat(t.verdict)}</>
              : null],
            ['Why', t.reason],
            ['Words that matched', Array.isArray(t.matched) && t.matched.length
              ? (
                <span className="flex flex-wrap gap-1.5">
                  {t.matched.map((m) => <Pill key={m} tone="slate">{m}</Pill>)}
                </span>
              )
              : null],
            ['Last change', lu && (lu.note || lu.status)
              ? (
                <>
                  {luAt && <span className="text-slate-500">{fmtDate(luAt, { time: true })}: </span>}
                  {lu.status && <span className="font-semibold">{tenderStatusName(lu.status)}. </span>}
                  {lu.note}
                </>
              )
              : null],
          ]} />

          <div className="space-y-3">
            <PathBox icon={FolderOpen} label="Tender folder on your Mac" path={t.folder}
              empty="No folder yet. It is made when the tender papers are saved." />
            <PathBox icon={FileText} label="Bid / no-bid report" path={t.report}
              empty="No report yet. The tender agent writes one after it researches the papers." />
            {(t.folder || t.report) && (
              <p className="text-sm text-slate-500">
                To open it on your Mac: copy the path, then in Finder choose Go → Go to Folder and paste it.
              </p>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}
