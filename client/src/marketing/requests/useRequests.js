// "Ask Claude to do this" (MARKETING_REQUESTS.md): the dashboard's requests to Claude and the
// owner's "Done" ticks, shared by every page.
//
//   const r = useRequests();
//   r.ready                      → true once the server's list of actions has loaded (buttons show only then)
//   r.actions['kk_log_call']     → the public registry entry { key, line, label, inputs, help }
//   r.requests, r.agent          → requests (open + last 14 days) and { last_check_at } of the Mac helper
//   r.statusFor(['kk_find_email','kk_use_email'], { row: 12 }) → the latest request for that target, or null
//   r.openFor('kk-calls')        → waiting / working requests of that Needs-you line
//   await r.preview(action, target, inputs) → { title, summary }   (nothing is saved)
//   await r.ask(action, target, inputs)     → the saved request ({ already: true } when one was waiting)
//   await r.cancel(id); await r.tick(line, fingerprint); await r.untick(id)
//
// Data: GET /api/marketing/requests, /actions, /ticks. Fetched once and shared. While any request
// is waiting or Claude is on it, the list is fetched again every 60 seconds (only while the tab is
// in view). Nothing here sends a message: a request is only a note for the helper on the Mac.
import { useCallback, useEffect, useState } from 'react';
import api, { clearApiCache } from '../api';

const POLL_MS = 60 * 1000;
const OPEN = new Set(['waiting', 'working']);
export const isOpen = (r) => !!r && OPEN.has(r.status);

let state = {
  requests: [], agent: null, actions: null, ticks: [], loading: true, error: null, actionsError: null, fetchedAt: 0,
};
let inflight = null;
let timer = null;
const listeners = new Set();

function publish(next) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn(state));
  schedule();
}

// ── Shapes from the server, read leniently ─────────────────────────────────

function normOption(o) {
  if (o === null || o === undefined) return null;
  if (typeof o !== 'object') return { value: String(o), label: String(o), hint: '' };
  const value = o.value ?? o.key ?? o.id;
  if (value === undefined) return null;
  return { value: String(value), label: o.label || o.name || String(value), hint: o.hint || o.help || o.what || '' };
}

// Registry fields are { name, type, label, required, options?, showWhen?: { input, in }, placeholder?, max?, daysAhead?, minDaysAhead? }.
function normInput(i) {
  const key = i && (i.key ?? i.name);
  if (!key) return null;
  return {
    ...i,
    key,
    type: i.type || 'note',
    label: i.label || key,
    options: Array.isArray(i.options) ? i.options.map(normOption).filter(Boolean) : [],
  };
}

/** GET /actions → { [key]: action }. Accepts { actions: [...] }, [...] or { actions: { key: {...} } }. */
export function normalizeActions(data) {
  let list = [];
  const src = data && !Array.isArray(data) && data.actions !== undefined ? data.actions : data;
  if (Array.isArray(src)) list = src;
  else if (src && typeof src === 'object') list = Object.entries(src).map(([key, a]) => ({ key, ...a }));
  const out = {};
  for (const a of list) {
    if (!a || !a.key) continue;
    out[a.key] = { ...a, inputs: (Array.isArray(a.inputs) ? a.inputs : []).map(normInput).filter(Boolean) };
  }
  return out;
}

const listOf = (data, key) => (Array.isArray(data) ? data : Array.isArray(data?.[key]) ? data[key] : []);

// ── Loading and polling ────────────────────────────────────────────────────

function load() {
  if (inflight) return inflight;
  if (!state.fetchedAt) publish({ loading: true });
  const needActions = !state.actions;
  inflight = Promise.allSettled([
    api.get('/marketing/requests'),
    needActions ? api.get('/marketing/actions') : Promise.resolve(null),
    api.get('/marketing/ticks'),
  ]).then(([req, act, tk]) => {
    const next = { loading: false, fetchedAt: Date.now() };
    if (req.status === 'fulfilled') {
      next.requests = listOf(req.value.data, 'requests');
      next.agent = req.value.data?.agent || null;
      next.error = null;
    } else next.error = req.reason;
    if (needActions) {
      if (act.status === 'fulfilled') { next.actions = normalizeActions(act.value.data); next.actionsError = null; }
      else next.actionsError = act.reason;
    }
    if (tk.status === 'fulfilled') next.ticks = listOf(tk.value.data, 'ticks');
    publish(next);
  }).finally(() => { inflight = null; });
  return inflight;
}

function schedule() {
  const want = listeners.size > 0 && state.requests.some(isOpen);
  if (want && !timer) {
    timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, POLL_MS);
  } else if (!want && timer) {
    clearInterval(timer);
    timer = null;
  }
}

function onVisible() {
  if (document.visibilityState !== 'visible' || !state.fetchedAt) return;
  const age = Date.now() - state.fetchedAt;
  if ((state.requests.some(isOpen) && age > POLL_MS) || age > 15 * 60 * 1000) load();
}

// ── Matching requests to rows and lines ────────────────────────────────────

/** Canonical text of a target, so { row: 12, touch: 't1' } and { touch: 't1', row: '12' } match. */
export function targetText(target) {
  const t = target && typeof target === 'object' ? target : {};
  return Object.keys(t).filter((k) => t[k] !== undefined && t[k] !== null && t[k] !== '')
    .sort().map((k) => `${k}=${String(t[k]).trim().toLowerCase()}`).join('&');
}
export const sameTarget = (a, b) => targetText(a) === targetText(b);

const timeOf = (r) => new Date(r.requested_at || r.updated_at || 0).getTime() || 0;
const newestFirst = (a, b) => timeOf(b) - timeOf(a) || (Number(b.id) || 0) - (Number(a.id) || 0);

function statusForIn(requests, actionKeys, target) {
  const keys = new Set([].concat(actionKeys || []));
  const want = targetText(target);
  const hits = requests.filter((r) => keys.has(r.action) && r.status !== 'cancelled' && targetText(r.target) === want);
  if (!hits.length) return null;
  // An open request wins over a finished one; otherwise the newest.
  return hits.find(isOpen) || [...hits].sort(newestFirst)[0];
}

/** The Needs-you line an action belongs to (registry first, then the design's table). */
export const LINE_OF_ACTION = {
  kk_sent_check: 'kk-drafts', kk_log_call: 'kk-calls', kk_find_email: 'kk-bounced', kk_use_email: 'kk-bounced',
  tender_decide: 'tenders', blog_topic: 'blog', campaign_approve: 'campaigns-ok',
};

// ── Writes (each one is a note for Claude or a tick; nothing is sent anywhere) ──

const clean = (inputs) => Object.fromEntries(Object.entries(inputs || {})
  .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
  .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));

async function preview(action, target, inputs) {
  const res = await api.post('/marketing/requests/preview', { action, target: target || {}, inputs: clean(inputs) });
  return res.data || {};
}

async function ask(action, target, inputs) {
  const res = await api.post('/marketing/requests', { action, target: target || {}, inputs: clean(inputs) });
  clearApiCache('/marketing/requests');
  await load();
  return res.data || {};
}

async function cancel(id) {
  const res = await api.post(`/marketing/requests/${encodeURIComponent(id)}/cancel`);
  await load();
  return res.data || {};
}

async function tick(line, fingerprint) {
  const res = await api.post('/marketing/ticks', { line_key: line, fingerprint });
  await load();
  return res.data || {};
}

async function untick(id) {
  const res = await api.delete(`/marketing/ticks/${encodeURIComponent(id)}`);
  await load();
  return res.data || {};
}

export default function useRequests() {
  const [snap, setSnap] = useState(state);
  useEffect(() => {
    listeners.add(setSnap);
    if (listeners.size === 1) document.addEventListener('visibilitychange', onVisible);
    if (!state.fetchedAt && !inflight) load();
    else setSnap(state);
    schedule();
    return () => {
      listeners.delete(setSnap);
      if (!listeners.size) document.removeEventListener('visibilitychange', onVisible);
      schedule();
    };
  }, []);

  const { requests, actions } = snap;
  const statusFor = useCallback((actionKeys, target) => statusForIn(requests, actionKeys, target), [requests]);
  const openFor = useCallback((line) => requests.filter((r) => isOpen(r)
    && (actions?.[r.action]?.line || LINE_OF_ACTION[r.action]) === line), [requests, actions]);
  const reload = useCallback(() => load(), []);

  return {
    ready: !!actions && Object.keys(actions).length > 0,
    actions: actions || {},
    requests,
    agent: snap.agent,
    ticks: snap.ticks,
    loading: snap.loading && !snap.fetchedAt,
    error: snap.error,
    actionsError: snap.actionsError,
    reload,
    statusFor,
    openFor,
    preview,
    ask,
    cancel,
    tick,
    untick,
  };
}
