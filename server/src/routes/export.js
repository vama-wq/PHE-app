const router = require('express').Router();
const XLSX = require('xlsx');
const { getDB } = require('../db');
const { authenticate, authorize, withCustomerVisibility } = require('../middleware/auth');

const STAGE_NAMES = {
  1:'Coil',2:'Coil + Tube Cutting',3:'Ohms',4:'Spot',5:'Tube Cutting',
  6:'Filling',7:'HV + Light Check (1)',8:'Draw',9:'HV + Light Check (2)',
  10:'Straightening',11:'Trimming',12:'Spot Annealing or Furnace Annealing',
  13:'Buffing',14:'Bending',15:'In Plating',16:'Plating Completed',
  17:'Kharoch Process',18:'Overnight Oven',19:'HV + Light Check (3)',
  20:'Nipple Press',21:'3 Hours Oven',22:'Sealing',23:'HV + Light Check (4)',
  24:'Cleaning',25:'Nut Washer',26:'HV + Light Check (5)',
  27:'Ohms + Meggar',28:'Quality Check',29:'Dispatch',
};

function sendXlsx(res, workbook, filename) {
  const buf = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buf);
}

function autoWidth(ws) {
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  const widths = [];
  for (let C = range.s.c; C <= range.e.c; C++) {
    let max = 10;
    for (let R = range.s.r; R <= range.e.r; R++) {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
      if (cell && cell.v != null) {
        const len = String(cell.v).length;
        if (len > max) max = len;
      }
    }
    widths.push({ wch: Math.min(max + 2, 50) });
  }
  ws['!cols'] = widths;
}

// ── Orders ────────────────────────────────────────────────────────────────────
router.get('/orders', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const canSeeNames = withCustomerVisibility(req);
  const rows = await getDB().all(`
    SELECT o.order_code, c.customer_code, ${canSeeNames ? "c.name as customer_name," : ''}
      o.order_date, o.dispatch_date, o.status, o.notes,
      u.name as created_by, o.created_at
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON o.created_by = u.id
    ORDER BY o.created_at DESC
  `);

  const data = rows.map(r => ({
    'Order Code':    r.order_code,
    'Customer Code': r.customer_code,
    ...(canSeeNames ? { 'Customer Name': r.customer_name || '' } : {}),
    'Order Date':    r.order_date || '',
    'Dispatch Date': r.dispatch_date || '',
    'Status':        r.status,
    'Notes':         r.notes || '',
    'Created By':    r.created_by || '',
    'Created At':    r.created_at || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Orders');
  sendXlsx(res, wb, `orders_${Date.now()}.xlsx`);
});

// ── Job Cards ─────────────────────────────────────────────────────────────────
router.get('/job-cards', authenticate, authorize('owner', 'admin', 'accounts', 'production'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT jc.job_card_no, o.order_code, c.customer_code,
      jc.qty, jc.dispatch_date, jc.status, jc.current_stage,
      u.name as uploaded_by, jc.created_at
    FROM job_cards jc
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON jc.uploaded_by = u.id
    ORDER BY jc.dispatch_date ASC
  `);

  const data = rows.map(r => ({
    'Job Card No':   r.job_card_no,
    'Order Code':    r.order_code,
    'Customer':      r.customer_code,
    'Qty':           r.qty ?? '',
    'Dispatch Date': r.dispatch_date || '',
    'Status':        r.status,
    'Current Stage': r.current_stage > 0 ? `Stage ${r.current_stage}: ${STAGE_NAMES[r.current_stage] || ''}` : '',
    'Uploaded By':   r.uploaded_by || '',
    'Created At':    r.created_at || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Job Cards');
  sendXlsx(res, wb, `job_cards_${Date.now()}.xlsx`);
});

// ── Inventory ─────────────────────────────────────────────────────────────────
router.get('/inventory', authenticate, authorize('owner', 'admin', 'accounts', 'design'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT item_code, name, name_gu, category, unit, current_stock, reorder_level, min_order_qty, unit_cost, notes
    FROM inventory_items WHERE COALESCE(approval_status,'approved')='approved' ORDER BY category, item_code
  `);

  const showCost = req.user.role !== 'design'; // QC/design never sees costs
  const data = rows.map(r => ({
    'Item Code':      r.item_code,
    'Name':           r.name,
    'Name (ગુજરાતી)': r.name_gu || '',
    'Category':       r.category || '',
    'Unit':           r.unit,
    'Current Stock':  r.current_stock,
    'Reorder Level':  r.reorder_level,
    'Min Order Qty':  r.min_order_qty || 0,
    ...(showCost ? { 'Unit Cost': r.unit_cost || 0 } : {}),
    'Status':         Number(r.reorder_level) > 0 && r.current_stock <= r.reorder_level ? 'LOW STOCK' : 'OK',
    'Notes':          r.notes || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
  sendXlsx(res, wb, `inventory_${Date.now()}.xlsx`);
});

// ── Finished Goods (owner, 8 Oct 2026) ──────────────────────────────────────
// The Finished Goods list as it stands: one row per product, the same figures
// the page shows, plus where it is stored and when stock last came in / went out.
router.get('/finished-goods', authenticate, async (req, res) => {
  const rows = await getDB().all(`
    SELECT COALESCE(fg.base_drawing_no, fg.drawing_no) AS item_code, fg.drawing_no, fg.product_code,
           fg.tube_material, fg.tube_diameter, fg.wattage, fg.voltage, fg.plating_instructions,
           fg.location, fg.qty_in, fg.qty_available, fg.notes,
           (SELECT COUNT(*) FROM finished_goods_log l WHERE l.finished_good_id = fg.id AND l.movement_type = 'inward')::int AS inward_batches,
           (SELECT MAX(l.created_at) FROM finished_goods_log l WHERE l.finished_good_id = fg.id AND l.movement_type = 'inward') AS last_in,
           (SELECT MAX(l.created_at) FROM finished_goods_log l WHERE l.finished_good_id = fg.id AND l.movement_type <> 'inward') AS last_out
      FROM finished_goods fg
     ORDER BY (fg.qty_available > 0) DESC, COALESCE(fg.base_drawing_no, fg.drawing_no)`);
  const day = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
  const data = rows.map(r => ({
    'Item Code':       r.item_code || '',
    'Product Code':    r.product_code || '',
    'Tube':            r.tube_material || '',
    'Tube Dia (mm)':   r.tube_diameter ?? '',
    'Wattage':         r.wattage ?? '',
    'Voltage':         r.voltage ?? '',
    'Plating':         r.plating_instructions || '',
    'Location':        r.location || '',
    'Total Inward':    Number(r.qty_in) || 0,
    'In Stock':        Number(r.qty_available) || 0,
    'Status':          Number(r.qty_available) > 0 ? 'In stock' : 'Out of stock',
    'Inward Batches':  r.inward_batches || 0,
    'Last In':         day(r.last_in),
    'Last Out':        day(r.last_out),
    'Notes':           r.notes || '',
  }));
  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Finished Goods');
  sendXlsx(res, wb, `finished_goods_${new Date().toISOString().slice(0, 10)}.xlsx`);
});

// ── Customers ─────────────────────────────────────────────────────────────────
router.get('/customers', authenticate, authorize('owner', 'admin', 'accounts'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT customer_code, name, contact_person, phone, email, address, notes, created_at
    FROM customers ORDER BY customer_code
  `);

  const data = rows.map(r => ({
    'Customer Code':  r.customer_code,
    'Name':           r.name,
    'Contact Person': r.contact_person || '',
    'Phone':          r.phone || '',
    'Email':          r.email || '',
    'Address':        r.address || '',
    'Notes':          r.notes || '',
    'Created At':     r.created_at || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Customers');
  sendXlsx(res, wb, `customers_${Date.now()}.xlsx`);
});

// ── Production Checklist ──────────────────────────────────────────────────────
router.get('/production-checklist', authenticate, authorize('owner', 'admin', 'production'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT jc.job_card_no, o.order_code, c.customer_code,
      pc.stage_no, pc.done,
      pc.value1, pc.value2,
      pc.rejection_qty, pc.remade_qty,
      pc.done_at, u.name as updated_by
    FROM production_checklist pc
    JOIN job_cards jc ON pc.job_card_id = jc.id
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON pc.updated_by = u.id
    WHERE pc.done = 1
    ORDER BY jc.job_card_no, pc.stage_no
  `);

  const data = rows.map(r => ({
    'Job Card No':   r.job_card_no,
    'Order Code':    r.order_code,
    'Customer':      r.customer_code,
    'Stage No':      r.stage_no,
    'Stage Name':    STAGE_NAMES[r.stage_no] || '',
    'Done':          r.done ? 'Yes' : 'No',
    'Value 1':       r.value1 || '',
    'Value 2':       r.value2 || '',
    'Rejection Qty': r.rejection_qty || 0,
    'Remade Qty':    r.remade_qty || 0,
    'Completed At':  r.done_at || '',
    'Updated By':    r.updated_by || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Production Checklist');
  sendXlsx(res, wb, `production_checklist_${Date.now()}.xlsx`);
});

// ── Rejections ────────────────────────────────────────────────────────────────
router.get('/rejections', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT jc.job_card_no, o.order_code, c.customer_code,
      pc.stage_no, pc.rejection_qty, pc.remade_qty,
      pc.done_at,
      jc.status as card_status,
      jch.status as hold_status, jch.approved_at,
      ua.name as approved_by
    FROM production_checklist pc
    JOIN job_cards jc ON pc.job_card_id = jc.id
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN job_card_holds jch ON jch.job_card_id = pc.job_card_id AND jch.stage_no = pc.stage_no
    LEFT JOIN users ua ON jch.approved_by = ua.id
    WHERE pc.rejection_qty > 0
    ORDER BY (pc.rejection_qty > 2) DESC, pc.rejection_qty DESC
  `);

  const data = rows.map(r => ({
    'Job Card No':    r.job_card_no,
    'Order Code':     r.order_code,
    'Customer':       r.customer_code,
    'Stage No':       r.stage_no,
    'Stage Name':     STAGE_NAMES[r.stage_no] || '',
    'Rejection Qty':  r.rejection_qty,
    'Remade Qty':     r.remade_qty || 0,
    'Critical':       r.rejection_qty > 2 ? 'YES' : 'No',
    'Card Status':    r.card_status,
    'Hold Status':    r.hold_status || '',
    'Approved By':    r.approved_by || '',
    'Approved At':    r.approved_at || '',
    'Stage Done At':  r.done_at || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Rejections');
  sendXlsx(res, wb, `rejections_${Date.now()}.xlsx`);
});

// ── Dispatch Checklist ────────────────────────────────────────────────────────
router.get('/dispatch-checklist', authenticate, authorize('owner', 'admin', 'accounts', 'production'), async (req, res) => {
  const db = getDB();
  const canSeeNames = withCustomerVisibility(req);

  // Get all dispatched (or qc_approved/packaging) job cards
  const cards = await db.all(`
    SELECT jc.id, jc.job_card_no, jc.drawing_no, jc.product_name,
      jc.qty, jc.dispatch_date, jc.dispatched_at, jc.status,
      o.order_code, o.order_type,
      c.customer_code, ${canSeeNames ? "c.name as customer_name," : ''}
      GREATEST(
        jc.qty
          - COALESCE((SELECT SUM(rejection_qty) FROM production_checklist WHERE job_card_id = jc.id), 0)
          + LEAST(
              COALESCE((SELECT SUM(CASE WHEN stage_no != 29 THEN remade_qty ELSE 0 END) FROM production_checklist WHERE job_card_id = jc.id), 0),
              COALESCE((SELECT SUM(rejection_qty) FROM production_checklist WHERE job_card_id = jc.id), 0)
            ),
        0
      ) as net_qty,
      (SELECT dispatched_qty FROM production_checklist WHERE job_card_id = jc.id AND stage_no = 29 LIMIT 1) as dispatched_qty
    FROM job_cards jc
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    WHERE jc.status IN ('qc_approved','packaging','dispatched')
    ORDER BY jc.dispatch_date ASC, jc.job_card_no
  `);

  // Get all checklist stages for these cards
  const cardIds = cards.map(c => c.id);
  if (cardIds.length === 0) {
    const ws = XLSX.utils.json_to_sheet([{ Message: 'No dispatched job cards found' }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Dispatch Checklist');
    return sendXlsx(res, wb, `dispatch_checklist_${Date.now()}.xlsx`);
  }

  const placeholders = cardIds.map((_, i) => `$${i + 1}`).join(',');
  const stages = await db.all(`
    SELECT pc.job_card_id, pc.stage_no, pc.done, pc.value1, pc.value2,
      pc.rejection_qty, pc.remade_qty, pc.worker_name, pc.scrap_value,
      pc.dispatched_qty as stage_dispatched_qty, pc.done_at,
      u.name as updated_by
    FROM production_checklist pc
    LEFT JOIN users u ON pc.updated_by = u.id
    WHERE pc.job_card_id IN (${placeholders})
    ORDER BY pc.job_card_id, pc.stage_no
  `, cardIds);

  // Build stage lookup: { jobCardId -> { stageNo -> stageData } }
  const stageMap = {};
  for (const s of stages) {
    if (!stageMap[s.job_card_id]) stageMap[s.job_card_id] = {};
    stageMap[s.job_card_id][s.stage_no] = s;
  }

  const STAGE_NOS_LIST = [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29];

  // Sheet 1: Summary per job card
  const summaryData = cards.map(jc => ({
    'Job Card No':      jc.job_card_no,
    'Order Code':       jc.order_code,
    'Order Type':       jc.order_type || '',
    'Customer Code':    jc.customer_code,
    ...(canSeeNames ? { 'Customer Name': jc.customer_name || '' } : {}),
    'Drawing No':       jc.drawing_no || '',
    'Product Name':     jc.product_name || '',
    'Original Qty':     jc.qty ?? '',
    'Net Qty':          jc.net_qty ?? '',
    'Dispatched Qty':   jc.dispatched_qty ?? '',
    'Dispatch Date':    jc.dispatch_date || '',
    'Dispatched On (Actual)': jc.dispatched_at || '',
    'Status':           jc.status,
    'Stages Completed': Object.values(stageMap[jc.id] || {}).filter(s => s.done).length,
    'Total Rejected':   Object.values(stageMap[jc.id] || {}).reduce((a, s) => a + (parseInt(s.rejection_qty, 10) || 0), 0),
    'Total Remade':     Object.values(stageMap[jc.id] || {}).reduce((a, s) => a + (parseInt(s.remade_qty, 10) || 0), 0),
  }));

  const wsSummary = XLSX.utils.json_to_sheet(summaryData);
  autoWidth(wsSummary);

  // Sheet 2: Full stage-by-stage detail
  const detailData = [];
  for (const jc of cards) {
    const cardStages = stageMap[jc.id] || {};
    for (const stageNo of STAGE_NOS_LIST) {
      const s = cardStages[stageNo];
      if (!s) continue;
      detailData.push({
        'Job Card No':    jc.job_card_no,
        'Order Code':     jc.order_code,
        'Customer Code':  jc.customer_code,
        'Drawing No':     jc.drawing_no || '',
        'Stage No':       stageNo,
        'Stage Name':     STAGE_NAMES[stageNo] || `Stage ${stageNo}`,
        'Done':           s.done ? 'Yes' : 'No',
        'Worker Name':    s.worker_name || '',
        'Value 1':        s.value1 || '',
        'Value 2':        s.value2 || '',
        'Rejection Qty':  s.rejection_qty || 0,
        'Remade Qty':     s.remade_qty || 0,
        'Scrap Value':    s.scrap_value || '',
        'Dispatched Qty': stageNo === 29 ? (s.stage_dispatched_qty ?? '') : '',
        'Completed At':   s.done_at || '',
        'Updated By':     s.updated_by || '',
      });
    }
  }

  const wsDetail = XLSX.utils.json_to_sheet(detailData);
  autoWidth(wsDetail);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Stage Detail');
  sendXlsx(res, wb, `dispatch_checklist_${Date.now()}.xlsx`);
});

// ── QC Reports ────────────────────────────────────────────────────────────────
router.get('/qc-reports', authenticate, authorize('owner', 'admin', 'design'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT jc.job_card_no, o.order_code, c.customer_code,
      qr.result, qr.observations, qr.corrective_action, qr.product_weight,
      qr.file_name, u.name as created_by, qr.created_at
    FROM qc_reports qr
    JOIN job_cards jc ON qr.job_card_id = jc.id
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON qr.created_by = u.id
    ORDER BY qr.created_at DESC
  `);

  const data = rows.map(r => ({
    'Job Card No':       r.job_card_no,
    'Order Code':        r.order_code,
    'Customer':          r.customer_code,
    'Result':            r.result,
    'Observations':      r.observations || '',
    'Corrective Action': r.corrective_action || '',
    'Product Weight':    r.product_weight || '',
    'Report File':       r.file_name || '',
    'Created By':        r.created_by || '',
    'Created At':        r.created_at || '',
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  autoWidth(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'QC Reports');
  sendXlsx(res, wb, `qc_reports_${Date.now()}.xlsx`);
});

// ── Monthly Production Report — rich Excel (filters, conditional formatting, guide,
// per-item detail, days-to-dispatch by product, finished-goods suggestions, delay reasons) ──
const monthlyReport = require('../lib/monthlyReport');
router.get('/monthly-production', authenticate, authorize('owner'), async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  try {
    const buf = await monthlyReport.generate(getDB(), month);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="production_report_${month}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (e) {
    console.error('[monthly-production] failed:', e.message);
    res.status(500).json({ error: 'Failed to generate report: ' + e.message });
  }
});

// ── Petty Cash ledger ─────────────────────────────────────────────────────────
// Bank reconciliation (owner, 26 Nov 2026: "an export button for bank
// reconcilition … the separate bank payments for that month for kotak and
// kalupur … just like how there are statements of the bank"). One sheet per bank
// account, laid out like the bank's statement: only money that moved through that
// bank in the month, dated by Paid On (the bank's date; the entry date when none),
// an opening balance from everything before, a running balance and the closing
// balance to tie against the bank. Cash, Unpaid Bank and Paid — External entries
// never touch a bank, so they are left out. Owner and accounts (owner, 26 Nov 2026: "accounts as well"),
// month or period — the sheets carry the bank balances, which accounts otherwise do not see.
router.get('/bank-reconciliation', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  // A month (?month=YYYY-MM) or any period (?from=YYYY-MM-DD&to=YYYY-MM-DD, both days
  // included — owner, 26 Nov 2026: "if i want to get the bank reconcilitation for a period").
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
  let start, end, label, fileTag, closeDay;
  const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (isDay(req.query.from) && isDay(req.query.to)) {
    if (req.query.from > req.query.to) return res.status(400).json({ error: 'The From date must not be after the To date.' });
    start = req.query.from; closeDay = req.query.to;
    end = new Date(new Date(`${closeDay}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);   // the day after To
    label = `${fmtDay(start)} to ${fmtDay(closeDay)}`; fileTag = `${start}_to_${closeDay}`;
  } else {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    start = `${month}-01`;
    end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);   // first day of the next month
    closeDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }); fileTag = month;
  }
  const db = getDB();
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  const accounts = await db.all('SELECT id, name FROM bank_accounts ORDER BY id');
  const BANK_DATE = 'COALESCE(e.paid_on, e.entry_date)';
  const opening = await db.all(`
    SELECT e.bank_account_id AS id, SUM(CASE WHEN e.entry_type='top_up' THEN e.amount ELSE -e.amount END) AS bal
      FROM petty_cash_entries e
     WHERE e.payment_method='paid_bank' AND ${BANK_DATE} < $1::date
     GROUP BY 1`, [start]);
  const rows = await db.all(`
    SELECT e.id, e.bank_account_id, e.entry_type, e.category, e.paid_to, e.description, e.amount,
           ${BANK_DATE}::text AS bank_date, e.entry_date::text AS entry_date
      FROM petty_cash_entries e
     WHERE e.payment_method='paid_bank' AND ${BANK_DATE} >= $1::date AND ${BANK_DATE} < $2::date
     ORDER BY ${BANK_DATE}, e.id`, [start, end]);
  const openOf = (id) => r2((opening.find(o => (o.id ?? null) === id) || {}).bal);

  const HEAD = ['Bank date', 'Entry date', 'Entry #', 'Type', 'Category', 'Paid to / from', 'Description (with transaction no.)', 'Withdrawal (Dr)', 'Deposit (Cr)', 'Balance'];
  const sheetFor = (name, acctId) => {
    let bal = openOf(acctId), dr = 0, cr = 0;
    const aoa = [
      [`${name} — bank reconciliation, ${label}`],
      ['From the PHE app: only entries that went through this bank, by Paid On (the bank\'s date). Cash, Unpaid Bank and Paid — External entries are not here.'],
      [],
      HEAD,
      [start, '', '', 'Opening balance', '', '', '', '', '', bal],
    ];
    for (const e of rows.filter(x => (x.bank_account_id ?? null) === acctId)) {
      const amt = r2(e.amount), isIn = e.entry_type === 'top_up';
      bal = r2(bal + (isIn ? amt : -amt));
      if (isIn) cr = r2(cr + amt); else dr = r2(dr + amt);
      aoa.push([e.bank_date, e.entry_date, e.id, isIn ? 'Receipt' : 'Payment', e.category || '', e.paid_to || '',
        e.description || '', isIn ? '' : amt, isIn ? amt : '', bal]);
    }
    aoa.push([], ['', '', '', 'Totals for the period', '', '', '', dr, cr, ''],
      [closeDay, '', '', 'Closing balance', '', '', '', '', '', bal]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [12, 12, 8, 16, 18, 30, 60, 15, 15, 15].map(wch => ({ wch }));
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 9 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } }];
    // Money columns with two decimals and thousands separators.
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let R = 4; R <= range.e.r; R++) for (const C of [7, 8, 9]) {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
      if (cell && typeof cell.v === 'number') cell.z = '#,##,##0.00';
    }
    return ws;
  };
  const wb = XLSX.utils.book_new();
  for (const a of accounts) XLSX.utils.book_append_sheet(wb, sheetFor(a.name, a.id), String(a.name).slice(0, 31));
  // Bank entries with no account named (older rows) get their own sheet, so nothing is lost.
  if (rows.some(x => x.bank_account_id == null)) XLSX.utils.book_append_sheet(wb, sheetFor('No bank named', null), 'No bank named');
  if (!wb.SheetNames.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['No bank accounts set up']]), 'Bank');
  sendXlsx(res, wb, `bank_reconciliation_${fileTag}.xlsx`);
});

router.get('/petty-cash', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  // ?account=cash → a Cash-in-Hand-only statement (accounts can export this
  // for the supervisor). Otherwise the full ledger.
  const cashOnly = String(req.query.account || '').toLowerCase() === 'cash';
  if (cashOnly) {
    const rows = await getDB().all(`
      SELECT e.*, u.name AS created_by_name
      FROM petty_cash_entries e LEFT JOIN users u ON u.id = e.created_by
      WHERE e.payment_method='cash'
      ORDER BY e.entry_date ASC, e.id ASC`);
    let bal = 0;
    const data = rows.map(r => {
      const amt = Number(r.amount);
      bal += r.entry_type === 'top_up' ? amt : -amt;
      return {
        'Date':        r.entry_date || '',
        'Type':        r.entry_type === 'top_up' ? 'Top-up' : 'Expense',
        'Category':    r.category || '',
        'Description': r.description || '',
        'Paid To':     r.paid_to || '',
        'Cash In':     r.entry_type === 'top_up' ? amt : '',
        'Cash Out':    r.entry_type === 'expense' ? amt : '',
        'Cash Balance': Math.round(bal * 100) / 100,
        'Receipt':     r.receipt_original_name || '',
        'Recorded By': r.created_by_name || '',
      };
    });
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ Message: 'No cash entries yet' }]);
    autoWidth(ws);
    XLSX.utils.book_append_sheet(wb, ws, 'Cash in Hand');
    return sendXlsx(res, wb, `cash_in_hand_${Date.now()}.xlsx`);
  }

  const rows = await getDB().all(`
    SELECT e.*, u.name AS created_by_name, ba.name AS bank_account_name
    FROM petty_cash_entries e
    LEFT JOIN users u ON u.id = e.created_by
    LEFT JOIN bank_accounts ba ON ba.id = e.bank_account_id
    ORDER BY e.entry_date ASC, e.id ASC`);

  // Two running balances driven by payment_method:
  // cash → Cash balance, paid_bank → Bank balance, unpaid_bank → neither (pending)
  const METHOD_LABELS = { cash: 'Cash', paid_bank: 'Paid Bank', unpaid_bank: 'Unpaid Bank' };
  const isOwner = req.user.role === 'owner';
  let cashBal = 0, bankBal = 0;
  const data = rows.map(r => {
    const amt = Number(r.amount);
    const delta = r.entry_type === 'top_up' ? amt : -amt;
    if (r.payment_method === 'cash') cashBal += delta;
    else if (r.payment_method === 'paid_bank') bankBal += delta;
    return {
      'Date':         r.entry_date || '',
      'Type':         r.entry_type === 'top_up' ? 'Top-up' : 'Expense',
      'Category':     r.category || '',
      'Description':  r.description || '',
      'Paid To':      r.paid_to || '',
      'Method':       METHOD_LABELS[r.payment_method] || r.payment_method || '',
      'Bank Account': r.bank_account_name || '',
      'In':           r.entry_type === 'top_up' ? amt : '',
      'Out':          r.entry_type === 'expense' ? amt : '',
      'Cash Balance': cashBal,
      // Bank balance is owner-only — accounts' export omits the column
      ...(isOwner ? { 'Bank Balance': bankBal } : {}),
      'Receipt':      r.receipt_original_name || '',
      'Recorded By':  r.created_by_name || '',
    };
  });

  const catRows = await getDB().all(`
    SELECT to_char(entry_date, 'YYYY-MM') AS month, TRIM(category) AS category, SUM(amount) AS total
    FROM petty_cash_entries WHERE entry_type='expense'
    GROUP BY 1, 2 ORDER BY 1 DESC, total DESC`);
  const catData = catRows.map(r => ({ 'Month': r.month, 'Category': r.category || '', 'Total (₹)': Number(r.total) }));

  // Sampling drafts and their outcomes. Degrade to an empty sheet if the table
  // isn't queryable (e.g. boot-migration window) — never sink the whole export.
  let sampleRows = [];
  try {
    sampleRows = await getDB().all(`
      SELECT s.*, e.entry_date, u.name AS created_by_name, rv.name AS reviewed_by_name,
             sup.name AS linked_supplier_name, inv.item_code AS linked_item_code
      FROM petty_cash_samples s
      LEFT JOIN petty_cash_entries e ON e.id = s.entry_id
      LEFT JOIN users u  ON u.id = s.created_by
      LEFT JOIN users rv ON rv.id = s.reviewed_by
      LEFT JOIN suppliers sup ON sup.id = s.supplier_id
      LEFT JOIN inventory_items inv ON inv.id = s.inventory_item_id
      ORDER BY s.id ASC`);
  } catch (e) {
    console.error('petty-cash export: samples unavailable:', e.message);
  }
  const sampleData = sampleRows.map(s => ({
    'Date':            s.entry_date || '',
    'Item':            s.item_name || '',
    'Category':        s.category || '',
    'Unit':            s.unit || '',
    'Qty':             s.sample_qty != null ? Number(s.sample_qty) : '',
    'Cost (₹)':        Number(s.sample_cost),
    'Prospective Supplier': s.supplier_name || '',
    'Status':          s.status === 'approved' ? 'Approved' : s.status === 'rejected' ? 'Rejected' : 'Pending',
    'Linked Supplier': s.linked_supplier_name || '',
    'Linked Item':     s.linked_item_code || '',
    'Rejection Reason': s.rejection_reason || '',
    'Recorded By':     s.created_by_name || '',
    'Reviewed By':     s.reviewed_by_name || '',
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ Message: 'No entries yet' }]);
  autoWidth(ws);
  XLSX.utils.book_append_sheet(wb, ws, 'Ledger');
  const ws2 = XLSX.utils.json_to_sheet(catData.length ? catData : [{ Message: 'No expenses yet' }]);
  autoWidth(ws2);
  XLSX.utils.book_append_sheet(wb, ws2, 'Monthly by Category');
  const ws3 = XLSX.utils.json_to_sheet(sampleData.length ? sampleData : [{ Message: 'No samples yet' }]);
  autoWidth(ws3);
  XLSX.utils.book_append_sheet(wb, ws3, 'Samples');
  sendXlsx(res, wb, `petty_cash_${Date.now()}.xlsx`);
});

// ── Payroll (owner only — salaries + bank details) ───────────────────────────
// Two sheets matching the owner's Google Sheet: per-day labour and fixed salary
router.get('/payroll/:month', authenticate, authorize('owner'), async (req, res) => {
  const month = String(req.params.month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'Month (YYYY-MM) required' });
  const db = getDB();
  const run = await db.get('SELECT * FROM payroll_runs WHERE month=$1', [month]);
  if (!run) return res.status(404).json({ error: `No payroll run for ${month}` });
  const lines = await db.all(`
    SELECT pl.*, e.name, e.bank_ac_no, e.ifsc_code, e.ac_holder_name
    FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
    WHERE pl.run_id=$1
    ORDER BY CASE pl.worker_group WHEN 'labour' THEN 0 WHEN 'fixed_admin' THEN 1 ELSE 2 END, e.name`, [run.id]);

  const labour = lines.filter(l => l.worker_group === 'labour').map(l => ({
    'Name':                 l.name,
    'Pay as per 8 hrs':     Number(l.daily_rate || 0),
    'Pay per 1 hr OT':      Math.round((Number(l.daily_rate || 0) / 8) * 100) / 100,
    'Present Days':         Number(l.present_days),
    'Absent Days':          Number(l.absent_days),
    'OT Time (hrs)':        Number(l.ot_hours),
    'Late Days':            Number(l.late_days || 0),
    'Late Cut (min)':       Number(l.late_cut_minutes || 0),
    'Salary as per Present Days': Number(l.base_pay),
    'Holiday Pay':          Number(l.holiday_pay || 0),
    'OT Amount':            Number(l.ot_amount),
    'Late Deduction':       Number(l.late_deduction || 0),
    'Advance':              Number(l.advance_deduction),
    'Total Salary':         Number(l.total_payable),
    'Done / Not':           l.paid ? 'Done' : '',
    'Bank AC No':           l.bank_ac_no || '',
    'IFSC Code':            l.ifsc_code || '',
    'AC Holder Name':       l.ac_holder_name || '',
    'Remarks':              l.remarks || '',
  }));
  const fixed = lines.filter(l => l.worker_group !== 'labour').map(l => ({
    'Name':             l.name,
    'Type':             l.worker_group === 'fixed_admin' ? 'Admin (8h)'
                          : l.worker_group === 'fixed_production_nl' ? 'Production (10h, no leave)'
                          : 'Production (10h)',
    'Working Days':     Number(run.working_days),
    'Monthly Salary':   Number(l.monthly_salary || 0),
    'Pay as per Day':   Number(l.daily_rate || 0),
    'Pay per 1 Hr':     Math.round((Number(l.daily_rate || 0) / 8) * 100) / 100,
    'Absent Days':      Number(l.absent_days),
    'Leave Credit Used': Number(l.leave_credit_used),
    'OT Time (hrs)':    Number(l.ot_hours),
    'Late Days':        Number(l.late_days || 0),
    'Late Cut (min)':   Number(l.late_cut_minutes || 0),
    'Salary Pay':       Number(l.base_pay),
    'OT Amount':        Number(l.ot_amount),
    'Absent Deduction': Number(l.absent_deduction),
    'Late Deduction':   Number(l.late_deduction || 0),
    'Early Leave (min)': Number(l.early_leave_minutes || 0),
    'Early Leave Cut':  Number(l.early_leave_deduction || 0),
    'Sundays Worked':   Number(l.sunday_days || 0),
    'Sunday Pay':       Number(l.sunday_pay || 0),
    'Petrol':           Number(l.petrol),
    'Advance':          Number(l.advance_deduction),
    'Total Salary':     Number(l.total_payable),
    'Done / Not':       l.paid ? 'Done' : '',
    'Sick Credit Earned': Number(l.sick_credit_earned),
    '>7 Leaves Flag':   l.long_leave_flag ? 'FLAG' : '',
    'Bank AC No':       l.bank_ac_no || '',
    'IFSC Code':        l.ifsc_code || '',
    'AC Holder Name':   l.ac_holder_name || '',
    'Remarks':          l.remarks || '',
  }));
  const sumTotal = (arr) => Math.round(arr.reduce((a, r) => a + r['Total Salary'], 0) * 100) / 100;
  if (labour.length) labour.push({ 'Name': 'TOTAL', 'Total Salary': sumTotal(labour) });
  if (fixed.length) fixed.push({ 'Name': 'TOTAL', 'Total Salary': sumTotal(fixed) });

  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet(labour.length ? labour : [{ Message: 'No per-day labour' }]);
  autoWidth(ws1);
  XLSX.utils.book_append_sheet(wb, ws1, 'Per-Day Labour');
  const ws2 = XLSX.utils.json_to_sheet(fixed.length ? fixed : [{ Message: 'No fixed salary workers' }]);
  autoWidth(ws2);
  XLSX.utils.book_append_sheet(wb, ws2, 'Fixed Salary');
  sendXlsx(res, wb, `payroll_${month}.xlsx`);
});

module.exports = router;
