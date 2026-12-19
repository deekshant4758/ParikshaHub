import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  Gauge,
  LockKeyhole,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react';
import { useAuth, isStaff } from '../lib/auth';
import type { Role } from '../lib/format';
import { cn } from '../lib/format';
import { BrandMark, Button, Field, Input, Tabs } from '../components/ui';

const DEMO_ACCOUNTS: Array<{ username: string; password: string; role: Role; name: string; blurb: string }> = [
  { username: 'admin', password: 'pariksha-admin', role: 'admin', name: 'Ananya Mehta', blurb: 'Everything, including demo controls' },
  { username: 'controller', password: 'pariksha-controller', role: 'controller', name: 'Dr. Meera Iyer', blurb: 'Operations, seat allocation, payments and results' },
  { username: 'finance', password: 'pariksha-finance', role: 'finance', name: 'Rohan Kulkarni', blurb: 'Fees, payments, refunds and collection totals' },
  { username: 'examiner', password: 'pariksha-examiner', role: 'examiner', name: 'Subject Expert Panel', blurb: 'Answer keys, manual review & objections' },
];

const HIGHLIGHTS = [
  {
    icon: ShieldCheck,
    title: 'Role-based workspaces',
    body: 'Admin, controller, finance and examiner each see the tools they own.',
  },
  {
    icon: Users,
    title: 'One candidate record',
    body: 'Applications, fees, seats, admit cards and results stay linked end to end.',
  },
  {
    icon: Gauge,
    title: 'Operational visibility',
    body: 'Live counts across allocation, department updates, scoring and result releases.',
  },
];

export default function Login() {
  const { login, loginCandidate, user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as { state?: { from?: string } };
  const [tab, setTab] = useState<'staff' | 'candidate'>('staff');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [appNo, setAppNo] = useState('');
  const [dob, setDob] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitStaff(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await login(username.trim(), password);
      navigate(isStaff(u) ? (location.state?.from ?? '/app/operations') : '/portal', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitCandidate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await loginCandidate(appNo.trim(), dob);
      navigate('/portal', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  function useDemo(account: (typeof DEMO_ACCOUNTS)[number]) {
    setTab('staff');
    setUsername(account.username);
    setPassword(account.password);
    setError(null);
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="grid min-h-screen lg:grid-cols-[0.95fr_1.05fr]">
        {/* brand panel */}
        <aside className="hidden flex-col justify-between border-r border-border bg-[#f8fafc] p-10 lg:flex xl:p-14">
          <Link to="/" className="inline-flex w-fit items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900">ParikshaHub</span>
          </Link>

          <div className="max-w-md">
            <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-primary">
              <span className="size-1.5 rounded-full bg-primary" /> Saptagiri State Recruitment Board · 2026–27
            </div>
            <h1 className="mt-4 text-balance text-[34px] font-semibold leading-[1.12] tracking-[-0.035em] text-slate-900 xl:text-[40px]">
              One workspace for the full examination cycle.
            </h1>
            <p className="mt-4 text-[13px] leading-6 text-slate-600">
              Run applications, fees, seat allocation, admit cards, evaluation and results from a single operations desk — with every action on record.
            </p>
            <ul className="mt-8 overflow-hidden rounded-xl border border-border bg-white">
              {HIGHLIGHTS.map((f) => (
                <li key={f.title} className="flex items-start gap-3 border-b border-border px-4 py-3.5 last:border-b-0">
                  <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                    <f.icon className="size-3.5" />
                  </span>
                  <div>
                    <div className="text-[12.5px] font-semibold text-slate-800">{f.title}</div>
                    <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{f.body}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="text-[11px] text-muted-foreground">
            Saptagiri State Recruitment Board (fictional demonstration) · No real payments are processed.
          </div>
        </aside>

        {/* form panel */}
        <div className="flex min-h-screen flex-col">
          <div className="flex items-center justify-between p-5 sm:px-8 sm:py-6">
            <Link to="/" className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground">
              <ArrowLeft className="size-3.5" /> Back to home
            </Link>
            <Link to="/portal" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary underline-offset-4 hover:underline">
              Candidate portal <ArrowRight className="size-3.5" />
            </Link>
          </div>

          <div className="flex flex-1 items-start justify-center px-5 pb-12 pt-3 sm:items-center sm:px-8">
            <div className="w-full max-w-md animate-fade-up">
              <div className="mb-8 flex items-center gap-2.5 lg:hidden">
                <BrandMark />
                <span className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900">ParikshaHub</span>
              </div>

              <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-primary">
                <span className="size-1.5 rounded-full bg-emerald-500" /> Demo workspace
              </div>
              <h2 className="mt-2.5 text-[26px] font-semibold leading-8 tracking-[-0.03em] text-slate-900">Sign in</h2>
              <p className="mt-1 text-[13px] leading-5 text-muted-foreground">Use a staff account or open your candidate portal.</p>

              {user && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">
                    Signed in as <span className="font-medium text-slate-800">{user.name}</span>
                    <span className="text-muted-foreground"> ({isStaff(user) ? 'staff' : 'candidate'})</span>
                  </span>
                  <Button type="button" variant="outline" size="sm" onClick={logout}>
                    Sign out &amp; switch account
                  </Button>
                </div>
              )}

              <Tabs
                className="mt-5"
                value={tab}
                onChange={(v) => {
                  setTab(v as 'staff' | 'candidate');
                  setError(null);
                }}
                tabs={[
                  { value: 'staff', label: 'Staff sign in' },
                  { value: 'candidate', label: 'Candidate sign in' },
                ]}
              />

              {tab === 'staff' ? (
                <form onSubmit={submitStaff} className="mt-5 space-y-3.5">
                  <Field label="Username">
                    <div className="relative">
                      <UserRound className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        autoFocus
                        autoComplete="username"
                        className="pl-9"
                        placeholder="e.g. admin"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                      />
                    </div>
                  </Field>
                  <Field label="Password">
                    <div className="relative">
                      <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        autoComplete="current-password"
                        type={showPassword ? 'text' : 'password'}
                        className="pl-9 pr-10"
                        placeholder="Your password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground focus-ring"
                      >
                        {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </div>
                  </Field>

                  {error && (
                    <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
                      {error}
                    </div>
                  )}

                  <Button type="submit" size="lg" className="mt-1 w-full" loading={busy} disabled={!username || !password}>
                    Sign in <ArrowRight className="size-3.5" />
                  </Button>
                </form>
              ) : (
                <form onSubmit={submitCandidate} className="mt-5 space-y-3.5">
                  <Field label="Application number">
                    <Input
                      className="font-mono"
                      placeholder="AP-26-XXXXXX"
                      value={appNo}
                      onChange={(e) => setAppNo(e.target.value.toUpperCase())}
                    />
                  </Field>
                  <Field label="Date of birth">
                    <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
                  </Field>
                  {error && (
                    <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
                      {error}
                    </div>
                  )}
                  <Button type="submit" size="lg" className="mt-1 w-full" loading={busy} disabled={!appNo || !dob}>
                    Sign in to candidate portal <ArrowRight className="size-3.5" />
                  </Button>
                  <p className="text-center text-xs leading-5 text-muted-foreground">
                    You do not need to sign in to check your admit card or result —{' '}
                    <Link to="/portal" className="text-primary underline-offset-4 hover:underline">
                      use the lookup form
                    </Link>
                    .
                  </p>
                </form>
              )}

              <div className="mt-7 border-t border-border pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">Demo staff accounts</span>
                  <span className="text-[11px] text-muted-foreground">Click an account to fill the form</span>
                </div>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {DEMO_ACCOUNTS.map((a) => (
                    <button
                      key={a.username}
                      type="button"
                      onClick={() => useDemo(a)}
                      className={cn(
                        'rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-slate-300 hover:bg-[#fafbfc] focus-ring',
                        username === a.username && tab === 'staff' && 'border-primary/40 bg-accent/40 hover:border-primary/40 hover:bg-accent/40',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-slate-800">{a.name}</span>
                        <span className="shrink-0 text-[10.5px] font-medium text-muted-foreground">
                          {{ admin: 'Admin', controller: 'Controller', finance: 'Finance', examiner: 'Examiner' }[a.role as 'admin' | 'controller' | 'finance' | 'examiner'] ?? a.role}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] leading-4 text-muted-foreground">{a.blurb}</div>
                      <div className="mt-1.5 font-mono text-[10px] text-slate-500">
                        {a.username} · {a.password}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="p-5 text-center text-[11px] text-muted-foreground sm:px-8 lg:hidden">
            Saptagiri State Recruitment Board (fictional demonstration)
          </div>
        </div>
      </div>
    </div>
  );
}
