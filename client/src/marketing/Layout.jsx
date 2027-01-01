// The frame around every page.
// ≥1024px: a left sidebar (logo, the 8 pages with a one-line subtitle each, factory app link).
// Phones: a top bar with the logo, the page title, a search button and a menu button that
// opens the same list as a drawer. The lead search sits at the top of every page.
import { Component, Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Factory, LogOut, Menu, Search, X } from 'lucide-react';
import { NAV, navFor } from './nav';
import { useAuth } from './auth';
import GlobalSearch from './GlobalSearch';
import { AskClaudeProvider } from './requests/AskClaude';
import { Button, Drawer, Loading, cx, fmtDate } from './ui';

function Brand({ compact = false }) {
  return (
    <Link to="/" className="flex min-h-[44px] items-center gap-3 rounded-xl" aria-label="PHE Marketing, Today">
      <img src="/logo.png" alt="" className={compact ? 'h-9 w-9' : 'h-11 w-11'} />
      <span className="leading-tight">
        <span className={cx('block font-bold text-navy', compact ? 'text-[17px]' : 'text-[19px]')}>PHE Marketing</span>
        {!compact && <span className="block text-sm text-slate-500">Peena Heat Elements</span>}
      </span>
    </Link>
  );
}

function NavList({ onPick }) {
  return (
    <ul className="space-y-1">
      {NAV.map((n) => {
        const Icon = n.icon;
        return (
          <li key={n.to}>
            <NavLink to={n.to} end={n.end} onClick={onPick}
              className={({ isActive }) => cx('flex min-h-[44px] items-start gap-3 rounded-xl px-3 py-2.5 transition',
                isActive ? 'bg-navy text-white shadow-sm' : 'text-slate-700 hover:bg-slate-100')}>
              {({ isActive }) => (
                <>
                  <Icon size={20} aria-hidden="true" className={cx('mt-0.5 shrink-0', isActive ? 'text-white' : 'text-navy-500')} />
                  <span className="min-w-0">
                    <span className="block text-[15px] font-semibold leading-snug">{n.label}</span>
                    <span className={cx('block text-[13px] leading-snug', isActive ? 'text-navy-100' : 'text-slate-500')}>{n.sub}</span>
                  </span>
                </>
              )}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

function SideFooter() {
  const { user, logout } = useAuth();
  return (
    <div className="space-y-1 border-t border-slate-200 px-3 py-3">
      <a href="/" className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 text-[15px] font-medium text-slate-700 hover:bg-slate-100">
        <Factory size={20} aria-hidden="true" className="text-navy-500" /> Open factory app
      </a>
      <button type="button" onClick={logout}
        className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium text-slate-700 hover:bg-slate-100">
        <LogOut size={20} aria-hidden="true" className="text-navy-500" /> Sign out
      </button>
      {user && <p className="px-3 pt-1 text-[13px] text-slate-500">Signed in as {user.name || user.username}</p>}
    </div>
  );
}

// One page failing must not take the frame down; moving to another page clears it.
class PageBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('[marketing] page crashed', error, info); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto max-w-page px-4 py-10 sm:px-6 lg:px-8">
        <div role="alert" className="rounded-2xl border border-accent-200 bg-white p-6 shadow-sm">
          <h1 className="text-[24px] font-bold text-navy">This page had a problem</h1>
          <p className="mt-2 text-[15px] text-slate-600">The other pages still work. Reloading usually fixes it.</p>
          <p className="mt-2 break-words text-sm text-slate-400">{String(this.state.error?.message || this.state.error)}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => window.location.reload()}>Reload the page</Button>
            <Button variant="secondary" href="/marketing" external={false}>Go to Today</Button>
          </div>
        </div>
      </div>
    );
  }
}

export default function Layout() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const current = navFor(location.pathname);

  useEffect(() => {
    setMenuOpen(false);
    setSearchOpen(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="min-h-screen bg-slate-50">
      <a href="#main"
        className="sr-only z-[80] rounded-xl bg-navy px-4 py-3 font-semibold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to the page
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-72 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="px-5 pb-3 pt-5"><Brand /></div>
        <nav aria-label="Dashboard pages" className="flex-1 overflow-y-auto px-3 py-2 scrollbar-thin"><NavList /></nav>
        <SideFooter />
      </aside>

      <div className="flex min-h-screen flex-col lg:pl-72">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}>
          {/* Phone top bar */}
          <div className="flex h-14 items-center gap-2 px-2 lg:hidden">
            <Link to="/" aria-label="PHE Marketing, Today" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
              <img src="/logo.png" alt="" className="h-8 w-8" />
            </Link>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[17px] font-semibold leading-tight text-navy">{current?.label || 'PHE Marketing'}</div>
            </div>
            <button type="button" onClick={() => setSearchOpen((v) => !v)} aria-expanded={searchOpen}
              aria-label={searchOpen ? 'Close lead search' : 'Find a lead'}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100">
              {searchOpen ? <X size={22} aria-hidden="true" /> : <Search size={22} aria-hidden="true" />}
            </button>
            <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open the menu" aria-expanded={menuOpen}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100">
              <Menu size={24} aria-hidden="true" />
            </button>
          </div>
          {searchOpen && (
            <div className="border-t border-slate-100 px-3 pb-3 pt-2 lg:hidden">
              <GlobalSearch autoFocus onDone={() => setSearchOpen(false)} />
            </div>
          )}

          {/* Desktop top bar */}
          <div className="hidden h-16 items-center gap-6 px-8 lg:flex">
            <GlobalSearch className="w-full max-w-xl" />
            <div className="ml-auto whitespace-nowrap text-[15px] text-slate-500">{fmtDate(new Date(), { weekday: true })}</div>
          </div>
        </header>

        <main id="main" tabIndex={-1} className="flex-1 outline-none">
          <PageBoundary key={location.pathname}>
            <Suspense fallback={<div className="mx-auto max-w-page px-4 py-8 sm:px-6 lg:px-8"><Loading label="Opening the page…" rows={4} /></div>}>
              {/* The "Ask Claude to do this" dialog, for any page's action buttons. */}
              <AskClaudeProvider>
                <Outlet />
              </AskClaudeProvider>
            </Suspense>
          </PageBoundary>
        </main>

        <footer className="border-t border-slate-200 bg-white px-4 py-4 text-sm text-slate-500 sm:px-6 lg:px-8"
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
          <div className="mx-auto flex max-w-page flex-wrap items-center justify-between gap-2">
            <span>PHE Marketing · only you can see this dashboard</span>
            <a href="/" className="inline-flex min-h-[44px] items-center gap-2 font-medium text-navy-600 hover:underline">
              <Factory size={16} aria-hidden="true" /> Open factory app
            </a>
          </div>
        </footer>
      </div>

      {/* Phone menu */}
      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} side="left" width="max-w-[20rem]" title="PHE Marketing" subtitle="Pages">
        <nav aria-label="Dashboard pages" className="-mx-2"><NavList onPick={() => setMenuOpen(false)} /></nav>
        <div className="-mx-5 mt-4"><SideFooter /></div>
      </Drawer>
    </div>
  );
}
