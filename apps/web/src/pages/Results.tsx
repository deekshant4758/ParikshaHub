import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Gauge,
  Hash,
  History,
  ListOrdered,
  Lock,
  Medal,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  ShieldCheck,
  Timer,
  Trophy,
  Wrench,
  X,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, statusTone, timeAgo, titleCase, toLocalInputValue } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CopyButton,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  StatCard,
  Table,
  Td,
  Textarea,
  Th,
  useToast,
} from '../components/ui';

interface Revision {
  id: string;
  revisionNo: number;
  status: 'scheduled' | 'published' | 'superseded' | string;
  announcedAt: string;
  publishedAt: string | null;
  reason: string;
  supersedesRevisionNo: number | null;
  summary: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
}

interface Stats {
  published: number;
  scheduled: number;
  total: number;
  latest: Revision | null;
  latestEntryCount: number;
}

interface Gate {
  ok: boolean;
  blockers: string[];
}

interface Entry {
  rank: number;
  applicationNo: string;
  name: string;
  shiftNo: number;
  rawMarks: number;
  normalisedMarks: number;
  wrongCount: number;
  markChanges: Array<Record<string, unknown>> | null;
}

const PAGE = 50;

const PIPELINE = [
  { step: '1', title: 'Sheets scored', body: 'Every scorable sheet is scored against its shift’s final answer key.' },
  { step: '2', title: 'Keys final', body: 'Every shift with answer sheets has a final answer key.' },
  { step: '3', title: 'Marks adjusted', body: 'All scores are adjusted across shifts with the latest version.' },
  { step: '4', title: 'Checks passed', body: 'All release checks pass again at the moment of publishing.' },
  { step: '5', title: 'Published', body: 'The merit list is saved once and shown the same to every candidate.' },
];

export default function Results() {
  const { user } = useAuth();
  const toast = useToast();
  const canOps = can.ops(user?.role);

  const [stats, setStats] = useState<Stats | null>(null);
  const [gate, setGate] = useState<Gate | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState<Revision | null>(null);
  const [rebuildTarget, setRebuildTarget] = useState<Revision | null>(null);

  // entries drawer
  const [viewing, setViewing] = useState<Revision | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [entriesTotal, setEntriesTotal] = useState(0);
  const [entriesOffset, setEntriesOffset] = useState(0);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<unknown>(null);
  const [entrySearch, setEntrySearch] = useState('');

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [s, g, r] = await Promise.all([
        api.get<Stats>('/api/admin/results/stats'),
        api.get<Gate>('/api/admin/results/gate').catch(() => null),
        api.get<{ revisions: Revision[] }>('/api/admin/results/revisions'),
      ]);
      setStats(s);
      setGate(g);
      setRevisions(r.revisions);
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

  const loadEntries = useCallback(async (revisionNo: number, offset: number, quiet = false) => {
    if (!quiet) setEntriesLoading(true);
    setEntriesError(null);
    try {
      const res = await api.get<{ revision: Revision; entries: Entry[] }>(
        `/api/admin/results/revisions/${revisionNo}/entries${qs({ limit: PAGE, offset })}`,
      );
      setEntries(res.entries);
      setEntriesOffset(offset);
      const total = Number((res.revision.summary as { count?: number })?.count ?? 0) || res.entries.length;
      setEntriesTotal(total);
    } catch (e) {
      setEntriesError(e);
    } finally {
      setEntriesLoading(false);
    }
  }, []);

  function openEntries(rev: Revision) {
    setViewing(rev);
    setEntries([]);
    setEntriesTotal(0);
    setEntriesOffset(0);
    setEntrySearch('');
    void loadEntries(rev.revisionNo, 0);
  }

  async function publishDue() {
    setBusy('due');
    try {
      const res = await api.post<{ results: Array<{ revisionNo?: number; published?: boolean; error?: string; alreadyPublished?: boolean; entries?: number }> }>(
        '/api/admin/results/publish-due',
      );
      const due = res.results ?? [];
      if (due.length === 0) {
        toast.info('Nothing to publish yet', 'No scheduled result update has reached its publish time.');
      } else {
        for (const r of due) {
          if (r.error) toast.error(`Result update ${r.revisionNo ?? ''} not published`, r.error);
          else if (r.published) toast.success(`Result update ${r.revisionNo} published`, `${fmtNumber(r.entries ?? 0)} candidates added to the merit list.`);
          else toast.info(`Result update ${r.revisionNo ?? ''}`, 'No change.');
        }
      }
      await load(true);
    } catch (e) {
      toast.error('Could not publish scheduled results', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function publishNow() {
    if (!publishTarget) return;
    const rev = publishTarget;
    setBusy('publish');
    try {
      const res = await api.post<{ published?: boolean; alreadyPublished?: boolean; revisionNo: number; count?: number; entries?: number; changedCandidates?: number; meritHash?: string }>(
        `/api/admin/results/revisions/${rev.revisionNo}/publish`,
      );
      if (res.alreadyPublished) {
        toast.info(`Result update ${rev.revisionNo} was already published`, `${fmtNumber(res.entries ?? res.count ?? 0)} entries unchanged.`);
      } else {
        toast.success(`Result update ${rev.revisionNo} published`, `${fmtNumber(res.count ?? 0)} candidates ranked · ${fmtNumber(res.changedCandidates ?? 0)} marks changed · now visible to candidates.`);
      }
      setPublishTarget(null);
      await load(true);
    } catch (e) {
      const err = e as { status?: number; message?: string; body?: { blockers?: string[]; message?: string } };
      if (err.body?.blockers?.length) {
        toast.error('Publishing is not ready yet', err.body.blockers.join(' · '));
        await load(true);
      } else if (err.status === 409) {
        toast.error('Not published', err.message ?? 'The announced time has not been reached.');
      } else {
        toast.error('Could not publish', err.message ?? String(e));
      }
    } finally {
      setBusy(null);
    }
  }

  async function rebuildNow() {
    if (!rebuildTarget) return;
    const rev = rebuildTarget;
    setBusy('rebuild');
    try {
      const res = await api.post<{ revisionNo: number; rebuilt: number; meritHash: string; matched: boolean }>(`/api/admin/results/revisions/${rev.revisionNo}/rebuild`);
      toast.success(`Result update ${rev.revisionNo} merit list recalculated`, `${fmtNumber(res.rebuilt)} entries recalculated from source records · ${res.matched ? 'matches the published result' : 'does not match the published result'}.`);
      setRebuildTarget(null);
      await load(true);
      if (viewing?.revisionNo === rev.revisionNo) void loadEntries(rev.revisionNo, 0, true);
    } catch (e) {
      toast.error('Could not recalculate the merit list', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const filteredEntries = useMemo(() => {
    const q = entrySearch.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => `${e.rank} ${e.applicationNo} ${e.name} shift ${e.shiftNo}`.toLowerCase().includes(q));
  }, [entries, entrySearch]);

  const scheduled = revisions.find((r) => r.status === 'scheduled') ?? null;
  const currentPublished = revisions.find((r) => r.status === 'published') ?? null;
  const liveHash =
    currentPublished && typeof currentPublished.summary?.meritHash === 'string'
      ? (currentPublished.summary.meritHash as string)
      : null;
  const liveCount = currentPublished
    ? Number((currentPublished.summary as { count?: number })?.count ?? stats?.latestEntryCount ?? 0)
    : 0;

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Trophy className="size-3.5" /> Result day
          </>
        }
        title="Results & merit list"
        description="Schedule, review and publish the merit list. Every published result update stays on record."
        actions={
          <>
            <Button variant="outline" onClick={() => void load(true)} disabled={refreshing}>
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button variant="outline" onClick={() => void publishDue()} loading={busy === 'due'} disabled={!canOps || busy !== null} title={!canOps ? 'Requires admin or controller' : undefined}>
              <Timer className="size-3.5" /> Publish scheduled
            </Button>
            <Button onClick={() => setScheduleOpen(true)} disabled={!canOps || Boolean(scheduled)} title={!canOps ? 'Requires admin or controller' : scheduled ? 'A result update is already scheduled' : undefined}>
              <CalendarClock className="size-3.5" /> Schedule result
            </Button>
          </>
        }
      />

      {!canOps && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-[#fafbfc] px-4 py-2.5 text-xs text-muted-foreground">
          <Lock className="size-3.5 shrink-0" /> You have read-only access to results. Scheduling, publishing and recalculating require an administrator or exam controller.
        </div>
      )}

      {error && revisions.length === 0 ? (
        <Card className="mt-5">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : loading && revisions.length === 0 ? (
        <div className="mt-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[112px] rounded-xl" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[1.15fr_.85fr]">
            <Skeleton className="h-[320px] rounded-xl" />
            <Skeleton className="h-[320px] rounded-xl" />
          </div>
          <Skeleton className="h-[280px] rounded-xl" />
        </div>
      ) : (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Current result"
              value={currentPublished ? `Update ${currentPublished.revisionNo}` : '—'}
              icon={<Rocket />}
              tone={currentPublished ? 'success' : 'default'}
              hint={currentPublished ? `Published ${fmtDateTime(currentPublished.publishedAt)}` : 'No result published yet'}
            />
            <StatCard
              label="Scheduled"
              value={scheduled ? `Update ${scheduled.revisionNo}` : 'None'}
              icon={<CalendarClock />}
              tone={scheduled ? 'warning' : 'default'}
              hint={scheduled ? `Announced for ${fmtDateTime(scheduled.announcedAt)}` : 'No result update scheduled'}
            />
            <StatCard
              label="Merit entries"
              value={stats ? fmtNumber(stats.latestEntryCount) : '—'}
              icon={<ListOrdered />}
              tone="primary"
              hint={stats?.latest ? `Latest: update ${stats.latest.revisionNo} · ${stats.latest.status === 'superseded' ? 'Replaced' : titleCase(stats.latest.status)}` : 'Entries appear after publishing'}
            />
            <StatCard
              label="Result updates"
              value={stats ? fmtNumber(stats.total) : '—'}
              icon={<History />}
              hint={`${fmtNumber(stats?.published ?? 0)} published · earlier results stay on record`}
            />
          </div>

          <div className="mt-4 grid items-stretch gap-4 lg:grid-cols-[1.15fr_.85fr]">
            {/* gate */}
            <Card className={cn('flex flex-col', gate?.ok ? 'border-emerald-200' : gate ? 'border-amber-200' : undefined)}>
              <CardHeader
                title="Publishing checks"
                description="All checks must pass before a result is shown to candidates."
                action={
                  gate ? (
                    <Badge tone={gate.ok ? 'success' : 'warning'} dot>
                      {gate.ok ? 'Ready' : `${gate.blockers.length} item${gate.blockers.length === 1 ? '' : 's'} to resolve`}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )
                }
              />
              <CardContent className="flex-1">
                {!gate ? (
                  <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-xs leading-5 text-muted-foreground">
                    Publishing checks are available to administrators and exam controllers.
                  </div>
                ) : gate.ok ? (
                  <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-3.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                      <ShieldCheck className="size-3.5" />
                    </span>
                    <div>
                      <div className="text-[13px] font-semibold text-emerald-900">All checks passed</div>
                      <div className="mt-0.5 text-xs leading-5 text-emerald-800/80">
                        Answer keys are final, every scoreable answer sheet is scored, and marks are adjusted across shifts. A scheduled or new result update can now be published.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3">
                      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-700" />
                      <div>
                        <div className="text-[13px] font-semibold text-amber-900">Publishing is not ready yet</div>
                        <div className="mt-0.5 text-xs leading-5 text-amber-800/80">Resolve each item below in Scanning &amp; scoring, then refresh.</div>
                      </div>
                    </div>
                    <ul className="space-y-1.5">
                      {gate.blockers.map((b, i) => (
                        <li key={i} className="flex items-start gap-2.5 rounded-lg border border-border bg-white px-3.5 py-2.5 text-xs leading-5 text-slate-700">
                          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-amber-100 font-mono text-[10px] font-medium text-amber-800">
                            {i + 1}
                          </span>
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-4">
                  <div className="mb-2 text-[11px] font-medium text-muted-foreground">Checks before publishing</div>
                  <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                    {PIPELINE.map((p) => (
                      <li
                        key={p.step}
                        title={p.body}
                        className={cn(
                          'rounded-lg border px-2.5 py-2',
                          gate?.ok ? 'border-emerald-200/80 bg-emerald-50/40' : 'border-border bg-[#fafbfc]',
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          {gate?.ok ? (
                            <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />
                          ) : (
                            <span className="flex size-4 shrink-0 items-center justify-center rounded bg-slate-200/70 font-mono text-[9.5px] font-medium text-slate-600">
                              {p.step}
                            </span>
                          )}
                          <span className="text-[11px] font-medium leading-tight text-slate-700">{p.title}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              </CardContent>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
                <span>Checked again at the moment of publishing.</span>
                {gate && !gate.ok && (
                  <Link to="/app/scoring" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                    Open Scanning &amp; scoring <ArrowRight className="size-3" />
                  </Link>
                )}
              </div>
            </Card>

            {/* live snapshot */}
            <Card className="flex flex-col">
              <CardHeader
                title="Published result"
                description="The exact ranking candidates see in the result portal."
                action={currentPublished ? <Badge tone="success" dot>Live</Badge> : <Badge tone="neutral">Not published</Badge>}
              />
              <CardContent className="flex-1">
                {currentPublished ? (
                  <div className="space-y-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-slate-900">Update {currentPublished.revisionNo}</div>
                        <div className="mt-1 text-xs leading-5 text-slate-600">{currentPublished.reason || 'No reason recorded'}</div>
                      </div>
                      <Button variant="outline" size="sm" className="shrink-0" onClick={() => openEntries(currentPublished)}>
                        <ListOrdered className="size-3.5" /> Merit list
                      </Button>
                    </div>
                    <dl className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                        <dt className="text-[11px] text-muted-foreground">Candidates ranked</dt>
                        <dd className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(liveCount)}</dd>
                      </div>
                      <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                        <dt className="text-[11px] text-muted-foreground">Published</dt>
                        <dd className="mt-1 text-[12.5px] font-medium text-slate-800">{fmtDateTime(currentPublished.publishedAt)}</dd>
                        <dd className="mt-0.5 text-[10.5px] text-muted-foreground">{timeAgo(currentPublished.publishedAt)}</dd>
                      </div>
                    </dl>
                    {liveHash && (
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="text-[11px] text-muted-foreground">Result fingerprint</div>
                          <div className="truncate font-mono text-[11px] text-slate-700" title={liveHash}>
                            {liveHash.slice(0, 28)}…
                          </div>
                        </div>
                        <CopyButton text={liveHash} label="Copy" />
                      </div>
                    )}
                  </div>
                ) : (
                  <EmptyState
                    icon={<Trophy />}
                    title="No result published yet"
                    description="Once all checks pass, schedule a result for an announced time to release it."
                    className="py-6"
                  />
                )}
              </CardContent>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
                <span>Earlier published results stay on record.</span>
                {currentPublished && canOps && (
                  <button
                    type="button"
                    onClick={() => setRebuildTarget(currentPublished)}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1 rounded font-medium text-primary hover:underline focus-ring disabled:opacity-50"
                  >
                    <Wrench className="size-3" /> Recalculate from source records
                  </button>
                )}
              </div>
            </Card>
          </div>

          {/* revisions */}
          <Card className="mt-4 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
              <div>
                <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Result updates</div>
                <div className="mt-0.5 text-xs text-muted-foreground">Newest first. Published results are never edited after release.</div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {scheduled && (
                  <Badge tone="warning" dot>
                    Update {scheduled.revisionNo} scheduled · {timeAgo(scheduled.announcedAt)}
                  </Badge>
                )}
                {currentPublished && (
                  <Badge tone="success" dot>
                    Update {currentPublished.revisionNo} live
                  </Badge>
                )}
              </div>
            </div>

            {revisions.length === 0 ? (
              <EmptyState
                icon={<Trophy />}
                title="No result updates yet"
                description="Once scoring is complete and all checks pass, schedule a result for an announced time to release it."
                action={
                  canOps ? (
                    <Button size="sm" onClick={() => setScheduleOpen(true)}>
                      <CalendarClock className="size-3.5" /> Schedule first result
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Update</Th>
                    <Th>Status</Th>
                    <Th>Announced / published</Th>
                    <Th>Reason</Th>
                    <Th align="right">Ranked</Th>
                    <Th align="right">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {revisions.map((rev) => {
                    const total = Number((rev.summary as { count?: number })?.count ?? 0);
                    const hash = typeof rev.summary?.meritHash === 'string' ? (rev.summary.meritHash as string) : null;
                    const isFuture = new Date(rev.announcedAt).getTime() > Date.now();
                    return (
                      <tr key={rev.id} className="align-top transition-colors hover:bg-[#f8fafc]">
                        <Td>
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-[13px] font-semibold text-slate-900">Update {rev.revisionNo}</span>
                            {rev.supersedesRevisionNo != null && (
                              <span className="text-[10.5px] text-muted-foreground">replaces update {rev.supersedesRevisionNo}</span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-muted-foreground">by {rev.createdBy}</div>
                        </Td>
                        <Td>
                          <Badge tone={rev.status === 'published' ? 'success' : rev.status === 'scheduled' ? 'warning' : 'neutral'} dot>
                            {rev.status === 'superseded' ? 'Replaced' : titleCase(rev.status)}
                          </Badge>
                          {rev.status === 'scheduled' && isFuture && (
                            <div className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-muted-foreground">
                              <Clock3 className="size-3" /> opens {fmtDateTime(rev.announcedAt)}
                            </div>
                          )}
                        </Td>
                        <Td className="whitespace-nowrap">
                          <div className="text-[11.5px] text-slate-700">
                            <span className="text-muted-foreground">Announced </span>
                            {fmtDateTime(rev.announcedAt)}
                          </div>
                          {rev.publishedAt && (
                            <div className="mt-0.5 text-[11.5px] text-slate-700">
                              <span className="text-muted-foreground">Published </span>
                              {fmtDateTime(rev.publishedAt)}
                            </div>
                          )}
                        </Td>
                        <Td className="max-w-[17rem]">
                          <p className="line-clamp-2 text-[11.5px] leading-5 text-slate-600" title={rev.reason}>
                            {rev.reason || '—'}
                          </p>
                          {hash && (
                            <div className="mt-1 inline-flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                              <Hash className="size-3" />
                              <span className="font-mono" title={hash}>
                                {hash.slice(0, 12)}…
                              </span>
                              <CopyButton text={hash} label="Copy" />
                            </div>
                          )}
                        </Td>
                        <Td align="right" className="tabular">
                          {rev.status === 'scheduled' ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            <span className="text-[12.5px] font-medium text-slate-800">{fmtNumber(total)}</span>
                          )}
                        </Td>
                        <Td align="right">
                          <div className="flex flex-col items-end gap-1">
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {rev.status !== 'scheduled' && (
                                <Button size="sm" variant="outline" onClick={() => openEntries(rev)}>
                                  <ListOrdered className="size-3.5" /> Merit list
                                </Button>
                              )}
                              {rev.status === 'scheduled' && canOps && (
                                <Button size="sm" onClick={() => setPublishTarget(rev)} disabled={busy !== null}>
                                  <Rocket className="size-3.5" /> Publish
                                </Button>
                              )}
                              {rev.status === 'published' && canOps && (
                                <Button size="sm" variant="outline" onClick={() => setRebuildTarget(rev)} disabled={busy !== null}>
                                  <Wrench className="size-3.5" /> Recalculate
                                </Button>
                              )}
                            </div>
                            {rev.status === 'superseded' && <span className="text-[10.5px] text-muted-foreground">Read-only history</span>}
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
              <span>{fmtNumber(revisions.length)} result update{revisions.length === 1 ? '' : 's'}</span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Candidates only see the published result
              </span>
            </div>
          </Card>
        </>
      )}

      {/* -------------------------- schedule modal -------------------------- */}
      {scheduleOpen && (
        <ScheduleModal
          gate={gate}
          onClose={() => setScheduleOpen(false)}
          onDone={async (msg) => {
            toast.success('Result scheduled', msg);
            setScheduleOpen(false);
            await load(true);
          }}
        />
      )}

      {/* -------------------------- publish confirmation -------------------------- */}
      <Modal
        open={publishTarget !== null}
        onClose={() => { if (busy !== 'publish') setPublishTarget(null); }}
        title={publishTarget ? `Publish result update ${publishTarget.revisionNo} now?` : 'Publish result'}
        description={publishTarget ? `Announced for ${fmtDateTime(publishTarget.announcedAt)} · ${publishTarget.reason || 'no reason recorded'}` : undefined}
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setPublishTarget(null)} disabled={busy === 'publish'}>
              Cancel
            </Button>
            <Button loading={busy === 'publish'} onClick={() => void publishNow()}>
              <Rocket className="size-3.5" /> Publish result
            </Button>
          </>
        }
      >
        {publishTarget && (
          <div className="space-y-3">
            {gate && !gate.ok && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs leading-5 text-amber-900">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="size-3.5" /> Publishing is not ready yet
                </div>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                  {gate.blockers.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
                <div className="mt-1.5">Publishing will be refused until these items are resolved.</div>
              </div>
            )}
            {new Date(publishTarget.announcedAt).getTime() > Date.now() && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs leading-5 text-amber-900">
                <Clock3 className="mt-0.5 size-3.5 shrink-0" /> The announced minute ({fmtDateTime(publishTarget.announcedAt)}) has not been reached. Publishing early is refused so no candidate sees results before the announced time.
              </div>
            )}
            <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-xs leading-5 text-muted-foreground">
              Publishing saves the merit list exactly as calculated: ranks by merit marks with consistent tie-breaks, raw and merit marks, and each candidate’s mark changes.{' '}
              {publishTarget.supersedesRevisionNo != null
                ? `Update ${publishTarget.supersedesRevisionNo} stays on record as the earlier result.`
                : 'This is the first published result.'}
            </div>
          </div>
        )}
      </Modal>

      {/* -------------------------- rebuild confirmation -------------------------- */}
      <Modal
        open={rebuildTarget !== null}
        onClose={() => { if (busy !== 'rebuild') setRebuildTarget(null); }}
        title={rebuildTarget ? `Recalculate merit list for update ${rebuildTarget.revisionNo}?` : 'Recalculate merit list'}
        description="Recalculates entries from the original answer sheets and checks they match the published result."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setRebuildTarget(null)} disabled={busy === 'rebuild'}>
              Cancel
            </Button>
            <Button loading={busy === 'rebuild'} onClick={() => void rebuildNow()}>
              <Wrench className="size-3.5" /> Recalculate result
            </Button>
          </>
        }
      >
        <div className="space-y-2.5 text-xs leading-5 text-muted-foreground">
          <p>
            Reads each candidate’s original answer sheet again, the answer key it was scored against, and the shift adjustment figures.
          </p>
          <p className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
            If the recalculated result does not match what was published, the recalculation is refused and the live result stays as it is. Only the currently published update can be recalculated.
          </p>
        </div>
      </Modal>

      {/* -------------------------- entries drawer -------------------------- */}
      <Drawer
        open={viewing !== null}
        onClose={() => setViewing(null)}
        width="max-w-4xl"
        title={viewing ? `Merit list · Update ${viewing.revisionNo}` : 'Merit list'}
        description={
          viewing
            ? `${viewing.status === 'superseded' ? 'Replaced' : titleCase(viewing.status)} · ${fmtDateTime(viewing.publishedAt ?? viewing.announcedAt)} · ${fmtNumber(entriesTotal)} candidate(s) ranked`
            : undefined
        }
        footer={
          viewing && (
            <div className="flex w-full flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-muted-foreground">
                {entriesTotal > 0
                  ? `${fmtNumber(Math.min(entriesOffset + 1, entriesTotal))}–${fmtNumber(Math.min(entriesOffset + PAGE, entriesTotal))} of ${fmtNumber(entriesTotal)}`
                  : 'No entries'}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={entriesOffset === 0 || entriesLoading}
                  onClick={() => viewing && void loadEntries(viewing.revisionNo, Math.max(0, entriesOffset - PAGE))}
                >
                  <ArrowLeft className="size-3.5" /> Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={entriesOffset + PAGE >= entriesTotal || entriesLoading}
                  onClick={() => viewing && void loadEntries(viewing.revisionNo, entriesOffset + PAGE)}
                >
                  Next <ArrowRight className="size-3.5" />
                </Button>
              </div>
            </div>
          )
        }
      >
        {viewing && (
          <div className="space-y-4">
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                <div className="text-[11px] text-muted-foreground">Reason</div>
                <div className="mt-0.5 text-xs font-medium leading-5 text-slate-800">{viewing.reason || '—'}</div>
              </div>
              <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                <div className="text-[11px] text-muted-foreground">Candidates ranked</div>
                <div className="mt-0.5 text-[18px] font-semibold leading-6 tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(entriesTotal)}</div>
              </div>
              <div className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                <div className="text-[11px] text-muted-foreground">Result fingerprint</div>
                {typeof viewing.summary?.meritHash === 'string' ? (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span className="truncate font-mono text-[11px] text-slate-700">{(viewing.summary.meritHash as string).slice(0, 18)}…</span>
                    <CopyButton text={viewing.summary.meritHash as string} />
                  </div>
                ) : (
                  <div className="mt-1 text-xs text-muted-foreground">Not published</div>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={entrySearch}
                onChange={(e) => setEntrySearch(e.target.value)}
                placeholder="Filter this page by name, application no. or rank…"
                className="pl-9 pr-8"
                aria-label="Filter merit list page"
              />
              {entrySearch && (
                <button
                  type="button"
                  aria-label="Clear filter"
                  onClick={() => setEntrySearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {entriesError ? (
              <ErrorState error={entriesError} onRetry={() => void loadEntries(viewing.revisionNo, entriesOffset)} />
            ) : entriesLoading && entries.length === 0 ? (
              <div className="space-y-1.5">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <Skeleton key={i} className="h-10 rounded-lg" />
                ))}
              </div>
            ) : filteredEntries.length === 0 ? (
              <EmptyState
                icon={<Medal />}
                title={entries.length === 0 ? 'No entries yet' : 'No entries match that filter'}
                description={entries.length === 0 ? 'This update has no entries yet.' : 'Clear the filter to see the loaded page again.'}
              />
            ) : (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <thead>
                    <tr>
                      <Th align="right">Rank</Th>
                      <Th>Candidate</Th>
                      <Th>Shift</Th>
                      <Th align="right">Raw marks</Th>
                      <Th align="right">Merit marks</Th>
                      <Th align="right">Wrong</Th>
                      <Th>Changes</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEntries.map((e) => {
                      const changes = Array.isArray(e.markChanges) ? e.markChanges : [];
                      return (
                        <tr key={`${e.applicationNo}-${e.rank}`} className="transition-colors hover:bg-[#f8fafc]">
                          <Td align="right">
                            <span
                              className={cn(
                                'inline-flex min-w-8 justify-center rounded-md px-2 py-0.5 font-mono text-[11.5px] font-semibold',
                                e.rank <= 3 ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700',
                              )}
                            >
                              #{e.rank}
                            </span>
                          </Td>
                          <Td>
                            <div className="text-[12.5px] font-medium text-slate-900">{e.name}</div>
                            <div className="font-mono text-[10.5px] text-muted-foreground">{e.applicationNo}</div>
                          </Td>
                          <Td>
                            <Badge tone="neutral">Shift {e.shiftNo}</Badge>
                          </Td>
                          <Td align="right" className="text-xs tabular text-slate-700">
                            {Number(e.rawMarks).toFixed(2)}
                          </Td>
                          <Td align="right" className="text-xs font-semibold tabular text-slate-900">
                            {Number(e.normalisedMarks).toFixed(2)}
                          </Td>
                          <Td align="right" className="text-xs tabular text-slate-700">
                            {e.wrongCount}
                          </Td>
                          <Td>
                            {changes.length === 0 ? (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            ) : (
                              <Badge tone="warning">{changes.length} change(s)</Badge>
                            )}
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            )}
            <div className="flex items-start gap-1.5 text-[11px] leading-5 text-muted-foreground">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
              Ranked by merit marks, with ties broken consistently. This is the same result every candidate sees in the portal.
            </div>
          </div>
        )}
      </Drawer>
    </AppPage>
  );
}

function ScheduleModal({ gate, onClose, onDone }: { gate: Gate | null; onClose: () => void; onDone: (msg: string) => void | Promise<void> }) {
  const [announcedAt, setAnnouncedAt] = useState(() => toLocalInputValue(new Date(Date.now() + 60_000)));
  const [reason, setReason] = useState('Initial result publication');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const when = new Date(announcedAt);
    if (!announcedAt || Number.isNaN(when.getTime())) {
      setError('Choose the date and time when results should be announced.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Give a short reason for this update (at least 3 characters).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post<{ revisionNo: number; announcedAt: string }>('/api/admin/results/revisions', {
        announcedAt: when.toISOString(),
        reason: reason.trim(),
      });
      await onDone(`Update ${res.revisionNo} announced for ${fmtDateTime(res.announcedAt)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => { if (!submitting) onClose(); }}
      title="Schedule a result update"
      description="Creates the next update number. It goes live only at its announced time and once all publishing checks pass."
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="schedule-result-form" loading={submitting}>
            <CalendarClock className="size-3.5" /> Schedule result
          </Button>
        </>
      }
    >
      <form id="schedule-result-form" onSubmit={submit} className="space-y-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
          </div>
        )}
        {gate && !gate.ok && (
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs leading-5 text-amber-900">
            <div className="font-medium">Publishing is not ready yet</div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
              {gate.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
            <div className="mt-1.5">You can still schedule, but publishing will be refused until these items are resolved.</div>
          </div>
        )}
        <Field label="Announced date & time" hint="Your local time · shown to candidates as this minute">
          <Input type="datetime-local" value={announcedAt} onChange={(e) => setAnnouncedAt(e.target.value)} disabled={submitting} />
        </Field>
        <Field label="Reason for update" hint="Shown to candidates and kept on record">
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Initial publication / Answer key update 2 for shift 2 applied"
            disabled={submitting}
          />
        </Field>
        <div className="flex items-start gap-2 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5 text-[11px] leading-5 text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
          If this update replaces a live result, the earlier result stays on record the moment the new one is published. Candidates see the corrected rank and what changed for them.
        </div>
      </form>
    </Modal>
  );
}
