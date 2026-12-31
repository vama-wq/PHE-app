// One week of the social plan: its LinkedIn and YouTube posts exactly as the social agent
// will publish them, with Approve / Withdraw / Ask for changes. Instagram shows "Paused" only.
//
// Approval rule (same as the old factory-app page, server/src/routes/prospects.js):
// the page sends the plan_hash it showed. If the agent changed the week in the meantime the
// server answers 409, the page reloads and says so, and she looks again.
import { useId, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Clock, FileText, Instagram, Linkedin, MessageSquare, Undo2, Youtube,
} from 'lucide-react';
import { Button, Callout, Card, Pill, cx, fmtDate, fmtRel } from '../../ui';
import { OutLink, TextBlock, fmtClock, safeUrl } from './shared';

// ── Words ────────────────────────────────────────────────────────────────────

/** What happened to a post on one platform (social_plan.results.<platform>.status and the snapshot). */
export const PLATFORM_STATUS = {
  planned: { name: 'Planned', tone: 'slate', what: 'Ready, but not yet scheduled on the platform.' },
  scheduled: { name: 'Scheduled', tone: 'sky', what: 'Booked on the platform; it goes live at the time shown.' },
  live: { name: 'Live', tone: 'green', what: 'Posted and public.' },
  failed: { name: 'Failed', tone: 'red', what: 'The agent tried and it did not work.' },
  skipped: { name: 'Skipped', tone: 'gray', what: 'Not posted on purpose.' },
  'n/a': { name: 'No post', tone: 'gray', what: 'Nothing planned for this platform this week.' },
  'waiting-for-setup': { name: 'Waiting for setup', tone: 'amber', what: 'The account needs setting up before it can post.' },
  'needs-photo': { name: 'Needs a photo', tone: 'amber', what: 'The agent is waiting for a photo from you.' },
  paused: { name: 'Paused', tone: 'amber', what: 'Instagram is paused: the account was disabled on 26 Nov 2026.' },
};
export const platformStatus = (s) => PLATFORM_STATUS[s] || (s ? { name: s.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), tone: 'slate' } : PLATFORM_STATUS['n/a']);

export const KIND = {
  video: 'Video', flyer: 'Flyer (PDF)', carousel: 'Slides', stories: 'Instagram stories', expo: 'Expo', image: 'Photo',
  photo: 'Photo', greeting: 'Greeting', document: 'PDF',
};
export const kindName = (k) => KIND[k] || (k ? k.replace(/^\w/, (c) => c.toUpperCase()) : null);

// ── State of a week ─────────────────────────────────────────────────────────

const OUT = ['scheduled', 'live'];

/**
 * Plain facts about a week (row from GET /api/prospects/social) for sorting and showing.
 * state: 'waiting' (needs her OK) | 'changes' (she asked for changes; the agent redoes it)
 *        | 'approved' | 'out' (already scheduled/live, approved in chat) | 'instagram-only' (nothing to approve)
 */
export function weekFacts(w, today) {
  const p = w.plan || {};
  const res = w.results || {};
  const li = p.linkedin || {};
  const yt = p.youtube || {};
  const hasLinkedIn = !!p.linkedin && li.format !== 'skip' && !!(li.caption || li.media_url);
  const hasYouTube = yt.format === 'short';
  const approved = w.status === 'approved' && !!w.approved_hash && w.approved_hash === w.plan_hash;
  // Instagram is paused, so only LinkedIn and YouTube count as "already out".
  const out = ['linkedin', 'youtube'].some((k) => OUT.includes(res[k]?.status));
  const upcoming = String(w.post_date || '') >= today;
  let state = 'waiting';
  if (!hasLinkedIn && !hasYouTube) state = 'instagram-only';
  else if (approved) state = 'approved';
  else if (out) state = 'out';
  else if (w.status === 'changes_requested') state = 'changes';
  // Approved once, then the agent changed it: the old OK no longer counts.
  const changedAfterOk = w.status === 'approved' && !approved;
  return { state, upcoming, approved, hasLinkedIn, hasYouTube, changedAfterOk, needsYou: upcoming && state === 'waiting' };
}

const STATE_PILL = {
  waiting: { tone: 'solidRed', label: 'Waiting for your OK', icon: AlertTriangle },
  changes: { tone: 'amber', label: 'Changes asked', icon: MessageSquare },
  approved: { tone: 'green', label: 'Approved', icon: CheckCircle2 },
  out: { tone: 'sky', label: 'Already scheduled', icon: CheckCircle2 },
  'instagram-only': { tone: 'gray', label: 'Instagram only (paused)', icon: Instagram },
};
const CARD_TONE = { waiting: 'attention', changes: 'warn', approved: 'ok', out: 'ok', 'instagram-only': 'muted' };

// ── Pieces ──────────────────────────────────────────────────────────────────

/** One platform's outcome: status, link to the post, the agent's note. */
export function ResultLine({ result, past, platform }) {
  const status = result?.status || null;
  if (!status || status === 'n/a') return null;
  const s = platformStatus(status);
  const noPost = past && status === 'planned';
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-sm">
      {noPost
        ? <Pill tone="amber" icon={AlertTriangle} title="The date has passed and the agent recorded no post.">No post recorded</Pill>
        : <Pill tone={s.tone} title={s.what}>{s.name}</Pill>}
      {safeUrl(result?.url) && <OutLink href={result.url}>Open on {platform}</OutLink>}
      {result?.note && <span className="text-slate-500">{result.note}</span>}
    </div>
  );
}

function Panel({ icon: Icon, name, time, children, result, past }) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-[16px] font-semibold text-slate-900">
          <Icon size={18} className="text-navy" aria-hidden="true" /> {name}
        </span>
        {time && (
          <span className="inline-flex items-center gap-1 text-sm text-slate-500">
            <Clock size={14} aria-hidden="true" /> {fmtClock(time)} India time
          </span>
        )}
      </div>
      <div className="flex-1 space-y-3">{children}</div>
      <ResultLine result={result} past={past} platform={name.replace(/ Short$/, '')} />
    </div>
  );
}

function Video({ src, poster, label }) {
  const url = safeUrl(src);
  if (!url) return null;
  return (
    // The post text is shown below the video, so it needs no caption track.
    <video className="max-h-80 w-full rounded-lg border border-slate-200 bg-black object-contain"
      src={url} poster={safeUrl(poster) || undefined} controls preload="none" playsInline aria-label={label} />
  );
}

function LinkedInPanel({ li, result, past }) {
  const media = safeUrl(li.media_url);
  return (
    <Panel icon={Linkedin} name="LinkedIn" time={li.time_ist} result={result} past={past}>
      {li.media_type === 'video' && <Video src={li.media_url} poster={li.poster_url} label="LinkedIn video" />}
      {li.media_type === 'image' && media && (
        <img src={media} alt="The picture for this LinkedIn post" loading="lazy" className="w-full rounded-lg border border-slate-200" />
      )}
      {li.media_type === 'document' && media && (
        <Button href={media} variant="secondary" size="sm" icon={FileText}>
          Open the PDF{li.doc_title ? `: ${li.doc_title}` : ''}
        </Button>
      )}
      <TextBlock text={li.caption} label="Post text" empty="No post text yet." />
      {li.first_comment && <TextBlock text={li.first_comment} tone="amber" label="First comment (posted under it)" lines={4} />}
    </Panel>
  );
}

function YouTubePanel({ yt, result, past }) {
  const isShort = yt.format === 'short';
  return (
    <Panel icon={Youtube} name="YouTube Short" time={isShort ? yt.time_ist : null} result={result} past={past}>
      {isShort ? (
        <>
          <Video src={yt.media_url} poster={yt.poster_url} label="YouTube Short video" />
          {yt.title && <div className="text-[15px] font-semibold text-slate-900">{yt.title}</div>}
          <TextBlock text={yt.description} label="Description" lines={5} empty="No description yet." />
          {Array.isArray(yt.tags) && yt.tags.length > 0 && (
            <p className="text-sm text-slate-500"><span className="font-medium text-slate-600">Search tags:</span> {yt.tags.join(', ')}</p>
          )}
        </>
      ) : (
        <p className="text-[15px] text-slate-500">No YouTube Short this week (there is no video).</p>
      )}
    </Panel>
  );
}

/** Instagram never shows captions or media while it is paused: only this. */
export function InstagramPaused({ compact = false }) {
  return (
    <div className={cx('flex min-w-0 flex-col rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-3 sm:p-4', compact && 'p-3')}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-[16px] font-semibold text-slate-900">
          <Instagram size={18} className="text-amber-700" aria-hidden="true" /> Instagram
        </span>
        <Pill tone="amber">Paused</Pill>
      </div>
      <p className="text-[15px] text-amber-900">Paused: account disabled 26 Nov. Nothing is posted to Instagram.</p>
    </div>
  );
}

// ── The card ────────────────────────────────────────────────────────────────

/**
 * props: week (API row), facts (weekFacts), busy (key of the action running, or ''),
 * onApprove(week), onUnapprove(week), onChanges(week, note) → Promise<boolean>, staleNote (409 message),
 * defaultOpen (show the posts without a click).
 */
export default function WeekCard({ week: w, facts, busy, onApprove, onUnapprove, onChanges, staleNote, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const noteId = useId();
  const p = w.plan || {};
  const res = w.results || {};
  const { state, upcoming } = facts;
  const past = !upcoming;
  const pill = STATE_PILL[state];
  const canAct = upcoming && state !== 'instagram-only';
  const busyHere = busy && busy.startsWith(`${w.week_key}:`);

  const title = fmtDate(w.post_date, { weekday: true });
  const sendChanges = async () => {
    const ok = await onChanges(w, note);
    if (ok) { setAsking(false); setNote(''); }
  };

  const actions = canAct ? (
    <>
      {(state === 'waiting' || state === 'changes') && (
        <Button icon={CheckCircle2} loading={busy === `${w.week_key}:approve`} disabled={!!busy}
          onClick={() => onApprove(w)}>
          Approve this week
        </Button>
      )}
      {state === 'approved' && (
        <Button variant="secondary" size="sm" icon={Undo2} loading={busy === `${w.week_key}:unapprove`} disabled={!!busy}
          onClick={() => onUnapprove(w)}>
          Withdraw approval
        </Button>
      )}
      {state !== 'out' && (
        <Button variant="secondary" size="sm" icon={MessageSquare} aria-expanded={asking}
          onClick={() => { setAsking((v) => !v); setOpen(true); }}>
          Ask for changes
        </Button>
      )}
    </>
  ) : null;

  return (
    <Card tone={CARD_TONE[state] || 'default'} id={`week-${w.week_key}`}
      title={title}
      what={w.topic || p.topic || 'No topic written'}
      actions={actions}
      bodyClassName="pt-2">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {pill && <Pill tone={pill.tone} icon={pill.icon}>{pill.label}</Pill>}
          {kindName(p.kind) && <Pill tone="slate">{kindName(p.kind)}</Pill>}
          {past && <Pill tone="gray">Date has passed</Pill>}
          {w.updated_at && (
            <span className="text-sm text-slate-500" title={fmtDate(w.updated_at, { time: true })}>
              Plan last changed {fmtRel(w.updated_at)}
            </span>
          )}
        </div>

        {/* Why it is in this state, in one line. */}
        {state === 'approved' && (
          <p className="text-[15px] text-emerald-800">
            Approved{w.approved_by ? ` by ${w.approved_by}` : ''}{w.approved_at ? ` on ${fmtDate(w.approved_at, { time: true })}` : ''}.
            {upcoming ? ' The social agent will schedule exactly what you see.' : ''}
          </p>
        )}
        {state === 'out' && (
          <p className="text-[15px] text-sky-800">Already scheduled or live: it was approved in a chat before this page existed.</p>
        )}
        {state === 'changes' && (
          <Callout tone="warn" title={`You asked for changes${w.change_at ? ` on ${fmtDate(w.change_at, { time: true })}` : ''}`}>
            {w.change_note ? <span className="whitespace-pre-wrap">“{w.change_note}”</span> : null}
            <span className="mt-1 block">The social agent redoes this week on its next run, then it comes back here for your OK.</span>
          </Callout>
        )}
        {facts.changedAfterOk && state === 'waiting' && (
          <Callout tone="attention" title="Changed after you approved it">
            The social agent changed this week after your OK, so it needs a fresh look before anything is scheduled.
          </Callout>
        )}
        {state === 'instagram-only' && (
          <Callout tone="info" title="Instagram only: nothing to approve">
            This week had Instagram posts only. Instagram is paused, so nothing from this week will be posted.
          </Callout>
        )}
        {staleNote && (
          <Callout tone="attention" title="This week changed while you were looking">
            The social agent changed it after this page loaded, so your OK was not saved.
            The new version is shown below: please read it again before approving.
          </Callout>
        )}

        {asking && canAct && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
            <label htmlFor={noteId} className="text-[15px] font-semibold text-slate-800">What should change?</label>
            <p className="text-sm text-slate-500">The social agent reads this on its next run and redoes the week.</p>
            <textarea id={noteId} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
              placeholder="For example: use a fresh photo, make the caption shorter, post on Thursday instead"
              className="mt-2 w-full rounded-xl border border-slate-300 bg-white p-3 text-base text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
            <div className="mt-2 flex flex-wrap gap-2">
              <Button icon={MessageSquare} disabled={!!busy || !note.trim()} loading={busy === `${w.week_key}:changes`} onClick={sendChanges}>
                Send to the social agent
              </Button>
              <Button variant="ghost" onClick={() => { setAsking(false); setNote(''); }}>Cancel</Button>
            </div>
          </div>
        )}

        {p.notes && open && <TextBlock text={p.notes} tone="amber" label="Note from the social agent" lines={4} />}

        {state !== 'instagram-only' && (
          <>
            {!open && (
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                {facts.hasLinkedIn && <ResultSummary icon={Linkedin} name="LinkedIn" result={res.linkedin} past={past} />}
                {facts.hasYouTube && <ResultSummary icon={Youtube} name="YouTube" result={res.youtube} past={past} />}
                <span className="inline-flex items-center gap-1.5 text-slate-500"><Instagram size={15} aria-hidden="true" /> Instagram: Paused</span>
              </div>
            )}
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
              className="-ml-2 inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-[15px] font-semibold text-navy-600 hover:bg-navy-50">
              {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
              {open ? 'Hide the posts' : 'Show the posts'}
            </button>
            {open && (
              // LinkedIn (the main post) gets the wide column; YouTube and the Instagram note sit beside it.
              <div className={cx('grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]', busyHere && 'opacity-70')}>
                {facts.hasLinkedIn
                  ? <LinkedInPanel li={p.linkedin || {}} result={res.linkedin} past={past} />
                  : <EmptyPanel icon={Linkedin} name="LinkedIn" text="No LinkedIn post this week." />}
                <div className="flex min-w-0 flex-col gap-3">
                  <YouTubePanel yt={p.youtube || {}} result={res.youtube} past={past} />
                  <InstagramPaused />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function EmptyPanel({ icon: Icon, name, text }) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <span className="mb-2 inline-flex items-center gap-2 text-[16px] font-semibold text-slate-900">
        <Icon size={18} className="text-navy" aria-hidden="true" /> {name}
      </span>
      <p className="text-[15px] text-slate-500">{text}</p>
    </div>
  );
}

function ResultSummary({ icon: Icon, name, result, past }) {
  const status = result?.status || 'planned';
  const s = past && status === 'planned' ? { name: 'No post recorded', tone: 'amber' } : platformStatus(status);
  return (
    <span className="inline-flex items-center gap-1.5 text-slate-700">
      <Icon size={15} aria-hidden="true" className="text-navy" /> {name}:
      <Pill tone={s.tone}>{s.name}</Pill>
      {safeUrl(result?.url) && <OutLink href={result.url}>open</OutLink>}
    </span>
  );
}
