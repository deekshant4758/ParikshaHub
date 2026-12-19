import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  BookOpen,
  Boxes,
  CheckCircle2,
  Clock3,
  Cloud,
  Database,
  FileCode2,
  Gauge,
  HardDrive,
  HeartPulse,
  Layers,
  ListChecks,
  Play,
  Radio,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Terminal,
  Timer,
  Workflow,
  XCircle,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, timeAgo, titleCase, toLocalInputValue } from '../lib/format';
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
  Field,
  Input,
  PageHeader,
  Skeleton,
  StatCard,
  Table,
  Td,
  Th,
  useToast,
} from '../components/ui';

interface Health {
  ok: boolean;
  checks: Record<string, boolean>;
  time: string;
  traceId: string;
}

interface Meta {
  name: string;
  board: string;
  cycle: string;
  demoData: boolean;
  latestAllocationRun: null | { id: string; runAt: string; allocated: number; unallocated: number } | Record<string, unknown>;
  publishedRevision: null | { revisionNo: number; publishedAt: string; status: string } | Record<string, unknown>;
  scheduledRevision: null | { revisionNo: number; announcedAt: string; status: string } | Record<string, unknown>;
}

interface ClockState {
  now: string;
  fixed: string | null;
}

const TABLES_GROUPS: Array<{ title: string; icon: typeof Database; tables: string[]; tone: string }> = [
  { title: 'Applications & fees', icon: Database, tone: 'bg-sky-50 text-sky-700 border-sky-200/70', tables: ['applicants', 'payments'] },
  { title: 'Centres & allocation', icon: Boxes, tone: 'bg-emerald-50 text-emerald-700 border-emerald-200/70', tables: ['centres', 'centre_shifts', 'allocations'] },
  { title: 'Admission', icon: Layers, tone: 'bg-violet-50 text-violet-700 border-violet-200/70', tables: ['admit_cards', 'admit_card_batches'] },
  { title: 'Evaluation', icon: Gauge, tone: 'bg-amber-50 text-amber-700 border-amber-200/70', tables: ['sheets', 'scores', 'normalisation_versions'] },
  { title: 'Results', icon: ListChecks, tone: 'bg-rose-50 text-rose-700 border-rose-200/70', tables: ['result_revisions', 'result_entries', 'objections'] },
  { title: 'Messaging & platform', icon: Radio, tone: 'bg-slate-100 text-slate-700 border-slate-200/70', tables: ['notifications', 'department_deliveries', 'outbox', 'processed_events'] },
];

const CHECKS: Array<{ key: string; label: string; icon: typeof Database; detail: string }> = [
  { key: 'postgres', label: 'PostgreSQL', icon: Database, detail: 'Primary system of record · Drizzle migrations' },
  { key: 'redis', label: 'Redis', icon: Server, detail: 'Job queues, priority lanes and distributed locks' },
  { key: 'rabbitmq', label: 'RabbitMQ', icon: Radio, detail: 'Domain event bus · transactional outbox relay' },
  { key: 'objectStorage', label: 'Object storage', icon: Cloud, detail: 'S3-compatible store for admit card PDFs' },
];

export default function Engineering() {
  const { user } = useAuth();
  const toast = useToast();
  const canOps = can.ops(user?.role);

  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<unknown>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [dbStats, setDbStats] = useState<Record<string, number> | null>(null);
  const [clock, setClock] = useState<ClockState | null>(null);
  const [clockError, setClockError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [clockInput, setClockInput] = useState('');
  const [savingClock, setSavingClock] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    setHealthError(null);
    setClockError(null);
    try {
      const [h, m, db] = await Promise.all([
        api.get<Health>('/api/health', { token: null }).catch((e) => {
          setHealthError(e);
          return null;
        }),
        api.get<Meta>('/api/meta', { token: null }).catch(() => null),
        api.get<Record<string, number>>('/api/admin/db-stats').catch(() => null),
      ]);
      setHealth(h);
      setMeta(m);
      setDbStats(db);
      if (canOps) {
        try {
          const c = await api.get<ClockState>('/api/admin/clock');
          setClock(c);
        } catch (e) {
          setClockError(e);
        }
      }
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [canOps]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setClockNow(now: string | null) {
    setSavingClock(true);
    try {
      const res = await api.post<ClockState>('/api/admin/clock', { now });
      setClock({ now: res.now, fixed: res.fixed });
      toast.success(now ? 'Platform clock frozen' : 'Platform clock reset', now ? `All deadlines, publication minutes and expiries now read ${fmtDateTime(now)}.` : 'The platform is back on real wall-clock time.');
      await load(true);
    } catch (e) {
      toast.error('Could not change the clock', e instanceof Error ? e.message : String(e));
    } finally {
      setSavingClock(false);
    }
  }

  function submitClock(e: FormEvent) {
    e.preventDefault();
    if (!clockInput) {
      toast.error('Choose a date and time', 'Pick a local time to freeze the platform clock.');
      return;
    }
    const d = new Date(clockInput);
    if (Number.isNaN(d.getTime())) {
      toast.error('Invalid time', 'Use a valid date and time.');
      return;
    }
    void setClockNow(d.toISOString());
  }

  function freezeMinutes(mins: number) {
    const d = new Date(Date.now() + mins * 60_000);
    setClockInput(toLocalInputValue(d));
    void setClockNow(d.toISOString());
  }

  const tableTotal = useMemo(() => Object.values(dbStats ?? {}).reduce((a, b) => a + b, 0), [dbStats]);

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Terminal className="size-4" /> Engineering & operations
          </>
        }
        title="System health & tools"
        description="Live dependency checks, storage footprint, the injectable platform clock and the commands that exercise the core invariants."
        actions={
          <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      {/* health */}
      <div className="mt-6 grid gap-4 lg:grid-cols-[1.05fr_.95fr] items-stretch">
        <Card className={cn('rounded-2xl', health?.ok ? 'border-emerald-200/80' : health ? 'border-amber-300/80' : undefined)}>
          <CardHeader
            icon={<HeartPulse className="size-4" />}
            title="Platform health"
            description="Live probe of the backing services. The API reports degraded if a critical dependency is unreachable."
            action={
              health ? (
                <Badge tone={health.ok ? 'success' : 'warning'} dot>
                  {health.ok ? 'All systems go' : 'Degraded'}
                </Badge>
              ) : (
                <Badge tone="danger" dot>
                  Unreachable
                </Badge>
              )
            }
          />
          <CardContent className="pt-0">
            {healthError && !health ? (
              <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-3 text-xs text-destructive flex items-start gap-2">
                <XCircle className="size-4 shrink-0 mt-0.5" /> Could not reach the health endpoint. Check that the API is running.
              </div>
            ) : loading && !health ? (
              <div className="grid sm:grid-cols-2 gap-3">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-20 rounded-xl" />
                ))}
              </div>
            ) : health ? (
              <>
                <div className="grid sm:grid-cols-2 gap-3">
                  {CHECKS.map((c) => {
                    const ok = Boolean(health.checks[c.key]);
                    const Icon = c.icon;
                    return (
                      <div
                        key={c.key}
                        className={cn(
                          'rounded-xl border p-3.5 flex items-start gap-3',
                          ok ? 'border-emerald-200/70 bg-emerald-50/40' : 'border-amber-300/70 bg-amber-50/50',
                        )}
                      >
                        <div className={cn('size-9 rounded-xl flex items-center justify-center shrink-0', ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800')}>
                          <Icon className="size-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium">{c.label}</span>
                            {ok ? <CheckCircle2 className="size-4 text-emerald-600 shrink-0" /> : <XCircle className="size-4 text-amber-700 shrink-0" />}
                          </div>
                          <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{c.detail}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-4 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock3 className="size-3.5" /> Server time {fmtDateTime(health.time)}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="size-3.5 text-primary" /> Probe trace <span className="font-mono">{health.traceId.slice(0, 14)}…</span>
                  </span>
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>

        {/* deployment / meta */}
        <Card className="rounded-2xl">
          <CardHeader
            icon={<Server className="size-4" />}
            title="Deployment profile"
            description="Everything runs in one backend service with worker lanes in-process, backed by free-tier managed services."
            action={<Badge tone="primary">Single-container ready</Badge>}
          />
          <CardContent className="pt-0">
            {loading && !meta ? (
              <div className="space-y-3">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-10 rounded-xl" />
                ))}
              </div>
            ) : meta ? (
              <div className="space-y-2.5">
                {[
                  { k: 'Platform', v: meta.name },
                  { k: 'Board', v: meta.board },
                  { k: 'Cycle', v: meta.cycle },
                  { k: 'Data', v: meta.demoData ? 'Demo dataset + simulators' : 'Live' },
                  {
                    k: 'Latest allocation run',
                    v: meta.latestAllocationRun
                      ? `v${String((meta.latestAllocationRun as { runNo?: number }).runNo ?? '')} · ${fmtDateTime(String((meta.latestAllocationRun as { createdAt?: string }).createdAt ?? ''))}`
                      : 'Not run yet',
                  },
                  {
                    k: 'Published revision',
                    v: meta.publishedRevision ? `v${String((meta.publishedRevision as { revisionNo?: number }).revisionNo)} · ${fmtDateTime(String((meta.publishedRevision as { publishedAt?: string }).publishedAt ?? ''))}` : 'None yet',
                  },
                  {
                    k: 'Scheduled revision',
                    v: meta.scheduledRevision ? `v${String((meta.scheduledRevision as { revisionNo?: number }).revisionNo)} · opens ${fmtDateTime(String((meta.scheduledRevision as { announcedAt?: string }).announcedAt ?? ''))}` : 'None',
                  },
                ].map((r) => (
                  <div key={r.k} className="flex items-center justify-between gap-4 rounded-xl border border-border/70 bg-background/50 px-3.5 py-2.5">
                    <span className="text-[11px] text-muted-foreground">{r.k}</span>
                    <span className="text-xs font-medium text-right truncate">{r.v}</span>
                  </div>
                ))}
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {[
                    { label: 'API', icon: Workflow, value: 'Express + TS' },
                    { label: 'Workers', icon: Settings2, value: 'BullMQ lanes' },
                    { label: 'Storage', icon: HardDrive, value: 'S3-compatible' },
                  ].map((s) => (
                    <div key={s.label} className="rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5 text-center">
                      <s.icon className="size-4 mx-auto text-muted-foreground" />
                      <div className="text-[10px] text-muted-foreground mt-1">{s.label}</div>
                      <div className="text-[11px] font-medium mt-0.5">{s.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <EmptyState icon={<Server className="size-5" />} title="Meta unavailable" />
            )}
          </CardContent>
        </Card>
      </div>

      {/* clock */}
      <Card className="mt-6 rounded-2xl">
        <CardHeader
          icon={<Timer className="size-4" />}
          title="Injectable platform clock"
          description="Every deadline, publication minute, fee expiry and retry time reads through the platform clock. Freeze it to test scheduled results or backoff without waiting."
          action={
            clock ? (
              <Badge tone={clock.fixed ? 'warning' : 'success'} dot>
                {clock.fixed ? 'Frozen' : 'Live wall clock'}
              </Badge>
            ) : canOps ? (
              <Badge tone="neutral">Loading</Badge>
            ) : (
              <Badge tone="neutral">Ops only</Badge>
            )
          }
        />
        <CardContent className="pt-0">
          {!canOps ? (
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs text-muted-foreground">
              Controlling the platform clock requires admin or controller. Current server time is shown in the health panel above.
            </div>
          ) : clockError && !clock ? (
            <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-3 text-xs text-destructive flex items-start gap-2">
              <XCircle className="size-4 shrink-0 mt-0.5" /> Could not read the platform clock.
            </div>
          ) : clock ? (
            <div className="grid lg:grid-cols-[.9fr_1.1fr] gap-5 items-start">
              <div className="rounded-xl border border-border/70 bg-muted/25 p-4">
                <div className="text-[11px] text-muted-foreground">Effective platform time</div>
                <div className="font-mono font-semibold text-2xl tracking-tight mt-1 tabular">{fmtDateTime(clock.now)}</div>
                <div className="text-[11px] text-muted-foreground mt-1.5">
                  {clock.fixed ? (
                    <>
                      Frozen from real time · {timeAgo(clock.now)} relative to wall clock
                    </>
                  ) : (
                    'Matches real time; nothing is frozen.'
                  )}
                </div>
                {clock.fixed && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
                    Scheduled result revisions only publish once they reach their announced minute. Freeze the clock at or after that minute and press <span className="font-medium">Publish
                    due</span> on the Results page to release them.
                  </div>
                )}
              </div>
              <div className="space-y-4">
                <form onSubmit={submitClock} className="flex flex-wrap items-end gap-2.5">
                  <Field label="Set platform clock to" hint="Local date & time" className="flex-1 min-w-[12rem]">
                    <Input type="datetime-local" value={clockInput} onChange={(e) => setClockInput(e.target.value)} className="h-10 rounded-xl" disabled={savingClock} />
                  </Field>
                  <Button type="submit" className="rounded-xl h-10" loading={savingClock} disabled={!clockInput}>
                    <Clock3 className="size-4" /> Freeze
                  </Button>
                  <Button type="button" variant="outline" className="rounded-xl h-10" loading={savingClock} disabled={!clock.fixed} onClick={() => void setClockNow(null)}>
                    Use real time
                  </Button>
                </form>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" className="rounded-lg" disabled={savingClock} onClick={() => freezeMinutes(2)}>
                    <Timer className="size-3.5" /> Freeze at +2 minutes
                  </Button>
                  <Button type="button" variant="outline" size="sm" className="rounded-lg" disabled={savingClock} onClick={() => freezeMinutes(60)}>
                    <Timer className="size-3.5" /> Freeze at +1 hour
                  </Button>
                  <Button type="button" variant="outline" size="sm" className="rounded-lg" disabled={savingClock} onClick={() => void setClockNow(new Date().toISOString())}>
                    <Clock3 className="size-3.5" /> Sync to now
                  </Button>
                </div>
                {clock.fixed && (
                  <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-[11px] text-destructive flex items-start gap-2 leading-relaxed">
                    <Settings2 className="size-3.5 shrink-0 mt-0.5" /> Remember to switch back to real time when finished testing; a frozen clock delays due-date expiry, publication
                    minutes and retry schedules for everyone.
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* db stats */}
      <div className="mt-6">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div>
            <h2 className="font-semibold text-xl tracking-tight flex items-center gap-2">
              <Database className="size-5 text-muted-foreground" /> Database footprint
            </h2>
            <p className="text-sm text-muted-foreground mt-1">Rows per core table — a quick sanity check that demo data and pipeline activity are present.</p>
          </div>
          {dbStats && <Badge tone="primary">{fmtNumber(tableTotal)} total rows</Badge>}
        </div>
        {loading && !dbStats ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-44 rounded-2xl" />
            ))}
          </div>
        ) : !dbStats ? (
          <Card className="rounded-2xl">
            <EmptyState icon={<Database className="size-5" />} title="Database stats unavailable" description="Row counts are visible to signed-in staff roles." />
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {TABLES_GROUPS.map((g) => {
              const Icon = g.icon;
              const rows = g.tables.map((t) => ({ table: t, n: dbStats[t] ?? 0 }));
              const subtotal = rows.reduce((a, b) => a + b.n, 0);
              return (
                <Card key={g.title} className="rounded-2xl">
                  <CardContent className="p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className={cn('size-10 rounded-xl border flex items-center justify-center', g.tone)}>
                          <Icon className="size-5" />
                        </div>
                        <div>
                          <div className="font-semibold text-sm tracking-tight">{g.title}</div>
                          <div className="text-[11px] text-muted-foreground">Service-owned tables</div>
                        </div>
                      </div>
                      <span className="font-semibold text-lg tabular">{fmtNumber(subtotal)}</span>
                    </div>
                    <div className="mt-4 rounded-xl border border-border/70 overflow-hidden">
                      <Table>
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r.table} className="border-b border-border/50 last:border-0">
                              <Td className="py-2.5">
                                <span className="font-mono text-[11px] text-muted-foreground">{r.table}</span>
                              </Td>
                              <Td align="right" className="py-2.5">
                                <span className="font-semibold text-xs tabular">{fmtNumber(r.n)}</span>
                              </Td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* architecture & commands */}
      <div className="mt-8 grid gap-4 lg:grid-cols-[1.1fr_.9fr] items-start">
        <Card className="rounded-2xl">
          <CardHeader icon={<BookOpen className="size-4" />} title="Architecture at a glance" description="Modular monolith with service-owned data, async work via queues and a transactional outbox." />
          <CardContent className="pt-0 space-y-3">
            {[
              { icon: <Activity className="size-4" />, title: 'Synchronous commands', body: 'Express routes validate input with Zod, run one database transaction and append audit rows plus outbox events in that same commit.' },
              { icon: <Layers className="size-4" />, title: 'Background workers', body: 'BullMQ on Redis runs PDF generation, scoring, manual re-scoring, notification dispatch and department webhooks with retries and priority lanes.' },
              { icon: <Radio className="size-4" />, title: 'Event fan-out', body: 'The outbox relay publishes to RabbitMQ topic exchanges. Consumers keep a processed-events inbox so redelivery is harmless.' },
              { icon: <ShieldCheck className="size-4" />, title: 'Core invariants', body: 'Unique constraints and transactional locks enforce one active admit card, one payment per candidate, idempotent callbacks and immutable answer key versions.' },
            ].map((b) => (
              <div key={b.title} className="flex gap-3">
                <div className="size-8 rounded-lg bg-accent text-accent-foreground flex items-center justify-center shrink-0">{b.icon}</div>
                <div>
                  <div className="text-xs font-medium">{b.title}</div>
                  <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{b.body}</div>
                </div>
              </div>
            ))}
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-[11px] text-muted-foreground leading-relaxed">
              Full details live in the repository: <span className="font-mono text-foreground">docs/solution.md</span>, <span className="font-mono text-foreground">docs/events.md</span>,{' '}
              <span className="font-mono text-foreground">docs/operations.md</span> and <span className="font-mono text-foreground">docs/openapi.yaml</span>.
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardHeader icon={<Terminal className="size-4" />} title="Verification commands" description="Run these from the repository root to exercise the platform end to end." />
          <CardContent className="pt-0 space-y-3">
            {[
              { label: 'Start the whole platform locally', cmd: 'docker compose up --build' },
              { label: 'Seed demo data', cmd: 'FORCE_SEED=1 npm run db:seed' },
              { label: 'Core test suite', cmd: 'npm test' },
              { label: 'All 18 specification scenarios', cmd: 'npm run scenarios' },
              { label: 'Load test (read-heavy result day)', cmd: 'npm run loadtest' },
            ].map((c) => (
              <div key={c.label} className="rounded-xl border border-border/70 bg-[#0d1926] text-slate-100 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider text-sky-300 font-medium">{c.label}</span>
                  <CopyButton text={c.cmd} label="Copy" />
                </div>
                <div className="font-mono text-xs mt-1.5 break-all text-slate-200">$ {c.cmd}</div>
              </div>
            ))}
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-[11px] text-muted-foreground leading-relaxed flex items-start gap-2">
              <Play className="size-3.5 shrink-0 mt-0.5 text-primary" />
              <span>
                Demo staff accounts: <span className="font-mono text-foreground">admin</span> / <span className="font-mono text-foreground">pariksha-admin</span>,{' '}
                <span className="font-mono text-foreground">controller</span> / <span className="font-mono text-foreground">pariksha-controller</span>,{' '}
                <span className="font-mono text-foreground">finance</span> / <span className="font-mono text-foreground">pariksha-finance</span>,{' '}
                <span className="font-mono text-foreground">examiner</span> / <span className="font-mono text-foreground">pariksha-examiner</span>.
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppPage>
  );
}
