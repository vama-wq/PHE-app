// Cron → next run, in India time (Asia/Kolkata, UTC+5:30 all year, no daylight saving).
//
// The agents' timers are standard 5-part cron strings, written in the Mac's local time (IST):
//   "m h * * *"      every day            e.g. "10 11,17 * * *" → 11:10 am and 5:10 pm
//   "m h * * 1-5"    weekdays             e.g. "30 11 * * 1-5"
//   "m h * * 1,3,5"  some days            e.g. "30 17 * * 1,3,5"
//   "m h,h * * *"    several times a day
// Lists (a,b), ranges (a-b), steps (*/n, a-b/n) and day / month names (mon, jan) also work.
//
//   nextRun('10 11,17 * * *')            → Date of the next run after now
//   prevRun(expr, at)                    → Date of the last scheduled run at or before `at`
//   runsBetween(expr, from, to)          → every scheduled run in (from, to]
//   daysPerWeek(expr)                    → 7 for every day, 5 for weekdays, 3 for Mon/Wed/Fri…
//   describeCron(expr)                   → "Every day at 11:10 am and 5:10 pm" (fallback wording)
//   fmtClock(date) / fmtWhen(date, now)  → "5:10 pm" / "today at 5:10 pm", "tomorrow at 11 am", "Mon 4 Jan at 11:45 am"
//
// Every function returns null for a missing or unreadable cron, never a made-up time.

const IST_MS = 330 * 60000;            // +5:30
const DAY_MS = 864e5;
const SEARCH_DAYS = 400;               // far enough for any yearly pattern

const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const FIELDS = [
  { key: 'minute', min: 0, max: 59 },
  { key: 'hour', min: 0, max: 23 },
  { key: 'dom', min: 1, max: 31 },
  { key: 'month', min: 1, max: 12, names: MONTH_NAMES },
  { key: 'dow', min: 0, max: 7, names: DOW_NAMES },     // 0 and 7 are both Sunday
];

function readValue(text, field) {
  const t = String(text).toLowerCase();
  if (field.names && t in field.names) return field.names[t];
  if (!/^\d+$/.test(t)) return NaN;
  return Number(t);
}

function parseField(text, field) {
  if (text === '*' || text === '?') {
    const values = [];
    for (let v = field.min; v <= field.max; v += 1) values.push(v);
    return { any: true, values: field.key === 'dow' ? [0, 1, 2, 3, 4, 5, 6] : values };
  }
  const out = new Set();
  for (const part of text.split(',')) {
    const m = part.match(/^(?:(\*)|([a-z0-9]+)(?:-([a-z0-9]+))?)(?:\/(\d+))?$/i);
    if (!m) return null;
    let lo; let hi;
    if (m[1]) { lo = field.min; hi = field.max; } else {
      lo = readValue(m[2], field);
      hi = m[3] !== undefined ? readValue(m[3], field) : (m[4] ? field.max : lo);
    }
    const step = m[4] ? Number(m[4]) : 1;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(step > 0)) return null;
    if (lo < field.min || hi > field.max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(field.key === 'dow' && v === 7 ? 0 : v);
  }
  return { any: false, values: [...out].sort((a, b) => a - b) };
}

/** '30 11 * * 1-5' → { minute, hour, dom, month, dow } (each { any, values }) or null when it can't be read. */
export function parseCron(expr) {
  if (!expr || typeof expr !== 'string') return null;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const out = {};
  for (let i = 0; i < 5; i += 1) {
    const f = parseField(parts[i], FIELDS[i]);
    if (!f || !f.values.length) return null;
    out[FIELDS[i].key] = f;
  }
  return out;
}

const asParsed = (expr) => (expr && typeof expr === 'object' && expr.minute ? expr : parseCron(expr));

// `day` is a Date at 00:00 UTC whose UTC calendar date is the IST calendar date being tested.
function dayMatches(p, day) {
  if (!p.month.values.includes(day.getUTCMonth() + 1)) return false;
  const domOk = p.dom.values.includes(day.getUTCDate());
  const dowOk = p.dow.values.includes(day.getUTCDay());
  // Standard cron: when both day fields are limited, either one is enough.
  if (!p.dom.any && !p.dow.any) return domOk || dowOk;
  if (!p.dom.any) return domOk;
  if (!p.dow.any) return dowOk;
  return true;
}

const istMidnight = (ms) => {
  const wall = new Date(ms + IST_MS);
  return Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
};
// IST wall-clock day + hour + minute → the real moment.
const momentOf = (dayUtcMs, h, m) => dayUtcMs + h * 3600000 + m * 60000 - IST_MS;

const toMs = (d) => (d instanceof Date ? d.getTime() : (d === undefined ? Date.now() : new Date(d).getTime()));

/** The next scheduled run strictly after `from` (default now), or null. */
export function nextRun(expr, from) {
  const p = asParsed(expr);
  const fromMs = toMs(from);
  if (!p || !Number.isFinite(fromMs)) return null;
  const start = istMidnight(fromMs);
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const day = start + i * DAY_MS;
    if (!dayMatches(p, new Date(day))) continue;
    for (const h of p.hour.values) {
      for (const m of p.minute.values) {
        const t = momentOf(day, h, m);
        if (t > fromMs) return new Date(t);
      }
    }
  }
  return null;
}

/** The last scheduled run at or before `at` (default now), or null. */
export function prevRun(expr, at) {
  const p = asParsed(expr);
  const atMs = toMs(at);
  if (!p || !Number.isFinite(atMs)) return null;
  const start = istMidnight(atMs);
  const hours = [...p.hour.values].reverse();
  const minutes = [...p.minute.values].reverse();
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const day = start - i * DAY_MS;
    if (!dayMatches(p, new Date(day))) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const t = momentOf(day, h, m);
        if (t <= atMs) return new Date(t);
      }
    }
  }
  return null;
}

/** Every scheduled run after `from` and up to `to` (inclusive), oldest first, at most `limit`. */
export function runsBetween(expr, from, to, limit = 100) {
  const p = asParsed(expr);
  const out = [];
  let t = from;
  const toMsV = toMs(to);
  if (!p || !Number.isFinite(toMsV)) return out;
  while (out.length < limit) {
    const n = nextRun(p, t);
    if (!n || n.getTime() > toMsV) break;
    out.push(n);
    t = n;
  }
  return out;
}

/** How many days a week it runs (7 = every day). null when it runs by date of the month instead. */
export function daysPerWeek(expr) {
  const p = asParsed(expr);
  if (!p) return null;
  if (!p.dom.any || !p.month.any) return null;
  return new Set(p.dow.values).size;
}

// ── Words ───────────────────────────────────────────────────────────────────

/** 17, 10 → '5:10 pm'; 12, 0 → '12 pm'; 11, 0 → '11 am'. */
export function clockWords(h, m) {
  const suffix = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`;
}

/** A Date → '5:10 pm' in India time. */
export function fmtClock(date) {
  if (!date) return '';
  const wall = new Date(toMs(date) + IST_MS);
  return clockWords(wall.getUTCHours(), wall.getUTCMinutes());
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** IST calendar days from `now` to `date` (0 = today, 1 = tomorrow, -1 = yesterday). */
export function istDaysFromNow(date, now = Date.now()) {
  return Math.round((istMidnight(toMs(date)) - istMidnight(toMs(now))) / DAY_MS);
}

/** 'today at 5:10 pm' | 'tomorrow at 11 am' | 'yesterday at 6:30 pm' | 'Mon 4 Jan at 11:45 am'. */
export function fmtWhen(date, now = Date.now()) {
  if (!date) return '';
  const days = istDaysFromNow(date, now);
  const clock = fmtClock(date);
  if (days === 0) return `today at ${clock}`;
  if (days === 1) return `tomorrow at ${clock}`;
  if (days === -1) return `yesterday at ${clock}`;
  const wall = new Date(toMs(date) + IST_MS);
  return `${WEEKDAY[wall.getUTCDay()]} ${wall.getUTCDate()} ${MONTH[wall.getUTCMonth()]} at ${clock}`;
}

const DAY_LONG = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const joinWords = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/**
 * Plain wording for a cron, used only when the snapshot has no schedule_human:
 * "Every day at 11:10 am and 5:10 pm", "Weekdays (Mon–Fri) at 11:30 am", "Mon, Wed, Fri at 5:30 pm".
 */
export function describeCron(expr) {
  const p = asParsed(expr);
  if (!p) return null;
  const times = [];
  for (const h of p.hour.values) for (const m of p.minute.values) times.push(clockWords(h, m));
  const when = times.length > 6 ? `${times.length} times a day` : `at ${joinWords(times)}`;
  if (!p.dom.any || !p.month.any) return `On set dates, ${when}`;
  const days = [...new Set(p.dow.values)].sort((a, b) => a - b);
  const key = days.join(',');
  let dayWords;
  if (days.length === 7) dayWords = 'Every day';
  else if (key === '1,2,3,4,5') dayWords = 'Weekdays (Mon–Fri)';
  else if (key === '1,2,3,4,5,6') dayWords = 'Mon–Sat';
  else if (days.length === 1) dayWords = DAY_LONG[days[0]];
  else dayWords = days.map((d) => WEEKDAY[d]).join(', ');
  return `${dayWords} ${when}`;
}
