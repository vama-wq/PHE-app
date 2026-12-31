// The stall ★ campaign texts for one person, READ ONLY. The agents write and send every
// email and WhatsApp of this campaign and record what went; the dashboard only shows them.
// Each person's own messages are in campaign_sequence (from kk_star_app_sync.cjs), shown with
// the stall ★ render logic in campaigns/listCampaigns.js.
import { useMemo } from 'react';
import { CheckCircle2, Image as ImageIcon, Lock, Mail, MessageCircle } from 'lucide-react';
import { Callout, InfoTip, Pill, cx, fmtDate } from '../../ui';
import { campaignFor, renderTouch } from '../../campaigns/listCampaigns';
import { RichText } from './bits';

const STALL_STAR = 'khadya-khurak-stall-star';

export default function StallStarMessages({ prospect: p, history }) {
  const campaign = campaignFor(STALL_STAR);
  const seq = p.sequence;

  const touches = useMemo(() => {
    if (!campaign) return [];
    const sent = history?.touches || [];
    return campaign.touches.map((t, i) => {
      const r = renderTouch(campaign, i, { app: '', region: '', company: p.company, seq });
      const done = (ch) => sent.find((x) => (x.touch_key === t.key || x.touch_key.endsWith(`:${t.key}`)) && x.channel === ch) || null;
      return { ...r, n: t.key.replace(/^t/, ''), emailSent: done('email'), waSent: done('whatsapp'), hasText: !!(r.subject || r.body || r.whatsapp) };
    });
  }, [campaign, history, p.company, seq]);

  if (!campaign) return null;
  if (p.sequence_error) return <Callout tone="warn" title="The campaign texts could not be read">{p.sequence_error}</Callout>;
  if (!seq) {
    return (
      <p className="text-[15px] text-slate-600">
        No stall ★ messages are saved for this person yet. The agents add them when they plan this person&apos;s messages.
      </p>
    );
  }
  const firstOpen = touches.findIndex((t) => t.hasText && !(t.emailSent || t.waSent));
  const openIndex = firstOpen >= 0 ? firstOpen : touches.findIndex((t) => t.hasText);

  return (
    <div className="space-y-3">
      <Callout tone="info" icon={Lock} title="Read only: the agents send these">
        These are the exact emails and WhatsApps written for this person. The agents send them from Gmail and WhatsApp and record
        each one, so there is nothing to send or mark here.
      </Callout>
      {seq.tier && (
        <p className="flex flex-wrap items-center gap-1 text-[15px] text-slate-700">
          <span>Group:</span> <Pill tone="violet">Tier {seq.tier}</Pill>
          <InfoTip title="Tiers">
            The agents sort stall ★ visitors into tiers by how promising they are. Tier A people get a call after touch 1, Tier B after touch 4.
          </InfoTip>
        </p>
      )}
      <div className="space-y-2">
        {touches.map((t, i) => (
          <details key={t.key} open={i === openIndex} className={cx('group rounded-xl border bg-white', t.hasText ? 'border-slate-200' : 'border-dashed border-slate-200')}>
            <summary className="flex min-h-[48px] cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 hover:bg-slate-50">
              <span className={cx('text-[15px] font-semibold', t.hasText ? 'text-slate-900' : 'text-slate-400')}>Touch {t.n}: {t.label}</span>
              {t.day && <span className="text-sm text-slate-500">· planned {t.day}</span>}
              <span className="ml-auto flex flex-wrap gap-1.5">
                {t.emailSent && <Pill tone="green" icon={CheckCircle2}>Email sent {fmtDate(t.emailSent.done_at, { year: false })}</Pill>}
                {t.waSent && <Pill tone="green" icon={CheckCircle2}>WhatsApp sent {fmtDate(t.waSent.done_at, { year: false })}</Pill>}
                {!t.emailSent && !t.waSent && t.status && <Pill tone={t.hasText ? 'sky' : 'gray'}>{t.status}</Pill>}
              </span>
            </summary>
            {t.hasText && (
              <div className="space-y-4 border-t border-slate-100 px-3 py-3">
                {t.status && (t.emailSent || t.waSent) && <p className="text-sm text-slate-500">Agent&apos;s record: {t.status}</p>}
                {t.photo && (
                  <p className="inline-flex items-center gap-2 text-sm text-amber-900">
                    <ImageIcon size={16} aria-hidden="true" className="shrink-0" /> Photo with this message: {t.photo}
                  </p>
                )}
                {(t.subject || t.body) && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-navy-700">
                      <Mail size={16} aria-hidden="true" /> Email
                    </div>
                    {t.subject && <p className="mb-2 text-[15px] font-semibold text-slate-900">Subject: {t.subject}</p>}
                    {t.body && <RichText text={t.body} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-slate-800" />}
                  </div>
                )}
                {t.whatsapp && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-emerald-700">
                      <MessageCircle size={16} aria-hidden="true" /> WhatsApp
                    </div>
                    <RichText text={t.whatsapp} style="whatsapp" className="rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-slate-800" />
                  </div>
                )}
              </div>
            )}
          </details>
        ))}
      </div>
    </div>
  );
}
