import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  Building2,
  ChevronDown,
  ChevronsUpDown,
  IdCard,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  MapPinned,
  Menu,
  MessageSquareWarning,
  ScanLine,
  Send,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { isStaff, roleLabel, useAuth } from '../lib/auth';
import { cn } from '../lib/format';
import { Avatar, BrandMark } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
}

interface NavCount {
  value: number;
  tone?: 'neutral' | 'warning' | 'danger';
  title?: string;
}

const WORKSPACE_NAV: NavItem[] = [
  { to: '/app/operations', label: 'Overview', icon: LayoutDashboard },
  { to: '/app/candidates', label: 'Candidates', icon: Users },
  { to: '/app/payments', label: 'Payments', icon: IndianRupee },
  { to: '/app/allocation', label: 'Seat allocation', icon: MapPinned },
  { to: '/app/admit-cards', label: 'Admit cards', icon: IdCard },
  { to: '/app/scoring', label: 'Scanning & scoring', icon: ScanLine },
  { to: '/app/objections', label: 'Key objections', icon: MessageSquareWarning },
  { to: '/app/results', label: 'Results', icon: Trophy },
  { to: '/app/notifications', label: 'Notifications', icon: Send },
  { to: '/app/departments', label: 'Departments', icon: Building2 },
];

const PAGE_TITLES: Record<string, string> = {
  '/app/operations': 'Operations overview',
  '/app/candidates': 'Candidates',
  '/app/payments': 'Payments',
  '/app/allocation': 'Seat allocation',
  '/app/admit-cards': 'Admit cards',
  '/app/scoring': 'Scanning & scoring',
  '/app/objections': 'Answer key objections',
  '/app/results': 'Results',
  '/app/notifications': 'Notifications',
  '/app/departments': 'Departments',
};

interface OverviewCounts {
  applications?: number;
  allocated?: number;
  unallocated?: number;
  cardsActive?: number;
  sheetsScored?: number;
  latestEntryCount?: number;
  failedNotifications?: number;
  feesConfirmed?: number;
}

function SidebarContent({
  counts,
  onNavigate,
}: {
  counts: OverviewCounts;
  onNavigate?: () => void;
}) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  const countFor: Record<string, NavCount | undefined> = {
    '/app/candidates': { value: counts.applications ?? 0, title: 'Applications' },
    '/app/payments': { value: counts.feesConfirmed ?? 0, title: 'Fees confirmed' },
    '/app/allocation':
      (counts.unallocated ?? 0) > 0
        ? { value: counts.unallocated ?? 0, tone: 'warning', title: 'Candidates unallocated' }
        : { value: counts.allocated ?? 0, title: 'Seats allocated' },
    '/app/admit-cards': { value: counts.cardsActive ?? 0, title: 'Active admit cards' },
    '/app/scoring': { value: counts.sheetsScored ?? 0, title: 'Sheets scored' },
    '/app/results': { value: counts.latestEntryCount ?? 0, title: 'Entries in published result' },
    '/app/notifications':
      (counts.failedNotifications ?? 0) > 0
        ? { value: counts.failedNotifications ?? 0, tone: 'danger', title: 'Failed notifications' }
        : undefined,
  };

  return (
    <div className="flex h-full flex-col px-3 py-4">
      <Link to="/app/operations" className="group flex items-center gap-2.5 px-1.5">
        <BrandMark />
        <span className="leading-tight">
          <span className="block text-[15px] font-semibold tracking-[-0.02em] text-slate-900">ParikshaHub</span>
          <span className="block text-[10.5px] text-muted-foreground">Examination operations</span>
        </span>
      </Link>

      <div className="mt-5 rounded-lg border border-border bg-[#fafbfc] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.11em] text-muted-foreground">Active cycle</span>
          <ChevronsUpDown className="size-3.5 text-slate-400" />
        </div>
        <div className="mt-0.5 text-[12.5px] font-semibold tracking-[-0.01em] text-slate-800">Recruitment 2026–27</div>
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Application review
        </div>
      </div>

      <nav className="scrollbar-thin -mr-1 mt-5 flex-1 overflow-y-auto pr-1">
        <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.11em] text-muted-foreground/80">Workspace</div>
        <div className="flex flex-col gap-0.5">
          {WORKSPACE_NAV.map((item) => {
            const count = countFor[item.to];
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                title={count?.title}
                className={({ isActive }) =>
                  cn(
                    'group flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] transition-colors',
                    isActive
                      ? 'bg-accent font-medium text-primary'
                      : 'font-normal text-slate-600 hover:bg-muted/70 hover:text-slate-900',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <item.icon className={cn('size-[15px] shrink-0', isActive ? 'text-primary' : 'text-slate-400 group-hover:text-slate-600')} strokeWidth={1.9} />
                    <span className="truncate">{item.label}</span>
                    {count && count.value > 0 && (
                      <span
                        className={cn(
                          'ml-auto rounded px-1.5 py-px text-[10.5px] font-medium leading-4 tabular',
                          count.tone === 'warning' && 'bg-amber-50 text-amber-800',
                          count.tone === 'danger' && 'bg-red-50 text-red-700',
                          (!count.tone || count.tone === 'neutral') &&
                            (isActive ? 'bg-primary/10 text-primary' : 'text-slate-400'),
                        )}
                      >
                        {count.value}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </div>
      </nav>

      <div className="relative mt-3 flex items-center gap-2 border-t border-border px-1 pt-3">
        <Avatar name={user?.name ?? 'Guest'} className="size-7 text-[10px]" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12px] font-medium leading-4 text-slate-800">{user?.name ?? 'Guest'}</div>
          <div className="truncate text-[10.5px] leading-4 text-muted-foreground">{roleLabel(user?.role)}</div>
        </div>
        <button
          type="button"
          aria-label="Account menu"
          onClick={() => setMenuOpen((v) => !v)}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
        >
          <ChevronDown className="size-3.5" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div className="absolute bottom-full left-0 right-0 z-40 mb-1.5 animate-fade-up rounded-lg border border-border bg-card p-1 shadow-popover">
              <Link
                to="/portal"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs text-slate-600 hover:bg-muted hover:text-foreground"
              >
                <ShieldCheck className="size-3.5" /> Candidate portal
              </Link>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  logout();
                  navigate('/login', { replace: true });
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs text-destructive hover:bg-destructive/5"
              >
                <LogOut className="size-3.5" /> Sign out
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function StaffLayout() {
  const { user, ready } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [counts, setCounts] = useState<OverviewCounts>({});

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (ready && (!user || !isStaff(user))) {
      navigate('/login', { replace: true, state: { from: location.pathname } });
    }
  }, [ready, user, navigate, location.pathname]);

  useEffect(() => {
    if (!ready || !user || !isStaff(user)) return;
    let alive = true;
    api
      .get<{
        stats: { applications: number; allocated: number; cardsActive: number; feesConfirmed: number };
        allocation: { unallocated: number };
        scoring: { sheets: { scored: number; total: number } };
        results: { latestEntryCount: number };
        notifications: { failed: number };
      }>('/api/overview')
      .then((ov) => {
        if (!alive) return;
        setCounts({
          applications: ov.stats.applications,
          allocated: ov.stats.allocated,
          unallocated: ov.allocation.unallocated,
          cardsActive: ov.stats.cardsActive,
          feesConfirmed: ov.stats.feesConfirmed,
          sheetsScored: ov.scoring.sheets.scored,
          latestEntryCount: ov.results.latestEntryCount,
          failedNotifications: ov.notifications.failed,
        });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [ready, user, location.pathname]);

  const title = useMemo(() => PAGE_TITLES[location.pathname] ?? 'Workspace', [location.pathname]);

  if (!ready || !user || !isStaff(user)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-[13px] text-muted-foreground">
        {ready ? 'Redirecting to sign in…' : 'Restoring your workspace…'}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-[232px] shrink-0 flex-col border-r border-border bg-card lg:flex">
          <SidebarContent counts={counts} />
        </aside>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div className="absolute inset-0 bg-slate-900/30" onClick={() => setMobileOpen(false)} />
            <aside className="relative z-10 h-full w-[264px] max-w-[85vw] animate-slide-in border-r border-border bg-card">
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setMobileOpen(false)}
                className="absolute right-2.5 top-4 z-10 rounded-md p-1.5 text-muted-foreground hover:bg-muted"
              >
                <X className="size-4" />
              </button>
              <SidebarContent counts={counts} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-border bg-card/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-card text-slate-600 lg:hidden"
                aria-label="Open navigation"
                onClick={() => setMobileOpen(true)}
              >
                <Menu className="size-4" />
              </button>
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="hidden text-muted-foreground sm:inline">Workspace</span>
                <span className="hidden text-slate-300 sm:inline">/</span>
                <span className="truncate font-medium text-slate-700">{title}</span>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="hidden text-right leading-tight md:block">
                <div className="text-[11.5px] font-medium text-slate-700">Saptagiri State Recruitment Board</div>
                <div className="text-[10.5px] text-muted-foreground">Demo environment · simulated vendors</div>
              </div>
              <span className="hidden h-6 w-px bg-border md:block" />
              <Link
                to="/app/notifications"
                aria-label="Notifications"
                className="relative inline-flex size-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-muted hover:text-slate-800"
              >
                <Bell className="size-[16px]" />
                {(counts.failedNotifications ?? 0) > 0 && (
                  <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-destructive ring-2 ring-card" />
                )}
              </Link>
            </div>
          </header>

          <div className="flex-1">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

export function AppPage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto w-full max-w-[1320px] px-4 py-6 sm:px-6 lg:px-8 lg:py-7', className)}>{children}</div>;
}
