import { useEffect, useState } from 'react';

const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
import { useParams, Link, useNavigate } from 'react-router-dom';
import api from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { downloadExcel, fmtDateTime } from '../../lib/utils';
import RemarksCopy from './RemarksCopy';
import { ArrowLeft, Banknote, Download, FileText, Send, CheckCircle, AlertTriangle, Save, Upload, Trash2, Pencil, Printer } from 'lucide-react';

const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STATUS_BADGES = {
  draft:     'bg-gray-100 text-gray-600',
  submitted: 'bg-blue-100 text-blue-700',
  approved:  'bg-green-100 text-green-700',
  paid:      'bg-emerald-100 text-emerald-800',
};

// Attendance + review grid for one salary month.
// accounts: enters attendance (present/absent/OT/6:30 stays) and submits.
// owner: additionally sees pay figures, decides leave credits, petrol and
// advance deductions, approves, and marks lines paid.
export default function PayrollRun() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const isOwner = user.role === 'owner';
  // Accounts works the full run (owner decision, Sep 2026): sees pay figures
  // and edits review fields — every change needs a remark and is logged for
  // the owner, who alone approves and marks paid.
  const canWork = isOwner || user.role === 'accounts';
  const [data, setData] = useState(null);
  const [changes, setChanges] = useState([]);
  const [missing, setMissing] = useState([]);   // at work in the report, not in this run
  const [adding, setAdding] = useState(null);
  const [edits, setEdits] = useState({}); // lineId → field changes
  const [saving, setSaving] = useState(false);
  const [warnings, setWarnings] = useState([]);
  const [error, setError] = useState('');
  const [remarksKey, setRemarksKey] = useState(0); // reloads the remarks copy with the run

  const load = () => {
    setRemarksKey(k => k + 1);
    api.get(`/payroll/runs/${id}/changes`).then(r => setChanges(r.data)).catch(() => {});
    api.get(`/payroll/runs/${id}/missing-workers`).then(r => setMissing(r.data.missing || [])).catch(() => setMissing([]));
    return api.get(`/payroll/runs/${id}`).then(r => { setData(r.data); setEdits({}); }).catch(e => setError(e.response?.data?.error || 'Failed to load'));
  };

  // Owner sets a worker's carried leave balance directly from the run page —
  // the difference posts as a manual entry in the leave ledger (audited).
  const adjustCarried = async (l, carried) => {
    const input = window.prompt(
      `Set the leave ${l.name} STARTED this month with (currently ${carried}).\n\nThis month's leave and Sick + are added on top. The difference is posted as a manual leave-ledger adjustment.`,
      String(carried));
    if (input === null) return;
    const target = parseFloat(input);
    if (Number.isNaN(target)) return alert('Enter a number.');
    const delta = Math.round((target - carried) * 100) / 100;
    if (!delta) return;
    try {
      await api.post(`/payroll/employees/${l.employee_id}/leave`, { delta, notes: `Set to ${target} from run page` });
      load();
    } catch (e) { alert(e.response?.data?.error || 'Failed to adjust leave balance'); }
  };
  useEffect(() => { load(); }, [id]);

  const reparseEssl = async (file) => {
    const fd = new FormData();
    if (file) fd.append('essl', file);
    try {
      const r = await api.put(`/payroll/runs/${id}/parse-essl`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const p = r.data.period;
      const monthOk = p?.from && p?.to && (p.from.slice(0, 7) === data.run.month || p.to.slice(0, 7) === data.run.month);
      alert(
        `ESSL applied — attendance updated for ${r.data.applied} worker(s).` +
        (p?.from ? `\nReport period: ${p.from} to ${p.to}` : '') +
        (!monthOk && p?.from ? `\n\n⚠ These dates are not in ${data.run.month} — check you uploaded the right month's report.` : '') +
        (r.data.unmatched?.length ? `\n\nNot matched to any worker (fix the name & re-parse): ${r.data.unmatched.join(', ')}` : '')
      );
      load();
    } catch (err) { alert(err.response?.data?.error || 'Failed to parse ESSL'); }
  };

  const addMissing = async (m) => {
    if (dirty) return alert('Save your changes first.');
    setAdding(m.employee_id);
    try { const r = await api.post(`/payroll/runs/${id}/add-employee`, { employee_id: m.employee_id }); alert(`${m.name}: ${r.data.message}. Tick "Left" on the row if they have left.`); await load(); }
    catch (err) { alert(err.response?.data?.error || 'Could not add the worker'); }
    finally { setAdding(null); }
  };

  const deleteRun = async () => {
    if (!window.confirm('Delete this draft run? Attendance entered so far will be lost.')) return;
    try { await api.delete(`/payroll/runs/${id}`); navigate('/payroll'); }
    catch (err) { alert(err.response?.data?.error || 'Failed'); }
  };

  if (error) return <div className="p-6 text-red-600">{error}</div>;
  if (!data) return <div className="p-6 text-gray-400">Loading…</div>;

  const { run, lines, leave_balances: leaveBal, paid_holidays: holidays = 0 } = data;
  const editable = ['draft', 'submitted'].includes(run.status);
  const approved = ['approved', 'paid'].includes(run.status);

  const val = (l, k) => edits[l.id]?.[k] !== undefined ? edits[l.id][k] : (l[k] ?? '');
  const setVal = (l, k) => (e) => setEdits(p => ({ ...p, [l.id]: { ...p[l.id], [k]: e.target.value } }));
  const dirty = Object.keys(edits).length > 0;
  // Under a worker's name: their joining date this month, and "Left" — paid for the
  // days worked only, no Sundays or holidays (owner, 1 Dec 2026).
  const nameExtras = (l) => {
    const left = !!val(l, 'left_job') && val(l, 'left_job') !== 'false';
    const joined = l.joined_day && l.joined_day.slice(0, 7) === run.month ? l.joined_day : null;
    return (
      <div className="mt-0.5 flex items-center gap-2 flex-wrap">
        {joined && <span className="text-[10px] font-semibold bg-sky-100 text-sky-800 rounded px-1.5 py-0.5" title="Nothing is paid for the days before this date">Joined {fmtDay(joined)}</span>}
        {editable && canWork ? (
          <label className="flex items-center gap-1 text-[11px] font-normal text-gray-500" title="They have left: pay only the days actually worked — no Sundays or holidays. OT, late cut and advance still apply.">
            <input type="checkbox" checked={left} onChange={e => setEdits(p => ({ ...p, [l.id]: { ...p[l.id], left_job: e.target.checked } }))} /> Left
          </label>
        ) : left ? <span className="text-[10px] font-semibold bg-amber-100 text-amber-800 rounded px-1.5 py-0.5">Left · days worked only</span> : null}
        {editable && canWork && left && <span className="text-[10px] font-semibold bg-amber-100 text-amber-800 rounded px-1.5 py-0.5">pays days worked only</span>}
      </div>
    );
  };

  const saveGrid = async () => {
    if (!dirty) return;
    setSaving(true);
    setWarnings([]);
    try {
      const payload = Object.entries(edits).map(([lineId, ch]) => ({ id: lineId, ...ch }));
      // Attendance fields go to /attendance; owner-only fields to /review
      const attFields = ['present_days', 'absent_days', 'ot_hours', 'late_stay_days', 'left_job', 'remarks', 'sunday_days'];
      const revFields = ['leave_credit_used', 'sick_credit_earned', 'petrol', 'advance_deduction', 'remarks'];
      const att = payload.map(u => Object.fromEntries(Object.entries(u).filter(([k]) => k === 'id' || attFields.includes(k)))).filter(u => Object.keys(u).length > 1);
      const rev = payload.map(u => Object.fromEntries(Object.entries(u).filter(([k]) => k === 'id' || revFields.includes(k)))).filter(u => Object.keys(u).length > 1);
      // Owner's rule (30 Sep 2026): accounts writes, in each changed worker's
      // Remarks box, what was changed and why — one open remark per worker. A
      // worker whose only edit is the remark itself needs nothing more.
      if (!isOwner) {
        const missing = payload
          .filter(u => Object.keys(u).some(k => k !== 'id' && k !== 'remarks'))
          .map(u => lines.find(x => String(x.id) === String(u.id)))
          .filter(l => l && !String(val(l, 'remarks') || '').trim())
          .map(l => l.name);
        if (missing.length) {
          setSaving(false);
          return alert(`Write a remark for each worker you changed: ${missing.join(', ')}.\n\nUse the Remarks box on their row to say what you changed and why.`);
        }
      }
      const warn = [];
      if (att.length) {
        const r = await api.put(`/payroll/runs/${id}/attendance`, { lines: att });
        if (r.data.warnings?.length) warn.push(...r.data.warnings);
      }
      if (canWork && rev.length) {
        const r = await api.put(`/payroll/runs/${id}/review`, { lines: rev });
        if (r.data.warnings?.length) warn.push(...r.data.warnings);
      }
      if (warn.length) setWarnings(warn);
      await load();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const doAction = async (action, confirmMsg) => {
    if (dirty) return alert('Save your changes first.');
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    try { await api.put(`/payroll/runs/${id}/${action}`); load(); }
    catch (err) { alert(err.response?.data?.error || 'Failed'); }
  };

  const markLinePaid = async (lineId) => {
    try { await api.put(`/payroll/runs/${id}/mark-paid`, { line_ids: [lineId] }); load(); }
    catch (err) { alert(err.response?.data?.error || 'Failed'); }
  };

  // The run as it stood before anyone edited pay fields — frozen server-side
  // on the first change. Prints in one clean sheet for comparison.
  const printOriginal = async () => {
    const { data: orig } = await api.get(`/payroll/runs/${id}/original`);
    if (!orig.lines) return alert('No changes have been made yet — the grid you see IS the original.');
    const rows = orig.lines;
    const cell = (v) => (v === null || v === undefined || v === '' ? '—' : v);
    const w = window.open('', '_blank');
    w.document.write(`<!doctype html><html><head><title>Original Payroll — ${orig.month}</title>
      <style>body{font-family:Arial;margin:28px;color:#111}h1{font-size:18px}p{color:#555;font-size:12px}
      table{border-collapse:collapse;width:100%;margin-top:10px}th,td{border:1px solid #bbb;padding:4px 6px;font-size:11px;text-align:right}
      th{background:#f3f4f6}td:first-child,th:first-child{text-align:left}</style></head><body>
      <h1>Original Payroll (before changes) — ${orig.month}</h1>
      <p>Peena Heat Elements | Frozen automatically at the first edit. Compare against the current run and its change log.</p>
      <table><tr><th>Worker</th><th>Group</th><th>Present</th><th>Absent</th><th>OT hrs</th><th>Credit Used</th><th>Petrol</th><th>Advance</th><th>Base</th><th>OT Amt</th><th>Late Cut</th><th>Total</th></tr>
      ${rows.map(r => `<tr><td>${r.employee_name || ''}</td><td>${r.worker_group || ''}</td><td>${cell(r.present_days)}</td><td>${cell(r.absent_days)}</td><td>${cell(r.ot_hours)}</td><td>${cell(r.leave_credit_used)}</td><td>${cell(r.petrol)}</td><td>${cell(r.advance_deduction)}</td><td>${cell(r.base_pay)}</td><td>${cell(r.ot_amount)}</td><td>${cell(r.late_deduction)}</td><td><b>${cell(r.total_payable)}</b></td></tr>`).join('')}
      </table></body></html>`);
    w.document.close(); w.print();
  };

  const labour = lines.filter(l => l.worker_group === 'labour');
  const fixed = lines.filter(l => l.worker_group !== 'labour');
  // Early-leave cut (hand-made sheet, worker's own full day) — column only when used
  const hasEarly = fixed.some(l => Number(l.early_leave_minutes) > 0);
  const hrs = (m) => { const h = Math.floor(m / 60), r = Math.round(m % 60); const f = { 15: '¼', 30: '½', 45: '¾' }[r]; return f ? `${h || ''}${f} h` : r ? `${h} h ${r} m` : `${h} h`; };
  const totalPayable = canWork ? lines.reduce((a, l) => a + Number(l.total_payable || 0), 0) : null;

  const numInput = (l, k, { step = 'any', width = 'w-16', disabled = false } = {}) => (
    editable && !disabled ? (
      <input className={`input text-sm py-1 px-1.5 text-right ${width}`} type="number" step={step} min="0"
        value={val(l, k)} onChange={setVal(l, k)} />
    ) : (
      <span className="text-sm">{Number(l[k] || 0)}</span>
    )
  );

  return (
    <div className="p-6 max-w-[1400px] mx-auto">
      <Link to="/payroll" className="text-sm text-gray-500 hover:text-gray-700 flex items-center gap-1 mb-3">
        <ArrowLeft size={14} /> Back to Payroll
      </Link>

      <div className="flex items-start justify-between mb-5 flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Banknote size={24} className="text-emerald-600" /> Salary — {run.month}
            <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 uppercase ${STATUS_BADGES[run.status]}`}>{run.status}</span>
          </h1>
          <p className="text-gray-500 text-sm mt-0.5">
            {run.working_days} working days
            {holidays > 0 && <> · <span className="text-emerald-700 font-medium">{holidays} paid holiday{holidays > 1 ? 's' : ''}</span></>}
            {canWork && totalPayable != null && <> · Total payable: <span className="font-semibold text-gray-800">{inr(totalPayable)}</span></>}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {run.essl_file && (
            <a className="btn-secondary btn-sm flex items-center gap-1.5 text-xs" href={`/uploads/${run.essl_file}`} target="_blank" rel="noopener noreferrer">
              <FileText size={13} /> ESSL Report
            </a>
          )}
          {editable && (
            <label className="btn-secondary btn-sm flex items-center gap-1.5 text-xs cursor-pointer" title="Upload / re-parse the ESSL report to auto-fill attendance">
              <Upload size={13} /> {run.essl_file ? 'Re-parse ESSL' : 'Upload ESSL'}
              <input type="file" accept=".pdf,image/*" className="hidden"
                onChange={e => { const f = e.target.files[0]; e.target.value = ''; if (f || run.essl_file) reparseEssl(f); }} />
            </label>
          )}
          {isOwner && editable && (
            <button className="btn-secondary btn-sm flex items-center gap-1.5 text-xs text-red-500" onClick={deleteRun} title="Delete this draft run">
              <Trash2 size={13} /> Delete
            </button>
          )}
          {canWork && (
            <button className="btn-secondary btn-sm flex items-center gap-1.5 text-xs"
              onClick={() => downloadExcel(`payroll/${run.month}`, `payroll_${run.month}.xlsx`)}>
              <Download size={13} /> Export
            </button>
          )}
          {canWork && (
            <button className="btn-secondary btn-sm flex items-center gap-1.5 text-xs" onClick={printOriginal}
              title="Print the run exactly as it was before any pay fields were changed">
              <Printer size={13} /> Print Original
            </button>
          )}
          {dirty && (
            <button className="btn-primary flex items-center gap-1.5" onClick={saveGrid} disabled={saving}>
              <Save size={15} /> {saving ? 'Saving…' : 'Save Changes'}
            </button>
          )}
          {!dirty && editable && run.status === 'draft' && (
            <button className="btn-secondary flex items-center gap-1.5" onClick={() => doAction('submit', 'Submit attendance to the owner for review?')}>
              <Send size={15} /> Submit for Review
            </button>
          )}
          {!dirty && isOwner && editable && (
            <button className="btn-primary flex items-center gap-1.5"
              onClick={() => doAction('approve', `Approve ${run.month} salaries? This locks attendance, posts leave credits and settles advances.`)}>
              <CheckCircle size={15} /> Approve Payroll
            </button>
          )}
          {!dirty && isOwner && approved && run.status !== 'paid' && (
            <button className="btn-primary flex items-center gap-1.5"
              onClick={() => doAction('mark-paid', 'Mark ALL salaries as paid?')}>
              <CheckCircle size={15} /> Mark All Paid
            </button>
          )}
        </div>
      </div>

      {editable && missing.length > 0 && (
        <div className="mb-4 text-sm rounded-xl px-4 py-3 bg-red-50 border border-red-200 text-red-800">
          <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={14} /> The attendance report shows these workers at work, but they are not in this payroll:</div>
          {missing.map(m => (
            <div key={m.employee_id} className="flex items-center gap-3 mt-1.5">
              <span>{m.name} — {m.present_days} day{m.present_days === 1 ? '' : 's'} present{m.active ? '' : ' (marked inactive)'}</span>
              {canWork && <button className="btn-secondary btn-sm" onClick={() => addMissing(m)} disabled={adding === m.employee_id}>{adding === m.employee_id ? 'Adding…' : 'Add to this payroll'}</button>}
            </div>
          ))}
        </div>
      )}

      {canWork && <RemarksCopy key={remarksKey} runId={id} editable={editable} dirty={dirty} onApplied={load} />}

      {warnings.length > 0 && (
        <div className="mb-4 text-sm rounded-xl px-4 py-3 bg-amber-50 border border-amber-200 text-amber-800">
          {warnings.map((w, i) => <div key={i} className="flex items-center gap-1.5"><AlertTriangle size={13} /> {w}</div>)}
        </div>
      )}

      {/* ── Per-Day Labour ── */}
      {labour.length > 0 && (
        <Section title="Per-Day Labour" subtitle={`Paid by present days × daily rate · OT = rate ÷ 8 per hour · no paid leave · late past 9:10am cut 30min, +15min per extra 10min${holidays > 0 ? ` · +${holidays} paid festival holiday${holidays > 1 ? 's' : ''}` : ''}`}>
          <table className="w-full">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="table-header text-left">Name</th>
                {canWork && <th className="table-header text-right">Rate/Day</th>}
                <th className="table-header text-right">Present</th>
                <th className="table-header text-right">Absent</th>
                <th className="table-header text-right">OT (hrs)</th>
                <th className="table-header text-right" title="Days punched in after the grace time (auto from ESSL)">Late Days</th>
                {canWork && (
                  <>
                    <th className="table-header text-right">Salary (Present)</th>
                    {holidays > 0 && <th className="table-header text-right">Holiday Pay</th>}
                    <th className="table-header text-right">OT Amt</th>
                    <th className="table-header text-right" title="Graduated late-arrival salary cut">Late Cut</th>
                    <th className="table-header text-right">Advance</th>
                    <th className="table-header text-right">Total</th>
                    <th className="table-header text-center">Paid</th>
                  </>
                )}
                <th className="table-header text-left" title="What was changed for this worker and why. Accounts must fill it for every worker they change.">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {labour.map(l => (
                <tr key={l.id} className="hover:bg-gray-50">
                  <td className="table-cell text-sm font-medium text-gray-800">{l.name}{nameExtras(l)}</td>
                  {canWork && <td className="table-cell text-right text-sm">{inr(l.daily_rate || 0)}</td>}
                  <td className="table-cell text-right">{numInput(l, 'present_days')}</td>
                  <td className="table-cell text-right">{numInput(l, 'absent_days')}</td>
                  <td className="table-cell text-right">{numInput(l, 'ot_hours')}</td>
                  <td className="table-cell text-right text-sm" title={l.late_cut_minutes ? `${l.late_cut_minutes} min cut` : ''}>{Number(l.late_days) || 0}</td>
                  {canWork && (
                    <>
                      <td className="table-cell text-right text-sm">{inr(l.base_pay)}</td>
                      {holidays > 0 && <td className="table-cell text-right text-sm text-emerald-700">{inr(l.holiday_pay || 0)}</td>}
                      <td className="table-cell text-right text-sm">{inr(l.ot_amount)}</td>
                      <td className="table-cell text-right text-sm text-red-600">{Number(l.late_deduction) ? `−${inr(l.late_deduction)}` : '—'}</td>
                      <td className="table-cell text-right">
                        {editable ? (
                          <input className="input text-sm py-1 px-1.5 text-right w-20" type="number" step="any" min="0"
                            value={val(l, 'advance_deduction')} onChange={setVal(l, 'advance_deduction')} />
                        ) : <span className="text-sm">{inr(l.advance_deduction)}</span>}
                      </td>
                      <td className="table-cell text-right text-sm font-bold">{inr(l.total_payable)}</td>
                      <td className="table-cell text-center">
                        {approved ? (
                          l.paid ? <CheckCircle size={15} className="inline text-green-600" />
                            : (isOwner ? <button className="text-xs text-brand-600 hover:underline" onClick={() => markLinePaid(l.id)}>mark</button> : '—')
                        ) : '—'}
                      </td>
                    </>
                  )}
                  <td className="table-cell">
                    {editable ? (
                      <input className="input text-sm py-1 px-1.5 w-48" placeholder="What changed and why" value={val(l, 'remarks') || ''} onChange={setVal(l, 'remarks')} />
                    ) : <span className="text-xs text-gray-500">{l.remarks || '—'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {/* ── Fixed Salary (Admin + Production) ── */}
      {fixed.length > 0 && (
        <Section title="Fixed Salary — Admin & Production"
          subtitle="Salary ÷ 30 per day, every month (all fixed groups) · OT = day pay ÷ 8 per hour · paid leave same pool (max 5 carried to next year, >7 together capped) · Admin: 1/month + 1 extra (Sick +) for 16+ days past 6:30pm in the month · Production: 2/month · Production (no leave): every absence deducts · Late cut: no-leave past 9:10 (30/45/60…), with-leave past 9:20 & admin past 10:20 (60/75/90…)">
          <table className="w-full">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="table-header text-left">Name</th>
                <th className="table-header text-left">Type</th>
                {canWork && <th className="table-header text-right">Salary</th>}
                <th className="table-header text-right">Absent</th>
                <th className="table-header text-right">OT (hrs)</th>
                <th className="table-header text-right" title="Sundays worked (from the machine, or added from a remark). Each earns +1 day's pay on top of the salary, so that Sunday is paid double. Half day = ½">Sundays</th>
                <th className="table-header text-right" title="Admin: days the worker stayed till 6:30 pm or later. A worker with her own full day set (e.g. 10:30–6:30): days she worked 30 min extra on top of it. 16 or more = Sick + 1">6:30 Stays</th>
                <th className="table-header text-right" title="Days punched in after the grace time (auto from ESSL)">Late Days</th>
                {canWork && (
                  <>
                    <th className="table-header text-right" title="Paid leaves the worker can use this month: what they started the month with + this month's +1 (admin) / +2 (production) + Sick + (shown small underneath). Credit Used can go up to this. '→ N left' shows what carries into next month.">Leaves Avail.</th>
                    <th className="table-header text-right" title="Absences to charge against leave credit (no salary cut)">Credit Used</th>
                    <th className="table-header text-right" title="Admin only: 1 extra paid leave when they stayed till 6:30 pm or later on 16 or more days this month (never more than 1)">Sick +</th>
                    <th className="table-header text-right">Absent Ded.</th>
                    <th className="table-header text-right" title="Graduated late-arrival salary cut">Late Cut</th>
                    {hasEarly && <th className="table-header text-right" title="Time missed inside the worker's own full day on a hand-made sheet, cut at day pay ÷ 8 per hour">Early Leave</th>}
                    <th className="table-header text-right">OT Amt</th>
                    <th className="table-header text-right" title="+1 day's pay for each Sunday worked">Sunday Pay</th>
                    <th className="table-header text-right">Petrol</th>
                    <th className="table-header text-right">Advance</th>
                    <th className="table-header text-right">Total</th>
                    <th className="table-header text-center">Paid</th>
                  </>
                )}
                <th className="table-header text-left" title="What was changed for this worker and why. Accounts must fill it for every worker they change.">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {fixed.map(l => (
                <tr key={l.id} className={`hover:bg-gray-50 ${l.long_leave_flag ? 'bg-red-50/50' : ''}`}>
                  <td className="table-cell text-sm font-medium text-gray-800">
                    {l.name}
                    {l.long_leave_flag && <span className="ml-1.5 text-[9px] font-bold bg-red-100 text-red-700 rounded px-1 py-0.5" title="More than 7 leaves together">&gt;7 LEAVES</span>}
                    {nameExtras(l)}
                  </td>
                  <td className="table-cell text-xs text-gray-500">
                    {l.worker_group === 'fixed_admin' ? 'Admin (8h)'
                      : l.worker_group === 'fixed_production_nl' ? 'Production (10h, no leave)'
                      : 'Production (10h)'}
                  </td>
                  {canWork && <td className="table-cell text-right text-sm">{inr(l.monthly_salary || 0)}</td>}
                  <td className="table-cell text-right">{numInput(l, 'absent_days')}</td>
                  <td className="table-cell text-right">{numInput(l, 'ot_hours')}</td>
                  <td className="table-cell text-right">{numInput(l, 'sunday_days', { step: '0.5' })}</td>
                  <td className="table-cell text-right">
                    {l.worker_group === 'fixed_admin'
                      ? (<>{numInput(l, 'late_stay_days', { step: '1' })}
                          {l.full_day_start && <span className="block text-[10px] text-gray-400" title="Her own full day: a day counts when she works 30 min extra on top of it">{l.full_day_start}–{l.full_day_end} +30m</span>}</>)
                      : <span className="text-sm text-gray-300">—</span>}
                  </td>
                  <td className="table-cell text-right text-sm" title={l.late_cut_minutes ? `${l.late_cut_minutes} min cut` : ''}>{Number(l.late_days) || 0}</td>
                  {canWork && (
                    <>
                      {/* Leave columns only for groups that have paid leave */}
                      {l.worker_group === 'fixed_production_nl' ? (
                        <>
                          <td className="table-cell text-right text-sm text-gray-300">—</td>
                          <td className="table-cell text-right text-sm text-gray-300">—</td>
                          <td className="table-cell text-right text-sm text-gray-300">—</td>
                        </>
                      ) : (
                        <>
                          <td className="table-cell text-right text-sm font-semibold">
                            {(() => {
                              // The box shows the leave the worker can use THIS month
                              // (owner, 2 Jan 2027: "they can use the leave from the
                              // same month") = started with + this month's accrual +
                              // Sick +, with that sum written under it; the small
                              // "→ N left" is what carries into next month. (2 Oct
                              // 2026 to 2 Jan 2027 it showed the starting balance.)
                              const carried = Number(leaveBal?.[l.employee_id] ?? 0);
                              const accrual = l.worker_group === 'fixed_admin' ? 1 : l.worker_group === 'fixed_production' ? 2 : 0;
                              const sickPlus = l.worker_group === 'fixed_admin' ? (Number(val(l, 'sick_credit_earned')) || 0) : 0;
                              const used = Number(val(l, 'leave_credit_used')) || 0;
                              const avail = carried;
                              const usable = carried + accrual + sickPlus;
                              const left = usable - used;
                              return (
                                <span className="inline-flex items-center gap-1">
                                  <span title={`Can use ${usable} this month: started with ${avail} + ${accrual} this month${sickPlus ? ` + ${sickPlus} Sick +` : ''}${used ? ` · using ${used} → ${left} left for next month` : ''}`}
                                    className={usable < 0 ? 'text-red-600' : ''}>
                                    {usable}
                                    {used > 0 && (
                                      <span className={`font-normal text-[10px] ml-1 ${left < 0 ? 'text-red-600' : 'text-gray-400'}`}>→ {left} left</span>
                                    )}
                                    <span className="block font-normal text-[10px] text-gray-400">{avail} + {accrual}{sickPlus ? ` + ${sickPlus}` : ''}</span>
                                  </span>
                                  {/* Leaves available is the owner's to set — accounts
                                      works the run but cannot move a leave balance. */}
                                  {isOwner && (
                                    <button type="button" className="p-0.5 text-gray-300 hover:text-brand-600" title="Edit the leave they started the month with (posts a manual leave-ledger adjustment)"
                                      onClick={() => adjustCarried(l, carried)}>
                                      <Pencil size={11} />
                                    </button>
                                  )}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="table-cell text-right">
                            {editable ? (
                              <input className="input text-sm py-1 px-1.5 text-right w-14" type="number" step="0.5" min="0"
                                value={val(l, 'leave_credit_used')} onChange={setVal(l, 'leave_credit_used')} />
                            ) : <span className="text-sm">{Number(l.leave_credit_used)}</span>}
                          </td>
                          <td className="table-cell text-right">
                            {l.worker_group === 'fixed_admin'
                              ? (editable ? (
                                  <input className="input text-sm py-1 px-1.5 text-right w-14" type="number" step="1" min="0"
                                    value={val(l, 'sick_credit_earned')} onChange={setVal(l, 'sick_credit_earned')} />
                                ) : <span className="text-sm">{Number(l.sick_credit_earned)}</span>)
                              : <span className="text-sm text-gray-300">—</span>}
                          </td>
                        </>
                      )}
                      <td className="table-cell text-right text-sm text-red-600">{inr(l.absent_deduction)}</td>
                      <td className="table-cell text-right text-sm text-red-600">{Number(l.late_deduction) ? `−${inr(l.late_deduction)}` : '—'}</td>
                      {hasEarly && (
                        <td className="table-cell text-right text-sm text-red-600">
                          {Number(l.early_leave_minutes) > 0 ? (<>−{inr(l.early_leave_deduction)}<span className="block text-[10px] text-gray-400">{hrs(Number(l.early_leave_minutes))}</span></>) : '—'}
                        </td>
                      )}
                      <td className="table-cell text-right text-sm">{inr(l.ot_amount)}</td>
                      <td className="table-cell text-right text-sm text-green-700">{Number(l.sunday_pay) ? `+${inr(l.sunday_pay)}` : '—'}</td>
                      <td className="table-cell text-right">
                        {l.worker_group === 'fixed_production_nl'
                          ? <span className="text-sm text-gray-300">—</span>
                          : editable ? (
                            <input className="input text-sm py-1 px-1.5 text-right w-20" type="number" step="any" min="0"
                              value={val(l, 'petrol')} onChange={setVal(l, 'petrol')} />
                          ) : <span className="text-sm">{inr(l.petrol)}</span>}
                      </td>
                      <td className="table-cell text-right">
                        {editable ? (
                          <input className="input text-sm py-1 px-1.5 text-right w-20" type="number" step="any" min="0"
                            value={val(l, 'advance_deduction')} onChange={setVal(l, 'advance_deduction')} />
                        ) : <span className="text-sm">{inr(l.advance_deduction)}</span>}
                      </td>
                      <td className="table-cell text-right text-sm font-bold">{inr(l.total_payable)}</td>
                      <td className="table-cell text-center">
                        {approved ? (
                          l.paid ? <CheckCircle size={15} className="inline text-green-600" />
                            : (isOwner ? <button className="text-xs text-brand-600 hover:underline" onClick={() => markLinePaid(l.id)}>mark</button> : '—')
                        ) : '—'}
                      </td>
                    </>
                  )}
                  <td className="table-cell">
                    {editable ? (
                      <input className="input text-sm py-1 px-1.5 w-48" placeholder="What changed and why" value={val(l, 'remarks') || ''} onChange={setVal(l, 'remarks')} />
                    ) : <span className="text-xs text-gray-500">{l.remarks || '—'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {canWork && changes.length > 0 && (
        <div className="card p-4 mt-4">
          <div className="font-semibold text-sm mb-2">Change log — what was edited and why</div>
          <div className="space-y-2">
            {changes.map(c => (
              <div key={c.id} className="text-xs border-l-2 border-amber-300 pl-2.5 py-0.5">
                <span className="font-medium text-gray-800">{c.employee_name}</span>
                {' — '}
                {(Array.isArray(c.changes) ? c.changes : []).map((d, i) => (
                  <span key={i} className="text-gray-600">{i > 0 && '; '}{d.field}: {String(d.from ?? '—')} → <b>{String(d.to ?? '—')}</b></span>
                ))}
                {c.remark && <span className="text-amber-700"> · “{c.remark}”</span>}
                <span className="text-gray-400"> · {c.changed_by_name || ''} {fmtDateTime(c.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, subtitle, children }) {
  return (
    <div className="mb-6">
      <h2 className="text-sm font-semibold text-gray-800">{title}</h2>
      <p className="text-[11px] text-gray-400 mb-2">{subtitle}</p>
      <div className="card overflow-x-auto">{children}</div>
    </div>
  );
}
