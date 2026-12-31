import { useEffect, useRef, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import api, { uploadApi } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import StatusBadge from '../../components/ui/StatusBadge';
import Modal from '../../components/ui/Modal';
import FileUpload from '../../components/ui/FileUpload';
import DrawingUploadModal from '../../components/DrawingUploadModal';
import InventoryEditModal from '../../components/InventoryEditModal';
import HeaterFittingsPicker, { FittingsText } from '../../components/HeaterFittings';
import { isBrazedHeater, normalizeFittings, fittingsChosen } from '../../lib/heaterFittings';
import TerminalPinsBox, { TERMINAL_ROLES } from '../../components/TerminalPinsBox';
import { fmtDate, fmtDateTime, ACTIVITY_ICONS, ROLE_COLORS, ROLE_LABELS, transliterateHindi, transliterateGujarati, ORDER_TYPE_COLORS, orderTypeLabel, reuseListNote, TERMINAL_GROUPS, noInventoryItem } from '../../lib/utils';
import { printJobCardSlip } from '../../lib/printJobCardSlip';
import { splitQuantity, MAX_CARD_QTY, SPLIT_MARKER } from '../../lib/jobCardSplit';
import { compressImages } from '../../lib/compressImage';
import {
  ArrowLeft, CheckCircle, CheckCircle2, XCircle, FileText, Plus, Upload,
  ExternalLink, Trash2, Edit2, Package, PenLine, MessageSquare,
  Clock, AlertTriangle, Image as ImageIcon, Send, X, RefreshCw, ClipboardList, Paperclip, Download, File, RotateCcw, Printer } from 'lucide-react';

// Fixed plating-instruction choices for order items.
const PLATING_OPTIONS = ['Nickel Plating', 'Electropolish', 'Teflon Coating', 'Buffing', 'No Plating'];

// ── Required-field validation (mirrors OrderList) ────────────────────────────
function validateItem(f) {
  const missing = [];
  if (!f.drawing_number?.trim())       missing.push('Drawing Number');
  if (!f.tube_material?.trim())        missing.push('Tube Material');
  if (!f.tube_diameter)                missing.push('Tube Diameter');
  if (!f.wattage)                      missing.push('Wattage');
  if (!f.voltage)                      missing.push('Voltage');
  if (!f.plating_instructions?.trim()) missing.push('Plating Instructions');
  if (!f.quantity)                     missing.push('Quantity');
  return missing;
}

// Orders allowed to upload job cards before their drawings are approved.
// Drawings still show and follow the normal approval flow.
// Drawing bypass is a per-order DB flag (orders.drawing_bypassed) toggled by
// the owner from the Reference Drawings section — no hardcoded list.

// Material slip for the shopfloor: prints once design has selected the item's
// inventory. Names carried in English + ગુજરાતી (stored, else transliterated)
// + हिंदी (transliterated); blank Issued/Scrap/Sign columns travel with the
// job card to the store and floor.

export default function OrderDetail() {
  const { id } = useParams();
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sidebarTab, setSidebarTab] = useState('chat');

  // Modal visibility
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [showQuotationModal, setShowQuotationModal] = useState(false);
  const [showJobCardModal, setShowJobCardModal] = useState(false);
  const [jobCardItemId, setJobCardItemId] = useState(null);
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [invEditItem, setInvEditItem] = useState(null);
  const [showDrawingModal, setShowDrawingModal] = useState(false);
  const [drawingUploadItemId, setDrawingUploadItemId] = useState(null); // null = order-level upload
  const [drawingUploadItem, setDrawingUploadItem]     = useState(null); // full item object for modal title
  const [showDrawingRejectModal, setShowDrawingRejectModal] = useState(false);
  const [deletingJobCard, setDeletingJobCard] = useState(null);
  const [editingOrder, setEditingOrder] = useState(false);
  const [editFields, setEditFields] = useState({});
  const [resubmitting, setResubmitting] = useState(false);
  const [fgJobCardItem, setFgJobCardItem] = useState(null); // item to create an FG inventory job card for

  const load = () =>
    api.get(`/orders/${id}`).then(r => setOrder(r.data)).finally(() => setLoading(false));
  useEffect(() => { load(); }, [id]);

  if (loading) return <div className="p-8 text-center text-gray-400">Loading order...</div>;
  if (!order) return <div className="p-8 text-center text-red-500">Order not found</div>;

  const restrictedRole       = ['design', 'qc', 'production'].includes(user.role);
  // Step 1: Owner approves the order (business approval — no drawing gate)
  const canApprove           = user.role === 'owner' && order.status === 'pending_approval';
  const orderApproved        = !['pending_approval', 'rejected'].includes(order.status);
  const isRejected           = order.status === 'rejected';
  const canResubmit          = isRejected && ['admin', 'owner', 'accounts'].includes(user.role);
  const hasDrawings          = order.order_drawings?.length > 0;
  // Per-item drawing status (computed server-side)
  const itemDrawingStatus    = order.item_drawing_status || {};
  const allItemsApproved     = (order.items || []).length > 0 &&
    (order.items || []).every(it => itemDrawingStatus[it.id] === 'approved');
  // Finished Goods orders skip production/job cards — they need an inventory QC report instead
  const isFG                 = order.order_type === 'finished_goods';
  const canManageItems       = ['admin', 'owner'].includes(user.role) || canResubmit;
  const canEditInventory     = ['design', 'admin', 'owner'].includes(user.role);

  // Design says the carried BOM is right as it stands. The other way to clear
  // the flag is to edit the quantities, which confirms it on the way past.
  const confirmBom = async (item) => {
    if (!window.confirm(`Confirm the inventory on ${item.drawing_number || `item #${item.id}`} is correct for ${item.quantity} pcs?`)) return;
    try {
      await api.put(`/orders/${id}/items/${item.id}/bom-confirm`);
      load();
    } catch (e) { alert(e.response?.data?.error || 'Could not confirm'); }
  };
  const canUploadQuotation   = ['admin', 'owner'].includes(user.role) && !restrictedRole;
  // Step 2: Design can upload drawings only after order is approved
  const canUploadDrawing     = ['design', 'admin', 'owner'].includes(user.role) && orderApproved;
  // Step 3: Job card uploadable only if order approved AND item's drawing is individually approved
  const canUploadJobCardBase = ['admin', 'owner'].includes(user.role) && orderApproved;

  const handleDeleteItem = async (itemId) => {
    if (!window.confirm('Remove this item?')) return;
    await api.delete(`/orders/${id}/items/${itemId}`);
    load();
  };

  const handleDeleteItemImage = async (itemId, imageId) => {
    if (!window.confirm('Delete this image?')) return;
    await api.delete(`/orders/${id}/items/${itemId}/images/${imageId}`);
    load();
  };

  const handleDeleteDrawing = async (drawingId) => {
    if (!window.confirm('Delete this drawing?\n\nA new drawing can then be uploaded for this item — it will go through owner approval again.')) return;
    await api.delete(`/orders/${id}/drawings/${drawingId}`);
    load();
  };

  const handleDeleteJobCard = async (jcId) => {
    if (!window.confirm('Delete this job card? This cannot be undone.')) return;
    try {
      await api.delete(`/job-cards/${jcId}`);
      load();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to delete job card');
    }
  };

  const handleDeleteOrder = async () => {
    if (!window.confirm(`Delete order "${order.order_code}" and ALL its job cards, items and files? This cannot be undone.`)) return;
    try {
      await api.delete(`/orders/${id}`);
      navigate('/orders');
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to delete order');
    }
  };

  const startEditOrder = () => {
    setEditFields({
      dispatch_date: order.dispatch_date ? order.dispatch_date.slice(0, 10) : '',
      notes: order.notes || '',
      order_type: order.order_type || 'local_he',
    });
    setEditingOrder(true);
  };

  const saveOrderEdits = async () => {
    await api.put(`/orders/${id}`, editFields);
    setEditingOrder(false);
    load();
  };

  const handleResubmit = async () => {
    if (!window.confirm('Resubmit this order for approval?')) return;
    setResubmitting(true);
    try {
      if (editingOrder) await saveOrderEdits();
      await api.put(`/orders/${id}/resubmit`);
      load();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to resubmit');
    }
    setResubmitting(false);
  };

  const isImage = (name) => /\.(jpg|jpeg|png|gif|webp)$/i.test(name);

  return (
    <div className="p-6 max-w-6xl mx-auto">
      {/* ── Header ── */}
      <div className="flex items-center gap-4 mb-6">
        <button onClick={() => navigate('/orders')} className="btn-ghost btn-sm">
          <ArrowLeft size={16} /> Back
        </button>
        <div className="flex-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-gray-900">{order.order_code}</h1>
            <StatusBadge status={order.status} />
          </div>
          <p className="text-gray-500 text-sm mt-0.5">
            Created by {order.created_by_name} · {fmtDate(order.order_date)}
          </p>
        </div>
        <div className="flex gap-2">
          {user.role === 'owner' && (
            <Link to={`/order-timeline/${order.id}`} className="btn-secondary btn-sm flex items-center gap-1">
              <ClipboardList size={15} /> Timeline
            </Link>
          )}
          {user.role === 'owner' && !restrictedRole && (
            <button className="btn-danger btn-sm" onClick={handleDeleteOrder} title="Delete this order">
              <Trash2 size={15} /> Delete Order
            </button>
          )}
          {canResubmit && (
            <button className="btn-primary" onClick={handleResubmit} disabled={resubmitting}>
              <Send size={15} /> {resubmitting ? 'Resubmitting...' : 'Resubmit for Approval'}
            </button>
          )}
          {canApprove && !restrictedRole && (
            <>
              <button className="btn-danger btn-sm" onClick={() => setShowRejectModal(true)}>
                <XCircle size={15} /> Reject
              </button>
              <button className="btn-primary" onClick={() => setShowApproveModal(true)}>
                <CheckCircle size={15} /> Approve Order
              </button>
            </>
          )}
        </div>
      </div>

      {/* Customer Query Alert Banner */}
      {isRejected && (
        <div className="mb-5 bg-red-50 border border-red-200 rounded-xl px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <XCircle size={20} className="text-red-500 flex-shrink-0" />
            <div>
              <p className="text-sm font-semibold text-red-800">Order Rejected</p>
              {order.rejection_reason && (
                <p className="text-sm text-red-600 mt-0.5">{order.rejection_reason}</p>
              )}
              {canResubmit && (
                <p className="text-xs text-red-500 mt-1">Edit the order details or items below, then resubmit for approval.</p>
              )}
            </div>
          </div>
          {canResubmit && (
            <button className="btn-primary btn-sm flex-shrink-0" onClick={handleResubmit} disabled={resubmitting}>
              <Send size={14} /> {resubmitting ? 'Resubmitting...' : 'Resubmit'}
            </button>
          )}
        </div>
      )}

      {/* Made wrongly in production → replacement order (owner, 9 Oct 2026) */}
      {order.replacement_of_order_id && (
        <div className="mb-5 bg-blue-50 border border-blue-200 rounded-xl px-5 py-3 text-sm text-blue-900">
          Replacement for <Link to={`/orders/${order.replacement_of_order_id}`} className="font-semibold underline">{order.replacement_of_code || 'the earlier order'}</Link>, made wrongly in production.
          Its job cards end in -RPL; the invoice is needed to dispatch, as for any order.
        </div>
      )}
      {order.status === 'replaced' && (
        <div className="mb-5 bg-slate-50 border border-slate-300 rounded-xl px-5 py-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-800">Made wrongly in production — closed as Replaced</p>
            <p className="text-xs text-slate-600">
              {order.replaced_by_order_id
                ? <>Its replacement order is <Link to={`/orders/${order.replaced_by_order_id}`} className="underline font-medium">{order.replaced_by_code}</Link>.</>
                : 'Inventory QC has passed it. Start its replacement order — pre-filled from this one, everything can be changed.'}
            </p>
          </div>
          {!order.replaced_by_order_id && ['owner', 'admin'].includes(user.role) && (
            <button className="btn-primary btn-sm whitespace-nowrap" onClick={async () => {
              try {
                const r = await api.get(`/orders/${order.id}/replacement-draft`);
                navigate('/orders', { state: { replacement: r.data } });
              } catch (e) { alert(e.response?.data?.error || 'Could not start the replacement order'); }
            }}>
              Start replacement order
            </button>
          )}
        </div>
      )}

      {['customer_query', 'product_return'].includes(order.status) && (
        <div className="mb-5 bg-amber-50 border border-amber-200 rounded-xl px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-amber-600 text-lg">❓</span>
            <div>
              <p className="text-sm font-semibold text-amber-800">
                {order.status === 'customer_query' ? 'Active Customer Query' : 'Product Return In Progress'}
              </p>
              <p className="text-xs text-amber-600">This order has an active customer query that needs attention</p>
            </div>
          </div>
          <a href={`/customer-queries?order_id=${order.id}`}
            className="btn-sm bg-amber-200 text-amber-900 hover:bg-amber-300 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors">
            View Queries
          </a>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* ═══════════════ LEFT COLUMN ═══════════════ */}
        <div className="lg:col-span-2 space-y-5">

          {/* ── Order Info ── */}
          <div className="card p-5">
            <h2 className="section-title mb-4">Order Details</h2>
            <dl className="grid grid-cols-2 gap-4">
              <div>
                <dt className="text-xs text-gray-500 uppercase tracking-wide">Customer Code</dt>
                <dd className="text-sm font-semibold mt-1">{order.customer_code}</dd>
              </div>
              {order.customer_name && (
                <div>
                  <dt className="text-xs text-gray-500 uppercase tracking-wide">Customer Name</dt>
                  <dd className="text-sm font-semibold mt-1">{order.customer_name}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-gray-500 uppercase tracking-wide">Order Date</dt>
                <dd className="text-sm mt-1">{fmtDate(order.order_date)}</dd>
              </div>
              {order.dispatch_date && (
                <div>
                  <dt className="text-xs text-gray-500 uppercase tracking-wide">Dispatch Date</dt>
                  <dd className="text-sm mt-1 font-semibold text-brand-700">{fmtDate(order.dispatch_date)}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-gray-500 uppercase tracking-wide">Status</dt>
                <dd className="mt-1"><StatusBadge status={order.status} /></dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500 uppercase tracking-wide">Order Type</dt>
                <dd className="mt-1">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${ORDER_TYPE_COLORS[order.order_type || 'local_he'] || 'bg-gray-100 text-gray-700'}`}>
                    {orderTypeLabel(order.order_type)}
                  </span>
                </dd>
              </div>
              {order.approved_by_name && (
                <div>
                  <dt className="text-xs text-gray-500 uppercase tracking-wide">Approved By</dt>
                  <dd className="text-sm mt-1">{order.approved_by_name} · {fmtDate(order.approved_at)}</dd>
                </div>
              )}
              {order.rejection_reason && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500 uppercase tracking-wide">Rejection Reason</dt>
                  <dd className="text-sm mt-1 text-red-600 bg-red-50 px-3 py-2 rounded-lg">{order.rejection_reason}</dd>
                </div>
              )}
              {order.notes && !editingOrder && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500 uppercase tracking-wide">Notes</dt>
                  <dd className="text-sm mt-1 text-gray-600">{order.notes}</dd>
                </div>
              )}
            </dl>

            {/* Editable fields when rejected */}
            {canResubmit && !editingOrder && (
              <div className="mt-4 pt-4 border-t border-red-100">
                <button className="btn-secondary btn-sm" onClick={startEditOrder}>
                  <Edit2 size={14} /> Edit Order Details
                </button>
              </div>
            )}
            {editingOrder && (
              <div className="mt-4 pt-4 border-t border-gray-200 space-y-3">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="label">Dispatch Date</label>
                    <input type="date" className="input" value={editFields.dispatch_date || ''}
                      onChange={e => setEditFields(p => ({ ...p, dispatch_date: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Order Type</label>
                    {/* An Inventory Order stays one, and no other order becomes one (owner, 10 Oct 2026). */}
                    {order.order_type === 'inventory_order' ? (
                      <div className="input bg-gray-100 text-gray-600" title="An Inventory Order's type cannot be changed">Inventory Order (IO) — cannot be changed</div>
                    ) : (
                      <select className="input" value={editFields.order_type || 'local_he'}
                        onChange={e => setEditFields(p => ({ ...p, order_type: e.target.value }))}>
                        <option value="local_he">Local HE</option>
                        <option value="export_he">Export HE</option>
                        <option value="io_export_he">IO Export HE</option>
                        <option value="io_local_he">IO Local HE</option>
                      </select>
                    )}
                  </div>
                </div>
                <div>
                  <label className="label">Notes</label>
                  <textarea className="input" rows={2} value={editFields.notes || ''}
                    onChange={e => setEditFields(p => ({ ...p, notes: e.target.value }))} />
                </div>
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" onClick={saveOrderEdits}>Save Changes</button>
                  <button className="btn-ghost btn-sm" onClick={() => setEditingOrder(false)}>Cancel</button>
                </div>
              </div>
            )}
          </div>

          {/* ── Items ── */}
          <div className="card p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="section-title">
                <Package size={18} className="text-blue-500" />
                Items
                {order.items?.length > 0 && (
                  <span className="ml-1 text-sm font-normal text-gray-400">({order.items.length})</span>
                )}
              </h2>
              {canManageItems && (
                <button className="btn-secondary btn-sm" onClick={() => { setEditingItem(null); setShowItemModal(true); }}>
                  <Plus size={14} /> Add Item
                </button>
              )}
            </div>

            {!order.items?.length ? (
              <p className="text-gray-400 text-sm">No items added yet.</p>
            ) : (
              <div className="divide-y divide-gray-100">
                {order.items.map((item, idx) => (
                  <div key={item.id} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1">
                        {/* Row 1: Number + Drawing + Qty */}
                        <div className="flex items-center gap-3 mb-2">
                          <span className="w-6 h-6 rounded-full bg-brand-100 text-brand-700 text-xs font-bold flex items-center justify-center flex-shrink-0">
                            {idx + 1}
                          </span>
                          <div className="flex flex-col min-w-0">
                            <span className="font-semibold text-gray-900 text-sm">{item.drawing_number}</span>
                            {item.drawing_number && (
                              <div className="flex gap-3 mt-0.5">
                                {[
                                  { lang: 'ગુ', text: transliterateGujarati(item.drawing_number) },
                                  { lang: 'हि', text: transliterateHindi(item.drawing_number) },
                                ].map(({ lang, text }) => (
                                  <span key={lang} className="flex items-center gap-1 text-xs text-gray-400">
                                    <span className="font-medium">{lang}:</span>
                                    <span className="font-mono">{text}</span>
                                    <button type="button" title="Copy"
                                      className="text-gray-300 hover:text-brand-500 transition-colors"
                                      onClick={() => navigator.clipboard.writeText(text)}>
                                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                                    </button>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          <span className="ml-auto text-sm font-semibold text-gray-700 bg-gray-100 px-2 py-0.5 rounded-full flex-shrink-0">
                            Qty: {item.quantity}
                          </span>
                        </div>
                        {/* Row 2: Specs */}
                        <div className="ml-9 grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-1">
                          <div className="text-xs">
                            <span className="text-gray-400">Tube: </span>
                            <span className="text-gray-700">{item.tube_material}
                              {item.tube_diameter && <span className="text-gray-400"> · {item.tube_diameter} mm</span>}
                            </span>
                          </div>
                          <div className="text-xs">
                            <span className="text-gray-400">Electrical: </span>
                            <span className="text-gray-700">{item.wattage} W / {item.voltage} V</span>
                          </div>
                          <div className="text-xs">
                            <span className="text-gray-400">Plating: </span>
                            <span className="text-gray-700">{item.plating_instructions}</span>
                          </div>
                          {item.remark && (
                            <div className="text-xs col-span-2 md:col-span-3">
                              <span className="text-gray-400">Remark: </span>
                              <span className="text-gray-600">{item.remark}</span>
                            </div>
                          )}
                          <FittingsText value={item.fittings} className="text-xs col-span-2 md:col-span-3" />
                        </div>
                        {/* Reference images */}
                        {item.images?.length > 0 && (
                          <div className="ml-9 mt-2 flex flex-wrap gap-1.5">
                            {item.images.map(img => (
                              <div key={img.id} className="relative group">
                                <a href={`/uploads/item-images/${img.file_name}`} target="_blank" rel="noopener noreferrer">
                                  <img
                                    src={`/uploads/item-images/${img.file_name}`}
                                    alt={img.original_name}
                                    className="w-14 h-14 object-cover rounded-lg border border-gray-200 hover:border-brand-400 transition-colors"
                                    title={img.original_name}
                                  />
                                </a>
                                {canManageItems && (
                                  <button
                                    className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity"
                                    onClick={() => handleDeleteItemImage(item.id, img.id)}
                                    title="Delete image"
                                  >
                                    <X size={10} />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {/* Inventory selected by design at drawing stage */}
                        <div className="ml-9 mt-2">
                          <div className="flex items-center gap-1.5 mb-1">
                            <Package size={11} className="text-gray-400" />
                            <span className="text-xs text-gray-400">Inventory</span>
                            {canEditInventory && (!noInventoryItem(item) || item.inventory_items?.length > 0) && (
                              <button className="text-xs text-brand-600 hover:underline ml-1"
                                onClick={() => setInvEditItem(item)}>
                                {item.inventory_items?.length ? 'Edit' : 'Add'}
                              </button>
                            )}
                            {/* The slip moved to the job card. The store issues
                                against a card's batch, not against the whole
                                item — see printJobCardSlip. */}
                          </div>
                          {item.bom_review === 'needed' && (
                            <div className="mb-2 bg-amber-50 border border-amber-200 rounded-lg p-2">
                              <div className="flex items-center gap-1.5 text-amber-800 text-xs font-semibold mb-0.5">
                                <AlertTriangle size={12} /> Design must check this inventory
                              </div>
                              <p className="text-xs text-amber-700">{item.bom_review_reason}</p>
                              {canEditInventory && (
                                <div className="flex gap-2 mt-1.5">
                                  <button className="text-xs font-medium bg-white border border-amber-300 rounded px-2 py-1 hover:bg-amber-100"
                                    onClick={() => setInvEditItem(item)}>Edit the quantities</button>
                                  <button className="text-xs font-medium bg-white border border-amber-300 rounded px-2 py-1 hover:bg-amber-100"
                                    onClick={() => confirmBom(item)}>It's correct — confirm</button>
                                </div>
                              )}
                            </div>
                          )}
                          {item.bom_review === 'confirmed' && (
                            <div className="mb-1 text-xs text-green-700 flex items-center gap-1">
                              <CheckCircle2 size={11} /> Inventory confirmed by design
                            </div>
                          )}
                          {item.inventory_items?.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {item.inventory_items.map(inv => {
                                const per = Number(item.quantity) > 0 ? Number(inv.qty) / Number(item.quantity) : null;
                                const odd = per != null && Number(inv.qty) > 0 && Math.abs(per - Math.round(per)) > 1e-9;
                                return (
                                  <span key={inv.id}
                                    className={`inline-flex items-center gap-1 text-xs rounded-full px-2 py-0.5 ${
                                      odd ? 'bg-amber-100 text-amber-900 border border-amber-300' : 'bg-gray-100 text-gray-700'}`}
                                    title={per != null ? `${per} per piece` : ''}>
                                    <span className="font-mono font-medium">{inv.item_code}</span>
                                    <span className={odd ? 'text-amber-700' : 'text-gray-400'}>× {inv.qty} {inv.unit}</span>
                                    {Number(inv.rework_qty) > 0 && <span className="text-sky-700">({inv.rework_qty} from rework)</span>}
                                    {per != null && <span className={odd ? 'text-amber-600' : 'text-gray-400'}>({+per.toFixed(3)}/pc)</span>}
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="text-xs text-gray-400 italic">{noInventoryItem(item)
                              ? 'None — 6 mm heaters take no inventory.'
                              : order.replacement_query_id
                              ? 'None — optional on a replacement for a customer query (it can use the material sent back).'
                              : 'None selected yet — added with the drawing.'}</span>
                          )}
                          {/* Terminal pins (owner, 8 Oct 2026): not on the list — picked from
                              each job card, taken at Spot, changed only at Inventory QC. */}
                          {order.pins_from_card && order.order_type !== 'finished_goods' && (
                            <div className="mt-1.5 text-xs text-gray-600 flex flex-wrap items-center gap-1.5">
                              <span className="text-gray-500">Terminal pins:</span>
                              {(item.terminal_pins || []).length ? (item.terminal_pins.map(p => (
                                <span key={p.item_code} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 bg-sky-50 text-sky-900 border border-sky-200"
                                  title={`From ${p.cards} job card${p.cards === 1 ? '' : 's'} — not editable here; corrected at Inventory QC`}>
                                  <span className="font-mono font-medium">{p.item_code}</span>
                                  <span className="text-sky-700">× {+Number(p.qty).toFixed(2)} {(p.unit || '').trim()}</span>
                                </span>
                              ))) : (
                                <span className="italic text-gray-400">picked from the job card when it is made</span>
                              )}
                              <span className="text-[10px] text-gray-400">· from the job card, taken at Spot, changed only at Inventory QC</span>
                            </div>
                          )}
                        </div>
                      </div>
                      {canManageItems && (
                        <div className="flex gap-1 flex-shrink-0">
                          <button className="btn-ghost btn-sm p-1.5" title="Edit"
                            onClick={() => { setEditingItem(item); setShowItemModal(true); }}>
                            <Edit2 size={14} />
                          </button>
                          <button className="btn-ghost btn-sm p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50" title="Delete"
                            onClick={() => handleDeleteItem(item.id)}>
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── Reference Drawings (per item) ── */}
          <div className="card p-5">
            <div className="mb-4 flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="section-title">
                  <PenLine size={18} className="text-orange-500" />
                  Reference Drawings
                  {order.drawing_bypassed && (
                    <span className="text-[10px] font-bold bg-amber-100 text-amber-700 rounded-full px-2 py-0.5 ml-1">DRAWING BYPASSED</span>
                  )}
                </h2>
                <p className="text-xs text-gray-400 mt-0.5">
                  One drawing per item · owner approves/rejects each individually · approved items can have job cards uploaded
                </p>
              </div>
              {/* Owner-only, any status except rejected — bypassing before order
                  approval is fine, it simply takes effect once approval unlocks
                  job cards. */}
              {user.role === 'owner' && order.status !== 'rejected' && (
                order.drawing_bypassed ? (
                  <button className="btn-secondary btn-sm text-xs"
                    onClick={async () => {
                      if (!window.confirm('Require drawings again for this order? Job cards will need approved drawings from now on.')) return;
                      try { await api.put(`/orders/${id}/drawing-bypass`, { bypassed: false }); load(); }
                      catch (err) { alert(err.response?.data?.error || 'Failed'); }
                    }}>
                    Require Drawing Again
                  </button>
                ) : (
                  <button className="btn-secondary btn-sm text-xs text-amber-700 border-amber-300 hover:bg-amber-50"
                    onClick={async () => {
                      if (!window.confirm(`Bypass drawing approval for ${order.order_code}? Job cards can then be created for all items without drawings. You can undo this anytime.`)) return;
                      try { await api.put(`/orders/${id}/drawing-bypass`, { bypassed: true }); load(); }
                      catch (err) { alert(err.response?.data?.error || 'Failed'); }
                    }}>
                    Bypass Drawing
                  </button>
                )
              )}
            </div>
            {order.drawing_bypassed && (
              <div className="mb-4 text-sm rounded-xl px-4 py-3 bg-amber-50 border border-amber-200 text-amber-700">
                ⚡ Drawing approval bypassed by owner — job cards can be created for all items without drawings.
              </div>
            )}

            {/* Gate: drawings only relevant after order is approved */}
            {!orderApproved && (
              <div className="mb-4 text-sm rounded-xl px-4 py-3 bg-gray-50 border border-gray-200 text-gray-500">
                🔒 Order must be approved first. Once approved, the Design team will be required to upload reference drawings for each item.
              </div>
            )}
            {orderApproved && allItemsApproved && (
              <div className="mb-4 flex items-center gap-2 text-sm rounded-xl px-4 py-3 bg-green-50 border border-green-200 text-green-700">
                <CheckCircle size={15} /> All item drawings approved. Job cards can be created for all items.
              </div>
            )}
            {orderApproved && !hasDrawings && (
              <div className="mb-4 text-sm rounded-xl px-4 py-3 bg-amber-50 border border-amber-200 text-amber-700">
                {canUploadDrawing
                  ? '⚠️ Upload reference drawings for each item below. Owner must approve each before job cards can be created.'
                  : '⚠️ Waiting for Design team to upload reference drawings for each item.'}
              </div>
            )}

            {/* Per-item drawing rows */}
            <div className="space-y-3">
              {(order.items || []).map((item, idx) => {
                const itemDrawings = (order.order_drawings || []).filter(d => d.item_id === item.id);
                const hasItemDrawing = itemDrawings.length > 0;
                const itemStatus = itemDrawingStatus[item.id]; // 'approved'|'pending_review'|'rejected'|null
                const itemApproved = itemStatus === 'approved';
                const itemPending = itemStatus === 'pending_review';
                const itemRejected = itemStatus === 'rejected';

                const borderColor = itemApproved ? 'border-green-300 bg-green-50'
                  : itemPending  ? 'border-blue-200 bg-blue-50'
                  : itemRejected ? 'border-red-200 bg-red-50'
                  : 'border-gray-200 bg-gray-50';

                return (
                  <div key={item.id} className={`rounded-xl border ${borderColor}`}>
                    {/* Item header row */}
                    <div className="flex items-center justify-between px-4 py-2.5 gap-2">
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0 ${
                          itemApproved ? 'bg-green-100 text-green-700'
                          : itemPending ? 'bg-blue-100 text-blue-700'
                          : itemRejected ? 'bg-red-100 text-red-700'
                          : 'bg-gray-200 text-gray-500'
                        }`}>Item {idx + 1}</span>
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-gray-800 font-mono">
                            {item.drawing_number || <span className="text-gray-400 font-sans font-normal italic">No drawing no.</span>}
                          </span>
                          {item.product_code && <span className="ml-2 text-xs text-gray-400">{item.product_code}</span>}
                          <div className="text-xs text-gray-400 mt-0.5">
                            {[item.tube_material, item.wattage ? `${item.wattage}W` : null, item.voltage ? `${item.voltage}V` : null].filter(Boolean).join(' · ')}
                            {' · '}{item.quantity} Nos
                          </div>
                        </div>
                      </div>
                      {/* Status badge + actions */}
                      <div className="flex items-center gap-2 flex-shrink-0 flex-wrap justify-end">
                        {itemApproved && <span className="text-xs text-green-700 font-semibold flex items-center gap-1"><CheckCircle size={12} /> Approved</span>}
                        {itemPending  && <span className="text-xs text-blue-700 font-semibold flex items-center gap-1"><Clock size={12} /> Awaiting Review</span>}
                        {itemRejected && <span className="text-xs text-red-700 font-semibold flex items-center gap-1"><AlertTriangle size={12} /> Rejected</span>}
                        {!hasItemDrawing && <span className="text-xs text-amber-600 font-medium">Missing</span>}
                        {/* Owner approve/reject per drawing. Reject stays
                            available on an already-APPROVED drawing so an
                            approval can be revoked when a fault turns up later
                            — the server handles that case and credits the
                            item's inventory back. Approve only shows while the
                            drawing is still pending. */}
                        {user.role === 'owner' && (itemPending || itemApproved) && itemDrawings.length > 0 && itemDrawings.map(d => (
                          <div key={d.id} className="flex gap-1">
                            <button className="btn-danger btn-sm py-0.5 px-2 text-xs"
                              onClick={async () => {
                                if (itemApproved && !window.confirm('This drawing is already approved. Rejecting it sends the drawing back to Design and returns this item’s material to stock. Continue?')) return;
                                const reason = window.prompt('Rejection reason:');
                                if (!reason?.trim()) return;
                                await api.put(`/orders/${id}/drawings/${d.id}/reject`, { reason });
                                load();
                              }}>
                              <XCircle size={11} /> Reject
                            </button>
                            {itemPending && (
                              <button className="btn-primary btn-sm py-0.5 px-2 text-xs"
                                onClick={async () => { await api.put(`/orders/${id}/drawings/${d.id}/approve`); load(); }}>
                                <CheckCircle size={11} /> Approve
                              </button>
                            )}
                          </div>
                        ))}
                        {canUploadDrawing && (!itemApproved) && (
                          <button className="btn-secondary btn-sm py-1 px-2 text-xs"
                            onClick={() => { setDrawingUploadItemId(item.id); setDrawingUploadItem(item); setShowDrawingModal(true); }}>
                            <Upload size={11} /> Upload
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Rejection reason */}
                    {itemRejected && itemDrawings.some(d => d.rejection_reason) && (
                      <div className="px-4 pb-2 text-xs text-red-600">
                        Reason: {itemDrawings.find(d => d.rejection_reason)?.rejection_reason}
                        {canUploadDrawing && <span className="ml-2 text-red-400">— delete and re-upload a corrected drawing.</span>}
                      </div>
                    )}

                    {/* Uploaded drawings for this item */}
                    {itemDrawings.length > 0 && (
                      <div className={`border-t divide-y ${itemApproved ? 'border-green-200 divide-green-100' : itemRejected ? 'border-red-200 divide-red-100' : 'border-blue-200 divide-blue-100'}`}>
                        {itemDrawings.map(d => (
                          <div key={d.id} className="flex items-center gap-3 px-4 py-2">
                            {isImage(d.file_name)
                              ? <img src={`/uploads/order-drawings/${d.file_name}`} alt="" className="w-9 h-9 object-cover rounded-lg flex-shrink-0" />
                              : <div className="w-9 h-9 bg-red-50 rounded-lg flex items-center justify-center flex-shrink-0"><FileText size={16} className="text-red-400" /></div>
                            }
                            <div className="flex-1 min-w-0">
                              {d.file_name ? (
                                <a href={`/uploads/order-drawings/${d.file_name}`} target="_blank" rel="noopener noreferrer"
                                  className="text-xs font-medium text-brand-600 hover:underline block truncate">
                                  {d.original_name || d.file_name}
                                </a>
                              ) : (
                                <span className="text-xs font-medium text-gray-500 block truncate">No drawing file — inventory only</span>
                              )}
                              <div className="text-xs text-gray-400">{d.uploaded_by_name} · {fmtDate(d.created_at)}</div>
                              {/* A reused sheet the app drew for another order (Drawings to make) */}
                              {/^App sheet from /.test(d.notes || '') && (
                                <div className="text-xs text-amber-700 mt-0.5">{d.notes}</div>
                              )}
                            </div>
                            {/* Design/admin may delete only pre-approval; the OWNER can
                                also delete an approved drawing so a fresh one can be
                                uploaded and go through approval again. */}
                            {((canUploadDrawing && !itemApproved) || user.role === 'owner') && (
                              <button className="p-1 text-red-400 hover:text-red-600 hover:bg-red-50 rounded flex-shrink-0"
                                onClick={() => handleDeleteDrawing(d.id)} title="Delete drawing">
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ── Job Cards ── (production orders only) */}
          {!isFG && <div className="card p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="section-title">Job Cards
                  {order.job_cards?.length > 0 && (
                    <span className="ml-1 text-sm font-normal text-gray-400">({order.job_cards.length})</span>
                  )}
                </h2>
                <p className="text-xs text-gray-400 mt-0.5">One job card per item — available once the item's drawing is approved</p>
              </div>
            </div>

            {/* Gate messages */}
            {order.status === 'pending_approval' && (
              <p className="text-gray-400 text-sm">Order must be approved first.</p>
            )}
            {order.status === 'rejected' && (
              <p className="text-gray-400 text-sm">Order was rejected.</p>
            )}

            {/* Per-item job card upload gates */}
            {canUploadJobCardBase && !['pending_approval','rejected'].includes(order.status) && (
              <div className="space-y-2 mb-3">
                {(order.items || []).map((item, idx) => {
                  // Use itemDrawingStatus map first; fall back to scanning order_drawings directly
                  const itemDrawings = (order.order_drawings || []).filter(d => d.item_id === item.id);
                  const drawingStatus = itemDrawingStatus[item.id]
                    ?? (itemDrawings.some(d => d.drawing_status === 'approved') ? 'approved'
                      : itemDrawings.some(d => d.drawing_status === 'pending_review') ? 'pending_review'
                      : itemDrawings.some(d => d.drawing_status === 'rejected') ? 'rejected'
                      : itemDrawings.length > 0 ? 'pending_review' : null);
                  // A job card belongs to THIS item only if it links to its id.
                  // (Two items can share a drawing number — never match on that,
                  // except as a fallback for legacy cards with no linked item id.)
                  // Cards cover an item by QUANTITY. A 2-piece item with one card
                  // for 1 piece still needs a card — and if that card is deleted, the
                  // item is open again. Keying this on "any card exists" hid the
                  // button on exactly the items that still had pieces to make.
                  const itemCards = (order.job_cards || []).filter(jc =>
                    jc.order_item_id === item.id
                    || (jc.order_item_id == null && item.drawing_number && jc.drawing_no === item.drawing_number)
                  );
                  const coveredQty = itemCards.reduce((n, jc) => n + (Number(jc.qty) || 0), 0);
                  const hasJC = itemCards.length > 0 && coveredQty >= (Number(item.quantity) || 0);
                  const partlyCovered = itemCards.length > 0 && !hasJC;
                  const rowColor = hasJC
                    ? 'border-gray-200 bg-gray-50'
                    : drawingStatus === 'approved'
                    ? 'border-green-200 bg-green-50'
                    : drawingStatus === 'pending_review'
                    ? 'border-blue-200 bg-blue-50'
                    : drawingStatus === 'rejected'
                    ? 'border-red-200 bg-red-50'
                    : 'border-gray-200 bg-gray-50';
                  return (
                    <div key={item.id} className={`flex items-center justify-between px-3 py-2 rounded-lg border text-sm ${rowColor}`}>
                      <div>
                        <span className={`font-medium ${hasJC ? 'text-gray-500' : 'text-gray-800'}`}>{item.drawing_number || `Item ${idx + 1}`}</span>
                        {item.product_code && <span className="ml-2 text-xs text-gray-400">{item.product_code}</span>}
                      </div>
                      {hasJC ? (
                        <span className="text-xs text-gray-500 font-medium flex items-center gap-1">
                          <CheckCircle2 size={11} className="text-green-500" /> Job Card Uploaded
                        </span>
                      ) : drawingStatus === 'approved' || order.drawing_bypassed ? (
                        <span className="flex items-center gap-2">
                          {partlyCovered && (
                            <span className="text-xs text-amber-700 font-medium">{coveredQty} of {item.quantity} pcs on cards</span>
                          )}
                          <button className="btn-primary btn-sm py-1 px-2 text-xs"
                            onClick={() => { setJobCardItemId(item.id); setShowJobCardModal(true); }}>
                            <Upload size={12} /> {partlyCovered ? `Job Card for remaining ${(Number(item.quantity) || 0) - coveredQty}` : 'Upload Job Card'}
                          </button>
                        </span>
                      ) : drawingStatus === 'pending_review' ? (
                        <span className="text-xs text-blue-600 font-medium flex items-center gap-1">
                          <Clock size={11} /> Drawing awaiting approval
                        </span>
                      ) : drawingStatus === 'rejected' ? (
                        <span className="text-xs text-red-600 font-medium flex items-center gap-1">
                          {partlyCovered && <span className="text-amber-700">{coveredQty} of {item.quantity} pcs on cards ·</span>}
                          <XCircle size={11} /> Drawing rejected — needs revision before the remaining {partlyCovered ? (Number(item.quantity) || 0) - coveredQty : ''} can be carded
                        </span>
                      ) : (
                        <span className="text-xs text-amber-600 font-medium flex items-center gap-1">
                          <AlertTriangle size={11} /> No drawing uploaded
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Job card list */}
            {hasDrawings && order.job_cards?.length === 0 && (
              <p className="text-gray-400 text-sm">No job cards uploaded yet.</p>
            )}
            {order.job_cards?.length > 0 && (
              <div className="space-y-2">
                {order.job_cards.map(jc => {
                  const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(jc.file_name || '');
                  return (
                    <div key={jc.id} className="p-3 rounded-xl border bg-gray-50 border-gray-200 space-y-2">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0">
                        <FileText size={20} className="text-gray-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-gray-600">{jc.job_card_no}</span>
                          <StatusBadge jc={jc} />
                        </div>
                        <div className="text-xs text-gray-500 mt-0.5">
                          {jc.qty && `Qty: ${jc.qty} · `}Dispatch: {fmtDate(jc.dispatch_date)}
                        </div>
                        {jc.notes && <div className="text-xs text-gray-400 mt-0.5 italic">{jc.notes}</div>}
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <Link to={`/job-cards/${jc.id}`}
                          className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1">
                          <ClipboardList size={12} /> Checklist
                        </Link>
                        {jc.file_name && (
                          <a href={`/api/job-cards/${jc.id}/view`} target="_blank" rel="noopener noreferrer"
                            className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1">
                            <ExternalLink size={12} /> View
                          </a>
                        )}
                        {['production', 'design', 'admin', 'owner'].includes(user.role) && (
                          <button type="button"
                            className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1"
                            title="Print this card and its material slip — the slip carries this card's share of the BOM"
                            onClick={() => printJobCardSlip(jc)}>
                            <Printer size={12} /> Print
                          </button>
                        )}
                        {canUploadJobCardBase && (
                          <button className="btn-ghost btn-sm p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50"
                            onClick={() => handleDeleteJobCard(jc.id)} title="Delete">
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                    {/* This card's terminal pins (owner, 6 Oct 2026): one line, open
                        to change them (design / admin / owner, until the last stage)
                        or to press OK on a held slip. */}
                    {TERMINAL_ROLES.includes(user.role) && <TerminalPinsBox jobCardId={jc.id} compact />}
                    </div>
                  );
                })}
              </div>
            )}
          </div>}

          {/* ── Inventory Job Cards ── (Finished Goods orders only) */}
          {isFG && <div className="card p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="section-title">Inventory Job Cards
                  {order.job_cards?.length > 0 && (
                    <span className="ml-1 text-sm font-normal text-gray-400">({order.job_cards.length})</span>
                  )}
                </h2>
                <p className="text-xs text-gray-400 mt-0.5">One per item, or several when the store has only part of it (a card for what is there now, another for the rest later) — material is drawn from the Finished Goods store, then runs the short 4-stage checklist before QC &amp; dispatch</p>
              </div>
            </div>

            {order.status === 'pending_approval' && (
              <p className="text-gray-400 text-sm">Order must be approved first.</p>
            )}
            {order.status === 'rejected' && (
              <p className="text-gray-400 text-sm">Order was rejected.</p>
            )}

            {canUploadJobCardBase && !['pending_approval','rejected'].includes(order.status) && (
              <div className="space-y-2 mb-3">
                {(order.items || []).map((item, idx) => {
                  const itemDrawings = (order.order_drawings || []).filter(d => d.item_id === item.id);
                  const drawingStatus = itemDrawingStatus[item.id]
                    ?? (itemDrawings.some(d => d.drawing_status === 'approved') ? 'approved'
                      : itemDrawings.length > 0 ? 'pending_review' : null);
                  const fgCards = (order.job_cards || []).filter(jc => jc.order_item_id === item.id);
                  const fgCovered = fgCards.reduce((n, jc) => n + (Number(jc.qty) || 0), 0);
                  const hasJC = fgCards.length > 0 && fgCovered >= (Number(item.quantity) || 0);
                  return (
                    <div key={item.id} className={`flex items-center justify-between px-3 py-2 rounded-lg border text-sm ${
                      hasJC ? 'border-gray-200 bg-gray-50' : drawingStatus === 'approved' || order.drawing_bypassed ? 'border-green-200 bg-green-50' : 'border-gray-200 bg-gray-50'
                    }`}>
                      <div>
                        <span className={`font-medium ${hasJC ? 'text-gray-500' : 'text-gray-800'}`}>{item.drawing_number || `Item ${idx + 1}`}</span>
                        <span className="ml-2 text-xs text-gray-400">Qty: {item.quantity}
                          {fgCovered > 0 && !hasJC && <> · {fgCovered} carded · <b className="text-gray-600">{(Number(item.quantity) || 0) - fgCovered} left</b></>}
                        </span>
                      </div>
                      {hasJC ? (
                        <span className="text-xs text-gray-500 font-medium flex items-center gap-1">
                          <CheckCircle2 size={11} className="text-green-500" /> Job Card Created
                        </span>
                      ) : drawingStatus === 'approved' || order.drawing_bypassed ? (
                        // The owner's drawing bypass lets the card be made without a drawing, as on a production order.
                        <button className="btn-primary btn-sm py-1 px-2 text-xs"
                          onClick={() => setFgJobCardItem({ ...item, remaining: (Number(item.quantity) || 0) - fgCovered })}>
                          <Plus size={12} /> {fgCovered > 0 ? `Create Job Card for the ${(Number(item.quantity) || 0) - fgCovered} left` : 'Create Inventory Job Card'}
                        </button>
                      ) : (
                        <span className="text-xs text-blue-600 font-medium flex items-center gap-1">
                          <Clock size={11} /> Drawing awaiting approval
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {order.job_cards?.length > 0 && (
              <div className="space-y-2">
                {order.job_cards.map(jc => (
                  <div key={jc.id} className="flex items-center gap-3 p-3 rounded-xl border bg-gray-50 border-gray-200">
                    <div className="w-10 h-10 rounded-lg bg-emerald-50 flex items-center justify-center flex-shrink-0">
                      <Package size={20} className="text-emerald-500" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-gray-600">{jc.job_card_no}</span>
                        <StatusBadge jc={jc} />
                      </div>
                      <div className="text-xs text-gray-500 mt-0.5">
                        {jc.qty && `Qty: ${jc.qty} · `}Dispatch: {fmtDate(jc.dispatch_date)} · From Finished Goods stock
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <Link to={`/job-cards/${jc.id}`}
                        className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1">
                        <ClipboardList size={12} /> Checklist
                      </Link>
                      {jc.file_name && (
                        <a href={`/api/job-cards/${jc.id}/view`} target="_blank" rel="noopener noreferrer"
                          className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1">
                          <ExternalLink size={12} /> View
                        </a>
                      )}
                      {/* The card prints with its material slip, as a production
                          card does (owner, 2 Nov 2026) — see printJobCardSlip. */}
                      {['production', 'design', 'admin', 'owner'].includes(user.role) && (
                        <button type="button"
                          className="btn-secondary btn-sm py-1 px-2 text-xs flex items-center gap-1"
                          title="Print this card and its material slip — the slip carries this card's share of the inventory list"
                          onClick={() => printJobCardSlip(jc)}>
                          <Printer size={12} /> Print
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>}

          {/* ── Quotations ── (hidden from design/qc/production) */}
          {!restrictedRole && <div className="card p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="section-title">Quotations</h2>
              {canUploadQuotation && (
                <button className="btn-secondary btn-sm" onClick={() => setShowQuotationModal(true)}>
                  <Upload size={14} /> Upload
                </button>
              )}
            </div>
            {!order.quotations?.length ? (
              <p className="text-gray-400 text-sm">No quotations uploaded.</p>
            ) : order.quotations.map(q => (
              <QuotationRow key={q.id} q={q} orderId={id} isOwner={user?.role === 'owner'} onSaved={load} />
            ))}
          </div>}
        </div>

        {/* ═══════════════ RIGHT SIDEBAR ═══════════════ */}
        <div className="card overflow-hidden h-fit sticky top-6">
          {/* Tab bar */}
          <div className="flex border-b border-gray-100">
            <button
              className={`flex-1 py-3 text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                sidebarTab === 'chat'
                  ? 'text-brand-600 border-b-2 border-brand-500 bg-brand-50/40'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
              onClick={() => setSidebarTab('chat')}
            >
              <MessageSquare size={15} /> Chat
            </button>
            <button
              className={`flex-1 py-3 text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                sidebarTab === 'timeline'
                  ? 'text-brand-600 border-b-2 border-brand-500 bg-brand-50/40'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
              onClick={() => setSidebarTab('timeline')}
            >
              <Clock size={15} /> Timeline
            </button>
          </div>

          {sidebarTab === 'chat'
            ? <ChatPanel orderId={id} currentUser={user} />
            : <TimelinePanel activity={order.activity} />
          }
        </div>
      </div>

      {/* ── Modals ── */}
      {showApproveModal && (
        <ConfirmModal
          title="Approve Order"
          message={`Approve order ${order.order_code}? Reference drawing is uploaded and ready. Job cards can be created after approval.`}
          confirmLabel="Approve"
          onClose={() => setShowApproveModal(false)}
          onConfirm={async () => { await api.put(`/orders/${id}/approve`); setShowApproveModal(false); load(); }}
        />
      )}
      {showRejectModal && (
        <RejectModal
          onClose={() => setShowRejectModal(false)}
          onConfirm={async (reason) => { await api.put(`/orders/${id}/reject`, { reason }); setShowRejectModal(false); load(); }}
        />
      )}
      {showQuotationModal && (
        <QuotationModal orderId={id}
          hasPriceRequest={order.has_price_request && !order.quotations?.length}
          onClose={() => setShowQuotationModal(false)}
          onSave={() => { setShowQuotationModal(false); load(); }}
        />
      )}
      {invEditItem && (
        <InventoryEditModal orderId={id}
          item={invEditItem}
          fgOrder={isFG}
          inventoryOptional={!!order.replacement_query_id || noInventoryItem(invEditItem)}
          onClose={() => setInvEditItem(null)}
          onDone={() => { setInvEditItem(null); load(); }}
        />
      )}
      {showDrawingModal && (
        <DrawingUploadModal orderId={id}
          item={drawingUploadItem}
          fileOptional={isFG}
          inventoryOptional={!!order.replacement_query_id}
          onClose={() => { setShowDrawingModal(false); setDrawingUploadItemId(null); setDrawingUploadItem(null); }}
          onDone={() => { setShowDrawingModal(false); setDrawingUploadItemId(null); setDrawingUploadItem(null); load(); }}
        />
      )}
      {fgJobCardItem && (
        <FgJobCardModal
          order={order}
          item={fgJobCardItem}
          onClose={() => setFgJobCardItem(null)}
          onSaved={() => { setFgJobCardItem(null); load(); }}
        />
      )}
      {showJobCardModal && (
        <UploadJobCardModal orderId={id}
          drawingBypassed={!!order.drawing_bypassed}
          defaultDispatchDate={order.dispatch_date || ''}
          defaultItemId={jobCardItemId}
          items={order.items || []}
          jobCards={order.job_cards || []}
          itemDrawingStatus={itemDrawingStatus}
          onClose={() => { setShowJobCardModal(false); setJobCardItemId(null); }}
          onSave={() => { setShowJobCardModal(false); setJobCardItemId(null); load(); }}
        />
      )}
      {showItemModal && (
        <ItemModal
          item={editingItem}
          orderId={id}
          orderType={order?.order_type}
          customerId={order?.customer_id}
          onClose={() => { setShowItemModal(false); setEditingItem(null); }}
          onSave={() => { setShowItemModal(false); setEditingItem(null); load(); }}
        />
      )}
    </div>
  );
}

// ── Render message with highlighted @mentions ─────────────────────────────────
function MessageText({ text, isMe }) {
  const parts = text.split(/(@[\w][\w\s/]*[\w])/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('@') ? (
          <span
            key={i}
            className={`font-semibold rounded px-0.5 ${isMe ? 'bg-white/20 text-white' : 'bg-brand-100 text-brand-700'}`}
          >
            {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

// ── Quotation Row (editable notes for owner) ─────────────────────────────────
function QuotationRow({ q, orderId, isOwner, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(q.notes || '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/orders/${orderId}/quotation/${q.id}`, { notes });
      setEditing(false);
      onSaved();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to update');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-lg mb-2">
      <FileText size={18} className={`flex-shrink-0 mt-0.5 ${q.file_name ? 'text-red-500' : 'text-purple-500'}`} />
      <div className="flex-1 min-w-0">
        {q.file_name ? (
          <a href={`/uploads/quotations/${q.file_name}`} target="_blank" rel="noopener noreferrer"
            className="text-sm font-medium text-brand-600 hover:underline truncate block">{q.file_name}</a>
        ) : (
          <span className="text-sm font-medium text-gray-800">Price Note</span>
        )}
        {editing ? (
          <div className="mt-1 flex gap-1.5">
            <textarea className="input text-sm flex-1" rows={2} value={notes}
              onChange={e => setNotes(e.target.value)} autoFocus />
            <div className="flex flex-col gap-1">
              <button className="btn-primary text-xs px-2 py-1" onClick={save} disabled={saving}>
                {saving ? '…' : 'Save'}
              </button>
              <button className="btn-secondary text-xs px-2 py-1" onClick={() => { setEditing(false); setNotes(q.notes || ''); }}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-1.5 mt-0.5">
            {q.notes ? (
              <div className="text-sm text-gray-700">{q.notes}</div>
            ) : (
              <div className="text-sm text-gray-400 italic">No notes</div>
            )}
            {isOwner && (
              <button onClick={() => setEditing(true)} className="text-gray-400 hover:text-brand-600 flex-shrink-0 mt-0.5" title="Edit note">
                <Edit2 size={12} />
              </button>
            )}
          </div>
        )}
        <div className="text-xs text-gray-400 mt-1">{q.uploaded_by_name} · {fmtDate(q.created_at)}</div>
      </div>
    </div>
  );
}

// ── Chat Panel ───────────────────────────────────────────────────────────────
function ChatPanel({ orderId, currentUser }) {
  const [messages, setMessages] = useState([]);
  const [newMsg, setNewMsg] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState([]);
  const [mentionQuery, setMentionQuery] = useState(null);
  const [mentionPos, setMentionPos] = useState(0);
  const [mentionedIds, setMentionedIds] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);

  const loadMessages = async () => {
    const r = await api.get(`/orders/${orderId}/messages`);
    setMessages(r.data);
    setLoading(false);
  };

  useEffect(() => { loadMessages(); }, [orderId]);
  useEffect(() => {
    api.get('/auth/users').then(r => setUsers(r.data)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!loading) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  // Detect @mention as user types
  const handleChange = (e) => {
    const val = e.target.value;
    setNewMsg(val);
    const caret = e.target.selectionStart;
    const textToCaret = val.slice(0, caret);
    const atIdx = textToCaret.lastIndexOf('@');
    if (atIdx !== -1 && (atIdx === 0 || /\s/.test(textToCaret[atIdx - 1]))) {
      const query = textToCaret.slice(atIdx + 1).toLowerCase();
      const hasMatches = query.length === 0 || users.some(u =>
        u.name.toLowerCase().includes(query) || (u.role || '').toLowerCase().includes(query)
      );
      if (hasMatches) {
        setMentionQuery(query);
        setMentionPos(atIdx);
        return;
      }
    }
    setMentionQuery(null);
  };

  const filteredUsers = mentionQuery !== null
    ? users.filter(u =>
        u.name.toLowerCase().includes(mentionQuery) ||
        (u.role || '').toLowerCase().includes(mentionQuery)
      ).slice(0, 6)
    : [];

  const insertMention = (user) => {
    const before = newMsg.slice(0, mentionPos);
    const after = newMsg.slice(mentionPos + 1 + (mentionQuery?.length || 0));
    const inserted = `@${user.name} `;
    const next = before + inserted + after;
    setNewMsg(next);
    setMentionQuery(null);
    // Track this user's ID so server doesn't need to parse the name
    setMentionedIds(prev => prev.includes(user.id) ? prev : [...prev, user.id]);
    setTimeout(() => {
      textareaRef.current?.focus();
      const pos = before.length + inserted.length;
      textareaRef.current?.setSelectionRange(pos, pos);
    }, 0);
  };

  const sendMessage = async () => {
    if ((!newMsg.trim() && !attachments.length) || sending) return;
    setSending(true);
    try {
      const fd = new FormData();
      fd.append('message', newMsg);
      fd.append('mentionIds', JSON.stringify(mentionedIds));
      attachments.forEach(f => fd.append('attachments', f));
      const client = attachments.length > 0 ? uploadApi : api;
      await client.post(`/orders/${orderId}/messages`, fd);
      setNewMsg('');
      setMentionQuery(null);
      setMentionedIds([]);
      setAttachments([]);
      await loadMessages();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleKey = (e) => {
    if (mentionQuery !== null && filteredUsers.length > 0 && e.key === 'Escape') {
      setMentionQuery(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && mentionQuery === null) {
      e.preventDefault();
      sendMessage();
    }
  };

  // Let users paste (Cmd/Ctrl+V) or drag-drop screenshots/files straight into the
  // composer. Pasted images arrive without a filename, so give them one — else
  // the server has no extension to key on and the image silently drops.
  const addFiles = (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean).map((f, i) => {
      if (f.name && f.name.trim()) return f;
      const ext = ((f.type && f.type.split('/')[1]) || 'png').replace('jpeg', 'jpg');
      return new File([f], `screenshot-${Date.now()}-${i}.${ext}`, { type: f.type || 'image/png' });
    });
    if (files.length) setAttachments(prev => [...prev, ...files]);
    return files.length > 0;
  };
  const handlePaste = (e) => {
    const imgs = Array.from(e.clipboardData?.items || [])
      .filter(it => it.kind === 'file')
      .map(it => it.getAsFile())
      .filter(f => f && f.type.startsWith('image/'));
    if (imgs.length && addFiles(imgs)) e.preventDefault();
  };
  const handleDrop = (e) => {
    if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
  };

  return (
    <div className="flex flex-col" style={{ height: '480px' }}>
      {/* Header */}
      <div className="px-4 py-2.5 border-b border-gray-50 flex items-center justify-between">
        <span className="text-xs text-gray-400 font-medium uppercase tracking-wide">
          {messages.length} message{messages.length !== 1 ? 's' : ''}
        </span>
        <button onClick={loadMessages} className="text-gray-400 hover:text-gray-600 transition-colors" title="Refresh">
          <RefreshCw size={13} />
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {loading ? (
          <p className="text-center text-gray-300 text-sm mt-8">Loading...</p>
        ) : messages.length === 0 ? (
          <div className="text-center mt-8">
            <MessageSquare size={28} className="mx-auto mb-2 text-gray-200" />
            <p className="text-gray-400 text-sm">No messages yet.</p>
            <p className="text-gray-300 text-xs mt-1">Start the conversation!</p>
          </div>
        ) : (
          messages.map(msg => {
            const isMe = msg.user_id === currentUser.id;
            return (
              <div key={msg.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] flex flex-col gap-1 ${isMe ? 'items-end' : 'items-start'}`}>
                  {!isMe && (
                    <div className="flex items-center gap-1.5">
                      <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${ROLE_COLORS[msg.user_role] || 'bg-gray-100 text-gray-600'}`}>
                        {ROLE_LABELS[msg.user_role] || msg.user_role}
                      </span>
                      <span className="text-xs text-gray-500 font-medium">{msg.user_name}</span>
                    </div>
                  )}
                  <div className={`rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                    isMe
                      ? 'bg-brand-600 text-white rounded-tr-sm'
                      : 'bg-gray-100 text-gray-800 rounded-tl-sm'
                  }`}>
                    {msg.message && <MessageText text={msg.message} isMe={isMe} />}
                    {msg.attachments?.length > 0 && (
                      <div className={`flex flex-wrap gap-2 ${msg.message ? 'mt-2' : ''}`}>
                        {msg.attachments.map(att => {
                          const isImage = /\.(jpg|jpeg|png|gif|webp)$/i.test(att.file_name);
                          return isImage ? (
                            <a key={att.id} href={`/uploads/${att.file_path}`} target="_blank" rel="noreferrer" className="block">
                              <img src={`/uploads/${att.file_path}`} alt={att.file_name} className="max-w-[200px] max-h-[150px] rounded-lg border border-white/20 object-cover" />
                            </a>
                          ) : (
                            <a key={att.id} href={`/uploads/${att.file_path}`} target="_blank" rel="noreferrer"
                              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs ${isMe ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'}`}>
                              <File size={12} />
                              <span className="truncate max-w-[120px]">{att.file_name}</span>
                              <Download size={10} />
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-gray-300">{fmtDateTime(msg.created_at)}</span>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div className="border-t border-gray-100 p-3 relative">
        {/* @mention dropdown */}
        {mentionQuery !== null && filteredUsers.length > 0 && (
          <div className="absolute bottom-full left-3 mb-1 w-56 bg-white border border-gray-200 rounded-xl shadow-lg z-50 overflow-hidden">
            <div className="px-3 py-1.5 bg-gray-50 border-b border-gray-100">
              <span className="text-xs text-gray-400 font-medium">Mention someone</span>
            </div>
            {filteredUsers.map(u => (
              <button
                key={u.id}
                type="button"
                className="w-full text-left px-3 py-2 hover:bg-brand-50 flex items-center gap-2 transition-colors"
                onMouseDown={e => { e.preventDefault(); insertMention(u); }}
              >
                <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${ROLE_COLORS[u.role] || 'bg-gray-100 text-gray-600'}`}>
                  {ROLE_LABELS[u.role] || u.role}
                </span>
                <span className="text-sm text-gray-800 font-medium">{u.name}</span>
              </button>
            ))}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {attachments.map((f, i) => (
              <div key={i} className="flex items-center gap-1.5 bg-gray-100 rounded-lg px-2 py-1 text-xs text-gray-600">
                <Paperclip size={10} />
                <span className="truncate max-w-[120px]">{f.name}</span>
                <button type="button" onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))} className="text-gray-400 hover:text-red-500">
                  <X size={10} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex gap-2 items-end" onDrop={handleDrop} onDragOver={e => e.preventDefault()}>
          <input type="file" ref={fileInputRef} className="hidden" multiple
            accept=".jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx"
            onChange={e => { if (e.target.files?.length) setAttachments(prev => [...prev, ...Array.from(e.target.files)]); e.target.value = ''; }}
          />
          <button type="button" onClick={() => fileInputRef.current?.click()}
            className="p-2 text-gray-400 hover:text-brand-600 transition-colors flex-shrink-0" title="Attach files">
            <Paperclip size={16} />
          </button>
          <textarea
            ref={textareaRef}
            className="input flex-1 resize-none text-sm py-2 leading-snug"
            placeholder="Type a message… @ to mention · paste or drop a screenshot to attach"
            value={newMsg}
            onChange={handleChange}
            onKeyDown={handleKey}
            onPaste={handlePaste}
            rows={2}
            style={{ minHeight: '40px', maxHeight: '80px' }}
          />
          <button
            className="btn-primary px-3 py-2 flex-shrink-0"
            disabled={sending || (!newMsg.trim() && !attachments.length)}
            onClick={sendMessage}
            title="Send"
          >
            <Send size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Timeline Panel ───────────────────────────────────────────────────────────
function TimelinePanel({ activity }) {
  return (
    <div className="divide-y divide-gray-50 overflow-y-auto" style={{ maxHeight: '480px' }}>
      {!activity?.length ? (
        <div className="px-5 py-6 text-center text-gray-400 text-sm">No activity yet</div>
      ) : activity.map(log => (
        <div key={log.id} className="px-5 py-3.5">
          <div className="flex items-start gap-2.5">
            <span className="text-lg leading-none mt-0.5">{ACTIVITY_ICONS[log.activity_type] || '📌'}</span>
            <div>
              <p className="text-sm text-gray-800">{log.description}</p>
              <p className="text-xs text-gray-400 mt-0.5">
                <span className="font-medium text-gray-500">{log.user_name}</span>
                {' · '}{fmtDateTime(log.created_at)}
              </p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Item modal (add / edit on existing order) ────────────────────────────────
function ItemModal({ item, orderId, orderType, customerId, onClose, onSave }) {
  const blank = {
    product_code: '', drawing_number: '', tube_material: '', tube_diameter: '',
    wattage: '', voltage: '', plating_instructions: '', quantity: '', remark: '', fittings: []
  };
  const [f, setF] = useState(item ? { ...item, fittings: normalizeFittings(item.fittings) } : blank);
  // Heater fittings — asked only for a 2in1 / 3in1 / Xin1 heater (owner, 12 Oct 2026).
  const askFittings = orderType !== 'finished_goods' && isBrazedHeater(f.drawing_number, f.product_code);
  const [existingImages, setExistingImages] = useState(item?.images || []);
  const [newFiles, setNewFiles] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const imgRef = useRef();
  const set = k => e => setF(p => ({ ...p, [k]: e.target.value }));

  // Product code searchable dropdown
  const [products, setProducts] = useState([]);
  const [productSearch, setProductSearch] = useState(item?.product_code || '');
  const [showProductDropdown, setShowProductDropdown] = useState(false);

  // Inventory selection
  const [inventoryItems, setInventoryItems] = useState([]);
  const [selectedInventory, setSelectedInventory] = useState(
    Object.fromEntries((item?.inventory_items || []).map(i => [i.id, i.qty || '']))
  );
  const [invSearch, setInvSearch] = useState('');
  const [showInvDropdown, setShowInvDropdown] = useState(false);

  // "Reuse a previous item" picker (only when adding a new item)
  const [prevItems, setPrevItems] = useState([]);
  const [copyFromItemId, setCopyFromItemId] = useState(null);
  // Reusing a previous item means reusing its proven specification. Only the
  // per-order choices stay open — plating, remark and quantity. Everything
  // else is locked to what was copied, so a reused item cannot silently drift
  // from the drawing that was already approved for it. Choosing "Start fresh"
  // clears the lock.
  const reusing = !!copyFromItemId;
  // The tube locks only when the source held a REAL tube picked from the list.
  // Older items store free text ("Incoloy", "Copper"), which is not selectable
  // and not something the floor can draw against — those stay open so a proper
  // tube gets picked, and the diameter stays open with them. Held as its own
  // flag rather than inferred from the field being filled, or picking a tube
  // would lock it instantly and a mis-pick could not be corrected. The server
  // applies the same test, so this only mirrors it.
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


  useEffect(() => {
    api.get('/products').then(r => setProducts(r.data)).catch(() => {});
    api.get('/inventory').then(r => setInventoryItems(r.data)).catch(() => {});
  }, []);

  // Load the customer's previous items (excluding this order) to reuse
  useEffect(() => {
    if (item?.id || !prevFor) { setPrevItems([]); return; }
    // A late answer for a company no longer picked must not replace the list.
    let live = true;
    setPrevItems([]);
    api.get(`/orders/customer/${prevFor}/previous-items`)
      .then(r => { if (live) setPrevItems((r.data || []).filter(p => String(p.order_id) !== String(orderId))); })
      .catch(() => { if (live) setPrevItems([]); });
    return () => { live = false; };
  }, [prevFor, item, orderId]);

  const selectPrevItem = (e) => {
    const pid = e.target.value;
    if (!pid) { setCopyFromItemId(null); setReuseTubeLocked(false); return; }
    const p = prevItems.find(x => String(x.id) === String(pid));
    if (!p) return;
    const realTube = !!p.tube_material
      && inventoryItems.some(i => (i.category || '').toLowerCase().trim() === 'tube' && i.item_code === p.tube_material);
    setReuseTubeLocked(realTube);
    setF({
      product_code: p.product_code || '', drawing_number: p.drawing_number || '',
      // Carried and locked when it is a real tube from the list; left blank to
      // be picked when the source only held free text.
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

  const filteredProducts = products.filter(p =>
    (p.product_code || '').toLowerCase().includes(productSearch.toLowerCase()) ||
    (p.name || '').toLowerCase().includes(productSearch.toLowerCase())
  ).slice(0, 8);
  const selectProduct = (p) => {
    setF(prev => ({ ...prev, product_code: p.product_code }));
    setProductSearch(p.product_code);
    setShowProductDropdown(false);
  };

  const filteredInventory = inventoryItems.filter(i =>
    (i.item_code || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.name || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.category || '').toLowerCase().includes(invSearch.toLowerCase())
  ).slice(0, 10);
  const toggleInventory = (id) => setSelectedInventory(prev => {
    if (id in prev) { const n = { ...prev }; delete n[id]; return n; }
    return { ...prev, [id]: '' };
  });
  const setInvQty = (id, qty) => setSelectedInventory(prev => ({ ...prev, [id]: qty }));
  const selectedInventoryItems = inventoryItems.filter(i => i.id in selectedInventory);

  // Tube Material options come from the "Tube" inventory category (stores the item code).
  const tubeItems = inventoryItems.filter(i => (i.category || '').toLowerCase().trim() === 'tube');

  const addFiles = async (e) => {
    const files = await compressImages(e.target.files);
    setNewFiles(prev => [...prev, ...files]);
    e.target.value = '';
  };

  const handleSave = async () => {
    const missing = validateItem(f);
    if (missing.length) { setError(`Required fields missing: ${missing.join(', ')}`); return; }
    if (askFittings && !fittingsChosen(f.fittings)) { setError('Choose the heater fittings for this 2in1 / 3in1 item, or tick "None of the above".'); return; }
    // Inventory is chosen by design at the drawing stage, not here.
    const payload = { ...f, fittings: askFittings ? normalizeFittings(f.fittings) : [] };
    if (!item?.id && copyFromItemId) payload.copy_from_item_id = copyFromItemId;
    setSaving(true);
    // Upload in batches — the server accepts up to 40 images per request
    const uploadImages = async (itemId) => {
      for (let i = 0; i < newFiles.length; i += 25) {
        const fd = new FormData();
        newFiles.slice(i, i + 25).forEach(file => fd.append('images', file));
        await api.post(`/orders/${orderId}/items/${itemId}/images`, fd);
      }
    };
    try {
      if (item?.id) {
        await api.put(`/orders/${orderId}/items/${item.id}`, payload);
        if (newFiles.length) await uploadImages(item.id);
      } else {
        const res = await api.post(`/orders/${orderId}/items`, payload);
        if (newFiles.length) await uploadImages(res.data.id);
      }
      onSave();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save');
      setSaving(false);
    }
  };

  const handleDeleteExistingImage = async (imageId) => {
    if (!window.confirm('Delete this image?')) return;
    await api.delete(`/orders/${orderId}/items/${item.id}/images/${imageId}`);
    setExistingImages(prev => prev.filter(i => i.id !== imageId));
  };

  return (
    <Modal open title={item?.id ? 'Edit Item' : 'Add Item'} onClose={onClose} size="lg">
      <div className="grid grid-cols-2 gap-4">

        {/* Reuse a previous item (only when adding a new item) */}
        {!item?.id && (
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
              <p className="text-xs text-gray-400 mt-1">No customer on this order.</p>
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
                    {f.tube_material ? ', and so is its tube' : ''}. Enter this order's quantity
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

        {/* Product Code — searchable dropdown */}
        <div className="col-span-2 relative">
          <label className="label">Product Code <span className="text-red-500">*</span></label>
          <input
            className="input disabled:bg-gray-100 disabled:text-gray-500"
            disabled={reusing}
            placeholder="Search by product code or name..."
            value={productSearch}
            onChange={e => { setProductSearch(e.target.value); setShowProductDropdown(true); setF(p => ({ ...p, product_code: e.target.value })); }}
            onFocus={() => !reusing && setShowProductDropdown(true)}
            onBlur={() => setTimeout(() => setShowProductDropdown(false), 150)}
            autoComplete="off"
          />
          {showProductDropdown && filteredProducts.length > 0 && (
            <div className="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-52 overflow-y-auto">
              {filteredProducts.map(p => (
                <button key={p.id} type="button"
                  className="w-full text-left px-4 py-2.5 hover:bg-brand-50 flex items-center gap-3 border-b border-gray-50 last:border-0"
                  onMouseDown={() => selectProduct(p)}>
                  {p.photo_file
                    ? <img src={`/uploads/${p.photo_file}`} alt={p.name} className="w-8 h-8 object-cover rounded-md border border-gray-200 flex-shrink-0" />
                    : <div className="w-8 h-8 rounded-md bg-gray-100 flex-shrink-0" />}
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
            placeholder="e.g. PT-FlangeHe-QU-2Kw-Cop" value={f.drawing_number} onChange={set('drawing_number')} />
        </div>

        {/* Tube */}
        <div>
          <label className="label">Tube Material <span className="text-red-500">*</span></label>
          <select className="input disabled:bg-gray-100 disabled:text-gray-500"
            disabled={reusing && reuseTubeLocked} value={f.tube_material} onChange={set('tube_material')}>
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
            value={f.tube_diameter ?? ''} onChange={set('tube_diameter')}>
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
            type="number" step="any" placeholder="e.g. 2000" value={f.wattage ?? ''} onChange={set('wattage')} />
        </div>
        <div>
          <label className="label">Voltage (V) <span className="text-red-500">*</span></label>
          <input className="input disabled:bg-gray-100 disabled:text-gray-500" disabled={reusing}
            type="number" step="any" placeholder="e.g. 230" value={f.voltage ?? ''} onChange={set('voltage')} />
        </div>
        <div className="col-span-2">
          <label className="label">Plating Instructions <span className="text-red-500">*</span></label>
          <select className="input" value={f.plating_instructions ?? ''} onChange={set('plating_instructions')}>
            <option value="">— select —</option>
            {PLATING_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Quantity <span className="text-red-500">*</span></label>
          <input className="input" type="number" min="1" placeholder="e.g. 20" value={f.quantity ?? ''} onChange={set('quantity')} />
        </div>
        <div>
          <label className="label">Remark <span className="text-gray-400 font-normal">(optional)</span></label>
          <input className="input" placeholder="Any remarks..." value={f.remark ?? ''} onChange={set('remark')} />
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
              className="hidden" onChange={addFiles} />
            {/* Existing images */}
            {existingImages.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-3">
                {existingImages.map(img => (
                  <div key={img.id} className="relative group">
                    <a href={`/uploads/item-images/${img.file_name}`} target="_blank" rel="noopener noreferrer">
                      <img src={`/uploads/item-images/${img.file_name}`} alt={img.original_name}
                        className="w-14 h-14 object-cover rounded-lg border border-gray-200" />
                    </a>
                    <button
                      type="button"
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={() => handleDeleteExistingImage(img.id)}
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {/* New files staged */}
            {newFiles.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-3">
                {newFiles.map((file, i) => (
                  <div key={i} className="relative group">
                    <img src={URL.createObjectURL(file)} alt={file.name}
                      className="w-14 h-14 object-cover rounded-lg border-2 border-dashed border-brand-300" />
                    <button
                      type="button"
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={() => setNewFiles(prev => prev.filter((_, j) => j !== i))}
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button type="button" className="btn-secondary btn-sm w-full" onClick={() => imgRef.current.click()}>
              <ImageIcon size={14} />
              {existingImages.length + newFiles.length > 0 ? 'Add More Images' : 'Add Reference Images'}
            </button>
          </div>
        </div>
      </div>

      {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-3">{error}</p>}
      <div className="flex gap-3 mt-5">
        <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button className="btn-primary flex-1" disabled={saving} onClick={handleSave}>
          {saving ? 'Saving...' : item?.id ? 'Update Item' : 'Add Item'}
        </button>
      </div>
    </Modal>
  );
}

// ── Drawing Upload Modal ──────────────────────────────────────────────────────
function DrawingRejectModal({ onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal open title="Reject Reference Drawings" onClose={onClose} size="sm">
      <div className="space-y-4">
        <div className="bg-red-50 border border-red-100 text-red-700 text-sm rounded-lg px-3 py-2">
          The design team will be asked to upload corrected drawings.
        </div>
        <div>
          <label className="label">Rejection Reason <span className="text-red-500">*</span></label>
          <textarea className="input h-24 resize-none" value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="Describe what needs to be changed or corrected..." />
        </div>
        {error && <p className="text-red-600 text-sm">{error}</p>}
        <div className="flex gap-3">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-danger flex-1" disabled={saving || !reason.trim()}
            onClick={async () => {
              if (!reason.trim()) return setError('Reason is required');
              setSaving(true);
              try { await onConfirm(reason); }
              catch (e) { setError(e.response?.data?.error || 'Failed'); setSaving(false); }
            }}>
            {saving ? 'Rejecting...' : 'Reject Drawings'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ── Supporting modals ─────────────────────────────────────────────────────────
function ConfirmModal({ title, message, confirmLabel, onClose, onConfirm }) {
  const [loading, setLoading] = useState(false);
  return (
    <Modal open title={title} onClose={onClose} size="sm">
      <p className="text-gray-600 mb-6">{message}</p>
      <div className="flex gap-3">
        <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button className="btn-primary flex-1" disabled={loading}
          onClick={async () => { setLoading(true); await onConfirm(); }}>
          {loading ? 'Processing...' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

function RejectModal({ onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  return (
    <Modal open title="Reject Order" onClose={onClose} size="sm">
      <div className="mb-4">
        <label className="label">Reason for rejection</label>
        <textarea className="input h-24 resize-none" value={reason}
          onChange={e => setReason(e.target.value)} placeholder="Enter reason..." />
      </div>
      <div className="flex gap-3">
        <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button className="btn-danger flex-1" disabled={loading}
          onClick={async () => { setLoading(true); await onConfirm(reason); }}>
          {loading ? 'Rejecting...' : 'Reject Order'}
        </button>
      </div>
    </Modal>
  );
}

function QuotationModal({ orderId, hasPriceRequest, onClose, onSave }) {
  const [file, setFile] = useState(null);
  const [notes, setNotes] = useState('');
  const [sentDate, setSentDate] = useState(new Date().toISOString().split('T')[0]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async () => {
    if (!file && !hasPriceRequest) return setError('Please select a file');
    if (!file && hasPriceRequest && !notes.trim()) return setError('Please enter the price in notes');
    setSaving(true);
    const fd = new FormData();
    if (file) fd.append('file', file);
    fd.append('notes', notes);
    fd.append('sent_date', sentDate);
    try {
      await api.post(`/orders/${orderId}/quotation`, fd);
      onSave();
    } catch (err) {
      setError(err.response?.data?.error || 'Upload failed');
      setSaving(false);
    }
  };

  return (
    <Modal open title={hasPriceRequest ? "Add Price / Quotation" : "Upload Quotation"} onClose={onClose} size="sm">
      <div className="space-y-4">
        {hasPriceRequest && (
          <div className="bg-purple-50 border border-purple-200 rounded-lg px-3 py-2 text-sm text-purple-800">
            Price was requested from dispatch. You can attach a quotation file or just enter the price below.
          </div>
        )}
        <FileUpload onFile={setFile} accept=".pdf" label={hasPriceRequest ? "Quotation PDF (optional)" : "Select Quotation PDF"} />
        <div>
          <label className="label">Date Sent</label>
          <input className="input" type="date" value={sentDate} onChange={e => setSentDate(e.target.value)} />
        </div>
        <div>
          <label className="label">{hasPriceRequest && !file ? 'Price / Notes *' : 'Notes'}</label>
          <textarea className="input h-20 resize-none" value={notes} onChange={e => setNotes(e.target.value)}
            placeholder={hasPriceRequest ? 'e.g. ₹12,500 per unit' : ''} />
        </div>
        {error && <p className="text-red-600 text-sm">{error}</p>}
        <div className="flex gap-3">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" disabled={saving} onClick={handleSubmit}>
            {saving ? 'Saving...' : file ? 'Upload' : 'Save Price'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function UploadJobCardModal({ orderId, drawingBypassed = false, defaultDispatchDate, defaultItemId = null, items, jobCards, itemDrawingStatus = {}, onClose, onSave }) {
  const { user } = useAuthStore();
  const [selectedItemId, setSelectedItemId] = useState(defaultItemId ? String(defaultItemId) : '');
  const [form, setForm] = useState({
    dispatch_date: defaultDispatchDate || '',
    notes: '', punching: '',
  });
  const [file, setFile] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  // The app can work the card out itself, or you can upload one made by hand.
  // Generating is the default; the upload path stays as the fallback for
  // anything the engine does not cover (11mm, or a card with no drawing length).
  const [mode, setMode] = useState('generate');
  const [gen, setGen] = useState({
    asmbly: '1', fixture: '', drawing_total_length_in: '',
    // Which group the card's terminal pins come from (owner, 26 Oct 2026).
    terminal_group: 'regular',
    // Derived unless set. Blank means "leave it to the policy".
    cold_zone_big_in: '', cold_zone_small_in: '',
    terminal_pin_big_in: '', terminal_pin_small_in: '',
  });
  const [showOverrides, setShowOverrides] = useState(false);
  const setGenF = k => e => { setGen(g => ({ ...g, [k]: e.target.value })); setPreview(null); };
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);

  // Elements of different lengths in one heater (owner, 22 Dec 2026): a 3in1
  // QU flange heater is two elements at one length and one at another. Each
  // length off the drawing and how many of it; the counts add up to the in-1.
  const [mixed, setMixed] = useState(false);
  const blankLen = () => ({ length_in: '', count: '', cold_zone_big_in: '', cold_zone_small_in: '', terminal_pin_big_in: '', terminal_pin_small_in: '' });
  const [lens, setLens] = useState([blankLen(), blankLen()]);
  const setLen = (i, k) => e => { const v = e.target.value; setLens(ls => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l))); setPreview(null); };
  const LEN_LABELS = 'ABCDEFGH';

  // The body the draft and the card are made from — the same for both.
  const genBody = () => (isMixed
    ? { ...gen, cold_zone_big_in: '', cold_zone_small_in: '', terminal_pin_big_in: '', terminal_pin_small_in: '',
        drawing_total_length_in: lens[0]?.length_in || '', element_lengths: JSON.stringify(lens) }
    : { ...gen, element_lengths: '' });

  const runPreview = async () => {
    setError(''); setPreviewing(true);
    try {
      const r = await api.post('/job-cards/draft', {
        order_item_id: selectedItemId, ...genBody(),
        dispatch_date: form.dispatch_date, punching: form.punching,
      });
      setPreview(r.data);
    } catch (e) { setPreview(null); setError(e.response?.data?.error || 'Could not work out the card'); }
    finally { setPreviewing(false); }
  };

  // An item is "taken" only once a job card links to its id — not merely because
  // another item shares its drawing number. (Legacy cards with no linked item id
  // still fall back to blocking by drawing number.)
  // Cards cover an item's quantity between them, so an item stays available
  // until its cards add up to it — deleting one card of a split leaves the
  // item offerable again for the pieces that are now uncovered.
  const coveredByItem = jobCards.reduce((acc, jc) => {
    if (jc.order_item_id) acc[jc.order_item_id] = (acc[jc.order_item_id] || 0) + (Number(jc.qty) || 0);
    return acc;
  }, {});
  const cardCountByItem = jobCards.reduce((acc, jc) => {
    if (jc.order_item_id) acc[jc.order_item_id] = (acc[jc.order_item_id] || 0) + 1;
    return acc;
  }, {});
  const uncovered = (item) => (Number(item.quantity) || 0) - (coveredByItem[item.id] || 0);
  const takenDrawings = new Set(jobCards.filter(jc => jc.order_item_id == null).map(jc => jc.drawing_no).filter(Boolean));
  const availableItems = items.filter(item =>
    (drawingBypassed || itemDrawingStatus[item.id] === 'approved')
    && !(cardCountByItem[item.id] > 0 && uncovered(item) <= 0)
    && !takenDrawings.has(item.drawing_number)
  );

  // The selected item object
  const selectedItem = items.find(i => String(i.id) === String(selectedItemId)) || null;
  // How many elements the item's name says are in one heater ("3in1" → 3).
  const inN = (() => {
    const m = `${selectedItem?.drawing_number || ''} ${selectedItem?.product_code || ''}`
      .match(/(?:^|[^0-9a-z])(\d{1,2})\s*[-_ ]?\s*in\s*[-_ ]?\s*1(?![0-9])/i);
    return m ? parseInt(m[1], 10) : 1;
  })();
  const isMixed = mixed && inN > 1;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedItemId) return setError('Please select an item');
    if (!form.dispatch_date) return setError('Dispatch date is required');

    if (mode === 'generate') {
      if (!gen.fixture.trim()) return setError('Fixture type is required');
      if (isMixed) {
        if (lens.some(l => !(parseFloat(l.length_in) > 0) || !(parseInt(l.count, 10) >= 1))) return setError('Give every length and how many elements are that length');
        const sum = lens.reduce((a, l) => a + (parseInt(l.count, 10) || 0), 0);
        if (sum !== inN) return setError(`The counts add up to ${sum} — this heater is a ${inN}in1, so they must add up to ${inN}`);
      } else if (!(parseFloat(gen.drawing_total_length_in) > 0)) return setError('Total length on the drawing is required');
      if (!preview?.ok) return setError('Check the card first — press Work it out.');
      setSaving(true);
      try {
        await api.post('/job-cards/generate', {
          order_item_id: selectedItemId, ...genBody(),
          dispatch_date: form.dispatch_date, punching: form.punching, notes: form.notes,
        });
        onSave();
      } catch (err) {
        if (err.response?.data?.code === 'NO_BOM' && user?.role === 'owner'
            && window.confirm(err.response.data.error + '\n\nGenerate the job card anyway WITHOUT any inventory deduction? (Owner override)')) {
          try {
            await api.post('/job-cards/generate', {
              order_item_id: selectedItemId, ...genBody(), dispatch_date: form.dispatch_date,
              punching: form.punching, notes: form.notes, confirm_no_bom: 'true',
            });
            onSave(); return;
          } catch (e2) { setError(e2.response?.data?.error || 'Failed to generate'); setSaving(false); return; }
        }
        setError(err.response?.data?.error || 'Failed to generate');
        setSaving(false);
      }
      return;
    }

    if (!form.punching.trim()) return setError('Punching value is required');
    setSaving(true);
    let fd;
    try {
      fd = new FormData();
      fd.append('order_id', orderId);
      fd.append('order_item_id', selectedItemId);
      // Drawing number is the job card identity
      fd.append('job_card_no', selectedItem.drawing_number || selectedItem.product_code || `ITEM-${selectedItemId}`);
      fd.append('drawing_no', selectedItem.drawing_number || '');
      fd.append('product_name', selectedItem.product_code || '');
      fd.append('dispatch_date', form.dispatch_date);
      fd.append('punching', form.punching);
      if (form.notes) fd.append('notes', form.notes);
      if (file) fd.append('file', file);
      await api.post('/job-cards', fd);
      onSave();
    } catch (err) {
      // Owner may consciously start a card on an item with no BOM
      if (err.response?.data?.code === 'NO_BOM' && user?.role === 'owner'
          && window.confirm(err.response.data.error + '\n\nStart the job card anyway WITHOUT any inventory deduction? (Owner override)')) {
        try {
          fd.append('confirm_no_bom', 'true');
          await api.post('/job-cards', fd);
          onSave();
          return;
        } catch (e2) { setError(e2.response?.data?.error || 'Failed to upload'); setSaving(false); return; }
      }
      setError(err.response?.data?.error || 'Failed to upload');
      setSaving(false);
    }
  };

  return (
    <Modal open title={mode === 'generate' ? 'Make Job Card' : 'Upload Job Card'} onClose={onClose} size="md">
      <form onSubmit={handleSubmit} className="space-y-4">

        {/* How the card gets made. Generating is the default; uploading stays
            for anything the engine does not cover. */}
        <div className="flex rounded-lg border border-gray-200 overflow-hidden text-sm">
          {[['generate', 'Make it in the app'], ['upload', 'Upload a file']].map(([m, label]) => (
            <button key={m} type="button" onClick={() => { setMode(m); setError(''); }}
              className={`flex-1 px-3 py-2 ${mode === m ? 'bg-cyan-600 text-white font-medium' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {label}
            </button>
          ))}
        </div>

        {/* Step 1 — Pick item */}
        <div>
          <label className="label">Select Item <span className="text-red-500">*</span></label>
          {availableItems.length === 0 ? (
            <div className="input bg-gray-50 text-gray-400 text-sm flex items-center">
              ✅ All approved items already have a job card uploaded
            </div>
          ) : (
            <select
              className="input"
              value={selectedItemId}
              onChange={e => setSelectedItemId(e.target.value)}
              required
            >
              <option value="">— Choose an order item —</option>
              {availableItems.map((item, idx) => {
                const originalIdx = items.indexOf(item);
                return (
                  <option key={item.id} value={item.id}>
                    Item {originalIdx + 1}{item.product_code ? ` · ${item.product_code}` : ''}{item.drawing_number ? ` · ${item.drawing_number}` : ''}{cardCountByItem[item.id] > 0 ? ` · ${uncovered(item)} of ${item.quantity} still uncovered` : ''}
                  </option>
                );
              })}
            </select>
          )}
        </div>

        {/* Auto-filled read-only fields once item is selected */}
        {selectedItem && (
          <div className="grid grid-cols-2 gap-3 bg-gray-50 rounded-xl p-3 border border-gray-100">
            <div>
              <div className="text-xs text-gray-400 mb-0.5 uppercase tracking-wide">Product Code</div>
              <div className="text-sm font-semibold text-brand-700">{selectedItem.product_code || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-gray-400 mb-0.5 uppercase tracking-wide">Drawing Number</div>
              <div className="text-sm font-semibold text-gray-800">{selectedItem.drawing_number || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-gray-400 mb-0.5 uppercase tracking-wide">Tube Material</div>
              <div className="text-sm text-gray-600">{selectedItem.tube_material || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-gray-400 mb-0.5 uppercase tracking-wide">Wattage / Voltage</div>
              <div className="text-sm text-gray-600">{selectedItem.wattage ? `${selectedItem.wattage}W / ${selectedItem.voltage}V` : '—'}</div>
            </div>
            <div>
              <div className="text-xs text-gray-400 mb-0.5 uppercase tracking-wide">Order Quantity</div>
              <div className="text-sm font-semibold text-gray-800">{selectedItem.quantity || '—'}</div>
            </div>
          </div>
        )}

        {/* Remaining fields */}
        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <label className="label">Punching {mode === 'generate'
              ? <span className="text-gray-400 font-normal">(filled in from wattage &amp; voltage — change only if it differs)</span>
              : <span className="text-red-500">*</span>}</label>
            <input className="input" placeholder={mode === 'generate' ? 'e.g. BHA-750W-230V — leave blank to fill itself' : 'Enter punching value'}
              value={form.punching} onChange={set('punching')} required={mode !== 'generate'} />
          </div>
          {/* No quantity field: the app decides it. A card covers what is still
              uncovered on the item, split so none runs more than 50. */}
          <div className="col-span-2">
            {(() => {
              const effective = selectedItem ? uncovered(selectedItem) : 0;
              if (!(effective > 0)) return null;
              const parts = splitQuantity(effective);
              const base = selectedItem?.drawing_number || selectedItem?.product_code || 'card';
              const already = cardCountByItem[selectedItem?.id] > 0;
              return (
                <div className="text-xs text-blue-700 bg-blue-50 border border-blue-100 rounded px-2.5 py-2 leading-relaxed">
                  {parts.length === 1 ? (
                    <>This makes <span className="font-semibold">one job card</span> for {parts[0]} pcs
                      {already ? ` — the ${effective} still uncovered of ${selectedItem.quantity}` : ''}.</>
                  ) : (
                    <>{effective} pcs is over the {MAX_CARD_QTY} per card limit — this makes{' '}
                      <span className="font-semibold">{parts.length} job cards</span>:{' '}
                      {parts.map((q, i) => `${base}-${SPLIT_MARKER}${i + 1} (${q})`).join(', ')}.
                      <span className="block text-blue-600/80">Each is produced and dispatched on its own and deducts only its share of the BOM.</span></>
                  )}
                </div>
              );
            })()}
          </div>
          <div>
            <label className="label">Dispatch Date <span className="text-red-500">*</span></label>
            <input className="input" type="date" value={form.dispatch_date} onChange={set('dispatch_date')} required />
          </div>
          <div className="col-span-2">
            <label className="label">Notes <span className="text-gray-400 font-normal">(optional)</span></label>
            <input className="input" placeholder="Any additional notes..." value={form.notes} onChange={set('notes')} />
          </div>
        </div>

        {mode === 'generate' ? (
          <>
            {/* The four things only the planner knows. Everything else comes
                off the order or out of the policy. */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">ASMBLY <span className="text-red-500">*</span></label>
                <select className="input" value={gen.asmbly} onChange={setGenF('asmbly')}>
                  {['1', '2', '3'].map(v => <option key={v} value={v}>ASMBLY {v}</option>)}
                </select>
              </div>
              {!isMixed && (
                <div>
                  <label className="label">Total length on the drawing <span className="text-red-500">*</span></label>
                  <input className="input" type="number" step="0.01" placeholder="inches, e.g. 34"
                    value={gen.drawing_total_length_in} onChange={setGenF('drawing_total_length_in')} />
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    {inN === 3 && parseFloat(gen.drawing_total_length_in) > 1
                      ? <>2 elements at {gen.drawing_total_length_in}&quot;, the 3rd at {Math.round((parseFloat(gen.drawing_total_length_in) - 1) * 10000) / 10000}&quot; (1&quot; shorter). </>
                      : inN === 3 ? <>2 elements at this length, the 3rd 1&quot; shorter. </> : null}
                    The card adds the 0.7&quot; allowance itself.
                  </p>
                </div>
              )}
              {/* A 2in1 / 3in1 can carry elements of different lengths. */}
              {inN > 1 && (
                <div className="col-span-2">
                  <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs">
                    {[[false, inN === 3 ? '2 at the drawing length, 1 at 1" shorter' : `All ${inN} elements the same length`], [true, 'Different lengths']].map(([m, label]) => (
                      <button key={String(m)} type="button" onClick={() => { setMixed(m); setPreview(null); setError(''); }}
                        className={`flex-1 px-3 py-1.5 ${mixed === m ? 'bg-cyan-50 text-cyan-800 font-medium' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                  {isMixed && (
                    <div className="mt-2 space-y-2">
                      {lens.map((l, i) => (
                        <div key={i} className="flex items-end gap-2">
                          <span className="w-5 pb-2 text-sm font-bold text-gray-700">{LEN_LABELS[i]}</span>
                          <div className="flex-1">
                            {i === 0 && <label className="label text-xs">Length on the drawing (in) <span className="text-red-500">*</span></label>}
                            <input className="input" type="number" step="0.01" placeholder="e.g. 52.27" value={l.length_in} onChange={setLen(i, 'length_in')} />
                          </div>
                          <div className="w-32">
                            {i === 0 && <label className="label text-xs">How many in one heater <span className="text-red-500">*</span></label>}
                            <input className="input" type="number" step="1" min="1" placeholder="e.g. 2" value={l.count} onChange={setLen(i, 'count')} />
                          </div>
                          {lens.length > 2 && (
                            <button type="button" className="pb-2 text-xs text-red-500 hover:underline"
                              onClick={() => { setLens(ls => ls.filter((_, j) => j !== i)); setPreview(null); }}>Remove</button>
                          )}
                        </div>
                      ))}
                      <div className="flex items-center justify-between text-[11px] text-gray-500">
                        <span>
                          The counts add up to {lens.reduce((a, l) => a + (parseInt(l.count, 10) || 0), 0)} of {inN}. Each length gets its own cutting length, cold zone, pins and wire length;
                          the same wire is used for all wherever it fits. The card adds the 0.7&quot; allowance itself.
                        </span>
                        {lens.length < inN && (
                          <button type="button" className="ml-2 flex-shrink-0 text-brand-600 hover:underline"
                            onClick={() => { setLens(ls => [...ls, blankLen()]); setPreview(null); }}>+ Another length</button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="col-span-2">
                <label className="label">Fixture type <span className="text-red-500">*</span></label>
                <input className="input" placeholder="as it should read on the card"
                  value={gen.fixture} onChange={setGenF('fixture')} />
              </div>
              {/* The card's terminal pins come from this group only — what it
                  names, what its slip prints and what Spot takes. */}
              <div className="col-span-2">
                <label className="label">Terminal pin type</label>
                <select className="input" value={gen.terminal_group} onChange={setGenF('terminal_group')}>
                  {TERMINAL_GROUPS.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
                </select>
                <p className="text-[11px] text-gray-400 mt-0.5">The card picks its pins from this group only. Regular unless the job needs another.</p>
              </div>
            </div>

            <button type="button" className="btn-secondary w-full" disabled={previewing || !selectedItemId}
              onClick={runPreview}>
              {previewing ? 'Working it out…' : preview ? 'Work it out again' : 'Work it out'}
            </button>

            {/* Cold zone and terminal pin come out of the policy. Both can be
                forced: usually the zone changes and the pin follows, but the
                pin can also be set on its own when the fitting calls for it. */}
            <div>
              <button type="button" onClick={() => setShowOverrides(v => !v)}
                className="text-xs text-brand-600 hover:underline">
                {showOverrides ? 'Hide' : 'Set'} cold zone or terminal pin by hand
              </button>
              {showOverrides && isMixed && (
                <div className="mt-2 p-3 rounded-lg bg-gray-50 border border-gray-100 space-y-3">
                  {lens.map((l, i) => {
                    const g = preview?.card?.lengthGroups?.[i];
                    return (
                      <div key={i}>
                        <div className="text-xs font-semibold text-gray-700 mb-1">{LEN_LABELS[i]} — {l.length_in || '?'}&quot; × {l.count || '?'}</div>
                        <div className="grid grid-cols-4 gap-2">
                          {[
                            ['cold_zone_big_in', 'Cold zone big', g?.coldZoneBigIn],
                            ['cold_zone_small_in', 'Cold zone small', g?.coldZoneSmallIn],
                            ['terminal_pin_big_in', 'Pin big', g?.terminalPinBig?.derivedStuds],
                            ['terminal_pin_small_in', 'Pin small', g?.terminalPinSmall?.derivedStuds],
                          ].map(([k, label, derived]) => (
                            <div key={k}>
                              <label className="label text-[11px]">{label} (in)</label>
                              <input className="input" type="number" step="0.01" value={l[k]} onChange={setLen(i, k)}
                                placeholder={derived != null ? `${derived}` : 'blank'} />
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  <p className="text-[11px] text-gray-500 leading-relaxed">
                    Each length on its own. Leave blank and the policy decides; the grey figure is what it gives.
                  </p>
                </div>
              )}
              {showOverrides && !isMixed && (
                <div className="grid grid-cols-2 gap-3 mt-2 p-3 rounded-lg bg-gray-50 border border-gray-100">
                  {[
                    ['cold_zone_big_in', 'Cold zone big (in)', preview?.card?.coldZoneBigIn],
                    ['cold_zone_small_in', 'Cold zone small (in)', preview?.card?.coldZoneSmallIn],
                    ['terminal_pin_big_in', 'Terminal pin big (in)', preview?.card?.terminalPinBig?.derivedStuds],
                    ['terminal_pin_small_in', 'Terminal pin small (in)', preview?.card?.terminalPinSmall?.derivedStuds],
                  ].map(([k, label, derived]) => (
                    <div key={k}>
                      <label className="label text-xs">{label}</label>
                      <input className="input" type="number" step="0.01" value={gen[k]} onChange={setGenF(k)}
                        placeholder={derived != null ? `${derived} (from the policy)` : 'leave blank'} />
                    </div>
                  ))}
                  <p className="col-span-2 text-[11px] text-gray-500 leading-relaxed">
                    Leave blank and the policy decides. Change the cold zone and the pin follows it;
                    set a pin on its own and the card records that it was forced.
                  </p>
                </div>
              )}
            </div>

            {preview?.ok && (
              <div className="rounded-xl border border-gray-200 divide-y text-sm">
                <div className="px-3 py-2 bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                  What the card will say
                </div>
                {(() => {
                  const c = preview.card;
                  // A mixed-length heater shows each length on its own line.
                  const lg = c.lengthGroups;
                  const per = (fn) => (lg ? lg.map(g => `${g.label} ×${g.count}: ${fn(g)}`).join('\n') : fn(c));
                  const wire = (x) => (x.gauge == null ? 'none fits — will print blank'
                    : `${x.gauge} SWG · ${x.wire?.ohms_per_m} Ω/mtr · ${x.wire?.mandrel_mm} mandrel` + (x.doubleCoil ? ' · DOUBLE COIL' : ''));
                  const pinsLine = (p) => `${p.big || 'none in this group'} + ${p.small || 'none in this group'}`;
                  return [
                    ...(lg ? [['Element lengths', lg.map(g => `${g.label} ${g.drawingTotalLengthIn}" × ${g.count}`).join(' · ')]] : []),
                    ['Wire gauge', lg && c.commonWire !== 'separate'
                      ? wire(c) + (c.commonWire === 'spool' ? ' — same wire for every length' : ' — same gauge, own spool per length')
                      : per(wire)],
                    ['Ohms range', per(x => (x.ohmsRangeMid == null ? '—' : `${x.ohmsRangeMin} – ${x.ohmsRangeMid} – ${x.ohmsRangeMax}`))],
                    ['Ohms after draw', `${c.ohmsAfterDrawMin} – ${c.ohmsAfterDraw} – ${c.ohmsAfterDrawMax}`],
                    ['Cutting length', per(x => `${x.cuttingLengthIn}" · ${x.cuttingLengthMm} mm (${(x.tubeDrawPct * 100).toFixed(1)}% draw)`)],
                    ['Spring range', per(x => `${x.springWindowLowIn}" to ${x.springWindowHighIn}"`)],
                    ['Cold zone', per(x => `${x.coldZoneBigIn}" / ${x.coldZoneSmallIn}"`)],
                    ['Terminal pin', per(x => `${x.terminalPinBig?.studs}" / ${x.terminalPinSmall?.studs}"`
                      + (x.terminalPinBig?.overridden ? ` — set by hand, the cold zone gives ${x.terminalPinBig.derivedStuds}"` : ''))],
                    ['Pins it takes', preview.pins
                      ? `${preview.pins.groupLabel}: ` + (preview.pins.perLength
                        ? '\n' + preview.pins.perLength.map(p => `${p.label} ×${p.count}: ${pinsLine(p)}`).join('\n')
                        : pinsLine(preview.pins))
                      : '—'],
                    ['Punching', preview.head.punching],
                    ['Job card(s)', preview.split.names.map((nm, i) => `${nm} (${preview.split.quantities[i]})`).join(', ')],
                  ];
                })().map(([k, v]) => (
                  <div key={k} className="flex gap-3 px-3 py-1.5">
                    <span className="w-36 flex-shrink-0 text-gray-500">{k}</span>
                    <span className="font-mono text-gray-800 break-words whitespace-pre-line">{v}</span>
                  </div>
                ))}
                {[...(preview.card.warnings || []), ...(preview.notes || [])].map((w, i) => (
                  <div key={i} className="px-3 py-2 bg-amber-50 text-amber-900 text-xs leading-relaxed">{w}</div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div>
            <label className="label">Job Card File <span className="text-gray-400 font-normal">(PDF or image)</span></label>
            <FileUpload onFile={setFile} accept=".pdf,.jpg,.jpeg,.png" label="Upload job card document" />
          </div>
        )}

        {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}
        <div className="flex gap-3 pt-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={saving}>
            {saving ? (mode === 'generate' ? 'Making…' : 'Uploading…')
              : mode === 'generate'
                ? `Make job card${preview?.ok && preview.split.cards > 1 ? `s (${preview.split.cards})` : ''}`
                : 'Upload Job Card'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── FG inventory job card creation ──────────────────────────────────────────
// The heaters come from a store row, OLDEST intake first (owner, 9 Oct 2026:
// "just take out as FIFO"). The app makes the card itself (owner, 13 Oct 2026):
// it asks which store stock the order is cut from — the item's own drawing
// first — the qty, dispatch date, fixture type and stamping (derived from the
// item's rating, as on the complete job card), and prints the Inventory Orders
// sheet. An attached file is still taken as the card instead. The stock deducts
// immediately (blocked if short) and the card runs the short 4-stage checklist.
function FgJobCardModal({ order, item, onClose, onSaved }) {
  const { user } = useAuthStore();
  const [plan, setPlan] = useState(null);
  // What is left of the item to card — the whole of it the first time, the rest
  // after a card made for part of it (owner, 10 Oct 2026).
  const remaining = item.remaining != null ? item.remaining : (Number(item.quantity) || 0);
  // The quantity entered is split into cards of 50 (owner, 16 Oct 2026: 200 → 4 cards of 50).
  const [qty, setQty] = useState(remaining || '');
  const [dispatchDate, setDispatchDate] = useState(order.dispatch_date ? order.dispatch_date.slice(0, 10) : '');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState(null);
  const [storeId, setStoreId] = useState('');      // '' = the item's own drawing
  const [fixture, setFixture] = useState('');
  const [stamping, setStamping] = useState(null);  // null until the derived one arrives
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const n = parseInt(qty, 10) || 0;
    const t = setTimeout(() => {
      api.get(`/orders/${order.id}/items/${item.id}/fg-plan`, { params: { qty: n, ...(storeId ? { store_id: storeId } : {}) } })
        .then(r => { setPlan(r.data); setStamping(s => (s == null ? (r.data?.stamping || '') : s)); })
        .catch(() => setPlan({ store: null, parts: [], short: 0 }));
    }, 250);
    return () => clearTimeout(t);
  }, [qty, storeId, order.id, item.id]);

  const store = plan?.store || null;
  // A multi-element heater (3in1) draws elements × qty from the store (owner, 16 Oct 2026).
  const elements = Math.max(1, Number(plan?.elements) || 1);
  const storeDraw = (parseInt(qty, 10) || 0) * elements;
  const short = !!store && storeDraw > Number(store.qty_available);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!store) return setError(`No Finished Goods stock found for ${item.drawing_number || 'this item'}.`);
    if (!(parseInt(qty, 10) > 0)) return setError('Enter a valid quantity.');
    if (parseInt(qty, 10) > remaining) return setError(`Only ${remaining} pcs of this item are left to card.`);
    if (short) return setError(`Needs ${storeDraw}${elements > 1 ? ` (${parseInt(qty, 10)} × ${elements} elements)` : ''} from the store, only ${store.qty_available} available.`);
    if (!dispatchDate) return setError('Dispatch date is required.');
    if (!file && !fixture.trim()) return setError('Enter the fixture type.');
    setSaving(true);
    let fd;
    try {
      fd = new FormData();
      if (file) fd.append('file', file);
      fd.append('fg_store_id', store.id);
      fd.append('fixture', fixture.trim());
      fd.append('stamping', (stamping || '').trim());
      fd.append('order_id', order.id);
      fd.append('order_item_id', item.id);
      fd.append('qty', parseInt(qty, 10));
      fd.append('dispatch_date', dispatchDate);
      if (notes) fd.append('notes', notes);
      const r = await api.post('/job-cards/fg', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (r.data?.warning) alert(r.data.warning);
      onSaved();
    } catch (err) {
      if (err.response?.data?.code === 'NO_BOM' && user?.role === 'owner'
          && window.confirm(err.response.data.error + '\n\nCreate the card anyway WITHOUT any parts deduction? (Owner override)')) {
        try {
          fd.append('confirm_no_bom', 'true');
          await api.post('/job-cards/fg', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
          onSaved();
          return;
        } catch (e2) { setError(e2.response?.data?.error || 'Failed to create inventory job card'); setSaving(false); return; }
      }
      setError(err.response?.data?.error || 'Failed to create inventory job card');
      setSaving(false);
    }
  };

  return (
    <Modal open title={`Inventory Job Card — ${item.drawing_number || 'Item'}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-500">
          The app makes the Inventory Orders job card. The heaters come out of the Finished Goods store you pick, oldest first; the stock deducts immediately and the card runs the 4-stage checklist (Nut Washer → HV+Light+Ohms → Megger → Ready) before QC.
        </p>
        <div>
          <label className="label">Cut from which Finished Goods stock <span className="text-red-500">*</span></label>
          {plan?.stores?.length > 0 && (
            <select className="input mb-2" value={storeId || plan.default_store_id || ''} onChange={e => setStoreId(e.target.value)}>
              {!plan.default_store_id && <option value="">— pick the stock —</option>}
              {plan.stores.map(s => (
                <option key={s.id} value={s.id}>
                  {s.drawing} — {s.qty_available} in store{s.id === plan.default_store_id ? ' (this item\'s drawing)' : ''}
                </option>
              ))}
            </select>
          )}
          {!plan ? (
            <p className="text-sm text-gray-400">Loading stock…</p>
          ) : !store ? (
            <p className="text-sm text-amber-600">No Finished Goods stock found for {item.drawing_number || 'this item'}.</p>
          ) : (
            <div className="rounded-lg border border-gray-200 overflow-hidden">
              <div className="px-3 py-2 bg-gray-50 text-sm flex justify-between">
                <span className="font-mono font-semibold">{store.drawing}</span>
                <span className="text-gray-500">{store.qty_available} in store</span>
              </div>
              {(plan.parts || []).length > 0 && (
                <table className="w-full text-xs">
                  <thead><tr className="text-gray-400 text-left"><th className="px-3 py-1 font-medium">Oldest first — made on</th><th className="px-3 py-1 font-medium text-right">Pcs</th><th className="px-3 py-1 font-medium text-right">Tube length for fins</th></tr></thead>
                  <tbody>
                    {plan.parts.map(p => (
                      <tr key={p.log_id} className="border-t border-gray-100">
                        <td className="px-3 py-1">{p.job_card_no ? <><span className="font-mono">{p.job_card_no}</span>{p.order_code ? <span className="text-gray-400"> · {p.order_code}</span> : null}</> : <span className="text-gray-500">Hand entry</span>}</td>
                        <td className="px-3 py-1 text-right tabular-nums">{p.qty}</td>
                        <td className="px-3 py-1 text-right tabular-nums">{p.mm ? `${p.mm} mm${p.mm_from === 'average' ? ' (average)' : ''}` : <span className="text-amber-700">none on record</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Qty <span className="text-red-500">*</span></label>
            <input className="input" type="number" min="1" max={remaining} value={qty} onChange={e => setQty(e.target.value)} required />
            {elements > 1 && parseInt(qty, 10) > 0 && <p className="text-[11px] text-gray-500 mt-1">Draws <b>{storeDraw}</b> single heaters from the store ({parseInt(qty, 10)} × {elements} elements) to make {parseInt(qty, 10)} × {elements}in1.</p>}
            {parseInt(qty, 10) > MAX_CARD_QTY && <p className="text-[11px] text-gray-500 mt-1">Made as {Math.ceil(parseInt(qty, 10) / MAX_CARD_QTY)} cards of up to {MAX_CARD_QTY} each.</p>}
            {short && <p className="text-xs text-red-600 mt-1">Only {store.qty_available} available — cannot draw more.</p>}
          </div>
          <div>
            <label className="label">Dispatch Date <span className="text-red-500">*</span></label>
            <input className="input" type="date" value={dispatchDate} onChange={e => setDispatchDate(e.target.value)} required />
          </div>
          <div>
            <label className="label">Fixture type <span className="text-red-500">*</span></label>
            <input className="input" value={fixture} onChange={e => setFixture(e.target.value)} placeholder="e.g. Nut washer, 90° terminals" />
          </div>
          <div>
            <label className="label">Stamping</label>
            <input className="input" value={stamping ?? ''} onChange={e => setStamping(e.target.value)} placeholder="BHA-500W-230V" />
            <p className="text-[11px] text-gray-400 mt-1">From the item's rating, as on the complete job card — change it if this order is stamped differently.</p>
          </div>
        </div>
        <div className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          On the card from the order: client code, order date, product code <b>{item.product_code || '—'}</b>, drawing no. <b>{item.drawing_number || '—'}</b>{item.remark ? <> and the remark (in English, Hindi and Gujarati)</> : ''}.
          {store && store.drawing !== item.drawing_number && <div className="text-amber-700 mt-1">Cut from {store.drawing} — the card says so.</div>}
        </div>
        <div>
          <label className="label">Attach your own job card instead <span className="text-gray-400 font-normal">(optional)</span></label>
          <label className="flex items-center gap-2 cursor-pointer border border-gray-200 rounded-lg px-3 py-2 hover:border-brand-400 transition-colors bg-gray-50">
            <Upload size={15} className="text-gray-400 flex-shrink-0" />
            <span className="text-sm text-gray-600 flex-1 truncate">{file ? file.name : 'Leave empty — the app makes the card'}</span>
            <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx" className="hidden"
              onChange={e => { setFile(e.target.files[0] || null); setError(''); }} />
          </label>
        </div>
        <div>
          <label className="label">Notes <span className="text-gray-400 font-normal">(optional)</span></label>
          <input className="input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
        {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}
        <div className="flex gap-3 pt-1">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={saving || short || !store || (!file && !fixture.trim())}>
            {saving ? 'Creating…' : file ? 'Create & Deduct Stock' : 'Make Job Card & Deduct Stock'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
