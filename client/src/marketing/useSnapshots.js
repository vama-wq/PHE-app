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
import { useCallback, useEffect, useState } from 'react';
import api from './api';

const REFRESH_AFTER_MS = 15 * 60 * 1000;

let state = { items: {}, loading: true, error: null, fetchedAt: 0 };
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
    .then((res) => publish({ items: res.data?.items || {}, loading: false, error: null, fetchedAt: Date.now() }))
    .catch((error) => publish({ loading: false, error, fetchedAt: state.fetchedAt }))
    .finally(() => { inflight = null; });
  return inflight;
}

function onVisible() {
  if (document.visibilityState === 'visible' && state.fetchedAt && Date.now() - state.fetchedAt > REFRESH_AFTER_MS) load();
}

/** All snapshots: { items, loading, error, reload }. items is always an object. */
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
  return { items: snap.items, loading: snap.loading && !snap.fetchedAt, error: snap.error, reload };
}

/** One snapshot: { data, updated_at, loading, error, reload }. data is undefined until it exists. */
export function useSnapshot(key) {
  const { items, loading, error, reload } = useSnapshots();
  const item = items[key];
  return { data: item?.data, updated_at: item?.updated_at, loading, error, reload };
}

export default useSnapshots;
