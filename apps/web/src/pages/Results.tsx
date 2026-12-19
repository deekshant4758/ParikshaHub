import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock3,
  FileCheck2,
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
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, shortId, statusTone, timeAgo, titleCase, toLocalInputValue } from '../lib/format';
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
  { step: '2', title: 'Keys final', body: 'Every shift with sheets has a final key version; revisions create a new version.' },
  { step: '3', title: 'Normalised', body: 'All scores are normalised with the latest cross-shift normalisation version.' },
  { step: '4', title: 'Gate open', body: 'The publication gate re-checks all conditions inside the publish transaction.' },
  { step: '5', title: 'Snapshot published', body: 'A merit snapshot is written once and served identically to every candidate.' },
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
        toast.info('Nothing due yet', 'No scheduled revision has reached its announced time.');
      } else {
        for (const r of due) {
          if (r.error) toast.error(`Revision ${r.revisionNo ?? ''} not published`, r.error);
          else if (r.published) toast.success(`Revision ${r.revisionNo} published`, `${fmtNumber(r.entries ?? 0)} merit entries written atomically.`);
          else toast.info(`Revision ${r.revisionNo ?? ''}`, 'No change.');
        }
      }
      await load(true);
    } catch (e) {
      toast.error('Could not run the scheduler tick', e instanceof Error ? e.message : String(e));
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
        toast.info(`Revision ${rev.revisionNo} was already published`, `${fmtNumber(res.entries ?? res.count ?? 0)} snapshot entries unchanged.`);
      } else {
        toast.success(`Revision ${rev.revisionNo} published`, `${fmtNumber(res.count ?? 0)} candidates ranked · ${fmtNumber(res.changedCandidates ?? 0)} changed marks · snapshot is now live.`);
      }
      setPublishTarget(null);
      await load(true);
    } catch (e) {
      const err = e as { status?: number; message?: string; body?: { blockers?: string[]; message?: string } };
      if (err.body?.blockers?.length) {
        toast.error('Publication blocked by the gate', err.body.blockers.join(' · '));
        await load(true);
      } else if (err.status === 409) {
        toast.error('Not published', err.message ?? 'The announced time has not been reached.');
      } else {
        toast.error('Publish failed', err.message ?? String(e));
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
      toast.success(`Revision ${rev.revisionNo} merit list rebuilt`, `${fmtNumber(res.rebuilt)} entries recomputed from primary evidence · hash ${res.matched ? 'matched' : 'mismatch'}.`);
      setRebuildTarget(null);
      await load(true);
      if (viewing?.revisionNo === rev.revisionNo) void loadEntries(rev.revisionNo, 0, true);
    } catch (e) {
      toast.error('Rebuild failed', e instanceof Error ? e.message : String(e));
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

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Trophy className="size-4" /> Result day
          </>
        }
        title="Results & merit list"
        description="A revision is scheduled for an announced minute and published as one immutable snapshot. Every candidate sees the same ranking, with corrections explained."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button variant="outline" className="rounded-xl" onClick={() => void publishDue()} loading={busy === 'due'} disabled={!canOps || busy !== null} title={!canOps ? 'Requires admin or controller' : undefined}>
              <Timer className="size-4" /> Publish due
            </Button>
            <Button className="rounded-xl" onClick={() => setScheduleOpen(true)} disabled={!canOps || Boolean(scheduled)} title={!canOps ? 'Requires admin or controller' : scheduled ? 'A revision is already scheduled' : undefined}>
              <CalendarClock className="size-4" /> Schedule revision
            </Button>
          </>
        }
      />

      {!canOps && (
        <div className="mt-5 rounded-xl border border-border/70 bg-muted/40 px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
          <Lock className="size-4 shrink-0" /> Scheduling, publishing and rebuilding require admin or controller. You can inspect the gate, revisions and merit snapshots.
        </div>
      )}

      {error && revisions.length === 0 ? (
        <Card className="mt-6 rounded-2xl">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : loading && revisions.length === 0 ? (
        <div className="mt-6 space-y-5">
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32 rounded-2xl" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_.8fr]">
            <Skeleton className="h-80 rounded-2xl" />
            <Skeleton className="h-80 rounded-2xl" />
          </div>
        </div>
      ) : (
        <>
          <div className="mt-6 grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Live revision"
              value={currentPublished ? `v${currentPublished.revisionNo}` : '—'}
              icon={<Rocket className="size-4" />}
              tone={currentPublished ? 'success' : 'default'}
              hint={currentPublished ? `Published ${fmtDateTime(currentPublished.publishedAt)}` : 'No result published yet'}
            />
            <StatCard
              label="Scheduled"
              value={scheduled ? `v${scheduled.revisionNo}` : 'None'}
              icon={<CalendarClock className="size-4" />}
              tone={scheduled ? 'warning' : 'default'}
              hint={scheduled ? `Announced for ${fmtDateTime(scheduled.announcedAt)}` : 'No revision waiting for its minute'}
            />
            <StatCard
              label="Merit entries"
              value={stats ? fmtNumber(stats.latestEntryCount) : '—'}
              icon={<ListOrdered className="size-4" />}
              tone="primary"
              hint={stats?.latest ? `Latest v${stats.latest.revisionNo} · ${titleCase(stats.latest.status)}` : 'Snapshot entries appear after publishing'}
            />
            <StatCard
              label="All revisions"
              value={stats ? fmtNumber(stats.total) : '—'}
              icon={<History className="size-4" />}
              hint={`${fmtNumber(stats?.published ?? 0)} published in history · superseded snapshots stay immutable`}
            />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-[1.05fr_.95fr] items-start">
            {/* gate */}
            <Card className={cn('rounded-2xl', gate?.ok ? 'border-emerald-200/80' : gate ? 'border-amber-200/80' : undefined)}>
              <CardHeader
                icon={<Gauge className="size-4" />}
                title="Publication gate"
                description="Checked continuously here and re-evaluated inside the publish transaction. A blocked gate cannot release a snapshot."
                action={
                  gate ? (
                    <Badge tone={gate.ok ? 'success' : 'warning'} dot>
                      {gate.ok ? 'Open' : `${gate.blockers.length} blocker(s)`}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )
                }
              />
              <CardContent className="pt-0">
                {!gate ? (
                  <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs text-muted-foreground">
                    The gate is available to admin and controller roles.
                  </div>
                ) : gate.ok ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-4 flex items-start gap-3">
                    <div className="size-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                      <ShieldCheck className="size-4" />
                    </div>
                    <div>
                      <div className="text-sm font-medium text-emerald-900">All publication conditions are met</div>
                      <div className="text-xs text-emerald-800/80 mt-1 leading-relaxed">
                        Keys are final, every scorable sheet is scored, and scores are normalised with the latest version. A scheduled or new revision can now be published.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5 flex items-start gap-3">
                      <ShieldAlert className="size-4 text-amber-700 shrink-0 mt-0.5" />
                      <div>
                        <div className="text-sm font-medium text-amber-900">Publishing is blocked</div>
                        <div className="text-xs text-amber-800/80 mt-0.5 leading-relaxed">Resolve every blocker below in Scanning & scoring, then refresh.</div>
                      </div>
                    </div>
                    <ul className="space-y-2">
                      {gate.blockers.map((b, i) => (
                        <li key={i} className="rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5 text-xs flex items-start gap-2.5">
                          <span className="size-5 rounded-md bg-amber-100 text-amber-800 font-mono text-[10px] flex items-center justify-center shrink-0">{i + 1}</span>
                          <span className="leading-relaxed">{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {PIPELINE.map((p) => (
                    <div key={p.step} className={cn('rounded-xl border p-2.5', gate?.ok ? 'border-emerald-200/70 bg-emerald-50/40' : 'border-border/70 bg-muted/20')}>
                      <div className={cn('size-5 rounded-md text-[10px] font-mono flex items-center justify-center', gate?.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-muted text-muted-foreground')}>
                        {p.step}
                      </div>
                      <div className="text-[11px] font-medium mt-1.5 leading-tight">{p.title}</div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* how publishing works */}
            <Card className="rounded-2xl">
              <CardHeader icon={<Rocket className="size-4" />} title="How a release works" description="Predictable, atomic and explainable for every candidate." />
              <CardContent className="pt-0 space-y-3">
                {[
                  { icon: <CalendarClock className="size-4" />, title: 'Schedule for an announced minute', body: 'A revision records its announced time and reason. It becomes the next revision number and supersedes the live snapshot only when published.' },
                  { icon: <FileCheck2 className="size-4" />, title: 'One atomic snapshot', body: 'Ranks, raw marks, normalised marks and per-candidate mark changes are written together in a single transaction with a merit hash.' },
                  { icon: <Wrench className="size-4" />, title: 'Later corrections, new revision', body: 'Never mutate a published snapshot. Revise the key or schedule a fresh revision; the previous snapshot remains as immutable history.' },
                  { icon: <ShieldCheck className="size-4" />, title: 'Rebuild from evidence', body: 'The current published revision can be rebuilt from primary evidence (sheets, keys, normalisation) and must reproduce the same merit hash.' },
                ].map((s) => (
                  <div key={s.title} className="flex gap-3">
                    <div className="size-8 rounded-lg bg-accent text-accent-foreground flex items-center justify-center shrink-0">{s.icon}</div>
                    <div>
                      <div className="text-xs font-medium">{s.title}</div>
                      <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{s.body}</div>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* revisions */}
          <Card className="mt-6 rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-border/60 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
                  <History className="size-4 text-muted-foreground" /> Result revisions
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">Newest first. Published snapshots are never edited in place.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {scheduled && (
                  <Badge tone="warning" dot>
                    v{scheduled.revisionNo} scheduled · {timeAgo(scheduled.announcedAt)}
                  </Badge>
                )}
                {currentPublished && (
                  <Badge tone="success" dot>
                    v{currentPublished.revisionNo} live
                  </Badge>
                )}
              </div>
            </div>

            {revisions.length === 0 ? (
              <EmptyState
                icon={<Trophy className="size-5" />}
                title="No result revisions yet"
                description="Once scoring is complete and the publication gate is open, schedule a revision for an announced minute to release results."
                action={
                  canOps ? (
                    <Button size="sm" className="rounded-lg" onClick={() => setScheduleOpen(true)}>
                      <CalendarClock className="size-3.5" /> Schedule first revision
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Revision</Th>
                    <Th>Status</Th>
                    <Th>Announced / published</Th>
                    <Th>Reason</Th>
                    <Th align="right">Entries</Th>
                    <Th align="right">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {revisions.map((rev) => {
                    const total = Number((rev.summary as { count?: number })?.count ?? 0);
                    const hash = typeof rev.summary?.meritHash === 'string' ? (rev.summary.meritHash as string) : null;
                    const isFuture = new Date(rev.announcedAt).getTime() > Date.now();
                    return (
                      <tr key={rev.id} className={cn('align-top hover:bg-muted/20 transition-colors', rev.status === 'published' && 'bg-emerald-50/20')}>
                        <Td>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-base">v{rev.revisionNo}</span>
                            {rev.supersedesRevisionNo != null && <span className="text-[10px] text-muted-foreground">supersedes v{rev.supersedesRevisionNo}</span>}
                          </div>
                          <div className="text-[10px] text-muted-foreground mt-0.5">by {rev.createdBy}</div>
                        </Td>
                        <Td>
                          <Badge tone={rev.status === 'published' ? 'success' : rev.status === 'scheduled' ? 'warning' : 'neutral'} dot>
                            {titleCase(rev.status)}
                          </Badge>
                          {rev.status === 'scheduled' && isFuture && (
                            <div className="text-[10px] text-muted-foreground mt-1 inline-flex items-center gap-1">
                              <Clock3 className="size-3" /> opens {fmtDateTime(rev.announcedAt)}
                            </div>
                          )}
                        </Td>
                        <Td>
                          <div className="text-xs">
                            <span className="text-muted-foreground">Announced </span>
                            {fmtDateTime(rev.announcedAt)}
                          </div>
                          {rev.publishedAt && (
                            <div className="text-xs mt-0.5">
                              <span className="text-muted-foreground">Published </span>
                              {fmtDateTime(rev.publishedAt)}
                            </div>
                          )}
                          {rev.status === 'superseded' && <div className="text-[10px] text-muted-foreground mt-0.5">immutable history</div>}
                        </Td>
                        <Td className="max-w-[16rem]">
                          <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2" title={rev.reason}>
                            {rev.reason || '—'}
                          </p>
                          {hash && (
                            <div className="mt-1 inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
                              <Hash className="size-3" /> <span className="font-mono">{hash.slice(0, 12)}…</span>
                              <CopyButton text={hash} label="Copy hash" />
                            </div>
                          )}
                        </Td>
                        <Td align="right" className="tabular">
                          {rev.status === 'scheduled' ? <span className="text-muted-foreground text-xs">—</span> : <span className="font-medium">{fmtNumber(total)}</span>}
                        </Td>
                        <Td align="right">
                          <div className="flex flex-col items-end gap-1.5">
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {rev.status !== 'scheduled' && (
                                <Button size="sm" variant="outline" className="rounded-lg h-7 text-[11px]" onClick={() => openEntries(rev)}>
                                  <ListOrdered className="size-3.5" /> Merit list
                                </Button>
                              )}
                              {rev.status === 'scheduled' && canOps && (
                                <Button size="sm" className="rounded-lg h-7 text-[11px]" onClick={() => setPublishTarget(rev)} disabled={busy !== null}>
                                  <Rocket className="size-3.5" /> Publish
                                </Button>
                              )}
                              {rev.status === 'published' && canOps && (
                                <Button size="sm" variant="outline" className="rounded-lg h-7 text-[11px]" onClick={() => setRebuildTarget(rev)} disabled={busy !== null}>
                                  <Wrench className="size-3.5" /> Rebuild
                                </Button>
                              )}
                            </div>
                            {rev.status === 'superseded' && <span className="text-[10px] text-muted-foreground">Read-only history</span>}
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
            <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
              <span>{fmtNumber(revisions.length)} revision(s)</span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Results only ever read the published snapshot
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
            toast.success('Result revision scheduled', msg);
            setScheduleOpen(false);
            await load(true);
          }}
        />
      )}

      {/* -------------------------- publish confirmation -------------------------- */}
      <Modal
        open={publishTarget !== null}
        onClose={() => { if (busy !== 'publish') setPublishTarget(null); }}
        title={publishTarget ? `Publish revision v${publishTarget.revisionNo} now?` : 'Publish revision'}
        description={publishTarget ? `Announced for ${fmtDateTime(publishTarget.announcedAt)} · ${publishTarget.reason || 'no reason recorded'}` : undefined}
        size="md"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setPublishTarget(null)} disabled={busy === 'publish'}>
              Cancel
            </Button>
            <Button className="rounded-xl" loading={busy === 'publish'} onClick={() => void publishNow()}>
              <Rocket className="size-4" /> Publish snapshot
            </Button>
          </>
        }
      >
        {publishTarget && (
          <div className="space-y-3">
            {gate && !gate.ok && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900 leading-relaxed">
                <div className="font-medium flex items-center gap-1.5">
                  <AlertTriangle className="size-3.5" /> The gate is currently closed
                </div>
                <ul className="mt-1.5 list-disc pl-4 space-y-0.5">
                  {gate.blockers.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
                <div className="mt-1.5">Submitting now will be refused until these are resolved.</div>
              </div>
            )}
            {new Date(publishTarget.announcedAt).getTime() > Date.now() && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900 flex items-start gap-2 leading-relaxed">
                <Clock3 className="size-3.5 shrink-0 mt-0.5" /> The announced minute ({fmtDateTime(publishTarget.announcedAt)}) has not been reached. Publishing before the announced time is
                refused so no candidate sees results early.
              </div>
            )}
            <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs text-muted-foreground leading-relaxed">
              Publishing atomically writes the merit snapshot: ranks by normalised marks (ties broken deterministically), raw and normalised marks, and each candidate’s mark
              changes. {publishTarget.supersedesRevisionNo != null ? `Revision v${publishTarget.supersedesRevisionNo} becomes immutable history.` : 'This is the first published revision.'}
            </div>
          </div>
        )}
      </Modal>

      {/* -------------------------- rebuild confirmation -------------------------- */}
      <Modal
        open={rebuildTarget !== null}
        onClose={() => { if (busy !== 'rebuild') setRebuildTarget(null); }}
        title={rebuildTarget ? `Rebuild merit list for v${rebuildTarget.revisionNo}?` : 'Rebuild merit list'}
        description="Recomputes entries from primary evidence and checks the result reproduces the published merit hash."
        size="md"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setRebuildTarget(null)} disabled={busy === 'rebuild'}>
              Cancel
            </Button>
            <Button className="rounded-xl" loading={busy === 'rebuild'} onClick={() => void rebuildNow()}>
              <Wrench className="size-4" /> Rebuild snapshot
            </Button>
          </>
        }
      >
        <div className="text-xs text-muted-foreground leading-relaxed space-y-2">
          <p>
            The rebuild re-reads each candidate’s primary evidence: the answer sheet, the immutable key version it was scored against, and the normalisation statistics. It never trusts
            later unpublished edits in place.
          </p>
          <p className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5">
            If the recomputed merit hash differs from the published hash, the rebuild is refused and the live snapshot is left untouched. Only the current published revision can be
            rebuilt; older revisions are immutable history.
          </p>
        </div>
      </Modal>

      {/* -------------------------- entries drawer -------------------------- */}
      <Drawer
        open={viewing !== null}
        onClose={() => setViewing(null)}
        width="max-w-4xl"
        title={viewing ? `Merit list · Revision v${viewing.revisionNo}` : 'Merit list'}
        description={
          viewing
            ? `${titleCase(viewing.status)} · ${fmtDateTime(viewing.publishedAt ?? viewing.announcedAt)} · ${fmtNumber(entriesTotal)} ranked candidate(s)`
            : undefined
        }
        footer={
          viewing && (
            <div className="flex flex-wrap items-center justify-between gap-3 w-full">
              <span className="text-[11px] text-muted-foreground">
                {entriesTotal > 0 ? `${fmtNumber(Math.min(entriesOffset + 1, entriesTotal))}–${fmtNumber(Math.min(entriesOffset + PAGE, entriesTotal))} of ${fmtNumber(entriesTotal)}` : 'No entries'}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-lg"
                  disabled={entriesOffset === 0 || entriesLoading}
                  onClick={() => viewing && void loadEntries(viewing.revisionNo, Math.max(0, entriesOffset - PAGE))}
                >
                  <ArrowLeft className="size-3.5" /> Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-lg"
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
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">Reason</div>
                <div className="text-xs font-medium mt-0.5 leading-snug">{viewing.reason || '—'}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">Entries in snapshot</div>
                <div className="font-semibold text-lg tabular mt-0.5">{fmtNumber(entriesTotal)}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">Merit hash</div>
                {typeof viewing.summary?.meritHash === 'string' ? (
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="font-mono text-[11px] truncate">{(viewing.summary.meritHash as string).slice(0, 18)}…</span>
                    <CopyButton text={viewing.summary.meritHash as string} />
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground mt-1">Not published</div>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input
                value={entrySearch}
                onChange={(e) => setEntrySearch(e.target.value)}
                placeholder="Filter the loaded page by name, application no. or rank…"
                className="pl-9 h-9 rounded-xl text-xs"
              />
            </div>

            {entriesError ? (
              <ErrorState error={entriesError} onRetry={() => void loadEntries(viewing.revisionNo, entriesOffset)} />
            ) : entriesLoading && entries.length === 0 ? (
              <div className="space-y-2.5">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <Skeleton key={i} className="h-10 rounded-xl" />
                ))}
              </div>
            ) : filteredEntries.length === 0 ? (
              <EmptyState
                icon={<Medal className="size-5" />}
                title={entries.length === 0 ? 'No snapshot entries' : 'No entries match that filter'}
                description={entries.length === 0 ? 'This revision has no entries yet.' : 'Clear the filter to see the loaded page again.'}
              />
            ) : (
              <div className="rounded-xl border border-border/70 overflow-hidden">
                <Table>
                  <thead>
                    <tr>
                      <Th align="right">Rank</Th>
                      <Th>Candidate</Th>
                      <Th>Shift</Th>
                      <Th align="right">Raw</Th>
                      <Th align="right">Normalised</Th>
                      <Th align="right">Wrong</Th>
                      <Th>Changes</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEntries.map((e) => {
                      const changes = Array.isArray(e.markChanges) ? e.markChanges : [];
                      return (
                        <tr key={`${e.applicationNo}-${e.rank}`} className="hover:bg-muted/20">
                          <Td align="right">
                            <span className={cn('inline-flex min-w-8 justify-center rounded-lg px-2 py-0.5 font-mono text-xs font-semibold', e.rank <= 3 ? 'bg-amber-100 text-amber-900' : 'bg-muted text-foreground')}>
                              #{e.rank}
                            </span>
                          </Td>
                          <Td>
                            <div className="text-xs font-medium">{e.name}</div>
                            <div className="font-mono text-[10px] text-muted-foreground">{e.applicationNo}</div>
                          </Td>
                          <Td>
                            <Badge tone="neutral">Shift {e.shiftNo}</Badge>
                          </Td>
                          <Td align="right" className="tabular text-xs">{Number(e.rawMarks).toFixed(2)}</Td>
                          <Td align="right" className="tabular text-xs font-semibold">{Number(e.normalisedMarks).toFixed(2)}</Td>
                          <Td align="right" className="tabular text-xs">{e.wrongCount}</Td>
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
            <div className="text-[11px] text-muted-foreground leading-relaxed flex items-start gap-1.5">
              <CheckCircle2 className="size-3.5 text-primary shrink-0 mt-0.5" />
              Ranked by normalised marks with deterministic tie-breaking. This is the same snapshot each candidate reads from the portal.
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
      setError('Give a short reason for this revision (at least 3 characters).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post<{ revisionNo: number; announcedAt: string }>('/api/admin/results/revisions', {
        announcedAt: when.toISOString(),
        reason: reason.trim(),
      });
      await onDone(`Revision v${res.revisionNo} announced for ${fmtDateTime(res.announcedAt)}`);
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
      title="Schedule a result revision"
      description="Creates the next revision number. It is published only once its announced minute arrives AND the publication gate is open."
      size="md"
      footer={
        <>
          <Button variant="outline" className="rounded-xl" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="schedule-result-form" className="rounded-xl" loading={submitting}>
            <CalendarClock className="size-4" /> Schedule revision
          </Button>
        </>
      }
    >
      <form id="schedule-result-form" onSubmit={submit} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
            <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {error}
          </div>
        )}
        {gate && !gate.ok && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900 leading-relaxed">
            <div className="font-medium">The gate is currently closed</div>
            <ul className="mt-1.5 list-disc pl-4 space-y-0.5">
              {gate.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
            <div className="mt-1.5">You can still schedule, but publishing will be refused until these are resolved.</div>
          </div>
        )}
        <Field label="Announced date & time" hint="Your local time · shown to candidates exactly as this minute">
          <Input type="datetime-local" value={announcedAt} onChange={(e) => setAnnouncedAt(e.target.value)} className="h-10 rounded-xl" disabled={submitting} />
        </Field>
        <Field label="Reason for revision" hint="Shown to candidates and stored in the audit trail">
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Initial publication / Answer key v2 for shift 2 applied"
            disabled={submitting}
          />
        </Field>
        <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-[11px] text-muted-foreground leading-relaxed flex items-start gap-2">
          <ShieldCheck className="size-3.5 shrink-0 mt-0.5 text-primary" />
          If this revision supersedes a live result, the previous snapshot becomes immutable history the moment the new one publishes. Candidates see the corrected rank and
          exactly what changed for them.
        </div>
      </form>
    </Modal>
  );
}
