// Pieces of the stall ★ view: what needs you, who is in it, recent activity, people to call,
// who stopped and why, and the WhatsApp switch. No send or "mark sent" buttons. The only buttons
// that do something are "Ask Claude" ones (requests/): "Log this call" on people to call, and
// "Find a correct email" / "I have a new email" on bounces. Each opens a confirm box first.
import { Link } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, ChevronRight, MessageCircle, Phone, PhoneCall, ShieldAlert, ShieldCheck,
} from 'lucide-react';
import { Button, Callout, Card, Empty, Freshness, KeyValue, Pill, ProgressBar, cx, fmtDate, fmtNum, plural } from '../../ui';
import { More, TierPill } from './bits';
import { RowActions } from '../../requests/RequestBits';
import { ROW_BUTTONS, targets } from '../../requests/actionsUi';
import {
  STOP_GROUPS, STOP_ORDER, TIERS, TIER_ORDER, fmtDay, isDay, leadsUrl, looksLikeBrand, relDay, stopGroup, touchTitle,
} from './util';

const sumObj = (o) => Object.values(o || {}).reduce((n, v) => n + (Number(v) || 0), 0);
const byTouch = (o) => Object.entries(o || {})
  .filter(([, n]) => n)
  .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
  .map(([k, n]) => `${touchTitle(k).toLowerCase()}: ${fmtNum(n)}`)
  .join(', ');

// ── What needs you ──────────────────────────────────────────────────────────
/**
 * items: [{ key, tone: 'accent'|'amber', title, body?, action?: { label, onClick } , extra?: node }]
 */
export function NeedsYou({ items, at }) {
  if (!items.length) {
    return (
      <Callout tone="ok" title="Nothing in this campaign needs you right now">
        The agents carry on by themselves. Anything that needs your Send, a call or a decision appears here.
      </Callout>
    );
  }
  return (
    <Card tone="attention" title={`${plural(items.length, 'thing needs', 'things need')} you in this campaign`}
      what="Listed most urgent first. Where there is an Ask Claude button, Claude can do it for you after your yes." footer={<Freshness at={at} />}>
      <ul className="divide-y divide-slate-100">
        {items.map((it) => (
          <li key={it.key} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <AlertTriangle size={20} aria-hidden="true"
                className={cx('mt-0.5 shrink-0', it.tone === 'accent' ? 'text-accent' : 'text-amber-600')} />
              <div className="min-w-0">
                <div className="text-[16px] font-semibold text-slate-900">{it.title}</div>
                {it.body && <div className="mt-0.5 text-[15px] text-slate-600">{it.body}</div>}
                {it.extra}
              </div>
            </div>
            {it.action && (
              <Button variant="secondary" size="sm" iconRight={ChevronRight} onClick={it.action.onClick} className="shrink-0 self-start">
                {it.action.label}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The emails a WhatsApp is waiting for, grouped by where each email is. */
export function WaitingForEmail({ rows }) {
  if (!rows?.length) return null;
  const groups = [
    { key: 'drafts', title: 'In your Gmail Drafts: press Send', test: (r) => /gmail drafts/i.test(r.email) },
    { key: 'scheduled', title: 'Scheduled in Gmail: goes by itself', test: (r) => /^scheduled/i.test(r.email) },
    { key: 'notyet', title: 'Not written yet: the agent writes it on its next run', test: (r) => /not drafted/i.test(r.email) },
    { key: 'other', title: 'Other', test: () => true },
  ];
  const used = new Set();
  const out = groups.map((g) => {
    const list = rows.filter((r) => !used.has(r) && g.test(r));
    list.forEach((r) => used.add(r));
    return { ...g, list };
  }).filter((g) => g.list.length);
  return (
    <More summary={`Show the ${plural(rows.length, 'company', 'companies')}`} className="mt-1">
      <div className="space-y-3">
        {out.map((g) => (
          <div key={g.key}>
            <div className="text-sm font-semibold text-slate-700">{g.title} ({fmtNum(g.list.length)})</div>
            <ul className="mt-1 grid gap-x-6 gap-y-1 text-[15px] text-slate-700 sm:grid-cols-2">
              {g.list.map((r) => (
                <li key={`${r.row}-${r.touch}`} className="flex items-baseline gap-2">
                  <span className="text-slate-400" aria-hidden="true">•</span>
                  <span className="min-w-0">
                    {r.company}
                    <span className="text-sm text-slate-500"> · {touchTitle(r.touch)}{/^scheduled/i.test(r.email) ? ` · ${r.email}` : ''}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </More>
  );
}

// ── Who is in it ────────────────────────────────────────────────────────────
export function TierBreakdown({ tiers, tiersActive, onPickTier }) {
  const keys = [...TIER_ORDER, ...Object.keys(tiers || {}).filter((k) => !TIER_ORDER.includes(k))]
    .filter((k) => tiers?.[k] !== undefined);
  if (!keys.length) return <Empty title="Tier figures are not available yet" />;
  return (
    <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white shadow-sm">
      {keys.map((k) => {
        const all = tiers[k] || 0;
        const active = tiersActive?.[k] || 0;
        return (
          <li key={k}>
            <button type="button" onClick={() => onPickTier?.(k)}
              className="group block w-full px-4 py-4 text-left hover:bg-navy-50/50 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <div className="flex items-center gap-3">
                  <TierPill tier={k} />
                  <span className="tabular text-[15px] font-semibold text-slate-800">{fmtNum(all)} in all</span>
                </div>
                <span className="tabular text-[15px] text-slate-600">
                  <span className="font-semibold text-slate-900">{fmtNum(active)}</span> still in the campaign
                </span>
              </div>
              <p className="mt-1.5 text-[15px] text-slate-600">{TIERS[k]?.gets || 'Not described yet.'}</p>
              <ProgressBar value={active} max={all || 0} showNumbers={false} tone={k === 'X' ? 'amber' : 'navy'} className="mt-2.5"
                label={undefined} />
              <span className="mt-2 inline-flex items-center gap-0.5 text-sm font-medium text-navy-600 group-hover:underline">
                See these people <ChevronRight size={16} aria-hidden="true" />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ── Activity today and this week (Gmail snapshot) ───────────────────────────
export function Activity({ today, week, at }) {
  if (!today && !week) {
    return (
      <Card title="Sent today and this week">
        <p className="text-[15px] text-slate-500">Not available yet. These figures come from your Mac with the Gmail outreach numbers.</p>
        <Freshness at={at} className="mt-3" />
      </Card>
    );
  }
  const col = (p, title) => {
    const k = p?.kk_star || {};
    const rows = [
      ['Emails sent', sumObj(k.emails_sent), byTouch(k.emails_sent)],
      ['WhatsApps sent', sumObj(k.wa_sent), byTouch(k.wa_sent)],
      ['Emails written as drafts', sumObj(k.emails_drafted), byTouch(k.emails_drafted)],
      ['People stopped', (k.stops || []).length, ''],
    ];
    return (
      <div className="min-w-0">
        <h4 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
        {p?.from && <p className="text-sm text-slate-500">{p.from === p.to ? fmtDate(p.from) : `${fmtDate(p.from, { year: false })} – ${fmtDate(p.to)}`}</p>}
        <dl className="mt-2 space-y-2">
          {rows.map(([label, n, detail]) => (
            <div key={label} className="flex items-baseline justify-between gap-3 border-b border-slate-100 pb-2 last:border-0">
              <dt className="text-[15px] text-slate-700">
                {label}
                {detail && <span className="block text-sm text-slate-500">{detail}</span>}
              </dt>
              <dd className="tabular text-[20px] font-bold text-navy">{fmtNum(n)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  };
  return (
    <Card title="Sent today and this week" what="What the agents and you sent in this campaign." footer={<Freshness at={at} />}>
      <div className="grid gap-6 sm:grid-cols-2">
        {col(today, 'Today')}
        {col(week, 'Last 7 days')}
      </div>
    </Card>
  );
}

// ── People to call ──────────────────────────────────────────────────────────
const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, '')}`;
/** '+919876543210' → '+91 98765 43210' (other numbers are shown as written). */
const showPhone = (phone) => {
  const d = String(phone).replace(/[^\d+]/g, '');
  const m = /^\+91(\d{5})(\d{5})$/.exec(d);
  return m ? `+91 ${m[1]} ${m[2]}` : String(phone);
};

export function CallList({ calls, today, findLead, at }) {
  const list = [...(calls || [])].sort((a, b) => String(a.due).localeCompare(String(b.due)) || String(a.company).localeCompare(String(b.company)));
  const groups = [
    { key: 'late', title: 'Call window passed', tone: 'accent', items: list.filter((c) => c.due_by && c.due_by < today) },
    { key: 'today', title: 'Call today', tone: 'accent', items: list.filter((c) => !(c.due_by && c.due_by < today) && c.due && c.due <= today) },
    { key: 'later', title: 'Coming up', tone: 'navy', items: list.filter((c) => !(c.due_by && c.due_by < today) && !(c.due && c.due <= today)) },
  ].filter((g) => g.items.length);
  const brandCount = list.filter((c) => looksLikeBrand(c.company)).length;

  return (
    <Card id="calls" className="scroll-mt-24"
      title={list.length ? `${plural(list.length, 'person', 'people')} to call` : 'Nobody to call right now'}
      what="Tier A people get a call from you 1–2 days after touch 1, and Tier B after touch 4. Tap a number to call, then press Log this call."
      info="A person appears here for 2 days after their touch 1 or touch 4 message goes out, unless they have stopped. Call between the two dates shown. After a call, Log this call asks Claude to save how it went; a logged call leaves the list once your Mac sends fresh figures."
      footer={<Freshness at={at} />}>
      {!list.length ? (
        <Empty icon={PhoneCall} title="No calls due">
          After a touch 1 or touch 4 message goes out, that person appears here for 2 days with their number.
        </Empty>
      ) : (
        <div className="space-y-5">
          {brandCount > 0 && (
            <Callout tone="warn" title="Check the name before you call">
              {plural(brandCount, 'name below looks', 'names below look')} like the brand on the visiting card, not the company.
              Ask for the company name on the call.
            </Callout>
          )}
          {groups.map((g) => (
            <div key={g.key}>
              <h4 className={cx('mb-1 flex items-center gap-2 text-[15px] font-semibold', g.tone === 'accent' ? 'text-accent-800' : 'text-slate-800')}>
                {g.title}
                <span className={cx('tabular rounded-full px-2 text-[13px] leading-5', g.tone === 'accent' ? 'bg-accent text-white' : 'bg-slate-100 text-slate-600')}>
                  {fmtNum(g.items.length)}
                </span>
              </h4>
              <ul className="divide-y divide-slate-100">
                {g.items.map((c) => {
                  const id = findLead?.(c.company);
                  const when = c.due && c.due_by && c.due !== c.due_by
                    ? `${fmtDay(c.due)} or ${fmtDay(c.due_by)}`
                    : fmtDay(c.due || c.due_by);
                  const rel = relDay(c.due, today);
                  return (
                    <li key={`${c.row}-${c.touch}`} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[16px] font-semibold text-slate-900">{c.company}</span>
                          {looksLikeBrand(c.company) && (
                            <Pill tone="amber" title="This looks like the brand on the card, not the company name.">Brand on card</Pill>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[15px] text-slate-600">
                          <span>{c.person || 'Name not written'}</span>
                          <TierPill tier={c.tier} />
                        </div>
                        <div className="mt-0.5 text-sm text-slate-500">
                          Call {when}{rel && rel !== 'today' ? ` (${rel})` : ''} · after {touchTitle(c.touch).toLowerCase()}, sent {fmtDate(c.sent_at, { time: true, year: false })}
                        </div>
                        <RowActions buttons={ROW_BUTTONS.kk_call} target={targets.kkCall(c)} name={c.company}
                          context={[c.person, `after ${touchTitle(c.touch).toLowerCase()}`].filter(Boolean).join(' · ')} className="mt-2" />
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {c.phone ? (
                          <a href={telHref(c.phone)}
                            className="tabular inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-navy px-4 text-[15px] font-semibold text-white shadow-sm hover:bg-navy-700"
                            aria-label={`Call ${c.person || c.company} on ${c.phone}`}>
                            <Phone size={18} aria-hidden="true" /> {showPhone(c.phone)}
                          </a>
                        ) : (
                          <span className="text-sm text-slate-500">No number recorded</span>
                        )}
                        {id && <Button to={leadsUrl({ id })} variant="ghost" size="sm" iconRight={ChevronRight}>Open lead</Button>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ── Stopped and why ─────────────────────────────────────────────────────────
export function StopsCard({ stops, personByRow, findLead, at }) {
  const list = stops || [];
  const grouped = STOP_ORDER
    .map((k) => ({ key: k, ...STOP_GROUPS[k], items: list.filter((s) => stopGroup(s.reason) === k) }))
    .filter((g) => g.items.length);
  return (
    <Card id="stopped" className="scroll-mt-24"
      title={list.length ? `${plural(list.length, 'person', 'people')} stopped getting messages` : 'Nobody has stopped'}
      what="Grouped by why. They get no more automatic messages from this campaign."
      footer={<Freshness at={at} />}>
      {!list.length ? (
        <Empty icon={CheckCircle2} title="No stops yet">
          When an email bounces, someone replies, asks to stop or starts a one-to-one chat with you, they appear here.
        </Empty>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            {grouped.map((g) => <Pill key={g.key} tone={g.tone}>{g.name}: {fmtNum(g.items.length)}</Pill>)}
          </div>
          {grouped.map((g) => (
            <div key={g.key}>
              <h4 className="text-[15px] font-semibold text-slate-900">{g.name} ({fmtNum(g.items.length)})</h4>
              <p className="text-sm text-slate-500">{g.what}</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {g.items.map((s) => {
                  const id = findLead?.(s.company);
                  const person = personByRow?.get(s.row);
                  const showReason = g.key !== 'bounced' || !/^bounced$/i.test(String(s.reason || ''));
                  const bounced = g.key === 'bounced';
                  return (
                    <li key={`${s.row}-${s.at}`} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                      <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-slate-900">
                          {id ? <Link to={leadsUrl({ id })} className="hover:underline">{s.company}</Link> : s.company}
                          {person && <span className="font-normal text-slate-500"> · {person}</span>}
                        </div>
                        {showReason && <div className="text-[15px] text-slate-600">{s.reason}</div>}
                        {bounced && (
                          <RowActions buttons={ROW_BUTTONS.kk_bounced} target={targets.kkRow(s)} name={s.company}
                            context="Their email bounced" className="mt-2" />
                        )}
                      </div>
                      <div className="shrink-0 text-sm text-slate-500">
                        {s.at ? fmtDate(s.at, { time: !isDay(s.at), year: false }) : 'date not recorded'}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ── The stall ★ WhatsApp switch ─────────────────────────────────────────────
export function WhatsAppCard({ waStop, limits, warnings, switchRow, coldRow, at }) {
  const off = waStop?.switched_off;
  const s48 = waStop?.stopped_48h;
  const stopped = !!waStop?.whatsapp_stopped;
  let label = 'On';
  if (off) label = 'Switched off';
  else if (s48?.active) label = 'Stopped for 48 hours';
  else if (stopped) label = 'Stopped';
  const Icon = stopped ? ShieldAlert : ShieldCheck;
  return (
    <Card id="whatsapp" className="scroll-mt-24" tone={stopped ? 'attention' : 'default'}
      title={waStop ? `Stall ★ WhatsApp is ${label.toLowerCase()}` : 'Stall ★ WhatsApp'}
      what="Whether the stall ★ WhatsApps may go out, and any warning signs from WhatsApp."
      info="A warning sign in WhatsApp (a restriction message, a stuck 'Connecting…', a send with no tick) stops these WhatsApps for 48 hours by itself. Switching it off or on happens in a chat with Claude."
      footer={<Freshness at={at} />}>
      {!waStop ? (
        <p className="text-[15px] text-slate-500">Not available yet.</p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <Icon size={22} aria-hidden="true" className={cx('mt-0.5 shrink-0', stopped ? 'text-accent' : 'text-emerald-600')} />
            <div className="min-w-0 text-[15px] text-slate-700">
              <Pill tone={stopped ? 'red' : 'green'}>{label}</Pill>
              <p className="mt-1.5">
                {stopped
                  ? 'No stall ★ WhatsApp goes out until this clears.'
                  : (switchRow?.why || 'Sent only in sittings you start with the stall ★ WhatsApp agent.')}
              </p>
            </div>
          </div>

          {s48 && (
            <Callout tone={s48.active ? 'attention' : 'info'} title={s48.active ? 'Stopped for 48 hours' : 'An earlier 48-hour stop has ended'}>
              <KeyValue items={[
                ['Why', s48.why || 'not recorded'],
                ['Since', s48.since ? fmtDate(s48.since, { time: true }) : null],
                ['Until', s48.until ? fmtDate(s48.until, { time: true }) : null],
              ]} />
            </Callout>
          )}
          {off && (
            <Callout tone="attention" title="Switched off">
              <KeyValue items={[['Why', off.why || 'not recorded'], ['Since', off.since ? fmtDate(off.since, { time: true }) : null]]} />
            </Callout>
          )}

          <div>
            <h4 className="text-[15px] font-semibold text-slate-900">Warning signs in the last 7 days</h4>
            {warnings?.length ? (
              <ul className="mt-1 space-y-1.5 text-[15px] text-slate-700">
                {warnings.map((w, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <AlertTriangle size={16} aria-hidden="true" className="mt-1 shrink-0 text-amber-600" />
                    <span>{w.what}{w.why ? `: ${w.why}` : ''} <span className="text-sm text-slate-500">({w.at})</span></span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-0.5 text-[15px] text-slate-600">None. WhatsApp has shown no warning during the sittings.</p>
            )}
          </div>

          {limits && (
            <div>
              <h4 className="text-[15px] font-semibold text-slate-900">Safety limits</h4>
              <ul className="mt-1 grid gap-1 text-[15px] text-slate-700 sm:grid-cols-2">
                {limits.wa_new_per_day != null && <li>At most {fmtNum(limits.wa_new_per_day)} new WhatsApp chats a day</li>}
                {limits.wa_per_sitting != null && <li>At most {fmtNum(limits.wa_per_sitting)} in one sitting</li>}
                {limits.wa_gap_sec != null && <li>At least {fmtNum(limits.wa_gap_sec)} seconds between sends</li>}
                {limits.email_new_per_day != null && <li>At most {fmtNum(limits.email_new_per_day)} new emails a day</li>}
                {limits.email_total_per_day != null && <li>At most {fmtNum(limits.email_total_per_day)} emails a day in all</li>}
              </ul>
            </div>
          )}

          {coldRow && (
            <div className="rounded-xl bg-slate-50 p-3 text-[15px] text-slate-700">
              <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                <MessageCircle size={18} aria-hidden="true" className="text-slate-400" />
                Cold WhatsApp campaigns (other lists)
                <Pill tone="red">{coldRow.label}</Pill>
              </div>
              <p className="mt-1">
                {coldRow.since ? `Since ${fmtDate(coldRow.since)}. ` : ''}{coldRow.why}
              </p>
            </div>
          )}

          <p className="text-sm text-slate-500">
            There is no send button here on purpose. Stall ★ WhatsApps go only in sittings you start with the agent.
          </p>
        </div>
      )}
    </Card>
  );
}
