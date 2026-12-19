import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock3,
  FileJson2,
  Landmark,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Unplug,
  Users,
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
        down ? `${code} outage simulated` : `${code} endpoint restored`,
        down
          ? 'New and retrying deliveries will fail and back off exponentially until you restore the endpoint.'
          : 'Retries will now succeed on the next attempt; pending deliveries may need a moment.',
      );
      setSim((prev) => ({ ...prev, [`dept.down.${code}`]: down }));
      await load(true);
    } catch (e) {
      toast.error('Could not change outage simulation', e instanceof Error ? e.message : String(e));
    } finally {
      setToggling(null);
    }
  }

  const deliveries = stats?.deliveries ?? [];
  const total = (stats?.counts.pending ?? 0) + (stats?.counts.delivered ?? 0);

  const byDept = useMemo(() => {
    const m = new Map<string, { pending: number; delivered: number; total: number }>();
    for (const d of deliveries) {
      const cur = m.get(d.code) ?? { pending: 0, delivered: 0, total: 0 };
      cur.total += 1;
      if (d.status === 'delivered') cur.delivered += 1;
      else if (d.status === 'pending') cur.pending += 1;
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
      return `${d.code} ${d.eventType} ${d.eventKey} ${d.lastError ?? ''}`.toLowerCase().includes(q);
    });
  }, [deliveries, statusFilter, deptFilter, search]);

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Landmark className="size-4" /> Downstream departments
          </>
        }
        title="Departments & deliveries"
        description="Published results are handed to recruitment departments as signed webhooks. Deliveries retry with exponential backoff until each department acknowledges."
        actions={
          <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <div className="mt-6 grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Departments"
          value={loading && departments.length === 0 ? '—' : fmtNumber(departments.length)}
          icon={<Building2 className="size-4" />}
          hint={departments.map((d) => d.code).join(' · ') || 'Recruiting departments onboarded'}
        />
        <StatCard
          label="Deliveries total"
          value={loading && !stats ? '—' : fmtNumber(total)}
          icon={<Send className="size-4" />}
          tone="primary"
          hint={`${fmtNumber(stats?.counts.delivered ?? 0)} acknowledged · ${fmtNumber(stats?.counts.pending ?? 0)} pending`}
        />
        <StatCard
          label="Delivered"
          value={loading && !stats ? '—' : fmtNumber(stats?.counts.delivered ?? 0)}
          icon={<CheckCircle2 className="size-4" />}
          tone="success"
          hint={total ? `${pct(stats?.counts.delivered ?? 0, total)} acknowledged by departments` : 'No deliveries yet'}
        />
        <StatCard
          label="Pending / retrying"
          value={loading && !stats ? '—' : fmtNumber(stats?.counts.pending ?? 0)}
          icon={<Clock3 className="size-4" />}
          tone={(stats?.counts.pending ?? 0) > 0 ? 'warning' : 'default'}
          hint={
            (stats?.counts.pending ?? 0) > 0
              ? 'Signed retries with exponential backoff'
              : 'Every department has acknowledged everything sent'
          }
        />
      </div>

      {error && !stats ? (
        <Card className="mt-6 rounded-2xl">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : (
        <>
          {/* department cards */}
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {loading && departments.length === 0
              ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-56 rounded-2xl" />)
              : departments.map((dept) => {
                  const down = isDown(dept.code);
                  const d = byDept.get(dept.code) ?? { pending: 0, delivered: 0, total: 0 };
                  return (
                    <Card key={dept.id} className={cn('rounded-2xl transition-colors', down && 'border-amber-300/80 bg-amber-50/20')}>
                      <CardContent className="p-5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={cn(
                                'size-11 rounded-2xl flex items-center justify-center shrink-0 font-mono font-semibold text-sm',
                                down ? 'bg-amber-100 text-amber-800' : 'bg-accent text-accent-foreground',
                              )}
                            >
                              {dept.code}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-sm tracking-tight truncate">{dept.name}</div>
                              <div className="text-[11px] text-muted-foreground mt-0.5">{fmtNumber(dept.postNames?.length ?? 0)} post(s) mapped</div>
                            </div>
                          </div>
                          <Badge tone={down ? 'warning' : 'success'} dot>
                            {down ? 'Outage simulated' : 'Reachable'}
                          </Badge>
                        </div>

                        <div className="mt-3.5 flex flex-wrap gap-1">
                          {(dept.postNames ?? []).slice(0, 5).map((p) => (
                            <Badge key={p} tone="neutral" className="text-[10px]">
                              {p}
                            </Badge>
                          ))}
                          {(dept.postNames?.length ?? 0) > 5 && (
                            <Badge tone="outline" className="text-[10px]">
                              +{(dept.postNames?.length ?? 0) - 5}
                            </Badge>
                          )}
                        </div>

                        <div className="mt-4 grid grid-cols-2 gap-2.5">
                          <div className="rounded-xl border border-border/70 bg-background/60 px-3 py-2.5">
                            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Delivered</div>
                            <div className="font-semibold text-lg tabular text-emerald-700 mt-0.5">{fmtNumber(d.delivered)}</div>
                          </div>
                          <div className="rounded-xl border border-border/70 bg-background/60 px-3 py-2.5">
                            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Pending</div>
                            <div className={cn('font-semibold text-lg tabular mt-0.5', d.pending > 0 ? 'text-amber-700' : 'text-foreground')}>{fmtNumber(d.pending)}</div>
                          </div>
                        </div>

                        <div className="mt-4 pt-4 border-t border-border/60">
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <div className="text-xs font-medium flex items-center gap-1.5">
                                {down ? <Unplug className="size-3.5 text-amber-700" /> : <PlugZap className="size-3.5 text-emerald-700" />}
                                Simulate outage
                              </div>
                              <div className="text-[10px] text-muted-foreground mt-0.5">Force webhook failures to watch retry/backoff.</div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={down}
                              aria-label={`Simulate outage for ${dept.code}`}
                              disabled={!canOps || toggling === dept.code}
                              onClick={() => void toggleOutage(dept.code, !down)}
                              className={cn(
                                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-ring disabled:opacity-50 disabled:cursor-not-allowed',
                                down ? 'bg-amber-500 border-amber-500' : 'bg-muted border-border',
                              )}
                              title={!canOps ? 'Requires admin or controller' : undefined}
                            >
                              <span
                                className={cn(
                                  'inline-block size-4 rounded-full bg-white shadow-sm transition-transform',
                                  down ? 'translate-x-5' : 'translate-x-1',
                                )}
                              />
                            </button>
                          </div>
                          {down && (
                            <div className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-[10px] text-amber-900 leading-relaxed">
                              Deliveries to {dept.name} are failing on purpose and retrying with increasing delays until the switch is turned off.
                            </div>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
          </div>

          {/* deliveries table */}
          <Card className="mt-6 rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
                  <Activity className="size-4 text-muted-foreground" /> Webhook deliveries
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">Each payload is HMAC-signed per department; retries are idempotent on the department side.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Tabs
                  value={statusFilter}
                  onChange={setStatusFilter}
                  tabs={[
                    { value: 'all', label: 'All' },
                    { value: 'pending', label: 'Pending', count: stats?.counts.pending },
                    { value: 'delivered', label: 'Delivered', count: stats?.counts.delivered },
                  ]}
                />
                <select
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  className="h-9 rounded-xl border border-border bg-card px-3 text-xs focus-ring min-w-[8rem]"
                >
                  <option value="all">All departments</option>
                  {departments.map((d) => (
                    <option key={d.code} value={d.code}>
                      {d.code} · {d.name}
                    </option>
                  ))}
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Event type or key…" className="pl-9 h-9 w-48 rounded-xl text-xs" />
                </div>
              </div>
            </div>

            {loading && deliveries.length === 0 ? (
              <div className="p-5 space-y-3">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-11 rounded-xl" />
                ))}
              </div>
            ) : visible.length === 0 ? (
              <EmptyState
                icon={<Landmark className="size-5" />}
                title={deliveries.length === 0 ? 'No department deliveries yet' : 'No deliveries match these filters'}
                description={
                  deliveries.length === 0
                    ? 'When a result revision is published, each recruiting department receives the merit list for its posts as a signed webhook.'
                    : 'Try another status, department or clear the search.'
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Department</Th>
                    <Th>Event</Th>
                    <Th>Status</Th>
                    <Th align="right">Attempts</Th>
                    <Th>Next attempt</Th>
                    <Th>Delivered</Th>
                    <Th>Last note</Th>
                    <Th align="right">Payload</Th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((d) => (
                    <tr key={d.id} className="hover:bg-muted/20 transition-colors align-top">
                      <Td>
                        <Badge tone="primary" className="font-mono">
                          {d.code}
                        </Badge>
                      </Td>
                      <Td>
                        <div className="text-xs font-medium">{d.eventType}</div>
                        <div className="font-mono text-[10px] text-muted-foreground">{d.eventKey}</div>
                      </Td>
                      <Td>
                        <Badge tone={d.status === 'delivered' ? 'success' : statusTone(d.status)} dot>
                          {titleCase(d.status)}
                        </Badge>
                        {d.status === 'pending' && isDown(d.code) && (
                          <div className="text-[10px] text-amber-700 mt-1 inline-flex items-center gap-1">
                            <AlertTriangle className="size-3" /> outage simulated
                          </div>
                        )}
                      </Td>
                      <Td align="right" className="tabular text-xs font-medium">
                        {fmtNumber(d.attempts)}
                      </Td>
                      <Td className="text-[11px] text-muted-foreground whitespace-nowrap">
                        {d.status === 'pending' && d.nextAttemptAt ? (
                          <span title={fmtDateTime(d.nextAttemptAt)}>{timeAgo(d.nextAttemptAt)}</span>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td className="text-[11px] text-muted-foreground whitespace-nowrap">
                        {d.deliveredAt ? fmtDateTime(d.deliveredAt) : '—'}
                      </Td>
                      <Td className="max-w-[15rem]">
                        {d.lastError ? (
                          <span className="text-[11px] text-destructive leading-relaxed line-clamp-2" title={d.lastError}>
                            {d.lastError}
                          </span>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">—</span>
                        )}
                      </Td>
                      <Td align="right">
                        <Button variant="outline" size="sm" className="rounded-lg h-7 text-[11px]" onClick={() => setViewPayload(d)}>
                          <FileJson2 className="size-3.5" /> View
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
              <span>
                Showing {fmtNumber(visible.length)} of {fmtNumber(deliveries.length)} deliver(ies)
                {(stats?.counts.pending ?? 0) > 0 ? ' · refreshing every 5s while pending' : ''}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> HMAC-SHA256 signed per department · exponential backoff · never gives up
              </span>
            </div>
          </Card>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              {
                icon: <RotateCcw className="size-4" />,
                title: 'Exponential backoff',
                body: 'A failed delivery retries with a growing delay, bounded by the configured maximum. Outages never lose a payload.',
              },
              {
                icon: <ShieldCheck className="size-4" />,
                title: 'Signed payloads',
                body: 'Every webhook carries an HMAC signature computed with that department’s secret so the receiver can trust the body.',
              },
              {
                icon: <Users className="size-4" />,
                title: 'Post-aware routing',
                body: 'Each department receives only the merit entries for the posts it recruits for, not the entire state merit list.',
              },
            ].map((c) => (
              <Card key={c.title} className="rounded-2xl">
                <CardContent className="p-5 flex items-start gap-3">
                  <div className="size-9 rounded-xl bg-accent text-accent-foreground flex items-center justify-center shrink-0">{c.icon}</div>
                  <div>
                    <div className="text-sm font-medium">{c.title}</div>
                    <div className="text-xs text-muted-foreground leading-relaxed mt-1">{c.body}</div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}

      <Modal
        open={viewPayload !== null}
        onClose={() => setViewPayload(null)}
        title={viewPayload ? `${viewPayload.code} · ${viewPayload.eventType}` : 'Delivery payload'}
        description={viewPayload ? `${viewPayload.eventKey} · ${titleCase(viewPayload.status)} · attempt(s) ${viewPayload.attempts}` : undefined}
        size="lg"
        footer={
          <>
            {viewPayload?.lastError && (
              <div className="mr-auto text-[11px] text-destructive flex items-center gap-1.5 truncate">
                <AlertTriangle className="size-3.5 shrink-0" /> {viewPayload.lastError}
              </div>
            )}
            <Button variant="outline" className="rounded-xl" onClick={() => setViewPayload(null)}>
              Close
            </Button>
          </>
        }
      >
        {viewPayload && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={viewPayload.status === 'delivered' ? 'success' : 'warning'} dot>
                {titleCase(viewPayload.status)}
              </Badge>
              <Badge tone="neutral">Delivery {viewPayload.id.slice(0, 8)}…</Badge>
              {viewPayload.nextAttemptAt && viewPayload.status === 'pending' && (
                <Badge tone="warning">
                  <Clock3 className="size-3" /> next {fmtDateTime(viewPayload.nextAttemptAt)}
                </Badge>
              )}
              <CopyButton text={JSON.stringify(viewPayload.payload, null, 2)} label="Copy JSON" />
            </div>
            <pre className="rounded-xl border border-border/70 bg-muted/25 p-4 text-[11px] font-mono leading-relaxed overflow-auto max-h-[55vh] scrollbar-thin">
              {JSON.stringify(viewPayload.payload, null, 2)}
            </pre>
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-[11px] text-muted-foreground leading-relaxed">
              Signature header: <span className="font-mono">x-parikshahub-signature: sha256=&lt;hmac&gt;</span>, computed over the exact JSON body with the department’s shared secret.
            </div>
          </div>
        )}
      </Modal>
    </AppPage>
  );
}
