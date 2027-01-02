const Anthropic = require('@anthropic-ai/sdk');
const { MODEL } = require('./invoiceReader');
const { matchEmployees, matchKey } = require('./esslParser');

// ══ Attendance remarks copy (owner, 2 Jan 2027) ══════════════════════════════
// "after the original is added, add another upload with the remarks so that
// you can read and make the changes accordingly". The month's payroll is made
// from the ESSL report as printed by the machine; accounts then types the
// reasons into the Remarks column (in Word — so the app's ESSL reader can't
// read that copy) and uploads it here. readRemarks() reads every remarked row;
// proposeFromRemarks() turns each into a change of that worker's present /
// absent days, to be ticked and applied. Nothing here writes to the database.

let _client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const str = { type: ['string', 'null'] };

const TOOL = {
  name: 'attendance_remarks',
  description: 'Every row of this attendance report that has a remark, and what the remark means for that day.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      readable: { type: 'boolean', description: 'false when this is not an ESSL daily attendance report or cannot be read' },
      period_from: { ...str, description: 'first date of the report, YYYY-MM-DD' },
      period_to: { ...str, description: 'last date of the report, YYYY-MM-DD' },
      rows: {
        type: 'array',
        description: 'One entry per worker per day that a remark is about. A remark written for the whole day (e.g. "Power off… mam gave permission to go home" on any row) becomes one entry for EVERY worker whose row that day it changes (everyone who came and left early), each with the same remark.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD' },
            code: { ...str, description: 'the E. Code printed on the row' },
            name: { type: 'string', description: 'the name printed on the row, exactly as printed' },
            in_time: str,
            out_time: str,
            status_printed: { type: 'string', description: 'the Status as printed, e.g. "Present", "½Present", "Absent", "Absent (No OutPunch)", "WeeklyOff (No OutPunch)", "WeeklyOff Present"' },
            remark: { type: 'string', description: 'the remark exactly as written (for a whole-day remark, the remark as written on the row it sits on)' },
            meaning: { type: 'string', description: 'what the remark says, in short plain English (e.g. "forgot to punch out at 8:30 pm", "at the exhibition", "power cut — sent home at 1 pm with permission")' },
            whole_day_remark: { type: 'boolean', description: 'true when the remark was written for everyone that day rather than for this worker' },
            decision: { type: 'string', enum: ['full_day', 'half_day', 'absent', 'no_change'], description: 'what the day should count as' },
            note: { ...str, description: 'for no_change: what the owner should look at (e.g. overtime asked, a worker not named on the device); else null' },
          },
          required: ['date', 'code', 'name', 'in_time', 'out_time', 'status_printed', 'remark', 'meaning', 'whole_day_remark', 'decision', 'note'],
        },
      },
      no_out_punch_without_remark: {
        type: 'array',
        description: 'Rows printed "Absent (No OutPunch)" or "WeeklyOff (No OutPunch)" that have NO remark (the worker came, but nothing says why there is no out punch).',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { date: { type: 'string' }, code: str, name: { type: 'string' }, in_time: str, status_printed: { type: 'string' } },
          required: ['date', 'code', 'name', 'in_time', 'status_printed'],
        },
      },
      notes: { type: 'string', description: 'anything else the owner should check' },
    },
    required: ['readable', 'period_from', 'period_to', 'rows', 'no_out_punch_without_remark', 'notes'],
  },
};

const PROMPT = (month) => `This is our factory's ESSL "Daily Attendance Report" for ${month}, exported from the attendance machine. Our accounts person has typed remarks into the Remarks column to explain days the machine got wrong. The machine's counts are already in the payroll; read the remarks so the payroll can be corrected.

For every row with a remark, give what the day should count as:
- Forgot to punch out / in, "punching missing", "punch rahi gyu", "panch krvu bhuli gya" (Gujarati/Hindi in English letters: forgot to punch) → full_day: the worker was at work.
- Out on company work — exhibition, another site or supplier ("Rakhiyal brazing"), a trip ("Goto umargam vapi"), a hospital visit written as the reason for the missing punch → full_day.
- Went home early at a time after roughly half the day ("Goto home 2 pm") → half_day.
- A remark for the whole day — e.g. "Power off… mam gave permission to go home" — applies to everyone who came that day and left early: one entry per such worker (whole_day_remark true), full_day. It does NOT apply to anyone who did not come at all that day.
- A remark that is not about the day's attendance — "Doing overtime", "If 32 is Pankaj then he was present from 15 Dec", a question or a name for an unnamed code → no_change, and say in note what the owner should look at.
- A remark that says the worker really was absent / on leave → absent.
- When the remark is unclear, choose no_change and say why in note. Never guess.
Rows already counted the way the remark says (e.g. "Present" with remark "exhibition") are still listed, with the decision the remark gives.

Also list every row printed "Absent (No OutPunch)" or "WeeklyOff (No OutPunch)" that has NO remark.

Read dates from the "Attendance Date" heading above each table — a day's table can continue onto the next page. Call attendance_remarks once.`;

async function readRemarks({ buffer, mimetype, month }) {
  const client = getClient();
  if (!client) return { readable: false, notes: 'Reading the remarks is not set up on the server (no API key).' };
  const type = String(mimetype || '').toLowerCase();
  if (type !== 'application/pdf' && !IMAGE_TYPES.includes(type)) {
    return { readable: false, notes: 'Upload the remarks copy as a PDF (save the Word file as PDF).' };
  }
  const data = buffer.toString('base64');
  const doc = type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: type, data } };
  const resp = await client.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    thinking: { type: 'adaptive' },
    tools: [TOOL],
    messages: [{ role: 'user', content: [doc, { type: 'text', text: PROMPT(month) }] }],
  }).finalMessage();
  const call = (resp.content || []).find(c => c.type === 'tool_use' && c.name === TOOL.name);
  if (!call) return { readable: false, notes: 'The remarks copy could not be read — upload it again as a PDF.' };
  const out = call.input || {};
  out.rows = Array.isArray(out.rows) ? out.rows : [];
  out.no_out_punch_without_remark = Array.isArray(out.no_out_punch_without_remark) ? out.no_out_punch_without_remark : [];
  out.model = MODEL;
  return out;
}

// ── The proposal ─────────────────────────────────────────────────────────────
// The machine's count of a day, the way the ESSL reader counted it
// (lib/esslParser.js): Present / WeeklyOff Present = 1 present; ½Present =
// half present, not absent; Absent / Absent (No OutPunch) = 1 absent — except
// on a Sunday or a paid holiday, which are never absences; bare WeeklyOff and
// "WeeklyOff (No OutPunch)" (a Saturday with only an in punch) = neither.
function machineCount(status, offDay) {
  const s = String(status || '');
  if (/Present/i.test(s)) return /½|half/i.test(s) ? { p: 0.5, a: 0 } : { p: 1, a: 0 };
  if (/Week(?:ly)?\s*Off|Holiday|Leave/i.test(s)) return { p: 0, a: 0 };
  if (/Absent/i.test(s)) return offDay ? { p: 0, a: 0 } : { p: 0, a: 1 };
  return null;
}
function targetCount(decision, offDay) {
  if (decision === 'full_day') return { p: 1, a: 0 };
  if (decision === 'half_day') return { p: 0.5, a: 0 };
  if (decision === 'absent') return offDay ? { p: 0, a: 0 } : { p: 0, a: 1 };
  return null;
}
const dayLabel = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const DECISION_TEXT = { full_day: 'full day', half_day: 'half day', absent: 'absent', no_change: 'no change' };

// lines: the run's lines [{ id, employee_id, name, worker_group, present_days, absent_days }]
// holidays: paid holiday dates 'YYYY-MM-DD'; appliedKeys: Set of `${date}|${employee_id}` already applied
function proposeFromRemarks({ read, lines, holidays = [], month, appliedKeys = new Set() }) {
  const hol = new Set(holidays);
  const byKey = new Map();
  for (const r of read.rows || []) {
    const k = matchKey(r.name);
    if (k && !byKey.has(k)) byKey.set(k, { display: r.name });
  }
  const { matched } = matchEmployees(byKey, lines.map(l => ({ id: l.employee_id, name: l.name })));
  const empOfKey = new Map();
  for (const [empId, agg] of matched) empOfKey.set(matchKey(agg.display), empId);
  const lineOf = new Map(lines.map(l => [l.employee_id, l]));

  const days = [];   // one per remarked row
  const info = [];   // rows that change nothing, for the owner to see
  const seen = new Set();
  for (const r of read.rows || []) {
    const date = String(r.date || '').slice(0, 10);
    const empId = empOfKey.get(matchKey(r.name));
    const line = empId ? lineOf.get(empId) : null;
    const base = { date, day: dayLabel(date), name_printed: r.name, code: r.code || null, status_printed: r.status_printed,
      in_time: r.in_time || null, out_time: r.out_time || null, remark: r.remark, meaning: r.meaning,
      decision: r.decision, decision_text: DECISION_TEXT[r.decision] || r.decision, whole_day: !!r.whole_day_remark };
    if (!line) {
      info.push({ ...base, why: `${r.name}${r.code ? ` (code ${r.code})` : ''} is not in this month's payroll${r.note ? ` — ${r.note}` : ''}` });
      continue;
    }
    const key = `${date}|${line.employee_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (month && !date.startsWith(month)) { info.push({ ...base, worker: line.name, why: `${date} is not in ${month}` }); continue; }
    if (appliedKeys.has(key)) { info.push({ ...base, worker: line.name, why: 'already applied from an earlier remarks copy' }); continue; }
    const off = new Date(`${date}T00:00:00Z`).getUTCDay() === 0 || hol.has(date);
    const was = machineCount(r.status_printed, off);
    const to = targetCount(r.decision, off);
    if (r.decision === 'no_change' || !to) {
      info.push({ ...base, worker: line.name, why: r.note || 'the remark does not change the day' });
      continue;
    }
    if (!was) { info.push({ ...base, worker: line.name, why: `could not tell how the machine counted "${r.status_printed}" — change it by hand` }); continue; }
    const dp = to.p - was.p, da = to.a - was.a;
    if (!dp && !da) {
      info.push({ ...base, worker: line.name, why: `already counted as ${DECISION_TEXT[r.decision]} — nothing to change` });
      continue;
    }
    days.push({ ...base, key, line_id: line.id, employee_id: line.employee_id, worker: line.name, worker_group: line.worker_group,
      present_change: dp, absent_change: da });
  }

  // Per worker: the day changes added up onto the line as it stands.
  const workers = new Map();
  for (const d of days) {
    const l = lineOf.get(d.employee_id);
    if (!workers.has(d.employee_id)) {
      workers.set(d.employee_id, { line_id: l.id, employee_id: l.employee_id, name: l.name, worker_group: l.worker_group,
        present_now: Number(l.present_days) || 0, absent_now: Number(l.absent_days) || 0, days: [] });
    }
    workers.get(d.employee_id).days.push(d);
  }
  const out = [...workers.values()].map(w => {
    const p = w.days.reduce((a, d) => a + d.present_change, 0), a = w.days.reduce((x, d) => x + d.absent_change, 0);
    return { ...w, present_new: Math.max(0, w.present_now + p), absent_new: Math.max(0, w.absent_now + a) };
  }).sort((x, y) => x.name.localeCompare(y.name));

  const unexplained = (read.no_out_punch_without_remark || []).map(r => {
    const empId = empOfKey.get(matchKey(r.name)) || (lines.find(l => {
      const a = matchKey(l.name), b = matchKey(r.name);
      return a && b && (a === b || a.startsWith(b) || b.startsWith(a));
    }) || {}).employee_id;
    const l = empId ? lineOf.get(empId) : null;
    return { date: String(r.date || '').slice(0, 10), day: dayLabel(String(r.date || '').slice(0, 10)), name_printed: r.name,
      worker: l?.name || null, in_time: r.in_time || null, status_printed: r.status_printed };
  }).filter(u => u.worker);   // only workers in this payroll
  return { workers: out, info, unexplained };
}

// The text added to a worker's Remarks box when the changes are applied.
function remarkText(days) {
  return 'Remarks copy: ' + days.map(d => `${d.day} ${d.meaning || d.remark} → ${d.decision_text}`).join('; ');
}

module.exports = { readRemarks, proposeFromRemarks, remarkText, machineCount, targetCount, TOOL };
