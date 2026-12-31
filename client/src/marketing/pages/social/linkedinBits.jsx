// Small pieces for the LinkedIn network part of the Social & LinkedIn page.
// Data: GET /api/linkedin and /api/linkedin/people (server/src/routes/linkedin.js).
import { useEffect, useId, useState } from 'react';
import { Search } from 'lucide-react';
import { Button, Dialog, Pill, cx, fmtDate } from '../../ui';
import { OutLink } from './shared';

/** Where a person stands, worked out the same way as the old page. */
export function personStatus(p) {
  if (p.skipped_at) return 'skipped';
  if (p.thanked_at) return 'thanked';
  if (p.accepted_on) return 'accepted';
  if (p.sent_at) return 'pending';
  return 'unsent';
}

export const PERSON_STATUS = {
  unsent: { name: 'Not invited yet', tone: 'slate', what: 'No invitation sent yet.' },
  pending: { name: 'Invited, no answer yet', tone: 'navy', what: 'You sent the invitation; they have not accepted yet.' },
  accepted: { name: 'Accepted, not thanked yet', tone: 'amber', what: 'They accepted. Send the thank-you message.' },
  thanked: { name: 'Thanked', tone: 'green', what: 'They accepted and you sent the thank-you.' },
  skipped: { name: 'Skipped', tone: 'gray', what: 'Left out: not worth inviting.' },
};

/** A status pill with its date, e.g. "Accepted 30 Dec". */
export function PersonStatusPill({ p }) {
  const st = personStatus(p);
  const s = PERSON_STATUS[st];
  const day = { pending: p.sent_at, accepted: p.accepted_on, thanked: p.thanked_at, skipped: p.skipped_at }[st];
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Pill tone={s.tone} title={s.what}>{s.name}</Pill>
      {day && <span className="text-sm text-slate-500">{`${st === 'pending' ? 'Sent ' : ''}${fmtDate(day, { year: false })}`}</span>}
      {st === 'skipped' && p.skip_reason && <span className="text-sm text-slate-500">{p.skip_reason}</span>}
    </span>
  );
}

export const AREA = {
  kitchen: 'Commercial kitchen & hotels',
  food: 'Food & packaging machines',
  pharma: 'Pharma & lab equipment',
  industrial: 'Industrial heating & boilers',
  all: 'All groups',
};
export const areaName = (a) => AREA[a] || a || '';

export const POST_KIND = { tip: 'Useful tip', flyer: 'Flyer', question: 'Question', invite: 'Expo invite', photo: 'Product photo' };

export const IDEA_KIND = {
  intro: 'Introduction', comment: 'Comment', 'page-invite': 'Invite to follow the page', 'page-follow': 'Page follow',
  'group-post': 'Group post', group: 'Group', thank: 'Thank-you', reshare: 'Reshare', inmail: 'InMail', fix: 'Fix a record',
  tip: 'Tip', general: 'General', meet: 'Meeting', event: 'Event', expo: 'Expo', post: 'Post', profile: 'Your profile',
  accept: 'Accept invitations', invites: 'Invitations', invite: 'Invitation', page: 'Company page', check: 'Check', message: 'Message',
};
export const ideaKind = (k) => IDEA_KIND[k] || (k ? k.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : 'Idea');

// Some people were found with Sales Navigator; their saved link opens Sales Navigator, which
// she cancelled on 30 Dec 2026. For them the page offers a plain LinkedIn search instead.
export const isSalesNavLink = (url) => /linkedin\.com\/sales\//i.test(String(url || ''));
export function findOnLinkedIn(p) {
  const company = String(p.company || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const words = [p.person, company].filter(Boolean).join(' ').trim();
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(words)}`;
}

/** The profile button: "Open profile", or "Find on LinkedIn" when the saved link is a Sales Navigator one. */
export function ProfileButton({ p, size = 'sm' }) {
  if (isSalesNavLink(p.profile_url)) {
    return <Button href={findOnLinkedIn(p)} variant="secondary" size={size} icon={Search}>Find on LinkedIn</Button>;
  }
  return <Button href={p.profile_url} variant="secondary" size={size}>Open profile</Button>;
}

/** Name (link), job · company, list · place. */
export function Who({ p, className }) {
  const salesNav = isSalesNavLink(p.profile_url);
  return (
    <div className={cx('min-w-0', className)}>
      {salesNav
        ? <span className="text-[16px] font-semibold text-slate-900">{p.person}</span>
        : <OutLink href={p.profile_url} className="text-[16px] font-semibold">{p.person}</OutLink>}
      <div className="text-[15px] text-slate-700">{[p.title, p.company].filter(Boolean).join(' · ')}</div>
      <div className="text-sm text-slate-500">{[p.list_name, p.place].filter(Boolean).join(' · ')}</div>
      {salesNav && (
        <p className="mt-1 text-sm text-amber-800">
          Their saved link opens Sales Navigator, which you cancelled on 30 Dec. Use Find on LinkedIn instead.
        </p>
      )}
    </div>
  );
}

/** "Skip this person?" with an optional reason (replaces the old browser prompt). */
export function SkipDialog({ person, onClose, onSkip, busy }) {
  const [reason, setReason] = useState('');
  const id = useId();
  useEffect(() => { setReason(''); }, [person]);
  return (
    <Dialog open={!!person} onClose={onClose} title={person ? `Skip ${person.person}?` : ''}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={() => onSkip(person, reason)}>Skip this person</Button>
        </>
      )}>
      <p>They leave the invitation list. You can put them back from All people.</p>
      <label htmlFor={id} className="mt-3 block text-sm font-semibold text-slate-700">Why? (optional)</label>
      <input id={id} type="text" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)}
        placeholder="For example: wrong person, not a buyer"
        className="mt-1 h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
    </Dialog>
  );
}

/** "Which group did you post it in?" (optional), with her joined groups as suggestions. */
export function PostedDialog({ post, groups, onClose, onPosted, busy }) {
  const [where, setWhere] = useState('');
  const id = useId();
  const listId = useId();
  useEffect(() => { setWhere(''); }, [post]);
  return (
    <Dialog open={!!post} onClose={onClose} title="Mark this post as posted"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={() => onPosted(post, where)}>Mark as posted</Button>
        </>
      )}>
      <p className="font-medium text-slate-800">{post?.title}</p>
      <label htmlFor={id} className="mt-3 block text-sm font-semibold text-slate-700">Which group did you post it in? (optional)</label>
      <input id={id} type="text" list={listId} value={where} maxLength={300} onChange={(e) => setWhere(e.target.value)}
        placeholder="Start typing a group name"
        className="mt-1 h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
      <datalist id={listId}>
        {(groups || []).map((g) => <option key={g.group_key} value={g.name} />)}
      </datalist>
    </Dialog>
  );
}
