// Units written different ways that mean the same thing (pcs = nos, kg = kgs,
// foot = ft …). A PO line may be bought in another unit from the one its item
// is stocked in — copper tube is billed in kg and used in feet — and stock
// always comes in in the ITEM's unit (owner, 3 Oct 2026). Mirrored in
// client/src/lib/utils.js.
const UNIT_GROUPS = [
  ['pc', 'pcs', 'piece', 'pieces', 'no', 'nos', 'number', 'numbers', 'each', 'ea', 'unit', 'units'],
  ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'],
  ['ft', 'foot', 'feet'],
  ['m', 'mtr', 'mtrs', 'metre', 'metres', 'meter', 'meters'],
  ['g', 'gm', 'gms', 'gram', 'grams'],
  ['set', 'sets'],
  ['box', 'boxes'],
  ['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters'],
  ['mm', 'millimetre', 'millimetres', 'millimeter', 'millimeters'],
  ['in', 'inch', 'inches'],
];
const normUnit = (u) => String(u || '').trim().toLowerCase().replace(/\.$/, '');
const unitKey = (u) => { const s = normUnit(u); const g = UNIT_GROUPS.findIndex(x => x.includes(s)); return g >= 0 ? `g${g}` : s; };
// A blank unit on either side is treated as the same (nothing to convert).
const sameUnit = (a, b) => !normUnit(a) || !normUnit(b) || unitKey(a) === unitKey(b);

// Lengths convert by a fixed factor, so QC never has to enter one (owner,
// 23 Dec 2026: tube is bought in metres and stored in feet). Returns how many
// `poUnit` make ONE `stockUnit` (metres → feet: 0.3048), or null when either is
// not a length or both are the same.
const LENGTH_MM = { [unitKey('mm')]: 1, [unitKey('in')]: 25.4, [unitKey('ft')]: 304.8, [unitKey('m')]: 1000 };
const lengthRatio = (poUnit, stockUnit) => {
  if (sameUnit(poUnit, stockUnit)) return null;
  const a = LENGTH_MM[unitKey(poUnit)], b = LENGTH_MM[unitKey(stockUnit)];
  return a && b ? b / a : null;
};

// Weight on one side, pieces on the other (brazing rings bought in kg, stocked
// in pcs): the weight of 10 pcs QC enters on every line is the conversion.
const WEIGHT_IN_KG = { [unitKey('kg')]: 1, [unitKey('g')]: 0.001 };
const isPieceUnit = (u) => unitKey(u) === unitKey('pcs');
const weightPieceRule = (poUnit, stockUnit) => !sameUnit(poUnit, stockUnit)
  && ((!!WEIGHT_IN_KG[unitKey(poUnit)] && isPieceUnit(stockUnit)) || (!!WEIGHT_IN_KG[unitKey(stockUnit)] && isPieceUnit(poUnit)));
// Stock units one PO unit makes, from the weight of 10 pcs in kg.
const weightStockPerPo = (poUnit, stockUnit, kgPer10) => {
  const kgPerPc = Number(kgPer10) / 10;
  if (!(kgPerPc > 0)) return null;
  const wPo = WEIGHT_IN_KG[unitKey(poUnit)];
  return wPo ? wPo / kgPerPc : kgPerPc / WEIGHT_IN_KG[unitKey(stockUnit)];
};
// What a converted quantity comes to in the stock unit. An item stocked in
// pieces is always a whole number — the weight varies, the count does not
// (owner, 29 Dec 2026: 20.4 kg at 2.044 kg/10 pcs is 100 pcs, never 99.8).
// Every other unit keeps 2 decimals.
const intoStockQty = (qty, stockUnit) => {
  const n = Number(qty) || 0;
  return isPieceUnit(stockUnit) ? Math.round(n) : Math.round(n * 100) / 100;
};
// Every other pair (kg → ft of tube, set → pcs, pcs → ft) needs the conversion
// saved once on the item (owner, 23 Dec 2026).
const needsSavedConversion = (poUnit, stockUnit) => !sameUnit(poUnit, stockUnit)
  && !lengthRatio(poUnit, stockUnit) && !weightPieceRule(poUnit, stockUnit);

// Weighed goods never match the supplier's scale to the gram. On a line bought
// by weight, a difference within 0.5% of the figure it is checked against is
// scale noise — no balance line, no over-receipt approval, no short debit note,
// no "extra" alert (owner, 3 Oct 2026). Stock still takes what QC weighed.
// Counted goods stay exact.
const WEIGHT_TOLERANCE = 0.005;
const isWeightUnit = (u) => { const k = unitKey(u); return k === unitKey('kg') || k === unitKey('g'); };
const weighAllowance = (unit, base) => (isWeightUnit(unit) ? Math.abs(Number(base) || 0) * WEIGHT_TOLERANCE : 0);

module.exports = { UNIT_GROUPS, normUnit, unitKey, sameUnit, lengthRatio, LENGTH_MM, isPieceUnit, intoStockQty, weightPieceRule, weightStockPerPo, needsSavedConversion,
  WEIGHT_TOLERANCE, isWeightUnit, weighAllowance };
