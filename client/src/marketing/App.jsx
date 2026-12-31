// PHE Marketing: the owner's marketing dashboard, at /marketing on the same server as the
// factory app. Same login and same database, so every agent keeps working.
import { Component, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import Layout from './Layout';
import LoginPage from './LoginPage';
import OwnerOnly from './OwnerOnly';
import Shell from './Shell';
import { Button, Empty, ErrorBox, Loading, Page, ToastProvider } from './ui';

// Each page loads on its own, so the first screen opens fast on a phone.
const Today = lazy(() => import('./pages/Today.jsx'));
const Leads = lazy(() => import('./pages/Leads.jsx'));
const Campaigns = lazy(() => import('./pages/Campaigns.jsx'));
const Website = lazy(() => import('./pages/Website.jsx'));
const Social = lazy(() => import('./pages/Social.jsx'));
const Tenders = lazy(() => import('./pages/Tenders.jsx'));
const Agents = lazy(() => import('./pages/Agents.jsx'));
const Help = lazy(() => import('./pages/Help.jsx'));

class AppBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('[marketing] crashed', error, info); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div role="alert" className="max-w-md rounded-2xl border border-accent-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-[24px] font-bold text-navy">Something went wrong</h1>
          <p className="mt-2 text-[15px] text-slate-600">Reloading the page usually fixes it.</p>
          <p className="mt-2 break-words text-sm text-slate-400">{String(this.state.error?.message || this.state.error)}</p>
          <button type="button" onClick={() => window.location.reload()}
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-navy px-5 font-semibold text-white">
            Reload the page
          </button>
        </div>
      </div>
    );
  }
}

function RequireOwner({ children }) {
  const { status, user, error, check } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Shell><Loading label="Opening your dashboard…" /></Shell>;
  if (status === 'error') {
    return <Shell><ErrorBox error={error} onRetry={check} title="Could not check your login" /></Shell>;
  }
  if (status === 'out' || !user) {
    const here = location.pathname + location.search;
    return <Navigate to={here && here !== '/' ? `/login?next=${encodeURIComponent(here)}` : '/login'} replace />;
  }
  if (user.role !== 'owner') return <OwnerOnly />;
  return children;
}

function NotFound() {
  return (
    <Page title="Page not found" what="This address is not part of the dashboard.">
      <Empty title="Nothing here" action={<Button to="/">Go to Today</Button>}>
        Use the menu to pick a page.
      </Empty>
    </Page>
  );
}

export default function App() {
  return (
    <AppBoundary>
      <BrowserRouter basename="/marketing">
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route element={<RequireOwner><Layout /></RequireOwner>}>
                <Route index element={<Today />} />
                <Route path="leads/*" element={<Leads />} />
                <Route path="campaigns/*" element={<Campaigns />} />
                <Route path="website/*" element={<Website />} />
                <Route path="social/*" element={<Social />} />
                <Route path="tenders/*" element={<Tenders />} />
                <Route path="agents/*" element={<Agents />} />
                <Route path="help/*" element={<Help />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </AppBoundary>
  );
}
