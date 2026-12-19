import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  IdCard,
  KeyRound,
  Layers,
  LockKeyhole,
  ShieldCheck,
  ShieldEllipsis,
  UserRound,
} from 'lucide-react';
import { useAuth, isStaff, roleLabel } from '../lib/auth';
import type { Role } from '../lib/format';
import { cn } from '../lib/format';
import { Badge, Button, Card, Field, Input, Tabs } from '../components/ui';

const DEMO_ACCOUNTS: Array<{ username: string; password: string; role: Role; name: string; blurb: string }> = [
  { username: 'admin', password: 'pariksha-admin', role: 'admin', name: 'Ananya Mehta', blurb: 'Full workspace, simulator & clock controls' },
  { username: 'controller', password: 'pariksha-controller', role: 'controller', name: 'Dr. Meera Iyer', blurb: 'Operations, allocation, payments & results' },
  { username: 'finance', password: 'pariksha-finance', role: 'finance', name: 'Rohan Kulkarni', blurb: 'Fees, checkouts, refunds and payment stats' },
  { username: 'examiner', password: 'pariksha-examiner', role: 'examiner', name: 'Subject Expert Panel', blurb: 'Answer keys, manual review & objections' },
];

export default function Login() {
  const { login, loginCandidate, user } = useAuth();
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

  useEffect(() => {
    if (!user) return;
    if (isStaff(user)) navigate(location.state?.from ?? '/app/operations', { replace: true });
    else if (user.role === 'candidate') navigate('/portal', { replace: true });
  }, [user, navigate, location.state]);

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
    <div className="min-h-screen grid lg:grid-cols-[1.05fr_.95fr] bg-background">
      {/* left panel */}
      <div className="relative hidden lg:flex flex-col justify-between overflow-hidden bg-[#0d1926] text-white p-10 xl:p-14">
        <div className="absolute inset-0 ledger-grid opacity-[0.07]" />
        <div className="absolute -left-24 top-1/3 size-[28rem] rounded-full bg-primary/40 blur-3xl" />
        <div className="absolute right-0 bottom-0 size-80 rounded-full bg-sky-400/10 blur-3xl" />

        <div className="relative">
          <Link to="/" className="inline-flex items-center gap-3">
            <div className="size-10 rounded-xl bg-white text-[#0d1926] flex items-center justify-center">
              <Layers className="size-5" />
            </div>
            <div>
              <div className="font-semibold tracking-tight">ParikshaHub</div>
              <div className="text-[11px] text-slate-400">Examination operations</div>
            </div>
          </Link>
        </div>

        <div className="relative max-w-lg">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] text-sky-200">
            <ShieldCheck className="size-3.5" /> Recruitment 2026–27 workspace
          </div>
          <h1 className="font-semibold text-4xl xl:text-5xl leading-[1.08] tracking-tight mt-6 text-balance">
            Every handoff, in one calm place.
          </h1>
          <p className="text-slate-300 text-sm sm:text-base leading-relaxed mt-5 max-w-md">
            Sign in to run allocation, watch admit cards generate, resolve objections and publish results — with an
            audit trail behind every click.
          </p>
          <div className="grid grid-cols-2 gap-3 mt-9">
            {[
              { icon: ShieldEllipsis, title: 'Role-aware access', body: 'Admin, controller, finance and examiner each see the tools they own.' },
              { icon: LockKeyhole, title: 'Traceable actions', body: 'Every operation gets a trace id across audit logs and domain events.' },
              { icon: IdCard, title: 'Candidate-safe', body: 'Candidates sign in with application number and date of birth only.' },
              { icon: KeyRound, title: 'Demo credentials', body: 'Use a one-click demo account on the right to explore each role.' },
            ].map((f) => (
              <div key={f.title} className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
                <f.icon className="size-4 text-sky-300" />
                <div className="font-medium text-sm mt-3">{f.title}</div>
                <div className="text-xs text-slate-400 leading-relaxed mt-1">{f.body}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="relative text-[11px] text-slate-500">
          Saptagiri State Recruitment Board (fictional demonstration) · No real payments are processed.
        </div>
      </div>

      {/* right panel */}
      <div className="flex flex-col min-h-screen">
        <div className="p-5 sm:p-8 flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="size-4" /> Back to home
          </Link>
          <Link to="/portal" className="text-sm font-medium text-primary hover:underline underline-offset-4 inline-flex items-center gap-1.5">
            Candidate lookup <ArrowRight className="size-3.5" />
          </Link>
        </div>

        <div className="flex-1 flex items-center justify-center px-5 sm:px-8 pb-10">
          <div className="w-full max-w-md animate-fade-up">
            <div className="lg:hidden flex items-center gap-3 mb-8">
              <div className="size-10 rounded-xl bg-primary text-primary-foreground flex items-center justify-center">
                <Layers className="size-5" />
              </div>
              <div>
                <div className="font-semibold tracking-tight">ParikshaHub</div>
                <div className="text-[11px] text-muted-foreground">Examination operations</div>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-full border border-border/70 bg-card px-3 py-1.5 text-[11px] text-muted-foreground w-fit">
              <span className="size-1.5 rounded-full bg-emerald-500" /> Demo environment
            </div>
            <h2 className="font-semibold text-3xl tracking-tight mt-4">Welcome back</h2>
            <p className="text-sm text-muted-foreground mt-1.5">Sign in to the operations workspace or your candidate portal.</p>

            <Tabs
              className="mt-6"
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
              <form onSubmit={submitStaff} className="mt-6 space-y-4">
                <Field label="Username">
                  <div className="relative">
                    <UserRound className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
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
                    <LockKeyhole className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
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
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground rounded-md"
                    >
                      {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </Field>

                {error && (
                  <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
                    {error}
                  </div>
                )}

                <Button type="submit" size="lg" className="w-full rounded-xl mt-1" loading={busy} disabled={!username || !password}>
                  Sign in to workspace <ArrowRight className="size-4" />
                </Button>
              </form>
            ) : (
              <form onSubmit={submitCandidate} className="mt-6 space-y-4">
                <Field label="Application number">
                  <Input
                    className="font-mono"
                    placeholder="AP-26-XXXXXX"
                    value={appNo}
                    onChange={(e) => setAppNo(e.target.value.toUpperCase())}
                  />
                </Field>
                <Field label="Date of birth" hint="As entered on your application">
                  <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
                </Field>
                {error && (
                  <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
                    {error}
                  </div>
                )}
                <Button type="submit" size="lg" className="w-full rounded-xl mt-1" loading={busy} disabled={!appNo || !dob}>
                  Sign in to candidate portal <ArrowRight className="size-4" />
                </Button>
                <p className="text-xs text-muted-foreground text-center">
                  You do not need to sign in to check your admit card or result —{' '}
                  <Link to="/portal" className="text-primary hover:underline underline-offset-4">
                    use the lookup form
                  </Link>
                  .
                </p>
              </form>
            )}

            <div className="mt-8">
              <div className="flex items-center gap-3">
                <div className="h-px flex-1 bg-border/70" />
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">One-click demo accounts</span>
                <div className="h-px flex-1 bg-border/70" />
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5 mt-4">
                {DEMO_ACCOUNTS.map((a) => (
                  <button
                    key={a.username}
                    type="button"
                    onClick={() => useDemo(a)}
                    className={cn(
                      'text-left rounded-xl border border-border/70 bg-card p-3.5 hover:border-primary/30 hover:shadow-soft transition-all focus-ring',
                      username === a.username && tab === 'staff' && 'border-primary/40 bg-accent/40',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm">{a.name}</span>
                      <Badge tone={a.role === 'admin' ? 'primary' : 'neutral'}>{roleLabel(a.role).split(' ')[0]}</Badge>
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">{a.blurb}</div>
                    <div className="font-mono text-[10px] text-muted-foreground/80 mt-2">
                      {a.username} · {a.password}
                    </div>
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-muted-foreground mt-3">
                Clicking an account fills the form — then press <span className="font-medium text-foreground">Sign in</span>.
              </div>
            </div>
          </div>
        </div>

        <div className="p-5 sm:p-8 text-center text-[11px] text-muted-foreground lg:hidden">
          Saptagiri State Recruitment Board (fictional demonstration)
        </div>
      </div>
    </div>
  );
}
