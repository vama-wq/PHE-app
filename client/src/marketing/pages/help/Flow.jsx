// "How your marketing works": the loop drawn in HTML (5 steps with arrows; across on wide
// screens, down on phones), then where the figures come from and who does what.
import { Link } from 'react-router-dom';
import {
  ArrowDown, ArrowRight, Bot, Check, ClipboardList, Database, LayoutDashboard, Laptop, RefreshCw, Reply, UserCheck,
} from 'lucide-react';
import { cx } from '../../ui';

const STEPS = [
  {
    icon: Bot,
    title: 'Agents find and draft',
    text: 'Agents on your Mac catch enquiries and replies, read search figures and tender alerts, and write emails as Gmail drafts.',
    link: { to: '/agents', label: 'Agents' },
  },
  {
    icon: UserCheck,
    title: 'You send or approve',
    text: 'You press Send on drafts and say yes to blog articles, social weeks and bids. Nothing goes out that you have not approved.',
    you: true,
    link: { href: 'https://mail.google.com/mail/#drafts', label: 'Gmail Drafts' },
  },
  {
    icon: Reply,
    title: 'Replies come back',
    text: 'Buyers answer by email or WhatsApp, or an email bounces.',
    link: { to: '/leads', label: 'Leads' },
  },
  {
    icon: ClipboardList,
    title: 'Agents record',
    text: 'Agents sort each answer, write a draft reply, suggest a new status, and stop the campaign for anyone who replied, bounced or said no.',
    link: { to: '/campaigns', label: 'Campaigns' },
  },
  {
    icon: LayoutDashboard,
    title: 'This dashboard shows it',
    text: 'Your Mac sends a summary here every 30 minutes. Leads and statuses come straight from the app.',
    link: { to: '/', label: 'Today' },
  },
];

function StepLink({ link }) {
  const cls = 'inline-flex min-h-[44px] items-center gap-1 whitespace-nowrap text-[15px] font-medium text-navy-600 hover:underline';
  if (link.href) {
    return <a href={link.href} target="_blank" rel="noopener noreferrer" className={cls}>Open {link.label} <ArrowRight size={15} aria-hidden="true" /></a>;
  }
  return <Link to={link.to} className={cls}>Go to {link.label} <ArrowRight size={15} aria-hidden="true" /></Link>;
}

// Below 1536px the steps are wide rows going down (icon | words | link); on very wide
// screens they sit side by side with arrows across.
export function FlowDiagram() {
  return (
    <figure aria-label="How your marketing works, in 5 steps">
      <ol className="grid gap-10 2xl:grid-cols-5 2xl:gap-6">
        {STEPS.map((s, i) => {
          const Icon = s.icon;
          const last = i === STEPS.length - 1;
          return (
            <li key={s.title} className="relative">
              <div className={cx('flex h-full flex-col gap-3 rounded-2xl border bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:gap-4 sm:p-5 2xl:flex-col 2xl:items-stretch 2xl:gap-3',
                s.you ? 'border-accent-200 ring-2 ring-accent-100' : 'border-slate-200')}>
                <span className={cx('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl',
                  s.you ? 'bg-accent text-white' : 'bg-navy text-white')}>
                  <Icon size={21} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className={cx('text-sm font-semibold uppercase tracking-wide', s.you ? 'text-accent-700' : 'text-slate-500')}>
                    Step {i + 1}{s.you ? ' · you' : ''}
                  </div>
                  <div className="mt-0.5 text-[17px] font-semibold leading-snug text-slate-900">{s.title}</div>
                  <p className="mt-1 text-[15px] leading-relaxed text-slate-600">{s.text}</p>
                </div>
                <div className="shrink-0"><StepLink link={s.link} /></div>
              </div>
              {!last && (
                <>
                  <span aria-hidden="true" className="absolute -bottom-8 left-1/2 flex -translate-x-1/2 text-navy-300 2xl:hidden">
                    <ArrowDown size={24} />
                  </span>
                  <span aria-hidden="true"
                    className="absolute -right-7 top-1/2 z-10 hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-slate-50 text-navy-300 2xl:flex">
                    <ArrowRight size={22} />
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ol>
      <figcaption className="mt-5 flex items-start gap-2 rounded-2xl border border-dashed border-navy-200 bg-navy-50/60 px-4 py-3 text-[15px] text-navy-900">
        <RefreshCw size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-navy-500" />
        <span>And round again: new replies lead to new drafts, and the next morning the agents start the loop afresh.</span>
      </figcaption>
    </figure>
  );
}

export function TwoSources() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <Database size={19} aria-hidden="true" />
          </span>
          <h3 className="text-[17px] font-semibold text-slate-900">Live from the app</h3>
        </div>
        <p className="mt-2 text-[15px] leading-relaxed text-slate-600">
          Leads, their lists and statuses, enquiries added to the app, and messages recorded against each lead. Always current.
        </p>
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-navy-50 text-navy">
            <Laptop size={19} aria-hidden="true" />
          </span>
          <h3 className="text-[17px] font-semibold text-slate-900">From your Mac, every 30 minutes</h3>
        </div>
        <p className="mt-2 text-[15px] leading-relaxed text-slate-600">
          Agents, Gmail drafts and sends, the stall ★ campaign, search figures, blog topics, social posts, tenders and the
          safety switches. These blocks say &ldquo;Updated … ago&rdquo;, with an amber note after 3 hours.
        </p>
      </div>
    </div>
  );
}

const AGENTS_DO = [
  'Catch new enquiries and check each one is genuine',
  'Sort replies and write draft answers',
  'Write and schedule the stall ★ emails, the campaign you approved',
  'Read search figures and suggest blog topics',
  'Plan the social posts and list LinkedIn people to invite',
  'Research tenders when you press Run now',
  'Email you the daily report at 6:30 pm',
];
const YOU_DO = [
  'Press Send on the drafts waiting in Gmail',
  'Approve blog topics, social weeks and tender bids',
  'Call the people on the call list',
  'Every LinkedIn click, invite and message',
  'Start the agents that run only on Run now',
  'Decide on anything stopped or on hold',
];

function DoList({ title, items, you }) {
  return (
    <div className={cx('rounded-2xl border bg-white p-4 shadow-sm sm:p-5', you ? 'border-accent-200' : 'border-slate-200')}>
      <h3 className="flex items-center gap-2 text-[17px] font-semibold text-slate-900">
        {you ? <UserCheck size={19} aria-hidden="true" className="text-accent" /> : <Bot size={19} aria-hidden="true" className="text-navy" />}
        {title}
      </h3>
      <ul className="mt-3 space-y-2">
        {items.map((t) => (
          <li key={t} className="flex items-start gap-2 text-[15px] leading-snug text-slate-700">
            <Check size={17} aria-hidden="true" className={cx('mt-0.5 shrink-0', you ? 'text-accent' : 'text-emerald-600')} />
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WhoDoesWhat() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <DoList title="The agents do" items={AGENTS_DO} />
      <DoList title="Only you do" items={YOU_DO} you />
    </div>
  );
}
