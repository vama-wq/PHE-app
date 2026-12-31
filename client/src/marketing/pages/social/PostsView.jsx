// "Weekly posts" part of the Social & LinkedIn page.
//  1. The social plan from the database (GET /api/prospects/social) with Approve / Withdraw /
//     Ask for changes, the same plan_hash rule as before (see WeekCard.jsx).
//  2. From the Mac's social snapshot: the post calendar per platform, the next ideas in each
//     post series, and Runway credits used this week against the weekly cap.
import { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, CalendarDays, Instagram, Linkedin, ListChecks, Sparkles, Youtube } from 'lucide-react';
import api, { errorText } from '../../api';
import {
  Callout, Card, DataTable, Empty, ErrorBox, Freshness, KeyValue, Loading, Pill, ProgressBar, Section,
  fmtDate, fmtNum, fmtRel, istToday, plural, useQueryParam, useToast,
} from '../../ui';
import WeekCard, { kindName, platformStatus, weekFacts } from './WeekCard';
import { Chips, OutLink, safeUrl, scheduleWords, snapData } from './shared';

const WEEK_FILTERS = ['upcoming', 'past', 'all'];

// Bare India-time strings from the agent ("2026-11-18T19:28") are read as India time.
const istLocal = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s) ? `${s}+05:30` : s);

export default function PostsView({ plan, items, snapLoading, socialAgent }) {
  const toast = useToast();
  const [filterRaw, setFilter] = useQueryParam('weeks', 'upcoming');
  const filter = WEEK_FILTERS.includes(filterRaw) ? filterRaw : 'upcoming';
  const [busy, setBusy] = useState('');
  const [stale, setStale] = useState({});   // week_key → true after a 409 (the plan changed under her)
  const today = istToday();

  const weeks = useMemo(() => {
    const rows = Array.isArray(plan.data) ? plan.data : [];
    return rows.map((w) => ({ w, f: weekFacts(w, today) }));
  }, [plan.data, today]);

  const upcoming = weeks.filter((x) => x.f.upcoming);
  const past = weeks.filter((x) => !x.f.upcoming).reverse();   // newest first
  const groups = {
    waiting: upcoming.filter((x) => x.f.state === 'waiting'),
    changes: upcoming.filter((x) => x.f.state === 'changes'),
    ready: upcoming.filter((x) => x.f.state === 'approved' || x.f.state === 'out'),
    igOnly: upcoming.filter((x) => x.f.state === 'instagram-only'),
  };
  // Approved weeks whose date has passed with LinkedIn still "planned": nothing was recorded as posted.
  const noPostRecorded = past.filter((x) => x.f.hasLinkedIn && (x.f.state === 'approved')
    && (!x.w.results?.linkedin?.status || x.w.results.linkedin.status === 'planned'));

  const act = useCallback(async (w, path, body, okMessage) => {
    setBusy(`${w.week_key}:${path}`);
    try {
      await api.post(`/prospects/social/${encodeURIComponent(w.week_key)}/${path}`, body || {});
      setStale((s) => ({ ...s, [w.week_key]: undefined }));
      toast(okMessage);
      plan.reload();
      return true;
    } catch (e) {
      if (e.response?.status === 409) {
        // The agent changed the week after this page loaded it: reload and make her look again.
        setStale((s) => ({ ...s, [w.week_key]: true }));
        toast('This week changed since you opened it. It has been reloaded: please check it again.', { tone: 'error', ms: 6000 });
      } else {
        toast(errorText(e), { tone: 'error' });
      }
      plan.reload();
      return false;
    } finally {
      setBusy('');
    }
  }, [plan, toast]);

  // The hash sent is the one this page loaded and showed (never a fresh one).
  const onApprove = (w) => act(w, 'approve', { hash: w.plan_hash }, 'Approved. The social agent will schedule exactly what you saw.');
  const onUnapprove = (w) => act(w, 'unapprove', {}, 'Approval withdrawn. The agent will not schedule this week.');
  const onChanges = (w, note) => act(w, 'changes', { note }, 'Sent to the social agent. It redoes this week on its next run.');

  const card = (x, defaultOpen) => (
    <WeekCard key={x.w.week_key} week={x.w} facts={x.f} busy={busy} staleNote={stale[x.w.week_key]}
      onApprove={onApprove} onUnapprove={onUnapprove} onChanges={onChanges} defaultOpen={defaultOpen} />
  );

  const agentLine = socialAgent?.schedule
    ? `The social agent runs ${scheduleWords(socialAgent.schedule)}${socialAgent.lastRun ? ` (last ran ${fmtRel(socialAgent.lastRun)})` : ''}.`
    : 'The social agent adds new weeks when it runs.';

  const social = snapData(items, 'social');
  const instagram = social?.instagram;

  return (
    <div className="space-y-10">
      <Section
        title="Weekly posts to approve"
        what="Each week's LinkedIn and YouTube posts, exactly as the social agent will publish them. Nothing is scheduled until you approve the week."
        info="Your OK is tied to the exact text and pictures you saw. If the agent changes anything after you approve, the week comes back here for a fresh OK. Withdrawing an approval stops the agent scheduling it.">
        <div className="space-y-5">
          <Callout tone="warn" icon={Instagram} title="Instagram is paused">
            Paused: account disabled 26 Nov 2026. Nothing is posted to Instagram and there are no Instagram buttons here.
            {instagram?.resume_only_when ? ' It restarts only when you say so in a chat.' : ''}
          </Callout>

          <Chips label="Which weeks to show" value={filter} onChange={setFilter} options={[
            { id: 'upcoming', label: 'Coming up', count: plan.data ? upcoming.length : null },
            { id: 'past', label: 'Past weeks', count: plan.data ? past.length : null },
            { id: 'all', label: 'All', count: plan.data ? weeks.length : null },
          ]} />

          {plan.loading && <Loading label="Loading the weekly plan…" rows={4} />}
          {plan.error && !plan.data && <ErrorBox error={plan.error} onRetry={plan.reload} title="Could not load the weekly plan" />}

          {plan.data && (filter === 'upcoming' || filter === 'all') && (
            <div className="space-y-8">
              {upcoming.length - groups.igOnly.length === 0 && (
                <Empty icon={CalendarDays} title="No weeks planned from today on">
                  {agentLine} New weeks appear here for your OK as soon as it writes them.
                </Empty>
              )}

              {groups.waiting.length > 0 && (
                <WeekGroup tone="accent" icon={AlertTriangle}
                  title={`${plural(groups.waiting.length, 'week')} waiting for your OK`}
                  what="Read each post, then press Approve this week, or Ask for changes.">
                  {groups.waiting.map((x) => card(x, true))}
                </WeekGroup>
              )}
              {groups.changes.length > 0 && (
                <WeekGroup tone="amber" icon={ListChecks}
                  title={`${plural(groups.changes.length, 'week')} with changes asked`}
                  what="The social agent redoes these on its next run, then they come back for your OK.">
                  {groups.changes.map((x) => card(x, false))}
                </WeekGroup>
              )}
              {groups.ready.length > 0 && (
                <WeekGroup tone="green" icon={CalendarClock}
                  title={`${plural(groups.ready.length, 'week')} approved and coming up`}
                  what="Nothing to do: the agent schedules these at the times shown. Open one to see the posts.">
                  {groups.ready.map((x) => card(x, false))}
                </WeekGroup>
              )}
              {groups.igOnly.length > 0 && (
                <p className="text-[15px] text-slate-500">
                  {plural(groups.igOnly.length, 'coming week has', 'coming weeks have')} Instagram posts only, so nothing needs your OK.
                </p>
              )}
            </div>
          )}

          {plan.data && (filter === 'past' || filter === 'all') && (
            <div className="space-y-4">
              {filter === 'all' && <h3 className="pt-2 text-[18px] font-semibold text-slate-900">Past weeks</h3>}
              {noPostRecorded.length > 0 && (
                <Callout tone="warn" title={`${plural(noPostRecorded.length, 'approved week has', 'approved weeks have')} no LinkedIn post recorded`}>
                  {noPostRecorded.map((x) => `${fmtDate(x.w.post_date, { year: false })} (${x.w.topic || x.w.week_key})`).join(', ')}.
                  {' '}The date passed and the agent did not record the post as scheduled or live. Ask the social agent in a chat if you want to check.
                </Callout>
              )}
              {!past.length
                ? <Empty icon={CalendarDays} title="No past weeks yet">Weeks move here once their posting date has passed.</Empty>
                : past.map((x) => card(x, false))}
            </div>
          )}
        </div>
      </Section>

      <PostCalendar social={social} updatedAt={items?.social?.updated_at} snapLoading={snapLoading} today={today} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SeriesQueue social={social} updatedAt={items?.social?.updated_at} snapLoading={snapLoading} today={today} />
        <RunwayCard social={social} updatedAt={items?.social?.updated_at} snapLoading={snapLoading} />
      </div>
    </div>
  );
}

function WeekGroup({ title, what, tone, icon: Icon, children }) {
  const colour = { accent: 'text-accent', amber: 'text-amber-700', green: 'text-emerald-700' }[tone] || 'text-slate-900';
  return (
    <div className="space-y-4">
      <div>
        <h3 className={`flex items-center gap-2 text-[18px] font-semibold ${colour}`}>
          {Icon && <Icon size={20} aria-hidden="true" />} {title}
        </h3>
        {what && <p className="mt-0.5 text-[15px] text-slate-600">{what}</p>}
      </div>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

// ── From the Mac: calendar per platform ─────────────────────────────────────

function PlatformCell({ p, date, today, name }) {
  if (!p) return <Pill tone="gray">No post</Pill>;
  const passed = date && date < today;
  const s = passed && p.status === 'planned' ? { name: 'No post recorded', tone: 'amber', what: 'The date passed and no post was recorded.' } : platformStatus(p.status);
  const when = p.status === 'live' ? p.live_at : p.status === 'scheduled' ? p.scheduled_at : null;
  return (
    <div className="flex flex-col items-start gap-1">
      <Pill tone={s.tone} title={s.what}>{s.name}</Pill>
      {when && <span className="text-sm text-slate-500">{p.status === 'live' ? 'Recorded' : 'Booked'} {fmtDate(istLocal(when), { year: false })}</span>}
      {safeUrl(p.url) && <OutLink href={p.url} className="text-sm">Open on {name}</OutLink>}
    </div>
  );
}

function PostCalendar({ social, updatedAt, snapLoading, today }) {
  const rows = Array.isArray(social?.weeks) ? [...social.weeks].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))) : [];
  const columns = [
    { key: 'date', label: 'Date', nowrap: true, minWidth: '8.5rem', sortValue: (r) => r.date,
      render: (r) => <span className="font-medium text-slate-900">{fmtDate(r.date, { weekday: true, year: false })}</span> },
    { key: 'topic', label: 'Post', minWidth: '14rem', sortValue: (r) => r.topic,
      render: (r) => (
        <div>
          <div className="text-slate-900">{r.topic}</div>
          {kindName(r.kind) && <div className="mt-1"><Pill tone="slate">{kindName(r.kind)}</Pill></div>}
        </div>
      ) },
    { key: 'linkedin', label: <span className="inline-flex items-center gap-1"><Linkedin size={15} aria-hidden="true" /> LinkedIn</span>,
      render: (r) => <PlatformCell p={r.linkedin} date={r.date} today={today} name="LinkedIn" /> },
    { key: 'youtube', label: <span className="inline-flex items-center gap-1"><Youtube size={15} aria-hidden="true" /> YouTube</span>,
      render: (r) => <PlatformCell p={r.youtube && r.youtube.format !== 'skip' ? r.youtube : null} date={r.date} today={today} name="YouTube" /> },
    { key: 'instagram', label: <span className="inline-flex items-center gap-1"><Instagram size={15} aria-hidden="true" /> Instagram</span>,
      render: () => <Pill tone="amber">Paused</Pill> },
  ];
  return (
    <Section
      title="Post calendar: where each post stands"
      what="Every planned week and what happened on each platform, newest first, as the social agent's calendar on your Mac records it."
      info="Planned = ready but not booked yet. Scheduled = booked on the platform. Live = posted. 'No post recorded' means the date passed and the agent did not record a post.">
      {snapLoading && !social && <Loading label="Loading the calendar…" rows={3} />}
      {!snapLoading && !social && (
        <Empty icon={CalendarDays} title="Calendar not available yet">
          It comes from your Mac about every 30 minutes. It will show here after the next update.
        </Empty>
      )}
      {social && (
        <div className="space-y-3">
          <DataTable columns={columns} rows={rows} rowKey="key" caption="Post calendar" pageSize={12}
            empty="No weeks in the calendar yet. The social agent adds them when it plans posts." />
          <Freshness at={updatedAt} />
        </div>
      )}
    </Section>
  );
}

// ── From the Mac: next ideas in each series ──────────────────────────────────

const cleanFormat = (f) => String(f || '').replace(/\s*\([^)]*\.py\)/g, '').trim();
const DAY = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
const dayWords = (d) => String(d || '').replace(/\b(mon|tue|wed|thu|fri|sat|sun)\b/gi, (m) => DAY[m.toLowerCase()] || m);

function QueueStatus({ status }) {
  if (!status) return null;
  if (/^not built yet$/i.test(status)) return <Pill tone="amber">Not made yet</Pill>;
  if (/^skipped/i.test(status)) return <span className="text-sm text-slate-500">{status.replace(/^skipped/i, 'Skipped')}</span>;
  return <span className="text-sm text-slate-600">{status.replace(/^\w/, (c) => c.toUpperCase())}</span>;
}

function SeriesQueue({ social, updatedAt, snapLoading, today }) {
  const queue = Array.isArray(social?.queue) ? social.queue : [];
  const next = queue.filter((q) => (q.date || '') >= today);
  const earlier = queue.filter((q) => (q.date || '') < today).reverse();
  const series = Array.isArray(social?.series_list) ? social.series_list : [];
  return (
    <Card
      title={next.length ? `${plural(next.length, 'idea')} lined up in your post series` : 'Ideas lined up in your post series'}
      what="Topics the social agent plans to make next, oldest first. It turns each one into a week for your OK."
      info="A series is a repeating kind of post, for example 'Inside the machine' on Fridays. These are ideas only; nothing is posted until you approve the week."
      footer={<Freshness at={updatedAt} />}>
      {snapLoading && !social && <Loading label="Loading…" />}
      {!snapLoading && !social && <p className="text-[15px] text-slate-500">Not available yet: it comes from your Mac with the next update.</p>}
      {social && (
        <div className="space-y-4">
          {!next.length
            ? <p className="text-[15px] text-slate-500">No ideas dated from today on. The social agent adds them when it plans the next weeks.</p>
            : (
              <ul className="divide-y divide-slate-100">
                {next.map((q) => (
                  <li key={q.key} className="flex flex-col items-start gap-1 py-3 first:pt-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{fmtDate(q.date, { weekday: true, year: false })}</span>
                      {q.series_name && <Pill tone="navy">{q.series_name}</Pill>}
                    </div>
                    <div className="text-[15px] text-slate-800">{q.topic}</div>
                    <QueueStatus status={q.status} />
                  </li>
                ))}
              </ul>
            )}
          {earlier.length > 0 && (
            <details className="group rounded-xl border border-slate-200 bg-slate-50 px-3">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-[15px] font-semibold text-navy-600">
                Earlier ideas ({fmtNum(earlier.length)}) and what happened to them
              </summary>
              <ul className="divide-y divide-slate-200 pb-2">
                {earlier.map((q) => (
                  <li key={q.key} className="py-2">
                    <div className="text-sm font-medium text-slate-700">{fmtDate(q.date, { year: false })}{q.series_name ? ` · ${q.series_name}` : ''}</div>
                    <div className="text-[15px] text-slate-800">{q.topic}</div>
                    <QueueStatus status={q.status} />
                  </li>
                ))}
              </ul>
            </details>
          )}
          {series.length > 0 && (
            <details className="rounded-xl border border-slate-200 px-3">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-[15px] font-semibold text-navy-600">
                Your post series ({fmtNum(series.length)})
              </summary>
              <ul className="space-y-2 pb-3">
                {series.map((s) => (
                  <li key={s.key} className="text-[15px]">
                    <span className="font-semibold text-slate-900">{s.name}</span>
                    <span className="text-slate-600">{[dayWords(s.day), cleanFormat(s.format)].filter(Boolean).length ? ` · ${[dayWords(s.day), cleanFormat(s.format)].filter(Boolean).join(' · ')}` : ''}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}

// ── From the Mac: Runway credits ────────────────────────────────────────────

function RunwayCard({ social, updatedAt, snapLoading }) {
  const r = social?.runway;
  const used = r?.credits_used_this_week;
  const cap = r?.weekly_cap;
  const over = Number(used) >= Number(cap) && Number(cap) > 0;
  const topicOf = useMemo(() => {
    const m = {};
    (social?.weeks || []).forEach((w) => { if (w?.key) m[w.key] = w.topic; });
    (social?.queue || []).forEach((q) => { if (q?.key && !m[q.key]) m[q.key] = q.topic; });
    return m;
  }, [social]);
  const planLine = r?.plan ? String(r.plan).split(/(?<=\.)\s/)[0] : null;
  const columns = [
    { key: 'at', label: 'Date', nowrap: true, minWidth: '6.5rem', render: (x) => fmtDate(x.at, { year: false }) },
    { key: 'post', label: 'For the post', minWidth: '11rem', render: (x) => topicOf[x.post] || x.post || '—' },
    { key: 'credits', label: 'Credits', align: 'right', render: (x) => fmtNum(x.credits, { fallback: '—' }) },
    { key: 'note', label: 'Note', render: (x) => <span className="text-slate-600">{String(x.note || '').replace(/^\((.*)\)$/, '$1') || '—'}</span> },
  ];
  return (
    <Card
      title={r && cap ? `Runway: ${fmtNum(used ?? 0)} of ${fmtNum(cap)} credits used this week` : 'Runway credits this week'}
      what="Runway makes the machine scenes (AI pictures) in some videos. The heater itself is always your real photo."
      info="The social agent stops using Runway when the week's credits reach the cap, so the monthly allowance lasts."
      tone={over ? 'warn' : 'default'}
      footer={<Freshness at={updatedAt} />}>
      {snapLoading && !social && <Loading label="Loading…" />}
      {!snapLoading && !r && <p className="text-[15px] text-slate-500">Not available yet: it comes from your Mac with the next update.</p>}
      {r && (
        <div className="space-y-4">
          <ProgressBar value={used} max={cap} tone={over ? 'amber' : 'navy'}
            label={r.week_start ? `Week of ${fmtDate(r.week_start, { weekday: true, year: false })} to ${fmtDate(r.week_end, { weekday: true, year: false })}` : 'This week'} />
          {over && <p className="text-[15px] font-medium text-amber-800">The weekly cap is reached: no more Runway pictures until Monday.</p>}
          <KeyValue items={[
            ['Plan', planLine],
            ['Warning level', r.warn_below_credits ? `The agent warns you when fewer than ${fmtNum(r.warn_below_credits)} credits are left.` : null],
          ]} />
          <div>
            <h4 className="mb-2 flex items-center gap-1.5 text-[15px] font-semibold text-slate-800">
              <Sparkles size={16} aria-hidden="true" className="text-navy" /> Recent uses
            </h4>
            <DataTable columns={columns} rows={Array.isArray(r.recent) ? r.recent : []} rowKey={(x) => `${x.at}-${x.post}-${x.note}-${x.credits}`}
              caption="Recent Runway uses" pageSize={5} empty="No Runway uses recorded yet." />
          </div>
        </div>
      )}
    </Card>
  );
}

