// API client for the marketing dashboard. Use this, never the factory app's lib/api.js.
//
//   import api, { useApi, clearApiCache } from '../api';
//   const { data, loading, error, reload } = useApi('/marketing/overview');
//   await api.patch(`/prospects/${id}`, { status: 'replied' }); clearApiCache('/prospects');
//
// baseURL is /api. A 401 (login ended) sends the browser to /marketing/login, except
// for calls made with { noAuthRedirect: true } (the login screen's own checks).
import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';

export const LOGIN_PATH = '/marketing/login';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 30000,
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    const status = err.response?.status;
    const skip = err.config?.noAuthRedirect;
    if (status === 401 && !skip && !window.location.pathname.startsWith(LOGIN_PATH)) {
      const here = window.location.pathname.replace(/^\/marketing/, '') + window.location.search;
      const next = here && here !== '/' ? `?next=${encodeURIComponent(here)}` : '';
      window.location.assign(LOGIN_PATH + next);
    }
    return Promise.reject(err);
  }
);

export default api;

/** Plain-English message for a failed request (for ErrorBox and toasts). */
export function errorText(err) {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const status = err.response?.status;
  const said = err.response?.data?.error;
  if (!err.response) {
    if (err.code === 'ECONNABORTED') return 'The server took too long to answer. Please try again.';
    return 'Could not reach the server. Check the internet connection and try again.';
  }
  if (status === 401) return 'Your login has ended. Please sign in again.';
  if (status === 403) return 'Only the owner can see this.';
  if (status === 404) return said || 'This was not found. It may have been moved or removed.';
  if (status >= 500) return said ? `The server had a problem: ${said}` : 'The server had a problem. Please try again in a minute.';
  return said || err.message || 'Something went wrong.';
}

// ── useApi: GET with a small session cache ──────────────────────────────────
// Going back to a page shows the last answer at once and refreshes it quietly.
const cache = new Map();   // key → { data, at }

const keyFor = (path, params) => {
  if (!params) return path;
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();
  return qs ? `${path}?${qs}` : path;
};

/** Forget cached answers whose path starts with `prefix` (all of them with no prefix). Call after a change. */
export function clearApiCache(prefix = '') {
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
}

/**
 * useApi(path, { params, enabled }) → { data, loading, refreshing, error, reload }
 * - path is relative to /api, e.g. '/marketing/overview'. Pass null (or enabled: false) to wait.
 * - loading is true only when there is nothing to show yet; refreshing is true while a cached
 *   answer is shown and a fresh one is on its way.
 */
export function useApi(path, { params, enabled = true } = {}) {
  const key = path && enabled ? keyFor(path, params) : null;
  const [tick, setTick] = useState(0);
  const [state, setState] = useState(() => ({
    data: key && cache.has(key) ? cache.get(key).data : undefined,
    error: null,
    busy: !!key,
  }));

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    setState((s) => ({ data: cache.has(key) ? cache.get(key).data : s.data, error: null, busy: true }));
    api.get(key)
      .then((res) => {
        cache.set(key, { data: res.data, at: Date.now() });
        if (alive) setState({ data: res.data, error: null, busy: false });
      })
      .catch((err) => {
        if (alive) setState((s) => ({ ...s, error: err, busy: false }));
      });
    return () => { alive = false; };
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return {
    data: state.data,
    error: state.error,
    loading: state.busy && state.data === undefined,
    refreshing: state.busy && state.data !== undefined,
    reload,
  };
}
