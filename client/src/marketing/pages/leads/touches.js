// Touch names and a lead's history in plain words, for the lead panel. Loads the campaign
// texts (campaigns/listCampaigns.js) for each campaign's own touch labels, so only the lazily
// loaded lead panel imports this file.
import { campaignFor } from '../../campaigns/listCampaigns';
import { channelName, statusName } from '../../labels';
import { toDate } from '../../ui';

const titleFromCode = (code) => String(code || '').replace(/[-_]+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());

// ── Touches and history ────────────────────────────────────────────────────
/**
 * A touch key in words. Keys are a campaign's own touch ('t3', 'awareness', 'invite'…),
 * 'g1'… for one-to-one Gmail emails, 'call1'… for calls, and '<old list>:<touch>' after a lead
 * became a customer.
 */
export function touchName(key, segment) {
  let k = String(key || '');
  let seg = segment;
  const colon = k.indexOf(':');
  if (colon > 0) { seg = k.slice(0, colon); k = k.slice(colon + 1); }
  const g = /^g(\d+)$/.exec(k);
  if (g) return `Gmail email ${g[1]}`;
  const c = /^call(\d+)$/.exec(k);
  if (c) return `Call ${c[1]}`;
  const campaign = seg ? campaignFor(seg) : null;
  const t = campaign?.touches?.find((x) => x.key === k);
  if (t) {
    const n = campaign.touches.indexOf(t) + 1;
    return /^t\d+$/.test(k) ? `Touch ${k.slice(1)}: ${t.label}` : `Touch ${n}: ${t.label}`;
  }
  if (/^t\d+$/.test(k)) return `Touch ${k.slice(1)}`;
  return titleFromCode(k) || 'A touch';
}

const DONE_WORD = { email: 'Email sent', whatsapp: 'WhatsApp sent', call: 'Call made' };
export const touchDoneWord = (channel) => DONE_WORD[channel] || channelName(channel);

/** A status-log note in plain words ("auto: whatsapp · awareness" → "Automatic, after WhatsApp sent · Touch 1: Awareness"). */
export function noteWords(note, segment) {
  const n = String(note || '').trim();
  if (!n) return '';
  const auto = /^auto:\s*(email|whatsapp|call)\s*·\s*(.+)$/i.exec(n);
  if (auto) return `Automatic, after ${touchDoneWord(auto[1].toLowerCase()).toLowerCase()} (${touchName(auto[2], segment)})`;
  if (/^auto:\s*/i.test(n)) return `Automatic: ${n.replace(/^auto:\s*/i, '')}`;
  return n;
}

/**
 * One lead's history (GET /api/prospects/:id/history) as one timeline, newest first:
 * [{ at, kind: 'status'|'note'|'touch', title, detail, by, channel }]
 */
export function historyItems(history, segment) {
  if (!history) return [];
  const items = [];
  for (const h of history.status || []) {
    const same = (h.from_status || 'new') === h.to_status;
    items.push({
      at: h.changed_at,
      kind: same ? 'note' : 'status',
      title: same ? 'Note added' : `Status: ${statusName(h.from_status || 'new')} → ${statusName(h.to_status)}`,
      detail: noteWords(h.note, segment),
      by: h.changed_by || null,
      from: h.from_status || 'new',
      to: h.to_status,
    });
  }
  for (const t of history.touches || []) {
    items.push({
      at: t.done_at,
      kind: 'touch',
      channel: t.channel,
      title: `${touchDoneWord(t.channel)} · ${touchName(t.touch_key, segment)}`,
      detail: t.note || '',
      by: t.done_by || null,
    });
  }
  return items.sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
}

/** Who did it: a person's name, or the agents when nobody is recorded. */
export const byWords = (name) => (name ? `by ${name}` : 'by an agent or automatically');

