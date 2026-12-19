import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock3,
  FileJson2,
  Landmark,
  PlugZap,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Unplug,
  X,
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
  CopyButton,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  Td,
  Th,
  useToast,
} from '../components/ui';

interface Department {
  id: string;
  code: string;
  name: string;
  postNames: string[] | null;
}

interface Delivery {
  id: string;
  departmentId: string;
  code: string;
  eventType: string;
  eventKey: string;
  status: 'pending' | 'delivered' | string;
  attempts: number;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastError: string | null;
  payload: Record<string, unknown> | null;
}

interface DeliveryStats {
  counts: { pending: number; delivered: number };
  deliveries: Delivery[];
}

const EVENT_LABELS: Record<string, string> = {
  'result.merit_list': 'Merit list published',
};

function eventLabel(type: string) {
  return EVENT_LABELS[type] ?? titleCase(type.replace(/[._]/g, ' '));
}

function routedCandidates(d: Delivery) {
  const list = (d.payload as { candidates?: unknown } | null)?.candidates;
  return Array.isArray(list) ? list.length : 0;
}

export default function Departments() {
  const { user } = useAuth();
  const toast = useToast();
  const canOps = can.ops(user?.role);

  const [departments, setDepartments] = useState<Department[]>([]);
  const [stats, setStats] = useState<DeliveryStats | null>(null);
  const [sim, setSim] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [deptFilter, setDeptFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [toggling, setToggling] = useState<string | null>(null);
  const [viewPayload, setViewPayload] = useState<Delivery | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [d, s, simCfg] = await Promise.all([
        api.get<{ departments: Department[] }>('/api/admin/departments'),
        api.get<DeliveryStats>('/api/admin/departments/deliveries'),
        api.get<Record<string, unknown>>('/api/admin/simulator').catch(() => ({})),
      ]);
      setDepartments(d.departments);
      setStats(s);
      setSim(simCfg ?? {});
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Quietly refresh while deliveries are pending so retries and recoveries show up live.
  useEffect(() => {
    if (!stats || stats.counts.pending === 0) return;
    const t = window.setInterval(() => void load(true), 5000);
    return () => window.clearInterval(t);
  }, [stats, load]);

  const isDown = useCallback((code: string) => sim[`dept.down.${code}`] === true || sim[`dept.down.${code}`] === 'true', [sim]);

  async function toggleOutage(code: string, down: boolean) {
    setToggling(code);
    try {
      await api.post(`/api/admin/departments/${encodeURIComponent(code)}/outage`, { down });
      toast[down ? 'info' : 'success'](
        down ? `${code} marked unreachable` : `${code} restored`,
        down
          ? 'New and retrying updates will fail and retry later until this department is switched back on.'
          : 'Waiting updates will be sent on their next try.',
      );
      setSim((prev) => ({ ...prev, [`dept.down.${code}`]: down }));
      await load(true);
    } catch (e) {
      toast.error('Could not change connection test', e instanceof Error ? e.message : String(e));
    } finally {
      setToggling(null);
    }
  }

  const deliveries = stats?.deliveries ?? [];
  const total = (stats?.counts.pending ?? 0) + (stats?.counts.delivered ?? 0);

  const byDept = useMemo(() => {
    const m = new Map<string, { pending: number; delivered: number; total: number; routed: number }>();
    for (const d of deliveries) {
      const cur = m.get(d.code) ?? { pending: 0, delivered: 0, total: 0, routed: 0 };
      cur.total += 1;
      if (d.status === 'delivered') {
        cur.delivered += 1;
        const n = routedCandidates(d);
        if (n > 0) cur.routed = n;
      } else if (d.status === 'pending') cur.pending += 1;
      m.set(d.code, cur);
    }
    return m;
  }, [deliveries]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deliveries.filter((d) => {
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (deptFilter !== 'all' && d.code !== deptFilter) return false;
      if (!q) return true;
      return `${d.code} ${d.eventType} ${eventLabel(d.eventType)} ${d.eventKey} ${d.lastError ?? ''}`.toLowerCase().includes(q);
    });
  }, [deliveries, statusFilter, deptFilter, search]);

  const hasFilters = statusFilter !== 'all' || deptFilter !== 'all' || search !== '';

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Landmark className="size-3.5" /> Department updates
          </>
        }
        title="Departments"
        description="Published merit lists are sent to recruiting departments. Updates are retried until each department confirms receipt."
        actions={
          <Button variant="outline" onClick={() => void load(true)} disabled={refreshing}>
            <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      {!canOps && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-[#fafbfc] px-4 py-2.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 shrink-0" /> You have read-only access to department updates.
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Departments"
          value={loading && departments.length === 0 ? '—' : fmtNumber(departments.length)}
          icon={<Building2 />}
          hint="Recruiting departments connected"
        />
        <StatCard
          label="Updates sent"
          value={loading && !stats ? '—' : fmtNumber(total)}
          icon={<Send />}
          tone="primary"
          hint={`${fmtNumber(stats?.counts.delivered ?? 0)} confirmed · ${fmtNumber(stats?.counts.pending ?? 0)} waiting`}
        />
        <StatCard
          label="Receipts confirmed"
          value={loading && !stats ? '—' : fmtNumber(stats?.counts.delivered ?? 0)}
          icon={<CheckCircle2 />}
          tone="success"
          hint={total ? `${pct(stats?.counts.delivered ?? 0, total)} of all updates` : 'No updates yet'}
        />
        <StatCard
          label="Awaiting confirmation"
          value={loading && !stats ? '—' : fmtNumber(stats?.counts.pending ?? 0)}
          icon={<Clock3 />}
          tone={(stats?.counts.pending ?? 0) > 0 ? 'warning' : 'default'}
          hint={
            (stats?.counts.pending ?? 0) > 0
              ? 'Will retry until the department confirms'
              : 'Every department is up to date'
          }
        />
      </div>

      {error && !stats ? (
        <Card className="mt-4">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : (
        <>
          {/* department cards */}
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {loading && departments.length === 0
              ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[236px] rounded-xl" />)
              : departments.map((dept) => {
                  const down = isDown(dept.code);
                  const d = byDept.get(dept.code) ?? { pending: 0, delivered: 0, total: 0, routed: 0 };
                  return (
                    <Card key={dept.id} className={cn('flex flex-col transition-colors', down && 'border-amber-300 bg-amber-50/20')}>
                      <CardContent className="flex flex-1 flex-col p-4 sm:p-5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <span
                              className={cn(
                                'flex size-9 shrink-0 items-center justify-center rounded-lg font-mono text-[11.5px] font-semibold',
                                down ? 'bg-amber-100 text-amber-800' : 'bg-accent text-primary',
                              )}
                            >
                              {dept.code}
                            </span>
                            <div className="min-w-0">
                              <div className="text-[13.5px] font-semibold leading-5 tracking-[-0.01em] text-slate-900">{dept.name}</div>
                              <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                                {fmtNumber(dept.postNames?.length ?? 0)} post{(dept.postNames?.length ?? 0) === 1 ? '' : 's'} sent here
                              </div>
                            </div>
                          </div>
                          <Badge tone={down ? 'warning' : 'success'} dot className="shrink-0">
                            {down ? 'Not responding' : 'Connected'}
                          </Badge>
                        </div>

                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {(dept.postNames ?? []).map((p) => (
                            <span
                              key={p}
                              className="inline-flex items-center rounded-md border border-border bg-[#fafbfc] px-2 py-0.5 text-[11px] text-slate-600"
                            >
                              {p}
                            </span>
                          ))}
                          {(dept.postNames?.length ?? 0) === 0 && (
                            <span className="text-[11.5px] text-muted-foreground">No posts assigned yet.</span>
                          )}
                        </div>

                        <div className="mt-4 grid grid-cols-3 gap-2.5">
                          <div className="rounded-lg border border-border bg-[#fafbfc] px-3 py-2.5">
                            <div className="text-[10.5px] text-muted-foreground">Confirmed</div>
                            <div className="mt-0.5 text-[19px] font-semibold leading-6 tracking-[-0.02em] text-emerald-700 tabular">{fmtNumber(d.delivered)}</div>
                          </div>
                          <div className="rounded-lg border border-border bg-[#fafbfc] px-3 py-2.5">
                            <div className="text-[10.5px] text-muted-foreground">Waiting</div>
                            <div className={cn('mt-0.5 text-[19px] font-semibold leading-6 tracking-[-0.02em] tabular', d.pending > 0 ? 'text-amber-700' : 'text-slate-900')}>
                              {fmtNumber(d.pending)}
                            </div>
                          </div>
                          <div className="rounded-lg border border-border bg-[#fafbfc] px-3 py-2.5">
                            <div className="text-[10.5px] text-muted-foreground">Candidates listed</div>
                            <div className="mt-0.5 text-[19px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">
                              {d.routed > 0 ? fmtNumber(d.routed) : '—'}
                            </div>
                          </div>
                        </div>

                        <div className="mt-4 flex flex-1 items-end justify-between gap-3 border-t border-border pt-3.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
                              {down ? <Unplug className="size-3.5 text-amber-700" /> : <PlugZap className="size-3.5 text-emerald-600" />}
                              Test connection failure
                            </div>
                            <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                              {down ? 'Updates are failing and will retry once this is switched off.' : 'Switch on to see how retries work when a department is unavailable.'}
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={down}
                            aria-label={`Test connection failure for ${dept.code}`}
                            disabled={!canOps || toggling === dept.code}
                            onClick={() => void toggleOutage(dept.code, !down)}
                            className={cn(
                              'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-50',
                              down ? 'border-amber-500 bg-amber-500' : 'border-slate-300 bg-slate-200',
                            )}
                            title={!canOps ? 'Requires admin or controller' : undefined}
                          >
                            <span
                              className={cn(
                                'inline-block size-3.5 rounded-full bg-white shadow-sm transition-transform',
                                down ? 'translate-x-[18px]' : 'translate-x-0.5',
                              )}
                            />
                          </button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
          </div>

          {/* deliveries table */}
          <Card className="mt-4 overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-border p-4 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Update history</div>
                <div className="mt-0.5 text-xs text-muted-foreground">Every merit list sent to a recruiting department, newest first.</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Tabs
                  value={statusFilter}
                  onChange={setStatusFilter}
                  tabs={[
                    { value: 'all', label: 'All', count: deliveries.length },
                    { value: 'pending', label: 'Waiting', count: stats?.counts.pending ?? 0 },
                    { value: 'delivered', label: 'Confirmed', count: stats?.counts.delivered ?? 0 },
                  ]}
                />
                <Select
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  className="min-w-[9.5rem]"
                  aria-label="Filter by department"
                >
                  <option value="all">All departments</option>
                  {departments.map((d) => (
                    <option key={d.code} value={d.code}>
                      {d.code} · {d.name}
                    </option>
                  ))}
                </Select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Update or note…"
                    className="w-48 pl-9 pr-8"
                    aria-label="Search updates"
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
              </div>
            </div>

            {loading && deliveries.length === 0 ? (
              <div className="space-y-1 p-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-6 py-2.5">
                    <Skeleton className="h-5 w-14 rounded-md" />
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-5 w-20 rounded-full" />
                    <Skeleton className="ml-auto h-4 w-24" />
                  </div>
                ))}
              </div>
            ) : visible.length === 0 ? (
              <EmptyState
                icon={<Landmark />}
                title={deliveries.length === 0 ? 'No updates sent yet' : 'No updates match these filters'}
                description={
                  deliveries.length === 0
                    ? 'When results are published, each recruiting department receives the merit list for its posts.'
                    : 'Try another status, department or clear the search.'
                }
                action={
                  hasFilters ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setStatusFilter('all');
                        setDeptFilter('all');
                        setSearch('');
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Department</Th>
                    <Th>Update</Th>
                    <Th>Status</Th>
                    <Th align="right">Tries</Th>
                    <Th>Next try</Th>
                    <Th>Confirmed</Th>
                    <Th>Note</Th>
                    <Th align="right">Details</Th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((d) => (
                    <tr key={d.id} className="align-top transition-colors hover:bg-[#f8fafc]">
                      <Td>
                        <span className="inline-flex items-center rounded-md border border-primary/15 bg-accent px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-accent-foreground">
                          {d.code}
                        </span>
                      </Td>
                      <Td>
                        <div className="text-[12.5px] font-medium text-slate-900">{eventLabel(d.eventType)}</div>
                        <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">{d.eventKey}</div>
                      </Td>
                      <Td>
                        <Badge tone={d.status === 'delivered' ? 'success' : statusTone(d.status)} dot>
                          {d.status === 'pending' ? 'Waiting' : d.status === 'delivered' ? 'Confirmed' : titleCase(d.status)}
                        </Badge>
                        {d.status === 'pending' && isDown(d.code) && (
                          <div className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-amber-700">
                            <AlertTriangle className="size-3" /> test failure on
                          </div>
                        )}
                      </Td>
                      <Td align="right" className="text-xs font-medium tabular text-slate-800">
                        {fmtNumber(d.attempts)}
                      </Td>
                      <Td className="whitespace-nowrap text-[11.5px] text-muted-foreground">
                        {d.status === 'pending' && d.nextAttemptAt ? (
                          <span title={fmtDateTime(d.nextAttemptAt)}>{timeAgo(d.nextAttemptAt)}</span>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-[11.5px] text-slate-600">
                        {d.deliveredAt ? fmtDateTime(d.deliveredAt) : <span className="text-muted-foreground">—</span>}
                      </Td>
                      <Td className="max-w-[15rem]">
                        {d.lastError ? (
                          <span className="line-clamp-2 text-[11px] leading-5 text-destructive" title={d.lastError}>
                            {d.lastError}
                          </span>
                        ) : (
                          <span className="text-[11.5px] text-muted-foreground">—</span>
                        )}
                      </Td>
                      <Td align="right">
                        <Button variant="outline" size="sm" onClick={() => setViewPayload(d)}>
                          <FileJson2 className="size-3.5" /> View
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
              <span>
                Showing {fmtNumber(visible.length)} of {fmtNumber(deliveries.length)} update{deliveries.length === 1 ? '' : 's'}
                {(stats?.counts.pending ?? 0) > 0 ? ' · refreshing while updates are waiting' : ''}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Sent securely to each department · retried until confirmed
              </span>
            </div>
          </Card>
        </>
      )}

      <Modal
        open={viewPayload !== null}
        onClose={() => setViewPayload(null)}
        title={viewPayload ? `${viewPayload.code} · ${viewPayload ? eventLabel(viewPayload.eventType) : ''}` : 'Update details'}
        description={viewPayload ? `Tried ${viewPayload.attempts} time${viewPayload.attempts === 1 ? '' : 's'}` : undefined}
        size="lg"
        footer={
          <>
            {viewPayload?.lastError && (
              <div className="mr-auto flex items-center gap-1.5 truncate text-[11px] text-destructive">
                <AlertTriangle className="size-3.5 shrink-0" /> {viewPayload.lastError}
              </div>
            )}
            <Button variant="outline" onClick={() => setViewPayload(null)}>
              Close
            </Button>
          </>
        }
      >
        {viewPayload && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={viewPayload.status === 'delivered' ? 'success' : 'warning'} dot>
                {viewPayload.status === 'pending' ? 'Waiting' : viewPayload.status === 'delivered' ? 'Confirmed' : titleCase(viewPayload.status)}
              </Badge>
              <Badge tone="neutral">Update {viewPayload.id.slice(0, 8)}…</Badge>
              {viewPayload.nextAttemptAt && viewPayload.status === 'pending' && (
                <Badge tone="warning">
                  <Clock3 className="size-3" /> next {fmtDateTime(viewPayload.nextAttemptAt)}
                </Badge>
              )}
              <CopyButton text={JSON.stringify(viewPayload.payload, null, 2)} label="Copy details" />
            </div>
            <pre className="scrollbar-thin max-h-[55vh] overflow-auto rounded-lg border border-border bg-[#fafbfc] p-4 font-mono text-[11px] leading-relaxed text-slate-700">
              {JSON.stringify(viewPayload.payload, null, 2)}
            </pre>
            <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5 text-[11px] leading-5 text-muted-foreground">
              Each update is signed so the receiving department can confirm it came from ParikshaHub.
            </div>
          </div>
        )}
      </Modal>
    </AppPage>
  );
}
