// ── Electronic Delivery Challans (owner, 31 Dec 2026) ─────────────────────────
// Goods that leave without a tax invoice (Rule 55 of the CGST Rules, 2017): a
// replacement or repair sent at dispatch, job work, goods returned or passed on
// ("not for sale"), anything else. Printed in her format
// (Delivery_Challan_Format_PHE.pdf): the letterhead, the Rule 55 line, the
// consignor/consignee boxes, the goods table, the reason box and her stamp.
//
// Numbers (owner): "EDC" — Electronic Delivery Challan — and the short year,
// "let it be 26/27 and not 2026/27": EDC-PHE-05/26-27. Per financial year
// (April–March). Four challans were made by hand before the app (DC-PHE-01 to
// 04/2026-27), so 26-27 starts at 05.
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { MODEL } = require('./invoiceReader');

const PREFIX = 'EDC-PHE';
const START_SEQ = { '26-27': 5 };
const EWAY_LIMIT = 50000;          // an e-way bill is needed above ₹50,000
const CONSIGNOR = {
  name: 'PEENA HEAT ELEMENTS LLP',
  address: 'Shed No. 2 to 5, Ravi Estate, Near Kothari Char Rasta, Santej, Tal: Kalol, Dist.: Gandhinagar – 382721, Gujarat',
  gstin: '24ABGFP7267B1ZA',
};
const REASONS = {
  job_work: 'Job Work',
  return_replacement: 'Return / Replacement',
  not_for_sale: 'Not for Sale',
  others: 'Others',
};
const UNITS = ['Nos', 'Pcs', 'Kg', 'Mtr', 'Set', 'Box', 'Pkt', 'Ltr', 'Roll'];

// GST state codes — the first two digits of a GSTIN.
const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
function placeOfSupply(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  const st = STATES[g.slice(0, 2)];
  return st && GSTIN_RE.test(g) ? `${st} (${g.slice(0, 2)})` : '';
}

// Today in India, as YYYY-MM-DD.
function todayIst() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
// The financial year of a date: April 2026 – March 2027 → "26-27".
function fyOf(isoDate) {
  const [y, m] = String(isoDate).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}
const challanNo = (fy, seq) => `${PREFIX}-${String(seq).padStart(2, '0')}/${fy}`;

const str = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const text = (v, max = 2000) => String(v ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
const num = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const round2 = (n) => Math.round(n * 100) / 100;

// The challan as typed, checked. Returns { error } or { value }.
function clean(body, { today = todayIst() } = {}) {
  const b = body || {};
  const v = {
    challan_date: str(b.challan_date, 10) || today,
    consignee_name: str(b.consignee_name, 200),
    consignee_address: text(b.consignee_address, 600),
    ship_to_address: text(b.ship_to_address, 600),
    consignee_gstin: str(b.consignee_gstin, 20).toUpperCase(),
    place_of_supply: str(b.place_of_supply, 80),
    transporter: str(b.transporter, 120),
    lr_no: str(b.lr_no, 60),
    vehicle_no: str(b.vehicle_no, 30).toUpperCase(),
    eway_bill_no: str(b.eway_bill_no, 30),
    packages: str(b.packages, 200),
    reason: str(b.reason, 30),
    reason_other: str(b.reason_other, 120),
    details: text(b.details, 2000),
    customer_id: Number(b.customer_id) > 0 ? Number(b.customer_id) : null,
    supplier_id: Number(b.supplier_id) > 0 ? Number(b.supplier_id) : null,
    query_id: Number(b.query_id) > 0 ? Number(b.query_id) : null,
    po_id: Number(b.po_id) > 0 ? Number(b.po_id) : null,
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.challan_date) || Number.isNaN(Date.parse(v.challan_date))) return { error: 'The challan date is not a date.' };
  if (v.challan_date > today) return { error: 'The challan date cannot be after today.' };
  if (!v.consignee_name) return { error: 'Enter who the goods go to (the consignee).' };
  if (!v.consignee_address) return { error: `Enter the consignee's address.` };
  if (v.consignee_gstin && !GSTIN_RE.test(v.consignee_gstin)) return { error: `The consignee's GSTIN "${v.consignee_gstin}" is not a valid GSTIN — check it, or leave it blank if they have none.` };
  if (!v.place_of_supply) v.place_of_supply = placeOfSupply(v.consignee_gstin);
  if (!v.place_of_supply) return { error: 'Enter the place of supply (the state the goods go to).' };
  if (!REASONS[v.reason]) return { error: 'Pick the reason for the movement.' };
  if (v.reason === 'others' && !v.reason_other) return { error: 'Say what the "Others" reason is.' };
  if (v.reason !== 'others') v.reason_other = '';
  if (v.customer_id && v.supplier_id) v.supplier_id = null;

  const raw = Array.isArray(b.lines) ? b.lines : [];
  const lines = [];
  for (const [i, l] of raw.entries()) {
    const row = {
      description: str(l?.description, 200),
      sub: str(l?.sub, 200),
      hsn: str(l?.hsn, 12),
      qty: num(l?.qty),
      unit: str(l?.unit, 12) || 'Nos',
      weight_kg: num(l?.weight_kg),
      value: num(l?.value),
      incl_gst: !!l?.incl_gst,
      inventory_item_id: Number(l?.inventory_item_id) > 0 ? Number(l.inventory_item_id) : null,
    };
    const blank = !row.description && row.qty == null && row.value == null && !row.hsn;
    if (blank) continue;
    const n = i + 1;
    if (!row.description) return { error: `Line ${n}: describe the goods.` };
    if (row.hsn && !/^\d{4}(\d{2}){0,2}$/.test(row.hsn)) return { error: `Line ${n}: the HSN code is 4, 6 or 8 digits.` };
    if (row.qty == null || Number.isNaN(row.qty) || !(row.qty > 0)) return { error: `Line ${n}: enter the quantity.` };
    if (['nos', 'pcs', 'set', 'box', 'pkt', 'roll'].includes(row.unit.toLowerCase()) && !Number.isInteger(row.qty)) {
      return { error: `Line ${n}: ${row.unit} is counted in whole numbers.` };
    }
    if (Number.isNaN(row.weight_kg) || (row.weight_kg != null && row.weight_kg < 0)) return { error: `Line ${n}: the weight is not a number.` };
    if (row.value == null || Number.isNaN(row.value) || row.value < 0) return { error: `Line ${n}: enter the value in ₹ (needed for transport and the e-way bill).` };
    row.value = round2(row.value);
    lines.push(row);
  }
  if (!lines.length) return { error: 'Add at least one line of goods.' };
  if (lines.length > 15) return { error: 'One challan holds up to 15 lines — make a second challan for the rest.' };
  v.lines = lines;
  v.total_value = round2(lines.reduce((a, l) => a + l.value, 0));
  return { value: v };
}

// What is still missing before the goods can leave on it.
function missingForDispatch(ch) {
  const out = [];
  if (ch.status !== 'issued') out.push('the challan is cancelled');
  if (ch.needs_owner_ok && !ch.owner_ok_at) out.push(`waiting for the owner's OK (a normal order going on a challan instead of an invoice)`);
  if (Number(ch.total_value) > EWAY_LIMIT && !String(ch.eway_bill_no || '').trim()) out.push(`the e-way bill number (value ₹${fmtMoney(ch.total_value)} is above ₹50,000)`);
  return out;
}

// ── The print ────────────────────────────────────────────────────────────────
// The letterhead is in the code; the signatory's stamp is not (it is her
// signature) — it is kept in the database (app_assets 'edc_stamp') and read
// at print time, and only ever leaves the server as a copy marked for one
// challan (lib/challanStamp.js). No stamp stored → an empty signatory box.
let HEADER;
function headerImage() {
  if (HEADER !== undefined) return HEADER;
  try { HEADER = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'edc-header.jpg')).toString('base64'); } catch { HEADER = null; }
  return HEADER;
}
let STAMP = null, stampReadAt = 0;
async function loadStamp(db) {
  if (STAMP && Date.now() - stampReadAt < 10 * 60e3) return STAMP;
  try {
    const r = await db.get(`SELECT mime, encode(data, 'base64') AS b64 FROM app_assets WHERE key = 'edc_stamp'`);
    STAMP = r ? { mime: r.mime, b64: r.b64 } : null;
    stampReadAt = Date.now();
  } catch { STAMP = null; }
  return STAMP;
}
function forgetStamp() { STAMP = null; stampReadAt = 0; }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => { const s = d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10); const [y, m, dd] = s.split('-'); return y ? `${dd}.${m}.${y}` : ''; };
function fmtMoney(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
// Up to 3 decimals, as written (24.737 kg stays 24.737).
const fmtQty = (n) => { const v = Number(n); return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000); };
const blankLine = '<span class="blank">____________</span>';

// sign: 'VMS' → no stamp; the letters VMS sign it (plating challans, owner 31 Dec 2026).
function renderChallanHtml(ch, { stamp = null, sign = null } = {}) {
  const img = { header: headerImage(), stamp: sign ? null : stamp };
  const lines = Array.isArray(ch.lines) ? ch.lines : [];
  const value = Number(ch.total_value) || 0;
  const eway = String(ch.eway_bill_no || '').trim()
    ? `<b>E-way Bill No. :</b> ${esc(ch.eway_bill_no)}`
    : value > EWAY_LIMIT ? `<b>E-way Bill No. :</b> ${blankLine} <span class="small">(value above ₹50,000)</span>`
      : '<b>E-way Bill :</b> Not required (value below ₹50,000)';
  const reasonWord = ch.reason === 'others' ? `OTHERS — ${String(ch.reason_other || '').toUpperCase()}` : String(REASONS[ch.reason] || '').toUpperCase();
  const weights = lines.filter(l => l.weight_kg != null);
  const rows = lines.map((l, i) => `<tr>
      <td class="c">${i + 1}</td>
      <td><b>${esc(l.description)}</b>${l.sub ? `<div class="small">${esc(l.sub)}</div>` : ''}</td>
      <td class="c">${esc(l.hsn || '')}</td>
      <td class="c"><b>${esc(fmtQty(l.qty))}</b></td>
      <td class="c">${esc(l.unit || '')}</td>
      <td class="c"><b>${l.weight_kg != null ? esc(fmtQty(l.weight_kg)) : ''}</b></td>
      <td class="r"><b>${esc(fmtMoney(l.value))}</b>${l.incl_gst ? '<div class="small c">(incl. GST)</div>' : ''}</td>
    </tr>`).join('');
  const totalRow = lines.length > 1 ? `<tr class="tot"><td></td><td><b>Total</b></td><td></td><td></td><td></td>
      <td class="c"><b>${weights.length ? esc(fmtQty(weights.reduce((a, l) => a + Number(l.weight_kg), 0))) : ''}</b></td>
      <td class="r"><b>${esc(fmtMoney(value))}</b></td></tr>` : '';
  const cancelled = ch.status === 'cancelled';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(ch.challan_no)} — ${esc(ch.consignee_name)}</title>
<style>
  @page { size: A4; margin: 12mm 12mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; font-size: 11.5px; color: #111; margin: 0; }
  .page { width: 186mm; margin: 0 auto; position: relative; }
  .hdr { width: 100%; display: block; }
  h1 { text-align: center; font-size: 17px; margin: 6px 0 0; letter-spacing: .3px; }
  .sub { text-align: center; font-style: italic; font-size: 11px; margin: 2px 0 8px; }
  table { width: 100%; border-collapse: collapse; }
  .box td { border: 1px solid #222; vertical-align: top; padding: 5px 7px; line-height: 1.55; width: 50%; }
  .goods { margin-top: 12px; }
  .goods th { background: #dcdcdc; border: 1px solid #222; padding: 4px 5px; font-size: 11.5px; }
  .goods td { border: 1px solid #222; padding: 4px 6px; height: 22px; vertical-align: middle; }
  .goods tr.tot td { background: #f2f2f2; }
  .c { text-align: center; } .r { text-align: right; }
  .small { font-size: 10px; font-weight: normal; }
  .reason { margin-top: 14px; border: 1px solid #222; padding: 6px 8px; line-height: 1.5; }
  .reason .note { font-style: italic; font-size: 10.5px; margin-top: 4px; }
  .sign { margin-top: 14px; }
  .sign td { border: 1px solid #222; vertical-align: top; padding: 6px 8px; width: 50%; height: 108px; }
  /* The stamp (owner, 31 Dec 2026): never a clean copy — the server writes
     this challan's number and date across it. On screen it is blurred and
     cannot be right-clicked or dragged; it is sharp only on paper / PDF. */
  .stampbox { position: relative; display: block; width: max-content; margin: 2px auto; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .stampbox .shield { position: absolute; inset: 0; }
  .stamp { height: 56px; display: block; pointer-events: none; }
  .onscreen { display: none; }
  .vms { font-family: "Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive; font-size: 30px; line-height: 56px; height: 60px; letter-spacing: 2px; }
  @media screen { .stamp { filter: blur(3.5px); opacity: .55; } .onscreen { display: block; font-size: 9.5px; color: #555; font-weight: normal; } }
  .blank { color: #555; }
  .void { position: absolute; top: 330px; left: 0; right: 0; text-align: center; font-size: 92px; font-weight: 900;
    color: rgba(200,0,0,.18); transform: rotate(-24deg); letter-spacing: 8px; pointer-events: none; }
  .bar { position: sticky; top: 0; background: #1e2a6e; color: #fff; padding: 8px 12px; display: flex; gap: 10px; align-items: center; font-family: system-ui, sans-serif; font-size: 13px; }
  .bar button { background: #fff; color: #1e2a6e; border: 0; border-radius: 6px; padding: 6px 12px; font-weight: 600; cursor: pointer; }
  @media print { .bar { display: none; } }
</style></head><body>
<div class="bar"><button onclick="window.print()">Print / Save as PDF</button><span>${esc(ch.challan_no)} · ${esc(ch.consignee_name)}${cancelled ? ' · CANCELLED' : ''}</span></div>
<div class="page">
  ${cancelled ? '<div class="void">CANCELLED</div>' : ''}
  ${img.header ? `<img class="hdr" src="data:image/jpeg;base64,${img.header}" alt="Peena Heat Elements LLP">` : `<h2>${esc(CONSIGNOR.name)}</h2>`}
  <h1>ELECTRONIC DELIVERY CHALLAN</h1>
  <div class="sub">(Under Rule 55 of the CGST Rules, 2017 – Not a Tax Invoice)</div>
  <table class="box"><tr>
    <td><b>Challan No. :</b> ${esc(ch.challan_no)}<br><b>Date :</b> ${esc(fmtDate(ch.challan_date))}<br>
      <b>Consignor GSTIN :</b> ${esc(CONSIGNOR.gstin)}<br><b>Place of Supply :</b> ${esc(ch.place_of_supply || '')}
      ${ch.kind === 'plating' ? `<br><b>Returnable :</b> ${ch.returnable ? 'YES — to come back after plating' : 'No'}` : ''}
      ${ch.po_number ? `<br><b>Ref. PO No. :</b> ${esc(ch.po_number)}` : ''}</td>
    <td><b>Transporter :</b> ${ch.transporter ? esc(ch.transporter) : blankLine}<br><b>LR / GR No. :</b> ${ch.lr_no ? esc(ch.lr_no) : blankLine}<br>
      <b>Vehicle No. :</b> ${ch.vehicle_no ? esc(ch.vehicle_no) : blankLine}<br>${eway}</td>
  </tr><tr>
    <td><b>Consignor :</b><br><b>${esc(CONSIGNOR.name)}</b><br>${esc(CONSIGNOR.address)}</td>
    <td><b>Consignee :</b><br><b>${esc(ch.consignee_name)}</b><br>${esc(ch.consignee_address || '').replace(/\n/g, '<br>')}
      ${ch.consignee_gstin ? `<br><b>GSTIN :</b> ${esc(ch.consignee_gstin)}` : ''}
      ${ch.ship_to_address ? `<div style="margin-top:4px"><b>Ship to :</b><br>${esc(ch.ship_to_address).replace(/\n/g, '<br>')}</div>` : ''}</td>
  </tr></table>
  <table class="goods"><thead><tr>
    <th style="width:7%">S.N.</th><th>Description of Goods</th><th style="width:10%">HSN</th><th style="width:8%">Qty</th>
    <th style="width:9%">Unit</th><th style="width:11%">Weight (kg)</th><th style="width:12%">Value (₹)</th>
  </tr></thead><tbody>${rows}${totalRow}
    <tr><td colspan="2"><b>No. of Packages :</b></td><td colspan="5"><b>${esc(ch.packages || '')}</b></td></tr>
  </tbody></table>
  <div class="reason"><b style="font-size:12.5px">Reason for Movement : ${esc(reasonWord)}</b>
    ${ch.details ? `<div>${esc(ch.details).replace(/\n/g, '<br>')}</div>` : ''}
    <div class="note">This is not a tax invoice. No consideration is charged on this movement; the value shown is for transport and e-way bill purposes only.</div>
  </div>
  <table class="sign"><tr>
    <td>Received the above goods in good condition.<br><br><br><b>Receiver's Signature &amp; Stamp</b><br>Date : ____________</td>
    <td class="c"><b>For ${esc(CONSIGNOR.name)}</b>
      ${sign && !cancelled ? `<div class="vms">${esc(sign)}</div>` : img.stamp && !cancelled ? `<div class="stampbox"><img class="stamp" src="data:${esc(img.stamp.mime)};base64,${img.stamp.b64}" alt="" draggable="false"><div class="shield"></div></div>
      <div class="onscreen">The stamp prints sharp on paper / Save as PDF only.</div>` : '<div style="height:60px"></div>'}
      <b>Authorised Signatory</b></td>
  </tr></table>
</div>
<script>
  document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('.stampbox')) e.preventDefault(); });
  document.addEventListener('dragstart', function (e) { if (e.target.closest && e.target.closest('.stampbox')) e.preventDefault(); });
</script>
</body></html>`;
}

// ── "Tell Claude the details" ────────────────────────────────────────────────
// She types what is going where in her own words; Claude fills the form for her
// to check. Nothing is saved here.
const FILL_TOOL = {
  name: 'challan_form',
  description: 'The delivery challan form, filled from what the user wrote. Leave a field empty ("" or null) when the text does not say it — never invent.',
  input_schema: {
    type: 'object',
    properties: {
      consignee_name: { type: 'string', description: 'who receives the goods, as written (or as the matching party in the list)' },
      party_match: { type: 'string', description: 'the exact name of the matching customer or supplier from the lists given, or "" when none matches' },
      consignee_address: { type: 'string', description: 'the address if written, else ""' },
      consignee_gstin: { type: 'string', description: 'the GSTIN if written, else ""' },
      challan_date: { type: 'string', description: 'YYYY-MM-DD if a challan date is written, else ""' },
      transporter: { type: 'string' }, lr_no: { type: 'string' }, vehicle_no: { type: 'string' }, eway_bill_no: { type: 'string' },
      packages: { type: 'string', description: 'number and kind of packages, e.g. "1 Box (5 packets × 100 Nos)"' },
      reason: { type: 'string', enum: ['job_work', 'return_replacement', 'not_for_sale', 'others', ''],
        description: 'job_work: sent for/returned from job work (plating, machining); return_replacement: goods returned to a supplier, or a replacement/repair sent to a customer; not_for_sale: goods passed on with no sale (e.g. wrongly delivered goods forwarded to the right buyer, samples); others: anything else' },
      reason_other: { type: 'string' },
      details: { type: 'string', description: 'one or two formal sentences for the "Details" box of the challan, in the style: "The above goods were supplied by X to the consignee vide their Invoice No. N dated DD.MM.YYYY, but were wrongly delivered to us due to an exchange of consignments. We are forwarding these goods to the rightful buyer." Facts only from the text. Do not add the "not a tax invoice" sentence (it is printed anyway).' },
      lines: { type: 'array', items: { type: 'object', properties: {
        description: { type: 'string' }, sub: { type: 'string', description: 'a short second line, e.g. "As per Vita Electricals\' invoice to the consignee"' },
        hsn: { type: 'string', description: 'only if written' }, qty: { type: ['number', 'null'] }, unit: { type: 'string', enum: UNITS },
        weight_kg: { type: ['number', 'null'] }, value: { type: ['number', 'null'], description: 'rupees' }, incl_gst: { type: 'boolean' },
      }, required: ['description', 'sub', 'hsn', 'qty', 'unit', 'weight_kg', 'value', 'incl_gst'] } },
      unclear: { type: 'array', items: { type: 'string' }, description: 'anything in the text that was unclear or missing and the user should check' },
    },
    required: ['consignee_name', 'party_match', 'consignee_address', 'consignee_gstin', 'challan_date', 'transporter', 'lr_no', 'vehicle_no',
      'eway_bill_no', 'packages', 'reason', 'reason_other', 'details', 'lines', 'unclear'],
  },
};
let _client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}
async function fillFromText(words, { parties = [], today = todayIst() } = {}) {
  const client = getClient();
  if (!client) return { error: 'Filling from text is not set up on the server (no API key) — fill the form by hand.' };
  const list = parties.map(p => `${p.kind === 'supplier' ? 'Supplier' : 'Customer'}: ${p.name}${p.code ? ` (${p.code})` : ''}`).join('\n');
  const prompt = `Peena Heat Elements LLP (heater makers, Santej, Gujarat) is sending goods on a delivery challan (no tax invoice). `
    + `Fill the challan form from what the accounts person wrote below. Today is ${today}. `
    + `Use only what is written; leave the rest empty and list anything unclear. Quantities and values are numbers (500, 7000). `
    + `An e-way bill is needed only when the total value is above ₹50,000 — do not ask for one below that. `
    + `If the consignee matches one of the parties below, give its exact name in party_match — the app then fills its address and GSTIN, so do not list those as missing.\n\nParties in the app:\n${list || '(none)'}\n\n`
    + `What she wrote:\n"""${String(words).slice(0, 4000)}"""`;
  const resp = await client.messages.stream({
    model: MODEL, max_tokens: 8000, thinking: { type: 'adaptive' }, tools: [FILL_TOOL],
    messages: [{ role: 'user', content: prompt }],
  }).finalMessage();
  const call = (resp.content || []).find(c => c.type === 'tool_use' && c.name === FILL_TOOL.name);
  if (!call) return { error: 'Claude could not fill the form from that — add more detail, or fill it by hand.' };
  const out = call.input || {};
  out.lines = Array.isArray(out.lines) ? out.lines : [];
  out.unclear = Array.isArray(out.unclear) ? out.unclear : [];
  return { value: out };
}

module.exports = {
  PREFIX, START_SEQ, EWAY_LIMIT, CONSIGNOR, REASONS, UNITS, GSTIN_RE,
  placeOfSupply, todayIst, fyOf, challanNo, clean, missingForDispatch, renderChallanHtml, loadStamp, forgetStamp, fillFromText, fmtMoney,
};
