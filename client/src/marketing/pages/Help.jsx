// Help: "How your marketing works" — the loop as a simple drawing, who does what, the words
// used on the dashboard, where things are, and common questions. Static content; the search
// box (?q=) filters the words, places and questions. Deep links: /help#word-touch, /help#q-old-numbers.
import { Children, isValidElement, useMemo } from 'react';
import { ArrowRight, Bot, ChevronDown, Clock, MessageCircleQuestion, ShieldCheck, User } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import {
  Button, Callout, CopyButton, Empty, Page, SearchBox, Section, cx, useQueryParam,
} from '../ui';
import { JumpNav, useHashScroll } from './agents/JumpNav';
import { FAQ, GLOSSARY, PLACES } from './help/content';
import { FlowDiagram, TwoSources, WhoDoesWhat } from './help/Flow';

/** Plain text of a JSX node, for searching the answers. */
function nodeText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join(' ');
  if (isValidElement(node)) return Children.toArray(node.props.children).map(nodeText).join(' ');
  return '';
}

const matches = (words, ...parts) => {
  if (!words.length) return true;
  const text = parts.join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
};

function Term({ item }) {
  return (
    <div id={`word-${item.id}`} className="flex scroll-mt-24 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <dt className="text-[17px] font-semibold text-navy">{item.term}</dt>
      <dd className="mt-1 flex-1 text-[15px] leading-relaxed text-slate-700">{item.body}</dd>
      {item.link && (
        <dd>
          <Link to={item.link.to}
            className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-[15px] font-medium text-navy-600 hover:underline">
            {item.link.label} <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </dd>
      )}
    </div>
  );
}

function Place({ p }) {
  const Icon = p.icon;
  return (
    <div className="flex flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-navy-50 text-navy">
          <Icon size={19} aria-hidden="true" />
        </span>
        <h3 className="text-[17px] font-semibold leading-snug text-slate-900">{p.name}</h3>
      </div>
      <p className="mt-2 flex-1 text-[15px] leading-relaxed text-slate-600">{p.what}</p>
      {p.path && (
        <p className="mt-2 break-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[13px] text-slate-700 ring-1 ring-inset ring-slate-200">
          {p.path}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {p.href && (
          <Button href={p.href} external={p.external} variant="secondary" size="sm" iconRight={ArrowRight}>{p.linkLabel}</Button>
        )}
        {p.links && p.links.map((l) => (
          <Button key={l.href} href={l.href} variant="secondary" size="sm">{l.label}</Button>
        ))}
        {p.path && <CopyButton text={p.path} label="Copy the path" />}
        {p.to && <Button to={p.to} variant="ghost" size="sm" iconRight={ArrowRight}>{p.toLabel}</Button>}
      </div>
    </div>
  );
}

// "Asking Claude to do things": the Ask Claude buttons in four short cards.
const ASKING = [
  {
    icon: Bot, title: 'What the button does',
    body: 'Lines marked “Claude can do this” have a button. It opens a box that shows exactly what Claude will do and asks anything Claude needs, for a call how it went. Press “Yes, ask Claude” to hand it over, or Cancel.',
  },
  {
    icon: Clock, title: 'When Claude does it',
    body: 'A helper on your Mac checks every 30 minutes, 11 am to 8 pm, Monday to Saturday, while the Mac is on. The item shows “Claude is on it”, then “Done” with what was done, or “Needs you” with why. You can cancel while it is waiting.',
  },
  {
    icon: User, title: 'What only you can do',
    body: 'Pressing Send in Gmail, answering WhatsApp replies, LinkedIn notes and approving social weeks. These lines say “Only you”. Tick Done when you have finished; the line hides until a new name arrives.',
  },
  {
    icon: ShieldCheck, title: 'Nothing is ever sent by a button',
    body: 'No button sends an email, WhatsApp or LinkedIn message, spends money or deletes anything. Emails Claude writes wait in your Gmail Drafts for you. A note you add is kept as a note, not followed as an instruction. For anything else, ask in a chat.',
  },
];

function Question({ item, forceOpen }) {
  return (
    <details id={`q-${item.id}`} open={forceOpen || undefined}
      className="group scroll-mt-24 rounded-2xl border border-slate-200 bg-white shadow-sm open:border-navy-200">
      <summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-3 px-4 py-3 text-[16px] font-semibold text-slate-900 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">{item.q}</span>
        <ChevronDown size={20} aria-hidden="true" className="shrink-0 text-slate-400 transition group-open:rotate-180" />
      </summary>
      <div className="border-t border-slate-100 px-4 pb-4 pt-3 text-[15px] leading-relaxed text-slate-700 sm:px-5">
        {item.a}
        {item.link && (
          <Link to={item.link.to}
            className="mt-2 inline-flex min-h-[44px] items-center gap-1 font-medium text-navy-600 hover:underline">
            {item.link.label} <ArrowRight size={15} aria-hidden="true" />
          </Link>
        )}
      </div>
    </details>
  );
}

export default function Help() {
  const [q, setQ] = useQueryParam('q', '');
  const words = useMemo(() => q.trim().toLowerCase().split(/\s+/).filter(Boolean), [q]);
  const searching = words.length > 0;

  const glossary = useMemo(() => GLOSSARY.filter((g) => matches(words, g.term, g.body)), [words]);
  const places = useMemo(() => PLACES.filter((p) => matches(words, p.name, p.what, p.path || '')), [words]);
  const faq = useMemo(() => FAQ.filter((f) => matches(words, f.q, nodeText(f.a))), [words]);
  const total = glossary.length + places.length + faq.length;

  // Open the question a link points at (/help#q-…), and scroll to any #section.
  useHashScroll(true);
  const { hash } = useLocation();
  const hashQ = hash.startsWith('#q-') ? decodeURIComponent(hash.slice(3)) : '';

  return (
    <Page title="Help" what="How your marketing works, what each word on this dashboard means, and where to find things.">
      <div className="space-y-3">
        <SearchBox value={q} onChange={setQ} label="Search help" className="max-w-xl"
          placeholder="Search words and questions, e.g. touch, draft, Instagram" />
        {searching ? (
          <p className="text-sm text-slate-500" aria-live="polite">
            {total ? `${total} match${total === 1 ? '' : 'es'} for “${q.trim()}”.` : `Nothing matches “${q.trim()}”.`}
            {' '}
            <button type="button" onClick={() => setQ('')} className="font-medium text-navy-600 underline-offset-2 hover:underline">Clear the search</button>
          </p>
        ) : (
          <JumpNav links={[
            { id: 'how-it-works', label: 'How it works' },
            { id: 'who-does-what', label: 'Who does what' },
            { id: 'asking-claude', label: 'Asking Claude' },
            { id: 'words', label: 'Words', count: GLOSSARY.length },
            { id: 'where', label: 'Where things are' },
            { id: 'questions', label: 'Questions', count: FAQ.length },
          ]} />
        )}
      </div>

      {!searching && (
        <>
          <Section id="how-it-works" title="How your marketing works"
            what="One loop, every day: the agents prepare, you decide, replies come back, and this dashboard shows where things stand.">
            <FlowDiagram />
          </Section>

          <Section title="Where the figures come from"
            what="Two sources. This is why some blocks say how old they are and others do not.">
            <TwoSources />
          </Section>

          <Section id="who-does-what" title="Who does what"
            what="The agents prepare and record. Anything that goes out, costs money or needs a decision stays with you.">
            <WhoDoesWhat />
          </Section>

          <Section id="asking-claude" title="Asking Claude to do things"
            what="Some red lines on Today, and some rows on Campaigns, Tenders and Website, have a button that hands the job to Claude.">
            <div className="grid gap-4 sm:grid-cols-2">
              {ASKING.map((a) => {
                const Icon = a.icon;
                return (
                  <div key={a.title} className="flex flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-navy-50 text-navy">
                        <Icon size={19} aria-hidden="true" />
                      </span>
                      <h3 className="text-[17px] font-semibold leading-snug text-slate-900">{a.title}</h3>
                    </div>
                    <p className="mt-2 flex-1 text-[15px] leading-relaxed text-slate-600">{a.body}</p>
                  </div>
                );
              })}
            </div>
            <Link to="/" className="mt-3 inline-flex min-h-[44px] items-center gap-1 text-[15px] font-medium text-navy-600 hover:underline">
              See your requests to Claude on Today <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </Section>
        </>
      )}

      {(!searching || glossary.length > 0) && (
        <Section id="words" title="Words used on this dashboard"
          what="Each word in one or two plain sentences, with where you see it.">
          <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {glossary.map((g) => <Term key={g.id} item={g} />)}
          </dl>
        </Section>
      )}

      {(!searching || places.length > 0) && (
        <Section id="where" title="Where things are"
          what="Your Gmail folders and labels, the factory app, the website and the tender folders.">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {places.map((p) => <Place key={p.id} p={p} />)}
          </div>
        </Section>
      )}

      {(!searching || faq.length > 0) && (
        <Section id="questions" title="Common questions"
          what="Tap a question to see the answer.">
          <div className="space-y-3">
            {faq.map((f) => <Question key={f.id} item={f} forceOpen={searching || hashQ === f.id} />)}
          </div>
        </Section>
      )}

      {searching && total === 0 && (
        <Empty icon={MessageCircleQuestion} title="No help matches that word"
          action={<Button variant="secondary" onClick={() => setQ('')}>Show all help</Button>}>
          Try a shorter word, or ask in a chat with Claude.
        </Empty>
      )}

      <Callout tone="info" title="Still not sure?" className={cx(searching && total === 0 && 'hidden')}>
        Ask in a chat with Claude. Anything that sends, deletes or changes a setting is always done there, with your yes.
        The dashboard&apos;s &ldquo;Ask Claude&rdquo; buttons cover only a few fixed jobs and never send anything.
      </Callout>
    </Page>
  );
}
