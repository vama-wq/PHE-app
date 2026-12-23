// Renders a job card from the engine's output, in the trilingual layout the
// shop floor already reads. Screen and print from one file: the sheets print
// A4 one per page, everything around them is screen-only.
//
// This IS the job card the order carries — the app saves this page to storage
// and attaches it where an uploaded PDF used to go, so production opens and
// prints it from the order exactly as before.
//
// It takes buildJobCard()'s output plus the header fields the order already
// holds, and makes no calculations of its own — if a number is wrong here, it
// is wrong in the engine. scripts/renderJobCard.cjs is a thin CLI over it.
const E = require('./jobCardEngine');

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (v, dp = 2) => v == null ? '—' : Number(v).toFixed(dp);

// Row labels exactly as the workbook carries them: Gujarati, English, Hindi.
// Each header field names the column it comes from, so step three wires the
// route to the right place instead of guessing.
const L = {
  client: ['ક્લાયન્ટ કોડ', 'Client Code', 'ग्राहक का नाम'],            // clients.code
  orderNo: ['ઓર્ડર નંબર', 'Order No', 'आदेश संख्या'],                  // orders.order_code
  orderDate: ['ઓર્ડર તારીખ', 'Order Date', 'आदेश दिनांक'],
  product: ['માલ કોડ', 'Product Code', 'उत्पाद कोड'],
  drawing: ['ડ્રોઈંગ નંબર', 'Drawing No', 'हीटरों का नाम'],            // order_items.drawing_number
  punching: ['પંચિંગ', 'Punching', 'पंचिंग'],
  qty: ['સંખ્યા', 'QTY', 'मात्रा'],
  cardNo: ['જોબ કાર્ડ નંબર', 'Job Card No', 'कार्य पत्रक संख्या'],      // job_cards.job_card_no
  dispatch: ['માલ મોકલવાની તારીખ', 'Dispatch Date', 'भेजने की तिथि'],
  fixture: ['ફિક્સ્ચર પ્રકાર', 'Fixture Type', 'फिक्स्चर प्रकार'],
};

// The colour grading off the workbook, cell for cell. The floor reads these
// boxes before it reads the labels, so they are content, not decoration:
//   key  #F6C6AC  the figure that matters on that row
//   dia  #31859B  the tube diameter — which workbook this card came from
//   mid  #FFF2CC  E19, the middle of the three lengths
//   pin  #F9CB9C  the terminal stud length, which is what the floor picks
//
// The workbook also fills two EMPTY cells — D17 beside the wattage and D21
// beside the gauge. They carry no value, so on paper they came out as little
// coloured dashes that read like marks on the sheet. Not reproduced.
const box = (v, kind) => `<span class="box box--${kind}">${v}</span>`;

// The stud in Gujarati. 8 mm takes M4, 11 mm M5, and the card names both.
const GU_DIGIT = { 0: '૦', 1: '૧', 2: '૨', 3: '૩', 4: '૪', 5: '૫', 6: '૬', 7: '૭', 8: '૮', 9: '૯' };
const studGu = (label) => String(label || 'M4-SS')
  .replace(/^M(\d)-SS$/, (_, d) => `એમ ${GU_DIGIT[d] || d}-એસએસ`);

// A terminal pin row: the stud, its length boxed, and — on a card that names
// one (owner, 26 Oct 2026) — the pin type in bold beside it, its Gujarati and
// Hindi on the note line under it. A card made before pin types has no
// c.pinType and prints exactly as it always did.
const pinValue = (c, studs) =>
  `${esc(studGu(c.studLabel))} &nbsp;·&nbsp; ${esc(c.studLabel || 'M4-SS')} &nbsp;·&nbsp; ${box(`${studs}"`, 'pin')}`
  + (c.pinType ? ` &nbsp;<span class="pintype">·&nbsp; <b>${esc(c.pinType.label)}</b></span>` : '');
const pinNote = (c, also) => [c.pinType ? `${c.pinType.gu} · ${c.pinType.hi}` : '', also].filter(Boolean).join(' — ');

// Numbered 1..N in the order they appear. The workbook's own numbering runs
// 1,2,3,3,4,…,10,12,15,16 — two rows share a 3, and 11, 13 and 14 are missing
// (13 and 14 were the bending rollers, now read off the drawing). Carrying
// that over only made the sheet look like it had rows torn out of it.
function specRows(c, head) {
  // Elements of different lengths in one heater (owner, 22 Dec 2026): every
  // row that follows from the length prints one line per length, led by its
  // letter and how many of it are in the heater — and one line, as on any
  // card, where every length comes out the same. The Actual column gets a pen
  // line per length on those rows.
  const G = Array.isArray(c.lengthGroups) && c.lengthGroups.length > 1 ? c.lengthGroups : null;
  const per = (fn, noteFn) => {
    const note = (x) => (noteFn ? noteFn(x) : '');
    if (!G) return { val: fn(c), note: note(c), tags: null };
    const vals = G.map(g => fn({ ...c, ...g }));
    const notes = G.map(g => note({ ...c, ...g }));
    const sameNote = notes.every(x => x === notes[0]);
    if (vals.every(v => v === vals[0])) return { val: vals[0], note: sameNote ? notes[0] : G.map((g, i) => notes[i] && `${g.label} ${notes[i]}`).filter(Boolean).join(' · '), tags: null };
    return {
      val: G.map((g, i) => `<span class="len"><span class="tag">${esc(g.label)}<small>×${g.count}</small></span>${vals[i]}</span>`).join(''),
      note: sameNote ? notes[0] : G.map((g, i) => notes[i] && `${g.label} ${notes[i]}`).filter(Boolean).join(' · '),
      tags: G.map(g => g.label),
    };
  };
  const row = (labels, r) => [labels, r.val, r.note, false, r.tags];

  const wireOf = (x) => x.gauge == null ? '<span class="blank">to be chosen by hand</span>'
    : `${box(x.gauge, 'key')} SWG &nbsp; ${box(`${n((x.wire || {}).ohms_per_m, 3)} Ω/mtr &nbsp; ${(x.wire || {}).mandrel_mm} Mandrel`, 'key')}`
      + (x.doubleCoil ? ` &nbsp; ${box('DOUBLE COIL', 'key')}` : '');
  const wireNote = (x) => (x.spoolOptions || []).length > 1 ? `${x.spoolOptions.length} spools of this gauge fit` : '';

  return [
    [['વિજળીનો ભાર / વોલ્ટેજ', 'Wattage / Voltage', 'वाट क्षमता / वोल्टेज'],
      `${box(n(c.wattage, 0), 'key')} W &nbsp; ${box(n(c.voltage, 0), 'key')} V`,
      c.elements > 1 ? `${n(c.statedWattage, 0)} W across ${c.elements} elements` : ''],
    [['ટ્યુબ સામગ્રી', 'Tube Material', 'ट्यूब सामग्री'],
      `${box(esc(c.tubeMaterialLabel), 'key')} &nbsp; ${box(c.tubeDiameterMm, 'dia')} mm`,
      c.tubeMaterialLabelGu],
    // Which lengths, and how many of each, go into one heater — the key to
    // the A / B lines below. Nothing is measured against it. Printed WITH the
    // 0.7" allowance, the length every other card goes by (owner, 23 Dec
    // 2026: "just add the allowance as we use to for other job card"); the
    // drawing's own length is in the note.
    ...(G ? [[['એલિમેન્ટની લંબાઈ × સંખ્યા', 'Element Lengths × Qty', 'एलिमेंट की लंबाई × संख्या'],
      G.map(g => `<span class="tag">${esc(g.label)}</span> ${box(`${n(g.totalLengthIn != null ? g.totalLengthIn : Number(g.drawingTotalLengthIn) + E.TOTAL_LENGTH_ALLOWANCE_IN)}"`, 'key')} × ${box(g.count, 'key')}`).join(' &nbsp;&nbsp; '),
      `with the ${E.TOTAL_LENGTH_ALLOWANCE_IN}" allowance (drawing ${G.map(g => `${g.label} ${n(g.drawingTotalLengthIn)}"`).join(', ')}) · ${c.elements} elements in one heater`, false, null, true]] : []),
    // Four cells, in the card's own order and with no units printed — exactly
    // as C19 / E19 / F19 / G19 sit on the sheet the floor already reads. The
    // third figure is the total in INCHES sitting between two millimetre
    // lengths; it looks odd written out, but moving or labelling it is what
    // would actually confuse someone who reads this row by position.
    row(['ડ્રોઇંગ પછી ટ્યુબની લંબાઈ', 'Tube Length After Draw', 'मोड़ने की लंबाई'],
      per(x => `<span class="cells"><span>${n(x.row19LengthsMm[2])}</span>${box(n(x.row19LengthsMm[1]), 'mid')}${box(n(x.totalLengthIn), 'key')}<span>${n(x.row19LengthsMm[0])}</span></span>`)),
    row(['ટ્યુબ કાપવાની લંબાઈ', 'Tube Cutting Length', 'ट्यूब काटने की लंबाई'],
      per(x => `${n(x.cuttingLengthIn, 3)}" &nbsp;–&nbsp; ${n(x.cuttingLengthMm)} mm`, x => `${(x.tubeDrawPct * 100).toFixed(1)}% draw`)),
    (() => {
      const r = per(wireOf, wireNote);
      // One wire for every length says so: the coil is not re-threaded.
      if (G && !r.tags && c.commonWire === 'spool') r.note = [r.note, 'same wire for every length'].filter(Boolean).join(' · ');
      return row(['વાયર ગેજ Ω/મીટર', 'Wire Gauge Ω/mtr', 'तार गेज Ω/मीटर'], r);
    })(),
    row(['સ્પ્રિંગની સીમા', 'Wire Length', 'स्प्रिंग की सीमा'],
      per(x => `${n(x.springWindowLowIn, 3)}" &nbsp;<span class="to">TO</span>&nbsp; ${n(x.springWindowHighIn, 3)}"`,
        // A double coil's per-wire length is background working, not the element's.
        x => x.springLengthIn && !x.doubleCoil ? `wound ${n(x.springLengthIn, 3)}"` : '')),
    (() => {
      const r = per(x => x.ohmsRangeMid == null ? '<span class="blank">—</span>'
        : `${n(x.ohmsRangeMin, 3)} &nbsp;–&nbsp; <b>${n(x.ohmsRangeMid, 3)}</b> &nbsp;–&nbsp; ${n(x.ohmsRangeMax, 3)} &nbsp; ${box(`${(x.wireDrawPct * 100).toFixed(1).replace(/\.0$/, '')}%`, 'key')}`);
      r.note = 'the boxed figure is the wire draw';
      return row(['ઓહ્મ પ્રતિકાર', 'Ohms Range', 'ओम प्रतिरोध'], r);
    })(),
    // The highlight sits on the STUD LENGTH, not the cold zone: the stud is
    // what the floor picks off the rack, and it is the figure they look for.
    row(['ઠંડા ઝોનની મોટી લંબાઈ', 'Cold Zone Big', 'बड़ा कोल्ड ज़ोन'], per(x => `${n(x.coldZoneBigIn, 0)}"`)),
    row(['ઠંડા ઝોનની નાની લંબાઈ', 'Cold Zone Small', 'छोटा कोल्ड ज़ोन'], per(x => `${n(x.coldZoneSmallIn, 0)}"`)),
    row(['ટર્મિનલ પિન મોટો સ્ટડ', 'Terminal Pin — Big Stud', 'टर्मिनल पिन बड़ा स्टड'],
      per(x => pinValue(c, x.terminalPinBig.studs),
        x => pinNote(c, x.terminalPinBig.overridden ? `set by hand — a ${n(x.coldZoneBigIn, 0)}" cold zone gives ${x.terminalPinBig.derivedStuds}"` : ''))),
    row(['ટર્મિનલ પિન નાનો સ્ટડ', 'Terminal Pin — Small Stud', 'टर्मिनल पिन छोटा स्टड'],
      per(x => pinValue(c, x.terminalPinSmall.studs),
        x => pinNote(c, x.terminalPinSmall.overridden ? `set by hand — a ${n(x.coldZoneSmallIn, 0)}" cold zone gives ${x.terminalPinSmall.derivedStuds}"` : ''))),
    [['ડ્રોઇંગ પછી પ્રતિકાર', 'Ω Ohms After Draw', 'ड्रॉ के बाद प्रतिरोध'],
      `${n(c.ohmsAfterDrawMin, 3)} &nbsp;–&nbsp; <b>${n(c.ohmsAfterDraw, 3)}</b> &nbsp;–&nbsp; ${n(c.ohmsAfterDrawMax, 3)}`,
      '±5%'],

    // Remark and plating are instructions the floor acts on, so they belong in
    // the table with everything else rather than in a block underneath, where
    // they sat below the fold and got missed. Nothing is measured against them,
    // so they run across the Actual column — as the workbook merges them too.
    [['ટિપ્પણી', 'Remark', 'टिप्पणी'],
      (head?.remark || []).map(l => `<span class="line">${esc(l)}</span>`).join('') || '—', '', true],
    [['પડ ચડાવવું', 'Plating', 'प्लेटिंग के लिए निर्देश'],
      box(esc(head?.plating || '—'), 'key'), '', true],
  ];
}

// `heads` is one head per sheet: a batch shares all its arithmetic and differs
// only in card number and quantity, so the engine runs once and the sheets
// print together — one page each, in one print job.
function renderParts(card, heads, provenance) {
  const headList = Array.isArray(heads) ? heads : [heads];
  const head = headList[0];
  // The tube label is built by the draft and lives on the head — taking it off
  // the card left row 2 blank on everything the app generated, while the CLI
  // (which set it on the card by hand) looked fine.
  const c = {
    ...card,
    tubeMaterialLabel: card.tubeMaterialLabel || head?.tubeMaterialLabel || card.tubeMaterial || '',
    tubeMaterialLabelGu: card.tubeMaterialLabelGu || head?.tubeMaterialLabelGu || '',
  };
  // [labels, value, note, wide, tags, keyRow]: `tags` gives the Actual column a
  // pen line per element length; `keyRow` spans it in the value's own type.
  const rows = specRows(c, head).map(([[gu, en, hi], val, note, wide, tags, keyRow], i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td class="label"><span class="gu">${esc(gu)}</span><span class="en">${esc(en)}</span><span class="hi">${esc(hi)}</span></td>
        <td class="value${wide ? ' value--wide' : ''}"${wide || keyRow ? ' colspan="2"' : ''}>${val}${note ? `<span class="note">${esc(note)}</span>` : ''}</td>
        ${wide || keyRow ? '' : `<td class="actual">${tags ? tags.map(t => `<span class="rule rule--len"><i>${esc(t)}</i></span>`).join('') : '<span class="rule"></span>'}</td>`}
      </tr>`).join('');

  const metaFor = (head) => [
    [L.client, head.clientCode], [L.orderNo, head.orderCode],
    [L.orderDate, head.orderDate], [L.dispatch, head.dispatchDate],
    [L.product, head.productCode], [L.drawing, head.drawingNumber],
    [L.punching, head.punching], [L.qty, head.qty],
    [L.cardNo, head.cardNo],
    // The fixture carries its own Gujarati and Hindi under the English, the
    // way the remark and the plating do — it is an instruction, not a code.
    [L.fixture, head.fixture, head.fixtureAlt ? [head.fixtureAlt] : []],
  ].map(([[gu, en, hi], v, alts]) => `
        <div class="meta-cell">
          <div class="meta-label"><span class="gu">${esc(gu)}</span><span class="en">${esc(en)}</span><span class="hi">${esc(hi)}</span></div>
          <div class="meta-value">${esc(v)}</div>
          ${(alts || []).length ? `<div class="meta-alt">${alts.map(a => `<span>${esc(a)}</span>`).join('')}</div>` : ''}
        </div>`).join('');

  const sheet = (h, i) => `
  <section class="sheet">
    <div class="sheet-head">
      <div>
        <div class="sheet-title">Heating Element Job Card</div>
        <div class="sheet-sub">${esc(h.company)} &nbsp;·&nbsp; ${c.tubeDiameterMm} mm tube${headList.length > 1 ? ` &nbsp;·&nbsp; sheet ${i + 1} of ${headList.length}` : ''}</div>
      </div>
      <div class="asmbly"><span>ASMBLY</span><b>${esc(h.asmbly)}</b></div>
    </div>

    <div class="meta">${metaFor(h)}</div>

    <table>
      <thead>
        <tr><th class="c">#</th><th>Specification</th><th>Engine value</th><th class="c">Actual<br><span class="gu">વાસ્તવિક</span></th></tr>
      </thead>
      <tbody>${rows}
      </tbody>
    </table>

    <div class="sign"><div>Production</div><div>QC</div><div>Approved</div></div>
  </section>`;

  const title = esc(head.title || `${head.cardNo} Job Card`);
  const fontLink = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+Gujarati:wght@400;600&family=Noto+Sans+Devanagari:wght@400;600&display=swap">`;
  const styles = `
<style>
  /* Steel and ink: a works order, not a brochure. Neutrals carry a slight
     green-grey bias (passivated stainless), and they stay quiet on purpose —
     the only colour on the sheet is the workbook's own cell grading, which the
     floor already reads. See the .box rules below. */
  :root {
    --paper: #FBFBF9;
    --ground: #EDEEEA;
    --ink: #1B211F;
    --ink-2: #4A534F;
    --ink-3: #79827D;
    --rule: #C7CCC6;
    --rule-hard: #8C948E;
    --attention: #8A4B10;
    --attention-bg: #F8EFE4;
    --sans: 'IBM Plex Sans', system-ui, sans-serif;
    --mono: 'IBM Plex Mono', ui-monospace, monospace;
    --gu: 'Noto Sans Gujarati', 'IBM Plex Sans', sans-serif;
    --hi: 'Noto Sans Devanagari', 'IBM Plex Sans', sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --paper: #1A1E1C; --ground: #121514; --ink: #E8EBE8; --ink-2: #A8B0AB;
      --ink-3: #79827D; --rule: #333B37; --rule-hard: #59615B;
      --attention: #D9A26A; --attention-bg: #2B221A;
    }
  }
  :root[data-theme="dark"] {
    --paper: #1A1E1C; --ground: #121514; --ink: #E8EBE8; --ink-2: #A8B0AB;
    --ink-3: #79827D; --rule: #333B37; --rule-hard: #59615B;
    --attention: #D9A26A; --attention-bg: #2B221A;
  }

  body { background: var(--ground); color: var(--ink); font-family: var(--sans); }
  * { box-sizing: border-box; }
  .wrap { display: flex; flex-direction: column; gap: 22px; align-items: center; padding: 24px 16px 56px; }

  /* Every rule below is scoped to .sheet. Unscoped, the card's own .sign and
     td.num landed on the material slip printed after it — the slip's Sign cell
     became a 14px grid box and its Qty column was squeezed to 30px. Styles that
     travel with two documents in one print job have to be fenced in.
     ── The sheet ───────────────────────────────────────────────────────── */
  .sheet {
    width: 100%; max-width: 820px; background: var(--paper);
    border: 1.5px solid var(--rule-hard); padding: 10px 16px 6px;
    box-shadow: 0 1px 2px rgba(0,0,0,.05), 0 8px 28px rgba(0,0,0,.06);
  }
  .sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px;
    border-bottom: 2px solid var(--ink); padding-bottom: 7px; }
  .sheet-title { font-size: 16px; font-weight: 700; letter-spacing: .10em; text-transform: uppercase; text-wrap: balance; }
  .sheet-sub { font-size: 11px; color: var(--ink-3); letter-spacing: .04em; margin-top: 4px; }
  .asmbly { border: 1.5px solid var(--ink); padding: 4px 12px; text-align: center; flex: none; }
  .asmbly span { display: block; font-size: 9px; letter-spacing: .13em; color: var(--ink-2); }
  .asmbly b { font-family: var(--mono); font-size: 17px; font-weight: 600; }

  .meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 0;
    border-bottom: 2px solid var(--ink); }
  .meta-cell { padding: 2px 12px 2px 0; border-bottom: 1px solid var(--rule); }
  .meta-cell:nth-child(odd) { border-right: 1px solid var(--rule); padding-right: 16px; }
  .meta-cell:nth-child(even) { padding-left: 16px; }
  .meta-cell:nth-last-child(-n+2) { border-bottom: none; }
  .meta-label { display: flex; flex-wrap: wrap; gap: 0 6px; font-size: 9.5px; color: var(--ink-3); line-height: 1.25; }
  .meta-value { font-family: var(--mono); font-size: 12.5px; font-weight: 500; margin-top: 1px; word-break: break-word; }
  /* The Gujarati and Hindi of a free-text instruction, under its English. */
  .meta-alt { font-size: 9.5px; color: var(--ink-2); line-height: 1.3; }
  .meta-alt span { display: block; }

  .gu { font-family: var(--gu); }
  .hi { font-family: var(--hi); }
  .en { font-weight: 600; color: var(--ink-2); }

  .sheet table { width: 100%; border-collapse: collapse; }
  .sheet thead th { font-size: 9px; letter-spacing: .13em; text-transform: uppercase; color: var(--ink-3);
    text-align: left; padding: 6px 7px; border-bottom: 1px solid var(--rule-hard); font-weight: 600; }
  .sheet thead th.c { text-align: center; }
  .sheet tbody td { padding: 4px 7px; border-bottom: 1px solid var(--rule); vertical-align: middle; }
  .sheet td.num { width: 30px; font-family: var(--mono); font-size: 12px; color: var(--ink-3); text-align: center; }
  /* The three languages run ON ONE LINE. Stacked they made every row 76px and
     the sheet ran to a second page; the real card keeps them inline and fits
     one. They wrap only when a label is genuinely long. */
  .sheet td.label { width: 36%; }
  .sheet td.label span { display: inline; line-height: 1.35; }
  .sheet td.label span + span::before { content: ' | '; color: var(--rule-hard); }
  .sheet td.label .gu, .sheet td.label .hi { font-size: 10.5px; color: var(--ink-2); }
  .sheet td.label .en { font-size: 11.5px; color: var(--ink); }
  .sheet td.value { font-family: var(--mono); font-size: 12.5px; font-variant-numeric: tabular-nums; color: var(--ink); }

  /* ── The workbook's colour grading ───────────────────────────────────────
     These four fills are lifted straight off the sheet, and they stay literal
     in both themes: the floor identifies a figure by its colour before it
     reads the label, so the fill is the content. Text on a fill is pinned to
     the sheet's ink rather than a theme token, since the fill does not change
     with the theme. */
  .sheet .box { display: inline-block; padding: 1px 7px; color: #1B211F;
    border: 1px solid rgba(0,0,0,.22); font-weight: 500; }
  .sheet .box--key  { background: #F6C6AC; }
  .sheet .box--dia  { background: #31859B; color: #FFFFFF; border-color: rgba(0,0,0,.3); }
  .sheet .box--mid  { background: #FFF2CC; }
  .sheet .box--pin  { background: #F9CB9C; }
  .sheet td.value b { font-weight: 600; }
  /* The pin type never splits — it moves to the next line as one. */
  .sheet td.value .pintype { white-space: nowrap; }
  .sheet td.value .to { font-family: var(--sans); font-size: 10px; letter-spacing: .1em; color: var(--ink-3); }
  /* Row 19 reads as four separate cells, the way it does on the sheet. */
  .sheet td.value .cells { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px 7px; }
  .sheet td.value .cells > span { min-width: 52px; }
  .sheet td.value .cells > .box { min-width: 0; text-align: center; }
  .sheet td.value .note { display: block; font-family: var(--sans); font-size: 10px; color: var(--ink-3); margin-top: 3px; letter-spacing: .01em; }
  .sheet td.value .blank { color: var(--attention); font-family: var(--sans); font-size: 12px; }
  /* The floor writes its measured figure here in pen, so the column is sized
     for a hand rather than for the value it replaces: a wide box, a row tall
     enough to write in without crowding the line above, and a rule to write on. */
  .sheet td.actual { width: 124px; border-left: 1px solid var(--rule-hard); padding: 4px 9px 3px; }
  .sheet td.actual .rule { display: block; min-height: 20px; border-bottom: 1px solid var(--rule); }
  /* Elements of different lengths in one heater: one line per length, led by
     its letter and count, and a pen line per length under Actual. */
  .sheet td.value .len { display: flex; align-items: center; gap: 6px; min-height: 20px; }
  .sheet td.value .len + .len { margin-top: 2px; }
  .sheet td.value .tag { display: inline-flex; align-items: baseline; gap: 1px; min-width: 30px;
    font-family: var(--sans); font-weight: 700; font-size: 12px; color: var(--ink); }
  .sheet td.value .tag small { font-weight: 500; font-size: 10px; color: var(--ink-2); }
  .sheet td.actual .rule--len { position: relative; min-height: 20px; }
  .sheet td.actual .rule--len + .rule--len { margin-top: 2px; }
  .sheet td.actual .rule--len i { position: absolute; left: 0; bottom: 2px; font-style: normal;
    font-family: var(--sans); font-size: 9px; font-weight: 700; color: var(--ink-3); }

  /* Remark and plating run across the Actual column — nothing is measured
     against an instruction, and the workbook merges those cells too. */
  .sheet td.value--wide { font-family: var(--sans); font-size: 11.5px; line-height: 1.35; }
  .sheet td.value--wide .line { display: block; }

  /* Three boxes with room to actually sign in, not a caption under a rule. */
  .sheet .sign { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 10px; }
  .sheet .sign div { border: 1px solid var(--rule-hard); height: 40px; padding: 3px 7px; font-size: 9px;
    letter-spacing: .08em; text-transform: uppercase; color: var(--ink-3); }

  /* ── Screen-only commentary ──────────────────────────────────────────── */
  .aside { width: 100%; max-width: 820px; display: flex; flex-direction: column; gap: 14px; }
  .panel { background: var(--paper); border: 1px solid var(--rule); padding: 16px 18px; }
  .panel h2 { margin: 0 0 3px; font-size: 12px; letter-spacing: .11em; text-transform: uppercase; }
  .panel p.lede { margin: 0 0 12px; font-size: 12.5px; color: var(--ink-3); line-height: 1.55; }
  .prov { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px 20px; }
  .prov div { font-size: 12.5px; line-height: 1.5; }
  .prov b { display: block; font-size: 9.5px; letter-spacing: .11em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; }
  .warns { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .warns li { background: var(--attention-bg); border-left: 3px solid var(--attention);
    padding: 9px 12px; font-size: 12.5px; line-height: 1.5; color: var(--ink); }
  .key { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 11.5px; color: var(--ink-3); }
  .key { align-items: center; }
  .key .sw { display: inline-flex; align-items: center; gap: 7px; }
  .key .sw b { width: 15px; height: 15px; border: 1px solid rgba(0,0,0,.25); flex: none; }

  @media (max-width: 600px) {
    .meta { grid-template-columns: 1fr; }
    .meta-cell:nth-child(odd) { border-right: none; padding-right: 0; }
    .meta-cell:nth-child(even) { padding-left: 0; }
    .meta-cell:nth-last-child(2) { border-bottom: 1px solid var(--rule); }
    td.label { width: 36%; }
    td.actual { width: 96px; }
    .sign { grid-template-columns: 1fr; gap: 18px; }
  }
  @page { size: A4; margin: 8mm; }
  /* One card, one A4 page. The page box is fixed here rather than left to the
     browser, so the printed width is always known: that is what lets the fit
     script below measure a sheet exactly as it will print. 10 mm top and
     bottom keep room for the browser's own header and footer; the Print +
     Slip window narrows it to 8 mm, which only leaves more room. */
  @page { size: A4; margin: 10mm 8mm; }
  @media print {
    body { background: #fff; margin: 0; }
    /* Block, not flex: a flex gap between batch sheets can land at the top of
       the next page and eat into it. */
    .wrap { padding: 0; display: block; }
    .aside { display: none; }
    /* --fit is set by the fit script just before printing: 1 when the sheet
       fits, a little less when a long tube name, remark or fixture would push
       it onto a second page. Screen view never zooms. */
    .sheet { box-shadow: none; border: 1.5px solid #000; max-width: none; page-break-after: always; zoom: var(--fit, 1); }
    .sheet:last-of-type { page-break-after: auto; }
    /* The sheet must land on ONE page — the floor works from a single sheet —
       so the writing box gets what is left rather than a fixed height. */
    td.actual { width: 34mm; }
  }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
</style>`;

  // No wrapper here: the caller supplies it, so a print job can hold the card
  // and the material slip under one set of styles.
  const body = `
  ${headList.map(sheet).join('')}

  <aside class="aside">
    <div class="panel">
      <h2>Where each figure came from</h2>
      <p class="lede">Nothing on this sheet was typed by hand. Eight fields come off the order, four are asked when the card is made, and the rest is arithmetic.</p>
      <div class="prov">${provenance.map(([k, v]) => `<div><b>${esc(k)}</b>${esc(v)}</div>`).join('')}</div>
    </div>
    ${c.warnings.length ? `<div class="panel">
      <h2>What the engine flagged</h2>
      <p class="lede">These ride with the draft for the owner to clear before the card is approved.</p>
      <ul class="warns">${c.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>
    </div>` : ''}
    <div class="panel">
      <h2>The colour grading</h2>
      <p class="lede">Lifted off your workbook, cell for cell — the same six fills on the same figures.</p>
      <div class="key">
        <span class="sw"><b style="background:#F6C6AC"></b>The figure that matters on that row</span>
        <span class="sw"><b style="background:#31859B"></b>Tube diameter — which workbook the card came from</span>
        <span class="sw"><b style="background:#FFF2CC"></b>Middle of the three lengths</span>
        <span class="sw"><b style="background:#F9CB9C"></b>Terminal stud length</span>
      </div>
      <p class="lede" style="margin:12px 0 0">The Actual column stays blank for the floor. Rows 13 and 14 were the bending rollers, now read off the drawing.</p>
    </div>
  </aside>
`;

  return { title, fontLink, styles, fitScript: FIT_SCRIPT, sheets: headList.map(sheet).join(''), body };
}

// Fit each sheet on one printed page. The browser lays a page out for print
// only after `beforeprint`, so the sheet is measured as a hidden copy at the
// printed width (A4 less the @page side margins) in the same fonts, and the
// printed sheet is zoomed down just enough to fit the page height. A card that
// already fits prints at 100%; this card (PT-UTYPE-68U-4KW: long tube name,
// double coil, two-line remark) was 4% over. Runs again on font load and on
// every print, so the figure is always for the fonts actually on the page.
const FIT_SCRIPT = `<script>
(function () {
  var PAGE_W_MM = 194, PAGE_H_MM = 277, SAFETY = 0.98;
  function fitSheets() {
    var sheets = document.querySelectorAll('.sheet');
    if (!sheets.length || !document.body) return;
    var box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;width:' + PAGE_W_MM + 'mm';
    document.body.appendChild(box);
    var pageH = PAGE_H_MM * 96 / 25.4 * SAFETY;
    for (var i = 0; i < sheets.length; i++) {
      var copy = sheets[i].cloneNode(true);
      // Measure the sheet at full size. The copy would otherwise carry the
      // zoom from the last run, and printing re-runs this in print media,
      // where that zoom applies: it then measured small, reset the sheet to
      // 100% and left the bottom edge on a second page.
      copy.style.setProperty('--fit', '1');
      box.appendChild(copy);
      var h = copy.getBoundingClientRect().height;
      box.removeChild(copy);
      var f = h > pageH ? Math.floor(pageH / h * 1000) / 1000 : 1;
      sheets[i].style.setProperty('--fit', String(f));
    }
    document.body.removeChild(box);
  }
  window.__fitJobCardSheets = fitSheets;
  window.addEventListener('beforeprint', fitSheets);
  window.addEventListener('load', fitSheets);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitSheets); else fitSheets();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitSheets);
})();
</script>`;

// The whole page, as stored on the order and opened from it.
//
// `standalone` wraps it as a real HTML document, which is what a file served
// from /uploads needs — without the doctype and <html> the browser has nothing
// telling it this is a page. Pass false only where something else supplies the
// skeleton (the Artifact tool does).
function render(card, heads, provenance, { standalone = true } = {}) {
  const p = renderParts(card, heads, provenance);
  const inner = `<title>${p.title}</title>\n${p.fontLink}\n${p.styles}\n${p.fitScript}\n<div class="wrap">${p.body}</div>\n`;
  if (!standalone) return inner;
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n`
       + `<meta name="viewport" content="width=device-width, initial-scale=1">\n`
       + `<title>${p.title}</title>\n${p.fontLink}\n${p.styles}\n${p.fitScript}\n</head>\n`
       + `<body>\n<div class="wrap">${p.body}</div>\n</body>\n</html>\n`;
}

module.exports = { render, renderParts, n, esc };

