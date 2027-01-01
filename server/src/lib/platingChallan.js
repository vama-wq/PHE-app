// ── Plating challans (owner, 31 Dec 2026; pieces + grouping 1 Jan 2027) ───────
// Goods sent to a plater leave on a RETURNABLE delivery challan (job work):
//  • production ticks stage 16 "In Plating" — picks the plater, ticks any other
//    cards going on the same trip, enters the porter and what was paid; or
//    accounts make it from Delivery Challans → Plating.
//  • the porter's money is taken from Cash in Hand as Plating Transportation,
//    linked to the challan (the old send/return tracker in the Account
//    Statement is gone, so one bill can never be entered twice).
//  • stage 17 "Plating Completed" enters the return trip's porter and money.
// No stamp on a plating challan — the letters VMS sign it (owner).
// Peena Traders (Teflon) keeps the goods: that challan is not returnable.
//
// Owner, 1 Jan 2027:
//  • cards sent to the SAME plater within 30 minutes of a challan go on that
//    challan (same number, download the updated copy); the porter is asked
//    once. A different plater, 30 minutes gone, goods already coming back, or
//    a full challan → a new one. Whoever sends can still choose a new challan.
//  • part of a lot can go: the pieces default to everything still here; if 10
//    of 20 go, the challan is for 10 and the card stays before "In Plating"
//    with a note until the other 10 go. "In Plating" ticks when every piece
//    has gone, "Plating Completed" when every piece is back.
//  • part of a challan can come back: pieces are counted per challan. Pieces
//    the plater damaged or kept are entered as a rejection at Plating
//    Completed (the normal rule, with the photo) — they need not come back.
//
// Pieces are counted from plating_trip_items.qty on trips made here
// (made_from = 'challan'). Cards the old tracker sent (no pieces) come back
// the old way, card by card.
const C = require('./challans');
const P = require('./plating');

const LOCK_CHALLAN_NO = 731203;            // the same lock routes/challans.js numbers under
const CLOSED = ['dispatched', 'resolved_dispatched', 'repaired_dispatched', 'cancelled', 'replaced', 'rejected', 'scrapped', 'completed'];
const MAX_LINES = 15;
const GROUP_MINUTES = 30;

const s = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const ids = (a) => [...new Set((Array.isArray(a) ? a : []).map(n => parseInt(n, 10)).filter(n => n > 0))];
const err = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
// Lazy: routes/jobCards requires this file for its undo checks.
const afterStage = (db, cardId, userId) => require('../routes/jobCards').updateJobCardAfterStageChange(db, cardId, userId);

// Pieces of one card on challans made here: sent, kept by a one-way plater, back.
const PIECES = (ref) => `
    COALESCE((SELECT SUM(pi.qty) FROM plating_trip_items pi JOIN plating_trips pt ON pt.id = pi.trip_id
      WHERE pi.job_card_id = ${ref} AND pt.direction = 'sent' AND pt.made_from = 'challan'), 0)::int AS sent_pcs,
    COALESCE((SELECT SUM(pi.qty) FROM plating_trip_items pi JOIN plating_trips pt ON pt.id = pi.trip_id JOIN delivery_challans pd ON pd.id = pi.challan_id
      WHERE pi.job_card_id = ${ref} AND pt.direction = 'sent' AND pt.made_from = 'challan' AND NOT pd.returnable), 0)::int AS kept_pcs,
    COALESCE((SELECT SUM(pi.qty) FROM plating_trip_items pi JOIN plating_trips pt ON pt.id = pi.trip_id
      WHERE pi.job_card_id = ${ref} AND pt.direction = 'returned' AND pt.made_from = 'challan'), 0)::int AS back_pcs`;

// net_qty is what is in the card now (the same rule as the job card list:
// remakes only replace rejections).
const NET = (ref) => `GREATEST((SELECT qty FROM job_cards WHERE id = ${ref})
      - COALESCE((SELECT SUM(rejection_qty) FROM production_checklist x WHERE x.job_card_id = ${ref}), 0)
      + LEAST(COALESCE((SELECT SUM(remade_qty) FROM production_checklist x WHERE x.job_card_id = ${ref} AND x.stage_no <> 29), 0),
              COALESCE((SELECT SUM(rejection_qty) FROM production_checklist x WHERE x.job_card_id = ${ref}), 0)), 0)::int`;

const CARD_SQL = `SELECT jc.id, jc.job_card_no, jc.qty, jc.status, jc.is_fg, jc.plating_status, jc.order_id, jc.order_item_id,
    jc.product_name, jc.drawing_no, o.order_code, o.status AS order_status, c.customer_code,
    oi.drawing_number, oi.product_code, oi.plating_instructions, oi.wattage, oi.voltage,
    ${NET('jc.id')} AS net_qty,
    COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 16), 0) AS s16,
    COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 17), 0) AS s17,
    ${PIECES('jc.id')}
  FROM job_cards jc JOIN orders o ON o.id = jc.order_id
  LEFT JOIN order_items oi ON oi.id = jc.order_item_id LEFT JOIN customers c ON c.id = o.customer_id`;

// What the piece counts mean for a card.
function pieces(c) {
  const net = Number(c.net_qty) || 0;
  const sent = Number(c.sent_pcs) || 0, kept = Number(c.kept_pcs) || 0, back = Number(c.back_pcs) || 0;
  // Sent by the old tracker (no pieces counted): it comes back the old way.
  const legacyOut = sent === 0 && c.plating_status === 'out_for_plating';
  // A piece rejected after it went (damaged at the plater, entered at Plating
  // Completed) is no longer in the card, so it is not counted as at the plater.
  return { ...c, net_qty: net, sent_pcs: sent, kept_pcs: kept, back_pcs: back,
    at_plater: Math.max(Math.min(sent - kept - back, net - kept - back), 0), to_send: legacyOut ? 0 : Math.max(net - sent, 0), legacy_out: legacyOut };
}
// Every piece the card now holds is back (or kept by a one-way plater);
// `pendingRej` = a rejection typed at Plating Completed but not saved yet.
const allBack = (p, extraBack = 0, pendingRej = 0) =>
  p.to_send === 0 && p.sent_pcs > 0 && p.back_pcs + p.kept_pcs + extraBack >= p.net_qty - pendingRej;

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
  return cards.map(c0 => {
    const c = pieces(c0);
    const l = last[describe(c).toLowerCase()] || {};
    return { ...c, description: describe(c), coating: coating(c), last_value_pc: l.per_pc ?? null, last_hsn: l.hsn || '' };
  });
}

// Cards that can go to a plater now: open, with pieces still here, with a
// Nickel / Electropolish / Teflon instruction. A card whose "In Plating" was
// ticked without a challan (before this, or if it failed) is still listed.
async function sendable(db, { q = '' } = {}) {
  const term = s(q, 60);
  const rows = await db.all(`SELECT * FROM (${CARD_SQL}
      WHERE jc.status <> ALL($1::text[]) AND jc.status <> 'on_hold' AND NOT COALESCE(jc.is_fg, FALSE)
        AND oi.plating_instructions ~* $2 AND o.status <> ALL($1::text[])
        AND COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 17), 0) = 0
        ${term ? 'AND (jc.job_card_no ILIKE $3 OR o.order_code ILIKE $3 OR c.customer_code ILIKE $3 OR oi.drawing_number ILIKE $3)' : ''}
    ) x WHERE x.net_qty > x.sent_pcs AND NOT (COALESCE(x.plating_status, '') = 'out_for_plating' AND x.sent_pcs = 0)
    ORDER BY x.id DESC LIMIT 80`, term ? [CLOSED, P.PLATING_MATCH_SQL, `%${term}%`] : [CLOSED, P.PLATING_MATCH_SQL]);
  return withLast(db, rows);
}

async function cardRows(db, cardIds) {
  return withLast(db, await db.all(`${CARD_SQL} WHERE jc.id = ANY($1) ORDER BY jc.job_card_no`, [cardIds]));
}

// The plating challan for this plater that can still take cards: made in the
// last 30 minutes, not cancelled, nothing on it come back yet.
async function openChallan(db, vendorId, challanId = null, { client = null } = {}) {
  const q = `SELECT dc.id, dc.challan_no, dc.challan_date::text AS challan_date, dc.transporter, dc.vehicle_no, dc.lines, dc.total_value,
      dc.returnable, dc.consignee_name, dc.consignee_address, dc.ship_to_address, dc.consignee_gstin, dc.place_of_supply, dc.details, dc.eway_bill_no,
      to_char(dc.created_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS made_at,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (dc.created_at + interval '${GROUP_MINUTES} minutes' - NOW())) / 60))::int AS minutes_left
    FROM delivery_challans dc
    WHERE dc.kind = 'plating' AND dc.status = 'issued' AND dc.plating_vendor_id = $1
      AND dc.created_at > NOW() - interval '${GROUP_MINUTES} minutes'
      AND NOT EXISTS (SELECT 1 FROM plating_trip_items r JOIN plating_trips rt ON rt.id = r.trip_id
                      WHERE rt.direction = 'returned' AND r.challan_id = dc.id)
      ${challanId ? 'AND dc.id = $2' : ''}
    ORDER BY dc.id DESC LIMIT 1${client ? ' FOR UPDATE OF dc' : ''}`;
  const params = challanId ? [vendorId, challanId] : [vendorId];
  if (client) { const { rows } = await client.query(q, params); return rows[0] || null; }
  return db.get(q, params);
}
const openSummary = (ch) => ch && ({
  id: ch.id, challan_no: ch.challan_no, made_at: ch.made_at, minutes_left: ch.minutes_left, porter: ch.transporter || '',
  lines: (ch.lines || []).length, total_value: Number(ch.total_value) || 0, full: (ch.lines || []).length >= MAX_LINES,
});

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
  const joinId = parseInt(b.join_challan_id, 10) || null;
  const join = joinId ? await openChallan(db, vendor.id, joinId) : null;
  if (joinId && !join) {
    return { error: 'That challan cannot take more cards now (30 minutes have passed, or goods on it already came back) — enter the porter to make a new challan.', code: 'JOIN_CLOSED' };
  }
  const placeOfSupply = s(vendor.place_of_supply, 80) || C.placeOfSupply(vendor.gstin) || 'Gujarat (24)';
  let porter = '', amount = 0, date;
  if (join) {
    date = join.challan_date;                 // the porter and the money went in with the first card
  } else {
    porter = s(b.porter, 120);
    if (!porter) return { error: 'Enter the porter (who is taking the goods).' };
    amount = b.amount === '' || b.amount == null ? NaN : round2(String(b.amount).replace(/[,₹\s]/g, ''));
    if (!(amount >= 0)) return { error: 'Enter what the porter was paid (0 if nothing).' };
    if (amount > 20000) return { error: `₹${amount} for a porter looks wrong — check the amount.` };
    date = s(b.date, 10) || C.todayIst();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > C.todayIst()) return { error: 'The date cannot be after today.' };
  }

  const lineIn = new Map((Array.isArray(b.lines) ? b.lines : []).map(l => [parseInt(l?.job_card_id, 10), l]));
  const cardIds = ids(b.card_ids?.length ? b.card_ids : [...lineIn.keys()]);
  if (!cardIds.length) return { error: 'Pick the job cards going to the plater.' };
  if (cardIds.length > MAX_LINES) return { error: `One challan holds up to ${MAX_LINES} job cards — make a second challan for the rest.` };
  const cards = await cardRows(db, cardIds);
  if (cards.length !== cardIds.length) return { error: 'Some of the job cards no longer exist — refresh and pick again.' };

  // A rejection typed at "In Plating" but not saved yet (it saves with the tick).
  const pending = b.pending_rejected && typeof b.pending_rejected === 'object' ? b.pending_rejected : {};
  const lines = [];
  for (const jc of cards) {
    if (jc.is_fg) return { error: `${jc.job_card_no} is a finished-goods card — it does not go for plating.` };
    if (CLOSED.includes(jc.status)) return { error: `${jc.job_card_no} is closed (${jc.status.replace(/_/g, ' ')}).` };
    if (jc.status === 'on_hold') return { error: `${jc.job_card_no} is on hold — the owner must approve before work continues.` };
    if (jc.legacy_out) return { error: `${jc.job_card_no} is already at a plater.` };
    if (jc.to_send < 1) return { error: `${jc.job_card_no}: every piece has already gone to the plater.` };
    const rej = Math.max(parseInt(pending[jc.id], 10) || 0, 0);
    const canGo = jc.to_send - rej;
    if (rej && canGo < 1) return { error: `${jc.job_card_no}: all ${jc.to_send} pieces still here are entered as rejected — nothing goes to the plater.` };
    const l = lineIn.get(jc.id) || {};
    const qty = l.qty === '' || l.qty == null ? canGo : Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1) return { error: `${jc.job_card_no}: enter how many pieces go (a whole number).` };
    if (rej && qty > canGo) return { error: `${jc.job_card_no}: ${rej} entered as rejected, so ${canGo} can go (not ${qty}).` };
    if (qty > jc.to_send) {
      return { error: jc.sent_pcs > 0
        ? `${jc.job_card_no}: only ${jc.to_send} piece${jc.to_send > 1 ? 's are' : ' is'} still here — ${jc.sent_pcs} already went to the plater.`
        : `${jc.job_card_no}: ${qty} pieces is more than the card holds (${jc.net_qty}).` };
    }
    const value = l.value === '' || l.value == null ? NaN : Number(String(l.value).replace(/[,₹\s]/g, ''));
    if (!(value > 0)) return { error: `${jc.job_card_no}: enter the value of the goods in ₹ (it prints on the challan for transport).` };
    const hsn = s(l.hsn ?? jc.last_hsn, 12);
    if (hsn && !/^\d{4}(\d{2}){0,2}$/.test(hsn)) return { error: `${jc.job_card_no}: the HSN code is 4, 6 or 8 digits.` };
    const rating = [jc.wattage && `${Number(jc.wattage)} W`, jc.voltage && `${Number(jc.voltage)} V`].filter(Boolean).join(', ');
    lines.push({ jc, qty, rest: canGo - qty, row: {
      job_card_id: jc.id, description: jc.description,
      sub: [rating, `Order ${jc.order_code} · Job card ${jc.job_card_no}`, jc.coating].filter(Boolean).join(' · '),
      hsn, qty, unit: 'Nos', weight_kg: null, value: round2(value), incl_gst: false,
    } });
  }

  // The challan's lines: this trip's, or the open challan's with these added
  // (a card already on it gets its pieces added to its own line).
  let rows = lines.map(l => ({ ...l.row }));
  let all = cards;
  if (join) {
    rows = (join.lines || []).map(r => ({ ...r }));
    for (const l of lines) {
      const mine = rows.find(r => Number(r.job_card_id) === l.jc.id);
      if (mine) { mine.qty = Number(mine.qty) + l.qty; mine.value = round2(Number(mine.value) + l.row.value); if (!mine.hsn && l.row.hsn) mine.hsn = l.row.hsn; }
      else rows.push({ ...l.row });
    }
    if (rows.length > MAX_LINES) {
      return { error: `${join.challan_no} already has ${join.lines.length} lines and holds ${MAX_LINES} — make a new challan for these.`, code: 'JOIN_FULL' };
    }
    const onIt = ids(rows.map(r => r.job_card_id));
    all = onIt.length ? await cardRows(db, onIt) : cards;
  }
  const returnable = join ? !!join.returnable : !vendor.one_way;
  const coatings = [...new Set(all.map(c => c.coating).filter(Boolean))];
  const what = coatings.length ? coatings.join(' / ') : 'plating';
  const c = C.clean({
    challan_date: date, consignee_name: vendor.name, consignee_address: join ? join.consignee_address : vendor.address,
    ship_to_address: join ? (join.ship_to_address || '') : (vendor.shipping_address || ''),
    consignee_gstin: join ? (join.consignee_gstin || '') : (vendor.gstin || ''), place_of_supply: join ? join.place_of_supply : placeOfSupply,
    transporter: join ? join.transporter : porter, vehicle_no: join ? (join.vehicle_no || '') : s(b.vehicle_no, 30), reason: 'job_work',
    eway_bill_no: join ? (join.eway_bill_no || '') : '',
    details: returnable
      ? `Sent for ${what} (job work). RETURNABLE — the goods are to be returned to us after ${what.toLowerCase()}.`
      : `Sent for ${what}. Not returnable — the goods stay with ${vendor.name}.`,
    lines: rows,
  });
  if (c.error) return { error: c.error };
  // clean() keeps only the printed fields; the card each line is for stays with it.
  c.value.lines = c.value.lines.map((r, i) => ({ ...r, job_card_id: Number(rows[i].job_card_id) || null }));
  return { value: { vendor, returnable, porter, amount, date, vehicle_no: s(b.vehicle_no, 30).toUpperCase(), lines, challan: c.value,
    join: join ? { id: join.id, challan_no: join.challan_no } : null,
    completes: lines.filter(l => l.rest === 0).map(l => l.jc.id) } };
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

// A card's pieces read inside the transaction.
async function piecesNow(client, cardId) {
  const { rows: [r] } = await client.query(`SELECT jc.id, jc.job_card_no, jc.status, jc.plating_status, jc.order_id, jc.order_item_id,
      ${NET('jc.id')} AS net_qty, ${PIECES('jc.id')},
      COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = jc.id AND x.stage_no = 17), 0) AS s17
    FROM job_cards jc WHERE jc.id = $1`, [cardId]);
  return r ? pieces(r) : null;
}

// job_cards.plating_status from the pieces: any at a plater → out; some back →
// returned; all kept by a one-way plater → transferred. A card with no pieces
// on challans keeps what its last old-tracker trip said.
async function refreshCards(client, cardIds) {
  const items = [];
  for (const id of [...new Set(cardIds)]) {
    const p = await piecesNow(client, id);
    if (!p) continue;
    let st;
    if (p.sent_pcs > 0) {
      st = p.at_plater > 0 ? 'out_for_plating' : p.back_pcs > 0 ? 'returned' : p.kept_pcs > 0 ? 'transferred' : null;
    } else {
      const { rows: [t] } = await client.query(`SELECT t.direction, t.vendor FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
        WHERE i.job_card_id = $1 ORDER BY t.id DESC LIMIT 1`, [id]);
      st = t ? P.statusAfterTrip(t.direction, t.vendor) : null;
    }
    await client.query('UPDATE job_cards SET plating_status=$1 WHERE id=$2', [st, id]);
    items.push(p.order_item_id);
  }
  await syncItems(client, items);
}

// Ticks stage 16/17 on cards where it is not ticked yet; returns those ticked.
// A card on hold is not ticked — work waits for the owner; the floor ticks it after.
async function tickStage(client, cardIds, stageNo, vendorName, userId) {
  const ticked = [];
  for (const id of cardIds) {
    const { rows: [jc] } = await client.query('SELECT status FROM job_cards WHERE id=$1', [id]);
    if (!jc || jc.status === 'on_hold') continue;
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
    await client.query('SELECT id FROM job_cards WHERE id = ANY($1) ORDER BY id FOR UPDATE', [cardIds]);
    // Someone else may have sent some of these pieces a moment ago.
    for (const l of v.lines) {
      const p = await piecesNow(client, l.jc.id);
      if (!p || p.legacy_out || l.qty > p.to_send) throw err(`${l.jc.job_card_no} was just sent to a plater — refresh.`, 409);
    }
    let dcId, no, tripId, entryId = null;
    const ch = v.challan;
    if (v.join) {
      const open = await openChallan(null, v.vendor.id, v.join.id, { client });
      if (!open) throw err(`${v.join.challan_no} cannot take more cards now (30 minutes have passed, or goods on it came back) — enter the porter to make a new challan.`, 409, 'JOIN_CLOSED');
      dcId = open.id; no = open.challan_no;
      await client.query('UPDATE delivery_challans SET lines=$1, total_value=$2, details=$3, updated_at=NOW() WHERE id=$4',
        [JSON.stringify(ch.lines), ch.total_value, ch.details, dcId]);
      const { rows: [t] } = await client.query(`SELECT id FROM plating_trips WHERE challan_id=$1 AND direction='sent' AND made_from='challan' ORDER BY id LIMIT 1`, [dcId]);
      if (!t) throw err(`${no} has no trip to add to — make a new challan.`, 409, 'JOIN_CLOSED');
      tripId = t.id;
    } else {
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_CHALLAN_NO]);
      const fy = C.fyOf(ch.challan_date);
      const { rows: [m] } = await client.query('SELECT COALESCE(MAX(seq), 0)::int AS n FROM delivery_challans WHERE fy=$1', [fy]);
      const seq = Math.max(m.n + 1, C.START_SEQ[fy] || 1);
      no = C.challanNo(fy, seq);
      const { rows: [dc] } = await client.query(`INSERT INTO delivery_challans (challan_no, fy, seq, challan_date, kind, consignee_name,
          consignee_address, consignee_gstin, place_of_supply, transporter, vehicle_no, reason, details, lines, total_value,
          needs_owner_ok, created_by, returnable, plating_vendor_id, ship_to_address)
        VALUES ($1,$2,$3,$4,'plating',$5,$6,$7,$8,$9,$10,'job_work',$11,$12,$13,FALSE,$14,$15,$16,$17) RETURNING id`,
        [no, fy, seq, ch.challan_date, ch.consignee_name, ch.consignee_address, ch.consignee_gstin || null, ch.place_of_supply,
          ch.transporter, ch.vehicle_no || null, ch.details, JSON.stringify(ch.lines), ch.total_value, user.id, v.returnable, v.vendor.id, ch.ship_to_address || null]);
      dcId = dc.id;
      const n = cardIds.length;
      if (v.amount > 0) {
        const { rows: [pe] } = await client.query(`INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
          VALUES ($1,'expense','Plating Transportation',$2,$3,$4,'cash',TRUE,$5) RETURNING id`,
          [v.date, `Plating transport (${v.returnable ? 'to plater' : 'transfer'}) — ${no} · ${n} card${n > 1 ? 's' : ''} · ${v.vendor.name}`, v.porter, v.amount, user.id]);
        entryId = pe.id;
      }
      const { rows: [tr] } = await client.query(`INSERT INTO plating_trips (direction, vendor, paid_to, transport_cost, trip_date, petty_cash_entry_id, created_by, challan_id, vehicle_no, made_from)
        VALUES ('sent',$1,$2,$3,$4,$5,$6,$7,$8,'challan') RETURNING id`,
        [v.vendor.name, v.porter, v.amount, v.date, entryId, user.id, dcId, v.vehicle_no || null]);
      tripId = tr.id;
    }
    for (const l of v.lines) {
      await client.query('INSERT INTO plating_trip_items (trip_id, order_item_id, job_card_id, qty, challan_id) VALUES ($1,$2,$3,$4,$5)',
        [tripId, l.jc.order_item_id, l.jc.id, l.qty, dcId]);
    }
    await refreshCards(client, cardIds);
    // "In Plating" ticks only on cards with no piece left here.
    const complete = [];
    for (const id of cardIds) { const p = await piecesNow(client, id); if (p && p.to_send === 0) complete.push(id); }
    const ticked = await tickStage(client, complete, 16, v.vendor.name, user.id);
    for (const l of v.lines) {
      const rest = l.rest > 0 ? `; ${l.rest} piece${l.rest > 1 ? 's' : ''} still here — In Plating ticks when they go` : '';
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [l.jc.order_id, l.jc.id, v.join
          ? `Added to plating challan ${no} (${v.vendor.name}) — ${l.qty} pcs${rest}`
          : `Sent for plating to ${v.vendor.name} on challan ${no} — ${l.qty} pcs${v.returnable ? ' (returnable)' : ''}; porter ${v.porter}, ₹${C.fmtMoney(v.amount)}${rest}`, user.id]);
    }
    return { id: dcId, challan_no: no, joined: !!v.join, ticked };
  });
  for (const id of out.ticked) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { id: out.id, challan_no: out.challan_no, joined: out.joined };
}

// ── Where pieces are ─────────────────────────────────────────────────────────
// Per challan and card: pieces sent on it, back on it, still at the plater.
async function challanLines(db, challanIds, firstCardId = 0) {
  if (!challanIds.length) return [];
  return db.all(`SELECT s.challan_id, dc.challan_no, dc.consignee_name AS vendor, dc.returnable, s.job_card_id, j.job_card_no,
      s.sent, COALESCE(r.back, 0)::int AS back, GREATEST(s.sent - COALESCE(r.back, 0), 0)::int AS at_plater,
      COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = s.job_card_id AND x.stage_no = 17), 0) AS s17
    FROM (SELECT i.challan_id, i.job_card_id, SUM(i.qty)::int AS sent FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
          WHERE t.direction = 'sent' AND t.made_from = 'challan' AND i.challan_id = ANY($1) GROUP BY 1, 2) s
    LEFT JOIN (SELECT i.challan_id, i.job_card_id, SUM(i.qty)::int AS back FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
          WHERE t.direction = 'returned' AND t.made_from = 'challan' AND i.challan_id = ANY($1) GROUP BY 1, 2) r
      ON r.challan_id = s.challan_id AND r.job_card_id = s.job_card_id
    JOIN delivery_challans dc ON dc.id = s.challan_id JOIN job_cards j ON j.id = s.job_card_id
    WHERE dc.status = 'issued'
    ORDER BY (s.job_card_id = $2) DESC, dc.id, j.job_card_no`, [challanIds, firstCardId]);
}

// A card's plating: its pieces, every challan it went on, and what is still
// out on those challans (its own and the other cards') — stage 16/17 forms.
async function outOn(db, cardId) {
  const [card] = await cardRows(db, [cardId]);
  if (!card) return null;
  const challans = await db.all(`SELECT DISTINCT dc.id AS challan_id, dc.challan_no, dc.consignee_name AS vendor, dc.challan_date::text AS sent_on, dc.returnable
    FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id JOIN delivery_challans dc ON dc.id = i.challan_id
    WHERE i.job_card_id = $1 AND t.direction = 'sent' AND t.made_from = 'challan' AND dc.status = 'issued' ORDER BY dc.id`, [cardId]);
  const lines = (await challanLines(db, challans.filter(c => c.returnable).map(c => c.challan_id), cardId))
    .filter(l => l.at_plater > 0 && (l.job_card_id === cardId || Number(l.s17) !== 1));
  const last = challans[challans.length - 1];
  let vendor = last?.vendor || null;
  if (!vendor && card.legacy_out) {
    vendor = (await db.get(`SELECT t.vendor FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
      WHERE i.job_card_id = $1 AND t.direction = 'sent' ORDER BY t.id DESC LIMIT 1`, [cardId]))?.vendor || null;
  }
  return { card, out: card.at_plater > 0 || card.legacy_out, legacy: card.legacy_out, vendor, challans, lines,
    challan_id: last?.challan_id || null, challan_no: last?.challan_no || null };
}

// One challan's pieces still out (accounts: "Goods came back").
async function outOfChallan(db, challanId) {
  const ch = await db.get(`SELECT id, challan_no, consignee_name, returnable, status FROM delivery_challans WHERE id=$1 AND kind='plating'`, [challanId]);
  if (!ch) return null;
  const lines = (await challanLines(db, [ch.id])).filter(l => l.at_plater > 0 && Number(l.s17) !== 1);
  return { challan_id: ch.id, challan_no: ch.challan_no, vendor: ch.consignee_name, returnable: ch.returnable, lines };
}

// Open cards with pieces on challans and something still to happen — the
// note the production list shows ("10 of 20 at Akshar (EDC-PHE-07) · 10 still here").
async function notes(db) {
  const rows = await db.all(`SELECT * FROM (${CARD_SQL}
      WHERE jc.status <> ALL($1::text[]) AND NOT COALESCE(jc.is_fg, FALSE)
        AND EXISTS (SELECT 1 FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
                    WHERE i.job_card_id = jc.id AND t.direction = 'sent' AND t.made_from = 'challan')) x
    WHERE x.s17 = 0`, [CLOSED]);
  if (!rows.length) return {};
  const at = await db.all(`SELECT i.job_card_id, dc.challan_no, dc.consignee_name AS vendor,
      COALESCE(SUM(i.qty) FILTER (WHERE t.direction = 'sent'), 0)::int AS sent, COALESCE(SUM(i.qty) FILTER (WHERE t.direction = 'returned'), 0)::int AS back
    FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id JOIN delivery_challans dc ON dc.id = i.challan_id
    WHERE t.made_from = 'challan' AND dc.status = 'issued' AND dc.returnable AND i.job_card_id = ANY($1)
    GROUP BY i.job_card_id, dc.id, dc.challan_no, dc.consignee_name ORDER BY dc.id`, [rows.map(r => r.id)]);
  const out = {};
  for (const r0 of rows) {
    const p = pieces(r0);
    const where = at.filter(a => a.job_card_id === p.id && a.sent > a.back);
    const parts = [];
    if (p.at_plater > 0) {
      const vendors = [...new Set(where.map(w => w.vendor))].join(', ');
      parts.push(`${p.at_plater === p.net_qty ? `All ${p.at_plater}` : `${p.at_plater} of ${p.net_qty}`} at ${vendors || 'the plater'} (${where.map(w => w.challan_no).join(', ')})`);
    }
    if (p.back_pcs > 0 && (p.at_plater > 0 || p.to_send > 0)) parts.push(`${p.back_pcs} back`);
    if (p.to_send > 0) parts.push(`${p.to_send} still here to send`);
    if (!parts.length) parts.push(p.kept_pcs > 0 && !p.back_pcs ? 'All sent — tick Plating Completed' : 'All back from plating — tick Plating Completed');
    out[p.id] = parts.join(' · ');
  }
  return out;
}

// ── Coming back ──────────────────────────────────────────────────────────────
// body: { lines: [{ challan_id, job_card_id, qty }], legacy_card_ids, porter,
// amount, date, vehicle_no, pending_rejected: { cardId: n }, settle_card_id }
async function checkReturn(db, body) {
  const b = body || {};
  const date = s(b.date, 10) || C.todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > C.todayIst()) return { error: 'The date cannot be after today.' };
  const want = (Array.isArray(b.lines) ? b.lines : []).map(l => ({ challan_id: parseInt(l?.challan_id, 10), job_card_id: parseInt(l?.job_card_id, 10), qty: l?.qty === '' || l?.qty == null ? 0 : Number(l.qty) }))
    .filter(l => l.challan_id > 0 && l.job_card_id > 0);
  const legacyIds = ids(b.legacy_card_ids);
  const settle = parseInt(b.settle_card_id, 10) || null;
  const pending = b.pending_rejected && typeof b.pending_rejected === 'object' ? b.pending_rejected : {};

  const now = await challanLines(db, [...new Set(want.map(l => l.challan_id))]);
  const lines = [];
  for (const l of want) {
    const cur = now.find(n => n.challan_id === l.challan_id && n.job_card_id === l.job_card_id);
    if (!cur) return { error: 'One of the cards is not on that challan any more — refresh.' };
    if (!cur.returnable) return { error: `${cur.challan_no} is not returnable — the plater keeps those goods.` };
    if (!Number.isInteger(l.qty) || l.qty < 0) return { error: `${cur.job_card_no}: enter how many pieces came back (a whole number, 0 if none).` };
    if (l.qty > cur.at_plater) return { error: `${cur.job_card_no}: only ${cur.at_plater} piece${cur.at_plater > 1 ? 's are' : ' is'} at the plater on ${cur.challan_no}.` };
    if (l.qty > 0) lines.push({ ...l, challan_no: cur.challan_no, job_card_no: cur.job_card_no, vendor: cur.vendor });
  }
  const legacy = legacyIds.length ? await db.all(`SELECT jc.id, jc.job_card_no, jc.order_id, jc.order_item_id, jc.plating_status,
      (SELECT t.vendor FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id WHERE i.job_card_id = jc.id AND t.direction = 'sent' ORDER BY t.id DESC LIMIT 1) AS vendor
    FROM job_cards jc WHERE jc.id = ANY($1)`, [legacyIds]) : [];
  for (const c of legacy) if (c.plating_status !== 'out_for_plating') return { error: `${c.job_card_no} is not at a plater in the app.` };
  const vendors = [...new Set([...lines.map(l => l.vendor), ...legacy.map(c => c.vendor || '')])];
  if (vendors.length > 1) return { error: `These are at different platers (${vendors.filter(Boolean).join(', ')}) — enter each plater's return on its own.` };
  const total = lines.reduce((a, l) => a + l.qty, 0);
  if (!total && !legacy.length && !settle) return { error: 'Enter how many pieces came back.' };

  let porter = '', amount = 0;
  if (total || legacy.length) {
    porter = s(b.porter, 120);
    if (!porter) return { error: 'Enter the porter (who brought the goods back).' };
    amount = b.amount === '' || b.amount == null ? NaN : round2(String(b.amount).replace(/[,₹\s]/g, ''));
    if (!(amount >= 0)) return { error: 'Enter what the porter was paid (0 if nothing).' };
    if (amount > 20000) return { error: `₹${amount} for a porter looks wrong — check the amount.` };
  }
  // Which cards this completes ("Plating Completed" ticks on them).
  const cardIds = [...new Set([...lines.map(l => l.job_card_id), ...(settle ? [settle] : [])])];
  const cards = cardIds.length ? await cardRows(db, cardIds) : [];
  const completes = cards.filter(p => allBack(p, lines.filter(l => l.job_card_id === p.id).reduce((a, l) => a + l.qty, 0), Number(pending[p.id]) || 0))
    .map(p => p.id).concat(legacy.map(c => c.id));
  return { value: { lines, legacy, cardIds, total, porter, amount, date, vehicle_no: s(b.vehicle_no, 30).toUpperCase(), vendor: vendors[0] || null,
    challanIds: [...new Set(lines.map(l => l.challan_id))] }, completes };
}

// The challan shows Returned when every card on it is back (pieces sent on it
// are back on it), or that card's Plating Completed is ticked (the rest were
// rejected as damaged at the plater).
async function markReturnedChallans(client, challanIds, date) {
  for (const id of [...new Set(challanIds.filter(Boolean))]) {
    const { rows: [d] } = await client.query('SELECT returnable FROM delivery_challans WHERE id=$1', [id]);
    if (!d || !d.returnable) continue;
    const { rows: [r] } = await client.query(`SELECT COUNT(*) FILTER (WHERE s.sent > COALESCE(b.back, 0)
          AND COALESCE((SELECT done FROM production_checklist x WHERE x.job_card_id = s.job_card_id AND x.stage_no = 17), 0) <> 1)::int AS open
      FROM (SELECT i.job_card_id, SUM(i.qty) AS sent FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
            WHERE t.direction = 'sent' AND i.challan_id = $1 GROUP BY 1) s
      LEFT JOIN (SELECT i.job_card_id, SUM(i.qty) AS back FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
            WHERE t.direction = 'returned' AND i.challan_id = $1 GROUP BY 1) b ON b.job_card_id = s.job_card_id`, [id]);
    await client.query('UPDATE delivery_challans SET returned_on = CASE WHEN $1 THEN COALESCE(returned_on, $2::date) END, updated_at = NOW() WHERE id = $3',
      [Number(r.open) === 0, date, id]);
  }
}

async function cardChallans(client, cardIds) {
  if (!cardIds.length) return [];
  const { rows } = await client.query(`SELECT DISTINCT i.challan_id FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
    WHERE i.job_card_id = ANY($1) AND t.direction = 'sent' AND i.challan_id IS NOT NULL`, [cardIds]);
  return rows.map(r => r.challan_id);
}

async function ret(db, v, user) {
  const all = [...new Set([...v.cardIds, ...v.legacy.map(c => c.id)])];
  const out = await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    if (all.length) await client.query('SELECT id FROM job_cards WHERE id = ANY($1) ORDER BY id FOR UPDATE', [all]);
    // Someone else may have entered this return a moment ago.
    if (v.lines.length) {
      const now = await challanLines({ all: async (q, p) => (await client.query(q, p)).rows }, v.challanIds);
      for (const l of v.lines) {
        const cur = now.find(n => n.challan_id === l.challan_id && n.job_card_id === l.job_card_id);
        if (!cur || l.qty > cur.at_plater) throw err(`${l.job_card_no} was just entered as back — refresh.`, 409);
      }
    }
    for (const c of v.legacy) {
      const { rows: [r] } = await client.query('SELECT plating_status FROM job_cards WHERE id=$1', [c.id]);
      if (r?.plating_status !== 'out_for_plating') throw err(`${c.job_card_no} was just marked back — refresh.`, 409);
    }
    const label = [...new Set(v.lines.map(l => l.challan_no))].join(', ');
    if (v.total > 0 || v.legacy.length) {
      const n = new Set([...v.lines.map(l => l.job_card_id), ...v.legacy.map(c => c.id)]).size;
      let entryId = null;
      if (v.amount > 0) {
        const { rows: [pe] } = await client.query(`INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount, payment_method, affects_cash, created_by)
          VALUES ($1,'expense','Plating Transportation',$2,$3,$4,'cash',TRUE,$5) RETURNING id`,
          [v.date, `Plating transport (return) — ${label ? `${label} · ` : ''}${n} card${n > 1 ? 's' : ''}${v.total ? ` · ${v.total} pcs` : ''}${v.vendor ? ` · ${v.vendor}` : ''}`, v.porter, v.amount, user.id]);
        entryId = pe.id;
      }
      const { rows: [tr] } = await client.query(`INSERT INTO plating_trips (direction, vendor, paid_to, transport_cost, trip_date, petty_cash_entry_id, created_by, challan_id, vehicle_no, made_from)
        VALUES ('returned',$1,$2,$3,$4,$5,$6,$7,$8,'challan') RETURNING id`,
        [v.vendor, v.porter, v.amount, v.date, entryId, user.id, v.challanIds.length === 1 ? v.challanIds[0] : null, v.vehicle_no || null]);
      for (const l of v.lines) {
        const { rows: [jc] } = await client.query('SELECT order_item_id FROM job_cards WHERE id=$1', [l.job_card_id]);
        await client.query('INSERT INTO plating_trip_items (trip_id, order_item_id, job_card_id, qty, challan_id) VALUES ($1,$2,$3,$4,$5)',
          [tr.id, jc?.order_item_id || null, l.job_card_id, l.qty, l.challan_id]);
      }
      for (const c of v.legacy) {
        await client.query('INSERT INTO plating_trip_items (trip_id, order_item_id, job_card_id) VALUES ($1,$2,$3)', [tr.id, c.order_item_id, c.id]);
      }
    }
    await refreshCards(client, all);
    const complete = v.legacy.map(c => c.id);
    for (const id of v.cardIds) { const p = await piecesNow(client, id); if (p && allBack(p)) complete.push(id); }
    const ticked = await tickStage(client, complete, 17, null, user.id);
    await markReturnedChallans(client, [...v.challanIds, ...(await cardChallans(client, v.cardIds))], v.date);
    const byCard = new Map();
    for (const l of v.lines) byCard.set(l.job_card_id, [...(byCard.get(l.job_card_id) || []), l]);
    for (const [id, ls] of byCard) {
      const p = await piecesNow(client, id);
      const q = ls.reduce((a, l) => a + l.qty, 0);
      const left = p ? p.at_plater : 0;
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [p?.order_id || null, id, `Back from plating${v.vendor ? ` (${v.vendor})` : ''} — ${q} pcs on ${[...new Set(ls.map(l => l.challan_no))].join(', ')}${left > 0 ? `; ${left} still at the plater` : ''}; porter ${v.porter}, ₹${C.fmtMoney(v.amount)}`, user.id]);
    }
    for (const c of v.legacy) {
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [c.order_id, c.id, `Back from plating${c.vendor ? ` (${c.vendor})` : ''}; porter ${v.porter}, ₹${C.fmtMoney(v.amount)}`, user.id]);
    }
    return { ticked };
  });
  for (const id of out.ticked) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { ok: true };
}

// ── Undoing ──────────────────────────────────────────────────────────────────
// An issued plating challan the card is on — "In Plating" cannot be unticked
// while one stands (accounts take the card off it, or cancel it).
async function liveChallanFor(db, cardId) {
  return db.get(`SELECT dc.id, dc.challan_no FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
      JOIN delivery_challans dc ON dc.id = i.challan_id
    WHERE i.job_card_id = $1 AND t.direction = 'sent' AND t.made_from = 'challan' AND dc.status = 'issued'
    ORDER BY dc.id DESC LIMIT 1`, [cardId]);
}

// Unticking "Plating Completed" takes this card's last return off its trip;
// the porter's money goes too when nothing else was on that trip.
async function undoReturnFor(db, cardId, userId) {
  return db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: [t] } = await client.query(`SELECT t.id, t.direction, t.made_from, t.petty_cash_entry_id, i.id AS item_id, i.qty, i.challan_id, j.order_id, j.job_card_no
      FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id JOIN job_cards j ON j.id = i.job_card_id
      WHERE i.job_card_id = $1 ORDER BY t.id DESC, i.id DESC LIMIT 1`, [cardId]);
    if (!t || t.direction !== 'returned' || t.made_from !== 'challan') return null;
    await client.query('DELETE FROM plating_trip_items WHERE id=$1', [t.item_id]);
    const { rows: [left] } = await client.query('SELECT COUNT(*)::int AS n FROM plating_trip_items WHERE trip_id=$1', [t.id]);
    let moneyGone = false;
    if (left.n === 0) {
      await client.query('DELETE FROM plating_trips WHERE id=$1', [t.id]);
      if (t.petty_cash_entry_id) { await client.query('DELETE FROM petty_cash_entries WHERE id=$1', [t.petty_cash_entry_id]); moneyGone = true; }
    }
    await refreshCards(client, [cardId]);
    // Stage 17 is about to be unticked — the challan is not all back any more.
    if (t.challan_id) await client.query('UPDATE delivery_challans SET returned_on = NULL, updated_at = NOW() WHERE id=$1', [t.challan_id]);
    await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
      [t.order_id, cardId, `Plating Completed undone on ${t.job_card_no} — ${t.qty ? `${t.qty} pcs ` : ''}back at the plater in the app${moneyGone ? '; the return porter entry was removed from the Account Statement' : ''}`, userId]);
    return { moneyGone };
  });
}

// Take one card off a plating challan (sent by mistake / added to the wrong
// challan). Only while nothing of it came back on that challan; the last card
// on a challan is not taken off — cancel the challan instead.
async function removeCard(db, challanId, cardId, reason, user) {
  const ch = await db.get(`SELECT id, challan_no, status, kind FROM delivery_challans WHERE id=$1`, [challanId]);
  if (!ch || ch.kind !== 'plating') return { error: 'Plating challan not found.', status: 404 };
  if (ch.status !== 'issued') return { error: `${ch.challan_no} is cancelled.` };
  const lines = await challanLines(db, [ch.id]);
  const me = lines.find(l => l.job_card_id === cardId);
  if (!me) return { error: 'That card is not on this challan.' };
  if (me.back > 0) return { error: `Pieces of ${me.job_card_no} already came back on ${ch.challan_no} — untick Plating Completed first.` };
  if (lines.length === 1) return { error: `${me.job_card_no} is the only card on ${ch.challan_no} — cancel the challan instead.` };
  const why = s(reason, 300);
  if (why.length < 3) return { error: 'Say why the card comes off the challan.' };
  await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: [cur] } = await client.query('SELECT lines FROM delivery_challans WHERE id=$1 FOR UPDATE', [ch.id]);
    await client.query('SELECT id FROM job_cards WHERE id=$1 FOR UPDATE', [cardId]);
    const keep = (cur.lines || []).filter(r => Number(r.job_card_id) !== cardId && !(r.job_card_id == null && String(r.sub || '').includes(`Job card ${me.job_card_no}`)));
    await client.query(`DELETE FROM plating_trip_items i USING plating_trips t WHERE t.id = i.trip_id AND t.direction = 'sent' AND i.challan_id = $1 AND i.job_card_id = $2`, [ch.id, cardId]);
    await client.query('UPDATE delivery_challans SET lines=$1, total_value=$2, updated_at=NOW() WHERE id=$3',
      [JSON.stringify(keep), round2(keep.reduce((a, r) => a + (Number(r.value) || 0), 0)), ch.id]);
    const { rows: [s17] } = await client.query('SELECT done FROM production_checklist WHERE job_card_id=$1 AND stage_no=17', [cardId]);
    if (!s17 || Number(s17.done) !== 1) {
      await client.query(`UPDATE production_checklist SET done=0, done_at=NULL, updated_by=$2, updated_at=NOW() WHERE job_card_id=$1 AND stage_no=16`, [cardId, user.id]);
    }
    await refreshCards(client, [cardId]);
    await markReturnedChallans(client, [ch.id], C.todayIst());
    const { rows: [jc] } = await client.query('SELECT order_id FROM job_cards WHERE id=$1', [cardId]);
    await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
      [jc?.order_id || null, cardId, `Taken off plating challan ${ch.challan_no} (${me.sent} pcs): ${why} — In Plating unticked on ${me.job_card_no}`, user.id]);
  });
  try { await afterStage(db, cardId, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  return { ok: true };
}

// Cancelling a plating challan: the goods did not go on it. The porter entry
// leaves the Account Statement, the cards' pieces come off the plater and "In
// Plating" is unticked so production can tick it again for a new challan.
async function cancel(db, ch, reason, user) {
  const back = await db.get(`SELECT COUNT(*)::int AS n FROM plating_trip_items i JOIN plating_trips t ON t.id = i.trip_id
    WHERE t.direction = 'returned' AND i.challan_id = $1`, [ch.id]);
  if (back.n > 0) return { error: `Goods on ${ch.challan_no} already came back — untick "Plating Completed" on those cards first.` };
  await P.loadVendors(db, { fresh: true });
  const cards = await db.withTransaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: items } = await client.query(`SELECT DISTINCT i.job_card_id, j.order_id, j.job_card_no FROM plating_trip_items i
      JOIN plating_trips t ON t.id = i.trip_id JOIN job_cards j ON j.id = i.job_card_id WHERE t.direction = 'sent' AND i.challan_id = $1`, [ch.id]);
    const { rows: trips } = await client.query(`SELECT id, petty_cash_entry_id FROM plating_trips WHERE challan_id=$1 AND direction='sent'`, [ch.id]);
    await client.query(`DELETE FROM plating_trip_items i USING plating_trips t WHERE t.id = i.trip_id AND t.direction = 'sent' AND i.challan_id = $1`, [ch.id]);
    for (const t of trips) {
      const { rows: [left] } = await client.query('SELECT COUNT(*)::int AS n FROM plating_trip_items WHERE trip_id=$1', [t.id]);
      if (left.n > 0) continue;
      await client.query('DELETE FROM plating_trips WHERE id=$1', [t.id]);
      if (t.petty_cash_entry_id) await client.query('DELETE FROM petty_cash_entries WHERE id=$1', [t.petty_cash_entry_id]);
    }
    for (const it of items) {
      const { rows: [s17] } = await client.query('SELECT done FROM production_checklist WHERE job_card_id=$1 AND stage_no=17', [it.job_card_id]);
      if (!s17 || Number(s17.done) !== 1) {
        await client.query(`UPDATE production_checklist SET done=0, done_at=NULL, updated_by=$2, updated_at=NOW() WHERE job_card_id=$1 AND stage_no=16`, [it.job_card_id, user.id]);
      }
    }
    await refreshCards(client, items.map(i => i.job_card_id));
    await client.query(`UPDATE delivery_challans SET status='cancelled', cancel_reason=$1, cancelled_by=$2, cancelled_at=NOW(), updated_at=NOW() WHERE id=$3`,
      [reason, user.id, ch.id]);
    for (const a of items) {
      await client.query(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES ($1,$2,'delivery_challan',$3,$4)`,
        [a.order_id, a.job_card_id, `Plating challan ${ch.challan_no} cancelled: ${reason} — In Plating unticked on ${a.job_card_no}; the porter entry was removed`, user.id]);
    }
    return items.map(a => a.job_card_id);
  });
  for (const id of [...new Set(cards)]) {
    try { await afterStage(db, id, user.id); } catch (e) { console.error('[plating challan] card status:', e.message); }
  }
  return { ok: true };
}

module.exports = { sendable, cardRows, openChallan, openSummary, checkSend, send, outOn, outOfChallan, notes, checkReturn, ret,
  liveChallanFor, undoReturnFor, removeCard, cancel, CLOSED, MAX_LINES, GROUP_MINUTES };
