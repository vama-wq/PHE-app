// The Electronic Delivery Challan form (owner, 31 Dec 2026). From the Dispatch
// screen it comes filled from the card's order; from Dispatch → Delivery
// Challans it starts blank, and "Tell Claude the details" can fill it from her
// words. Nothing is saved until "Make the challan"; the server checks and
// numbers it (EDC-PHE-NN/26-27).
import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Sparkles, AlertTriangle } from 'lucide-react';
import api from '../../lib/api';
import { REASONS, UNITS, EWAY_LIMIT, placeOfSupply, isGstin, money } from '../../lib/challans';
import { PlatingSendPanel } from '../../components/PlatingChallan';

const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const emptyLine = () => ({ description: '', sub: '', hsn: '', qty: '', unit: 'Nos', weight_kg: '', value: '', incl_gst: false });
const blankForm = () => ({
  challan_date: todayIst(), customer_id: null, supplier_id: null, query_id: '', po_id: '',
  consignee_name: '', consignee_address: '', consignee_gstin: '', place_of_supply: '',
  transporter: '', lr_no: '', vehicle_no: '', eway_bill_no: '', packages: '',
  reason: '', reason_other: '', details: '', lines: [emptyLine()],
});

// What a challan made from Delivery Challans is for (owner, 31 Dec 2026).
const FOR = [
  { value: 'card', label: 'A job card', hint: 'any card not yet dispatched — also one still in production or at QC pending' },
  { value: 'po', label: 'A purchase order', hint: 'the PO number prints on the challan' },
  { value: 'query', label: 'A customer query', hint: 'the query stays open' },
  { value: 'other', label: 'Something else', hint: 'e.g. goods wrongly delivered to us, samples' },
  { value: 'plating', label: 'Plating', hint: 'job cards going to a plater — returnable, with the porter money' },
];

export default function ChallanForm({ jobCardId = null, prefill: givenPrefill = null, onSaved, onCancel }) {
  // From Delivery Challans a job card can be picked here; from Dispatch it is given.
  const [picked, setPicked] = useState(null);          // { card, prefill } chosen on this form
  const prefill = givenPrefill || picked?.prefill || null;
  const cardId = jobCardId || picked?.card?.id || null;
  const [forWhat, setForWhat] = useState(jobCardId ? 'card' : '');
  const [cardFind, setCardFind] = useState('');
  const [cards, setCards] = useState([]);
  const [pos, setPos] = useState([]);
  const [poFind, setPoFind] = useState('');
  const [f, setF] = useState(() => ({ ...blankForm(), ...(givenPrefill?.form || {}), lines: givenPrefill?.form?.lines?.length ? givenPrefill.form.lines : [emptyLine()] }));
  const [parties, setParties] = useState([]);
  const [queries, setQueries] = useState([]);
  const [find, setFind] = useState('');
  const [words, setWords] = useState('');
  const [filling, setFilling] = useState(false);
  const [fillNote, setFillNote] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const standalone = !jobCardId;

  useEffect(() => {
    api.get('/challans/parties').then(r => setParties(r.data || [])).catch(() => {});
    if (standalone) {
      api.get('/challans/queries').then(r => setQueries(r.data || [])).catch(() => {});
      api.get('/challans/pos').then(r => setPos(r.data || [])).catch(() => {});
    }
  }, [standalone]);

  // Job card search (a moment after typing stops).
  useEffect(() => {
    if (forWhat !== 'card' || !standalone || cardFind.trim().length < 2) { setCards([]); return; }
    const t = setTimeout(() => api.get('/challans/cards', { params: { q: cardFind.trim() } }).then(r => setCards(r.data || [])).catch(() => setCards([])), 300);
    return () => clearTimeout(t);
  }, [cardFind, forWhat, standalone]);
  const pickCard = async (card) => {
    setError(''); setCards([]); setCardFind('');
    try {
      const r = await api.get('/challans/prefill', { params: { job_card_id: card.id } });
      if (r.data.existing) { setError(`${card.job_card_no} already has delivery challan ${r.data.existing.challan_no} — open it from the list.`); return; }
      setPicked({ card, prefill: r.data });
      setF(p => ({ ...blankForm(), challan_date: p.challan_date, ...r.data.form, lines: r.data.form?.lines?.length ? r.data.form.lines : [emptyLine()] }));
    } catch (e) { setError(e.response?.data?.error || 'Could not open that job card.'); }
  };
  const choose = (v) => {
    setForWhat(v); setError('');
    if (v !== 'card' && picked) { setPicked(null); setF(p => ({ ...blankForm(), challan_date: p.challan_date })); }
    if (v !== 'po') setF(p => ({ ...p, po_id: '' }));
    if (v !== 'query') setF(p => ({ ...p, query_id: '' }));
  };
  const poMatches = useMemo(() => {
    const q = poFind.trim().toLowerCase();
    return (q ? pos.filter(p => p.po_number.toLowerCase().includes(q) || String(p.supplier_name || '').toLowerCase().includes(q)) : pos).slice(0, 40);
  }, [poFind, pos]);
  const pickPo = (id) => {
    const po = pos.find(p => String(p.id) === String(id));
    setF(p => ({ ...p, po_id: id }));
    if (po?.supplier_id) {
      const sup = parties.find(x => x.kind === 'supplier' && x.id === po.supplier_id);
      if (sup) pickParty(sup);
    }
  };

  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const setGstin = (v) => setF(p => {
    const g = v.toUpperCase();
    const auto = placeOfSupply(p.consignee_gstin);
    return { ...p, consignee_gstin: g, place_of_supply: !p.place_of_supply || p.place_of_supply === auto ? placeOfSupply(g) : p.place_of_supply };
  });
  const setLine = (i, k, v) => setF(p => ({ ...p, lines: p.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) }));
  const addLine = () => setF(p => ({ ...p, lines: [...p.lines, emptyLine()] }));
  const dropLine = (i) => setF(p => ({ ...p, lines: p.lines.length > 1 ? p.lines.filter((_, j) => j !== i) : [emptyLine()] }));

  const matches = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (q.length < 2) return [];
    return parties.filter(p => p.name.toLowerCase().includes(q) || String(p.code || '').toLowerCase().includes(q)).slice(0, 8);
  }, [find, parties]);
  const pickParty = (p) => {
    setF(prev => ({ ...prev, customer_id: p.kind === 'customer' ? p.id : null, supplier_id: p.kind === 'supplier' ? p.id : null,
      consignee_name: p.name, consignee_address: p.address || '', consignee_gstin: String(p.gst_no || '').trim().toUpperCase(),
      place_of_supply: placeOfSupply(p.gst_no) }));
    setFind('');
  };
  const pickQuery = (id) => {
    const q = queries.find(x => String(x.id) === String(id));
    setF(p => ({ ...p, query_id: id, reason: id && !p.reason ? 'return_replacement' : p.reason }));
    if (q?.customer_id && !f.consignee_name) {
      const c = parties.find(x => x.kind === 'customer' && x.id === q.customer_id);
      if (c) pickParty(c);
    }
  };

  const total = f.lines.reduce((a, l) => a + (Number(String(l.value).replace(/,/g, '')) || 0), 0);
  const ewayNeeded = total > EWAY_LIMIT;

  const fill = async () => {
    setFilling(true); setError(''); setFillNote(null);
    try {
      const r = await api.post('/challans/fill', { text: words });
      const form = r.data.form || {};
      setF(p => ({ ...p, ...Object.fromEntries(Object.entries(form).filter(([k, v]) => k === 'lines' ? v?.length : v !== '' && v != null)),
        lines: form.lines?.length ? form.lines : p.lines }));
      setFillNote({ unclear: r.data.unclear || [], matched: r.data.matched });
    } catch (e) { setError(e.response?.data?.error || 'Could not fill the form — fill it by hand.'); }
    setFilling(false);
  };

  const save = async () => {
    setError('');
    if (f.consignee_gstin && !isGstin(f.consignee_gstin)) return setError(`The GSTIN "${f.consignee_gstin}" is not valid — check it, or leave it blank.`);
    setSaving(true);
    try {
      if (standalone && !forWhat) { setSaving(false); return setError('Choose what the challan is for.'); }
      if (forWhat === 'card' && !cardId) { setSaving(false); return setError('Pick the job card.'); }
      if (forWhat === 'po' && !f.po_id) { setSaving(false); return setError('Pick the purchase order.'); }
      const r = await api.post('/challans', { ...f, job_card_id: cardId || undefined, po_id: forWhat === 'po' ? f.po_id : undefined,
        query_id: forWhat === 'query' ? f.query_id : undefined });
      onSaved?.(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save — nothing was made. Try again.');
      setSaving(false);
    }
  };

  const L = ({ children, req }) => <label className="label">{children}{req && <span className="text-red-500"> *</span>}</label>;

  return (
    <div className="space-y-4">
      {standalone && (
        <div className="rounded-xl border border-gray-200 p-3 space-y-2">
          <h3 className="text-sm font-semibold text-gray-700">What is this challan for? <span className="text-red-500">*</span></h3>
          <div className="grid grid-cols-5 gap-2">
            {FOR.map(o => (
              <button key={o.value} type="button" onClick={() => choose(o.value)}
                className={`text-left rounded-lg border px-3 py-2 ${forWhat === o.value ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-gray-200 hover:bg-gray-50'}`}>
                <div className="text-sm font-medium text-gray-800">{o.label}</div>
                <div className="text-xs text-gray-500">{o.hint}</div>
              </button>
            ))}
          </div>
          {forWhat === 'card' && (
            picked ? (
              <div className="flex items-center gap-3 text-sm bg-gray-50 rounded-lg px-3 py-2">
                <span><b>{picked.card.job_card_no}</b> · {picked.card.order_code} · {picked.card.customer_code || picked.card.customer_name}</span>
                <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => choose('card')}>Pick another</button>
              </div>
            ) : (
              <div className="relative">
                <input className="input text-sm" autoFocus value={cardFind} onChange={e => setCardFind(e.target.value)} placeholder="Search the job card, order or customer…" />
                {cards.length > 0 && (
                  <div className="absolute z-20 mt-1 w-full rounded-lg border border-gray-200 bg-white shadow-lg max-h-64 overflow-auto">
                    {cards.map(c => (
                      <button key={c.id} type="button" onClick={() => pickCard(c)} className="block w-full text-left px-3 py-1.5 text-sm hover:bg-brand-50">
                        <span className="font-medium">{c.job_card_no}</span>
                        <span className="ml-2 text-xs text-gray-500">{c.order_code} · {c.customer_code || c.customer_name} · {c.qty} pcs · {String(c.status).replace(/_/g, ' ')}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
          {forWhat === 'po' && (
            <div className="grid grid-cols-2 gap-2">
              <input className="input text-sm" value={poFind} onChange={e => setPoFind(e.target.value)} placeholder="Search PO number or supplier…" />
              <select className="input text-sm" value={f.po_id || ''} onChange={e => pickPo(e.target.value)}>
                <option value="">— pick the purchase order —</option>
                {poMatches.map(p => <option key={p.id} value={p.id}>{p.po_number} · {p.supplier_name || '—'} · {p.po_date}</option>)}
              </select>
            </div>
          )}
          {forWhat === 'query' && (
            <select className="input text-sm" value={f.query_id || ''} onChange={e => pickQuery(e.target.value)}>
              <option value="">— pick the customer query —</option>
              {queries.map(q => <option key={q.id} value={q.id}>{q.query_no} · {q.customer_code || ''} {q.order_code || ''} — {String(q.subject || '').slice(0, 50)}</option>)}
            </select>
          )}
        </div>
      )}
      {standalone && forWhat === 'plating' && (
        <PlatingSendPanel onCancel={onCancel} onDone={(r) => onSaved?.(r)} />
      )}
      {!(standalone && forWhat === 'plating') && <>
      {prefill?.not_at_dispatch && (
        <div className="flex gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <div>{picked?.card?.job_card_no || 'This card'} is still {prefill.not_at_dispatch} in the app. The challan is made now and goes with the goods; when the card reaches Dispatch, this challan is already on it and counts as its dispatch paper. The challan notes that the card was {prefill.not_at_dispatch} when it was made.</div>
        </div>
      )}
      {prefill?.needs_owner_ok && (
        <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <div>This is a normal order, so an invoice is normally raised. The challan goes to the owner for her OK — it can be printed and the card dispatched once she gives it.</div>
        </div>
      )}
      {prefill?.exempt && (
        <p className="text-sm text-gray-600">No invoice is needed for this card ({prefill.exempt} — already invoiced on the original dispatch). The challan goes with the goods.</p>
      )}

      {standalone && forWhat && forWhat !== 'card' && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-sky-900"><Sparkles size={15} /> Tell Claude the details</div>
          <p className="text-xs text-sky-800 mt-0.5 mb-2">Write what goes where in your own words — Claude fills the form below for you to check.</p>
          <textarea className="input text-sm" rows={3} value={words} onChange={e => setWords(e.target.value)}
            placeholder={'e.g. 500 MS brackets from Vita Electricals invoice 2906 dated 4.12.2026, wrongly delivered to us, send to Kartik Industrial Heater Vapi by V-Trans, 1 box of 5 packets, 24.737 kg, value 7000 incl GST'} />
          <div className="flex items-center gap-3 mt-2">
            <button className="btn-primary btn-sm" onClick={fill} disabled={filling || words.trim().length < 10}>{filling ? 'Filling… (about 20 seconds)' : 'Fill the form'}</button>
            {fillNote?.matched && <span className="text-xs text-sky-800">Matched to {fillNote.matched} — address and GSTIN from the app.</span>}
          </div>
          {fillNote?.unclear?.length > 0 && (
            <ul className="mt-2 text-xs text-amber-800 list-disc pl-5">{fillNote.unclear.map((u, i) => <li key={i}>{u}</li>)}</ul>
          )}
        </div>
      )}

      {/* Consignee */}
      <div className="rounded-xl border border-gray-200 p-3 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-gray-700">Consignee — who the goods go to</h3>
          <div className="relative w-72">
            <input className="input text-sm" placeholder="Search customer or supplier…" value={find} onChange={e => setFind(e.target.value)} />
            {matches.length > 0 && (
              <div className="absolute z-20 mt-1 w-full rounded-lg border border-gray-200 bg-white shadow-lg max-h-64 overflow-auto">
                {matches.map(p => (
                  <button key={`${p.kind}${p.id}`} type="button" onClick={() => pickParty(p)} className="block w-full text-left px-3 py-1.5 text-sm hover:bg-brand-50">
                    <span className="font-medium">{p.name}</span>
                    <span className="ml-1.5 text-xs text-gray-400">{p.kind === 'supplier' ? 'supplier' : 'customer'}{p.code ? ` · ${p.code}` : ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><L req>Name</L><input className="input" value={f.consignee_name} onChange={e => setF(p => ({ ...p, consignee_name: e.target.value, customer_id: null, supplier_id: null }))} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><L>GSTIN</L><input className="input font-mono text-sm" value={f.consignee_gstin} onChange={e => setGstin(e.target.value)} placeholder="blank if none" /></div>
            <div><L req>Place of Supply</L><input className="input" value={f.place_of_supply} onChange={e => set('place_of_supply', e.target.value)} placeholder="e.g. Gujarat (24)" /></div>
          </div>
          <div className="col-span-2"><L req>Address</L><textarea className="input" rows={2} value={f.consignee_address} onChange={e => set('consignee_address', e.target.value)} /></div>
        </div>
      </div>

      {/* Goods */}
      <div className="rounded-xl border border-gray-200 p-3">
        <h3 className="text-sm font-semibold text-gray-700 mb-2">Goods</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-gray-500 text-left">
              <th className="pb-1 pr-2">Description of goods *</th><th className="pb-1 pr-2 w-24">HSN</th><th className="pb-1 pr-2 w-20">Qty *</th>
              <th className="pb-1 pr-2 w-24">Unit</th><th className="pb-1 pr-2 w-24">Weight (kg)</th><th className="pb-1 pr-2 w-32">Value (₹) *</th><th className="w-8" />
            </tr></thead>
            <tbody>
              {f.lines.map((l, i) => (
                <tr key={i} className="align-top">
                  <td className="pr-2 pb-2">
                    <input className="input text-sm" value={l.description} onChange={e => setLine(i, 'description', e.target.value)} placeholder="e.g. MS Brackets" />
                    <input className="input text-xs mt-1 py-1" value={l.sub} onChange={e => setLine(i, 'sub', e.target.value)} placeholder="second line (optional)" />
                  </td>
                  <td className="pr-2 pb-2"><input className="input text-sm" inputMode="numeric" value={l.hsn} onChange={e => setLine(i, 'hsn', e.target.value.replace(/\D/g, ''))} /></td>
                  <td className="pr-2 pb-2"><input className="input text-sm" inputMode="decimal" value={l.qty} onChange={e => setLine(i, 'qty', e.target.value)} /></td>
                  <td className="pr-2 pb-2"><select className="input text-sm" value={l.unit} onChange={e => setLine(i, 'unit', e.target.value)}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></td>
                  <td className="pr-2 pb-2"><input className="input text-sm" inputMode="decimal" value={l.weight_kg} onChange={e => setLine(i, 'weight_kg', e.target.value)} /></td>
                  <td className="pr-2 pb-2">
                    <input className="input text-sm" inputMode="decimal" value={l.value} onChange={e => setLine(i, 'value', e.target.value)} />
                    <label className="flex items-center gap-1 text-xs text-gray-500 mt-1"><input type="checkbox" checked={!!l.incl_gst} onChange={e => setLine(i, 'incl_gst', e.target.checked)} /> incl. GST</label>
                  </td>
                  <td className="pb-2"><button type="button" className="p-1.5 text-gray-400 hover:text-red-600" onClick={() => dropLine(i)} title="Remove this line"><Trash2 size={15} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between mt-1">
          <button type="button" className="btn-ghost btn-sm text-xs flex items-center gap-1" onClick={addLine}><Plus size={13} /> Add a line</button>
          <div className="text-sm">Total value <b>₹{money(total)}</b></div>
        </div>
        <div className="mt-2"><L>No. of Packages</L><input className="input" value={f.packages} onChange={e => set('packages', e.target.value)} placeholder="e.g. 1 Box (5 packets × 100 Nos)" /></div>
      </div>

      {/* Transport */}
      <div className="rounded-xl border border-gray-200 p-3">
        <h3 className="text-sm font-semibold text-gray-700 mb-2">Transport <span className="font-normal text-xs text-gray-400">— can be filled in later on the challan</span></h3>
        <div className="grid grid-cols-4 gap-3">
          <div><L>Transporter</L><input className="input" value={f.transporter} onChange={e => set('transporter', e.target.value)} /></div>
          <div><L>LR / GR No.</L><input className="input" value={f.lr_no} onChange={e => set('lr_no', e.target.value)} /></div>
          <div><L>Vehicle No.</L><input className="input" value={f.vehicle_no} onChange={e => set('vehicle_no', e.target.value.toUpperCase())} /></div>
          <div><L>E-way Bill No.</L><input className="input" value={f.eway_bill_no} onChange={e => set('eway_bill_no', e.target.value)} /></div>
        </div>
        <p className={`text-xs mt-2 ${ewayNeeded ? 'text-amber-700' : 'text-gray-500'}`}>
          {ewayNeeded ? 'Value is above ₹50,000 — an e-way bill is needed. Its number can be added after the challan is made (the e-way bill uses the challan number), but before the goods are dispatched.'
            : 'Value is ₹50,000 or less — no e-way bill needed; the challan says so.'}
        </p>
      </div>

      {/* Reason */}
      <div className="rounded-xl border border-gray-200 p-3 space-y-2">
        <h3 className="text-sm font-semibold text-gray-700">Reason for movement <span className="text-red-500">*</span></h3>
        <div className="flex flex-wrap gap-4 text-sm">
          {REASONS.map(r => (
            <label key={r.value} className="flex items-center gap-1.5"><input type="radio" name="reason" checked={f.reason === r.value} onChange={() => set('reason', r.value)} /> {r.label}</label>
          ))}
          {f.reason === 'others' && <input className="input text-sm w-56 py-1" value={f.reason_other} onChange={e => set('reason_other', e.target.value)} placeholder="say what" />}
        </div>
        <div><L>Details</L><textarea className="input text-sm" rows={3} value={f.details} onChange={e => set('details', e.target.value)}
          placeholder="Why the goods move, e.g. supplied by Vita Electricals vide Invoice No. 2906 dated 04.12.2026, wrongly delivered to us; forwarded to the rightful buyer." /></div>
        <p className="text-xs text-gray-500 italic">Printed on every challan: "This is not a tax invoice. No consideration is charged on this movement; the value shown is for transport and e-way bill purposes only."</p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div><L req>Challan date</L><input className="input" type="date" max={todayIst()} value={f.challan_date} onChange={e => set('challan_date', e.target.value)} /></div>

      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-3">
        <button className="btn-secondary flex-1" onClick={onCancel} disabled={saving}>Cancel</button>
        <button className="btn-primary flex-1" onClick={save} disabled={saving}>{saving ? 'Making the challan…' : 'Make the challan'}</button>
      </div>
      </>}
    </div>
  );
}
