// Who is signed in. The dashboard is for the owner only: the server checks this on
// every /api/marketing, /api/prospects and /api/linkedin call, and the screens check
// it too so nobody else sees an empty dashboard.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api from './api';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  // status: loading | in | out | error (server could not be reached / could not check the login)
  const [state, setState] = useState({ status: 'loading', user: null, error: null });

  const check = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading', error: null }));
    try {
      const res = await api.get('/auth/me', { noAuthRedirect: true });
      if (res.data && res.data.id) setState({ status: 'in', user: res.data, error: null });
      else setState({ status: 'out', user: null, error: null });
    } catch (err) {
      if (err.response?.status === 401) setState({ status: 'out', user: null, error: null });
      else setState({ status: 'error', user: null, error: err });
    }
  }, []);

  useEffect(() => { check(); }, [check]);

  const signedIn = useCallback((user) => setState({ status: 'in', user, error: null }), []);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout', null, { noAuthRedirect: true }); } catch { /* the cookie is cleared anyway on next login */ }
    setState({ status: 'out', user: null, error: null });
  }, []);

  const value = useMemo(() => ({ ...state, isOwner: state.user?.role === 'owner', check, signedIn, logout }), [state, check, signedIn, logout]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

/** { status, user, isOwner, error, check, signedIn, logout } */
export const useAuth = () => useContext(AuthCtx);
