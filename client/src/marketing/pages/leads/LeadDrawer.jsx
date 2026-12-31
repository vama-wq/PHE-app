// The lead side panel: opens from any Leads tab, from the search at the top and from a link
// (/leads?id=123). Who they are, where they stand (status + note, became a customer), what the
// agents noted, the full history, notes, and for stall ★ leads the read-only campaign texts.
// NO delete, NO WhatsApp / Zalo / SMS / share, NO Zoho: email and phone are plain text.
import { useEffect, useMemo, useState } from 'react';
import {
  Bot, ExternalLink, Flag, History as HistoryIcon, Mail, MessageCircle, Phone, Sparkles, Star, StickyNote, UserRound,
} from 'lucide-react';
import api, { clearApiCache, errorText, useApi } from '../../api';
import {
  Button, Callout, CopyButton, Drawer, Empty, ErrorBox, Freshness, KeyValue, Loading, Pill, StatusPill, cx, fmtDate, fmtRel, useToast,
} from '../../ui';
import {
  NO_CAMPAIGN_STATUSES, PRIORITIES, STATUS, STATUSES, priorityName, segmentName, segmentShort, segmentWhat, sourceName, statusName,
  statusWhat,
} from '../../labels';
import { PanelSection, SelectField, TextField } from './bits';
import { agentNotesFor } from './data';
import { outcomeOf, placeOf, replyTypeOf } from './words';
import { byWords, historyItems } from './touches';
import BecameCustomer from './BecameCustomer';
import StallStarMessages from './StallStarMessages';

const STALL_STAR = 'khadya-khurak-stall-star';

export default function LeadDrawer({ id, suggest, onClose, items, onChanged }) {
  const open = !!id;
  const leadPath = open ? `/marketing/leads/prospects/${encodeURIComponent(id)}` : null;
  const detail = useApi(leadPath);
  const p = detail.data?.prospect;
  // useApi keeps the last answer while the next loads; never show another lead's details.
  const current = p && String(p.id) === String(id) ? p : null;

  const refreshDetail = () => {
    clearApiCache('/marketing/leads/prospects');
    detail.reload();
    onChanged?.();
  };

  const subtitle = current ? `${segmentName(current.segment)} · ${statusName(current.status)}` : (detail.error ? 'Not found' : 'Loading…');
  return (
    <Drawer open={open} onClose={onClose} title={current?.company || 'Lead'} subtitle={subtitle} width="sm:max-w-2xl"
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-slate-500">{current ? `Lead #${current.id}` : ''}</span>
          <Button variant="secondary" onClick={onClose}>Close</Button>
        </div>
      )}>
      {!current && detail.error ? (
        detail.error?.response?.status === 404
          ? <ErrorBox error={detail.error} title="Lead not found" />
          : <ErrorBox error={detail.error} onRetry={detail.reload} title="Could not open this lead" />
      ) : !current ? (
        <Loading label="Opening the lead…" rows={6} />
      ) : (
        <LeadBody key={current.id} p={current} suggest={suggest} items={items} refreshDetail={refreshDetail} refreshing={detail.refreshing} />
      )}
    </Drawer>
  );
}

// Keyed by lead id, so its history request starts fresh for each lead.
function LeadBody({ p, suggest, items, refreshDetail, refreshing }) {
  const hist = useApi(`/prospects/${p.id}/history`);
  const refresh = () => {
    clearApiCache(`/prospects/${p.id}/history`);
    hist.reload();
    refreshDetail();
  };
  const notes = useMemo(() => agentNotesFor(p.id, items), [p.id, items]);
  const timeline = useMemo(() => historyItems(hist.data, p.segment), [hist.data, p.segment]);
  const snapTimes = ['enquiries', 'replies', 'wa_replies'].map((k) => items[k]?.updated_at).filter(Boolean);
  const oldestSnap = snapTimes.length ? snapTimes.reduce((a, b) => (new Date(a) < new Date(b) ? a : b)) : null;

  return (
    <div className={cx('space-y-6', refreshing && 'opacity-80')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill status={p.status} />
        <Pill tone={PRIORITIES[p.priority]?.tone || 'slate'}>{priorityName(p.priority)} priority</Pill>
        <Pill tone="slate" title={segmentWhat(p.segment)}>{segmentShort(p.segment)}</Pill>
        {p.customer_id && <Pill tone="green">Customer {p.customer_code || ''}</Pill>}
      </div>

      <PanelSection title="Who they are" icon={UserRound} what="Contact details as saved in the app.">
        <KeyValue items={[
          ['Contact', p.person],
          ['Place', [placeOf(p), p.state && !String(placeOf(p)).includes(p.state) ? p.state : null].filter(Boolean).join(' · ')],
          ['Email', p.email && <ContactLine icon={Mail} text={p.email} />],
          ['Mobile', p.phone && <ContactLine icon={Phone} text={p.phone} />],
          ['Office phone', p.office_phone && <ContactLine icon={Phone} text={p.office_phone} />],
          ['What they need', p.product_fit],
          ['Use / application', p.application],
          ['Where the lead came from', sourceName(p.source)],
          ['List', <span key="l">{segmentName(p.segment)}{segmentWhat(p.segment) && <span className="block text-sm text-slate-500">{segmentWhat(p.segment)}</span>}</span>],
          ['On the list since', p.created_at && dateWithRel(p.created_at)],
        ]} />
        {!p.email && !p.phone && !p.office_phone && (
          <p className="mt-3 text-sm text-slate-500">No email or phone number is saved for this lead.</p>
        )}
      </PanelSection>

      <PanelSection title="Where it stands" icon={Flag} what="Change the status when something happens. A short note helps you remember why.">
        <StatusForm p={p} suggest={suggest} onSaved={refresh} />
        <div className="mt-5 border-t border-dashed border-slate-200 pt-4">
          <BecameCustomer prospect={p} onDone={refresh} />
        </div>
      </PanelSection>

      {notes.length > 0 && (
        <PanelSection title="What the agents noted" icon={Bot}
          what="The enquiry and reply notes the agents wrote about this lead, newest first.">
          <ul className="space-y-3">
            {notes.map((n, i) => <AgentNote key={i} n={n} />)}
          </ul>
          <Freshness at={oldestSnap} label="Agent notes updated" className="mt-3" />
        </PanelSection>
      )}

      <PanelSection title="History" icon={HistoryIcon} what="Every status change and every message that went to them, newest first.">
        <Timeline hist={hist} items={timeline} />
      </PanelSection>

      <PanelSection title="Notes" icon={StickyNote} what="Your notes and the agents' notes on this lead.">
        <NotesEditor p={p} onSaved={refresh} />
      </PanelSection>

      {p.segment === STALL_STAR && (
        <PanelSection title="Stall ★ campaign messages" icon={Star} what="What the agents wrote for this person, touch by touch, and what has gone.">
          <StallStarMessages prospect={p} history={hist.data} />
        </PanelSection>
      )}
    </div>
  );
}

// '31 Dec 2026 (yesterday)'; older dates stand alone, so the date is not said twice.
function dateWithRel(value) {
  const date = fmtDate(value);
  const rel = fmtRel(value);
  return rel === date ? date : `${date} (${rel})`;
}

function ContactLine({ icon: Icon, text }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="inline-flex min-w-0 items-center gap-1.5 break-all">
        <Icon size={15} aria-hidden="true" className="shrink-0 text-slate-400" />
        <span className="select-all">{text}</span>
      </span>
      <CopyButton text={text} label="Copy" variant="ghost" />
    </span>
  );
}

function StatusForm({ p, suggest, onSaved }) {
  const toast = useToast();
  const [status, setStatus] = useState(p.status);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { setStatus(p.status); }, [p.status]);

  const suggestion = suggest && STATUS[suggest] && suggest !== p.status ? suggest : null;
  const same = status === p.status;
  const stops = NO_CAMPAIGN_STATUSES.includes(status) && !same;

  const save = async () => {
    setBusy(true); setError(null);
    try {
      await api.patch(`/prospects/${p.id}`, { status, status_note: note.trim() || undefined });
      toast(same ? 'Note saved' : `Status saved: ${statusName(status)}`);
      setNote('');
      onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="flex flex-wrap items-center gap-2 text-[15px] text-slate-700">
        <span>Now:</span> <StatusPill status={p.status} /> <span className="text-slate-500">{statusWhat(p.status)}</span>
      </p>
      {suggestion && (
        <Callout tone="info" icon={Sparkles} title={`The replies agent suggests “${statusName(suggestion)}”`}
          action={status !== suggestion ? <Button size="sm" variant="secondary" onClick={() => setStatus(suggestion)}>Use this</Button> : null}>
          It read their reply and thinks this fits. You decide: pick it, add a note if you like, and press Save.
        </Callout>
      )}
      {p.segment === STALL_STAR && (
        <p className="text-sm text-slate-500">The stall ★ agents also move this status when they send a message or get a reply.</p>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField label="Status" value={status} onChange={setStatus}
          options={STATUSES.map((s) => ({ value: s.key, label: s.key === p.status ? `${s.name} (now)` : s.name }))}
          hint={same ? 'Pick a new status, or just add a note.' : statusWhat(status)} />
        <TextField label="Note (optional)" value={note} onChange={setNote} maxLength={500}
          placeholder="e.g. wants a quote for 2 kW, call Monday" />
      </div>
      {stops && (
        <Callout tone="warn" title="This stops every campaign message to them">
          “{statusName(status)}” leads get no more campaign emails or WhatsApps. You can change it back later.
        </Callout>
      )}
      {error && <Callout tone="attention" title="Not saved">{error}</Callout>}
      <Button onClick={save} loading={busy} disabled={same && !note.trim()}>
        {same ? 'Save note' : `Save status: ${statusName(status)}`}
      </Button>
    </div>
  );
}

function AgentNote({ n }) {
  const kind = n.kind === 'enquiry' ? { label: 'Enquiry', icon: Mail, tone: 'blue' }
    : n.kind === 'email' ? { label: 'Email reply', icon: Mail, tone: 'navy' }
      : { label: 'WhatsApp reply', icon: MessageCircle, tone: 'green' };
  const extra = n.kind === 'enquiry' ? outcomeOf(n.outcome) : replyTypeOf(n.type);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
        <Pill tone={kind.tone} icon={kind.icon}>{kind.label}</Pill>
        {(n.outcome || n.type) && <Pill tone={extra.tone} title={extra.what}>{extra.name}</Pill>}
        <span title={fmtDate(n.at, { time: true })}>{fmtDate(n.date || n.at, { year: false })}</span>
      </div>
      {n.product && <p className="mt-2 text-[15px] text-slate-800"><span className="font-medium text-slate-500">Asked for: </span>{n.product}{n.qty ? ` · ${n.qty}` : ''}</p>}
      {n.text && <p className="mt-1.5 text-[15px] text-slate-700">{n.text}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-3">
        {n.suggested && STATUS[n.suggested] && (
          <span className="inline-flex items-center gap-1.5 text-sm text-slate-500">Suggested status: <StatusPill status={n.suggested} /></span>
        )}
        {n.gmailUrl && (
          <a href={n.gmailUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center gap-1 text-[15px] font-medium text-navy-600 hover:underline">
            Open in Gmail <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </div>
    </li>
  );
}

const DOT = { status: 'bg-navy', note: 'bg-slate-400', touch: 'bg-emerald-500' };

function Timeline({ hist, items }) {
  if (hist.loading) return <Loading label="Loading the history…" rows={3} />;
  if (hist.error && !hist.data) return <ErrorBox error={hist.error} onRetry={hist.reload} title="Could not load the history" />;
  if (!items.length) {
    return (
      <Empty icon={HistoryIcon} title="Nothing recorded yet">
        Status changes and messages sent to this lead will appear here.
      </Empty>
    );
  }
  return (
    <ol className="relative space-y-4 border-l-2 border-slate-200 pl-5">
      {items.map((h, i) => (
        <li key={i} className="relative">
          <span className={cx('absolute -left-[27px] top-1.5 h-3 w-3 rounded-full ring-4 ring-white', DOT[h.kind] || 'bg-slate-400')} aria-hidden="true" />
          <div className="text-sm text-slate-500" title={fmtDate(h.at, { time: true })}>
            {fmtDate(h.at, { time: true })} · {byWords(h.by)}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[15px] font-medium text-slate-900">
            {h.kind === 'status' ? (
              <>
                <span>Status</span> <StatusPill status={h.from} /> <span aria-hidden="true">→</span>
                <span className="sr-only">to</span> <StatusPill status={h.to} />
              </>
            ) : h.title}
          </div>
          {h.detail && <p className="mt-0.5 text-[15px] text-slate-600">{h.detail}</p>}
        </li>
      ))}
    </ol>
  );
}

function NotesEditor({ p, onSaved }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { if (!editing) setText(p.notes || ''); }, [p.notes, editing]);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      await api.patch(`/prospects/${p.id}`, { notes: text });
      toast('Notes saved');
      setEditing(false);
      onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="space-y-3">
        {p.notes ? (
          <div className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-3 text-[15px] leading-relaxed text-slate-800">
            {p.notes}
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">No notes yet.</p>
        )}
        <Button variant="secondary" icon={StickyNote} onClick={() => setEditing(true)}>{p.notes ? 'Edit notes' : 'Add a note'}</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <label htmlFor={`notes-${p.id}`} className="block text-sm font-medium text-slate-600">Notes</label>
      <textarea id={`notes-${p.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={8}
        className="w-full rounded-xl border border-slate-300 bg-white p-3 text-base leading-relaxed text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
      <p className="text-sm text-slate-500">The agents read these notes too (for example the enquiry line at the top), so add to them rather than removing lines.</p>
      {error && <Callout tone="attention" title="Not saved">{error}</Callout>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} loading={busy} disabled={text === (p.notes || '')}>Save notes</Button>
        <Button variant="secondary" onClick={() => { setEditing(false); setText(p.notes || ''); setError(null); }} disabled={busy}>Cancel</Button>
      </div>
    </div>
  );
}
