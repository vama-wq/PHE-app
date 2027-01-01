const Anthropic = require('@anthropic-ai/sdk');
const { MODEL } = require('./invoiceReader');
const { unitKey, isPieceUnit, LENGTH_MM, isWeightUnit, sameUnit, normUnit: normU } = require('./units');

// ══ Raw Material QC Report at purchase QC (owner, 1 Jan 2027) ═══════════════
// "build a scan for you to read this same type of qc report where you read and
// settle the qc report" — QC photographs the Raw Material QC Report she filled
// for a received PO line. readQcReport() reads it; proposeFromReport() turns it
// into what the QC form needs (accepted quantity in the PO's unit, the length
// of each piece, observations) and lists what does not match the PO item. QC
// checks and approves; nothing here writes to the database.
// printQcReportSheet() is the blank form QC prints per line (owner: "a report
// that will be blank for the qc person to fill per item so that she provides
// you the right and relevant data"). Its printed QC REF box names the PO and
// line, so a photo always finds its line.
// Why: P PHE 57 (2 Nov 2026) was 300 PIECES of 810 mm seamless tube; it went
// into stock as 300 ft and the tube ran 813 ft below zero before anyone saw.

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
  name: 'qc_report',
  description: 'What is printed and handwritten on this raw material QC report.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      readable: { type: 'boolean', description: 'false when the picture is not a raw material QC report or is too unclear to read' },
      form: { type: 'string', enum: ['app', 'old', 'other'], description: 'app = printed by our app (has the "QC REF" box); old = our older "Peena Heat Elements Raw Material QC Report" sheet; other = anything else' },
      ref_po: { ...str, description: 'the PO number printed in the QC REF box, exactly as printed (e.g. "P PHE 57"); null when there is no QC REF box' },
      ref_line: { ...num, description: 'the LINE number printed in the QC REF box' },
      material_written: { ...str, description: 'the material as written, e.g. "SS 316 seamless pipe"' },
      size_written: { ...str, description: 'the size as written, e.g. "8 mm", "3/8 inch"' },
      thickness_mm: { ...num, description: 'wall thickness in mm as written or measured ("0.6 thk" → 0.6)' },
      seamless: { type: ['boolean', 'null'], description: 'true when written seamless or "no joint"; false when welded / has a weld joint; null when not said' },
      came_as: { type: ['string', 'null'], enum: ['pieces', 'length', 'weight', null], description: 'pieces = cut pieces of a fixed length were counted; length = full lengths / coil measured as a total length; weight = weighed; null when not said' },
      bundles: {
        type: 'array',
        description: 'One entry per bundle / lot counted ("1st bundle = 150 pcs"). Empty when no bundles are written.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pieces: { ...num, description: 'pieces in this bundle' },
            length_mm: { ...num, description: 'length of each piece in this bundle, in mm' },
            written: { type: 'string', description: 'the line exactly as written' },
          },
          required: ['pieces', 'length_mm', 'written'],
        },
      },
      total_pieces: { ...num, description: 'the total pieces written ("total = 300 pcs"); null when not written' },
      piece_length_mm: { ...num, description: 'the length of each piece in mm when one length is written for all (e.g. Pipe Length 810 mm)' },
      total_length: { ...num, description: 'a total length written, when it came as full lengths or coil' },
      total_length_unit: { ...str, description: 'the unit of total_length as written (m, ft, mm)' },
      weight_kg: { ...num, description: 'the total weight written, in kg' },
      measurements: {
        type: 'array',
        description: 'Each measured size as a series over the pieces checked: one entry per row of the app form ("OD front", "OD back", "ID front", "ID back", "Length", or a size the QC person named), or per column of the older sheet\'s table.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', description: 'the size as printed or written, e.g. "OD front", "Length", "Thread dia"' },
            values: { type: 'array', items: { type: ['number', 'null'] }, description: 'the figures for piece 1, 2, 3 … in order, in mm; null for a blank or unclear cell' },
          },
          required: ['name', 'values'],
        },
      },
      weighed_pcs: { ...num, description: 'how many pieces were weighed ("Weight of 10 pcs" → 10, unless another count is written)' },
      weighed_kg: { ...num, description: 'their weight in kg' },
      checks: {
        type: 'array',
        description: 'Each printed check with what was marked.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            check: { type: 'string', description: 'the check as printed, e.g. "Round shape", "It\'s oval or not"' },
            passes: { type: ['boolean', 'null'], description: 'true when the material PASSES this check — "OK", or "Not" against "It\'s oval or not" / "It\'s bend or not" (not oval, not bent) — false when it fails, null when blank or unclear' },
            written: { type: 'string', description: 'what was written or ticked, exactly' },
          },
          required: ['check', 'passes', 'written'],
        },
      },
      result_ticked: { type: ['string', 'null'], enum: ['accept_all', 'accept_part', 'reject_all', null] },
      accepted_written: { ...num, description: 'the accepted quantity written in the result section' },
      accepted_unit: { ...str, description: 'the unit ticked or written beside the accepted quantity (pcs, ft, m, kg); null when none' },
      rejected_written: { ...num, description: 'the rejected quantity written in the result section' },
      rejection_reason: str,
      remarks: { type: 'array', items: { type: 'string' }, description: 'every remark written, exactly (e.g. "colour different"). Leave out names, signatures and dates.' },
      received_from: { ...str, description: 'who it was received from, as written (e.g. "PT")' },
      received_date: { ...str, description: 'the date it was received, YYYY-MM-DD' },
      qc_date: { ...str, description: 'the date of the report, YYYY-MM-DD' },
      checked_by: { ...str, description: 'the name of the person who checked, as written' },
      unclear: { type: 'array', items: { type: 'string' }, description: 'each figure that is overwritten or could be read two ways' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      notes: { type: 'string', description: 'anything the QC person should check' },
    },
    required: ['readable', 'form', 'ref_po', 'ref_line', 'material_written', 'size_written', 'thickness_mm', 'seamless', 'came_as',
      'bundles', 'total_pieces', 'piece_length_mm', 'total_length', 'total_length_unit', 'weight_kg', 'measurements', 'weighed_pcs', 'weighed_kg', 'checks',
      'result_ticked', 'accepted_written', 'accepted_unit', 'rejected_written', 'rejection_reason', 'remarks', 'received_from', 'received_date',
      'qc_date', 'checked_by', 'unclear', 'confidence', 'notes'],
  },
};

const PROMPT = (ctx) => `This is a photo of a Raw Material QC Report from our heater factory, filled by hand by our QC person when material arrived. It is being checked against our purchase order ${ctx.po_number}, line ${ctx.line_id}: "${ctx.description}"${ctx.item_code ? ` — our item ${ctx.item_code} (${ctx.item_name})` : ''}, ordered ${ctx.qty} ${ctx.unit || ''}${ctx.billed_qty != null ? `, billed ${ctx.billed_qty} ${ctx.unit || ''}` : ''}.

How to read it:
- Read what is written, exactly. A figure that is not clearly legible is null — never a guess — and goes in unclear. A figure written over another: read the final figure and say so in unclear.
- The app's printed form can hold SEVERAL items, each in its own block that starts with a "QC REF" box (PO number and LINE number). Read ONLY the block whose QC REF says LINE ${ctx.line_id}, and copy its PO and LINE exactly. Ignore every other block. If no block on the sheet is for LINE ${ctx.line_id}, readable is false and notes says which lines the sheet has. The sheet's footer (received from, received on, checked by, date) belongs to every block.
- Our older sheet is one item per sheet and has no QC REF box (ref_po and ref_line null).
- Count: when cut pieces were counted ("1st bundle = 150 pcs & 2nd bundle = 150 pcs", "total = 300 pcs received", "Pipe length 810 mm"), came_as is "pieces": give each bundle with its pieces and the length of each piece, the total pieces, and the piece length in mm. When full lengths or a coil were measured as a total length, came_as is "length". When it was weighed, came_as is "weight".
- Measurements: on the app form each size is a row and pieces 1–10 are columns; on the older sheet each piece is a row. Either way give one entry per size (OD front, OD back, ID front, ID back, Length, or the size the QC person named) with the figures for each piece in order.
- "Weight of [10] pcs = [x] kg": give weighed_pcs and weighed_kg.
- Checks: passes is whether the MATERIAL IS GOOD on that check. "Perfect round shape or not: OK" passes. "It's oval or not: Not" passes (it is not oval). "It's bend or not: Not" passes (not bent). "How it's finishing: fine" passes. "Weld joint perfect or not: Not joint — seamless" passes and means seamless = true. A tick under ✗ or "not ok" fails.
- Remarks written anywhere ("colour different", "2 pcs dent") go in remarks. Names, signatures and dates are not remarks.
- "PT" as the sender is Peena Traders.

Call qc_report once.`;

async function readQcReport({ buffer, mimetype, ctx }) {
  const client = getClient();
  if (!client) return { readable: false, notes: 'QC report reading is not set up on the server (no API key).' };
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
    messages: [{ role: 'user', content: [doc, { type: 'text', text: PROMPT(ctx) }] }],
  }).finalMessage();
  const call = (resp.content || []).find(c => c.type === 'tool_use' && c.name === TOOL.name);
  if (!call) return { readable: false, notes: 'The report could not be read — take the photo again, flat and in good light.' };
  const out = call.input || {};
  for (const k of ['bundles', 'measurements', 'checks', 'remarks', 'unclear']) out[k] = Array.isArray(out[k]) ? out[k] : [];
  out.model = MODEL;
  return out;
}

// ── What the PO item is, from its inventory code and name ────────────────────
const MATERIALS = [
  ['SS316', /\b(?:ss|aisi)?\s*-?\s*316\b/i],
  ['SS304', /\b(?:ss|aisi)?\s*-?\s*304\b/i],
  ['SS310', /\b(?:ss|aisi)?\s*-?\s*310\b/i],
  ['Incoloy', /incoloy|\binc\b|inconel/i],
  ['Copper', /copper|\bcu\b/i],
];
const materialOf = (text) => (MATERIALS.find(([, re]) => re.test(String(text || '').replace(/-/g, ' '))) || [null])[0];
function itemSpec(inv) {
  if (!inv) return {};
  const code = String(inv.item_code || ''), name = String(inv.name || '');
  const text = `${code} ${name}`;
  let thickness = null;
  const m1 = name.match(/(\d+(?:\.\d+)?)\s*mm\s*thick/i) || name.match(/(0\.\d+)\s*(?:mm)?\s*thick/i) || name.match(/thickness\s*(\d+(?:\.\d+)?)/i);
  if (m1) thickness = Number(m1[1]);
  else if (/tube/i.test(inv.category || '')) {   // tube codes carry the wall: T06 = 0.6 mm, -07- = 0.7 mm
    const m2 = code.match(/-T0?(\d)(?:-|$)/i) || code.match(/-0(\d)(?:-|$)/);
    if (m2) thickness = Number(m2[1]) / 10;
  }
  const od = (name.match(/\bOD\s*([\d.]+)/i) || [])[1];
  const id = (name.match(/\bID\s*([\d.]+)/i) || [])[1];
  // A 3/8" or 1/2" tube with no OD in its name: the nominal OD.
  const nominal = /3\/8|3\.8|\b038\b/.test(text) ? 9.525 : /1\/2|\b-12-/.test(text) ? 12.7 : null;
  return {
    material: materialOf(text),
    thickness,
    seamless: /seamless/i.test(name) || /-SML\b/i.test(code),
    od: od ? Number(od) : nominal,
    odNamed: !!od,
    id: id ? Number(id) : null,
    isTube: /tube/i.test(inv.category || ''),
  };
}

const r2 = (v) => Math.round(Number(v) * 100) / 100;
const range = (vals) => {
  const v = vals.filter(x => Number.isFinite(x) && x > 0);
  if (!v.length) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  return { lo, hi, avg: v.reduce((a, b) => a + b, 0) / v.length, n: v.length, text: lo === hi ? `${lo}` : `${lo}–${hi}` };
};

// ── From the report to the QC form ───────────────────────────────────────────
// line: { id, po_number, unit, qty, billed_qty }, inv: inventory row (or null),
// stockUnit: the item's unit. Returns what to fill in and what to look at.
function proposeFromReport(read, { line, inv, stockUnit }) {
  const flags = [];      // must look at before approving
  const info = [];       // how the figures were worked out
  const spec = itemSpec(inv);
  const out = { accepted_qty: null, rejected_qty: null, rejection_reason: null, piece_length_mm: null, pieces: null, total_mm: null, mode: null, weighed_pcs: null, weighed_kg: null, observations: '', flags, info };
  if (!read || !read.readable) { flags.push(read?.notes || 'The report could not be read.'); return out; }

  // The printed QC REF must be this PO and line.
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (read.ref_po && norm(read.ref_po) !== norm(line.po_number)) flags.push(`This report is for ${read.ref_po}, not ${line.po_number}.`);
  if (read.ref_line != null && Number(read.ref_line) !== Number(line.id)) flags.push(`This report is for line ${read.ref_line}, not line ${line.id} — check it is the right item's sheet.`);

  // Count: pieces × length, a total length, or a weight.
  const bundles = (read.bundles || []).filter(b => Number(b.pieces) > 0);
  const bundlePieces = bundles.reduce((a, b) => a + Number(b.pieces), 0);
  const pieces = Number(read.total_pieces) > 0 ? Number(read.total_pieces) : (bundlePieces > 0 ? bundlePieces : null);
  if (Number(read.total_pieces) > 0 && bundlePieces > 0 && Math.abs(bundlePieces - Number(read.total_pieces)) > 0.5) {
    flags.push(`The bundles add up to ${bundlePieces} pcs but the total written is ${read.total_pieces} pcs.`);
  }
  const lens = bundles.map(b => Number(b.length_mm)).filter(x => x > 0);
  const allSame = lens.length && lens.every(x => x === lens[0]);
  let pieceLen = Number(read.piece_length_mm) > 0 ? Number(read.piece_length_mm) : (allSame ? lens[0] : null);
  let totalMm = null;
  if (bundles.length && bundles.every(b => Number(b.length_mm) > 0) && (!Number(read.total_pieces) || Math.abs(bundlePieces - Number(read.total_pieces)) <= 0.5)) {
    totalMm = bundles.reduce((a, b) => a + Number(b.pieces) * Number(b.length_mm), 0);
  } else if (pieces && pieceLen) totalMm = pieces * pieceLen;
  if (lens.length && !allSame) {
    // Lots of different lengths: stock goes in at the average piece, so pieces × it = the true total.
    if (totalMm && pieces) pieceLen = Math.round(totalMm / pieces * 1000) / 1000;
    info.push(`Lots of different lengths: ${bundles.map(b => `${b.pieces} × ${b.length_mm} mm`).join(' + ')}${pieceLen ? ` — ${pieceLen} mm a piece on average` : ''}.`);
  }
  out.pieces = pieces; out.piece_length_mm = pieceLen; out.total_mm = totalMm;

  const poKey = unitKey(line.unit);
  const poLen = LENGTH_MM[poKey];
  const stockLen = stockUnit ? LENGTH_MM[unitKey(stockUnit)] : null;
  const cameAs = read.came_as || (pieces ? 'pieces' : Number(read.total_length) > 0 ? 'length' : Number(read.weight_kg) > 0 ? 'weight' : null);
  // A quantity written in `unit` (pcs, a length, kg) in the PO's unit; null when it cannot be turned.
  const toPo = (val, unit) => {
    const v = Number(val);
    if (!(v >= 0) || val == null) return null;
    if (sameUnit(unit, line.unit) && normU(unit)) return v;
    if (isPieceUnit(unit)) {
      if (isPieceUnit(line.unit)) return v;
      if (poLen && pieceLen) return r2(v * pieceLen / poLen);
      return null;
    }
    const uLen = LENGTH_MM[unitKey(unit)];
    if (uLen) {
      if (poLen) return r2(v * uLen / poLen);
      if (isPieceUnit(line.unit) && pieceLen) return Math.round(v * uLen / pieceLen);
      return null;
    }
    if (isWeightUnit(unit) && isWeightUnit(line.unit)) {
      const kg = unitKey(unit) === unitKey('g') ? v / 1000 : v;
      return unitKey(line.unit) === unitKey('g') ? r2(kg * 1000) : kg;
    }
    return null;
  };

  // Everything that came (accepted + rejected), in the PO's unit.
  let arrived = null;
  if (cameAs === 'pieces' && pieces) {
    arrived = poLen && totalMm ? r2(totalMm / poLen) : toPo(pieces, 'pcs');
    if (arrived == null) {
      flags.push(poLen ? `The report counts ${pieces} pieces but no length for each piece — the PO is in ${line.unit}. Ask QC for the piece length.`
        : `The report counts ${pieces} pieces; the PO is in ${line.unit}. Enter the ${line.unit} yourself.`);
    } else if (poLen) info.push(`${pieces} pcs${pieceLen ? ` × ${pieceLen} mm` : ''} = ${arrived} ${line.unit} (the PO is in ${line.unit}).`);
    else if (pieceLen && stockLen) info.push(`${pieces} pcs × ${pieceLen} mm = ${r2(pieces * pieceLen / stockLen)} ${stockUnit} into stock.`);
  } else if (cameAs === 'length' && Number(read.total_length) > 0) {
    arrived = toPo(read.total_length, read.total_length_unit);
    if (arrived == null) flags.push(`The report gives ${read.total_length} ${read.total_length_unit || ''}; the PO is in ${line.unit}. Enter the ${line.unit} yourself.`);
  } else if (cameAs === 'weight' && Number(read.weight_kg) > 0) {
    arrived = toPo(read.weight_kg, 'kg');
    if (arrived == null) flags.push(`The report gives ${read.weight_kg} kg; the PO is in ${line.unit}. Enter the ${line.unit} yourself.`);
  } else {
    flags.push('The report has no count — enter the quantity yourself.');
  }

  // The result QC ticked: what is accepted and what rejected, in the PO's unit.
  const countUnit = read.accepted_unit || (cameAs === 'pieces' ? 'pcs' : cameAs === 'weight' ? 'kg' : read.total_length_unit);
  out.accepted_qty = arrived;
  if (read.result_ticked === 'reject_all') { out.mode = 'rejected'; out.rejected_qty = arrived; }
  else if (read.result_ticked === 'accept_part') {
    out.mode = 'partial';
    const acc = read.accepted_written != null ? toPo(read.accepted_written, countUnit) : null;
    let rej = read.rejected_written != null ? toPo(read.rejected_written, countUnit) : null;
    if (acc != null) out.accepted_qty = acc;
    if (rej == null && acc != null && arrived != null && arrived > acc) rej = r2(arrived - acc);
    out.rejected_qty = rej;
    flags.push(`The report says part accepted${read.accepted_written != null ? `: ${read.accepted_written} accepted` : ''}${read.rejected_written != null ? `, ${read.rejected_written} rejected` : ''}${read.rejection_reason ? ` — ${read.rejection_reason}` : ''}${acc != null && countUnit && !sameUnit(countUnit, line.unit) ? ` (= ${acc} ${line.unit} accepted${rej != null ? `, ${rej} ${line.unit} rejected` : ''})` : ''}. Add the rejection photos.`);
  } else if (read.result_ticked === 'accept_all') out.mode = 'approved';
  if (read.rejection_reason) out.rejection_reason = read.rejection_reason;

  // Against the bill, or the PO when there is no bill. Counted pieces are
  // exact; weighed or measured goods have 0.5% for the scale or tape.
  const against = line.billed_qty != null ? Number(line.billed_qty) : Number(line.qty);
  if (arrived != null && against > 0) {
    const d = arrived - against;
    const allow = isPieceUnit(line.unit) ? 0.5 : Math.max(0.005 * against, 0.01);
    if (Math.abs(d) > allow) {
      flags.push(`The report comes to ${arrived} ${line.unit}; the ${line.billed_qty != null ? 'bill' : 'PO'} says ${against} ${line.unit} (${d > 0 ? `${r2(d)} more` : `${r2(-d)} less`}).${cameAs === 'pieces' && poLen ? ` If the ${line.billed_qty != null ? 'bill' : 'PO'} counted pieces as ${line.unit}, the PO line's unit is wrong.` : ''}`);
    }
  }

  // Is it the material the PO asked for?
  const repMat = materialOf(read.material_written);
  if (spec.material && repMat && repMat !== spec.material) flags.push(`The report says ${read.material_written}; this line is ${spec.material} (${inv.item_code}).`);
  if (spec.thickness && Number(read.thickness_mm) > 0 && Math.abs(Number(read.thickness_mm) - spec.thickness) > 0.05) {
    flags.push(`The report says ${read.thickness_mm} mm thick; ${inv.item_code} is ${spec.thickness} mm.`);
  }
  if (spec.isTube && read.seamless != null && read.seamless !== !!spec.seamless) {
    flags.push(read.seamless ? `The report says seamless; ${inv.item_code} is not a seamless tube.` : `The report says welded / has a joint; ${inv.item_code} is seamless.`);
  }

  // Measurements.
  const series = (re) => (read.measurements || []).filter(m => re.test(m.name || '')).flatMap(m => (m.values || []).map(Number));
  const od = range(series(/\bod\b|outer/i));
  const idr = range(series(/\bid\b|inner|bore/i));
  const ln = range(series(/length|\blen\b/i));
  const checked = Math.max(0, ...(read.measurements || []).map(m => (m.values || []).filter(v => Number(v) > 0).length));
  if (od && od.hi - od.lo > 0.3) flags.push(`OD varies ${od.text} mm across the pieces checked.`);
  if (od && spec.od && Math.abs(od.avg - spec.od) > 0.3) flags.push(`OD measured ${od.text} mm; ${inv.item_code} is ${spec.odNamed ? '' : 'nominally '}${r2(spec.od)} mm.`);
  if (idr && spec.id && Math.abs(idr.avg - spec.id) > 0.3) flags.push(`ID measured ${idr.text} mm; ${inv.item_code} is ${spec.id} mm.`);
  if (ln && pieceLen && (ln.hi - pieceLen > 5 || pieceLen - ln.lo > 5)) flags.push(`Pieces measured ${ln.text} mm against ${pieceLen} mm written for the lot.`);
  if (Number(read.weighed_kg) > 0) { out.weighed_pcs = Number(read.weighed_pcs) > 0 ? Number(read.weighed_pcs) : 10; out.weighed_kg = Number(read.weighed_kg); }

  // Checks and remarks.
  const failed = (read.checks || []).filter(c => c.passes === false);
  for (const c of failed) flags.push(`Check not OK: ${c.check} — ${c.written}.`);
  const WORRY = /differ|damage|rust|crack|dent|bend|bent|scratch|short|less|broken|leak|oval|mark|wrong/i;
  for (const r of read.remarks || []) if (WORRY.test(r)) flags.push(`Remark on the report: "${r}".`);
  for (const u of read.unclear || []) flags.push(`Unclear on the report: ${u}.`);
  if (read.confidence === 'low') flags.push('The photo was hard to read — check every figure.');

  // One line for the QC record.
  const parts = [];
  if (pieces && pieceLen) parts.push(`${bundles.length > 1 ? `${bundles.length} bundles, ` : ''}${pieces} pcs × ${pieceLen} mm`);
  else if (pieces) parts.push(`${pieces} pcs`);
  if (od) parts.push(`OD ${od.text} mm`);
  if (idr) parts.push(`ID ${idr.text} mm`);
  if (checked) parts.push(`${checked} checked`);
  const other = (read.measurements || []).filter(m => !/\bod\b|outer|\bid\b|inner|bore|length|\blen\b/i.test(m.name || '')).map(m => [m.name, range((m.values || []).map(Number))]).filter(([, r]) => r);
  for (const [nm, r] of other) parts.push(`${nm} ${r.text} mm`);
  if (read.thickness_mm) parts.push(`${read.thickness_mm} mm thick`);
  if (read.seamless === true) parts.push('seamless');
  // A passed check in plain words: "It's oval or not" passed = not oval.
  const passedAs = (c) => {
    const t = String(c || '').replace(/\s+or\s+not$/i, '').replace(/^(how\s+)?it'?s\s+/i, '').trim();
    if (/oval/i.test(t)) return 'not oval';
    if (/bend|bent/i.test(t)) return 'not bent';
    if (/round/i.test(t)) return 'round';
    if (/finish|colou?r/i.test(t)) return 'finish';
    if (/dent|crack|rust/i.test(t)) return 'no dent/rust';
    if (/joint|weld/i.test(t)) return 'joint';
    return t.toLowerCase();
  };
  const ok = (read.checks || []).filter(c => c.passes === true).map(c => passedAs(c.check));
  if (ok.length) parts.push(`OK: ${ok.join(', ')}`);
  if (failed.length) parts.push(`NOT OK: ${failed.map(c => c.check).join(', ')}`);
  if ((read.remarks || []).length) parts.push(`remarks: ${read.remarks.join('; ')}`);
  if (read.checked_by) parts.push(`checked by ${read.checked_by}${read.qc_date ? ` ${read.qc_date}` : ''}`);
  out.observations = `QC report: ${parts.join(' · ')}`.slice(0, 600);
  return out;
}

// ── The blank form QC prints — every item of a delivery on as few pages as fit ──
// Owner (1 Jan 2027): "make sure we not wasting a lot of pages — if an invoice's
// material has all come, in QC they can fit in a page". One header and one
// footer per sheet; each PO line is a compact block (about 3 tube lines or 4
// other lines to an A4 page) that never splits across pages. Each block starts
// with its QC REF so the photo of a many-item sheet still finds each line.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtD = (d) => { if (!d) return ''; const s = String(d instanceof Date ? d.toISOString() : d).slice(0, 10); const [y, m, dd] = s.split('-'); return dd ? `${dd}.${m}.${y}` : s; };

function printQcReportSheet({ po, supplier, lines }) {
  const box = (w = 70) => `<span class="box" style="width:${w}px"></span>`;
  const tick = (label) => `<span class="tk"><span class="sq"></span>${esc(label)}</span>`;
  const okNot = (label) => `<td class="ck">${esc(label)}</td><td class="on"><span class="sq"></span>OK <span class="sq"></span>NOT OK</td>`;
  const cells = (n) => Array.from({ length: n }, () => '<td></td>').join('');
  const block = ({ line, inv }) => {
    const spec = itemSpec(inv);
    const tube = spec.isTube;
    const expect = [spec.material, spec.seamless ? 'seamless' : null, spec.thickness ? `${spec.thickness} mm thick` : null,
      spec.od ? `OD ${spec.odNamed ? '' : '≈ '}${r2(spec.od)}` : null, spec.id ? `ID ${spec.id}` : null].filter(Boolean).join(' · ');
    const sizeRows = tube ? ['OD front', 'OD back', 'ID front', 'ID back', 'Length'] : ['Size 1 = ________', 'Size 2 = ________', 'Length'];
    return `<div class="blk">
  <div class="bh"><span class="ref">${esc(po.po_number)} · LINE ${line.id}</span>
    <span class="it"><b>${esc(inv ? inv.item_code : '')}</b> ${esc(inv ? inv.name : line.description)}${inv && line.description && line.description !== inv.name ? ` <span class="pod">(PO: ${esc(line.description)})</span>` : ''}<br>
    Ordered <b>${esc(line.qty)} ${esc(line.unit || '')}</b>${line.billed_qty != null ? ` · Billed <b>${esc(line.billed_qty)} ${esc(line.unit || '')}</b>` : ''}${expect ? ` · Should be: ${esc(expect)}` : ''}</span></div>
  <div class="ln"><b>Came as</b> ${tick('Cut pieces')}${tick('Full lengths / coil')}${tick('By weight')}${tick('Loose pieces')}</div>
  <div class="ln"><b>Count</b> Lot 1 ${box(46)}pcs ×${box(52)}mm &nbsp; Lot 2 ${box(46)}pcs ×${box(52)}mm &nbsp; Lot 3 ${box(46)}pcs ×${box(52)}mm</div>
  <div class="ln">Total pieces ${box(58)} &nbsp; Total length ${box(58)}${tick('m')}${tick('ft')} &nbsp; Total weight ${box(58)}kg &nbsp; Weight of ${box(26)}pcs =${box(52)}kg</div>
  ${tube ? `<div class="ln"><b>Material</b> written on tube/tag ${box(150)} ${tick('Seamless')}${tick('Welded')} Wall ${box(40)}mm</div>` : ''}
  <table class="grid"><tr><th class="sz">mm</th>${Array.from({ length: 10 }, (_, i) => `<th>${i + 1}</th>`).join('')}</tr>
    ${sizeRows.map(r => `<tr><th class="sz">${esc(r)}</th>${cells(10)}</tr>`).join('')}</table>
  <table class="checks"><tr>${okNot(tube ? 'Round' : 'Shape / size')}${okNot(tube ? 'Not oval' : 'Thread / holes')}${okNot('Not bent')}</tr>
    <tr>${okNot('Finish / colour')}${okNot('No dent / rust')}${okNot(tube ? 'Joint (seamless: none)' : 'Matches drawing')}</tr></table>
  <div class="ln"><b>Result</b> ${tick('Accept all')}${tick('Accept part')}${tick('Reject all')} Accepted ${box(54)} Rejected ${box(54)} Remarks / reason ${box(150)}</div>
</div>`;
  };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>QC Report — ${esc(po.po_number)}</title>
<style>
  @page { size: A4; margin: 8mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; font-size: 10.5px; margin: 0; }
  .sheet { max-width: 194mm; margin: 0 auto; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #000; padding-bottom: 3px; margin-bottom: 4px; }
  h1 { font-size: 14px; margin: 0; }
  .hint { font-size: 9px; }
  .blk { border: 1.5px solid #000; padding: 3px 5px 4px; margin-bottom: 5px; break-inside: avoid; page-break-inside: avoid; }
  .bh { display: flex; gap: 8px; align-items: flex-start; margin-bottom: 2px; }
  .ref { border: 2.5px solid #000; padding: 2px 6px; font-family: 'Courier New', monospace; font-size: 13px; font-weight: bold; white-space: nowrap; }
  .it { line-height: 1.3; }
  .pod { color: #333; }
  .ln { margin: 2px 0; white-space: nowrap; }
  .box { display: inline-block; height: 17px; border: 1.3px solid #000; vertical-align: middle; margin: 0 3px; }
  .tk { display: inline-flex; align-items: center; gap: 3px; margin: 0 7px 0 3px; }
  .sq { display: inline-block; width: 11px; height: 11px; border: 1.3px solid #000; margin-right: 2px; vertical-align: middle; }
  table { border-collapse: collapse; width: 100%; }
  .grid { margin: 2px 0; }
  .grid td, .grid th { border: 1.2px solid #000; height: 17px; text-align: center; font-size: 9.5px; padding: 0 2px; }
  .grid th { background: #eee; }
  .grid .sz { width: 92px; text-align: left; }
  .checks td { border: 1.2px solid #000; padding: 1px 4px; height: 17px; font-size: 9.5px; }
  .checks td.ck { width: 14%; }
  .checks td.on { width: 19%; white-space: nowrap; }
  .foot { display: flex; gap: 10px; margin-top: 4px; white-space: nowrap; break-inside: avoid; }
  .print { margin: 8px auto; text-align: center; }
  @media print { .print { display: none; } }
</style></head><body><div class="sheet">
<div class="print"><button onclick="window.print()" style="font-size:14px;padding:6px 18px">Print</button></div>
<div class="top"><div><h1>Peena Heat Elements — Raw Material QC Report</h1>
  <div class="hint">${esc(po.po_number)}${supplier ? ` — ${esc(supplier)}` : ''} · ${lines.length} item${lines.length === 1 ? '' : 's'}. One block per item. Dark pen, numbers only in boxes. A mistake: cross it out and write beside it — never over it. Piece length = length of EACH piece in mm.</div></div></div>
${lines.map(block).join('\n')}
<div class="foot"><span>Received from ${box(105)}</span><span>Received on ${box(72)}</span><span>Checked by ${box(105)}</span><span>Date ${box(68)}</span><span>Sign ${box(70)}</span></div>
</div></body></html>`;
}

module.exports = { readQcReport, proposeFromReport, printQcReportSheet, itemSpec, materialOf };
