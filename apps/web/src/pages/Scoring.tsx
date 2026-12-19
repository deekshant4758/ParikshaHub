import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  CheckCircle2,
  ClipboardList,
  FileWarning,
  Filter,
  KeyRound,
  ListChecks,
  PenLine,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Sigma,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { api, qs } from '../lib/api';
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
  Select,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  Td,
  Textarea,
  Th,
  useToast,
} from '../components/ui';

interface KeyLatest {
  shiftNo: number;
  version: number;
  status: string;
  id: string;
}

interface Normalisation {
  id: string;
  version: number;
  overallMean: string | number;
  overallStddev: string | number;
  shiftStats: Record<string, { mean: number; stddev: number; count: number }>;
  reason: string;
  createdAt: string;
}

interface Overview {
  sheets: { total: number; scored: number; manualReview: number; absent: number; invalid: number };
  normalisation: Normalisation | null;
  keys: KeyLatest[];
}

interface KeyRow extends KeyLatest {
  questions: Array<{ q: number; correct: string[]; dropped?: boolean }>;
  createdBy: string;
  createdAt: string;
}

interface SheetRow {
  id: string;
  sheet_id: string;
  shift_no: number;
  status: string;
  machine_readable: boolean;
  hub_id: string | null;
  batch_id: string | null;
  applicant_id: string;
  applicant_name: string;
  application_no: string;
  created_at: string;
  updated_at: string;
  raw_marks: string | number | null;
  normalised_marks: string | number | null;
  correct_count: number | null;
  wrong_count: number | null;
  blank_count: number | null;
  score_status: string | null;
}

interface SheetDetail extends Omit<SheetRow, 'applicant_name' | 'application_no'> {
  applicant_name: string;
  application_no: string;
  responses: Record<string, string | null> | null;
  image_key: string;
  image_sha256: string;
}

type SheetFilter = 'all' | 'scored' | 'manual_review' | 'uploaded' | 'absent' | 'invalid';

const SHEET_TABS: Array<{ value: SheetFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'scored', label: 'Scored' },
  { value: 'manual_review', label: 'Manual review' },
  { value: 'uploaded', label: 'Queued' },
  { value: 'absent', label: 'Absent' },
  { value: 'invalid', label: 'Invalid' },
];

export default function Scoring() {
  const { user } = useAuth();
  const toast = useToast();
  const canRun = can.ops(user?.role);
  const canExam = can.exam(user?.role);

  const [overview, setOverview] = useState<Overview | null>(null);
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [keysAllowed, setKeysAllowed] = useState(true);
  const [sheets, setSheets] = useState<SheetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sheetError, setSheetError] = useState<unknown>(null);
  const [sheetFilter, setSheetFilter] = useState<SheetFilter>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // key modals
  const [reviseKey, setReviseKey] = useState<{ shiftNo: number } | null>(null);
  const [viewKey, setViewKey] = useState<KeyRow | null>(null);
  const [finaliseShift, setFinaliseShift] = useState<KeyLatest | null>(null);

  // manual review modal
  const [reviewSheet, setReviewSheet] = useState<SheetRow | null>(null);
  const [reviewDetail, setReviewDetail] = useState<SheetDetail | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewText, setReviewText] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSubmitting, setReviewSubmitting] = useState(false);

  const loadAll = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    setSheetError(null);
    try {
      const [ov, sh] = await Promise.all([
        api.get<Overview>('/api/admin/scoring/overview'),
        api.get<{ sheets: SheetRow[] }>(`/api/admin/sheets${qs({ status: sheetFilter })}`).catch((e) => {
          setSheetError(e);
          return { sheets: [] as SheetRow[] };
        }),
      ]);
      setOverview(ov);
      setSheets(sh.sheets);
      try {
        const ks = await api.get<{ keys: KeyRow[] }>('/api/admin/keys');
        setKeys(ks.keys);
        setKeysAllowed(true);
      } catch {
        setKeysAllowed(false);
        setKeys([]);
      }
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [sheetFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function normalise() {
    setBusy('norm');
    try {
      const r = await api.post<{ version: number | null; count?: number; reused?: boolean }>('/api/admin/scoring/normalise', { reason: 'Manual normalisation from scoring workspace' });
      if (r.version == null) toast.info('Nothing to normalise', 'No scored sheets exist yet.');
      else toast.success(`Normalisation v${r.version} ${r.reused ? 'reused' : 'computed'}`, `${fmtNumber(r.count ?? 0)} scored sheet(s) updated with normalised marks.`);
      await loadAll(true);
    } catch (e) {
      toast.error('Normalisation failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function finalise() {
    if (!finaliseShift) return;
    const shift = finaliseShift;
    setBusy('finalise');
    try {
      await api.post(`/api/admin/keys/${shift.shiftNo}/finalise`);
      toast.success(`Shift ${shift.shiftNo} key finalised`, `Version ${shift.version} is now the final answer key used for scoring.`);
      setFinaliseShift(null);
      await loadAll(true);
    } catch (e) {
      toast.error('Could not finalise key', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function openReview(row: SheetRow) {
    setReviewSheet(row);
    setReviewDetail(null);
    setReviewError(null);
    setReviewText('');
    setReviewLoading(true);
    api
      .get<{ sheet: SheetDetail }>(`/api/admin/sheets/${encodeURIComponent(row.sheet_id)}`)
      .then((res) => {
        setReviewDetail(res.sheet);
        const existing = res.sheet.responses;
        if (existing && typeof existing === 'object' && Object.keys(existing).length > 0) {
          setReviewText(JSON.stringify(existing, null, 2));
        } else {
          const blank: Record<string, null> = {};
          for (let q = 1; q <= 150; q++) blank[String(q)] = null;
          setReviewText(JSON.stringify(blank, null, 2));
        }
      })
      .catch((e) => setReviewError(e instanceof Error ? e.message : String(e)))
      .finally(() => setReviewLoading(false));
  }

  async function submitReview(e: FormEvent) {
    e.preventDefault();
    if (!reviewSheet) return;
    setReviewError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(reviewText);
    } catch {
      setReviewError('Responses must be valid JSON, e.g. { "1": "B", "2": null }.');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setReviewError('Responses must be a JSON object keyed by question number.');
      return;
    }
    const cleaned: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^\d+$/.test(k)) {
        setReviewError(`Question key "${k}" must be numeric.`);
        return;
      }
      const n = Number(k);
      if (n < 1 || n > 150) {
        setReviewError(`Question ${k} is outside 1–150.`);
        return;
      }
      if (v === null || v === '') cleaned[k] = null;
      else if (typeof v === 'string' && /^[A-Fa-f]$/.test(v.trim())) cleaned[k] = v.trim().toUpperCase();
      else {
        setReviewError(`Question ${k}: response must be a single option letter (A–F) or null for blank.`);
        return;
      }
    }
    if (Object.keys(cleaned).length === 0) {
      setReviewError('Provide at least one question response.');
      return;
    }
    setReviewSubmitting(true);
    try {
      const res = await api.post<{ sheetId: string; status: string }>(`/api/admin/sheets/${encodeURIComponent(reviewSheet.sheet_id)}/review`, { responses: cleaned });
      toast.success('Manual review submitted', `${reviewSheet.sheet_id} queued for scoring (${res.status.replace(/_/g, ' ')}).`);
      setReviewSheet(null);
      await loadAll(true);
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewSubmitting(false);
    }
  }

  const counts = useMemo(() => {
    if (!overview) return { total: 0, scored: 0 };
    return { total: overview.sheets.total, scored: overview.sheets.scored };
  }, [overview]);

  const visibleSheets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sheets.filter((s) => {
      if (!q) return true;
      return `${s.sheet_id} ${s.applicant_name} ${s.application_no} ${s.shift_no}`.toLowerCase().includes(q);
    });
  }, [sheets, search]);

  const latestKeyByShift = useMemo(() => {
    const m = new Map<number, KeyLatest>();
    for (const k of overview?.keys ?? []) if (!m.has(k.shiftNo)) m.set(k.shiftNo, k);
    return [...m.values()].sort((a, b) => a.shiftNo - b.shiftNo);
  }, [overview]);

  const historyByShift = useMemo(() => {
    const m = new Map<number, KeyRow[]>();
    for (const k of keys) {
      const arr = m.get(k.shiftNo) ?? [];
      arr.push(k);
      m.set(k.shiftNo, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => b.version - a.version);
    return m;
  }, [keys]);

  if (loading && !overview) {
    return (
      <AppPage>
        <div className="space-y-6">
          <Skeleton className="h-20 w-full max-w-xl" />
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32 rounded-2xl" />
            ))}
          </div>
          <div className="grid lg:grid-cols-3 gap-4">
            <Skeleton className="h-80 rounded-2xl lg:col-span-2" />
            <Skeleton className="h-80 rounded-2xl" />
          </div>
        </div>
      </AppPage>
    );
  }
  if (error && !overview) {
    return (
      <AppPage>
        <ErrorState error={error} onRetry={() => { setLoading(true); void loadAll(); }} />
      </AppPage>
    );
  }
  if (!overview) return null;

  const sh = overview.sheets;
  const norm = overview.normalisation;
  const readyForGate = sh.total > 0 && sh.scored >= sh.total && latestKeyByShift.every((k) => k.status === 'final') && Boolean(norm);

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <ScanLine className="size-4" /> Evaluation pipeline
          </>
        }
        title="Scanning & scoring"
        description="Hub uploads are resumable and idempotent; answer keys are immutable versions; scores are normalised across shifts before results can open."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => void loadAll(true)} loading={refreshing}>
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button variant="outline" className="rounded-xl" onClick={() => void normalise()} loading={busy === 'norm'} disabled={!canRun || busy !== null} title={!canRun ? 'Requires admin or controller' : undefined}>
              <Sigma className="size-4" /> Normalise scores
            </Button>
            <Button className="rounded-xl" onClick={() => setReviseKey({ shiftNo: latestKeyByShift[0]?.shiftNo ?? 1 })} disabled={!canExam || latestKeyByShift.length === 0} title={!canExam ? 'Requires admin, controller or examiner' : undefined}>
              <PenLine className="size-4" /> Revise answer key
            </Button>
          </>
        }
      />

      {!canRun && (
        <div className="mt-5 rounded-xl border border-border/70 bg-muted/40 px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
          <AlertTriangle className="size-4 shrink-0" /> Normalising scores requires admin or controller. {canExam ? 'You can revise and finalise answer keys and submit manual reviews.' : 'Your role has read-only access to scoring.'}
        </div>
      )}

      <div className="grid mt-6 gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Answer sheets"
          value={fmtNumber(sh.total)}
          icon={<ClipboardList className="size-4" />}
          hint={`${pct(sh.scored, Math.max(1, sh.total))} scored · ${fmtNumber(sh.manualReview)} need review`}
        />
        <StatCard
          label="Scored"
          value={fmtNumber(sh.scored)}
          icon={<CheckCircle2 className="size-4" />}
          tone={sh.total > 0 && sh.scored >= sh.total ? 'success' : 'default'}
          hint={
            <span className="inline-flex items-center gap-2">
              <Progress value={sh.scored} max={Math.max(1, sh.total)} tone={sh.total > 0 && sh.scored >= sh.total ? 'success' : 'primary'} className="w-20" />
              {sh.absent > 0 ? `${sh.absent} absent` : 'no absentees flagged'}
            </span>
          }
        />
        <StatCard
          label="Isolated sheets"
          value={fmtNumber(sh.manualReview + sh.invalid)}
          icon={<FileWarning className="size-4" />}
          tone={sh.manualReview + sh.invalid > 0 ? 'warning' : 'default'}
          hint={`${fmtNumber(sh.manualReview)} manual review · ${fmtNumber(sh.invalid)} invalid`}
        />
        <StatCard
          label="Normalisation"
          value={norm ? `v${norm.version}` : '—'}
          icon={<Sigma className="size-4" />}
          tone={norm ? 'primary' : 'warning'}
          hint={
            norm ? (
              <>mean {Number(norm.overallMean).toFixed(2)} · σ {Number(norm.overallStddev).toFixed(2)}</>
            ) : (
              'Scores have not been normalised yet'
            )
          }
        />
      </div>

      {/* evaluation readiness */}
      <div className="mt-6 grid gap-4 lg:grid-cols-[1.15fr_.85fr]">
        <Card className="rounded-2xl">
          <CardHeader
            icon={<BarChart3 className="size-4" />}
            title="Sheet progress"
            description="Each sheet is scored, reviewed or isolated before the publication gate can open."
            action={<Badge tone={readyForGate ? 'success' : 'warning'} dot>{readyForGate ? 'Ready for results' : 'In progress'}</Badge>}
          />
          <CardContent>
            <div className="flex h-3 rounded-full overflow-hidden bg-muted">
              {[
                { key: 'scored', n: sh.scored, cls: 'bg-emerald-500', label: 'Scored' },
                { key: 'review', n: sh.manualReview, cls: 'bg-amber-500', label: 'Manual review' },
                { key: 'absent', n: sh.absent, cls: 'bg-slate-400', label: 'Absent' },
                { key: 'invalid', n: sh.invalid, cls: 'bg-destructive', label: 'Invalid' },
                { key: 'other', n: Math.max(0, sh.total - sh.scored - sh.manualReview - sh.absent - sh.invalid), cls: 'bg-primary', label: 'Queued' },
              ].map((seg) => (
                <div key={seg.key} className={seg.cls} style={{ width: `${sh.total ? (seg.n / sh.total) * 100 : 0}%` }} title={`${seg.label}: ${seg.n}`} />
              ))}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-4">
              {[
                { label: 'Scored', n: sh.scored, dot: 'bg-emerald-500' },
                { label: 'Manual review', n: sh.manualReview, dot: 'bg-amber-500' },
                { label: 'Absent', n: sh.absent, dot: 'bg-slate-400' },
                { label: 'Invalid', n: sh.invalid, dot: 'bg-destructive' },
                { label: 'Queued', n: Math.max(0, sh.total - sh.scored - sh.manualReview - sh.absent - sh.invalid), dot: 'bg-primary' },
              ].map((s) => (
                <div key={s.label}>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className={cn('size-2 rounded-full', s.dot)} /> {s.label}
                  </div>
                  <div className="font-semibold text-lg tabular mt-0.5">{fmtNumber(s.n)}</div>
                </div>
              ))}
            </div>
            <div className="mt-4 rounded-xl border border-border/70 bg-muted/25 p-4">
              <div className="text-xs font-medium">How normalisation works</div>
              <div className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Each shift is standardised against its own mean and standard deviation, then mapped onto the overall mean and spread
                so candidates from different shifts compete on the same scale. Scored marks are rounded to 2 decimals. If a shift has
                zero variance, its candidates receive the overall mean. Every recomputation writes a new immutable version and a
                revised answer key automatically re-scores and re-normalises its shift.
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardHeader
            icon={<Sigma className="size-4" />}
            title="Latest normalisation"
            description={norm ? `Version ${norm.version} · ${titleCase(norm.reason || 'normalisation')}` : 'No normalisation version yet'}
            action={norm ? <Badge tone="success">v{norm.version}</Badge> : <Badge tone="warning">Pending</Badge>}
          />
          <CardContent className="pt-0">
            {norm ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Overall mean</div>
                    <div className="font-semibold text-xl tabular mt-0.5">{Number(norm.overallMean).toFixed(2)}</div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Overall σ</div>
                    <div className="font-semibold text-xl tabular mt-0.5">{Number(norm.overallStddev).toFixed(2)}</div>
                  </div>
                </div>
                <div className="rounded-xl border border-border/70 overflow-hidden">
                  <Table>
                    <thead>
                      <tr>
                        <Th>Shift</Th>
                        <Th align="right">Mean</Th>
                        <Th align="right">σ</Th>
                        <Th align="right">Sheets</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(norm.shiftStats ?? {})
                        .sort(([a], [b]) => Number(a) - Number(b))
                        .map(([shift, st]) => (
                          <tr key={shift}>
                            <Td>Shift {shift}</Td>
                            <Td align="right" className="tabular">{Number(st.mean).toFixed(2)}</Td>
                            <Td align="right" className="tabular">{Number(st.stddev).toFixed(2)}</Td>
                            <Td align="right" className="tabular">{fmtNumber(st.count)}</Td>
                          </tr>
                        ))}
                    </tbody>
                  </Table>
                </div>
                <div className="text-[11px] text-muted-foreground">Computed {fmtDateTime(norm.createdAt)}</div>
              </div>
            ) : (
              <EmptyState
                icon={<Sigma className="size-5" />}
                title="Not normalised yet"
                description="Scored sheets appear here once normalisation runs. A revised key triggers it automatically in the background."
                className="py-8"
              />
            )}
          </CardContent>
        </Card>
      </div>

      {/* answer keys */}
      <div className="mt-8 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-semibold text-xl tracking-tight flex items-center gap-2">
            <KeyRound className="size-5 text-muted-foreground" /> Answer keys
          </h2>
          <p className="text-sm text-muted-foreground mt-1">Revision creates a new immutable version; old versions are retained for audit and never deleted.</p>
        </div>
        {!keysAllowed && (
          <Badge tone="neutral">Your role can view the latest key per shift only</Badge>
        )}
      </div>

      <div className="grid mt-4 gap-4 md:grid-cols-3">
        {latestKeyByShift.length === 0 ? (
          <Card className="rounded-2xl md:col-span-3">
            <EmptyState icon={<KeyRound className="size-5" />} title="No answer keys yet" description="Seed the demo data or create keys through the scoring service to begin evaluation." />
          </Card>
        ) : (
          latestKeyByShift.map((k) => {
            const hist = historyByShift.get(k.shiftNo) ?? [];
            return (
              <Card key={k.shiftNo} className="rounded-2xl">
                <CardContent className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="size-10 rounded-xl bg-accent text-accent-foreground flex items-center justify-center">
                        <BookOpenCheck className="size-5" />
                      </div>
                      <div>
                        <div className="font-semibold text-base tracking-tight">Shift {k.shiftNo}</div>
                        <div className="text-[11px] text-muted-foreground">Latest key version</div>
                      </div>
                    </div>
                    <Badge tone={k.status === 'final' ? 'success' : k.status === 'provisional' ? 'warning' : 'neutral'} dot>
                      {titleCase(k.status)}
                    </Badge>
                  </div>
                  <div className="flex items-baseline gap-2 mt-4">
                    <span className="font-mono font-semibold text-3xl tracking-tight">v{k.version}</span>
                    <span className="text-xs text-muted-foreground">150 questions</span>
                  </div>
                  {hist.length > 1 && (
                    <div className="mt-2 text-[11px] text-muted-foreground">
                      {hist.length} versions retained · latest first: {hist.slice(0, 4).map((h) => `v${h.version}${h.status === 'superseded' ? ' (superseded)' : ''}`).join(', ')}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 mt-4">
                    {keysAllowed && hist.length > 0 && (
                      <Button variant="outline" size="sm" className="rounded-lg" onClick={() => setViewKey(hist[0] ?? null)}>
                        <ListChecks className="size-3.5" /> View questions
                      </Button>
                    )}
                    {canExam && k.status !== 'final' && (
                      <Button size="sm" className="rounded-lg" onClick={() => setFinaliseShift(k)}>
                        <CheckCircle2 className="size-3.5" /> Finalise v{k.version}
                      </Button>
                    )}
                    {canExam && (
                      <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => setReviseKey({ shiftNo: k.shiftNo })}>
                        <PenLine className="size-3.5" /> Revise
                      </Button>
                    )}
                  </div>
                  {hist.length > 1 && keysAllowed && (
                    <div className="mt-4 pt-3 border-t border-border/60 space-y-1.5">
                      {hist.slice(1, 4).map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() => setViewKey(h)}
                          className="w-full flex items-center justify-between gap-2 text-[11px] text-muted-foreground hover:text-foreground transition-colors rounded-lg px-1.5 py-1 hover:bg-muted/50"
                        >
                          <span>v{h.version} · {titleCase(h.status)}</span>
                          <span className="tabular">{fmtDateTime(h.createdAt)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      {/* sheets table */}
      <Card className="mt-6 rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
              <ClipboardList className="size-4 text-muted-foreground" /> Answer sheet worklist
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">Corrupt or unreadable sheets are isolated for manual review and never block sheets behind them.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Sheet id, candidate, application no.…" className="pl-9 h-9 w-64 rounded-xl text-xs" />
            </div>
            <div className="relative">
              <Filter className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground z-10" />
              <Select value={sheetFilter} onChange={(e) => setSheetFilter(e.target.value as SheetFilter)} className="pl-9 h-9 rounded-xl text-xs min-w-[9.5rem]">
                {SHEET_TABS.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        {sheetError ? (
          <ErrorState error={sheetError} onRetry={() => void loadAll(true)} />
        ) : loading && sheets.length === 0 ? (
          <div className="p-5 space-y-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-9 rounded-lg" />
            ))}
          </div>
        ) : visibleSheets.length === 0 ? (
          <EmptyState
            icon={<ClipboardList className="size-5" />}
            title={sheets.length === 0 ? 'No answer sheets in this view' : 'No sheets match your search'}
            description={sheets.length === 0 ? 'Uploads from district hubs will appear here as they are processed.' : 'Try a different sheet id or candidate name.'}
            action={search ? <Button variant="outline" size="sm" onClick={() => setSearch('')}>Clear search</Button> : undefined}
          />
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  <Th>Sheet</Th>
                  <Th>Candidate</Th>
                  <Th>Shift</Th>
                  <Th>Status</Th>
                  <Th align="right">Raw</Th>
                  <Th align="right">Normalised</Th>
                  <Th className="hidden lg:table-cell" align="right">Correct / Wrong / Blank</Th>
                  <Th align="right">Action</Th>
                </tr>
              </thead>
              <tbody>
                {visibleSheets.slice(0, 200).map((s) => (
                  <tr key={s.id} className="hover:bg-muted/20 transition-colors">
                    <Td>
                      <span className="font-mono text-xs">{s.sheet_id}</span>
                      {s.machine_readable === false && <Badge tone="warning" className="ml-2">Unreadable</Badge>}
                    </Td>
                    <Td>
                      <div className="text-xs font-medium">{s.applicant_name}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">{s.application_no}</div>
                    </Td>
                    <Td>
                      <Badge tone="neutral">Shift {s.shift_no}</Badge>
                    </Td>
                    <Td>
                      <Badge tone={statusTone(s.status)} dot>{titleCase(s.status)}</Badge>
                    </Td>
                    <Td align="right" className="tabular text-xs">{s.raw_marks != null ? Number(s.raw_marks).toFixed(2) : '—'}</Td>
                    <Td align="right" className="tabular text-xs font-medium">{s.normalised_marks != null ? Number(s.normalised_marks).toFixed(2) : '—'}</Td>
                    <Td className="hidden lg:table-cell text-[11px] text-muted-foreground tabular" align="right">
                      {s.correct_count != null ? `${s.correct_count} / ${s.wrong_count} / ${s.blank_count}` : '—'}
                    </Td>
                    <Td align="right">
                      {canExam && ['manual_review', 'needs_review', 'uploaded', 'invalid'].includes(s.status) ? (
                        <Button variant="outline" size="sm" className="rounded-lg" onClick={() => openReview(s)}>
                          <Wrench className="size-3.5" /> {s.status === 'invalid' ? 'Resolve' : 'Review'}
                        </Button>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">{s.status === 'scored' ? 'Scored' : '—'}</span>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
              <span>
                Showing {fmtNumber(Math.min(visibleSheets.length, 200))} of {fmtNumber(visibleSheets.length)} sheet(s)
                {sheets.length >= 1000 ? ' · first 1000 loaded' : ''}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="size-3.5 text-primary" /> Scoring rule: +1 correct, −0.25 wrong, 0 blank; dropped questions award +1 to everyone.
              </span>
            </div>
          </>
        )}
      </Card>

      {/* ------------------------------ Revise key modal ------------------------------ */}
      {reviseKey && (
        <ReviseKeyModal
          initialShift={reviseKey.shiftNo}
          latestKeys={latestKeyByShift}
          onClose={() => setReviseKey(null)}
          onDone={async (msg) => {
            toast.success('Answer key revised', msg);
            setReviseKey(null);
            await loadAll(true);
          }}
        />
      )}

      {/* ------------------------------ Finalise confirm ------------------------------ */}
      <Modal
        open={finaliseShift !== null}
        onClose={() => { if (busy !== 'finalise') setFinaliseShift(null); }}
        title={finaliseShift ? `Finalise shift ${finaliseShift.shiftNo} key v${finaliseShift.version}?` : 'Finalise key?'}
        description="A final key is the scoring key for its shift. You can still revise it later, which creates a new version and re-scores the shift."
        size="sm"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setFinaliseShift(null)} disabled={busy === 'finalise'}>Cancel</Button>
            <Button className="rounded-xl" loading={busy === 'finalise'} onClick={() => void finalise()}>
              <CheckCircle2 className="size-4" /> Finalise key
            </Button>
          </>
        }
      >
        <div className="rounded-xl border border-border/70 bg-muted/30 p-3.5 text-xs text-muted-foreground leading-relaxed">
          Finalising records an audit entry. Any earlier provisional key for this shift remains in history as superseded.
        </div>
      </Modal>

      {/* ------------------------------ View key modal ------------------------------ */}
      <Modal
        open={viewKey !== null}
        onClose={() => setViewKey(null)}
        title={viewKey ? `Shift ${viewKey.shiftNo} · answer key v${viewKey.version}` : 'Answer key'}
        description={viewKey ? `${titleCase(viewKey.status)} · created by ${viewKey.createdBy} · ${fmtDateTime(viewKey.createdAt)}` : undefined}
        size="xl"
      >
        {viewKey && (
          <div>
            <div className="flex flex-wrap gap-2 mb-4 text-[11px]">
              <Badge tone={viewKey.status === 'final' ? 'success' : 'neutral'}>{titleCase(viewKey.status)}</Badge>
              <Badge tone="neutral">{viewKey.questions.length} questions</Badge>
              <Badge tone="danger">{viewKey.questions.filter((q) => q.dropped).length} dropped</Badge>
              <Badge tone="primary">{viewKey.questions.filter((q) => !q.dropped && q.correct.length > 1).length} multi-answer</Badge>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
              {viewKey.questions.map((q) => (
                <div
                  key={q.q}
                  className={cn(
                    'rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 text-xs',
                    q.dropped ? 'border-amber-200 bg-amber-50/70' : q.correct.length > 1 ? 'border-violet-200 bg-violet-50/60' : 'border-border/70 bg-card',
                  )}
                >
                  <span className="font-mono text-[10px] text-muted-foreground">Q{q.q}</span>
                  {q.dropped ? (
                    <span className="text-[10px] font-medium text-amber-800">Dropped · +1</span>
                  ) : (
                    <span className="font-mono font-semibold text-primary">{q.correct.join(', ') || '—'}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      {/* ------------------------------ Manual review modal ------------------------------ */}
      <Modal
        open={reviewSheet !== null}
        onClose={() => { if (!reviewSubmitting) setReviewSheet(null); }}
        title={reviewSheet ? `Manual review · ${reviewSheet.sheet_id}` : 'Manual review'}
        description={reviewSheet ? `${reviewSheet.applicant_name} · ${reviewSheet.application_no} · Shift ${reviewSheet.shift_no}` : undefined}
        size="lg"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setReviewSheet(null)} disabled={reviewSubmitting}>Cancel</Button>
            <Button type="submit" form="manual-review-form" className="rounded-xl" loading={reviewSubmitting} disabled={reviewLoading || Boolean(reviewError && !reviewText)}>
              <CheckCircle2 className="size-4" /> Submit for scoring
            </Button>
          </>
        }
      >
        <form id="manual-review-form" onSubmit={submitReview} className="space-y-4">
          {reviewLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-64 rounded-xl" />
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[11px] text-amber-900 flex items-start gap-2 leading-relaxed">
                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                Enter the candidate’s responses exactly as read from the answer sheet: an object keyed by question number (1–150) with
                values “A”–“F” or <span className="font-mono">null</span> for an unanswered question. Submitting queues the sheet for
                scoring against the latest final key.
              </div>
              {reviewDetail && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                  {[
                    ['Status', titleCase(reviewDetail.status)],
                    ['Machine readable', reviewDetail.machine_readable ? 'Yes' : 'No'],
                    ['Hub', reviewDetail.hub_id ?? '—'],
                    ['Batch', reviewDetail.batch_id ?? '—'],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <div className="text-[10px] text-muted-foreground">{k}</div>
                      <div className="font-medium mt-0.5 truncate">{v}</div>
                    </div>
                  ))}
                </div>
              )}
              <Field label="Responses (JSON)" hint="Keys 1–150 · values A–F or null">
                <Textarea
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  className="font-mono text-xs min-h-[280px] leading-relaxed"
                  spellCheck={false}
                  disabled={reviewSubmitting}
                />
              </Field>
              {reviewError && (
                <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
                  <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {reviewError}
                </div>
              )}
            </>
          )}
        </form>
      </Modal>
    </AppPage>
  );
}

/* ------------------------------ Revise key modal ------------------------------ */

function ReviseKeyModal({
  initialShift,
  latestKeys,
  onClose,
  onDone,
}: {
  initialShift: number;
  latestKeys: KeyLatest[];
  onClose: () => void;
  onDone: (msg: string) => void | Promise<void>;
}) {
  const [shiftNo, setShiftNo] = useState(initialShift);
  const [reason, setReason] = useState('');
  const [changes, setChanges] = useState<Array<{ questionNo: string; correct: string }>>([{ questionNo: '', correct: '' }]);
  const [dropped, setDropped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function updateRow(idx: number, patch: Partial<{ questionNo: string; correct: string }>) {
    setChanges((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 3) {
      setError('Give a short reason for the revision (at least 3 characters).');
      return;
    }
    const parsedChanges: Array<{ questionNo: number; correct: string[] }> = [];
    for (const [i, row] of changes.entries()) {
      if (!row.questionNo.trim() && !row.correct.trim()) continue;
      const qn = Number(row.questionNo);
      if (!Number.isInteger(qn) || qn < 1 || qn > 150) {
        setError(`Change ${i + 1}: question number must be between 1 and 150.`);
        return;
      }
      const correct = row.correct
        .toUpperCase()
        .split(/[\s,]+/)
        .filter(Boolean);
      if (correct.length === 0 || correct.some((c) => !/^[A-F]$/.test(c))) {
        setError(`Change ${i + 1}: enter correct option letter(s) A–F, separated by commas for multiple answers.`);
        return;
      }
      parsedChanges.push({ questionNo: qn, correct: [...new Set(correct)] });
    }
    let droppedQuestion: number | null = null;
    if (dropped.trim()) {
      const dn = Number(dropped);
      if (!Number.isInteger(dn) || dn < 1 || dn > 150) {
        setError('Dropped question must be a number between 1 and 150.');
        return;
      }
      droppedQuestion = dn;
    }
    if (parsedChanges.length === 0 && droppedQuestion === null) {
      setError('Add at least one changed answer or a dropped question.');
      return;
    }
    const dupes = new Set<number>();
    for (const c of parsedChanges) {
      if (dupes.has(c.questionNo)) {
        setError(`Question ${c.questionNo} is listed more than once.`);
        return;
      }
      dupes.add(c.questionNo);
    }
    setSubmitting(true);
    try {
      const res = await api.post<{ version: number; key?: { id: string; version: number }; rescoreQueued?: boolean }>('/api/admin/keys/revise', {
        shiftNo,
        reason: reason.trim(),
        changes: parsedChanges,
        droppedQuestion,
      });
      await onDone(
        `Shift ${shiftNo} key v${res.version ?? res.key?.version ?? '?'} created. All shift sheets are being re-scored against it, then normalised.`,
      );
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
      title="Revise answer key"
      description="Creates a new immutable version for the shift. Every sheet in the shift is re-scored against it and normalisation is recomputed."
      size="lg"
      footer={
        <>
          <Button variant="outline" className="rounded-xl" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button type="submit" form="revise-key-form" className="rounded-xl" loading={submitting}>
            <PenLine className="size-4" /> Publish revised key
          </Button>
        </>
      }
    >
      <form id="revise-key-form" onSubmit={submit} className="space-y-5">
        {error && (
          <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
            <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {error}
          </div>
        )}
        <div className="grid sm:grid-cols-[10rem_1fr] gap-4">
          <Field label="Shift">
            <Select value={shiftNo} onChange={(e) => setShiftNo(Number(e.target.value))} disabled={submitting}>
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  Shift {n}{latestKeys.find((k) => k.shiftNo === n) ? ` · latest v${latestKeys.find((k) => k.shiftNo === n)!.version}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reason for revision" hint="Recorded in audit and shown to candidates">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Key to Q14 corrected after expert committee review" disabled={submitting} />
          </Field>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-medium text-foreground/80">Changed answers</div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg"
              onClick={() => setChanges((prev) => [...prev, { questionNo: '', correct: '' }])}
              disabled={submitting}
            >
              <Plus className="size-3.5" /> Add change
            </Button>
          </div>
          <div className="space-y-2.5">
            {changes.map((row, i) => (
              <div key={i} className="grid grid-cols-[1fr_1.3fr_2.5rem] gap-2.5 items-end">
                <Field label={i === 0 ? 'Question no.' : undefined}>
                  <Input
                    inputMode="numeric"
                    value={row.questionNo}
                    onChange={(e) => updateRow(i, { questionNo: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                    placeholder="e.g. 14"
                    className="font-mono"
                    disabled={submitting}
                  />
                </Field>
                <Field label={i === 0 ? 'Correct option(s)' : undefined} hint={i === 0 ? 'A–F, comma for multiple' : undefined}>
                  <Input
                    value={row.correct}
                    onChange={(e) => updateRow(i, { correct: e.target.value.toUpperCase().replace(/[^A-F,\s]/g, '') })}
                    placeholder="e.g. B or A,C"
                    className="font-mono uppercase"
                    disabled={submitting}
                  />
                </Field>
                <button
                  type="button"
                  aria-label="Remove change"
                  onClick={() => setChanges((prev) => (prev.length === 1 ? [{ questionNo: '', correct: '' }] : prev.filter((_, idx) => idx !== i)))}
                  className="h-10 rounded-xl border border-border/70 text-muted-foreground hover:text-destructive hover:border-destructive/30 hover:bg-destructive/5 flex items-center justify-center transition-colors disabled:opacity-50"
                  disabled={submitting}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <Field label="Drop a question (optional)" hint="Dropped questions award +1 to every candidate in the shift">
          <Input
            inputMode="numeric"
            value={dropped}
            onChange={(e) => setDropped(e.target.value.replace(/\D/g, '').slice(0, 3))}
            placeholder="e.g. 4 — leave blank to drop nothing"
            className="font-mono max-w-xs"
            disabled={submitting}
          />
        </Field>

        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-[11px] text-amber-900 leading-relaxed">
          <span className="font-medium">What happens after you publish:</span> a new version v+1 becomes the shift’s latest key,
          previous versions are marked superseded but kept, every answer sheet in the shift is re-scored in the background, and a
          fresh normalisation version is computed. Until then the publication gate stays closed for any new result revision.
        </div>
      </form>
    </Modal>
  );
}
