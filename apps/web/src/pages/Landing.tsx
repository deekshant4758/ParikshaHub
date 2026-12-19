import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CircleDollarSign,
  FileCheck2,
  IdCard,
  Layers,
  LockKeyhole,
  MapPinned,
  Menu,
  ScanLine,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { fmtNumber } from '../lib/format';
import { Badge, BrandMark, Button } from '../components/ui';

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

const NAV_LINKS = [
  { href: '#platform', label: 'Features' },
  { href: '#workflow', label: 'How it works' },
  { href: '#governance', label: 'Result checks' },
];

const FEATURES = [
  {
    icon: Users,
    title: 'Candidates & fees',
    body: 'Every application, fee status, waiver and accessibility need lives on one record — ready for seat allocation as soon as the fee is confirmed.',
    points: ['Fee retries never double-charge', 'Waivers recorded at intake', 'Full application history'],
  },
  {
    icon: IdCard,
    title: 'Centres & admit cards',
    body: 'Allocate seats by preference within each centre’s capacity, then issue and replace admit cards without spreadsheets.',
    points: ['Accessible seats reserved first', 'Centre changes move only affected candidates', 'Photo updates get a new card right away'],
  },
  {
    icon: FileCheck2,
    title: 'Evaluation & results',
    body: 'Track every answer sheet from upload to final marks, then publish results at the announced time with a clear record of any later correction.',
    points: ['Uploads resume after interruption', 'Answer key and shift adjustments tracked', 'Department updates delivered reliably'],
  },
];

const WORKFLOW = [
  {
    step: '01',
    title: 'Applications & fees',
    body: 'Record applications, confirm fees or waivers once and keep one clean candidate record.',
    tags: ['Applications', 'Payments', 'Waivers'],
  },
  {
    step: '02',
    title: 'Centres & admit cards',
    body: 'Allocate seats by preference and issue admit cards in the background.',
    tags: ['Allocation', 'Admit cards', 'Replacements'],
  },
  {
    step: '03',
    title: 'Evaluation & scoring',
    body: 'Upload scanned sheets, manage answer key updates, score papers and adjust marks across shifts.',
    tags: ['Uploads', 'Scoring', 'Shift adjustment'],
  },
  {
    step: '04',
    title: 'Approval & results',
    body: 'Publish results only when every check passes, and notify candidates by SMS, WhatsApp and email.',
    tags: ['Checks', 'Results', 'Notifications'],
  },
];

const GATES = [
  {
    title: 'Every sheet accounted for',
    body: 'Results cannot open until every scorable sheet is evaluated against the final answer key.',
  },
  {
    title: 'Every correction applied',
    body: 'A revised answer key recalculates shift statistics and records the new marks for everyone affected.',
  },
  {
    title: 'Every candidate reached',
    body: 'Notifications go out by SMS, then WhatsApp, then email — with no duplicate messages.',
  },
  {
    title: 'Every department update delivered',
    body: 'Updates to partner departments are signed and retried if a partner system is temporarily down.',
  },
];

export default function Landing() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [healthy, setHealthy] = useState<boolean | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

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
    return () => {
      alive = false;
    };
  }, []);

  const summary = meta?.latestAllocationRun?.summary;
  const run = meta?.latestAllocationRun;
  const published = meta?.publishedRevision;

  const eligible = summary?.eligible ?? 0;
  const allocated = summary?.allocated ?? 0;
  const unallocated = summary?.unallocated ?? 0;
  const firstPref = summary?.byPreference?.['1'] ?? 0;
  const accessible = summary?.accessibleCandidates ?? 0;
  const accessiblePlaced = summary?.accessibleAllocated ?? 0;

  const statEligible = summary ? fmtNumber(summary.eligible) : '—';
  const statAllocated = summary ? fmtNumber(summary.allocated) : '—';
  const statUnallocated = summary ? fmtNumber(summary.unallocated) : '—';
  const statRevision = published ? `Update ${published.revisionNo}` : '—';

  const seatsPct = eligible > 0 ? Math.round((allocated / eligible) * 100) : 0;
  const firstPrefPct = allocated > 0 ? Math.round((firstPref / allocated) * 100) : 0;
  const accessiblePct = accessible > 0 ? Math.round((accessiblePlaced / accessible) * 100) : 0;
  const cycleLabel = meta?.cycle ?? 'Recruitment 2026–27';
  const boardLabel = (meta?.board ?? 'Saptagiri State Recruitment Board').replace(/\s*\(fictional\)\s*$/i, '');

  return (
    <div className="min-h-screen overflow-x-clip bg-white text-slate-900">
      {/* Navigation */}
      <header className="sticky top-0 z-40 border-b border-border/80 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-6 px-5 sm:px-8">
          <Link to="/" className="flex shrink-0 items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900">ParikshaHub</span>
          </Link>

          <nav className="hidden items-center gap-8 md:flex">
            {NAV_LINKS.map((l) => (
              <a key={l.href} href={l.href} className="text-[13px] font-medium text-slate-600 transition-colors hover:text-slate-900">
                {l.label}
              </a>
            ))}
          </nav>

          <div className="hidden items-center gap-4 md:flex">
            <Link to="/login" className="text-[13px] font-medium text-slate-600 transition-colors hover:text-slate-900">
              Sign in
            </Link>
            <Link to="/login">
              <Button>
                Explore the demo <ArrowRight className="size-3.5" />
              </Button>
            </Link>
          </div>

          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border text-slate-600 md:hidden"
            aria-label="Toggle menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>

        {menuOpen && (
          <div className="border-t border-border bg-white px-5 py-4 md:hidden">
            <div className="flex flex-col gap-1">
              {NAV_LINKS.map((l) => (
                <a
                  key={l.href}
                  href={l.href}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-lg px-2 py-2 text-[13px] font-medium text-slate-600 hover:bg-muted hover:text-slate-900"
                >
                  {l.label}
                </a>
              ))}
              <Link to="/login" className="rounded-lg px-2 py-2 text-[13px] font-medium text-slate-600 hover:bg-muted">
                Sign in
              </Link>
              <Link to="/login" onClick={() => setMenuOpen(false)} className="mt-2">
                <Button className="w-full">
                  Explore the demo <ArrowRight className="size-3.5" />
                </Button>
              </Link>
            </div>
          </div>
        )}
      </header>

      {/* Hero */}
      <section className="border-b border-border/70 bg-[#f8fafc]">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-5 py-14 sm:px-8 lg:grid-cols-[1.02fr_1fr] lg:gap-14 lg:py-20">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.13em] text-primary">
              <span className="size-1.5 rounded-full bg-primary" />
              {boardLabel} · {cycleLabel}
            </div>
            <h1 className="mt-5 text-balance text-[40px] font-semibold leading-[1.06] tracking-[-0.04em] text-slate-900 sm:text-[50px] xl:text-[54px]">
              One place to run the full examination cycle.
            </h1>
            <p className="mt-5 max-w-[540px] text-pretty text-[15px] leading-7 text-slate-600">
              ParikshaHub connects applications, fees, seat allocation, admit cards, evaluation and results in one
              clear workflow — so your board moves quickly without losing control.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link to="/login">
                <Button size="lg" className="px-4">
                  Explore the demo <ArrowRight className="size-4" />
                </Button>
              </Link>
              <Link to="/portal">
                <Button variant="outline" size="lg" className="px-4">
                  Check candidate status
                </Button>
              </Link>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11.5px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Demo with sample data
              </span>
              <span className="inline-flex items-center gap-1.5">
                <LockKeyhole className="size-3.5 text-primary" /> Every action recorded securely
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Check className="size-3.5 text-primary" /> No real payments are processed
              </span>
            </div>

            <div className="mt-9 grid max-w-[500px] grid-cols-3 divide-x divide-border border-t border-border pt-5">
              <div className="pr-4">
                <div className="text-[21px] font-semibold tracking-[-0.03em] text-slate-900 tabular">{statEligible}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">applications in cycle</div>
              </div>
              <div className="px-4">
                <div className="text-[21px] font-semibold tracking-[-0.03em] text-slate-900 tabular">{statAllocated}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">seats allocated</div>
              </div>
              <div className="pl-4">
                <div className="text-[21px] font-semibold tracking-[-0.03em] text-slate-900 tabular">{statRevision}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">results published</div>
              </div>
            </div>
          </div>

          {/* Live product preview */}
          <div className="min-w-0">
            <div className="overflow-hidden rounded-xl border border-border bg-white shadow-[0_24px_60px_-34px_rgba(15,23,42,0.3)]">
              <div className="flex h-10 items-center gap-2 border-b border-border bg-[#fafbfc] px-3.5">
                <span className="flex gap-1.5">
                  <span className="size-2 rounded-full bg-slate-300" />
                  <span className="size-2 rounded-full bg-slate-300" />
                  <span className="size-2 rounded-full bg-slate-300" />
                </span>
                <div className="ml-2 flex-1 rounded-md border border-border bg-white px-2.5 py-1 font-mono text-[10px] text-slate-400">
                  app.parikshahub / operations
                </div>
                <Badge tone={healthy === false ? 'danger' : 'success'} dot className="text-[10px]">
                  {healthy === false ? 'Degraded' : healthy === null ? 'Checking' : 'Live'}
                </Badge>
              </div>

              <div className="grid grid-cols-1 text-left sm:grid-cols-[150px_1fr]">
                {/* mini sidebar */}
                <div className="hidden border-r border-border bg-[#fcfcfd] p-3 sm:block">
                  <div className="flex items-center gap-1.5 px-1">
                    <BrandMark className="size-5" />
                    <span className="text-[11px] font-semibold tracking-[-0.01em] text-slate-800">ParikshaHub</span>
                  </div>
                  <div className="mt-3 rounded-md border border-border bg-white px-2 py-1.5">
                    <div className="text-[8px] font-semibold uppercase tracking-[0.09em] text-slate-400">Current cycle</div>
                    <div className="mt-0.5 whitespace-nowrap text-[9.5px] font-semibold tracking-[-0.01em] text-slate-700">{cycleLabel}</div>
                    <div className="mt-1 flex items-center gap-1 text-[8.5px] text-slate-500">
                      <span className="size-1 rounded-full bg-emerald-500" /> In progress
                    </div>
                  </div>
                  <div className="mt-3 space-y-0.5">
                    <div className="flex items-center gap-1.5 rounded-md bg-accent px-2 py-1.5 text-[10px] font-medium text-primary">
                      <Layers className="size-3" /> Overview
                    </div>
                    <div className="flex items-center justify-between rounded-md px-2 py-1.5 text-[10px] text-slate-500">
                      <span className="flex items-center gap-1.5"><Users className="size-3 text-slate-400" /> Candidates</span>
                      <span className="text-[9px] tabular text-slate-400">{summary ? summary.eligible : '—'}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-md px-2 py-1.5 text-[10px] text-slate-500">
                      <span className="flex items-center gap-1.5"><MapPinned className="size-3 text-slate-400" /> Seat allocation</span>
                      <span className="rounded bg-amber-50 px-1 text-[9px] tabular text-amber-700">{summary ? summary.unallocated : '—'}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-md px-2 py-1.5 text-[10px] text-slate-500">
                      <span className="flex items-center gap-1.5"><Trophy className="size-3 text-slate-400" /> Results</span>
                      <span className="text-[9px] tabular text-slate-400">{published ? `Update ${published.revisionNo}` : '—'}</span>
                    </div>
                  </div>
                </div>

                {/* mini workspace */}
                <div className="min-w-0 p-4 sm:p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[8.5px] font-semibold uppercase tracking-[0.12em] text-primary">Overview</div>
                      <div className="mt-0.5 text-[14px] font-semibold tracking-[-0.02em] text-slate-900">{cycleLabel}</div>
                    </div>
                    <span className="rounded-md border border-border bg-white px-2 py-1 text-[9px] font-medium text-slate-500">
                      {run ? 'Allocation done' : 'Not started'}
                    </span>
                  </div>

                  <div className="mt-3.5 grid grid-cols-2 gap-2">
                    {[
                      { label: 'Applications', value: statEligible },
                      { label: 'Seats allocated', value: statAllocated },
                      { label: 'Waiting for a seat', value: statUnallocated },
                      { label: 'Results', value: published ? `Update ${published.revisionNo}` : 'Not published' },
                    ].map((s) => (
                      <div key={s.label} className="rounded-lg border border-border bg-white px-3 py-2.5">
                        <div className="text-[9px] font-medium text-slate-500">{s.label}</div>
                        <div className="mt-1 text-[19px] font-semibold leading-6 tracking-[-0.03em] text-slate-900 tabular">{s.value}</div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-2.5 rounded-lg border border-border bg-white p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold text-slate-800">Progress at a glance</span>
                      <span className="text-[8.5px] text-slate-400">Current</span>
                    </div>
                    <div className="mt-2.5 space-y-2.5">
                      {[
                        { label: 'Seats allocated', value: `${allocated} / ${eligible}`, pct: seatsPct },
                        { label: 'Placed at 1st preference', value: `${firstPref} / ${allocated}`, pct: firstPrefPct },
                        { label: 'Accessible seats placed', value: `${accessiblePlaced} / ${accessible}`, pct: accessiblePct },
                      ].map((row) => (
                        <div key={row.label}>
                          <div className="flex items-center justify-between text-[9px]">
                            <span className="text-slate-500">{row.label}</span>
                            <span className="font-medium text-slate-700 tabular">{summary ? `${row.pct}%` : '—'}</span>
                          </div>
                          <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-primary" style={{ width: `${summary ? row.pct : 0}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-border bg-[#fafbfc] px-3 py-2 text-[9px] text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      {run ? 'Seats allocated' : 'Awaiting allocation'}
                    </span>
                    <span>{published ? `Results published (update ${published.revisionNo})` : 'No result published yet'}</span>
                  </div>
                </div>
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-emerald-500" /> Live preview from the sample data cycle
              </span>
              <span className="text-[10px] text-slate-400">Updates automatically</span>
            </div>
          </div>
        </div>
      </section>

      {/* Platform features */}
      <section id="platform" className="scroll-mt-20 py-20">
        <div className="mx-auto max-w-[1200px] px-5 sm:px-8">
          <div className="max-w-[660px]">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-primary">The platform</div>
            <h2 className="mt-3 text-balance text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-slate-900 sm:text-[34px]">
              One operating picture. Every decision in context.
            </h2>
            <p className="mt-3 text-pretty text-[14px] leading-6 text-slate-600">
              Replace spreadsheets, email hand-offs and late reconciliation with one clear record built for
              high-stakes public examinations.
            </p>
          </div>

          <div className="mt-9 grid gap-4 md:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-xl border border-border bg-white p-5 transition-colors hover:border-slate-300">
                <div className="flex size-8 items-center justify-center rounded-lg bg-accent text-primary">
                  <f.icon className="size-4" strokeWidth={2} />
                </div>
                <h3 className="mt-4 text-[15px] font-semibold tracking-[-0.015em] text-slate-900">{f.title}</h3>
                <p className="mt-2 text-[13px] leading-[1.55] text-slate-600">{f.body}</p>
                <ul className="mt-4 space-y-1.5 border-t border-border pt-3.5">
                  {f.points.map((p) => (
                    <li key={p} className="flex items-start gap-2 text-[12px] leading-5 text-slate-600">
                      <Check className="mt-1 size-3 shrink-0 text-primary" strokeWidth={2.5} />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Connected record */}
      <section className="border-y border-border bg-[#f8fafc] py-20">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-5 sm:px-8 lg:grid-cols-[1.02fr_0.98fr]">
          <div className="rounded-xl border border-border bg-white p-5 shadow-soft sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.11em] text-muted-foreground">Cycle at a glance</div>
                <div className="mt-1 text-[15px] font-semibold tracking-[-0.015em] text-slate-900">{cycleLabel}</div>
              </div>
              <Badge tone="success" dot>In review</Badge>
            </div>

            <div className="mt-5">
              {[
                {
                  icon: Users,
                  title: 'Application received',
                  meta: summary ? `${fmtNumber(summary.eligible)} applications in the cycle` : 'Waiting for cycle data',
                  state: 'Done',
                  tone: 'success' as const,
                },
                {
                  icon: CircleDollarSign,
                  title: 'Fee confirmed',
                  meta: 'Each confirmed fee is recorded once against the candidate',
                  state: 'Done',
                  tone: 'success' as const,
                },
                {
                  icon: MapPinned,
                  title: 'Centre allocated',
                  meta: summary
                    ? `${fmtNumber(summary.allocated)} placed by preference · ${fmtNumber(summary.unallocated)} awaiting capacity`
                    : 'No allocation run recorded',
                  state: 'Live',
                  tone: 'primary' as const,
                },
                {
                  icon: IdCard,
                  title: 'Admit card issued',
                  meta: 'Only allocated candidates can receive an admit card',
                  state: 'Linked',
                  tone: 'neutral' as const,
                },
                {
                  icon: ScanLine,
                  title: 'Answer sheet scored',
                  meta: 'Scanned sheets can arrive in any order and uploads resume if interrupted',
                  state: 'Linked',
                  tone: 'neutral' as const,
                },
                {
                  icon: Trophy,
                  title: 'Result published',
                  meta: published
                    ? `Update ${published.revisionNo} is live and shows the same result to every candidate`
                    : 'No result update published yet',
                  state: published ? 'Live' : 'Pending',
                  tone: published ? ('success' as const) : ('neutral' as const),
                },
              ].map((row, i, arr) => (
                <div key={row.title} className="relative flex gap-3.5 pb-4 last:pb-0">
                  {i < arr.length - 1 && <span className="absolute left-[15px] top-8 h-[calc(100%-1.75rem)] w-px bg-border" />}
                  <div className="relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-white text-slate-500">
                    <row.icon className="size-3.5" strokeWidth={2} />
                  </div>
                  <div className="flex min-w-0 flex-1 items-start justify-between gap-3 pt-0.5">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-slate-800">{row.title}</div>
                      <div className="mt-0.5 text-[11.5px] leading-4 text-slate-500">{row.meta}</div>
                    </div>
                    <Badge tone={row.tone} className="shrink-0 text-[10px]">{row.state}</Badge>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-primary">Connected end to end</div>
            <h2 className="mt-3 text-balance text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-slate-900 sm:text-[34px]">
              One record follows the candidate from intake to result.
            </h2>
            <p className="mt-3 text-pretty text-[14px] leading-6 text-slate-600">
              Most exam failures are not single mistakes — they are handovers. ParikshaHub keeps every downstream step
              anchored to the same candidate, payment and centre record.
            </p>
            <div className="mt-7 space-y-4">
              {[
                {
                  title: 'No re-keying between sections',
                  body: 'Confirming a fee or reserving an accessible seat updates the same record used by seat allocation and admit cards.',
                },
                {
                  title: 'Changes stay contained',
                  body: 'Closing a centre moves only the candidates assigned there and replaces only their admit cards, leaving everyone else untouched.',
                },
                {
                  title: 'Every change leaves a trail',
                  body: 'Each step records who acted, when and why — so any result update can always be explained, not just published.',
                },
              ].map((b) => (
                <div key={b.title} className="flex gap-3">
                  <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-primary">
                    <Check className="size-3" strokeWidth={2.5} />
                  </div>
                  <div>
                    <div className="text-[13px] font-semibold text-slate-800">{b.title}</div>
                    <div className="mt-0.5 text-[12.5px] leading-5 text-slate-600">{b.body}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Workflow */}
      <section id="workflow" className="scroll-mt-20 py-20">
        <div className="mx-auto max-w-[1200px] px-5 sm:px-8">
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div className="max-w-[620px]">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-primary">How it works</div>
              <h2 className="mt-3 text-balance text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-slate-900 sm:text-[34px]">
                Four stages. One continuous flow.
              </h2>
            </div>
            <p className="max-w-[360px] text-[13px] leading-5 text-slate-600">
              Each stage picks up from the last. Nothing is re-entered, and every hand-off is already recorded.
            </p>
          </div>

          <div className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {WORKFLOW.map((s) => (
              <div key={s.step} className="flex flex-col rounded-xl border border-border bg-white p-5">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[11px] font-medium text-primary">{s.step}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
                <h3 className="mt-4 text-[14.5px] font-semibold tracking-[-0.015em] text-slate-900">{s.title}</h3>
                <p className="mt-1.5 flex-1 text-[12.5px] leading-5 text-slate-600">{s.body}</p>
                <div className="mt-4 flex flex-wrap gap-1.5 border-t border-border pt-3.5">
                  {s.tags.map((t) => (
                    <span key={t} className="rounded-md border border-border bg-[#fafbfc] px-2 py-0.5 text-[10.5px] text-slate-500">
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Integrity gates */}
      <section id="governance" className="scroll-mt-20 bg-[#0b2b66] py-16 text-white sm:py-20">
        <div className="mx-auto grid max-w-[1200px] gap-10 px-5 sm:px-8 lg:grid-cols-[0.82fr_1.18fr] lg:gap-14">
          <div>
            <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.13em] text-sky-300">
              <ShieldCheck className="size-3.5" /> Result checks
            </div>
            <h2 className="mt-3 text-balance text-[30px] font-semibold leading-[1.12] tracking-[-0.03em] text-white sm:text-[36px]">
              Trust is built in.
            </h2>
            <p className="mt-4 max-w-[420px] text-pretty text-[14px] leading-6 text-blue-100/80">
              A result is a public promise. ParikshaHub will not release a result update until every sheet, score and
              shift adjustment agrees — then shows the same result to everyone at the announced time.
            </p>
            <div className="mt-7 flex flex-wrap gap-2">
              {['Locked result updates', 'Every action recorded', 'Secure department updates'].map((t) => (
                <span key={t} className="rounded-md border border-white/15 px-2.5 py-1 text-[11px] text-blue-100/85">
                  {t}
                </span>
              ))}
            </div>
          </div>

          <div className="grid overflow-hidden rounded-xl border border-white/15 bg-white/15 sm:grid-cols-2" style={{ gap: 1 }}>
            {GATES.map((g, i) => (
              <div key={g.title} className="bg-[#0b2b66] p-5">
                <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-sky-300">
                  <LockKeyhole className="size-3.5" /> Check {i + 1}
                </div>
                <div className="mt-2.5 text-[13.5px] font-semibold tracking-[-0.01em] text-white">{g.title}</div>
                <div className="mt-1.5 text-[12.5px] leading-5 text-blue-100/75">{g.body}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Closing CTA */}
      <section className="py-16 sm:py-20">
        <div className="mx-auto max-w-[1200px] px-5 sm:px-8">
          <div className="grid items-center gap-6 rounded-2xl border border-border bg-[#f8fafc] px-6 py-8 sm:px-10 sm:py-10 lg:grid-cols-[1fr_auto]">
            <div>
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-primary">Ready when you are</div>
              <h2 className="mt-2.5 max-w-[600px] text-balance text-[26px] font-semibold leading-[1.2] tracking-[-0.03em] text-slate-900 sm:text-[30px]">
                Run your next examination cycle from one place.
              </h2>
              <p className="mt-2.5 max-w-[560px] text-[13.5px] leading-6 text-slate-600">
                Explore the demo with sample data across every stage of the cycle — from candidate intake through
                published results. No setup required.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 lg:flex-col lg:items-stretch">
              <Link to="/login">
                <Button size="lg">
                  Explore the demo <ArrowRight className="size-4" />
                </Button>
              </Link>
              <Link to="/portal">
                <Button variant="outline" size="lg">Candidate portal</Button>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-4 px-5 py-7 sm:px-8 md:flex-row md:items-center">
          <div className="flex items-center gap-2.5">
            <BrandMark className="size-6" />
            <div className="text-[11.5px] leading-4 text-slate-500">
              <span className="font-semibold text-slate-800">ParikshaHub</span> · © 2026 Saptagiri State Recruitment Board
              <span className="hidden sm:inline"> (demonstration)</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[12px] text-slate-500">
            {NAV_LINKS.map((l) => (
              <a key={l.href} href={l.href} className="transition-colors hover:text-slate-900">
                {l.label}
              </a>
            ))}
            <Link to="/login" className="transition-colors hover:text-slate-900">Sign in</Link>
            <Link to="/portal" className="transition-colors hover:text-slate-900">Candidate portal</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

