// ── Tube below zero (owner, 1 Jan 2027) ─────────────────────────────────────
// Stock is allowed to go negative so a shortage stays visible — but nobody was
// told: SS316 seamless sat below zero from 5 Nov and reached −813 ft by 22 Dec
// (P PHE 57's 300 pieces had gone in as 300 ft; a receipt was entered as an
// Adjustment). Now the moment a tube goes from 0 or more to below 0, the owner
// gets a notification naming the take that did it. The Inventory page lists
// every tube still below zero (GET /inventory/below-zero) and the sidebar
// counts them. Never throws: an alert must not stop the stock move itself.

const isTube = (category) => /^\s*tube\s*$/i.test(category || '');

async function tubeBelowZero(db, itemId, before, after, { note = '', jobCardId = null } = {}) {
  try {
    if (!(Number(before) >= 0 && Number(after) < 0)) return;
    const item = await db.get('SELECT id, item_code, name, unit, category FROM inventory_items WHERE id=$1', [itemId]);
    if (!item || !isTube(item.category)) return;
    const r = (v) => Math.round(Number(v) * 100) / 100;
    const body = `${item.item_code} (${item.name}) went from ${r(before)} to ${r(after)} ${item.unit || ''}${note ? ` — ${note}` : ''}. `
      + 'Check what came in (pieces entered as feet? a receipt entered as a minus?) and which tube was really cut.';
    const { notifyRole } = require('../routes/notifications');
    await notifyRole(db, 'owner', {
      type: 'tube_below_zero', title: `Tube below zero — ${item.item_code}`, body,
      link: `/inventory/${item.id}`, ref: { type: 'tube_below_zero', id: item.id },
    });
    await db.run(`INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by) VALUES (NULL, $1, 'tube_below_zero', $2, NULL)`,
      [jobCardId, body]);
  } catch (e) { console.error('[stockAlerts] tube below zero:', e.message); }
}

// Every tube below zero now, with the move that started its run below zero.
async function tubesBelowZero(db) {
  return db.all(
    `SELECT i.id, i.item_code, i.name, i.unit, i.current_stock::float AS current_stock,
            (SELECT row_to_json(x) FROM (
               SELECT t.id, t.created_at, t.transaction_type, t.quantity::float AS quantity, t.balance_after::float AS balance_after, t.notes,
                      t.job_card_id, u.name AS by_name
                 FROM inventory_transactions t LEFT JOIN users u ON u.id = t.created_by
                WHERE t.item_id = i.id AND t.balance_after < 0
                  AND NOT EXISTS (SELECT 1 FROM inventory_transactions t2
                                   WHERE t2.item_id = i.id AND t2.balance_after >= 0
                                     AND (t2.created_at, t2.id) > (t.created_at, t.id))
                ORDER BY t.created_at, t.id LIMIT 1) x) AS went_under
       FROM inventory_items i
      WHERE i.category ~* '^\\s*tube\\s*$' AND i.current_stock < 0
      ORDER BY i.current_stock`);
}

module.exports = { tubeBelowZero, tubesBelowZero, isTube };
