import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import api from '../../lib/api';
import { compressImages } from '../../lib/compressImage';
import { useAuthStore } from '../../store/authStore';
import StatusBadge from '../../components/ui/StatusBadge';
import Modal from '../../components/ui/Modal';
import FileUpload from '../../components/ui/FileUpload';
import { fmtDate, downloadExcel, STATUS_LABELS, orderTypeLabel, reuseListNote, orderTubeItems } from '../../lib/utils';
import HeaterFittingsPicker, { FittingsText } from '../../components/HeaterFittings';
import { isBrazedHeater, normalizeFittings, fittingsChosen } from '../../lib/heaterFittings';

// Every status an ORDER can hold, in the order it moves through them. Labels
// come from STATUS_LABELS so the filter reads the same as the badge beside it.
// 'packaging' is a job-card state, never an order's — it was in this list for
// months and matched nothing; 'partially_dispatched' and 'in_finished_goods'
// were missing, so nine and five orders had no filter that would show them.
const ORDER_STATUSES = [
  'pending_approval', 'approved', 'rejected', 'job_card_created', 'in_progress',
  'qc_pending', 'qc_approved', 'partially_dispatched', 'in_finished_goods', 'dispatched',
  'customer_query', 'product_return', 'resolved_dispatched',
];
import { Plus, Search, Trash2, Edit2, Package, Image as ImageIcon, X, Download, RotateCcw } from 'lucide-react';

// Fixed plating-instruction choices for order items.
const PLATING_OPTIONS = ['Nickel Plating', 'Electropolish', 'Teflon Coating', 'Buffing', 'No Plating'];

// ── Validation helper ────────────────────────────────────────────────────────
function validateItem(f) {
  const missing = [];
  if (!f.product_code?.trim())       missing.push('Product Code');
  if (!f.drawing_number?.trim())     missing.push('Drawing Number');
  if (!f.tube_material?.trim())      missing.push('Tube Material');
  if (!f.tube_diameter)              missing.push('Tube Diameter');
  if (!f.wattage)                    missing.push('Wattage');
  if (!f.voltage)                    missing.push('Voltage');
  if (!f.plating_instructions?.trim()) missing.push('Plating Instructions');
  if (!f.quantity)                   missing.push('Quantity');
  return missing;
}

export default function OrderList() {
  const { user } = useAuthStore();
  const [orders, setOrders] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo]     = useState('');
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const navigate = useNavigate();
  // A replacement started from a customer query (owner, 8 Oct 2026) opens New Order pre-filled.
  const location = useLocation();
  const [replacement, setReplacement] = useState(location.state?.replacement || null);
  useEffect(() => {
    if (location.state?.replacement) { setShowNew(true); navigate('/orders', { replace: true, state: null }); }
  }, []);

  useEffect(() => { load(); }, []);

  // Derive unique client codes and product codes from loaded orders
  const clientOptions = useMemo(() => [...new Set(orders.map(o => o.customer_code).filter(Boolean))].sort(), [orders]);
  const productOptions = useMemo(() => {
    const all = orders.flatMap(o => (o.product_codes || '').split(',').map(p => p.trim()).filter(Boolean));
    return [...new Set(all)].sort();
  }, [orders]);

  const filtered = useMemo(() => {
    let r = orders;
    if (search) {
      const s = search.toLowerCase();
      r = r.filter(o =>
        o.order_code.toLowerCase().includes(s) ||
        o.customer_code.toLowerCase().includes(s) ||
        (o.customer_name && o.customer_name.toLowerCase().includes(s)) ||
        (o.product_codes && o.product_codes.toLowerCase().includes(s))
      );
    }
    if (statusFilter) r = r.filter(o => o.status === statusFilter);
    if (clientFilter) r = r.filter(o => o.customer_code === clientFilter);
    if (productFilter) r = r.filter(o => (o.product_codes || '').split(',').map(p => p.trim()).includes(productFilter));
    if (dateFrom) r = r.filter(o => o.order_date && o.order_date >= dateFrom);
    if (dateTo)   r = r.filter(o => o.order_date && o.order_date <= dateTo);
    return r;
  }, [orders, search, statusFilter, clientFilter, productFilter, dateFrom, dateTo]);

  async function load() {
    setLoading(true);
    try { const r = await api.get('/orders'); setOrders(r.data); }
    finally { setLoading(false); }
  }

  const canCreate = ['admin', 'owner'].includes(user.role);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Orders</h1>
          <p className="text-gray-500 text-sm mt-0.5">{orders.length} total orders</p>
        </div>
        <div className="flex items-center gap-2">
          {['admin','owner','accounts'].includes(user.role) && (
            <button className="btn-secondary flex items-center gap-1.5 text-sm"
              onClick={() => downloadExcel('orders', 'orders.xlsx')}>
              <Download size={15} /> Export Excel
            </button>
          )}
          {canCreate && (
            <button className="btn-primary" onClick={() => setShowNew(true)}>
              <Plus size={16} /> New Order
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-5">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search size={16} className="absolute left-3 top-2.5 text-gray-400" />
          <input className="input pl-9" placeholder="Search order code, customer, product..." value={search}
            onChange={e => setSearch(e.target.value)} />
        </div>
        <select className="input max-w-[180px]" value={clientFilter} onChange={e => setClientFilter(e.target.value)}>
          <option value="">All Clients</option>
          {clientOptions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className="input max-w-[200px]" value={productFilter} onChange={e => setProductFilter(e.target.value)}>
          <option value="">All Products</option>
          {productOptions.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className="input max-w-[180px]" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
          <option value="">All Statuses</option>
          {ORDER_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s] || s}</option>)}
        </select>
        <input type="date" className="input w-[140px]" value={dateFrom}
          onChange={e => setDateFrom(e.target.value)} title="Order date from" />
        <input type="date" className="input w-[140px]" value={dateTo}
          onChange={e => setDateTo(e.target.value)} title="Order date to" />
        {(search || clientFilter || productFilter || statusFilter || dateFrom || dateTo) && (
          <button className="btn-ghost text-sm flex items-center gap-1 text-gray-500"
            onClick={() => { setSearch(''); setClientFilter(''); setProductFilter(''); setStatusFilter(''); setDateFrom(''); setDateTo(''); }}>
            <X size={14} /> Clear
          </button>
        )}
      </div>

      {/* Table */}
      <div className="card overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="table-header text-left">Order Code</th>
              <th className="table-header text-left">Type</th>
              <th className="table-header text-left">Customer</th>
              <th className="table-header text-left">Order Date</th>
              <th className="table-header text-center">Items</th>
              <th className="table-header text-left">Job Card</th>
              <th className="table-header text-left">Status</th>
              <th className="table-header text-left">Created By</th>
              {user.role === 'owner' && <th className="table-header" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading ? (
              <tr><td colSpan={9} className="table-cell text-center text-gray-400 py-12">Loading...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={9} className="table-cell text-center text-gray-400 py-12">No orders found</td></tr>
            ) : filtered.map(o => (
              <tr key={o.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => navigate(`/orders/${o.id}`)}>
                <td className="table-cell font-semibold text-brand-700">{o.order_code}</td>
                <td className="table-cell">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                    o.order_type === 'export_he'       ? 'bg-purple-100 text-purple-700' :
                    o.order_type === 'inventory_order' ? 'bg-amber-100 text-amber-700' :
                    o.order_type === 'io_export_he'    ? 'bg-orange-100 text-orange-700' :
                    o.order_type === 'io_local_he'     ? 'bg-teal-100 text-teal-700' :
                    o.order_type === 'finished_goods'  ? 'bg-emerald-100 text-emerald-700' :
                                                         'bg-blue-50 text-blue-700'
                  }`}>
                    {o.order_type === 'export_he'       ? 'Export HE' :
                     o.order_type === 'inventory_order' ? 'IO' :
                     o.order_type === 'io_export_he'    ? 'IO + Export HE' :
                     o.order_type === 'io_local_he'     ? 'IO + Local HE' :
                     o.order_type === 'finished_goods'  ? 'Finished Goods' :
                                                          'Local HE'}
                  </span>
                </td>
                <td className="table-cell">
                  <div className="font-medium">{o.customer_code}</div>
                  {o.customer_name && <div className="text-xs text-gray-400">{o.customer_name}</div>}
                </td>
                <td className="table-cell text-gray-600">{fmtDate(o.order_date)}</td>
                <td className="table-cell text-center">
                  {o.item_count > 0
                    ? <span className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full font-medium"><Package size={11} />{o.item_count}</span>
                    : <span className="text-gray-300 text-xs">—</span>}
                </td>
                <td className="table-cell">
                  {o.job_card_no
                    ? <span className="text-brand-600 font-medium text-xs">{o.job_card_no}</span>
                    : <span className="text-gray-300 text-xs">—</span>}
                </td>
                <td className="table-cell"><StatusBadge status={o.status} /></td>
                <td className="table-cell text-gray-500 text-xs">{o.created_by_name}</td>
                {user.role === 'owner' && (
                  <td className="table-cell" onClick={e => e.stopPropagation()}>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`Delete order "${o.order_code}" and all its data? This cannot be undone.`)) return;
                        try { await api.delete(`/orders/${o.id}`); setOrders(prev => prev.filter(x => x.id !== o.id)); }
                        catch (e) { alert(e.response?.data?.error || 'Failed to delete'); }
                      }}
                      className="p-1.5 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                      title="Delete order"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showNew && (
        <NewOrderModal
          prefill={replacement}
          onClose={() => { setShowNew(false); setReplacement(null); }}
          onSave={(id) => { setShowNew(false); setReplacement(null); navigate(`/orders/${id}`); }}
        />
      )}
    </div>
  );
}

// ── Item sub-modal ──────────────────────────────────────────────────────────
function ItemModal({ item, images: initialImages = [], orderType, customerId, onClose, onSave }) {
  const blank = {
    product_code: '', drawing_number: '', tube_material: '', tube_diameter: '',
    wattage: '', voltage: '', plating_instructions: '', quantity: '', remark: '', fittings: []
  };
  const [f, setF] = useState(item || blank);
  // Heater fittings — asked only for a 2in1 / 3in1 / Xin1 heater (owner, 12 Oct 2026).
  const askFittings = orderType !== 'finished_goods' && isBrazedHeater(f.drawing_number, f.product_code);
  const [images, setImages] = useState(initialImages); // File[] for new images
  const [error, setError] = useState('');
  const [products, setProducts] = useState([]);
  const [productSearch, setProductSearch] = useState(item?.product_code || '');
  const [showDropdown, setShowDropdown] = useState(false);
  const [inventoryItems, setInventoryItems] = useState([]);
  // selectedInventory: { [id]: qty }
  const [selectedInventory, setSelectedInventory] = useState(
    Object.fromEntries((item?.inventory_items || []).map(i => [i.id, i.qty || '']))
  );
  const [invSearch, setInvSearch] = useState('');
  const [showInvDropdown, setShowInvDropdown] = useState(false);
  // "Reuse a previous item" picker (only when adding a new item)
  const [prevItems, setPrevItems] = useState([]);
  const [copyFromItemId, setCopyFromItemId] = useState(item?.copy_from_item_id || null);
  // Reusing a previous item pins what identifies it. The product code and the
  // drawing number ARE the item — change either and it is a different heater
  // wearing the old one's drawing and its carried BOM. The server refuses them
  // too; this just stops the field looking editable.
  const reusing = !!copyFromItemId;
  // The tube locks only when the source carries a REAL tube off the dropdown.
  // Older items hold free text ("Incoloy", "Copper"), which is not a selectable
  // option — those stay open so a proper tube can be picked.
  const [reuseTubeLocked, setReuseTubeLocked] = useState(false);
  // Inventory Order: whose earlier items to reuse (owner, 17 Dec 2026: "choose a inventory
  // order from a company previous order").
  const [srcCompanyId, setSrcCompanyId] = useState(customerId || '');
  const [companies, setCompanies] = useState([]);
  useEffect(() => {
    if (orderType !== 'inventory_order') return;
    api.get('/customers').then(r => setCompanies(r.data || [])).catch(() => setCompanies([]));
  }, [orderType]);
  const prevFor = orderType === 'inventory_order' && srcCompanyId ? srcCompanyId : customerId;
  const otherCo = orderType === 'inventory_order' && !!srcCompanyId && String(srcCompanyId) !== String(customerId);

  const imgRef = useRef();
  const set = k => e => setF(p => ({ ...p, [k]: e.target.value }));

  useEffect(() => {
    api.get('/products').then(r => setProducts(r.data)).catch(() => {});
    api.get('/inventory').then(r => setInventoryItems(r.data)).catch(() => {});
  }, []);

  // Load the customer's previous items so they can be reused without re-entry
  useEffect(() => {
    if (item || !prevFor) { setPrevItems([]); return; }
    // A late answer for a company no longer picked must not replace the list
    // (IO's long list arrived after JSK's and wiped it — owner, 17 Dec 2026).
    let live = true;
    setPrevItems([]);
    api.get(`/orders/customer/${prevFor}/previous-items`)
      .then(r => { if (live) setPrevItems(r.data); }).catch(() => { if (live) setPrevItems([]); });
    return () => { live = false; };
  }, [prevFor, item]);

  const selectPrevItem = (e) => {
    const id = e.target.value;
    if (!id) { setCopyFromItemId(null); setReuseTubeLocked(false); return; }
    const p = prevItems.find(x => String(x.id) === String(id));
    if (!p) return;
    const realTube = !!p.tube_material && tubeItems.some(i => i.item_code === p.tube_material);
    setReuseTubeLocked(realTube);
    setF({
      product_code: p.product_code || '', drawing_number: p.drawing_number || '',
      // Carried and locked when it is a real tube; left blank to be picked when
      // the source only held free text.
      tube_material: realTube ? p.tube_material : '',
      tube_diameter: p.tube_diameter || '',
      wattage: p.wattage || '', voltage: p.voltage || '',
      plating_instructions: p.plating_instructions || '',
      quantity: '', // left blank on purpose — quantity varies per order
      remark: p.remark || '',
      fittings: normalizeFittings(p.fittings),
    });
    setProductSearch(p.product_code || '');
    setCopyFromItemId(p.id); // inventory is copied server-side from the source item
  };

  const filteredInventory = inventoryItems.filter(i =>
    (i.item_code || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.name || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.category || '').toLowerCase().includes(invSearch.toLowerCase())
  ).slice(0, 10);

  const toggleInventory = (id) => {
    setSelectedInventory(prev => {
      if (id in prev) { const n = { ...prev }; delete n[id]; return n; }
      return { ...prev, [id]: '' };
    });
  };

  const setInvQty = (id, qty) => setSelectedInventory(prev => ({ ...prev, [id]: qty }));

  const selectedInventoryItems = inventoryItems.filter(i => i.id in selectedInventory);

  // Tube Material options come from the "Tube" inventory category (stores the item code),
  // less the hidden ones (copper 0.6 mm — owner, 1 Jan 2027).
  const tubeItems = orderTubeItems(inventoryItems);

  const filteredProducts = products.filter(p =>
    (p.product_code || '').toLowerCase().includes(productSearch.toLowerCase()) ||
    (p.name || '').toLowerCase().includes(productSearch.toLowerCase())
  ).slice(0, 8);

  const selectProduct = (p) => {
    setF(prev => ({ ...prev, product_code: p.product_code }));
    setProductSearch(p.product_code);
    setShowDropdown(false);
  };

  const addImages = async (e) => {
    const files = await compressImages(e.target.files);
    setImages(prev => [...prev, ...files]);
    e.target.value = '';
  };

  const handleSave = () => {
    const missing = validateItem(f);
    if (missing.length) {
      setError(`Required fields missing: ${missing.join(', ')}`);
      return;
    }
    if (askFittings && !fittingsChosen(f.fittings)) {
      setError('Choose the heater fittings for this 2in1 / 3in1 item, or tick "None of the above".');
      return;
    }
    // Inventory is no longer chosen here — design selects it at the drawing stage.
    // copy_src is for this form only (the server ignores it): it lets each queued
    // item say what will happen to its list under the order type finally chosen.
    const src = prevItems.find(p => String(p.id) === String(copyFromItemId));
    const copy_src = !copyFromItemId ? null
      : src ? { order_code: src.order_code, order_type: src.order_type, has_list: (src.inventory_items?.length || 0) > 0, other_co: otherCo }
      : (item?.copy_src || null);
    onSave({ ...f, fittings: askFittings ? normalizeFittings(f.fittings) : [], copy_from_item_id: copyFromItemId || null, copy_src }, images);
  };

  return (
    <Modal open title={item ? 'Edit Item' : 'Add Item'} onClose={onClose} size="lg">
      <div className="grid grid-cols-2 gap-4">
        {/* Reuse a previous item (only when adding a new item) */}
        {!item && (
          <div className="col-span-2 bg-brand-50 border border-brand-100 rounded-lg p-3">
            <label className="label flex items-center gap-1.5 mb-0">
              <RotateCcw size={13} /> Reuse a previous item {orderType === 'inventory_order' ? 'from any company' : 'for this customer'}
              <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            {/* An Inventory Order can reuse any company's earlier item (owner, 17 Dec 2026):
                its details come in; the raw material is added for this order. */}
            {orderType === 'inventory_order' && (
              <div className="mt-1.5 flex items-center gap-2">
                <span className="text-xs text-gray-600 flex-shrink-0">Company</span>
                <select className="input py-1 text-sm" value={srcCompanyId || ''} onChange={e => { setSrcCompanyId(e.target.value); setCopyFromItemId(null); }}>
                  <option value={customerId || ''}>This order's customer</option>
                  {companies.filter(c => String(c.id) !== String(customerId)).map(c => (
                    <option key={c.id} value={c.id}>{c.customer_code} — {c.name}</option>
                  ))}
                </select>
              </div>
            )}

            {!customerId ? (
              <p className="text-xs text-gray-400 mt-1">Select a customer on the order first to see their past items.</p>
            ) : prevItems.length === 0 ? (
              <p className="text-xs text-gray-400 mt-1">No previous items found for {orderType === 'inventory_order' && String(prevFor) !== String(customerId) ? 'this company' : 'this customer'}.</p>
            ) : (
              <>
                <select className="input mt-1" value={copyFromItemId || ''} onChange={selectPrevItem}>
                  <option value="">Start fresh — enter new item details</option>
                  {prevItems.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.order_code} · {orderTypeLabel(p.order_type)} · {p.drawing_number || p.product_code || 'item'}
                      {p.has_drawing ? ' · has drawing' : ''} · qty {p.quantity}
                    </option>
                  ))}
                </select>
                {copyFromItemId && (
                  <p className="text-xs text-brand-600 mt-1.5">
                    {prevItems.find(p => String(p.id) === String(copyFromItemId))?.app_sheet
                      ? 'Details pre-filled. Its drawing was made in the app, so the app draws it again for this order on Drawings to make — with this order\'s code, client, quantity and parts — once design confirms the inventory.'
                      : prevItems.find(p => String(p.id) === String(copyFromItemId))?.has_drawing
                      ? 'Details pre-filled. Its reference drawing will be copied in for re-approval.'
                      : 'Details pre-filled. This item had no drawing on file.'}
                    {' '}The product code and drawing number are fixed to the previous item
                    {reuseTubeLocked ? ', and so is its tube' : ''}. Enter this order's quantity
                    (left blank since it varies); plating and remark can be changed.
                    Choose "Start fresh" to enter a different item.
                    {/* Inventory lists are carried only within one group of order types (owner, 3 Oct 2026). */}
                    {' '}{otherCo ? ((prevItems.find(p => String(p.id) === String(copyFromItemId))?.inventory_items?.length || 0) > 0 ? 'Its raw material list is copied too, re-sized to this quantity.' : 'It has no raw material list — design adds it.') : reuseListNote(prevItems.find(p => String(p.id) === String(copyFromItemId)), orderType)}
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {/* Product Code */}
        <div className="col-span-2 relative">
          <label className="label">Product Code <span className="text-red-500">*</span></label>
          <input
            className="input disabled:bg-gray-100 disabled:text-gray-500"
            disabled={reusing}
            placeholder="Search by product code or name..."
            value={productSearch}
            onChange={e => { setProductSearch(e.target.value); setShowDropdown(true); setF(p => ({ ...p, product_code: e.target.value })); }}
            onFocus={() => !reusing && setShowDropdown(true)}
            onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
            autoComplete="off"
          />
          {showDropdown && filteredProducts.length > 0 && (
            <div className="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-52 overflow-y-auto">
              {filteredProducts.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="w-full text-left px-4 py-2.5 hover:bg-brand-50 flex items-center gap-3 border-b border-gray-50 last:border-0"
                  onMouseDown={() => selectProduct(p)}
                >
                  {p.photo_file ? (
                    <img src={`/uploads/${p.photo_file}`} alt={p.name} className="w-8 h-8 object-cover rounded-md border border-gray-200 flex-shrink-0" />
                  ) : (
                    <div className="w-8 h-8 rounded-md bg-gray-100 flex-shrink-0" />
                  )}
                  <div>
                    <p className="text-sm font-semibold text-brand-700">{p.product_code}</p>
                    <p className="text-xs text-gray-500">{p.name}{p.category ? ` · ${p.category}` : ''}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Drawing Number */}
        <div className="col-span-2">
          <label className="label">Drawing Number <span className="text-red-500">*</span></label>
          <input className="input disabled:bg-gray-100 disabled:text-gray-500" disabled={reusing}
            placeholder="e.g. PT-FlangeHe-QU-2Kw-Cop"
            value={f.drawing_number} onChange={set('drawing_number')} />
        </div>

        {/* Tube */}
        <div>
          <label className="label">Tube Material <span className="text-red-500">*</span></label>
          <select className="input disabled:bg-gray-100 disabled:text-gray-500"
            disabled={reusing && reuseTubeLocked}
            value={f.tube_material} onChange={set('tube_material')}>
            <option value="">— Select tube —</option>
            {f.tube_material && !tubeItems.some(i => i.item_code === f.tube_material) && (
              <option value={f.tube_material}>{f.tube_material} (existing)</option>
            )}
            {tubeItems.map(i => (
              <option key={i.id} value={i.item_code}>{i.item_code} — {i.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Tube Diameter (mm) <span className="text-red-500">*</span></label>
          <select className="input disabled:bg-gray-100 disabled:text-gray-500"
            disabled={reusing && reuseTubeLocked}
            value={f.tube_diameter} onChange={set('tube_diameter')}>
            <option value="">— Select diameter —</option>
            <option value="6">6mm</option>
            <option value="8">8mm</option>
            <option value="11">11mm</option>
          </select>
        </div>

        {/* Electrical */}
        <div>
          <label className="label">Wattage (W) <span className="text-red-500">*</span></label>
          <input className="input disabled:bg-gray-100 disabled:text-gray-500" disabled={reusing}
            type="number" step="any" placeholder="e.g. 2000"
            value={f.wattage} onChange={set('wattage')} />
        </div>
        <div>
          <label className="label">Voltage (V) <span className="text-red-500">*</span></label>
          <input className="input disabled:bg-gray-100 disabled:text-gray-500" disabled={reusing}
            type="number" step="any" placeholder="e.g. 230"
            value={f.voltage} onChange={set('voltage')} />
        </div>

        {/* Plating */}
        <div className="col-span-2">
          <label className="label">Plating Instructions <span className="text-red-500">*</span></label>
          <select className="input" value={f.plating_instructions ?? ''} onChange={set('plating_instructions')}>
            <option value="">— select —</option>
            {PLATING_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
            {f.plating_instructions && !PLATING_OPTIONS.includes(f.plating_instructions) && (
              <option value={f.plating_instructions}>{f.plating_instructions} (existing)</option>
            )}
          </select>
        </div>

        {/* Quantity + Remark */}
        <div>
          <label className="label">Quantity <span className="text-red-500">*</span></label>
          <input className="input" type="number" min="1" placeholder="e.g. 20"
            value={f.quantity} onChange={set('quantity')} />
        </div>
        <div>
          <label className="label">Remark <span className="text-gray-400 font-normal">(optional)</span></label>
          <input className="input" placeholder="Any remarks..."
            value={f.remark} onChange={set('remark')} />
        </div>

        {askFittings && (
          <div className="col-span-2">
            <label className="label">Heater fittings <span className="text-gray-400 font-normal">(tick all this heater has)</span></label>
            <HeaterFittingsPicker value={f.fittings} onChange={v => setF(p => ({ ...p, fittings: v }))} />
          </div>
        )}

        {/* Inventory is now selected by design at the drawing-upload stage */}
        <div className="col-span-2 text-xs text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 flex items-center gap-1.5">
          <Package size={13} className="text-gray-400" />
          Inventory for this item is chosen by the design team when they upload its drawing.
        </div>

        {/* Reference Images */}
        <div className="col-span-2">
          <label className="label">
            <ImageIcon size={13} className="inline mr-1 text-blue-500" />
            Reference Images <span className="text-gray-400 font-normal">(from client — optional)</span>
          </label>
          <div className="border-2 border-dashed border-gray-200 rounded-xl p-4 bg-gray-50">
            <input ref={imgRef} type="file" multiple accept=".jpg,.jpeg,.png,.gif,.webp"
              className="hidden" onChange={addImages} />
            {images.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-3">
                {images.map((file, i) => (
                  <div key={i} className="relative group">
                    <img
                      src={URL.createObjectURL(file)}
                      alt={file.name}
                      className="w-16 h-16 object-cover rounded-lg border border-gray-200"
                    />
                    <button
                      type="button"
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={() => setImages(prev => prev.filter((_, j) => j !== i))}
                    >
                      <X size={10} />
                    </button>
                    <span className="sr-only">{file.name}</span>
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              className="btn-secondary btn-sm w-full"
              onClick={() => imgRef.current.click()}
            >
              <ImageIcon size={14} />
              {images.length > 0 ? 'Add More Images' : 'Add Reference Images'}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-3">
          {error}
        </p>
      )}

      <div className="flex gap-3 mt-5">
        <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button className="btn-primary flex-1" onClick={handleSave}>
          {item ? 'Update Item' : 'Add Item'}
        </button>
      </div>
    </Modal>
  );
}

// ── New Order modal ─────────────────────────────────────────────────────────
function NewOrderModal({ onClose, onSave, prefill = null }) {
  const [form, setForm] = useState({
    order_code: '',
    customer_id: '',
    inquiry_id: '',
    order_date: new Date().toISOString().split('T')[0],
    dispatch_date: '',
    notes: '',
    order_type: 'local_he',
    // a replacement for a customer query: pre-filled, and saving closes the query
    ...(prefill?.form || {}),
    ...(prefill?.replacement ? { customer_id: String(prefill.form?.customer_id || ''), replacement_query_id: prefill.replacement?.query_id,
                    replacement_summary: prefill.summary || '' } : {}),
    // made wrongly in production (owner, 9 Oct 2026): the order it replaces; a normal order otherwise
    ...(prefill?.replacement_of ? { customer_id: String(prefill.form?.customer_id || ''), replacement_of_order_id: prefill.replacement_of.order_id } : {}),
  });
  const [customers, setCustomers] = useState([]);
  const [quotationFile, setQuotationFile] = useState(null);
  const [items, setItems] = useState(prefill?.items || []);
  const [itemImages, setItemImages] = useState({}); // { [itemIndex]: File[] }
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null); // { index, data, images }
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/customers').then(r => setCustomers(r.data)).catch(() => {});
    api.get('/orders/next-code').then(r => setForm(f => ({ ...f, order_code: r.data.code }))).catch(() => {});
  }, []);

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  // A pure PHE inventory order has no external customer: its client is ALWAYS
  // IO and cannot be changed, and IO is for Inventory Orders only (owner,
  // 10 Oct 2026). The io_* combo types need their real customer.
  const isInventoryOnly = form.order_type === 'inventory_order';
  const ioCust = customers.find(c => String(c.customer_code || '').trim().toUpperCase() === 'IO') || null;
  useEffect(() => {
    if (!ioCust) return;
    setForm(f => (f.order_type === 'inventory_order'
      ? (f.customer_id === String(ioCust.id) ? f : { ...f, customer_id: String(ioCust.id) })
      : (f.customer_id === String(ioCust.id) ? { ...f, customer_id: '' } : f)));
  }, [form.order_type, ioCust?.id]);

  const addItem = (data, files) => {
    if (editingItem !== null) {
      setItems(prev => prev.map((it, i) => i === editingItem.index ? data : it));
      setItemImages(prev => ({ ...prev, [editingItem.index]: files }));
    } else {
      const newIdx = items.length;
      setItems(prev => [...prev, data]);
      setItemImages(prev => ({ ...prev, [newIdx]: files }));
    }
    setShowItemModal(false);
    setEditingItem(null);
  };

  const removeItem = (idx) => {
    setItems(prev => prev.filter((_, i) => i !== idx));
    setItemImages(prev => {
      const next = {};
      Object.keys(prev).forEach(k => {
        const ki = parseInt(k);
        if (ki < idx) next[ki] = prev[k];
        else if (ki > idx) next[ki - 1] = prev[k];
      });
      return next;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (items.length === 0) {
      setError('Please add at least one item before creating the order.');
      return;
    }

    setSaving(true);
    try {
      // 1. Create the order
      const orderRes = await api.post('/orders', form);
      const orderId = orderRes.data.id;

      // 2. Upload quotation if selected
      if (quotationFile) {
        const fd = new FormData();
        fd.append('file', quotationFile);
        fd.append('sent_date', form.order_date);
        await api.post(`/orders/${orderId}/quotation`, fd);
      }

      // 3. Save all items, then upload their reference images
      // (batched — the server accepts up to 40 images per request)
      for (let i = 0; i < items.length; i++) {
        const itemRes = await api.post(`/orders/${orderId}/items`, items[i]);
        const itemId = itemRes.data.id;
        const files = itemImages[i] || [];
        for (let j = 0; j < files.length; j += 25) {
          const fd = new FormData();
          files.slice(j, j + 25).forEach(f => fd.append('images', f));
          await api.post(`/orders/${orderId}/items/${itemId}/images`, fd);
        }
      }

      onSave(orderId);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to create order');
      setSaving(false);
    }
  };

  return (
    <>
      <Modal open title={prefill?.replacement_of ? `Replacement order — ${prefill.replacement_of.order_code}` : prefill ? `Replacement order — query ${prefill.replacement?.query_no}` : 'New Order'} onClose={onClose} size="xl">
        <form onSubmit={handleSubmit} className="space-y-6">
          {prefill?.replacement_of && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
              Replaces <b>{prefill.replacement_of.order_code}</b>, made wrongly in production. Pre-filled from it — change
              anything you need (drawing, product, tube, wattage, quantity…); design adds the drawing and inventory as for
              any new order. Its job cards will end in <b>-RPL</b>, and its <b>invoice is needed to dispatch</b>, as for any order.
            </div>
          )}
          {prefill?.replacement && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
              Replacement for query <b>{prefill.replacement?.query_no}</b> — {prefill.replacement?.qty} pcs of <b>{prefill.replacement?.job_card_no}</b> ({prefill.replacement?.order_code}).
              Pre-filled from that card — change anything you need (drawing, product, tube, wattage, quantity…); design adds the
              drawing and inventory as for any new order. Its job cards will end in <b>-RPL</b> and need no invoice to dispatch. Saving closes the query.
            </div>
          )}

          {/* ── Order Details ── */}
          <section>
            <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3 pb-1 border-b border-gray-100">
              Order Details
            </h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Order Code <span className="text-red-500">*</span></label>
                <input className="input" placeholder="Auto-generating..." value={form.order_code} onChange={set('order_code')} required />
              </div>
              <div>
                <label className="label">Order Type <span className="text-red-500">*</span></label>
                <select className="input" value={form.order_type} onChange={set('order_type')} required>
                  <option value="local_he">Local HE</option>
                  <option value="export_he">Export HE</option>
                  <option value="inventory_order">Inventory Order (IO)</option>
                  <option value="io_export_he">IO + Export HE</option>
                  <option value="io_local_he">IO + Local HE</option>
                  <option value="finished_goods">Finished Goods (from stock)</option>
                </select>
              </div>
              <div>
                <label className="label">Order Date <span className="text-red-500">*</span></label>
                <input className="input" type="date" value={form.order_date} onChange={set('order_date')} required />
              </div>
              <div>
                <label className="label">
                  Customer {isInventoryOnly
                    ? <span className="text-gray-400 font-normal">(always IO for an Inventory Order)</span>
                    : <span className="text-red-500">*</span>}
                </label>
                {isInventoryOnly ? (
                  <div className="input bg-gray-100 text-gray-600" title="An Inventory Order's client is always IO and cannot be changed">
                    IO — {ioCust?.name || 'Inventory Order - PHE'}
                  </div>
                ) : (
                  <select className="input" value={form.customer_id} onChange={set('customer_id')} required>
                    <option value="">Select customer...</option>
                    {customers.filter(c => c !== ioCust).map(c => <option key={c.id} value={c.id}>{c.customer_code} — {c.name}</option>)}
                  </select>
                )}
              </div>
              <div className="col-span-2">
                <label className="label">Notes</label>
                <textarea className="input h-16 resize-none" placeholder="Any notes about the order..." value={form.notes} onChange={set('notes')} />
              </div>
            </div>
          </section>

          {/* ── Quotation Upload ── */}
          <section>
            <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3 pb-1 border-b border-gray-100">
              Quotation <span className="text-gray-400 font-normal normal-case">(optional)</span>
            </h3>
            <FileUpload onFile={setQuotationFile} accept=".pdf" label="Upload quotation PDF" />
          </section>

          {/* ── Items ── */}
          <section>
            <div className="flex items-center justify-between mb-3 pb-1 border-b border-gray-100">
              <div>
                <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">
                  Items <span className="text-gray-400 font-normal normal-case">({items.length})</span>
                </h3>
                <p className="text-xs text-gray-400 mt-0.5">At least one item is required to create an order.</p>
              </div>
              <button type="button" className="btn-secondary btn-sm" onClick={() => { setEditingItem(null); setShowItemModal(true); }}>
                <Plus size={14} /> Add Item
              </button>
            </div>

            {items.length === 0 ? (
              <div className="text-center py-8 border-2 border-dashed border-gray-200 rounded-xl text-gray-400 text-sm">
                <Package size={28} className="mx-auto mb-2 text-gray-300" />
                No items added yet. Click <strong>Add Item</strong> to add product details.
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((item, idx) => (
                  <div key={idx} className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
                    <div className="flex items-start gap-3">
                      <span className="w-6 h-6 rounded-full bg-brand-100 text-brand-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                        {idx + 1}
                      </span>
                      <div className="flex-1 grid grid-cols-4 gap-x-4 gap-y-0.5 text-sm">
                        <div className="col-span-2">
                          <span className="text-gray-400 text-xs">Drawing: </span>
                          <span className="font-semibold">{item.drawing_number}</span>
                        </div>
                        <div>
                          <span className="text-gray-400 text-xs">Tube: </span>
                          <span>{item.tube_material}{item.tube_diameter && <span className="text-gray-400"> · {item.tube_diameter}mm</span>}</span>
                        </div>
                        <div>
                          <span className="text-gray-400 text-xs">Elec: </span>
                          <span>{item.wattage}W / {item.voltage}V</span>
                        </div>
                        <div className="col-span-2">
                          <span className="text-gray-400 text-xs">Plating: </span>
                          <span>{item.plating_instructions}</span>
                        </div>
                        {item.remark && (
                          <div className="col-span-2">
                            <span className="text-gray-400 text-xs">Remark: </span>
                            <span className="text-gray-600">{item.remark}</span>
                          </div>
                        )}
                        <FittingsText value={item.fittings} className="col-span-4 text-sm" />
                        {item.copy_from_item_id && item.copy_src && (
                          <div className="col-span-4 text-xs text-brand-600">
                            Reused from {item.copy_src.order_code} ({orderTypeLabel(item.copy_src.order_type)}). {item.copy_src.other_co ? (item.copy_src.has_list ? 'Its raw material list is copied too, re-sized to this quantity.' : 'It has no raw material list — design adds it.') : reuseListNote(item.copy_src, form.order_type)}
                          </div>
                        )}
                        {/* Image thumbnails preview */}
                        {itemImages[idx]?.length > 0 && (
                          <div className="col-span-4 mt-1.5 flex flex-wrap gap-1.5">
                            {itemImages[idx].map((f, fi) => (
                              <img key={fi} src={URL.createObjectURL(f)} alt=""
                                className="w-10 h-10 object-cover rounded border border-gray-200" />
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <div className="text-sm font-bold text-gray-900 bg-white border border-gray-200 rounded-lg px-2 py-0.5">
                          Qty: {item.quantity}
                        </div>
                      </div>
                      <div className="flex gap-1 flex-shrink-0">
                        <button type="button" className="btn-ghost btn-sm p-1.5" title="Edit"
                          onClick={() => { setEditingItem({ index: idx, data: item, images: itemImages[idx] || [] }); setShowItemModal(true); }}>
                          <Edit2 size={14} />
                        </button>
                        <button type="button" className="btn-ghost btn-sm p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50" title="Remove"
                          onClick={() => removeItem(idx)}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>}

          <div className="flex gap-3 pt-2">
            <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
            <button
              type="submit"
              className="btn-primary flex-1"
              disabled={saving || items.length === 0}
              title={items.length === 0 ? 'Add at least one item first' : ''}
            >
              {saving
                ? 'Creating...'
                : items.length === 0
                  ? 'Add Items First'
                  : `Create Order · ${items.length} item${items.length > 1 ? 's' : ''}`}
            </button>
          </div>
        </form>
      </Modal>

      {showItemModal && (
        <ItemModal
          item={editingItem?.data || null}
          images={editingItem?.images || []}
          orderType={form.order_type}
          customerId={form.customer_id}
          onClose={() => { setShowItemModal(false); setEditingItem(null); }}
          onSave={addItem}
        />
      )}
    </>
  );
}
