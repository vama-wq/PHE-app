const Anthropic = require('@anthropic-ai/sdk');
const { isPieceUnit } = require('./rework');
const { MODEL } = require('./invoiceReader');

// ══ Inventory sheet at Inventory QC (owner, 30 Dec 2026) ═════════════════════
// "when she clicks inventory qc she is first asked to add the sheet and then
// shown what you scanned to approve". The QC person photographs the material
// slip the store issued against ("Material Slip / સામાન સ્લિપ / सामान पर्ची",
// printed from the app; the Issued column and extra parts are handwritten).
// readSlip() reads the photo; proposeFromSlip() compares what the sheet says
// was issued with what the app took and proposes take more / give back. QC
// approves (and can change) the proposal; nothing here writes to the database.

let _client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_BYTES = 4.8 * 1024 * 1024;   // the API's per-image limit is 5 MB

const num = { type: ['number', 'null'] };
const str = { type: ['string', 'null'] };

const TOOL = {
  name: 'slip_lines',
  description: 'What is printed and handwritten on this material slip.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      readable: { type: 'boolean', description: 'false when the picture is not one of our material slips or is too unclear to read' },
      job_card_no: { ...str, description: 'the job card number printed in the slip header ("Job Card: …"), exactly as printed' },
      slip_qty: { ...num, description: 'the Qty printed in the slip header' },
      order_code: { ...str, description: 'e.g. ORD-214-26' },
      reprint: { type: 'boolean', description: 'true when the slip is stamped REPRINT' },
      lines: {
        type: 'array',
        description: 'Every printed row of the table, in order.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: { type: 'string', description: 'the item code printed in the Code column, exactly as printed (e.g. TP-SS-M4-03-WH-OT)' },
            code_written: { ...str, description: 'when the store crossed out part of the printed code or name and wrote another by hand (e.g. "SS" struck and "BR" written on NUT-SS-M4-08): the code from OUR INVENTORY LIST of the item really issued (NUT-BR-M4-08); null when the code was not changed by hand' },
            rework_row: { type: 'boolean', description: 'true when the row is printed as a REWORK row (issued from the rework bin)' },
            printed_qty: { ...num, description: 'the quantity printed in the Qty column' },
            printed_unit: { ...str, description: 'the unit printed under the quantity (pcs, inch, kgs …)' },
            struck_out: { type: 'boolean', description: 'true when the whole row is crossed out' },
            issued_written: { type: 'string', description: 'the handwritten Issued cell exactly as written, e.g. "44+06", "11+11", "24 PCS", "Rework 18 pcs"; empty string when blank' },
            issued_total: { ...num, description: 'the total issued: add up the parts ("44+06" = 50, "2+3+2" = 7). null when blank, struck out or any digit is unclear' },
            plus_qty: { ...num, description: 'the parts written after a "+" added up: "44+06" → 6, "2+3+2" → 5, "11+11" → 11; 0 when there is no +; null when unclear' },
            scrap_written: { type: 'string', description: 'the Scrap cell as written; empty string when blank' },
            scrap_total: num,
            unclear: { ...str, description: 'what is unclear in this row (an overwritten digit, a figure that could be read two ways); null when clear' },
          },
          required: ['code', 'code_written', 'rework_row', 'printed_qty', 'printed_unit', 'struck_out', 'issued_written', 'issued_total', 'plus_qty', 'scrap_written', 'scrap_total', 'unclear'],
        },
      },
      extras: {
        type: 'array',
        description: 'Parts written BY HAND on the slip that are not printed rows (usually under the table), one entry per part.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', description: 'the line exactly as written, e.g. "Brazing ring 11mm - 44 Nos for pocket"' },
            item_code: { ...str, description: 'the code from OUR INVENTORY LIST that this part is; null when no item on the list clearly matches' },
            qty_total: { ...num, description: 'the total quantity written ("02+02" = 4); null when unclear' },
            plus_qty: { ...num, description: 'the parts written after a "+" added up ("6 Nos + 6 Nos" → 6); 0 when there is no +; null when unclear' },
            unit_written: { ...str, description: 'the unit as written (Nos, pcs, gms, kg, mtr …); null when none is written' },
            unclear: str,
          },
          required: ['text', 'item_code', 'qty_total', 'plus_qty', 'unit_written', 'unclear'],
        },
      },
      notes_written: {
        type: 'array', items: { type: 'string' },
        description: 'Other handwritten notes that say why something was issued or not (e.g. "6 pin reissue HV fail", "2 pcs break at bending", "Rework"). Leave out names, signatures, dates and the heater weight.',
      },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      notes: { type: 'string', description: 'anything the QC person should check' },
    },
    required: ['readable', 'job_card_no', 'slip_qty', 'order_code', 'reprint', 'lines', 'extras', 'notes_written', 'confidence', 'notes'],
  },
};

const PROMPT = (card, inventory) => `This is a photo of a material slip ("Material Slip / સામાન સ્લિપ / सामान पर्ची") from our heater factory. The app printed it for one job card; the store wrote by hand what it really issued. It is being checked at Inventory QC of job card ${card.job_card_no} (qty ${card.qty}${card.order_code ? `, order ${card.order_code}` : ''}${card.drawing_no ? `, drawing ${card.drawing_no}` : ''}). The slip may be for this card or for the card it was split from — read the header as printed.

The table columns are # / Code / Name / Gujarati / Hindi / Qty (printed, with its unit) / Issued (handwritten) / Scrap (handwritten) / Sign.

How to read it:
- Read every printed row. Copy the printed code exactly.
- The store sometimes crosses out part of a printed code or name and writes another material or size by hand, because it issued a different item (e.g. on NUT-SS-M4-08 "SS" struck and "BR" written = a brass nut was given; on WSH-BR-08 "BR" struck and "SS" written = an SS washer). Give the item really issued in code_written, taken from our inventory list below (NUT-BR-M4-08, WSH-SS-08). This is a clear change, not an unclear row — only say unclear when the handwriting itself cannot be read, or no item on the list matches (then code_written is null and unclear says what was written).
- The Issued cell is handwritten. Give it exactly as written and add up its parts: "44+06" = 50, "11+11" = 22, "2+3+2" = 7, "6 pcs +4+3" = 13, "44 PCS" = 44. A figure written over another: read the final figure and say so in unclear. If any digit cannot be read for certain, issued_total is null — never guess.
- A "+" means pieces issued again on top of the first issue. Give plus_qty: every part after the first added up ("44+06" → 6, "2+3+2" → 5, "11+11" → 11), 0 when there is no +.
- The same code can be printed twice: a normal row and a REWORK row (from the rework bin). Give both rows.
- Parts written by hand under or beside the table ("BRAZING RING - 8mm - 88 NOS", "304 pocket Ø9.5 = 11 inch = 44 pcs", "Brazing rod = 02+02", "M4-Nut-BR = 11") go in extras, one per part, with the code from our inventory list below that the part is. Match by what the part is (material, size, length, thread, with/without head), not by a similar-looking word; when no item clearly matches, item_code is null.
- "Brazing rod = 03" means 3 rods were given: qty_total 3, unit_written "rods" — a count of rods, never kilograms (owner, 30 Dec 2026). Give its item_code only when the line says which rod it is (RN alloy or silver); otherwise null.
- "weight = …" at the bottom is the weight of the finished heater, NOT a part — leave it out completely.
- Names, signatures and dates ("Sita didi 23/11/26", "Sheela 07/12/26"), braces linking rows, and the Design / Store / Overlooker footer are not parts — leave them out.
- Handwritten reasons ("HV fail", "break at bending", "Rework", "extra for remade coil") go in notes_written.

Our inventory list (code — name — unit):
${inventory.map(i => `${i.item_code} — ${String(i.name || '').replace(/\s+/g, ' ').trim()} — ${i.unit || ''}`).join('\n')}

Call slip_lines once.`;

async function readSlip({ buffer, mimetype, card, inventory }) {
  const client = getClient();
  if (!client) return { readable: false, notes: 'Sheet reading is not set up on the server (no API key).' };
  const type = String(mimetype || '').toLowerCase();
  if (type !== 'application/pdf' && !IMAGE_TYPES.includes(type)) {
    return { readable: false, notes: `Cannot read a ${type || 'file of this type'} — take the photo again as a JPG or PNG.` };
  }
  if (buffer.length > MAX_BYTES && type !== 'application/pdf') {
    return { readable: false, notes: 'The photo is too large to read — take it again.' };
  }
  const data = buffer.toString('base64');
  const doc = type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: type, data } };
  const resp = await client.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    tools: [TOOL],
    messages: [{ role: 'user', content: [doc, { type: 'text', text: PROMPT(card, inventory) }] }],
  }).finalMessage();
  const call = (resp.content || []).find(c => c.type === 'tool_use' && c.name === TOOL.name);
  if (!call) return { readable: false, notes: 'The sheet could not be read — take the photo again, flat and in good light.' };
  const out = call.input || {};
  out.lines = Array.isArray(out.lines) ? out.lines : [];
  out.extras = Array.isArray(out.extras) ? out.extras : [];
  out.notes_written = Array.isArray(out.notes_written) ? out.notes_written : [];
  out.model = MODEL;
  return out;
}

// ── Which cards the sheet covers ─────────────────────────────────────────────
// A split card (…-P1) travels with the sheet of the card it was split from,
// printed for the whole quantity (ORD-214-26: a 44-pc sheet at the 24-pc P1's
// QC). The sheet is then compared with that card and every card split from it.
const normNo = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

// tree: every card in this card's split family [{ id, job_card_no, qty, parent_job_card_id, done }]
function pickScope({ read, card, tree }) {
  const byId = new Map(tree.map(c => [c.id, c]));
  const under = (rootId) => {
    const out = [byId.get(rootId)];
    for (let i = 0; i < out.length; i++) for (const c of tree) if (c.parent_job_card_id === out[i].id) out.push(c);
    return out.filter(Boolean);
  };
  const ancestors = [];
  for (let c = byId.get(card.id); c?.parent_job_card_id && byId.has(c.parent_job_card_id); c = byId.get(c.parent_job_card_id)) {
    ancestors.push(byId.get(c.parent_job_card_id));
  }
  const slipNo = normNo(read.job_card_no);
  const slipQty = Number(read.slip_qty) || null;
  let target = null, matched = 'read';
  if (slipNo) {
    target = [card, ...ancestors].find(c => normNo(c.job_card_no) === slipNo)
      || [card, ...ancestors].find(c => editDistance(normNo(c.job_card_no), slipNo) <= 2);
  } else {
    matched = 'qty';
    target = slipQty === Number(card.qty) || !ancestors.length ? card : ancestors[ancestors.length - 1];
  }
  if (!target) return { kind: 'other', cards: [card], slipNo: read.job_card_no || null, slipQty, open: false };
  const cards = target.id === card.id && !tree.some(c => c.parent_job_card_id === card.id) ? [card] : under(target.id);
  const open = cards.some(c => c.id !== card.id && !c.done);
  return { kind: cards.length > 1 ? 'family' : 'card', cards, target: target.job_card_no, matched,
    slipNo: read.job_card_no || null, slipQty, open };
}

// ── The proposal ─────────────────────────────────────────────────────────────
// figures: Map inventory_item_id → over the scope's cards:
//   { item_code, name, unit, category, net, from_bin, material, locked }
//   net      — what left stock for them (taken + scrap − given back)
//   from_bin — drawn from the rework bin
// inventory: [{ id, item_code, name, unit, category }]
//
// Most sheets are this card's own: the card's stages are all taken by the time
// it is at Inventory QC, so the sheet's issue is compared with what the card
// used (taken from stock + from the rework bin). A split card's sheet is
// compared with the whole split family — but only once every card of it is
// through production. Until then the sheet is not final (ORD-214-26: the store
// had issued caps and patti for the 24 pieces made, the other 20 still to
// come), so nothing is proposed: the figures are shown, QC decides.
const FINS = ['finns', 'fins'];
const round = (n, piece) => (piece ? Math.round(n) : Math.round(n * 10000) / 10000);
const UNIT_WORD = /(?:^|[^a-z])(pcs|pc|nos|kgs?|gms?|grams?|mtrs?|meters?|metres?|inch(?:es)?|ft|feet)(?![a-z])/i;
const unitGroup = (u) => {
  const s = String(u || '').trim().toLowerCase().replace(/\.$/, '');
  if (!s) return null;
  if (isPieceUnit(s) || ['nos', 'no', 'pcs', 'pc', 'piece', 'pieces', 'rod', 'rods'].includes(s)) return 'pcs';
  if (['kg', 'kgs', 'kilo', 'kilos'].includes(s)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(s)) return 'g';
  if (['m', 'mtr', 'mtrs', 'meter', 'meters', 'metre', 'metres'].includes(s)) return 'm';
  if (['inch', 'inches', 'in', '"'].includes(s)) return 'inch';
  if (['ft', 'feet', 'foot'].includes(s)) return 'ft';
  return s;
};

// The amount written after a "+": the reader's figure, or worked out from the
// text for a sheet read before it gave one ("44+06" → 6, "2+3+2" → 5).
function plusOf(given, text) {
  if (given != null && Number.isFinite(Number(given))) return Number(given);
  const parts = String(text || '').split('+');
  if (parts.length < 2) return 0;
  const nums = parts.slice(1).map(p => (p.match(/\d+(?:\.\d+)?/) || [])[0]);
  if (nums.every(n => n == null)) return 0;            // "12 Nos +" — a + with nothing after it
  return nums.some(n => n == null) ? null : nums.reduce((a, n) => a + Number(n), 0);
}

// What went to rework on a printed row with a "+" (owner, 30 Dec 2026: in
// "2+3+2" for a 2-pc card "rework is actually 2+3 as after using 5 they will
// needed more 2 to make this"): everything issued beyond what the card needed —
// the total less the printed quantity. "11+11" on 11 → 11, "44+06" on 44 → 6,
// "20+4" on 24 → 0 (two lots, nothing reworked). No printed quantity: the parts
// after the first.
function reworkOf(l) {
  if (!String(l.issued_written || '').includes('+')) return 0;
  const total = Number(l.issued_total), printed = Number(l.printed_qty);
  if (l.issued_total != null && Number.isFinite(total) && printed > 0) return Math.max(0, total - printed);
  return plusOf(l.plus_qty, l.issued_written);
}

function proposeFromSlip({ read, card, scope, figures, inventory }) {
  const invByCode = new Map(inventory.map(i => [normNo(i.item_code), i]));
  const groups = new Map();   // inventory_item_id (or 'x:<n>') → collected sheet rows
  const add = (key, inv, row) => {
    if (!groups.has(key)) groups.set(key, { inv, rows: [] });
    groups.get(key).rows.push(row);
  };
  (read.lines || []).forEach((l, i) => {
    if (l.struck_out) return;
    const inv = invByCode.get(normNo(l.code)) || null;
    // The store changed the printed code by hand (owner, 2 Jan 2027: SS nut
    // struck to BR, brass washer struck to SS): the written item is what was
    // issued, and none of the printed one — a swap, suggested ready-ticked.
    const hand = l.code_written && normNo(l.code_written) !== normNo(l.code) ? invByCode.get(normNo(l.code_written)) || null : null;
    if (l.code_written && normNo(l.code_written) !== normNo(l.code) && !hand) {
      add(inv ? inv.id : `p:${i}`, inv, { source: 'printed', code_read: l.code, text: l.issued_written || '',
        total: l.issued_total, printed: Number(l.printed_qty) || 0, rework: !!l.rework_row,
        unclear: `the code was changed by hand to "${l.code_written}", which is not in inventory — swap it by hand${l.unclear ? `; ${l.unclear}` : ''}`,
        scrap: l.scrap_total, unit: l.printed_unit, plus: reworkOf(l) });
      return;
    }
    if (hand) {
      if (inv) add(inv.id, inv, { source: 'printed', code_read: l.code, text: `changed by hand to ${hand.item_code}`,
        total: 0, printed: Number(l.printed_qty) || 0, rework: !!l.rework_row, unclear: null,
        scrap: null, unit: l.printed_unit, plus: 0, swap: `Store changed ${l.code} to ${hand.item_code} by hand on the sheet — give this back.` });
      add(hand.id, hand, { source: 'printed', code_read: hand.item_code, text: `${l.issued_written || 'blank'} (code changed by hand from ${l.code})`,
        total: l.issued_total, printed: Number(l.printed_qty) || 0, rework: !!l.rework_row, unclear: l.unclear,
        scrap: l.scrap_total, unit: l.printed_unit, plus: reworkOf(l), swap: `Store changed ${l.code} to ${hand.item_code} by hand on the sheet — take this instead.` });
      return;
    }
    add(inv ? inv.id : `p:${i}`, inv, { source: 'printed', code_read: l.code, text: l.issued_written || '',
      total: l.issued_total, printed: Number(l.printed_qty) || 0, rework: !!l.rework_row, unclear: l.unclear,
      scrap: l.scrap_total, unit: l.printed_unit, plus: reworkOf(l) });
  });
  (read.extras || []).forEach((x, i) => {
    const inv = x.item_code ? invByCode.get(normNo(x.item_code)) || null : null;
    add(inv ? inv.id : `x:${i}`, inv, { source: 'handwritten', code_read: x.item_code, text: x.text || '',
      total: x.qty_total, printed: 0, unclear: x.unclear, unit: x.unit_written, plus: plusOf(x.plus_qty, x.text) });
  });

  const held = scope.kind === 'family' && scope.open;
  const lines = [];
  for (const [key, g] of groups) {
    const inv = g.inv;
    const f = inv ? figures.get(inv.id) : null;
    const unit = inv?.unit || g.rows[0].unit || '';
    const piece = isPieceUnit(unit);
    const flags = [];
    const written = g.rows.map(r => (r.source === 'handwritten' ? r.text : `${r.rework ? 'REWORK ' : ''}${r.text || 'blank'}`)).join(' + ');
    const writtenUnit = g.rows.every(r => r.source === 'handwritten') ? (g.rows.find(r => r.unit)?.unit || null) : null;
    const base = {
      key: String(key), inventory_item_id: inv?.id || null, item_code: inv?.item_code || g.rows[0].code_read || null,
      name: inv?.name || g.rows.map(r => r.text).join(' · '), unit,
      source: g.rows.some(r => r.source === 'printed') ? 'printed' : 'handwritten', written,
      sheet_total: null, sheet_unit: writtenUnit, app_has: null, basis: null, change: null, default_on: false,
      locked: false, rework: null, flags,
    };
    if (!inv) {
      const t = g.rows.map(r => r.total);
      if (t.every(x => x != null && Number.isFinite(Number(x)))) base.sheet_total = t.reduce((x, y) => x + Number(y), 0);
      flags.push(g.rows[0].source === 'handwritten'
        ? 'Not matched to an inventory item — add it with "Add item used" if it was used.'
        : `Code ${g.rows[0].code_read} is not in inventory.`);
      lines.push(base); continue;
    }
    const totals = g.rows.map(r => r.total);
    const unread = totals.some(t => t == null || !Number.isFinite(Number(t)));
    const sheet = unread ? null : totals.reduce((a, b) => a + Number(b), 0);
    base.sheet_total = sheet;
    for (const r of g.rows) if (r.swap) flags.push(r.swap);
    for (const r of g.rows) if (r.unclear) flags.push(`Unclear on the sheet: ${r.unclear}`);
    if (unread && !g.rows.every(r => r.source === 'printed' && !String(r.text || '').trim())) {
      flags.push('Could not read the issued figure for certain — type it if it needs a change.');
    }
    if (sheet != null && piece && Math.abs(sheet - Math.round(sheet)) > 1e-9) flags.push(`${sheet} is not a whole number of ${unit}.`);
    const hand = g.rows.filter(r => r.source === 'handwritten' && r.unit);
    for (const r of hand) {
      const ug = unitGroup(r.unit), ig = unitGroup(unit);
      if (ug && ig && ug !== ig) flags.push(`Written in ${r.unit}, the item is kept in ${unit} — enter it by hand.`);
    }
    // a unit written in the Issued cell itself ("24 PCS" against an item kept in inches)
    for (const r of g.rows.filter(x => x.source === 'printed')) {
      const w = (String(r.text || '').match(UNIT_WORD) || [])[1];
      const ug = unitGroup(w), ig = unitGroup(unit);
      if (w && ug && ig && ug !== ig) flags.push(`Written as "${r.text}", the item is kept in ${unit} — enter it by hand.`);
    }
    if (g.rows.some(r => r.source === 'printed' && !String(r.text || '').trim())) {
      flags.push('Nothing written in Issued — left as the app has it.');
    }
    if (!hand.length && g.rows.every(r => r.source === 'handwritten') && !piece) {
      flags.push(`No unit written; the item is kept in ${unit} — enter it by hand.`);
    }
    const cat = String(inv.category || '').trim().toLowerCase();
    if (f?.material) flags.push('Tube, coil wire, MgO and filling bush follow the job card figures — not changed from the sheet.');
    if (FINS.includes(cat)) flags.push('Fins go by weight / tube length — not changed from the sheet.');
    if (f?.locked) { base.locked = true; flags.push('Locked on this card (counted stock) — it cannot change here.'); }

    const net = Number(f?.net) || 0, bin = Number(f?.from_bin) || 0;
    base.basis = held ? 'family_open' : scope.kind;
    base.app_has = round(net + bin, piece);
    base.basis_text = `${scope.kind === 'family' ? `taken by the ${scope.cards.length} cards of this sheet` : 'taken by this card'}${bin ? ` (incl. ${round(bin, piece)} from the rework bin)` : ''}`;
    const plusVals = g.rows.map(r => r.plus);
    const plus = plusVals.every(p => p != null) ? plusVals.reduce((x, y) => x + Number(y), 0) : null;
    if (held) {
      if (plus > 0) flags.push(`${plus} issued beyond what the sheet needed — QC: check whether these went to rework.`);
      lines.push(base); continue;
    }
    if (sheet != null && !flags.some(x => /not a whole number|enter it by hand|not changed from the sheet|Locked/.test(x))) {
      const diff = round(sheet - base.app_has, piece);
      if (Math.abs(diff) > 1e-6) {
        base.change = { kind: diff > 0 ? 'take' : 'give_back', qty: Math.abs(diff) };
        const scrapOnSheet = g.rows.reduce((a, r) => a + (Number(r.scrap) || 0), 0);
        if (diff > 0 && scrapOnSheet > 0) flags.push(`${scrapOnSheet} written as scrap — choose Scrap if that is what it was.`);
        // a take the sheet's own "+" explains is not a surprise
        const explained = (diff > 0 && plus > 0 && Math.abs(diff - plus) < 1e-6)
          || g.rows.some(r => r.swap);   // a hand-changed code explains the whole swap
        const big = !explained && Math.abs(diff) >= 3 && Math.abs(diff) > 0.5 * Math.max(sheet, base.app_has);
        if (big) flags.push('Big difference — check the sheet before approving.');
        if (diff < 0 && Math.abs(diff) > net + 1e-6 && scope.kind === 'family') flags.push('More than this card took — the give-back is for the whole sheet.');
        base.default_on = !big && !unread && !g.rows.some(r => r.unclear) && scope.kind !== 'other';
      }
    }
    // A "+" on the sheet (owner, 30 Dec 2026: "when you see + of an amount add it
    // to the rework and flag qc to check"): pieces issued again because the first
    // ones came off — suggested into the rework bin, and QC is asked to confirm.
    // Only what the rework bin takes: whole pieces on this item's list; brazing
    // rings and rods melt, so they never go in.
    if (plus > 0 && !unread && !base.locked) {
      const cant = cat === 'brazing eq' ? 'brazing parts are used up, so nothing goes to the rework bin'
        : (!piece || f?.material || FINS.includes(cat)) ? `kept in ${unit}, so it cannot go to the rework bin`
        : !f?.on_list ? "not on this item's list, so it cannot go to the rework bin" : null;
      const already = Number(f?.reworked) || 0;
      const want = Math.round(plus - already);
      if (want <= 0) flags.push(`${plus} issued beyond what the card needed — ${round(already, true)} already in the rework bin from ${scope.kind === 'family' ? 'these cards' : 'this card'}.`);
      else if (cant) flags.push(`${plus} issued beyond what the card needed — ${cant}. QC: check what happened to them.`);
      else {
        const ch = base.change ? (base.change.kind === 'give_back' ? -base.change.qty : base.change.qty) : 0;
        const left = (Number(f.this_net) || 0) + (Number(f.this_bin) || 0) - (Number(f.this_reworked) || 0) + ch;
        const rw = Math.max(0, Math.min(want, Math.floor(left + 1e-9)));
        if (rw > 0) {
          base.rework = { qty: rw, default_on: scope.kind !== 'other' && (!base.change || base.default_on) };
          flags.push(`${plus} issued beyond what the card needed: ${rw} into the rework bin — QC: check they really went to rework (untick if they broke or were scrapped).`);
          if (rw < want) flags.push(`Only ${rw} can go in from this card (what it used).`);
        } else {
          flags.push(`${plus} issued beyond what the card needed — this card has none left to put in the rework bin. QC: check.`);
        }
      }
    } else if (plus == null && g.rows.some(r => String(r.text || '').includes('+'))) {
      flags.push('A "+" on the sheet could not be read — QC: check whether pieces went to rework.');
    }
    lines.push(base);
  }
  lines.sort((a, b) => (a.source === b.source ? 0 : a.source === 'printed' ? -1 : 1));
  return { lines, held };
}

module.exports = { readSlip, pickScope, proposeFromSlip, normNo, TOOL };
