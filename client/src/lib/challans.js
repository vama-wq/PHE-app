// Electronic Delivery Challans (owner, 31 Dec 2026) — shared bits for the
// Dispatch screen and Dispatch → Delivery Challans. The server is the one that
// checks and numbers (server/src/lib/challans.js); this only helps the form.
import api from './api';

export const REASONS = [
  { value: 'return_replacement', label: 'Return / Replacement' },
  { value: 'job_work', label: 'Job Work' },
  { value: 'not_for_sale', label: 'Not for Sale' },
  { value: 'others', label: 'Others' },
];
export const reasonLabel = (v, other) => (v === 'others' ? `Others — ${other || ''}` : REASONS.find(r => r.value === v)?.label || v);
export const UNITS = ['Nos', 'Pcs', 'Kg', 'Mtr', 'Set', 'Box', 'Pkt', 'Ltr', 'Roll'];
export const EWAY_LIMIT = 50000;

const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export function placeOfSupply(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  return STATES[g.slice(0, 2)] && GSTIN_RE.test(g) ? `${STATES[g.slice(0, 2)]} (${g.slice(0, 2)})` : '';
}
export const isGstin = (g) => GSTIN_RE.test(String(g || '').trim().toUpperCase());

export const money = (n) => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Opens the print in a new tab. The tab is opened at the click (so the browser
// does not block it) and filled when the print arrives.
export async function openChallanPrint(id) {
  const w = window.open('', '_blank');
  try {
    const r = await api.get(`/challans/${id}/print`, { responseType: 'text' });
    if (!w) { alert('Allow pop-ups for this site to open the challan.'); return; }
    w.document.open(); w.document.write(r.data); w.document.close();
  } catch (e) {
    if (w) w.close();
    let msg = 'Could not open the challan.';
    try { msg = JSON.parse(e.response?.data || '{}').error || msg; } catch { /* not JSON */ }
    alert(msg);
  }
}

// What the list and the Dispatch screen say about a challan.
export function challanState(ch) {
  if (!ch) return null;
  if (ch.status === 'cancelled') return { label: 'Cancelled', cls: 'bg-gray-100 text-gray-500 border-gray-200' };
  if (ch.needs_owner_ok && !ch.owner_ok_at) return { label: "Waiting for owner's OK", cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  if ((ch.missing || []).length) return { label: 'E-way bill no. needed', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  if (ch.kind === 'plating') {
    const cards = ch.plating_cards || [];
    if (!ch.returnable) return { label: 'Plating · not returnable', cls: 'bg-violet-50 text-violet-700 border-violet-200' };
    if (ch.returned_on) return { label: `Returned ${String(ch.returned_on).split('-').reverse().join('.')}`, cls: 'bg-green-50 text-green-700 border-green-200' };
    if (cards.some(c => c.returned || c.back > 0)) return { label: 'Part back from the plater', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
    return { label: 'At the plater', cls: 'bg-violet-50 text-violet-700 border-violet-200' };
  }
  if (ch.kind === 'dispatch' && ['dispatched', 'resolved_dispatched', 'repaired_dispatched'].includes(ch.job_card_status)) {
    return { label: 'Dispatched', cls: 'bg-green-50 text-green-700 border-green-200' };
  }
  return { label: 'Issued', cls: 'bg-sky-50 text-sky-700 border-sky-200' };
}
