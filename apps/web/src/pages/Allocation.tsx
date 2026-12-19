import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Accessibility,
  ArrowRight,
  CheckCircle2,
  CircleSlash2,
  Clock3,
  MapPin,
  MapPinned,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  TriangleAlert,
  Users,
  X,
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
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  Td,
  Th,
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

type FilterKey = 'all' | 'active' | 'attention' | 'cancelled';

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
  const [capTarget, setCapTarget] = useState<CentreGroup | null>(null);
  const [capDraft, setCapDraft] = useState<Record<string, { capacity: string; accessibleCapacity: string }>>({});
  const [lastAction, setLastAction] = useState<{ kind: 'run' | 'cancel' | 'capacity'; text: string; details?: string } | null>(null);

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

  const activeGroups = useMemo(() => groups.filter((g) => g.active), [groups]);
  const cancelledGroups = useMemo(() => groups.filter((g) => !g.active), [groups]);

  const districtRows = useMemo(() => {
    const map = new Map<string, { district: string; assigned: number; capacity: number; shifts: number }>();
    for (const g of activeGroups) {
      const e = map.get(g.district) ?? { district: g.district, assigned: 0, capacity: 0, shifts: 0 };
      e.assigned += g.assigned;
      e.capacity += g.capacity;
      e.shifts += g.shifts.length;
      map.set(g.district, e);
    }
    return [...map.values()]
      .map((d) => ({ ...d, pct: d.capacity ? Math.round((d.assigned / d.capacity) * 100) : 0 }))
      .sort((a, b) => b.pct - a.pct || a.district.localeCompare(b.district));
  }, [activeGroups]);

  async function runAllocation() {
    setBusy('run');
    try {
      const r = await api.post('/api/allocation/run');
      const msg = r.reused
        ? 'Nothing changed since the last run, so existing seats were kept.'
        : `Allocation complete: ${fmtNumber(r.allocated ?? 0)} placed, ${fmtNumber(r.unallocated ?? 0)} still waiting.`;
      toast.success(r.reused ? 'No changes needed' : 'Allocation complete', msg);
      setLastAction({
        kind: 'run',
        text: msg,
        details: `Accessible seats placed ${r.accessibleAllocated ?? 0}/${r.accessibleCandidates ?? 0} · ${r.overCapacity ? `${r.overCapacity} shift(s) over capacity` : 'every shift within capacity'}`,
      });
      await load();
    } catch (e) {
      toast.error('Allocation failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function openCapacity(g: CentreGroup) {
    const draft: Record<string, { capacity: string; accessibleCapacity: string }> = {};
    for (const s of g.shifts) {
      if (s.status === 'active') {
        draft[s.id] = { capacity: String(s.capacity), accessibleCapacity: String(s.accessibleCapacity) };
      }
    }
    setCapDraft(draft);
    setCapTarget(g);
  }

  async function saveCapacity() {
    if (!capTarget) return;
    const changes: Array<{ shift: Shift; capacity: number; accessibleCapacity: number }> = [];
    for (const s of capTarget.shifts) {
      if (s.status !== 'active') continue;
      const d = capDraft[s.id];
      if (!d) continue;
      const capacity = Number(d.capacity);
      const accessibleCapacity = Number(d.accessibleCapacity);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity < s.assigned) {
        toast.error('Check total seats', `Shift ${s.shiftNo} already has ${s.assigned} seats filled, so total seats cannot be lower than ${Math.max(1, s.assigned)}.`);
        return;
      }
      if (!Number.isInteger(accessibleCapacity) || accessibleCapacity < s.accessibleAssigned || accessibleCapacity > capacity) {
        toast.error('Check accessible seats', `Shift ${s.shiftNo} has ${s.accessibleAssigned} accessible seats filled and cannot exceed total seats.`);
        return;
      }
      if (capacity - accessibleCapacity < s.assigned - s.accessibleAssigned) {
        toast.error('Check general seats', `Shift ${s.shiftNo} needs room for the general seats already filled.`);
        return;
      }
      if (capacity !== s.capacity || accessibleCapacity !== s.accessibleCapacity) {
        changes.push({ shift: s, capacity, accessibleCapacity });
      }
    }
    if (changes.length === 0) {
      toast.info('No changes', 'Update a seat count before saving.');
      return;
    }
    setBusy('capacity');
    try {
      for (const c of changes) {
        await api.post(`/api/allocation/shifts/${c.shift.id}/capacity`, {
          capacity: c.capacity,
          accessibleCapacity: c.accessibleCapacity,
        });
      }
      setCapTarget(null);
      toast.success('Seats updated', 'Run allocation again to place candidates who are waiting for a seat.');
      setLastAction({
        kind: 'capacity',
        text: `${capTarget.code} updated for ${changes.length} shift${changes.length === 1 ? '' : 's'}.`,
        details: 'Run allocation again to use the new seats.',
      });
      await load();
    } catch (e) {
      toast.error('Could not update seats', e instanceof Error ? e.message : String(e));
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
          details: 'Moved candidates keep their seat type where possible. Their old admit cards stop working and replacement cards are created automatically.',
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
        <div className="space-y-5">
          <Skeleton className="h-16 w-full max-w-xl" />
          <div className="grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[112px] rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-[52px] rounded-xl" />
          <div className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
            <Skeleton className="h-[300px] rounded-xl" />
            <Skeleton className="h-[300px] rounded-xl" />
          </div>
          <Skeleton className="h-[360px] rounded-xl" />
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
  const accCap = activeGroups.reduce((n, g) => n + g.accessibleCapacity, 0);
  const accAssigned = activeGroups.reduce((n, g) => n + g.accessibleAssigned, 0);
  const activeShiftCount = activeGroups.reduce((n, g) => n + g.shifts.length, 0);
  const highlight = cancelTarget ? groups.find((g) => g.code === cancelTarget.code) ?? cancelTarget : null;

  const fillPct = pct(ov.allocated, Math.max(1, ov.capacity));
  const eligiblePct = pct(ov.allocated, Math.max(1, ov.eligible));

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <MapPinned className="size-3.5" /> Centres &amp; capacity
          </>
        }
        title="Seat allocation"
        description="Places candidates in their preferred centre district, with accessible seats reserved first."
        actions={
          <>
            <Button variant="outline" onClick={() => void load()} disabled={loading || busy !== null}>
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} /> Refresh
            </Button>
            <Button
              onClick={() => void runAllocation()}
              loading={busy === 'run'}
              disabled={!canRun || busy !== null}
              title={!canRun ? 'Requires admin or controller' : undefined}
            >
              <Play className="size-3.5" /> Run allocation
            </Button>
          </>
        }
      />

      {!canRun && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-[#fafbfc] px-4 py-2.5 text-xs text-muted-foreground">
          <ShieldAlert className="size-3.5 shrink-0" /> You have read-only access to seat allocation. Changing seats or running allocation requires an administrator or exam controller.
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Eligible candidates"
          value={fmtNumber(ov.eligible)}
          icon={<Users />}
          tone="primary"
          hint="Fees confirmed and ready to place"
        />
        <StatCard
          label="Seats allocated"
          value={fmtNumber(ov.allocated)}
          icon={<CheckCircle2 />}
          tone="success"
          hint={
            <>
              <span className="font-medium text-slate-700">{eligiblePct}</span> of eligible candidates ·{' '}
              <span className="font-medium text-slate-700">{fillPct}</span> of {fmtNumber(ov.capacity)} seats
            </>
          }
        />
        <StatCard
          label="Unallocated"
          value={fmtNumber(ov.unallocated)}
          icon={<TriangleAlert />}
          tone={ov.unallocated > 0 ? 'warning' : 'default'}
          hint={ov.unallocated > 0 ? 'All seats in their preferred districts are full' : 'Every fee-paid candidate has a seat'}
        />
      </div>

      {/* Alert line */}
      <div className="mt-4 space-y-3">
        {cancelledGroups.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600">
                <TriangleAlert className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900">
                  {cancelledGroups.map((c) => c.code).join(', ')} closed — {fmtNumber(ov.unallocated)} candidates still waiting
                </div>
                <div className="mt-0.5 text-xs leading-5 text-slate-600">
                  Affected candidates were moved where capacity allowed. Add seats and run allocation again to place anyone still waiting.
                </div>
              </div>
            </div>
            {canRun && (
              <Button variant="outline" size="sm" className="shrink-0 bg-white" onClick={() => void runAllocation()} loading={busy === 'run'} disabled={busy !== null}>
                <Play className="size-3" /> Re-run allocation
              </Button>
            )}
          </div>
        ) : ov.unallocated > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <TriangleAlert className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900">{fmtNumber(ov.unallocated)} candidates are waiting for a seat</div>
                <div className="mt-0.5 text-xs leading-5 text-slate-600">
                  All seats in their preferred districts are full. Add seats to a centre below and run allocation again.
                </div>
              </div>
            </div>
            <a href="#centres" className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline">
              Review centres <ArrowRight className="size-3.5" />
            </a>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
              <div className="text-[13px] text-slate-700">
                <span className="font-semibold text-slate-900">Every fee-paid candidate has a seat.</span> No centre is closed and no shift is over capacity.
              </div>
            </div>
            <span className="text-[11px] text-muted-foreground">{activeGroups.length} active centres · {activeShiftCount} shifts</span>
          </div>
        )}
      </div>

      {lastAction && (
        <div
          className={cn(
            'mt-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border px-4 py-3 animate-fade-up',
            lastAction.kind === 'cancel' ? 'border-amber-200 bg-amber-50/60' : 'border-emerald-200 bg-emerald-50/60',
          )}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            {lastAction.kind === 'cancel' ? (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-700" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">
                {lastAction.kind === 'cancel' ? 'Centre closed' : lastAction.kind === 'capacity' ? 'Centre seats updated' : 'Allocation run recorded'}
              </div>
              <div className="mt-0.5 text-xs leading-5 text-slate-600">{lastAction.text}</div>
              {lastAction.details && <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{lastAction.details}</div>}
            </div>
          </div>
          <button type="button" className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Dismiss" onClick={() => setLastAction(null)}>
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Capacity + rules */}
      <div className="mt-4 grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
        <Card className="flex flex-col">
          <CardHeader
            title="Centre capacity"
            description="Seats filled against total capacity by district."
            action={
              <Badge tone={ov.capacity > 0 && ov.allocated >= ov.capacity ? 'warning' : 'primary'} dot>
                {fillPct} filled
              </Badge>
            }
          />
          <CardContent className="flex-1">
            {districtRows.length === 0 ? (
              <EmptyState icon={<MapPinned />} title="No active centres" description="Add active centre shifts to start placing candidates." className="py-8" />
            ) : (
              <div className="space-y-4">
                {districtRows.map((d) => {
                  const full = d.capacity > 0 && d.assigned >= d.capacity;
                  return (
                    <div key={d.district} className="grid gap-1.5 sm:grid-cols-[150px_minmax(0,1fr)_128px] sm:items-center sm:gap-4">
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-slate-700">{d.district}</div>
                        <div className="text-[10.5px] text-muted-foreground">{d.shifts} shift{d.shifts === 1 ? '' : 's'}</div>
                      </div>
                      <Progress value={d.assigned} max={Math.max(1, d.capacity)} tone={full ? 'warning' : 'primary'} className="h-1.5" />
                      <div className="flex items-center justify-between gap-3 text-[11.5px] tabular sm:justify-end">
                        <span className="font-medium text-slate-700">
                          {fmtNumber(d.assigned)} / {fmtNumber(d.capacity)}
                        </span>
                        <span className={cn('w-9 text-right', full ? 'font-medium text-amber-700' : 'text-muted-foreground')}>{d.pct}%</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
          <div className="grid grid-cols-3 divide-x divide-border border-t border-border bg-[#fafbfc] text-center">
            <div className="px-3 py-2.5">
              <div className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(ov.capacity)}</div>
              <div className="text-[10.5px] text-muted-foreground">total seats</div>
            </div>
            <div className="px-3 py-2.5">
              <div className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(ov.capacity - ov.allocated)}</div>
              <div className="text-[10.5px] text-muted-foreground">seats available</div>
            </div>
            <div className="px-3 py-2.5">
              <div className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900 tabular">
                {fmtNumber(accAssigned)} / {fmtNumber(accCap)}
              </div>
              <div className="text-[10.5px] text-muted-foreground">accessible seats used</div>
            </div>
          </div>
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Allocation rules"
            description="Applied in order on every run."
            action={
              hasSummary ? (
                <Badge tone={summary!.overCapacity > 0 ? 'danger' : 'success'} dot>
                  {summary!.overCapacity > 0 ? `${summary!.overCapacity} over capacity` : 'Capacity safe'}
                </Badge>
              ) : undefined
            }
          />
          <CardContent className="flex-1">
            <ol className="space-y-3.5">
              {[
                {
                  icon: Accessibility,
                  title: 'Accessible seats first',
                  body: 'Candidates who requested an accessible seat are placed before general candidates, into reserved seats.',
                },
                {
                  icon: MapPin,
                  title: 'Preference order',
                  body: 'Each candidate tries centre preference 1, then 2, then 3 before any fallback district.',
                },
                {
                  icon: ShieldAlert,
                  title: 'Capacity limit',
                  body: 'No shift is filled beyond its approved seats; anyone not placed stays on the waiting list.',
                },
              ].map((rule, i) => (
                <li key={rule.title} className="flex gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                    <rule.icon className="size-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-slate-800">
                      <span className="mr-1.5 font-mono text-[10.5px] font-medium text-muted-foreground">0{i + 1}</span>
                      {rule.title}
                    </div>
                    <div className="mt-0.5 text-[11.5px] leading-4 text-muted-foreground">{rule.body}</div>
                  </div>
                </li>
              ))}
            </ol>
          </CardContent>
          {hasSummary && (
            <div className="border-t border-border bg-[#fafbfc] px-4 py-3.5 sm:px-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted-foreground">Preference mix · last run</span>
                <span className="text-[11px] text-muted-foreground tabular">
                  Accessible {summary!.accessibleAllocated}/{summary!.accessibleCandidates}
                </span>
              </div>
              <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-slate-200/70">
                <div className="bg-primary" style={{ width: `${(summary!.byPreference['1'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                <div className="bg-sky-500" style={{ width: `${(summary!.byPreference['2'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                <div className="bg-sky-300" style={{ width: `${(summary!.byPreference['3'] / Math.max(1, summary!.allocated)) * 100}%` }} />
                <div className="bg-amber-300" style={{ width: `${(summary!.byPreference.fallback / Math.max(1, summary!.allocated)) * 100}%` }} />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                {[
                  { label: '1st', value: summary!.byPreference['1'], dot: 'bg-primary' },
                  { label: '2nd', value: summary!.byPreference['2'], dot: 'bg-sky-500' },
                  { label: '3rd', value: summary!.byPreference['3'], dot: 'bg-sky-300' },
                  { label: 'Fallback', value: summary!.byPreference.fallback, dot: 'bg-amber-300' },
                ].map((p) => (
                  <span key={p.label} className="flex items-center gap-1.5">
                    <span className={cn('size-1.5 rounded-full', p.dot)} /> {p.label}
                    <span className="ml-auto font-medium text-slate-700 tabular">{fmtNumber(p.value)}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Centres table */}
      <Card id="centres" className="mt-4 scroll-mt-20 overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Centres &amp; shifts</div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              Add seats to a centre to make room for waiting candidates. Closing a centre moves only its assigned candidates and creates replacement admit cards for them.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search code, centre or district…"
                className="pl-9 pr-8"
                aria-label="Search centres"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <Tabs
              value={filter}
              onChange={(v) => setFilter(v as FilterKey)}
              tabs={[
                { value: 'all', label: 'All', count: counts.all },
                { value: 'active', label: 'Active', count: counts.active },
                { value: 'attention', label: 'Full or tight', count: counts.attention },
                { value: 'cancelled', label: 'Closed', count: counts.cancelled },
              ]}
            />
          </div>
        </div>

        {visibleGroups.length === 0 ? (
          <EmptyState
            icon={<MapPinned />}
            title="No centres match this view"
            description="Try a different filter or clear the search."
            action={
              <Button variant="outline" size="sm" onClick={() => { setFilter('all'); setSearch(''); }}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Centre</Th>
                <Th className="hidden md:table-cell">District</Th>
                <Th className="hidden lg:table-cell">Shifts</Th>
                <Th className="hidden xl:table-cell">Accessible</Th>
                <Th>Seats filled</Th>
                <Th className="hidden sm:table-cell">Status</Th>
                <Th align="right">Action</Th>
              </tr>
            </thead>
            <tbody>
              {visibleGroups.map((g) => {
                const fill = g.capacity ? Math.round((g.assigned / g.capacity) * 100) : 0;
                const full = g.active && g.assigned >= g.capacity;
                const accFull = g.active && g.accessibleCapacity > 0 && g.accessibleAssigned >= g.accessibleCapacity;
                return (
                  <tr key={g.code} className={cn('transition-colors hover:bg-[#f8fafc]', !g.active && 'bg-[#fafbfc]')}>
                    <Td>
                      <div className="flex items-center gap-2.5">
                        <span
                          className={cn(
                            'flex size-8 shrink-0 items-center justify-center rounded-lg',
                            g.active ? 'bg-accent text-primary' : 'bg-slate-100 text-slate-400',
                          )}
                        >
                          {g.active ? <MapPin className="size-3.5" /> : <CircleSlash2 className="size-3.5" />}
                        </span>
                        <div className="min-w-0">
                          <div className={cn('max-w-[13rem] truncate text-[13px] font-medium', g.active ? 'text-slate-900' : 'text-slate-500 line-through')}>
                            {g.name}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">{g.code}</div>
                        </div>
                      </div>
                    </Td>
                    <Td className="hidden whitespace-nowrap text-[12.5px] text-slate-600 md:table-cell">
                      {g.district}
                      <div className="text-[11px] text-muted-foreground">{g.shifts.length} shift{g.shifts.length === 1 ? '' : 's'}</div>
                    </Td>
                    <Td className="hidden lg:table-cell">
                      <div className="flex flex-wrap gap-1.5">
                        {g.shifts.map((s) => (
                          <span
                            key={s.id}
                            title={`Shift ${s.shiftNo} · ${s.examDate}`}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] tabular',
                              s.status === 'active' ? 'border-border bg-white text-slate-600' : 'border-border bg-slate-50 text-slate-400 line-through',
                            )}
                          >
                            S{s.shiftNo}
                            <span className={cn('font-medium', s.assigned >= s.capacity ? 'text-amber-700' : 'text-slate-800')}>
                              {s.assigned}/{s.capacity}
                            </span>
                          </span>
                        ))}
                      </div>
                    </Td>
                    <Td className="hidden whitespace-nowrap text-[12px] text-slate-600 tabular xl:table-cell">
                      {g.active ? (
                        <>
                          <span className={cn(accFull && 'font-medium text-amber-700')}>
                            {g.accessibleAssigned} / {g.accessibleCapacity}
                          </span>
                          <span className="text-muted-foreground"> reserved</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </Td>
                    <Td>
                      {g.active ? (
                        <div className="min-w-[128px] max-w-[180px]">
                          <div className="flex items-baseline justify-between gap-2 text-[12px] tabular">
                            <span>
                              <span className="font-medium text-slate-800">{g.assigned}</span>
                              <span className="text-muted-foreground"> / {g.capacity}</span>
                            </span>
                            <span className={cn('text-[11px]', full ? 'font-medium text-amber-700' : 'text-muted-foreground')}>{fill}%</span>
                          </div>
                          <Progress value={g.assigned} max={Math.max(1, g.capacity)} tone={full ? 'warning' : 'primary'} className="mt-1.5 h-1" />
                        </div>
                      ) : (
                        <span className="text-[11.5px] text-muted-foreground">Shifts closed</span>
                      )}
                    </Td>
                    <Td className="hidden whitespace-nowrap sm:table-cell">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge tone={g.active ? 'success' : 'danger'} dot>
                          {g.active ? 'Active' : 'Closed'}
                        </Badge>
                        {full && <Badge tone="warning">At capacity</Badge>}
                        {g.active && accFull && !full && <Badge tone="warning">Accessible full</Badge>}
                      </div>
                    </Td>
                    <Td align="right">
                      {g.active && canRun ? (
                        <div className="flex justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openCapacity(g)}
                            disabled={busy !== null}
                          >
                            <Plus className="size-3" /> Add seats
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="border-destructive/25 text-destructive hover:border-destructive/40 hover:bg-destructive/5"
                            onClick={() => setCancelTarget(g)}
                            disabled={busy !== null}
                          >
                            <CircleSlash2 className="size-3" /> Close centre
                          </Button>
                        </div>
                      ) : g.active ? (
                        <span className="text-[11px] text-muted-foreground">Read only</span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Closed</span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 border-t border-border bg-[#fafbfc] px-4 py-3 text-[11px] text-muted-foreground">
          {run ? (
            <>
              <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                <Clock3 className="size-3" />
                Last allocation <span className="font-mono font-medium text-slate-700">{run.runNo}</span>
                <Badge tone={statusTone(run.status)} dot className="text-[10px]">
                  {titleCase(run.status)}
                </Badge>
                <span>· {fmtDateTime(run.completedAt ?? run.createdAt)}</span>
              </span>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <Plus className="size-3" /> No allocation run yet
            </span>
          )}
        </div>
      </Card>

      <Modal
        open={cancelTarget !== null}
        onClose={() => { if (busy !== 'cancel') setCancelTarget(null); }}
        title={highlight ? `Close centre ${highlight.code}?` : 'Close centre?'}
        description="The centre stops accepting candidates and all of its active shifts are closed. This cannot be undone from here."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelTarget(null)} disabled={busy === 'cancel'}>
              Keep centre active
            </Button>
            <Button variant="destructive" loading={busy === 'cancel'} onClick={() => void confirmCancel()}>
              <CircleSlash2 className="size-3.5" /> Close centre &amp; move candidates
            </Button>
          </>
        }
      >
        {highlight && (
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-[#fafbfc] p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-slate-900">{highlight.name}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {highlight.code} · {highlight.district} district
                  </div>
                </div>
                <Badge tone="success" dot>
                  {highlight.shifts.length} active shift{highlight.shifts.length === 1 ? '' : 's'}
                </Badge>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-border p-3">
                <div className="text-[11px] text-muted-foreground">Affected candidates</div>
                <div className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(highlight.assigned)}</div>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-[11px] text-muted-foreground">Seats released</div>
                <div className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(highlight.capacity)}</div>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-[11px] text-muted-foreground">Accessible used</div>
                <div className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">
                  {highlight.accessibleAssigned}/{highlight.accessibleCapacity}
                </div>
              </div>
            </div>
            <div>
              <div className="mb-2 text-xs font-medium text-slate-800">What happens next</div>
              <ul className="space-y-2 text-xs leading-5 text-muted-foreground">
                {[
                  'All active shifts at this centre are cancelled together.',
                  'Moved candidates are placed in their preferred districts where seats are free.',
                  'Accessible candidates are placed in accessible seats first; if no seat is found they are shown as waiting.',
                  'Unaffected candidates stay where they are. Every moved candidate gets a replacement admit card and a notification.',
                ].map((t) => (
                  <li key={t} className="flex items-start gap-2">
                    <ArrowRight className="mt-1 size-3 shrink-0 text-primary" /> {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[11.5px] leading-4 text-amber-900">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> Existing admit cards for moved candidates stop working immediately and replacement cards are created automatically.
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={capTarget !== null}
        onClose={() => { if (busy !== 'capacity') setCapTarget(null); }}
        title={capTarget ? `Seats at ${capTarget.code}` : 'Add seats'}
        description="Increase the seats available at active shifts. Run allocation again after saving to place candidates who are waiting."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setCapTarget(null)} disabled={busy === 'capacity'}>
              Cancel
            </Button>
            <Button loading={busy === 'capacity'} onClick={() => void saveCapacity()}>
              <CheckCircle2 className="size-3.5" /> Save seats
            </Button>
          </>
        }
      >
        {capTarget && (
          <div className="space-y-3">
            {capTarget.shifts.filter((s) => s.status === 'active').map((s) => {
              const d = capDraft[s.id] ?? { capacity: String(s.capacity), accessibleCapacity: String(s.accessibleCapacity) };
              return (
                <div key={s.id} className="rounded-lg border border-border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-slate-800">
                      Shift {s.shiftNo} <span className="font-normal text-muted-foreground">· {s.examDate}</span>
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {s.assigned} filled · {s.accessibleAssigned} accessible
                    </div>
                  </div>
                  <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
                    <Field label="Total seats">
                      <Input
                        type="number"
                        min={s.assigned}
                        value={d.capacity}
                        onChange={(e) =>
                          setCapDraft((prev) => ({
                            ...prev,
                            [s.id]: { ...d, capacity: e.target.value },
                          }))
                        }
                      />
                    </Field>
                    <Field label="Accessible seats">
                      <Input
                        type="number"
                        min={s.accessibleAssigned}
                        value={d.accessibleCapacity}
                        onChange={(e) =>
                          setCapDraft((prev) => ({
                            ...prev,
                            [s.id]: { ...d, accessibleCapacity: e.target.value },
                          }))
                        }
                      />
                    </Field>
                  </div>
                </div>
              );
            })}
            <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5 text-[11.5px] leading-5 text-muted-foreground">
              Accessible seats are reserved for candidates who requested them. The rest are general seats.
            </div>
          </div>
        )}
      </Modal>
    </AppPage>
  );
}
