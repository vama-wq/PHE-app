const router = require('express').Router();
const { getDB, logActivity } = require('../db');
const { scaleBomQty, isSuspectLine, BOM_FAMILIES, BOM_FAMILY_LABEL, ORDER_TYPE_LABEL, bomFamily, bomOptional, noInventoryItem, NO_INVENTORY_MSG } = require('../lib/bom');
const { PLATING_INSTRUCTIONS, isValidPlating } = require('../lib/plating');
const { authenticate, authorize, withCustomerVisibility } = require('../middleware/auth');
const { uploadQuotation, uploadOrderDrawing, uploadOrderItemImage, uploadChatAttachments, uploadQC, deleteFromStorage, copyInStorage } = require('../middleware/upload');
const { createNotification } = require('./notifications');
// Inventory consumption is centralised in lib/inventoryDeduction. Deduction is no
// longer tied to drawing approval — it now fires when the item clears QC (single
// job card) or when a partially-dispatched item is fully dispatched (see qc.js /
// dispatch.js). These helpers stay imported for the inventory-edit reconcile path.
const { deductItemInventory } = require('../lib/inventoryDeduction');
const { applyBomCorrection } = require('../lib/bomCorrection');
const rework = require('../lib/rework');
const heaterFittings = require('../lib/heaterFittings');
const orderActions = require('../services/actions/orders');

// Which of these inventory ids are Fins? Fins BOM lines carry no qty — they
// deduct by tube length at QC approval (see lib/inventoryDeduction).
async function finsIdSet(db, ids) {
  if (!ids.length) return new Set();
  const rows = await db.all(
    `SELECT id FROM inventory_items WHERE id = ANY($1) AND TRIM(category) ILIKE 'finns'`, [ids]
  );
  return new Set(rows.map(r => r.id));
}

// Every production BOM must include a terminal pin — design can't submit an
// inventory selection without one. (Finished-goods orders are exempt: the
// heater is already built, nothing is consumed.) Which pin depends on the
// item's remark: any variation of "heavy terminal pin" there → the 'Heavy
// Terminal Pin' category is required; otherwise the regular 'Terminal Pin'.
const HEAVY_PIN_REMARK_RE = /heavy[\s\-_.]*terminal[\s\-_.]*pin/i;
// From 8 Oct 2026 the regular terminal pin is NOT asked for on the list any
// more — each job card's pins come from the job card and leave stock at Spot,
// as the tube does at Stage 5 (owner: "i should not be asked to add terminal
// pin anymore, just like we dont add tube"). A Heavy Terminal Pin is still
// required when the remark calls for one: the job card does not name those.
// Orders up to ORD-160-26 keep the old rule (a regular pin on every list).
const { PINS_RULE } = require('../lib/terminals');
const pinsFromCard = (orderId) => Number(orderId) > PINS_RULE.afterOrderId;
const requiredPinCategory = (remark, orderId) =>
  HEAVY_PIN_REMARK_RE.test(remark || '') ? 'Heavy Terminal Pin' : (pinsFromCard(orderId) ? null : 'Terminal Pin');
// No regular terminal pin on any list from 8 Oct 2026 (owner: "remove
// terminals from any inventory here forward, even when they are taken from
// previous orders"). They come from the job card and leave stock at Spot.
async function dropTerminalPins(db, sels, orderId) {
  if (!pinsFromCard(orderId)) return sels;
  const ids = sels.map(s => parseInt(s.id, 10)).filter(Boolean);
  if (!ids.length) return sels;
  const pins = new Set((await db.all(
    `SELECT id FROM inventory_items WHERE id = ANY($1) AND LOWER(TRIM(category)) = 'terminal pin'`, [ids])).map(r => r.id));
  return sels.filter(s => !pins.has(parseInt(s.id, 10)));
}
// The pins each item's job cards carry — shown on the item, read-only.
async function itemTerminalPins(db, itemId) {
  return db.all(
    `SELECT ii.item_code, ii.unit, SUM(t.qty)::float AS qty, COUNT(DISTINCT t.job_card_id)::int AS cards,
            BOOL_OR(t.source = 'card') AS from_card
       FROM job_card_terminals t JOIN job_cards jc ON jc.id = t.job_card_id JOIN inventory_items ii ON ii.id = t.inventory_item_id
      WHERE jc.order_item_id = $1 AND NOT COALESCE(jc.is_fg, FALSE)
      GROUP BY ii.item_code, ii.unit ORDER BY ii.item_code`, [itemId]);
}

async function hasPinCategory(db, ids, category) {
  if (!ids.length) return false;
  const row = await db.get(
    `SELECT 1 AS ok FROM inventory_items WHERE id = ANY($1) AND TRIM(category) = $2 LIMIT 1`,
    [ids, category]);
  return !!row;
}

// ── Mentions ──────────────────────────────────────────────────────────────────
router.get('/my-mentions', authenticate, async (req, res) => {
  const db = getDB();
  const orderMentions = await db.all(
    `SELECT mm.id, mm.is_read, mm.created_at,
            om.message, om.user_id as sender_id,
            u.name as sender_name, u.role as sender_role,
            o.id as order_id, o.order_code,
            'order' as source, NULL as query_id, NULL as query_no
     FROM message_mentions mm
     JOIN order_messages om ON om.id = mm.message_id
     JOIN users u ON u.id = om.user_id
     JOIN orders o ON o.id = mm.order_id
     WHERE mm.mentioned_user_id = $1
     ORDER BY mm.created_at DESC
     LIMIT 50`,
    [req.user.id]
  );
  const queryMentions = await db.all(
    `SELECT cqm.id, cqm.is_read, cqm.created_at,
            m.message, m.user_id as sender_id,
            u.name as sender_name, u.role as sender_role,
            NULL as order_id, NULL as order_code,
            'query' as source, cq.id as query_id, cq.query_no
     FROM customer_query_mentions cqm
     JOIN customer_query_messages m ON m.id = cqm.message_id
     JOIN users u ON u.id = m.user_id
     JOIN customer_queries cq ON cq.id = cqm.query_id
     WHERE cqm.mentioned_user_id = $1
     ORDER BY cqm.created_at DESC
     LIMIT 50`,
    [req.user.id]
  );
  const all = [...orderMentions, ...queryMentions]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 50);
  res.json(all);
});

router.put('/my-mentions/:id/read', authenticate, async (req, res) => {
  const { source } = req.query;
  if (source === 'query') {
    await getDB().run(
      'UPDATE customer_query_mentions SET is_read=1 WHERE id=$1 AND mentioned_user_id=$2',
      [req.params.id, req.user.id]
    );
  } else {
    await getDB().run(
      'UPDATE message_mentions SET is_read=1 WHERE id=$1 AND mentioned_user_id=$2',
      [req.params.id, req.user.id]
    );
  }
  res.json({ message: 'Marked as read' });
});

router.put('/my-mentions/read-all', authenticate, async (req, res) => {
  const db = getDB();
  await db.run('UPDATE message_mentions SET is_read=1 WHERE mentioned_user_id=$1', [req.user.id]);
  await db.run('UPDATE customer_query_mentions SET is_read=1 WHERE mentioned_user_id=$1', [req.user.id]);
  res.json({ message: 'All marked as read' });
});

// ── Next order code ───────────────────────────────────────────────────────────
router.get('/next-code', authenticate, async (req, res) => {
  const db = getDB();
  const yy = String(new Date().getFullYear()).slice(-2);
  const prefix = `ORD-`;
  const suffix = `-${yy}`;
  // Find the highest sequence number used this year
  const rows = await db.all(
    `SELECT order_code FROM orders WHERE order_code LIKE $1`,
    [`ORD-%-${yy}`]
  );
  let max = 0;
  for (const row of rows) {
    const match = row.order_code.match(/^ORD-(\d+)-\d{2}$/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > max) max = n;
    }
  }
  const next = String(max + 1).padStart(3, '0');
  res.json({ code: `${prefix}${next}${suffix}` });
});

// ── Drawings pending status (for sidebar badge + drawings page) ───────────────
router.get('/drawings/pending', authenticate, async (req, res) => {
  const db = getDB();
  const canSeeNames = withCustomerVisibility(req); // design/QC see only the customer code
  const rows = await db.all(`
    SELECT
      o.id, o.order_code, o.status, o.order_type, o.drawing_status, o.drawing_rejection_reason,
      o.created_at, o.order_date, o.replacement_query_id,
      c.customer_code, ${canSeeNames ? 'c.name AS customer_name,' : ''}
      u.name AS created_by_name,
      (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
      (SELECT COUNT(*) FROM order_drawings od WHERE od.order_id = o.id) AS drawing_count,
      (SELECT json_agg(json_build_object('id', od2.id, 'file_name', od2.file_name,
              'original_name', od2.original_name, 'notes', od2.notes, 'item_id', od2.item_id,
              'drawing_status', od2.drawing_status, 'rejection_reason', od2.rejection_reason,
              'created_at', od2.created_at, 'uploaded_by_name', u2.name))
       FROM order_drawings od2
       LEFT JOIN users u2 ON u2.id = od2.uploaded_by
       WHERE od2.order_id = o.id) AS drawings,
      (SELECT json_agg(json_build_object('id', oi3.id, 'drawing_number', oi3.drawing_number,
              'product_code', oi3.product_code, 'quantity', oi3.quantity,
              'tube_material', oi3.tube_material, 'tube_diameter', oi3.tube_diameter, 'wattage', oi3.wattage, 'voltage', oi3.voltage))
       FROM order_items oi3 WHERE oi3.order_id = o.id) AS items
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users u ON u.id = o.created_by
    WHERE o.status NOT IN ('pending_approval', 'rejected', 'dispatched', 'resolved_dispatched')
      AND NOT (
        -- Hide orders that have job cards AND every item has a non-rejected drawing
        EXISTS (SELECT 1 FROM job_cards jc WHERE jc.order_id = o.id)
        AND (SELECT COUNT(*) FROM order_items oi2 WHERE oi2.order_id = o.id) > 0
        AND NOT EXISTS (
          SELECT 1 FROM order_items oi
          WHERE oi.order_id = o.id
            AND NOT EXISTS (
              SELECT 1 FROM order_drawings od
              WHERE od.order_id = o.id AND od.item_id = oi.id
                AND (od.drawing_status IS NULL OR od.drawing_status != 'rejected')
            )
        )
      )
    ORDER BY o.created_at DESC
  `);
  res.json(rows);
});

// Previous items ordered by a given customer — used to "reuse" a past item
// (copy its details + reference drawing) when adding an item to a new order.
router.get('/customer/:customerId/previous-items', authenticate, async (req, res) => {
  const db = getDB();
  const items = await db.all(
    `SELECT oi.id, oi.order_id, o.order_code, o.order_date, o.order_type,
            oi.product_code, oi.drawing_number, oi.tube_material, oi.tube_diameter,
            oi.wattage, oi.voltage, oi.plating_instructions, oi.quantity, oi.remark, oi.fittings,
            EXISTS (SELECT 1 FROM order_drawings od WHERE od.item_id = oi.id) AS has_drawing,
            (SELECT od.agent_spec IS NOT NULL FROM order_drawings od WHERE od.item_id = oi.id AND od.file_path IS NOT NULL
              ORDER BY od.id DESC LIMIT 1) AS app_sheet,
            (SELECT COUNT(*) FROM order_item_images im WHERE im.item_id = oi.id) AS image_count
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE o.customer_id = $1
     ORDER BY o.created_at DESC, oi.id DESC`,
    [req.params.customerId]
  );
  // Attach inventory selections so the form can pre-fill them too — one query
  // for all items (one per item took ~9 s for IO's 54 items).
  const lines = items.length ? await db.all(
    `SELECT oii.order_item_id, ii.id, ii.item_code, ii.name, ii.name_gu, ii.unit, oii.qty, COALESCE(oii.rework_qty,0) AS rework_qty
       FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
      WHERE oii.order_item_id = ANY($1)`,
    [items.map(it => it.id)]) : [];
  const byItem = new Map();
  for (const { order_item_id, ...l } of lines) {
    if (!byItem.has(order_item_id)) byItem.set(order_item_id, []);
    byItem.get(order_item_id).push(l);
  }
  for (const it of items) it.inventory_items = byItem.get(it.id) || [];
  res.json(items);
});

router.get('/', authenticate, async (req, res) => {
  const db = getDB();
  const canSeeNames = withCustomerVisibility(req);
  const orders = await db.all(
    `SELECT o.*, c.customer_code,
       ${canSeeNames ? 'c.name as customer_name,' : ''}
       u.name as created_by_name,
       (SELECT jc2.job_card_no FROM job_cards jc2 WHERE jc2.order_id = o.id ORDER BY jc2.id LIMIT 1) as job_card_no,
       (SELECT jc2.id FROM job_cards jc2 WHERE jc2.order_id = o.id ORDER BY jc2.id LIMIT 1) as job_card_id,
       (SELECT COUNT(*) FROM job_cards jc3 WHERE jc3.order_id = o.id) as job_card_count,
       (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) as item_count,
       (SELECT string_agg(DISTINCT oi2.product_code, ', ') FROM order_items oi2 WHERE oi2.order_id = o.id AND oi2.product_code IS NOT NULL AND oi2.product_code != '') as product_codes
     FROM orders o
     JOIN customers c ON o.customer_id = c.id
     LEFT JOIN users u ON o.created_by = u.id
     ORDER BY o.created_at DESC`
  );
  res.json(orders);
});

// Every order item whose carried inventory is waiting on design's check, on
// orders still open — that is where the drawing-approval gate is live and
// work is stopped. Items flagged on orders already dispatched or in stock
// keep their flag on the order page but are not served here: nothing is
// blocked, and listing them buried the ones that were. Declared before /:id
// so the path segment is not read as an order id.
router.get('/bom-review/pending', authenticate, authorize('design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const rows = await db.all(`
    SELECT oi.id AS item_id, oi.drawing_number, oi.product_code, oi.quantity, oi.bom_review_reason,
           oi.created_at AS flagged_at, oi.fittings, oi.remark,
           o.id AS order_id, o.order_code, o.status AS order_status, o.order_type, c.customer_code,
           (SELECT od.drawing_status FROM order_drawings od WHERE od.item_id = oi.id ORDER BY od.created_at DESC, od.id DESC LIMIT 1) AS drawing_status
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
     WHERE oi.bom_review = 'needed'
       AND (o.status NOT IN ('dispatched','in_finished_goods','resolved_dispatched','cancelled','closed','completed')
            -- a drawing still waiting on its BOM, whatever the order's status (owner, 12 Oct 2026)
            OR EXISTS (SELECT 1 FROM order_drawings od WHERE od.item_id = oi.id AND od.drawing_status = 'pending_review'))
     ORDER BY o.created_at DESC, oi.id`);
  // The Drawings page's "BOM required" tab (owner, 12 Oct 2026): each item with
  // its list as it stands, what its fittings still need, and its open job cards,
  // so Design can fix and confirm it from one place.
  for (const r of rows) {
    r.inventory_items = await db.all(
      `SELECT ii.id, ii.item_code, ii.name, ii.unit, ii.category, oii.qty, COALESCE(oii.rework_qty,0) AS rework_qty
         FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
        WHERE oii.order_item_id = $1 ORDER BY ii.item_code`, [r.item_id]);
    const fits = heaterFittings.forItem(r.fittings, { drawingNumber: r.drawing_number, productCode: r.product_code, orderType: r.order_type });
    r.fittings = fits;
    r.fittings_missing = heaterFittings.missingParts(fits, r.inventory_items).map(m => m.text);
    r.job_cards = await db.all(
      `SELECT id, job_card_no, qty, status FROM job_cards
        WHERE order_item_id = $1 AND status NOT IN ('dispatched','resolved_dispatched','replaced','rejected')
        ORDER BY id`, [r.item_id]);
  }
  res.json(rows);
});

router.get('/:id', authenticate, async (req, res) => {
  const db = getDB();
  const canSeeNames = withCustomerVisibility(req);
  const order = await db.get(
    `SELECT o.*, c.customer_code,
       ${canSeeNames ? 'c.name as customer_name, c.contact_person, c.phone, c.email, c.address,' : ''}
       u.name as created_by_name, ua.name as approved_by_name
     FROM orders o
     JOIN customers c ON o.customer_id = c.id
     LEFT JOIN users u ON o.created_by = u.id
     LEFT JOIN users ua ON o.approved_by = ua.id
     WHERE o.id = $1`,
    [req.params.id]
  );
  if (!order) return res.status(404).json({ error: 'Order not found' });
  // Made wrongly → replacement order (owner, 9 Oct 2026): the two orders' codes.
  if (order.replacement_of_order_id) order.replacement_of_code = (await db.get('SELECT order_code FROM orders WHERE id=$1', [order.replacement_of_order_id]))?.order_code || null;
  if (order.replaced_by_order_id) order.replaced_by_code = (await db.get('SELECT order_code FROM orders WHERE id=$1', [order.replaced_by_order_id]))?.order_code || null;

  order.quotations = await db.all(
    `SELECT q.*, u.name as uploaded_by_name
     FROM quotations q LEFT JOIN users u ON q.uploaded_by = u.id
     WHERE q.order_id = $1 OR q.inquiry_id = (SELECT inquiry_id FROM orders WHERE id = $1)
     ORDER BY q.created_at DESC`,
    [order.id]
  );

  const priceReq = await db.get(
    `SELECT id FROM activity_log WHERE order_id = $1 AND activity_type = 'price_requested' ORDER BY created_at DESC LIMIT 1`,
    [order.id]
  );
  order.has_price_request = !!priceReq;
  // Terminal pins from the job card, at Spot — orders after ORD-160-26 only (owner, 8 Oct 2026).
  order.pins_from_card = pinsFromCard(order.id);

  const rawItems = await db.all('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC', [order.id]);
  order.items = await Promise.all(rawItems.map(async item => ({
    ...item,
    images: await db.all('SELECT * FROM order_item_images WHERE item_id = $1 ORDER BY created_at ASC', [item.id]),
    inventory_items: await db.all(
      `SELECT ii.id, ii.item_code, ii.name, ii.name_gu, ii.unit, TRIM(ii.category) AS category, oii.qty, COALESCE(oii.rework_qty,0) AS rework_qty
       FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
       WHERE oii.order_item_id = $1 ORDER BY ii.item_code`, [item.id]),
    terminal_pins: await itemTerminalPins(db, item.id),
  })));

  order.order_drawings = await db.all(
    `SELECT od.*, u.name as uploaded_by_name, oi.drawing_number as item_drawing_number
     FROM order_drawings od
     LEFT JOIN users u ON od.uploaded_by = u.id
     LEFT JOIN order_items oi ON oi.id = od.item_id
     WHERE od.order_id = $1 ORDER BY od.item_id NULLS LAST, od.created_at ASC`,
    [order.id]
  );
  // Compute per-item drawing status for easy UI consumption
  // item_drawing_status: map of item_id → 'approved'|'pending_review'|'rejected'|null
  const itemDrawingMap = {};
  for (const d of order.order_drawings) {
    if (!d.item_id) continue;
    const existing = itemDrawingMap[d.item_id];
    // If any drawing for this item is approved, the item is approved
    // Otherwise worst status wins: rejected > pending_review > null
    if (!existing || d.drawing_status === 'approved' ||
        (d.drawing_status === 'pending_review' && existing !== 'approved') ||
        (d.drawing_status === 'rejected' && !['approved','pending_review'].includes(existing))) {
      itemDrawingMap[d.item_id] = d.drawing_status || null;
    }
  }
  order.item_drawing_status = itemDrawingMap;

  order.job_cards = await db.all(
    `SELECT jc.*, u.name as uploaded_by_name
     FROM job_cards jc LEFT JOIN users u ON jc.uploaded_by = u.id
     WHERE jc.order_id = $1 ORDER BY jc.dispatch_date ASC`,
    [order.id]
  );

  order.activity = await db.all(
    `SELECT a.*, u.name as user_name, u.role as user_role
     FROM activity_log a LEFT JOIN users u ON a.created_by = u.id
     WHERE a.order_id = $1 ORDER BY a.created_at ASC`,
    [order.id]
  );

  res.json(order);
});

router.post('/', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { order_code, customer_id, inquiry_id, order_date, dispatch_date, notes, order_type } = req.body;
  if (!order_code || !order_date) return res.status(400).json({ error: 'Order code and date are required' });

  const db = getDB();
  // A replacement order (owner, 8 Oct 2026): it names the open query it replaces.
  const rplQueryId = parseInt(req.body.replacement_query_id, 10) || null;
  let rplQuery = null;
  if (rplQueryId) {
    rplQuery = await db.get('SELECT * FROM customer_queries WHERE id=$1', [rplQueryId]);
    if (!rplQuery) return res.status(404).json({ error: 'The query this order replaces was not found' });
    if (rplQuery.status === 'resolved') return res.status(400).json({ error: `Query ${rplQuery.query_no} is already resolved — no replacement order needed` });
    if (!rplQuery.job_card_id) return res.status(400).json({ error: `Query ${rplQuery.query_no} has no job card to replace` });
  }

  // Made wrongly in production (owner, 9 Oct 2026): the order this one replaces —
  // its cards were closed as Replaced at Inventory QC. A normal order otherwise:
  // its invoice IS compulsory ("it happened in production, not at the client").
  const rplOfId = parseInt(req.body.replacement_of_order_id, 10) || null;
  let rplOf = null;
  if (rplOfId) {
    rplOf = await db.get('SELECT id, order_code, status, replaced_by_order_id FROM orders WHERE id=$1', [rplOfId]);
    if (!rplOf) return res.status(404).json({ error: 'The order this replaces was not found' });
    if (rplOf.replaced_by_order_id) return res.status(400).json({ error: `${rplOf.order_code} already has its replacement order` });
    const replaced = await db.get(`SELECT 1 AS x FROM job_cards WHERE order_id=$1 AND status='replaced' LIMIT 1`, [rplOfId]);
    if (!replaced) return res.status(400).json({ error: `${rplOf.order_code} has no job card closed as Replaced yet — Inventory QC must pass it first` });
  }

  // A pure PHE inventory order has no external customer: its client is ALWAYS
  // the internal "IO" customer, whatever is sent, and client IO is for
  // Inventory Orders only (owner, 10 Oct 2026). All other order types (incl.
  // the io_export_he / io_local_he combos) need their real customer.
  const io = await db.get(`SELECT id FROM customers WHERE UPPER(customer_code) = 'IO' ORDER BY id LIMIT 1`);
  let custId = customer_id || null;
  if (order_type === 'inventory_order') {
    if (!io) return res.status(400).json({ error: 'Inventory-order customer (code "IO") is missing — add it once under Customers.' });
    custId = io.id;
  } else if (!custId) {
    return res.status(400).json({ error: 'Customer is required' });
  } else if (io && Number(custId) === Number(io.id)) {
    return res.status(400).json({ error: 'Client IO is only for Inventory Orders — choose the real client, or make it an Inventory Order.', code: 'IO_CLIENT_ONLY_FOR_IO' });
  }

  try {
    const r = await db.insert(
      `INSERT INTO orders (order_code, customer_id, inquiry_id, order_date, dispatch_date, notes, order_type, created_by, material_deduction, replacement_query_id, replacement_of_order_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10)`,
      [order_code.toUpperCase(), custId, inquiry_id||null, order_date, dispatch_date||null, notes||null, order_type||'local_he', req.user.id, rplQueryId, rplOfId]
    // valid: local_he, export_he, inventory_order, io_export_he, io_local_he
    // material_deduction=TRUE: new orders deduct tube & spring-gauge from the checklist
    );

    await logActivity(r.lastInsertRowid, null, 'order_created', `Order ${order_code} submitted for approval`, req.user.id);

    if (rplQuery) {
      // The query closes as "Replacement issued — ORD-xxx"; the returned card
      // reads Query Resolved and its order goes back to resolved, as before.
      const summary = String(req.body.replacement_summary || '').trim() || `Replacement order ${order_code.toUpperCase()}`;
      await db.run(
        `UPDATE customer_queries SET status='resolved', return_status='replacement_issued', resolution_summary=$1,
                resolved_by=$2, resolved_at=NOW(), updated_at=NOW(), replacement_order_id=$3 WHERE id=$4`,
        [`${summary} — replacement order ${order_code.toUpperCase()}`, req.user.id, r.lastInsertRowid, rplQuery.id]);
      const orig = await db.get('SELECT id, order_id, job_card_no FROM job_cards WHERE id=$1', [rplQuery.job_card_id]);
      if (orig) await db.run("UPDATE job_cards SET status='resolved_dispatched' WHERE id=$1", [orig.id]);
      await db.run("UPDATE orders SET status='resolved_dispatched' WHERE id=$1 AND status IN ('customer_query','product_return')", [rplQuery.order_id]);
      await logActivity(rplQuery.order_id, rplQuery.job_card_id, 'replacement_issued',
        `Replacement issued for query ${rplQuery.query_no} — new order ${order_code.toUpperCase()}`, req.user.id);
      await logActivity(r.lastInsertRowid, null, 'replacement_issued',
        `Replacement for query ${rplQuery.query_no}${orig ? ` (${orig.job_card_no})` : ''} — its job cards end in -RPL and need no invoice to dispatch`, req.user.id);
    }

    if (rplOf) {
      await db.run('UPDATE orders SET replaced_by_order_id=$1 WHERE id=$2 AND replaced_by_order_id IS NULL', [r.lastInsertRowid, rplOf.id]);
      await logActivity(rplOf.id, null, 'replacement_issued',
        `Replacement order ${order_code.toUpperCase()} made for ${rplOf.order_code} (made wrongly in production)`, req.user.id);
      await logActivity(r.lastInsertRowid, null, 'replacement_issued',
        `Replaces ${rplOf.order_code}, made wrongly in production — its job cards end in -RPL; the invoice is needed to dispatch as for any order`, req.user.id);
    }

    if (inquiry_id) {
      await db.run("UPDATE inquiries SET status='order_received' WHERE id=$1", [inquiry_id]);
    }

    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    if (e.message.includes('unique') || e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Order code already exists' });
    throw e;
  }
});

router.post('/:id/quotation', authenticate, authorize('admin', 'owner'), ...uploadQuotation, async (req, res) => {
  const { notes, sent_date } = req.body;
  const db = getDB();

  if (!req.file) {
    const priceReq = await db.get(
      `SELECT id FROM activity_log WHERE order_id = $1 AND activity_type = 'price_requested' LIMIT 1`,
      [req.params.id]
    );
    if (!priceReq) return res.status(400).json({ error: 'File required' });
    if (!notes || !notes.trim()) return res.status(400).json({ error: 'Price note is required when no file is attached' });
  }

  const r = await db.insert(
    `INSERT INTO quotations (order_id, file_path, file_name, sent_date, notes, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [req.params.id, req.file?.storagePath || null, req.file?.filename || null, sent_date||null, notes||null, req.user.id]
  );
  await logActivity(req.params.id, null, 'quotation_uploaded', 'Quotation uploaded', req.user.id);
  res.status(201).json({ id: r.lastInsertRowid, file_name: req.file?.filename || null });
});

router.put('/:id/quotation/:qid', authenticate, authorize('owner'), async (req, res) => {
  const { notes } = req.body;
  const db = getDB();
  const q = await db.get('SELECT * FROM quotations WHERE id=$1 AND order_id=$2', [req.params.qid, req.params.id]);
  if (!q) return res.status(404).json({ error: 'Quotation not found' });
  await db.run('UPDATE quotations SET notes=$1 WHERE id=$2', [notes || null, req.params.qid]);
  res.json({ message: 'Updated' });
});

router.get('/:id/items', authenticate, async (req, res) => {
  const items = await getDB().all('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC', [req.params.id]);
  // Attach inventory selections to each item
  for (const item of items) {
    item.inventory_items = await getDB().all(
      `SELECT ii.id, ii.item_code, ii.name, ii.unit, ii.category, oii.qty, COALESCE(oii.rework_qty,0) AS rework_qty
       FROM order_item_inventory oii
       JOIN inventory_items ii ON ii.id = oii.inventory_item_id
       WHERE oii.order_item_id = $1`,
      [item.id]
    );
  }
  res.json(items);
});

// Where a reused item's inventory list comes from: the picked item when its
// order is of the same kind and it has a list, else the latest item of that
// kind with the same drawing number (any customer) that has one. Null when
// there is none.
async function reuseListSource(db, pickedItemId, family, newItemId) {
  const hasList = 'EXISTS (SELECT 1 FROM order_item_inventory x WHERE x.order_item_id = oi.id)';
  const picked = await db.get(
    `SELECT oi.id, oi.quantity, oi.drawing_number, o.order_code, o.order_type, ${hasList} AS has_list
       FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.id=$1`, [pickedItemId]);
  if (!picked) return null;
  if (bomFamily(picked.order_type) === family && picked.has_list) return picked;
  const dn = String(picked.drawing_number || '').trim().toLowerCase();
  if (!dn) return null;
  return (await db.get(
    `SELECT oi.id, oi.quantity, o.order_code, o.order_type
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE LOWER(TRIM(oi.drawing_number)) = $1 AND oi.id <> $2
        AND COALESCE(o.order_type, 'local_he') = ANY($3) AND ${hasList}
      ORDER BY o.created_at DESC, oi.id DESC LIMIT 1`, [dn, newItemId, BOM_FAMILIES[family]])) || null;
}

router.post('/:id/items', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { product_code, drawing_number, tube_material, tube_diameter, wattage, voltage, plating_instructions, quantity, remark, inventory_item_ids, copy_from_item_id } = req.body;
  if (!isValidPlating(plating_instructions)) {
    return res.status(400).json({
      error: `Plating must be chosen from the list: ${PLATING_INSTRUCTIONS.join(', ')}.`,
      code: 'PLATING_INVALID',
    });
  }

  if (!quantity) return res.status(400).json({ error: 'Quantity is required' });

  const db = getDB();

  // Reusing a previous item pins its identity. The product code and the drawing
  // number ARE the item — change either and you have a different heater wearing
  // the old one's drawing and its carried BOM. The rating is part of that
  // identity too: the drawing was made for one wattage at one voltage, and the
  // carried BOM and every job card figure hang off them. The form disables all
  // four; this is the rule itself, so no caller can get round it. Plating,
  // remark and quantity stay open, and the tube is handled just below.
  let pCode = product_code, dNo = drawing_number, tMat = tube_material, tDia = tube_diameter;
  let watts = wattage, volts = voltage;
  if (copy_from_item_id) {
    const srcId = await db.get(
      'SELECT product_code, drawing_number, tube_material, tube_diameter, wattage, voltage FROM order_items WHERE id=$1',
      [copy_from_item_id]);
    if (!srcId) return res.status(404).json({ error: 'The item you are reusing no longer exists.' });
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    // Numbers compare as numbers, so "2000" and 2000 and 2000.0 are one value.
    const sameNum = (a, b) => (a == null || a === '') === (b == null || b === '') && Number(a) === Number(b);
    if (!same(product_code, srcId.product_code) || !same(drawing_number, srcId.drawing_number)) {
      return res.status(400).json({
        error: `A reused item keeps the product code and drawing number it came from — ${srcId.product_code || '(none)'} / ${srcId.drawing_number || '(none)'}. To use a different code or drawing, add the item without reusing a previous one.`,
        code: 'REUSE_IDENTITY_LOCKED',
      });
    }
    if (!sameNum(wattage, srcId.wattage) || !sameNum(voltage, srcId.voltage)) {
      return res.status(400).json({
        error: `A reused item keeps the rating it came from — ${srcId.wattage ?? '?'} W at ${srcId.voltage ?? '?'} V. For a different rating, add the item without reusing a previous one.`,
        code: 'REUSE_RATING_LOCKED',
      });
    }
    pCode = srcId.product_code; dNo = srcId.drawing_number;
    watts = srcId.wattage; volts = srcId.voltage;

    // The tube locks too, but only when the source holds a REAL tube from the
    // dropdown. Older items store free text ("Incoloy", "Copper") which is not
    // a selectable option and not a tube anyone can order against — those stay
    // open so a proper tube can be picked. The diameter follows the tube.
    const pickedTube = srcId.tube_material
      ? await db.get(
          "SELECT item_code FROM inventory_items WHERE item_code=$1 AND LOWER(TRIM(category))='tube'",
          [srcId.tube_material])
      : null;
    if (pickedTube) {
      if (!same(tube_material, srcId.tube_material)) {
        return res.status(400).json({
          error: `A reused item keeps the tube it came from — ${srcId.tube_material}. To use a different tube, add the item without reusing a previous one.`,
          code: 'REUSE_TUBE_LOCKED',
        });
      }
      tMat = srcId.tube_material;
      if (srcId.tube_diameter) tDia = srcId.tube_diameter;
    }
  }

  // Heater fittings (owner, 12 Oct 2026): asked only for a 2in1 / 3in1 / Xin1
  // heater, never on a finished-goods order.
  const ordType = (await db.get('SELECT order_type FROM orders WHERE id=$1', [req.params.id]))?.order_type;
  const fits = heaterFittings.forItem(req.body.fittings, { drawingNumber: dNo, productCode: pCode, orderType: ordType });
  // An Xin1 item must have its fittings chosen (owner, 16 Oct 2026) — including a
  // reused item whose fittings were never selected (it arrives here unset).
  const fitChoiceErr = heaterFittings.choiceError(req.body.fittings, { drawingNumber: dNo, productCode: pCode, orderType: ordType });
  if (fitChoiceErr) return res.status(400).json({ error: fitChoiceErr, code: 'FITTINGS_REQUIRED' });
  const r = await db.insert(
    `INSERT INTO order_items (order_id, product_code, drawing_number, tube_material, tube_diameter, wattage, voltage, plating_instructions, quantity, remark, fittings)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [req.params.id, pCode||null, dNo||null, tMat||null, tDia||null,
     watts||null, volts||null, plating_instructions||null, quantity, remark||null, fits.length ? JSON.stringify(fits) : null]
  );
  const itemId = r.lastInsertRowid;
  // Inventory is no longer chosen here — design selects it when uploading the
  // item's drawing, and it deducts on drawing approval.

  // Reusing a previous item: copy its reference drawing + images + inventory
  // selection into this new item (files duplicated in storage so they're
  // independent). The copied drawing comes in as 'pending_review' so the owner
  // re-approves it; the job card is NOT copied — it's created fresh later.
  let drawingCopied = false;
  let redrawn = false;   // an app sheet: drawn again for this order, not copied
  if (copy_from_item_id) {
    // Reuse (part 1): carry over the source item's inventory selection, RE-SIZED
    // to this item's quantity. A stored qty is the total for the source item's
    // whole quantity, so copying it verbatim onto an item of a different size
    // silently changes the per-piece rate — which is how a BOM for 22 pieces
    // ended up on a 12-piece item. The source quantity is not in the request
    // (the client blanks it deliberately), so it is read here.
    //
    // The list only ever comes from an order of the same kind (owner, 3 Oct
    // 2026): FG from FG, Inventory Order from Inventory Order, and Local HE /
    // Export HE / IO + HE among themselves. The picked item's list is used when
    // its order is of this kind; otherwise the latest item of this kind with the
    // same drawing number (any customer) that has a list; otherwise none, and
    // design adds it.
    // A 6 mm heater takes no inventory (owner, 25 Dec 2026; lib/bom.js): no list
    // is carried over and there is no BOM for design to review.
    if (noInventoryItem({ tube_diameter: tDia })) {
      await db.run('UPDATE order_items SET copied_from_item_id=$1 WHERE id=$2', [copy_from_item_id, itemId]);
    } else {
    const target = await db.get('SELECT order_type FROM orders WHERE id=$1', [req.params.id]);
    const family = bomFamily(target?.order_type);
    // An Inventory Order may reuse another company's earlier item (owner, 17 Dec
    // 2026), and that item's own raw material list comes with it, re-sized
    // ("actually copy the raw material as well") — the one exception to the
    // same-group rule. With no list on it, the usual same-group search runs.
    const otherCo = target?.order_type === 'inventory_order' ? await db.get(
      `SELECT so.order_code, (SELECT customer_code FROM customers WHERE id = so.customer_id) AS customer_code
         FROM order_items si JOIN orders so ON so.id = si.order_id, orders o
        WHERE si.id = $1 AND o.id = $2 AND so.customer_id IS DISTINCT FROM o.customer_id`,
      [copy_from_item_id, req.params.id]) : null;
    const pickedList = otherCo ? await db.get(
      `SELECT oi.id, oi.quantity, o.order_code, o.order_type FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.id = $1 AND EXISTS (SELECT 1 FROM order_item_inventory x WHERE x.order_item_id = oi.id)`,
      [copy_from_item_id]) : null;
    const listSrc = pickedList || await reuseListSource(db, copy_from_item_id, family, itemId);
    const fromQty = Number(listSrc?.quantity) || 0;
    const toQty = Number(quantity) || 0;
    const srcInv = listSrc ? await db.all(
      `SELECT oii.inventory_item_id, oii.qty, ii.unit, ii.item_code
         FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
        WHERE oii.order_item_id=$1 AND ($2::boolean = FALSE OR LOWER(TRIM(ii.category)) <> 'terminal pin')`, [listSrc.id, pinsFromCard(req.params.id)]) : [];   // pins come from the job card on new orders
    const scaleNotes = [];
    for (const s of srcInv) {
      const r = scaleBomQty(s.qty, fromQty, toQty, s.unit);
      if (r.reason) scaleNotes.push(`${s.item_code}: ${r.reason}`);
      await db.run('INSERT INTO order_item_inventory (order_item_id, inventory_item_id, qty) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [itemId, s.inventory_item_id, r.qty]);
    }

    // Design must look at every carried BOM before the drawing can be approved —
    // the reuse path is the one way into production that never passes through
    // the screen where a BOM is chosen and validated.
    const srcType = listSrc?.order_type || 'local_he';
    const from = listSrc ? `${listSrc.order_code} (${ORDER_TYPE_LABEL[srcType] || srcType})` : '';
    const fromCo = otherCo && pickedList ? `${otherCo.customer_code || 'another company'}'s ` : '';
    const why = otherCo && srcInv.length === 0
      ? `Reused from ${otherCo.customer_code || 'another company'}'s ${otherCo.order_code}, which has no inventory list — add its BOM.`
      : srcInv.length === 0
      ? `No earlier ${BOM_FAMILY_LABEL[family]} order with this drawing has an inventory list, so none was copied — add its BOM.`
      : scaleNotes.length
        ? `Carried from a ${fromQty}-piece item on ${fromCo}${from} and re-sized to ${toQty}. These lines do not come to a whole number of pieces, so the original BOM is wrong: ${scaleNotes.join('; ')}`
        : `Carried from a ${fromQty}-piece item on ${fromCo}${from} and re-sized to ${toQty}. Check the quantities and add anything missing.`;
    await db.run(
      'UPDATE order_items SET copied_from_item_id=$1, bom_review=$2, bom_review_reason=$3 WHERE id=$4',
      [copy_from_item_id, 'needed', why, itemId]);
    // Tell design there is a BOM waiting. This used to fire only when the source
    // item had NO inventory — i.e. only when there was nothing to check — which
    // is exactly backwards: a carried BOM is the case that needs looking at.
    try {
      const ord = await db.get('SELECT order_code FROM orders WHERE id=$1', [req.params.id]);
      const designers = await db.all(`SELECT id FROM users WHERE role='design'`);
      const label = drawing_number || product_code || `item #${itemId}`;
      for (const u of designers) {
        await createNotification(db, {
          userId: u.id,
          type: 'inventory_needed',
          title: srcInv.length === 0 ? 'Add inventory for reused item' : 'Check the inventory on a reused item',
          body: `${ord?.order_code || 'An order'} — ${label}. ${why} The drawing cannot be approved until you confirm it.`,
          link: `/orders/${req.params.id}`,
          sourceUserId: req.user.id,
        });
      }
    } catch (e) { console.error('[orders] reuse inventory notify failed:', e.message); }
    }
    const ext = (name, fallback) => (name && name.includes('.') ? name.split('.').pop() : fallback);
    const src = await db.get(
      `SELECT * FROM order_drawings WHERE item_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [copy_from_item_id]
    );
    // A sheet the app drew is not copied: the app draws it again for this order
    // on Drawings to make, with this order's code, client, quantity and parts,
    // from the earlier sheet's answers (owner, 31 Dec 2026: "when we reusing the
    // app made drawing make sure the new orders details are there too"). Only
    // when the app can draw this item; otherwise the copy goes in as before.
    let redraw = false;
    if (src?.file_path && src.agent_spec) {
      try {
        const agent = require('../lib/drawings/agent');
        const st = await agent.loadItem(db, itemId);
        redraw = !!st && agent.verdict(st).due;
        redrawn = redraw;
      } catch (e) { console.error('[orders] reuse redraw check failed, copying the drawing:', e.message); }
    }
    if (src && src.file_path && !redraw) {
      // Always create the drawing record so it comes in for approval. Try to
      // duplicate the file in storage; if that fails, fall back to referencing
      // the source file so the copy never silently drops the drawing.
      let newPath = src.file_path, newName = src.file_name;
      try {
        const copyName = `${Date.now()}_copy_item${itemId}.${ext(src.file_name, 'pdf')}`;
        newPath = await copyInStorage(src.file_path, 'order-drawings', copyName);
        newName = copyName;
      } catch (e) { console.error('[orders] drawing file copy failed, referencing source file:', e.message); }
      // A sheet the app drew (Drawings to make) carries its own order in its
      // title block — order code, client, quantity, parts for that quantity and
      // FOR PRODUCTION. The copy says so on its row, so she checks it against
      // this order before approving it (review, 14 Nov 2026).
      let copyNotes = src.notes || null;
      if (src.agent_spec) {
        const from = await db.get(`SELECT o.order_code, c.customer_code, oi.quantity FROM order_items oi JOIN orders o ON o.id = oi.order_id
          LEFT JOIN customers c ON c.id = o.customer_id WHERE oi.id=$1`, [src.item_id]);
        copyNotes = `App sheet from ${from?.order_code || 'another order'}: its title block and parts table are that order's `
          + `(${[from?.customer_code, from?.quantity != null ? `${Number(from.quantity)} Nos` : null].filter(Boolean).join(', ') || 'its client and quantity'}, FOR PRODUCTION there), `
          + `not this order's — check it against this order before approving.`;
      }
      try {
        await db.run(
          `INSERT INTO order_drawings (order_id, item_id, file_path, file_name, original_name, notes, uploaded_by, drawing_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'pending_review')`,
          [req.params.id, itemId, newPath, newName, src.original_name, copyNotes, req.user.id]
        );
        drawingCopied = true;
      } catch (e) { console.error('[orders] drawing record insert failed:', e.message); }
    }
    const srcImages = await db.all(`SELECT * FROM order_item_images WHERE item_id=$1`, [copy_from_item_id]);
    for (const img of srcImages) {
      if (!img.file_path) continue;
      try {
        const newName = `${Date.now()}_copy_item${itemId}_${img.id}.${ext(img.file_name, 'jpg')}`;
        const newPath = await copyInStorage(img.file_path, 'item-images', newName);
        await db.run(
          `INSERT INTO order_item_images (item_id, file_path, file_name, original_name, uploaded_by)
           VALUES ($1,$2,$3,$4,$5)`,
          [itemId, newPath, newName, img.original_name, req.user.id]
        );
      } catch (e) { console.error('[orders] item image copy failed:', e.message); }
    }
  }

  res.status(201).json({ id: itemId, drawingCopied, drawingRedrawn: !!redrawn });
});

router.put('/:id/items/:itemId', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { product_code, drawing_number, tube_material, tube_diameter, wattage, voltage, plating_instructions, quantity, remark } = req.body;
  if (!isValidPlating(plating_instructions)) {
    return res.status(400).json({
      error: `Plating must be chosen from the list: ${PLATING_INSTRUCTIONS.join(', ')}.`,
      code: 'PLATING_INVALID',
    });
  }
  const db = getDB();
  const before = await db.get(
    `SELECT quantity, product_code, drawing_number, tube_material, tube_diameter, wattage, voltage, copied_from_item_id, fittings
       FROM order_items WHERE id=$1 AND order_id=$2`,
    [req.params.itemId, req.params.id]);

  // Same lock as creation, held afterwards: an item that came from a previous
  // order keeps its product code, drawing number and rating, and keeps its
  // tube when that tube is a real one off the dropdown. Otherwise the identity
  // could be pinned at creation and quietly edited a minute later.
  if (before && before.copied_from_item_id) {
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    const sameNum = (a, b) => (a == null || a === '') === (b == null || b === '') && Number(a) === Number(b);
    if (!same(product_code, before.product_code) || !same(drawing_number, before.drawing_number)) {
      return res.status(400).json({
        error: `This item was reused from a previous order, so its product code and drawing number are fixed — ${before.product_code || '(none)'} / ${before.drawing_number || '(none)'}.`,
        code: 'REUSE_IDENTITY_LOCKED',
      });
    }
    if (!sameNum(wattage, before.wattage) || !sameNum(voltage, before.voltage)) {
      return res.status(400).json({
        error: `This item was reused from a previous order, so its rating is fixed — ${before.wattage ?? '?'} W at ${before.voltage ?? '?'} V.`,
        code: 'REUSE_RATING_LOCKED',
      });
    }
    if (before.tube_material && !same(tube_material, before.tube_material)) {
      const pickedTube = await db.get(
        "SELECT item_code FROM inventory_items WHERE item_code=$1 AND LOWER(TRIM(category))='tube'",
        [before.tube_material]);
      if (pickedTube) {
        return res.status(400).json({
          error: `This item was reused from a previous order, so its tube is fixed — ${before.tube_material}.`,
          code: 'REUSE_TUBE_LOCKED',
        });
      }
    }
  }
  const ordType = (await db.get('SELECT order_type FROM orders WHERE id=$1', [req.params.id]))?.order_type;
  // An older screen that sends no fittings leaves them as they were.
  const fitsSource = req.body.fittings === undefined ? before?.fittings : req.body.fittings;
  const fits = heaterFittings.forItem(fitsSource, { drawingNumber: drawing_number, productCode: product_code, orderType: ordType });
  const fitChoiceErr = heaterFittings.choiceError(fitsSource, { drawingNumber: drawing_number, productCode: product_code, orderType: ordType });
  if (fitChoiceErr) return res.status(400).json({ error: fitChoiceErr, code: 'FITTINGS_REQUIRED' });
  // Changed to 6 mm (owner, 25 Dec 2026: 6 mm heaters take no inventory): a list
  // with nothing taken yet is removed below; once stock has left for this item
  // the change is refused rather than leave stock taken for a no-inventory heater.
  const toSixMm = noInventoryItem({ tube_diameter }) && !noInventoryItem(before);
  if (toSixMm) {
    const listTaken = await db.get(
      `SELECT COUNT(*)::int AS n FROM order_item_inventory
        WHERE order_item_id=$1 AND (COALESCE(qty_deducted,0) > 0 OR COALESCE(rework_deducted,0) > 0)`, [req.params.itemId]);
    const cardTaken = await db.get(
      `SELECT COUNT(*)::int AS n FROM job_cards WHERE order_item_id=$1
          AND (tube_deducted OR coil_deducted OR fill_deducted OR pins_taken_at IS NOT NULL OR last_stage_taken_at IS NOT NULL)`, [req.params.itemId]);
    if (listTaken.n || cardTaken.n) {
      return res.status(400).json({
        error: 'Stock has already been taken for this item, so it cannot be changed to 6 mm (6 mm heaters take no inventory).',
        code: 'NO_INVENTORY_TAKEN' });
    }
  }
  await db.run(
    `UPDATE order_items SET product_code=$1, drawing_number=$2, tube_material=$3, tube_diameter=$4, wattage=$5,
       voltage=$6, plating_instructions=$7, quantity=$8, remark=$9, fittings=$12
     WHERE id=$10 AND order_id=$11`,
    [product_code||null, drawing_number||null, tube_material||null, tube_diameter||null, wattage||null,
     voltage||null, plating_instructions||null, quantity, remark||null, req.params.itemId, req.params.id,
     fits.length ? JSON.stringify(fits) : null]
  );
  if (toSixMm) {
    const gone = await db.all(
      `DELETE FROM order_item_inventory oii USING inventory_items ii
        WHERE oii.order_item_id=$1 AND ii.id = oii.inventory_item_id RETURNING ii.item_code, oii.qty`, [req.params.itemId]);
    await db.run('UPDATE order_items SET bom_review=NULL, bom_review_reason=NULL WHERE id=$1', [req.params.itemId]);
    if (gone.length) {
      await logActivity(req.params.id, null, 'inventory_edited',
        `${drawing_number || product_code || `Item #${req.params.itemId}`} changed to 6 mm — 6 mm heaters take no inventory, so its list was removed (nothing had been taken): ${gone.map(g => `${g.item_code} × ${g.qty}`).join(', ')}`, req.user.id);
    }
  }
  // Fittings added after Design made the list: Design must add their parts,
  // and the drawing cannot be approved until they confirm the list.
  const fitsBefore = heaterFittings.normalize(before?.fittings);
  const added = fits.filter(k => !fitsBefore.includes(k));
  if (added.length) {
    const err = await heaterFittings.listError(db, req.params.itemId,
      (await db.all('SELECT inventory_item_id FROM order_item_inventory WHERE order_item_id=$1', [req.params.itemId])).map(r => r.inventory_item_id));
    const hasList = await db.get('SELECT 1 AS x FROM order_item_inventory WHERE order_item_id=$1 LIMIT 1', [req.params.itemId]);
    if (hasList && err) {
      await db.run('UPDATE order_items SET bom_review=$1, bom_review_reason=$2, bom_review_by=NULL, bom_review_at=NULL WHERE id=$3',
        ['needed', `Fittings added: ${added.map(k => heaterFittings.LABEL[k]).join(', ')}. ${err}`, req.params.itemId]);
    }
    await logActivity(req.params.id, null, 'fittings_changed',
      `Fittings on ${drawing_number || product_code || `item #${req.params.itemId}`}: ${heaterFittings.labels(fits).join(', ') || 'none'}`, req.user.id);
  }

  // Editing the item's SPECS must not touch its inventory — design chose that.
  // But quantity is not a spec: every BOM line is a total for the item's whole
  // quantity, so changing 50 to 20 and leaving the BOM alone leaves a BOM for
  // 50. Lines that have already moved stock are left exactly as they are —
  // re-sizing those needs the restore/replay the inventory route does, not a
  // multiply — and design is asked to look at the item either way.
  const fromQty = Number(before?.quantity) || 0;
  const toQty = Number(quantity) || 0;
  if (fromQty > 0 && toQty > 0 && fromQty !== toQty) {
    const lines = await db.all(
      `SELECT oii.id, oii.qty, oii.qty_deducted, ii.unit, ii.item_code
         FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
        WHERE oii.order_item_id=$1`, [req.params.itemId]);
    if (lines.length) {
      const notes = [], held = [];
      for (const l of lines) {
        if (Number(l.qty_deducted) > 0) { held.push(l.item_code); continue; }
        const r = scaleBomQty(l.qty, fromQty, toQty, l.unit);
        if (r.reason) notes.push(`${l.item_code}: ${r.reason}`);
        if (Number(r.qty) !== Number(l.qty)) {
          await db.run('UPDATE order_item_inventory SET qty=$1 WHERE id=$2', [r.qty, l.id]);
        }
      }
      const why = [
        `Quantity changed from ${fromQty} to ${toQty}; the BOM was re-sized to match.`,
        held.length ? `Left untouched because stock has already moved against them: ${held.join(', ')}.` : '',
        notes.length ? `These do not come to a whole number of pieces, so the original BOM is wrong: ${notes.join('; ')}` : '',
      ].filter(Boolean).join(' ');
      await db.run('UPDATE order_items SET bom_review=$1, bom_review_reason=$2, bom_review_by=NULL, bom_review_at=NULL WHERE id=$3',
        ['needed', why, req.params.itemId]);
      await logActivity(req.params.id, null, 'bom_rescaled',
        `BOM re-sized on ${drawing_number || product_code || `item #${req.params.itemId}`}: quantity ${fromQty} → ${toQty}${held.length ? ` (${held.length} line(s) left, already deducted)` : ''}`, req.user.id);
    }
  }
  res.json({ message: 'Updated' });
});

router.delete('/:id/items/:itemId', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const db = getDB();
  // Stock is never moved by a delete (owner's inventory rules, 2 Oct 2026):
  // parts are only taken when production really uses them (stage 15, stage 21,
  // QC), so what was taken stays taken. A genuine mistake is corrected through
  // the inventory box, which follows the rules.
  const it = await db.get('SELECT id FROM order_items WHERE id=$1 AND order_id=$2', [req.params.itemId, req.params.id]);
  if (!it) return res.status(404).json({ error: 'Item not found' });
  await db.run('DELETE FROM order_items WHERE id=$1 AND order_id=$2', [req.params.itemId, req.params.id]);
  res.json({ message: 'Deleted' });
});

// Edit an item's inventory selection (design or owner). If the item's drawing is
// already approved (stock deducted), the old selection is reversed and the new
// one re-deducted so stock stays accurate.
// A BOM line may draw part of its total from the part's rework bin. That
// portion is reserved the moment the BOM is saved: it cannot exceed the line,
// and cannot exceed what the bin has left after other open items' claims
// (this item's own old lines are about to be replaced, so they do not count).
async function checkReworkPortions(db, sels, excludeItemId) {
  for (const sel of sels) {
    const rw = Number(sel.rework_qty || 0);
    if (!(rw > 0)) continue;
    const id = parseInt(sel.id, 10), qty = Number(sel.qty || 0);
    const inv = await db.get('SELECT item_code, unit FROM inventory_items WHERE id=$1', [id]);
    if (!rework.isPieceUnit(inv?.unit)) return `${inv?.item_code || id}: rework applies to counted parts only.`;
    if (!Number.isInteger(rw)) return `${inv?.item_code || id}: rework portion must be a whole number of pieces.`;
    if (rw > qty + 1e-9) return `${inv?.item_code || id}: rework portion ${rw} is more than the line's ${qty}.`;
    const free = await rework.freeQty(db, id, excludeItemId);
    if (rw > free + 1e-9) return `${inv?.item_code || id}: only ${free} free in the rework bin, ${rw} asked.`;
  }
  return null;
}

// Finished-goods line: the tube length its fins will go by — the job card that
// put those heaters into the store (owner, 8 Oct 2026). null when none is on
// record, and the list then asks for kg.
router.get('/:id/items/:itemId/fg-fins-length', authenticate, async (req, res) => {
  const db = getDB();
  const item = await db.get(
    `SELECT oi.id, oi.drawing_number, o.order_type FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.id=$1 AND oi.order_id=$2`, [req.params.itemId, req.params.id]);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.order_type !== 'finished_goods') return res.json({ length_mm: null });
  const { fgSourceLengthForItem } = require('../lib/inventoryDeduction');
  const len = await fgSourceLengthForItem(db, item);
  res.json(len ? { length_mm: Math.round(len.lengthMm * 10) / 10, card_no: len.card_no, elements: len.elements } : { length_mm: null });
});

// Made wrongly in production → replacement order (owner, 9 Oct 2026): the new
// order form, prefilled from the replaced cards' items — every field open to
// change (nothing reused or locked: the first ones were made wrongly), the
// drawing and inventory added as for any new order.
router.get('/:id/replacement-draft', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const db = getDB();
  const o = await db.get('SELECT * FROM orders WHERE id=$1', [req.params.id]);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  if (o.replaced_by_order_id) return res.status(400).json({ error: `${o.order_code} already has its replacement order` });
  const cards = await db.all(`SELECT order_item_id, qty FROM job_cards WHERE order_id=$1 AND status='replaced'`, [o.id]);
  if (!cards.length) return res.status(400).json({ error: `${o.order_code} has no job card closed as Replaced — Inventory QC must pass it first` });
  const ids = [...new Set(cards.map(c => c.order_item_id).filter(Boolean))];
  const items = ids.length ? await db.all(
    `SELECT id, product_code, drawing_number, tube_material, tube_diameter, wattage, voltage, plating_instructions, quantity, remark, fittings
       FROM order_items WHERE id = ANY($1) ORDER BY id`, [ids]) : [];
  const orig = o.dispatch_date ? new Date(o.dispatch_date) : null;
  const week = new Date(Date.now() + 7 * 86400000);
  const date = orig && orig > new Date() ? orig : week;
  res.json({
    replacement_of: { order_id: o.id, order_code: o.order_code },
    form: { customer_id: o.customer_id, order_type: o.order_type, dispatch_date: date.toISOString().slice(0, 10),
            notes: `Replacement for ${o.order_code} — made wrongly in production` },
    items: items.map(i => ({
      product_code: i.product_code || '', drawing_number: i.drawing_number || '', tube_material: i.tube_material || '',
      tube_diameter: i.tube_diameter || '', wattage: i.wattage || '', voltage: i.voltage || '',
      plating_instructions: i.plating_instructions || '', quantity: i.quantity || '', remark: i.remark || '',
      fittings: heaterFittings.normalize(i.fittings),
    })),
  });
});

// Finished goods (owner, 9 Oct 2026): what a new card for this item would take
// from the store — the row for its drawing, oldest intake first — and the tube
// length per heater its fins would go by (a hand entry: the row's average).
router.get('/:id/items/:itemId/fg-plan', authenticate, async (req, res) => {
  const db = getDB();
  const item = await db.get(
    `SELECT oi.id, oi.drawing_number, oi.wattage, oi.voltage, o.order_type FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.id=$1 AND oi.order_id=$2`, [req.params.itemId, req.params.id]);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.order_type !== 'finished_goods') return res.json({ store: null, parts: [], short: 0 });
  const fgFifo = require('../lib/fgFifo');
  // The generated inventory card (owner, 13 Oct 2026) asks which store stock the
  // order is cut from: every row with pieces, the item's own drawing first; and
  // the stamping as the complete job card derives it.
  const own = await fgFifo.storeRowFor(db, item);
  const stores = await db.all(
    `SELECT id, COALESCE(base_drawing_no, drawing_no) AS drawing, qty_available::float AS qty_available, location
       FROM finished_goods WHERE qty_available > 0 OR id = $1 ORDER BY (id = $1) DESC, COALESCE(base_drawing_no, drawing_no)`, [own?.id || 0]);
  const stamping = require('../lib/jobCardDraft').derivePunching(item.wattage, item.voltage);
  const picked = parseInt(req.query.store_id, 10) || null;
  const fg = picked ? await db.get('SELECT * FROM finished_goods WHERE id=$1', [picked]) : own;
  // A multi-element heater (3in1, 2in1) is assembled from single heaters in the
  // store: 10 × 3in1 draw 30 singles (owner, 16 Oct 2026). The QTY entered is the
  // finished heaters; the store draw is qty × elements.
  const elements = require('../lib/brazingRings').elementsFromName(item.drawing_number, item.product_code) || 1;
  if (!fg) return res.json({ store: null, parts: [], short: 0, stores, default_store_id: own?.id || null, stamping, elements });
  const finishedQty = Math.max(0, parseInt(req.query.qty, 10) || 0);
  const storeQty = finishedQty * elements;
  const { parts, short } = fgFifo.allocate(await fgFifo.batchesLeft(db, fg.id), storeQty);
  const { byCard, avg, mmFor } = await fgFifo.intakeLengths(db, fg.id);
  res.json({
    store: { id: fg.id, drawing: fg.base_drawing_no || fg.drawing_no, qty_available: Number(fg.qty_available) || 0 },
    parts: parts.map(p => ({ ...p, hand: !p.job_card_no, mm: mmFor(p),
                             mm_from: p.job_card_no && byCard.get(p.job_card_no) ? 'card' : avg ? 'average' : null })),
    short, average_mm: avg, elements, store_qty: storeQty,
    stores, default_store_id: own?.id || null, stamping,
  });
});

router.put('/:id/items/:itemId/inventory', authenticate, authorize('design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const raw = (req.body.inventory_item_ids || []).filter(s => s && s.id);
  // Fins consume by tube length at QC — they carry no qty in the BOM; nor does
  // a Cap heater's sleeve, taken by its weight at Brazing (owner, 12 Oct 2026).
  const fins = await finsIdSet(db, raw.map(s => parseInt(s.id)));
  const byWeight = await heaterFittings.sleeveByWeightIds(db, parseInt(req.params.itemId, 10), raw.map(s => s.id));
  const sels = (await dropTerminalPins(db, raw.filter(s => parseFloat(s.qty) > 0 || fins.has(parseInt(s.id)) || byWeight.has(parseInt(s.id))), req.params.id))
    .map(s => (byWeight.has(parseInt(s.id)) ? { ...s, qty: 0, rework_qty: 0 } : s));
  const ord = await db.get('SELECT order_code, order_type, replacement_query_id FROM orders WHERE id=$1', [req.params.id]);
  const item = await db.get('SELECT id, inventory_deducted, remark, tube_diameter FROM order_items WHERE id=$1 AND order_id=$2', [req.params.itemId, req.params.id]);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  // A 6 mm heater takes no inventory (owner, 25 Dec 2026): nothing can be put on its list.
  if (noInventoryItem(item) && sels.length) return res.status(400).json({ error: NO_INVENTORY_MSG, code: 'NO_INVENTORY_ITEM' });
  // A replacement from a customer query, or a 6 mm heater, may keep no list (lib/bom.js bomOptional).
  const optional = bomOptional(ord, item);
  if (!sels.length && !optional) return res.status(400).json({ error: 'Select at least one inventory item (with quantity) — terminal pins are not added to the list, they come from the job card' });
  if (ord?.order_type !== 'finished_goods' && !optional) {
    const pinCat = requiredPinCategory(item.remark, req.params.id);
    if (pinCat && !(await hasPinCategory(db, sels.map(s => parseInt(s.id)), pinCat))) {
      return res.status(400).json({
        error: pinCat === 'Heavy Terminal Pin'
          ? 'This item\'s remark calls for a Heavy Terminal Pin — add one from the Heavy Terminal Pin category'
          : 'A Terminal Pin is required — add one from the Terminal Pin category to this item\'s inventory',
      });
    }
    // Each ticked heater fitting needs its part on the list (owner, 12 Oct 2026).
    const fitErr = await heaterFittings.listError(db, item.id, sels.map(s => s.id));
    if (fitErr) return res.status(400).json({ error: fitErr, code: 'FITTINGS_PARTS_MISSING' });
  }
  // Checked before anything changes (it used to run after the old stock had
  // already been given back, leaving that give-back in place on a refusal).
  const reworkErr = await checkReworkPortions(db, sels, item.id);
  if (reworkErr) return res.status(400).json({ error: reworkErr });

  // The owner's inventory-correction rules (1 Oct 2026, lib/stockLedger.js):
  // stock moves only by the difference, and only when real stock was really
  // taken for this line; otherwise the list is corrected and stock untouched.
  let result;
  try {
    result = await applyBomCorrection(db, { orderItemId: item.id, sels, userId: req.user.id, userRole: req.user.role });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('inventory correction failed:', err);
    return res.status(500).json({ error: 'Could not save the inventory — nothing was changed. Please try again.' });
  }
  await logActivity(req.params.id, null, 'inventory_edited',
    `Inventory selection updated for item #${item.id} — ${result.summary}`, req.user.id);
  // A plain U item with its list now in may be one the app can draw (Drawings
  // to make): the owner hears so, once per item. Never fails the save.
  try { await require('../lib/drawings/agent').notifyDrawingsDue(db, req.params.id, req.user, { itemIds: [item.id] }); }
  catch (e) { console.error('[orders] drawings-to-make notice failed:', e.message); }
  res.json({ message: 'Inventory updated', summary: result.summary, mode: result.mode,
    moves: result.moves, short: result.short, reDeducted: result.moves.length > 0 });
});

router.post('/:orderId/items/:itemId/images', authenticate, authorize('admin', 'owner'), ...uploadOrderItemImage, async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'Files required' });
  const db = getDB();
  const inserted = [];
  for (const f of req.files) {
    const r = await db.insert(
      `INSERT INTO order_item_images (item_id, file_path, file_name, original_name, uploaded_by)
       VALUES ($1,$2,$3,$4,$5)`,
      [req.params.itemId, f.storagePath, f.filename, f.originalname, req.user.id]
    );
    inserted.push({ id: r.lastInsertRowid, file_name: f.filename, original_name: f.originalname });
  }
  res.status(201).json(inserted);
});

router.delete('/:orderId/items/:itemId/images/:imageId', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const db = getDB();
  const img = await db.get('SELECT * FROM order_item_images WHERE id=$1 AND item_id=$2', [req.params.imageId, req.params.itemId]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  await deleteFromStorage(img.file_path);
  await db.run('DELETE FROM order_item_images WHERE id=$1', [req.params.imageId]);
  res.json({ message: 'Deleted' });
});

router.get('/:id/drawings', authenticate, async (req, res) => {
  res.json(await getDB().all(
    `SELECT od.*, u.name as uploaded_by_name
     FROM order_drawings od LEFT JOIN users u ON od.uploaded_by = u.id
     WHERE od.order_id = $1 ORDER BY od.created_at ASC`,
    [req.params.id]
  ));
});

// The checks a drawing's inventory list passes before anything is saved —
// shared by the upload below and the drawing agent (lib/drawings/agent.js), so
// a list the upload would refuse is refused there too. `sels` is the list as
// sent ([{ id, qty, rework_qty }]); returns { sels, orderItemId } with the list
// as it would be kept, or { status, body } for the refusal.
async function checkDrawingList(db, { orderId, itemId, sels, ord }) {
  const isFgOrder = ord?.order_type === 'finished_goods';
  const refuse = (status, body) => ({ status, body });
  let invSelections = (sels || []).filter(s => s && s.id);
  // A 6 mm heater takes no inventory (owner, 25 Dec 2026): its drawing goes up with no list.
  const sixMm = noInventoryItem(await db.get('SELECT tube_diameter FROM order_items WHERE id=$1 AND order_id=$2', [parseInt(itemId, 10), orderId]));
  if (sixMm) {
    if (invSelections.length) return refuse(400, { error: NO_INVENTORY_MSG, code: 'NO_INVENTORY_ITEM' });
    return { sels: [], orderItemId: parseInt(itemId, 10) || null };
  }
  // A replacement from a customer query may keep no list (lib/bom.js bomOptional).
  const optional = bomOptional(ord);
  // Fins lines carry no qty — they deduct by tube length at QC approval
  const finsIds = await finsIdSet(db, invSelections.map(s => parseInt(s.id)));
  // A Cap heater's sleeve carries no qty either — taken by weight at Brazing.
  const byWeight = await heaterFittings.sleeveByWeightIds(db, parseInt(itemId, 10), invSelections.map(s => s.id));
  invSelections = (await dropTerminalPins(db, invSelections.filter(s => parseFloat(s.qty) > 0 || finsIds.has(parseInt(s.id)) || byWeight.has(parseInt(s.id))), orderId))
    .map(s => (byWeight.has(parseInt(s.id)) ? { ...s, qty: 0, rework_qty: 0 } : s));
  if (!invSelections.length && !optional) return refuse(400, { error: 'Select at least one inventory item (with quantity) for this drawing — terminal pins are not added to the list, they come from the job card' });
  if (!isFgOrder && !optional) {
    const itemRow = await db.get('SELECT remark FROM order_items WHERE id=$1 AND order_id=$2', [parseInt(itemId), orderId]);
    const pinCat = requiredPinCategory(itemRow?.remark, orderId);
    if (pinCat && !(await hasPinCategory(db, invSelections.map(s => parseInt(s.id)), pinCat))) {
      return refuse(400, {
        error: pinCat === 'Heavy Terminal Pin'
          ? 'This item\'s remark calls for a Heavy Terminal Pin — add one from the Heavy Terminal Pin category'
          : 'A Terminal Pin is required — add one from the Terminal Pin category to this item\'s inventory',
      });
    }
    // Each ticked heater fitting needs its part on the list (owner, 12 Oct 2026).
    const fitErr = await heaterFittings.listError(db, parseInt(itemId), invSelections.map(s => s.id));
    if (fitErr) return refuse(400, { error: fitErr, code: 'FITTINGS_PARTS_MISSING' });
  }
  const orderItem = await db.get('SELECT id FROM order_items WHERE id=$1 AND order_id=$2', [parseInt(itemId), orderId]);
  if (!orderItem) return refuse(404, { error: 'Item not found' });
  // Checked before anything is written (it used to run after the drawing was saved).
  const reworkErr = await checkReworkPortions(db, invSelections, orderItem.id);
  if (reworkErr) return refuse(400, { error: reworkErr });
  return { sels: invSelections, orderItemId: orderItem.id };
}

// The drawing row (waiting for the owner's review) and its timeline entry —
// shared with the drawing agent, which passes `log` to write the entry inside
// its own transaction. `file` is multer's: storagePath, filename, originalname.
async function recordOrderDrawing(db, { orderId, itemId, file, notes, userId, log = logActivity }) {
  const r = await db.insert(
    `INSERT INTO order_drawings (order_id, item_id, file_path, file_name, original_name, notes, uploaded_by, drawing_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending_review')`,
    [orderId, itemId, file?.storagePath || null, file?.filename || null, file?.originalname || null, notes||null, userId]
  );
  await log(orderId, null, 'drawing_uploaded',
    file ? `Reference drawing uploaded: ${file.originalname}` : 'Drawing entry recorded without file (finished-goods order)', userId);
  return r.lastInsertRowid;
}

router.post('/:id/drawings', authenticate, authorize('design', 'admin', 'owner'), ...uploadOrderDrawing, async (req, res) => {
  try {
    const { notes, item_id } = req.body;
    if (!item_id) return res.status(400).json({ error: 'Item is required for the drawing' });

    const db = getDB();
    const ord = await db.get('SELECT order_type, replacement_query_id FROM orders WHERE id=$1', [req.params.id]);
    const isFgOrder = ord?.order_type === 'finished_goods';
    // Finished-Goods orders may record the inventory selection without a drawing
    // file; every other order type still requires the file.
    if (!req.file && !isFgOrder) return res.status(400).json({ error: 'File required' });

    // Design selects the inventory consumed by this item along with the drawing.
    // It arrives as a JSON string in the multipart form.
    let invSelections = [];
    try { invSelections = JSON.parse(req.body.inventory_item_ids || '[]'); } catch { invSelections = []; }
    const checked = await checkDrawingList(db, { orderId: req.params.id, itemId: item_id, sels: invSelections || [], ord });
    if (checked.status) return res.status(checked.status).json(checked.body);
    invSelections = checked.sels;
    const orderItem = { id: checked.orderItemId };

    // The inventory list chosen with the drawing goes through the owner's
    // inventory-correction rules (1 Oct 2026), exactly like the inventory box:
    // it used to replace the list directly, erasing what was already taken so
    // that production could take it again. On a new item nothing has been used
    // yet, so the list is simply saved. (This also confirms the BOM review.)
    let result;
    try {
      result = await applyBomCorrection(db, { orderItemId: orderItem.id, sels: invSelections, userId: req.user.id, userRole: req.user.role });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    const drawingId = await recordOrderDrawing(db, { orderId: req.params.id, itemId: orderItem.id, file: req.file, notes, userId: req.user.id });
    if (!result.fresh) {
      await logActivity(req.params.id, null, 'inventory_edited',
        `Inventory selection updated for item #${orderItem.id} (with a drawing upload) — ${result.summary}`, req.user.id);
    }
    res.status(201).json({ id: drawingId, file_name: req.file?.filename || null, original_name: req.file?.originalname || null,
      summary: result.summary, mode: result.mode, fresh: result.fresh, moves: result.moves, short: result.short });
  } catch (e) {
    console.error('drawing upload error:', e);
    res.status(500).json({ error: 'Failed to save drawing' });
  }
});

// ── Drawing bypass: owner skips drawing approval for the whole order ──────────
// Reversible — job cards can be created for all items while bypassed.
router.put('/:id/drawing-bypass', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid order id' });
    const db = getDB();
    const o = await db.get('SELECT id, order_code, drawing_bypassed FROM orders WHERE id=$1', [id]);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    const bypassed = req.body.bypassed === true || req.body.bypassed === 'true';
    await db.run('UPDATE orders SET drawing_bypassed=$1 WHERE id=$2', [bypassed, id]);
    await logActivity(id, null, 'drawing_bypass',
      bypassed
        ? `Drawing approval bypassed for ${o.order_code} — job cards allowed without drawings`
        : `Drawing requirement restored for ${o.order_code}`, req.user.id);
    res.json({ message: bypassed ? 'Drawing bypassed for this order' : 'Drawing requirement restored', drawing_bypassed: bypassed });
  } catch (e) {
    console.error('drawing bypass error:', e);
    res.status(500).json({ error: 'Failed to update drawing bypass' });
  }
});

// ── Design confirms a carried BOM ────────────────────────────────────────────
// The counterpart to the gate above. Design either edits the inventory (which
// confirms it on the way past, below) or — when the carried BOM is already
// right — says so here without touching it. Owner and admin can also confirm,
// so a missing designer never stops an order.
router.put('/:id/items/:itemId/bom-confirm', authenticate, authorize('design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const it = await db.get('SELECT id, drawing_number, product_code, bom_review FROM order_items WHERE id=$1 AND order_id=$2',
    [req.params.itemId, req.params.id]);
  if (!it) return res.status(404).json({ error: 'Item not found' });
  if (it.bom_review !== 'needed') return res.status(400).json({ error: 'This item is not waiting on a BOM check.' });

  const lines = await db.all('SELECT 1 FROM order_item_inventory WHERE order_item_id=$1 AND qty > 0', [req.params.itemId]);
  if (!lines.length) {
    return res.status(400).json({ error: 'This item has no inventory on it — add the BOM before confirming.' });
  }
  const fitErr = await heaterFittings.listError(db, it.id,
    (await db.all('SELECT inventory_item_id FROM order_item_inventory WHERE order_item_id=$1', [it.id])).map(r => r.inventory_item_id));
  if (fitErr) return res.status(400).json({ error: fitErr, code: 'FITTINGS_PARTS_MISSING' });

  await db.run(
    "UPDATE order_items SET bom_review='confirmed', bom_review_by=$1, bom_review_at=NOW() WHERE id=$2",
    [req.user.id, req.params.itemId]);
  await logActivity(req.params.id, null, 'bom_confirmed',
    `Inventory confirmed on ${it.drawing_number || it.product_code || `item #${it.id}`} by ${req.user.name}`, req.user.id);
  // Design's check done: a plain U item may now be one the app can draw (Drawings to make).
  try { await require('../lib/drawings/agent').notifyDrawingsDue(db, req.params.id, req.user, { itemIds: [it.id] }); }
  catch (e) { console.error('[orders] drawings-to-make notice failed:', e.message); }
  res.json({ message: 'Inventory confirmed — the drawing can be approved now.' });
});

// ── Drawing review: owner approves or rejects individual drawings ──────────────
// The approval itself, shared with the drawing agent (which passes `log` to
// write the entry inside its own transaction). Returns null once approved, or
// { status, body } for the refusal.
async function approveOrderDrawing(db, { orderId, drawing: d, userId, log = logActivity }) {
  // Design's check of the BOM is compulsory (owner, 24 Sep 2026). A reused item
  // reaches production without ever passing the screen where a BOM is chosen,
  // so the approval that lets it through is where the check is enforced.
  if (d.item_id) {
    const it = await db.get('SELECT bom_review, bom_review_reason, drawing_number, product_code FROM order_items WHERE id=$1', [d.item_id]);
    if (it && it.bom_review === 'needed') {
      return { status: 400, body: {
        error: `Design has not confirmed the inventory on ${it.drawing_number || it.product_code || 'this item'} yet. ${it.bom_review_reason || ''}`.trim(),
        code: 'BOM_REVIEW_REQUIRED', item_id: d.item_id,
      } };
    }
  }

  await db.run(`UPDATE order_drawings SET drawing_status='approved', rejection_reason=NULL WHERE id=$1`, [d.id]);
  // NOTE: inventory is NOT deducted here anymore. The item's selected inventory is
  // confirmed/edited and deducted at the QC stage (single job card) or once the
  // whole qty is dispatched for a partially-dispatched item.
  await log(orderId, null, 'drawing_approved', `Drawing approved: ${d.original_name || d.file_name || 'entry without file'}`, userId);
  return null;
}

router.put('/:id/drawings/:drawingId/approve', authenticate, authorize('owner'), async (req, res) => {
  const db = getDB();
  const d = await db.get('SELECT * FROM order_drawings WHERE id=$1 AND order_id=$2', [req.params.drawingId, req.params.id]);
  if (!d) return res.status(404).json({ error: 'Drawing not found' });
  const refused = await approveOrderDrawing(db, { orderId: req.params.id, drawing: d, userId: req.user.id });
  if (refused) return res.status(refused.status).json(refused.body);
  res.json({ message: 'Drawing approved' });
});

router.put('/:id/drawings/:drawingId/reject', authenticate, authorize('owner'), async (req, res) => {
  const { reason } = req.body;
  if (!reason?.trim()) return res.status(400).json({ error: 'Rejection reason is required' });
  const db = getDB();
  const d = await db.get('SELECT * FROM order_drawings WHERE id=$1 AND order_id=$2', [req.params.drawingId, req.params.id]);
  if (!d) return res.status(404).json({ error: 'Drawing not found' });
  await db.run(`UPDATE order_drawings SET drawing_status='rejected', rejection_reason=$1 WHERE id=$2`, [reason.trim(), req.params.drawingId]);
  // A drawing decision is paperwork: it never moves stock (owner's inventory
  // rules, 2 Oct 2026). Stock is taken when production uses the parts, not at
  // approval, so there is nothing to give back; the item keeps its record of
  // what was taken, and a corrected list goes through the inventory rules.
  await logActivity(req.params.id, null, 'drawing_rejected', `Drawing rejected: ${reason}`, req.user.id);
  res.json({ message: 'Drawing rejected' });
});

router.delete('/:id/drawings/:drawingId', authenticate, authorize('design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const d = await db.get('SELECT * FROM order_drawings WHERE id=$1 AND order_id=$2', [req.params.drawingId, req.params.id]);
  if (!d) return res.status(404).json({ error: 'Not found' });
  await deleteFromStorage(d.file_path);
  await db.run('DELETE FROM order_drawings WHERE id=$1', [req.params.drawingId]);
  res.json({ message: 'Deleted' });
});

router.get('/:id/messages', authenticate, async (req, res) => {
  const db = getDB();
  const messages = await db.all(
    `SELECT om.*, u.name as user_name, u.role as user_role
     FROM order_messages om JOIN users u ON om.user_id = u.id
     WHERE om.order_id = $1 ORDER BY om.created_at ASC`,
    [req.params.id]
  );
  for (const msg of messages) {
    msg.attachments = await db.all(
      'SELECT id, file_path, file_name, file_size, mime_type FROM message_attachments WHERE message_id = $1',
      [msg.id]
    );
  }
  res.json(messages);
});

// Order chat, approve and reject run through the shared order actions
// (services/actions/orders.js) — the same functions the WhatsApp reply
// dispatcher calls — so both paths apply the same checks and the "first one
// wins" guard. The routes only translate the result into the response they
// have always given.
function sendOrderActionFailure(res, r, { notFound, alreadyDoneStatus = 400 } = {}) {
  if (r.code === 'not_found') return res.status(404).json({ error: notFound || r.message });
  if (r.code === 'forbidden') return res.status(403).json({ error: 'Access denied' });
  if (r.code === 'already_done') return res.status(alreadyDoneStatus).json({ error: r.message });
  return res.status(400).json({ error: r.message });
}

router.post('/:id/messages', authenticate, ...uploadChatAttachments, async (req, res) => {
  try {
    const { message } = req.body;
    let mentionIds = req.body.mentionIds;
    if (typeof mentionIds === 'string') try { mentionIds = JSON.parse(mentionIds); } catch { mentionIds = []; }
    const hasFiles = req.files?.length > 0;
    if (!message?.trim() && !hasFiles) return res.status(400).json({ error: 'Message or attachment required' });
    const r = await orderActions.postOrderMessage(getDB(), {
      orderId: req.params.id, actor: req.user, message, mentionIds, via: 'app',
      attachments: hasFiles ? req.files : [],
    });
    if (!r.ok) return sendOrderActionFailure(res, r, { notFound: 'Order not found' });
    res.status(201).json({ id: r.data.id });
  } catch (e) {
    console.error('[orders] post message failed:', e);
    res.status(500).json({ error: 'Could not post the message — please try again.' });
  }
});

router.put('/:id/approve', authenticate, authorize('owner'), async (req, res) => {
  try {
    // Only an order waiting for approval can be approved (a late click can no
    // longer rewind an order that has moved on). No drawing gate and no
    // inventory deduction here — see services/actions/orders.js.
    const r = await orderActions.approveOrder(getDB(), { orderId: req.params.id, actor: req.user, via: 'app' });
    if (!r.ok) {
      if (r.code === 'already_done' && r.data?.status === 'approved') {
        return res.status(409).json({ error: 'Order already approved' });
      }
      return sendOrderActionFailure(res, r, { notFound: 'Order not found', alreadyDoneStatus: 409 });
    }
    res.json({ message: 'Order approved' });
  } catch (e) {
    console.error('[orders] approve failed:', e);
    res.status(500).json({ error: 'Could not approve the order — please try again.' });
  }
});

router.put('/:id/reject', authenticate, authorize('owner'), async (req, res) => {
  try {
    const { reason } = req.body;
    // Only an order waiting for approval can be rejected.
    const r = await orderActions.rejectOrder(getDB(), {
      orderId: req.params.id, actor: req.user, reason: typeof reason === 'string' ? reason : undefined, via: 'app',
    });
    if (!r.ok) return sendOrderActionFailure(res, r, { notFound: 'Order not found' });
    res.json({ message: 'Order rejected' });
  } catch (e) {
    console.error('[orders] reject failed:', e);
    res.status(500).json({ error: 'Could not reject the order — please try again.' });
  }
});

router.put('/:id', authenticate, authorize('admin', 'owner', 'accounts'), async (req, res) => {
  const db = getDB();
  const order = await db.get('SELECT status, order_type, order_code FROM orders WHERE id=$1', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (order.status === 'rejected') {
    const { dispatch_date, notes, order_type } = req.body;
    const sets = ['notes = $1'];
    const params = [notes || null];
    let idx = 2;
    if (dispatch_date !== undefined) { sets.push(`dispatch_date = $${idx}`); params.push(dispatch_date || null); idx++; }
    // An Inventory Order stays one, and no other order becomes one (owner, 10 Oct 2026).
    if (order_type !== undefined && order_type !== order.order_type
        && (order.order_type === 'inventory_order' || order_type === 'inventory_order')) {
      return res.status(400).json({ error: order.order_type === 'inventory_order'
        ? `${order.order_code} is an Inventory Order — its type cannot be changed.`
        : `${order.order_code} cannot be changed into an Inventory Order — make a new Inventory Order instead.`, code: 'IO_TYPE_FIXED' });
    }
    if (order_type !== undefined) { sets.push(`order_type = $${idx}`); params.push(order_type); idx++; }
    params.push(req.params.id);
    await db.run(`UPDATE orders SET ${sets.join(', ')} WHERE id = $${idx}`, params);

    // A reused item's list was copied from an order of the old kind (reuse
    // copies only within FG / Inventory Order / Local HE + Export HE + IO HE).
    // Moving the order to another kind leaves that list behind, so design is
    // asked to check it again, the same way a fresh reuse asks.
    const oldFamily = bomFamily(order.order_type);
    if (order_type !== undefined && bomFamily(order_type) !== oldFamily) {
      const fromLabel = ORDER_TYPE_LABEL[order.order_type || 'local_he'] || order.order_type;
      const toLabel = ORDER_TYPE_LABEL[order_type] || order_type;
      const items = (await db.all(
        `SELECT oi.id, oi.drawing_number, oi.product_code, oi.tube_diameter,
                EXISTS (SELECT 1 FROM order_item_inventory x WHERE x.order_item_id = oi.id) AS has_list
           FROM order_items oi WHERE oi.order_id=$1 AND oi.copied_from_item_id IS NOT NULL`, [req.params.id]))
        .filter(it => !noInventoryItem(it));   // a 6 mm heater has no list to check (lib/bom.js)
      for (const it of items) {
        const why = it.has_list
          ? `The order was changed from ${fromLabel} to ${toLabel}, but this item's inventory list was copied from a ${BOM_FAMILY_LABEL[oldFamily]} order. Check it is right for ${toLabel} and add anything missing.`
          : `The order was changed from ${fromLabel} to ${toLabel} and this item has no inventory list — add its BOM.`;
        await db.run('UPDATE order_items SET bom_review=$1, bom_review_reason=$2, bom_review_by=NULL, bom_review_at=NULL WHERE id=$3',
          ['needed', why, it.id]);
      }
      if (items.length) {
        const names = items.map(i => i.drawing_number || i.product_code || `item #${i.id}`).join(', ');
        await logActivity(req.params.id, null, 'bom_review_order_type',
          `Order type changed ${fromLabel} → ${toLabel}; BOM sent back to design on ${names}`, req.user.id);
        try {
          const designers = await db.all(`SELECT id FROM users WHERE role='design'`);
          for (const u of designers) {
            await createNotification(db, {
              userId: u.id,
              type: 'inventory_needed',
              title: 'Check the inventory on reused items',
              body: `${order.order_code} was changed from ${fromLabel} to ${toLabel}. These reused items carry a list copied under the old type: ${names}. Their drawings cannot be approved, and no job card made, until you confirm them.`,
              link: `/orders/${req.params.id}`,
              sourceUserId: req.user.id,
            });
          }
        } catch (e) { console.error('[orders] order-type BOM notify failed:', e.message); }
      }
    }
  } else {
    const { notes } = req.body;
    await db.run('UPDATE orders SET notes=$1 WHERE id=$2', [notes || null, req.params.id]);
  }
  res.json({ message: 'Updated' });
});

router.put('/:id/resubmit', authenticate, authorize('admin', 'owner', 'accounts'), async (req, res) => {
  const db = getDB();
  const order = await db.get('SELECT id, status, order_code FROM orders WHERE id=$1', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'rejected') return res.status(400).json({ error: 'Only rejected orders can be resubmitted' });
  const badPlating = await db.all(
    `SELECT drawing_number, plating_instructions FROM order_items
      WHERE order_id=$1 AND COALESCE(TRIM(plating_instructions),'') <> ALL($2)`,
    [req.params.id, PLATING_INSTRUCTIONS]);
  if (badPlating.length) {
    return res.status(400).json({
      error: `Cannot send for approval — ${badPlating.length} item(s) have a plating instruction that is not on the list: `
        + badPlating.map(b => `${b.drawing_number || 'item'} ("${b.plating_instructions || 'blank'}")`).join(', ')
        + `. Pick one of: ${PLATING_INSTRUCTIONS.join(', ')}.`,
      code: 'PLATING_INVALID',
    });
  }
  await db.run("UPDATE orders SET status='pending_approval', rejection_reason=NULL WHERE id=$1", [req.params.id]);
  await logActivity(req.params.id, null, 'order_resubmitted', `Order resubmitted for approval`, req.user.id);
  const owners = await db.all("SELECT id FROM users WHERE role='owner' AND id != $1", [req.user.id]);
  for (const o of owners) {
    await createNotification(db, {
      userId: o.id,
      type: 'order_message',
      title: `${order.order_code} resubmitted`,
      body: `${req.user.name} resubmitted order for approval`,
      link: `/orders/${req.params.id}`,
      sourceUserId: req.user.id,
      ref: { type: 'order_approval', id: order.id },
    });
  }
  res.json({ message: 'Order resubmitted for approval' });
});

router.delete('/:id', authenticate, authorize('owner'), async (req, res) => {
  const db = getDB();
  const order = await db.get('SELECT id FROM orders WHERE id=$1', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const jobCards = await db.all('SELECT * FROM job_cards WHERE order_id=$1', [order.id]);
  for (const jc of jobCards) {
    await db.run('DELETE FROM production_day_picks WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM job_card_holds WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM qc_reports WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM package_photos WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM dispatch_documents WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM production_daily_reports WHERE job_card_id=$1', [jc.id]);
    await db.run('UPDATE inventory_transactions SET job_card_id=NULL WHERE job_card_id=$1', [jc.id]);
    await db.run('UPDATE drawings SET job_card_id=NULL WHERE job_card_id=$1', [jc.id]);
    await db.run('DELETE FROM job_card_assemblies WHERE job_card_id=$1', [jc.id]);
    await db.run('UPDATE activity_log SET job_card_id=NULL WHERE job_card_id=$1', [jc.id]);
    if (jc.file_path) await deleteFromStorage(jc.file_path);
    await db.run('DELETE FROM job_cards WHERE id=$1', [jc.id]);
  }

  const items = await db.all('SELECT id FROM order_items WHERE order_id=$1', [order.id]);
  for (const item of items) {
    // Stock is never moved by a delete (owner's inventory rules, 2 Oct 2026):
    // what production really used stays used.
    const images = await db.all('SELECT file_path FROM order_item_images WHERE item_id=$1', [item.id]);
    for (const img of images) await deleteFromStorage(img.file_path);
    await db.run('DELETE FROM order_item_images WHERE item_id=$1', [item.id]);
  }
  await db.run('DELETE FROM order_items WHERE order_id=$1', [order.id]);

  const quotations = await db.all('SELECT file_path FROM quotations WHERE order_id=$1', [order.id]);
  for (const q of quotations) await deleteFromStorage(q.file_path);
  await db.run('DELETE FROM quotations WHERE order_id=$1', [order.id]);

  const drawings = await db.all('SELECT file_path FROM order_drawings WHERE order_id=$1', [order.id]);
  for (const d of drawings) await deleteFromStorage(d.file_path);
  await db.run('DELETE FROM order_drawings WHERE order_id=$1', [order.id]);

  await db.run('DELETE FROM order_messages WHERE order_id=$1', [order.id]);
  await db.run('UPDATE activity_log SET order_id=NULL WHERE order_id=$1', [order.id]);
  await db.run('DELETE FROM orders WHERE id=$1', [order.id]);
  res.json({ message: 'Order deleted' });
});

router.get('/:orderId/inquiries', authenticate, async (req, res) => {
  res.json(await getDB().all(
    'SELECT * FROM inquiries WHERE id = (SELECT inquiry_id FROM orders WHERE id=$1)',
    [req.params.orderId]
  ));
});

router.post('/inquiries', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { inquiry_code, customer_id, description, is_custom_design, notes } = req.body;
  if (!inquiry_code || !customer_id) return res.status(400).json({ error: 'Code and customer required' });
  try {
    const r = await getDB().insert(
      `INSERT INTO inquiries (inquiry_code, customer_id, description, is_custom_design, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [inquiry_code.toUpperCase(), customer_id, description||null, is_custom_design ? 1 : 0, notes||null, req.user.id]
    );
    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    if (e.message.includes('unique') || e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Inquiry code already exists' });
    throw e;
  }
});

router.get('/inquiries/all', authenticate, authorize('admin', 'owner'), async (req, res) => {
  res.json(await getDB().all(
    `SELECT i.*, c.customer_code, c.name as customer_name
     FROM inquiries i JOIN customers c ON i.customer_id = c.id
     ORDER BY i.created_at DESC`
  ));
});

router.post('/inquiries/:id/quotation', authenticate, authorize('admin', 'owner'), ...uploadQuotation, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'File required' });
  const { notes, sent_date } = req.body;
  const db = getDB();
  const r = await db.insert(
    `INSERT INTO quotations (inquiry_id, file_path, file_name, sent_date, notes, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [req.params.id, req.file.storagePath, req.file.filename, sent_date||null, notes||null, req.user.id]
  );
  await db.run("UPDATE inquiries SET status='quotation_sent' WHERE id=$1", [req.params.id]);
  res.status(201).json({ id: r.lastInsertRowid, file_name: req.file.filename });
});

module.exports = router;
// Shared with the drawing agent (lib/drawings/agent.js), so its drawing passes
// the same checks and leaves the same trail as an upload + approval here.
module.exports.checkDrawingList = checkDrawingList;
module.exports.recordOrderDrawing = recordOrderDrawing;
module.exports.approveOrderDrawing = approveOrderDrawing;
