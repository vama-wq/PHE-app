const router = require('express').Router();
const { getDB, logActivity } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { uploadJobCard, uploadChecklistPhoto, uploadRejectionPhoto, deleteFromStorage, uploadToStorage, downloadFromStorage } = require('../middleware/upload');
const { createNotification } = require('./notifications');
const { applyMaterialDeductions } = require('../lib/materialDeduction');
const { deductStageCategories, resolveJobCardItemId } = require('../lib/inventoryDeduction');
const { takeLastStage } = require('../lib/lastStageTake');
const terminals = require('../lib/terminals');
const fgFifo = require('../lib/fgFifo');
const brazingRings = require('../lib/brazingRings');
const { cardLengths, specForCard } = require('../lib/cardSpec');
const { MAX_CARD_QTY, splitQuantity, allocateCardNumbers, takenNumbersFor, describeSplit } = require('../lib/jobCardSplit');
const { buildDraft, draftQuestions } = require('../lib/jobCardDraft');
const { render: renderJobCard, renderParts } = require('../lib/jobCardRender');
const TG = require('../lib/terminalGroups');
const { bomOptional, itemTakesNoInventory } = require('../lib/bom');
// The pin type a card names (owner, 26 Oct 2026), for the card to print beside
// its stud. Only a card that stored one gets it — a card made before pin types
// prints exactly as it always did.
const withPinType = (card, group) => {
  const g = TG.TERMINAL_GROUPS.find(x => x.key === TG.normaliseGroup(group));
  return g ? { ...card, pinType: { label: g.label, gu: g.gu, hi: g.hi } } : card;
};
const { approveSplitRequest, rejectSplitRequest, SPLIT_REQUESTABLE } = require('../services/actions/splitRequests');

// Stages that must be done before Stage 29 (QC) can be triggered.
// Must match client MANDATORY_STAGE_NOS. Optional/excluded: 2, 13(Buffing), 15(Brazing),
// 16(In Plating), 17(Plating Completed), 18(Heater Cleaning), 21(Nipple Press), 22(3hrs Oven).
const MANDATORY_STAGES = [1,3,4,5,6,7,8,9,10,11,12,14,19,20,23,24,25,26,27,28];

const TODAY = () => new Date().toISOString().split('T')[0];

// ── GET all job cards ─────────────────────────────────────────────────────────
router.get('/', authenticate, async (req, res) => {
  const today = TODAY();
  const db = getDB();
  const cards = await db.all(`
    SELECT jc.*, o.order_code, o.material_deduction, c.customer_code, u.name as uploaded_by_name,
      (jc.dispatch_date::date - CURRENT_DATE) as days_until_dispatch,
      (SELECT COUNT(*) FROM production_daily_reports WHERE job_card_id = jc.id) as report_count,
      EXISTS(SELECT 1 FROM production_day_picks WHERE job_card_id = jc.id AND pick_date = $1) as picked_today,
      GREATEST(
        jc.qty
          - COALESCE((SELECT SUM(rejection_qty) FROM production_checklist WHERE job_card_id = jc.id), 0)
          -- remade replaces rejected pieces — it can never ADD pieces beyond the rejections
          + LEAST(
              COALESCE((SELECT SUM(remade_qty)    FROM production_checklist WHERE job_card_id = jc.id AND stage_no != 29), 0),
              COALESCE((SELECT SUM(rejection_qty) FROM production_checklist WHERE job_card_id = jc.id), 0)
            ),
        0
      ) as net_qty,
      (SELECT dispatched_qty FROM production_checklist WHERE job_card_id = jc.id AND stage_no = 29 LIMIT 1) as dispatched_qty,
      jc.qc_dispatch_qty, jc.qc_fg_qty, jc.qc_route,
      -- Deduction stages become mandatory when the item's BOM has their categories:
      -- stage 15 (Brazing) → flange/brazing parts, stage 21 (Nipple Press) → nipple parts.
      EXISTS(
        SELECT 1 FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
        WHERE oii.order_item_id = COALESCE(jc.order_item_id,
            (SELECT id FROM order_items WHERE order_id = jc.order_id AND drawing_number = jc.drawing_no ORDER BY id LIMIT 1))
          AND TRIM(ii.category) IN ('Flange','Flange Cap','Flange Spare','Heater Plates','Brazing EQ')
      ) as requires_stage_15,
      EXISTS(
        SELECT 1 FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
        WHERE oii.order_item_id = COALESCE(jc.order_item_id,
            (SELECT id FROM order_items WHERE order_id = jc.order_id AND drawing_number = jc.drawing_no ORDER BY id LIMIT 1))
          AND TRIM(ii.category) IN ('Nipple Fastner','Nipple Washer','Nipple Nut+Washer')
      ) as requires_stage_21,
      -- Heater fittings on the card's item (owner, 12 Oct 2026): a Cap makes the
      -- sleeve weight compulsory at Stage 15.
      (SELECT oi.fittings FROM order_items oi WHERE oi.id = COALESCE(jc.order_item_id,
          (SELECT id FROM order_items WHERE order_id = jc.order_id AND drawing_number = jc.drawing_no ORDER BY id LIMIT 1))) as fittings,
      cq_active.id as active_query_id,
      cq_active.query_no as active_query_no,
      cq_active.subject as active_query_subject,
      cq_active.description as active_query_description,
      cq_active.category as active_query_category,
      cq_active.assigned_department as active_query_dept,
      cq_active.status as active_query_status,
      cq_active.priority as active_query_priority,
      cq_active.return_type as active_query_return_type,
      cq_active.return_status as active_query_return_status,
      cq_active.return_coupon_no as active_query_return_coupon_no,
      cq_active.debit_note_no as active_query_debit_note_no,
      cq_active.created_at as active_query_created_at,
      (SELECT COUNT(*) FROM quotations WHERE order_id = jc.order_id) as quotation_count,
      (SELECT COUNT(*) FROM activity_log WHERE job_card_id = jc.id AND activity_type = 'price_requested') as price_requested,
      -- Who passed the card at Product QC and at Inventory QC, and what
      -- Inventory QC changed — shown on the dispatch screens (owner, 6 Oct 2026).
      pqc.name as product_qc_by_name,
      iqc.name as inventory_qc_by_name,
      CASE WHEN jc.inventory_qc_at IS NOT NULL THEN
        (SELECT COUNT(*) FROM activity_log WHERE job_card_id = jc.id AND activity_type = 'inventory_qc') END::int as inventory_qc_changes,
      CASE WHEN jc.inventory_qc_at IS NOT NULL THEN
        (SELECT COUNT(*) FROM activity_log WHERE job_card_id = jc.id AND activity_type = 'inventory_qc' AND description LIKE 'Inventory QC: rework%') END::int as inventory_qc_rework,
      CASE WHEN jc.inventory_qc_at IS NOT NULL THEN
        (SELECT COUNT(*) FROM activity_log WHERE job_card_id = jc.id AND activity_type = 'inventory_qc' AND description LIKE 'Inventory QC: scrap%') END::int as inventory_qc_scrap
    FROM job_cards jc
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON jc.uploaded_by = u.id
    LEFT JOIN users pqc ON pqc.id = jc.product_qc_by
    LEFT JOIN users iqc ON iqc.id = jc.inventory_qc_by
    -- The card's own active query first (a -Q card carries the query for the
    -- pieces cut off it), else its parent's (a -P child split off a card under
    -- repair stays in that repair). One row either way.
    LEFT JOIN customer_queries cq_active
      ON cq_active.id = (
        SELECT id FROM customer_queries
         WHERE job_card_id IN (jc.id, jc.parent_job_card_id)
           AND status IN ('open','in_progress','product_return')
         ORDER BY (job_card_id = jc.id) DESC, created_at DESC LIMIT 1)
    ORDER BY jc.dispatch_date ASC
  `, [today]);
  res.json(cards);
});

// ── GET all stages with rejections (owner dashboard) ─────────────────────────
router.get('/rejections/all', authenticate, authorize('owner', 'admin', 'production', 'design'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT
      pc.job_card_id, pc.stage_no, pc.rejection_qty, pc.remade_qty,
      pc.rejection_photo_file, pc.done_at,
      jc.job_card_no, jc.status as card_status,
      o.order_code, c.customer_code
    FROM production_checklist pc
    JOIN job_cards jc ON pc.job_card_id = jc.id
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    WHERE pc.rejection_qty > 0
    ORDER BY pc.rejection_qty DESC, pc.done_at DESC
  `);
  res.json(rows);
});

// ── GET all active (pending) holds ────────────────────────────────────────────
router.get('/holds/active', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT jch.*, jc.job_card_no
    FROM job_card_holds jch
    JOIN job_cards jc ON jch.job_card_id = jc.id
    WHERE jch.status = 'pending'
    ORDER BY jch.created_at DESC
  `);
  res.json(rows);
});

// ── GET today's picks (persistent — once picked stays until manually removed or completed) ──
router.get('/picks/today', authenticate, async (req, res) => {
  const today = TODAY();
  const picks = await getDB().all(`
    SELECT DISTINCT ON (jc.id) jc.*, o.order_code, c.customer_code,
      (jc.dispatch_date::date - CURRENT_DATE) as days_until_dispatch,
      -- the item's heater fittings, so a Cap's sleeve box shows from Today's Work too
      (SELECT oi.fittings FROM order_items oi WHERE oi.id = COALESCE(jc.order_item_id,
          (SELECT id FROM order_items WHERE order_id = jc.order_id AND drawing_number = jc.drawing_no ORDER BY id LIMIT 1))) as fittings,
      EXISTS(
        SELECT 1 FROM production_daily_reports
        WHERE job_card_id = jc.id AND report_date = $1
      ) as has_report_today
    FROM production_day_picks pdp
    JOIN job_cards jc ON pdp.job_card_id = jc.id
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    WHERE jc.status IN ('pending','in_progress','on_hold','repair_in_progress')
    ORDER BY jc.id, jc.dispatch_date ASC
  `, [today]);
  res.json(picks);
});

// ── GET single job card ───────────────────────────────────────────────────────
router.get('/:id', authenticate, async (req, res) => {
  const today = TODAY();
  const db = getDB();
  const jc = await db.get(`
    SELECT jc.*, o.order_code, c.customer_code, u.name as uploaded_by_name,
      rq.query_no as replacement_query_no,
      EXISTS(SELECT 1 FROM production_day_picks WHERE job_card_id = jc.id AND pick_date = $1) as picked_today,
      (SELECT oi.fittings FROM order_items oi WHERE oi.id = COALESCE(jc.order_item_id,
          (SELECT id FROM order_items WHERE order_id = jc.order_id AND drawing_number = jc.drawing_no ORDER BY id LIMIT 1))) as fittings
    FROM job_cards jc
    JOIN orders o ON jc.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON jc.uploaded_by = u.id
    LEFT JOIN customer_queries rq ON rq.id = jc.replacement_query_id
    WHERE jc.id = $2
  `, [today, req.params.id]);

  if (!jc) return res.status(404).json({ error: 'Job card not found' });

  // Active customer query for this job card (full details)
  const activeQuery = await db.get(`
    SELECT cq.id, cq.query_no, cq.subject, cq.description, cq.category,
      cq.assigned_department, cq.status, cq.priority,
      cq.return_type, cq.return_status, cq.return_coupon_no, cq.debit_note_no,
      cq.created_at, u_created.name as created_by_name,
      (SELECT COUNT(*) FROM customer_query_messages WHERE query_id = cq.id) as message_count,
      (SELECT COUNT(*) FROM customer_query_photos WHERE query_id = cq.id) as photo_count
    FROM customer_queries cq
    LEFT JOIN users u_created ON cq.created_by = u_created.id
    WHERE cq.job_card_id IN (SELECT id FROM job_cards WHERE id=$1 UNION SELECT parent_job_card_id FROM job_cards WHERE id=$1)
      AND cq.status IN ('open','in_progress','product_return')
    ORDER BY (cq.job_card_id = $1) DESC, cq.created_at DESC LIMIT 1
  `, [req.params.id]);
  if (activeQuery) {
    jc.active_query_id = activeQuery.id;
    jc.active_query_no = activeQuery.query_no;
    jc.active_query_subject = activeQuery.subject;
    jc.active_query_description = activeQuery.description;
    jc.active_query_category = activeQuery.category;
    jc.active_query_dept = activeQuery.assigned_department;
    jc.active_query_status = activeQuery.status;
    jc.active_query_priority = activeQuery.priority;
    jc.active_query_return_type = activeQuery.return_type;
    jc.active_query_return_status = activeQuery.return_status;
    jc.active_query_return_coupon_no = activeQuery.return_coupon_no;
    jc.active_query_debit_note_no = activeQuery.debit_note_no;
    jc.active_query_created_at = activeQuery.created_at;
    jc.active_query_created_by_name = activeQuery.created_by_name;
    jc.active_query_message_count = activeQuery.message_count;
    jc.active_query_photo_count = activeQuery.photo_count;
  }

  // Also check for recently resolved queries (to show "Query Resolved" info)
  const resolvedQuery = await db.get(`
    SELECT cq.id, cq.query_no, cq.subject, cq.description, cq.category,
      cq.assigned_department, cq.priority,
      cq.return_type, cq.return_coupon_no, cq.debit_note_no,
      cq.resolution_summary, cq.resolved_at, cq.created_at,
      u_resolved.name as resolved_by_name, u_created.name as created_by_name,
      (SELECT COUNT(*) FROM customer_query_messages WHERE query_id = cq.id) as message_count,
      (SELECT COUNT(*) FROM customer_query_photos WHERE query_id = cq.id) as photo_count
    FROM customer_queries cq
    LEFT JOIN users u_resolved ON cq.resolved_by = u_resolved.id
    LEFT JOIN users u_created ON cq.created_by = u_created.id
    WHERE cq.job_card_id = $1 AND cq.status = 'resolved'
    ORDER BY cq.resolved_at DESC LIMIT 1
  `, [req.params.id]);
  if (resolvedQuery) {
    jc.resolved_query_id = resolvedQuery.id;
    jc.resolved_query_no = resolvedQuery.query_no;
    jc.resolved_query_subject = resolvedQuery.subject;
    jc.resolved_query_description = resolvedQuery.description;
    jc.resolved_query_category = resolvedQuery.category;
    jc.resolved_query_dept = resolvedQuery.assigned_department;
    jc.resolved_query_priority = resolvedQuery.priority;
    jc.resolved_query_return_type = resolvedQuery.return_type;
    jc.resolved_query_return_coupon_no = resolvedQuery.return_coupon_no;
    jc.resolved_query_debit_note_no = resolvedQuery.debit_note_no;
    jc.resolved_query_summary = resolvedQuery.resolution_summary;
    jc.resolved_query_resolved_at = resolvedQuery.resolved_at;
    jc.resolved_query_created_at = resolvedQuery.created_at;
    jc.resolved_query_resolved_by_name = resolvedQuery.resolved_by_name;
    jc.resolved_query_created_by_name = resolvedQuery.created_by_name;
    jc.resolved_query_message_count = resolvedQuery.message_count;
    jc.resolved_query_photo_count = resolvedQuery.photo_count;
  }

  jc.daily_reports = await db.all(`
    SELECT pr.*, u.name as reported_by_name
    FROM production_daily_reports pr
    LEFT JOIN users u ON pr.reported_by = u.id
    WHERE pr.job_card_id = $1
    ORDER BY pr.report_date DESC, pr.created_at DESC
  `, [req.params.id]);

  // Qty summary from production checklist
  const qtySummary = await db.get(`
    SELECT
      COALESCE(SUM(rejection_qty), 0) as total_rejected,
      COALESCE(SUM(CASE WHEN stage_no != 29 THEN remade_qty ELSE 0 END), 0) as total_remade
    FROM production_checklist
    WHERE job_card_id = $1
  `, [req.params.id]);
  jc.total_rejected = parseInt(qtySummary?.total_rejected || 0, 10);
  jc.total_remade   = parseInt(qtySummary?.total_remade   || 0, 10);
  // Remade replaces rejected pieces — capped so it never adds beyond the rejections
  jc.net_qty        = Math.max((parseInt(jc.qty, 10) || 0) - jc.total_rejected + Math.min(jc.total_remade, jc.total_rejected), 0);

  jc.assemblies = await db.all(`
    SELECT a.*, u.name as dispatched_by_name
    FROM job_card_assemblies a LEFT JOIN users u ON a.raw_material_dispatched_by = u.id
    WHERE a.job_card_id = $1 ORDER BY a.id
  `, [req.params.id]);

  jc.drawings = await db.all(`
    SELECT d.*, u.name as uploaded_by_name
    FROM drawings d LEFT JOIN users u ON d.uploaded_by = u.id
    WHERE d.job_card_id = $1 ORDER BY d.created_at DESC
  `, [req.params.id]);

  // The drawing this card is built to. It lives on the ORDER ITEM
  // (order_drawings), not on the job card — the card only carries the drawing
  // NUMBER. Approved copy first, newest otherwise.
  jc.item_drawing = jc.order_item_id ? await db.get(`
    SELECT id, file_path, original_name, drawing_status
      FROM order_drawings WHERE item_id = $1
     ORDER BY (drawing_status = 'approved') DESC, id DESC LIMIT 1
  `, [jc.order_item_id]) : null;

  jc.dispatch_docs = await db.all(`
    SELECT d.*, u.name as created_by_name
    FROM dispatch_documents d LEFT JOIN users u ON d.created_by = u.id
    WHERE d.job_card_id = $1 ORDER BY d.created_at DESC
  `, [req.params.id]);

  jc.activity = await db.all(`
    SELECT a.*, u.name as user_name
    FROM activity_log a LEFT JOIN users u ON a.created_by = u.id
    WHERE a.job_card_id = $1 ORDER BY a.created_at DESC
  `, [req.params.id]);

  jc.production_reports = await db.all(`
    SELECT pr.*, u.name as reported_by_name
    FROM production_daily_reports pr LEFT JOIN users u ON pr.reported_by = u.id
    WHERE pr.job_card_id = $1 ORDER BY pr.report_date DESC, pr.created_at DESC
  `, [req.params.id]);

  jc.package_photos = await db.all(`
    SELECT p.*, u.name as uploaded_by_name
    FROM package_photos p LEFT JOIN users u ON p.uploaded_by = u.id
    WHERE p.job_card_id = $1 ORDER BY p.created_at DESC
  `, [req.params.id]);

  const qcReport = await db.get(`
    SELECT q.*, u.name as created_by_name
    FROM qc_reports q LEFT JOIN users u ON q.created_by = u.id
    WHERE q.job_card_id = $1 ORDER BY q.created_at DESC LIMIT 1
  `, [req.params.id]);
  jc.qc_report = qcReport || null;

  res.json(jc);
});

// ── Job card draft ────────────────────────────────────────────────────────────
// Computes what the card WOULD say, and creates nothing. The owner reviews the
// draft and only then presses create, which goes through POST / below like any
// other card. Sending it back with overrides (cold zone, spool, wire draw)
// recomputes — so the review screen is a live calculator, not a preview.
router.get('/draft/questions', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const itemId = parseInt(req.query.order_item_id, 10);
  res.json(await draftQuestions(getDB(), itemId || 0));
});

router.post('/draft', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { order_item_id, ...answers } = req.body || {};
  if (!order_item_id) return res.status(400).json({ error: 'Order item is required' });
  const draft = await buildDraft(getDB(), parseInt(order_item_id, 10), answers);
  if (!draft.ok) return res.status(400).json(draft);
  res.json(draft);
});

// ── Generate the job card the app makes itself ───────────────────────────────
// Same draft the review screen shows, rendered to the page the shop floor
// reads, saved to storage, and attached to the cards it creates — so a
// generated card sits in the order exactly where an uploaded PDF used to.
//
// Creation still goes through the normal path below: this endpoint prepares the
// file and hands it over, so the 50-piece split, the numbering and the no-BOM
// gate all behave identically whether a card was generated or uploaded.

// A replacement order's job cards end in -RPL (owner, 8 Oct 2026).
async function rplNumbers(db, orderId, numbers) {
  const o = orderId ? await db.get('SELECT replacement_query_id, replacement_of_order_id FROM orders WHERE id=$1', [orderId]) : null;
  if (!o?.replacement_query_id && !o?.replacement_of_order_id) return numbers;
  return numbers.map(n => (/-RPL$/i.test(String(n)) ? n : `${n}-RPL`));
}

// The body of POST /generate, shared with the drawing agent (lib/drawings/
// agent.js), which makes its card through exactly this path inside its own
// transaction — `db` may be a transaction-bound db, and `log` writes the
// timeline entries with it. `body` is the request body as the Make Job Card
// form sends it. Returns { status, body } for the route to send.
async function generateJobCard(db, { body: reqBody, user, log = logActivity }) {
  const { order_item_id, ...answers } = reqBody || {};
  if (!order_item_id) return { status: 400, body: { error: 'Order item is required' } };

  const draft = await buildDraft(db, parseInt(order_item_id, 10), answers);
  if (!draft.ok) return { status: 400, body: draft };

  const item = await db.get('SELECT * FROM order_items WHERE id=$1', [parseInt(order_item_id, 10)]);

  // No BOM, no card — the same gate the upload path applies, checked here so a
  // generated card cannot slip past it.
  const bom = await db.get('SELECT COUNT(*)::int AS n FROM order_item_inventory WHERE order_item_id=$1', [item.id]);
  // A replacement from a customer query, or a 6 mm heater, may have no list (lib/bom.js bomOptional).
  const noBomOk = bomOptional(await db.get('SELECT replacement_query_id FROM orders WHERE id=$1', [item.order_id]), item);
  if (!bom.n && !noBomOk && !(user.role === 'owner' && String(reqBody.confirm_no_bom) === 'true')) {
    return { status: 400, body: {
      error: 'This item has no inventory BOM attached — no materials would ever be deducted for it. Ask design to attach the BOM on the order item first.',
      code: 'NO_BOM',
    } };
  }
  const reviewBlock = await bomReviewBlock(db, item);
  if (reviewBlock) return { status: 400, body: reviewBlock };

  const covered = await db.get(
    'SELECT COUNT(*)::int AS n, COALESCE(SUM(qty),0)::int AS covered FROM job_cards WHERE order_item_id=$1', [item.id]);
  if (covered.n > 0 && covered.covered >= (parseInt(item.quantity, 10) || 0)) {
    return { status: 409, body: { error: `This item is already covered by ${covered.n} job card(s) totalling ${covered.covered} of ${item.quantity} pcs` } };
  }

  const html = renderJobCard(withPinType(draft.card, draft.terminalGroup), draft.sheets, draft.provenance || []);
  const filename = `${Date.now()}-${String(item.drawing_number || item.product_code || `item-${item.id}`)
    .replace(/[^A-Za-z0-9._-]+/g, '-')}.html`;
  let storagePath;
  try {
    storagePath = await uploadToStorage('job-cards', filename, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8');
  } catch (e) {
    return { status: 502, body: { error: `Could not save the generated job card: ${e.message}` } };
  }

  // From here until the cards are in, a refusal or a failure takes the stored
  // card file away again — a 409 here used to leave it behind in storage
  // (review, 14 Nov 2026; on the hand route as well as the drawing agent's).
  const dropFile = () => deleteFromStorage(storagePath);
  const baseNo = String(item.drawing_number || item.product_code || `ITEM-${item.id}`).toUpperCase();
  const parts = draft.split.quantities;
  let taken;
  try { taken = await takenNumbersFor(db, baseNo); } catch (e) { await dropFile(); throw e; }
  let numbers;
  try {
    numbers = allocateCardNumbers(baseNo, Math.max(parts.length, 1), taken, { forceMarker: covered.n > 0 });
    numbers = await rplNumbers(db, item.order_id, numbers);
  } catch (e) {
    await dropFile();
    return { status: 409, body: { error: e.message } };
  }

  let created;
  try {
    created = await db.withTransaction(async (client) => {
      const out = [];
      for (let i = 0; i < numbers.length; i++) {
        // Each card keeps only its own sheet, so printing one never prints a
        // sibling's, and the numbers it was built from so it can be re-rendered.
        const spec = {
          input: { tubeMaterial: item.tube_material, tubeDiameterMm: item.tube_diameter,
                   wattage: item.wattage, voltage: item.voltage,
                   drawingNumber: item.drawing_number, productCode: item.product_code,
                   drawingTotalLengthIn: draft.drawingTotalLengthIn ?? answers.drawing_total_length_in,
                   coldZoneBigIn: answers.cold_zone_big_in, coldZoneSmallIn: answers.cold_zone_small_in,
                   wireDrawPctOverride: answers.wire_draw_pct_override,
                   tubeDrawPctOverride: draft.tubeDrawPctOverride,
                   elementsPerAssembly: answers.elements_per_assembly,
                   terminalPinBigIn: answers.terminal_pin_big_in,
                   terminalPinSmallIn: answers.terminal_pin_small_in,
                   // The group its terminal pins come from (owner, 26 Oct 2026).
                   terminalGroup: draft.terminalGroup,
                   // Elements of different lengths in one heater (owner, 22 Dec 2026).
                   ...(draft.elementLengths ? { elementLengths: draft.elementLengths } : {}) },
          sheet: { ...draft.sheets[i], cardNo: numbers[i] },
          provenance: draft.provenance,
          // The figures this card was built from, frozen. The card is
          // re-rendered on every view and reprint so layout fixes reach it, but
          // a later policy revision must never move the numbers on a card that
          // is already on the shopfloor — so they are stored, not recomputed.
          computed: draft.card,
          computedAt: new Date().toISOString(),
        };
        const { rows: ins } = await client.query(`
          INSERT INTO job_cards (job_card_no, order_id, file_path, file_name, original_name, qty, dispatch_date,
                                 notes, punching, drawing_no, product_name, uploaded_by, order_item_id, generated_spec)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [numbers[i], item.order_id, storagePath, filename, filename,
           parts[i], answers.dispatch_date, answers.notes || null,
           draft.head.punching, item.drawing_number || null, item.product_code || null,
           user.id, item.id, JSON.stringify(spec)]);
        out.push({ id: ins[0].id, job_card_no: numbers[i], qty: parts[i] });
      }
      return out;
    });
  } catch (e) {
    await dropFile();
    if (e.code === '23505') return { status: 409, body: { error: 'Could not allocate a job card number — please retry' } };
    throw e;
  }

  await db.run("UPDATE orders SET status='job_card_created' WHERE id=$1 AND status='approved'", [item.order_id]);
  for (const c of created) {
    await log(item.order_id, c.id, 'job_card_created',
      `Job Card ${c.job_card_no} generated by the app — ${c.qty} pcs`
      + (created.length > 1 ? ` (${describeSplit(parts)}, max ${MAX_CARD_QTY} per card)` : '')
      + (draft.card.gauge != null ? ` · ${draft.card.gauge} SWG @ ${(draft.card.wireDrawPct * 100).toFixed(1)}%` : ' · gauge left blank')
      + (draft.pins?.groupLabel ? ` · ${draft.pins.groupLabel} terminal pins` : ''),
      user.id);
  }

  return { status: 201, body: {
    id: created[0].id, job_card_no: created[0].job_card_no,
    split: created.length > 1, cards: created, file_path: storagePath,
    warnings: draft.card.warnings, notes: draft.notes,
  } };
}

router.post('/generate', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const r = await generateJobCard(getDB(), { body: req.body, user: req.user });
  res.status(r.status).json(r.body);
});

// Design's BOM check is compulsory (owner, 24 Sep 2026). It is enforced at
// drawing approval, but two cases never reach that: an order the owner has put
// on drawing-bypass, and any caller that posts straight to this endpoint — the
// drawing requirement itself is a browser-side condition, not a server one. So
// the same question is asked here, where the card is actually made.
async function bomReviewBlock(db, item) {
  if (!item || item.bom_review !== 'needed') return null;
  return {
    error: `Design has not confirmed the inventory on ${item.drawing_number || item.product_code || 'this item'} yet — a reused BOM has to be checked before a card is made. ${item.bom_review_reason || ''}`.trim(),
    code: 'BOM_REVIEW_REQUIRED', order_item_id: item.id,
  };
}

// A generated card is re-rendered on every view and every reprint, so the
// LAYOUT stays live and a fix reaches cards already made. The FIGURES must not:
// once a card is on the shopfloor, a later policy revision (a tube draw rate, a
// wire draw band) must never change what that card says. So generation freezes
// the engine's output into the spec and this reads it back. buildJobCard is the
// fallback only for specs written before the freeze existed.
function cardFromSpec(spec) {
  if (spec && spec.computed && spec.computed.ok) return spec.computed;
  const E = require('../lib/jobCardEngine');
  return spec?.input?.elementLengths ? E.buildMultiLengthCard(spec.input) : E.buildJobCard(spec.input);
}

// ── Terminal pins of ONE job card (owner, 6 Oct 2026; lib/terminals.js) ──────
// Rows are seeded from the item's list the first time they are read. The read
// also runs the stock check, so opening the card is enough for the owner and
// Design / QC to hear about a short pin.
const terminalsPayload = (state, req) => ({
  rows: state.rows,
  list: state.lines.map(l => ({ inventory_item_id: l.inventory_item_id, item_code: l.item_code, name: l.name,
    name_gu: l.name_gu, unit: l.unit, qty: Number(l.qty), rework_qty: Number(l.rework_qty) || 0, share: l.share,
    rework_share: l.rework_share || 0, rework_deducted: Number(l.rework_deducted) || 0 })),
  short: state.short,
  short_at: state.short_at || null,
  ok: state.ok,
  held: state.held,
  unset: !!state.unset, missing: state.missing || [], from: state.from || null,
  pin_group: state.pin_group || null, pin_group_label: state.pin_group_label || null,
  last_stage_taken_at: state.last_stage_taken_at || null,
  pins_taken_at: state.pins_taken_at || null,
  editable: terminals.EDIT_ROLES.includes(req.user.role) && !!state.pickable && !state.last_stage_taken_at && !state.pins_taken_at && !state.no_terminals,
  can_ok: terminals.OK_ROLES.includes(req.user.role),
  // App-picked pins stock cannot cover: the rework bin may give them, with the
  // owner's or Design / QC's approval (owner, 9 Oct 2026).
  can_use_bin: terminals.OK_ROLES.includes(req.user.role) && (state.short || []).some(s => s.bin_offer > 0),
  no_terminals: !!state.no_terminals,
});

router.get('/:id/terminals', authenticate, authorize('production', 'design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const jc = await db.get(
    'SELECT jc.*, o.order_type FROM job_cards jc JOIN orders o ON o.id = jc.order_id WHERE jc.id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  const state = await terminals.checkTerminals(db, jc);
  state.no_terminals = terminals.noTerminals(jc) || !!state.no_terminals;
  if (state.ok) {
    const u = await db.get('SELECT name FROM users WHERE id=$1', [state.ok.by]);
    state.ok.by_name = u?.name || null;
  }
  res.json(terminalsPayload(state, req));
});

// Body: { rows: [{ inventory_item_id, qty }] } (a bare array is accepted too).
router.put('/:id/terminals', authenticate, authorize('design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  const rows = Array.isArray(req.body) ? req.body : req.body?.rows;
  try {
    const state = await terminals.saveTerminals(db, jc, rows, req.user);
    res.json({ message: 'Terminal pins saved', ...terminalsPayload(state, req) });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[terminals] save failed:', e);
    res.status(500).json({ error: 'Could not save the terminal pins' });
  }
});

// The owner or Design / QC releasing a slip held for a short pin. Body: { note }.
router.post('/:id/terminals/ok', authenticate, authorize(...terminals.OK_ROLES), async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  try {
    const state = await terminals.okTerminals(db, jc, req.user, req.body?.note);
    if (state.ok) state.ok.by_name = state.already ? (await db.get('SELECT name FROM users WHERE id=$1', [state.ok.by]))?.name || null : req.user.name;
    res.json({ message: state.already ? 'Already OK\'d — the slip is released' : 'OK recorded — the slip is released', ...terminalsPayload(state, req) });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[terminals] ok failed:', e);
    res.status(500).json({ error: 'Could not record the OK' });
  }
});

// The owner or Design / QC approving the rework bin for pins stock cannot cover.
router.post('/:id/terminals/use-bin', authenticate, authorize(...terminals.OK_ROLES), async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  try {
    const state = await terminals.useReworkBin(db, jc, req.user);
    res.json({ message: 'Rework bin approved', ...terminalsPayload(state, req) });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[terminals] use-bin failed:', e);
    res.status(500).json({ error: 'Could not record the approval' });
  }
});

// ── Material slip for ONE job card ───────────────────────────────────────────
// The slip is the store's issue document and it travels with a card, so it
// carries that card's share of the item's BOM — never the whole item's, which
// would have the store issue double against a card that builds half.
//
// Recording the print is the point of doing this server-side: a browser cannot
// be stopped from printing a page twice, so the first print comes out clean and
// every one after it is stamped REPRINT with the date and who printed it.
//
// Terminal pins (owner, 6 Oct 2026): the slip's pin rows are the CARD's own
// (lib/terminals.js) — exact for this card, not apportioned — and the list's
// 'Terminal Pin' lines are left out of the apportioned part. A pin short of
// stock holds the slip (409 TERMINALS_SHORT, no print logged) until the owner
// or Design / QC presses OK.
router.post('/:id/slip', authenticate, authorize('production', 'design', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const jc = await db.get(
    `SELECT jc.*, o.order_code, o.order_type, c.customer_code, o.replacement_query_id AS order_replacement_query_id
       FROM job_cards jc JOIN orders o ON o.id = jc.order_id
       LEFT JOIN customers c ON c.id = o.customer_id
      WHERE jc.id=$1`, [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });

  const itemId = await resolveJobCardItemId(db, jc);
  if (!itemId) return res.status(400).json({ error: 'This job card is not linked to an order item, so it has no BOM to issue against' });
  const item = await db.get('SELECT * FROM order_items WHERE id=$1', [itemId]);

  const allLines = await db.all(
    `SELECT ii.item_code, ii.name, ii.name_gu, ii.unit, TRIM(ii.category) AS category, oii.qty, COALESCE(oii.rework_qty,0) AS rework_qty
       FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
      WHERE oii.order_item_id=$1 ORDER BY ii.category, ii.item_code`, [itemId]);
  // A replacement from a customer query may have no list (lib/bom.js
  // bomOptional): its slip still prints — the card and its terminal pins.
  // (jc.replacement_query_id is the CARD's own, older column — the order's is read.)
  if (!allLines.length && !bomOptional({ replacement_query_id: jc.order_replacement_query_id }, item)) {
    return res.status(400).json({ error: 'This item has no inventory BOM attached — nothing to issue' });
  }

  // The card's own terminal pins; a finished-goods card has none (its pins
  // are inside the heater) and its slip is exactly as before.
  let terminalRows = [];
  let lines = allLines;
  if (!terminals.noTerminals(jc)) {
    let state;
    try { state = await terminals.checkTerminals(db, jc); }
    catch (e) {
      console.error('[slip] terminal check failed:', e.message);
      return res.status(500).json({ error: `Could not check the terminal pins: ${e.message}` });
    }
    if (state.unset || state.missing?.length) {
      // Pins not set (owner, 8 Oct 2026): design chooses them — no OK releases this.
      return res.status(409).json({
        code: 'TERMINALS_UNSET', missing: state.missing || [], can_ok: false,
        // A pin the card names comes first: an app-made card whose group has
        // neither pin has no rows either, but it is not an uploaded card.
        error: state.missing?.length
          ? `Slip held — the job card asks for ${state.missing.join(', ')}, which has no inventory item. Design must choose the pin in Change pins.`
          : 'Slip held — no terminal pins are set for this job card (an uploaded job card names none). Design must choose them in Change pins.',
      });
    }
    if (state.held) {
      return res.status(409).json({
        code: 'TERMINALS_SHORT', short: state.short,
        can_ok: terminals.OK_ROLES.includes(req.user.role),
        can_use_bin: terminals.OK_ROLES.includes(req.user.role) && state.short.some(s => s.bin_offer > 0),
        error: `Slip held — ${state.short.map(s => `pin ${s.item_code} short (need ${s.need}, stock ${s.stock_for_card ?? s.stock}${s.bin_offer > 0 ? `, rework bin can give ${s.bin_offer}` : ''})`).join('; ')}. The owner or Design / QC must ${state.short.some(s => s.bin_offer > 0) ? 'approve the rework bin or ' : ''}press OK.`,
      });
    }
    if (state.rows.length) {
      lines = allLines.filter(l => !terminals.isTerminalCategory(l.category));
      terminalRows = state.rows.map(r => {
        // The part the rework bin covers prints as its own REWORK row: the
        // list's rework portion on the item's last cards only (owner, 9 Oct
        // 2026), or pins marked / approved from the bin — never more than the row.
        const line = state.lines.find(l => l.inventory_item_id === r.inventory_item_id);
        const rw = line && Number(line.rework_qty) > 0 ? Math.min(r.qty, Number(line.rework_share) || 0)
          : Math.min(r.qty, Math.round(Number(r.from_rework) || 0));
        return { inventory_item_id: r.inventory_item_id, item_code: r.item_code, name: r.name, name_gu: r.name_gu,
                 unit: r.unit, qty: r.qty, rework_qty: rw, source: r.source, current_stock: r.current_stock };
      });
    }
  }

  // Every card of the item, so a line can be apportioned the same way each
  // time: the shares always add back up to exactly the BOM figure.
  const siblings = await db.all(
    'SELECT id, qty FROM job_cards WHERE order_item_id=$1 ORDER BY job_card_no', [itemId]);
  const quantities = siblings.map(s => Number(s.qty) || 0);
  const mine = siblings.findIndex(s => s.id === jc.id);

  const prior = await db.get('SELECT COUNT(*)::int AS n FROM material_slip_prints WHERE job_card_id=$1', [jc.id]);
  await db.insert('INSERT INTO material_slip_prints (job_card_id, printed_by) VALUES ($1,$2)', [jc.id, req.user.id]);
  const printNo = prior.n + 1;
  if (printNo > 1) {
    await logActivity(jc.order_id, jc.id, 'slip_reprinted',
      `Material slip for ${jc.job_card_no} reprinted (copy ${printNo}) by ${req.user.name}`, req.user.id);
  }

  // A generated card can be re-rendered, so its sheet comes back with the slip
  // and the two print as ONE job. An uploaded PDF cannot have a page added to
  // it, so that one still opens in its own tab alongside.
  let card = null;
  if (jc.generated_spec) {
    try {
      const spec = typeof jc.generated_spec === 'string' ? JSON.parse(jc.generated_spec) : jc.generated_spec;
      const built = cardFromSpec(spec);
      if (built.ok) {
        const parts_ = renderParts(withPinType(built, spec.input?.terminalGroup), [spec.sheet], spec.provenance || []);
        card = { styles: parts_.styles, fontLink: parts_.fontLink, fitScript: parts_.fitScript, sheets: parts_.sheets, title: parts_.title };
      }
    } catch (e) { console.error('[slip] could not re-render card:', e.message); }
  }
  // A Finished Goods card is the HTML sheet saved when it was made
  // (lib/fgCardRender.js): read back as saved, it prints with the slip as one
  // job too (owner, 2 Nov 2026). An older uploaded FG card falls through to
  // opening in its own tab, as an uploaded production card does.
  if (!card && jc.is_fg && /\.html?$/i.test(jc.file_path || '')) {
    try {
      card = require('../lib/fgCardRender').fgCardForPrint((await downloadFromStorage(jc.file_path)).toString('utf8'));
    } catch (e) { console.error('[slip] could not read the Finished Goods card:', e.message); }
  }

  res.json({
    printNo, isReprint: printNo > 1,
    printedBy: req.user.name,
    card,
    jobCard: { id: jc.id, job_card_no: jc.job_card_no, qty: jc.qty, drawing_no: jc.drawing_no, punching: jc.punching },
    order: { order_code: jc.order_code, customer_code: jc.customer_code },
    item: { id: item.id, quantity: item.quantity, drawing_number: item.drawing_number,
            product_code: item.product_code, remark: item.remark },
    cardIndex: mine < 0 ? 0 : mine, cardCount: siblings.length, quantities,
    lines,
    // The card's own pins, exact for this card — printed as they are, not
    // apportioned. Empty on a finished-goods card (its pins stay in `lines`).
    terminals: terminalRows,
  });
});

// ── View a job card ──────────────────────────────────────────────────────────
// Re-renders a generated card from its spec rather than serving the file saved
// when it was made. Three reasons: the stored file is a snapshot of whatever
// the layout was that day, /uploads caches for 24h so a fix does not reach a
// browser that already fetched it, and the card that prints and the card that
// is viewed should be the same document. Cards with no spec (uploaded PDFs,
// anything made before generation existed) fall through to the stored file.
router.get('/:id/view', authenticate, async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT id, job_card_no, file_path, generated_spec FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).send('Job card not found');

  if (jc.generated_spec) {
    try {
      const spec = typeof jc.generated_spec === 'string' ? JSON.parse(jc.generated_spec) : jc.generated_spec;
      const built = cardFromSpec(spec);
      if (built.ok) {
        res.set('Content-Type', 'text/html; charset=utf-8');
        // Never cached: this is rendered fresh so a layout fix shows up at once.
        res.set('Cache-Control', 'no-store');
        return res.send(renderJobCard(withPinType(built, spec.input?.terminalGroup), [spec.sheet], spec.provenance || []));
      }
      console.error(`[view] ${jc.job_card_no} could not be rebuilt: ${built.error}`);
    } catch (e) { console.error('[view] re-render failed:', e.message); }
  }

  if (!jc.file_path) return res.status(404).send('This job card has no file');
  res.redirect(`/uploads/${jc.file_path}`);
});

// ── POST create job card ──────────────────────────────────────────────────────
router.post('/', authenticate, authorize('admin', 'owner'), ...uploadJobCard, async (req, res) => {
  const { job_card_no, order_id, qty, dispatch_date, notes, punching, drawing_no, product_name, order_item_id } = req.body;
  if (!job_card_no || !order_id || !dispatch_date) {
    return res.status(400).json({ error: 'Job card number, order, and dispatch date are required' });
  }
  if (!punching) {
    return res.status(400).json({ error: 'Punching value is required' });
  }

  const db = getDB();
  const baseNo = job_card_no.toUpperCase();

  // Link this job card to the SPECIFIC order item it produces so its inventory
  // deducts at that item's QC / dispatch. Always prefer the item the user picked
  // in the modal (order_item_id); only fall back to a drawing-number match for
  // legacy/other callers that don't send it. Matching by drawing number alone is
  // wrong when two items on the order share the same drawing number — it would
  // link every such card to the first item and leave the others unfulfilled.
  let orderItemId = null;
  if (order_item_id) {
    const oi = await db.get(
      'SELECT id FROM order_items WHERE id=$1 AND order_id=$2',
      [parseInt(order_item_id, 10), parseInt(order_id, 10)]
    );
    orderItemId = oi?.id || null;
  }
  if (!orderItemId && drawing_no) {
    const oi = await db.get(
      'SELECT id FROM order_items WHERE order_id=$1 AND drawing_number=$2 ORDER BY id LIMIT 1',
      [parseInt(order_id, 10), drawing_no]
    );
    orderItemId = oi?.id || null;
  }

  // No BOM, no job card: every deduction mechanism reads order_item_inventory,
  // so an item with zero lines builds heaters that never consume stock (11 such
  // items slipped through by Aug 2026). The owner can consciously bypass.
  if (orderItemId) {
    const bom = await db.get('SELECT COUNT(*)::int AS n FROM order_item_inventory WHERE order_item_id=$1', [orderItemId]);
    // A replacement from a customer query, or a 6 mm heater, may have no list (lib/bom.js bomOptional).
    const noBomOk = bomOptional(await db.get('SELECT replacement_query_id FROM orders WHERE id=$1', [parseInt(order_id, 10)]))
      || await itemTakesNoInventory(db, orderItemId);
    if (!bom.n && !noBomOk && !(req.user.role === 'owner' && String(req.body.confirm_no_bom) === 'true')) {
      return res.status(400).json({
        error: 'This item has no inventory BOM attached — no materials would ever be deducted for it. Ask design to attach the BOM on the order item first.',
        code: 'NO_BOM',
      });
    }
    const itemRow = await db.get(
      'SELECT id, bom_review, bom_review_reason, drawing_number, product_code FROM order_items WHERE id=$1', [orderItemId]);
    const reviewBlock = await bomReviewBlock(db, itemRow);
    if (reviewBlock) return res.status(400).json(reviewBlock);
  }

  // Cards cover an item's quantity between them, so the guard counts pieces
  // rather than cards: block only once the item is fully covered. Existence
  // alone used to block, which meant deleting one card of a split left the item
  // stuck short of its quantity for good — and an item whose only card was
  // deleted could never get another.
  let coveredQty = 0, existingCards = 0;
  if (orderItemId) {
    const cov = await db.get(
      'SELECT COUNT(*)::int AS n, COALESCE(SUM(qty), 0)::int AS covered FROM job_cards WHERE order_item_id=$1',
      [orderItemId]);
    coveredQty = cov.covered; existingCards = cov.n;
    const itemRow = await db.get('SELECT quantity FROM order_items WHERE id=$1', [orderItemId]);
    const itemQty = parseInt(itemRow?.quantity, 10) || 0;
    if (existingCards > 0 && coveredQty >= itemQty) {
      return res.status(409).json({
        error: `This item is already covered by ${existingCards} job card${existingCards > 1 ? 's' : ''} totalling ${coveredQty} of ${itemQty} pcs`,
      });
    }
  }

  // A card never runs more than MAX_CARD_QTY, so an item for 100 becomes two
  // cards of 50 that the floor picks up, finishes and dispatches separately.
  // The quantity falls back to the item's own when the form leaves it blank —
  // without a number there is nothing to split, and a card with no quantity
  // cannot prorate its BOM either.
  // Default to what is still UNCOVERED, not the whole item — topping a batch
  // back up should make cards for the missing pieces, not a second full set.
  let cardQty = parseInt(qty, 10);
  if (!(cardQty > 0) && orderItemId) {
    const oi = await db.get('SELECT quantity FROM order_items WHERE id=$1', [orderItemId]);
    cardQty = (parseInt(oi?.quantity, 10) || 0) - coveredQty;
  }
  const parts = cardQty > 0 ? splitQuantity(cardQty) : [];

  // Numbering is gap-safe and shares this space with the `-P1` partial-split and
  // `-FG` inventory schemes, so ask for the whole batch at once. If a concurrent
  // upload takes one of the numbers between the read and the write, recompute
  // the whole batch and try again rather than failing the planner's click.
  let created;
  for (let attempt = 0; ; attempt++) {
    const taken = await takenNumbersFor(db, baseNo);
    let numbers;
    try {
      // Keep the -S scheme if this item already has split cards, so a top-up
      // card sits with its siblings instead of taking the bare base name.
      numbers = allocateCardNumbers(baseNo, Math.max(parts.length, 1), taken,
        { forceMarker: existingCards > 0 });
      numbers = await rplNumbers(db, parseInt(order_id, 10), numbers);
    } catch (e) {
      return res.status(409).json({ error: e.message });
    }

    const rows = numbers.map((no, i) => ({ no, qty: parts[i] != null ? parts[i] : (cardQty > 0 ? cardQty : null) }));

    try {
      created = await db.withTransaction(async (client) => {
        const out = [];
        for (const row of rows) {
          const { rows: ins } = await client.query(`
            INSERT INTO job_cards (job_card_no, order_id, file_path, file_name, original_name, qty, dispatch_date, notes, punching, drawing_no, product_name, uploaded_by, order_item_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id
          `, [
            row.no, parseInt(order_id, 10),
            req.file?.storagePath || null, req.file?.filename || null, req.file?.originalname || null,
            row.qty, dispatch_date, notes || null,
            punching || null, drawing_no || null, product_name || null,
            req.user.id, orderItemId,
          ]);
          out.push({ id: ins[0].id, job_card_no: row.no, qty: row.qty });
        }
        return out;
      });
      break;
    } catch (e) {
      if (e.code === '23505' && attempt < 5) continue;
      if (e.code === '23505') return res.status(409).json({ error: 'Could not allocate a job card number — please retry' });
      throw e;
    }
  }

  const split = created.length > 1;
  for (const c of created) {
    await logActivity(order_id, c.id, 'job_card_created',
      split ? `Job Card ${c.job_card_no} created — ${c.qty} of ${cardQty} pcs (${describeSplit(parts)}, max ${MAX_CARD_QTY} per card)`
            : `Job Card ${c.job_card_no} uploaded`,
      req.user.id);
  }

  await db.run("UPDATE orders SET status='job_card_created' WHERE id=$1 AND status='approved'", [order_id]);
  // id / job_card_no stay on the response as the first card, so any caller that
  // only ever read those keeps working.
  res.status(201).json({ id: created[0].id, job_card_no: created[0].job_card_no, split, cards: created });
});

// ── PUT update job card metadata ──────────────────────────────────────────────
router.put('/:id', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const { job_card_no, qty, dispatch_date, notes, punching, drawing_no, product_name } = req.body;
  await getDB().run(`
    UPDATE job_cards SET job_card_no=$1, qty=$2, dispatch_date=$3, notes=$4, punching=$5, drawing_no=$6, product_name=$7 WHERE id=$8
  `, [job_card_no, qty || null, dispatch_date, notes || null,
    punching || null, drawing_no || null, product_name || null, req.params.id]);
  res.json({ message: 'Updated' });
});

// ── DELETE job card ───────────────────────────────────────────────────────────
router.delete('/:id', authenticate, authorize('admin', 'owner'), async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Not found' });

  // Three things a card can carry that make deleting it wrong, each said
  // plainly. Before this the route cascaded a fixed list and let any other
  // foreign key throw — the owner saw "Failed to delete" and nothing else.
  const fg = await db.get('SELECT COUNT(*)::int AS n, COALESCE(SUM(qty_available),0)::float AS avail FROM finished_goods WHERE job_card_id=$1', [jc.id]);
  if (fg.n > 0) {
    return res.status(400).json({ error: `Cannot delete ${jc.job_card_no}: ${fg.avail} pcs of it are booked in Finished Goods stock. Take the stock out first.` });
  }
  const cq = await db.get('SELECT query_no FROM customer_queries WHERE job_card_id=$1 ORDER BY id DESC LIMIT 1', [jc.id]);
  if (cq) {
    return res.status(400).json({ error: `Cannot delete ${jc.job_card_no}: customer query ${cq.query_no} is raised against it.` });
  }
  const kids = await db.all(
    `SELECT job_card_no FROM job_cards WHERE parent_job_card_id=$1
      UNION SELECT c.job_card_no FROM job_card_split_requests r JOIN job_cards c ON c.id=r.child_job_card_id WHERE r.job_card_id=$1`, [jc.id]);
  if (kids.length) {
    return res.status(400).json({ error: `Cannot delete ${jc.job_card_no}: it was split into ${kids.map(k => k.job_card_no).join(', ')}. Delete those first.` });
  }

  // A card that IS a split child is pointed at by the request that made it.
  // Release the pointer and keep the request: the split happened and its
  // reason is history; only the card is going.
  await db.run('UPDATE job_card_split_requests SET child_job_card_id=NULL WHERE child_job_card_id=$1', [jc.id]);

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

  // Every card of a split shares one uploaded PDF, so deleting one card must
  // not take the file its siblings still render a View button for.
  if (jc.file_path) {
    const shared = await db.get('SELECT 1 AS x FROM job_cards WHERE file_path=$1 AND id<>$2 LIMIT 1',
      [jc.file_path, jc.id]);
    if (!shared) await deleteFromStorage(jc.file_path);
  }
  try {
    await db.run('DELETE FROM job_cards WHERE id=$1', [req.params.id]);
  } catch (e) {
    if (e.code === '23503') {
      return res.status(400).json({ error: `Cannot delete ${jc.job_card_no}: another record still refers to it (${e.table || e.constraint}).` });
    }
    throw e;
  }
  await logActivity(jc.order_id, null, 'job_card_deleted',
    `Job card ${jc.job_card_no} deleted (qty ${jc.qty}, was ${String(jc.status || '').replace(/_/g, ' ')})${jc.parent_job_card_id ? ' — was a split child' : ''}`, req.user.id);
  res.json({ message: 'Deleted' });
});

// ── PUT update status ─────────────────────────────────────────────────────────
// Product QC and Inventory QC are both compulsory (owner, 6 Oct 2026): the
// statuses they grant — and dispatch — can only be reached through them.
const QC_ONLY_STATUSES = ['inventory_qc', 'qc_approved', 'dispatched', 'completed', 'resolved_dispatched', 'repaired_dispatched', 'rejected', 'scrapped'];
const HAND_SET_STATUSES = ['pending', 'in_progress', 'on_hold', 'qc_pending'];

router.put('/:id/status', authenticate, authorize('admin', 'owner', 'production'), async (req, res) => {
  const { status } = req.body;
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  if (QC_ONLY_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'That status is set by Product QC, Inventory QC or Dispatch — both QCs are compulsory and cannot be skipped by hand.' });
  }
  if (!HAND_SET_STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status "${status}" cannot be set by hand.` });
  }

  // Prevent changing away from on_hold if pending holds exist — must use proper approve flow
  if (jc.status === 'on_hold' && status !== 'on_hold') {
    const pendingHold = await db.get(
      "SELECT id FROM job_card_holds WHERE job_card_id=$1 AND status='pending' LIMIT 1",
      [req.params.id]
    );
    if (pendingHold) {
      return res.status(400).json({
        error: 'Cannot change status — job card has a pending hold. Use "Approve to Resume" to clear the hold first.',
        code: 'PENDING_HOLD'
      });
    }
  }

  await db.run('UPDATE job_cards SET status=$1 WHERE id=$2', [status, req.params.id]);
  await logActivity(jc.order_id, jc.id, 'status_changed', `Job card ${jc.job_card_no} → ${status}`, req.user.id);
  res.json({ message: 'Updated' });
});

// ── POST pick a job card for today ────────────────────────────────────────────
router.post('/:id/pick', authenticate, authorize('production', 'owner', 'admin'), async (req, res) => {
  try {
    await getDB().run(`
      INSERT INTO production_day_picks (pick_date, job_card_id, picked_by) VALUES ($1,$2,$3)
    `, [TODAY(), req.params.id, req.user.id]);
    res.status(201).json({ message: 'Picked for today' });
  } catch (e) {
    if (e.code === '23505') return res.json({ message: 'Already picked' });
    throw e;
  }
});

// ── DELETE unpick (removes all picks for this card across all dates) ──────────
router.delete('/:id/pick', authenticate, authorize('production', 'owner', 'admin'), async (req, res) => {
  await getDB().run(
    'DELETE FROM production_day_picks WHERE job_card_id=$1',
    [req.params.id]
  );
  res.json({ message: 'Unpicked' });
});

// ── POST daily report ─────────────────────────────────────────────────────────
router.post('/:id/daily-report', authenticate, authorize('production', 'owner', 'admin'), async (req, res) => {
  const { qty_completed, qty_rejected, rejection_reason, notes } = req.body;
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Not found' });

  const r = await db.insert(`
    INSERT INTO production_daily_reports
      (report_date, job_card_id, qty_completed, qty_rejected, rejection_reason, notes, reported_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
  `, [TODAY(), req.params.id, qty_completed || 0, qty_rejected || 0, rejection_reason || null, notes || null, req.user.id]);

  if (jc.status === 'pending') {
    await db.run("UPDATE job_cards SET status='in_progress' WHERE id=$1", [req.params.id]);
  }

  await logActivity(jc.order_id, jc.id, 'production_report',
    `Daily report for ${jc.job_card_no}: ${qty_completed || 0} done, ${qty_rejected || 0} rejected`, req.user.id);
  res.status(201).json({ id: r.lastInsertRowid });
});

// ── Helper: recompute ORDER status from all its job cards ─────────────────────
// Priority (highest wins):
//   dispatched   → all job cards dispatched
//   qc_approved  → any card qc_approved (and not all dispatched)
//   qc_pending   → any card qc_pending (or waiting for Inventory QC)
//   in_progress  → any card in_progress or on_hold
//   job_card_created → otherwise (cards exist but none started)
async function syncOrderStatus(db, orderId, userId) {
  // A card closed as Rejected (every piece failed, Inventory QC done — owner,
  // 7 Oct 2026) is out of the order's reckoning: it never dispatches, so it
  // must not hold the order open, and it is not "done" either — the owner
  // decides what happens to those pieces. With only rejected cards left the
  // order keeps the status it has.
  const live = (await db.all(
    'SELECT status, qc_route, qc_dispatch_qty FROM job_cards WHERE order_id=$1', [orderId]))
    .filter(c => c.status !== 'rejected' && c.status !== 'scrapped');   // a scrapped return is out of it too
  if (!live.length) return;
  // Made wrongly and replaced by a new order (owner, 9 Oct 2026): when every
  // card is, the order is Replaced; otherwise those cards are out of it too.
  const allReplaced = live.every(c => c.status === 'replaced');
  const cards = allReplaced ? live : live.filter(c => c.status !== 'replaced');
  if (!cards.length) return;

  const statuses = cards.map(c => c.status);
  let newOrderStatus;

  // A card whose whole quantity went into Finished Goods stock is finished —
  // nothing will ever dispatch it — but it stays 'qc_approved' because the
  // inventory settle keys off that state. Treat it as done here.
  const toFg = (c) => c.status === 'qc_approved' && c.qc_route === 'finished_goods'
    && (Number(c.qc_dispatch_qty) || 0) === 0;

  // A resolved query ends at 'resolved_dispatched' and a repaired return at
  // 'repaired_dispatched' — both are out the door, same as 'dispatched'.
  const DISPATCHED = ['dispatched', 'resolved_dispatched', 'repaired_dispatched'];
  const done = (c) => DISPATCHED.includes(c.status) || toFg(c);
  const nonDispatched = cards.filter(c => !done(c)).map(c => c.status);

  // Genuinely out the door, as against parked in Finished Goods stock.
  const shipped = (c) => DISPATCHED.includes(c.status);

  if (allReplaced) {
    newOrderStatus = 'replaced';
  } else if (cards.every(done)) {
    // All finished. If any of it went to stock rather than out the door, say
    // so plainly instead of calling it dispatched.
    newOrderStatus = cards.some(toFg) ? 'in_finished_goods' : 'dispatched';
  } else if (cards.some(shipped)) {
    // Some cards have shipped and some have not. This outranks the states
    // below because "half of it has left the building" is the most useful
    // thing to know about the order, and because the order must stay OPEN —
    // its balance is still owed and its remaining pieces may still need
    // plating. Cards sitting in Finished Goods do not count as shipped, so an
    // order part-made to stock still reports where its production has reached.
    newOrderStatus = 'partially_dispatched';
  } else if (nonDispatched.length > 0 && nonDispatched.every(s => s === 'qc_approved')) {
    // All remaining (non-dispatched) cards must be qc_approved
    newOrderStatus = 'qc_approved';
  } else if (statuses.some(s => s === 'qc_pending' || s === 'inventory_qc')) {
    // A card past Product QC but waiting for Inventory QC is still in QC as
    // far as the order is concerned — no separate order status for it.
    newOrderStatus = 'qc_pending';
  } else if (statuses.some(s => s === 'in_progress' || s === 'on_hold')) {
    newOrderStatus = 'in_progress';
  } else {
    newOrderStatus = 'job_card_created';
  }

  const order = await db.get('SELECT status FROM orders WHERE id=$1', [orderId]);
  if (!order || order.status === newOrderStatus) return;

  // Don't overwrite terminal/upstream statuses or active query statuses
  const locked = ['pending_approval', 'approved', 'rejected', 'customer_query', 'product_return', 'resolved_dispatched'];
  // 'in_finished_goods' is terminal too, but must still yield if a card later
  // gets dispatched (e.g. stock pulled back out), so it is not locked here.
  if (locked.includes(order.status)) return;

  await db.run('UPDATE orders SET status=$1 WHERE id=$2', [newOrderStatus, orderId]);
  await logActivity(orderId, null, 'status_changed',
    `Order status updated to ${newOrderStatus.replace(/_/g, ' ')}`, userId);
}

// ── Helper: recompute job card status + current_stage, then sync order ────────
async function updateJobCardAfterStageChange(db, jobCardId, userId) {
  // Linear progress only — exclude out-of-sequence optional stages (30+, e.g. Kharoch)
  // so completing them doesn't freeze current_stage at the top.
  const maxRow = await db.get(
    'SELECT MAX(stage_no) as m FROM production_checklist WHERE job_card_id=$1 AND done=1 AND stage_no < 30',
    [jobCardId]
  );
  const maxStage = maxRow?.m || 0;

  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
  if (!jc) return;

  // Stage 29 = Dispatch (triggers QC); FG inventory cards trigger QC at stage 4 (Ready).
  const readyStageNo = jc.is_fg ? 4 : 29;
  const readyDone = (await db.get(
    'SELECT done FROM production_checklist WHERE job_card_id=$1 AND stage_no=$2',
    [jobCardId, readyStageNo]
  ))?.done;

  let newStatus;
  if (jc.status === 'on_hold')     newStatus = 'on_hold';     // preserve hold — owner must approve
  else if (jc.status === 'qc_approved') newStatus = 'qc_approved'; // preserve QC approval
  else if (jc.status === 'inventory_qc') newStatus = 'inventory_qc'; // Product QC passed — waiting for Inventory QC
  else if (jc.status === 'rejected')     newStatus = 'rejected';     // closed — every piece rejected
  else if (jc.status === 'scrapped')     newStatus = 'scrapped';     // a returned heater, scrapped
  else if (readyDone)              newStatus = 'qc_pending';  // ready → awaiting QC
  else if (maxStage)               newStatus = 'in_progress';
  else                             newStatus = 'pending';

  await db.run('UPDATE job_cards SET current_stage=$1, status=$2 WHERE id=$3', [maxStage, newStatus, jobCardId]);

  if (newStatus !== jc.status) {
    await logActivity(jc.order_id, jobCardId, 'status_changed',
      `Job card ${jc.job_card_no} → ${newStatus.replace(/_/g, ' ')}`, userId);
  }

  // Always sync the parent order status
  await syncOrderStatus(db, jc.order_id, userId);
}

// ── Helper: check cumulative rejections across an ORDER ITEM ─────────────────
// 3 or more pieces rejected in total → a CAPA report is required: every card of
// that item still in production goes on hold and a capa_reports row is opened
// against the card that tripped it. Work resumes only when the OWNER approves
// the completed CAPA (routes/capa.js — approval releases the whole family).
// This supersedes the old stage_no=0 cumulative hold, whose watermark semantics
// carry over: an approved CAPA at total N only re-triggers when N is exceeded.
//
// The count is ITEM-WIDE, not per card. An item over 50 pieces runs as several
// cards, and counting each alone gave every card its own allowance of 3 — two
// rejections on each of two cards is four on the item with nothing stopping it,
// where the same item as one card would have tripped at three. Cards with no
// order_item_id (legacy, replacements) count alone, as they always did.
async function checkCumulativeRejections(db, jobCardId, userId) {
  const jcRow = await db.get('SELECT status, order_item_id FROM job_cards WHERE id=$1', [jobCardId]);
  if (!jcRow || jcRow.status === 'on_hold') return; // already on hold, skip

  const family = jcRow.order_item_id
    ? (await db.all('SELECT id FROM job_cards WHERE order_item_id=$1', [jcRow.order_item_id])).map(r => r.id)
    : [jobCardId];

  const totRow = await db.get(
    'SELECT COALESCE(SUM(rejection_qty), 0) AS total FROM production_checklist WHERE job_card_id = ANY($1)',
    [family]
  );
  const total = parseInt(totRow?.total || 0, 10);
  if (total < 3) return; // owner's rule: 3 or more rejected pieces → CAPA

  const { ensureCapa } = require('./capa');
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
  const capaId = await ensureCapa(db, {
    jobCardId, orderId: jc?.order_id, triggerType: 'rejections', triggerTotal: total, userId,
  });
  if (!capaId) return; // active CAPA already covers it, or approved watermark not exceeded

  // Hold the whole family. The siblings share a drawing, tooling and operator,
  // so a cause found on one almost certainly applies to the rest — letting them
  // run means building more of the same defect while the cause is unknown.
  // Cards already dispatched or QC-approved are past production and left alone,
  // and so is a card waiting for Inventory QC (its Product QC has passed).
  const held = await db.all(
    `UPDATE job_cards SET status='on_hold'
      WHERE id = ANY($1) AND status IN ('pending','in_progress','qc_pending')
      RETURNING id, job_card_no`, [family]);

  if (jc) {
    await logActivity(jc.order_id, jobCardId, 'status_changed',
      `Job card ${jc.job_card_no} ON HOLD — ${total} pieces rejected across this item; CAPA report required`, userId);
    for (const sib of held.filter(h => h.id !== jobCardId)) {
      await logActivity(jc.order_id, sib.id, 'status_changed',
        `Job card ${sib.job_card_no} ON HOLD — same item as ${jc.job_card_no}, which is under CAPA`, userId);
    }
  }
}

// ── Helper: trigger hold when rejection > 2 ──────────────────────────────────

// ── GET checklist for a job card ──────────────────────────────────────────────
router.get('/:id/checklist', authenticate, async (req, res) => {
  const db = getDB();
  const rows = await db.all(
    'SELECT * FROM production_checklist WHERE job_card_id=$1 ORDER BY stage_no',
    [req.params.id]
  );

  const activeHold = await db.get(
    "SELECT * FROM job_card_holds WHERE job_card_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",
    [req.params.id]
  );

  // A CAPA (open or awaiting owner approval) is what holds the card since the
  // per-stage quick-approve hold was retired — the client shows its banner.
  const { activeCapaFor, holdingCapaFor } = require('./capa');
  const jcForCapa = await db.get('SELECT status FROM job_cards WHERE id=$1', [req.params.id]);
  const activeCapa = jcForCapa?.status === 'on_hold'
    ? await holdingCapaFor(db, req.params.id)
    : await activeCapaFor(db, req.params.id);

  // Stage numbers in display order. FG inventory cards run the short 4-stage
  // checklist instead. Stage 30 (Kharoch Process) was removed on 2 Oct 2026
  // (owner); its past ticks stay in production_checklist.
  const jcType = await db.get('SELECT is_fg FROM job_cards WHERE id=$1', [req.params.id]);
  const STAGE_NOS = jcType?.is_fg
    ? [1,2,3,4]
    : [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29];
  const map = {};
  rows.forEach(r => { map[r.stage_no] = r; });
  const stages = STAGE_NOS.map(n => map[n] || {
    stage_no: n, done: 0, value1: null, value2: null,
    photo_file: null, photo_original_name: null, done_at: null,
    rejection_qty: 0, remade_qty: 0,
    rejection_photo_file: null, rejection_photo_original_name: null,
    worker_name: null, scrap_value: null,
  });
  let qcRejected = false, qcRejectionNotes = null;
  try {
    const jcInfo = await db.get(
      'SELECT qc_rejected, qc_rejection_notes FROM job_cards WHERE id=$1',
      [req.params.id]
    );
    qcRejected = jcInfo?.qc_rejected || false;
    qcRejectionNotes = jcInfo?.qc_rejection_notes || null;
  } catch (_) { /* columns may not exist yet */ }
  res.json({ stages, hold: activeHold, capa: activeCapa || null, qc_rejected: qcRejected, qc_rejection_notes: qcRejectionNotes });
});

// ── PUT update a checklist stage ──────────────────────────────────────────────
router.put('/:id/checklist/:stage', authenticate, authorize('production', 'owner', 'admin'), async (req, res) => {
  const jobCardId = parseInt(req.params.id, 10);
  const stageNo   = parseInt(req.params.stage, 10);
  if (isNaN(stageNo) || stageNo < 1 || stageNo > 40) return res.status(400).json({ error: 'Invalid stage' });
  if (stageNo === 30) return res.status(400).json({ error: 'The Kharoch Process stage has been removed from the checklist. Please refresh the page.' });

  const { done, value1, value2, rejection_qty, remade_qty, worker_name, notes, coil_weight, coil_unit } = req.body;
  let { scrap_value } = req.body;
  const db = getDB();
  // Stage 3 coil in GRAMS (owner, 9 Oct 2026: "they will add the coil in grams —
  // 6 nos total used 48 grams, keep it simple"): the floor types grams for the
  // coil weight and the coil scrap; they are kept in kg as before, so the stock
  // take does not change. coil_unit 'g' marks such a row. A row ticked before
  // keeps its kg (an older screen that sends no unit is read as kg).
  const coilInGrams = stageNo === 3 && String(coil_unit || '').toLowerCase() === 'g';
  const gToKg = (v) => Math.round((Number(v) / 1000) * 1e7) / 1e7;

  const jcCard = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
  if (!jcCard) return res.status(404).json({ error: 'Job card not found' });
  // Finished-goods inventory cards run a short 4-stage checklist
  // (1 Nut Washer, 2 HV+Light+Ohms, 3 Megger, 4 Ready → QC)
  const isFg = !!jcCard.is_fg;
  if (isFg && stageNo > 4) return res.status(400).json({ error: 'Finished-goods cards only have stages 1-4' });

  // Block if card is on hold and trying to mark done. If a CAPA is what holds
  // it, say so and hand the client the id so it can link straight to the chat.
  if (done && jcCard.status === 'on_hold') {
    const { holdingCapaFor } = require('./capa');
    const capa = await holdingCapaFor(db, jobCardId);
    if (capa) {
      return res.status(400).json({
        error: capa.status === 'awaiting_approval'
          ? 'CAPA report is awaiting owner approval — work resumes once approved.'
          : 'A CAPA report must be completed before work continues.',
        code: 'CAPA_REQUIRED', capa_id: capa.id,
      });
    }
    return res.status(400).json({
      error: 'Work is on hold. Owner must approve before continuing.',
      code: 'ON_HOLD'
    });
  }

  // Plating challans (owner, 31 Dec 2026): a card sent on a plating challan
  // cannot be unticked from "In Plating" while the challan stands — accounts
  // cancel the challan (that takes back the porter entry and unticks it).
  // Unticking "Plating Completed" puts the card back at the plater and takes
  // the return porter entry away when no other card shared that trip.
  if (!done && !isFg && stageNo === 16) {
    const live = await require('../lib/platingChallan').liveChallanFor(db, jobCardId);
    if (live) return res.status(400).json({ error: `${jcCard.job_card_no} went to the plater on challan ${live.challan_no}. To undo, accounts take this card off that challan (or cancel the challan) in Delivery Challans — then send it again.`, code: 'PLATING_CHALLAN' });
  }
  if (!done && !isFg && stageNo === 17) {
    try { await require('../lib/platingChallan').undoReturnFor(db, jobCardId, req.user.id); }
    catch (e) { console.error('[checklist] plating return undo failed:', e.message); return res.status(500).json({ error: 'Could not undo the plating return — nothing was changed.' }); }
  }

  const rejQty = parseInt(rejection_qty, 10) || 0;
  const remQty = parseInt(remade_qty, 10) || 0;

  // Coil scrap (Stage 3, kg total) and tube scrap (Stage 5, inches per pc)
  // are COMPULSORY and numeric — 0 counts, blank doesn't. They drive the
  // spring-gauge / tube FIFO draws, so a skipped field silently under-scraps.
  if (done && !isFg && (stageNo === 3 || stageNo === 5)) {
    const sv = String(scrap_value ?? '').trim();
    if (sv === '' || isNaN(Number(sv)) || Number(sv) < 0) {
      return res.status(400).json({
        error: `${stageNo === 3 ? 'Coil' : 'Tube'} scrap value is required — enter 0 if there was no scrap`,
        code: 'SCRAP_REQUIRED',
      });
    }
  }

  // A heater with a Cap (owner, 19 Oct 2026): the sleeve's length of one piece is
  // compulsory at Nut Washer — typed in inch, kept in that stage's record. The
  // take is inchPerPiece × the card's qty (lib/heaterFittings.js).
  if (done && !isFg && stageNo === 26) {
    const fits = await require('../lib/heaterFittings').forCard(db, jcCard);
    if (fits.includes('cap')) {
      let b = value1;
      try { b = typeof b === 'string' ? JSON.parse(b) : b; } catch { b = null; }
      const inch = Number(b?.sleeveInchPerPiece);
      if (!(inch > 0)) {
        return res.status(400).json({ error: 'This heater has a Cap — enter the sleeve length per piece (inch) before marking Nut Washer done', code: 'SLEEVE_INCH_REQUIRED' });
      }
    }
  }

  // FG cards: stage 4 (Ready → QC) requires stages 1-3 complete
  if (isFg && stageNo === 4 && done) {
    const doneRows = await db.all(
      'SELECT stage_no FROM production_checklist WHERE job_card_id=$1 AND done=1 AND stage_no < 4',
      [jobCardId]
    );
    const doneSet = new Set(doneRows.map(r => r.stage_no));
    const missing = [1, 2, 3].filter(s => !doneSet.has(s));
    if (missing.length > 0) {
      return res.status(400).json({
        error: `Cannot send to QC — complete stages first: ${missing.map(n => 'Stage ' + n).join(', ')}`,
        code: 'MISSING_STAGES',
        missing
      });
    }
  }

  // Gate stage 29 (Dispatch Preparation → triggers QC): all mandatory stages must be complete
  if (!isFg && stageNo === 29 && done) {
    const mandatory = [...MANDATORY_STAGES];
    // Deduction stages are compulsory whenever the item's BOM contains parts
    // they deduct: stage 15 (Brazing) → flange/brazing categories, stage 21
    // (Nipple Press) → nipple categories. Skipping them would leave those BOM
    // lines undrawn until the QC sweep and lose the stage-timed tracking.
    const jcRow = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
    const bomItemId = await resolveJobCardItemId(db, jcRow);
    if (bomItemId) {
      const catRows = await db.all(
        `SELECT DISTINCT TRIM(ii.category) AS c
         FROM order_item_inventory oii JOIN inventory_items ii ON ii.id = oii.inventory_item_id
         WHERE oii.order_item_id=$1`, [bomItemId]);
      const cats = new Set(catRows.map(r => r.c));
      if (['Flange', 'Flange Cap', 'Flange Spare', 'Heater Plates', 'Brazing EQ'].some(c => cats.has(c))) mandatory.push(15);
      if (['Nipple Fastner', 'Nipple Washer', 'Nipple Nut+Washer'].some(c => cats.has(c))) mandatory.push(21);
    }
    const doneRows = await db.all(
      'SELECT stage_no FROM production_checklist WHERE job_card_id=$1 AND done=1',
      [jobCardId]
    );
    const doneSet = new Set(doneRows.map(r => r.stage_no));
    const missing = mandatory.filter(s => !doneSet.has(s)).sort((a, b) => a - b);
    if (missing.length > 0) {
      return res.status(400).json({
        error: `Cannot send to QC — complete mandatory stages first: ${missing.map(n => 'Stage ' + n).join(', ')}`,
        code: 'MISSING_STAGES',
        missing
      });
    }
  }

  // Stage 14 (Bending): a photo of the bent product is compulsory before done
  if (!isFg && stageNo === 14 && done) {
    const row = await db.get(
      'SELECT photo_file FROM production_checklist WHERE job_card_id=$1 AND stage_no=14', [jobCardId]
    );
    if (!row?.photo_file) {
      return res.status(400).json({
        error: 'Upload a photo of the bent product before marking Bending done.',
        code: 'PHOTO_REQUIRED'
      });
    }
  }

  // Stage 21 (Nipple Press): Pressure Check result is compulsory; redo needs count + reason
  if (!isFg && stageNo === 21 && done) {
    let pc = {};
    try { pc = JSON.parse(value1 || '{}'); } catch { pc = {}; }
    if (pc.pressure !== 'pass' && pc.pressure !== 'fail') {
      return res.status(400).json({ error: 'Pressure Check result is required before marking this stage done.', code: 'PRESSURE_REQUIRED' });
    }
    if (pc.pressure === 'fail' && (!(parseInt(pc.redoCount, 10) > 0) || !String(pc.redoReason || '').trim())) {
      return res.status(400).json({ error: 'Enter how many pieces are in redo and the process reason.', code: 'PRESSURE_REDO_DETAILS' });
    }
  }

  // Require rejection photo when any rejection exists
  if (done && rejQty > 0) {
    const existing = await db.get(
      'SELECT rejection_photo_file FROM production_checklist WHERE job_card_id=$1 AND stage_no=$2',
      [jobCardId, stageNo]
    );
    if (!existing?.rejection_photo_file) {
      return res.status(400).json({
        error: 'Upload rejection photo before marking done (rejection detected).',
        code: 'REJECTION_PHOTO_REQUIRED'
      });
    }
  }

  // Stage 28 (Megger) requires a value to be entered (FG cards: Megger is stage 3)
  if (((!isFg && stageNo === 28) || (isFg && stageNo === 3)) && done && !value1?.trim()) {
    return res.status(400).json({
      error: 'Megger value is required before marking this stage done.',
      code: 'MEGGER_VALUE_REQUIRED'
    });
  }

  // HV + Light stages require the ohms reading
  if (done && hvOhmsMissing(isFg, stageNo, value1)) {
    return res.status(400).json({
      error: 'Ohms value is required before marking this stage done.',
      code: 'OHMS_VALUE_REQUIRED'
    });
  }

  // Stage 3 (Ohms) requires the total weight of all coils produced for this job card
  const coilWeightNum = (coil_weight === '' || coil_weight == null) ? null : (coilInGrams ? gToKg(coil_weight) : Number(coil_weight));
  if (coilInGrams && scrap_value != null && String(scrap_value).trim() !== '' && !isNaN(Number(scrap_value))) {
    scrap_value = String(gToKg(scrap_value));
  }
  if (!isFg && stageNo === 3 && done && !(coilWeightNum > 0)) {
    return res.status(400).json({
      error: 'Total weight of all coils is required before marking this stage done.',
      code: 'COIL_WEIGHT_REQUIRED'
    });
  }
  // Sanity check (owner, 5 Oct 2026): the figure is kg for ALL the card's coils,
  // and it now comes straight off coil-wire stock — "11" typed for 4 coils would
  // take 11 kg. Per coil it must land between 0.2 g and 500 g. A 3in1 card makes
  // three coils per heater (a split or replacement card counts as its original).
  if (!isFg && stageNo === 3 && done && coilWeightNum > 0) {
    const spec = cardLengths(await specForCard(db, jcCard));
    const coils = (Number(jcCard.qty) || 0) * (spec?.elements || 1);
    const perCoilG = coils > 0 ? (coilWeightNum * 1000) / coils : null;
    if (perCoilG != null && (perCoilG < 0.2 || perCoilG > 500)) {
      return res.status(400).json({
        error: coilInGrams
          ? `That is ${Math.round(perCoilG * 100) / 100} g per coil (${coil_weight} g ÷ ${coils} coils). Enter the total grams for all the coils together — please check it.`
          : `That is ${Math.round(perCoilG * 100) / 100} g per coil (${coilWeightNum} kg ÷ ${coils} coils). The total weight is in kg for all the coils together — please check it.`,
        code: 'COIL_WEIGHT_IMPLAUSIBLE',
      });
    }
  }

  // Stage 1 (Coil): gauge selection is required for material-tracked (new) orders,
  // since the spring-gauge deduction depends on it. Existing orders are unaffected.
  if (!isFg && stageNo === 1 && done && !value1?.trim()) {
    const ord = await db.get(
      'SELECT o.material_deduction FROM job_cards jc JOIN orders o ON o.id=jc.order_id WHERE jc.id=$1', [jobCardId]
    );
    if (ord?.material_deduction) {
      return res.status(400).json({
        error: 'Gauge selection is required before marking this stage done.',
        code: 'GAUGE_REQUIRED'
      });
    }
  }

  const now = new Date().toISOString();

  await db.run(`
    INSERT INTO production_checklist
      (job_card_id, stage_no, done, value1, value2, rejection_qty, remade_qty, worker_name, scrap_value, notes, coil_weight, done_at, updated_by, updated_at, rejection_entered_at, coil_unit)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW(), CASE WHEN $6 > 0 THEN NOW() END, $14)
    ON CONFLICT(job_card_id, stage_no) DO UPDATE SET
      done          = EXCLUDED.done,
      value1        = EXCLUDED.value1,
      value2        = EXCLUDED.value2,
      rejection_qty = EXCLUDED.rejection_qty,
      -- First entered: set when the rejection goes from none to some, kept
      -- while it stays, cleared if it is removed (owner, 3 Oct 2026).
      rejection_entered_at = CASE WHEN EXCLUDED.rejection_qty > 0
        THEN COALESCE(production_checklist.rejection_entered_at, NOW()) END,
      remade_qty    = EXCLUDED.remade_qty,
      worker_name   = EXCLUDED.worker_name,
      scrap_value   = EXCLUDED.scrap_value,
      notes         = EXCLUDED.notes,
      coil_weight   = EXCLUDED.coil_weight,
      coil_unit     = COALESCE(EXCLUDED.coil_unit, production_checklist.coil_unit),
      done_at = CASE
        WHEN EXCLUDED.done = 1 AND production_checklist.done_at IS NULL THEN EXCLUDED.done_at
        WHEN EXCLUDED.done = 0 THEN NULL
        ELSE production_checklist.done_at
      END,
      updated_by  = EXCLUDED.updated_by,
      updated_at  = NOW()
  `, [jobCardId, stageNo, done ? 1 : 0, value1 ?? null, value2 ?? null, rejQty, remQty,
    worker_name || null,
    // '0' is a real scrap entry — only blank/absent becomes NULL
    (scrap_value != null && String(scrap_value).trim() !== '') ? String(scrap_value).trim() : null,
    notes || null, coilWeightNum, done ? now : null, req.user.id, coilInGrams ? 'g' : null]);

  // When the ready stage is re-submitted to QC, clear the QC rejection flag
  if (((stageNo === 29 && !isFg) || (stageNo === 4 && isFg)) && done) {
    try {
      await db.run(
        `UPDATE job_cards SET qc_rejected=FALSE, qc_rejection_notes=NULL WHERE id=$1`,
        [jobCardId]
      );
    } catch (_) { /* column may not exist yet — ignore */ }
  }

  // New orders: deduct tube (Stage 5) / spring-gauge (Stage 3) from stock via FIFO,
  // based on the checklist. Wrapped so it can never block saving the stage.
  // FG cards skip these — their stage numbers (1-4) mean something else, and their
  // material came from the Finished Goods store at card creation.
  // A 6 mm heater skips them too: it takes no inventory at all (owner, 25 Dec
  // 2026; lib/bom.js) — no coil, tube, MgO, PVC bush, pins, rings, sleeve or
  // list categories, ticked or unticked (nothing was taken, nothing goes back).
  const noInventory = !isFg && await itemTakesNoInventory(db, await resolveJobCardItemId(db, jcCard));
  if (!isFg && !noInventory) {
    try { await applyMaterialDeductions(db, jobCardId, stageNo, !!done, req.user.id); }
    catch (e) { console.error('[checklist] material deduction failed:', e.message); }

    // Terminal pins at Spot (owner, 8 Oct 2026): ticked → the card's pins leave
    // stock; unticked → they go back; ticked again → taken again.
    if (stageNo === 4) {
      try {
        if (done) await terminals.takePinsAtSpot(db, jobCardId, req.user.id);
        else await terminals.givePinsBackAtSpot(db, jobCardId, req.user.id);
      } catch (e) { console.error('[checklist] Spot terminal pins failed:', e.message); }
    }

    // Brazing rings from the job card on a 2in1 / 3in1 / Xin1 heater (owner,
    // 10 Oct 2026): ticked → 2 rings per element taken; unticked → given back.
    if (stageNo === 15) {
      try {
        if (done) await brazingRings.takeRingsAtBrazing(db, jobCardId, req.user.id);
        else await brazingRings.giveRingsBack(db, jobCardId, req.user.id);
      } catch (e) { console.error('[checklist] brazing rings failed:', e.message); }
    }

    // A Cap heater's sleeve by inch at Nut Washer (owner, 19 Oct 2026): ticked →
    // inchPerPiece × qty taken; unticked → given back.
    if (stageNo === 26) {
      try {
        const hf = require('../lib/heaterFittings');
        if (done) await hf.takeSleeveAtNutWasher(db, jobCardId, req.user.id);
        else await hf.giveSleeveBack(db, jobCardId, req.user.id);
      } catch (e) { console.error('[checklist] sleeve by inch failed:', e.message); }
    }

    // Category-timed BOM deduction: Stage 15 (Brazing) → flange/brazing categories,
    // Stage 21 (Nipple Press) → nipple categories, prorated by the card's qty share.
    if (done && (stageNo === 15 || stageNo === 21)) {
      try {
        const jcFull = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
        await deductStageCategories(db, jcFull, stageNo, req.user.id);
      } catch (e) { console.error('[checklist] stage-category deduction failed:', e.message); }
    }
  }

  // Last stage (owner, 6 Oct 2026): completing it takes the rest of the card's
  // list — stage 29 on a production card, stage 4 on a finished-goods card.
  // Once per card, never blocks saving the stage, and runs whether or not this
  // tick puts the card on hold below.
  if (done && ((stageNo === 29 && !isFg) || (stageNo === 4 && isFg))) {
    try { await takeLastStage(db, jcCard, req.user.id); }
    catch (e) { console.error('[checklist] last-stage take failed:', e.message); }
  }

  // Rejections now gate through the CAPA (3+ total, which covers 3+ at a
  // single stage too) — the old per-stage quick-approve hold is retired.
  if (done) {
    await checkCumulativeRejections(db, jobCardId, req.user.id);
    const jcCheck = await db.get('SELECT status FROM job_cards WHERE id=$1', [jobCardId]);
    if (jcCheck?.status === 'on_hold') {
      return res.json({ message: 'Stage updated. Job card placed on hold — cumulative rejections exceeded limit.', on_hold: true, cumulative: true });
    }
  }

  await updateJobCardAfterStageChange(db, jobCardId, req.user.id);
  res.json({ message: 'Stage updated' });
});

// HV + Light stages must record the ohms reading (owner, 28 Sep 2026). The
// stage's value1 is the JSON the floor form writes ({hv, light, ohms, ...});
// an empty ohms there means the test was ticked without the measurement.
// Production cards test at 7, 9, 20, 24 and 27; a finished-goods card at 2.
const HV_LIGHT_STAGES = new Set([7, 9, 20, 24, 27]);
function hvOhmsMissing(isFg, stageNo, value1) {
  if (!((!isFg && HV_LIGHT_STAGES.has(stageNo)) || (isFg && stageNo === 2))) return false;
  let hv = {};
  try { hv = JSON.parse(value1 || '{}'); } catch { hv = {}; }
  return !String(hv?.ohms ?? '').trim();
}

// ── POST upload rejection photo for a stage ───────────────────────────────────
router.post('/:id/checklist/:stage/rejection-photo', authenticate, authorize('production', 'owner', 'admin'),
  ...uploadRejectionPhoto, async (req, res) => {
    const jobCardId = parseInt(req.params.id, 10);
    const stageNo   = parseInt(req.params.stage, 10);
    if (!req.file) return res.status(400).json({ error: 'File required' });

    const db = getDB();
    await db.run(`
      INSERT INTO production_checklist
        (job_card_id, stage_no, rejection_photo_file, rejection_photo_original_name, updated_by, updated_at)
      VALUES ($1,$2,$3,$4,$5,NOW())
      ON CONFLICT(job_card_id, stage_no) DO UPDATE SET
        rejection_photo_file          = EXCLUDED.rejection_photo_file,
        rejection_photo_original_name = EXCLUDED.rejection_photo_original_name,
        updated_by  = EXCLUDED.updated_by,
        updated_at  = NOW()
    `, [jobCardId, stageNo, req.file.filename, req.file.originalname, req.user.id]);

    res.json({ file_name: req.file.filename, original_name: req.file.originalname });
  }
);

// ── POST upload stage photo (any stage — required after 6pm, mandatory for stages 24 & 29) ──
router.post('/:id/checklist/:stage/photo', authenticate, authorize('production', 'owner', 'admin'),
  ...uploadChecklistPhoto, async (req, res) => {
    const jobCardId = parseInt(req.params.id, 10);
    const stageNo   = parseInt(req.params.stage, 10);
    if (!req.file) return res.status(400).json({ error: 'File required' });

    const db = getDB();

    const jcRow = await db.get('SELECT id, status, is_fg FROM job_cards WHERE id=$1', [jobCardId]);
    const jcStatus = jcRow?.status;
    if (jcStatus === 'on_hold') {
      return res.status(400).json({ error: 'Work is on hold. Owner must approve before continuing.', code: 'ON_HOLD' });
    }
    const rejQty    = parseInt(req.body.rejection_qty, 10) || 0;
    const remQty    = parseInt(req.body.remade_qty, 10) || 0;
    const workerName = req.body.worker_name || null;
    const scrapVal  = req.body.scrap_value || null;
    const value1    = req.body.value1 || null;
    const value2    = req.body.value2 || null;
    // mark_done=false means: just save the photo, keep stage incomplete (used for after-6pm flow)
    const markDone  = req.body.mark_done !== 'false';

    if (rejQty > 2) {
      const existing = await db.get(
        'SELECT rejection_photo_file FROM production_checklist WHERE job_card_id=$1 AND stage_no=$2',
        [jobCardId, stageNo]
      );
      if (!existing?.rejection_photo_file) {
        return res.status(400).json({
          error: 'Upload rejection photo before completing this stage (rejection > 2 pieces).',
          code: 'REJECTION_PHOTO_REQUIRED'
        });
      }
    }

    const now = new Date().toISOString();

    // Stage 28 (Megger) requires a value to be entered
    if (stageNo === 28 && markDone && !value1?.trim()) {
      return res.status(400).json({
        error: 'Megger value is required before marking this stage done.',
        code: 'MEGGER_VALUE_REQUIRED'
      });
    }
    // HV + Light stages require the ohms reading (same rule as the JSON route).
    // Only stages that can be an HV stage on some card type need the lookup.
    if (markDone && (HV_LIGHT_STAGES.has(stageNo) || stageNo === 2)) {
      const fgRow = await db.get('SELECT is_fg FROM job_cards WHERE id=$1', [jobCardId]);
      if (hvOhmsMissing(!!fgRow?.is_fg, stageNo, value1)) {
        return res.status(400).json({
          error: 'Ohms value is required before marking this stage done.',
          code: 'OHMS_VALUE_REQUIRED'
        });
      }
    }

    // Stage 29 = Dispatch — stores dispatched_qty before QC.
    const dispatchedQty = stageNo === 29 ? (parseInt(req.body.dispatched_qty, 10) || null) : null;
    if (stageNo === 29 && markDone && !dispatchedQty) {
      return res.status(400).json({ error: 'Dispatched quantity is required for dispatch stage.' });
    }

    if (markDone) {
      await db.run(`
        INSERT INTO production_checklist
          (job_card_id, stage_no, done, photo_file, photo_original_name, rejection_qty, remade_qty, dispatched_qty, worker_name, scrap_value, value1, value2, done_at, updated_by, updated_at, rejection_entered_at)
        VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW(), CASE WHEN $5 > 0 THEN NOW() END)
        ON CONFLICT(job_card_id, stage_no) DO UPDATE SET
          photo_file          = EXCLUDED.photo_file,
          photo_original_name = EXCLUDED.photo_original_name,
          rejection_qty       = EXCLUDED.rejection_qty,
          rejection_entered_at = CASE WHEN EXCLUDED.rejection_qty > 0
            THEN COALESCE(production_checklist.rejection_entered_at, NOW()) END,
          remade_qty          = EXCLUDED.remade_qty,
          dispatched_qty      = EXCLUDED.dispatched_qty,
          worker_name         = EXCLUDED.worker_name,
          scrap_value         = EXCLUDED.scrap_value,
          value1              = COALESCE(EXCLUDED.value1, production_checklist.value1),
          value2              = COALESCE(EXCLUDED.value2, production_checklist.value2),
          done                = 1,
          done_at             = COALESCE(production_checklist.done_at, EXCLUDED.done_at),
          updated_by          = EXCLUDED.updated_by,
          updated_at          = NOW()
      `, [jobCardId, stageNo, req.file.filename, req.file.originalname, rejQty, remQty, dispatchedQty, workerName, scrapVal, value1, value2, now, req.user.id]);
    } else {
      // Photo only — do NOT mark done, keep existing done value
      await db.run(`
        INSERT INTO production_checklist
          (job_card_id, stage_no, done, photo_file, photo_original_name, worker_name, scrap_value, value1, value2, updated_by, updated_at)
        VALUES ($1,$2,0,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT(job_card_id, stage_no) DO UPDATE SET
          photo_file          = EXCLUDED.photo_file,
          photo_original_name = EXCLUDED.photo_original_name,
          worker_name         = COALESCE(EXCLUDED.worker_name, production_checklist.worker_name),
          scrap_value         = COALESCE(EXCLUDED.scrap_value, production_checklist.scrap_value),
          value1              = COALESCE(EXCLUDED.value1, production_checklist.value1),
          value2              = COALESCE(EXCLUDED.value2, production_checklist.value2),
          updated_by          = EXCLUDED.updated_by,
          updated_at          = NOW()
      `, [jobCardId, stageNo, req.file.filename, req.file.originalname, workerName, scrapVal, value1, value2, req.user.id]);
    }

    if (markDone) {
      // Spot done here takes the card's terminal pins, as on the checklist
      // route (owner, 8 Oct 2026).
      if (jcRow && stageNo === 4 && !jcRow.is_fg) {
        try { await terminals.takePinsAtSpot(db, jcRow.id, req.user.id); }
        catch (e) { console.error('[checklist photo] Spot terminal pins failed:', e.message); }
      }
      // Marking the last stage done here takes the rest of the card's list,
      // as on the checklist route (owner, 6 Oct 2026).
      if (jcRow && ((stageNo === 29 && !jcRow.is_fg) || (stageNo === 4 && jcRow.is_fg))) {
        try { await takeLastStage(db, jcRow, req.user.id); }
        catch (e) { console.error('[checklist photo] last-stage take failed:', e.message); }
      }
      // Rejections gate through the CAPA (3+ total) — per-stage hold retired.
      await checkCumulativeRejections(db, jobCardId, req.user.id);
      const jcCheck = await db.get('SELECT status FROM job_cards WHERE id=$1', [jobCardId]);
      if (jcCheck?.status === 'on_hold') {
        return res.json({ file_name: req.file.filename, marked_done: true, on_hold: true, cumulative: true });
      }
      await updateJobCardAfterStageChange(db, jobCardId, req.user.id);
    }

    res.json({ file_name: req.file.filename, original_name: req.file.originalname, marked_done: markDone });
  }
);

// ── PUT approve hold (owner/admin) ────────────────────────────────────────────
router.put('/:id/hold/approve', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const db = getDB();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Not found' });

  // Check for pending holds — handles desync where hold exists but status drifted
  const pendingHold = await db.get(
    "SELECT id FROM job_card_holds WHERE job_card_id=$1 AND status='pending' LIMIT 1",
    [req.params.id]
  );
  if (jc.status !== 'on_hold' && !pendingHold) {
    return res.status(400).json({ error: 'Job card is not on hold' });
  }

  await db.run(`
    UPDATE job_card_holds SET status='approved', approved_by=$1, approved_at=NOW()
    WHERE job_card_id=$2 AND status='pending'
  `, [req.user.id, req.params.id]);

  // Back to where the hold found it: QC pending if its last stage was already
  // done, else in progress (owner, 7 Oct 2026).
  const resumed = await db.get(`UPDATE job_cards SET status = CASE WHEN EXISTS (
          SELECT 1 FROM production_checklist pc
           WHERE pc.job_card_id = job_cards.id AND pc.done = 1
             AND pc.stage_no = CASE WHEN job_cards.is_fg THEN 4 ELSE 29 END)
        THEN 'qc_pending' ELSE 'in_progress' END
      WHERE id=$1 RETURNING status`, [req.params.id]);
  await logActivity(jc.order_id, jc.id, 'status_changed',
    `Job card ${jc.job_card_no} hold approved by ${req.user.name} — ${resumed?.status === 'qc_pending' ? 'back in QC' : 'work resumed'}`, req.user.id);
  await syncOrderStatus(db, jc.order_id, req.user.id);

  res.json({ message: 'Hold approved, work resumed' });
});

// ── Partial-dispatch split requests ────────────────────────────────────────────
// Production asks to dispatch part of a job card early (qty + reason). Owner
// approves → a child job card (qty = requested) is created at 'qc_pending' (it
// skips production) and the parent's qty is reduced. Requestable any time while
// the parent is still in production. SPLIT_REQUESTABLE (pending / in_progress /
// on_hold) lives in services/actions/splitRequests.js, which approval re-checks.

router.post('/:id/split-request', authenticate, authorize('production', 'admin', 'owner'), async (req, res) => {
  const db = getDB();
  const qty = parseInt(req.body.qty, 10);
  const reason = (req.body.reason || '').trim();
  const jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  if (!SPLIT_REQUESTABLE.includes(jc.status)) return res.status(400).json({ error: 'Partial dispatch can only be requested while the job card is in production' });
  if (!qty || qty < 1) return res.status(400).json({ error: 'Enter the quantity to dispatch early' });
  if (qty >= jc.qty) return res.status(400).json({ error: `Quantity must be less than the job card qty (${jc.qty}) — at least 1 must remain` });
  if (!reason) return res.status(400).json({ error: 'A reason is required' });
  const existing = await db.get("SELECT id FROM job_card_split_requests WHERE job_card_id=$1 AND status='pending'", [jc.id]);
  if (existing) return res.status(400).json({ error: 'A partial-dispatch request is already pending owner approval for this job card' });

  const { lastInsertRowid: requestId } = await db.insert('INSERT INTO job_card_split_requests (job_card_id, qty, reason, created_by) VALUES ($1,$2,$3,$4)', [jc.id, qty, reason, req.user.id]);
  const recipients = await db.all(`SELECT id FROM users WHERE role IN ('owner','admin')`);
  for (const u of recipients) {
    await createNotification(db, {
      userId: u.id, type: 'split_request',
      title: `Partial dispatch request — ${jc.job_card_no}`,
      body: `Dispatch ${qty} of ${jc.qty} early. Reason: ${reason}`,
      link: `/job-cards/${jc.id}`, sourceUserId: req.user.id,
      ref: { type: 'split_request', id: requestId, parent: jc.id },
    });
  }
  await logActivity(jc.order_id, jc.id, 'split_requested', `Partial dispatch requested: ${qty} of ${jc.qty} — ${reason}`, req.user.id);
  res.status(201).json({ message: 'Partial dispatch request sent for owner approval' });
});

router.get('/split-requests/pending', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const rows = await getDB().all(`
    SELECT sr.*, jc.job_card_no, jc.qty AS jc_qty, jc.product_name, jc.drawing_no,
           o.order_code, u.name AS requested_by_name
    FROM job_card_split_requests sr
    JOIN job_cards jc ON jc.id = sr.job_card_id
    JOIN orders o ON o.id = jc.order_id
    LEFT JOIN users u ON u.id = sr.created_by
    WHERE sr.status='pending'
    ORDER BY sr.created_at ASC`);
  res.json(rows);
});

router.get('/:id/split-requests', authenticate, async (req, res) => {
  const rows = await getDB().all(
    `SELECT sr.*, u.name AS requested_by_name, a.name AS approved_by_name, ch.job_card_no AS child_job_card_no
     FROM job_card_split_requests sr
     LEFT JOIN users u ON u.id = sr.created_by
     LEFT JOIN users a ON a.id = sr.approved_by
     LEFT JOIN job_cards ch ON ch.id = sr.child_job_card_id
     WHERE sr.job_card_id=$1
       -- An approved split whose card was later deleted has nothing left to
       -- track: the piece goes back to the item and gets a fresh card there.
       -- The request row stays as history; it just no longer shows on the card.
       AND NOT (sr.status = 'approved' AND sr.child_job_card_id IS NULL)
     ORDER BY sr.created_at DESC`,
    [req.params.id]
  );
  res.json(rows);
});

// Approve / reject live in services/actions/splitRequests.js so the WhatsApp
// reply dispatcher runs exactly the same, first-one-wins code. These routes map
// the result back to the responses the app has always had.
const SPLIT_ACTION_ERRORS = {
  forbidden:           () => [403, 'Access denied'],
  request_missing:     () => [404, 'Pending request not found'],
  request_not_pending: () => [404, 'Pending request not found'],
  job_card_missing:    () => [404, 'Job card not found'],
  qty_too_large:       (d) => [400, `Job card qty is now ${d.jobCardQty}; cannot split off ${d.requestQty}`],
  reason_required:     () => [400, 'A rejection reason is required'],
};
function sendSplitActionError(res, result) {
  const map = SPLIT_ACTION_ERRORS[result.data?.reason];
  if (map) {
    const [status, error] = map(result.data);
    return res.status(status).json({ error });
  }
  const status = result.code === 'not_found' ? 404 : result.code === 'forbidden' ? 403 : 400;
  return res.status(status).json({ error: result.message });
}

router.put('/split-requests/:reqId/approve', authenticate, authorize('owner'), async (req, res) => {
  try {
    const result = await approveSplitRequest(getDB(), {
      requestId: req.params.reqId, actor: req.user, via: 'app', refuseIfOnHold: false,
    });
    if (!result.ok) return sendSplitActionError(res, result);
    res.json({ message: 'Approved', child_job_card_id: result.data.childJobCardId, child_job_card_no: result.data.childJobCardNo });
  } catch (err) {
    console.error('split approve error:', err);
    res.status(500).json({ error: 'Could not approve the partial dispatch — please try again' });
  }
});

router.put('/split-requests/:reqId/reject', authenticate, authorize('owner'), async (req, res) => {
  const reason = (req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'A rejection reason is required' });
  try {
    const result = await rejectSplitRequest(getDB(), {
      requestId: req.params.reqId, actor: req.user, reason, via: 'app',
    });
    if (!result.ok) return sendSplitActionError(res, result);
    res.json({ message: 'Rejected' });
  } catch (err) {
    console.error('split reject error:', err);
    res.status(500).json({ error: 'Could not reject the partial dispatch — please try again' });
  }
});

// ── Made wrongly in production → replacement (owner, 9 Oct 2026) ─────────────
// "It was caught on the shop floor, we don't need to start the customer query —
// just start the replacement flow." The owner or admin marks the card and says
// what becomes of the heaters made: into Finished Goods under a name (pieces,
// elements in each — a 3in1 taken off its flange gives three single elements a
// heater) or scrap. The card goes to Inventory QC, where QC checks what it took
// — nothing more is taken at a last stage; QC enters what was really used.
// Inventory QC done puts the pieces into Finished Goods, closes the card as
// Replaced and starts the replacement order (routes/qc.js, routes/orders.js).
router.post('/:id/replace', authenticate, authorize('owner', 'admin'), async (req, res) => {
  const db = getDB();
  const jc = await db.get(
    `SELECT jc.*, o.order_code, o.order_type, oi.wattage AS item_wattage, oi.drawing_number AS item_drawing
       FROM job_cards jc JOIN orders o ON o.id = jc.order_id LEFT JOIN order_items oi ON oi.id = jc.order_item_id
      WHERE jc.id=$1`, [req.params.id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  if (jc.is_fg || jc.order_type === 'finished_goods') {
    return res.status(400).json({ error: 'A finished-goods card is not built in production — there is nothing to replace here.' });
  }
  if (jc.replace_plan) return res.status(400).json({ error: `${jc.job_card_no} is already marked made wrongly.` });
  if (!['pending', 'in_progress', 'on_hold', 'qc_pending'].includes(jc.status) || jc.inventory_qc_at || jc.dispatched_at) {
    return res.status(400).json({ error: `${jc.job_card_no} is ${String(jc.status).replace(/_/g, ' ')} — only a card still in production (or waiting for Product QC) can be marked made wrongly.` });
  }
  const mode = req.body?.mode === 'scrap' ? 'scrap' : 'finished_goods';
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!reason) return res.status(400).json({ error: 'Say what was made wrongly.' });
  let plan = { mode, reason, by: req.user.id, by_name: req.user.name, at: new Date().toISOString() };
  if (mode === 'finished_goods') {
    const name = String(req.body?.fg_name || '').trim().slice(0, 200);
    const pcs = Number(req.body?.fg_qty);
    const epp = req.body?.elements_per_piece == null || req.body.elements_per_piece === '' ? 1 : Number(req.body.elements_per_piece);
    if (!name) return res.status(400).json({ error: 'Name the heaters as they go into Finished Goods.' });
    if (!Number.isInteger(pcs) || pcs <= 0) return res.status(400).json({ error: 'Pieces into Finished Goods must be a whole number above 0.' });
    if (!Number.isInteger(epp) || epp < 1) return res.status(400).json({ error: 'Elements in each piece must be a whole number, 1 or more.' });
    // Each piece's wattage: the heater's, shared by its elements (2.1 kW 3in1 →
    // 700 W a single element), unless one is given.
    const elements = Math.max(1, Number(cardLengths(await specForCard(db, jc))?.elements) || 1);
    const given = Number(req.body?.fg_wattage);
    const w = Number.isFinite(given) && given > 0 ? given
      : Number(jc.item_wattage) > 0 ? Math.round((Number(jc.item_wattage) * Math.min(epp, elements)) / elements) : null;
    plan = { ...plan, fg_name: name, fg_qty: pcs, elements_per_piece: epp, fg_wattage: w };
  }
  const r = await db.run(
    `UPDATE job_cards SET replace_plan=$2, status='inventory_qc', qc_route='replaced', qc_fg_qty=$3, qc_dispatch_qty=0,
            qc_rejected=FALSE, qc_rejection_notes=NULL, product_qc_at=NOW(), product_qc_by=$4,
            last_stage_taken_at = COALESCE(last_stage_taken_at, NOW())
      WHERE id=$1 AND replace_plan IS NULL`,
    [jc.id, JSON.stringify(plan), mode === 'finished_goods' ? plan.fg_qty : 0, req.user.id]);
  if (!(r?.rowCount ?? r?.changes ?? 1)) return res.status(409).json({ error: `${jc.job_card_no} was just marked by someone else.` });
  await logActivity(jc.order_id, jc.id, 'made_wrongly',
    `Job card ${jc.job_card_no} marked made wrongly by ${req.user.name}: ${reason} — ${mode === 'finished_goods'
      ? `${plan.fg_qty} × ${plan.fg_name}${plan.elements_per_piece > 1 ? ` (${plan.elements_per_piece} elements each)` : ''} go into Finished Goods`
      : 'the heaters are scrapped'} once Inventory QC passes; then the replacement order starts`, req.user.id);
  await syncOrderStatus(db, jc.order_id, req.user.id);
  res.json({ message: 'Sent to Inventory QC — the replacement order starts once it passes', status: 'inventory_qc', plan });
});

// ── Finished-Goods inventory job card ─────────────────────────────────────────
// For finished_goods orders: each item gets an "inventory job card". Its pieces
// come from the store row for the item's drawing, OLDEST intake first (owner,
// 9 Oct 2026: "no selecting anymore — just take out as FIFO"; lib/fgFifo.js) —
// that stock deducts immediately (blocked if short) and the card runs the short
// 4-stage checklist (Nut Washer → HV+Light+Ohms → Megger → Ready) before normal
// QC → dispatch. The card keeps which intakes it took (fg_batches) for its fins.
router.post('/fg', authenticate, authorize('admin', 'owner'), ...uploadJobCard, async (req, res) => {
  try {
    const { order_id, order_item_id, qty, dispatch_date, notes } = req.body;
    // The app makes the card when no file is attached (owner, 13 Oct 2026): it
    // asks which store stock the order is cut from, the fixture and the
    // stamping; an attached file is still taken as the card instead.
    const generate = !req.file;
    const fixture = String(req.body.fixture || '').trim();
    if (generate && !fixture) return res.status(400).json({ error: 'Fixture type is required to make the job card' });
    const db = getDB();
    const order = await db.get('SELECT * FROM orders WHERE id=$1', [order_id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.order_type !== 'finished_goods') return res.status(400).json({ error: 'Not a Finished Goods order' });
    // Blanket no-deduct order (owner, 23 Oct 2026): the card is still made, but it
    // draws NO Finished Goods stock and logs no outward — the owner manages this
    // order's stock by hand (its later stages also deduct nothing, via the freeze).
    const noDeduct = require('../lib/inventoryFreeze').isBlanketNoDeduct(order.order_code);
    const item = await db.get('SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [order_item_id, order_id]);
    if (!item) return res.status(400).json({ error: 'Order item not found' });
    const parsedQty = parseInt(qty, 10);
    if (!(parsedQty > 0)) return res.status(400).json({ error: 'Valid quantity required' });
    if (!dispatch_date) return res.status(400).json({ error: 'Dispatch date is required' });
    // Several cards per item (owner, 10 Oct 2026): when the store has only part
    // of the quantity, a card is made for that part and another for the rest
    // later — never more than the item's quantity in all.
    const carded = await db.get('SELECT COALESCE(SUM(qty),0)::int AS n FROM job_cards WHERE order_item_id=$1', [order_item_id]);
    const remaining = (Number(item.quantity) || 0) - (Number(carded?.n) || 0);
    if (remaining <= 0) return res.status(409).json({ error: `All ${item.quantity} pcs of this item already have inventory job cards` });
    if (parsedQty > remaining) return res.status(400).json({ error: `Only ${remaining} pcs of this item are left to card (${carded.n} of ${item.quantity} already have a card)` });
    // A card never runs more than 50: the quantity entered is split into cards
    // of 50 automatically (owner, 16 Oct 2026: "if I add 200, make 4 cards of 50
    // instead of me making 50 four times") — splitQuantity, same as a
    // production card. A quantity under 50 is one card, as before.

    const pickedStore = parseInt(req.body.fg_store_id, 10) || null;
    const fg = pickedStore ? await db.get('SELECT * FROM finished_goods WHERE id=$1', [pickedStore]) : await fgFifo.storeRowFor(db, item);
    if (!fg && !noDeduct) return res.status(400).json({ error: pickedStore ? 'That Finished Goods stock was not found' : `No Finished Goods stock found for ${item.drawing_number || 'this item'} — the store has no row for that drawing.` });
    // A multi-element heater (3in1, 2in1) is assembled from single heaters in the
    // store: QTY is the finished heaters, the store draw is QTY × elements (owner,
    // 16 Oct 2026). A single-element item has elements 1 — nothing changes for it.
    const elements = require('../lib/brazingRings').elementsFromName(item.drawing_number, item.product_code) || 1;
    const storeDraw = parsedQty * elements;
    if (!noDeduct && Number(fg.qty_available) < storeDraw) {
      return res.status(400).json({ error: `Insufficient Finished Goods stock: need ${storeDraw}${elements > 1 ? ` (${parsedQty} × ${elements} elements)` : ''}, only ${fg.qty_available} available` });
    }

    // Same no-BOM gate as normal cards: FG BOMs carry the add-on parts
    // (nuts, washers, nipples) consumed during prep — without lines nothing
    // ever deducts. Owner can consciously bypass.
    {
      const bom = await db.get('SELECT COUNT(*)::int AS n FROM order_item_inventory WHERE order_item_id=$1', [order_item_id]);
      // A replacement from a customer query may have no list (lib/bom.js bomOptional).
      if (!bom.n && !bomOptional(order, item) && !(req.user.role === 'owner' && String(req.body.confirm_no_bom) === 'true')) {
        return res.status(400).json({
          error: 'This item has no inventory BOM attached — the prep parts (nuts, washers, nipples…) would never be deducted. Ask design to attach the BOM first.',
          code: 'NO_BOM',
        });
      }
    }

    // Unique job card number off DRAWING-FG, allocated gap-safely — the old
    // COUNT(*) LIKE 'base%' scheme also counted the -FG-1/-FG-2 split cards and
    // would hand back a number already in use.
    const base = `${(item.drawing_number || `ITEM-${item.id}`).toUpperCase()}-FG`;

    // The 50-piece cap applies here too: an FG order for 100 runs as two cards.
    const parts = splitQuantity(parsedQty);
    const taken = await takenNumbersFor(db, base);
    let numbers;
    try {
      numbers = allocateCardNumbers(base, parts.length, taken);
      numbers = await rplNumbers(db, order_id ? parseInt(order_id, 10) : null, numbers);
    } catch (e) {
      return res.status(409).json({ error: e.message });
    }
    const split = numbers.length > 1;

    let created;
    try {
    created = await db.withTransaction(async (client) => {
      // The store row locked, so two cards made at once never take the same pieces.
      const cdb = { get: async (q, p = []) => (await client.query(q, p)).rows[0] || null, all: async (q, p = []) => (await client.query(q, p)).rows };
      const row = fg ? await cdb.get('SELECT * FROM finished_goods WHERE id=$1 FOR UPDATE', [fg.id]) : null;
      if (!noDeduct && Number(row.qty_available) < storeDraw) {
        throw Object.assign(new Error(`Insufficient Finished Goods stock: need ${storeDraw}, only ${row.qty_available} available`), { status: 400 });
      }
      const batches = fg ? await fgFifo.batchesLeft(cdb, fg.id) : [];
      const out = [];
      for (let i = 0; i < numbers.length; i++) {
        // The card is parts[i] finished heaters; it draws parts[i] × elements singles.
        const drawI = parts[i] * elements;
        const took = noDeduct ? [] : fgFifo.allocate(batches, drawI).parts;
        const { rows: ins } = await client.query(
          `INSERT INTO job_cards (job_card_no, order_id, file_path, file_name, original_name, qty, dispatch_date, notes, drawing_no, product_name, uploaded_by, order_item_id, is_fg, fg_source_id, fg_batches)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE,$13,$14) RETURNING id`,
          [numbers[i], order_id, req.file?.storagePath || null, req.file?.filename || null, req.file?.originalname || null,
           parts[i], dispatch_date, notes || null, item.drawing_number || null, item.product_code || null,
           req.user.id, order_item_id, fg?.id || null, JSON.stringify(took)]
        );
        out.push({ id: ins[0].id, job_card_no: numbers[i], qty: parts[i], store_qty: drawI, took });
      }

      // Stock is issued once for the whole item; the ledger records it per card
      // so each line ties back to the card that consumed it. A blanket no-deduct
      // order (owner, 23 Oct 2026) draws nothing and logs no outward.
      if (!noDeduct) {
        await client.query('UPDATE finished_goods SET qty_available = qty_available - $1 WHERE id=$2', [storeDraw, fg.id]);
        for (const c of out) {
          await client.query(
            `INSERT INTO finished_goods_log
               (finished_good_id, movement_type, qty, outward_type, notes, location, order_code, job_card_no, created_by)
             VALUES ($1,'outward',$2,'production',$3,$4,$5,$6,$7)`,
            [fg.id, c.store_qty, `Issued to production for FG order ${order.order_code}${elements > 1 ? ` — ${c.store_qty} singles for ${c.qty} × ${elements}in1` : ''}`, fg.location || null,
             order.order_code, c.job_card_no, req.user.id]
          );
        }
      }
      return out;
    });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message });
      throw e;
    }

    // The app-made card: one printable sheet per card, stored as the card's file
    // so View and Print open it like any other job card.
    const cutFrom = fg ? (fg.base_drawing_no || fg.drawing_no) : (item.drawing_number || null);
    let renderWarning = null;
    if (generate) {
      const { renderFgCard } = require('../lib/fgCardRender');
      const { derivePunching } = require('../lib/jobCardDraft');
      const cust = await db.get('SELECT customer_code FROM customers WHERE id=$1', [order.customer_id]);
      const stamping = String(req.body.stamping ?? '').trim() || derivePunching(item.wattage, item.voltage);
      const orderDate = (await db.get('SELECT order_date::text AS d FROM orders WHERE id=$1', [order.id]))?.d;
      for (const c of created) {
        const html = renderFgCard({ card_no: c.job_card_no, order_code: order.order_code, client_code: cust?.customer_code,
          order_date: orderDate, dispatch_date: dispatch_date, product_code: item.product_code, drawing_no: item.drawing_number,
          stamping, fixture, remark: item.remark, qty: c.qty, elements, store_qty: c.store_qty, cut_from: cutFrom, took: c.took });
        const fname = `${Date.now()}-${c.job_card_no.replace(/[^A-Za-z0-9._-]+/g, '-')}.html`;
        try {
          const path = await uploadToStorage('job-cards', fname, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8');
          await db.run('UPDATE job_cards SET file_path=$1, file_name=$2, original_name=$3, fg_card=$4 WHERE id=$5',
            [path, fname, `${c.job_card_no}.html`, JSON.stringify({ generated: true, stamping, fixture, store_id: fg?.id || null, cut_from: cutFrom }), c.id]);
        } catch (e) {
          renderWarning = `The card${created.length > 1 ? 's were' : ' was'} made, but the printable sheet could not be saved: ${e.message}`;
          await db.run('UPDATE job_cards SET fg_card=$1 WHERE id=$2',
            [JSON.stringify({ generated: true, stamping, fixture, store_id: fg?.id || null, cut_from: cutFrom, render_failed: true }), c.id]);
        }
      }
    }

    // Surface them in production's Today's Work immediately (admin-created, ready to run)
    for (const c of created) {
      try {
        await db.run('INSERT INTO production_day_picks (pick_date, job_card_id, picked_by) VALUES ($1,$2,$3)',
          [TODAY(), c.id, req.user.id]);
      } catch (e) { if (e.code !== '23505') console.error('fg pick failed:', e.message); }
    }

    await db.run("UPDATE orders SET status='job_card_created' WHERE id=$1 AND status='approved'", [order_id]);
    for (const c of created) {
      await logActivity(order_id, c.id, 'job_card_created',
        `Inventory job card ${c.job_card_no} ${generate ? 'made by the app' : 'created'} — ${elements > 1 ? `${c.qty} × ${elements}in1 (${c.store_qty} singles` : `${c.qty} pcs`} drawn from Finished Goods (${cutFrom}${cutFrom !== item.drawing_number ? `, for ${item.drawing_number}` : ''})${elements > 1 ? ')' : ''}, oldest first: ${c.took.map(t => `${t.qty} from ${t.job_card_no || 'a hand entry'}`).join(', ')}`
        + (split ? ` (${describeSplit(parts)}, max ${MAX_CARD_QTY} per card)` : ''), req.user.id);
    }
    res.status(201).json({ id: created[0].id, job_card_no: created[0].job_card_no, split, cards: created, generated: generate, warning: renderWarning });
  } catch (e) {
    console.error('fg job card create error:', e);
    res.status(500).json({ error: 'Failed to create inventory job card' });
  }
});

module.exports = router;
// dispatch.js needs this: marking one card dispatched must recompute the order
// from every card, not stamp it closed.
module.exports.syncOrderStatus = syncOrderStatus;
module.exports.updateJobCardAfterStageChange = updateJobCardAfterStageChange;
module.exports.generateJobCard = generateJobCard;
