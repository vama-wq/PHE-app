// Plating challans (owner, 31 Dec 2026; grouping + part lots 1 Jan 2027). Goods
// going to a plater leave on a returnable delivery challan with the porter's
// money entered at the same time (taken from Cash in Hand); the return trip is
// entered when they come back.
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
// beforeSend(vendorName): production's stage save — run only when every piece
// of that card goes (a part lot leaves the card before "In Plating").
// Owner, 1 Jan 2027: the same plater within 30 minutes → the cards join that
// challan (porter asked once); a part of a lot can go.
export function PlatingSendPanel({ cardId = null, beforeSend = null, pendingRejected = 0, ready = true, notReadyHint = '', onVendorChange, onDone, onCancel }) {
  const { vendors } = usePlatingVendors();
  const [vendorId, setVendorId] = useState('');
  const [lines, setLines] = useState([]);          // { card, qty, per_pc, hsn, locked, touched }
  const [pool, setPool] = useState([]);
  const [find, setFind] = useState('');
  const [v, setV] = useState({ porter: '', vehicle_no: '', amount: '', date: todayIst() });
  const [open, setOpen] = useState(null);          // the plater's challan made in the last 30 minutes
  const [join, setJoin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stageSaved, setStageSaved] = useState(false);
  const [made, setMade] = useState(null);
  const set = (k, val) => setV(p => ({ ...p, [k]: val }));
  const toLine = (c, locked = false) => ({ card: c, qty: String(c.to_send ?? c.net_qty ?? ''), per_pc: c.last_value_pc != null ? String(c.last_value_pc) : '', hsn: c.last_hsn || '', locked, touched: false });

  useEffect(() => {
    if (cardId) api.get(`/plating/cards/${cardId}`).then(r => setLines([toLine(r.data, true)])).catch(e => setError(errOf(e, 'Could not load the job card.')));
    api.get('/plating/sendable').then(r => setPool(r.data || [])).catch(() => {});
  }, [cardId]);
  // A rejection typed at this stage: fewer pieces go (unless the pieces were typed in).
  useEffect(() => {
    setLines(p => p.map(l => (l.locked && !l.touched ? { ...l, qty: String(Math.max((l.card.to_send || 0) - (pendingRejected || 0), 0)) } : l)));
  }, [pendingRejected, lines.length && lines[0]?.card?.id]);

  const vendor = vendors.find(x => String(x.id) === String(vendorId));
  const pickVendor = (id) => {
    setVendorId(id); setOpen(null); setJoin(false);
    onVendorChange?.(vendors.find(x => String(x.id) === String(id))?.name || '');
    if (id) api.get('/plating/open-challan', { params: { vendor_id: id } }).then(r => { setOpen(r.data || null); setJoin(!!r.data && !r.data.full); }).catch(() => {});
  };
  const chosen = new Set(lines.map(l => l.card.id));
  const options = useMemo(() => {
    const q = find.trim().toLowerCase();
    return pool.filter(c => !chosen.has(c.id) && (!q || [c.job_card_no, c.order_code, c.customer_code, c.drawing_number].some(x => String(x || '').toLowerCase().includes(q)))).slice(0, 30);
  }, [pool, find, lines]);
  const setLine = (i, k, val) => setLines(p => p.map((l, j) => (j === i ? { ...l, [k]: val, ...(k === 'qty' ? { touched: true } : {}) } : l)));
  const total = lines.reduce((a, l) => a + (Number(l.per_pc) || 0) * (Number(l.qty) || 0), 0);
  const challanTotal = total + (join && open ? open.total_value : 0);
  const mine = lines.find(l => l.locked);
  const canGo = mine ? Math.max((mine.card.to_send || 0) - (pendingRejected || 0), 0) : 0;
  const stay = mine ? Math.max(canGo - (Number(mine.qty) || 0), 0) : 0;
  const allGone = mine && mine.card.to_send === 0;   // every piece went already (In Plating still open)

  const payload = (withPending) => ({
    vendor_id: vendorId, porter: v.porter, vehicle_no: v.vehicle_no, amount: v.amount, date: v.date,
    join_challan_id: join && open ? open.id : null,
    card_ids: lines.map(l => l.card.id),
    lines: lines.map(l => ({ job_card_id: l.card.id, qty: l.qty, hsn: l.hsn,
      value: l.per_pc === '' ? '' : Math.round((Number(l.per_pc) || 0) * (Number(l.qty) || 0) * 100) / 100 })),
    ...(withPending && cardId && pendingRejected ? { pending_rejected: { [cardId]: pendingRejected } } : {}),
  });

  const submit = async () => {
    setError('');
    if (!vendorId) return setError('Pick the plater.');
    if (!lines.length) return setError('Add the job cards going to the plater.');
    setBusy(true);
    let ticked = stageSaved;
    try {
      const chk = await api.post('/plating/send', { ...payload(true), check_only: true });
      const completes = (chk.data.completes || []).includes(cardId);
      if (beforeSend && completes && !ticked) { await beforeSend(vendor?.name || ''); ticked = true; setStageSaved(true); }
      // The rejection is saved with the stage now — not sent again.
      const r = await api.post('/plating/send', payload(!ticked));
      setMade({ ...r.data, partial: cardId && !completes, stay });
    } catch (e) {
      const d = e?.response?.data || {};
      if (d.code === 'JOIN_CLOSED' || d.code === 'JOIN_FULL') { setJoin(false); setOpen(o => (o ? { ...o, full: true } : o)); }
      const msg = errOf(e, 'Could not make the challan — try again.');
      setError(ticked && beforeSend ? `In Plating is ticked, but the challan was not made: ${msg} Fix it and press the button again.` : msg);
    }
    setBusy(false);
  };

  if (made) {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-4 space-y-3">
        <div className="flex items-center gap-2 text-green-800 font-semibold"><CheckCircle size={18} />
          {made.joined ? `Added to challan ${made.challan_no} — goods to ${vendor?.name}` : `Challan ${made.challan_no} made — goods to ${vendor?.name}`}
        </div>
        <p className="text-sm text-green-800">
          {made.joined
            ? 'Download the updated challan (same number, these cards added) and send it with the goods. No new porter entry — the porter was entered with the first cards.'
            : "Download it and send it with the goods. The porter's money is in the Account Statement (Cash in Hand), linked to this challan."}
        </p>
        {made.partial && made.stay > 0 && (
          <p className="text-sm text-violet-800">{made.stay} piece{made.stay > 1 ? 's stay' : ' stays'} here — In Plating ticks when {made.stay > 1 ? 'they go' : 'it goes'}. The card shows "{made.stay} still here to send" until then.</p>
        )}
        <div className="flex gap-2">
          <button className="btn-primary flex items-center gap-1.5" onClick={() => openChallanPrint(made.id)}><Printer size={15} /> Download challan</button>
          <button className="btn-secondary" onClick={() => onDone?.(made)}>Done</button>
        </div>
      </div>
    );
  }

  // Every piece already went (e.g. the card was on hold when the last went): only the tick is left.
  if (allGone && beforeSend) {
    return (
      <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3 space-y-2">
        <p className="text-sm text-violet-900">Every piece of this card already went to the plater{mine.card.sent_pcs ? ` (${mine.card.sent_pcs} pcs)` : ''} — nothing more to send. Tick In Plating.</p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end">
          <button className="btn-primary" disabled={busy || !ready} onClick={async () => {
            setError(''); setBusy(true);
            try { await beforeSend(''); onDone?.(null); } catch (e) { setError(errOf(e, 'Could not save — try again.')); setBusy(false); }
          }}>Mark In Plating</button>
        </div>
      </div>
    );
  }

  const label = busy ? 'Making the challan…'
    : join && open ? (mine && stay > 0 ? `Add ${mine.qty} to ${open.challan_no} — ${stay} stay here` : beforeSend ? `Mark In Plating & add to ${open.challan_no}` : `Add to ${open.challan_no}`)
    : mine && stay > 0 ? `Make the challan for ${mine.qty} — ${stay} stay here`
    : beforeSend ? 'Mark In Plating & make the challan' : 'Make the plating challan';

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
        {vendor?.ready && open && (join ? (
          <div className="mt-2 rounded-lg border border-violet-300 bg-white px-3 py-2 text-sm text-violet-900 flex flex-wrap items-center gap-2">
            <span className="flex-1">Joins challan <b>{open.challan_no}</b> made at {open.made_at} for {vendor.name} — porter {open.porter || '—'}, {open.lines} card{open.lines === 1 ? '' : 's'} on it, {open.minutes_left} min left to add. The porter is not entered again.</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setJoin(false)}>Porter already left? Make a new challan</button>
          </div>
        ) : open.full ? (
          <p className="text-xs text-gray-600 mt-1">{open.challan_no} cannot take more cards — a new challan will be made.</p>
        ) : (
          <p className="text-xs text-gray-600 mt-1">A new challan will be made. <button type="button" className="text-violet-700 underline" onClick={() => setJoin(true)}>Add to {open.challan_no} (made {open.made_at}) instead</button></p>
        ))}
      </div>

      <div className="space-y-2">
        <div className="text-xs text-gray-500 uppercase tracking-wide">Job cards on this trip</div>
        {lines.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm bg-white border border-gray-200 rounded-lg">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Job card</th><th className="px-2 py-1 w-24">Pieces going</th><th className="px-2 py-1 w-28">Value / piece ₹</th>
              <th className="px-2 py-1 w-24">HSN</th><th className="text-right px-2 py-1 w-28">Value ₹</th><th className="w-8" />
            </tr></thead>
            <tbody>{lines.map((l, i) => {
              const max = l.locked ? canGo : l.card.to_send;
              const left = Math.max(max - (Number(l.qty) || 0), 0);
              return (
                <tr key={l.card.id} className="border-t border-gray-100 align-top">
                  <td className="px-2 py-1"><b>{l.card.job_card_no}</b> <span className="text-xs text-gray-500">{l.card.order_code} · {l.card.description}{l.card.coating ? ` · ${l.card.coating}` : ''}</span>
                    {l.card.sent_pcs > 0 && <div className="text-xs text-violet-700">{l.card.sent_pcs} already went · {l.card.to_send} still here</div>}
                  </td>
                  <td className="px-2 py-1">
                    <input className="input text-sm py-1" type="number" min="1" max={max} value={l.qty} onChange={e => setLine(i, 'qty', e.target.value)} />
                    <div className={`text-[11px] mt-0.5 ${left > 0 ? 'text-violet-700' : 'text-gray-400'}`}>{left > 0 ? `of ${max} — ${left} stay here` : `all ${max}`}</div>
                  </td>
                  <td className="px-2 py-1"><input className="input text-sm py-1" type="number" min="0" step="0.01" value={l.per_pc} onChange={e => setLine(i, 'per_pc', e.target.value)} placeholder="₹" /></td>
                  <td className="px-2 py-1"><input className="input text-sm py-1" value={l.hsn} onChange={e => setLine(i, 'hsn', e.target.value.replace(/\D/g, ''))} placeholder="optional" /></td>
                  <td className="px-2 py-1 text-right tabular-nums">{money((Number(l.per_pc) || 0) * (Number(l.qty) || 0))}</td>
                  <td className="px-1">{!l.locked && <button className="text-gray-400 hover:text-red-600" title="Take off" onClick={() => setLines(p => p.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}</td>
                </tr>
              );
            })}
            <tr className="border-t border-gray-200 bg-gray-50"><td className="px-2 py-1 font-medium" colSpan={4}>
              {join && open ? `Value of these cards (challan total with ${open.challan_no}: ₹${money(challanTotal)})` : 'Total value (prints on the challan for transport)'}
            </td><td className="px-2 py-1 text-right font-semibold tabular-nums">{money(total)}</td><td /></tr>
            </tbody>
          </table></div>
        )}
        {challanTotal > 50000 && (
          <p className="text-xs text-amber-800 flex items-center gap-1"><AlertTriangle size={13} /> The challan's value is over ₹50,000 — an e-way bill is needed. Tell accounts before the goods leave.</p>
        )}
        {mine && pendingRejected > 0 && stay > 0 && (
          <p className="text-xs text-amber-800">The {pendingRejected} rejected here are saved when In Plating is ticked — enter them again with the last pieces.</p>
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
                  <span className="ml-2 text-xs text-gray-500">{c.order_code} · {c.customer_code || ''} · {c.sent_pcs > 0 ? `${c.to_send} of ${c.net_qty} pcs still here` : `${c.to_send} pcs`} · {c.coating || c.plating_instructions}{Number(c.s16) === 1 ? ' · In Plating already ticked' : ''}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {!cardId && !find.trim() && pool.length > 0 && !lines.length && (
          <p className="text-xs text-gray-500">{pool.length} card{pool.length > 1 ? 's' : ''} with Nickel / Electropolish / Teflon waiting — search above to add them.</p>
        )}
      </div>

      {!(join && open) && <PorterFields v={v} set={set} />}
      <p className="text-xs text-gray-500">
        {join && open ? 'Same trip: no new porter entry.' : "The porter's money is taken from Cash in Hand as Plating Transportation, linked to this challan."} The challan is signed VMS (no stamp).
      </p>
      {!ready && notReadyHint && <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={13} /> {notReadyHint}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2 justify-end">
        {onCancel && <button className="btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button className="btn-primary" onClick={submit} disabled={busy || !ready || !vendorId || !lines.length}>{label}</button>
      </div>
    </div>
  );
}

// ── Back from the plater ─────────────────────────────────────────────────────
// cardId: production's card at stage 17; or challan: the plating challan whose
// goods came back (accounts). Pieces are entered per challan line (part of a
// challan can come back). beforeSave: production's stage save — run only when
// every piece of the card is back (or entered as rejected at this stage).
export function PlatingReturnPanel({ cardId = null, challan = null, beforeSave = null, pendingRejected = 0, ready = true, notReadyHint = '', onDone, onCancel }) {
  const [info, setInfo] = useState(null);          // { lines, vendor, card?, legacy?, out? }
  const [qty, setQty] = useState({});              // 'challanId:cardId' → pieces back now
  const [v, setV] = useState({ porter: '', vehicle_no: '', amount: '', date: todayIst() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stageSaved, setStageSaved] = useState(false);
  const [part, setPart] = useState(null);          // a part return saved: what is still out
  const set = (k, val) => setV(p => ({ ...p, [k]: val }));
  const key = (l) => `${l.challan_id}:${l.job_card_id}`;

  useEffect(() => {
    const url = cardId ? `/plating/cards/${cardId}/out` : challan ? `/plating/challans/${challan.id}/out` : null;
    if (!url) return;
    api.get(url).then(r => {
      setInfo(r.data);
      // This card's pieces (or, from the challan, every card's) default to all of them.
      setQty(Object.fromEntries((r.data.lines || []).map(l => [key(l), !cardId || l.job_card_id === cardId ? String(l.at_plater) : ''])));
    }).catch(e => setError(errOf(e, 'Could not load what is at the plater.')));
  }, [cardId, challan?.id]);

  if (!info) return <p className="text-sm text-gray-400">{error || 'Loading…'}</p>;

  const lines = info.lines || [];
  const card = info.card || null;
  const legacy = !!(cardId && info.legacy);
  const nothingOut = cardId && !legacy && !lines.some(l => l.job_card_id === cardId);
  const back = lines.reduce((a, l) => a + (Number(qty[key(l)]) || 0), 0);
  const needPorter = back > 0 || legacy;
  const own = lines.filter(l => l.job_card_id === cardId);
  const ownLeft = own.reduce((a, l) => a + l.at_plater - (Number(qty[key(l)]) || 0), 0);
  const finishes = !card || (card.to_send === 0 && ownLeft <= (pendingRejected || 0));

  const body = () => ({
    lines: lines.map(l => ({ challan_id: l.challan_id, job_card_id: l.job_card_id, qty: qty[key(l)] || 0 })),
    legacy_card_ids: legacy ? [cardId] : [],
    settle_card_id: cardId || null,
    pending_rejected: cardId && pendingRejected ? { [cardId]: pendingRejected } : {},
    porter: v.porter, vehicle_no: v.vehicle_no, amount: v.amount, date: v.date,
  });

  const submit = async () => {
    setError(''); setBusy(true);
    let ticked = stageSaved;
    try {
      if (nothingOut && !lines.length) {
        // Nothing of this card is at a plater in the app (it went before plating
        // challans, or every piece is back): just the stage.
        await beforeSave?.(); onDone?.(); return;
      }
      const chk = await api.post('/plating/return', { ...body(), check_only: true });
      const completes = !cardId || (chk.data.completes || []).includes(cardId);
      if (cardId && beforeSave && completes && !ticked) { await beforeSave(); ticked = true; setStageSaved(true); }
      await api.post('/plating/return', body());
      if (cardId && !completes) {
        const mineOut = lines.filter(l => l.job_card_id === cardId).reduce((a, l) => a + l.at_plater - (Number(qty[key(l)]) || 0), 0);
        setPart({ back, still: mineOut });
      } else onDone?.();
    } catch (e) {
      const msg = errOf(e, e.message || 'Could not save — try again.');
      setError(ticked && beforeSave ? `Plating Completed is ticked, but the return was not entered: ${msg} Press the button again.` : msg);
    }
    setBusy(false);
  };

  if (part) {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-4 space-y-2">
        <div className="flex items-center gap-2 text-green-800 font-semibold"><CheckCircle size={18} /> {part.back} piece{part.back === 1 ? '' : 's'} entered as back</div>
        <p className="text-sm text-green-800">{part.still > 0 ? `${part.still} of this card still at the plater — ` : ''}Plating Completed ticks when the rest come back. A piece the plater damaged or kept: enter it as Rejected at this stage, with the photo.</p>
        <div className="flex justify-end"><button className="btn-secondary" onClick={() => onDone?.()}>Done</button></div>
      </div>
    );
  }

  const vendors = [...new Set(lines.map(l => l.vendor))];
  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3 space-y-3">
      {lines.length > 0 ? (
        <>
          <div className="text-sm font-semibold text-violet-900">Back from {vendors.join(' / ') || 'the plater'}{challan ? ` — challan ${challan.challan_no}` : ''}</div>
          <div className="overflow-x-auto"><table className="w-full text-sm bg-white border border-gray-200 rounded-lg">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Job card</th><th className="text-left px-2 py-1">Challan</th><th className="px-2 py-1 text-right">At the plater</th><th className="px-2 py-1 w-28">Came back now</th>
            </tr></thead>
            <tbody>{lines.map(l => (
              <tr key={key(l)} className={`border-t border-gray-100 ${cardId && l.job_card_id !== cardId ? 'text-gray-600' : ''}`}>
                <td className="px-2 py-1"><b>{l.job_card_no}</b>{cardId && l.job_card_id !== cardId && <span className="text-xs text-gray-400"> · same challan</span>}</td>
                <td className="px-2 py-1 text-xs">{l.challan_no}{vendors.length > 1 ? ` · ${l.vendor}` : ''}</td>
                <td className="px-2 py-1 text-right tabular-nums">{l.at_plater}{l.back > 0 ? <span className="text-xs text-gray-400"> ({l.back} back)</span> : null}</td>
                <td className="px-2 py-1 flex items-center gap-1">
                  <input className="input text-sm py-1 w-16" type="number" min="0" max={l.at_plater} value={qty[key(l)] ?? ''} placeholder="0"
                    onChange={e => setQty(p => ({ ...p, [key(l)]: e.target.value }))} />
                  {String(qty[key(l)] ?? '') !== String(l.at_plater) && <button type="button" className="text-xs text-violet-700 underline" onClick={() => setQty(p => ({ ...p, [key(l)]: String(l.at_plater) }))}>all</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
          {nothingOut && <p className="text-xs text-gray-600">Every piece of this card is back. Other cards on the same challan are still at the plater — enter any that came back on this trip.</p>}
          {cardId && <p className="text-xs text-gray-500">Damaged or kept by the plater? Enter those pieces as Rejected above (with the photo) — they need not come back. {pendingRejected > 0 ? `${pendingRejected} entered as rejected.` : ''}</p>}
          {card && card.to_send > 0 && <p className="text-xs text-amber-800">{card.to_send} piece{card.to_send > 1 ? 's' : ''} of this card never went to the plater — Plating Completed waits for them.</p>}
          {needPorter && <PorterFields v={v} set={set} />}
          {needPorter && <p className="text-xs text-gray-500">The porter's money is taken from Cash in Hand as Plating Transportation. Plating Completed ticks on each card once every piece is back.</p>}
        </>
      ) : legacy ? (
        <>
          <div className="text-sm font-semibold text-violet-900">Back from {info.vendor || 'the plater'}</div>
          <p className="text-xs text-gray-600">This card went before pieces were counted — it comes back whole.</p>
          <PorterFields v={v} set={set} />
        </>
      ) : card?.sent_pcs > 0 ? (
        <p className="text-sm text-gray-700">Every piece that went is back — Plating Completed is just ticked.</p>
      ) : (
        <p className="text-sm text-gray-700">This card is not at a plater in the app (it went before plating challans), so there is no return to enter — Plating Completed is just ticked.</p>
      )}
      {!ready && notReadyHint && <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={13} /> {notReadyHint}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2 justify-end">
        {onCancel && <button className="btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button className="btn-primary" onClick={submit} disabled={busy || !ready || (!cardId && back < 1)}>
          {busy ? 'Saving…' : cardId ? (finishes ? 'Mark Plating Completed' : `Enter ${back} back — ${ownLeft} still at the plater`) : 'Goods came back'}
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
                <td className="px-2 py-1 whitespace-pre-line">{v.address || <span className="text-amber-700">address needed</span>}
                  {v.shipping_address && <div className="text-xs text-gray-500 mt-0.5"><b>Ship to:</b> {v.shipping_address}</div>}</td>
                <td className="px-2 py-1">{v.gstin || '—'}</td>
                <td className="px-2 py-1">{v.one_way ? 'keeps them' : 'come back'}</td>
                <td className="px-2 py-1"><button className="text-brand-600" title="Edit" onClick={() => setEdit(v)}><Pencil size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
          <button className="btn-ghost btn-sm flex items-center gap-1" onClick={() => setEdit({ name: '', address: '', shipping_address: '', gstin: '', place_of_supply: '', phone: '', one_way: false, active: true })}><Plus size={13} /> Add a plater</button>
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
      <div><label className="label">Bill address * (as on their bill — prints on the challan with the GSTIN)</label><textarea className="input text-sm" rows={2} value={v.address} onChange={e => set('address', e.target.value)} /></div>
      <div><label className="label">Shipping address <span className="text-gray-400 font-normal">(where the porter delivers — leave blank if it is the same; prints as "Ship to")</span></label><textarea className="input text-sm" rows={2} value={v.shipping_address || ''} onChange={e => set('shipping_address', e.target.value)} /></div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!v.one_way} onChange={e => set('one_way', e.target.checked)} /> Keeps the goods (not returnable — e.g. Peena Traders, Teflon)</label>
        {v.id && <label className="flex items-center gap-1.5"><input type="checkbox" checked={v.active === false} onChange={e => set('active', !e.target.checked)} /> No longer used</label>}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2"><button className="btn-primary btn-sm" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save plater'}</button><button className="btn-ghost btn-sm" onClick={onClose}>Cancel</button></div>
    </div>
  );
}
