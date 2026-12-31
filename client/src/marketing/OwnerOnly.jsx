// Shown to anyone signed in who is not the owner.
import { Lock } from 'lucide-react';
import { useAuth } from './auth';
import { Button } from './ui';
import Shell from './Shell';

export default function OwnerOnly() {
  const { user, logout } = useAuth();
  return (
    <Shell>
      <div className="flex items-start gap-3">
        <Lock size={24} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
        <div>
          <h1 className="text-[22px] font-bold leading-tight text-navy">This dashboard is only for the owner.</h1>
          {user && <p className="mt-2 text-[15px] text-slate-600">You are signed in as {user.name || user.username}.</p>}
          <p className="mt-1 text-[15px] text-slate-600">Everything else is in the factory app.</p>
        </div>
      </div>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row">
        <Button href="/" external={false} className="flex-1">Open the factory app</Button>
        <Button variant="secondary" onClick={logout} className="flex-1">Sign out</Button>
      </div>
    </Shell>
  );
}
