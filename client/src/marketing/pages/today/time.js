// Time helpers for the Today page. Everything is India time (Asia/Kolkata, UTC+5:30, no
// daylight saving), which is also the Mac's clock, so agent cron times read as IST.
import { toDate } from '../../ui';

const TZ = 'Asia/Kolkata';
const IST_MS = 330 * 60000;
const BARE_IST = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Any time value → Date. Also reads the agents' bare India-time strings
 * ("2026-12-31 12:06", "2026-12-31T10:30") that carry no zone.
 */
export function toTime(value) {
  if (typeof value === 'string') {
    const m = value.match(BARE_IST);
    if (m) {
      const [, y, mo, d, h, mi, s] = m.map(Number);
      return new Date(Date.UTC(y, mo - 1, d, h, mi, s || 0) - IST_MS);
    }
  }
  return toDate(value);
}

/** True when the value is a plain calendar day ("2026-12-29") with no time of day. */
export const isDayOnly = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** The India calendar day ('YYYY-MM-DD') of a time value, or null. */
export function istDay(value) {
  if (isDayOnly(value)) return value;
  const d = toTime(value);
  return d ? d.toLocaleDateString('en-CA', { timeZone: TZ }) : null;
}

/** 'YYYY-MM-DD' plus n days. */
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Whole days from a to b ('YYYY-MM-DD'); positive when b is later. */
export function daysBetween(a, b) {
  const n = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
  return Math.round(n(b) - n(a));
}

/** '2:30 pm' in India time. */
export function fmtTime(value) {
  const d = toTime(value);
  if (!d) return '';
  return d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).replace(' ', '\u00a0');
}

/** The hour (0–23) in India now. */
export const istHour = (now = Date.now()) => Number(new Date(now).toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }));

/** 'Thursday, 31 December 2026'. */
export const fmtLongDate = (now = Date.now()) => new Date(now).toLocaleDateString('en-GB', {
  timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});

/** 'Today', 'Tomorrow', 'Yesterday' or 'Mon 4 Jan' for a day relative to `today`. */
export function dayWord(ymd, today) {
  if (!ymd) return '';
  const diff = daysBetween(today, ymd);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 6, 30)).toLocaleDateString('en-GB', {
    timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short',
  });
}

/** dayWord for the middle of a sentence: 'today', 'tomorrow', 'yesterday' or 'Mon 4 Jan'. */
export function dayInline(ymd, today) {
  const w = dayWord(ymd, today);
  return w === 'Today' || w === 'Tomorrow' || w === 'Yesterday' ? w.toLowerCase() : w;
}

/** For the middle of a sentence: 'today', 'tomorrow', 'yesterday' or 'on Mon 4 Jan'. */
export function onDay(ymd, today) {
  const w = dayWord(ymd, today);
  if (w === 'Today' || w === 'Tomorrow' || w === 'Yesterday') return w.toLowerCase();
  return w ? `on ${w}` : '';
}

/** '30 Dec – 5 Jan' (or one day '11 Jan'). Adds the year when it is not this year. */
export function fmtRange(from, to, today) {
  const yearOf = (s) => s && s.slice(0, 4);
  const short = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    const opts = { timeZone: TZ, day: 'numeric', month: 'short' };
    if (yearOf(s) !== yearOf(today)) opts.year = 'numeric';
    return new Date(Date.UTC(y, m - 1, d, 6, 30)).toLocaleDateString('en-GB', opts);
  };
  if (!from) return '';
  if (!to || to === from) return short(from);
  return `${short(from)} – ${short(to)}`;
}

// ── Cron ────────────────────────────────────────────────────────────────────
// Standard 5-field cron ("min hour day-of-month month day-of-week"), read as India time.
// Supports *, numbers, a-b ranges, lists and /step. Day of week 0 or 7 = Sunday.

function parseField(text, lo, hi) {
  if (text === '*') return null;                 // any value
  const out = new Set();
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText ? Number(stepText) : 1;
    let a; let b;
    if (range === '*') { a = lo; b = hi; } else if (range.includes('-')) { [a, b] = range.split('-').map(Number); } else {
      a = Number(range); b = stepText ? hi : a;
    }
    if (![a, b, step].every(Number.isFinite) || step < 1) return undefined;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** Parse a cron string, or null when it is missing or not understood. */
export function parseCron(expr) {
  if (!expr || typeof expr !== 'string') return null;
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = parseField(f[0], 0, 59);
  const hour = parseField(f[1], 0, 23);
  const dom = parseField(f[2], 1, 31);
  const mon = parseField(f[3], 1, 12);
  let dow = parseField(f[4], 0, 7);
  if ([min, hour, dom, mon, dow].includes(undefined)) return null;
  if (dow && dow.has(7)) { dow = new Set(dow); dow.add(0); }
  const list = (set, lo, hi) => (set ? [...set].filter((v) => v >= lo && v <= hi).sort((x, y) => x - y)
    : Array.from({ length: hi - lo + 1 }, (_, i) => lo + i));
  return { minutes: list(min, 0, 59), hours: list(hour, 0, 23), dom, mon, dow };
}

function dayMatches(c, y, m, d) {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (c.mon && !c.mon.has(m)) return false;
  if (c.dom && c.dow) return c.dom.has(d) || c.dow.has(wd);   // cron rule: either one
  if (c.dom) return c.dom.has(d);
  if (c.dow) return c.dow.has(wd);
  return true;
}

function search(expr, from, dir) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  if (!c) return null;
  const wall = new Date(from + IST_MS);           // India wall clock, read with getUTC*
  const hours = dir > 0 ? c.hours : [...c.hours].reverse();
  const minutes = dir > 0 ? c.minutes : [...c.minutes].reverse();
  for (let i = 0; i <= 400; i++) {
    const day = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + dir * i));
    const y = day.getUTCFullYear(); const m = day.getUTCMonth() + 1; const d = day.getUTCDate();
    if (!dayMatches(c, y, m, d)) continue;
    for (const h of hours) {
      for (const mi of minutes) {
        const t = Date.UTC(y, m - 1, d, h, mi) - IST_MS;
        if (dir > 0 ? t > from : t <= from) return new Date(t);
      }
    }
  }
  return null;
}

/** The next time this cron fires after `from` (ms), or null. */
export const nextRun = (expr, from = Date.now()) => search(expr, from, 1);
/** The last time this cron fired at or before `from` (ms), or null. */
export const prevRun = (expr, from = Date.now()) => search(expr, from, -1);
