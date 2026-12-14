import { useEffect, useState } from 'react';
import { PO_UNITS, sameUnit } from '../../lib/utils';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../../lib/api';
import Modal from '../../components/ui/Modal';
import SupplierModal from '../../components/SupplierModal';
import InventoryItemModal from '../../components/InventoryItemModal';
import { Plus, Trash2, ArrowLeft, Search } from 'lucide-react';

const EMPTY_ITEM = { inventory_item_id: null, description: '', unit: '', qty: '', rate: '', amount: 0 };

// Indian GST slabs. 0/5/12/18/28 are the standard rates; 3% covers gold and
// precious metals and 0.25% rough precious stones — kept so any supplier bill
// can be matched exactly. Custom lets a rate outside the list be typed.
const GST_SLABS = ['0', '0.25', '3', '5', '12', '18', '28'];

export default function PurchaseOrderForm() {
  const navigate = useNavigate();
  const { id } = useParams(); // present when editing
  const isEdit = !!id;

  const [suppliers, setSuppliers] = useState([]);
  const [invItems, setInvItems] = useState([]);
  const [linkedItems, setLinkedItems] = useState([]); // items linked to the selected supplier
  const [supplierId, setSupplierId] = useState('');
  const [items, setItems] = useState([]);
  const [transportCharges, setTransportCharges] = useState('0');
  const [igstPercent, setIgstPercent] = useState('18');
  const [notes, setNotes] = useState('');
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  // Adjustment lines (owner, 18 Nov 2026): earlier costs to be borne by the
  // other party, settled on this PO — + we pay the supplier more, − we pay less.
  const [adjustments, setAdjustments] = useState([]);
  const [supplierPos, setSupplierPos] = useState([]);
  // Ship To (owner, 30 Oct 2026): billing stays with us, delivery to another company.
  const BLANK_SHIP_TO = { name: '', address: '', gstin: '', contact: '' };
  const [shipToOn, setShipToOn] = useState(false);
  const [shipTo, setShipTo] = useState(BLANK_SHIP_TO);
  const setShip = k => e => setShipTo(p => ({ ...p, [k]: e.target.value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  // "All inventory" (owner, 14 Dec 2026: "if i want to add more inventory item ... only can add linked items"):
  // any item can go on the PO; an item not linked to this supplier takes its last PO rate.
  const [showAllInv, setShowAllInv] = useState(false);
  const [showNewSupplier, setShowNewSupplier] = useState(false);
  const [showNewItem, setShowNewItem] = useState(false);
  const [linkItem, setLinkItem] = useState(null); // freshly created item awaiting supplier link

  // Pending items are visible here (tagged) — a PO is how a new item gets bought;
  // they stay hidden from BOM and other pickers until the owner approves them.
  const loadSuppliers = () => api.get('/suppliers').then(r => { setSuppliers(r.data); return r.data; });
  const loadInventory = () => api.get('/inventory?include_pending=1').then(r => { setInvItems(r.data); return r.data; });

  useEffect(() => {
    Promise.all([loadSuppliers(), loadInventory()]);
    if (isEdit) {
      api.get(`/purchase-orders/${id}`).then(r => {
        const po = r.data;
        setSupplierId(String(po.supplier_id));
        setTransportCharges(String(po.transport_charges || 0));
        setIgstPercent(String(po.igst_percent || 18));
        setNotes(po.notes || '');
        setExpectedDeliveryDate(po.expected_delivery_date || '');
        if (po.ship_to?.name) { setShipToOn(true); setShipTo({ ...BLANK_SHIP_TO, ...po.ship_to }); }
        setAdjustments((po.adjustments || []).map(a => ({
          sign: Number(a.amount) < 0 ? '-' : '+', amount: String(Math.abs(Number(a.amount))), reason: a.reason || '', ref_po_id: a.ref_po_id ? String(a.ref_po_id) : '',
        })));
        setItems(po.items.map(i => ({
          id: i.id,
          inventory_item_id: i.inventory_item_id,
          description: i.description,
          unit: i.unit || '',
          qty: String(i.qty),
          rate: String(i.rate),
          amount: i.amount,
        })));
      });
    }
  }, [id]);

  // Load the selected supplier's linked items — these are the only items a PO
  // for this supplier can contain, and they carry the agreed rate.
  const loadLinkedItems = (sid = supplierId) => {
    if (!sid) { setLinkedItems([]); return Promise.resolve([]); }
    return api.get(`/suppliers/${sid}/items`).then(r => {
      setLinkedItems((r.data || []).map(li => ({
        id: li.inventory_item_id,
        item_code: li.item_code,
        name: li.item_name,
        unit: li.unit || '',
        current_stock: li.current_stock,
        drawing_file: li.drawing_file,
        supplier_price: li.supplier_price,
        lead_time_days: li.lead_time_days,
        approval_status: li.approval_status,
        set_parts: li.set_parts || [],
      })));
    }).catch(() => setLinkedItems([]));
  };
  useEffect(() => { loadLinkedItems(); }, [supplierId]);

  const updateItem = (idx, field, value) => {
    setItems(prev => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: value };
      if (field === 'qty' || field === 'rate') {
        const q = parseFloat(field === 'qty' ? value : updated[idx].qty) || 0;
        const r = parseFloat(field === 'rate' ? value : updated[idx].rate) || 0;
        updated[idx].amount = Math.round(q * r * 100) / 100;
      }
      return updated;
    });
  };

  // Add a picked inventory item as a new row (with the agreed/last rate).
  const addPickedItem = async (invItem) => {
    if (items.some(i => i.inventory_item_id === invItem.id)) { setPickerSearch(''); setPickerOpen(false); return; }
    let rate = '0';
    if (invItem.supplier_price != null && invItem.supplier_price !== '') {
      rate = String(invItem.supplier_price);
    } else {
      try { const r = await api.get(`/purchase-orders/last-rate/${invItem.id}`); if (r.data.rate > 0) rate = String(r.data.rate); } catch {}
    }
    const row = { inventory_item_id: invItem.id, description: invItem.name, unit: invItem.unit || '', qty: '', rate, amount: 0 };
    setItems(prev => [...prev, row]);
    setPickerSearch('');
    setPickerOpen(false);
  };

  // A rate is per unit: switching a line between feet and kg brings the last
  // rate paid in the new unit (blank if never bought that way), never the old one.
  // Back in the item's own unit, the supplier's agreed price comes first, as
  // when the item was picked. The row is found by its item, not its position,
  // so a row removed meanwhile cannot take the rate.
  const changeUnit = async (idx, unit) => {
    const row = items[idx];
    updateItem(idx, 'unit', unit);
    if (!row?.inventory_item_id) return;
    const invId = row.inventory_item_id;
    const stockUnit = invItems.find(v => v.id === invId)?.unit || '';
    const agreed = linkedItems.find(l => l.id === invId)?.supplier_price;
    let rate = '';
    if (sameUnit(unit, stockUnit) && agreed != null && agreed !== '') rate = String(agreed);
    else {
      try { const r = await api.get(`/purchase-orders/last-rate/${invId}`, { params: { unit } }); rate = Number(r.data?.rate) > 0 ? String(r.data.rate) : ''; } catch { rate = ''; }
    }
    setItems(prev => prev.map(it => {
      if (it.inventory_item_id !== invId || it.unit !== unit) return it;   // removed, or changed again since
      const q = parseFloat(it.qty) || 0, r = parseFloat(rate) || 0;
      return { ...it, rate, amount: Math.round(q * r * 100) / 100 };
    }));
  };
  const removeItem = (idx) => setItems(prev => prev.filter((_, i) => i !== idx));

  // This supplier's other POs, to say which earlier PO an adjustment is about.
  useEffect(() => {
    if (!supplierId) { setSupplierPos([]); return; }
    api.get('/purchase-orders').then(r => setSupplierPos((r.data || [])
      .filter(p => String(p.supplier_id) === String(supplierId) && String(p.id) !== String(id || ''))
      .map(p => ({ id: p.id, po_number: p.po_number })))).catch(() => setSupplierPos([]));
  }, [supplierId, id]);
  const addAdjustment = () => setAdjustments(prev => [...prev, { sign: '+', amount: '', reason: '', ref_po_id: '' }]);
  const updateAdjustment = (idx, field, value) => setAdjustments(prev => prev.map((a, i) => (i === idx ? { ...a, [field]: value } : a)));
  const removeAdjustment = (idx) => setAdjustments(prev => prev.filter((_, i) => i !== idx));
  const adjLines = adjustments.filter(a => (a.amount !== '' && Number(a.amount) !== 0) || a.reason.trim());
  const adjValue = (a) => Math.round((a.sign === '-' ? -1 : 1) * (parseFloat(a.amount) || 0) * 100) / 100;

  // Computed totals
  const tc = parseFloat(transportCharges) || 0;
  const igst = parseFloat(igstPercent) || 0;
  const itemsSubtotal = items.reduce((s, i) => s + (i.amount || 0), 0);
  const subtotal = itemsSubtotal + tc;
  const igstAmount = Math.round(subtotal * (igst / 100) * 100) / 100;
  // Mirrors calcTotals on the server: the payable rounds to the nearest rupee
  // and the dropped fraction is shown as Round Off.
  const adjTotal = Math.round(adjLines.reduce((t, a) => t + adjValue(a), 0) * 100) / 100;
  // Adjustments are added after GST — no tax on them (as on the server).
  const beforeRounding = Math.round((subtotal + igstAmount + adjTotal) * 100) / 100;
  const grandTotal = Math.round(beforeRounding);
  const roundOff = Math.round((grandTotal - beforeRounding) * 100) / 100;
  const fmt = n => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2 });

  // Strict where the supplier has linked items; fall back to all inventory when
  // the supplier has none linked (so POs aren't blocked before links are set up).
  const usingFallback = !!supplierId && linkedItems.length === 0;
  const pickerAll = usingFallback || showAllInv;
  const linkedIds = new Set(linkedItems.map(l => l.id));
  const pickerItems = supplierId ? (pickerAll ? invItems.map(v => linkedIds.has(v.id) ? (linkedItems.find(l => l.id === v.id) || v) : v) : linkedItems) : [];
  const pq = pickerSearch.toLowerCase();
  const pickerFiltered = pickerItems.filter(i =>
    !pq || i.name.toLowerCase().includes(pq) || (i.item_code || '').toLowerCase().includes(pq)
  ).slice(0, 50);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!supplierId) return setError('Please select a supplier');
    const validItems = items.filter(i => i.inventory_item_id);
    if (validItems.length === 0) return setError('Add at least one item (search the list above)');
    if (items.some(i => !i.inventory_item_id && (i.description || '').trim()))
      return setError('Each item must be picked from the list (use the dropdown).');

    if (shipToOn && (!shipTo.name.trim() || !shipTo.address.trim())) return setError('Ship To needs the company name and its address');
    for (const a of adjLines) {
      if (!(parseFloat(a.amount) > 0)) return setError('Each adjustment needs an amount (more than 0) — choose + or − for which way it goes');
      if (!a.reason.trim()) return setError('Each adjustment needs a reason');
    }
    setSaving(true);
    setError('');
    const payload = {
      supplier_id: Number(supplierId),
      items: validItems.map(i => ({
        inventory_item_id: i.inventory_item_id || null,
        description: i.description,
        unit: i.unit || null,
        qty: Number(i.qty) || 0,
        rate: Number(i.rate) || 0,
        amount: i.amount || 0,
      })),
      transport_charges: tc,
      igst_percent: igst,
      notes,
      expected_delivery_date: expectedDeliveryDate || null,
      ship_to: shipToOn ? shipTo : null,
      adjustments: adjLines.map(a => ({ amount: adjValue(a), reason: a.reason.trim(), ref_po_id: a.ref_po_id ? Number(a.ref_po_id) : null })),
    };

    try {
      if (isEdit) {
        await api.put(`/purchase-orders/${id}`, payload);
        navigate(`/purchases/${id}`);
      } else {
        const r = await api.post('/purchase-orders', payload);
        navigate(`/purchases/${r.data.id}`);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save');
      setSaving(false);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => navigate(isEdit ? `/purchases/${id}` : '/purchases')} className="btn-ghost btn-sm">
          <ArrowLeft size={16} /> Back
        </button>
        <h1 className="page-title">{isEdit ? 'Edit Purchase Order' : 'New Purchase Order'}</h1>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Supplier + meta */}
        <div className="card p-5">
          <h2 className="font-semibold text-gray-900 mb-4">Purchase Order Details</h2>
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2 md:col-span-1">
              <label className="label">Supplier *</label>
              <div className="flex gap-2">
                <select className="input flex-1" value={supplierId}
                  onChange={e => { setSupplierId(e.target.value); setItems([]); setPickerSearch(''); }} required>
                  <option value="">Select supplier...</option>
                  {suppliers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <button type="button" className="btn-secondary flex items-center gap-1 whitespace-nowrap"
                  title="Create a new supplier (same form as the Suppliers page)"
                  onClick={() => setShowNewSupplier(true)}>
                  <Plus size={14} /> New
                </button>
              </div>
              <p className="text-xs text-gray-400 mt-1">This supplier's linked items are shown first — switch to “All inventory” in the list to add any other item.</p>
            </div>
            <div>
              <label className="label">IGST %</label>
              <div className="flex gap-2">
                <select className="input"
                  value={GST_SLABS.includes(String(igstPercent)) ? String(igstPercent) : 'custom'}
                  onChange={e => setIgstPercent(e.target.value === 'custom' ? '' : e.target.value)}>
                  {GST_SLABS.map(g => <option key={g} value={g}>{g}%</option>)}
                  <option value="custom">Custom…</option>
                </select>
                {!GST_SLABS.includes(String(igstPercent)) && (
                  <input className="input w-24" type="number" step="0.01" min="0" max="100" autoFocus
                    placeholder="%" value={igstPercent} onChange={e => setIgstPercent(e.target.value)} />
                )}
              </div>
            </div>
            <div>
              <label className="label">Expected Delivery Date</label>
              <input className="input" type="date" value={expectedDeliveryDate} onChange={e => setExpectedDeliveryDate(e.target.value)} />
            </div>
            <div className="col-span-2">
              <label className="label">Notes</label>
              <input className="input" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Any notes for this PO..." />
            </div>
            {/* Ship To: the supplier delivers to another company; we stay the billing party. */}
            <div className="col-span-2">
              <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer w-fit">
                <input type="checkbox" checked={shipToOn} onChange={e => setShipToOn(e.target.checked)} />
                Ship to another company
                <span className="text-xs text-gray-400">(billing stays Peena Heat Elements)</span>
              </label>
              {shipToOn && (
                <div className="grid grid-cols-2 gap-3 mt-2 p-3 rounded-lg border border-gray-200 bg-gray-50">
                  <div className="col-span-2">
                    <label className="label">Ship To — company name *</label>
                    <input className="input" value={shipTo.name} onChange={setShip('name')} placeholder="e.g. ABC Industries Pvt Ltd" />
                  </div>
                  <div className="col-span-2">
                    <label className="label">Shipping address *</label>
                    <textarea className="input h-20 resize-none" value={shipTo.address} onChange={setShip('address')}
                      placeholder="Full delivery address — street, city, state, PIN" />
                  </div>
                  <div>
                    <label className="label">GSTIN <span className="font-normal normal-case text-gray-400">(optional)</span></label>
                    <input className="input" value={shipTo.gstin} onChange={setShip('gstin')} placeholder="e.g. 24ABCDE1234F1Z5" />
                  </div>
                  <div>
                    <label className="label">Contact person &amp; phone <span className="font-normal normal-case text-gray-400">(optional)</span></label>
                    <input className="input" value={shipTo.contact} onChange={setShip('contact')} placeholder="e.g. Rakesh Bhai, 98250 00000" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Items */}
        <div className="card p-5">
          <h2 className="font-semibold text-gray-900 mb-3">Items</h2>

          {/* Prominent item search — adds a row when clicked */}
          <div className="relative mb-4 flex gap-2">
            <div className={`flex-1 flex items-center gap-2 border-2 rounded-xl px-3 py-2.5 transition-colors ${supplierId ? 'border-gray-200 focus-within:border-brand-400 bg-white' : 'border-gray-100 bg-gray-50'}`}>
              <Search size={17} className="text-gray-400 flex-shrink-0" />
              <input
                className="flex-1 outline-none text-sm bg-transparent disabled:cursor-not-allowed"
                placeholder={supplierId ? 'Search items and click to add…' : 'Select a supplier first'}
                value={pickerSearch}
                disabled={!supplierId}
                onChange={e => { setPickerSearch(e.target.value); setPickerOpen(true); }}
                onFocus={() => setPickerOpen(true)}
                onBlur={() => setTimeout(() => setPickerOpen(false), 200)}
              />
            </div>
            <button type="button" className="btn-secondary flex items-center gap-1 whitespace-nowrap self-stretch"
              disabled={!supplierId}
              title="Create a new inventory item (same form as the Inventory page) and link it to this supplier"
              onClick={() => setShowNewItem(true)}>
              <Plus size={14} /> New Item
            </button>
            {pickerOpen && supplierId && (
              <div
                className="absolute z-30 left-0 right-0 bg-white border border-gray-200 rounded-xl shadow-2xl mt-1 overflow-y-auto"
                style={{ maxHeight: '460px' }}
              >
                <div className="p-2 border-b border-gray-100 sticky top-0 bg-white">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-400 font-medium px-1">
                      {pickerFiltered.length} {pickerAll ? 'item' : 'linked item'}{pickerFiltered.length !== 1 ? 's' : ''}{pickerSearch ? ' found' : ''}
                      {usingFallback && <span className="text-amber-500"> · supplier has no linked items (showing all inventory)</span>}
                    </span>
                    {!usingFallback && (
                      <span className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-xs flex-shrink-0">
                        <button type="button" className={`px-2 py-1 ${!showAllInv ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                          onMouseDown={e => { e.preventDefault(); setShowAllInv(false); }}>Linked items</button>
                        <button type="button" className={`px-2 py-1 ${showAllInv ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                          onMouseDown={e => { e.preventDefault(); setShowAllInv(true); }}>All inventory</button>
                      </span>
                    )}
                  </div>
                </div>
                {pickerFiltered.length === 0 ? (
                  <div className="px-3 py-5 text-sm text-gray-400 text-center">
                    No {pickerAll ? 'inventory' : 'linked items'}{pickerSearch ? ' match your search' : ' available'}.
                  </div>
                ) : pickerFiltered.map(inv => {
                  const added = items.some(i => i.inventory_item_id === inv.id);
                  return (
                    <button
                      key={inv.id}
                      type="button"
                      disabled={added}
                      className={`w-full text-left px-3 py-2.5 flex items-center gap-3 border-b border-gray-50 last:border-0 ${added ? 'opacity-40 cursor-not-allowed' : 'hover:bg-brand-50'}`}
                      onMouseDown={() => !added && addPickedItem(inv)}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold text-gray-800 truncate">
                          {inv.name}
                          {inv.approval_status === 'pending_approval' && (
                            <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 align-middle">PENDING APPROVAL</span>
                          )}
                          {/* Bought as a set (owner, 10 Oct 2026): QC puts its parts into stock too */}
                          {(inv.set_parts || []).length > 0 && (
                            <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-800 align-middle"
                              title={`A set: each comes with ${inv.set_parts.map(p => `${p.per} ${p.item_code}`).join(' and ')} — QC puts those into stock too`}>
                              SET + {inv.set_parts.map(p => `${p.per} ${p.item_code}`).join(' + ')}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-gray-400 mt-0.5">{inv.item_code} · {inv.unit} · Stock: {inv.current_stock}
                          {pickerAll && !usingFallback && !linkedIds.has(inv.id) && <span className="ml-1.5 text-amber-600">· not linked to this supplier (last PO rate)</span>}
                        </div>
                      </div>
                      {inv.supplier_price != null && (
                        <div className="text-right flex-shrink-0">
                          <div className="text-sm font-semibold text-gray-700">₹{fmt(inv.supplier_price || 0)}</div>
                          {inv.lead_time_days != null && <div className="text-xs text-gray-400">{inv.lead_time_days}d lead</div>}
                        </div>
                      )}
                      {added
                        ? <span className="text-xs text-green-600 font-medium flex-shrink-0">added</span>
                        : inv.drawing_file && <span className="text-xs bg-blue-100 text-blue-600 px-1.5 py-0.5 rounded font-medium flex-shrink-0">Drawing</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="table-header text-left" style={{ minWidth: '320px' }}>Item</th>
                  <th className="table-header text-center" style={{ width: '80px' }}>Unit</th>
                  <th className="table-header text-right" style={{ width: '90px' }}>Qty</th>
                  <th className="table-header text-right" style={{ width: '110px' }}>Rate (₹)</th>
                  <th className="table-header text-right" style={{ width: '120px' }}>Amount (₹)</th>
                  <th className="table-header" style={{ width: '40px' }}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.length === 0 ? (
                  <tr><td colSpan={6} className="text-center text-gray-400 py-6 text-sm">No items added yet — search above to add.</td></tr>
                ) : items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="table-cell" style={{ minWidth: '320px' }}>
                        <div className="font-medium text-gray-800">{item.description}</div>
                      </td>
                      <td className="table-cell text-center text-gray-600">
                        {(() => {
                          // Bought in another unit (e.g. copper tube billed in kg) — the
                          // item keeps its own unit and stock comes in in it, converted
                          // at QC (owner, 3 Oct 2026).
                          const stockUnit = invItems.find(v => v.id === item.inventory_item_id)?.unit || '';
                          const opts = [...new Set([stockUnit, item.unit, ...PO_UNITS].filter(Boolean))];
                          return (
                            <>
                              <select className="input text-xs py-1.5 px-1" value={item.unit || ''} onChange={e => changeUnit(idx, e.target.value)}>
                                {opts.map(u => <option key={u} value={u}>{u}</option>)}
                              </select>
                              {stockUnit && !sameUnit(item.unit, stockUnit) && (
                                <div className="text-[10px] text-amber-700 mt-0.5 leading-tight">stock in {stockUnit}</div>
                              )}
                            </>
                          );
                        })()}
                      </td>
                      <td className="table-cell">
                        <input className="input text-xs py-1.5 text-right" type="number" step="any" value={item.qty} onChange={e => updateItem(idx, 'qty', e.target.value)} placeholder="0" />
                      </td>
                      <td className="table-cell">
                        <input className="input text-xs py-1.5 text-right" type="number" step="0.01" value={item.rate} onChange={e => updateItem(idx, 'rate', e.target.value)} placeholder="0.00" />
                      </td>
                      <td className="table-cell text-right font-semibold text-gray-700">
                        ₹{fmt(item.amount || 0)}
                      </td>
                      <td className="table-cell">
                        <button type="button" className="text-red-400 hover:text-red-600 p-1" onClick={() => removeItem(idx)}>
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="mt-4 border-t border-gray-100 pt-4">
            <div className="flex flex-col items-end gap-1.5 text-sm max-w-xs ml-auto">
              <div className="flex justify-between w-full text-gray-600">
                <span>Items Subtotal</span>
                <span className="font-medium">₹{fmt(itemsSubtotal)}</span>
              </div>
              <div className="flex justify-between w-full text-gray-600 items-center">
                <span>Packaging &amp; Forwarding</span>
                <div className="flex items-center gap-2">
                  <span>₹</span>
                  <input className="input text-xs py-1 text-right w-24" type="number" step="0.01" value={transportCharges} onChange={e => setTransportCharges(e.target.value)} />
                </div>
              </div>
              <div className="flex justify-between w-full text-gray-600">
                <span>Total (before GST)</span>
                <span className="font-medium">₹{fmt(subtotal)}</span>
              </div>
              <div className="flex justify-between w-full text-gray-600">
                <span>IGST ({igstPercent}%)</span>
                <span className="font-medium">₹{fmt(igstAmount)}</span>
              </div>
              {adjLines.map((a, i) => (
                <div key={`adj-${i}`} className="flex justify-between w-full text-gray-600">
                  <span className="truncate pr-2" title={a.reason}>Adjustment{a.reason.trim() ? ` — ${a.reason.trim()}` : ''}</span>
                  <span className="font-medium whitespace-nowrap">{adjValue(a) < 0 ? '−' : '+'}₹{fmt(Math.abs(adjValue(a)))}</span>
                </div>
              ))}
              {roundOff !== 0 && (
                <div className="flex justify-between w-full text-gray-600">
                  <span>Round Off</span>
                  <span className="font-medium">{roundOff > 0 ? '+' : '−'}₹{fmt(Math.abs(roundOff))}</span>
                </div>
              )}
              <div className="flex justify-between w-full text-gray-900 font-bold text-base border-t border-gray-200 pt-2 mt-1">
                <span>Grand Total</span>
                <span>₹{fmt(grandTotal)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Adjustments — earlier costs to be borne by the other party */}
        <div className="card p-5">
          <div className="flex items-center justify-between gap-3 mb-1">
            <h3 className="font-semibold text-gray-900">Adjustments</h3>
            <button type="button" className="btn-secondary btn-sm" onClick={addAdjustment} disabled={!supplierId}>
              <Plus size={14} /> Add adjustment
            </button>
          </div>
          <p className="text-xs text-gray-500 mb-3">
            An earlier cost that was to be borne by the other party, settled on this PO. <b>+</b> the supplier bore a cost that was ours (we pay more);
            <b> −</b> we bore a cost that was theirs (we pay less). Added after GST — no tax on it — and it does not change any item's cost.
          </p>
          {adjustments.length === 0 ? (
            <p className="text-xs text-gray-400">No adjustments.</p>
          ) : (
            <div className="space-y-2">
              {adjustments.map((a, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2">
                  <select className="input w-20 text-sm" value={a.sign} onChange={e => updateAdjustment(idx, 'sign', e.target.value)} aria-label="Add or take off">
                    <option value="+">+ add</option>
                    <option value="-">− less</option>
                  </select>
                  <div className="flex items-center gap-1">
                    <span className="text-sm text-gray-500">₹</span>
                    <input className="input w-28 text-right text-sm" type="number" step="0.01" min="0" placeholder="0.00"
                      value={a.amount} onChange={e => updateAdjustment(idx, 'amount', e.target.value)} aria-label="Adjustment amount" />
                  </div>
                  <input className="input flex-1 min-w-[12rem] text-sm" maxLength={300} placeholder="Reason, e.g. transport paid by supplier on an earlier order"
                    value={a.reason} onChange={e => updateAdjustment(idx, 'reason', e.target.value)} aria-label="Adjustment reason" />
                  <select className="input w-40 text-sm" value={a.ref_po_id} onChange={e => updateAdjustment(idx, 'ref_po_id', e.target.value)} aria-label="Earlier PO">
                    <option value="">Earlier PO (optional)</option>
                    {supplierPos.map(p => <option key={p.id} value={p.id}>{p.po_number}</option>)}
                  </select>
                  <button type="button" className="text-red-400 hover:text-red-600 p-1" onClick={() => removeAdjustment(idx)} aria-label="Remove adjustment">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}

        <div className="flex gap-3 justify-end pb-6">
          <button type="button" className="btn-secondary" onClick={() => navigate(isEdit ? `/purchases/${id}` : '/purchases')}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create Purchase Order'}
          </button>
        </div>
      </form>

      {showNewSupplier && (
        <SupplierModal
          includePendingInventory
          onClose={() => setShowNewSupplier(false)}
          onSaved={async (newId) => {
            setShowNewSupplier(false);
            await loadSuppliers();
            setSupplierId(String(newId));
            setItems([]);
            setPickerSearch('');
          }}
        />
      )}
      {showNewItem && (
        <InventoryItemModal
          onClose={() => setShowNewItem(false)}
          onSave={(created) => {
            setShowNewItem(false);
            if (created?.id && supplierId) setLinkItem(created);
            loadInventory().catch(() => {});
          }}
        />
      )}
      {linkItem && (
        <LinkItemModal
          supplier={suppliers.find(su => String(su.id) === String(supplierId))}
          itemId={linkItem.id}
          onClose={() => setLinkItem(null)}
          onLinked={async (link) => {
            setLinkItem(null);
            await loadLinkedItems();
            const inv = invItems.find(i => String(i.id) === String(link.inventory_item_id)) || linkItem;
            setItems(prev => prev.some(i => i.inventory_item_id === link.inventory_item_id) ? prev : [...prev, {
              inventory_item_id: link.inventory_item_id,
              description: inv?.name || '',
              unit: inv?.unit || '',
              qty: '',
              rate: String(link.supplier_price),
              amount: 0,
            }]);
          }}
        />
      )}
    </div>
  );
}


// After creating a new item mid-PO, link it to the selected supplier with the
// agreed rate — same required fields as the supplier form's item links.
function LinkItemModal({ supplier, itemId, onClose, onLinked }) {
  const [f, setF] = useState({ supplier_price: '', lead_time_days: '', supplier_part_no: '', min_order_qty: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = k => e => setF(p => ({ ...p, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!(parseFloat(f.supplier_price) > 0)) return setError('Price is required.');
    if (!(parseInt(f.lead_time_days, 10) > 0)) return setError('Lead time is required.');
    setSaving(true);
    setError('');
    try {
      await api.post(`/suppliers/${supplier.id}/items`, { inventory_item_id: itemId, ...f });
      onLinked({ inventory_item_id: itemId, supplier_price: f.supplier_price });
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to link item');
      setSaving(false);
    }
  };

  return (
    <Modal open title={`Link item to ${supplier?.name || 'supplier'}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-500">
          The new item was created. Set the agreed rate with this supplier so it can go on the PO — same details as the Suppliers page.
          If you skip, you can link it later by editing the supplier on the Suppliers page.
        </p>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Price (per unit) <span className="text-red-500">*</span></label>
            <input className="input" type="number" step="any" min="0.01" value={f.supplier_price} onChange={set('supplier_price')} required />
          </div>
          <div>
            <label className="label">Lead Time (days) <span className="text-red-500">*</span></label>
            <input className="input" type="number" min="1" value={f.lead_time_days} onChange={set('lead_time_days')} required />
          </div>
          <div>
            <label className="label">Supplier Part No</label>
            <input className="input" value={f.supplier_part_no} onChange={set('supplier_part_no')} />
          </div>
          <div>
            <label className="label">Min Order Qty</label>
            <input className="input" type="number" step="any" min="0" value={f.min_order_qty} onChange={set('min_order_qty')} />
          </div>
        </div>
        {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}
        <div className="flex gap-3 pt-1">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Skip</button>
          <button type="submit" className="btn-primary flex-1" disabled={saving}>
            {saving ? 'Linking…' : 'Link & Add to PO'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
