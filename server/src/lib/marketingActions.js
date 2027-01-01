// "Ask Claude to do this": the fixed actions the owner can hand to Claude from the marketing dashboard
// (owner, 1 Jan 2027). Design: MARKETING_REQUESTS.md at the repo root. This file is the single source of truth:
// the routes (routes/marketing/requests.js) check every request here, and GET /api/marketing/actions sends the
// public part of it to the dashboard.
//
// Ground rules (from the design):
//   - Fixed actions only. A request is one key below + a structured target + structured inputs. Anything else,
//     including an unknown key in target or inputs, is refused.
//   - The title and summary are ALWAYS built here on the server from the action, the target and the inputs (never
//     taken from the browser) and stored with the request: pressing Yes is the owner's yes for exactly that summary.
//   - A note is data (saved as a note), never an instruction.
//   - No action sends anything (no email, WhatsApp, LinkedIn or group message), spends money or deletes anything.
//
// Each action:
//   { key, line, kind: 'claude', label, buttonTone, buttons: [{ label, tone, preset }], help, places,
//     snapKeys,                       // marketing_snapshots keys validate() needs (also in the public part)
//     hints?,                         // plain data for the dashboard, e.g. which statuses each button is for
//     target: [field], inputs: [field],
//     validate(target, inputs, snaps, ctx?) → { ok, error, facts, target, inputs }   (target/inputs cleaned)
//     title(facts, inputs), summary(facts, inputs), targetKey(target) }
//   field: { name, type: 'int' | 'text' | 'choice' | 'date' | 'mobile' | 'email' | 'note', label, required,
//            options?: [{ value, label, hint }], showWhen?: { input, in: [...] }, min?, max?, placeholder? }
//   A field hidden by its showWhen is dropped (never stored). `required` counts only while the field is shown.
//   snaps: { [key]: data } from marketing_snapshots. ctx: { today: 'YYYY-MM-DD' } (India date; for tests).

const TZ = 'Asia/Kolkata';
const NOTE_MAX = 300;
const EMAIL_MAX = 120;
const DATE_DAYS_AHEAD = 60;
const TOUCHES = ['t1', 't3', 't4', 't5', 't6', 't7'];

// Tender register statuses (phe-claude-code/scripts/tenders/register.py) before a bid / no-bid decision.
// Same list as the dashboard's "Needs you" tender line (client pages/today/needs.js).
const TENDER_UNDECIDED = new Set(['new', 'maybe', 'asked', 'docs_received', 'reported', '']);
const TENDER_TO_APPROVED = new Set(['reported', 'docs_received']); // pursue → bid_approved; the rest keep their status
const TENDER_STATUS = {
  '': 'Not decided yet', new: 'Not decided yet', maybe: 'Waiting for your yes', asked: 'Details asked from the consultant',
  docs_received: 'Documents received', reported: 'Bid report ready for you', bid_approved: 'You approved the bid',
};

// ─── small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
const realDay = (ymd) => {
  if (!DAY_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];
/** '2027-01' → 'January 2027' */
const fmtMonth = (ym) => { const [y, m] = String(ym || '').split('-').map(Number); return MONTH_NAMES[m - 1] ? `${MONTH_NAMES[m - 1]} ${y}` : String(ym || ''); };
/** '2027-01-05' → 'Tue 5 Jan 2027' */
function fmtDay(ymd) {
  if (!realDay(String(ymd || ''))) return String(ymd || '');
  const [y, m, d] = ymd.split('-').map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}
const touchName = (t) => (/^t(\d+)$/.test(t || '') ? `touch ${t.slice(1)}` : 'their message');
const cut = (s, n) => { const v = String(s == null ? '' : s).trim(); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };
/** Control characters and hidden direction/zero-width marks out; line breaks and tabs become spaces. */
const HIDDEN_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;
const clean = (s) => String(s)
  .replace(/[\t\n\r\v\f]/g, ' ')
  .replace(HIDDEN_RE, '')
  .replace(/ {2,}/g, ' ')
  .trim();
const hasHidden = (s) => { HIDDEN_RE.lastIndex = 0; const r = HIDDEN_RE.test(s); HIDDEN_RE.lastIndex = 0; return r; };
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const fail = (error) => ({ ok: false, error });
function showMobile(digits) {
  if (digits.length === 10) return `${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
}
const noteLine = (inputs, where) => (inputs.note
  ? ` Your note is saved ${where}: "${inputs.note}"${/[.!?]$/.test(inputs.note) ? '' : '.'}` : '');

// ─── field checks (strict) ──────────────────────────────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** One value → { value } or { error }. */
function checkField(f, raw, ctx) {
  const name = String(f.label || f.name).replace(/ \(optional\)$/, '').replace(/[?:]$/, '');
  switch (f.type) {
    case 'int': {
      let n = null;
      if (typeof raw === 'number' && Number.isInteger(raw)) n = raw;
      else if (typeof raw === 'string' && /^\d{1,6}$/.test(raw.trim())) n = Number(raw.trim());
      if (n == null || n < (f.min ?? 1) || n > (f.max ?? 9999)) return { error: `${name} must be a whole number from ${f.min ?? 1} to ${f.max ?? 9999}.` };
      return { value: n };
    }
    case 'text': {
      if (typeof raw !== 'string') return { error: `${name} must be text.` };
      const v = raw.trim();
      if (!v || v.length > (f.max || 200)) return { error: `${name} must be 1 to ${f.max || 200} letters.` };
      if (hasHidden(v)) return { error: `${name} has characters that are not allowed.` };
      if (f.pattern && !f.pattern.test(v)) return { error: `${name} is not in the right form.` };
      return { value: v };
    }
    case 'choice': {
      if (typeof raw !== 'string' || !f.options.some((o) => o.value === raw)) {
        return { error: `${name}: pick one of ${f.options.map((o) => `"${o.label}"`).join(', ')}.` };
      }
      return { value: raw };
    }
    case 'date': {
      if (typeof raw !== 'string' || !realDay(raw.trim())) return { error: `${name} must be a date like 2027-01-05.` };
      const v = raw.trim();
      const today = ctx.today || todayIST();
      const ahead = dayNum(v) - dayNum(today);
      if (ahead < 0) return { error: `${name}: that day has already gone. Pick a day from today on.` };
      if (ahead < (f.minDaysAhead || 0)) return { error: `${name}: pick a day after today.` };
      if (ahead > DATE_DAYS_AHEAD) return { error: `${name}: pick a day within the next ${DATE_DAYS_AHEAD} days.` };
      return { value: v };
    }
    case 'mobile': {
      if (typeof raw !== 'string' && typeof raw !== 'number') return { error: `${name} must be a phone number.` };
      const digits = String(raw).replace(/[\s+\-().]/g, '');
      if (!/^\d{10,13}$/.test(digits)) return { error: `${name} must be 10 to 13 digits, like +91 00000 00000.` };
      return { value: digits };
    }
    case 'email': {
      if (typeof raw !== 'string') return { error: `${name} must be an email address.` };
      const v = raw.trim().toLowerCase();
      if (v.length > EMAIL_MAX || hasHidden(v) || !EMAIL_RE.test(v)) return { error: `${name} does not look like an email address (like name@example.com).` };
      return { value: v };
    }
    case 'note': {
      if (typeof raw !== 'string') return { error: `${name} must be text.` };
      const v = clean(raw);
      if (v.length > NOTE_MAX) return { error: `${name} is too long: at most ${NOTE_MAX} letters (it has ${v.length}).` };
      return { value: v };
    }
    default:
      return { error: `${name} cannot be checked.` };
  }
}

/** Checks an object against a field list: unknown keys refused, showWhen applied, required enforced. */
function checkObject(fields, obj, what, ctx) {
  if (obj == null) obj = {};
  if (!isPlainObject(obj)) return { error: `The ${what} must be a set of named values.` };
  const names = new Set(fields.map((f) => f.name));
  for (const k of Object.keys(obj)) {
    if (!names.has(k)) return { error: `"${cut(k, 40)}" is not part of this request's ${what}.` };
  }
  const out = {};
  for (const f of fields) {
    if (f.showWhen && !f.showWhen.in.includes(out[f.showWhen.input])) continue; // hidden → dropped
    const raw = obj[f.name];
    let missing = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
    if (!missing) {
      const r = checkField(f, raw, ctx);
      if (r.error) return { error: r.error };
      if (r.value === '') missing = true;
      else out[f.name] = r.value;
    }
    if (missing && f.required) return { error: `${String(f.label || f.name).replace(/[?:]$/, '')}: please fill this in.` };
  }
  return { value: out };
}

/** Generic part of every validate(): clean target + inputs, then the action's own snapshot check. */
function makeValidate(action, check) {
  return function validate(target, inputs, snaps, ctx = {}) {
    const t = checkObject(action.target, target, 'target', ctx);
    if (t.error) return fail(t.error);
    const i = checkObject(action.inputs, inputs, 'choices', ctx);
    if (i.error) return fail(i.error);
    for (const k of action.snapKeys) {
      const d = snaps && snaps[k];
      if (!d || !isPlainObject(d) || d.error) return fail(`${SNAP_NAMES[k] || k} from your Mac ${d && d.error ? 'could not be read' : 'are not here yet'}, so this cannot be checked. Try again after the next update.`);
    }
    const r = check(t.value, i.value, snaps, ctx);
    if (r.error) return fail(r.error);
    return { ok: true, error: null, facts: r.facts, target: t.value, inputs: i.value };
  };
}
const SNAP_NAMES = { kk_star: 'The stall ★ campaign figures', tenders: 'The tender figures', blog: 'The blog figures',
  campaign_proposals: 'The campaign plans' };

/** Canonical "action:name=value,…" for de-duplicating open requests. */
function makeTargetKey(key, fields) {
  return (target) => {
    const parts = fields.map((f) => `${f.name}=${encodeURIComponent(String(target[f.name] ?? '').toLowerCase())}`);
    return parts.length ? `${key}:${parts.join(',')}` : key;
  };
}

// ─── lookups in the snapshots ───────────────────────────────────────────────────────────────────────────────────────

const bouncedRow = (kk, row) => (Array.isArray(kk.stops) ? kk.stops : [])
  .find((s) => Number(s.row) === row && /bounc/i.test(String(s.reason || '')));
const companyOr = (x, row) => cut(x && x.company, 100) || `Stall ★ row ${row}`;

// Campaign plans waiting for her OK (snapshot campaign_proposals, pushed from data/outreach/campaign_proposals.json):
//   { campaigns: [{ key, name, status: 'proposed' | 'approved' | 'not_now', lists: [{ segment, people, with_email }],
//                   goal, window: { from, to }, touches: [{ n, channel, when, subject, purpose }], first_emails, notes }] }
const CAMPAIGN_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CAMPAIGN_CAN = { approve: ['proposed', 'not_now'], not_now: ['proposed'] };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : (typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v) : 0));
function listNames(segments) {
  if (segments.length <= 4) return segments.join(', ');
  return `${segments.slice(0, 4).join(', ')} and ${segments.length - 4} more`;
}

// ─── the actions ────────────────────────────────────────────────────────────────────────────────────────────────────

const OUTCOMES = [
  { value: 'interested', label: 'Interested',
    hint: 'Marks them as a warm lead, stops the automatic messages so you follow up yourself, and takes them off the call list.' },
  { value: 'call_back', label: 'Call back on a date',
    hint: 'Off today\'s list, back on the call list on the day you pick. Their campaign carries on.' },
  { value: 'not_now', label: 'Spoke, not now',
    hint: 'Saves your note and takes them off the call list. Their campaign carries on.' },
  { value: 'not_interested', label: 'Not interested: stop',
    hint: 'Stops their campaign: no more emails or WhatsApps.' },
  { value: 'no_answer', label: 'No answer',
    hint: 'Stays on the call list one more day. The try is saved.' },
  { value: 'wrong_number', label: 'Wrong number',
    hint: 'With a new number: their next WhatsApp goes there. Without one: their WhatsApps are held (email only).' },
];
// How each outcome reads inside the summary sentence.
const OUTCOME_WORDS = { interested: 'interested', call_back: 'call back', not_now: 'spoke, not now', not_interested: 'not interested',
  no_answer: 'no answer', wrong_number: 'wrong number' };

const NOTE_FIELD = { name: 'note', type: 'note', label: 'Note (optional)', required: false, max: NOTE_MAX,
  placeholder: 'Saved as a note. Claude does not take instructions from it.' };

const ACTIONS = [
  // 1 ─ stall ★ drafts: she says she has sent them ─────────────────────────────────────────────────────────────────
  {
    key: 'kk_sent_check', line: 'kk-drafts', kind: 'claude',
    label: 'I\'ve sent them: update the campaign', buttonTone: 'primary',
    places: ['Today: stall ★ emails waiting for you to press Send'],
    help: 'Press this after you have sent the stall ★ emails from Gmail Drafts. Claude checks which ones went and moves the campaign on. It sends nothing.',
    snapKeys: ['kk_star'],
    target: [],
    inputs: [],
    check(target, inputs, snaps) {
      const kk = snaps.kk_star;
      const touches = Array.isArray(kk.touches) ? kk.touches : [];
      const inDrafts = touches.reduce((s, t) => s + (Number(t && t.email && t.email.waiting_in_drafts) || 0), 0);
      const blocked = (Array.isArray(kk.waiting_for_email_send) ? kk.waiting_for_email_send : []).filter((w) => /draft/i.test(String(w.email || '')));
      const count = Math.max(inDrafts, blocked.length);
      if (!count) return { error: 'No stall ★ emails are waiting in Gmail Drafts right now, so there is nothing to check.' };
      return { facts: { count, holding_whatsapp: blocked.length } };
    },
    title: () => 'Check which stall ★ emails you sent',
    summary: (f) => `Check Gmail Sent (and Scheduled) for the ${f.count === 1 ? 'stall ★ email that was' : `${f.count} stall ★ emails that were`} waiting in Drafts, `
      + 'mark the ones that went as sent so each person\'s WhatsApp can follow, and update the app. Nothing is sent.',
  },

  // 2 ─ stall ★ call: log how it went ──────────────────────────────────────────────────────────────────────────────
  {
    key: 'kk_log_call', line: 'kk-calls', kind: 'claude',
    label: 'Log this call', buttonTone: 'primary',
    places: ['Today: stall ★ visitors to call', 'Campaigns: People to call'],
    help: 'Tell Claude how the call went. Claude saves it in the stall ★ list and the app, and does what the outcome says. Nothing is sent.',
    snapKeys: ['kk_star'],
    target: [
      { name: 'row', type: 'int', label: 'Stall ★ row', min: 1, max: 9999, required: true, from: 'kk_star.calls[].row' },
      { name: 'touch', type: 'choice', label: 'Touch', required: true, from: 'kk_star.calls[].touch',
        options: TOUCHES.map((t) => ({ value: t, label: `Touch ${t.slice(1)}` })) },
    ],
    inputs: [
      { name: 'outcome', type: 'choice', label: 'How did the call go?', required: true, options: OUTCOMES },
      { name: 'date', type: 'date', label: 'Call back on', required: true, minDaysAhead: 1, showWhen: { input: 'outcome', in: ['call_back'] } },
      { name: 'mobile', type: 'mobile', label: 'Their correct number (optional)', required: false,
        showWhen: { input: 'outcome', in: ['wrong_number'] }, placeholder: '+91 00000 00000' },
      NOTE_FIELD,
    ],
    check(target, inputs, snaps, ctx) {
      const call = (Array.isArray(snaps.kk_star.calls) ? snaps.kk_star.calls : [])
        .find((c) => Number(c.row) === target.row && c.touch === target.touch);
      if (!call) return { error: 'This person is not on the call list any more. The list may have just changed: refresh the page.' };
      if (inputs.outcome === 'call_back' && inputs.date === (ctx.today || todayIST())) {
        return { error: 'Call back on: pick a day after today.' };
      }
      return { facts: { row: target.row, touch: target.touch, company: companyOr(call, target.row), person: cut(call.person, 80) || null,
        tier: call.tier || null, due: call.due || null } };
    },
    title: (f) => `Log the call to ${f.company}`,
    summary(f, inputs) {
      const who = `${f.company}${f.person ? ` (${f.person})` : ''}`;
      let s = `Save your call to ${who}, after ${touchName(f.touch)}, in the stall ★ list and the app. Outcome: ${OUTCOME_WORDS[inputs.outcome]}. `;
      switch (inputs.outcome) {
        case 'interested':
          s += 'Mark them as a warm lead (kept apart from the cold lists), stop the automatic emails and WhatsApps so you follow up yourself, and take them off the call list.'; break;
        case 'call_back':
          s += `Take them off today's call list and put them back on it on ${fmtDay(inputs.date)}. Their campaign carries on.`; break;
        case 'not_now':
          s += `${inputs.note ? 'Save your note and take' : 'Take'} them off the call list. Their campaign carries on.`; break;
        case 'not_interested':
          s += 'Stop their campaign: no more emails or WhatsApps to them.'; break;
        case 'no_answer':
          s += 'Keep them on the call list for one more day and save this try.'; break;
        case 'wrong_number':
          s += inputs.mobile
            ? `Save ${showMobile(inputs.mobile)} as their number, so their next WhatsApp goes there.`
            : 'Hold their WhatsApps, so they only get emails.';
          break;
        default: break;
      }
      return `${s}${noteLine(inputs, 'with the call')} Nothing is sent.`;
    },
  },

  // 3 ─ stall ★ bounce: find a correct email ───────────────────────────────────────────────────────────────────────
  {
    key: 'kk_find_email', line: 'kk-bounced', kind: 'claude',
    label: 'Find a correct email', buttonTone: 'primary',
    places: ['Today: stall ★ emails that bounced', 'Campaigns: Stopped and why (bounces)'],
    help: 'Claude looks for the company\'s email on their own website and published listings (never a guess) and tells you what it found, with the page link. It changes nothing.',
    snapKeys: ['kk_star'],
    target: [{ name: 'row', type: 'int', label: 'Stall ★ row', min: 1, max: 9999, required: true, from: 'kk_star.stops[].row (bounced)' }],
    inputs: [],
    check(target, inputs, snaps) {
      const s = bouncedRow(snaps.kk_star, target.row);
      if (!s) return { error: 'This email is not on the bounced list any more. The list may have just changed: refresh the page.' };
      return { facts: { row: target.row, company: companyOr(s, target.row), bounced_at: s.at || null } };
    },
    title: (f) => `Find a correct email for ${f.company}`,
    summary: (f) => `Look for a correct email for ${f.company} on their own website and published listings (never a guess), `
      + 'and tell you what it found with the page link. It changes nothing and sends nothing.',
  },

  // 4 ─ stall ★ bounce: use a new email ────────────────────────────────────────────────────────────────────────────
  {
    key: 'kk_use_email', line: 'kk-bounced', kind: 'claude',
    label: 'Use this email', buttonTone: 'primary',
    buttons: [{ label: 'Use this email', tone: 'primary', preset: {}, when: 'after a "Find a correct email" that found one' },
      { label: 'I have a new email', tone: 'secondary', preset: {}, when: 'on a bounced row' }],
    followUpOf: { action: 'kk_find_email', prefill: { email: 'proposal.email' } },
    places: ['Today: stall ★ emails that bounced', 'Your requests to Claude: after "Find a correct email"'],
    help: 'Claude saves the new address (the old one is kept in the notes), restarts their campaign at the email that bounced, and puts that email in Gmail Drafts for you to send.',
    snapKeys: ['kk_star'],
    target: [{ name: 'row', type: 'int', label: 'Stall ★ row', min: 1, max: 9999, required: true, from: 'kk_star.stops[].row (bounced)' }],
    inputs: [{ name: 'email', type: 'email', label: 'New email', required: true, max: EMAIL_MAX, placeholder: 'name@example.com' }],
    check(target, inputs, snaps) {
      const s = bouncedRow(snaps.kk_star, target.row);
      if (!s) return { error: 'This email is not on the bounced list any more. The list may have just changed: refresh the page.' };
      return { facts: { row: target.row, company: companyOr(s, target.row) } };
    },
    title: (f, inputs) => `Use ${inputs.email} for ${f.company}`,
    summary: (f, inputs) => `Save ${inputs.email} as the email for ${f.company} (the old one is kept in the notes), restart their stall ★ campaign `
      + 'at the email that bounced, update the app, and put that email in Gmail Drafts (bold keywords and a product photo) for you to send. Nothing is sent.',
  },

  // 5 ─ tenders: bid or no bid ─────────────────────────────────────────────────────────────────────────────────────
  {
    key: 'tender_decide', line: 'tenders', kind: 'claude',
    label: 'Go for it', buttonTone: 'primary',
    buttons: [{ label: 'Go for it', tone: 'primary', preset: { decision: 'pursue' } },
      { label: 'No bid', tone: 'secondary', preset: { decision: 'no_bid' } }],
    places: ['Today: tenders closing soon', 'Tenders page'],
    help: 'Claude records your decision in the tender register. "Go for it" does not send anything: the tender agent still asks you before anything goes to the consultant.',
    snapKeys: ['tenders'],
    target: [{ name: 'id', type: 'text', label: 'Tender', max: 40, pattern: /^[A-Za-z0-9][A-Za-z0-9._/-]*$/, required: true, from: 'tenders.entries[].id' }],
    inputs: [
      { name: 'decision', type: 'choice', label: 'Your decision', required: true, options: [
        { value: 'pursue', label: 'Go for it', hint: 'Records your yes. The tender agent still asks you before anything goes to the consultant.' },
        { value: 'no_bid', label: 'No bid', hint: 'Marks it as no bid, so it stops showing.' },
      ] },
      NOTE_FIELD,
    ],
    check(target, inputs, snaps, ctx) {
      const t = (Array.isArray(snaps.tenders.entries) ? snaps.tenders.entries : []).find((e) => String(e.id) === target.id);
      if (!t) return { error: 'This tender is not in the tender register. Refresh the page.' };
      const status = t.status == null ? '' : String(t.status);
      if (!TENDER_UNDECIDED.has(status)) return { error: 'This tender already has a decision. Refresh the page.' };
      if (inputs.decision === 'pursue' && t.end_date && DAY_RE.test(t.end_date) && t.end_date < (ctx.today || todayIST())) {
        return { error: `This tender closed on ${fmtDay(t.end_date)}, so it is too late to bid.` };
      }
      return { facts: { id: target.id, buyer: cut(t.buyer, 100) || 'an unnamed buyer', end_date: t.end_date || null, status,
        status_name: TENDER_STATUS[status] || status.replace(/_/g, ' '), tender_no: t.tender_no || null } };
    },
    title: (f, inputs) => (inputs.decision === 'pursue' ? `Go for the tender from ${f.buyer}` : `No bid for the tender from ${f.buyer}`),
    summary(f, inputs) {
      const which = `the tender from ${f.buyer}${f.end_date ? ` (closes ${fmtDay(f.end_date)})` : ''}`;
      let s;
      if (inputs.decision === 'no_bid') {
        s = `Mark ${which} as no bid in the tender register, so it stops showing.`;
      } else {
        s = TENDER_TO_APPROVED.has(f.status)
          ? `Record your yes for ${which} in the tender register: its status changes from "${f.status_name}" to "You approved the bid".`
          : `Record your yes for ${which} in the tender register: its status stays "${f.status_name}" and its history gets the line "Vama said yes on the dashboard".`;
        s += ' The next "tenders" run and the tender agent act on it, and they still ask you before anything goes to the consultant.';
      }
      return `${s}${noteLine(inputs, 'in its history')} Nothing is sent.`;
    },
  },

  // 6 ─ blog topics: approve / approve and write / not this one ───────────────────────────────────────────────────
  {
    key: 'blog_topic', line: 'blog', kind: 'claude',
    label: 'Approve', buttonTone: 'primary',
    buttons: [{ label: 'Approve', tone: 'primary', preset: { decision: 'approve' } },
      { label: 'Approve and write now', tone: 'secondary', preset: { decision: 'approve_write' } },
      { label: 'Not this one', tone: 'ghost', preset: { decision: 'decline' } }],
    places: ['Today: blog topics waiting for your OK', 'Website: Blog'],
    help: 'Claude moves the topic in the blog queue. Nothing is published: the blog agent still waits for your yes in its own chat before publishing.',
    snapKeys: ['blog'],
    target: [{ name: 'target_keyword', type: 'text', label: 'Blog topic', max: 200, required: true, from: 'blog.proposed[].target_keyword' }],
    inputs: [
      { name: 'decision', type: 'choice', label: 'Your decision', required: true, options: [
        { value: 'approve', label: 'Approve', hint: 'Moves it to the approved topics, queued to be written.' },
        { value: 'approve_write', label: 'Approve and write now', hint: 'Approves it, then starts the blog agent. It still waits for your yes before publishing.' },
        { value: 'decline', label: 'Not this one', hint: 'Moves it to a "declined" list so it stops showing.' },
      ] },
    ],
    check(target, inputs, snaps) {
      const want = target.target_keyword.toLowerCase();
      const p = (Array.isArray(snaps.blog.proposed) ? snaps.blog.proposed : [])
        .find((x) => x && x.target_keyword && String(x.target_keyword).trim().toLowerCase() === want);
      if (!p) return { error: 'This blog topic is not waiting for your OK any more. Refresh the page.' };
      return { facts: { topic: cut(p.topic, 160) || p.target_keyword, target_keyword: p.target_keyword, proposed_on: p.proposed_on || null } };
    },
    title(f, inputs) {
      if (inputs.decision === 'decline') return `Drop the blog topic "${cut(f.topic, 90)}"`;
      if (inputs.decision === 'approve_write') return `Approve and write "${cut(f.topic, 90)}"`;
      return `Approve the blog topic "${cut(f.topic, 90)}"`;
    },
    summary(f, inputs) {
      if (inputs.decision === 'decline') {
        return `Move "${f.topic}" to a "declined" list in the blog queue, so it stops showing. Nothing is deleted or published.`;
      }
      if (inputs.decision === 'approve_write') {
        return `Move "${f.topic}" from the proposed topics to the approved ones (queued) in the blog queue, then start the blog agent to write it. `
          + 'The blog agent still waits for your yes in its own chat before anything is published.';
      }
      return `Move "${f.topic}" from the proposed topics to the approved ones (queued to be written) in the blog queue. Nothing is published.`;
    },
  },

  // 7 ─ campaigns waiting for her OK: approve / not now (MARKETING_CAMPAIGN_MONTHS.md) ─────────────────────────────
  {
    key: 'campaign_approve', line: 'campaigns-ok', kind: 'claude',
    label: 'Approve this campaign', buttonTone: 'primary',
    buttons: [{ label: 'Approve this campaign', tone: 'primary', preset: { decision: 'approve' } },
      { label: 'Not now', tone: 'secondary', preset: { decision: 'not_now' } }],
    places: ['Campaigns: Waiting for your OK', 'Today: campaigns waiting for your OK'],
    help: 'Approve: Claude marks the campaign approved and prepares its first month of emails exactly as they would go, '
      + 'for your OK under Campaigns → Waiting for your OK. Nothing is sent or scheduled until you approve that content. '
      + 'Not now: the campaign is set aside and stops asking. You can still approve it later.',
    hints: { statuses: { approve: [...CAMPAIGN_CAN.approve], not_now: [...CAMPAIGN_CAN.not_now] } },
    snapKeys: ['campaign_proposals'],
    target: [{ name: 'campaign', type: 'text', label: 'Campaign', max: 64, pattern: CAMPAIGN_RE, required: true,
      from: 'campaign_proposals.campaigns[].key' }],
    inputs: [
      { name: 'decision', type: 'choice', label: 'Your decision', required: true, options: [
        { value: 'approve', label: 'Approve this campaign',
          hint: 'Claude prepares its first month of emails exactly as they would go, for your OK. Nothing is sent or scheduled before that.' },
        { value: 'not_now', label: 'Not now', hint: 'Sets it aside so it stops asking. You can still approve it later.' },
      ] },
    ],
    check(target, inputs, snaps, ctx) {
      const all = Array.isArray(snaps.campaign_proposals.campaigns) ? snaps.campaign_proposals.campaigns : [];
      const c = all.find((x) => isPlainObject(x) && String(x.key) === target.campaign);
      if (!c) return { error: 'This campaign is not in the campaign plans from your Mac. Refresh the page.' };
      const status = typeof c.status === 'string' ? c.status : '';
      const name = cut(clean(c.name == null ? '' : c.name), 120) || c.key;
      if (status === 'approved') return { error: `"${cut(name, 80)}" is already approved.` };
      if (inputs.decision === 'not_now' && status === 'not_now') return { error: `"${cut(name, 80)}" is already set aside (Not now).` };
      if (!CAMPAIGN_CAN[inputs.decision].includes(status)) return { error: 'This campaign is not waiting for your OK. Refresh the page.' };

      const lists = (Array.isArray(c.lists) ? c.lists : []).filter(isPlainObject);
      const segments = lists.map((l) => cut(clean(l.segment == null ? '' : l.segment), 60)).filter(Boolean);
      // What she reads: each list's own name (e.g. "Pharma OEMs"), else its segment key.
      const listLabels = lists.map((l) => cut(clean(l.name == null ? '' : l.name), 80)
        || cut(clean(l.segment == null ? '' : l.segment), 60)).filter(Boolean);
      const touches = (Array.isArray(c.touches) ? c.touches : []).filter(isPlainObject);
      const emailTouches = touches.filter((t) => /mail/i.test(String(t.channel || ''))).length;
      const waTouches = touches.filter((t) => /whats|\bwa\b/i.test(String(t.channel || ''))).length;
      const w = isPlainObject(c.window) ? c.window : {};
      const from = typeof w.from === 'string' && realDay(w.from.slice(0, 10)) ? w.from.slice(0, 10) : null;
      const to = typeof w.to === 'string' && realDay(w.to.slice(0, 10)) ? w.to.slice(0, 10) : null;
      const today = ctx.today || todayIST();
      if (inputs.decision === 'approve') {
        if (touches.length && !emailTouches) return { error: 'This campaign has no emails to prepare. Please ask in a chat.' };
        if (to && to < today) {
          return { error: `This campaign was planned to end on ${fmtDay(to)}, so its dates have passed. It needs new dates: please ask in a chat.` };
        }
      }
      // The first month to prepare: the month it starts, or this month if it should already have started.
      let month = null;
      if (from) month = from.slice(0, 7) < today.slice(0, 7) ? today.slice(0, 7) : from.slice(0, 7);
      return { facts: {
        campaign: target.campaign, name, status, segments, list_labels: listLabels,
        people: lists.reduce((n, l) => n + num(l.people), 0),
        with_email: lists.reduce((n, l) => n + num(l.with_email), 0),
        email_touches: touches.length ? emailTouches : null, whatsapp_touches: touches.length ? waTouches : null,
        first_emails: num(c.first_emails) || null, window: { from, to }, month, month_name: month ? fmtMonth(month) : null,
      } };
    },
    title: (f, inputs) => (inputs.decision === 'not_now'
      ? `Not now: the campaign "${cut(f.name, 80)}"` : `Approve the campaign "${cut(f.name, 80)}"`),
    summary(f, inputs) {
      if (inputs.decision === 'not_now') {
        return `Mark the campaign "${f.name}" as Not now in the campaign plans, so it stops asking for your OK. `
          + 'Its plan is kept as it is, and you can still approve it later. Nothing is sent.';
      }
      const which = f.month_name ? `its ${f.month_name} emails` : 'its first month of emails';
      let s = `Mark the campaign "${f.name}" approved and prepare ${which}, exactly as they would go, `
        + 'for your OK under Campaigns → Waiting for your OK.';
      const labels = f.list_labels && f.list_labels.length ? f.list_labels : f.segments;
      if (f.with_email && labels.length) {
        // The two numbers the card shows, in one phrase, so they agree: "86 people with an email (of 100 on the lists …)".
        const of = f.people && f.people !== f.with_email ? `of ${f.people} on the ${labels.length === 1 ? 'list' : 'lists'}; ` : '';
        s += ` It is for ${f.with_email} ${f.with_email === 1 ? 'person' : 'people'} with an email `
          + `(${of}${labels.length === 1 ? 'list' : 'lists'}: ${listNames(labels)}).`;
      }
      if (f.whatsapp_touches) s += ' Its WhatsApp messages stay by hand.';
      return `${s} Nothing is sent or scheduled until you approve that content.`;
    },
  },
];

for (const a of ACTIONS) {
  a.buttons = a.buttons || [{ label: a.label, tone: a.buttonTone, preset: {} }];
  a.validate = makeValidate(a, a.check);
  a.targetKey = makeTargetKey(a.key, a.target);
}
const BY_KEY = new Map(ACTIONS.map((a) => [a.key, a]));

// Lines only she can do: a "Done" tick hides the line until its row list changes.
// (kk-drafts uses kk_sent_check instead; social keeps its Approve buttons on the Social page.)
const TICK_LINES = [
  { key: 'enquiry-drafts', label: 'Enquiry answers to check and send', help: 'Only you can send these from Gmail. Tick Done when you have.' },
  { key: 'reply-drafts', label: 'Reply drafts to check and send', help: 'Only you can send these from Gmail. Tick Done when you have.' },
  { key: 'wa-replies', label: 'WhatsApp replies to look at', help: 'Only you answer WhatsApp. Tick Done when you have.' },
  { key: 'linkedin', label: 'LinkedIn thank-yous and invites', help: 'Only you send these on LinkedIn. Tick Done when you have.' },
];
const TICK_LINE_KEYS = new Set(TICK_LINES.map((l) => l.key));

// ─── public part + one-call check ───────────────────────────────────────────────────────────────────────────────────

const publicField = (f) => {
  const o = { name: f.name, type: f.type, label: f.label, required: !!f.required };
  if (f.options) o.options = f.options.map(({ value, label, hint }) => ({ value, label, ...(hint ? { hint } : {}) }));
  if (f.showWhen) o.showWhen = { input: f.showWhen.input, in: [...f.showWhen.in] };
  if (f.type === 'int') { o.min = f.min ?? 1; o.max = f.max ?? 9999; }
  if (f.type === 'date') { o.daysAhead = DATE_DAYS_AHEAD; if (f.minDaysAhead) o.minDaysAhead = f.minDaysAhead; }
  if (f.type === 'note' || f.type === 'email' || f.type === 'text') o.max = f.max || (f.type === 'note' ? NOTE_MAX : f.type === 'email' ? EMAIL_MAX : 200);
  if (f.placeholder) o.placeholder = f.placeholder;
  if (f.from) o.from = f.from;
  return o;
};

/** What GET /api/marketing/actions sends: no functions, nothing secret. */
function publicRegistry() {
  return {
    actions: ACTIONS.map((a) => ({
      key: a.key, line: a.line, kind: a.kind, label: a.label, buttonTone: a.buttonTone,
      buttons: a.buttons.map((b) => ({ label: b.label, tone: b.tone, preset: { ...b.preset }, ...(b.when ? { when: b.when } : {}) })),
      ...(a.followUpOf ? { followUpOf: { action: a.followUpOf.action, prefill: { ...a.followUpOf.prefill } } } : {}),
      help: a.help, places: [...a.places],
      snapKeys: [...a.snapKeys],
      ...(a.hints ? { hints: JSON.parse(JSON.stringify(a.hints)) } : {}),
      target: a.target.map(publicField),
      inputs: a.inputs.map(publicField),
    })),
    tick_lines: TICK_LINES.map((l) => ({ ...l })),
    limits: { note_max: NOTE_MAX, email_max: EMAIL_MAX, date_days_ahead: DATE_DAYS_AHEAD, fingerprint_max: 2000 },
    schedule: 'every 30 minutes, 11 am to 8 pm, Monday to Saturday, while your Mac is on',
  };
}

/**
 * Everything the routes need in one call.
 * → { ok: true, action, target, inputs, facts, title, summary, targetKey } or { ok: false, error }
 */
function checkRequest(body, snaps, ctx = {}) {
  if (!isPlainObject(body)) return fail('The request is empty.');
  for (const k of Object.keys(body)) {
    if (!['action', 'target', 'inputs'].includes(k)) return fail(`"${cut(k, 40)}" is not part of a request.`);
  }
  const action = typeof body.action === 'string' ? BY_KEY.get(body.action) : null;
  if (!action) return fail('Claude cannot do that from the dashboard. Please ask in a chat.');
  const r = action.validate(body.target, body.inputs, snaps, ctx);
  if (!r.ok) return r;
  return {
    ok: true, action: action.key, target: r.target, inputs: r.inputs, facts: r.facts,
    title: action.title(r.facts, r.inputs), summary: action.summary(r.facts, r.inputs), targetKey: action.targetKey(r.target),
  };
}

const snapKeysFor = (key) => (BY_KEY.get(key) ? [...BY_KEY.get(key).snapKeys] : []);

module.exports = {
  ACTIONS, TICK_LINES, TICK_LINE_KEYS, NOTE_MAX, EMAIL_MAX, DATE_DAYS_AHEAD,
  getAction: (key) => BY_KEY.get(key) || null,
  snapKeysFor, publicRegistry, checkRequest,
  // helpers, exported for tests
  _internal: { checkField, checkObject, clean, fmtDay, fmtMonth, todayIST },
};
