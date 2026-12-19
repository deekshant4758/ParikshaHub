import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  Building2,
  ChevronsUpDown,
  GitBranch,
  IdCard,
  IndianRupee,
  Layers,
  LayoutDashboard,
  LogOut,
  MapPinned,
  Menu,
  MessageSquareWarning,
  ScanLine,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { isStaff, roleLabel, useAuth } from '../lib/auth';
import { cn } from '../lib/format';
import { Avatar } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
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

const ENGINEERING_NAV: NavItem[] = [
  { to: '/app/event-log', label: 'Event log', icon: GitBranch },
  { to: '/app/engineering', label: 'Scenarios & tests', icon: Activity },
];

const PAGE_TITLES: Record<string, string> = {
  '/app/operations': 'Overview',
  '/app/candidates': 'Candidates',
  '/app/payments': 'Payments',
  '/app/allocation': 'Seat allocation',
  '/app/admit-cards': 'Admit cards',
  '/app/scoring': 'Scanning & scoring',
  '/app/objections': 'Answer key objections',
  '/app/results': 'Results',
  '/app/notifications': 'Notifications',
  '/app/departments': 'Departments',
  '/app/event-log': 'Event log',
  '/app/engineering': 'Scenarios & tests',
};

function Brand() {
  return (
    <Link to="/app/operations" className="flex px-2 items-center gap-3 group">
      <div className="rounded-xl bg-primary text-primary-foreground flex justify-center items-center size-10 shadow-sm group-hover:shadow-soft transition-shadow">
        <Layers className="size-5" />
      </div>
      <div>
        <div className="font-semibold text-base tracking-tight">ParikshaHub</div>
        <div className="text-muted-foreground text-xs">Board operations</div>
      </div>
    </Link>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [health, setHealth] = useState<{ ok: boolean; checks?: Record<string, boolean> } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<{ ok: boolean; checks: Record<string, boolean> }>('/api/health', { token: null })
        .then((h) => alive && setHealth(h))
        .catch(() => alive && setHealth({ ok: false }));
    load();
    const t = window.setInterval(load, 20000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  const checks = health?.checks ?? {};
  const online = Object.values(checks).filter(Boolean).length;
  const total = Object.keys(checks).length || 4;

  const renderItems = (items: NavItem[]) =>
    items.map((item) => (
      <NavLink
        key={item.to}
        to={item.to}
        onClick={onNavigate}
        className={({ isActive }) =>
          cn(
            'rounded-xl text-sm flex px-3 py-2.5 items-center gap-3 transition-colors',
            isActive
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/70 font-normal',
          )
        }
      >
        <item.icon className="size-4 shrink-0" />
        <span className="truncate">{item.label}</span>
      </NavLink>
    ));

  return (
    <div className="flex h-full flex-col px-4 py-5">
      <Brand />

      <div className="rounded-xl bg-background border border-border mt-7 p-3">
        <div className="flex justify-between items-center gap-3">
          <div>
            <div className="font-medium uppercase text-muted-foreground text-[11px] tracking-wider">Active cycle</div>
            <div className="font-semibold text-sm mt-1">Recruitment 2026–27</div>
          </div>
          <ChevronsUpDown className="text-muted-foreground size-4" />
        </div>
        <div className="flex mt-3 items-center gap-2">
          <span className="rounded-full bg-primary size-2" />
          <span className="text-muted-foreground text-xs">Live operations</span>
        </div>
      </div>

      <nav className="mt-6 flex-1 overflow-y-auto scrollbar-thin pr-0.5 -mr-1">
        <div className="font-semibold uppercase text-muted-foreground text-[11px] tracking-wider px-3 pb-2">Workspace</div>
        <div className="flex flex-col gap-0.5">{renderItems(WORKSPACE_NAV)}</div>
        <div className="font-semibold uppercase text-muted-foreground text-[11px] tracking-wider mt-6 px-3 pb-2">Engineering</div>
        <div className="flex flex-col gap-0.5">{renderItems(ENGINEERING_NAV)}</div>
      </nav>

      <div className="rounded-xl bg-muted/60 mt-4 p-3">
        <div className="font-medium text-xs flex items-center gap-2">
          <span className="flex relative size-2">
            {health?.ok && <span className="animate-ping rounded-full bg-primary/50 inline-flex absolute size-full" />}
            <span className={cn('rounded-full inline-flex relative size-2', health?.ok ? 'bg-primary' : health === null ? 'bg-muted-foreground/50' : 'bg-destructive')} />
          </span>
          {health?.ok ? 'All core services healthy' : health === null ? 'Checking services…' : 'A core service is degraded'}
        </div>
        <div className="text-muted-foreground text-[11px] flex mt-2 justify-between items-center">
          <span>
            {online} / {total} online
          </span>
          <button
            type="button"
            className="hover:text-foreground transition-colors"
            onClick={() => navigate('/app/engineering')}
          >
            View status
          </button>
        </div>
      </div>

      <div className="relative border-t border-border mt-4 pt-4 flex px-1 items-center gap-3">
        <Avatar name={user?.name ?? 'Guest'} />
        <div className="flex-1 min-w-0">
          <div className="font-medium text-ellipsis whitespace-nowrap text-sm overflow-hidden">{user?.name ?? 'Guest'}</div>
          <div className="text-muted-foreground text-xs truncate">{roleLabel(user?.role)}</div>
        </div>
        <button
          type="button"
          aria-label="Account menu"
          onClick={() => setMenuOpen((v) => !v)}
          className="text-muted-foreground hover:text-foreground rounded-lg p-1.5 hover:bg-muted transition-colors focus-ring"
        >
          <Settings2 className="size-4" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div className="absolute z-40 bottom-full left-0 right-0 mb-2 rounded-xl border border-border bg-card shadow-lift p-1.5 animate-fade-up">
              <Link
                to="/portal"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ShieldCheck className="size-3.5" /> Candidate portal
              </Link>
              <Link
                to="/app/event-log"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <GitBranch className="size-3.5" /> Audit trail
              </Link>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  logout();
                  navigate('/login', { replace: true });
                }}
                className="w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-destructive hover:bg-destructive/5"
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
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (ready && (!user || !isStaff(user))) {
      navigate('/login', { replace: true, state: { from: location.pathname } });
    }
  }, [ready, user, navigate, location.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const title = useMemo(() => {
    return PAGE_TITLES[location.pathname] ?? 'Workspace';
  }, [location.pathname]);

  if (!ready || !user || !isStaff(user)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-sm text-muted-foreground">
        {ready ? 'Redirecting to sign in…' : 'Restoring your workspace…'}
      </div>
    );
  }

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    navigate(`/app/candidates?search=${encodeURIComponent(q)}`);
  }

  return (
    <div className="bg-background text-foreground min-h-screen">
      <div className="flex min-h-screen">
        {/* desktop sidebar */}
        <aside className="hidden lg:flex bg-card border-r border-border flex-col shrink-0 w-64 sticky top-0 h-screen">
          <SidebarContent />
        </aside>

        {/* mobile sidebar */}
        {mobileOpen && (
          <div className="lg:hidden fixed inset-0 z-50 flex">
            <div className="absolute inset-0 bg-foreground/35 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
            <aside className="relative z-10 w-72 max-w-[85vw] bg-card border-r border-border h-full animate-slide-in">
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setMobileOpen(false)}
                className="absolute top-4 right-3 rounded-lg p-1.5 text-muted-foreground hover:bg-muted z-10"
              >
                <X className="size-4" />
              </button>
              <SidebarContent onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <main className="flex-1 min-w-0 flex flex-col">
          <header className="sticky top-0 z-30 glass border-b border-border flex px-5 lg:px-8 justify-between items-center h-16 gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                className="lg:hidden inline-flex size-9 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground"
                aria-label="Open navigation"
                onClick={() => setMobileOpen(true)}
              >
                <Menu className="size-4" />
              </button>
              <div className="text-muted-foreground text-sm flex items-center gap-2 min-w-0">
                <span className="hidden sm:inline">Workspace</span>
                <span className="hidden sm:inline text-border">/</span>
                <span className="font-medium text-foreground truncate">{title}</span>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:gap-4">
              <form onSubmit={submitSearch} className="hidden xl:flex items-center">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search candidates by name, number, mobile…"
                    className="h-9 w-80 rounded-xl border border-border bg-card/70 pl-9 pr-14 text-xs outline-none placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background"
                  />
                  <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono rounded-md bg-muted text-[10px] text-muted-foreground border border-border px-1.5 py-0.5">
                    ⌘K
                  </kbd>
                </div>
              </form>
              <Link
                to="/app/notifications"
                aria-label="Notifications"
                className="relative inline-flex size-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <Bell className="size-4" />
                <span className="absolute top-2 right-2.5 size-1.5 rounded-full bg-destructive" />
              </Link>
              <div className="text-right hidden sm:block">
                <div className="font-medium text-xs">Saptagiri State Recruitment Board</div>
                <div className="text-muted-foreground text-[11px]">Demo environment</div>
              </div>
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
  return <div className={cn('mx-auto p-5 sm:p-8 max-w-[1440px]', className)}>{children}</div>;
}
