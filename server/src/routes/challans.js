// ── Electronic Delivery Challans (owner, 31 Dec 2026) ─────────────────────────
// Accounts make a challan when goods leave without a tax invoice: on the
// Dispatch screen for a card (it then stands in for the invoice), or from
// Dispatch → Delivery Challans for anything else (purchase goods passed on,
// returns, job work, samples). The owner's OK is needed only when a normal
// order — one whose dispatch would need an invoice — goes on a challan
// instead. Numbering, checks and the print: lib/challans.js.
const router = require('express').Router();
const { getDB, logActivity } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { createNotification } = require('./notifications');
const dispatchRoutes = require('./dispatch');
const C = require('../lib/challans');
const { stampForChallan, specimenStamp } = require('../lib/challanStamp');
const PC = require('../lib/platingChallan');

const DISPATCHED = ['dispatched', 'resolved_dispatched', 'repaired_dispatched'];
const LOCK_CHALLAN_NO = 731203;    // one number at a time
// Cards at Dispatch in the app; any other open card is still on the floor or at QC.
const READY = ['qc_approved'];
const STAGE_WORD = (st) => ({ qc_pending: 'at QC pending', inventory_qc: 'at Inventory QC', in_progress: 'in production', pending: 'not started',
  on_hold: 'on hold', product_return: 'a returned product', repair_in_progress: 'in repair' }[st] || `at ${String(st || '').replace(/_/g, ' ')}`);

const LIST_SQL = `SELECT dc.*, dc.challan_date::text AS challan_date, dc.returned_on::text AS returned_on, o.order_code, jc.job_card_no, jc.status AS job_card_status, q.query_no, po.po_number,
    cu.name AS created_by_name, ok.name AS owner_ok_by_name, cx.name AS cancelled_by_name,
    -- A plating challan: its cards — pieces sent on it, back on it (1 Jan 2027:
    -- part lots and part returns) — and the porter money on it.
    CASE WHEN dc.kind = 'plating' THEN (SELECT json_agg(json_build_object('job_card_id', x.job_card_id, 'job_card_no', j.job_card_no,
        'qty', x.sent, 'back', x.back, 'plating_status', j.plating_status,
        's17', COALESCE((SELECT done FROM production_checklist p17 WHERE p17.job_card_id = x.job_card_id AND p17.stage_no = 17), 0),
        'returned', x.back >= x.sent OR COALESCE((SELECT done FROM production_checklist p17 WHERE p17.job_card_id = x.job_card_id AND p17.stage_no = 17), 0) = 1)
        ORDER BY j.job_card_no)
      FROM (SELECT i.job_card_id,
              COALESCE(SUM(i.qty) FILTER (WHERE t.direction = 'sent'), 0)::int AS sent,
              COALESCE(SUM(i.qty) FILTER (WHERE t.direction = 'returned'), 0)::int AS back
            FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
            WHERE i.challan_id = dc.id GROUP BY i.job_card_id) x
      LEFT JOIN job_cards j ON j.id = x.job_card_id WHERE x.sent > 0) END AS plating_cards,
    CASE WHEN dc.kind = 'plating' THEN (SELECT json_agg(json_build_object('direction', t.direction, 'paid_to', t.paid_to,
        'amount', t.transport_cost, 'date', t.trip_date::text) ORDER BY t.id)
      FROM plating_trips t WHERE t.id IN (SELECT trip_id FROM plating_trip_items WHERE challan_id = dc.id)) END AS plating_trips
  FROM delivery_challans dc
  LEFT JOIN orders o ON o.id = dc.order_id
  LEFT JOIN job_cards jc ON jc.id = dc.job_card_id
  LEFT JOIN customer_queries q ON q.id = dc.query_id
  LEFT JOIN purchase_orders po ON po.id = dc.po_id
  LEFT JOIN users cu ON cu.id = dc.created_by
  LEFT JOIN users ok ON ok.id = dc.owner_ok_by
  LEFT JOIN users cx ON cx.id = dc.cancelled_by`;
const withState = (ch) => ch && ({ ...ch, missing: C.missingForDispatch(ch), total_value: Number(ch.total_value) });

router.get('/', authenticate, authorize('accounts', 'owner', 'admin'), async (req, res) => {
  const rows = await getDB().all(`${LIST_SQL} ORDER BY dc.challan_date DESC, dc.id DESC LIMIT 500`);
  res.json(rows.map(withState));
});

// Customers and suppliers, for the consignee picker and for Claude's matching.
async function parties(db) {
  const cust = await db.all(`SELECT id, customer_code AS code, name, COALESCE(NULLIF(TRIM(shipping_address), ''), NULLIF(TRIM(address), ''), billing_address) AS address,
      gst_no FROM customers ORDER BY name`);
  const sup = await db.all('SELECT id, supplier_code AS code, name, address, gst_no FROM suppliers ORDER BY name');
  return [...cust.map(c => ({ ...c, kind: 'customer' })), ...sup.map(s => ({ ...s, kind: 'supplier' }))];
}
// The authorised signatory's stamp printed on every challan. It is her
// signature, so it is not kept in the code: the owner uploads it here once
// and it is stored in the database (app_assets 'edc_stamp').
router.get('/stamp', authenticate, authorize('accounts', 'owner', 'admin'), async (req, res) => {
  const r = await getDB().get(`SELECT mime, updated_at FROM app_assets WHERE key = 'edc_stamp'`).catch(() => null);
  res.json({ has_stamp: !!r, updated_at: r?.updated_at || null });
});
// The owner's look at her stamp — as a SPECIMEN copy; no one, not even the
// owner, can get the clean stamp back out of the app.
router.get('/stamp/image', authenticate, authorize('owner'), async (req, res) => {
  const raw = await C.loadStamp(getDB());
  if (!raw) return res.status(404).end();
  const s = await specimenStamp(raw).catch(() => null);
  if (!s) return res.status(500).end();
  res.set('Cache-Control', 'no-store');
  res.type(s.mime).send(Buffer.from(s.b64, 'base64'));
});
const stampUpload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 } }).single('stamp');
router.put('/stamp', authenticate, authorize('owner'), (req, res, next) => stampUpload(req, res, (err) => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The image is too big — use one under 3 MB.' : 'Could not read the image.' });
  next();
}), async (req, res) => {
  const f = req.file;
  if (!f || !['image/png', 'image/jpeg'].includes(f.mimetype)) return res.status(400).json({ error: 'Choose a PNG or JPG image of the stamp.' });
  await getDB().run(`INSERT INTO app_assets (key, mime, data, updated_by, updated_at) VALUES ('edc_stamp', $1, $2, $3, NOW())
    ON CONFLICT (key) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [f.mimetype, f.buffer, req.user.id]);
  C.forgetStamp();
  res.json({ ok: true });
});

router.get('/parties', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  res.json(await parties(getDB()));
});

// Open customer queries, to link a standalone challan to one (a replacement
// sent by hand: the query stays open — owner, 31 Dec 2026, DII).
router.get('/queries', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  res.json(await getDB().all(`SELECT q.id, q.query_no, q.subject, o.order_code, c.customer_code, c.id AS customer_id
    FROM customer_queries q LEFT JOIN orders o ON o.id = q.order_id LEFT JOIN customers c ON c.id = o.customer_id
    WHERE q.status NOT IN ('resolved', 'closed') ORDER BY q.id DESC LIMIT 200`));
});

// Job cards a challan can be made for from Delivery Challans: any card not yet
// dispatched or closed — also one still in production or at QC pending, as
// the goods can leave before the app shows the card at Dispatch (owner,
// 31 Dec 2026). The challan is then found when the card reaches Dispatch.
const CLOSED = [...DISPATCHED, 'cancelled', 'replaced', 'rejected', 'scrapped', 'completed'];
router.get('/cards', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  res.json(await getDB().all(`SELECT jc.id, jc.job_card_no, jc.status, jc.qty, o.order_code, c.customer_code, c.name AS customer_name
    FROM job_cards jc JOIN orders o ON o.id = jc.order_id LEFT JOIN customers c ON c.id = o.customer_id
    WHERE jc.status <> ALL($1::text[]) AND (jc.job_card_no ILIKE $2 OR o.order_code ILIKE $2 OR c.customer_code ILIKE $2 OR c.name ILIKE $2)
    ORDER BY jc.id DESC LIMIT 25`, [CLOSED, `%${q}%`]));
});

// Purchase orders, for a purchase challan (owner, 31 Dec 2026: "let them add
// the purchase number of which PO").
router.get('/pos', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  res.json(await getDB().all(`SELECT po.id, po.po_number, po.status, po.created_at::date::text AS po_date, s.id AS supplier_id, s.name AS supplier_name
    FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.status NOT IN ('draft', 'rejected') ORDER BY po.id DESC LIMIT 300`));
});

// The form for a card at Dispatch: who it goes to and what, from the order.
router.get('/prefill', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const db = getDB();
  const id = parseInt(req.query.job_card_id, 10);
  if (!(id > 0)) return res.status(400).json({ error: 'No job card was given.' });
  const jc = await db.get(`SELECT jc.*, o.order_code, o.customer_id, oi.drawing_number, oi.product_code, oi.wattage, oi.voltage
    FROM job_cards jc JOIN orders o ON o.id = jc.order_id LEFT JOIN order_items oi ON oi.id = jc.order_item_id WHERE jc.id=$1`, [id]);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  const cust = jc.customer_id ? await db.get(`SELECT id, customer_code, name,
      COALESCE(NULLIF(TRIM(shipping_address), ''), NULLIF(TRIM(address), ''), billing_address) AS address, gst_no FROM customers WHERE id=$1`, [jc.customer_id]) : null;
  const exempt = await dispatchRoutes.invoiceExemptReason(db, jc);
  const existing = await dispatchRoutes.latestChallan(db, jc.id);
  const description = jc.product_name || jc.drawing_number || jc.drawing_no || jc.job_card_no;
  // The HSN the last challan used for the same goods, if any.
  const last = await db.get(`SELECT l->>'hsn' AS hsn FROM delivery_challans dc, jsonb_array_elements(dc.lines) l
    WHERE LOWER(l->>'description') = LOWER($1) AND COALESCE(l->>'hsn', '') <> '' ORDER BY dc.id DESC LIMIT 1`, [description]).catch(() => null);
  const qty = jc.qc_dispatch_qty != null ? Number(jc.qc_dispatch_qty) : Number(jc.qty);
  const rating = [jc.wattage && `${Number(jc.wattage)} W`, jc.voltage && `${Number(jc.voltage)} V`].filter(Boolean).join(', ');
  res.json({
    job_card: { id: jc.id, job_card_no: jc.job_card_no, order_code: jc.order_code, status: jc.status, closed: CLOSED.includes(jc.status) },
    exempt, needs_owner_ok: !exempt && req.user.role !== 'owner',
    not_at_dispatch: !READY.includes(jc.status) && !CLOSED.includes(jc.status) ? STAGE_WORD(jc.status) : null,
    existing: existing ? withState(existing) : null,
    form: {
      customer_id: cust?.id || null,
      consignee_name: cust?.name || '', consignee_address: cust?.address || '', consignee_gstin: String(cust?.gst_no || '').trim().toUpperCase(),
      place_of_supply: C.placeOfSupply(cust?.gst_no),
      reason: exempt ? 'return_replacement' : '',
      details: exempt ? `${exempt === 'repaired return' ? 'Repaired goods returned' : 'Replacement goods sent'} against order ${jc.order_code}; already invoiced on the original dispatch.` : '',
      lines: [{ description, sub: [rating, `Order ${jc.order_code} · Job card ${jc.job_card_no}`].filter(Boolean).join(' · '),
        hsn: last?.hsn || '', qty, unit: 'Nos', weight_kg: '', value: '', incl_gst: false }],
    },
  });
});

// "Tell Claude the details": the form filled from her words, to check.
router.post('/fill', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const words = String(req.body?.text || '').trim();
  if (words.length < 10) return res.status(400).json({ error: 'Write a little more — who it goes to, what, how many and the value.' });
  const db = getDB();
  try {
    const list = await parties(db);
    const r = await C.fillFromText(words, { parties: list });
    if (r.error) return res.status(400).json({ error: r.error });
    const f = r.value;
    // The matching party's address and GSTIN from the app, where she did not write them.
    const match = f.party_match ? list.find(p => p.name.toLowerCase() === String(f.party_match).toLowerCase()) : null;
    const form = {
      customer_id: match?.kind === 'customer' ? match.id : null,
      supplier_id: match?.kind === 'supplier' ? match.id : null,
      consignee_name: match?.name || f.consignee_name || '',
      consignee_address: f.consignee_address || match?.address || '',
      consignee_gstin: String(f.consignee_gstin || match?.gst_no || '').trim().toUpperCase(),
      challan_date: /^\d{4}-\d{2}-\d{2}$/.test(f.challan_date || '') ? f.challan_date : '',
      transporter: f.transporter || '', lr_no: f.lr_no || '', vehicle_no: f.vehicle_no || '', eway_bill_no: f.eway_bill_no || '',
      packages: f.packages || '', reason: f.reason || '', reason_other: f.reason_other || '', details: f.details || '',
      lines: f.lines.map(l => ({ description: l.description || '', sub: l.sub || '', hsn: l.hsn || '', qty: l.qty ?? '', unit: l.unit || 'Nos',
        weight_kg: l.weight_kg ?? '', value: l.value ?? '', incl_gst: !!l.incl_gst })),
    };
    form.place_of_supply = C.placeOfSupply(form.consignee_gstin);
    res.json({ form, unclear: f.unclear, matched: match ? `${match.kind === 'supplier' ? 'Supplier' : 'Customer'} ${match.name}` : null });
  } catch (e) {
    console.error('[challans] fill failed:', e.message);
    res.status(500).json({ error: 'Could not fill the form just now — fill it by hand, or try again.' });
  }
});

router.post('/', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const db = getDB();
  const c = C.clean(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const v = c.value;
  let kind = 'standalone', orderId = null, jc = null, needsOk = false;
  const jobCardId = parseInt(req.body?.job_card_id, 10) || null;
  if (jobCardId) {
    jc = await db.get('SELECT * FROM job_cards WHERE id=$1', [jobCardId]);
    if (!jc) return res.status(404).json({ error: 'Job card not found' });
    if (DISPATCHED.includes(jc.status)) return res.status(400).json({ error: `${jc.job_card_no} is already dispatched.` });
    if (CLOSED.includes(jc.status)) return res.status(400).json({ error: `${jc.job_card_no} is closed (${jc.status.replace(/_/g, ' ')}) — nothing goes out on it.` });
    const has = await dispatchRoutes.latestChallan(db, jc.id);
    if (has) return res.status(400).json({ error: `${jc.job_card_no} already has delivery challan ${has.challan_no} — cancel it first to make a new one.` });
    const inv = await db.get(`SELECT id FROM dispatch_documents WHERE job_card_id=$1 AND doc_type='invoice' LIMIT 1`, [jc.id]);
    if (inv) return res.status(400).json({ error: `${jc.job_card_no} already has an invoice — no delivery challan is needed.` });
    kind = 'dispatch';
    orderId = jc.order_id;
    if (!v.customer_id && !v.supplier_id) v.customer_id = (await db.get('SELECT customer_id FROM orders WHERE id=$1', [jc.order_id]))?.customer_id || null;
    needsOk = !(await dispatchRoutes.invoiceExemptReason(db, jc));
  }
  if (v.po_id) {
    const po = await db.get('SELECT id, po_number, supplier_id FROM purchase_orders WHERE id=$1', [v.po_id]);
    if (!po) return res.status(400).json({ error: 'That purchase order no longer exists.' });
    if (!v.customer_id && !v.supplier_id) v.supplier_id = po.supplier_id || null;
  }
  if (v.query_id) {
    const q = await db.get('SELECT id, order_id FROM customer_queries WHERE id=$1', [v.query_id]);
    if (!q) return res.status(400).json({ error: 'That customer query no longer exists.' });
    orderId = orderId || q.order_id;
  }
  const isOwner = req.user.role === 'owner';
  try {
    const out = await db.withTransaction(async (client) => {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_CHALLAN_NO]);
      const fy = C.fyOf(v.challan_date);
      const { rows: [m] } = await client.query('SELECT COALESCE(MAX(seq), 0)::int AS n FROM delivery_challans WHERE fy=$1', [fy]);
      const seq = Math.max(m.n + 1, C.START_SEQ[fy] || 1);
      const no = C.challanNo(fy, seq);
      const { rows: [r] } = await client.query(`INSERT INTO delivery_challans (challan_no, fy, seq, challan_date, kind, job_card_id, order_id, query_id,
          customer_id, supplier_id, consignee_name, consignee_address, consignee_gstin, place_of_supply, transporter, lr_no, vehicle_no,
          eway_bill_no, packages, reason, reason_other, details, lines, total_value, needs_owner_ok, owner_ok_by, owner_ok_at, created_by,
          po_id, card_status_at_issue)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30) RETURNING id`,
        [no, fy, seq, v.challan_date, kind, jc?.id || null, orderId, v.query_id, v.customer_id, v.supplier_id, v.consignee_name,
          v.consignee_address || null, v.consignee_gstin || null, v.place_of_supply, v.transporter || null, v.lr_no || null, v.vehicle_no || null,
          v.eway_bill_no || null, v.packages || null, v.reason, v.reason_other || null, v.details || null, JSON.stringify(v.lines), v.total_value,
          needsOk, needsOk && isOwner ? req.user.id : null, needsOk && isOwner ? new Date() : null, req.user.id,
          v.po_id, jc?.status || null]);
      if (orderId) {
        await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
          [orderId, jc?.id || null, `Delivery challan ${no} made — ${C.REASONS[v.reason]}, ₹${C.fmtMoney(v.total_value)}, to ${v.consignee_name}`
            + (jc && !READY.includes(jc.status) ? ` — made while the card was still ${STAGE_WORD(jc.status)}` : '')
            + (needsOk && !isOwner ? ' — waiting for the owner\'s OK (no invoice on a normal order)' : ''), req.user.id]);
      }
      return { id: r.id, challan_no: no };
    });
    if (needsOk && !isOwner) {
      try {
        const owners = await db.all(`SELECT id FROM users WHERE role='owner'`);
        const label = jc ? `${jc.job_card_no}` : v.consignee_name;
        for (const u of owners) {
          await createNotification(db, {
            userId: u.id, type: 'challan_ok', sourceUserId: req.user.id,
            title: `OK needed: ${label} to go on a delivery challan, no invoice`,
            body: `${out.challan_no} — ${v.consignee_name}, ₹${C.fmtMoney(v.total_value)} (${C.REASONS[v.reason]}${v.details ? `: ${v.details.slice(0, 140)}` : ''}). A normal order normally needs an invoice; the goods cannot be dispatched on this challan until you give your OK.`,
            link: `/delivery-challans?open=${out.id}`,
          });
        }
      } catch (e) { console.error('[challans] owner notify failed:', e.message); }
    }
    res.status(201).json({ ...out, needs_owner_ok: needsOk && !isOwner });
  } catch (e) {
    if (e.code === '55P03') return res.status(503).json({ error: 'Another challan is being numbered — try again in a moment.' });
    if (e.code === '42P01') return res.status(503).json({ error: 'The app is finishing an update — nothing was saved. Try again in a few minutes.' });
    throw e;
  }
});

router.get('/:id', authenticate, authorize('accounts', 'owner', 'admin'), async (req, res) => {
  const ch = await getDB().get(`${LIST_SQL} WHERE dc.id=$1`, [req.params.id]);
  if (!ch) return res.status(404).json({ error: 'Challan not found' });
  res.json(withState(ch));
});

// Production prints the plating challans it makes at "In Plating"; every
// other challan stays with accounts, the owner and admin.
router.get('/:id/print', authenticate, authorize('accounts', 'owner', 'admin', 'production'), async (req, res) => {
  const ch = await getDB().get(`SELECT dc.*, dc.challan_date::text AS challan_date, po.po_number FROM delivery_challans dc
    LEFT JOIN purchase_orders po ON po.id = dc.po_id WHERE dc.id=$1`, [req.params.id]);
  if (!ch) return res.status(404).json({ error: 'Challan not found' });
  if (req.user.role === 'production' && ch.kind !== 'plating') return res.status(403).json({ error: 'Access denied' });
  // A plating challan carries no stamp — the letters VMS sign it (owner, 31 Dec 2026).
  if (ch.kind === 'plating') {
    res.set('Cache-Control', 'no-store');
    return res.type('html').send(C.renderChallanHtml(ch, { sign: 'VMS' }));
  }
  if (ch.needs_owner_ok && !ch.owner_ok_at && ch.status === 'issued') {
    return res.status(400).json({ error: `${ch.challan_no} is waiting for the owner's OK — it can be printed once she gives it.` });
  }
  // Never the clean stamp: a copy with this challan's number and date across it.
  let stamp = null;
  if (ch.status === 'issued') {
    try { stamp = await stampForChallan(await C.loadStamp(getDB()), ch); }
    catch (e) { console.error('[challans] stamp:', e.message); stamp = null; }
  }
  res.set('Cache-Control', 'no-store');
  res.type('html').send(C.renderChallanHtml(ch, { stamp }));
});

// Transport details come in later (LR, vehicle, e-way bill — the e-way bill is
// made with the challan number), so these stay editable while it is issued.
// The goods, consignee and reason are fixed: a wrong one is cancelled and made again.
router.put('/:id/transport', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const db = getDB();
  const ch = await db.get('SELECT * FROM delivery_challans WHERE id=$1', [req.params.id]);
  if (!ch) return res.status(404).json({ error: 'Challan not found' });
  if (ch.status !== 'issued') return res.status(400).json({ error: `${ch.challan_no} is cancelled.` });
  const b = req.body || {};
  const s = (k, max) => (b[k] === undefined ? ch[k] : (String(b[k] ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null));
  const next = { transporter: s('transporter', 120), lr_no: s('lr_no', 60), vehicle_no: s('vehicle_no', 30), eway_bill_no: s('eway_bill_no', 30), packages: s('packages', 200) };
  if (next.vehicle_no) next.vehicle_no = next.vehicle_no.toUpperCase();
  const changed = Object.keys(next).filter(k => (next[k] || null) !== (ch[k] || null));
  if (!changed.length) return res.json({ message: 'Nothing changed' });
  await db.run(`UPDATE delivery_challans SET transporter=$1, lr_no=$2, vehicle_no=$3, eway_bill_no=$4, packages=$5, updated_at=NOW() WHERE id=$6`,
    [next.transporter, next.lr_no, next.vehicle_no, next.eway_bill_no, next.packages, ch.id]);
  const words = { transporter: 'transporter', lr_no: 'LR no.', vehicle_no: 'vehicle no.', eway_bill_no: 'e-way bill no.', packages: 'packages' };
  if (ch.order_id) await logActivity(ch.order_id, ch.job_card_id, 'delivery_challan', `Delivery challan ${ch.challan_no}: ${changed.map(k => `${words[k]} ${next[k] || '(blank)'}`).join(', ')}`, req.user.id);
  res.json({ message: 'Saved' });
});

router.post('/:id/ok', authenticate, authorize('owner'), async (req, res) => {
  const db = getDB();
  const ch = await db.get('SELECT * FROM delivery_challans WHERE id=$1', [req.params.id]);
  if (!ch) return res.status(404).json({ error: 'Challan not found' });
  if (ch.status !== 'issued') return res.status(400).json({ error: `${ch.challan_no} is cancelled.` });
  if (!ch.needs_owner_ok || ch.owner_ok_at) return res.json({ message: 'No OK needed' });
  await db.run('UPDATE delivery_challans SET owner_ok_by=$1, owner_ok_at=NOW(), updated_at=NOW() WHERE id=$2', [req.user.id, ch.id]);
  if (ch.order_id) await logActivity(ch.order_id, ch.job_card_id, 'delivery_challan', `Owner gave the OK for delivery challan ${ch.challan_no} (no invoice)`, req.user.id);
  try {
    if (ch.created_by && ch.created_by !== req.user.id) {
      await createNotification(db, { userId: ch.created_by, type: 'challan_ok_given', sourceUserId: req.user.id,
        title: `OK given: delivery challan ${ch.challan_no}`, body: `${ch.consignee_name} — it can be printed and dispatched now.`,
        link: `/delivery-challans?open=${ch.id}` });
    }
  } catch (e) { console.error('[challans] ok notify failed:', e.message); }
  res.json({ message: 'OK given' });
});

router.post('/:id/cancel', authenticate, authorize('accounts', 'owner'), async (req, res) => {
  const db = getDB();
  const reason = String(req.body?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (reason.length < 3) return res.status(400).json({ error: 'Say why it is cancelled.' });
  const ch = await db.get(`SELECT dc.*, jc.status AS job_card_status FROM delivery_challans dc LEFT JOIN job_cards jc ON jc.id = dc.job_card_id WHERE dc.id=$1`, [req.params.id]);
  if (!ch) return res.status(404).json({ error: 'Challan not found' });
  if (ch.status === 'cancelled') return res.json({ message: 'Already cancelled' });
  // A plating challan also takes back its porter entry and the cards' "In Plating".
  if (ch.kind === 'plating') {
    try {
      const r = await PC.cancel(db, ch, reason, req.user);
      if (r.error) return res.status(400).json({ error: r.error });
      return res.json({ message: 'Cancelled' });
    } catch (e) {
      if (e.code === '55P03') return res.status(503).json({ error: 'Someone else is saving the same thing — try again in a moment.' });
      throw e;
    }
  }
  if (ch.kind === 'dispatch' && DISPATCHED.includes(ch.job_card_status) && req.user.role !== 'owner') {
    return res.status(403).json({ error: 'The goods already left on this challan — only the owner can cancel it.' });
  }
  await db.run(`UPDATE delivery_challans SET status='cancelled', cancel_reason=$1, cancelled_by=$2, cancelled_at=NOW(), updated_at=NOW() WHERE id=$3`,
    [reason, req.user.id, ch.id]);
  if (ch.order_id) await logActivity(ch.order_id, ch.job_card_id, 'delivery_challan', `Delivery challan ${ch.challan_no} cancelled: ${reason}`, req.user.id);
  res.json({ message: 'Cancelled' });
});

module.exports = router;
