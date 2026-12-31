// Campaign texts shown as readable text. READ ONLY: the only button is "Copy".
// The app's campaign copy (campaigns/listCampaigns.js, campaigns/applicationEmails.js) marks
//   bold      **x** in emails, *x* in WhatsApp
//   bullets   a line starting "→ "
//   a picture [[IMG:<url>|<words>]] on its own line (the flyer or card inside the email)
//   company   Zoho's merge tag $[FNAME|<fallback>]$ (each person's company went there)
// Nothing here renders HTML: every line becomes plain React text.
import { Image as ImageIcon, Mail, MessageCircle, Paperclip } from 'lucide-react';
import { CopyButton, cx } from '../../../ui';

const FNAME = /\$\[FNAME\|[^\]]*\]\$/g;
const IMG_LINE = /^\s*\[\[IMG:([^\s|\]]+)(?:\|([^\]]*))?\]\]\s*$/;
const COMPANY_WORDS = 'company name';

/** 'https://…/phe-oman-flyer.jpg' → 'phe-oman-flyer.jpg' */
export function fileName(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop()) || String(url);
  } catch {
    return String(url || '');
  }
}

/** '🎬 Manufacturing video' → 'Manufacturing video' (the dashboard uses no emoji of its own). */
export const attachWords = (a) => String(a || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();

/** The text as plain words, for Copy: no ** markers, the picture as a line, the company as [company name]. */
export function plainText(text, style = 'email') {
  let s = String(text || '')
    .replace(FNAME, `[${COMPANY_WORDS}]`)
    .split('\n')
    .map((line) => {
      const m = IMG_LINE.exec(line);
      return m ? `[Picture: ${m[2] || fileName(m[1])}]` : line;
    })
    .join('\n');
  if (style !== 'whatsapp') s = s.replace(/\*\*([^*]+?)\*\*/g, '$1');
  return s;
}

function Inline({ text, style }) {
  const re = style === 'whatsapp'
    ? /(\$\[FNAME\|[^\]]*\]\$|\*[^*\n]+\*)/g
    : /(\$\[FNAME\|[^\]]*\]\$|\*\*[^*]+?\*\*)/g;
  return String(text).split(re).filter((p) => p !== '' && p !== undefined).map((p, i) => {
    if (/^\$\[FNAME\|/.test(p)) {
      return (
        <span key={i} title="Each person's company name went here"
          className="rounded bg-sky-100 px-1 text-[14px] font-medium text-sky-900">{COMPANY_WORDS}</span>
      );
    }
    if (style === 'whatsapp' && /^\*[^*\n]+\*$/.test(p)) return <strong key={i} className="font-semibold">{p.slice(1, -1)}</strong>;
    if (style !== 'whatsapp' && /^\*\*[^*]+?\*\*$/.test(p)) return <strong key={i} className="font-semibold">{p.slice(2, -2)}</strong>;
    return <span key={i}>{p}</span>;
  });
}

/** A picture that goes with a message: its name and a link that opens it (from the PHE website). */
export function PictureLine({ url, words, label = 'Picture in the email', className }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      className={cx('flex min-h-[44px] items-start gap-2 rounded-lg bg-amber-50 px-2.5 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200 hover:bg-amber-100', className)}>
      <ImageIcon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {label}: {words || fileName(url)} <span className="font-semibold underline">Open the picture</span>
      </span>
    </a>
  );
}

/** Message text with its line breaks, bold, bullets, pictures and the company placeholder. */
export function MessageText({ text, style = 'email', className }) {
  const lines = String(text || '').split('\n');
  return (
    <div className={cx('break-words text-[15px] leading-relaxed text-slate-800 [overflow-wrap:anywhere]', className)}>
      {lines.map((line, i) => {
        const img = IMG_LINE.exec(line);
        if (img) return <PictureLine key={i} url={img[1]} words={img[2]} className="my-1" />;
        if (!line.trim()) return <div key={i} className="h-3" aria-hidden="true" />;
        const bullet = /^\s*→\s*/.exec(line);
        if (bullet) {
          return (
            <div key={i} dir="auto" className="flex gap-2 ps-1">
              <span aria-hidden="true" className="text-slate-400">•</span>
              <span className="min-w-0"><Inline text={line.slice(bullet[0].length)} style={style} /></span>
            </div>
          );
        }
        return <div key={i} dir="auto"><Inline text={line} style={style} /></div>;
      })}
    </div>
  );
}

/**
 * One step's email and WhatsApp, as sent (the list-wide version: the company went where it says "company name").
 *   <MessageCard subject body whatsapp waImage attach />
 * whatsapp: undefined = no WhatsApp in this step; '' = the picture only, no words.
 */
export function MessageCard({ subject, body, whatsapp, waImage, attach, emailNote, className }) {
  const hasEmail = !!(subject || body);
  const hasWa = whatsapp !== undefined && whatsapp !== null && (whatsapp !== '' || !!waImage);
  return (
    <div className={cx('space-y-4', className)}>
      {attachWords(attach) && (
        <p className="flex items-start gap-2 text-sm text-slate-600">
          <Paperclip size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
          <span>Sent with: {attachWords(attach)}</span>
        </p>
      )}
      {hasEmail ? (
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-semibold text-navy-700"><Mail size={16} aria-hidden="true" /> Email</span>
            <CopyButton label="Copy email" text={`Subject: ${plainText(subject)}\n\n${plainText(body)}`} />
          </div>
          {subject && (
            <p dir="auto" className="mb-2 text-[15px] font-semibold text-slate-900 [overflow-wrap:anywhere]">
              Subject: <Inline text={subject} style="email" />
            </p>
          )}
          {body && <MessageText text={body} className="rounded-xl border border-slate-200 bg-slate-50 p-3" />}
          {emailNote && <p className="mt-1.5 text-sm text-slate-500">{emailNote}</p>}
        </div>
      ) : (
        <p className="text-[15px] text-slate-500">No email in this step.</p>
      )}
      {hasWa ? (
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-semibold text-emerald-700"><MessageCircle size={16} aria-hidden="true" /> WhatsApp</span>
            {whatsapp && <CopyButton label="Copy WhatsApp" text={whatsapp} />}
          </div>
          {waImage && <PictureLine url={waImage} label="Picture sent with it" className="mb-2" />}
          {whatsapp
            ? <MessageText text={whatsapp} style="whatsapp" className="rounded-xl border border-emerald-100 bg-emerald-50 p-3" />
            : <p className="text-[15px] text-slate-600">The picture only, with no words.</p>}
        </div>
      ) : (
        <p className="text-[15px] text-slate-500">No WhatsApp in this step.</p>
      )}
    </div>
  );
}
