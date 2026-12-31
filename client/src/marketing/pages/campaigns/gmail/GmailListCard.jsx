// One Gmail outreach list, opened: its steps with what each says and how many got it, the texts the
// app holds, emails sent per day, and its people. READ ONLY (gmail_messages + campaigns/listCampaigns.js).
import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, DataTable, Pill, SearchBox, cx, fmtDate, fmtNum, plural } from '../../../ui';
import { SEGMENTS } from '../../../labels';
import { More } from '../bits';
import { fmtWindow, leadsUrl } from '../util';
import { CountChips, Fold } from './bits';
import { TouchText, VersionPickers } from './campaignText';
import { listLabel, listSteps, personRow, prettyDates, stepWhen, whatWords } from './data';
import SentByDay from './SentByDay';

export const LIST_STATE = {
  active: { label: 'Running', tone: 'green', box: 'bg-emerald-50 text-emerald-900 ring-emerald-200' },
  hold: { label: 'On hold', tone: 'amber', box: 'bg-amber-50 text-amber-900 ring-amber-200' },
  retired: { label: 'Retired', tone: 'gray', box: 'bg-slate-50 text-slate-700 ring-slate-200' },
};

function Subjects({ subjects }) {
  if (!subjects.length) return null;
  const row = ([s, n]) => (
    <li key={s} dir="auto" className="flex items-baseline justify-between gap-3 py-1 text-[15px] text-slate-700">
      <span className="min-w-0 [overflow-wrap:anywhere]">{s}</span>
      {n > 1 && <span className="tabular shrink-0 text-sm text-slate-500">× {fmtNum(n)}</span>}
    </li>
  );
  return (
    <More summary={subjects.length === 1 ? 'See the subject used' : `See the ${fmtNum(subjects.length)} subjects used`}>
      <ul className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3 py-1">{subjects.map(row)}</ul>
    </More>
  );
}

function StepItem({ row, version, bodiesNote }) {
  const when = stepWhen(row);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy text-sm font-bold text-white">{row.n}</span>
        <span className="text-[16px] font-semibold text-slate-900">{row.name}</span>
        <span className="text-sm text-slate-500">· {when.main}</span>
      </div>
      <CountChips className="mt-2" items={[
        { label: 'Sent', value: row.sent, tone: 'green' },
        row.drafted ? { label: 'Written, not sent', value: row.drafted, tone: 'amber' } : null,
        { label: row.held && row.held === row.waiting ? 'Waiting (on hold)' : 'Waiting', value: row.waiting, tone: 'amber' },
      ]} />
      {row.first && <p className="mt-1.5 text-sm text-slate-500">Sent {fmtWindow(row.first, row.last)}</p>}
      {row.due.length > 0 && (
        <p className="mt-1 text-sm text-slate-600">
          Due: {row.due.map(([d, n]) => `${fmtDate(d, { year: false })} (${fmtNum(n)})`).join(', ')}
        </p>
      )}
      {row.held > 0 && row.held < row.waiting && <p className="mt-1 text-sm text-amber-800">{plural(row.held, 'of them is', 'of them are')} on hold.</p>}
      {row.what && !row.touch && <p className="mt-2 text-[15px] text-slate-700"><span className="font-medium text-slate-900">What it says: </span>{prettyDates(whatWords(row.what))}</p>}

      <div className="mt-2">
        {row.touch ? (
          <More summary="Read the email and WhatsApp">
            <p className="mb-3 text-sm text-slate-500">The app campaign&apos;s text for this step. Each email had the company&apos;s name where it says &ldquo;company name&rdquo;.</p>
            <TouchText campaign={row.touch.campaign} index={row.touch.index} app={version.app} region={version.region} />
          </More>
        ) : (
          <>
            <p className="text-sm text-slate-500">
              Each email was written for the person, so there is no one text. {bodiesNote || 'The text itself is in your Gmail.'}
            </p>
            <Subjects subjects={row.subjects} />
          </>
        )}
      </div>
    </li>
  );
}

export default function GmailListCard({ list, open, onToggle, bodiesNote, today, onPerson }) {
  const [version, setVersion] = useState({ app: '', region: '' });
  const [q, setQ] = useState('');
  const st = LIST_STATE[list.state] || LIST_STATE.hold;
  const c = list.counts || {};
  const steps = useMemo(() => (open ? listSteps(list) : null), [list, open]);
  const people = useMemo(() => (open ? (list.people || []).map((p) => personRow(list, p)) : []), [list, open]);
  const shown = q.trim()
    ? people.filter((r) => r.company.toLowerCase().includes(q.trim().toLowerCase()))
    : people;
  const touchCampaign = steps?.rows.find((r) => r.touch)?.touch.campaign || null;

  const summary = c.people
    ? [plural(c.people, 'person', 'people'), `${plural(c.emails_sent || 0, 'email')} sent`,
      c.active ? `${fmtNum(c.active)} waiting` : null, c.stopped ? `${fmtNum(c.stopped)} stopped` : null].filter(Boolean).join(' · ')
    : 'Nobody emailed yet';

  return (
    <Fold id={`gm-list-${list.list}`} open={open} onToggle={onToggle} muted={list.state === 'retired'}
      title={listLabel(list.list, list.name)} badges={<Pill tone={st.tone}>{st.label}</Pill>} summary={summary}>
      {open && steps && (
      <div className="space-y-6">
        {list.why && <p className={cx('rounded-xl px-3 py-2.5 text-[15px] ring-1 ring-inset', st.box)}>{prettyDates(list.why)}</p>}

        <section aria-label={`Steps and texts: ${listLabel(list.list, list.name)}`}>
          <h4 className="text-[17px] font-semibold text-slate-900">Steps and texts</h4>
          {list.plan ? (
            <>
              {list.plan.note && <p className="mt-1 text-[15px] text-slate-600">{prettyDates(list.plan.note)}</p>}
              {touchCampaign && (
                <div className="mt-3">
                  <VersionPickers code={list.list} campaign={touchCampaign} value={version} onChange={setVersion} />
                </div>
              )}
              <ol className="mt-3 space-y-3">
                {steps.rows.map((r) => <StepItem key={r.key} row={r} version={version} bodiesNote={bodiesNote} />)}
                {steps.nextNew && (
                  <li className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 sm:p-4">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[16px] font-semibold text-slate-900">Next email</span>
                      <Pill tone="amber">{steps.nextNew.held === steps.nextNew.count ? 'On hold' : 'Waiting'}</Pill>
                    </div>
                    <CountChips className="mt-2" items={[{ label: 'Waiting', value: steps.nextNew.count, tone: 'amber' }]} />
                    {steps.nextNew.what && <p className="mt-2 text-[15px] text-slate-700">{whatWords(steps.nextNew.what)}</p>}
                    {steps.nextNew.why && <p className="mt-1 text-sm text-slate-500">{steps.nextNew.why}</p>}
                  </li>
                )}
              </ol>
            </>
          ) : (
            <p className="mt-1 text-[15px] text-slate-600">{list.plan_note || 'The steps for this list are not available yet.'}</p>
          )}
        </section>

        {Object.keys(list.sent_by_day || {}).length > 0 && (
          <section aria-label="Emails sent each day">
            <h4 className="text-[17px] font-semibold text-slate-900">Emails sent each day</h4>
            <SentByDay compact byDay={list.sent_by_day} today={today} className="mt-1" />
          </section>
        )}

        {people.length > 0 && (
          <section aria-label="People on this list">
            <h4 className="text-[17px] font-semibold text-slate-900">People</h4>
            <p className="mt-0.5 text-[15px] text-slate-600">Who got which email and where each person stands. Tap a person to see their emails.</p>
            {people.length > 10 && (
              <SearchBox value={q} onChange={setQ} placeholder="Find a company" label="Find a company on this list" className="mt-3 max-w-md" />
            )}
            <DataTable className="mt-3" caption={`People on ${listLabel(list.list, list.name)}`} rows={shown} rowKey="id"
              onRowClick={(r) => onPerson(list, r)} initialSort={{ key: 'state', dir: 'asc' }} pageSize={25}
              empty={q ? 'No company matches that search.' : 'Nobody on this list yet.'}
              columns={[
                {
                  key: 'company', label: 'Company', sortValue: (r) => r.company.toLowerCase(),
                  render: (r) => <span dir="auto" className="font-semibold text-slate-900">{r.company}</span>,
                },
                {
                  key: 'reached', label: 'Got up to', sortValue: (r) => r.reachedN,
                  render: (r) => (
                    <div>
                      <div>{r.reached}</div>
                      {r.sentCount > 1 && <div className="text-sm text-slate-500">{plural(r.sentCount, 'email')} sent</div>}
                    </div>
                  ),
                },
                {
                  key: 'last', label: 'Last sent', nowrap: true, defaultDir: 'desc', sortValue: (r) => r.lastSentAt || '',
                  render: (r) => (r.lastSentAt ? fmtDate(r.lastSentAt, { year: false }) : <span className="text-slate-400">—</span>),
                },
                {
                  key: 'state', label: 'Where they stand', minWidth: '13rem', sortValue: (r) => r.order,
                  render: (r) => (
                    <div className="space-y-0.5">
                      <Pill tone={r.tone}>{r.state}</Pill>
                      {r.why && <div className="text-sm text-slate-500">{r.why}{r.stoppedAt ? ` (${fmtDate(r.stoppedAt, { year: false })})` : ''}</div>}
                    </div>
                  ),
                },
              ]} />
          </section>
        )}

        {list.in_app && SEGMENTS[list.list] && (
          <Button to={leadsUrl({ list: list.list })} variant="secondary" size="sm" iconRight={ChevronRight}>
            See this list on the Leads page
          </Button>
        )}
      </div>
      )}
    </Fold>
  );
}
