// Website & SEO → "Leads": taps on the contact buttons of phe.co.in, split five ways (Google Analytics).
import { ArrowRight, Globe2, Hand, LayoutTemplate, MessageCircle, Package } from 'lucide-react';
import { Button, Callout, Card, Empty, Freshness, Section, StatGrid, fmtDate, fmtNum, plural } from '../../ui';
import { BarList, ExtLink } from './bits';
import { isNotSet, methodName, niceRange, pageTitle, pathOf, sectionName, siteUrl } from './data';

const PLACEHOLDER = /^\(see /i;   // "(see lead_by_button)": the report's way of saying "split elsewhere"

function rowsFrom(list, nameOf, { notSetLabel } = {}) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && Number(r.count) > 0)
    .map((r) => {
      const unset = isNotSet(r.name);
      return { key: r.name || '(not set)', label: unset ? (notSetLabel || 'Not recorded') : nameOf(r.name), value: Number(r.count), muted: unset };
    })
    .sort((a, b) => (a.muted - b.muted) || (b.value - a.value));
}

function CardTitle({ icon: Icon, children }) {
  return <span className="inline-flex items-center gap-2"><Icon size={18} aria-hidden="true" className="text-navy-500" />{children}</span>;
}

/** "WhatsApp: 37 of 42 taps" from the biggest real row. */
function lead(rows, total, fallback) {
  const top = rows.find((r) => !r.muted);
  if (!top || !total) return fallback;
  return `${top.label}: ${fmtNum(top.value)} of ${plural(total, 'tap')}`;
}

export default function Leads({ seo, updatedAt }) {
  const latest = seo?.latest || {};
  const ga = latest.ga4 || null;
  const range = niceRange(ga?.range);

  if (!ga) {
    return (
      <Empty title="Lead figures are not available yet">
        {latest.note
          ? `The last report could not read Google Analytics. ${latest.note}`
          : 'They appear after the next SEO report (Mondays at 11:45 am) reads Google Analytics.'}
      </Empty>
    );
  }

  const total = Number(ga.leads) || 0;

  // By method: the detailed list, else the trend's simpler split.
  let methods = rowsFrom(ga.lead_by_button, methodName);
  if (!methods.length) {
    const lastTrend = (seo?.trend || [])[(seo?.trend || []).length - 1];
    const by = lastTrend?.leads_by_method || lastTrend?.ga4?.leads_by_method || null;
    if (by) methods = rowsFrom(Object.entries(by).map(([name, count]) => ({ name, count })), methodName);
  }
  const products = rowsFrom(ga.lead_by_product, (n) => n, { notSetLabel: 'No product named' });
  const sections = rowsFrom(ga.lead_by_section, sectionName);
  const countries = rowsFrom(ga.lead_by_country, (n) => n);
  const pages = (Array.isArray(ga.lead_details) ? ga.lead_details : [])
    .filter((r) => r && r.page && Number(r.count) > 0)
    .map((r) => ({
      key: r.page,
      label: <ExtLink href={siteUrl(r.page)}>{pageTitle(r.page)}</ExtLink>,
      sub: pathOf(r.page),
      value: Number(r.count),
    }));
  const pagesTotal = pages.reduce((s, r) => s + r.value, 0);
  const note = ga.lead_details_note && !PLACEHOLDER.test(ga.lead_details_note) ? ga.lead_details_note : null;

  return (
    <div className="space-y-10">
      <Section
        title={total ? `${plural(total, 'tap')} on your contact buttons` : 'Leads from the website'}
        what={`Every time someone pressed the WhatsApp, phone or email button on phe.co.in, ${range || 'in the last 28 days'}.`}
        actions={<Freshness at={updatedAt} />}
      >
        <Callout tone="info" title="What counts as a lead here"
          action={<Button to="/leads" variant="secondary" size="sm" iconRight={ArrowRight}>See real enquiries on the Leads page</Button>}>
          A tap on a contact button. Not every tap becomes a message, so the real enquiries that reached you are fewer.
          They are on the Leads page.
        </Callout>

        <StatGrid cols={3} className="mt-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="tabular text-[30px] font-bold leading-none text-navy">{fmtNum(ga.leads)}</div>
            <div className="mt-2 text-[15px] font-semibold text-slate-800">Button taps</div>
            <div className="text-sm text-slate-500">{range || 'last 28 days'}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="tabular text-[30px] font-bold leading-none text-navy">{fmtNum(ga.lead_users)}</div>
            <div className="mt-2 text-[15px] font-semibold text-slate-800">Different people tapped</div>
            <div className="text-sm text-slate-500">Some people tapped more than once</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="tabular text-[30px] font-bold leading-none text-navy">
              {ga.users ? `${Math.round((Number(ga.lead_users || 0) / Number(ga.users)) * 1000) / 10}%` : <span className="text-base font-medium text-slate-500">Not available yet</span>}
            </div>
            <div className="mt-2 text-[15px] font-semibold text-slate-800">Of visitors tapped a button</div>
            <div className="text-sm text-slate-500">{fmtNum(ga.lead_users)} of {fmtNum(ga.users)} visitors</div>
          </div>
        </StatGrid>
      </Section>

      <Section
        title="Leads detail"
        what="The same taps split five ways: how they contacted you, the product, where on the page, which page, and which country."
        info={note
          ? 'Google Analytics counts each list on its own and does not join them tap by tap, so you cannot read one tap across the lists.'
          : 'Each list counts the same taps in a different way.'}
        actions={<Freshness at={updatedAt} />}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card title={<CardTitle icon={MessageCircle}>{lead(methods, total, 'How they contacted you')}</CardTitle>}
            what="Which contact button they pressed.">
            <BarList rows={methods} total={total} empty="Not available yet: this report did not split taps by button." />
          </Card>

          <Card title={<CardTitle icon={Package}>Which product they were looking at</CardTitle>}
            what={'Recorded when the tap came from a product\'s "Get a quote" pop-up. "No product named" means any other tap.'}>
            <BarList rows={products} total={total} limit={10} empty="Not available yet: this report did not split taps by product." />
          </Card>

          <Card title={<CardTitle icon={LayoutTemplate}>Where on the page they tapped</CardTitle>}
            what="The part of the page the button was in.">
            <BarList rows={sections} total={total} limit={10} empty="Not available yet: this report did not split taps by place on the page." />
          </Card>

          <Card title={<CardTitle icon={Hand}>Which page they were on</CardTitle>}
            what={`Pages where buttons were tapped (top ${fmtNum(pages.length)}, ${fmtNum(pagesTotal)} of ${fmtNum(total)} taps).`}>
            <BarList rows={pages} total={total} limit={10} empty="Not available yet: this report did not split taps by page." />
          </Card>

          <Card title={<CardTitle icon={Globe2}>{lead(countries, total, 'Which country they were in')}</CardTitle>}
            what="Country of the person who tapped." className="lg:col-span-2">
            <BarList rows={countries} total={total} limit={10} empty="Not available yet: this report did not split taps by country." />
          </Card>
        </div>
        <p className="mt-3 text-sm text-slate-500">
          From the SEO report of {fmtDate(latest.date)}. Shares are out of all {plural(total, 'tap')}.
          {' '}&quot;Not recorded&quot; means Google Analytics had no detail for those taps.
        </p>
      </Section>
    </div>
  );
}
