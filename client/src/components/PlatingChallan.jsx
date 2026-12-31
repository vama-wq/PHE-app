// Plating challans (owner, 31 Dec 2026). Goods going to a plater leave on a
// returnable delivery challan with the porter's money entered at the same time
// (taken from Cash in Hand); the return trip is entered when they come back.
//  • PlatingSendPanel   — production at stage 16 "In Plating", accounts from
//                          Delivery Challans → New challan → Plating
//  • PlatingReturnPanel — production at stage 17 "Plating Completed", accounts
//                          from the challan ("Goods came back")
//  • PlatersBox         — the plater list with each address and GSTIN (owner, accounts)
// The server checks and saves everything (server/src/lib/platingChallan.js).
import { useEffect, useMemo, useState } from 'react';
import { Printer, Plus, Trash2, AlertTriangle, CheckCircle, Pencil } from 'lucide-react';
import api from '../lib/api';
import { openChallanPrint, money, placeOfSupply, isGstin } from '../lib/challans';

const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const errOf = (e, fallback) => e?.response?.data?.error || fallback;

export function usePlatingVendors() {
  const [vendors, setVendors] = useState([]);
  const reload = () => api.get('/plating/vendors').then(r => setVendors(r.data || [])).catch(() => {});
  useEffect(() => { reload(); }, []);
  return { vendors, reload };
}

// Porter, vehicle, money, date — the same four boxes going and coming back.
function PorterFields({ v, set }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
      <div><label className="label">Porter / who takes it <span className="text-red-500">*</span></label>
        <input className="input text-sm" value={v.porter} onChange={e => set('porter', e.target.value)} placeholder="e.g. Porter, Patel Hardik" /></div>
      <div><label className="label">Vehicle no.</label>
        <input className="input text-sm" value={v.vehicle_no} onChange={e => set('vehicle_no', e.target.value.toUpperCase())} placeholder="optional" /></div>
      <div><label className="label">Paid to porter (₹, cash) <span className="text-red-500">*</span></label>
        <input className="input text-sm" type="number" min="0" step="1" value={v.amount} onChange={e => set('amount', e.target.value)} placeholder="0 if nothing" /></div>
      <div><label className="label">Date</label>
        <input className="input text-sm" type="date" max={todayIst()} value={v.date} onChange={e => set('date', e.target.value)} /></div>
    </div>
  );
}

// ── Send to a plater ─────────────────────────────────────────────────────────
// cardId: the card whose "In Plating" is being ticked (always on the challan).
// beforeSend(vendorName): production's stage save, run once after the checks pass.
export function PlatingSendPanel({ cardId = null, beforeSend = null, ready = true, notReadyHint = '', onVendorChange, onDone, onCancel }) {
  const { vendors } = usePlatingVendors();
  const [vendorId, setVendorId] = useState('');
  const [lines, setLines] = useState([]);          // { card, qty, per_pc, hsn, locked }
  const [pool, setPool] = useState([]);
  const [find, setFind] = useState('');
  const [v, setV] = useState({ porter: '', vehicle_no: '', amount: '', date: todayIst() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stageSaved, setStageSaved] = useState(false);
  const [made, setMade] = useState(null);
  const set = (k, val) => setV(p => ({ ...p, [k]: val }));
  const toLine = (c, locked = false) => ({ card: c, qty: String(c.net_qty || c.qty || ''), per_pc: c.last_value_pc != null ? String(c.last_value_pc) : '', hsn: c.last_hsn || '', locked });

  useEffect(() => {
    if (cardId) api.get(`/plating/cards/${cardId}`).then(r => setLines([toLine(r.data, true)])).catch(e => setError(errOf(e, 'Could not load the job card.')));
    api.get('/plating/sendable').then(r => setPool(r.data || [])).catch(() => {});
  }, [cardId]);

  const vendor = vendors.find(x => String(x.id) === String(vendorId));
  const pickVendor = (id) => { setVendorId(id); onVendorChange?.(vendors.find(x => String(x.id) === String(id))?.name || ''); };
  const chosen = new Set(lines.map(l => l.card.id));
  const options = useMemo(() => {
    const q = find.trim().toLowerCase();
    return pool.filter(c => !chosen.has(c.id) && (!q || [c.job_card_no, c.order_code, c.customer_code, c.drawing_number].some(x => String(x || '').toLowerCase().includes(q)))).slice(0, 30);
  }, [pool, find, lines]);
  const setLine = (i, k, val) => setLines(p => p.map((l, j) => (j === i ? { ...l, [k]: val } : l)));
  const total = lines.reduce((a, l) => a + (Number(l.per_pc) || 0) * (Number(l.qty) || 0), 0);

  const payload = () => ({
    vendor_id: vendorId, porter: v.porter, vehicle_no: v.vehicle_no, amount: v.amount, date: v.date,
    card_ids: lines.map(l => l.card.id),
    lines: lines.map(l => ({ job_card_id: l.card.id, qty: l.qty, hsn: l.hsn,
      value: l.per_pc === '' ? '' : Math.round((Number(l.per_pc) || 0) * (Number(l.qty) || 0) * 100) / 100 })),
  });

  const submit = async () => {
    setError('');
    if (!vendorId) return setError('Pick the plater.');
    if (!lines.length) return setError('Add the job cards going to the plater.');
    setBusy(true);
    let ticked = stageSaved;
    try {
      await api.post('/plating/send', { ...payload(), check_only: true });
      if (beforeSend && !ticked) { await beforeSend(vendor?.name || ''); ticked = true; setStageSaved(true); }
      const r = await api.post('/plating/send', payload());
      setMade(r.data);
    } catch (e) {
      const msg = errOf(e, 'Could not make the challan — try again.');
      setError(ticked && beforeSend ? `In Plating is ticked, but the challan was not made: ${msg} Fix it and press the button again.` : msg);
    }
    setBusy(false);
  };

  if (made) {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-4 space-y-3">
        <div className="flex items-center gap-2 text-green-800 font-semibold"><CheckCircle size={18} /> Challan {made.challan_no} made — goods to {vendor?.name}</div>
        <p className="text-sm text-green-800">Download it and send it with the goods. The porter's money is in the Account Statement (Cash in Hand), linked to this challan.</p>
        <div className="flex gap-2">
          <button className="btn-primary flex items-center gap-1.5" onClick={() => openChallanPrint(made.id)}><Printer size={15} /> Download challan</button>
          <button className="btn-secondary" onClick={() => onDone?.(made)}>Done</button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3 space-y-3">
      <div className="text-sm font-semibold text-violet-900">Plating challan — returnable, goes with the goods</div>
      <div>
        <label className="label">Plater <span className="text-red-500">*</span></label>
        <select className="input text-sm" value={vendorId} onChange={e => pickVendor(e.target.value)}>
          <option value="">Select the plater…</option>
          {vendors.filter(x => x.active).map(x => <option key={x.id} value={x.id}>{x.name}{x.one_way ? ' (keeps the goods — not returnable)' : ''}{!x.ready ? ' — address needed' : ''}</option>)}
        </select>
        {vendor && !vendor.ready && (
          <div className="text-xs text-amber-800 mt-1 space-y-1">
            <p>{vendor.name} has no address yet — accounts or the owner add it in Delivery Challans → Platers. The challan cannot be made until then.</p>
            {beforeSend && (
              <button type="button" className="btn-secondary btn-sm" disabled={busy || !ready} onClick={async () => {
                setError(''); setBusy(true);
                try { await beforeSend(vendor.name); onDone?.(null); } catch (e) { setError(errOf(e, 'Could not save — try again.')); setBusy(false); }
              }}>Tick In Plating only — accounts make the challan later</button>
            )}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-xs text-gray-500 uppercase tracking-wide">Job cards on this trip</div>
        {lines.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm bg-white border border-gray-200 rounded-lg">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Job card</th><th className="px-2 py-1 w-20">Pieces</th><th className="px-2 py-1 w-28">Value / piece ₹</th>
              <th className="px-2 py-1 w-24">HSN</th><th className="text-right px-2 py-1 w-28">Value ₹</th><th className="w-8" />
            </tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.card.id} className="border-t border-gray-100">
                <td className="px-2 py-1"><b>{l.card.job_card_no}</b> <span className="text-xs text-gray-500">{l.card.order_code} · {l.card.description}{l.card.coating ? ` · ${l.card.coating}` : ''}</span></td>
                <td className="px-2 py-1"><input className="input text-sm py-1" type="number" min="1" value={l.qty} onChange={e => setLine(i, 'qty', e.target.value)} /></td>
                <td className="px-2 py-1"><input className="input text-sm py-1" type="number" min="0" step="0.01" value={l.per_pc} onChange={e => setLine(i, 'per_pc', e.target.value)} placeholder="₹" /></td>
                <td className="px-2 py-1"><input className="input text-sm py-1" value={l.hsn} onChange={e => setLine(i, 'hsn', e.target.value.replace(/\D/g, ''))} placeholder="optional" /></td>
                <td className="px-2 py-1 text-right tabular-nums">{money((Number(l.per_pc) || 0) * (Number(l.qty) || 0))}</td>
                <td className="px-1">{!l.locked && <button className="text-gray-400 hover:text-red-600" title="Take off" onClick={() => setLines(p => p.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
            <tr className="border-t border-gray-200 bg-gray-50"><td className="px-2 py-1 font-medium" colSpan={4}>Total value (prints on the challan for transport)</td><td className="px-2 py-1 text-right font-semibold tabular-nums">{money(total)}</td><td /></tr>
            </tbody>
          </table></div>
        )}
        <div className="relative">
          <input className="input text-sm" value={find} onChange={e => setFind(e.target.value)}
            placeholder={cardId ? 'Other cards going on the same trip? Search the card, order or customer…' : 'Search the job cards going to the plater…'} />
          {find.trim() && (
            <div className="absolute z-20 mt-1 w-full rounded-lg border border-gray-200 bg-white shadow-lg max-h-60 overflow-auto">
              {!options.length ? <p className="px-3 py-2 text-sm text-gray-400">No card waiting for plating matches.</p> : options.map(c => (
                <button key={c.id} type="button" className="block w-full text-left px-3 py-1.5 text-sm hover:bg-violet-50"
                  onClick={() => { setLines(p => [...p, toLine(c)]); setFind(''); }}>
                  <Plus size={12} className="inline mr-1 text-violet-600" /><span className="font-medium">{c.job_card_no}</span>
                  <span className="ml-2 text-xs text-gray-500">{c.order_code} · {c.customer_code || ''} · {c.net_qty} pcs · {c.coating || c.plating_instructions}{Number(c.s16) === 1 ? ' · In Plating already ticked' : ''}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {!cardId && !find.trim() && pool.length > 0 && !lines.length && (
          <p className="text-xs text-gray-500">{pool.length} card{pool.length > 1 ? 's' : ''} with Nickel / Electropolish / Teflon waiting — search above to add them.</p>
        )}
      </div>

      <PorterFields v={v} set={set} />
      <p className="text-xs text-gray-500">The porter's money is taken from Cash in Hand as Plating Transportation, linked to this challan. The challan is signed VMS (no stamp).</p>
      {!ready && notReadyHint && <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={13} /> {notReadyHint}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2 justify-end">
        {onCancel && <button className="btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button className="btn-primary" onClick={submit} disabled={busy || !ready || !vendorId || !lines.length}>
          {busy ? 'Making the challan…' : beforeSend ? 'Mark In Plating & make the challan' : 'Make the plating challan'}
        </button>
      </div>
    </div>
  );
}

// ── Back from the plater ─────────────────────────────────────────────────────
// cardId: production's card at stage 17; or challan: the plating challan whose
// goods came back (accounts). beforeSave: production's stage save, run once.
export function PlatingReturnPanel({ cardId = null, challan = null, beforeSave = null, ready = true, notReadyHint = '', onDone, onCancel }) {
  const [info, setInfo] = useState(null);          // { out, vendor, challan_no, others }
  const [tick, setTick] = useState({});
  const [v, setV] = useState({ porter: '', vehicle_no: '', amount: '', date: todayIst() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stageSaved, setStageSaved] = useState(false);
  const set = (k, val) => setV(p => ({ ...p, [k]: val }));

  useEffect(() => {
    if (cardId) {
      api.get(`/plating/cards/${cardId}/out`).then(r => {
        setInfo(r.data);
        setTick(Object.fromEntries((r.data.others || []).map(o => [o.id, true])));
      }).catch(e => setError(errOf(e, 'Could not load where this card is.')));
    } else if (challan) {
      const out = (challan.plating_cards || []).filter(c => !c.returned && c.plating_status === 'out_for_plating');
      setInfo({ out: out.length > 0, vendor: challan.consignee_name, challan_no: challan.challan_no, others: out.map(c => ({ id: c.job_card_id, job_card_no: c.job_card_no, qty: c.qty })) });
      setTick(Object.fromEntries(out.map(c => [c.job_card_id, true])));
    }
  }, [cardId, challan?.id]);

  if (!info) return <p className="text-sm text-gray-400">{error || 'Loading…'}</p>;

  const ids = [...(cardId && info.out ? [cardId] : []), ...Object.entries(tick).filter(([, on]) => on).map(([id]) => Number(id))];

  const submit = async () => {
    setError(''); setBusy(true);
    let ticked = stageSaved;
    try {
      if (!info.out && cardId) {
        // Went before plating challans: just the stage, no porter entry here.
        await beforeSave?.(); onDone?.(); return;
      }
      const body = { card_ids: ids, porter: v.porter, vehicle_no: v.vehicle_no, amount: v.amount, date: v.date };
      await api.post('/plating/return', { ...body, check_only: true });
      if (beforeSave && !ticked) { await beforeSave(); ticked = true; setStageSaved(true); }
      await api.post('/plating/return', body);
      onDone?.();
    } catch (e) {
      const msg = errOf(e, e.message || 'Could not save — try again.');
      setError(ticked && beforeSave ? `Plating Completed is ticked, but the return was not entered: ${msg} Press the button again.` : msg);
    }
    setBusy(false);
  };

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3 space-y-3">
      {info.out || !cardId ? (
        <>
          <div className="text-sm font-semibold text-violet-900">
            Back from {info.vendor || 'the plater'}{info.challan_no ? ` — challan ${info.challan_no}` : ''}
          </div>
          {info.others.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs text-gray-500">{cardId ? 'Other cards on the same challan still at the plater — tick the ones that came back on this trip:' : 'Tick the cards that came back on this trip:'}</div>
              {info.others.map(o => (
                <label key={o.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!tick[o.id]} onChange={e => setTick(p => ({ ...p, [o.id]: e.target.checked }))} />
                  <b>{o.job_card_no}</b>{o.qty ? <span className="text-xs text-gray-500">{Number(o.qty)} pcs</span> : null}
                </label>
              ))}
            </div>
          )}
          <PorterFields v={v} set={set} />
          <p className="text-xs text-gray-500">The porter's money is taken from Cash in Hand as Plating Transportation. Plating Completed is ticked on every card that came back.</p>
        </>
      ) : (
        <p className="text-sm text-gray-700">This card is not at a plater in the app (it went before plating challans), so there is no return to enter — Plating Completed is just ticked.</p>
      )}
      {!ready && notReadyHint && <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={13} /> {notReadyHint}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2 justify-end">
        {onCancel && <button className="btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button className="btn-primary" onClick={submit} disabled={busy || !ready || (!ids.length && !(cardId && !info.out))}>
          {busy ? 'Saving…' : cardId ? 'Mark Plating Completed' : 'Goods came back'}
        </button>
      </div>
    </div>
  );
}

// ── The plater list ──────────────────────────────────────────────────────────
export function PlatersBox() {
  const { vendors, reload } = usePlatingVendors();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(null);
  const missing = vendors.filter(v => v.active && !v.ready);
  return (
    <div className={`rounded-lg border px-4 py-2.5 text-sm ${missing.length ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white'}`}>
      <div className="flex items-center gap-3">
        <span className="flex-1">
          <b>Platers</b> — {vendors.filter(v => v.active).length} on the list.
          {missing.length > 0 && <span className="text-amber-800"> {missing.map(v => v.name).join(', ')} still need{missing.length === 1 ? 's' : ''} an address before a plating challan can go to {missing.length === 1 ? 'it' : 'them'}.</span>}
        </span>
        <button className="btn-secondary btn-sm" onClick={() => setOpen(o => !o)}>{open ? 'Close' : 'Platers'}</button>
      </div>
      {open && (
        <div className="mt-3 space-y-2">
          <table className="w-full text-sm bg-white border border-gray-200">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Plater</th><th className="text-left px-2 py-1">Address</th><th className="text-left px-2 py-1">GSTIN</th>
              <th className="text-left px-2 py-1">Goods</th><th className="w-10" />
            </tr></thead>
            <tbody>{vendors.map(v => (
              <tr key={v.id} className={`border-t border-gray-100 ${v.active ? '' : 'text-gray-400'}`}>
                <td className="px-2 py-1 font-medium">{v.name}{!v.active && ' (not used)'}</td>
                <td className="px-2 py-1 whitespace-pre-line">{v.address || <span className="text-amber-700">address needed</span>}</td>
                <td className="px-2 py-1">{v.gstin || '—'}</td>
                <td className="px-2 py-1">{v.one_way ? 'keeps them' : 'come back'}</td>
                <td className="px-2 py-1"><button className="text-brand-600" title="Edit" onClick={() => setEdit(v)}><Pencil size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
          <button className="btn-ghost btn-sm flex items-center gap-1" onClick={() => setEdit({ name: '', address: '', gstin: '', place_of_supply: '', phone: '', one_way: false, active: true })}><Plus size={13} /> Add a plater</button>
          {edit && <PlaterForm v={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
        </div>
      )}
    </div>
  );
}

function PlaterForm({ v: start, onClose, onSaved }) {
  const [v, setV] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, val) => setV(p => ({ ...p, [k]: val }));
  const save = async () => {
    setError('');
    if (v.gstin && !isGstin(v.gstin)) return setError(`"${v.gstin}" is not a valid GSTIN — check it, or leave it blank.`);
    setBusy(true);
    try {
      if (v.id) await api.put(`/plating/vendors/${v.id}`, v); else await api.post('/plating/vendors', v);
      onSaved();
    } catch (e) { setError(errOf(e, 'Could not save.')); setBusy(false); }
  };
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div><label className="label">Name *</label><input className="input text-sm" value={v.name} onChange={e => set('name', e.target.value)} /></div>
        <div><label className="label">GSTIN</label><input className="input text-sm" value={v.gstin} onChange={e => set('gstin', e.target.value.toUpperCase())} placeholder="if they have one" /></div>
        <div><label className="label">Place of supply</label><input className="input text-sm" value={v.place_of_supply || placeOfSupply(v.gstin)} onChange={e => set('place_of_supply', e.target.value)} placeholder="Gujarat (24)" /></div>
        <div><label className="label">Phone</label><input className="input text-sm" value={v.phone} onChange={e => set('phone', e.target.value)} /></div>
      </div>
      <div><label className="label">Address * (prints on the challan)</label><textarea className="input text-sm" rows={2} value={v.address} onChange={e => set('address', e.target.value)} /></div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!v.one_way} onChange={e => set('one_way', e.target.checked)} /> Keeps the goods (not returnable — e.g. Peena Traders, Teflon)</label>
        {v.id && <label className="flex items-center gap-1.5"><input type="checkbox" checked={v.active === false} onChange={e => set('active', !e.target.checked)} /> No longer used</label>}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2"><button className="btn-primary btn-sm" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save plater'}</button><button className="btn-ghost btn-sm" onClick={onClose}>Cancel</button></div>
    </div>
  );
}
