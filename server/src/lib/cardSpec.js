// What an app-generated job card says about its own lengths (owner, 4 Oct
// 2026: tube, MgO and fins are taken by the card, not by figures typed on the
// floor). Null when the card has no generated spec — made before the
// generator, or uploaded — and the typed figure is used instead.
//   cutMm      tube cutting length per element (before draw)
//   totalMm    finished length per element (after draw)
//   elements   elements per heater (a 3in1 heater is three)
//   lengths    only on a heater whose elements are not all one length (owner,
//              22 Dec 2026): [{ label, count, cutMm, totalMm }] per heater.
//              cutMm / totalMm are then the average per element, weighted by
//              count, so cutMm × elements is exactly the tube one heater takes
//              (2 × 1,169.95 + 1 × 1,048.74 for a 52.27" × 2 + 47.03" × 1).
function cardLengths(generatedSpec) {
  try {
    const g = typeof generatedSpec === 'string' ? JSON.parse(generatedSpec) : generatedSpec;
    const c = g?.computed;
    const G = Array.isArray(c?.lengthGroups) && c.lengthGroups.length ? c.lengthGroups : null;
    if (G) {
      const n = G.reduce((a, x) => a + (parseInt(x.count, 10) || 0), 0);
      const avg = (k) => n > 0 && G.every(x => Number(x[k]) > 0)
        ? Math.round(G.reduce((a, x) => a + Number(x[k]) * (parseInt(x.count, 10) || 0), 0) / n * 100) / 100 : null;
      const cutMm = avg('cuttingLengthMm'), totalMm = avg('totalLengthMm');
      if (!(cutMm > 0) && !(totalMm > 0)) return null;
      return { cutMm, totalMm, elements: Math.max(1, n),
        lengths: G.map(x => ({ label: x.label, count: parseInt(x.count, 10) || 0,
          cutMm: Number(x.cuttingLengthMm) || null, totalMm: Number(x.totalLengthMm) || null })) };
    }
    const cutMm = Number(c?.cuttingLengthMm), totalMm = Number(c?.totalLengthMm);
    if (!(cutMm > 0) && !(totalMm > 0)) return null;
    return { cutMm: cutMm > 0 ? cutMm : null, totalMm: totalMm > 0 ? totalMm : null,
      elements: Math.max(1, parseInt(c?.elements, 10) || 1) };
  } catch { return null; }
}

// A card's generated spec — its own, or, for a card that has none, the card it
// came from: a partial-dispatch child takes its parent's (up the chain), a
// replacement (-RPL) takes the card the customer query was raised on. Those
// cards are the same heater, made from the same job card.
async function specForCard(db, jc) {
  const seen = new Set();
  let id = jc?.id;
  while (id && !seen.has(id)) {
    seen.add(id);
    const row = await db.get('SELECT id, generated_spec, parent_job_card_id, replacement_query_id FROM job_cards WHERE id=$1', [id]);
    if (!row) return null;
    if (row.generated_spec) return row.generated_spec;
    if (row.parent_job_card_id) { id = row.parent_job_card_id; continue; }
    if (row.replacement_query_id) {
      const q = await db.get('SELECT job_card_id FROM customer_queries WHERE id=$1', [row.replacement_query_id]);
      id = q?.job_card_id; continue;
    }
    return null;
  }
  return null;
}

module.exports = { cardLengths, specForCard };
