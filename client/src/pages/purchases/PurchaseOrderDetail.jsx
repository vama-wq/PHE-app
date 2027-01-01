import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api, { uploadApi } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { fmtDate, fmtDateTime, ROLE_COLORS, ROLE_LABELS, istTodayInput, sameUnit, lengthRatio, weightPieceRule, weightStockPerPo, needsSavedConversion, weighAllowance, fmtDateSpan, intoStockQty, piecesToLength, mmPerUnit } from '../../lib/utils';
import Modal from '../../components/ui/Modal';
import FileUpload from '../../components/ui/FileUpload';
import {
  ArrowLeft, Printer, Send, CheckCircle, XCircle,
  PackageCheck, Pencil, Loader2, Truck, Upload, FileText,
  ExternalLink, RefreshCw, MessageSquare, Trash2, AlertTriangle,
  Paperclip, X, File, Download, Wallet, Plus
} from 'lucide-react';
import { compressImages } from '../../lib/compressImage';

// Highlights @mentions inside a chat message
function MessageText({ text, isMe }) {
  const parts = text.split(/(@[\w][\w\s/]*[\w])/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('@') ? (
          <span key={i} className={`font-semibold rounded px-0.5 ${isMe ? 'bg-white/20 text-white' : 'bg-brand-100 text-brand-700'}`}>{part}</span>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

// ── Constants ─────────────────────────────────────────────────────────────────
const STATUS_STYLES = {
  draft:    'bg-gray-100 text-gray-600',
  sent:     'bg-blue-100 text-blue-700',
  approved: 'bg-green-100 text-green-700',
  rejected: 'bg-red-100 text-red-700',
  received: 'bg-teal-100 text-teal-700',
};
const STATUS_LABELS = {
  draft: 'Draft', sent: 'Sent — Awaiting Approval',
  approved: 'Approved', rejected: 'Rejected', received: 'Received',
};

const DELIVERY_STATUSES = [
  { value: 'in_transit',        label: 'In Transit',        style: 'bg-blue-100 text-blue-700' },
  { value: 'material_rejected', label: 'Material Rejected', style: 'bg-red-100 text-red-700' },
  { value: 'reconfirm_order',   label: 'Reconfirm Order',   style: 'bg-orange-100 text-orange-700' },
  { value: 'purchase_accepted', label: 'Purchase Accepted', style: 'bg-green-100 text-green-700' },
  { value: 'order_cancelled',   label: 'Order Cancelled',   style: 'bg-gray-100 text-gray-500' },
  { value: 'qc_pending',        label: 'QC Pending',        style: 'bg-purple-100 text-purple-700' },
  { value: 'received',          label: 'Received',          style: 'bg-teal-100 text-teal-700' },
];
// After approval, the only manual delivery updates are In Transit / Order Cancelled.
// "Received" is a separate invoice-gated action and QC is automatic.
const MANUAL_DELIVERY_OPTIONS = DELIVERY_STATUSES.filter(d => ['in_transit', 'order_cancelled'].includes(d.value));
const deliveryStyle = (v) => DELIVERY_STATUSES.find(d => d.value === v)?.style || 'bg-gray-100 text-gray-600';
const deliveryLabel = (v) => DELIVERY_STATUSES.find(d => d.value === v)?.label || v;

// ── Main component ────────────────────────────────────────────────────────────
export default function PurchaseOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [po, setPo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState('');
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [showAdvanceModal, setShowAdvanceModal] = useState(false);

  // Bank accounts (Kotak / Kalupur / …) — marking a payment paid has to say
  // which account it left, or that account can't be reconciled afterwards.
  const [banks, setBanks] = useState([]);
  useEffect(() => { api.get('/petty-cash/bank-accounts').then(r => setBanks(r.data || [])).catch(() => setBanks([])); }, []);
  const [payingAdvance, setPayingAdvance] = useState(null);
  const [advancePaidOn, setAdvancePaidOn] = useState(istTodayInput());

  const markAdvancePaid = (p) => { setAdvancePaidOn(istTodayInput()); setPayingAdvance(p); };
  const confirmAdvancePaid = async (p, bankAccountId) => {
    try {
      await api.put(`/petty-cash/${p.id}/mark-paid`, { bank_account_id: bankAccountId, paid_on: advancePaidOn });
      setPayingAdvance(null); load();
    } catch (e) { alert(e.response?.data?.error || 'Failed'); }
  };

  // delivery status update (for purchase manager)
  const [newDeliveryStatus, setNewDeliveryStatus] = useState('');
  const [newExpectedDate, setNewExpectedDate] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const load = () => api.get(`/purchase-orders/${id}`)
    .then(r => { setPo(r.data); setNewDeliveryStatus(r.data.delivery_status || ''); setNewExpectedDate(r.data.expected_delivery_date || ''); })
    .finally(() => setLoading(false));

  useEffect(() => { load(); }, [id]);

  const act = async (endpoint, label) => {
    if (!window.confirm(`${label} this PO?`)) return;
    setActing(label);
    try {
      const res = await api.put(`/purchase-orders/${id}/${endpoint}`);
      if (res.data?.qc_required) {
        alert('PO sent to QC. The QC manager must inspect and accept the material before it can be marked as received.');
      }
      await load();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed');
    } finally {
      setActing('');
    }
  };

  const handleDeletePO = async () => {
    if (!window.confirm(`Delete PO "${po.po_number}"? This cannot be undone.`)) return;
    try {
      await api.delete(`/purchase-orders/${id}`);
      navigate('/purchases');
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to delete PO');
    }
  };

  const handleUpdateDeliveryStatus = async () => {
    if (!newDeliveryStatus) return;
    setUpdatingStatus(true);
    try {
      await api.put(`/purchase-orders/${id}/delivery-status`, {
        delivery_status: newDeliveryStatus,
        expected_delivery_date: newExpectedDate || null,
      });
      await load();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to update');
    } finally {
      setUpdatingStatus(false);
    }
  };

  if (loading) return <div className="p-6 text-gray-400">Loading...</div>;
  if (!po) return <div className="p-6 text-red-500">Not found</div>;

  const fmt = n => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const canManagePO = ['owner', 'admin', 'accounts'].includes(user?.role);
  const canQC = ['design', 'owner', 'admin'].includes(user?.role);
  const isQCPending = po.status === 'approved' && po.delivery_status === 'qc_pending';
  const materialQCDone = !!po.material_qc;

  // QC-only restricted view (design role): PO number + items + drawing + QC form.
  // No supplier, rates, costs, totals or invoice are shown.
  if (po.qc_limited) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <div className="flex items-center gap-3 mb-5">
          <button onClick={() => navigate('/qc')} className="btn-ghost btn-sm"><ArrowLeft size={16} /> Back to QC</button>
          <h1 className="page-title">Material QC — {po.po_number}</h1>
        </div>
        <div className="card p-5">
          <p className="text-sm text-gray-500 mb-4">
            For each received item, add a material image and the weight of 10 pcs, then approve (or reject). A line bought in another unit converts into the item's unit by itself.
          </p>
          {po.items.some(i => i.received && !i.qc_status) && (
            <button className="btn-secondary btn-sm text-xs mb-3" onClick={() => printQcReportForm(id)}>
              Print QC report form ({po.items.filter(i => i.received && !i.qc_status).length} item{po.items.filter(i => i.received && !i.qc_status).length === 1 ? '' : 's'})
            </button>
          )}
          <div className="space-y-2.5">
            {po.items.map(item => (
              <ItemQCRow key={item.id} poId={id} item={item} canQC={canQC} onDone={load} />
            ))}
          </div>
        </div>
      </div>
    );
  }
  const drawingItems = po.items.filter(i => i.drawing_file);
  const poLines = po.items.filter(i => !i.short_closed);

  return (
    <div className="p-6 max-w-5xl mx-auto">
      {/* ── Header bar (screen only) ── */}
      <div className="flex items-center justify-between mb-5 no-print flex-wrap gap-3">
        <button onClick={() => navigate('/purchases')} className="btn-ghost btn-sm">
          <ArrowLeft size={16} /> Back
        </button>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${STATUS_STYLES[po.status]}`}>
            {STATUS_LABELS[po.status]}
          </span>
          {po.delivery_status && (
            <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${deliveryStyle(po.delivery_status)}`}>
              <Truck size={11} className="mr-1" /> {deliveryLabel(po.delivery_status)}
            </span>
          )}
          {/* "Don't add to inventory" (owner, 7 Oct 2026): QC passes the goods
              and Payments Due bills them, but no stock is added. */}
          {po.no_stock && (
            <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800"
              title="QC will not add these goods to stock — they still show on Payments Due">
              Not added to inventory
            </span>
          )}
          {user?.role === 'owner' && !(po.items || []).some(i => ['approved', 'partial'].includes(i.qc_status)) && (
            <button className="btn-secondary btn-sm"
              onClick={async () => {
                const on = !po.no_stock;
                if (!window.confirm(on
                  ? `Don't add ${po.po_number} to inventory?\n\nQC will pass the goods and they will show on Payments Due, but nothing goes into stock.`
                  : `Add ${po.po_number} to inventory again when it passes QC?`)) return;
                try { await api.put(`/purchase-orders/${id}/no-stock`, { no_stock: on }); load(); }
                catch (e) { alert(e.response?.data?.error || 'Could not change it'); }
              }}>
              {po.no_stock ? 'Add to inventory at QC' : "Don't add to inventory"}
            </button>
          )}

          {['draft', 'rejected'].includes(po.status) && canManagePO && (
            <Link to={`/purchases/${id}/edit`} className="btn-secondary btn-sm flex items-center gap-1.5">
              <Pencil size={13} /> Edit PO
            </Link>
          )}
          {(user?.role === 'owner' || (['admin'].includes(user?.role) && ['draft', 'rejected'].includes(po.status))) && (
            <button className="btn-danger btn-sm flex items-center gap-1.5" onClick={handleDeletePO}>
              <Trash2 size={13} /> Delete PO
            </button>
          )}
          {['draft', 'rejected'].includes(po.status) && po.rate_increase_pending && user?.role === 'owner' && (
            <button className="btn-primary btn-sm flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 border-amber-600" disabled={!!acting}
              onClick={() => act('approve-rate', 'Approve Rate Change')}>
              {acting === 'Approve Rate Change' ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle size={13} />}
              Approve Rate Change
            </button>
          )}
          {['draft', 'rejected'].includes(po.status) && canManagePO && (
            <button className="btn-primary btn-sm flex items-center gap-1.5" disabled={!!acting || po.rate_increase_pending}
              title={po.rate_increase_pending ? 'A rate increase needs owner approval before this PO can be sent' : ''}
              onClick={() => act('send', 'Send')}>
              {acting === 'Send' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
              Mark as Sent
            </button>
          )}
          {po.status === 'sent' && canManagePO && (
            <>
              <button className="btn-primary btn-sm flex items-center gap-1.5 bg-green-600 hover:bg-green-700 border-green-600" disabled={!!acting}
                onClick={() => setShowApproveModal(true)}>
                <CheckCircle size={13} /> Mark Approved
              </button>
              <button className="btn-secondary btn-sm flex items-center gap-1.5 text-red-600 border-red-200 hover:bg-red-50" disabled={!!acting}
                onClick={() => act('reject', 'Reject')}>
                <XCircle size={13} /> Reject (needs changes)
              </button>
            </>
          )}
          {po.status === 'approved' && canManagePO && po.delivery_status !== 'order_cancelled' && po.items.some(i => !i.received && !i.short_closed) && (
            <button className="btn-primary btn-sm flex items-center gap-1.5 bg-teal-600 hover:bg-teal-700 border-teal-600"
              onClick={() => setShowReceiveModal(true)}>
              <PackageCheck size={13} /> Receive an Item
            </button>
          )}
          {po.status === 'approved' && isQCPending && (
            <span className="text-xs bg-purple-100 text-purple-700 px-3 py-1.5 rounded-full font-medium">
              ⏳ QC {po.items.filter(i => i.qc_status).length}/{po.items.length} · received {po.items.filter(i => i.received).length}/{po.items.length}
            </span>
          )}
          {canManagePO && !['draft', 'rejected'].includes(po.status) && (
            <button className="btn-secondary btn-sm flex items-center gap-1.5" onClick={() => setShowAdvanceModal(true)}>
              <Wallet size={13} /> Record Advance
            </button>
          )}
          <button className="btn-secondary btn-sm flex items-center gap-1.5" onClick={() => window.print()}>
            <Printer size={13} /> Print / PDF
          </button>
        </div>
      </div>

      {/* ── Rate-increase approval banner ── */}
      {po.rate_increase_pending && (
        <div className="card p-4 mb-5 bg-amber-50 border border-amber-200 no-print flex items-start gap-2.5">
          <AlertTriangle size={18} className="text-amber-600 mt-0.5 flex-shrink-0" />
          <div className="text-sm text-amber-800">
            <span className="font-semibold">Rate increase pending owner approval.</span>{' '}
            This PO is priced above the agreed/last rate, so it can’t be marked as sent until the owner approves the change.
            {user?.role === 'owner' ? ' Use “Approve Rate Change” above.' : ' An owner has been notified.'} See the details in the messages below.
          </div>
        </div>
      )}

      {/* ── Delivery Status panel (only while still in transit / accepted) ── */}
      {po.status === 'approved' && canManagePO && ['purchase_accepted', 'in_transit'].includes(po.delivery_status) && (
        <div className="card p-5 mb-5 no-print">
          <h3 className="font-semibold text-gray-900 mb-1 flex items-center gap-2">
            <Truck size={16} className="text-brand-600" />
            Delivery Status
          </h3>
          <p className="text-xs text-gray-400 mb-4">Current: <span className={`px-2 py-0.5 rounded-full font-medium ${deliveryStyle(po.delivery_status)}`}>{deliveryLabel(po.delivery_status)}</span> · Use “Mark as Received” (above) when the goods arrive with the invoice.</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="label">Update to</label>
              <select className="input" value={newDeliveryStatus} onChange={e => setNewDeliveryStatus(e.target.value)}>
                <option value="">— Select status —</option>
                {MANUAL_DELIVERY_OPTIONS.map(d => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Expected Delivery Date</label>
              <input type="date" className="input" value={newExpectedDate} onChange={e => setNewExpectedDate(e.target.value)} />
            </div>
            <div>
              <button
                className="btn-primary w-full flex items-center justify-center gap-2"
                onClick={handleUpdateDeliveryStatus}
                disabled={updatingStatus || !newDeliveryStatus}
              >
                {updatingStatus ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                Update Status
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Received invoice ── */}
      {po.invoice_file && (
        <div className="card p-4 mb-5 no-print flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-gray-700"><FileText size={15} className="text-brand-600" /> Received invoice attached</div>
          <a href={`/uploads/${po.invoice_file}`} target="_blank" rel="noopener noreferrer" className="text-brand-600 text-sm hover:underline flex items-center gap-1"><ExternalLink size={13} /> View invoice</a>
        </div>
      )}

      {/* ── Packaging & forwarding (editable until goods start arriving) ── */}
      {canManagePO && po.status !== 'received' && !po.items.some(i => i.received) && (
        <PackagingForwarding po={po} onSaved={load} />
      )}
      {/* Packaging (no GST) — editable even after receiving (a billing figure). */}
      {canManagePO && <PackagingNoGst po={po} onSaved={load} />}
      {/* Adjustments — earlier costs settled on this PO; editable after sending too. */}
      {canManagePO && <PoAdjustments po={po} onSaved={load} />}

      {/* ── Item Receiving & QC panel (approved POs, screen only) ── */}
      {((po.status === 'approved' && po.delivery_status !== 'order_cancelled') || po.status === 'received'
        || po.items.some(i => i.short_closed)) && (
        <div className="card p-5 mb-5 no-print">
          <h3 className="font-semibold text-gray-900 mb-1 flex items-center gap-2">
            <PackageCheck size={16} className="text-teal-600" /> Item Receiving & QC
          </h3>
          <p className="text-xs text-gray-400 mb-4">
            Receive each item as it arrives (attach its invoice), then QC it — material image + weight of 10 pcs (or the unit conversion) are required to approve.
          </p>
          {canQC && po.items.some(i => i.received && !i.qc_status) && (
            <button className="btn-secondary btn-sm text-xs mb-3" onClick={() => printQcReportForm(id)}>
              Print QC report form ({po.items.filter(i => i.received && !i.qc_status).length} item{po.items.filter(i => i.received && !i.qc_status).length === 1 ? '' : 's'})
            </button>
          )}
          <div className="space-y-2.5">
            {po.items.map(item => (
              <ItemQCRow key={item.id} poId={id} item={item} canQC={canQC} onDone={load} showCosts isOwner={user.role === 'owner'}
                canSetConversion={['owner', 'admin', 'accounts'].includes(user.role)}
                canShortClose={['owner', 'accounts'].includes(user.role)} igstPercent={po.igst_percent} />
            ))}
          </div>
        </div>
      )}

      {/* ── Item drawings panel (screen only) ── */}
      {drawingItems.length > 0 && (
        <div className="card p-5 mb-5 no-print">
          <h3 className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
            <FileText size={16} className="text-brand-600" />
            Item Drawings ({drawingItems.length})
          </h3>
          <div className="space-y-2">
            {drawingItems.map(item => (
              <div key={item.id} className="flex items-center justify-between p-2.5 bg-gray-50 rounded-lg">
                <div>
                  <div className="text-sm font-medium text-gray-800">{item.description}</div>
                  <div className="text-xs text-gray-500">{item.drawing_original_name}</div>
                </div>
                <a
                  href={`/uploads/${item.drawing_file}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-secondary btn-sm flex items-center gap-1.5"
                >
                  <ExternalLink size={12} /> View Drawing
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── PRINTABLE PO DOCUMENT ── */}
      <div className="po-print-area bg-white" id="po-document">
        {/* Company Header */}
        <table className="po-header-table" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 0 }}>
          <tbody>
            <tr>
              <td style={{ width: '80px', padding: '8px', verticalAlign: 'top' }}>
                <div style={{ border: '1px solid #ccc', padding: '4px', display: 'inline-block' }}>
                  <img src="/logo.png" alt="PHE" style={{ width: '70px', height: '70px', objectFit: 'contain' }} />
                </div>
              </td>
              <td style={{ padding: '8px', verticalAlign: 'top' }}>
                <div style={{ color: '#1a2a6e', fontWeight: 900, fontSize: '22px', letterSpacing: '0.5px' }}>
                  PEENA HEAT ELEMENTS LLP
                </div>
                <div style={{ fontSize: '11px', color: '#333', lineHeight: '1.5' }}>
                  Shed no 2 to 5, Ravi Estate, near Kothari Char Rasta, Santej, Tal: Kalol,<br />
                  Dist.: Gandhinagar: 382721
                </div>
              </td>
              <td style={{ width: '130px', padding: '8px', textAlign: 'right', verticalAlign: 'top' }}>
                <img src="/logo.png" alt="PHE Globe" style={{ width: '80px', height: '80px', objectFit: 'contain' }} />
              </td>
            </tr>
          </tbody>
        </table>

        {/* PO Title */}
        <div style={{ textAlign: 'center', fontWeight: 800, fontSize: '15px', padding: '6px', borderTop: '2px solid #1a2a6e', borderBottom: '1px solid #1a2a6e', letterSpacing: '2px', marginTop: '4px' }}>
          PURCHASE ORDER
        </div>
        <div style={{ textAlign: 'center', fontSize: '12px', padding: '4px 0', borderBottom: '1px solid #1a2a6e', fontWeight: 600 }}>
          GST NO. 24ABGFP7267B1ZA
        </div>

        {/* Supplier + PO Meta */}
        <table style={{ width: '100%', borderCollapse: 'collapse', borderBottom: '1px solid #999', fontSize: '12px' }}>
          <tbody>
            <tr>
              <td style={{ padding: '8px 10px', width: '60%', verticalAlign: 'top' }}>
                <div style={{ fontWeight: 600, marginBottom: '2px' }}>To,</div>
                <div style={{ fontWeight: 700, fontSize: '13px' }}>{po.supplier_name}</div>
                {po.supplier_address && <div style={{ marginTop: '2px', color: '#444', lineHeight: '1.4' }}>{po.supplier_address}</div>}
                {po.supplier_gst && <div style={{ marginTop: '2px' }}>GST: {po.supplier_gst}</div>}
                {po.supplier_phone && <div>{po.supplier_phone}</div>}
                {po.supplier_email && <div>{po.supplier_email}</div>}
              </td>
              <td style={{ padding: '8px 10px', borderLeft: '1px solid #999', verticalAlign: 'top' }}>
                <table style={{ width: '100%' }}>
                  <tbody>
                    <tr>
                      <td style={{ paddingBottom: '4px', whiteSpace: 'nowrap' }}><strong>PO No. :</strong></td>
                      <td style={{ paddingBottom: '4px', paddingLeft: '8px' }}>{po.po_number}</td>
                    </tr>
                    <tr>
                      <td style={{ paddingBottom: '4px', whiteSpace: 'nowrap' }}><strong>Date :</strong></td>
                      <td style={{ paddingLeft: '8px' }}>{fmtDate(po.created_at)}</td>
                    </tr>
                    {po.expected_delivery_date && (
                      <tr>
                        <td style={{ whiteSpace: 'nowrap' }}><strong>Delivery By :</strong></td>
                        <td style={{ paddingLeft: '8px' }}>{fmtDate(po.expected_delivery_date)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>

        {/* Ship To (owner, 30 Oct 2026): we are billed, another company receives
            the goods. A PO without one prints exactly as before. */}
        {po.ship_to?.name && (
          <table style={{ width: '100%', borderCollapse: 'collapse', borderBottom: '1px solid #999', fontSize: '12px' }}>
            <tbody>
              <tr>
                <td style={{ padding: '8px 10px', width: '50%', verticalAlign: 'top' }}>
                  <div style={{ fontWeight: 600, marginBottom: '2px' }}>Bill To:</div>
                  <div style={{ fontWeight: 700, fontSize: '13px' }}>Peena Heat Elements LLP</div>
                  <div style={{ marginTop: '2px', color: '#444', lineHeight: '1.4' }}>
                    Shed no 2 to 5, Ravi Estate, near Kothari Char Rasta, Santej, Tal: Kalol, Dist.: Gandhinagar: 382721
                  </div>
                  <div style={{ marginTop: '2px' }}>GST: 24ABGFP7267B1ZA</div>
                </td>
                <td style={{ padding: '8px 10px', borderLeft: '1px solid #999', verticalAlign: 'top' }}>
                  <div style={{ fontWeight: 600, marginBottom: '2px' }}>Ship To:</div>
                  <div style={{ fontWeight: 700, fontSize: '13px' }}>{po.ship_to.name}</div>
                  <div style={{ marginTop: '2px', color: '#444', lineHeight: '1.4', whiteSpace: 'pre-line' }}>{po.ship_to.address}</div>
                  {po.ship_to.gstin && <div style={{ marginTop: '2px' }}>GST: {po.ship_to.gstin}</div>}
                  {po.ship_to.contact && <div>Contact: {po.ship_to.contact}</div>}
                </td>
              </tr>
            </tbody>
          </table>
        )}

        {/* Items Table */}
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', border: '1px solid #999' }}>
          <thead>
            <tr style={{ background: '#f0f0f0' }}>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'center', width: '40px' }}>S.N.</th>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'left' }}>Description of Goods</th>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'center', width: '60px' }}>Unit</th>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'right', width: '70px' }}>Qty</th>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'right', width: '80px' }}>Rate<br /><span style={{ fontWeight: 'normal' }}>Rupees</span></th>
              <th style={{ border: '1px solid #999', padding: '5px 8px', textAlign: 'right', width: '90px' }}>Amount<br /><span style={{ fontWeight: 'normal' }}>Rupees</span></th>
            </tr>
          </thead>
          <tbody>
            {/* The PO document shows the final lines only: a short-closed balance
                is off the order (its reason stays on the QC view below). */}
            {poLines.map((item, i) => (
              <tr key={item.id}>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'center' }}>{i + 1}</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px' }}>
                  {item.description}
                  {item.drawing_original_name && (
                    <span style={{ fontSize: '10px', color: '#666', marginLeft: '6px' }}>
                      [Dwg: {item.drawing_original_name}]
                    </span>
                  )}
                </td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'center' }}>{item.unit || ''}</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{Number(item.qty).toLocaleString('en-IN')}</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(item.rate)}</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(item.amount)}</td>
              </tr>
            ))}
            {Array.from({ length: Math.max(0, 12 - poLines.length) }).map((_, i) => (
              <tr key={`blank-${i}`} style={{ height: '22px' }}>
                <td style={{ border: '1px solid #ccc' }}></td>
                <td style={{ border: '1px solid #ccc' }}></td>
                <td style={{ border: '1px solid #ccc' }}></td>
                <td style={{ border: '1px solid #ccc' }}></td>
                <td style={{ border: '1px solid #ccc' }}></td>
                <td style={{ border: '1px solid #ccc', textAlign: 'right', padding: '2px 8px', color: '#999' }}>0.00</td>
              </tr>
            ))}
            <tr>
              <td colSpan={5} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 600 }}>Packaging &amp; Forwarding</td>
              <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(po.transport_charges)}</td>
            </tr>
            <tr style={{ background: '#fafafa' }}>
              <td colSpan={5} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}>Total</td>
              <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}>{fmt(po.subtotal)}</td>
            </tr>
            <tr>
              <td colSpan={3} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}>IGST</td>
              <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'center', fontWeight: 600 }}>{po.igst_percent}%</td>
              <td style={{ border: '1px solid #ccc' }}></td>
              <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(po.igst_amount)}</td>
            </tr>
            {Number(po.packaging_no_gst) > 0 && (
              <tr>
                <td colSpan={5} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 600 }}>Packaging (no GST)</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(po.packaging_no_gst)}</td>
              </tr>
            )}
            {/* Adjustments (owner, 18 Nov 2026) — earlier costs settled on this PO, no GST. */}
            {(po.adjustments || []).map(a => (
              <tr key={`adj-${a.id}`}>
                <td colSpan={5} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 600 }}>
                  Adjustment — {a.reason}{a.ref_po_number ? ` (re ${a.ref_po_number})` : ''}
                </td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>
                  {Number(a.amount) < 0 ? '−' : '+'}{fmt(Math.abs(Number(a.amount)))}
                </td>
              </tr>
            ))}
            {/* Round Off — only shown when there was actually a fraction to
                drop, so a PO that lands on a whole rupee stays clean. */}
            {Number(po.round_off) !== 0 && (
              <tr>
                <td colSpan={5} style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}>Round Off</td>
                <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>
                  {Number(po.round_off) > 0 ? '+' : '−'}{fmt(Math.abs(Number(po.round_off)))}
                </td>
              </tr>
            )}
            <tr style={{ background: '#f0f0f0' }}>
              <td colSpan={5} style={{ border: '1px solid #ccc', padding: '5px 8px', textAlign: 'right', fontWeight: 800, fontSize: '13px' }}>Grand Total</td>
              <td style={{ border: '1px solid #ccc', padding: '5px 8px', textAlign: 'right', fontWeight: 800, fontSize: '13px' }}>{fmt(po.grand_total)}</td>
            </tr>
          </tbody>
        </table>

        {/* Footer */}
        <table style={{ width: '100%', marginTop: '12px', fontSize: '11px' }}>
          <tbody>
            <tr>
              <td style={{ width: '50%', verticalAlign: 'top', paddingRight: '16px' }}>
                <div style={{ fontWeight: 700, textDecoration: 'underline', marginBottom: '4px' }}>BANK DETAILS:</div>
                <div style={{ color: '#b91c1c' }}>
                  <div><strong>BANK NAME : KOTAK MAHINDRA BANK</strong></div>
                  <div><strong>ACCOUNT NO : 9999555595</strong></div>
                  <div><strong>IFSC CODE : KKBK0002621</strong></div>
                  <div><strong>BENEFICIARY NAME: PEENA HEAT ELEMENTS LLP</strong></div>
                  <div><strong>WITH NEW SINDHUBHAVAN BRANCH</strong></div>
                </div>
              </td>
              <td style={{ width: '50%', textAlign: 'center', verticalAlign: 'bottom', paddingTop: '32px' }}>
                <div style={{ fontWeight: 700, fontSize: '13px', marginBottom: '2px' }}>For Peena Heat Elements LLP</div>
                <div style={{ fontWeight: 600 }}>Authorised Signatory</div>
              </td>
            </tr>
          </tbody>
        </table>

        {po.notes && (
          <div style={{ marginTop: '10px', fontSize: '11px', color: '#555', borderTop: '1px solid #eee', paddingTop: '6px' }}>
            <strong>Notes:</strong> {po.notes}
          </div>
        )}
      </div>

      {/* ── Timeline (screen only) ── */}
      <div className="mt-6 card p-5 no-print">
        <h3 className="font-semibold text-gray-900 mb-3 text-sm">Timeline</h3>
        <div className="space-y-2 text-sm">
          <div className="flex items-center gap-2 text-gray-600">
            <div className="w-2 h-2 rounded-full bg-brand-600" />
            Created: {fmtDate(po.created_at)} by {po.created_by_name}
          </div>
          {po.sent_at && (
            <div className="flex items-center gap-2 text-blue-600">
              <div className="w-2 h-2 rounded-full bg-blue-500" />
              Sent: {fmtDate(po.sent_at)}
            </div>
          )}
          {po.approved_at && (
            <div className="flex items-center gap-2 text-green-600">
              <div className="w-2 h-2 rounded-full bg-green-500" />
              Approved: {fmtDate(po.approved_at)}
              {po.expected_delivery_date && <span className="text-gray-500 text-xs">· Expected delivery: {fmtDate(po.expected_delivery_date)}</span>}
            </div>
          )}
          {po.delivery_status && (
            <div className={`flex items-center gap-2`}>
              <div className="w-2 h-2 rounded-full bg-orange-400" />
              <span className="text-gray-700">Delivery status: </span>
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${deliveryStyle(po.delivery_status)}`}>
                {deliveryLabel(po.delivery_status)}
              </span>
            </div>
          )}
          {po.material_qc && (
            <div className="flex items-center gap-2 text-purple-600">
              <div className="w-2 h-2 rounded-full bg-purple-500" />
              Material QC approved: {fmtDate(po.material_qc.created_at)} by {po.material_qc.created_by_name}
            </div>
          )}
          {/* From the lines themselves: when goods came in, and when QC passed them. */}
          {(() => {
            const items = po.items || [];
            const live = items.filter(i => !i.short_closed);
            const rec = items.filter(i => i.received && i.received_at).map(i => i.received_at).sort();
            const qc = items.filter(i => ['approved', 'partial'].includes(i.qc_status) && i.qc_at).map(i => i.qc_at).sort();
            return (
              <>
                {rec.length > 0 && (
                  <div className="flex items-center gap-2 text-teal-600">
                    <div className="w-2 h-2 rounded-full bg-teal-500" />
                    Goods received: {fmtDateSpan(rec[0], rec[rec.length - 1])}{rec.length < live.length ? ` (${rec.length} of ${live.length} lines)` : ''}
                  </div>
                )}
                {qc.length > 0 && (
                  <div className="flex items-center gap-2 text-green-700">
                    <div className="w-2 h-2 rounded-full bg-green-500" />
                    QC approved: {fmtDateSpan(qc[0], qc[qc.length - 1])}{qc.length < live.length ? ` (${qc.length} of ${live.length} lines)` : ''}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* ── Payments (advances + bill payments; screen only) ── */}
      {canManagePO && (po.payments?.length > 0 || !['draft', 'rejected'].includes(po.status)) && (
        <div className="mt-6 card p-5 no-print">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2"><Wallet size={16} className="text-brand-500" /> Payments</h3>
            <button className="btn-secondary btn-sm" onClick={() => setShowAdvanceModal(true)}><Wallet size={13} /> Record Advance</button>
          </div>
          {po.payments?.length > 0 ? (
            <>
              <div className="flex gap-6 mb-3 text-sm">
                <div><span className="text-gray-400 text-xs uppercase tracking-wide">Paid (bank)</span><div className="font-bold text-green-700">₹{Number(po.paid_cleared || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div></div>
                <div><span className="text-gray-400 text-xs uppercase tracking-wide">Pending (unpaid bank)</span><div className="font-bold text-amber-700">₹{Number(po.paid_pending || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div></div>
              </div>
              <div className="divide-y divide-gray-100 border border-gray-100 rounded-xl overflow-hidden">
                {po.payments.map(p => (
                  <div key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <span className="font-medium text-gray-800">₹{Number(p.amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                      <span className="text-gray-500 ml-2 text-xs">{p.description}</span>
                      <span className="text-gray-400 ml-2 text-xs">· {fmtDate(p.entry_date)}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {p.payment_method === 'paid_bank' ? (
                        <span className="text-xs font-semibold text-green-700 bg-green-50 rounded-full px-2 py-0.5">Paid</span>
                      ) : p.payment_method === 'paid_external' ? (
                        <span className="text-xs font-semibold text-violet-700 bg-violet-50 rounded-full px-2 py-0.5" title="Paid by someone outside the business — no bank or cash balance moved">Paid — External</span>
                      ) : (
                        <>
                          <span className="text-xs font-semibold text-amber-700 bg-amber-50 rounded-full px-2 py-0.5">Unpaid Bank</span>
                          {user?.role === 'owner' && (
                            <button className="text-xs text-brand-600 hover:underline" onClick={() => markAdvancePaid(p)}>Mark Paid</button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-gray-400 mt-2">Advances and bill payments both count against this PO's payable — the balance in Payments Due is net of everything here.</p>
            </>
          ) : (
            <p className="text-gray-400 text-sm">No payments yet. Record an advance if the supplier needs paying before delivery.</p>
          )}
        </div>
      )}

      {/* ── Debit Notes (rejected material → supplier; screen only) ── */}
      {canManagePO && (po.debit_notes?.length > 0 || po.cancelled_bills?.length > 0) && (
        <div className="mt-6 card p-5 no-print">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2 mb-3">
            <FileText size={16} className="text-red-500" /> Debit Notes
            {po.debit_notes.some(d => d.status === 'pending') && (
              <span className="text-[10px] font-bold bg-red-100 text-red-700 rounded-full px-2 py-0.5">
                {po.debit_notes.filter(d => d.status === 'pending').length} to raise
              </span>
            )}
          </h3>
          <div className="space-y-3">
            {(po.debit_notes || []).map(dn => (
              <DebitNoteRow key={dn.id} poId={id} dn={dn} role={user?.role}
                photos={(po.items.find(i => i.id === dn.po_item_id)?.rejection_photos) || []}
                onDone={load} />
            ))}
          </div>
          {/* Bills replaced by a revised one — kept, marked CANCELLED (owner, 1 Jan 2027) */}
          {po.cancelled_bills?.length > 0 && (
            <div className="mt-4 border-t border-gray-100 pt-3">
              <div className="text-xs text-gray-500 uppercase tracking-wide mb-1.5">Cancelled bills</div>
              <div className="space-y-1">
                {po.cancelled_bills.map(b => (
                  <div key={b.id} className="text-sm flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-bold bg-red-100 text-red-700 rounded px-1.5 py-0.5">CANCELLED</span>
                    <a className="text-brand-600 hover:underline" href={`/uploads/${b.file_path}`} target="_blank" rel="noopener noreferrer">
                      {b.invoice_no ? `Bill ${b.invoice_no}` : 'Bill'} — {b.original_name || 'file'}
                    </a>
                    <span className="text-xs text-gray-500">replaced by {b.replaced_by_name || 'the revised bill'} · {fmtDate(b.cancelled_at)}{b.cancelled_by_name ? ` · ${b.cancelled_by_name}` : ''}{!b.marked ? ' · (could not be stamped — the original file)' : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Chat Panel (screen only) ── */}
      <div className="mt-6 card no-print overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center gap-2">
          <MessageSquare size={16} className="text-brand-500" />
          <h3 className="font-semibold text-gray-900 text-sm">Chat</h3>
        </div>
        <POChatPanel poId={id} currentUser={user} />
      </div>

      {/* ── Modals ── */}
      {showApproveModal && (
        <ApproveModal
          poId={id}
          defaultDate={po.expected_delivery_date || ''}
          onClose={() => setShowApproveModal(false)}
          onApproved={() => { setShowApproveModal(false); load(); }}
        />
      )}
      {showReceiveModal && (
        <ReceiveItemModal
          poId={id}
          items={po.items.filter(i => !i.received && !i.short_closed)}
          allItems={po.items}
          onClose={() => setShowReceiveModal(false)}
          onDone={() => { setShowReceiveModal(false); load(); }}
          onLinesChanged={load}
        />
      )}
      {/* Which bank paid this — asked here so the account's statement matches */}
      {payingAdvance && (
        <Modal open title="Mark as paid — from which bank?" onClose={() => setPayingAdvance(null)}>
          <div className="space-y-3">
            <p className="text-sm text-gray-600">
              ₹{Number(payingAdvance.amount).toLocaleString('en-IN')} — {po.supplier_name}
            </p>
            <label className="block text-sm">
              <span className="text-gray-600">Paid on</span>
              <input type="date" className="input mt-1" value={advancePaidOn} max={istTodayInput()}
                onChange={ev => setAdvancePaidOn(ev.target.value)} required />
            </label>
            {banks.length === 0 ? (
              <p className="text-sm text-red-600">No bank accounts set up yet.</p>
            ) : (
              <div className="space-y-2">
                {banks.map(b => (
                  <button key={b.id} type="button" className="btn-secondary w-full justify-center"
                    onClick={() => confirmAdvancePaid(payingAdvance, b.id)}>
                    Paid from {b.name}
                  </button>
                ))}
              </div>
            )}
            <p className="text-[11px] text-gray-400">This reduces that account's balance.</p>
          </div>
        </Modal>
      )}
      {showAdvanceModal && (
        <AdvanceModal
          poId={id}
          poNumber={po.po_number}
          supplier={po.supplier_name}
          onClose={() => setShowAdvanceModal(false)}
          onSaved={() => { setShowAdvanceModal(false); load(); }}
        />
      )}
    </div>
  );
}

// Record an advance against a PO (before goods arrive). Logs an Unpaid-Bank
// entry linked to the PO; the owner marks it Paid to deduct the bank.
function AdvanceModal({ poId, poNumber, supplier, onClose, onSaved }) {
  const [amount, setAmount] = useState('');
  const [entryDate, setEntryDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (!(parseFloat(amount) > 0)) return setError('Enter a valid advance amount.');
    setSaving(true);
    try {
      await api.post(`/purchase-orders/${poId}/advance`, { amount, entry_date: entryDate, note });
      onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to record advance');
      setSaving(false);
    }
  };

  return (
    <Modal open title={`Record Advance — ${poNumber}`} onClose={onClose} size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-xs text-gray-500">
          Logs an <b>Unpaid Bank</b> entry to the Account Statement (Paid To: {supplier}). The owner marks it Paid to deduct the bank. It auto-nets against this PO's payable once goods are received.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Advance Amount (₹) <span className="text-red-500">*</span></label>
            <input className="input" type="number" min="0.01" step="any" value={amount} onChange={e => { setAmount(e.target.value); setError(''); }} required />
          </div>
          <div>
            <label className="label">Date <span className="text-red-500">*</span></label>
            <input className="input" type="date" value={entryDate} onChange={e => setEntryDate(e.target.value)} required />
          </div>
        </div>
        <div>
          <label className="label">Note <span className="text-gray-400 font-normal">(optional)</span></label>
          <input className="input" placeholder="e.g. 50% advance as per supplier terms" value={note} onChange={e => setNote(e.target.value)} />
        </div>
        {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}
        <div className="flex gap-3 pt-1">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={saving}>{saving ? 'Saving…' : 'Record Advance'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Receive a single item: pick it from the dropdown of not-yet-received items and
// attach that item's invoice (mandatory). The item then goes to QC.
function ReceiveItemModal({ poId, items: rawItems, allItems = [], onClose, onDone, onLinesChanged }) {
  // Several items usually arrive on one vehicle with one invoice, so the
  // delivery is ticked off as a whole. Whatever is selected is received, and
  // the transport bill splits across exactly those items by material value.
  const [selected, setSelected] = useState(() => (rawItems[0] ? { [rawItems[0].id]: true } : {}));
  // How much of each ticked item actually arrived — blank means the full
  // ordered quantity. A short quantity leaves the balance open on the PO.
  const [qtyIn, setQtyIn] = useState({});
  const [file, setFile] = useState(null);
  const [transportCost, setTransportCost] = useState('');
  const [transportPaidTo, setTransportPaidTo] = useState('');
  const [localCost, setLocalCost] = useState('');
  const [localPaidTo, setLocalPaidTo] = useState('');
  const [otherCost, setOtherCost] = useState('');
  const [otherReason, setOtherReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  // The supplier's bill, read from the invoice the moment it is attached
  // (owner, 2 Oct 2026). Accounts checks every figure against the paper bill
  // and corrects it here; what is saved is what they confirm. The PO and the
  // payment then follow the bill; QC's count goes to stock.
  const [reading, setReading] = useState(false);
  const [bill, setBill] = useState(null);           // the reader's reply
  const [billLines, setBillLines] = useState({});   // itemId → { qty, rate }
  const [invNo, setInvNo] = useState('');
  const [invDate, setInvDate] = useState('');
  const [pf, setPf] = useState('');
  const [gst, setGst] = useState('');

  // Arrived quantities a previous read filled in — cleared when the file changes
  const [prefilled, setPrefilled] = useState({});
  // A line whose bill is in another unit from the PO (kg on the bill, feet on
  // the PO) — accounts can correct the PO line's unit right here, before
  // receiving (owner, 3 Oct 2026). unitFixed holds the corrected units.
  const [unitMismatch, setUnitMismatch] = useState([]);   // [{ id, description, billUnit, poUnit, qty, rate }]
  const [unitFixed, setUnitFixed] = useState({});          // itemId → { unit, qty, rate } now on the PO line
  const [fixingUnit, setFixingUnit] = useState(null);
  // The lines as they now stand on the PO, corrections included.
  const items = rawItems.map(i => (unitFixed[i.id] ? { ...i, ...unitFixed[i.id] } : i));
  const unitOf = (ci) => unitFixed[ci.id]?.unit || ci.unit;

  const readBill = async (f) => {
    setBill(null); setBillLines({}); setInvNo(''); setInvDate(''); setPf(''); setGst(''); setUnitMismatch([]);
    // A new file: undo what the last read filled in (ticks stay as accounts left them)
    setQtyIn(p => { const s = { ...p }; for (const [id, v] of Object.entries(prefilled)) if (s[id] === v) delete s[id]; return s; });
    setPrefilled({});
    if (!f) return;
    setReading(true);
    try {
      const fd = new FormData();
      fd.append('invoice', f);
      const { data } = await uploadApi.post(`/purchase-orders/${poId}/read-invoice`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setBill(data);
      if (data?.readable) {
        const pos = (v) => (v != null && Number(v) >= 0 ? String(v) : '');
        setInvNo(data.invoice_no || ''); setInvDate(/^\d{4}-\d{2}-\d{2}$/.test(data.invoice_date || '') ? data.invoice_date : '');
        setPf(pos(data.packaging_forwarding));
        setGst(data.gst_percent != null && data.gst_percent >= 0 && data.gst_percent <= 28 ? String(data.gst_percent) : '');
        const next = {};
        const mism = [];
        for (const l of data.lines || []) {
          const po = items.find(i => String(i.id) === String(l.po_item_id));
          // A bill in another unit (kg against a PO in feet) is not filled in:
          // either the PO line's unit is corrected below, or accounts enters
          // the PO-unit figure themselves.
          const okUnit = sameUnit(l.unit_on_invoice, po ? unitOf(po) : null);
          if (!okUnit && po) {
            // Were the PO's figures already in the bill's unit (only the unit
            // word was wrong)? Then keep them; otherwise start from the bill's.
            const br = Number(l.rate), pr = Number(po.rate);
            const figuresFit = br > 0 && pr > 0 && Math.abs(pr - br) / br <= 0.25;
            mism.push({ id: po.id, description: po.description, billUnit: String(l.unit_on_invoice || '').trim(),
              poUnit: unitOf(po), poQty: po.qty, poRate: po.rate, qty: pos(l.billed_qty), rate: pos(l.rate),
              newQty: figuresFit ? String(po.qty) : pos(l.billed_qty), newRate: figuresFit ? String(po.rate) : pos(l.rate) });
          }
          next[l.po_item_id] = { qty: okUnit ? pos(l.billed_qty) : '', rate: okUnit ? pos(l.rate) : '' };
        }
        setUnitMismatch(mism);
        setBillLines(next);
        // Tick the lines the bill covers and start "arrived" at the billed qty
        // — accounts changes it if the count differs.
        setSelected(p => { const s = { ...p }; for (const id of Object.keys(next)) s[id] = true; return s; });
        const filled = {};
        setQtyIn(p => { const s = { ...p }; for (const [id, v] of Object.entries(next)) if ((s[id] === undefined || s[id] === '') && v.qty) { s[id] = v.qty; filled[id] = v.qty; } return s; });
        setPrefilled(filled);
      }
    } catch (e) {
      setBill({ readable: false, notes: e.response?.data?.error || 'The invoice could not be read — type the figures from the bill.' });
    } finally { setReading(false); }
  };
  const setBillLine = (id, k) => (e) => setBillLines(p => ({ ...p, [id]: { ...(p[id] || { qty: '', rate: '' }), [k]: e.target.value } }));
  // Change the PO line to the bill's unit, then take the bill's figures as read.
  const setMism = (id, k) => (e) => setUnitMismatch(list => list.map(x => x.id === id ? { ...x, [k]: e.target.value } : x));
  const fixUnit = async (m) => {
    setFixingUnit(m.id); setError('');
    try {
      await api.put(`/purchase-orders/${poId}/items/${m.id}/unit`, { unit: m.billUnit, qty: m.newQty, rate: m.newRate });
      const nq = Number(m.newQty), nr = Number(m.newRate);
      setUnitFixed(p => ({ ...p, [m.id]: { unit: m.billUnit, qty: nq, rate: nr, amount: Math.round(nq * nr * 100) / 100 } }));
      setBillLines(p => ({ ...p, [m.id]: { qty: m.qty, rate: m.rate } }));
      // Anything typed as "arrived" was in the old unit — start it again from
      // the bill, and let a later file change clear it like any other prefill.
      setQtyIn(p => { const s = { ...p }; if (m.qty) s[m.id] = m.qty; else delete s[m.id]; return s; });
      if (m.qty) setPrefilled(p => ({ ...p, [m.id]: m.qty }));
      setUnitMismatch(list => list.filter(x => x.id !== m.id));
      onLinesChanged?.();   // the PO page shows the corrected line even if this is cancelled
    } catch (e) {
      setError(e.response?.data?.error || 'Could not change the unit');
    } finally { setFixingUnit(null); }
  };

  // The transport bill splits across exactly what was received in this delivery.
  const coveredList = items.filter(i => selected[i.id]);
  const toggle = (id) => setSelected(p => ({ ...p, [id]: !p[id] }));
  const allOn = items.length > 0 && items.every(i => selected[i.id]);
  // Freight already recorded on this PO (an earlier receive) — remind accounts
  // so the same bill isn't entered twice.
  const priorFreight = allItems.filter(i => Number(i.receive_transport_cost) > 0);
  const hasTransportInput = Number(transportCost) > 0 || Number(localCost) > 0;
  // Live share preview — mirrors the server exactly, including giving the LAST
  // item the remainder so the shares add up to the bill to the paisa.
  const sharesOf = (total) => {
    const base = coveredList.reduce((s, c) => s + (Number(c.amount) || 0), 0);
    let acc = 0;
    return coveredList.map((c, i) => {
      if (i === coveredList.length - 1) return Math.round((total - acc) * 100) / 100;
      const sh = Math.round((base > 0 ? total * (Number(c.amount) || 0) / base : total / coveredList.length) * 100) / 100;
      acc += sh;
      return sh;
    });
  };
  const tShares = Number(transportCost) > 0 ? sharesOf(Number(transportCost)) : [];
  const lShares = Number(localCost) > 0 ? sharesOf(Number(localCost)) : [];

  const submit = async () => {
    if (!coveredList.length) return setError('Tick the item(s) that were received');
    for (const it of coveredList) {
      const got = qtyIn[it.id] === undefined || qtyIn[it.id] === '' ? Number(it.qty) : Number(qtyIn[it.id]);
      if (!(got > 0)) return setError(`Enter how much of "${it.description}" arrived`);
      // Over-receipt is allowed — it parks for the owner's approval.
    }
    if (!file) return setError('Attach the invoice received with this delivery');
    for (const it of coveredList) {
      // Compulsory: a blank used to mean "all of it", which quietly recorded a
      // full delivery for a short one. Over-receipt parks for owner approval.
      const raw = qtyIn[it.id];
      if (raw === undefined || String(raw).trim() === '') {
        return setError(`Enter the quantity received for "${it.description}" — type ${it.qty} if all of it came`);
      }
      if (!(Number(raw) > 0)) return setError(`Quantity received for "${it.description}" must be more than 0`);
    }
    if (Number(otherCost) > 0 && !otherReason.trim()) return setError('Please add a reason for the other cost');
    if (Number(transportCost) > 0 && !transportPaidTo.trim()) return setError('Enter the main-vehicle transporter name');
    if (Number(localCost) > 0 && !localPaidTo.trim()) return setError('Enter the local transporter name');
    setSaving(true); setError('');
    // Each item is received in turn. The transport and other costs ride on the
    // FIRST call only — the server posts that bill once to the Account
    // Statement and splits it by value across every item listed as covered, so
    // sending it again would double-charge.
    const done = [];
    try {
      for (const [idx, it] of coveredList.entries()) {
        setProgress(`Receiving ${idx + 1} of ${coveredList.length} — ${it.description}…`);
        const fd = new FormData();
        fd.append('invoice', file);
        fd.append('received_qty', qtyIn[it.id]);
        // The bill's figures for this line, as checked by accounts
        const bl = billLines[it.id] || {};
        if (bl.qty !== undefined && String(bl.qty).trim() !== '') fd.append('billed_qty', bl.qty);
        if (bl.rate !== undefined && String(bl.rate).trim() !== '') fd.append('billed_rate', bl.rate);
        if (invNo.trim()) fd.append('invoice_no', invNo.trim());
        if (invDate) fd.append('invoice_date', invDate);
        // The bill's P&F and GST go with EVERY item of this delivery — the
        // server counts one P&F per invoice, so this never doubles it. When a
        // bill is being entered, a blank P&F means the bill has none (₹0) —
        // the payment follows the bill, not the PO's estimate.
        if (bill) {
          fd.append('packaging_forwarding', String(pf).trim() === '' ? '0' : pf);
          if (String(gst).trim() !== '') fd.append('gst_percent', gst);
        }
        if (idx === 0) {
          if (transportCost) fd.append('transport_cost', transportCost);
          if (transportPaidTo) fd.append('transport_paid_to', transportPaidTo);
          if (localCost) fd.append('local_transport_cost', localCost);
          if (localPaidTo) fd.append('local_transport_paid_to', localPaidTo);
          if (hasTransportInput) fd.append('transport_covered_item_ids', JSON.stringify(coveredList.map(i => i.id)));
          if (otherCost) fd.append('other_cost', otherCost);
          if (otherReason) fd.append('other_cost_reason', otherReason);
        }
        await uploadApi.post(`/purchase-orders/${poId}/items/${it.id}/receive`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        done.push(it.description);
      }
      onDone();
    } catch (e) {
      // Say plainly what did land, so nothing is entered twice on a retry.
      const failed = e.response?.data?.error || 'Failed';
      setError(done.length
        ? `${failed}. Already received: ${done.join(', ')} — the transport bill was posted with them, so leave the transport fields blank when you retry the rest.`
        : failed);
      setSaving(false); setProgress('');
    }
  };
  return (
    <Modal open title="Receive an Item" onClose={onClose} size="md">
      <div className="space-y-4">
        {items.length === 0 ? (
          <p className="text-sm text-gray-500">All items on this PO have already been received.</p>
        ) : (
          <>
            <div>
              <label className="label flex items-center justify-between">
                <span>Items received <span className="text-red-500">*</span></span>
                {items.length > 1 && (
                  <button type="button" className="text-xs text-brand-600 hover:underline"
                    onClick={() => setSelected(allOn ? {} : Object.fromEntries(items.map(i => [i.id, true])))}>
                    {allOn ? 'Clear all' : 'Select all'}
                  </button>
                )}
              </label>
              <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 bg-white max-h-48 overflow-y-auto">
                {items.map(i => {
                  const got = qtyIn[i.id] === undefined || qtyIn[i.id] === '' ? Number(i.qty) : Number(qtyIn[i.id]);
                  // Weighed lines: within 0.5% of the order is scale noise (as the server rules).
                  // A balance only opens for what was neither billed nor sent.
                  const allow = weighAllowance(i.unit, i.qty);
                  const billedQ = billLines[i.id]?.qty !== undefined && billLines[i.id]?.qty !== '' ? Number(billLines[i.id].qty) : 0;
                  const coveredQ = Math.max(got, billedQ);
                  const withinAllow = got > 0 && Math.abs(coveredQ - Number(i.qty)) > 1e-9 && Math.abs(coveredQ - Number(i.qty)) <= allow + 1e-9 && got <= Number(i.qty) + allow + 1e-9;
                  const short = selected[i.id] && got > 0 && coveredQ < Number(i.qty) - allow - 1e-9;
                  return (
                    <div key={i.id} className="px-3 py-2 text-sm hover:bg-gray-50">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={!!selected[i.id]} onChange={() => toggle(i.id)} />
                        <span className="flex-1">{i.description} <span className="text-gray-400">· ordered {i.qty}</span></span>
                        <span className="text-xs text-gray-500">₹{Number(i.amount || 0).toLocaleString('en-IN')}</span>
                      </label>
                      {selected[i.id] && (
                        <div className="flex items-center gap-2 mt-1.5 ml-6">
                          <span className="text-xs text-gray-500">Qty received <span className="text-red-500">*</span></span>
                          <input className="input py-1 text-xs w-28" type="number" step="any" min="0" max={i.qty}
                            value={qtyIn[i.id] ?? ''} placeholder={String(i.qty)}
                            onChange={e => setQtyIn(p => ({ ...p, [i.id]: e.target.value }))} />
                          {short && (
                            <span className="text-[11px] text-amber-700">
                              {Math.round((Number(i.qty) - coveredQ) * 1e6) / 1e6} stays open as a balance line
                            </span>
                          )}
                          {got > Number(i.qty) + allow + 1e-9 && (
                            <span className="text-[11px] text-amber-700">
                              {Math.round((got - Number(i.qty)) * 1e6) / 1e6} more than ordered — needs owner approval before QC
                            </span>
                          )}
                          {selected[i.id] && withinAllow && (
                            <span className="text-[11px] text-teal-700">within the 0.5% weighing allowance — nothing left open, no approval needed</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="text-[11px] text-gray-500 mt-1">
                Tick everything that came in this delivery — {coveredList.length || 'no'} of {items.length} selected.
              </p>
            </div>
            <div>
              <label className="label">Invoice received with this delivery <span className="text-red-500">*</span></label>
              <FileUpload onFile={(f) => { setFile(f); readBill(f); }} accept=".pdf,.jpg,.jpeg,.png" label="Select invoice (PDF or image)" />
              {reading && <p className="text-xs text-gray-500 mt-1.5 flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" /> Reading the invoice…</p>}
            </div>
            {/* What the bill says — check every figure against the paper, correct here.
                The PO and the payment follow these; QC's count goes to stock. */}
            {bill && !reading && (
              <div className={`rounded-xl border p-3 space-y-2.5 ${bill.readable ? 'border-brand-200 bg-brand-50/40' : 'border-amber-200 bg-amber-50'}`}>
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-semibold text-gray-800">
                    {bill.readable ? 'From the invoice — check against the bill before saving' : 'Could not read the invoice — type the figures from the bill'}
                  </p>
                  {bill.readable && bill.confidence && bill.confidence !== 'high' && (
                    <span className="text-[10px] font-semibold uppercase rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">check carefully</span>
                  )}
                </div>
                {/* One file, several bills (owner, 23 Dec 2026: P PHE 41's
                    page 2 was a second bill and was missed). Only the first
                    bill is filled in below — the rest are received separately. */}
                {bill.readable && (bill.other_invoices || []).length > 0 && (
                  <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 space-y-1">
                    <p className="font-semibold">
                      This file has {(bill.other_invoices || []).length + 1} bills — only {bill.invoice_no || 'the first'} is filled in below.
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {(bill.other_invoices || []).map((o, i) => {
                        const lineNames = (o.po_item_ids || []).map(id => items.find(x => x.id === id)?.description).filter(Boolean);
                        return (
                          <li key={i}>
                            <b>{o.invoice_no || 'another bill'}</b>{o.invoice_date ? ` of ${fmtDate(o.invoice_date)}` : ''}
                            {o.grand_total != null ? ` — ₹${Number(o.grand_total).toLocaleString('en-IN')} with GST` : ''}
                            {o.summary ? ` (${o.summary})` : ''}{lineNames.length ? ` · for ${lineNames.join(', ')}` : ''}
                          </li>
                        );
                      })}
                    </ul>
                    <p>
                      Save only {bill.invoice_no || 'this bill'}'s quantities now — enter what arrived on <b>this</b> bill, so the rest stays open as a balance.
                      Then receive again with the same file for each other bill, typing its number, date and figures.
                    </p>
                  </div>
                )}
                {bill.notes && <p className="text-[11px] text-gray-600 whitespace-pre-wrap">{bill.notes}</p>}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="label">Invoice no.</label>
                    <input className="input py-1 text-sm" value={invNo} onChange={e => setInvNo(e.target.value)} placeholder="as printed" />
                  </div>
                  <div>
                    <label className="label">Invoice date</label>
                    <input className="input py-1 text-sm" type="date" value={invDate} onChange={e => setInvDate(e.target.value)} />
                  </div>
                  <div>
                    <label className="label">Packaging &amp; forwarding on this bill <span className="text-gray-400 font-normal">(₹)</span></label>
                    <input className="input py-1 text-sm" type="number" step="any" min="0" value={pf} onChange={e => setPf(e.target.value)} placeholder="0 if none on the bill" />
                  </div>
                  <div>
                    <label className="label">GST %</label>
                    <input className="input py-1 text-sm" type="number" step="any" min="0" max="28" value={gst} onChange={e => setGst(e.target.value)} placeholder="e.g. 18" />
                  </div>
                </div>
                {unitMismatch.length > 0 && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 space-y-1.5">
                    {unitMismatch.map(m => (
                      <div key={m.id} className="text-xs text-amber-900 space-y-1">
                        <div><b>{m.description}</b>: the bill is in <b>{m.billUnit}</b>, the PO line is <b>{m.poQty} {m.poUnit} @ ₹{m.poRate}</b>.</div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>Change the PO line to: ordered</span>
                          <input className="input py-0.5 px-1.5 text-xs w-20" type="number" step="any" min="0" value={m.newQty} onChange={setMism(m.id, 'newQty')} />
                          <span>{m.billUnit} @ ₹</span>
                          <input className="input py-0.5 px-1.5 text-xs w-20" type="number" step="any" min="0" value={m.newRate} onChange={setMism(m.id, 'newRate')} />
                          <button type="button" className="btn-secondary py-0.5 px-2 text-xs" disabled={fixingUnit === m.id || !(Number(m.newQty) > 0) || m.newRate === ''} onClick={() => fixUnit(m)}>
                            {fixingUnit === m.id ? 'Changing…' : 'Change'}
                          </button>
                          <span className="text-amber-700">— or type the billed qty in {m.poUnit} below.</span>
                        </div>
                      </div>
                    ))}
                    <p className="text-[11px] text-amber-700">Only the PO line's unit changes — the item keeps its own unit, and stock still comes in in it (QC enters the conversion).</p>
                  </div>
                )}
                {coveredList.length > 0 && (
                  <div className="border border-gray-100 rounded-lg bg-white divide-y divide-gray-100">
                    {coveredList.map(ci => {
                      const bl = billLines[ci.id] || { qty: '', rate: '' };
                      const arrived = qtyIn[ci.id] === undefined || qtyIn[ci.id] === '' ? null : Number(qtyIn[ci.id]);
                      const bq = bl.qty === '' ? null : Number(bl.qty);
                      const br = bl.rate === '' ? null : Number(bl.rate);
                      return (
                        <div key={ci.id} className="px-2.5 py-2 text-xs">
                          <div className="font-medium text-gray-800 truncate">{ci.description} <span className="text-gray-400 font-normal">· PO {ci.qty} {unitOf(ci) || ''} @ ₹{ci.rate}</span></div>
                          <div className="flex items-center gap-2 mt-1 flex-wrap">
                            <span className="text-gray-500">Billed qty</span>
                            <input className="input py-0.5 px-1.5 text-xs w-24" type="number" step="any" min="0" value={bl.qty} onChange={setBillLine(ci.id, 'qty')} placeholder={unitOf(ci) || 'qty'} />
                            <span className="text-gray-500">@ ₹</span>
                            <input className="input py-0.5 px-1.5 text-xs w-20" type="number" step="any" min="0" value={bl.rate} onChange={setBillLine(ci.id, 'rate')} placeholder={String(ci.rate)} />
                            {br != null && Math.abs(br - Number(ci.rate)) > 1e-9 && (
                              <span className={br > Number(ci.rate) ? 'text-red-600' : 'text-emerald-700'}>rate {br > Number(ci.rate) ? 'above' : 'below'} the PO — the PO will follow the bill</span>
                            )}
                            {bq != null && arrived != null && Math.abs(bq - arrived) > 1e-9 && Math.abs(bq - arrived) <= weighAllowance(unitOf(ci), bq) + 1e-9 && (
                              <span className="text-teal-700">billed {bq}, arrived {arrived} — within the 0.5% weighing allowance: the bill is paid as it stands, no debit note</span>
                            )}
                            {bq != null && arrived != null && Math.abs(bq - arrived) > weighAllowance(unitOf(ci), bq) + 1e-9 && (
                              <span className="text-amber-700">billed {bq}, arrived {arrived} — {bq > arrived
                                ? 'short against the bill: a debit note opens at QC. If the rest is coming later, set billed to what came now and receive the rest against the same invoice when it arrives.'
                                : 'extra: goes to stock at no cost'}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <p className="text-[11px] text-gray-500">Billed qty = what the bill charges for <b>this delivery</b>, in the PO's unit. Leave a figure blank if it is not on the bill. The PO and the payment follow these figures; QC's count goes to stock.</p>
              </div>
            )}
            <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3 space-y-3">
              <p className="text-xs text-gray-500">
                Enter the <b>whole bill</b> once — tick below which items it covered and it splits across them by value for landed cost. Posts once to the Account Statement: main freight → <b>Unpaid Bank</b> (owner pays &amp; is notified), local → <b>Cash in Hand</b>.
              </p>
              {priorFreight.length > 0 && (
                <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                  Freight already recorded on this PO: {priorFreight.map(i => `${i.description} ₹${Number(i.receive_transport_cost).toLocaleString('en-IN')}`).join(' · ')}. Leave blank unless this item came on a <b>separate</b> vehicle/bill.
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Main vehicle transport <span className="text-gray-400 font-normal">(₹)</span></label>
                  <input className="input" type="number" step="any" min="0" value={transportCost} onChange={e => setTransportCost(e.target.value)} placeholder="0.00" />
                </div>
                <div>
                  <label className="label">Transporter {Number(transportCost) > 0 && <span className="text-red-500">*</span>}</label>
                  <input className="input" value={transportPaidTo} onChange={e => setTransportPaidTo(e.target.value)} placeholder="Freight agency / vehicle owner" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Local transport, dock → unit <span className="text-gray-400 font-normal">(₹)</span></label>
                  <input className="input" type="number" step="any" min="0" value={localCost} onChange={e => setLocalCost(e.target.value)} placeholder="0.00" />
                </div>
                <div>
                  <label className="label">Transporter {Number(localCost) > 0 && <span className="text-red-500">*</span>}</label>
                  <input className="input" value={localPaidTo} onChange={e => setLocalPaidTo(e.target.value)} placeholder="Local tempo / porter" />
                </div>
              </div>
              {/* The bill splits across whatever was ticked as received above,
                  by material value — same rule the server applies. */}
              {hasTransportInput && coveredList.length > 0 && (
                <div className="border border-gray-100 rounded-lg bg-white p-2">
                  <p className="text-[11px] text-gray-500 mb-1">
                    Splits across the {coveredList.length} item{coveredList.length > 1 ? 's' : ''} ticked above, by value:
                  </p>
                  {coveredList.map((ci, i) => (
                    <div key={ci.id} className="flex items-center justify-between text-xs px-1 py-0.5">
                      <span className="text-gray-700 truncate">{ci.description}</span>
                      <span className="text-gray-500 flex-shrink-0 ml-2">
                        ₹{((tShares[i] || 0) + (lShares[i] || 0)).toLocaleString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Other cost <span className="text-gray-400 font-normal">(₹, optional)</span></label>
                <input className="input" type="number" step="any" min="0" value={otherCost} onChange={e => setOtherCost(e.target.value)} placeholder="0.00" />
              </div>
              <div>
                <label className="label">Reason {Number(otherCost) > 0 && <span className="text-red-500">*</span>}</label>
                <input className="input" value={otherReason} onChange={e => setOtherReason(e.target.value)} placeholder="e.g. unloading, packing" />
              </div>
            </div>
            {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}
            <div className="flex gap-3">
              <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
              <button className="btn-primary flex-1" disabled={saving || reading} onClick={submit} title={reading ? "Wait — the invoice is still being read" : undefined}>
                {saving ? 'Saving…' : 'Receive & Send to QC'}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// One PO item's QC: material image + weight of 10 pcs (both mandatory to approve).

// Suppliers routinely revise packaging & forwarding between order and delivery.
// Purchase can correct it here without reopening the whole PO — but only while
// nothing has been received; after that the PO's value is settled.
function PackagingForwarding({ po, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(Number(po.transport_charges) || 0));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setSaving(true); setError('');
    try {
      await api.put(`/purchase-orders/${po.id}/packaging-forwarding`, { transport_charges: Number(value) });
      setEditing(false);
      await onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update');
    } finally { setSaving(false); }
  };

  return (
    <div className="card p-4 mb-5 no-print">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold text-gray-900">Packaging &amp; Forwarding</div>
          <div className="text-xs text-gray-400">
            Editable until the first item is received. Changing it updates the PO total.
          </div>
        </div>
        {editing ? (
          <div className="flex items-center gap-2">
            <input className="input w-32 text-right" type="number" step="0.01" min="0" autoFocus
              value={value} onChange={e => setValue(e.target.value)} />
            <button className="btn-primary btn-sm" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button className="btn-secondary btn-sm" onClick={() => { setEditing(false); setValue(String(Number(po.transport_charges) || 0)); setError(''); }}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-lg font-semibold text-gray-900">
              ₹{Number(po.transport_charges || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>Edit</button>
          </div>
        )}
      </div>
      {error && <p className="text-red-600 text-xs mt-2">{error}</p>}
    </div>
  );
}

// A packaging charge the supplier adds WITHOUT GST (owner, 16 Oct 2026): added
// to the PO total after GST and owed in full. Editable even after the PO is
// received — it is a billing figure, not part of any item's cost.
// Adjustment lines (owner, 18 Nov 2026): earlier costs that were to be borne by
// the other party, settled on this PO. + we pay the supplier more, − we pay less.
// After GST (no tax), no change to any item's cost, owed with the first delivery.
// A draft sets them on the PO form; once sent they are added / removed here.
function PoAdjustments({ po, onSaved }) {
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ sign: '+', amount: '', reason: '', ref_po_id: '' });
  const [supplierPos, setSupplierPos] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const list = po.adjustments || [];
  const editable = !['draft', 'rejected'].includes(po.status);
  useEffect(() => {
    if (!adding) return;
    api.get('/purchase-orders').then(r => setSupplierPos((r.data || [])
      .filter(p => p.supplier_id === po.supplier_id && p.id !== po.id).map(p => ({ id: p.id, po_number: p.po_number })))).catch(() => {});
  }, [adding, po.id, po.supplier_id]);
  if (!editable && !list.length) return null;   // a draft with none: set them on the PO form
  const inr = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const add = async () => {
    const amt = parseFloat(f.amount);
    if (!(amt > 0)) return setError('Enter an amount more than 0, and choose + or − for which way it goes');
    if (!f.reason.trim()) return setError('Give the reason for this adjustment');
    setSaving(true); setError('');
    try {
      await api.post(`/purchase-orders/${po.id}/adjustments`, {
        amount: (f.sign === '-' ? -1 : 1) * amt, reason: f.reason.trim(), ref_po_id: f.ref_po_id ? Number(f.ref_po_id) : null });
      setAdding(false); setF({ sign: '+', amount: '', reason: '', ref_po_id: '' });
      await onSaved();
    } catch (err) { setError(err.response?.data?.error || 'Failed to add the adjustment'); }
    finally { setSaving(false); }
  };
  const remove = async (a) => {
    if (!window.confirm(`Remove the adjustment ${Number(a.amount) < 0 ? '−' : '+'}₹${inr(Math.abs(Number(a.amount)))} (${a.reason}) from ${po.po_number}?`)) return;
    setError('');
    try { await api.delete(`/purchase-orders/${po.id}/adjustments/${a.id}`); await onSaved(); }
    catch (err) { setError(err.response?.data?.error || 'Failed to remove the adjustment'); }
  };
  return (
    <div className="card p-4 mb-5 no-print">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold text-gray-900">Adjustments</div>
          <div className="text-xs text-gray-400">
            Earlier costs to be borne by the other party: + we pay the supplier more, − we pay less. Added after GST (no tax), item costs unchanged, owed with the first delivery.
            {!editable && ' Change a draft\'s adjustments on the PO form.'}
          </div>
        </div>
        {editable && !adding && (
          <button className="btn-secondary btn-sm" onClick={() => { setAdding(true); setError(''); }}><Plus size={14} /> Add adjustment</button>
        )}
      </div>
      {list.length > 0 && (
        <ul className="mt-3 divide-y divide-gray-100 text-sm">
          {list.map(a => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="text-gray-800">{a.reason}{a.ref_po_number && <span className="text-gray-400"> · re {a.ref_po_number}</span>}</div>
                <div className="text-xs text-gray-400">{a.created_by_name || '—'} · {fmtDate(a.created_at)}</div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className={`font-semibold tabular-nums ${Number(a.amount) < 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {Number(a.amount) < 0 ? '−' : '+'}₹{inr(Math.abs(Number(a.amount)))}
                </span>
                {editable && (
                  <button className="text-red-400 hover:text-red-600 p-1" onClick={() => remove(a)} aria-label="Remove adjustment"><Trash2 size={14} /></button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select className="input w-24 text-sm" value={f.sign} onChange={e => setF({ ...f, sign: e.target.value })} aria-label="Add or take off">
            <option value="+">+ add</option>
            <option value="-">− less</option>
          </select>
          <div className="flex items-center gap-1">
            <span className="text-sm text-gray-500">₹</span>
            <input className="input w-28 text-right text-sm" type="number" step="0.01" min="0" autoFocus placeholder="0.00"
              value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} aria-label="Adjustment amount" />
          </div>
          <input className="input flex-1 min-w-[12rem] text-sm" maxLength={300} placeholder="Reason, e.g. transport paid by supplier on an earlier order"
            value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} aria-label="Adjustment reason" />
          <select className="input w-40 text-sm" value={f.ref_po_id} onChange={e => setF({ ...f, ref_po_id: e.target.value })} aria-label="Earlier PO">
            <option value="">Earlier PO (optional)</option>
            {supplierPos.map(p => <option key={p.id} value={p.id}>{p.po_number}</option>)}
          </select>
          <button className="btn-primary btn-sm" onClick={add} disabled={saving}>{saving ? 'Saving…' : 'Add'}</button>
          <button className="btn-secondary btn-sm" onClick={() => { setAdding(false); setError(''); }}>Cancel</button>
        </div>
      )}
      {error && <p className="text-red-600 text-xs mt-2">{error}</p>}
    </div>
  );
}

function PackagingNoGst({ po, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(Number(po.packaging_no_gst) || 0));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  if (['draft', 'rejected'].includes(po.status)) return null;  // set on the form for a draft
  const save = async () => {
    setSaving(true); setError('');
    try {
      await api.put(`/purchase-orders/${po.id}/packaging-no-gst`, { packaging_no_gst: Number(value) });
      setEditing(false);
      await onSaved();
    } catch (err) { setError(err.response?.data?.error || 'Failed to update'); }
    finally { setSaving(false); }
  };
  return (
    <div className="card p-4 mb-5 no-print">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold text-gray-900">Packaging (no GST)</div>
          <div className="text-xs text-gray-400">Added to the total after GST — no tax on it. Can be set after the PO is received.</div>
        </div>
        {editing ? (
          <div className="flex items-center gap-2">
            <input className="input w-32 text-right" type="number" step="0.01" min="0" autoFocus
              value={value} onChange={e => setValue(e.target.value)} />
            <button className="btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button className="btn-secondary btn-sm" onClick={() => { setEditing(false); setValue(String(Number(po.packaging_no_gst) || 0)); setError(''); }}>Cancel</button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-lg font-semibold text-gray-900">₹{Number(po.packaging_no_gst || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>Edit</button>
          </div>
        )}
      </div>
      {error && <p className="text-red-600 text-xs mt-2">{error}</p>}
    </div>
  );
}

// What Claude read from the QC report photo: how the quantity was worked out,
// and everything to look at before approving (owner, 1 Jan 2027).
function QcReportReadout({ data }) {
  const read = data?.read || {}, pr = data?.proposal || {};
  const flags = pr.flags || [], info = pr.info || [];
  if (!read.readable) {
    return <p className="text-xs text-red-600 mt-1.5">{flags[0] || read.notes || 'The report could not be read — fill the QC in by hand.'}</p>;
  }
  return (
    <div className="mt-1.5 space-y-1">
      {pr.observations && <p className="text-[11px] text-gray-700"><b>Read:</b> {pr.observations.replace(/^QC report: /, '')}</p>}
      {info.map((t, i) => <p key={i} className="text-[11px] text-teal-700">{t}</p>)}
      {flags.length > 0 ? (
        <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
          <b>Look at before approving:</b>
          <ul className="list-disc pl-4">{flags.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </div>
      ) : <p className="text-[11px] text-green-700">Nothing on the report differs from this PO line.</p>}
      <p className="text-[10px] text-gray-400">Filled in below from the report — change anything that is wrong before you approve.</p>
    </div>
  );
}

// The blank Raw Material QC Report for every item of this PO waiting for QC —
// as few pages as fit (owner, 1 Jan 2027). Opened at the click so the browser
// does not block the tab.
async function printQcReportForm(poId) {
  const w = window.open('', '_blank');
  try {
    const r = await api.get(`/purchase-orders/${poId}/qc-report-sheet`, { responseType: 'text' });
    if (!w) { alert('Allow pop-ups for this site to open the QC report form.'); return; }
    w.document.open(); w.document.write(r.data); w.document.close();
  } catch (e) {
    if (w) w.close();
    let msg = 'Could not open the QC report form.';
    try { msg = JSON.parse(e.response?.data || '{}').error || msg; } catch { /* not JSON */ }
    alert(msg);
  }
}

function ItemQCRow({ poId, item, canQC, onDone, showCosts, isOwner, canShortClose = isOwner, igstPercent = 0, canSetConversion = false }) {
  // Bought in another unit from the one the item is stocked in (copper tube:
  // kg on the PO, feet in stock) — the "weight of 10" box then holds what 10 of
  // the item's unit come to in the PO's unit, and stock comes in converted
  // (owner, 3 Oct 2026).
  const stockUnit = item.item_unit || '';
  const converts = !!stockUnit && !sameUnit(item.unit, stockUnit);
  // Every line bought in another unit converts by itself (owner, 23 Dec 2026)
  // and QC enters only the weight of 10 pcs: lengths by their fixed factor
  // (`fixed` = PO units in one stock unit, m → ft 0.3048), weight ↔ pieces
  // from that weight, anything else by the conversion saved on the item
  // (`saved` = stock units one PO unit makes, e.g. 1 kg = 25 ft).
  const fixed = converts ? lengthRatio(item.unit, stockUnit) : null;
  const byWeight = converts && weightPieceRule(item.unit, stockUnit);
  const needsSaved = converts && needsSavedConversion(item.unit, stockUnit);
  const saved = needsSaved && Number(item.unit_conversion) > 0 ? Number(item.unit_conversion) : null;
  // Tube bought in pieces: the length of each piece QC writes on the QC report
  // converts it (owner, 1 Jan 2027) — no figure saved on the item.
  const byPieceLen = converts && piecesToLength(item.unit, stockUnit);
  const isTube = /^\s*tube\s*$/i.test(item.item_category || '');
  // A line QC'd before 23 Dec 2026 that had QC type the conversion itself.
  const legacyConv = converts && !fixed && !byWeight && item.stock_qty_in == null && item.qc_status != null;
  const [convInput, setConvInput] = useState('');
  const [convSaving, setConvSaving] = useState(false);
  const saveConversion = async () => {
    const v = Number(convInput);
    if (!(v > 0)) return alert(`Enter how many ${stockUnit} one ${item.unit} makes`);
    if (saved && !window.confirm(`Change the conversion for ${item.item_code || item.description} from 1 ${item.unit} = ${saved} ${stockUnit} to ${v} ${stockUnit}? It applies to every QC from now on; stock already received is not changed.`)) return;
    setConvSaving(true);
    try { await api.put(`/purchase-orders/${poId}/items/${item.id}/conversion`, { stock_per_unit: v }); setConvInput(''); onDone(); }
    catch (e) { alert(e.response?.data?.error || 'Failed'); }
    finally { setConvSaving(false); }
  };
  const convSetter = byPieceLen ? (
    <div className="mt-1.5 text-xs rounded-lg px-2 py-1.5 border border-gray-200 bg-gray-50 text-gray-600">
      Bought in {item.unit}, stocked in {stockUnit}: QC enters the <b>length of each piece</b> from the QC report — pieces × length go into stock.
    </div>
  ) : needsSaved ? (
    <div className={`mt-1.5 text-xs rounded-lg px-2 py-1.5 border ${saved ? 'border-gray-200 bg-gray-50 text-gray-600' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
      {saved
        ? <>Conversion (saved on the item): <b>1 {item.unit} = {saved} {stockUnit}</b> — converts by itself at QC.</>
        : <>Bought in {item.unit}, stocked in {stockUnit}: <b>no conversion saved for this item yet</b> — QC is held until owner or accounts set it once.</>}
      {canSetConversion && (
        <span className="inline-flex items-center gap-1 ml-2">
          1 {item.unit} =
          <input className="input text-xs py-0.5 w-24" type="number" step="any" min="0" value={convInput}
            onChange={e => setConvInput(e.target.value)} placeholder={saved ? String(saved) : stockUnit} />
          {stockUnit}
          <button type="button" className="btn-secondary btn-sm text-xs" disabled={convSaving || !convInput} onClick={saveConversion}>
            {saved ? 'Change' : 'Save'}
          </button>
        </span>
      )}
    </div>
  ) : null;
  const transport = Number(item.receive_transport_cost) || 0;
  const localTransport = Number(item.receive_local_transport_cost) || 0;
  const other = Number(item.receive_other_cost) || 0;
  const landedQty = Number(item.qc_received_qty) || 0;
  // Into stock in the item's unit: converted when bought in another unit, the
  // same way the server adds it (whole pieces for pcs, else 2 places).
  const per10 = Number(item.qc_weight_10) || 0;
  const r2 = (v) => intoStockQty(v, stockUnit);
  const stockQtyIn = item.stock_qty_in != null ? Number(item.stock_qty_in)   // what QC actually put in
    : !converts ? landedQty
      : !(landedQty > 0) ? 0
        : fixed ? r2(landedQty / fixed)
          : byWeight ? (weightStockPerPo(item.unit, stockUnit, per10) ? r2(landedQty * weightStockPerPo(item.unit, stockUnit, per10)) : 0)
            : legacyConv ? (per10 > 0 ? r2(landedQty / (per10 / 10)) : 0)
              : saved ? r2(landedQty * saved) : 0;
  const landedPerUnit = stockQtyIn > 0
    ? Math.round(((Number(item.rate || 0) * landedQty + transport + localTransport + other) / stockQtyIn) * 100) / 100
    : null;
  const costLine = showCosts && (transport > 0 || localTransport > 0 || other > 0) ? (
    <div className="text-xs text-gray-500 mt-0.5">
      {transport > 0 && <span>Freight: ₹{transport}{item.receive_transport_paid_to ? ` (${item.receive_transport_paid_to})` : ''}</span>}
      {localTransport > 0 && <span>{transport > 0 ? ' · ' : ''}Local: ₹{localTransport}{item.receive_local_transport_paid_to ? ` (${item.receive_local_transport_paid_to})` : ''}</span>}
      {other > 0 && <span>{(transport > 0 || localTransport > 0) ? ' · ' : ''}Other: ₹{other}{item.receive_other_cost_reason ? ` (${item.receive_other_cost_reason})` : ''}</span>}
      {['approved', 'partial'].includes(item.qc_status) && landedPerUnit != null && <span> · Landed cost: <b>₹{landedPerUnit}/{converts ? stockUnit : 'unit'}</b></span>}
    </div>
  ) : null;
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState(null);
  const [weight10, setWeight10] = useState('');
  // How many of the item's unit QC weighed for the conversion — 10 unless fewer
  // came (owner, 5 Oct 2026: 6 plates arrived, so "6 Pcs = 7.15 kg"). The server
  // still stores the figure per 10, worked out here.
  const [convCount, setConvCount] = useState('10');
  const [receivedQty, setReceivedQty] = useState('');   // accepted qty
  const [rejectedQty, setRejectedQty] = useState('');
  const [observations, setObservations] = useState('');
  const [mode, setMode] = useState('approved'); // approved | partial | rejected
  // A full rejection goes to a debit note, or the goods are sent back to the
  // supplier for repair (owner, 16 Oct 2026). Repair only for a full rejection.
  const [rejectAction, setRejectAction] = useState('debit_note');
  const [rejectReason, setRejectReason] = useState('');
  const [rejPhotos, setRejPhotos] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // The filled Raw Material QC Report (owner, 1 Jan 2027): QC adds its photo,
  // Claude reads it and fills the form, QC checks and approves.
  const [report, setReport] = useState(null);
  const [reportRead, setReportRead] = useState(null);   // { read, proposal }
  const [readingReport, setReadingReport] = useState(false);
  const [pieceLen, setPieceLen] = useState('');
  const readReport = async (f) => {
    setReport(f); setReportRead(null);
    if (!f) return;
    setReadingReport(true);
    try {
      const fd = new FormData();
      fd.append('qc_report', f);
      const { data } = await uploadApi.post(`/purchase-orders/${poId}/items/${item.id}/read-qc-report`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setReportRead(data);
      const pr = data?.proposal || {};
      if (data?.read?.readable) {
        if (pr.mode) setMode(pr.mode);
        if (pr.accepted_qty != null) setReceivedQty(String(pr.accepted_qty));
        if (pr.piece_length_mm) setPieceLen(String(pr.piece_length_mm));
        if (pr.observations) setObservations(pr.observations);
        if (pr.weighed_kg) { setConvCount(String(pr.weighed_pcs || 10)); setWeight10(String(pr.weighed_kg)); }
        if (pr.rejected_qty != null) setRejectedQty(String(pr.rejected_qty));
        if (pr.rejection_reason) setRejectReason(pr.rejection_reason);
      }
    } catch (e) {
      setReportRead({ read: { readable: false }, proposal: { flags: [e.response?.data?.error || 'The report could not be read — fill the QC in by hand.'], info: [] } });
    } finally { setReadingReport(false); }
  };

  // Owner only (27 Oct 2026): a QC done wrongly goes back to be done again —
  // what it put into stock comes back out and the line waits for QC.
  const sendBackToQc = async () => {
    const intoStock = item.qc_status === 'rejected' ? 0 : stockQtyIn;
    const msg = `Send the QC of "${item.description}" back to be done again?\n\n`
      + (intoStock > 0
        ? `What this QC put into stock (${intoStock.toLocaleString('en-IN')}${converts ? ` ${stockUnit}` : ''}${(item.set_parts || []).length ? ', with the set\'s other parts' : ''}) comes back out. `
        : 'Nothing from this QC is in stock. ')
      + (item.qc_status !== 'approved' ? 'Its debit note is dropped if accounts has not raised it yet. ' : '')
      + 'The line waits for QC again, and is off Payments Due until QC is redone.';
    if (!window.confirm(msg)) return;
    try {
      const r = await api.put(`/purchase-orders/${poId}/items/${item.id}/qc-send-back`);
      alert(r.data?.message || 'Sent back to QC');
      onDone();
    } catch (e) { alert(e.response?.data?.error || 'Could not send the QC back'); }
  };

  // Resolved QC (approved / partial / rejected) — read-only summary.
  if (['approved', 'partial', 'rejected'].includes(item.qc_status)) {
    const cls = item.qc_status === 'approved' ? 'bg-green-50 border-green-200'
      : item.qc_status === 'partial' ? 'bg-amber-50 border-amber-200' : 'bg-red-50 border-red-200';
    return (
      <div className={`rounded-lg px-3 py-2.5 border ${cls}`}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-gray-800">{item.description}</span>
          <span className="flex items-center gap-2">
            {isOwner && (
              <button type="button" className="btn-ghost btn-sm text-xs text-brand-600" onClick={sendBackToQc}
                title="The QC was done wrongly — undo it so it can be done again">
                Send back to QC
              </button>
            )}
            <span className={`text-xs font-semibold ${item.qc_status === 'approved' ? 'text-green-700' : item.qc_status === 'partial' ? 'text-amber-700' : 'text-red-700'}`}>
              {item.qc_status === 'approved' ? '✓ QC Approved' : item.qc_status === 'partial' ? '◐ Partial — debit note' : '✕ Rejected — debit note'}
            </span>
          </span>
        </div>
        <div className="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-2">
          {item.received_at && <span>Received <b>{fmtDate(item.received_at)}</b></span>}
          {item.qc_at && <span>QC {item.qc_status === 'rejected' ? 'rejected' : 'approved'} <b>{fmtDate(item.qc_at)}</b></span>}
          {item.qc_status !== 'rejected' && (
            <span>Accepted: <b>{item.qc_received_qty}</b>{converts ? ` ${item.unit}` : ''} · {legacyConv ? <>10 {stockUnit} = <b>{item.qc_weight_10}</b> {item.unit} → <b>{stockQtyIn.toLocaleString('en-IN')} {stockUnit}</b> into stock</> : <>Weight of 10: <b>{item.qc_weight_10}</b>{converts ? <> · <b>{stockQtyIn.toLocaleString('en-IN')} {stockUnit}</b> into stock{item.conversion_note ? ` (${item.conversion_note})` : ''}</> : null}</>}{item.qc_observations ? ` · ${item.qc_observations}` : ''}{item.qc_image_file && <> · <a className="text-brand-600 hover:underline" href={`/uploads/${item.qc_image_file}`} target="_blank" rel="noopener noreferrer">image</a></>}</span>
          )}
          {/* Bought as a set (owner, 10 Oct 2026): the other parts went into stock with it */}
          {item.qc_status !== 'rejected' && (item.set_parts || []).length > 0 && (
            <span className="text-sky-700">Set — also into stock: {(item.set_parts || []).map(sp => `${(Math.round(stockQtyIn * sp.per * 100) / 100).toLocaleString('en-IN')} ${sp.item_code}`).join(', ')}</span>
          )}
          {/* Paid on the bill, stocked on the count — show both when they differ */}
          {item.billed_qty != null && Math.abs(Number(item.billed_qty) - (Number(item.qc_received_qty) || 0) - (Number(item.qc_rejected_qty) || 0)) > 1e-9 && (
            <span className="text-amber-700">Billed: <b>{item.billed_qty}</b> (paid on the bill)</span>
          )}
          {item.invoice_no && <span>Invoice {item.invoice_no}{item.invoice_date ? ` · ${String(item.invoice_date).slice(0, 10)}` : ''}</span>}
          {item.qc_status !== 'approved' && (
            <span className="text-red-600">Rejected: <b>{item.qc_rejected_qty}</b> — {item.qc_rejection_reason}</span>
          )}
          {(item.rejection_photos || []).map((p, i) => (
            <a key={p.id} className="text-brand-600 hover:underline" href={`/uploads/${p.file_path}`} target="_blank" rel="noopener noreferrer">photo {i + 1}</a>
          ))}
          {item.invoice_file && <a className="text-brand-600 hover:underline" href={`/uploads/${item.invoice_file}`} target="_blank" rel="noopener noreferrer">invoice</a>}
          {item.qc_report_file && <a className="text-brand-600 hover:underline" href={`/uploads/${item.qc_report_file}`} target="_blank" rel="noopener noreferrer">QC report</a>}
          {Number(item.qc_piece_length_mm) > 0 && <span>{Number(item.qc_piece_length_mm)} mm each piece</span>}
        </div>
        {costLine}
      </div>
    );
  }

  const drawingLink = item.drawing_file && (
    <a className="text-xs text-brand-600 hover:underline ml-2" href={`/uploads/${item.drawing_file}`} target="_blank" rel="noopener noreferrer">drawing</a>
  );

  // Not yet received — receiving is done from the "Receive an Item" form.
  if (!item.received) {
    if (item.short_closed) {
      return (
        <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 flex items-center justify-between gap-3">
          <span className="text-sm text-gray-500">{item.description} <span className="text-xs text-gray-400">· qty {item.qty}</span></span>
          <span className="flex items-center gap-2">
            <span className="text-xs text-gray-500">Short-closed{item.short_close_reason ? ` — ${item.short_close_reason}` : ''}</span>
            {/* Owner only: a mistaken short close, or the supplier sends it after
                all. The balance counts toward the PO again. */}
            {isOwner && (
              <button className="btn-ghost btn-sm text-xs text-brand-600"
                onClick={async () => {
                  if (!window.confirm(`Reopen the ${item.qty} of "${item.description}"?\n\nIt goes back on the PO and its total, and the PO waits for it again.`)) return;
                  try { await api.put(`/purchase-orders/${poId}/items/${item.id}/reopen`); onDone(); }
                  catch (e) { alert(e.response?.data?.error || 'Failed'); }
                }}>
                Reopen
              </button>
            )}
          </span>
        </div>
      );
    }
    return (
      <div className="rounded-lg border border-gray-200 bg-white px-3 py-2.5 flex items-center justify-between">
        <span className="text-sm font-medium text-gray-800">
          {item.description} <span className="text-xs text-gray-400">· qty {item.qty}</span>{drawingLink}
          {item.split_from_item_id && <span className="text-[11px] text-amber-700 ml-2">balance of a part delivery</span>}
          {item.repair_sent_at && <span className="text-[11px] text-orange-700 bg-orange-50 border border-orange-200 rounded px-1.5 py-0.5 ml-2" title={item.repair_reason || ''}>↩ sent for repair — receive again when it returns</span>}
        </span>
        <span className="flex items-center gap-2">
          {/* A balance the supplier never sent can be closed off so it stops
              sitting on the receiving list. It was never received, so it never
              reaches QC and is never payable. */}
          {canShortClose && (
            <button className="btn-ghost btn-sm text-xs text-gray-500 hover:text-red-600"
              onClick={async () => {
                const reason = window.prompt(`Short-close the outstanding ${item.qty} of "${item.description}"?\n\nIt comes off the PO and its total. Reason (goes on the PO record):`);
                if (!reason?.trim()) return;
                try { await api.put(`/purchase-orders/${poId}/items/${item.id}/short-close`, { reason: reason.trim() }); onDone(); }
                catch (e) { alert(e.response?.data?.error || 'Failed'); }
              }}>
              Short-close
            </button>
          )}
          <span className="text-xs text-gray-400">Awaiting receipt</span>
        </span>
      </div>
    );
  }

  const submit = async () => {
    setError('');
    if (mode !== 'rejected' && isTube && !report) return setError('Add the photo of the filled QC report first — every tube line needs it');
    if (mode !== 'rejected' && byPieceLen && !(Number(pieceLen) > 0)) return setError('Enter the length of each piece in mm (from the QC report)');
    if (mode !== 'rejected') {
      if (!image) return setError('Material image is required');
      if (!(Number(convCount) > 0)) return setError('Enter how many pcs were weighed');
      if (!weight10 || Number(weight10) <= 0) return setError(`Enter the weight of the ${convCount || 10} pcs`);
      if (needsSaved && !saved && !byPieceLen) return setError(`No conversion is saved for this item yet (1 ${item.unit} = ? ${stockUnit}). Owner or accounts set it on this line first.`);
      if (!receivedQty || Number(receivedQty) <= 0) return setError('Enter the accepted quantity');
    }
    if (mode !== 'approved') {
      if (!rejectReason.trim()) return setError('Rejection reason is required');
      if (!rejPhotos.length) return setError('At least one rejection photo is required');
      if (mode === 'partial' && !(Number(rejectedQty) > 0)) return setError('Enter the rejected quantity');
    }
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('result', mode);
      if (mode !== 'rejected') { fd.append('image', image); fd.append('weight_10', String(Number(weight10) * 10 / Number(convCount))); fd.append('received_qty', receivedQty); fd.append('observations', observations); }
      if (mode !== 'approved') {
        fd.append('rejection_reason', rejectReason);
        if (rejectedQty) fd.append('rejected_qty', rejectedQty);
        rejPhotos.forEach(p => fd.append('rejection_photos', p));
      }
      if (mode === 'rejected') fd.append('rejection_action', rejectAction);
      if (report) { fd.append('qc_report', report); if (reportRead) fd.append('qc_report_read', JSON.stringify(reportRead)); }
      if (Number(pieceLen) > 0) fd.append('piece_length_mm', pieceLen);
      await uploadApi.post(`/purchase-orders/${poId}/items/${item.id}/qc`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      onDone();
    } catch (e) { setError(e.response?.data?.error || 'Failed'); setSaving(false); }
  };

  return (
    <div className="rounded-lg border border-purple-200 bg-purple-50/40 px-3 py-2.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-gray-800">
          {item.description} <span className="text-xs text-gray-400">· qty {item.qty}</span>
          {drawingLink}
          <span className="text-xs text-teal-600 ml-2">✓ received{item.received_at ? ` ${fmtDate(item.received_at)}` : ''}</span>
          {item.invoice_file && <> · <a className="text-xs text-brand-600 hover:underline" href={`/uploads/${item.invoice_file}`} target="_blank" rel="noopener noreferrer">invoice</a></>}
          {item.po_doc_file && <> · <a className="text-xs text-brand-600 hover:underline" href={`/uploads/${item.po_doc_file}`} target="_blank" rel="noopener noreferrer">PO copy</a></>}
        </span>
        <span className="flex items-center gap-2">
          {/* Owner can undo a receive booked with the wrong details — only
              before QC, and only while no transport bill has been posted. */}
          {isOwner && (
            <button className="btn-ghost btn-sm text-xs text-gray-500 hover:text-red-600"
              onClick={async () => {
                if (!confirm(`Un-receive "${item.description}"? It goes back to Awaiting receipt so you can receive it again with the correct details. The invoice attached will be cleared.`)) return;
                try { await api.put(`/purchase-orders/${poId}/items/${item.id}/unreceive`); onDone(); }
                catch (e) { alert(e.response?.data?.error || 'Failed'); }
              }}>
              Un-receive
            </button>
          )}
          {item.over_qty_pending != null ? (
            <span className="text-xs text-amber-700 font-medium">Extra qty awaiting owner</span>
          ) : canQC ? (
            !open ? <button className="btn-secondary btn-sm text-xs" onClick={() => setOpen(true)}>Do QC</button>
                  : <span className="text-xs text-purple-600">QC…</span>
          ) : <span className="text-xs text-gray-400">Awaiting QC</span>}
        </span>
      </div>
      {costLine}
      {convSetter}
      {/* More arrived than was ordered — it raises the payable, so QC is held
          until the owner decides. */}
      {item.over_qty_pending != null && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="text-xs text-amber-800">
            <b>{item.over_qty_pending}</b> received against <b>{item.qty}</b> ordered
            — {Math.round((Number(item.over_qty_pending) - Number(item.qty)) * 1e6) / 1e6} extra
            {(() => {
              const extra = Number(item.over_qty_pending) - Number(item.qty);
              const mat = extra * (Number(item.rate) || 0);
              const withGst = mat * (1 + (Number(igstPercent) || 0) / 100);
              return <> — ₹{Math.round(mat).toLocaleString('en-IN')} of material,
                {' '}<b>₹{Math.round(withGst).toLocaleString('en-IN')} more payable</b> with {igstPercent}% GST.</>;
            })()}
          </p>
          {isOwner && (
            <div className="flex gap-2 mt-1.5">
              <button className="btn-primary btn-sm text-xs"
                onClick={async () => {
                  if (!window.confirm(`Accept ${item.over_qty_pending}? This PO line and its total go up accordingly.`)) return;
                  try { await api.put(`/purchase-orders/${poId}/items/${item.id}/over-qty`, { approve: true }); onDone(); }
                  catch (e) { alert(e.response?.data?.error || 'Failed'); }
                }}>Accept the extra</button>
              <button className="btn-secondary btn-sm text-xs"
                onClick={async () => {
                  if (!window.confirm(`Decline the extra? Only the ordered ${item.qty} will count as received.`)) return;
                  try { await api.put(`/purchase-orders/${poId}/items/${item.id}/over-qty`, { approve: false }); onDone(); }
                  catch (e) { alert(e.response?.data?.error || 'Failed'); }
                }}>Only the ordered qty</button>
            </div>
          )}
        </div>
      )}
      {open && canQC && (
        <div className="mt-3 space-y-2.5 border-t border-gray-200 pt-3">
          <div className={`rounded-lg border px-2.5 py-2 bg-white ${isTube ? 'border-purple-300' : 'border-gray-200'}`}>
            <label className="label text-xs">
              Photo of the filled QC report {isTube ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(optional)</span>}
              <span className="text-gray-400 font-normal"> — Claude reads it and fills the form below; you check and approve</span>
            </label>
            <FileUpload onFile={readReport} accept=".jpg,.jpeg,.png,.webp" label="Select the QC report photo" />
            {readingReport && <p className="text-xs text-purple-700 mt-1.5">Reading the report…</p>}
            {reportRead && <QcReportReadout data={reportRead} />}
          </div>
          {(item.set_parts || []).length > 0 && (
            <p className="text-[11px] text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-2 py-1.5">
              Bought as a set: each {item.item_code || 'piece'} comes with {(item.set_parts || []).map(sp => `${sp.per} ${sp.item_code}`).join(' and ')}.
              Approving puts those into their own stock too (at ₹0 — the set's price stays on {item.item_code || 'this item'}).
            </p>
          )}
          <div className="flex gap-2">
            <button className={`btn-sm text-xs flex-1 ${mode === 'approved' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('approved')}>Approve all</button>
            <button className={`btn-sm text-xs flex-1 ${mode === 'partial' ? 'btn-primary bg-amber-600 border-amber-600 hover:bg-amber-700' : 'btn-secondary'}`} onClick={() => setMode('partial')}>Partial</button>
            <button className={`btn-sm text-xs flex-1 ${mode === 'rejected' ? 'btn-primary bg-red-600 border-red-600 hover:bg-red-700' : 'btn-secondary'}`} onClick={() => setMode('rejected')}>Reject all</button>
          </div>
          {mode === 'partial' && (
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
              The rejected quantity opens a <b>debit note</b> for accounts to raise with the supplier — rejection photos are compulsory.
            </p>
          )}
          {mode === 'rejected' && (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <button type="button" className={`btn-sm text-xs flex-1 ${rejectAction === 'debit_note' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setRejectAction('debit_note')}>Raise debit note</button>
                <button type="button" className={`btn-sm text-xs flex-1 ${rejectAction === 'repair' ? 'btn-primary bg-orange-600 border-orange-600 hover:bg-orange-700' : 'btn-secondary'}`} onClick={() => setRejectAction('repair')}>Send for repair</button>
              </div>
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                {rejectAction === 'debit_note'
                  ? <>A <b>debit note</b> opens for accounts to claim the rejected value back from the supplier — rejection photos are compulsory.</>
                  : <>The goods go <b>back to the supplier for repair</b>: this item is un-received and the PO returns to its original numbers. Receive and QC it again when it returns — no debit note. Rejection photos are compulsory.</>}
              </p>
            </div>
          )}
          {mode !== 'rejected' && (
            <>
              <div>
                <label className="label text-xs">Material image <span className="text-red-500">*</span></label>
                <FileUpload onFile={setImage} accept=".jpg,.jpeg,.png,.webp" label="Select material image" />
              </div>
              <div>
                <label className="label text-xs">{mode === 'partial' ? 'Accepted quantity' : 'Actual quantity received'}{converts ? ` (in ${item.unit})` : ''} <span className="text-red-500">*</span></label>
                <input className="input text-sm" type="number" step="any" min="0" value={receivedQty} onChange={e => setReceivedQty(e.target.value)} placeholder={`ordered: ${item.qty}`} />
                <p className="text-xs text-gray-400 mt-0.5">Only this quantity is added to inventory.</p>
              </div>
              {byPieceLen && (
                <div>
                  <label className="label text-xs">Length of each piece (mm) <span className="text-red-500">*</span></label>
                  <input className="input text-sm" type="number" step="any" min="0" value={pieceLen} onChange={e => setPieceLen(e.target.value)} placeholder="e.g. 810 — from the QC report" />
                </div>
              )}
              <div>
                {(
                  <>
                    {/* Fewer than 10 may have come in (owner, 7 Oct 2026: "I have
                        received only 5 nos") — weigh what is there and say how many. */}
                    <label className="label text-xs">Weight check — how many pcs weighed, and their weight <span className="text-red-500">*</span></label>
                    <div className="flex items-center gap-2">
                      <input className="input text-sm w-24" type="number" step="any" min="0" value={convCount} onChange={e => setConvCount(e.target.value)} />
                      <span className="text-sm text-gray-600 whitespace-nowrap">pcs =</span>
                      <input className="input text-sm flex-1" type="number" step="any" min="0" value={weight10} onChange={e => setWeight10(e.target.value)} placeholder={`kg for ${convCount || 10} pcs`} />
                      <span className="text-sm text-gray-600">kg</span>
                    </div>
                    {Number(convCount) > 0 && Number(convCount) !== 10 && Number(weight10) > 0 && (
                      <p className="text-xs text-gray-500 mt-0.5">= {(Number(weight10) * 10 / Number(convCount)).toFixed(3)} kg per 10 pcs (what is recorded)</p>
                    )}
                  </>
                )}
                {/* Bought in one unit, stocked in another: show what will
                    actually go into inventory before QC is submitted. */}
                {(() => {
                  if (!converts) return null;
                  const acc = Number(receivedQty);
                  if (byPieceLen) {
                    const L = Number(pieceLen);
                    if (!(acc > 0) || !(L > 0)) return <p className="text-[11px] text-gray-400 mt-0.5">Stock comes in in {stockUnit}: pieces × the length of each piece.</p>;
                    return <p className="text-[11px] text-teal-700 mt-1">{acc} {item.unit} × {L} mm = <b>{intoStockQty(acc * L / mmPerUnit(stockUnit), stockUnit).toLocaleString('en-IN')} {stockUnit}</b> into stock</p>;
                  }
                  if (needsSaved) {
                    if (!saved) return <p className="text-[11px] text-red-600 mt-1">Bought in {item.unit}, stocked in {stockUnit}: no conversion is saved for this item yet — owner or accounts set it on this line before QC.</p>;
                    if (!(acc > 0)) return <p className="text-[11px] text-gray-400 mt-0.5">Stock comes in in {stockUnit}: 1 {item.unit} = {saved} {stockUnit} (saved on the item).</p>;
                    return <p className="text-[11px] text-teal-700 mt-1">{acc} {item.unit} × {saved} → <b>{intoStockQty(acc * saved, stockUnit).toLocaleString('en-IN')} {stockUnit}</b> into stock (1 {item.unit} = {saved} {stockUnit}, saved on the item)</p>;
                  }
                  if (fixed) {
                    if (!(acc > 0)) return <p className="text-[11px] text-gray-400 mt-0.5">Stock comes in in {stockUnit}: the {item.unit} received convert by themselves (1 {stockUnit} = {Math.round(fixed * 1e6) / 1e6} {item.unit}).</p>;
                    const into = intoStockQty(acc / fixed, stockUnit);
                    return (
                      <p className="text-[11px] text-teal-700 mt-1">
                        {acc} {item.unit} = <b>{into.toLocaleString('en-IN')} {stockUnit}</b> into stock (1 {stockUnit} = {Math.round(fixed * 1e6) / 1e6} {item.unit})
                      </p>
                    );
                  }
                  // Weight ↔ pieces: the weight of the pcs weighed is the conversion.
                  const w = Number(weight10), n = Number(convCount);
                  if (!(w > 0) || !(n > 0) || !(acc > 0)) return <p className="text-[11px] text-gray-400 mt-0.5">Stock comes in in {stockUnit}: the weight of the pcs weighed converts the {item.unit} received. Weigh 10, or as many as came.</p>;
                  // Same arithmetic as the server: per-10 figure, then whole pieces (pcs) or 2 places.
                  const per = weightStockPerPo(item.unit, stockUnit, w * 10 / n);
                  const into = per ? intoStockQty(acc * per, stockUnit) : 0;
                  return (
                    <p className="text-[11px] text-teal-700 mt-1">
                      {acc} {item.unit} with {n} pcs = {w} kg → <b>{into.toLocaleString('en-IN')} {stockUnit}</b> into stock
                    </p>
                  );
                })()}
              </div>
              <div>
                <label className="label text-xs">Observations <span className="text-gray-400 font-normal">(optional)</span></label>
                <input className="input text-sm" value={observations} onChange={e => setObservations(e.target.value)} />
              </div>
            </>
          )}
          {mode !== 'approved' && (
            <>
              <div>
                <label className="label text-xs">Rejected quantity <span className="text-red-500">*</span></label>
                <input className="input text-sm" type="number" step="any" min="0" value={rejectedQty} onChange={e => setRejectedQty(e.target.value)}
                  placeholder={mode === 'rejected' ? `default: ordered ${item.qty}` : 'e.g. 5'} />
              </div>
              <div>
                <label className="label text-xs">Rejection reason <span className="text-red-500">*</span></label>
                <input className="input text-sm" value={rejectReason} onChange={e => setRejectReason(e.target.value)} />
              </div>
              <div>
                <label className="label text-xs">Rejection photos <span className="text-red-500">*</span></label>
                <label className="flex items-center gap-2 cursor-pointer border border-gray-200 rounded-lg px-3 py-2 hover:border-brand-400 transition-colors bg-white">
                  <Upload size={14} className="text-gray-400 flex-shrink-0" />
                  <span className="text-xs text-gray-600 flex-1 truncate">
                    {rejPhotos.length ? `${rejPhotos.length} photo${rejPhotos.length > 1 ? 's' : ''} selected` : 'Add photo(s) of the rejected material…'}
                  </span>
                  <input type="file" multiple accept=".jpg,.jpeg,.png,.webp" className="hidden"
                    onChange={e => { if (e.target.files?.length) setRejPhotos(prev => [...prev, ...Array.from(e.target.files)]); e.target.value = ''; }} />
                </label>
                {rejPhotos.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {rejPhotos.map((f, i) => (
                      <span key={i} className="flex items-center gap-1 bg-gray-100 rounded px-1.5 py-0.5 text-[11px] text-gray-600">
                        {f.name}
                        <button type="button" className="text-gray-400 hover:text-red-500" onClick={() => setRejPhotos(prev => prev.filter((_, j) => j !== i))}>
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
          {error && <p className="text-red-600 text-xs">{error}</p>}
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm text-xs flex-1" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
            <button className="btn-primary btn-sm text-xs flex-1" onClick={submit} disabled={saving}>
              {saving ? 'Saving…' : mode === 'approved' ? 'Approve item' : mode === 'partial' ? 'Record partial QC' : 'Reject item'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// One debit note per rejected item: accounts enters the note number (amount
// pre-filled from rejected qty × rate + GST, editable), optionally uploads the
// sent document, and marks it Raised. The owner can say "No need to raise"
// with a reason (1 Jan 2027); "Supplier revised the bill" waits for accounts
// to attach the revised bill.
const DN_REASONS = [
  ['revised_bill', 'Supplier revised the bill'],
  ['replaced', 'Supplier replaced the goods'],
  ['too_small', 'Amount too small to claim'],
  ['other', 'Other'],
];
const DN_REASON_LABEL = Object.fromEntries(DN_REASONS);

function DebitNoteRow({ poId, dn, photos, role, onDone }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState('');
  const [why, setWhy] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [noteNo, setNoteNo] = useState('');
  const [amount, setAmount] = useState(String(dn.suggested_amount ?? ''));
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  // A note opened because the supplier billed more than QC counted (owner,
  // 3 Oct 2026) — not a rejection; its lines are spelled out in dn.notes.
  const isShort = /^Short against invoice/i.test(dn.notes || '');
  const isOwner = role === 'owner';
  const canAttach = ['owner', 'admin', 'accounts'].includes(role);

  const raise = async () => {
    if (!noteNo.trim()) return setError('Enter the debit note number');
    setSaving(true); setError('');
    try {
      const fd = new FormData();
      fd.append('note_no', noteNo.trim());
      if (amount) fd.append('amount', amount);
      if (notes) fd.append('notes', notes);
      if (file) fd.append('file', file);
      await uploadApi.put(`/purchase-orders/${poId}/debit-notes/${dn.id}/raise`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      onDone();
    } catch (e) { setError(e.response?.data?.error || 'Failed'); setSaving(false); }
  };
  const close = async () => {
    if (!reason) return setError('Pick why it is not needed');
    if (reason === 'other' && why.trim().length < 3) return setError('Say why it is not needed');
    setSaving(true); setError('');
    try { await api.put(`/purchase-orders/${poId}/debit-notes/${dn.id}/not-needed`, { reason, note: why }); onDone(); }
    catch (e) { setError(e.response?.data?.error || 'Failed'); setSaving(false); }
  };
  const reopen = async () => {
    if (!window.confirm('Raise this debit note after all? It goes back to accounts to raise.')) return;
    setSaving(true); setError('');
    try { await api.put(`/purchase-orders/${poId}/debit-notes/${dn.id}/raise-after-all`); onDone(); }
    catch (e) { setError(e.response?.data?.error || 'Failed'); setSaving(false); }
  };

  const tone = dn.status === 'raised' ? 'bg-green-50 border-green-200'
    : dn.status === 'not_needed' ? 'bg-gray-50 border-gray-200 text-gray-500'
    : dn.status === 'waiting_bill' ? 'bg-amber-50 border-amber-200'
    : 'bg-red-50/50 border-red-200';
  const closedBy = [DN_REASON_LABEL[dn.closed_reason] || dn.closed_reason, dn.closed_by_name, dn.closed_at && fmtDate(dn.closed_at)].filter(Boolean).join(' · ');

  return (
    <div className={`rounded-lg border px-3 py-2.5 ${tone}`}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="text-sm">
          <span className={`font-medium ${dn.status === 'not_needed' ? 'text-gray-500 line-through decoration-gray-300' : 'text-gray-800'}`}>{dn.item_description || (isShort ? 'Billed more than received' : 'Item')}</span>
          <span className="text-xs text-gray-500 ml-2">{isShort ? 'short' : 'rejected qty'} <b>{dn.rejected_qty}</b> · suggested {inr(dn.suggested_amount)}</span>
          {photos.map((p, i) => (
            <a key={p.id} className="text-xs text-brand-600 hover:underline ml-2" href={`/uploads/${p.file_path}`} target="_blank" rel="noopener noreferrer">photo {i + 1}</a>
          ))}
        </div>
        {dn.status === 'raised' ? (
          <span className="text-xs font-semibold text-green-700">
            ✓ {dn.note_no} · {inr(dn.amount)} · {fmtDate(dn.raised_at)}{dn.raised_by_name ? ` · ${dn.raised_by_name}` : ''}
            {dn.file_path && <a className="text-brand-600 hover:underline ml-1.5" href={`/uploads/${dn.file_path}`} target="_blank" rel="noopener noreferrer">document</a>}
          </span>
        ) : dn.status === 'not_needed' ? (
          <span className="text-xs font-semibold text-gray-600 flex items-center gap-2">
            Not needed — {closedBy}
            {dn.revised_bill_file && <a className="text-brand-600 hover:underline font-normal" href={`/uploads/${dn.revised_bill_file}`} target="_blank" rel="noopener noreferrer">revised bill</a>}
            {isOwner && !dn.revised_bill_file && <button className="btn-ghost btn-sm text-xs" disabled={saving} onClick={reopen}>Raise after all</button>}
          </span>
        ) : dn.status === 'waiting_bill' ? (
          <span className="text-xs font-semibold text-amber-800 flex items-center gap-2">
            Waiting for the revised bill — {closedBy}
            {canAttach && !attaching && <button className="btn-primary btn-sm text-xs" onClick={() => setAttaching(true)}>Attach the revised bill</button>}
            {isOwner && <button className="btn-ghost btn-sm text-xs" disabled={saving} onClick={reopen}>Raise after all</button>}
          </span>
        ) : !open && !closing ? (
          <span className="flex gap-2">
            {isOwner && <button className="btn-secondary btn-sm text-xs" onClick={() => { setClosing(true); setError(''); }}>No need to raise</button>}
            <button className="btn-primary btn-sm text-xs" onClick={() => setOpen(true)}>Raise Debit Note</button>
          </span>
        ) : null}
      </div>
      {isShort && dn.notes && (
        <p className="text-xs text-gray-600 mt-1">{dn.notes}</p>
      )}
      {dn.closed_note && dn.status !== 'raised' && <p className="text-xs text-gray-600 mt-1">{dn.closed_note}</p>}
      {dn.status === 'pending' && closing && (
        <div className="mt-3 border-t border-red-100 pt-3 space-y-2">
          <div className="text-xs text-gray-600">Why is no debit note needed?</div>
          <div className="flex flex-wrap gap-2">
            {DN_REASONS.map(([k, label]) => (
              <button key={k} type="button" className={`btn-sm text-xs ${reason === k ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setReason(k)}>{label}</button>
            ))}
          </div>
          {reason === 'revised_bill' && <p className="text-xs text-amber-800">Accounts will be asked to attach the revised bill. It replaces the old bill, which is kept marked CANCELLED.</p>}
          <input className="input text-sm" value={why} onChange={e => setWhy(e.target.value)} placeholder={reason === 'other' ? 'Say why (needed)' : 'Note (optional)'} />
          {error && <p className="text-red-600 text-xs">{error}</p>}
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm text-xs flex-1" onClick={() => setClosing(false)} disabled={saving}>Cancel</button>
            <button className="btn-primary btn-sm text-xs flex-1" onClick={close} disabled={saving || !reason}>{saving ? 'Saving…' : 'No need to raise'}</button>
          </div>
        </div>
      )}
      {dn.status === 'waiting_bill' && attaching && (
        <RevisedBillForm poId={poId} dn={dn} onCancel={() => setAttaching(false)} onDone={onDone} />
      )}
      {dn.status === 'pending' && open && (
        <div className="mt-3 grid grid-cols-2 gap-2.5 border-t border-red-100 pt-3">
          <div>
            <label className="label text-xs">Debit note no. <span className="text-red-500">*</span></label>
            <input className="input text-sm" value={noteNo} onChange={e => setNoteNo(e.target.value)} placeholder="e.g. DN-2026-01" />
          </div>
          <div>
            <label className="label text-xs">Amount (₹)</label>
            <input className="input text-sm" type="number" step="any" min="0" value={amount} onChange={e => setAmount(e.target.value)} />
          </div>
          <div className="col-span-2">
            <label className="label text-xs">Notes <span className="text-gray-400 font-normal">(optional)</span></label>
            <input className="input text-sm" value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
          <div className="col-span-2">
            <label className="label text-xs">Debit note document <span className="text-gray-400 font-normal">(optional — PDF/image sent to supplier)</span></label>
            <FileUpload onFile={setFile} accept=".pdf,.jpg,.jpeg,.png" label="Attach the debit note" />
          </div>
          {error && <p className="text-red-600 text-xs col-span-2">{error}</p>}
          <div className="flex gap-2 col-span-2">
            <button className="btn-secondary btn-sm text-xs flex-1" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
            <button className="btn-primary btn-sm text-xs flex-1" onClick={raise} disabled={saving}>{saving ? 'Saving…' : 'Mark Raised'}</button>
          </div>
        </div>
      )}
      {error && !closing && !open && <p className="text-red-600 text-xs mt-1">{error}</p>}
    </div>
  );
}

// Accounts attach the supplier's revised bill: the app reads it, accounts check
// each line, the app says what it will do, then it goes on the PO.
function RevisedBillForm({ poId, dn, onCancel, onDone }) {
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(false);
  const [info, setInfo] = useState(null);          // { lines, invoice_no, read }
  const [rows, setRows] = useState({});            // id → { qty, rate }
  const [head, setHead] = useState({ invoice_no: '', invoice_date: '', gst_percent: '', packaging_forwarding: '' });
  const [outcomes, setOutcomes] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const read = async (f) => {
    setFile(f); setOutcomes(null); setError('');
    if (!f) return;
    setReading(true);
    try {
      const fd = new FormData(); fd.append('invoice', f);
      const r = await uploadApi.post(`/purchase-orders/${poId}/debit-notes/${dn.id}/read-revised-bill`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const d = r.data; const rd = d.read || {};
      setInfo(d);
      const got = new Map((rd.lines || []).map(l => [Number(l.po_item_id), l]));
      // A line the revised bill does not show is 0 once the bill was read; blank when it was not.
      setRows(Object.fromEntries(d.lines.map(l => {
        const g = got.get(l.id);
        return [l.id, { qty: g && g.billed_qty != null ? String(g.billed_qty) : rd.readable ? '0' : '', rate: g && g.rate != null ? String(g.rate) : String(l.rate) }];
      })));
      setHead({ invoice_no: rd.invoice_no || d.invoice_no || '', invoice_date: rd.invoice_date || '', gst_percent: rd.gst_percent != null ? String(rd.gst_percent) : '', packaging_forwarding: rd.packaging_forwarding != null ? String(rd.packaging_forwarding) : '' });
    } catch (e) { setError(e.response?.data?.error || 'Could not read the bill — type the figures.'); }
    setReading(false);
  };
  const body = () => ({ ...head, lines: (info?.lines || []).map(l => ({ po_item_id: l.id, billed_qty: rows[l.id]?.qty ?? '', rate: rows[l.id]?.rate ?? '' })) });
  const check = async () => {
    setError(''); setSaving(true);
    try { const r = await api.post(`/purchase-orders/${poId}/debit-notes/${dn.id}/revised-bill/check`, body()); setOutcomes(r.data.outcomes); }
    catch (e) { setError(e.response?.data?.error || 'Could not check'); }
    setSaving(false);
  };
  const save = async () => {
    setError(''); setSaving(true);
    try {
      const fd = new FormData();
      fd.append('invoice', file);
      const b = body();
      Object.entries(b).forEach(([k, v]) => fd.append(k, k === 'lines' ? JSON.stringify(v) : v));
      await uploadApi.post(`/purchase-orders/${poId}/debit-notes/${dn.id}/revised-bill`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      onDone();
    } catch (e) { setError(e.response?.data?.error || 'Could not attach the bill'); setSaving(false); }
  };
  const tone = { same: 'text-gray-500', no_qc: 'text-gray-600', matches: 'text-green-700', still_rejected: 'text-amber-800', qc_again: 'text-red-700' };

  return (
    <div className="mt-3 border-t border-amber-200 pt-3 space-y-3">
      <FileUpload onFile={read} accept=".pdf,.jpg,.jpeg,.png" label="The supplier's revised bill" />
      {reading && <p className="text-xs text-gray-500 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Reading the bill…</p>}
      {info && (
        <>
          {info.read?.notes && <p className="text-xs text-gray-600">{info.read.notes}</p>}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <div><label className="label text-xs">Bill no.</label><input className="input text-sm" value={head.invoice_no} onChange={e => { setHead(h => ({ ...h, invoice_no: e.target.value })); setOutcomes(null); }} /></div>
            <div><label className="label text-xs">Bill date</label><input className="input text-sm" type="date" value={head.invoice_date} onChange={e => { setHead(h => ({ ...h, invoice_date: e.target.value })); setOutcomes(null); }} /></div>
            <div><label className="label text-xs">GST %</label><input className="input text-sm" type="number" step="any" value={head.gst_percent} onChange={e => { setHead(h => ({ ...h, gst_percent: e.target.value })); setOutcomes(null); }} placeholder="as before" /></div>
            <div><label className="label text-xs">P&F ₹</label><input className="input text-sm" type="number" step="any" value={head.packaging_forwarding} onChange={e => { setHead(h => ({ ...h, packaging_forwarding: e.target.value })); setOutcomes(null); }} placeholder="as before" /></div>
          </div>
          <div className="overflow-x-auto"><table className="w-full text-sm bg-white border border-gray-200 rounded-lg">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              <th className="text-left px-2 py-1">Line on this bill</th><th className="px-2 py-1 text-right">Old bill</th><th className="px-2 py-1 text-right">QC passed</th>
              <th className="px-2 py-1 w-28">Revised qty</th><th className="px-2 py-1 w-24">Rate ₹</th>
            </tr></thead>
            <tbody>{info.lines.map(l => {
              const o = outcomes?.find(x => x.id === l.id);
              return (
                <tr key={l.id} className="border-t border-gray-100 align-top">
                  <td className="px-2 py-1">{l.description}{o && <div className={`text-[11px] ${tone[o.kind] || ''}`}>{o.says}</div>}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{l.billed_qty} {l.unit}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{l.accepted == null ? '—' : l.accepted}{l.rejected ? <span className="text-xs text-red-600"> ({l.rejected} rej.)</span> : null}</td>
                  <td className="px-2 py-1"><input className="input text-sm py-1" type="number" step="any" min="0" value={rows[l.id]?.qty ?? ''} placeholder="0 if not on it"
                    onChange={e => { setRows(p => ({ ...p, [l.id]: { ...p[l.id], qty: e.target.value } })); setOutcomes(null); }} /></td>
                  <td className="px-2 py-1"><input className="input text-sm py-1" type="number" step="any" min="0" value={rows[l.id]?.rate ?? ''}
                    onChange={e => { setRows(p => ({ ...p, [l.id]: { ...p[l.id], rate: e.target.value } })); setOutcomes(null); }} /></td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <p className="text-xs text-gray-500">The revised bill replaces the old one on these lines — the old one is kept, marked CANCELLED. Payments Due follows the revised bill. QC opens again only for a line whose quantity is not what QC counted.</p>
        </>
      )}
      {error && <p className="text-red-600 text-xs">{error}</p>}
      <div className="flex gap-2">
        <button className="btn-secondary btn-sm text-xs flex-1" onClick={onCancel} disabled={saving}>Cancel</button>
        {!outcomes
          ? <button className="btn-primary btn-sm text-xs flex-1" onClick={check} disabled={saving || !info || !file}>{saving ? 'Checking…' : 'Check'}</button>
          : <button className="btn-primary btn-sm text-xs flex-1" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Attach the revised bill'}</button>}
      </div>
    </div>
  );
}

// ── Approve Modal: collect delivery status + expected date ────────────────────
function ApproveModal({ poId, defaultDate, onClose, onApproved }) {
  const [deliveryStatus, setDeliveryStatus] = useState('in_transit');
  const [expectedDate, setExpectedDate] = useState(defaultDate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleApprove = async () => {
    setSaving(true);
    setError('');
    try {
      await api.put(`/purchase-orders/${poId}/approve`, {
        delivery_status: deliveryStatus,
        expected_delivery_date: expectedDate || null,
      });
      onApproved();
    } catch (e) {
      setError(e.response?.data?.error || 'Failed to approve');
      setSaving(false);
    }
  };

  return (
    <Modal open title="Approve Purchase Order" onClose={onClose} size="sm">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">Set the initial delivery status and expected delivery date for this PO.</p>

        <div>
          <label className="label">Initial Delivery Status *</label>
          <select className="input" value={deliveryStatus} onChange={e => setDeliveryStatus(e.target.value)}>
            {DELIVERY_STATUSES.map(d => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="label">Expected Delivery Date</label>
          <input type="date" className="input" value={expectedDate} onChange={e => setExpectedDate(e.target.value)} />
        </div>

        {deliveryStatus === 'qc_pending' && (
          <div className="p-3 bg-purple-50 border border-purple-200 rounded-lg text-purple-700 text-sm">
            ⚠️ <strong>QC Pending</strong>: QC manager will need to approve material before this PO can be marked as received.
          </div>
        )}

        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}

        <div className="flex gap-3 pt-2">
          <button className="btn-secondary flex-1" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn-primary flex-1 bg-green-600 hover:bg-green-700 border-green-600" onClick={handleApprove} disabled={saving}>
            {saving ? <Loader2 size={14} className="animate-spin mr-1 inline" /> : <CheckCircle size={14} className="mr-1 inline" />}
            {saving ? 'Approving...' : 'Approve PO'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ── Material QC Section (for QC manager) ─────────────────────────────────────
function MaterialQCSection({ poId, onApproved }) {
  const [file, setFile] = useState(null);
  const [observations, setObservations] = useState('');
  const [result, setResult] = useState('accepted');
  const [rejectionReason, setRejectionReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    if (result === 'rejected' && !rejectionReason.trim()) {
      return setError('Rejection reason is required');
    }
    if (!window.confirm(`${result === 'accepted' ? 'Accept' : 'Reject'} material QC for this purchase order?`)) return;
    setSaving(true);
    setError('');
    const fd = new FormData();
    if (file) fd.append('report', file);
    fd.append('observations', observations);
    fd.append('result', result);
    if (result === 'rejected') fd.append('rejection_reason', rejectionReason);
    try {
      await api.post(`/purchase-orders/${poId}/material-qc`, fd);
      onApproved();
    } catch (e) {
      setError(e.response?.data?.error || 'Failed');
      setSaving(false);
    }
  };

  return (
    <div>
      <h3 className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
        <Upload size={16} className="text-purple-600" />
        Material QC Required
      </h3>
      <p className="text-sm text-gray-600 mb-4">
        This PO is pending material quality check. Inspect the goods and submit your decision.
      </p>

      <div className="space-y-3">
        {/* Accept / Reject toggle */}
        <div>
          <label className="label">QC Result *</label>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setResult('accepted')}
              className={`flex-1 py-2 rounded-lg border text-sm font-medium flex items-center justify-center gap-2 transition-colors ${
                result === 'accepted'
                  ? 'bg-green-50 border-green-400 text-green-700'
                  : 'border-gray-200 text-gray-500 hover:border-gray-300'
              }`}
            >
              <CheckCircle size={15} /> Accept
            </button>
            <button
              type="button"
              onClick={() => setResult('rejected')}
              className={`flex-1 py-2 rounded-lg border text-sm font-medium flex items-center justify-center gap-2 transition-colors ${
                result === 'rejected'
                  ? 'bg-red-50 border-red-400 text-red-700'
                  : 'border-gray-200 text-gray-500 hover:border-gray-300'
              }`}
            >
              <XCircle size={15} /> Reject
            </button>
          </div>
        </div>

        {result === 'rejected' && (
          <div>
            <label className="label">Rejection Reason *</label>
            <textarea className="input resize-none" rows={3}
              placeholder="Describe the reason for rejection..."
              value={rejectionReason}
              onChange={e => setRejectionReason(e.target.value)} />
          </div>
        )}

        <div>
          <label className="label">QC Report (PDF or image, optional)</label>
          <label className="flex items-center gap-2 cursor-pointer border border-gray-300 rounded-lg px-3 py-2 hover:border-brand-400 transition-colors">
            <Upload size={15} className="text-gray-400" />
            <span className="text-sm text-gray-600 flex-1 truncate">
              {file ? file.name : 'Click to choose file...'}
            </span>
            <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="hidden"
              onChange={e => setFile(e.target.files[0] || null)} />
          </label>
        </div>

        <div>
          <label className="label">Observations</label>
          <textarea className="input resize-none" rows={2}
            placeholder="Material inspection notes..."
            value={observations}
            onChange={e => setObservations(e.target.value)} />
        </div>

        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}

        <div className="flex justify-end">
          <button
            className={`btn-primary flex items-center gap-2 ${
              result === 'rejected'
                ? 'bg-red-600 hover:bg-red-700 border-red-600'
                : 'bg-purple-600 hover:bg-purple-700 border-purple-600'
            }`}
            onClick={handleSubmit}
            disabled={saving}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : result === 'accepted' ? <CheckCircle size={14} /> : <XCircle size={14} />}
            {saving ? 'Submitting...' : result === 'accepted' ? 'Accept Material' : 'Reject Material'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── PO Chat Panel ─────────────────────────────────────────────────────────────
function POChatPanel({ poId, currentUser }) {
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
    try {
      const r = await api.get(`/purchase-orders/${poId}/messages`);
      setMessages(Array.isArray(r.data) ? r.data : []);
    } catch { setMessages([]); }
    finally { setLoading(false); }
  };

  useEffect(() => { loadMessages(); }, [poId]);
  useEffect(() => { api.get('/auth/users').then(r => setUsers(r.data)).catch(() => {}); }, []);
  useEffect(() => { if (!loading) bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, loading]);

  const handleChange = (e) => {
    const val = e.target.value;
    setNewMsg(val);
    const caret = e.target.selectionStart;
    const textToCaret = val.slice(0, caret);
    const atIdx = textToCaret.lastIndexOf('@');
    if (atIdx !== -1 && (atIdx === 0 || /\s/.test(textToCaret[atIdx - 1]))) {
      const query = textToCaret.slice(atIdx + 1).toLowerCase();
      const hasMatches = query.length === 0 || users.some(u =>
        u.name.toLowerCase().includes(query) || (u.role || '').toLowerCase().includes(query));
      if (hasMatches) { setMentionQuery(query); setMentionPos(atIdx); return; }
    }
    setMentionQuery(null);
  };

  const filteredUsers = mentionQuery !== null
    ? users.filter(u => u.name.toLowerCase().includes(mentionQuery) || (u.role || '').toLowerCase().includes(mentionQuery)).slice(0, 6)
    : [];

  const insertMention = (u) => {
    const before = newMsg.slice(0, mentionPos);
    const after = newMsg.slice(mentionPos + 1 + (mentionQuery?.length || 0));
    const inserted = `@${u.name} `;
    setNewMsg(before + inserted + after);
    setMentionQuery(null);
    setMentionedIds(prev => prev.includes(u.id) ? prev : [...prev, u.id]);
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
      await client.post(`/purchase-orders/${poId}/messages`, fd);
      setNewMsg(''); setMentionQuery(null); setMentionedIds([]); setAttachments([]);
      await loadMessages();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to send message');
    } finally { setSending(false); }
  };

  const handleKey = (e) => {
    if (mentionQuery !== null && filteredUsers.length > 0 && e.key === 'Escape') { setMentionQuery(null); return; }
    if (e.key === 'Enter' && !e.shiftKey && mentionQuery === null) { e.preventDefault(); sendMessage(); }
  };

  const addFiles = async (e) => {
    if (e.target.files?.length) {
      const compressed = await compressImages(e.target.files);
      setAttachments(prev => [...prev, ...compressed]);
    }
    e.target.value = '';
  };

  return (
    <div className="flex flex-col" style={{ height: '440px' }}>
      <div className="px-4 py-2.5 border-b border-gray-50 flex items-center justify-between">
        <span className="text-xs text-gray-400 font-medium uppercase tracking-wide">
          {messages.length} message{messages.length !== 1 ? 's' : ''}
        </span>
        <button onClick={loadMessages} className="text-gray-400 hover:text-gray-600 transition-colors" title="Refresh">
          <RefreshCw size={13} />
        </button>
      </div>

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
            const isMe = msg.user_id === currentUser?.id;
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
                    isMe ? 'bg-brand-600 text-white rounded-tr-sm' : 'bg-gray-100 text-gray-800 rounded-tl-sm'
                  }`}>
                    {msg.message && <MessageText text={msg.message} isMe={isMe} />}
                    {msg.attachments?.length > 0 && (
                      <div className={`flex flex-wrap gap-2 ${msg.message ? 'mt-2' : ''}`}>
                        {msg.attachments.map(att => {
                          const isImage = /\.(jpg|jpeg|png|gif|webp)$/i.test(att.file_name || '');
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

      <div className="border-t border-gray-100 p-3 relative">
        {mentionQuery !== null && filteredUsers.length > 0 && (
          <div className="absolute bottom-full left-3 mb-1 w-56 bg-white border border-gray-200 rounded-xl shadow-lg z-50 overflow-hidden">
            <div className="px-3 py-1.5 bg-gray-50 border-b border-gray-100">
              <span className="text-xs text-gray-400 font-medium">Mention someone</span>
            </div>
            {filteredUsers.map(u => (
              <button key={u.id} type="button"
                className="w-full text-left px-3 py-2 hover:bg-brand-50 flex items-center gap-2 transition-colors"
                onMouseDown={e => { e.preventDefault(); insertMention(u); }}>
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
        <div className="flex gap-2 items-end">
          <input type="file" ref={fileInputRef} className="hidden" multiple
            accept=".jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx"
            onChange={addFiles} />
          <button type="button" onClick={() => fileInputRef.current?.click()}
            className="p-2 text-gray-400 hover:text-brand-600 transition-colors flex-shrink-0" title="Attach files">
            <Paperclip size={16} />
          </button>
          <textarea ref={textareaRef}
            className="input flex-1 resize-none text-sm py-2 leading-snug"
            placeholder="Type a message… use @ to mention someone"
            value={newMsg} onChange={handleChange} onKeyDown={handleKey} rows={2}
            style={{ minHeight: '40px', maxHeight: '80px' }} />
          <button className="btn-primary px-3 py-2 flex-shrink-0"
            disabled={sending || (!newMsg.trim() && !attachments.length)}
            onClick={sendMessage} title="Send">
            <Send size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
