// LinkedIn network → "Groups & posts": find groups, keep each group's status, and the ready-made
// posts for them. Same endpoints and ticks as the old page:
//   POST /api/linkedin/groups/:key/status { status: suggested | requested | joined | skip }
//   POST /api/linkedin/posts/:key/status  { status: ready | posted | skip, posted_in? }
import { Check, Download, ImageOff, Search, Undo2, Users } from 'lucide-react';
import {
  Button, Callout, Card, CopyButton, Empty, Pill, cx, fmtDate, fmtNum,
} from '../../ui';
import { Chips, OutLink, TextBlock, safeUrl, useChoiceParam, useSetParams } from './shared';
import { POST_KIND, areaName } from './linkedinBits';

const GROUP_STATUS = [
  { id: 'suggested', label: 'To join' },
  { id: 'requested', label: 'Requested' },
  { id: 'joined', label: 'Joined' },
  { id: 'skip', label: 'Skip' },
];
const POST_FILTERS = ['ready', 'posted', 'all'];
const DEFAULTS = { gp: 'ready' };

function GroupRow({ g, busy, post }) {
  const meta = [areaName(g.area), g.region, g.members ? `${fmtNum(g.members)} members` : null].filter(Boolean).join(' · ');
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0 space-y-0.5">
        <OutLink href={g.url} className="text-[16px]">{g.name}</OutLink>
        {meta && <div className="text-sm text-slate-500">{meta}</div>}
        {g.why && <div className="text-[15px] text-slate-600">{g.why}</div>}
        {g.rules && <div className="text-sm text-amber-800">Group rules: {g.rules}</div>}
      </div>
      <div role="group" aria-label={`Status of ${g.name}`} className="flex shrink-0 flex-wrap gap-1.5">
        {GROUP_STATUS.map((s) => {
          const on = g.status === s.id;
          const key = `g${g.group_key}${s.id}`;
          return (
            <button key={s.id} type="button" aria-pressed={on} disabled={!!busy || on}
              onClick={() => post(key, `/linkedin/groups/${encodeURIComponent(g.group_key)}/status`, { status: s.id }, `${g.name}: ${s.label}.`)}
              className={cx('inline-flex min-h-[44px] items-center rounded-xl border px-3 text-sm font-semibold transition disabled:cursor-default',
                on ? 'border-navy bg-navy text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60')}>
              {busy === key ? 'Saving…' : s.label}
            </button>
          );
        })}
      </div>
    </li>
  );
}

function PostCard({ p, busy, post, onPosted }) {
  const key = `p${p.post_key}`;
  const img = safeUrl(p.image);
  const url = `/linkedin/posts/${encodeURIComponent(p.post_key)}/status`;
  return (
    <Card tone={p.status === 'ready' ? 'default' : 'muted'} title={p.title}
      actions={<Pill tone="slate">{POST_KIND[p.kind] || p.kind || 'Post'}</Pill>}>
      <div className={cx('space-y-3', p.status !== 'ready' && 'opacity-80')}>
        <p className="text-sm text-slate-500">
          For: {areaName(p.area) || 'any group'}
          {p.status === 'posted' && ` · posted ${fmtDate(p.posted_at, { year: false, fallback: '' })}${p.posted_in ? ` in ${p.posted_in}` : ''}`}
          {p.status === 'skip' && ' · skipped'}
        </p>
        {img ? (
          <div>
            <img src={img} alt={`Picture for the post: ${p.title}`} loading="lazy"
              className="max-h-56 rounded-lg border border-slate-200 bg-slate-50 object-contain" />
            <a href={img} download className="mt-1 inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-navy-600 hover:underline">
              <Download size={16} aria-hidden="true" /> Download the picture
            </a>
          </div>
        ) : (
          <p className="inline-flex items-center gap-1.5 text-sm text-slate-500"><ImageOff size={15} aria-hidden="true" /> Text only, no picture.</p>
        )}
        <TextBlock text={p.body} lines={6} />
        <div className="flex flex-wrap gap-2">
          <CopyButton text={p.body} label="Copy post" variant={p.status === 'ready' ? 'primary' : 'secondary'} />
          {p.status !== 'posted' ? (
            <Button variant="secondary" size="sm" icon={Check} disabled={!!busy} onClick={() => onPosted(p)}>Posted</Button>
          ) : (
            <Button variant="ghost" size="sm" icon={Undo2} loading={busy === key} disabled={!!busy}
              onClick={() => post(key, url, { status: 'ready' }, 'Back to ready.')}>
              Not posted
            </Button>
          )}
          {p.status === 'ready' && (
            <Button variant="ghost" size="sm" loading={busy === `${key}skip`} disabled={!!busy}
              onClick={() => post(`${key}skip`, url, { status: 'skip' }, 'Skipped: it is taken off the ready list.')}>
              Skip
            </Button>
          )}
          {p.status === 'skip' && (
            <Button variant="ghost" size="sm" icon={Undo2} loading={busy === key} disabled={!!busy}
              onClick={() => post(key, url, { status: 'ready' }, 'Back to ready.')}>
              Use it after all
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

export default function GroupsTab({ groups, posts, busy, post, onPosted }) {
  const filter = useChoiceParam('gp', POST_FILTERS);
  const setParams = useSetParams(DEFAULTS);
  const searches = groups.filter((g) => String(g.group_key).startsWith('search-'));
  const real = groups.filter((g) => !String(g.group_key).startsWith('search-'));
  const by = (s) => real.filter((g) => g.status === s);
  const counts = {
    ready: posts.filter((p) => p.status === 'ready').length,
    posted: posts.filter((p) => p.status === 'posted').length,
    all: posts.length,
  };
  const shownPosts = filter === 'all' ? posts : posts.filter((p) => p.status === filter);

  return (
    <div className="space-y-6">
      <Callout tone="info" title="Join useful groups and post in them by hand. The agent only suggests; you do every click on LinkedIn.">
        Groups remove pure adverts, so post the useful tips and questions first, about one post per group a week.
      </Callout>

      <Card title="Step 1: Find groups to join"
        what="Each button opens LinkedIn's group search. Join groups with a few thousand members where machine builders, purchase heads or engineers post. Skip job-seeker groups.">
        {searches.length ? (
          <div className="flex flex-wrap gap-2">
            {searches.map((g) => (
              <Button key={g.group_key} href={g.url} variant="secondary" size="sm" icon={Search} title={g.why || undefined}>
                {String(g.name || '').replace(/^Search:\s*/i, '')}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-[15px] text-slate-500">No group searches suggested yet. The LinkedIn agent adds them on its runs.</p>
        )}
        <p className="mt-3 text-sm text-slate-500">Some groups need the owner's approval: mark those Requested. The agent sees the groups you joined and writes posts for them.</p>
      </Card>

      <Card title={`Step 2: Your groups (${fmtNum(by('joined').length)} joined)`}
        what="Keep each group's status up to date with the buttons on the right.">
        {!real.length ? (
          <Empty icon={Users} title="No groups yet">Join a few from the searches above; the agent lists them here on its next run.</Empty>
        ) : (
          <div className="space-y-6">
            {[['requested', 'Asked to join, waiting for the group'], ['suggested', 'Suggested to join']].map(([s, label]) => (
              by(s).length > 0 && (
                <div key={s}>
                  <h4 className="mb-3 text-[15px] font-semibold text-slate-700">{label} ({fmtNum(by(s).length)})</h4>
                  <ul className="divide-y divide-slate-100">
                    {by(s).map((g) => <GroupRow key={g.group_key} g={g} busy={busy} post={post} />)}
                  </ul>
                </div>
              )
            ))}
            {by('joined').length > 0 && (
              // A long list she rarely changes: folded when there are many, so Step 3 stays close.
              <details className="rounded-xl border border-slate-200 px-3" open={by('joined').length <= 6}>
                <summary className="flex min-h-[44px] cursor-pointer items-center text-[15px] font-semibold text-navy-600">
                  Groups you joined ({fmtNum(by('joined').length)})
                </summary>
                <ul className="divide-y divide-slate-100 pb-3">
                  {by('joined').map((g) => <GroupRow key={g.group_key} g={g} busy={busy} post={post} />)}
                </ul>
              </details>
            )}
            {by('skip').length > 0 && (
              <details className="rounded-xl border border-slate-200 px-3">
                <summary className="flex min-h-[44px] cursor-pointer items-center text-[15px] font-semibold text-navy-600">
                  Skipped groups ({fmtNum(by('skip').length)})
                </summary>
                <ul className="divide-y divide-slate-100 pb-3">
                  {by('skip').map((g) => <GroupRow key={g.group_key} g={g} busy={busy} post={post} />)}
                </ul>
              </details>
            )}
          </div>
        )}
      </Card>

      <section aria-label="Posts for your groups" className="space-y-4">
        <div>
          <h3 className="text-[18px] font-semibold text-slate-900">Step 3: Posts for your groups</h3>
          <p className="mt-0.5 text-[15px] text-slate-600">Copy the text, download the picture if there is one, post it in a group on LinkedIn, then press Posted.</p>
        </div>
        <Chips label="Which posts" value={filter} onChange={(v) => setParams({ gp: v })} options={[
          { id: 'ready', label: 'Ready to post', count: counts.ready },
          { id: 'posted', label: 'Posted', count: counts.posted },
          { id: 'all', label: 'All', count: counts.all },
        ]} />
        {!shownPosts.length ? (
          <Empty icon={Users} title={filter === 'ready' ? 'No posts ready' : filter === 'posted' ? 'Nothing posted yet' : 'No posts yet'}>
            {filter === 'posted'
              ? 'Posts you mark as posted appear here.'
              : 'The LinkedIn agent writes new posts for the groups you joined on its next run.'}
          </Empty>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {shownPosts.map((p) => <PostCard key={p.post_key} p={p} busy={busy} post={post} onPosted={onPosted} />)}
          </div>
        )}
      </section>
    </div>
  );
}
