// "Older campaigns (paused)": every list campaign written before the stall ★ campaign, READ ONLY.
// Texts: campaigns/listCampaigns.js (and the early application emails in campaigns/applicationEmails.js).
// History: Gmail sends from the gmail_messages snapshot, and what the app recorded (GET /marketing/campaigns/lists).
// Zoho's own send record is not copied to the dashboard yet, so it says "not available yet".
import { useMemo, useState } from 'react';
import { ChevronRight, History, Mail, MessageCircle, Phone } from 'lucide-react';
import { campaignFor, renderCalls } from '../../../campaigns/listCampaigns';
import { APP_COPY, renderEmail } from '../../../campaigns/applicationEmails';
import { SEGMENTS, channelName } from '../../../labels';
import { Button, Callout, Pill, fmtDate, fmtNum, plural } from '../../../ui';
import { More } from '../bits';
import { fmtWindow, leadsUrl } from '../util';
import { CountChips, Fold, Picker } from './bits';
import { TouchText, VersionPickers } from './campaignText';
import { appTouchesByKey, campaignState, gmailByKey, istDay, listLabel, prettyDates, touchWhen } from './data';
import { MessageCard } from './text';

const STATE_TONE = { retired: 'gray', paused: 'gray', idle: 'gray' };
const CHANNEL_ICON = { email: Mail, whatsapp: MessageCircle, call: Phone };

function StateLines({ state }) {
  return (
    <ul className="space-y-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-[15px] text-slate-700 ring-1 ring-inset ring-slate-200">
      {state.lines.map((l) => {
        const since = l.since ? ` since ${fmtDate(l.since)}` : '';
        const why = l.why || '';
        let text;
        // "On hold" + "On hold until you approve…" → "On hold since 29 Dec 2026, until you approve…"
        if (l.word && why.toLowerCase().startsWith(`${l.word.toLowerCase()} `)) text = ` ${l.word}${since}, ${why.slice(l.word.length + 1)}`;
        else if (l.word) text = ` ${l.word}${since}.${why ? ` ${prettyDates(why)}` : ''}`;
        else text = `${since ? ` Since ${fmtDate(l.since)}.` : ''}${why ? ` ${why}` : ''}`;
        return (
          <li key={l.label}>
            <span className="font-semibold text-slate-900">{l.label}:</span>{text}
          </li>
        );
      })}
    </ul>
  );
}

/** What went out for this campaign's list: Gmail (snapshot), the app's record (database), Zoho (not here yet). */
function WentOut({ code, msgList, msgsReady, msgsLoading, appKeys, listsReady, inApp }) {
  const appRows = Object.entries(appKeys).flatMap(([key, rows]) => rows.map((r) => ({ key, ...r })));
  const c = msgList?.counts;
  const days = Object.keys(msgList?.sent_by_day || {}).sort();
  // Gmail steps in the order email 1, email 2, then the campaign's own touches.
  const gmailSteps = Object.entries(gmailByKey(msgList)).sort((a, b) => {
    const ga = /^g(\d+)$/.exec(a[0]); const gb = /^g(\d+)$/.exec(b[0]);
    if (ga && gb) return Number(ga[1]) - Number(gb[1]);
    if (ga || gb) return ga ? -1 : 1;
    return String(a[1].first || '').localeCompare(String(b[1].first || ''));
  });
  return (
    <div className="space-y-3">
      <h4 className="flex items-center gap-2 text-[17px] font-semibold text-slate-900">
        <History size={18} aria-hidden="true" className="shrink-0 text-slate-400" /> What went out
      </h4>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[minmax(9rem,auto)_1fr]">
        <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">Gmail, one to one, to this list</dt>
        <dd className="-mt-2 text-[15px] text-slate-900 sm:mt-0">
          {!msgsReady ? (msgsLoading ? 'Loading…' : 'not available yet')
            : c && c.emails_sent ? (
              <>
                {plural(c.emails_sent, 'email')} to {plural(c.people, 'person', 'people')}
                {days.length ? `, ${fmtWindow(days[0], days[days.length - 1])}` : ''}.
                <ul className="mt-1 space-y-0.5 text-sm text-slate-600">
                  {gmailSteps.map(([key, g]) => (
                    <li key={key}>
                      {stepLabel(code, key)}: {fmtNum(g.sent)} sent{g.drafted ? `, ${fmtNum(g.drafted)} written but not sent` : ''}
                      {g.first ? ` (${fmtWindow(g.first, g.last)})` : ''}
                    </li>
                  ))}
                </ul>
              </>
            ) : 'None from the Gmail agent.'}
        </dd>
        <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">Recorded in the app for this list</dt>
        <dd className="-mt-2 text-[15px] text-slate-900 sm:mt-0">
          {inApp === false ? 'This list was removed from the app on 29 Dec 2026, so the app no longer holds its record.'
            : !listsReady ? 'not available yet'
              : appRows.length ? (
                <ul className="space-y-1">
                  {appRows.map((r) => {
                    const Icon = CHANNEL_ICON[r.channel] || Mail;
                    const same = istDay(r.first_at) === istDay(r.last_at);
                    return (
                      <li key={`${r.key}-${r.channel}`} className="flex items-start gap-2">
                        <Icon size={16} aria-hidden="true" className="mt-1 shrink-0 text-slate-400" />
                        <span>
                          {stepLabel(code, r.key)} · {channelName(r.channel)} · {plural(r.n, 'person', 'people')}
                          <span className="block text-sm text-slate-500">
                            {same ? fmtDate(r.last_at) : `${fmtDate(r.first_at, { year: false })} – ${fmtDate(r.last_at)}`}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : 'Nothing recorded in the app for this list.'}
        </dd>
        <dt className="text-sm font-medium text-slate-500 sm:pt-0.5">Zoho, to whole lists</dt>
        <dd className="-mt-2 text-[15px] text-slate-900 sm:mt-0">
          Not available yet. Zoho&apos;s own send record (October to 14 November 2026) is not copied to this page.
        </dd>
      </dl>
    </div>
  );
}

function stepLabel(code, key) {
  const c = campaignFor(code);
  const t = c?.touches?.find((x) => x.key === key);
  if (t) return t.label;
  const g = /^g(\d+)$/.exec(String(key || ''));
  if (g) return `Gmail email ${g[1]} (written for each person, not this campaign's text)`;
  return String(key || 'Message').replace(/[-_]+/g, ' ').replace(/^\w/, (x) => x.toUpperCase());
}

function OldCampaignCard({ code, campaign, state, msgList, msgsReady, msgsLoading, appKeys, listsReady, open, onToggle }) {
  const [version, setVersion] = useState({ app: '', region: '' });
  const gmail = useMemo(() => gmailByKey(msgList), [msgList]);
  const inApp = msgList ? msgList.in_app : (SEGMENTS[code] ? true : undefined);
  const touches = campaign.touches || [];
  const calls = useMemo(() => {
    if (!open) return [];
    try { return renderCalls(campaign, { app: version.app, region: version.region, company: null }) || []; } catch { return []; }
  }, [campaign, open, version]);
  // Only sends of THIS campaign's touches count here (a list's own Gmail emails 1–5 had other texts).
  const ownKeys = new Set(touches.map((t) => t.key));
  const gmailSent = Object.entries(gmail).filter(([k]) => ownKeys.has(k)).reduce((n, [, g]) => n + g.sent, 0);
  const appSent = Object.entries(appKeys).filter(([k]) => ownKeys.has(k)).flatMap(([, rows]) => rows).reduce((n, r) => n + (r.n || 0), 0);
  const summary = [
    plural(touches.length, 'step'),
    msgsReady && gmailSent ? `${fmtNum(gmailSent)} of its emails sent from Gmail` : null,
    listsReady && appSent ? `${fmtNum(appSent)} of its messages recorded in the app` : null,
  ].filter(Boolean).join(' · ');

  return (
    <Fold id={`old-${code}`} open={open} onToggle={onToggle} muted title={campaign.name}
      badges={<Pill tone={STATE_TONE[state.key]}>{state.label}</Pill>} summary={summary}>
      <div className="space-y-6">
        <StateLines state={state} />
        <p className="text-[15px] text-slate-700">
          List: <span className="font-semibold text-slate-900">{listLabel(code, msgList?.name || campaign.name)}</span>
          {inApp && SEGMENTS[code] && (
            <Button to={leadsUrl({ list: code })} variant="link" size="sm" iconRight={ChevronRight} className="ml-1">See its people</Button>
          )}
        </p>

        <WentOut code={code} msgList={msgList} msgsReady={msgsReady} msgsLoading={msgsLoading} appKeys={appKeys} listsReady={listsReady} inApp={inApp} />

        <section aria-label={`Steps and texts: ${campaign.name}`} className="space-y-3">
          <h4 className="text-[17px] font-semibold text-slate-900">Steps and texts</h4>
          <p className="text-[15px] text-slate-600">
            Each step had one email and, for most, a WhatsApp. Each email had the company&apos;s name where it says &ldquo;company name&rdquo;.
          </p>
          <VersionPickers code={code} campaign={campaign} value={version} onChange={setVersion} />
          <ol className="space-y-3">
            {touches.map((t, i) => {
              const g = gmail[t.key];
              const app = appKeys[t.key] || [];
              return (
                <li key={t.key} className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-500 text-sm font-bold text-white">{i + 1}</span>
                    <span className="text-[16px] font-semibold text-slate-900">{t.label}</span>
                    {touchWhen(t.day) && <span className="text-sm text-slate-500">· {touchWhen(t.day)}</span>}
                  </div>
                  {(g || app.length > 0) && (
                    <CountChips className="mt-2" items={[
                      g ? { label: 'Sent from Gmail', value: g.sent, tone: 'green' } : null,
                      g && g.drafted ? { label: 'Gmail drafts not sent', value: g.drafted, tone: 'amber' } : null,
                      ...app.map((r) => ({ label: `In the app: ${channelName(r.channel)}`, value: r.n, tone: 'navy' })),
                    ]} />
                  )}
                  {g?.first && <p className="mt-1.5 text-sm text-slate-500">Gmail: {fmtWindow(g.first, g.last)}</p>}
                  {!g && !app.length && <p className="mt-1 text-sm text-slate-500">No send record for this step on this page.</p>}
                  <More summary="Read the email and WhatsApp" className="mt-1">
                    <TouchText campaign={campaign} index={i} app={version.app} region={version.region} />
                  </More>
                </li>
              );
            })}
          </ol>
        </section>

        {calls.length > 0 && (
          <More summary={`Phone call scripts (${fmtNum(calls.length)})`}>
            <ol className="space-y-3">
              {calls.map((cl, i) => (
                <li key={`${cl.label}-${i}`} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-[15px] font-semibold text-slate-900">{cl.label}</div>
                  {cl.day && <div className="text-sm text-slate-500">{touchWhen(cl.day) || cl.day}</div>}
                  <p dir="auto" className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800 [overflow-wrap:anywhere]">{cl.script}</p>
                </li>
              ))}
            </ol>
          </More>
        )}
      </div>
    </Fold>
  );
}

// The app's first email texts (July to 21 Oct 2026): one first email and one follow-up per application,
// before each list had its own campaign (campaigns/applicationEmails.js renderEmail).
function AppEmailsCard({ open, onToggle }) {
  const [app, setApp] = useState('');
  const options = useMemo(() => [
    { value: '', label: 'General version (all applications)' },
    ...Object.keys(APP_COPY).sort().map((a) => ({ value: a, label: a })),
  ], []);
  const steps = useMemo(() => (open ? [
    { key: 'intro', label: 'First email', ...renderEmail('intro', app) },
    { key: 'follow', label: 'Follow-up email', ...renderEmail('follow', app) },
  ] : []), [open, app]);
  return (
    <Fold id="old-application-emails" open={open} onToggle={onToggle} muted
      title="Application emails (first email and follow-up)"
      badges={<Pill tone="gray">Retired</Pill>}
      summary="2 steps · written per application · used by the app until 21 Oct 2026">
      <div className="space-y-6">
        <ul className="space-y-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-[15px] text-slate-700 ring-1 ring-inset ring-slate-200">
          <li><span className="font-semibold text-slate-900">Retired:</span> since 21 Oct 2026, when each list got its own campaign (the ones above).</li>
          <li><span className="font-semibold text-slate-900">What went out:</span> not available yet. These went through Zoho, and Zoho&apos;s send record is not copied to this page.</li>
        </ul>
        <Picker label="Version for" value={app} onChange={setApp} options={options} hint="Each company got the version for what it makes." className="max-w-md" />
        <ol className="space-y-3">
          {steps.map((s, i) => (
            <li key={s.key} className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-500 text-sm font-bold text-white">{i + 1}</span>
                <span className="text-[16px] font-semibold text-slate-900">{s.label}</span>
              </div>
              <More summary="Read the email" className="mt-1">
                <MessageCard subject={s.subject} body={s.body} />
              </More>
            </li>
          ))}
        </ol>
      </div>
    </Fold>
  );
}

/**
 * The whole "Older campaigns (paused)" block.
 *   msgs     — gmail_messages snapshot data (or undefined while loading / missing); msgsReady when loaded, msgsLoading before
 *   lists    — GET /marketing/campaigns/lists → lists (or undefined); listsReady when loaded
 *   switches — switches snapshot rows; holdFallback — hold list codes from the gmail snapshot
 *   openSet / toggle — which cards are open (the page opens one from a list card's link)
 */
export default function OldCampaigns({ codes, msgs, msgsReady, msgsLoading, msgsError, lists, listsReady, switches, holdFallback, openSet, toggle }) {
  const holdSet = new Set((msgs?.hold_lists || []).map((h) => h.list).concat(holdFallback || []));
  const retiredSet = new Set((msgs?.retired_lists || []).map((h) => h.list));
  const cards = codes
    .map((code) => ({ code, campaign: campaignFor(code) }))
    .filter((x) => x.campaign && !x.campaign.agentSends);

  return (
    <div className="space-y-3">
      {msgsError && (
        <Callout tone="warn" title="The Gmail send record is not available yet">
          The texts below come from the app. How many went out from Gmail shows once your Mac sends the Gmail figures.
        </Callout>
      )}
      {cards.map(({ code, campaign }) => {
        const msgList = (msgs?.lists || []).find((l) => l.list === code) || null;
        // Every list campaign had WhatsApp texts; existing customers are not a cold list.
        const state = campaignState(code, { msgList, holdSet, retiredSet, switches, coldWhatsapp: code !== 'existing-customers', touches: campaign.touches });
        return (
          <OldCampaignCard key={code} code={code} campaign={campaign} state={state} msgList={msgList} msgsReady={msgsReady} msgsLoading={msgsLoading}
            appKeys={appTouchesByKey(lists, code)} listsReady={listsReady}
            open={openSet.has(code)} onToggle={() => toggle(code)} />
        );
      })}
      <AppEmailsCard open={openSet.has('application-emails')} onToggle={() => toggle('application-emails')} />
    </div>
  );
}
