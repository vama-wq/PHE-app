// The only plating instructions an order item may carry. Free text is refused:
// years of "NICKLE PLATING" / "NONE" / "ELECTRPOLISH" variants made the same
// instruction unsearchable and unreportable, so the dropdown is now the only
// source. Legacy spellings were normalised onto these five.
const PLATING_INSTRUCTIONS = ['Nickel Plating', 'Electropolish', 'Teflon Coating', 'Buffing', 'No Plating'];
const isValidPlating = (v) => PLATING_INSTRUCTIONS.includes(String(v || '').trim());

// Shared rules for the external-coating flow, used by the plating routes (which
// record trips) and by the Account-Statement delete path (which unwinds them).
// Keeping them in one place stops the two sides drifting apart.

// Which plating_instructions go out to an external vendor. Matched loosely so
// legacy free-text values ("nickle plating", "Electro Polish", "PTFE") qualify.
const PLATING_MATCH_SQL = 'nickel|nickle|electro|teflon|ptfe';
const PLATING_MATCH_RE = /nickel|nickle|electro|teflon|ptfe/i;

// External coating vendors. Since 31 Dec 2026 the list lives in the database
// (plating_vendors — name, address, GSTIN, one-way), kept by the owner and
// accounts, because a plating challan needs each plater's address and GSTIN.
// This constant is only the fallback while the table is not there yet.
const PLATING_COMPANIES = ['A S Plating', 'Aesha Plating', 'Accurate Plater', 'Akshar Enterprise', 'Plasto Coat', 'Peena Traders'];

// Vendors the goods never come back from. Peena Traders is the company's own
// Mumbai arm — Teflon items sent there are handed over for good, so they are
// marked 'transferred' instead of 'out_for_plating': no return leg is expected
// and they drop off the return list. The order itself carries on to QC and
// dispatch as normal (plating_status gates nothing downstream). A transferred
// item stays SENDABLE — the same order item can go out in several consignments.
const ONE_WAY_VENDORS = ['Peena Traders'];

// The plater list from the database, cached for a minute. The sync helpers
// below read the cache, so call loadVendors(db) first where it matters.
let VENDORS = null, vendorsAt = 0;
async function loadVendors(db, { fresh = false } = {}) {
  if (!fresh && VENDORS && Date.now() - vendorsAt < 60e3) return VENDORS;
  try {
    VENDORS = await db.all('SELECT * FROM plating_vendors ORDER BY name');
    vendorsAt = Date.now();
  } catch (e) {
    if (!VENDORS) return PLATING_COMPANIES.map((name, i) => ({ id: -(i + 1), name, one_way: ONE_WAY_VENDORS.includes(name), active: true }));
  }
  return VENDORS;
}
function forgetVendors() { VENDORS = null; vendorsAt = 0; }
// Names of the platers in use, for the payee and vendor checks.
async function platingCompanies(db) {
  return (await loadVendors(db)).filter(v => v.active).map(v => v.name);
}
const isOneWayVendor = (vendor) => {
  const n = String(vendor || '').trim().toLowerCase();
  const hit = (VENDORS || []).find(v => v.name.toLowerCase() === n);
  return hit ? !!hit.one_way : ONE_WAY_VENDORS.some(v => v.toLowerCase() === n);
};

// What a 'sent' trip leaves its items in, given the vendor it went to.
const sentStatus = (vendor) => (isOneWayVendor(vendor) ? 'transferred' : 'out_for_plating');

// What an item reverts to when a trip is deleted, based on the trip that
// preceded it (direction + vendor). Null = never tracked.
const statusAfterTrip = (direction, vendor) =>
  direction === 'sent' ? sentStatus(vendor) : 'returned';

module.exports = {
  PLATING_INSTRUCTIONS, isValidPlating,
  PLATING_MATCH_SQL, PLATING_MATCH_RE, PLATING_COMPANIES,
  ONE_WAY_VENDORS, isOneWayVendor, loadVendors, forgetVendors, platingCompanies,
  sentStatus, statusAfterTrip,
};
