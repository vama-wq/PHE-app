// Figures that live on the owner's Mac (SEO, tenders, blog, Gmail outreach, agents…)
// reach the database as "snapshots", copied by a small job about every 30 minutes.
// Keys and shapes: MARKETING_SNAPSHOTS.md at the repo root.
//
//   const { items, loading, error } = useSnapshots();
//   const seo = items['seo'];            // { data, updated_at } or undefined
//   <Freshness at={seo?.updated_at} />   // always show how old Mac figures are
//
//   const { data, updated_at } = useSnapshot('seo');   // one key
//
// Fetched once and shared by every page. It is fetched again when the tab comes back
// into view after 15 minutes or more, or when a page calls reload().
//
// The two BIG keys (every campaign text: 'kk_star_messages', 'gmail_messages') are not in items.
// Fetch them only on the screen that shows them; each is fetched once and cached:
//   const { data, updated_at, loading, error, reload } = useSnapshotKey('kk_star_messages');
//   // data is undefined while loading and when the key doesn't exist yet (error.response.status === 404)
//   const { onDemand } = useSnapshots();   // { kk_star_messages: { updated_at, stored_bytes } }: freshness without the data
import { useCallback, useEffect, useState } from 'react';
import api from './api';

const REFRESH_AFTER_MS = 15 * 60 * 1000;

let state = { items: {}, onDemand: {}, loading: true, error: null, fetchedAt: 0 };
let inflight = null;
const listeners = new Set();

function publish(next) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn(state));
}

function load() {
  if (inflight) return inflight;
  if (!state.fetchedAt) publish({ loading: true });
  inflight = api.get('/marketing/snapshots')
    .then((res) => publish({ items: res.data?.items || {}, onDemand: res.data?.on_demand || {}, loading: false, error: null, fetchedAt: Date.now() }))
    .catch((error) => publish({ loading: false, error, fetchedAt: state.fetchedAt }))
    .finally(() => { inflight = null; });
  return inflight;
}

function onVisible() {
  if (document.visibilityState === 'visible' && state.fetchedAt && Date.now() - state.fetchedAt > REFRESH_AFTER_MS) load();
}

/**
 * All snapshots: { items, onDemand, loading, error, reload }. items is always an object.
 * onDemand = { [bigKey]: { updated_at, stored_bytes } }: when each big key was last pushed, without its data.
 */
export function useSnapshots() {
  const [snap, setSnap] = useState(state);
  useEffect(() => {
    listeners.add(setSnap);
    if (listeners.size === 1) document.addEventListener('visibilitychange', onVisible);
    if (!state.fetchedAt && !inflight) load();
    else setSnap(state);
    return () => {
      listeners.delete(setSnap);
      if (!listeners.size) document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  const reload = useCallback(() => load(), []);
  return { items: snap.items, onDemand: snap.onDemand || {}, loading: snap.loading && !snap.fetchedAt, error: snap.error, reload };
}

/** One snapshot: { data, updated_at, loading, error, reload }. data is undefined until it exists. */
export function useSnapshot(key) {
  const { items, loading, error, reload } = useSnapshots();
  const item = items[key];
  return { data: item?.data, updated_at: item?.updated_at, loading, error, reload };
}

// ── useSnapshotKey: one key fetched on demand from /marketing/snapshots/:key, cached per key ──
const keyState = new Map();      // key → { data, updated_at, loading, error, fetchedAt }
const keyInflight = new Map();   // key → promise
const keyListeners = new Map();  // key → Set of setState

function publishKey(key, next) {
  const cur = keyState.get(key) || { data: undefined, updated_at: undefined, loading: false, error: null, fetchedAt: 0 };
  const merged = { ...cur, ...next };
  keyState.set(key, merged);
  (keyListeners.get(key) || []).forEach((fn) => fn(merged));
}

function loadKey(key) {
  if (keyInflight.has(key)) return keyInflight.get(key);
  const cur = keyState.get(key);
  if (!cur || !cur.fetchedAt) publishKey(key, { loading: true });
  const p = api.get(`/marketing/snapshots/${encodeURIComponent(key)}`)
    .then((res) => publishKey(key, { data: res.data?.data, updated_at: res.data?.updated_at, loading: false, error: null, fetchedAt: Date.now() }))
    .catch((error) => publishKey(key, { loading: false, error, fetchedAt: (keyState.get(key) || {}).fetchedAt || 0 }))
    .finally(() => keyInflight.delete(key));
  keyInflight.set(key, p);
  return p;
}

/**
 * One snapshot key fetched on demand (for the big keys left out of useSnapshots()).
 * Returns { data, updated_at, loading, error, reload }. Cached: going back to the page shows it at once;
 * it is fetched again after 15 minutes when the tab comes back into view, or on reload().
 */
export function useSnapshotKey(key) {
  const [snap, setSnap] = useState(() => keyState.get(key) || { data: undefined, updated_at: undefined, loading: !!key, error: null, fetchedAt: 0 });
  useEffect(() => {
    if (!key) return undefined;
    if (!keyListeners.has(key)) keyListeners.set(key, new Set());
    keyListeners.get(key).add(setSnap);
    const cur = keyState.get(key);
    if ((!cur || !cur.fetchedAt) && !keyInflight.has(key)) loadKey(key);
    else setSnap(cur || { data: undefined, updated_at: undefined, loading: true, error: null, fetchedAt: 0 });
    const onVis = () => {
      const s = keyState.get(key);
      if (document.visibilityState === 'visible' && s && s.fetchedAt && Date.now() - s.fetchedAt > REFRESH_AFTER_MS) loadKey(key);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      keyListeners.get(key)?.delete(setSnap);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [key]);
  const reload = useCallback(() => (key ? loadKey(key) : Promise.resolve()), [key]);
  return { data: snap.data, updated_at: snap.updated_at, loading: !!snap.loading && !snap.fetchedAt, error: snap.error, reload };
}

export default useSnapshots;
