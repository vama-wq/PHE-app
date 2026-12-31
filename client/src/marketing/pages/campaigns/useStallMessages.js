// The stall ★ message texts ('kk_star_messages', about 500 KB of JSON) are fetched only after the
// owner opens a part that shows them: "The messages", "Sent each day", the message dates in the
// people table, or one person's messages. Once opened they stay loaded for this visit.
//
//   const msgs = useStallMessages();
//   msgs.open();                       // start loading (safe to call again)
//   msgs.opened, msgs.loading, msgs.data, msgs.missing, msgs.error, msgs.updated_at, msgs.reload
import { useCallback, useState } from 'react';
import { useSnapshotKey } from '../../useSnapshots';
import { MSG_KEY } from './msgHelpers';

let openedThisVisit = false;

export default function useStallMessages() {
  const [opened, setOpened] = useState(openedThisVisit);
  const snap = useSnapshotKey(opened ? MSG_KEY : null);
  const open = useCallback(() => { openedThisVisit = true; setOpened(true); }, []);
  const notFound = snap.error?.response?.status === 404;
  const readError = snap.data && snap.data.error ? String(snap.data.error) : null;
  const ok = snap.data && !snap.data.error && Array.isArray(snap.data.rows);
  return {
    opened,
    open,
    loading: opened && snap.loading,
    data: ok ? snap.data : undefined,
    // The Mac has not sent the texts yet, or could not read the campaign file.
    missing: opened && !snap.loading && (notFound || !!readError || (snap.data && !ok)),
    readError,
    error: notFound ? null : snap.error,
    updated_at: snap.updated_at,
    reload: snap.reload,
  };
}
