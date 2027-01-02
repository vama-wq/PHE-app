const router = require('express').Router();
const { getDB, logActivity } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');

// Only nickel-plating / electropolish / teflon-coating items go to an external
// vendor (Buffing / No Plating stay in-house); one-way vendors never return the
// goods. Both rules live in lib/plating.js so the delete/unwind path agrees.
const { PLATING_MATCH_SQL, loadVendors, forgetVendors } = require('../lib/plating');
const C = require('../lib/challans');
// Terminal / not-yet-started orders are excluded; everything else is "active".
const INACTIVE_ORDER_STATES = ['dispatched', 'resolved_dispatched', 'rejected'];

// Eligible items for a Sent or Returned trip.
//  • sent     → plating items NOT currently out (null / returned)
//  • returned → only items currently out_for_plating (legacy untracked items
//               are surfaced on the SEND side; a one-off data fix marks any
//               known already-at-plating item as out_for_plating).
router.get('/eligible', authenticate, authorize('accounts', 'owner', 'admin'), async (req, res) => {
  try {
    const db = getDB();
    const direction = req.query.direction === 'returned' ? 'returned' : 'sent';
    // Sent → anything not currently out at a vendor. A 'transferred' item stays
    // sendable: one order item often ships in several consignments (partial
    // dispatch splits and remakes share the parent's order_item_id), so a later
    // batch must still be recordable. Returned → only what is actually out.
    // Keyed on the CARD: an item over 50 pieces runs as several cards whose
    // batches reach the plater at different times, and a flag on the item could
    // not record the second while the first was out.
    // Sent → any card not currently at a vendor. A 'transferred' card stays
    // sendable (a one-way vendor keeps the goods, so no return is expected).
    // Returned → only what is actually out.
    const statusCond = direction === 'sent'
      ? `(jc.plating_status IS NULL OR jc.plating_status <> 'out_for_plating')`
      : `jc.plating_status = 'out_for_plating'`;
    const rows = await db.all(`
      SELECT jc.id AS job_card_id, jc.job_card_no, jc.qty AS card_qty, jc.plating_status,
             oi.id AS order_item_id, oi.drawing_number, oi.product_code, oi.quantity,
             oi.plating_instructions,
             o.id AS order_id, o.order_code, o.status AS order_status,
             c.customer_code, c.name AS customer_name,
             (SELECT pt.vendor FROM plating_trip_items pti JOIN plating_trips pt ON pt.id = pti.trip_id
              WHERE pti.job_card_id = jc.id AND pt.direction = 'sent' ORDER BY pt.id DESC LIMIT 1) AS last_vendor
      FROM job_cards jc
      JOIN order_items oi ON oi.id = jc.order_item_id
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE oi.plating_instructions ~* $1
        AND o.status <> ALL($2)
        AND ${statusCond}
      ORDER BY o.order_code, jc.job_card_no`,
      [PLATING_MATCH_SQL, INACTIVE_ORDER_STATES]);
    res.json(rows);
  } catch (e) {
    console.error('plating eligible error:', e);
    res.status(500).json({ error: 'Failed to load eligible items' });
  }
});

// ── Plating challans (owner, 31 Dec 2026) ─────────────────────────────────────
// The old send/return tracker in the Account Statement is retired: plating
// trips are entered with the plating challan — at stage 16 "In Plating" and
// stage 17 "Plating Completed" in production, or by accounts from Delivery
// Challans. lib/platingChallan.js.
const PC = require('../lib/platingChallan');
const MAKERS = ['production', 'accounts', 'owner', 'admin'];
const fail = (res, e, what) => {
  if (e.status) return res.status(e.status).json({ error: e.message });
  if (e.code === '55P03') return res.status(503).json({ error: 'Someone else is saving the same thing — try again in a moment.' });
  if (e.code === '42P01' || e.code === '42703') return res.status(503).json({ error: 'The app is finishing an update — nothing was saved. Try again in a few minutes.' });
  console.error(`[plating] ${what}:`, e);
  return res.status(500).json({ error: `Could not ${what} — nothing was saved.` });
};

// The plater list (name, address, GSTIN): everyone sees it; owner and accounts keep it.
router.get('/vendors', authenticate, async (req, res) => {
  const list = await loadVendors(getDB(), { fresh: true });
  res.json(list.map(v => ({ id: v.id, name: v.name, address: v.address || '', shipping_address: v.shipping_address || '', gstin: v.gstin || '', place_of_supply: v.place_of_supply || '',
    phone: v.phone || '', one_way: !!v.one_way, active: v.active !== false, ready: !!String(v.address || '').trim(),
    // The plater's saved payment QR — only the people who pay platers see it.
    ...(['owner', 'accounts'].includes(req.user.role) ? { payment_qr: v.payment_qr_file || '' } : {}) })));
});
function vendorBody(b) {
  const t = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const v = { name: t(b.name, 80), address: String(b.address ?? '').replace(/\r/g, '').trim().slice(0, 600),
    shipping_address: String(b.shipping_address ?? '').replace(/\r/g, '').trim().slice(0, 600), gstin: t(b.gstin, 20).toUpperCase(),
    place_of_supply: t(b.place_of_supply, 80), phone: t(b.phone, 80), one_way: !!b.one_way, active: b.active !== false };
  if (!v.name) return { error: 'Enter the plater\'s name.' };
  if (v.gstin && !C.GSTIN_RE.test(v.gstin)) return { error: `"${v.gstin}" is not a valid GSTIN — check it, or leave it blank.` };
  if (!v.place_of_supply) v.place_of_supply = C.placeOfSupply(v.gstin);
  // The same as the bill address = no separate shipping address.
  if (v.shipping_address.replace(/\s+/g, ' ').toLowerCase() === v.address.replace(/\s+/g, ' ').toLowerCase()) v.shipping_address = '';
  return { value: v };
}
router.post('/vendors', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  const c = vendorBody(req.body || {});
  if (c.error) return res.status(400).json({ error: c.error });
  const v = c.value;
  try {
    const r = await getDB().get(`INSERT INTO plating_vendors (name, address, gstin, place_of_supply, phone, one_way, active, updated_by, shipping_address)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [v.name, v.address || null, v.gstin || null, v.place_of_supply || null, v.phone || null, v.one_way, v.active, req.user.id, v.shipping_address || null]);
    forgetVendors();
    await logActivity(null, null, 'plating_vendor', `Plater added: ${v.name}`, req.user.id);
    res.status(201).json({ id: r.id });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: `${v.name} is already on the list.` });
    return fail(res, e, 'add the plater');
  }
});
router.put('/vendors/:id', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  const db = getDB();
  const old = await db.get('SELECT * FROM plating_vendors WHERE id=$1', [req.params.id]);
  if (!old) return res.status(404).json({ error: 'Plater not found' });
  const c = vendorBody({ ...old, ...req.body });
  if (c.error) return res.status(400).json({ error: c.error });
  const v = c.value;
  try {
    await db.run(`UPDATE plating_vendors SET name=$1, address=$2, gstin=$3, place_of_supply=$4, phone=$5, one_way=$6, active=$7, updated_by=$8, updated_at=NOW(), shipping_address=$10 WHERE id=$9`,
      [v.name, v.address || null, v.gstin || null, v.place_of_supply || null, v.phone || null, v.one_way, v.active, req.user.id, old.id, v.shipping_address || null]);
    forgetVendors();
    await logActivity(null, null, 'plating_vendor', `Plater updated: ${v.name}${v.name !== old.name ? ` (was ${old.name})` : ''}`, req.user.id);
    res.json({ message: 'Saved' });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: `${v.name} is already on the list.` });
    return fail(res, e, 'save the plater');
  }
});

// Cards that can go to a plater now (for the challan's card list).
router.get('/sendable', authenticate, authorize(...MAKERS), async (req, res) => {
  try { res.json(await PC.sendable(getDB(), { q: req.query.q })); } catch (e) { fail(res, e, 'load the cards'); }
});
// One card as the challan needs it (stage 16 form: this card's line).
router.get('/cards/:id', authenticate, authorize(...MAKERS), async (req, res) => {
  const [c] = await PC.cardRows(getDB(), [parseInt(req.params.id, 10) || 0]);
  if (!c) return res.status(404).json({ error: 'Job card not found' });
  res.json(c);
});
// Where a card's pieces are (stage 16/17 forms): every challan it went on and
// what is still out on them.
router.get('/cards/:id/out', authenticate, authorize(...MAKERS), async (req, res) => {
  const r = await PC.outOn(getDB(), parseInt(req.params.id, 10) || 0);
  if (!r) return res.status(404).json({ error: 'Job card not found' });
  res.json(r);
});
// One challan's pieces still at the plater (accounts: "Goods came back").
router.get('/challans/:id/out', authenticate, authorize(...MAKERS), async (req, res) => {
  const r = await PC.outOfChallan(getDB(), parseInt(req.params.id, 10) || 0);
  if (!r) return res.status(404).json({ error: 'Plating challan not found' });
  res.json(r);
});
// The challan this plater's goods would join (made in the last 30 minutes).
router.get('/open-challan', authenticate, authorize(...MAKERS), async (req, res) => {
  try {
    const id = parseInt(req.query.vendor_id, 10);
    res.json(id > 0 ? PC.openSummary(await PC.openChallan(getDB(), id)) : null);
  } catch (e) { fail(res, e, 'look for an open challan'); }
});
// The production list's note per card ("10 of 20 at … · 10 still here").
router.get('/notes', authenticate, async (req, res) => {
  try { res.json(await PC.notes(getDB())); } catch (e) { fail(res, e, 'load the plating notes'); }
});

// Send to the plater: makes the returnable challan (or adds to the open one),
// takes the porter's money from Cash in Hand, ticks "In Plating" on cards with
// no piece left here. check_only → just the checks, and which cards it completes.
router.post('/send', authenticate, authorize(...MAKERS), async (req, res) => {
  const db = getDB();
  try {
    const c = await PC.checkSend(db, req.body);
    if (c.error) return res.status(400).json({ error: c.error, code: c.code });
    if (req.body?.check_only) return res.json({ ok: true, completes: c.value.completes, join: c.value.join, total_value: c.value.challan.total_value });
    res.status(201).json(await PC.send(db, c.value, req.user));
  } catch (e) { if (e.code && e.status) return res.status(e.status).json({ error: e.message, code: e.code }); fail(res, e, 'make the plating challan'); }
});
// Back from the plater: pieces per challan, the return porter's money, ticks
// "Plating Completed" when every piece is back. check_only → which it completes.
router.post('/return', authenticate, authorize(...MAKERS), async (req, res) => {
  const db = getDB();
  try {
    const c = await PC.checkReturn(db, req.body);
    if (c.error) return res.status(400).json({ error: c.error });
    if (req.body?.check_only) return res.json({ ok: true, completes: c.completes });
    res.json(await PC.ret(db, c.value, req.user));
  } catch (e) { fail(res, e, 'enter the return'); }
});
// Take one card off a plating challan (owner, accounts).
router.post('/challans/:id/remove-card', authenticate, authorize('owner', 'accounts', 'admin'), async (req, res) => {
  try {
    const r = await PC.removeCard(getDB(), parseInt(req.params.id, 10) || 0, parseInt(req.body?.job_card_id, 10) || 0, req.body?.reason, req.user);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ message: 'Taken off the challan' });
  } catch (e) { fail(res, e, 'take the card off the challan'); }
});

// Trip history with what each carried and its share of the transport. A trip
// carries job cards now; older rows name only their order item.
router.get('/trips', authenticate, authorize('accounts', 'owner', 'admin'), async (req, res) => {
  try {
    const db = getDB();
    const trips = await db.all(`
      SELECT pt.*, u.name AS created_by_name,
        (SELECT COUNT(*) FROM plating_trip_items x WHERE x.trip_id = pt.id) AS item_count
      FROM plating_trips pt LEFT JOIN users u ON u.id = pt.created_by
      ORDER BY pt.trip_date DESC, pt.id DESC LIMIT 200`);
    for (const t of trips) {
      // Trips before card-level tracking name no card; those rows still show
      // their item, so the history reads the same as it always did.
      t.items = await db.all(`
        SELECT oi.id AS order_item_id, oi.drawing_number, oi.product_code, o.order_code,
               pti.job_card_id, jc.job_card_no, jc.qty AS card_qty
        FROM plating_trip_items pti
        LEFT JOIN order_items oi ON oi.id = pti.order_item_id
        LEFT JOIN orders o ON o.id = oi.order_id
        LEFT JOIN job_cards jc ON jc.id = pti.job_card_id
        WHERE pti.trip_id = $1 ORDER BY jc.job_card_no NULLS LAST, oi.id`, [t.id]);
      const n = Number(t.item_count) || 1;
      t.per_item_share = Math.round((Number(t.transport_cost) / n) * 100) / 100;
    }
    res.json(trips);
  } catch (e) {
    console.error('plating trips error:', e);
    res.status(500).json({ error: 'Failed to load plating trips' });
  }
});

module.exports = router;
