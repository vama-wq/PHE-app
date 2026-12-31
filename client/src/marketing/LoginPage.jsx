// Sign-in for the marketing dashboard. Same accounts and same new-device approval as the
// factory app (POST /api/auth/login → { user } or { pending, request }), but only the
// owner gets in.
import { useEffect, useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Hourglass, Lock, LogIn } from 'lucide-react';
import api, { errorText } from './api';
import { useAuth } from './auth';
import { Button, Callout, Loading } from './ui';
import OwnerOnly from './OwnerOnly';
import Shell from './Shell';

const safeNext = (v) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? v : '/');

export default function LoginPage() {
  const { status, user, signedIn } = useAuth();
  const [params] = useSearchParams();
  const location = useLocation();
  const next = safeNext(params.get('next') || location.state?.from);

  const [form, setForm] = useState({ username: '', password: '' });
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mustChange, setMustChange] = useState(false);
  // A new device waits for the owner's Allow: { request, device, message, minutes }
  const [waiting, setWaiting] = useState(null);

  // Ask every few seconds until the device is allowed, refused or the request runs out.
  // (The pass is handed over by /auth/login/wait once allowed, so that is what we ask.)
  useEffect(() => {
    if (!waiting) return undefined;
    let stopped = false;
    let timer = null;
    const giveUpAt = Date.now() + ((waiting.minutes || 30) + 1) * 60000;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() > giveUpAt) {
        setWaiting(null);
        setError('Nobody allowed this device in time. Please sign in again.');
        return;
      }
      try {
        const res = await api.post('/auth/login/wait', { request: waiting.request }, { noAuthRedirect: true });
        if (stopped) return;
        if (res.status === 200 && res.data?.user) {
          setWaiting(null);
          if (res.data.forcePasswordChange) setMustChange(true);
          else signedIn(res.data.user);
          return;
        }
      } catch (err) {
        if (stopped) return;
        const code = err.response?.data?.code;
        if (['DEVICE_REFUSED', 'REQUEST_GONE', 'REQUEST_EXPIRED'].includes(code)) {
          setWaiting(null);
          setError(err.response.data.error);
          return;
        }
      }
      timer = setTimeout(tick, 4000);
    };
    timer = setTimeout(tick, 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [waiting, signedIn]);

  if (status === 'loading' && !busy && !waiting) return <Shell><Loading label="Checking your login…" /></Shell>;
  if (status === 'in' && user) {
    if (user.role !== 'owner') return <OwnerOnly />;
    return <Navigate to={next} replace />;
  }

  const submit = async (e) => {
    e.preventDefault();
    if (!form.username.trim() || !form.password) { setError('Enter your username and password.'); return; }
    setError(''); setBusy(true);
    try {
      const res = await api.post('/auth/login', { username: form.username.trim(), password: form.password }, { noAuthRedirect: true });
      const data = res.data || {};
      if (data.pending) {
        setWaiting({ request: data.request, device: data.device, message: data.message, minutes: data.wait_minutes });
      } else if (data.user) {
        if (data.forcePasswordChange) setMustChange(true);
        else signedIn(data.user);
      } else {
        setError('Could not sign in just now. Please try again.');
      }
    } catch (err) {
      setError(err.response?.status === 401 ? 'That username and password do not match.' : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (mustChange) {
    return (
      <Shell>
        <Callout tone="warn" title="Please change your password first">
          Your password has to be changed before you can use the dashboard. Open the factory app, sign in there and
          choose a new password, then come back here.
        </Callout>
        <Button href="/" external={false} className="mt-4 w-full">Open the factory app</Button>
      </Shell>
    );
  }

  if (waiting) {
    return (
      <Shell>
        <div className="flex items-start gap-3">
          <Hourglass size={24} className="mt-0.5 shrink-0 text-navy" aria-hidden="true" />
          <div>
            <h1 className="text-[22px] font-bold leading-tight text-navy">Waiting for approval on the owner's device</h1>
            <p className="mt-2 text-[15px] text-slate-600">
              {waiting.message || 'This is a new device. Allow it from the factory app on a device you already use.'}
            </p>
            {waiting.device && <p className="mt-2 text-sm text-slate-500">This device: {waiting.device}</p>}
            <p className="mt-3 text-sm text-slate-500" aria-live="polite">Keep this page open. It opens by itself once the device is allowed.</p>
          </div>
        </div>
        <Loading label="Waiting…" className="py-4" />
        <Button variant="secondary" className="w-full" onClick={() => setWaiting(null)}>Cancel</Button>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 className="flex items-center gap-2 text-[24px] font-bold text-navy">
        <Lock size={22} aria-hidden="true" /> Sign in
      </h1>
      <p className="mt-1 text-[15px] text-slate-600">Use your factory app login. This dashboard is for the owner only.</p>
      <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
        <div>
          <label htmlFor="mkt-user" className="mb-1.5 block text-[15px] font-medium text-slate-700">Username</label>
          <input id="mkt-user" autoComplete="username" autoCapitalize="none" spellCheck={false} value={form.username}
            onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
            className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-base focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
        </div>
        <div>
          <label htmlFor="mkt-pass" className="mb-1.5 block text-[15px] font-medium text-slate-700">Password</label>
          <div className="relative">
            <input id="mkt-pass" type={showPw ? 'text' : 'password'} autoComplete="current-password" value={form.password}
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
              className="h-12 w-full rounded-xl border border-slate-300 pl-3.5 pr-12 text-base focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200" />
            <button type="button" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}
              className="absolute right-0.5 top-0.5 inline-flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:text-slate-800">
              {showPw ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
            </button>
          </div>
        </div>
        {error && <p role="alert" className="rounded-xl bg-accent-50 px-3.5 py-2.5 text-[15px] text-accent-800">{error}</p>}
        <Button type="submit" loading={busy} icon={LogIn} className="w-full">Sign in</Button>
      </form>
    </Shell>
  );
}
