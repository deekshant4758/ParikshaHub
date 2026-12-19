import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Accessibility,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleSlash2,
  Clock3,
  Hash,
  Layers,
  MapPin,
  MapPinned,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Users,
} from 'lucide-react';
import { api } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, pct, statusTone, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  Tabs,
  useToast,
} from '../components/ui';

interface Shift {
  id: string;
  code: string;
  name: string;
  district: string;
  shiftNo: number;
  examDate: string;
  capacity: number;
  accessibleCapacity: number;
  status: string;
  assigned: number;
  accessibleAssigned: number;
  available: number;
}

interface AllocationOverview {
  eligible: number;
  allocated: number;
  unallocated: number;
  capacity: number;
  centres: Shift[];
}

interface RunSummary {
  eligible: number;
  allocated: number;
  unallocated: number;
  accessibleCandidates: number;
  accessibleAllocated: number;
  byPreference: { '1': number; '2': number; '3': number; fallback: number };
  overCapacity: number;
  [k: string]: unknown;
}

interface LatestRun {
  id: string;
  runNo: string;
  inputHash: string;
  status: string;
  summary: RunSummary | Record<string, never>;
  createdAt: string;
  completedAt: string | null;
}

interface OverviewResponse {
  overview: AllocationOverview;
  latestRun: LatestRun | null;
}

interface CancelResult {
  cancelled: boolean;
  alreadyCancelled?: boolean;
  affected: number;
  reassigned: number;
  unassigned: number;
}

interface CentreGroup {
  code: string;
  name: string;
  district: string;
  shifts: Shift[];
  active: boolean;
  assigned: number;
  capacity: number;
  accessibleCapacity: number;
  accessibleAssigned: number;
}

type FilterKey = 'all' | 'active' | 'cancelled' | 'attention';

export default function Allocation() {
  const { user } = useAuth();
  const toast = useToast();
  const canRun = can.ops(user?.role);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [search, setSearch] = useState('');
  const [cancelTarget, setCancelTarget] = useState<CentreGroup | null>(null);
  const [lastAction, setLastAction] = useState<{ kind: 'run' | 'cancel'; text: string; details?: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.get<OverviewResponse>('/api/allocation/overview'));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo<CentreGroup[]>(() => {
    if (!data) return [];
    const map = new Map<string, CentreGroup>();
    for (const s of data.overview.centres) {
      const g = map.get(s.code) ?? {
        code: s.code,
        name: s.name,
        district: s.district,
        shifts: [],
        active: false,
        assigned: 0,
        capacity: 0,
        accessibleCapacity: 0,
        accessibleAssigned: 0,
      };
      g.shifts.push(s);
      if (s.status === 'active') {
        g.active = true;
        g.assigned += s.assigned;
        g.capacity += s.capacity;
        g.accessibleCapacity += s.accessibleCapacity;
        g.accessibleAssigned += s.accessibleAssigned;
      }
      map.set(s.code, g);
    }
    return [...map.values()]
      .map((g) => ({ ...g, shifts: [...g.shifts].sort((a, b) => a.shiftNo - b.shiftNo) }))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.code.localeCompare(b.code));
  }, [data]);

  const counts = useMemo(() => {
    const active = groups.filter((g) => g.active);
    return {
      all: groups.length,
      active: active.length,
      cancelled: groups.length - active.length,
      attention: active.filter((g) => g.assigned >= g.capacity || (g.accessibleCapacity > 0 && g.accessibleAssigned >= g.accessibleCapacity)).length,
    };
  }, [groups]);

  const visibleGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter((g) => {
      if (filter === 'active' && !g.active) return false;
      if (filter === 'cancelled' && g.active) return false;
      if (filter === 'attention') {
        if (!g.active) return false;
        const full = g.assigned >= g.capacity || (g.accessibleCapacity > 0 && g.accessibleAssigned >= g.accessibleCapacity);
        if (!full) return false;
      }
      if (!q) return true;
      return `${g.code} ${g.name} ${g.district}`.toLowerCase().includes(q);
    });
  }, [groups, filter, search]);

  async function runAllocation() {
    setBusy('run');
    try {
      const r = await api.post('/api/allocation/run');
      const msg = r.reused
        ? `Identical inputs — reused run ${r.runNo ?? 'from history'} without moving any seats`
        : `Allocation ${r.runNo ?? ''} complete: ${fmtNumber(r.allocated ?? 0)} allocated, ${fmtNumber(r.unallocated ?? 0)} unallocated`;
      toast.success(r.reused ? 'Allocation reused' : 'Allocation complete', msg);
      setLastAction({
        kind: 'run',
        text: msg,
        details: `Accessible seats ${r.accessibleAllocated ?? 0}/${r.accessibleCandidates ?? 0} · over capacity ${r.overCapacity ?? 0}`,
      });
      await load();
    } catch (e) {
      toast.error('Allocation failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return;
    setBusy('cancel');
    try {
      const r = await api.post<CancelResult>('/api/allocation/cancel', { centreCode: cancelTarget.code });
      if (r.alreadyCancelled || !r.cancelled) {
        toast.info('Centre already cancelled', `${cancelTarget.code} had no active shifts.`);
      } else {
        const msg = `${cancelTarget.code} cancelled — ${r.affected} candidate(s) affected: ${r.reassigned} reassigned, ${r.unassigned} unassigned`;
        toast.success('Centre cancelled', msg);
        setLastAction({
          kind: 'cancel',
          text: msg,
          details: 'Moved candidates keep their seat type where possible; old admit cards invalidate and new cards queue in the urgent lane.',
        });
      }
      setCancelTarget(null);
      await load();
    } catch (e) {
      toast.error('Could not cancel centre', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) {
    return (
      <AppPage>
        <div className="space-y-6">
          <Skeleton className="h-20 w-full max-w-xl" />
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}
          </div>
          <Skeleton className="h-44 rounded-2xl" />
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
            {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}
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

  const ov = data.overview;
  const run = data.latestRun;
  const summary = (run?.summary ?? null) as RunSummary | null;
  const hasSummary = Boolean(summary && typeof summary.eligible === 'number');
  const activeGroups = groups.filter((g) => g.active);
  const accCap = activeGroups.reduce((n, g) => n + g.accessibleCapacity, 0);
  const accAssigned = activeGroups.reduce((n, g) => n + g.accessibleAssigned, 0);
  const highlight = cancelTarget ? groups.find((g) => g.code === cancelTarget.code) ?? cancelTarget : null;

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <MapPinned className="size-4" /> Centres & capacity
          </>
        }
        title="Seat allocation"
        description="Preference-first, capacity-safe placement. Re-running on the same input reuses the stored run instead of moving seats."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => void load()} disabled={loading || busy !== null}>
              <RefreshCw className={cn('size-4', loading && 'animate-spin')} /> Refresh
            </Button>
            <Button className="rounded-xl" onClick={() => void runAllocation()} loading={busy === 'run'} disabled={!canRun || busy !== null} title={!canRun ? 'Requires admin or controller' : undefined}>
              <Play className="size-4" /> Run allocation
            </Button>
          </>
        }
      />

      {!canRun && (
        <div className="mt-5 rounded-xl border border-border/70 bg-muted/40 px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
          <ShieldAlert className="size-4 shrink-0" /> You have read-only access to allocation. Running allocation or cancelling a centre requires admin or controller.
        </div>
      )}

      <div className="grid mt-6 gap-4 grid-cols-2 xl:grid-cols-4">
        <StatCard label="Eligible candidates" value={fmtNumber(ov.eligible)} icon={<Users className="size-4" />} hint="Applications in the current cycle" />
        <StatCard label="Allocated" value={fmtNumber(ov.allocated)} icon={<CheckCircle2 className="size-4" />} tone="success" hint={<><span className="font-medium text-emerald-700">{pct(ov.allocated, Math.max(1, ov.eligible))}</span> of eligible candidates</>} />
        <StatCard label="Unallocated" value={fmtNumber(ov.unallocated)} icon={<CircleSlash2 className="size-4" />} tone={ov.unallocated > 0 ? 'warning' : 'default'} hint={ov.unallocated > 0 ? 'Waitlist or no seat within preferences' : 'Every eligible candidate has a seat'} />
        <StatCard label="Active capacity" value={fmtNumber(ov.capacity)} icon={<MapPinned className="size-4" />} tone="primary" hint={<>{accAssigned}/{accCap} accessible seats used</>} />
      </div>

      {lastAction && (
        <div className={cn('mt-6 rounded-2xl border px-5 py-4 flex flex-wrap items-start justify-between gap-4 animate-fade-up', lastAction.kind === 'cancel' ? 'border-amber-200 bg-amber-50/70' : 'border-emerald-200 bg-emerald-50/60')}>
          <div className="flex items-start gap-3">
            <div className={cn('size-9 rounded-xl flex items-center justify-center shrink-0', lastAction.kind === 'cancel' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700')}>
              {lastAction.kind === 'cancel' ? <AlertTriangle className="size-4" /> : <Sparkles className="size-4" />}
            </div>
            <div>
              <div className="font-semibold text-sm">{lastAction.kind === 'cancel' ? 'Centre cancellation processed' : 'Allocation run recorded'}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{lastAction.text}</div>
              {lastAction.details && <div className="text-[11px] text-muted-foreground mt-1">{lastAction.details}</div>}
            </div>
          </div>
          <button type="button" className="text-xs font-medium text-muted-foreground hover:text-foreground" onClick={() => setLastAction(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* latest run */}
      <Card className="mt-6 rounded-2xl">
        <CardContent className="p-5">
          {run ? (
            <div className="grid lg:grid-cols-[1.15fr_1fr_1fr] gap-6">
              <div>
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                  <Hash className="size-3.5" /> Latest allocation run
                </div>
                <div className="flex flex-wrap items-center gap-2.5 mt-2">
                  <span className="font-mono font-semibold text-lg tracking-tight">{run.runNo}</span>
                  <Badge tone={statusTone(run.status)} dot>{titleCase(run.status)}</Badge>
                </div>
                <div className="text-xs text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="inline-flex items-center gap-1"><Clock3 className="size-3.5" /> {fmtDateTime(run.completedAt ?? run.createdAt)}</span>
                  <span className="font-mono text-[10px] text-muted-foreground/80" title={run.inputHash}>hash {run.inputHash ? `${run.inputHash.slice(0, 16)}…` : '—'}</span>
                </div>
                <div className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
                  Re-running with identical candidate and capacity data reuses this run and returns the same seat assignments.
                </div>
              </div>

              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Preference outcome</div>
                {hasSummary ? (
                  <>
                    <div className="flex h-2.5 rounded-full overflow-hidden bg-muted mt-3">
                      <div className="bg-primary" style={{ width: `${(summary!['byPreference']['1'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                      <div className="bg-sky-500" style={{ width: `${(summary!['byPreference']['2'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                      <div className="bg-sky-300" style={{ width: `${(summary!['byPreference']['3'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                      <div className="bg-amber-300" style={{ width: `${(summary!.byPreference.fallback / Math.max(1, summary!.allocated)) * 100}%` }} />
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 mt-3 text-xs">
                      {[
                        { label: '1st preference', value: summary!['byPreference']['1'], dot: 'bg-primary' },
                        { label: '2nd preference', value: summary!['byPreference']['2'], dot: 'bg-sky-500' },
                        { label: '3rd preference', value: summary!['byPreference']['3'], dot: 'bg-sky-300' },
                        { label: 'Fallback / any', value: summary!.byPreference.fallback, dot: 'bg-amber-300' },
                      ].map((p) => (
                        <div key={p.label} className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-muted-foreground"><span className={cn('size-2 rounded-full', p.dot)} /> {p.label}</span>
                          <span className="font-medium tabular">{fmtNumber(p.value)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-muted-foreground mt-3">No summary recorded for this run.</div>
                )}
              </div>

              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Accessibility & guardrails</div>
                <div className="mt-3 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5 text-muted-foreground"><Accessibility className="size-3.5" /> Accessible candidates placed</span>
                    <span className="font-medium tabular">{hasSummary ? `${summary!.accessibleAllocated} / ${summary!.accessibleCandidates}` : '—'}</span>
                  </div>
                  <Progress value={hasSummary ? summary!.accessibleAllocated : 0} max={Math.max(1, hasSummary ? summary!.accessibleCandidates : 1)} tone="primary" />
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="text-muted-foreground">Centres over capacity</span>
                    <Badge tone={hasSummary && summary!.overCapacity > 0 ? 'danger' : 'success'}>{hasSummary ? summary!.overCapacity : '—'}</Badge>
                  </div>
                  <div className="text-[11px] text-muted-foreground leading-relaxed">
                    Accessible seats are reserved first. No active centre shift ever exceeds its sanctioned capacity.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState icon={<Layers className="size-5" />} title="No allocation run yet" description="Run allocation to place eligible candidates into centre shifts by preference." action={canRun ? <Button size="sm" onClick={() => void runAllocation()} loading={busy === 'run'}><Play className="size-3.5" /> Run allocation</Button> : undefined} />
          )}
        </CardContent>
      </Card>

      {/* centre grid toolbar */}
      <div className="mt-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-semibold text-xl tracking-tight">Centres & shifts</h2>
          <p className="text-sm text-muted-foreground mt-1">Cancelling a centre cancels all of its active shifts; only its candidates are reassigned.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code, centre or district…" className="pl-9 h-9 w-64 rounded-xl text-xs" />
          </div>
          <Tabs
            value={filter}
            onChange={(v) => setFilter(v as FilterKey)}
            tabs={[
              { value: 'all', label: 'All', count: counts.all },
              { value: 'active', label: 'Active', count: counts.active },
              { value: 'attention', label: 'Full / tight', count: counts.attention },
              { value: 'cancelled', label: 'Cancelled', count: counts.cancelled },
            ]}
          />
        </div>
      </div>

      {visibleGroups.length === 0 ? (
        <Card className="mt-4 rounded-2xl">
          <EmptyState icon={<MapPinned className="size-5" />} title="No centres match this view" description="Try a different filter or clear the search." action={<Button variant="outline" size="sm" onClick={() => { setFilter('all'); setSearch(''); }}>Clear filters</Button>} />
        </Card>
      ) : (
        <div className="grid mt-4 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visibleGroups.map((g) => {
            const fill = g.capacity ? Math.round((g.assigned / g.capacity) * 100) : 0;
            const full = g.active && g.assigned >= g.capacity;
            const accFull = g.active && g.accessibleCapacity > 0 && g.accessibleAssigned >= g.accessibleCapacity;
            return (
              <Card key={g.code} className={cn('rounded-2xl flex flex-col transition-shadow hover:shadow-soft', !g.active && 'bg-muted/30')}>
                <CardContent className="p-5 flex-1 flex flex-col">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={cn('size-10 rounded-xl flex items-center justify-center shrink-0', g.active ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground')}>
                        <MapPin className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-muted-foreground">{g.code}</span>
                          <Badge tone={g.active ? 'success' : 'danger'} dot>{g.active ? 'Active' : 'Cancelled'}</Badge>
                        </div>
                        <div className="font-semibold text-base tracking-tight truncate mt-1">{g.name}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{g.district} district</div>
                      </div>
                    </div>
                  </div>

                  {g.active ? (
                    <>
                      <div className="mt-5">
                        <div className="flex items-baseline justify-between gap-2 mb-2">
                          <div className="text-sm">
                            <span className="font-semibold text-xl tracking-tight tabular">{g.assigned}</span>
                            <span className="text-muted-foreground"> / {g.capacity} seats filled</span>
                          </div>
                          <span className={cn('font-semibold text-sm tabular', fill >= 100 ? 'text-amber-700' : 'text-foreground')}>{pct(g.assigned, Math.max(1, g.capacity))}</span>
                        </div>
                        <Progress value={g.assigned} max={Math.max(1, g.capacity)} tone={fill >= 100 ? 'warning' : 'primary'} className="h-2" />
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground mt-2">
                          <span>{g.capacity - g.assigned} seat(s) available</span>
                          <span className={cn(accFull && 'text-amber-700 font-medium')}>
                            Accessible {g.accessibleAssigned}/{g.accessibleCapacity}
                          </span>
                        </div>
                      </div>

                      <div className="mt-4 rounded-xl border border-border/70 bg-background/50 divide-y divide-border/50">
                        {g.shifts.map((s) => (
                          <div key={s.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10px] text-muted-foreground">S{s.shiftNo}</span>
                              <span className="font-medium">Shift {s.shiftNo}</span>
                              <span className="text-muted-foreground hidden sm:inline">· {s.examDate}</span>
                            </div>
                            <span className="tabular">
                              <span className="font-medium">{s.assigned}</span>
                              <span className="text-muted-foreground"> / {s.capacity}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="mt-5 rounded-xl border border-dashed border-border bg-card/60 px-4 py-5 text-center flex-1 flex flex-col items-center justify-center">
                      <CircleSlash2 className="size-5 text-muted-foreground/70" />
                      <div className="font-medium text-sm mt-2">Centre cancelled</div>
                      <div className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                        All {g.shifts.length} shift(s) closed. Previously assigned candidates were reassigned to other active centres or marked unallocated.
                      </div>
                    </div>
                  )}

                  <div className="mt-auto pt-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>{g.shifts.length} shift{g.shifts.length === 1 ? '' : 's'}</span>
                      {g.active && full && <Badge tone="warning" className="ml-1">At capacity</Badge>}
                      {g.active && accFull && <Badge tone="warning" className="ml-1">Accessible full</Badge>}
                    </div>
                    {g.active && canRun && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-lg text-destructive border-destructive/25 hover:bg-destructive/5 hover:border-destructive/40"
                        onClick={() => setCancelTarget(g)}
                        disabled={busy !== null}
                      >
                        <CircleSlash2 className="size-3.5" /> Cancel centre
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={cancelTarget !== null}
        onClose={() => { if (busy !== 'cancel') setCancelTarget(null); }}
        title={highlight ? `Cancel centre ${highlight.code}?` : 'Cancel centre?'}
        description="This is an operational change, not a delete. The centre stops accepting candidates and its active shifts are closed."
        size="md"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setCancelTarget(null)} disabled={busy === 'cancel'}>
              Keep centre active
            </Button>
            <Button variant="destructive" className="rounded-xl" loading={busy === 'cancel'} onClick={() => void confirmCancel()}>
              <CircleSlash2 className="size-4" /> Cancel centre & reassign
            </Button>
          </>
        }
      >
        {highlight && (
          <div className="space-y-4">
            <div className="rounded-xl border border-border/70 bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium">{highlight.name}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">{highlight.code} · {highlight.district} district</div>
                </div>
                <Badge tone="success" dot>{highlight.shifts.length} active shift(s)</Badge>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-border/70 p-3">
                <div className="text-[11px] text-muted-foreground">Affected candidates</div>
                <div className="font-semibold text-xl tabular mt-0.5">{fmtNumber(highlight.assigned)}</div>
              </div>
              <div className="rounded-xl border border-border/70 p-3">
                <div className="text-[11px] text-muted-foreground">Seats released</div>
                <div className="font-semibold text-xl tabular mt-0.5">{fmtNumber(highlight.capacity)}</div>
              </div>
              <div className="rounded-xl border border-border/70 p-3">
                <div className="text-[11px] text-muted-foreground">Accessible used</div>
                <div className="font-semibold text-xl tabular mt-0.5">{highlight.accessibleAssigned}/{highlight.accessibleCapacity}</div>
              </div>
            </div>
            <div>
              <div className="text-xs font-medium mb-2">What happens next</div>
              <ul className="space-y-2 text-xs text-muted-foreground">
                {[
                  'All active shifts at this centre are cancelled together.',
                  'Only candidates currently assigned here are considered for reassignment, in application-time order and preference order.',
                  'Accessible candidates are placed in accessible seats first; if no seat is found they are reported as unallocated.',
                  'Unaffected candidates stay exactly where they are. Every moved candidate gets a reissued admit card and a notification.',
                ].map((t) => (
                  <li key={t} className="flex items-start gap-2">
                    <ArrowRight className="size-3.5 text-primary mt-0.5 shrink-0" /> {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> Existing admit cards for moved candidates become invalid immediately and new cards are generated ahead of bulk batches.
            </div>
          </div>
        )}
      </Modal>
    </AppPage>
  );
}
