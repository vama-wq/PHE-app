// Website & SEO → "Blog": topics waiting for her OK, approved topics, and published articles.
// Each waiting topic has "Approve" / "Approve and write now" / "Not this one" (requests/): a confirm
// box first, then Claude updates the blog list on her Mac. Nothing here changes the website: the
// blog agent publishes only after her yes in its own chat. Until the server lists these actions,
// the old way shows (copy the approval words into a chat).
import { Bot, CheckCircle2, Hourglass, MessageSquare, PenLine, Search } from 'lucide-react';
import { Callout, CopyButton, Empty, Freshness, Section, cx, fmtDate, fmtNum, fmtRel, plural } from '../../ui';
import { RowActions } from '../../requests/RequestBits';
import useRequests from '../../requests/useRequests';
import { ROW_BUTTONS, targets } from '../../requests/actionsUi';
import { ExtLink } from './bits';
import { dmyToIso, fmtPos, googlePage, plainNote, samePath, siteUrl } from './data';

function Column({ icon: Icon, title, what, count, tone, children }) {
  const head = {
    attention: 'border-t-accent',
    navy: 'border-t-navy',
    ok: 'border-t-emerald-500',
  }[tone] || 'border-t-slate-300';
  return (
    <section className={cx('flex min-w-0 flex-col rounded-2xl border border-slate-200 border-t-4 bg-slate-50/60 shadow-sm', head)}
      aria-label={title}>
      <div className="px-4 pb-2 pt-4">
        <h3 className="flex items-center gap-2 text-[17px] font-semibold text-slate-900">
          <Icon size={19} aria-hidden="true" className={tone === 'attention' ? 'text-accent' : tone === 'ok' ? 'text-emerald-600' : 'text-navy-500'} />
          <span>{title}</span>
          <span className={cx('tabular ml-auto rounded-full px-2.5 text-[14px] leading-6',
            tone === 'attention' && count ? 'bg-accent text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200')}>{fmtNum(count, { fallback: '0' })}</span>
        </h3>
        <p className="mt-0.5 text-sm text-slate-500">{what}</p>
      </div>
      <div className="flex-1 space-y-3 px-3 pb-3">{children}</div>
    </section>
  );
}

function TopicCard({ children, className }) {
  return <article className={cx('rounded-xl border border-slate-200 bg-white p-4 shadow-sm', className)}>{children}</article>;
}

function Keyword({ value }) {
  if (!value) return null;
  return (
    <p className="mt-2 flex items-start gap-1.5 text-sm text-slate-600">
      <Search size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-slate-400" />
      <span>Main search words: <span className="font-medium text-slate-800">{value}</span></span>
    </p>
  );
}

export default function Blog({ blog, blogError, blogUpdatedAt, seo }) {
  const canAsk = useRequests().ready;
  if (!blog) {
    return (
      <Section title="Blog" what="Topic ideas from the SEO report, the topics you approved, and the articles live on phe.co.in."
        actions={<Freshness at={blogUpdatedAt} />}>
        <Empty icon={PenLine} title="The blog list is not available yet">
          {blogError
            ? `Your Mac could not read the blog list this time. It comes back after its next successful push. (Technical detail: ${blogError})`
            : 'It appears once your Mac sends the blog list (about every 30 minutes while it is awake).'}
        </Empty>
      </Section>
    );
  }

  const proposed = Array.isArray(blog.proposed) ? blog.proposed : [];
  const approved = Array.isArray(blog.approved) ? blog.approved : [];
  const published = [...(Array.isArray(blog.published) ? blog.published : [])]
    .sort((a, b) => String(b.published_on || '').localeCompare(String(a.published_on || '')));

  // How each published article does in Google (from the latest SEO report, when the page is in it).
  const latest = seo?.latest || {};
  const pages = Array.isArray(latest.top_pages) ? latest.top_pages : [];
  const keywords = Array.isArray(seo?.keywords) ? seo.keywords : [];
  const lastDay = dmyToIso(latest.gsc_last_day);
  const googleFor = (t) => (t.url ? pages.find((p) => samePath(p.page, t.url)) : null);
  const keywordFor = (t) => keywords.find((k) => k.ranking && t.url && k.page && samePath(k.page, t.url))
    || keywords.find((k) => k.ranking && t.target_keyword && String(k.keyword).toLowerCase() === String(t.target_keyword).toLowerCase());

  return (
    <Section
      title={proposed.length ? `Blog: ${plural(proposed.length, 'topic')} waiting for your OK` : 'Blog'}
      what="Topic ideas from the SEO report, the topics you approved, and the articles already live on phe.co.in."
      info="The SEO report suggests topics from real Google searches. Nothing is written until you approve a topic, and nothing goes on the website until you say yes to the finished article."
      actions={<Freshness at={blogUpdatedAt} />}
    >
      {canAsk ? (
        <Callout tone="info" icon={Bot} title="Approve a topic right here" className="mb-5">
          Press Approve, check what Claude will do, and say yes. Claude picks it up within 30 minutes while your Mac is on.
          &ldquo;Approve and write now&rdquo; also starts the blog agent. Nothing goes on phe.co.in until you say yes to the finished
          article in the blog agent&apos;s chat.
        </Callout>
      ) : (
        <Callout tone="info" icon={MessageSquare} title="To approve a topic, tell Claude in a chat which one" className="mb-5">
          The Copy button under each idea copies a ready sentence you can paste into the chat.
        </Callout>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Column icon={Hourglass} tone="attention" title="Waiting for your OK" count={blog.counts?.proposed ?? proposed.length}
          what="Ideas the SEO report found in Google searches. Why = the searches behind the idea.">
          {proposed.length ? proposed.map((t, i) => (
            <TopicCard key={`${t.topic}-${i}`}>
              <h4 className="text-[16px] font-semibold leading-snug text-slate-900">{t.topic}</h4>
              <Keyword value={t.target_keyword} />
              {t.why && (
                <p className="mt-2 text-sm text-slate-700"><span className="font-semibold">Why: </span>{plainNote(t.why)}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-slate-500">{t.proposed_on ? `Suggested ${fmtDate(t.proposed_on)}` : 'Suggested by the SEO report'}</span>
                {!canAsk && <CopyButton text={`Please approve this blog topic: "${t.topic}"`} label="Copy approval words" />}
              </div>
              {canAsk && (
                <RowActions buttons={ROW_BUTTONS.blog} target={targets.blog(t)} name={t.topic} context="Blog topic idea" className="mt-3" />
              )}
            </TopicCard>
          )) : (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-[15px] text-slate-500">
              No ideas waiting. The SEO report suggests new ones on Mondays when it finds a good search.
            </p>
          )}
        </Column>

        <Column icon={PenLine} tone="navy" title="Approved: next to write" count={blog.counts?.approved ?? approved.length}
          what="Topics you said yes to. The Blog agent writes these when you press Run now.">
          {approved.length ? approved.map((t, i) => (
            <TopicCard key={`${t.topic}-${i}`}>
              <h4 className="text-[16px] font-semibold leading-snug text-slate-900">{t.topic}</h4>
              <Keyword value={t.target_keyword} />
              <p className="mt-2 text-[13px] text-slate-500">{t.approved_on ? `Approved ${fmtDate(t.approved_on)}` : 'Approved'}</p>
            </TopicCard>
          )) : (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-[15px] text-slate-500">
              Nothing approved right now. When you approve a topic, it shows here until the Blog agent writes it.
            </p>
          )}
        </Column>

        <Column icon={CheckCircle2} tone="ok" title="Published" count={blog.counts?.published ?? published.length}
          what="Live on phe.co.in, newest first. Tap a title to open the article.">
          {published.length ? published.map((t, i) => {
            const g = googleFor(t);
            const k = keywordFor(t);
            return (
              <TopicCard key={`${t.url || t.topic}-${i}`}>
                <h4 className="text-[16px] font-semibold leading-snug">
                  {t.url ? <ExtLink href={siteUrl(t.url)}>{t.topic}</ExtLink> : <span className="text-slate-900">{t.topic}</span>}
                </h4>
                <p className="mt-1 text-[13px] text-slate-500">
                  {t.published_on ? `Published ${fmtDate(t.published_on)}${fmtRel(t.published_on) !== fmtDate(t.published_on) ? ` (${fmtRel(t.published_on)})` : ''}` : 'Published'}
                </p>
                <Keyword value={t.target_keyword} />
                {(g || k) && (
                  <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
                    {g && (
                      <p>
                        <span className="tabular font-semibold text-slate-900">{fmtNum(g.clicks)}</span> Google clicks,{' '}
                        <span className="tabular font-semibold text-slate-900">{fmtNum(g.impressions)}</span> impressions
                        {lastDay ? ` in the 28 days to ${fmtDate(lastDay, { year: false })}` : ''}.
                      </p>
                    )}
                    {k && k.position !== null && k.position !== undefined && (
                      <p className={g ? 'mt-1' : ''}>
                        Place <span className="tabular font-semibold text-slate-900">{fmtPos(k.position)}</span> ({googlePage(k.position)}) for &ldquo;{k.keyword}&rdquo;
                        {Number(k.change) > 0 ? `, up ${fmtPos(k.change)}` : Number(k.change) < 0 ? `, down ${fmtPos(Math.abs(k.change))}` : ''}.
                      </p>
                    )}
                  </div>
                )}
              </TopicCard>
            );
          }) : (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-[15px] text-slate-500">
              No articles yet. Published articles appear here with a link to phe.co.in.
            </p>
          )}
        </Column>
      </div>
    </Section>
  );
}
