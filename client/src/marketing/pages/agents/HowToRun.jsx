// "How to run an agent": the steps in the Claude desktop app. Plain words, numbered.
import { Lightbulb, Moon, ShieldCheck } from 'lucide-react';

const STEPS = [
  { title: 'Open the Claude app on your Mac.', body: null },
  { title: 'Click Scheduled in the left sidebar.', body: 'You see the list of your agents (the app calls them scheduled tasks).' },
  {
    title: 'Click the agent you want.',
    body: 'Its name in the app is at the bottom of each card on this page, after "In the Claude app".',
  },
  { title: 'Press Run now.', body: 'The agent starts straight away in its own session.' },
  {
    title: 'Answer its questions in that session.',
    body: 'If it needs your permission, the request shows in its own session. For its plain commands, which run one of its own scripts (for example "node pick.cjs 20"), click Always allow so it does not ask again next time.',
  },
];

export default function HowToRun() {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <ol className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex items-start gap-3">
            <span aria-hidden="true"
              className="tabular inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy text-[15px] font-bold text-white">
              {i + 1}
            </span>
            <div className="min-w-0 pt-0.5">
              <div className="text-[16px] font-semibold text-slate-900">{s.title}</div>
              {s.body && <p className="mt-0.5 text-[15px] leading-relaxed text-slate-600">{s.body}</p>}
            </div>
          </li>
        ))}
      </ol>
      <div className="space-y-3">
        <Tip icon={Moon} title="Timed agents need your Mac awake">
          They run on your Mac, so it must be on and the Claude app open at their time. If the Mac was asleep, press
          Run now when you are back.
        </Tip>
        <Tip icon={ShieldCheck} title="Only allow what looks plain">
          If a request looks unusual, or asks to send, delete or pay for something, do not allow it. Ask in a chat first.
        </Tip>
        <Tip icon={Lightbulb} title="Start run-now agents when you have time">
          Agents that run only when you press Run now (such as the blog writer and tenders) may ask for your yes while
          they work, so start them when you have a few minutes at your desk.
        </Tip>
      </div>
    </div>
  );
}

function Tip({ icon: Icon, title, children }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-navy-100 bg-navy-50 p-4">
      <Icon size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-navy-500" />
      <div className="min-w-0">
        <div className="text-[15px] font-semibold text-navy-900">{title}</div>
        <p className="mt-0.5 text-[15px] leading-relaxed text-navy-900/80">{children}</p>
      </div>
    </div>
  );
}
