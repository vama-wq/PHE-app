// The keyed twin of useStallMessages, for one campaign month (MARKETING_CAMPAIGN_MONTHS.md): every email
// of that month exactly as it would go, fetched from GET /api/marketing/campaign-months/:key only after the
// owner opens it (the plan carries small photo thumbnails, so it is not loaded with the list).
// Same answer shape as useStallMessages, so MessagesGate (Messages.jsx) works with it unchanged:
//
//   const msgs = useMonthMessages('pharma-lab__2027-01');
//   msgs.open();                       // start loading (safe to call again); stays open for this visit
//   msgs.opened, msgs.loading, msgs.data (the month row: plan, plan_hash, item_hashes, results, …),
//   msgs.missing, msgs.error, msgs.updated_at, msgs.reload
import { useCallback, useState } from 'react';
import { useApi } from '../../api';
import { detailRow } from './approval/data';

const openedThisVisit = new Set();

export default function useMonthMessages(monthKey, { startOpen = false } = {}) {
  const [opened, setOpened] = useState(() => !!monthKey && (startOpen || openedThisVisit.has(monthKey)));
  if (monthKey && opened) openedThisVisit.add(monthKey);
  const res = useApi(opened && monthKey ? `/marketing/campaign-months/${encodeURIComponent(monthKey)}` : null);
  const open = useCallback(() => { if (monthKey) openedThisVisit.add(monthKey); setOpened(true); }, [monthKey]);
  const notFound = res.error?.response?.status === 404;
  const row = detailRow(res.data);
  const ok = !!row && row.plan && typeof row.plan === 'object';
  return {
    opened,
    open,
    loading: opened && res.loading,
    refreshing: res.refreshing,
    data: ok ? row : undefined,
    // The month is not on the server (any more), or its plan could not be read.
    missing: opened && !res.loading && (notFound || (res.data !== undefined && !ok)),
    readError: null,
    error: notFound ? null : res.error,
    updated_at: row?.updated_at,
    reload: res.reload,
  };
}
