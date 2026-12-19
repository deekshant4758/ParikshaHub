import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  IndianRupee,
  LockKeyhole,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  TriangleAlert,
  Wallet,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDate, fmtDateTime, fmtNumber, inr, statusTone, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Progress,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  Td,
  Th,
  useToast,
} from '../components/ui';

interface StatsResponse {
  totals: { paid: number; waived: number; created: number };
  byStatus: Array<{ status: string; count: number }>;
}

interface PaymentRow {
  id: string;
  applicant_id: string;
  application_no: string;
  name: string;
  email: string;
  mobile: string;
  post_name: string;
  district: string;
  amount_paise: number;
  status: string;
  waived: boolean;
  gateway_payment_id: string | null;
  paid_at: string | null;
  refund_status: string;
  created_at: string;
  updated_at: string;
}

type FilterKey = 'all' | 'paid' | 'waived' | 'pending';

const PAGE_SIZE = 10;

export default function Payments() {
  const { user } = useAuth();
  const toast = useToast();
  const allowed = can.money(user?.role);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checkoutInfo, setCheckoutInfo] = useState<{ applicantId: string; gatewayPaymentId: string; callbackUrl: string } | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setError(null);
    try {
      const [st, list] = await Promise.all([
        api.get<StatsResponse>('/api/payments/stats'),
        api.get<{ payments: PaymentRow[] }>('/api/payments'),
      ]);
      setStats(st);
      setRows(list.payments ?? []);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [allowed]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = stats?.totals ?? { paid: 0, waived: 0, created: 0 };
  const total = totals.paid + totals.waived + totals.created;
  const confirmed = totals.paid + totals.waived;

  const paidTotalPaise = useMemo(
    () => rows.filter((r) => r.status === 'paid').reduce((sum, r) => sum + Number(r.amount_paise || 0), 0),
    [rows],
  );

  const exceptionCategories = useMemo(() => {
    const pendingCallback = rows.filter((r) => r.status === 'created').length;
    const refundPending = rows.filter((r) => r.refund_status && !['none', 'refunded'].includes(r.refund_status)).length;
    const missingRef = rows.filter((r) => r.status === 'paid' && !r.gateway_payment_id).length;
    const other = rows.filter((r) => !['paid', 'waived', 'created'].includes(r.status)).length;
    return [
      { label: 'Awaiting gateway callback', count: pendingCallback },
      { label: 'Refund pending or in progress', count: refundPending },
      { label: 'Missing gateway reference', count: missingRef },
      { label: 'Other unmatched status', count: other },
    ];
  }, [rows]);

  const exceptionTotal = exceptionCategories.reduce((sum, c) => sum + c.count, 0);
  const maxException = Math.max(1, ...exceptionCategories.map((c) => c.count));

  const batches = useMemo(() => {
    const map = new Map<string, { dateKey: string; count: number; amountPaise: number; exceptions: number }>();
    for (const r of rows) {
      if (r.status !== 'paid') continue;
      const dateKey = r.paid_at ? r.paid_at.slice(0, 10) : 'unsettled';
      const b = map.get(dateKey) ?? { dateKey, count: 0, amountPaise: 0, exceptions: 0 };
      b.count += 1;
      b.amountPaise += Number(r.amount_paise || 0);
      const exceptional =
        !r.gateway_payment_id || (r.refund_status && !['none', 'refunded'].includes(r.refund_status));
      if (exceptional) b.exceptions += 1;
      map.set(dateKey, b);
    }
    return [...map.values()].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [rows]);

  const collectionMix = useMemo(() => {
    const waived = rows.filter((r) => r.status === 'waived');
    const refunded = rows.filter((r) => r.refund_status === 'refunded');
    return {
      waivedPaise: waived.reduce((sum, r) => sum + Number(r.amount_paise || 0), 0),
      refundedCount: refunded.length,
      refundedPaise: refunded.reduce((sum, r) => sum + Number(r.amount_paise || 0), 0),
    };
  }, [rows]);

  const latestUpdate = useMemo(() => {
    let best = 0;
    for (const r of rows) {
      const t = new Date(r.updated_at).getTime();
      if (t > best) best = t;
    }
    return best ? new Date(best) : null;
  }, [rows]);

  const enriched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .map((r) => ({ ...r, bucket: r.status === 'paid' ? 'paid' : r.status === 'waived' ? 'waived' : 'pending' }))
      .filter((r) => (filter === 'all' ? true : r.bucket === filter))
      .filter((r) => {
        if (!q) return true;
        return [r.name, r.application_no, r.email, r.mobile, r.gateway_payment_id ?? ''].some((v) => v.toLowerCase().includes(q));
      });
  }, [rows, filter, search]);

  const totalPages = Math.max(1, Math.ceil(enriched.length / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const pageRows = enriched.slice(offset, offset + PAGE_SIZE);

  function changeFilter(next: FilterKey) {
    setFilter(next);
    setOffset(0);
  }

  async function collect(row: PaymentRow) {
    setBusyId(row.id);
    try {
      const res = await api.post<{ requiresPayment?: boolean; result?: { status?: string; duplicate?: boolean }; message?: string }>('/api/sim/gateway/collect', { applicantId: row.applicant_id });
      if (res.requiresPayment === false) {
        toast.info('No payment required', res.message ?? 'This payment is already confirmed.');
      } else if (res.result?.status === 'paid' || res.result?.duplicate) {
        toast.success('Fee confirmed', `${row.name} · ${inr(row.amount_paise)} collected via simulated gateway`);
      } else {
        toast.info('Gateway responded', res.message ?? `Status: ${res.result?.status ?? 'unknown'}`);
      }
      await load();
    } catch (e) {
      toast.error('Could not collect fee', e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function openCheckout(row: PaymentRow) {
    setBusyId(row.id);
    try {
      const res = await api.post<{ requiresPayment: boolean; gatewayPaymentId?: string; callbackUrl?: string; payment?: { status: string } }>('/api/payments/checkout', {
        applicantId: row.applicant_id,
      });
      if (!res.requiresPayment) {
        toast.info('No payment required', `Payment is already ${res.payment?.status ?? 'confirmed'}.`);
      } else {
        setCheckoutInfo({
          applicantId: row.applicant_id,
          gatewayPaymentId: res.gatewayPaymentId ?? '—',
          callbackUrl: res.callbackUrl ?? '/api/payments/gateway/callback',
        });
        toast.info('Checkout opened', `Gateway reference ${res.gatewayPaymentId}`);
      }
      await load();
    } catch (e) {
      toast.error('Could not open checkout', e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  if (!allowed) {
    return (
      <AppPage>
        <PageHeader
          eyebrow={
            <>
              <IndianRupee className="size-3.5" /> Fee ledger
            </>
          }
          title="Payments"
          description="Fee collection, waivers and gateway reconciliation."
        />
        <Card className="mt-6">
          <EmptyState
            className="py-14"
            icon={<LockKeyhole />}
            title="Payments are restricted to finance roles"
            description="Your account does not have permission to view the fee ledger. Sign in as admin, controller or finance to collect fees and inspect gateway references."
            action={
              <Link to="/app/operations">
                <Button variant="outline" size="sm">
                  Back to operations overview
                </Button>
              </Link>
            }
          />
        </Card>
      </AppPage>
    );
  }

  if (loading && !stats && rows.length === 0) {
    return (
      <AppPage>
        <div className="space-y-5">
          <Skeleton className="h-16 w-full max-w-xl" />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[108px] rounded-xl" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-64 rounded-xl" />
            <Skeleton className="h-64 rounded-xl" />
          </div>
          <Skeleton className="h-80 rounded-xl" />
        </div>
      </AppPage>
    );
  }

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <IndianRupee className="size-3.5" /> Fee ledger
          </>
        }
        title="Payments"
        description="Fee collection, waivers and gateway reconciliation for the active cycle."
        actions={
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Collected"
          value={inr(paidTotalPaise)}
          icon={<Wallet />}
          tone="primary"
          hint={
            <>
              <span className="font-medium text-slate-700">{fmtNumber(totals.paid)}</span> online payments via gateway
            </>
          }
        />
        <StatCard
          label="Confirmed"
          value={fmtNumber(confirmed)}
          icon={<BadgeCheck />}
          tone="success"
          hint={
            <>
              <span className="font-medium text-slate-700">{fmtNumber(totals.waived)}</span> fee waivers · {fmtNumber(total)} total records
            </>
          }
        />
        <StatCard
          label="Awaiting callback"
          value={fmtNumber(totals.created)}
          icon={<RefreshCw />}
          tone={totals.created > 0 ? 'warning' : 'default'}
          hint={totals.created > 0 ? 'Checkout open, payment not yet confirmed' : 'No open checkouts'}
        />
        <StatCard
          label="Needs review"
          value={fmtNumber(exceptionTotal)}
          icon={<TriangleAlert />}
          tone={exceptionTotal > 0 ? 'danger' : 'default'}
          hint={exceptionTotal > 0 ? 'Unmatched or refund items in the ledger' : 'Every confirmed fee is matched'}
        />
      </div>

      {/* Review line */}
      {exceptionTotal > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <div className="text-xs leading-5 text-slate-700">
              <span className="font-semibold text-slate-900">{exceptionTotal} payment{exceptionTotal === 1 ? '' : 's'} need review.</span>{' '}
              Confirmed candidates can still be allocated; finance should resolve the open items from the ledger.
            </div>
          </div>
          <span className="text-[11px] text-muted-foreground">Last updated {latestUpdate ? fmtDateTime(latestUpdate) : '—'}</span>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs text-slate-700">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
            <span>
              <span className="font-semibold text-slate-900">Review queue is clear.</span> {fmtNumber(confirmed)} confirmed fees reconcile with 0 open exceptions.
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="size-3.5 text-emerald-600" /> Last updated {latestUpdate ? fmtDateTime(latestUpdate) : '—'}
          </span>
        </div>
      )}

      {checkoutInfo && (
        <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-primary/20 bg-accent/50 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-accent-foreground">
              <CreditCard className="size-3.5" /> Checkout opened
            </div>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-slate-600">
              <span>Gateway payment id: <span className="font-mono text-slate-800">{checkoutInfo.gatewayPaymentId}</span></span>
              <span>Callback endpoint: <span className="font-mono text-slate-800">{checkoutInfo.callbackUrl}</span></span>
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              Use <span className="font-medium text-slate-700">Collect</span> on the pending row to simulate a successful gateway callback.
            </div>
          </div>
          <button
            type="button"
            aria-label="Dismiss checkout"
            onClick={() => setCheckoutInfo(null)}
            className="rounded p-1 text-muted-foreground hover:bg-white/60 hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Reconciliation cards */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader
            title="Reconciliation batches"
            description="Online payments grouped by settlement date."
            action={
              <Badge tone={batches.some((b) => b.exceptions > 0) ? 'warning' : 'success'} dot>
                {batches.some((b) => b.exceptions > 0) ? 'Review needed' : 'All matched'}
              </Badge>
            }
          />
          <CardContent className="flex flex-1 flex-col">
            {batches.length === 0 ? (
              <EmptyState icon={<ReceiptText />} title="No settlement batches yet" description="Confirmed online payments will appear here grouped by settlement date." className="py-8" />
            ) : (
              <div className="space-y-4">
                <div className="flex items-end justify-between gap-3 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3">
                  <div>
                    <div className="text-[11px] font-medium text-muted-foreground">Matched value</div>
                    <div className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.025em] text-slate-900 tabular">
                      {inr(batches.reduce((sum, b) => sum + b.amountPaise, 0))}
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-muted-foreground">
                    <span className="font-medium text-slate-700">{fmtNumber(totals.paid)}</span> entries · {batches.length} batch{batches.length === 1 ? '' : 'es'}
                  </div>
                </div>

                <div className="space-y-3">
                  {batches.map((b, i) => {
                    const matched = b.count - b.exceptions;
                    const batchId = b.dateKey === 'unsettled' ? 'UNSETTLED' : `REC-${b.dateKey.replace(/-/g, '')}-${String(i + 1).padStart(2, '0')}`;
                    return (
                      <div key={b.dateKey}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                              <ReceiptText className="size-3.5" />
                            </span>
                            <div className="min-w-0">
                              <div className="font-mono text-[11.5px] font-medium text-slate-800">{batchId}</div>
                              <div className="mt-0.5 text-[11px] text-muted-foreground">
                                {b.dateKey === 'unsettled' ? 'Settlement date pending' : fmtDate(`${b.dateKey}T00:00:00`)} · {fmtNumber(b.count)} entries · {inr(b.amountPaise)}
                              </div>
                            </div>
                          </div>
                          <Badge tone={b.exceptions > 0 ? 'warning' : 'success'} dot>
                            {b.exceptions > 0 ? `${b.exceptions} exception${b.exceptions === 1 ? '' : 's'}` : 'Matched'}
                          </Badge>
                        </div>
                        <div className="mt-2.5 flex items-center gap-3 pl-[42px]">
                          <Progress value={matched} max={Math.max(1, b.count)} tone={b.exceptions > 0 ? 'warning' : 'success'} className="h-1" />
                          <span className="w-16 whitespace-nowrap text-right text-[11px] text-muted-foreground tabular">{matched}/{b.count} matched</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="mt-auto pt-4">
              <div className="grid grid-cols-3 gap-2.5 border-t border-border pt-3.5">
                <div>
                  <div className="text-[10.5px] text-muted-foreground">Online collected</div>
                  <div className="mt-0.5 text-[13px] font-semibold text-slate-900 tabular">{inr(paidTotalPaise)}</div>
                  <div className="text-[10.5px] text-muted-foreground">{fmtNumber(totals.paid)} payments</div>
                </div>
                <div>
                  <div className="text-[10.5px] text-muted-foreground">Waivers</div>
                  <div className="mt-0.5 text-[13px] font-semibold text-slate-900 tabular">{inr(collectionMix.waivedPaise)}</div>
                  <div className="text-[10.5px] text-muted-foreground">{fmtNumber(totals.waived)} approved</div>
                </div>
                <div>
                  <div className="text-[10.5px] text-muted-foreground">Refunds issued</div>
                  <div className="mt-0.5 text-[13px] font-semibold text-slate-900 tabular">{inr(collectionMix.refundedPaise)}</div>
                  <div className="text-[10.5px] text-muted-foreground">{fmtNumber(collectionMix.refundedCount)} completed</div>
                </div>
              </div>
            </div>
          </CardContent>
          <div className="border-t border-border bg-[#fafbfc] px-4 py-3 text-[11px] leading-4 text-muted-foreground sm:px-5">
            Duplicate callbacks and retried gateway events collapse into the original payment record.
          </div>
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Exception breakdown"
            description="Open items that need a finance check."
            action={
              <Badge tone={exceptionTotal > 0 ? 'warning' : 'success'} dot>
                {exceptionTotal > 0 ? `${exceptionTotal} open` : 'Zero exceptions'}
              </Badge>
            }
          />
          <CardContent className="flex-1">
            <div className="flex items-end justify-between gap-3 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3">
              <div>
                <div className="text-[11px] font-medium text-muted-foreground">Open exceptions</div>
                <div className="mt-0.5 text-[20px] font-semibold leading-6 tracking-[-0.025em] text-slate-900 tabular">{exceptionTotal}</div>
              </div>
              <div className="text-right text-[11px] text-muted-foreground">
                across <span className="font-medium text-slate-700">{fmtNumber(total)}</span> fee records
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {exceptionCategories.map((c) => (
                <div key={c.label} className="grid grid-cols-[minmax(0,1fr)_48px] items-center gap-x-3 gap-y-1">
                  <span className="truncate text-xs text-slate-700">{c.label}</span>
                  <span className={cn('text-right text-xs font-medium tabular', c.count > 0 ? 'text-amber-800' : 'text-slate-400')}>{c.count}</span>
                  <div className="col-span-2 h-1 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={cn('h-full rounded-full', c.count > 0 ? 'bg-amber-500' : 'bg-transparent')}
                      style={{ width: `${(c.count / maxException) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {exceptionTotal === 0 && (
              <div className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/60 px-3 py-2.5 text-[11.5px] leading-4 text-emerald-800">
                <CheckCircle2 className="size-3.5 shrink-0" />
                Nothing to reconcile — every confirmed fee has a gateway reference or an explicit waiver.
              </div>
            )}
          </CardContent>
          <div className="border-t border-border bg-[#fafbfc] px-4 py-3 text-[11px] leading-4 text-muted-foreground sm:px-5">
            Open exceptions never block a confirmed candidate from seat allocation.
          </div>
        </Card>
      </div>

      {/* Recent transactions */}
      <Card className="mt-4 overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Recent transactions</div>
            <div className="mt-0.5 text-xs text-muted-foreground">Fee events ordered by the most recent update.</div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => { setSearch(e.target.value); setOffset(0); }}
                placeholder="Search name, application or reference…"
                className="pl-9 pr-8"
                aria-label="Search payments"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => { setSearch(''); setOffset(0); }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <Tabs
              value={filter}
              onChange={(v) => changeFilter(v as FilterKey)}
              tabs={[
                { value: 'all', label: 'All', count: rows.length },
                { value: 'paid', label: 'Paid', count: totals.paid },
                { value: 'waived', label: 'Waived', count: totals.waived },
                { value: 'pending', label: 'Pending', count: totals.created },
              ]}
            />
          </div>
        </div>

        {error ? (
          <ErrorState error={error} onRetry={() => { setLoading(true); void load(); }} />
        ) : enriched.length === 0 ? (
          <EmptyState
            icon={<ReceiptText />}
            title={rows.length === 0 ? 'No payments recorded yet' : 'No payments match this view'}
            description={rows.length === 0 ? 'Create an application and open a checkout to see the fee ledger fill up.' : 'Try a different status filter or clear the search.'}
            action={
              rows.length > 0 ? (
                <Button variant="outline" size="sm" onClick={() => { changeFilter('all'); setSearch(''); setOffset(0); }}>
                  Clear filters
                </Button>
              ) : (
                <Link to="/app/candidates">
                  <Button size="sm">Open candidates</Button>
                </Link>
              )
            }
          />
        ) : (
          <>
            <div className={cn('transition-opacity', loading && 'pointer-events-none opacity-60')}>
              <Table>
                <thead>
                  <tr>
                    <Th>Candidate</Th>
                    <Th className="hidden md:table-cell">Application</Th>
                    <Th className="hidden xl:table-cell">Reference</Th>
                    <Th align="right">Amount</Th>
                    <Th>Status</Th>
                    <Th className="hidden lg:table-cell">Updated</Th>
                    <Th align="right">Action</Th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => {
                    const pending = r.bucket === 'pending';
                    const refundOpen = r.refund_status && !['none', 'refunded'].includes(r.refund_status);
                    return (
                      <tr key={r.id} className="transition-colors hover:bg-[#f8fafc]">
                        <Td>
                          <div className="max-w-[13rem] truncate text-[13px] font-medium text-slate-900">{r.name}</div>
                          <div className="max-w-[13rem] truncate text-[11.5px] text-muted-foreground">{r.email}</div>
                        </Td>
                        <Td className="hidden whitespace-nowrap font-mono text-[11.5px] text-slate-600 md:table-cell">{r.application_no}</Td>
                        <Td className="hidden xl:table-cell">
                          {r.gateway_payment_id ? (
                            <span className="block max-w-[150px] truncate font-mono text-[11px] text-slate-600" title={r.gateway_payment_id}>
                              {r.gateway_payment_id}
                            </span>
                          ) : (
                            <span className="text-[11.5px] text-muted-foreground">{r.status === 'waived' ? 'Fee waiver' : 'Awaiting checkout'}</span>
                          )}
                        </Td>
                        <Td align="right" className="whitespace-nowrap text-[13px] font-medium text-slate-800 tabular">{inr(r.amount_paise)}</Td>
                        <Td>
                          <Badge tone={statusTone(r.status)} dot>
                            {r.status === 'created' ? 'Pending' : titleCase(r.status)}
                          </Badge>
                        </Td>
                        <Td className="hidden whitespace-nowrap text-xs text-muted-foreground lg:table-cell">{fmtDateTime(r.updated_at)}</Td>
                        <Td align="right">
                          {pending ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busyId !== null}
                                loading={busyId === r.id}
                                onClick={() => void openCheckout(r)}
                                title="Open a gateway checkout for this applicant"
                              >
                                Checkout
                              </Button>
                              <Button
                                size="sm"
                                disabled={busyId !== null}
                                onClick={() => void collect(r)}
                                title="Simulate a successful gateway callback"
                              >
                                <CreditCard className="size-3" /> Collect
                              </Button>
                            </div>
                          ) : r.status === 'waived' ? (
                            <span className="whitespace-nowrap text-xs text-muted-foreground">No payment due</span>
                          ) : r.refund_status === 'refunded' ? (
                            <Badge tone="violet">Refunded</Badge>
                          ) : refundOpen ? (
                            <Badge tone="warning">Refund {r.refund_status}</Badge>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-emerald-700">
                              <BadgeCheck className="size-3.5" /> Settled
                            </span>
                          )}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
              <span className="text-xs text-muted-foreground tabular">
                Showing <span className="font-medium text-slate-700">{offset + 1}–{Math.min(offset + PAGE_SIZE, enriched.length)}</span> of{' '}
                <span className="font-medium text-slate-700">{fmtNumber(enriched.length)}</span> transaction{enriched.length === 1 ? '' : 's'}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="px-2"
                  disabled={currentPage <= 1 || loading}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  aria-label="Previous transactions"
                >
                  <ChevronLeft className="size-3.5" />
                </Button>
                <span className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="px-2"
                  disabled={currentPage >= totalPages || loading}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  aria-label="Next transactions"
                >
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </AppPage>
  );
}
