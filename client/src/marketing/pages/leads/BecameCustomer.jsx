// "Became a customer" (owner): when a lead places an order. Steps, inside the lead panel:
//   1. Look in Customers first (GET /api/prospects/:id/customer-match), so a known customer
//      is linked, not added twice.
//   2. Pick the customer it already is, or fill in a new one.
//   3. Check and confirm.
//   4. POST /api/prospects/:id/convert → added to (or linked with) Customers, marked Won and
//      moved to the Existing customers list. Its past messages stay in its history.
import { useId, useState } from 'react';
import { ArrowLeft, BadgeCheck, Building2, CheckCircle2, Handshake } from 'lucide-react';
import api, { errorText } from '../../api';
import { Button, Callout, Loading, cx, useToast } from '../../ui';
import { segmentName } from '../../labels';
import { TextField } from './bits';

const CODE_RE = /^[A-Z0-9][A-Z0-9-]{0,11}$/;
const SURE = ['same email', 'same phone', 'same name'];
const WHY_WORDS = {
  'same email': 'same email address',
  'same phone': 'same phone number',
  'same name': 'same company name',
  'same email domain': 'email from the same company website',
  'similar name': 'a similar company name',
};
const FIELDS = [
  ['customer_code', 'Customer code', 'e.g. BE', 'Capital letters or numbers, up to 12. Usually the initials of the name.'],
  ['name', 'Customer name', 'Company name', ''],
  ['contact_person', 'Contact person', '', ''],
  ['phone', 'Phone', '', ''],
  ['email', 'Email', '', ''],
  ['country', 'Country', '', 'Leave as India for Indian customers.'],
];

export default function BecameCustomer({ prospect: p, onDone }) {
  const toast = useToast();
  const radioName = useId();
  // step: idle | loading | choose | confirm | saving
  const [state, setState] = useState({ step: 'idle' });

  if (p.customer_id) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[15px] text-emerald-900">
        <span className="inline-flex items-center gap-2">
          <BadgeCheck size={18} aria-hidden="true" className="shrink-0 text-emerald-600" />
          <span>Customer <strong>{p.customer_code || `#${p.customer_id}`}</strong>{p.customer_name ? ` · ${p.customer_name}` : ''}</span>
        </span>
        <Button variant="secondary" size="sm" icon={Building2} href="/customers" external={false}>Customers in the factory app</Button>
      </div>
    );
  }
  if (p.segment === 'existing-customers') {
    return <p className="text-[15px] text-slate-600">Already on the Existing customers list.</p>;
  }

  const start = async () => {
    setState({ step: 'loading' });
    try {
      const { data } = await api.get(`/prospects/${p.id}/customer-match`);
      const sure = (data.matches || []).find((m) => SURE.includes(m.why));
      setState({
        step: 'choose',
        matches: data.matches || [],
        choice: sure ? String(sure.id) : 'new',
        form: {
          customer_code: data.suggested_code || '', name: p.company || '', contact_person: p.person || '',
          phone: p.phone || '', email: p.email || '', country: p.country || '',
        },
      });
    } catch (e) {
      setState({ step: 'idle', error: errorText(e) || 'Could not check Customers.' });
    }
  };

  if (state.step === 'idle') {
    return (
      <div className="space-y-3">
        <p className="text-[15px] text-slate-600">
          Use this when they place an order. It adds them to Customers (or links the customer already there), marks them Won and
          moves them to the Existing customers list, so they get reorder messages instead of this list&apos;s campaign.
        </p>
        {state.error && <Callout tone="attention" title="Could not check Customers">{state.error}</Callout>}
        <Button variant="secondary" icon={Handshake} onClick={start}>Became a customer</Button>
      </div>
    );
  }
  if (state.step === 'loading') return <Loading label="Looking for them in Customers…" />;

  const form = state.form;
  const chosen = state.matches.find((m) => String(m.id) === state.choice);
  const code = String(form.customer_code || '').trim().toUpperCase();
  const formOk = state.choice !== 'new' || (CODE_RE.test(code) && String(form.name || '').trim());
  const setField = (k, v) => setState((s) => ({ ...s, error: null, form: { ...s.form, [k]: k === 'customer_code' ? v.toUpperCase() : v } }));
  const cancel = () => setState({ step: 'idle' });

  const save = async () => {
    setState((s) => ({ ...s, step: 'saving', error: null }));
    try {
      const body = state.choice === 'new' ? { ...form, customer_code: code } : { customer_id: Number(state.choice) };
      const { data } = await api.post(`/prospects/${p.id}/convert`, body);
      const c = data.customer || {};
      toast(`${c.name || p.company} is customer ${c.customer_code || ''} now: marked Won and moved to Existing customers.`, { ms: 8000 });
      setState({ step: 'idle' });
      onDone?.();
    } catch (e) {
      setState((s) => ({ ...s, step: 'choose', error: errorText(e) || 'Could not make them a customer.' }));
    }
  };

  if (state.step === 'confirm' || state.step === 'saving') {
    return (
      <div className="space-y-4 rounded-xl border border-navy-200 bg-navy-50 p-4">
        <h4 className="text-[16px] font-semibold text-navy-900">Check, then confirm</h4>
        <ul className="space-y-2 text-[15px] text-slate-800">
          {[
            state.choice === 'new'
              ? <>Add <strong>{form.name}</strong> to Customers with code <strong>{code}</strong>.</>
              : <>Link to the customer already there: <strong>{chosen?.name}</strong> ({chosen?.customer_code}).</>,
            <>Mark this lead <strong>Won</strong>.</>,
            <>Move it from <strong>{segmentName(p.segment)}</strong> to <strong>Existing customers</strong>, so it gets reorder messages.</>,
            <>Keep everything already sent to them in the history.</>,
          ].map((line, i) => (
            <li key={i} className="flex items-start gap-2">
              <CheckCircle2 size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-navy-500" /><span>{line}</span>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button icon={Handshake} onClick={save} loading={state.step === 'saving'}>Yes, make them a customer</Button>
          <Button variant="secondary" icon={ArrowLeft} onClick={() => setState((s) => ({ ...s, step: 'choose' }))} disabled={state.step === 'saving'}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  // step: choose
  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h4 className="text-[16px] font-semibold text-slate-900">Became a customer</h4>
      {state.matches.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[15px] font-medium text-slate-700">Are they already in Customers?</legend>
          {state.matches.map((m) => (
            <Choice key={m.id} name={radioName} checked={state.choice === String(m.id)} onChange={() => setState((s) => ({ ...s, choice: String(m.id), error: null }))}>
              Yes, it is <strong>{m.name}</strong> ({m.customer_code})
              <span className="block text-sm text-slate-500">Found by {WHY_WORDS[m.why] || m.why}</span>
            </Choice>
          ))}
          <Choice name={radioName} checked={state.choice === 'new'} onChange={() => setState((s) => ({ ...s, choice: 'new', error: null }))}>
            No, add a new customer
          </Choice>
        </fieldset>
      ) : (
        <p className="text-[15px] text-slate-600">No customer with the same email, phone or name was found, so a new customer will be added.</p>
      )}

      {state.choice === 'new' && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {FIELDS.map(([k, label, ph, hint]) => (
            <TextField key={k} label={label} value={form[k] || ''} onChange={(v) => setField(k, v)} placeholder={ph}
              hint={hint || undefined} required={k === 'customer_code' || k === 'name'}
              maxLength={k === 'customer_code' ? 12 : undefined} autoCapitalize={k === 'customer_code' ? 'characters' : undefined}
              inputClassName={k === 'customer_code' && code && !CODE_RE.test(code) ? 'border-accent-300' : undefined} />
          ))}
        </div>
      )}

      {state.error && <Callout tone="attention" title="Not done yet">{state.error}</Callout>}

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setState((s) => ({ ...s, step: 'confirm' }))} disabled={!formOk}>Next: check and confirm</Button>
        <Button variant="secondary" onClick={cancel}>Cancel</Button>
      </div>
    </div>
  );
}

function Choice({ name, checked, onChange, children }) {
  return (
    <label className={cx('flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border bg-white p-3 text-[15px] text-slate-800',
      checked ? 'border-navy-400 ring-2 ring-navy-200' : 'border-slate-200 hover:border-slate-300')}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-1 h-4 w-4 shrink-0 text-navy focus:ring-navy-300" />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
