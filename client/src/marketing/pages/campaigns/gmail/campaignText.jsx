// The app's list-campaign texts (campaigns/listCampaigns.js), one touch at a time, READ ONLY.
// Each campaign was written per application ("what the company makes"); the general version is the
// one for "all applications". Existing customers in Saudi Arabia got an Arabic version.
import { useMemo } from 'react';
import { renderTouch } from '../../../campaigns/listCampaigns';
import { Callout } from '../../../ui';
import { Picker } from './bits';
import { MessageCard } from './text';

/** Version choices for a campaign: general first, then each application it has its own copy for. */
export function versionOptions(campaign, code) {
  const apps = Object.keys(campaign?.apps || {});
  const general = code === 'existing-customers' ? 'General version (all customers)' : 'General version (all applications)';
  return [
    { value: '', label: apps.length ? general : 'The one version' },
    ...apps.map((a) => ({ value: a, label: a })),
  ];
}

// What the versions follow: the application, except for existing customers (how often they ordered).
const VERSION_HINT = {
  'existing-customers': 'Each customer got the version for how often they have ordered.',
};

// Only the existing-customers campaign changes language by country (listCampaigns.js isArabicRegion).
const LANGUAGES = {
  'existing-customers': [
    { value: '', label: 'English' },
    { value: 'Saudi Arabia', label: 'Arabic (customers in Saudi Arabia)' },
  ],
};

/**
 * The version pickers for one campaign. value = { app, region }.
 *   <VersionPickers code="oman" campaign={c} value={v} onChange={setV} />
 */
export function VersionPickers({ code, campaign, value, onChange }) {
  const apps = versionOptions(campaign, code);
  const langs = LANGUAGES[code];
  if (apps.length < 2 && !langs) return null;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {apps.length > 1 && (
        <Picker label="Version for" value={value.app} onChange={(app) => onChange({ ...value, app })} options={apps}
          hint={VERSION_HINT[code] || 'Each company got the version for what it makes.'} />
      )}
      {langs && (
        <Picker label="Language" value={value.region} onChange={(region) => onChange({ ...value, region })} options={langs} />
      )}
    </div>
  );
}

/** One touch's email and WhatsApp in the chosen version (the company went where it says "company name"). */
export function TouchText({ campaign, index, app = '', region = '' }) {
  const r = useMemo(() => {
    try {
      return renderTouch(campaign, index, { app, region, company: null });
    } catch (e) {
      return { error: String(e?.message || e) };
    }
  }, [campaign, index, app, region]);
  if (r.error) return <Callout tone="warn" title="This text could not be shown">{r.error}</Callout>;
  return (
    <MessageCard subject={r.subject} body={r.body} whatsapp={typeof r.whatsapp === 'string' ? r.whatsapp : undefined}
      waImage={r.waImage} attach={r.attach} />
  );
}
