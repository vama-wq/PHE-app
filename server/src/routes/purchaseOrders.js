const router = require('express').Router();
const { setParts, setPartsFor } = require('../lib/inventorySets');
const { clientDb } = require('../lib/bomCorrection');
const { getDB, logActivity } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { uploadPurchaseQC, uploadPurchaseInvoice, uploadPurchaseReceive, uploadPurchaseItemQC, uploadPurchaseItemQCFields, uploadDebitNote, uploadChatAttachments, parseInvoiceOnly, parseQcReportOnly, downloadFromStorage, uploadToStorage, storageFilename } = require('../middleware/upload');
const { markCancelled } = require('../lib/cancelledBill');
const { readInvoice } = require('../lib/invoiceReader');
const { readQcReport, proposeFromReport, printQcReportSheet } = require('../lib/qcReportReader');
const { sameUnit, unitKey, lengthRatio, weightPieceRule, weightStockPerPo, needsSavedConversion, weighAllowance, intoStockQty, isPieceUnit, LENGTH_MM } = require('../lib/units');
const { createNotification } = require('./notifications');
// Owner actions shared with the WhatsApp reply dispatcher (same code, both paths).
const poActions = require('../services/actions/purchaseOrders');

// A shared action said no: answer the way the route always has — 404 for
// something missing, 403 for the wrong role, 400 otherwise — using the route's
// own old message where it had one.
function sendActionError(res, result, oldMessages = {}) {
  const status = result.code === 'not_found' ? 404 : result.code === 'forbidden' ? 403 : 400;
  const fallback = result.code === 'forbidden' ? 'Access denied' : result.message;
  res.status(status).json({ error: oldMessages[result.code] || fallback });
}

// Add a single received PO item's stock to inventory (FIFO lot + moving-average
// cost + transaction). `qty` is the ACTUAL quantity received (entered at QC),
// which may differ from the ordered quantity.
// Some material is BOUGHT in one unit and STOCKED in another — brazing rings
// come in kilograms and go into a heater one ring at a time; copper tube is
// billed in kg and used by the foot. Stock always comes in in the ITEM's unit
// (owner, 3 Oct 2026). When the PO line's unit differs from the item's, QC
// records what 10 of the item's unit come to in the PO's unit ("10 ft = 0.345
// kg") in the same box that otherwise holds the weight of 10 pcs, and that is
// exactly what converts one to the other.
//
// Every such line converts by itself (owner, 23 Dec 2026: "make that happen
// for any that happens to have different po unit and different inventory
// storing unit"), and the box is always just the weight of 10 pcs:
//   same unit           → as it is;
//   lengths (m, ft, in, mm) → their fixed factor (1 ft = 0.3048 m);
//   weight ↔ pieces     → the weight of 10 pcs QC enters (10 pcs = 2.044 kg);
//   anything else       → the conversion saved once on the item for that unit
//                         ("1 kg = 25 ft", "1 set = 1 pc"), set by owner/accounts.
// Returns { same: true }, { same: false, stockPerPo, how, note } (stock units
// one PO unit makes), or { missing: 'weight' | 'saved' }.
const round6 = (v) => Math.round(v * 1e6) / 1e6;
async function resolveConversion(db, poUnit, stockUnit, itemId, kgPer10, pieceLenMm = null) {
  if (sameUnit(poUnit, stockUnit)) return { same: true };
  const len = lengthRatio(poUnit, stockUnit);   // PO units in one stock unit
  if (len) return { same: false, how: 'length', stockPerPo: 1 / len, note: `1 ${stockUnit} = ${round6(len)} ${poUnit}` };
  // Bought in pieces, stocked by length (tube cut to 810 mm pieces): the length
  // of each piece QC wrote on the QC report, for this delivery only — piece
  // lengths change from lot to lot, so a figure saved on the item would be
  // wrong the next time (owner, 1 Jan 2027).
  const lenMm = LENGTH_MM[unitKey(stockUnit)];
  if (isPieceUnit(poUnit) && lenMm && Number(pieceLenMm) > 0) {
    return { same: false, how: 'piece_length', stockPerPo: Number(pieceLenMm) / lenMm, note: `1 ${poUnit} = ${round6(Number(pieceLenMm))} mm (QC report)` };
  }
  if (weightPieceRule(poUnit, stockUnit)) {
    const per = weightStockPerPo(poUnit, stockUnit, kgPer10);
    if (!per) return { missing: 'weight' };
    return { same: false, how: 'weight', stockPerPo: per, note: `10 pcs weigh ${round6(Number(kgPer10))} kg` };
  }
  const saved = itemId ? await db.get('SELECT stock_per_unit FROM inventory_unit_conversions WHERE item_id=$1 AND unit_key=$2', [itemId, unitKey(poUnit)]) : null;
  if (saved && Number(saved.stock_per_unit) > 0) {
    return { same: false, how: 'saved', stockPerPo: Number(saved.stock_per_unit), note: `1 ${poUnit} = ${round6(Number(saved.stock_per_unit))} ${stockUnit}, saved on the item` };
  }
  return { missing: 'saved' };
}

// The saved conversions for a list of PO lines, keyed by line id.
async function savedConversionsFor(db, lines) {
  const ids = [...new Set(lines.map(l => l.inventory_item_id).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await db.all('SELECT item_id, unit_key, stock_per_unit FROM inventory_unit_conversions WHERE item_id = ANY($1)', [ids]);
  const out = new Map();
  for (const l of lines) {
    const r = rows.find(x => x.item_id === l.inventory_item_id && x.unit_key === unitKey(l.unit));
    if (r) out.set(l.id, Number(r.stock_per_unit));
  }
  return out;
}

async function receiveItemStock(db, po, item, userId, qty) {
  if (!item.inventory_item_id) return;
  const q = Number(qty);
  if (!(q > 0)) return;
  // "Don't add to inventory" (owner, 7 Oct 2026 — P PHE 46): the goods pass QC
  // and show on Payments Due like any other, but nothing goes into stock — no
  // lot, no cost change, no "purchase in" line on the item.
  if (po.no_stock) {
    await logActivity(null, null, 'purchase_no_stock',
      `${po.po_number}: "${item.description}" passed QC (${q} ${item.unit || ''}) — not added to inventory (owner's setting on this PO)`, userId);
    return;
  }
  const now = new Date().toISOString();
  const supplier = await db.get('SELECT name FROM suppliers WHERE id=$1', [po.supplier_id]);

  // Landed unit cost = material rate + (transport + local transport + other
  // receipt costs) spread across the received quantity, so stock valuation
  // reflects the true cost — even though transport is also logged as its own
  // Account-Statement expense.
  const baseRate = Number(item.rate) || 0;
  const transport = Number(item.receive_transport_cost) || 0;
  const localTransport = Number(item.receive_local_transport_cost) || 0;
  const other = Number(item.receive_other_cost) || 0;

  // Bought in another unit? Convert here, so stock and the BOM both speak in
  // the item's unit while the PO and the supplier's bill stay in theirs.
  const invRow = await db.get('SELECT unit FROM inventory_items WHERE id=$1', [item.inventory_item_id]);
  const conv = await resolveConversion(db, item.unit, invRow?.unit, item.inventory_item_id, item.qc_weight_10, item.qc_piece_length_mm);
  // Different units but no conversion: adding the PO figure as stock would be
  // badly wrong (61.5 kg becoming "61.5 ft"). Refuse rather than corrupt the
  // stock — QC refuses to save without it anyway.
  if (conv.missing) {
    console.error(`[receiveItemStock] ${po.po_number} "${item.description}": bought in ${item.unit}, stocked in ${invRow?.unit}, but no conversion (${conv.missing}) — stock NOT added`);
    return;
  }
  let stockQty = q, convNote = '';
  if (!conv.same) {
    stockQty = intoStockQty(q * conv.stockPerPo, invRow.unit);   // whole pieces when stocked in pcs
    convNote = ` — ${q} ${item.unit} → ${stockQty} ${invRow.unit} (${conv.note})`;
  }
  if (!(stockQty > 0)) return;

  // Cost is spread over what actually goes into stock: the whole material value
  // plus receipt costs, divided by the pieces (or kg) being added.
  const totalMaterial = baseRate * q;
  const landedUnitCost = Math.round(((totalMaterial + transport + localTransport + other) / stockQty) * 100) / 100;

  await db.run(
    `INSERT INTO inventory_fifo_lots (item_id, po_id, qty_original, qty_remaining, unit_cost, received_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [item.inventory_item_id, po.id, stockQty, stockQty, landedUnitCost, now]
  );
  const inv = await db.get('SELECT current_stock FROM inventory_items WHERE id=$1', [item.inventory_item_id]);
  const newStock = (Number(inv.current_stock) || 0) + stockQty;
  const lots = await db.all('SELECT qty_remaining, unit_cost FROM inventory_fifo_lots WHERE item_id=$1 AND qty_remaining > 0', [item.inventory_item_id]);
  const totalQty = lots.reduce((s, l) => s + Number(l.qty_remaining), 0);
  const totalCost = lots.reduce((s, l) => s + Number(l.qty_remaining) * Number(l.unit_cost), 0);
  const avgCost = totalQty > 0 ? totalCost / totalQty : landedUnitCost;
  await db.run('UPDATE inventory_items SET current_stock=$1, unit_cost=$2 WHERE id=$3',
    [newStock, Math.round(avgCost * 100) / 100, item.inventory_item_id]);
  const landedNote = ` @ landed ₹${landedUnitCost}/${conv.same ? 'u' : invRow.unit}`;
  // What went into stock, on the PO line itself.
  if (item.id) await db.run('UPDATE purchase_order_items SET stock_qty_in=$1, conversion_note=$2 WHERE id=$3', [stockQty, conv.same ? null : conv.note, item.id]);
  await db.run(
    `INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, po_number, supplier_name, notes, created_by)
     VALUES ($1,'purchase_in',$2,$3,$4,$5,$6,$7)`,
    [item.inventory_item_id, stockQty, newStock, po.po_number, supplier?.name || '',
     `PO received (QC approved): ${po.po_number} — qty ${stockQty}${convNote || (Number(item.qty) !== q ? ` of ${item.qty} ordered` : '')}${landedNote}`, userId]
  );

  // Bought as a set (owner, 10 Oct 2026 — heavy terminal pin + 1 HV nut + 2 HV
  // washers): each other part of the set goes into its own stock too, at ₹0 —
  // the set's price stays on the item ordered. Same PO lot link, so deleting the
  // PO reverses them with the rest.
  const parts = await setParts(db, item.inventory_item_id);
  if (parts.length) {
    const setCode = (await db.get('SELECT item_code FROM inventory_items WHERE id=$1', [item.inventory_item_id]))?.item_code || item.description;
    for (const p of parts) {
      const pq = intoStockQty(stockQty * p.per, p.unit);   // whole pieces when the part is stocked in pcs
      if (!(pq > 0)) continue;
      await db.run(
        `INSERT INTO inventory_fifo_lots (item_id, po_id, qty_original, qty_remaining, unit_cost, received_at)
         VALUES ($1,$2,$3,$4,0,$5)`, [p.component_item_id, po.id, pq, pq, now]);
      const ps = Number((await db.get('UPDATE inventory_items SET current_stock = COALESCE(current_stock,0) + $1 WHERE id=$2 RETURNING current_stock',
        [pq, p.component_item_id])).current_stock);
      const pl = await db.all('SELECT qty_remaining, unit_cost FROM inventory_fifo_lots WHERE item_id=$1 AND qty_remaining > 0', [p.component_item_id]);
      const pqty = pl.reduce((a, l) => a + Number(l.qty_remaining), 0);
      const pcost = pl.reduce((a, l) => a + Number(l.qty_remaining) * Number(l.unit_cost), 0);
      await db.run('UPDATE inventory_items SET unit_cost=$1 WHERE id=$2', [pqty > 0 ? Math.round((pcost / pqty) * 100) / 100 : 0, p.component_item_id]);
      await db.run(
        `INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, po_number, supplier_name, notes, created_by)
         VALUES ($1,'purchase_in',$2,$3,$4,$5,$6,$7)`,
        [p.component_item_id, pq, ps, po.po_number, supplier?.name || '',
         `PO received (QC approved): ${po.po_number} — ${pq} as part of the set: ${p.per} per ${setCode} × ${stockQty} (₹0 — the set's price is on ${setCode})`, userId]);
    }
  }
}

// Detect PO items priced above their agreed rate (supplier-link rate), or for
// unlinked items above the most recent PO rate. Returns the list of increases.
async function detectRateIncreases(db, supplierId, items, excludePoId = 0) {
  const increases = [];
  for (const item of items) {
    if (!item.inventory_item_id) continue;
    const newRate = Number(item.rate) || 0;
    if (newRate <= 0) continue;
    let baseline = null, basis = '';
    // A rate only compares with one in the same unit: ₹1,600 a kg is not an
    // increase on ₹55 a foot (owner, 3 Oct 2026). The agreed rate is per the
    // item's own unit.
    const inv = await db.get('SELECT unit FROM inventory_items WHERE id=$1', [item.inventory_item_id]);
    const link = sameUnit(item.unit, inv?.unit)
      ? await db.get('SELECT supplier_price FROM supplier_items WHERE supplier_id=$1 AND inventory_item_id=$2', [supplierId, item.inventory_item_id])
      : null;
    if (link && link.supplier_price != null && Number(link.supplier_price) > 0) {
      baseline = Number(link.supplier_price); basis = 'agreed rate';
    } else {
      const recent = await db.all(
        `SELECT poi.rate, poi.unit FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.po_id
         WHERE poi.inventory_item_id=$1 AND po.id <> $2 ORDER BY po.created_at DESC, poi.id DESC LIMIT 20`,
        [item.inventory_item_id, excludePoId]
      );
      const last = recent.find(r => sameUnit(r.unit || inv?.unit, item.unit || inv?.unit));
      if (last && Number(last.rate) > 0) { baseline = Number(last.rate); basis = 'last PO rate'; }
    }
    if (baseline != null && newRate > baseline) {
      increases.push({ description: item.description, oldRate: baseline, newRate, basis });
    }
  }
  return increases;
}

// Flag a PO as needing owner approval for a rate increase: set the flag, post an
// automated note in the PO chat, and notify owner/admin/accounts (dashboard).
async function flagRateIncrease(db, po, increases, byUserId) {
  await db.run('UPDATE purchase_orders SET rate_increase_pending=TRUE WHERE id=$1', [po.id]);
  const lines = increases.map(i => `• ${i.description}: ₹${i.oldRate} → ₹${i.newRate} (above ${i.basis})`).join('\n');
  await db.run('INSERT INTO purchase_order_messages (po_id, user_id, message) VALUES ($1,$2,$3)',
    [po.id, byUserId, `⚠️ Rate increase needs owner approval before this PO can be sent:\n${lines}`]);
  const recipients = await db.all(`SELECT id FROM users WHERE role IN ('owner','admin','accounts')`);
  const snap = await poActions.rateSnapshot(db, po.id);
  for (const u of recipients) {
    await createNotification(db, {
      userId: u.id, type: 'po_rate_increase',
      title: `Rate increase on ${po.po_number}`,
      body: increases.map(i => `${i.description}: ₹${i.oldRate}→₹${i.newRate}`).join('; '),
      link: `/purchases/${po.id}`, sourceUserId: byUserId,
      ref: { type: 'po_rate', id: po.id, snap },
    });
  }
}

const VALID_DELIVERY_STATUSES = [
  'in_transit', 'material_rejected', 'reconfirm_order',
  'purchase_accepted', 'order_cancelled', 'qc_pending'
];

// Totals (and a PO's standing) live in lib/poSettle.js, shared with the
// startup correction: a short-closed line never counts toward the total.
const { calcTotals, recomputePoTotals, settlePoStatus, settleBillCharges, invoiceKey, adjustmentsTotal } = require('../lib/poSettle');

async function nextPoNumber(db) {
  const last = await db.get('SELECT po_number FROM purchase_orders ORDER BY id DESC LIMIT 1');
  if (!last) return 'P PHE 01';
  const m = last.po_number.match(/P PHE (\d+)/i);
  const n = m ? parseInt(m[1], 10) + 1 : 1;
  return `P PHE ${String(n).padStart(2, '0')}`;
}

router.get('/', authenticate, async (req, res) => {
  const pos = await getDB().all(
    `SELECT po.*, s.name as supplier_name, u.name as created_by_name,
       (SELECT COUNT(*) FROM purchase_debit_notes dn WHERE dn.po_id = po.id AND dn.status='pending') AS pending_debit_notes,
       (SELECT COUNT(*) FROM purchase_debit_notes dn WHERE dn.po_id = po.id AND dn.status='waiting_bill') AS revised_bills_due,
       -- When the goods came and when QC passed them, line by line (owner, 5 Oct 2026)
       d.line_count, d.received_count, d.qc_count,
       d.first_received_at, d.last_received_at, d.first_qc_at, d.last_qc_at
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     JOIN users u ON u.id = po.created_by
     LEFT JOIN LATERAL (
       SELECT COUNT(*) FILTER (WHERE NOT poi.short_closed)::int AS line_count,
              COUNT(*) FILTER (WHERE poi.received)::int AS received_count,
              COUNT(*) FILTER (WHERE poi.qc_status IN ('approved','partial'))::int AS qc_count,
              MIN(poi.received_at) FILTER (WHERE poi.received) AS first_received_at,
              MAX(poi.received_at) FILTER (WHERE poi.received) AS last_received_at,
              MIN(poi.qc_at) FILTER (WHERE poi.qc_status IN ('approved','partial')) AS first_qc_at,
              MAX(poi.qc_at) FILTER (WHERE poi.qc_status IN ('approved','partial')) AS last_qc_at
         FROM purchase_order_items poi WHERE poi.po_id = po.id) d ON TRUE
     ORDER BY po.created_at DESC`
  );
  res.json(pos);
});

router.get('/pending-material-qc', authenticate, authorize('design', 'owner', 'admin'), async (req, res) => {
  const db = getDB();
  // QC users get a restricted view — no supplier name or cost data.
  if (req.user.role === 'design') {
    const pos = await db.all(
      `SELECT po.id, po.po_number, po.status, po.delivery_status, po.created_at,
              (SELECT COUNT(*) FROM purchase_order_items poi WHERE poi.po_id = po.id) AS item_count
       FROM purchase_orders po
       WHERE po.status = 'approved' AND po.delivery_status = 'qc_pending'
       ORDER BY po.created_at DESC`
    );
    return res.json(pos);
  }
  const pos = await db.all(
    `SELECT po.*, s.name as supplier_name, u.name as created_by_name
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     JOIN users u ON u.id = po.created_by
     WHERE po.status = 'approved' AND po.delivery_status = 'qc_pending'
     ORDER BY po.created_at DESC`
  );
  res.json(pos);
});

// ── Purchase payments: monthly "payments due" planning ────────────────────────
// A purchase is payable for the value of goods actually received & QC-approved:
// material (rate × qc_received_qty) plus the PO's Packaging & Forwarding, PLUS
// the PO's IGST %, rounded to the nearest rupee. P&F is on the supplier's bill
// with the goods, so it counts once anything has been received (owner, 30 Sep
// 2026: it used to be left out, so a P&F order showed less than its bill). Note the stored grand_total is on ORDERED qty, so we recompute here on
// received qty. Allocated = Σ of its linked Account-Statement entries (pending
// unpaid-bank + cleared paid-bank). Remaining = payable − allocated; only bills
// with a positive remaining show up. Grouped later by the RECEIVED month. Must
// be defined BEFORE '/:id'.

// Payable (GST-inclusive) for a received value, rounded to the nearest rupee.
const receivedPayable = (material, igstPercent) =>
  Math.round(Number(material || 0) * (1 + Number(igstPercent || 0) / 100));

// Payables BY DELIVERY (owner, 5 Oct 2026). A PO that came in parts is payable
// part by part: its lines are grouped by the month each was received (IST), and
// each part is due in its own month — an early delivery no longer slides into a
// later month with the rest. Each line is valued on its bill (billed qty) or, if
// no bill was read, on what arrived (QC's accepted + rejected count — a blank
// bill means "as arrived"); lines QC passed in full OR in part both count, and a
// rejected share is claimed back by its debit note. Each invoice's packaging &
// forwarding stays with the delivery it came on; any P&F not tied to a bill
// rides with the first part. Payments and advances linked to the PO clear the
// earliest part first. ONE definition for the list and the pay check.
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
async function payableParts(db, pos) {
  const ids = pos.map(p => p.id);
  if (!ids.length) return new Map();
  const rows = await db.all(
    `SELECT poi.po_id,
            to_char(COALESCE(poi.received_at, poi.qc_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month,
            MIN(COALESCE(poi.received_at, poi.qc_at)) AS received_at,
            SUM(poi.rate * COALESCE(poi.billed_qty, poi.qc_received_qty + COALESCE(poi.qc_rejected_qty, 0))) AS material
       FROM purchase_order_items poi
      WHERE poi.po_id = ANY($1) AND poi.qc_status IN ('approved', 'partial') AND poi.qc_received_qty IS NOT NULL
      GROUP BY poi.po_id, 2
      ORDER BY poi.po_id, 2 NULLS LAST`, [ids]);
  // Each invoice's P&F, counted once per invoice (as settleBillCharges does), in
  // the month its delivery was received.
  const pfRows = await db.all(
    `SELECT poi.po_id, poi.invoice_no, poi.invoice_original_name, poi.billed_pf,
            to_char(poi.received_at, 'YYYY-MM-DD') AS received_day,
            to_char(COALESCE(poi.received_at, poi.qc_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month
       FROM purchase_order_items poi
      WHERE poi.po_id = ANY($1) AND poi.received AND poi.billed_pf IS NOT NULL ORDER BY poi.id`, [ids]);
  const byPo = new Map();
  for (const po of pos) {
    const parts = rows.filter(r => r.po_id === po.id && r2(r.material) > 0)
      .map(r => ({ month: r.month || null, received_at: r.received_at, material: r2(r.material) }));
    const pfByInvoice = new Map();   // invoice → { pf, month }
    for (const l of pfRows.filter(x => x.po_id === po.id)) pfByInvoice.set(invoiceKey(l), { pf: Number(l.billed_pf) || 0, month: l.month });
    const pfMonth = new Map();
    for (const { pf, month } of pfByInvoice.values()) pfMonth.set(month, (pfMonth.get(month) || 0) + pf);
    let pfLeft = r2(po.transport_charges);
    for (const pt of parts) { pt.pf = r2(Math.min(pfLeft, pfMonth.get(pt.month) || 0)); pfLeft = r2(pfLeft - pt.pf); }
    if (parts.length && pfLeft > 0) parts[0].pf = r2(parts[0].pf + pfLeft);   // P&F not tied to a bill
    // A packaging charge billed without GST rides with the first part, untaxed.
    if (parts.length) parts[0].packaging_no_gst = r2(po.packaging_no_gst);
    parts.forEach((pt) => { pt.payable = r2(receivedPayable(pt.material + pt.pf, po.igst_percent) + (Number(pt.packaging_no_gst) || 0)); });   // GST on material+P&F only
    // Adjustments (owner, 18 Nov 2026), untaxed: an addition rides with the first
    // part; a deduction comes off the first part, and what it cannot take off
    // carries to the next — whatever is still left stays on the last part.
    let adjLeft = r2(po.adjustments_total);
    parts.forEach((pt, i) => {
      if (!adjLeft) return;
      const last = i === parts.length - 1;
      const take = adjLeft > 0 || last ? adjLeft : Math.max(adjLeft, -pt.payable);
      pt.adjustment = r2(take); pt.payable = r2(pt.payable + take); adjLeft = r2(adjLeft - take);
    });
    let cleared = Number(po.paid_cleared || 0), pending = Number(po.paid_pending || 0);
    parts.forEach((pt) => {
      pt.paid_cleared = r2(Math.max(0, Math.min(cleared, pt.payable))); cleared = r2(cleared - pt.paid_cleared);
      pt.paid_pending = r2(Math.max(0, Math.min(pending, pt.payable - pt.paid_cleared))); pending = r2(pending - pt.paid_pending);
      pt.remaining = r2(pt.payable - pt.paid_cleared - pt.paid_pending);
    });
    byPo.set(po.id, parts);
  }
  return byPo;
}
// The PO's adjustment lines, summed (owner, 18 Nov 2026).
const PO_ADJ_SQL = `COALESCE((SELECT SUM(a.amount) FROM purchase_order_adjustments a WHERE a.po_id = po.id), 0) AS adjustments_total`;
// A payment someone outside the business made (payment_method 'paid_external',
// owner 23 Nov 2026: P PHE 03 "was paid externally") clears the bill like a bank
// payment — it just touches no bank or cash balance.
const PO_PAID_SQL = `
      COALESCE((SELECT SUM(pce.amount) FROM petty_cash_entries pce
                WHERE pce.po_id = po.id AND pce.entry_type = 'expense' AND pce.payment_method IN ('paid_bank', 'paid_external')), 0) AS paid_cleared,
      COALESCE((SELECT SUM(pce.amount) FROM petty_cash_entries pce
                WHERE pce.po_id = po.id AND pce.entry_type = 'expense' AND pce.payment_method = 'unpaid_bank'), 0) AS paid_pending`;

router.get('/payments-due', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const pos = await db.all(`
    SELECT po.id, po.po_number, po.igst_percent, po.transport_charges, po.packaging_no_gst, ${PO_ADJ_SQL}, po.created_at, s.name AS supplier_name, ${PO_PAID_SQL}
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.status NOT IN ('draft', 'rejected')`);
  const parts = await payableParts(db, pos);
  const bills = [];
  for (const po of pos) {
    const list = parts.get(po.id) || [];
    list.forEach((pt, i) => {
      if (!(pt.remaining > 0.009)) return;
      bills.push({
        id: `${po.id}-${pt.month || 'undated'}`, po_id: po.id, po_number: po.po_number, supplier_name: po.supplier_name,
        month: pt.month, received_at: pt.received_at, part_no: i + 1, parts_count: list.length,
        igst_percent: Number(po.igst_percent || 0), material_value: pt.material, packaging_forwarding: pt.pf,
        packaging_no_gst: Number(pt.packaging_no_gst) || 0, adjustment: Number(pt.adjustment) || 0,
        received_value: pt.payable, paid_cleared: pt.paid_cleared, paid_pending: pt.paid_pending, remaining: pt.remaining,
      });
    });
  }
  bills.sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')) || String(a.po_number).localeCompare(String(b.po_number)));
  const total_remaining = r2(bills.reduce((s, b) => s + b.remaining, 0));
  // The rest of the Account Statement's Unpaid Bank (owner, 26 Nov 2026: "make the
  // payments due, with all the unpaid bank that's left"): every unpaid expense NOT
  // linked to a PO — a PO-linked one already shows as Pending on its bill above.
  const other_unpaid = (await db.all(
    `SELECT id, entry_date::text AS entry_date, category, paid_to, description, amount::float AS amount
       FROM petty_cash_entries
      WHERE payment_method='unpaid_bank' AND entry_type='expense' AND po_id IS NULL
      ORDER BY entry_date, id`)).map(e => ({ ...e, amount: r2(e.amount) }));
  const other_unpaid_total = r2(other_unpaid.reduce((t, e) => t + e.amount, 0));
  res.json({ bills, total_remaining, other_unpaid, other_unpaid_total });
});

router.post('/payments-due/pay', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const payments = Array.isArray(req.body.payments) ? req.body.payments : [];
  const entryDate = req.body.entry_date || new Date().toISOString().slice(0, 10);
  if (!payments.length) return res.status(400).json({ error: 'Select at least one bill to pay' });
  const db = getDB();
  try {
    let created = 0;
    const errors = [];
    await db.withTransaction(async (client) => {
      for (const p of payments) {
        const poId = parseInt(p.po_id, 10);
        const amount = Math.round(Number(p.amount) * 100) / 100;
        if (!Number.isInteger(poId) || !(amount > 0)) { errors.push('Invalid payment row skipped'); continue; }
        const po = await client.query(
          `SELECT po.id, po.po_number, po.supplier_id, po.notes, po.igst_percent, po.transport_charges, po.packaging_no_gst, ${PO_ADJ_SQL}, s.name AS supplier_name, ${PO_PAID_SQL}
           FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.id=$1`, [poId]);
        const row = po.rows[0];
        if (!row) { errors.push(`PO ${poId} not found`); continue; }
        // The same parts as the list, read inside this transaction so a second
        // payment on the same PO in this batch sees the first.
        const tx = { all: async (sql, params = []) => (await client.query(sql, params)).rows };
        const parts = (await payableParts(tx, [row])).get(row.id) || [];
        const remaining = r2(parts.reduce((t, pt) => t + pt.remaining, 0));
        if (remaining <= 0) { errors.push(`${row.po_number}: already fully allocated`); continue; }
        // More than this bill's balance (owner, 26 Nov 2026: "i must have paid 626 more
        // in anant enterprise … adjust it for the next bill that is there or add a note
        // if no bill exists"): the payment is recorded in full, the extra comes off the
        // supplier's next bill as an adjustment line, or — when there is no next bill —
        // is noted on this PO for whenever one comes.
        const excess = amount > remaining + 0.009 ? r2(amount - remaining) : 0;
        let desc = `Payment for ${row.po_number}`, carry = null;
        if (excess) {
          const cdb = { get: async (q, p) => (await client.query(q, p)).rows[0], all: async (q, p) => (await client.query(q, p)).rows, run: async (q, p) => client.query(q, p) };
          const others = (await client.query(
            `SELECT po.id, po.po_number, po.status, po.delivery_status, po.igst_percent, po.transport_charges, po.packaging_no_gst, ${PO_ADJ_SQL}, s.name AS supplier_name, ${PO_PAID_SQL}
               FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
              WHERE po.supplier_id=$1 AND po.id<>$2 AND po.status NOT IN ('draft', 'rejected') AND po.delivery_status IS DISTINCT FROM 'order_cancelled'
              ORDER BY po.id`, [row.supplier_id, poId])).rows;
          const oparts = await payableParts(tx, others);
          // A received bill with something left comes first; else the oldest order still to arrive.
          carry = others.find(o => (oparts.get(o.id) || []).some(pt => pt.remaining > 0.009))
               || others.find(o => !['received'].includes(o.status) && !(oparts.get(o.id) || []).length) || null;
          if (carry) {
            desc = `Payment for ${row.po_number} — ₹${excess} more than due, taken off ${carry.po_number}`;
          } else {
            desc = `Payment for ${row.po_number} — ₹${excess} more than due; no next bill yet, noted on the PO`;
            const note = `[${entryDate}] Paid ₹${excess} more than this PO's balance (payment of ₹${amount}) — adjust it against ${row.supplier_name}'s next bill.`;
            await client.query('UPDATE purchase_orders SET notes = CASE WHEN COALESCE(notes,\'\')=\'\' THEN $1 ELSE notes || E\'\\n\' || $1 END WHERE id=$2', [note, poId]);
          }
          if (carry) {
            await insertAdjustments(cdb, carry.id, [{ amount: -excess, ref_po_id: poId,
              reason: `₹${excess} paid in excess on ${row.po_number} (${entryDate}), taken off this bill` }], req.user.id);
            await recomputePoTotals(cdb, carry.id);
            await logActivity(null, null, 'po_updated', `${carry.po_number}: −₹${excess} adjustment — paid in excess on ${row.po_number}`, req.user.id);
          }
        }
        await client.query(
          `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount,
             payment_method, affects_cash, po_id, created_by)
           VALUES ($1,'expense','Purchase Payment',$2,$3,$4,'unpaid_bank',FALSE,$5,$6)`,
          [entryDate, desc, row.supplier_name, amount, poId, req.user.id]);
        created += 1;
        if (excess) errors.push(`${row.po_number}: ₹${excess} more than due — ${carry ? `taken off ${carry.po_number}` : 'no next bill, noted on the PO'}`);
      }
      if (created === 0) throw new Error(errors[0] || 'No valid payments to record');
    });
    await logActivity(null, null, 'purchase_payments_planned', `${created} purchase payment(s) sent to unpaid bank`, req.user.id);
    res.status(201).json({ created, warnings: errors });
  } catch (e) {
    res.status(400).json({ error: e.message || 'Failed to record payments' });
  }
});

// Record an ADVANCE against a PO before goods are received. Logs one Unpaid-Bank
// Account-Statement entry linked to the PO (two-step: the owner later marks it
// Paid, which deducts the Bank). Because it's linked by po_id, the advance auto-
// nets against the PO's received payable later — so it can't be double-paid.
router.post('/:id/advance', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const poId = parseInt(req.params.id, 10);
  const amount = Math.round(Number(req.body.amount) * 100) / 100;
  const entryDate = req.body.entry_date || new Date().toISOString().slice(0, 10);
  const note = (req.body.note || '').trim();
  if (!Number.isInteger(poId)) return res.status(400).json({ error: 'Invalid PO' });
  if (!(amount > 0)) return res.status(400).json({ error: 'Enter a valid advance amount' });
  const db = getDB();
  const po = await db.get(
    `SELECT po.po_number, po.status, s.name AS supplier_name
       FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.id=$1`, [poId]);
  if (!po) return res.status(404).json({ error: 'PO not found' });
  if (['draft', 'rejected'].includes(po.status)) return res.status(400).json({ error: 'Advance can be recorded only on an active PO' });
  const r = await db.insert(
    `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount,
       payment_method, affects_cash, po_id, created_by)
     VALUES ($1,'expense','Purchase Payment',$2,$3,$4,'unpaid_bank',FALSE,$5,$6)`,
    [entryDate, `Advance for ${po.po_number}${note ? ` — ${note}` : ''}`, po.supplier_name, amount, poId, req.user.id]);
  await logActivity(null, null, 'purchase_advance', `Advance ₹${amount} logged for ${po.po_number} (unpaid bank)`, req.user.id);
  res.status(201).json({ id: r.lastInsertRowid });
});

// "Don't add to inventory" on a PO (owner, 7 Oct 2026): the owner turns it on
// or off until the first line passes QC. After that the stock has (or has not)
// been added, and switching would leave the PO and the stock out of step.
router.put('/:id/no-stock', authenticate, authorize('owner'), async (req, res) => {
  const db = getDB();
  const on = req.body.no_stock === true || req.body.no_stock === 'true';
  const po = await db.get('SELECT id, po_number, no_stock FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'PO not found' });
  const passed = await db.get(
    "SELECT COUNT(*)::int AS n FROM purchase_order_items WHERE po_id=$1 AND qc_status IN ('approved','partial')", [po.id]);
  if (passed.n) {
    return res.status(400).json({ error: `A line on ${po.po_number} has already passed QC, so whether it went into stock is settled — this can't be changed now.` });
  }
  if (!!po.no_stock === on) return res.json({ no_stock: on });
  await db.run('UPDATE purchase_orders SET no_stock=$1 WHERE id=$2', [on, po.id]);
  await logActivity(null, null, 'purchase_no_stock', on
    ? `${po.po_number}: "Don't add to inventory" turned ON — QC will not add these goods to stock; they still show on Payments Due`
    : `${po.po_number}: "Don't add to inventory" turned OFF — QC adds these goods to stock as usual`, req.user.id);
  res.json({ no_stock: on });
});

router.get('/:id', authenticate, async (req, res) => {
  const db = getDB();

  // QC (design) users get a restricted view: PO number + items (name, qty,
  // drawing, QC fields) only — no supplier, rates, costs, totals, or invoice.
  if (req.user.role === 'design') {
    const po = await db.get('SELECT id, po_number, status, delivery_status FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const items = await db.all(
      `SELECT poi.id, poi.description, poi.qty, poi.unit, poi.received, poi.received_at, poi.qc_at,
              poi.qc_status, poi.qc_weight_10, poi.qc_received_qty, poi.qc_rejected_qty, poi.qc_image_file, poi.qc_image_name,
              poi.qc_observations, poi.qc_rejection_reason, poi.repair_sent_at, poi.repair_reason,
              poi.qc_report_file, poi.qc_piece_length_mm, poi.stock_qty_in, poi.conversion_note,
              ii.item_code, ii.name as item_name, ii.unit as item_unit, ii.category as item_category,
              ii.drawing_file, ii.drawing_original_name
       FROM purchase_order_items poi
       LEFT JOIN inventory_items ii ON ii.id = poi.inventory_item_id
       WHERE poi.po_id = $1 ORDER BY poi.id`,
      [req.params.id]
    );
    { const ids = (await db.all('SELECT id, inventory_item_id, unit FROM purchase_order_items WHERE po_id=$1', [req.params.id]));
      const sp = await setPartsFor(db, ids.map(i => i.inventory_item_id));
      const cv = await savedConversionsFor(db, ids);
      for (const i of items) { i.set_parts = sp.get(ids.find(x => x.id === i.id)?.inventory_item_id) || []; i.unit_conversion = cv.get(i.id) ?? null; } }
    return res.json({ ...po, qc_limited: true, items });
  }

  const po = await db.get(
    `SELECT po.*, s.name as supplier_name, s.address as supplier_address,
            s.gst_no as supplier_gst, s.phone as supplier_phone,
            s.email as supplier_email, u.name as created_by_name
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     JOIN users u ON u.id = po.created_by
     WHERE po.id = $1`,
    [req.params.id]
  );
  if (!po) return res.status(404).json({ error: 'Not found' });

  const items = await db.all(
    `SELECT poi.*, ii.item_code, ii.name as item_name, ii.unit as item_unit, ii.category as item_category,
            ii.drawing_file, ii.drawing_original_name
     FROM purchase_order_items poi
     LEFT JOIN inventory_items ii ON ii.id = poi.inventory_item_id
     WHERE poi.po_id = $1
     ORDER BY poi.id`,
    [req.params.id]
  );
  // Items bought as a set: the other parts QC puts into stock with them.
  { const sp = await setPartsFor(db, items.map(i => i.inventory_item_id)); for (const i of items) i.set_parts = sp.get(i.inventory_item_id) || []; }
  // The conversion saved on the item for the unit each line is bought in.
  { const cv = await savedConversionsFor(db, items); for (const i of items) i.unit_conversion = cv.get(i.id) ?? null; }

  const materialQc = await db.get(
    `SELECT pmq.*, u.name as created_by_name
     FROM purchase_material_qc pmq
     LEFT JOIN users u ON u.id = pmq.created_by
     WHERE pmq.po_id = $1
     ORDER BY pmq.created_at DESC LIMIT 1`,
    [req.params.id]
  );

  // Purchase payments (advances before receipt + bill payments after) linked to
  // this PO — so the page can show what's been paid/pending against it.
  const payments = await db.all(
    `SELECT id, entry_date, amount, payment_method, description, created_at
       FROM petty_cash_entries WHERE po_id = $1 AND entry_type = 'expense'
      ORDER BY entry_date, id`, [req.params.id]);
  const sumBy = (m) => Math.round(payments.filter(p => p.payment_method === m).reduce((s, p) => s + Number(p.amount), 0) * 100) / 100;

  // Rejection photos per item + the PO's debit notes (pending & raised)
  if (items.length) {
    const rej = await db.all('SELECT * FROM purchase_item_rejection_photos WHERE item_id = ANY($1) ORDER BY id',
      [items.map(i => i.id)]);
    items.forEach(i => { i.rejection_photos = rej.filter(r => r.item_id === i.id); });
  }
  const debitNotes = await db.all(
    `SELECT dn.*, poi.description AS item_description, u.name AS raised_by_name, cu.name AS closed_by_name
       FROM purchase_debit_notes dn
       LEFT JOIN purchase_order_items poi ON poi.id = dn.po_item_id
       LEFT JOIN users u ON u.id = dn.raised_by
       LEFT JOIN users cu ON cu.id = dn.closed_by
      WHERE dn.po_id = $1 ORDER BY dn.id`, [req.params.id]);
  // Bills replaced by a revised one — kept, marked CANCELLED (owner, 1 Jan 2027).
  const cancelledBills = await db.all(
    `SELECT b.id, b.invoice_no, b.file_path, b.original_name, b.marked, b.replaced_by_name, b.cancelled_at, u.name AS cancelled_by_name
       FROM purchase_cancelled_bills b LEFT JOIN users u ON u.id = b.cancelled_by
      WHERE b.po_id = $1 ORDER BY b.id`, [req.params.id]).catch(() => []);

  const adjustments = await db.all(
    `SELECT a.id, a.amount, a.reason, a.ref_po_id, rp.po_number AS ref_po_number, a.created_at, u.name AS created_by_name
       FROM purchase_order_adjustments a
       LEFT JOIN purchase_orders rp ON rp.id = a.ref_po_id
       LEFT JOIN users u ON u.id = a.created_by
      WHERE a.po_id = $1 ORDER BY a.id`, [req.params.id]);

  res.json({ ...po, items, material_qc: materialQc || null, debit_notes: debitNotes, cancelled_bills: cancelledBills, adjustments,
    // Paid — External (someone outside the business paid it, owner 23 Nov 2026) counts as paid.
    payments, paid_cleared: Math.round((sumBy('paid_bank') + sumBy('paid_external')) * 100) / 100, paid_pending: sumBy('unpaid_bank') });
});

// Ship To (owner, 30 Oct 2026): "billing is me but shipping address is another
// company". null = deliver to us, as before; otherwise the company the supplier
// ships to — its name and address required, GSTIN and contact optional. The PO
// keeps us as the billing party; the printed PO shows both.
function shipToFrom(raw) {
  if (raw == null || raw === '' || raw === false) return { value: null };
  const t = (v, max) => String(v ?? '').trim().slice(0, max);
  const st = { name: t(raw.name, 200), address: t(raw.address, 1000), gstin: t(raw.gstin, 30).toUpperCase(), contact: t(raw.contact, 200) };
  if (!st.name && !st.address && !st.gstin && !st.contact) return { value: null };
  if (!st.name || !st.address) return { error: 'Ship To needs the company name and its address' };
  return { value: st };
}

// Adjustment lines (owner, 18 Nov 2026): earlier costs to be borne by the other
// party, settled on this PO. amount + (we pay the supplier more) or − (we pay
// less), never 0; a reason always; optionally the earlier PO it is about.
function adjustmentFrom(raw) {
  const amount = Math.round(Number(raw?.amount) * 100) / 100;
  const reason = String(raw?.reason ?? '').trim().slice(0, 300);
  const ref = raw?.ref_po_id == null || raw.ref_po_id === '' ? null : parseInt(raw.ref_po_id, 10);
  if (!Number.isFinite(amount) || amount === 0) return { error: 'Each adjustment needs an amount — + or −, not 0' };
  if (Math.abs(amount) > 1e9) return { error: 'Adjustment amount is too large' };
  if (!reason) return { error: 'Each adjustment needs a reason' };
  if (ref != null && !Number.isInteger(ref)) return { error: 'The earlier PO for an adjustment is not valid' };
  return { value: { amount, reason, ref_po_id: ref } };
}
function adjustmentsFrom(raw) {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: 'Adjustments must be a list' };
  const out = [];
  for (const a of raw) { const r = adjustmentFrom(a); if (r.error) return r; out.push(r.value); }
  return { value: out };
}
const sumAdj = (list) => Math.round(list.reduce((t, a) => t + a.amount, 0) * 100) / 100;
async function insertAdjustments(db, poId, list, userId) {
  for (const a of list) {
    await db.run('INSERT INTO purchase_order_adjustments (po_id, amount, reason, ref_po_id, created_by) VALUES ($1,$2,$3,$4,$5)',
      [poId, a.amount, a.reason, a.ref_po_id, userId]);
  }
}
const adjWords = (a) => `${a.amount > 0 ? '+' : '−'}₹${Math.abs(a.amount)} (${a.reason})`;

router.post('/', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const { supplier_id, items, transport_charges, igst_percent, notes, expected_delivery_date } = req.body;
  if (!supplier_id) return res.status(400).json({ error: 'Supplier is required' });
  if (!items || items.length === 0) return res.status(400).json({ error: 'At least one item is required' });
  const shipTo = shipToFrom(req.body.ship_to);
  if (shipTo.error) return res.status(400).json({ error: shipTo.error });

  const db = getDB();
  const igst = igst_percent !== undefined ? Number(igst_percent) : 18;
  const tc = Number(transport_charges || 0);
  const pkgNoGst = Number(req.body.packaging_no_gst || 0);
  const adj = adjustmentsFrom(req.body.adjustments);
  if (adj.error) return res.status(400).json({ error: adj.error });
  const { subtotal, igstAmount, grandTotal, roundOff } = calcTotals(items, tc, igst, pkgNoGst, sumAdj(adj.value));
  const poNumber = await nextPoNumber(db);

  const r = await db.insert(
    `INSERT INTO purchase_orders
       (po_number, supplier_id, transport_charges, igst_percent, subtotal, igst_amount, round_off, grand_total,
        notes, expected_delivery_date, created_by, packaging_no_gst, ship_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [poNumber, supplier_id, tc, igst, subtotal, igstAmount, roundOff, grandTotal,
     notes||null, expected_delivery_date||null, req.user.id, pkgNoGst, shipTo.value ? JSON.stringify(shipTo.value) : null]
  );

  const poId = r.lastInsertRowid;
  for (const item of items) {
    await db.run(
      `INSERT INTO purchase_order_items (po_id, inventory_item_id, description, unit, qty, rate, amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [poId, item.inventory_item_id||null, item.description, item.unit||null,
       Number(item.qty), Number(item.rate), Number(item.amount)]
    );
  }
  await insertAdjustments(db, poId, adj.value, req.user.id);
  if (adj.value.length) await logActivity(null, null, 'po_updated', `PO ${poNumber}: adjustment(s) ${adj.value.map(adjWords).join(', ')}`, req.user.id);

  const increases = await detectRateIncreases(db, supplier_id, items, 0);
  if (increases.length) await flagRateIncrease(db, { id: poId, po_number: poNumber }, increases, req.user.id);

  res.json({ id: poId, po_number: poNumber, rateIncreasePending: increases.length > 0 });
});

router.put('/:id', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (!['draft', 'rejected'].includes(po.status)) {
    return res.status(400).json({ error: 'Only draft or rejected POs can be edited' });
  }

  const { supplier_id, items, transport_charges, igst_percent, notes, expected_delivery_date } = req.body;
  if (!items || items.length === 0) return res.status(400).json({ error: 'At least one item is required' });
  // A caller that sends no ship_to keeps the PO's own.
  const shipTo = req.body.ship_to === undefined ? { value: po.ship_to || null } : shipToFrom(req.body.ship_to);
  if (shipTo.error) return res.status(400).json({ error: shipTo.error });

  const igst = igst_percent !== undefined ? Number(igst_percent) : po.igst_percent;
  const tc = Number(transport_charges !== undefined ? transport_charges : po.transport_charges);
  const pkgNoGst = Number(req.body.packaging_no_gst !== undefined ? req.body.packaging_no_gst : po.packaging_no_gst) || 0;
  // A caller that sends no adjustments keeps the PO's own.
  const adj = req.body.adjustments === undefined ? { value: null } : adjustmentsFrom(req.body.adjustments);
  if (adj.error) return res.status(400).json({ error: adj.error });
  const adjSum = adj.value ? sumAdj(adj.value) : await adjustmentsTotal(db, po.id);
  const { subtotal, igstAmount, grandTotal, roundOff } = calcTotals(items, tc, igst, pkgNoGst, adjSum);

  await db.run(
    `UPDATE purchase_orders SET
       supplier_id=$1, transport_charges=$2, igst_percent=$3, subtotal=$4,
       igst_amount=$5, round_off=$6, grand_total=$7, notes=$8, expected_delivery_date=$9, status='draft', packaging_no_gst=$11,
       ship_to=$12
     WHERE id=$10`,
    [supplier_id||po.supplier_id, tc, igst, subtotal, igstAmount, roundOff, grandTotal,
     notes||null, expected_delivery_date||po.expected_delivery_date||null, po.id, pkgNoGst,
     shipTo.value ? JSON.stringify(shipTo.value) : null]
  );

  await db.run('DELETE FROM purchase_order_items WHERE po_id=$1', [po.id]);
  for (const item of items) {
    await db.run(
      `INSERT INTO purchase_order_items (po_id, inventory_item_id, description, unit, qty, rate, amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [po.id, item.inventory_item_id||null, item.description, item.unit||null,
       Number(item.qty), Number(item.rate), Number(item.amount)]
    );
  }
  if (adj.value) {
    const before = await db.all('SELECT amount, reason FROM purchase_order_adjustments WHERE po_id=$1 ORDER BY id', [po.id]);
    await db.run('DELETE FROM purchase_order_adjustments WHERE po_id=$1', [po.id]);
    await insertAdjustments(db, po.id, adj.value, req.user.id);
    const was = before.map(a => adjWords({ amount: Number(a.amount), reason: a.reason })).join(', ') || 'none';
    const now = adj.value.map(adjWords).join(', ') || 'none';
    if (was !== now) await logActivity(null, null, 'po_updated', `PO ${po.po_number}: adjustments ${was} → ${now}`, req.user.id);
  }

  // Re-evaluate the rate-increase gate after the edit.
  const increases = await detectRateIncreases(db, supplier_id || po.supplier_id, items, po.id);
  if (increases.length) {
    if (!po.rate_increase_pending) await flagRateIncrease(db, { id: po.id, po_number: po.po_number }, increases, req.user.id);
    else await db.run('UPDATE purchase_orders SET rate_increase_pending=TRUE WHERE id=$1', [po.id]);
  } else {
    await db.run('UPDATE purchase_orders SET rate_increase_pending=FALSE WHERE id=$1', [po.id]);
  }

  res.json({ message: 'Updated', rateIncreasePending: increases.length > 0 });
});

// Packaging & forwarding is the one PO figure the supplier routinely revises
// between order and delivery, so purchase can correct it on its own — but only
// until goods start arriving. Once anything is received the PO's value is
// settled against what was actually delivered, and the landed-cost and
// payments figures are derived from it, so the amount freezes.
router.put('/:id/packaging-forwarding', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });

  const amount = Number(req.body.transport_charges);
  if (!Number.isFinite(amount) || amount < 0) {
    return res.status(400).json({ error: 'Enter a valid packaging & forwarding amount (0 or more)' });
  }
  if (po.status === 'received') {
    return res.status(400).json({ error: 'This PO is fully received — packaging & forwarding can no longer be changed.' });
  }
  const anyReceived = await db.get(
    'SELECT COUNT(*)::int AS n FROM purchase_order_items WHERE po_id=$1 AND received = TRUE', [po.id]);
  if (anyReceived.n) {
    return res.status(400).json({
      error: `Cannot change packaging & forwarding — ${anyReceived.n} item(s) on this PO have already been received.`,
      code: 'ALREADY_RECEIVING',
    });
  }

  // Recompute exactly as the PO form does, from the items as they stand — a
  // short-closed balance is not coming, so it does not count.
  const items = await db.all('SELECT amount FROM purchase_order_items WHERE po_id=$1 AND NOT short_closed', [po.id]);
  const { subtotal, igstAmount, grandTotal, roundOff } =
    calcTotals(items.map(i => ({ amount: Number(i.amount) || 0 })), amount, Number(po.igst_percent) || 0, Number(po.packaging_no_gst) || 0,
      await adjustmentsTotal(db, po.id));

  await db.run(
    `UPDATE purchase_orders SET transport_charges=$1, subtotal=$2, igst_amount=$3, round_off=$4, grand_total=$5
      WHERE id=$6`,
    [amount, subtotal, igstAmount, roundOff, grandTotal, po.id]);

  await logActivity(null, null, 'po_updated',
    `PO ${po.po_number}: packaging & forwarding changed ₹${Number(po.transport_charges) || 0} → ₹${amount} (total now ₹${grandTotal})`,
    req.user.id);
  res.json({ message: 'Packaging & forwarding updated', subtotal, igst_amount: igstAmount, round_off: roundOff, grand_total: grandTotal });
});

// A packaging charge the supplier adds WITHOUT GST (owner, 16 Oct 2026): added
// to the PO total after GST, and owed in full on Payments Due. It is not part
// of the material cost, so it does not change any item's landed/unit cost —
// which is why it can be set even after the PO is received.
router.put('/:id/packaging-no-gst', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (['draft', 'rejected'].includes(po.status)) {
    return res.status(400).json({ error: 'Set packaging on a draft PO from the PO form; this is for after it is sent/received.' });
  }
  const amount = Number(req.body.packaging_no_gst);
  if (!Number.isFinite(amount) || amount < 0) {
    return res.status(400).json({ error: 'Enter a valid packaging amount (0 or more)' });
  }
  const before = Number(po.packaging_no_gst) || 0;
  await db.run('UPDATE purchase_orders SET packaging_no_gst=$1 WHERE id=$2', [amount, po.id]);
  const t = await recomputePoTotals(db, po.id);
  await logActivity(null, null, 'po_updated',
    `PO ${po.po_number}: packaging (no GST) changed ₹${before} → ₹${amount} (total now ₹${t ? t.grandTotal : '?'})`, req.user.id);
  res.json({ message: 'Packaging (no GST) updated', grand_total: t ? t.grandTotal : null });
});

// Adjustments on a sent / received PO (owner, 18 Nov 2026). A draft takes its
// adjustments on the PO form; once sent they are added and removed here — a
// billing figure, so it can change after the goods arrive (like packaging
// without GST). Each add / remove recomputes the total and is logged.
router.post('/:id/adjustments', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT id, po_number, status, supplier_id FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (['draft', 'rejected'].includes(po.status)) {
    return res.status(400).json({ error: 'Add adjustments on a draft PO from the PO form; this is for after it is sent.' });
  }
  const a = adjustmentFrom(req.body);
  if (a.error) return res.status(400).json({ error: a.error });
  if (a.value.ref_po_id != null) {
    const ref = await db.get('SELECT id FROM purchase_orders WHERE id=$1', [a.value.ref_po_id]);
    if (!ref) return res.status(400).json({ error: 'The earlier PO for this adjustment was not found' });
    if (ref.id === po.id) return res.status(400).json({ error: 'An adjustment cannot refer to the same PO' });
  }
  const t = await db.withTransaction(async (client) => {
    const cdb = { get: async (q, p) => (await client.query(q, p)).rows[0], all: async (q, p) => (await client.query(q, p)).rows,
      run: async (q, p) => client.query(q, p) };
    await insertAdjustments(cdb, po.id, [a.value], req.user.id);
    return recomputePoTotals(cdb, po.id);
  });
  await logActivity(null, null, 'po_updated', `PO ${po.po_number}: adjustment added ${adjWords(a.value)} (total now ₹${t ? t.grandTotal : '?'})`, req.user.id);
  res.status(201).json({ message: 'Adjustment added', grand_total: t ? t.grandTotal : null });
});

router.delete('/:id/adjustments/:adjId', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT id, po_number, status FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (['draft', 'rejected'].includes(po.status)) {
    return res.status(400).json({ error: 'Change a draft PO\'s adjustments on the PO form.' });
  }
  const adj = await db.get('SELECT id, amount, reason FROM purchase_order_adjustments WHERE id=$1 AND po_id=$2', [req.params.adjId, po.id]);
  if (!adj) return res.status(404).json({ error: 'Adjustment not found on this PO' });
  const t = await db.withTransaction(async (client) => {
    const cdb = { get: async (q, p) => (await client.query(q, p)).rows[0], all: async (q, p) => (await client.query(q, p)).rows,
      run: async (q, p) => client.query(q, p) };
    await cdb.run('DELETE FROM purchase_order_adjustments WHERE id=$1', [adj.id]);
    return recomputePoTotals(cdb, po.id);
  });
  await logActivity(null, null, 'po_updated',
    `PO ${po.po_number}: adjustment removed ${adjWords({ amount: Number(adj.amount), reason: adj.reason })} (total now ₹${t ? t.grandTotal : '?'})`, req.user.id);
  res.json({ message: 'Adjustment removed', grand_total: t ? t.grandTotal : null });
});

router.put('/:id/send', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (!['draft', 'rejected'].includes(po.status)) {
    return res.status(400).json({ error: 'Only draft or rejected POs can be sent' });
  }
  if (po.rate_increase_pending) {
    return res.status(400).json({ error: 'This PO has a rate increase that needs owner approval before it can be sent.' });
  }
  await db.run("UPDATE purchase_orders SET status='sent', sent_at=NOW() WHERE id=$1", [po.id]);
  res.json({ message: 'PO marked as sent' });
});

// Owner approves a flagged rate increase, unlocking "Mark as Sent".
// The work lives in services/actions/purchaseOrders.js (shared with WhatsApp).
router.put('/:id/approve-rate', authenticate, authorize('owner'), async (req, res) => {
  try {
    const r = await poActions.approveRateIncrease(getDB(), { poId: req.params.id, actor: req.user, via: 'app' });
    if (!r.ok) return sendActionError(res, r, { not_found: 'Not found', already_done: 'No pending rate increase on this PO' });
    res.json({ message: 'Rate increase approved' });
  } catch (e) {
    console.error('[po/approve-rate] error:', e);
    res.status(500).json({ error: 'Failed to approve the rate increase' });
  }
});

// Owner says no to a flagged rate increase (owner decision 30 Sep 2026): the
// "no" (with the owner's note, if any) goes into the PO chat for the buyer and
// the PO stays blocked until the rates are revised.
router.put('/:id/decline-rate', authenticate, authorize('owner'), async (req, res) => {
  try {
    const r = await poActions.declineRateIncrease(getDB(), {
      poId: req.params.id, actor: req.user, note: req.body?.note, via: 'app',
    });
    if (!r.ok) return sendActionError(res, r, { not_found: 'Not found', already_done: 'No pending rate increase on this PO' });
    res.json({ message: 'Rate increase declined — the buyer has been asked to revise the rates' });
  } catch (e) {
    console.error('[po/decline-rate] error:', e);
    res.status(500).json({ error: 'Failed to decline the rate increase' });
  }
});

router.put('/:id/approve', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (po.status !== 'sent') return res.status(400).json({ error: 'PO must be in sent status to approve' });

  const { expected_delivery_date } = req.body;

  // On approval the PO automatically enters "Purchase Accepted".
  await db.run(
    `UPDATE purchase_orders SET
       status='approved', approved_at=NOW(),
       delivery_status='purchase_accepted', expected_delivery_date=COALESCE($1, expected_delivery_date)
     WHERE id=$2`,
    [expected_delivery_date||null, po.id]
  );

  // Sync the supplier-item link rate to this PO's approved rate. If an item's
  // final rate differs from the rate stored on the supplier↔item link, update
  // the link so the catalog always reflects the latest approved price.
  // The link's price is per the item's own unit, so a line bought in another
  // unit (₹/kg for a tube stocked in feet) never overwrites it (3 Oct 2026).
  let ratesUpdated = 0;
  const poItems = await db.all(
    `SELECT poi.inventory_item_id, poi.rate, poi.unit, ii.unit AS stock_unit FROM purchase_order_items poi
       JOIN inventory_items ii ON ii.id = poi.inventory_item_id WHERE poi.po_id=$1`, [po.id]);
  for (const it of poItems) {
    if (!sameUnit(it.unit, it.stock_unit)) continue;
    const link = await db.get('SELECT supplier_price FROM supplier_items WHERE supplier_id=$1 AND inventory_item_id=$2', [po.supplier_id, it.inventory_item_id]);
    if (link && Number(link.supplier_price) !== Number(it.rate)) {
      await db.run('UPDATE supplier_items SET supplier_price=$1 WHERE supplier_id=$2 AND inventory_item_id=$3', [Number(it.rate), po.supplier_id, it.inventory_item_id]);
      ratesUpdated++;
    }
  }

  res.json({ message: 'PO approved', ratesUpdated });
});

router.put('/:id/reject', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (po.status !== 'sent') return res.status(400).json({ error: 'PO must be in sent status to reject' });
  await db.run("UPDATE purchase_orders SET status='rejected' WHERE id=$1", [po.id]);
  res.json({ message: 'PO rejected — edit and resend' });
});

router.put('/:id/delivery-status', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const db = getDB();
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (po.status !== 'approved') return res.status(400).json({ error: 'PO must be approved to update delivery status' });

  const { delivery_status, expected_delivery_date } = req.body;
  // After approval only In Transit or Order Cancelled are manual options.
  // "Received" is its own action (requires an invoice) and QC is automatic.
  if (!['in_transit', 'order_cancelled'].includes(delivery_status)) {
    return res.status(400).json({ error: 'Invalid delivery status' });
  }
  if (!['purchase_accepted', 'in_transit'].includes(po.delivery_status)) {
    return res.status(400).json({ error: 'Delivery status can no longer be changed for this PO' });
  }

  await db.run(
    `UPDATE purchase_orders SET delivery_status=$1,
       expected_delivery_date=COALESCE($2, expected_delivery_date)
     WHERE id=$3`,
    [delivery_status, expected_delivery_date||null, po.id]
  );
  res.json({ message: 'Delivery status updated' });
});

// Owner decides on an over-receipt. Approving raises the PO line to what
// actually arrived and recomputes the PO's totals, so the document, the stock
// and the payable all agree. Rejecting keeps the line at the ordered quantity —
// only that much is treated as received.
// The work lives in services/actions/purchaseOrders.js (shared with WhatsApp).
router.put('/:id/items/:itemId/over-qty', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const approve = req.body?.approve !== false;
    const r = await poActions.decideOverReceipt(db, {
      poItemId: req.params.itemId, poId: po.id, approve, actor: req.user, via: 'app',
    });
    if (!r.ok) return sendActionError(res, r, { not_found: 'Item not found', already_done: 'Nothing pending on this item' });
    if (r.data.approved) return res.json({ message: `Extra accepted — PO updated to ₹${r.data.grandTotal}` });
    res.json({ message: 'Extra declined — only the ordered quantity stands' });
  } catch (e) {
    console.error('over-qty error:', e);
    res.status(500).json({ error: 'Failed to record the decision' });
  }
});

// Short-close an open balance the supplier never delivered. Owner or accounts
// (accounts since 30 Sep 2026 — the owner is notified when they do). The line
// stays on the QC view with its reason, but the PO changes to the actual
// numbers as final: the balance leaves the total, and once nothing else is
// outstanding the PO closes — received, or cancelled when nothing came at all.
router.put('/:id/items/:itemId/short-close', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const item = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.received) return res.status(400).json({ error: 'This item was received — it cannot be short-closed' });
    if (item.short_closed) return res.status(400).json({ error: 'This balance is already short-closed' });
    const reason = (req.body?.reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Give a reason — it goes on the PO record' });
    await db.run('UPDATE purchase_order_items SET short_closed=TRUE, short_close_reason=$1 WHERE id=$2', [reason, item.id]);
    const { grandTotal } = await recomputePoTotals(db, po.id);
    const state = await settlePoStatus(db, po.id);
    const outcome = state === 'cancelled' ? ' Nothing is left on the PO, so it is cancelled.'
      : state === 'received' ? ' Nothing else is outstanding, so the PO is closed as received.' : '';
    await logActivity(null, null, 'po_short_closed',
      `${po.po_number}: "${item.description}" balance of ${item.qty} short-closed by ${req.user.name} — ${reason}. PO total now ₹${grandTotal}.${outcome}`,
      req.user.id);
    if (req.user.role !== 'owner') {
      try {
        const owners = await db.all("SELECT id FROM users WHERE role='owner'");
        for (const o of owners) {
          await createNotification(db, {
            userId: o.id, type: 'po_short_closed',
            title: `Short-closed on ${po.po_number}`,
            body: `${req.user.name} short-closed ${item.qty} of "${item.description}" — ${reason}. PO total now ₹${grandTotal}.${outcome}`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('short-close notify failed:', e.message); }
    }
    res.json({ message: `Balance short-closed — PO total now ₹${grandTotal}.${outcome}`, grand_total: grandTotal, state });
  } catch (e) {
    console.error('short-close error:', e);
    res.status(500).json({ error: 'Failed to short-close the balance' });
  }
});

// Reopen a short-closed balance — a mistake, or the supplier is sending it
// after all. Owner only. The line counts toward the PO again and the PO goes
// back to waiting for it.
router.put('/:id/items/:itemId/reopen', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const item = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (!item.short_closed) return res.status(400).json({ error: 'This line is not short-closed' });
    await db.run('UPDATE purchase_order_items SET short_closed=FALSE, short_close_reason=NULL WHERE id=$1', [item.id]);
    const { grandTotal } = await recomputePoTotals(db, po.id);
    await settlePoStatus(db, po.id);
    await logActivity(null, null, 'po_short_close_reopened',
      `${po.po_number}: "${item.description}" balance of ${item.qty} reopened (was short-closed — ${item.short_close_reason || 'no reason'}). PO total now ₹${grandTotal}.`,
      req.user.id);
    res.json({ message: `Balance reopened — PO total now ₹${grandTotal}`, grand_total: grandTotal });
  } catch (e) {
    console.error('reopen error:', e);
    res.status(500).json({ error: 'Failed to reopen the balance' });
  }
});

// Accounts corrects the unit a PO line is bought in — e.g. copper tube billed
// in kg that was put on the PO in feet — before the line is received. Only the
// PO line changes: the item keeps its own unit, and stock still comes in in
// that unit, converted at QC (owner, 3 Oct 2026). The ordered qty and rate are
// confirmed in the NEW unit at the same time (2,000 ft @ ₹55 is not 2,000 kg @
// ₹55), and the PO's total follows.
router.put('/:id/items/:itemId/unit', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const unit = String(req.body.unit || '').trim();
    if (!unit) return res.status(400).json({ error: 'Choose a unit' });
    if (unit.length > 20) return res.status(400).json({ error: 'That unit is too long' });
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const item = await db.get(
      `SELECT poi.*, ii.unit AS stock_unit FROM purchase_order_items poi
         LEFT JOIN inventory_items ii ON ii.id = poi.inventory_item_id
        WHERE poi.id=$1 AND poi.po_id=$2`, [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    // Only where Receive itself is allowed: an approved PO waiting for goods.
    // Draft and sent POs are edited through the PO form (which re-runs the
    // owner's rate gate); a cancelled one is not touched.
    if (po.status !== 'approved' || !['purchase_accepted', 'in_transit', 'qc_pending'].includes(po.delivery_status)) {
      return res.status(400).json({ error: 'The unit can only be corrected on an approved PO that is waiting for delivery — edit the PO otherwise' });
    }
    if (item.received || item.qc_status) {
      return res.status(400).json({ error: 'This line has already been received — its unit can no longer change' });
    }
    if (item.short_closed) return res.status(400).json({ error: 'This line is short-closed' });
    const qty = Number(req.body.qty), rate = Number(req.body.rate);
    if (!(qty > 0) || !(rate >= 0) || req.body.rate === '' || req.body.rate == null) {
      return res.status(400).json({ error: `Enter the ordered quantity and rate in ${unit}` });
    }
    const amount = Math.round(qty * rate * 100) / 100;
    // The new rate is checked against what was last paid in THIS unit (before
    // it replaces the line's rate, so the receive-time "billed above PO rate"
    // check would otherwise compare the bill with itself).
    const increases = await detectRateIncreases(db, po.supplier_id,
      [{ inventory_item_id: item.inventory_item_id, description: item.description, unit, rate }], po.id);
    await db.run('UPDATE purchase_order_items SET unit=$1, qty=$2, rate=$3, amount=$4 WHERE id=$5', [unit, qty, rate, amount, item.id]);
    await recomputePoTotals(db, po.id);
    if (increases.length) {
      try {
        const owners = await db.all("SELECT id FROM users WHERE role='owner' AND id != $1", [req.user.id]);
        for (const o of owners) {
          await createNotification(db, {
            userId: o.id, type: 'po_billed_rate_higher',
            title: `Rate above last ${unit} rate — ${po.po_number}`,
            body: `${item.description}: now ₹${rate}/${unit}, last paid ₹${increases[0].oldRate}/${unit} (${increases[0].basis}).`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('unit-rate notify failed:', e.message); }
    }
    const stockNote = item.stock_unit && !sameUnit(unit, item.stock_unit)
      ? ` Stock still comes in in ${item.stock_unit}, converted at QC${needsSavedConversion(unit, item.stock_unit) ? ` by the conversion saved on the item (1 ${unit} = ? ${item.stock_unit} — owner or accounts set it once)` : ''}.` : '';
    await db.run('INSERT INTO purchase_order_messages (po_id, user_id, message) VALUES ($1,$2,$3)',
      [po.id, req.user.id, `Unit of "${item.description}" changed: ${item.qty} ${item.unit || ''} @ ₹${item.rate} → ${qty} ${unit} @ ₹${rate}.${stockNote}`]);
    await logActivity(null, null, 'purchase_unit_changed',
      `${po.po_number}: "${item.description}" ${item.qty} ${item.unit || ''} @ ₹${item.rate} → ${qty} ${unit} @ ₹${rate}`, req.user.id);
    res.json({ message: `Unit changed to ${unit}` });
  } catch (e) {
    console.error('po unit change error:', e);
    res.status(500).json({ error: 'Failed to change the unit' });
  }
});

// Save the conversion for a line bought in a unit with no fixed factor (owner,
// 23 Dec 2026): "1 kg = 25 ft" on copper tube, "1 set = 1 pc" on a pin set.
// It is saved on the ITEM for that unit, so every later PO line in the same
// unit converts by itself at QC. Stock already received is not touched.
router.put('/:id/items/:itemId/conversion', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const v = Number(req.body.stock_per_unit);
    const item = await db.get(
      `SELECT poi.*, ii.unit AS stock_unit, ii.item_code FROM purchase_order_items poi
         JOIN inventory_items ii ON ii.id = poi.inventory_item_id
        WHERE poi.id=$1 AND poi.po_id=$2`, [req.params.itemId, req.params.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (!needsSavedConversion(item.unit, item.stock_unit)) {
      return res.status(400).json({ error: `${item.unit || 'This unit'} to ${item.stock_unit} converts by itself — nothing to save` });
    }
    if (!(v > 0) || v > 1e6) return res.status(400).json({ error: `Enter how many ${item.stock_unit} one ${item.unit} makes` });
    const before = await db.get('SELECT stock_per_unit FROM inventory_unit_conversions WHERE item_id=$1 AND unit_key=$2', [item.inventory_item_id, unitKey(item.unit)]);
    await db.run(
      `INSERT INTO inventory_unit_conversions (item_id, unit_key, unit_label, stock_per_unit, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (item_id, unit_key) DO UPDATE SET stock_per_unit=EXCLUDED.stock_per_unit, unit_label=EXCLUDED.unit_label,
         updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
      [item.inventory_item_id, unitKey(item.unit), String(item.unit).trim(), v, req.user.id]);
    const text = `Conversion for ${item.item_code}: 1 ${item.unit} = ${v} ${item.stock_unit}${before ? ` (was ${Number(before.stock_per_unit)})` : ''} — saved on the item; every PO line in ${item.unit} converts by it at QC`;
    await db.run('INSERT INTO purchase_order_messages (po_id, user_id, message) VALUES ($1,$2,$3)', [item.po_id, req.user.id, text]);
    await logActivity(null, null, 'unit_conversion_saved', text, req.user.id);
    res.json({ message: 'Conversion saved', stock_per_unit: v });
  } catch (e) {
    console.error('save conversion error:', e);
    res.status(500).json({ error: 'Failed to save the conversion' });
  }
});

// Undo a receive — for a mistake caught before QC (e.g. the transport bill was
// forgotten). Owner only. Stock is added at QC, not at receive, so nothing has
// moved yet; this just puts the item back to "not received" so it can be
// received again properly.
//
// It refuses once QC has looked at the item, or once a transport bill has been
// posted: that bill is a real Account-Statement entry paid to a transporter and
// is not linked to the PO, so silently unwinding it here would leave the bank
// reconciliation wrong. Delete that entry from the Account Statement first.
router.put('/:id/items/:itemId/unreceive', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const item = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (!item.received) return res.status(400).json({ error: 'This item is not received' });
    if (item.qc_status) return res.status(400).json({ error: 'QC has already inspected this item — it cannot be un-received' });
    // Stock goes in only when QC passes a line, and the line records what it
    // put in (stock_qty_in). The lot table has no line link — only PO + item —
    // so a lot blocks only when no OTHER line of the same item on this PO has
    // been through QC; otherwise the lots are that line's. (Owner, 25 Dec 2026:
    // P PHE 63's balance of 55 flanges was refused because the first 45 of the
    // same flange were already in stock.)
    const SAME_ITEM_IN = 'Stock from this item is already in inventory — it cannot be un-received';
    if (Number(item.stock_qty_in) > 0) return res.status(400).json({ error: SAME_ITEM_IN });
    const lots = await db.get('SELECT COUNT(*)::int AS n FROM inventory_fifo_lots WHERE po_id=$1 AND item_id=$2',
      [po.id, item.inventory_item_id || 0]);
    if (lots?.n > 0) {
      const sibling = await db.get(
        `SELECT COUNT(*)::int AS n FROM purchase_order_items
          WHERE po_id=$1 AND inventory_item_id=$2 AND id<>$3 AND qc_status IS NOT NULL`,
        [po.id, item.inventory_item_id || 0, item.id]);
      if (!sibling?.n) return res.status(400).json({ error: SAME_ITEM_IN });
    }
    // A transport bill posted at receive is a real Account-Statement entry paid
    // to a transporter, and it is not linked to the PO — so the block has to be
    // on whether that ENTRY still exists, not on the cost recorded here.
    // Deleting the entry is what clears the way; the figure on the item is then
    // just a leftover and gets wiped below.
    const t = Number(item.receive_transport_cost) || 0, l = Number(item.receive_local_transport_cost) || 0;
    if (t > 0 || l > 0) {
      const live = await db.all(
        `SELECT id, description, amount FROM petty_cash_entries
          WHERE category='Purchase Transport' AND description LIKE '%' || $1 || ' (%'`,
        [po.po_number]);
      if (live.length) {
        return res.status(400).json({
          error: `Delete the transport entr${live.length > 1 ? 'ies' : 'y'} for ${po.po_number} from the Account Statement first `
            + `(${live.map(e => `₹${Number(e.amount).toLocaleString('en-IN')}`).join(', ')}), then un-receive.`,
        });
      }
    }

    // Put the line back as it stood before this receipt — including what the
    // supplier's bill changed (qty and rate followed the bill), then let the
    // PO's P&F and GST settle from the bills that remain.
    const undo = item.receive_undo || null;
    const backQty = undo && undo.qty != null ? Number(undo.qty) : Number(item.qty);
    const backRate = undo && undo.rate != null ? Number(undo.rate) : Number(item.rate);
    await db.run(
      `UPDATE purchase_order_items
          SET received=FALSE, received_at=NULL, invoice_file=NULL, invoice_original_name=NULL,
              receive_other_cost=NULL, receive_other_cost_reason=NULL,
              receive_transport_cost=NULL, receive_transport_paid_to=NULL,
              receive_local_transport_cost=NULL, receive_local_transport_paid_to=NULL,
              po_doc_file=NULL, po_doc_original_name=NULL,
              billed_qty=NULL, invoice_no=NULL, invoice_date=NULL, billed_pf=NULL, receive_undo=NULL,
              over_qty_pending=NULL, qty=$2, rate=$3, amount=$4
        WHERE id=$1`, [item.id, backQty, backRate, Math.round(backQty * backRate * 100) / 100]);
    await settleBillCharges(db, po.id);
    await recomputePoTotals(db, po.id);
    // Nothing received on the PO any more → back to the state it was in before.
    const stillReceived = await db.get(
      'SELECT COUNT(*)::int AS n FROM purchase_order_items WHERE po_id=$1 AND received=TRUE', [po.id]);
    if (stillReceived.n === 0 && po.delivery_status === 'qc_pending') {
      await db.run("UPDATE purchase_orders SET delivery_status='purchase_accepted', received_at=NULL WHERE id=$1", [po.id]);
    }
    await logActivity(null, null, 'purchase_unreceived',
      `${po.po_number}: "${item.description}" un-received — to be received again`, req.user.id);
    res.json({ message: 'Item un-received — receive it again with the correct details' });
  } catch (e) {
    console.error('unreceive error:', e);
    res.status(500).json({ error: 'Failed to un-receive the item' });
  }
});

// Read the supplier's invoice before the receive is saved: invoice number and
// date, each open line's billed quantity and rate, packaging & forwarding and
// GST. The file is only read here (it is stored by the receive itself).
// Accounts checks the figures on screen; nothing is written. Owner's rule
// (2 Oct 2026): the PO and its payment follow the BILL; stock follows the
// quantity QC counts.
router.post('/:id/read-invoice', authenticate, authorize('owner', 'admin', 'accounts'), parseInvoiceOnly, async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get(
      'SELECT po.*, s.name AS supplier_name FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id=$1',
      [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    if (!req.file) return res.status(400).json({ error: 'Attach the invoice to read' });
    const lines = await db.all(
      'SELECT id, description, unit, qty, rate FROM purchase_order_items WHERE po_id=$1 AND NOT received AND NOT short_closed ORDER BY id',
      [po.id]);
    const read = await readInvoice({ buffer: req.file.buffer, mimetype: req.file.mimetype, po, lines });
    res.json(read);
  } catch (err) {
    console.error('[po/read-invoice] error:', err);
    res.json({ readable: false, notes: 'The invoice could not be read just now — type the figures from the bill.' });
  }
});

// Mark a SINGLE item received: its own invoice is mandatory. The item then
// awaits QC. Items can be received one at a time as they arrive. Stock is added
// per item when it passes QC.
router.post('/:id/items/:itemId/receive', authenticate, authorize('owner', 'admin', 'accounts'),
  ...uploadPurchaseReceive, async (req, res) => {
   try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    if (po.status !== 'approved') return res.status(400).json({ error: 'PO must be approved to receive items' });
    if (!['purchase_accepted', 'in_transit', 'qc_pending'].includes(po.delivery_status)) {
      return res.status(400).json({ error: 'This PO is not in a receivable state' });
    }
    const item = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.received) return res.status(400).json({ error: 'This item is already received' });
    if (item.short_closed) return res.status(400).json({ error: 'This balance was short-closed' });
    // The supplier's invoice is compulsory on every receipt. The PO copy is no
    // longer asked for (owner, 3 Oct 2026); a copy still sent by an old page
    // is stored as before, and earlier copies stay linked on their items.
    const invoiceFile = req.files?.invoice?.[0] || null;
    const poDocFile = req.files?.po_document?.[0] || null;
    if (!invoiceFile) return res.status(400).json({ error: 'The invoice received with this delivery is required' });

    // A delivery can be short of what was ordered (2000 ordered, 1780 arrived).
    // The arrived quantity is received on THIS line and the balance splits off
    // as a sibling line that stays open — so the supplier still owes it, rather
    // than it looking like rejected material. Blank means the full quantity.
    const orderedQty = Number(item.qty) || 0;
    const rawQty = req.body.received_qty;
    if (rawQty === undefined || rawQty === null || String(rawQty).trim() === '') {
      return res.status(400).json({ error: 'Enter the quantity received — it is not assumed to be the full order' });
    }
    const recvQty = Number(rawQty);
    if (!(recvQty > 0)) return res.status(400).json({ error: 'Quantity received must be more than 0' });
    // More can arrive than was ordered. That raises what is payable, so the
    // line is NOT updated here — the excess is parked for the owner to approve
    // and QC cannot take it into stock until they do.
    // On a weighed line, up to 0.5% over is scale noise, not an over-receipt.
    const allow = weighAllowance(item.unit, orderedQty);
    const overQty = recvQty > orderedQty + allow + 1e-9 ? recvQty : null;

    // The supplier's bill (read from the invoice, checked by accounts). The PO
    // line and the payment follow the bill: its quantity becomes the line's
    // quantity, its rate the line's rate. What physically arrived is counted
    // again at QC and goes to stock; a difference against the bill is settled
    // there (short → debit note, extra → free stock). Blank = same as arrived.
    const num = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : Number(v));
    const billedQty = num(req.body.billed_qty);
    if (billedQty != null && !(billedQty >= 0)) return res.status(400).json({ error: 'Billed quantity must be 0 or more' });
    const billedRate = num(req.body.billed_rate);
    if (billedRate != null && !(billedRate >= 0)) return res.status(400).json({ error: 'Billed rate must be 0 or more' });
    const invoiceNo = (req.body.invoice_no || '').trim() || null;
    const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.invoice_date || '') ? req.body.invoice_date : null;
    const billedPf = num(req.body.packaging_forwarding);          // on this invoice, whole bill
    if (billedPf != null && !(billedPf >= 0)) return res.status(400).json({ error: 'Packaging & forwarding must be 0 or more' });
    const billedGst = num(req.body.gst_percent);
    if (billedGst != null && !(billedGst >= 0 && billedGst <= 28)) return res.status(400).json({ error: 'GST % must be between 0 and 28' });
    const lineRate = billedRate != null ? billedRate : (Number(item.rate) || 0);
    // A bill for more than arrived is not a balance still to come — it is a
    // short delivery against the bill, which QC's count turns into a debit
    // note. So the balance line is only for what was neither billed nor sent.
    // Within the weighing allowance a shortfall is scale noise: nothing is left
    // open, and the line simply takes what arrived (or was billed).
    const shortBy = Math.round((orderedQty - Math.max(recvQty, billedQty != null ? billedQty : 0)) * 1e6) / 1e6;
    const balanceQty = overQty || shortBy <= allow + 1e-9 ? 0 : Math.max(0, shortBy);

    const transportCost = Number(req.body.transport_cost) || 0;             // main vehicle freight (the whole bill)
    const transportPaidTo = (req.body.transport_paid_to || '').trim() || null;
    const localCost = Number(req.body.local_transport_cost) || 0;           // dock → unit transport (the whole bill)
    const localPaidTo = (req.body.local_transport_paid_to || '').trim() || null;
    const otherCost = Number(req.body.other_cost) || 0;
    const otherReason = (req.body.other_cost_reason || '').trim() || null;
    if (otherCost > 0 && !otherReason) return res.status(400).json({ error: 'A reason is required for the other cost' });
    if (transportCost > 0 && !transportPaidTo) return res.status(400).json({ error: 'Enter the main-vehicle transporter name' });
    if (localCost > 0 && !localPaidTo) return res.status(400).json({ error: 'Enter the local transporter name' });

    // One transport bill can cover several items of the delivery (one truck
    // bringing the whole PO). The client sends the covered item ids: the bill
    // posts ONCE to the Account Statement, and each covered item gets a
    // landed-cost share proportional to its material value (poi.amount) —
    // added, not overwritten, so a later second vehicle's bill stacks onto
    // whichever items it carried. Entries are NOT linked to the PO's payable
    // (paid to a transporter, not the supplier).
    let coveredIds = [item.id];
    try {
      const raw = JSON.parse(req.body.transport_covered_item_ids || '[]');
      if (Array.isArray(raw) && raw.length) {
        coveredIds = [...new Set(raw.map(n => parseInt(n, 10)).filter(Number.isInteger).concat(item.id))];
      }
    } catch { /* default: just this item */ }
    const covered = (transportCost > 0 || localCost > 0)
      ? await db.all('SELECT id, description, amount FROM purchase_order_items WHERE id = ANY($1) AND po_id=$2', [coveredIds, po.id])
      : [];
    if ((transportCost > 0 || localCost > 0) && covered.length !== coveredIds.length) {
      return res.status(400).json({ error: 'Covered items must belong to this PO' });
    }
    // Value-based shares that sum exactly to the bill (last item takes the remainder)
    const shares = (total) => {
      const base = covered.reduce((s, c) => s + (Number(c.amount) || 0), 0);
      let acc = 0;
      return covered.map((c, i) => {
        if (i === covered.length - 1) return Math.round((total - acc) * 100) / 100;
        const sh = Math.round((base > 0 ? total * (Number(c.amount) || 0) / base : total / covered.length) * 100) / 100;
        acc += sh;
        return sh;
      });
    };
    const tShares = transportCost > 0 ? shares(transportCost) : [];
    const lShares = localCost > 0 ? shares(localCost) : [];

    // The line's quantity: the bill's figure when there is one, else what
    // arrived. While an over-receipt waits for the owner it stays at the
    // ordered figure (the approval raises it — to the bill's figure if known).
    const lineQty = overQty ? orderedQty : (billedQty != null ? billedQty : recvQty);
    // What un-receive puts back: the line as it stands without this receipt
    // (its qty + any balance line split off below = the ordered qty again).
    const undo = { qty: overQty ? orderedQty : Math.round((orderedQty - balanceQty) * 1e6) / 1e6, rate: Number(item.rate) || 0 };
    const billNotes = [];
    await db.withTransaction(async (client) => {
      const q = {
        get: async (s, p = []) => (await client.query(s, p)).rows[0] || null,
        all: async (s, p = []) => (await client.query(s, p)).rows,
        run: (s, p = []) => client.query(s, p),
      };
      // Keep the PO's own P&F and GST the first time a bill touches them
      if (billedPf != null || billedGst != null) {
        await client.query(
          `UPDATE purchase_orders SET pf_before_bills = COALESCE(pf_before_bills, transport_charges),
             gst_before_bills = COALESCE(gst_before_bills, igst_percent) WHERE id=$1`, [po.id]);
      }
      await client.query(
        `UPDATE purchase_order_items SET received=TRUE, received_at=NOW(), invoice_file=$1, invoice_original_name=$2,
           receive_other_cost=$3, receive_other_cost_reason=$4, qty=$5, rate=$6, amount=$7,
           over_qty_pending=$8, po_doc_file=$9, po_doc_original_name=$10,
           billed_qty=$11, invoice_no=$12, invoice_date=$13, billed_pf=$14, receive_undo=$15::jsonb WHERE id=$16`,
        [invoiceFile.storagePath, invoiceFile.originalname, otherCost, otherReason,
         lineQty, lineRate, Math.round(lineQty * lineRate * 100) / 100,
         overQty, poDocFile?.storagePath || null, poDocFile?.originalname || null,
         billedQty, invoiceNo, invoiceDate, billedPf, JSON.stringify(undo), item.id]
      );
      if (billedRate != null && Math.abs(billedRate - (Number(item.rate) || 0)) > 1e-9) {
        billNotes.push(`rate ₹${item.rate} → ₹${billedRate} as billed`);
      }
      if (billedQty != null && Math.abs(billedQty - recvQty) > 1e-9) {
        billNotes.push(`billed ${billedQty}, arrived ${recvQty}`);
      }
      // GST from the bill; P&F as one figure per invoice across the PO's bills
      if (billedGst != null && Math.abs(billedGst - (Number(po.igst_percent) || 0)) > 1e-9) {
        await client.query('UPDATE purchase_orders SET igst_percent=$1 WHERE id=$2', [billedGst, po.id]);
        billNotes.push(`GST ${Number(po.igst_percent) || 0}% → ${billedGst}% as billed`);
      }
      if (billedPf != null) {
        await settleBillCharges(q, po.id);
        const pfNow = Number((await q.get('SELECT transport_charges FROM purchase_orders WHERE id=$1', [po.id])).transport_charges) || 0;
        if (Math.abs(pfNow - (Number(po.transport_charges) || 0)) > 1e-9) {
          billNotes.push(`packaging & forwarding ₹${Number(po.transport_charges) || 0} → ₹${pfNow} as billed`);
        }
      }
      // Short delivery: the balance carries on as its own open line so it can
      // be received when it arrives. Ordered qty is preserved across the pair
      // (received + balance), so the PO's own totals do not move.
      if (balanceQty > 0) {
        await client.query(
          `INSERT INTO purchase_order_items
             (po_id, inventory_item_id, description, unit, qty, rate, amount, split_from_item_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [po.id, item.inventory_item_id, item.description, item.unit, balanceQty,
           item.rate, Math.round(balanceQty * (Number(item.rate) || 0) * 100) / 100, item.id]);
      }
      for (let i = 0; i < covered.length; i++) {
        if (transportCost > 0) {
          await client.query(
            `UPDATE purchase_order_items SET receive_transport_cost = COALESCE(receive_transport_cost,0) + $1,
               receive_transport_paid_to = COALESCE(receive_transport_paid_to, $2) WHERE id=$3`,
            [tShares[i], transportPaidTo, covered[i].id]);
        }
        if (localCost > 0) {
          await client.query(
            `UPDATE purchase_order_items SET receive_local_transport_cost = COALESCE(receive_local_transport_cost,0) + $1,
               receive_local_transport_paid_to = COALESCE(receive_local_transport_paid_to, $2) WHERE id=$3`,
            [lShares[i], localPaidTo, covered[i].id]);
        }
      }
      const coveredLabel = covered.length > 1 ? `${covered.length} items` : (item.description || '1 item');
      if (transportCost > 0) {
        await client.query(
          `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
           VALUES (CURRENT_DATE,'expense','Purchase Transport',$1,$2,$3,'unpaid_bank',FALSE,$4)`,
          [`Main vehicle transport — ${po.po_number} (${coveredLabel})`, transportPaidTo, transportCost, req.user.id]);
      }
      if (localCost > 0) {
        await client.query(
          `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
           VALUES (CURRENT_DATE,'expense','Purchase Transport',$1,$2,$3,'cash',TRUE,$4)`,
          [`Local transport (dock → unit) — ${po.po_number} (${coveredLabel})`, localPaidTo, localCost, req.user.id]);
      }
      // The bill may have moved the line's value, P&F or GST — the PO's totals
      // follow it (its printed figures are the bill's, as the owner wants).
      // A weighed line taken within the allowance also moves the line's value.
      if (billNotes.length || balanceQty > 0 || Math.abs(lineQty - orderedQty) > 1e-9) {
        await recomputePoTotals({
          get: async (s, p = []) => (await client.query(s, p)).rows[0] || null,
          all: async (s, p = []) => (await client.query(s, p)).rows,
          run: (s, p = []) => client.query(s, p),
        }, po.id);
      }
    });

    // The owner hears when a supplier bills above the PO's rate.
    if (billedRate != null && billedRate > (Number(item.rate) || 0) + 1e-9) {
      try {
        const owners = await db.all("SELECT id FROM users WHERE role='owner' AND id != $1", [req.user.id]);
        for (const o of owners) {
          await createNotification(db, {
            userId: o.id, type: 'po_billed_rate_higher',
            title: `Billed above PO rate — ${po.po_number}`,
            body: `${item.description}: invoice rate ₹${billedRate} against ₹${item.rate} on the PO. The PO now follows the bill.`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('billed-rate notify failed:', e.message); }
    }

    // Notify owners of the new Unpaid-Bank main-vehicle freight awaiting payment.
    if (transportCost > 0) {
      try {
        const owners = await db.all("SELECT id FROM users WHERE role='owner' AND id != $1", [req.user.id]);
        for (const o of owners) {
          await createNotification(db, {
            userId: o.id, type: 'petty_cash_unpaid',
            title: `Main-vehicle transport: ₹${transportCost}`,
            body: `${transportPaidTo} — ${po.po_number} freight, awaiting bank payment`,
            link: '/petty-cash', sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('transport notify failed:', e.message); }
    }
    // Move the PO into QC (if not already) so it surfaces in the QC section.
    // An over-receipt needs the owner's decision before QC can take it to stock.
    if (overQty) {
      try {
        const owners = await db.all("SELECT id FROM users WHERE role='owner'");
        for (const o of owners) {
          await createNotification(db, {
            userId: o.id, type: 'po_over_receipt',
            title: `More arrived than ordered on ${po.po_number}`,
            body: `${item.description}: ${overQty} received against ${orderedQty} ordered. Approve the extra before it can pass QC.`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
            ref: { type: 'po_over', id: item.id, parent: po.id, snap: String(overQty) },
          });
        }
      } catch (_) { /* notifications are best-effort */ }
    }
    if (po.delivery_status !== 'qc_pending') {
      await db.run("UPDATE purchase_orders SET delivery_status='qc_pending' WHERE id=$1", [po.id]);
    }
    const qcUsers = await db.all(`SELECT id FROM users WHERE role = 'design'`);
    for (const u of qcUsers) {
      await createNotification(db, {
        userId: u.id, type: 'purchase_qc_pending',
        title: `Material QC needed — ${po.po_number}`,
        body: `Item "${item.description}" received — awaiting QC (material image + weight of 10 pcs, or the conversion if it was bought in another unit).`,
        link: `/purchases/${po.id}`, sourceUserId: req.user.id,
      });
    }
    await logActivity(null, null, 'purchase_received',
      `PO ${po.po_number}: item "${item.description}" received & sent to QC${invoiceNo ? ` — invoice ${invoiceNo}${invoiceDate ? ` of ${invoiceDate}` : ''}` : ''}${billNotes.length ? ` (${billNotes.join('; ')})` : ''}`,
      req.user.id);
    res.json({ message: 'Item received — sent to QC' });
   } catch (err) {
    console.error('[po/receive] error:', err);
    res.status(500).json({ error: err.message || 'Failed to receive item' });
   }
  }
);

// Read the photo of a filled Raw Material QC Report for one received line
// (owner, 1 Jan 2027): what it says, and what the QC form should fill in —
// accepted quantity in the PO's unit (pieces × length for tube), the length of
// each piece, observations — with everything that does not match the PO item
// listed for QC to look at. Nothing is written; the photo is stored with the QC.
router.post('/:id/items/:itemId/read-qc-report', authenticate, authorize('design', 'owner', 'admin'), parseQcReportOnly, async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT id, po_number FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const line = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!line) return res.status(404).json({ error: 'Item not found' });
    if (!req.file) return res.status(400).json({ error: 'Attach the photo of the QC report' });
    const inv = line.inventory_item_id ? await db.get('SELECT id, item_code, name, unit, category FROM inventory_items WHERE id=$1', [line.inventory_item_id]) : null;
    // QC (design) never sees the bill — the count stays her own; the check is against the PO.
    if (req.user.role === 'design') line.billed_qty = null;
    const read = await readQcReport({ buffer: req.file.buffer, mimetype: req.file.mimetype, ctx: {
      po_number: po.po_number, line_id: line.id, description: line.description, item_code: inv?.item_code, item_name: inv?.name,
      qty: line.qty, unit: line.unit, billed_qty: line.billed_qty } });
    const proposal = proposeFromReport(read, { line: { ...line, po_number: po.po_number }, inv, stockUnit: inv?.unit });
    res.json({ read, proposal });
  } catch (err) {
    console.error('[po/read-qc-report] error:', err);
    res.json({ read: { readable: false }, proposal: { flags: ['The report could not be read just now — fill the QC in by hand.'], info: [] } });
  }
});

// The blank Raw Material QC Report to print (owner, 1 Jan 2027): every line of
// this PO that is received and waiting for QC — or the lines asked for — on as
// few pages as fit, each block with its QC REF so the photo finds its line.
router.get('/:id/qc-report-sheet', authenticate, authorize('design', 'owner', 'admin', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT po.id, po.po_number, s.name AS supplier_name FROM purchase_orders po LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE po.id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const ids = String(req.query.lines || '').split(',').map(Number).filter(n => n > 0);
    const rows = await db.all(
      `SELECT poi.*, ii.item_code, ii.name AS inv_name, ii.unit AS inv_unit, ii.category AS inv_category
         FROM purchase_order_items poi LEFT JOIN inventory_items ii ON ii.id=poi.inventory_item_id
        WHERE poi.po_id=$1 AND ${ids.length ? 'poi.id = ANY($2)' : 'poi.received=TRUE AND poi.qc_status IS NULL'}
        ORDER BY poi.id`, ids.length ? [po.id, ids] : [po.id]);
    if (!rows.length) return res.status(400).json({ error: 'No item of this PO is waiting for QC — nothing to print.' });
    // QC (design) sees no supplier and no bill on her PO screen — nor on the form.
    const design = req.user.role === 'design';
    const lines = rows.map(r => ({ line: design ? { ...r, billed_qty: null } : r, inv: r.item_code ? { item_code: r.item_code, name: r.inv_name, unit: r.inv_unit, category: r.inv_category } : null }));
    res.type('html').send(printQcReportSheet({ po, supplier: design ? '' : po.supplier_name, lines }));
  } catch (err) {
    console.error('[po/qc-report-sheet] error:', err);
    res.status(500).json({ error: 'Could not make the QC report form' });
  }
});

// Per-item QC with three outcomes:
//   approved — everything accepted (material image + weight of 10 mandatory);
//   rejected — everything rejected (reason + ≥1 rejection photo mandatory);
//   partial  — accepted qty goes to stock, rejected qty (reason + photos) doesn't.
// Any rejected qty (full or partial) opens a PENDING DEBIT NOTE for the item —
// suggested amount = rejected qty × rate + the PO's IGST — and notifies accounts
// to raise it with the supplier (photos attached on the PO page).
router.post('/:id/items/:itemId/qc', authenticate, authorize('design', 'owner', 'admin'),
  ...uploadPurchaseItemQCFields, async (req, res) => {
   try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    if (po.delivery_status !== 'qc_pending') return res.status(400).json({ error: 'PO is not awaiting QC' });
    const item = await db.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2', [req.params.itemId, po.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (!item.received) return res.status(400).json({ error: 'This item must be marked received before QC' });
    if (item.over_qty_pending != null) {
      return res.status(400).json({
        error: `More arrived than was ordered (${item.over_qty_pending} vs ${item.qty}). The owner must approve the extra before this can go into stock.`,
      });
    }
    if (['approved', 'rejected', 'partial'].includes(item.qc_status)) {
      return res.status(400).json({ error: 'This item\'s QC is already recorded' });
    }

    const { result, weight_10, received_qty, rejected_qty, observations, rejection_reason } = req.body;
    if (!['approved', 'rejected', 'partial'].includes(result)) {
      return res.status(400).json({ error: 'Pick a QC result (approved / partial / rejected)' });
    }
    const materialImage = req.files?.image?.[0] || null;
    const rejPhotos = req.files?.rejection_photos || [];
    // The filled Raw Material QC Report, photographed (owner, 1 Jan 2027).
    const qcReport = req.files?.qc_report?.[0] || null;
    const pieceLenMm = Number(req.body.piece_length_mm) > 0 ? Number(req.body.piece_length_mm) : null;
    let qcReportRead = null;
    if (qcReport && req.body.qc_report_read && String(req.body.qc_report_read).length < 100000) {
      try { qcReportRead = JSON.parse(req.body.qc_report_read); } catch { qcReportRead = null; }
    }
    const acceptedQty = result === 'rejected' ? 0 : Number(received_qty);
    const rejectedQty = result === 'approved' ? 0
      : result === 'partial' ? Number(rejected_qty)
      : (Number(rejected_qty) > 0 ? Number(rejected_qty) : Number(item.qty));

    const invRow = item.inventory_item_id
      ? await db.get('SELECT unit, category FROM inventory_items WHERE id=$1', [item.inventory_item_id]) : null;
    const stockUnit = invRow?.unit || null;
    // Tube is counted from the QC report (pieces × length), so a tube line is
    // not approved without its photo (owner, 1 Jan 2027 — P PHE 57's 300 pieces
    // went in as 300 ft).
    if (result !== 'rejected' && /tube/i.test(invRow?.category || '') && !qcReport) {
      return res.status(400).json({ error: 'Add the photo of the filled QC report first — every tube line needs it. Print the blank form from "Print QC report form" on this PO.' });
    }
    // Bought in another unit: it converts by itself (owner, 23 Dec 2026) —
    // the box is always the weight of 10 pcs; only an item with no conversion
    // saved for this unit is held until owner / accounts set one.
    if (result !== 'rejected') {
      if (!materialImage) return res.status(400).json({ error: 'A material image is required to approve material' });
      if (!weight_10 || Number(weight_10) <= 0) return res.status(400).json({ error: 'Weight of 10 pcs is required to approve material' });
      if (!(acceptedQty > 0)) return res.status(400).json({ error: 'Enter the accepted quantity' });
      if (item.inventory_item_id && !po.no_stock) {
        const conv = await resolveConversion(db, item.unit, stockUnit, item.inventory_item_id, Number(weight_10), pieceLenMm);
        if (conv.missing === 'saved') {
          return res.status(400).json({ error: `"${item.description}" is bought in ${item.unit} but stocked in ${stockUnit}, and no conversion is saved for it yet. Owner or accounts: set 1 ${item.unit} = ? ${stockUnit} on this line first.` });
        }
      }
    }
    if (result !== 'approved') {
      if (!rejection_reason?.trim()) return res.status(400).json({ error: 'A rejection reason is required' });
      if (!rejPhotos.length) return res.status(400).json({ error: 'At least one rejection photo is required for any rejection' });
      if (!(rejectedQty > 0)) return res.status(400).json({ error: 'Enter the rejected quantity' });
    }

    // Rejected material can go back to the supplier for REPAIR instead of a debit
    // note (owner, 16 Oct 2026): the item is un-received and the PO reverts to its
    // original numbers; it is received and QC'd again when the repaired goods
    // return. Only a full rejection (nothing accepted to stock) can be repaired.
    if (result === 'rejected' && String(req.body.rejection_action || '') === 'repair') {
      const undo = item.receive_undo || null;
      const backQty = undo && undo.qty != null ? Number(undo.qty) : Number(item.qty);
      const backRate = undo && undo.rate != null ? Number(undo.rate) : Number(item.rate);
      await db.withTransaction(async (client) => {
        for (const p of rejPhotos) {
          await client.query(
            'INSERT INTO purchase_item_rejection_photos (item_id, file_path, original_name, created_by) VALUES ($1,$2,$3,$4)',
            [item.id, p.storagePath, p.originalname, req.user.id]);
        }
        // Back to how the line stood before this receipt (same as un-receive),
        // then mark it out for repair — qc_status stays NULL so it is QC'd again.
        await client.query(
          `UPDATE purchase_order_items
              SET received=FALSE, received_at=NULL, invoice_file=NULL, invoice_original_name=NULL,
                  receive_other_cost=NULL, receive_other_cost_reason=NULL,
                  receive_transport_cost=NULL, receive_transport_paid_to=NULL,
                  receive_local_transport_cost=NULL, receive_local_transport_paid_to=NULL,
                  po_doc_file=NULL, po_doc_original_name=NULL,
                  billed_qty=NULL, invoice_no=NULL, invoice_date=NULL, billed_pf=NULL, receive_undo=NULL,
                  over_qty_pending=NULL, qty=$2, rate=$3, amount=$4,
                  repair_sent_at=NOW(), repair_reason=$5
            WHERE id=$1`,
          [item.id, backQty, backRate, Math.round(backQty * backRate * 100) / 100, rejection_reason.trim()]);
      });
      await settleBillCharges(db, po.id);
      await recomputePoTotals(db, po.id);
      const stillReceived = await db.get('SELECT COUNT(*)::int AS n FROM purchase_order_items WHERE po_id=$1 AND received=TRUE', [po.id]);
      if (stillReceived.n === 0 && po.delivery_status === 'qc_pending') {
        await db.run("UPDATE purchase_orders SET delivery_status='purchase_accepted', received_at=NULL WHERE id=$1", [po.id]);
      }
      await logActivity(null, null, 'purchase_repair',
        `PO ${po.po_number}: "${item.description}" rejected and sent to the supplier for repair — un-received, receive & QC it again when it returns. Reason: ${rejection_reason.trim()}`, req.user.id);
      try {
        const who = await db.all("SELECT id FROM users WHERE role IN ('accounts','owner','admin') AND id != $1", [req.user.id]);
        for (const u of who) await createNotification(db, { userId: u.id, type: 'purchase_repair',
          title: `Sent for repair — ${po.po_number}`, body: `${item.description} rejected and sent back to the supplier for repair. No debit note; receive it again when it returns.`,
          link: `/purchases/${po.id}`, sourceUserId: req.user.id });
      } catch (e) { console.error('repair notify failed:', e.message); }
      return res.json({ message: 'Rejected and sent for repair — the item is back to Awaiting receipt; receive and QC it again when it returns.', repaired: true });
    }

    let debitNoteId = null;
    // Against the bill: what physically arrived (accepted + rejected) vs what
    // the supplier billed for this line. We pay the bill; a shortfall is
    // claimed back by debit note, an extra is free stock (owner, 2 Oct 2026).
    const billed = item.billed_qty != null ? Number(item.billed_qty) : null;
    const arrived = acceptedQty + rejectedQty;
    // Weighed lines: within 0.5% of the bill is scale noise — the bill is paid
    // as it stands, nothing is claimed and nothing flagged. Beyond it, the
    // whole difference counts.
    // Only when the bill itself is within the allowance of what this line
    // ordered — otherwise a bill above the order plus a short arrival would
    // stack the two allowances and pay ~1% over the order unflagged.
    const orderedForLine = item.receive_undo && item.receive_undo.qty != null ? Number(item.receive_undo.qty) : Number(item.qty);
    const billInOrder = billed != null && billed <= orderedForLine + weighAllowance(item.unit, orderedForLine) + 1e-9;
    const billAllow = billed != null && billInOrder ? weighAllowance(item.unit, billed) : 0;
    const shortfall = billed != null && arrived < billed - billAllow - 1e-9 ? Math.round((billed - arrived) * 1e6) / 1e6 : 0;
    const extra = billed != null && arrived > billed + billAllow + 1e-9 ? Math.round((arrived - billed) * 1e6) / 1e6 : 0;
    let shortNoteId = null;
    await db.withTransaction(async (client) => {
      await client.query(
        `UPDATE purchase_order_items SET qc_status=$1, qc_weight_10=$2, qc_received_qty=$3, qc_rejected_qty=$4,
           qc_image_file=$5, qc_image_name=$6, qc_observations=$7, qc_rejection_reason=$8, qc_by=$9, qc_at=NOW(),
           qc_report_file=$11, qc_report_original_name=$12, qc_report_read=$13::jsonb, qc_piece_length_mm=$14 WHERE id=$10`,
        [result, result !== 'rejected' ? Number(weight_10) : null, acceptedQty > 0 ? acceptedQty : null,
         rejectedQty > 0 ? rejectedQty : null,
         materialImage?.storagePath || null, materialImage?.originalname || null,
         observations || null, result !== 'approved' ? rejection_reason.trim() : null, req.user.id, item.id,
         qcReport?.storagePath || null, qcReport?.originalname || null, qcReportRead ? JSON.stringify(qcReportRead) : null, pieceLenMm]
      );
      for (const p of rejPhotos) {
        await client.query(
          'INSERT INTO purchase_item_rejection_photos (item_id, file_path, original_name, created_by) VALUES ($1,$2,$3,$4)',
          [item.id, p.storagePath, p.originalname, req.user.id]);
      }
      if (rejectedQty > 0) {
        // One debit note per item: rejected qty × rate, plus the PO's IGST —
        // editable by accounts when they actually raise it.
        const suggested = Math.round(rejectedQty * (Number(item.rate) || 0) * (1 + (Number(po.igst_percent) || 0) / 100) * 100) / 100;
        const { rows: dn } = await client.query(
          `INSERT INTO purchase_debit_notes (po_id, po_item_id, rejected_qty, suggested_amount) VALUES ($1,$2,$3,$4) RETURNING id`,
          [po.id, item.id, rejectedQty, suggested]);
        debitNoteId = dn[0].id;
      }
      if (shortfall > 0) {
        // Billed for more than came: a second pending debit note for the
        // shortfall, so accounts claims it back from the supplier.
        const suggested = Math.round(shortfall * (Number(item.rate) || 0) * (1 + (Number(po.igst_percent) || 0) / 100) * 100) / 100;
        const { rows: dn } = await client.query(
          `INSERT INTO purchase_debit_notes (po_id, po_item_id, rejected_qty, suggested_amount, notes) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [po.id, item.id, shortfall, suggested, `Short against invoice${item.invoice_no ? ` ${item.invoice_no}` : ''}: billed ${billed}, received ${arrived}`]);
        shortNoteId = dn[0].id;
      }
    });

    // Re-fetch the item: `item` was read BEFORE the transaction stored
    // qc_weight_10, so the kg->pcs conversion inside receiveItemStock saw a
    // blank weight and silently refused to add stock for weight-bought,
    // piece-stocked material (both brazing-ring QCs on P PHE 14 added nothing).
    const freshItem = await db.get('SELECT * FROM purchase_order_items WHERE id=$1', [item.id]);
    if (acceptedQty > 0) await receiveItemStock(db, po, freshItem, req.user.id, acceptedQty);

    // Accounts raise the debit note — tell them what, how much, and where.
    if (debitNoteId) {
      try {
        const accountsUsers = await db.all("SELECT id FROM users WHERE role IN ('accounts','owner') AND id != $1", [req.user.id]);
        for (const u of accountsUsers) {
          await createNotification(db, {
            userId: u.id, type: 'debit_note_pending',
            title: `Debit note needed — ${po.po_number}`,
            body: `${item.description}: ${rejectedQty} rejected at QC. Raise a debit note to the supplier (photos on the PO page).`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('debit-note notify failed:', e.message); }
    }
    // Short against the bill → accounts claims it; extra → the owner knows.
    if (shortNoteId || extra > 0) {
      try {
        const who = await db.all(
          shortNoteId ? "SELECT id FROM users WHERE role IN ('accounts','owner') AND id != $1" : "SELECT id FROM users WHERE role='owner' AND id != $1",
          [req.user.id]);
        for (const u of who) {
          await createNotification(db, {
            userId: u.id, type: shortNoteId ? 'debit_note_pending' : 'po_extra_received',
            title: shortNoteId ? `Billed more than came — ${po.po_number}` : `Extra received — ${po.po_number}`,
            body: shortNoteId
              ? `${item.description}: billed ${billed}, ${arrived} came. Raise a debit note for the ${shortfall} short.`
              : `${item.description}: billed ${billed}, ${arrived} came — ${extra} extra went into stock at no cost.`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id,
          });
        }
      } catch (e) { console.error('bill-difference notify failed:', e.message); }
    }

    // Finalise the PO once every line still expected has been QC-resolved. A
    // short-closed balance is not expected, so it no longer holds the PO open
    // (it did until 30 Sep 2026 — P PHE 22 sat at QC pending with nothing to
    // check). Fully-rejected POs flag as material_rejected; partials received
    // (their accepted stock is in — the rejection lives on in the debit note).
    const allResolved = (await settlePoStatus(db, po.id, { receivedAt: 'now' })) === 'received';
    const billNote = shortfall > 0 ? ` — billed ${billed}, ${arrived} came: ${shortfall} short → debit note pending`
      : extra > 0 ? ` — billed ${billed}, ${arrived} came: ${extra} extra in stock at no cost` : '';
    await logActivity(null, null, 'purchase_qc',
      `PO ${po.po_number}: item QC ${result}${rejectedQty > 0 ? ` (${rejectedQty} rejected → debit note pending)` : ''}${billNote}`, req.user.id);
    res.json({ message: (result === 'approved' ? `Item QC approved — ${po.no_stock ? 'not added to inventory (this PO is set not to)' : 'stock added'}`
      : result === 'partial' ? `Partial: ${acceptedQty} accepted${po.no_stock ? ' (not added to inventory)' : ' to stock'}, ${rejectedQty} rejected — debit note pending`
      : 'Item QC rejected — debit note pending') + billNote, allResolved });
   } catch (err) {
    console.error('[po/item-qc] error:', err);
    res.status(500).json({ error: err.message || 'Failed to record QC' });
   }
  }
);

// ── Send a QC back to be done again (owner, 27 Oct 2026) ─────────────────────
// "The qc is done wrong send it back to redo the same". The line goes back to
// waiting for QC as it stood before: what its QC put into stock comes back out
// (the lot it made — and, for a set, its other parts' lots), a debit note that
// QC raised which accounts has not sent yet is dropped (the redo raises its
// own), and a PO that had closed waits for QC again. The whole quantity comes
// out even if production has drawn on it since — what production took stays
// taken, and the redo puts in what really came. Refused once a debit note from
// that QC has gone to the supplier. Until it is redone the line is off
// Payments Due (which counts QC-passed lines).
// Shared by the owner's button and a revised supplier bill whose quantity is
// not what QC counted (owner, 1 Jan 2027). `why` is written in the activity
// log and the QC notice. Returns { status, error } when refused.
async function sendQcBack(db, po, itemId, user, why = null) {
  const moved = [];
  let dropped = 0, item = null;
  const refused = await db.withTransaction(async (client) => {
    const tx = clientDb(client);
    await client.query("SET LOCAL lock_timeout = '10s'");
    item = await tx.get('SELECT * FROM purchase_order_items WHERE id=$1 AND po_id=$2 FOR UPDATE', [itemId, po.id]);
    if (!item) return { status: 404, error: 'Item not found' };
    if (!['approved', 'partial', 'rejected'].includes(item.qc_status)) return { status: 400, error: 'This item has no QC to send back' };
    const raised = await tx.get("SELECT COUNT(*)::int AS n FROM purchase_debit_notes WHERE po_item_id=$1 AND status='raised'", [item.id]);
    if (raised.n) return { status: 400, error: 'A debit note from this QC has already been raised to the supplier — the QC cannot be sent back.' };

    // The lot this QC made: same PO and item, made the moment the QC was saved.
    const lot = item.inventory_item_id ? await tx.get(
      `SELECT * FROM inventory_fifo_lots
        WHERE po_id=$1 AND item_id=$2 AND received_at BETWEEN $3::timestamptz - interval '5 seconds' AND $3::timestamptz + interval '2 minutes'
        ORDER BY received_at LIMIT 1`, [po.id, item.inventory_item_id, item.qc_at]) : null;
    // A set's other parts went in with it, on lots made at the same moment.
    const parts = lot ? await setParts(tx, item.inventory_item_id) : [];
    const partLots = parts.length ? await tx.all(
      'SELECT * FROM inventory_fifo_lots WHERE po_id=$1 AND received_at=$2 AND item_id = ANY($3) AND id <> $4',
      [po.id, lot.received_at, parts.map(p => p.component_item_id), lot.id]) : [];
    for (const l of [lot, ...partLots].filter(Boolean)) {
      const out = Number(l.qty_original) || 0;
      const used = Math.max(0, out - (Number(l.qty_remaining) || 0));
      await tx.run('DELETE FROM inventory_fifo_lots WHERE id=$1', [l.id]);
      const inv = await tx.get('SELECT item_code, current_stock, unit_cost FROM inventory_items WHERE id=$1 FOR UPDATE', [l.item_id]);
      const newStock = Math.round(((Number(inv.current_stock) || 0) - out) * 1e4) / 1e4;
      const left = await tx.all('SELECT qty_remaining, unit_cost FROM inventory_fifo_lots WHERE item_id=$1 AND qty_remaining > 0', [l.item_id]);
      const lq = left.reduce((a, x) => a + Number(x.qty_remaining), 0);
      const lc = left.reduce((a, x) => a + Number(x.qty_remaining) * Number(x.unit_cost), 0);
      await tx.run('UPDATE inventory_items SET current_stock=$1, unit_cost=$2 WHERE id=$3',
        [newStock, lq > 0 ? Math.round((lc / lq) * 100) / 100 : inv.unit_cost, l.item_id]);
      await tx.run(
        `INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, po_number, notes, created_by)
         VALUES ($1,'adjustment',$2,$3,$4,$5,$6)`,
        [l.item_id, out, newStock, po.po_number,
         `${po.po_number} QC ${why ? 'opened again (revised bill)' : 'sent back to redo (owner)'} — the ${out} its QC put in taken back out`
           + (used > 0 ? ` (${used} of them already used in production — that stays taken)` : ''), user.id]);
      moved.push({ item_code: inv.item_code, qty: out, used, from: Number(inv.current_stock) || 0, to: newStock });
    }
    dropped = (await tx.run("DELETE FROM purchase_debit_notes WHERE po_item_id=$1 AND status='pending'", [item.id])).rowCount || 0;
    await tx.run(
      `UPDATE purchase_order_items SET qc_status=NULL, qc_weight_10=NULL, qc_received_qty=NULL, qc_rejected_qty=NULL, stock_qty_in=NULL, conversion_note=NULL,
         qc_image_file=NULL, qc_image_name=NULL, qc_observations=NULL, qc_rejection_reason=NULL, qc_by=NULL, qc_at=NULL,
         qc_report_file=NULL, qc_report_original_name=NULL, qc_report_read=NULL, qc_piece_length_mm=NULL
       WHERE id=$1`, [item.id]);
    // A PO that had closed (received / material rejected) waits for QC again.
    await settlePoStatus(tx, po.id);
    return null;
  });
  if (refused) return refused;

  const stockNote = moved.length
    ? moved.map(m => `${m.qty} ${m.item_code} taken back out (${m.from} → ${m.to})${m.used > 0 ? `, ${m.used} of them already used in production` : ''}`).join('; ')
    : 'nothing had gone into stock';
  await logActivity(null, null, 'purchase_qc_sent_back',
    `PO ${po.po_number}: QC of "${item.description}" ${why ? `opened again — ${why}` : `sent back to be done again by ${user.name || 'the owner'}`} — ${stockNote}${dropped ? `; ${dropped} pending debit note${dropped > 1 ? 's' : ''} dropped` : ''}`, user.id);
  // Design / QC does the QC: tell them it is waiting again.
  try {
    const qcUsers = await db.all("SELECT id FROM users WHERE role='design' AND id != $1", [user.id]);
    for (const u of qcUsers) await createNotification(db, { userId: u.id, type: 'purchase_qc_redo',
      title: `QC to do again — ${po.po_number}`, body: `${item.description}: ${why ? why + ' — please count it again.' : 'the owner sent its QC back. Please do the QC again.'}`,
      link: `/purchases/${po.id}`, sourceUserId: user.id });
  } catch (e) { console.error('qc send-back notify failed:', e.message); }
  return { item, moved, dropped, stockNote };
}

router.put('/:id/items/:itemId/qc-send-back', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    const r = await sendQcBack(db, po, req.params.itemId, req.user);
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ message: `QC sent back — ${r.item.description} is waiting for QC again. ${r.stockNote.charAt(0).toUpperCase() + r.stockNote.slice(1)}.`, moved: r.moved, dropped: r.dropped });
  } catch (err) {
    console.error('[po/qc-send-back] error:', err);
    res.status(500).json({ error: err.message || 'Could not send the QC back' });
  }
});

// Accounts raises a pending debit note: note number required, amount defaults
// to the suggestion but is editable, optional document upload of what was sent.
router.put('/:id/debit-notes/:dnId/raise', authenticate, authorize('accounts', 'owner', 'admin'),
  ...uploadDebitNote, async (req, res) => {
   try {
    const db = getDB();
    const dn = await db.get('SELECT * FROM purchase_debit_notes WHERE id=$1 AND po_id=$2', [req.params.dnId, req.params.id]);
    if (!dn) return res.status(404).json({ error: 'Debit note not found' });
    if (dn.status === 'raised') return res.status(400).json({ error: 'This debit note is already raised' });
    if (dn.status !== 'pending') return res.status(400).json({ error: 'This debit note was closed as not needed — the owner can reopen it.' });
    const noteNo = (req.body.note_no || '').trim();
    if (!noteNo) return res.status(400).json({ error: 'Enter the debit note number' });
    const amount = Math.round((Number(req.body.amount) > 0 ? Number(req.body.amount) : Number(dn.suggested_amount)) * 100) / 100;
    // Keep what the note was opened for (e.g. "Short against invoice …");
    // accounts' own remark is added after it, never in its place.
    const typed = (req.body.notes || '').trim();
    const notes = typed ? (dn.notes ? `${dn.notes} — ${typed}` : typed) : (dn.notes || null);
    await db.run(
      `UPDATE purchase_debit_notes SET status='raised', note_no=$1, amount=$2, notes=$3,
         file_path=$4, original_name=$5, raised_by=$6, raised_at=NOW() WHERE id=$7`,
      [noteNo, amount, notes,
       req.file?.storagePath || null, req.file?.originalname || null, req.user.id, dn.id]);
    const po = await db.get('SELECT po_number FROM purchase_orders WHERE id=$1', [req.params.id]);
    await logActivity(null, null, 'debit_note_raised',
      `Debit note ${noteNo} (₹${amount}) raised for ${po?.po_number || `PO #${req.params.id}`}`, req.user.id);
    res.json({ message: 'Debit note raised' });
   } catch (err) {
    console.error('[po/debit-note] error:', err);
    res.status(500).json({ error: err.message || 'Failed to raise debit note' });
   }
  }
);

// ── "No need to raise" (owner, 1 Jan 2027) ───────────────────────────────────
// The owner closes a debit note waiting to be raised, with a reason. It is
// never deleted: it stays on the PO greyed out. "Supplier revised the bill"
// waits for accounts to attach the revised bill (status waiting_bill); the
// revised bill replaces the old one on every line of that bill — the old one
// is kept, marked CANCELLED. The billed quantity and rate follow the revised
// bill (so Payments Due does). QC opens again only for a line whose revised
// quantity is not what QC counted.
const DN_REASONS = {
  revised_bill: 'Supplier revised the bill',
  replaced: 'Supplier replaced the goods',
  too_small: 'Amount too small to claim',
  other: 'Other',
};
const txt = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isShortNote = (dn) => /^Short against invoice/i.test(dn.notes || '');

router.put('/:id/debit-notes/:dnId/not-needed', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const dn = await db.get(`SELECT dn.*, poi.description AS item_description FROM purchase_debit_notes dn
      LEFT JOIN purchase_order_items poi ON poi.id = dn.po_item_id WHERE dn.id=$1 AND dn.po_id=$2`, [req.params.dnId, req.params.id]);
    if (!dn) return res.status(404).json({ error: 'Debit note not found' });
    if (dn.status !== 'pending') return res.status(400).json({ error: 'Only a debit note waiting to be raised can be closed.' });
    const reason = String(req.body?.reason || '');
    if (!DN_REASONS[reason]) return res.status(400).json({ error: 'Pick why the debit note is not needed.' });
    const note = txt(req.body?.note);
    if (reason === 'other' && note.length < 3) return res.status(400).json({ error: 'Say why the debit note is not needed.' });
    const po = await db.get('SELECT id, po_number FROM purchase_orders WHERE id=$1', [dn.po_id]);
    const waiting = reason === 'revised_bill';
    const r = await db.run(`UPDATE purchase_debit_notes SET status=$1, closed_reason=$2, closed_note=$3, closed_by=$4, closed_at=NOW()
      WHERE id=$5 AND status='pending'`, [waiting ? 'waiting_bill' : 'not_needed', reason, note || null, req.user.id, dn.id]);
    if (!r.rowCount) return res.status(409).json({ error: 'The debit note just changed — refresh.' });
    const what = `${dn.item_description || 'item'} (${Number(dn.rejected_qty)} ${isShortNote(dn) ? 'short' : 'rejected'}, ₹${Number(dn.suggested_amount) || 0})`;
    await logActivity(null, null, 'debit_note_not_needed',
      `${po.po_number}: debit note for ${what} — no need to raise: ${DN_REASONS[reason]}${note ? ` (${note})` : ''}${waiting ? '; waiting for accounts to attach the revised bill' : ''}`, req.user.id);
    if (waiting) {
      try {
        const acc = await db.all("SELECT id FROM users WHERE role='accounts' AND id != $1", [req.user.id]);
        for (const u of acc) {
          await createNotification(db, { userId: u.id, type: 'revised_bill_needed', title: `Attach the revised bill — ${po.po_number}`,
            body: `${what}: the supplier revised the bill instead of a debit note. Attach the revised bill on the debit note (PO page).`,
            link: `/purchases/${po.id}`, sourceUserId: req.user.id });
        }
      } catch (e) { console.error('revised-bill notify failed:', e.message); }
    }
    res.json({ message: waiting ? 'Waiting for the revised bill — accounts have been told.' : 'Closed — no debit note to raise.' });
  } catch (err) {
    console.error('[po/debit-note not-needed] error:', err);
    res.status(500).json({ error: err.message || 'Could not close the debit note' });
  }
});

// Undo "No need to raise" — only until a revised bill has gone on the PO.
router.put('/:id/debit-notes/:dnId/raise-after-all', authenticate, authorize('owner'), async (req, res) => {
  try {
    const db = getDB();
    const dn = await db.get('SELECT * FROM purchase_debit_notes WHERE id=$1 AND po_id=$2', [req.params.dnId, req.params.id]);
    if (!dn) return res.status(404).json({ error: 'Debit note not found' });
    if (!['waiting_bill', 'not_needed'].includes(dn.status)) return res.status(400).json({ error: 'This debit note is not closed.' });
    if (dn.revised_bill_file) return res.status(400).json({ error: 'The revised bill is already on the PO — this debit note was settled by it.' });
    await db.run(`UPDATE purchase_debit_notes SET status='pending', closed_reason=NULL, closed_note=NULL, closed_by=NULL, closed_at=NULL WHERE id=$1`, [dn.id]);
    const po = await db.get('SELECT po_number FROM purchase_orders WHERE id=$1', [dn.po_id]);
    await logActivity(null, null, 'debit_note_reopened', `${po.po_number}: debit note #${dn.id} to be raised after all (was: ${DN_REASONS[dn.closed_reason] || dn.closed_reason})`, req.user.id);
    res.json({ message: 'Back to be raised.' });
  } catch (err) {
    console.error('[po/debit-note reopen] error:', err);
    res.status(500).json({ error: err.message || 'Could not reopen the debit note' });
  }
});

// The PO's received lines on the same bill as the debit note's line.
async function billLinesOf(db, poId, dn) {
  const all = await db.all(`SELECT poi.*, to_char(poi.received_at, 'YYYY-MM-DD') AS received_day
    FROM purchase_order_items poi WHERE poi.po_id=$1 AND poi.received ORDER BY poi.id`, [poId]);
  const mine = all.find(l => l.id === dn.po_item_id);
  if (!mine) return [];
  const key = invoiceKey(mine);
  return all.filter(l => invoiceKey(l) === key);
}

// What a revised quantity means for a line (see the rule above).
function revisedOutcome(line, newQty) {
  const oldBilled = line.billed_qty != null ? Number(line.billed_qty) : Number(line.qty);
  const qcDone = ['approved', 'partial', 'rejected'].includes(line.qc_status);
  const accepted = line.qc_status === 'rejected' ? 0 : Number(line.qc_received_qty) || 0;
  const rejected = Number(line.qc_rejected_qty) || 0;
  const arrived = accepted + rejected;
  const near = (a, b) => Math.abs(a - b) <= weighAllowance(line.unit, b) + 1e-9;
  const base = { id: line.id, description: line.description, unit: line.unit, old_billed: oldBilled, new_billed: newQty,
    qc_done: qcDone, accepted: qcDone ? accepted : null, arrived: qcDone ? arrived : null };
  if (Math.abs(newQty - oldBilled) < 1e-9) return { ...base, kind: 'same', says: 'no change on this line' };
  if (!qcDone) return { ...base, kind: 'no_qc', says: 'QC not done yet — it checks against the revised bill' };
  if (near(newQty, accepted)) return { ...base, kind: 'matches', says: `matches what QC passed (${accepted}) — its debit notes close` };
  if (rejected > 0 && near(newQty, arrived)) {
    return { ...base, kind: 'still_rejected', says: `still charges the ${rejected} rejected — a short note closes, the rejection note stays to raise` };
  }
  return { ...base, kind: 'qc_again', says: `QC counted ${arrived}${rejected ? ` (${accepted} passed)` : ''} — QC counts this line again` };
}

// Reads the revised bill against the lines on that bill (nothing is saved).
router.post('/:id/debit-notes/:dnId/read-revised-bill', authenticate, authorize('owner', 'admin', 'accounts'), parseInvoiceOnly, async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT po.*, s.name AS supplier_name FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id=$1', [req.params.id]);
    const dn = po && await db.get('SELECT * FROM purchase_debit_notes WHERE id=$1 AND po_id=$2', [req.params.dnId, po.id]);
    if (!dn) return res.status(404).json({ error: 'Debit note not found' });
    const lines = await billLinesOf(db, po.id, dn);
    const info = lines.map(l => ({ id: l.id, description: l.description, unit: l.unit, billed_qty: l.billed_qty != null ? Number(l.billed_qty) : Number(l.qty), rate: Number(l.rate) || 0,
      qc_status: l.qc_status, accepted: l.qc_status === 'rejected' ? 0 : (l.qc_received_qty != null ? Number(l.qc_received_qty) : null), rejected: Number(l.qc_rejected_qty) || 0 }));
    let read = { readable: false, notes: 'Attach the revised bill to read it.' };
    if (req.file) {
      try {
        read = await readInvoice({ buffer: req.file.buffer, mimetype: req.file.mimetype, po,
          lines: lines.map(l => ({ id: l.id, description: l.description, unit: l.unit, qty: l.billed_qty != null ? Number(l.billed_qty) : Number(l.qty), rate: l.rate })) });
      } catch (e) { console.error('[revised bill] read failed:', e.message); read = { readable: false, notes: 'The bill could not be read just now — type the figures from it.' }; }
    }
    res.json({ lines: info, invoice_no: lines[0]?.invoice_no || null, read });
  } catch (err) {
    console.error('[po/read-revised-bill] error:', err);
    res.status(500).json({ error: err.message || 'Could not read the bill' });
  }
});

// Checks the figures typed from the revised bill: { error } | { value }.
async function checkRevisedBill(db, poId, dnId, body) {
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [poId]);
  const dn = po && await db.get('SELECT * FROM purchase_debit_notes WHERE id=$1 AND po_id=$2', [dnId, po.id]);
  if (!dn) return { error: 'Debit note not found', status: 404 };
  if (dn.status !== 'waiting_bill') return { error: 'This debit note is not waiting for a revised bill.' };
  const lines = await billLinesOf(db, po.id, dn);
  if (!lines.length) return { error: 'The line this debit note is for is not received any more.' };
  let typed = body?.lines;
  if (typeof typed === 'string') { try { typed = JSON.parse(typed); } catch { typed = null; } }
  if (!Array.isArray(typed)) return { error: 'Enter each line as the revised bill shows it.' };
  const byId = new Map(typed.map(t => [parseInt(t?.po_item_id, 10), t]));
  const out = [];
  for (const l of lines) {
    const t = byId.get(l.id);
    if (!t) return { error: `"${l.description}": enter what the revised bill shows (0 if it is not on it).` };
    const q = t.billed_qty === '' || t.billed_qty == null ? NaN : Number(t.billed_qty);
    if (!(q >= 0)) return { error: `"${l.description}": enter the quantity on the revised bill (0 if it is not on it).` };
    const rate = t.rate === '' || t.rate == null ? Number(l.rate) || 0 : Number(t.rate);
    if (!(rate >= 0)) return { error: `"${l.description}": the rate is not a number.` };
    out.push({ line: l, qty: round6(q), rate: Math.round(rate * 1e4) / 1e4, outcome: revisedOutcome(l, round6(q)) });
  }
  const invoiceNo = txt(body?.invoice_no, 60) || lines[0].invoice_no || null;
  const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.invoice_date || '')) ? body.invoice_date : null;
  const gst = body?.gst_percent === '' || body?.gst_percent == null ? null : Number(body.gst_percent);
  if (gst != null && !(gst >= 0 && gst <= 28)) return { error: 'GST on the revised bill looks wrong.' };
  const pf = body?.packaging_forwarding === '' || body?.packaging_forwarding == null ? null : Number(body.packaging_forwarding);
  if (pf != null && !(pf >= 0)) return { error: 'Packaging & forwarding on the revised bill looks wrong.' };
  return { value: { po, dn, lines: out, invoiceNo, invoiceDate, gst, pf } };
}

router.post('/:id/debit-notes/:dnId/revised-bill/check', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  try {
    const c = await checkRevisedBill(getDB(), req.params.id, req.params.dnId, req.body);
    if (c.error) return res.status(c.status || 400).json({ error: c.error });
    res.json({ outcomes: c.value.lines.map(l => l.outcome) });
  } catch (err) {
    console.error('[po/revised-bill check] error:', err);
    res.status(500).json({ error: err.message || 'Could not check the bill' });
  }
});

router.post('/:id/debit-notes/:dnId/revised-bill', authenticate, authorize('owner', 'admin', 'accounts'), ...uploadPurchaseInvoice, async (req, res) => {
  try {
    const db = getDB();
    if (!req.file) return res.status(400).json({ error: 'Attach the revised bill.' });
    const c = await checkRevisedBill(db, req.params.id, req.params.dnId, req.body);
    if (c.error) return res.status(c.status || 400).json({ error: c.error });
    const v = c.value;
    const { po, dn } = v;
    const newName = req.file.originalname;
    const today = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata' }).format(new Date()).replace(/\//g, '.');

    // The old bill: kept, marked CANCELLED (the original stays in storage too).
    const first = v.lines.find(l => l.line.id === dn.po_item_id)?.line || v.lines[0].line;
    let cancelled = { file_path: first.invoice_file, marked: false };
    if (first.invoice_file) {
      try {
        const old = await downloadFromStorage(first.invoice_file);
        const m = await markCancelled(old, first.invoice_original_name || 'bill',
          `Cancelled ${today} — replaced by the revised bill${v.invoiceNo ? ` ${v.invoiceNo}` : ''} (${po.po_number})`);
        if (m) cancelled = { file_path: await uploadToStorage('purchase-invoices', storageFilename(m.name), m.buffer, 'application/pdf'), marked: true };
      } catch (e) { console.error('[revised bill] marking the old bill failed:', e.message); }
    }

    const qcAgain = [];
    const moved = [];
    await db.withTransaction(async (client) => {
      const tx = clientDb(client);
      await client.query("SET LOCAL lock_timeout = '10s'");
      const cur = await tx.get('SELECT status FROM purchase_debit_notes WHERE id=$1 FOR UPDATE', [dn.id]);
      if (cur?.status !== 'waiting_bill') throw Object.assign(new Error('The debit note just changed — refresh.'), { status: 409 });
      if (first.invoice_file) {
        await tx.run(`INSERT INTO purchase_cancelled_bills (po_id, invoice_no, file_path, original_name, original_path, marked, replaced_by_file, replaced_by_name, debit_note_id, item_ids, cancelled_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [po.id, first.invoice_no || null, cancelled.file_path, first.invoice_original_name || null, first.invoice_file, cancelled.marked,
            req.file.storagePath, newName, dn.id, v.lines.map(l => l.line.id), req.user.id]);
      }
      if (v.gst != null && Math.abs(v.gst - (Number(po.igst_percent) || 0)) > 1e-9) {
        await tx.run('UPDATE purchase_orders SET gst_before_bills = COALESCE(gst_before_bills, igst_percent), igst_percent=$1 WHERE id=$2', [v.gst, po.id]);
      }
      if (v.pf != null) await tx.run('UPDATE purchase_orders SET pf_before_bills = COALESCE(pf_before_bills, transport_charges) WHERE id=$1', [po.id]);
      for (const l of v.lines) {
        await tx.run(`UPDATE purchase_order_items SET invoice_file=$1, invoice_original_name=$2, invoice_no=$3, invoice_date=COALESCE($4::date, invoice_date),
            billed_qty=$5::numeric, qty=$5::numeric, rate=$6, amount=$7, billed_pf=CASE WHEN $8::numeric IS NULL THEN billed_pf ELSE $8::numeric END WHERE id=$9`,
          [req.file.storagePath, newName, v.invoiceNo, v.invoiceDate, l.qty, l.rate, Math.round(l.qty * l.rate * 100) / 100, v.pf, l.line.id]);
        const k = l.outcome.kind;
        const notes = await tx.all(`SELECT * FROM purchase_debit_notes WHERE po_item_id=$1 AND status IN ('pending', 'waiting_bill')`, [l.line.id]);
        const settle = async (n, why) => tx.run(`UPDATE purchase_debit_notes SET status='not_needed', closed_reason='revised_bill',
            closed_note=$1, closed_by=COALESCE(closed_by, $2), closed_at=COALESCE(closed_at, NOW()), revised_bill_file=$3, revised_bill_name=$4 WHERE id=$5`,
          [[n.closed_note, why].filter(Boolean).join(' — '), req.user.id, req.file.storagePath, newName, n.id]);
        const backToRaise = async (n, why) => tx.run(`UPDATE purchase_debit_notes SET status='pending', closed_reason=NULL, closed_by=NULL, closed_at=NULL,
            closed_note=$1 WHERE id=$2`, [why, n.id]);
        for (const n of notes) {
          if (k === 'matches') await settle(n, `Revised bill${v.invoiceNo ? ` ${v.invoiceNo}` : ''} bills ${l.qty} — matches what QC passed`);
          else if (k === 'qc_again') await settle(n, `Revised bill bills ${l.qty}, QC counted ${l.outcome.arrived} — QC counts again; the redo opens any debit note still needed`);
          else if (k === 'still_rejected') {
            if (isShortNote(n)) await settle(n, `Revised bill bills ${l.qty} — no longer short`);
            else if (n.status === 'waiting_bill') await backToRaise(n, `The revised bill still charges the ${Number(n.rejected_qty)} rejected — raise the debit note`);
          } else if (n.status === 'waiting_bill') {
            await backToRaise(n, k === 'same' ? `The revised bill did not change this line (still ${l.qty}) — raise the debit note` : 'Revised bill attached before QC — raise if QC still finds it short');
          }
        }
        if (k === 'qc_again') qcAgain.push(l);
      }
      await settleBillCharges(tx, po.id);
      await recomputePoTotals(tx, po.id);
      const changed = v.lines.filter(l => l.outcome.kind !== 'same').map(l => `"${l.line.description}" ${l.outcome.old_billed} → ${l.qty}${Math.abs(l.rate - Number(l.line.rate)) > 1e-9 ? ` @ ₹${l.rate}` : ''}`);
      await tx.run(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES (NULL, NULL, 'purchase_revised_bill', $1, $2)`,
        [`${po.po_number}: revised bill${v.invoiceNo ? ` ${v.invoiceNo}` : ''} attached (${newName}) — the old bill is kept marked CANCELLED. ${changed.length ? `Changed: ${changed.join('; ')}.` : 'No quantity changed.'}${qcAgain.length ? ` QC counts again: ${qcAgain.map(l => l.line.description).join(', ')}.` : ''}`, req.user.id]);
    });

    for (const l of qcAgain) {
      const r = await sendQcBack(db, po, l.line.id, req.user, `the revised bill${v.invoiceNo ? ` ${v.invoiceNo}` : ''} bills ${l.qty} but QC counted ${l.outcome.arrived}`);
      if (r.error) console.error('[revised bill] QC could not be opened again:', r.error); else moved.push(...r.moved);
    }
    // The owner knows what the revised bill did.
    try {
      const owners = await db.all("SELECT id FROM users WHERE role='owner' AND id != $1", [req.user.id]);
      for (const u of owners) {
        await createNotification(db, { userId: u.id, type: 'revised_bill_attached', title: `Revised bill on ${po.po_number}`,
          body: v.lines.filter(l => l.outcome.kind !== 'same').map(l => `${l.line.description}: ${l.outcome.says}`).join(' · ') || 'No quantity changed — the debit note is back to be raised.',
          link: `/purchases/${po.id}`, sourceUserId: req.user.id });
      }
    } catch (e) { console.error('revised-bill notify failed:', e.message); }
    res.json({ message: 'Revised bill attached — the old bill is kept, marked CANCELLED.', outcomes: v.lines.map(l => l.outcome), marked: cancelled.marked });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[po/revised-bill] error:', err);
    res.status(500).json({ error: err.message || 'Could not attach the revised bill' });
  }
});

router.get('/last-rate/:itemId', authenticate, async (req, res) => {
  // The last rate in the unit asked for (default: the item's own unit) — a
  // per-kg rate is never offered for a line in feet, or the other way round.
  const db = getDB();
  const inv = await db.get('SELECT unit FROM inventory_items WHERE id=$1', [req.params.itemId]);
  const want = req.query.unit || inv?.unit;
  const recent = await db.all(
    `SELECT poi.rate, poi.unit FROM purchase_order_items poi
     JOIN purchase_orders po ON po.id = poi.po_id
     WHERE poi.inventory_item_id = $1
     ORDER BY po.created_at DESC, poi.id DESC LIMIT 20`,
    [req.params.itemId]
  );
  const last = recent.find(r => sameUnit(r.unit || inv?.unit, want));
  res.json({ rate: last?.rate || 0 });
});

router.delete('/:id', authenticate, authorize('owner', 'admin'), async (req, res) => {
  try {
    const db = getDB();
    const po = await db.get('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) return res.status(404).json({ error: 'Not found' });
    if (req.user.role !== 'owner' && !['draft', 'rejected'].includes(po.status)) {
      return res.status(400).json({ error: 'Only draft or rejected POs can be deleted' });
    }

    // Reverse any stock this PO still has on hand (from its FIFO lots), then remove
    // the lots — they reference the PO and would otherwise block the delete.
    const lots = await db.all('SELECT * FROM inventory_fifo_lots WHERE po_id=$1', [po.id]);
    for (const lot of lots) {
      const remaining = Number(lot.qty_remaining) || 0;
      if (remaining > 0 && lot.item_id) {
        const inv = await db.get('SELECT current_stock FROM inventory_items WHERE id=$1', [lot.item_id]);
        if (inv) {
          const newStock = (Number(inv.current_stock) || 0) - remaining;
          await db.run('UPDATE inventory_items SET current_stock=$1 WHERE id=$2', [newStock, lot.item_id]);
          await db.insert(
            `INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, po_number, notes, created_by)
             VALUES ($1,'return_from_production',$2,$3,$4,$5,$6)`,
            [lot.item_id, remaining, newStock, po.po_number, `PO ${po.po_number} deleted — on-hand stock reversed`, req.user.id]
          );
        }
      }
    }
    await db.run('DELETE FROM inventory_fifo_lots WHERE po_id=$1', [po.id]);
    await db.run('DELETE FROM purchase_order_messages WHERE po_id=$1', [po.id]);
    await db.run('DELETE FROM purchase_material_qc WHERE po_id=$1', [po.id]);
    await db.run('DELETE FROM purchase_order_items WHERE po_id=$1', [po.id]);
    await db.run('DELETE FROM purchase_orders WHERE id=$1', [po.id]);
    res.json({ message: 'Purchase order deleted' });
  } catch (err) {
    console.error('[po/delete] error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete' });
  }
});

router.get('/:id/messages', authenticate, async (req, res) => {
  const db = getDB();
  const messages = await db.all(
    `SELECT pom.*, u.name as user_name, u.role as user_role
     FROM purchase_order_messages pom
     JOIN users u ON pom.user_id = u.id
     WHERE pom.po_id = $1
     ORDER BY pom.created_at ASC`,
    [req.params.id]
  );
  for (const msg of messages) {
    msg.attachments = await db.all(
      'SELECT id, file_path, file_name, file_size, mime_type FROM purchase_order_message_attachments WHERE message_id = $1',
      [msg.id]
    );
  }
  res.json(messages);
});

// The work lives in services/actions/purchaseOrders.js (shared with WhatsApp),
// which also cleans the @mentions (whole numbers, once each, at most 25).
router.post('/:id/messages', authenticate, ...uploadChatAttachments, async (req, res) => {
  try {
    const { message } = req.body;
    let mentionIds = req.body.mentionIds;
    if (typeof mentionIds === 'string') try { mentionIds = JSON.parse(mentionIds); } catch { mentionIds = []; }
    const hasFiles = req.files?.length > 0;
    if (!message?.trim() && !hasFiles) return res.status(400).json({ error: 'Message or attachment required' });

    const r = await poActions.postPoMessage(getDB(), {
      poId: req.params.id, actor: req.user, message, mentionIds, via: 'app',
      attachments: hasFiles ? req.files : [],
    });
    if (!r.ok) return sendActionError(res, r, { not_found: 'Not found' });
    res.status(201).json({ id: r.data.id });
  } catch (e) {
    console.error('[po/messages] error:', e);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// For scripts/test_po_adjustments.cjs: the Payments Due parts, read on a test transaction.
router.payableParts = payableParts;
router.adjustmentFrom = adjustmentFrom;
router.PO_ADJ_SQL = PO_ADJ_SQL;
router.PO_PAID_SQL = PO_PAID_SQL;
router.resolveConversion = resolveConversion;

module.exports = router;
