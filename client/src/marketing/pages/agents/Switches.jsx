// "Safety switches": what is stopped, paused or on hold, since when and why (switches snapshot).
// Information only. Switches are changed in a chat with Claude, never from the dashboard.
import {
  Ban, Compass, Instagram, MailX, MessageCircleOff, MessageSquare, PauseCircle, ShieldAlert,
} from 'lucide-react';
import {
  Callout, Card, Empty, Freshness, Pill, cx, fmtDate, toDate,
} from '../../ui';
import { segmentName, segmentShort } from '../../labels';
import { fmtWhen, istDaysFromNow } from './cron';

const ICONS = {
  cold_whatsapp: MessageCircleOff,
  stall_star_whatsapp: MessageSquare,
  instagram: Instagram,
  sales_navigator: Compass,
  zoho: MailX,
};

const LABEL_TONES = {
  Stopped: 'rose',
  'Stopped for 48 hours': 'amber',
  Paused: 'amber',
  'On hold': 'amber',
  Cancelled: 'gray',
  'Switched off': 'gray',
  On: 'green',
};
const toneFor = (sw) => LABEL_TONES[sw.label] || (sw.state === 'on' ? 'green' : sw.state === 'hold' ? 'amber' : 'rose');

/** 'today' | 'yesterday' | '45 days ago' | 'in 2 days' — counted in India calendar days. */
export function daysAgoWords(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return null;
  const days = -istDaysFromNow(d, now);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days > 1) return `${days} days ago`;
  if (days === -1) return 'tomorrow';
  return `in ${-days} days`;
}

function sinceWords(since, now) {
  if (!toDate(since)) return null;
  return `Since ${fmtDate(since)} (${daysAgoWords(since, now)})`;
}

function SwitchCard({ sw, now }) {
  const Icon = ICONS[sw.key] || (sw.state === 'on' ? MessageSquare : Ban);
  const on = sw.state === 'on';
  const since = sinceWords(sw.since, now);
  const until = toDate(sw.until);
  return (
    <div className={cx('flex h-full flex-col rounded-2xl border bg-white p-4 shadow-sm sm:p-5',
      on ? 'border-emerald-200' : 'border-slate-200')}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={cx('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
            on ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600')}>
            <Icon size={19} aria-hidden="true" />
          </span>
          <h3 className="text-[17px] font-semibold leading-snug text-slate-900">{sw.name}</h3>
        </div>
        <Pill tone={toneFor(sw)}>{sw.label || (on ? 'On' : 'Stopped')}</Pill>
      </div>
      <p className="mt-3 text-[15px] leading-relaxed text-slate-700">{sw.why || 'No reason recorded.'}</p>
      {(since || until) && (
        <p className="mt-2 text-sm text-slate-500">
          {since}
          {until && <>{since ? ' · ' : ''}until {fmtWhen(until, now)}</>}
        </p>
      )}
    </div>
  );
}

function HoldCard({ rows, now }) {
  const sinceSet = [...new Set(rows.map((r) => r.since).filter(Boolean))];
  const why = [...new Set(rows.map((r) => r.why).filter(Boolean))];
  return (
    <Card tone="warn"
      title={(
        <span className="inline-flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <PauseCircle size={19} aria-hidden="true" />
          </span>
          <span>{rows.length === 1 ? '1 email list is on hold' : `${rows.length} email lists are on hold`}</span>
        </span>
      )}
      actions={<Pill tone="amber">On hold</Pill>}
      what={why.length === 1 ? why[0] : 'Each list waits for your OK before any email goes to it.'}>
      <ul className="flex flex-wrap gap-2" aria-label="Lists on hold">
        {rows.map((r) => {
          const name = r.list ? segmentName(r.list) : r.name;
          return (
            <li key={r.key}>
              <Pill tone="slate" title={`${name}${r.since ? ` · on hold since ${fmtDate(r.since)}` : ''}`}>
                {r.list ? segmentShort(r.list) : r.name}
              </Pill>
            </li>
          );
        })}
      </ul>
      {sinceSet.length === 1 && <p className="mt-3 text-sm text-slate-500">{sinceWords(sinceSet[0], now)}</p>}
    </Card>
  );
}

export default function Switches({ snap, now }) {
  const data = snap?.data;
  if (!snap || !data || data.error || !Array.isArray(data.switches)) {
    return (
      <Empty icon={ShieldAlert} title="Not available yet">
        The list of switches comes from your Mac with the other figures, every 30 minutes while the Mac is awake.
        {data?.error ? ' The last attempt could not read it.' : ''}
      </Empty>
    );
  }
  const list = data.switches;
  const stopped = list.filter((s) => s.state !== 'on' && s.state !== 'hold');
  const on = list.filter((s) => s.state === 'on');
  const hold = list.filter((s) => s.state === 'hold');

  return (
    <div className="space-y-5">
      <Freshness at={snap.updated_at} />
      {!list.length && <Empty title="Nothing is stopped or on hold">Every switch is on.</Empty>}
      {stopped.length > 0 && (
        <div>
          <h3 className="mb-3 text-[17px] font-semibold text-slate-800">Stopped or paused</h3>
          <div className="grid gap-4 md:grid-cols-2">
            {stopped.map((sw) => <SwitchCard key={sw.key} sw={sw} now={now} />)}
          </div>
        </div>
      )}
      {on.length > 0 && (
        <div>
          <h3 className="mb-3 text-[17px] font-semibold text-slate-800">On, with limits</h3>
          <div className="grid gap-4 md:grid-cols-2">
            {on.map((sw) => <SwitchCard key={sw.key} sw={sw} now={now} />)}
          </div>
        </div>
      )}
      {hold.length > 0 && (
        <div>
          <h3 className="mb-3 text-[17px] font-semibold text-slate-800">Email lists on hold</h3>
          <HoldCard rows={hold} now={now} />
        </div>
      )}
      <Callout tone="info" title="These are information only">
        Nothing on this dashboard can switch them. To change one, ask in a chat with Claude.
      </Callout>
    </div>
  );
}
