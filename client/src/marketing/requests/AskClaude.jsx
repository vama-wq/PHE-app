// The one "Ask Claude to do this" dialog, opened from any action button on any page.
//   const ask = useAsk();   // null outside the provider
//   ask({ action: 'kk_log_call', target: { row: 12, touch: 't1' }, name: 'Example Industries',
//         context: 'after touch 1', preset: { outcome: 'no_answer' } });
// Layout wraps every page in <AskClaudeProvider>. The dialog's code loads only when first opened.
import { createContext, lazy, Suspense, useCallback, useContext, useState } from 'react';

const AskCtx = createContext(null);
const AskClaudeDialog = lazy(() => import('./AskClaudeDialog.jsx'));

/** open(opts) for the dialog, or null when there is no provider. */
export const useAsk = () => useContext(AskCtx);

export function AskClaudeProvider({ children }) {
  const [req, setReq] = useState(null);
  const open = useCallback((opts) => setReq({ ...opts, n: Date.now() }), []);
  const close = useCallback(() => setReq(null), []);
  return (
    <AskCtx.Provider value={open}>
      {children}
      {req && (
        <Suspense fallback={null}>
          <AskClaudeDialog key={req.n} request={req} onClose={close} />
        </Suspense>
      )}
    </AskCtx.Provider>
  );
}
