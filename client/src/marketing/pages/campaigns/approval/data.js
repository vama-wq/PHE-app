// "Waiting for your OK" (MARKETING_CAMPAIGN_MONTHS.md): pure helpers, no React and no server calls.
//   - campaigns drafted for her OK: snapshot key 'campaign_proposals' (from the Mac)
//   - each approved campaign's month of emails: GET /api/marketing/campaign-months (+ /:key for one month)
// Everything is read leniently (the Mac and the server are written separately): unknown or missing
// fields give "not available yet", never an invented number.

const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** India calendar day ('YYYY-MM-DD') of an ISO time or a plain day. */
export function istDay(value) {
  if (!value) return null;
  if (DAY_RE.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// ── Names ────────────────────────────────────────────────────────────────────

// Short names of the campaigns drafted on 29 Dec (the design's own words), used when the Mac sends none.
const SHORT = {
  'kk-star': 'Stall ★',
  'israel-after': 'Israel after the trip',
  'kk-general': 'Stall general',
  'gulf-trip': 'Gulf visit',
  'pharma-lab': 'Pharma & Lab',
  'africa-partners': 'Africa partners',
  vietnam: 'Vietnam',
};

/** A short campaign name for titles: short_name, the known short name, or the name up to its first ':' / ' — '. */
export function shortName(c) {
  const key = str(c?.key || c?.campaign);
  if (str(c?.short_name)) return str(c.short_name);
  if (SHORT[key]) return SHORT[key];
  const name = str(c?.name);
  if (!name) return key || 'Campaign';
  const cut = name.split(/\s+[—–-]\s+|:\s/)[0].trim();
  return cut.length >= 3 ? cut : name;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2027-01' → 'January' (this year) or 'January 2028'. */
export function monthName(ym, today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) {
  const m = /^(\d{4})-(\d{2})/.exec(str(ym));
  if (!m) return str(ym) || 'this month';
  const name = MONTHS[Number(m[2]) - 1] || m[2];
  return m[1] === String(today).slice(0, 4) ? name : `${name} ${m[1]}`;
}
/** '2027-01' → 'January 2027' (always with the year: month titles read the same everywhere). */
export function monthYear(ym) {
  const m = /^(\d{4})-(\d{2})/.exec(str(ym));
  if (!m) return str(ym) || 'this month';
  return `${MONTHS[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

export const CHANNEL_WORDS = {
  email: 'Email', whatsapp: 'WhatsApp', wa: 'WhatsApp', 'email+whatsapp': 'Email and WhatsApp', call: 'Phone call',
  linkedin: 'LinkedIn', visit: 'Visit',
};
export const channelWords = (ch) => CHANNEL_WORDS[str(ch).toLowerCase()]
  || str(ch).split(/[+,/]/).map((c) => CHANNEL_WORDS[c.trim().toLowerCase()] || c.trim()).filter(Boolean).join(' and ') || 'Not recorded';

/** 'Met at **stall**' → { text: 'Met at stall', bold: ['stall'] } (the approval page marks bold with **). */
export function starBold(text) {
  const bold = [];
  const out = str(text).replace(/\*\*([^*\n]+?)\*\*/g, (_, p) => { bold.push(p); return p; });
  return { text: out, bold };
}

// ── Campaign proposals (snapshot 'campaign_proposals') ───────────────────────

export const PROPOSAL_STATUS = {
  proposed: { name: 'Waiting for your OK', tone: 'solidRed' },
  approved: { name: 'Approved', tone: 'green' },
  not_now: { name: 'Not now', tone: 'gray' },
};
const normStatus = (s) => {
  const v = str(s).toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'approved' || v === 'live' || v === 'running') return 'approved';
  if (v === 'not_now' || v === 'declined' || v === 'later') return 'not_now';
  return 'proposed';
};

function normList(l) {
  if (typeof l === 'string') return { segment: l, label: '', people: null, withEmail: null };
  const o = obj(l);
  if (!o) return null;
  return {
    segment: str(first(o.segment, o.key, o.list, o.code)),
    label: str(first(o.label, o.name)),
    people: num(first(o.people, o.n, o.count, o.total)),
    withEmail: num(first(o.with_email, o.email, o.emails)),
    note: str(o.note),
  };
}

function normTouch(t, i) {
  const o = obj(t) || {};
  const body = first(o.text, o.email_text, o.email_body, o.body, o.body_text);
  return {
    n: num(first(o.n, o.touch, o.number)) ?? i + 1,
    channel: str(o.channel).toLowerCase(),
    date: DAY_RE.test(str(o.date)) ? str(o.date) : null,
    when: str(first(o.date_rule, o.when, o.rule, o.weekday)),
    sendTime: str(o.send_time),
    subject: str(o.subject),
    purpose: str(first(o.purpose, o.what)),
    photo: Array.isArray(o.photo) ? o.photo.map(str).filter(Boolean).join(', ')
      : str(typeof o.photo === 'object' && o.photo ? o.photo.file : o.photo),
    text: body ? String(body) : '',
    bold: arr(o.bold).map(str).filter(Boolean),
    waText: str(first(o.whatsapp_text, o.wa_text)),
  };
}

const blockerText = (b) => (typeof b === 'string' ? b : str(first(b?.text, b?.why, b?.message, b?.reason)));

/** Snapshot data → [{ key, n, name, short, status, lists, people, withEmail, goal, window, touches, … }] in campaign order. */
export function normProposals(data) {
  const d = obj(data);
  const src = Array.isArray(data) ? data : arr(d?.campaigns || d?.proposals || d?.items);
  const pageUrl = str(first(d?.approval_url, d?.approval_page_url));
  const out = src.map((c, i) => {
    const o = obj(c) || {};
    const lists = arr(o.lists).map(normList).filter(Boolean);
    const touches = arr(o.touches).map(normTouch).sort((a, b) => a.n - b.n);
    const sum = (k) => (lists.length && lists.every((l) => l[k] !== null) ? lists.reduce((s, l) => s + l[k], 0) : null);
    const w = obj(o.window) || {};
    const dated = touches.map((t) => t.date).filter(Boolean).sort();
    return {
      key: str(first(o.key, o.campaign)),
      n: num(first(o.n, o.order)) ?? i + 1,
      name: str(o.name) || str(o.key),
      short: shortName(o),
      status: normStatus(o.status),
      approvedOn: first(o.approved_on, o.approved_at) || null,
      decidedOn: first(o.not_now_on, o.decided_on, o.status_at) || null,
      lists,
      people: num(first(o.people, o.people_count)) ?? sum('people'),
      withEmail: num(first(o.with_email, o.people_with_email)) ?? sum('withEmail'),
      goal: str(o.goal),
      window: {
        from: DAY_RE.test(str(first(w.from, o.window_from, o.from))) ? str(first(w.from, o.window_from, o.from)) : dated[0] || null,
        to: DAY_RE.test(str(first(w.to, o.window_to, o.to))) ? str(first(w.to, o.window_to, o.to)) : dated[dated.length - 1] || null,
        text: str(first(w.text, typeof o.window === 'string' ? o.window : '', o.window_text)),
      },
      touches,
      firstEmails: num(first(o.first_emails, o.new_emails)),
      audience: str(o.audience),
      listsMissing: arr(o.lists_missing).map((l) => (typeof l === 'string' ? { segment: l, name: '', why: '' }
        : { segment: str(l?.segment), name: str(first(l?.name, l?.label)), why: str(l?.why) })).filter((l) => l.segment || l.name),
      blockers: arr(o.blockers).map(blockerText).filter(Boolean),
      source: str(o.source),
      approvalUrl: /^https:\/\//i.test(str(first(o.approval_url, pageUrl))) ? str(first(o.approval_url, pageUrl)) : '',
      request: obj(o.request),
    };
  }).filter((c) => c.key);
  return out.sort((a, b) => a.n - b.n);
}

/** The proposals still waiting for her OK. */
export const waitingProposals = (list) => list.filter((c) => c.status === 'proposed');

// ── Campaign months: the list (GET /api/marketing/campaign-months) ──────────

/** API answer → array of month rows (accepts [...], { months }, { items }, { rows }). */
export function monthRows(data) {
  if (Array.isArray(data)) return data.filter((r) => obj(r));
  const d = obj(data);
  return arr(d?.months || d?.items || d?.rows).filter((r) => obj(r));
}

export const monthKeyOf = (m) => str(first(m?.month_key, m?.key));
/** A safe element id for a month or campaign key. */
export const anchorId = (prefix, key) => `${prefix}-${str(key).replace(/[^A-Za-z0-9_-]+/g, '-')}`;

/** Counts of a month, from the list row's counts (or the plan's totals). null = not known. */
export function monthCounts(m) {
  const c = obj(m?.counts) || obj(m?.totals) || obj(m?.plan?.totals) || {};
  return {
    emails: num(first(c.emails, c.items, c.total, c.all, m?.items_count)),
    first: num(first(c.first, c.first_emails, c.new)),
    followup: num(first(c.followup, c.followups, c.follow_ups, c.follow_up)),
    people: num(first(c.people, c.persons, c.recipients)),
    days: num(first(c.send_days, c.days)),
    from: istDay(first(obj(c.days)?.from, c.from, c.first_day, m?.first_day)),
    to: istDay(first(obj(c.days)?.to, c.to, c.last_day, m?.last_day)),
  };
}

/** Items added or changed since her OK (items that dropped out do not count). null when not known. */
export function changedIds(itemHashes, approvedItemHashes) {
  const now = obj(itemHashes);
  const ok = obj(approvedItemHashes);
  if (!now || !ok || !Object.keys(ok).length) return null;
  return Object.keys(now).filter((id) => ok[id] !== now[id]);
}

/**
 * Plain facts about a month row (list row or full detail):
 *   state: 'waiting' | 'changed' (approved before, N emails added/changed since) | 'changes' (she asked for changes) | 'approved'
 *   changed: number or null · needsYou: waiting or changed
 */
export function monthFacts(m) {
  const status = str(m?.status).toLowerCase();
  const ids = changedIds(m?.item_hashes, m?.approved_item_hashes);
  const changed = num(first(m?.changed_since_ok, m?.changed, m?.changed_count, m?.counts?.changed)) ?? (ids ? ids.length : null);
  const okBefore = !!(m?.approved_at || m?.approved_hash) || num(m?.changed_since_ok) !== null;
  // The server works the state out with the same rule as the Mac's scheduler (routes/marketing/campaignMonths.js).
  const given = str(m?.state).toLowerCase();
  let state = 'waiting';
  if (given) state = given === 'changes_requested' ? 'changes' : ['waiting', 'changed', 'approved', 'empty'].includes(given) ? given : 'waiting';
  else if (status === 'changes_requested') state = 'changes';
  else if (okBefore && changed > 0) state = 'changed';
  else if (status === 'approved') state = 'approved';
  return { state, changed, okBefore, needsYou: state === 'waiting' || state === 'changed' };
}

export const MONTH_STATE = {
  waiting: { name: 'Waiting for your OK', tone: 'solidRed', card: 'attention' },
  changed: { name: 'changed since your OK', tone: 'solidRed', card: 'attention' },
  changes: { name: 'Changes asked', tone: 'amber', card: 'warn' },
  approved: { name: 'Approved', tone: 'green', card: 'ok' },
  empty: { name: 'No emails in this month', tone: 'gray', card: 'muted' },
};
export const monthStateName = (f) => (f.state === 'changed'
  ? `${f.changed} ${f.changed === 1 ? 'email' : 'emails'} changed since your OK` : MONTH_STATE[f.state]?.name || 'Waiting for your OK');

/**
 * "<Campaign>: <Month YYYY> emails", the same words on the month card, on Today and in the Mac's month file
 * ("Pharma & Lab: January 2027 emails"). The plan's own title only when the campaign is not known here.
 */
export function monthTitle(m, proposals = []) {
  const key = str(m?.campaign);
  const p = proposals.find((c) => c.key === key);
  if (!p && !SHORT[key] && str(m?.title)) return str(m.title);
  return `${p ? p.short : shortName({ key })}: ${monthYear(m?.month)} emails`;
}

/** What blocks some emails, from a list row: { count, leftOut } (0 / null when not known). */
export function monthBlockers(m) {
  const b = obj(m?.blockers);
  if (b) return { count: num(b.count) || 0, leftOut: num(b.left_out) };
  if (Array.isArray(m?.plan?.blockers)) return { count: m.plan.blockers.length, leftOut: num(m.plan?.totals?.left_out) };
  return { count: 0, leftOut: null };
}

/**
 * Scheduling progress from a list row's results counts, or null. The server sends results_summary:
 * { scheduled, sent, stopped, cancelled, failed, other, total, first_total, first_scheduled, first_sent, …,
 *   followup_total, followup_scheduled, … } (routes/marketing/campaignMonths.js); a nested
 * { first: {…}, followup: {…} } is read too.
 * Emails, not people: the list has no names (monthProgress counts people once the month is open).
 */
export function rowProgress(m) {
  const r = obj(m?.results_summary) || obj(m?.results);
  if (!r || !Object.values(r).some((v) => typeof v === 'number')) return null;
  const f = obj(r.first) || {};
  const c = monthCounts(m);
  const n = (v) => num(v) || 0;
  const fv = (k) => n(first(r[`first_${k}`], f[k]));
  const firstAll = num(first(r.first_total, f.total, c.first));
  return {
    firstTotal: firstAll !== null ? Math.max(0, firstAll - fv('stopped') - fv('cancelled')) : null,
    firstDone: fv('scheduled') + fv('sent'),
    firstSent: fv('sent'),
    stoppedPeople: null,
    stoppedEmails: n(r.stopped) + n(r.cancelled),
    failed: n(r.failed),
    gmailNow: gmailNow(m?.gmail_scheduled_now),
    perPerson: null,
  };
}

/** gmail_scheduled_now as a number (accepts 42 or { count: 42, at }). */
export function gmailNow(v) {
  if (obj(v)) return num(first(v.count, v.n, v.value));
  return num(v);
}

// ── One month in full (GET /api/marketing/campaign-months/:key) ──────────────

/** The API answer → the month row (accepts the row itself, { month: row } or { item: row }). */
export function detailRow(data) {
  const d = obj(data);
  if (!d) return null;
  if (obj(d.month) && (d.month.plan || d.month.month_key)) return d.month;
  if (obj(d.item) && (d.item.plan || d.item.month_key)) return d.item;
  return d;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (ENT[e.toLowerCase()] !== undefined) return ENT[e.toLowerCase()];
  if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16));
  if (/^#/.test(e)) return String.fromCodePoint(parseInt(e.slice(1), 10));
  return m;
});
/** The email's HTML → plain text with line breaks (only when the plan has no text of its own). */
export function htmlToText(html) {
  return decode(str(html)
    .replace(/\r/g, '')
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const l = label.replace(/<[^>]+>/g, '').trim();
      return l && l !== href ? `${l} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
/** Bold phrases of the email's HTML (<b>, <strong>). */
export function htmlBold(html) {
  const out = [];
  const re = /<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(str(html))) !== null) {
    const t = decode(m[2].replace(/<[^>]+>/g, '')).trim();
    if (t) out.push(t);
  }
  return out;
}

/** 't3', 3, 'touch 3', '3' → { key: 't3', n: 3 }; anything else as it is. */
export function touchKey(v) {
  const s = str(v);
  const m = /(\d+)/.exec(s);
  if (m && (/^\d+$/.test(s) || /^t(ouch)?\s*\d+$/i.test(s))) return { key: `t${Number(m[1])}`, n: Number(m[1]) };
  return { key: s || 'email', n: null };
}

const SAFE_THUMB = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
/** A photo URL that is safe to show: an https address or a small base64 picture. '' otherwise. */
export function safeThumb(v) {
  const s = str(v);
  if (/^https:\/\//i.test(s)) return s;
  return SAFE_THUMB.test(s) ? s : '';
}
const baseName = (f) => str(f).split(/[\\/]/).pop();

function normItem(it, i) {
  const o = obj(it) || {};
  const t = touchKey(first(o.touch, o.touch_key, o.step));
  const html = str(o.html);
  const text = str(o.text) ? String(o.text) : htmlToText(html);
  const bold = Array.isArray(o.bold) ? o.bold.map(str).filter(Boolean) : htmlBold(html);
  const ph = obj(o.photo);
  const photoKey = ph ? str(first(ph.sha256, ph.sha, ph.file)) : str(o.photo);
  const kindRaw = str(o.kind).toLowerCase().replace(/[\s_-]+/g, '');
  const kind = kindRaw === 'followup' || kindRaw === 'reply' || (!kindRaw && o.thread_of) ? 'followup' : 'first';
  const pid = num(o.prospect_id);
  const to = str(first(o.to, o.email));
  return {
    id: str(first(o.id, o.item_id)) || `item-${i}`,
    prospectId: pid,
    personKey: pid !== null ? `p${pid}` : to ? `e${to.toLowerCase()}` : `c${str(o.company).toLowerCase()}`,
    company: str(o.company) || 'Company not recorded',
    person: str(first(o.person, o.first_name, o.greeting_name, o.name)),
    to,
    segment: str(o.segment),
    country: str(o.country),
    touch: t.key,
    touchNo: t.n,
    kind,
    threadOf: str(o.thread_of),
    subject: str(o.subject),
    text,
    bold,
    photoKey,
    photoFile: ph ? baseName(ph.file) : baseName(o.photo),
    sendAt: str(first(o.send_at, o.at, o.send_time)),
    day: istDay(first(o.send_at, o.at, o.day)),
    localLabel: str(first(o.local_label, o.local_time)),
  };
}

/** Per-day counts: the plan's own (object or array) or worked out from the items. [{ date, first, followup, total }] */
function perDay(plan, items) {
  const src = first(plan.per_day, plan.by_day, plan.days, plan.per_day_counts);
  const rows = [];
  if (Array.isArray(src)) {
    for (const d of src) {
      const o = obj(d);
      if (!o || !DAY_RE.test(str(first(o.date, o.day)))) continue;
      rows.push({ date: str(first(o.date, o.day)), first: num(first(o.first, o.new)) || 0, followup: num(first(o.followup, o.followups, o.follow_ups)) || 0, total: num(first(o.total, o.emails)) });
    }
  } else if (obj(src)) {
    for (const [date, v] of Object.entries(src)) {
      if (!DAY_RE.test(date)) continue;
      const o = obj(v) || {};
      rows.push({ date, first: num(first(o.first, o.new)) || 0, followup: num(first(o.followup, o.followups, o.follow_ups)) || 0, total: obj(v) ? num(first(o.total, o.emails)) : num(v) });
    }
  }
  if (!rows.length) {
    const by = {};
    for (const it of items) {
      if (!it.day) continue;
      if (!by[it.day]) by[it.day] = { date: it.day, first: 0, followup: 0, total: 0 };
      by[it.day][it.kind] += 1;
      by[it.day].total += 1;
    }
    rows.push(...Object.values(by));
  }
  for (const r of rows) if (r.total === null || r.total === undefined) r.total = r.first + r.followup;
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

const RESULT_STATES = ['scheduled', 'sent', 'stopped', 'cancelled', 'failed', 'redo', 'taking_out'];
/** results JSONB → { byId: { id: { state, at, note } }, gmailNow } (accepts { items: {...} } too). */
export function normResults(results) {
  const r = obj(results) || {};
  const src = obj(r.items) || r;
  const byId = {};
  for (const [id, v] of Object.entries(src)) {
    const o = obj(v);
    if (!o || !o.state) continue;
    let state = str(o.state).toLowerCase();
    // Taken out of Gmail for her "Ask for changes" (it comes back redone), or about to be: not a stop.
    if (state === 'cancelled' && o.redo) state = 'redo';
    else if (state === 'scheduled' && obj(o.take_out)) state = 'taking_out';
    byId[id] = { state: RESULT_STATES.includes(state) ? state : state || 'scheduled', at: o.at || null, note: str(o.note) };
  }
  return { byId, gmailNow: gmailNow(first(r.gmail_scheduled_now, r.gmail_scheduled)),
    checkedAt: first(obj(r.gmail_scheduled_now)?.at, r.gmail_checked_at, r.checked_at, r.updated_at) || null };
}

/**
 * The month in full, ready to show: items, people, touches, per-day counts, photos, results, blockers.
 *   view = monthView(detailRow(apiAnswer), { proposal })
 */
export function monthView(row, { proposal } = {}) {
  const plan = obj(row?.plan) || {};
  const items = arr(plan.items).map(normItem)
    .sort((a, b) => str(a.sendAt).localeCompare(str(b.sendAt)) || (a.touchNo ?? 99) - (b.touchNo ?? 99) || a.company.localeCompare(b.company));
  // The detail answer carries the results column as stored ({ item_id: { state, at, note }, gmail_scheduled_now });
  // the list row only has results_summary (counts).
  const results = normResults(row?.results_by_item || row?.results);
  if (results.gmailNow === null) results.gmailNow = gmailNow(row?.gmail_scheduled_now);
  const ids = Array.isArray(row?.changed_items)
    ? row.changed_items.filter((x) => typeof x === 'string' && x) : changedIds(row?.item_hashes, row?.approved_item_hashes);
  const changedSet = new Set(ids || []);

  // Photos: sha256 → { label, thumb } (PhotoLine shows the thumbnail).
  const photos = {};
  for (const [k, v] of Object.entries(obj(plan.photos) || {})) {
    const o = obj(v);
    const thumb = safeThumb(o ? first(o.thumb, o.data_url, o.src, o.url) : v);
    const file = o ? baseName(first(o.file, o.name)) : '';
    photos[k] = { label: first(o?.label, file, '') || 'Product photo', thumb, ready: true };
  }
  for (const it of items) {
    if (it.photoKey && photos[it.photoKey] && it.photoFile && photos[it.photoKey].label === 'Product photo') photos[it.photoKey].label = it.photoFile;
    if (it.photoKey && !photos[it.photoKey]) photos[it.photoKey] = { label: it.photoFile || 'Product photo', thumb: '', ready: true };
  }

  // People (for the person picker): one row per person, in the order of their first email.
  const people = new Map();
  for (const it of items) {
    if (!people.has(it.personKey)) {
      // PersonPicker shows `person` in bold and `company` after it: the plan names companies, so the company
      // goes first and the address after it (both searchable).
      people.set(it.personKey, {
        row: it.personKey, person: it.person ? `${it.person}, ${it.company}` : it.company, company: it.to || it.country,
        name: it.company, contact: it.person, to: it.to, prospectId: it.prospectId, city: it.country, items: [],
      });
    }
    people.get(it.personKey).items.push(it);
  }

  // Touches, in order; each with its people and days.
  const touches = new Map();
  for (const it of items) {
    if (!touches.has(it.touch)) touches.set(it.touch, { key: it.touch, n: it.touchNo, items: [], kinds: new Set() });
    const t = touches.get(it.touch);
    t.items.push(it);
    t.kinds.add(it.kind);
  }
  const pTouches = proposal?.touches || [];
  const touchList = [...touches.values()].sort((a, b) => (a.n ?? 99) - (b.n ?? 99) || a.key.localeCompare(b.key)).map((t) => {
    const days = t.items.map((i) => i.day).filter(Boolean).sort();
    const subjects = {};
    for (const i of t.items) subjects[i.subject] = (subjects[i.subject] || 0) + 1;
    return {
      key: t.key, n: t.n, items: t.items,
      kind: t.kinds.size === 1 ? [...t.kinds][0] : 'mixed',
      people: new Set(t.items.map((i) => i.personKey)).size,
      from: days[0] || null, to: days[days.length - 1] || null,
      subject: Object.entries(subjects).sort((a, b) => b[1] - a[1])[0]?.[0] || '',
      perDay: perDay({}, t.items),
      proposal: pTouches.find((p) => p.n === t.n) || null,
    };
  });

  const totals = obj(plan.totals) || {};
  const firsts = items.filter((i) => i.kind === 'first');
  // "Touch 5: the flyer … is not in output/ yet (6 emails left out)".
  const blockers = arr(first(plan.blockers, row?.blockers)).map((x) => {
    const t = blockerText(x).replace(/^t\d+:\s*/i, '');
    if (!t) return '';
    const tk = obj(x) && x.touch ? touchKey(x.touch) : null;
    const n = obj(x) ? num(x.items) : null;
    return `${tk?.n ? `Touch ${tk.n}: ` : ''}${t}${n ? ` (${n} ${n === 1 ? 'email' : 'emails'} left out)` : ''}`;
  }).filter(Boolean);
  const notes = arr(plan.notes).map((n) => {
    const tk = obj(n) && n.touch ? touchKey(n.touch) : null;
    const t = blockerText(n).replace(/^t\d+:\s*/i, '');
    return t ? (tk?.n ? `Touch ${tk.n}: ${t}` : t) : '';
  }).filter(Boolean);
  // Touches that are not emails (WhatsApp, calls): shown for information only.
  const wa = arr(first(plan.info_touches, plan.whatsapp, plan.wa_touches, plan.whatsapp_touches)).map((w) => {
    const o = obj(w) || {};
    const tk = touchKey(first(o.touch, o.n));
    return {
      touch: tk.key, n: tk.n,
      channel: str(o.channel),
      count: num(first(o.count, o.people, o.n_people)),
      from: istDay(first(o.from, o.date)), to: istDay(o.to),
      when: str(first(o.when, o.days_text)),
      audience: str(o.audience),
      text: str(o.text),
    };
  }).filter((w) => w.touch);

  return {
    key: monthKeyOf(row),
    campaign: str(row?.campaign),
    month: str(row?.month),
    status: str(row?.status),
    planHash: str(row?.plan_hash),
    items,
    people: [...people.values()],
    touches: touchList,
    perDay: perDay(plan, items),
    photos,
    results,
    changedIds: changedSet,
    changedKnown: ids !== null,
    blockers,
    notes,
    wa,
    leftOut: {
      leftOut: num(totals.left_out) || 0,
      excluded: num(totals.excluded) ?? arr(plan.excluded).length,
      carried: num(totals.carried_to_next_month) ?? arr(plan.carried_to_next_month).length,
      later: num(totals.starting_later) ?? arr(plan.starting_later).length,
    },
    totals: {
      emails: items.length,
      first: firsts.length,
      followup: items.length - firsts.length,
      people: people.size,
      days: perDay(plan, items).length,
    },
    rules: typeof plan.rules === 'string' ? plan.rules : rulesWords(plan.rules) || str(plan.rules_note),
  };
}

/**
 * The plan's rules object (render_month.cjs: { limits: { new_per_day, total_per_day }, campaign_new_per_day,
 * campaign_total_per_day, quiet_days: [day], first_email_times_ist: { country: '10:30' | '11:30–13:00' },
 * followup_times_ist: { country: '14:30' } }) → one short plain paragraph. '' when there is nothing to say.
 */
export function rulesWords(rules) {
  const o = obj(rules);
  if (!o) return '';
  const bits = [];
  const lim = obj(o.limits);
  if (lim && num(lim.new_per_day) && num(lim.total_per_day)) {
    bits.push(`At most ${num(lim.new_per_day)} new first emails and ${num(lim.total_per_day)} emails in total per send day, all campaigns together, the stall ★ campaign included.`);
  }
  const own = [num(o.campaign_new_per_day) ? `${num(o.campaign_new_per_day)} new first emails` : null,
    num(o.campaign_total_per_day) ? `${num(o.campaign_total_per_day)} emails in total` : null].filter(Boolean);
  if (own.length) bits.push(`This campaign: at most ${own.join(' and ')} a day.`);
  const quiet = arr(o.quiet_days).map(str).filter((d) => DAY_RE.test(d));
  if (quiet.length) bits.push(`No emails on ${quiet.map((d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3)}`).join(', ')} (quiet days).`);
  const times = (v) => Object.entries(obj(v) || {}).filter(([, t]) => str(t)).map(([c, t]) => `${str(t)} India time for ${c}`);
  const ft = times(o.first_email_times_ist);
  if (ft.length) bits.push(`First emails go at ${ft.join(', ')} (their mid-morning).`);
  const fu = times(o.followup_times_ist);
  if (fu.length) bits.push(`Follow-ups go at ${fu.join(', ')}; each is written and scheduled the day before.`);
  return bits.join(' ');
}

/** Where one email stands, from the results: { state, at, note } or null (not scheduled yet). */
export const itemResult = (view, it) => view.results.byId[it.id] || null;

/**
 * Scheduling progress from the full month:
 *   firstTotal (first emails still going), firstDone (scheduled or sent), firstSent, followScheduled,
 *   followSent, stoppedPeople, failed, gmailNow, perPerson: [{ row, company, person, state, counts }]
 */
export function monthProgress(view) {
  const res = view.results.byId;
  const stoppedPeople = new Set();
  let firstTotal = 0; let firstDone = 0; let firstSent = 0; let followScheduled = 0; let followSent = 0; let failed = 0;
  for (const it of view.items) {
    const st = res[it.id]?.state;
    if (st === 'stopped' || st === 'cancelled') { stoppedPeople.add(it.personKey); continue; }
    if (st === 'failed') failed += 1;
    if (it.kind === 'first') {
      firstTotal += 1;
      if (st === 'scheduled' || st === 'taking_out' || st === 'sent') firstDone += 1;
      if (st === 'sent') firstSent += 1;
    } else {
      if (st === 'scheduled' || st === 'taking_out') followScheduled += 1;
      if (st === 'sent') followSent += 1;
    }
  }
  const perPerson = view.people.map((p) => {
    const counts = {};
    for (const it of p.items) {
      const st = res[it.id]?.state || 'waiting';
      counts[st] = (counts[st] || 0) + 1;
    }
    let state = 'waiting';
    if (stoppedPeople.has(p.row)) state = 'stopped';
    else if (counts.failed) state = 'failed';
    else if (counts.scheduled || counts.taking_out) state = 'scheduled';
    else if (counts.sent && !counts.waiting) state = 'sent';
    else if (counts.sent) state = 'sent_some';
    return { row: p.row, company: p.company, person: p.person, state, counts };
  });
  return { firstTotal, firstDone, firstSent, followScheduled, followSent, stoppedPeople: stoppedPeople.size, failed, gmailNow: view.results.gmailNow, perPerson };
}

export const PERSON_STATE = {
  waiting: { name: 'Not scheduled yet', tone: 'slate' },
  scheduled: { name: 'Scheduled', tone: 'navy' },
  sent_some: { name: 'Sent, more to come', tone: 'sky' },
  sent: { name: 'Sent', tone: 'green' },
  stopped: { name: 'Stopped', tone: 'rose' },
  failed: { name: 'Could not schedule', tone: 'amber' },
};

export const RESULT_WORDS = {
  scheduled: { name: 'Scheduled in Gmail', tone: 'navy' },
  sent: { name: 'Sent', tone: 'green' },
  stopped: { name: 'Stopped', tone: 'rose' },
  cancelled: { name: 'Taken out of Gmail', tone: 'rose' },
  failed: { name: 'Could not schedule', tone: 'amber' },
  taking_out: { name: 'Scheduled: being taken out for your changes', tone: 'amber' },
  redo: { name: 'Taken out for your changes: comes back for your OK', tone: 'amber' },
};
