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
import { cn, fmtDateTime, fmtNumber, statusTone, timeAgo, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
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

  const loadBatch = useCallback(async (id: string, quiet = false) => {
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
  }, [loadStats]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (lastBatchId) void loadBatch(lastBatchId);
  }, [lastBatchId, loadBatch]);

  // Poll while the batch is active.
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
      if (r.total === 0) toast.info('Nothing to generate', 'Every eligible candidate already has a current admit card.');
      else toast.success('Bulk generation queued', `${fmtNumber(r.total)} candidate(s) added to batch ${r.batchId.slice(0, 8)}…`);
    } catch (e) {
      toast.error('Could not start bulk generation', e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
  }

  async function dispatchNow() {
    if (!batch) return;
    setDispatching(true);
    try {
      await api.post(`/api/admit-cards/batches/${batch.id}/dispatch`);
      toast.info('Batch dispatched to workers', 'Workers are generating PDFs and uploading them to object storage.');
      await loadBatch(batch.id, true);
    } catch (e) {
      toast.error('Dispatch failed', e instanceof Error ? e.message : String(e));
    } finally {
      setDispatching(false);
    }
  }

  const completion = useMemo(() => {
    if (!batch) return 0;
    return batch.status === 'completed' ? 100 : batch.status === 'running' ? 55 : 15;
  }, [batch]);

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <IdCard className="size-4" /> Hall tickets
          </>
        }
        title="Admit cards"
        description="Bulk generation runs in the background. A photo change or reissue request jumps the queue in a one-candidate urgent batch."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => { void loadStats(); if (lastBatchId) void loadBatch(lastBatchId); }} disabled={statsLoading}>
              <RefreshCw className={cn('size-4', statsLoading && 'animate-spin')} /> Refresh
            </Button>
            <Button className="rounded-xl" onClick={() => void generateBulk()} loading={generating} disabled={!canRun || generating} title={!canRun ? 'Requires admin or controller' : undefined}>
              <Sparkles className="size-4" /> Generate in bulk
            </Button>
          </>
        }
      />

      {!canRun && (
        <div className="mt-5 rounded-xl border border-border/70 bg-muted/40 px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
          <ShieldCheck className="size-4 shrink-0" /> You can view admit card status and batches. Generating or reissuing cards requires admin or controller.
        </div>
      )}

      {statsError && !stats ? (
        <Card className="mt-6 rounded-2xl">
          <ErrorState error={statsError} onRetry={() => { setStatsLoading(true); void loadStats(); }} />
        </Card>
      ) : (
        <>
          <div className="grid mt-6 gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Active admit cards"
              value={statsLoading && !stats ? '—' : fmtNumber(stats?.active ?? 0)}
              icon={<BadgeCheck className="size-4" />}
              tone="success"
              hint="Exactly one active card per candidate"
            />
            <StatCard
              label="Invalidated cards"
              value={statsLoading && !stats ? '—' : fmtNumber(stats?.invalid ?? 0)}
              icon={<CircleSlash2 className="size-4" />}
              hint="Old versions kept for audit"
            />
            <StatCard
              label="Latest batch size"
              value={stats?.latestBatch ? fmtNumber(stats.latestBatch.total) : batch ? fmtNumber(batch.total) : '—'}
              icon={<FileStack className="size-4" />}
              tone="primary"
              hint={stats?.latestBatch ? <Badge tone={statusTone(stats.latestBatch.status)}>{titleCase(stats.latestBatch.status)}</Badge> : 'No batch yet'}
            />
            <StatCard
              label="Latest batch status"
              value={stats?.latestBatch ? titleCase(stats.latestBatch.status) : batch ? titleCase(batch.status) : '—'}
              icon={<Clock3 className="size-4" />}
              tone={stats?.latestBatch?.status === 'completed' || batch?.status === 'completed' ? 'success' : 'warning'}
              hint={stats?.latestBatch ? `Batch ${stats.latestBatch.batchId.slice(0, 8)}…` : 'Generate a batch to begin'}
            />
          </div>

          <div className="grid mt-6 gap-4 lg:grid-cols-[1.2fr_.8fr] items-start">
            {/* batch monitor */}
            <Card className="rounded-2xl">
              <CardHeader
                icon={<Layers className="size-4" />}
                title="Latest generation batch"
                description="Batches are persisted before processing, so a refresh or restart never loses progress."
                action={
                  batch ? (
                    <Badge tone={statusTone(batch.status)} dot>
                      {titleCase(batch.status)}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">No batch</Badge>
                  )
                }
              />
              <CardContent>
                {!batch && batchLoading ? (
                  <div className="space-y-4">
                    <Skeleton className="h-20 rounded-2xl" />
                    <Skeleton className="h-28 rounded-2xl" />
                  </div>
                ) : !batch ? (
                  <EmptyState
                    icon={<FileStack className="size-5" />}
                    title="No admit card batch generated yet"
                    description="Eligible candidates are those with a confirmed fee and an allocated centre seat. Bulk generation issues one card per eligible candidate."
                    action={
                      canRun ? (
                        <Button size="sm" className="rounded-lg" onClick={() => void generateBulk()} loading={generating}>
                          <Sparkles className="size-3.5" /> Generate admit cards
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="space-y-5">
                    <div className="rounded-2xl border border-border/70 bg-muted/25 p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-sm">{batch.id.slice(0, 8)}…</span>
                            <Badge tone={batch.kind === 'bulk' ? 'primary' : 'violet'}>{titleCase(batch.kind)} batch</Badge>
                            {batch.kind !== 'bulk' && <Badge tone="violet"><Zap className="size-3" /> Priority lane</Badge>}
                          </div>
                          <div className="text-xs text-muted-foreground mt-1.5">
                            {fmtNumber(batch.total)} candidate(s) · {titleCase(batch.reason || batch.kind)}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-1">
                            Created {fmtDateTime(batch.createdAt)}
                            {batch.completedAt ? ` · Completed ${fmtDateTime(batch.completedAt)}` : ''}
                          </div>
                        </div>
                        {batch.status !== 'completed' && canRun && (
                          <Button variant="outline" size="sm" className="rounded-lg" loading={dispatching} onClick={() => void dispatchNow()}>
                            <Send className="size-3.5" /> Dispatch now
                          </Button>
                        )}
                      </div>
                      <div className="mt-4">
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground mb-1.5">
                          <span>
                            {batch.status === 'completed'
                              ? 'All eligible candidates processed'
                              : batch.status === 'running'
                                ? 'Generating PDFs and uploading to object storage…'
                                : 'Queued — waiting for workers'}
                          </span>
                          <span className="tabular font-medium text-foreground">{completion}%</span>
                        </div>
                        <Progress value={completion} tone={batch.status === 'completed' ? 'success' : 'primary'} className="h-2" />
                      </div>
                      {batch.status !== 'completed' && (
                        <div className="text-[11px] text-muted-foreground mt-3 flex items-center gap-1.5">
                          <RefreshCw className="size-3 animate-spin" /> This page refreshes every 1.5 seconds until the batch completes.
                        </div>
                      )}
                    </div>

                    <div className="grid sm:grid-cols-3 gap-3">
                      {[
                        { label: 'Batch total', value: fmtNumber(batch.total) },
                        { label: 'Kind', value: titleCase(batch.kind) },
                        { label: 'Status', value: titleCase(batch.status) },
                      ].map((s) => (
                        <div key={s.label} className="rounded-xl border border-border/70 bg-card p-3.5">
                          <div className="text-[11px] text-muted-foreground">{s.label}</div>
                          <div className="font-semibold text-lg tracking-tight tabular mt-0.5">{s.value}</div>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                      <div className="text-xs font-medium mb-2">What happens in a batch</div>
                      <ol className="space-y-2 text-xs text-muted-foreground">
                        {[
                          'The batch and one item per eligible candidate are committed together with an admit.batch.created event.',
                          'Workers generate a PDF with a fresh QR token and store it in object storage.',
                          'A candidate’s previous active card is invalidated the moment a newer version becomes active.',
                          'Urgent reissue batches are processed ahead of bulk cards so a corrected photo is never stuck behind the queue.',
                        ].map((t, i) => (
                          <li key={i} className="flex gap-2.5">
                            <span className="font-mono text-[10px] text-muted-foreground bg-muted rounded-md size-5 flex items-center justify-center shrink-0">{i + 1}</span>
                            <span className="leading-relaxed">{t}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* urgent reissue */}
            <UrgentReissue canRun={canRun} onDone={() => { void loadStats(); }} />
          </div>

          <div className="mt-6 rounded-2xl border border-border/70 bg-card p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="size-9 rounded-xl bg-accent text-accent-foreground flex items-center justify-center shrink-0">
                <UserRoundSearch className="size-4" />
              </div>
              <div>
                <div className="font-medium text-sm">Need to inspect or reissue for one candidate?</div>
                <div className="text-xs text-muted-foreground mt-0.5">The candidate ledger shows card versions, photo mismatches and one-click reissue inside each profile.</div>
              </div>
            </div>
            <Link to="/app/candidates">
              <Button variant="outline" className="rounded-xl">
                Open candidate ledger <ArrowRight className="size-4" />
              </Button>
            </Link>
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
      toast.error('Reason too short', 'Give a short reason so the audit trail explains the reissue.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/api/admit-cards/reissue', { applicantId: selected.id, reason: reason.trim() });
      toast.success('Reissue queued', `${selected.name} · one-candidate urgent batch created`);
      setSelected(null);
      onDone();
    } catch (err) {
      toast.error('Could not request reissue', err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="rounded-2xl">
      <CardHeader
        icon={<Zap className="size-4" />}
        title="Urgent single reissue"
        description="For one candidate, ahead of the bulk queue. The old card becomes invalid immediately."
        action={<Badge tone="violet">Priority</Badge>}
      />
      <CardContent className="pt-0">
        {!canRun ? (
          <div className="rounded-xl border border-border/70 bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground leading-relaxed">
            Reissue requires admin or controller. You can still generate on-demand cards when a candidate’s photo changes from the
            candidate ledger.
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <Field label="Find candidate" hint="Name, application no., mobile">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search candidates…"
                  className="pl-9 h-10 rounded-xl"
                />
              </div>
            </Field>

            <div className="max-h-60 overflow-y-auto scrollbar-thin rounded-xl border border-border/70 divide-y divide-border/50">
              {searching && rows.length === 0 ? (
                <div className="p-3 space-y-2">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-8 rounded-lg" />
                  ))}
                </div>
              ) : rows.length === 0 ? (
                <div className="px-3.5 py-5 text-xs text-muted-foreground text-center">
                  {query.trim() ? 'No candidates match that search.' : 'Start typing to find a candidate.'}
                </div>
              ) : (
                rows.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelected(r)}
                    className={cn(
                      'w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors',
                      selected?.id === r.id ? 'bg-accent/60' : 'hover:bg-muted/50',
                    )}
                  >
                    <Avatar name={r.name} className="size-7 text-[10px]" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">{r.name}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">{r.applicationNo}</div>
                    </div>
                    {r.activeCardVersion != null ? (
                      <Badge tone="success">v{r.activeCardVersion}</Badge>
                    ) : (
                      <Badge tone="neutral">No card</Badge>
                    )}
                  </button>
                ))
              )}
            </div>

            {selected && (
              <div className="rounded-xl border border-primary/20 bg-accent/30 p-3.5 animate-fade-up">
                <div className="flex items-center gap-2.5">
                  <Avatar name={selected.name} className="size-8 text-[11px]" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{selected.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {selected.centreCode ? `${selected.centreCode} · Shift ${selected.shiftNo}` : 'Not allocated'} ·{' '}
                      {selected.activeCardVersion != null ? `active card v${selected.activeCardVersion}` : 'no active card'}
                    </div>
                  </div>
                </div>
                {!selected.centreCode && (
                  <div className="mt-2.5 text-[11px] text-amber-800 flex items-start gap-1.5">
                    <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> This candidate has no allocated centre yet; reissue will queue but a card
                    cannot be generated until a seat is allocated.
                  </div>
                )}
              </div>
            )}

            <Field label="Reason for reissue" hint="Recorded in audit">
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-[64px]" />
            </Field>

            <Button type="submit" className="w-full rounded-xl" loading={submitting} disabled={!selected || submitting}>
              <Zap className="size-4" /> Queue urgent reissue
            </Button>
            <div className="text-[11px] text-muted-foreground leading-relaxed">
              A reissue creates a one-candidate batch in the urgent lane and emits a reissue event. Any pending reissue for the same
              candidate is reused instead of duplicated.
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
