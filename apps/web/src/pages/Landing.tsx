import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileCheck2,
  IdCard,
  IndianRupee,
  Layers,
  LockKeyhole,
  MapPinned,
  Menu,
  ScanLine,
  Send,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn, fmtDateTime, fmtNumber } from '../lib/format';
import { Badge, Button } from '../components/ui';

interface Meta {
  name: string;
  board: string;
  cycle: string;
  latestAllocationRun: null | {
    runNo: string;
    status: string;
    completedAt: string;
    summary: {
      eligible: number;
      allocated: number;
      unallocated: number;
      accessibleCandidates: number;
      accessibleAllocated: number;
      byPreference: { '1': number; '2': number; '3': number; fallback: number };
    };
  };
  publishedRevision: null | { revisionNo: number; publishedAt: string; reason?: string };
  scheduledRevision: null | { revisionNo: number; announcedAt: string; reason?: string };
}

function BrandMark({ className }: { className?: string }) {
  return (
    <div className={cn('rounded-xl bg-primary text-primary-foreground flex items-center justify-center size-10 shadow-sm', className)}>
      <Layers className="size-5" />
    </div>
  );
}

const FEATURES = [
  {
    icon: Users,
    title: 'One candidate ledger',
    body: 'Applications, fee status, accessibility needs and preferences live together, so every downstream decision reads the same truth.',
    tag: 'Intake',
  },
  {
    icon: IndianRupee,
    title: 'Payments that survive retries',
    body: 'Gateway timeouts and duplicate success callbacks move a fee exactly once. Refunds follow upheld objections automatically.',
    tag: 'Fees',
  },
  {
    icon: MapPinned,
    title: 'Seat allocation that holds',
    body: 'Deterministic preference rounds under a database lock. A cancelled centre moves only the candidates it affects.',
    tag: 'Centres',
  },
  {
    icon: IdCard,
    title: 'Admit cards under load',
    body: 'Bulk generation runs in the background while thousands of candidates watch progress. Photo updates reissue one card, ahead of the queue.',
    tag: 'Admit cards',
  },
  {
    icon: ScanLine,
    title: 'Scanning without the chase',
    body: 'Chunked hub uploads resume out of order. Duplicate batches are harmless, and corrupt sheets are isolated for a person to resolve.',
    tag: 'Evaluation',
  },
  {
    icon: Trophy,
    title: 'Results at the announced minute',
    body: 'Scoring, normalisation and a publication gate finish before the clock strikes. Every lookup gets the same revision at once.',
    tag: 'Results',
  },
];

const LIFECYCLE = [
  {
    step: '01',
    title: 'Intake & eligibility',
    body: 'Application capture, fee confirmation and waiver flags feed a single candidate record.',
    tags: ['Applications', 'Fees', 'Objections'],
    icon: Users,
  },
  {
    step: '02',
    title: 'Centres & admit cards',
    body: 'Capacity-safe allocation and a background card pipeline with live status for every candidate.',
    tags: ['Allocation', 'Admit cards', 'Reissue'],
    icon: MapPinned,
  },
  {
    step: '03',
    title: 'Exam & evaluation',
    body: 'Hub uploads, answer-key revisions, scoring and shift normalisation keep a full audit trail.',
    tags: ['Uploads', 'Scoring', 'Normalisation'],
    icon: ScanLine,
  },
  {
    step: '04',
    title: 'Approve & publish',
    body: 'Results open for everyone at the announced minute, with explained changes and signed department webhooks.',
    tags: ['Gate', 'Snapshots', 'Notifications'],
    icon: Trophy,
  },
];

const GATES = [
  { title: 'Every sheet accounted for', body: 'Each scorable sheet is scored against the final key before a revision can open.' },
  { title: 'Every re-score normalised', body: 'A revised key recomputes shift statistics and writes a new immutable normalisation version.' },
  { title: 'Every candidate reached', body: 'SMS is tried first, then WhatsApp, then email — never a duplicate on the same channel.' },
  { title: 'Every partner webhook signed', body: 'Department callbacks are HMAC-signed and retried with backoff through outages.' },
];

export default function Landing() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [healthy, setHealthy] = useState<boolean | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get<Meta>('/api/meta')
      .then((m) => alive && setMeta(m))
      .catch(() => undefined);
    api
      .get<{ ok: boolean }>('/api/health')
      .then((h) => alive && setHealthy(Boolean(h.ok)))
      .catch(() => alive && setHealthy(false));
    const onScroll = () => setScrolled(window.scrollY > 12);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      alive = false;
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  const run = meta?.latestAllocationRun;
  const summary = run?.summary;
  const published = meta?.publishedRevision;

  const nav = [
    { href: '#platform', label: 'Platform' },
    { href: '#lifecycle', label: 'Lifecycle' },
    { href: '#integrity', label: 'Integrity' },
    { href: '#candidates', label: 'Candidates' },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground overflow-x-clip">
      {/* announcement */}
      <div className="bg-primary text-primary-foreground">
        <div className="mx-auto max-w-7xl px-5 sm:px-8 h-9 flex items-center justify-between gap-4 text-[11px] sm:text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="relative flex size-2 shrink-0">
              <span className="absolute inline-flex size-full rounded-full bg-white/60 animate-ping" />
              <span className="relative inline-flex size-2 rounded-full bg-white" />
            </span>
            <span className="truncate font-medium">Recruitment 2026–27 is live</span>
            <span className="hidden sm:inline text-primary-foreground/70">· Demo environment with simulated vendors</span>
          </div>
          <a href="#integrity" className="hidden md:inline-flex items-center gap-1 text-primary-foreground/80 hover:text-white transition-colors">
            How integrity gates work <ArrowRight className="size-3" />
          </a>
        </div>
      </div>

      {/* header */}
      <header
        className={cn(
          'sticky top-0 z-40 border-b transition-colors duration-200',
          scrolled ? 'glass border-border/70 shadow-sm' : 'bg-background/70 border-transparent',
        )}
      >
        <div className="mx-auto max-w-7xl px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-3">
            <BrandMark />
            <div className="leading-tight">
              <div className="font-semibold text-base tracking-tight">ParikshaHub</div>
              <div className="text-[11px] text-muted-foreground hidden sm:block">Examination operations</div>
            </div>
          </Link>
          <nav className="hidden lg:flex items-center gap-1 rounded-full border border-border/70 bg-card/70 p-1">
            {nav.map((n) => (
              <a key={n.href} href={n.href} className="rounded-full px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors">
                {n.label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-2.5">
            <Link to="/portal" className="hidden sm:block">
              <Button variant="ghost" size="sm" className="rounded-full">
                Candidate portal
              </Button>
            </Link>
            <Link to="/login">
              <Button size="sm" className="rounded-full px-4">
                Staff sign in <ArrowRight className="size-3.5" />
              </Button>
            </Link>
            <button
              type="button"
              className="lg:hidden inline-flex size-9 items-center justify-center rounded-xl border border-border bg-card"
              aria-label="Toggle menu"
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="lg:hidden border-t border-border/70 bg-card px-5 py-4 animate-fade-in">
            <div className="grid gap-1">
              {nav.map((n) => (
                <a
                  key={n.href}
                  href={n.href}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {n.label}
                </a>
              ))}
              <Link to="/portal" className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
                Candidate portal
              </Link>
            </div>
          </div>
        )}
      </header>

      {/* hero */}
      <section className="relative">
        <div className="absolute inset-0 ledger-grid [mask-image:radial-gradient(ellipse_70%_60%_at_50%_20%,black,transparent)] opacity-60 pointer-events-none" />
        <div className="absolute -top-24 right-0 size-[30rem] rounded-full bg-accent/60 blur-3xl pointer-events-none" />
        <div className="relative mx-auto max-w-7xl px-5 sm:px-8 pt-16 pb-14 lg:pt-24 lg:pb-20 grid lg:grid-cols-[1.05fr_.95fr] gap-12 xl:gap-16 items-center">
          <div className="animate-fade-up">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/15 bg-card/80 px-3 py-1.5 text-[11px] font-medium text-accent-foreground shadow-sm">
              <Sparkles className="size-3.5" />
              Saptagiri State Recruitment Board · 2026–27
            </div>
            <h1 className="font-semibold text-5xl sm:text-6xl xl:text-[4.1rem] leading-[1.04] tracking-tight mt-7 text-balance">
              One ledger for every{' '}
              <span className="relative whitespace-nowrap text-primary">
                seat, sheet
                <svg className="absolute -bottom-1.5 left-0 w-full h-3 text-primary/25" viewBox="0 0 300 12" preserveAspectRatio="none" aria-hidden>
                  <path d="M2 8 C 60 2, 120 11, 180 5 S 260 8, 298 3" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                </svg>
              </span>{' '}
              and result.
            </h1>
            <p className="text-base sm:text-lg text-muted-foreground mt-7 max-w-xl leading-relaxed text-pretty">
              ParikshaHub connects applications, fees, seat allocation, admit cards, scanning, scoring and result
              publication — so a recruitment cycle runs as one calm, auditable flow instead of a dozen handoffs.
            </p>
            <div className="flex flex-wrap items-center gap-3 mt-8">
              <Link to="/login">
                <Button size="lg" className="rounded-xl px-5 shadow-soft">
                  Open staff workspace <ArrowRight className="size-4" />
                </Button>
              </Link>
              <Link to="/portal">
                <Button variant="outline" size="lg" className="rounded-xl px-5 bg-card/80">
                  <IdCard className="size-4" /> Check admit card or result
                </Button>
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-8 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> 30 district hubs
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock3 className="size-3.5 text-primary" /> ~9 lakh lookups in 48 hours
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Activity className="size-3.5 text-primary" /> Every event idempotent
              </span>
            </div>
          </div>

          {/* live cycle card */}
          <div className="relative animate-fade-up [animation-delay:120ms]">
            <div className="absolute -inset-4 rounded-[2rem] bg-gradient-to-br from-primary/10 via-transparent to-accent/60 blur-2xl" aria-hidden />
            <div className="relative rounded-2xl border border-border/80 bg-card shadow-lift overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-border/60 bg-muted/30">
                <div className="flex items-center gap-2.5">
                  <span className="flex gap-1.5">
                    <span className="size-2.5 rounded-full bg-destructive/70" />
                    <span className="size-2.5 rounded-full bg-amber-400" />
                    <span className="size-2.5 rounded-full bg-emerald-500" />
                  </span>
                  <span className="text-xs font-medium text-muted-foreground">Cycle pulse</span>
                </div>
                <Badge tone={healthy === false ? 'danger' : 'success'} dot>
                  {healthy === false ? 'Services degraded' : healthy === null ? 'Checking services' : 'All core services healthy'}
                </Badge>
              </div>

              <div className="p-5 sm:p-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Active cycle</div>
                    <div className="font-semibold text-xl tracking-tight mt-1">{meta?.cycle ?? 'Recruitment 2026–27'}</div>
                    <div className="text-xs text-muted-foreground mt-1">Saptagiri State Recruitment Board</div>
                  </div>
                  <div className="size-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                    <CalendarDays className="size-5" />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 mt-6">
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Eligible</div>
                    <div className="font-semibold text-2xl tracking-tight mt-1 tabular">{summary ? fmtNumber(summary.eligible) : '—'}</div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Allocated</div>
                    <div className="font-semibold text-2xl tracking-tight mt-1 tabular text-primary">{summary ? fmtNumber(summary.allocated) : '—'}</div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Published rev.</div>
                    <div className="font-semibold text-2xl tracking-tight mt-1 tabular">{published ? `v${published.revisionNo}` : '—'}</div>
                  </div>
                </div>

                <div className="mt-6 space-y-4">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-2">
                      <span className="text-muted-foreground">Seats allocated</span>
                      <span className="font-medium tabular">
                        {summary ? `${Math.round((summary.allocated / Math.max(1, summary.eligible)) * 100)}%` : '—'}
                        <span className="text-muted-foreground font-normal"> of eligible</span>
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-[width] duration-700"
                        style={{ width: `${summary ? Math.round((summary.allocated / Math.max(1, summary.eligible)) * 100) : 0}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2.5 text-[11px] text-muted-foreground">
                      <span>
                        <span className="text-foreground font-medium">{summary?.['byPreference']?.['1'] ?? 0}</span> first preference
                      </span>
                      <span>
                        <span className="text-foreground font-medium">{summary?.['byPreference']?.['2'] ?? 0}</span> second
                      </span>
                      <span>
                        <span className="text-foreground font-medium">{summary?.['byPreference']?.['3'] ?? 0}</span> third
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border/70 divide-y divide-border/60 bg-background/50">
                    <div className="flex items-center gap-3 px-4 py-3">
                      <div className="size-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center">
                        <CheckCircle2 className="size-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium">{run ? `Allocation ${run.runNo}` : 'Allocation run'}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {summary
                            ? `${summary.accessibleAllocated} of ${summary.accessibleCandidates} accessible seats allocated · ${run?.status}`
                            : 'Waiting for the latest run'}
                        </div>
                      </div>
                      <Badge tone="success">Completed</Badge>
                    </div>
                    <div className="flex items-center gap-3 px-4 py-3">
                      <div className="size-8 rounded-lg bg-accent text-accent-foreground flex items-center justify-center">
                        <Trophy className="size-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium">
                          {published ? `Results revision ${published.revisionNo} is published` : 'No revision published yet'}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {published ? `${fmtDateTime(published.publishedAt)} · immutable snapshot` : 'Seed the demo data to publish a revision'}
                        </div>
                      </div>
                      <Badge tone={published ? 'success' : 'neutral'}>{published ? 'Live' : 'Pending'}</Badge>
                    </div>
                    {meta?.scheduledRevision && (
                      <div className="flex items-center gap-3 px-4 py-3">
                        <div className="size-8 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center">
                          <Clock3 className="size-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium">Revision {meta.scheduledRevision.revisionNo} is scheduled</div>
                          <div className="text-[11px] text-muted-foreground">Opens {fmtDateTime(meta.scheduledRevision.announcedAt)}</div>
                        </div>
                        <Badge tone="warning">Scheduled</Badge>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="hidden sm:flex absolute -left-6 -bottom-5 items-center gap-2.5 rounded-2xl border border-border/80 bg-card px-4 py-3 shadow-lift">
              <div className="size-8 rounded-xl bg-primary text-primary-foreground flex items-center justify-center">
                <FileCheck2 className="size-4" />
              </div>
              <div>
                <div className="text-xs font-semibold">Snapshot verified</div>
                <div className="text-[11px] text-muted-foreground">Rebuilt from immutable history</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* trust stats */}
      <section className="border-y border-border/70 bg-card/60">
        <div className="mx-auto max-w-7xl px-5 sm:px-8 py-8 grid grid-cols-2 lg:grid-cols-4 gap-6">
          {[
            { icon: Users, value: summary ? fmtNumber(summary.eligible) : '—', label: 'Candidates in the active cycle' },
            { icon: MapPinned, value: summary ? fmtNumber(summary.allocated) : '—', label: 'Seats allocated by preference' },
            { icon: ShieldCheck, value: summary ? `${summary.accessibleAllocated}/${summary.accessibleCandidates}` : '—', label: 'Accessible seats honoured' },
            { icon: Send, value: '3 channels', label: 'SMS → WhatsApp → email fallback' },
          ].map((s) => (
            <div key={s.label} className="flex items-start gap-3">
              <div className="size-9 rounded-xl bg-muted text-muted-foreground flex items-center justify-center shrink-0">
                <s.icon className="size-4" />
              </div>
              <div>
                <div className="font-semibold text-xl tracking-tight tabular">{s.value}</div>
                <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{s.label}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* platform features */}
      <section id="platform" className="mx-auto max-w-7xl px-5 sm:px-8 py-20 sm:py-24 scroll-mt-20">
        <div className="max-w-2xl">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-primary uppercase tracking-wider">
            <span className="h-px w-6 bg-primary/50" /> The platform
          </div>
          <h2 className="font-semibold text-3xl sm:text-4xl leading-tight tracking-tight mt-4 text-balance">
            Built for the messy middle of a recruitment cycle.
          </h2>
          <p className="text-muted-foreground mt-4 leading-relaxed text-pretty">
            The moments that usually need a war room — a timed-out payment, a cancelled centre, a broken hub upload, a
            revised answer key — are ordinary, repeatable operations here.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-12">
          {FEATURES.map((f) => (
            <div
              key={f.title}
              className="group rounded-2xl border border-border/70 bg-card p-6 hover:border-primary/25 hover:shadow-soft transition-all duration-200"
            >
              <div className="flex items-center justify-between">
                <div className="size-10 rounded-xl bg-accent text-accent-foreground flex items-center justify-center group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                  <f.icon className="size-5" />
                </div>
                <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{f.tag}</span>
              </div>
              <h3 className="font-semibold text-lg mt-5 tracking-tight">{f.title}</h3>
              <p className="text-sm text-muted-foreground leading-relaxed mt-2">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* lifecycle */}
      <section id="lifecycle" className="border-y border-border/70 bg-muted/35 scroll-mt-20">
        <div className="mx-auto max-w-7xl px-5 sm:px-8 py-20 sm:py-24">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="max-w-2xl">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-primary uppercase tracking-wider">
                <span className="h-px w-6 bg-primary/50" /> A connected cycle
              </div>
              <h2 className="font-semibold text-3xl sm:text-4xl leading-tight tracking-tight mt-4 text-balance">
                From first application to published result, in one flow.
              </h2>
            </div>
            <Link to="/login" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline underline-offset-4">
              Explore the workspace <ArrowUpRight className="size-4" />
            </Link>
          </div>

          <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4 mt-12 relative">
            {LIFECYCLE.map((s, i) => (
              <div key={s.step} className="relative rounded-2xl border border-border/70 bg-card p-6">
                {i < LIFECYCLE.length - 1 && (
                  <ChevronRight className="hidden xl:block absolute -right-3.5 top-9 size-5 text-border z-10 bg-muted/35 rounded-full" />
                )}
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-muted-foreground">{s.step}</span>
                  <div className="size-9 rounded-xl bg-muted text-muted-foreground flex items-center justify-center">
                    <s.icon className="size-4" />
                  </div>
                </div>
                <h3 className="font-semibold text-lg mt-7 tracking-tight">{s.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed mt-2">{s.body}</p>
                <div className="flex flex-wrap gap-1.5 mt-5">
                  {s.tags.map((t) => (
                    <span key={t} className="rounded-full border border-border/70 bg-background px-2.5 py-1 text-[11px] text-muted-foreground">
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* integrity */}
      <section id="integrity" className="mx-auto max-w-7xl px-5 sm:px-8 py-20 sm:py-24 scroll-mt-20">
        <div className="rounded-2xl bg-[#0d1926] text-white overflow-hidden relative">
          <div className="absolute inset-0 ledger-grid opacity-[0.08]" />
          <div className="absolute -right-20 -top-24 size-96 rounded-full bg-primary/40 blur-3xl" />
          <div className="relative grid lg:grid-cols-[1fr_1.05fr] gap-10 p-8 sm:p-12 lg:p-14">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-300 uppercase tracking-wider">
                <ShieldCheck className="size-4" /> Integrity gates
              </div>
              <h2 className="font-semibold text-3xl sm:text-4xl leading-tight tracking-tight mt-4 text-balance">
                Move fast. Publish only when it is right.
              </h2>
              <p className="text-slate-300/90 text-sm sm:text-base leading-relaxed mt-4 max-w-md">
                Results are a promise. ParikshaHub refuses to release a revision until every sheet, score and
                normalisation step agrees — then serves the same snapshot to everyone at the announced minute.
              </p>
              <div className="flex flex-wrap gap-3 mt-8">
                <Link to="/login">
                  <Button className="bg-white text-[#0d1926] hover:bg-slate-100 border-transparent rounded-xl">
                    Open staff workspace <ArrowRight className="size-4" />
                  </Button>
                </Link>
                <Link to="/portal">
                  <Button variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:border-white/30 rounded-xl">
                    Candidate portal
                  </Button>
                </Link>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3 content-start">
              {GATES.map((g, i) => (
                <div key={g.title} className="rounded-xl border border-white/10 bg-white/[0.04] p-4 hover:bg-white/[0.07] transition-colors">
                  <div className="flex items-center gap-2 text-xs font-medium text-sky-300">
                    <LockKeyhole className="size-3.5" /> Gate {i + 1}
                  </div>
                  <div className="font-medium text-sm mt-2">{g.title}</div>
                  <div className="text-xs text-slate-300/80 leading-relaxed mt-1.5">{g.body}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* candidate band */}
      <section id="candidates" className="scroll-mt-20 pb-20 sm:pb-24">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="rounded-2xl border border-border/70 bg-card p-8 sm:p-10 lg:p-12 grid lg:grid-cols-[1.1fr_.9fr] gap-8 items-center">
            <div>
              <Badge tone="primary" className="mb-4">
                <IdCard className="size-3.5" /> For candidates
              </Badge>
              <h2 className="font-semibold text-3xl sm:text-4xl leading-tight tracking-tight text-balance">
                Your admit card, centre and result — without a help desk call.
              </h2>
              <p className="text-muted-foreground mt-4 leading-relaxed max-w-xl">
                Enter your application number and date of birth to see exactly where your admit card is, download it
                when it is ready, and look up your published result with a full history of any corrections.
              </p>
              <div className="flex flex-wrap items-center gap-3 mt-7">
                <Link to="/portal">
                  <Button size="lg" className="rounded-xl">
                    Open candidate portal <ArrowRight className="size-4" />
                  </Button>
                </Link>
                <span className="text-xs text-muted-foreground">No password to remember — just your application number and DOB.</span>
              </div>
            </div>
            <div className="rounded-2xl border border-border/70 bg-background/70 p-5 sm:p-6 ledger-dots">
              <div className="rounded-xl border border-border/70 bg-card p-4 shadow-soft">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Admit card</span>
                  <Badge tone="success" dot>
                    Ready
                  </Badge>
                </div>
                <div className="flex items-center gap-3 mt-4">
                  <div className="size-11 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                    <IdCard className="size-5" />
                  </div>
                  <div>
                    <div className="font-semibold text-sm">Hall ticket · Version 2</div>
                    <div className="text-[11px] text-muted-foreground">SGP-014 · Shift 1 · 09:30 AM</div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 mt-4 text-center">
                  {['Application', 'Fee paid', 'Centre'].map((s, i) => (
                    <div key={s} className="rounded-lg bg-muted/60 px-2 py-2">
                      <div className="text-[10px] text-muted-foreground">{s}</div>
                      <div className="text-[11px] font-medium mt-0.5">{i === 1 ? 'Confirmed' : i === 2 ? 'Vijayawada' : 'Verified'}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-xl border border-border/70 bg-card p-4 shadow-soft mt-3 flex items-center gap-3">
                <div className="size-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <Trophy className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium">Result revision 1 is live</div>
                  <div className="text-[11px] text-muted-foreground">Rank, marks and explained changes</div>
                </div>
                <ArrowRight className="size-4 text-muted-foreground" />
              </div>
              <div className="rounded-xl border border-border/70 bg-card p-4 shadow-soft mt-3 flex items-center gap-3">
                <div className="size-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center">
                  <Building2 className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium">Notifications in your language</div>
                  <div className="text-[11px] text-muted-foreground">SMS, WhatsApp or email — whichever reaches you</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* footer */}
      <footer className="border-t border-border/70 bg-card/60">
        <div className="mx-auto max-w-7xl px-5 sm:px-8 py-12">
          <div className="grid md:grid-cols-[1.4fr_1fr_1fr_1fr] gap-10">
            <div>
              <div className="flex items-center gap-3">
                <BrandMark />
                <div>
                  <div className="font-semibold tracking-tight">ParikshaHub</div>
                  <div className="text-[11px] text-muted-foreground">Examination operations</div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed mt-4 max-w-xs">
                A demonstration platform for the Saptagiri State Recruitment Board (fictional). Built with an auditable
                core and simulated payment, messaging and scanning partners.
              </p>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Platform</div>
              <div className="flex flex-col gap-2 mt-3 text-sm">
                <a href="#platform" className="text-muted-foreground hover:text-foreground transition-colors">Capabilities</a>
                <a href="#lifecycle" className="text-muted-foreground hover:text-foreground transition-colors">Recruitment lifecycle</a>
                <a href="#integrity" className="text-muted-foreground hover:text-foreground transition-colors">Integrity gates</a>
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Workspace</div>
              <div className="flex flex-col gap-2 mt-3 text-sm">
                <Link to="/login" className="text-muted-foreground hover:text-foreground transition-colors">Staff sign in</Link>
                <Link to="/app/operations" className="text-muted-foreground hover:text-foreground transition-colors">Operations overview</Link>
                <Link to="/app/candidates" className="text-muted-foreground hover:text-foreground transition-colors">Candidates</Link>
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Candidates</div>
              <div className="flex flex-col gap-2 mt-3 text-sm">
                <Link to="/portal" className="text-muted-foreground hover:text-foreground transition-colors">Admit card status</Link>
                <Link to="/portal?tab=result" className="text-muted-foreground hover:text-foreground transition-colors">Check result</Link>
                <Link to="/portal?tab=notifications" className="text-muted-foreground hover:text-foreground transition-colors">Notifications</Link>
              </div>
            </div>
          </div>
          <div className="mt-10 pt-6 border-t border-border/60 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground">
            <span>© 2026 ParikshaHub · Saptagiri State Recruitment Board (fictional demonstration).</span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" /> Demo data · simulated vendors · no real payments
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
