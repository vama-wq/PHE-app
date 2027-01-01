// Today's Needs-you list with the owner's "Done" ticks and Claude's requests applied (see
// applyRequests in actionsUi.js). "Hide this" on a "Claude needs you" line is kept on this device.
import { useCallback, useMemo, useState } from 'react';
import useRequests from './useRequests';
import { applyRequests, readDismissed, writeDismissed } from './actionsUi';

export default function useNeedsView(needs) {
  const reqs = useRequests();
  const [dismissed, setDismissed] = useState(readDismissed);
  const view = useMemo(() => applyRequests(needs, reqs, { dismissed }), [needs, reqs.requests, reqs.ticks, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dismiss = useCallback((id) => {
    setDismissed((old) => {
      const next = [...new Set([...old, String(id)])];
      writeDismissed(next);
      return next;
    });
  }, []);
  return { view, dismiss, reqs };
}
