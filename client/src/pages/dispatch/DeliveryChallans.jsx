// Dispatch → Delivery Challans (owner, 31 Dec 2026): every Electronic Delivery
// Challan, a new one for anything (purchase goods passed on, returns, job work,
// samples), and each challan's print, transport details, the owner's OK and
// cancelling. A challan is never deleted — a cancelled one keeps its number.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Printer, RefreshCw, FileText } from 'lucide-react';
import api from '../../lib/api';
import Modal from '../../components/ui/Modal';
import { useAuthStore } from '../../store/authStore';
import { fmtDate } from '../../lib/utils';
import { openChallanPrint, challanState, reasonLabel, money } from '../../lib/challans';
import ChallanForm from './ChallanForm';
import { PlatersBox, PlatingReturnPanel } from '../../components/PlatingChallan';

export default function DeliveryChallans() {
  const { user } = useAuthStore();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [making, setMaking] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [made, setMade] = useState(null);
  const [params, setParams] = useSearchParams();
  const canMake = ['owner', 'accounts'].includes(user?.role);

  const load = () => api.get('/challans').then(r => { setRows(r.data); setError(''); })
    .catch(e => setError(e.response?.data?.error || 'Could not load the challans'));
  useEffect(() => { load(); }, []);
  useEffect(() => { const id = Number(params.get('open')); if (id > 0) setOpenId(id); }, [params]);
  const close = () => { setOpenId(null); if (params.get('open')) { params.delete('open'); setParams(params, { replace: true }); } };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><FileText size={22} className="text-brand-600" /> Delivery Challans</h1>
          <p className="text-sm text-gray-500 mt-1 max-w-3xl">
            Electronic Delivery Challans — goods that leave without a tax invoice. Make one here for anything (purchase goods passed on, returns,
            job work, samples); for a job card, make it on the Dispatch screen and it goes instead of the invoice.
          </p>
        </div>
        <div className="flex gap-2 flex-shrink-0">
          <button className="btn-secondary flex items-center gap-1.5" onClick={load}><RefreshCw size={15} /> Refresh</button>
          {canMake && <button className="btn-primary flex items-center gap-1.5" onClick={() => setMaking(true)}><Plus size={15} /> New challan</button>}
        </div>
      </div>

      {made && (
        <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-800 flex items-center gap-3">
          <span>Challan <b>{made.challan_no}</b> made{made.needs_owner_ok ? ' — it waits for the owner\'s OK before it can be printed' : ''}.</span>
          {!made.needs_owner_ok && <button className="btn-secondary btn-sm flex items-center gap-1" onClick={() => openChallanPrint(made.id)}><Printer size={13} /> Print</button>}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {user?.role === 'owner' && <StampBox />}
      {canMake && <PlatersBox />}

      <div className="card overflow-x-auto">
        {!rows ? <p className="p-8 text-center text-gray-400">Loading…</p> : !rows.length ? (
          <p className="p-8 text-center text-gray-400">No challans yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500 uppercase tracking-wide">
              <tr>
                <th className="text-left px-4 py-2">Challan</th><th className="text-left px-4 py-2">Date</th><th className="text-left px-4 py-2">Consignee</th>
                <th className="text-left px-4 py-2">Reason</th><th className="text-right px-4 py-2">Value (₹)</th><th className="text-left px-4 py-2">For</th>
                <th className="text-left px-4 py-2">State</th><th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map(ch => {
                const st = challanState(ch);
                return (
                  <tr key={ch.id} className={`hover:bg-brand-50/40 cursor-pointer ${ch.status === 'cancelled' ? 'text-gray-400' : ''}`} onClick={() => setOpenId(ch.id)}>
                    <td className="px-4 py-2.5 font-semibold whitespace-nowrap">{ch.challan_no}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{fmtDate(ch.challan_date)}</td>
                    <td className="px-4 py-2.5">{ch.consignee_name}</td>
                    <td className="px-4 py-2.5">{reasonLabel(ch.reason, ch.reason_other)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{money(ch.total_value)}</td>
                    <td className="px-4 py-2.5 text-xs text-gray-600">{ch.kind === 'plating'
                      ? `Plating · ${(ch.plating_cards || []).map(c => c.job_card_no).join(', ')}`
                      : [ch.job_card_no, ch.order_code, ch.query_no, ch.po_number && `PO ${ch.po_number}`].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="px-4 py-2.5"><span className={`text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${st.cls}`}>{st.label}</span></td>
                    <td className="px-4 py-2.5 text-right" onClick={e => e.stopPropagation()}>
                      {!(ch.needs_owner_ok && !ch.owner_ok_at && ch.status === 'issued') && (
                        <button className="btn-ghost btn-sm flex items-center gap-1" onClick={() => openChallanPrint(ch.id)}><Printer size={13} /> Print</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {making && (
        <Modal open title="New delivery challan" onClose={() => setMaking(false)} size="full">
          <ChallanForm onCancel={() => setMaking(false)} onSaved={(r) => { setMaking(false); setMade(r); load(); }} />
        </Modal>
      )}
      {openId && <ChallanDetail id={openId} onClose={close} onChanged={load} />}
    </div>
  );
}

// One challan: what it says, its transport details (editable while issued),
// the owner's OK, cancelling.
export function ChallanDetail({ id, onClose, onChanged }) {
  const { user } = useAuthStore();
  const [ch, setCh] = useState(null);
  const [t, setT] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const load = () => api.get(`/challans/${id}`).then(r => {
    setCh(r.data);
    setT({ transporter: r.data.transporter || '', lr_no: r.data.lr_no || '', vehicle_no: r.data.vehicle_no || '', eway_bill_no: r.data.eway_bill_no || '', packages: r.data.packages || '' });
  }).catch(e => setError(e.response?.data?.error || 'Could not open the challan'));
  useEffect(() => { load(); }, [id]);

  const act = async (fn, done) => {
    setBusy(true); setError(''); setMsg('');
    try { await fn(); setMsg(done); await load(); onChanged?.(); } catch (e) { setError(e.response?.data?.error || 'Could not save — try again.'); }
    setBusy(false);
  };
  const canEdit = ['owner', 'accounts'].includes(user?.role) && ch?.status === 'issued';
  const waiting = ch && ch.status === 'issued' && ch.needs_owner_ok && !ch.owner_ok_at;
  const st = challanState(ch);

  return (
    <Modal open title={ch ? `${ch.challan_no} — ${ch.consignee_name}` : 'Delivery challan'} onClose={onClose} size="xl">
      {!ch ? <p className="text-gray-400 p-4">{error || 'Loading…'}</p> : (
        <div className="space-y-4 text-sm">
          <div className="flex items-center gap-3 flex-wrap">
            <span className={`text-xs px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
            <span className="text-gray-500">{fmtDate(ch.challan_date)} · {reasonLabel(ch.reason, ch.reason_other)} · ₹{money(ch.total_value)}</span>
            {ch.order_code && <Link className="text-brand-600 hover:underline" to={`/orders/${ch.order_id}`}>{ch.order_code}</Link>}
            {ch.job_card_no && <span className="text-gray-500">card {ch.job_card_no}</span>}
            {ch.query_no && <Link className="text-brand-600 hover:underline" to={`/customer-queries/${ch.query_id}`}>{ch.query_no}</Link>}
            {ch.po_number && <Link className="text-brand-600 hover:underline" to={`/purchases/${ch.po_id}`}>PO {ch.po_number}</Link>}
            {ch.card_status_at_issue && !['qc_approved'].includes(ch.card_status_at_issue) && <span className="text-xs text-sky-700">made while the card was {String(ch.card_status_at_issue).replace(/_/g, ' ')}</span>}
            {!waiting && <button className="btn-primary btn-sm ml-auto flex items-center gap-1" onClick={() => openChallanPrint(ch.id)}><Printer size={13} /> Print</button>}
          </div>

          {waiting && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 flex items-center gap-3">
              <span className="flex-1">A normal order going on a challan instead of an invoice — waiting for the owner's OK. It cannot be printed or dispatched until then.</span>
              {user?.role === 'owner' && <button className="btn-primary btn-sm" disabled={busy} onClick={() => act(() => api.post(`/challans/${ch.id}/ok`), 'OK given.')}>Give OK</button>}
            </div>
          )}
          {ch.status === 'cancelled' && (
            <p className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-gray-600">Cancelled by {ch.cancelled_by_name || '—'}: {ch.cancel_reason}</p>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">Consignee</div>
              <div className="font-semibold">{ch.consignee_name}</div>
              <div className="whitespace-pre-line text-gray-700">{ch.consignee_address}</div>
              {ch.consignee_gstin && <div>GSTIN {ch.consignee_gstin}</div>}
              <div className="text-gray-500">Place of supply: {ch.place_of_supply}</div>
            </div>
            <div>
              <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">Reason</div>
              <div className="font-semibold">{reasonLabel(ch.reason, ch.reason_other)}</div>
              {ch.details && <div className="text-gray-700 whitespace-pre-line">{ch.details}</div>}
              <div className="text-xs text-gray-400 mt-1">Made by {ch.created_by_name || '—'}{ch.owner_ok_at ? ` · OK by ${ch.owner_ok_by_name || 'owner'}` : ''}</div>
            </div>
          </div>

          <table className="w-full border border-gray-200 text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Description</th><th className="px-2 py-1">HSN</th><th className="px-2 py-1">Qty</th><th className="px-2 py-1">Unit</th>
              <th className="px-2 py-1">Weight (kg)</th><th className="text-right px-2 py-1">Value (₹)</th>
            </tr></thead>
            <tbody>{(ch.lines || []).map((l, i) => (
              <tr key={i} className="border-t border-gray-100">
                <td className="px-2 py-1"><b>{l.description}</b>{l.sub && <div className="text-xs text-gray-500">{l.sub}</div>}</td>
                <td className="px-2 py-1 text-center">{l.hsn}</td><td className="px-2 py-1 text-center">{l.qty}</td><td className="px-2 py-1 text-center">{l.unit}</td>
                <td className="px-2 py-1 text-center">{l.weight_kg ?? ''}</td>
                <td className="px-2 py-1 text-right tabular-nums">{money(l.value)}{l.incl_gst ? ' (incl. GST)' : ''}</td>
              </tr>
            ))}</tbody>
          </table>

          {ch.kind === 'plating' && <PlatingInfo ch={ch} canAct={canEdit} onChanged={() => { load(); onChanged?.(); }} />}

          {t && (
            <div className="rounded-xl border border-gray-200 p-3">
              <div className="text-xs text-gray-500 uppercase tracking-wide mb-2">Transport {canEdit && <span className="normal-case">— can be filled in now and printed again</span>}</div>
              <div className="grid grid-cols-5 gap-2">
                {[['transporter', 'Transporter'], ['lr_no', 'LR / GR No.'], ['vehicle_no', 'Vehicle No.'], ['eway_bill_no', 'E-way Bill No.'], ['packages', 'No. of Packages']].map(([k, label]) => (
                  <div key={k}><label className="label">{label}</label>
                    <input className="input text-sm" disabled={!canEdit} value={t[k]} onChange={e => setT(p => ({ ...p, [k]: k === 'vehicle_no' ? e.target.value.toUpperCase() : e.target.value }))} /></div>
                ))}
              </div>
              {(ch.missing || []).filter(m => m.startsWith('the e-way')).map(m => <p key={m} className="text-xs text-amber-700 mt-2">Needed before dispatch: {m}.</p>)}
              {canEdit && <button className="btn-secondary btn-sm mt-2" disabled={busy} onClick={() => act(() => api.put(`/challans/${ch.id}/transport`, t), 'Transport details saved.')}>Save transport details</button>}
            </div>
          )}

          {msg && <p className="text-green-700">{msg}</p>}
          {error && <p className="text-red-600">{error}</p>}

          {canEdit && (
            <div className="border-t border-gray-100 pt-3">
              {!cancelling ? (
                <button className="text-xs text-red-600 hover:underline" onClick={() => setCancelling(true)}>Cancel this challan…</button>
              ) : (
                <div className="flex items-center gap-2">
                  <input className="input text-sm flex-1" value={why} onChange={e => setWhy(e.target.value)} placeholder="Why is it cancelled? (the number is kept, marked CANCELLED)" />
                  <button className="btn-danger btn-sm" disabled={busy || why.trim().length < 3} onClick={() => act(() => api.post(`/challans/${ch.id}/cancel`, { reason: why }), 'Cancelled.').then(() => setCancelling(false))}>Cancel challan</button>
                  <button className="btn-ghost btn-sm" onClick={() => setCancelling(false)}>Keep it</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// A plating challan: its cards (pieces sent on it and back), the porter money
// going and coming, "Goods came back" and "take off" for accounts.
function PlatingInfo({ ch, canAct, onChanged }) {
  const [back, setBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cards = ch.plating_cards || [];
  const out = cards.filter(c => !c.returned);
  // Sent by mistake / added to the wrong challan: the card comes off, In Plating unticks.
  const takeOff = async (c) => {
    const why = window.prompt(`Take ${c.job_card_no} (${Number(c.qty)} pcs) off ${ch.challan_no}?\n\nIts In Plating is unticked and the challan is printed again without it. Why?`);
    if (why == null) return;
    setError(''); setBusy(true);
    try { await api.post(`/plating/challans/${ch.id}/remove-card`, { job_card_id: c.job_card_id, reason: why }); onChanged(); }
    catch (e) { setError(e?.response?.data?.error || 'Could not take it off.'); }
    setBusy(false);
  };
  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3 space-y-2">
      <div className="text-xs text-violet-900 uppercase tracking-wide">Plating — {ch.returnable ? 'returnable' : 'not returnable (the plater keeps the goods)'} · signed VMS, no stamp</div>
      <div className="flex flex-wrap gap-2">
        {cards.map(c => (
          <span key={c.job_card_id} className={`text-xs px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${c.returned ? 'bg-green-50 text-green-700 border-green-200' : c.back > 0 ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-white text-gray-700 border-gray-200'}`}>
            {c.job_card_no} · {Number(c.qty)} pcs
            {ch.returnable ? (c.returned ? (c.back >= c.qty ? ' · back' : ` · ${c.back} back, rest rejected`) : c.back > 0 ? ` · ${c.back} back, ${c.qty - c.back} at the plater` : ' · at the plater') : ''}
            {canAct && cards.length > 1 && !c.back && !c.returned && (
              <button className="ml-1 text-gray-400 hover:text-red-600" disabled={busy} title="Take this card off the challan" onClick={() => takeOff(c)}>×</button>
            )}
          </span>
        ))}
      </div>
      {(ch.plating_trips || []).length > 0 && (
        <div className="text-xs text-gray-600">Porter: {(ch.plating_trips || []).map(t => `${t.direction === 'sent' ? 'going' : 'back'} ${t.date} — ${t.paid_to}, ₹${money(t.amount)}`).join(' · ')}</div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {canAct && ch.returnable && out.length > 0 && (back
        ? <PlatingReturnPanel challan={ch} onCancel={() => setBack(false)} onDone={() => { setBack(false); onChanged(); }} />
        : <button className="btn-secondary btn-sm" onClick={() => setBack(true)}>Goods came back…</button>)}
    </div>
  );
}

// Owner only: the signatory stamp printed on every challan, uploaded once.
function StampBox() {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState(null);
  const load = () => api.get('/challans/stamp').then(r => {
    setInfo(r.data);
    if (r.data.has_stamp) api.get('/challans/stamp/image', { responseType: 'blob' }).then(b => setPreview(URL.createObjectURL(b.data))).catch(() => {});
  }).catch(() => setInfo({ has_stamp: false }));
  useEffect(() => { load(); }, []);
  const upload = (file) => {
    if (!file) return;
    setMsg('');
    const fd = new FormData();
    fd.append('stamp', file);
    setBusy(true);
    api.put('/challans/stamp', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      .then(() => { setMsg('Stamp saved — it prints on every challan from now.'); load(); })
      .catch(e => setMsg(e.response?.data?.error || 'Could not save the stamp.'))
      .finally(() => setBusy(false));
  };
  if (!info) return null;
  return (
    <div className={`rounded-lg border px-4 py-2.5 text-sm flex items-center gap-4 ${info.has_stamp ? 'border-gray-200 bg-white' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
      {preview && <img src={preview} alt="Stamp specimen" className="h-12 w-auto select-none pointer-events-none" draggable={false} />}
      <span className="flex-1">
        {info.has_stamp
          ? 'Your stamp is on file (only you see this box). No one can view or download it — not even here: this is a SPECIMEN copy. Each challan prints it with its own number and date written across it, blurred on screen and sharp only on paper / PDF.'
          : 'No signatory stamp yet — challans print with an empty signature box. Upload your stamp image (PNG or JPG) once. No one can view or download it after that; each challan prints it with its own number and date across it.'}
        {msg && <span className="ml-2 font-medium">{msg}</span>}
      </span>
      <label className={`btn-secondary btn-sm cursor-pointer ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
        {info.has_stamp ? 'Change stamp' : 'Upload stamp'}
        <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={e => upload(e.target.files?.[0])} />
      </label>
    </div>
  );
}
