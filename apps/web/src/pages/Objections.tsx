import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BadgeIndianRupee,
  CheckCircle2,
  FilePlus2,
  Gavel,
  MessageSquareWarning,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Wallet,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, inr, statusTone, titleCase, timeAgo } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Avatar,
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

interface ObjectionRow {
  id: string;
  applicant_id: string;
  applicant_name: string | null;
  application_no: string | null;
  shift_no: number;
  question_no: number;
  key_version_id: string;
  reason: string;
  status: 'filed' | 'upheld' | 'rejected' | string;
  created_at: string;
  fee_status: 'created' | 'paid' | 'refunded' | null;
  refund_id: string | null;
  amount_paise: number | null;
}

interface KeyRow {
  id: string;
  shiftNo: number;
  version: number;
  status: string;
  createdAt: string;
}

interface ApplicantOption {
  id: string;
  application_no: string;
  name: string;
  email: string;
  district: string;
  post_name: string;
  dob: string;
}

type StatusFilter = 'all' | 'filed' | 'upheld' | 'rejected';

export default function Objections() {
  const { user } = useAuth();
  const toast = useToast();
  const canExam = can.exam(user?.role);
  const canMoney = can.money(user?.role);

  const [rows, setRows] = useState<ObjectionRow[]>([]);
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [fileOpen, setFileOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<{ row: ObjectionRow; outcome: 'upheld' | 'rejected' } | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [objs, ks] = await Promise.all([
        api.get<{ objections: ObjectionRow[] }>('/api/objections'),
        api.get<{ keys: KeyRow[] }>('/api/admin/keys').catch(() => ({ keys: [] as KeyRow[] })),
      ]);
      setRows(objs.objections);
      setKeys(ks.keys);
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

  const stats = useMemo(() => {
    const s = { total: rows.length, filed: 0, upheld: 0, rejected: 0, feesPaid: 0, feesPending: 0, refunded: 0, amountCollected: 0, amountRefunded: 0 };
    for (const r of rows) {
      if (r.status === 'filed') s.filed += 1;
      else if (r.status === 'upheld') s.upheld += 1;
      else if (r.status === 'rejected') s.rejected += 1;
      if (r.fee_status === 'paid') {
        s.feesPaid += 1;
        s.amountCollected += r.amount_paise ?? 0;
      } else if (r.fee_status === 'created') s.feesPending += 1;
      else if (r.fee_status === 'refunded') {
        s.refunded += 1;
        s.amountRefunded += r.amount_paise ?? 0;
      }
    }
    return s;
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return `${r.id} ${r.applicant_name ?? ''} ${r.application_no ?? ''} Q${r.question_no} shift ${r.shift_no}`.toLowerCase().includes(q);
    });
  }, [rows, statusFilter, search]);

  async function payFee(row: ObjectionRow) {
    setBusyId(row.id);
    try {
      const res = await api.post<{ paid?: boolean; duplicate?: boolean; fee?: { status: string } }>(`/api/objections/${row.id}/pay`);
      if (res.duplicate) toast.info('Already paid', 'The objection fee for this challenge was collected earlier.');
      else toast.success('Objection fee collected', `${row.applicant_name ?? 'Candidate'} · Q${row.question_no} · ${inr(row.amount_paise ?? 10000)}`);
      await load(true);
    } catch (e) {
      toast.error('Could not collect fee', e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function resolve() {
    if (!resolveTarget) return;
    const { row, outcome } = resolveTarget;
    setBusyId(row.id);
    try {
      const res = await api.post<{ changed?: boolean; refunded?: boolean }>(`/api/objections/${row.id}/resolve`, { outcome });
      if (outcome === 'upheld') {
        toast.success(
          res.refunded ? 'Objection upheld · fee refunded' : 'Objection upheld',
          res.refunded ? 'A refund was issued and recorded. The examination desk can now revise the key if needed.' : 'No paid fee was pending refund, or it was already refunded.',
        );
      } else {
        toast.success('Objection rejected', res.changed === false ? 'The objection was already resolved.' : 'The candidate’s challenge was not accepted. The fee is retained.');
      }
      setResolveTarget(null);
      await load(true);
    } catch (e) {
      toast.error('Could not resolve objection', e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Gavel className="size-4" /> Examination desk
          </>
        }
        title="Answer key objections"
        description="Candidates challenge a question against the key version in force. Each challenge carries a fee; upholding it refunds the fee exactly once."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
            </Button>
            <Button className="rounded-xl" onClick={() => setFileOpen(true)} disabled={!canExam} title={!canExam ? 'Requires admin, controller or examiner' : undefined}>
              <FilePlus2 className="size-4" /> File objection
            </Button>
          </>
        }
      />

      <div className="mt-6 grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total objections"
          value={loading && rows.length === 0 ? '—' : fmtNumber(stats.total)}
          icon={<MessageSquareWarning className="size-4" />}
          hint={`${fmtNumber(stats.filed)} awaiting decision · ${fmtNumber(stats.upheld)} upheld · ${fmtNumber(stats.rejected)} rejected`}
        />
        <StatCard
          label="Awaiting decision"
          value={loading && rows.length === 0 ? '—' : fmtNumber(stats.filed)}
          icon={<Gavel className="size-4" />}
          tone={stats.filed > 0 ? 'warning' : 'success'}
          hint={stats.filed > 0 ? 'Examiner marks each challenge upheld or rejected' : 'No open challenges'}
        />
        <StatCard
          label="Upheld"
          value={loading && rows.length === 0 ? '—' : fmtNumber(stats.upheld)}
          icon={<ThumbsUp className="size-4" />}
          tone="success"
          hint={`${fmtNumber(stats.refunded)} fee refund(s) · ${inr(stats.amountRefunded)} returned`}
        />
        <StatCard
          label="Fees collected"
          value={loading && rows.length === 0 ? '—' : inr(stats.amountCollected)}
          icon={<BadgeIndianRupee className="size-4" />}
          tone="primary"
          hint={`${fmtNumber(stats.feesPending)} unpaid · ${inr(10000)} per challenge`}
        />
      </div>

      <Card className="mt-6 rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <Tabs
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as StatusFilter)}
            tabs={[
              { value: 'all', label: 'All', count: rows.length },
              { value: 'filed', label: 'Open', count: stats.filed },
              { value: 'upheld', label: 'Upheld', count: stats.upheld },
              { value: 'rejected', label: 'Rejected', count: stats.rejected },
            ]}
          />
          <div className="relative w-full lg:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Candidate, application no., question…"
              className="pl-9 h-9 rounded-xl text-xs"
            />
          </div>
        </div>

        {error && rows.length === 0 ? (
          <ErrorState error={error} onRetry={() => void load()} />
        ) : loading && rows.length === 0 ? (
          <div className="p-5 space-y-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-11 rounded-xl" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<MessageSquareWarning className="size-5" />}
            title={rows.length === 0 ? 'No objections filed yet' : 'No objections match this view'}
            description={
              rows.length === 0
                ? 'When a candidate challenges a question against the current key version, it appears here with its fee state. File a challenge on a candidate’s behalf if they wrote to the helpdesk.'
                : 'Try another status tab or clear your search.'
            }
            action={
              rows.length === 0 && canExam ? (
                <Button size="sm" className="rounded-lg" onClick={() => setFileOpen(true)}>
                  <FilePlus2 className="size-3.5" /> File first objection
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Candidate</Th>
                <Th>Challenge</Th>
                <Th>Key version</Th>
                <Th>Reason</Th>
                <Th>Status</Th>
                <Th>Fee</Th>
                <Th align="right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const keyRow = keys.find((k) => k.id === r.key_version_id);
                const open = r.status === 'filed';
                return (
                  <tr key={r.id} className="hover:bg-muted/20 transition-colors align-top">
                    <Td>
                      <div className="flex items-center gap-2.5 min-w-[10rem]">
                        <Avatar name={r.applicant_name ?? 'Candidate'} className="size-8 text-[10px]" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">{r.applicant_name ?? 'Unknown candidate'}</div>
                          <div className="font-mono text-[10px] text-muted-foreground">{r.application_no ?? '—'}</div>
                        </div>
                      </div>
                    </Td>
                    <Td>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge tone="primary">Shift {r.shift_no}</Badge>
                        <Badge tone="neutral">Q{r.question_no}</Badge>
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-1" title={fmtDateTime(r.created_at)}>
                        {timeAgo(r.created_at)}
                      </div>
                    </Td>
                    <Td>
                      {keyRow ? (
                        <div>
                          <span className="font-mono text-xs font-medium">v{keyRow.version}</span>
                          <span className="text-[10px] text-muted-foreground ml-1.5">{titleCase(keyRow.status)}</span>
                        </div>
                      ) : (
                        <span className="font-mono text-[10px] text-muted-foreground" title={r.key_version_id}>
                          {r.key_version_id.slice(0, 8)}…
                        </span>
                      )}
                    </Td>
                    <Td className="max-w-[16rem]">
                      <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3" title={r.reason}>
                        {r.reason}
                      </p>
                    </Td>
                    <Td>
                      <Badge tone={r.status === 'upheld' ? 'success' : r.status === 'rejected' ? 'danger' : 'warning'} dot>
                        {titleCase(r.status)}
                      </Badge>
                    </Td>
                    <Td>
                      <div className="flex flex-col gap-1 items-start">
                        <Badge tone={r.fee_status === 'paid' ? 'success' : r.fee_status === 'refunded' ? 'violet' : r.fee_status === 'created' ? 'warning' : 'neutral'} dot>
                          {r.fee_status ? titleCase(r.fee_status) : 'No fee record'}
                        </Badge>
                        {r.amount_paise != null && <span className="text-[10px] text-muted-foreground tabular">{inr(r.amount_paise)}</span>}
                        {r.refund_id && (
                          <span className="text-[10px] font-mono text-muted-foreground">{r.refund_id}</span>
                        )}
                      </div>
                    </Td>
                    <Td align="right">
                      <div className="flex flex-col items-end gap-1.5">
                        {r.fee_status === 'created' && canMoney && (
                          <Button size="sm" variant="outline" className="rounded-lg h-7 text-[11px]" loading={busyId === r.id} onClick={() => void payFee(r)}>
                            <Wallet className="size-3.5" /> Collect {inr(r.amount_paise ?? 10000)}
                          </Button>
                        )}
                        {open && canExam && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="rounded-lg h-7 text-[11px] text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                              onClick={() => setResolveTarget({ row: r, outcome: 'upheld' })}
                            >
                              <ThumbsUp className="size-3.5" /> Uphold
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="rounded-lg h-7 text-[11px] text-destructive border-destructive/20 hover:bg-destructive/5"
                              onClick={() => setResolveTarget({ row: r, outcome: 'rejected' })}
                            >
                              <ThumbsDown className="size-3.5" /> Reject
                            </Button>
                          </>
                        )}
                        {!open && !(r.fee_status === 'created' && canMoney) && (
                          <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
                            <CheckCircle2 className="size-3.5" /> Closed
                          </span>
                        )}
                        {open && !canExam && r.fee_status !== 'created' && (
                          <span className="text-[11px] text-muted-foreground">Awaiting examiner</span>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
          <span>
            Showing {fmtNumber(visible.length)} of {fmtNumber(rows.length)} objection(s)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-primary" /> Fee is charged once per challenge · upheld challenges are refunded exactly once
          </span>
        </div>
      </Card>

      {/* -------------------------- resolve confirmation -------------------------- */}
      <Modal
        open={resolveTarget !== null}
        onClose={() => { if (!busyId) setResolveTarget(null); }}
        title={
          resolveTarget
            ? `${resolveTarget.outcome === 'upheld' ? 'Uphold' : 'Reject'} objection on Q${resolveTarget.row.question_no}?`
            : 'Resolve objection'
        }
        description={
          resolveTarget
            ? `${resolveTarget.row.applicant_name ?? 'Candidate'} · ${resolveTarget.row.application_no ?? ''} · Shift ${resolveTarget.row.shift_no}`
            : undefined
        }
        size="md"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setResolveTarget(null)} disabled={Boolean(busyId)}>
              Cancel
            </Button>
            <Button
              className={cn('rounded-xl', resolveTarget?.outcome === 'rejected' && 'bg-destructive text-destructive-foreground hover:bg-destructive/90', resolveTarget?.outcome === 'upheld' && 'bg-emerald-600 text-white hover:bg-emerald-700')}
              loading={Boolean(busyId)}
              onClick={() => void resolve()}
            >
              {resolveTarget?.outcome === 'upheld' ? <ThumbsUp className="size-4" /> : <ThumbsDown className="size-4" />}
              {resolveTarget?.outcome === 'upheld' ? 'Uphold & refund' : 'Reject objection'}
            </Button>
          </>
        }
      >
        {resolveTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-border/70 bg-muted/25 p-3.5">
              <div className="text-[11px] text-muted-foreground">Candidate’s reason</div>
              <div className="text-xs mt-1 leading-relaxed">{resolveTarget.row.reason}</div>
            </div>
            <div
              className={cn(
                'rounded-xl border px-3.5 py-3 text-xs leading-relaxed flex items-start gap-2',
                resolveTarget.outcome === 'upheld' ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900' : 'border-border/70 bg-muted/30 text-muted-foreground',
              )}
            >
              {resolveTarget.outcome === 'upheld' ? (
                <>
                  <RotateCcw className="size-3.5 shrink-0 mt-0.5" />
                  <span>
                    Upholding marks the challenge accepted. If the {inr(resolveTarget.row.amount_paise ?? 10000)} fee was paid it is refunded automatically, once and
                    only once. To change scoring for everyone in the shift, follow up by revising the answer key in Scoring.
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                  <span>Rejecting closes the challenge and retains the fee. This decision is final for the objection record.</span>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* -------------------------- file objection -------------------------- */}
      {fileOpen && (
        <FileObjectionModal
          keys={keys}
          onClose={() => setFileOpen(false)}
          onDone={async (msg) => {
            toast.success('Objection filed', msg);
            setFileOpen(false);
            await load(true);
          }}
        />
      )}
    </AppPage>
  );
}

function FileObjectionModal({ keys, onClose, onDone }: { keys: KeyRow[]; onClose: () => void; onDone: (msg: string) => void | Promise<void> }) {
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<ApplicantOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<ApplicantOption | null>(null);
  const [shiftNo, setShiftNo] = useState(1);
  const [questionNo, setQuestionNo] = useState('');
  const [keyVersionId, setKeyVersionId] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let alive = true;
    setSearching(true);
    const t = window.setTimeout(() => {
      api
        .get<{ applicants: ApplicantOption[] }>(`/api/admin/applicants/lookup${qs({ search: search.trim() })}`)
        .then((r) => {
          if (alive) setOptions(r.applicants);
        })
        .catch(() => {
          if (alive) setOptions([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [search]);

  const latestKeys = useMemo(() => {
    const m = new Map<number, KeyRow>();
    for (const k of [...keys].sort((a, b) => b.version - a.version)) if (!m.has(k.shiftNo)) m.set(k.shiftNo, k);
    return m;
  }, [keys]);

  const shiftKey = latestKeys.get(shiftNo) ?? null;

  useEffect(() => {
    setKeyVersionId(shiftKey?.id ?? '');
  }, [shiftKey?.id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!selected) {
      setError('Choose the candidate filing the objection.');
      return;
    }
    const qn = Number(questionNo);
    if (!Number.isInteger(qn) || qn < 1 || qn > 150) {
      setError('Question number must be between 1 and 150.');
      return;
    }
    if (!keyVersionId) {
      setError('No answer key version exists for this shift yet.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('Describe the challenge in at least 5 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/api/objections', {
        applicantId: selected.id,
        shiftNo,
        questionNo: qn,
        keyVersionId,
        reason: reason.trim(),
      });
      await onDone(`${selected.name} · Shift ${shiftNo} Q${qn} · fee of ₹100 recorded as due`);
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
      title="File an answer key objection"
      description="Records the challenge against the key version currently in force. A ₹100 fee is created; collect it from the finance desk or reject if unpaid."
      size="lg"
      footer={
        <>
          <Button variant="outline" className="rounded-xl" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="file-objection-form" className="rounded-xl" loading={submitting}>
            <FilePlus2 className="size-4" /> File objection
          </Button>
        </>
      }
    >
      <form id="file-objection-form" onSubmit={submit} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
            <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {error}
          </div>
        )}

        <div>
          <div className="text-xs font-medium mb-2">Candidate</div>
          {selected ? (
            <div className="rounded-xl border border-primary/20 bg-accent/30 p-3.5 flex items-center gap-3">
              <Avatar name={selected.name} className="size-9 text-[11px]" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">{selected.name}</div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  {selected.application_no} · {selected.district} · {selected.post_name}
                </div>
              </div>
              <Button type="button" variant="ghost" size="sm" className="rounded-lg" onClick={() => setSelected(null)} disabled={submitting}>
                Change
              </Button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                <Input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by name, application number or email…"
                  className="pl-9 h-10 rounded-xl"
                  disabled={submitting}
                />
              </div>
              <div className="mt-2 max-h-48 overflow-y-auto scrollbar-thin rounded-xl border border-border/70 divide-y divide-border/50">
                {searching && options.length === 0 ? (
                  <div className="p-3 space-y-2">
                    {[0, 1, 2].map((i) => (
                      <Skeleton key={i} className="h-8 rounded-lg" />
                    ))}
                  </div>
                ) : options.length === 0 ? (
                  <div className="px-3.5 py-4 text-xs text-muted-foreground text-center">No candidates match that search.</div>
                ) : (
                  options.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        setSelected(a);
                        setError(null);
                      }}
                      className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/50 transition-colors"
                    >
                      <Avatar name={a.name} className="size-7 text-[10px]" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{a.name}</div>
                        <div className="font-mono text-[10px] text-muted-foreground">{a.application_no}</div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </>
          )}
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Shift">
            <Select value={shiftNo} onChange={(e) => setShiftNo(Number(e.target.value))} disabled={submitting}>
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  Shift {n}{latestKeys.get(n) ? ` · key v${latestKeys.get(n)!.version} (${titleCase(latestKeys.get(n)!.status)})` : ' · no key'}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Question number" hint="1–150">
            <Input
              inputMode="numeric"
              value={questionNo}
              onChange={(e) => setQuestionNo(e.target.value.replace(/\D/g, '').slice(0, 3))}
              placeholder="e.g. 27"
              className="font-mono"
              disabled={submitting}
            />
          </Field>
        </div>

        <Field label="Answer key version challenged" hint="The version currently in force for the shift">
          <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-xs flex items-center justify-between gap-3">
            {shiftKey ? (
              <>
                <span>
                  <span className="font-mono font-medium">v{shiftKey.version}</span> · {titleCase(shiftKey.status)} · created {fmtDateTime(shiftKey.createdAt)}
                </span>
                <CopyButton text={shiftKey.id} label="Copy key id" />
              </>
            ) : (
              <span className="text-muted-foreground">No key version exists for shift {shiftNo} yet.</span>
            )}
          </div>
        </Field>

        <Field label="Reason for challenge" hint="Why is the marked answer key wrong or ambiguous?">
          <Textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Question 27 has two defensible answers; the key accepts only option B."
            disabled={submitting}
          />
        </Field>

        <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-[11px] text-muted-foreground leading-relaxed flex items-start gap-2">
          <ShieldCheck className="size-3.5 shrink-0 mt-0.5 text-primary" />
          One challenge per candidate, shift and question. If upheld, the fee is refunded once; to change the key for everyone, the examination desk must still
          revise the key version in Scoring.
        </div>
      </form>
    </Modal>
  );
}
