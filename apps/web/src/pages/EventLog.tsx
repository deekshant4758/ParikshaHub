import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Braces,
  Clock3,
  FileSearch,
  Gauge,
  History,
  Radio,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, shortId, timeAgo, titleCase } from '../lib/format';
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

interface OutboxEvent {
  id: string;
  event_type: string;
  version: number;
  aggregate_id: string;
  trace_id: string;
  payload: Record<string, unknown>;
  published_at: string | null;
  attempts: number;
  created_at: string;
}

interface OutboxResponse {
  counts: { unpublished: number; total: number };
  events: OutboxEvent[];
}

interface AuditRow {
  id: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  detail: Record<string, unknown> | null;
  trace_id?: string;
  created_at: string;
}

interface TraceResponse {
  traceId: string;
  audit: AuditRow[];
  events: Array<Pick<OutboxEvent, 'id' | 'event_type' | 'version' | 'aggregate_id' | 'trace_id' | 'published_at' | 'created_at'>>;
}

type TabKey = 'outbox' | 'audit' | 'trace' | 'simulator';

export default function EventLog() {
  const { user } = useAuth();
  const toast = useToast();
  const canOps = can.ops(user?.role);
  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState<TabKey>('outbox');
  const [outbox, setOutbox] = useState<OutboxResponse | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [sim, setSim] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [simError, setSimError] = useState<unknown>(null);
  const [flushing, setFlushing] = useState<string | null>(null);

  // filters
  const [eventFilter, setEventFilter] = useState('all');
  const [onlyPending, setOnlyPending] = useState(false);
  const [search, setSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [eventModal, setEventModal] = useState<OutboxEvent | null>(null);
  const [auditModal, setAuditModal] = useState<AuditRow | null>(null);

  // trace
  const [traceInput, setTraceInput] = useState('');
  const [trace, setTrace] = useState<TraceResponse | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  // simulator editing
  const [edits, setEdits] = useState<Record<string, string | boolean>>({});
  const [savingSim, setSavingSim] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [ob, au] = await Promise.all([
        api.get<OutboxResponse>('/api/admin/outbox'),
        api.get<{ entries: AuditRow[] }>(`/api/admin/audit${qs({ limit: 200 })}`),
      ]);
      setOutbox(ob);
      setAudit(au.entries);
      if (canOps) {
        try {
          const s = await api.get<Record<string, unknown>>('/api/admin/simulator');
          setSim(s);
          setSimError(null);
        } catch (e) {
          setSimError(e);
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

  async function flush(all: boolean) {
    setFlushing(all ? 'all' : 'one');
    try {
      const res = await api.post<{ published: number }>(all ? '/api/admin/outbox/flush-all' : '/api/admin/outbox/flush');
      toast.success('Outbox flushed', `${fmtNumber(res.published)} event(s) handed to the broker.`);
      await load(true);
    } catch (e) {
      toast.error('Flush failed', e instanceof Error ? e.message : String(e));
    } finally {
      setFlushing(null);
    }
  }

  async function lookupTrace(e?: FormEvent, explicit?: string) {
    e?.preventDefault();
    const id = (explicit ?? traceInput).trim();
    if (!id) return;
    setTab('trace');
    setTraceInput(id);
    setTraceLoading(true);
    setTraceError(null);
    try {
      const res = await api.get<TraceResponse>(`/api/admin/traces/${encodeURIComponent(id)}`);
      setTrace(res);
    } catch (err) {
      setTrace(null);
      setTraceError(err instanceof Error ? err.message : String(err));
    } finally {
      setTraceLoading(false);
    }
  }

  const eventTypes = useMemo(() => {
    const m = new Map<string, number>();
    for (const ev of outbox?.events ?? []) m.set(ev.event_type, (m.get(ev.event_type) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [outbox]);

  const visibleEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (outbox?.events ?? []).filter((ev) => {
      if (eventFilter !== 'all' && ev.event_type !== eventFilter) return false;
      if (onlyPending && ev.published_at) return false;
      if (!q) return true;
      return `${ev.event_type} ${ev.aggregate_id} ${ev.trace_id} ${JSON.stringify(ev.payload ?? {})}`.toLowerCase().includes(q);
    });
  }, [outbox, eventFilter, onlyPending, search]);

  const visibleAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return audit;
    return audit.filter((a) => `${a.actor} ${a.action} ${a.entity} ${a.entity_id ?? ''} ${a.trace_id ?? ''}`.toLowerCase().includes(q));
  }, [audit, auditSearch]);

  const published = outbox ? outbox.counts.total - outbox.counts.unpublished : 0;

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Radio className="size-4" /> Platform observability
          </>
        }
        title="Event log & audit trail"
        description="Domain events are written to a transactional outbox in the same commit as state changes, then relayed to the broker. Every action is auditable by trace."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button variant="outline" className="rounded-xl" onClick={() => void flush(false)} loading={flushing === 'one'} disabled={!outbox || flushing !== null}>
              <Send className="size-4" /> Flush batch
            </Button>
            <Button className="rounded-xl" onClick={() => void flush(true)} loading={flushing === 'all'} disabled={!canOps || flushing !== null} title={!canOps ? 'Requires admin or controller' : undefined}>
              <Sparkles className="size-4" /> Flush all pending
            </Button>
          </>
        }
      />

      <div className="mt-6 grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Outbox events"
          value={loading && !outbox ? '—' : fmtNumber(outbox?.counts.total ?? 0)}
          icon={<Radio className="size-4" />}
          hint="Written atomically with the state change"
        />
        <StatCard
          label="Published to broker"
          value={loading && !outbox ? '—' : fmtNumber(published)}
          icon={<ArrowRightLeft className="size-4" />}
          tone="success"
          hint="Outbox relay delivered downstream"
        />
        <StatCard
          label="Unpublished"
          value={loading && !outbox ? '—' : fmtNumber(outbox?.counts.unpublished ?? 0)}
          icon={<Clock3 className="size-4" />}
          tone={(outbox?.counts.unpublished ?? 0) > 0 ? 'warning' : 'default'}
          hint={(outbox?.counts.unpublished ?? 0) > 0 ? 'Waiting for the relay or flush' : 'Relay is caught up'}
        />
        <StatCard
          label="Audit entries loaded"
          value={loading && audit.length === 0 ? '—' : fmtNumber(audit.length)}
          icon={<History className="size-4" />}
          tone="primary"
          hint="Newest 200 recorded actions"
        />
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as TabKey)}
          tabs={[
            { value: 'outbox', label: 'Outbox events', count: outbox?.events.length },
            { value: 'audit', label: 'Audit log', count: audit.length },
            { value: 'trace', label: 'Trace explorer' },
            { value: 'simulator', label: 'Simulator' },
          ]}
        />
        {Boolean(simError) && tab === 'simulator' && (
          <Badge tone="warning">
            <AlertTriangle className="size-3" /> Simulator config is unavailable to your role
          </Badge>
        )}
      </div>

      {error && !outbox ? (
        <Card className="mt-4 rounded-2xl">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : (
        <div className="mt-4">
          {/* ------------------------------- outbox ------------------------------- */}
          {tab === 'outbox' && (
            <Card className="rounded-2xl overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
                    <Radio className="size-4 text-muted-foreground" /> Transactional outbox
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">Newest 200 events. Click a row to inspect the full payload and envelope.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={eventFilter}
                    onChange={(e) => setEventFilter(e.target.value)}
                    className="h-9 rounded-xl border border-border bg-card px-3 text-xs focus-ring min-w-[11rem]"
                  >
                    <option value="all">All event types</option>
                    {eventTypes.map(([t, n]) => (
                      <option key={t} value={t}>
                        {t} ({n})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setOnlyPending((v) => !v)}
                    className={cn(
                      'h-9 rounded-xl border px-3 text-xs font-medium transition-colors inline-flex items-center gap-1.5',
                      onlyPending ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-border bg-card text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Clock3 className="size-3.5" /> Pending only
                  </button>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                    <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Aggregate, trace, payload…" className="pl-9 h-9 w-52 rounded-xl text-xs" />
                  </div>
                </div>
              </div>

              {loading && !outbox ? (
                <div className="p-5 space-y-3">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-11 rounded-xl" />
                  ))}
                </div>
              ) : visibleEvents.length === 0 ? (
                <EmptyState
                  icon={<Radio className="size-5" />}
                  title={(outbox?.events.length ?? 0) === 0 ? 'Outbox is empty' : 'No events match these filters'}
                  description={
                    (outbox?.events.length ?? 0) === 0
                      ? 'Every state-changing command appends its domain event here in the same database transaction.'
                      : 'Try another event type or clear the search and pending toggle.'
                  }
                />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Event</Th>
                      <Th>Version</Th>
                      <Th>Aggregate</Th>
                      <Th>Trace</Th>
                      <Th>Relay status</Th>
                      <Th>Created</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleEvents.map((ev) => (
                      <tr key={ev.id} className="cursor-pointer hover:bg-muted/20 transition-colors" onClick={() => setEventModal(ev)}>
                        <Td>
                          <span className="font-mono text-xs font-medium text-primary">{ev.event_type}</span>
                        </Td>
                        <Td>
                          <Badge tone={ev.version === 1 ? 'neutral' : 'violet'} className="font-mono">
                            v{ev.version}
                          </Badge>
                        </Td>
                        <Td>
                          <span className="font-mono text-[11px] text-muted-foreground" title={ev.aggregate_id}>
                            {shortId(ev.aggregate_id, 12)}
                          </span>
                        </Td>
                        <Td>
                          <span className="font-mono text-[11px] text-muted-foreground">{shortId(ev.trace_id, 12)}</span>
                        </Td>
                        <Td>
                          {ev.published_at ? (
                            <Badge tone="success" dot>
                              Published
                            </Badge>
                          ) : (
                            <Badge tone="warning" dot>
                              Pending · {ev.attempts} attempt(s)
                            </Badge>
                          )}
                        </Td>
                        <Td className="text-[11px] text-muted-foreground whitespace-nowrap">
                          <span title={fmtDateTime(ev.created_at)}>{timeAgo(ev.created_at)}</span>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
                <span>
                  Showing {fmtNumber(visibleEvents.length)} of {fmtNumber(outbox?.events.length ?? 0)} loaded event(s)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="size-3.5 text-primary" /> At-least-once delivery · consumers are idempotent via processed events inbox
                </span>
              </div>
            </Card>
          )}

          {/* ------------------------------- audit ------------------------------- */}
          {tab === 'audit' && (
            <Card className="rounded-2xl overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
                    <History className="size-4 text-muted-foreground" /> Audit trail
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">Who did what, to which entity, under which trace. Newest 200 actions.</p>
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <Input value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} placeholder="Actor, action, entity…" className="pl-9 h-9 w-60 rounded-xl text-xs" />
                </div>
              </div>
              {loading && audit.length === 0 ? (
                <div className="p-5 space-y-3">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-11 rounded-xl" />
                  ))}
                </div>
              ) : visibleAudit.length === 0 ? (
                <EmptyState icon={<History className="size-5" />} title={audit.length === 0 ? 'No audited actions yet' : 'No audit entries match that search'} />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>When</Th>
                      <Th>Actor</Th>
                      <Th>Action</Th>
                      <Th>Entity</Th>
                      <Th>Trace</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleAudit.map((a) => (
                      <tr key={a.id} className="cursor-pointer hover:bg-muted/20 transition-colors" onClick={() => setAuditModal(a)}>
                        <Td className="text-[11px] text-muted-foreground whitespace-nowrap">
                          <span title={fmtDateTime(a.created_at)}>{fmtDateTime(a.created_at)}</span>
                        </Td>
                        <Td>
                          <Badge tone={a.actor === 'system' || a.actor === 'scheduler' ? 'neutral' : 'primary'}>{a.actor}</Badge>
                        </Td>
                        <Td>
                          <span className="font-mono text-xs font-medium">{a.action}</span>
                        </Td>
                        <Td>
                          <span className="text-xs">{a.entity}</span>
                          {a.entity_id && <span className="font-mono text-[10px] text-muted-foreground ml-2">{shortId(a.entity_id, 10)}</span>}
                        </Td>
                        <Td>
                          {a.trace_id ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void lookupTrace(undefined, a.trace_id);
                              }}
                              className="font-mono text-[11px] text-primary hover:underline"
                            >
                              {shortId(a.trace_id, 12)}
                            </button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
                <span>
                  Showing {fmtNumber(visibleAudit.length)} of {fmtNumber(audit.length)} audit entr{audit.length === 1 ? 'y' : 'ies'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="size-3.5 text-primary" /> Append-only · recorded in the same transaction as the change
                </span>
              </div>
            </Card>
          )}

          {/* ------------------------------- trace ------------------------------- */}
          {tab === 'trace' && (
            <div className="space-y-4">
              <Card className="rounded-2xl">
                <CardHeader
                  icon={<FileSearch className="size-4" />}
                  title="Trace explorer"
                  description="Every API request carries a trace id. Find every audit entry and domain event produced while handling it."
                />
                <CardContent className="pt-0">
                  <form onSubmit={(e) => void lookupTrace(e)} className="flex flex-wrap items-end gap-2.5">
                    <Field label="Trace id" hint="From a response header, event row, audit row or scenario output" className="flex-1 min-w-[16rem]">
                      <Input
                        value={traceInput}
                        onChange={(e) => setTraceInput(e.target.value)}
                        placeholder="e.g. trc_… or any trace id from the tables"
                        className="font-mono h-10 rounded-xl"
                        spellCheck={false}
                      />
                    </Field>
                    <Button type="submit" className="rounded-xl h-10" loading={traceLoading} disabled={!traceInput.trim()}>
                      <Search className="size-4" /> Look up trace
                    </Button>
                  </form>
                  {(outbox?.events.length ?? 0) > 0 && (
                    <div className="mt-4">
                      <div className="text-[11px] text-muted-foreground mb-1.5">Or pick a recent trace:</div>
                      <div className="flex flex-wrap gap-1.5">
                        {[...new Set((outbox?.events ?? []).map((e) => e.trace_id))].slice(0, 10).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => void lookupTrace(undefined, t)}
                            className={cn(
                              'font-mono text-[10px] rounded-full border px-2.5 py-1 transition-colors',
                              traceInput === t ? 'border-primary/30 bg-accent text-accent-foreground' : 'border-border/70 bg-muted/30 text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {shortId(t, 12)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {traceError && (
                <Card className="rounded-2xl">
                  <div className="p-4 rounded-2xl border border-destructive/20 bg-destructive/5 text-xs text-destructive flex items-start gap-2 m-4">
                    <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {traceError}
                  </div>
                </Card>
              )}

              {traceLoading && !trace ? (
                <div className="grid gap-4 lg:grid-cols-2">
                  <Skeleton className="h-64 rounded-2xl" />
                  <Skeleton className="h-64 rounded-2xl" />
                </div>
              ) : trace ? (
                <>
                  <div className="rounded-2xl border border-border/70 bg-card px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] text-muted-foreground">Trace</div>
                      <div className="font-mono text-sm font-medium break-all">{trace.traceId}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={trace.audit.length > 0 ? 'primary' : 'neutral'}>{trace.audit.length} audit</Badge>
                      <Badge tone={trace.events.length > 0 ? 'violet' : 'neutral'}>{trace.events.length} events</Badge>
                      <CopyButton text={trace.traceId} label="Copy trace id" />
                    </div>
                  </div>
                  <div className="grid gap-4 lg:grid-cols-2 items-start">
                    <Card className="rounded-2xl">
                      <CardHeader icon={<History className="size-4" />} title="Audit entries" description="Ordered oldest first" />
                      <CardContent className="pt-0">
                        {trace.audit.length === 0 ? (
                          <EmptyState icon={<History className="size-5" />} title="No audit entries" description="This trace did not write an audit record." className="py-10" />
                        ) : (
                          <ol className="relative border-l border-border/70 ml-2 space-y-4">
                            {trace.audit.map((a) => (
                              <li key={a.id} className="ml-4">
                                <span className="absolute -left-[5px] mt-1 size-2.5 rounded-full bg-primary ring-4 ring-card" />
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs font-medium">{a.action}</span>
                                  <Badge tone={a.actor === 'system' || a.actor === 'scheduler' ? 'neutral' : 'primary'}>{a.actor}</Badge>
                                </div>
                                <div className="text-[11px] text-muted-foreground mt-1">
                                  {a.entity}
                                  {a.entity_id ? ` · ${shortId(a.entity_id, 12)}` : ''} · {fmtDateTime(a.created_at)}
                                </div>
                                {a.detail && Object.keys(a.detail).length > 0 && (
                                  <pre className="mt-2 rounded-lg border border-border/70 bg-muted/25 p-2.5 text-[10px] font-mono overflow-auto max-h-40 scrollbar-thin">
                                    {JSON.stringify(a.detail, null, 2)}
                                  </pre>
                                )}
                              </li>
                            ))}
                          </ol>
                        )}
                      </CardContent>
                    </Card>
                    <Card className="rounded-2xl">
                      <CardHeader icon={<Radio className="size-4" />} title="Domain events" description="Written to the outbox in the same commit" />
                      <CardContent className="pt-0">
                        {trace.events.length === 0 ? (
                          <EmptyState icon={<Radio className="size-5" />} title="No events emitted" description="This trace did not append to the outbox." className="py-10" />
                        ) : (
                          <div className="space-y-2.5">
                            {trace.events.map((ev) => (
                              <div key={ev.id} className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono text-xs font-medium text-primary">{ev.event_type}</span>
                                  <div className="flex items-center gap-1.5">
                                    <Badge tone={ev.version === 1 ? 'neutral' : 'violet'} className="font-mono">
                                      v{ev.version}
                                    </Badge>
                                    <Badge tone={ev.published_at ? 'success' : 'warning'} dot>
                                      {ev.published_at ? 'Published' : 'Pending'}
                                    </Badge>
                                  </div>
                                </div>
                                <div className="text-[11px] text-muted-foreground mt-1.5">
                                  Aggregate <span className="font-mono">{shortId(ev.aggregate_id, 14)}</span> · {fmtDateTime(ev.created_at)}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  </div>
                </>
              ) : (
                <Card className="rounded-2xl">
                  <EmptyState
                    icon={<FileSearch className="size-5" />}
                    title="Enter a trace id to see its story"
                    description="A trace stitches together the API request, every command it ran, the audit entries recorded and the events appended to the outbox."
                  />
                </Card>
              )}
            </div>
          )}

          {/* ------------------------------- simulator ------------------------------- */}
          {tab === 'simulator' && (
            <Card className="rounded-2xl">
              <CardHeader
                icon={<SlidersHorizontal className="size-4" />}
                title="Simulator configuration"
                description="Deterministic knobs for the simulated SMS/WhatsApp vendors, payment gateway latency, delivery retries and department outages."
                action={isAdmin ? <Badge tone="success">Admin editable</Badge> : <Badge tone="neutral">Read-only</Badge>}
              />
              <CardContent className="pt-0">
                {simError ? (
                  <ErrorState error={simError} onRetry={() => void load(true)} />
                ) : loading && !sim ? (
                  <div className="space-y-2.5">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <Skeleton key={i} className="h-11 rounded-xl" />
                    ))}
                  </div>
                ) : !sim ? (
                  <EmptyState icon={<Settings2 className="size-5" />} title="Simulator configuration unavailable" />
                ) : (
                  <>
                    <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs text-muted-foreground leading-relaxed mb-4">
                      Values apply immediately to subsequent attempts. <span className="font-medium text-foreground">dropRate</span> is a probability between 0 and 1 for the
                      deterministic vendor; delays are milliseconds. {isAdmin ? 'Edit a value and save it.' : 'Only an admin can change these values.'}
                    </div>
                    <div className="rounded-xl border border-border/70 overflow-hidden">
                      <Table>
                        <thead>
                          <tr>
                            <Th>Key</Th>
                            <Th>Value</Th>
                            <Th align="right">Action</Th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(sim)
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([key, raw]) => {
                              const isBool = typeof raw === 'boolean';
                              const edit = key in edits ? edits[key] : isBool ? raw : String(raw ?? '');
                              return (
                                <tr key={key} className="hover:bg-muted/20">
                                  <Td>
                                    <span className="font-mono text-xs">{key}</span>
                                  </Td>
                                  <Td>
                                    {isBool ? (
                                      <button
                                        type="button"
                                        role="switch"
                                        aria-checked={Boolean(edit)}
                                        disabled={!isAdmin || savingSim === key}
                                        onClick={() => setEdits((prev) => ({ ...prev, [key]: !edit }))}
                                        className={cn(
                                          'relative inline-flex h-6 w-11 items-center rounded-full border transition-colors disabled:opacity-60 disabled:cursor-not-allowed',
                                          edit ? 'bg-amber-500 border-amber-500' : 'bg-muted border-border',
                                        )}
                                      >
                                        <span className={cn('inline-block size-4 rounded-full bg-white shadow-sm transition-transform', edit ? 'translate-x-5' : 'translate-x-1')} />
                                      </button>
                                    ) : (
                                      <Input
                                        value={String(edit ?? '')}
                                        disabled={!isAdmin || savingSim === key}
                                        onChange={(e) => setEdits((prev) => ({ ...prev, [key]: e.target.value }))}
                                        className="h-8 rounded-lg text-xs font-mono max-w-xs"
                                      />
                                    )}
                                  </Td>
                                  <Td align="right">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="rounded-lg h-7 text-[11px]"
                                      loading={savingSim === key}
                                      disabled={!isAdmin || savingSim !== null || !(key in edits)}
                                      title={!isAdmin ? 'Requires admin' : undefined}
                                      onClick={() => void saveSim(key, raw, edits[key])}
                                    >
                                      <Save className="size-3.5" /> Save
                                    </Button>
                                  </Td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </Table>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* event detail modal */}
      <Modal
        open={eventModal !== null}
        onClose={() => setEventModal(null)}
        title={eventModal ? `${eventModal.event_type} · v${eventModal.version}` : 'Event'}
        description={eventModal ? `Outbox id ${eventModal.id}` : undefined}
        size="lg"
        footer={
          <>
            {eventModal && (
              <Button variant="outline" className="rounded-xl mr-auto" onClick={() => void lookupTrace(undefined, eventModal.trace_id)}>
                <FileSearch className="size-4" /> Open trace
              </Button>
            )}
            <Button variant="outline" className="rounded-xl" onClick={() => setEventModal(null)}>
              Close
            </Button>
          </>
        }
      >
        {eventModal && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              {[
                ['Version', `v${eventModal.version}`],
                ['Attempts', String(eventModal.attempts)],
                ['Created', fmtDateTime(eventModal.created_at)],
                ['Published', eventModal.published_at ? fmtDateTime(eventModal.published_at) : 'Pending'],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground">{k}</div>
                  <div className="font-medium mt-0.5">{v}</div>
                </div>
              ))}
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 min-w-0">
                <div className="text-[10px] text-muted-foreground">Aggregate</div>
                <div className="font-mono text-[11px] mt-0.5 break-all">{eventModal.aggregate_id}</div>
              </div>
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 min-w-0">
                <div className="text-[10px] text-muted-foreground">Trace</div>
                <div className="font-mono text-[11px] mt-0.5 break-all">{eventModal.trace_id}</div>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <div className="text-xs font-medium flex items-center gap-1.5">
                  <Braces className="size-3.5 text-muted-foreground" /> Payload
                </div>
                <CopyButton text={JSON.stringify(eventModal.payload, null, 2)} label="Copy JSON" />
              </div>
              <pre className="rounded-xl border border-border/70 bg-muted/25 p-4 text-[11px] font-mono leading-relaxed overflow-auto max-h-[45vh] scrollbar-thin">
                {JSON.stringify(eventModal.payload, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      {/* audit detail modal */}
      <Modal
        open={auditModal !== null}
        onClose={() => setAuditModal(null)}
        title={auditModal ? auditModal.action : 'Audit entry'}
        description={auditModal ? `${auditModal.actor} · ${fmtDateTime(auditModal.created_at)}` : undefined}
        size="md"
        footer={
          <>
            {auditModal?.trace_id && (
              <Button variant="outline" className="rounded-xl mr-auto" onClick={() => { const t = auditModal.trace_id!; setAuditModal(null); void lookupTrace(undefined, t); }}>
                <FileSearch className="size-4" /> Open trace
              </Button>
            )}
            <Button variant="outline" className="rounded-xl" onClick={() => setAuditModal(null)}>
              Close
            </Button>
          </>
        }
      >
        {auditModal && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                <div className="text-[10px] text-muted-foreground">Entity</div>
                <div className="font-medium mt-0.5">{auditModal.entity}</div>
              </div>
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                <div className="text-[10px] text-muted-foreground">Entity id</div>
                <div className="font-mono text-[11px] mt-0.5 break-all">{auditModal.entity_id ?? '—'}</div>
              </div>
            </div>
            <pre className="rounded-xl border border-border/70 bg-muted/25 p-4 text-[11px] font-mono leading-relaxed overflow-auto max-h-[45vh] scrollbar-thin">
              {JSON.stringify(auditModal.detail ?? {}, null, 2)}
            </pre>
          </div>
        )}
      </Modal>
    </AppPage>
  );

  async function saveSim(key: string, original: unknown, edited: string | boolean | undefined) {
    setSavingSim(key);
    try {
      let value: unknown = edited;
      if (typeof original === 'number') {
        const n = Number(edited);
        if (!Number.isFinite(n)) {
          toast.error('Not a number', `${key} expects a numeric value.`);
          return;
        }
        value = n;
      } else if (typeof original === 'boolean') {
        value = Boolean(edited);
      } else if (typeof original === 'string') {
        value = String(edited ?? '');
      } else {
        value = edited;
      }
      await api.put(`/api/admin/simulator/${encodeURIComponent(key)}`, { value });
      toast.success('Simulator updated', `${key} = ${String(value)}`);
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      await load(true);
    } catch (e) {
      toast.error('Could not update simulator', e instanceof Error ? e.message : String(e));
    } finally {
      setSavingSim(null);
    }
  }
}
