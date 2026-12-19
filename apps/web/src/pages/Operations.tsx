import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Database,
  FileCheck2,
  GitBranch,
  History,
  IdCard,
  IndianRupee,
  Layers,
  MapPinned,
  Play,
  RefreshCw,
  ScanLine,
  Send,
  TriangleAlert,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, pct, statusTone, timeAgo, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  useToast,
} from '../components/ui';

interface Overview {
  stats: {
    applications: number;
    feesConfirmed: number;
    feesPending: number;
    allocated: number;
    cardsActive: number;
    cardsInvalid: number;
  };
  allocation: {
    eligible: number;
    allocated: number;
    unallocated: number;
    capacity: number;
    centres: Array<{
      id: string;
      code: string;
      name: string;
      district: string;
      shiftNo: number;
      capacity: number;
      accessibleCapacity: number;
      status: string;
      assigned: number;
      accessibleAssigned: number;
      available: number;
    }>;
  };
  payments: { paid: number; waived: number; created: number };
  admission: { active: number; invalid: number; latestBatch: null | { batchId: string; total: number; status: string } };
  scoring: {
    sheets: { total: number; scored: number; manualReview: number; absent: number; invalid: number };
    normalisation: null | { id: string; version: number; overallMean: string | number; overallStddev: string | number };
    keys: Array<{ shiftNo: number; version: number; status: string; id: string }>;
  };
  results: {
    published: number;
    scheduled: number;
    total: number;
    latest: null | { id: string; revisionNo: number; status: string; reason: string; announcedAt: string; publishedAt: string | null; createdAt: string };
    latestEntryCount: number;
  };
  notifications: { queued: number; sent: number; delivered: number; failed: number };
}

interface ClockData {
  now: string;
  fixed: string | null;
}
interface OutboxData {
  counts: { unpublished: number; total: number };
  events: Array<{ id: string; event_type: string; version: number; aggregate_id: string; payload?: any; published_at: string | null; created_at: string; trace_id?: string }>;
}
interface AuditData {
  entries: Array<{ id: string; actor: string; action: string; entity: string; entity_id: string | null; detail: any; created_at: string; trace_id?: string }>;
}

const SHEET_COLORS: Record<string, string> = {
  scored: 'bg-emerald-500',
  manualReview: 'bg-amber-500',
  absent: 'bg-slate-400',
  invalid: 'bg-destructive',
  uploaded: 'bg-primary',
};

function timeUntil(iso: string) {
  const diff = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diff)) return '';
  if (diff <= 0) return 'due now';
  const mins = Math.ceil(diff / 60000);
  if (mins < 60) return `in ${mins}m`;
  const h = Math.floor(mins / 60);
  return `in ${h}h ${mins % 60}m`;
}

export default function Operations() {
  const { user } = useAuth();
  const toast = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [gate, setGate] = useState<{ ok: boolean; blockers: string[] } | null>(null);
  const [clock, setClock] = useState<ClockData | null>(null);
  const [outbox, setOutbox] = useState<OutboxData | null>(null);
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [customTime, setCustomTime] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      const [ov, cl, ob, au] = await Promise.all([
        api.get<Overview>('/api/overview'),
        api.get<ClockData>('/api/admin/clock').catch(() => null),
        api.get<OutboxData>('/api/admin/outbox').catch(() => null),
        api.get<AuditData>('/api/admin/audit?limit=12').catch(() => null),
      ]);
      setData(ov);
      setClock(cl);
      setOutbox(ob);
      setAudit(au);
      try {
        setGate(await api.get('/api/admin/results/gate'));
      } catch {
        setGate(null);
      }
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(key: string, fn: () => Promise<string | void>) {
    setBusy(key);
    try {
      const msg = await fn();
      if (msg) toast.success(msg);
      await load();
    } catch (e) {
      toast.error('Action failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const cancelledCentres = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { code: string; name: string; shifts: number }>();
    for (const c of data.allocation.centres) {
      if (c.status === 'cancelled') {
        const e = map.get(c.code) ?? { code: c.code, name: c.name, shifts: 0 };
        e.shifts += 1;
        map.set(c.code, e);
      }
    }
    return [...map.values()];
  }, [data]);

  const topCentres = useMemo(() => {
    if (!data) return [];
    return [...data.allocation.centres]
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        return b.assigned - a.assigned || a.code.localeCompare(b.code);
      })
      .slice(0, 6);
  }, [data]);

  if (loading && !data) {
    return (
      <AppPage>
        <div className="space-y-6">
          <Skeleton className="h-20 w-full max-w-xl" />
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-36 rounded-2xl" />
            ))}
          </div>
          <div className="grid lg:grid-cols-3 gap-4">
            <Skeleton className="h-96 rounded-2xl lg:col-span-2" />
            <Skeleton className="h-96 rounded-2xl" />
          </div>
        </div>
      </AppPage>
    );
  }
  if (error && !data) {
    return (
      <AppPage>
        <ErrorState error={error} onRetry={() => { setLoading(true); void load(); }} />
      </AppPage>
    );
  }
  if (!data) return null;

  const s = data.stats;
  const payTotal = data.payments.paid + data.payments.waived + data.payments.created;
  const sheetsTotal = data.scoring.sheets.total || 1;
  const resultRev = data.results.latest;
  const canOps = can.ops(user?.role);
  const fixed = clock?.fixed ?? null;

  const sheetSegments = [
    { key: 'scored', label: 'Scored', n: data.scoring.sheets.scored },
    { key: 'manualReview', label: 'Manual review', n: data.scoring.sheets.manualReview },
    { key: 'absent', label: 'Absent', n: data.scoring.sheets.absent },
    { key: 'invalid', label: 'Invalid', n: data.scoring.sheets.invalid },
  ];

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <CalendarDays className="size-4" /> Recruitment cycle 2026–27
          </>
        }
        title="Operations overview"
        description="A live view of candidate intake, allocation and exam readiness."
        actions={
          <>
            <span className="text-muted-foreground text-xs hidden sm:inline tabular">
              {clock ? `Board clock ${fmtDateTime(clock.now)}` : 'Live snapshot'}
            </span>
            <Button variant="outline" className="rounded-xl" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn('size-4', loading && 'animate-spin')} /> Refresh
            </Button>
          </>
        }
      />

      {/* contextual banner */}
      <div className="mt-6 space-y-3">
        {cancelledCentres.length > 0 && (
          <div className="rounded-2xl bg-destructive/5 border border-destructive/20 flex flex-wrap px-5 py-4 justify-between items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-destructive/10 text-destructive flex justify-center items-center shrink-0 size-9">
                <TriangleAlert className="size-4" />
              </div>
              <div>
                <div className="font-semibold text-sm">Centre cancellation needs attention</div>
                <div className="text-muted-foreground text-xs mt-0.5">
                  {cancelledCentres.map((c) => c.code).join(', ')} cancelled — {data.allocation.unallocated} candidates are
                  unallocated across the cycle. Review the allocation ledger before generating admit cards.
                </div>
              </div>
            </div>
            <Link to="/app/allocation">
              <Button variant="outline" size="sm" className="rounded-lg shrink-0">
                Review allocation <ArrowUpRight className="size-3.5" />
              </Button>
            </Link>
          </div>
        )}
        {resultRev && resultRev.status === 'scheduled' && (
          <div className="rounded-2xl bg-amber-50/70 border border-amber-200/80 flex flex-wrap px-5 py-4 justify-between items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-amber-100 text-amber-700 flex justify-center items-center shrink-0 size-9">
                <Clock3 className="size-4" />
              </div>
              <div>
                <div className="font-semibold text-sm">Result revision {resultRev.revisionNo} is scheduled</div>
                <div className="text-muted-foreground text-xs mt-0.5">
                  Announced for {fmtDateTime(resultRev.announcedAt)} ({timeUntil(resultRev.announcedAt)}) · {resultRev.reason}
                </div>
              </div>
            </div>
            <Link to="/app/results">
              <Button variant="outline" size="sm" className="rounded-lg shrink-0 bg-card">
                Open results <ArrowUpRight className="size-3.5" />
              </Button>
            </Link>
          </div>
        )}
        {!cancelledCentres.length && data.results.latest?.status !== 'scheduled' && (
          <div className="rounded-2xl bg-card border border-border/70 flex flex-wrap px-5 py-3.5 justify-between items-center gap-3">
            <div className="flex items-center gap-2.5 text-sm">
              <span className="size-2 rounded-full bg-emerald-500" />
              <span className="font-medium">Cycle is in steady state.</span>
              <span className="text-muted-foreground text-xs hidden sm:inline">
                {gate?.ok ? 'Publication gate is open.' : gate ? `${gate.blockers.length} publication blocker(s) pending.` : 'Review the latest revisions and allocation runs.'}
              </span>
            </div>
            <Link to="/app/results" className="text-xs font-medium text-primary hover:underline underline-offset-4 inline-flex items-center gap-1">
              Results workspace <ArrowRight className="size-3.5" />
            </Link>
          </div>
        )}
      </div>

      {/* stat cards */}
      <div className="grid mt-6 gap-4 grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4">
        <StatCard
          label="Applications"
          value={fmtNumber(s.applications)}
          icon={<Users className="size-4" />}
          hint={
            <>
              <span className="font-medium text-primary">{fmtNumber(s.allocated)}</span> allocated to a centre shift
            </>
          }
        />
        <StatCard
          label="Fees confirmed"
          value={fmtNumber(s.feesConfirmed)}
          icon={<IndianRupee className="size-4" />}
          tone="success"
          hint={
            <>
              <span className={cn('font-medium', s.feesPending > 0 ? 'text-amber-700' : 'text-primary')}>{fmtNumber(s.feesPending)}</span> awaiting payment
            </>
          }
        />
        <StatCard
          label="Seats allocated"
          value={fmtNumber(s.allocated)}
          icon={<MapPinned className="size-4" />}
          tone="primary"
          hint={
            <>
              <span className="font-medium text-primary">{pct(s.allocated, s.applications)}</span> of applicants · {fmtNumber(data.allocation.capacity)} seats notified
            </>
          }
        />
        <StatCard
          label="Active admit cards"
          value={fmtNumber(s.cardsActive)}
          icon={<IdCard className="size-4" />}
          tone="primary"
          hint={
            <>
              <span className="font-medium text-primary">{fmtNumber(s.cardsInvalid)}</span> old versions invalidated
            </>
          }
        />
      </div>

      <div className="grid mt-6 gap-4 lg:grid-cols-3">
        {/* allocation ledger */}
        <Card className="lg:col-span-2 rounded-2xl">
          <CardHeader
            icon={<MapPinned className="size-4" />}
            title="Centre allocation ledger"
            description="Assigned candidates against sanctioned capacity for the busiest shifts."
            action={
              <Link to="/app/allocation">
                <Button variant="outline" size="sm" className="rounded-lg">
                  Open allocation <ArrowRight className="size-3.5" />
                </Button>
              </Link>
            }
          />
          <CardContent className="pt-1">
            {topCentres.length === 0 ? (
              <EmptyState icon={<MapPinned className="size-5" />} title="No centres configured" description="Seed the demo data to load district centres and shifts." />
            ) : (
              <div className="space-y-4">
                {topCentres.map((c) => {
                  const full = c.status !== 'active' || c.assigned >= c.capacity;
                  return (
                    <div key={c.id} className="flex items-center gap-4">
                      <div className="w-40 sm:w-52 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-muted-foreground">{c.code}</span>
                          <span className="font-medium text-sm truncate">{c.name}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          Shift {c.shiftNo} · {c.district}
                        </div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between text-[11px] mb-1.5">
                          <span className="text-muted-foreground">
                            <span className="text-foreground font-medium tabular">{c.assigned}</span> / {c.capacity} seats
                            {c.accessibleCapacity > 0 && (
                              <span className="hidden sm:inline"> · {c.accessibleAssigned}/{c.accessibleCapacity} accessible</span>
                            )}
                          </span>
                          <span className={cn('tabular font-medium', full && c.status === 'active' ? 'text-amber-700' : 'text-muted-foreground')}>
                            {c.status === 'active' ? pct(c.assigned, c.capacity) : titleCase(c.status)}
                          </span>
                        </div>
                        <Progress
                          value={c.status === 'active' ? c.assigned : 0}
                          max={c.capacity}
                          tone={c.status !== 'active' ? 'danger' : c.assigned >= c.capacity ? 'warning' : 'primary'}
                        />
                      </div>
                      <Badge tone={c.status === 'active' ? 'success' : 'danger'} className="hidden sm:inline-flex">
                        {titleCase(c.status)}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="mt-5 pt-4 border-t border-border/60 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { label: 'Eligible', value: fmtNumber(data.allocation.eligible) },
                { label: 'Allocated', value: fmtNumber(data.allocation.allocated) },
                { label: 'Unallocated', value: fmtNumber(data.allocation.unallocated) },
                { label: 'Active capacity', value: fmtNumber(data.allocation.capacity) },
              ].map((k) => (
                <div key={k.label}>
                  <div className="text-[11px] text-muted-foreground">{k.label}</div>
                  <div className="font-semibold text-lg tracking-tight tabular mt-0.5">{k.value}</div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* quick actions + payment mix */}
        <div className="space-y-4">
          <Card className="rounded-2xl">
            <CardHeader icon={<Zap className="size-4" />} title="Run the cycle" description="Common board operations, one click away." />
            <CardContent className="pt-0 space-y-2">
              <Button
                className="w-full justify-start rounded-xl"
                disabled={!canOps || busy !== null}
                loading={busy === 'alloc'}
                title={!canOps ? 'Requires admin or controller' : undefined}
                onClick={() =>
                  runAction('alloc', async () => {
                    const r = await api.post('/api/allocation/run');
                    return `Allocation ${r.runNo ?? ''} complete — ${r.allocated} allocated, ${r.unallocated} unallocated`;
                  })
                }
              >
                <Play className="size-4" /> Run seat allocation
              </Button>
              <Button
                variant="outline"
                className="w-full justify-start rounded-xl"
                disabled={!canOps || busy !== null}
                loading={busy === 'cards'}
                title={!canOps ? 'Requires admin or controller' : undefined}
                onClick={() =>
                  runAction('cards', async () => {
                    const r = await api.post('/api/admit-cards/generate');
                    return `Admit card batch queued (${r.batchId?.slice(0, 8) ?? 'batch'}…)`;
                  })
                }
              >
                <IdCard className="size-4" /> Generate admit cards in bulk
              </Button>
              <Button
                variant="outline"
                className="w-full justify-start rounded-xl"
                disabled={!canOps || busy !== null}
                loading={busy === 'norm'}
                title={!canOps ? 'Requires admin or controller' : undefined}
                onClick={() =>
                  runAction('norm', async () => {
                    const r = await api.post('/api/admin/scoring/normalise', { reason: 'ops manual normalisation' });
                    return r.version ? `Normalisation v${r.version} computed` : 'No scored sheets to normalise yet';
                  })
                }
              >
                <ScanLine className="size-4" /> Normalise scored sheets
              </Button>
              <Button
                variant="outline"
                className="w-full justify-start rounded-xl"
                disabled={!canOps || busy !== null}
                loading={busy === 'pub'}
                title={!canOps ? 'Requires admin or controller' : undefined}
                onClick={() =>
                  runAction('pub', async () => {
                    const r = await api.post('/api/admin/results/publish-due');
                    const n = Array.isArray(r.results) ? r.results.length : 0;
                    return n ? `${n} scheduled revision(s) published` : 'Nothing due at the current board clock';
                  })
                }
              >
                <Trophy className="size-4" /> Publish due result revisions
              </Button>
              {!canOps && (
                <div className="text-[11px] text-muted-foreground pt-1.5">
                  Your role can view operations; running allocation and publishing requires admin or controller.
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="rounded-2xl">
            <CardHeader
              icon={<IndianRupee className="size-4" />}
              title="Payment mix"
              description="Fee status for every application in this cycle."
              action={
                <Link to="/app/payments" className="text-xs font-medium text-primary hover:underline underline-offset-4">
                  View
                </Link>
              }
            />
            <CardContent className="pt-0">
              <div className="flex h-2.5 rounded-full overflow-hidden bg-muted">
                <div className="bg-emerald-500" style={{ width: `${payTotal ? (data.payments.paid / payTotal) * 100 : 0}%` }} />
                <div className="bg-sky-500" style={{ width: `${payTotal ? (data.payments.waived / payTotal) * 100 : 0}%` }} />
                <div className="bg-amber-400" style={{ width: `${payTotal ? (data.payments.created / payTotal) * 100 : 0}%` }} />
              </div>
              <div className="grid grid-cols-3 gap-2 mt-4">
                {[
                  { label: 'Paid', value: data.payments.paid, dot: 'bg-emerald-500' },
                  { label: 'Waived', value: data.payments.waived, dot: 'bg-sky-500' },
                  { label: 'Pending', value: data.payments.created, dot: 'bg-amber-400' },
                ].map((p) => (
                  <div key={p.label}>
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className={cn('size-1.5 rounded-full', p.dot)} /> {p.label}
                    </div>
                    <div className="font-semibold text-lg tabular mt-0.5">{fmtNumber(p.value)}</div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="grid mt-4 gap-4 lg:grid-cols-3">
        {/* scoring + results */}
        <Card className="rounded-2xl lg:col-span-2">
          <CardHeader
            icon={<ScanLine className="size-4" />}
            title="Evaluation & publication readiness"
            description="Where the answer sheets and result revisions stand right now."
            action={
              <Link to="/app/scoring">
                <Button variant="outline" size="sm" className="rounded-lg">
                  Scoring workspace <ArrowRight className="size-3.5" />
                </Button>
              </Link>
            }
          />
          <CardContent className="pt-0">
            <div className="grid sm:grid-cols-2 gap-5">
              <div>
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="font-medium">Answer sheets</span>
                  <span className="text-muted-foreground tabular">{fmtNumber(data.scoring.sheets.scored)} / {fmtNumber(data.scoring.sheets.total)} scored</span>
                </div>
                <div className="flex h-2.5 rounded-full overflow-hidden bg-muted">
                  {sheetSegments.map((seg) => (
                    <div
                      key={seg.key}
                      className={SHEET_COLORS[seg.key]}
                      style={{ width: `${(seg.n / sheetsTotal) * 100}%` }}
                      title={`${seg.label}: ${seg.n}`}
                    />
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 mt-4">
                  {sheetSegments.map((seg) => (
                    <div key={seg.key} className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <span className={cn('size-2 rounded-sm', SHEET_COLORS[seg.key])} /> {seg.label}
                      </span>
                      <span className="font-medium tabular">{fmtNumber(seg.n)}</span>
                    </div>
                  ))}
                </div>
                {data.scoring.normalisation && (
                  <div className="text-[11px] text-muted-foreground mt-3">
                    Normalisation v{data.scoring.normalisation.version} · overall mean {Number(data.scoring.normalisation.overallMean).toFixed(2)} · σ{' '}
                    {Number(data.scoring.normalisation.overallStddev).toFixed(2)}
                  </div>
                )}
              </div>
              <div>
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="font-medium">Result revisions</span>
                  <Badge tone={gate?.ok ? 'success' : gate ? 'warning' : 'neutral'} dot>
                    {gate ? (gate.ok ? 'Gate open' : `${gate.blockers.length} blocker${gate.blockers.length === 1 ? '' : 's'}`) : 'Gate unknown'}
                  </Badge>
                </div>
                {resultRev ? (
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="size-8 rounded-lg bg-accent text-accent-foreground flex items-center justify-center">
                          <Trophy className="size-4" />
                        </div>
                        <div>
                          <div className="font-medium text-sm">Revision {resultRev.revisionNo}</div>
                          <div className="text-[11px] text-muted-foreground">{resultRev.reason}</div>
                        </div>
                      </div>
                      <Badge tone={statusTone(resultRev.status)}>{titleCase(resultRev.status)}</Badge>
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-3 leading-relaxed">
                      {resultRev.status === 'published'
                        ? `Published ${fmtDateTime(resultRev.publishedAt)} · ${fmtNumber(data.results.latestEntryCount)} candidates in snapshot`
                        : `Announced ${fmtDateTime(resultRev.announcedAt)} · opens ${timeUntil(resultRev.announcedAt)}`}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">No result revision yet.</div>
                )}
                {gate && !gate.ok && (
                  <ul className="mt-3 space-y-1.5">
                    {gate.blockers.slice(0, 3).map((b) => (
                      <li key={b} className="text-[11px] text-amber-800 flex items-start gap-1.5">
                        <span className="mt-1.5 size-1 rounded-full bg-amber-500 shrink-0" /> {b}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-3">
                  <span>{data.results.published} published · {data.results.scheduled} scheduled</span>
                  <Link to="/app/results" className="text-primary font-medium hover:underline underline-offset-4">
                    Revisions →
                  </Link>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* outbox */}
        <Card className="rounded-2xl">
          <CardHeader
            icon={<GitBranch className="size-4" />}
            title="Domain event outbox"
            description="Transactional events waiting to reach consumers."
            action={
              <Badge tone={(outbox?.counts.unpublished ?? 0) > 0 ? 'warning' : 'success'}>
                {fmtNumber(outbox?.counts.unpublished ?? 0)} unpublished
              </Badge>
            }
          />
          <CardContent className="pt-0">
            <div className="flex items-end justify-between gap-3">
              <div>
                <div className="font-semibold text-2xl tracking-tight tabular">{fmtNumber(outbox?.counts.total ?? 0)}</div>
                <div className="text-[11px] text-muted-foreground">events recorded in total</div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
                loading={busy === 'flush'}
                disabled={busy !== null || (outbox?.counts.unpublished ?? 0) === 0}
                onClick={() =>
                  runAction('flush', async () => {
                    const r = await api.post('/api/admin/outbox/flush');
                    return `Flushed ${r.published ?? 0} event(s) to the broker`;
                  })
                }
              >
                <Send className="size-3.5" /> Flush outbox
              </Button>
            </div>
            <div className="mt-3 divide-y divide-border/50">
              {(outbox?.events ?? []).slice(0, 5).map((ev) => (
                <div key={ev.id} className="py-2 flex items-center gap-2.5 text-xs">
                  <span className={cn('size-1.5 rounded-full shrink-0', ev.published_at ? 'bg-emerald-500' : 'bg-amber-500')} />
                  <span className="font-mono text-[11px] truncate flex-1">{ev.event_type}</span>
                  <span className="text-[10px] text-muted-foreground tabular shrink-0">{timeAgo(ev.created_at)}</span>
                </div>
              ))}
              {(!outbox || outbox.events.length === 0) && <div className="py-4 text-xs text-muted-foreground">No events recorded yet.</div>}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid mt-4 gap-4 lg:grid-cols-3">
        {/* board clock */}
        <Card className="rounded-2xl">
          <CardHeader
            icon={<Clock3 className="size-4" />}
            title="Board clock"
            description="Move the board clock to test scheduled publication and vendor retries."
          />
          <CardContent className="pt-0">
            <div className="rounded-xl border border-border/70 bg-muted/40 px-4 py-3.5">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Current board time</div>
              <div className="font-mono text-lg font-medium mt-1 tabular">{clock ? new Date(clock.now).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' }) : '—'}</div>
              <div className="mt-2">
                <Badge tone={fixed ? 'warning' : 'neutral'}>{fixed ? 'Pinned by simulator' : 'Following real time'}</Badge>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 mt-3">
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
                disabled={!canOps}
                onClick={() => runAction('clock1h', async () => {
                  const now = new Date(clock?.now ?? Date.now()).getTime() + 60 * 60 * 1000;
                  await api.post('/api/admin/clock', { now: new Date(now).toISOString() });
                  return 'Board clock moved forward 1 hour';
                })}
              >
                +1 hour
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
                disabled={!canOps}
                onClick={() => runAction('clock1d', async () => {
                  const now = new Date(clock?.now ?? Date.now()).getTime() + 24 * 60 * 60 * 1000;
                  await api.post('/api/admin/clock', { now: new Date(now).toISOString() });
                  return 'Board clock moved forward 1 day';
                })}
              >
                +1 day
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
                disabled={!canOps || busy !== null}
                loading={busy === 'clockReset'}
                onClick={() => runAction('clockReset', async () => {
                  await api.post('/api/admin/clock', { now: null });
                  return 'Board clock reset to real time';
                })}
              >
                Reset to real time
              </Button>
            </div>
            {canOps && (
              <div className="flex flex-wrap gap-2 mt-3">
                <input
                  type="datetime-local"
                  value={customTime}
                  onChange={(e) => setCustomTime(e.target.value)}
                  className="h-8 flex-1 min-w-[11rem] rounded-lg border border-input bg-card px-2.5 text-xs focus-ring"
                />
                <Button
                  size="sm"
                  className="rounded-lg"
                  disabled={!customTime || busy !== null}
                  onClick={() =>
                    runAction('clockSet', async () => {
                      const d = new Date(customTime);
                      if (Number.isNaN(d.getTime())) throw new Error('Pick a valid date and time');
                      await api.post('/api/admin/clock', { now: d.toISOString() });
                      return `Board clock set to ${fmtDateTime(d)}`;
                    })
                  }
                >
                  Pin clock
                </Button>
              </div>
            )}
            {!canOps && <div className="text-[11px] text-muted-foreground mt-3">Clock controls require admin or controller.</div>}
          </CardContent>
        </Card>

        {/* recent audit */}
        <Card className="rounded-2xl lg:col-span-2">
          <CardHeader
            icon={<History className="size-4" />}
            title="Recent audit activity"
            description="Every operation records who did what, against which entity, under one trace."
            action={
              <Link to="/app/event-log" className="text-xs font-medium text-primary hover:underline underline-offset-4 inline-flex items-center gap-1">
                Full event log <ArrowRight className="size-3.5" />
              </Link>
            }
          />
          <CardContent className="pt-0">
            {(!audit || audit.entries.length === 0) && <EmptyState icon={<Database className="size-5" />} title="No audit entries yet" description="Actions you take in the workspace will appear here." className="py-8" />}
            <div className="divide-y divide-border/50">
              {(audit?.entries ?? []).slice(0, 7).map((a) => (
                <div key={a.id} className="py-2.5 flex items-center gap-3 text-xs">
                  <div className="size-7 rounded-lg bg-muted text-muted-foreground flex items-center justify-center shrink-0">
                    {a.action.includes('allocation') ? <MapPinned className="size-3.5" /> : a.action.includes('result') ? <Trophy className="size-3.5" /> : a.action.includes('applicant') ? <Users className="size-3.5" /> : a.action.includes('admit') ? <IdCard className="size-3.5" /> : <Activity className="size-3.5" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{titleCase(a.action)}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {a.actor} · {a.entity}
                      {a.entity_id ? ` ${a.entity_id.slice(0, 8)}…` : ''}
                    </div>
                  </div>
                  <span className="text-[11px] text-muted-foreground tabular shrink-0">{timeAgo(a.created_at)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { to: '/app/results', icon: Trophy, title: 'Results & revisions', body: `${data.results.total} revision(s) on record` },
          { to: '/app/admit-cards', icon: IdCard, title: 'Admit card batches', body: data.admission.latestBatch ? `Latest batch ${titleCase(data.admission.latestBatch.status)}` : 'No batch generated yet' },
          { to: '/app/notifications', icon: Send, title: 'Candidate notifications', body: `${fmtNumber(data.notifications.delivered)} delivered · ${fmtNumber(data.notifications.queued)} queued` },
          { to: '/app/departments', icon: Layers, title: 'Department webhooks', body: 'Signed deliveries with retry & outage handling' },
        ].map((q) => (
          <Link key={q.to} to={q.to} className="group rounded-2xl border border-border/70 bg-card p-4 flex items-center gap-3 hover:border-primary/25 hover:shadow-soft transition-all">
            <div className="size-9 rounded-xl bg-muted text-muted-foreground flex items-center justify-center shrink-0 group-hover:bg-accent group-hover:text-accent-foreground transition-colors">
              <q.icon className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{q.title}</div>
              <div className="text-[11px] text-muted-foreground truncate mt-0.5">{q.body}</div>
            </div>
            <ArrowUpRight className="size-4 text-muted-foreground/70 shrink-0" />
          </Link>
        ))}
      </div>
    </AppPage>
  );
}
