import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CircleSlash2,
  Clock3,
  FileStack,
  IdCard,
  Layers,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  UserRoundSearch,
  Zap,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, statusTone, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  CardContent,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  Textarea,
  useToast,
} from '../components/ui';

interface Batch {
  id: string;
  kind: string;
  total: number;
  status: string;
  reason: string;
  createdAt: string;
  completedAt: string | null;
}

interface Stats {
  active: number;
  invalid: number;
  latestBatch: null | { batchId: string; total: number; status: string };
}

interface CandidateRow {
  id: string;
  applicationNo: string;
  name: string;
  postName: string;
  district: string;
  centreCode: string | null;
  shiftNo: number | null;
  activeCardVersion: number | null;
  status: string;
}

const BATCH_KEY = 'parikshahub.admitBatchId';

export default function AdmitCards() {
  const { user } = useAuth();
  const toast = useToast();
  const canRun = can.ops(user?.role);

  const [stats, setStats] = useState<Stats | null>(null);
  const [statsError, setStatsError] = useState<unknown>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(BATCH_KEY);
    } catch {
      return null;
    }
  });
  const pollRef = useRef<number | null>(null);

  const loadStats = useCallback(async () => {
    setStatsError(null);
    try {
      const s = await api.get<Stats>('/api/admit-cards/stats');
      setStats(s);
      if (s.latestBatch && !lastBatchId) setLastBatchId(s.latestBatch.batchId);
    } catch (e) {
      setStatsError(e);
    } finally {
      setStatsLoading(false);
    }
  }, [lastBatchId]);

  const loadBatch = useCallback(
    async (id: string, quiet = false) => {
      if (!quiet) setBatchLoading(true);
      try {
        const b = await api.get<Batch>(`/api/admit-cards/batches/${id}`);
        setBatch(b);
        if (b.status === 'completed') void loadStats();
      } catch {
        /* batch may have been removed by a demo reset */
      } finally {
        setBatchLoading(false);
      }
    },
    [loadStats],
  );

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (lastBatchId) void loadBatch(lastBatchId);
  }, [lastBatchId, loadBatch]);

  useEffect(() => {
    if (!batch || batch.status === 'completed') return;
    pollRef.current = window.setInterval(() => {
      if (lastBatchId) void loadBatch(lastBatchId, true);
    }, 1500);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [batch, lastBatchId, loadBatch]);

  async function generateBulk() {
    setGenerating(true);
    try {
      const r = await api.post<{ batchId: string; total: number }>('/api/admit-cards/generate');
      localStorage.setItem(BATCH_KEY, r.batchId);
      setLastBatchId(r.batchId);
      const b = await api.get<Batch>(`/api/admit-cards/batches/${r.batchId}`);
      setBatch(b);
      if (r.total === 0) toast.info('Nothing to create', 'Every eligible candidate already has a current admit card.');
      else toast.success('Generating admit cards', `${fmtNumber(r.total)} candidate${r.total === 1 ? '' : 's'} will receive a card shortly.`);
    } catch (e) {
      toast.error('Could not start generating cards', e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
  }

  async function dispatchNow() {
    if (!batch) return;
    setDispatching(true);
    try {
      await api.post(`/api/admit-cards/batches/${batch.id}/dispatch`);
      toast.info('Generating now', 'Cards are being created in the background.');
      await loadBatch(batch.id, true);
    } catch (e) {
      toast.error('Could not process this run', e instanceof Error ? e.message : String(e));
    } finally {
      setDispatching(false);
    }
  }

  const completion = useMemo(() => {
    if (!batch) return 0;
    return batch.status === 'completed' ? 100 : batch.status === 'running' ? 55 : 15;
  }, [batch]);

  const refresh = () => {
    setStatsLoading(true);
    void loadStats();
    if (lastBatchId) void loadBatch(lastBatchId);
  };

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <IdCard className="size-3.5" /> Hall tickets
          </>
        }
        title="Admit cards"
        description="Create admit cards for everyone who is ready, and replace a single card when a candidate’s details change."
        actions={
          <>
            <Button variant="outline" onClick={refresh} disabled={statsLoading}>
              <RefreshCw className={cn('size-3.5', statsLoading && 'animate-spin')} /> Refresh
            </Button>
            <Button
              onClick={() => void generateBulk()}
              loading={generating}
              disabled={!canRun || generating}
              title={!canRun ? 'Requires admin or controller' : undefined}
            >
              <Sparkles className="size-3.5" /> Generate in bulk
            </Button>
          </>
        }
      />

      {!canRun && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-[#fafbfc] px-4 py-2.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 shrink-0" /> Read-only access. Creating or replacing cards requires an administrator or exam controller.
        </div>
      )}

      {statsError && !stats ? (
        <Card className="mt-4">
          <ErrorState error={statsError} onRetry={() => { setStatsLoading(true); void loadStats(); }} />
        </Card>
      ) : (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <StatCard
              label="Active admit cards"
              value={statsLoading && !stats ? '—' : fmtNumber(stats?.active ?? 0)}
              icon={<BadgeCheck />}
              tone="success"
              hint="One current card per eligible candidate"
            />
            <StatCard
              label="Replaced cards"
              value={statsLoading && !stats ? '—' : fmtNumber(stats?.invalid ?? 0)}
              icon={<CircleSlash2 />}
              hint="Earlier cards that no longer work"
            />
            <StatCard
              label="Latest run"
              value={statsLoading && !stats ? '—' : fmtNumber(stats?.latestBatch?.total ?? batch?.total ?? 0)}
              icon={<FileStack />}
              tone="primary"
              hint={
                stats?.latestBatch ? (
                  <>
                    <span className="font-medium text-slate-700">{titleCase(stats.latestBatch.status)}</span> ·{' '}
                    <span className="font-mono text-[10.5px]">{stats.latestBatch.batchId.slice(0, 8)}…</span>
                  </>
                ) : batch ? (
                  <>
                    <span className="font-medium text-slate-700">{titleCase(batch.status)}</span> ·{' '}
                    <span className="font-mono text-[10.5px]">{batch.id.slice(0, 8)}…</span>
                  </>
                ) : (
                  'No cards created yet'
                )
              }
            />
          </div>

          <div className="mt-4 grid items-start gap-4 lg:grid-cols-[1.18fr_.82fr]">
            {/* Batch monitor */}
            <Card>
              <CardHeader
                icon={<Layers className="size-4" />}
                title="Latest card run"
                description="Cards are created in the background."
                action={
                  batch ? (
                    <Badge tone={statusTone(batch.status)} dot>
                      {titleCase(batch.status)}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">No run yet</Badge>
                  )
                }
              />
              <CardContent>
                {!batch && batchLoading ? (
                  <div className="space-y-3">
                    <Skeleton className="h-24 rounded-xl" />
                    <Skeleton className="h-16 rounded-xl" />
                  </div>
                ) : !batch ? (
                  <EmptyState
                    icon={<FileStack />}
                    title="No admit cards created yet"
                    description="Candidates with a confirmed fee and an allocated centre seat are eligible for a card."
                    action={
                      canRun ? (
                        <Button size="sm" onClick={() => void generateBulk()} loading={generating}>
                          <Sparkles className="size-3.5" /> Generate admit cards
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-border bg-[#fafbfc] p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[12.5px] font-semibold text-slate-800">{batch.id.slice(0, 8)}…</span>
                            <Badge tone={batch.kind === 'bulk' ? 'primary' : 'violet'}>{batch.kind === 'bulk' ? 'Bulk run' : 'Single card'}</Badge>
                            {batch.kind !== 'bulk' && (
                              <Badge tone="violet">
                                <Zap className="size-3" /> Replacement
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1.5 text-xs text-slate-600">
                            {fmtNumber(batch.total)} candidate{batch.total === 1 ? '' : 's'}
                          </div>
                          <div className="mt-1 inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <Clock3 className="size-3" /> Created {fmtDateTime(batch.createdAt)}
                            </span>
                            {batch.completedAt && <span>· Completed {fmtDateTime(batch.completedAt)}</span>}
                          </div>
                        </div>
                        {batch.status !== 'completed' && canRun && (
                          <Button variant="outline" size="sm" loading={dispatching} onClick={() => void dispatchNow()}>
                            <Send className="size-3.5" /> Process now
                          </Button>
                        )}
                      </div>
                      <div className="mt-4">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            {batch.status === 'completed'
                              ? 'All eligible candidates in this batch processed'
                              : batch.status === 'running'
                                ? 'Generating cards…'
                                : 'Waiting to start'}
                          </span>
                          <span className="font-medium text-slate-700 tabular">{completion}%</span>
                        </div>
                        <Progress value={completion} tone={batch.status === 'completed' ? 'success' : 'primary'} className="h-1.5" />
                      </div>
                    </div>

                    <dl className="grid gap-x-6 gap-y-2.5 rounded-xl border border-border px-4 py-3.5 text-xs sm:grid-cols-3">
                      {[
                        ['Candidates', fmtNumber(batch.total)],
                        ['Type', batch.kind === 'bulk' ? 'Bulk run' : 'Single card'],
                        ['Status', batch.status === 'queued' ? 'Waiting' : batch.status === 'running' ? 'In progress' : titleCase(batch.status)],
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-[11px] text-muted-foreground">{k}</dt>
                          <dd className="mt-0.5 font-medium text-slate-800">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </CardContent>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-[#fafbfc] px-4 py-3 text-[11px] text-muted-foreground sm:px-5">
                <span>Each candidate holds at most one active card.</span>
                <Link to="/app/candidates" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                  <UserRoundSearch className="size-3" /> View candidates <ArrowRight className="size-3" />
                </Link>
              </div>
            </Card>

            <UrgentReissue canRun={canRun} onDone={() => { void loadStats(); }} />
          </div>
        </>
      )}
    </AppPage>
  );
}

function UrgentReissue({ canRun, onDone }: { canRun: boolean; onDone: () => void }) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<CandidateRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<CandidateRow | null>(null);
  const [reason, setReason] = useState('Photo correction requested at helpdesk');
  const [submitting, setSubmitting] = useState(false);

  const search = useCallback(async (q: string) => {
    setSearching(true);
    try {
      const res = await api.get<{ records: CandidateRow[] }>(`/api/candidates${qs({ search: q, limit: 12, offset: 0 })}`);
      setRows(res.records);
    } catch {
      setRows([]);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void search(query.trim()), 300);
    return () => window.clearTimeout(t);
  }, [query, search]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    if (reason.trim().length < 4) {
      toast.error('Reason too short', 'Give a short reason so the record explains the replacement.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/api/admit-cards/reissue', { applicantId: selected.id, reason: reason.trim() });
      toast.success('Replacement started', `${selected.name} · the new card is being created`);
      setSelected(null);
      onDone();
    } catch (err) {
      toast.error('Could not replace this card', err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={<Zap className="size-4" />}
        title="Replace one admit card"
        description="Started straight away, ahead of bulk runs."
        action={<Badge tone="violet">Single card</Badge>}
      />
      <CardContent>
        {!canRun ? (
          <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-xs leading-5 text-muted-foreground">
            Replacing cards requires an administrator or exam controller. You can still check admit card status from the candidates page.
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3.5">
            <Field label="Find candidate" hint="Name, application no. or mobile">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search candidates…"
                  className="pl-9"
                />
              </div>
            </Field>

            <div className="scrollbar-thin max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {searching && rows.length === 0 ? (
                <div className="space-y-2 p-3">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-8 rounded-lg" />
                  ))}
                </div>
              ) : rows.length === 0 ? (
                <div className="px-3.5 py-5 text-center text-xs text-muted-foreground">
                  {query.trim() ? 'No candidates match that search.' : 'Start typing to find a candidate.'}
                </div>
              ) : (
                rows.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelected(r)}
                    className={cn(
                      'flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors focus-ring',
                      selected?.id === r.id ? 'bg-accent/70' : 'hover:bg-[#f8fafc]',
                    )}
                  >
                    <Avatar name={r.name} className="size-7 text-[10px]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-slate-900">{r.name}</span>
                      <span className="block font-mono text-[10.5px] text-muted-foreground">{r.applicationNo}</span>
                    </span>
                    {r.activeCardVersion != null ? (
                      <Badge tone="success">Update {r.activeCardVersion}</Badge>
                    ) : (
                      <Badge tone="neutral">No card</Badge>
                    )}
                  </button>
                ))
              )}
            </div>

            {selected && (
              <div className="animate-fade-up rounded-lg border border-primary/20 bg-accent/40 p-3">
                <div className="flex items-center gap-2.5">
                  <Avatar name={selected.name} className="size-8 text-[11px]" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-900">{selected.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {selected.centreCode ? `${selected.centreCode} · Shift ${selected.shiftNo}` : 'Not allocated'} ·{' '}
                      {selected.activeCardVersion != null ? `card issued (update ${selected.activeCardVersion})` : 'no admit card yet'}
                    </div>
                  </div>
                </div>
                {!selected.centreCode && (
                  <div className="mt-2.5 flex items-start gap-1.5 text-[11px] leading-4 text-amber-800">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> No seat allocated yet. A card can only be created after a seat is allocated.
                  </div>
                )}
              </div>
            )}

            <Field label="Reason for replacement" hint="Saved on the candidate record">
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-[62px]" />
            </Field>

            <Button type="submit" className="w-full" loading={submitting} disabled={!selected || submitting}>
              <Zap className="size-3.5" /> Replace admit card
            </Button>
            <div className="text-[11px] leading-4 text-muted-foreground">
              The previous card stops being valid once the replacement is issued.
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
