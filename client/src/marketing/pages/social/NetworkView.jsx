// "LinkedIn network" part of the Social & LinkedIn page: a port of the factory app's
// LinkedIn connections page (tabs Send today / Thank you / Groups & posts / Grow / All people),
// using the same /api/linkedin endpoints and the same tick + undo behaviour.
// LinkedIn is read-only for the agents: there are NO automation buttons here. She does every
// click on LinkedIn herself; this page only shows the work and keeps her ticks.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Check, CheckCircle2, ExternalLink, HeartHandshake, Lightbulb, List, Star, Undo2, UserPlus, Users, X,
} from 'lucide-react';
import api, { errorText, useApi } from '../../api';
import {
  Button, Callout, Card, CopyButton, Empty, ErrorBox, InfoTip, Loading, Pill, ProgressBar, Section, Stat, StatGrid, Tabs,
  fmtDate, fmtNum, fmtRel, plural, useToast,
} from '../../ui';
import { TextBlock, scheduleWords, useChoiceParam, useSetParams } from './shared';
import {
  PostedDialog, ProfileButton, SkipDialog, Who, ideaKind,
} from './linkedinBits';
import GroupsTab from './GroupsTab';
import PeopleTab from './PeopleTab';

const LI_TABS = ['send', 'thank', 'groups', 'grow', 'all'];
const PARAM_DEFAULTS = { li: 'send', who: 'unsent' };

export default function NetworkView({ li, linkedinAgent, refreshKey }) {
  const toast = useToast();
  const tab = useChoiceParam('li', LI_TABS);
  const setParams = useSetParams(PARAM_DEFAULTS);
  const people = useApi('/linkedin/people', { enabled: tab === 'all' });
  const [busy, setBusy] = useState('');
  const [hidden, setHidden] = useState(() => new Set());   // ticked cards, hidden until the fresh list arrives
  const [skipFor, setSkipFor] = useState(null);
  const [postedFor, setPostedFor] = useState(null);

  useEffect(() => { setHidden(new Set()); }, [li.data]);
  useEffect(() => { if (refreshKey && tab === 'all') people.reload(); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** One tick or undo: POST, say so, then reload the lists (same calls as the old page). */
  const post = useCallback(async (key, url, body, okMessage, hideKey) => {
    setBusy(key);
    try {
      await api.post(url, body || {});
      if (hideKey) setHidden((h) => new Set(h).add(hideKey));
      toast(okMessage);
      li.reload();
      if (people.data) people.reload();
      return true;
    } catch (e) {
      toast(errorText(e), { tone: 'error' });
      return false;
    } finally {
      setBusy('');
    }
  }, [li, people, toast]);

  const d = li.data;
  if (li.loading) return <Loading label="Loading your LinkedIn work…" rows={5} />;
  if (li.error && !d) return <ErrorBox error={li.error} onRetry={li.reload} title="Could not load the LinkedIn page" />;
  if (!d) return null;

  const st = d.stats || {};
  const groups = Array.isArray(d.groups) ? d.groups : [];
  const posts = Array.isArray(d.posts) ? d.posts : [];
  const ideas = Array.isArray(d.ideas) ? d.ideas : [];
  const readyPosts = posts.filter((p) => p.status === 'ready');
  // InMail ideas need Sales Navigator (cancelled 30 Dec), so they do not count as waiting work.
  const openIdeas = ideas.filter((i) => !i.done_at && i.kind !== 'inmail');
  const send = (d.send || []).filter((p) => !hidden.has(`sent${p.id}`));
  const thank = (d.thank || []).filter((p) => !hidden.has(`th${p.id}`));
  const acceptRate = st.sent ? Math.round((st.accepted / st.sent) * 100) : null;
  const goPeople = (who) => setParams({ li: 'all', who });

  const onSkip = async (p, reason) => {
    const ok = await post(`skip${p.id}`, `/linkedin/people/${p.id}/skip`, { reason }, `${p.person} skipped. Put them back any time from All people.`, `sent${p.id}`);
    if (ok) setSkipFor(null);
  };
  const onPosted = async (p, where) => {
    const ok = await post(`p${p.post_key}`, `/linkedin/posts/${encodeURIComponent(p.post_key)}/status`, { status: 'posted', posted_in: where }, 'Marked as posted.');
    if (ok) setPostedFor(null);
  };

  return (
    <div className="space-y-8">
      <Section
        title="LinkedIn network"
        what={`Who to invite today, who to thank, groups to post in, and ideas. The LinkedIn agent fills this ${linkedinAgent?.schedule ? scheduleWords(linkedinAgent.schedule) : 'every few evenings'}. It only reads LinkedIn: you do every click there yourself.`}
        info="Nothing on this page acts on LinkedIn. Ticks here only record what you did, so the agent knows who to check and who to thank.">
        <div className="space-y-5">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <Card
              title={d.room > 0 ? `You can send ${plural(d.room, 'more invitation')} today` : 'Enough invitations for today'}
              what="Your safe limits: 15 a day and 80 a week. Only the invitations you tick here count."
              info="LinkedIn restricts accounts that send many invitations nobody answers. 15 a day and 80 a week keeps you well under LinkedIn's limit of about 100 a week."
              tone={d.room > 0 ? 'default' : 'ok'}>
              <div className="space-y-4">
                <ProgressBar label="Sent today" value={st.sent_today ?? 0} max={d.daily} tone={st.sent_today >= d.daily ? 'green' : 'navy'} />
                <ProgressBar label="Sent in the last 7 days" value={st.sent_7d ?? 0} max={d.weeklyCap} tone={st.sent_7d >= d.weeklyCap ? 'accent' : 'navy'} />
              </div>
            </Card>
            <Card title="When the LinkedIn agent last looked" what="It reads who accepted, then adds new people, notes and thank-you messages.">
              {d.lastCheck ? (
                <div className="space-y-1 text-[15px] text-slate-700">
                  <p>
                    <span className="font-semibold text-slate-900">{fmtRel(d.lastCheck.checked_at)}</span>
                    <span className="text-slate-500"> ({fmtDate(d.lastCheck.checked_at, { time: true })})</span>
                  </p>
                  {d.lastCheck.note && <p>Result: {d.lastCheck.note}.</p>}
                  {(d.lastCheck.pending !== null && d.lastCheck.pending !== undefined) && (
                    <p className="text-slate-500">{plural(d.lastCheck.pending, 'invitation')} still showed as waiting on LinkedIn.</p>
                  )}
                  {st.added_today > 0 && <p>{plural(st.added_today, 'new person', 'new people')} added in the last day.</p>}
                  {linkedinAgent?.schedule && <p className="text-slate-500">It runs {scheduleWords(linkedinAgent.schedule)}.</p>}
                </div>
              ) : (
                <p className="text-[15px] text-slate-500">The LinkedIn agent has not checked yet. Its first check fills this in.</p>
              )}
            </Card>
          </div>

          <StatGrid cols={4}>
            <Stat value={st.pending} label="Invited, no answer yet" meaning="invitations still waiting for them to accept" onClick={() => goPeople('pending')} cta="See who" />
            <Stat value={st.accepted} label="Accepted" tone="green"
              meaning={acceptRate !== null ? `${acceptRate}% of the ${fmtNum(st.sent)} invitations sent so far` : 'people who accepted'}
              onClick={() => goPeople('connected')} cta="See who" />
            <Stat value={st.thanked} label="Thanked" tone="green" meaning="accepted and sent their thank-you" onClick={() => goPeople('thanked')} cta="See who" />
            <Stat value={st.unsent_left} label="Left to invite" tone={st.unsent_left < 40 ? 'amber' : 'navy'}
              meaning="people found but not invited yet" onClick={() => goPeople('unsent')} cta="See who" />
          </StatGrid>
        </div>
      </Section>

      <div className="space-y-5">
        <Tabs label="LinkedIn work" value={tab} onChange={(v) => setParams({ li: v })} tabs={[
          { id: 'send', label: 'Send today', icon: UserPlus, count: send.length },
          { id: 'thank', label: 'Thank you', icon: HeartHandshake, count: thank.length },
          { id: 'groups', label: 'Groups & posts', icon: Users, count: readyPosts.length },
          { id: 'grow', label: 'Grow', icon: Lightbulb, count: openIdeas.length },
          { id: 'all', label: 'All people', icon: List, count: st.total },
        ]} />

        {tab === 'send' && (
          <SendTab d={d} send={send} busy={busy} post={post} onSkip={setSkipFor} />
        )}
        {tab === 'thank' && (
          <ThankTab d={d} thank={thank} busy={busy} post={post} />
        )}
        {tab === 'groups' && (
          <GroupsTab groups={groups} posts={posts} busy={busy} post={post} onPosted={setPostedFor} />
        )}
        {tab === 'grow' && (
          <GrowTab ideas={ideas} busy={busy} post={post} />
        )}
        {tab === 'all' && (
          <PeopleTab people={people} busy={busy} post={post} onSkip={setSkipFor} />
        )}
      </div>

      <SkipDialog person={skipFor} onClose={() => setSkipFor(null)} onSkip={onSkip} busy={!!skipFor && busy === `skip${skipFor.id}`} />
      <PostedDialog post={postedFor} groups={groups.filter((g) => g.status === 'joined')} onClose={() => setPostedFor(null)}
        onPosted={onPosted} busy={!!postedFor && busy === `p${postedFor.post_key}`} />
    </div>
  );
}

// ── Send today ──────────────────────────────────────────────────────────────

function Steps({ title, steps, children }) {
  return (
    <Callout tone="info" title={title}>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
        {steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {children}
    </Callout>
  );
}

function SendTab({ d, send, busy, post, onSkip }) {
  const notFound = d.notFound || [];
  const sentToday = d.sentToday || [];
  return (
    <div className="space-y-4">
      <Steps title="Send these invitations by hand on LinkedIn, then tick them here." steps={[
        <>Press <b>Open profile</b> (or <b>Find on LinkedIn</b> when the saved link is an old Sales Navigator one).</>,
        <>Press <b>Connect</b>. If the big button says Follow or Following, use <b>More</b>, then <b>Connect</b>.</>,
        <>Press <b>Send without a note</b>, unless the card is marked <Star size={14} className="inline -mt-0.5 text-amber-600" aria-hidden="true" /> <b>Use a note</b>: your free account allows only a few notes a month.</>,
        <>Check the button now says <b>Pending</b>, then press <b>I sent it</b> here.</>,
      ]} />

      {d.room === 0 && (
        <Callout tone="ok" title="That's enough for today">
          You have reached {fmtNum(d.daily)} a day or {fmtNum(d.weeklyCap)} a week. More tomorrow.
        </Callout>
      )}

      {notFound.length > 0 && (
        <Callout tone="warn" title={`${plural(notFound.length, 'person', 'people')} ticked as sent, but LinkedIn does not show them waiting`}>
          Probably Follow was pressed instead of Connect, or they turned it down. Put them back in the list to send again:
          <div className="mt-3 flex flex-wrap gap-2">
            {notFound.map((p) => (
              <Button key={p.id} variant="secondary" size="sm" icon={Undo2} loading={busy === `nf${p.id}`} disabled={!!busy}
                onClick={() => post(`nf${p.id}`, `/linkedin/people/${p.id}/sent`, { undo: true }, `${p.person} is back in the list.`)}>
                {p.person}{p.company ? ` · ${p.company}` : ''}
              </Button>
            ))}
          </div>
        </Callout>
      )}

      {!send.length && d.room > 0 && (
        <Empty icon={UserPlus} title="Nobody left to invite today">
          The LinkedIn agent adds new people on its next run. People planned for later dates appear on their day.
        </Empty>
      )}

      {send.map((p) => (
        <Card key={p.id} tone={p.use_note ? 'warn' : 'default'}>
          <div className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <Who p={p} />
              <div className="flex shrink-0 flex-wrap gap-2">
                <ProfileButton p={p} />
                <Button size="sm" icon={Check} loading={busy === `sent${p.id}`} disabled={!!busy}
                  onClick={() => post(`sent${p.id}`, `/linkedin/people/${p.id}/sent`, {}, `Ticked: invitation sent to ${p.person}.`, `sent${p.id}`)}>
                  I sent it
                </Button>
                <Button size="sm" variant="ghost" icon={X} disabled={!!busy} onClick={() => onSkip(p)} title="Not worth inviting">
                  Skip
                </Button>
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[15px] font-medium">
                {p.use_note
                  ? <span className="inline-flex items-center gap-1 text-amber-800"><Star size={16} aria-hidden="true" /> Use a note for this one: press Add a note and paste it.</span>
                  : <span className="text-slate-600">Send without a note. The note is here if you still have notes left this month:</span>}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <TextBlock text={p.note} className="flex-1" lines={5} empty="No note written for this person." />
                {p.note && <CopyButton text={p.note} label="Copy note" variant={p.use_note ? 'primary' : 'secondary'} />}
              </div>
            </div>
            {p.check_note && <p className="flex items-start gap-1.5 text-sm text-amber-800"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" /> {p.check_note}</p>}
            {p.why && <p className="text-sm text-slate-500">Why we think it's them: {p.why}</p>}
          </div>
        </Card>
      ))}

      {sentToday.length > 0 && (
        <Card title={`Ticked as sent today (${fmtNum(sentToday.length)})`} what="Ticked by mistake? Press Undo and they go back in the list.">
          <div className="flex flex-wrap gap-2">
            {sentToday.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 py-0.5 pl-3 text-[15px] text-emerald-900">
                <CheckCircle2 size={16} className="text-emerald-600" aria-hidden="true" />
                {p.person}{p.company ? ` · ${p.company}` : ''}
                <Button variant="ghost" size="sm" icon={Undo2} loading={busy === `u${p.id}`} disabled={!!busy}
                  onClick={() => post(`u${p.id}`, `/linkedin/people/${p.id}/sent`, { undo: true }, `Undone: ${p.person} is back in the list.`)}
                  aria-label={`Undo: ${p.person} was not sent`}>
                  Undo
                </Button>
              </span>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

// ── Thank you ───────────────────────────────────────────────────────────────

function ThankTab({ d, thank, busy, post }) {
  const recent = d.thankedRecent || [];
  return (
    <div className="space-y-4">
      <Steps title="These people accepted your invitation. Send each one their thank-you on LinkedIn, then tick it here." steps={[
        <>Press <b>Open profile</b> (or <b>Find on LinkedIn</b>), then <b>Message</b>.</>,
        <>Press <b>Copy message</b> here and paste it. Each message was written for that person.</>,
        <>Send it on LinkedIn, then press <b>Thank-you sent</b> here.</>,
      ]} />

      {!thank.length && (
        <Empty icon={HeartHandshake} title="Nobody waiting for a thank-you">
          When someone accepts, the LinkedIn agent finds them on its next check and their message appears here.
        </Empty>
      )}

      {thank.map((p) => (
        <Card key={p.id} tone="ok">
          <div className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <Who p={p} />
                {p.accepted_on && <p className="mt-1 text-sm font-medium text-emerald-700">Accepted {fmtDate(p.accepted_on, { weekday: true })}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <ProfileButton p={p} />
                <Button size="sm" icon={Check} loading={busy === `th${p.id}`} disabled={!!busy}
                  onClick={() => post(`th${p.id}`, `/linkedin/people/${p.id}/thanked`, {}, `Ticked: thank-you sent to ${p.person}.`, `th${p.id}`)}>
                  Thank-you sent
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <TextBlock text={p.message} className="flex-1" lines={6} empty="Message not written yet: the agent writes it on its next run." />
              {p.message && <CopyButton text={p.message} label="Copy message" variant="primary" />}
            </div>
          </div>
        </Card>
      ))}

      {recent.length > 0 && (
        <Card title={`Thanked in the last 2 days (${fmtNum(recent.length)})`} what="Ticked by mistake? Press Undo.">
          <div className="flex flex-wrap gap-2">
            {recent.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 py-0.5 pl-3 text-[15px] text-slate-800">
                {p.person}
                <Button variant="ghost" size="sm" icon={Undo2} loading={busy === `tu${p.id}`} disabled={!!busy}
                  onClick={() => post(`tu${p.id}`, `/linkedin/people/${p.id}/thanked`, { undo: true }, `Undone: ${p.person} is back in Thank you.`)}
                  aria-label={`Undo the thank-you tick for ${p.person}`}>
                  Undo
                </Button>
              </span>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

// ── Grow ────────────────────────────────────────────────────────────────────

function IdeaCard({ i, busy, post }) {
  const done = !!i.done_at;
  const key = `i${i.idea_key}`;
  return (
    <Card tone={done ? 'muted' : 'default'}>
      <div className={done ? 'space-y-3 opacity-70' : 'space-y-3'}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone="navy">{ideaKind(i.kind)}</Pill>
              {i.day && <span className="text-sm text-slate-500">Suggested {fmtDate(i.day, { year: false })}</span>}
              {done && <Pill tone="green" icon={CheckCircle2}>Done</Pill>}
            </div>
            <p className="text-[15px] text-slate-900">{i.text}</p>
            {i.person && (
              <p className="text-sm text-slate-600">
                For: {i.profile_url && !/linkedin\.com\/sales\//i.test(i.profile_url)
                  ? <a href={i.profile_url} target="_blank" rel="noopener noreferrer" className="font-medium text-navy-600 hover:underline">{i.person}</a>
                  : i.person}
                {i.company ? ` · ${i.company}` : ''}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {i.link && /^https?:\/\//i.test(i.link) && (
              <Button href={i.link} variant="secondary" size="sm" icon={ExternalLink}>Open</Button>
            )}
            <Button size="sm" variant={done ? 'ghost' : 'secondary'} icon={done ? Undo2 : Check} loading={busy === key} disabled={!!busy}
              onClick={() => post(key, `/linkedin/ideas/${encodeURIComponent(i.idea_key)}/done`, done ? { undo: true } : {}, done ? 'Undone.' : 'Ticked as done.')}>
              {done ? 'Undo' : 'Done'}
            </Button>
          </div>
        </div>
        {i.copy_text && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <TextBlock text={i.copy_text} className="flex-1" lines={5} />
            <CopyButton text={i.copy_text} />
          </div>
        )}
      </div>
    </Card>
  );
}

function GrowTab({ ideas, busy, post }) {
  const open = ideas.filter((i) => !i.done_at && i.kind !== 'inmail');
  const inmail = ideas.filter((i) => !i.done_at && i.kind === 'inmail');
  const done = ideas.filter((i) => i.done_at);
  return (
    <div className="space-y-4">
      <Callout tone="info" title="Ideas to grow your network from people who already know PHE. Do them by hand on LinkedIn, then tick them off.">
        The LinkedIn agent suggests new ideas on its runs. Ideas you ticked stay here for 2 days, so you can undo.
      </Callout>

      {!ideas.length && (
        <Empty icon={Lightbulb} title="No ideas yet">
          They come once people accept your invitations and you have thanked them.
        </Empty>
      )}

      {open.map((i) => <IdeaCard key={i.idea_key} i={i} busy={busy} post={post} />)}

      {inmail.length > 0 && (
        <details className="rounded-2xl border border-slate-200 bg-white px-4 shadow-sm">
          <summary className="flex min-h-[52px] cursor-pointer flex-wrap items-center gap-2 text-[16px] font-semibold text-slate-900">
            InMail messages ({fmtNum(inmail.length)})
            <span className="text-sm font-normal text-slate-500">need Sales Navigator, which you cancelled on 30 Dec</span>
          </summary>
          <div className="space-y-4 pb-4">
            <p className="text-[15px] text-slate-600">
              InMail lets you write to someone you are not connected with, but only on a paid LinkedIn plan.
              You can still copy a text and send it as a normal message after the person accepts your invitation.
            </p>
            {inmail.map((i) => <IdeaCard key={i.idea_key} i={i} busy={busy} post={post} />)}
          </div>
        </details>
      )}

      {done.length > 0 && (
        <div className="space-y-3">
          <h3 className="flex items-center gap-1 text-[17px] font-semibold text-slate-700">
            Done in the last 2 days ({fmtNum(done.length)})
            <InfoTip title="Done ideas">Ideas you ticked as done stay here for 2 days so you can undo a tick.</InfoTip>
          </h3>
          {done.map((i) => <IdeaCard key={i.idea_key} i={i} busy={busy} post={post} />)}
        </div>
      )}
    </div>
  );
}
