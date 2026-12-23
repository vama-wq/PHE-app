// ── Assembling a job card draft from an order item ─────────────────────────
//
// Everything the card prints comes from one of three places:
//   1. the order and its item — client, dates, drawing, wattage, material, …
//   2. four answers the planner gives when they press Make Job Card
//   3. arithmetic, from jobCardEngine
//
// This module does (1) and hands (3) to the engine. It creates nothing: the
// result is a draft for the owner to look at, and only their approval turns it
// into real job cards through the normal creation path.

const E = require('./jobCardEngine');
const TG = require('./terminalGroups');
const { toGujarati, toHindi, isTranslated } = require('./translit');
const round = (n, dp) => Math.round(Number(n) * 10 ** dp) / 10 ** dp;
const { splitQuantity, describeSplit, SPLIT_MARKER } = require('./jobCardSplit');

// The plating dropdown is a closed set of five, and the card prints all three
// languages. Taken from the real cards where they exist.
const PLATING_TRILINGUAL = {
  'Nickel Plating': 'Nickle Plating / નિકલ પ્લેટિંગ / निकल प्लेटिंग',
  'Electropolish': 'Electropolish / ઇલેક્ટ્રોપોલિશ / इलेक्ट्रोपॉलिश',
  'Teflon Coating': 'Teflon Coating / ટેફલોન કોટિંગ / टेफ्लॉन कोटिंग',
  'Buffing': 'Buffing / બફિંગ / बफिंग',
  'No Plating': 'No Plating / પ્લેટિંગ નથી / कोई प्लेटिंग नहीं',
};

// Punching fills itself in as BHA-{wattage}W-{voltage}V, which is exactly what
// 94% of the 209 existing cards carry. Like the cold zone and the terminal pin,
// it is derived unless the planner overrides it — and the overrides are real
// (an ITY- prefix, "No Punching", an -INC suffix, and a handful whose punch
// voltage differs from the item's), so an override is always noted on the draft
// rather than passing silently.
function derivePunching(wattage, voltage) {
  if (!(Number(wattage) > 0) || !(Number(voltage) > 0)) return '';
  return `BHA-${Number(wattage)}W-${Number(voltage)}V`;
}

// The four things only the planner knows. Kept here so the form, the route and
// the review screen all describe them the same way.
const QUESTIONS = [
  { key: 'asmbly', label: 'ASMBLY', type: 'select', options: ['1', '2', '3'], required: true },
  { key: 'fixture', label: 'Fixture type', type: 'text', required: true },
  { key: 'dispatch_date', label: 'Dispatch date', type: 'date', required: true },
  { key: 'drawing_total_length_in', label: 'Total length on the drawing (inches)', type: 'number', required: true,
    help: 'Straight off the drawing — the card adds the 0.7" allowance itself.' },
];

// Everything the planner MAY override on the review screen, as against the four
// questions they must answer up front. All derived until they say otherwise.
const OVERRIDES = [
  { key: 'punching', label: 'Punching', type: 'text', from: 'wattage and voltage' },
  { key: 'cold_zone_big_in', label: 'Cold zone big (in)', type: 'number', from: 'policy Step 6, by total length' },
  { key: 'cold_zone_small_in', label: 'Cold zone small (in)', type: 'number', from: 'policy Step 6, by total length' },
  { key: 'terminal_pin_big_in', label: 'Terminal pin big (in)', type: 'number', from: 'the big cold zone' },
  { key: 'terminal_pin_small_in', label: 'Terminal pin small (in)', type: 'number', from: 'the small cold zone' },
  { key: 'wire_draw_pct_override', label: 'Wire draw (fraction, e.g. 0.31)', type: 'number', from: 'policy Step 7, by gauge' },
  { key: 'spool_row', label: 'Spool', type: 'select', from: 'the shortest coil of the chosen gauge' },
  { key: 'elements_per_assembly', label: 'Elements in the assembly', type: 'number', from: 'the drawing name' },
  // Which group the card's terminal pins come from (owner, 26 Oct 2026).
  { key: 'terminal_group', label: 'Terminal pin type', type: 'select', options: TG.TERMINAL_GROUPS.map(g => g.key),
    from: `${TG.groupLabel(TG.DEFAULT_GROUP)} unless chosen` },
];

// The questions with their derived starting values filled in for one item, so
// the form opens populated rather than empty.
async function draftQuestions(db, orderItemId) {
  const item = await db.get('SELECT wattage, voltage FROM order_items WHERE id=$1', [orderItemId]);
  return {
    questions: QUESTIONS,
    overrides: OVERRIDES.map(o => o.key === 'punching' && item
      ? { ...o, derived: derivePunching(item.wattage, item.voltage) }
      : o),
  };
}

function missingAnswers(answers = {}) {
  return QUESTIONS.filter(q => q.required && (answers[q.key] == null || String(answers[q.key]).trim() === ''))
    .map(q => q.label);
}

async function buildDraft(db, orderItemId, answers = {}) {
  const item = await db.get('SELECT * FROM order_items WHERE id=$1', [orderItemId]);
  if (!item) return { ok: false, error: 'Order item not found.' };

  // order_date is a DATE column. Read as a JS Date it comes back at IST
  // midnight — 2026-09-07 arrives as 2026-09-06T18:30:00Z, and toISOString
  // then prints the wrong day on the card. Take the text.
  const order = await db.get('SELECT *, order_date::text AS order_date_text FROM orders WHERE id=$1', [item.order_id]);
  if (!order) return { ok: false, error: 'Order not found.' };

  // Pieces already on cards (owner, 5 Oct 2026). When an item's quantity is
  // raised after its cards were made, only the pieces NOT yet covered get new
  // cards — it used to split the whole quantity again, so 200 → 250 made five
  // more cards of 50 on top of the four already running. Same rule as uploads.
  const cov = await db.get(
    'SELECT COUNT(*)::int AS n, COALESCE(SUM(qty), 0)::int AS covered FROM job_cards WHERE order_item_id=$1', [item.id]);
  const itemQty = parseInt(item.quantity, 10) || 0;
  const topUp = cov.n > 0;
  const toMake = topUp ? itemQty - cov.covered : itemQty;
  if (topUp && toMake <= 0) {
    return { ok: false, error: `This item is already covered by ${cov.n} job card${cov.n > 1 ? 's' : ''} totalling ${cov.covered} of ${itemQty} pcs.` };
  }

  // Elements of different lengths in one heater (owner, 22 Dec 2026): the
  // drawing gives each length and how many of it; the first stands in for the
  // one total length the form otherwise asks for.
  let lengths = null;
  if (answers.element_lengths != null && String(answers.element_lengths).trim() !== '' && String(answers.element_lengths) !== '[]') {
    try { lengths = E.normaliseElementLengths(answers.element_lengths); } catch (e) { return { ok: false, error: e.message }; }
    if (lengths.length) answers = { ...answers, drawing_total_length_in: lengths[0].lengthIn };
    // One length after all is an ordinary card, its overrides taken from the row.
    if (lengths.length === 1) {
      const g = lengths[0];
      answers = { ...answers, cold_zone_big_in: g.coldZoneBigIn, cold_zone_small_in: g.coldZoneSmallIn,
        terminal_pin_big_in: g.terminalPinBigIn, terminal_pin_small_in: g.terminalPinSmallIn };
    }
    if (lengths.length < 2) lengths = null;
  }

  const missing = missingAnswers(answers);
  if (missing.length) return { ok: false, error: `Still needed: ${missing.join(', ')}.`, questions: QUESTIONS };

  // Every 3in1 (owner, 23 Dec 2026): two elements at the length off the
  // drawing and the third always 1" shorter, until the planner chooses
  // "Different lengths" and gives the lengths herself. The hand-set cold zone
  // and pins, if any, apply to both lengths.
  const gaveLengths = answers.element_lengths != null && String(answers.element_lengths).trim() !== '' && String(answers.element_lengths) !== '[]';
  let threeInOneDefault = false;
  if (!gaveLengths) {
    const named = E.perElementWattage(item.wattage, `${item.drawing_number || ''} ${item.product_code || ''}`, answers.elements_per_assembly);
    const L = Number(answers.drawing_total_length_in);
    if (named.elements === 3 && L > 0) {
      const shorter = Math.round((L - E.THREE_IN_ONE_SHORTER_IN) * 10000) / 10000;
      if (!(shorter > 0)) return { ok: false, error: `The third element of a 3in1 is ${E.THREE_IN_ONE_SHORTER_IN}" shorter than ${L}" — that leaves nothing. Use "Different lengths".` };
      const ov = { cold_zone_big_in: answers.cold_zone_big_in, cold_zone_small_in: answers.cold_zone_small_in,
        terminal_pin_big_in: answers.terminal_pin_big_in, terminal_pin_small_in: answers.terminal_pin_small_in };
      try { lengths = E.normaliseElementLengths([{ length_in: L, count: 2, ...ov }, { length_in: shorter, count: 1, ...ov }]); }
      catch (e) { return { ok: false, error: e.message }; }
      threeInOneDefault = true;
    }
  }

  // The terminal pin group the card's pins come from (owner, 26 Oct 2026):
  // Regular unless the planner chooses another. Frozen on the card when made.
  const groupGiven = answers.terminal_group != null && String(answers.terminal_group).trim() !== '';
  const terminalGroup = groupGiven ? TG.normaliseGroup(answers.terminal_group) : TG.DEFAULT_GROUP;
  if (!terminalGroup) return { ok: false, error: `Terminal pin type must be ${TG.GROUP_CHOICES}.` };

  // The card has to name the tube production takes off the rack, not just its
  // code: order_items.tube_material holds the inventory ITEM CODE, so the row
  // read "TUB-SS304-038-T06" where the real card reads "SS304 3/8\" Tube".
  // Both go on, the name to read and the code to pick by.
  const tube = item.tube_material
    ? await db.get('SELECT item_code, name, name_gu FROM inventory_items WHERE upper(item_code)=upper($1) LIMIT 1',
        [String(item.tube_material).trim()])
    : null;
  const tubeLabel = tube ? tube.name : (item.tube_material || '');
  const tubeLabelGu = tube ? [tube.name_gu, tube.item_code].filter(Boolean).join(' · ') : '';

  // The tube ITEM should agree with the diameter field. They are set at
  // different times by different people, and a mismatch is the one mistake
  // that produces a plausible wrong card: the wrong draw bands, the wrong wire
  // sheet, the wrong mandrel, all internally consistent and all wrong. Cheap
  // to check, because the tube's own name says which bore it is.
  const tubeSaysDia = tube
    ? (/\b1\/2\b|11\s*mm/i.test(tube.name || '') ? 11
      : /\b3\/8\b|\b8\s*mm/i.test(tube.name || '') ? 8 : null)
    : null;

  const customer = order.customer_id
    ? await db.get('SELECT customer_code, name FROM customers WHERE id=$1', [order.customer_id])
    : null;

  // A tube draw set for this one order (owner, 24 Oct 2026) — null for every
  // order not in the engine's per-order list, so they keep the policy band.
  const tubeDrawOverride = E.tubeDrawOverrideForOrder(order.order_code);

  const card = (lengths ? E.buildMultiLengthCard : E.buildJobCard)({
    ...(lengths ? { elementLengths: lengths } : {}),
    tubeMaterial: item.tube_material,
    tubeDiameterMm: item.tube_diameter,
    wattage: item.wattage,
    voltage: item.voltage,
    drawingNumber: item.drawing_number,
    productCode: item.product_code,
    drawingTotalLengthIn: answers.drawing_total_length_in,
    // Optional overrides the review screen can send back.
    coldZoneBigIn: answers.cold_zone_big_in,
    coldZoneSmallIn: answers.cold_zone_small_in,
    wireDrawPctOverride: answers.wire_draw_pct_override,
    tubeDrawPctOverride: tubeDrawOverride,
    elementsPerAssembly: answers.elements_per_assembly,
    terminalPinBigIn: answers.terminal_pin_big_in,
    terminalPinSmallIn: answers.terminal_pin_small_in,
  });
  if (!card.ok) return { ok: false, error: card.error };

  // Which spool prints. The engine offers every spool of the chosen gauge that
  // fits; the planner picks the one actually going on the machine, and the
  // shortest coil is only the default.
  let chosenSpool = card.wire;
  if (answers.spool_row != null && card.spoolOptions.length) {
    const picked = card.spoolOptions.find(s => String(s.row) === String(answers.spool_row));
    if (picked) chosenSpool = picked;
  }
  // Each length of a mixed-length heater takes the picked spool where it fits.
  const lengthGroups = card.lengthGroups ? card.lengthGroups.map(g => {
    const picked = answers.spool_row != null ? (g.spoolOptions || []).find(s => String(s.row) === String(answers.spool_row)) : null;
    return picked ? { ...g, wire: picked } : g;
  }) : null;

  // Head-level overrides are noted the same way the engine notes its own, so
  // the review screen shows everything a person changed in one list.
  const notes = [];
  if (tubeSaysDia && Number(item.tube_diameter) && tubeSaysDia !== Number(item.tube_diameter)) {
    notes.push(`The item is set to ${item.tube_diameter} mm but its tube is ${tube.item_code} — "${tube.name}", which is ${tubeSaysDia} mm. One of the two is wrong, and the whole card follows the diameter.`);
  }
  // The two pins the card will name, from its group — the same pick the card
  // makes once it exists (lib/terminals.js), so the planner sees it first.
  const stud = String(card.studLabel || '').match(/M\d+/i)?.[0]?.toUpperCase();
  const pinPick = stud ? await TG.groupPins(db, { stud, big: card.terminalPinBig?.studs, small: card.terminalPinSmall?.studs, group: terminalGroup }) : null;
  const pins = {
    group: terminalGroup, groupLabel: TG.groupLabel(terminalGroup),
    big: pinPick?.found.find(f => f.end === 'big')?.item.item_code || null,
    small: pinPick?.found.find(f => f.end === 'small')?.item.item_code || null,
    missing: pinPick?.missing || [],
  };
  // A mixed-length heater: each length's pins, as its card will take them.
  if (stud && lengthGroups) {
    pins.perLength = [];
    for (const g of lengthGroups) {
      const p = await TG.groupPins(db, { stud, big: g.terminalPinBig?.studs, small: g.terminalPinSmall?.studs, group: terminalGroup });
      pins.perLength.push({ label: g.label, count: g.count,
        big: p.found.find(f => f.end === 'big')?.item.item_code || null,
        small: p.found.find(f => f.end === 'small')?.item.item_code || null });
      for (const m of p.missing) if (!pins.missing.includes(m)) pins.missing.push(m);
    }
  }
  if (pins.missing.length) {
    notes.push(`No terminal pin in inventory for ${pins.missing.join(' and ')} — the card's slip will be held until design chooses the pin in Change pins.`);
  }
  const derivedPunching = derivePunching(item.wattage, item.voltage);
  const punching = (answers.punching != null && String(answers.punching).trim())
    ? String(answers.punching).trim() : derivedPunching;
  if (punching !== derivedPunching) {
    notes.push(`Punching set by hand to "${punching}"${derivedPunching ? ` — the wattage and voltage give "${derivedPunching}"` : ''}.`);
  }

  const parts = splitQuantity(toMake);
  const base = String(item.drawing_number || item.product_code || `ITEM-${item.id}`).toUpperCase();
  const names = parts.length > 1
    ? parts.map((_, i) => `${base}-${SPLIT_MARKER}${i + 1}`)
    : [base];

  // The QTY line is the card's OWN quantity — it used to print the item's, so
  // a sheet headed PT-X-S1 told the floor to build 100 on a card the system
  // runs at 50. The parenthetical says where this batch sits in the run, so
  // nobody reads 50 against a 100-piece order as a short delivery.
  // A 3in1 / 2in1 item is N heaters per piece, and the floor counts heaters.
  // So the number printed first is HEATERS — 12 pcs of a 3in1 reads
  // "36 Nos (12 nos 3in1)" — with the piece count and the in-1 in brackets.
  // Single-element items read as they always did.
  const el = Math.max(1, Number(card.elements) || 1);
  const heaters = (n) => el > 1 ? `${n * el} Nos (${n} nos ${el}in1` : `${n} Nos`;
  // A top-up batch says so, so the floor reads it against the cards already running.
  const ofItem = topUp ? `top-up · item ${item.quantity}, ${cov.covered} already on cards` : `item ${item.quantity}`;
  const qtyLine = (i) => parts.length > 1
    ? (el > 1 ? `${heaters(parts[i])} · ${i + 1} of ${parts.length} · ${ofItem})`
              : `${parts[i]} Nos (${i + 1} of ${parts.length} · ${ofItem})`)
    : topUp
      ? (el > 1 ? `${heaters(parts[0])} · ${ofItem})` : `${parts[0]} Nos (${ofItem})`)
      : (el > 1 ? `${heaters(item.quantity)})` : `${item.quantity} Nos`);

  // "Where each figure came from", printed on the page below the sheet (screen
  // only). Derived rather than written by hand, so it always describes what the
  // engine actually did on THIS card.
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const dia = card.tubeDiameterMm;
  const pinDiv = (E.PIN_DIVISOR[dia] || E.PIN_DIVISOR[8])[card.material] || 1.215;
  // The length-driven lines, for one element length. A mixed-length heater
  // (owner, 22 Dec 2026) prints one per length, each led by its letter.
  const G = lengthGroups || [{ ...card, drawingTotalLengthIn: Number(answers.drawing_total_length_in) }];
  const perLength = (fn) => G.map(g => (lengthGroups ? `${g.label} (${g.drawingTotalLengthIn}" × ${g.count}): ` : '') + fn(g)).join(' · ');
  const tubeName = ({ copper: 'copper', ss304: 'SS304', ss316: 'SS316', ss316_sml: 'SS316 seamless', ss310: 'SS310', incoloy: 'Incoloy', incoloy_t06: 'Incoloy 0.6 mm' })[card.tubeGrade] || (card.material === 'copper' ? 'copper' : 'SS / Incoloy');
  const wireLine = (c) => c.gauge == null
    ? 'no wire on the sheet reaches the required coil length — choose by hand'
    : c.doubleCoil
      ? `${c.gauge} SWG at ${pct(c.wireDrawPct)} wire draw, DOUBLE COIL — no single wire reaches the wire length, so the ohms after draw were doubled to ${c.doubleCoil.ohmsAfterDraw} Ω (${c.doubleCoil.ohmsPerWire} Ω wound) and checked against ${c.doubleCoil.widened ? `half the wire length widened to /2 (only ${c.doubleCoil.beforeWidening.spools} spool(s) of ${c.doubleCoil.beforeWidening.gauge} SWG fitted at /2.2)` : 'half the wire length'}, ${round(c.doubleCoil.windowLowIn, 3)}" to ${round(c.doubleCoil.windowHighIn, 3)}"; ${c.spoolOptions.length} spool(s) of it fit. The card prints the element's own ohms range and its normal wire length`
      : `${c.gauge} SWG at ${pct(c.wireDrawPct)} wire draw, ${c.gaugeResolution === 'unique' ? 'the only gauge that fits' : c.gaugeResolution === 'common' ? 'one wire for every length' : 'the best stocked of several'}; ${c.spoolOptions.length} spool(s) of it fit the spring window`;
  const provenance = [
    ['From the order', 'Order no, client code, order date, product code, drawing no, punching, quantity, tube material, plating, remark'],
    ['Asked when making the card', lengthGroups && !threeInOneDefault
      ? 'ASMBLY, fixture type, dispatch date, each element length off the drawing and how many of it'
      : 'ASMBLY, fixture type, dispatch date, total length off the drawing'],
    ...(lengthGroups ? [['Element lengths', `${lengthGroups.map(g => `${g.label} ${g.drawingTotalLengthIn}" × ${g.count}`).join(', ')} — ${card.elements} elements, ${round(card.wattage, 2)} W each`
      + (threeInOneDefault ? ` (3in1: two at the drawing length, the third ${E.THREE_IN_ONE_SHORTER_IN}" shorter — the standing rule; choose "Different lengths" to set them yourself)` : '')]] : []),
    ['Total length', perLength(g => `${g.drawingTotalLengthIn}" on the drawing + ${E.TOTAL_LENGTH_ALLOWANCE_IN}" allowance = ${g.totalLengthIn}"`)],
    ['Tube draw', perLength(g => `${pct(g.tubeDrawPct)} — ${dia} mm ${tubeName} at `
      // 8 mm Incoloy goes by the drawing length (owner, 26 Oct 2026), so say that one.
      + (E.tubeDrawByDrawing(card.material, dia, card.tubeGrade) ? `${g.drawingTotalLengthIn}" on the drawing` : `${g.totalLengthIn}"`))],
    ['Wire gauge', lengthGroups && card.commonWire !== 'separate'
      ? wireLine(lengthGroups[0]) + (card.commonWire === 'spool' ? ' — the same spool fits every length' : ' — the same gauge, a spool of it per length')
      : perLength(wireLine)],
    ['Cold zone', perLength(g => {
      const std = E.standardColdZone(g.totalLengthIn, dia);
      return g.coldZoneBigIn === std.coldZoneIn
        ? `${g.coldZoneBigIn}" — the ${dia} mm standard for a ${g.totalLengthIn}" element`
        : `${g.coldZoneBigIn}" set by hand; the ${dia} mm standard here is ${std.coldZoneIn}"`;
    })],
    ['Terminal pin', perLength(g => g.terminalPinBig.overridden
      ? `${g.terminalPinBig.studs}" set by hand — a ${g.coldZoneBigIn}" cold zone gives ${g.terminalPinBig.derivedStuds}"`
      : `ceil(${g.coldZoneBigIn} ÷ ${pinDiv} + 1) = ${g.terminalPinBig.studs}" on a ${card.studLabel} stud`)],
    ['Ohms after draw', `${card.voltage}² ÷ ${round(card.wattage, 2)} = ${card.ohmsAfterDraw} Ω, ±5%`],
    ['Quantity', (topUp ? `Top-up: item ${item.quantity} pcs, ${cov.covered} already on ${cov.n} card${cov.n > 1 ? 's' : ''} — ` : '')
      + (parts.length > 1
        ? `${toMake} pcs over ${parts.length} cards (${describeSplit(parts)}) — no card runs more than 50`
        : `${toMake} pcs on one card`)],
  ];

  return {
    ok: true,
    orderItemId: item.id,
    tubeDrawPctOverride: tubeDrawOverride,
    terminalGroup,
    pins,
    notes,
    provenance,
    card: { ...card, wire: chosenSpool, ...(lengthGroups ? { lengthGroups } : {}) },
    // The lengths as given, frozen with the card (null on a one-length card).
    elementLengths: lengthGroups ? lengths.map(g => ({ length_in: g.lengthIn, count: g.count,
      cold_zone_big_in: g.coldZoneBigIn, cold_zone_small_in: g.coldZoneSmallIn,
      terminal_pin_big_in: g.terminalPinBigIn, terminal_pin_small_in: g.terminalPinSmallIn })) : null,
    drawingTotalLengthIn: answers.drawing_total_length_in,
    split: {
      cards: parts.length,
      quantities: parts,
      describe: describeSplit(parts),
      // Provisional: the real numbers are allocated at creation, gap-safely,
      // so a name shown here can differ if another card lands in between.
      names,
    },
    // One head per sheet. Every card of a batch shares the same arithmetic —
    // same length, same gauge, same ohms — and differs only in its number and
    // its quantity, so the engine runs once and the heads vary.
    sheets: names.map((no, i) => ({ ...headFor(no, qtyLine(i)), sheetIndex: i + 1, sheetCount: names.length })),
    head: headFor(names[0], qtyLine(0)),
  };

  function headFor(cardNo, qty) {
    return {
      company: 'Peena Heat Elements',
      title: `${item.drawing_number || item.product_code || `Item ${item.id}`} Job Card`,
      cardNo,
      asmbly: String(answers.asmbly),
      clientCode: customer?.customer_code || '',
      clientName: customer?.name || '',
      orderCode: order.order_code,
      orderDate: fmtDate(order.order_date_text),
      productCode: item.product_code || '',
      drawingNumber: item.drawing_number || '',
      punching,
      qty,
      dispatchDate: fmtDate(answers.dispatch_date),
      // The fixture is free text the planner types, and the floor reads the
      // card in three languages — so it is translated word by word from the
      // shop dictionary. Anything the dictionary does not know stays English,
      // which beats a garbled letter-mapping on a working document.
      fixture: String(answers.fixture || ''),
      fixtureAlt: [toGujarati(answers.fixture), toHindi(answers.fixture)]
        .filter(v => isTranslated(answers.fixture, v)).join('  ·  '),
      tubeMaterialLabel: tubeLabel,
      tubeMaterialLabelGu: tubeLabelGu,
      // Same treatment as the fixture: the remark is an instruction the floor
      // acts on, so it carries its Gujarati and Hindi. Customer-specific text
      // the dictionary does not know stays English rather than being mangled.
      // Gujarati and Hindi share ONE line, separated by a dot. Stacked they
      // cost the sheet a line per instruction and pushed it onto a second page.
      remark: (() => {
        const en = String(item.remark || '').trim();
        const both = en ? [toGujarati(en), toHindi(en)].filter(v => isTranslated(en, v)) : [];
        // The heater's fittings (owner, 12 Oct 2026) are an instruction too.
        const fit = require('./heaterFittings').labels(item.fittings);
        return [...(en ? [en] : []), ...(both.length ? [both.join('  ·  ')] : []), ...(fit.length ? [`Fittings: ${fit.join(', ')}`] : [])];
      })(),
      plating: PLATING_TRILINGUAL[String(item.plating_instructions || '').trim()]
        || item.plating_instructions || '',
    };
  }
}

// The card prints dd.mm.yy, as every existing one does. Callers must pass the
// ::text form of a DATE column, never the Date object — see the query above.
function fmtDate(v) {
  if (!v) return '';
  const s = typeof v === 'string' ? v : v.toISOString();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1].slice(2)}`;
  const d = String(v).match(/^(\d{2})[./-](\d{2})[./-](\d{2,4})$/);
  return d ? `${d[1]}.${d[2]}.${d[3].slice(-2)}` : String(v);
}

module.exports = { buildDraft, draftQuestions, derivePunching, missingAnswers, QUESTIONS, OVERRIDES, PLATING_TRILINGUAL };
