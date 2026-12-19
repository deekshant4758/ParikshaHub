import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  IdCard,
  IndianRupee,
  MapPinned,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn, fmtDateTime, fmtNumber, pct, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  ErrorState,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  Tabs,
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
    latest: null | {
      id: string;
      revisionNo: number;
      status: string;
      reason: string;
      announcedAt: string;
      publishedAt: string | null;
      createdAt: string;
    };
    latestEntryCount: number;
  };
  notifications: { queued: number; sent: number; delivered: number; failed: number };
}

interface MetaResponse {
  latestAllocationRun: null | {
    runNo: string;
    status: string;
    summary: {
      eligible: number;
      allocated: number;
      unallocated: number;
      accessibleCandidates: number;
      accessibleAllocated: number;
      byPreference: { '1': number; '2': number; '3': number; fallback: number };
    };
  };
}

type TabKey = 'allocation' | 'payments' | 'evaluation';

interface WorkloadRow {
  label: string;
  value: string;
  pct: number;
  tone?: 'primary' | 'success' | 'warning' | 'danger';
}

interface WorkloadMetric {
  label: string;
  value: string;
  sub: string;
}

interface WorkloadView {
  metrics: WorkloadMetric[];
  rows: WorkloadRow[];
  footerTitle: string;
  footerText: string;
}

export default function Operations() {
  const [data, setData] = useState<Overview | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [gate, setGate] = useState<{ ok: boolean; blockers: string[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<TabKey>('allocation');
  const [snapshotAt, setSnapshotAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [ov, g, m] = await Promise.all([
        api.get<Overview>('/api/overview'),
        api.get<{ ok: boolean; blockers: string[] }>('/api/admin/results/gate').catch(() => null),
        api.get<MetaResponse>('/api/meta').catch(() => null),
      ]);
      setData(ov);
      setGate(g);
      setMeta(m);
      setSnapshotAt(new Date());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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

  const districtRows = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { district: string; assigned: number; capacity: number }>();
    for (const c of data.allocation.centres) {
      if (c.status !== 'active') continue;
      const e = map.get(c.district) ?? { district: c.district, assigned: 0, capacity: 0 };
      e.assigned += c.assigned;
      e.capacity += c.capacity;
      map.set(c.district, e);
    }
    return [...map.values()]
      .map((d) => ({
        label: d.district,
        value: `${fmtNumber(d.assigned)} / ${fmtNumber(d.capacity)}`,
        pct: d.capacity ? Math.round((d.assigned / d.capacity) * 100) : 0,
        tone: (d.capacity && d.assigned >= d.capacity ? 'warning' : 'primary') as WorkloadRow['tone'],
      }))
      .sort((a, b) => b.pct - a.pct || a.label.localeCompare(b.label));
  }, [data]);

  if (loading && !data) {
    return (
      <AppPage>
        <div className="space-y-5">
          <Skeleton className="h-16 w-full max-w-xl" />
          <Skeleton className="h-[52px] w-full rounded-xl" />
          <div className="grid gap-3 sm:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[112px] rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-[420px] rounded-xl" />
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
  const alloc = data.allocation;
  const pay = data.payments;
  const norm = data.scoring.normalisation;
  const resultRev = data.results.latest;
  const latestBatch = data.admission.latestBatch;

  const payTotal = pay.paid + pay.waived + pay.created || 1;
  const sheets = data.scoring.sheets;
  const sheetsTotal = sheets.total || 1;
  const notifTotal = data.notifications.queued + data.notifications.sent + data.notifications.delivered + data.notifications.failed;
  const finalKeys = data.scoring.keys.filter((k) => k.status === 'final').length;
  const activeShifts = alloc.centres.filter((c) => c.status === 'active');
  const activeDistrictCount = new Set(activeShifts.map((c) => c.district)).size;
  const runSummary = meta?.latestAllocationRun?.summary;
  const firstPref = runSummary?.byPreference?.['1'] ?? 0;
  const accessibleCandidates = runSummary?.accessibleCandidates ?? 0;
  const accessibleAllocated = runSummary?.accessibleAllocated ?? 0;
  const unallocated = alloc.unallocated;

  const views: Record<TabKey, WorkloadView> = {
    allocation: {
      metrics: [
        {
          label: 'Seats filled',
          value: `${fmtNumber(alloc.allocated)} / ${fmtNumber(alloc.capacity)}`,
          sub: `${pct(alloc.allocated, alloc.capacity)} of sanctioned capacity`,
        },
        {
          label: 'Preference match',
          value: runSummary ? pct(runSummary.byPreference['1'], Math.max(1, runSummary.allocated)) : '—',
          sub: runSummary ? `${fmtNumber(firstPref)} placed at first preference` : 'No allocation run recorded',
        },
        {
          label: 'Awaiting a seat',
          value: fmtNumber(unallocated),
          sub: unallocated > 0 ? 'No capacity left within preferences' : 'Every eligible candidate is placed',
        },
      ],
      rows: districtRows,
      footerTitle: 'Priority lane',
      footerText: `Accessible candidates are placed first${
        runSummary
          ? ` — ${fmtNumber(accessibleAllocated)} of ${fmtNumber(accessibleCandidates)} accessible seats filled`
          : ''
      }. ${
        unallocated > 0
          ? `${fmtNumber(unallocated)} unallocated candidates are queued for the next capacity release.`
          : 'No candidates are waiting for a seat.'
      }`,
    },
    payments: {
      metrics: [
        {
          label: 'Fees confirmed',
          value: `${fmtNumber(s.feesConfirmed)} / ${fmtNumber(s.applications)}`,
          sub: `${pct(s.feesConfirmed, Math.max(1, s.applications))} of applications`,
        },
        {
          label: 'Paid online',
          value: fmtNumber(pay.paid),
          sub: `${pct(pay.paid, Math.max(1, payTotal))} of fee records`,
        },
        {
          label: 'Awaiting payment',
          value: fmtNumber(pay.created),
          sub: pay.created > 0 ? 'Open checkout, not yet confirmed' : 'No open checkouts',
        },
      ],
      rows: [
        { label: 'Paid via gateway', value: `${fmtNumber(pay.paid)} / ${fmtNumber(payTotal)}`, pct: Math.round((pay.paid / payTotal) * 100), tone: 'success' },
        { label: 'Fee waivers confirmed', value: `${fmtNumber(pay.waived)} / ${fmtNumber(payTotal)}`, pct: Math.round((pay.waived / payTotal) * 100), tone: 'primary' },
        { label: 'Awaiting payment', value: `${fmtNumber(pay.created)} / ${fmtNumber(payTotal)}`, pct: Math.round((pay.created / payTotal) * 100), tone: 'warning' },
        { label: 'Fees pending at intake', value: `${fmtNumber(s.feesPending)} / ${fmtNumber(s.applications)}`, pct: Math.round((s.feesPending / Math.max(1, s.applications)) * 100), tone: 'warning' },
      ],
      footerTitle: 'Fee ledger',
      footerText: 'Every confirmed fee reconciles to a single payment record. Duplicate gateway callbacks and late retries are acknowledged without charging twice.',
    },
    evaluation: {
      metrics: [
        {
          label: 'Sheets scored',
          value: `${fmtNumber(sheets.scored)} / ${fmtNumber(sheets.total)}`,
          sub: `${pct(sheets.scored, sheetsTotal)} evaluated`,
        },
        {
          label: 'Normalisation',
          value: norm ? `v${norm.version}` : '—',
          sub: norm ? `Mean ${Number(norm.overallMean).toFixed(2)} · σ ${Number(norm.overallStddev).toFixed(2)}` : 'Not computed yet',
        },
        {
          label: 'Published result',
          value: resultRev ? `v${resultRev.revisionNo}` : '—',
          sub: resultRev
            ? `${titleCase(resultRev.status)} · ${fmtNumber(data.results.latestEntryCount)} entries`
            : 'No revision on record',
        },
      ],
      rows: [
        { label: 'Answer sheets scored', value: `${fmtNumber(sheets.scored)} / ${fmtNumber(sheets.total)}`, pct: Math.round((sheets.scored / sheetsTotal) * 100), tone: 'success' },
        {
          label: 'Manual review or invalid',
          value: `${fmtNumber(sheets.manualReview + sheets.invalid)} / ${fmtNumber(sheets.total)}`,
          pct: Math.round(((sheets.manualReview + sheets.invalid) / sheetsTotal) * 100),
          tone: 'warning',
        },
        {
          label: 'Result entries in latest revision',
          value: `${fmtNumber(data.results.latestEntryCount)} / ${fmtNumber(sheets.total)}`,
          pct: Math.round((data.results.latestEntryCount / sheetsTotal) * 100),
          tone: 'primary',
        },
        {
          label: 'Notifications delivered',
          value: `${fmtNumber(data.notifications.delivered)} / ${fmtNumber(notifTotal)}`,
          pct: notifTotal ? Math.round((data.notifications.delivered / notifTotal) * 100) : 0,
          tone: 'primary',
        },
      ],
      footerTitle: 'Publication gate',
      footerText: `${
        gate ? (gate.ok ? 'Open' : `${gate.blockers.length} blocker${gate.blockers.length === 1 ? '' : 's'} pending`) : 'Status unavailable'
      } · Answer keys are final for ${finalKeys} of ${data.scoring.keys.length} shifts${
        norm ? ` · Normalisation v${norm.version} is locked to the latest revision` : ''
      }.`,
    },
  };

  const currentView = views[tab];

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <CalendarDays className="size-3.5" /> Operations · Recruitment 2026–27
          </>
        }
        title="Operations overview"
        description="A live view of candidate intake, allocation and exam readiness."
        actions={
          <>
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <Clock3 className="size-3.5" />
              Snapshot {snapshotAt ? fmtDateTime(snapshotAt) : '—'}
            </span>
            <Button variant="outline" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} /> Refresh snapshot
            </Button>
          </>
        }
      />

      <div className="mt-5 space-y-3">
        {cancelledCentres.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600">
                <TriangleAlert className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900">
                  {cancelledCentres.map((c) => c.code).join(', ')} cancelled — {fmtNumber(unallocated)} candidates unallocated
                </div>
                <div className="mt-0.5 text-xs leading-5 text-slate-600">
                  Affected candidates were reassigned where capacity allowed. Review the allocation ledger before admit cards are issued.
                </div>
              </div>
            </div>
            <Link to="/app/allocation" className="shrink-0">
              <Button variant="outline" size="sm" className="bg-white">
                Review allocation <ArrowRight className="size-3.5" />
              </Button>
            </Link>
          </div>
        ) : unallocated > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <TriangleAlert className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900">{fmtNumber(unallocated)} candidates are waiting for a seat</div>
                <div className="mt-0.5 text-xs leading-5 text-slate-600">
                  Preferences were exhausted at current centre capacity. Review the allocation ledger before admit cards are finalised.
                </div>
              </div>
            </div>
            <Link to="/app/allocation" className="shrink-0">
              <Button variant="outline" size="sm" className="bg-white">
                Review allocation <ArrowRight className="size-3.5" />
              </Button>
            </Link>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
              <div className="text-[13px] text-slate-700">
                <span className="font-semibold text-slate-900">Cycle is in steady state.</span> Every eligible candidate has a seat and no centre is cancelled.
              </div>
            </div>
            <Link to="/app/allocation" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              Open allocation <ArrowRight className="size-3.5" />
            </Link>
          </div>
        )}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <StatCard
          label="Applications"
          value={fmtNumber(s.applications)}
          icon={<Users />}
          tone="primary"
          hint={
            <>
              <span className="font-medium text-emerald-700">{fmtNumber(s.feesConfirmed)}</span> fees confirmed ·{' '}
              <span className={cn(s.feesPending > 0 && 'font-medium text-amber-700')}>{fmtNumber(s.feesPending)}</span> pending
            </>
          }
        />
        <StatCard
          label="Fees confirmed"
          value={fmtNumber(s.feesConfirmed)}
          icon={<IndianRupee />}
          tone="success"
          hint={
            <>
              <span className="font-medium text-slate-700">{fmtNumber(pay.paid)}</span> paid online ·{' '}
              <span className="font-medium text-slate-700">{fmtNumber(pay.waived)}</span> waived
            </>
          }
        />
        <StatCard
          label="Seats allocated"
          value={fmtNumber(s.allocated)}
          icon={<MapPinned />}
          tone="primary"
          hint={
            <>
              <span className="font-medium text-slate-700">{pct(alloc.allocated, alloc.capacity)}</span> of {fmtNumber(alloc.capacity)} seats across{' '}
              {activeShifts.length} shifts in {activeDistrictCount} districts
            </>
          }
        />
        <StatCard
          label="Active admit cards"
          value={fmtNumber(s.cardsActive)}
          icon={<IdCard />}
          tone="success"
          hint={
            <>
              <span className="font-medium text-slate-700">{fmtNumber(s.cardsInvalid)}</span> invalidated
              {latestBatch ? ` · latest batch ${titleCase(latestBatch.status)} (${fmtNumber(latestBatch.total)})` : ' · no batch generated yet'}
            </>
          }
        />
      </div>

      <Card className="mt-4 overflow-hidden">
        <CardHeader
          className="items-center pb-4"
          title="Workload & throughput"
          description="Where the active cycle stands across each operational stage."
          action={
            <Tabs
              value={tab}
              onChange={(v) => setTab(v as TabKey)}
              tabs={[
                { value: 'allocation', label: 'Allocation' },
                { value: 'payments', label: 'Payments' },
                { value: 'evaluation', label: 'Evaluation' },
              ]}
            />
          }
        />
        <div className="grid divide-y divide-border border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {currentView.metrics.map((m) => (
            <div key={m.label} className="px-4 py-4 sm:px-5">
              <div className="text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground">{m.label}</div>
              <div className="mt-1.5 text-[22px] font-semibold leading-7 tracking-[-0.03em] text-slate-900 tabular">{m.value}</div>
              <div className="mt-1 text-[11.5px] text-muted-foreground">{m.sub}</div>
            </div>
          ))}
        </div>

        <CardContent className="pt-5">
          {currentView.rows.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">No workload rows recorded for this stage yet.</div>
          ) : (
            <div className="space-y-4">
              {currentView.rows.map((row) => (
                <div key={row.label} className="grid gap-1.5 sm:grid-cols-[190px_minmax(0,1fr)_128px] sm:items-center sm:gap-4">
                  <div className="truncate text-[12.5px] font-medium text-slate-700" title={row.label}>
                    {row.label}
                  </div>
                  <Progress value={row.pct} max={100} tone={row.tone ?? 'primary'} className="h-1.5" />
                  <div className="flex items-center justify-between gap-3 text-[11.5px] text-muted-foreground tabular sm:justify-end">
                    <span className="font-medium text-slate-700">{row.value}</span>
                    <span className="w-9 text-right">{row.pct}%</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>

        <div className="flex items-start gap-2.5 border-t border-border bg-[#fafbfc] px-4 py-3.5 sm:px-5">
          {tab === 'evaluation' ? (
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
          ) : tab === 'payments' ? (
            <IndianRupee className="mt-0.5 size-3.5 shrink-0 text-primary" />
          ) : (
            <MapPinned className="mt-0.5 size-3.5 shrink-0 text-primary" />
          )}
          <p className="text-xs leading-5 text-muted-foreground">
            <span className="font-medium text-slate-700">{currentView.footerTitle}.</span> {currentView.footerText}
          </p>
        </div>
      </Card>
    </AppPage>
  );
}
