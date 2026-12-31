// ── Plating challans (owner, 31 Dec 2026) ─────────────────────────────────────
// Goods sent to a plater leave on a RETURNABLE delivery challan (job work):
//  • production ticks stage 16 "In Plating" — picks the plater, ticks any other
//    cards going on the same trip, enters the porter and what was paid; or
//    accounts make it from Delivery Challans → Plating.
//  • the porter's money is taken from Cash in Hand as Plating Transportation,
//    linked to the challan (the old send/return tracker in the Account
//    Statement is gone, so one bill can never be entered twice).
//  • stage 17 "Plating Completed" enters the return trip's porter and money;
//    when every card on the challan is back, the challan shows Returned.
// No stamp on a plating challan — the letters VMS sign it (owner).
// Peena Traders (Teflon) keeps the goods: that challan is not returnable.
const C = require('./challans');
const P = require('./plating');

const LOCK_CHALLAN_NO = 731203;            // the same lock routes/challans.js numbers under
const CLOSED = ['dispatched', 'resolved_dispatched', 'repaired_dispatched', 'cancelled', 'replaced', 'rejected', 'scrapped', 'completed'];
const MAX_LINES = 15;

const s = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const ids = (a) => [...new Set((Array.isArray(a) ? a : []).map(n => parseInt(n, 10)).filter(n => n > 0))];
// Lazy: routes/jobCards requires this file for its undo checks.
const afterStage = (db, cardId, userId) => require('../routes/jobCards').updateJobCardAfterStageChange(db, cardId, userId);

// A card as the challan needs it. net_qty is what is in the card now (the
// same rule as the job card list: remakes only replace rejections).
const CARD_SQL = `SELECT jc.id, jc.job_card_no, jc.qty, jc.status, jc.is_fg, jc.plating_status, jc.order_id, jc.order_item_id,
    jc.product_name, jc.drawing_no, o.order_code, o.status AS order_status, c.customer_code,
    oi.drawing_number, oi.product_code, oi.plating_instructions, oi.wattage, oi.voltage,
    GREATEST(jc.qty
      - COALESCE((SELECT SUM(rejection_qty) FROM production_checklist x WHERE x.job_card_id = jc.id), 0)
      + LEAST(COALESCE((SELECT SUM(remade_qty) FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no <> 29), 0),
              COALESCE((SELECT SUM(rejection_qty) FROM production_checklist x WHERE x.job_card_id = jc.id), 0)), 0)::int AS net_qty,
    COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 16), 0) AS s16,
    COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 17), 0) AS s17
  FROM job_cards jc JOIN orders o ON o.id = jc.order_id
  LEFT JOIN order_items oi ON oi.id = jc.order_item_id LEFT JOIN customers c ON c.id = o.customer_id`;

const describe = (jc) => s(jc.product_name || jc.drawing_number || jc.drawing_no || jc.job_card_no, 200);
const coating = (jc) => {
  const t = String(jc.plating_instructions || '');
  if (/teflon|ptfe/i.test(t)) return 'Teflon Coating';
  if (/electro/i.test(t)) return 'Electropolish';
  if (/nick/i.test(t)) return 'Nickel Plating';
  return '';
};

// What each card's goods were last sent at, per piece, and the HSN used — so
// the next challan for the same heater starts with them.
async function lastValues(db, descriptions) {
  const out = {};
  if (!descriptions.length) return out;
  const rows = await db.all(`SELECT DISTINCT ON (LOWER(l->>'description')) LOWER(l->>'description') AS d,
      (l->>'value')::numeric / NULLIF((l->>'qty')::numeric, 0) AS per_pc, l->>'hsn' AS hsn
    FROM delivery_challans dc, jsonb_array_elements(dc.lines) l
    WHERE dc.status = 'issued' AND LOWER(l->>'description') = ANY($1::text[])
    ORDER BY LOWER(l->>'description'), dc.id DESC`, [descriptions.map(d => d.toLowerCase())]).catch(() => []);
  for (const r of rows) out[r.d] = { per_pc: r.per_pc != null ? round2(r.per_pc) : null, hsn: r.hsn || '' };
  return out;
}

async function withLast(db, cards) {
  const last = await lastValues(db, [...new Set(cards.map(describe))]);
  return cards.map(c => {
    const l = last[describe(c).toLowerCase()] || {};
    return { ...c, description: describe(c), coating: coating(c), last_value_pc: l.per_pc ?? null, last_hsn: l.hsn || '' };
  });
}

// Cards that can go to a plater now: open, not at a plater already, with a
// Nickel / Electropolish / Teflon instruction. A card whose "In Plating" was
// ticked without a challan (before this, or if it failed) is still listed.
async function sendable(db, { q = '' } = {}) {
  const term = s(q, 60);
  const rows = await db.all(`${CARD_SQL}
    WHERE jc.status <> ALL($1::text[]) AND jc.status <> 'on_hold' AND NOT COALESCE(jc.is_fg, FALSE)
      AND COALESCE(jc.plating_status, '') <> 'out_for_plating'
      AND oi.plating_instructions ~* $2 AND o.status <> ALL($1::text[])
      AND COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 17), 0) = 0
      ${term ? 'AND (jc.job_card_no ILIKE $3 OR o.order_code ILIKE $3 OR c.customer_code ILIKE $3 OR oi.drawing_number ILIKE $3)' : ''}
    ORDER BY jc.id DESC LIMIT 80`, term ? [CLOSED, P.PLATING_MATCH_SQL, `%${term}%`] : [CLOSED, P.PLATING_MATCH_SQL]);
  return withLast(db, rows);
}

async function cardRows(db, cardIds) {
  return withLast(db, await db.all(`${CARD_SQL} WHERE jc.id = ANY($1) ORDER BY jc.job_card_no`, [cardIds]));
}

// ── Sending ──────────────────────────────────────────────────────────────────
// Checks everything and builds the challan; nothing is saved. { error } | { value }
async function checkSend(db, body) {
  const b = body || {};
  await P.loadVendors(db, { fresh: true });
  const vendorId = parseInt(b.vendor_id, 10);
  const vendor = vendorId > 0 ? await db.get('SELECT * FROM plating_vendors WHERE id=$1', [vendorId]) : null;
  if (!vendor || !vendor.active) return { error: 'Pick the plater the goods go to.' };
  if (!String(vendor.address || '').trim()) {
    return { error: `${vendor.name} has no address yet — add it in Delivery Challans → Platers (owner or accounts), then make the challan.` };
  }
  const placeOfSupply = s(vendor.place_of_supply, 80) || C.placeOfSupply(vendor.gstin) || 'Gujarat (24)';
  const porter = s(b.porter, 120);
  if (!porter) return { error: 'Enter the porter (who is taking the goods).' };
  const amount = b.amount === '' || b.amount == null ? NaN : round2(String(b.amount).replace(/[,₹\s]/g, ''));
  if (!(amount >= 0)) return { error: 'Enter what the porter was paid (0 if nothing).' };
  if (amount > 20000) return { error: `₹${amount} for a porter looks wrong — check the amount.` };
  const date = s(b.date, 10) || C.todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > C.todayIst()) return { error: 'The date cannot be after today.' };

  const lineIn = new Map((Array.isArray(b.lines) ? b.lines : []).map(l => [parseInt(l?.job_card_id, 10), l]));
  const cardIds = ids(b.card_ids?.length ? b.card_ids : [...lineIn.keys()]);
  if (!cardIds.length) return { error: 'Pick the job cards going to the plater.' };
  if (cardIds.length > MAX_LINES) return { error: `One challan holds up to ${MAX_LINES} job cards — make a second challan for the rest.` };
  const cards = await cardRows(db, cardIds);
  if (cards.length !== cardIds.length) return { error: 'Some of the job cards no longer exist — refresh and pick again.' };

  const lines = [];
  for (const jc of cards) {
    if (jc.is_fg) return { error: `${jc.job_card_no} is a finished-goods card — it does not go for plating.` };
    if (CLOSED.includes(jc.status)) return { error: `${jc.job_card_no} is closed (${jc.status.replace(/_/g, ' ')}).` };
    if (jc.status === 'on_hold') return { error: `${jc.job_card_no} is on hold — the owner must approve before work continues.` };
    if (jc.plating_status === 'out_for_plating') return { error: `${jc.job_card_no} is already at a plater.` };
    const l = lineIn.get(jc.id) || {};
    const qty = l.qty === '' || l.qty == null ? jc.net_qty : Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1) return { error: `${jc.job_card_no}: enter how many pieces go (a whole number).` };
    if (qty > Math.max(jc.net_qty, Number(jc.qty) || 0)) return { error: `${jc.job_card_no}: ${qty} pieces is more than the card holds (${jc.net_qty}).` };
    const value = l.value === '' || l.value == null ? NaN : Number(String(l.value).replace(/[,₹\s]/g, ''));
    if (!(value > 0)) return { error: `${jc.job_card_no}: enter the value of the goods in ₹ (it prints on the challan for transport).` };
    const hsn = s(l.hsn ?? jc.last_hsn, 12);
    if (hsn && !/^\d{4}(\d{2}){0,2}$/.test(hsn)) return { error: `${jc.job_card_no}: the HSN code is 4, 6 or 8 digits.` };
    const rating = [jc.wattage && `${Number(jc.wattage)} W`, jc.voltage && `${Number(jc.voltage)} V`].filter(Boolean).join(', ');
    lines.push({ jc, qty, row: {
      description: jc.description,
      sub: [rating, `Order ${jc.order_code} · Job card ${jc.job_card_no}`, jc.coating].filter(Boolean).join(' · '),
      hsn, qty, unit: 'Nos', weight_kg: null, value: round2(value), incl_gst: false,
    } });
  }
  const returnable = !vendor.one_way;
  const coatings = [...new Set(cards.map(c => c.coating).filter(Boolean))];
  const what = coatings.length ? coatings.join(' / ') : 'plating';
  const c = C.clean({
    challan_date: date, consignee_name: vendor.name, consignee_address: vendor.address, consignee_gstin: vendor.gstin || '',
    place_of_supply: placeOfSupply, transporter: porter, vehicle_no: s(b.vehicle_no, 30), reason: 'job_work',
    details: returnable
      ? `Sent for ${what} (job work). RETURNABLE — the goods are to be returned to us after ${what.toLowerCase()}.`
      : `Sent for ${what}. Not returnable — the goods stay with ${vendor.name}.`,
    lines: lines.map(l => l.row),
  });
  if (c.error) return { error: c.error };
  return { value: { vendor, returnable, porter, amount, date, vehicle_no: s(b.vehicle_no, 30).toUpperCase(), lines, challan: c.value } };
}

// order_items.plating_status follows its cards (the most "out" one wins).
async function syncItems(client, itemIds) {
  const list = [...new Set(itemIds.filter(Boolean))];
  if (!list.length) return;
  await client.query(`UPDATE order_items oi SET plating_status = COALESCE((
      SELECT CASE
        WHEN bool_or(j.plating_status = 'out_for_plating') THEN 'out_for_plating'
        WHEN bool_or(j.plating_status = 'transferred')     THEN 'transferred'
        WHEN bool_or(j.plating_status = 'returned')        THEN 'returned'
      END FROM job_cards j WHERE j.order_item_id = oi.id AND j.plating_status IS NOT NULL
    ), oi.plating_status) WHERE oi.id = ANY($1)`, [list]);
}

// Ticks stage 16/17 on cards where it is not ticked yet; returns those ticked.
async function tickStage(client, cardIds, stageNo, vendorName, userId) {
  const ticked = [];
  for (const id of cardIds) {
    const { rows: [r] } = await client.query('SELECT done FROM production_checklist WHERE job_card_id=$1 AND stage_no=$2', [id, stageNo]);
    if (r && Number(r.done) === 1) continue;
    await client.query(`INSERT INTO production_checklist (job_card_id, stage_no, done, worker_name, done_at, updated_by, updated_at)
      VALUES ($1, $2, 1, $3, NOW(), $4, NOW())
      ON CONFLICT (job_card_id, stage_no) DO UPDATE SET done = 1,
        worker_name = COALESCE(NULLIF(production_checklist.worker_name, ''), EXCLUDED.worker_name),
        done_at = COALESCE(production_checklist.done_at, NOW()), updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [id, stageNo, stageNo === 16 ? vendorName : null, userId]);
    ticked.push(id);
  }
  return ticked;
}

async function send(db, v, user) {
  const cardIds = v.lines.map(l => l.jc.id);
  const out = await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    // Someone else may have sent one of these cards a moment ago.
    const { rows: now } = await client.query('SELECT id, job_card_no, plating_status FROM job_cards WHERE id = ANY($1) FOR UPDATE', [cardIds]);
    const busy = now.find(r => r.plating_status === 'out_for_plating');
    if (busy) { const e = new Error(`${busy.job_card_no} was just sent to a plater — refresh.`); e.status = 409; throw e; }
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_CHALLAN_NO]);
    const ch = v.challan;
    const fy = C.fyOf(ch.challan_date);
    const { rows: [m] } = await client.query('SELECT COALESCE(MAX(seq), 0)::int AS n FROM delivery_challans WHERE fy=$1', [fy]);
    const seq = Math.max(m.n + 1, C.START_SEQ[fy] || 1);
    const no = C.challanNo(fy, seq);
    const { rows: [dc] } = await client.query(`INSERT INTO delivery_challans (challan_no, fy, seq, challan_date, kind, consignee_name,
        consignee_address, consignee_gstin, place_of_supply, transporter, vehicle_no, reason, details, lines, total_value,
        needs_owner_ok, created_by, returnable, plating_vendor_id)
      VALUES ($1,$2,$3,$4,'plating',$5,$6,$7,$8,$9,$10,'job_work',$11,$12,$13,FALSE,$14,$15,$16) RETURNING id`,
      [no, fy, seq, ch.challan_date, ch.consignee_name, ch.consignee_address, ch.consignee_gstin || null, ch.place_of_supply,
        ch.transporter, ch.vehicle_no || null, ch.details, JSON.stringify(ch.lines), ch.total_value, user.id, v.returnable, v.vendor.id]);
    const n = cardIds.length;
    let entryId = null;
    if (v.amount > 0) {
      const { rows: [pe] } = await client.query(`INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
        VALUES ($1,'expense','Plating Transportation',$2,$3,$4,'cash',TRUE,$5) RETURNING id`,
        [v.date, `Plating transport (${v.returnable ? 'to plater' : 'transfer'}) — ${no} · ${n} card${n > 1 ? 's' : ''} · ${v.vendor.name}`, v.porter, v.amount, user.id]);
      entryId = pe.id;
    }
    const { rows: [tr] } = await client.query(`INSERT INTO plating_trips (direction, vendor, paid_to, transport_cost, trip_date, petty_cash_entry_id, created_by, challan_id, vehicle_no, made_from)
      VALUES ('sent',$1,$2,$3,$4,$5,$6,$7,$8,'challan') RETURNING id`,
      [v.vendor.name, v.porter, v.amount, v.date, entryId, user.id, dc.id, v.vehicle_no || null]);
    for (const l of v.lines) {
      await client.query('INSERT INTO plating_trip_items (trip_id, order_item_id, job_card_id, qty, challan_id) VALUES ($1,$2,$3,$4,$5)',
        [tr.id, l.jc.order_item_id, l.jc.id, l.qty, dc.id]);
    }
    await client.query('UPDATE job_cards SET plating_status=$1 WHERE id = ANY($2)', [P.sentStatus(v.vendor.name), cardIds]);
    await syncItems(client, v.lines.map(l => l.jc.order_item_id));
    const ticked = await tickStage(client, cardIds, 16, v.vendor.name, user.id);
    for (const l of v.lines) {
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [l.jc.order_id, l.jc.id, `Sent for plating to ${v.vendor.name} on challan ${no} — ${l.qty} pcs${v.returnable ? ' (returnable)' : ''}; porter ${v.porter}, ₹${C.fmtMoney(v.amount)}`, user.id]);
    }
    return { id: dc.id, challan_no: no, ticked };
  });
  for (const id of out.ticked) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { id: out.id, challan_no: out.challan_no };
}

// ── Coming back ──────────────────────────────────────────────────────────────
// The challan a card is out on (its latest 'sent' trip), and the other cards
// of that challan still at the plater — for the stage 17 form.
async function outOn(db, cardId) {
  const t = await db.get(`SELECT t.id AS trip_id, t.vendor, t.trip_date::text AS sent_on, t.challan_id, dc.challan_no, dc.status AS challan_status
    FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id LEFT JOIN delivery_challans dc ON dc.id = t.challan_id
    WHERE i.job_card_id = $1 AND t.direction = 'sent' ORDER BY t.id DESC LIMIT 1`, [cardId]);
  const me = await db.get('SELECT id, job_card_no, plating_status FROM job_cards WHERE id=$1', [cardId]);
  if (!me) return null;
  let others = [];
  if (t?.challan_id) {
    others = await db.all(`SELECT DISTINCT j.id, j.job_card_no, i.qty FROM plating_trip_items i JOIN plating_trips st ON st.id = i.trip_id
      JOIN job_cards j ON j.id = i.job_card_id
      WHERE st.challan_id = $1 AND st.direction = 'sent' AND j.id <> $2 AND j.plating_status = 'out_for_plating'
      ORDER BY j.job_card_no`, [t.challan_id, cardId]);
  }
  return { out: me.plating_status === 'out_for_plating', vendor: t?.vendor || null, sent_on: t?.sent_on || null,
    challan_id: t?.challan_id || null, challan_no: t?.challan_no || null, others };
}

async function checkReturn(db, body) {
  const b = body || {};
  const cardIds = ids(b.card_ids);
  if (!cardIds.length) return { error: 'Pick the job cards that came back.' };
  const porter = s(b.porter, 120);
  if (!porter) return { error: 'Enter the porter (who brought the goods back).' };
  const amount = b.amount === '' || b.amount == null ? NaN : round2(String(b.amount).replace(/[,₹\s]/g, ''));
  if (!(amount >= 0)) return { error: 'Enter what the porter was paid (0 if nothing).' };
  if (amount > 20000) return { error: `₹${amount} for a porter looks wrong — check the amount.` };
  const date = s(b.date, 10) || C.todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > C.todayIst()) return { error: 'The date cannot be after today.' };
  const cards = await db.all(`SELECT jc.id, jc.job_card_no, jc.order_id, jc.order_item_id, jc.plating_status,
      (SELECT t.vendor FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id WHERE i.job_card_id = jc.id AND t.direction = 'sent' ORDER BY t.id DESC LIMIT 1) AS vendor,
      (SELECT t.challan_id FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id WHERE i.job_card_id = jc.id AND t.direction = 'sent' ORDER BY t.id DESC LIMIT 1) AS challan_id
    FROM job_cards jc WHERE jc.id = ANY($1) ORDER BY jc.job_card_no`, [cardIds]);
  if (cards.length !== cardIds.length) return { error: 'Some of the job cards no longer exist — refresh.' };
  for (const c of cards) if (c.plating_status !== 'out_for_plating') return { error: `${c.job_card_no} is not at a plater in the app.` };
  const vendors = [...new Set(cards.map(c => c.vendor || ''))];
  if (vendors.length > 1) return { error: `These cards are at different platers (${vendors.filter(Boolean).join(', ')}) — enter each plater's return on its own.` };
  return { value: { cards, vendor: vendors[0] || null, porter, amount, date, vehicle_no: s(b.vehicle_no, 30).toUpperCase() } };
}

async function markReturnedChallans(client, challanIds, date) {
  for (const id of [...new Set(challanIds.filter(Boolean))]) {
    const { rows: [r] } = await client.query(`SELECT COUNT(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM plating_trip_items ri JOIN plating_trips rt ON rt.id = ri.trip_id
        WHERE rt.direction = 'returned' AND ri.challan_id = $1 AND ri.job_card_id = si.job_card_id))::int AS still_out
      FROM plating_trip_items si JOIN plating_trips st ON st.id = si.trip_id WHERE st.challan_id = $1 AND st.direction = 'sent'`, [id]);
    await client.query('UPDATE delivery_challans SET returned_on = $1, updated_at = NOW() WHERE id = $2',
      [Number(r.still_out) === 0 ? date : null, id]);
  }
}

async function ret(db, v, user) {
  const cardIds = v.cards.map(c => c.id);
  const nos = [...new Set(v.cards.map(c => c.challan_id).filter(Boolean))];
  const out = await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: now } = await client.query('SELECT id, job_card_no, plating_status FROM job_cards WHERE id = ANY($1) FOR UPDATE', [cardIds]);
    const gone = now.find(r => r.plating_status !== 'out_for_plating');
    if (gone) { const e = new Error(`${gone.job_card_no} was just marked back — refresh.`); e.status = 409; throw e; }
    const { rows: names } = nos.length ? await client.query('SELECT challan_no FROM delivery_challans WHERE id = ANY($1) ORDER BY id', [nos]) : { rows: [] };
    const label = names.map(r => r.challan_no).join(', ');
    const n = cardIds.length;
    let entryId = null;
    if (v.amount > 0) {
      const { rows: [pe] } = await client.query(`INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
        VALUES ($1,'expense','Plating Transportation',$2,$3,$4,'cash',TRUE,$5) RETURNING id`,
        [v.date, `Plating transport (return) — ${label ? `${label} · ` : ''}${n} card${n > 1 ? 's' : ''}${v.vendor ? ` · ${v.vendor}` : ''}`, v.porter, v.amount, user.id]);
      entryId = pe.id;
    }
    const { rows: [tr] } = await client.query(`INSERT INTO plating_trips (direction, vendor, paid_to, transport_cost, trip_date, petty_cash_entry_id, created_by, challan_id, vehicle_no, made_from)
      VALUES ('returned',$1,$2,$3,$4,$5,$6,$7,$8,'challan') RETURNING id`,
      [v.vendor, v.porter, v.amount, v.date, entryId, user.id, nos.length === 1 ? nos[0] : null, v.vehicle_no || null]);
    for (const c of v.cards) {
      await client.query('INSERT INTO plating_trip_items (trip_id, order_item_id, job_card_id, challan_id) VALUES ($1,$2,$3,$4)',
        [tr.id, c.order_item_id, c.id, c.challan_id || null]);
    }
    await client.query(`UPDATE job_cards SET plating_status='returned' WHERE id = ANY($1)`, [cardIds]);
    await syncItems(client, v.cards.map(c => c.order_item_id));
    await markReturnedChallans(client, nos, v.date);
    const ticked = await tickStage(client, cardIds, 17, null, user.id);
    for (const c of v.cards) {
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [c.order_id, c.id, `Back from plating${c.vendor ? ` (${c.vendor})` : ''}${label ? ` — challan ${label}` : ''}; porter ${v.porter}, ₹${C.fmtMoney(v.amount)}`, user.id]);
    }
    return { ticked };
  });
  for (const id of out.ticked) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { ok: true };
}

// ── Undoing ──────────────────────────────────────────────────────────────────
// The issued plating challan a card is at the plater on, if any — "In
// Plating" cannot be unticked while it stands (accounts cancel the challan).
async function liveChallanFor(db, cardId) {
  return db.get(`SELECT dc.id, dc.challan_no FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
      JOIN delivery_challans dc ON dc.id = t.challan_id JOIN job_cards j ON j.id = i.job_card_id
    WHERE i.job_card_id = $1 AND t.direction = 'sent' AND t.made_from = 'challan' AND dc.status = 'issued'
      AND j.plating_status IN ('out_for_plating', 'transferred')
      AND t.id = (SELECT MAX(t2.id) FROM plating_trip_items i2 JOIN plating_trips t2 ON t2.id = i2.trip_id WHERE i2.job_card_id = $1)
    LIMIT 1`, [cardId]);
}

// The state a card is in after its latest trip other than `skipTripId`.
async function statusBefore(client, cardId, skipTripId) {
  const { rows: [p] } = await client.query(`SELECT t.direction, t.vendor FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
    WHERE i.job_card_id = $1 AND t.id <> $2 ORDER BY t.id DESC LIMIT 1`, [cardId, skipTripId]);
  return p ? P.statusAfterTrip(p.direction, p.vendor) : null;
}

// Unticking "Plating Completed" takes this card off its return trip; the
// porter's money goes too when no other card was on that trip.
async function undoReturnFor(db, cardId, userId) {
  return db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: [t] } = await client.query(`SELECT t.id, t.petty_cash_entry_id, i.id AS item_id, i.challan_id, j.order_id, j.order_item_id, j.job_card_no
      FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id JOIN job_cards j ON j.id = i.job_card_id
      WHERE i.job_card_id = $1 ORDER BY t.id DESC LIMIT 1`, [cardId]);
    if (!t) return null;
    const { rows: [trip] } = await client.query('SELECT direction, made_from FROM plating_trips WHERE id=$1', [t.id]);
    if (trip.direction !== 'returned' || trip.made_from !== 'challan') return null;
    await client.query('DELETE FROM plating_trip_items WHERE id=$1', [t.item_id]);
    const { rows: [left] } = await client.query('SELECT COUNT(*)::int AS n FROM plating_trip_items WHERE trip_id=$1', [t.id]);
    let moneyGone = false;
    if (left.n === 0) {
      await client.query('DELETE FROM plating_trips WHERE id=$1', [t.id]);
      if (t.petty_cash_entry_id) { await client.query('DELETE FROM petty_cash_entries WHERE id=$1', [t.petty_cash_entry_id]); moneyGone = true; }
    }
    await client.query(`UPDATE job_cards SET plating_status='out_for_plating' WHERE id=$1`, [cardId]);
    await syncItems(client, [t.order_item_id]);
    if (t.challan_id) await client.query('UPDATE delivery_challans SET returned_on = NULL, updated_at = NOW() WHERE id=$1', [t.challan_id]);
    await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
      [t.order_id, cardId, `Plating Completed undone on ${t.job_card_no} — back at the plater in the app${moneyGone ? '; the return porter entry was removed from the Account Statement' : ''}`, userId]);
    return { moneyGone };
  });
}

// Cancelling a plating challan: the goods did not go on it. The porter entry
// leaves the Account Statement, the cards come off the plater and "In
// Plating" is unticked so production can tick it again for a new challan.
async function cancel(db, ch, reason, user) {
  const back = await db.get(`SELECT COUNT(*)::int AS n FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
    WHERE t.direction = 'returned' AND i.challan_id = $1`, [ch.id]);
  if (back.n > 0) return { error: `Goods on ${ch.challan_no} already came back — untick "Plating Completed" on those cards first.` };
  await P.loadVendors(db, { fresh: true });
  const cards = await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: trips } = await client.query(`SELECT id, petty_cash_entry_id FROM plating_trips WHERE challan_id=$1 AND direction='sent'`, [ch.id]);
    const affected = [];
    for (const t of trips) {
      const { rows: items } = await client.query(`SELECT i.job_card_id, j.order_id, j.order_item_id, j.job_card_no FROM plating_trip_items i
        JOIN job_cards j ON j.id = i.job_card_id WHERE i.trip_id=$1`, [t.id]);
      for (const it of items) {
        await client.query('UPDATE job_cards SET plating_status=$1 WHERE id=$2', [await statusBefore(client, it.job_card_id, t.id), it.job_card_id]);
        const { rows: [s17] } = await client.query('SELECT done FROM production_checklist WHERE job_card_id=$1 AND stage_no=17', [it.job_card_id]);
        if (!s17 || Number(s17.done) !== 1) {
          await client.query(`UPDATE production_checklist SET done=0, done_at=NULL, updated_by=$2, updated_at=NOW() WHERE job_card_id=$1 AND stage_no=16`, [it.job_card_id, user.id]);
        }
        affected.push(it);
      }
      await client.query('DELETE FROM plating_trips WHERE id=$1', [t.id]);
      if (t.petty_cash_entry_id) await client.query('DELETE FROM petty_cash_entries WHERE id=$1', [t.petty_cash_entry_id]);
    }
    await syncItems(client, affected.map(a => a.order_item_id));
    await client.query(`UPDATE delivery_challans SET status='cancelled', cancel_reason=$1, cancelled_by=$2, cancelled_at=NOW(), updated_at=NOW() WHERE id=$3`,
      [reason, user.id, ch.id]);
    for (const a of affected) {
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [a.order_id, a.job_card_id, `Plating challan ${ch.challan_no} cancelled: ${reason} — In Plating unticked on ${a.job_card_no}; the porter entry was removed`, user.id]);
    }
    return affected.map(a => a.job_card_id);
  });
  for (const id of [...new Set(cards)]) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { ok: true };
}

module.exports = { sendable, cardRows, checkSend, send, outOn, checkReturn, ret, liveChallanFor, undoReturnFor, cancel, CLOSED };
