import { useEffect, useState } from 'react';
import api, { uploadApi } from '../../lib/api';
import { fmtDateTime } from '../../lib/utils';
import { FileText, Upload, CheckCircle, AlertTriangle, MessageSquareText } from 'lucide-react';

// Attendance remarks copy (owner, 2 Jan 2027): "after the original is added,
// add another upload with the remarks so that you can read and make the
// changes accordingly". The ESSL report with accounts' typed remarks is read
// by Claude; each remarked day is shown as a change to tick, and the ticked
// ones are applied with the reason written into the worker's Remarks box.
const fmtN = (n) => Number(Number(n || 0).toFixed(2));
const sign = (n) => (n > 0 ? `+${fmtN(n)}` : fmtN(n));
const fmtH = (m) => { const h = Math.floor(m / 60), r = Math.round(m % 60); const f = { 15: '¼', 30: '½', 45: '¾' }[r]; return f ? `${h || ''}${f} h` : r ? `${h} h ${r} m` : `${h} h`; };

export default function RemarksCopy({ runId, editable, dirty, onApplied }) {
  const [state, setState] = useState(null);        // { sheet, review }
  const [reading, setReading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [off, setOff] = useState({});              // day key → unticked
  const [err, setErr] = useState('');

  const load = () => api.get(`/payroll/runs/${runId}/remarks`).then(r => { setState(r.data); setOff({}); }).catch(() => setState({ sheet: null, review: null }));
  useEffect(() => { load(); }, [runId]);

  const upload = async (file) => {
    if (!file) return;
    setErr(''); setReading(true);
    try {
      const fd = new FormData();
      fd.append('remarks', file);
      const r = await uploadApi.post(`/payroll/runs/${runId}/remarks`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setState(r.data); setOff({});
    } catch (e) { setErr(e.response?.data?.error || 'Could not read the remarks copy'); }
    finally { setReading(false); }
  };

  const review = state?.review;
  const sheet = state?.sheet;
  const allDays = review?.readable ? review.workers.flatMap(w => w.days) : [];
  const ticked = allDays.filter(d => !off[d.key]);

  const apply = async () => {
    if (dirty) return alert('Save your changes in the grid first.');
    if (!ticked.length) return alert('Nothing is ticked.');
    if (!window.confirm(`Apply ${ticked.length} day change${ticked.length === 1 ? '' : 's'} to the attendance? Each worker's Remarks box gets the reasons.`)) return;
    setApplying(true); setErr('');
    try {
      const r = await api.post(`/payroll/runs/${runId}/remarks/${sheet.id}/apply`, { keys: ticked.map(d => d.key) });
      alert(`Applied — ${r.data.days} day${r.data.days === 1 ? '' : 's'} changed for ${r.data.workers} worker${r.data.workers === 1 ? '' : 's'}.`);
      await load();
      onApplied?.();
    } catch (e) { setErr(e.response?.data?.error || 'Could not apply — nothing was changed'); }
    finally { setApplying(false); }
  };

  if (!state) return null;
  if (!editable && !sheet) return null;

  // New totals for a worker with only the ticked days.
  const totals = (w) => {
    const days = w.days.filter(d => !off[d.key]);
    return { p: Math.max(0, w.present_now + days.reduce((a, d) => a + d.present_change, 0)),
             a: Math.max(0, w.absent_now + days.reduce((a, d) => a + d.absent_change, 0)),
             e: (w.early_now || 0) + days.reduce((a, d) => a + (Number(d.early_minutes) || 0), 0),
             s: Math.max(0, (w.sunday_now || 0) + days.reduce((a, d) => a + (Number(d.sunday_change) || 0), 0)) };
  };

  return (
    <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50/40 px-4 py-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
          <MessageSquareText size={16} /> Attendance with remarks
          {sheet?.file_path && (
            <a className="text-xs font-normal text-indigo-700 underline flex items-center gap-1" href={`/uploads/${sheet.file_path}`} target="_blank" rel="noopener noreferrer">
              <FileText size={12} /> {sheet.file_name || 'remarks copy'}
            </a>
          )}
        </div>
        {editable && (
          <label className={`btn-secondary btn-sm flex items-center gap-1.5 text-xs ${reading ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
            title="The ESSL report with the reasons typed into the Remarks column — saved as PDF">
            <Upload size={13} /> {reading ? 'Reading the remarks… (about a minute)' : sheet ? 'Upload a new remarks copy' : 'Upload remarks copy (PDF)'}
            <input type="file" accept=".pdf,image/*" className="hidden" disabled={reading}
              onChange={e => { const f = e.target.files[0]; e.target.value = ''; upload(f); }} />
          </label>
        )}
      </div>

      {!sheet && editable && (
        <p className="text-xs text-indigo-800 mt-1.5">
          After the machine's ESSL report is in, upload the same report with the reasons typed in the Remarks column.
          The remarks are read and each day they change is listed here to tick and apply.
        </p>
      )}
      {err && <div className="mt-2 text-sm text-red-700 flex items-center gap-1.5"><AlertTriangle size={13} /> {err}</div>}

      {sheet?.status === 'applied' && (
        <div className="mt-2 text-sm text-emerald-800 flex items-center gap-1.5">
          <CheckCircle size={14} /> Applied {fmtDateTime(sheet.applied_at)} — {(sheet.applied_changes || []).length} day change{(sheet.applied_changes || []).length === 1 ? '' : 's'}. The reasons are in each worker's Remarks box and the change log.
        </div>
      )}
      {sheet?.status === 'reset' && (
        <div className="mt-2 text-sm text-amber-800 flex items-center gap-1.5">
          <AlertTriangle size={14} /> The ESSL report was read again after these remarks were applied, so the machine's counts are back. Upload the remarks copy again to re-apply.
        </div>
      )}

      {review && !review.readable && (
        <div className="mt-2 text-sm text-red-700 flex items-center gap-1.5"><AlertTriangle size={13} /> {review.notes}</div>
      )}

      {review?.readable && (
        <div className="mt-3 space-y-3">
          {review.workers.length === 0 && <p className="text-sm text-gray-600">The remarks change nothing in the attendance.</p>}
          {review.workers.map(w => {
            const t = totals(w);
            return (
              <div key={w.employee_id} className="bg-white rounded-lg border border-gray-200">
                <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100 flex-wrap gap-2">
                  <span className="font-semibold text-gray-900 text-sm">{w.name}</span>
                  <span className="text-xs text-gray-600 tabular-nums">
                    Present {fmtN(w.present_now)} → <b className="text-gray-900">{fmtN(t.p)}</b>
                    <span className="mx-2 text-gray-300">|</span>
                    Absent {fmtN(w.absent_now)} → <b className="text-gray-900">{fmtN(t.a)}</b>
                    {w.days.some(d => d.sunday_change) && (<>
                      <span className="mx-2 text-gray-300">|</span>
                      Sundays {fmtN(w.sunday_now || 0)} → <b className="text-green-700">{fmtN(t.s)}</b>
                    </>)}
                    {(t.e > 0 || w.early_now > 0) && (<>
                      <span className="mx-2 text-gray-300">|</span>
                      Early leave {fmtH(w.early_now || 0)} → <b className="text-red-700">{fmtH(t.e)}</b>
                    </>)}
                  </span>
                </div>
                <table className="w-full text-xs">
                  <tbody>
                    {w.days.map(d => (
                      <tr key={d.key} className="border-t border-gray-50 first:border-0 align-top">
                        <td className="px-3 py-1.5 w-6">
                          <input type="checkbox" checked={!off[d.key]} disabled={!editable}
                            onChange={e => setOff(p => ({ ...p, [d.key]: !e.target.checked }))} />
                        </td>
                        <td className="py-1.5 pr-2 whitespace-nowrap font-medium text-gray-800">{d.day}</td>
                        <td className="py-1.5 pr-2 whitespace-nowrap text-gray-500">{d.status_printed}{d.in_time ? ` · in ${d.in_time}` : ''}{d.out_time ? ` · out ${d.out_time}` : ''}</td>
                        <td className="py-1.5 pr-2 text-gray-700">“{d.remark}”{d.meaning && <span className="text-gray-500"> — {d.meaning}</span>}{d.whole_day && <span className="ml-1 text-[10px] bg-indigo-100 text-indigo-800 rounded px-1">for everyone that day</span>}{d.from_sheet && <span className="ml-1 text-[10px] bg-sky-100 text-sky-800 rounded px-1">hand-made sheet</span>}{d.flag && <div className="text-[11px] text-amber-700 mt-0.5">{d.flag}</div>}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap text-right">
                          <span className="font-semibold text-indigo-800">{d.decision_text}</span>
                          <span className="text-gray-400 ml-1.5 tabular-nums">P {sign(d.present_change)}{d.absent_change ? ` · A ${sign(d.absent_change)}` : ''}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}

          {(review.info.length > 0 || review.unexplained.length > 0 || review.notes) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-1">
              <div className="font-semibold flex items-center gap-1.5"><AlertTriangle size={13} /> Not changed — for you to check</div>
              {review.info.map((i, n) => (
                <div key={n}><b>{i.day} · {i.worker || i.name_printed}</b> — “{i.remark}”: {i.why}</div>
              ))}
              {review.unexplained.map((u, n) => (
                <div key={`u${n}`}><b>{u.day} · {u.worker}</b> — {u.status_printed}{u.in_time ? ` (in ${u.in_time})` : ''} with no remark: left as the machine counted it.</div>
              ))}
              {review.notes && <div className="pt-1 border-t border-amber-200 mt-1"><b>Also noticed:</b> {review.notes}</div>}
            </div>
          )}

          {editable && review.workers.length > 0 && (
            <div className="flex items-center justify-end gap-3">
              <span className="text-xs text-gray-500">{ticked.length} of {allDays.length} ticked</span>
              <button className="btn-primary flex items-center gap-1.5" onClick={apply} disabled={applying || !ticked.length}>
                <CheckCircle size={15} /> {applying ? 'Applying…' : 'Apply ticked changes'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
